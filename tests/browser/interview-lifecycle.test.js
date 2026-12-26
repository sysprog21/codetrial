import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { SDK_WAIT_MS } from "../../scripts/livekit-sdk-timeout.cjs";
import {
  LANGUAGE_KEY,
  createInterviewerReadiness,
  interviewerReconnectMessage,
  isAgent,
  roomInterviewer,
  providerUiState,
} from "../../web/lib.js";
import {
  createBeforeUnloadGuard,
  shouldWarnBeforeUnload,
} from "../../web/before-unload.js";
import { reportIsPersisted } from "../../web/history.js";
import {
  functionBody,
  LEAVE_ROOM,
  leaveRoomSource,
  loadInterview,
  memoryStorage,
  read,
} from "./source.js";
import {
  consumeSelectedPracticeFocus,
  LOBBY_PATH,
  storeReportPracticeFocus,
} from "../../web/problem-picker.js";

function beforeUnloadEvent(target) {
  const event = new Event("beforeunload", { cancelable: true });
  Object.defineProperty(event, "returnValue", {
    configurable: true,
    writable: true,
    value: null,
  });
  target.dispatchEvent(event);
  return event;
}

class CountingTarget extends EventTarget {
  added = 0;
  removed = 0;

  addEventListener(type, ...args) {
    if (type === "beforeunload") this.added += 1;
    super.addEventListener(type, ...args);
  }

  removeEventListener(type, ...args) {
    if (type === "beforeunload") this.removed += 1;
    super.removeEventListener(type, ...args);
  }
}

test("the warning follows interview start through report persistence", () => {
  const target = new CountingTarget();
  const guard = createBeforeUnloadGuard(target);
  const lifecycle = { endsAt: 0, reportPersisted: false };
  const update = () => guard.setEnabled(shouldWarnBeforeUnload(lifecycle));

  // The media/device preflight has no deadline yet, so leaving stays quiet.
  update();
  assert.equal(beforeUnloadEvent(target).defaultPrevented, false);

  // init() sets endsAt only after connect() finishes; this is the timed start.
  lifecycle.endsAt = Date.now() + 45 * 60 * 1000;
  update();
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);
  assert.equal(beforeUnloadEvent(target).returnValue, true);

  // A failed save is not enough. Either actual Past attempts source can make
  // the report reachable; once one reports success, the listener is removed.
  lifecycle.reportPersisted = reportIsPersisted({
    local: "failed",
    account: "failed",
  });
  update();
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);

  lifecycle.reportPersisted = reportIsPersisted({
    local: "saved",
    account: "failed",
  });
  update();
  assert.equal(beforeUnloadEvent(target).defaultPrevented, false);
  assert.equal(target.added, 1, "the listener is not registered twice");
  assert.equal(target.removed, 1, "successful persistence removes it");
});

test("the unload listener can be disposed without leaving a stale handler", () => {
  const target = new CountingTarget();
  const guard = createBeforeUnloadGuard(target);

  guard.setEnabled(true);
  guard.setEnabled(true);
  assert.equal(target.added, 1);
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);

  guard.dispose();
  guard.dispose();
  assert.equal(target.removed, 1);
  assert.equal(beforeUnloadEvent(target).defaultPrevented, false);
});

test("untimed work is protected until its report is persisted", () => {
  const target = new CountingTarget();
  const guard = createBeforeUnloadGuard(target);
  const lifecycle = { endsAt: 0, workStarted: true, reportPersisted: false };
  guard.setEnabled(shouldWarnBeforeUnload(lifecycle));
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);
  lifecycle.reportPersisted = true;
  guard.setEnabled(shouldWarnBeforeUnload(lifecycle));
  assert.equal(beforeUnloadEvent(target).defaultPrevented, false);
});

