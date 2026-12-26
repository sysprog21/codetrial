import { mountEditorCompletion } from "./editor-completion.js";
import {
  mountWorkspace,
  firstWorkspaceRunnerStatus,
  renderWorkspaceResults,
  renderWorkspaceStatus,
  setWorkspaceResultsOpen,
  paintWorkspace,
  applyWorkspaceFontSize,
  applyWorkspaceTheme,
  applyWorkspaceWrap,
  resolveWorkspaceTheme,
  syncWorkspaceScroll,
  EDITOR_FONT_SIZES,
  DEFAULT_EDITOR_FONT_SIZE,
} from "./workspace.js";
import {
  previousAssignment,
  rememberAssignment,
  resetAssignments,
} from "./selection.js";
import { mountEditorFind } from "./editor-find.js";
import { createEditorHistory, editorSnapshot } from "./editor-history.js";
import { createReportRecovery } from "./report-recovery.js";
import { createAudioPlayback } from "./audio-playback.js";
import { createAudioResponseTiming } from "./audio-response-timing.js";
import {
  createDrawingTurn,
  mountExampleBoard,
  reconnectCodingInterview,
} from "./example-board.js";
import { mountInterviewDrawer } from "./interview-drawer.js";
import { mountBoardText } from "./board-text.js";
import {
  loadCategoryMap,
  loadJudge,
  loadPageMap,
  loadPageMapWithin,
  loadProblem,
} from "./problem-data.js";
import {
  REQUEST_TIMEOUT_MS,
  reportsDeadline,
  requestDeadline,
  within,
} from "./request.js";
import { downloadMarkdown, reportFilename } from "./download.js";
import { createMutedSpeechWatch } from "./muted-speech.js";
import {
  consumeSelectedPracticeFocus,
  consumeSharedFocus,
  LOBBY_PATH,
  storeReportPracticeFocus,
} from "./problem-picker.js";
import {
  needsPageMap,
  normalizeProgressEntries,
  savedAttemptFragment,
} from "./progress.js";
import { compareCategoryAttempt } from "./practice-insights.js";
import {
  deviceErrorKind,
  outputUsable,
  preflightReadiness,
  videoTrackReady,
} from "./audio-check.js";
import { bufferIndent } from "./indent-guides.js";
import {
  followingIndent,
  historyKeystroke,
  lineIndentUnit,
  shortcutKey,
} from "./editor.js";
import { parseSyntax, prepareLanguage } from "./syntax-parser.js";
import { tokenize } from "./tokenizer.js";
import {
  DEFAULT_INDENT,
  editorOptionsFromParams,
  INDENT_UNITS,
  indentFromParams,
} from "./editor-options.js";
import { createJavaScriptFormatter } from "./format.js";
import { createPythonFormatter } from "./format-python.js";
import { attachSplitter } from "./splitter.js";
import {
  BOARD_JPEG_QUALITY,
  BOARD_WIDTH,
  ERASER_WIDTH,
  ERASER_WIDTHS,
  MAX_PAGES,
  MAX_STROKES,
  MAX_STROKES_MESSAGE,
  PEN_COLORS,
  boardPoint,
  checkpointPages,
  createBoardPages,
  createBoardPainter,
  createPointerGate,
  drawPages,
  otherPagesInk,
} from "./whiteboard.js";
import { createDevicePool, openMicrophone } from "./devices.js";
import { createAudioInput } from "./audio-input.js";
import {
  INPUT_NOTES,
  createMicrophoneSwitch,
  inputOptions,
  switchDetail,
} from "./mic-switch.js";
import { createFaceCheck } from "./face-check.js";
import { attachSelfView } from "./self-view.js";
import { createMicMeter, startMediaMeter } from "./mic-meter.js";
import {
  categoryComparisonMarkup,
  createTranscriptView,
  finalRunnerStatus,
  problemMarkup,
  reportMarkdown,
  reportMarkup,
  mountFinalCodeCopy,
  reportSaveStatus,
} from "./render.js";
import { loadOriginalProblem } from "./report-original-problem.js";
import {
  acceptsReport,
  CANDIDATE_CASE_LIMIT,
  claimReport,
  boardOpBatches,
  boardStreamOptions,
  nextBoardCapture,
  clamp,
  codeUpdatePayload,
  createInterviewerReadiness,
  codingLoop,
  countdown,
  createBannerBoard,
  FRAMEWORKS,
  frameworkChecklist,
  endInterviewPayload,
  drawingActivityPayload,
  retryReportPayload,
  skipReportPayload,
  escapeHtml,
  formatTime,
  integrityEventPayload,
  interviewerReconnectMessage,
  isAgent,
  modeIsWhiteboard,
  providerUiState,
  receiveReportDelivery,
  sendStartupReceipt,
  startupSyncPayload,
  roomInterviewer,
  sanitizeReport,
  sessionReport,
  LANGUAGE_KEY,
  SHOW_SOURCES_KEY,
  testPayload,
  timeWarningPayload,
  topics,
  thinkingPayload,
  drawingTurnPayload,
  TURN_SPEECH_PEAK,
  yieldTurnPayload,
  isYieldShortcut,
  turnCountdown,
  turnWindowMs,
  unclearLinesOf,
  uncapturedBoardPhases,
} from "./lib.js";
import {
  attachAvatarAnalyser,
  avatarDisplayable,
  initAvatarStage,
  isAvatarAnalyserTrack,
  observeAvatarDisplay,
  preloadAvatar,
  releaseAvatarAnalyser,
  setAvatarExpression,
  setAvatarSpeaking,
  setStageCovered,
  startAvatar,
  stopAvatar,
  stopPreloadAvatar,
} from "./avatar/stage.js";
import {
  DEFAULT_MODEL_ID,
  SUPPORTED_MODELS,
  createModelPreload,
  getAvatarModel,
} from "./avatar/model.js";
import {
  flushReplay,
  initReplay,
  postStartJson,
  recordAvatarState,
  recordConsent,
  recordReplay,
  recordStage,
  recordStageTick,
  responseWindowIndex,
} from "./replay-feed.js";
import {
  audioOutputId,
  audioOutputSettled,
  MEET_PRESENTATION_KEY,
  applyAudioOutput,
  createJimVolume,
  initAudioOutput,
  readStored,
  refreshAudioOutputs,
  storageArea,
  writeStored,
} from "./audio-output.js";
import {
  PRESENCE_EVENTS,
  initIntegrity,
  monitorIntegrityTracks,
  watchIntegrityTrack,
  startIntegrityHeartbeat,
  startIntegrityWorker,
  stopIntegrityWorker,
} from "./integrity.js";
import {
  dismissCaptions,
  initCaptions,
  preserveCaptionScroll,
  showCaptions,
  unclearLineIds,
  updateCaptions,
} from "./captions.js";
import { initLocalRecording } from "./local-recorder.js";
import {
  consentGiven,
  initRecording,
  startRecording,
  withdrawRecordingConsent,
} from "./recording-state.js";
import {
  assignedId as randomId,
  readDeviceHistory,
  reportIsPersisted,
  resolveHistoryProblemIds,
  saveReportHistory,
} from "./history.js";
import {
  createBeforeUnloadGuard,
  shouldWarnBeforeUnload,
} from "./before-unload.js";
import {
  createFacePresenceDetector,
  facePresenceVerdict,
} from "./face-presence.js";
import {
  COMPILED_LANGUAGES,
  compilerDiagnosticLocations,
  compiledTestsEnabled,
  harnessAvailability,
  languagesFor,
} from "./compiler-explorer.js";
import {
  parseCandidateCase,
  refusedSavedCharacter,
  runBrowserTests,
} from "./runners.js";
import { mountBehavioralReview } from "./behavioral-review.js";
import { consumeGroundingPacket } from "./document-grounding.js";

/// Which framework the candidate is being read against right now. The rounds
/// never overlap, so this is a single value rather than a pair. Declared up
/// here because `codingClosed` reads it and `init` runs before the rest of the
/// module body does, so a declaration beside its other readers would be in the
/// temporal dead zone for the first paint.
let frameworkRound = "coding";
let exampleBoard = null;
let drawingTurn = null;
let editorInitialized = false;
let editorCompletion = null;
let editorFind = null;
/// The room and token of a start the server is holding an interviewer for,
/// until the candidate has joined it. A start the page gives up on before then
/// hands that interviewer back instead of leaving it to wait out its no-show
/// limit.
let grantedStart = null;
const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const editorHistory = createEditorHistory();
let pendingEditorEdit = null;
let observedEditor = null;
let editorComposition = null;
let editorDrag = null;
let compositionTimer = null;
let replayingEditorHistory = false;

let codePublishTimer = null;
/// The switch waiting out its debounce, held as the buffer and language it was
/// made with rather than as a flag. By the time a keystroke can ask for it the
/// editor already holds what was typed, so the tab cannot be published from the
/// live editor any more; this is the only copy of what the tab arrived with.
///
/// It is also the whole of what the debouncer needs to remember. Only two
/// places arm the timer, and they disagree on exactly this: a keystroke leaves
/// it null, a switch fills it. So "an edit is queued" is `codePublishTimer &&
/// !pendingLanguagePublish`, and the separate boolean that used to say so was a
/// second variable for one three-state machine, kept in step by hand at six
/// sites.
let pendingLanguagePublish = null;
/// What the gutter was last drawn for, so it is redrawn only when it would
/// differ. Not derivable without reading and splitting `textContent` back out
/// of the DOM, which is the work the guard exists to skip.
///
/// Declared up here with the rest of the module's state, not beside
/// `paintEditor`, and the placement is load-bearing: `init()` runs at the top
/// of this module and paints the editor before its first `await`, so a `let`
/// further down is still in its temporal dead zone when the first paint reads
/// it. That threw, and because `init` is async the throw became a rejected
/// promise nobody saw: `bindEvents` never ran, and the audio check sat on a
/// disabled button until the browser test timed out.
const editorPaintState = { lines: 0, editor: null, frame: null };
// Keep only the current buffer's ranges; caret-only repaints need no parse.
let editorTokenCache = null;
// Languages whose grammar has loaded, so a parse that returns nothing ran out
// of time rather than had no grammar to run.
const loadedGrammars = new Set();
// The buffer whose cut-off parse was already retried, so it is retried once.
let editorParseRetry = null;
// Set when a retry overran too, so further edits to a buffer too large for the
// budget do not each pay for a second parse; cleared by a parse that finishes.
let editorParseSlow = false;
/// The Format button's label and tooltip on each tab that formats, and under
/// `other` on the tabs where the button is disabled: the JavaScript label
/// without the chord.
const FORMAT_BUTTONS = {
  javascript: [
    "Format JS",
    "Format the JavaScript code (Shift+Alt+F in the editor)",
  ],
  python: ["Format Python", "Format the Python code"],
  other: ["Format JS", "Format the JavaScript code"],
};

// The agent reads the editor once per 2s watch tick, so publishing every
// keystroke sends ~10x more full-buffer packets than anyone consumes.
const CODE_PUBLISH_DEBOUNCE_MS = 300;
const LIVEKIT_SDK_LOAD_TIMEOUT_MS = 20_000;
// How long Start waits for a pending judge, which only C needs, before the
// token names the language. A slow judge must not hold the interview back.
const JUDGE_LANGUAGE_WAIT_MS = 5_000;
/// Long enough to read twice, short enough that it is gone before the answer
/// it is about. Measured against the hint text, not chosen round.
const FRAMEWORK_HINT_MS = 12000;
const HIDE_EXAMPLES_KEY = "codetrial:hideExamples";
const EDITOR_FONT_SIZE_KEY = "codetrial:editorFontSize";
const EDITOR_THEME_KEY = "codetrial:editorTheme";
const EDITOR_WRAP_KEY = "codetrial:editorWrap";
const SELF_VIEW_KEY = "codetrial:selfView";
const SIDEBAR_WIDTH_KEY = "codetrial:sidebarWidth";
const TEST_DRAWER_HEIGHT_KEY = "codetrial:testDrawerHeight";
/// Kept for a reload only, in `tabStorage`: a reload is how the page recovers,
/// and the stage should come back on the side the candidate moved it to. The
/// lobby starts the next interview in the same tab, so any other navigation
/// clears the key and starts on the right edge.
const STAGE_SIDE_KEY = "codetrial:stageSide";
// The sidebar's narrowest is the width it had before it could be resized. The
// panel beside it keeps more than its widest toolbar item, the row of language
// tabs, needs, so the toolbar wraps but nothing in it is cut off.
const SIDEBAR_MIN_REM = 17.5;
const SIDEBAR_DIVIDER_REM = 1;
const SIDEBAR_NEIGHBOUR_MIN_REM = 30;
// Below this the panel under Jim's stage is narrower than the stylesheet's
// 1200px breakpoint ever left it beside the sidebar's old 22.5rem, so the
// avatar gives way as it does below that breakpoint.
const JIM_AVATAR_PANEL_MIN_REM = 49;
/// Below this window width the editor is narrow enough that a floating avatar
/// eats code rather than decorating it, whatever the sidebar does.
const JIM_STAGE_NARROW_WINDOW = "(max-width: 1200px)";
const JIM_DRAWING_DESKTOP_WINDOW = "(min-width: 1024px)";
// The stylesheet's phone rule, which hides the compact card's stage controls.
const JIM_STAGE_PHONE_WINDOW = "(max-width: 480px)";
// Match styles.css: 1rem pane padding on each side, the 17.5rem drawing and
// `.jim-stage`'s 1.5rem right offset, which the margin-right rule repeats.
const JIM_DRAWING_RESERVED_REM = 21;
// Match the compact self view's fixed width in styles.css.
const JIM_SELF_VIEW_WIDTH_PX = 120;
/// In px, between the editor toolbar's bottom and the top of Jim's stage.
const JIM_STAGE_TOOLBAR_GAP_PX = 6;
/// In px, between the last row the page scrolls into view and the card below.
const JIM_STAGE_PAGE_GAP_PX = 6;
// From /runtime-config.js, which is the only thing allowed to name what the
// server does. A literal here would be a second answer to "does this server
// record", and the wrong one would show a candidate no notice.
const recordingEnabled = globalThis.CODETRIAL_RECORDING_ENABLED === true;
const consentVersion = globalThis.CODETRIAL_CONSENT_VERSION || "";
/// The envelope version the server accepts. It travels through the runtime
/// config for the same reason the consent version does: two spellings of a
/// version are one deploy away from disagreeing, and this one decides whether
/// every event is refused.
const replayVersion = globalThis.CODETRIAL_REPLAY_VERSION || 1;

const params = new URLSearchParams(window.location.search);
const editorOptions = editorOptionsFromParams(params);
const indentUnit = INDENT_UNITS[indentFromParams(params)];
const formatJavaScript = createJavaScriptFormatter();
const formatPython = createPythonFormatter();
// Formats on this tab still waiting on their formatter; the button looks busy
// until none is.
let formatsPending = 0;
// Counts tab changes, so a result does not land after a round trip to another
// tab even when the buffer it comes back to is the same.
let tabSwitches = 0;
// Counts every change to the buffer, an undo included, and a Restore that
// found the starter already there, so a result is dropped after either even
// when the text came back to what was formatted.
let editorEdits = 0;
const strict = params.get("selection") === "strict";
// Start this independent request while the problem data is loading. It has to
// settle rather than reject: nothing awaits it until init() reaches the sign-in
// gate, and a problem that fails to load throws out of the top-level await
// below so nothing ever will, leaving a rejected promise no handler ever
// claims. Null means "no answer", which is not a reason to bounce anyone.
const sessionPromise = fetch("/api/session", { signal: requestDeadline() })
  .then((response) => (response.ok ? response.json() : null))
  .catch(() => null);
/// Read once, through `storageArea`: at module scope a blocked `sessionStorage`
/// would otherwise stop the whole page from loading.
const tabStorage = storageArea("sessionStorage");
/// Fixed for the page load. A reload is how the page recovers, so the stage's
/// side and the candidate's cases both read this one value to agree on whether
/// this load continues the same interview.
const pageReloaded =
  performance.getEntriesByType("navigation")[0]?.type === "reload";
// Cleared before the problem loads: a load that fails stops the module before
// init(), and the reload the page then asks for must not bring back a side
// from the interview this tab showed before.
if (!pageReloaded) writeStored(STAGE_SIDE_KEY, "", tabStorage);
// Practice keeps its URL lookup, including legacy aliases and fallback.
// Strict does not load a problem until preflight and server assignment finish.
let problem = strict
  ? null
  : await loadProblem(params.get("problem")).catch((error) => {
      const title = document.querySelector("#problem-title");
      if (title)
        title.textContent =
          "This interview could not load its problem. Reload the page.";
      throw error;
    });
let appliedJudge = null;
let judgePromise = problem ? loadJudge(problem.page).catch(() => null) : null;
const candidateCaseStorageKey = problem
  ? `codetrial.candidateCases.${problem.page}`
  : "";
/// Filled by `applyLanguages`, which `init` calls before anything reads it.
let languages = [];
// A delayed judge may make the requested C tab available after the first
// paint. Do not switch to it after the candidate has chosen a tab or edited.
let languageChoiceCommitted = false;
/// Whole minutes, as the agent reads them from the room metadata.
const named = Math.trunc(Number(params.get("duration")));
/// Whether the URL named a usable length, which `?duration=`, `?duration=abc`,
/// `?duration=30abc`, `?duration=Infinity`, `0` and `-5` do not: decided once,
/// here, for the token request and for the round plan alike.
const namedDuration = Number.isFinite(named) && named > 0;
/// What the lobby asked for, until `/api/token` says what it got. The range
/// here mirrors the server's own, and 45 is only the length shown until the
/// answer lands for a URL that arrives without passing through the lobby: such
/// a request names no length, so the server's configured default decides. The
/// answer below is what the interview actually runs on.
let durationMin = namedDuration ? clamp(named, 10, 90) : 45;
const interviewLoop = codingLoop(params.get("loop"));
/// Whether this interview is held at a whiteboard rather than in the editor.
///
/// Read once, from the URL the lobby built, and never from the page: half the
/// setup below runs before `/api/token` answers, and a mode that arrived with
/// the answer would leave the editor bound and the starter code published in
/// an interview that has neither.
const whiteboard = modeIsWhiteboard(params.get("mode"));
const requestedLanguage = whiteboard ? null : params.get("language");
/// The tab the interview opens on, when the problem can run it: what the URL
/// asked for, as Try again does, else the language the candidate last started
/// an interview in.
const preferredLanguage =
  requestedLanguage ?? (whiteboard ? null : readStored(LANGUAGE_KEY));
/// The same answer as the wire spelling, which the token request and the
/// checklist both need. Derived from the boolean rather than from the URL a
/// second time, so an unrecognized value cannot reach the server as itself.
const mode = whiteboard ? "whiteboard" : "coding";
const exampleDrawingEnabled =
  !whiteboard && params.get("exampleDrawing") === "1";
/// Unlike example drawing, valid in both modes: the Algorithm and Coding
/// steps exist at a whiteboard too (see `reacto_policy` in prompts/instructions.rs).
const candidateLedEnabled = params.get("candidateLed") === "1";
/// The board, and what is in flight for it.
///
/// Declared with the other module state rather than beside the functions that
/// read it, for the reason `durationCeiling` in web/app.js is: `init()` runs
/// at the top of this module and calls `initWhiteboard`, so a `const` further
/// down the file is still in its temporal dead zone when that call reaches it.
/// Reading one there throws, `init()` stops where it stood, and the media
/// preflight it was on its way to start never runs: the candidate is left on
/// "Starting camera and microphone..." with the browser never having asked for
/// either.
const board = {
  model: null,
  pages: null,
  pageIndex: 0,
  pointers: createPointerGate(),
  context: null,
  /// Keeps the finished strokes on a layer of their own, so a pointer move
  /// repaints the stroke being drawn rather than the whole board.
  painter: createBoardPainter(),
  color: PEN_COLORS[0].color,
  tool: "pen",
  previousNonTextTool: "pen",
  eraserWidth: ERASER_WIDTH,
  /// Whether the board takes edits yet; see `boardLocked`.
  ready: false,
  settle: null,
  /// When the oldest edit not yet sent was made, or 0 when there is none.
  /// What bounds the settle wait; see `scheduleBoardPublish`.
  unsentSince: 0,
  /// One board at a time on the wire, chained the way integrity events are: a
  /// settle that fires while the previous export is still uploading would open
  /// a second stream, and the agent would show whichever finished last.
  publishing: Promise.resolve(),
  /// Numbers the boards so a log can tell one from the next. The agent reads
  /// the name for nothing, and that is deliberate: it holds the newest board
  /// it finished reading, not the highest number it has seen.
  sequence: 0,
  /// Numbers the checkpoints as they are taken, which `sequence` cannot do: it
  /// counts uploads, and a checkpoint held after a failed upload goes out
  /// after one taken later. The agent orders checkpoints by this number, and
  /// the report reads that order as the order they were taken.
  checkpointsTaken: 0,
  /// The capture number of the last board captured; see `nextBoardCapture`.
  /// The agent tells by it which of two boards of a page is newer, which the
  /// order uploads arrive in cannot say once a held one is retried.
  captured: 0,
  /// When the candidate last edited the whiteboard, any page, in the numbers
  /// `nextBoardCapture` gives, so a reload does not start it over. Every
  /// board carries the one it was captured after, and a retry keeps it: the
  /// agent counts a board as new work when this is above every one it counted,
  /// which a page switch, no edit, never is.
  edited: 0,
  /// The newest ordinary board queued of each page: its capture number and
  /// whether that capture yielded an image, so a switch's capture with a newer
  /// capture of its page behind it is not uploaded.
  queuedPages: new Map(),
  /// Phase ids already captured. A reconnect can restate the whole framework
  /// checklist, and restating it must not create a second checkpoint for every
  /// phase the interviewer had already banked.
  checkpoints: new Set(),
  /// A phase can complete while a pointer is still down. Its checkpoint waits
  /// for pointerup so the JPEG and replay operations describe the same stroke.
  pendingCheckpoints: [],
  /// The board as each phase left it, for the candidate's own report card.
  /// Kept as the data URL the card shows rather than as the JPEG that was
  /// sent, and never saved: six of them are most of what an account report
  /// may weigh, and the recording is where a board is kept.
  snapshots: new Map(),
  /// Checkpoint images that did not go out, by phase. Kept rather than
  /// dropped like an ordinary board: a checkpoint is the board as one phase
  /// left it, and the candidate may have cleared that drawing since, so
  /// nothing sent later can stand in for it. Retried ahead of every later
  /// board; see `retryHeldCheckpoints`.
  heldCheckpoints: new Map(),
  /// The last ordinary board of each page that did not go out, by page, in the
  /// order the pages were last left. Every later upload shows only the page on
  /// screen, so a page left while its upload failed would otherwise never
  /// reach the agent. Retried ahead of every later board, and dropped once its
  /// page goes out again; see `retryHeldPages`.
  heldPages: new Map(),
  /// The pages whose latest board went out only in a checkpoint that has not
  /// arrived yet, by page, with the number that checkpoint was taken with. The
  /// agent shows a checkpoint that arrives after one taken later only as the
  /// board of a page left with nothing newer, so a page left in this state is
  /// captured again as an ordinary board, which goes out as the page's newest
  /// however that checkpoint fares; see `selectBoardPage`.
  checkpointOnlyPages: new Map(),
};
/// The frame that will show the limit message after a refused stroke, or 0.
let boardStatusFrame = 0;
/// The frame that will show a page refusal said again word for word, or 0.
let boardPageStatusFrame = 0;
let behavioralMinutes =
  interviewLoop === "coding_behavioral" ? Math.min(8, durationMin) : 0;
let codingMinutes = durationMin - behavioralMinutes;

/// The server clamps the requested length to its range and, where it records,
/// to the recording cap, and it is that number the agent is handed in the room
/// metadata. Keeping the requested one here would leave the countdown, the
/// round split and the saved report describing an interview nobody is having.
///
/// An answer that is missing or unusable leaves the request in place: the page
/// still runs, on the length shown so far (the URL's, else the provisional 45),
/// exactly as it did before the server sent this.
function applyGrantedDuration(granted) {
  if (typeof granted !== "number" || !Number.isFinite(granted) || granted <= 0)
    return;
  durationMin = granted;
  behavioralMinutes =
    interviewLoop === "coding_behavioral" ? Math.min(8, durationMin) : 0;
  codingMinutes = durationMin - behavioralMinutes;
  // The budget is on screen by now: `bindEvents` wrote it during setup, from
  // the length shown so far. Leaving it there would put the old number in
  // front of the candidate for the whole interview.
  renderRoundPlan();
}

/// One place, because it is written twice: once during setup and again when the
/// server answers with a length the request did not get.
function renderRoundPlan() {
  nodes.roundPlanSummary.textContent =
    interviewLoop === "coding_only"
      ? `Coding-only loop · ${codingMinutes} minute coding budget.`
      : `Coding + behavioral loop · ${codingMinutes} minute coding budget · ${behavioralMinutes} minute behavioral reserve.`;
}
const interviewProfile = {
  role: params.get("role") || "",
  seniority: params.get("seniority") || "",
  targetCompany: params.get("company") || "",
  practiceFocus: consumeSharedFocus(tabStorage),
};
const interviewGrounding = consumeGroundingPacket(tabStorage);
const state = {
  interviewerAvatar: DEFAULT_MODEL_ID,
  candidateThinking: false,
  // Published by the agent; see `turnWindowMs`. Null draws no ring.
  turnWindowMs: null,
  // Whether an interviewer is in the room to hear the turn controls.
  interviewerPresent: false,
  agentSpeaking: false,
  agentThinking: false,
  codeByLanguage: { ...problem?.starterCode },
  language: "python",
  // Thresholds already announced, so tickTimer publishes each one once.
  roundTransitionSent: false,
  timeWarningSent: false,
  // Wall-clock deadline, set when the interview starts. The countdown is
  // derived from it rather than accumulated, so throttling and suspend cannot
  // bend it.
  endsAt: 0,
  workStarted: false,
  // True only after the latest report save confirms a local or account copy
  // the Past attempts flow can reopen.
  reportPersisted: false,
  leavingRoom: false,
  leaveTimer: null,
  /// Where the last failed return to the lobby wrote its message.
  leaveFailure: null,
  isGuest: false,
  phase: "live",
  transcript: null, // createTranscriptView, built in init once nodes exist
  latestSummary: null,
  latestRunSnapshot: null,
  testStatus: "done",
  runningTests: false,
  candidateCases: [],
  candidateCaseAddition: null,
  candidateCaseEdit: null,
  removedCandidateCase: null,
  testHistory: [],
  /// The judge's first input, shown as the Add a case placeholder unless the
  /// worked examples are hidden: it is a worked case in its own right.
  candidateCaseHint: "",
  report: null,
  recordedDecision: null,
  categoryComparison: null,
  categoryComparisonReady: Promise.resolve(),
  downloadingReport: false,
  reportSaveComplete: false,
  reportReceiving: false,
  reportSkipped: false,
  /// Set when the interviewer's report reached this page and could not be
  /// rendered. The offline summary that follows is written from what this page
  /// holds either way; what this changes is the sentence explaining why the
  /// interviewer's own evaluation is missing from it.
  reportUnreadable: false,
  room: null,
  startupCleanupRoom: null,
  connected: false,
  offlinePractice: false,
  initialMediaPublished: false,
  interviewerReadiness: null,
  practiceStartupEnd: strict ? null : new AbortController(),
  /// The consent this interview is running under, `null` where the server
  /// records nothing. The withdrawal button needs it and has nowhere else to
  /// read it from.
  interviewId: null,
  micEnabled: true,
  micChanging: false,
  /// Up while a microphone switch holds LiveKit's mute flag; web/integrity.js
  /// reads the Mic button rather than the track for that stretch.
  microphoneSwapHolding: false,
  localUserStream: null,
  integrityChain: { seq: 0, hash: "" },
  integrityPublish: Promise.resolve(),
  integrityHeartbeatTimer: null,
  integrityTrackStateTimer: null,
  integrityTrackStates: new Map(),
  integrityWorker: null,
  integrityFrameSamplers: [],
  integrityAnalysisDetail: "not_configured",
  // Distinguishes "the interviewer has not arrived" from "the interviewer left".
  sawAgent: false,
  agentIdentity: null,
  // Set once the room is joined and never cleared. Offline practice may score
  // itself; a real interview may not be scored by the browser.
  joinedRoom: false,
};

const beforeUnloadGuard = createBeforeUnloadGuard(window);

// A history restore may revive a whole old page instead of evaluating this
// module again. Recheck Strict preflight only when the existing unload policy
// allows leaving: an active attempt or unsaved report must remain available.
window.addEventListener("pageshow", (event) => {
  if (event.persisted && state.leavingRoom) restoreRoomDeparture();
  if (!strict || !event.persisted || warnBeforeUnload()) return;
  beforeUnloadGuard.setEnabled(false);
  window.location.reload();
});

function warnBeforeUnload() {
  return shouldWarnBeforeUnload({
    endsAt: state.endsAt,
    workStarted: state.workStarted,
    reportPersisted: state.reportPersisted,
  });
}

function updateBeforeUnloadGuard() {
  beforeUnloadGuard.setEnabled(warnBeforeUnload());
}

function restoreRoomDeparture({ keepDrill = false } = {}) {
  // Each return gets its own full wait.
  clearTimeout(state.leaveTimer);
  state.leavingRoom = false;
  if (!keepDrill) consumeSelectedPracticeFocus(tabStorage);
  if (!state.reportSkipped) updateBeforeUnloadGuard();
  // Leaving moved the recording panel to the ending overlay.
  if (state.phase === "report") localRecording.finish(nodes.report);
  if (state.reportSkipped) {
    nodes.endingTitle.textContent = "Report skipped";
    nodes.endingDetail.textContent = "You can return to the lobby.";
    nodes.leaveRoom.textContent = "Back to lobby";
    nodes.leaveRoom.hidden = false;
    nodes.leaveRoom.focus();
  }
}

const boardPanel = document.querySelector("#board-panel");
const nodes = {
  title: document.querySelector("#problem-title"),
  meta: document.querySelector("#problem-meta"),
  problemPanel: document.querySelector("#problem-panel"),
  transcriptView: document.querySelector(".transcript-view"),
  transcriptPanel: document.querySelector("#transcript-panel"),
  transcriptLatest: document.querySelector("#transcript-latest"),
  problemTab: document.querySelector("#problem-tab"),
  transcriptTab: document.querySelector("#transcript-tab"),
  agentState: document.querySelector("#agent-state"),
  presenceBanner: document.querySelector("#presence-banner"),
  jimVolumeRange: document.querySelector("#jim-volume"),
  jimVolumeRow: document.querySelector("#jim-volume-row"),
  jimVolumeValue: document.querySelector("#jim-volume-value"),
  jimMute: document.querySelector("#jim-mute"),
  jimVolumeReset: document.querySelector("#jim-volume-reset"),
  jimMutedIndicator: document.querySelector("#jim-muted-indicator"),
  jimVolumeUnsupported: document.querySelector("#jim-volume-unsupported"),
  audioPlaybackNotice: document.querySelector("#audio-playback-notice"),
  resumeAudio: document.querySelector("#resume-audio"),
  audioPlaybackStatus: document.querySelector("#audio-playback-status"),
  captionsBar: document.querySelector("#captions-bar"),
  captionsText: document.querySelector("#captions-text"),
  captionUnclear: document.querySelector("#caption-unclear"),
  timer: document.querySelector("#timer"),
  frameworkProgress: document.querySelector("#framework-progress"),
  frameworkHint: document.querySelector("#framework-hint"),
  frameworkHintTitle: document.querySelector("#framework-hint-title"),
  frameworkHintBody: document.querySelector("#framework-hint-body"),
  roundPlanSummary: document.querySelector("#round-plan-summary"),

  mic: document.querySelector("#mic"),
  micMutedStatus: document.querySelector("#mic-muted-status"),
  micControlStatus: document.querySelector("#mic-control-status"),
  mutedSpeechConsent: document.querySelector("#muted-speech-consent"),
  mutedSpeechReminder: document.querySelector("#muted-speech-reminder"),
  thinking: document.querySelector("#thinking"),
  yieldTurn: document.querySelector("#yield-turn"),
  turnStatus: document.querySelector("#turn-status"),
  turnRing: document.querySelector("#turn-ring"),
  end: document.querySelector("#end"),
  withdrawConsent: document.querySelector("#withdraw-consent"),
  recordingState: document.querySelector("#recording-state"),
  localRecording: document.querySelector("#local-recording"),
  localRecordingJoin: document.querySelector("#local-recording-join"),
  editor: document.querySelector("#editor"),
  languageSelect: document.querySelector("#language-select"),
  preflightLanguage: document.querySelector("#preflight-language"),
  editorHighlight: document.querySelector("#editor-highlight"),
  editorMarks: document.querySelector("#editor-marks"),
  editorFind: document.querySelector("#editor-find"),
  editorLines: document.querySelector("#editor-lines"),
  editorStack: document.querySelector(".editor-stack"),
  editorFontSmaller: document.querySelector("#editor-font-smaller"),
  editorFontLarger: document.querySelector("#editor-font-larger"),
  editorThemeToggle: document.querySelector("#editor-theme-toggle"),
  editorWrapToggle: document.querySelector("#editor-wrap-toggle"),
  formatButton: document.querySelector("#editor-format"),
  restoreStarter: document.querySelector("#editor-restore-starter"),
  restoreStatus: document.querySelector("#editor-restore-status"),
  formatStatus: document.querySelector("#editor-format-status"),
  compileDisclosure: document.querySelector(".compile-disclosure"),
  run: document.querySelector("#run-tests"),
  testDrawer: document.querySelector(".test-drawer"),
  testDrawerResizer: document.querySelector("#test-drawer-resizer"),
  candidateCase: document.querySelector("#candidate-case"),
  candidateCaseInput: document.querySelector("#candidate-case-input"),
  candidateCaseExpected: document.querySelector("#candidate-case-expected"),
  candidateCaseAdd: document.querySelector("#candidate-case-add"),
  candidateCaseCancel: document.querySelector("#candidate-case-cancel"),
  candidateCaseStatus: document.querySelector("#candidate-case-status"),
  candidateCaseUndoNotice: document.querySelector(
    "#candidate-case-undo-notice",
  ),
  candidateCaseUndo: document.querySelector("#candidate-case-undo"),
  candidateCaseList: document.querySelector("#candidate-case-list"),
  resultsLabel: document.querySelector("#results-label"),
  resultsBody: document.querySelector("#results-body"),
  resultsContent: document.querySelector("#results-content"),
  resultsFilter: document.querySelector("#results-filter"),
  hidePassedTests: document.querySelector("#hide-passed-tests"),
  resultsToggle: document.querySelector("#results-toggle"),
  ending: document.querySelector("#ending-overlay"),
  endingTitle: document.querySelector("#ending-title"),
  endingWithdrawConsent: document.querySelector("#ending-withdraw-consent"),
  retryReport: document.querySelector("#retry-report"),
  skipReport: document.querySelector("#skip-report"),
  forceReport: document.querySelector("#force-report"),
  leaveRoom: document.querySelector("#leave-room"),
  endingDetail: document.querySelector("#ending-detail"),
  endingLeaveStatus: document.querySelector("#ending-leave-status"),
  endingElapsed: document.querySelector("#ending-elapsed"),
  report: document.querySelector("#report-modal"),
  audioCheck: document.querySelector("#audio-check"),
  audioCheckTitle: document.querySelector("#audio-check-title"),
  audioTestTone: document.querySelector("#audio-test-tone"),
  audioTestSpeech: document.querySelector("#audio-test-speech"),
  audioTestVoice: document.querySelector("#audio-test-voice"),
  audioHeard: document.querySelector("#audio-heard"),
  audioMeterFill: document.querySelector("#audio-meter-fill"),
  audioStatus: document.querySelector("#audio-check-status"),
  audioOutputState: document.querySelector("#audio-output-state"),
  audioStepOutput: document.querySelector("#audio-step-output"),
  audioStepMic: document.querySelector("#audio-step-mic"),
  audioStepCamera: document.querySelector("#audio-step-camera"),
  cameraState: document.querySelector("#camera-state"),
  cameraPreviewContainer: document.querySelector(".camera-preview-container"),
  cameraPreview: document.querySelector("#camera-preview"),
  cameraNameDisclosure: document.querySelector("#camera-name-disclosure"),
  cameraSkip: document.querySelector("#camera-skip"),
  cameraIntegrityVideo: document.querySelector("#camera-integrity-video"),
  selfView: document.querySelector("#self-view"),
  audioJoin: document.querySelector("#audio-check-join"),
  audioLeave: document.querySelector("#audio-check-leave"),
  meetPresentation: document.querySelector("#meet-presentation"),
  screenRecording: document.querySelector("#screen-recording"),
  interviewerAccent: document.querySelector("#interviewer-accent"),
  interviewerVoice: document.querySelector("#interviewer-voice"),
  interviewerAvatar: document.querySelector("#interviewer-avatar"),
  avatarVoiceSuggestion: document.querySelector("#avatar-voice-suggestion"),
  hideExamples: document.querySelector("#hide-examples"),
  recordingConsentStep: document.querySelector("#recording-consent-step"),
  recordingConsent: document.querySelector("#recording-consent"),
  meetMode: document.querySelector("#meet-mode"),
  meetOutputRow: document.querySelector("#meet-output-row"),
  meetOutputSelect: document.querySelector("#meet-output-select"),
  meetOutputNote: document.querySelector("#meet-output-note"),
  preflightOutput: document.querySelector("#preflight-output"),
  preflightOutputNote: document.querySelector("#preflight-output-note"),
  preflightInput: document.querySelector("#preflight-input"),
  preflightInputNote: document.querySelector("#preflight-input-note"),
  micInputSelect: document.querySelector("#mic-input-select"),
  micInputNote: document.querySelector("#mic-input-note"),
  micInputStatus: document.querySelector("#mic-input-status"),
  shell: document.querySelector(".interview-shell"),
  sidebar: document.querySelector("#interview-sidebar"),
  sidebarResizer: document.querySelector("#sidebar-resizer"),
  editorPanel: document.querySelector(".editor-panel"),
  boardPanel,
  boardToolbar: boardPanel.querySelector(".board-toolbar"),
  board: document.querySelector("#board"),
  boardPageSelect: document.querySelector("#board-page-select"),
  boardAddPage: document.querySelector("#board-add-page"),
  boardPageStatus: document.querySelector("#board-page-status"),
  boardPens: document.querySelector("#board-pens"),
  boardEraser: document.querySelector("#board-eraser"),
  boardText: document.querySelector("#board-text"),
  boardEraserSizes: document.querySelector("#board-eraser-sizes"),
  boardUndo: document.querySelector("#board-undo"),
  boardRedo: document.querySelector("#board-redo"),
  boardClear: document.querySelector("#board-clear"),
  boardStatus: document.querySelector("#board-status"),
  jimAvatar: document.querySelector("#jim-avatar"),
  jimAvatarNote: document.querySelector("#jim-avatar-note"),
  jimStage: document.querySelector("#jim-stage"),
  editorToolbar: document.querySelector(".editor-toolbar"),
  hideAvatar: document.querySelector("#hide-avatar"),
  moveStage: document.querySelector("#move-stage"),
  jimAvatarStatus: document.querySelector("#jim-avatar-status"),
};

