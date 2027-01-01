import { test } from "node:test";
import assert from "node:assert/strict";
import { endInterviewScope, loadInterview, read } from "./source.js";
import { createDrawingTurn } from "../../web/example-board.js";
import {
  TURN_RING_LINGER_MS,
  TURN_SPEECH_PEAK,
  TURN_WINDOW_ATTRIBUTE,
  isYieldShortcut,
  thinkingPayload,
  turnCountdown,
  turnWindowMs,
  yieldTurnPayload,
  endReason,
} from "../../web/lib.js";

/// Each modifier a chord can name: the event field it sets, and the sign an
/// Apple keyboard prints on it. The page spells its chord out in one place;
/// this is what turns that spelling back into an event, so the label is
/// checked against the handler rather than against another copy of itself.
const MODIFIERS = {
  Alt: { flag: "altKey", mac: "\u2325" },
  Ctrl: { flag: "ctrlKey", mac: "\u2303" },
  Meta: { flag: "metaKey", mac: "\u2318" },
  Shift: { flag: "shiftKey", mac: "\u21e7" },
};

/// The sentence interview.html ships in #turn-status, whitespace collapsed.
function shippedTurnStatus() {
  const html = read("web/interview.html");
  const status = html.slice(html.indexOf('id="turn-status"'));
  return status
    .slice(status.indexOf(">") + 1, status.indexOf("</p>"))
    .replace(/\s+/g, " ")
    .trim();
}

test("a server thinking acknowledgement updates the controls and records the declared gap", () => {
  const state = { candidateThinking: false, endsAt: 12345 };
  const attributes = {};
  const nodes = {
    thinking: {
      textContent: "Thinking",
      setAttribute: (key, value) => {
        attributes[key] = value;
      },
    },
    turnStatus: { textContent: "" },
  };
  const events = [];
  const record = (kind, payload) => events.push({ kind, payload });
  const { applyThinking: apply } = loadInterview(["applyThinking"], {
    state,
    nodes,
    recordReplay: record,
  });
  apply(true);
  assert.equal(nodes.thinking.textContent, "Continue");
  assert.equal(attributes["aria-pressed"], "true");
  assert.match(nodes.turnStatus.textContent, /Speak again/);
  // Both strings written here land in a live region, so neither may name a
  // chord: it would be read out again on every toggle.
  assert.doesNotMatch(nodes.turnStatus.textContent, /Enter/);
  assert.equal(state.endsAt, 12345);
  apply(true);
  assert.equal(events.length, 1);
  apply(false);
  assert.equal(nodes.thinking.textContent, "Thinking");
  assert.equal(attributes["aria-pressed"], "false");
  // Restoring the status writes back the line interview.html ships, not a
  // second copy of it that can drift.
  assert.equal(nodes.turnStatus.textContent, shippedTurnStatus());
  assert.doesNotMatch(nodes.turnStatus.textContent, /Enter/);
  assert.deepEqual(events, [
    { kind: "lifecycle", payload: { state: "thinking_started" } },
    { kind: "lifecycle", payload: { state: "thinking_ended" } },
  ]);
  assert.deepEqual(thinkingPayload(true), { type: "thinking", thinking: true });
  assert.deepEqual(yieldTurnPayload(), { type: "yield_turn" });
});

test("the agent's thinking acknowledgement reaches applyThinking byte for byte", () => {
  const applied = [];
  const { receiveControl } = loadInterview(["receiveControl"], {
    applyThinking: (thinking) => applied.push(thinking),
  });
  // `thinking_state_message` in src/livekit/session.rs asserts these bytes.
  const encode = (text) => new TextEncoder().encode(text);
  receiveControl(encode('{"thinking":true,"type":"thinking_state"}'));
  receiveControl(encode('{"thinking":false,"type":"thinking_state"}'));
  receiveControl(encode('{"thinking":"yes","type":"thinking_state"}'));
  assert.deepEqual(applied, [true, false]);
});

