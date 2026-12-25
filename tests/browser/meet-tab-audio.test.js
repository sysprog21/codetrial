// Run with: node --test tests/browser/meet-tab-audio.test.js
//
// Google Meet mode is instructions plus an output selector. Both are text the
// candidate follows, so text is what these check. The one assertion that earns
// its keep is the getUserMedia allowlist: the whole point of this mode is that
// CodeTrial never becomes a microphone for Meet, and the cheapest way to keep
// it that way is to fail the build when a new capture call site appears.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  firstPartyScripts as webScripts,
  interviewSource,
  root,
} from "./source.js";
import { outputOptions } from "../../web/meet-audio.js";

const web = join(root, "web");
const read = (name) => readFileSync(join(web, name), "utf8");
const page = read("interview.html");
const script = interviewSource();

// vendor/ is third-party and legitimately contains these strings, so the shared
// helper excludes it by path. Recursive, so a bridge added under web/avatar/ or
// web/recording/ is covered rather than skipped by accident.
const firstPartyScripts = webScripts();

const steps = [
  "Start the CodeTrial interview and finish the setup check.",
  "In Meet, click Present now.",
  "Choose <strong>A tab</strong>.",
  "Select the CodeTrial tab.",
  "Enable <strong>Share tab audio</strong> before clicking Share.",
];

// docs/meet-tab-audio-manual-check.md has the operator reset Jim's volume by
// these names before recording. A rename here strands that step.
test("audio controls keep the labels the Meet manual check names", () => {
  assert.match(page, /<summary>Audio controls<\/summary>/);
  assert.match(page, />\s*Reset volume\s*</);
  assert.match(page, />\s*Mute Jim\s*</);
});