nodes.interviewerAvatar.replaceChildren(
  ...SUPPORTED_MODELS.map((model) => new Option(model.label, model.id)),
);
function updateAvatarVoiceSuggestion() {
  const { suggestedVoice } = getAvatarModel(nodes.interviewerAvatar.value);
  nodes.avatarVoiceSuggestion.textContent = `Suggested voice: ${suggestedVoice}. You can choose any voice.`;
}
nodes.interviewerAvatar.addEventListener("change", updateAvatarVoiceSuggestion);
updateAvatarVoiceSuggestion();

// Jim's audio element. Named because setSinkId needs a stable target and the
// avatar analyser will need the same one; an anonymous appendChild left neither
// with a handle.
let jimAudio = null;
// The track attached to `jimAudio`, so a reconnect can take the element off it
// before handing the element to the new track.
let jimTrack = null;
const audioTiming = openAudioTiming();
const jimVolume = createJimVolume({
  element: () => jimAudio,
  onChange: renderJimVolume,
});
const audioPlayback = createAudioPlayback({
  notice: nodes.audioPlaybackNotice,
  button: nodes.resumeAudio,
  focusTarget: nodes.jimStage,
  announcement: nodes.audioPlaybackStatus,
  reapply: () => jimVolume.apply(),
});

// Before `init`, because the queue's first producer is inside it. The bindings
// are handed over rather than re-derived: one `state` object, one `nodes` map.
initReplay({ state, nodes, recordingEnabled, consentVersion, replayVersion });
initCaptions({ nodes });
initAvatarStage({
  nodes,
  models: createModelPreload(),
  onRetired: (message) => setBanner("avatar", message),
});
// The preflight overlay is up from the first paint; the stage stays inert and
// undrawn under it until the preflight closes.
holdWorkspaceBehindDialogs();
initAudioOutput({ nodes, jimAudioElement: () => jimAudio });
paintMicrophoneState();
initRecording({ state, nodes, recordingEnabled, addTranscript, setBanner });
let recordingMicrophoneDeviceId;
const localRecording = initLocalRecording({
  state,
  nodes,
  recordingEnabled,
  isRoomLive: microphoneLive,
  async prepareMicrophone(isCurrent) {
    if (
      state.localUserStream
        ?.getAudioTracks()
        .some((track) => track.readyState === "live") ||
      state.room ||
      !state.offlinePractice ||
      !nodes.audioCheck.hidden ||
      !isCurrent()
    )
      return;
    // Offline Stop releases the input; only another explicit recording reopens it.
    let track;
    try {
      track = await openMicrophone(
        navigator.mediaDevices,
        recordingMicrophoneDeviceId,
      ).catch((error) => {
        if (
          recordingMicrophoneDeviceId &&
          isCurrent() &&
          ["NotFoundError", "OverconstrainedError"].includes(error?.name)
        )
          return openMicrophone(navigator.mediaDevices);
        throw error;
      });
    } catch {
      throw new Error(
        "The interview microphone could not be reopened. Check microphone access and start again.",
      );
    }
    if (!isCurrent()) {
      track.stop();
      return;
    }
    track.enabled = state.micEnabled;
    state.localUserStream ??= new MediaStream();
    for (const previous of state.localUserStream.getAudioTracks())
      state.localUserStream.removeTrack(previous);
    state.localUserStream.addTrack(track);
  },
  onRecordingChange(active) {
    // A room still joining also needs its preflight input.
    if (!active && !state.room && state.offlinePractice)
      state.localUserStream?.getAudioTracks().forEach((track) => {
        recordingMicrophoneDeviceId =
          track.getSettings?.().deviceId || recordingMicrophoneDeviceId;
        track.stop();
      });
    if (nodes.screenRecording.checked) return;
    detachSelfView();
    if (active && !nodes.meetPresentation.checked)
      detachSelfView = attachSelfView(nodes.selfView, state.localUserStream);
  },
});
initIntegrity({
  state,
  nodes,
  updatePresenceBanner,
  publishIntegrityEvent,
  endInterview,
});

init();

/// The setup check, the wait for the report and the report itself are
/// dialogs, so the workspace under them is inert while any is up: Tab cannot
/// reach Run tests or End interview unseen, and a screen reader is not offered
/// the problem behind them. Follows each overlay's own `hidden` rather than
/// each place that opens or closes it, because there are several (the checks
/// passing, the sign-in redirect, the agent's report, the offline one) and a
/// missed one would leave the interview unusable.
///
/// The one writer of the Jim stage's `inert` as well. It is held behind the
/// setup check and the report, where Hide avatar would be reachable unseen,
/// but not during the wait: Jim is still in the room then and may be saying
/// his closing lines, so the stylesheet lifts the stage over that overlay and
/// his captions stay where they can be seen and announced. And the one place
/// that tells the stage the setup check covers it, so it draws nothing there.
function holdWorkspaceBehindDialogs() {
  const workspace = [
    nodes.sidebar,
    nodes.sidebarResizer,
    nodes.editorPanel,
    nodes.boardPanel,
  ];
  // Each dialog and what takes focus when it opens: its name, so the first
  // thing read is what the dialog is and the next Tab lands inside it.
  const dialogs = new Map([
    [nodes.audioCheck, nodes.audioCheckTitle],
    [nodes.ending, nodes.endingTitle],
    [nodes.report, nodes.report],
  ]);
  const sync = () => {
    const open = [...dialogs.keys()].some((dialog) => !dialog.hidden);
    for (const node of workspace) node.inert = open;
    nodes.jimStage.inert = !nodes.audioCheck.hidden || !nodes.report.hidden;
    setStageCovered(!nodes.audioCheck.hidden);
  };
  sync();
  for (const [dialog, name] of dialogs)
    if (!dialog.hidden) name.focus({ preventScroll: true });
  const observer = new MutationObserver((records) => {
    sync();
    for (const { target } of records)
      if (!target.hidden) dialogs.get(target).focus({ preventScroll: true });
  });
  for (const dialog of dialogs.keys())
    observer.observe(dialog, { attributes: true, attributeFilter: ["hidden"] });
}

async function init() {
  // Keep the grid tracks in sync with the space reserved by roomForSidebar().
  nodes.shell.style.setProperty("--sidebar-min", `${SIDEBAR_MIN_REM}rem`);
  nodes.shell.style.setProperty("--divider-width", `${SIDEBAR_DIVIDER_REM}rem`);
  nodes.shell.style.setProperty(
    "--editor-min",
    `${SIDEBAR_NEIGHBOUR_MIN_REM}rem`,
  );
  state.transcript = createTranscriptView(
    document,
    nodes.transcriptPanel,
    nodes.transcriptLatest,
  );
  renderRuntimeConfig();
  document.querySelector("#strict-note").hidden = !strict;
  nodes.hideExamples.checked = readStored(HIDE_EXAMPLES_KEY) === "1";
  nodes.editorHighlight.hidden = !editorOptions.highlight;
  nodes.editorStack.classList.toggle("plain-text", !editorOptions.highlight);
  if (!editorOptions.monospace)
    nodes.editorStack.style.setProperty("--editor-font-family", "inherit");
  applyWorkspaceFontSize(nodes, readStored(EDITOR_FONT_SIZE_KEY));
  applyWorkspaceTheme(nodes, readStored(EDITOR_THEME_KEY));
  applyWorkspaceWrap(nodes, readStored(EDITOR_WRAP_KEY));
  if (problem) {
    renderProblem();
    initializeLanguages();
  } else {
    nodes.title.textContent = "Strict Interview";
    nodes.meta.textContent = "Assigned after media preflight";
    nodes.editor.disabled = true;
    nodes.run.disabled = true;
    nodes.end.disabled = true;
    // The problem arrives with the token, so the token's language is chosen
    // from what any problem runs. Only C needs a judge, and it is withheld.
    applyLanguages(null);
    state.language = startingLanguage();
    nodes.languageSelect.value = state.language;
    nodes.preflightLanguage.value = state.language;
  }
  bindEvents();
  document.querySelector("#audio-step-language").hidden = whiteboard;
  if (whiteboard) initWhiteboard();
  else {
    document.querySelector("#example-board").hidden = !exampleDrawingEnabled;
    if (exampleDrawingEnabled) {
      drawingTurn = createDrawingTurn({
        windowMs: () => state.turnWindowMs,
        blocked: () =>
          !canTakeTurnAction() ||
          frameworkRound !== "coding" ||
          state.candidateThinking ||
          state.agentSpeaking ||
          state.agentThinking,
        paint: paintDrawingTurnProgress,
        flush: () => exampleBoard.flush(),
        yieldTurn: () => publish(topics.control, drawingTurnPayload()),
      });
      exampleBoard = mountExampleBoard(
        document.querySelector("#example-board"),
        {
          locked: () =>
            !board.ready ||
            state.phase !== "live" ||
            frameworkRound !== "coding",
          publish: async (blob, strokes) =>
            publishBoard(
              await boardBytes(blob),
              { strokes, captured: captureBoard() },
              "",
            ),
          connected: () => Boolean(state.room && state.connected),
          turnActivity: () => drawingTurn.activity(),
          cancelTurn: () => drawingTurn.reset(),
          onExpandedChange: () => {
            // Shrink restores scroll as soon as this returns. Measure the
            // drawer with the panel back at its full height.
            fitJimStage();
            paintDrawer();
          },
          activity: () => {
            if (state.room && state.connected)
              void sendData(topics.control, drawingActivityPayload()).catch(
                () => {},
              );
          },
          record: (ops) => {
            for (const batch of boardOpBatches(ops))
              recordReplay("board", { ops: batch, surface: "example" });
          },
        },
      );
      setWorkspaceResultsOpen(nodes, false);
      nodes.editorPanel.dataset.exampleDrawing = "true";
      nodes.testDrawerResizer.classList.remove(
        "splitter",
        "test-drawer-resizer",
      );
      nodes.testDrawerResizer.classList.add("drawer-resizer");
      nodes.testDrawerResizer.setAttribute(
        "aria-label",
        "Resize drawing and test panel",
      );
      const paintDrawer = mountInterviewDrawer(nodes.editorPanel);
    }
  }
  const placeJimStage = placeJimStageBelowToolbar(
    whiteboard ? nodes.boardToolbar : nodes.editorToolbar,
  );
  const refreshSidebar = attachSplitter({
    handle: nodes.sidebarResizer,
    pane: nodes.sidebar,
    axis: "x",
    target: nodes.shell,
    property: "--sidebar-width",
    storageKey: SIDEBAR_WIDTH_KEY,
    bounds: sidebarBounds,
    // A gutter can shrink the default track while the editor stays at 30rem.
    resizeTargets: [nodes.shell],
  });
  if (!exampleDrawingEnabled) {
    const refreshDrawer = attachSplitter({
      handle: nodes.testDrawerResizer,
      pane: nodes.testDrawer,
      axis: "y",
      side: "after",
      target: nodes.editorPanel,
      property: "--test-drawer-height",
      storageKey: TEST_DRAWER_HEIGHT_KEY,
      bounds: testDrawerBounds,
      resizeTargets: [
        nodes.editorStack,
        nodes.editorToolbar,
        nodes.compileDisclosure,
      ],
    });
    // Closing Results hides the divider even when the editor stays at
    // its minimum height and none of the resize targets changes size.
    new MutationObserver(refreshDrawer).observe(nodes.resultsBody, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }
  const fitJimStage = compactJimStageBesideNarrowPanel(
    whiteboard ? nodes.boardPanel : nodes.editorPanel,
    placeJimStage,
    refreshSidebar,
  );
  // Sign in before requesting media or prefetching the selected model.
  if (await signInRequired()) return;
  const liveKitSdkReady = loadLiveKitBrowserSdk();
  const preflight = await runAudioCheck();
  state.interviewerAvatar = preflight.interviewerAvatar;
  // Recording setup can outlive a resize after preflight stopped observing.
  // Release before committing so preflight can still dispose its model.
  if (!avatarDisplayable()) stopPreloadAvatar();
  startAvatar(state.interviewerAvatar);
  state.localUserStream = preflight.userStream;
  // Before the room, so nothing downstream ever sees the camera: the publisher,
  // the watchers and the heartbeat all read the stream, and handing them a
  // track that is about to vanish is what made this a special case everywhere.
  const presenting = nodes.meetPresentation.checked && !preflight.cameraSkipped;
  if (presenting) releaseCameraToPresenter(preflight.userStream);
  // After the release, so a camera handed to Meet is simply absent here too.
  if (nodes.screenRecording.checked) {
    detachSelfView = attachSelfView(nodes.selfView, preflight.userStream);
  }
  // Now that the preflight holds a grant, the browser reports real device ids
  // and labels. Before this point the list is empty or a blank placeholder.
  void refreshAudioOutputs();
  // Arms the idle timer for the "Listening..." placeholder too, so the corner
  // is clear by the time the candidate is actually working rather than holding
  // a caption nobody said.
  showCaptions();
  if (strict) nodes.end.disabled = true;
  if (!strict) {
    state.workStarted = true;
    updateBeforeUnloadGuard();
  }
  const startup = await connect(preflight, presenting, liveKitSdkReady);
  if (state.phase !== "live") return;
  nodes.end.disabled = strict && !startup;
  if (!startup) return;
  publishCode();
  state.endsAt = startup.startedAt + durationMin * 60 * 1000;
  // Strict editing waits for readiness: work done while Gemini stays silent
  // would be untimed. The deadline arms the leave warning.
  if (strict) {
    if (!whiteboard) nodes.editor.disabled = false;
    updateRunAvailability();
  }
  updateBeforeUnloadGuard();
  tickTimer();
  setInterval(tickTimer, 1000);
}

function renderRuntimeConfig() {
  nodes.run.hidden = !editorOptions.execution;
  nodes.testDrawerResizer.hidden = !editorOptions.execution;
  nodes.testDrawer.hidden = !editorOptions.execution;
  // No origin literal here: /runtime-config.js supplies it, and the server is
  // the only place that may name it, because the same value builds the CSP.
  nodes.compileDisclosure.textContent = !editorOptions.execution
    ? "Code execution is disabled. Verify your code by walking through cases by hand."
    : compiledTestsEnabled()
      ? "C, C++ and Java runs are sent to Compiler Explorer."
      : "C, C++ and Java test runs are disabled by this server.";
}

// Programmatic edits publish through input without being recorded twice.
let applyingProgrammaticEdit = false;

function finishEditorComposition() {
  clearTimeout(compositionTimer);
  compositionTimer = null;
  if (!editorComposition) return;
  const before = editorComposition;
  editorComposition = null;
  observedEditor = editorSnapshot(nodes.editor);
  editorHistory.record(before, observedEditor);
  pendingEditorEdit = null;
}

function finishEditorDrag() {
  if (!editorDrag) return;
  const before = editorDrag.before;
  editorDrag = null;
  observedEditor = editorSnapshot(nodes.editor);
  // A native move produces deleteByDrag and insertFromDrop inputs. They are
  // one user action, including when the destination is in the same textarea.
  editorHistory.record(before, observedEditor);
  pendingEditorEdit = null;
}

function restoreEditorHistory(redo, repair = false) {
  if (nodes.editor.disabled || nodes.editor.readOnly) return;
  finishEditorDrag();
  finishEditorComposition();
  pendingEditorEdit = null;
  const snapshot = redo ? editorHistory.redo() : editorHistory.undo();
  // Even at a history boundary, repair an input-only native undo notification.
  const target = snapshot || (repair ? observedEditor : null);
  if (!target) return;
  nodes.editor.value = target.value;
  nodes.editor.setSelectionRange(target.start, target.end, target.direction);
  observedEditor = editorSnapshot(nodes.editor);
  replayingEditorHistory = true;
  try {
    nodes.editor.dispatchEvent(new Event("input", { bubbles: true }));
  } finally {
    replayingEditorHistory = false;
  }
}

// Page history owns programmatic edits too. Assign the complete buffer and
// selection, then use the usual input path for overlays, replay and code_update.
function applyEditorEdit(next) {
  finishEditorDrag();
  finishEditorComposition();
  const editor = nodes.editor;
  const before = editorSnapshot(editor);
  pendingEditorEdit = null;
  editorHistory.breakGroup();
  const direction = next.start === next.end ? "none" : before.direction;
  if (next.value !== before.value) editor.value = next.value;
  editor.setSelectionRange(next.start, next.end, direction);
  observedEditor = editorSnapshot(editor);
  editorHistory.record(before, observedEditor);
  if (next.value === before.value) return;
  applyingProgrammaticEdit = true;
  try {
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  } finally {
    applyingProgrammaticEdit = false;
  }
}

function renderJimVolume() {
  if (!jimVolume.supported && document.activeElement === nodes.jimVolumeRange)
    nodes.jimMute.focus({ preventScroll: true });
  nodes.jimVolumeRow.hidden = !jimVolume.supported;
  nodes.jimVolumeUnsupported.hidden = jimVolume.supported;
  nodes.jimVolumeRange.value = jimVolume.muted ? "0" : String(jimVolume.level);
  nodes.jimVolumeValue.textContent = `${nodes.jimVolumeRange.value}%`;
  nodes.jimVolumeRange.setAttribute(
    "aria-valuetext",
    jimVolume.muted ? "Muted" : `${jimVolume.level}%`,
  );
  nodes.jimMute.setAttribute("aria-pressed", String(jimVolume.muted));
  nodes.jimMutedIndicator.hidden = !jimVolume.muted;
}

function clearRestoreStatus() {
  nodes.restoreStatus.textContent = "";
}

// A live region needs a change to announce the same message twice. Wait for
// the clear to be seen, and refuse a message made stale by an edit or lock.
function announceRestore(message, stillTrue) {
  requestAnimationFrame(() => {
    if (nodes.restoreStatus.textContent === "" && stillTrue())
      nodes.restoreStatus.textContent = message;
  });
}

/// Whether the code may no longer be changed, by a control or by typing.
function editorLocked() {
  return codingClosed() || nodes.editor.disabled || nodes.editor.readOnly;
}

// Restoring is one ordinary, undoable edit in the current language.
function restoreStarter() {
  clearRestoreStatus();
  clearFormatStatus();
  const starter = problem?.starterCode[state.language];
  if (editorLocked() || starter === undefined) return;
  if (nodes.editor.value === starter) {
    editorEdits += 1;
    editorHistory.markStarter();
    announceRestore(
      "The code is already the starter code.",
      () =>
        !nodes.restoreStarter.disabled &&
        nodes.editor.value === problem.starterCode[state.language],
    );
    return;
  }
  nodes.editor.focus();
  applyEditorEdit({ value: starter, start: 0, end: 0 });
  // The starter's width describes the buffer again, whatever was formatted.
  editorHistory.markStarter();
  nodes.restoreStatus.textContent =
    "Restored the starter code. Ctrl+Z (Cmd+Z on a Mac) undoes this, including after switching languages.";
}

function clearFormatStatus() {
  nodes.formatStatus.classList.remove("held");
  nodes.formatStatus.textContent = "";
}

// Takes a result out of the status line but keeps its row, so the editor does
// not move under the caret. Emptied rather than replaced with a space: the
// line is a live region, which reads text it gains and not text it loses.
function quietFormatStatus() {
  if (!nodes.formatStatus.textContent) return;
  nodes.formatStatus.classList.add("held");
  nodes.formatStatus.textContent = "";
}

// Written a frame after the clear, as announceRestore is, so the same message
// twice is still announced twice, and only while the buffer is still the one
// the message is about and formatting still applies: a lock in between (the
// behavioral round, the end of coding) has already cleared the line, and a
// background tab runs no frame until the candidate comes back.
function announceFormat(message, code) {
  // Both formatting tabs pass formatAvailable, so a switch in between is
  // caught by the count, not by the check.
  const tab = tabSwitches;
  requestAnimationFrame(() => {
    if (tab === tabSwitches && formatAvailable() && nodes.editor.value === code)
      nodes.formatStatus.textContent = message;
  });
}

function formatAvailable() {
  return (
    (state.language === "javascript" || state.language === "python") &&
    !editorLocked()
  );
}

/// The Format button, and Shift+Alt+F for JavaScript only. Answers whether
/// formatting applies, so the editor takes the chord only then.
///
/// Formatting is asynchronous, the first call loading its formatter, and a
/// result is written only over the buffer it was made from: an edit (even one
/// undone, whose redo the result would otherwise discard), a tab switch (even
/// one back to this tab), a Restore, a composition or the end of coding in
/// the meantime drops it, and a caret moved in the meantime formats JavaScript
/// again from where the caret is now, since Prettier maps the caret and Ruff
/// does not. So a second press needs no queue: whichever result still fits the
/// buffer lands, and the other is dropped. A failure leaves the buffer, the
/// selection and the history as they were.
function formatCode(repeat = false) {
  if (!formatAvailable()) return false;
  // A held chord formats once.
  if (repeat) return true;
  quietFormatStatus();
  formatsPending += 1;
  nodes.formatButton.classList.add("busy");
  const tab = tabSwitches;
  const edits = editorEdits;
  const before = editorSnapshot(nodes.editor);
  const formatter =
    state.language === "python" ? formatPython : formatJavaScript;
  void formatter(before.value, before.start, indentUnit).then((result) => {
    // A tab switch already cleared the count this format was part of.
    if (tab === tabSwitches) {
      formatsPending -= 1;
      if (!formatsPending) nodes.formatButton.classList.remove("busy");
    }
    const now = editorSnapshot(nodes.editor);
    if (
      tab !== tabSwitches ||
      edits !== editorEdits ||
      !formatAvailable() ||
      editorComposition ||
      now.value !== before.value
    )
      return;
    // Only Prettier maps the caret, so only its result is made again from
    // where the caret is now. A failure is said whatever the caret did.
    if (
      result.ok &&
      state.language === "javascript" &&
      (now.start !== before.start || now.end !== before.end)
    ) {
      formatCode();
      return;
    }
    if (!result.ok)
      announceFormat(
        `Formatting failed: ${result.message}. The code was not changed.`,
        before.value,
      );
    else if (result.value === before.value) {
      // Nothing to change says the buffer is already at the lobby's width.
      editorHistory.markFormatted();
      announceFormat("The code is already formatted.", before.value);
    } else {
      applyEditorEdit({
        value: result.value,
        start: result.cursor,
        end: result.cursor,
      });
      editorHistory.markFormatted();
      announceFormat(
        `Formatted the code. ${mac ? "Cmd+Z" : "Ctrl+Z"} undoes this.`,
        result.value,
      );
    }
  });
  return true;
}

function formatJavaScriptShortcut(repeat = false) {
  if (state.language !== "javascript") return false;
  return formatCode(repeat);
}

function renderFormatButton() {
  const [label, title] = FORMAT_BUTTONS[state.language] ?? FORMAT_BUTTONS.other;
  nodes.formatButton.textContent = label;
  nodes.formatButton.title = title;
}

function renderEditorShortcuts() {
  const shortcuts = ["Alt+/", mac ? "Meta+F" : "Control+F"];
  if (state.language === "javascript") shortcuts.push("Shift+Alt+F");
  nodes.editor.setAttribute("aria-keyshortcuts", shortcuts.join(" "));
}

function bindEvents() {
  nodes.jimVolumeRange.addEventListener("input", () =>
    jimVolume.setVolume(Number(nodes.jimVolumeRange.value)),
  );
  nodes.jimMute.addEventListener("click", () => jimVolume.toggleMute());
  nodes.jimVolumeReset.addEventListener("click", () => jimVolume.reset());
  renderJimVolume();
  // A URL that names no length gets the server's default, so the plan waits for
  // `/api/session` rather than show 45 minutes and then jump to the real one.
  if (namedDuration) renderRoundPlan();
  else
    void sessionPromise.then((session) => {
      applyGrantedDuration(session?.defaultDurationMin);
      renderRoundPlan();
    });
  nodes.problemTab.addEventListener("click", () => selectTab("problem"));
  nodes.transcriptTab.addEventListener("click", () => selectTab("transcript"));
  nodes.mic.addEventListener("click", toggleMicrophone);
  nodes.thinking.addEventListener("click", toggleThinking);
  nodes.yieldTurn.addEventListener("click", yieldTurn);
  nodes.turnRing.addEventListener("click", yieldTurn);
  document.addEventListener("keydown", onTurnKey);
  nodes.end.addEventListener("click", () => endInterview("candidate_ended"));
  nodes.withdrawConsent.addEventListener("click", withdrawRecordingConsent);
  // The wait's copy, over the sidebar while the report is written.
  nodes.endingWithdrawConsent.addEventListener(
    "click",
    withdrawRecordingConsent,
  );
  nodes.retryReport.addEventListener("click", () => reportRecovery.retry());
  nodes.skipReport.addEventListener("click", () => void skipReport());
  nodes.forceReport.addEventListener("click", showReport);
  nodes.leaveRoom.addEventListener("click", () => void leaveRoom());
  nodes.candidateCaseAdd.addEventListener("click", () => {
    if (state.candidateCaseEdit) {
      void saveCandidateCaseEdit();
    } else {
      void addCandidateCase();
    }
  });

  nodes.candidateCaseCancel.addEventListener("click", () => {
    if (state.candidateCaseEdit?.saving) return;
    cancelCandidateCaseEdit();
  });

  nodes.candidateCaseUndo.addEventListener("click", undoCandidateCaseRemoval);

  nodes.candidateCaseList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-edit-case]");
    if (!button || button.disabled) return;
    startCandidateCaseEdit(Number(button.dataset.editCase));
  });
  // One delegated listener for the whole list, registered once here rather
  // than in renderCandidateCases: the list element survives every render, so
  // registering there would stack a handler per render and one click would
  // remove several cases. A removal re-renders synchronously, which puts the
  // next case's Remove button under the pointer already armed, so a removal
  // click arriving before the next animation frame is ignored -- an
  // accidental double-click must not delete two cases with only one undo.
  let removeCaseArmed = true;
  nodes.candidateCaseList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-case]");
    if (!button || !removeCaseArmed) return;
    removeCaseArmed = false;
    requestAnimationFrame(() => {
      removeCaseArmed = true;
    });
    removeCandidateCase(Number(button.dataset.removeCase));
  });
  if (problem) void initializeCandidateCases();
  for (const select of [nodes.meetOutputSelect, nodes.preflightOutput]) {
    select.addEventListener("change", () => {
      void applyAudioOutput(select.value);
    });
  }
  nodes.micInputSelect.addEventListener("change", () => {
    void microphoneSwitch().switchTo(
      nodes.micInputSelect.value,
      "chosen",
      null,
      soleGroupOf(nodes.micInputSelect),
    );
  });
  // The checkbox is the only copy of this answer. A mirrored state field had to
  // be written in two places and read in four, and the one reader that forgot
  // it published a wrong camera status for the whole interview.
  // Never while the server records: the recording waits for the camera this
  // hands away, so it would not start.
  document.querySelector("#audio-step-meet").hidden = recordingEnabled;
  nodes.meetPresentation.checked =
    !recordingEnabled && readStored(MEET_PRESENTATION_KEY) === "1";
  nodes.meetPresentation.addEventListener("change", () => {
    writeStored(
      MEET_PRESENTATION_KEY,
      nodes.meetPresentation.checked ? "1" : "0",
    );
  });
  nodes.screenRecording.checked = readStored(SELF_VIEW_KEY) === "1";
  nodes.screenRecording.addEventListener("change", () => {
    writeStored(SELF_VIEW_KEY, nodes.screenRecording.checked ? "1" : "0");
  });
  nodes.hideExamples.addEventListener("change", () => {
    writeStored(HIDE_EXAMPLES_KEY, nodes.hideExamples.checked ? "1" : "0");
    renderProblem();
    renderCandidateCasePlaceholder();
  });
  // Device labels and ids stay blank until a getUserMedia grant, so the list
  // built at load is stale by the time anyone opens the panel.
  nodes.meetMode.addEventListener("toggle", () => {
    if (nodes.meetMode.open) void refreshAudioOutputs();
  });
  navigator.mediaDevices?.addEventListener?.("devicechange", () => {
    void refreshAudioOutputs();
    void refreshAudioInputs();
    retryMicrophone();
  });
  nodes.resultsToggle.addEventListener("click", () =>
    setWorkspaceResultsOpen(nodes, nodes.resultsBody.hidden),
  );
  nodes.hidePassedTests.addEventListener("change", () => {
    if (
      state.runningTests ||
      !state.latestSummary ||
      nodes.resultsFilter.hidden
    )
      return;
    renderResults(state.latestSummary, true);
  });
  nodes.resultsContent.addEventListener("click", (event) => {
    const location = event.target.closest("[data-diagnostic-line]");
    if (location) navigateToDiagnostic(location);
  });
  for (const menu of [nodes.languageSelect, nodes.preflightLanguage])
    menu.addEventListener("focus", retryJudge);
  nodes.languageSelect.addEventListener("change", () =>
    chooseLanguage(nodes.languageSelect.value),
  );
  // The editor tab chosen before joining, so the interview opens in it.
  nodes.preflightLanguage.addEventListener("change", () =>
    chooseLanguage(nodes.preflightLanguage.value),
  );
  for (const [button, step] of [
    [nodes.editorFontSmaller, -1],
    [nodes.editorFontLarger, 1],
  ]) {
    button.addEventListener("click", () => {
      const index = EDITOR_FONT_SIZES.indexOf(editorFontSize()) + step;
      const size = EDITOR_FONT_SIZES[index];
      if (!size) return;
      applyWorkspaceFontSize(nodes, size);
      // The default is stored as no preference, so a later change of default
      // reaches whoever never moved off it.
      writeStored(
        EDITOR_FONT_SIZE_KEY,
        size === DEFAULT_EDITOR_FONT_SIZE ? "" : size,
      );
    });
  }
  nodes.restoreStarter.addEventListener("click", restoreStarter);

  nodes.editorThemeToggle.addEventListener("click", () => {
    // Off the effective theme, not the attribute: with no explicit choice
    // yet, dataset.theme is unset while the editor can already be light from
    // the CSS media query, and comparing the attribute directly would toggle
    // back to the theme already on screen.
    const current = resolveWorkspaceTheme(nodes.editorStack.dataset.theme);
    const theme = current === "light" ? "dark" : "light";
    applyWorkspaceTheme(nodes, theme);
    writeStored(EDITOR_THEME_KEY, theme);
  });
  nodes.editorWrapToggle.addEventListener("click", () => {
    const on = !nodes.editorStack.classList.contains("wrap");
    applyWorkspaceWrap(nodes, on ? "1" : "0");
    syncWorkspaceScroll(nodes);
    writeStored(EDITOR_WRAP_KEY, on ? "1" : "0");
  });
  // Back to the editor first, as Restore does: the caret the formatter maps
  // is the editor's, and the candidate goes on typing there.
  nodes.formatButton.addEventListener("click", () => {
    nodes.editor.focus();
    formatCode();
  });
  // The CSS media query repaints the editor itself on a system theme change
  // with no reload, but aria-pressed is JS state and would otherwise go
  // stale until the next click. Re-applying with the current attribute is a
  // no-op under an explicit choice, since that already overrides the system
  // theme, and only moves aria-pressed when there was none.
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () =>
    applyWorkspaceTheme(nodes, nodes.editorStack.dataset.theme),
  );
  const workspace = mountWorkspace({
    nodes,
    controller: {
      get editorDrag() {
        return editorDrag;
      },
      set editorDrag(value) {
        editorDrag = value;
      },
      get observedEditor() {
        return observedEditor;
      },
      set observedEditor(value) {
        observedEditor = value;
      },
      get editorComposition() {
        return editorComposition;
      },
      set editorComposition(value) {
        editorComposition = value;
      },
      get compositionTimer() {
        return compositionTimer;
      },
      set compositionTimer(value) {
        compositionTimer = value;
      },
      get pendingEditorEdit() {
        return pendingEditorEdit;
      },
      set pendingEditorEdit(value) {
        pendingEditorEdit = value;
      },
      get applyingProgrammaticEdit() {
        return applyingProgrammaticEdit;
      },
      set applyingProgrammaticEdit(value) {
        applyingProgrammaticEdit = value;
      },
      get replayingEditorHistory() {
        return replayingEditorHistory;
      },
      set replayingEditorHistory(value) {
        replayingEditorHistory = value;
      },
      finishEditorComposition,
      editorHistory,
      finishEditorDrag,
      scheduleEditorPaint,
      paintEditor,
      restoreEditorHistory,
      applyEditorEdit,
      editorOptions,
      mac,
      testPanel: {
        // An expanded Example drawing covers the drawer the results land in,
        // so it gives the drawer back first, or nothing runs.
        run: () => {
          if (!state.runningTests && exampleBoard?.shrink() !== false)
            activeRun = runTests();
        },
        execution: () => editorOptions.execution,
        closed: codingClosed,
      },
      get language() {
        return state.language;
      },
      onEdit: workspaceEdited,
      indentFor,
      formatCode: formatJavaScriptShortcut,
      openFind: () => editorFind.open(),
    },
  });
  editorFind = mountEditorFind(nodes, {
    applyEdit: applyEditorEdit,
    restoreHistory: restoreEditorHistory,
    locked: editorLocked,
    mac,
  });
  editorCompletion = mountEditorCompletion(
    nodes.editor,
    document.querySelector("#editor-completions"),
    document.querySelector("#editor-completion-status"),
    applyEditorEdit,
    workspace.resetTabExit,
  );
  nodes.report.addEventListener("click", (event) => {
    const practiceButton = event.target.closest("[data-practice-focus]");
    if (practiceButton) {
      void leaveRoom(practiceButton);
      return;
    }
    if (event.target.closest("#done"))
      void leaveRoom(null, reportLobbyDestination);
    if (event.target.closest("#download-report")) void downloadReport();
  });
  // Typing, applyEditorEdit and restoreEditorHistory all end in an input event,
  // so this sees every change to the buffer, an undo among them.
  nodes.editor.addEventListener("input", () => {
    editorEdits += 1;
    clearRestoreStatus();
    // A failure still says where to look while the candidate fixes the code.
    // The other results describe the buffer as it was, and after typing one
    // undo no longer takes the format back, so they go. The hint changes, not
    // the undo: a format is one step in editorHistory like any other edit, and
    // Ctrl+Z takes back one step, so typing after it is undone first.
    if (!nodes.formatStatus.textContent.startsWith("Formatting failed"))
      quietFormatStatus();
  });
}

