//! A recording that has already ended, and what the provider is and is not
//! asked about it.

use codetrial::recording::{
    Clock, DELIVERY_BACKOFF_SECONDS, Failure, RETENTION_SECONDS, RecordingState, delete_recording,
    deliver_recording, due_for_deletion, enqueue_delivery, mark_stopped, record_egress_id,
    recording_by_id, reopen_delivery, run_delivery_queue, sweep_recordings, unstopped_jobs,
};

use std::sync::Arc;

use codetrial::recording::{BoxFuture, DeliveryProvider, Recorder, RecordingProvider, StartEgress};

use crate::cleanup_script::CleanupScript;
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
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE id = 'rec-1'",
            [],
        )
        .unwrap();

    let delivery = FakeDelivery::default();
    assert_eq!(
        deliver_recording(
            &accounts,
            &recorder,
            &delivery,
            &recording,
            "one@example.test",
            86_400,
        )
        .await,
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
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE id = 'rec-1'",
            [],
        )
        .unwrap();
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

/// The fake delivery, with something run while its Drive file or its staged
/// object is being deleted: where a reopen, or a start the provider was still
/// answering, lands in the middle of a retention pass.
struct ActsDuringDelete {
    inner: FakeDelivery,
    on_file: Box<dyn Fn() + Send + Sync>,
    on_object: Box<dyn Fn() + Send + Sync>,
}

impl DeliveryProvider for ActsDuringDelete {
    fn transfer<'a>(
        &'a self,
        gcs_object: &'a str,
        filename: &'a str,
        recording_id: &'a str,
    ) -> BoxFuture<'a, Result<String, String>> {
        self.inner.transfer(gcs_object, filename, recording_id)
    }

    fn share<'a>(
        &'a self,
        drive_file_id: &'a str,
        recipient_email: &'a str,
        expires_at: i64,
    ) -> BoxFuture<'a, Result<String, String>> {
        self.inner.share(drive_file_id, recipient_email, expires_at)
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
        (self.on_file)();
        self.inner.delete_file(drive_file_id)
    }

    fn delete_object<'a>(&'a self, gcs_object: &'a str) -> BoxFuture<'a, Result<(), String>> {
        (self.on_object)();
        self.inner.delete_object(gcs_object)
    }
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
    let retrying = ActsDuringDelete {
        inner: delivery,
        on_object: Box::new(|| {}),
        on_file: Box::new({
            let (accounts, clock) = (Arc::clone(&accounts), Arc::clone(&clock));
            let (id, reopened) = (recording.id.clone(), Arc::clone(&reopened));
            move || {
                let row = reopen_delivery(&accounts, clock.as_ref(), &id).unwrap();
                *reopened.lock().unwrap() = Some(row.is_some());
            }
        }),
    };
    assert_eq!(
        delete_recording(&accounts, &recorder, &retrying, &due[0], "expiry").await,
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
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE id = 'rec-1'",
            [],
        )
        .unwrap();
    let due = due_for_deletion(&accounts, clock.now()).unwrap();

    let starting = ActsDuringDelete {
        inner: FakeDelivery::default(),
        on_file: Box::new(|| {}),
        on_object: Box::new({
            let (accounts, clock) = (Arc::clone(&accounts), Arc::clone(&clock));
            move || {
                assert!(
                    record_egress_id(&accounts, clock.as_ref(), "rec-1", "EG_late").unwrap(),
                    "the row is not tombstoned yet, so it names the job"
                );
            }
        }),
    };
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
    // there.
    let delivery = FakeDelivery::default();
    *delivery.drive_holds.lock().unwrap() = Some(Err("the search was refused".to_string()));
    assert!(
        delete_recording(&accounts, &recorder, &delivery, &due[0], "expiry")
            .await
            .is_err()
    );
    assert_eq!(delivery.calls(), ["find_file rec-1"]);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::CleanupFailed);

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
            "find_file rec-1",
            "delete_file file=drive-file-1",
            "delete_object object=codetrial/rec-1.mp4",
        ]
    );
}
