// The model's bytes: where they come from, and the check that they are the
// right ones.
//
// Split out of vrm.js because none of this touches Three.js, and vrm.js is the
// one file in the repo that does. That is also what makes it testable: the
// cache branches, the pin, and the storage failures below are the parts most
// likely to break silently, and here `node --test` can drive all of them
// against a fake cache without a browser or a renderer. The stage owns model
// construction; byte prefetch and module warming remain independently testable.

// Each download and the later rendering phase share this budget. Byte
// preparation has room for the remaining prefetch and one recovery; it never
// spends the renderer's allowance. This import pulls in no Three.js or DOM.
import { LOAD_TIMEOUT_MS } from "./avatar.js";

export const DEFAULT_MODEL_ID = "jim";
// Each immutable pin binds a model's URL, digest and size. The origin must
// also agree with the CSP in src/web/policy.rs.
export const SUPPORTED_MODELS = Object.freeze([
  Object.freeze({
    id: DEFAULT_MODEL_ID,
    label: "Jim (younger engineer, default)",
    suggestedVoice: "Puck",
    framingDropM: 0.08,
    url: "https://raw.githubusercontent.com/vrm-c/vrm-specification/837f156dbce43ad69183ce1bdab549961ae1c1ee/samples/Seed-san/vrm/Seed-san.vrm",
    sha256: "624d0d554bc205bbdc33e22a68a2c3c20edebb3e573011ead8878a65e5329b23",
    bytes: 10917800,
    license: "web/vendor/avatar/LICENSE-jim-vrm.txt",
  }),
  Object.freeze({
    id: "jim-business-male-04",
    label: "Jim (middle-aged senior engineer)",
    suggestedVoice: "Charon",
    framingDropM: 0,
    url: "https://raw.githubusercontent.com/codetrial-assets/codetrial-avatar-assets/4a08e53e50c53e52122cfbeb09280294448f77fd/jim-business-male-04-upperbody-v3.vrm",
    sha256: "d78146bc5edb21fce98d31d17127a2199a276f6f60396242dd432501fd922aef",
    bytes: 3524024,
    license: "web/vendor/avatar/LICENSE-jim-vrm.txt",
  }),
]);

/// Callers pass only IDs, so a replay cannot substitute a URL or a digest.
export function getAvatarModel(id = DEFAULT_MODEL_ID) {
  const model = SUPPORTED_MODELS.find((entry) => entry.id === id);
  if (!model) throw new Error("unsupported avatar model");
  return model;
}

// The registry ceiling from docs/avatar-contract.md. Each asset has its own
// tighter size bound in its descriptor.
export const MODEL_MAX_BYTES = 15 * 1024 * 1024;

