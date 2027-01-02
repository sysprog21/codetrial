import { mountAttemptPagination } from "./attempt-pagination.js";
import { mountProgressDates } from "./progress-dates.js";
import { mountProblemGrid, setProblemPickerOpener } from "./problem-grid.js";
import { resetAssignments } from "./selection.js";
import {
  COMMUNICATION_SCORE_LABEL,
  FRAMEWORKS,
  SHOW_SOURCES_KEY,
  clamp,
  codingLoop,
  supportsBrowserPractice,
  BROWSER_PRACTICE_REQUIREMENTS,
  interviewMode,
  languageLabel,
  modeIsWhiteboard,
  surfaceLabel,
  verdictLabel,
  workLabel,
  scoreText,
} from "./lib.js";
import {
  clearReportHistory,
  isBrowserPractice,
  deleteReport,
  readDeviceHistory,
  renameLocalHistory,
  resolveHistoryProblemIds,
  withLocalCode,
} from "./history.js";
import {
  consumeSelectedPracticeFocus,
  pickProblem,
  practiceFocus,
  practiceFocusFrom,
  sequelSuggestion,
  siblingSuggestion,
  storeSharedFocus,
  suggestDifficulty,
} from "./problem-picker.js";
import {
  needsPageMap,
  normalizeProgressEntries,
  normalizeProgressEntry,
  problemAttemptSummaries,
  phaseChartData,
  pickerEntry,
  progressEntryId,
  progressModelFrom,
  progressOptions,
  savedAttemptReport,
  parseHistoryDestination,
} from "./progress.js";
import {
  categoryComparisonMarkup,
  FINAL_CODE_NOT_SAVED,
  mountFinalCodeCopy,
  phaseName,
  reportMarkdown,
  reportMarkup,
} from "./render.js";
import { loadOriginalProblem } from "./report-original-problem.js";
import { downloadMarkdown, reportFilename } from "./download.js";
import {
  loadCategoryMapWithin,
  loadPageMap,
  loadPageMapWithin,
  loadTopicMap,
} from "./problem-data.js";
import { REQUEST_TIMEOUT_MS } from "./request.js";
import {
  availableTopics,
  compareCategoryAttempt,
  filterProblems,
  recentPerformance,
} from "./practice-insights.js";
import { storeGroundingPacket } from "./document-grounding.js";
import { mountGroundingPanel } from "./grounding-panel.js";
import {
  DEFAULT_INDENT,
  loadEditorOptions,
  loadIndent,
  saveEditorOptions,
  saveIndent,
  setEditorOptions,
  setIndent,
} from "./editor-options.js";

import { readStored, storageArea, writeStored } from "./audio-output.js";
import { mountUpdateNotice } from "./update-notice.js";
import {
  PRACTICE_LIST_KEY,
  parsePracticeList,
  pickPracticeProblem,
} from "./practice-list.js";

// Only a launch that may rewrite its own config offers Change keys.
document.querySelector("#change-keys").hidden =
  globalThis.CODETRIAL_SETUP_ENABLED !== true;

const SETTINGS_KEY = "codetrial.interviewSettings";
const SESSION_PRESETS_KEY = "codetrial.sessionPresets";
const SESSION_PRESETS_LOCK = "codetrial-session-presets";
const UNREADABLE_SESSION_PRESETS =
  "Saved setups in this browser could not be read, so nothing was changed.";

const selection = document.querySelector("#selection-mode");
let problem;
let selectionMode = "practice";
let duration;
let interviewLoop = "coding_behavioral";
// The line for snippet errors also shows a refused Strict start.
let snippetsRefused = false;
/// Which surface the interview runs on; see the format row in index.html.
let mode = "coding";
/// The saved language attached to a problem selected through Try again.
let retryLanguage = null;
let reports = [];
let historyCategories = null;
/// The practice focus the share box currently refers to.
let sharedFocus = null;
let manualProblem = false;
// Due reviews, history retries, sequel picks and practice-list draws may
// bypass difficulty/topic filters, but not title search or saved-only browsing.
let searchVisibilityException = null;
/// The reports a drawn problem kept across a difficulty change was drawn from,
/// serialized, or null when nothing is kept. Not `manualProblem`: a hand pick
/// stands for good, while a kept draw stands only until the history it was
/// drawn from changes.
let keptDraw = null;
let manualDuration = false;
// Preserve the explicit preference independently of the effective server limit.
let chosenDuration;
let manualDifficulty = false;
let historyReady = false;
let historyLoad = 0;
// Initial history may arrive after a manual pick. Later account refreshes must
// finish before that pick can start, even if an older load completes first.
let historyRefreshing = false;
let pendingLogin = null;
let logoutPending = false;
// Successful and uncertain POSTs need an account check before another login.
// Null means no check is owed; otherwise this is "recorded" or "unknown", or
// "unchecked" for a failed session check that must be retried, which
// holds Start and is retried the same way but has no POST behind it.
let loginResult = null;
// This tab's session store, or null where site data is blocked. The block lifts
// only on reload, so it is read once rather than probed again through a getter
// that throws.
const tabStorage = storageArea("sessionStorage");
const LOGOUT_UNCONFIRMED_KEY = "codetrial:logoutUnconfirmed";
let logoutUnconfirmed = readStored(LOGOUT_UNCONFIRMED_KEY, tabStorage) === "1";
// One report-to-lobby handoff; after this read the lobby owns the selection.
let selectedPracticeFocus = consumeSelectedPracticeFocus(tabStorage);
const tabStorageBlocked = !tabStorage;
// Said once the session asks for sign-in, and again on a Start press there:
// assumes a block on storage also refuses the session cookie.
const SITE_DATA_NEEDED =
  "Signing in needs site data, which this browser is blocking for this site. Allow site data for this site, then reload this page.";
let deletingReports = false;
/// The longest interview this deployment can record, which only the server
/// knows. `Infinity` until `/api/session` answers: the duration row is live
/// before that lands, and `/api/token` clamps anything that gets out in the
/// meantime, so the gap costs a shortened interview rather than a lost
/// recording.
///
/// Declared with the other module state rather than beside the functions that
/// read it. The setup below calls `setDuration` while a `let` further down the
/// file is still in its temporal dead zone, and reading one there throws
/// before the lobby has rendered anything at all.
let durationCeiling = Infinity;
/// The length a Medium or Hard problem suggests: the preselected button until
/// `/api/session` reports the operator's own `CODETRIAL_DURATION_MIN`.
let defaultDuration;
/// Whether the interviewer sends candidate video, from `/api/session`. Null
/// until it answers, when it fails, and when this server does not host the
/// interviewer itself; the billing notice above Start stays hidden while null.
/// Here for the same temporal dead zone: `setInterviewMode` reads it during
/// setup.
let candidateVideo = null;

// The roll a recommendation is drawn with. It changes when the candidate asks
// for something different and at no other time, so recommending twice for one
// set of choices lands on the same problem. That is what lets the back/forward
// restore re-run the recommendation without the card moving under whoever is
// reading it.
let roll = Math.random();
// Keep the exclusion with the roll so restoring the page repeats the same draw.
let avoidedProblem;

const nodes = {
  practiceTitle: document.querySelector("#practice-title"),
  editorOptions: document.querySelector(".editor-options-row"),
  editorIndent: document.querySelector("#editor-indent"),
  exampleDrawing: document.querySelector("#enable-example-drawing"),
  candidateLed: document.querySelector("#enable-candidate-led"),
  presetSelect: document.querySelector("#session-preset"),
  presetDialog: document.querySelector("#session-presets-dialog"),
  presetOpen: document.querySelector("#open-session-presets"),
  presetClose: document.querySelector("#close-session-presets"),
  presetSave: document.querySelector("#save-session-preset"),
  presetApply: document.querySelector("#apply-session-preset"),
  presetDelete: document.querySelector("#delete-session-preset"),
  presetForm: document.querySelector("#session-preset-form"),
  presetSubmit: document.querySelector("#submit-session-preset"),
  presetName: document.querySelector("#session-preset-name"),
  presetCancel: document.querySelector("#cancel-session-preset"),
  presetStatus: document.querySelector("#session-preset-status"),
  accountStatus: document.querySelector("#account-status"),
  githubLogin: document.querySelector("#github-login"),
  loginLink: document.querySelector("#login-link"),
  logout: document.querySelector("#logout"),
  peerPractice: document.querySelector("#peer-practice"),
  sessionHeading: document.querySelector("#session-heading"),
  recordingHistory: document.querySelector("#recording-history"),
  deviceReportNote: document.querySelector("#device-report-note"),
  historyHeader: document.querySelector("#history-header"),
  history: document.querySelector("#history"),
  deleteReports: document.querySelector("#delete-reports"),
  reportDeleteStatus: document.querySelector("#report-delete-status"),
  recommendation: document.querySelector("#recommendation"),
  sequelSuggestion: document.querySelector("#sequel-suggestion"),
  sequelSuggestionText: document.querySelector("#sequel-suggestion-text"),
  sequelSuggestionPick: document.querySelector("#sequel-suggestion-pick"),
  siblingSuggestion: document.querySelector("#sibling-suggestion"),
  siblingSuggestionText: document.querySelector("#sibling-suggestion-text"),
  siblingSuggestionPick: document.querySelector("#sibling-suggestion-pick"),
  randomProblem: document.querySelector("#random-problem"),
  practiceListPick: document.querySelector("#practice-list-pick"),
  practiceListStatus: document.querySelector("#practice-list-status"),
  practiceFocus: document.querySelector("#practice-focus"),
  practiceFocusShare: document.querySelector("#practice-focus-share"),
  practiceFocusShareInput: document.querySelector(
    "#practice-focus-share-input",
  ),
  progressSummary: document.querySelector("#progress-summary"),
  pastAttemptsLink: document.querySelector("#past-attempts-link"),
  attemptHistoryTitle: document.querySelector("#attempt-history-title"),
  attemptPageAnnouncement: document.querySelector("#attempt-page-announcement"),
  attemptPagination: document.querySelector("#attempt-pagination"),
  attemptHistory: document.querySelector("#attempt-history"),
  attemptSelection: document.querySelector("#attempt-selection"),
  attemptSelectAll: document.querySelector("#attempt-select-all"),
  attemptDownloadSelected: document.querySelector("#attempt-download-selected"),
  attemptDownloadNote: document.querySelector("#attempt-download-note"),
  progressTrends: document.querySelector("#progress-trends"),
  progressWeaknesses: document.querySelector("#progress-weaknesses"),
  progressTopics: document.querySelector("#progress-topics"),
  progressProblem: document.querySelector("#progress-problem"),
  progressDifficulty: document.querySelector("#progress-difficulty"),
  progressLanguage: document.querySelector("#progress-language"),
  progressDuration: document.querySelector("#progress-duration"),
  progressMode: document.querySelector("#progress-mode"),
  profileRole: document.querySelector("#profile-role"),
  profileSeniority: document.querySelector("#profile-seniority"),
  profileCompany: document.querySelector("#profile-company"),
  groundingConsent: document.querySelector("#grounding-consent"),
  groundingError: document.querySelector("#grounding-error"),
  durationNote: document.querySelector("#duration-note"),
  costNote: document.querySelector("#cost-note"),
  groundingUnused: document.querySelector("#grounding-unused"),
  problemSearch: document.querySelector("#problem-search"),
  problemSearchModes: document.querySelectorAll('[name="problem-search-mode"]'),
  problemTopic: document.querySelector("#problem-topic"),
  problemOnlyList: document.querySelector("#problem-only-list"),
  problemPicker: document.querySelector("details.problem-picker"),
  problemFiltersReset: document.querySelector("#problem-filters-reset"),
  problemFilterSummary: document.querySelector("#problem-filter-summary"),
  problemGrid: document.querySelector(".problem-grid"),
  recentPerformance: document.querySelector("#recent-performance"),
  recentPerformanceSummary: document.querySelector(
    "#recent-performance-summary",
  ),
  recentWeakTopics: document.querySelector("#recent-weak-topics"),
};

// Every card carries the pressed state from the start, not only the one that
// is on: one pressed button among 149 plain ones does not read as a choice.
// A card's id is its page name, the only name the browser has for a problem.
const cards = [...document.querySelectorAll("[data-problem]")].map(
  (button) => ({
    id: button.dataset.problem,
    get title() {
      return button.querySelector(".problem-title").textContent.trim();
    },
    leetcodeTitle: "",
    difficulty: button.dataset.difficulty,
    sequel: button.dataset.sequel ?? null,
    sibling: button.dataset.sibling ?? null,
    topics: [],
    button,
    entry: document.querySelector(`#problem-entry-${button.dataset.problem}`),
    practiceInput: document.querySelector(
      `[data-practice-problem="${button.dataset.problem}"]`,
    ),
  }),
);
const cardById = new Map(cards.map((card) => [card.id, card]));
let practiceList = new Set();
let practiceListSaved = true;
practiceListSaved = refreshPracticeList();
for (const card of cards) {
  mark(card.button, false);
  card.attemptSummary = document.createElement("p");
  card.attemptSummary.id = `problem-attempts-${card.id}`;
  card.button.setAttribute("aria-describedby", card.attemptSummary.id);
  card.attemptSummary.className = "problem-attempt-summary";
  card.attemptSummary.hidden = true;
  card.entry.append(card.attemptSummary);
}

// The published names and numbers are off unless the candidate turns them on, and the
// choice is theirs to keep between visits. A convenience, so storage that
// throws (a private window, blocked site data) just means off.
const showSources = document.querySelector("#show-sources");
showSources.checked = readStored(SHOW_SOURCES_KEY) === "1";
// The published names and numbers are not in the initial page. The map
// arrives when the candidate turns them on, or opens or downloads a
// completed report.
const applySources = async () => {
  if (showSources.checked) {
    const pages = await loadPageMap().catch(() => null);
    const sourceOf = new Map(
      Object.values(pages ?? {})
        .filter((entry) => entry.source)
        .map((entry) => [entry.page, entry.source]),
    );
    for (const card of cards) {
      const source = card.button.querySelector(".problem-source");
      if (sourceOf.has(card.id))
        source.textContent = `LeetCode: ${sourceOf.get(card.id)}`;
    }
  }
  for (const source of document.querySelectorAll(".problem-source")) {
    source.hidden = !showSources.checked || source.textContent === "";
  }
};
showSources.addEventListener("change", () => {
  void applySources();
  writeStored(SHOW_SOURCES_KEY, showSources.checked ? "1" : "0");
});
void applySources();
const levels = [...document.querySelectorAll('[name="difficulty"]')];
let topicLoad;
// Null until the lookup lands; then the topics the picker offers.
let loadedTopics = null;
let topicLoadFailed = false;
nodes.problemTopic.disabled = true;

// A topic names the technique behind a scenario, so the page does not ship the
// full lookup. Opening the specific-problem picker opts into fetching it; no
// later visit inherits that choice.
async function loadTopics() {
  topicLoad ??= loadTopicMap()
    .then((mapping) => {
      for (const card of cards) card.topics = mapping?.[card.id] ?? [];
      loadedTopics = new Set(availableTopics(cards));
      for (const topic of loadedTopics) {
        const option = document.createElement("option");
        option.value = topic;
        option.textContent = topic;
        nodes.problemTopic.append(option);
      }
      topicLoadFailed = false;
      nodes.problemTopic.disabled = false;
      applyTitleSearchFilters();
      renderRecentPerformance();
      return true;
    })
    .catch(() => {
      topicLoad = undefined;
      topicLoadFailed = true;
      nodes.problemFilterSummary.textContent =
        "Topic filters could not be loaded.";
      renderRecentPerformance();
      return false;
    });
  return topicLoad;
}

nodes.problemPicker.addEventListener("toggle", () => {
  if (nodes.problemPicker.open) void loadTopics();
});
document
  .querySelector(".problem-picker-close")
  .addEventListener("click", () => {
    nodes.problemPicker.open = false;
    focusProblemPicker();
  });
const editorControls = [...document.querySelectorAll('[name="editor-option"]')];
const savedEditorOptions = loadEditorOptions();
for (const input of editorControls) {
  input.checked = savedEditorOptions[input.value];
  input.addEventListener("change", () =>
    saveEditorOptions(selectedEditorOptions()),
  );
}

// The markup already selects the default, so only another saved choice is
// written: a first visit leaves the control as the page drew it.
const savedIndent = loadIndent();
if (savedIndent !== DEFAULT_INDENT) nodes.editorIndent.value = savedIndent;
nodes.editorIndent.addEventListener("change", () =>
  saveIndent(nodes.editorIndent.value),
);

function selectedEditorOptions() {
  return Object.fromEntries(
    editorControls.map((input) => [input.value, input.checked]),
  );
}

