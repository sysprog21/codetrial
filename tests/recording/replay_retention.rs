use std::sync::Arc;

use codetrial::recording::{
    Clock, Ingest, RETENTION_SECONDS, RecordingState, append_replay_events, deliver_recording,
    parse_replay_event, replay_events, sweep_recordings,
};
use serde_json::json;

use crate::failure::{FakeDelivery, transferring};
use crate::lifecycle::{harness, state_of};

#[tokio::test]
async fn replay_ingest_cannot_restore_deleted_content() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("replay-after-deletion");
    let recording = transferring(&accounts, &recorder).await;
    let delivery = Arc::new(FakeDelivery::default());
    deliver_recording(
        &accounts,
        &recorder,
        delivery.as_ref(),
        &recording,
        "one@example.test",
        RETENTION_SECONDS,
    )
    .await
    .unwrap();
    let event = parse_replay_event(&json!({
        "v": 1, "kind": "transcript", "at": 1, "payload": {"text": "a learner turn"}
    }))
    .unwrap();
    let events = [event];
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
    assert!(replay_events(&accounts, "int-1", 1, -1).unwrap().is_empty());

    let outcome = append_replay_events(&accounts, "int-1", 1, &events, clock.now()).unwrap();
    assert_eq!(outcome, Ingest::NoInterview);
    assert!(replay_events(&accounts, "int-1", 1, -1).unwrap().is_empty());
}