test("meet-mode instructions", () => {
  for (const step of steps) {
    assert.ok(
      page.includes(step),
      `interview.html must carry the step: ${step}`,
    );
  }
  // The two choices Meet gets wrong by default. Without both, the interviewer
  // watches a silent tab and nobody finds out until the interview starts.
  assert.match(
    page,
    /Share <strong>A tab<\/strong>, not a window or your whole screen/,
  );
  assert.match(page, /turn on\s+<strong>Share tab audio<\/strong>/);
  // The microphone cannot serve both, so the page must say where the
  // interviewer actually hears the candidate rather than implying Meet does.
  assert.match(
    page,
    /Your microphone stays with CodeTrial and cannot also serve Meet/,
  );
  assert.match(
    page,
    /the interviewer\s+hears you by joining the interview room/,
  );
  assert.match(
    page,
    /Google\s+Meet\s+controls\s+who\s+receives\s+this\s+interview/,
  );
  assert.match(page, /outside CodeTrial's control/);
});

test("meet-mode dom ids", () => {
  const ids = new Set(
    [...page.matchAll(/id="([^"]+)"/g)].map((match) => match[1]),
  );
  // Only the ids no script queries. Everything reached by querySelector is
  // already covered generically by dom-contract.test.js, "every id a script
  // queries exists in the markup", so repeating them here proves nothing twice.
  for (const id of ["meet-mode-steps", "meet-mode-reminder"]) {
    assert.ok(ids.has(id), `interview.html must keep #${id}`);
  }
  // The five steps are an ordered list the candidate follows top to bottom.
  // Search for the close tag from the start offset, not from 0: an earlier
  // <ol> anywhere on the page would otherwise invert the slice.
  const start = page.indexOf('id="meet-mode-steps"');
  const list = page.slice(start, page.indexOf("</ol>", start));
  assert.equal(
    [...list.matchAll(/<li>/g)].length,
    5,
    "the mode documents exactly five steps",
  );
});

// A bare "no getUserMedia" is false: the media preflight is mandatory and has
// to capture. So pin which FILES may capture, across every first-party script
// and not just this one. Matching the whole file rather than line by line
// catches a call wrapped across lines; the extra alternatives catch the obvious
// dodges. One site, because the preflight asks per device through a single
// request path: a second site means a new capture, not a second device.
test("meet-mode getusermedia allowlist", () => {
  const capture =
    /getUserMedia\s*\(|\[\s*["']getUserMedia["']\s*\]|getUserMedia\s*\.\s*(?:call|apply|bind)/g;
  const sites = firstPartyScripts.flatMap((name) =>
    [...read(name).matchAll(capture)].map(() => name),
  );

  // The task page is a page of its own that never runs Meet mode; it asks
  // once, for the preview its calibration needs.
  assert.deepEqual(
    sites,
    ["devices.js", "task.js"],
    "a new getUserMedia call site appeared; Meet mode must not capture audio for Meet",
  );
});

// These execute the decisions instead of reading them. The text assertions
// below still guard the wiring, but a wiring assertion cannot tell whether the
// logic is right, and both bugs this feature shipped with were logic.
test("output choices include one default and only named device ids", () => {
  const before = [{ kind: "audiooutput", deviceId: "", label: "" }];
  const after = [
    { kind: "audiooutput", deviceId: "default", label: "System speaker" },
    { kind: "audiooutput", deviceId: "speakers", label: "Built-in" },
    { kind: "audioinput", deviceId: "mic", label: "Mic" },
    { kind: "audiooutput", deviceId: "usb", label: "" },
  ];

  // The explicit default replaces blank placeholders and the browser's default
  // alias, so neither can produce a duplicate choice.
  assert.deepEqual(outputOptions(before, null), [
    { deviceId: "", label: "System default", selected: true },
  ]);
  assert.deepEqual(outputOptions(after, "usb"), [
    { deviceId: "", label: "System default", selected: false },
    { deviceId: "speakers", label: "Built-in", selected: false },
    { deviceId: "usb", label: "Output 2", selected: true },
  ]);
  // An unnamed device still gets a usable label, and inputs never appear.
  assert.deepEqual(
    outputOptions(after, null).map((option) => option.deviceId),
    ["", "speakers", "usb"],
  );
});

// What the executable tests above cannot see: that interview.js actually wires
// those decisions to the right nodes and the right track.
test("sink routing", () => {
  // Playback routing must never target the candidate's microphone monitoring.
  const sinkCalls = [...script.matchAll(/(\w+)\s*\n?\s*\.setSinkId\(/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    sinkCalls,
    ["target", "jimAudio", "jimAudio"],
    "setSinkId targets only the test sounds and Jim's audio",
  );
  assert.match(
    script,
    /element\.id = "jim-audio"/,
    "the remote audio element needs a stable id",
  );
  // One element for the session, and it is released on unsubscribe.
  assert.match(
    script,
    /jimAudio \?\? document\.createElement\("audio"\)/,
    "reuse one audio element",
  );
  assert.match(
    script,
    /TrackUnsubscribed, dropRemoteAudio/,
    "unsubscribed audio must be detached",
  );
});

test("capture and audio mixing are confined to local recording", () => {
  const offenders = firstPartyScripts.filter((name) =>
    /createMediaStreamDestination|getDisplayMedia/.test(read(name)),
  );

  assert.deepEqual(
    offenders,
    ["local-recorder.js"],
    "only local recording may mix audio or capture the screen; Meet must not",
  );
});

// Meet cannot open a camera CodeTrial is holding, so the release has to be
// real: stopped AND out of the stream. Removing it from the stream is what
// makes every downstream reader (publisher, watchers, poller, heartbeat) do
// the right thing through its existing null guard, instead of each one needing
// to know about a mode flag.
test("meet presentation releases the camera without accusing the candidate", () => {
  assert.match(
    page,
    /id="meet-presentation"/,
    "the mode is chosen in the preflight, before the room starts",
  );
  assert.match(
    script,
    /camera\.stop\(\)/,
    "the device is released, not merely unwatched",
  );
  assert.match(
    script,
    /stream\.removeTrack\?\.\(camera\)/,
    "a stopped track left in the stream is still a track every reader sees",
  );

  // Released before connect(), so nothing downstream is ever handed a camera
  // that is about to vanish.
  const release = script.indexOf(
    "releaseCameraToPresenter(preflight.userStream)",
  );
  const joinsRoom = script.indexOf("await connect(preflight");
  assert.notEqual(release, -1, "presentation mode must release the camera");
  assert.notEqual(joinsRoom, -1, "init must still join the room");
  assert.ok(
    release < joinsRoom,
    "release before the room, or the publisher still sees the track",
  );

  // The mode must not leak back into the media pipeline as special cases.
  // These four all read the stream and get the right answer for free once the
  // track is gone; a flag check reappearing here means the fix regressed.
  for (const fn of [
    "publishPreflightTracks",
    "monitorIntegrityTracks",
    "startIntegrityTrackStateMonitor",
    "integrityHeartbeatDetail",
  ]) {
    const start = script.indexOf(`function ${fn}`);
    assert.notEqual(start, -1, `${fn} should still exist`);
    const body = script.slice(start, script.indexOf("\nfunction ", start + 1));
    assert.doesNotMatch(
      body,
      /meetPresentation/,
      `${fn} must read the stream, not a mode flag`,
    );
  }

  // `presenting` was read inside connectLiveKit while only connect had it in
  // scope. Every interview threw `ReferenceError: presenting is not defined`
  // right after joining the room, fell into the offline-practice catch, and
  // nulled state.room while the real LiveKit room stayed connected underneath:
  // Jim greeted the candidate and then nothing worked. node --check cannot see
  // this and no node test can execute this file, so the scope is pinned as
  // text. A tripwire, not a proof.
  assert.match(
    script,
    /async function connectLiveKit\(connection, preflight, presenting = false\)/,
    "connectLiveKit reads `presenting`, so it must receive it",
  );
  assert.match(
    script,
    /await Promise\.race\(\[\s*connectLiveKit\(connection, preflight, presenting\),\s*startupFailed,\s*\]\)/,
    "and the awaited connection must pass it",
  );
  // The release is evidence, not silence: a report with no face events must not
  // read like one where the camera watched and saw nothing.
  assert.match(
    script,
    /CAMERA_RELEASED_TO_PRESENTER/,
    "the release is recorded for human review",
  );
  // Keyed on the candidate's choice, not on an empty stream. A camera that
  // died between the preflight and the room leaves the stream empty too, and
  // recording that as a deliberate release puts a claim in the signed trail
  // that the candidate never made.
  const connectFn = script.slice(script.indexOf("async function connect("));
  const branch = connectFn.slice(
    connectFn.indexOf("startIntegrityHeartbeat()"),
  );
  assert.match(
    branch,
    /if \(presenting\)/,
    "the release event must key on intent",
  );
  assert.doesNotMatch(
    branch.slice(0, branch.indexOf("CAMERA_RELEASED_TO_PRESENTER")),
    /getVideoTracks/,
    "an empty stream is not consent to record a release",
  );
  assert.match(
    read("../src/agent/integrity.rs"),
    /const EVENT_TYPES: &\[&str\] = &\[[^\]]*"CAMERA_RELEASED_TO_PRESENTER",/,
    "the server must accept the event type, or the evidence is dropped",
  );
});

// Both device requests failing used to schedule a retry each, and both retries
// called back into the same function, so a denied prompt doubled the number of
// in-flight getUserMedia calls every two seconds until the tab ran out of memory.
// `devices.test.js` drives the collapsing itself, by denying both prompts and
// counting the requests that follow. What is left here is the shape a counting
// test cannot see: that no second path schedules a start behind the timer's
// back, which is how the doubling bug arrived in the first place.
test("the media preflight retries through a single shared timer", () => {
  const source = read("devices.js");
  const scheduled = [...source.matchAll(/\bschedule\(/g)];
  assert.equal(
    scheduled.length,
    1,
    "the start must be scheduled only by retry(), which collapses concurrent retries",
  );
  assert.match(
    source,
    /retryTimer \?\?= schedule\(/,
    "the shared retry timer must not be replaced by a fresh one while it is pending",
  );
  assert.match(
    read("interview.js"),
    /pool\.cancelRetry\(\)/,
    "finishing the preflight must cancel the pending retry",
  );
});
