//! A recording that has already ended, and what the provider is and is not
//! asked about it.

use codetrial::recording::{
    Clock, DELIVERY_BACKOFF_SECONDS, Failure, RETENTION_SECONDS, RecordingState, delete_recording,
    due_for_deletion, enqueue_delivery, mark_stopped, record_egress_id, recording_by_id,
    reopen_delivery, run_delivery_queue, sweep_recordings, unstopped_jobs,
};

use std::sync::Arc;
use tokio::sync::Notify;

use codetrial::recording::{
    BoxFuture, CreateFailure, DeliveryProvider, Recorder, RecordingProvider, StartEgress,
};

use crate::cleanup_script::CleanupScript;

#[path = "grant_expiry.rs"]
mod grant_expiry;
#[path = "late_create.rs"]
mod late_create;
use crate::failure::{FakeDelivery, transferring};
use crate::lifecycle::{FakeProvider, harness, start, state_of};

/// The fake provider, with something done while it is asked whether a room
/// already has a job: where a deletion lands between a retry's claim and its
/// write.
struct ActsWhenAsked {
    inner: Arc<FakeProvider>,
    act: Box<dyn Fn() + Send + Sync>,
}

impl RecordingProvider for ActsWhenAsked {
    fn start<'a>(&'a self, request: &'a StartEgress) -> BoxFuture<'a, Result<String, String>> {
        self.inner.start(request)
    }

    fn stop<'a>(
        &'a self,
        egress_id: &'a str,
        room_name: &'a str,
    ) -> BoxFuture<'a, Result<(), String>> {
        self.inner.stop(egress_id, room_name)
    }

    fn active_for_room<'a>(
        &'a self,
        room_name: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, String>> {
        (self.act)();
        self.inner.active_for_room(room_name)
    }
}

/// A recording that already ended reaches no provider at all.
///
/// The staged object is written down first and only for a `transferring`
/// row, so a delivery called after a withdrawal stops before it can make a
/// Drive copy of a recording nobody consented to keep.
#[tokio::test]
async fn failure_drive_refuses_a_recording_that_already_ended() {
    let (scratch, accounts, _provider, _clock, recorder) = harness("failure-ended");
    let recording = transferring(&accounts, &recorder).await;
    withdraw_and_fail(scratch.path());

    let delivery = FakeDelivery::default();
    assert_eq!(
        crate::failure::deliver(&accounts, &recorder, &delivery, &recording).await,
        Err(Failure::Drive)
    );
    assert_eq!(
        delivery.calls(),
        Vec::<String>::new(),
        "nothing remote happens for a recording that has ended"
    );
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
}

/// A withdrawal before the transfer leaves the staged object unnamed.
///
/// Egress writes the file at a path derived from the recording id from the
/// moment it starts, but the row learns it only when a delivery stages it.
/// Deleting by the column alone would tombstone the row and leave the video
/// in the bucket.
#[tokio::test]
async fn deleting_a_recording_that_never_staged_still_removes_its_object() {
    let (scratch, accounts, _provider, _clock, recorder) = harness("never-staged");
    let recording = transferring(&accounts, &recorder).await;
    withdraw_and_fail(scratch.path());
    let row = recording_by_id(&accounts, &recording.id).unwrap().unwrap();

    let delivery = FakeDelivery::default();
    assert!(
        delete_recording(&accounts, &recorder, &delivery, &row, "consent")
            .await
            .is_ok()
    );
    assert_eq!(
        delivery.calls(),
        ["delete_object object=codetrial/rec-1.mp4".to_string()],
        "the object the egress job writes is deleted by its derived path"
    );
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Deleted);
}

/// A job that comes back after the row was tombstoned is not recorded on it.
///
/// A withdrawal can fail a row while its start is still waiting on the
/// provider, and the retention sweep can then tombstone it, which clears the
/// room name. Writing the id on that row would send the settle step to stop the
/// job by an empty room name, so the caller has to be told the job is its own
/// to stop, with the room it started it in.
#[tokio::test]
async fn a_job_that_arrives_after_the_row_was_deleted_is_not_recorded() {
    let (scratch, accounts, _provider, _clock, recorder) = harness("egress-after-delete");
    let recording = start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'deleted', room_name = NULL, recipient_email = NULL, deleted_at = 60 WHERE id = 'rec-1'",
            [],
        )
        .unwrap();

    assert!(
        !record_egress_id(&accounts, recorder.clock.as_ref(), &recording.id, "EG_late").unwrap(),
        "the caller keeps a job the row does not name"
    );
    let named: Option<String> = scratch
        .open()
        .query_row(
            "SELECT egress_id FROM recordings WHERE id = 'rec-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(named, None);
}

/// A delivery that ran out of attempts is not kept forever.
///
/// Its Drive file, recipient address and replay stay on the row for an
/// operator to retry, but a failed row had no deadline, so nothing would ever
/// delete them. The row is due the retention window after its last failure,
/// which is also how long the operator has to retry, and a retry that fails
/// again starts the window over.
#[tokio::test]
async fn a_delivery_out_of_attempts_is_due_a_retention_window_after_it_failed() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("exhausted-deadline");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_transfer.lock().unwrap() = true;
    let exhaust = || async {
        for backoff in DELIVERY_BACKOFF_SECONDS {
            run_delivery_queue(&accounts, &recorder, &delivery).await;
            clock.advance(backoff);
        }
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);
        clock.now()
    };
    let failed_at = exhaust().await;
    assert!(due_for_deletion(&accounts, failed_at).unwrap().is_empty());
    assert!(
        due_for_deletion(&accounts, failed_at + RETENTION_SECONDS - 1)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        due_for_deletion(&accounts, failed_at + RETENTION_SECONDS)
            .unwrap()
            .len(),
        1,
        "due once the window an operator has has passed"
    );

    // The operator retries and it fails again: the window starts over.
    clock.advance(RETENTION_SECONDS / 2);
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let failed_again = exhaust().await;
    assert!(
        due_for_deletion(&accounts, failed_again + RETENTION_SECONDS - 1)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        due_for_deletion(&accounts, failed_again + RETENTION_SECONDS)
            .unwrap()
            .len(),
        1
    );
}