function hasLobbyChoice(selector, dataName, value) {
  if (typeof value !== "string" && typeof value !== "number") return false;
  return [...document.querySelectorAll(selector)].some(
    (button) => button.dataset[dataName] === String(value),
  );
}

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function presetName(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function normalizePreset(raw) {
  const name = presetName(raw?.name);
  const settings = plainObject(raw?.settings);
  if (!name || name.length > 40 || !settings) return null;
  const rawEditorOptions = plainObject(settings.editorOptions) ?? {};
  const editorOptions = {};
  for (const input of editorControls) {
    if (typeof rawEditorOptions[input.value] === "boolean")
      editorOptions[input.value] = rawEditorOptions[input.value];
  }
  const normalizedSettings = { editorOptions };
  if (
    Number.isInteger(settings.durationMin) &&
    hasLobbyChoice("[data-duration]", "duration", settings.durationMin)
  )
    normalizedSettings.durationMin = settings.durationMin;
  if (
    typeof settings.interviewLoop === "string" &&
    hasLobbyChoice("[data-loop]", "loop", settings.interviewLoop)
  )
    normalizedSettings.interviewLoop = settings.interviewLoop;
  if (
    typeof settings.interviewMode === "string" &&
    hasLobbyChoice("[data-mode]", "mode", settings.interviewMode)
  )
    normalizedSettings.interviewMode = settings.interviewMode;
  if (typeof settings.exampleDrawing === "boolean")
    normalizedSettings.exampleDrawing = settings.exampleDrawing;
  if (typeof settings.candidateLed === "boolean")
    normalizedSettings.candidateLed = settings.candidateLed;
  if (typeof settings.browserPractice === "boolean")
    normalizedSettings.browserPractice = settings.browserPractice;
  if (
    typeof settings.indent === "string" &&
    [...nodes.editorIndent.options].some(
      (option) => option.value === settings.indent,
    )
  )
    normalizedSettings.indent = settings.indent;
  return { name, settings: normalizedSettings };
}

function readStoredSessionPresets() {
  const storage = storageArea("localStorage");
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(SESSION_PRESETS_KEY);
  } catch {
    return null;
  }
  if (raw === null) return [];
  let stored;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(stored)) return null;
  return stored;
}

function visibleSessionPresets(stored) {
  const names = new Set();
  return stored.map(normalizePreset).filter((preset) => {
    const key = preset?.name.toLocaleLowerCase();
    if (!preset || names.has(key)) return false;
    names.add(key);
    return true;
  });
}

function readSessionPresets() {
  const stored = readStoredSessionPresets();
  return stored === null ? null : visibleSessionPresets(stored);
}

let sessionPresets = readSessionPresets() ?? [];
let presetMutationPending = false;
let lastSessionPreset = "";

function storeSessionPresets(presets) {
  const value = JSON.stringify(presets);
  writeStored(SESSION_PRESETS_KEY, value);
  return readStored(SESSION_PRESETS_KEY) === value;
}

function withSessionPresetsLock(callback) {
  if (navigator.locks?.request)
    return navigator.locks.request(SESSION_PRESETS_LOCK, callback);
  return callback();
}

async function mutateSessionPresets(
  change,
  { successSelection = "", failureSelection = "" } = {},
) {
  presetMutationPending = true;
  syncPresetControls();
  let result = "failed";
  try {
    result = await withSessionPresetsLock(() => {
      const stored = readStoredSessionPresets();
      if (stored === null) return "unreadable";
      const next = change(stored);
      if (!next || (next !== stored && !storeSessionPresets(next))) {
        sessionPresets = visibleSessionPresets(stored);
        return "failed";
      }
      sessionPresets = visibleSessionPresets(next);
      return "success";
    });
  } catch {
    // The shared failure path below restores the controls and stored view.
  } finally {
    presetMutationPending = false;
    renderSessionPresets(
      result === "success" ? successSelection : failureSelection,
    );
  }
  return result;
}

function savedPreset(name, settings) {
  return normalizePreset({ name, settings });
}

function updatedPreset(existing, candidate) {
  const existingSettings = plainObject(existing.settings) ?? {};
  const existingEditorOptions =
    plainObject(existingSettings.editorOptions) ?? {};
  const settings = {
    ...existingSettings,
    ...candidate.settings,
    editorOptions: {
      ...existingEditorOptions,
      ...candidate.settings.editorOptions,
    },
  };
  if (!Object.hasOwn(candidate.settings, "durationMin"))
    delete settings.durationMin;
  return { ...existing, ...candidate, settings };
}

function renderSessionPresets(selected = "") {
  const option = (label, value = label) => {
    const item = document.createElement("option");
    item.textContent = label;
    item.value = value;
    return item;
  };
  const placeholder = option(
    sessionPresets.length ? "Choose a saved setup" : "",
    "",
  );
  nodes.presetSelect.replaceChildren(
    placeholder,
    ...sessionPresets.map((preset) => option(preset.name)),
  );
  nodes.presetSelect.value = sessionPresets.some(
    (preset) => preset.name === selected,
  )
    ? selected
    : "";
  nodes.presetSelect.hidden = sessionPresets.length === 0;
  nodes.presetApply.hidden = sessionPresets.length === 0;
  nodes.presetDelete.hidden = sessionPresets.length === 0;
  syncPresetControls();
}

function syncPresetControls() {
  nodes.presetOpen.disabled = starting;
  nodes.presetSelect.disabled =
    starting || presetMutationPending || sessionPresets.length === 0;
  nodes.presetSave.disabled = starting || presetMutationPending;
  nodes.presetSubmit.disabled = starting || presetMutationPending;
  nodes.presetApply.disabled =
    starting || presetMutationPending || !nodes.presetSelect.value;
  nodes.presetDelete.disabled =
    starting || presetMutationPending || !nodes.presetSelect.value;
}

function currentPreset() {
  return {
    durationMin: chosenDuration,
    interviewLoop,
    interviewMode: mode,
    exampleDrawing: nodes.exampleDrawing.checked,
    candidateLed: nodes.candidateLed.checked,
    browserPractice: browserPractice.checked,
    indent: nodes.editorIndent.value,
    editorOptions: selectedEditorOptions(),
  };
}

function applyPreset(settings) {
  if (typeof settings.exampleDrawing === "boolean")
    nodes.exampleDrawing.checked = settings.exampleDrawing;
  if (typeof settings.candidateLed === "boolean")
    nodes.candidateLed.checked = settings.candidateLed;
  if (typeof settings.browserPractice === "boolean")
    browserPractice.checked = settings.browserPractice;
  if (typeof settings.indent === "string") {
    nodes.editorIndent.value = settings.indent;
    saveIndent(settings.indent);
  }
  for (const input of editorControls)
    if (typeof settings.editorOptions[input.value] === "boolean")
      input.checked = settings.editorOptions[input.value];
  saveEditorOptions(selectedEditorOptions());
  if (Number.isInteger(settings.durationMin))
    setDuration(settings.durationMin, true);
  if (typeof settings.interviewLoop === "string")
    setInterviewLoop(settings.interviewLoop);
  if (typeof settings.interviewMode === "string") {
    setInterviewMode(settings.interviewMode);
    renderPracticeFocus();
  }
  rememberSettings();
  applyCostNote();
}

function resetPresetForm() {
  nodes.presetForm.hidden = true;
  nodes.presetName.value = "";
  nodes.presetName.setCustomValidity("");
}

nodes.presetOpen.addEventListener("click", () => {
  lastSessionPreset = nodes.presetSelect.value || lastSessionPreset;
  nodes.presetSelect.value = "";
  // Escape can hide the dialog before its queued close event fires.
  resetPresetForm();
  nodes.presetStatus.textContent = "";
  syncPresetControls();
  nodes.presetDialog.showModal();
  (sessionPresets.length ? nodes.presetSelect : nodes.presetSave).focus();
});

nodes.presetClose.addEventListener("click", () => {
  nodes.presetDialog.close();
});

nodes.presetDialog.addEventListener("close", () => {
  if (nodes.presetDialog.open) return;
  resetPresetForm();
  nodes.presetStatus.textContent = "";
});

nodes.presetSelect.addEventListener("change", () => {
  const preset = sessionPresets.find(
    (candidate) => candidate.name === nodes.presetSelect.value,
  );
  if (!preset) return syncPresetControls();
  lastSessionPreset = preset.name;
  nodes.presetStatus.textContent = "";
  syncPresetControls();
});

nodes.presetApply.addEventListener("click", () => {
  const preset = sessionPresets.find(
    (candidate) => candidate.name === nodes.presetSelect.value,
  );
  if (!preset) return syncPresetControls();
  applyPreset(preset.settings);
  nodes.presetStatus.textContent = `Applied ${preset.name}.`;
  syncPresetControls();
});

nodes.presetSave.addEventListener("click", () => {
  nodes.presetForm.hidden = false;
  nodes.presetName.value = nodes.presetSelect.value || lastSessionPreset;
  nodes.presetName.setCustomValidity("");
  nodes.presetName.focus();
  nodes.presetName.select();
});

nodes.presetCancel.addEventListener("click", () => {
  resetPresetForm();
  nodes.presetSave.focus();
});

nodes.presetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (presetMutationPending) return;
  const name = presetName(nodes.presetName.value);
  if (!name) {
    nodes.presetName.setCustomValidity("Enter a setup name.");
    nodes.presetName.reportValidity();
    nodes.presetStatus.textContent = "Enter a setup name.";
    return nodes.presetName.focus();
  }
  const settings = currentPreset();
  const selected = nodes.presetSelect.value;
  nodes.presetStatus.textContent = `Saving ${name}.`;
  let replaced = "";
  const result = await mutateSessionPresets(
    (stored) => {
      const key = name.toLocaleLowerCase();
      const index = stored.findIndex(
        (preset) => normalizePreset(preset)?.name.toLocaleLowerCase() === key,
      );
      const next = [...stored];
      const candidate = savedPreset(name, settings);
      if (!candidate) return null;
      if (index < 0) next.push(candidate);
      else next[index] = updatedPreset(stored[index], candidate);
      replaced = index < 0 ? "" : normalizePreset(stored[index]).name;
      return next;
    },
    { successSelection: name, failureSelection: selected },
  );
  if (result !== "success") {
    nodes.presetStatus.textContent =
      result === "unreadable"
        ? UNREADABLE_SESSION_PRESETS
        : "This browser could not save the setup.";
    if (nodes.presetDialog.open)
      (nodes.presetForm.hidden ? nodes.presetSave : nodes.presetName).focus();
  } else {
    lastSessionPreset = name;
    nodes.presetForm.hidden = true;
    nodes.presetStatus.textContent = !replaced
      ? `Saved ${name}.`
      : replaced === name
        ? `Updated ${name}.`
        : `Updated ${replaced} and renamed it ${name}.`;
    if (nodes.presetDialog.open) nodes.presetSelect.focus();
  }
});

nodes.presetName.addEventListener("input", () => {
  nodes.presetName.setCustomValidity("");
  if (nodes.presetStatus.textContent === "Enter a setup name.")
    nodes.presetStatus.textContent = "";
});

nodes.presetDelete.addEventListener("click", async () => {
  const name = nodes.presetSelect.value;
  nodes.presetStatus.textContent = `Deleting ${name}.`;
  const key = name.toLocaleLowerCase();
  const result = await mutateSessionPresets(
    (stored) => {
      const next = stored.filter(
        (preset) => normalizePreset(preset)?.name.toLocaleLowerCase() !== key,
      );
      return next.length === stored.length ? stored : next;
    },
    { failureSelection: name },
  );
  if (result !== "success") {
    nodes.presetStatus.textContent =
      result === "unreadable"
        ? UNREADABLE_SESSION_PRESETS
        : "This browser could not delete the setup.";
    if (nodes.presetDialog.open)
      (nodes.presetDelete.disabled
        ? nodes.presetSave
        : nodes.presetDelete
      ).focus();
  } else {
    if (lastSessionPreset.toLocaleLowerCase() === key) lastSessionPreset = "";
    nodes.presetStatus.textContent = `Deleted ${name}.`;
    if (nodes.presetDialog.open) nodes.presetSave.focus();
  }
});

// A picked card is a choice about this one interview, not about the filter the
// checkboxes carry, so it leaves them alone. Clicking the currently chosen card
// again toggles it off, releasing the manual selection and falling back to the
// default recommendation. When selecting a card, it suggests a length to go with
// the level it belongs to, which `setDuration` applies only if the candidate
// has not already chosen one.
for (const card of cards) {
  card.practiceInput.checked = practiceList.has(card.id);
  card.practiceInput.addEventListener("change", () => {
    // Another tab may have saved a change before its storage event arrives.
    refreshPracticeList();
    if (card.practiceInput.checked) practiceList.add(card.id);
    else practiceList.delete(card.id);
    const stored = JSON.stringify([...practiceList]);
    writeStored(PRACTICE_LIST_KEY, stored);
    practiceListSaved = readStored(PRACTICE_LIST_KEY) === stored;
    renderPracticeList();
    syncLobbyControls();
  });
  card.button.addEventListener("click", () => {
    if (logoutPending || logoutUnconfirmed) return;
    if (manualProblem && problem === card) {
      const hadFocus = document.activeElement === card.button;
      manualProblem = false;
      keptDraw = null;
      avoidedProblem = undefined;
      applyDifficulties();
      if (historyReady) {
        const note = manualDifficulty ? "" : applySuggestedLevel();
        // Releasing a manual pick falls back to deterministic recommendation.
        // If the card is due or the only match, it intentionally stays selected.
        recommend(note);
      } else {
        setProblem(null);
        nodes.recommendation.textContent = "";
      }
      if (card.button.hidden) focusProblemPicker();
      else if (hadFocus) card.button.focus();
      return;
    }
    // setProblem clears the exception; restore it when reselecting.
    const wasException = searchVisibilityException === card;
    manualProblem = true;
    setProblem(card);
    if (wasException) searchVisibilityException = card;
    setDuration(suggestedDuration(new Set([card.difficulty])));
    nodes.recommendation.textContent = `Selected problem: ${title(card)}.`;

    // Close the picker after a manual problem selection.
    setProblemPickerOpener(null);
    nodes.problemPicker.open = false;

    // Keep keyboard focus on a visible control.
    focusProblemPicker();

    scrollToSelection();
  });
}

window.addEventListener("storage", (event) => {
  if (event.storageArea !== storageArea("localStorage")) return;
  if (event.key === SESSION_PRESETS_KEY || event.key === null) {
    const stored = readSessionPresets();
    if (stored !== null) {
      const selected = nodes.presetSelect.value;
      const focusWasInsidePresetDialog = nodes.presetDialog.contains(
        document.activeElement,
      );
      sessionPresets = stored;
      if (!stored.some((preset) => preset.name === lastSessionPreset))
        lastSessionPreset = "";
      renderSessionPresets(selected);
      const focused = document.activeElement;
      if (
        focusWasInsidePresetDialog &&
        (!nodes.presetDialog.contains(focused) || focused.disabled)
      )
        nodes.presetSave.focus();
    }
  }
  if (event.key !== PRACTICE_LIST_KEY && event.key !== null) return;
  // Notifications can queue behind a newer write, including one by this tab.
  if (!refreshPracticeList()) return;
  practiceListSaved = true;
  renderPracticeList();
  syncLobbyControls();
});

nodes.randomProblem.addEventListener("click", () => {
  if (!historyReady || accountUpdatePending() || deletingReports) return;
  manualProblem = false;
  keptDraw = null;
  roll = Math.random();
  avoidedProblem = problem?.id;
  applyDifficulties();
  recommend("", "random");
});

nodes.practiceListPick.addEventListener("click", () => {
  if (lobbyActionsBlocked()) return;
  if (refreshPracticeList()) {
    renderPracticeList();
    syncLobbyControls();
  }
  const card = pickPracticeProblem(
    cards,
    practiceList,
    Math.random,
    problem?.id,
  );
  if (card) pickAcrossFilters(card, "From my list");
});

// Selects the sequel the way a list draw selects its pick, across the level
// filters, since moving up a level is the reason it is offered. The sibling
// is taken the same way, since the problem its focus came from may sit at a
// level that is no longer checked.
nodes.sequelSuggestionPick.addEventListener("click", () =>
  takeSuggestion(sequelSuggestion(cards, reports)?.to),
);
nodes.siblingSuggestionPick.addEventListener("click", () =>
  takeSuggestion(siblingSuggestion(cards, reports, selectedPracticeFocus)?.to),
);

function takeSuggestion(card) {
  if (lobbyActionsBlocked()) return;
  if (!card) return;
  // Selecting the suggestion hides the offer and its button with it, which
  // would drop keyboard focus to the body. The random draw stays visible, and the
  // guard above is the one that leaves it enabled.
  nodes.randomProblem.focus();
  pickAcrossFilters(card, "Selected problem");
}

function pickAcrossFilters(card, source) {
  manualProblem = true;
  keptDraw = null;
  applyProblemFilters();
  if (!nodes.problemSearch.value.trim()) revealChosenCard(card);
  setProblem(card);
  searchVisibilityException = card;
  setDuration(suggestedDuration(new Set([card.difficulty])));
  nodes.recommendation.textContent = `${source}: ${title(card)} (${card.difficulty}).`;
}

function refreshPracticeList() {
  // After a failed save, readable storage is older than this visit's changes.
  if (!practiceListSaved) return false;
  try {
    // A removed key means an empty list; a failed read keeps this visit's list.
    practiceList = parsePracticeList(
      storageArea("localStorage").getItem(PRACTICE_LIST_KEY),
      cardById,
    );
    return true;
  } catch {
    return false;
  }
}