test("interview wiring starts after preflight and only persistence releases it", () => {
  const page = read("web/interview.js");
  const init = functionBody(page, "init");
  const preflight = init.indexOf("const preflight = await runAudioCheck()");
  const connect = init.indexOf("await connect(preflight,");
  const deadline = init.indexOf("state.endsAt = startup.startedAt");
  const guard = init.indexOf("updateBeforeUnloadGuard()", deadline);

  assert.ok(preflight !== -1 && preflight < connect);
  assert.ok(connect !== -1 && connect < deadline);
  assert.ok(deadline !== -1 && deadline < guard);
  assert.match(page, /endsAt: 0,[\s\S]*reportPersisted: false/);
  assert.match(
    page,
    /shouldWarnBeforeUnload\([\s\S]*endsAt: state\.endsAt,[\s\S]*reportPersisted: state\.reportPersisted/,
  );

  const ending = functionBody(page, "endInterview");
  assert.doesNotMatch(ending, /beforeUnloadGuard\.setEnabled\(false\)/);
  const save = functionBody(page, "saveHistory");
  assert.match(save, /state\.reportPersisted = false/);
  assert.match(save, /const generation = \+\+saveGeneration/);
  assert.match(
    save,
    /generation === saveGeneration &&\s*reportIsPersisted\(result\)/,
  );
  assert.ok(
    save.indexOf("reportIsPersisted(result)") >
      save.indexOf("await saveReportHistory(entry)"),
  );
});

test("startup notices settle once and replacement notices cannot start a timer", async () => {
  let timeout;
  let cancelled = 0;
  let now = 10;
  const gate = createInterviewerReadiness({
    now: () => now,
    schedule: (fn) => {
      timeout = fn;
      return 1;
    },
    cancel: () => {
      cancelled += 1;
    },
  });
  gate.arm();
  let settled = false;
  gate.wait.then(() => {
    settled = true;
  });
  gate.receive({ type: "interviewer_state", reconnecting: false });
  gate.receive({ type: "other", startup: "ready" });
  await Promise.resolve();
  assert.equal(settled, false);
  now = 30;
  gate.receive({ type: "interviewer_state", startup: "ready" });
  now = 50;
  gate.receive({ type: "interviewer_state", startup: "ready" });
  timeout();
  assert.deepEqual(await gate.wait, { startup: "ready", startedAt: 30 });
  assert.equal(cancelled, 1);

  timeout = undefined;
  const missing = createInterviewerReadiness({
    schedule: (fn) => {
      timeout = fn;
      return 2;
    },
    cancel: () => {},
  });
  // The wait is counted from the join, not from before consent and the token.
  assert.equal(timeout, undefined);
  missing.arm();
  missing.arm();
  timeout();
  assert.equal((await missing.wait).startup, "failed");
});

// The agent's age for the opening is the only clock that crosses domains, so a
// malformed one must start the timer now rather than in the past or future.
test("a ready notice with a malformed age starts the timer at receipt", async () => {
  for (const [elapsedMs, startedAt] of [
    [20, 980],
    [0, 1000],
    [-1, 1000],
    [-60_000, 1000],
    [1.5, 1000],
    ["10", 1000],
    [Number.NaN, 1000],
    [undefined, 1000],
  ]) {
    const gate = createInterviewerReadiness({
      now: () => 1000,
      schedule: () => 1,
      cancel() {},
    });
    gate.receive({ type: "interviewer_state", startup: "ready", elapsedMs });
    assert.deepEqual(
      await gate.wait,
      { startup: "ready", startedAt },
      `elapsedMs ${String(elapsedMs)}`,
    );
  }
});

test("a refused start keeps the original body error as its cause", async () => {
  const source = functionBody(read("web/replay-feed.js"), "postStartJson");
  for (const cause of [
    new SyntaxError("HTML"),
    new TypeError("stream closed"),
  ]) {
    const start = runInNewContext(
      `${source.replace("export ", "")}\n}\npostStartJson`,
      {
        AbortSignal,
        START_REQUEST_TIMEOUT_MS: 20_000,
        fetch: async () => ({
          ok: false,
          status: 502,
          json: async () => {
            throw cause;
          },
        }),
      },
    );
    const message = "Failed to create a session.";
    await assert.rejects(start("/api/token", {}, message), (error) => {
      assert.equal(error.message, message);
      assert.equal(error.status, 502);
      assert.equal(error.cause, cause);
      return true;
    });
  }
});

test("the actual connection preserves refusal reasons and gates the init deadline on readiness", async () => {
  const page = read("web/interview.js");
  const init = functionBody(page, "init");
  const tail = init.slice(init.indexOf("const startup = await connect"));
  for (const outcome of [
    "ready",
    "failed",
    "offline",
    "refused",
    "strict-refused",
    "strict-timeout",
    "joined-error",
    "recording-failed",
    "ended-ready",
    "strict-failed",
  ]) {
    const strict = outcome.startsWith("strict-");
    const refused = outcome.includes("refused") || outcome === "strict-timeout";
    const startClickedAt = 2_000;
    const serverReason = "The interview service is at capacity.";
    const expectedReason =
      outcome === "strict-timeout"
        ? "Strict Interview connection timed out. Return to the lobby or retry media preflight."
        : strict
          ? serverReason
          : "The live interview service is busy or rate limited.";
    const delivered = [];
    let gate;
    let ticks = 0;
    let intervals = 0;
    let banner = "";
    let mediaStopped = 0;
    let boardRefreshes = 0;
    const warnings = [];
    // As init leaves it before connect: Practice work is guarded from page
    // load, and nothing in the start may arm the guard for Strict.
    const context = {
      protected: !strict,
      state: {
        endsAt: 0,
        phase: "live",
        language: "python",
        workStarted: !strict,
      },
      preferredLanguage: "python",
      languageChoiceCommitted: false,
      LANGUAGE_KEY,
      writeStored() {},
      board: { ready: false },
      exampleBoard: {
        refresh: () => {
          boardRefreshes += 1;
        },
      },
      preflight: { startedAt: startClickedAt },
      presenting: false,
      createInterviewerReadiness: () => {
        gate = createInterviewerReadiness({
          now: () => 1000,
          schedule: () => 1,
          cancel: () => {},
        });
        return gate;
      },
      providerUiState,
      interviewerReconnectMessage,
      setAgentStateLabel() {},
      consentGiven: () => true,
      recordConsent: async () =>
        outcome === "recording-failed" ? "interview-one" : null,
      AbortSignal,
      setTimeout,
      clearTimeout,
      LIVEKIT_SDK_LOAD_TIMEOUT_MS: SDK_WAIT_MS,
      START_REQUEST_TIMEOUT_MS: 20_000,
      fetch: async () => {
        if (outcome === "offline")
          throw new Error("Live session not configured");
        if (refused)
          return {
            ok: false,
            status: outcome === "strict-timeout" ? 504 : 503,
            json: async () => ({ error: serverReason, code: "capacity" }),
          };
        return {
          ok: true,
          json: async () => ({ durationMin: 45, problemPage: "two-sum" }),
        };
      },
      problem: { page: "two-sum" },
      strict,
      previousAssignment: () => null,
      rememberAssignment() {},
      loadProblem: async () => ({ page: "two-sum", starterCode: {} }),
      loadJudge: async () => null,
      renderProblem() {},
      initializeLanguages() {},
      initializeCandidateCases() {},
      updateRunAvailability() {},
      tabStorage: {},
      params: new URLSearchParams(),
      namedDuration: false,
      durationMin: 45,
      codingMinutes: 45,
      behavioralMinutes: 0,
      interviewLoop: "coding_only",
      mode: "coding",
      interviewProfile: {},
      interviewGrounding: null,
      editorOptions: { execution: true },
      nodes: {
        hideExamples: { checked: false },
        interviewerAccent: { value: "" },
        interviewerVoice: { value: "" },
        editor: { disabled: strict },
        run: { disabled: false },
        audioStatus: { textContent: "" },
        audioCheck: { hidden: true, querySelectorAll: () => [] },
        audioLeave: {},
        audioJoin: { addEventListener() {} },
        end: { disabled: true },
        withdrawConsent: {},
        endingWithdrawConsent: {},
      },
      applyGrantedDuration() {},
      liveKitSdkReady: Promise.resolve(true),
      connectLiveKit: async () => {
        context.state.joinedRoom = true;
        if (outcome === "joined-error")
          throw new Error("Integrity publication failed");
      },
      recordingEnabled: outcome === "recording-failed",
      startRecording: () => new Promise(() => {}),
      recordReplay() {},
      recordStage() {},
      currentCode: () => "",
      exampleDrawingEnabled: true,
      candidateLedEnabled: false,
      whiteboard: false,
      stopPreflight() {},
      stopLocalMedia: () => {
        mediaStopped += 1;
      },
      releaseStart() {},
      pendingPublishes: [],
      localRecording: { needsMicrophone: false, stop() {} },
      setBanner: (_source, text) => {
        banner = text;
        delivered.push("banner");
      },
      addTranscript() {
        delivered.push("offline");
      },
      publishCode() {},
      updateBeforeUnloadGuard() {
        context.protected = shouldWarnBeforeUnload(context.state);
      },
      tickTimer: () => {
        ticks += 1;
      },
      setInterval: () => {
        intervals += 1;
      },
      console: { warn: (_message, error) => warnings.push(error?.message) },
    };
    const running = runInNewContext(
      `${functionBody(read("web/replay-feed.js"), "postStartJson").replace("export ", "")}\n}\n${functionBody(page, "detachRoom")}\n}\n${functionBody(page, "abandonStart")}\n}\n${functionBody(page, "connect")}\n}\n(async () => {${tail}\n})()`,
      context,
    );
    await new Promise((resolve) => setImmediate(resolve));
    if (!refused && outcome !== "offline" && outcome !== "joined-error") {
      assert.equal(
        context.state.endsAt,
        0,
        `${outcome}: ${warnings.join(", ")}`,
      );
      assert.equal(ticks, 0);
      assert.equal(
        context.board.ready,
        false,
        `${outcome}: ${warnings.join(", ")}`,
      );
      assert.equal(boardRefreshes, 0);
      // Practice work is editable from page load; Strict editing waits for
      // the clock, so there is nothing yet to protect.
      assert.equal(
        context.protected,
        !strict,
        `${outcome}: work is protected before readiness`,
      );
      assert.equal(
        context.nodes.editor.disabled,
        strict,
        `${outcome}: Strict editing waits for the clock`,
      );
      if (outcome === "ended-ready") context.state.phase = "ending";
      gate.receive({
        type: "interviewer_state",
        startup: outcome.endsWith("ready") ? "ready" : "failed",
        reason: "billing",
      });
    }
    await running;
    if (outcome === "ended-ready") {
      assert.equal(context.state.endsAt, 0);
      assert.equal(intervals, 0);
      assert.equal(context.board.ready, false);
      assert.equal(banner, "");
      continue;
    }
    if (outcome === "strict-failed") {
      assert.match(banner, /billing/);
      assert.doesNotMatch(banner, /work the problem offline/);
      assert.equal(context.nodes.editor.disabled, true);
      assert.equal(context.nodes.run.disabled, true);
      assert.equal(context.state.endsAt, 0);
      continue;
    }
    assert.equal(
      context.protected,
      !strict,
      `${outcome}: editable work stays protected`,
    );
    if (refused) {
      assert.ok(banner.includes(expectedReason), `${outcome}: ${banner}`);
      assert.equal(mediaStopped, 1);
      assert.deepEqual(delivered, strict ? ["banner"] : ["banner", "offline"]);
      if (strict) {
        assert.equal(context.nodes.editor.disabled, true);
        assert.equal(context.nodes.run.disabled, true);
        assert.equal(context.nodes.audioStatus.textContent, expectedReason);
        assert.equal(context.state.endsAt, 0);
        assert.equal(ticks, 0);
        assert.equal(intervals, 0);
        assert.equal(context.board.ready, false);
        continue;
      }
    }
    assert.equal(context.board.ready, true);
    assert.equal(boardRefreshes, 1);
    if (outcome === "ready") {
      assert.equal(context.state.endsAt, 1000 + 45 * 60 * 1000);
      assert.equal(ticks, 1);
      assert.equal(intervals, 1);
    } else if (outcome === "offline" || outcome === "refused") {
      assert.equal(context.state.endsAt, startClickedAt + 45 * 60 * 1000);
      assert.equal(ticks, 1);
      assert.equal(intervals, 1);
    } else {
      assert.equal(context.state.endsAt, 0);
      assert.equal(ticks, 0);
      assert.equal(intervals, 0);
      assert.match(
        banner,
        outcome === "joined-error"
          ? /provider could not be reached/
          : /billing/,
      );
      assert.equal(mediaStopped, 1);
    }
  }
});

test("departure fails startup only after the last interviewer leaves", async () => {
  const source = functionBody(read("web/interview.js"), "connectLiveKit");
  const handlerSource =
    /room\.on\(livekit\.RoomEvent\.ParticipantDisconnected,\s*(\(participant\) => \{[\s\S]*?\n  \})\);/.exec(
      source,
    )?.[1];
  assert.ok(handlerSource, "the participant departure handler exists");
  const gate = createInterviewerReadiness({
    schedule: () => 1,
    cancel: () => {},
  });
  const state = {
    agentIdentity: "interviewer-primary",
    interviewerReadiness: gate,
  };
  let updates = 0;
  const primary = { identity: state.agentIdentity, kind: "AGENT" };
  const other = { identity: "interviewer-other", kind: "AGENT" };
  const room = {
    remoteParticipants: new Map([
      [primary.identity, primary],
      [other.identity, other],
    ]),
  };
  const handler = runInNewContext(`(${handlerSource})`, {
    state,
    isAgent,
    room,
    roomInterviewer,
    queueMicrotask,
    roomParticipants: () => [...room.remoteParticipants.values()],
    updateAgentState: () => {
      updates += 1;
    },
  });
  room.remoteParticipants.delete(primary.identity);
  handler(primary);
  handler({ identity: "candidate" });
  await Promise.resolve();
  assert.equal(gate.pending, true);
  assert.equal(
    roomInterviewer([...room.remoteParticipants.values()], state.agentIdentity),
    undefined,
    "waiting for readiness does not adopt another agent as the pinned report sender",
  );
  room.remoteParticipants.delete(other.identity);
  handler(other);
  assert.equal((await gate.wait).startup, "failed");
  assert.equal(updates, 3);
});

test("an agent departing before identity binding fails readiness, but a candidate does not", async () => {
  const source = functionBody(read("web/interview.js"), "connectLiveKit");
  const handlerSource =
    /room\.on\(livekit\.RoomEvent\.ParticipantDisconnected,\s*(\(participant\) => \{[\s\S]*?\n  \})\);/.exec(
      source,
    )?.[1];
  assert.ok(handlerSource);
  const gate = createInterviewerReadiness({ schedule: () => 1, cancel() {} });
  const agent = { identity: "agent", kind: "AGENT" };
  const duplicate = { identity: "duplicate", kind: "AGENT" };
  const room = {
    remoteParticipants: new Map([
      [agent.identity, agent],
      [duplicate.identity, duplicate],
    ]),
  };
  const handler = runInNewContext(`(${handlerSource})`, {
    state: { agentIdentity: null, interviewerReadiness: gate },
    isAgent,
    room,
    roomInterviewer,
    queueMicrotask,
    roomParticipants: () => [...room.remoteParticipants.values()],
    updateAgentState() {},
  });
  handler({ identity: "candidate", kind: "STANDARD" });
  await Promise.resolve();
  assert.equal(gate.pending, true);
  room.remoteParticipants.delete(duplicate.identity);
  handler(duplicate);
  await Promise.resolve();
  assert.equal(
    gate.pending,
    true,
    "removing a duplicate leaves the real interviewer waiting",
  );
  room.remoteParticipants.delete(agent.identity);
  handler(agent);
  assert.equal((await gate.wait).startup, "failed");
  assert.equal(gate.pending, false);
});

test("LiveKit stays connected while the native leave warning is pending", () => {
  const connect = functionBody(read("web/interview.js"), "connectLiveKit");
  const roomOptions = /new livekit\.Room\(\{([\s\S]*?)\}\)/.exec(connect)?.[1];

  assert.ok(roomOptions, "the interview creates its LiveKit room here");
  // LiveKit defaults this option to true and disconnects on beforeunload,
  // before the browser can honor the candidate choosing to stay on the page.
  assert.match(roomOptions, /disconnectOnPageLeave:\s*false/);
});

test("the room disconnects on actual pagehide, not when beforeunload is cancelled", () => {
  const source = read("web/interview.js");
  assert.match(
    source,
    /window\.addEventListener\("pagehide", finalizeRecoveryOnPageHide\)/,
  );

  const target = new EventTarget();
  const calls = [];
  const state = {
    phase: "live",
    initialMediaPublished: true,
    room: {
      disconnect() {
        calls.push("disconnect");
        return Promise.resolve();
      },
    },
  };
  const reportRecovery = { finish: () => calls.push("finish") };
  const body = functionBody(source, "finalizeRecoveryOnPageHide");
  const pagehide = new Function(
    "state",
    "reportRecovery",
    "localRecording",
    "releaseStart",
    `${body}\n}\nreturn finalizeRecoveryOnPageHide;`,
  )(state, reportRecovery, { dispose: () => calls.push("dispose") }, () =>
    calls.push("release"),
  );
  const guard = createBeforeUnloadGuard(target);

  guard.setEnabled(true);
  target.addEventListener("pagehide", pagehide);

  // A cancelled native prompt dispatches beforeunload, but no pagehide.
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);
  assert.deepEqual(calls, []);

  // Once navigation really proceeds, pagehide performs room cleanup.
  target.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(calls, ["dispose", "disconnect", "release"]);

  // A page the back-forward cache keeps comes back to the same start.
  calls.length = 0;
  pagehide({ persisted: true });
  assert.deepEqual(calls, ["dispose", "disconnect"]);

  guard.dispose();
  target.removeEventListener("pagehide", pagehide);
});