/// A deletion of an exhausted delivery that fails halfway is tried again.
///
/// The failed attempt moves the row to `cleanup_failed` and replaces its
/// `drive_failed` error, so a clause that matched only that error stopped
/// matching the row, and its Drive file and recipient stayed for good.
#[tokio::test]
async fn an_exhausted_delivery_whose_deletion_failed_is_due_again() {
    let (scratch, accounts, _provider, clock, recorder) = harness("exhausted-cleanup-failed");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_transfer.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    let failed_at = clock.now();

    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'cleanup_failed', error = 'cleanup_failed'
             WHERE id = ?1",
            [&recording.id],
        )
        .unwrap();
    assert_eq!(
        due_for_deletion(&accounts, failed_at + RETENTION_SECONDS)
            .unwrap()
            .len(),
        1,
        "a partial deletion resumes on the next pass"
    );
}

/// A delivery the kill switch fails after its upload is due a retention window
/// later.
///
/// The share failed, so the row was `transferring` with `drive_failed` and a
/// Drive file. The switch replaces that error with `kill_switch`, and a clause
/// keyed on `drive_failed` stopped matching the row, so its Drive file,
/// recipient and replay stayed for good.
#[tokio::test]
async fn a_delivery_killed_after_its_upload_is_due_a_retention_window_later() {
    let (_scratch, accounts, _provider, clock, mut recorder) = harness("killed-after-upload");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    let uploaded = recording_by_id(&accounts, &recording.id).unwrap().unwrap();
    assert_eq!(uploaded.state, RecordingState::Transferring);
    assert_eq!(uploaded.error.as_deref(), Some(Failure::Drive.as_str()));

    recorder.config.kill_switch = true;
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    let killed = recording_by_id(&accounts, &recording.id).unwrap().unwrap();
    assert_eq!(killed.state, RecordingState::Failed);
    assert_eq!(killed.error.as_deref(), Some(Failure::KillSwitch.as_str()));

    let killed_at = clock.now();
    assert!(
        due_for_deletion(&accounts, killed_at + RETENTION_SECONDS - 1)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        due_for_deletion(&accounts, killed_at + RETENTION_SECONDS)
            .unwrap()
            .len(),
        1,
        "the Drive file the upload left is deleted once the window has passed"
    );
}

/// The operator's cleanup listing names the rows the sweeper would take.
///
/// The script restates the sweeper's rule in SQL, and a copy that missed the
/// failed delivery holding a Drive file told an operator nothing was due while
/// the sweeper was about to delete that file.
#[tokio::test]
async fn the_cleanup_script_lists_what_the_sweeper_takes() {
    let Some(script) = CleanupScript::find() else {
        return;
    };
    let (scratch, accounts, _provider, clock, mut recorder) = harness("cleanup-script-rule");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    recorder.config.kill_switch = true;
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);

    let listed = |now: i64| {
        let out = script.run(scratch.path(), &["--now", &now.to_string()]);
        assert!(out.status.success(), "{out:?}");
        let due: Vec<String> = due_for_deletion(&accounts, now)
            .unwrap()
            .into_iter()
            .map(|row| row.id)
            .collect();
        (String::from_utf8_lossy(&out.stdout).trim().to_string(), due)
    };
    let killed_at = clock.now();
    let (early, due) = listed(killed_at + RETENTION_SECONDS - 1);
    assert_eq!(
        (early.as_str(), due.len()),
        ("nothing is due for deletion", 0)
    );
    let (late, due) = listed(killed_at + RETENTION_SECONDS);
    assert_eq!(due, [recording.id.as_str()]);
    assert_eq!(
        late, recording.id,
        "the killed delivery's Drive file is due"
    );

    // A deletion that failed halfway is due on its own, with no deadline.
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'cleanup_failed', error = 'cleanup_failed'
             WHERE id = ?1",
            [&recording.id],
        )
        .unwrap();
    let (resumed, due) = listed(killed_at);
    assert_eq!(due, [recording.id.as_str()]);
    assert_eq!(resumed, recording.id, "a partial deletion resumes");
}

/// A retention pass that read a row as due leaves it alone once a retry has
/// reopened it.
///
/// The sweeper and the delivery worker run side by side. A retry queued for an
/// exhausted delivery whose window had passed, by an operator or by a queue row
/// a crash left behind across a restart, reopened the row while the pass was
/// working through the list it had already read, and the pass then deleted the
/// Drive file the retry was sharing and tombstoned a `transferring` row.
#[tokio::test]
async fn a_delivery_reopened_after_the_due_read_keeps_its_drive_file() {
    let (scratch, accounts, _provider, clock, recorder) = harness("reopened-after-due");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    clock.advance(RETENTION_SECONDS);
    let due = due_for_deletion(&accounts, clock.now()).unwrap();
    assert_eq!(due.len(), 1, "the exhausted delivery is due");

    let reopened = reopen_delivery(&accounts, clock.as_ref(), &recording.id).unwrap();
    assert!(reopened.is_some(), "the retry reopens it first");
    let before = delivery.calls().len();
    let outcome = delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry").await;
    assert_eq!(outcome, Ok(RecordingState::Transferring), "not this pass's");
    assert!(
        delivery.calls()[before..].is_empty(),
        "nothing is deleted under a delivery: {:?}",
        &delivery.calls()[before..]
    );
    let file: Option<String> = scratch
        .open()
        .query_row(
            "SELECT drive_file_id FROM recordings WHERE id = ?1",
            [&recording.id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(file.is_some(), "the retry still has its file");
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
}

/// A retention pass that read a row as due leaves it alone once a retry has
/// delivered it, even though the row is back in a state retention deletes from.
#[tokio::test]
async fn a_delivery_redelivered_after_the_due_read_is_not_deleted() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("redelivered-after-due");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    clock.advance(RETENTION_SECONDS);
    let due = due_for_deletion(&accounts, clock.now()).unwrap();
    assert_eq!(due.len(), 1, "the exhausted delivery is due");

    *delivery.refuse_share.lock().unwrap() = false;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);

    let before = delivery.calls().len();
    let outcome = delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry").await;
    assert_eq!(outcome, Ok(RecordingState::Ready), "not this pass's");
    assert!(
        delivery.calls()[before..].is_empty(),
        "nothing is deleted from a fresh delivery: {:?}",
        &delivery.calls()[before..]
    );
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
}

