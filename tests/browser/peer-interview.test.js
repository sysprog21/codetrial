import { test } from "node:test";
import assert from "node:assert/strict";
import { createMuteToggle, createPeerAudio } from "../../web/peer-audio.js";
import { until } from "./wait.js";

class Button extends EventTarget {
  hidden = true;
}
class Room {
  static instances = [];
  handlers = new Map();
  remoteParticipants = new Map();
  localParticipant = {
    trackPublications: new Map(),
    setMicrophoneEnabled: async () => {},
  };
  constructor() {
    Room.instances.push(this);
  }
  on(event, handler) {
    this.handlers.set(event, handler);
  }
  emit(event, ...args) {
    return this.handlers.get(event)?.(...args);
  }
  async connect() {}
  async disconnect() {
    this.disconnected = true;
  }
}
const RoomEvent = {
  TrackSubscribed: "track",
  TrackUnsubscribed: "untrack",
  Disconnected: "disconnected",
  Reconnected: "reconnected",
};
const peerAudio = (AudioRoom) =>
  createPeerAudio({
    sdk: { Room: AudioRoom, RoomEvent },
    container: { append() {} },
    enableSound: new Button(),
  });
test("peer audio attaches once, detaches on unsubscribe and reconnect, stops local tracks", async () => {
  Room.instances = [];
  let attaches = 0,
    detaches = 0,
    stops = 0,
    recoveries = 0;
  const element = { play: async () => {}, remove() {} };
  const track = {
    kind: "audio",
    attach() {
      attaches++;
      return element;
    },
    detach() {
      detaches++;
      return [element];
    },
  };
  const audio = createPeerAudio({
    sdk: { Room, RoomEvent },
    container: { append() {} },
    enableSound: new Button(),
    onReconnect: async () => {
      recoveries++;
    },
  });
  const room = await audio.connect("wss://example", "token");
  room.emit("track", track);
  room.emit("track", track);
  assert.equal(attaches, 1);
  room.emit("untrack", track);
  assert.equal(detaches, 1);
  room.emit("track", track);
  room.remoteParticipants.set("partner", {
    trackPublications: new Map([["p", { track }]]),
  });
  room.emit("reconnected");
  assert.equal(detaches, 2);
  assert.equal(attaches, 3);
  assert.equal(recoveries, 1);
  room.localParticipant.trackPublications.set("local", {
    track: {
      stop() {
        stops++;
      },
    },
  });
  await audio.disconnect();
  assert.equal(stops, 1);
  assert.equal(detaches, 3);
  assert.equal(room.disconnected, true);
});

test("a room joined again opens the microphone chosen in the last one", async () => {
  Room.instances = [];
  class ChoosingRoom extends Room {
    constructor(options) {
      super();
      this.options = options;
    }
    async switchActiveDevice(_kind, id) {
      if (id === "unplugged") throw new Error("no such device");
      // What the SDK answers when the track opened some other input.
      return id !== "elsewhere";
    }
  }
  const audio = peerAudio(ChoosingRoom);
  const joinedWith = async () =>
    (await audio.connect("wss://example", "token")).options.audioCaptureDefaults
      ?.deviceId;
  assert.equal(await joinedWith(), undefined);
  await audio.device("headset");
  await assert.rejects(audio.device("unplugged"));
  await assert.rejects(audio.device("elsewhere"));
  assert.equal(await joinedWith(), "headset");
});

for (const during of [false, true]) {
  test(`a microphone chosen ${during ? "as the audio drops" : "after the audio dropped"} opens in the next room`, async () => {
    Room.instances = [];
    let finishSwitch;
    class ChoosingRoom extends Room {
      constructor(options) {
        super();
        this.requested = options.audioCaptureDefaults?.deviceId;
      }
      switchActiveDevice() {
        return new Promise((resolve) => {
          finishSwitch = resolve;
        });
      }
    }
    const audio = peerAudio(ChoosingRoom);
    const dropped = await audio.connect("wss://example", "token");
    if (!during) dropped.emit(RoomEvent.Disconnected);
    const choosing = audio.device("headset");
    if (during) {
      await until(() => finishSwitch, "the room to start switching");
      dropped.emit(RoomEvent.Disconnected);
      finishSwitch(true);
    }
    await choosing;
    assert.equal(audio.deviceId, "headset");
    const next = await audio.connect("wss://example", "new-token");
    assert.equal(next.requested, "headset");
  });
}