function renderPracticeList() {
  for (const card of cards)
    card.practiceInput.checked = practiceList.has(card.id);
  const count = practiceList.size;
  document.querySelector("#practice-list-count").textContent =
    `${count} problem${count === 1 ? "" : "s"}`;
  const storageNote = practiceListSaved
    ? "Saved in this browser only."
    : "Kept for this visit only; browser storage is unavailable.";
  if (nodes.problemOnlyList.checked) applyTitleSearchFilters();
  nodes.practiceListStatus.textContent = count
    ? `Draws use all checked problems, regardless of filters. ${storageNote}`
    : `Check problems in the problem picker to add them. ${storageNote}`;
}

for (const input of levels) {
  input.addEventListener("change", () => {
    // Unchecking the last level is not a change: the box goes straight back,
    // so nothing downstream may move either, the recommendation included.
    if (!selectedDifficulties().size) {
      input.checked = true;
      return;
    }
    manualDifficulty = true;
    applyDifficulties();
    // A problem survives a filter that still includes it, whether it was
    // picked by hand or drawn: the checkbox answered which levels to offer,
    // not whether to throw away the problem on screen. Only a filter that now
    // hides it hands the choice back to the lobby.
    if (selectedProblemMatchesFilters()) {
      // Kept, a drawn problem is no longer what `roll` draws under this
      // filter, so the next `settle` would swap it. Held against the reports
      // in hand, which while the history is still loading are the ones about
      // to be replaced, so `settle` redraws then.
      if (!manualProblem) keptDraw = JSON.stringify(reports);
      return;
    }
    manualProblem = false;
    keptDraw = null;
    roll = Math.random();
    avoidedProblem = undefined;
    // Not before the reports are in. Recommending from an empty history here
    // would offer a problem the candidate has already passed and then swap it
    // when the fetch lands. `settle` makes the pick for this level instead, and
    // until it does there is nothing to start: whatever was picked belongs to
    // the levels this change just replaced.
    if (historyReady) {
      recommend();
    } else {
      setProblem(null);
      nodes.recommendation.textContent = "";
    }
  });
}

// Reuse the source-label title map, loading it only for LeetCode search.
// Search state changes visibility, not the recommended problem.
let leetcodeSearchState = "idle";
const selectedSearchMode = () =>
  [...nodes.problemSearchModes].find((input) => input.checked)?.value ??
  "scenario";

async function loadLeetCodeSearchTitles() {
  if (leetcodeSearchState === "loading") {
    // Re-entering LeetCode mode during an earlier lookup must hide stale cards.
    applyProblemFilters();
    return;
  }
  if (leetcodeSearchState === "ready") return;
  leetcodeSearchState = "loading";
  applyProblemFilters();
  try {
    const pages = await loadPageMap();
    if (!pages) throw new Error("LeetCode title map is unavailable");
    const titles = new Map(
      Object.values(pages)
        .filter((entry) => entry.page && entry.source)
        .map((entry) => [entry.page, entry.source]),
    );
    for (const card of cards) card.leetcodeTitle = titles.get(card.id) ?? "";
    leetcodeSearchState = "ready";
  } catch {
    leetcodeSearchState = "failed";
  }
  if (selectedSearchMode() === "leetcode") applyTitleSearchFilters();
}

for (const input of nodes.problemSearchModes) {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    nodes.problemSearch.placeholder =
      input.value === "leetcode"
        ? "Search LeetCode numbers or titles"
        : "Search scenario titles";
    if (input.value === "leetcode" && leetcodeSearchState !== "ready")
      void loadLeetCodeSearchTitles();
    else applyTitleSearchFilters();
  });
}

nodes.problemOnlyList.addEventListener("change", applyTitleSearchFilters);

nodes.problemTopic.addEventListener("change", () => {
  filterSelectionChanged();
});

nodes.problemSearch.addEventListener("input", () => {
  applyTitleSearchFilters();
});

nodes.problemFiltersReset.addEventListener("click", () => {
  nodes.problemOnlyList.checked = false;
  nodes.problemSearch.value = "";
  nodes.problemSearchModes[0].checked = true;
  nodes.problemSearch.placeholder = "Search scenario titles";
  nodes.problemTopic.value = "";
  filterSelectionChanged();
});

const groundingPanel = mountGroundingPanel(
  document,
  globalThis.CODETRIAL_DOCUMENT_RECIPIENTS ?? "",
  tabStorage,
);

let progressNormalized = [];
let progressLoaded = false;
let historyPageMapLookupFailed = false;
// Which store the list on screen came from: "account", "device", or null once
// both were cleared. historySource() reads it, and the summary's wording is
// derived from it, so rewording the summary cannot change the source.
let progressSource = null;
const PROGRESS_WORDING = {
  account: "saved to your account",
  device: "saved on this device",
};
const progressWording = () =>
  progressSource === "account" &&
  progressNormalized.some((row) => row.deviceOnly)
    ? "saved to your account or this device"
    : (PROGRESS_WORDING[progressSource] ?? "saved");
let progressLogin = null;
const progressFilters = {
  problemId: nodes.progressProblem,
  difficulty: nodes.progressDifficulty,
  language: nodes.progressLanguage,
  durationMin: nodes.progressDuration,
  interviewMode: nodes.progressMode,
};

function progressFilterValues() {
  return Object.fromEntries(
    Object.entries(progressFilters).map(([key, filter]) => [key, filter.value]),
  );
}

function progressFiltersAreClear() {
  const { from, to } = readProgressDates();
  return (
    from === null &&
    to === null &&
    Object.values(progressFilterValues()).every((value) => value === "all")
  );
}

let initialHistory = captureInitialHistory();

function captureInitialHistory() {
  const hash = window.location.hash;
  if (!parseHistoryDestination(hash)) return null;
  const type = performance.getEntriesByType("navigation")[0]?.type;
  const restored = type === "back_forward";
  const interaction = new AbortController();
  const options = { capture: true, once: true, signal: interaction.signal };
  for (const event of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(event, () => interaction.abort(), options);
  }
  // Reload and Back restore an earlier offset while the rows are loading, so
  // only a fresh navigation treats scrolling as the visitor's own, and only
  // the document's: the capture listener also sees every nested scroller.
  if (type === "navigate") {
    window.addEventListener(
      "scroll",
      (event) => {
        if (event.target === document) interaction.abort();
      },
      { capture: true, signal: interaction.signal },
    );
  }
  return {
    hash,
    restored,
    saved: restored ? window.history.state?.attemptScroll : null,
    interaction,
  };
}

function takeInitialHistory() {
  const pending = initialHistory;
  initialHistory = null;
  return pending;
}

function historySource() {
  // The store drawn, not the session: a failed device delete draws the device
  // list while the account is still signed in.
  return progressSource === "account" ? progressLogin : null;
}

function matchesSavedAttemptView(saved, hash) {
  return (
    saved?.hash === hash &&
    saved.login === historySource() &&
    progressFiltersAreClear()
  );
}

/// Where the list sits in the window, so Back can put it there again. Rows
/// come back collapsed and so does Advanced settings, which makes a raw scroll
/// offset point somewhere else. This is the first row on screen with its
/// distance from the top of the window, a reader inside an open report coming
/// back to the top of its row; past the list, its bottom edge stands in. With
/// the list still below the window there is nothing to anchor to.
function historyAnchor() {
  // Hidden until the first load ends, so nobody was reading it.
  if (nodes.history.hidden) return null;
  for (const row of nodes.attemptHistory.children) {
    const { top, bottom } = row.getBoundingClientRect();
    if (bottom <= 0 || !row.dataset.attemptId) continue;
    if (top >= window.innerHeight) return null;
    const open = !row.querySelector(":scope > [data-attempt-report]")?.hidden;
    return { id: row.dataset.attemptId, top: open ? Math.max(top, 0) : top };
  }
  // A list with no rows, as filters that match nothing leave it, can still
  // end below the window.
  const end = nodes.attemptHistory.getBoundingClientRect().bottom;
  return end >= window.innerHeight ? null : { end };
}

/// The window offset that puts the list back where `historyAnchor` saw it:
/// the saved row at its old distance from the top, else the list's bottom
/// edge, else the raw offset when neither is on the page any more.
function savedViewTop({ y, anchor }) {
  const row = [...nodes.attemptHistory.children].find(
    (item) => anchor?.id && item.dataset.attemptId === anchor.id,
  );
  if (row) return row.getBoundingClientRect().top + window.scrollY - anchor.top;
  if (Number.isFinite(anchor?.end))
    return (
      nodes.attemptHistory.getBoundingClientRect().bottom +
      window.scrollY -
      anchor.end
    );
  return y;
}

window.addEventListener("pagehide", () => {
  const hash = window.location.hash;
  if (!parseHistoryDestination(hash)) return;
  // Only a rendered unfiltered list has a position that can be restored. The
  // anchor is kept either way: without a hash the saved page is refused, but
  // Back still knows whether the visitor was reading the list.
  const attemptScroll =
    historyReady && shownAttempts.length > 0 && progressFiltersAreClear()
      ? {
          hash,
          login: historySource(),
          y: window.scrollY,
          anchor: historyAnchor(),
          ...attemptPagination.position(),
        }
      : { anchor: historyAnchor() };
  window.history.replaceState({ ...window.history.state, attemptScroll }, "");
});

window.addEventListener("hashchange", () => {
  const destination = parseHistoryDestination(window.location.hash);
  setShown(
    nodes.deviceReportNote,
    historyReady &&
      progressLoaded &&
      linkedHistoryStatus(destination).deviceOnly,
  );
});
/// From learning that the history belongs to another login until its rows land.
/// The old list stays visible meanwhile; lock pagination, selection, and
/// "Download selected" until the new account's list is drawn, which clears
/// the old selection and resets the page.
let paginationSourcePending = false;
/// Attempts unticked for "Download selected", by `selectionKey`. Emptied only
/// when the history changes source, so a choice survives a filter change and
/// the reload that deleting another report triggers.
const unselectedAttempts = new Set();
/// All matching attempts, including other pages, available to batch downloads.
let shownAttempts = [];
const attemptPagination = mountAttemptPagination({
  controls: nodes.attemptPagination,
  heading: nodes.attemptHistoryTitle,
  history: nodes.attemptHistory,
  size: document.querySelector("#attempt-page-size"),
  previous: document.querySelector("#attempt-page-previous"),
  next: document.querySelector("#attempt-page-next"),
  status: document.querySelector("#attempt-page-status"),
  announcement: nodes.attemptPageAnnouncement,
  render: () => renderAttemptHistory(shownAttempts, true),
});
let downloadingSelectedAttempts = false;
const selectedProgressPhases = new Map();
/// Whether the history on screen came from an account: null until /api/session
/// answers, and never assumed false, because a browser that cannot ask is not a
/// browser that knows there is nothing on the server.
let accountHistory = null;

function applyProgressFilters() {
  if (progressNormalized.length === 0) return;
  attemptPagination.reset();
  renderProgress();
}

const readProgressDates = mountProgressDates({
  from: document.querySelector("#progress-from"),
  to: document.querySelector("#progress-to"),
  status: document.querySelector("#progress-date-error"),
  onChange: applyProgressFilters,
});

for (const filter of Object.values(progressFilters)) {
  filter.addEventListener("change", applyProgressFilters);
}
nodes.deleteReports.addEventListener("click", deleteSavedReports);
nodes.attemptSelectAll.addEventListener("click", () => {
  const select = !allAttemptsSelected();
  for (const attempt of shownAttempts) {
    if (select) unselectedAttempts.delete(selectionKey(attempt));
    else unselectedAttempts.add(selectionKey(attempt));
  }
  for (const box of nodes.attemptHistory.querySelectorAll(
    "[data-attempt-select]",
  ))
    box.checked = select;
  syncAttemptSelection();
});
// Every row starts ticked and device history keeps hundreds of reports, so one
// click with no filter could drop that many files into Downloads. Past a
// handful, the count is said and confirmed before anything is saved.
const MAX_UNCONFIRMED_DOWNLOADS = 5;
nodes.attemptDownloadSelected.addEventListener("click", async () => {
  if (downloadingSelectedAttempts || nodes.attemptDownloadSelected.disabled)
    return;
  const selected = selectedAttempts();
  const history = progressNormalized;
  if (
    selected.length > MAX_UNCONFIRMED_DOWNLOADS &&
    !window.confirm(
      `Download ${selected.length} reports? Each one is saved as its own Markdown file.`,
    )
  )
    return;
  downloadingSelectedAttempts = true;
  nodes.attemptDownloadSelected.disabled = true;
  try {
    let categories = historyCategories;
    if (
      !categories &&
      selected.some((attempt) => canCompareAttempt(attempt, history))
    ) {
      categories = loadCategoryMapWithin(REQUEST_TIMEOUT_MS);
    }
    await Promise.all(
      selected.map((attempt) =>
        exportSavedReport(attempt, undefined, categories),
      ),
    );
    // Chrome saves the first file of one click and asks before the rest, or
    // drops them silently once the site is blocked. Neither reaches the page, so
    // the note says how to recover rather than what happened.
    nodes.attemptDownloadNote.textContent =
      selected.length > 1
        ? "Your browser may ask to allow multiple downloads from this page. If only the first file arrived, allow automatic downloads for this site in the browser's site settings and try again."
        : "";
  } finally {
    downloadingSelectedAttempts = false;
    syncAttemptSelection(true);
  }
});

const durations = [...document.querySelectorAll("[data-duration]")];
defaultDuration = Number(
  document.querySelector("[data-duration].selected")?.dataset.duration,
);
for (const button of durations) {
  button.addEventListener("click", () => {
    if (starting) return;
    setDuration(Number(button.dataset.duration), true);
  });
}

for (const button of document.querySelectorAll("[data-loop]")) {
  button.addEventListener("click", () => {
    if (starting) return;
    setInterviewLoop(button.dataset.loop);
    rememberSettings();
  });
}

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => {
    // A start already on its way out has read the mode it will open, so a
    // click now would light a surface the interview is not going to use.
    if (starting) return;
    setInterviewMode(button.dataset.mode);
    renderPracticeFocus();
    rememberSettings();
  });
}

nodes.exampleDrawing.addEventListener("change", () => {
  rememberSettings();
  applyCostNote();
});
nodes.candidateLed.addEventListener("change", rememberSettings);

const browserPractice = document.querySelector("#browser-practice");
const practiceNote = document.querySelector("#browser-practice-note");
browserPractice.addEventListener("change", () => {
  rememberSettings();
  applyCostNote();
});

function incompatiblePractice() {
  return (
    browserPractice.checked &&
    !supportsBrowserPractice({
      selection: selectionMode,
      interviewLoop,
      mode,
      exampleDrawing: nodes.exampleDrawing.checked,
      candidateLed: nodes.candidateLed.checked,
      recordingEnabled: globalThis.CODETRIAL_RECORDING_ENABLED,
    })
  );
}

const start = document.querySelector("#start");

let signInFirst = false;

/// True for as long as a start is on its way out. The sign-in round trip is the
/// one window where this handler is suspended with the page still live under
/// it, and everything the candidate can touch during it writes the button's
/// disabled state. Without this a card click re-armed a button that was already
/// leaving and bought a second navigation out of one start.
let starting = false;

restoreSettings();
renderSessionPresets();
renderPracticeList();

selection.addEventListener("change", syncSelectionMode);
syncSelectionMode();

function syncSelectionMode() {
  selectionMode = selection.value;
  const strict = selectionMode === "strict";
  if (strict) retryLanguage = null;
  for (const panel of [
    document.querySelector(".random-picker"),
    document.querySelector(".practice-list-picker"),
    nodes.problemPicker,
  ])
    panel.hidden = strict;
  document.querySelector("#selection-note").hidden = !strict;
  syncLobbyControls();
}