function workspaceEdited() {
  languageChoiceCommitted = true;
  // Only a changed code buffer counts as the candidate's response.
  if (nodes.editor.value !== state.codeByLanguage[state.language]) {
    dismissCaptions();
  }
  drawingTurn?.reset();
  // Before the buffer below is taken, because this sends the tab as it
  // arrived. Typing inside the switch's own debounce window cancels it
  // otherwise, and the single packet that survives carries the switch and the
  // typing together: the agent reads a packet that changes the language as
  // the tab arriving with its starter, which is nobody's work, so the first
  // thing typed into a freshly picked tab was filed as part of the template
  // and became the buffer every later edit was measured against.
  //
  // Only a keystroke flushes it, so clicking through three tabs still
  // coalesces into one packet. The click that gets a confirmation spoken is
  // the one the candidate stayed on.
  flushPendingLanguagePublish();
  state.codeByLanguage[state.language] = nodes.editor.value;
  scheduleEditorPaint();
  clearTimeout(codePublishTimer);
  // The flush itself, not a copy of its publish. The copy sent the edit and
  // left it out of the editor replay, so only an edit some flush overtook
  // inside its window was ever recorded, and a recording showed the starter
  // beside test results for a buffer it never contained.
  codePublishTimer = setTimeout(
    flushPendingEditorPublish,
    CODE_PUBLISH_DEBOUNCE_MS,
  );
}

/// True when nobody is signed in, in which case the candidate is sent back to
/// the lobby to sign in before a LiveKit token can be minted.
async function signInRequired() {
  const session = await sessionPromise;
  // Offline practice still works; the token request is the real gate.
  if (
    !session ||
    session.signedIn ||
    (!strict && (!session.loginRequired || session.guestModeAvailable))
  )
    return false;
  nodes.audioCheck.hidden = true;
  nodes.agentState.textContent = "Sign in required";
  addTranscript(
    "interviewer",
    "Enter your GitHub username in the lobby to start an interview.",
    true,
  );
  window.location.replace(LOBBY_PATH);
  return true;
}

/// Writes a node's words only when they change. A caller that runs every frame
/// would otherwise have a screen reader read a status out again and again.
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/// The preflight's readiness, on the page.
///
/// Out of `refresh` because none of it is a decision: every line here is one
/// signal of `mediaReadiness` written to the one node that shows it, and the
/// decisions that surround it -- which hint outranks the status, when focus
/// moves on -- were hard to find among nine assignments that never branch.
function paintPreflight(state, hint) {
  setText(nodes.audioStatus, hint || state.message);
  setText(
    nodes.audioOutputState,
    state.steps.output ? "Confirmed" : "Confirm your audio",
  );
  setText(
    nodes.cameraState,
    state.cameraSkipped
      ? `Not used (${state.cameraSkipReason}).`
      : state.steps.camera
        ? "Ready"
        : "grant access and keep video on.",
  );
  nodes.audioStatus.classList.toggle(
    "critical",
    ["mic-error", "camera-error", "face-error", "browser"].includes(
      state.blocker,
    ),
  );
  nodes.audioStepOutput.classList.toggle("done", state.steps.output);
  nodes.audioStepMic.classList.toggle("done", state.steps.mic);
  nodes.audioStepCamera.classList.toggle("done", state.steps.camera);
  nodes.audioHeard.disabled = state.steps.output;
  setText(nodes.audioHeard, state.steps.output ? "Confirmed" : "I heard it");
}

/// Resolves once the candidate has proven output, microphone, and camera.
/// Confirming output supplies the user gesture browsers require before
/// the interviewer's voice plays, whether the candidate heard tone or speech.
function runAudioCheck() {
  return new Promise((resolve) => {
    const prefetchAvatar = () => {
      if (nodes.interviewerAvatar.disabled) return;
      if (avatarDisplayable()) preloadAvatar(nodes.interviewerAvatar.value);
      else stopPreloadAvatar();
    };
    nodes.interviewerAvatar.addEventListener("change", prefetchAvatar);
    let stopAvatarDisplay = observeAvatarDisplay(prefetchAvatar);
    // Setup makes the sidebar inert, so recording notices belong in its dialog.
    const recordingStatus = nodes.localRecording.querySelector(
      "[data-local-status]",
    );
    nodes.audioStatus.after(recordingStatus);
    const mediaDevices = navigator.mediaDevices;
    const browserSupported = Boolean(mediaDevices?.getUserMedia);
    const setupExit = strict ? new AbortController() : null;
    let outputConfirmed = false;
    let advanced = false;
    let joining = false;
    let cameraSkipped = false;
    let cameraSkipReason = null;

    // Built before anything reads it: `refresh` runs on the first frame and
    // asks the pool what the devices are doing.
    const pool = createDevicePool({
      mediaDevices,
      isFinished: () => finished,
      onChange: () => refresh(),
    });
    // Derived, not stored. This was a `let` written inside `sampleReadiness`
    // and read from the face check, so whether the camera worked depended on
    // who had run most recently.
    const cameraReady = () => videoTrackReady(pool.trackOf("video"));

    let previewTrack = null;

    const hideCameraPreview = () => {
      nodes.cameraPreviewContainer.hidden = true;
      nodes.cameraPreview.pause();
      nodes.cameraPreview.srcObject = null;
    };

    const stopCameraPreview = () => {
      if (previewTrack) {
        previewTrack.removeEventListener("mute", updateCameraPreview);
        previewTrack.removeEventListener("unmute", updateCameraPreview);
        previewTrack = null;
      }
      hideCameraPreview();
    };

    const updateCameraPreview = () => {
      const track = pool.trackOf("video");
      if (!videoTrackReady(track) || finished) return hideCameraPreview();

      const video = nodes.cameraPreview;

      if (video.srcObject?.getVideoTracks()[0] !== track) {
        video.srcObject = new MediaStream([track]);
      }

      nodes.cameraPreviewContainer.hidden = false;
      void video.play().catch(() => {});
    };

    const startCameraPreview = () => {
      const track = pool.trackOf("video");
      if (!track || finished) return;

      stopCameraPreview();

      previewTrack = track;
      track.addEventListener("mute", updateCameraPreview);
      track.addEventListener("unmute", updateCameraPreview);

      updateCameraPreview();
    };

    const faceCheck = createFaceCheck({
      video: nodes.cameraIntegrityVideo,
      trackOf: () => pool.trackOf("video"),
      isReady: cameraReady,
      isFinished: () => finished,
      createDetector: createFacePresenceDetector,
      verdictOf: facePresenceVerdict,
      onVerdict: () => refresh(),
    });
    const meter = createMicMeter({
      pool,
      isFinished: () => finished,
      startMeter: startMediaMeter,
      // The bar is the page's, not the meter's: the module is kept free of
      // nodes so it can run against a fake meter in a test.
      onLevel: (level) => {
        nodes.audioMeterFill.style.width = `${Math.min(100, Math.round(level * 300))}%`;
        refresh();
      },
      onFailure: () => {
        // The hint outranks the status line on every frame, so a stale one
        // would leave the bar red and still reading "play the test tone".
        hint = null;
        refresh();
      },
    });
    let context = null;
    let hint = null;
    let hintUntil = 0;
    let finished = false;
    const microphoneSelector = createAudioInput({
      mediaDevices,
      pool,
      select: nodes.preflightInput,
      note: nodes.preflightInputNote,
      isFinished: () => finished,
    });
    let playbackRequest = 0;
    let playbackRouting = Promise.resolve();
    const outputChanged = () => {
      if (finished) return;
      playbackRequest += 1;
      outputConfirmed = false;
      nodes.audioTestVoice.pause();
      refresh();
    };
    nodes.preflightOutput.addEventListener("outputchange", outputChanged);
    // A stale setSinkId can change the sink even when its caller never plays.
    // Keep routing ordered, including when the selection returns to the same id.
    const routeTestOutput = (target, outputId, request) => {
      const routing = playbackRouting.then(async () => {
        if (finished || request !== playbackRequest) return false;
        if (typeof target.setSinkId === "function") {
          if (target.sinkId !== outputId) await target.setSinkId(outputId);
        } else if (outputId) {
          throw new Error("Output selection is unavailable");
        }
        return !finished && request === playbackRequest;
      });
      playbackRouting = routing.catch(() => {});
      return routing;
    };
    // Set once, because refresh() runs on every animation frame: the
    // candidate is the only reliable output sensor, so confirming is
    // accepted whenever they click rather than gated on tone timing.
    nodes.audioHeard.removeAttribute("aria-disabled");
    nodes.audioHeard.classList.remove("waiting");

    // Long enough to read, short enough that it cannot hide the live blocker.
    // refresh() runs on every animation frame, so the status returns by itself.
    const showHint = (text) => {
      hint = text;
      hintUntil = Date.now() + 6000;
      refresh();
    };

    const sampleReadiness = () =>
      preflightReadiness({
        pool,
        browserSupported,
        outputConfirmed,
        micPeak: meter.peak,
        faceCheck,
        cameraSkipped,
        recordingEnabled,
      });

    const refresh = () => {
      if (finished) return;
      const state = sampleReadiness();
      if (hint && Date.now() >= hintUntil) hint = null;
      state.cameraSkipped = cameraSkipped;
      state.cameraSkipReason = cameraSkipReason;
      paintPreflight(state, hint);
      nodes.cameraSkip.hidden = recordingEnabled;
      setText(
        nodes.cameraSkip,
        cameraSkipped ? "Use camera" : "Continue without camera",
      );
      nodes.cameraNameDisclosure.hidden = cameraSkipped;
      // Consent is a separate gate from media readiness on purpose. It is not
      // a device that can be proven, it is an answer, and folding it into
      // `mediaReadiness` would put a legal question inside the function that
      // decides whether a microphone works.
      const ready = state.ready && consentGiven() && !joining;
      nodes.audioJoin.disabled = !ready;
      nodes.localRecordingJoin.disabled = !ready;

      // refresh() runs on every animation frame from the meter, so hand over
      // once on the transition rather than stealing focus continuously. The
      // button the candidate just used is now disabled, so focus would
      // otherwise fall back to the document body.
      if (ready && !advanced) {
        advanced = true;
        nodes.audioJoin.classList.add("ready");
        nodes.audioJoin.focus();
      } else if (!ready && advanced) {
        advanced = false;
        nodes.audioJoin.classList.remove("ready");
      }
    };

    // `finished` is also what makes the pool stop a grant that lands later,
    // so a request still pending when this runs never lights the camera.
    const stopChecks = () => {
      finished = true;
      stopAvatarDisplay();
      nodes.interviewerAvatar.removeEventListener("change", prefetchAvatar);
      nodes.localRecording.append(recordingStatus);
      microphoneSelector.close();
      playbackRequest += 1;
      nodes.preflightOutput.removeEventListener("outputchange", outputChanged);
      nodes.audioTestVoice.pause();
      nodes.audioTestVoice.currentTime = 0;
      meter.stop();
      pool.cancelRetry();
      faceCheck.close();
      stopCameraPreview();
      void context?.close().catch(() => {});
    };

    const finish = async (recordLocally = false) => {
      if (finished || joining || !sampleReadiness().ready) return;
      joining = true;
      const interviewerAvatar = nodes.interviewerAvatar.value;
      nodes.interviewerAvatar.disabled = true;
      stopAvatarDisplay();
      refresh();
      if (recordLocally) {
        state.localUserStream = pool.stream;
        const started = await localRecording.start();
        if (finished) return;
        if (!started || !sampleReadiness().ready) {
          await localRecording.stop({ discard: true });
          if (finished) return;
          joining = false;
          nodes.interviewerAvatar.disabled = false;
          stopAvatarDisplay = observeAvatarDisplay(prefetchAvatar);
          refresh();
          return;
        }
      }
      stopChecks();
      if (setupExit) {
        // Strict cannot end an interview before it starts. Keep Back to lobby
        // available until the SDK wait finishes.
        for (const control of nodes.audioCheck.querySelectorAll(
          "button, input, select",
        )) {
          control.disabled = control !== nodes.audioLeave;
        }
        nodes.audioStatus.textContent = "Connecting to the interview...";
        nodes.audioLeave.focus({ preventScroll: true });
      } else {
        nodes.audioCheck.hidden = true;
      }
      resolve({
        startedAt: Date.now(),
        userStream: pool.stream,
        cameraSkipped,
        cameraSkipReason,
        interviewerAvatar,
        leaveSignal: setupExit?.signal,
      });
    };

    // Release devices on departure, including those held during the SDK wait.
    const leave = async () => {
      if (!finished) stopChecks();
      setupExit?.abort();
      stopPreflight({ userStream: pool.stream });
      stopAvatar();
      const recordingStopped = localRecording.stop({ discard: true });
      // Dispose before navigation so a late grant cannot start recording.
      localRecording.dispose();
      await recordingStopped;
      window.location.assign(LOBBY_PATH);
    };

    // Browsers keep audio blocked until a user gesture, and the tone is the
    // usual one. It is no longer the only way to confirm output, so both paths
    // run this: a candidate who clicks straight through must not reach the room
    // with the browser still refusing to play the interviewer.
    //
    // A context built inside a gesture is already running, so the common path
    // never awaits. Awaiting first is what left the confirm button disabled
    // while the tone was already audible.
    const unblockOutput = async () => {
      context ||= new AudioContext();
      if (!outputUsable(context.state)) {
        await context.resume().catch(() => {});
      }
      return outputUsable(context.state);
    };

    nodes.audioTestTone.addEventListener("click", async () => {
      const outputId = audioOutputId();
      const request = ++playbackRequest;
      nodes.audioTestVoice.pause();
      if (!(await unblockOutput())) {
        showHint("The browser is still blocking audio. Click the tone again.");
        return;
      }
      try {
        if (typeof context.setSinkId !== "function" && outputId) {
          showHint(
            "This browser cannot route the test tone. Try the test voice instead.",
          );
          return;
        }
        if (!(await routeTestOutput(context, outputId, request))) return;
      } catch {
        if (finished || request !== playbackRequest) return;
        showHint(
          "Could not use that output device. Choose another device and try again.",
        );
        return;
      }
      if (finished || request !== playbackRequest) return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 440;
      gain.gain.value = 0.1;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.4);
      hint = null;
      nodes.audioTestTone.textContent = "Play it again";
      refresh();
    });

    // Playback-side noise reduction can remove a pure tone while preserving
    // speech. A local sample needs no interview session or synthesis service,
    // and playing it says nothing about whether the candidate actually heard it.
    nodes.audioTestSpeech.addEventListener("click", async () => {
      const outputId = audioOutputId();
      const request = ++playbackRequest;
      nodes.audioTestSpeech.disabled = true;
      try {
        nodes.audioTestVoice.pause();
        nodes.audioTestVoice.currentTime = 0;
        if (nodes.audioTestVoice.error) nodes.audioTestVoice.load();
        if (!(await routeTestOutput(nodes.audioTestVoice, outputId, request)))
          return;
        await nodes.audioTestVoice.play();
        if (finished || request !== playbackRequest) return;
        nodes.audioTestSpeech.textContent = "Play speech again";
        showHint('If you hear the test voice, click "I heard it".');
      } catch (error) {
        if (
          !finished &&
          request === playbackRequest &&
          error?.name !== "AbortError"
        ) {
          showHint(
            "Could not play the test voice. Try again and check your audio settings.",
          );
        }
      } finally {
        if (!finished) nodes.audioTestSpeech.disabled = false;
      }
    });
    nodes.audioTestVoice.addEventListener("error", () => {
      if (!finished) {
        showHint(
          "Could not load the test voice. Try again and check your connection.",
        );
      }
    });

    // Bound to both events because a mouse click fires each of them and
    // pointerdown is the earliest gesture available to unblock audio, so the
    // second call is expected and returns immediately.
    const confirmOutput = () => {
      if (outputConfirmed) return;
      // Called synchronously so the AudioContext is built inside the gesture.
      void unblockOutput();
      outputConfirmed = true;
      hint = null;
      refresh();
    };
    nodes.audioHeard.addEventListener("pointerdown", confirmOutput);
    nodes.audioHeard.addEventListener("click", confirmOutput);

    nodes.audioJoin.addEventListener("click", () => void finish());
    nodes.localRecordingJoin.addEventListener("click", () => void finish(true));
    nodes.audioLeave.addEventListener("click", leave);

    nodes.cameraSkip.addEventListener("click", () => {
      if (recordingEnabled) return;
      if (cameraSkipped) {
        cameraSkipped = false;
        cameraSkipReason = null;
        pool.enable("video");
        refresh();
        return;
      }
      cameraSkipReason = cameraSkipReasonFor(pool.errorOf("video"));
      cameraSkipped = true;
      pool.disable("video");
      // Written, not just unchecked. Assigning `checked` fires no change event,
      // so the stored choice outlived the interview that cleared it and the
      // next one came back with presentation on.
      nodes.meetPresentation.checked = false;
      writeStored(MEET_PRESENTATION_KEY, "0");
      refresh();
    });

    // Shown only where the server records. A consent step on a server that
    // records nothing asks for permission nobody needs and teaches candidates
    // to click past it.
    nodes.recordingConsentStep.hidden = !recordingEnabled;
    nodes.localRecordingJoin.hidden = recordingEnabled;
    nodes.recordingConsent.addEventListener("change", refresh);

    // A live track is enough for the microphone: the meter is what proves one
    // actually carries sound, and it runs for the rest of the preflight.
    pool.configure("audio", {
      accept: (track) => Boolean(track),
      onTrack: () => {
        meter.start();
        // A grant reveals labels; failed retries must leave open menus alone
        // while the candidate chooses a different device.
        void refreshAudioOutputs({ granted: true });
        void microphoneSelector.refresh();
      },
      onLost: () => {
        meter.forget();
        nodes.audioMeterFill.style.width = "0%";
        refresh();
      },
    });
    // Granted is not working. A track that arrives already ended or muted would
    // paint the step green over a black square.
    pool.configure("video", {
      accept: (track) => videoTrackReady(track),

      onTrack: () => {
        startCameraPreview();
        void faceCheck.start();
      },

      // The pool drops an ended camera on its own now. A check still bound to
      // that track would keep judging its last frame, and `start` refuses to
      // run while one is already running, so the replacement would never be
      // watched at all.
      onLost: () => {
        stopCameraPreview();
        faceCheck.reset();
      },
    });
    pool.start();
    void microphoneSelector.refresh();
    void refreshAudioOutputs();
    refresh();
  });
}

// The SDK can load during device checks. Resolve with a readiness result so a
// failed background load is handled on Start, even if it fails before a click.
function loadLiveKitBrowserSdk() {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    const finish = (ready) => {
      script.onload = null;
      script.onerror = null;
      script.remove();
      resolve(ready);
    };
    script.onload = () =>
      finish(typeof window.LivekitClient?.Room === "function");
    script.onerror = () => finish(false);
    script.src = "/vendor/livekit-client.js";
    document.head.append(script);
  });
}

function liveKitSdkUnavailable() {
  return Object.assign(new Error("LiveKit browser SDK is unavailable."), {
    code: "livekit_sdk_unavailable",
  });
}

async function connect(preflight, presenting, liveKitSdkReady) {
  setAgentStateLabel(providerUiState("connecting").label);
  state.interviewerReadiness = createInterviewerReadiness();
  let offlineStartup = null;
  let startupFailure = null;
  let joining = false;
  const { leaveSignal } = preflight;
  const sdkWaitSignal = leaveSignal ?? state.practiceStartupEnd?.signal;
  // Practice can end during startup; Strict can leave during the SDK wait.
  const ended = () => {
    if (state.phase === "live" && !sdkWaitSignal?.aborted) return false;
    abandonStart(preflight);
    return true;
  };
  try {
    // The Start button checks consent too. This guards the write itself.
    if (!consentGiven())
      throw new Error("Agree to the recording notice before starting.");
    if (ended()) return false;
    // Give Start a full SDK wait even after a long device check. Only write
    // consent once the SDK is ready to join.
    let sdkTimer;
    let stopSdkWait;
    const sdkReady = await Promise.race([
      liveKitSdkReady,
      new Promise((resolve) => {
        stopSdkWait = () => resolve(false);
        sdkWaitSignal?.addEventListener("abort", stopSdkWait, { once: true });
        sdkTimer = setTimeout(stopSdkWait, LIVEKIT_SDK_LOAD_TIMEOUT_MS);
      }),
    ]).finally(() => {
      clearTimeout(sdkTimer);
      sdkWaitSignal?.removeEventListener("abort", stopSdkWait);
    });
    if (ended()) return false;
    if (!sdkReady) throw liveKitSdkUnavailable();
    if (leaveSignal) nodes.audioCheck.hidden = true;
    const previous = strict ? previousAssignment(tabStorage) : null;
    // The server requires a consent row before it grants a recorded room.
    const interviewId = await recordConsent();
    state.interviewId = interviewId;
    // The token names the language the interview starts in. Only C waits for
    // the judge, so a preferred C still loading gets a bounded turn first;
    // every other start goes straight on. Afterwards only the candidate
    // switches, so a judge arriving later cannot move the interview off the
    // language the token named.
    if (!whiteboard && preferredLanguage === "c" && !languageChoiceCommitted) {
      await within(retryJudge(), JUDGE_LANGUAGE_WAIT_MS);
    }
    if (ended()) return false;
    languageChoiceCommitted = true;
    // `hideExamples` goes only when ticked, so Jim is not told the examples are
    // on a screen that does not show them. The preflight holding the box is
    // closed for good by now, so this is the choice the page renders.
    const { response, body: connection } = await postStartJson("/api/token", {
      ...(strict
        ? {
            selectionMode: "strict",
            ...(params.has("difficulty")
              ? { difficulties: params.getAll("difficulty") }
              : {}),
            ...(previous ? { previousAssignment: previous } : {}),
          }
        : { problemId: problem.page }),
      ...(namedDuration ? { durationMin } : {}),
      interviewId,
      interviewLoop,
      interviewMode: mode,
      ...(!whiteboard ? { language: state.language } : {}),
      interviewProfile,
      ...(interviewGrounding ? { interviewGrounding } : {}),
      ...(nodes.interviewerAccent.value
        ? { interviewerAccent: nodes.interviewerAccent.value }
        : {}),
      ...(nodes.interviewerVoice.value
        ? { interviewerVoice: nodes.interviewerVoice.value }
        : {}),
      ...(nodes.hideExamples.checked ? { hideExamples: true } : {}),
      ...(exampleDrawingEnabled ? { exampleDrawing: true } : {}),
      ...(candidateLedEnabled ? { candidateLed: true } : {}),
      ...(!editorOptions.execution ? { codeExecution: false } : {}),
    });
    if (!response.ok) {
      throw Object.assign(
        new Error(connection?.error || "Failed to create a session."),
        { code: connection?.code, status: response.status },
      );
    }
    // First, before anything below can throw: from here the server holds an
    // interviewer for this start, and only this token can let it go early.
    grantedStart = { roomName: connection.roomName, token: connection.token };
    state.isGuest = connection.guest === true;
    // The language this interview started in, which the next one preselects.
    if (!whiteboard) writeStored(LANGUAGE_KEY, state.language);
    if (strict) {
      // Save before revealing the problem or joining. A later load or join
      // failure must still exclude this assignment on the next attempt.
      rememberAssignment(tabStorage, connection.previousAssignment);
      if (typeof connection.problemPage !== "string" || !connection.problemPage)
        throw new Error("The server returned no Strict problem.");
      const assigned = await loadProblem(connection.problemPage);
      if (assigned.page !== connection.problemPage || assigned.requestedPage)
        throw new Error(
          "The assigned problem could not be loaded. Reload to try again.",
        );
      problem = assigned;
      judgePromise = loadJudge(problem.page).catch(() => null);
      state.codeByLanguage = { ...problem.starterCode };
      renderProblem();
      // The language the token named, so the agent and the editor agree.
      initializeLanguages(state.language);
      void initializeCandidateCases();
    }
    // After the receipt is saved, so a Strict assignment ended here is still
    // excluded from the next attempt.
    if (ended()) return false;
    // Before the room, and before anything that reads the length: the replay's
    // opening lifecycle event carries the round split, and a split computed
    // from the requested length would be the first thing written down.
    applyGrantedDuration(connection.durationMin);
    // Ready still waits for publication. Failure must not: a stalled SDK write
    // cannot keep capture alive or replace an already classified diagnosis.
    const startupFailed = state.interviewerReadiness.wait.then((startup) => {
      if (startup.startup === "ready") return new Promise(() => {});
      startupFailure = Object.assign(new Error("Gemini startup check failed"), {
        startup,
      });
      throw startupFailure;
    });
    joining = true;
    const joined = await Promise.race([
      connectLiveKit(connection, preflight, presenting),
      startupFailed,
    ]);
    if (joined === "left") {
      abandonStart(preflight);
      return false;
    }
    // The candidate is in the room, so the interviewer is no longer waiting.
    grantedStart = null;
    // A report owns its room until receipt or recovery finishes. A stopped
    // startup must not reclaim it or start recording behind that report.
    if (joined === "reporting" || state.phase !== "live") return false;
    state.connected = true;
    // After the room, not before it. The server refuses to record an interview
    // that has not claimed a room, so starting here rather than alongside the
    // consent request is the difference between a recording and a failure
    // nobody asked for.
    // Both conditions said out loud. `recordConsent` returns null where the
    // server records nothing, so the id alone is enough today, and a reader
    // should not have to know that to see why this is safe.
    if (recordingEnabled && state.interviewId) {
      nodes.withdrawConsent.hidden = false;
      nodes.endingWithdrawConsent.hidden = false;
      // Recording status has its own recovery. It must not hold readiness or
      // keep local devices running after a startup failure.
      void startRecording();
      // First event of the replay, so a template that joins late knows the
      // interview was already running rather than inferring it from silence.
      recordReplay("lifecycle", {
        state: "started",
        interviewLoop,
        codingMinutes,
        behavioralMinutes,
      });
      // The problem was rendered in the lobby, before this interview existed,
      // so its heading was dropped. Without this the recording shows a blank
      // title for the whole interview.
      recordStage();
      // The starter code, once, so a candidate who never types is not recorded
      // beside an empty editor. At a whiteboard the empty board instead: there
      // is no editor to record, and the replay and the recording both switch
      // to the board on its first event, so a candidate who never drew is
      // still shown the surface they had rather than a blank code panel.
      if (whiteboard) recordReplay("board", { ops: [] });
      else
        recordReplay("editor", {
          code: currentCode(),
          language: state.language,
        });
    }
    const startup = await state.interviewerReadiness.wait;
    if (startup.startup !== "ready" || state.phase !== "live") {
      const error = new Error("Gemini startup check failed");
      error.startup = startup;
      throw error;
    }
    board.ready = true;
    exampleBoard?.refresh();
    if (whiteboard) {
      paintBoard();
    }
    return startup;
  } catch (error) {
    // A report owns its room and the tracks until receipt or recovery ends.
    if (state.reportReceiving) {
      stopPreflight(preflight);
      stopLocalMedia();
      state.interviewerReadiness.fail();
      return false;
    }
    error = startupFailure || error;
    const practiceTimeout = !strict && error?.name === "TimeoutError";
    const failure = practiceTimeout
      ? new Error(
          "The interview connection timed out. Offline practice is ready.",
        )
      : error;
    // Swallowed for the candidate, logged for everyone else. Offline practice
    // mode is a reasonable fallback but a terrible diagnosis: it looks the same
    // whether the server has no LiveKit credentials, the token was refused, or
    // the microphone failed to publish after a successful connect.
    console.warn("codetrial connect_failed", failure);
    // Whatever threw may have thrown after `connectLiveKit` already joined and
    // published, and dropping the reference does not leave the room. That is
    // how a page ran "offline practice" with a live LiveKit room underneath it,
    // still holding the microphone and still receiving Jim, while nothing on
    // screen could act on either.
    const preserveMicrophone =
      state.phase === "live" && !strict && localRecording.needsMicrophone;
    state.offlinePractice = state.phase === "live" && !strict;
    await abandonStart(preflight, {
      preserveMicrophone,
      flushed: error?.startup?.flushed,
    });
    // An end during any await of this start can still land here, a token
    // timeout or refusal after the candidate pressed End among them. The
    // interview is over, so no fallback is offered under its ending.
    if (state.phase !== "live") return false;
    if (!preserveMicrophone) localRecording.stop({ discard: true });
    let reason = failure?.message;
    if (error?.startup) {
      reason = interviewerReconnectMessage(error.startup, { strict });
    } else if (
      strict &&
      (error?.code === "livekit_sdk_unavailable" ||
        (joining && !state.joinedRoom))
    ) {
      // The SDK's own words are for the console, not the candidate.
      reason =
        "The interview connection could not start. Return to the lobby or retry media preflight.";
    } else if (
      strict &&
      (error?.name === "TimeoutError" || [408, 504].includes(error?.status))
    ) {
      reason =
        "Strict Interview connection timed out. Return to the lobby or retry media preflight.";
    }
    if (strict) {
      const message = reason || "Could not start Strict Interview.";
      setAgentStateLabel("Not connected");
      setBanner("connection", message);
      // Selection refusals need a new choice, not another consent and token
      // request with the same inputs. Keep the receipt unless the candidate
      // explicitly starts a new sequence after the server rejects it.
      nodes.editor.disabled = true;
      nodes.run.disabled = true;
      nodes.audioStatus.textContent = message;
      nodes.audioCheck.hidden = false;
      for (const control of nodes.audioCheck.querySelectorAll(
        "button, input, select",
      ))
        control.disabled = control !== nodes.audioLeave;
      const restart = error?.code === "strict_assignment_invalid";
      nodes.audioJoin.hidden = [
        "strict_no_alternative",
        "strict_difficulty_invalid",
      ].includes(error?.code);
      nodes.audioJoin.disabled = nodes.audioJoin.hidden;
      nodes.audioJoin.textContent = restart
        ? "Start a new selection sequence"
        : "Retry media preflight";
      if (!nodes.audioJoin.hidden)
        nodes.audioJoin.addEventListener("click", () => {
          if (nodes.audioJoin.disabled) return;
          nodes.audioJoin.disabled = true;
          if (restart) {
            try {
              resetAssignments(tabStorage);
              if (previousAssignment(tabStorage) !== null) throw new Error();
            } catch {
              nodes.audioStatus.textContent =
                "Could not clear the previous assignment. Allow site storage or return to the lobby.";
              nodes.audioJoin.disabled = false;
              return;
            }
          }
          window.location.reload();
        });
      return false;
    }
    const degraded = providerUiState(
      "degraded",
      reason,
      practiceTimeout ? failure.message : undefined,
    );
    if (error?.startup) {
      degraded.message = interviewerReconnectMessage(error.startup);
    }
    // Offline work is available as soon as setup closes, so the connection
    // wait counts against its timer too. Live timing still comes from readiness.
    if (!error?.startup && !state.joinedRoom) {
      offlineStartup = { startedAt: preflight.startedAt };
    }
    setAgentStateLabel(degraded.label);
    // A degraded start without a reason reads as the product working. The server
    // says why it refused, in words written for a candidate, and a busy server
    // is a "come back in a few minutes" rather than a "your interview is now a
    // simulation" - so say it, and keep the practice editor underneath it.
    setBanner("connection", degraded.message);
    addTranscript(
      "interviewer",
      "Offline mode is ready. Talk through your approach and run tests when you are ready.",
      true,
    );
  }
  // Offline practice keeps its board even after a failed readiness check.
  board.ready = true;
  exampleBoard?.refresh();
  if (whiteboard) {
    paintBoard();
  }
  return offlineStartup;
}

