import {
  TASK_MAX_CODE_BYTES,
  TASK_TOPICS,
  taskCodeTooLarge,
  topics,
  taskActionPayload,
  taskRevisionPayload,
  taskRunPayload,
  taskEndPayload,
  taskThinkingPayload,
  taskEditPayload,
  boardStreamOptions,
  formatTime,
  countdown as timeLeft,
  languageLabel,
  renderValue,
} from "./lib.js";
import { runBrowserTests } from "./runners.js";
import { initLocalRecording } from "./local-recorder.js";
import { defenseSubmission, youtubeUrl } from "./submission.js";
import { downloadText } from "./download.js";
import { requestDeadline, within } from "./request.js";
import { readStored, storageArea, writeStored } from "./audio-output.js";
import {
  applyEditorEdit,
  applyingEditorEdit,
  indentNewline,
  indentSelection,
} from "./editor.js";
import {
  FACE_SAMPLE_UNAVAILABLE,
  createFacePresenceDetector,
  loadFaceAssets,
} from "./face-presence.js";
import {
  calibrate,
  createLookAwayMonitor,
  MIN_PHASE_SAMPLES,
} from "./look-away.js";
import { evaluate, formatResult } from "./calculator.js";
import { mountExampleBoard } from "./example-board.js";
import { mountEditorView } from "./editor-view.js";
import {
  closeFullscreenAway,
  leaveFullscreen,
  watchRules,
} from "./task-rules.js";
import { mountCubeView } from "./cube-view.js";
import { defenseSections, mountDefense } from "./task-defense.js";
import { CONSTRAINTS } from "./devices.js";
import { videoTrackReady } from "./audio-check.js";
import { COMPILED_LANGUAGES } from "./compiler-explorer.js";
import {
  NOT_DETECTED,
  acceptTaskState,
  advanceServerClock,
  outcomeSentence,
  rulesInWords,
  serverTimeAt,
  taskLocked,
  taskCodeFileName,
  taskRecovery,
  taskReviewForDisplay,
} from "./task-controller.js";
import {
  CALIBRATION_LINE,
  faceFilesProblem,
  lineTyped,
  typedEnough,
} from "./task-calibration.js";
import { caseLabel, caseLine } from "./task-cases.js";
import { feedbackUnavailableText, reviewSections } from "./task-review.js";
import { $, id } from "./task-dom.js";
import {
  attemptFinished,
  hasStarted,
  lend,
  monitoring,
  st,
} from "./task-state.js";
import { startAttempt } from "./task-start.js";
import {
  connect,
  dropConnection,
  send,
  startNeverArrived,
} from "./task-room.js";

// What the modules split out of this file still reach back for; see task-state.js.
lend({
  Room: () => Room,
  RoomEvent: () => RoomEvent,
  Track: () => Track,
  api: () => api,
  error: () => error,
  forgetAttempt: () => forgetAttempt,
  keepTranscript: () => keepTranscript,
  leaveFullscreen: () => leaveFullscreen,
  localRecordingHome: () => localRecordingHome,
  lock: () => lock,
  lockChoices: () => lockChoices,
  pollReview: () => pollReview,
  rememberAttempt: () => rememberAttempt,
  renderReview: () => renderReview,
  renderState: () => renderState,
  show: () => show,
  showUnlock: () => showUnlock,
  startAttemptTimers: () => startAttemptTimers,
  stopAttemptTimers: () => stopAttemptTimers,
  stopMonitoring: () => stopMonitoring,
  FULLSCREEN_REQUIRED: () => FULLSCREEN_REQUIRED,
  armRules: () => armRules,
  clearError: () => clearError,
  endAttempt: () => endAttempt,
  localRecording: () => localRecording,
  recoveryKey: () => recoveryKey,
  releaseMedia: () => releaseMedia,
  startReady: () => startReady,
});

// The vendored LiveKit build is a classic script that sets a global, as on the
// interview page; it has no exports for a module to import.
const { Room, RoomEvent, Track } = globalThis.LivekitClient;

const parts = location.pathname.split("/");
// The assignment this page works from: the link's, or, for a learner who goes
// on to their instructor's tasks, the ones they enter.
st.setId = parts[2];
st.taskId = parts[3];
const query = new URLSearchParams(location.search);
st.site = query.get("site") ?? "";
st.version = Number(query.get("version"));
st.admissionKey = crypto.randomUUID();
// The microphone and camera are let go together, and a recording of them is
// finalized first, since its audio comes from this stream.
function releaseMedia() {
  const released = st.media;
  st.media = null;
  void localRecording
    .stop()
    .finally(() => released?.getTracks().forEach((track) => track.stop()));
}
const localRecordingHome = $("local-recording").parentElement;
const localRecording = initLocalRecording({
  state: {
    get localUserStream() {
      return st.media;
    },
  },
  nodes: { localRecording: $("local-recording") },
  recordingEnabled: false,
  // Task mode never swaps the microphone under a running recording: preparing
  // devices again stops the recorder first, so the interview page's
  // room-switch hooks (`isRoomLive`, `refreshMicrophone`) have no work here
  // and a microphone that ends stops the recording.
  isRoomLive: () => false,
  stopFocusTarget: () =>
    !$("review").hidden
      ? $("export-review")
      : !$("task").hidden
        ? $("maximize-editor")
        : $("local-recording").querySelector("[data-local-start]"),
  prepareMicrophone: () => {
    if (hasStarted())
      throw new Error("Start recording before starting the task.");
  },
  // The capture picker must close before Start requests fullscreen, and Start
  // waits while the picker is open.
  canStart: () => !st.enteringFullscreen && !hasStarted(),
  onSetupChange: (active) => {
    $("start").disabled = active || !startReady();
  },
});

/// How often the camera is sampled while preparing and during an attempt.
const SAMPLE_INTERVAL_MS = 500;
/// How long the reading phase of calibration samples.
const CALIBRATION_PHASE_MS = 10000;
/// The most the typing phase waits for the line; it ends as soon as the line
/// is typed, so a quick typist is not held to the clock.
const CALIBRATION_TYPING_MAX_MS = 40000;
const recoveryKey = () =>
  `codetrial-task-result:${JSON.stringify([st.setId, st.taskId, st.site, st.version])}`;
function rememberAttempt(
  roomName = st.activeRoomName,
  until = st.reviewPollUntil,
  key = recoveryKey(),
  unconfirmed = st.startUnconfirmed,
) {
  writeStored(
    key,
    JSON.stringify({
      room: roomName,
      until,
      ...(unconfirmed && { unconfirmed }),
    }),
    storageArea("sessionStorage"),
  );
}
function forgetAttempt() {
  writeStored(recoveryKey(), "", storageArea("sessionStorage"));
}
async function signedInFlow(
  next = () => (st.wantsInstructor ? showServer() : showUnlock()),
) {
  let saved;
  try {
    saved = JSON.parse(
      readStored(recoveryKey(), storageArea("sessionStorage")),
    );
  } catch {
    /* Ignore invalid storage. */
  }
  if (
    saved &&
    /^[A-Za-z0-9_-]{1,128}$/.test(saved.room) &&
    Number.isFinite(saved.until) &&
    saved.until <= Date.now() + 86400000
  ) {
    st.activeRoomName = saved.room;
    st.reviewPollUntil = saved.until;
    st.startUnconfirmed = saved.unconfirmed === true;
    st.attempt = "lost";
    st.restored = true;
    startAttemptTimers();
    show("task");
    lock();
    $("clock").textContent = "Retrieving the interrupted attempt's result...";
    await pollReview();
    return;
  }
  forgetAttempt();
  return next();
}