// The button by name, not by asking the event which element it was dispatched
// to: the browser clears that property when dispatch ends, so every line after
// the first `await` was writing to null. A gated candidate signed in, the
// handler threw on the next line, and the button stayed disabled on "Recording
// GitHub..." with the interview never starting.
start.addEventListener("click", async () => {
  syncSelectionMode();
  if (
    incompatiblePractice() ||
    (selectionMode === "practice" && !problem) ||
    (selectionMode === "strict" &&
      (!historyReady || accountHistory !== true)) ||
    starting ||
    accountUpdatePending() ||
    sessionUnknownWithoutStorage() ||
    deletingReports
  )
    return;
  // The whole form is read here, before the sign-in round trip below, because
  // every control the candidate can still touch during it feeds this URL.
  // Reading them afterwards shipped an interview that was 45 minutes when the
  // button was pressed and 60 by the time it was answered, and the same for
  // the round plan and the profile beside them. One read, then go.
  const destination = new URL("/interview", window.location.origin);
  if (browserPractice.checked)
    destination.searchParams.set("interviewer", "local");
  // The scenario's page name, not the id: the address bar is on screen for the
  // whole interview, and the id is the published problem's slug.
  const strict = selectionMode === "strict";
  if (strict) {
    destination.searchParams.set("selection", "strict");
    for (const difficulty of selectedDifficulties())
      destination.searchParams.append("difficulty", difficulty);
  } else destination.searchParams.set("problem", problem.id);
  destination.searchParams.set("duration", String(duration));
  destination.searchParams.set("loop", interviewLoop);
  destination.searchParams.set("mode", mode);
  if (mode === "coding" && nodes.exampleDrawing.checked)
    destination.searchParams.set("exampleDrawing", "1");
  if (nodes.candidateLed.checked)
    destination.searchParams.set("candidateLed", "1");
  if (!strict && mode === "coding" && retryLanguage)
    destination.searchParams.set("language", retryLanguage);
  setEditorOptions(destination.searchParams, selectedEditorOptions());
  setIndent(destination.searchParams, nodes.editorIndent.value);
  const profile = {
    role: nodes.profileRole.value.trim(),
    seniority: nodes.profileSeniority.value,
    targetCompany: nodes.profileCompany.value.trim(),
  };
  if (profile.role) destination.searchParams.set("role", profile.role);
  if (profile.seniority)
    destination.searchParams.set("seniority", profile.seniority);
  if (profile.targetCompany)
    destination.searchParams.set("company", profile.targetCompany);
  let packet = null;
  try {
    // A coding-only interview has no use for the snippets, so it neither sends
    // them nor asks to. They stay checked for the other loop.
    if (interviewLoop !== "coding_only")
      packet = groundingPanel.selectedPacket(nodes.groundingConsent.checked);
  } catch (error) {
    snippetsRefused = true;
    showGroundingError(error);
    return;
  }

  snippetsRefused = false;
  nodes.groundingError.textContent = "";
  // Assumes a block on storage also refuses the session cookie, where signing in
  // here would reach the interview signed out and come straight back. A block on
  // storage alone can still sign in through Use GitHub or Enter in the field,
  // which stay ungated.
  if (signInFirst && tabStorageBlocked) {
    nodes.accountStatus.textContent = SITE_DATA_NEEDED;
    // Bring the account field and its recovery message into view.
    nodes.githubLogin.focus();
    return;
  }

  starting = true;
  syncLobbyControls();
  if (signInFirst) {
    start.textContent = "Recording GitHub...";
    const attempt = Symbol();
    pendingLogin = attempt;
    const recorded = await recordGitHubLogin(attempt);
    if (pendingLogin !== attempt) return;
    pendingLogin = null;
    if (!recorded) {
      starting = false;
      // The same round trip can leave nothing selected, so readiness must be
      // recomputed instead of unconditionally enabling Start.
      syncLobbyControls();
      setStartGate(true);
      return;
    }
    // The login is recorded, so the gate is answered. Leaving it set told a
    // candidate who had just signed in to sign in again on the next bail-out
    // below, and spent a second /api/login doing it.
    signInFirst = false;
  }
  start.textContent = "Starting...";
  const focus = nodes.practiceFocusShareInput.checked
    ? (selectedPracticeFocus ?? practiceFocus(reports))
    : null;
  if (!nodes.groundingConsent.checked) packet = null;
  try {
    if (strict) resetAssignments(tabStorage);
    try {
      storeGroundingPacket(tabStorage, packet);
    } catch (error) {
      snippetsRefused = true;
      throw error;
    }
    storeSharedFocus(tabStorage, focus?.weakness ?? null);
  } catch (error) {
    showGroundingError(error);
    starting = false;
    syncLobbyControls();
    setStartGate(signInFirst);
    return;
  }
  window.location.href = destination.toString();
});

// Returning from the media preflight can restore this page from the browser's
// back/forward cache after the start button was deliberately disabled.
window.addEventListener("pageshow", (event) => {
  // Form restoration can follow pageshow without firing change. Read the DOM
  // on the next task; syncLobbyControls keeps an in-flight start latched.
  setTimeout(() => {
    syncSelectionMode();
    // The date controller queued its pageshow read first. Use its applied
    // dates before opening a linked attempt or restoring a saved position.
    if (!event.persisted && initialHistory?.restored && historyLoad === 0)
      refreshHistory();
  }, 0);
  // Only the restore. A normal load fires this too, after `load`, which is
  // late enough to re-enable a button the candidate already pressed and hand
  // them a second navigation.
  if (!event.persisted) return;
  nodes.problemOnlyList.checked = false;
  nodes.problemSearch.value = "";
  nodes.problemSearchModes[0].checked = true;
  nodes.problemSearch.placeholder = "Search scenario titles";
  nodes.problemTopic.value = "";
  applyProblemFilters();
  // The cache holds the page as it was before the candidate left, and a login
  // recorded on the way out is in none of it, so restoring what it holds told
  // somebody who had just signed in to sign in. Ask the server instead, and
  // treat the reports in hand as in flight again while it answers: the button
  // stays down and a difficulty change waits, exactly as on a first load.
  // `starting` with it: the page came back, so whatever start was on its way
  // out did not happen, and a latch left set here disables the button for good.
  if (starting) pendingLogin = null;
  starting = false;
  // Another lobby in this tab may have changed the marker while this page was cached.
  if (!logoutPending && tabStorage)
    logoutUnconfirmed = readStored(LOGOUT_UNCONFIRMED_KEY, tabStorage) === "1";
  refreshHistory();
  // Coming back to the lobby this way is the same moment as loading it.
  void updateNotice.refresh();
});

nodes.githubLogin.addEventListener("keydown", (event) => {
  // Some input methods end composition before its confirming keydown. The
  // legacy IME code remains 229 even when isComposing is already false.
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229)
    return;
  event.preventDefault();
  nodes.loginLink.click();
});

nodes.loginLink.addEventListener("click", async () => {
  if (starting || nodes.loginLink.hidden || nodes.loginLink.disabled) return;
  const login = Symbol();
  pendingLogin = login;
  syncLobbyControls();
  try {
    // Retrying an account check must not create another recorded session.
    if (!loginResult) {
      if (!(await recordGitHubLogin(login)) || pendingLogin !== login) return;
      loginResult = "recorded";
    }
    // The refresh holds the controls until it can restore focus to Retry.
    if (pendingLogin === login) pendingLogin = null;
    await refreshHistory();
    restoreLogoutFocus();
  } finally {
    if (pendingLogin === login) {
      pendingLogin = null;
      syncLobbyControls();
    }
  }
});

// Card selection and history completion can both re-arm Start. Keep their
// view of the account transition in one place, including the GET-only retry.
function syncLobbyControls() {
  const accountBusy = accountUpdatePending();
  // Practice may start a manual pick during the initial history load. Strict
  // waits for a signed-in account and suggested difficulties to settle.
  const incompatible = incompatiblePractice();
  browserPractice.disabled = starting;
  practiceNote.classList.toggle("visually-hidden", !incompatible);
  practiceNote.textContent = incompatible
    ? `${BROWSER_PRACTICE_REQUIREMENTS} Or clear Browser AI (text only) in Advanced settings for a voice interview.`
    : "";
  start.disabled =
    incompatible ||
    (selectionMode === "practice" && !problem) ||
    (selectionMode === "strict" &&
      (!historyReady || accountHistory !== true)) ||
    starting ||
    accountBusy ||
    sessionUnknownWithoutStorage() ||
    deletingReports;
  const signOutBlocksPick = logoutPending || logoutUnconfirmed;
  for (const card of cards) card.button.disabled = signOutBlocksPick;
  for (const retry of nodes.attemptHistory.querySelectorAll(
    "[data-retry-attempt]",
  ))
    retry.disabled = signOutBlocksPick;
  selection.disabled = starting;
  nodes.loginLink.disabled =
    starting ||
    pendingLogin !== null ||
    logoutPending ||
    historyRefreshing ||
    deletingReports;
  nodes.randomProblem.disabled =
    !historyReady || accountBusy || deletingReports;
  if (!practiceList.size && document.activeElement === nodes.practiceListPick)
    nodes.practiceListStatus.focus();
  // The click handlers' own guard, so no button looks pressable while a press
  // would do nothing.
  const blocked = lobbyActionsBlocked();
  nodes.practiceListPick.disabled = !practiceList.size || blocked;
  nodes.sequelSuggestionPick.disabled = blocked;
  nodes.siblingSuggestionPick.disabled = blocked;
  syncPresetControls();
  nodes.logout.disabled = starting || logoutPending || deletingReports;
  setOff(nodes.peerPractice, "inert", logoutPending || logoutUnconfirmed);
  setOff(nodes.recordingHistory, "inert", deletingReports || logoutPending);
  nodes.deleteReports.disabled = blocked;
  for (const remove of nodes.attemptHistory.querySelectorAll(
    "[data-delete-report]",
  ))
    remove.disabled = blocked;
  attemptPagination.setDisabled(deletingReports || paginationSourcePending);
}

function accountUpdatePending() {
  return (
    pendingLogin !== null ||
    loginResult !== null ||
    logoutPending ||
    logoutUnconfirmed ||
    historyRefreshing
  );
}

/// Practice may start before the account answers, except where storage is
/// blocked: the answer then decides whether Start can sign in at all.
function sessionUnknownWithoutStorage() {
  return !historyReady && accountHistory === null && tabStorageBlocked;
}

/// One rule for the picks that read the history and for every delete: until the
/// lobby knows whose list is on screen, a delete cannot say which copy it is
/// removing.
function lobbyActionsBlocked() {
  return !historyReady || starting || accountUpdatePending() || deletingReports;
}

/// The server refuses to mint a token without a session, so this only saves the
/// candidate a round trip into a room they cannot join. The token endpoint is
/// the real gate; this only points the button at GitHub sooner.
function setStartGate(blocked) {
  signInFirst = blocked;
  start.textContent = blocked ? "Use GitHub to start" : "Start interview";
}

function setLogoutUnconfirmed(value) {
  logoutUnconfirmed = value;
  writeStored(LOGOUT_UNCONFIRMED_KEY, value ? "1" : "", tabStorage);
}

nodes.logout.addEventListener("click", async () => {
  if (nodes.logout.hidden || nodes.logout.disabled) return;
  // Neither a session read nor a report read started before sign-out is current.
  historyLoad += 1;
  // Sign-out supersedes the sign-in even if its reports are still loading.
  pendingLogin = null;
  loginResult = null;
  logoutPending = true;
  const previousLogoutUnconfirmed = logoutUnconfirmed;
  // A reload can happen while the server is still processing the POST.
  setLogoutUnconfirmed(true);
  nodes.accountStatus.textContent = "Signing out...";
  syncLobbyControls();
  try {
    const response = await fetch("/api/logout", {
      method: "POST",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) {
      setLogoutUnconfirmed(false);
      window.location.reload();
      return;
    }
    // Gateway failures can arrive while the upstream logout is still running.
    if (![502, 503, 504].includes(response.status)) {
      setLogoutUnconfirmed(previousLogoutUnconfirmed);
    }
  } catch {
    // Recover below when the browser receives no response.
  }
  await refreshHistory({ afterLogout: true });
});

function finishLogoutRecovery() {
  if (!logoutPending) return;
  logoutPending = false;
  syncLobbyControls();
  restoreLogoutFocus();
}

function restoreLogoutFocus() {
  if (
    document.activeElement === document.body ||
    (nodes.logout.hidden && document.activeElement === nodes.logout)
  ) {
    if (loginResult && !nodes.loginLink.hidden) {
      nodes.loginLink.focus();
      return;
    }
    const retry = !nodes.logout.hidden
      ? nodes.logout
      : !nodes.githubLogin.hidden
        ? nodes.githubLogin
        : nodes.loginLink;
    retry.focus();
  }
}

applyDifficulties();
// Nothing is recommended before the reports arrive, because they choose the
// level as well as the problem. The button ships disabled and `setProblem` is
// what enables it, so the gap is a button that cannot be pressed rather than
// one that starts an interview on nothing. `finally` rather than `then` for the
// same reason: a rejection in `loadAccount` would otherwise leave it disabled
// for good.
if (!initialHistory?.restored) refreshHistory();

function refreshHistory({ afterLogout = false } = {}) {
  if (logoutPending && !afterLogout) return;
  const initial = initialHistory;
  renderProblemAttempts([]);
  const generation = ++historyLoad;
  historyRefreshing = generation > 1;
  historyReady = false;
  nodes.reportDeleteStatus.textContent = "";
  syncLobbyControls();
  // A cached page may retain its selection while its account is unknown.
  start.disabled = true;
  // A restored page can start a second load before the first one finishes.
  let recheckDisplacedFocus = false;
  return loadAccount(generation, afterLogout)
    .then((displaced) => {
      recheckDisplacedFocus = displaced;
    })
    .finally(() => {
      if (generation === historyLoad) {
        historyRefreshing = false;
        settle();
        if (afterLogout) finishLogoutRecovery();
        if (recheckDisplacedFocus) restoreLogoutFocus();
        const undisturbed =
          initial &&
          !initial.interaction.signal.aborted &&
          document.activeElement === document.body &&
          !nodes.history.hidden;
        if (undisturbed) initial.restoreScroll?.();
        initial?.interaction.abort();
      }
    });
}

/// What the lobby settles into once it knows the candidate's history: the level
/// that history points at, a problem at that level, and a start button.
///
/// Shared by sign-in and back/forward restores. Both refetch the reports, so
/// only re-enabling Start would leave the checked level and its explanation
/// describing history the page had already replaced.
function settle() {
  const sourceWasPending = paginationSourcePending;
  paginationSourcePending = false;
  if (sourceWasPending) syncAttemptSelection(true);
  historyReady = true;
  const focusedCard = cards.find(
    (card) => card.button === document.activeElement,
  );
  // A back/forward restore reapplies the filters. Keep an explicit choice
  // visible, whether selected by card, practice draw or history's Try again.
  // Title search and saved-only browsing still own card visibility.
  if (manualProblem && problem && !nodes.problemSearch.value.trim())
    revealChosenCard(problem);
  // Refreshed reports that differ from the ones a kept draw came from may have
  // just recorded it as passed, so the lobby draws again.
  if (keptDraw !== null && keptDraw !== JSON.stringify(reports))
    keptDraw = null;
  // The level suggestion only applies when the candidate has not already said
  // what they want. Moving their checkboxes would also hide the card they just
  // picked.
  const note = manualDifficulty || manualProblem ? "" : applySuggestedLevel();
  recommend(note);
  // `recommend` returns without touching anything when the candidate's own pick
  // still stands, so the button the account refresh held down needs releasing
  // here rather than there.
  syncLobbyControls();
  // If the focused card got hidden, recover focus to a visible picker control.
  if (focusedCard?.button.hidden) focusProblemPicker();
}

function setRecordingHistoryAvailable(available) {
  if (!nodes.recordingHistory) return;
  setOff(nodes.recordingHistory, "hidden", !available);
  nodes.historyHeader.hidden = !available && nodes.deleteReports.hidden;
}

async function loadAccount(
  generation,
  afterLogout,
  recheckReports401 = afterLogout || logoutUnconfirmed,
) {
  accountHistory = null;
  let signedOutMessage = "Signed out";
  try {
    const session = await fetchJson("/api/session");
    if (generation !== historyLoad) return;
    if (
      typeof session?.signedIn !== "boolean" ||
      (session.signedIn && typeof session.user?.login !== "string")
    ) {
      throw new Error("Invalid account response");
    }
    const login = session.signedIn ? session.user.login : null;
    if (login !== progressLogin) {
      moveFocusOut(
        nodes.attemptHistoryTitle,
        nodes.attemptSelection,
        nodes.attemptHistory,
      );
      paginationSourcePending = true;
      syncLobbyControls();
      syncAttemptSelection(true);
    }
    progressLogin = login;
    accountHistory = false;
    // Re-suggest only when the operator's length differs from the markup's, so
    // a lobby on the built-in default keeps a problem the candidate picked, or
    // when a restored lobby learns a ceiling other than the one it settled
    // under (a suggestion made by hand-ticking a level is not a choice).
    const operatorDuration =
      Number.isFinite(session.defaultDurationMin) &&
      session.defaultDurationMin !== defaultDuration;
    const ceilingMoved =
      Number.isFinite(durationCeiling) &&
      Number.isFinite(session.maxDurationMin) &&
      session.maxDurationMin !== durationCeiling;
    if (operatorDuration) defaultDuration = session.defaultDurationMin;
    setOff(
      nodes.peerPractice,
      "hidden",
      !(session.peerEnabled && session.signedIn && session.identityVerified),
    );
    applyDurationCeiling(session.maxDurationMin);
    // Not under a start already on its way: it took the length on screen, and
    // moving the row now would show one interview and run another.
    if ((operatorDuration || ceilingMoved) && !starting) {
      // A problem picked by hand before the session answered suggested its own
      // length from its own difficulty; the checkboxes would overrule it.
      setDuration(
        suggestedDuration(
          manualProblem && problem
            ? new Set([problem.difficulty])
            : selectedDifficulties(),
        ),
      );
    }
    candidateVideo =
      typeof session.candidateVideo === "boolean"
        ? session.candidateVideo
        : null;
    applyCostNote();
    setRecordingHistoryAvailable(
      session.signedIn && session.recordingAvailable === true,
    );
    if (!session.signedIn && logoutUnconfirmed) {
      setLogoutUnconfirmed(false);
    }
    if (session.signedIn) {
      loginResult = null;
      accountHistory = true;
      nodes.loginLink.textContent = "Use GitHub";
      nodes.accountStatus.textContent = logoutUnconfirmed
        ? "Could not confirm sign-out. Interviews are paused until sign-out is confirmed. Sign out again to continue."
        : afterLogout
          ? "Sign-out failed. Try again."
          : `Signed in as ${session.user.login}`;
      nodes.githubLogin.hidden = true;
      nodes.loginLink.hidden = true;
      nodes.logout.hidden = false;
      setStartGate(false);
      // A confirmed session enables another sign-out even while reports load.
      if (afterLogout) finishLogoutRecovery();
      return await renderServerHistory(generation, recheckReports401);
    }
    const unconfirmedLogin =
      loginResult === "recorded" || loginResult === "unknown";
    if (unconfirmedLogin) {
      signedOutMessage =
        loginResult === "recorded"
          ? "GitHub username recorded, but no signed-in session was found. Try signing in again."
          : "No signed-in session was found. Try signing in again.";
    }
    loginResult = null;
    nodes.loginLink.textContent = "Use GitHub";
    if (session.loginRequired && !session.guestModeAvailable) {
      nodes.accountStatus.textContent = unconfirmedLogin
        ? signedOutMessage
        : tabStorageBlocked
          ? SITE_DATA_NEEDED
          : "Enter your GitHub username to start.";
      nodes.githubLogin.hidden = false;
      nodes.loginLink.hidden = false;
      nodes.logout.hidden = true;
      setStartGate(true);
      await renderLocalHistory(generation);
      return;
    }
  } catch {
    // A failed account check does not mean the server will refuse a token, and
    // the editor still works offline either way, so do not lock the page.
    // The billing notice from an earlier answer comes down because the page
    // can no longer tell who pays, not because nothing will be billed: Start
    // stays enabled, and an interview started now may still be.
    if (generation === historyLoad) {
      setRecordingHistoryAvailable(false);
      setOff(nodes.peerPractice, "hidden", true);
      candidateVideo = null;
      applyCostNote();
    }
  }
  if (generation !== historyLoad) return;
  // After sign-out, or with storage blocked, an unknown session needs an
  // explicit account check before Start can proceed. Retry is GET.
  if (
    accountHistory === null &&
    (tabStorageBlocked || afterLogout || logoutUnconfirmed)
  ) {
    loginResult ??= "unchecked";
    // A restored page may still be labelled for the start that left it.
    setStartGate(signInFirst);
  }
  if (loginResult) {
    showAccountCheckError();
    return;
  }
  nodes.accountStatus.textContent = signedOutMessage;
  nodes.githubLogin.hidden = false;
  nodes.loginLink.hidden = false;
  nodes.logout.hidden = true;
  setStartGate(false);
  await renderLocalHistory(generation);
}

function showAccountCheckError() {
  const unchecked = loginResult === "unchecked";
  nodes.accountStatus.textContent = unchecked
    ? "Could not check your account. Retry the account check."
    : loginResult === "recorded"
      ? "GitHub username recorded, but the account could not be refreshed."
      : "Could not confirm the sign-in result. Retry the account check.";
  nodes.githubLogin.hidden = true;
  nodes.loginLink.hidden = false;
  nodes.loginLink.textContent = "Retry account check";
  nodes.logout.hidden = unchecked;
  showProgressError(
    "Could not load account progress. Retry the account check.",
  );
}

async function recordGitHubLogin(attempt) {
  const login = nodes.githubLogin.value.trim().replace(/^@+/, "");
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(login)) {
    nodes.accountStatus.textContent = "Enter a valid GitHub username.";
    nodes.githubLogin.focus();
    return false;
  }
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      // The server already said what is wrong (bad handle, rate limited, not
      // configured); replacing that with a generic line throws it away.
      const body = await response.json().catch(() => null);
      if (pendingLogin !== attempt) return false;
      nodes.accountStatus.textContent =
        body?.error || "Could not record GitHub username.";
      return false;
    }
    return true;
  } catch {
    // A superseded login must leave the newer account refresh in control.
    if (pendingLogin !== attempt) return false;
    // A timeout or dropped connection does not undo a server-side write.
    // Invalidate reads sent before this outcome, then offer a GET-only retry.
    loginResult = "unknown";
    historyLoad += 1;
    historyRefreshing = false;
    accountHistory = null;
    showAccountCheckError();
    settle();
    return false;
  }
}