/// Rooms whose microphone behaves as the vendored SDK's does: a switch while
/// muted stores the constraint and answers true, and the unmute after it stops
/// the old input before opening the stored one. `opened` holds each input a
/// room captured from, and `hold` keeps a switch to that input from settling.
function capturingRooms({ broken = [], hold } = {}) {
  const opened = [];
  const held = [];
  class CapturingRoom extends Room {
    muted = true;
    constructor({ audioCaptureDefaults } = {}) {
      super();
      this.wanted = audioCaptureDefaults?.deviceId ?? "built-in";
      this.localParticipant.getTrackPublication = () =>
        this.input && {
          track: { mediaStreamTrack: this.input, isMuted: this.muted },
        };
      this.localParticipant.setMicrophoneEnabled = async (enabled) => {
        const ready =
          this.input?.readyState === "live" && this.input.id === this.wanted;
        if (enabled && !ready) this.open();
        if (this.input) this.muted = !enabled;
      };
    }
    open() {
      if (this.input) this.input.readyState = "ended";
      const id = this.wanted;
      if (broken.includes(id)) throw new Error(`${id} would not open`);
      this.input = {
        id,
        readyState: "live",
        getSettings: () => ({ deviceId: id }),
      };
      opened.push(id);
    }
    getActiveDevice() {
      return this.active;
    }
    async switchActiveDevice(_kind, id) {
      if (id === hold && this === Room.instances[0]) {
        held.push(id);
        await new Promise(() => {});
      }
      this.wanted = id;
      if (this.muted) this.active = id;
      else this.open();
      return true;
    }
  }
  Room.instances = [];
  const audio = peerAudio(CapturingRoom);
  return { audio, opened, held };
}

test("a switch that never settles does not hold the next room's microphone", async () => {
  const { audio, held } = capturingRooms({ hold: "headset" });
  await audio.connect("wss://example", "token");
  const switching = audio.device("headset");
  await until(() => held.length, "the switch in the first room");
  await audio.mute(true);
  const queued = audio.mute(false);
  const next = await audio.connect("wss://example", "new-token");
  let settled = false;
  void Promise.all([switching, queued]).then(() => (settled = true));
  await until(() => settled, "the switch and the unmute in the next room");
  assert.equal(next.muted, false);
  assert.equal(next.input.id, "headset");
});

test("an unmute the room left never answers does not hold the next room's device choice", async () => {
  const { audio, opened } = capturingRooms();
  const left = await audio.connect("wss://example", "token");
  await audio.mute(true);
  let answer;
  const { setMicrophoneEnabled } = left.localParticipant;
  left.localParticipant.setMicrophoneEnabled = (enabled) =>
    enabled
      ? new Promise((resolve) => (answer = resolve))
      : setMicrophoneEnabled(enabled);
  const unmuting = audio.mute(false);
  await until(() => answer, "the unmute in the first room");
  const next = await audio.connect("wss://example", "new-token");
  let chosen = false;
  void audio.device("headset").then(() => (chosen = true));
  await until(() => chosen, "the device choice in the next room");
  assert.equal(next.muted, true, "open before the unmute worked");
  answer();
  await unmuting;
  assert.equal(next.muted, false);
  assert.deepEqual(opened, ["built-in", "headset"]);
});

test("a switch a dropped room never answers does not hold a later choice", async () => {
  const { audio, held } = capturingRooms({ hold: "headset" });
  const dropped = await audio.connect("wss://example", "token");
  const switching = audio.device("headset");
  await until(() => held.length, "the switch in the room that drops");
  dropped.emit(RoomEvent.Disconnected);
  await switching;
  await audio.device("desk");
  const next = await audio.connect("wss://example", "new-token");
  assert.equal(next.input.id, "desk");
});