// The hash is in the name, so a model swap can never read a stale entry, and
// the prefix is what makes the superseded cache findable for deletion. The
// pattern is built from the prefix rather than repeating it, or the constant
// would be claiming to be a single definition while sitting beside a copy.
const CACHE_PREFIX = "codetrial-avatar-";
const SUPERSEDED_CACHE = new RegExp(`^${CACHE_PREFIX}[0-9a-f]{64}$`);
export function modelCacheName(model) {
  return `${CACHE_PREFIX}${model.sha256}`;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/// Storage, not integrity, which is why every failure here returns null instead
/// of throwing, and why `modelBytes` swallows the read side too. `caches.open`
/// rejects outright in Firefox private browsing and `cache.put` rejects with
/// QuotaExceededError once 11 MB will not fit, and both of those describe a
/// browser that can still download and render the model perfectly well. Losing
/// the cache costs a download; refusing to load over it would cost the avatar.
///
/// Null `caches` means no storage. Left out, it is read from the page inside the
/// `try`, because a browser that denies storage can throw on that read alone.
export async function openModelCache(modelId, caches) {
  // An invalid ID is a caller error. Only storage failures fall back.
  const model = getAvatarModel(modelId);
  try {
    if (caches === undefined) caches = globalThis.caches;
    if (!caches) return null;
    const cache = await caches.open(modelCacheName(model));
    void evictSuperseded(caches);
    return cache;
  } catch {
    return null;
  }
}

/// Garbage collection, so it is not awaited. Nothing depends on its result, and
/// on the one load that finds something the candidate would otherwise wait for
/// an 11 MB delete before the download of the model they actually need starts.
///
/// Exported for the test, which has to await it: asserting on the side effect
/// of a call nobody awaits would pass or fail on scheduling luck.
export async function evictSuperseded(caches) {
  const supported = new Set(SUPPORTED_MODELS.map(modelCacheName));
  try {
    for (const name of await caches.keys()) {
      if (SUPERSEDED_CACHE.test(name) && !supported.has(name))
        await caches.delete(name);
    }
  } catch {
    // A sweep that cannot run costs disk, not correctness.
  }
}

/// The descriptor binds the URL, exact size and digest for both network and
/// cached bytes. Tests pass descriptors for small, locally hashed fixtures.
///
/// `cancel` is the candidate turning the avatar off mid-load. It joins the
/// deadline rather than replacing it, so the download stops for whichever comes
/// first, and the loader sees an aborted signal and does not retry.
export async function modelBytes(model, cache, deadline, cancel) {
  const { url, bytes: expectedBytes } = model;
  if (
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes <= 0 ||
    expectedBytes > MODEL_MAX_BYTES
  )
    throw new DownloadError("size", `${url} has an invalid pinned size`);

  // The whole read is inside the catch, not just the open. `match` and the body
  // read reject on a storage backend that went away mid-session, and `delete`
  // rejects for the same reasons `put` does. Every one of those is a cache that
  // stopped working, which is a reason to download and not a reason to fail, so
  // this falls through to the network exactly as a cold load would.
  cancel?.throwIfAborted();
  try {
    const hit = await cache?.match(url);
    cancel?.throwIfAborted();
    if (hit) {
      try {
        const bytes = await pinnedBytes(model, hit, cancel);
        cancel?.throwIfAborted();
        return bytes;
      } catch (error) {
        cancel?.throwIfAborted();
        // Truncated by an interrupted write, or replaced. Either way it is not
        // the model, so drop it and pay for the download rather than failing.
        // A read that failed says nothing about the entry, so that one stays.
        // Awaited, or a late delete could remove the replacement stored below.
        if (!canRecover(error)) await cache.delete(url);
      }
    }
  } catch {
    // Unreadable, so unread.
  }

  // Made here rather than in the signature, because a default parameter is
  // evaluated on every call: a warm cache hit would build a timer nobody waits
  // on, and the browser would hold it for a minute after the load it was for
  // had already returned.
  //
  // One deadline for the load, not one per attempt: a retry that renewed it
  // would let a slow origin hold the candidate for twice as long as the panel
  // waits before giving up on it. Without any deadline, which is what this had,
  // an origin trickling a byte a minute never reaches the ceiling and never
  // finishes either, and the socket, the buffer and a retry all outlive the
  // panel for the rest of the page's life.
  //
  // The retry never goes back through `cache.match`. A poisoned entry read
  // twice fails the second time for the reason it failed the first, and the
  // read above has already deleted it anyway.
  cancel?.throwIfAborted();
  deadline ??= AbortSignal.timeout(LOAD_TIMEOUT_MS);
  // Older engines without `AbortSignal.any` still stop at the steps in
  // `loadAvatarModel`, just not mid-download.
  if (cancel && AbortSignal.any) deadline = AbortSignal.any([deadline, cancel]);
  const bytes = await downloadWithRetry(model, deadline);
  cancel?.throwIfAborted();
  // Not awaited: the write is bookkeeping for a later interview, and `new
  // Response` copies 11 MB before the storage round-trip even begins. Nothing
  // downstream reads it back, which the swallowed failure is the proof of.
  void store(cache, url, bytes);
  return bytes;
}

/// A refusal this module raised itself. `kind` says what was wrong with the
/// download (`unreachable`, `size` or `digest`) and decides no retry.
class DownloadError extends Error {
  constructor(kind, message, options) {
    super(message, options);
    this.kind = kind;
  }
}

/// A failure a second attempt could answer differently, and the only kind
/// the loader repeats. There are exactly two: the transport dropped the
/// request, and the bytes that arrived were not the model. Everything else this
/// module throws is an answer the origin will give again.
///
/// A class rather than a flag on the error, because a flag is a property
/// anything that touched the error on the way here could have set, and the
/// question being asked is whether this module raised it.
class Transient extends DownloadError {}

/// A fresh Start-time load may recover a dropped or expired prefetch.
/// Short bodies and digest mismatches use the ordinary per-load retry.
class TransportFailure extends Transient {}

/// Whether a prefetch that failed with `error` may be loaded again at Start.
export function canRecover(error) {
  return error instanceof TransportFailure;
}

/// What to report for a failed `modelBytes`, or null for an error it did not
/// raise about the download.
export function failureKind(error) {
  return error instanceof DownloadError ? error.kind : null;
}

/// One retry and only one. A mismatch has already discarded what it had and a
/// dropped connection leaves the state it started from, so neither has anything
/// to undo first. One transient blip must not cost a candidate the avatar for
/// the interview they are sitting, and two attempts at an origin that has
/// already given its answer must not cost them the wait.
///
/// The deadline outranks the class. A dropped connection and an expired
/// deadline arrive at the same two `catch` blocks as the same kind of failure,
/// and the browsers do not agree on how to tell them apart -- `AbortSignal`
/// expiry is documented as a `TimeoutError`, which is what Chromium and Node
/// report, and Firefox reports it as an `AbortError`. Asking the signal is both
/// portable and the truth: the second attempt would carry the same signal and
/// fail before it reached the network, so there is nothing to buy.
///
/// The second attempt bypasses the HTTP cache so a cached short or corrupt
/// response cannot satisfy both attempts. It is outside the `try`, so there
/// is no third.
async function downloadWithRetry(model, deadline) {
  try {
    return await download(model, deadline);
  } catch (error) {
    if (!(error instanceof Transient) || deadline.aborted) throw error;
    return download(model, deadline, "reload");
  }
}

/// One trip to the network: the URL that was asked for, a ceiling checked
/// before the body and again while it streams, and the pin over what arrived.
async function download(model, deadline, cache = "default") {
  const { url } = model;
  let response;
  try {
    // `redirect: "error"` pins the response to the URL that was asked for. CSP
    // is enforced against each redirect target, but its allowlist is wider than
    // this origin: `content_security_policy` in `src/web/policy.rs` also names
    // Compiler Explorer and every LiveKit URL, so a redirect to one of those
    // passes `connect-src` and still reaches the pin. The pin would refuse the
    // bytes, but only after a candidate's tab has bought all of them.
    response = await fetch(url, { cache, redirect: "error", signal: deadline });
  } catch (cause) {
    // A dropped connection and a refused redirect are the same event from here.
    // Both reject with a bare `TypeError` carrying no machine-readable reason,
    // in every browser and in Node, so the redirect gets the retry a blip gets
    // and is refused again on the second attempt. An expired deadline lands
    // here too, and `downloadWithRetry` tells it apart by asking the
    // signal rather than by reading a name the browsers spell differently.
    throw new TransportFailure("unreachable", `${url} could not be fetched`, {
      cause,
    });
  }
  // Released for the same reason the declared length below is: an error page
  // has a body too, and it is already arriving. Throwing straight past it
  // leaves the connection open behind a load that has already failed.
  if (!response.ok) {
    void release(response.body);
    throw new DownloadError(
      "unreachable",
      `${url} answered ${response.status}`,
    );
  }

  return pinnedBytes(model, response);
}

/// The body of a cached or downloaded response, once its size and digest match
/// the pin. Only the cache passes `cancel`, to stop reading an abandoned entry;
/// a download is already stopped by its deadline.
async function pinnedBytes(
  { url, sha256, bytes: expectedBytes },
  response,
  cancel,
) {
  const bytes = await capped(url, response, expectedBytes, cancel);
  if ((await sha256Hex(bytes)) !== sha256) {
    throw new Transient("digest", `${url} did not match its pinned SHA-256`);
  }
  return bytes;
}

/// The length the origin claims, refused here rather than downstream, because
/// this is the one check that can happen before a byte is read: an origin that
/// announces what it is about to send is turned away without sending it.
///
/// Read strictly. HTTP allows one unsigned decimal, and `Number` is laxer in
/// three ways that all come out under the ceiling: two joined values, which is
/// what a duplicate header becomes, are `NaN`; four hundred digits are
/// `Infinity`, which is not finite; and an empty header is zero. A declaration
/// that cannot be read is a broken origin declaring nothing, which is a reason
/// to stop rather than to guess. The streamed cap below would catch the body
/// either way, but only after the transfer this exists to avoid.
function checkDeclaredBytes(url, response, expectedBytes) {
  const declared = response.headers.get("content-length");
  if (declared === null) return;
  if (!/^\d+$/.test(declared.trim())) {
    // Truncated because the value is the origin's, unbounded, and about to be
    // interpolated into a string somebody may one day put somewhere else.
    throw new DownloadError(
      "size",
      `${url} declared an unreadable Content-Length: ${declared.slice(0, 64)}`,
    );
  }
  const length = Number(declared);
  if (length > expectedBytes) {
    throw new DownloadError(
      "size",
      `${url} declared ${length} bytes, over the ${expectedBytes} byte ceiling`,
    );
  }
}

/// Reads the body a chunk at a time and stops at the ceiling. `arrayBuffer()`
/// cannot do this: by the time it returns, the tab has already bought every
/// byte the origin chose to send, and a declared length is a claim rather than
/// a limit -- it is the compressed size when the response is compressed, and it
/// is absent altogether on a chunked one.
///
/// Allocate the pinned size once per attempt. Copy each chunk and let it go
/// so the buffer size does not depend on how the origin splits the body.
async function capped(url, response, expectedBytes, cancel) {
  // First, before the body is touched at all: that is the whole value of a
  // declared length, and reading it after the check below would change which
  // refusal a bodyless response carrying a bad one gives.
  //
  // Released on the way out, because the body is already arriving by the time
  // the header is read. Throwing straight past it leaves the transfer running
  // behind a load that has failed, holding the connection and buying the bytes
  // this ceiling exists to refuse.
  try {
    checkDeclaredBytes(url, response, expectedBytes);
  } catch (refusal) {
    void release(response.body);
    throw refusal;
  }
  if (!response.body)
    throw new DownloadError(
      "unreachable",
      `${url} answered ${response.status} with no body`,
    );
  const bytes = new Uint8Array(expectedBytes);
  const reader = response.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await readChunk(url, reader);
      cancel?.throwIfAborted();
      if (done) break;
      const needed = total + value.byteLength;
      if (needed > expectedBytes) {
        throw new DownloadError(
          "size",
          `${url} sent more than the ${expectedBytes} byte ceiling`,
        );
      }
      // `set` copies the chunk's own visible range, so a view onto a larger
      // buffer contributes only its own bytes, which is what a real stream
      // hands out.
      bytes.set(value, total);
      total += value.byteLength;
    }
  } finally {
    // Not awaited, for the reason the ceiling exists: a stream whose `cancel`
    // never settles would hold the refusal open exactly as long as the transfer
    // it was refusing. Nothing here needs the release to complete.
    void release(reader);
  }

  if (total !== expectedBytes)
    throw new Transient(
      "size",
      `${url} sent ${total} bytes, expected ${expectedBytes}`,
    );
  return bytes.buffer;
}

