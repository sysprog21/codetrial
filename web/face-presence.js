export const FACE_ANOMALY_THRESHOLD_MS = 2000;
const FACE_SEVERE_THRESHOLD_MS = 15000;
const FACE_VENDOR_BASE = "/vendor/face-detection/";
const FACE_WORKER_URL = "/face-worker.js";
// A gap longer than this between two face samples means nothing was watched in
// between: a suspended laptop, a throttled background tab, a detector that
// stalled. The tracker is reset rather than charged for the interval.
export const FACE_SAMPLE_GAP_MS = 5000;

// What a detector reports when it could not look, as distinct from looking and
// finding nobody. The tracker never sees one of these.
export const FACE_SAMPLE_UNAVAILABLE = {
  available: false,
  count: 0,
  confidence: 0,
};

// The vendored files keep the names MediaPipe asks for, so this is a join and
// not a translation table. It used to be a table, duplicated here and in
// `face-worker.js`, and both copies were missing the two `.wasm` entries: the
// emscripten loader asks `locateFile` for its own binary, got the untranslated
// name back, and every request 404ed. Renaming one file is now the only way to
// break this, instead of renaming one file and forgetting one of two maps.
export function faceAssetUrl(file) {
  return `${FACE_VENDOR_BASE}${file}`;
}

// Every file the detector asks the server for, by MediaPipe's own names. The
// four binaries are fetched at build time and not committed, so a checkout
// that never ran `scripts/fetch-vendor.sh` serves a 404 for each of them, which
// the detector can only report as not answering.
export const FACE_ASSET_FILES = [
  "face_detection.js",
  "face_detection_short.binarypb",
  "face_detection_short_range.tflite",
  "face_detection_solution_simd_wasm_bin.js",
  "face_detection_solution_simd_wasm_bin.wasm",
  "face_detection_solution_wasm_bin.js",
  "face_detection_solution_wasm_bin.wasm",
];

/// Fetches every detector file, so the model is downloaded and cached before
/// the first detection needs it, and reports what is wrong with the ones that
/// cannot be had. `missing` holds the files the server answered 404 for, and
/// `unreachable` those a request failed for: an offline learner is
/// not told the server lacks a model. `onProgress` gets the bytes read so far
/// and the total the responses announced, which grows as headers arrive.
export async function loadFaceAssets({
  fetchFn = globalThis.fetch,
  onProgress = () => {},
} = {}) {
  const missing = [];
  const unreachable = [];
  let loaded = 0;
  let total = 0;
  await Promise.all(
    FACE_ASSET_FILES.map(async (file) => {
      try {
        const response = await fetchFn(faceAssetUrl(file));
        if (response.status === 404) {
          missing.push({ file, status: 404 });
          return;
        }
        if (!response.ok) {
          unreachable.push(file);
          return;
        }
        total += Number(response.headers?.get?.("content-length")) || 0;
        onProgress({ loaded, total });
        const reader = response.body?.getReader?.();
        if (!reader) {
          loaded += (await response.arrayBuffer?.())?.byteLength ?? 0;
        } else {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            loaded += value.byteLength;
            onProgress({ loaded, total });
          }
        }
      } catch {
        unreachable.push(file);
      }
    }),
  );
  onProgress({ loaded, total });
  return {
    missing: missing.sort((a, b) => a.file.localeCompare(b.file)),
    unreachable: unreachable.sort(),
  };
}

/// Whether the preflight camera step may pass, given one detector sample.
///
/// Two rules, and neither is obvious enough to leave inline in the preflight.
///
/// A gap in sampling is not an observation: an unavailable sample carries
/// count 0, and reading that as "no face" once left the Start button disabled
/// while the candidate sat in front of a working camera, reading "stay in
/// frame" with no way past. `createFacePresenceTracker` already says this about
/// the interview; the preflight has the same rule for the same reason.
///
/// And exactly one face passes, while zero is "not yet" and two or more is an
/// error the candidate can act on. The preflight used to gate the error on a
/// `faceDetectorLoaded` flag that was set immediately before the sampling loop
/// started and never cleared, so it was always true by the time it was read.
export function facePresenceVerdict(sample) {
  if (!sample?.available) return { ready: true, error: null };
  return {
    ready: sample.count === 1,
    error: sample.count > 1 ? "multiple faces detected" : null,
  };
}

function faceEventType(count) {
  if (count === 0) return "FACE_MISSING";
  if (count > 1) return "MULTIPLE_FACES";
  return "FACE_DETECTED";
}

// Severity is a property of the event kind, so it lives beside the kinds rather
// than being re-derived by whatever ships the event. A new kind adds a row here
// instead of an arm in a conditional somewhere else.
const FACE_EVENT_SEVERITY = {
  FACE_DETECTED: "info",
  FACE_MISSING_SEVERE: "critical",
};

export function faceEventSeverity(type) {
  return FACE_EVENT_SEVERITY[type] || "warning";
}