// The stubs every leaveRoom test shares, so a dependency leaveRoom gains is
// added here once; each test passes only what it changes.
function loadLeaveRoom(target, overrides = {}) {
  return loadInterview(LEAVE_ROOM, {
    globalThis: {},
    reportRecovery: {},
    pendingPublishes: [],
    beforeUnloadGuard: createBeforeUnloadGuard(target),
    window: target,
    stopEndingClock: () => {},
    stopAvatar: () => {},
    stopLocalMedia: () => {},
    localRecording: { stop: async () => {}, finish() {} },
    shouldWarnBeforeUnload,
    consumeSelectedPracticeFocus,
    LOBBY_PATH,
    tabStorage: memoryStorage(),
    ...overrides,
  });
}

test("the Leave button releases the warning before tearing down the session", async () => {
  const calls = [];
  const target = new CountingTarget();
  const guard = createBeforeUnloadGuard(target);
  guard.setEnabled(true);

  const location = {};
  Object.defineProperty(location, "href", {
    set(value) {
      calls.push(`navigate:${value}`);
      assert.equal(beforeUnloadEvent(target).defaultPrevented, false);
    },
  });
  target.location = location;

  const beforeUnloadGuard = {
    setEnabled: guard.setEnabled,
    dispose() {
      calls.push("guard-off");
      guard.dispose();
    },
  };
  const state = {
    phase: "ending",
    workStarted: true,
    reportReceiving: false,
    room: {
      disconnect() {
        calls.push("disconnect");
        return Promise.reject(new Error("disconnect failed"));
      },
    },
  };
  let rejectStop = true;
  const endingDetail = { textContent: "" };
  const endingLeaveStatus = { textContent: "" };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { endingDetail, endingLeaveStatus },
    reportRecovery: { finish: () => calls.push("finish") },
    beforeUnloadGuard,
    setTimeout: () => {},
    REQUEST_TIMEOUT_MS: 10_000,
    stopEndingClock: () => calls.push("stop-clock"),
    stopAvatar: () => calls.push("stop-avatar"),
    stopLocalMedia: () => calls.push("stop-media"),
    localRecording: {
      stop: async () => {
        if (rejectStop) throw new Error("stop failed");
      },
    },
  });

  await leaveRoom();
  assert.equal(
    endingLeaveStatus.textContent,
    "Could not return to the lobby. Try again.",
  );
  assert.equal(endingDetail.textContent, "");
  assert.equal(state.leavingRoom, false);
  assert.ok(calls.every((call) => !call.startsWith("navigate:")));
  assert.ok(calls.includes("disconnect"));
  assert.equal(beforeUnloadEvent(target).defaultPrevented, true);
  state.reportPersisted = true;
  rejectStop = false;
  calls.length = 0;
  await leaveRoom();

  assert.deepEqual(calls, [
    "guard-off",
    "stop-clock",
    "stop-avatar",
    "stop-media",
    "navigate:/index.html",
  ]);
  assert.equal(target.removed, 2);

  const completed = calls.length;
  await leaveRoom();
  assert.equal(calls.length, completed);
  const { downloadReport } = loadInterview(["downloadReport"], {
    state,
    nodes: { report: { querySelector: () => ({}) } },
  });
  await downloadReport();
  assert.ok(!state.downloadingReport);
});