/// A connection that drops eight megabytes in is the same event as one that
/// drops before the first byte, and the retry has to see it as one: a body read
/// rejects with the same bare `TypeError` the fetch itself would have, and with
/// the same exception an expired deadline gives. The read is the only call in
/// the loop that fails that way, so it is the only one wrapped, and the
/// ceiling's own refusal beside it stays a plain `Error`.
async function readChunk(url, reader) {
  try {
    return await reader.read();
  } catch (cause) {
    throw new TransportFailure(
      "unreachable",
      `${url} stopped sending partway through the body`,
      {
        cause,
      },
    );
  }
}

/// Its own function for the same reason `store` below is: one `catch` that
/// covers a `cancel` which throws as well as one which rejects. It takes either
/// the stream or a reader on it, because the two refusals reach it from
/// different places: a declared length is judged before any reader exists, and
/// the streamed ceiling fires once one does. Either way a body that will not
/// let go costs a connection, never the load.
async function release(body) {
  try {
    await body?.cancel();
  } catch {
    // Unreleased, and nothing downstream of this cares.
  }
}

/// Its own function, and `async`, so that one `catch` covers every way storing
/// can fail. A bare `.catch()` on the returned promise would miss a `put` that
/// throws synchronously, and losing the cache must never cost the avatar.
async function store(cache, url, bytes) {
  try {
    await cache?.put(url, new Response(bytes));
  } catch {
    // Unstorable, not unusable. The next interview downloads it again.
  }
}

