//! Preserving the Drive permission deadline across delivery retries, and
//! extending a grant whose deadline fell to or below `min_grant_expiry`.

use std::sync::Arc;

use codetrial::accounts::Accounts;
use codetrial::recording::{
    Clock, DELIVERY_CLAIM_SECONDS, RETENTION_SECONDS, Recorder, Recording, RecordingState,
    SnapshotView::Expired, claim_delivery, deliver_recording, due_for_deletion, enqueue_delivery,
    min_grant_expiry, recording_summary, replay_snapshot, run_delivery_queue,
};

use crate::Scratch;
use crate::cleanup_script::CleanupScript;
use crate::failure::{FakeDelivery, transferring};
use crate::lifecycle::{TestClock, harness, state_of};

const FAIL_ONCE: &str = "
    CREATE TRIGGER fail_finish BEFORE UPDATE ON recordings
    WHEN NEW.state = 'ready' AND OLD.retries = 0
    BEGIN SELECT RAISE(FAIL, 'finish'); END
";

fn extensions_of(drive: &FakeDelivery) -> usize {
    drive
        .calls()
        .into_iter()
        .filter(|call| call == "extend_permission on=drive-file-1 permission=permission-1")
        .count()
}

fn grant(db: &rusqlite::Connection, id: &str) -> (Option<String>, Option<i64>) {
    db.query_row(
        "SELECT drive_permission_id, drive_permission_expires_at FROM recordings WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

fn summary_expires_at(accounts: &Accounts, id: &str) -> Option<i64> {
    recording_summary(accounts, id, 1)
        .unwrap()
        .unwrap()
        .expires_at
}

async fn failed_after_share(
    label: &str,
) -> (
    Scratch,
    Arc<Accounts>,
    Arc<TestClock>,
    Recorder,
    rusqlite::Connection,
    FakeDelivery,
    Recording,
) {
    let (scratch, accounts, _, clock, recorder) = harness(label);
    let (db, drive) = (scratch.open(), FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(FAIL_ONCE).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();
    db.execute("UPDATE delivery_queue SET attempts = 4", [])
        .unwrap();
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);
    (scratch, accounts, clock, recorder, db, drive, recording)
}

async fn triggered_delivery(
    label: &str,
    trigger_sql: &str,
) -> (
    Scratch,
    Arc<Accounts>,
    Recorder,
    rusqlite::Connection,
    FakeDelivery,
    Recording,
) {
    let (scratch, accounts, _, _, recorder) = harness(label);
    let (db, drive) = (scratch.open(), FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(trigger_sql).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();
    run_delivery_queue(&accounts, &recorder, &drive).await;
    (scratch, accounts, recorder, db, drive, recording)
}

#[tokio::test]
async fn transfer_retry_after_share_keeps_the_drive_expiry() {
    let (scratch, accounts, _, clock, recorder) = harness("retry-keeps-expiry");
    let (db, drive) = (scratch.open(), FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(FAIL_ONCE).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();

    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);

    // Just above the `min_grant_expiry` boundary (`stored ==
    // min_grant_expiry(now, RETENTION_SECONDS) + 1`), the retry reuses the
    // stored grant.
    clock.advance(DELIVERY_CLAIM_SECONDS - 1);
    assert_eq!(min_grant_expiry(clock.now(), RETENTION_SECONDS), 87_399);
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);
    assert_eq!(extensions_of(&drive), 0);
    assert_eq!(summary_expires_at(&accounts, &recording.id), Some(87_400));

    // Calling `deliver_recording` directly with a shorter `retention_seconds`
    // (`7_200`) and a claim from `delivery_queue` derives the reuse floor from
    // `min_grant_expiry(now, retention_seconds)`, so a stored deadline above
    // that floor (`floor + 1`) is reused rather than extended, and one at or
    // below it (`floor`) is extended in place.
    let now = clock.now();
    let floor = min_grant_expiry(now, 7_200);
    assert_eq!(floor, now + 3_600);
    db.execute(
        "UPDATE recordings
         SET state = 'transferring', drive_permission_expires_at = ?1
         WHERE id = ?2",
        (floor + 1, &recording.id),
    )
    .unwrap();
    enqueue_delivery(&accounts, &recording.id, now).unwrap();
    let (claimed, claim) = claim_delivery(&accounts, now).unwrap().unwrap();
    assert_eq!(
        deliver_recording(
            &accounts,
            &recorder,
            &drive,
            &claimed,
            "one@example.test",
            7_200,
            &claim,
        )
        .await,
        Ok(RecordingState::Ready)
    );
    assert_eq!(extensions_of(&drive), 0);

    db.execute(
        "UPDATE recordings
         SET state = 'transferring', drive_permission_expires_at = ?1
         WHERE id = ?2",
        (floor, &recording.id),
    )
    .unwrap();
    assert_eq!(
        deliver_recording(
            &accounts,
            &recorder,
            &drive,
            &claimed,
            "one@example.test",
            7_200,
            &claim,
        )
        .await,
        Ok(RecordingState::Ready)
    );
    assert_eq!(extensions_of(&drive), 1);
}

#[tokio::test]
async fn operator_retry_shortly_before_expiry_extends_grant() {
    let (_scratch, accounts, clock, recorder, _db, drive, recording) =
        failed_after_share("operator-retry-extend").await;
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);

    clock.advance(86_300);
    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(extensions_of(&drive), 1);
    assert_eq!(
        *drive.shared_expires_at.lock().unwrap(),
        vec![87_400, 173_700]
    );
    assert_eq!(summary_expires_at(&accounts, &recording.id), Some(173_700));
}

#[tokio::test]
async fn operator_expired_failed_row_with_queued_retry_stays_due() {
    let (_scratch, accounts, clock, recorder, db, drive, recording) =
        failed_after_share("operator-expired-queued").await;

    enqueue_delivery(&accounts, &recording.id, clock.now()).unwrap();
    db.execute(
        "UPDATE recordings SET expires_at = ?1, deleted_by = 'operator'",
        [clock.now()],
    )
    .unwrap();

    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Failed);
    assert_eq!(due_for_deletion(&accounts, clock.now()).unwrap().len(), 1);
}

