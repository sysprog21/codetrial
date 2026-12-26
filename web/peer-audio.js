import { createRemoteAudio } from "./remote-audio.js";

export function createPeerAudio({
  sdk,
  container,
  enableSound,
  onReconnect = async () => {},
  onDisconnect = () => {},
  onError = () => {},
}) {
  let room = null;
  let generation = 0;
  // What a joining room starts from. An unmute changes it only once it has
  // worked, so no room opens the microphone behind a button that says muted.
  let joinMuted = false;
  // The latest join, its microphone included.
  let joining = Promise.resolve();
  const attached = createRemoteAudio();
  const attach = (track) => {
    if (track.kind !== "audio" || attached.has(track)) return;
    const element = track.attach();
    attached.keep(track, element);
    container.append(element);
    Promise.resolve(element.play()).catch((error) => {
      if (error.name === "NotAllowedError") enableSound.hidden = false;
      else onError(error);
    });
  };
  async function disconnect() {
    generation++;
    const old = room;
    room = null;
    attached.clear();
    if (old) {
      for (const publication of old.localParticipant.trackPublications.values())
        publication.track?.stop();
      await old.disconnect();
    }
  }
  enableSound.addEventListener("click", async () => {
    try {
      await room?.startAudio();
      await Promise.all(attached.elements().map((element) => element.play()));
      enableSound.hidden = true;
    } catch (error) {
      onError(error);
    }
  });
  async function join(url, token) {
    await disconnect();
    const epoch = generation;
    const next = new sdk.Room({
      disconnectOnPageLeave: false,
      stopLocalTrackOnUnpublish: true,
    });
    room = next;
    next.on(sdk.RoomEvent.TrackSubscribed, attach);
    next.on(sdk.RoomEvent.TrackUnsubscribed, attached.drop);
    next.on(sdk.RoomEvent.Disconnected, () => {
      if (room === next) {
        room = null;
        attached.clear();
        onDisconnect();
      }
    });
    next.on(sdk.RoomEvent.Reconnected, () => {
      if (room !== next) return;
      attached.clear();
      for (const participant of next.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values())
          if (publication.track) attach(publication.track);
      }
      void onReconnect().catch(onError);
    });
    await next.connect(url, token);
    if (generation !== epoch || room !== next) {
      await next.disconnect();
      return null;
    }
    await next.localParticipant.setMicrophoneEnabled(!joinMuted);
    if (generation !== epoch || room !== next) {
      for (const publication of next.localParticipant.trackPublications.values())
        publication.track?.stop();
      await next.disconnect();
      return null;
    }
    return next;
  }
  return {
    connect(url, token) {
      joining = join(url, token);
      return joining;
    },
    /// Settles on the room that is current at the end. A join is waited for:
    /// until it has published a track the SDK has nothing to mute.
    async mute(muted) {
      const before = joinMuted;
      joinMuted ||= muted;
      let joined;
      do {
        joined = joining;
        await joined.catch(() => {});
        if (joined !== joining) continue;
        try {
          await room?.localParticipant.setMicrophoneEnabled(!muted);
        } catch (error) {
          // A room joined since then joined muted, whatever the old one said.
          if (muted && joined !== joining) continue;
          joinMuted = before;
          throw error;
        }
      } while (joined !== joining);
      joinMuted = muted;
    },
    async device(id) {
      await room?.switchActiveDevice("audioinput", id);
    },
    disconnect,
  };
}

/// Serializes microphone toggles: each click flips the last requested state, so
/// clicks made while the SDK call is pending cannot cancel each other out.
export function createMuteToggle({ mute, onChange, onError }) {
  let applied = false;
  let wanted = false;
  let queue = Promise.resolve();
  let latest = 0;
  return () => {
    const next = !wanted;
    const mine = ++latest;
    wanted = next;
    queue = queue
      .then(() => mute(next))
      .then(() => {
        applied = next;
        onChange(next);
      })
      .catch((failure) => {
        // Later clicks were counted from this one; only the latest may undo it.
        if (mine === latest) wanted = applied;
        onError(failure);
      });
    return queue;
  };
}