/// Refuses rather than degrades when `crypto.subtle` is missing, which means an
/// insecure context: `http://` on a LAN address is exactly how this gets
/// demonstrated, and it is the one place where quietly loading 11 MB of
/// unverified third-party geometry would matter most. A browser that cannot
/// check the pin gets the neutral panel, which is a state the page already has.
export async function loadModelBytes(signal, modelId) {
  const model = getAvatarModel(modelId);
  if (!globalThis.crypto?.subtle) {
    throw new Error(
      "the avatar model cannot be verified without a secure context",
    );
  }
  signal?.throwIfAborted();
  return modelBytes(model, await openModelCache(model.id), undefined, signal);
}

/// Bytes first, then the renderer, in the one place that knows both.
///
/// Both orders are serial, so fetching the model first costs the same when it
/// is reachable and saves the 730 KB Three.js bundle when it is not. Having it
/// here rather than at each call site is what keeps that true: the interview
/// page and the recording page both want it, and an invariant copied into two
/// entry points is one that gets reversed in the entry point nobody tested.
///
/// Preflight can warm the same dynamic renderer import in parallel with the
/// download. Importing this module alone does not pull in Three.js.
///
/// An aborted `signal` stops before each expensive step: the 730 KB renderer
/// import, and the WebGL context and glTF parse after it. Hiding the avatar is
/// how a candidate under load asks for their CPU back, and a load that ran to
/// the end only to be disposed spent it anyway.
export async function loadAvatarModel(mount, signal, modelId) {
  const bytes = await loadModelBytes(signal, modelId);
  return renderAvatarModel(mount, signal, bytes, modelId);
}