// The hint card sits above the ending overlay, and the agent retries a round
// notice it could not send, so one can land after End. Shown then, it would
// cover the overlay for its whole life.
test("a behavioral round that starts after End shows no hint over the overlay", () => {
  for (const phase of ["live", "ending", "report_recovery"]) {
    let hinted = false;
    const { receiveControl } = loadInterview(
      ["receiveControl"],
      {
        state: { phase },
        nodes: { editor: {}, run: {}, resultsLabel: {} },
        whiteboard: false,
        JSON,
        TextDecoder,
        showFrameworkHint: () => {
          hinted = true;
        },
      },
      { stubMissing: true },
    );
    receiveControl(
      new TextEncoder().encode(
        '{"type":"round_state","round":"behavioral","status":"started"}',
      ),
    );
    assert.equal(hinted, phase === "live", phase);
  }
});

const encode = (text) => new TextEncoder().encode(text);
const endingPayload = read("tests/fixtures/interview-ending.json");

test("the agent's interview_ending notice ends only for the live current room and agent", () => {
  const room = { id: "room-1" };
  const otherRoom = { id: "room-2" };
  const agent = { identity: "agent-1" };
  const intruder = { identity: "candidate-1" };
  const state = { room, phase: "live" };
  const ended = [];
  const scope = {
    state,
    endReason,
    isCurrentAgent: (p) => p === agent,
    endInterview: (reason, opts) => ended.push({ reason, opts }),
  };
  const { receiveControl } = loadInterview(
    ["startupPending", "receiveControl"],
    scope,
  );

  // Refusals (wrong participant, stale room, ending phase) and acceptances
  // (shared fixture payload, a non-default valid reason, and missing, empty,
  // or unknown reason fallbacks).
  const cases = [
    [endingPayload, intruder, room, "live", null],
    [endingPayload, agent, otherRoom, "live", null],
    [endingPayload, intruder, room, "ending", null],
    [endingPayload, agent, otherRoom, "ending", null],
    [endingPayload, agent, room, "ending", null],
    [endingPayload, agent, room, "live", "interview_complete"],
    [
      '{"reason":"time_up","type":"interview_ending"}',
      agent,
      room,
      "live",
      "time_up",
    ],
    ['{"type":"interview_ending"}', agent, room, "live", "interview_complete"],
    [
      '{"reason":"","type":"interview_ending"}',
      agent,
      room,
      "live",
      "interview_complete",
    ],
    [
      '{"reason":"untrusted_reason","type":"interview_ending"}',
      agent,
      room,
      "live",
      "interview_complete",
    ],
  ];

  for (const [payload, participant, targetRoom, phase, expected] of cases) {
    ended.length = 0;
    state.phase = phase;
    receiveControl(encode(payload), participant, targetRoom);
    assert.deepEqual(
      ended,
      expected ? [{ reason: expected, opts: { sendEnd: false } }] : [],
    );
  }

  // While connect() is still publishing tracks, endsAt is 0 and
  // interviewerReadiness is armed; an early notice must not cancel startup and
  // leave the room before the agent's report arrives.
  ended.length = 0;
  state.phase = "live";
  state.interviewerReadiness = {};
  state.endsAt = 0;
  receiveControl(encode(endingPayload), agent, room);
  assert.deepEqual(ended, []);

  state.endsAt = Date.now() + 60_000;
  receiveControl(encode(endingPayload), agent, room);
  assert.deepEqual(ended, [
    { reason: "interview_complete", opts: { sendEnd: false } },
  ]);
});

