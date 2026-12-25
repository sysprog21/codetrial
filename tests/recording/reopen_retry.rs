//! An operator's retry of a failed delivery, and what the worker keeps of it
//! when the database does not answer.

use codetrial::recording::{
    Clock, DELIVERY_BACKOFF_SECONDS, DELIVERY_CLAIM_SECONDS, RecordingState, enqueue_delivery,
    run_delivery_queue,
};

use crate::failure::{FakeDelivery, transferring};
use crate::lifecycle::{harness, state_of};

/// A retry whose reopening the database fails to write keeps its queue row.
///
/// The failed row has not moved, and reading that as a refusal released the
/// claim, which deletes the queue row: the operator's retry was gone with no
/// line saying so. A database that fails to answer leaves the claim to expire,
/// so a later pass tries the retry again.
#[tokio::test]
async fn a_retry_the_database_fails_to_reopen_is_kept() {
    let (scratch, accounts, _provider, clock, recorder) = harness("reopen-write-fails");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);

    *delivery.refuse_share.lock().unwrap() = false;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    scratch
        .open()
        .execute_batch(
            "CREATE TRIGGER refuse_reopen BEFORE UPDATE OF state ON recordings
             WHEN NEW.state = 'transferring'
             BEGIN SELECT RAISE(ABORT, 'the test refuses the reopen'); END;",
        )
        .unwrap();
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    let queued = || -> i64 {
        scratch
            .open()
            .query_row(
                "SELECT COUNT(*) FROM delivery_queue WHERE recording_id = ?1",
                [&recording.id],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(queued(), 1, "the retry is still queued");
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);

    scratch
        .open()
        .execute_batch("DROP TRIGGER refuse_reopen;")
        .unwrap();
    clock.advance(DELIVERY_CLAIM_SECONDS + 1);
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
}