test("an input that opens before its unmute fails is silenced", async () => {
  const { audio } = capturingRooms();
  const room = await audio.connect("wss://example", "token");
  await audio.mute(true);
  await audio.device("headset");
  const { setMicrophoneEnabled } = room.localParticipant;
  let refused;
  room.localParticipant.setMicrophoneEnabled = async (enabled) => {
    await setMicrophoneEnabled(enabled);
    room.muted = true;
    refused = room.input;
    refused.enabled = true;
    throw new Error("closed");
  };
  await assert.rejects(audio.mute(false), /closed/);
  assert.equal(refused.id, "headset");
  assert.equal(refused.enabled, false);
});

test("a mute pressed while an input fails to open reports that input, not a stop", async () => {
  const { audio } = capturingRooms();
  const room = await audio.connect("wss://example", "token");
  const { switchActiveDevice } = room;
  let refuse;
  room.switchActiveDevice = async (kind, id) => {
    if (id !== "busy") return switchActiveDevice.call(room, kind, id);
    room.input.readyState = "ended";
    await new Promise((resolve) => (refuse = resolve));
    throw new Error("busy would not open");
  };
  const switching = audio.device("busy");
  await until(() => refuse, "the input to start opening");
  await audio.mute(true);
  refuse();
  await assert.rejects(switching, /busy would not open/);
  await audio.mute(false);
  assert.equal(room.input.id, "built-in");
  assert.equal(room.input.readyState, "live");
});

for (const replaced of [false, true])
  test(`an input chosen while muted that will not open gives way to the last one${replaced ? " in a room that never captured" : ""}`, async () => {
    const { audio, opened } = capturingRooms({ broken: ["busy"] });
    let room = await audio.connect("wss://example", "token");
    await audio.device("headset");
    await audio.mute(true);
    if (replaced) room = await audio.connect("wss://example", "new-token");
    await audio.device("busy");
    const before = opened.length;
    await assert.rejects(audio.mute(false), /busy would not open/);
    // The button still says muted, so nothing opens until it is pressed again.
    assert.equal(opened.length, before);
    assert.equal(room.muted, true);
    assert.equal(audio.deviceId, "headset");
    await audio.mute(false);
    assert.equal(room.input.id, "headset");
    assert.equal(room.input.readyState, "live");
    await audio.connect("wss://example", "last-token");
    assert.equal(audio.deviceId, "headset");
  });

for (const oldRoomSwitched of [true, false]) {
  test(`a pending microphone choice reaches the replacement room (old switch: ${oldRoomSwitched})`, async () => {
    Room.instances = [];
    let finishSwitch;
    class ChoosingRoom extends Room {
      constructor(options) {
        super();
        this.deviceId = options.audioCaptureDefaults?.deviceId;
      }
      async switchActiveDevice(_kind, id) {
        if (this === Room.instances[0]) {
          const switched = await new Promise((resolve) => {
            finishSwitch = resolve;
          });
          if (!switched) return false;
        }
        this.deviceId = id;
        return true;
      }
    }
    const audio = peerAudio(ChoosingRoom);
    await audio.connect("wss://example", "token");
    const switching = audio.device("headset");
    await until(() => finishSwitch, "the old room to start switching");
    const replacement = await audio.connect("wss://example", "new-token");
    finishSwitch(oldRoomSwitched);
    await switching;
    assert.equal(replacement.deviceId, "headset");
    assert.equal(audio.deviceId, "headset");
  });
}

for (const reconnect of [true, false]) {
  test(`an overlapping ${reconnect ? "join" : "disconnect"} supersedes a join waiting for the old room`, async () => {
    Room.instances = [];
    let finishDisconnect;
    class SlowDisconnectRoom extends Room {
      async disconnect() {
        if (this === Room.instances[0]) {
          await new Promise((resolve) => {
            finishDisconnect = resolve;
          });
        }
        await super.disconnect();
      }
    }
    const audio = peerAudio(SlowDisconnectRoom);
    await audio.connect("wss://example", "first");
    const superseded = audio.connect("wss://example", "superseded");
    if (reconnect) assert.ok(await audio.connect("wss://example", "latest"));
    else await audio.disconnect();
    finishDisconnect();
    assert.equal(await superseded, null);
    assert.equal(Room.instances.length, reconnect ? 2 : 1);
  });
}