test("a return that stays on the page settles the outage queue and leaves once", async () => {
  const target = new CountingTarget();
  const stopped = () =>
    Promise.reject(new DOMException("Stopped", "AbortError"));
  target.navigation = {
    navigate: () => ({ committed: stopped(), finished: stopped() }),
  };
  const rejected = [];
  let left = 0;
  const state = {
    phase: "ending",
    workStarted: true,
    connected: false,
    room: { disconnect: async () => (left += 1) },
  };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { endingLeaveStatus: { textContent: "" } },
    pendingPublishes: [{ reject: (error) => rejected.push(error.message) }],
  });

  await leaveRoom();
  assert.equal(state.leavingRoom, false);
  assert.deepEqual(rejected, ["room disconnected"]);
  assert.equal(state.room, null);
  await leaveRoom();
  assert.equal(left, 1);
});

test("a cancelled return stays quiet while a failed one offers a retry", async () => {
  const target = new CountingTarget();
  let rejection;
  target.navigation = {
    navigate() {
      return {
        committed: Promise.reject(rejection),
        finished: Promise.reject(rejection),
      };
    },
  };
  const state = { phase: "ending", workStarted: true, reportPersisted: true };
  const explanation =
    "The report could not be read. Retry or show the summary.";
  const endingDetail = { textContent: explanation };
  const endingLeaveStatus = { textContent: "" };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { endingDetail, endingLeaveStatus },
  });

  const stopped = () => new DOMException("Stopped", "AbortError");
  rejection = stopped();
  await leaveRoom();
  assert.equal(state.leavingRoom, false);
  assert.equal(endingLeaveStatus.textContent, "");

  rejection = new TypeError("Navigation failed");
  await leaveRoom();
  assert.equal(state.leavingRoom, false);
  assert.equal(
    endingLeaveStatus.textContent,
    "Could not return to the lobby. Try again.",
  );

  // A later Stop clears the failure, never the overlay's explanation.
  rejection = stopped();
  await leaveRoom();
  assert.equal(endingLeaveStatus.textContent, "");
  assert.equal(endingDetail.textContent, explanation);
});

