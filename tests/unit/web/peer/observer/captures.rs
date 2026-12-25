//! The capture of each member's published track, and the queue past the bound.

use super::*;

/// Stopped captures still drain their last chunk while a transcription is slow;
/// counted against the live ones, they left a republished track unheard. Past
/// the bound, the latest track of each member waits for a slot.
#[tokio::test]
async fn a_republished_track_is_captured_while_earlier_ones_drain() {
    let mut captures = Captures::default();
    let mut stops = Vec::new();
    let mut drains = Vec::new();
    for track in 0..MAX_CAPTURES {
        let (done, drain) = tokio::sync::oneshot::channel();
        drains.push(done);
        let started = captures.start(0, format!("track-{track}"), |stop| {
            stops.push(stop);
            futures_util::FutureExt::map(drain, drop)
        });
        assert!(started, "track {track}");
    }
    assert_eq!(captures.live.len(), 1, "one live capture a member");
    let stopped: Vec<_> = stops.iter().map(|stop| *stop.borrow()).collect();
    assert_eq!(stopped.iter().filter(|stopped| !**stopped).count(), 1);
    assert!(
        !stopped[MAX_CAPTURES - 1],
        "the newest track is the live one"
    );

    // The track already captured is not started twice, whatever the count.
    let newest = format!("track-{}", MAX_CAPTURES - 1);
    assert!(captures.start(0, newest.clone(), |_| async { unreachable!() }));
    assert!(!*stops[MAX_CAPTURES - 1].borrow());

    // An unpublish that names an earlier track ends nothing.
    captures.unpublished(0, "track-0");
    assert_eq!(captures.live.len(), 1);
    captures.unpublished(0, &newest);
    assert!(captures.live.is_empty());
    assert!(*stops[MAX_CAPTURES - 1].borrow());

    // At capacity only the latest still-subscribed track per member can start.
    let never_started = |_| async { panic!("obsolete track captured") };
    assert!(!captures.start(1, "superseded".into(), never_started));
    assert!(!captures.start(0, "unsubscribed".into(), never_started));
    let (started, running) = tokio::sync::oneshot::channel();
    assert!(
        !captures.start(1, "one-more".into(), |mut stop| async move {
            let _ = started.send(());
            let _stopped = stop.wait_for(|stopped| *stopped).await;
        })
    );
    // "superseded" is still subscribed: its replacement alone must drop it.
    captures.unpublished(0, "unsubscribed");
    assert_eq!(captures.tasks.len(), MAX_CAPTURES);
    drains.remove(0).send(()).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        captures.ended().await;
        running.await
    })
    .await
    .expect("pending track started when a slot opened")
    .unwrap();
    assert_eq!(captures.live[&1].0, "one-more");
    assert_eq!(captures.tasks.len(), MAX_CAPTURES);
    assert!(captures.pending.is_empty());
}

/// The room loop waits on `ended` beside its other events, so it must not
/// return while a capture is still running, nor at all with none, and it does
/// return once one finishes. Closing the room then hands the captures still
/// running to the drain, after telling each one to stop.
#[tokio::test]
async fn captures_report_an_ending_and_hand_over_what_still_runs() {
    let until_stopped = |mut stop: watch::Receiver<bool>| async move {
        let _stopped = stop.wait_for(|stopped| *stopped).await;
    };
    let mut captures = Captures::default();
    let soon = std::time::Duration::from_millis(50);
    assert!(
        tokio::time::timeout(soon, captures.ended()).await.is_err(),
        "no capture, no ending"
    );

    assert!(captures.start(0, "track-a".into(), until_stopped));
    assert!(
        tokio::time::timeout(soon, captures.ended()).await.is_err(),
        "a running capture has not ended"
    );
    captures.unpublished(0, "track-a");
    tokio::time::timeout(std::time::Duration::from_secs(5), captures.ended())
        .await
        .expect("a stopped capture ends");

    assert!(captures.start(1, "track-b".into(), until_stopped));
    let mut handed = captures.stop_all();
    tokio::time::timeout(std::time::Duration::from_secs(5), handed.join_next())
        .await
        .expect("the capture was told to stop")
        .expect("the running capture is handed over")
        .expect("the capture finished");
}

/// The queue keeps the latest track of each member: asking again for a track
/// already waiting builds nothing, a newer track replaces only its own
/// member's waiting one, and an unpublish drops only the track it names.
#[tokio::test]
async fn the_capture_queue_holds_each_members_latest_track() {
    let mut captures = Captures::default();
    for busy in 0..MAX_CAPTURES {
        let started = captures.start(100 + busy, format!("busy-{busy}"), |_| {
            std::future::pending::<()>()
        });
        assert!(started);
    }
    let queued = |captures: &Captures| -> Vec<(usize, String)> {
        let tracks = captures.pending.iter();
        tracks
            .map(|track| (track.slot, track.sid.clone()))
            .collect()
    };
    let waits = |_| std::future::ready(());
    assert!(!captures.start(1, "a".into(), waits));
    assert!(!captures.start(2, "b".into(), waits));
    let built_twice = |_| -> std::future::Ready<()> { panic!("a waiting track built twice") };
    assert!(!captures.start(1, "a".into(), built_twice));
    let (a, b, c) = (
        (1, "a".to_owned()),
        (2, "b".to_owned()),
        (1, "c".to_owned()),
    );
    assert_eq!(queued(&captures), [a, b.clone()]);

    assert!(!captures.start(1, "c".into(), waits));
    assert_eq!(queued(&captures), [b.clone(), c.clone()]);
    captures.unpublished(1, "a");
    assert_eq!(queued(&captures), [b.clone(), c]);
    captures.unpublished(1, "c");
    assert_eq!(queued(&captures), [b]);
}

/// A member's new track ends their old one even when it has to wait, the slot
/// that frees goes to the track that has waited longest, and a capture started
/// from the queue stops like any other.
#[tokio::test]
async fn a_freed_slot_goes_to_the_track_that_waited_longest() {
    let until_stopped = |mut stop: watch::Receiver<bool>| async move {
        let _stopped = stop.wait_for(|stopped| *stopped).await;
    };
    let mut captures = Captures::default();
    let mut replaced = None;
    for busy in 0..MAX_CAPTURES {
        let started = captures.start(100 + busy, format!("busy-{busy}"), |stop| {
            if busy == 0 {
                replaced = Some(stop.clone());
            }
            until_stopped(stop)
        });
        assert!(started);
    }
    let waiting = |captures: &Captures| -> Vec<usize> {
        captures.pending.iter().map(|track| track.slot).collect()
    };
    assert!(!captures.start(2, "b".into(), until_stopped));
    assert!(!captures.start(3, "c".into(), until_stopped));
    assert!(!captures.start(100, "fresh".into(), until_stopped));
    assert!(*replaced.expect("the first capture started").borrow());

    let soon = std::time::Duration::from_secs(5);
    tokio::time::timeout(soon, captures.ended())
        .await
        .expect("the replaced capture ends");
    assert_eq!(captures.live[&2].0, "b");
    assert_eq!(waiting(&captures), [3, 100]);

    captures.unpublished(2, "b");
    tokio::time::timeout(soon, captures.ended())
        .await
        .expect("a capture started from the queue stops");
    assert_eq!(captures.live[&3].0, "c");
    assert_eq!(waiting(&captures), [100]);
}
