//! A Drive create whose answer never came back, and how long a retry and a
//! deletion wait for the file it may still make.

use std::sync::Arc;

use codetrial::recording::{
    Clock, DELIVERY_ATTEMPTS, DELIVERY_BACKOFF_SECONDS, DELIVERY_CLAIM_SECONDS, DeliveryOutcome,
    Failure, RecordingState, enqueue_delivery, run_delivery_queue, sweep_recordings,
};

use codetrial::accounts::Accounts;
use codetrial::recording::Recorder;

use super::{Scripted, WITHDRAWAL, lost_creates, refused_creates, withdraw, withdraw_and_fail};
use crate::Scratch;
use crate::failure::{EXTENDED, FakeDelivery, transferring};
use crate::lifecycle::{TestClock, harness, state_of};

/// A transferring recording with its delivery queued, which is where most of
/// these start.
async fn queued(label: &str) -> (Scratch, Arc<Accounts>, Arc<TestClock>, Recorder) {
    let (scratch, accounts, _provider, clock, recorder) = harness(label);
    let recording = transferring(&accounts, &recorder).await;
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    (scratch, accounts, clock, recorder)
}

/// The file the row names, and the send time of the create it waits on.
fn create_handles(scratch: &Scratch) -> (Option<String>, Option<i64>) {
    scratch
        .open()
        .query_row(
            "SELECT drive_file_id, drive_create_sent_at FROM recordings WHERE id = 'rec-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

/// The last attempt's create can land after the queue gave up and dropped the
/// row. A withdrawal then still waits for it rather than searching at once
/// and tombstoning the row over a file that appears a moment later.
#[tokio::test]
async fn a_withdrawal_after_the_last_attempt_waits_for_its_create() {
    let (scratch, accounts, clock, mut recorder) = queued("exhausted-create").await;
    let refused = lost_creates();
    for attempt in 0..DELIVERY_ATTEMPTS {
        if attempt > 0 {
            clock.advance(DELIVERY_CLAIM_SECONDS);
        }
        run_delivery_queue(&accounts, &recorder, &refused).await;
    }
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
    withdraw(scratch.path());

    let delivery = Arc::new(FakeDelivery::default());
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 0);
    assert_eq!(
        delivery.calls(),
        ["delete_object object=codetrial/rec-1.mp4"],
        "no search while the last create may still land"
    );

    // The file Drive finished late, found once the wait is over.
    *delivery.drive_holds.lock().unwrap() = Some(Ok("drive-file-1".to_string()));
    clock.advance(DELIVERY_CLAIM_SECONDS);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    assert!(
        delivery
            .calls()
            .contains(&"delete_file file=drive-file-1".to_string()),
        "{:?}",
        delivery.calls()
    );
}

/// A token or a search that fails sends no create, so it leaves no send
/// time: the retry comes after the ordinary backoff rather than waiting out a
/// create never sent.
#[tokio::test]
async fn a_refused_search_sends_no_create_to_wait_for() {
    let (scratch, accounts, clock, recorder) = queued("search-refused").await;
    let delivery = FakeDelivery::default();
    *delivery.drive_holds.lock().unwrap() = Some(Err("the search was refused".to_string()));
    let created = Arc::new(std::sync::atomic::AtomicBool::new(false));
    *delivery.on_create_file.lock().unwrap() = Some(Box::new({
        let created = Arc::clone(&created);
        move || created.store(true, std::sync::atomic::Ordering::Relaxed)
    }));
    let pass = run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(pass.retrying, 1);
    assert!(!created.load(std::sync::atomic::Ordering::Relaxed));
    assert_eq!(
        create_handles(&scratch),
        (None, None),
        "no create was sent, so none is waited on"
    );

    *delivery.drive_holds.lock().unwrap() = None;
    clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    let pass = run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(pass.delivered, 1, "the retry waits only the backoff");
}

/// A create Drive refused made no file, so the attempt clears the send time
/// it wrote and the retry comes after the ordinary backoff. A create that may
/// have landed keeps the time, and the retry waits for it.
#[tokio::test]
async fn a_refused_create_leaves_no_send_time_to_wait_for() {
    for (scripted, waits) in [(refused_creates(), false), (lost_creates(), true)] {
        let (scratch, accounts, clock, recorder) = queued("create-refused").await;
        let sent_at = clock.now();
        let pass = run_delivery_queue(&accounts, &recorder, &scripted).await;
        assert_eq!(pass.retrying, 1);
        assert_eq!(
            create_handles(&scratch),
            (None, waits.then_some(sent_at)),
            "a create that may land is waited on, a refused one is not"
        );

        clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
        let pass = run_delivery_queue(&accounts, &recorder, &FakeDelivery::default()).await;
        assert_eq!(pass.delivered, usize::from(!waits), "waits: {waits}");
    }
}

/// A withdrawal in the backoff after a refused create deletes at once: Drive
/// made no file for a search to find. After a create that may have landed it
/// still waits.
#[tokio::test]
async fn a_withdrawal_after_a_refused_create_deletes_at_once() {
    for (scripted, waits) in [(refused_creates(), false), (lost_creates(), true)] {
        let (scratch, accounts, _clock, mut recorder) = queued("create-refused-withdrawn").await;
        let pass = run_delivery_queue(&accounts, &recorder, &scripted).await;
        assert_eq!(pass.retrying, 1);
        withdraw_and_fail(scratch.path());
        recorder.delivery = Some(Arc::new(FakeDelivery::default()));
        assert_eq!(
            sweep_recordings(&accounts, &recorder).await.deleted,
            usize::from(!waits),
            "waits: {waits}"
        );
    }
}

/// A withdrawal in the backoff after a refused search deletes at once: there
/// is no create to wait out.
#[tokio::test]
async fn a_withdrawal_after_a_refused_search_deletes_at_once() {
    let (scratch, accounts, _clock, mut recorder) = queued("search-refused-withdrawn").await;
    let delivery = Arc::new(FakeDelivery::default());
    *delivery.drive_holds.lock().unwrap() = Some(Err("the search was refused".to_string()));
    let pass = run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
    assert_eq!(pass.retrying, 1);
    withdraw_and_fail(scratch.path());
    *delivery.drive_holds.lock().unwrap() = None;
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
}

/// The send time is on the row before the create request goes out, so a
/// create whose answer is lost is always one the row waits for. One create:
/// the fake answers every create with the same id, so only the hook can see a
/// second one.
#[tokio::test]
async fn a_create_is_sent_after_its_send_time_is_written() {
    let (scratch, accounts, clock, recorder) = queued("create-order").await;
    let delivery = FakeDelivery::default();
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let path = scratch.path().to_path_buf();
    *delivery.on_create_file.lock().unwrap() = Some(Box::new({
        let seen = Arc::clone(&seen);
        move || {
            let sent_at: Option<i64> = rusqlite::Connection::open(&path)
                .unwrap()
                .query_row(
                    "SELECT drive_create_sent_at FROM recordings WHERE id = 'rec-1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            seen.lock().unwrap().push(sent_at);
        }
    }));
    let now = clock.now();
    run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(*seen.lock().unwrap(), [Some(now)]);
}

/// A file the search found was made by an earlier create, and this attempt
/// sent none: it takes the file and leaves the send time the row carries,
/// which may be a replacement's create still out.
#[tokio::test]
async fn a_found_file_leaves_the_send_time_it_did_not_write() {
    let (scratch, accounts, clock, recorder) = queued("create-found").await;
    let sent_at = clock.now() - DELIVERY_CLAIM_SECONDS;
    scratch
        .open()
        .execute("UPDATE recordings SET drive_create_sent_at = ?1", [sent_at])
        .unwrap();
    let found = FakeDelivery::default();
    *found.drive_holds.lock().unwrap() = Some(Ok("drive-file-1".to_string()));
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &found)
            .await
            .delivered,
        1
    );
    assert_eq!(
        create_handles(&scratch),
        (Some("drive-file-1".to_string()), Some(sent_at))
    );
}

