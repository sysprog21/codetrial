//! Preserving the Drive permission deadline across delivery retries, and
//! extending a grant whose deadline fell to or below `min_grant_expiry`.

use std::sync::Arc;

use codetrial::accounts::Accounts;
use codetrial::recording::{
    Clock, DELIVERY_ATTEMPTS, DELIVERY_BACKOFF_SECONDS, DELIVERY_CLAIM_SECONDS, RETENTION_SECONDS,
    Recorder, Recording, RecordingState, SnapshotView::Expired, claim_delivery, deliver_recording,
    due_for_deletion, enqueue_delivery, min_grant_expiry, recording_summary, replay_snapshot,
    run_delivery_queue,
};

use crate::Scratch;
use crate::failure::{EXTENDED, FakeDelivery, grant, transferring};
use crate::lifecycle::{TestClock, harness, state_of};

const FAIL_ONCE: &str = "
    CREATE TRIGGER fail_finish BEFORE UPDATE ON recordings
    WHEN NEW.state = 'ready' AND OLD.retries = 0
    BEGIN SELECT RAISE(FAIL, 'finish'); END
";

/// The cleanup that takes back only the grant, and the one that deletes
/// everything the worker made along with the staged object.
const REVOKED: &str = "revoke_and_delete file=- permission=permission-1 on=drive-file-1 object=-";
const ALL_DELETED: &str = "revoke_and_delete file=drive-file-1 permission=permission-1 on=drive-file-1 object=codetrial/rec-1.mp4";

fn extensions_of(drive: &FakeDelivery) -> usize {
    drive
        .calls()
        .into_iter()
        .filter(|call| call == EXTENDED)
        .count()
}