export function createFacePresenceTracker({
  thresholdMs = FACE_ANOMALY_THRESHOLD_MS,
  severeThresholdMs = FACE_SEVERE_THRESHOLD_MS,
} = {}) {
  let stable = null;
  let pending = null;
  let pendingSince = 0;
  // Kept apart from pendingSince, which restarts on every flicker. Someone who
  // has genuinely left the frame still flickers: a poster on the wall, a photo,
  // a passing shadow all register as a face for one sample. Running the severe
  // clock off the debounce clock means those never accumulate and the severe
  // threshold is never reached, and the mirror-image case charges a present
  // candidate for time they were there.
  let missingSince = 0;
  let severeEmitted = false;

  return {
    // A gap in sampling is not an observation. The caller resets rather than
    // letting a suspended tab or a stalled detector look like an absence.
    reset() {
      stable = null;
      pending = null;
      pendingSince = 0;
      missingSince = 0;
      severeEmitted = false;
    },
    update(sample, now) {
      const next = faceEventType(sample.count);
      if (next === stable) {
        pending = null;
        if (
          stable === "FACE_MISSING" &&
          !severeEmitted &&
          now - missingSince >= severeThresholdMs
        ) {
          severeEmitted = true;
          return {
            type: "FACE_MISSING_SEVERE",
            sample,
            durationMs: now - missingSince,
          };
        }
        return null;
      }
      if (next === "FACE_DETECTED") {
        stable = next;
        pending = null;
        missingSince = 0;
        severeEmitted = false;
        return { type: next, sample, durationMs: 0 };
      }
      if (pending !== next) {
        pending = next;
        pendingSince = now;
        return null;
      }
      if (now - pendingSince < thresholdMs) return null;
      stable = next;
      pending = null;
      if (stable === "FACE_MISSING") missingSince = pendingSince;
      return { type: stable, sample, durationMs: now - pendingSince };
    },
  };
}

export async function createFacePresenceDetector({
  scope = globalThis,
  // `false` skips the browser's own detector, which reports a count but no
  // face geometry.
  native = true,
} = {}) {
  try {
    const NativeFaceDetector = scope.FaceDetector;
    if (native && typeof NativeFaceDetector === "function") {
      const detector = new NativeFaceDetector({ fastMode: true });
      return {
        available: true,
        async detect(image) {
          // It rejects an image it cannot read, such as a video that lost its
          // frame. That is a sample not taken, and left to reject it ended the
          // preflight's check loop with Start still disabled.
          try {
            const detections = await detector.detect(image);
            return {
              available: true,
              count: detections.length,
              confidence: detections.length ? 1 : 0,
            };
          } catch {
            return FACE_SAMPLE_UNAVAILABLE;
          }
        },
        close() {},
      };
    }
    // On a page, MediaPipe runs in `face-worker.js` rather than here. Its
    // emscripten glue builds functions from text, and the document's policy
    // withholds `'unsafe-eval'`: loaded into the page, the bundle throws during
    // initialization and the preflight quietly loses its face check. The worker
    // is the one response the server grants eval to.
    if (
      scope.document &&
      typeof scope.Worker === "function" &&
      typeof scope.createImageBitmap === "function"
    ) {
      return createWorkerFaceDetector(scope);
    }
    return { available: false, reason: "detector_unavailable" };
  } catch {
    return { available: false, reason: "detector_load_failed" };
  }
}

/// The detector behind `face-worker.js`, speaking the protocol
/// `integrity-worker.js` already uses: an `ImageBitmap` transferred in, a
/// count and confidence back, matched by id. A worker that fails to start
/// answers every outstanding and later request as unavailable rather than
/// leaving them unsettled.
function createWorkerFaceDetector(scope) {
  const worker = new scope.Worker(FACE_WORKER_URL);
  const pending = new Map();
  let nextId = 0;
  let failed = false;
  const settleAll = () => {
    failed = true;
    const waiting = [...pending.values()];
    pending.clear();
    for (const done of waiting) done(FACE_SAMPLE_UNAVAILABLE);
  };
  worker.onmessage = (event) => {
    const result = event.data || {};
    const done = pending.get(result.id);
    if (!done) return;
    pending.delete(result.id);
    done(
      result.type === "result"
        ? {
            available: true,
            count: result.count,
            confidence: result.confidence,
            face: result.face ?? null,
          }
        : FACE_SAMPLE_UNAVAILABLE,
    );
  };
  worker.onerror = settleAll;
  return {
    available: true,
    async detect(image) {
      if (failed) return FACE_SAMPLE_UNAVAILABLE;
      let frame;
      try {
        frame = await scope.createImageBitmap(image);
      } catch {
        return FACE_SAMPLE_UNAVAILABLE;
      }
      if (failed) {
        frame.close?.();
        return FACE_SAMPLE_UNAVAILABLE;
      }
      return new Promise((resolve) => {
        const id = ++nextId;
        pending.set(id, resolve);
        try {
          worker.postMessage({ type: "detect", id, frame }, [frame]);
        } catch {
          pending.delete(id);
          frame.close?.();
          resolve(FACE_SAMPLE_UNAVAILABLE);
        }
      });
    },
    close() {
      settleAll();
      worker.terminate();
    },
  };
}
