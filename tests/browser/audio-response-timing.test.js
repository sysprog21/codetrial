import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioResponseTiming } from "../../web/audio-response-timing.js";
import { FakeTrack } from "./fake-media.js";
import { loadInterview } from "./source.js";

const FRAME = 20;

const remoteTrack = () => ({ mediaStreamTrack: new FakeTrack("audio") });

/// The diagnostic over a clock, an analyser and a room the test moves by hand.
function fixture() {
  const log = [];
  const contexts = [];
  const gestures = new EventTarget();
  const f = {
    sourceError: null,
    live: true,
    connected: true,
    peak: 0,
    contextState: "running",
    now: 1000,
    frames: [],
    sources: [],
    log,
    contexts,
    gestures,
  };
  class Context {
    constructor() {
      this.state = f.contextState;
      this.closed = 0;
      contexts.push(this);
    }
    createAnalyser() {
      return {
        getByteTimeDomainData: (samples) =>
          samples.fill(128 + Math.round(f.peak * 128)),
      };
    }
    createMediaStreamSource(stream) {
      if (f.sourceError) throw f.sourceError;
      const source = { stream, connects: 0, disconnects: 0 };
      source.connect = () => (source.connects += 1);
      source.disconnect = () => (source.disconnects += 1);
      f.sources.push(source);
      return source;
    }
    async resume() {
      this.state = "running";
    }
    async close() {
      this.closed += 1;
    }
  }
  f.timing = createAudioResponseTiming({
    live: () => f.live,
    connected: () => f.connected,
    report: (gapMs, frameMs) => log.push([gapMs, frameMs]),
    diagnose: (reason) => log.push(reason),
    now: () => f.now,
    createContext: () => new Context(),
    createStream: (track) => track,
    schedule: (tick) => f.frames.push(tick),
    gestureTarget: gestures,
  });
  /// Runs animation frames for `ms`, the last one landing on the new time.
  f.run = (ms, peak = f.peak, frame = FRAME) => {
    f.peak = peak;
    for (const end = f.now + ms; f.now < end;) {
      f.now += frame;
      for (const tick of f.frames.splice(0)) tick();
    }
  };
  /// A track with its quiet baseline proven and Jim listening.
  f.ready = () => {
    f.track = remoteTrack();
    f.timing.attach(f.track);
    f.timing.speakingChanged(false);
    f.run(600, 0);
    return f;
  };
  return f;
}

test("a state that leads its audio reports the gap and the frame interval", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.run(80, 0);
  // Every participant event repeats the state he is already in.
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  f.run(400);
  assert.deepEqual(f.log, [[100, FRAME]]);
});

test("audio that leads its state reports a negative gap", () => {
  const f = fixture().ready();
  f.run(FRAME, 0.4);
  f.run(60);
  f.timing.speakingChanged(true);
  f.run(400);
  assert.deepEqual(f.log, [[-60, FRAME]]);
});

test("a pause inside the speech does not move its onset", () => {
  const f = fixture().ready();
  f.run(FRAME, 0.4);
  f.run(100, 0);
  f.run(40, 0.4);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log, [[-140, FRAME]]);
});

test("audio long under way when the state arrives is not a reply's start", () => {
  const f = fixture().ready();
  f.run(600, 0.4);
  f.timing.speakingChanged(true);
  f.run(600, 0.4);
  assert.deepEqual(f.log, ["audio already playing"]);
});

test("one onset answers one speaking turn", () => {
  const f = fixture().ready();
  f.run(FRAME, 0.4);
  f.timing.speakingChanged(true);
  f.timing.speakingChanged(false);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log, [[0, FRAME], "audio already playing"]);
});

test("audio resuming inside a turn is not the next turn's start", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  f.run(700, 0);
  f.run(200, 0.4);
  f.timing.speakingChanged(false);
  f.run(100, 0);
  f.timing.speakingChanged(true);
  f.run(200, 0.4);
  assert.deepEqual(f.log, [[FRAME, FRAME], "audio already playing"]);
});

test("a speaking turn with no audio is never a number", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.timing.speakingChanged(true);
  f.run(3000, 0.01);
  f.timing.speakingChanged(false);
  f.run(100, 0.4);
  assert.deepEqual(f.log, ["speaking ended before any audio"]);
});

test("audio arriving after its turn ended is not the next turn's start", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.run(60, 0);
  f.timing.speakingChanged(false);
  f.run(60, 0);
  f.run(100, 0.4);
  f.run(100, 0);
  f.timing.speakingChanged(true);
  f.run(200, 0.4);
  assert.deepEqual(f.log, [
    "speaking ended before any audio",
    "earlier turn's audio still due",
  ]);
});

test("late audio of a turn that could not be timed is not the next turn's start", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  f.timing.speakingChanged(false);
  // The track changes, and most of the silence passes before the turn begins.
  f.timing.attach(remoteTrack());
  f.run(460, 0);
  f.timing.speakingChanged(true);
  f.run(80, 0);
  f.timing.speakingChanged(false);
  f.run(60, 0.4);
  f.run(60, 0);
  f.timing.speakingChanged(true);
  f.run(200, 0.4);
  assert.deepEqual(f.log, [
    [FRAME, FRAME],
    "audio track changed",
    "earlier turn's audio still due",
  ]);
});

