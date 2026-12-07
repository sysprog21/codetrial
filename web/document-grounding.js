import {
  contactText,
  normalizeSnippet,
  stripListMarker,
} from "./document-text.js";
import { decomposeResume, positionedLines } from "./resume-document.js";
import { decomposeJd } from "./job-description.js";
import { hasPortrait } from "./resume-photo.js";

export const groundingStorageKey = "codetrial.interview-grounding.v1";
export const groundingConsentVersion = 1;
export const maxGroundingFileBytes = 64 * 1024;
// Embedded fonts and images can dwarf the text, which has its own .txt cap.
export const maxGroundingPdfBytes = 4 * 1024 * 1024;
const maxJdPdfPages = 10;
// MAX_GROUNDING_TEXT_BYTES in src/agent.rs, and that is not a coincidence to
// be maintained by memory: the server drops over-budget grounding silently.
export const maxGroundingPacketBytes = 6 * 1024;

const encoder = new TextEncoder();
const limits = { requirements: 8, skills: 8, anchors: 6 };
const maxSnippets = Object.values(limits).reduce(
  (sum, limit) => sum + limit,
  0,
);
const textLimit = 240;

/// `extractPdfText` is a seam for the Node tests, which cannot run pdf.js; the
/// browser always takes the default.
export async function parseGroundingFile(
  file,
  kind,
  { extractPdfText = readPdfText } = {},
) {
  if (!file) throw new Error("Choose a .txt or .pdf file.");
  const pdf = isPdf(file)
    ? await pdfFileText(file, kind, extractPdfText)
    : null;
  const text = pdf ? null : await textFileText(file);
  if (!pdf && !normalizeSnippet(text)) {
    throw new Error("The file contains no usable text.");
  }
  if (kind === "jd") {
    const lines = pdf
      ? pdf.pages.flatMap(positionedLines)
      : text.split(/\r?\n/);
    const items = decomposeJd(lines);
    return {
      requirements: groundingSnippets(
        "requirements",
        items.map(({ text }) => text),
      ),
      items,
    };
  }
  const resume = {
    ...decomposeResume(pdf ? pdf.pages[0] : text),
    hasPhoto: pdf ? (pdf.hasPhoto ?? null) : false,
  };
  const skills = resume.sections
    .filter(({ kind }) => kind === "skills")
    .flatMap(({ entries }) =>
      entries.flatMap(({ items }) =>
        items.flatMap(({ text }) => text.split(/[,;|]/)),
      ),
    );
  const anchors = resume.sections
    .filter(
      ({ kind, heading }) =>
        ["work", "projects", "awards"].includes(kind) ||
        (kind === "unknown" && !heading),
    )
    .flatMap(({ entries }) =>
      entries.flatMap(({ items }) =>
        items.map(({ text }) => text).filter((text) => !contactText(text)),
      ),
    );
  return {
    skills: groundingSnippets("skills", skills),
    anchors: groundingSnippets("anchors", anchors),
    resume,
  };
}

/// By name alone. The type is whatever the browser's platform has registered
/// for the extension, which is an empty string on a system with no PDF
/// handler, and nothing the candidate can do to the file changes it. The
/// `%PDF-` header in `pdfFileText` is what settles whether it is one.
function isPdf(file) {
  return /\.pdf$/i.test(file.name || "");
}

async function textFileText(file) {
  if (!/\.txt$/i.test(file.name || "") || file.type !== "text/plain") {
    throw new Error("Use a UTF-8 .txt file with text/plain type, or a PDF.");
  }
  if (file.size === 0) throw new Error("The file is empty.");
  if (file.size > maxGroundingFileBytes)
    throw new Error("The file must be 64 KiB or smaller.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw new Error("The file is not valid UTF-8.");
  }
}