/// The failed deliveries a row counts, and the reason it carries.
fn retries(db: &rusqlite::Connection, id: &str) -> (i64, Option<String>) {
    db.query_row(
        "SELECT retries, error FROM recordings WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

/// A delivery that has run once, and everything a test asks about it or runs it
/// again with. It holds the `Scratch` its database lives in.
struct Delivered {
    _scratch: Scratch,
    accounts: Arc<Accounts>,
    clock: Arc<TestClock>,
    recorder: Recorder,
    db: rusqlite::Connection,
    drive: FakeDelivery,
    recording: Recording,
}

impl Delivered {
    fn enqueue(&self) {
        enqueue_delivery(&self.accounts, &self.recording.id, self.clock.now()).unwrap();
    }

    async fn run_queue(&self) {
        run_delivery_queue(&self.accounts, &self.recorder, &self.drive).await;
    }

    fn state(&self) -> RecordingState {
        state_of(&self.accounts, &self.recording.id)
    }

    fn grant(&self) -> (Option<String>, Option<i64>) {
        grant(&self.db, &self.recording.id)
    }

    /// The deadline of every share Drive was asked for, in order.
    fn shared(&self) -> Vec<i64> {
        self.drive.shared_expires_at.lock().unwrap().clone()
    }

    /// The deadline of every extension Drive granted, in order.
    fn extended(&self) -> Vec<i64> {
        self.drive.extended_expires_at.lock().unwrap().clone()
    }

    /// What `scripts/recording-cleanup.sh --expire` writes on the row.
    fn operator_expires(&self, at: i64) {
        self.db
            .execute(
                "UPDATE recordings SET expires_at = ?1, deleted_by = 'operator'",
                [at],
            )
            .unwrap();
    }

    fn summary_expires_at(&self) -> Option<i64> {
        recording_summary(&self.accounts, &self.recording.id, 1)
            .unwrap()
            .unwrap()
            .expires_at
    }
}

/// One queued delivery at `1_000` under `trigger_sql`, run once after the
/// queue row is set to `attempts`.
async fn triggered_delivery(label: &str, trigger_sql: &str, attempts: i64) -> Delivered {
    triggered_delivery_on(FakeDelivery::default(), label, trigger_sql, attempts).await
}

/// The same, against a `drive` the caller has already set up to refuse or
/// lapse.
async fn triggered_delivery_on(
    drive: FakeDelivery,
    label: &str,
    trigger_sql: &str,
    attempts: i64,
) -> Delivered {
    let (scratch, accounts, _provider, clock, recorder) = harness(label);
    let db = scratch.open();
    let recording = transferring(&accounts, &recorder).await;
    db.execute_batch(trigger_sql).unwrap();
    enqueue_delivery(&accounts, &recording.id, 1_000).unwrap();
    db.execute("UPDATE delivery_queue SET attempts = ?1", [attempts])
        .unwrap();
    let delivered = Delivered {
        _scratch: scratch,
        accounts,
        clock,
        recorder,
        db,
        drive,
        recording,
    };
    delivered.run_queue().await;
    delivered
}

/// A trigger that moves the claim once the upload is recorded, then lets
/// `successor` act on the row.
fn reclaim_after_upload(successor: &str) -> String {
    format!(
        "CREATE TRIGGER reclaim_after_upload
         AFTER UPDATE OF drive_upload_pending ON recordings
         WHEN OLD.drive_upload_pending = 1 AND NEW.drive_upload_pending = 0
         BEGIN
             UPDATE delivery_queue SET claim = 'reclaimed' WHERE recording_id = OLD.id;
             {successor}
         END;"
    )
}

/// A trigger that makes the row one an earlier attempt shared: the file is
/// uploaded and the recorded grant has run out. `successor` then acts on the
/// row before this attempt reads it.
fn lapsed_grant_on_stage(successor: &str) -> String {
    format!(
        "CREATE TRIGGER lapsed_grant_on_stage
         AFTER UPDATE OF gcs_object ON recordings
         WHEN NEW.gcs_object IS NOT NULL
         BEGIN
             UPDATE recordings
             SET drive_file_id = 'drive-file-1', drive_upload_pending = 0,
                 drive_permission_id = 'permission-1', drive_permission_expires_at = 1000
             WHERE id = OLD.id;
             {successor}
         END;"
    )
}

/// Shared, then failed at `finish` on its last attempt.
async fn failed_after_share(label: &str) -> Delivered {
    let delivered = triggered_delivery(label, FAIL_ONCE, DELIVERY_ATTEMPTS - 1).await;
    assert_eq!(delivered.state(), RecordingState::Failed);
    delivered
}

/// The same, then retried by an operator once the grant has lapsed, with Drive
/// refusing the fresh share: the row is `transferring` and names no grant.
async fn lapsed_then_refused(label: &str) -> Delivered {
    let delivered = failed_after_share(label).await;
    delivered.clock.advance(RETENTION_SECONDS + 60);
    *delivered.drive.grant_lapsed.lock().unwrap() = true;
    *delivered.drive.refuse_share.lock().unwrap() = true;
    delivered.enqueue();
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.grant(), (None, None));
    delivered
}

#[tokio::test]
async fn transfer_retry_after_share_keeps_the_drive_expiry() {
    let delivered = triggered_delivery("retry-keeps-expiry", FAIL_ONCE, 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.shared(), vec![87_400]);

    // Just above the `min_grant_expiry` boundary (`stored ==
    // min_grant_expiry(now, RETENTION_SECONDS) + 1`), the retry reuses the
    // stored grant.
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS - 1);
    assert_eq!(
        min_grant_expiry(delivered.clock.now(), RETENTION_SECONDS),
        87_399
    );
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), vec![87_400]);
    assert_eq!(delivered.summary_expires_at(), Some(87_400));

    // Calling `deliver_recording` directly with a shorter `retention_seconds`
    // (`7_200`) and a claim from `delivery_queue` derives the reuse floor from
    // `min_grant_expiry(now, retention_seconds)`, so a stored deadline above
    // that floor (`floor + 1`) is reused rather than extended, and one at or
    // below it (`floor`) is extended in place.
    //
    // With a retention shorter than the claim window the floor would fall
    // before `now`; it stays at `now`, so a grant that already expired is
    // extended rather than reused.
    let now = delivered.clock.now();
    let floor = min_grant_expiry(now, 7_200);
    assert_eq!(floor, now + 3_600);
    assert_eq!(min_grant_expiry(now, 1_800), now);
    enqueue_delivery(&delivered.accounts, &delivered.recording.id, now).unwrap();
    let (claimed, claim) = claim_delivery(&delivered.accounts, now).unwrap().unwrap();
    for (stored, retention, extensions) in [
        (floor + 1, 7_200, 1),
        (floor, 7_200, 2),
        (now - 1, 1_800, 3),
    ] {
        delivered
            .db
            .execute(
                "UPDATE recordings
                 SET state = 'transferring', drive_permission_expires_at = ?1
                 WHERE id = ?2",
                (stored, &delivered.recording.id),
            )
            .unwrap();
        assert_eq!(
            deliver_recording(
                &delivered.accounts,
                &delivered.recorder,
                &delivered.drive,
                &claimed,
                "one@example.test",
                retention,
                &claim,
            )
            .await,
            Ok(RecordingState::Ready),
            "stored {stored}, retention {retention}"
        );
        assert_eq!(
            extensions_of(&delivered.drive),
            extensions,
            "stored {stored}, retention {retention}"
        );
    }
}

