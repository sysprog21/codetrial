//! What a retention sweep does with a recording whose deletion reason it cannot
//! read.

use std::sync::Arc;

use codetrial::recording::{RecordingState, sweep_recordings};

use crate::failure::{FakeDelivery, deliver, transferring};
use crate::lifecycle::{harness, state_of};

/// The tombstone keeps its reason for good, so a reason that cannot be read
/// must not be written down as the deadline: the row stays due, media and all,
/// and a later sweep records what was asked for.
#[tokio::test]
async fn a_recording_whose_reason_cannot_be_read_stays_due() {
    let (scratch, accounts, _provider, _clock, recorder) = harness("unreadable-reason");
    let delivery = Arc::new(FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    deliver(&accounts, &recorder, delivery.as_ref(), &recording)
        .await
        .unwrap();
    scratch.run(
        "UPDATE recordings SET expires_at = 1, deleted_by = x'ff' WHERE id = ?1",
        [&recording.id],
    );
    let recorder = codetrial::recording::Recorder {
        delivery: Some(Arc::<FakeDelivery>::clone(&delivery)),
        ..recorder
    };

    let outcome = sweep_recordings(&accounts, &recorder).await;
    assert_eq!((outcome.failed, outcome.deleted), (1, 0));
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert!(delivery.calls().iter().all(|call| !call.contains("delete")));

    scratch.run(
        "UPDATE recordings SET deleted_by = 'operator' WHERE id = ?1",
        [&recording.id],
    );
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    let reason: String = scratch.cell(
        "SELECT deleted_by FROM recordings WHERE id = ?1",
        [&recording.id],
    );
    assert_eq!(reason, "operator");
}