async function api(path, body, signal) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    signal,
    headers: {
      "content-type": "application/json",
      "x-codetrial-task-request": "1",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const value = await response.json();
  value.status = response.status;
  if (!response.ok) {
    value.retryAfter = Math.max(
      0,
      Number(response.headers.get("Retry-After")) || 0,
    );
    throw value;
  }
  return value;
}

/// Shows one stage of the flow and hides the others.
function show(section) {
  for (const name of [
    "signin",
    "server",
    "unlock",
    "prepare",
    "task",
    "review",
  ])
    $(name).hidden = name !== section;
}

function error(value) {
  clearTimeout(st.recoveryTimer);
  $("recovery").disabled = Boolean(value.retryAfter);
  if (value.retryAfter)
    st.recoveryTimer = setTimeout(() => {
      $("recovery").disabled = false;
    }, value.retryAfter * 1000);
  $("recovery").hidden = false;
  $("message").hidden = false;
  $("message-text").textContent =
    value.message ?? value.error ?? "The task could not be loaded.";
  // Reloading once an attempt has started would end it as interrupted, so a
  // failure whose answer is a reload, an uncoded one included, is only
  // dismissed then.
  const recovery = taskRecovery(value.code);
  const dismissOnly = hasStarted() && recovery === "Reload";
  $("recovery").textContent = dismissOnly ? "Dismiss" : recovery;
  $("recovery").onclick = () => {
    clearError();
    if (dismissOnly) return;
    if (value.code === "authentication_required") showSignin().catch(error);
    else if (value.code === "credentials_missing") location.reload();
    else if (value.code === "unlock_required") {
      // The server forgot the set, as a restart does: a remembered PIN may
      // unlock it again, once.
      st.triedPinKey = null;
      showUnlock();
      $("pin").focus();
    } else if (value.code === "invalid_pin") {
      show("unlock");
      $("pin").focus();
    } else if (value.code === "package_unavailable") show("unlock");
    else if (["set_closed", "task_not_found"].includes(value.code))
      returnToTaskList(value.code);
    else if (["request_key_expired", "setup_failed"].includes(value.code))
      st.admissionKey = id();
    // These clicks are the gesture a permission prompt or fullscreen needs,
    // so they ask again rather than only dismissing the message.
    else if (value.code === "devices_required") {
      $("devices").disabled = false;
      $("devices").click();
    } else if (value.code === "fullscreen_required") {
      if (!$("start").disabled) $("start").click();
    } else if (recovery === "Reload") {
      // A failed load leaves nothing on the page to keep, so it is tried
      // again in place.
      if (!st.task && !value.code) loadTask().catch(error);
      else location.reload();
    }
  };
}

/// Back to the set's tasks after one could not be opened: another task when
/// the set offers one, the PIN otherwise, never the same task again.
function returnToTaskList(code) {
  const others = [...$("task-picker").options].filter(
    (option) => option.value !== st.taskId,
  );
  if (code === "set_closed" || !others.length || hasStarted() || st.room)
    return showUnlock();
  $("task-picker").value = others[0].value;
  show("prepare");
  return $("task-picker").onchange();
}

function clearError() {
  clearTimeout(st.recoveryTimer);
  $("recovery").disabled = false;
  $("message").hidden = true;
}

// --- Sign-in ---------------------------------------------------------------

async function showSignin() {
  show("signin");
  const session = await api("/api/session");
  // The browser sign-in needs the same client ID, and a secret besides, so
  // without the ID there is no other way in to offer.
  $("device-start").hidden = !session.deviceLogin;
  $("no-device-login").hidden = session.deviceLogin;
}

$("device-start").onclick = async () => {
  try {
    const started = await api("/api/github/device", {});
    $("device-link").href = started.verificationUri;
    $("device-link").textContent = started.verificationUri;
    $("device-user-code").textContent = started.userCode;
    $("device-code").hidden = false;
    $("device-start").disabled = true;
    let interval = started.interval;
    const deadline = Date.now() + started.expiresIn * 1000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, interval * 1000));
      const answer = await api("/api/github/device/poll", {});
      if (answer.signedIn) return signedInFlow();
      interval = answer.interval ?? interval;
    }
    throw { message: "The sign-in code expired. Sign in again." };
  } catch (value) {
    $("device-start").disabled = false;
    $("device-code").hidden = true;
    error(value);
  }
};

// --- Unlock ----------------------------------------------------------------

/// Where this browser keeps the PIN of a defense set it has unlocked. Task
/// packages are deterrence, not secrecy (docs/task-mode.md), and a defense is
/// examined on the learner's own machine, so the PIN is remembered there for
/// that set version only, and forgotten as soon as it is refused.
const pinKey = () =>
  `codetrial.defense-pin:${st.site}|${st.setId}|${st.version}`;

function showUnlock() {
  show("unlock");
  // A learner who entered the server can go back to it; one who followed a
  // link has nowhere else to go.
  $("unlock-back").hidden = !st.wantsInstructor;
  $("assignment").textContent =
    `Task set ${st.setId}, version ${st.version}, from ${st.site}. Enter the PIN your instructor gave you.`;
  const remembered = readStored(pinKey());
  if (remembered && st.triedPinKey !== pinKey()) {
    st.triedPinKey = pinKey();
    $("pin").value = remembered;
    $("pin-form").requestSubmit();
  }
}

/// The address of the assignment the page now works from, so a reload comes
/// back to it.
function openAssignment() {
  history.replaceState(
    null,
    "",
    `/t/${encodeURIComponent(st.setId)}/${encodeURIComponent(st.taskId)}?site=${encodeURIComponent(st.site)}&version=${st.version}`,
  );
}

// --- Your instructor's tasks ------------------------------------------------

/// Where a learner who is signed in with GitHub says which server their
/// instructor's tasks are on, before the PIN.
function showServer() {
  st.unlockGeneration += 1;
  show("server");
  $("server-message").textContent = "";
}

/// The default task: the one the session names, with nothing to pick from.
function openDefault() {
  ({
    setId: st.setId,
    taskId: st.taskId,
    site: st.site,
    version: st.version,
  } = st.builtIn);
  st.wantsInstructor = false;
  $("task-picker").replaceChildren(new Option(st.taskId, st.taskId));
  $("task-picker").value = st.taskId;
  openAssignment();
  showPrepare();
  return loadTask();
}

