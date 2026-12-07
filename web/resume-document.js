import {
  contactText,
  normalizeSnippet,
  stripListMarker,
} from "./document-text.js";

const headings = new Map(
  Object.entries({
    summary: [
      "summary",
      "profile",
      "professional summary",
      "profil",
      "kurzprofil",
    ],
    education: ["education", "academic background", "ausbildung", "studium"],
    awards: [
      "awards",
      "honors",
      "honors and awards",
      "auszeichnungen",
      "preise",
    ],
    work: [
      "experience",
      "work experience",
      "professional experience",
      "employment",
      "employment history",
      "berufserfahrung",
      "berufspraxis",
    ],
    projects: [
      "projects",
      "selected projects",
      "open source",
      "open source contributions",
      "projekte",
      "open-source-projekte",
    ],
    publications: ["publications", "publikationen", "ver\u00f6ffentlichungen"],
    skills: [
      "technical skills",
      "skills",
      "technologies",
      "stack",
      "technische kenntnisse",
      "kenntnisse",
    ],
  }).flatMap(([kind, labels]) => labels.map((label) => [label, kind])),
);
const monthName =
  "jan(?:uary|uar)?|feb(?:ruary|ruar)?|mar(?:ch)?|m\u00e4r(?:z)?|apr(?:il)?|may|mai|jun(?:e|i)?|jul(?:y|i)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|okt(?:ober)?|nov(?:ember)?|dec(?:ember)?|dez(?:ember)?";
const month = `(?:(?:${monthName})[.]? |\\d{1,2}[/.])?`;
const year = "(?:19|20)\\d{2}";
const dateValue = `(?:${year}-\\d{1,2}|${month}${year})`;
const date = new RegExp(
  `(?<![\\p{L}\\p{N}])(${dateValue})\\s*(?:[-\\u2013\\u2014]|to|bis)\\s*(${dateValue}|present|current|heute|now|aktuell)$`,
  "iu",
);
const letterSpaced = /^(?:\p{L}\s+){2,}\p{L}$/u;

// An unrecognized section holding only contact details is part of the page
// header and is excluded from the model request and section order.
export function headerOnly({ kind, entries }) {
  return (
    kind === "unknown" &&
    entries.some(({ items }) => items.length > 0) &&
    entries.every(({ items }) => items.every(({ text }) => contactText(text)))
  );
}

export function resumeDateParts(text) {
  return text.match(date);
}

function resumeDate(text) {
  return resumeDateParts(text)?.[0] ?? "";
}

function headingKind(text) {
  const title = text.replace(/:\s*$/, "").trim().toLowerCase();
  return (
    headings.get(title) ??
    (letterSpaced.test(title)
      ? [...headings].find(
          ([label]) => label.replaceAll(" ", "") === title.replaceAll(" ", ""),
        )?.[1]
      : undefined)
  );
}

function textLines(text) {
  return text
    .split(/\r?\n/)
    .map((raw, index, lines) => ({
      text: normalizeSnippet(raw),
      x: raw.length - raw.trimStart().length,
      blankBefore: index > 0 && !lines[index - 1].trim(),
      blankAfter: index + 1 < lines.length && !lines[index + 1].trim(),
    }))
    .filter(({ text }) => text);
}