async function pdfFileText(file, kind, extractPdfText) {
  if (file.size === 0) throw new Error("The file is empty.");
  if (file.size > maxGroundingPdfBytes)
    throw new Error("The PDF must be 4 MiB or smaller.");
  const bytes = new Uint8Array(await file.arrayBuffer());

  // The header may sit anywhere in the first kilobyte. Checked here, before
  // pdf.js is fetched at all, so a renamed file costs nothing to refuse.
  if (!latin1(bytes.subarray(0, 1024)).includes("%PDF-")) {
    throw new Error("The file is not a PDF.");
  }
  const pageLimit = kind === "resume" ? 1 : maxJdPdfPages;
  let pdf;
  try {
    pdf = await extractPdfText(bytes, pageLimit);
  } catch (error) {
    if (error?.name === "PasswordException")
      throw new Error("The PDF is password-protected.");
    if (error?.name === pdfReaderMissing) {
      throw new Error(
        "The PDF reader did not load, so PDFs cannot be read here right now. Use a .txt file instead.",
      );
    }
    if (error?.name === pdfTooLong) {
      throw pageLimitError(error.pages, pageLimit);
    }
    throw new Error("The PDF could not be read.");
  }
  if (pdf.pageCount > pageLimit) {
    throw pageLimitError(pdf.pageCount, pageLimit);
  }
  const text = pdf.pages
    .map((items) =>
      items.map((item) => item.str + (item.hasEOL ? "\n" : "")).join(""),
    )
    .join("\n");
  if (!/\p{L}/u.test(text)) {
    throw new Error(
      "The PDF has no selectable text. A scanned document needs a text version.",
    );
  }
  if (encoder.encode(text).length > maxGroundingFileBytes) {
    throw new Error("The PDF's text must be 64 KiB or smaller.");
  }
  return pdf;
}

function pageLimitError(pages, limit) {
  return new Error(
    limit === 1
      ? `The PDF has ${pages} pages and is a CV. Upload a one-page resume.`
      : `The PDF has ${pages} pages; it must have ${limit} or fewer.`,
  );
}

function latin1(bytes) {
  return String.fromCharCode(...bytes);
}

/// Absolute, so the import and the worker resolve against the site rather
/// than against this module, which is what they would do from a page under a
/// deeper path.
const pdfjsBase = "/vendor/pdfjs/";

/// The names `readPdfText` tags its own refusals with, so `pdfFileText` can
/// tell them from a file pdf.js could not parse. Exported for the tests'
/// stand-in, which has to throw what the real one throws.
export const pdfReaderMissing = "PdfReaderMissing";
export const pdfTooLong = "PdfTooLong";

