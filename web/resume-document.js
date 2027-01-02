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
// English and German spellings of each month, January first: the range
// pattern below and the doctor's month arithmetic read the same table.
const monthSpellings = [
  "jan(?:uary|uar)?",
  "feb(?:ruary|ruar)?",
  "mar(?:ch)?|m\u00e4r(?:z)?",
  "apr(?:il)?",
  "may|mai",
  "jun(?:e|i)?",
  "jul(?:y|i)?",
  "aug(?:ust)?",
  "sep(?:t(?:ember)?)?",
  "oct(?:ober)?|okt(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?|dez(?:ember)?",
];
const monthPatterns = monthSpellings.map(
  (spelling) => new RegExp(`^(?:${spelling})$`, "iu"),
);
const ongoing = "present|current|heute|now|aktuell";
const monthOnly = `(?:${monthSpellings.join("|")})[.]?`;
const month = `(?:${monthOnly} |\\d{1,2}[/.])?`;
const year = "(?:19|20)\\d{2}";
const dateValue = `(?:${year}-\\d{1,2}|${month}${year})`;
const season =
  "spring|summer|fall|autumn|winter|fr\u00fchling|fruehling|sommer|herbst";
// Header labels can identify an entry without supplying a calendar range.
const dateLabel = new RegExp(
  `^(?:(?:(?:${season})\\s+)?${year}|${ongoing}|${dateValue})$`,
  "iu",
);
const titleAbbreviations =
  /(?<!\S)(?:(?:Dr|Mr|Mrs|Ms|Prof|St|Inc|Corp|Ltd|Co|Jr|Sr)\.|(?:\p{L}\.)+)(?=\s|$)/giu;
// "Jun - Aug 2024" names its year once, and a range may sit in parentheses.
const date = new RegExp(
  `(?<![\\p{L}\\p{N}])\\(?(${dateValue}|${monthOnly})\\s*(?:[-\\u2013\\u2014]|to|bis)\\s*(${dateValue}|${ongoing})\\)?$`,
  "iu",
);
const letterSpaced = /^(?:\p{L}\s+){2,}\p{L}$/u;

// The sections whose items are achievements: they anchor interview questions,
// go to the model review, and are held to the bullet-length rule.
export const achievementKinds = new Set(["work", "projects", "awards"]);

export const ongoingDate = new RegExp(`^(?:${ongoing})$`, "iu");

// The zero-based month a spelled month names, or -1.
export function monthNumber(word) {
  return monthPatterns.findIndex((pattern) => pattern.test(word));
}

export function resumeDateParts(text) {
  // Parentheses count only in a pair: "(Remote, 2020 - 2022)" is no range.
  const parts = text.match(date);
  return parts && parts[0].startsWith("(") === parts[0].endsWith(")")
    ? parts
    : null;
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

const span = (runs) => ({
  x: runs[0].x,
  right: Math.max(...runs.map(({ right }) => right)),
});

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
      // A marker alone in its run: a glyph, or a hyphen with nothing after it.
      const marker =
        run && !stripListMarker(`${run.text} `) && gap <= item.size * 4;
      if (!run || (gap > Math.max(14, item.size * 1.6) && !marker)) {
        runs.push({ ...item, parts: [{ ...item, start: 0 }] });
        continue;
      }
      const separator = gap > item.size * 0.16 ? " " : "";
      run.parts.push({ ...item, start: run.text.length + separator.length });
      run.text += separator + item.text;
      run.right = Math.max(run.right, item.right);
      run.size = Math.max(run.size, item.size);
    }
    return runs
      .map(({ parts, ...run }) => {
        const dateAt = parts.findIndex((part, offset) => {
          if (offset === 0) return false;
          const suffix = normalizeSnippet(run.text.slice(part.start));
          return (
            suffix && (dateLabel.test(suffix) || resumeDate(suffix) === suffix)
          );
        });
        if (dateAt > 0) {
          const start = parts[dateAt].start;
          run.dateColumn = span(parts.slice(dateAt));
          const prefix = run.text.slice(0, start);
          const label = run.text.slice(start);
          if (
            dateLabel.test(normalizeSnippet(label)) &&
            !dateLabel.test(normalizeSnippet(run.text)) &&
            (/\s$/u.test(prefix) || /^\s/u.test(label))
          ) {
            run.projectParts = [
              {
                text: normalizeSnippet(prefix),
                ...span(parts.slice(0, dateAt)),
              },
              { text: normalizeSnippet(label), ...run.dateColumn },
            ];
          }
        }
        return { ...run, text: normalizeSnippet(run.text) };
      })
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
      previous.dateColumn = { x: line.x, right: line.right };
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