async function renderAvatarModel(mount, signal, bytes, modelId) {
  signal?.throwIfAborted();
  const { framingDropM } = getAvatarModel(modelId);
  const renderer = await import("./vrm.js");
  signal?.throwIfAborted();
  return renderer.loadVrm({ mount, bytes, framingDropM });
}

/// CacheStorage and digest operations cannot be aborted. Release their caller
/// immediately on cancellation so a replacement can start preparing its bytes.
async function waitForBytes(bytes, ...signals) {
  const listeners = new Map();
  const cancelled = new Promise((_, reject) => {
    for (const signal of signals) {
      if (!signal || listeners.has(signal)) continue;
      if (signal.aborted) {
        reject(signal.reason);
        break;
      }
      const abort = () => reject(signal.reason);
      listeners.set(signal, abort);
      signal.addEventListener("abort", abort, { once: true });
    }
  });
  try {
    return await Promise.race([cancelled, bytes]);
  } finally {
    for (const [signal, abort] of listeners)
      signal.removeEventListener("abort", abort);
  }
}

/// One preflight owns one selected download. Its verified bytes go straight to
/// the renderer: a pending cache write or unavailable storage must not cause a
/// second fetch at Start. Dependencies let tests control download and render
/// completion without a network or WebGL context.
export function createModelPreload({
  loadBytes = loadModelBytes,
  render = renderAvatarModel,
  warmRenderer = () => import("./vrm.js"),
} = {}) {
  let current = null;
  function stop() {
    const abandoned = current;
    current = null;
    abandoned?.controller.abort();
  }
  /// Returns whether a new download started. An aborted one is never reused,
  /// so choosing its model again starts over.
  function select(modelId) {
    const { id } = getAvatarModel(modelId);
    if (current?.id === id && !current.controller.signal.aborted) return false;
    stop();
    // Imports cannot be cancelled. A later Start observes an import failure
    // through renderAvatarModel; preflight itself must not reject unattended.
    void Promise.resolve()
      .then(warmRenderer)
      .catch(() => {});
    const controller = new AbortController();
    const bytes = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return loadBytes(controller.signal, id);
    });
    // Keep the result until Start so the loader can decide whether to recover.
    // Observe rejection now even when the candidate never starts rendering.
    void bytes.catch(() => {});
    current = { id, controller, bytes, delivered: null };
    return true;
  }
  async function readSelection(signal, modelId, recover) {
    const { id } = getAvatarModel(modelId);
    const prefetched =
      current?.id === id && current.bytes && !current.controller.signal.aborted
        ? current
        : null;
    const cancel = () => prefetched?.controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      signal?.throwIfAborted();
      let bytes;
      try {
        bytes = await waitForBytes(
          prefetched?.bytes ?? loadBytes(signal, id),
          signal,
          prefetched?.controller.signal,
        );
      } catch (error) {
        signal?.throwIfAborted();
        prefetched?.controller.signal.throwIfAborted();
        if (!recover || !prefetched || !canRecover(error)) throw error;
        // Outside the try: this recovery gets one fresh load and deadline.
        // Its failure must not restart the same fallback. The selection's signal
        // stops it on a switch, and `cancel` forwards the caller's abort to it.
        const selected = prefetched.controller.signal;
        bytes = await waitForBytes(loadBytes(selected, id), selected);
      }
      signal?.throwIfAborted();
      prefetched?.controller.signal.throwIfAborted();
      if (prefetched) prefetched.delivered = bytes;
      return bytes;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (recover && current === prefetched) current = null;
    }
  }
  function prepare(signal, modelId) {
    return readSelection(signal, modelId, true);
  }
  function preview(signal, modelId) {
    return readSelection(signal, modelId, false);
  }
  async function load(mount, signal, modelId, bytes) {
    getAvatarModel(modelId);
    signal?.throwIfAborted();
    // Matched by the bytes themselves: a newer selection can already be current,
    // even for the same model, and its download is not this render's to release.
    const selection = current?.delivered === bytes ? current : null;
    try {
      return await render(mount, signal, bytes, modelId);
    } finally {
      // Keep the selected ID but release bytes the parsed model has copied.
      if (selection) selection.bytes = selection.delivered = null;
    }
  }
  return { select, prepare, preview, load, stop };
}
