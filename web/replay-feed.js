/// The replay feed: what the recording shows beside the video.
///
/// Split out of `interview.js` because it is one queue with one lifetime. Every
/// producer in the page goes through `recordReplay`, so there is one answer to
/// "is this server recording", one place the envelope is written, and one place
/// the feed stops when the server says it has heard enough. Scattered across
/// the caller that happened to need it, that invariant was one edit from being
/// three answers.
///
/// The page's own bindings arrive once through `initReplay` and keep their
/// names, so the queue reads the same state object the rest of the interview
/// does rather than a copy that drifts from it.

import { requestDeadline } from "./request.js";

let state = null;
let nodes = null;
let recordingEnabled = false;
let consentVersion = "";
let replayVersion = 1;

export function initReplay(deps) {
  ({ state, nodes, recordingEnabled, consentVersion, replayVersion } = deps);
}

// Bounds each start request through its JSON body. The server may still save
// consent, or finish claim and dispatch, after the browser has given up and
// fallen back to offline practice.
const START_REQUEST_TIMEOUT_MS = 20_000;
// Batched, because an event per keystroke is a request per keystroke. Thirty
// two events and a second are both the server's limits, not guesses.
const REPLAY_FLUSH_MS = 1000;
const REPLAY_MAX_BATCH = 32;
const REPLAY_RETRY_MS = 60_000;
const REPLAY_RETRY_MAX_MS = 120_000;
const REPLAY_KEEPALIVE_MAX_BYTES = 64 * 1024;
// MAX_REPLAY_BATCH_BYTES, MAX_REPLAY_EVENT_BYTES and MAX_REPLAY_STRING in
// src/recording/replay.rs.
const REPLAY_SERVER_MAX_BYTES = 256 * 1024;
const REPLAY_EVENT_MAX_BYTES = 64 * 1024;
const REPLAY_STRING_MAX_BYTES = 16 * 1024;

/// `ReplayClass::Restates` in `src/recording/replay.rs`, named again here
/// because the browser cannot ask the server how it classifies a kind.
const REPLAY_RESTATES_KINDS = new Set(["editor", "stage"]);

const encoder = new TextEncoder();
const cutString = new Uint8Array(REPLAY_STRING_MAX_BYTES);

/// The size of a post of `count` events that take `bytes` between them. The
/// separators are one fewer than the events, and a batch of exactly the budget
/// must not be split.
const bodyBytes = (bytes, count) =>
  '{"events":[]}'.length + bytes + Math.max(0, count - 1);

/// A `JSON.stringify` replacer. The server cannot parse a body with a lone
/// surrogate and refuses every event in it, so each becomes U+FFFD, as
/// `cutText` in `web/lib.js` makes it.
const wellFormed = (_key, value) =>
  typeof value === "string" ? value.toWellFormed() : value;

/// The start of a string `redact_replay_string` replaces. Rust trims
/// `White_Space`, while `\s` also takes U+FEFF and leaves out U+0085.
const MEDIA_TEXT = /^\p{White_Space}*(?:data|blob):/iu;

/// Whether the server would store this event, which `parse_replay_event`
/// decides after replacing media and cutting each long string. Measured from
/// the recorded text, because the payload may have changed since.
function serverStores({ json, bytes }) {
  if (bodyBytes(bytes, 1) > REPLAY_SERVER_MAX_BYTES) return false;
  const stored = JSON.stringify(JSON.parse(json).payload, (_key, value) => {
    if (typeof value !== "string") return value;
    if (MEDIA_TEXT.test(value)) return "[media removed]";
    return value.slice(0, encoder.encodeInto(value, cutString).read);
  });
  return encoder.encode(stored).length <= REPLAY_EVENT_MAX_BYTES;
}

/// How often the clock and the problem heading are restated.
///
/// Every second would be twenty-seven hundred events in a forty-five minute
/// interview, most of the per-interview budget spent on a number the viewer
/// can read off the video anyway. Fifteen seconds is a clock that is never
/// more than fifteen seconds stale in a replay nobody scrubs to the second.
const REPLAY_STAGE_MS = 15000;