/// A retry that lands while a retention pass is deleting the row is refused.
#[tokio::test]
async fn a_delivery_being_deleted_is_not_reopened() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("deleting-not-reopened");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_share.lock().unwrap() = true;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        run_delivery_queue(&accounts, &recorder, &delivery).await;
        clock.advance(backoff);
    }
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    clock.advance(RETENTION_SECONDS);
    let due = due_for_deletion(&accounts, clock.now()).unwrap();

    let reopened = Arc::new(std::sync::Mutex::new(None));
    *delivery.on_delete_file.lock().unwrap() = Some(Box::new({
        let (accounts, clock) = (Arc::clone(&accounts), Arc::clone(&clock));
        let (id, reopened) = (recording.id.clone(), Arc::clone(&reopened));
        move || {
            let row = reopen_delivery(&accounts, clock.as_ref(), &id).unwrap();
            *reopened.lock().unwrap() = Some(row.is_some());
        }
    }));
    assert_eq!(
        delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry").await,
        Ok(RecordingState::Deleted)
    );
    assert_eq!(
        *reopened.lock().unwrap(),
        Some(false),
        "a row whose media is being deleted is not delivered again"
    );
}

/// A job adopted for a row that was deleted in the meantime is stopped.
///
/// The row no longer names the job and the tombstone gave up the room, so
/// nothing else can find it: the retry is the only one that can stop it.
#[tokio::test]
async fn an_adopted_job_is_stopped_when_its_row_was_deleted() {
    let (scratch, accounts, provider, clock, recorder) = harness("adopt-deleted");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_orphan".to_string());
    let path = scratch.path().to_path_buf();
    let recorder = Recorder {
        provider: Arc::new(ActsWhenAsked {
            inner: Arc::clone(&provider),
            act: Box::new(move || {
                rusqlite::Connection::open(&path)
                    .unwrap()
                    .execute(
                        "UPDATE recordings SET state = 'deleted', room_name = NULL, \
                         recipient_email = NULL, deleted_at = 60 WHERE id = 'rec-1'",
                        [],
                    )
                    .unwrap();
            }),
        }),
        clock: Arc::clone(&recorder.clock),
        config: recorder.config.clone(),
        delivery: None,
    };

    clock.advance(60);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.retried, 0);
    let stops = provider.stops();
    assert_eq!(
        stops.len(),
        1,
        "the job nothing names is stopped: {stops:?}"
    );
    assert!(stops[0].starts_with("EG_orphan@"), "{stops:?}");
}

/// A claim whose write did not commit is not a claim.
///
/// The claim is one `UPDATE ... RETURNING`, and its row comes back before the
/// write is committed. A commit that then fails rolls the claim back, and a
/// deletion that went on regardless would delete the media under a row that a
/// retry is still free to reopen. A deferred foreign key stands in for any
/// failure at commit: it is checked there and nowhere earlier.
#[tokio::test]
async fn a_claim_that_did_not_commit_deletes_nothing() {
    let (scratch, accounts, _provider, _clock, recorder) = harness("claim-not-committed");
    let recording = transferring(&accounts, &recorder).await;
    scratch
        .open()
        .execute_batch(
            "
            UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE id = 'rec-1';
            CREATE TABLE claim_parent (id INTEGER PRIMARY KEY);
            CREATE TABLE claim_child (
                parent INTEGER REFERENCES claim_parent (id) DEFERRABLE INITIALLY DEFERRED
            );
            CREATE TRIGGER claim_fails_at_commit AFTER UPDATE OF expires_at ON recordings
            BEGIN INSERT INTO claim_child (parent) VALUES (1); END;
            ",
        )
        .unwrap();
    let row = recording_by_id(&accounts, &recording.id).unwrap().unwrap();

    let delivery = FakeDelivery::default();
    let outcome = delete_recording(&accounts, &recorder, &delivery, &row, "consent").await;
    assert!(outcome.is_err(), "{outcome:?}");
    assert_eq!(
        delivery.calls(),
        Vec::<String>::new(),
        "nothing is deleted under a claim that rolled back"
    );
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
}

