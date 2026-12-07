import { normalizeSnippet, stripListMarker } from "./document-text.js";

const sectionLabel =
  /^(?:(?:minimum|required|preferred|desired|basic)\s+)?(?:requirements|qualifications|skills|what you bring|what you need)\s*:?$/iu;
const otherSection =
  /^(?:about (?:us|the role)|responsibilities|benefits|what you will do|how to apply|equal opportunity)\s*:?$/iu;
const explicitRequirement =
  /^(?:must|should|requires?|required|proficient|proficienc(?:y|ies)|experienced|knowledge|ability)\b|\b(?:experience|required)$/iu;

export function decomposeJd(lines) {
  let section = "unlabeled";
  const requirements = [];
  const candidates = [];
  let previous;
  for (const raw of lines) {
    const {
      text: rawText,
      x,
      y,
      size,
    } = typeof raw === "string" ? { text: raw } : raw;
    const line = normalizeSnippet(rawText);
    if (!line) {
      previous = undefined;
      continue;
    }
    if (sectionLabel.test(line)) {
      section = "requirements";
      previous = undefined;
      continue;
    }
    if (otherSection.test(line)) {
      section = "other";
      previous = undefined;
      continue;
    }
    if (section === "other") continue;
    const text = stripListMarker(line);
    const marked = line !== text;
    const list = section === "requirements" ? requirements : candidates;
    const wrapped =
      x === undefined
        ? /^\s/u.test(rawText)
        : x > previous?.x + 1 && y < previous.y && previous.y - y <= size * 3;
    if (!marked && wrapped && previous?.marked) {
      previous.text += ` ${text}`;
      previous.y = y;
      continue;
    }
    previous = {
      text,
      marked,
      x,
      y,
      explicit: marked || explicitRequirement.test(text),
    };
    list.push(previous);
  }
  const explicit = candidates.filter((item) => item.explicit);
  const items = requirements.length
    ? requirements
    : explicit.length
      ? explicit
      : candidates;
  return items
    .filter(({ text }) => /\p{L}/u.test(text))
    .map(({ text }, index) => ({
      id: index + 1,
      kind: "requirements",
      text,
    }));
}