test("an onset before an untimed first state is not the next turn's start", () => {
  const f = fixture();
  f.timing.attach(remoteTrack());
  f.run(600, 0);
  f.run(FRAME, 0.4);
  f.timing.speakingChanged(true);
  f.run(60);
  f.timing.speakingChanged(false);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log, [
    "speaking began before the room was up",
    "earlier turn's audio still due",
  ]);
});

test("a later turn is measured after its own silence", () => {
  const f = fixture().ready();
  for (const wait of [40, 120]) {
    f.timing.speakingChanged(true);
    f.run(wait - FRAME, 0);
    f.run(600, 0.4);
    f.timing.speakingChanged(false);
    f.run(600, 0);
  }
  assert.deepEqual(f.log, [
    [40, FRAME],
    [120, FRAME],
  ]);
});

test("audio heard before any silence cannot be timed", () => {
  const f = fixture();
  f.timing.attach(remoteTrack());
  f.timing.speakingChanged(false);
  f.run(200, 0.4);
  f.timing.speakingChanged(true);
  f.run(200);
  assert.deepEqual(f.log, ["audio track changed"]);
});

test("a starved or hidden page drops the turn, whichever side sees it first", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.run(200, 0.4, 200);
  assert.deepEqual(f.log.splice(0), ["sampling paused"]);

  // Silence from before the gap does not count towards the new baseline.
  f.timing.speakingChanged(false);
  f.run(300, 0);
  f.run(200, 0, 200);
  f.run(300, 0);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log.splice(0), ["sampling paused"]);

  f.timing.speakingChanged(false);
  f.run(600, 0);
  f.timing.speakingChanged(true);
  // No frame runs while the tab is hidden, so the state event finds out.
  f.now += 5000;
  f.timing.speakingChanged(false);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log, ["sampling paused", "sampling paused"]);
});

for (const [what, reason, change] of [
  [
    "a suspended context",
    "audio context suspended",
    (f) => (f.contexts[0].state = "suspended"),
  ],
  [
    "an ended track",
    "audio track ended",
    (f) => (f.track.mediaStreamTrack.readyState = "ended"),
  ],
  [
    "a muted track",
    "audio track muted",
    (f) => (f.track.mediaStreamTrack.muted = true),
  ],
  [
    "a disabled track",
    "audio track muted",
    (f) => (f.track.mediaStreamTrack.enabled = false),
  ],
  ["no track", "audio track removed", (f) => f.timing.detach(f.track)],
  ["a new track", "audio track changed", (f) => f.timing.attach(remoteTrack())],
]) {
  test(`${what} drops the pending turn with its reason`, () => {
    const f = fixture().ready();
    f.timing.speakingChanged(true);
    change(f);
    f.run(100, 0.4);
    assert.deepEqual(f.log, [reason]);
  });
}

test("a state first seen after an outage is not timed from the reconnect", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.connected = false;
  f.run(600, 0);
  f.timing.speakingChanged(true);
  f.run(FRAME, 0);
  f.connected = true;
  f.run(600, 0);
  f.timing.speakingChanged(true);
  f.run(100, 0.4);
  assert.deepEqual(f.log.splice(0), [
    "room not connected",
    "speaking began before the room was up",
  ]);

  // The same track, kept across the outage, measures the next turn.
  f.timing.speakingChanged(false);
  f.run(600, 0);
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  assert.deepEqual(f.log, [[FRAME, FRAME]]);
});

test("replacing a track keeps the context, and a late unsubscribe keeps the new track", () => {
  const f = fixture().ready();
  const old = f.track;
  const next = remoteTrack();
  f.timing.attach(next);
  f.timing.attach(next);
  f.timing.detach(old);
  assert.equal(f.contexts.length, 1);
  assert.equal(f.contexts[0].closed, 0);
  assert.deepEqual(
    f.sources.map(({ stream, connects, disconnects }) => [
      stream,
      connects,
      disconnects,
    ]),
    [
      [old.mediaStreamTrack, 1, 1],
      [next.mediaStreamTrack, 1, 0],
    ],
  );
  f.run(600, 0);
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  assert.deepEqual(f.log, [[FRAME, FRAME]]);
});

test("removing the track releases its source and leaves nothing to time", () => {
  const f = fixture().ready();
  f.timing.detach(f.track);
  f.run(600, 0);
  f.timing.speakingChanged(true);
  assert.equal(f.sources[0].disconnects, 1);
  assert.deepEqual(f.log, ["no audio track"]);
});

test("a gesture resumes a suspended context until the interview is over", async () => {
  const f = fixture();
  f.contextState = "suspended";
  f.timing.attach(remoteTrack());
  const [context] = f.contexts;
  assert.equal(context.state, "running", "attach asks first");
  for (const gesture of ["pointerdown", "keydown"]) {
    context.state = "suspended";
    f.gestures.dispatchEvent(new Event(gesture));
    assert.equal(context.state, "running", gesture);
  }
  f.live = false;
  f.run(FRAME);
  context.state = "suspended";
  f.gestures.dispatchEvent(new Event("pointerdown"));
  assert.equal(context.state, "suspended");
});