/// A job a pending start names while its row is being deleted keeps the room
/// that stops it.
///
/// A withdrawal fails a recording whose start is still waiting on the provider,
/// with no job named yet, so retention takes the row at once. The start can
/// come back between the claim and the tombstone and name its job on the row,
/// and if stopping that job then fails, a tombstone would clear the room name
/// the orphan sweep stops it by. The row waits for the sweep instead, and the
/// next pass deletes what the job wrote in the meantime.
#[tokio::test]
async fn a_job_named_during_a_deletion_keeps_its_room() {
    let (scratch, accounts, _provider, clock, recorder) = harness("job-during-delete");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    withdraw_and_fail(scratch.path());
    let due = due_for_deletion(&accounts, clock.now()).unwrap();

    let starting = FakeDelivery::default();
    *starting.on_delete_object.lock().unwrap() = Some(Box::new({
        let (accounts, clock) = (Arc::clone(&accounts), Arc::clone(&clock));
        move || {
            assert!(
                record_egress_id(&accounts, clock.as_ref(), "rec-1", "EG_late").unwrap(),
                "the row is not tombstoned yet, so it names the job"
            );
        }
    }));
    let outcome = delete_recording(&accounts, &recorder, &starting, &due[0], "consent").await;
    assert_ne!(outcome, Ok(RecordingState::Deleted));
    let orphans: Vec<String> = unstopped_jobs(&accounts)
        .unwrap()
        .into_iter()
        .map(|row| row.id)
        .collect();
    assert_eq!(
        orphans,
        ["rec-1"],
        "the orphan sweep can still stop the job"
    );

    mark_stopped(&accounts, clock.as_ref(), "rec-1").unwrap();
    let due = due_for_deletion(&accounts, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    assert_eq!(
        delete_recording(&accounts, &recorder, &delivery, &due[0], "consent").await,
        Ok(RecordingState::Deleted)
    );
    assert_eq!(
        delivery.calls(),
        ["delete_object object=codetrial/rec-1.mp4".to_string()],
        "what the job wrote after the first pass is deleted by the next"
    );
}

/// A Drive file whose id was never written down is still deleted.
///
/// Drive can finish an upload and the process die before the row learns the
/// file id. Without the kill switch the next attempt's duplicate search finds
/// that file and carries on; with it the row is failed, nothing retries it,
/// and only a search by the recording id can reach the file. The staged object
/// on the row is what says a delivery got that far.
#[tokio::test]
async fn a_delivery_killed_before_its_file_id_was_written_deletes_the_file() {
    let (scratch, accounts, _provider, clock, mut recorder) = harness("killed-before-file-id");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    scratch
        .open()
        .execute(
            "UPDATE recordings SET gcs_object = 'codetrial/rec-1.mp4' WHERE id = 'rec-1'",
            [],
        )
        .unwrap();
    recorder.config.kill_switch = true;
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    let killed = recording_by_id(&accounts, &recording.id).unwrap().unwrap();
    assert_eq!(killed.error.as_deref(), Some(Failure::KillSwitch.as_str()));

    let killed_at = clock.now();
    assert!(
        due_for_deletion(&accounts, killed_at + RETENTION_SECONDS - 1)
            .unwrap()
            .is_empty()
    );
    let due = due_for_deletion(&accounts, killed_at + RETENTION_SECONDS).unwrap();
    assert_eq!(due.len(), 1, "the upload may have left a file");

    // A search that fails is a deletion that failed, not a file that is not
    // there. The staged object is still deleted, since it is candidate media
    // and an outage in the search is no reason to keep it, but the row keeps
    // naming it: that column is what says a search is still owed.
    let delivery = FakeDelivery::default();
    *delivery.drive_holds.lock().unwrap() = Some(Err("the search was refused".to_string()));
    assert_eq!(
        delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry").await,
        Err("find_file: the search was refused".to_string())
    );
    assert_eq!(
        delivery.calls(),
        [
            "find_file rec-1",
            "delete_object object=codetrial/rec-1.mp4"
        ]
    );
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::CleanupFailed);
    let object: Option<String> = scratch
        .open()
        .query_row(
            "SELECT gcs_object FROM recordings WHERE id = 'rec-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(object.as_deref(), Some("codetrial/rec-1.mp4"));

    *delivery.drive_holds.lock().unwrap() = Some(Ok("drive-file-1".to_string()));
    let due = due_for_deletion(&accounts, killed_at + RETENTION_SECONDS).unwrap();
    assert_eq!(
        delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry").await,
        Ok(RecordingState::Deleted)
    );
    assert_eq!(
        delivery.calls(),
        [
            "find_file rec-1",
            "delete_object object=codetrial/rec-1.mp4",
            "find_file rec-1",
            "delete_file file=drive-file-1",
            "delete_object object=codetrial/rec-1.mp4",
        ]
    );
}

#[tokio::test]
async fn consent_withdrawn_before_the_final_put_commits_still_removes_the_file() {
    let (scratch, accounts, _provider, clock, mut recorder) = harness("withdrawal-final-put");
    let recording = transferring(&accounts, &recorder).await;
    let delivery = Arc::new(FakeDelivery::default());
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let sent = Arc::new(Notify::new());
    *delivery.on_transfer.lock().unwrap() = Some(Box::new({
        let sent = Arc::clone(&sent);
        move || {
            sent.notify_one();
            Box::pin(std::future::pending())
        }
    }));

    // A delivery that ends without reaching its upload fails here, rather than
    // leaving the withdrawal waiting for a request that never comes.
    let finished = Notify::new();
    let worker = async {
        run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
        finished.notify_one();
    };
    let withdrawal = async {
        tokio::select! {
            () = sent.notified() => {}
            () = finished.notified() => panic!("the delivery ended before its final upload"),
        }
        withdraw_and_fail(scratch.path());
        assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
        assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Deleted);
        assert_eq!(
            delivery.calls(),
            [
                "find_file rec-1",
                "transfer",
                "delete_file file=drive-file-1",
                "delete_object object=codetrial/rec-1.mp4"
            ],
            "retention deletes the file the final request targets, before the upload can finish"
        );
        tokio::time::pause();
        tokio::time::advance(std::time::Duration::from_mins(31)).await;
    };
    tokio::join!(worker, withdrawal);
    assert!(!delivery.calls().contains(&"share".to_string()));
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 0);
}

/// A row that sent a Drive create and never learned its answer waits for that
/// file before it searches, and the wait is the row's own: no queue row holds
/// it, and releasing one does not end it. The staged object goes on the pass
/// that starts the wait, and the passes after it ask the provider nothing.
#[tokio::test]
async fn an_unrecorded_file_is_searched_for_once_its_create_settles() {
    let (scratch, accounts, _provider, clock, mut recorder) = harness("unnamed-drive-file");
    transferring(&accounts, &recorder).await;
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn',
            gcs_object = 'codetrial/rec-1.mp4', drive_create_sent_at = ?1 WHERE id = 'rec-1'",
            [clock.now()],
        )
        .unwrap();

    let delivery = Arc::new(FakeDelivery::default());
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    for _ in 0..2 {
        assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 0);
        assert_eq!(
            delivery.calls(),
            ["delete_object object=codetrial/rec-1.mp4"]
        );
        clock.advance(60);
    }

    *delivery.drive_holds.lock().unwrap() = Some(Ok("drive-file-1".to_string()));
    clock.advance(codetrial::recording::DELIVERY_CLAIM_SECONDS);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    assert_eq!(
        delivery.calls()[1..],
        [
            "find_file rec-1",
            "delete_file file=drive-file-1",
            "delete_object object=codetrial/rec-1.mp4"
        ]
    );
}