test("a device choice waits for the first unmute in a replacement room", async () => {
  Room.instances = [];
  let finishCapture;
  class ChoosingRoom extends Room {
    deviceId = "built-in";
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = async (enabled) => {
        if (!enabled) return;
        const opening = this.deviceId;
        if (this === Room.instances[1])
          await new Promise((resolve) => {
            finishCapture = resolve;
          });
        this.capturing = opening;
      };
    }
    async switchActiveDevice(_kind, id) {
      this.deviceId = id;
      if (this.capturing) this.capturing = id;
      return true;
    }
  }
  const audio = peerAudio(ChoosingRoom);
  await audio.connect("wss://example", "token");
  await audio.mute(true);
  const replacement = await audio.connect("wss://example", "new-token");
  const unmuting = audio.mute(false);
  await until(() => finishCapture, "the room to begin opening the microphone");
  const switching = audio.device("headset");
  await new Promise(setImmediate);
  finishCapture();
  await Promise.all([unmuting, switching]);
  assert.equal(replacement.capturing, "headset");
  assert.equal(audio.deviceId, "headset");
});

test("a failed switch reopens the stopped input and the picker reads the actual capture", async () => {
  const track = (deviceId) => ({
    readyState: "live",
    getSettings: () => ({ deviceId }),
  });
  class ChoosingRoom extends Room {
    capture = { mediaStreamTrack: track("built-in") };
    constructor(options) {
      super();
      this.localParticipant.getTrackPublication = () => ({
        track: this.capture,
      });
      this.requested = options.audioCaptureDefaults?.deviceId;
    }
    async switchActiveDevice(_kind, id) {
      this.capture.mediaStreamTrack.readyState = "ended";
      if (id === "unplugged") throw new Error("no such input");
      if (id === "unavailable") {
        this.capture.mediaStreamTrack = track("alternate");
        return false;
      }
      this.capture.mediaStreamTrack = track(id);
      return true;
    }
  }
  const audio = peerAudio(ChoosingRoom);
  await audio.connect("wss://example", "token");
  await audio.device("headset");
  await assert.rejects(audio.device("unplugged"), /no such input/);
  assert.equal(audio.deviceId, "headset");
  await assert.rejects(audio.device("unavailable"), /could not be opened/);
  assert.equal(audio.deviceId, "alternate");
  const replacement = await audio.connect("wss://example", "new-token");
  assert.equal(replacement.requested, "headset");
  // The replacement fell back to its built-in device.
  assert.equal(audio.deviceId, "built-in");
});

test("peer audio removes the element the SDK already detached", async () => {
  Room.instances = [];
  const container = [];
  const element = () => ({
    play: async () => {},
    remove() {
      container.splice(container.indexOf(this), 1);
    },
  });
  // The SDK detaches a track before it announces the unsubscription, so by
  // then the track names no elements.
  const track = () => {
    const own = element();
    return { kind: "audio", attach: () => own, detach: () => [] };
  };
  const audio = createPeerAudio({
    sdk: { Room, RoomEvent },
    container: { append: (child) => container.push(child) },
    enableSound: new Button(),
  });
  const room = await audio.connect("wss://example", "token");
  const [first, second] = [track(), track()];
  room.emit("track", first);
  room.emit("track", second);
  room.emit("untrack", first);
  assert.equal(container.length, 1);
  room.emit("disconnected");
  assert.equal(container.length, 0);
});

import {
  base,
  browserSuite,
  it,
  openPage,
  waitForWords,
  waitForEnabled,
  serveLiveKit,
} from "./suite.js";
browserSuite();

