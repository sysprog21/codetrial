// Run with: node --test tests/browser/*.test.js
//
// The gate decides whether a candidate is allowed to meet the interviewer, so
// its rules are worth pinning: a muted microphone and a browser that never
// unblocked audio must both keep the room closed. A skipped camera does not
// relax either requirement.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeStream, FakeTrack, settle } from "./fake-media.js";
import { loadInterview, read } from "./source.js";

import {
  MIC_CONFIRM_FRAMES,
  MIC_SILENT_PEAK,
  deviceErrorKind,
  mediaReadiness,
  outputUsable,
  peakLevel,
  sustainedPeak,
  videoTrackReady,
  preflightReadiness,
} from "../../web/audio-check.js";

import { createDevicePool } from "../../web/devices.js";

const silence = () => new Uint8Array(64).fill(128);
const speech = () =>
  Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 200 : 60));
const passingMedia = {
  outputConfirmed: true,
  micPeak: MIC_SILENT_PEAK,
  cameraReady: true,
};

test("peak level reads deviation from the analyser midpoint", () => {
  assert.equal(peakLevel(silence()), 0, "a flat 128 signal is silence");
  assert.equal(
    peakLevel(new Uint8Array([128, 128, 0])),
    1,
    "full negative swing",
  );
  assert.equal(
    peakLevel(new Uint8Array([128, 255])),
    127 / 128,
    "full positive swing",
  );
  assert.ok(
    peakLevel(speech()) > MIC_SILENT_PEAK,
    "ordinary speech clears the threshold",
  );
  assert.equal(peakLevel(new Uint8Array()), 0, "no samples yet is not a crash");
});

// A candidate who taps the desk once has not proven they can be heard, and the
// old all-time maximum opened the gate on any single spike.
test("one loud frame does not prove the microphone works", () => {
  const loud = 0.5;
  const quiet = 0;

  assert.equal(sustainedPeak([]), 0, "nothing to judge yet");
  assert.equal(sustainedPeak([loud, loud]), 0, "too few frames to judge");
  assert.equal(
    sustainedPeak([quiet, quiet, quiet, quiet, quiet, loud]),
    0,
    "a single spike among silence is not speech",
  );
  assert.equal(
    sustainedPeak(Array(MIC_CONFIRM_FRAMES).fill(loud)),
    loud,
    "a run of loud frames is speech",
  );
  assert.equal(
    sustainedPeak([
      ...Array(20).fill(quiet),
      ...Array(MIC_CONFIRM_FRAMES).fill(loud),
    ]),
    loud,
    "only the most recent frames matter",
  );
  assert.ok(
    sustainedPeak(Array(MIC_CONFIRM_FRAMES).fill(MIC_SILENT_PEAK)) >=
      MIC_SILENT_PEAK,
    "sustained speech at the threshold still opens the gate",
  );
});

test("a silent microphone keeps the room closed", () => {
  const state = mediaReadiness({ ...passingMedia, micPeak: 0 });

  assert.equal(state.ready, false);
  assert.equal(state.blocker, "mic-silent");
  assert.match(state.message, /microphone/i);
});

test("a denied microphone reports the reason and stays closed", () => {
  const state = mediaReadiness({
    ...passingMedia,
    micError: "Permission denied",
  });

  assert.equal(state.ready, false);
  assert.equal(state.blocker, "mic-error");
  assert.match(state.message, /Permission denied/);
});

test("hearing nothing keeps the room closed even with a working microphone", () => {
  const state = mediaReadiness({ ...passingMedia, outputConfirmed: false });

  assert.equal(state.ready, false);
  assert.equal(state.blocker, "output");
});