#[tokio::test]
async fn the_loser_of_a_file_reservation_keeps_the_winners_file() {
    let attempt = attempt("", |path| {
        let delivery = Scripted::default();
        *delivery.inner.on_create_file.lock().unwrap() = Some(Box::new(move || {
            rusqlite::Connection::open(&path)
                .unwrap()
                .execute(
                    "UPDATE recordings SET drive_file_id = 'drive-file-1', drive_upload_pending = 1
                     WHERE id = 'rec-1'",
                    [],
                )
                .unwrap();
        }));
        delivery
    })
    .await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(attempt.calls, ["find_file rec-1"]);
    assert_eq!(
        (attempt.drive_file_id.as_deref(), attempt.upload_pending),
        (Some("drive-file-1"), true),
        "the winner's reservation stays on the row"
    );
}

#[tokio::test]
async fn a_failed_media_update_retries_the_reserved_file() {
    let (scratch, accounts, _provider, clock, recorder) = harness("retry-reserved-file");
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let delivery = FakeDelivery::default();
    *delivery.refuse_transfer.lock().unwrap() = true;
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery)
            .await
            .retrying,
        1
    );
    let handle = || {
        scratch
            .open()
            .query_row(
                "SELECT drive_file_id, drive_upload_pending FROM recordings WHERE id = 'rec-1'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
            )
            .unwrap()
    };
    assert_eq!(handle(), ("drive-file-1".to_string(), true));

    *delivery.refuse_transfer.lock().unwrap() = false;
    let prepared_again = Arc::new(std::sync::atomic::AtomicBool::new(false));
    *delivery.on_create_file.lock().unwrap() = Some(Box::new({
        let prepared_again = Arc::clone(&prepared_again);
        move || prepared_again.store(true, std::sync::atomic::Ordering::Relaxed)
    }));
    clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery)
            .await
            .delivered,
        1
    );
    assert_eq!(
        delivery.calls(),
        ["find_file rec-1", "transfer", "transfer", "share"]
    );
    assert!(!prepared_again.load(std::sync::atomic::Ordering::Relaxed));
    assert_eq!(handle(), ("drive-file-1".to_string(), false));
}

#[tokio::test]
async fn a_withdrawn_failed_delivery_cannot_reopen() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("withdrawal-before-retry");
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
    assert!(
        codetrial::accounts::interviews::withdraw_consent(
            &accounts,
            &recording.interview_id,
            recording.account_id,
            clock.now(),
        )
        .unwrap()
    );
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    let before = delivery.calls();
    *delivery.refuse_share.lock().unwrap() = false;
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(delivery.calls(), before);
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);
}

#[tokio::test]
async fn a_withdrawal_between_the_permission_and_ready_writes_stops_delivery() {
    let attempt = attempt(&withdraw_on("drive_permission_id", "IS NOT NULL"), plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_ne!(attempt.state, RecordingState::Ready);
    assert!(attempt.calls.contains(
        &"revoke_and_delete file=- permission=permission-1 on=drive-file-1 object=-".to_string()
    ));
}

/// A deletion that waits for a Drive create says so in the audit.
///
/// The contract promises a withdrawal deletes immediately, and the sweep counts
/// a deferral as nothing at all, so without this line an operator could not
/// tell a deletion that is waiting from one that never ran.
#[test]
fn a_deletion_that_waits_for_a_create_is_audited() {
    let (events, stderr) =
        audit_lines("an_unrecorded_file_is_searched_for_once_its_create_settles");
    let names: Vec<&str> = events
        .iter()
        .filter_map(|line| line["event"].as_str())
        .collect();
    assert_eq!(
        names,
        ["recording_deletion_deferred", "recording_deleted"],
        "{stderr}"
    );
    assert_eq!(events[0]["reason"], "drive_create_unsettled", "{stderr}");
    assert_eq!(events[0]["by"], events[1]["by"], "{stderr}");
}

/// A delivery that loses its row deletes the file it reserved and forgets it.
///
/// The row named that file as an upload still pending, and the check on the
/// table refuses a pending upload with no file, so the handle and the flag
/// have to be cleared in one write or neither is.
#[tokio::test]
async fn a_lost_delivery_forgets_the_file_it_deleted() {
    let attempt = attempt("", |path| {
        let delivery = Scripted::default();
        *delivery.inner.preempt.lock().unwrap() = Some(path);
        delivery
    })
    .await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        attempt.calls,
        [
            "find_file rec-1",
            "transfer",
            "revoke_and_delete file=drive-file-1 permission=- on=- object=codetrial/rec-1.mp4"
        ]
    );
    assert_eq!(
        (
            attempt.drive_file_id,
            attempt.permission_id,
            attempt.upload_pending
        ),
        (None, None, false),
        "the deleted file is forgotten"
    );
}

/// The fake Drive, with its file creation refused or a lost delivery's
/// cleanup slowed down: the things the shared fake cannot be told to do.
/// `refuse_create` fails the create itself with that failure.
#[derive(Default)]
struct Scripted {
    inner: FakeDelivery,
    refuse_create: Option<CreateFailure>,
    slow_cleanup: Option<std::time::Duration>,
}