#[tokio::test]
async fn operator_retry_shortly_before_expiry_extends_grant() {
    let delivered = failed_after_share("operator-retry-extend").await;
    assert_eq!(delivered.shared(), vec![87_400]);

    delivered.clock.advance(86_300);
    delivered.enqueue();
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), vec![87_400, 173_700]);
    assert_eq!(delivered.summary_expires_at(), Some(173_700));
}

#[tokio::test]
async fn operator_expired_failed_row_with_queued_retry_stays_due() {
    let delivered = failed_after_share("operator-expired-queued").await;

    delivered.enqueue();
    delivered.operator_expires(delivered.clock.now());

    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Failed);
    assert_eq!(
        due_for_deletion(&delivered.accounts, delivered.clock.now())
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn retried_delivery_extends_a_grant_at_the_reuse_floor() {
    let delivered = triggered_delivery("reuse-floor-extend", FAIL_ONCE, 0).await;
    assert_eq!(delivered.shared(), vec![87_400]);

    // Once the deadline falls to `min_grant_expiry(now, RETENTION_SECONDS)` (or
    // below it), `share_file` extends the grant in place. When the extension
    // fails, `share_file` stops and leaves the recorded permission and its
    // earlier expiry intact for the next attempt.
    *delivered.drive.refuse_extend.lock().unwrap() = true;
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    assert_eq!(
        min_grant_expiry(delivered.clock.now(), RETENTION_SECONDS),
        87_400
    );
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(extensions_of(&delivered.drive), 2);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(87_400))
    );

    *delivered.drive.refuse_extend.lock().unwrap() = false;
    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[1]);
    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), vec![87_400, expected_expires_at]);
    assert_eq!(delivered.summary_expires_at(), Some(expected_expires_at));
}

#[tokio::test]
async fn retried_delivery_extends_a_grant_with_no_recorded_expiry() {
    let delivered = triggered_delivery("missing-expiry-final-attempt", FAIL_ONCE, 0).await;
    assert_eq!(delivered.shared(), vec![87_400]);

    // An old-format row on its final attempt: `drive_permission_id` is set,
    // `drive_permission_expires_at` is NULL, and no further retry attempt
    // remains.
    delivered
        .db
        .execute(
            "UPDATE recordings SET drive_permission_expires_at = NULL",
            [],
        )
        .unwrap();
    delivered
        .db
        .execute(
            "UPDATE delivery_queue SET attempts = ?1",
            [DELIVERY_ATTEMPTS - 1],
        )
        .unwrap();
    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), vec![87_400, 87_460]);
    assert_eq!(delivered.summary_expires_at(), Some(87_460));
}