$("instructor-tasks").onclick = async () => {
  try {
    const session = await api("/api/session");
    // Signed in with GitHub already: straight to the server. Otherwise sign in
    // first, which ends at the same place.
    if (session.signedIn && session.githubSignedIn) return showServer();
    st.wantsInstructor = true;
    await showSignin();
  } catch (value) {
    error(value);
  }
};

$("server-form").onsubmit = (event) => {
  event.preventDefault();
  const entered = {
    site: $("server-site").value.trim(),
    set: $("server-set").value.trim(),
    version: Number($("server-version").value),
  };
  // The same checks the server makes of an assignment link, said before the
  // PIN is spent on one that cannot open.
  const problem = !/^https:\/\/[^/\s]+/.test(entered.site)
    ? "The server is an https address, such as https://teacher.github.io/course."
    : !/^[a-z][a-z0-9-]{0,63}$/.test(entered.set)
      ? "The set is lower case letters, digits and hyphens, and starts with a letter."
      : !Number.isSafeInteger(entered.version) || entered.version < 1
        ? "The version is a whole number from 1."
        : "";
  $("server-message").textContent = problem;
  if (problem) return;
  st.wantsInstructor = true;
  ({
    setId: st.setId,
    site: st.site,
    version: st.version,
  } = {
    setId: entered.set,
    site: entered.site,
    version: entered.version,
  });
  st.taskId = "";
  showUnlock();
};
$("server-back").onclick = () => openDefault().catch(error);
$("unlock-back").onclick = () => showServer();

$("pin-form").onsubmit = async (event) => {
  event.preventDefault();
  const pin = $("pin").value;
  const generation = ++st.unlockGeneration;
  const key = pinKey();
  try {
    const unlocked = await api(
      `/api/task-sets/${encodeURIComponent(st.setId)}/unlock`,
      { site: st.site, version: st.version, pin },
    );
    if (generation !== st.unlockGeneration) return;
    $("pin").value = "";
    $("task-picker").replaceChildren(
      ...unlocked.tasks.map((row) => new Option(row.title, row.id)),
    );
    // A set the learner entered names no task, so it opens at its first.
    if (!unlocked.tasks.some((row) => row.id === st.taskId))
      st.taskId = unlocked.tasks[0].id;
    $("task-picker").value = st.taskId;
    openAssignment();
    showPrepare();
    await loadTask();
    // Only a defense set's PIN is kept; any other set asks every time.
    if (generation === st.unlockGeneration && st.task?.defense)
      writeStored(key, pin);
  } catch (value) {
    // Only the remembered PIN is forgotten and cleared from the field; a
    // typed one stays for the learner to correct, as for every other set.
    const remembered = pin === readStored(key);
    if (remembered && value?.code === "invalid_pin") writeStored(key, "");
    // Cleared after Back too, or it would wait there for the next visit; what
    // was typed for another assignment since is not this one's.
    if (remembered && pinKey() === key && $("pin").value === pin)
      $("pin").value = "";
    if (generation !== st.unlockGeneration) return;
    error(value);
  }
};

async function loadTask() {
  // Only the latest selection's answer is shown, whatever order they arrive.
  const generation = ++st.loadGeneration;
  const selectedTaskId = st.taskId;
  st.task = null;
  $("calibrate").disabled = true;
  $("start").disabled = true;
  $("prepare-title").textContent = "Loading assignment…";
  $("title").textContent = "Loading assignment…";
  $("contract").textContent = "";
  $("public-cases").replaceChildren();
  $("brief").replaceChildren();
  $("code").value = "";
  st.editorView?.paint();
  let loaded;
  try {
    loaded = await api(
      `/api/task-sets/${encodeURIComponent(st.setId)}/tasks/${encodeURIComponent(st.taskId)}?site=${encodeURIComponent(st.site)}&version=${st.version}`,
    );
  } catch (value) {
    if (generation !== st.loadGeneration) return;
    throw value;
  }
  if (generation !== st.loadGeneration) return;
  if (loaded.taskId !== selectedTaskId || st.taskId !== selectedTaskId)
    throw new Error("The loaded task does not match the assignment.");
  st.task = loaded;
  $("calibrate").disabled = !st.media || !st.acknowledgedAt;
  clearError();
  $("title").textContent = st.task.title;
  $("prepare-title").textContent = st.task.title;
  $("contract").textContent = st.task.contract;
  // A task may offer a cube to turn, mounted the first time one does.
  if (st.task.explainers?.includes("cube"))
    st.cubeMounted ??= mountCubeView($("cube-explorer"));
  $("cube-explorer").hidden = !st.task.explainers?.includes("cube");
  // A defense is answered in its panel: no editor, cases or public runs.
  $("task").classList.toggle("is-defense", Boolean(st.task.defense));
  $("prepare").classList.toggle("is-defense", Boolean(st.task.defense));
  $("public-cases").replaceChildren(
    ...(st.task.publicCases?.cases ?? []).map((row, index) => {
      const li = document.createElement("li");
      li.textContent = `${caseLabel(row, index, st.task?.requiredCases)}: input ${renderValue(row.input)}, expected ${renderValue(row.expected)}`;
      return li;
    }),
  );

  $("brief").replaceChildren(
    ...st.task.brief.map((text) => {
      const p = document.createElement("p");
      p.textContent = text;
      return p;
    }),
  );
  // The server offers only the languages it can run, in the instructor's
  // order.
  $("language").replaceChildren(
    ...st.task.languages.map(
      (value) => new Option(languageLabel(value), value),
    ),
  );
  $("language-choice").hidden = st.task.languages.length < 2;
  $("language-note").hidden = !st.task.languages.some((value) =>
    COMPILED_LANGUAGES.includes(value),
  );
  // The notes say what leaves the machine; when the instructor lowered the
  // optimization level they also say how the code is built.
  for (const id of ["language-note", "compiled-note"]) {
    const note = $(id);
    note.dataset.base ??= note.textContent;
    note.textContent = st.task.optimization
      ? `${note.dataset.base} It is built with -${st.task.optimization}, not the default.`
      : note.dataset.base;
  }
  chooseLanguage(st.task.languages[0]);
  const rules = rulesInWords(st.task.rules, st.task.fullscreenReturns);
  for (const list of [$("rules"), $("rules-reminder")])
    list.replaceChildren(
      ...rules.map((line) => {
        const li = document.createElement("li");
        li.textContent = line;
        return li;
      }),
    );
  $("not-detected").textContent = NOT_DETECTED;
}

/// Shows the editor as `value` is worked in: its starter, its targets, and
/// whether a run leaves this computer.
function chooseLanguage(value) {
  st.language = value;
  $("language").value = value;
  $("code").value = st.task.starterCode[value];
  st.editorView?.paint();
  $("code-label").textContent = `${languageLabel(value)} implementation`;
  $("compiled-note").hidden = !COMPILED_LANGUAGES.includes(value);
  $("target").replaceChildren(
    new Option("Whole task", ""),
    ...st.task.completionTargets
      .filter((target) => target.language === value)
      .map((target) => new Option(target.goal, target.id)),
  );
}