test("the Sound step reads the same before and after the preflight paints it", () => {
  // The candidate may confirm without playing anything, so no line may read
  // as if the test sound were required. The step text is written twice, once
  // in the markup and again by `paintPreflight` on every refresh, and the two
  // drifting apart would change the instruction under the candidate's eyes.
  const markup = /id="audio-output-state"[^>]*>([^<]*)</.exec(
    read("web/interview.html"),
  )[1];
  const nodes = new Proxy(
    { audioHeard: {} },
    {
      get: (target, key) =>
        (target[key] ??= { textContent: "", classList: { toggle() {} } }),
    },
  );
  const { paintPreflight } = loadInterview(["setText", "paintPreflight"], {
    nodes,
  });
  paintPreflight(
    mediaReadiness({ ...passingMedia, outputConfirmed: false }),
    null,
  );
  assert.equal(
    nodes.audioOutputState.textContent,
    markup.replace(/\s+/g, " ").trim(),
  );
  assert.equal(nodes.audioOutputState.textContent, "Confirm your audio");
  // With output the remaining step, the status line spells out how.
  assert.equal(
    nodes.audioStatus.textContent,
    'Play the test tone or voice to check your audio, or click "I heard it" if it already works.',
  );
});

test("all required media proven opens the room", () => {
  const state = mediaReadiness(passingMedia);

  assert.equal(state.ready, true);
  assert.equal(state.blocker, null);
});

test("output and microphone are ready when the camera is skipped", () => {
  const state = mediaReadiness({
    outputConfirmed: true,
    micPeak: MIC_SILENT_PEAK,
    cameraError: "No camera device",
    cameraSkipped: true,
  });
  assert.equal(state.ready, true);
  assert.equal(state.steps.camera, true);
});

test("a skipped camera still requires the microphone", () => {
  const state = mediaReadiness({ outputConfirmed: true, cameraSkipped: true });
  assert.equal(state.ready, false);
  assert.equal(state.blocker, "mic-silent");
});

test("the default state is closed, not open", () => {
  // A missing field must never read as "verified"; the gate is the only thing
  // standing between a broken device and a wasted interview.
  assert.equal(mediaReadiness().ready, false);
  assert.equal(mediaReadiness({}).ready, false);
});

test("each step reports itself so the panel can tick it off independently", () => {
  assert.deepEqual(mediaReadiness().steps, {
    output: false,
    mic: false,
    camera: false,
  });
  assert.deepEqual(
    mediaReadiness({ micPeak: 1 }).steps,
    { output: false, mic: true, camera: false },
    "a working mic ticks even while output is unproven",
  );
  assert.deepEqual(
    mediaReadiness({ outputConfirmed: true }).steps,
    { output: true, mic: false, camera: false },
    "hearing the tone ticks even while the mic is silent",
  );
  assert.deepEqual(mediaReadiness(passingMedia).steps, {
    output: true,
    mic: true,
    camera: true,
  });
});

test("a microphone failure un-ticks its step even after it once passed", () => {
  const state = mediaReadiness({ ...passingMedia, micError: "Device lost" });

  assert.equal(
    state.steps.mic,
    false,
    "a lost device must not keep a stale tick",
  );
  assert.equal(state.steps.output, true, "the other step is unaffected");
  assert.equal(state.ready, false);
});

test("the tick threshold is the same one that gates joining", () => {
  const justUnder = mediaReadiness({
    ...passingMedia,
    micPeak: MIC_SILENT_PEAK - 0.001,
  });
  const exactly = mediaReadiness(passingMedia);

  assert.equal(justUnder.steps.mic, false);
  assert.equal(justUnder.ready, false);
  assert.equal(exactly.steps.mic, true);
  assert.equal(
    exactly.ready,
    true,
    "a ticked step must never disagree with the join button",
  );
});

test("an unsupported browser keeps the room closed", () => {
  const state = mediaReadiness({ ...passingMedia, browserSupported: false });

  assert.equal(state.ready, false);
  assert.equal(state.blocker, "browser");
  assert.match(state.message, /browser/i);
});

test("camera tracks must be live and enabled", () => {
  assert.equal(
    videoTrackReady({ readyState: "live", enabled: true, muted: false }),
    true,
  );
  assert.equal(
    videoTrackReady({ readyState: "ended", enabled: true, muted: false }),
    false,
  );
  assert.equal(
    videoTrackReady({ readyState: "live", enabled: false, muted: false }),
    false,
  );
  assert.equal(
    videoTrackReady({ readyState: "live", enabled: true, muted: true }),
    false,
  );
  assert.equal(videoTrackReady(null), false);
});

