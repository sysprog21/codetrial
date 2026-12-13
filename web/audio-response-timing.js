/// Developer diagnostic: how far apart this browser sees Jim's `speaking`
/// state and the audio it announces. Off unless the page asks for it, silent
/// to the candidate, and independent of the avatar, which keeps no analyser
/// while it is hidden.
///
/// The state travels over signaling and the audio over RTP, so either can
/// arrive first. The gap is signed: positive when the state led, negative when
/// the audio did. It is neither end-to-end latency nor when a speaker sounds.

import { MIC_SILENT_PEAK, peakLevel } from "./audio-check.js";

/// Silence that ends an utterance. Pauses inside speech are shorter, so a
/// syllable after one is not taken for the start of a reply.
const QUIET_MS = 500;
/// The furthest audio may lead its state and still count as that reply.
const MAX_LEAD_MS = 500;
/// Past this the sampler has been paused (a hidden tab) or starved, and an
/// onset may have gone by unseen.
const MAX_FRAME_MS = 100;

/// `live` says whether the interview can still produce a turn. Every way out
/// of one turns it false, and the next frame releases the audio graph, so no
/// exit path has to know this exists. `connected` is false while the room is
/// down, when a state change arrives at the reconnect rather than when Jim
/// made it.
export function createAudioResponseTiming({
  live,
  connected,
  report,
  diagnose,
  now = () => performance.now(),
  createContext = () => new AudioContext(),
  createStream = (track) => new MediaStream([track]),
  schedule = (tick) => requestAnimationFrame(tick),
  gestureTarget = document,
}) {
  // One context for every track. A context built on a reconnect is outside a
  // user gesture, and Safari leaves it suspended until the next one.
  let context = null;
  let analyser = null;
  let samples = null;
  let source = null;
  let track = null;

  let lastFrameAt = null;
  /// Why the level is unknown, or null once `QUIET_MS` of silence was seen.
  /// Until then audio may have started before anything was watching.
  let blind = "no audio track";
  let quietSince = null;
  let sounding = false;
  let onset = null;

  /// Null until a state is seen with the room up: that one was not timed.
  let speaking = null;
  let startedAt = null;
  /// Whether the latest turn's own audio has yet to be heard, timed or not.
  let due = false;

  function drop(reason) {
    if (startedAt !== null) diagnose(reason);
    startedAt = null;
  }

  function loseSight(reason) {
    drop(reason);
    blind = reason;
    quietSince = null;
  }

  function unplug(reason) {
    source?.disconnect();
    source = track = null;
    loseSight(reason);
  }

  function checkSampling(at) {
    if (lastFrameAt !== null && at - lastFrameAt > MAX_FRAME_MS)
      loseSight("sampling paused");
  }

  function obstacle() {
    if (!track) return "no audio track";
    if (!connected()) return "room not connected";
    if (context.state !== "running") return `audio context ${context.state}`;
    const media = track.mediaStreamTrack;
    if (media.readyState !== "live") return "audio track ended";
    if (media.muted || !media.enabled) return "audio track muted";
    return null;
  }

  function hear(at, frameMs) {
    analyser.getByteTimeDomainData(samples);
    if (peakLevel(samples) < MIC_SILENT_PEAK) {
      quietSince ??= at;
      if (at - quietSince >= QUIET_MS) {
        blind = null;
        sounding = false;
      }
      return;
    }
    quietSince = null;
    if (blind || sounding) return;
    sounding = true;
    if (speaking) due = false;
    if (startedAt === null) {
      // Sound after a long pause inside a turn belongs to that turn, not the next.
      onset = speaking ? null : { at, frameMs };
      return;
    }
    report(at - startedAt, frameMs);
    startedAt = null;
  }

  function tick() {
    if (!live()) return release();
    const at = now();
    checkSampling(at);
    const frameMs = at - (lastFrameAt ?? at);
    lastFrameAt = at;
    if (!connected()) speaking = null;
    const reason = obstacle();
    if (reason) loseSight(reason);
    else hear(at, frameMs);
    schedule(tick);
  }

  function resume() {
    if (context?.state === "suspended") void context.resume().catch(() => {});
  }

  function open() {
    const opened = createContext();
    analyser = opened.createAnalyser();
    // About 43 ms at 48 kHz, so reads still overlap when a browser holds
    // animation frames to 30 Hz and no onset falls between two of them.
    analyser.fftSize = 2048;
    samples = new Uint8Array(analyser.fftSize);
    // Never removed: `resume` does nothing without a context, and adding the
    // same listener on a later start changes nothing.
    gestureTarget.addEventListener("pointerdown", resume);
    gestureTarget.addEventListener("keydown", resume);
    context = opened;
    schedule(tick);
  }

  function release() {
    unplug("interview over");
    void context.close().catch(() => {});
    context = lastFrameAt = speaking = null;
    due = false;
  }

  return {
    attach(next) {
      if (next === track || !live()) return;
      try {
        if (!context) open();
        source?.disconnect();
        source = context.createMediaStreamSource(
          createStream(next.mediaStreamTrack),
        );
        // Never connected onward: the page already plays this track.
        source.connect(analyser);
        track = next;
        loseSight("audio track changed");
        resume();
      } catch (error) {
        unplug("no audio track");
        diagnose(`monitor unavailable (${error?.message || error})`);
      }
    },
    /// A late unsubscribe can name a track already replaced.
    detach(gone) {
      if (gone === track) unplug("audio track removed");
    },
    speakingChanged(next) {
      if (!live() || !connected()) return;
      if (next === speaking) return;
      const known = speaking !== null;
      speaking = next;
      const at = now();
      checkSampling(at);
      if (!next) {
        drop("speaking ended before any audio");
        // That audio can still be on its way, so only a fresh silence proves
        // that the next onset is not it.
        if (due) loseSight("earlier turn's audio still due");
        return;
      }
      const lead = onset;
      onset = null;
      due = true;
      if (!known) return diagnose("speaking began before the room was up");
      if (blind) return diagnose(blind);
      if (!sounding) {
        startedAt = at;
        return;
      }
      if (!lead || at - lead.at > MAX_LEAD_MS)
        return diagnose("audio already playing");
      due = false;
      report(lead.at - at, lead.frameMs);
    },
  };
}