/// Each event as `{ kind, json, bytes }`: serialized and measured once, as it
/// is recorded, however often a refused batch is sent again. Compaction adds
/// `supersedes`, whether the server would store the frame, when it first needs
/// it. Only such a frame stays and replaces the earlier ones of its kind.
let replayQueue = [];
/// The sum of `bytes` over `replayQueue`, kept in step with every push, batch
/// and put-back.
let queuedBytes = 0;
/// Whether an `editor` or `stage` frame was queued since the last compaction.
/// Without one, another pass over the queue finds nothing to drop. A frame the
/// server would refuse counts too, since only a pass finds and drops it.
let restatedSinceCompaction = false;
/// When the server's rate limit stops applying, as a wall-clock instant.
let retryAfter = 0;
let replayTimer = null;
let replayClosed = false;
let replayStageAt = 0;
let replayAvatarState = "";
let replayWindow = -1;
let replayWindowOpen = false;

/// One event onto the queue.
///
/// Every producer goes through here, so there is one answer to "is this server
/// recording", one place the envelope is written, and one place the replay
/// stops when the server says it has heard enough.
export function recordReplay(kind, payload) {
  if (!recordingEnabled || !state.interviewId || replayClosed) return;
  const json = JSON.stringify(
    { v: replayVersion, kind, at: Date.now(), payload },
    wellFormed,
  );
  const { length: bytes } = encoder.encode(json);
  const held = Date.now() < retryAfter;
  replayQueue.push({ kind, json, bytes });
  queuedBytes += bytes;
  if (REPLAY_RESTATES_KINDS.has(kind)) restatedSinceCompaction = true;
  if (held) {
    if (exceedsOnePost() && restatedSinceCompaction)
      compactSupersededRestates();
  } else if (
    replayQueue.length >= REPLAY_MAX_BATCH ||
    queuedBodyBytes() > REPLAY_KEEPALIVE_MAX_BYTES
  ) {
    void flushReplay();
    return;
  }
  if (replayQueue.length) scheduleFlush();
}

function queuedBodyBytes() {
  return bodyBytes(queuedBytes, replayQueue.length);
}

function scheduleFlush() {
  if (replayTimer) return;
  const delay = Math.max(REPLAY_FLUSH_MS, retryAfter - Date.now());
  replayTimer = setTimeout(() => void flushReplay(), delay);
}

/// How long to wait after the server says it has heard enough for now.
///
/// Its own `Retry-After` when it sends one, because the server knows the width
/// of its window and the browser is guessing. Bounded either way: a header
/// asking for an hour would hold the rest of the interview in memory.
function retryDelayMs(header) {
  const seconds = Number(header);
  const wanted =
    Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : REPLAY_RETRY_MS;
  return Math.min(wanted, REPLAY_RETRY_MAX_MS);
}

/// Stop producing, and forget what has not gone yet.
///
/// Called when the candidate withdraws consent and when the server says it has
/// heard enough. The queue is dropped rather than flushed: these are events
/// from before a decision that says they should not be stored.
export function closeReplay() {
  replayClosed = true;
  replayQueue = [];
  queuedBytes = 0;
  restatedSinceCompaction = false;
  clearTimeout(replayTimer);
  replayTimer = null;
}

/// Send what is queued.
///
/// Dropped rather than retried when the network fails. The events describe an
/// interview that is still happening, and a queue that grew through an outage
/// would deliver a burst of stale state after it, on top of the newer state
/// that had already arrived. A batch the server never answers is dropped the
/// same way, since every later one waits behind it. A refusal to serve for a
/// minute is not an outage: that batch is kept and sent when the minute is up.
/// One flush at a time, in the order they were asked for.
///
/// `recordReplay` starts one whenever the queue fills, and the interview's end
/// asks for one without waiting on it. Inside a Retry-After window a flush
/// resolves without posting and leaves the queue to the timer that window
/// armed. Left unserialized, a batch posted while another was still
/// awaiting `fetch` could commit first, and the replay would be ordered by
/// whichever request the server happened to finish rather than by what the
/// candidate did. Chained rather than skipped, because a caller that is told
/// "already flushing" and returns has silently dropped its own batch.
let flushChain = Promise.resolve();

export function flushReplay() {
  clearTimeout(replayTimer);
  replayTimer = null;
  flushChain = flushChain.then(sendQueuedBatch);
  return flushChain;
}