#[tokio::test]
async fn finish_refuses_cleared_expiry_without_deleting_the_uploaded_file() {
    let delivered = triggered_delivery(
        "finish-cleared-expiry-keeps-file",
        "CREATE TRIGGER clear_expiry_before_finish
         AFTER UPDATE OF drive_permission_expires_at ON recordings
         WHEN NEW.drive_permission_expires_at IS NOT NULL
         BEGIN
             UPDATE recordings SET drive_permission_expires_at = NULL
             WHERE id = OLD.id;
         END;",
        0,
    )
    .await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share", EXTENDED]
    );
    let (file, retries): (Option<String>, i64) = delivered
        .db
        .query_row(
            "SELECT drive_file_id, retries FROM recordings WHERE id = ?1",
            [&delivered.recording.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (file.as_deref(), retries),
        (Some("drive-file-1"), 1),
        "a concurrent worker clearing only drive_permission_expires_at must fail finish while keeping the file"
    );
    assert_eq!(delivered.grant(), (Some("permission-1".to_string()), None));
}

/// A deadline cannot stand on a row that names no grant, so a statement that
/// clears the id alone is refused rather than leaving the deadline behind.
#[tokio::test]
async fn the_schema_refuses_a_deadline_without_a_grant() {
    let delivered = triggered_delivery("deadline-without-grant", FAIL_ONCE, 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    let cleared = delivered.db.execute(
        "UPDATE recordings SET drive_permission_id = NULL WHERE id = ?1",
        [&delivered.recording.id],
    );
    assert!(
        matches!(
            &cleared,
            Err(rusqlite::Error::SqliteFailure(error, _))
                if error.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_CHECK
        ),
        "a cleared grant must take its deadline with it: {cleared:?}"
    );
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(87_400))
    );
}

#[tokio::test]
async fn finish_leaves_grant_unrevoked_when_another_worker_marks_row_ready() {
    let delivered = triggered_delivery(
        "ready-before-finish",
        "CREATE TRIGGER ready_before_finish
         AFTER UPDATE OF drive_permission_expires_at ON recordings
         WHEN NEW.drive_permission_expires_at IS NOT NULL
         BEGIN
             UPDATE recordings SET state = 'ready'
             WHERE id = OLD.id;
         END;",
        0,
    )
    .await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share", EXTENDED]
    );
}