test("a failed return from a report without a leave status stays handled", async () => {
  const target = new CountingTarget();
  const failure = new TypeError("Navigation failed");
  target.navigation = {
    navigate() {
      return {
        committed: Promise.reject(failure),
        finished: Promise.reject(failure),
      };
    },
  };
  // A report rendered without a save result has no #report-leave-status.
  const state = { phase: "report", workStarted: true, reportPersisted: true };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { report: { querySelector: () => null } },
  });

  await leaveRoom();
  assert.equal(state.leavingRoom, false);
  assert.equal(state.leaveFailure, null);
});

test("a cancelled return after Skip says so and keeps the unload warning off", async () => {
  const target = new CountingTarget();
  const stopped = () =>
    Promise.reject(new DOMException("Stopped", "AbortError"));
  target.navigation = {
    navigate: () => ({ committed: stopped(), finished: stopped() }),
  };
  // The candidate confirmed Skip, so no report will be saved.
  const state = { phase: "ending", workStarted: true, reportSkipped: true };
  const nodes = {
    endingTitle: { textContent: "Skipping report..." },
    endingDetail: { textContent: "" },
    leaveRoom: { textContent: "", hidden: true, focus() {} },
  };
  const guard = createBeforeUnloadGuard(target);
  guard.setEnabled(true);
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes,
    beforeUnloadGuard: guard,
  });

  await leaveRoom();
  assert.equal(state.leavingRoom, false);
  assert.equal(nodes.endingTitle.textContent, "Report skipped");
  assert.equal(nodes.endingDetail.textContent, "You can return to the lobby.");
  assert.equal(beforeUnloadEvent(target).defaultPrevented, false);
});

test("a stopped return without the Navigation API frees Done after a bounded wait", async () => {
  const target = new CountingTarget();
  const visits = [];
  const location = {};
  Object.defineProperty(location, "href", {
    set(value) {
      visits.push(value);
    },
  });
  target.location = location;
  const timers = [];
  const recordingPanels = [];
  const leaveStatus = { textContent: "" };
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: {},
  };
  const report = {
    querySelector: (selector) =>
      selector === "#report-leave-status" ? leaveStatus : null,
  };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { report, endingDetail: { textContent: "" } },
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    REQUEST_TIMEOUT_MS: 10_000,
    localRecording: {
      stop: async () => {},
      finish: (node) => recordingPanels.push(node),
    },
  });

  await leaveRoom();
  assert.deepEqual(visits, ["/index.html"]);
  assert.equal(state.leavingRoom, true);
  // Stop leaves this page active, and nothing reports it.
  assert.deepEqual(
    timers.map(({ delay }) => delay),
    [10_000],
  );
  timers[0].callback();
  assert.equal(state.leavingRoom, false);
  // Leaving moved the recording panel into the hidden ending overlay.
  assert.deepEqual(recordingPanels, [report]);
  await leaveRoom();
  assert.deepEqual(visits, ["/index.html", "/index.html"]);
});

test("a bounded wait left from an earlier return does not free a later one", async () => {
  const target = new CountingTarget();
  const visits = [];
  const location = {};
  Object.defineProperty(location, "href", {
    set(value) {
      visits.push(value);
    },
  });
  target.location = location;
  const timers = new Map();
  let timerId = 0;
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: {},
  };
  const report = { querySelector: () => ({ textContent: "" }) };
  const { leaveRoom, restoreRoomDeparture } = loadLeaveRoom(target, {
    state,
    nodes: { report, endingDetail: { textContent: "" } },
    setTimeout(callback) {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    REQUEST_TIMEOUT_MS: 10_000,
  });

  await leaveRoom();
  // The page cache brings the report back before the first wait ends.
  restoreRoomDeparture();
  await leaveRoom();
  // Only the second return's wait is still pending, so nothing left from
  // the first can free it early.
  assert.deepEqual([...timers.keys()], [2]);
  for (const callback of timers.values()) {
    assert.equal(state.leavingRoom, true);
    await leaveRoom();
    assert.deepEqual(visits, ["/index.html", "/index.html"]);
    callback();
  }
  assert.equal(state.leavingRoom, false);
});

test("the bounded wait keeps a slow Practice this drill, and Done then drops it", async () => {
  const target = new CountingTarget();
  const visits = [];
  const location = {};
  Object.defineProperty(location, "href", {
    set(value) {
      visits.push(value);
    },
  });
  target.location = location;
  const timers = [];
  const tabStorage = memoryStorage();
  const drill = () => tabStorage.getItem("codetrial.selectedPracticeFocus");
  const item = {
    phase: "Test",
    weakness: "Test boundaries",
    drill: "Build a test table",
    successCriterion: "Predict each output",
  };
  const itemStatus = { textContent: "" };
  const practiceButton = {
    dataset: { practiceFocus: "0" },
    parentElement: { querySelector: () => itemStatus },
  };
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: { improvementPlan: [item] },
  };
  const report = { querySelector: () => ({ textContent: "" }) };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { report, endingDetail: { textContent: "" } },
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    REQUEST_TIMEOUT_MS: 10_000,
    storeReportPracticeFocus,
    tabStorage,
    problem: { page: "pair-match" },
  });

  await leaveRoom(practiceButton);
  assert.ok(drill());
  // A lobby slower than the wait may still arrive and read the drill.
  timers[0].callback();
  assert.equal(state.leavingRoom, false);
  assert.ok(drill());
  // Done after that goes back without the drill.
  await leaveRoom();
  assert.equal(drill(), null);
  assert.deepEqual(visits, ["/index.html", "/index.html"]);
});