/// The task and its language name the admission: once a room is joined for
/// them, neither can change.
function lockChoices(locked) {
  $("task-picker").disabled = locked;
  $("language").disabled = locked;
  // So is the acknowledgement the admission records.
  $("acknowledge").disabled = locked;
}

$("language").onchange = () => {
  if (hasStarted() || st.room || !st.task) return;
  // A request key names one task and language; reused for another, the
  // server would refuse it as an override.
  st.admissionKey = id();
  chooseLanguage($("language").value);
};

$("task-picker").onchange = () => {
  // The admission names one task: once a room is joined for it, the page
  // cannot show another.
  if (hasStarted() || st.room) return;
  st.admissionKey = id();
  st.taskId = $("task-picker").value;
  history.replaceState(
    null,
    "",
    `/t/${encodeURIComponent(st.setId)}/${encodeURIComponent(st.taskId)}${location.search}`,
  );
  st.revisionId = "initial";
  return loadTask().catch(error);
};

// --- Preparation -----------------------------------------------------------

function showPrepare() {
  show("prepare");
  // Offered on the default task alone, and a picker is only for a set with a
  // choice in it.
  $("instructor-offer").hidden = !isBuiltIn();
  $("task-picker").closest("label").hidden =
    $("task-picker").options.length < 2;
  st.acknowledgedAt = null;
  $("acknowledge").checked = false;
  $("devices").disabled = true;
}

/// Whether a device request is waiting on its permission prompt or detector.
let requestingDevices = false;

$("acknowledge").onchange = () => {
  st.acknowledgedAt = $("acknowledge").checked
    ? new Date().toISOString()
    : null;
  if (!st.acknowledgedAt) $("start").disabled = true;
  $("devices").disabled =
    !st.acknowledgedAt || Boolean(st.media) || requestingDevices;
  // A defense's setup moves on by itself: accepting the rules asks for the
  // devices, in the same gesture a permission prompt needs.
  if (st.task?.defense && !$("devices").disabled) $("devices").click();
  $("calibrate").disabled =
    !st.acknowledgedAt ||
    !st.media ||
    !st.faceReady ||
    !st.task ||
    Boolean(st.room) ||
    st.calibrating;
  // ...and accepting them again, after unticking them while the devices
  // were granted, resumes it at the calibration.
  if (
    st.task?.defense &&
    !$("calibrate").disabled &&
    !st.calibration &&
    !requestingDevices
  )
    $("calibrate").click();
};

/// How long the first detection may take. It starts the model, which takes
/// seconds on a slow machine.
const DETECTOR_START_MS = 30000;

function detectorStatus(text, percent = null) {
  $("detector-status").textContent = text;
  const bar = $("detector-progress");
  bar.hidden = percent === null;
  if (percent !== null) bar.value = percent;
}

// The model is downloaded as the page opens, with its progress shown, so the
// learner can tell a download in progress from one that failed before they
// spend the calibration on it.
detectorStatus("Downloading the face model…", 0);
const faceFiles = loadFaceAssets({
  onProgress: ({ loaded, total }) =>
    detectorStatus(
      "Downloading the face model…",
      total ? Math.min(99, Math.floor((loaded / total) * 100)) : 0,
    ),
}).then((result) => {
  detectorStatus(
    faceFilesProblem(result) || "Face model downloaded. Allow the camera next.",
  );
  return result;
});

// Permission is granted now, before anything is timed, so no prompt can take
// the page out of fullscreen during the attempt.
$("devices").onclick = async () => {
  // One request at a time, or a second grant would orphan the first stream's
  // tracks, which stopMonitoring never sees. The flag holds while the button
  // is enabled again by a rules toggle during the prompt.
  if (requestingDevices) return;
  requestingDevices = true;
  $("devices").disabled = true;
  try {
    // The interviewer interrupts itself on the learner's voice here too, so
    // the audio asks for what the interview page asks for.
    st.media = await navigator.mediaDevices.getUserMedia({
      audio: CONSTRAINTS.audio,
      video: { width: 640, height: 480 },
    });
    $("preview").srcObject = st.media;
    $("preview").hidden = false;
    await $("preview")
      .play()
      .catch(() => {});
    // The calibration needs keypoints; a browser's native detector gives
    // only a count.
    st.detector?.close?.();
    st.faceReady = false;
    const problem = faceFilesProblem(await faceFiles);
    if (problem) throw { code: "calibration_required", message: problem };
    detectorStatus("Starting the face detector…");
    st.detector = await createFacePresenceDetector({ native: false });
    if (!st.detector?.available)
      throw {
        code: "calibration_required",
        message:
          "The face detector could not start. Reload the page and try again.",
      };
    // The first detection starts the model, so it is taken now: the learner
    // is told when the detector is running, not only when it was fetched.
    const first = await within(
      st.detector.detect($("preview")),
      DETECTOR_START_MS,
    );
    if (!first?.available)
      throw {
        code: "calibration_required",
        message:
          "The face detector downloaded but is not answering. Reload the page and try again.",
      };
    st.faceReady = true;
    detectorStatus("Face detector ready.");
    $("devices").disabled = true;
    $("calibrate").disabled = !st.task || !st.acknowledgedAt;
    // ...and a ready detector starts the calibration.
    if (st.task?.defense && !$("calibrate").disabled) $("calibrate").click();
  } catch (value) {
    releaseMedia();
    $("devices").disabled = false;
    if (value?.code === "calibration_required") detectorStatus(value.message);
    error(
      value?.code
        ? value
        : {
            code: "devices_required",
            message:
              "The microphone and camera are needed for this task. Allow them and try again.",
          },
    );
  } finally {
    requestingDevices = false;
  }
};

/// How long one detection may take before it counts as unanswered. A hung
/// worker would otherwise stall the monitor on one `await` forever, and its
/// sample-gap rule never runs.
const SAMPLE_TIMEOUT_MS = 2000;