impl DeliveryProvider for Scripted {
    fn create_file<'a>(
        &'a self,
        filename: &'a str,
        recording_id: &'a str,
    ) -> BoxFuture<'a, Result<String, CreateFailure>> {
        if let Some(failure) = self.refuse_create.clone() {
            return Box::pin(async { Err(failure) });
        }
        self.inner.create_file(filename, recording_id)
    }

    fn transfer<'a>(
        &'a self,
        gcs_object: &'a str,
        drive_file_id: &'a str,
    ) -> BoxFuture<'a, Result<(), String>> {
        self.inner.transfer(gcs_object, drive_file_id)
    }

    fn share<'a>(
        &'a self,
        drive_file_id: &'a str,
        recipient_email: &'a str,
        expires_at: i64,
    ) -> BoxFuture<'a, Result<String, String>> {
        self.inner.share(drive_file_id, recipient_email, expires_at)
    }

    fn extend_permission<'a>(
        &'a self,
        drive_file_id: &'a str,
        permission_id: &'a str,
        expires_at: i64,
    ) -> BoxFuture<'a, Result<(), String>> {
        self.inner
            .extend_permission(drive_file_id, permission_id, expires_at)
    }

    fn revoke<'a>(
        &'a self,
        drive_file_id: &'a str,
        permission_id: &'a str,
    ) -> BoxFuture<'a, Result<(), String>> {
        self.inner.revoke(drive_file_id, permission_id)
    }

    fn find_file<'a>(
        &'a self,
        recording_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, String>> {
        self.inner.find_file(recording_id)
    }

    fn delete_file<'a>(&'a self, drive_file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        self.inner.delete_file(drive_file_id)
    }

    fn delete_object<'a>(&'a self, gcs_object: &'a str) -> BoxFuture<'a, Result<(), String>> {
        self.inner.delete_object(gcs_object)
    }

    fn revoke_and_delete<'a>(
        &'a self,
        drive_file_id: Option<&'a str>,
        permission: Option<(&'a str, &'a str)>,
        gcs_object: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            if let Some(delay) = self.slow_cleanup {
                tokio::time::sleep(delay).await;
            }
            self.inner
                .revoke_and_delete(drive_file_id, permission, gcs_object)
                .await
        })
    }
}

/// The upload deadline bounds the upload, not the cleanup after a lost race.
///
/// A withdrawal that lands as the upload nears its deadline leaves the file
/// this delivery reserved to be deleted. Cancelling that cleanup at the
/// deadline would leave the file in the Drive with nothing naming it.
#[tokio::test]
async fn a_lost_race_near_the_deadline_still_cleans_up() {
    tokio::time::pause();
    let attempt = attempt("", |path| {
        let delivery = Scripted {
            slow_cleanup: Some(std::time::Duration::from_mins(5)),
            ..Scripted::default()
        };
        *delivery.inner.on_transfer.lock().unwrap() = Some(Box::new(|| {
            Box::pin(tokio::time::sleep(std::time::Duration::from_mins(29)))
        }));
        *delivery.inner.preempt.lock().unwrap() = Some(path);
        delivery
    })
    .await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        attempt.calls,
        [
            "find_file rec-1",
            "transfer",
            "revoke_and_delete file=drive-file-1 permission=- on=- object=codetrial/rec-1.mp4"
        ],
        "the reserved file is deleted even though the cleanup outlived the deadline"
    );
}

/// What one delivery attempt left behind.
struct Attempt {
    delivered: Result<RecordingState, Failure>,
    state: RecordingState,
    retries: i64,
    error: Option<String>,
    calls: Vec<String>,
    gcs_object: Option<String>,
    drive_file_id: Option<String>,
    permission_id: Option<String>,
    upload_pending: bool,
}

/// Delivers a transferring recording once, after running `setup` against its
/// database and building the fake Drive from that database's path, so a hook
/// can move the row at the step under test.
async fn attempt(setup: &str, make: impl FnOnce(std::path::PathBuf) -> Scripted) -> Attempt {
    // One label per call: Scratch names a file by the clock, and two attempts
    // that start in the same tick would otherwise share it.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let next = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (scratch, accounts, _provider, _clock, recorder) = harness(&format!("attempt-{next}"));
    let recording = transferring(&accounts, &recorder).await;
    scratch.open().execute_batch(setup).unwrap();
    let delivery = make(scratch.path().to_path_buf());
    let delivered = crate::failure::deliver(&accounts, &recorder, &delivery, &recording).await;
    let after = recording_by_id(&accounts, "rec-1").unwrap().unwrap();
    let (gcs_object, drive_file_id, permission_id, upload_pending) = scratch
        .open()
        .query_row(
            "SELECT gcs_object, drive_file_id, drive_permission_id, drive_upload_pending
             FROM recordings WHERE id = 'rec-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    Attempt {
        delivered,
        state: after.state,
        retries: after.retries,
        error: after.error,
        calls: delivery.inner.calls(),
        gcs_object,
        drive_file_id,
        permission_id,
        upload_pending,
    }
}

/// The candidate withdraws consent; the row itself stays `transferring`, so
/// only the consent check in each write can stop the delivery.
const WITHDRAWAL: &str = "UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1'";

fn withdraw(path: &std::path::Path) {
    rusqlite::Connection::open(path)
        .unwrap()
        .execute(WITHDRAWAL, [])
        .unwrap();
}

/// The candidate withdraws consent and the recording is failed for it, which
/// is what retention finds after a withdrawal.
fn withdraw_and_fail(path: &std::path::Path) {
    rusqlite::Connection::open(path)
        .unwrap()
        .execute_batch(&format!(
            "{WITHDRAWAL};
             UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE id = 'rec-1'"
        ))
        .unwrap();
}

/// A trigger that withdraws consent as a delivery writes `column` with a new
/// value meeting `condition`, so the withdrawal lands at that step.
fn withdraw_on(column: &str, condition: &str) -> String {
    format!(
        "CREATE TRIGGER withdraw_on_{column} AFTER UPDATE OF {column} ON recordings
         WHEN NEW.{column} {condition}
         BEGIN {WITHDRAWAL}; END;"
    )
}

/// A fake Drive with no script.
fn plain(_: std::path::PathBuf) -> Scripted {
    Scripted::default()
}

