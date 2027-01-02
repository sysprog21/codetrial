/// The normalization `grounding_array` applies in src/agent.rs, using the same
/// two Unicode properties it does: `char::is_control` is the Cc category, and
/// `split_whitespace` is the White_Space property. Spelling either as a
/// hand-written character class would agree with Rust today and drift at the
/// next edition of the tables.
export function normalizeSnippet(text) {
  return String(text)
    .replace(/\p{Cc}/gu, " ")
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .join(" ");
}

// A bare digit or a digit followed by a version wildcard is part of the text.
export function stripListMarker(text) {
  return text
    .trimStart()
    .replace(
      /^(?:(?:-+|\*+)\s+|\p{Nd}+[.)]+(?=\s|\p{L}{2})\s*|[\u2022\u25aa\u25cf\u25e6\u2023\p{Co}]\s*)+/u,
      "",
    );
}

// Contact details anywhere in a line: a labelled field at its start, an email
// address, a LinkedIn profile, or a telephone number written with a country
// code, an area code in parentheses, or grouped digits. Long numeric sequences
// can also be quantities, so the filter may exclude some non-contact text.
// Allow known qualifiers such as "Current Mailing" without mistaking
// "Keynote Address" or "Solar Cell" for a contact field.
const contact =
  /^(?:(?:my )?(?:(?:home|mailing|postal|street|physical|residential|permanent|current|present|local|temporary|campus|school|work|office|business|personal|private|contact|correspondence|billing|shipping|primary|secondary|alternate|alternative|emergency|aktuelle) ){0,2}(?:e\p{Pd}?mail(?: address| adresse)?|phone(?: number| no\.?)?|telephone|tel\.?|mobile(?: phone| number)?|cell(?: phone)?|telefon(?:nummer)?|handy(?:nummer)?|mobil(?:nummer)?|address|adresse|apt\.?|apartment|linkedin(?: profile)?|(?:relevant )?technical skills|contact(?: details| information)?)\s*:|contact(?: details| information)?$)|[^\s@|<>()]{1,254}@[^\s@|<>()]{1,254}\.\p{L}{2,}|linkedin\.com\/|\+\p{Nd}[\p{Nd}\s().\p{Pd}]{6,}\p{Nd}|\(\p{Nd}{2,4}\) ?\p{Nd}{3,4}[\s.\p{Pd}]?\p{Nd}{3,4}|(?<!\p{Nd})\p{Nd}{3}[\s.\p{Pd}]\p{Nd}{3}[\s.\p{Pd}]\p{Nd}{4}(?!\p{Nd})|(?<!\p{Nd})\p{Nd}{10}(?!\p{Nd})/iu;

const phone =
  /(?<!\p{Nd})(?:\p{Nd}[\s.\/()\p{Pd}\u2212]*){9,14}\p{Nd}(?!\p{Nd})/u;
// In prose, only a phone cue distinguishes a local number from a range.
const localCall =
  /\b(?:(?:phone|tel\.?|telephone|mobile|cell|telefon(?:nummer)?|handy(?:nummer)?|mobil(?:nummer)?)(?: number| no\.?)?|contact(?: details| information)?(?=\s*:)|call(?: me)?|reach me at)\s*:?\s*\p{Nd}{4}[\s.\/\p{Pd}\u2212]+\p{Nd}{4}(?!\p{Nd})/iu;
