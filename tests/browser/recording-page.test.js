// Run with: node --test tests/browser/recording-page.test.js
//
// The recording page itself, driven in node against a room and a replay that
// answer when the test says so. What a browser would draw is
// recording-template.test.js's subject; this is when the page says a frame is
// worth recording, and what it leaves behind when a track goes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installDocument } from "./dom.js";
import { read } from "./source.js";

const markup = read("web/recording/index.html");
const Camera = "camera";
const settle = () => new Promise(setImmediate);
const candidate = () => participant("candidate");

function participant(identity) {
  return { identity, attributes: {}, videoTrackPublications: new Map() };
}

function track(kind) {
  const attached = new Set();
  return {
    kind,
    attaches: 0,
    attach(element = { play: async () => {} }) {
      this.attaches += 1;
      element.remove = () => (element.removed = true);
      attached.add(element);
      return element;
    },
    detach(element) {
      const gone = element ? [element] : [...attached];
      for (const each of gone) attached.delete(each);
      return gone;
    },
    attached,
  };
}

let copies = 0;

/// A fresh copy of the page in a room, its first replay read still out.
async function recording(t) {
  const { node } = installDocument(markup);
  document.body = document.createElement("body");
  const handlers = {};
  const room = {
    remoteParticipants: new Map(),
    on: (event, handler) => (handlers[event] = handler),
    connect: async () => {},
  };
  window.location.search = "?url=wss://fake.invalid&token=t";
  window.LivekitClient = {
    Track: { Source: { Camera } },
    RoomEvent: new Proxy({}, { get: (_, key) => key }),
    Room: function Room() {
      return room;
    },
  };
  let answer;
  const replay = new Promise((resolve) => (answer = resolve));
  t.mock.method(globalThis, "fetch", () => replay);
  t.mock.method(globalThis, "setTimeout", () => 0);
  const said = [];
  t.mock.method(console, "log", (line) => said.push(line));
  await import(`/recording/recording.js?copy=${++copies}`);
  await settle();
  return {
    node,
    said,
    handlers,
    /// The vendored SDK's `setTrack`: the old track is detached and announced
    /// while the publication still names it.
    publish(who, publication, next) {
      const previous = publication.track;
      if (previous) {
        previous.detach();
        handlers.TrackUnsubscribed(previous, publication, who);
      }
      publication.track = next;
      if (next) handlers.TrackSubscribed(next, publication, who);
    },
    join(who) {
      room.remoteParticipants.set(who.identity, who);
      const publication = { source: Camera };
      who.videoTrackPublications.set("camera", publication);
      return publication;
    },
    async replayAnswers(events = []) {
      answer({ ok: true, json: async () => ({ events, seq: events.length }) });
      await settle();
    },
  };
}

test("a recording starts once, when both the camera and the replay are in", async (t) => {
  const h = await recording(t);
  const who = candidate();
  const publication = h.join(who);
  h.publish(who, publication, track("video"));
  assert.deepEqual(h.said, [], "a camera beside empty panels is not a frame");
  await h.replayAnswers();
  assert.deepEqual(h.said, ["START_RECORDING"]);
  assert.equal(h.node("recording-ready").dataset.ready, "true");
  h.publish(who, publication, track("video"));
  assert.deepEqual(h.said, ["START_RECORDING"]);
});

test("a camera that leaves before the replay answers starts nothing", async (t) => {
  const h = await recording(t);
  const who = candidate();
  const publication = h.join(who);
  h.publish(who, publication, track("video"));
  h.publish(who, publication, undefined);
  await h.replayAnswers();
  assert.deepEqual(h.said, []);
  const back = track("video");
  h.publish(who, publication, back);
  assert.deepEqual(h.said, ["START_RECORDING"]);
  assert.ok(back.attached.has(h.node("candidate-video")));
});