test("the frame after the interview ends releases the audio graph", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.live = false;
  f.run(FRAME, 0.4);
  assert.deepEqual(f.log, ["interview over"]);
  assert.equal(f.sources[0].disconnects, 1);
  assert.equal(f.contexts[0].closed, 1);
  assert.equal(f.frames.length, 0);

  // Late room events start nothing.
  f.timing.attach(remoteTrack());
  f.timing.speakingChanged(false);
  f.timing.speakingChanged(true);
  assert.equal(f.contexts.length, 1);
  assert.equal(f.frames.length, 0);
  assert.deepEqual(f.log, ["interview over"]);

  // A start that failed can be tried again on the same page.
  f.live = true;
  f.log.length = 0;
  f.ready();
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  assert.equal(f.contexts.length, 2);
  assert.deepEqual(f.log, [[FRAME, FRAME]]);
});

test("a turn cut off by the end of one interview does not cost the next its first", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  f.live = false;
  f.run(FRAME, 0);
  f.live = true;
  f.log.length = 0;
  f.timing.attach(remoteTrack());
  f.run(600, 0);
  f.timing.speakingChanged(false);
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  assert.deepEqual(f.log, [[FRAME, FRAME]]);
});

test("a monitor that cannot be built says so, and the track can be retried", () => {
  const f = fixture().ready();
  f.timing.speakingChanged(true);
  const next = remoteTrack();
  f.sourceError = new Error("no source");
  f.timing.attach(next);
  assert.deepEqual(f.log.splice(0), [
    "no audio track",
    "monitor unavailable (no source)",
  ]);

  // The old track's graph is gone, so its silence is not the interviewer's.
  f.timing.speakingChanged(false);
  f.run(600, 0);
  f.timing.speakingChanged(true);
  assert.deepEqual(f.log.splice(0), ["no audio track"]);

  f.sourceError = null;
  f.timing.attach(next);
  f.timing.speakingChanged(false);
  f.run(600, 0);
  f.timing.speakingChanged(true);
  f.run(FRAME, 0.4);
  assert.deepEqual(f.log, [[FRAME, FRAME]]);
});

test("the page opens the diagnostic only on request, and only while live", () => {
  const lines = [];
  const open = (search, state) => {
    let options = null;
    const { openAudioTiming } = loadInterview(
      ["openAudioTiming", "microphoneLive"],
      {
        params: new URLSearchParams(search),
        state,
        console: { warn: (line) => lines.push(line) },
        createAudioResponseTiming: (given) => (options = given),
        Boolean,
        Math,
      },
    );
    assert.equal(openAudioTiming(), options);
    return options;
  };
  assert.equal(open("", {}), null);
  assert.equal(open("?audioTiming=0", {}), null);

  const state = { room: null, phase: "live", connected: false };
  const options = open("?audioTiming=1", state);
  assert.equal(options.live(), false, "before a room");
  state.room = { state: "connected" };
  assert.equal(options.live(), true);
  for (const phase of ["ending", "report", "report_recovery"])
    assert.equal(((state.phase = phase), options.live()), false, phase);
  assert.equal(options.connected(), false);
  state.connected = true;
  assert.equal(options.connected(), true);
  // The SDK resumes signaling without the event that clears `connected`.
  state.room.state = "signalReconnecting";
  assert.equal(options.connected(), false);

  options.report(-61.4, 16.7);
  options.diagnose("no audio track");
  assert.deepEqual(lines, [
    "codetrial audio_timing gap_ms=-61 frame_ms=17",
    'codetrial audio_timing unmeasured="no audio track"',
  ]);
});

test("the page hands the diagnostic Jim's track and his published state", () => {
  const calls = [];
  const audioTiming = Object.fromEntries(
    ["attach", "detach", "speakingChanged"].map((name) => [
      name,
      (value) => calls.push([name, value]),
    ]),
  );
  let agent = { attributes: { "lk.agent.state": "speaking" } };
  let current = true;
  const page = loadInterview(
    ["playRemoteAudio", "dropRemoteAudio", "updateAgentState"],
    {
      audioTiming,
      state: { phase: "live" },
      // Removed when Jim's track goes, as a page element is.
      jimAudio: { remove() {} },
      jimTrack: null,
      isCurrentAgent: () => current,
      roomInterviewer: () => agent,
    },
    { stubMissing: true },
  );
  const track = { kind: "audio", attach() {}, detach: () => [] };
  page.playRemoteAudio(track, {});
  page.updateAgentState();
  agent = { attributes: {} };
  page.updateAgentState();
  agent = null;
  page.updateAgentState();
  page.dropRemoteAudio(track);
  page.dropRemoteAudio({ kind: "video" });
  current = false;
  page.playRemoteAudio({ ...track }, {});
  assert.deepEqual(calls, [
    ["attach", track],
    ["speakingChanged", true],
    ["speakingChanged", false],
    ["speakingChanged", false],
    ["detach", track],
  ]);
});