/// `presenting` is threaded through explicitly. It was read here while only
/// `connect` had it in scope, so every single interview threw
/// `ReferenceError: presenting is not defined` immediately after joining the
/// room, fell into the offline-practice catch, and nulled `state.room` while
/// the real LiveKit room stayed connected underneath. The candidate saw Jim
/// greet them and then had no working interview: no code sync, no integrity
/// events, no end-of-interview control message, and a status pill reading
/// "Waiting" forever.
async function connectLiveKit(connection, preflight, presenting = false) {
  const livekit = window.LivekitClient;
  if (!livekit?.Room) throw liveKitSdkUnavailable();
  const room = new livekit.Room({
    adaptiveStream: true,
    dynacast: true,
    // A candidate can start recording after this room is built. The terminal
    // disconnect handler decides whether the current recorder needs the mic.
    stopLocalTrackOnUnpublish: strict,
    // LiveKit disconnects during beforeunload, before the candidate has chosen
    // whether to leave. CodeTrial waits for pagehide below instead.
    disconnectOnPageLeave: false,
  });

  const receivedReports = new Set();
  audioPlayback.setRoom(room, livekit.RoomEvent.AudioPlaybackStatusChanged);
  room.on(
    livekit.RoomEvent.DataReceived,
    async (payload, participant, kind, topic) => {
      if (topic === topics.control && isAgent(participant)) {
        receiveControl(payload, participant, room);
        return;
      }
      if (!acceptsReport(topic, participant)) return;
      // The candidate chose to leave without a report. One that was already on
      // its way is dropped unread, so it is neither drawn nor saved.
      if (state.reportSkipped) return;
      // Startup End owes no evaluation. An in-flight packet must not replace
      // that local exit with a scored report or a recovery wait.
      if (
        state.phase === "ending" &&
        state.interviewerReadiness &&
        !state.endsAt
      )
        return;
      // The report has arrived. Nothing may offer the offline summary or a way
      // out while it is drawn, or the candidate could save an unscored summary
      // beside it; `reportRenderFailed` gives the ways out back. Only the copy
      // that renders claims this: a retransmission landing after a failed draw
      // would otherwise hide the ways out again with nothing to restore them.
      // A page already showing a report, the offline summary among them,
      // draws nothing more, and a claim made then would never be released.
      const first = claimReport(payload, receivedReports);
      if (first && state.phase !== "report") {
        state.reportReceiving = true;
        nodes.end.disabled = true;
        nodes.forceReport.hidden = true;
        nodes.leaveRoom.hidden = true;
        nodes.skipReport.hidden = true;
        stopEndingEscape();
      }
      await receiveReportDelivery(
        payload,
        first,
        (receipt) =>
          room.localParticipant.publishData(
            new TextEncoder().encode(JSON.stringify(receipt)),
            { reliable: true, topic: topics.control },
          ),
        receiveReport,
      );
    },
  );
  room.on(livekit.RoomEvent.ParticipantAttributesChanged, updateAgentState);
  room.on(livekit.RoomEvent.ParticipantConnected, updateAgentState);
  // Both of these were missing, and the pill showed "Waiting" through a whole
  // interview while Jim talked: the label was written once at connect, before
  // the agent's participant record existed, and nothing ever rewrote it. An
  // agent that leaves now updates the label too, instead of leaving it claiming
  // an interviewer who is gone.
  room.on(livekit.RoomEvent.ParticipantDisconnected, (participant) => {
    if (state.endsAt || !isAgent(participant)) {
      updateAgentState();
      return;
    }
    // Full reconnect tears down the SDK roster before marking the room as
    // reconnecting. Judge startup after that synchronous transition, rather
    // than treating its temporary empty roster as a terminal departure.
    queueMicrotask(() => {
      if (room.state === "reconnecting") return;
      if (!roomParticipants(room).some(isAgent))
        state.interviewerReadiness?.fail();
      updateAgentState();
    });
  });
  room.on(livekit.RoomEvent.TrackSubscribed, updateAgentState);
  // The room's own connection had no handlers at all, so a mid-interview drop
  // left `state.connected` true, the UI silent, and every `publish` quietly
  // discarding code updates, test results and integrity events. LiveKit retries
  // on its own, so the candidate is told to wait rather than to restart.
  room.on(livekit.RoomEvent.Reconnecting, () => {
    if (state.room !== room) return;
    state.connected = false;
    if (strict) updateRunAvailability();
    setBanner("connection", providerUiState("reconnecting").message);
  });
  room.on(livekit.RoomEvent.Reconnected, () => {
    if (state.room !== room) return;
    state.connected = true;
    if (strict) updateRunAvailability();
    setBanner("connection", "");
    if (state.phase === "live" && state.interviewerReadiness?.pending) {
      void sendData(topics.control, startupSyncPayload()).catch(() => {});
    }
    // Everything held during the gap, in order, then the current buffer on top
    // so Jim is reading what the candidate is actually looking at rather than
    // whatever the last queued keystroke said.
    //
    // At a whiteboard the boards go first. An `end_interview` pressed during
    // the gap is in the queue, and the agent freezes the report the moment it
    // arrives, so the final board has to be on the wire ahead of it.
    if (whiteboard) {
      republishBoard();
      void boardUploadsSettled().then(flushPendingPublishes);
    } else {
      void reconnectCodingInterview({
        ending: state.phase === "ending",
        board: exampleBoard,
        flush: flushPendingPublishes,
        publishCode,
      }).catch((error) =>
        console.warn("codetrial example_resync_failed", error),
      );
    }
    updateAgentState();
  });
  room.on(livekit.RoomEvent.Disconnected, () => {
    audioPlayback.release(room);
    const startupCleanup = state.startupCleanupRoom === room;
    if (startupCleanup) state.startupCleanupRoom = null;
    if (state.room !== room) return;
    if (state.joinedRoom) state.interviewerReadiness?.fail();
    // Never joined, so there is no interviewer to report on. The SDK emits this
    // just before `connect()` rejects with the real cause, and a task later
    // lets that win. When the server closed the room instead, `connect()` sits
    // out its own timeout first, which the candidate should not have to.
    else
      setTimeout(() =>
        dropJoin(new Error("LiveKit closed the room before the page joined")),
      );
    // Jim is gone, so there is no one left to be muted to. Local recording can
    // keep the microphone live past this, and the watch would go on reading it.
    mutedSpeech.stop();
    nodes.mutedSpeechReminder.hidden = true;
    state.connected = false;
    state.offlinePractice = !strict;
    if (strict && state.joinedRoom) localRecording.finish();
    const preserveMicrophone = !strict && localRecording.needsMicrophone;
    stopPreflight(
      { userStream: state.localUserStream ?? preflight.userStream },
      { preserveMicrophone },
    );
    if (preserveMicrophone) setLocalAudioEnabled(state.micEnabled);
    if (strict) updateRunAvailability();
    // Terminal, not transient: LiveKit fires Reconnecting for a recoverable
    // blip and only reaches here when it has given up. Dropping the reference
    // is what makes the banner's own advice possible: `endInterview` hides the
    // offline-report button and skips the local report while the room still
    // lists an interviewer, and a dead room left in place can go on listing
    // the one it lost, so the candidate who ended the interview was left
    // waiting on an overlay for a report that could not arrive.
    if (state.phase === "report_recovery") reportRecovery.finish();
    detachRoom({ disconnect: false });
    // A lost input may have been awaiting replacement when this room left.
    if (preserveMicrophone) localRecording.refreshMicrophone();
    if (strict) setAgentStateLabel("Not connected");
    if (!startupCleanup)
      setBanner(
        "connection",
        strict
          ? "The Strict Interview connection dropped."
          : providerUiState("degraded", "The interview connection dropped.")
              .message,
      );
    console.warn("codetrial room_disconnected");
  });
  // The participant is needed to tell Jim from any other remote audio, so both
  // handlers take the full signature rather than just the track.
  room.on(
    livekit.RoomEvent.TrackSubscribed,
    (track, publication, participant) => {
      if (state.room === room) playRemoteAudio(track, participant);
    },
  );
  room.on(livekit.RoomEvent.TrackUnsubscribed, dropRemoteAudio);
  if (typeof room.registerTextStreamHandler === "function") {
    room.registerTextStreamHandler(topics.transcript, (reader, participant) =>
      consumeTranscript(room, reader, participant),
    );
  }

  state.initialMediaPublished = false;
  state.room = room;
  let dropJoin;
  const dropped = new Promise((_resolve, reject) => {
    dropJoin = reject;
  });
  const startupActive = () => {
    if (state.phase !== "live" || state.reportReceiving) return false;
    if (state.room !== room) throw new Error("Startup room disconnected");
    return true;
  };
  try {
    const joining = room.connect(connection.serverUrl, connection.token);
    // The SDK ignores `disconnect()` on a room it already calls disconnected,
    // yet its region retry can still join one, so a late join is left then.
    void dropped
      .catch(() => joining)
      .then(() => room.disconnect?.())
      .catch(() => {});
    await Promise.race([joining, dropped]);
    state.interviewerReadiness?.arm();
    if (state.phase !== "live" || state.reportReceiving)
      return settleEndedJoin(room, preflight);
    if (state.room !== room) throw new Error("Interview ended before startup");
    // Sticky even when media publication fails: a joined interview must never
    // fall back to local scoring or receive a replacement offline clock.
    state.joinedRoom = true;
    await publishPreflightTracks(room, preflight);
  } catch (error) {
    if (state.phase !== "live" || state.reportReceiving)
      return settleEndedJoin(room, preflight);
    throw error;
  }
  if (state.phase !== "live" || state.reportReceiving)
    return settleEndedJoin(room, preflight);
  if (state.room !== room) throw new Error("Interview ended before startup");
  state.initialMediaPublished = true;
  state.connected = true;
  // Anything typed or run while the room was joining waits in the outage
  // queue, and nothing else drains it before a reconnect: a run's results
  // waiting on that code would wait for ever.
  flushPendingPublishes();
  state.offlinePractice = false;
  state.localUserStream = preflight.userStream;
  // A mute made while the room was joining carries over: the label comes from
  // the state the published track was left in.
  paintMicrophoneState();
  updateAgentState();
  monitorIntegrityTracks();
  followMicrophoneLoss(state.localUserStream?.getAudioTracks?.()[0]);
  void refreshAudioInputs();
  await publishIntegrityEvent({
    type: "SESSION_START",
    source: "media",
    severity: "info",
  });
  if (!startupActive()) return "joined";
  // The camera is named, not judged. Nothing here can tell a virtual camera
  // from a real one: `devices.js` asks for `video: true` with no device id, so
  // Chrome opens whatever is default, and a virtual camera satisfies the face
  // check with a composited feed this page never captured. Blocking on a list
  // of vendor names would be a list to maintain and a way to lock out a working
  // setup, so the label goes in the signed trail and a reader decides. Same
  // rule as the test counts: safe to narrate, unsafe to score.
  await publishIntegrityEvent({
    type: "MEDIA_PREFLIGHT_PASSED",
    source: "preflight",
    severity: "info",
    detail: `camera=${preflight.cameraSkipped ? "not_used" : preflight.userStream?.getVideoTracks?.()[0]?.label || "none"}`,
  });
  if (!startupActive()) return "joined";
  if (preflight.cameraSkipped) {
    state.integrityAnalysisDetail = "camera_not_used";
    await publishIntegrityEvent({
      type: "CAMERA_NOT_USED",
      source: "camera",
      severity: "info",
      detail: preflight.cameraSkipReason,
    });
    if (!startupActive()) return "joined";
  }
  // A report or an end may have landed during these publishes. A report has
  // already stopped what was running, and the report and leave paths own the
  // room and tracks either way, so no monitor starts behind that interview.
  if (state.phase !== "live") return "joined";
  startIntegrityHeartbeat();
  // Keyed on what the candidate chose, not on whether a camera happens to be
  // in the stream. A camera that died between the preflight and here leaves an
  // empty stream too, and recording that as a deliberate release would put a
  // claim in the signed trail that the candidate never made.
  if (presenting) {
    // Published as evidence rather than swallowed: a report with no face
    // events must not read like one where the camera watched and saw nothing.
    state.integrityAnalysisDetail = "camera_released";
    await publishIntegrityEvent({
      type: "CAMERA_RELEASED_TO_PRESENTER",
      source: "camera",
      severity: "warning",
      detail: "meet_presentation",
    });
    if (!startupActive()) return "joined";
  } else if (!preflight.cameraSkipped) {
    // Unchanged for every other interview, including one whose camera failed:
    // the worker starts, the sampler finds no track, and the analyser detail
    // says so instead of claiming a release.
    startIntegrityWorker();
  }
  return "joined";
}

/// What a join owes once the interview moved on before it claimed its room.
/// Until `state.room` names the room it is the start's own, and from then on
/// the report and leave paths own it, so the start settles it here.
async function settleEndedJoin(room, preflight) {
  // An end could not reach the interviewer without this room, so no report is
  // owed, even once the end has become the offline summary's `report`.
  if (!state.reportReceiving && state.phase !== "report_recovery") {
    audioPlayback.release(room);
    if (state.room === room) {
      state.room = null;
      state.connected = false;
      await room.disconnect().catch(() => {});
    }
    return "left";
  }
  // An interviewer's report is using this room, for its receipt or for a
  // retry. Nothing starts behind the finished interview: the report released
  // the devices before this stream existed, so the tracks stop here and no
  // stream is claimed.
  stopPreflight(preflight);
  // A report being received leaves this room itself once its receipt is out,
  // perhaps before the join got here, so the room is left to it. Only recovery
  // retries through `state.room`.
  if (state.phase !== "report_recovery") return "reporting";
  state.room = room;
  state.connected = true;
  state.joinedRoom = true;
  return "reporting";
}

/// The reason a skipped camera goes into the signed trail, from the same
/// classifier that chose the preflight's advice. `in_use` is a camera that was
/// granted but would not start or stopped giving a picture; it does not claim
/// which program held it. `declined` covers a camera with no error at all and
/// any error none of the others name, so it never asserts more than a skip.
const CAMERA_SKIP_REASONS = {
  busy: "in_use",
  denied: "denied",
  no_device: "no_device",
};

function cameraSkipReasonFor(error) {
  return CAMERA_SKIP_REASONS[deviceErrorKind(error)] ?? "declined";
}

/// Meet cannot open a camera CodeTrial is holding, and the preflight has
/// already proved the device works and that the candidate was in front of it.
///
/// The track is removed from the stream, not just stopped. "Released" and "not
/// in `getVideoTracks()`" are the same fact, and representing it twice meant
/// every reader of the camera had to learn about the flag separately. One of
/// them did not: the integrity heartbeat kept publishing `camera=ended` every
/// five seconds for the whole session. With the track gone the existing null
/// guards in the publisher, the watcher and the poller all do the right thing
/// on their own, and the next reader added will too.
function releaseCameraToPresenter(stream) {
  const camera = stream?.getVideoTracks?.()[0];
  if (!camera) return;
  camera.stop();
  stream.removeTrack?.(camera);
  nodes.cameraIntegrityVideo.srcObject = null;
}

async function publishPreflightTracks(room, preflight) {
  const livekit = window.LivekitClient;
  const source = livekit?.Track?.Source || {};
  for (const track of preflight.userStream?.getAudioTracks?.() || []) {
    if (state.phase !== "live" || state.room !== room) return;
    // The SDK may stop this input before offline cleanup can read its settings.
    recordingMicrophoneDeviceId =
      track.getSettings?.().deviceId || recordingMicrophoneDeviceId;
    await room.localParticipant.publishTrack(track, {
      source: source.Microphone,
    });
  }
  if (state.phase !== "live" || state.room !== room) return;
  startTurnRing(preflight.userStream);
  // A camera handed to Meet is already out of the stream, so this loop is
  // empty and LiveKit never holds the device open for the interview.
  for (const track of preflight.userStream?.getVideoTracks?.() || []) {
    if (state.phase !== "live" || state.room !== room) return;
    await room.localParticipant.publishTrack(track, { source: source.Camera });
  }
}

/// The undo for the self view, or a no-op while none is shown.
let detachSelfView = () => {};

/// Leaves whatever room a start has already joined and releases the
/// preflight's tracks, keeping the mic only for ongoing offline recording.
/// A microphone local recording still needs stays live for offline practice;
/// everything else the start acquired stops, the integrity worker and its
/// timers included. The recording itself is the caller's to keep or discard.
/// A startup failure the agent announced passes `flushed`, and its room is
/// left only once that notice is acknowledged or given up on.
function abandonStart(preflight, { preserveMicrophone = false, flushed } = {}) {
  const joined = state.room;
  const left = detachRoom({
    after: flushed,
    stopTracks: !preserveMicrophone,
  });
  if (joined) audioPlayback.release(joined);
  releaseStart();
  stopPreflight(preflight, { preserveMicrophone });
  if (preserveMicrophone) {
    state.localUserStream = preflight.userStream;
    stopIntegrityMonitoring();
  } else stopLocalMedia({ endRecording: false });
  state.interviewerReadiness?.fail();
  if (!joined || !flushed) return;
  state.startupCleanupRoom = joined;
  return left;
}

/// Tells the server this start will not join. Fire and forget: the server
/// ignores a release that comes after the candidate joined, and a failed one
/// costs only the wait it was meant to save. `keepalive` lets it outlive a
/// navigation away from the page.
function releaseStart() {
  const start = grantedStart;
  grantedStart = null;
  if (!start) return;
  void fetch("/api/token/release", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify(start),
  }).catch(() => {});
}

function stopPreflight(preflight, { preserveMicrophone = false } = {}) {
  // `stop()` fires no `ended`, so the ring's meter is retired here rather
  // than by its track: a join that fails after publishing would otherwise
  // leave it reading a dead microphone for the rest of the page.
  stopTurnRing();
  // The same reason takes the self view down here rather than in one caller:
  // the offline fallback stops the camera through this function too, and the
  // view then sat frozen on the candidate's last frame for the whole session.
  detachSelfView();
  detachSelfView = () => {};
  preflight?.userStream?.getTracks?.().forEach((track) => {
    if (track.kind === "audio" && !preserveMicrophone)
      recordingMicrophoneDeviceId =
        track.getSettings?.().deviceId || recordingMicrophoneDeviceId;
    if (!preserveMicrophone || track.kind !== "audio") track.stop();
  });
}

function setLocalAudioEnabled(enabled) {
  for (const track of state.localUserStream?.getAudioTracks?.() || []) {
    track.enabled = enabled;
  }
}

function stopLocalMedia({ endRecording = true } = {}) {
  mutedSpeech.stop();
  if (endRecording) localRecording.finish(nodes.ending);
  stopIntegrityMonitoring();
  stopPreflight({ userStream: state.localUserStream });
  state.localUserStream = null;
  forgetAudioInputs();
}

/// The interview's integrity watch, apart from the stream it reads: a failed
/// start that keeps the microphone for a local recording has no interview left
/// to watch.
function stopIntegrityMonitoring() {
  stopIntegrityWorker();
  clearInterval(state.integrityHeartbeatTimer);
  state.integrityHeartbeatTimer = null;
  clearInterval(state.integrityTrackStateTimer);
  state.integrityTrackStateTimer = null;
  state.integrityTrackStates.clear();
}

const reportRecovery = createReportRecovery({
  send: () => {
    void publish(topics.control, retryReportPayload())?.catch(() =>
      reportRecovery.finish(),
    );
  },
  offer: (ready, cooldown, cause) => {
    state.phase = "report_recovery";
    clearCandidateCaseUndo();
    if (strict) updateRunAvailability();
    if (!ready) stopEndingEscape();
    globalThis.clearTimeout(frameworkHintTimer);
    nodes.frameworkHint.hidden = true;
    stopAvatar();
    stopLocalMedia();
    clearTimeout(codePublishTimer);
    codePublishTimer = null;
    pendingLanguagePublish = null;
    nodes.editor.disabled = true;
    nodes.ending.hidden = false;
    const refused = cause === "schema";
    nodes.endingTitle.textContent = refused
      ? "Evaluation could not be completed"
      : "Evaluation temporarily unavailable";
    nodes.ending.querySelector(".spinner").hidden = true;
    nodes.forceReport.hidden = true;
    // Recovery owns the ways out from here; the agent is no longer writing a
    // report that a skip could stop.
    nodes.skipReport.hidden = true;
    nodes.leaveRoom.hidden = false;
    nodes.leaveRoom.textContent = "Save incomplete report and leave";
    nodes.retryReport.hidden = false;
    nodes.retryReport.disabled = !ready;
    const failed = refused
      ? "The generated evaluation did not pass validation, so it was not shown."
      : "Evaluation failed temporarily.";
    nodes.endingDetail.textContent = ready
      ? `${failed} Retry the report using your completed interview, or leave safely.`
      : `${failed} Report retry will be available in ${cooldown} seconds.`;
    startEndingClock();
  },
  waiting: () => {
    nodes.endingTitle.textContent = "Retrying your evaluation";
    nodes.ending.querySelector(".spinner").hidden = false;
    nodes.retryReport.hidden = true;
    nodes.endingDetail.textContent =
      "Retrying your report from the completed interview...";
    startEndingClock();
  },
  // Saved through the same path whether the room is still up or not: the
  // terminal disconnect and the page exit both land here, and a report that
  // waited for a room to render through was a report that was never saved.
  finalize: (raw) => {
    void receiveReport(new TextEncoder().encode(JSON.stringify(raw)));
  },
  keep: (raw) => {
    void saveHistory(sanitizeReport(raw));
  },
});

/// Why an agent-ended interview ended. Two agent-side routes reach a report in
/// phase "live", and the deadline tells them apart: the agent ends a session of
/// its own after the duration plus a grace, which a tab suspended past the
/// deadline reaches before its own tick does. Calling that one
/// "interviewer_ended" put a decision Jim never made into the replay.
///
/// The agent's own word for it, where the report carries one. Falling back on
/// this page's countdown is a guess, and the wrong one whenever a suspended tab
/// drifted past its deadline before the interviewer closed a finished session;
/// kept only for a report from an older agent.
function agentEndReason(report) {
  return (
    report.endReason ||
    (Date.now() >= state.endsAt ? "time_up" : "interviewer_ended")
  );
}

// What recovery rewrites on the ending overlay, as the page shipped it.
const endingOverlay = {
  title: nodes.endingTitle.textContent,
  leave: nodes.leaveRoom.textContent,
};

/// Recovery's title, hidden spinner and "Save incomplete report and leave"
/// label outlived it, so a report that then failed to render showed a retry
/// still in progress and a button that, out of recovery, saves nothing.
function restoreEndingOverlay() {
  nodes.endingTitle.textContent = endingOverlay.title;
  nodes.ending.querySelector(".spinner").hidden = false;
  nodes.leaveRoom.textContent = endingOverlay.leave;
  nodes.retryReport.hidden = true;
}

function finalizeRecoveryOnPageHide(event) {
  localRecording.dispose();
  if (state.localUserStream)
    stopPreflight({ userStream: state.localUserStream });
  state.localUserStream = null;
  if (state.phase === "report_recovery") reportRecovery.finish();
  // A start holds its room from before the join. A page the cache keeps
  // finishes that join on restore, so only a joined room is left here.
  if (!event?.persisted || state.initialMediaPublished)
    void state.room?.disconnect?.().catch?.(() => {});
  // Closing the tab mid-start is the usual way a start is given up, and the
  // interviewer is held for it until someone joins. A page the back-forward
  // cache keeps still has its join in flight and finishes it on restore, into
  // a start the server would refuse once released, so that page keeps it.
  if (!event?.persisted) releaseStart();
}

window.addEventListener("pagehide", finalizeRecoveryOnPageHide);
window.addEventListener("pagehide", () => mutedSpeech.stop());
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) stopPreloadAvatar();
});

/// `flushed` settles once the report receipt has had its chance to leave; the
/// room stays up until then so the agent can stop retransmitting. Recovery's
/// own finalize has no receipt to wait for.
async function receiveReport(payload, flushed = Promise.resolve()) {
  // A late packet must never restart report handling after Skip.
  if (state.reportSkipped) return;
  // The wait ended when this packet arrived, whatever becomes of it below.
  stopEndingEscape();
  let rendered = false;
  let renderAttempted = false;
  let endRecorded = false;
  try {
    const raw = JSON.parse(new TextDecoder().decode(payload));
    if (state.phase === "report") return;
    // `?.` because the parse may answer null, which the sanitizer below turns
    // into an incomplete report rather than a throw.
    if (raw?.incomplete && raw?.reportRecovery) {
      const live = state.phase === "live";
      // Recovery owns the ways out from here, its retry and its "save and
      // leave", so the claim that held them for a report being drawn ends.
      state.reportReceiving = false;
      if (reportRecovery.start(raw)) {
        // Only once the offer is taken: one that is refused falls through to
        // the ordinary path below, which writes this frame itself.
        if (live) {
          recordReplay("lifecycle", {
            state: "ended",
            reason: agentEndReason(sanitizeReport(raw)),
          });
        }
        return;
      }
      if (state.phase === "report_recovery") return;
    }
    reportRecovery.stop();
    restoreEndingOverlay();
    state.recordedDecision = ["HIRE", "NO_HIRE"].includes(raw?.decision)
      ? raw.decision
      : null;
    state.report = sanitizeReport(raw);
    if (state.report.incomplete) {
      setBanner("session", providerUiState("incomplete_report").message);
    }
    // The interviewer can end the session itself now, and that route never
    // passes through `endInterview`, which is the only other writer of this
    // frame. `replayTimeline` breaks its window scan on it, so without one
    // every interview Jim closes replays with a trailing question window that
    // is really the goodbye. Written only when this page did not already write
    // it: a browser-driven end is still in phase "ending" when the report lands.
    if (state.phase === "live") {
      recordReplay("lifecycle", {
        state: "ended",
        reason: agentEndReason(state.report),
      });
      endRecorded = true;
    }
    recordReplay("lifecycle", {
      state: "rounds_final",
      interviewLoop,
      rounds: state.report.rounds,
      interviewContract: state.report.interviewContract,
    });
    void flushReplay();
    state.phase = "report";
    setLocalAudioEnabled(false);
    const saving = saveHistory();
    // renderReport releases the devices for every report path, so there is no
    // separate stopLocalMedia here.
    renderAttempted = true;
    renderReport();
    rendered = true;
    void detachRoom({ after: flushed });
    // Done navigates away, which would drop a receipt still leaving.
    const [saved] = await Promise.all([saving, flushed]);
    state.reportReceiving = false;
    renderReportSaveStatus(saved);
  } catch (error) {
    reportRecovery.stop();
    restoreEndingOverlay();
    // A report on screen is a report delivered. What throws past that point is
    // the save status, and taking the report back over it would cost the
    // candidate the thing that did arrive.
    if (rendered) {
      console.warn("codetrial report_render_failed", error);
      // The report is visible. Keep the exit guarded until the receipt
      // has had its chance to leave, even if saving the report failed.
      await flushed.catch(() => {});
      state.reportReceiving = false;
      return;
    }
    // The interview is over whether or not the report drew, and only the
    // success path above said so. A throw ahead of `renderReport` skipped that
    // teardown with it, leaving the microphone, the camera and the integrity
    // heartbeat running behind an overlay that says the report cannot be
    // shown, until the candidate pressed something.
    stopAvatar();
    stopLocalMedia();
    void detachRoom({ after: flushed });
    // The interviewer closed this one itself, and the `ended` row for it sits
    // behind the parse that threw, so the replay would just stop. The button
    // has to go with it: `endInterview` returns on any phase but "live", so
    // the phase forced below leaves it enabled and inert.
    if (!endRecorded && state.phase === "live") {
      recordReplay("lifecycle", {
        state: "ended",
        reason: Date.now() >= state.endsAt ? "time_up" : "interviewer_ended",
      });
      void flushReplay();
      nodes.end.disabled = true;
    }
    // Logging was all this did, and a throw after the phase change left the
    // ending overlay up with its clock still counting. The escape wait only
    // acts in phase "ending", so it never offered a way out either, and the
    // candidate watched "Waiting" climb for as long as they stayed.
    //
    // The offline summary is worth offering only where the render never ran.
    // It draws through the same `renderReport`, so a throw from inside that
    // one is a throw the click reproduces, and the guard around the second
    // attempt can do no more than say so again.
    //
    // Both ways out it offers disconnect, so they wait for the receipt that
    // stops the agent's retries.
    await flushed;
    reportRenderFailed(error, { offlineSummary: !renderAttempted });
  }
}

// One element for the whole session. LiveKit re-subscribes on reconnect, and
// track.attach() with no argument mints a fresh element every time: two of
// them play the same track into the shared tab, audibly doubled, while
// setSinkId only ever reaches the newest.
function playRemoteAudio(track, participant) {
  if (
    track.kind !== "audio" ||
    typeof track.attach !== "function" ||
    !isCurrentAgent(participant)
  )
    return;
  const fresh = !jimAudio;
  const element = jimAudio ?? document.createElement("audio");
  // LiveKit can deliver the old track's unsubscribe after the new track's
  // subscribe. Its detach pauses every element the track still holds, so the
  // old track gives the element up here, before the new one starts it.
  if (jimTrack && jimTrack !== track) jimTrack.detach?.(element);
  track.attach(element);
  element.autoplay = true;
  element.id = "jim-audio";
  jimAudio = element;
  jimTrack = track;
  // LiveKit unmutes during attach; every volume reapply must retain this hold.
  if (fresh) jimVolume.setRoutingHeld(true);
  else jimVolume.apply();
  if (!element.isConnected) document.body.appendChild(element);
  void audioPlayback.play(element);
  // The candidate may have chosen an output before Jim's track arrived.
  void applyAudioOutput(audioOutputId());
  if (fresh) {
    const pending = setTimeout(() => {
      if (jimAudio === element)
        setBanner(
          "output",
          "Audio output selection is taking longer than expected. Check your device, or reload the page to retry.",
        );
    }, 5000);
    void audioOutputSettled().finally(() => {
      clearTimeout(pending);
      if (jimAudio !== element) return;
      setBanner("output", "");
      jimVolume.setRoutingHeld(false);
      // Muted play can succeed without permission to play audibly.
      void audioPlayback.play(element);
    });
  }
  attachAvatarAnalyser(track, participant);
  audioTiming?.attach(track);
}

/// The developer diagnostic behind `?audioTiming=1`, or null. It reports to the
/// console alone; docs/latency-observability.md says how to read the lines.
function openAudioTiming() {
  if (params.get("audioTiming") !== "1") return null;
  return createAudioResponseTiming({
    live: microphoneLive,
    // LiveKit resumes a lost signaling link without `Reconnecting`, so
    // `state.connected` stays true while agent states are held back.
    connected: () => state.connected && state.room?.state === "connected",
    report: (gapMs, frameMs) =>
      console.warn(
        `codetrial audio_timing gap_ms=${Math.round(gapMs)} frame_ms=${Math.round(frameMs)}`,
      ),
    diagnose: (reason) =>
      console.warn(`codetrial audio_timing unmeasured="${reason}"`),
  });
}

function dropRemoteAudio(track) {
  if (track.kind !== "audio") return;
  audioTiming?.detach(track);
  // Cleared only if the track that went away was Jim's. Any other remote
  // audio track unsubscribing -- a second participant leaving -- would
  // otherwise drop the handle while the element is still playing, and
  // setSinkId would have nothing to route for the rest of the session. Known
  // by jimTrack, not by track.detach(): the SDK detaches a track before it
  // announces the unsubscription, so by then detach() names no elements.
  // jimTrack is the one-entry form of web/remote-audio.js, kept apart because
  // the one element passes from track to track across a reconnect.
  if (track === jimTrack && jimAudio) {
    const element = jimAudio;
    jimTrack.detach?.(element);
    audioPlayback.forget(element);
    element.remove();
    jimAudio = jimTrack = null;
    jimVolume.setRoutingHeld(false);
    setBanner("output", "");
  }
  // Only if it was the analyser's own track. The guard above already refuses to
  // drop Jim's element for someone else's track; without the same guard here, a
  // second participant leaving killed lip sync for the rest of the session, and
  // on reconnect a late unsubscribe for the OLD publication tore down the
  // analyser that had just been built for the new one.
  if (!isAvatarAnalyserTrack(track)) return;
  // The mouth is driven by an analyser whose track just went away. Left alone
  // it would freeze mid-syllable on whatever the last window held.
  setAvatarSpeaking(false);
  releaseAvatarAnalyser();
}

async function consumeTranscript(room, reader, participant) {
  const attrs = reader.info?.attributes || {};
  const id = attrs["lk.segment_id"] || reader.info?.id || randomId();
  const speaker =
    participant?.identity === room.localParticipant.identity
      ? "you"
      : "interviewer";
  if (speaker === "interviewer" && !isCurrentAgent(participant)) return;
  const responseWindow = responseWindowIndex();
  const final = attrs["lk.transcription_final"] === "true";
  let text = "";
  let completed = false;
  try {
    for await (const chunk of reader) {
      text += chunk;
      updateTranscriptSegment(id, speaker, text, final);
      // Not `text.trim()`: this runs per chunk and would copy the whole turn so
      // far just to ask whether it is empty. Non-empty is enough here, and the
      // post-loop write below does the trim once.
      if (text) updateCaptions(speaker, text, id, { finalStream: final });
    }
    // A final stream that breaks must not pin its partial text.
    completed = true;
  } catch {
    // Keep whatever arrived before the stream broke.
  }
  if (text.trim()) {
    updateTranscriptSegment(id, speaker, text, final);
    updateCaptions(speaker, text, id, {
      final: final && completed,
      finalStream: final,
    });
    // Once per turn, at the end of the stream, not once per chunk: a chunk is a
    // few words and a turn is a sentence, and the replay is read as sentences.
    recordReplay("transcript", { speaker, text: text.trim(), responseWindow });
  }
}

/// Only with the preflight consent, and only for the input that is muted now.
/// The track is the one the room or the stream holds, never the clone.
const mutedSpeech = createMutedSpeechWatch({
  jimSpeaking: () => state.agentSpeaking,
  onSpeech: () => {
    if (state.phase === "live" && !state.micEnabled)
      nodes.mutedSpeechReminder.hidden = false;
  },
});

/// Called whenever one of its conditions may have changed: a mute or unmute,
/// or a microphone switch. A hidden tab keeps it running, since the level is
/// read on the audio thread and Jim still hears nothing. With no room there is
/// no Jim to be muted to, though local recording can keep the microphone live
/// after a drop and offline practice runs without one.
function watchMutedSpeech() {
  if (
    state.phase !== "live" ||
    !state.room ||
    state.micEnabled ||
    !nodes.mutedSpeechConsent.checked
  ) {
    mutedSpeech.stop();
    return;
  }
  // Not again once it has reminded: one reminder per muted stretch.
  if (!nodes.mutedSpeechReminder.hidden) return;
  mutedSpeech.watch(
    state.localUserStream?.getAudioTracks?.()[0] ??
      publishedMicrophone()?.mediaStreamTrack,
  );
}

async function toggleMicrophone() {
  if (state.phase !== "live" || state.micChanging || nodes.mic.disabled) return;
  const enabled = !state.micEnabled;
  state.micChanging = true;
  nodes.mic.setAttribute("aria-disabled", "true");
  try {
    if (state.localUserStream) {
      const tracks = state.localUserStream.getAudioTracks();
      if (
        enabled &&
        (!tracks.length || tracks.some((track) => track.readyState !== "live"))
      )
        throw new Error("Microphone unavailable");
      setLocalAudioEnabled(enabled);
      // An input a microphone switch is still handing to the sender is in
      // neither the stream nor the publication yet.
      microphoneSwitch().setEnabled(enabled);
    } else if (state.room) {
      const publication =
        await state.room.localParticipant.setMicrophoneEnabled(enabled);
      const track = publication?.track?.mediaStreamTrack;
      if (enabled && (!track || track.readyState !== "live"))
        throw new Error("Microphone unavailable");
      if (enabled && track) startTurnRing(new MediaStream([track]));
    } else {
      throw new Error("Microphone unavailable");
    }
    // The room can stay connected while ending, so a late success must still
    // be reflected by the mute indicator.
    state.micEnabled = enabled;
    // Cleared by a successful unmute only; a failed one keeps it.
    if (enabled) nodes.mutedSpeechReminder.hidden = true;
    paintMicrophoneState();
    watchMutedSpeech();
    if (!enabled && state.localUserStream) {
      void publishIntegrityEvent({
        type: "MICROPHONE_STOPPED",
        source: "microphone",
        severity: "warning",
      });
    }
  } catch {
    if (state.phase === "live")
      paintMicrophoneState(
        state.micEnabled
          ? "Could not mute the microphone. It is still on. Please try again."
          : "Could not unmute the microphone. It is still muted. Please try again.",
      );
  } finally {
    state.micChanging = false;
    nodes.mic.setAttribute("aria-disabled", "false");
  }
}

function paintMicrophoneState(error = "") {
  const muted = !state.micEnabled;
  nodes.mic.innerHTML = muted
    ? '<svg class="mic-muted-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M9 5a3 3 0 0 1 6 0v4M9 9v3a3 3 0 0 0 5 2M5 10v2a7 7 0 0 0 12 5M19 10v2M12 19v3M8 22h8M3 3l18 18"/></svg>Muted'
    : "Mic on";
  nodes.mic.setAttribute(
    "aria-label",
    muted ? "Muted: unmute microphone" : "Mic on: mute microphone",
  );
  nodes.mic.classList.toggle("is-muted", muted);
  nodes.micMutedStatus.hidden = !muted;
  nodes.micControlStatus.textContent = error;
  nodes.micControlStatus.hidden = !error;
}