test("agent-initiated endInterview sets endPublished after its guard and records pending code in replay", async () => {
  const room = { id: "room-1" };
  const agent = { identity: "agent-1" };
  let flushed = 0;
  let publishedEnd = 0;
  const replay = [];
  const state = {
    room,
    phase: "live",
    reportReceiving: true,
    agentIdentity: agent.identity,
    runningTests: true,
    language: "python",
  };
  const scope = endInterviewScope({
    state,
    codePublishTimer: 1,
    currentCode: () => "def solve():\n    return 1\n",
    flushPendingCodePublish: () => {
      flushed += 1;
    },
    recordReplay: (kind, data) => replay.push({ kind, data }),
    roomInterviewer: () => agent,
    roomParticipants: () => [agent],
    publish: () => {
      publishedEnd += 1;
      return true;
    },
  });
  const { endInterview } = loadInterview(
    ["startupPending", "endInterview"],
    scope,
  );

  // Guarded early return (reportReceiving): endPublished stays false and nothing records.
  endInterview("interview_complete", { sendEnd: false });
  assert.equal(scope.endPublished, false);
  assert.equal(flushed, 0);
  assert.deepEqual(replay, []);

  // Live interview with reportReceiving cleared: sets endPublished, records the
  // pending edit in the replay without publishing code_update, and does not
  // publish a redundant end_interview packet.
  state.reportReceiving = false;
  endInterview("interview_complete", { sendEnd: false });
  assert.equal(state.phase, "ending");
  assert.equal(scope.endPublished, true);
  assert.equal(flushed, 0);
  assert.deepEqual(
    replay.map((entry) => entry.kind),
    ["editor", "lifecycle"],
  );
  assert.deepEqual(replay[0].data, {
    code: "def solve():\n    return 1\n",
    language: "python",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publishedEnd, 0);
});

test("the turn controls publish only in a live, connected interview", () => {
  const sent = [];
  const state = {
    connected: true,
    interviewerPresent: true,
    phase: "live",
    candidateThinking: false,
  };
  const scope = {
    state,
    nodes: { editor: {} },
    topics: { control: "control" },
    publish: (topic, payload) => {
      sent.push([topic, payload]);
      return Promise.resolve();
    },
    thinkingPayload,
    yieldTurnPayload,
    isYieldShortcut,
    drawingTurn: null,
  };
  const { toggleThinking, yieldTurn, onTurnKey } = loadInterview(
    ["canTakeTurnAction", "toggleThinking", "yieldTurn", "onTurnKey"],
    scope,
  );
  toggleThinking();
  state.candidateThinking = true;
  toggleThinking();
  yieldTurn();
  assert.deepEqual(sent, [
    ["control", { type: "thinking", thinking: true }],
    ["control", { type: "thinking", thinking: false }],
    ["control", { type: "yield_turn" }],
  ]);

  let prevented = 0;
  const key = (target) => ({
    altKey: true,
    key: "Enter",
    target,
    preventDefault: () => {
      prevented += 1;
    },
  });
  onTurnKey(key({ tagName: "DIV" }));
  assert.equal(prevented, 1);
  assert.equal(sent.length, 4);

  for (const blocked of [
    () => (state.connected = false),
    () => (state.interviewerPresent = false),
    () => (state.phase = "ending"),
  ]) {
    Object.assign(state, {
      connected: true,
      interviewerPresent: true,
      phase: "live",
    });
    blocked();
    toggleThinking();
    yieldTurn();
    onTurnKey(key({ tagName: "DIV" }));
  }
  assert.equal(sent.length, 4, "nothing published outside a live interview");
  assert.equal(prevented, 1, "the key is left alone when it does nothing");
});

test("Alt+Enter yields from the page and the code editor, never from another field", () => {
  const editor = { tagName: "TEXTAREA" };
  const press = (target, extra = {}) =>
    isYieldShortcut({ altKey: true, key: "Enter", target, ...extra }, editor);
  assert.equal(press({ tagName: "DIV" }), true);
  assert.equal(press(editor), true);
  assert.equal(press({ tagName: "INPUT" }), false);
  assert.equal(press({ tagName: "TEXTAREA" }), false);
  assert.equal(press({ tagName: "SELECT" }), false);
  assert.equal(press({ tagName: "DIV", isContentEditable: true }), false);
  assert.equal(press({ tagName: "DIV" }, { repeat: true }), false);
  assert.equal(press({ tagName: "DIV" }, { isComposing: true }), false);
  assert.equal(press({ tagName: "DIV" }, { defaultPrevented: true }), false);
  assert.equal(press({ tagName: "DIV" }, { shiftKey: true }), false);
  assert.equal(press({ tagName: "DIV" }, { ctrlKey: true }), false);
  assert.equal(press({ tagName: "DIV" }, { altKey: false }), false);
  assert.equal(press({ tagName: "DIV" }, { key: "a" }), false);
});

test("the ring fills through the published silence window and resets on speech", () => {
  const silenceMs = 3000;
  const speech = TURN_SPEECH_PEAK;
  const quiet = TURN_SPEECH_PEAK / 2;
  let spokeAt = null;
  const frame = (peak, at, blocked = false) => {
    const next = turnCountdown(spokeAt, { peak, at, silenceMs, blocked });
    spokeAt = next.spokeAt;
    return next.progress;
  };
  assert.equal(frame(quiet, 0), null, "nothing to count before speech");
  assert.equal(frame(speech, 100), 0);
  assert.equal(frame(quiet, 100 + 1500), 0.5);
  assert.equal(frame(speech, 2000), 0, "speaking again resets it");
  assert.equal(frame(quiet, 2000 + 3000), 1);
  assert.equal(frame(quiet, 2000 + 3000 + TURN_RING_LINGER_MS), 1);
  assert.equal(
    frame(quiet, 2000 + 3000 + TURN_RING_LINGER_MS + 1),
    null,
    "a full ring Jim never answered comes down",
  );
  assert.equal(frame(speech, 9000), 0);
  assert.equal(frame(quiet, 9100, true), null, "Jim speaking clears it");
  assert.equal(frame(quiet, 9200), null, "and it waits for new speech");
  assert.deepEqual(
    turnCountdown(null, { peak: speech, at: 0, silenceMs: null }),
    { spokeAt: null, progress: null },
    "no ring without a published window",
  );
});

test("the silence window is read from the agent's attribute and never guessed", () => {
  assert.equal(TURN_WINDOW_ATTRIBUTE, "codetrial.silence_ms");
  assert.equal(turnWindowMs({ [TURN_WINDOW_ATTRIBUTE]: "3000" }), 3000);
  assert.equal(turnWindowMs({ [TURN_WINDOW_ATTRIBUTE]: "0" }), null);
  assert.equal(turnWindowMs({ [TURN_WINDOW_ATTRIBUTE]: "soon" }), null);
  assert.equal(turnWindowMs({}), null);
  assert.equal(turnWindowMs(undefined), null);
});

test("drawing handover cannot restart the old speech ring and Jim thinking clears it", async () => {
  let at = 0;
  let frame;
  const properties = [];
  const scope = {
    state: {
      micEnabled: true,
      turnWindowMs: 3000,
      candidateThinking: false,
      agentSpeaking: false,
      agentThinking: false,
    },
    nodes: {
      turnRing: {
        hidden: true,
        style: { setProperty: (_, value) => properties.push(value) },
      },
    },
    turnSpokeAt: null,
    turnRingProgress: null,
    drawingTurn: null,
    TURN_SPEECH_PEAK,
    turnCountdown,
    canTakeTurnAction: () => true,
    performance: { now: () => at },
  };
  const { paintTurnRing, paintDrawingTurnProgress } = loadInterview(
    ["paintTurnRing", "paintDrawingTurnProgress", "paintTurnProgress"],
    scope,
  );
  paintTurnRing(TURN_SPEECH_PEAK);
  assert.equal(scope.turnSpokeAt, 0);
  scope.drawingTurn = createDrawingTurn({
    now: () => at,
    requestFrame: (next) => (frame = next),
    windowMs: () => 3000,
    blocked: () => scope.state.agentThinking || scope.state.agentSpeaking,
    paint: paintDrawingTurnProgress,
    flush: async () => {},
    yieldTurn: async () => {},
  });
  at = 1000;
  scope.drawingTurn.activity();
  assert.equal(scope.turnSpokeAt, null);
  at = 4000;
  frame();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scope.nodes.turnRing.hidden, true);
  const afterDrawing = properties.length;
  for (at = 4100; at < 10000; at += 100) paintTurnRing(0);
  assert.equal(scope.nodes.turnRing.hidden, true);
  assert.equal(
    properties.length,
    afterDrawing,
    "silence cannot resurrect the completed ring",
  );
  paintTurnRing(TURN_SPEECH_PEAK);
  assert.equal(
    scope.nodes.turnRing.hidden,
    false,
    "new candidate speech can start it",
  );
  scope.state.agentThinking = true;
  paintTurnRing(TURN_SPEECH_PEAK);
  assert.equal(
    scope.nodes.turnRing.hidden,
    true,
    "Jim preparing a reply ends the ring",
  );
  scope.state.agentThinking = false;
  paintTurnRing(0);
  assert.equal(
    scope.nodes.turnRing.hidden,
    true,
    "listening waits for new activity",
  );
});