#[tokio::test]
async fn retried_delivery_extends_an_expired_grant() {
    let (scratch, accounts, _, clock, recorder) = harness("expired-grant-extend");
    let (db, drive) = (scratch.open(), FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(FAIL_ONCE).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();

    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);

    // Once the deadline falls to `min_grant_expiry(now, RETENTION_SECONDS)` (or
    // below it), `share_file` extends the grant in place. When the extension
    // fails, `share_file` stops and leaves the recorded permission and its
    // earlier expiry intact for the next attempt.
    *drive.refuse_share.lock().unwrap() = true;
    clock.advance(DELIVERY_CLAIM_SECONDS);
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
    assert_eq!(extensions_of(&drive), 1);
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);
    assert_eq!(
        grant(&db, &recording.id),
        (Some("permission-1".to_string()), Some(87_400))
    );

    *drive.refuse_share.lock().unwrap() = false;
    clock.advance(300);
    let expected_expires_at = clock.now() + RETENTION_SECONDS;
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(extensions_of(&drive), 2);
    assert_eq!(
        *drive.shared_expires_at.lock().unwrap(),
        vec![87_400, expected_expires_at]
    );
    assert_eq!(
        summary_expires_at(&accounts, &recording.id),
        Some(expected_expires_at)
    );
}

#[tokio::test]
async fn retried_delivery_extends_a_grant_with_no_recorded_expiry() {
    let (scratch, accounts, _, clock, recorder) = harness("missing-expiry-final-attempt");
    let (db, drive) = (scratch.open(), FakeDelivery::default());
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(FAIL_ONCE).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();

    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(*drive.shared_expires_at.lock().unwrap(), vec![87_400]);

    // An old-format row on its final attempt: `drive_permission_id` is set,
    // `drive_permission_expires_at` is NULL, and no further retry attempt
    // remains.
    db.execute_batch(
        "UPDATE recordings SET drive_permission_expires_at = NULL;
         UPDATE delivery_queue SET attempts = 2;",
    )
    .unwrap();
    clock.advance(60);
    run_delivery_queue(&accounts, &recorder, &drive).await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(extensions_of(&drive), 1);
    assert_eq!(
        *drive.shared_expires_at.lock().unwrap(),
        vec![87_400, 87_460]
    );
    assert_eq!(summary_expires_at(&accounts, &recording.id), Some(87_460));
}

