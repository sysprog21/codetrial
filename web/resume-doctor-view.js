import { assessResume, findingMessages, wordTokens } from "./resume-doctor.js";

// The latest summary written to each panel, so a deferred write that a newer
// one overtook is dropped.
const summaries = new WeakMap();

// A status region that appears already holding its text is not announced, so
// a panel being shown gets its summary a frame after it is in the tree.
function setSummary(nodes, text, shown) {
  summaries.set(nodes.summary, text);
  if (!shown) {
    nodes.summary.textContent = text;
    return;
  }
  nodes.summary.textContent = "";
  nodes.panel.ownerDocument.defaultView.requestAnimationFrame(() => {
    if (summaries.get(nodes.summary) === text) nodes.summary.textContent = text;
  });
}

export function showResumeDoctor(nodes, resume, options = {}) {
  const shown = nodes.panel.hidden && Boolean(resume);
  nodes.panel.hidden = !resume;
  nodes.findings.replaceChildren();
  if (!resume) {
    nodes.group.value = "";
    setSummary(nodes, "", false);
    return;
  }
  const { findings, group, assessOrder, uncertainResults } = assessResume(
    resume,
    options,
  );
  nodes.group.value = group ?? "";
  const allFindings = [...findings, ...(options.findings ?? [])];
  const errors = allFindings.filter(({ tier }) => tier === "error").length;
  const suggestions = allFindings.length - errors;
  const count = (value, word) => `${value} ${word}${value === 1 ? "" : "s"}`;
  const status = [
    `${count(errors, "error")}, ${count(suggestions, "suggestion")}.`,
  ];
  if (!assessOrder) status.push("Section order not assessed.");
  if (uncertainResults)
    status.push(
      "Some numbers need review to determine whether they measure results.",
    );
  if (resume.hasPhoto === null) status.push("Photo not assessed.");
  setSummary(nodes, status.join(" "), shown);

  // Entries and items share one ID sequence.
  const texts = new Map(
    resume.sections.flatMap(({ entries }) =>
      entries.flatMap(({ id, title, organization, date, items }) => [
        [id, title || organization || date],
        ...items.map((item) => [item.id, item.text]),
      ]),
    ),
  );
  const doc = nodes.panel.ownerDocument;
  for (const tier of ["error", "suggestion"]) {
    for (const finding of allFindings.filter((item) => item.tier === tier)) {
      const row = doc.createElement("li");
      row.dataset.tier = tier;
      const title = doc.createElement("span");
      title.className = "finding-tier";
      title.textContent = tier === "error" ? "Error" : "Suggestion";
      const message = doc.createElement("span");
      message.textContent = findingMessages[finding.reason];
      row.append(title, " ", message);
      const quoted = finding.itemIds.length
        ? finding.itemIds
        : [finding.entryId];
      for (const id of quoted) {
        const text = texts.get(id);
        if (text === undefined) continue;
        const quote = doc.createElement("q");
        const match = wordTokens(text)[finding.wordIndex];
        if (match) {
          const mark = doc.createElement("mark");
          mark.textContent = match[0];
          quote.append(
            text.slice(0, match.index),
            mark,
            text.slice(match.index + match[0].length),
          );
        } else {
          quote.textContent = text;
        }
        row.append(" ", quote);
      }
      nodes.findings.append(row);
    }
  }
}