test("the ring meters one microphone at a time and stops with its track", () => {
  const meters = [];
  const turnRing = { hidden: false, style: { setProperty() {} } };
  const scope = {
    state: { phase: "live" },
    nodes: { turnRing },
    turnSpokeAt: null,
    turnRingProgress: null,
    turnMeter: null,
    turnMeterTrack: null,
    paintTurnRing: () => {},
    startMediaMeter: () => {},
    createMicMeter: (options) => {
      const meter = {
        options,
        started: 0,
        forgotten: 0,
        start: () => (meter.started += 1),
        forget: () => (meter.forgotten += 1),
      };
      meters.push(meter);
      return meter;
    },
  };
  const { startTurnRing } = loadInterview(
    ["hideTurnRing", "stopTurnRing", "startTurnRing"],
    scope,
  );
  const track = () => {
    const listeners = {};
    return {
      readyState: "live",
      addEventListener: (name, listener) => (listeners[name] = listener),
      end: () => listeners.ended?.(),
    };
  };
  const stream = (audio) => ({ getAudioTracks: () => [audio] });

  const first = track();
  startTurnRing(stream(first));
  assert.equal(meters.length, 1);
  assert.equal(meters[0].started, 1);
  assert.equal(meters[0].options.onLevel, scope.paintTurnRing);
  startTurnRing(stream(first));
  assert.equal(meters.length, 1, "the same track keeps its meter");

  const second = track();
  startTurnRing(stream(second));
  assert.equal(meters[0].forgotten, 1, "a new track retires the old meter");
  assert.equal(meters[1].started, 1);
  first.end();
  assert.equal(meters[1].forgotten, 0, "an old track ending is ignored");
  turnRing.hidden = false;
  second.end();
  assert.equal(meters[1].forgotten, 1, "its own track ending retires it");
  assert.equal(turnRing.hidden, true);
  scope.state.phase = "ending";
  assert.equal(meters[1].options.isFinished(), true);

  startTurnRing(stream({ readyState: "ended" }));
  startTurnRing(undefined);
  assert.equal(meters.length, 2, "no meter without a live track");
});