#[tokio::test]
async fn finish_refuses_cleared_expiry_without_deleting_the_uploaded_file() {
    let (_scratch, accounts, _recorder, db, drive, recording) = triggered_delivery(
        "finish-cleared-expiry-keeps-file",
        "CREATE TRIGGER clear_expiry_before_finish
         AFTER UPDATE OF drive_permission_id ON recordings
         WHEN NEW.drive_permission_id IS NOT NULL
         BEGIN
             UPDATE recordings SET drive_permission_expires_at = NULL
             WHERE id = OLD.id;
         END;",
    )
    .await;
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
    assert_eq!(drive.calls(), vec!["find_file rec-1", "transfer", "share"]);
    let (file, retries): (Option<String>, i64) = db
        .query_row(
            "SELECT drive_file_id, retries FROM recordings WHERE id = ?1",
            [&recording.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (file.as_deref(), retries),
        (Some("drive-file-1"), 1),
        "a concurrent worker clearing only drive_permission_expires_at must fail finish while keeping the file"
    );
    assert_eq!(
        grant(&db, &recording.id),
        (Some("permission-1".to_string()), None)
    );
}

#[tokio::test]
async fn finish_refuses_cleared_permission_without_deleting_the_uploaded_file() {
    let (_scratch, accounts, _recorder, db, drive, recording) = triggered_delivery(
        "finish-cleared-permission-keeps-file",
        "CREATE TRIGGER clear_permission_before_finish
         AFTER UPDATE OF drive_permission_id ON recordings
         WHEN NEW.drive_permission_id IS NOT NULL
         BEGIN
             UPDATE recordings SET drive_permission_id = NULL
             WHERE id = OLD.id;
         END;",
    )
    .await;
    assert_eq!(
        state_of(&accounts, &recording.id),
        RecordingState::Transferring
    );
    assert_eq!(drive.calls(), vec!["find_file rec-1", "transfer", "share"]);
    assert_eq!(grant(&db, &recording.id), (None, Some(87_400)));
}

#[tokio::test]
async fn finish_leaves_grant_unrevoked_when_another_worker_marks_row_ready() {
    let (_scratch, accounts, _recorder, _db, drive, recording) = triggered_delivery(
        "ready-before-finish",
        "CREATE TRIGGER ready_before_finish
         AFTER UPDATE OF drive_permission_id ON recordings
         WHEN NEW.drive_permission_id IS NOT NULL
         BEGIN
             UPDATE recordings SET state = 'ready'
             WHERE id = OLD.id;
         END;",
    )
    .await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(drive.calls(), vec!["find_file rec-1", "transfer", "share"]);
}

#[tokio::test]
async fn set_drive_permission_stops_when_another_worker_reclaims_the_row() {
    let (_scratch, accounts, _recorder, db, drive, recording) = triggered_delivery(
        "reclaimed-before-set-permission",
        "CREATE TRIGGER reclaim_before_set_permission
         AFTER UPDATE OF drive_upload_pending ON recordings
         WHEN NEW.drive_upload_pending = 0
         BEGIN
             UPDATE delivery_queue SET claim = 'reclaimed'
             WHERE recording_id = OLD.id;
             UPDATE recordings
             SET state = 'ready', drive_permission_id = 'permission-1',
                 drive_permission_expires_at = 99999
             WHERE id = OLD.id;
         END;",
    )
    .await;
    assert_eq!(state_of(&accounts, &recording.id), RecordingState::Ready);
    assert_eq!(drive.calls(), vec!["find_file rec-1", "transfer", "share"]);
    assert_eq!(
        grant(&db, &recording.id),
        (Some("permission-1".to_string()), Some(99_999))
    );
}

#[tokio::test]
async fn finish_stops_as_lost_when_another_worker_reclaims_the_row() {
    let (_scratch, _accounts, _recorder, db, drive, recording) = triggered_delivery(
        "reclaimed-before-finish",
        "CREATE TRIGGER reclaim_before_finish
         AFTER UPDATE OF drive_permission_id ON recordings
         WHEN NEW.drive_permission_id IS NOT NULL
         BEGIN
             UPDATE delivery_queue SET claim = 'reclaimed'
             WHERE recording_id = OLD.id;
             UPDATE recordings SET state = 'ready'
             WHERE id = OLD.id;
         END;",
    )
    .await;
    let retries: i64 = db
        .query_row(
            "SELECT retries FROM recordings WHERE id = ?1",
            [&recording.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retries, 0);
    assert_eq!(drive.calls(), vec!["find_file rec-1", "transfer", "share"]);
}

#[tokio::test]
async fn lost_extension_does_not_revoke_the_stored_grant() {
    let (_scratch, _accounts, _recorder, db, drive, recording) = triggered_delivery(
        "lost-extension-keeps-grant",
        "CREATE TRIGGER prepare_and_lose_extension
         AFTER UPDATE OF gcs_object ON recordings
         WHEN NEW.gcs_object IS NOT NULL
         BEGIN
             UPDATE recordings
             SET drive_file_id = 'drive-file-1', drive_upload_pending = 0,
                 drive_permission_id = 'permission-1', drive_permission_expires_at = 1000
             WHERE id = OLD.id;
         END;
         CREATE TRIGGER withdraw_after_extend
         AFTER UPDATE OF drive_permission_expires_at ON recordings
         WHEN NEW.drive_permission_expires_at = 87400
         BEGIN
             UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1';
         END;",
    )
    .await;
    assert_eq!(
        drive.calls(),
        vec!["extend_permission on=drive-file-1 permission=permission-1"]
    );
    assert_eq!(
        grant(&db, &recording.id),
        (Some("permission-1".to_string()), Some(87_400))
    );
}

#[tokio::test]
async fn grant_expiry_stays_hidden_from_summary_until_operator_expiry() {
    let (_scratch, accounts, _clock, _recorder, db, _drive, recording) =
        failed_after_share("grant-hidden-from-summary").await;
    assert_eq!(summary_expires_at(&accounts, &recording.id), None);

    db.execute(
        "UPDATE recordings SET expires_at = 87400, deleted_by = 'operator'",
        [],
    )
    .unwrap();
    assert_eq!(summary_expires_at(&accounts, &recording.id), Some(87_400));
}

#[tokio::test]
async fn grant_expiry_does_not_expire_replay_before_delivery() {
    let (_scratch, accounts, _clock, _recorder, db, _drive, _recording) =
        failed_after_share("grant-hidden-from-replay").await;
    assert!(!matches!(
        replay_snapshot(&accounts, "int-1", 1, 90_000).unwrap(),
        Expired
    ));

    db.execute(
        "UPDATE recordings SET expires_at = 87400, deleted_by = 'operator'",
        [],
    )
    .unwrap();
    assert_eq!(
        replay_snapshot(&accounts, "int-1", 1, 90_000).unwrap(),
        Expired
    );
}

#[tokio::test]
async fn retention_cleanup_script_lists_exhausted_and_failed_cleanup_rows() {
    assert!(
        std::fs::read_to_string("./scripts/recording-cleanup.sh")
            .unwrap()
            .contains(&format!("\nretention={RETENTION_SECONDS}\n")),
        "recording-cleanup.sh retention must match RETENTION_SECONDS"
    );

    let Some(script) = CleanupScript::find() else {
        return;
    };

    let (scratch, accounts, _, _, recorder) = harness("retention-script-states");
    let recording = transferring(&accounts, &recorder).await;
    let conn = scratch.open();
    let assert_parity = |now: i64| {
        let out = script.run(scratch.path(), &["--now", &now.to_string(), "--dry-run"]);
        assert!(out.status.success(), "{out:?}");
        let stdout = String::from_utf8_lossy(&out.stdout);
        let script_ids: Vec<String> = stdout
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && *line != "nothing is due for deletion")
            .map(str::to_string)
            .collect();
        let server_ids: Vec<String> = due_for_deletion(&accounts, now)
            .unwrap()
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(script_ids, server_ids, "parity at now={now}");
        script_ids
    };

    for (expires_at, expected) in [
        (None, vec![recording.id.clone()]),
        (Some(5), vec![recording.id.clone()]),
        (Some(100), Vec::<String>::new()),
    ] {
        conn.execute(
            "UPDATE recordings
             SET state = 'cleanup_failed', error = 'cleanup_failed', expires_at = ?2
             WHERE id = ?1",
            (&recording.id, expires_at),
        )
        .unwrap();
        assert_eq!(assert_parity(9), expected);
    }

    let window = 1000 + RETENTION_SECONDS;
    for (expires_at, before_expected, at_expected) in [
        (None, Vec::<String>::new(), vec![recording.id.clone()]),
        (
            Some(500),
            vec![recording.id.clone()],
            vec![recording.id.clone()],
        ),
        (
            Some(window + 100),
            Vec::<String>::new(),
            Vec::<String>::new(),
        ),
    ] {
        conn.execute(
            "UPDATE recordings
             SET state = 'failed', error = 'drive_failed', updated_at = 1000,
                 expires_at = ?2, drive_permission_expires_at = 1
             WHERE id = ?1",
            (&recording.id, expires_at),
        )
        .unwrap();
        assert_eq!(assert_parity(window - 1), before_expected);
        assert_eq!(assert_parity(window), at_expected);
    }

    let expired = script.run(
        scratch.path(),
        &["--now", "1050", "--expire", &recording.id],
    );
    assert!(expired.status.success(), "{expired:?}");
    assert_eq!(
        assert_parity(1050),
        vec![recording.id],
        "--expire makes a failed row due at once"
    );
}
