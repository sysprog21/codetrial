/// The audio elements a page attached for remote tracks, kept per track. The
/// vendored SDK detaches a track before it announces the unsubscription
/// (RemoteTrackPublication.setTrack runs detach() and then emits), on an
/// unsubscribe and on a disconnect alike, so by the time a TrackUnsubscribed
/// handler runs, track.detach() names no elements. This map is what still
/// knows which element to take off the page.
export function createRemoteAudio() {
  const elements = new Map();
  const drop = (track) => {
    const element = elements.get(track);
    if (!element) return;
    elements.delete(track);
    // A no-op after the SDK's own detach; before it (a reconnect, a page
    // leaving) it stops the track feeding an element nobody will play.
    track.detach?.(element);
    element.remove();
  };
  return {
    has: (track) => elements.has(track),
    keep(track, element) {
      elements.set(track, element);
    },
    drop,
    clear() {
      for (const track of [...elements.keys()]) drop(track);
    },
    elements: () => [...elements.values()],
  };
}