/// A fake Drive that refuses every file creation, as a create request whose
/// answer was lost looks to the worker.
fn lost_creates() -> Scripted {
    Scripted {
        refuse_create: Some(CreateFailure::Unsettled(
            "the Drive file could not be created: timed out".to_string(),
        )),
        ..Scripted::default()
    }
}

/// A fake Drive that answers every file creation with a client error, which
/// made no file.
fn refused_creates() -> Scripted {
    Scripted {
        refuse_create: Some(CreateFailure::NotCreated(
            "the Drive file creation was refused: 403 Forbidden".to_string(),
        )),
        ..Scripted::default()
    }
}

/// Consent withdrawn between staging the object and reading the handles is a
/// lost race, not a database failure: nothing is retried or counted against
/// the row, and nothing remote is asked for.
#[tokio::test]
async fn a_withdrawal_before_the_handles_are_read_is_a_lost_race() {
    let attempt = attempt(&withdraw_on("gcs_object", "IS NOT NULL"), plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        (attempt.retries, attempt.error),
        (0, None),
        "a lost race is not a failure"
    );
    assert!(attempt.calls.is_empty(), "{:?}", attempt.calls);
}

/// An upload that never answers ends at its deadline, inside the claim window,
/// as a failed attempt the queue retries.
///
/// Bounded by an outer timeout so that a missing deadline fails this test
/// rather than hanging it.
#[tokio::test]
async fn an_upload_that_never_answers_ends_at_its_deadline() {
    tokio::time::pause();
    let started = tokio::time::Instant::now();
    let attempt = tokio::time::timeout(
        std::time::Duration::from_mins(59),
        attempt("", |_| {
            let delivery = Scripted::default();
            *delivery.inner.on_transfer.lock().unwrap() =
                Some(Box::new(|| Box::pin(std::future::pending::<()>())));
            delivery
        }),
    )
    .await
    .expect("the upload deadline should end the delivery inside the claim window");
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert!(
        started.elapsed() >= std::time::Duration::from_mins(30),
        "ended after {:?}",
        started.elapsed()
    );
    assert_eq!(attempt.retries, 1, "a timed-out upload is a failed attempt");
    assert_eq!(attempt.state, RecordingState::Transferring);
}

/// A withdrawn recording stages nothing: the object is not written down and
/// Drive is never asked for anything.
#[tokio::test]
async fn a_withdrawn_recording_is_not_staged() {
    let attempt = attempt(WITHDRAWAL, plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        (
            attempt.gcs_object,
            attempt.drive_file_id,
            attempt.permission_id,
            attempt.upload_pending
        ),
        (None, None, None, false)
    );
    assert!(attempt.calls.is_empty(), "{:?}", attempt.calls);
    assert_eq!(
        (attempt.retries, attempt.error),
        (0, None),
        "a withdrawal is a lost race, not a failed Drive attempt"
    );
}

/// A withdrawal while Drive creates the file's metadata keeps its id off the
/// row: the file is deleted and no media is sent to it.
#[tokio::test]
async fn a_withdrawal_during_file_preparation_sends_no_media() {
    let attempt = attempt("", |path| {
        let delivery = Scripted::default();
        *delivery.inner.on_create_file.lock().unwrap() = Some(Box::new(move || withdraw(&path)));
        delivery
    })
    .await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        attempt.calls,
        [
            "find_file rec-1",
            "revoke_and_delete file=drive-file-1 permission=- on=- object=-"
        ]
    );
    assert_eq!(
        attempt.drive_file_id, None,
        "the file id was never written down"
    );
}

/// A withdrawal during the upload leaves the upload unfinished on the row, so
/// nothing is shared.
#[tokio::test]
async fn a_withdrawal_during_the_upload_shares_nothing() {
    let attempt = attempt("", |path| {
        let delivery = Scripted::default();
        *delivery.inner.on_transfer.lock().unwrap() = Some(Box::new(move || {
            withdraw(&path);
            Box::pin(async {})
        }));
        delivery
    })
    .await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        attempt.calls,
        ["find_file rec-1", "transfer"],
        "nothing is shared"
    );
    assert_eq!(
        (attempt.drive_file_id.as_deref(), attempt.upload_pending),
        (Some("drive-file-1"), true),
        "the upload is still pending"
    );
}

/// A withdrawal as the upload is recorded keeps the permission off the row:
/// the grant is revoked as one this call made and never written down.
#[tokio::test]
async fn a_withdrawal_before_the_permission_is_recorded_revokes_it() {
    let attempt = attempt(&withdraw_on("drive_upload_pending", "= 0"), plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        attempt.calls,
        [
            "find_file rec-1",
            "transfer",
            "share",
            "revoke_and_delete file=- permission=permission-1 on=drive-file-1 object=-"
        ]
    );
    assert_eq!(
        attempt.permission_id, None,
        "the permission was never written down"
    );
}

/// Drive refusing the file's metadata is a failed attempt, counted against the
/// row, with no media sent.
#[tokio::test]
async fn a_refused_file_preparation_is_a_failed_attempt() {
    let attempt = attempt("", |_| lost_creates()).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(
        (attempt.retries, attempt.error.as_deref()),
        (1, Some("drive_failed"))
    );
    assert_eq!(attempt.calls, ["find_file rec-1"]);
}

/// A database that will not take the file id or the finished upload is a
/// failed attempt the queue retries, not a lost race: nothing is cleaned up,
/// and the row keeps what it had.
#[tokio::test]
async fn a_refused_handle_write_is_a_failed_attempt() {
    let refuse_file = attempt(
        "CREATE TRIGGER refuse_file BEFORE UPDATE OF drive_file_id ON recordings
         WHEN NEW.drive_file_id IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        plain,
    )
    .await;
    assert_eq!(refuse_file.delivered, Err(Failure::Drive));
    assert_eq!(refuse_file.retries, 1);
    assert_eq!(refuse_file.calls, ["find_file rec-1"]);

    let refuse_upload = attempt(
        "CREATE TRIGGER refuse_upload BEFORE UPDATE OF drive_upload_pending ON recordings
         WHEN NEW.drive_upload_pending = 0
         BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        plain,
    )
    .await;
    assert_eq!(refuse_upload.delivered, Err(Failure::Drive));
    assert_eq!(refuse_upload.retries, 1);
    assert_eq!(refuse_upload.calls, ["find_file rec-1", "transfer"]);
    assert_eq!(
        (
            refuse_upload.drive_file_id.as_deref(),
            refuse_upload.upload_pending
        ),
        (Some("drive-file-1"), true),
        "the retry resends to the reserved file"
    );
}