test("the page names the yield control and its shortcut the way the handler reads them", () => {
  const html = read("web/interview.html");
  const button = html.slice(html.indexOf('id="yield-turn"'));
  const label = button.slice(
    button.indexOf(">") + 1,
    button.indexOf("</button>"),
  );
  assert.equal(label.trim(), "Your turn is done");
  const attributes = button.slice(0, button.indexOf(">"));

  // The tooltip is the one place the chord is written out in full, so it is
  // read back here and everything else is checked against what it says.
  const title = /title="([^"]+) \/ ([^"]+)"/.exec(attributes);
  assert.ok(
    title,
    `the tooltip should name a chord and its Mac spelling: ${attributes}`,
  );
  const [chord, macChord] = title.slice(1);
  const [word, key] = chord.split("+");
  const modifier = MODIFIERS[word];
  assert.ok(modifier, `the tooltip names an unknown modifier: ${chord}`);

  // Apple keyboards print that modifier as a sign, so the Mac half is the
  // same chord respelled, as an entity to keep the file ASCII.
  assert.equal(macChord, `&#${modifier.mac.codePointAt(0)};${key}`);
  assert.ok(
    attributes.includes(`aria-keyshortcuts="${chord}"`),
    `aria-keyshortcuts should name ${chord}: ${attributes}`,
  );

  // What the page prints is what the handler takes, and nothing else. A chord
  // changed in one of the two and not the other fails here, rather than
  // leaving the page naming a key that no longer does anything.
  const editor = { tagName: "TEXTAREA" };
  const press = (extra) =>
    isYieldShortcut(
      { [modifier.flag]: true, key, target: { tagName: "DIV" }, ...extra },
      editor,
    );
  assert.equal(press(), true, chord);
  for (const [other, { flag }] of Object.entries(MODIFIERS)) {
    if (other !== word) assert.equal(press({ [flag]: true }), false, other);
  }

  const ring = html.slice(html.indexOf('id="turn-ring"'));
  assert.match(
    ring.slice(0, ring.indexOf(">")),
    /aria-label="Your turn is done"/,
  );

  // #turn-status is a live region, so a chord named there is read out again on
  // every Thinking toggle, to a listener who may be on the other platform.
  // The hint carries it instead, from an element nothing rewrites.
  assert.doesNotMatch(shippedTurnStatus(), /Enter/);
  const shortcut = html.slice(html.indexOf('id="turn-shortcut"'));
  assert.doesNotMatch(
    shortcut.slice(0, shortcut.indexOf(">")),
    /role=|aria-live=/,
  );
  const hint = shortcut
    .slice(shortcut.indexOf(">") + 1, shortcut.indexOf("</p>"))
    .replace(/\s+/g, " ")
    .trim();
  // Both spellings, and only the chord is pinned: the sentence around it is
  // copy, free to be reworded without failing here.
  assert.ok(hint.includes(chord), `the hint should name ${chord}: ${hint}`);
  assert.ok(
    hint.includes(macChord),
    `the hint should name ${macChord}: ${hint}`,
  );
});

