use std::sync::Arc;

use codetrial::recording::{
    Clock, Ingest, RETENTION_SECONDS, RecordingState, append_replay_events, parse_replay_event,
    sweep_recordings,
};
use serde_json::json;

use crate::failure::{FakeDelivery, deliver, transferring};
use crate::lifecycle::{harness, state_of};

#[tokio::test]
async fn replay_ingest_cannot_restore_deleted_content() {
    let (scratch, accounts, _provider, clock, recorder) = harness("replay-after-deletion");
    let recording = transferring(&accounts, &recorder).await;
    let delivery = Arc::new(FakeDelivery::default());
    deliver(&accounts, &recorder, delivery.as_ref(), &recording)
        .await
        .unwrap();
    let event = parse_replay_event(&json!({
        "v": 1, "kind": "transcript", "at": 1, "payload": {"text": "a learner turn"}
    }))
    .unwrap();
    let events = [event];
    let kept = || scratch.cell::<i64>("SELECT COUNT(*) FROM replay_events", []);
    assert_eq!(
        append_replay_events(&accounts, "int-1", 1, &events, clock.now()).unwrap(),
        Ingest::Stored { first: 0, last: 0 }
    );

    clock.advance(RETENTION_SECONDS + 1);
    let recorder = codetrial::recording::Recorder {
        delivery: Some(delivery),
        ..recorder
    };
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Deleted);
    assert_eq!(kept(), 0);

    let outcome = append_replay_events(&accounts, "int-1", 1, &events, clock.now()).unwrap();
    assert_eq!(outcome, Ingest::NoInterview);
    assert_eq!(kept(), 0);
}

/// A replay that hit its ceiling says its tail is missing. A smaller batch that
/// would still fit, from a second tab or a reload, would put a hole in it.
#[tokio::test]
async fn a_replay_that_hit_its_ceiling_takes_no_smaller_batch() {
    let (scratch, accounts, _provider, clock, recorder) = harness("replay-closed");
    transferring(&accounts, &recorder).await;
    scratch.run("UPDATE recordings SET quota_exceeded = 1", []);
    let event = parse_replay_event(&json!({
        "v": 1, "kind": "transcript", "at": 1, "payload": {"text": "a learner turn"}
    }))
    .unwrap();
    assert_eq!(
        append_replay_events(&accounts, "int-1", 1, &[event], clock.now()).unwrap(),
        Ingest::QuotaExceeded
    );
    assert_eq!(
        scratch.cell::<i64>("SELECT COUNT(*) FROM replay_events", []),
        0
    );
}
