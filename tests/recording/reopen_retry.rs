//! An operator's retry of a failed delivery, and what the worker keeps of it
//! when the database does not answer.

use std::sync::Arc;

use codetrial::recording::{
    Clock, DELIVERY_BACKOFF_SECONDS, DELIVERY_CLAIM_SECONDS, DeliveryOutcome, RecordingState,
    enqueue_delivery, recording_summary, run_delivery_queue, sweep_recordings,
};

use crate::failure::{FakeDelivery, exhaust, transferring};
use crate::lifecycle::{harness, state_of};

#[tokio::test]
async fn retry_on_each_side_of_operator_deletion() {
    retry_operator_expiry("reopen-expired", false).await;
}

#[tokio::test]
async fn retry_after_a_failed_sweep_and_after_deletion() {
    retry_operator_expiry("reopen-cleanup-failed", true).await;
}

async fn retry_operator_expiry(label: &str, fail_first: bool) {
    let (scratch, accounts, _, clock, mut recorder) = harness(label);
    let recording = transferring(&accounts, &recorder).await;
    let delivery = Arc::new(FakeDelivery::default());
    *delivery.refuse_share.lock().unwrap() = true;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    exhaust(&accounts, &recorder, &delivery, &clock).await;
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));

    scratch.batch("UPDATE recordings SET expires_at = 1000, deleted_by = 'operator'");
    let retry = async |expected| {
        let before = delivery.calls();
        enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
        run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
        let queued: i64 = scratch.cell("SELECT COUNT(*) FROM delivery_queue", []);
        assert_eq!(queued, 0);
        assert_eq!(delivery.calls(), before);
        assert_eq!(state_of(&accounts, &recording.id), expected);
    };
    if fail_first {
        *delivery.refuse_delete.lock().unwrap() = true;
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
        let summary = recording_summary(&accounts, &recording.id, recording.account_id)
            .unwrap()
            .unwrap();
        assert_eq!(summary.error.as_deref(), Some("drive_failed"));
        assert_eq!(summary.delete_error.as_deref(), Some("cleanup_failed"));
        retry(RecordingState::CleanupFailed).await;
        *delivery.refuse_delete.lock().unwrap() = false;
        scratch.batch(
            "CREATE TRIGGER refuse_tombstone BEFORE UPDATE OF state ON recordings
             WHEN NEW.state = 'deleted' BEGIN SELECT RAISE(ABORT, 'unavailable'); END",
        );
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
        let row = super::recorded(&accounts, &recording.id);
        assert_eq!(row.error.as_deref(), Some("drive_failed"));
        assert_eq!(row.delete_error.as_deref(), Some("tombstone_failed"));
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
        scratch.batch("DROP TRIGGER refuse_tombstone");
        *delivery.refuse_object_delete.lock().unwrap() = true;
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
        let row = super::recorded(&accounts, &recording.id);
        assert_eq!(row.delete_error.as_deref(), Some("tombstone_failed"));
        *delivery.refuse_object_delete.lock().unwrap() = false;
    } else {
        retry(RecordingState::Failed).await;
    }
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    retry(RecordingState::Deleted).await;
    scratch.batch(super::WITHDRAWAL);
    retry(RecordingState::Deleted).await;
}

#[tokio::test]
async fn the_queue_delete_aborts() {
    refuse_queue_delete("refusal-abort", false).await;
}

#[tokio::test]
async fn a_refusal_waits_for_the_queue_delete() {
    refuse_queue_delete("refusal-delete", true).await;
}

async fn refuse_queue_delete(label: &str, reclaim: bool) {
    let (scratch, accounts, _, clock, recorder) = harness(label);
    let recording = transferring(&accounts, &recorder).await;
    scratch.batch(
        "UPDATE recordings SET state = 'failed', error = 'drive_failed',
             expires_at = 1000, deleted_by = 'operator';
         CREATE TRIGGER refuse_delete BEFORE DELETE ON delivery_queue
             BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END;",
    );
    let delivery = FakeDelivery::default();
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    let queued = || -> i64 { scratch.cell("SELECT COUNT(*) FROM delivery_queue", []) };
    assert_eq!(queued(), 1);
    assert!(delivery.calls().is_empty());
    if !reclaim {
        return;
    }
    scratch.batch("DROP TRIGGER refuse_delete");
    clock.advance(DELIVERY_CLAIM_SECONDS + 1);
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(queued(), 0);
    assert!(delivery.calls().is_empty());
}

#[test]
fn only_a_committed_refusal_by_the_current_worker_is_audited() {
    for (child, expected) in [
        ("reopen_retry::the_queue_delete_aborts", 0),
        ("reopen_retry::a_refusal_waits_for_the_queue_delete", 1),
        ("a_superseded_claim_cannot_reopen_a_delivery", 1),
    ] {
        let (lines, stderr) = super::audit_lines(child);
        if expected == 0 {
            assert!(stderr.contains("queue unavailable"), "{stderr}");
        }
        let count = lines
            .iter()
            .filter(|line| line["event"] == "recording_delivery_reopen_refused")
            .count();
        assert_eq!(count, expected, "{child}: {stderr}");
    }
}

