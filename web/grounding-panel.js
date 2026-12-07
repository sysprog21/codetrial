import {
  groundingGroups,
  groundingSnippets,
  parseJobDescription,
  parseResumeFile,
  retainedSelection,
  selectedGroundingPacket,
  storeGroundingPacket,
} from "./document-grounding.js";
import { mountDocumentReview } from "./document-review.js";

/// The lobby's document grounding: the pasted JD, the resume PDF, the
/// snippets read from them and the candidate's checks, with the model review
/// of each. Start asks it for the packet the checks select; nothing else
/// reaches into its state.
export function mountGroundingPanel(root, recipients, tabStorage) {
  const nodes = {
    groundingJd: root.querySelector("#grounding-jd"),
    groundingResume: root.querySelector("#grounding-resume"),
    groundingJdStatus: root.querySelector("#grounding-jd-status"),
    groundingResumeStatus: root.querySelector("#grounding-resume-status"),
    groundingChoices: root.querySelector("#grounding-choices"),
    groundingConsent: root.querySelector("#grounding-consent"),
    groundingClear: root.querySelector("#grounding-clear"),
    groundingError: root.querySelector("#grounding-error"),
  };

  let grounding = { requirements: [], skills: [], anchors: [] };
  const groundingReads = { jd: 0, resume: 0 };
  const setReviewDocument = mountDocumentReview(
    root,
    recipients,
    useRankedSnippets,
  );

  function useRankedSnippets(kind, items, orderedIds) {
    const byId = new Map(items.map(({ id, text }) => [id, text]));
    const ranked = orderedIds.flatMap((id) =>
      byId.has(id) ? [byId.get(id)] : [],
    );
    if (!ranked.length) return;
    const group = kind === "jd" ? "requirements" : "anchors";
    const selected = checkedGrounding();
    const checked = selected[group].map((index) => grounding[group][index]);
    const snippets = groundingSnippets(group, [...checked, ...ranked]);
    grounding[group] = snippets;
    selected[group] = checked.map((text) => snippets.indexOf(text));
    renderGroundingChoices(selected);
  }

  // Read once the candidate pauses, not on every keystroke: a read of the
  // largest JD takes long enough to be felt between keys. The snippets of the
  // text being replaced stop counting at once, so a Start pressed during the
  // pause cannot send them.
  let jdPause = null;
  nodes.groundingJd.addEventListener("input", () => {
    clearTimeout(jdPause);
    forgetGrounding("jd");
    jdPause = setTimeout(() => loadGroundingDocument("jd"), 300);
  });
  nodes.groundingResume.addEventListener("change", () =>
    loadGroundingDocument("resume"),
  );
  nodes.groundingClear.addEventListener("click", clearGrounding);

  /// What was checked in each group the last time its snippets were on screen.
  /// A read of the edited JD, or of the resume chosen again, checks the same
  /// texts where they still appear word for word: correcting a typo should not
  /// undo the candidate's selection.
  let keptChecks = { requirements: [], skills: [], anchors: [] };

  const groundingStatus = (kind) =>
    kind === "jd" ? nodes.groundingJdStatus : nodes.groundingResumeStatus;

  /// Drops what was read from one document at once, so a Start pressed before
  /// the next read finishes cannot send snippets of the text or file being
  /// replaced. Returns the number a read started now is checked against.
  function forgetGrounding(kind) {
    const read = ++groundingReads[kind];
    const selected = checkedGrounding();
    for (const group of groundingGroups[kind]) {
      // Only while the group is on screen, so an edit made during the pause
      // keeps the checks taken before it, and an unchecked box stays unchecked.
      if (grounding[group].length) {
        keptChecks[group] = selected[group].map(
          (index) => grounding[group][index],
        );
      }
      grounding[group] = [];
    }
    setReviewDocument(kind);
    groundingStatus(kind).textContent = "";
    renderGroundingChoices(retainedSelection(checkedGrounding(), kind));
    return read;
  }

  async function loadGroundingDocument(kind) {
    const read = forgetGrounding(kind);
    const status = groundingStatus(kind);
    let parsed = null;
    let message = "";
    try {
      if (kind === "jd") {
        parsed = parseJobDescription(nodes.groundingJd.value);
      } else {
        status.textContent = "Reading locally...";
        parsed = await parseResumeFile(nodes.groundingResume.files[0]);
      }
    } catch (error) {
      message = error.message;
    }
    if (read !== groundingReads[kind]) return;
    const selected = retainedSelection(checkedGrounding(), kind);
    if (parsed) {
      for (const group of groundingGroups[kind]) {
        grounding[group] = parsed[group];
        selected[group] = parsed[group].flatMap((text, index) =>
          keptChecks[group].includes(text) ? [index] : [],
        );
      }
      setReviewDocument(kind, parsed);
      message = groundingGroups[kind].some((group) => parsed[group].length)
        ? "Parsed locally. Select only snippets you want to send."
        : "Parsed locally. No interview snippets were found.";
    }
    status.textContent = message;
    renderGroundingChoices(selected);
  }

  function checkedGrounding() {
    const selected = { requirements: [], skills: [], anchors: [] };
    for (const input of nodes.groundingChoices.querySelectorAll(
      "input:checked",
    ))
      selected[input.dataset.group].push(Number(input.value));
    return selected;
  }

  function renderGroundingChoices(selected) {
    nodes.groundingChoices.replaceChildren();
    for (const [group, label] of [
      ["requirements", "JD requirements"],
      ["skills", "Resume skills"],
      ["anchors", "Resume experience/project anchors"],
    ]) {
      if (!grounding[group].length) continue;
      const fieldset = root.createElement("fieldset");
      const legend = root.createElement("legend");
      legend.textContent = label;
      fieldset.append(legend);
      grounding[group].forEach((snippet, index) => {
        const row = root.createElement("label");
        const checkbox = root.createElement("input");
        checkbox.type = "checkbox";
        checkbox.dataset.group = group;
        checkbox.value = String(index);
        checkbox.checked = selected[group].includes(index);
        row.append(checkbox, root.createTextNode(` ${snippet}`));
        fieldset.append(row);
      });
      nodes.groundingChoices.append(fieldset);
    }
  }

  function clearGrounding() {
    clearTimeout(jdPause);
    nodes.groundingJd.value = "";
    nodes.groundingResume.value = "";
    forgetGrounding("jd");
    forgetGrounding("resume");
    keptChecks = { requirements: [], skills: [], anchors: [] };
    nodes.groundingConsent.checked = false;
    nodes.groundingError.textContent = "";
    try {
      storeGroundingPacket(tabStorage, null);
    } catch {
      /* clearing is best effort */
    }
  }

  return {
    selectedPacket: (consent) =>
      selectedGroundingPacket(grounding, checkedGrounding(), consent),
  };
}
