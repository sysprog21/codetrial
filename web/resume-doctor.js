import { headerOnly, resumeDateParts } from "./resume-document.js";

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
const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const germanMonths = [
  "jan",
  "feb",
  "m\u00e4r",
  "apr",
  "mai",
  "jun",
  "jul",
  "aug",
  "sep",
  "okt",
  "nov",
  "dez",
];
const internship = /\b(?:intern(?:ship)?|praktik(?:um|ant(?:in)?))\b/iu;
const fullTime = /\b(?:full[- ]time|vollzeit)\b/iu;
const partTime = /\b(?:part[- ]time|teilzeit)\b/iu;
const current = /^(?:present|current|heute|now|aktuell)$/iu;
const firstPerson =
  /^(?:i|me|my|mine|myself|we|us|our|ours|ourselves|ich|mich|mein(?:e|en|er|em|es)?|wir|uns|unser(?:e|en|er|em|es)?)$/iu;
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
  "patch(?:es)?|pull requests?|projects?|commits?|PRs?|repositories|repo(?:sitory)?s?|projekte[n]?|beitr\u00e4ge";
const number = "\\p{Nd}+(?:[,.]\\p{Nd}+)*\\+?";
// One word may qualify a count ("3 different projects"), unless it is a unit,
// which makes the number a measure ("300 hours across projects").
const unit =
  "ms|sec(?:onds?)?|minutes?|hours?|days?|weeks?|months?|years?|kb|mb|gb|tb|bytes?|times|x|percent";
const countOnly = new RegExp(
  `${number}\\s+(?:(?:open[- ]source|(?!(?:${unit})\\b)[\\p{L}-]+)\\s+)?(?:${activity})\\b|\\b(?:${activity})\\s*[:=]\\s*${number}`,
  "giu",
);
// "90% of the stack" is a share, which a model may still read as a result.
const share = /\p{Nd}+(?:[.,]\p{Nd}+)*\s*%\s+of\b/giu;
const quantifier =
  /\p{Nd}+(?:[.,]\p{Nd}+)*\s*(?:[%\u00d7]|x\b|(?:ms|sec(?:onds?)?|minutes?|hours?|days?|kb|mb|gb|tb|bytes?|requests?\/s|ops\/s)\b)|\p{Nd}\s+s\b|\b(?:from|von)\s+\p{Nd}[^.!?]*\b(?:to|auf)\s+\p{Nd}/iu;

export function wordTokens(text) {
  return [
    ...text.matchAll(
      /[\p{Alphabetic}\p{Number}]+(?:[.'\u2019-][\p{Alphabetic}\p{Number}]+)*/gu,
    ),
  ];
}

function monthIndex(text, now) {
  if (current.test(text)) return { value: now, format: "" };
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
  const prefix = named[1].slice(0, 3).toLowerCase();
  const month = Math.max(months.indexOf(prefix), germanMonths.indexOf(prefix));
  if (month < 0) return null;
  return { value: Number(named[2]) * 12 + month, format: "named" };
}

function range(entry, now) {
  const parts = resumeDateParts(entry.date);
  if (!parts) return null;
  const start = monthIndex(parts[1], now);
  const end = monthIndex(parts[2], now);
  return start && end ? { start, end } : null;
}
const firstMonth = (time) => time.value ?? time.year * 12;
const lastMonth = (time) => time.value ?? time.year * 12 + 11;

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
      lastMonth(period.start) > now ||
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
    .replace(
      /\b(?:from|von)\s+(?:19|20)\d{2}\s+(?:to|bis)\s+(?:19|20)\d{2}\b/giu,
      "",
    )
    .replace(
      /\b(?:in|since|during|im|seit)\s+(?:19|20)\d{2}\b(?![,.]\d)/giu,
      "",
    )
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

function entryFindings(analysis, sections, dates, now) {
  const formats = new Set();
  let uncertainResults = false;
  for (const section of sections) {
    let previous = -1;
    for (const entry of section.entries) {
      const ids = entry.items.map(({ id }) => id);
      const period = range(entry, now);
      if (period) {
        dates.set(entry.id, period);
        const { start, end } = period;
        if (
          lastMonth(end) < firstMonth(start) ||
          firstMonth(start) > now ||
          firstMonth(end) > now
        ) {
          analysis.push(finding("dates", "suggestion", "invalid_range", ids));
        }
        if (previous >= 0 && firstMonth(start) > previous) {
          analysis.push(finding("dates", "suggestion", "newest_first", ids));
        }
        previous = lastMonth(start);
        for (const { format } of [start, end]) if (format) formats.add(format);
      } else if (section.kind === "work") {
        analysis.push(finding("dates", "suggestion", "missing_date", ids));
      }
      if (section.kind !== "work" && section.kind !== "projects") continue;
      const numbers = entry.items.map(({ text }) => achievementNumbers(text));
      if (
        numbers.some(({ other }) => other) &&
        !numbers.some(({ clear }) => clear)
      ) {
        uncertainResults = true;
      }
      if (!numbers.some(({ other }) => other)) {
        analysis.push(
          finding(
            "achievement",
            "error",
            numbers.some(({ count }) => count) ? "activity_count" : "no_result",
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
      for (const { id, text } of items) {
        const words = wordTokens(text);
        if (
          ["work", "projects", "awards"].includes(kind) &&
          words.length > 30
        ) {
          analysis.push(finding("wording", "suggestion", "long_bullet", [id]));
        }
        for (const [index, [word]] of words.entries()) {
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
            !(
              word === "I" &&
              /^(?:phase|type|grade|level|chapter|part|class)$/iu.test(
                words[index - 1]?.[0],
              )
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
  { group, classifications = new Map(), today = new Date() } = {},
) {
  const now = today.getUTCFullYear() * 12 + today.getUTCMonth();
  const sections = resume.sections.map((section) => ({
    ...section,
    kind: classifications.get(section.id) ?? section.kind,
  }));
  const dates = new Map();
  const findings = [];
  const uncertainResults = entryFindings(findings, sections, dates, now);
  wordingFindings(findings, sections);
  const work = sections
    .filter(({ kind }) => kind === "work")
    .flatMap(({ entries }) => entries);
  const assessedGroup = group ?? seniority(work, dates, now);
  const assessOrder =
    assessedGroup !== null &&
    sections.some(({ kind }) => kind !== "skills") &&
    sections.every(
      (section) => section.kind !== "unknown" || headerOnly(section),
    );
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
});