test("loaded face detector can block camera readiness", () => {
  const missing = mediaReadiness({ ...passingMedia, faceReady: false });
  const multiple = mediaReadiness({
    ...passingMedia,
    faceError: "multiple faces detected",
  });

  assert.equal(missing.ready, false);
  assert.equal(missing.blocker, "camera");
  assert.equal(multiple.ready, false);
  assert.equal(multiple.blocker, "face-error");
});

test("output counts as usable only once the context is running", () => {
  assert.equal(outputUsable("running"), true);
  assert.equal(
    outputUsable("suspended"),
    false,
    "suspended is the autoplay block",
  );
  assert.equal(outputUsable("closed"), false);
  assert.equal(outputUsable(undefined), false);
});

// The one arm of the blocker ladder nothing reached. Its microphone twin has
// two tests; a camera the browser refused had none, so `camera-error` could
// have been deleted outright and the gate would have fallen through to
// whichever check came next and reported the wrong cause.
test("a refused camera reports the camera as the reason and stays closed", () => {
  const state = mediaReadiness({
    ...passingMedia,
    cameraReady: false,
    cameraError: "NotAllowedError",
  });
  assert.equal(state.ready, false);
  assert.equal(state.blocker, "camera-error");
  assert.match(state.message, /Camera unavailable: NotAllowedError/);
  // Un-ticked, and only it: a camera failure is not evidence about the mic.
  assert.equal(state.steps.camera, false);
  assert.equal(state.steps.mic, true);
  assert.equal(state.steps.output, true);

  // The error alone un-ticks the step. A camera that reported itself ready and
  // then failed is the case where `!cameraError` is the deciding conjunct
  // rather than a second opinion about `cameraReady`, and it is how a candidate
  // whose camera was unplugged mid-check keeps a green tick they should not.
  const late = mediaReadiness({
    ...passingMedia,
    cameraReady: true,
    cameraError: "no active video track",
  });
  assert.equal(
    late.steps.camera,
    false,
    "an error un-ticks the step on its own",
  );
  assert.equal(late.blocker, "camera-error");
});

// A camera that cannot be opened is usually held by another program, not
// refused, so the advice must not send the candidate to permission settings.
// Each spelling is fed on its own, so dropping any one of them from the
// classifier fails here.
test("a busy camera names the other app instead of asking for access", () => {
  for (const cameraError of [
    "NotReadableError",
    "TrackStartError",
    "AbortError",
    "Could not start video source",
    "Starting video failed",
    "Device in use",
    "no active video track",
  ]) {
    const busy = mediaReadiness({
      ...passingMedia,
      cameraReady: false,
      cameraError,
    });
    assert.equal(busy.blocker, "camera-error", cameraError);
    assert.match(busy.message, /another app/, cameraError);
    assert.match(busy.message, /picks it up again by itself/, cameraError);
    assert.match(busy.message, /stops watching and recording/, cameraError);
    assert.doesNotMatch(busy.message, /Grant access/, cameraError);
  }

  // A server that records hides the Meet checkbox, so nothing may name it.
  const recorded = preflightReadiness({
    pool: {
      trackOf: () => null,
      errorOf: (kind) => (kind === "video" ? "NotReadableError" : null),
    },
    browserSupported: true,
    outputConfirmed: true,
    micPeak: () => MIC_SILENT_PEAK,
    faceCheck: { ready: false, error: null },
    recordingEnabled: true,
  });
  assert.equal(recorded.blocker, "camera-error");
  assert.match(recorded.message, /picks it up again by itself/);
  assert.doesNotMatch(recorded.message, /Google Meet/);

  // A denied permission is still a permission problem.
  const denied = mediaReadiness({
    ...passingMedia,
    cameraReady: false,
    cameraError: "NotAllowedError: Permission denied",
  });
  assert.match(
    denied.message,
    /Grant access and this check picks it up by itself/,
  );
  assert.doesNotMatch(denied.message, /another app/);
});