function renderProblem() {
  if (!problem) return;
  // Difficulty only. The topic tags name the technique, and the heading is the
  // scenario's own title rather than the published problem it was written from.
  nodes.title.textContent = problem.title;
  nodes.meta.textContent = problem.difficulty;
  // The heading the recording shows. Sent from here rather than assembled in
  // the template, so the two pages name the problem the same way. This render
  // happens in the lobby, before there is an interview to attach it to, which
  // is why `connect` sends it again once there is one.
  recordStage();
  nodes.problemPanel.innerHTML = problemMarkup(problem, {
    examples: !nodes.hideExamples.checked,
    showSources: readStored(SHOW_SOURCES_KEY) === "1",
  });
}

function selectTab(tab) {
  const transcript = tab === "transcript";
  nodes.problemPanel.hidden = transcript;
  nodes.transcriptView.hidden = !transcript;
  nodes.transcriptPanel.hidden = !transcript;
  nodes.problemTab.classList.toggle("selected", !transcript);
  nodes.transcriptTab.classList.toggle("selected", transcript);
  if (transcript) state.transcript.reveal();
  else state.transcript.conceal();
}

/// The tab an interview opens on: the preferred language when this problem
/// can run it, else Python, which runs in the browser on every server.
function startingLanguage() {
  return preferredLanguage && languages.includes(preferredLanguage)
    ? preferredLanguage
    : "python";
}

/// A pick from either language menu. Before a Strict assignment there is no
/// buffer to switch, only the language the token will name.
function chooseLanguage(language) {
  languageChoiceCommitted = true;
  if (problem) setLanguage(language);
  else if (languages.includes(language)) state.language = language;
  nodes.languageSelect.value = state.language;
  nodes.preflightLanguage.value = state.language;
}

function initializeLanguages(language) {
  applyLanguages(null);
  // Resolved only now: before `applyLanguages` no language is available, so a
  // default argument would always have been Python.
  setLanguage(language ?? startingLanguage());
  void judgePromise.then(applyJudgeLanguages);
}

// A late judge may enable the preferred language, but cannot replace a
// language or buffer the candidate has already committed to.
function applyJudgeLanguages(spec) {
  applyLanguages(spec);
  if (codingClosed() || languageChoiceCommitted) return;
  const language = startingLanguage();
  if (state.language !== language) setLanguage(language);
}

// With execution disabled there is no Run or case form to retry the judge.
async function retryJudge() {
  if (!problem || appliedJudge || codingClosed()) return;
  return loadCurrentJudge().catch(() => null);
}

async function loadCurrentJudge() {
  const forProblem = problem;
  const spec = await loadJudge(forProblem.page);
  judgeRecovered(spec, forProblem);
  return spec;
}

function judgeRecovered(spec, forProblem) {
  if (
    !spec ||
    spec === appliedJudge ||
    problem !== forProblem ||
    codingClosed()
  )
    return;
  applyJudgeLanguages(spec);
  updateCandidateCaseHint(spec);
}

/// Unavailable labels and the active selector's title come from `harnessGap`,
/// so a language is never withheld for a reason the candidate cannot find. An
/// already-active buffer stays visible: hiding it would replace the candidate's
/// final submission with a starter buffer when the judge response arrives late.
function applyLanguages(spec) {
  appliedJudge = spec;
  languages = languagesFor(spec, editorOptions.execution);
  for (const option of [
    ...nodes.languageSelect.options,
    ...nodes.preflightLanguage.options,
  ]) {
    const label = option.dataset.label ?? option.textContent;
    const availability = languageAvailability(option.dataset.language, spec);
    option.dataset.label = label.replace(/ \(unavailable\)$/, "");
    option.textContent = availability
      ? option.dataset.label + " (unavailable: " + availability.reason + ")"
      : option.dataset.label;
    option.title = availability?.message ?? "";
    option.disabled = availability !== null;
  }
  nodes.languageSelect.title =
    languageAvailability(state.language, spec)?.message ?? "";
  updateRunAvailability();
}

/// Before a Strict assignment there is no judge to wait for, so the usual
/// "waiting for judge" and its advice to reload would invite a wait or a
/// reload that changes nothing. The assigned problem decides C instead.
function languageAvailability(language, spec) {
  const availability = harnessAvailability(
    language,
    spec,
    editorOptions.execution,
  );
  if (strict && !problem && availability?.reason === "waiting for judge")
    return {
      message:
        "The assigned problem decides whether C is offered. If it is, C appears in the editor's language menu after you join.",
      reason: "decided by assigned problem",
    };
  return availability;
}

function setLanguage(language) {
  editorCompletion?.dismiss();
  if (state.phase === "report_recovery" || state.phase === "report") return;
  if (!languages.includes(language)) return;
  // Indentation, highlighting and bracket pairing share parsed regions.
  if (
    editorOptions.autoIndent ||
    editorOptions.highlight ||
    editorOptions.autoClose
  ) {
    void prepareLanguage(language)
      .then(() => {
        loadedGrammars.add(language);
        if (state.language !== language) return;
        // Replace fallback ranges when the grammar finishes loading.
        editorTokenCache = null;
        editorPaintState.editor = null;
        paintEditor();
      })
      .catch(() => {});
  }
  finishEditorDrag();
  finishEditorComposition();
  if (editorInitialized) {
    // A switch is a coalescer boundary. Flush the old tab before selecting the
    // new one so a quick click cannot replace an unreported edit with the new
    // language's starter buffer.
    flushPendingEditorPublish();
    state.codeByLanguage[state.language] = nodes.editor.value;
    clearRestoreStatus();
    clearFormatStatus();
  }
  const next = editorHistory.select(
    language,
    {
      value: state.codeByLanguage[language],
      start: 0,
      end: 0,
      direction: "none",
    },
    editorInitialized ? editorSnapshot(nodes.editor) : null,
  );
  if (language !== state.language) {
    // A format still loading belongs to the tab being left, so the button on
    // the new tab does not wait for it to look idle.
    tabSwitches += 1;
    formatsPending = 0;
    nodes.formatButton.classList.remove("busy");
  }
  state.language = language;
  renderFormatButton();
  renderEditorShortcuts();
  nodes.editor.value = next.value;
  nodes.editor.setSelectionRange(next.start, next.end, next.direction);
  observedEditor = editorSnapshot(nodes.editor);
  pendingEditorEdit = null;
  paintEditor();
  editorInitialized = true;
  nodes.languageSelect.value = language;
  nodes.preflightLanguage.value = language;
  updateRunAvailability();
  // Debounced like a keystroke, and for the same reason. Publishing on every
  // click meant a candidate trying three tabs in a row produced three language
  // changes, and the agent speaks a confirmation for each, so Jim talked over
  // himself. Coalescing here fixes it at the source rather than teaching the
  // agent to ignore packets the browser should not have sent.
  clearTimeout(codePublishTimer);
  pendingLanguagePublish = { code: nodes.editor.value, language };
  // The flush, as the input debounce uses its own: one place resets the
  // three-state machine, and the switch leaves carrying the buffer it was made
  // with whichever way it ends.
  codePublishTimer = setTimeout(
    flushPendingLanguagePublish,
    CODE_PUBLISH_DEBOUNCE_MS,
  );
}

/// One banner element, several owners, ranked. Each owner keeps its own slot,
/// so a warning raised while a higher-ranked one is showing is deferred rather
/// than thrown away, and every owner is a row here instead of another flag and
/// another branch. The two-owner version this replaces needed a boolean lock, a
/// deferred-text field that only one of the two owners got, and a lock-breaking
/// special case for session-ending events.
const BANNER_RANK = {
  avatar: 0,
  session: 6,
  connection: 5,
  output: 4,
  interviewer: 3,
  reconnect: 2,
  face: 1,
};

/// How long the avatar notice stays up once it is the banner on show. It is
/// news, not a fault, so `createBannerBoard` shows it once.
const AVATAR_NOTICE_MS = 10000;
const bannerBoard = createBannerBoard({
  ranks: BANNER_RANK,
  notice: "avatar",
  noticeMs: AVATAR_NOTICE_MS,
  paint: (top, text) => {
    // Not rewritten when unchanged: the banner is an alert region, and
    // replacing its text node for the same words is read out again. Callers
    // clear their own slot on every state change, so most calls arrive with
    // nothing new to say.
    setText(nodes.presenceBanner, text);
    nodes.presenceBanner.hidden = !top;
    // Information, not a fault to act on: the avatar going quiet is yellow.
    nodes.presenceBanner.dataset.tone = top === "avatar" ? "notice" : "";
  },
});

function setBanner(source, text) {
  if (!nodes.presenceBanner) return;
  bannerBoard.set(source, text);
}

function updatePresenceBanner(eventType) {
  const entry = PRESENCE_EVENTS[eventType];
  if (!entry) return;
  // A session-ending event is the last thing the candidate will be told, so it
  // outranks the interviewer notice rather than sitting behind it.
  setBanner(
    entry.endsInterview ? "session" : "face",
    entry.clears ? "" : entry.banner || "",
  );
}

/// A repaint, not a clock. The remaining seconds used to be decremented once per
/// firing, so a hidden or minimised tab, which browsers throttle to roughly one
/// timer per minute, showed a countdown drifting arbitrarily far from reality
/// and never reached zero. Meet presentation mode steers candidates into a
/// second tab, so that is the normal case, not the exotic one. An OS suspend or
/// a lid close stopped it entirely; this file already reasons about exactly
/// that hazard for the face sampler.
function tickTimer() {
  if (state.phase !== "live" || !state.endsAt) return;
  const tick = countdown(state.endsAt, Date.now());
  nodes.timer.textContent = formatTime(tick.remaining);
  nodes.timer.classList.toggle("urgent", tick.urgent);
  recordStageTick(tick.remaining);

  // Latched levels, not crossings. A crossing is one tick wide and this tick
  // is missable: a hidden tab is throttled to roughly one firing a minute,
  // which loses the event for the rest of the interview, so the reserve never
  // opens and the warning is never spoken. Asking whether the clock is past
  // the threshold is true on every tick after it, so nothing has to be caught,
  // and the flag makes it happen once.
  if (
    interviewLoop === "coding_behavioral" &&
    !state.roundTransitionSent &&
    tick.remaining <= behavioralMinutes * 60
  ) {
    state.roundTransitionSent = true;
    // No remainingSeconds: the agent decides the round boundary from its own
    // clock, and a number on the wire that nothing reads is one the next
    // reader assumes is checked.
    publish(topics.control, {
      type: "round_transition",
      round: "behavioral",
    });
    recordReplay("lifecycle", {
      state: "round_reserve_started",
      round: "behavioral",
      remainingSeconds: tick.remaining,
      interviewLoop,
    });
  }
  if (tick.urgent && !state.timeWarningSent) {
    state.timeWarningSent = true;
    void publish(topics.control, timeWarningPayload(tick.remaining));
  }
  if (tick.expired) endInterview("time_up");
}

let frameworkPhases = [];
let frameworkHintTimer = null;
/// The ending overlay's count-up. Stopped in `renderReport`, which every report
/// path lands in, and in `leaveRoom`, the one exit that renders none. Hanging
/// it off individual exits instead missed `receiveReport` -- the agent's report
/// arriving, which is the path every successful interview takes -- and left a
/// one-second interval running for the life of the tab.
let endingClock = 0;

/// The checklist, redrawn from the phases the interviewer has banked.
///
/// Rebuilt whole rather than patched: it is ten list items at most, and a patch
/// would need its own record of what is already ticked, which is the second
/// copy of the truth that these packets exist to avoid.
function renderFrameworkProgress() {
  const { name, steps } = frameworkChecklist(
    frameworkRound,
    frameworkPhases,
    mode,
  );
  nodes.frameworkProgress.hidden = false;
  nodes.frameworkProgress.innerHTML = steps
    .map(
      (step) =>
        `<li class="${step.done ? "done" : ""}"><span aria-hidden="true">${step.done ? "&#10003;" : "&#183;"}</span>${escapeHtml(step.label)}</li>`,
    )
    .join("");
  nodes.frameworkProgress.setAttribute("aria-label", `${name} steps`);
}

/// Says what shape of answer fits, while the interviewer is still thinking.
///
/// It disappears on its own because it is an offer and not a status: a panel
/// that stayed would become another thing on screen to read, which is what the
/// two-framework list beside the timer already was.
function showFrameworkHint() {
  nodes.frameworkHintTitle.textContent = "Jim is listening.";
  // Through the checklist rather than from `FRAMEWORKS` directly, so the card
  // and the list beside the timer name the steps the same way: at a board this
  // said "write what you just described" and "predict what should happen, then
  // run it" to a candidate holding a marker.
  nodes.frameworkHintBody.innerHTML = Object.keys(FRAMEWORKS)
    .map((round) => frameworkChecklist(round, [], mode))
    .map(
      (framework) => `
      <table>
        <caption>${escapeHtml(framework.name)}<span>${escapeHtml(framework.scenario)}</span></caption>
        <tbody>${framework.steps.map((step) => `<tr><th scope="row">${escapeHtml(step.label)}</th><td>${escapeHtml(step.hint)}</td></tr>`).join("")}</tbody>
      </table>`,
    )
    .join("");
  nodes.frameworkHint.hidden = false;
  globalThis.clearTimeout(frameworkHintTimer);
  frameworkHintTimer = globalThis.setTimeout(() => {
    nodes.frameworkHint.hidden = true;
  }, FRAMEWORK_HINT_MS);
}

function receiveControl(bytes, participant, room) {
  try {
    const message = JSON.parse(new TextDecoder().decode(bytes));
    if (message.type === "skip_report_ack") {
      resolveSkipReportAck?.();
    } else if (message.type === "report_retry") {
      reportRecovery.notice(message);
    } else if (
      message.type === "thinking_state" &&
      typeof message.thinking === "boolean"
    ) {
      applyThinking(message.thinking);
    } else if (
      message.type === "interviewer_state" &&
      typeof message.reconnecting === "boolean"
    ) {
      if (message.startup) {
        if (state.room !== room || state.phase !== "live") return;
        if (!isCurrentAgent(participant)) return;
        const flushed =
          message.startup === "failed"
            ? sendStartupReceipt(bytes, (receipt) =>
                room.localParticipant.publishData(
                  new TextEncoder().encode(JSON.stringify(receipt)),
                  {
                    reliable: true,
                    topic: topics.control,
                    destinationIdentities: [participant.identity],
                  },
                ),
              )
            : undefined;
        state.interviewerReadiness?.receive(message, flushed);
        return;
      }
      // Gemini caps how long one connection lasts, so this arrives several
      // times in a normal interview. It is the only notice the candidate gets
      // that the interviewer went deaf: the agent stays in the room across it,
      // so every other signal the page watches says nothing happened.
      setBanner(
        "reconnect",
        message.reconnecting ? interviewerReconnectMessage(message) : "",
      );
    } else if (
      message.type === "framework_state" &&
      Array.isArray(message.phases)
    ) {
      frameworkPhases = message.phases;
      captureBoardCheckpoints(frameworkPhases);
      renderFrameworkProgress();
    } else if (
      message.type === "round_state" &&
      message.round === "behavioral" &&
      ["started", "skipped"].includes(message.status)
    ) {
      recordReplay("lifecycle", {
        state: "round_transition",
        round: "behavioral",
        status: message.status,
        interviewLoop,
      });
      if (message.status === "started") {
        nodes.editor.disabled = true;
        nodes.run.disabled = true;
        nodes.resultsLabel.textContent = "Coding round complete";
        // The round changed, so the checklist and the offer change with it.
        frameworkRound = "behavioral";
        if (whiteboard) paintBoardKeepingControlFocus();
        else exampleBoard?.refresh();
        updateRunAvailability();
        renderFrameworkProgress();
        // The card sits above the ending overlay, which hides it on the way
        // in; a notice the agent retried after End must not bring it back.
        if (state.phase === "live") showFrameworkHint();
      }
    }
  } catch {
    // Untrusted data packets that are not valid controls are ignored.
  }
}

/// Whether the coding exercise is over, by round or by the interview ending.
/// Asked in both places that re-enable the editor and the runner, so the two
/// cannot disagree about when coding is finished.
function codingClosed() {
  return frameworkRound === "behavioral" || state.phase !== "live";
}

/// Neither control means anything without a live interviewer to hear it.
function canTakeTurnAction() {
  return state.connected && state.interviewerPresent && state.phase === "live";
}

/// The state flips when the agent answers with `thinking_state`, not here, so
/// a double click asks twice for one change rather than toggling it back.
function toggleThinking() {
  if (!canTakeTurnAction()) return;
  void publish(topics.control, thinkingPayload(!state.candidateThinking));
}

function yieldTurn() {
  if (!canTakeTurnAction()) return;
  if (!state.candidateThinking && drawingTurn?.pending()) {
    void drawingTurn.yield();
    return;
  }
  void publish(topics.control, yieldTurnPayload());
}

/// Only claims the key when it does something, so Alt+Enter is left alone
/// outside a live interview.
function onTurnKey(event) {
  if (!isYieldShortcut(event, nodes.editor) || !canTakeTurnAction()) return;
  event.preventDefault();
  yieldTurn();
}

/// One microphone frame. Runs on every animation frame while the interview
/// is live, so it writes the node only when what it shows changes.
let turnSpokeAt = null;
let turnRingProgress = null;
function paintTurnRing(peak) {
  if (state.micEnabled && peak >= TURN_SPEECH_PEAK) drawingTurn?.speech();
  if (drawingTurn?.pending()) return;
  const next = turnCountdown(turnSpokeAt, {
    peak,
    at: performance.now(),
    silenceMs: state.turnWindowMs,
    blocked:
      !canTakeTurnAction() ||
      state.candidateThinking ||
      state.agentSpeaking ||
      state.agentThinking ||
      !state.micEnabled,
  });
  turnSpokeAt = next.spokeAt;
  paintTurnProgress(next.progress);
}

function paintDrawingTurnProgress(value) {
  // The drawing owns the ring until its handover completes. Speech must not
  // resume an older countdown when the drawing gives the ring back.
  turnSpokeAt = null;
  paintTurnProgress(value);
}

function paintTurnProgress(value) {
  const hidden = value === null;
  if (nodes.turnRing.hidden !== hidden) nodes.turnRing.hidden = hidden;
  const progress = hidden ? null : value.toFixed(3);
  if (progress !== null && progress !== turnRingProgress)
    nodes.turnRing.style.setProperty("--turn-progress", progress);
  turnRingProgress = progress;
}

function hideTurnRing() {
  turnSpokeAt = null;
  turnRingProgress = null;
  nodes.turnRing.hidden = true;
}

/// Over the microphone track the room is sending, for as long as the
/// interview is live. `createMicMeter` keeps it to one meter at a time, and a
/// track that ends is forgotten, so the ring never counts silence on a
/// microphone nobody is hearing. The same track again, as an unmute hands
/// back, keeps the meter it has. A meter that fails leaves the controls
/// working without the ring.
let turnMeter = null;
let turnMeterTrack = null;
function stopTurnRing() {
  turnMeter?.forget();
  turnMeter = null;
  turnMeterTrack = null;
  hideTurnRing();
}

function startTurnRing(stream) {
  const track = stream?.getAudioTracks?.()[0];
  if (track && track === turnMeterTrack) return;
  stopTurnRing();
  if (!track || track.readyState === "ended") return;
  const meter = createMicMeter({
    pool: { stream, setError() {} },
    isFinished: () => state.phase !== "live",
    onLevel: paintTurnRing,
    onFailure: hideTurnRing,
    startMeter: startMediaMeter,
  });
  track.addEventListener?.("ended", () => {
    if (turnMeter === meter) stopTurnRing();
  });
  turnMeter = meter;
  turnMeterTrack = track;
  meter.start();
}

/// A switch only ever runs inside a joined room: before it there is no
/// published track to hand a new input to, and after it the device would be
/// opened for an interview that is over.
function microphoneLive() {
  return state.phase === "live" && Boolean(state.room);
}

/// Read through the room on every switch rather than held, because the
/// publication is LiveKit's and the page never owned a handle to it.
function publishedMicrophone() {
  const source = window.LivekitClient?.Track?.Source?.Microphone;
  return (
    state.room?.localParticipant?.getTrackPublication?.(source)?.track ?? null
  );
}

/// Built on first use rather than at module scope: the select's listener is
/// bound inside `init`, and a const declared below that call is still in its
/// temporal dead zone while `init` awaits.
let microphoneSwitchInstance = null;

function microphoneSwitch() {
  microphoneSwitchInstance ??= createMicrophoneSwitch({
    open: (deviceId) => openMicrophone(navigator.mediaDevices, deviceId),
    streamOf: () => state.localUserStream,
    publishedTrack: publishedMicrophone,
    isLive: microphoneLive,
    micEnabled: () => state.micEnabled,
    onHold: (holding) => {
      state.microphoneSwapHolding = holding;
      // A disconnected swap leaves the recorder on the input LiveKit muted.
      if (!holding && !state.room && localRecording.needsMicrophone)
        setLocalAudioEnabled(state.micEnabled);
    },
    onSwitched: (track, reason) => {
      localRecording.refreshMicrophone();
      // The track the heartbeat, the state poll and the ring read is a new
      // object, so each reader is pointed at it here or it keeps reporting the
      // one that was stopped.
      watchIntegrityTrack(track, "MICROPHONE_STOPPED", "microphone");
      followMicrophoneLoss(track);
      startTurnRing(state.localUserStream);
      watchMutedSpeech();
      void publishIntegrityEvent({
        type: "MICROPHONE_SWITCHED",
        source: "microphone",
        severity: "info",
        detail: switchDetail(reason, track),
      });
      showInputNote(reason === "lost" ? INPUT_NOTES.lost : "");
      void refreshAudioInputs();
    },
    onFailed: (reason, error, outcome, droppedLive) => {
      console.warn("codetrial microphone_switch_failed", error);
      // The input the interview was using was still working and has been
      // dropped, which nothing else in the trail would record: its `stop()`
      // fires no `ended`, and the state poll skips a missing track.
      if (droppedLive) {
        void publishIntegrityEvent({
          type: "MICROPHONE_STOPPED",
          source: "microphone",
          severity: "high",
          detail: "reason=switch_failed",
        });
      }
      if (reason === "lost") showInputNote(INPUT_NOTES.none);
      else if (outcome === "stranded") showInputNote(INPUT_NOTES.stranded);
      else showInputNote(INPUT_NOTES.refused);
      // A stranded switch dropped the input the ring was reading.
      if (outcome === "stranded") {
        startTurnRing(state.localUserStream);
        localRecording.refreshMicrophone();
        // The dropped input was stopped with `stop()`, which fires no `ended`,
        // and a watch whose level source is still loading has no level to find
        // that on, so its clone would keep the device open. With no input
        // left this stops the watch, as `onSwitched` restarts it.
        watchMutedSpeech();
      }
      // Puts the select back on the input still in use, rather than on the
      // one that was refused.
      void refreshAudioInputs();
    },
  });
  return microphoneSwitchInstance;
}

/// An input that ends under a live interview, unplugged or revoked, leaves the
/// candidate talking into nothing with no prompt to answer. The
/// MICROPHONE_STOPPED its integrity listener publishes stays, because the
/// input really did stop; this only moves the interview to the default.
function followMicrophoneLoss(track) {
  track?.addEventListener?.("ended", () => {
    if (!microphoneLive()) return;
    if (state.localUserStream?.getAudioTracks?.()[0] !== track) return;
    void microphoneSwitch().switchTo("", "lost", track);
  });
}

/// A loss whose move to the default failed leaves nothing listening for the
/// microphone to come back, since the `ended` it followed has already fired.
/// A device appearing is the moment one may be usable again, so the move is
/// tried once more whenever no input is live.
function retryMicrophone() {
  if (!microphoneLive()) return;
  const held = state.localUserStream?.getAudioTracks?.()[0] ?? null;
  if (held && held.readyState !== "ended") return;
  void microphoneSwitch().switchTo("", "lost", held);
}

/// The picked row's group, when no other row shares it. Several real inputs of
/// one audio interface share a group, and then the group cannot say which of
/// them the default alias in use is.
function soleGroupOf(select) {
  const group = select.selectedOptions?.[0]?.dataset.groupId;
  if (!group) return null;
  const rows = [...select.options].filter(
    (option) => option.dataset.groupId === group,
  );
  return rows.length === 1 ? group : null;
}

/// Stamps each listing, because `devicechange`, a switch and the join can each
/// start one, and an older listing finishing last would repaint the select
/// with the input that was in use before.
let inputListing = 0;

async function refreshAudioInputs() {
  const request = ++inputListing;
  const current = state.localUserStream?.getAudioTracks?.()[0] ?? null;
  // No `current` is not a reason to stop: that is the stranded state, where the
  // select matters most.
  if (!microphoneLive() || !navigator.mediaDevices?.enumerateDevices) return;
  let devices = [];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    // Listing is a convenience; the input in use keeps working without it.
  }
  // The interview can end, or a switch replace the input, while the browser
  // lists devices; teardown has already hidden the select by then.
  if (
    request !== inputListing ||
    !microphoneLive() ||
    (state.localUserStream?.getAudioTracks?.()[0] ?? null) !== current
  )
    return;
  // An ended input is not in use, so it marks no row as the current one.
  const inUse = current?.readyState === "live" ? current : null;
  const options = inputOptions(devices, {
    deviceId: inUse?.getSettings?.().deviceId,
    groupId: inUse?.getSettings?.().groupId,
    label: inUse?.label,
  });
  const rows = options.map((option) => {
    const element = document.createElement("option");
    element.value = option.deviceId;
    element.dataset.groupId = option.groupId;
    element.textContent = option.label;
    element.selected = option.selected;
    return element;
  });
  // With no row for the input in use, the select would show its first device
  // as if it were, and picking that row fires no `change`. A disabled
  // placeholder in its place makes every device a change. It names the input
  // still in use when there is one, such as a system default no row matches,
  // so a working microphone does not read as missing.
  if (!options.some((option) => option.selected)) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = inUse
      ? inUse.label || "System default"
      : "Choose a microphone";
    placeholder.disabled = true;
    placeholder.selected = true;
    rows.unshift(placeholder);
  }
  nodes.micInputSelect.replaceChildren(...rows);
  // One input is nothing to choose between, and a select with a single row
  // reads as a control that does nothing. The rows already leave out the
  // `default` and `communications` aliases, and keep every real input of a
  // group, so they are the count. With no input live it shows regardless,
  // since picking is then the way out.
  const hide = Boolean(inUse) && options.length < 2;
  // Unplugging down to one input can hide the select while it has focus, which
  // drops focus to the body; the Mic button beside it takes it first.
  if (hide && document.activeElement === nodes.micInputSelect)
    nodes.mic.focus({ preventScroll: true });
  nodes.micInputSelect.hidden = hide;
}

/// Nothing is left to switch once the media stops, so neither the list nor a
/// note about the last switch belongs over the report, and a listing still in
/// flight is told it is stale.
function forgetAudioInputs() {
  inputListing += 1;
  nodes.micInputSelect.hidden = true;
  showInputNote("");
}

function showInputNote(text) {
  nodes.micInputNote.textContent = text;
  nodes.micInputNote.hidden = !text;
  nodes.micInputStatus.textContent = text;
}

function applyThinking(thinking) {
  if (thinking === state.candidateThinking) return;
  state.candidateThinking = thinking;
  nodes.thinking.textContent = thinking ? "Continue" : "Thinking";
  nodes.thinking.setAttribute("aria-pressed", String(thinking));
  nodes.turnStatus.textContent = thinking
    ? "Jim will wait. Speak again or choose Continue when ready. The timer keeps running."
    : "Take your time. Choose Your turn is done to let Jim reply early.";
  recordReplay("lifecycle", {
    state: thinking ? "thinking_started" : "thinking_ended",
  });
}

async function runTests() {
  if (strict) {
    updateRunAvailability();
    if (nodes.run.disabled) return;
  }
  if (!editorOptions.execution) return;
  const room = state.room;
  languageChoiceCommitted = true;
  flushPendingCodePublish();
  state.runningTests = true;
  nodes.run.disabled = true;
  nodes.run.textContent = "Running...";
  setWorkspaceResultsOpen(nodes, true);
  setTestStatus(firstWorkspaceRunnerStatus(state.language));
  if (nodes.candidateCaseInput.value.trim()) {
    // Only a refusal stops the run. A sixth case the cap turned away is not a
    // reason to withhold the judge's cases and the five already added.
    if ((await addCandidateCase()) === "refused") {
      state.runningTests = false;
      updateRunAvailability();
      nodes.run.textContent = "Run tests";
      // The refusal replaces the results on screen, so an earlier run's late
      // send failure no longer has results here to label as unsent.
      resultsRun += 1;
      nodes.resultsLabel.textContent = "Test results";
      nodes.resultsContent.textContent = nodes.candidateCaseStatus.textContent;
      return;
    }
  }

  clearCandidateCaseUndo();
  // A run that will draw results takes the label from any run before it.
  const run = ++resultsRun;
  const codeSnapshot = currentCode();
  const languageSnapshot = state.language;
  const startedAt = new Date();
  const maxRunCount = 10;
  const runProblem = problem;

  const summary = await runBrowserTests(
    runProblem.page,
    codeSnapshot,
    languageSnapshot,
    {
      onStatus: setTestStatus,
      candidateCases: state.candidateCases,
      onJudgeLoaded: (spec) => judgeRecovered(spec, runProblem),
    },
  );

  state.latestSummary = summary;
  state.latestRunSnapshot = {
    code: codeSnapshot,
    language: languageSnapshot,
  };

  state.testHistory.push({
    runNumber: (state.testHistory.at(-1)?.runNumber ?? 0) + 1,
    timestamp: startedAt.toISOString(),
    language: languageSnapshot,
    code: codeSnapshot,
    passed: summary.passed ?? 0,
    total: summary.total ?? 0,
    setupError: summary.setupError ?? null,
    cases: (summary.cases ?? []).map((item) => ({
      label: item.label,
      input: item.input ?? null,
      expected: item.expected ?? null,
      got: item.got ?? null,
      pass: item.pass ?? null,
      error: item.error ?? null,
    })),
  });
  if (state.testHistory.length > maxRunCount) {
    state.testHistory = state.testHistory.slice(-maxRunCount);
  }
  state.testStatus = finalRunnerStatus(summary, state.testStatus);
  renderResults(summary);

  // An edit made while the run went may still wait out its debounce; sent
  // first, the server judges these results against the buffer the candidate
  // now sees rather than the one that ran. Results go only once the server
  // has the latest code send, whichever path started it: sent after an edit
  // that failed, they would be judged against a buffer the server never got.
  // Each run's results follow the run before them, so a rerun cannot
  // overtake them, and End waits on the same chain.
  //
  // Test is credited from the results alone, so results that fail to send (a
  // buffer past the data channel's limit, a dropped link, an outage queue
  // already full) have to say so: the candidate sees results the interviewer
  // never received. Only while no later run has started.
  const notSent = () => {
    if (run !== resultsRun) return;
    nodes.resultsLabel.textContent =
      "Test results (not sent to the interviewer; run again)";
  };
  flushPendingCodePublish();
  if (resultsWaiting >= PUBLISH_QUEUE_MAX) {
    notSent();
  } else {
    resultsWaiting += 1;
    const payload = testPayload(summary);
    const sent = resultsSent
      .then(() => deliverResults(room, payload))
      .finally(() => {
        resultsWaiting -= 1;
      });
    resultsSent = sent.catch(notSent);
  }
  recordReplay("tests", {
    passed: summary.passed,
    failed: Math.max(0, summary.total - summary.passed),
    total: summary.total,
  });
  if (!room && !state.room) {
    addTranscript("you", "I ran the tests.", true);
    addTranscript(
      "interviewer",
      summary.setupError
        ? "I could not run that yet. Check the setup error and keep going."
        : `${summary.passed}/${summary.total} tests passed. Explain what changed.`,
      true,
    );
  }
  state.runningTests = false;
  updateRunAvailability();
  nodes.run.textContent = "Run tests";
}

async function initializeCandidateCases() {
  const activeSessionKey = "codetrial.activeSession";
  const wasActive = Boolean(readStored(activeSessionKey, tabStorage));
  writeStored(activeSessionKey, "1", tabStorage);

  if (!strict && !pageReloaded && wasActive) {
    writeStored(candidateCaseStorageKey, "", tabStorage);
  }
  try {
    const saved =
      strict || (!pageReloaded && wasActive)
        ? []
        : JSON.parse(readStored(candidateCaseStorageKey, tabStorage) || "[]");
    state.candidateCases = Array.isArray(saved)
      ? saved.slice(0, CANDIDATE_CASE_LIMIT)
      : [];
  } catch {
    state.candidateCases = [];
  }
  dropRefusedSavedCases();
  if (state.candidateCases.length) return;
  // A placeholder rather than a value: `runTests` adds whatever the input
  // holds, so a prefilled value became a case the candidate never wrote.
  const pendingJudge = judgePromise;
  const spec = await pendingJudge;
  if (judgePromise === pendingJudge) updateCandidateCaseHint(spec);
}

function updateCandidateCaseHint(spec) {
  if (spec?.cases?.[0]?.input)
    state.candidateCaseHint = JSON.stringify(spec.cases[0].input);
  renderCandidateCasePlaceholder();
}

/// Strict mode keeps no cases across a reload, so it writes nowhere.
function saveCandidateCases() {
  writeStored(
    candidateCaseStorageKey,
    JSON.stringify(state.candidateCases),
    strict ? null : tabStorage,
  );
}

/// Leaves out each restored entry that is not a case, or holds a character
/// the form now refuses, before the list can be used, and says why.
function dropRefusedSavedCases() {
  const reasons = [];
  state.candidateCases = state.candidateCases.filter((testCase) => {
    const refused = Array.isArray(testCase?.input)
      ? refusedSavedCharacter(testCase.input)
      : "no argument array";
    if (refused) reasons.push(`A saved case was removed: it holds ${refused}.`);
    return !refused;
  });
  renderCandidateCases();
  if (!reasons.length) return;
  saveCandidateCases();
  // The status sits inside the closed panel, and a case that vanished with
  // its reason folded away would read as lost.
  nodes.candidateCase.open = true;
  announceWhenHeard(reasons.join(" "));
}

/// A live region inside the inert workspace is not read out, and saved cases
/// are restored while the setup check holds it, so the notice waits for the
/// workspace to be released.
function announceWhenHeard(text) {
  const write = () => {
    nodes.candidateCaseStatus.textContent = text;
  };
  if (!nodes.editorPanel.inert) return write();
  const observer = new MutationObserver(() => {
    if (nodes.editorPanel.inert) return;
    observer.disconnect();
    write();
  });
  observer.observe(nodes.editorPanel, {
    attributes: true,
    attributeFilter: ["inert"],
  });
}

function renderCandidateCasePlaceholder() {
  nodes.candidateCaseInput.placeholder = nodes.hideExamples.checked
    ? ""
    : state.candidateCaseHint;
}

/// Answers "added", "full" or "refused", and writes the status line itself.
///
/// `runTests` has to tell a case the cap refused from a case that was typed
/// wrong: the first still runs, with the judge's cases and the five already
/// added, and the second is the one worth stopping for. It used to tell them
/// apart by checking whether the input box had been cleared and then throwing
/// the status line's own text, so changing that wording changed control flow.
async function addCandidateCase() {
  if (state.candidateCaseAddition) return state.candidateCaseAddition;
  nodes.candidateCaseAdd.disabled = true;
  state.candidateCaseAddition = addCandidateCaseNow();
  try {
    return await state.candidateCaseAddition;
  } finally {
    state.candidateCaseAddition = null;
    nodes.candidateCaseAdd.disabled = false;
  }
}

function candidateCaseFromForm(spec) {
  let field = nodes.candidateCaseInput;
  try {
    const input = parseCandidateCase(spec, field.value);
    field = nodes.candidateCaseExpected;
    const expectedText = field.value.trim();
    const expected = expectedText ? JSON.parse(expectedText) : undefined;

    if (
      expectedText &&
      spec.checker === "palindrome" &&
      typeof expected !== "string"
    ) {
      throw new Error(
        "A palindrome expectation must be a string, or leave it blank to observe the result.",
      );
    }

    return { input, ...(expectedText ? { expected } : {}) };
  } catch (error) {
    field.focus();
    throw error;
  }
}