async function renderServerHistory(generation, recheckReports401) {
  try {
    const data = await fetchJson("/api/reports");
    if (generation !== historyLoad) return;
    // The picker needs the account row's timestamp for review scheduling and
    // the verdict as it was saved; the progress panel normalizes its own.
    // The server reads its rows back under page names, so no map is needed.
    const rows = withLocalCode(data.reports);
    reports = rows.map(pickerEntry);
    const practice = readDeviceHistory().filter(
      (row) =>
        isBrowserPractice(row?.report) && row.deviceLogin === progressLogin,
    );
    showProgress([...rows, ...practice], "account");
  } catch (error) {
    if (generation !== historyLoad) return;
    if (recheckReports401 && error.status === 401) {
      // The session may have ended between the recovery check and this read.
      const logoutHadFocus = document.activeElement === nodes.logout;
      await loadAccount(generation, true, false);
      return logoutHadFocus && nodes.logout.hidden;
    }
    showProgressError("Could not load saved account progress.");
  }
}

function belongsToCurrentLogin(row) {
  return (
    !row?.deviceLogin || (accountHistory && row.deviceLogin === progressLogin)
  );
}

/// Local history saved before problems had page names carries published ids.
/// The map, fetched only when such an entry is there, renames them in place
/// once, so the picker still knows what the candidate has passed and the next
/// visit fetches nothing. Account history needs none of this: the server reads
/// it back under page names.
async function renderLocalHistory(generation = historyLoad) {
  try {
    // Both stores, merged by `readDeviceHistory`: the review list keeps
    // attempts long after the 20-row history has dropped them, so it can hold
    // a published id the history no longer shows.
    let entries = readDeviceHistory();
    let pageMapLookupFailed = false;
    if (needsPageMap(entries, (id) => cardById.has(id))) {
      const pages = await loadPageMapWithin(REQUEST_TIMEOUT_MS);
      if (generation !== historyLoad) return;
      if (pages) {
        renameLocalHistory(pages, undefined, true);
        entries = resolveHistoryProblemIds(readDeviceHistory(), pages);
      } else {
        pageMapLookupFailed = true;
      }
    }
    entries = entries.filter(belongsToCurrentLogin);
    reports = entries
      .filter((row) => !isBrowserPractice(row?.report))
      .map(pickerEntry);
    showProgress(entries, "device", pageMapLookupFailed);
  } catch {
    if (generation !== historyLoad) return;
    showProgressError("Could not load progress saved on this device.");
  }
}

function canCompareAttempt(attempt, history = progressNormalized) {
  return (
    attempt.scored &&
    history.some(
      (entry) =>
        entry !== attempt &&
        !(attempt.id && entry.id && entry.id === attempt.id) &&
        entry.at !== null &&
        attempt.at !== null &&
        entry.at < attempt.at &&
        entry.scored &&
        entry.interviewMode === attempt.interviewMode,
    )
  );
}

async function attemptCategoryComparison(attempt, categoryMap) {
  const history = progressNormalized;
  if (!canCompareAttempt(attempt, history)) return null;
  const categories = await (categoryMap === undefined
    ? (historyCategories ?? loadCategoryMapWithin(REQUEST_TIMEOUT_MS))
    : categoryMap);
  historyCategories ??= categories;
  const withSavedMetrics = (entry) => ({
    ...entry,
    recordedCodingScore: entry.savedMetrics.codingScore ?? null,
    recordedCommunicationScore: entry.savedMetrics.communicationScore ?? null,
    recordedHintsUsed: entry.savedMetrics.hintsUsed ?? null,
  });
  return compareCategoryAttempt(
    history.map(withSavedMetrics),
    withSavedMetrics(attempt),
    categories,
  );
}

async function openAttemptCategoryComparison(report, attempt) {
  if (report.querySelector(".category-comparison")) return;
  const comparison = await attemptCategoryComparison(attempt);
  const markup = categoryComparisonMarkup(
    savedAttemptReport(attempt),
    comparison,
  );
  if (!markup || report.querySelector(".category-comparison")) return;
  const card = report.querySelector(".report-card");
  const anchor = card?.querySelector(".report-debrief");
  if (anchor) anchor.insertAdjacentHTML("beforebegin", markup);
  else card?.insertAdjacentHTML("beforeend", markup);
}

const deleteFailedMessage =
  "Could not delete saved reports. Your reports may not have been removed.";

async function deleteSavedReports() {
  if (lobbyActionsBlocked()) return;
  const confirmed = window.confirm(
    "Delete saved reports and progress? Recording files follow their separate retention policy. This cannot be undone.",
  );
  if (!confirmed) return;
  deletingReports = true;
  syncLobbyControls();
  nodes.reportDeleteStatus.textContent = "";
  try {
    const result = await clearReportHistory({
      account: accountHistory,
      login: progressLogin,
    });
    if (result === "cleared") {
      showReportDeleteStatus(
        "Saved reports and progress were deleted.",
        "good small",
      );
      reports = [];
      selectedPracticeFocus = null;
      showProgress([], null);
      settle();
      return;
    }
    if (result === "account-cleared-local-failed") {
      showReportDeleteStatus(
        "Account reports were deleted, but reports saved on this device could not be deleted.",
      );
      await renderLocalHistory();
      settle();
      return;
    }
    showReportDeleteStatus(deleteFailedMessage);
  } catch {
    if (!nodes.reportDeleteStatus.textContent)
      showReportDeleteStatus(deleteFailedMessage);
    nodes.reportDeleteStatus.focus();
  } finally {
    deletingReports = false;
    syncLobbyControls();
  }
}

/// Keyed on `attempt.id`, never on the row's position: the list is filtered, so
/// the third row shown is rarely the third report stored.
async function deleteSavedReport(attempt, when, button) {
  if (lobbyActionsBlocked()) return;
  const confirmed = window.confirm(
    `Delete the ${when} report for ${attempt.problemTitle}? Recording files follow their separate retention policy. This cannot be undone.`,
  );
  if (!confirmed) return;
  const position =
    nodes.attemptHistory.start -
    1 +
    [...nodes.attemptHistory.children].indexOf(button.closest("li"));
  deletingReports = true;
  syncLobbyControls();
  nodes.reportDeleteStatus.textContent = "";
  let message = "Could not delete the report. It may not have been removed.";
  let className = "critical small";
  try {
    // `accountHistory` is null when the session never answered, and the list
    // drawn then is this device's, so only `true` names an account list.
    const result = await deleteReport(attempt.id, {
      account: accountHistory === true,
      deviceOnly: attempt.deviceOnly,
    });
    if (result !== "failed") {
      if (result === "account-deleted-local-failed") {
        message =
          "The report was deleted from your account, but its copy on this device could not be deleted.";
      } else if (result === "missing") {
        message = "That report was not found, so nothing was deleted.";
      } else {
        message = "The report was deleted.";
        className = "good small";
      }
      await reloadAfterDelete(result === "account-deleted-local-failed");
    }
  } catch {
    // The failure message above stands.
  } finally {
    deletingReports = false;
    syncLobbyControls();
  }
  showReportDeleteStatus(message, className, false);
  focusAttemptRow(position, button);
}

/// Reloaded rather than spliced out of what is on screen, so the filters lose a
/// language or a length only the deleted report had.
///
/// A generation of its own, so this reload and any other in flight cannot both
/// land: a `GET /api/reports` sent before the `DELETE` answered would otherwise
/// repaint the report it removed. A back/forward restore still reading the
/// session is restarted instead of cut off halfway through `loadAccount`.
///
/// `local` draws this device's copy whatever the account holds, because that
/// is the one the status line says was left behind.
async function reloadAfterDelete(local) {
  renderProblemAttempts([]);
  if (!historyReady) {
    await refreshHistory();
    return;
  }
  const generation = ++historyLoad;
  if (accountHistory && !local) await renderServerHistory(generation);
  else await renderLocalHistory(generation);
  if (generation === historyLoad) settle();
}

/// Focus stays in the list, on the row that took the deleted one's place, so a
/// keyboard user deleting several is not thrown past the whole progress panel
/// after each. The status line is a live region and announces itself.
function focusAttemptRow(position, button) {
  if (button.isConnected) {
    button.focus();
    return;
  }
  const rows = nodes.attemptHistory.children;
  const pagePosition = position - (nodes.attemptHistory.start - 1);
  const row = rows[clamp(pagePosition, 0, rows.length - 1)];
  const target =
    row?.querySelector("[data-delete-report]") ?? row?.querySelector("button");
  if (target) target.focus();
  else nodes.reportDeleteStatus.focus();
}

function showReportDeleteStatus(
  message,
  className = "critical small",
  focus = true,
) {
  nodes.reportDeleteStatus.className = className;
  nodes.reportDeleteStatus.textContent = message;
  if (focus) nodes.reportDeleteStatus.focus();
}

function selectedDifficulties() {
  return new Set(
    levels.filter((input) => input.checked).map((input) => input.value),
  );
}

/// The checkboxes moved, so everything read off them moves too: which cards the
/// picker offers, and the length the level implies. One place, because three
/// copies of these two lines is three places to forget one.
function applyDifficulties() {
  const difficulties = selectedDifficulties();
  // The picker is a shortcut to one problem, not a second copy of the wall the
  // checkboxes just hid, so it shows what the checkboxes selected.
  applyProblemFilters(difficulties);
  setDuration(suggestedDuration(difficulties));
}

function topicEligibleCards() {
  return filterProblems(cards, { topic: nodes.problemTopic.value });
}

// Title search changes which cards are shown, not which selected problem
// is eligible under the user's difficulty and topic filters.
function selectedProblemMatchesFilters() {
  return (
    problem !== null &&
    filterProblems([problem], {
      difficulties: selectedDifficulties(),
      topic: nodes.problemTopic.value,
    }).length === 1
  );
}

function applyProblemFilters(difficulties = selectedDifficulties()) {
  const titlesUnavailable =
    selectedSearchMode() === "leetcode" && leetcodeSearchState !== "ready";
  // problem-grid.js owns hidden="until-found"; search must not overwrite it.
  // Hide the grid via CSS while LeetCode titles are unavailable.
  nodes.problemGrid.classList.toggle(
    "title-search-unavailable",
    titlesUnavailable,
  );
  if (titlesUnavailable) {
    nodes.problemFilterSummary.textContent =
      leetcodeSearchState === "failed"
        ? "LeetCode titles and numbers could not be loaded. Switch modes to retry."
        : "Loading LeetCode titles and numbers...";
    return;
  }
  const visible = new Set(
    filterProblems(cards, {
      difficulties,
      topic: nodes.problemTopic.value,
      query: nodes.problemSearch.value ?? "",
      searchBy: selectedSearchMode(),
    }).filter(
      (card) => !nodes.problemOnlyList.checked || practiceList.has(card.id),
    ),
  );
  for (const card of cards) setCardHidden(card, !visible.has(card));
  const topic = nodes.problemTopic.value;
  const query = (nodes.problemSearch.value ?? "").trim();
  const description = [
    ...(nodes.problemOnlyList.checked ? ["in your list"] : []),
    ...(topic ? [`tagged ${topic}`] : []),
    ...(query
      ? [
          `matching ${selectedSearchMode() === "leetcode" ? "LeetCode number or title" : "scenario title"} "${query}"`,
        ]
      : []),
  ];
  const activeDifficulties = levels
    .map((input) => input.value)
    .filter((value) => difficulties.has(value));
  const difficultyLabel =
    activeDifficulties.length > 0 && activeDifficulties.length < levels.length
      ? `${activeDifficulties.join(" or ")} `
      : "";

  if (nodes.problemOnlyList.checked && !visible.size) {
    nodes.problemFilterSummary.textContent = practiceList.size
      ? `No saved ${difficultyLabel}problems match the current filters.`
      : "Your list is empty. Uncheck Only my list to add problems.";
    return;
  }

  nodes.problemFilterSummary.textContent = description.length
    ? `${visible.size} ${difficultyLabel}problem${visible.size === 1 ? "" : "s"} ${description.join(" and ")} shown.`
    : "";
}

function setCardHidden(card, hidden) {
  if (
    hidden &&
    nodes.problemOnlyList.checked &&
    card.entry.contains(document.activeElement)
  )
    nodes.problemOnlyList.focus();
  card.button.hidden = hidden;
  card.entry.hidden = hidden;
}

function revealChosenCard(card) {
  if (!nodes.problemOnlyList.checked) setCardHidden(card, false);
}

// Reapply only the pre-existing exception when title search, saved-only
// browsing or the saved list changes. Difficulty and topic changes still use
// their original selection policy.
function applyTitleSearchFilters() {
  applyProblemFilters();
  if (
    !nodes.problemSearch.value.trim() &&
    !nodes.problemGrid.classList.contains("title-search-unavailable") &&
    problem &&
    searchVisibilityException === problem
  )
    revealChosenCard(problem);
}