function runsAtBaseline(items) {
  const positioned = items
    .filter(({ str, transform }) => str?.trim() && transform?.length === 6)
    .map(({ str, transform: [, , , font, x, y], width, height }) => ({
      text: str,
      x,
      y,
      right: x + width,
      size: Math.abs(height || font) || 10,
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const item of positioned) {
    const row = rows.at(-1);
    if (row && row.y - item.y <= Math.min(3, item.size * 0.25)) {
      row.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }
  return rows.flatMap(({ items: row }) => {
    const runs = [];
    for (const item of row.sort((a, b) => a.x - b.x)) {
      const run = runs.at(-1);
      const gap = run ? item.x - run.right : 0;
      const marker = run && !stripListMarker(run.text) && gap <= item.size * 4;
      if (!run || (gap > Math.max(14, item.size * 1.6) && !marker)) {
        runs.push({ ...item });
        continue;
      }
      run.text += (gap > item.size * 0.16 ? " " : "") + item.text;
      run.right = Math.max(run.right, item.right);
      run.size = Math.max(run.size, item.size);
    }
    return runs
      .map((run) => ({ ...run, text: normalizeSnippet(run.text) }))
      .filter(({ text }) => text);
  });
}

const isDateRun = ({ text }) => resumeDate(text) === text;

// A date alone on its row belongs to the line before it on the same baseline.
function joinDates(lines) {
  const joined = [];
  for (const line of lines) {
    const previous = joined.at(-1);
    if (previous && Math.abs(previous.y - line.y) <= 3 && isDateRun(line)) {
      previous.text += ` | ${line.text}`;
      continue;
    }
    joined.push({ ...line });
  }
  return joined;
}

const closeBelow = (upper, lower) =>
  upper.y - lower.y <= 3.5 * Math.max(upper.size, lower.size);

// The lines of one column, followed up and down from its first heading: they
// stay right of the gutter, no left line crosses it between them, and no gap
// is wider than a few lines. A date is placed afterwards, since a main
// column's right-aligned dates sit beside whatever column is to their left.
function rightColumn(lines, gutter, start) {
  const crossing = lines.filter(
    (line) => line.x < gutter && line.right > gutter,
  );
  const crossed = (upper, lower) =>
    crossing.some(({ y }) => y < upper.y - 3 && y > lower.y + 3);
  const right = lines.filter((line) => line.x >= gutter && !isDateRun(line));
  const at = right.indexOf(start);
  let first = at;
  while (
    first > 0 &&
    closeBelow(right[first - 1], right[first]) &&
    !crossed(right[first - 1], right[first])
  )
    first -= 1;
  let last = at;
  while (
    last + 1 < right.length &&
    closeBelow(right[last], right[last + 1]) &&
    !crossed(right[last], right[last + 1])
  )
    last += 1;
  return right.slice(first, last + 1);
}

function columnSplit(lines) {
  const headingLines = lines.filter(({ text }) => headingKind(text));
  const leftmost = Math.min(...headingLines.map(({ x }) => x));
  for (const start of headingLines.filter(({ x }) => x > leftmost + 8)) {
    const gutter = start.x - 8;
    const chain = rightColumn(lines, gutter, start);
    const top = chain[0].y;
    const bottom = chain.at(-1).y;
    const next = lines.find(
      (line) =>
        line.x < gutter && line.y < bottom - 3 && headingKind(line.text),
    );
    const floor = next ? next.y + 3 : -Infinity;
    const band = lines.filter(({ y }) => y <= top + 3 && y > floor);
    const right = band.filter(
      (line) =>
        chain.includes(line) ||
        (line.x >= gutter && isDateRun(line) && line.y >= bottom - 3),
    );
    const left = band.filter((line) => !right.includes(line));
    if (
      chain.length < 2 ||
      !left.some(({ text }) => headingKind(text)) ||
      left.some((line) => line.right > gutter && line.y >= bottom - 3)
    )
      continue;
    return {
      before: lines.filter(({ y }) => y > top + 3),
      left,
      right,
      after: lines.filter(({ y }) => y <= floor),
    };
  }
  return null;
}

// Reading order: what is above a pair of columns, the left column, the right
// one, then what is below them. A column's first line starts no continuation
// of the column read before it.
function columnOrder(lines) {
  const split = columnSplit(lines);
  if (!split) return joinDates(lines);
  const [first, ...rest] = columnOrder(split.right);
  return [
    ...columnOrder(split.before),
    ...columnOrder(split.left),
    ...(first ? [{ ...first, columnStart: true }, ...rest] : []),
    ...columnOrder(split.after),
  ];
}

export function positionedLines(items) {
  const runs = runsAtBaseline(items);
  const sizes = runs.map(({ size }) => size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 10;
  const lines = runs.map((run) => ({
    ...run,
    large: run.size >= bodySize * 1.16,
  }));
  const firstHeading = lines.find(({ text }) => headingKind(text));
  if (!firstHeading) return joinDates(lines);
  return [
    ...joinDates(lines.filter(({ y }) => y > firstHeading.y + 3)),
    ...columnOrder(lines.filter(({ y }) => y <= firstHeading.y + 3)),
  ];
}

function matchedHeading(line, section, first) {
  const [, label, inline] = line.text.match(/^([^:]+):\s*(.*)$/u) ?? [];
  const kind = headingKind(line.text) ?? (label && headingKind(label));
  if (kind) return { kind, heading: inline ? label : line.text, inline };
  if (
    first ||
    stripListMarker(line.text) !== line.text ||
    resumeDate(line.text)
  )
    return null;
  const words = letterSpaced.test(line.text)
    ? [line.text]
    : line.text.split(" ");
  const capitals = /\p{Lu}/u.test(line.text) && !/\p{Ll}/u.test(line.text);
  const labelShape = /^[\p{L}][\p{L} &/-]*:?$/u.test(line.text);
  const separated =
    line.blankBefore && (line.blankAfter || !section || words.length > 1);
  if (
    labelShape &&
    words.length <= 6 &&
    (line.large || capitals || separated)
  ) {
    return { kind: "unknown", heading: line.text };
  }
  return null;
}

function entryFields(text, dateRange) {
  const body = dateRange
    ? text.slice(0, -dateRange.length).replace(/[\s|,\u2013\u2014-]+$/u, "")
    : text;
  const [title = "", ...organization] = body.split(
    /\s+(?:\||[@\u2013\u2014-])\s+|\s+at\s+/iu,
  );
  return { title, organization: organization.join(" | "), date: dateRange };
}

export function decomposeResume(source) {
  const lines =
    typeof source === "string" ? textLines(source) : positionedLines(source);
  const sections = [];
  let section;
  let entry;
  let previous;
  let itemLine;
  let number = 0;
  let headerThrough = -1;
  const newSection = ({ kind, heading }) => {
    section = { id: ++number, kind, heading, entries: [] };
    sections.push(section);
    entry = undefined;
    previous = undefined;
  };
  const newEntry = (fields = entryFields("", "")) => {
    entry = { id: ++number, ...fields, items: [] };
    section.entries.push(entry);
  };
  const addItem = (text, line) => {
    if (!entry) newEntry();
    entry.items.push({ id: ++number, text });
    itemLine = line;
  };
  for (const [index, line] of lines.entries()) {
    if (index <= headerThrough) continue;
    // A column that does not open with a heading opens like the page does.
    if (line.columnStart) {
      section = undefined;
      entry = undefined;
      previous = undefined;
    }
    const heading = matchedHeading(line, section, index === 0);
    if (heading) {
      newSection(heading);
      if (heading.inline) addItem(heading.inline, line);
      continue;
    }
    const text = stripListMarker(line.text);
    const bullet = text !== line.text;
    if (!section) {
      if (!bullet) continue;
      newSection({ kind: "unknown", heading: "" });
    }
    const range = bullet ? "" : resumeDate(text);
    if (
      !bullet &&
      !range &&
      ["work", "projects", "education"].includes(section.kind)
    ) {
      const [next, following] = lines.slice(index + 1, index + 3);
      const nextText = next?.text ?? "";
      const nextRange = resumeDate(nextText);
      const later = following?.text ?? "";
      if (nextRange && nextText === nextRange) {
        newEntry(entryFields(text, ""));
        entry.date = nextRange;
        headerThrough = index + 1;
        previous = next;
        continue;
      }
      if (
        later &&
        later === resumeDate(later) &&
        nextText &&
        stripListMarker(nextText) === nextText &&
        !headingKind(nextText)
      ) {
        newEntry({ title: text, organization: nextText, date: later });
        headerThrough = index + 2;
        previous = following;
        continue;
      }
    }
    const item = entry?.items.at(-1);
    if (!["skills", "summary"].includes(section.kind) && range) {
      if (text === range && entry && !entry.date && !item) entry.date = range;
      else newEntry(entryFields(text, range));
    } else if (bullet) {
      if (text) addItem(text, line);
    } else if (
      item &&
      previous &&
      !line.blankBefore &&
      (line.x > previous.x ||
        (previous === itemLine &&
          Math.abs(line.x - previous.x) <= 1 &&
          !/[.!?]$/u.test(item.text) &&
          /^[\p{Ll}\p{Nd}(]/u.test(text)))
    ) {
      item.text += ` ${text}`;
      continue;
    } else if (
      ["work", "projects"].includes(section.kind) &&
      !/[.!?]$/u.test(text) &&
      (line.large ||
        (lines[index + 1] &&
          stripListMarker(lines[index + 1].text) !== lines[index + 1].text))
    ) {
      newEntry(entryFields(text, ""));
    } else {
      addItem(text, line);
    }
    previous = line;
  }
  return { sections };
}