/// A row that names its file waits on no create, whatever send time it
/// carries: the retry uploads to that file and searches for none, so the
/// queue takes it at once.
#[tokio::test]
async fn a_named_file_is_retried_while_a_create_is_out() {
    let (scratch, accounts, clock, recorder) = queued("create-named").await;
    scratch
        .open()
        .execute(
            "UPDATE recordings SET drive_file_id = 'drive-file-1', drive_upload_pending = 1,
             drive_create_sent_at = ?1",
            [clock.now()],
        )
        .unwrap();
    let delivery = FakeDelivery::default();
    let pass = run_delivery_queue(&accounts, &recorder, &delivery).await;
    assert_eq!(pass.delivered, 1);
    assert_eq!(delivery.calls(), ["transfer", "share", EXTENDED]);
}

/// The retry's wait is counted from the create, and ends when its bound
/// does: one second before it the queue still waits, at it the queue does
/// not.
#[tokio::test]
async fn a_retry_waits_for_a_create_until_its_bound() {
    let (_scratch, accounts, clock, recorder) = queued("create-bound").await;
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &lost_creates())
            .await
            .retrying,
        1
    );

    let delivery = FakeDelivery::default();
    clock.advance(DELIVERY_CLAIM_SECONDS - 1);
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery).await,
        DeliveryOutcome::default(),
        "the retry's own search would race the create"
    );
    clock.advance(1);
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery)
            .await
            .delivered,
        1
    );
}