async function sample() {
  const video = $("preview");
  if (!st.detector || video.readyState < 2) return FACE_SAMPLE_UNAVAILABLE;
  let timer;
  try {
    // The detector takes its own frame from the video; copying one here
    // first would make two per sample.
    return await Promise.race([
      st.detector.detect(video),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve(FACE_SAMPLE_UNAVAILABLE),
          SAMPLE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch {
    return FACE_SAMPLE_UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}

/// Samples for `ms`, or until `done` says so once enough were taken to judge.
async function samplesFor(ms, done = () => false) {
  const samples = [];
  const until = Date.now() + ms;
  while (
    Date.now() < until &&
    !(samples.length >= MIN_PHASE_SAMPLES && done())
  ) {
    samples.push(await sample());
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_INTERVAL_MS));
  }
  return samples;
}

$("calibrate").onclick = async () => {
  if (
    !st.task ||
    st.task.taskId !== st.taskId ||
    !st.acknowledgedAt ||
    st.calibrating
  )
    return;
  st.calibrating = true;
  lockChoices(true);
  $("calibrate").disabled = true;
  $("start").disabled = true;
  try {
    $("calibration-step").textContent =
      "Look at the screen as you would while reading the task.";
    const screen = await samplesFor(CALIBRATION_PHASE_MS);
    $("calibration-step").textContent =
      `Now type this line below: ${CALIBRATION_LINE}`;
    $("calibration-line").hidden = false;
    $("calibration-line").value = "";
    $("calibration-line").focus();
    const typing = await samplesFor(CALIBRATION_TYPING_MAX_MS, () =>
      lineTyped($("calibration-line").value),
    );
    $("calibration-line").hidden = true;
    // Without typing, the keyboard phase measures the reading posture again,
    // and the limit would leave no room for glancing at the keys.
    if (!typedEnough($("calibration-line").value)) {
      $("calibration-result").textContent =
        "Type the line shown while calibrating, then calibrate again.";
      return;
    }
    const result = calibrate(screen, typing);
    if (!result.ok) {
      $("calibration-result").textContent =
        result.reason === "too_few_samples"
          ? `The camera gave fewer than ${MIN_PHASE_SAMPLES} samples. Check it is not used elsewhere, then calibrate again.`
          : result.reason === "detector_unavailable"
            ? "The face detector is not answering. Reload the page and try again."
            : "Your face was not steadily in view. Face the camera with good light in front of you, then calibrate again.";
      return;
    }
    st.calibration = result;
    $("calibration-result").textContent = "Calibrated. Connecting…";
    await connect();
    clearError();
    $("calibration-result").textContent =
      "Calibrated and connected. Press Start when you are ready.";
    $("start").disabled = false;
    if (st.task?.defense) $("start").focus();
  } catch (value) {
    error(value);
  } finally {
    st.calibrating = false;
    $("calibrate").disabled =
      !st.task || !st.acknowledgedAt || Boolean(st.calibration && st.room);
    lockChoices(Boolean(st.room));
  }
};

// --- Start and the rules -----------------------------------------------------

const FULLSCREEN_REQUIRED = {
  code: "fullscreen_required",
  message: "Fullscreen is required to start this task.",
};

// Whether Start may be pressed: connected, calibrated and awaiting it.
const startReady = () =>
  Boolean(st.room && st.calibration) &&
  !hasStarted() &&
  st.state?.phase === "ready";

$("start").onclick = startAttempt;

function armRules() {
  navigator.wakeLock
    ?.request("screen")
    .then((lock) => {
      // Granted after the attempt already ended, it is let go at once.
      if (monitoring()) st.wakeLock = lock;
      else lock.release?.().catch(() => {});
    })
    .catch(() => {
      if (!monitoring()) return;
      $("results").textContent =
        "This browser would not keep the screen awake; keep it from locking yourself.";
    });
  const monitor = createLookAwayMonitor({
    limit: st.calibration.limit,
    metric: st.calibration.metric,
    thresholdMs: st.task.rules.lookAwaySeconds * 1000,
  });
  // A muted track delivers frozen or black frames, which would read as a
  // face held still or as nobody there; either way it is not evidence.
  for (const track of st.media.getVideoTracks()) {
    for (const event of ["ended", "mute"])
      track.addEventListener(event, () =>
        endAttempt("interrupted", "camera", 0),
      );
    // One that stopped before these listeners existed fires nothing.
    if (!videoTrackReady(track)) endAttempt("interrupted", "camera", 0);
  }
  if (!monitoring()) return;
  const tick = async () => {
    if (!monitoring()) return;
    const verdict = monitor.update(await sample(), performance.now());
    if (!monitoring()) return;
    if (verdict.state === "violation")
      return endAttempt("invalid", "look_away", verdict.awayMs);
    if (verdict.state === "interrupted")
      return endAttempt("interrupted", "detector", 0);
    countdown(verdict);
    st.monitorTimer = setTimeout(tick, SAMPLE_INTERVAL_MS);
  };
  st.monitorTimer = setTimeout(tick, SAMPLE_INTERVAL_MS);
}

/// Stops watching. Once an attempt has started, stopping is for good, so the
/// camera and microphone are let go too and their light goes out.
function stopMonitoring() {
  if (hasStarted()) {
    if (st.attempt === "lost" && st.startUnconfirmed) {
      // The server may send us back to preparation if Start never arrived.
      void localRecording.stop();
      $("task").prepend($("local-recording"));
    } else localRecording.finish($("task"));
    st.media?.getTracks().forEach((track) => track.stop());
    st.media = null;
    st.detector?.close?.();
    st.detector = null;
    st.faceReady = false;
    st.beepContext?.close().catch(() => {});
    st.beepContext = null;
  }
  clearTimeout(st.monitorTimer);
  st.monitorTimer = null;
  closeFullscreenAway();
  $("countdown").hidden = true;
  st.wakeLock?.release?.().catch(() => {});
  st.wakeLock = null;
}

// The countdown is heard as well as seen: a learner looking away from the
// screen cannot read it.
function countdown(verdict) {
  if (verdict.state !== "warning") {
    $("countdown").hidden = true;
    return;
  }
  const left = Math.max(
    0,
    Math.ceil((st.task.rules.lookAwaySeconds * 1000 - verdict.awayMs) / 1000),
  );
  $("countdown").textContent =
    `Face the screen: the attempt ends in ${left} seconds.`;
  $("countdown").hidden = false;
  try {
    st.beepContext ??= new AudioContext();
    const tone = st.beepContext.createOscillator();
    tone.frequency.value = 880;
    tone.connect(st.beepContext.destination);
    tone.start();
    tone.stop(st.beepContext.currentTime + 0.15);
  } catch {
    /* The visible countdown remains. */
  }
}

/// The attempt is over: from now the result is due within the delivery
/// window, however much of the task's time went unused.
function attemptOver() {
  st.attempt = "ending";
  st.reviewPollUntil = Date.now() + st.task.reviewDeliverySeconds * 1000;
  rememberAttempt();
  stopMonitoring();
}

/// Ends the attempt under a rule or a failure. Monitoring stops first, so
/// CodeTrial leaving fullscreen afterwards is not itself reported.
function endAttempt(outcome, cause, durationMs) {
  if (!monitoring()) return;
  attemptOver();
  lock();
  // An ending that cannot be sent must not leave the attempt running
  // unwatched: leaving the room makes the server end it as interrupted.
  send(TASK_TOPICS.end, taskEndPayload(id(), outcome, cause, durationMs)).catch(
    () => st.room?.disconnect()?.catch?.(() => {}),
  );
  leaveFullscreen();
}

watchRules();
window.addEventListener("pagehide", (event) => {
  // A page kept for back/forward navigation comes back as it was, so its
  // recorder stays usable; only a page that is really going away lets go.
  if (!event.persisted) localRecording.dispose();
  if (st.startInFlight)
    rememberAttempt(
      st.startInFlight.room,
      st.startInFlight.until,
      st.startInFlight.key,
      true,
    );
  endAttempt("interrupted", "reload", 0);
});

// --- The work ----------------------------------------------------------------

function renderState(incoming) {
  const accepted = acceptTaskState(st.state, incoming);
  if (accepted === st.state) return;
  st.state = accepted;
  st.serverClockOffset = advanceServerClock(
    st.serverClockOffset,
    st.state.serverNow,
    performance.now(),
    Date.now(),
  );
  // A new deadline shows now, not at the next tick.
  if (st.attemptTimers) paintClock();
  $("phase").textContent = `${st.state.phase} - Jim ${st.state.interviewer}`;
  $("checks").replaceChildren(
    ...st.state.checks.map((check) => {
      const li = document.createElement("li");
      const description =
        st.task.understandingChecks.find((row) => row.id === check.id)
          ?.question ?? check.id;
      li.textContent = `${description}: ${check.state}`;
      return li;
    }),
  );
  $("hint").textContent =
    `Hint (${Math.max(0, st.state.hintRungsMax - st.state.hintRungsUsed)} remaining)`;
  // The server stops honoring "thinking" once the work is frozen; the box,
  // locked from here on, says the same.
  if (st.state.finalRevisionId) $("thinking").checked = false;
  if (
    st.pendingRevision &&
    st.state.acknowledgedCaptureRequestId === st.pendingRevision.requestId
  ) {
    st.pendingRevision.resolve();
    st.pendingRevision = null;
  }
  // A capture the attempt's end overtook is refused without a word, the state
  // being the answer: it settles here rather than as a timeout over the review.
  if (st.pendingRevision && st.state.phase === "feedback") {
    st.pendingRevision.reject(ATTEMPT_ENDED);
    st.pendingRevision = null;
  }
  if (st.state.phase === "feedback" && st.attempt === "running") {
    // The server ended it (Finish or time): stop watching before leaving
    // fullscreen.
    attemptOver();
    leaveFullscreen();
  }
  lock();
}

// Every reason the learner may not change the code right now.
function editorLocked() {
  return (
    ["ending", "lost", "done"].includes(st.attempt) ||
    st.actionPending ||
    taskLocked(st.state)
  );
}
function lock() {
  const locked = editorLocked();
  // The panel opens once work starts and freezes with the work.
  if (st.task?.defense && st.state && !st.defense && !locked) {
    st.defense = mountDefense($("defense"), api, error);
    $("defense").hidden = false;
    st.defense.refresh();
  }
  st.defense?.setLocked(locked);
  st.board?.refresh();
  // A Finish confirmed after the attempt ended would act on nothing.
  if (
    $("confirm").open &&
    (["ending", "lost", "done"].includes(st.attempt) || taskLocked(st.state))
  )
    $("confirm").close();
  $("code").disabled = locked;
  for (const control of [
    "run",
    "hint",
    "discuss",
    "finish",
    "target",
    "thinking",
  ])
    $(control).disabled =
      locked ||
      (control === "run" && st.runRevision !== null) ||
      (["hint", "discuss"].includes(control) &&
        st.state?.interviewer !== "available");
}

// What a capture settles with when the attempt ended before acknowledging it;
// nothing is left to report or retry.
const ATTEMPT_ENDED = Object.freeze({ attemptEnded: true });

const CODE_TOO_LARGE = Object.freeze({
  code: "action_rejected",
  message: `The code is longer than ${TASK_MAX_CODE_BYTES} bytes; shorten it to continue.`,
});

// Revisions the server holds for a Run it has had no summary of, and whether
// the gap report that releases each is on its way. The server holds a revision
// once however many Runs name it, so the revision is reported, not each Run.
const heldRuns = new Map();
// Sends leave in order: a report still waiting to go follows this Run out and
// answers for it too.
function holdRun(revision) {
  if (!heldRuns.has(revision)) heldRuns.set(revision, false);
}
async function capture(trigger) {
  if (st.pendingRevision)
    throw new Error("A revision is still awaiting acknowledgement.");
  if (taskCodeTooLarge($("code").value)) throw CODE_TOO_LARGE;
  const captured = { id: st.revisionId, code: $("code").value };
  clearTimeout(st.editTimer);
  const requestId = id();
  const promise = new Promise((resolve, reject) => {
    st.pendingRevision = { requestId, resolve, reject };
  });
  const timer = setTimeout(() => {
    st.pendingRevision?.reject(
      new Error("Revision acknowledgement timed out."),
    );
    st.pendingRevision = null;
    // Unanswered, so the server holds the revision if this Run ever leaves,
    // however late. A refusal is an answer, and so is the attempt's end.
    if (trigger === "run")
      sending.then(
        () => {
          holdRun(captured.id);
          releaseRun(captured.id);
        },
        () => {},
      );
  }, 10000);
  const sending = send(
    TASK_TOPICS.revision,
    taskRevisionPayload(requestId, captured.id, captured.code, trigger),
  );
  try {
    // Waited for together: a send can stall while the channel is down, and the
    // acknowledgement, or its timeout, settles the capture all the same.
    await Promise.race([promise, sending.then(() => promise)]);
    return captured;
  } catch (value) {
    // A send that never left settles nothing, so the slot is freed here or
    // every later capture refuses as still awaiting this one.
    if (st.pendingRevision?.requestId === requestId) st.pendingRevision = null;
    throw value;
  } finally {
    clearTimeout(timer);
  }
}
// Reports a held revision that no Run in progress will answer for, so the
// server lets it go; a telemetry gap, never a failed case. Not waited for by
// the controls: the channel that lost the acknowledgement may hold it too.
async function releaseRun(
  revision,
  diagnostics = "Capture acknowledgement missing; no practice cases ran.",
) {
  if (
    heldRuns.get(revision) !== false ||
    st.runRevision === revision ||
    attemptFinished() ||
    st.state?.phase === "feedback"
  )
    return;
  heldRuns.set(revision, true);
  try {
    await send(
      TASK_TOPICS.run,
      taskRunPayload(id(), id(), revision, 0, 0, diagnostics),
    );
    heldRuns.delete(revision);
  } catch {
    // The next Run of this revision reports it.
    heldRuns.set(revision, false);
  }
}
async function action(action, revision = null) {
  await send(
    TASK_TOPICS.action,
    taskActionPayload(
      id(),
      action,
      revision,
      ["hint", "discuss"].includes(action) ? $("target").value || null : null,
    ),
  );
}

$("code").oninput = () => {
  st.revisionId = id();
  clearTimeout(st.editTimer);
  st.editTimer = setTimeout(sendCurrentEdit, 250);
};
function sendCurrentEdit() {
  if (!st.room || editorLocked()) return;
  // The server refuses it anyway; saying so here beats a silent drop.
  if (taskCodeTooLarge($("code").value)) return error(CODE_TOO_LARGE);
  send(
    topics.code,
    taskEditPayload(st.revisionId, $("code").value, st.language),
  ).catch(error);
}
$("code").onkeydown = (event) => {
  if (event.key === "F2") {
    event.preventDefault();
    st.tabLeavesEditor = true;
    return;
  }
  if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  const indents = event.key === "Tab" && !st.tabLeavesEditor;
  st.tabLeavesEditor = false;
  // An input method confirming a candidate, or a chord the page does not
  // own, keeps its key. Some input methods end composition before the
  // confirming keydown, which still carries the legacy code 229.
  if (
    !indents ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  const editor = $("code");
  applyEditorEdit(
    editor,
    indentSelection(
      editor.value,
      editor.selectionStart,
      editor.selectionEnd,
      event.shiftKey,
    ),
  );
};
// A line break arrives as input rather than as a key, which leaves out
// composition and chords that type no newline.
$("code").addEventListener("beforeinput", (event) => {
  if (
    applyingEditorEdit() ||
    event.isComposing ||
    !event.cancelable ||
    event.inputType !== "insertLineBreak"
  )
    return;
  event.preventDefault();
  const editor = $("code");
  applyEditorEdit(
    editor,
    indentNewline(
      editor.value,
      editor.selectionStart,
      editor.selectionEnd,
      st.language,
    ),
  );
});
$("target").onchange = () => {
  const target = st.task.completionTargets.find(
    (row) => row.id === $("target").value,
  );
  if (!target) return;
  const at = $("code").value.indexOf(target.marker);
  if (at >= 0) {
    $("code").focus();
    $("code").setSelectionRange(at, at + target.marker.length);
  }
};
$("hint").onclick = () => action("hint").catch(error);
// Discuss and Finish name the revision they captured, so the editor stays
// locked until the action is sent.
async function captureThen(trigger) {
  st.actionPending = true;
  lock();
  try {
    const captured = await capture(trigger);
    await action(trigger, captured.id);
  } catch (value) {
    if (value !== ATTEMPT_ENDED && !attemptFinished()) error(value);
  } finally {
    st.actionPending = false;
    lock();
  }
}
$("discuss").onclick = () => captureThen("discuss");
$("finish").onclick = () => $("confirm").showModal();
$("cancel-finish").onclick = () => $("confirm").close();
$("confirm-finish").onclick = () => {
  $("confirm").close();
  if (editorLocked()) return;
  return captureThen("finish");
};
$("run").onclick = async () => {
  const revision = st.revisionId;
  let gap;
  st.runRevision = revision;
  lock();
  try {
    const captured = await capture("run");
    holdRun(revision);
    gap = "Practice runner did not complete; this is a telemetry gap.";
    const results = await runBrowserTests(
      st.taskId,
      captured.code,
      st.language,
      {
        onStatus(text) {
          $("results").textContent = text;
        },
        taskJudge: {
          ...st.task.publicCases,
          optimization: st.task.optimization,
        },
      },
    );
    $("results").textContent = results.runnerUnavailable
      ? `Practice runner unavailable: ${results.setupError}. No cases executed; this is a telemetry gap.`
      : `${results.passed}/${results.total} public cases passed (learner-reported practice evidence)\n${
          results.setupError ??
          results.cases
            .map((row, index) => caseLine(row, index, st.task?.requiredCases))
            .join("\n")
        }`;
    await send(
      TASK_TOPICS.run,
      taskRunPayload(
        id(),
        id(),
        revision,
        results.runnerUnavailable ? 0 : results.passed,
        results.runnerUnavailable ? 0 : results.total,
        String(
          results.setupError ??
            (results.total ? "" : "Public runner produced no test results."),
        ).slice(0, 4096),
      ),
    );
    // It answers for every Run of this revision that left before it.
    heldRuns.delete(revision);
  } catch (value) {
    if (value !== ATTEMPT_ENDED && !attemptFinished()) error(value);
  } finally {
    st.runRevision = null;
    lock();
    releaseRun(revision, gap);
  }
};
$("thinking").onchange = () =>
  send(TASK_TOPICS.thinking, taskThinkingPayload($("thinking").checked)).catch(
    error,
  );

st.editorView = mountEditorView({
  stack: $("code").closest(".editor-stack"),
  editor: $("code"),
  language: () => st.language,
});

async function publishBoard(blob, strokes) {
  if (!st.room || !blob) return false;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  st.boardSequence += 1;
  const writer = await st.room.localParticipant.streamBytes(
    boardStreamOptions(st.boardSequence, strokes, bytes.byteLength),
  );
  try {
    await writer.write(bytes);
  } catch (value) {
    // A writer left open keeps the agent's reader, and one of its few slots,
    // open.
    await writer.close().catch(() => {});
    throw value;
  }
  await writer.close();
  return true;
}
// The drawing is not part of a code capture, so a Run, Hint or Discuss in
// flight does not take the pen from the learner; only the attempt's end does.
const boardLocked = () =>
  ["ending", "lost", "done"].includes(st.attempt) || taskLocked(st.state);
st.board = mountExampleBoard($("task-board"), {
  locked: boardLocked,
  publish: publishBoard,
  connected: () => Boolean(st.room),
});

// The brief and cases beside the editor, or the editor alone across the page.
// The button stays on screen in both views, so focus never leaves it.
$("maximize-editor").onclick = () => {
  const maximized =
    $("maximize-editor").getAttribute("aria-pressed") !== "true";
  $("maximize-editor").setAttribute("aria-pressed", String(maximized));
  $("task-grid").dataset.maximized = String(maximized);
};

// A result belongs to the expression and the unit it was computed from.
for (const [id, event] of [
  ["calculator-angle", "onchange"],
  ["calculator-input", "oninput"],
])
  $(id)[event] = () => {
    $("calculator-result").textContent = "";
  };

$("calculator").onsubmit = (event) => {
  event.preventDefault();
  try {
    $("calculator-result").textContent = formatResult(
      evaluate($("calculator-input").value, {
        angle: $("calculator-angle").value,
      }),
    );
  } catch (value) {
    $("calculator-result").textContent = value.message;
  }
};

// --- The result --------------------------------------------------------------

function renderReview(value, awaitingResult = false) {
  value = taskReviewForDisplay(value);
  clearError();
  st.review = value;
  st.attempt = "done";
  stopMonitoring();
  stopAttemptTimers();
  lock();
  // The result is the room's last message; nothing else comes from it.
  if (st.room) dropConnection();
  $("clock").textContent = "Task finished";
  $("review").hidden = false;
  localRecording.finish($("review"));
  $("outcome").textContent = outcomeSentence(value.taskAssessment?.outcome);
  const container = $("review-content");
  container.replaceChildren();
  $("new-attempt").hidden = awaitingResult;
  const finalCode = value.taskAssessment?.finalCode;
  // A restored tab has only what the server kept; without its code there is
  // nothing to download.
  const codeLost = st.restored && typeof finalCode !== "string";
  $("export-code").disabled = codeLost;
  // Only a defense is handed in as a recording with its result.
  $("export-submission").hidden = !value.defense;
  $("submission-help").hidden = !value.defense;
  $("submission-status").textContent = "";
  function appendFeedback(label, text) {
    const section = document.createElement("section");
    section.className = "review-item";
    const heading = document.createElement("h3");
    heading.textContent = label;
    const p = document.createElement("p");
    p.textContent = text;
    section.append(heading, p);
    container.append(section);
  }
  if (value.feedbackUnavailable)
    container.textContent = feedbackUnavailableText(awaitingResult, codeLost);
  else if (value.taskAssessment?.dimensions)
    for (const [label, text] of reviewSections(value.taskAssessment))
      appendFeedback(label, text);
  // A defense's record and the marks its rules suggest stand without the
  // review model, so they show whatever became of the feedback.
  for (const [label, text] of defenseSections(value.defense))
    appendFeedback(label, text);
}
$("new-attempt").onclick = () => {
  forgetAttempt();
  location.reload();
};
$("export-code").onclick = () =>
  downloadText(
    st.review?.taskAssessment?.finalCode ?? $("code").value,
    taskCodeFileName(
      st.taskId,
      st.review?.taskAssessment?.language ?? st.language,
    ),
    "text/plain",
  );
/// What the exported file says about itself, so it is not passed along as
/// something it is not.
const EXPORT_NOTICE =
  "Generated by CodeTrial on the learner's own computer: learning feedback, not an authenticated submission or a secure grade.";
$("export-review").onclick = () =>
  downloadText(
    JSON.stringify({ notice: EXPORT_NOTICE, ...st.review }, null, 2),
    `${st.taskId}-result.json`,
    "application/json",
  );
/// Keeps one line of the conversation the runtime sends, as far as it is
/// well formed: a page cannot be made to hold more than a long defense says.
const MAX_TRANSCRIPT_LINES = 5000;
function keepTranscript(line) {
  if (
    !["learner", "jim"].includes(line?.role) ||
    typeof line.text !== "string" ||
    !Number.isFinite(line.at) ||
    st.transcript.length >= MAX_TRANSCRIPT_LINES
  )
    return;
  st.transcript.push({
    role: line.role,
    turnId: typeof line.turnId === "string" ? line.turnId : null,
    at: Math.floor(line.at),
    text: line.text,
  });
}
$("export-submission").onclick = async () => {
  const button = $("export-submission");
  const status = $("submission-status");
  button.disabled = true;
  status.textContent = "Preparing the submission…";
  try {
    const recordingUrl = youtubeUrl($("recording-url").value);
    const submission = await defenseSubmission({
      result: { notice: EXPORT_NOTICE, ...st.review },
      transcript: st.transcript,
      recordingUrl,
    });
    downloadText(submission.bytes, submission.name, "application/zip");
    status.textContent = `Saved ${submission.name}: result.json, code.txt, transcript.txt and manifest.json. ${
      recordingUrl
        ? "It names your YouTube recording."
        : "It names no recording: paste the YouTube link above and download again once the video is up."
    }`;
  } catch (error) {
    status.textContent = `The submission could not be made: ${error.message}`;
  } finally {
    button.disabled = false;
  }
};
// No warning while the rules are armed: a browser leaves fullscreen to show
// the dialog, so even "Stay" would end the attempt as invalid, where leaving
// outright is only an interruption. After the attempt ends, it guards the
// result still on its way.
window.addEventListener("beforeunload", (event) => {
  const resultDue =
    hasStarted() &&
    !st.restored &&
    !["starting", "done"].includes(st.attempt) &&
    !monitoring();
  // Unsaved media outlives the result: the take stays in this tab alone.
  const mediaUnsaved =
    localRecording.unsaved && st.attempt !== "starting" && !monitoring();
  if (resultDue || mediaUnsaved) {
    event.preventDefault();
    event.returnValue = "";
  }
});
function paintClock() {
  if (!st.review && st.state?.deadlineAt)
    $("clock").textContent = `${formatTime(
      timeLeft(
        Date.parse(st.state.deadlineAt),
        serverTimeAt(st.serverClockOffset, performance.now(), Date.now()),
      ).remaining,
    )} remaining`;
}
function startAttemptTimers() {
  st.attemptTimers ??= [
    setInterval(paintClock, 1000),
    setInterval(pollReview, 5000),
  ];
}
function stopAttemptTimers() {
  for (const timer of st.attemptTimers ?? []) clearInterval(timer);
  st.attemptTimers = null;
}
async function pollReview() {
  if (
    !st.activeRoomName ||
    st.attempt === "done" ||
    !hasStarted() ||
    st.reviewPolling
  )
    return;
  // A live room delivers the result itself; the server only has to be asked
  // once the attempt is over or the room is gone.
  if (monitoring() || st.attempt === "starting") return;
  st.reviewPolling = true;
  const signal = requestDeadline();
  let value;
  let refused = false;
  try {
    value = await api(
      `/api/task-reviews/${encodeURIComponent(st.activeRoomName)}`,
      undefined,
      signal,
    );
  } catch (refusal) {
    value = signal.aborted
      ? new Error("The server did not answer in time.")
      : refusal;
    refused = true;
  } finally {
    st.reviewPolling = false;
  }
  // The room may have delivered the result while this was on its way.
  if (st.attempt === "done") return;
  if (refused) {
    if (value.code !== "result_unavailable") return error(value);
    if (st.startUnconfirmed) return startNeverArrived();
    st.activeRoomName = null;
    forgetAttempt();
    renderReview({ assessmentMode: "task", feedbackUnavailable: true });
  } else if (!value.pending) renderReview(value);
  else if (Date.now() >= st.reviewPollUntil)
    renderReview({ assessmentMode: "task", feedbackUnavailable: true }, true);
}

// --- Boot --------------------------------------------------------------------

const isBuiltIn = () =>
  Boolean(st.builtIn) &&
  st.setId === st.builtIn.setId &&
  st.site === st.builtIn.site &&
  st.version === st.builtIn.version;

api("/api/session")
  .then((session) => {
    st.builtIn = session.builtInTask ?? null;
    // The default task needs no sign-in, no server and no PIN: straight to
    // preparing for it, unless an attempt at it is waiting to be collected.
    if (isBuiltIn()) return signedInFlow(openDefault);
    if (!st.site || !Number.isSafeInteger(st.version) || st.version < 1)
      return error({
        code: "site_invalid",
        message:
          "Open this task from the assignment link on your instructor's page; it names the site and version.",
      });
    // A result names a GitHub account, so one signed in under a name of its
    // own choosing signs in again here.
    return session.signedIn && session.githubSignedIn
      ? signedInFlow()
      : showSignin();
  })
  .catch(error);