#[test]
fn operator_expiry_audits_each_refusal_once() {
    assert_refusals("reopen_retry::retry_on_each_side_of_operator_deletion", &[]);
    assert_refusals(
        "reopen_retry::retry_after_a_failed_sweep_and_after_deletion",
        &["cleanup_failed", "tombstone_failed"],
    );
}

fn assert_refusals(child: &str, failures: &[&str]) {
    let (lines, _) = super::audit_lines(child);
    let cleanup: Vec<_> = lines
        .iter()
        .filter(|line| line["event"] == "recording_cleanup_failed")
        .map(|line| line["reason"].as_str().unwrap())
        .collect();
    assert_eq!(cleanup, failures);
    let refused = "recording_delivery_reopen_refused";
    let events: Vec<_> = lines
        .iter()
        .filter_map(|line| {
            let event = line["event"].as_str()?;
            match event {
                "recording_delivery_reopen_refused" => {
                    assert_eq!(line["reason"], "drive_failed");
                    assert_eq!(line["by"], "operator");
                }
                "recording_deleted" | "recording_delivery_reopened" => {}
                _ => return None,
            }
            Some(event)
        })
        .collect();
    assert_eq!(events, [refused, "recording_deleted", refused, refused]);
}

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
    exhaust(&accounts, &recorder, &delivery, &clock).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);

    *delivery.refuse_share.lock().unwrap() = false;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    scratch.batch(
        "CREATE TRIGGER refuse_reopen BEFORE UPDATE OF state ON recordings
             WHEN NEW.state = 'transferring'
             BEGIN SELECT RAISE(ABORT, 'the test refuses the reopen'); END;",
    );
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    let queued = || -> i64 {
        scratch.cell(
            "SELECT COUNT(*) FROM delivery_queue WHERE recording_id = ?1",
            [&recording.id],
        )
    };
    assert_eq!(queued(), 1, "the retry is still queued");
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);

    scratch.batch("DROP TRIGGER refuse_reopen;");
    clock.advance(DELIVERY_CLAIM_SECONDS + 1);
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
}

/// A failure the database refused to write is counted nowhere, so its own line
/// is all that says the last attempt was spent.
#[test]
fn a_failure_that_was_not_written_is_logged() {
    let (_, stderr) =
        super::audit_lines("reopen_retry::a_failure_that_was_not_written_is_not_counted");
    assert!(
        stderr.contains("WARNING: a failed delivery could not be written down: no"),
        "{stderr}"
    );
}

/// A pass counts the recordings it failed, not the ones it gave up on
/// and could not write down.
#[tokio::test]
async fn a_failure_that_was_not_written_is_not_counted() {
    let (scratch, accounts, _provider, clock, recorder) = harness("transfer-unwritten");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_transfer.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    scratch.batch(
        "CREATE TRIGGER unwritable BEFORE UPDATE ON recordings
         WHEN NEW.state = 'failed' BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery).await,
        DeliveryOutcome::default()
    );
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
}

#[tokio::test]
async fn retry_with_other_refusals() {
    let (scratch, accounts, _, clock, recorder) = harness("reopen-other");
    let recording = transferring(&accounts, &recorder).await;
    let delivery = FakeDelivery::default();
    let retry = async |expected| {
        enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        let queued: i64 = scratch.cell("SELECT COUNT(*) FROM delivery_queue", []);
        assert_eq!(queued, 0);
        assert_eq!(state_of(&accounts, &recording.id), expected);
    };
    scratch.batch(
        "UPDATE recordings SET state = 'failed', error = 'egress_failed',
             expires_at = 1000, deleted_by = 'operator'",
    );
    retry(RecordingState::Failed).await;
    scratch.batch("UPDATE recordings SET error = 'drive_failed', deleted_by = NULL");
    retry(RecordingState::Failed).await;
    scratch.batch(
        "UPDATE recordings SET state = 'cleanup_failed', error = 'cleanup_failed',
             expires_at = 1000, deleted_by = 'operator'",
    );
    retry(RecordingState::CleanupFailed).await;
    assert!(delivery.calls().is_empty());
    scratch.batch(
        "UPDATE recordings SET state = 'failed', error = 'drive_failed',
             expires_at = NULL, deleted_by = NULL",
    );
    retry(RecordingState::Ready).await;
    retry(RecordingState::Ready).await;
    scratch.batch(
        "UPDATE recordings SET state = 'failed', error = 'drive_failed',
             expires_at = 1000, deleted_by = 'operator'",
    );
    scratch.batch(super::WITHDRAWAL);
    retry(RecordingState::Failed).await;
    scratch.batch("UPDATE recordings SET state = 'cleanup_failed'");
    retry(RecordingState::CleanupFailed).await;
}

#[test]
fn only_the_successful_retry_is_audited_without_operator_expiry() {
    let (lines, _) = super::audit_lines("reopen_retry::retry_with_other_refusals");
    let retries: Vec<_> = lines
        .iter()
        .filter(|line| {
            matches!(
                line["event"].as_str(),
                Some("recording_delivery_reopened" | "recording_delivery_reopen_refused")
            )
        })
        .collect();
    assert_eq!(retries.len(), 1);
    assert_eq!(retries[0]["event"], "recording_delivery_reopened");
    assert_eq!(retries[0]["reason"], "drive_failed");
}