it("peer interview renders partner code read-only and only the interviewer guide", async (t) => {
  const page = await openPage(t);
  const failures = [];
  page.on("pageerror", (failure) => failures.push(failure.message));
  const state = {
    sessionId: "s",
    status: "active",
    version: 3,
    serverNow: Math.floor(Date.now() / 1000),
    you: { slot: 0 },
    settings: {
      language: "javascript",
      saveTranscript: false,
      saveAudio: true,
    },
    members: [
      { slot: 0, identity: "a", login: "alice" },
      { slot: 1, identity: "b", login: "bob" },
    ],
    currentRound: {
      index: 0,
      status: "active",
      role: "interviewer",
      deadline: Math.floor(Date.now() / 1000) + 1500,
    },
  };
  await page.route("**/api/peer/sessions/s", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/peer/sessions/s/rounds/0/problem", (route) =>
    route.fulfill({
      json: { page: "chargeback-pair-match", title: "Chargeback Pair Match" },
    }),
  );
  await page.route("**/api/peer/sessions/s/rounds/0/guide", (route) =>
    route.fulfill({
      json: { contract: "Find the pair", hints: ["one", "two", "three"] },
    }),
  );
  await page.route("**/api/peer/sessions/s/rounds/0/snapshot", (route) =>
    route.fulfill({
      json: {
        revision: 2,
        language: "javascript",
        code: "const partner = 42;",
        tests: {
          passed: 0,
          total: 1,
          cases: [
            {
              label: "pair case",
              pass: false,
              input: "[1,2]",
              expected: "[0,1]",
              got: "[]",
              timeMs: 1,
            },
          ],
        },
      },
    }),
  );
  let captureStopped = false;
  await page.route("**/api/peer/sessions/s/audio/status", (route) =>
    route.fulfill({
      json: { status: captureStopped ? "deleted" : "recording" },
    }),
  );
  await page.route("**/api/peer/sessions/s/audio", (route) => {
    assert.equal(route.request().method(), "DELETE");
    captureStopped = true;
    return route.fulfill({ json: { status: "deleted" } });
  });
  await page.goto(`${base}/peer-interview.html?session=s`);
  await page.waitForFunction(
    () => document.getElementById("editor").value === "const partner = 42;",
  );
  assert.equal(await page.locator("#editor").getAttribute("readonly"), "");
  await page.locator("#editor").focus();
  await page.keyboard.type("x");
  assert.equal(
    await page.locator("#editor").inputValue(),
    "const partner = 42;",
  );
  assert.equal(await page.locator("#peer-run").isDisabled(), true);
  assert.match(
    await page.locator("#peer-guide").textContent(),
    /Find the pair/,
  );
  assert.match(await page.locator("#peer-results").textContent(), /pair case/);
  assert.match(
    await page.locator("#peer-results").textContent(),
    /expected \[0,1\]/,
  );
  assert.doesNotMatch(
    await page.locator("#peer-problem").textContent(),
    /Jim is listening/,
  );
  await page.locator("#peer-stop-saved-audio").waitFor({ state: "visible" });
  await page.locator("#peer-stop-saved-audio").click();
  await waitForWords(page, "#peer-audio-capture-status", "stopped and deleted");
  assert.equal(captureStopped, true);
  assert.equal(state.settings.saveAudio, true);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    JSON.stringify(
      await page.evaluate(() =>
        [...document.querySelectorAll("*")]
          .filter((node) => node.getBoundingClientRect().right > innerWidth)
          .map((node) => ({
            tag: node.tagName,
            id: node.id,
            class: node.className,
            right: node.getBoundingClientRect().right,
          })),
      ),
    ),
  );
  await page.screenshot({
    path: "/tmp/codetrial-peer-interview-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(failures, []);
});

it("prestart requires entering, connected audio, readiness and explicit observer consent", async (t) => {
  const page = await openPage(t);
  const failures = [];
  page.on("pageerror", (failure) => failures.push(failure.message));
  let starts = 0;
  const state = {
    sessionId: "pre",
    status: "pending",
    version: 7,
    serverNow: Math.floor(Date.now() / 1000),
    settings: {
      difficulty: "easy",
      language: "python",
      roundMinutes: 25,
      saveTranscript: true,
      saveAudio: false,
    },
    you: { slot: 0, observerConsented: false },
    members: [
      {
        slot: 0,
        login: "alice",
        nickname: "Lucky7",
        identity: "a",
        entered: false,
        ready: false,
      },
      {
        slot: 1,
        login: "bob",
        nickname: "Runner2",
        identity: "b",
        entered: true,
        ready: true,
      },
    ],
    currentRound: null,
  };
  await serveLiveKit(
    page,
    `window.LivekitClient={RoomEvent:{TrackSubscribed:'track',TrackUnsubscribed:'untrack',Disconnected:'disconnected',Reconnected:'reconnected',DataReceived:'data'},Room:class{constructor(){window.peerTestRoom=this}handlers=new Map();remoteParticipants=new Map();localParticipant={trackPublications:new Map(),setMicrophoneEnabled:async()=>{}};on(k,f){this.handlers.set(k,f)}async connect(){}async disconnect(){}}};`,
  );
  await page.route("**/api/peer/sessions/pre", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/peer/sessions/pre/enter", (route) => {
    state.members[0].entered = true;
    state.status = "lobby";
    return route.fulfill({ json: state });
  });
  await page.route("**/api/peer/sessions/pre/token", (route) =>
    route.fulfill({ json: { url: "wss://example", token: "token" } }),
  );
  await page.route("**/api/peer/sessions/pre/ready", (route) => {
    const payload = route.request().postDataJSON();
    assert.equal(payload.expectedVersion, state.version);
    state.members[0].ready = payload.ready;
    state.version++;
    return route.fulfill({ json: state });
  });
  await page.route("**/api/peer/sessions/pre/start", (route) => {
    starts++;
    assert.deepEqual(route.request().postDataJSON(), {
      expectedVersion: 8,
      observerConsent: true,
    });
    return route.fulfill({ json: state });
  });
  await page.goto(`${base}/peer-interview.html?session=pre`);
  await page.locator("#peer-prestart").waitFor({ state: "visible" });
  assert.equal(await page.locator("#peer-session-ready").isDisabled(), true);
  assert.equal(await page.locator("#peer-session-start").isDisabled(), true);
  assert.match(
    await page.locator("#peer-prestart-settings").textContent(),
    /Save transcript: yes. Save audio: no/,
  );
  await page.locator("#peer-session-enter").click();
  await page.waitForFunction(
    () => document.getElementById("peer-session-enter").disabled,
  );
  await page.locator("#peer-connect").click();
  await waitForEnabled(page, "#peer-session-ready");
  await page.locator("#peer-session-ready").click();
  await waitForWords(page, "#peer-prestart-members", "Lucky7: ready");
  assert.equal(await page.locator("#peer-session-start").isDisabled(), true);
  assert.equal(starts, 0);
  await page.locator("#peer-session-consent").check();
  await page.locator("#peer-session-start").click();
  await waitForWords(page, "#peer-error", "Waiting");
  assert.equal(starts, 1);
  const reset = page.waitForRequest(
    (request) =>
      request.url().endsWith("/ready") &&
      request.postDataJSON().ready === false,
  );
  await page.evaluate(() => window.peerTestRoom.handlers.get("disconnected")());
  assert.deepEqual((await reset).postDataJSON(), {
    ready: false,
    expectedVersion: 8,
  });
  assert.deepEqual(failures, []);
});