/// Which of its own grants a worker takes back after the claim moved during its
/// share, for each row a successor can have left. Drive gives one user the same
/// permission id on a file however often it is shared, so the grant stays where
/// the row delivers with that id, or a successor or a retry will ask for it.
#[tokio::test]
async fn a_worker_that_lost_the_row_keeps_only_a_grant_still_delivered_with() {
    const RECORDED: &str =
        "drive_permission_id = 'permission-1', drive_permission_expires_at = 99999";
    const FAILED: &str = "state = 'failed', error = 'drive_failed'";
    const EXPIRED: &str = "expires_at = 1000, deleted_by = 'operator'";
    const WITHDRAWN: &str = "UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1';";
    let row = |columns: &[&str]| {
        format!(
            "UPDATE recordings SET {} WHERE id = OLD.id;",
            columns.join(", ")
        )
    };
    let withdrawn = |columns: &[&str]| format!("{} {WITHDRAWN}", row(columns));
    let recorded = || (Some("permission-1".to_string()), Some(99_999));
    let none = || (None, None);
    use RecordingState::{Failed, Ready, Transferring};

    for (label, successor, state, cleanup, left) in [
        // The successor finishes with the grant it recorded, or shares the same
        // file with the same user and gets this same id.
        (
            "transferring-recorded",
            row(&[RECORDED]),
            Transferring,
            None,
            recorded(),
        ),
        (
            "transferring-none",
            String::new(),
            Transferring,
            None,
            none(),
        ),
        // Delivered with this grant. A ready row that names none is one
        // retention took the grant from, and nobody shares its file again.
        (
            "ready-recorded",
            row(&["state = 'ready'", RECORDED]),
            Ready,
            None,
            recorded(),
        ),
        (
            "ready-none",
            row(&["state = 'ready'"]),
            Ready,
            Some(REVOKED),
            none(),
        ),
        // An operator retry reuses the recorded grant without asking Drive
        // while its deadline holds, or shares again and gets this same id.
        (
            "failed-recorded",
            row(&[FAILED, RECORDED]),
            Failed,
            None,
            recorded(),
        ),
        ("failed-none", row(&[FAILED]), Failed, None, none()),
        // `reopen_delivery` refuses a row an operator expired, so no retry
        // adopts the grant, and everything this worker made goes.
        (
            "expired-recorded",
            row(&[FAILED, EXPIRED, RECORDED]),
            Failed,
            Some(ALL_DELETED),
            none(),
        ),
        (
            "expired-none",
            row(&[FAILED, EXPIRED]),
            Failed,
            Some(ALL_DELETED),
            none(),
        ),
        // A row that failed with no reason is nobody's to retry either.
        (
            "failed-no-reason",
            row(&["state = 'failed'"]),
            Failed,
            Some(ALL_DELETED),
            none(),
        ),
        // Consent withdrawn: the access ends at once, whatever the row says.
        (
            "withdrawn-transferring",
            withdrawn(&[RECORDED]),
            Transferring,
            Some(REVOKED),
            recorded(),
        ),
        (
            "withdrawn-ready",
            withdrawn(&["state = 'ready'", RECORDED]),
            Ready,
            Some(REVOKED),
            recorded(),
        ),
        (
            "withdrawn-failed-recorded",
            withdrawn(&[FAILED, RECORDED]),
            Failed,
            Some(REVOKED),
            recorded(),
        ),
        (
            "withdrawn-failed-none",
            withdrawn(&[FAILED]),
            Failed,
            Some(REVOKED),
            none(),
        ),
    ] {
        let delivered = triggered_delivery(label, &reclaim_after_upload(&successor), 0).await;
        assert_eq!(delivered.state(), state, "{label}");
        let mut calls = vec!["find_file rec-1", "transfer", "share"];
        calls.extend(cleanup);
        assert_eq!(delivered.drive.calls(), calls, "{label}");
        assert_eq!(delivered.grant(), left, "{label}");
    }
}

#[tokio::test]
async fn set_drive_permission_refuses_another_grant_and_revokes_its_own() {
    let delivered = triggered_delivery(
        "another-grant-before-set-permission",
        "CREATE TRIGGER record_another_grant_before_set_permission
         AFTER UPDATE OF drive_upload_pending ON recordings
         WHEN NEW.drive_upload_pending = 0
         BEGIN
             UPDATE recordings
             SET drive_permission_id = 'permission-2', drive_permission_expires_at = 99999
             WHERE id = OLD.id;
         END;",
        0,
    )
    .await;
    assert_eq!(retries(&delivered.db, &delivered.recording.id), (0, None));
    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share", REVOKED]
    );
    assert_eq!(
        delivered.grant(),
        (Some("permission-2".to_string()), Some(99_999))
    );
}

/// Only the claim moves after the grant is recorded. The successor reads that
/// grant from the row and finishes with it, so this worker leaves the row
/// `transferring`, counts no failure, and revokes nothing.
#[tokio::test]
async fn finish_stops_as_lost_when_another_worker_reclaims_the_row() {
    let delivered = triggered_delivery(
        "reclaimed-before-finish",
        "CREATE TRIGGER reclaim_before_finish
         AFTER UPDATE OF drive_permission_expires_at ON recordings
         WHEN NEW.drive_permission_expires_at IS NOT NULL
         BEGIN
             UPDATE delivery_queue SET claim = 'reclaimed'
             WHERE recording_id = OLD.id;
         END;",
        0,
    )
    .await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(retries(&delivered.db, &delivered.recording.id), (0, None));
    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share", EXTENDED]
    );
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(87_400))
    );
}