// The microphone is the one device the interview cannot start without, so
// sending a busy one to permission settings strands the candidate. The
// exclusive-mode spelling is the one measured on Windows 11 with Chrome 155
// while another process held the device; each is fed on its own.
test("a busy microphone names the other app instead of asking for access", () => {
  for (const micError of [
    "NotReadableError: Device in use",
    "NotReadableError: Could not start audio source",
    "no active audio track",
  ]) {
    const busy = mediaReadiness({ ...passingMedia, micError });
    assert.equal(busy.blocker, "mic-error", micError);
    assert.match(busy.message, /^Microphone unavailable: /, micError);
    assert.match(busy.message, /another app/, micError);
    assert.match(busy.message, /picks it up again by itself/, micError);
    assert.doesNotMatch(busy.message, /Grant access/, micError);
    // The camera's presentation route does not exist for the microphone.
    assert.doesNotMatch(busy.message, /Google Meet/, micError);
    // An unplugged microphone fails as not found, never as busy.
    assert.doesNotMatch(busy.message, /unplugged/, micError);
  }

  const denied = mediaReadiness({
    ...passingMedia,
    micError: "NotAllowedError: Permission denied",
  });
  assert.match(
    denied.message,
    /Grant access and this check picks it up by itself/,
  );
  assert.doesNotMatch(denied.message, /another app/);
});

// There is no permission to grant for a device that is not there. The camera
// has a way past it, except where the server records and the page hides that
// button; the microphone never has one.
test("a missing device is not reported as a permission problem", () => {
  const missing = "NotFoundError: Requested device not found";
  const camera = (cameraError, recordingEnabled) =>
    mediaReadiness({
      ...passingMedia,
      cameraReady: false,
      cameraError,
      recordingEnabled,
    }).message;

  for (const recordingEnabled of [false, true]) {
    const message = camera(missing, recordingEnabled);
    assert.match(message, /Connect a camera and this check picks it up/);
    assert.doesNotMatch(message, /Grant access/);
  }
  const microphone = (micError) =>
    mediaReadiness({ ...passingMedia, micError }).message;
  const mic = microphone(missing);
  assert.match(mic, /Connect a microphone and this check picks it up/);
  assert.doesNotMatch(mic, /Grant access|without camera/);
  // The chosen input is gone, but another one may be there.
  for (const error of [
    "OverconstrainedError",
    "OverconstrainedError: Requested device not found",
  ]) {
    const gone = microphone(error);
    assert.match(gone, /Choose another microphone or System default/, error);
    assert.doesNotMatch(gone, /Grant access|Connect a microphone/, error);
  }
  // Neither another device nor a permission would fix these.
  for (const error of [
    "SecurityError: The operation is insecure.",
    "InvalidStateError: The AudioContext is closed",
  ]) {
    const unknown = microphone(error);
    assert.match(unknown, /could not start\. This check tries again/, error);
    assert.doesNotMatch(unknown, /Grant access|Choose another|Connect/, error);
    const lens = camera(error, false);
    assert.match(lens, /could not start\. This check tries again/, error);
    assert.doesNotMatch(lens, /Grant access|Connect/, error);
  }

  for (const error of [
    missing,
    "NotAllowedError: Permission denied",
    "SecurityError: The operation is insecure.",
  ]) {
    assert.match(camera(error, false), /"Continue without camera"/, error);
    assert.doesNotMatch(camera(error, true), /without camera/, error);
  }
});

// One classifier drives the camera and microphone advice and the reason a
// skipped camera is recorded under, so each spelling is pinned here. Before it
// existed the skip path knew no busy spelling and recorded a busy camera as
// declined.
test("device errors sort into what the candidate can do about them", () => {
  const cases = {
    busy: [
      "NotReadableError",
      "NotReadableError: Could not start video source",
      "NotReadableError: Could not start audio source",
      "TrackStartError",
      "AbortError: Starting video failed",
      "Device in use",
      "no active video track",
      "no active audio track",
    ],
    denied: [
      "NotAllowedError",
      "NotAllowedError: Permission denied",
      "PermissionDeniedError",
      "Permission dismissed",
      "not allowed",
    ],
    no_device: [
      "NotFoundError",
      "DevicesNotFoundError",
      "Requested device not found",
      "No camera",
    ],
    // The name decides, whatever the message says.
    gone: [
      "OverconstrainedError",
      "OverconstrainedError: Requested device not found",
      "OverconstrainedError: Permission denied",
    ],
    other: [
      "InvalidStateError: The AudioContext is closed",
      "",
      null,
      undefined,
    ],
  };
  for (const [kind, errors] of Object.entries(cases)) {
    for (const error of errors) {
      assert.equal(deviceErrorKind(error), kind, String(error));
    }
  }
});