// A heading in a column: a known one, or an unrecognized label set at least
// as large as the column's own heading, so a short skill such as "SQL" is not.
const columnHeading = (line, size) =>
  Boolean(
    headingKind(line.text) ||
    (line.size >= size - 0.5 && matchedHeading(line, undefined, false)),
  );

function columnSplit(lines) {
  const headingLines = lines.filter(({ text }) => headingKind(text));
  const size = Math.min(...headingLines.map((line) => line.size));
  const leftmost = Math.min(
    ...lines.filter((line) => columnHeading(line, size)).map(({ x }) => x),
  );
  for (const start of headingLines.filter(({ x }) => x > leftmost + 8)) {
    const gutter = start.x - 8;
    const chain = rightColumn(lines, gutter, start);
    const top = chain[0].y;
    const bottom = chain.at(-1).y;
    const next = lines.find(
      (line) =>
        line.x < gutter &&
        line.y < bottom - 3 &&
        columnHeading(line, start.size),
    );
    const floor = next ? next.y + 3 : -Infinity;
    const band = lines.filter(({ y }) => y <= top + 3 && y > floor);
    const crossing = band.filter(
      (line) => line.x < gutter && line.right > gutter,
    );
    // Below a gap the column goes on until a left line crosses the gutter; a
    // date there is the column's unless a left line shares its baseline.
    const below = (line) =>
      line.y < bottom - 3 &&
      line.x >= gutter &&
      !crossing.some(({ y }) => y < bottom - 3 && y > line.y - 3) &&
      !(
        isDateRun(line) &&
        band.some(
          (other) => other.x < gutter && Math.abs(other.y - line.y) <= 3,
        )
      );
    const right = band.filter(
      (line) =>
        chain.includes(line) ||
        (line.x >= gutter && isDateRun(line) && line.y >= bottom - 3) ||
        below(line),
    );
    const left = band.filter((line) => !right.includes(line));
    if (
      chain.length < 2 ||
      !left.some((line) => columnHeading(line, start.size)) ||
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

function positionedLines(items) {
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

const isBulletLine = (line) =>
  line !== undefined && stripListMarker(line.text) !== line.text;

const workRoleWord =
  /(?:\p{L}\s+lead|\b(?:engineer\w*|developer|architect|manager|director|analyst|scientist|researcher|assistant|specialist|consultant|designer|administrator|coordinator|officer|president|founder|instructor|professor|lecturer|fellow|intern))\b/iu;
const workLocation =
  /^[\p{L}][\p{L} .'\u2019-]*(?:, \p{Lu}\p{L}*(?:-\p{L}+)*(?: (?:(?:and|of|de|do|da|del|la) )?\p{Lu}\p{L}*(?:-\p{L}+)*)*)+$/u;
const internshipLabel =
  /^(?:(?:spring|summer|fall|autumn|winter|(?:19|20)\d{2}|(?:full|part)[- ]time|(?:software |electrical |mechanical |civil )?engineering|computer science|data science|research) ){0,3}internship$/iu;

export const fullTime = /\bfull[- ]time\b/iu;
export const partTime = /\bpart[- ]time\b/iu;

const paragraphGap = (above, line) =>
  Boolean(above && above.y - line.y > 2 * Math.max(above.size, line.size));
const continuesHeader = (line, previous) =>
  !line.large && !line.blankBefore && !paragraphGap(previous, line);

const seniorityProse = (text) =>
  /\binternship\b/iu.test(text) || fullTime.test(text) || partTime.test(text);

function workSubtitle(line) {
  if (
    internshipLabel.test(line.text) ||
    /^(?:remote|hybrid|on-?site)$/iu.test(line.text)
  ) {
    return !entryFields(line.text, "").organization;
  }
  const location =
    !/\sat\s/iu.test(line.text) &&
    !/\b(?:inc|llc|ltd|corp|gmbh|plc)\.?(?:,|$)/iu.test(line.text) &&
    !/\bCo\.?(?:,|$)/u.test(line.text) &&
    workLocation.test(line.text);
  return (
    location && !workRoleWord.test(line.text) && !seniorityProse(line.text)
  );
}

const leadingProjectProse =
  /^(?:used|built|written|designed)\s(?:for|in|with|to|by)\s/iu;
const midlineProjectProse = /\sused\s(?:for|in|with|to|by)\s/u;
const projectToolVersions =
  /^(?:[Bb]uilt|[Ww]ritten|[Dd]esigned)\s(?:with|in)\s(?:(?:\S+\s\d{1,2}(?:\.\d+)*|\d[\d,.]*%\s+(?:(?!(?:less|fewer|more|\p{Ll}+er)\s)\p{Ll}\S*\s+)?\p{Lu}\S*)(?:,|\sand)\s)*(?:\S+\s\d{1,2}(?:\.\d+)*|\d[\d,.]*%\s+(?:(?!(?:less|fewer|more|\p{Ll}+er)\s)\p{Ll}\S*\s+)?\p{Lu}\S*)(?=\s|$)/u;
const projectYear =
  /\b(?:(?:in|the|an?|our|spring|summer|fall|autumn|winter)\s(?:(?:early|late)\s)?(?:19|20)\d{2}(?:[-\u2013/](?:(?:19|20)\d{2}|\d{2}))?\b(?![,.]\d|[+%])|for\s(?:19|20)\d{2}(?=\shackathon(?:[.!?]?$|\s(?:at|in)\b)))/giu;
const projectFieldSeparator = /\s+(?:\||@|[\u2013\u2014-])\s+/u;
const quantifiedProjectProse = (text) =>
  text.split(" ").length >= 4 &&
  (leadingProjectProse.test(text) || midlineProjectProse.test(text)) &&
  !projectFieldSeparator.test(text) &&
  (/^[Uu]sed\sby\s(?:(?:over|about|around|nearly|almost|more\sthan|at\sleast)\s)?\d[\d,.]*(?:[kKmMbB]\b)?[+%]?\s+\p{Lu}/u.test(
    text,
  ) ||
    /(?<![\p{L}\d,.]|\p{L}-|\+\+|\p{Lu}\S*\s)\d+(?:[.,]\d+)*(?:%|(?:[kKmMbB]\b)?\+?\s+(?!(?:and|or|for|in|with|on|at|to|by)\b(?!-))\p{Ll})/u.test(
      text.replace(projectToolVersions, " ").replace(projectYear, " "),
    ));

function projectSubtitle(line, titleSize) {
  // A leading cue can describe a project in just a few words.
  if (leadingProjectProse.test(line.text))
    return !projectFieldSeparator.test(line.text);
  if (/\s(?:built|written|designed)\s(?:for|in|with|to|by)\s/iu.test(line.text))
    return false;
  if (entryFields(line.text, "").organization || /\d/u.test(line.text))
    return false;
  if (titleSize && line.size <= titleSize * 0.9) return true;
  return (
    line.text.split(" ").length >= 5 && midlineProjectProse.test(line.text)
  );
}

function isMetadataSubtitle(kind, line, previous, titleSize) {
  if (kind === "education" || !continuesHeader(line, previous)) return false;
  return kind === "work"
    ? workSubtitle(line)
    : projectSubtitle(line, titleSize);
}

function matchedHeading(line, section, first) {
  const [, label, inline] = line.text.match(/^([^:]+):\s*(.*)$/u) ?? [];
  const kind = headingKind(line.text) ?? (label && headingKind(label));
  if (kind) return { kind, heading: inline ? label : line.text, inline };
  if (first || isBulletLine(line) || resumeDate(line.text)) return null;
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
    ? text
        .slice(0, -dateRange.length)
        .replace(/(?<![\s|,\u2013\u2014-])[\s|,\u2013\u2014-]+$/u, "")
    : text;
  const [title = "", ...organization] = body.split(
    /\s+(?:\||[@\u2013\u2014-])\s+|\s+at\s+/iu,
  );
  return { title, organization: organization.join(" | "), date: dateRange };
}

export function projectHeader(
  lines,
  index,
  end,
  { entry, entryX, previous, dateColumns = [], continues = false } = {},
) {
  const line = lines[index];
  const row = lines.slice(index, end);
  const title = row.map(({ text }) => text).join(" ");
  const rowRange = resumeDate(title);
  const last = row.at(-1);
  // Read a joined final title fragment and label at their original positions.
  if (row.length > 1 && !rowRange && last.projectParts) {
    row.splice(-1, 1, ...last.projectParts);
  }
  const parts = row.map(({ text }) => text);
  const labelAt = parts.findIndex(
    (_, offset) => offset > 0 && dateLabel.test(parts.slice(offset).join(" ")),
  );
  const label = labelAt > 0 ? span(row.slice(labelAt)) : undefined;
  const alignedDate =
    label &&
    dateColumns.some(
      ({ x, right }) =>
        Math.abs(label.x - x) <= 3 || Math.abs(label.right - right) <= 3,
    );
  const titleRuns = labelAt > 1 ? row.slice(0, labelAt) : [];
  const titleGaps = titleRuns
    .slice(1)
    .map((run, offset) => run.x - titleRuns[offset].right);
  // An adjacent label can follow one title run or share the spacing
  // between several; neither placement requires the fixed date column.
  const adjacentDate =
    label &&
    Math.abs(line.x - entryX) <= 1 &&
    titleGaps.every((gap) => gap > 0 && gap <= line.size * 4) &&
    label.x - (titleRuns.at(-1) ?? line).right <=
      (titleGaps.length
        ? Math.max(...titleGaps) + Math.max(14, line.size * 1.6)
        : line.size * 4);
  // A larger gap after a bullet is a paragraph break, independent of
  // whether a short adjacent date occupies the section's date column.
  const preceding = lines[index - 1];
  const separated = isBulletLine(previous) && paragraphGap(preceding, line);
  const headerTitle = rowRange
    ? title.slice(0, -rowRange.length)
    : parts.slice(0, labelAt).join(" ");
  const opens = Boolean(
    end > index + 1 &&
    (rowRange ||
      (labelAt > 0 &&
        (alignedDate || adjacentDate || separated || line.large || !entry))) &&
    !/[.!?](?:\s|$)/u.test(headerTitle.replace(titleAbbreviations, "")) &&
    !continues &&
    (isBulletLine(lines[end]) || !entry || line.large),
  );
  return {
    title,
    rowRange,
    labelAt,
    column: label ?? lines[end - 1].dateColumn,
    opens,
  };
}

export function decomposeResume(source) {
  const lines =
    typeof source === "string" ? textLines(source) : positionedLines(source);
  const sections = [];
  let section;
  let entry;
  let entryX;
  let entryTitleSize;
  let previous;
  let itemLine;
  let number = 0;
  let headerThrough = -1;
  let dateColumns = [];
  const newSection = ({ kind, heading }) => {
    section = { id: ++number, kind, heading, entries: [] };
    sections.push(section);
    dateColumns = [];
    entry = undefined;
    entryX = undefined;
    entryTitleSize = undefined;
    previous = undefined;
  };
  const newEntry = (
    fields = entryFields("", ""),
    { x, size, dateColumn } = {},
  ) => {
    if (dateColumn) dateColumns.push(dateColumn);
    entryX = x;
    entryTitleSize = size;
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
      dateColumns = [];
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
    const projectResult =
      section.kind === "projects" &&
      !bullet &&
      !range &&
      quantifiedProjectProse(text);
    const item = entry?.items.at(-1);
    // An indented line, or a flush one going on in lower case from an
    // unfinished bullet, continues the last item.
    const continues =
      !bullet &&
      item &&
      previous &&
      !line.blankBefore &&
      (line.x > previous.x ||
        (previous === itemLine &&
          Math.abs(line.x - previous.x) <= 1 &&
          !/[.!?]$/u.test(item.text) &&
          /^[\p{Ll}\p{Nd}(]/u.test(text)));
    if (
      !bullet &&
      !range &&
      ["work", "projects", "education"].includes(section.kind)
    ) {
      const [next, following] = lines.slice(index + 1, index + 3);
      const nextText = next?.text ?? "";
      const nextRange = resumeDate(nextText);
      const later = following?.text ?? "";
      const sentence = /[.!?]$/u.test(text);
      // The last item wrapping flush left in lower case, as below.
      // A subtitle under a dated header names the organization, in runs a PDF
      // may split along one baseline ("Acme Systems", "San Francisco, CA").
      let end = index + 1;
      while (line.y !== undefined && Math.abs(lines[end]?.y - line.y) <= 3) {
        end += 1;
      }
      const header =
        section.kind === "projects"
          ? projectHeader(lines, index, end, {
              entry,
              entryX,
              previous,
              dateColumns,
              continues,
            })
          : undefined;
      if (header?.opens) {
        newEntry(entryFields(header.title, header.rowRange), {
          x: line.x,
          size: line.size,
          dateColumn: header.column,
        });
        headerThrough = end - 1;
        previous = lines[end - 1];
        continue;
      }
      if (header?.labelAt > 0) {
        headerThrough = end - 1;
        if (continues) {
          item.text += ` ${header.title}`;
        } else {
          addItem(header.title, line);
          previous = line;
        }
        continue;
      }
      if (
        entry?.date &&
        !projectResult &&
        entry.items.length === 0 &&
        isBulletLine(lines[end]) &&
        (!entry.organization ||
          (end === index + 1 &&
            isMetadataSubtitle(section.kind, line, previous, entryTitleSize) &&
            continuesHeader(lines[end], line))) &&
        !sentence
      ) {
        entry.organization = [
          entry.organization,
          ...lines.slice(index, end).map(({ text: part }) => part),
        ]
          .filter(Boolean)
          .join(" | ");
        headerThrough = end - 1;
        previous = lines[end - 1];
        continue;
      }
      // The organization may come first, above "Title | Jan 2024 - Present".
      const fields = nextRange ? entryFields(nextText, nextRange) : undefined;
      if (
        fields?.title &&
        !fields.organization &&
        !isBulletLine(next) &&
        !sentence &&
        !continues
      ) {
        newEntry({ ...fields, organization: text }, next);
        headerThrough = index + 1;
        previous = next;
        continue;
      }
      if (nextRange && nextText === nextRange) {
        newEntry(entryFields(text, ""), line);
        entry.date = nextRange;
        headerThrough = index + 1;
        previous = next;
        continue;
      }
      if (
        later &&
        later === resumeDate(later) &&
        nextText &&
        !isBulletLine(next) &&
        !headingKind(nextText)
      ) {
        newEntry({ title: text, organization: nextText, date: later }, line);
        headerThrough = index + 2;
        previous = following;
        continue;
      }
    }
    if (!["skills", "summary"].includes(section.kind) && range) {
      if (text === range && entry && !entry.date && !item) entry.date = range;
      else newEntry(entryFields(text, range), line);
    } else if (bullet) {
      if (text) addItem(text, line);
    } else if (continues) {
      item.text += ` ${text}`;
      continue;
    } else if (
      ["work", "projects"].includes(section.kind) &&
      !/[.!?]$/u.test(text) &&
      !(
        projectResult &&
        entry?.date &&
        entry.items.length === 0 &&
        continuesHeader(line, previous)
      ) &&
      (line.large || (lines[index + 1] && isBulletLine(lines[index + 1])))
    ) {
      newEntry(entryFields(text, ""), line);
    } else {
      addItem(text, line);
    }
    previous = line;
  }
  // Continuation lines are appended above, so an item is judged as contact
  // detail once its text is whole. No model, interview snippet or achievement
  // and wording rule reads one.
  for (const { entries } of sections) {
    for (const { items } of entries) {
      for (const item of items) item.contact = contactText(item.text);
    }
  }
  // An unrecognized section is part of the page header, kept from the model
  // request and the section order, when it is headed as contact, holds only
  // contact details, or is a bare title line above the first known section.
  let known = false;
  for (const section of sections) {
    const items = section.entries.flatMap(({ items }) => items);
    known ||= section.kind !== "unknown";
    section.header =
      section.kind === "unknown" &&
      (contactText(section.heading) ||
        (items.length > 0 && items.every(({ contact }) => contact)) ||
        (!known && items.length === 0));
  }
  return { sections };
}