/// A share that fails after the claim moved is the successor's row to count:
/// the failure write is fenced on the claim like every other write here.
#[tokio::test]
async fn failure_after_the_claim_moved_leaves_the_retry_count_alone() {
    let drive = FakeDelivery::default();
    *drive.refuse_share.lock().unwrap() = true;
    let delivered =
        triggered_delivery_on(drive, "failure-after-reclaim", &reclaim_after_upload(""), 0).await;

    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share"]
    );
    assert_eq!(retries(&delivered.db, &delivered.recording.id), (0, None));
}

/// The extension is this call's, so a withdrawal that wins after it takes the
/// added time back at once rather than leaving it live until retention, also
/// when a successor delivered the row first and the withdrawal left it `ready`.
#[tokio::test]
async fn lost_extension_revokes_the_grant_on_a_withdrawn_row() {
    for (label, state) in [
        ("lost-extension-transferring", RecordingState::Transferring),
        ("lost-extension-ready", RecordingState::Ready),
    ] {
        let trigger_sql = format!(
            "{lapsed}
             CREATE TRIGGER withdraw_after_extend
             AFTER UPDATE OF drive_permission_expires_at ON recordings
             WHEN NEW.drive_permission_expires_at = 87400
             BEGIN
                 UPDATE recordings SET state = '{state}' WHERE id = OLD.id;
                 UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1';
             END;",
            lapsed = lapsed_grant_on_stage(""),
            state = state.as_str(),
        );
        let delivered = triggered_delivery(label, &trigger_sql, 0).await;
        assert_eq!(delivered.state(), state, "{label}");
        assert_eq!(delivered.drive.calls(), vec![EXTENDED, REVOKED], "{label}");
        assert_eq!(
            delivered.grant(),
            (Some("permission-1".to_string()), Some(87_400)),
            "{label}"
        );
    }
}

#[tokio::test]
async fn operator_retry_after_the_grant_lapsed_shares_again() {
    let delivered = failed_after_share("operator-retry-lapsed").await;
    assert_eq!(delivered.shared(), vec![87_400]);

    // More than a day after the share Drive has dropped the grant, and its
    // `permissions.update` answers 404.
    delivered.clock.advance(RETENTION_SECONDS + 60);
    assert!(delivered.clock.now() > 87_400);
    *delivered.drive.grant_lapsed.lock().unwrap() = true;

    // The 404 takes time to arrive, and the fresh grant counts from after it.
    *delivered.drive.on_extend.lock().unwrap() = Some(Box::new({
        let clock = Arc::clone(&delivered.clock);
        move || clock.advance(30)
    }));
    let expected_expires_at = delivered.clock.now() + 30 + RETENTION_SECONDS;
    delivered.enqueue();
    delivered.run_queue().await;

    assert_eq!(delivered.state(), RecordingState::Ready);
    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 3..], [EXTENDED, "share", EXTENDED]);
    assert_eq!(delivered.shared(), vec![87_400, expected_expires_at]);
    assert_eq!(delivered.extended(), vec![87_400, expected_expires_at]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(expected_expires_at))
    );
    assert_eq!(delivered.summary_expires_at(), Some(expected_expires_at));
}