async function addCandidateCaseNow() {
  if (state.candidateCases.length >= CANDIDATE_CASE_LIMIT) {
    nodes.candidateCaseStatus.textContent = `You can add up to ${CANDIDATE_CASE_LIMIT} cases.`;
    return "full";
  }
  try {
    const spec = await loadCurrentJudge();
    if (state.phase !== "live") {
      nodes.candidateCaseStatus.textContent = "The interview has ended.";
      return "refused";
    }
    const testCase = candidateCaseFromForm(spec);
    state.candidateCases.push(testCase);
    clearCandidateCaseUndo();
    saveCandidateCases();
    nodes.candidateCaseInput.value = "";
    nodes.candidateCaseExpected.value = "";
    nodes.candidateCaseStatus.textContent = "Case added.";
    renderCandidateCases();
    return "added";
  } catch (error) {
    nodes.candidateCaseStatus.textContent = String(error.message || error);
    return "refused";
  }
}

function invalidateCandidateCaseResults() {
  state.latestSummary = null;
  state.latestRunSnapshot = null;
  state.testStatus = "done";
  nodes.resultsLabel.textContent = "Test results";
  nodes.resultsFilter.hidden = true;
  // Keep the initial placeholder in web/interview.html identical.
  nodes.resultsContent.innerHTML =
    '<p class="muted small">Run the test cases any time - Jim sees your results too.</p>';
}

async function saveCandidateCaseEdit() {
  const edit = state.candidateCaseEdit;
  if (!edit || edit.saving || state.candidateCaseAddition) return;

  if (state.runningTests || state.phase !== "live" || codingClosed()) {
    nodes.candidateCaseStatus.textContent = "Cases cannot be edited right now.";
    return;
  }

  edit.saving = true;
  nodes.candidateCaseAdd.disabled = true;
  nodes.candidateCaseCancel.disabled = true;
  let saved = false;
  let judgeLoaded = false;
  let retryLoad = false;

  try {
    const spec = await loadCurrentJudge();
    judgeLoaded = true;

    if (state.candidateCaseEdit !== edit) return;

    if (
      state.runningTests ||
      state.phase !== "live" ||
      codingClosed() ||
      !state.candidateCases[edit.index]
    ) {
      nodes.candidateCaseStatus.textContent =
        "Cases cannot be edited right now.";
      return;
    }

    const replacement = candidateCaseFromForm(spec);
    state.candidateCases[edit.index] = replacement;
    clearCandidateCaseUndo();

    saveCandidateCases();

    invalidateCandidateCaseResults();
    saved = true;
  } catch (error) {
    if (state.candidateCaseEdit === edit) {
      nodes.candidateCaseStatus.textContent = String(error.message || error);
      retryLoad = !judgeLoaded;
    }
  } finally {
    edit.saving = false;
    nodes.candidateCaseAdd.disabled = false;
    nodes.candidateCaseCancel.disabled = false;
  }

  if (retryLoad && state.candidateCaseEdit === edit) {
    nodes.candidateCaseAdd.focus();
  }

  if (saved && state.candidateCaseEdit === edit) {
    cancelCandidateCaseEdit();
    nodes.candidateCaseStatus.textContent = `Case ${edit.index + 1} updated.`;
  }
}

function startCandidateCaseEdit(index) {
  if (state.phase !== "live" || codingClosed()) {
    nodes.candidateCaseStatus.textContent = "Cases cannot be edited right now.";
    return;
  }
  if (state.runningTests || state.candidateCaseAddition) {
    nodes.candidateCaseStatus.textContent =
      "Wait for the current operation to finish before editing a case.";
    return;
  }
  if (state.candidateCaseEdit) {
    nodes.candidateCaseStatus.textContent =
      "Save or cancel the current edit first.";
    return;
  }
  const testCase = state.candidateCases[index];
  if (!testCase) return;

  state.candidateCaseEdit = {
    index,
    inputDraft: nodes.candidateCaseInput.value,
    expectedDraft: nodes.candidateCaseExpected.value,
  };

  nodes.candidateCaseInput.value = JSON.stringify(testCase.input);
  nodes.candidateCaseExpected.value = Object.hasOwn(testCase, "expected")
    ? JSON.stringify(testCase.expected)
    : "";
  nodes.candidateCaseAdd.textContent = "Save changes";
  nodes.candidateCaseCancel.hidden = false;
  nodes.candidateCase.open = true;

  renderCandidateCases();
  updateRunAvailability();
  nodes.candidateCaseStatus.textContent = `Editing case ${index + 1}.`;
  nodes.candidateCaseInput.focus();
}

function cancelCandidateCaseEdit({
  restoreDraft = true,
  returnFocus = true,
} = {}) {
  const edit = state.candidateCaseEdit;
  if (!edit) return;

  state.candidateCaseEdit = null;
  nodes.candidateCaseInput.value = restoreDraft ? edit.inputDraft : "";
  nodes.candidateCaseExpected.value = restoreDraft ? edit.expectedDraft : "";
  nodes.candidateCaseAdd.textContent = "Add case";
  nodes.candidateCaseCancel.hidden = true;

  renderCandidateCases();
  updateRunAvailability();
  nodes.candidateCaseStatus.textContent = "Edit canceled.";

  if (returnFocus) {
    const button = nodes.candidateCaseList.querySelector(
      `[data-edit-case="${edit.index}"]`,
    );
    (button || nodes.candidateCaseAdd).focus();
  }
}

function candidateCaseReadyStatus() {
  return `${state.candidateCases.length}/${CANDIDATE_CASE_LIMIT} cases ready.`;
}

function renderCandidateCases() {
  const editing = state.candidateCaseEdit !== null;

  nodes.candidateCaseList.innerHTML = state.candidateCases
    .map((testCase, index) => {
      const expected = Object.hasOwn(testCase, "expected")
        ? escapeHtml(JSON.stringify(testCase.expected))
        : "Not specified";
      const disabled = editing ? " disabled" : "";

      return `<li><span>Your case ${index + 1}: ${escapeHtml(JSON.stringify(testCase.input))}</span> <span>Expected: ${expected}</span> <button type="button" data-edit-case="${index}" aria-label="Edit case ${index + 1}"${disabled}>Edit</button> <button type="button" data-remove-case="${index}" aria-label="Remove case ${index + 1}"${disabled}>Remove</button></li>`;
    })
    .join("");
  // An empty list announces nothing, so a page that never had a case keeps
  // the live region blank; removeCandidateCase writes the count itself, which
  // is what lets a removal down to zero still announce "0/5 cases ready."
  if (state.candidateCases.length) {
    nodes.candidateCaseStatus.textContent = candidateCaseReadyStatus();
  }
}

function clearCandidateCases() {
  clearCandidateCaseUndo();
  cancelCandidateCaseEdit({
    restoreDraft: false,
    returnFocus: false,
  });
  writeStored(candidateCaseStorageKey, "", tabStorage);
  state.candidateCases = [];
  renderCandidateCases();
  nodes.candidateCaseStatus.textContent = "The interview has ended.";
}

/// Remove a saved case by position. The results panel is reset rather than
/// kept: runBrowserTests labels candidate rows by the position they held at
/// run time, and a removal renumbers every later case, so a kept panel would
/// show a "Your case N" that now names a different case -- the same mismatch
/// the interviewer already holds from the run's topics.tests payload, which
/// nothing here republishes or recalls.
function removeCandidateCase(index) {
  if (codingClosed()) {
    nodes.candidateCaseStatus.textContent =
      "Cases cannot be removed right now.";
    return;
  }
  if (state.candidateCaseEdit) {
    nodes.candidateCaseStatus.textContent =
      "Save or cancel the current edit before removing a case.";
    return;
  }
  // A run in flight is iterating the array it captured at start, and its
  // completion repaints the results panel and publishes it, so a removal taken
  // now is undone a moment later with results that still name the removed
  // case. The run ends on its own in seconds, so the click is refused with the
  // reason rather than queued. The guard lives here rather than in the click
  // listener so a caller that is not the button gets it too.
  if (state.runningTests) {
    nodes.candidateCaseStatus.textContent =
      "Wait for the test run to finish before removing a case.";
    return;
  }
  if (state.candidateCaseAddition) {
    nodes.candidateCaseStatus.textContent =
      "Wait for the case addition to finish before removing a case.";
    return;
  }
  const testCase = state.candidateCases[index];
  if (!testCase) return;
  state.removedCandidateCase = { testCase, index };
  nodes.candidateCaseUndoNotice.hidden = false;
  state.candidateCases = state.candidateCases.filter(
    (_, current) => current !== index,
  );
  saveCandidateCases();
  renderCandidateCases();
  // renderCandidateCases leaves the status alone on an empty list, so the
  // removal path writes the count itself and a removal down to zero is still
  // announced.
  nodes.candidateCaseStatus.textContent = `${candidateCaseReadyStatus()} Undo available.`;
  invalidateCandidateCaseResults();
  const remaining =
    nodes.candidateCaseList.querySelectorAll("[data-remove-case]");
  (
    remaining[Math.min(index, remaining.length - 1)] || nodes.candidateCaseAdd
  ).focus();
}

function clearCandidateCaseUndo() {
  if (state.removedCandidateCase)
    nodes.candidateCaseStatus.textContent =
      nodes.candidateCaseStatus.textContent.replace(/ Undo available\.$/, "");
  state.removedCandidateCase = null;
  if (document.activeElement === nodes.candidateCaseUndo)
    (nodes.candidateCaseAdd.disabled
      ? nodes.candidateCaseInput
      : nodes.candidateCaseAdd
    ).focus();
  nodes.candidateCaseUndoNotice.hidden = true;
}

function undoCandidateCaseRemoval() {
  const removed = state.removedCandidateCase;
  if (!removed || codingClosed()) return;
  if (state.candidateCaseEdit || state.candidateCaseAddition) {
    nodes.candidateCaseStatus.textContent = state.candidateCaseEdit
      ? "Save or cancel the current edit before restoring a case."
      : "Wait for the case addition to finish before restoring a case.";
    return;
  }
  clearCandidateCaseUndo();
  state.candidateCases.splice(removed.index, 0, removed.testCase);
  saveCandidateCases();
  renderCandidateCases();
  invalidateCandidateCaseResults();
  nodes.candidateCaseStatus.textContent = `Case ${removed.index + 1} restored. ${candidateCaseReadyStatus()}`;
  nodes.candidateCaseList
    .querySelector(`[data-edit-case="${removed.index}"]`)
    .focus();
}

function updateRunAvailability() {
  const restoreOff = codingClosed();
  // Disabling the control that has focus drops focus to the body, so a keyboard
  // user is moved first, to the language picker, which this never
  // disables, as the board buttons do.
  if (restoreOff && document.activeElement === nodes.restoreStarter)
    nodes.languageSelect.focus({ preventScroll: true });
  nodes.restoreStarter.disabled = restoreOff;
  if (restoreOff) {
    clearRestoreStatus();
    clearCandidateCaseUndo();
  }
  // Off wherever a press would do nothing: another tab, a locked editor.
  const formatOff = !formatAvailable();
  if (formatOff && document.activeElement === nodes.formatButton)
    nodes.languageSelect.focus({ preventScroll: true });
  nodes.formatButton.disabled = formatOff;
  if (formatOff) clearFormatStatus();
  nodes.run.disabled =
    state.candidateCaseEdit !== null ||
    !editorOptions.execution ||
    (strict && !(state.connected && state.endsAt > 0)) ||
    state.runningTests ||
    codingClosed() ||
    !languages.includes(state.language);
}

function setTestStatus(status) {
  state.testStatus = status;
  renderWorkspaceStatus(nodes, status);
}

function renderResults(summary, contentOnly = false) {
  renderWorkspaceResults(nodes, summary, {
    status: state.testStatus,
    hidePassed: nodes.hidePassedTests.checked,
    diagnostics: diagnosticContext(summary, state.latestRunSnapshot),
    contentOnly,
  });
}

function diagnosticContext(summary, snapshot) {
  if (
    !snapshot ||
    !COMPILED_LANGUAGES.includes(snapshot.language) ||
    summary.diagnostic?.category !== "other"
  )
    return null;
  const lineCount = snapshot.code.split("\n").length;
  return {
    lineCount,
    locations: compilerDiagnosticLocations(summary.setupError, lineCount),
  };
}

function navigateToDiagnostic(location) {
  const status = nodes.resultsContent.querySelector(
    "[data-diagnostic-navigation-status]",
  );
  const snapshot = state.latestRunSnapshot;
  if (
    !snapshot ||
    currentCode() !== snapshot.code ||
    state.language !== snapshot.language
  ) {
    if (status)
      status.textContent =
        "Code or language has changed. Run tests again to navigate to this location.";
    return;
  }
  const line = Number(location.dataset.diagnosticLine);
  const lines = snapshot.code.split("\n");
  if (!Number.isSafeInteger(line) || line < 1 || line > lines.length) return;
  const position = lines
    .slice(0, line - 1)
    .reduce((length, text) => length + text.length + 1, 0);
  nodes.editor.focus();
  nodes.editor.setSelectionRange(position, position);
  const style = getComputedStyle(nodes.editor);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const paddingTop = Number.parseFloat(style.paddingTop);
  if (Number.isFinite(lineHeight) && Number.isFinite(paddingTop)) {
    // While wrapping, a logical line can span several rows, so the line
    // count alone cannot place it. Measure the text above the caret in a
    // mirror of the textarea's width and font instead.
    const rowTop = nodes.editorStack.classList.contains("wrap")
      ? paddingTop + wrappedTextHeight(snapshot.code.slice(0, position), style)
      : paddingTop + (line - 1) * lineHeight;
    nodes.editor.scrollTop = Math.max(
      0,
      rowTop - (nodes.editor.clientHeight - lineHeight) / 2,
    );
  }
  nodes.editor.scrollLeft = 0;
  syncWorkspaceScroll(nodes);
  paintEditor(true);
  if (status) status.textContent = "";
}
function wrappedTextHeight(text, style) {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:pre-wrap;" +
    "overflow-wrap:anywhere;padding:0;border:0;";
  probe.style.width = `${nodes.editor.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)}px`;
  probe.style.font = style.font;
  probe.style.tabSize = style.tabSize;
  probe.textContent = text;
  nodes.editorStack.append(probe);
  const height = probe.offsetHeight;
  probe.remove();
  return height;
}
function addTranscript(speaker, text, final) {
  updateTranscriptSegment(randomId(), speaker, text, final);
}

function updateTranscriptSegment(id, speaker, text, final) {
  state.transcript.upsert(id, speaker, text, final);
}

/// Flushes whatever is queued, each as the kind it is. Running the tests needs
/// both: a switch waiting out its debounce, then any edit behind it.
///
/// A queued switch goes first and leaves as a switch. The edit path used to take
/// whatever was queued, so running the tests inside a switch's debounce window
/// stamped the switch with `at` and wrote the new tab's starter to the editor
/// replay as though the candidate had typed it. The switch's own flush clears
/// the timer, so the edit flush after it finds nothing left to send.
function flushPendingCodePublish() {
  flushPendingLanguagePublish();
  flushPendingEditorPublish();
}

/// Sends a queued edit, and only an edit: a live timer with no switch behind it,
/// which is what "an edit is queued" means. `setLanguage` flushes through this
/// one so that clicking through several tabs still coalesces into the last, and
/// the input debounce ends here when nothing flushed it first.
function flushPendingEditorPublish() {
  if (!codePublishTimer || pendingLanguagePublish) return;
  clearTimeout(codePublishTimer);
  codePublishTimer = null;
  publishCode(Date.now());
  // The same debounce the agent gets. An event per keystroke would be the
  // whole per-interview budget spent on the first ten minutes of typing.
  recordReplay("editor", { code: currentCode(), language: state.language });
}

/// The other half of the same coalescer boundary. A switch waiting out its
/// debounce is sent on its own, carrying the buffer the tab arrived with,
/// before the edit that is about to take over the timer. The agent then sees
/// the tab arrive and the typing land as two packets rather than one it would
/// have to guess about.
function flushPendingLanguagePublish() {
  if (!pendingLanguagePublish) return;
  const pending = pendingLanguagePublish;
  pendingLanguagePublish = null;
  clearTimeout(codePublishTimer);
  codePublishTimer = null;
  // No `at`, and no replay event, because neither is what a switch carries:
  // this sends early exactly what setLanguage's own timer would have sent late.
  // The editor replay stream records what the candidate typed, and a tab
  // arriving with its starter is not that.
  publishCode(undefined, pending.code, pending.language);
}

/// When the page stops waiting for the report and offers to leave. Held against
/// the agent's own deadline by
/// the_browser_escape_hatch_outlasts_the_report_deadline, which reads this
/// declaration: the value lives here, and Rust checks that it clears
/// the generation, wrap-up, Gemini close and delivery bounds rather than
/// keeping copies.
const REPORT_ESCAPE_WAIT_MS = 155000;

/// The two timers that speak for a report nobody has seen yet, held so that a
/// report which arrives can take them back. Both say a wait is still running,
/// and a report that landed and failed to render ends the wait without ending
/// the phase they read, so left armed they overwrite what went wrong with
/// "preparing your report" and then with an offer to retry the provider.
let endingEscape = [];

/// Settles once `end_interview` has been sent. A skip must follow it: sent
/// first, the agent would have no report in progress to cancel and would write
/// one for a page that has already left. The whiteboard and example drawing
/// delay the end until their uploads settle, so this can lag the click.
let endSent = Promise.resolve();

/// A final packet can arrive after the participant's departure notification,
/// particularly from an older agent that leaves without waiting for a receipt.
/// Offering the offline summary immediately lets the candidate disconnect
/// before an evaluation already in transit reaches the page.
const REPORT_DELIVERY_GRACE_MS = 3000;

/// Armed when the interviewer leaves while the page is still waiting, so a
/// second participant event cannot restart the grace it is serving.
let deliveryGrace = 0;

function stopEndingEscape() {
  for (const timer of endingEscape) globalThis.clearTimeout(timer);
  endingEscape = [];
  globalThis.clearTimeout(deliveryGrace);
  deliveryGrace = 0;
}

function endInterview(reason) {
  if (state.phase !== "live" || state.reportReceiving) return;
  // A fast notice can settle readiness while tracks are still publishing. The
  // browser has not started an interview until init installs its deadline.
  const startupPending = Boolean(state.interviewerReadiness) && !state.endsAt;
  const exampleFinished = exampleBoard?.finish();
  state.phase = "ending";
  if (startupPending) {
    state.practiceStartupEnd?.abort();
    state.interviewerReadiness.fail();
    stopLocalMedia();
    state.startupCleanupRoom = state.room ?? state.startupCleanupRoom;
    detachRoom();
  }
  if (strict) updateRunAvailability();
  editorFind.syncLock();
  mutedSpeech.stop();
  // The reminder is about being heard in the interview, which is over.
  nodes.mutedSpeechReminder.hidden = true;
  localRecording.finish(nodes.ending);
  // The hint outranks the ending overlay in the stacking order, so a candidate
  // who ends while it is still up would read the report status through it.
  globalThis.clearTimeout(frameworkHintTimer);
  nodes.frameworkHint.hidden = true;
  // Last event, and flushed now rather than left to the batching timer: the
  // page is about to stop being the kind of page that flushes timers, and an
  // "ended" nobody sent leaves a replay that just stops. Inside a Retry-After
  // window the flush sends nothing and the event still waits on that timer,
  // so a tab closed before the window passes loses it.
  // Waiting results are judged before the end payload arrives. Otherwise
  // only the replay needs the last edit ahead of its "ended" event.
  if (resultsWaiting || state.runningTests) {
    flushPendingCodePublish();
  } else if (codePublishTimer && !pendingLanguagePublish) {
    recordReplay("editor", { code: currentCode(), language: state.language });
  }
  // Before the lifecycle row, so the drawing a candidate was still working on
  // when they pressed End is in the replay ahead of the event that says the
  // interview stopped. The settle timer is about to be irrelevant: this page
  // stops being one that runs timers a moment from now.
  if (whiteboard) {
    clearTimeout(board.settle);
    board.settle = null;
    board.unsentSince = 0;
    // An interview can end with the pointer still down, the timer most often.
    // The open stroke is already in the pixels the final board is cut from,
    // so it is ended here to be in the replay too, and a phase that completed
    // during it is captured rather than left waiting for a pointerup that no
    // longer captures anything.
    board.model.end();
    flushPendingBoardCheckpoints();
    recordBoardOps();
    // The report is frozen as soon as the agent receives `end_interview`, so
    // the current pixels have to enter the stream first. This also covers an
    // interview ended before the next phase checkpoint or settle fired, and is
    // the last retry of any checkpoint still held.
    queueBoardPublish();
  }
  recordReplay("lifecycle", { state: "ended", reason });
  void flushReplay();
  // The end_interview payload carries the final buffer, so drop any debounced
  // code_update still in flight rather than racing it.
  clearTimeout(codePublishTimer);
  codePublishTimer = null;
  pendingLanguagePublish = null;
  clearCandidateCases();
  nodes.end.disabled = true;
  nodes.ending.hidden = false;
  // Only the interviewer answers `end_interview`, so a report is coming only
  // if one is still in the room. Checking for a room was not enough: the
  // candidate's own connection outlives an agent that gave up on Gemini, the
  // banner then tells them to end the interview for their report, and ending
  // it sent the request to nobody and hid the offline summary for the whole
  // escape wait.
  const reportComing =
    !startupPending &&
    Boolean(roomInterviewer(roomParticipants(), state.agentIdentity));
  nodes.forceReport.hidden = reportComing;
  // Only while an agent is writing a report there is something to skip; with
  // none in the room the offline summary follows by itself, once a run still
  // going has finished or OFFLINE_RUN_WAIT_MS has passed.
  nodes.skipReport.hidden = !reportComing;
  startEndingClock();
  if (reportComing) {
    // The wait clears report generation, the timer-driven wrap-up, the Gemini
    // close, and all delivery retries, summed as if none overlapped. An
    // earlier escape can disconnect a packet still in transit; the Rust
    // deadline test holds this number against those bounds.
    endingEscape = [
      setTimeout(() => {
        if (state.phase === "ending")
          nodes.endingDetail.textContent =
            providerUiState("report_generating").message;
      }, 8000),
      setTimeout(() => {
        if (state.phase === "ending") {
          nodes.endingDetail.textContent =
            providerUiState("retry_ready").message;
          nodes.leaveRoom.hidden = false;
          // Offered beside leaving, not instead of it. Past this point the report
          // is not coming, and the two ways out are not equivalent: leaving
          // navigates away and the session is gone, while the offline summary is
          // built from what this page already holds. A candidate who has just sat
          // through a whole interview should not have to pick "leave" to find out
          // there was another option.
          nodes.forceReport.hidden = false;
        }
      }, REPORT_ESCAPE_WAIT_MS),
    ];
  }
  const publishEnd = () => {
    endPublished = true;
    const sent = publish(
      topics.control,
      endInterviewPayload(reason, currentCode(), state.language),
    );
    // A room that left while End waited on the results took the report with
    // it, so the offline summary is offered rather than the escape wait.
    if (!sent && reportComing) throw new Error("room left before the end");
    return sent;
  };
  // No agent evaluation is owed before readiness; the local summary preserves
  // work without asking the agent to grade an interview that never started.
  // Results still waiting on an edit go first: sent after the end, they would
  // reach a report already frozen.
  if (!startupPending) {
    const results = Promise.race([
      activeRun.catch(() => {}).then(() => resultsSent),
      new Promise((done) => setTimeout(done, RESULTS_BEFORE_END_MS)),
    ]);
    const before = whiteboard ? boardUploadsSettled() : exampleFinished;
    endSent = Promise.all([before, results]).then(publishEnd);
    // An end that never left (a full outage queue, a failed drain) leaves no
    // report coming, so the offline summary is offered at once.
    endSent.catch(() => {
      if (
        state.phase === "ending" &&
        !state.reportSkipped &&
        !state.reportUnreadable &&
        !state.reportReceiving
      )
        nodes.forceReport.hidden = false;
    });
  }
  // The offline summary is built from the page's own results, so a run still
  // going is waited for, though not for ever: its judge may never arrive.
  if (!reportComing)
    void Promise.race([
      activeRun.catch(() => {}),
      new Promise((done) => setTimeout(done, OFFLINE_RUN_WAIT_MS)),
    ]).then(() => setTimeout(showReport, 300));
}

/// How long the candidate has been waiting, counted up rather than promised.
///
/// The report is bounded by REPORT_TIMEOUT on the agent, so this never counts
/// far; what it answers is the question a bare spinner cannot, which is whether
/// anything is still happening. Issue 31 was reported as "it took over ten
/// minutes, I could not tell whether it was stuck, so I closed it" -- and most
/// of those minutes were the interview's own clock, not the report.
function startEndingClock() {
  const startedAt = Date.now();
  const paint = () => {
    nodes.endingElapsed.textContent = `Waiting ${formatTime(Math.round((Date.now() - startedAt) / 1000))}`;
  };
  paint();
  globalThis.clearInterval(endingClock);
  endingClock = globalThis.setInterval(paint, 1000);
}

function stopEndingClock() {
  globalThis.clearInterval(endingClock);
  endingClock = 0;
  nodes.endingElapsed.textContent = "";
}

const SKIP_REPORT_CONFIRM =
  "End this interview without waiting for a report? Any report in progress will be discarded and will not be saved.";

/// Wait at most this long for the agent to acknowledge an accepted Skip.
/// If the acknowledgement never arrives, leave anyway: cancellation is
/// best-effort, and a missing packet must not trap the candidate.
const SKIP_REPORT_SEND_WAIT_MS = 3000;
let resolveSkipReportAck = null;

/// "Skip report and exit": the candidate leaves without waiting for, seeing,
/// or saving a report. Tells the agent to drop the one it is writing, then
/// leaves exactly as `leaveRoom` does. Nothing is built from what this page
/// holds, so no offline summary and no history entry exist to be saved.
async function skipReport() {
  if (state.phase !== "ending" || state.reportReceiving) return;
  if (!window.confirm(SKIP_REPORT_CONFIRM)) return;
  // The report may have landed while the dialog was open. Taking a report the
  // candidate is already reading away would be the wrong answer to a click
  // made about a wait.
  if (state.phase !== "ending" || state.reportReceiving) return;
  state.reportSkipped = true;
  // The overlay must show that Skip took effect, or it keeps saying a report
  // is being written. Focus moves to the title first: disabling the button
  // that has it would drop focus to the page body.
  nodes.endingTitle.focus();
  nodes.skipReport.disabled = true;
  nodes.endingTitle.textContent = "Skipping report...";
  nodes.endingDetail.textContent =
    "Letting the interviewer know. This can take a few seconds.";
  nodes.ending.querySelector(".spinner").hidden = true;
  nodes.forceReport.hidden = true;
  nodes.leaveRoom.hidden = true;
  stopEndingEscape();
  let acknowledge;
  const acknowledged = new Promise((resolve) => {
    acknowledge = resolve;
  });
  resolveSkipReportAck = acknowledge;

  void Promise.resolve(endSent)
    .then(() => publish(topics.control, skipReportPayload()))
    .catch(() => {});

  let timeout;
  try {
    await Promise.race([
      acknowledged,
      new Promise((resolve) => {
        timeout = globalThis.setTimeout(resolve, SKIP_REPORT_SEND_WAIT_MS);
      }),
    ]);
  } finally {
    globalThis.clearTimeout(timeout);
    resolveSkipReportAck = null;
  }
  await leaveRoom();
}

function reportLobbyDestination() {
  if (!state.reportPersisted) return LOBBY_PATH;
  return `${LOBBY_PATH}${savedAttemptFragment(state.reportId, saveGeneration)}`;
}

async function leaveRoom(practiceButton = null, destination = null) {
  if (state.downloadingReport || state.leavingRoom) return;
  if (state.phase === "report_recovery") {
    if (state.reportSkipped) {
      reportRecovery.stop();
    } else {
      reportRecovery.finish();
      return;
    }
  }
  if (state.reportReceiving) return;
  if (
    !state.reportPersisted &&
    state.phase === "report" &&
    !window.confirm("This report may not be saved. Leave this page anyway?")
  ) {
    return;
  }
  if (
    practiceButton &&
    !storeReportPracticeFocus(
      tabStorage,
      state.report,
      practiceButton,
      problem?.page,
    )
  ) {
    return;
  }
  // A Practice this whose return was stopped may have left its drill behind.
  if (!practiceButton) consumeSelectedPracticeFocus(tabStorage);
  const retryButton =
    state.phase === "report"
      ? (practiceButton ?? nodes.report.querySelector("#done"))
      : null;
  const status =
    state.phase === "report"
      ? (practiceButton?.parentElement?.querySelector(
          "[data-practice-focus-status]",
        ) ?? nodes.report.querySelector("#report-leave-status"))
      : nodes.endingLeaveStatus;
  if (status) status.textContent = "";
  if (state.leaveFailure) state.leaveFailure.textContent = "";
  state.leavingRoom = true;
  try {
    beforeUnloadGuard.dispose();
    stopEndingClock();
    // The page stays when the return is stopped or fails, so what the outage
    // queue holds is settled here rather than left to the unload.
    detachRoom();
    stopAvatar();
    stopLocalMedia();
    await localRecording.stop();
    const url = destination?.() ?? LOBBY_PATH;
    if (typeof window.navigation?.navigate === "function") {
      // Stop can abort the return before it commits and leave this page active.
      const { committed, finished } = window.navigation.navigate(url);
      void finished.catch(() => {});
      await committed.catch((error) => {
        if (error.name !== "AbortError") throw error;
        restoreRoomDeparture();
      });
    } else {
      window.location.href = url;
      // Without the Navigation API nothing reports a Stop before the lobby
      // answers, so free Done and Download again after a bounded wait. A
      // second Done while the lobby is only slow starts the return again, and
      // a slow Practice this keeps its drill for the lobby that may still come.
      state.leaveTimer = setTimeout(() => {
        if (state.leavingRoom) restoreRoomDeparture({ keepDrill: true });
      }, REQUEST_TIMEOUT_MS);
    }
  } catch {
    restoreRoomDeparture();
    state.leaveFailure = status;
    if (status)
      status.textContent = "Could not return to the lobby. Try again.";
    if (retryButton && document.activeElement === retryButton)
      retryButton.scrollIntoView({ block: "center" });
  }
}

async function showReport() {
  // An arrived report outranks the offline summary, including from the timer
  // `endInterview` sets when no report is expected. One waiting to be retried
  // does too: an end during the join leaves that timer running, and the
  // summary would leave the room the retry needs.
  if (
    state.phase === "report" ||
    state.phase === "report_recovery" ||
    state.reportReceiving
  )
    return;
  // Leaving without a report: the offline summary is a report too, and it is
  // saved to history the same way.
  if (state.reportSkipped) return;
  state.phase = "report";
  // The offline summary is now offered while a room is still up -- it used to
  // be hidden for the whole life of one -- so this is the one report path that
  // can leave the agent in an interview nobody is attending. Receiving an
  // agent report ends assessment; a local summary cannot do that, and the
  // candidate would otherwise still be paying for a Gemini session.
  detachRoom();
  const passed = state.latestSummary?.passed || 0;
  const total = state.latestSummary?.total || 0;
  // Only the candidate's own turns count as having communicated. Jim's greeting
  // is a row in the same transcript, so `transcript.size` was non-zero the
  // instant he said hello, and a candidate who never spoke was scored 70 for
  // communication on the strength of being greeted.
  const candidateTurns = state.transcript
    .values()
    .filter((row) => row.speaker !== "interviewer" && row.text.trim()).length;

  // `state.joinedRoom`, not `state.room`: whether an interviewer was ever
  // present is a different fact from whether the connection survived, and only
  // the first one decides if this browser may score anybody. The rule and the
  // failure it came from live in `sessionReport`.
  state.recordedDecision = null;
  state.report = {
    ...sessionReport({
      joinedRoom: state.joinedRoom,
      interviewStarted: state.endsAt > 0,
      passed,
      total,
      candidateTurns,
      reportUnreadable: state.reportUnreadable,
    }),
    interviewLoop,
    ...(!whiteboard && !editorOptions.execution
      ? { codeExecution: false }
      : {}),
    rounds: [
      {
        kind: "coding",
        budgetMin: codingMinutes,
        status: total > 0 && passed === total ? "complete" : "incomplete",
      },
      {
        kind: "behavioral",
        budgetMin: behavioralMinutes,
        status: interviewLoop === "coding_only" ? "not_configured" : "skipped",
      },
    ],
  };
  const saving = saveHistory();
  try {
    renderReport();
  } catch (error) {
    // Nothing reads the save now, and an unobserved rejection is a warning in
    // the console of a candidate who already has one.
    void saving.catch(() => {});
    reportRenderFailed(error, { offlineSummary: false });
    return;
  }
  renderReportSaveStatus(await saving);
}

/// The overlay left behind when a report could not be drawn, and the ways out
/// that go with it.
///
/// `offlineSummary` is false where the offline summary is the thing that just
/// failed. Offering it again offers the click that produced this, and
/// `renderReport` unhides the report frame before it reaches the parts most
/// likely to throw, so the second failure would leave a half drawn report with
/// no overlay behind it and nothing to press.
function reportRenderFailed(error, { offlineSummary }) {
  console.warn("codetrial report_render_failed", error);
  state.reportUnreadable = true;
  // The ways out below are the fallback for the report that failed, so they
  // have to work again.
  state.reportReceiving = false;
  state.phase = "ending";
  stopEndingClock();
  // Both of these speak for a report still on its way, and nothing is on its
  // way now.
  stopEndingEscape();
  nodes.report.hidden = true;
  nodes.ending.hidden = false;
  nodes.endingDetail.textContent = providerUiState(
    offlineSummary ? "report_unreadable" : "report_undrawable",
  ).message;
  nodes.leaveRoom.hidden = false;
  nodes.forceReport.hidden = !offlineSummary;
  nodes.skipReport.hidden = true;
}

function syncPracticeFocusButtons() {
  for (const button of nodes.report.querySelectorAll("[data-practice-focus]")) {
    button.disabled =
      state.reportReceiving ||
      state.downloadingReport ||
      !state.reportSaveComplete;
  }
}

function renderReport() {
  if (strict) updateRunAvailability();
  editorFind.syncLock();
  // The interview is over. Both report paths, agent-sent and offline, land
  // here, so this is the one place that has to stop the render loop and the
  // one place that has to release the devices. Only the agent-sent path used
  // to call stopLocalMedia, so an offline or forced report left the microphone
  // and camera live, and the integrity heartbeat still sampling, while the
  // candidate was looking at a screen telling them the interview had ended.
  stopAvatar();
  stopLocalMedia();
  // The report makes Jim's stage inert, so Resume audio could no longer be
  // pressed. Not in stopLocalMedia: report recovery stops local media but keeps
  // the room and the stage, where Jim's playback is still retried and tracked.
  audioPlayback.setRoom(null);
  stopEndingClock();
  clearCandidateCases();
  state.categoryComparison = null;
  state.reportSaveComplete = false;
  nodes.ending.hidden = true;
  nodes.report.hidden = false;
  nodes.report.innerHTML = reportMarkup({
    report: state.report,
    problemTitle: problem.title,
    language: state.language,
    code: currentCode(),
    board: finalBoardImage(),
    exampleDrawing: exampleBoard?.image(),
    boardPhases: [...board.snapshots],
    saveResult: null,
    unclearLines: unclearLines(),
    categoryComparison: state.categoryComparison,
  });
  syncPracticeFocusButtons();
  mountFinalCodeCopy(nodes.report, currentCode());
  void loadOriginalProblem(nodes.report, problem.page);
  localRecording.finish(nodes.report);
  // By the loop, not the round's status: the offline summary calls every
  // behavioral round skipped, including one the candidate answered.
  if (interviewLoop !== "coding_only")
    mountBehavioralReview(nodes.report, state.transcript.values());
  state.categoryComparisonReady = updateCategoryComparison(state.report);
}

