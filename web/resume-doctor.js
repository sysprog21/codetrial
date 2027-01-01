import {
  achievementKinds,
  monthNumber,
  ongoingDate,
  resumeDateParts,
} from "./resume-document.js";

const earlyOrder = [
  "summary",
  "education",
  "awards",
  "work",
  "projects",
  "publications",
];
const laterOrder = [
  "summary",
  "work",
  "awards",
  "education",
  "projects",
  "publications",
];
// The doctor judges American English resumes: its words and conventions are
// American English ones, whatever languages the decomposer reads.
const internship = /\bintern(?:ship)?\b/iu;
const fullTime = /\bfull[- ]time\b/iu;
const partTime = /\bpart[- ]time\b/iu;
const firstPerson = /^(?:i|me|my|mine|myself|we|us|our|ours|ourselves)$/iu;
// Ranges (dash or "to") can span I to X; comma/"and" lists starting at I
// continue with II, so prose like "I, X and Y" still flags "I".
const romanNumeralContinuation =
  /^\s*(?:(?:[\u2013\u2014-]\s*|to\s+)(?:I{2,3}|IV|VI{0,3}|IX|X)|(?:,\s*|\s+and\s+)II)(?![\p{Alphabetic}\p{Number}]|[.'\u2019-][\p{Alphabetic}\p{Number}])/u;
const productNames = [
  "GitHub",
  "GitLab",
  "MySQL",
  "PostgreSQL",
  "JavaScript",
  "TypeScript",
  "Node.js",
  "Wi-Fi",
  "LinkedIn",
  "macOS",
  "iOS",
  "Kubernetes",
  "Python",
];
const productCase = new Map(
  productNames.map((name) => [name.toLowerCase(), name]),
);
const activity =
  "patch(?:es)?|pull requests?|projects?|commits?|PRs?|repositories|repo(?:sitory)?s?";
// A match starts only where a number does: started inside a long run of
// "1,1,1..." the chain would rescan the rest of the run from every digit.
const chain = "(?<!\\p{Nd}[,.]?)\\p{Nd}+(?:[,.]\\p{Nd}+)*";
const number = `${chain}\\+?`;
// Match the whole value or range at the unit's offset. A dash may join
// two numbers, but it cannot make an identifier's suffix a duration.
// Achievement rules scan numeric runs permissively. Suppressing a pronoun
// finding requires a complete value with valid grouping and at most one dot.
const magnitude = String.raw`(?:(?:\p{Nd}{1,3}(?:,\p{Nd}{3})+|\p{Nd}+)(?:\.\p{Nd}+)?|\.\p{Nd}+)`;
const measurementStart = String.raw`(?<![\p{Alphabetic}\p{Number}\p{Mark}_,./:+\p{Pd}\u2212]|[\p{Alphabetic}\p{Number}\p{Mark}_]['\u2018\u2019])`;
const sign = String.raw`[+\-\u2212]`;
const microseconds = new RegExp(
  String.raw`(?<=${measurementStart}(?:\+\/?[-\u2212]|${sign})?${magnitude}(?:[\p{Pd}\u2212]${sign}?${magnitude})?\+?(?:\s+|[\u2010\u2011]))us`,
  "iuy",
);
// Whether the `us` at `offset` in `text` is the unit after a number.
const isMicroseconds = (text, offset) => {
  microseconds.lastIndex = offset;
  return microseconds.test(text);
};
// One word may qualify a count ("3 different projects"), unless it is a unit,
// which makes the number a measure ("300 hours across projects").
const unit =
  "ms|us|\u00b5s|ns|sec(?:onds?)?|minutes?|hours?|days?|weeks?|months?|years?|kb|mb|gb|tb|bytes?|times|x|percent";
const countOnly = new RegExp(
  `${number}\\s+(?:(?:open[- ]source|(?!(?:${unit})\\b)[\\p{L}-]+)\\s+)?(?:${activity})\\b|\\b(?:${activity})\\s*[:=]\\s*${number}`,
  "giu",
);
// "90% of the stack" is a share, which a model may still read as a result.
const share = new RegExp(`${chain}\\s*%\\s+of\\b`, "giu");
const unitHyphen = "[-\\u2010\\u2011]";
const unitGap = `(?:\\s*|${unitHyphen})`;
// A separator before "s" keeps "90s" from reading as a duration.
const shortUnit = `${unitGap}(?:x|ms|us|sec)|(?:\\s+|${unitHyphen})s`;
const measurementUnit = `(?:\\s*[%\\u00d7]|(?<short>${shortUnit})\\b|${unitGap}(?:\u00b5s|ns|seconds?|minutes?|hours?|days?|[kmgt]b|bytes?|requests?\\/s|ops\\/s)\\b)`;
const afterYear = new RegExp(`^${measurementUnit}`, "iu");
function stripDate(date, offset, text) {
  const match = afterYear.exec(text.slice(offset + date.length));
  if (!match) return "";
  // Only short units need exact case. "US" can follow a year, but "us"
  // measures time. Both "bytes" and "Bytes" measure storage.
  const { short } = match.groups;
  return short && short !== short.toLowerCase() ? "" : date;
}

// "From 18 ms to 9 ms" is a change; the span between is bounded so a line of
// many "from 1" is not rescanned to its end from each one.
const quantifier = new RegExp(
  `${chain}${measurementUnit}|\\bfrom\\s+\\p{Nd}[^.!?]{0,120}?\\bto\\s+\\p{Nd}`,
  "iu",
);

export function wordTokens(text) {
  return [
    ...text.matchAll(
      /[\p{Alphabetic}\p{Number}]+(?:[.'\u2019-][\p{Alphabetic}\p{Number}]+)*/gu,
    ),
  ];
}

function monthIndex(text, now) {
  if (ongoingDate.test(text)) return { value: now, format: "" };
  const plain = /^(\d{4})$/u.exec(text);
  if (plain) return { year: Number(plain[1]), format: "year" };
  const iso = /^(\d{4})-(\d{1,2})$/u.exec(text);
  const numeric = /^(\d{1,2})[/.](\d{4})$/u.exec(text);
  if (iso || numeric) {
    const [year, month] = iso ? [iso[1], iso[2]] : [numeric[2], numeric[1]];
    if (Number(month) < 1 || Number(month) > 12) return null;
    return {
      value: Number(year) * 12 + Number(month) - 1,
      format: iso ? "iso" : text.includes("/") ? "slash" : "dot",
    };
  }
  const named = /^(\p{L}+)[.]? (\d{4})$/u.exec(text);
  if (!named) return null;
  const month = monthNumber(named[1]);
  if (month < 0) return null;
  return { value: Number(named[2]) * 12 + month, format: "named" };
}

function range(entry, now) {
  const parts = resumeDateParts(entry.date);
  if (!parts) return null;
  const end = monthIndex(parts[2], now);
  if (!end) return null;
  // A bare month takes the year its range ends in.
  const bare = () => {
    const month = monthNumber(parts[1].replace(/[.]$/u, ""));
    return end.format === "named" && month >= 0
      ? { value: Math.floor(end.value / 12) * 12 + month, format: "named" }
      : null;
  };
  const start = monthIndex(parts[1], now) ?? bare();
  return start ? { start, end } : null;
}
const firstMonth = (time) => time.value ?? time.year * 12;
const lastMonth = (time) => time.value ?? time.year * 12 + 11;
// Certainly later, whichever month a bare year means.
const after = (time, other) => firstMonth(time) > lastMonth(other);

function seniority(work, dates, now) {
  let minimum = 0;
  let maximum = 0;
  const fullTimeRanges = [];
  for (const entry of work) {
    const label = `${entry.title} ${entry.organization}`;
    const explicit = fullTime.test(label);
    if (internship.test(label) || (!explicit && partTime.test(label))) continue;
    const period = dates.get(entry.id);
    if (
      !explicit ||
      partTime.test(label) ||
      !period ||
      lastMonth(period.end) < firstMonth(period.start) ||
      firstMonth(period.start) > now ||
      firstMonth(period.end) > now
    )
      return null;
    fullTimeRanges.push(period);
  }
  fullTimeRanges.sort((a, b) => firstMonth(a.start) - firstMonth(b.start));
  let previousEnd = -1;
  for (const { start, end } of fullTimeRanges) {
    if (firstMonth(start) <= previousEnd) return null;
    minimum += Math.max(1, firstMonth(end) - lastMonth(start) + 1);
    maximum += Math.min(now, lastMonth(end)) - firstMonth(start) + 1;
    previousEnd = lastMonth(end);
  }
  if (minimum >= 24) return "experienced";
  return maximum < 24 ? "early" : null;
}

export function achievementNumbers(text) {
  const withoutCounts = text.replace(countOnly, "");
  const rest = withoutCounts
    .replace(/\b(?:1[89]|20)\d0['\u2019]?s\b/giu, "")
    .replace(/\bfrom\s+(?:19|20)\d{2}\s+to\s+(?:19|20)\d{2}\b/giu, stripDate)
    .replace(/\b(?:in|since|during)\s+(?:19|20)\d{2}\b(?![,.]\d)/giu, stripDate)
    .replace(/\bv(?:ersion\s+)?\d+(?:\.\d+)*\b/giu, "");
  return {
    count: withoutCounts !== text,
    other: /\p{Nd}/u.test(rest),
    clear: quantifier.test(rest.replace(share, "")),
  };
}

const finding = (rule, tier, reason, itemIds = [], wordIndex = null) => ({
  rule,
  tier,
  reason,
  itemIds,
  wordIndex,
});

function entryFindings(analysis, sections, dates, now, quantified) {
  const formats = new Set();
  let uncertainResults = false;
  for (const section of sections) {
    let previous;
    for (const entry of section.entries) {
      const ids = entry.items.map(({ id }) => id);
      const period = range(entry, now);
      if (period) {
        dates.set(entry.id, period);
        const { start, end } = period;
        // A degree may end in an expected graduation date.
        if (
          lastMonth(end) < firstMonth(start) ||
          firstMonth(start) > now ||
          (firstMonth(end) > now && section.kind !== "education")
        ) {
          analysis.push(finding("dates", "suggestion", "invalid_range", ids));
        }
        // Newest first is by end date; entries ending together, such as two
        // current roles, go by start date.
        if (
          previous &&
          (after(end, previous.end) ||
            (!after(previous.end, end) && after(start, previous.start)))
        ) {
          analysis.push(finding("dates", "suggestion", "newest_first", ids));
        }
        previous = period;
        for (const { format } of [start, end]) if (format) formats.add(format);
      } else if (section.kind === "work") {
        analysis.push(finding("dates", "suggestion", "missing_date", ids));
      }
      if (section.kind !== "work" && section.kind !== "projects") continue;
      // A telephone number is not a result, and no model is asked about it.
      const numbers = entry.items
        .filter(({ contact }) => !contact)
        .map(({ id, text }) => ({
          ...achievementNumbers(text),
          verdict: quantified.get(id),
        }));
      const candidates = numbers.filter(({ other }) => other);
      // A model judges only what the local rule leaves unclear.
      const result = candidates.some(
        ({ clear, verdict }) => clear || verdict === true,
      );
      if (result) continue;
      if (candidates.some(({ verdict }) => verdict === undefined)) {
        uncertainResults = true;
      } else {
        analysis.push(
          finding(
            "achievement",
            "error",
            !candidates.length && numbers.some(({ count }) => count)
              ? "activity_count"
              : "no_result",
            ids,
          ),
        );
      }
    }
  }
  if (formats.size > 1)
    analysis.push(finding("dates", "suggestion", "mixed_formats"));
  return uncertainResults;
}

function wordingFindings(analysis, sections) {
  for (const { entries, kind } of sections) {
    for (const { items } of entries) {
      for (const { id, text, contact } of items) {
        if (contact) continue;
        const words = wordTokens(text);
        if (achievementKinds.has(kind) && words.length > 30) {
          analysis.push(finding("wording", "suggestion", "long_bullet", [id]));
        }
        for (const [index, { 0: word, index: offset }] of words.entries()) {
          const stem = word.replace(/['\u2019]s$/iu, "");
          const canonical = productCase.get(stem.toLowerCase());
          if (canonical && stem !== canonical) {
            analysis.push(
              finding("wording", "error", "product_case", [id], index),
            );
          }
          if (
            kind !== "skills" &&
            (firstPerson.test(word) ||
              /^(?:i|we)['\u2019](?:m|re|ve|d|ll)$/iu.test(word)) &&
            !(word === "US" || word === "ME") &&
            !(/^us$/iu.test(word) && isMicroseconds(text, offset)) &&
            // "Engineer I" or "Algorithms I" is a level or a course: a
            // name goes before it, and no lower-case verb follows it.
            !(
              word === "I" &&
              (/^(?:phase|type|grade|level|chapter|part|class)$/iu.test(
                words[index - 1]?.[0],
              ) ||
                (index > 0 &&
                  /^\p{Lu}/u.test(words[index - 1][0]) &&
                  !/^\p{Ll}/u.test(words[index + 1]?.[0] ?? "")) ||
                romanNumeralContinuation.test(text.slice(offset + word.length)))
            )
          ) {
            analysis.push(
              finding("wording", "suggestion", "first_person", [id], index),
            );
          }
        }
      }
    }
  }
}

export function assessResume(
  resume,
  {
    group,
    classifications = new Map(),
    quantified = new Map(),
    today = new Date(),
  } = {},
) {
  const now = today.getUTCFullYear() * 12 + today.getUTCMonth();
  const sections = resume.sections.map((section) => ({
    ...section,
    kind: classifications.get(section.id) ?? section.kind,
  }));
  const dates = new Map();
  const findings = [];
  const uncertainResults = entryFindings(
    findings,
    sections,
    dates,
    now,
    quantified,
  );
  wordingFindings(findings, sections);
  const work = sections
    .filter(({ kind }) => kind === "work")
    .flatMap(({ entries }) => entries);
  const assessedGroup = group ?? seniority(work, dates, now);
  const assessOrder =
    assessedGroup !== null &&
    sections.some(({ kind }) => kind !== "skills") &&
    sections.every(({ kind, header }) => kind !== "unknown" || header);
  if (assessOrder) {
    const order = assessedGroup === "early" ? earlyOrder : laterOrder;
    const places = sections
      .filter(({ kind }) => order.includes(kind))
      .map(({ kind }) => order.indexOf(kind));
    if (places.some((place, index) => index > 0 && place < places[index - 1])) {
      findings.push(finding("section_order", "error", "order"));
    }
  }
  if (!sections.some(({ kind }) => kind === "summary")) {
    findings.push(finding("summary", "suggestion", "missing_summary"));
  }
  if (resume.hasPhoto)
    findings.push(finding("photo", "suggestion", "portrait"));
  return { findings, group: assessedGroup, assessOrder, uncertainResults };
}

export const findingMessages = Object.freeze({
  no_result: "Add a quantified result to this entry.",
  activity_count:
    "Measure the effect of the work. Project, patch, and similar activity counts alone do not show a result.",
  order: "Reorder these sections for your full-time work experience.",
  mixed_formats: "Use one date format throughout.",
  missing_date: "Add a readable date range for this role.",
  invalid_range: "Check the start and end dates for this entry.",
  newest_first: "Consider listing the newest entry first.",
  product_case: "Use the official capitalization for this product name.",
  first_person: "Consider omitting this first-person pronoun.",
  long_bullet: "Consider shortening this bullet.",
  missing_summary: "Consider adding a short summary.",
  portrait: "Consider removing the large image from the resume.",
  vague_adjective: "Replace this vague description with a specific detail.",
  no_object: "State what you changed or delivered.",
  misspelled: "Check the spelling of this word.",
});