/// The same bound on the deletion side, for a create sent by hand: the row a
/// withdrawal finds after a lost answer.
#[tokio::test]
async fn a_deletion_waits_for_a_create_until_its_bound() {
    let (scratch, accounts, _provider, clock, mut recorder) = harness("create-bound-withdrawn");
    transferring(&accounts, &recorder).await;
    scratch
        .open()
        .execute_batch(&format!(
            "{WITHDRAWAL}; UPDATE recordings SET state = 'failed', error = 'consent_withdrawn',
             gcs_object = 'codetrial/rec-1.mp4', drive_create_sent_at = {}
             WHERE id = 'rec-1'",
            clock.now()
        ))
        .unwrap();
    recorder.delivery = Some(Arc::new(FakeDelivery::default()));
    clock.advance(DELIVERY_CLAIM_SECONDS - 1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 0);
    clock.advance(1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
}

/// A row with nothing left to delete but a file a create may still finish is
/// not taken by each pass of the sweep only to wait: its claim would write
/// the row every minute for nothing. Once the create settles it is due again.
#[tokio::test]
async fn a_deletion_that_can_only_wait_is_not_claimed_each_pass() {
    let (scratch, accounts, _provider, clock, mut recorder) = harness("create-waiting");
    transferring(&accounts, &recorder).await;
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn',
             drive_create_sent_at = ?1 WHERE id = 'rec-1'",
            [clock.now()],
        )
        .unwrap();
    let delivery = Arc::new(FakeDelivery::default());
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    let claim_fields = || {
        scratch
            .open()
            .query_row(
                "SELECT expires_at, updated_at FROM recordings WHERE id = 'rec-1'",
                [],
                |row| Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, i64>(1)?)),
            )
            .unwrap()
    };
    let before = claim_fields();
    for _ in 0..2 {
        assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 0);
        assert_eq!(claim_fields(), before, "the waiting row was claimed");
        clock.advance(60);
    }
    assert!(delivery.calls().is_empty(), "{:?}", delivery.calls());

    clock.advance(DELIVERY_CLAIM_SECONDS);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    assert_eq!(
        delivery.calls(),
        [
            "find_file rec-1",
            "delete_object object=codetrial/rec-1.mp4"
        ]
    );
}

/// A withdrawal that stops a delivery before it sends any create has no file
/// to wait for. Holding the deletion for the whole claim window anyway left
/// a withdrawn recording's row and replay in place for an hour.
#[tokio::test]
async fn a_withdrawal_before_any_create_deletes_at_once() {
    let (scratch, accounts, _clock, mut recorder) = queued("no-create-sent").await;
    scratch
        .open()
        .execute_batch(&format!(
            "CREATE TRIGGER withdraw_on_stage AFTER UPDATE OF gcs_object ON recordings
             WHEN NEW.gcs_object IS NOT NULL
             BEGIN
                 {WITHDRAWAL};
                 UPDATE recordings SET state = 'failed', error = 'consent_withdrawn'
                 WHERE id = NEW.id;
             END;"
        ))
        .unwrap();
    let delivery = Arc::new(FakeDelivery::default());
    run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
    assert_eq!(
        delivery.calls(),
        ["revoke_and_delete file=- permission=- on=- object=codetrial/rec-1.mp4"],
        "the lost delivery takes only its staged object: it made no file"
    );

    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
    assert_eq!(sweep_recordings(&accounts, &recorder).await.deleted, 1);
    assert_eq!(
        delivery.calls()[1..],
        [
            "find_file rec-1",
            "delete_object object=codetrial/rec-1.mp4"
        ]
    );
}

