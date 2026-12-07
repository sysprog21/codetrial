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
const contact =
  /^(?:(?:e\p{Pd}?mail(?: address| adresse)?|phone(?: number| no\.?)?|telephone|tel\.?|mobile(?: phone| number)?|cell(?: phone)?|telefon(?:nummer)?|handy(?:nummer)?|mobil(?:nummer)?|address|adresse|linkedin(?: profile)?|technical skills)\s*:|contact(?: details| information)?\s*(?::|$))|[^\s@|<>()]{1,254}@[^\s@|<>()]{1,254}\.\p{L}{2,}|linkedin\.com\/|\+\p{Nd}[\p{Nd}\s().\p{Pd}]{6,}\p{Nd}|\(\p{Nd}{2,4}\) ?\p{Nd}{3,4}[\s.\p{Pd}]?\p{Nd}{3,4}|(?<!\p{Nd})\p{Nd}{3}[\s.\p{Pd}]\p{Nd}{3}[\s.\p{Pd}]\p{Nd}{4}(?!\p{Nd})|(?<!\p{Nd})\p{Nd}{10}(?!\p{Nd})/iu;

const phone =
  /(?<!\p{Nd})(?:\p{Nd}[\s.\/()\p{Pd}\u2212]*){9,14}\p{Nd}(?!\p{Nd})/u;
const numericDate =
  /(?<![\p{Nd}+])(?:\p{Nd}{1,2}[/.](?:\p{Nd}{1,2}[/.])?\p{Nd}{4}|(?:19|20)\p{Nd}{2}[-/.]\p{Nd}{1,2}(?:[-/.]\p{Nd}{1,2})?|(?:19|20)\p{Nd}{2}(?=\s*[\p{Pd}\u2212]\s*(?:19|20)\p{Nd}{2}(?!\p{Nd}))|(?<=(?:19|20)\p{Nd}{2}\s*[\p{Pd}\u2212]\s*)(?:19|20)\p{Nd}{2})(?!\p{Nd})/gu;

export function contactText(text) {
  const normalized = stripListMarker(
    normalizeSnippet(
      String(text)
        .normalize("NFKC")
        .replace(/\p{Cf}/gu, ""),
    ),
  );
  // "01/2025 - 06/2025" and "2019 - 2021, 2022 - 2024" are dates, whose
  // digits would otherwise run together as a telephone number. Only that
  // test reads the line without them: "jane.12.2019@example.com" stays whole.
  const undated = normalized.replace(numericDate, " ");
  return contact.test(normalized) || phone.test(undated);
}