async function loadReportHistory(categories) {
  const session = await sessionPromise;
  if (session?.signedIn) {
    try {
      const response = await fetch("/api/reports", {
        signal: reportsDeadline(),
      });
      if (response.ok) {
        const body = await response.json();
        if (Array.isArray(body?.reports)) {
          return normalizeProgressEntries(body.reports);
        }
      }
    } catch {
      // Omit the comparison when account history is unavailable.
    }
    return [];
  }
  let entries = readDeviceHistory();
  if (
    categories &&
    needsPageMap(entries, (id) => Object.hasOwn(categories, id))
  ) {
    const pages = await loadPageMap().catch(() => null);
    if (pages) {
      entries = resolveHistoryProblemIds(entries, pages);
    }
  }
  return normalizeProgressEntries(entries);
}

async function updateCategoryComparison(
  report = state.report,
  at = Date.now(),
) {
  if (
    !report ||
    report.incomplete ||
    state.recordedDecision === null ||
    !["HIRE", "NO_HIRE"].includes(report.decision)
  )
    return;
  const categories = await loadCategoryMap().catch(() => null);
  if (!categories) return;
  const history = await loadReportHistory(categories);
  if (state.phase !== "report" || state.report !== report) return;
  const comparison = compareCategoryAttempt(
    history,
    {
      id: state.reportId,
      at,
      problemId: problem.page,
      problemTitle: problem.title,
      interviewMode: mode,
      recordedDecision: state.recordedDecision,
      report,
    },
    categories,
  );
  const markup = categoryComparisonMarkup(state.report, comparison, whiteboard);
  if (!markup) return;
  state.categoryComparison = comparison;
  nodes.report.querySelector(".category-comparison")?.remove();
  const anchor =
    nodes.report.querySelector(".report-debrief") ??
    nodes.report.querySelector(".report-actions");
  anchor?.insertAdjacentHTML("beforebegin", markup);
}

function renderReportSaveStatus(result) {
  const node = nodes.report.querySelector("#report-save-status");
  const status = reportSaveStatus(result);
  node.textContent = status.message;
  node.className = status.className;
  state.reportSaveComplete = true;
  syncPracticeFocusButtons();
  nodes.report.querySelector("#done").disabled = state.downloadingReport;
}

// Overlapping saves may finish out of order. Only the newest one may decide
// whether the current report is safe to leave behind.
let saveGeneration = 0;

/// Resolved to text at save time: saved history keeps no transcript, so a
/// turn id would point at nothing once the report is reopened.
function unclearLines() {
  const marked = new Set(unclearLineIds());
  return unclearLinesOf(
    state.transcript
      .values()
      .filter((row) => marked.has(row.id) && row.text)
      .map((row) => row.text),
  );
}

async function saveHistory(report = state.report) {
  // Covers normal delivery, offline summary, and recovery persistence.
  if (state.reportSkipped) return;
  // The interview id travels with the report so the replay page can put the
  // two beside each other. Reports are keyed by their own id and recordings by
  // theirs, and without this the only thing relating them is the clock.
  //
  // One id per interview, so an outcome saved over a provisional failure
  // replaces it in both stores instead of filing a second attempt.
  // The token response is authoritative for guest mode. A signed-in report
  // is kept on this device as well as in the account; a guest's is kept in
  // neither, and the page tells them to download it. The save generation
  // distinguishes the two copies if one store is behind.
  state.reportId ||= randomId();

  // No language at a whiteboard: nothing is compiled, the tabs are not on
  // screen, and `state.language` is the default nobody chose. Recorded as one,
  // it would filter the candidate's own history by a choice they never made.
  //
  // The code for the same reason: there is none, and an empty string would be
  // shown as an empty editor. history.js keeps it in the short history only.
  const marks = unclearLines();
  const code = whiteboard ? null : currentCode();
  const generation = ++saveGeneration;
  const entry = {
    id: state.reportId,
    reportRevision: generation,
    date: new Date().toISOString(),
    interviewId: state.interviewId,
    problemId: problem.page,
    problemTitle: problem.title,
    difficulty: problem.difficulty,
    language: whiteboard ? "" : state.language,
    durationMin,
    interviewLoop,
    interviewMode: mode,
    report,
    ...(marks.length > 0 && { unclearLines: marks }),
    code,
  };
  // A later save may replace an earlier report under this same id. Keep the
  // warning active until this save itself confirms that Past attempts can
  // reopen the current copy.
  state.reportPersisted = false;
  updateBeforeUnloadGuard();
  const result = await saveReportHistory(entry, {
    persistAccount: !state.isGuest,
  });
  if (generation === saveGeneration && reportIsPersisted(result)) {
    state.reportPersisted = true;
    updateBeforeUnloadGuard();
  }
  return result;
}

async function downloadReport() {
  const button = nodes.report.querySelector?.("#download-report");
  const done = nodes.report.querySelector?.("#done");
  if (state.leavingRoom || state.downloadingReport || button?.disabled) return;
  state.downloadingReport = true;
  syncPracticeFocusButtons();
  if (button) button.disabled = true;
  if (done) done.disabled = true;
  try {
    const [problemPages] = await Promise.all([
      loadPageMapWithin(REQUEST_TIMEOUT_MS),
      within(state.categoryComparisonReady, REQUEST_TIMEOUT_MS),
    ]);
    const at = new Date();
    downloadMarkdown(
      buildMarkdown(at, problemPages),
      reportFilename(problem.page, at),
    );
  } finally {
    state.downloadingReport = false;
    syncPracticeFocusButtons();
    if (button) button.disabled = false;
    // Saving and exporting can finish in either order. Both must settle
    // before Done can leave the report without interrupting either one.
    if (done) done.disabled = !state.reportSaveComplete;
  }
}

function buildMarkdown(at, problemPages) {
  return reportMarkdown({
    report: state.report,
    problemTitle: problem.title,
    problemPage: problem.page,
    problemPages,
    language: state.language,
    code: currentCode(),
    board: finalBoardImage(),
    transcript: state.transcript.values(),
    at: at.toLocaleString(),
    testHistory: state.testHistory,
    unclearLines: unclearLines(),
    unclearIds: unclearLineIds(),
    categoryComparison: state.categoryComparison,
  });
}

/// Gated on `state.connected`, which until now had five assignments and no
/// readers. `state.room` stays set through a reconnect, so gating on it meant
/// the outage window silently discarded test results, the time warning and
/// integrity events while the banner correctly said the connection was down.
///
/// Held rather than dropped. The queue is bounded because an outage long enough
/// to overflow it is one the interview will not survive anyway, and an
/// unbounded one turns a network problem into a memory problem.
const PUBLISH_QUEUE_MAX = 64;
const pendingPublishes = [];

/// The latest code send, whichever path started it, settled once the server
/// has the buffer or the send failed. A run's results wait on it.
let lastCodeSend = Promise.resolve();

/// Every run's results in order, settled once the latest were sent or given
/// up on, so End can wait for them: the agent freezes the report on
/// `end_interview`.
let resultsSent = Promise.resolve();
let activeRun = Promise.resolve();

/// Results waiting to be sent. They never enter the outage queue, where an
/// edit queued after them would reach the server second, so they have a bound
/// of their own.
let resultsWaiting = 0;

/// Which run may relabel the results: only the one started last.
let resultsRun = 0;

/// Set once `end_interview` has gone: the report is frozen, and results that
/// waited past End's bound are not sent after it.
let endPublished = false;

/// How often waiting results look again for a link that is back.
const CONNECTION_POLL_MS = 250;

/// Sends one run's results to `room` once the link is up, the interviewer is
/// ready to hear them (a practice run made while it joins waits), and the
/// server has the buffer the latest code send carried, waiting for any send
/// started meanwhile. A latest send that failed is tried once more, as the
/// pending edit when one waits out its debounce, else as the current buffer;
/// a second failure rejects. With no room at the run (offline practice) the
/// results stay local; a room that left before they went, or an End that went
/// first, rejects.
async function deliverResults(room, payload) {
  if (!room) return;
  let retried = false;
  for (;;) {
    while (
      state.room === room &&
      (!state.connected || state.interviewerReadiness?.pending)
    ) {
      await new Promise((done) => setTimeout(done, CONNECTION_POLL_MS));
    }
    if (state.room !== room) throw new Error("room left");
    const sent = lastCodeSend;
    try {
      await sent;
    } catch (error) {
      if (sent !== lastCodeSend) continue;
      // A retry after the end would put a code update behind it.
      if (retried || endPublished) throw error;
      retried = true;
      flushPendingCodePublish();
      if (lastCodeSend === sent) publishCode();
      continue;
    }
    if (
      state.room !== room ||
      !state.connected ||
      state.interviewerReadiness?.pending
    )
      continue;
    if (endPublished) throw new Error("interview ended");
    flushPendingCodePublish();
    if (sent !== lastCodeSend) continue;
    return sendData(topics.tests, payload);
  }
}

/// Leaves a room for good. Its Disconnected handler then ignores the queue, so
/// every packet still held is rejected here: nothing will drain it, and a run
/// waiting on one of them would wait for ever.
///
/// The room taken here is disconnected at once. `after` is what it still owes,
/// such as a report receipt, and holds the disconnect until that settles,
/// either way. `disconnect: false` is for a room LiveKit has already closed.
/// `stopTracks: false` keeps a microphone the local recording still uses.
function detachRoom({ after, disconnect = true, stopTracks = true } = {}) {
  const { room } = state;
  state.room = null;
  for (const { reject } of pendingPublishes.splice(0))
    reject(new Error("room disconnected"));
  state.connected = false;
  if (!disconnect) return;
  const leave = () => void room?.disconnect?.(stopTracks)?.catch?.(() => {});
  return after ? after.then(leave, leave) : leave();
}

/// How long End waits for a run's results before sending anyway. The end
/// payload carries the final buffer, so a send still stuck past this has lost
/// its race with the end, not the candidate's work.
const RESULTS_BEFORE_END_MS = 2000;

/// How long an offline End waits for a run before the summary goes without it.
/// Longer than the wait above, since here the run is all the summary has to
/// show, and enough for an ordinary run, compiled ones included.
const OFFLINE_RUN_WAIT_MS = 10_000;

/// The send, or one that settles when the outage queue drains: resolved once
/// it went, rejected when the queue was full or its send failed. Marked
/// handled, so a caller that does not wait raises no unhandled rejection; the
/// failure is logged where it happens.
function publish(topic, payload) {
  if (!state.room) return;
  let sent;
  if (state.connected) {
    sent = sendData(topic, payload);
  } else if (pendingPublishes.length >= PUBLISH_QUEUE_MAX) {
    console.warn("codetrial publish_queue_full", topic);
    sent = Promise.reject(new Error("publish queue full"));
  } else {
    sent = new Promise((resolve, reject) =>
      pendingPublishes.push({ topic, payload, resolve, reject }),
    );
  }
  sent.catch(() => {});
  return sent;
}

function sendData(topic, payload) {
  return state.room.localParticipant
    .publishData(new TextEncoder().encode(JSON.stringify(payload)), {
      reliable: true,
      topic,
    })
    .catch((error) => {
      // `end_interview` travels this path, and it is the only signal that
      // produces a real report. Swallowing its failure left the candidate on
      // the "Still working" overlay for 55 seconds with nothing anywhere
      // saying why.
      console.warn("codetrial publish_failed", topic, error);
      throw error;
    });
}

function flushPendingPublishes() {
  if (!state.room || !state.connected) return;
  const queued = pendingPublishes.splice(0, pendingPublishes.length);
  for (const { topic, payload, resolve, reject } of queued)
    sendData(topic, payload).then(resolve, reject);
}

async function publishIntegrityEvent(input) {
  state.integrityPublish = state.integrityPublish
    .then(async () => {
      const room = state.room;
      if (!room) return;
      const event = await integrityEventPayload(input, state.integrityChain);
      if (state.room !== room) return;
      await room.localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify(event)),
        {
          reliable: true,
          topic: topics.integrity,
        },
      );
      if (state.room === room)
        state.integrityChain = { seq: event.seq, hash: event.hash };
    })
    .catch((error) => {
      // The chain cannot resynchronize, so a dropped event costs every later one.
      // Worth a line rather than a shrug.
      console.warn("codetrial integrity_publish_failed", error);
    });
  return state.integrityPublish;
}

function roomParticipants(room = state.room) {
  return [...(room?.remoteParticipants?.values?.() || [])];
}

function updateAgentState() {
  const participants = roomParticipants();
  const agent = roomInterviewer(participants, state.agentIdentity);
  state.interviewerPresent = Boolean(agent);
  const published = agent?.attributes?.["lk.agent.state"];
  audioTiming?.speakingChanged(published === "speaking");
  if (!agent && state.phase === "report_recovery") {
    if (!deliveryGrace) {
      deliveryGrace = setTimeout(() => {
        deliveryGrace = 0;
        if (
          state.phase === "report_recovery" &&
          !roomInterviewer(roomParticipants(), state.agentIdentity)
        ) {
          reportRecovery.finish();
        }
      }, REPORT_DELIVERY_GRACE_MS);
    }
    return;
  }
  if (!agent) {
    setAgentStateLabel("Waiting", false);
    // "Waiting" is honest but useless on its own: it looks identical whether
    // the interviewer has not arrived yet or arrived, greeted, and died. Once
    // Jim has been seen, his absence is a failure the candidate is entitled to
    // know about, rather than a frozen page they keep talking into. It outranks
    // the reconnect notice, which is the other thing that writes about the
    // interviewer: one that left is not coming back on its own, so telling the
    // candidate to hold a thought for it would be worse than telling them
    // nothing.
    if (state.sawAgent) {
      setBanner(
        "interviewer",
        "The interviewer disconnected. Nothing you typed is lost; end the interview to get your report.",
      );
    }
    // An interviewer can leave after endInterview starts waiting, including
    // after exhausting delivery retries. The overlay covers the banner above,
    // so it must offer an exit once no sender remains, after allowing packets
    // already in transit to arrive. A skipped report is not being waited on.
    if (
      state.sawAgent &&
      state.phase === "ending" &&
      !state.reportSkipped &&
      !state.reportReceiving &&
      !state.reportUnreadable &&
      !deliveryGrace
    ) {
      stopEndingEscape();
      deliveryGrace = globalThis.setTimeout(() => {
        // A report that landed in the grace moved the phase on, and one that
        // landed and could not be drawn has already said so in this same
        // spot. Neither is still waiting, and only a wait may be ended here.
        if (state.phase !== "ending" || state.reportUnreadable) return;
        nodes.endingDetail.textContent = providerUiState("retry_ready").message;
        nodes.leaveRoom.hidden = false;
        nodes.forceReport.hidden = false;
      }, REPORT_DELIVERY_GRACE_MS);
    }
    // Logged on the edge, not on the level: this runs for every participant
    // event, including the entirely normal window before the agent arrives.
    // The identities are the one thing that distinguishes "nobody is here"
    // from "somebody is here and isAgent does not recognise them", and no
    // server log can answer that question for the browser.
    if (state.sawAgent) {
      console.warn(
        "codetrial no_interviewer",
        participants.map((each) => each.identity),
      );
    }
    // Deliberately NOT muting the mouth here. Not finding an agent participant
    // is exactly the condition that pinned Jim's jaw shut for whole interviews,
    // and muting on it re-creates that bug in the one case the audio-driven
    // mouth exists to survive. Silence closes the mouth on its own, because the
    // analyser reports no amplitude; only the real interrupt paths mute.
    return;
  }
  // An agent that comes back releases its own slot. Whatever face presence or
  // the connection last said is still in theirs, so the banner falls back to it
  // rather than to blank: the interviewer returning is not evidence about the
  // camera or the network.
  // First sight of the interviewer is the moment the candidate is waiting on it
  // to speak, which is when saying what shape of answer fits is worth a few
  // seconds of screen. Once only: it is an opener, not a reminder.
  if (!state.sawAgent) {
    renderFrameworkProgress();
    showFrameworkHint();
  }
  state.sawAgent = true;
  // The room is visible before media publication finishes. A roster-only
  // duplicate can leave during that window; it has not established a session.
  // SDK reconnect availability does not complete the initial publication.
  // Audio, transcripts and startup notices still pin their sender immediately.
  if (state.initialMediaPublished) state.agentIdentity ||= agent.identity;
  setBanner("interviewer", "");
  // The published attribute and the label are two different questions. The pill
  // has to say something even when the attribute is missing, so it falls back;
  // the mouth must not, because a missing attribute is not a claim of silence.
  const value = published || "listening";
  state.agentSpeaking = value === "speaking";
  state.agentThinking = value === "thinking";
  if (state.agentSpeaking || state.agentThinking) {
    drawingTurn?.reset();
    hideTurnRing();
  }
  state.turnWindowMs = turnWindowMs(agent?.attributes);
  const labels = {
    listening: "Listening",
    thinking: "Thinking...",
    speaking: "Speaking",
  };
  setAgentStateLabel(
    labels[value] || providerUiState("live").label,
    value === "listening",
  );
  // The same three published states the pill shows. The generic Live fallback
  // is availability only. `questioning`, `encouraging`, and
  // `challenging` wait for src/agent.rs to publish lk.avatar.state; inventing
  // them here would be the avatar guessing at the interviewer's intent.
  setAvatarExpression(value);
  // On the change, not on the tick. This runs for every participant event, and
  // an interviewer who stays in one state for a minute is one event, not sixty.
  recordAvatarState(value);
  // Only an agent that actually publishes its state may close the jaw. Muting
  // on the "listening" fallback is the same bug as muting on a missing agent
  // participant: an interviewer whose attribute never arrives, or arrives
  // stale, would talk through the whole interview with his mouth shut. Audio is
  // the signal that cannot lie, and silence closes the mouth on its own.
  if (published) setAvatarSpeaking(published === "speaking");
}

function isCurrentAgent(participant) {
  if (!isAgent(participant)) return false;
  if (!state.agentIdentity) state.agentIdentity = participant.identity;
  return participant.identity === state.agentIdentity;
}

function setAgentStateLabel(label, ready = false) {
  nodes.agentState.textContent = label;
  nodes.agentState.closest(".agent-pill")?.classList.toggle("ready", ready);
}

// The space width each language's starter is written in, measured once from
// the problem itself. A constant cannot drift with Tab, undo, Restore, a paste
// or a language switch the way a measurement of the live buffer did.
const starterIndents = new Map();

function starterIndent(language) {
  if (!starterIndents.has(language)) {
    const starter = problem?.starterCode?.[language];
    // With every syntax-aware feature off the tokenizer is never run; without
    // tokens only comment continuations go unrecognized, and their one-column
    // step does not vote anyway.
    const syntax =
      editorOptions.autoIndent ||
      editorOptions.highlight ||
      editorOptions.autoClose;
    starterIndents.set(
      language,
      starter === undefined
        ? null
        : bufferIndent(
            starter,
            syntax ? tokenize(starter, language).tokens : [],
          ),
    );
  }
  return starterIndents.get(language);
}

/// One level for Tab, or for Enter on the caret's line. The default four
/// spaces is `main`'s editor unchanged. Under another choice, a starter with
/// an indented block sets one width for the buffer: lines with no indentation
/// take it too, so Tab on a blank line of a four-space Python starter steps
/// by four and never puts a tab beside its spaces. The choice applies only
/// where the starter measured nothing, or where the newest Format or Restore
/// still in the undo history is a Format. A tab-indented line keeps tabs, and
/// Enter at the end of a line whose block already has a body matches it.
function indentFor(enter = false) {
  if (indentUnit === INDENT_UNITS[DEFAULT_INDENT]) return indentUnit;
  const value = nodes.editor.value;
  const at = nodes.editor.selectionStart;
  // Only a collapsed caret with nothing after it on the line opens the block
  // below; otherwise that line is not this Enter's body.
  const lineEnd = value.indexOf("\n", at);
  const restOfLine = value.slice(at, lineEnd === -1 ? undefined : lineEnd);
  const body =
    enter && at === nodes.editor.selectionEnd && !restOfLine.trim()
      ? followingIndent(value, at, state.language)
      : null;
  if (body) return body;
  // A formatter writes at the lobby's width, so once its output is in the
  // buffer's history the starter's width no longer describes the buffer.
  const starter = editorHistory.formatted()
    ? null
    : starterIndent(state.language);
  const indent = { unit: starter ?? indentUnit, spaces: starter ?? undefined };
  return enter ? lineIndentUnit(value, at, indent.unit, indent.spaces) : indent;
}

function editorTokens(code, language) {
  if (
    editorTokenCache?.code !== code ||
    editorTokenCache?.language !== language
  ) {
    let cutOff = false;
    let parsed = false;
    const parse = (source, grammar) => {
      const tree = parseSyntax(source, grammar);
      parsed = tree !== null;
      cutOff = !parsed && loadedGrammars.has(grammar);
      return tree;
    };
    editorTokenCache = { code, language, ...tokenize(code, language, parse) };
    const retried =
      editorParseRetry?.code === code && editorParseRetry.language === language;
    if (parsed) editorParseSlow = false;
    else if (cutOff && retried) editorParseSlow = true;
    // A parse past its time budget leaves the scanner's ranges, which misread
    // what only the grammar can tell apart. Parse this buffer once more on the
    // next frame rather than keep them until the next edit; a buffer that
    // overruns again keeps them, and later edits skip the retry until a parse
    // finishes, so a slow buffer costs one retry, not one per keystroke.
    if (cutOff && !retried && !editorParseSlow) {
      requestAnimationFrame(() => {
        // An edit or a switch since then parses on its own; a retry spent
        // here would make that buffer's own cut-off look already retried.
        if (
          editorTokenCache?.code !== code ||
          editorTokenCache.language !== language ||
          state.language !== language ||
          currentCode() !== code
        )
          return;
        editorParseRetry = { code, language };
        editorTokenCache = null;
        editorPaintState.editor = null;
        paintEditor();
      });
    }
  }
  return editorTokenCache;
}

// Input and selectionchange can arrive in the same frame. Read the latest
// buffer once at paint time, rather than parse every intermediate edit.
function scheduleEditorPaint() {
  if (editorPaintState.frame !== null) return;
  editorPaintState.frame = requestAnimationFrame(() => {
    editorPaintState.frame = null;
    paintEditor();
  });
}

/// Repaints the syntax layer and the gutter behind the textarea.
///
/// One read of the buffer rather than two, and the gutter is rebuilt only when
/// the line count actually moves. Typing inside a line is most of what a
/// candidate does and none of it changes the numbers down the side.
///
function paintEditor(showMatch = document.activeElement === nodes.editor) {
  // First, so the scroll sync that ends the paint finds the new marks in place.
  editorFind?.refresh();
  paintWorkspace(
    {
      nodes,
      code: currentCode(),
      language: state.language,
      options: editorOptions,
      tokens: editorTokens,
      cache: editorPaintState,
    },
    showMatch,
  );
}

/// One rem in pixels, read on each call: the browser's font size setting can
/// change while the page is open.
function rootRem() {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/// The shell excludes the scrollbar gutter even when the panels stack.
/// Count the divider while drawing-stack hides it so the columns
/// return only when the divider fits between them again.
function roomForSidebar(rem) {
  const style = getComputedStyle(nodes.shell);
  const padding =
    Number.parseFloat(style.paddingLeft) +
    Number.parseFloat(style.paddingRight);
  return (
    nodes.shell.clientWidth -
    padding -
    (SIDEBAR_NEIGHBOUR_MIN_REM + SIDEBAR_DIVIDER_REM) * rem
  );
}

/// How wide the sidebar may be, in pixels, for the window as it is now: no
/// narrower than it was before it could be resized, no wider than half the
/// window, and never so wide that the panel beside it loses its minimum.
/// Both bounds grow with the root font and the window does not, so `max` is
/// floored at `min`: the layout already lets the minimum win, and a range
/// announced upside down would have End save a width below it.
function sidebarBounds() {
  const rem = rootRem();
  return {
    min: SIDEBAR_MIN_REM * rem,
    max: Math.max(
      SIDEBAR_MIN_REM * rem,
      Math.min(window.innerWidth / 2, Math.floor(roomForSidebar(rem))),
    ),
  };
}

/// How tall the test drawer may be. Its two toggles remain visible at the
/// minimum. At the maximum only a short, still usable editor remains, so long
/// output can fill almost all of the coding area. Their heights are summed
/// because that is the room the divider trades between them.
function testDrawerBounds() {
  const drawerTop = nodes.testDrawer.getBoundingClientRect().top;
  const min =
    nodes.candidateCase.getBoundingClientRect().bottom -
    drawerTop +
    nodes.resultsToggle.getBoundingClientRect().height;
  const room =
    nodes.editorPanel.clientHeight -
    nodes.editorToolbar.offsetHeight -
    nodes.testDrawerResizer.offsetHeight -
    nodes.compileDisclosure.offsetHeight;
  const editorMin = rootRem() * 6;
  return {
    min,
    max: Math.max(min, room - editorMin),
  };
}

function jimStageDocked() {
  return nodes.jimStage.closest(".drawing-captions-below") !== null;
}

function isJimStageControl(target) {
  return target !== nodes.jimStage && nodes.jimStage.contains(target);
}

/// Takes the avatar off a panel too narrow to carry it, or a window, leaving
/// the captions. The window's width alone stopped being enough to tell once
/// the sidebar could be widened: at 1280px the editor can be 592px with the
/// avatar still over it. An expanded Example drawing takes the panel's room
/// the same way, so Jim's stage switches to the compact card. One class
/// for all three, so the stylesheet says what compact looks like once, and
/// the avatar's own width observer pauses and resumes its drawing from the
/// result. On desktop, an expanded drawing also caps the card to the strip
/// beside the reserved drawing. Where that strip cannot hold a readable card,
/// or below the desktop width, the card docks in a row of its own under the
/// drawing instead of covering it. The card floats above the ending wait,
/// but the report covers it and makes it inert.
function compactJimStageBesideNarrowPanel(panel, place, refreshSidebar) {
  const narrowWindow = matchMedia(JIM_STAGE_NARROW_WINDOW);
  const desktopDrawing = matchMedia(JIM_DRAWING_DESKTOP_WINDOW);
  const phoneWindow = matchMedia(JIM_STAGE_PHONE_WINDOW);
  const example = document.querySelector("#example-board");
  const captions = nodes.captionsBar;
  const { moveStage, shell } = nodes;
  const controls = moveStage.closest(".jim-stage-controls");
  const turnRow = nodes.jimStage.querySelector(".turn-row");
  // Keep Tab order in step with the card. Moving the bar can drop focus
  // and reset its scroll. Restore the scroll once the card is in place.
  function dockCaptions(below) {
    const restoreScroll = preserveCaptionScroll();
    const focused = document.activeElement;
    if (below) nodes.jimStage.prepend(captions);
    else turnRow.after(captions);
    if (captions.contains(focused)) focused.focus({ preventScroll: true });
    return restoreScroll;
  }
  let wasExpanded = example?.hasAttribute("data-expanded") === true;
  const fit = (event) => {
    const rem = rootRem();
    const expanded = example?.hasAttribute("data-expanded") === true;
    const justExpanded = expanded && !wasExpanded;
    const justShrank = !expanded && wasExpanded;
    wasExpanded = expanded;
    // Overlays float the card before the panel has necessarily resized.
    const drawingVisible =
      expanded && nodes.ending.hidden && nodes.report.hidden;
    // The splitter caps a choice at the available width. The default
    // track can shrink to its minimum, so only that minimum has to fit.
    const stacked =
      drawingVisible &&
      desktopDrawing.matches &&
      SIDEBAR_MIN_REM * rem > roomForSidebar(rem);
    const movedFocus =
      stacked && document.activeElement === nodes.sidebarResizer;
    if (movedFocus)
      example
        .querySelector('[data-action="expand"]')
        .focus({ preventScroll: true });
    const wasStacked = shell.classList.contains("drawing-stack");
    shell.classList.toggle("drawing-stack", stacked);
    // Expansion changes the gutter. Restoring the sidebar takes width
    // from the editor. Fit both before measuring the strip for the card.
    if (justExpanded || (!justShrank && wasStacked !== stacked))
      refreshSidebar();
    const panelWidth = panel.getBoundingClientRect().width;
    const cardWidth = panelWidth - JIM_DRAWING_RESERVED_REM * rem;
    const strip = cardWidth >= JIM_SELF_VIEW_WIDTH_PX + 1.25 * rem + 2;
    const below =
      drawingVisible && (stacked || !(desktopDrawing.matches && strip));
    const wasDocked = jimStageDocked();
    const restoreScroll = below !== wasDocked ? dockCaptions(below) : null;
    shell.classList.toggle("drawing-captions-below", below);
    // On Shrink the scrollbar can return only after the dock is gone.
    if (justShrank) refreshSidebar();
    nodes.jimStage.style.maxWidth =
      drawingVisible && !below ? `${cardWidth}px` : "";
    const compact =
      narrowWindow.matches ||
      panelWidth < JIM_AVATAR_PANEL_MIN_REM * rem ||
      expanded;
    nodes.jimStage.classList.toggle("compact", compact);
    keepDrawingClearOfLeftCard(example, rem);
    // With a large font even a card above phone width can fill its row.
    // Keep the chosen side for when the card has room to move again.
    controls.hidden =
      below &&
      nodes.jimStage.getBoundingClientRect().width >=
        panel.getBoundingClientRect().width;
    if (
      compact &&
      (document.activeElement === nodes.hideAvatar ||
        ((phoneWindow.matches || controls.hidden) &&
          controls.contains(document.activeElement)))
    )
      nodes.jimStage.focus({ preventScroll: true });
    place();
    restoreScroll?.();
    // Resize can restore Move stage above the focused control. Finish the
    // fit before scrolling the page. A new caption only scrolls the card.
    const active = document.activeElement;
    const reveal =
      event?.type === "resize" || !wasDocked || (stacked && !wasStacked);
    if (stacked && (justExpanded || movedFocus))
      panel.scrollIntoView({ block: "start" });
    else if (below && reveal && nodes.jimStage.contains(active))
      active.scrollIntoView({ block: "nearest" });
  };
  if (window.ResizeObserver) new window.ResizeObserver(fit).observe(panel);
  window.addEventListener("resize", fit);
  narrowWindow.addEventListener("change", fit);
  desktopDrawing.addEventListener("change", fit);
  phoneWindow.addEventListener("change", fit);
  // Expanding and shrinking refit through `onExpandedChange`; the ending wait
  // and the report show and hide themselves with no callback.
  const overlays = new MutationObserver(fit);
  for (const overlay of [nodes.ending, nodes.report])
    overlays.observe(overlay, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
  // Keep the typing position on pointer activation. Keyboard activation keeps
  // focus on the button so the same key can move the stage back.
  moveStage.addEventListener("mousedown", (event) => {
    if (event.button === 0) event.preventDefault();
  });
  // The arrows are hidden from assistive technology, so the name says where
  // the next press sends the stage.
  const nameMoveStage = () => {
    const side = nodes.jimStage.classList.contains("on-left")
      ? "right"
      : "left";
    moveStage.setAttribute("aria-label", `Move stage to the ${side} edge`);
  };
  moveStage.addEventListener("click", () => {
    const onLeft = nodes.jimStage.classList.toggle("on-left");
    writeStored(STAGE_SIDE_KEY, onLeft ? "left" : "", tabStorage);
    nameMoveStage();
    fit();
  });
  // Chromium can drop focus before fit sees the hidden control. WebKit
  // keeps it on the button, which fit handles above.
  controls.addEventListener("focusout", (event) => {
    if (!event.relatedTarget && event.target.getClientRects().length === 0)
      nodes.jimStage.focus({ preventScroll: true });
  });
  // A pen stroke suppresses native focus. Return focus to the drawing
  // unless the volume slider needs the arrow keys.
  const canvas = example?.querySelector("canvas");
  canvas?.addEventListener("gotpointercapture", () => {
    const active = document.activeElement;
    if (
      jimStageDocked() &&
      isJimStageControl(active) &&
      !active.matches(".jim-volume-controls[open] input[type=range]")
    )
      canvas.focus({ preventScroll: true });
  });
  // Reaching a control can scroll the captions out of the card.
  const revealCaptions = (target) => {
    if (jimStageDocked() && !isJimStageControl(target))
      nodes.jimStage.scrollTop = 0;
  };
  // The turn button can disappear in a background tab. Check what still
  // has focus when the window becomes active again.
  const onReturn = () => revealCaptions(document.activeElement);
  nodes.jimStage.addEventListener("focusout", ({ target, relatedTarget }) => {
    if (document.hasFocus()) revealCaptions(relatedTarget);
    else if (jimStageDocked() && isJimStageControl(target))
      window.addEventListener("focus", onReturn, { once: true });
  });
  nodes.jimStage.classList.toggle(
    "on-left",
    pageReloaded && readStored(STAGE_SIDE_KEY, tabStorage) === "left",
  );
  nameMoveStage();
  fit();
  return fit;
}

/// The card's width is in px and the sidebar's in rem, so with a small root
/// font and a narrow sidebar a card moved left reaches past the sidebar into
/// an expanded drawing. The drawing then keeps a strip free on that side, as
/// it does on the right, measured from where the card ends.
function keepDrawingClearOfLeftCard(example, rem) {
  const surface = example?.querySelector(".example-surface");
  let reserve = 0;
  if (
    surface &&
    example.hasAttribute("data-expanded") &&
    matchMedia(JIM_DRAWING_DESKTOP_WINDOW).matches &&
    nodes.jimStage.classList.contains("on-left") &&
    !jimStageDocked()
  ) {
    const start =
      surface.getBoundingClientRect().left -
      Number.parseFloat(getComputedStyle(surface).marginLeft);
    reserve = Math.max(
      0,
      Math.ceil(nodes.jimStage.getBoundingClientRect().right + rem - start),
    );
  }
  document.documentElement.style.setProperty(
    "--jim-drawing-left-reserve",
    `${reserve}px`,
  );
}

/// Keeps Jim's stage under the toolbar the page shows: the editor's, or the
/// whiteboard's once `initWhiteboard` has removed the editor panel. Called
/// after that, because an observed toolbar that leaves the page measures as
/// zero and would pull the stage to the top. Either toolbar can wrap to a
/// second row, and a fixed `top` cleared only the first, so Run tests ended up
/// under the avatar. A stage that cannot fit becomes page-positioned instead:
/// fixing it outside the viewport makes its controls unreachable by scrolling.
/// Its height is observed too, because captions can change the fit mid-turn.
/// A docked card is already in the page's flow. It scrolls internally and
/// needs no .scrollable class. A refit can call the returned function again.
function placeJimStageBelowToolbar(toolbar) {
  const panel = toolbar.closest(".editor-panel, .board-panel");
  const place = () => {
    // Keep the anchor at rest when either scrolling surface moves the toolbar.
    const bottom = Math.ceil(
      toolbar.getBoundingClientRect().bottom + window.scrollY + panel.scrollTop,
    );
    document.documentElement.style.setProperty(
      "--jim-stage-top",
      `${bottom + JIM_STAGE_TOOLBAR_GAP_PX}px`,
    );
    // Measure the floating position even after a short window made the stage
    // scrollable, so widening or shortening its contents can restore it.
    nodes.jimStage.classList.remove("scrollable");
    const stage = nodes.jimStage.getBoundingClientRect();
    const docked = jimStageDocked();
    // A shorter card can clip a control that already has focus. Scroll
    // just the card, leaving the page and the reader's place alone.
    const active = document.activeElement;
    if (docked && isJimStageControl(active)) {
      const focus = active.getBoundingClientRect();
      if (focus.top < stage.top || focus.bottom > stage.bottom)
        nodes.jimStage.scrollTop +=
          (focus.top + focus.bottom - stage.top - stage.bottom) / 2;
    }
    document.documentElement.style.setProperty(
      "--jim-stage-height",
      `${Math.ceil(stage.height)}px`,
    );
    nodes.jimStage.classList.toggle(
      "scrollable",
      !docked && (stage.top < 0 || stage.bottom > window.innerHeight),
    );
    // Measured again: becoming scrollable can move the stage.
    reserveJimStageInPage(nodes.jimStage.getBoundingClientRect());
  };
  const observer = new window.ResizeObserver(place);
  observer.observe(toolbar);
  observer.observe(nodes.jimStage);
  // These rows can push a focused control down without growing the capped card.
  observer.observe(nodes.captionsBar);
  observer.observe(nodes.selfView);
  // A late track can hide the slider and hand focus to Mute without scrolling.
  observer.observe(nodes.jimVolumeRow);
  observer.observe(nodes.audioPlaybackNotice);
  place();
  return place;
}

/// Gives the page room past its end where a card spans most of the editor and
/// the page, not the editor, scrolls, as on a phone: the last rows and the
/// caret typing there can then scroll above the card. The card takes the same
/// width on either side, so the room does not depend on Move stage. In the
/// desktop shell, one window tall from 1024px up, the editor's own panel
/// scrolls, and the editor keeps its full width under the stage.
function reserveJimStageInPage(stage) {
  const stack = nodes.editorStack;
  let room = 0;
  if (
    stack.isConnected &&
    !matchMedia(JIM_DRAWING_DESKTOP_WINDOW).matches &&
    // A stage that scrolls with the page sits under the toolbar, not at the
    // end, and a docked one is already below everything it could cover.
    !nodes.jimStage.classList.contains("scrollable") &&
    !jimStageDocked()
  ) {
    const editor = stack.getBoundingClientRect();
    const across =
      Math.min(stage.right, editor.right) - Math.max(stage.left, editor.left);
    if (stage.width > 0 && across > editor.width / 2)
      room =
        Math.max(0, Math.ceil(window.innerHeight - stage.top)) +
        JIM_STAGE_PAGE_GAP_PX;
  }
  document.documentElement.style.setProperty(
    "--jim-stage-reserve-page",
    `${room}px`,
  );
}

function editorFontSize() {
  return nodes.editorStack.style
    .getPropertyValue("--editor-font-size")
    .replace(/rem$/, "");
}

/// How long the board has to be still before the interviewer is sent it.
///
/// One second after the last stroke ends, which is roughly the pause a person
/// leaves between finishing a shape and starting the next one. Shorter sends a
/// half-drawn diagram; much longer and the interviewer is asking about a board
/// the candidate has already moved on from.
const BOARD_SETTLE_MS = 1000;

/// The longest a board waits to be sent while strokes keep landing; see
/// `scheduleBoardPublish`. Well inside the silence the interviewer waits out
/// before prompting a candidate who has gone quiet.
const BOARD_MAX_SETTLE_MS = 4000;

/// The longest the end of an interview, or the queue a reconnect releases,
/// waits for board uploads ahead of it; see `boardUploadsSettled`.
const BOARD_UPLOAD_WAIT_MS = 2000;

/// Builds the board panel and puts it where the editor was.
function initWhiteboard() {
  nodes.editorPanel.remove();
  nodes.boardPanel.hidden = false;
  board.pages = createBoardPages();
  board.pageIndex = 0;
  board.model = board.pages.get(board.pageIndex);
  board.context = nodes.board.getContext("2d");
  nodes.board.setAttribute("aria-label", "Whiteboard page 1");
  nodes.boardPageSelect.addEventListener("change", () => {
    selectBoardPage(nodes.boardPageSelect.selectedIndex);
  });
  nodes.boardAddPage.addEventListener("click", addBoardPage);
  // A held Enter clicks again on every repeat, and a page cannot be removed.
  nodes.boardAddPage.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
  paintBoardPageControls();
  for (const { color, name } of PEN_COLORS) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "board-color";
    swatch.style.background = color;
    swatch.dataset.color = color;
    swatch.setAttribute("aria-label", `${name} pen`);
    swatch.setAttribute("aria-keyshortcuts", "P");
    swatch.title = `${name} pen (P)`;
    swatch.addEventListener("click", () => selectPen(color));
    nodes.boardPens.append(swatch);
  }
  nodes.boardEraser.addEventListener("click", () =>
    selectTool(board.tool === "eraser" ? "pen" : "eraser"),
  );
  nodes.boardText.addEventListener("click", () => selectTool("text"));
  for (const [index, width] of ERASER_WIDTHS.entries()) {
    const size = document.createElement("button");
    size.type = "button";
    size.className = "board-size";
    size.dataset.width = String(width);
    size.setAttribute(
      "aria-label",
      `${["Small", "Medium", "Large"][index] ?? width} eraser`,
    );
    size.title = size.getAttribute("aria-label");
    // The dot grows with the square root of the width, so the large size
    // still fits the toolbar and the three stay visibly different.
    const dot = document.createElement("span");
    const diameter = `${Math.round(Math.sqrt(width) * 2.1)}px`;
    dot.style.width = diameter;
    dot.style.height = diameter;
    size.append(dot);
    size.addEventListener("click", () => selectEraserWidth(width));
    nodes.boardEraserSizes.append(size);
  }
  // The eraser cursor is drawn at the size it erases, which depends on how
  // wide the panel is laying the board out.
  nodes.board.addEventListener("pointerenter", paintBoardCursor);
  window.addEventListener("resize", paintBoardCursor);
  paintToolState();
  for (const [button, action, shortcut, hint] of [
    [
      nodes.boardUndo,
      "undo",
      mac ? "Meta+Z" : "Control+Z",
      mac ? "Cmd+Z" : "Ctrl+Z",
    ],
    [
      nodes.boardRedo,
      "redo",
      mac ? "Meta+Shift+Z" : "Control+Y Control+Shift+Z",
      mac ? "Cmd+Shift+Z" : "Ctrl+Y / Ctrl+Shift+Z",
    ],
    [nodes.boardClear, "clear"],
  ]) {
    button.addEventListener("click", () => editBoard(action));
    if (shortcut) {
      button.setAttribute("aria-keyshortcuts", shortcut);
      button.title = `${button.textContent.trim()} (${hint})`;
    }
  }
  nodes.boardPanel.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229
    )
      return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      target.isContentEditable ||
      target.closest('input, textarea, [role="textbox"]') ||
      // The page selector is the board's own control, so the board's
      // shortcuts run from it; a digit is none and reaches its type-ahead.
      (target.closest("select") && target !== nodes.boardPageSelect) ||
      (target !== nodes.board && !target.closest(".board-toolbar"))
    )
      return;

    const printable = /^[\x20-\x7e]$/.test(event.key);
    if (!printable && !/^[^\x00-\x7f]$/u.test(event.key)) return;
    const key = shortcutKey(event);

    if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (boardLocked() || board.pointers.held()) return;
      if (key === "p") {
        if (board.tool !== "pen") {
          selectPen(board.color);
        } else {
          const index = PEN_COLORS.findIndex(
            ({ color }) => color === board.color,
          );
          selectPen(PEN_COLORS[(index + 1) % PEN_COLORS.length].color);
        }
      } else if (key === "e") {
        if (board.tool !== "eraser") {
          selectTool("eraser");
        } else {
          const index = ERASER_WIDTHS.indexOf(board.eraserWidth);
          selectEraserWidth(ERASER_WIDTHS[(index + 1) % ERASER_WIDTHS.length]);
        }
      } else if (key === "t") {
        selectTool(board.tool === "text" ? board.previousNonTextTool : "text");
      } else {
        return;
      }
      event.preventDefault();
      return;
    }

    const action = historyKeystroke(event, mac);
    if (action && editBoard(action)) event.preventDefault();
  });
  bindBoardPointer();
  paintBoard();
}

