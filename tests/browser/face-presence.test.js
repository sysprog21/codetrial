import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  FACE_ANOMALY_THRESHOLD_MS,
  createFacePresenceDetector,
  createFacePresenceTracker,
  FACE_ASSET_FILES,
  faceAssetUrl,
  loadFaceAssets,
  facePresenceVerdict,
} from "../../web/face-presence.js";

const vendorFile = (file) =>
  new URL(`../../web/vendor/face-detection/${file}`, import.meta.url);

/// `SHA256SUMS` is the manifest `make verify-vendor` already checks the
/// directory against, so it is the one list of vendored names. Restating them
/// here would be a fourth copy to keep in step with the directory, the manifest
/// and the server test.
const vendoredFiles = readFileSync(vendorFile("SHA256SUMS"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => line.split(/\s+/)[1]);

/// MediaPipe hands `locateFile` its own internal names, and the emscripten
/// loaders ask for their own `.wasm` that way too. A vendored file stored under
/// any other name 404s and the detector never initialises, which the browser
/// could only report as "face detection is not running". That is exactly what
/// happened: the files were renamed, and the two hand-written translation
/// tables that made the rename work were both missing the `.wasm` entries.
test("every asset MediaPipe asks for is vendored under that exact name", () => {
  assert.ok(
    vendoredFiles.length >= 7,
    "the manifest should list the vendored assets",
  );
  for (const file of vendoredFiles) {
    // MediaPipe's own name, so no translation table stands between the two.
    assert.match(
      file,
      /^face_detection/,
      `${file} is not named the way MediaPipe asks for it`,
    );
    assert.equal(faceAssetUrl(file), `/vendor/face-detection/${file}`);
    assert.ok(
      existsSync(vendorFile(file)),
      `${file} is not vendored under that name`,
    );
  }
});

/// The loaders name their own binary rather than being told, so the list above
/// is only right for as long as it matches what is compiled into them.
test("the wasm loaders request the binaries that are vendored", () => {
  for (const loader of [
    "face_detection_solution_wasm_bin.js",
    "face_detection_solution_simd_wasm_bin.js",
  ]) {
    const wanted = loader.replace(/\.js$/, ".wasm");
    assert.ok(
      readFileSync(vendorFile(loader), "utf8").includes(wanted),
      `${loader} does not name ${wanted}`,
    );
    assert.ok(existsSync(vendorFile(wanted)), `${wanted} is not vendored`);
  }
});

/// A page whose Worker runs the real `face-worker.js`, with `send` standing in
/// for MediaPipe: what it returns is the result the detector is handed.
function pageWithWorker(send, calls = []) {
  class FaceDetection {
    constructor(options) {
      calls.push(["ctor", options.locateFile("face_detection_short.binarypb")]);
    }
    setOptions(options) {
      calls.push(["options", options.model, options.minDetectionConfidence]);
    }
    async initialize() {
      calls.push(["initialize"]);
    }
    onResults(callback) {
      this.callback = callback;
    }
    async send() {
      this.callback(await send());
    }
  }
  class Worker {
    constructor(url) {
      const self = {
        postMessage: (data) => this.onmessage({ data: structuredClone(data) }),
      };
      runInNewContext(
        readFileSync(new URL(`../../web${url}`, import.meta.url), "utf8"),
        {
          self,
          FaceDetection,
          importScripts: (script) => calls.push(["import", script]),
        },
      );
      this.postMessage = (data) => self.onmessage({ data });
    }
    terminate() {}
  }
  return { document: {}, Worker, createImageBitmap: async () => ({}) };
}

async function sampleOf(detections) {
  const detector = await createFacePresenceDetector({
    scope: pageWithWorker(() => ({ detections })),
  });
  return detector.detect({});
}

test("face detector worker loads, configures, and normalizes results", async () => {
  const calls = [];
  const detector = await createFacePresenceDetector({
    scope: pageWithWorker(() => ({ detections: [{ score: [0.75] }] }), calls),
  });
  const sample = await detector.detect({});

  assert.equal(detector.available, true);
  assert.deepEqual(sample, {
    available: true,
    count: 1,
    confidence: 0.75,
    face: null,
  });
  assert.deepEqual(calls, [
    ["import", "/vendor/face-detection/face_detection.js"],
    ["ctor", "/vendor/face-detection/face_detection_short.binarypb"],
    ["options", "short", 0.5],
    ["initialize"],
  ]);
});

test("face detector unavailable skips instead of blocking", async () => {
  const detector = await createFacePresenceDetector({ scope: {} });

  assert.equal(detector.available, false);
});

test("face detector uses native FaceDetector when available", async () => {
  class FaceDetector {
    async detect() {
      return [{ boundingBox: {} }, { boundingBox: {} }];
    }
  }

  const detector = await createFacePresenceDetector({
    scope: {
      ...pageWithWorker(() => assert.fail("native path loaded MediaPipe")),
      FaceDetector,
    },
  });

  assert.equal(detector.available, true);
  assert.deepEqual(await detector.detect({}), {
    available: true,
    count: 2,
    confidence: 1,
  });
});

test("a detection that throws reports unavailable, not zero faces", async () => {
  const detector = await createFacePresenceDetector({
    scope: pageWithWorker(() => Promise.reject(new Error("wasm gone"))),
  });

  // Zero faces would put the tracker fifteen seconds away from ending a valid
  // interview over a failure that says nothing about the candidate.
  assert.equal((await detector.detect({})).available, false);
});

test("face tracker thresholds missing, severe, and multiple-face anomalies", () => {
  const tracker = createFacePresenceTracker({
    thresholdMs: FACE_ANOMALY_THRESHOLD_MS,
    severeThresholdMs: 15000,
  });

  assert.equal(tracker.update({ count: 0, confidence: 0 }, 0), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, FACE_ANOMALY_THRESHOLD_MS - 1),
    null,
  );
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, FACE_ANOMALY_THRESHOLD_MS).type,
    "FACE_MISSING",
  );
  assert.equal(tracker.update({ count: 0, confidence: 0 }, 14999), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, 15000).type,
    "FACE_MISSING_SEVERE",
  );
  assert.equal(
    tracker.update({ count: 1, confidence: 0.9 }, 16000).type,
    "FACE_DETECTED",
  );
  assert.equal(tracker.update({ count: 0, confidence: 0 }, 17000), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, 19000).type,
    "FACE_MISSING",
  );
  assert.equal(tracker.update({ count: 2, confidence: 0.8 }, 20000), null);
  assert.equal(
    tracker.update({ count: 2, confidence: 0.8 }, 22000).type,
    "MULTIPLE_FACES",
  );
  assert.equal(
    tracker.update({ count: 1, confidence: 0.7 }, 22001).type,
    "FACE_DETECTED",
  );
});