/// An attempt that failed before it sent a create is retried after the
/// ordinary backoff: there is no file to wait for.
#[tokio::test]
async fn a_retry_with_no_create_sent_waits_only_the_backoff() {
    let (scratch, accounts, clock, recorder) = queued("retry-no-create").await;
    scratch
        .open()
        .execute_batch(
            "CREATE TRIGGER refuse_stage BEFORE UPDATE OF gcs_object ON recordings
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    let delivery = FakeDelivery::default();
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery)
            .await
            .retrying,
        1
    );

    scratch
        .open()
        .execute_batch("DROP TRIGGER refuse_stage;")
        .unwrap();
    clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    assert_eq!(
        run_delivery_queue(&accounts, &recorder, &delivery)
            .await
            .delivered,
        1
    );
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Ready);
}

/// A create whose send cannot be written down is not sent. A write the
/// database refused is a failed attempt the queue retries; one that found the
/// row no longer waiting for a file is a lost race. Neither reaches Drive.
#[tokio::test]
async fn a_create_whose_send_cannot_be_written_is_not_sent() {
    use std::sync::atomic::{AtomicBool, Ordering};

    for (refusal, retries) in [("RAISE(ABORT, 'refused')", 1), ("RAISE(IGNORE)", 0)] {
        let sent = Arc::new(AtomicBool::new(false));
        let attempt = super::attempt(
            &format!(
                "CREATE TRIGGER refuse_create BEFORE UPDATE OF drive_create_sent_at ON recordings
                 BEGIN SELECT {refusal}; END;"
            ),
            |_| {
                let delivery = Scripted::default();
                let sent = Arc::clone(&sent);
                *delivery.inner.on_create_file.lock().unwrap() =
                    Some(Box::new(move || sent.store(true, Ordering::Relaxed)));
                delivery
            },
        )
        .await;
        assert_eq!(attempt.delivered, Err(Failure::Drive), "{refusal}");
        assert_eq!(attempt.retries, retries, "{refusal}");
        assert!(!sent.load(Ordering::Relaxed), "{refusal}");
    }
}

/// A withdrawal that lands while the create is out: the create answers, the
/// row will not take the file id, and the losing worker deletes that file.
/// No create is left that Drive may still finish, so the deletion does not
/// wait for one. Keeping the send time held the withdrawn row and its replay
/// for an hour before a search that could find nothing.
///
/// Only the send time this worker wrote ends the wait: a row carrying another
/// one still waits on it.
#[tokio::test]
async fn a_withdrawal_during_the_create_deletes_at_once_after_its_cleanup() {
    for (other_send, deleted) in [
        ("", 1),
        ("drive_create_sent_at = NEW.drive_create_sent_at + 1,", 0),
    ] {
        let (scratch, accounts, _clock, mut recorder) = queued("create-withdrawn").await;
        scratch
            .open()
            .execute_batch(&format!(
                "CREATE TRIGGER withdraw_on_create AFTER UPDATE OF drive_create_sent_at ON recordings
                 WHEN NEW.drive_create_sent_at IS NOT NULL
                 BEGIN
                     {WITHDRAWAL};
                     UPDATE recordings SET {other_send} state = 'failed', error = 'consent_withdrawn'
                     WHERE id = NEW.id;
                 END;"
            ))
            .unwrap();
        let delivery = Arc::new(FakeDelivery::default());
        run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
        assert_eq!(
            delivery.calls(),
            [
                "find_file rec-1",
                "revoke_and_delete file=drive-file-1 permission=- on=- object=codetrial/rec-1.mp4"
            ],
            "the lost delivery deletes the file its create answered with"
        );

        recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));
        assert_eq!(
            sweep_recordings(&accounts, &recorder).await.deleted,
            deleted,
            "{other_send}"
        );
    }
}

