import { normalizeSnippet, stripListMarker } from "./document-text.js";
import { achievementKinds, decomposeResume } from "./resume-document.js";
import { decomposeJd } from "./job-description.js";
import { hasPortrait } from "./resume-photo.js";

export const groundingStorageKey = "codetrial.interview-grounding.v1";
export const groundingConsentVersion = 1;
/// The pasted JD, and the text a resume PDF yields, each fit in this.
export const maxGroundingTextBytes = 64 * 1024;
// Embedded fonts and images can dwarf the text, which has its own cap.
export const maxGroundingPdfBytes = 4 * 1024 * 1024;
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

/// Which snippet groups each document supplies.
export const groundingGroups = {
  jd: ["requirements"],
  resume: ["skills", "anchors"],
};

/// The candidate pastes the JD: it is usually a web page, and copying its
/// text is quicker than saving it as a file to upload. Blank text is no
/// document, as a file input with no file is, and reads as null.
export function parseJobDescription(text) {
  // Measured first: a whole web page pasted by mistake is refused before any
  // other work is done on it.
  if (encoder.encode(text).length > maxGroundingTextBytes) {
    throw new Error("The job description must be 64 KiB or smaller.");
  }
  if (!normalizeSnippet(text)) return null;
  const items = decomposeJd(text.split(/\r?\n/));
  return {
    requirements: groundingSnippets(
      "requirements",
      items.map(({ text }) => text),
    ),
    items,
  };
}

/// A resume is always a one-page PDF: its layout is what the doctor reads.
/// `extractPdfText` is a seam for the Node tests, which cannot run pdf.js; the
/// browser always takes the default.
export async function parseResumeFile(
  file,
  { extractPdfText = readPdfText } = {},
) {
  if (!file) throw new Error("Choose a PDF resume.");
  const pdf = await pdfFileText(file, extractPdfText);
  const resume = {
    ...decomposeResume(pdf.items),
    hasPhoto: pdf.hasPhoto ?? null,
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
        achievementKinds.has(kind) || (kind === "unknown" && !heading),
    )
    .flatMap(({ entries }) =>
      entries.flatMap(({ items }) =>
        items.filter(({ contact }) => !contact).map(({ text }) => text),
      ),
    );
  return {
    skills: groundingSnippets("skills", skills),
    anchors: groundingSnippets("anchors", anchors),
    resume,
  };
}

async function pdfFileText(file, extractPdfText) {
  if (file.size === 0) throw new Error("The file is empty.");
  if (file.size > maxGroundingPdfBytes)
    throw new Error("The PDF must be 4 MiB or smaller.");
  const bytes = new Uint8Array(await file.arrayBuffer());

  // Judged by the header, which may sit anywhere in the first kilobyte, and
  // not by the name or the type: a platform with no PDF handler reports an
  // empty type. Checked before pdf.js is fetched at all, so another kind of
  // file costs nothing to refuse.
  if (!latin1(bytes.subarray(0, 1024)).includes("%PDF-")) {
    throw new Error("The file is not a PDF. Upload the resume as a PDF.");
  }
  let pdf;
  try {
    pdf = await extractPdfText(bytes);
  } catch (error) {
    if (error?.name === "PasswordException")
      throw new Error("The PDF is password-protected.");
    if (error?.name === pdfReaderMissing) {
      throw new Error(
        "The PDF reader did not load. Reload the page and choose the resume again.",
      );
    }
    throw new Error("The PDF could not be read.");
  }
  if (pdf.pageCount > 1) {
    throw new Error(
      `The PDF has ${pdf.pageCount} pages and is a CV. Upload a one-page resume.`,
    );
  }
  const text = pdf.items
    .map((item) => item.str + (item.hasEOL ? "\n" : ""))
    .join("");
  if (!/\p{L}/u.test(text)) {
    throw new Error(
      "The PDF has no selectable text. A scanned document needs a text version.",
    );
  }
  if (encoder.encode(text).length > maxGroundingTextBytes) {
    throw new Error("The PDF's text must be 64 KiB or smaller.");
  }
  return pdf;
}

function latin1(bytes) {
  return String.fromCharCode(...bytes);
}

/// Absolute, so the import and the worker resolve against the site rather
/// than against this module, which is what they would do from a page under a
/// deeper path.
const pdfjsBase = "/vendor/pdfjs/";

/// The name `readPdfText` tags its own refusal with, so `pdfFileText` can
/// tell it from a file pdf.js could not parse. Exported for the tests'
/// stand-in, which has to throw what the real one throws.
export const pdfReaderMissing = "PdfReaderMissing";

/// Text only: no page is drawn, so nothing pdf.js needs for drawing is
/// fetched or vendored. See web/vendor/pdfjs/README.md for what that leaves
/// out and why it does not matter here.
async function readPdfText(bytes) {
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
    // first page of a CV and reporting success would leave the candidate with
    // fewer snippets and no reason for it. No page is read; `pdfFileText`
    // refuses the count.
    if (doc.numPages > 1) return { pageCount: doc.numPages, items: [] };
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    const hasPhoto = content.items.some((item) => /\p{L}/u.test(item.str ?? ""))
      ? await page
          .getOperatorList()
          .then((list) => hasPortrait(list, pdfjs.OPS, page))
          .catch(() => null)
      : null;
    return {
      pageCount: doc.numPages,
      items: content.items.filter((item) => typeof item.str === "string"),
      hasPhoto,
    };
  } finally {
    // Ends the worker along with the document. A candidate who picks one
    // resume and then another would otherwise hold two parsers for the session.
    // Its own failure is swallowed, so it cannot replace the error that says
    // what was wrong with the file.
    await task.destroy().catch(() => {});
  }
}

export function retainedSelection(selected, kind) {
  const replaced = groundingGroups[kind];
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