test("disconnect during microphone permission cleans late tracks and cancels connection", async () => {
  let resolveMicrophone;
  let microphoneStarted;
  const started = new Promise((resolve) => {
    microphoneStarted = resolve;
  });
  let stops = 0;
  class DeferredRoom extends Room {
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = () => {
        microphoneStarted();
        return new Promise((resolve) => {
          resolveMicrophone = () => {
            this.localParticipant.trackPublications.set("late", {
              track: {
                stop() {
                  stops++;
                },
              },
            });
            resolve();
          };
        });
      };
    }
  }
  const audio = peerAudio(DeferredRoom);
  const connecting = audio.connect("wss://example", "token");
  await started;
  await audio.disconnect();
  resolveMicrophone();
  assert.equal(await connecting, null);
  assert.equal(stops, 1);
});

test("a server-side disconnect releases the dead room so mute does nothing to it", async () => {
  const enabled = [];
  class DeadRoom extends Room {
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = async (value) => {
        enabled.push(value);
      };
    }
  }
  let dropped = 0;
  const audio = createPeerAudio({
    sdk: { Room: DeadRoom, RoomEvent },
    container: { append() {} },
    enableSound: new Button(),
    onDisconnect: () => dropped++,
  });
  const connected = await audio.connect("wss://example", "token");
  connected.emit(RoomEvent.Disconnected);
  assert.equal(dropped, 1);
  enabled.length = 0;
  await audio.mute(true);
  assert.deepEqual(enabled, []);
});