// A phone can carry a note. Check quantities on the complete, joined item.
const mobileNumber = /^\+?\(?(?:\p{Nd}[\s.\/()\p{Pd}\u2212]*){6}\p{Nd}/u;
const quantity =
  /^\p{Nd}+(?:\s*[\p{Pd}\u2212]\s*\p{Nd}+)?\s+(?:(?:hourly|daily|weekly|monthly|quarterly|yearly|annual|active)\s+\p{L}+|\p{L}+ per \p{L}+|users?|downloads?|installs?|installations?)\b/iu;
const localField =
  /^\p{Nd}{4}[\s.\/\p{Pd}\u2212]+\p{Nd}{4}(?!\p{Nd})[\s.\/()\p{Pd}\u2212]*/u;
const personName =
  /^(?:\p{Script=Han}{2,4}|(?:\p{Lu}[\p{L}\p{M}.'\u2019\p{Pd}]*,? )+\p{Lu}[\p{L}\p{M}.'\u2019\p{Pd}]*)$/u;
const metric =
  /^(?:hourly|daily|weekly|monthly|quarterly|yearly|annual|active) \p{L}|\b(?:size|score|sat|course|range|throughput|latency|bandwidth|rate|volume|capacity|requests?|records|transactions|users|qps|rps|tps)$/iu;
const numericDate =
  /(?<![\p{Nd}+])(?:\p{Nd}{1,2}[/.](?:\p{Nd}{1,2}[/.])?\p{Nd}{4}|(?:19|20)\p{Nd}{2}[-/.]\p{Nd}{1,2}(?:[-/.]\p{Nd}{1,2})?|(?:19|20)\p{Nd}{2}(?=[\s./\p{Pd}\u2212]+(?:19|20)\p{Nd}{2}(?!\p{Nd}))|(?<=(?:19|20)\p{Nd}{2}[\s./\p{Pd}\u2212]+)(?:19|20)\p{Nd}{2})(?!\p{Nd})/gu;

function hasPhone(text) {
  if (phone.test(text) || localCall.test(text)) return true;
  // A range after a pipe needs contact context. "Batch Size" looks like a name.
  const fields = text.split("|").map((part) => part.trim());
  return fields.some((field, index) => {
    const number = field.match(localField);
    if (!number) return false;
    if (!index) return number[0] === field;
    const label = fields[index - 1];
    if (localCall.test(label + " " + field)) return true;
    // A period such as "Monthly" marks a metric. A phone can end in 00.
    if (metric.test(label) || quantity.test(field)) return false;
    // A contact row may also put a city between the name and number.
    return (
      personName.test(label) ||
      (/^\p{Lu}\p{Ll}+$/u.test(label) &&
        personName.test(fields[index - 2] ?? ""))
    );
  });
}

function normalizeContact(text) {
  return normalizeSnippet(
    String(text)
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, ""),
  );
}

// A short numeric line can be a school name. Treat it as a phone suffix
// only when the two lines together form a phone number.
export function contactTail(first, text) {
  // Exclude dates in the previous line before counting its digits.
  const prefix = normalizeContact(first).replace(numericDate, " ");
  const suffix = normalizeContact(text);
  return (
    /^(?:unit|apt|apartment|suite|floor|room)\b/iu.test(suffix) ||
    /^#\s*\p{Nd}/u.test(suffix) ||
    (/^[\p{Nd} ().\/\p{Pd}\u2212]+$/u.test(suffix) &&
      !hasPhone(prefix) &&
      hasPhone(prefix + " " + suffix))
  );
}

export function contactText(text, previous = "") {
  const normalized = stripListMarker(normalizeContact(text));
  // Let the complete item decide split fields and prose. A line break
  // between a name and a local number can take the place of a pipe.
  if (previous) {
    if (
      /[|\uFF5C]$/u.test(previous) ||
      /^contact(?: details| information)?$/iu.test(normalized)
    )
      return false;
    if (localField.test(normalized)) {
      const prefix = normalizeContact(previous);
      const cue =
        /(?:^|\|)\s*contact(?:\s*(?:[:|]|$)| (?:me|us|for|details|information)\b)|\b(?:contact(?: details| information| number)?|call|(?:contact|call|reach) (?:me|us))(?: (?:at|on))?:?$/iu;
      return (
        (cue.test(prefix) && !quantity.test(normalized)) ||
        hasPhone(prefix + " | " + normalized)
      );
    }
  }
  // Before removing years, trust a leading label or a direct call request.
  const fields = normalized.split("|");
  for (const [index, part] of fields.entries()) {
    let field = part.trim();
    // After a pipe, labels can name a navigation link or a service.
    if (
      index > 0 &&
      /^contact$/iu.test(field) &&
      !/\|\s*[+(\p{Nd}]/u.test(normalized)
    )
      continue;
    const email = index > 0 && field.match(/^e\p{Pd}?mail\s*:\s*(.*)$/iu);
    if (email) {
      field = email[1];
      if (field.includes("@") || /\bat\b.+(?:\bdot\b|\.)/iu.test(field))
        return true;
    }
    // Mobile and Cell can describe a platform or a battery.
    const mobile = index > 0 && field.match(/^(?:mobile|cell)\s*:\s*(.*)$/iu);
    if (mobile) {
      field = mobile[1];
      fields[index] = field;
      if (mobileNumber.test(field) && !quantity.test(field)) return true;
    }
    if (contact.test(field)) return true;
    const cue = field.match(localCall);
    if (cue && (cue.index === 0 || /^(?:call|reach)\b/iu.test(cue[0])))
      return true;
  }
  // "01/2025 - 06/2025" and "2019 - 2021, 2022 - 2024" are dates, whose
  // digits would otherwise run together as a telephone number. Only that
  // test reads the line without them: "jane.12.2019@example.com" stays whole.
  const undated = fields.join("|").replace(numericDate, " ");
  return hasPhone(undated);
}