test("detector flicker does not restart the severe clock", () => {
  const tracker = createFacePresenceTracker({
    thresholdMs: 2000,
    severeThresholdMs: 15000,
  });

  assert.equal(tracker.update({ count: 0, confidence: 0 }, 0), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, 2000).type,
    "FACE_MISSING",
  );
  // An empty chair in front of a poster registers one face now and then. Timing
  // the absence off the debounce clock let each of these push the severe
  // threshold out, so an absence long enough to matter never reached it.
  for (let at = 3000; at < 15000; at += 3000) {
    assert.equal(tracker.update({ count: 2, confidence: 0.8 }, at), null);
    assert.equal(tracker.update({ count: 0, confidence: 0 }, at + 100), null);
  }

  const severe = tracker.update({ count: 0, confidence: 0 }, 17000);
  assert.equal(severe.type, "FACE_MISSING_SEVERE");
  // Measured from when they went missing, not from the last flicker, which
  // would have made this 5000 and kept the threshold permanently out of reach.
  assert.equal(severe.durationMs, 17000);
});

test("a gap in sampling is not an absence", () => {
  const tracker = createFacePresenceTracker({
    thresholdMs: 2000,
    severeThresholdMs: 15000,
  });

  assert.equal(tracker.update({ count: 0, confidence: 0 }, 0), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, 2000).type,
    "FACE_MISSING",
  );
  // The caller resets when frames stop arriving. Without it the first frame
  // after a suspended lid or a throttled tab is already past the threshold.
  tracker.reset();
  assert.equal(tracker.update({ count: 0, confidence: 0 }, 600000), null);
  assert.equal(
    tracker.update({ count: 0, confidence: 0 }, 602000).type,
    "FACE_MISSING",
  );
});

test("face normalization handles empty and multi-face results", async () => {
  const none = { available: true, count: 0, confidence: 0, face: null };
  assert.deepEqual(await sampleOf(undefined), none);
  assert.deepEqual(await sampleOf([{ score: [0.4] }, { score: [0.8] }]), {
    ...none,
    count: 2,
    confidence: 0.8,
  });
});