/// What the page controls say once every page is in use.
const BOARD_PAGE_LIMIT = `Maximum of ${MAX_PAGES} pages reached.`;

function paintBoardPageControls(message = "") {
  cancelAnimationFrame(boardPageStatusFrame);
  boardPageStatusFrame = 0;
  const count = board.pages.count();
  while (nodes.boardPageSelect.options.length < count) {
    const index = nodes.boardPageSelect.options.length;
    const option = document.createElement("option");
    option.textContent = String(index + 1);
    nodes.boardPageSelect.append(option);
  }
  nodes.boardPageSelect.selectedIndex = board.pageIndex;
  // The text draft stays out, so a click still gets the refusal message.
  const blocked = boardPageEditBusy();
  nodes.boardPageSelect.disabled = blocked;
  nodes.boardAddPage.disabled = blocked || count >= MAX_PAGES;
  // The status floats over the canvas, so the limit lasts only on the disabled
  // Add page, whose pages cannot be removed; the status says it as the last
  // page is added, and the next stroke clears it, as it does "Page 2 added.".
  if (count >= MAX_PAGES) nodes.boardAddPage.title = BOARD_PAGE_LIMIT;
  if (nodes.boardPageStatus.textContent !== message)
    nodes.boardPageStatus.textContent = message;
}

/// Whether the board is locked or mid-gesture, which disables the page
/// controls; `boardPageNavigationBlocked` adds the text draft.
function boardPageEditBusy() {
  return boardLocked() || board.model.isDrawing() || board.pointers.held();
}

function boardPageNavigationBlocked() {
  return (
    boardPageEditBusy() || board.textDraft?.busy() || board.textDraft?.active()
  );
}

/// Says why a page action was refused. A live region speaks only when its text
/// changes, so a refusal repeated word for word empties the line and sets it
/// again a frame later, as the stroke limit does; any repaint before then
/// cancels it.
function refuseBoardPage(message) {
  if (nodes.boardPageStatus.textContent !== message) {
    paintBoardPageControls(message);
    return;
  }
  cancelAnimationFrame(boardPageStatusFrame);
  nodes.boardPageStatus.textContent = "";
  boardPageStatusFrame = requestAnimationFrame(() => {
    boardPageStatusFrame = 0;
    paintBoardPageControls(message);
  });
}

/// Why a page cannot be changed or added now; `action` names the attempt.
function boardPageRefusal(action) {
  return board.textDraft?.active()
    ? `Confirm or cancel the text label before ${action}.`
    : `Finish the current action before ${action}.`;
}

function selectBoardPage(index) {
  if (!Number.isInteger(index) || !board.pages.get(index)) {
    refuseBoardPage("That whiteboard page is unavailable.");
    return false;
  }
  if (index === board.pageIndex) {
    paintBoardPageControls();
    return true;
  }
  if (boardPageNavigationBlocked()) {
    refuseBoardPage(boardPageRefusal("changing pages"));
    return false;
  }
  board.model.end();
  flushPendingBoardCheckpoints();
  // A stroke still settling is uploaded with the page it was drawn on: the
  // upload below sends only the new page, and `read_board` re-sends the page
  // on screen, so cancelling the settle would leave it unseen. Read after the
  // checkpoints, which upload the page themselves. A page with a held board is
  // uploaded too, so a fresh capture replaces that board: a checkpoint taken
  // since does not, and the older board would be retried after it. So is a
  // page only a checkpoint still on its way covers.
  const unsent =
    board.settle !== null ||
    board.unsentSince !== 0 ||
    board.heldPages.has(board.pageIndex) ||
    board.checkpointOnlyPages.has(board.pageIndex);
  if (unsent) publishSettledBoard();
  else recordBoardOps();
  board.pageIndex = index;
  board.model = board.pages.get(index);
  // The switch itself, so a replay shows the page the interviewer was sent.
  recordReplay("board", { ops: [], page: index });
  nodes.board.setAttribute("aria-label", `Whiteboard page ${index + 1}`);
  paintBoardKeepingFocus();
  queueBoardPublish("", 0, true);
  return true;
}

function addBoardPage() {
  if (boardPageNavigationBlocked()) {
    refuseBoardPage(boardPageRefusal("adding a page"));
    return;
  }
  const index = board.pages.add();
  if (index < 0) {
    paintBoardPageControls(BOARD_PAGE_LIMIT);
    return;
  }
  // Focus stays on Add page and the new page is blank, so say what happened;
  // the last page says the limit instead.
  if (selectBoardPage(index))
    paintBoardPageControls(
      board.pages.count() < MAX_PAGES
        ? `Page ${index + 1} added.`
        : BOARD_PAGE_LIMIT,
    );
}

/// Mouse, pen and finger alike; `createPointerGate` decides which pointer
/// draws and keeps a resting palm off the board while a pen is down. The
/// canvas sets `touch-action: none`, so a finger draws instead of scrolling.
///
/// The pointer is captured on the way down, which is what keeps a stroke
/// attached to the canvas when the candidate draws off the edge of it -- the
/// alternative is a line that stops at the border and a stroke that never
/// ends.
function bindBoardPointer() {
  board.textDraft = mountBoardText(nodes.board, {
    pointers: board.pointers,
    active: () => board.tool === "text" && !board.model.isDrawing(),
    locked: boardLocked,
    // A refusal the draft caused is stale once it closes; at the last page it
    // gives way to the limit, which is what a page action says there.
    closed: () =>
      paintBoardPageControls(
        nodes.boardPageStatus.textContent && board.pages.count() >= MAX_PAGES
          ? BOARD_PAGE_LIMIT
          : "",
      ),
    commit(label) {
      const changed = applyBoardEdit(board.model.addText(label));
      if (changed) flushPendingBoardCheckpoints();
      return changed;
    },
  });
  nodes.board.addEventListener("pointerdown", (event) => {
    if (boardLocked()) return;
    const claim = board.pointers.down(event);
    if (!claim) return;
    if (claim === "replace") board.model.cancel();
    const point = boardPoint(nodes.board, event);
    if (
      !board.model.begin(
        board.tool,
        board.color,
        point.x,
        point.y,
        board.eraserWidth,
      )
    ) {
      board.pointers.up(event);
      // The ceiling is the only stroke `begin` refuses, and an erasure meets
      // it too. Without a word the pen just looks broken, and the eraser, the
      // obvious way to make room, does nothing either.
      if (board.model.strokeCount() >= MAX_STROKES) {
        // A live region speaks only when its text changes, so a repeated
        // refusal empties the line and sets it again a frame later.
        // `paintBoard` cancels that frame once the reason is gone.
        nodes.boardStatus.textContent = "";
        cancelAnimationFrame(boardStatusFrame);
        boardStatusFrame = requestAnimationFrame(() => {
          boardStatusFrame = 0;
          nodes.boardStatus.textContent = MAX_STROKES_MESSAGE;
        });
      }
      paintBoard();
      return;
    }
    // A stroke is under way, so the board is not settled. Left running, the
    // timer from the previous stroke would export this one half-drawn.
    clearTimeout(board.settle);
    board.settle = null;
    nodes.board.setPointerCapture(event.pointerId);
    event.preventDefault();
    nodes.board.focus({ preventScroll: true });
    paintBoard();
  });
  nodes.board.addEventListener("pointermove", (event) => {
    if (!board.pointers.owns(event) || !board.model.isDrawing()) return;
    const point = boardPoint(nodes.board, event);
    if (board.model.extend(point.x, point.y)) paintBoard();
  });
  for (const ending of ["pointerup", "pointercancel"]) {
    nodes.board.addEventListener(ending, (event) => {
      if (!board.pointers.up(event) || !board.model.end()) return;
      if (nodes.board.hasPointerCapture?.(event.pointerId)) {
        nodes.board.releasePointerCapture(event.pointerId);
      }
      paintBoard();
      scheduleBoardPublish();
      flushPendingBoardCheckpoints();
    });
  }
}

function selectPen(color) {
  board.color = color;
  selectTool("pen");
}

function selectTool(tool) {
  if (tool !== "text") board.previousNonTextTool = tool;
  board.tool = tool;
  paintToolState();
}

function selectEraserWidth(width) {
  board.eraserWidth = width;
  selectTool("eraser");
}

/// The toolbar and the cursor, from `board` alone, so no selector has to
/// remember which other controls it un-presses.
function paintToolState() {
  board.textDraft?.refresh();
  const erasing = board.tool === "eraser";
  for (const swatch of nodes.boardPens.querySelectorAll(".board-color")) {
    swatch.setAttribute(
      "aria-pressed",
      String(board.tool === "pen" && swatch.dataset.color === board.color),
    );
  }
  nodes.boardEraser.setAttribute("aria-pressed", String(erasing));
  nodes.boardText.setAttribute("aria-pressed", String(board.tool === "text"));
  for (const size of nodes.boardEraserSizes.children) {
    size.setAttribute(
      "aria-pressed",
      String(erasing && Number(size.dataset.width) === board.eraserWidth),
    );
  }
  paintBoardCursor();
}

/// A circle the size of what the eraser will take out, in place of the
/// crosshair, which says nothing about how much a drag is about to remove.
///
/// Scaled from board pixels to the canvas's laid-out size. Browsers refuse a
/// cursor image past 128 pixels, so the large size is capped below that on a
/// very wide panel; the circle is then a little small, never missing.
function paintBoardCursor() {
  if (board.tool !== "eraser") {
    nodes.board.style.cursor = "";
    return;
  }
  const bounds = nodes.board.getBoundingClientRect();
  const scale = bounds.width ? bounds.width / BOARD_WIDTH : 1;
  const diameter = Math.min(
    120,
    Math.max(6, Math.round(board.eraserWidth * scale)),
  );
  const size = diameter + 2;
  const centre = size / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${centre}" cy="${centre}" r="${diameter / 2}" fill="rgba(255,255,255,0.6)" stroke="#555" stroke-width="1"/></svg>`;
  nodes.board.style.cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round(centre)} ${Math.round(centre)}, crosshair`;
}

/// Button and keyboard edits share the pointer's editing restrictions.
function editBoard(action) {
  if (boardLocked() || board.model.isDrawing()) return false;
  return applyBoardEdit(board.model[action]());
}

/// Repaints after an edit that changed something, and sends the board on.
///
/// Undo, redo and clear all go through here because all three change what the
/// interviewer should be looking at. A clear that was not published leaves
/// them asking about a diagram that is no longer on the board.
function applyBoardEdit(changed) {
  if (!changed) return false;
  paintBoardKeepingFocus();
  scheduleBoardPublish();
  return true;
}

/// Repaints after the candidate's own edit, and gives the board focus that
/// had none: the edit came from the board, so that is where focus belongs.
function paintBoardKeepingFocus() {
  const unfocused = document.activeElement === document.body;
  paintBoardKeepingControlFocus();
  if (unfocused) nodes.board.focus({ preventScroll: true });
}

/// Repaints, and moves focus to the board when the repaint disabled the
/// toolbar control that had it: Undo or Clear on an emptied page, Add page at
/// the last page, a page control when the behavioral round locks the board.
/// Focus dropped to the page would take the board shortcuts with it; focus
/// anywhere else stays where it is.
function paintBoardKeepingControlFocus() {
  const owner = document.activeElement;
  const control = nodes.boardToolbar.contains(owner);
  paintBoard();
  if (control && owner.disabled) nodes.board.focus({ preventScroll: true });
}

function paintBoard() {
  board.textDraft?.refresh();
  board.painter.paint(
    board.context,
    board.model.strokes(),
    board.model.isDrawing(),
  );
  const locked = boardLocked();
  nodes.boardUndo.disabled = locked || !board.model.canUndo();
  nodes.boardRedo.disabled = locked || !board.model.canRedo();
  nodes.boardClear.disabled = locked || board.model.strokeCount() === 0;
  // Whatever freed a slot (Undo, Clear board) also takes away the reason the
  // limit message was shown, and a locked board offers neither way out. A
  // message still waiting for its frame goes with it.
  if (locked || board.model.strokeCount() < MAX_STROKES) {
    cancelAnimationFrame(boardStatusFrame);
    boardStatusFrame = 0;
    nodes.boardStatus.textContent = "";
  }
  paintBoardPageControls();
}

/// Whether the board takes edits: not until the connect attempt has settled,
/// not once the behavioral round has started, and not once the interview has
/// ended.
///
/// Before the room is joined, the replay is not yet recording and there is no
/// room to send a board to, so a stroke drawn then would be missing from the
/// replay, a later undo in the replay would take off the wrong one, and the
/// interviewer would not see the board until the next stroke. The behavioral
/// round disables the editor, and the board follows it. And an ended interview
/// has already sent its final board.
function boardLocked() {
  return (
    !board.ready || frameworkRound === "behavioral" || state.phase !== "live"
  );
}

/// Restarts the settle timer. A candidate drawing steadily therefore sends
/// nothing until they pause, which is the point: the interviewer is meant to
/// see finished thoughts, not every stroke of them.
///
/// Up to a point. Steady handwriting leaves gaps shorter than the settle, and
/// waiting for a pause that never comes left the interviewer on a stale board
/// and let the silence nudge interrupt a candidate who was busy writing. So a
/// board unsent for `BOARD_MAX_SETTLE_MS` goes out at the next stroke's end,
/// which is still never in the middle of one.
function scheduleBoardPublish() {
  // Every edit comes through here, strokes, text, undo, redo and clear, and a
  // page switch does not.
  board.edited = nextBoardCapture(board.edited);
  clearTimeout(board.settle);
  board.settle = null;
  board.unsentSince ||= Date.now();
  if (Date.now() - board.unsentSince >= BOARD_MAX_SETTLE_MS) {
    publishSettledBoard();
    return;
  }
  board.settle = setTimeout(publishSettledBoard, BOARD_SETTLE_MS);
}

function publishSettledBoard() {
  clearTimeout(board.settle);
  board.settle = null;
  board.unsentSince = 0;
  recordBoardOps();
  queueBoardPublish();
}

/// Captures every newly completed coding phase at the board.
///
/// The control packet is an accumulating list, not a transition, so compare it
/// with the phases already captured. Only the six coding ids are accepted; an
/// untrusted control packet cannot turn an arbitrary string into a report
/// attachment or a replay label.
function captureBoardCheckpoints(phases) {
  if (!whiteboard) return;
  const taken = [];
  for (const id of uncapturedBoardPhases(phases, board.checkpoints)) {
    board.checkpoints.add(id);
    if (board.model.isDrawing()) {
      board.pendingCheckpoints.push(id);
      continue;
    }
    taken.push(id);
  }
  checkpointBoards(taken);
}

function flushPendingBoardCheckpoints() {
  if (board.model.isDrawing()) return;
  checkpointBoards(board.pendingCheckpoints.splice(0));
}

/// Freezes each phase in turn, then sends the page on screen once if any of
/// them showed every page with ink: a reconnect can deliver all six steps at
/// once, and the agent reads only so many board streams.
function checkpointBoards(phases) {
  let shownPage = false;
  for (const phase of phases) shownPage = checkpointBoard(phase) || shownPage;
  if (shownPage) queueBoardPublish();
}

/// Freezes one phase before the candidate can clear or change the board.
///
/// An empty operation list is intentional: the phase marker still names the
/// board state produced by every earlier operation. The JPEG is captured now,
/// before it joins the serialized upload chain, so a slow earlier stream cannot
/// make this checkpoint photograph a later drawing.
///
/// The step's work can be on any page: Repeat is recorded seconds after it is
/// said, by when the candidate may be on a new page. So while a page off
/// screen holds ink the checkpoint shows every page with ink, and the agent,
/// told by the `other_strokes` it carries, keeps it for the report alone.
/// Returns whether it did, so that `checkpointBoards` sends the page on screen
/// after it as an ordinary board for the interviewer.
function checkpointBoard(phase) {
  clearTimeout(board.settle);
  board.settle = null;
  board.unsentSince = 0;
  recordBoardOps(phase);
  board.checkpointsTaken += 1;
  const pages = checkpointPages(board.pages, board.pageIndex);
  const canvas = pages.length ? pagesCanvas(pages) : nodes.board;
  if (!pages.length)
    board.checkpointOnlyPages.set(board.pageIndex, board.checkpointsTaken);
  queueBoardPublish(phase, board.checkpointsTaken, false, canvas);
  board.snapshots.set(phase, boardDataUrl(canvas));
  return pages.length > 0;
}

/// The pages at `indices` painted onto one canvas the candidate never sees;
/// see `drawPages`.
function pagesCanvas(indices) {
  const canvas = document.createElement("canvas");
  drawPages(canvas.getContext("2d"), board.pages, indices);
  return canvas;
}

/// The board as the candidate left it, for their own report card.
///
/// Read off the page's own canvas rather than from anything that came back
/// from a server, and `undefined` for an editor interview, which is what tells
/// the card to show the code block instead. Not saved with the report: the
/// data URL is a hundred kilobytes and the saved report has a quota, and the
/// recording is where a board is kept.
function finalBoardImage() {
  return whiteboard ? boardDataUrl() : undefined;
}

function boardDataUrl(canvas = nodes.board) {
  try {
    return canvas.toDataURL("image/jpeg", BOARD_JPEG_QUALITY);
  } catch (error) {
    // A canvas that will not export is not a reason to lose the report. The
    // card says the board could not be read rather than showing an empty code
    // block under a language nobody chose.
    console.warn("codetrial board_export_failed", error);
    return "";
  }
}

/// The drawing since the last settle, onto the replay.
///
/// Operations, not the image the interviewer is sent: a replay event is
/// bounded in kilobytes and a board is a hundred of them, so what a recording
/// keeps is what drew the board rather than a photograph of it every second.
/// The replay page and the recording template rebuild it with the same module
/// the candidate drew on.
///
/// The journal is drained whether or not this interview is being recorded. It
/// is the board's own record of what has happened to it since somebody asked,
/// and left unasked for an hour it is every stroke of the interview held in
/// memory twice.
function recordBoardOps(checkpoint = "") {
  const batches = boardOpBatches(board.model.takeOps());
  const page = board.pageIndex;
  if (!batches.length && checkpoint) {
    recordReplay("board", { ops: [], page, checkpoint });
    return;
  }
  for (const [index, ops] of batches.entries()) {
    const payload = { ops, page };
    if (checkpoint && index === batches.length - 1)
      payload.checkpoint = checkpoint;
    recordReplay("board", payload);
  }
}

/// Captures the board and appends its upload to the one stream-at-a-time chain.
/// An ordinary board carries, in place of a checkpoint's number, how many
/// checkpoints had been taken when it was captured, which says which of them
/// its image covers; only a checkpoint sends that number to the agent. A
/// board `switched` to is one a page switch captured, which shows only what is
/// already queued: every change to a page is uploaded by its settle or as the
/// page is left. `canvas` is what the image is read off, the board on screen
/// unless a checkpoint shows every page with ink; see `checkpointBoard`.
function queueBoardPublish(
  checkpoint = "",
  taken = 0,
  switched = false,
  canvas = nodes.board,
) {
  const ink = {
    strokes: board.model.inkCount(),
    other: otherPagesInk(board.pages, board.pageIndex),
    page: board.pageIndex,
    captured: captureBoard(),
    edited: board.edited,
  };
  // Handled here, not only where the chain awaits it: that can be after a
  // held page's upload, and a capture that throws meanwhile would be an
  // unhandled rejection. No image keeps the page's held board, as a canvas
  // that yields none does. Read into bytes here too, so that once the chain
  // has the image nothing is left to wait for before its stream opens.
  const image = new Promise((resolve) => {
    canvas.toBlob(resolve, "image/jpeg", BOARD_JPEG_QUALITY);
  })
    .then(boardBytes)
    .catch((error) => {
      console.warn("codetrial board_capture_failed", error);
      return null;
    });
  if (!checkpoint)
    board.queuedPages.set(ink.page, {
      captured: ink.captured,
      // Not the image itself, which would keep every page's last JPEG alive
      // for the rest of the interview once it was sent.
      yielded: image.then((bytes) => bytes !== null),
    });
  chainBoardPublish(
    image,
    ink,
    checkpoint,
    checkpoint ? taken : board.checkpointsTaken,
    switched,
  );
}

/// Numbers a board as it is captured; a retry sends the number it was
/// captured with.
function captureBoard() {
  board.captured = nextBoardCapture(board.captured);
  return board.captured;
}

/// Appends one captured board to the upload chain, behind any checkpoint
/// still held.
function chainBoardPublish(image, ink, checkpoint, taken, switched) {
  // An ordinary board captured before the interview ended has no reader once
  // it has, and would only hold the final board back; see `retryHeldPages`.
  const live = state.phase === "live";
  board.publishing = board.publishing
    .then(async () => {
      await retryHeldCheckpoints();
      await retryHeldPages(ink.page);
      // The candidate can end while the canvas is still encoding the image,
      // so the phase is read after every wait, just before the stream opens.
      const bytes = await image;
      // Flipping between pages while a write is slow queues a capture per
      // switch, and a switch's capture shows only what is already queued, so
      // one is dropped when its page was captured again since and the newest
      // capture yielded an image, which shows the page as it is now. Any other
      // board may be the only one to show a change, such as ink later cleared,
      // so it always goes out.
      const newest = board.queuedPages.get(ink.page);
      if (
        switched &&
        newest.captured !== ink.captured &&
        (await newest.yielded)
      )
        return;
      if (!checkpoint && live && state.phase !== "live") return;
      await sendBoard(bytes, ink, checkpoint, taken);
    })
    .catch((error) => {
      console.warn("codetrial board_publish_failed", error);
    });
}

/// Sends one captured board, and holds it if it did not make it out: a
/// checkpoint in `board.heldCheckpoints`, any other board in `board.heldPages`.
/// A held checkpoint keeps the number it was taken with, so it takes its place
/// when it does arrive, and a held board the count it was captured with, so
/// that, retried, it still clears the checkpoint its page owes.
async function sendBoard(bytes, ink, checkpoint, taken) {
  const { page } = ink;
  try {
    if (await publishBoard(bytes, ink, checkpoint, taken)) {
      // Not for a checkpoint: one retried late is older than the board its
      // page may have held since.
      if (!checkpoint) board.heldPages.delete(page);
      // An ordinary board clears its page only if captured after the page's
      // checkpoint: one captured before it lacks what the checkpoint took.
      const owed = board.checkpointOnlyPages.get(page);
      if (checkpoint ? owed === taken : owed <= taken)
        board.checkpointOnlyPages.delete(page);
      return;
    }
  } catch (error) {
    console.warn("codetrial board_publish_failed", error);
  }
  if (!bytes) return;
  if (checkpoint) board.heldCheckpoints.set(checkpoint, { bytes, ink, taken });
  else {
    // A Map keeps a key where it was first set, so a page held again moves
    // behind the pages left since.
    board.heldPages.delete(page);
    board.heldPages.set(page, { bytes, ink, taken });
  }
}

/// Every held checkpoint, each as it was captured, ahead of the board about to
/// go out.
///
/// Inside the chain rather than only on a reconnect: an upload that began
/// before a drop can fail after the reconnect was handled, and a write can
/// throw with the room still up, and either would otherwise wait for a
/// reconnect that may never come. Ahead of the next board, because the agent
/// shows the newest board it read, and that has to be the current one.
async function retryHeldCheckpoints() {
  if (!state.connected) return;
  const held = [...board.heldCheckpoints];
  board.heldCheckpoints.clear();
  for (const [checkpoint, { bytes, ink, taken }] of held)
    await sendBoard(bytes, ink, checkpoint, taken);
}

/// The held board of every page but `page`, each as it was left, ahead of the
/// board of `page` about to go out. That page's own held board stays until an
/// ordinary board of it goes out, which shows the page as it is now and
/// carries every edit the held one does, so `sendBoard` drops it then; behind
/// a capture that yielded no image it stays held. In the chain for the reasons
/// `retryHeldCheckpoints` gives, and behind the held checkpoints, which are
/// older.
async function retryHeldPages(page) {
  if (!state.connected) return;
  const held = [...board.heldPages].filter(([left]) => left !== page);
  for (const [left] of held) board.heldPages.delete(left);
  // Once the interview is over the report reads only the checkpoints and the
  // final board, so a held page has no reader left and would only hold the
  // final board back behind it, past the wait `end_interview` gives boards.
  // Read before each page, since the candidate can end while one uploads.
  for (const [, { bytes, ink, taken }] of held)
    if (state.phase === "live") await sendBoard(bytes, ink, "", taken);
}

/// After a reconnect: the board as it is now, behind whatever checkpoints and
/// pages the gap held back. Without it, a board that settled while the room
/// was down reached the interviewer only with the candidate's next stroke, and
/// one who had stopped drawing never made one.
function republishBoard() {
  if (!whiteboard) return;
  queueBoardPublish();
}

/// Resolves once every board upload queued so far has finished, or after
/// `BOARD_UPLOAD_WAIT_MS`, whichever is first.
///
/// Bounded because an upload that never settles would otherwise hold back
/// whatever waits on it, `end_interview` included, until the hard deadline,
/// and the agent itself waits only two seconds for boards still on their way.
/// The chain is read again each time it settles, so an upload appended while
/// waiting, by a reconnect for one, is waited for too.
async function boardUploadsSettled() {
  const deadline = Date.now() + BOARD_UPLOAD_WAIT_MS;
  for (;;) {
    const current = board.publishing;
    const left = deadline - Date.now();
    if (left <= 0) return;
    let timer;
    const timedOut = await Promise.race([
      current.then(() => false),
      new Promise((resolve) => {
        timer = setTimeout(resolve, left, true);
      }),
    ]);
    clearTimeout(timer);
    if (timedOut || board.publishing === current) return;
  }
}

/// A captured JPEG as the bytes a board stream carries, or null for none.
async function boardBytes(blob) {
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/// Sends the bytes of one already-captured board JPEG over its own byte
/// stream, and says whether it did.
///
/// An ordinary board is not queued while the room is down: it is the whole
/// state of its page, so only the last one of each page is kept, and the next
/// upload sends those of the other pages ahead of the page on screen.
/// `ink` is the stroke count of the page sent and of the pages not on screen,
/// the page sent and when it was captured, as `boardStreamOptions` takes them.
async function publishBoard(bytes, ink, checkpoint, taken = 0) {
  if (!state.room || !state.connected || !bytes) return false;
  board.sequence += 1;
  const writer = await state.room.localParticipant.streamBytes(
    boardStreamOptions(
      board.sequence,
      ink,
      bytes.byteLength,
      checkpoint,
      taken,
    ),
  );
  try {
    await writer.write(bytes);
  } catch (error) {
    // Closed anyway. A writer left open keeps the agent's reader open, and a
    // reader holds one of the few slots boards are read in. Closed short of
    // `totalSize`, the stream ends incomplete and the agent drops it.
    await writer.close().catch(() => {});
    throw error;
  }
  await writer.close();
  return true;
}

function currentCode() {
  // Empty at a whiteboard, where the textarea is still a page element holding
  // the starter the language row seeded until `initWhiteboard` takes its panel
  // out. Anything reading it -- the report, the ending packet -- would be
  // reporting that starter as the candidate's own work.
  return whiteboard ? "" : nodes.editor.value;
}

/// The one way the editor reaches the agent: the buffer and its language. The
/// agent holds its own copy of the starters it measures written code against.
///
/// Silent in a whiteboard interview, and silenced here rather than at the four
/// call sites. Connecting, reconnecting, a keystroke and a test run all
/// publish; missing one of them would seed an interview that has no editor
/// with a starter the candidate never saw, and the agent would hold it as the
/// candidate's work.
function publishCode(at, code = currentCode(), language = state.language) {
  if (whiteboard) return;
  if (state.phase === "report_recovery" || state.phase === "report") return;
  const sent = publish(topics.code, codeUpdatePayload(code, language, at));
  if (sent) lastCodeSend = sent;
  return sent;
}