test("the departure of a replaced camera leaves its successor in place", async (t) => {
  const h = await recording(t);
  const who = candidate();
  const old = h.join(who);
  h.publish(who, old, track("video"));
  who.videoTrackPublications.delete("camera");
  const next = { source: Camera };
  who.videoTrackPublications.set("next", next);
  const successor = track("video");
  h.publish(who, next, successor);
  h.publish(who, old, undefined);
  await h.replayAnswers();
  assert.deepEqual(h.said, ["START_RECORDING"]);
  assert.equal(successor.attaches, 1, "nothing put it on screen again");
});

test("a camera already subscribed takes over when the one on screen leaves", async (t) => {
  const h = await recording(t);
  const who = candidate();
  const old = h.join(who);
  h.publish(who, old, track("video"));
  const next = { source: Camera };
  who.videoTrackPublications.set("next", next);
  const successor = track("video");
  h.publish(who, next, successor);
  assert.equal(successor.attaches, 0);
  // The only event left: nothing else asks the page to look again.
  h.publish(who, old, undefined);
  await settle();
  const video = h.node("candidate-video");
  assert.ok(successor.attached.has(video));
  assert.notEqual(video.removed, true, "the video is part of the layout");
});

test("only a camera, and only the candidate's, starts a recording", async (t) => {
  const h = await recording(t);
  await h.replayAnswers();
  const agent = Object.assign(participant("agent-1"), { kind: "AGENT" });
  const hidden = Object.assign(participant("r"), {
    permissions: { hidden: true },
  });
  for (const who of [agent, hidden, participant("EG_1")])
    h.publish(who, h.join(who), track("video"));
  const who = candidate();
  const screen = h.join(who);
  screen.source = "screen_share";
  h.publish(who, screen, track("video"));
  assert.deepEqual(h.said, []);
  const camera = { source: Camera };
  who.videoTrackPublications.set("second", camera);
  h.publish(who, camera, track("video"));
  assert.deepEqual(h.said, ["START_RECORDING"]);
});

test("a room that ends tells the recorder to stop", async (t) => {
  const h = await recording(t);
  h.handlers.Disconnected();
  assert.deepEqual(h.said, ["END_RECORDING"]);
});

test("a voice that is unsubscribed takes its audio element with it", async (t) => {
  const h = await recording(t);
  const who = candidate();
  const voice = {};
  h.publish(who, voice, track("audio"));
  const [first] = document.body.children;
  h.publish(who, voice, track("audio"));
  const [, second] = document.body.children;
  assert.equal(first.removed, true);
  assert.equal(second.removed, undefined);
});

for (const [surface, codeHidden] of [
  ["example", false],
  [undefined, true],
])
  test(`a ${surface ?? "standalone"} drawing ${codeHidden ? "replaces" : "accompanies"} the editor`, async (t) => {
    const h = await recording(t);
    h.node("board").hidden = true;
    await h.replayAnswers([
      { kind: "editor", payload: { code: "<b>1</b>" } },
      { kind: "board", payload: { surface, ops: [] } },
    ]);
    assert.equal(h.node("board").hidden, false);
    assert.equal(h.node("code").hidden, codeHidden);
    assert.equal(h.node("code").textContent, "<b>1</b>");
    const [[painted, layer]] = h.node("board").context.calls;
    assert.equal(painted, "drawImage");
    assert.equal(layer.context.calls[0][0], "save");
  });

test("a replayed board event draws its own strokes, not the whole board", async (t) => {
  const h = await recording(t);
  const op = { op: "stroke", color: "#111111", width: 3, points: [0, 0, 9, 9] };
  const events = Array.from({ length: 5 }, () => ({
    kind: "board",
    payload: { ops: [op] },
  }));
  await h.replayAnswers(events);
  const { calls } = h.node("board").context;
  const contexts = new Set([
    calls,
    ...calls.flatMap(([, layer]) =>
      layer?.context?.calls ? [layer.context.calls] : [],
    ),
  ]);
  const drawn = [...contexts].flat().filter(([name]) => name === "stroke");
  assert.equal(drawn.length, events.length);
});