test("reconnecting peer audio preserves the requested muted microphone state", async () => {
  const enabled = [];
  class MutedRoom extends Room {
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = async (value) => {
        enabled.push(value);
      };
    }
  }
  const audio = peerAudio(MutedRoom);
  await audio.connect("wss://example", "token");
  await audio.mute(true);
  await audio.connect("wss://example", "fresh-token");
  assert.deepEqual(enabled, [true, false, false]);
  await audio.disconnect();
});
test("a refused unmute does not open the microphone on reconnect", async () => {
  const enabled = [];
  let refuse = false;
  class RefusingRoom extends Room {
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = async (value) => {
        if (refuse) throw new Error("denied");
        enabled.push(value);
      };
    }
  }
  const audio = peerAudio(RefusingRoom);
  const shown = [];
  const toggle = createMuteToggle({
    mute: (value) => audio.mute(value),
    onChange: (value) => shown.push(value),
    onError: () => {},
  });
  await audio.connect("wss://example", "token");
  await toggle();
  refuse = true;
  await toggle();
  refuse = false;
  await audio.connect("wss://example", "fresh-token");
  assert.deepEqual(shown, [true], "the button still says muted");
  assert.deepEqual(enabled, [true, false, false]);
  await audio.disconnect();
});
for (const refused of [false, true])
  test(`an unmute ${refused ? "refused" : "applied"} after a reconnect leaves the new room matching the button`, async () => {
    const live = new Map();
    let settle = null;
    let hold = false;
    class SlowRoom extends Room {
      constructor() {
        super();
        this.localParticipant.setMicrophoneEnabled = async (value) => {
          if (hold) {
            hold = false;
            await new Promise((resolve, reject) => {
              settle = refused ? () => reject(new Error("closed")) : resolve;
            });
          }
          live.set(this, value);
        };
      }
    }
    const audio = peerAudio(SlowRoom);
    let shownMuted = false;
    const toggle = createMuteToggle({
      mute: (value) => audio.mute(value),
      onChange: (value) => (shownMuted = value),
      onError: () => {},
    });
    await audio.connect("wss://example", "token");
    await toggle();
    hold = true;
    const unmuting = toggle();
    await until(() => settle, "the unmute in flight");
    const next = await audio.connect("wss://example", "fresh-token");
    settle();
    await unmuting;
    assert.equal(shownMuted, refused);
    assert.equal(live.get(next), !shownMuted);
    await audio.disconnect();
  });