function filterSelectionChanged() {
  applyProblemFilters();
  if (manualProblem && selectedProblemMatchesFilters()) return;
  manualProblem = false;
  keptDraw = null;
  roll = Math.random();
  avoidedProblem = undefined;
  if (historyReady) recommend();
  else {
    setProblem(null);
    nodes.recommendation.textContent = "";
  }
}

/// `note` is the sentence explaining a level the reports chose, empty when the
/// candidate chose it themselves and so already knows.
function recommend(note = "", mode = "recommend") {
  // A candidate who picked a card has answered the question this line asks, so
  // it stays answered. Naming a different problem here contradicted the card
  // they had just selected. A kept draw stands the same way until `settle`
  // drops it.
  if (manualProblem || keptDraw !== null) return;
  const choice = pickProblem(
    topicEligibleCards(),
    selectedDifficulties(),
    reports,
    () => roll,
    undefined,
    avoidedProblem,
    cards,
    mode,
  );
  // Nothing to offer is still an answer, and it has to go through `setProblem`
  // like every other one. Returning here left whatever was picked for the
  // levels this call just replaced sitting selected behind a live button, on a
  // card `applyDifficulties` had already hidden.
  if (!choice) {
    setProblem(null);
    nodes.recommendation.textContent = "";
    return;
  }
  setProblem(choice.picked);
  // A random draw names the level rather than a review interval or streak.
  if (mode === "random") {
    nodes.recommendation.textContent = `${note}Selected problem: ${title(choice.picked)} (${choice.picked.difficulty}).`;
    return;
  }
  if (choice.review) {
    searchVisibilityException = choice.picked;
    // Due reviews may bypass difficulty and topic filters, but title
    // search and saved-only browsing control which cards appear in the picker.
    if (!nodes.problemSearch.value.trim()) revealChosenCard(choice.picked);
    const level = selectedDifficulties().has(choice.picked.difficulty)
      ? ""
      : ` (${choice.picked.difficulty})`;
    const days = choice.review.intervalDays;
    nodes.recommendation.textContent = `${note}Selected problem: ${title(choice.picked)}. Review due after ${days} day${days === 1 ? "" : "s"}${level}.`;
    return;
  }
  nodes.recommendation.textContent = choice.repeat
    ? `${note}Selected problem: ${title(choice.picked)}. ${nodes.problemTopic.value ? "You have passed every problem matching this topic and level." : "You have passed every problem at this level."}`
    : `${note}Selected problem: ${title(choice.picked)}.`;
}

/// An explicit report choice overrides the automatic carry-forward focus for
/// this lobby session. The phase label follows the surface the next interview
/// will use, while the stored focus keeps its canonical phase.
function renderPracticeFocus() {
  const focus = selectedPracticeFocus ?? practiceFocus(reports);
  const prefix = selectedPracticeFocus
    ? `Selected practice focus · ${phaseName(focus.phase, mode === "whiteboard")}`
    : `Carry forward${focus?.occurrences === 1 ? "" : ` (${focus?.occurrences} reports)`}`;
  nodes.practiceFocus.textContent = focus
    ? `${prefix}: ${focus.weakness}. Drill: ${focus.drill}. Success: ${focus.successCriterion}.`
    : "";
  document.querySelector("#carry-forward").hidden = focus === null;
  nodes.practiceFocus.hidden = focus === null;
  nodes.practiceFocusShare.hidden = focus === null;
  // Consent applies to the focus currently shown. A different explicit or
  // automatic focus must not inherit an earlier choice to share.
  if (focus?.weakness !== sharedFocus)
    nodes.practiceFocusShareInput.checked = false;
  sharedFocus = focus?.weakness ?? null;
  syncFocusSharing();
  renderSiblingSuggestion();
}

/// Check the level the candidate's own results point at and return the sentence
/// saying why. Empty when the reports have no opinion yet, which leaves the
/// markup's default standing.
function applySuggestedLevel() {
  const suggestion = suggestDifficulty(cards, reports);
  if (!suggestion) {
    for (const input of levels) input.checked = input.defaultChecked;
    applyDifficulties();
    return "";
  }
  for (const input of levels)
    input.checked = input.value === suggestion.difficulty;
  applyDifficulties();
  // Named after the level just finished, not the one being suggested: those
  // differ whenever the streak actually moves the candidate.
  return suggestion.reason === "passed"
    ? `You passed your last two ${suggestion.from} problems. `
    : `Your last two ${suggestion.from} problems did not land. `;
}

/// Clearing a filtered-out card must not leave Start pointing at it, and
/// picking another card must not bypass an account request already in flight.
/// Callers own the explanation beside the picker; this only knows which card.
function setProblem(card, language = null) {
  // Two buttons, not a sweep of all 150. `problem` still holds the outgoing
  // card here, which is what makes that possible.
  mark(problem?.button, false);
  mark(card?.button, true);
  problem = card;
  searchVisibilityException = null;
  retryLanguage = language;
  syncLobbyControls();
  renderSequelSuggestion();
  renderSiblingSuggestion();
}

/// Beside the selection rather than in it: the offer selects nothing until it
/// is pressed, and it goes once its problem is what is selected.
function renderSuggestion(root, text, pick, suggestion, sentence) {
  const shown = suggestion !== null && problem !== suggestion.to;
  root.hidden = !shown;
  text.textContent = shown
    ? `${sentence(suggestion)}: ${title(suggestion.to)} (${suggestion.to.difficulty}).`
    : "";
  // Both offers can show at once, and both buttons read "Practice it".
  if (shown)
    pick.setAttribute("aria-label", `Practice it: ${title(suggestion.to)}`);
  else pick.removeAttribute("aria-label");
}

function renderSequelSuggestion() {
  renderSuggestion(
    nodes.sequelSuggestion,
    nodes.sequelSuggestionText,
    nodes.sequelSuggestionPick,
    sequelSuggestion(cards, reports),
    ({ from }) => `You passed ${title(from)}. Next in this series`,
  );
}

/// The same, for the practice focus chosen from a report: it follows that
/// choice, so it goes when the focus is replaced or the history is cleared.
function renderSiblingSuggestion() {
  renderSuggestion(
    nodes.siblingSuggestion,
    nodes.siblingSuggestionText,
    nodes.siblingSuggestionPick,
    siblingSuggestion(cards, reports, selectedPracticeFocus),
    () => "Try your practice focus on a new problem",
  );
}

/// Says whether a button is the chosen one, in both the ways that answer has to
/// be given. Without `aria-pressed` the choice is a border colour, which a
/// screen reader does not read out, and the two had already drifted once: the
/// class was set in three places and the attribute in two.
///
/// A button rather than a card, because the duration row is the same question
/// about buttons that carry no card, and wrapping each of those in a throwaway
/// `{ button }` to get in here was the object existing for the parameter.
function mark(button, on) {
  if (!button) return;
  button.classList.toggle("selected", on);
  button.setAttribute("aria-pressed", String(on));
}

/// The operator's default length for Medium and Hard, and no more than thirty
/// for Easy. Snapped to a button the row offers, so a default of 20 or 75 still
/// leaves one selected; the ceiling is applied afterwards by `setDuration`.
function suggestedDuration(difficulties) {
  const hard = difficulties.has("Medium") || difficulties.has("Hard");
  const wanted = hard ? defaultDuration : Math.min(30, defaultDuration);
  const offered = durations.map((button) => Number(button.dataset.duration));
  return offered.reduce((best, value) =>
    Math.abs(value - wanted) < Math.abs(best - wanted) ? value : best,
  );
}

function setInterviewLoop(value) {
  interviewLoop = codingLoop(value);
  select(
    "[data-loop]",
    document.querySelector(`[data-loop="${interviewLoop}"]`),
  );
  nodes.groundingUnused.hidden = interviewLoop !== "coding_only";
  if (interviewLoop === "coding_only" && snippetsRefused)
    nodes.groundingError.textContent = "";
}

function setInterviewMode(value) {
  mode = interviewMode(value);
  select("[data-mode]", document.querySelector(`[data-mode="${mode}"]`));
  nodes.editorOptions.disabled = mode === "whiteboard";
  nodes.exampleDrawing.disabled = mode === "whiteboard";
  const note = document.querySelector("#mode-note");
  note.textContent =
    mode === "whiteboard"
      ? "Whiteboard: no editor and no test runner. You explain by drawing, and Jim sees the board as you go."
      : "";
  note.hidden = mode !== "whiteboard";
  applyCostNote();
}

/// Names who pays and what reaches Gemini Live in the chosen mode. A whiteboard
/// interview sends no camera, but every board it publishes stays in the
/// billed context as a realtime image, so it is not voice alone. A coding
/// interview with example drawing sends a board only when `read_board` asks for
/// it, which is why the drawing is named as conditional there. The media are
/// listed against the text of the interview rather than as everything sent:
/// the code, and any resume or job description snippets the candidate chose,
/// reach the model too, and which of them do depends on mode, loop and consent.
/// It names the project of each key used rather than one project, because
/// Live and report requests fail over keys independently and a key list can
/// span projects. Enabled candidate video is "any camera video" because a
/// skipped camera or a hand-off to the presenter sends none.
function applyCostNote() {
  if (browserPractice.checked) {
    nodes.costNote.hidden = false;
    nodes.costNote.textContent =
      "Text practice uses the browser model. No microphone, camera or LiveKit room.";
    return;
  }
  const voice = candidateVideo
    ? "your voice and any camera video"
    : "your voice";
  const media =
    mode === "whiteboard"
      ? "your voice and board images"
      : nodes.exampleDrawing.checked
        ? `${voice}, and your drawing whenever Jim reads it,`
        : voice;
  nodes.costNote.hidden = candidateVideo === null;
  nodes.costNote.textContent =
    candidateVideo === null
      ? ""
      : `Sends ${media} to Gemini Live with the interview text. Each turn is billed on the whole context it runs in, to the Google AI project of each key used.`;
}

function rememberSettings() {
  syncLobbyControls();
  writeStored(
    SETTINGS_KEY,
    JSON.stringify({
      durationMin: chosenDuration,
      interviewLoop,
      interviewMode: mode,
      exampleDrawing: nodes.exampleDrawing.checked,
      candidateLed: nodes.candidateLed.checked,
      browserPractice: browserPractice.checked,
    }),
  );
}

function restoreSettings() {
  setInterviewLoop(interviewLoop);
  setInterviewMode(mode);
  let settings;
  try {
    settings = JSON.parse(readStored(SETTINGS_KEY));
  } catch {
    return;
  }
  if (!settings || typeof settings !== "object") return;
  nodes.exampleDrawing.checked = settings.exampleDrawing === true;
  nodes.candidateLed.checked = settings.candidateLed === true;
  browserPractice.checked = settings.browserPractice === true;
  if (
    durations.some(
      (button) => Number(button.dataset.duration) === settings.durationMin,
    )
  ) {
    setDuration(settings.durationMin, true);
  }
  if (["coding_only", "coding_behavioral"].includes(settings.interviewLoop)) {
    setInterviewLoop(settings.interviewLoop);
  }
  if (["coding", "whiteboard"].includes(settings.interviewMode)) {
    setInterviewMode(settings.interviewMode);
  }
  rememberSettings();
}

/// A suggestion unless `chosen` says the candidate picked it out loud, and once
/// they have, nothing suggests over it again. The latch never releases: someone
/// who asks for sixty minutes keeps it even if their history later moves them
/// down to Easy.
///
/// The ceiling is applied here rather than at each caller, so a length can no
/// more get past it by being suggested than by being clicked.
function setDuration(minutes, chosen = false) {
  if (manualDuration && !chosen) return;
  manualDuration ||= chosen;
  if (chosen) chosenDuration = minutes;
  duration = underCeiling(minutes);
  select(
    "[data-duration]",
    document.querySelector(`[data-duration="${duration}"]`),
  );
  if (chosen) rememberSettings();
}

/// Snapped to a length the row actually offers, not to the cap itself: a cap
/// of forty would otherwise leave `duration` at forty with no button to show
/// for it, and the candidate reading a row where nothing is selected. When no
/// offered length fits, use the ceiling and explain it in the duration note.
function underCeiling(minutes) {
  if (minutes <= durationCeiling) return minutes;
  const offered = durations
    .map((button) => Number(button.dataset.duration))
    .filter((value) => value <= durationCeiling);
  return offered.length ? Math.max(...offered) : durationCeiling;
}

/// What the server said it can record, turned into a row that says so. The
/// button is disabled rather than removed: a length that quietly stops being
/// on offer is the same silence as one that quietly gets shortened, and this
/// one has a reason worth reading.
function applyDurationCeiling(minutes) {
  if (!Number.isFinite(minutes)) return;
  durationCeiling = minutes;
  const over = durations.filter(
    (button) => Number(button.dataset.duration) > minutes,
  );
  // Keep the row usable when no offered length fits, but show and request
  // the effective limit instead of promising a length the server will shorten.
  const capped = over.length < durations.length ? over : [];
  for (const button of durations) button.disabled = capped.includes(button);
  nodes.durationNote.textContent = capped.length
    ? `Interviews here are recorded for at most ${minutes} minutes, so longer ones are not offered.`
    : over.length
      ? `Interviews here are limited to ${minutes} minutes; all duration choices use this limit.`
      : "";
  nodes.durationNote.hidden = !over.length;
  // The cap outranks a length the candidate chose out loud, which nothing else
  // here does: it is not a second opinion about what suits them, it is what
  // this server can record.
  if (duration > durationCeiling || manualDuration) {
    duration = underCeiling(manualDuration ? chosenDuration : duration);
    select(
      "[data-duration]",
      document.querySelector(`[data-duration="${duration}"]`),
    );
  }
}

function title(card) {
  return card.button.querySelector(".problem-title").textContent;
}

function showProgressError(message) {
  takeInitialHistory()?.interaction.abort();
  progressLoaded = false;
  setShown(nodes.pastAttemptsLink, false);
  setShown(nodes.deviceReportNote, false);
  if (paginationSourcePending) {
    unselectedAttempts.clear();
    // A failed replacement must not retain the previous account's page.
    attemptPagination.reset();
  }
  renderProblemAttempts([]);
  // Emptied, not just unpainted. These outlive the panel: recommendations and
  // every filter change read them again afterwards, so a lobby that failed to
  // load one account's history went on answering from whichever account's
  // history it had last managed to load.
  reports = [];
  selectedPracticeFocus = null;
  progressNormalized = [];
  historyPageMapLookupFailed = false;
  nodes.progressProblem.length = 1;
  nodes.progressProblem.value = "all";
  nodes.progressMode.length = 1;
  nodes.progressMode.value = "all";
  shownAttempts = [];
  renderPracticeFocus();
  renderSequelSuggestion();
  hideRecentPerformance();
  nodes.historyHeader.hidden = false;
  nodes.deleteReports.hidden = false;
  nodes.history.hidden = false;
  nodes.progressSummary.textContent = message;
  nodes.progressTrends.replaceChildren();
  nodes.progressWeaknesses.replaceChildren();
  nodes.progressTopics.replaceChildren();
  nodes.attemptPageAnnouncement.textContent = "";
  renderAttemptHistory([]);
}

function renderProblemAttempts(attempts) {
  const summaries = problemAttemptSummaries(attempts);
  for (const card of cards) {
    const summary = summaries.get(card.id);
    card.attemptSummary.textContent = summary
      ? `Previously attempted · ${summary.count} attempt${summary.count === 1 ? "" : "s"} · Last attempted ${new Date(summary.lastAttemptAt).toLocaleDateString()}`
      : "";
    card.attemptSummary.hidden = !summary;
  }
}

function linkedHistoryStatus(destination, deviceEntries) {
  if (!destination?.attemptId)
    return { deviceOnly: false, staleLinkedCopy: false };
  const { attemptId, expectedRevision } = destination;
  const linkedCopy = progressNormalized.find(
    (attempt) => attempt.id === attemptId,
  );
  if (linkedCopy && linkedCopy.reportRevision >= expectedRevision)
    return { deviceOnly: false, staleLinkedCopy: false };
  // Only the matching row is normalized: the device history can hold five
  // hundred full reports, and this runs on every hashchange.
  const deviceRow =
    accountHistory === true
      ? (deviceEntries ?? readDeviceHistory()).find(
          (row) =>
            belongsToCurrentLogin(row) && progressEntryId(row) === attemptId,
        )
      : undefined;
  const deviceCopy =
    deviceRow === undefined ? null : normalizeProgressEntry(deviceRow);
  return {
    // A row without a time is one `normalizeProgressEntries` would drop.
    deviceOnly:
      deviceCopy !== null &&
      deviceCopy.at !== null &&
      deviceCopy.reportRevision >= expectedRevision,
    staleLinkedCopy: Boolean(linkedCopy),
  };
}