/// A Drive outage after the grant lapsed: the grant is forgotten, the share is
/// refused, and the next retry starts from a row with no grant and shares once.
#[tokio::test]
async fn refused_share_after_the_grant_lapsed_leaves_a_clean_row_for_the_retry() {
    let delivered = lapsed_then_refused("lapsed-then-refused").await;
    assert_eq!(extensions_of(&delivered.drive), 2);

    *delivered.drive.refuse_share.lock().unwrap() = false;
    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    delivered.run_queue().await;

    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    assert_eq!(delivered.state(), RecordingState::Ready);
    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 2..], ["share", EXTENDED]);
    assert_eq!(delivered.extended(), vec![87_400, expected_expires_at]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(expected_expires_at))
    );
    assert_eq!(delivered.summary_expires_at(), Some(expected_expires_at));
}

/// Drive answers the extension and the share alike when the file is gone: the
/// grant is forgotten once, and the attempts run out as for any other refusal.
#[tokio::test]
async fn missing_file_after_the_share_still_ends_drive_failed() {
    let delivered = lapsed_then_refused("file-gone-after-share").await;
    for backoff in DELIVERY_BACKOFF_SECONDS {
        assert_eq!(delivered.state(), RecordingState::Transferring);
        delivered.clock.advance(backoff);
        delivered.run_queue().await;
    }

    assert_eq!(delivered.state(), RecordingState::Failed);
    assert_eq!(
        retries(&delivered.db, &delivered.recording.id).1.as_deref(),
        Some("drive_failed")
    );
    assert_eq!(extensions_of(&delivered.drive), 2);
    assert_eq!(delivered.grant(), (None, None));
}

/// A worker that lost its claim during the share leaves a grant no row names,
/// with that worker's deadline. Sharing again need not move it, so the retry
/// asks Drive for the deadline it records.
#[tokio::test]
async fn retry_moves_an_unrecorded_grant_to_the_deadline_it_records() {
    let delivered = triggered_delivery("unrecorded-grant", &reclaim_after_upload(""), 0).await;
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), Vec::<i64>::new());
    assert_eq!(delivered.grant(), (None, None));

    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400, expected_expires_at]);
    assert_eq!(delivered.extended(), vec![expected_expires_at]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(expected_expires_at))
    );
    assert_eq!(delivered.summary_expires_at(), Some(expected_expires_at));
}

/// Until Drive confirms the deadline of a new grant the row names the grant
/// without one, so the retry extends it rather than trusting the share.
#[tokio::test]
async fn refused_extension_after_the_share_leaves_a_grant_the_retry_extends() {
    let drive = FakeDelivery::default();
    *drive.refuse_extend.lock().unwrap() = true;
    let delivered = triggered_delivery_on(drive, "new-grant-not-extended", "", 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.grant(), (Some("permission-1".to_string()), None));
    assert_eq!(retries(&delivered.db, &delivered.recording.id).0, 1);

    *delivered.drive.refuse_extend.lock().unwrap() = false;
    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400]);
    assert_eq!(delivered.extended(), vec![expected_expires_at]);
    assert_eq!(delivered.summary_expires_at(), Some(expected_expires_at));
}

/// A 404 for the grant Drive has just answered with fails the attempt and
/// leaves no grant on the row, so the retry shares again.
#[tokio::test]
async fn new_grant_drive_does_not_hold_fails_the_attempt() {
    let drive = FakeDelivery::default();
    *drive.grant_lapsed.lock().unwrap() = true;
    let delivered = triggered_delivery_on(drive, "new-grant-gone", "", 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.grant(), (None, None));
    assert_eq!(retries(&delivered.db, &delivered.recording.id).0, 1);

    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Ready);
    assert_eq!(delivered.shared(), vec![87_400, expected_expires_at]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(expected_expires_at))
    );
}

