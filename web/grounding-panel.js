import {
  groundingGroups,
  groundingSnippets,
  parseJobDescription,
  parseResumeFile,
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

  const grounding = { requirements: [], skills: [], anchors: [] };
  /// How many snippets the document held for each group, before the cut to
  /// what one interview can carry.
  const found = { requirements: 0, skills: 0, anchors: 0 };
  /// The texts the candidate has checked, by group. A box is checked exactly
  /// when its text is here, so a read of the edited JD, of the resume chosen
  /// again, or of a model ranking checks the same texts where they still
  /// appear word for word: correcting a typo should not undo the selection.
  const checks = {
    requirements: new Set(),
    skills: new Set(),
    anchors: new Set(),
  };
  /// The groups whose last read finished and is on screen, empty or not; a
  /// group waiting out an edit's pause or a read in progress is not.
  const displayed = new Set();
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
    const checked = grounding[group].filter((text) => checks[group].has(text));
    grounding[group] = groundingSnippets(group, [...checked, ...ranked]);
    renderGroundingChoices();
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
  nodes.groundingChoices.addEventListener("change", ({ target }) => {
    const { group } = target.dataset;
    const text = grounding[group][Number(target.value)];
    if (target.checked) checks[group].add(text);
    else checks[group].delete(text);
  });
  nodes.groundingClear.addEventListener("click", clearGrounding);

  const groundingStatus = (kind) =>
    kind === "jd" ? nodes.groundingJdStatus : nodes.groundingResumeStatus;

  /// Drops what was read from one document at once, so a Start pressed before
  /// the next read finishes cannot send snippets of the text or file being
  /// replaced. Returns the number a read started now is checked against.
  function forgetGrounding(kind) {
    const read = ++groundingReads[kind];
    for (const group of groundingGroups[kind]) {
      // A check outlives the text it was taken on only until a version
      // without that text has been on screen, one with no snippets at all
      // included: then the candidate has seen it gone, and an unrelated
      // document that happens to share it comes up unchecked. The pause of an
      // edit shows nothing and forgets nothing.
      if (displayed.delete(group)) {
        for (const text of checks[group])
          if (!grounding[group].includes(text)) checks[group].delete(text);
      }
      grounding[group] = [];
    }
    setReviewDocument(kind);
    groundingStatus(kind).textContent = "";
    renderGroundingChoices();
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
    for (const group of groundingGroups[kind]) displayed.add(group);
    if (parsed) {
      for (const group of groundingGroups[kind])
        grounding[group] = parsed[group];
      Object.assign(found, parsed.found);
      setReviewDocument(kind, parsed);
      message = groundingGroups[kind].some((group) => parsed[group].length)
        ? "Parsed locally. Select only snippets you want to send."
        : "Parsed locally. No interview snippets were found.";
    }
    status.textContent = message;
    renderGroundingChoices();
  }

  /// The positions of the checked snippets, by group.
  function checkedGrounding() {
    const selected = {};
    for (const [group, snippets] of Object.entries(grounding)) {
      selected[group] = snippets.flatMap((text, index) =>
        checks[group].has(text) ? [index] : [],
      );
    }
    return selected;
  }

  function renderGroundingChoices() {
    nodes.groundingChoices.replaceChildren();
    for (const [group, label] of [
      ["requirements", "JD requirements"],
      ["skills", "Resume skills"],
      ["anchors", "Resume experience/project anchors"],
    ]) {
      if (!grounding[group].length) continue;
      const fieldset = root.createElement("fieldset");
      const legend = root.createElement("legend");
      const shown = grounding[group].length;
      legend.textContent =
        shown < found[group]
          ? `${label} (showing ${shown} of ${found[group]})`
          : label;
      fieldset.append(legend);
      grounding[group].forEach((snippet, index) => {
        const row = root.createElement("label");
        const checkbox = root.createElement("input");
        checkbox.type = "checkbox";
        checkbox.dataset.group = group;
        checkbox.value = String(index);
        checkbox.checked = checks[group].has(snippet);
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
    for (const texts of Object.values(checks)) texts.clear();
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