/// Text only: no page is drawn, so nothing pdf.js needs for drawing is
/// fetched or vendored. See web/vendor/pdfjs/README.md for what that leaves
/// out and why it does not matter here.
async function readPdfText(bytes, pageLimit) {
  // Its own failure, told apart from the file's: a deployment that never ran
  // scripts/fetch-vendor.sh has no reader to load, and the PDF is not at fault.
  let pdfjs;
  try {
    pdfjs = await import(`${pdfjsBase}pdf.min.mjs`);
  } catch (cause) {
    throw Object.assign(new Error("pdf.js did not load", { cause }), {
      name: pdfReaderMissing,
    });
  }
  pdfjs.GlobalWorkerOptions.workerSrc = `${pdfjsBase}pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    maxImageSize: 16 * 1024 * 1024,
  });
  try {
    const doc = await task.promise;

    // Refused rather than cut short, like every other limit here: reading the
    // first pages of a longer document and reporting success would leave the
    // candidate with fewer snippets and no reason for it.
    if (doc.numPages > pageLimit) {
      throw Object.assign(new Error("too many pages"), {
        name: pdfTooLong,
        pages: doc.numPages,
      });
    }
    const pages = [];
    let hasPhoto = null;
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      if (
        pageLimit === 1 &&
        content.items.some((item) => /\p{L}/u.test(item.str ?? ""))
      ) {
        hasPhoto = await page
          .getOperatorList()
          .then((list) => hasPortrait(list, pdfjs.OPS, page))
          .catch(() => null);
      }
      pages.push(content.items.filter((item) => typeof item.str === "string"));
    }
    return { pageCount: doc.numPages, pages, hasPhoto };
  } finally {
    // Ends the worker along with the document. A candidate who picks a JD
    // and then a resume would otherwise hold two parsers for the session.
    // Its own failure is swallowed, so it cannot replace the error that says
    // what was wrong with the file.
    await task.destroy().catch(() => {});
  }
}

export function retainedSelection(selected, kind) {
  const replaced = kind === "jd" ? ["requirements"] : ["skills", "anchors"];
  const retained = { requirements: [], skills: [], anchors: [] };
  for (const group of Object.keys(retained)) {
    if (!replaced.includes(group))
      retained[group] = [...(selected[group] || [])];
  }
  return retained;
}

export function selectedGroundingPacket(extracted, selected, consent) {
  const packet = {
    consentVersion: groundingConsentVersion,
    requirements: pick(extracted.requirements, selected.requirements).map(
      normalizeSnippet,
    ),
    skills: pick(extracted.skills, selected.skills).map(normalizeSnippet),
    anchors: pick(extracted.anchors, selected.anchors).map(normalizeSnippet),
  };
  const count =
    packet.requirements.length + packet.skills.length + packet.anchors.length;
  if (!count) return null;
  if (!consent)
    throw new Error(
      "Agree to send only your selected snippets before starting.",
    );

  // The server rejects a list holding the same snippet twice, and rejecting it
  // means dropping every snippet in the packet, not just the repeat. `pick`
  // only rules out choosing one index twice, so two lines that read alike in
  // the document still arrive as a pair. Said here, because the alternative is
  // an interview that quietly runs with no grounding at all.
  for (const field of ["requirements", "skills", "anchors"]) {
    if (new Set(packet[field]).size !== packet[field].length) {
      throw new Error(
        "Two selected snippets are identical. Remove the repeat before starting.",
      );
    }
  }

  // Counted over the same text the server counts, which is why the snippets
  // are normalized above rather than at the point of use: the server measures
  // what it stores, and measuring the raw selection here would be counting a
  // different string and calling it the same budget.
  const bytes = [
    ...packet.requirements,
    ...packet.skills,
    ...packet.anchors,
  ].reduce((total, text) => total + encoder.encode(text).length, 0);
  if (bytes > maxGroundingPacketBytes) {
    throw new Error(
      "Selected snippets are too long. Select fewer or shorter snippets.",
    );
  }
  return packet;
}

export function storeGroundingPacket(storage, packet) {
  if (!packet) {
    try {
      storage.removeItem(groundingStorageKey);
    } catch {
      /* no grounding must remain usable */
    }
    return;
  }
  try {
    storage.setItem(groundingStorageKey, JSON.stringify(packet));
  } catch {
    throw new Error(
      "Selected snippets could not be stored temporarily. Clear grounding to start normally.",
    );
  }
}

export function consumeGroundingPacket(storage) {
  let raw;
  try {
    raw = storage.getItem(groundingStorageKey);
  } catch {
    return null;
  }
  try {
    storage.removeItem(groundingStorageKey);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value?.consentVersion === groundingConsentVersion ? value : null;
  } catch {
    return null;
  }
}

export function groundingSnippets(group, values) {
  // Every combination of checkboxes must fit the packet, including Unicode.
  const byteLimit = Math.floor(maxGroundingPacketBytes / maxSnippets);
  const candidates = values.map((value) => {
    const characters = [...stripListMarker(normalizeSnippet(value))].slice(
      0,
      textLimit,
    );
    let bytes = 0;
    let length = 0;
    for (const character of characters) {
      bytes +=
        character === '"' || character === "\\"
          ? 2
          : encoder.encode(character).length;
      if (bytes > byteLimit) break;
      length += 1;
    }
    return characters.slice(0, length).join("").trimEnd();
  });
  return [...new Set(candidates.filter((value) => /\p{L}/u.test(value)))].slice(
    0,
    limits[group],
  );
}

function pick(values = [], indexes = []) {
  return [...new Set(indexes)]
    .filter(
      (index) => Number.isInteger(index) && index >= 0 && index < values.length,
    )
    .map((index) => values[index]);
}