test("face normalization keeps the most confident face's box and keypoints", async () => {
  const detection = (score, yCenter) => ({
    score: [score],
    boundingBox: { xCenter: 0.5, yCenter, width: 0.2, height: 0.3 },
    landmarks: [
      { x: 0.45, y: yCenter - 0.05 },
      { x: 0.55, y: yCenter - 0.05 },
      { x: 0.5, y: yCenter },
      { x: 0.5, y: yCenter + 0.06 },
    ],
  });
  const result = await sampleOf([detection(0.6, 0.7), detection(0.9, 0.4)]);
  assert.equal(result.count, 2);
  assert.deepEqual(result.face.box, [0.5, 0.4, 0.2, 0.3]);
  assert.equal(result.face.landmarks.length, 4);
  assert.ok(Math.abs(result.face.landmarks[2][1] - 0.4) < 1e-9);
});

test("face geometry is whole or absent, never shifted", async () => {
  const boundingBox = { xCenter: 0.5, yCenter: 0.4, width: 0.2, height: 0.3 };
  const landmarks = [
    { x: 0.45, y: 0.35 },
    { x: 0.55, y: 0.35 },
    { x: 0.5, y: 0.4 },
    { x: 0.5, y: 0.46 },
  ];
  const faceOf = async (detection) => (await sampleOf([detection])).face;
  assert.equal((await faceOf({ boundingBox, landmarks })).landmarks.length, 4);
  // One bad point would move the nose into the mouth's place if dropped; the
  // set is refused instead and the measure falls back to the box.
  const broken = [...landmarks];
  broken[1] = { x: 0.55, y: Number.NaN };
  assert.deepEqual(
    (await faceOf({ boundingBox, landmarks: broken })).landmarks,
    [],
  );
  for (const key of ["xCenter", "yCenter", "width", "height"])
    assert.equal(
      await faceOf({
        boundingBox: { ...boundingBox, [key]: undefined },
        landmarks,
      }),
      null,
      key,
    );
});

// The preflight camera gate. It is mandatory, it has no bypass, and the two
// ways it can be wrong are opposite: pass someone who is not there, or trap
// someone who is. The second already happened once.
test("an unavailable sample does not block the preflight", () => {
  // An unavailable sample carries count 0. Reading that as "no face" left the
  // Start button disabled while the candidate sat in front of a working camera,
  // reading "stay in front of the camera", with nothing they could do about it.
  assert.deepEqual(facePresenceVerdict({ available: false, count: 0 }), {
    ready: true,
    error: null,
  });
  assert.deepEqual(facePresenceVerdict(undefined), {
    ready: true,
    error: null,
  });
});

test("exactly one face passes the preflight", () => {
  assert.deepEqual(facePresenceVerdict({ available: true, count: 1 }), {
    ready: true,
    error: null,
  });
});

test("an empty frame is not ready, and says nothing the candidate cannot act on", () => {
  // No error: "nobody is in frame yet" is the ordinary state before someone
  // sits down, not a failure to report.
  assert.deepEqual(facePresenceVerdict({ available: true, count: 0 }), {
    ready: false,
    error: null,
  });
});

test("more than one face is an error the candidate can act on", () => {
  const two = facePresenceVerdict({ available: true, count: 2 });
  assert.equal(two.ready, false);
  assert.match(two.error, /multiple faces/);
  assert.equal(
    facePresenceVerdict({ available: true, count: 9 }).error,
    two.error,
  );
});

test("the files the detector asks for are exactly the vendored ones", () => {
  const loaded = vendoredFiles.filter((file) =>
    /\.(js|wasm|tflite|binarypb)$/.test(file),
  );
  assert.deepEqual([...FACE_ASSET_FILES].sort(), loaded.sort());
});

test("the model download names a 404, tolerates an offline or failing server and reports progress", async () => {
  const body = (size) => {
    let sent = false;
    return {
      getReader: () => ({
        read: async () =>
          sent
            ? { done: true }
            : ((sent = true), { done: false, value: new Uint8Array(size) }),
      }),
    };
  };
  const fetchFn = async (url) => {
    if (url.endsWith(".tflite")) return { status: 404 };
    if (url.endsWith(".binarypb")) throw new TypeError("offline");
    if (url.endsWith("face_detection.js"))
      return { ok: false, status: 503, body: body(99) };
    return {
      ok: true,
      status: 200,
      headers: { get: () => "10" },
      body: body(10),
    };
  };
  const seen = [];
  const result = await loadFaceAssets({
    fetchFn,
    onProgress: (value) => seen.push(value),
  });
  assert.deepEqual(result.missing, [
    { file: "face_detection_short_range.tflite", status: 404 },
  ]);
  assert.deepEqual(result.unreachable, [
    "face_detection.js",
    "face_detection_short.binarypb",
  ]);
  assert.deepEqual(seen.at(-1), { loaded: 40, total: 40 });
});

test("a complete, reachable model reports nothing wrong", async () => {
  const result = await loadFaceAssets({
    fetchFn: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
    }),
  });
  assert.deepEqual(result, { missing: [], unreachable: [] });
});