/// A refused upload fails the delivery. The test below reads the audit line
/// this writes.
#[tokio::test]
async fn a_refused_upload_fails_the_delivery() {
    let refused = attempt("", |_| {
        let delivery = Scripted::default();
        *delivery.inner.refuse_transfer.lock().unwrap() = true;
        delivery
    })
    .await;
    assert_eq!(refused.delivered, Err(Failure::Drive));
}

/// A failed step writes the `recording_delivery_failed` line the recording
/// contract promises an operator, naming the step and what went wrong. The
/// return value no longer carries the failure out of that step, so the line
/// on stderr is the only place this is visible.
#[test]
fn a_failed_delivery_step_writes_its_audit_line() {
    let (failed, stderr) = delivery_failed_lines("a_refused_upload_fails_the_delivery");
    assert_eq!(
        failed,
        [serde_json::json!({
            "event": "recording_delivery_failed",
            "recording_id": "rec-1",
            "step": "transfer",
            "error": "the upload was refused",
            "reason": "drive_failed",
            "recovery": Failure::Drive.recovery(),
        })],
        "{stderr}"
    );
}

/// A database that refuses the file id fails the delivery. The test below
/// reads the audit line this writes.
#[tokio::test]
async fn a_refused_file_id_write_fails_the_delivery() {
    let refused = attempt(
        "CREATE TRIGGER refuse_file BEFORE UPDATE OF drive_file_id ON recordings
         WHEN NEW.drive_file_id IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'the test refuses the file id'); END;",
        plain,
    )
    .await;
    assert_eq!(refused.delivered, Err(Failure::Drive));
}

/// A write the database refused carries the database's own error on the
/// audit line, beside what was not written down: an operator told only that
/// the file id could not be written cannot tell a locked database from a
/// full disk.
#[test]
fn a_refused_write_names_the_database_error() {
    let (failed, stderr) = delivery_failed_lines("a_refused_file_id_write_fails_the_delivery");
    let errors = failed
        .iter()
        .map(|line| (&line["step"], &line["error"]))
        .collect::<Vec<_>>();
    assert_eq!(
        errors,
        [(
            &serde_json::json!("record_file"),
            &serde_json::json!(
                "the Drive file id could not be written down: the test refuses the file id"
            ),
        )],
        "{stderr}"
    );
}

/// Runs one test of this binary in a child process and returns the audit
/// lines it wrote to stderr for `rec-1`, with that stderr.
fn audit_lines(child: &str) -> (Vec<serde_json::Value>, String) {
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &format!("after_the_end::{child}"), "--nocapture"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    assert!(output.status.success(), "child failed: {stderr}");
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    let lines = stderr
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|line| line["recording_id"] == "rec-1")
        .collect();
    (lines, stderr)
}

/// The `recording_delivery_failed` lines one child test wrote.
fn delivery_failed_lines(child: &str) -> (Vec<serde_json::Value>, String) {
    let (lines, stderr) = audit_lines(child);
    let failed = lines
        .into_iter()
        .filter(|line| line["event"] == "recording_delivery_failed")
        .collect();
    (failed, stderr)
}

/// Drive gives one user the same permission id on a file however often it is
/// shared. A delivery that loses to a row already `ready` on the same file can
/// hold the very grant that row names, and revoking it would take the
/// recipient's access to a delivered recording.
#[tokio::test]
async fn a_lost_race_keeps_the_grant_a_ready_row_names() {
    let ready_on_upload = "CREATE TRIGGER ready_on_upload AFTER UPDATE OF drive_upload_pending
         ON recordings WHEN NEW.drive_upload_pending = 0
         BEGIN UPDATE recordings SET state = 'ready', drive_permission_id = 'permission-1'
               WHERE id = NEW.id; END;";
    let attempt = attempt(ready_on_upload, plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(attempt.state, RecordingState::Ready);
    assert_eq!(
        attempt.calls,
        ["find_file rec-1", "transfer", "share"],
        "nothing is revoked or deleted on the kept file"
    );
    assert_eq!(
        (
            attempt.drive_file_id.as_deref(),
            attempt.permission_id.as_deref()
        ),
        (Some("drive-file-1"), Some("permission-1")),
        "the ready row keeps its file and its grant"
    );
}

/// The other half of the rule above: a ready row that names another grant
/// leaves the loser's own grant on the kept file to be revoked.
#[tokio::test]
async fn a_lost_race_revokes_its_own_grant_on_a_ready_row() {
    let ready_on_upload = "CREATE TRIGGER ready_on_upload AFTER UPDATE OF drive_upload_pending
         ON recordings WHEN NEW.drive_upload_pending = 0
         BEGIN UPDATE recordings SET state = 'ready', drive_permission_id = 'permission-0'
               WHERE id = NEW.id; END;";
    let attempt = attempt(ready_on_upload, plain).await;
    assert_eq!(attempt.delivered, Err(Failure::Drive));
    assert_eq!(attempt.state, RecordingState::Ready);
    assert_eq!(
        attempt.calls,
        [
            "find_file rec-1",
            "transfer",
            "share",
            "revoke_and_delete file=- permission=permission-1 on=drive-file-1 object=-",
        ],
        "the loser's grant goes, the kept file stays"
    );
    assert_eq!(
        (
            attempt.drive_file_id.as_deref(),
            attempt.permission_id.as_deref()
        ),
        (Some("drive-file-1"), Some("permission-0")),
        "the ready row keeps its file and its own grant"
    );
}
