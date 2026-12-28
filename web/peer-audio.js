import { createRemoteAudio } from "./remote-audio.js";

function microphoneTrack(room) {
  return room?.localParticipant.getTrackPublication?.("microphone")?.track;
}

/// The input `room` is capturing from now.
function liveInput(room) {
  const input = microphoneTrack(room)?.mediaStreamTrack;
  return input?.readyState === "live" ? input : undefined;
}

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
  // What a joining room captures from: a new room knows no earlier choice.
  let preferredDeviceId;
  // The last input known to capture, to go back to when a chosen one does not.
  let workingDeviceId;
  // The latest join, its microphone included.
  let joining = Promise.resolve();
  let microphone = Promise.resolve();
  // Settles when the room is left, which what still waits on it may never do.
  let left;
  let leave = () => {};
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
    const closing = disconnect();
    const epoch = generation;
    await closing;
    if (generation !== epoch) return null;
    const next = new sdk.Room({
      disconnectOnPageLeave: false,
      stopLocalTrackOnUnpublish: true,
      ...(preferredDeviceId && {
        audioCaptureDefaults: { deviceId: preferredDeviceId },
      }),
    });
    room = next;
    next.on(sdk.RoomEvent.TrackSubscribed, attach);
    next.on(sdk.RoomEvent.TrackUnsubscribed, attached.drop);
    next.on(sdk.RoomEvent.Disconnected, () => {
      if (room === next) {
        room = null;
        leave();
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
  // Starting capture and switching inputs must use the same capture defaults.
  function queueMicrophone(operation) {
    const next = microphone.then(operation);
    microphone = next.catch(() => {});
    return next;
  }
  const untilLeft = (operation) => Promise.race([operation, left]);
  /// Settles on the answer of the room it began in, but holds the queue only
  /// while that room is the current one: a room that was left may never answer,
  /// and a device choice for the next one would wait.
  function unmute() {
    const started = microphone.then(() => {
      const opening = setMuted(false);
      return { opening, released: untilLeft(opening.catch(() => {})) };
    });
    microphone = started.then(({ released }) => released);
    return started.then(({ opening }) => opening);
  }
  function noteWorkingInput() {
    const input = liveInput(room);
    if (input) workingDeviceId = input.getSettings().deviceId;
  }
  async function switchDevice(id) {
    let joined;
    do {
      joined = joining;
      await untilLeft(joined.catch(() => {}));
      if (joined !== joining) continue;
      const current = room;
      if (!current) break;
      const switchTo = (deviceId) =>
        untilLeft(current.switchActiveDevice("audioinput", deviceId));
      const stopped = () => current === room && !liveInput(current);
      noteWorkingInput();
      try {
        if ((await switchTo(id)) === false)
          throw new Error("That microphone could not be opened.");
      } catch (error) {
        // LiveKit may stop the original track before the requested input opens.
        if (workingDeviceId && stopped()) {
          await switchTo(workingDeviceId).catch(() => {});
          // Muted meanwhile, it opens nothing; the next unmute does.
          if (stopped() && !microphoneTrack(current)?.isMuted)
            throw new Error(
              "The microphone stopped. Choose a microphone again.",
            );
        }
        if (current === room) throw error;
      }
    } while (joined !== joining);
    // With no room, or one that dropped meanwhile, the next one opens it.
    preferredDeviceId = id;
  }
  /// Settles on the room that is current at the end. A join is waited for:
  /// until it has published a track the SDK has nothing to mute.
  async function setMuted(muted) {
    const before = joinMuted;
    joinMuted ||= muted;
    let joined;
    do {
      joined = joining;
      await untilLeft(joined.catch(() => {}));
      if (joined !== joining) {
        if (muted) continue;
        return unmute();
      }
      const current = room;
      noteWorkingInput();
      try {
        await current?.localParticipant.setMicrophoneEnabled(!muted);
      } catch (error) {
        // A room joined since then joined muted, whatever the old one said.
        if (muted && joined !== joining) continue;
        if (!muted) {
          // An input chosen while muted is first opened here, and can be open
          // though the call failed.
          const input = liveInput(current);
          if (input) input.enabled = false;
          // Going back to the last one opens nothing: the track is still muted.
          if (current === room && workingDeviceId) {
            preferredDeviceId = workingDeviceId;
            await current
              .switchActiveDevice("audioinput", workingDeviceId)
              .catch(() => {});
          }
        }
        joinMuted = before;
        throw error;
      }
      // The queue was let go with the old room, so the next one waits its turn.
      if (!muted && joined !== joining) return unmute();
    } while (joined !== joining);
    joinMuted = muted;
  }
  return {
    connect(url, token) {
      leave();
      left = new Promise((resolve) => (leave = resolve));
      joining = join(url, token);
      return joining;
    },
    mute(muted) {
      // Closing the microphone can proceed even while a device picker waits.
      return muted ? setMuted(true) : unmute();
    },
    device(id) {
      return queueMicrophone(() => switchDevice(id));
    },
    get deviceId() {
      const track = microphoneTrack(room);
      if (track && !track.isMuted) {
        return liveInput(room)?.getSettings().deviceId;
      }
      return room?.getActiveDevice?.("audioinput") ?? preferredDeviceId;
    },
    disconnect() {
      leave();
      return disconnect();
    },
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