function showProgress(entries, source, pageMapLookupFailed = false) {
  renderPracticeFocus();
  renderSequelSuggestion();
  renderRecentPerformance();
  // Normalized once here, not per render: the filters below only select from
  // these rows, so a dropdown change has nothing to re-sanitize.
  progressNormalized = normalizeProgressEntries(entries);
  const listShown = progressLoaded;
  progressLoaded = true;
  historyPageMapLookupFailed = pageMapLookupFailed;
  setShown(nodes.pastAttemptsLink, progressNormalized.length > 0);
  renderProblemAttempts(progressNormalized);
  // A different store or login replaces the list. Even when the new rows use
  // the same ids, selection and page position belong to the previous source.
  const sourceChanged = source !== progressSource || paginationSourcePending;
  if (sourceChanged) {
    unselectedAttempts.clear();
    attemptPagination.reset();
  }
  progressSource = source;
  const hash = window.location.hash;
  const destination = parseHistoryDestination(hash);
  const deviceEntries = entries.length === 0 ? readDeviceHistory() : undefined;
  const { deviceOnly, staleLinkedCopy } = linkedHistoryStatus(
    destination,
    deviceEntries,
  );
  const erasable =
    entries.length > 0 || deviceEntries?.some(belongsToCurrentLogin);
  nodes.historyHeader.hidden =
    !erasable && nodes.recordingHistory?.hidden !== false;
  nodes.deleteReports.hidden = !erasable;
  nodes.history.hidden = false;
  const options = progressOptions(progressNormalized);
  syncFilter(nodes.progressProblem, options.problemId, "All problems");
  syncFilter(
    nodes.progressDifficulty,
    options.difficulty.map((value) => ({ value, label: value })),
  );
  syncFilter(
    nodes.progressLanguage,
    options.language.map((value) => ({
      value,
      label: languageLabel(value),
    })),
  );
  syncFilter(
    nodes.progressDuration,
    options.durationMin.map((value) => ({
      value,
      label: `${value} min`,
    })),
  );
  syncFilter(
    nodes.progressMode,
    options.interviewMode.map((value) => ({
      value,
      label: surfaceLabel(value),
    })),
    "All workspaces",
  );
  const initial = takeInitialHistory();
  const focused = document.activeElement;
  const canMoveFocus =
    initial &&
    !initial.restored &&
    !initial.interaction.signal.aborted &&
    (focused === document.body || focused === null);
  const initialDestination = initial?.hash === hash ? destination : null;
  // A list another source replaces in this document, such as the device list
  // a sign-out with no answer draws, starts on page 1 too, so a link still in
  // the fragment picks its attempt's page as the first load does. A retry
  // after a failed load replaces no list. Only the first load moves focus.
  // The Past attempts link names no attempt, so when Back cannot reopen the
  // saved page of the same view, its anchor row picks the page instead.
  const linkedId = initial
    ? (initialDestination?.attemptId ??
      (initial.restored &&
      initialDestination?.heading &&
      matchesSavedAttemptView(initial.saved, hash)
        ? initial.saved.anchor?.id
        : undefined))
    : listShown && sourceChanged
      ? destination?.attemptId
      : undefined;
  const pageRestored =
    initialDestination &&
    matchesSavedAttemptView(initial.saved, hash) &&
    attemptPagination.restore(initial.saved, progressNormalized);
  const targetId = pageRestored ? null : linkedId;
  const target = renderProgress(
    deviceOnly || staleLinkedCopy ? null : targetId,
  );
  setShown(nodes.deviceReportNote, deviceOnly);
  if (
    canMoveFocus &&
    ((deviceOnly && targetId) ||
      (!nodes.history.hidden && (targetId || initialDestination?.heading)))
  ) {
    const focus = deviceOnly
      ? nodes.deviceReportNote
      : (target ?? nodes.attemptHistoryTitle);
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: "center" });
  }
  // Run by `refreshHistory` once the account has loaded, if the visitor has
  // not moved in the meantime. The list's bottom edge does not depend on which
  // page is shown, so a reader who left past the list comes back there even
  // when the page is refused; the saved page itself only while it is still
  // the one on screen.
  const saved = initial?.saved;
  if (
    pageRestored ||
    (initial?.restored && Number.isFinite(saved?.anchor?.end))
  )
    initial.restoreScroll = () => {
      const { page, limit } = attemptPagination.position();
      if (
        !pageRestored ||
        (matchesSavedAttemptView(saved, window.location.hash) &&
          saved.page === page &&
          saved.limit === limit &&
          Number.isFinite(saved.y))
      )
        window.scrollTo({ top: savedViewTop(saved), behavior: "instant" });
    };
  // Back that cannot reopen the saved page still opens the linked attempt's,
  // and the browser's restored offset no longer points at its row. A visitor
  // who left with the list below the window was not reading it.
  else if (initial?.restored && saved?.anchor !== null)
    initial.restoreScroll = () => {
      if (target && nodes.attemptHistory.contains(target))
        target.scrollIntoView({ block: "center", behavior: "instant" });
    };
}

function focusProblemPicker() {
  nodes.problemPicker
    .querySelector(nodes.problemPicker.open ? "input[type=search]" : "summary")
    .focus();
}

/// Two frames let a picker that just closed collapse before the note is measured.
function scrollToSelection() {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      nodes.recommendation.scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "center",
      });
    }),
  );
}

function weakTopicFocused() {
  return Boolean(
    document.activeElement &&
    nodes.recentWeakTopics.contains(document.activeElement),
  );
}

function hideRecentPerformance() {
  if (weakTopicFocused()) focusProblemPicker();
  nodes.recentPerformance.hidden = true;
  nodes.recentPerformanceSummary.textContent = "";
  nodes.recentWeakTopics.textContent = "";
}

/// Selecting the topic through the picker's own control keeps its listeners in
/// charge; an already selected topic is left alone so the grid is not redrawn.
function weakTopicButton(topic) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = topic;
  button.dataset.topic = topic;
  button.setAttribute("aria-label", `Filter problems by ${topic}`);
  button.addEventListener("click", () => {
    setProblemPickerOpener(button);
    nodes.problemPicker.open = true;
    if (nodes.problemTopic.value !== topic) {
      nodes.problemTopic.value = topic;
      nodes.problemTopic.dispatchEvent(new Event("change", { bubbles: true }));
    }
    nodes.problemTopic.focus({
      preventScroll: typeof window.HTMLDialogElement === "function",
    });
  });
  return button;
}

const weakTopicDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});

function renderRecentPerformance() {
  const snapshot = recentPerformance(reports);
  if (!snapshot) {
    hideRecentPerformance();
    return;
  }
  const result = `${snapshot.passes} passed, ${snapshot.misses} missed`;
  const streak =
    snapshot.streak > 1
      ? ` Current ${snapshot.latestDecision === "HIRE" ? "pass" : "miss"} streak: ${snapshot.streak}.`
      : "";
  const legacy = snapshot.legacyAttempts
    ? ` ${snapshot.legacyAttempts} of these interviews predate${snapshot.legacyAttempts === 1 ? "s" : ""} versioned scoring.`
    : "";
  const summary = `Last ${snapshot.attempts} assessed interview${snapshot.attempts === 1 ? "" : "s"}: ${result} (${snapshot.passRate}%).${streak}${legacy}`;
  // A live region: rewriting the same text when the topic lookup lands would
  // announce the summary again while the candidate is using the picker.
  if (nodes.recentPerformanceSummary.textContent !== summary)
    nodes.recentPerformanceSummary.textContent = summary;
  const focusedTopic = weakTopicFocused()
    ? document.activeElement.dataset.topic
    : undefined;
  let restoredFocus;
  nodes.recentWeakTopics.replaceChildren();
  if (!snapshot.weakTopicDetails.length) {
    nodes.recentWeakTopics.textContent =
      "No recurring weak topic in these interviews.";
  } else {
    nodes.recentWeakTopics.append("Topics to revisit: ");
    for (const {
      topic,
      misses,
      passes,
      lastAt,
    } of snapshot.weakTopicDetails.slice(0, 5)) {
      const item = document.createElement("span");
      item.className = "weak-topic";
      if (loadedTopics?.has(topic)) {
        const button = weakTopicButton(topic);
        if (focusedTopic === topic) restoredFocus = button;
        item.append(button);
      } else {
        item.append(topic);
      }
      const total = misses + passes;
      item.append(
        ` — missed ${misses} of ${total}; latest ${weakTopicDate.format(lastAt)}.`,
      );
      if (total < 3) {
        item.append(" Reminder from few interviews, not a skill measurement.");
      }
      nodes.recentWeakTopics.append(item);
    }
    if (!loadedTopics) {
      const note = document.createElement("span");
      note.className = "weak-topic-note";
      note.textContent = topicLoadFailed
        ? "Topic filters could not be loaded; close and reopen the specific-problem picker to retry."
        : "Topic filters load when the specific-problem picker opens.";
      nodes.recentWeakTopics.append(note);
    }
  }
  nodes.recentPerformance.hidden = false;
  if (focusedTopic !== undefined) {
    if (restoredFocus) restoredFocus.focus();
    else focusProblemPicker();
  }
}

/// `attempts` is what `progressModelFrom` already filtered, oldest first.
///
/// Taken rather than re-derived: normalizing again here is what let the trends
/// panel and this list disagree about which stored rows count as an attempt,
/// and it cost one more sanitizing pass over every stored report.
function renderAttemptHistory(
  attempts,
  preserveDownloadNote = false,
  targetId,
) {
  const pageAttempts = attemptPagination.items(attempts, targetId);
  nodes.attemptHistory.replaceChildren();
  visibleReportDownloadButtons.clear();
  shownAttempts = attempts;
  let target;
  for (const attempt of pageAttempts) {
    const saved = savedAttemptReport(attempt);
    const item = document.createElement("li");
    if (attempt.id) item.dataset.attemptId = attempt.id;
    const when = new Date(attempt.at).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const verdict = saved.unscored
      ? "UNSCORED"
      : saved.incomplete
        ? "INCOMPLETE"
        : verdictLabel(saved.decision);
    const scores = [];
    if (!saved.incomplete) {
      if (saved.codingScore !== undefined) {
        const work = workLabel(modeIsWhiteboard(attempt.interviewMode));
        scores.push(`${work} ${scoreText(saved.codingScore, "/100")}`);
      }
      if (saved.communicationScore !== undefined) {
        const communication = scoreText(saved.communicationScore, "/100");
        scores.push(
          `${COMMUNICATION_SCORE_LABEL} ${communication.toLowerCase()}`,
        );
      }
    }
    const select = document.createElement("input");
    select.type = "checkbox";
    select.dataset.attemptSelect = "";
    const key = selectionKey(attempt);
    select.checked = !unselectedAttempts.has(key);
    select.addEventListener("change", () => {
      if (select.checked) unselectedAttempts.delete(key);
      else unselectedAttempts.add(key);
      syncAttemptSelection();
    });
    const label = document.createElement("label");
    label.append(
      select,
      `${when} · ${attempt.problemTitle} · ${attempt.difficulty ?? "Difficulty not recorded"} · ${attempt.language ? languageLabel(attempt.language) : "Language not recorded"} · ${verdict}`,
    );
    for (const score of scores) {
      const metric = document.createElement("span");
      metric.className = "attempt-score";
      metric.textContent = `·\u00a0${score}`;
      label.append(" ", metric);
    }
    const line = document.createElement("p");
    line.append(label);
    const card = cardById.get(attempt.problemId);
    if (!card) {
      const availability = document.createElement("span");
      availability.className = "attempt-unavailable";
      availability.textContent =
        historyPageMapLookupFailed && attempt.pageMapPending
          ? "Could not check problem availability. Reload the lobby to try again."
          : "Problem no longer available";
      line.append(" · ", availability);
    }
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open report";
    if (targetId && attempt.id === targetId) target = open;
    const download = document.createElement("button");
    download.type = "button";
    download.textContent = "Download report (.md)";
    download.disabled = pendingRowReportDownloads.has(key);
    visibleReportDownloadButtons.set(key, download);
    download.setAttribute(
      "aria-label",
      `Download report (.md) for ${attempt.problemTitle}, ${when}`,
    );
    download.addEventListener(
      "click",
      () => void exportSavedReport(attempt, download),
    );
    const retry = card ? document.createElement("button") : null;
    if (retry) {
      retry.type = "button";
      retry.textContent = "Try again";
      retry.dataset.retryAttempt = "";
      retry.disabled = logoutPending || logoutUnconfirmed;
    }
    const report = document.createElement("div");
    report.innerHTML = reportMarkup({
      report: saved,
      problemTitle: attempt.problemTitle,
      language: attempt.language,
      code: attempt.code ?? FINAL_CODE_NOT_SAVED,
      unclearLines: attempt.unclearLines,
    });
    mountFinalCodeCopy(report, attempt.code);
    report.querySelector(".report-actions")?.remove();
    for (const button of report.querySelectorAll("[data-practice-focus]")) {
      button.addEventListener("click", () => {
        if (starting) return;
        const item =
          attempt.report.improvementPlan?.[
            Number(button.dataset.practiceFocus)
          ];
        const focus = practiceFocusFrom(item, attempt.problemId);
        if (!focus) return;
        selectedPracticeFocus = focus;
        nodes.practiceFocusShareInput.checked = false;
        renderPracticeFocus();
        // Only the latest selected item should announce success.
        for (const status of nodes.attemptHistory.querySelectorAll(
          "[data-practice-focus-status]",
        )) {
          status.textContent = "";
        }
        const status = button.parentElement?.querySelector(
          "[data-practice-focus-status]",
        );
        if (status) status.textContent = "Set as your practice focus.";
      });
    }
    report.dataset.attemptReport = "";
    report.hidden = true;
    open.addEventListener("click", () => {
      if (!report.hidden) {
        report.hidden = true;
        open.textContent = "Open report";
        return;
      }
      report.hidden = false;
      open.textContent = "Collapse report";
      void openAttemptCategoryComparison(report, attempt);
      void loadOriginalProblem(report, attempt.problemId);
    });
    retry?.addEventListener("click", () => {
      if (starting || logoutPending || logoutUnconfirmed) return;
      selection.value = "practice";
      syncSelectionMode();
      manualProblem = true;
      // A retry bypasses difficulty and topic, but not title search or
      // saved-only browsing.
      if (!nodes.problemSearch.value.trim()) revealChosenCard(card);
      setProblem(card, attempt.language);
      searchVisibilityException = card;
      const savedDuration = attempt.durationMin;
      const offered = durations.map((button) =>
        Number(button.dataset.duration),
      );
      const minutes =
        savedDuration === null
          ? suggestedDuration(new Set([card.difficulty]))
          : (offered
              .filter((value) => value <= savedDuration)
              .sort((a, b) => b - a)[0] ?? Math.min(...offered));
      setDuration(minutes, savedDuration !== null);
      setInterviewLoop(attempt.interviewLoop);
      setInterviewMode(attempt.interviewMode);
      renderPracticeFocus();
      rememberSettings();
      const adjustment =
        savedDuration !== null && duration !== savedDuration
          ? ` Previous duration: ${savedDuration} minutes; adjusted to ${duration} minutes for the available lengths and current limit.`
          : "";
      // Focus reads the note, so the live region stays quiet until focus leaves,
      // or a screen reader would say it twice.
      nodes.recommendation.setAttribute("aria-live", "off");
      nodes.recommendation.addEventListener(
        "blur",
        () => nodes.recommendation.setAttribute("aria-live", "polite"),
        { once: true },
      );
      nodes.recommendation.textContent = `Selected problem: ${title(card)}.${adjustment}`;
      // The note rather than the picker's summary, which a repeated Enter would
      // open over the problem it just selected.
      nodes.recommendation.focus({ preventScroll: true });
      scrollToSelection();
    });
    item.append(line, open, download);
    if (retry) item.append(retry);
    // A row with no id has nothing both stores and the account agree on, and
    // deleting by anything weaker could take a different report than this one.
    if (attempt.id) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.deleteReport = "";
      remove.textContent = "Delete";
      remove.setAttribute(
        "aria-label",
        `Delete the ${when} report for ${attempt.problemTitle}`,
      );
      remove.disabled = lobbyActionsBlocked();
      remove.addEventListener("click", () =>
        deleteSavedReport(attempt, when, remove),
      );
      item.append(remove);
    }
    item.append(report);
    nodes.attemptHistory.append(item);
  }
  syncAttemptSelection(preserveDownloadNote);
  return target;
}

/// The id where there is one, which a reload keeps. A row with none has nothing
/// stable to name it, so it stands for itself and comes back ticked on reload.
function selectionKey(attempt) {
  return attempt.id || attempt;
}

function selectedAttempts() {
  return shownAttempts.filter(
    (attempt) => !unselectedAttempts.has(selectionKey(attempt)),
  );
}

function allAttemptsSelected() {
  return selectedAttempts().length === shownAttempts.length;
}

// Focus inside a region moves out before the region is hidden or disabled.
function moveFocusOut(to, ...from) {
  if (
    from.some(
      (node) =>
        node === document.activeElement ||
        node.contains?.(document.activeElement),
    )
  )
    to.focus();
}

/// Sets `property` ("hidden" or "inert") on `node`, moving focus inside it to
/// `fallback` first, so focus is never left on something the visitor can no
/// longer reach.
function setOff(node, property, off, fallback = nodes.sessionHeading) {
  if (!node) return;
  if (off) moveFocusOut(fallback, node);
  node[property] = off;
}

function setShown(node, shown, fallback = nodes.practiceTitle) {
  setOff(node, "hidden", !shown, fallback);
}