test("a stopped or failed Practice this return drops its drill", async () => {
  const target = new CountingTarget();
  let rejection;
  target.navigation = {
    navigate: () => ({
      committed: Promise.reject(rejection),
      finished: Promise.reject(rejection),
    }),
  };
  const tabStorage = memoryStorage();
  const drill = () => tabStorage.getItem("codetrial.selectedPracticeFocus");
  const item = {
    phase: "Test",
    weakness: "Test boundaries",
    drill: "Build a test table",
    successCriterion: "Predict each output",
  };
  const practiceButton = {
    dataset: { practiceFocus: "0" },
    parentElement: { querySelector: () => ({ textContent: "" }) },
    scrollIntoView() {},
  };
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: { improvementPlan: [item] },
  };
  const report = { querySelector: () => ({ textContent: "" }) };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { report, endingDetail: { textContent: "" } },
    storeReportPracticeFocus,
    tabStorage,
    problem: { page: "pair-match" },
    document: { activeElement: practiceButton },
  });

  // Without Done after it, a lobby reached by Back would apply this drill.
  for (rejection of [
    new DOMException("Stopped", "AbortError"),
    new TypeError("Navigation failed"),
  ]) {
    await leaveRoom(practiceButton);
    assert.equal(state.leavingRoom, false);
    assert.equal(drill(), null, rejection.name);
  }
});

test("a Practice this that stores its drill clears its earlier save failure", async () => {
  const target = new CountingTarget();
  const stopped = () =>
    Promise.reject(new DOMException("Stopped", "AbortError"));
  target.navigation = {
    navigate: () => ({ committed: stopped(), finished: stopped() }),
  };
  let refuse = true;
  const stored = memoryStorage();
  const tabStorage = {
    ...stored,
    setItem(key, value) {
      if (refuse) throw new DOMException("Full", "QuotaExceededError");
      stored.setItem(key, value);
    },
  };
  const itemStatus = { textContent: "" };
  const practiceButton = {
    dataset: { practiceFocus: "0" },
    parentElement: { querySelector: () => itemStatus },
  };
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: {
      improvementPlan: [
        {
          phase: "Test",
          weakness: "Test boundaries",
          drill: "Build a test table",
          successCriterion: "Predict each output",
        },
      ],
    },
  };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: {
      report: { querySelector: () => null },
      endingDetail: { textContent: "" },
    },
    storeReportPracticeFocus,
    tabStorage,
    problem: { page: "pair-match" },
    document: { activeElement: practiceButton },
  });

  await leaveRoom(practiceButton);
  assert.equal(itemStatus.textContent, "Could not save this practice focus.");
  // Saved on the next try, so the earlier failure no longer applies.
  refuse = false;
  await leaveRoom(practiceButton);
  assert.equal(itemStatus.textContent, "");
});

test("a failed Practice this return reports beside its own item", async () => {
  const target = new CountingTarget();
  target.navigation = {
    navigate: () => ({
      committed: Promise.reject(new TypeError("Navigation failed")),
      finished: Promise.reject(new TypeError("Navigation failed")),
    }),
  };
  const itemStatus = { textContent: "stale" };
  const leaveStatus = { textContent: "" };
  const scrolled = [];
  const practiceButton = {
    parentElement: {
      querySelector: (selector) =>
        selector === "[data-practice-focus-status]" ? itemStatus : null,
    },
    scrollIntoView: (options) => scrolled.push(options),
  };
  const state = {
    phase: "report",
    workStarted: true,
    reportPersisted: true,
    report: {},
  };
  const report = {
    querySelector: (selector) =>
      selector === "#report-leave-status" ? leaveStatus : null,
  };
  const { leaveRoom } = loadLeaveRoom(target, {
    state,
    nodes: { report, endingDetail: { textContent: "" } },
    document: { activeElement: practiceButton },
    storeReportPracticeFocus: () => true,
    problem: { page: 1 },
  });

  await leaveRoom(practiceButton);
  assert.equal(state.leavingRoom, false);
  assert.equal(
    itemStatus.textContent,
    "Could not return to the lobby. Try again.",
  );
  assert.equal(leaveStatus.textContent, "");
  assert.deepEqual(scrolled, [{ block: "center" }]);
});

for (const firstPractice of [true, false]) {
  test(`a return after a failed ${firstPractice ? "Practice this" : "Done"} clears that failure`, async () => {
    const target = new CountingTarget();
    let calls = 0;
    target.navigation = {
      navigate: () => {
        calls += 1;
        if (calls === 1)
          return {
            committed: Promise.reject(new TypeError("Navigation failed")),
            finished: Promise.reject(new TypeError("Navigation failed")),
          };
        const pending = new Promise(() => {});
        return { committed: pending, finished: pending };
      },
    };
    const itemStatus = { textContent: "" };
    const leaveStatus = { textContent: "" };
    const practiceButton = {
      parentElement: {
        querySelector: (selector) =>
          selector === "[data-practice-focus-status]" ? itemStatus : null,
      },
      scrollIntoView: () => {},
    };
    const state = {
      phase: "report",
      workStarted: true,
      reportPersisted: true,
      report: {},
    };
    const report = {
      querySelector: (selector) =>
        selector === "#report-leave-status" ? leaveStatus : null,
    };
    const { leaveRoom } = loadLeaveRoom(target, {
      state,
      nodes: { report, endingDetail: { textContent: "" } },
      document: { activeElement: null },
      storeReportPracticeFocus: () => true,
      problem: { page: 1 },
    });

    await leaveRoom(firstPractice ? practiceButton : undefined);
    const failed = firstPractice ? itemStatus : leaveStatus;
    assert.equal(
      failed.textContent,
      "Could not return to the lobby. Try again.",
    );
    void leaveRoom(firstPractice ? undefined : practiceButton);
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(state.leavingRoom, true);
    assert.deepEqual(
      [itemStatus.textContent, leaveStatus.textContent],
      ["", ""],
    );
  });
}