test("agent-initiated endInterview skips board uploads (including pending checkpoints) while keeping local replay capture", () => {
  const room = { id: "room-1" };
  const agent = { identity: "agent-1" };
  const recordedOps = [];
  const publishCalls = [];
  let modelEnded = false;
  const board = {
    settle: null,
    unsentSince: 1,
    pendingCheckpoints: ["high-level"],
    checkpointsTaken: 0,
    snapshots: new Map(),
    model: {
      end() {
        modelEnded = true;
      },
      isDrawing: () => false,
    },
  };
  const scope = endInterviewScope({
    state: {
      room,
      phase: "live",
      reportReceiving: false,
      endsAt: 1,
      language: "javascript",
      agentIdentity: agent.identity,
      runningTests: false,
    },
    whiteboard: true,
    board,
    recordBoardOps: (phase) => recordedOps.push(phase ?? null),
    queueBoardPublish: (...args) => publishCalls.push(args),
    boardDataUrl: () => "data:image/jpeg;base64,stub",
    roomInterviewer: () => agent,
    roomParticipants: () => [agent],
  });
  const { endInterview } = loadInterview(
    [
      "startupPending",
      "flushPendingBoardCheckpoints",
      "checkpointBoard",
      "endInterview",
    ],
    scope,
  );

  endInterview("interview_complete", { sendEnd: false });

  assert.equal(modelEnded, true);
  assert.deepEqual(board.pendingCheckpoints, []);
  assert.deepEqual(recordedOps, ["high-level", null]);
  assert.equal(
    board.snapshots.get("high-level"),
    "data:image/jpeg;base64,stub",
  );
  assert.deepEqual(publishCalls, []);
});