function syncAttemptSelection(preserveDownloadNote = false) {
  if (!preserveDownloadNote) nodes.attemptDownloadNote.textContent = "";
  setShown(
    nodes.attemptSelection,
    shownAttempts.length > 0,
    nodes.attemptHistoryTitle,
  );
  // With nothing listed, a count here would be the lobby speaking before any
  // history arrived; the labels are written when there is something to count.
  if (nodes.attemptSelection.hidden) return;
  const selected = selectedAttempts().length;
  const scope = attemptPagination.hasMultiplePages() ? " pages" : "";
  nodes.attemptSelectAll.textContent = `${allAttemptsSelected() ? "Deselect" : "Select"} all${scope}`;
  nodes.attemptDownloadSelected.textContent = `Download selected (${selected}${scope && ", all pages"})`;
  nodes.attemptDownloadSelected.disabled =
    downloadingSelectedAttempts || paginationSourcePending || selected === 0;
  nodes.attemptSelectAll.disabled = paginationSourcePending;
  for (const box of nodes.attemptHistory.querySelectorAll(
    "[data-attempt-select]",
  ))
    box.disabled = paginationSourcePending;
}

const pendingReportDownloads = new Set();
const pendingRowReportDownloads = new Set();
const visibleReportDownloadButtons = new Map();

async function exportSavedReport(attempt, button, categories) {
  const key = selectionKey(attempt);
  if (pendingReportDownloads.has(key) || button?.disabled) return;
  pendingReportDownloads.add(key);
  if (button) {
    pendingRowReportDownloads.add(key);
    button.disabled = true;
  }
  try {
    await downloadSavedReport(
      attempt,
      attemptCategoryComparison(attempt, categories),
    );
  } finally {
    pendingReportDownloads.delete(key);
    if (button) pendingRowReportDownloads.delete(key);
    const visibleButton = visibleReportDownloadButtons.get(key) ?? button;
    if (visibleButton) visibleButton.disabled = false;
  }
}

async function downloadSavedReport(attempt, comparison) {
  const [problemPages, categoryComparison] = await Promise.all([
    loadPageMapWithin(REQUEST_TIMEOUT_MS),
    comparison,
  ]);
  const markdown = reportMarkdown({
    report: savedAttemptReport(attempt),
    problemTitle: attempt.problemTitle,
    problemPage: attempt.problemId,
    problemPages,
    language: attempt.language,
    code: attempt.code,
    transcript: null,
    at: new Date(attempt.at).toLocaleString(),
    unclearLines: attempt.unclearLines,
    categoryComparison,
  });
  downloadMarkdown(
    markdown,
    reportFilename(attempt.problemId, new Date(attempt.at)),
  );
}

// How many weaknesses a phase row lists before folding the rest away. A
// report can file four under one phase, and a phase flagged across many
// attempts would otherwise grow a line for every one of them.
const MAX_WEAKNESSES_SHOWN = 3;

/// One weakness per item, as text: every wording is the model's.
function weaknessList(tags) {
  const list = document.createElement("ul");
  for (const tag of tags) {
    const item = document.createElement("li");
    item.textContent = tag;
    list.append(item);
  }
  return list;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

function renderEmptyFrameworkTable(framework) {
  const table = document.createElement("table");
  const caption = document.createElement("caption");
  caption.textContent = `${framework.name} · ${framework.scenario}`;
  table.append(caption);
  const head = table.createTHead().insertRow();
  for (const label of ["Step", "Assessed scores by rubric version"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const step of framework.steps) {
    const row = body.insertRow();
    const heading = document.createElement("th");
    heading.scope = "row";
    heading.textContent = step.label;
    row.append(heading);
    const trend = row.insertCell();
    trend.textContent = "Not assessed in these attempts";
  }
  return table;
}

/// One attempt's score as the chart's description and its details list both
/// read it.
function attemptScoreLine(point) {
  const score = point.score === null ? "Not assessed" : String(point.score);
  const rubric =
    point.rubricVersion === null ? "" : `, Rubric v${point.rubricVersion}`;
  return `Attempt ${point.attemptIndex + 1}: ${score}${rubric}`;
}

function renderPhaseChart(
  target,
  detailsTarget,
  attempts,
  series,
  framework,
  phase,
) {
  const frameworkPhases = framework.steps.map((step) => step.label);
  const { points } = phaseChartData(attempts, phase, frameworkPhases);
  target.replaceChildren();
  detailsTarget.replaceChildren();

  const width = Math.max(720, 120 + points.length * 48);
  const height = 300;
  const margin = { top: 24, right: 18, bottom: 48, left: 48 };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;
  const x = (attemptIndex) =>
    margin.left +
    (points.length <= 1
      ? chartWidth / 2
      : (attemptIndex / (points.length - 1)) * chartWidth);
  const y = (score) => margin.top + ((100 - score) / 100) * chartHeight;

  const wrapper = document.createElement("div");
  wrapper.className = "progress-chart-wrap";
  wrapper.style.width = `${width}px`;
  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "img");
  wrapper.setAttribute(
    "aria-label",
    `${phase} assessed score trend by attempt`,
  );

  const description = document.createElement("p");
  description.className = "visually-hidden";
  description.id = `progress-chart-description-${framework.name}-${phase}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-");
  const descriptions = points
    .filter((point) => point.frameworkAssessed)
    .map((point) => `${attemptScoreLine(point)}.`);
  description.textContent = descriptions.join(" ");
  wrapper.setAttribute("aria-describedby", description.id);

  const svg = svgElement("svg", {
    class: "progress-chart",
    viewBox: `0 0 ${width} ${height}`,
    "aria-hidden": "true",
    focusable: "false",
  });
  const tooltip = document.createElement("div");
  tooltip.className = "progress-chart-tooltip";
  tooltip.hidden = true;

  const showTooltip = (point, cx, cy) => {
    const primary = document.createElement("div");
    primary.textContent =
      point.score === null
        ? `Attempt ${point.attemptIndex + 1}: Not assessed`
        : `Attempt ${point.attemptIndex + 1}: ${point.score}`;
    const detail = document.createElement("div");
    detail.className = "progress-chart-tooltip-version";
    detail.textContent =
      point.rubricVersion === null ? "" : `Rubric v${point.rubricVersion}`;
    tooltip.replaceChildren(primary, detail);
    tooltip.style.top = `${(cy / height) * 100}%`;
    tooltip.classList.toggle("below", cy <= margin.top + 32);
    tooltip.hidden = false;

    const halfWidth = tooltip.offsetWidth / 2;
    const edgePadding = 4;
    const chartLeft = halfWidth + edgePadding;
    const chartRight = width - halfWidth - edgePadding;
    const visibleLeft = Math.max(
      chartLeft,
      target.scrollLeft + halfWidth + edgePadding,
    );
    const visibleRight = Math.min(
      chartRight,
      target.scrollLeft + target.clientWidth - halfWidth - edgePadding,
    );
    const tooltipCenter =
      visibleLeft <= visibleRight
        ? Math.min(visibleRight, Math.max(visibleLeft, cx))
        : Math.min(chartRight, Math.max(chartLeft, cx));
    tooltip.style.left = `${tooltipCenter}px`;
  };
  const hideTooltip = () => {
    tooltip.hidden = true;
  };

  for (const score of [100, 75, 50, 25, 0]) {
    const cy = y(score);
    svg.append(
      svgElement("line", {
        class: "progress-chart-grid",
        x1: margin.left,
        x2: width - margin.right,
        y1: cy,
        y2: cy,
      }),
    );
    const label = svgElement("text", {
      class: "progress-chart-axis-label",
      x: margin.left - 10,
      y: cy + 4,
      "text-anchor": "end",
    });
    label.textContent = score;
    svg.append(label);
  }

  for (const segment of series) {
    if (segment.points.length > 1) {
      svg.append(
        svgElement("polyline", {
          class: "progress-chart-line",
          points: segment.points
            .map((point) => `${x(point.attemptIndex)},${y(point.score)}`)
            .join(" "),
        }),
      );
    }
  }

  for (const point of points) {
    if (point.frameworkAssessed) {
      const cx = x(point.attemptIndex);
      const plottedScore = point.score ?? 0;
      const cy = y(plottedScore);
      const marker = svgElement("circle", {
        class:
          point.score === null
            ? "progress-chart-point progress-chart-point-missing"
            : "progress-chart-point",
        cx,
        cy,
        r: point.score === null ? 5 : 5.5,
      });
      marker.addEventListener("mouseenter", () => showTooltip(point, cx, cy));
      marker.addEventListener("mouseleave", hideTooltip);
      marker.addEventListener("click", () => showTooltip(point, cx, cy));
      svg.append(marker);
    }

    const labelEvery = Math.max(1, Math.ceil(points.length / 16));
    if (
      point.attemptIndex % labelEvery === 0 ||
      point.attemptIndex === points.length - 1
    ) {
      const attemptLabel = svgElement("text", {
        class: "progress-chart-axis-label",
        x: x(point.attemptIndex),
        y: height - 24,
        "text-anchor": "middle",
      });
      attemptLabel.textContent = point.attemptIndex + 1;
      svg.append(attemptLabel);
    }
  }

  const xTitle = svgElement("text", {
    class: "progress-chart-axis-title",
    x: margin.left + chartWidth / 2,
    y: height - 4,
    "text-anchor": "middle",
  });
  xTitle.textContent = "Attempt";
  svg.append(xTitle);

  const scoreDetails = document.createElement("details");
  scoreDetails.className = "progress-chart-details";
  const detailsSummary = document.createElement("summary");
  detailsSummary.textContent = "Score details";
  const detailsList = document.createElement("ul");
  for (const point of points) {
    if (!point.frameworkAssessed) continue;

    const item = document.createElement("li");
    item.textContent = attemptScoreLine(point);
    detailsList.append(item);
  }
  scoreDetails.append(detailsSummary, detailsList);

  wrapper.append(svg, tooltip);
  target.append(wrapper);
  detailsTarget.append(description, scoreDetails);
}

function renderFrameworkChart(framework, model) {
  const hasScores = framework.steps.some(
    (step) => model.series[step.label].length > 0,
  );
  if (!hasScores) return renderEmptyFrameworkTable(framework);

  const table = document.createElement("table");
  table.className = "progress-chart-table";
  const caption = document.createElement("caption");
  caption.textContent = `${framework.name} · ${framework.scenario}`;
  table.append(caption);
  const head = table.createTHead().insertRow();
  for (const label of ["Step", "Assessed score trend"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const row = table.createTBody().insertRow();
  const selectorCell = row.insertCell();
  selectorCell.className = "progress-phase-selector";
  const chartCell = row.insertCell();
  chartCell.className = "progress-chart-cell";
  const chartScroll = document.createElement("div");
  chartScroll.className = "progress-chart-scroll";
  const detailsTarget = document.createElement("div");
  detailsTarget.className = "progress-chart-details-wrap";
  chartCell.append(chartScroll, detailsTarget);

  const keptLabel = selectedProgressPhases.get(framework.name);
  let selected =
    framework.steps.find(
      (step) => step.label === keptLabel && model.series[step.label].length > 0,
    ) ?? framework.steps.find((step) => model.series[step.label].length > 0);
  const buttons = new Map();
  let chartRendered = false;
  let initialScrollFrame = null;
  const select = (step) => {
    const previousScrollLeft = chartScroll.scrollLeft;
    const preserveScroll = chartRendered;
    if (preserveScroll && initialScrollFrame !== null) {
      cancelAnimationFrame(initialScrollFrame);
      initialScrollFrame = null;
    }

    selected = step;
    selectedProgressPhases.set(framework.name, step.label);
    for (const [candidate, button] of buttons) {
      const active = candidate === selected;
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
    }
    renderPhaseChart(
      chartScroll,
      detailsTarget,
      model.attempts,
      model.series[selected.label],
      framework,
      selected.label,
    );

    if (preserveScroll) {
      const maxScrollLeft = Math.max(
        0,
        chartScroll.scrollWidth - chartScroll.clientWidth,
      );
      chartScroll.scrollLeft = Math.min(previousScrollLeft, maxScrollLeft);
    }
    chartRendered = true;
  };

  for (const step of framework.steps) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "progress-phase-button";
    button.textContent = step.label;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => select(step));
    buttons.set(step, button);
    selectorCell.append(button);
  }
  select(selected);
  initialScrollFrame = requestAnimationFrame(() => {
    initialScrollFrame = null;
    chartScroll.scrollLeft = chartScroll.scrollWidth;
  });
  return table;
}

function renderProgress(targetId) {
  const filters = {
    ...progressFilterValues(),
    ...readProgressDates(),
  };
  const model = progressModelFrom(progressNormalized, filters);
  nodes.progressTrends.replaceChildren();
  nodes.progressWeaknesses.replaceChildren();
  nodes.progressTopics.replaceChildren();
  // Loading, filtering, and deletion redraw the history without announcing a page.
  nodes.attemptPageAnnouncement.textContent = "";
  const target = renderAttemptHistory(model.attempts, false, targetId);
  if (model.total === 0) {
    setShown(nodes.history, false);
    return;
  }
  if (model.attempts.length === 0) {
    nodes.progressSummary.textContent = `No saved attempts match these filters. ${model.total} remain ${progressWording()}.`;
    return;
  }
  const assessed = model.attempts.filter(
    (attempt) => attempt.report.frameworkAssessment,
  ).length;
  nodes.progressSummary.textContent =
    assessed === 0
      ? `${model.attempts.length} of ${model.total} attempts match these filters · these legacy or unassessed reports have no versioned phase scores, so nothing is plotted · ${progressWording()}.`
      : `${model.attempts.length} of ${model.total} attempts match these filters · ${assessed} have comparable formative phase scores, not calibrated hiring evidence · hollow baseline markers mean not assessed, not a score of zero · ${progressWording()}.`;
  // Keep REACTO and STAR in separate tables: they score different exercises.
  // Inside each table, a step selector reuses one chart so long attempt histories
  // stay readable without turning the two frameworks into a ten-step scale.
  for (const framework of Object.values(FRAMEWORKS)) {
    nodes.progressTrends.append(renderFrameworkChart(framework, model));
  }
  if (model.weaknesses.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No grounded weakness tags in these attempts.";
    nodes.progressWeaknesses.append(item);
  } else {
    for (const weakness of model.weaknesses) {
      const item = document.createElement("li");
      const heading = document.createElement("p");
      heading.textContent = `${weakness.framework} · ${weakness.phase} · flagged in ${weakness.count} of ${weakness.assessed} assessed attempt${weakness.assessed === 1 ? "" : "s"}`;
      item.append(
        heading,
        weaknessList(weakness.tags.slice(0, MAX_WEAKNESSES_SHOWN)),
      );
      // Folded rather than dropped, and outside the list so the fold is not
      // announced as one more weakness.
      const rest = weakness.tags.slice(MAX_WEAKNESSES_SHOWN);
      if (rest.length > 0) {
        const more = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = `${rest.length} more weakness${rest.length === 1 ? "" : "es"}`;
        more.append(summary, weaknessList(rest));
        item.append(more);
      }
      nodes.progressWeaknesses.append(item);
    }
  }
  if (model.topics.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No topic labels are available for these attempts.";
    nodes.progressTopics.append(item);
  } else {
    for (const topic of model.topics) {
      const item = document.createElement("li");
      item.textContent = `${topic.topic}: ${topic.attempts} attempt${topic.attempts === 1 ? "" : "s"}, ${topic.passes} pass${topic.passes === 1 ? "" : "es"}; last attempt ${new Date(topic.lastAttempt).toLocaleDateString()}`;
      nodes.progressTopics.append(item);
    }
  }
  return target;
}
function syncFilter(select, options, allLabel = "All") {
  const selected = select.value;
  select.replaceChildren(new Option(allLabel, "all"));
  for (const { value, label } of options)
    select.add(new Option(label, String(value)));
  select.value = [...select.options].some((option) => option.value === selected)
    ? selected
    : "all";
}

async function fetchJson(url) {
  // Keep the deadline attached while the response body is being read too.
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw Object.assign(new Error(`${url} returned ${response.status}`), {
      status: response.status,
    });
  return response.json();
}

function select(selector, chosen) {
  for (const button of document.querySelectorAll(selector)) {
    mark(button, button === chosen);
  }
}

mountProblemGrid();

const updateNotice = mountUpdateNotice({
  fetchJson,
  readStored,
  writeStored,
  onShow(notice) {
    const focused = document.activeElement;
    if (focused !== nodes.deviceReportNote && !nodes.history.contains(focused))
      return;
    const control = focused.getBoundingClientRect();
    const card = notice.getBoundingClientRect();
    if (
      control.left < card.right &&
      control.right > card.left &&
      control.top < card.bottom &&
      control.bottom > card.top
    ) {
      focused.scrollIntoView({ block: "center" });
    }
  },
});
void updateNotice.refresh();

function syncFocusSharing() {
  document.querySelector("#carry-forward-sharing").hidden =
    !nodes.practiceFocusShareInput.checked;
}
nodes.practiceFocusShareInput.addEventListener("change", syncFocusSharing);

function showGroundingError(error) {
  nodes.groundingError.textContent = error.message;
  for (
    let parent = nodes.groundingError.parentElement;
    parent;
    parent = parent.parentElement
  )
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  nodes.groundingError.focus();
}