test("restoring an interview after departure reinstates its unload policy", () => {
  const source = read("web/interview.js");
  const listener = source.match(
    /window\.addEventListener\("pageshow", \(event\) => \{[\s\S]+?\n\}\);/,
  )[0];
  for (const reportPersisted of [false, true]) {
    const target = new CountingTarget();
    const state = { leavingRoom: true, workStarted: true, reportPersisted };
    new Function(
      "window",
      "state",
      "strict",
      "beforeUnloadGuard",
      "shouldWarnBeforeUnload",
      "consumeSelectedPracticeFocus",
      "tabStorage",
      `${listener}\n${leaveRoomSource(source)}`,
    )(
      target,
      state,
      false,
      createBeforeUnloadGuard(target),
      shouldWarnBeforeUnload,
      consumeSelectedPracticeFocus,
      memoryStorage(),
    );

    const restore = new Event("pageshow");
    Object.defineProperty(restore, "persisted", { value: true });
    target.dispatchEvent(restore);
    assert.equal(state.leavingRoom, false);
    assert.equal(beforeUnloadEvent(target).defaultPrevented, !reportPersisted);
  }
});

test("a send nobody waits on raises no unhandled rejection", async (t) => {
  const source = read("web/interview.js");
  const refused = [];
  const note = (reason) => refused.push(reason);
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  t.mock.method(console, "warn", () => {});
  const room = {
    localParticipant: {
      publishData: () => Promise.reject(new Error("room gone")),
    },
  };
  const publish = new Function(
    "state",
    "pendingPublishes",
    "PUBLISH_QUEUE_MAX",
    `${functionBody(source, "sendData")}\n}\n${functionBody(source, "publish")}\n}\nreturn publish;`,
  );
  for (const [state, limit] of [
    [{ room, connected: true }, 1],
    [{ room, connected: false }, 0],
  ]) {
    void publish(state, [], limit)("topic", {});
    // A caller that does wait still learns of it.
    await assert.rejects(publish(state, [], limit)("topic", {}));
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(refused, []);
});

test("Practice this enables after saving and handles report clicks", () => {
  const button = { disabled: false };
  const report = new EventTarget();
  const done = {};
  const saveStatus = {};

  report.querySelectorAll = () => [button];
  report.querySelector = (selector) =>
    selector === "#report-save-status" ? saveStatus : done;

  const state = {
    report: {
      improvementPlan: [
        {
          phase: "Test",
          weakness: "Test boundaries",
          drill: "Build a test table",
          successCriterion: "Predict each output",
        },
      ],
    },
    reportReceiving: true,
    reportSaveComplete: true,
    downloadingReport: false,
    transcript: new Map(),
  };

  const { renderReport, renderReportSaveStatus } = loadInterview(
    ["syncPracticeFocusButtons", "renderReport", "renderReportSaveStatus"],
    {
      state,
      nodes: { report, ending: {} },
      strict: false,
      exampleBoard: null,
      board: { snapshots: [] },
      reportMarkup: () =>
        '<button data-practice-focus="0">Practice this</button>',
      reportSaveStatus: () => ({ message: "Saved", className: "good" }),
    },
    { stubMissing: true },
  );

  // The action stays disabled until saving finishes.
  renderReport();
  assert.match(report.innerHTML, /data-practice-focus="0"/);
  assert.equal(state.reportSaveComplete, false);
  assert.equal(button.disabled, true);

  state.reportReceiving = false;
  renderReportSaveStatus({ local: "saved" });
  assert.equal(button.disabled, false);
  assert.equal(done.disabled, false);

  // Exercise the actual delegated report click handler.
  const body = functionBody(read("web/interview.js"), "bindEvents");
  const listener = body.match(
    /  nodes\.report\.addEventListener\("click",[\s\S]*?\n  \}\);/,
  )?.[0];
  assert.ok(listener);

  let selected;
  new Function("nodes", "leaveRoom", "downloadReport", listener)(
    { report },
    (value) => {
      selected = value;
    },
    () => {
      throw new Error("download must not run");
    },
  );

  const click = new Event("click");
  Object.defineProperty(click, "target", {
    value: {
      closest: (selector) =>
        selector === "[data-practice-focus]" ? button : null,
    },
  });
  report.dispatchEvent(click);

  assert.equal(selected, button);
});

test("Practice this stores the selected item and stays on failure", async () => {
  const source = read("web/interview.js");
  const item = {
    phase: "Test",
    weakness: "Test boundaries",
    drill: "Build a test table",
    successCriterion: "Predict each output",
  };
  for (const storageFails of [false, true]) {
    const stored = [];
    const status = { textContent: "" };
    const windowMock = {
      location: { href: "" },
      confirm: () => true,
    };
    let disposed = false;
    const button = {
      dataset: { practiceFocus: "0" },
      parentElement: {
        querySelector: () => status,
      },
    };
    const storage = {
      setItem(key, value) {
        if (storageFails) throw new Error("storage blocked");
        stored.push([key, JSON.parse(value)]);
      },
    };
    const leaveRoom = new Function(
      "state",
      "reportRecovery",
      "beforeUnloadGuard",
      "window",
      "stopEndingClock",
      "stopAvatar",
      "stopLocalMedia",
      "localRecording",
      "storeReportPracticeFocus",
      "tabStorage",
      "problem",
      "setTimeout",
      "REQUEST_TIMEOUT_MS",
      "LOBBY_PATH",
      "pendingPublishes",
      `${leaveRoomSource(source)}\nreturn leaveRoom;`,
    )(
      {
        phase: "report",
        reportReceiving: false,
        reportPersisted: true,
        report: { improvementPlan: [item] },
        room: null,
      },
      { finish() {}, stop() {} },
      {
        dispose() {
          disposed = true;
        },
      },
      windowMock,
      () => {},
      () => {},
      () => {},
      { stop: async () => {} },
      storeReportPracticeFocus,
      storage,
      { page: "pair-match" },
      () => {},
      10_000,
      LOBBY_PATH,
      [],
    );
    await leaveRoom(button);
    // The report's own problem goes with the item, so the lobby can offer
    // that problem's sibling.
    assert.deepEqual(
      stored,
      storageFails
        ? []
        : [
            [
              "codetrial.selectedPracticeFocus",
              { ...item, problemId: "pair-match" },
            ],
          ],
    );
    assert.equal(windowMock.location.href, storageFails ? "" : "/index.html");
    assert.equal(
      status.textContent,
      storageFails ? "Could not save this practice focus." : "",
    );
    assert.equal(disposed, !storageFails);
  }
});

