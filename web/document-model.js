import { achievementKinds } from "./resume-document.js";

const encoder = new TextEncoder();

export function documentModelItems(document, operation) {
  if (operation === "jd_snippets") return document.items;
  const doctor = operation === "doctor";
  const items = [];
  for (const { id, heading, kind, entries, header } of document.resume
    .sections) {
    if (kind === "unknown") {
      if (doctor && heading && !header) {
        items.push({ id, kind, text: heading });
      }
      continue;
    }
    if (kind === "skills" || (!doctor && !achievementKinds.has(kind))) continue;
    for (const { items: entryItems } of entries) {
      for (const { id: itemId, text, contact } of entryItems) {
        if (contact) continue;
        items.push({ id: itemId, kind, text });
      }
    }
  }
  return items;
}

// The server validated the reply against what it was sent; these checks hold
// it to the items this request sent, so a reply never names another item.
export function doctorModelOptions(reply, sentItems) {
  const judgedIds = new Set(
    sentItems.filter(({ kind }) => kind !== "unknown").map(({ id }) => id),
  );
  const unknownIds = new Set(
    sentItems.filter(({ kind }) => kind === "unknown").map(({ id }) => id),
  );
  const judged = ({ itemIds }) =>
    itemIds.length === 1 && judgedIds.has(itemIds[0]);
  const classifications = new Map(
    reply.classifications
      .filter(({ id }) => unknownIds.has(id))
      .map(({ id, kind }) => [id, kind]),
  );
  const findings = reply.findings.filter(
    (finding) => finding.rule === "wording" && judged(finding),
  );
  const quantified = new Map(
    reply.quantifiedIds
      .filter((id) => judgedIds.has(id))
      .map((id) => [id, true]),
  );
  for (const finding of reply.findings) {
    if (finding.rule === "achievement" && judged(finding)) {
      quantified.set(finding.itemIds[0], false);
    }
  }
  return { findings, classifications, quantified };
}

const providerNames = Object.freeze({
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (Codex)",
  google: "Google (Gemini)",
});
// The server asks one CLI reader at most, on the learner's own login, and
// Gemini only when that one fails, so the items can reach both.
export function documentNotice(recipients, excerpt = "Relevant items") {
  const ids = recipients.split(",");
  if (!ids.includes("google")) return "";
  if (ids.some((id) => !Object.hasOwn(providerNames, id))) return "";
  const lead = `${excerpt} go to this CodeTrial server for review by`;
  const cli = ids
    .filter((id) => id !== "google")
    .map((id) => providerNames[id]);
  if (!cli.length) return `${lead} ${providerNames.google}.`;
  const readers = new Intl.ListFormat("en", { type: "disjunction" }).format(
    cli,
  );
  return `${lead} ${readers} under your own login, then by ${providerNames.google} if that review fails.`;
}

export async function readDocument(operation, items, recipients, signal) {
  const body = JSON.stringify(items);
  if (
    items.length > 128 ||
    items.some(({ text }) => [...text].length > 2000) ||
    encoder.encode(body).length > 32 * 1024
  ) {
    throw new Error(
      "There is too much text for model review. You can still use the local results.",
    );
  }
  const response = await fetch(`/api/documents/${operation}`, {
    method: "POST",
    body,
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-CodeTrial-Document-Recipients": recipients,
    },
  });
  if (response.status === 401)
    throw new Error(
      "Sign in to use model review. You can still use the local results.",
    );
  // This server records, and a typed username has no verified address.
  if (response.status === 403)
    throw new Error(
      "Sign in with GitHub to use model review on this server. You can still use the local results.",
    );
  if (response.status === 409)
    throw new Error("Model recipients changed. Reload before sending.");
  if (response.status === 429)
    throw new Error("Document review is busy. Try again in a minute.");
  if (!response.ok)
    throw new Error(
      "Model review could not finish. You can still use the local results.",
    );
  try {
    return await response.json();
  } catch {
    throw new Error(
      "Model review returned an unreadable response. You can still use the local results.",
    );
  }
}