// The ladder is ordered, and the order is the claim: a candidate with two
// things wrong is told about the microphone first, because it is the one the
// interview cannot start without.
test("a microphone failure outranks a camera failure", () => {
  const state = mediaReadiness({
    ...passingMedia,
    cameraReady: false,
    cameraError: "NotReadableError",
    micError: "NotAllowedError",
  });
  assert.equal(state.blocker, "mic-error");
  assert.equal(
    state.steps.camera,
    false,
    "the camera step still shows what it knows",
  );
});

const readinessOf = (pool, cameraSkipped) =>
  preflightReadiness({
    pool,
    browserSupported: true,
    outputConfirmed: true,
    micPeak: () => 1,
    faceCheck: { ready: true, error: null },
    cameraSkipped,
  });

// The first camera prompt is still open when the skip is undone, so `enable`
// asks for nothing new and that first request is the one that finally lands.
// The step turns true when a track arrives, not when the candidate changes
// their mind.
test("undoing a camera skip while the first prompt is open waits for its grant", async () => {
  let grantVideo;
  const videoGranted = new Promise((resolve) => {
    grantVideo = resolve;
  });
  const pool = createDevicePool({
    mediaDevices: {
      getUserMedia: (constraints) =>
        constraints.video
          ? videoGranted
          : Promise.resolve(new FakeStream([new FakeTrack("audio")])),
    },
    isFinished: () => false,
    onChange: () => {},
  });
  pool.configure("audio", { accept: (t) => Boolean(t) });
  pool.configure("video", { accept: (t) => Boolean(t) });

  pool.start();
  await settle();
  pool.disable("video");
  assert.equal(
    readinessOf(pool, true).steps.camera,
    true,
    "a skipped camera passes",
  );

  pool.enable("video");
  const waiting = readinessOf(pool, false);
  assert.equal(waiting.steps.camera, false, "no track yet, so not done");
  assert.equal(waiting.ready, false);

  grantVideo(new FakeStream([new FakeTrack("video")]));
  await settle();
  assert.equal(
    readinessOf(pool, false).steps.camera,
    true,
    "a live track completes it",
  );
});

// A skip usually follows a failed attempt, and that attempt's error outlives
// it. The banner is what the candidate reads, so it is checked here: undoing
// the skip must not leave "Camera unavailable" beside the new prompt.
test("undoing a camera skip after a failed attempt shows no stale camera error", async () => {
  let videoRequests = 0;
  let grantVideo;
  const pool = createDevicePool({
    mediaDevices: {
      getUserMedia: (constraints) => {
        if (!constraints.video)
          return Promise.resolve(new FakeStream([new FakeTrack("audio")]));
        videoRequests += 1;
        if (videoRequests === 1)
          return Promise.reject(
            Object.assign(new Error("Permission denied"), {
              name: "NotAllowedError",
            }),
          );
        return new Promise((resolve) => {
          grantVideo = resolve;
        });
      },
    },
    isFinished: () => false,
    onChange: () => {},
    schedule: () => 1,
    unschedule: () => {},
  });
  pool.configure("audio", { accept: (t) => Boolean(t) });
  pool.configure("video", { accept: (t) => Boolean(t) });

  pool.start();
  await settle();
  assert.equal(
    readinessOf(pool, false).blocker,
    "camera-error",
    "the failed attempt blocks the room",
  );

  pool.disable("video");
  assert.equal(readinessOf(pool, true).steps.camera, true);

  pool.enable("video");
  const waiting = readinessOf(pool, false);
  assert.notEqual(waiting.blocker, "camera-error");
  assert.equal(waiting.steps.camera, false);
  assert.equal(waiting.ready, false);

  grantVideo(new FakeStream([new FakeTrack("video")]));
  await settle();
  assert.equal(readinessOf(pool, false).steps.camera, true);
});