/// A toggle over rooms whose microphone calls the test settles by hand:
/// `calls` holds each one, and `live` the rooms whose microphone is open.
function steppedMicrophone() {
  const calls = [];
  const live = new Set();
  class SteppedRoom extends Room {
    constructor() {
      super();
      this.localParticipant.setMicrophoneEnabled = (value) =>
        new Promise((resolve, reject) => {
          calls.push({
            room: this,
            value,
            apply() {
              if (value) live.add(this.room);
              else live.delete(this.room);
              resolve();
            },
            refuse: () => reject(new Error("closed")),
          });
        });
    }
  }
  const audio = peerAudio(SteppedRoom);
  const shown = { muted: false };
  const toggle = createMuteToggle({
    mute: (value) => audio.mute(value),
    onChange: (value) => (shown.muted = value),
    onError: () => {},
  });
  const call = async (index) => {
    await until(() => calls[index], `microphone call ${index}`);
    return calls[index];
  };
  return { audio, toggle, shown, live, calls, call };
}
test("a room joined during an unmute stays muted until the unmute works", async () => {
  const { audio, toggle, shown, live, calls, call } = steppedMicrophone();
  const first = audio.connect("wss://example", "token");
  (await call(0)).apply();
  await first;
  const muting = toggle();
  (await call(1)).apply();
  await muting;
  const unmuting = toggle();
  await call(2);
  const second = audio.connect("wss://example", "fresh-token");
  (await call(3)).apply();
  const next = await second;
  assert.equal(live.has(next), false, "open behind a button that says muted");
  calls[2].refuse();
  await unmuting;
  assert.equal(shown.muted, true);
  assert.equal(live.has(next), false);
  await audio.disconnect();
});
test("a mute pressed while a room opens its microphone waits to close it", async () => {
  const { audio, toggle, shown, live, calls, call } = steppedMicrophone();
  const joining = audio.connect("wss://example", "token");
  await call(0);
  const muting = toggle();
  // The SDK has no track to mute yet and would answer without closing one.
  await new Promise((resolve) => setImmediate(resolve));
  calls[1]?.apply();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.muted, false, "muted before there was a track to mute");
  calls[0].apply();
  const room = await joining;
  (await call(1)).apply();
  await muting;
  assert.equal(shown.muted, true);
  assert.equal(live.has(room), false);
  await audio.disconnect();
});
test("a mute refused by the room being left holds in the next one", async () => {
  const { audio, toggle, shown, live, call } = steppedMicrophone();
  const first = audio.connect("wss://example", "token");
  (await call(0)).apply();
  await first;
  const muting = toggle();
  const refused = await call(1);
  const second = audio.connect("wss://example", "fresh-token");
  (await call(2)).apply();
  const next = await second;
  refused.refuse();
  void call(3).then(
    (again) => again.apply(),
    () => {},
  );
  await muting;
  assert.equal(live.has(next), !shown.muted);
  await audio.disconnect();
});
test("rapid mute clicks alternate and leave UI state matching the microphone", async () => {
  const calls = [];
  const pending = [];
  const shown = [];
  const toggle = createMuteToggle({
    mute: (value) => {
      calls.push(value);
      return new Promise((resolve) => pending.push(resolve));
    },
    onChange: (value) => shown.push(value),
    onError: () => {},
  });
  const first = toggle();
  const second = toggle();
  for (let turn = 0; turn < 2; turn++) {
    for (let spin = 0; pending.length < 1 && spin < 1000; spin++)
      await Promise.resolve();
    assert.ok(pending.length, `mute call ${turn + 1} never started`);
    pending.shift()();
  }
  await Promise.all([first, second]);
  assert.deepEqual(calls, [true, false]);
  assert.deepEqual(shown, [true, false]);
});
test("a failed mute leaves the next click requesting the applied state", async () => {
  const calls = [];
  let fail = true;
  const toggle = createMuteToggle({
    mute: async (value) => {
      calls.push(value);
      if (fail) {
        fail = false;
        throw new Error("denied");
      }
    },
    onChange: () => {},
    onError: () => {},
  });
  await toggle();
  await toggle();
  assert.deepEqual(calls, [true, true]);
});
test("a failed mute does not corrupt the intent of clicks queued behind it", async () => {
  const calls = [];
  let failFirst = true;
  const toggle = createMuteToggle({
    mute: async (value) => {
      calls.push(value);
      if (failFirst) {
        failFirst = false;
        throw new Error("denied");
      }
    },
    onChange: () => {},
    onError: () => {},
  });
  await Promise.all([toggle(), toggle(), toggle()]);
  await toggle();
  assert.deepEqual(calls, [true, false, true, false]);
});