/// `saveHistory` from web/interview.js, compiled against the module state it
/// reads. `whiteboard` and `mode` are passed separately, as the page derives
/// them, so a test can set one without the other.
function loadSaveHistory({
  state,
  whiteboard = false,
  mode = "coding",
  code = "",
  id = "unused",
  unclear = [],
  saveReportHistory,
  persisted = reportIsPersisted,
  updateBeforeUnloadGuard = () => {},
}) {
  const body = functionBody(read("web/interview.js"), "saveHistory");
  return new Function(
    "state",
    "randomId",
    "problem",
    "whiteboard",
    "durationMin",
    "interviewLoop",
    "mode",
    "currentCode",
    "saveReportHistory",
    "reportIsPersisted",
    "updateBeforeUnloadGuard",
    "unclearLines",
    `let saveGeneration = 0;\n${body}\n}\nreturn saveHistory;`,
  )(
    state,
    () => id,
    { page: "two-sum", title: "Two Sum", difficulty: "Easy" },
    whiteboard,
    45,
    "coding_only",
    mode,
    () => code,
    saveReportHistory,
    persisted,
    updateBeforeUnloadGuard,
    () => unclear,
  );
}

test("guest reports are not persisted across sessions", async () => {
  const guardStates = [];
  let saveCalls = 0;

  const state = {
    report: null,
    reportId: null,
    interviewId: "interview-guest",
    language: "javascript",
    reportPersisted: true,
    isGuest: true,
  };

  const saveReportHistory = async (_entry, options) => {
    saveCalls += 1;
    return options?.persistAccount === false
      ? { local: "skipped", account: "guest" }
      : { local: "saved", account: "saved" };
  };

  const updateBeforeUnloadGuard = () => {
    guardStates.push(state.reportPersisted);
  };

  const saveHistory = loadSaveHistory({
    state,
    mode: "whiteboard",
    saveReportHistory,
    updateBeforeUnloadGuard,
  });

  const result = await saveHistory({ summary: "guest report" });

  assert.deepEqual(result, { local: "skipped", account: "guest" });
  assert.equal(saveCalls, 1, "guest reports must skip persistent history");
  assert.equal(state.reportPersisted, false);
  assert.deepEqual(guardStates, [false]);
});

test("report is saved locally when session state is unavailable", async () => {
  const guardStates = [];
  let saveCalls = 0;

  const state = {
    report: null,
    reportId: null,
    interviewId: "interview-unknown-session",
    language: "javascript",
    reportPersisted: true,
  };

  const saveReportHistory = async () => {
    saveCalls += 1;
    return { local: "saved", account: "saved" };
  };

  const updateBeforeUnloadGuard = () => {
    guardStates.push(state.reportPersisted);
  };

  const saveHistory = loadSaveHistory({
    state,
    mode: "whiteboard",
    id: "attempt-unknown-session",
    saveReportHistory,
    persisted: () => true,
    updateBeforeUnloadGuard,
  });

  const result = await saveHistory({ summary: "temporary report" });

  assert.deepEqual(result, { local: "saved", account: "saved" });
  assert.equal(
    saveCalls,
    1,
    "local persistence must be attempted without session state",
  );
  assert.equal(state.reportPersisted, true);
  assert.deepEqual(guardStates, [false, true]);
});

test("only the newest overlapping report save can release the warning", async () => {
  const pending = [];
  const guardStates = [];
  const state = {
    report: null,
    reportId: "attempt-1",
    interviewId: "interview-1",
    language: "javascript",
    reportPersisted: true,
  };
  const saveReportHistory = (entry) =>
    new Promise((resolve) => pending.push({ entry, resolve }));
  const updateBeforeUnloadGuard = () => guardStates.push(state.reportPersisted);
  const saveHistory = loadSaveHistory({
    state,
    mode: "whiteboard",
    saveReportHistory,
    updateBeforeUnloadGuard,
  });

  const provisional = saveHistory({ summary: "provisional" });
  const final = saveHistory({ summary: "final" });
  // saveHistory now awaits the session check before starting persistence.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 2);
  assert.equal(pending[0].entry.interviewMode, "whiteboard");
  assert.equal(pending[0].entry.interviewLoop, "coding_only");
  assert.equal(pending[0].entry.durationMin, 45);
  assert.equal(state.reportPersisted, false);

  // The older provisional save finishes successfully after the final save has
  // already started. Its success must not release the guard for the final copy.
  pending[0].resolve({ local: "saved", account: "failed" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.reportPersisted, false);

  pending[1].resolve({ local: "failed", account: "failed" });
  await Promise.all([provisional, final]);
  assert.equal(state.reportPersisted, false);
  assert.deepEqual(guardStates, [false, false]);
});

test("a saved attempt carries the final code, and a whiteboard none", async () => {
  const code = "function twoSum() {\n  return [0, 1];\n}\n";
  for (const [whiteboard, expected] of [
    [false, code],
    [true, null],
  ]) {
    const saved = [];
    const saveHistory = loadSaveHistory({
      state: { reportId: "attempt-1", language: "javascript" },
      whiteboard,
      code: whiteboard ? "" : code,
      saveReportHistory: async (entry) => {
        saved.push(entry);
        return { local: "saved", account: "skipped" };
      },
    });
    await saveHistory({ decision: "HIRE" });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].code, expected);
  }
});

test("an attempt keeps its unclear lines beside its code, and none unmarked", async () => {
  for (const unclear of [["Line 1.", "Line 2."], []]) {
    const saved = [];
    const saveHistory = loadSaveHistory({
      state: { reportId: "attempt-1", language: "javascript" },
      code: "print(1)",
      unclear,
      saveReportHistory: async (entry) => {
        saved.push(entry);
        return { local: "saved", account: "skipped" };
      },
    });
    await saveHistory({ decision: "HIRE" });
    assert.equal(saved[0].code, "print(1)");
    if (unclear.length > 0) assert.deepEqual(saved[0].unclearLines, unclear);
    else assert.equal("unclearLines" in saved[0], false);
  }
});

test("pagehide finalizes recovery before disconnecting the room", () => {
  const source = read("web/interview.js");
  const body = functionBody(source, "finalizeRecoveryOnPageHide");
  const calls = [];
  const handler = new Function(
    "state",
    "reportRecovery",
    "localRecording",
    "releaseStart",
    `${body}\n}\nreturn finalizeRecoveryOnPageHide;`,
  )(
    {
      phase: "report_recovery",
      room: {
        disconnect() {
          calls.push("disconnect");
          return Promise.resolve();
        },
      },
    },
    { finish: () => calls.push("finish") },
    { dispose: () => calls.push("dispose") },
    () => calls.push("release"),
  );

  handler();
  assert.deepEqual(calls, ["dispose", "finish", "disconnect", "release"]);
});