/// A withdrawal that commits while a create is out, from a worker that then
/// stops for good before it moves the row: the row stays `transferring` with
/// its queue row claimed and an unsettled create. The queue waits out the
/// create, then each attempt's consent-checked write refuses, and the last
/// one fails the row, which retention then takes with its staged object and
/// its replay.
#[tokio::test]
async fn a_withdrawal_whose_worker_stopped_mid_create_is_still_deleted() {
    let (scratch, accounts, clock, mut recorder) = queued("create-orphaned").await;
    scratch
        .open()
        .execute_batch(&format!(
            "{WITHDRAWAL};
             UPDATE recordings SET gcs_object = 'codetrial/rec-1.mp4', drive_create_sent_at = {now}
             WHERE id = 'rec-1';
             UPDATE delivery_queue SET claimed_at = {now}, claim = 'stopped', attempts = 1;
             INSERT INTO replay_events (interview_id, seq, kind, at, payload, bytes, received_at)
             VALUES ('int-1', 0, 'transcript', 1, '{{}}', 2, 1);",
            now = clock.now()
        ))
        .unwrap();
    let delivery = Arc::new(FakeDelivery::default());
    recorder.delivery = Some(Arc::<FakeDelivery>::clone(&delivery));

    clock.advance(DELIVERY_CLAIM_SECONDS);
    for backoff in [0, DELIVERY_BACKOFF_SECONDS[0], DELIVERY_BACKOFF_SECONDS[1]] {
        clock.advance(backoff);
        run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
        sweep_recordings(&accounts, &recorder).await;
    }
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Deleted);
    assert!(
        delivery
            .calls()
            .contains(&"delete_object object=codetrial/rec-1.mp4".to_string()),
        "{:?}",
        delivery.calls()
    );
    let replay: i64 = scratch
        .open()
        .query_row("SELECT COUNT(*) FROM replay_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(replay, 0, "the replay goes with the media");
}

/// A worker whose claim lapsed under a clock step, answered after its
/// replacement sent a create of its own: the row now carries the
/// replacement's send time. The stale worker takes the row only while it
/// still carries its own, so it deletes the file it was answered with and
/// leaves the replacement's create to be waited on.
#[tokio::test]
async fn a_stale_create_does_not_take_the_row_from_its_successor() {
    let (scratch, accounts, clock, recorder) = queued("create-superseded").await;
    let delivery = Arc::new(FakeDelivery::default());
    let path = scratch.path().to_path_buf();
    *delivery.on_create_file.lock().unwrap() = Some(Box::new(move || {
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute(
                "UPDATE recordings SET drive_create_sent_at = drive_create_sent_at + 1",
                [],
            )
            .unwrap();
    }));
    run_delivery_queue(&accounts, &recorder, delivery.as_ref()).await;
    assert_eq!(
        delivery.calls(),
        [
            "find_file rec-1",
            "revoke_and_delete file=drive-file-1 permission=- on=- object=-"
        ],
        "the stale worker deletes only the file it was answered with"
    );
    assert_eq!(
        create_handles(&scratch),
        (None, Some(clock.now() + 1)),
        "the successor's create is still waited on"
    );
}

/// The operator's cleanup listing waits on a Drive create as the sweeper does.
/// A withdrawn row with its staged object gone and its create still out names
/// no file yet, and deleting it then would tombstone the row before the file
/// Drive may still make is searched for.
#[tokio::test]
async fn the_cleanup_script_waits_for_an_unsettled_create() {
    let Some(script) = crate::cleanup_script::CleanupScript::find() else {
        return;
    };
    let (scratch, _accounts, clock, _recorder) = queued("script-create-wait").await;
    let sent_at = clock.now();
    scratch
        .open()
        .execute(
            "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn',
                 gcs_object = NULL, drive_file_id = NULL, drive_create_sent_at = ?1
             WHERE id = 'rec-1'",
            [sent_at],
        )
        .unwrap();
    let listed = |now: i64| {
        let out = script.run(scratch.path(), &["--now", &now.to_string()]);
        assert!(out.status.success(), "{out:?}");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    assert_eq!(
        listed(sent_at + DELIVERY_CLAIM_SECONDS - 1),
        "nothing is due for deletion",
        "the create may still land"
    );
    assert_eq!(listed(sent_at + DELIVERY_CLAIM_SECONDS), "rec-1");
}