async function sendQueuedBatch() {
  if (!replayQueue.length || replayClosed) return;
  if (Date.now() < retryAfter) {
    scheduleFlush();
    return;
  }
  if (
    queuedBodyBytes() > REPLAY_KEEPALIVE_MAX_BYTES &&
    replayQueue.some((event) => event.kind === "lifecycle")
  ) {
    compactSupersededRestates();
  }
  const { batch, bytes } = takeBatch();
  try {
    // Kept alive so a batch already on its way survives the tab closing. The
    // interview's last events are flushed as the candidate reaches the report,
    // which is the moment a candidate is most likely to leave, and a plain
    // fetch is cancelled with the page. Every batch rather than only the last,
    // because the end may be the one inside a Retry-After window and so go
    // out on the timer rather than from the call that asked for it.
    //
    // The flag is still decided from the body rather than assumed: `takeBatch`
    // keeps a batch inside the budget, except for a single event that is over
    // it on its own, which the server still accepts and a keepalive fetch would
    // reject outright.
    const response = await fetch(
      `/api/interviews/${encodeURIComponent(state.interviewId)}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: `{"events":[${batch.map(({ json }) => json).join(",")}]}`,
        signal: requestDeadline(),
        keepalive: bodyBytes(bytes, batch.length) <= REPLAY_KEEPALIVE_MAX_BYTES,
      },
    );
    // 404 is an interview whose consent was withdrawn or whose recording was
    // deleted, and quota is one that has recorded all it may. Both mean the server will refuse
    // everything after this, and a producer that kept posting would spend the
    // rest of the interview being told so.
    //
    // The other 413s, `replay_batch_too_large` and `replay_event_too_large`,
    // are about this batch and not about the interview: one oversized editor
    // payload used to close the feed for good, so a candidate who pasted a
    // large file lost the rest of their replay. That batch is already gone from
    // the queue, and the smaller events behind it are still worth sending.
    if (response.status === 404) {
      closeReplay();
      return;
    }
    if (response.status === 413) {
      const code = await response
        .json()
        .then((body) => body?.code)
        .catch(() => null);
      if (code === "replay_quota_exceeded") closeReplay();
    }
    // Rate limiting says "not now", not "never", and the batch has already
    // been taken off the queue. Dropping it lost that stretch of the interview
    // for good, which is the one outcome the limit is not meant to have: it
    // bounds how often a browser may ask, it does not decide which evidence
    // survives. Put back at the front, because the feed is ordered by what the
    // candidate did.
    //
    // And held until the window the server named has passed. Putting the batch
    // back leaves the queue at the size that makes `recordReplay` flush on
    // sight, so without this the next event asks again, and so does every
    // event after it: a limit answered by asking harder.
    // A feed closed while the post was out has nothing left to send.
    if (response.status === 429 && !replayClosed) {
      replayQueue.unshift(...batch);
      queuedBytes += bytes;
      retryAfter =
        Date.now() + retryDelayMs(response.headers.get("Retry-After"));
      // More events may have arrived while the refused post was in flight.
      if (exceedsOnePost()) compactSupersededRestates();
    }
  } catch {
    // Offline. The interview is what matters and it is still running.
  }
  if (replayQueue.length) scheduleFlush();
}

/// The longest run from the front of the queue that one post may carry.
///
/// Bounded by the server's count limit and by the keepalive budget, because a
/// batch that clears the first can fail the second: `REPLAY_MAX_BATCH` editor
/// snapshots are several hundred kilobytes, and a post that size is sent with
/// no flag and dies with the page.
///
/// The first event goes whatever its size. A single event over the keepalive
/// budget may still fit the server limit. Taking none would leave the timer
/// retrying the same queue forever.
function takeBatch() {
  let bytes = 0;
  let count = 0;
  while (count < REPLAY_MAX_BATCH && count < replayQueue.length) {
    const next = bytes + replayQueue[count].bytes;
    if (count && bodyBytes(next, count + 1) > REPLAY_KEEPALIVE_MAX_BYTES) break;
    bytes = next;
    count += 1;
  }
  queuedBytes -= bytes;
  return { batch: replayQueue.splice(0, count), bytes };
}

function exceedsOnePost() {
  return (
    replayQueue.length > REPLAY_MAX_BATCH ||
    queuedBodyBytes() > REPLAY_KEEPALIVE_MAX_BYTES
  );
}

/// Drop every queued `editor` and `stage` frame except the newest of each kind
/// that the server would store, and nothing else. A post for a frame it would
/// refuse stores nothing and can draw another 429 that holds the end back. If
/// that empties the queue, the timer goes too.
///
/// Compact when a queue held by Retry-After exceeds one post and gained such a
/// frame since the last pass, or when a refused batch put back leaves more than
/// one post. Outside a hold, compact only when a lifecycle event is queued and
/// the queue exceeds the keepalive budget. The event count does not matter there.
///
/// `ended` and `rounds_final` are flushed as the candidate reaches
/// the report, which is when the tab goes, so they have to travel in a post
/// small enough to be sent with `keepalive`; a second batch behind them waits
/// on the first batch's response and never leaves at all. Sending it without
/// that wait is not the fix: `seq` is allocated inside the insert and every
/// read orders by it, so a small post that wins the race would hide the events
/// of the larger one behind an `ended` row that `responseWindows` stops at.
///
/// A finished replay needs only the latest snapshot of each kind. Live
/// readers can miss intermediate frames at the end or mid-interview during
/// throttling. Keep every other event in order, even across multiple posts.
function compactSupersededRestates() {
  // Walk backwards so only a later frame can replace an earlier one.
  const newest = new Set();
  const kept = [];
  for (let index = replayQueue.length - 1; index >= 0; index -= 1) {
    const event = replayQueue[index];
    if (REPLAY_RESTATES_KINDS.has(event.kind)) {
      if (newest.has(event.kind) || !supersedes(event)) {
        queuedBytes -= event.bytes;
        continue;
      }
      newest.add(event.kind);
    }
    kept.push(event);
  }
  kept.reverse();
  replayQueue = kept;
  restatedSinceCompaction = false;
  if (!kept.length) {
    clearTimeout(replayTimer);
    replayTimer = null;
  }
}

function supersedes(event) {
  event.supersedes ??= serverStores(event);
  return event.supersedes;
}

/// The problem heading, as the recording shows it.
///
/// Every stage event carries it, not just the first. `Stage` is a snapshot kind
/// on the server, so the newest one supersedes every earlier one when a replay
/// is assembled: a clock tick carrying only the seconds would replace the
/// heading with nothing, and a reader who joined late would find the problem
/// title blank.
function stagePayload(extra) {
  return {
    title: nodes.title.textContent,
    meta: nodes.meta.textContent,
    avatarId: state.interviewerAvatar,
    ...extra,
  };
}

export function recordStage() {
  recordReplay("stage", stagePayload());
}

/// Writes down what the candidate agreed to, and returns the interview id the
/// token request then has to carry.
///
/// `null` where the server records nothing: there is no consent to take, and
/// the token endpoint ignores the field.
///
/// The token deadline starts only after consent. Bound this request through
/// the body read too, so `connect` can release the devices on timeout. The
/// server may already have saved consent, so leave retries to the candidate.
export async function recordConsent() {
  if (!recordingEnabled) return null;
  const { response, body } = await postStartJson("/api/interviews", {
    consentVersion,
  });
  if (!response.ok) {
    throw new Error(body?.error || "Could not record your recording consent.");
  }
  return body.interviewId;
}

/// Consent and token each get a fresh deadline through the JSON body read.
export async function postStartJson(url, payload) {
  const signal = AbortSignal.timeout(START_REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { response, body: await response.json() };
  } catch (error) {
    // Firefox can report AbortError at either stage of a timed-out fetch.
    if (signal.aborted)
      throw new DOMException("Interview start timed out", "TimeoutError");
    // Strict also recognizes gateway timeouts with a non-JSON body.
    if (response && !response.ok) error.status = response.status;
    throw error;
  }
}

/// The clock and the problem heading, restated on a throttle.
///
/// The guard lives with the queue rather than in `tickTimer`, so the one place
/// that decides how often the stage repeats is the one place that owns
/// `REPLAY_STAGE_MS`.
export function recordStageTick(remainingSeconds) {
  if (Date.now() - replayStageAt < REPLAY_STAGE_MS) return;
  replayStageAt = Date.now();
  recordReplay("stage", stagePayload({ remainingSeconds }));
}

/// On the change, not on the tick. `updateAgentState` runs for every
/// participant event, and an interviewer who stays in one state for a minute is
/// one event, not sixty.
export function recordAvatarState(value) {
  if (value === replayAvatarState) return;
  const opensWindow = value === "listening" && replayAvatarState === "speaking";
  if (opensWindow) replayWindow += 1;
  replayWindowOpen = opensWindow;
  replayAvatarState = value;
  recordReplay("avatar", {
    state: value,
    responseWindow: opensWindow ? replayWindow : null,
  });
}

export function responseWindowIndex() {
  return replayWindowOpen ? replayWindow : null;
}