/// The row moves while Drive is being asked for the deadline of a new grant.
/// The grant is already named, so a successor extends it and keeps it, and a
/// withdrawal takes it back at once, whether or not Drive moved the deadline.
#[tokio::test]
async fn worker_that_lost_the_row_before_the_deadline_keeps_only_a_delivered_grant() {
    for (label, moved, cleanup) in [
        (
            "reclaimed-before-deadline",
            "UPDATE delivery_queue SET claim = 'reclaimed' WHERE recording_id = OLD.id;",
            None,
        ),
        (
            "withdrawn-before-deadline",
            "UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1';",
            Some(REVOKED),
        ),
    ] {
        let trigger_sql = format!(
            "CREATE TRIGGER move_row_before_deadline
             AFTER UPDATE OF drive_permission_id ON recordings
             WHEN OLD.drive_permission_id IS NULL AND NEW.drive_permission_id IS NOT NULL
             BEGIN {moved} END;"
        );
        for refused in [false, true] {
            let drive = FakeDelivery::default();
            *drive.refuse_extend.lock().unwrap() = refused;
            let delivered = triggered_delivery_on(drive, label, &trigger_sql, 0).await;
            let mut calls = vec!["find_file rec-1", "transfer", "share", EXTENDED];
            calls.extend(cleanup);
            assert_eq!(delivered.drive.calls(), calls, "{label} refused={refused}");
            assert_eq!(
                delivered.grant(),
                (Some("permission-1".to_string()), None),
                "{label} refused={refused}"
            );
            assert_eq!(
                retries(&delivered.db, &delivered.recording.id),
                (0, None),
                "{label} refused={refused}"
            );
        }
    }
}

/// A withdrawal that came while Drive was asked ends an earlier attempt's grant
/// at once, also when Drive refused to extend it.
#[tokio::test]
async fn refused_extension_revokes_the_grant_on_a_withdrawn_row() {
    let delivered = triggered_delivery("refused-then-withdrawn", FAIL_ONCE, 0).await;
    *delivered.drive.refuse_extend.lock().unwrap() = true;
    *delivered.drive.on_extend.lock().unwrap() = Some(Box::new({
        let path = delivered.db.path().unwrap().to_string();
        move || {
            rusqlite::Connection::open(&path)
                .unwrap()
                .execute(
                    "UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1'",
                    [],
                )
                .unwrap();
        }
    }));
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    delivered.run_queue().await;

    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 2..], [EXTENDED, REVOKED]);
    assert_eq!(retries(&delivered.db, &delivered.recording.id).0, 1);
}

#[tokio::test]
async fn lapsed_grant_stays_recorded_when_the_claim_was_lost() {
    let drive = FakeDelivery::default();
    *drive.grant_lapsed.lock().unwrap() = true;
    let delivered = triggered_delivery_on(
        drive,
        "lapsed-grant-claim-lost",
        &lapsed_grant_on_stage(
            "UPDATE delivery_queue SET claim = 'reclaimed' WHERE recording_id = OLD.id;",
        ),
        0,
    )
    .await;

    assert_eq!(delivered.drive.calls(), vec![EXTENDED]);
    assert_eq!(
        delivered.grant(),
        (Some("permission-1".to_string()), Some(1_000))
    );
}

#[tokio::test]
async fn grant_expiry_stays_hidden_from_summary_until_operator_expiry() {
    let delivered = failed_after_share("grant-hidden-from-summary").await;
    assert_eq!(delivered.summary_expires_at(), None);

    delivered.operator_expires(95_000);
    assert_eq!(delivered.summary_expires_at(), Some(95_000));
}

#[tokio::test]
async fn grant_expiry_does_not_expire_replay_before_delivery() {
    let delivered = failed_after_share("grant-hidden-from-replay").await;
    assert!(!matches!(
        replay_snapshot(&delivered.accounts, "int-1", 1, 90_000).unwrap(),
        Expired
    ));

    delivered.operator_expires(95_000);
    assert!(!matches!(
        replay_snapshot(&delivered.accounts, "int-1", 1, 94_999).unwrap(),
        Expired
    ));
    assert_eq!(
        replay_snapshot(&delivered.accounts, "int-1", 1, 95_000).unwrap(),
        Expired
    );
}
