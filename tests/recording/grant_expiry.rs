//! Preserving the Drive permission deadline across delivery retries, and
//! moving a grant whose deadline left the reuse window.

use std::sync::{Arc, Mutex};

use codetrial::accounts::Accounts;
use codetrial::recording::{
    Clock, DELIVERY_ATTEMPTS, DELIVERY_BACKOFF_SECONDS, DELIVERY_CLAIM_SECONDS, Failure,
    RETENTION_SECONDS, Recorder, Recording, RecordingState, SnapshotView::Expired,
    due_for_deletion, enqueue_delivery, min_grant_expiry, recording_summary, replay_snapshot,
    run_delivery_queue,
};

use super::{audit_lines, delivery_failed_lines};
use crate::Scratch;
use crate::failure::{EXTENDED, FakeDelivery, deliver_for, grant, transferring};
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

/// The id of the one grant `FakeDelivery` answers every share with.
const PERMISSION: &str = "permission-1";

/// The deadline of the grant `lapsed_grant_on_stage` records, long past.
const LAPSED_DEADLINE: i64 = 1;

/// What `Delivered::grant` answers while the row names that grant.
fn held(expires_at: Option<i64>) -> (Option<String>, Option<i64>) {
    (Some(PERMISSION.to_string()), expires_at)
}

/// A clock that moves on one second after each reading.
struct TickingClock(Mutex<i64>);

impl Clock for TickingClock {
    fn now(&self) -> i64 {
        let mut next = self.0.lock().unwrap();
        *next += 1;
        *next - 1
    }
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
    /// The deadline the first attempt asks Drive for, set before a test moves
    /// the clock.
    first_deadline: i64,
}

impl Delivered {
    fn enqueue(&self) {
        enqueue_delivery(&self.accounts, &self.recording.id, self.clock.now()).unwrap();
    }

    async fn run_queue(&self) {
        run_delivery_queue(&self.accounts, &self.recorder, &self.drive).await;
    }

    /// Runs the queue `wait` seconds on, and answers with the deadline a fresh
    /// or extended grant gets on that run.
    async fn retry_after(&self, wait: i64) -> i64 {
        self.clock.advance(wait);
        let expires_at = self.clock.now() + RETENTION_SECONDS;
        self.run_queue().await;
        expires_at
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

    /// Every extension asked of Drive, refused ones included.
    fn extension_count(&self) -> usize {
        self.drive
            .calls()
            .into_iter()
            .filter(|call| call == EXTENDED)
            .count()
    }

    /// The failed deliveries the row counts, and the reason it carries.
    fn retries(&self) -> (i64, Option<String>) {
        self.db
            .query_row(
                "SELECT retries, error FROM recordings WHERE id = ?1",
                [&self.recording.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    }

    /// Delivers once more with `retention`, under a claim of its own, after
    /// recording a grant that runs until `stored`. The queue row is gone
    /// afterwards.
    async fn redeliver(&self, stored: i64, retention: i64) -> Result<RecordingState, Failure> {
        self.db
            .execute(
                "UPDATE recordings
                 SET state = 'transferring', drive_permission_expires_at = ?1
                 WHERE id = ?2",
                (stored, &self.recording.id),
            )
            .unwrap();
        self.db.execute("DELETE FROM delivery_queue", []).unwrap();
        deliver_for(
            &self.accounts,
            &self.recorder,
            &self.drive,
            &self.recording,
            retention,
        )
        .await
    }

    /// Delivered, with `expected_expires_at` on the grant and in the summary.
    #[track_caller]
    fn assert_ready_with(&self, expected_expires_at: i64) {
        assert_eq!(self.state(), RecordingState::Ready);
        assert_eq!(self.grant(), held(Some(expected_expires_at)));
        assert_eq!(self.summary_expires_at(), Some(expected_expires_at));
    }

    /// Delivered with the grant of the first attempt, moved to
    /// `expected_expires_at` without another share.
    #[track_caller]
    fn assert_extended_in_place(&self, expected_expires_at: i64) {
        self.assert_ready_with(expected_expires_at);
        assert_eq!(self.shared(), vec![self.first_deadline]);
        assert_eq!(
            self.extended(),
            vec![self.first_deadline, expected_expires_at]
        );
    }

    /// Runs `sql` while Drive is being asked for the next extension.
    fn during_extension(&self, sql: &'static str) {
        let path = self.db.path().unwrap().to_string();
        *self.drive.on_extend.lock().unwrap() = Some(Box::new(move || {
            rusqlite::Connection::open(&path)
                .unwrap()
                .execute_batch(sql)
                .unwrap();
        }));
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

/// One delivery queued at the clock's starting time under `trigger_sql`, run
/// once after the queue row is set to `attempts`.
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
    let started_at = clock.now();
    enqueue_delivery(&accounts, &recording.id, started_at).unwrap();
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
        first_deadline: started_at + RETENTION_SECONDS,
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
                 drive_permission_id = 'permission-1',
                 drive_permission_expires_at = {LAPSED_DEADLINE}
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
    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 2..], [EXTENDED, "share"]);
    delivered
}

#[tokio::test]
async fn transfer_retry_after_share_keeps_the_drive_expiry() {
    let delivered = triggered_delivery("retry-keeps-expiry", FAIL_ONCE, 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);

    // Just above the `min_grant_expiry` boundary (`stored ==
    // min_grant_expiry(now, RETENTION_SECONDS) + 1`), the retry reuses the
    // stored grant.
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS - 1);
    assert_eq!(
        min_grant_expiry(delivered.clock.now(), RETENTION_SECONDS),
        delivered.first_deadline - 1
    );
    delivered.run_queue().await;
    delivered.assert_ready_with(delivered.first_deadline);
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);
    assert_eq!(delivered.extended(), vec![delivered.first_deadline]);

    // A shorter retention (`7_200`) moves both ends of the reuse window with
    // it: above `min_grant_expiry(now, retention)` and no later than `now +
    // retention` the stored deadline stays, and outside it the grant is moved
    // to `now + retention`, a day-long one included.
    //
    // With a retention shorter than the claim window the floor would fall
    // before `now`; it stays at `now`, so a grant that already expired is
    // extended rather than reused.
    let now = delivered.clock.now();
    let floor = min_grant_expiry(now, 7_200);
    assert_eq!(floor, now + 3_600);
    assert_eq!(min_grant_expiry(now, 1_800), now);
    for (stored, retention, expected_expires_at, extensions) in [
        (floor + 1, 7_200, floor + 1, 1),
        (floor, 7_200, now + 7_200, 2),
        (now - 1, 1_800, now + 1_800, 3),
        (now + 7_200, 7_200, now + 7_200, 3),
        (now + 7_201, 7_200, now + 7_200, 4),
        (now + RETENTION_SECONDS, 7_200, now + 7_200, 5),
    ] {
        let case = format!("stored {stored}, retention {retention}");
        assert_eq!(
            delivered.redeliver(stored, retention).await,
            Ok(RecordingState::Ready),
            "{case}"
        );
        assert_eq!(delivered.extension_count(), extensions, "{case}");
        assert_eq!(delivered.grant().1, Some(expected_expires_at), "{case}");
        assert_eq!(
            delivered.summary_expires_at(),
            Some(expected_expires_at),
            "{case}"
        );
    }
}

/// A grant with one second left passes the reuse check and expires by the
/// finish, which reads the clock again. That is a failed attempt: the row does
/// not become `ready` with a deadline already past, and the retry extends.
#[tokio::test]
async fn reused_grant_that_expires_before_the_finish_is_retried() {
    let mut delivered = triggered_delivery("expired-before-finish", FAIL_ONCE, 0).await;
    let now = delivered.clock.now();
    let clock = std::mem::replace(
        &mut delivered.recorder.clock,
        Arc::new(TickingClock(Mutex::new(now))),
    );
    assert_eq!(
        delivered.redeliver(now + 2, 1_800).await,
        Err(Failure::Drive)
    );
    delivered.recorder.clock = clock;
    assert_eq!(delivered.extension_count(), 1);
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.retries().0, 2);
    assert_eq!(delivered.grant(), held(Some(now + 2)));

    delivered.enqueue();
    let expected_expires_at = delivered.retry_after(DELIVERY_CLAIM_SECONDS).await;
    delivered.assert_extended_in_place(expected_expires_at);
}

#[tokio::test]
async fn operator_retry_shortly_before_expiry_extends_grant() {
    let delivered = failed_after_share("operator-retry-extend").await;
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);

    delivered.clock.advance(RETENTION_SECONDS - 100);
    let expected_expires_at = delivered.clock.now() + RETENTION_SECONDS;
    delivered.enqueue();
    delivered.run_queue().await;
    delivered.assert_extended_in_place(expected_expires_at);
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
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);

    // Once the deadline falls to `min_grant_expiry(now, RETENTION_SECONDS)` (or
    // below it), `share_file` extends the grant in place. When the extension
    // fails, `share_file` stops and leaves the recorded permission without a
    // deadline, so the next attempt extends it.
    *delivered.drive.refuse_extend.lock().unwrap() = true;
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    assert_eq!(
        min_grant_expiry(delivered.clock.now(), RETENTION_SECONDS),
        delivered.first_deadline
    );
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.extension_count(), 2);
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);
    assert_eq!(delivered.grant(), held(None));

    *delivered.drive.refuse_extend.lock().unwrap() = false;
    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[1]).await;
    delivered.assert_extended_in_place(expected_expires_at);
}

#[tokio::test]
async fn retried_delivery_extends_a_grant_with_no_recorded_expiry() {
    let delivered = triggered_delivery("missing-expiry-final-attempt", FAIL_ONCE, 0).await;
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);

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
    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[0]).await;
    delivered.assert_extended_in_place(expected_expires_at);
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
    assert_eq!(delivered.grant(), held(None));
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
    assert_eq!(delivered.grant(), held(Some(delivered.first_deadline)));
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
    let recorded = || held(Some(99_999));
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
    assert_eq!(delivered.retries(), (0, None));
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
    assert_eq!(delivered.retries(), (0, None));
    assert_eq!(
        delivered.drive.calls(),
        vec!["find_file rec-1", "transfer", "share", EXTENDED]
    );
    assert_eq!(delivered.grant(), held(Some(delivered.first_deadline)));
}

/// The lost finish above is the one lost race with no failure line: the row is
/// somebody else's, and an operator counting failures would count theirs.
#[test]
fn a_lost_finish_writes_only_its_lost_line() {
    let (lines, stderr) =
        audit_lines("grant_expiry::finish_stops_as_lost_when_another_worker_reclaims_the_row");
    let events = lines
        .iter()
        .map(|line| (line["event"].as_str(), line["step"].as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        events,
        [(Some("recording_delivery_lost"), Some("finish"))],
        "{stderr}"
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
    assert_eq!(delivered.retries(), (0, None));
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
             WHEN NEW.drive_permission_expires_at > {LAPSED_DEADLINE}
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
            held(Some(delivered.first_deadline)),
            "{label}"
        );
    }
}

/// A grant this call only reused is not its to take back: a withdrawal that
/// wins at the finish leaves it to the deletion that withdrawal makes due.
#[tokio::test]
async fn lost_reuse_leaves_the_grant_on_a_withdrawn_row() {
    let delivered = triggered_delivery("lost-reuse", FAIL_ONCE, 0).await;
    let before = delivered.drive.calls();
    delivered
        .db
        .execute_batch(
            "CREATE TRIGGER withdraw_at_finish BEFORE UPDATE OF state ON recordings
             WHEN NEW.state = 'ready'
             BEGIN
                 UPDATE interviews SET consent_withdrawn_at = 1060 WHERE id = 'int-1';
                 SELECT RAISE(IGNORE);
             END;",
        )
        .unwrap();

    delivered.clock.advance(DELIVERY_BACKOFF_SECONDS[0]);
    delivered.run_queue().await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.retries().0, 1);
    assert_eq!(delivered.drive.calls(), before);
    assert_eq!(delivered.grant(), held(Some(delivered.first_deadline)));
}

#[tokio::test]
async fn operator_retry_after_the_grant_lapsed_shares_again() {
    let delivered = failed_after_share("operator-retry-lapsed").await;
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);

    // More than a day after the share Drive has dropped the grant, and its
    // `permissions.update` answers 404.
    delivered.clock.advance(RETENTION_SECONDS + 60);
    assert!(delivered.clock.now() > delivered.first_deadline);
    *delivered.drive.grant_lapsed.lock().unwrap() = true;

    // The 404 takes time to arrive, and the fresh grant counts from after it.
    *delivered.drive.on_extend.lock().unwrap() = Some(Box::new({
        let clock = Arc::clone(&delivered.clock);
        move || clock.advance(30)
    }));
    let expected_expires_at = delivered.clock.now() + 30 + RETENTION_SECONDS;
    delivered.enqueue();
    delivered.run_queue().await;

    delivered.assert_ready_with(expected_expires_at);
    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 3..], [EXTENDED, "share", EXTENDED]);
    assert_eq!(
        delivered.shared(),
        vec![delivered.first_deadline, expected_expires_at]
    );
    assert_eq!(
        delivered.extended(),
        vec![delivered.first_deadline, expected_expires_at]
    );
}

/// A Drive outage after the grant lapsed: the grant is forgotten, the share is
/// refused, and the next retry starts from a row with no grant and shares once.
#[tokio::test]
async fn refused_share_after_the_grant_lapsed_leaves_a_clean_row_for_the_retry() {
    let delivered = lapsed_then_refused("lapsed-then-refused").await;
    assert_eq!(delivered.extension_count(), 2);

    *delivered.drive.refuse_share.lock().unwrap() = false;
    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[0]).await;
    delivered.assert_ready_with(expected_expires_at);
    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 2..], ["share", EXTENDED]);
    assert_eq!(
        delivered.extended(),
        vec![delivered.first_deadline, expected_expires_at]
    );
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
    assert_eq!(delivered.retries().1.as_deref(), Some("drive_failed"));
    assert_eq!(delivered.extension_count(), 2);
    assert_eq!(delivered.grant(), (None, None));
}

/// A worker that lost its claim during the share leaves a grant no row names,
/// with that worker's deadline. Sharing again need not move it, so the retry
/// asks Drive for the deadline it records.
#[tokio::test]
async fn retry_moves_an_unrecorded_grant_to_the_deadline_it_records() {
    let delivered = triggered_delivery("unrecorded-grant", &reclaim_after_upload(""), 0).await;
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);
    assert_eq!(delivered.extended(), Vec::<i64>::new());
    assert_eq!(delivered.grant(), (None, None));

    let expected_expires_at = delivered.retry_after(DELIVERY_CLAIM_SECONDS).await;
    delivered.assert_ready_with(expected_expires_at);
    assert_eq!(
        delivered.shared(),
        vec![delivered.first_deadline, expected_expires_at]
    );
    assert_eq!(delivered.extended(), vec![expected_expires_at]);
}

/// Until Drive confirms the deadline of a new grant the row names the grant
/// without one, so the retry extends it rather than trusting the share.
#[tokio::test]
async fn refused_extension_after_the_share_leaves_a_grant_the_retry_extends() {
    let drive = FakeDelivery::default();
    *drive.refuse_extend.lock().unwrap() = true;
    let delivered = triggered_delivery_on(drive, "new-grant-not-extended", "", 0).await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.grant(), held(None));
    assert_eq!(delivered.retries().0, 1);

    *delivered.drive.refuse_extend.lock().unwrap() = false;
    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[0]).await;
    delivered.assert_ready_with(expected_expires_at);
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);
    assert_eq!(delivered.extended(), vec![expected_expires_at]);
}

/// Drive confirmed the deadline and the row could not record it. The row still
/// names the grant without one, so the retry extends it and does not share.
#[tokio::test]
async fn unrecorded_deadline_after_the_extension_is_extended_again() {
    let delivered = triggered_delivery(
        "confirmed-deadline-not-recorded",
        "CREATE TRIGGER reject_first_deadline
         BEFORE UPDATE OF drive_permission_expires_at ON recordings
         WHEN NEW.drive_permission_expires_at IS NOT NULL AND OLD.retries = 0
         BEGIN SELECT RAISE(FAIL, 'deadline'); END;",
        0,
    )
    .await;
    assert_eq!(delivered.state(), RecordingState::Transferring);
    assert_eq!(delivered.extended(), vec![delivered.first_deadline]);
    assert_eq!(delivered.grant(), held(None));
    assert_eq!(delivered.retries().0, 1);

    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[0]).await;
    delivered.assert_extended_in_place(expected_expires_at);
}

/// Drive moved a recorded grant and the row could not record it, so the old
/// deadline is no longer the one Drive holds. By the retry it would lie inside
/// the reuse window, whether Drive ends the access before it (a retention
/// shortened since the grant) or after it (one lengthened, then shortened).
#[tokio::test]
async fn recorded_deadline_is_not_reused_after_an_unrecorded_move() {
    for (label, past_window, retention) in [
        ("moved-earlier", DELIVERY_CLAIM_SECONDS, RETENTION_SECONDS),
        ("moved-later", 1, RETENTION_SECONDS + 7_200),
    ] {
        let delivered = triggered_delivery(label, FAIL_ONCE, 0).await;
        let stored = delivered.first_deadline + past_window;
        let moved = delivered.clock.now() + retention;
        delivered
            .db
            .execute_batch(&format!(
                "CREATE TRIGGER reject_moved_deadline
                 BEFORE UPDATE OF drive_permission_expires_at ON recordings
                 WHEN NEW.drive_permission_expires_at = {moved} AND OLD.retries = 1
                 BEGIN SELECT RAISE(FAIL, 'deadline'); END;"
            ))
            .unwrap();
        assert_eq!(
            delivered.redeliver(stored, retention).await,
            Err(Failure::Drive),
            "{label}"
        );
        assert_eq!(
            delivered.extended(),
            vec![delivered.first_deadline, moved],
            "{label}"
        );
        assert_eq!(delivered.grant(), held(None), "{label}");

        delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
        let now = delivered.clock.now();
        assert!(stored > min_grant_expiry(now, RETENTION_SECONDS), "{label}");
        assert!(stored <= now + RETENTION_SECONDS, "{label}");
        delivered.enqueue();
        delivered.run_queue().await;
        assert_eq!(delivered.state(), RecordingState::Ready, "{label}");
        assert_eq!(
            delivered.extended(),
            vec![delivered.first_deadline, moved, now + RETENTION_SECONDS],
            "{label}"
        );
        assert_eq!(
            delivered.summary_expires_at(),
            Some(now + RETENTION_SECONDS),
            "{label}"
        );
    }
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
    assert_eq!(delivered.retries().0, 1);

    let expected_expires_at = delivered.retry_after(DELIVERY_BACKOFF_SECONDS[0]).await;
    delivered.assert_ready_with(expected_expires_at);
    assert_eq!(
        delivered.shared(),
        vec![delivered.first_deadline, expected_expires_at]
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
            assert_eq!(delivered.grant(), held(None), "{label} refused={refused}");
            assert_eq!(delivered.retries(), (0, None), "{label} refused={refused}");
        }
    }
}

/// A withdrawal that came while Drive was asked ends an earlier attempt's grant
/// at once, also when Drive refused to extend it.
#[tokio::test]
async fn refused_extension_revokes_the_grant_on_a_withdrawn_row() {
    let delivered = triggered_delivery("refused-then-withdrawn", FAIL_ONCE, 0).await;
    *delivered.drive.refuse_extend.lock().unwrap() = true;
    delivered
        .during_extension("UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1'");
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    delivered.run_queue().await;

    let calls = delivered.drive.calls();
    assert_eq!(&calls[calls.len() - 2..], [EXTENDED, REVOKED]);
    assert_eq!(delivered.retries().0, 1);
}

/// A refused extension while the row is still this attempt's, after the claim
/// moved, and with a database that cannot tell the two apart. The test below
/// reads the audit lines this writes.
#[tokio::test]
async fn a_refused_extension_fails_the_delivery() {
    for (label, meanwhile, retries) in [
        ("refused-owned", "SELECT 1", 1),
        (
            "refused-reclaimed",
            "UPDATE delivery_queue SET claim = 'reclaimed'",
            0,
        ),
        (
            "refused-unreadable",
            "ALTER TABLE interviews RENAME TO unreadable",
            0,
        ),
    ] {
        let delivered = triggered_delivery(label, "", 0).await;
        *delivered.drive.refuse_extend.lock().unwrap() = true;
        delivered.during_extension(meanwhile);
        let before = delivered.drive.calls().len();
        assert_eq!(
            delivered
                .redeliver(delivered.clock.now(), RETENTION_SECONDS)
                .await,
            Err(Failure::Drive),
            "{label}"
        );
        assert_eq!(&delivered.drive.calls()[before..], [EXTENDED], "{label}");
        assert_eq!(delivered.retries().0, retries, "{label}");
    }
}

/// One refusal is one line, whatever the claim turns out to be: an operator
/// counts these lines. A database that could not say is named on the same line.
#[test]
fn a_refused_extension_writes_one_audit_line() {
    let (failed, stderr) =
        delivery_failed_lines("grant_expiry::a_refused_extension_fails_the_delivery");
    let lines = failed
        .iter()
        .map(|line| (line["step"].as_str(), line["error"].as_str()))
        .collect::<Vec<_>>();
    let refused = "the permission extension was refused";
    let unreadable =
        format!("{refused}; the claim could not be read after it: no such table: interviews");
    assert_eq!(
        lines,
        [refused, refused, &unreadable].map(|error| (Some("extend_permission"), Some(error))),
        "{stderr}"
    );
}

/// A worker that lost the row before it asked Drive extends nothing and leaves
/// the recorded deadline to the successor. A withdrawal still ends the grant at
/// once.
#[tokio::test]
async fn worker_that_lost_the_row_does_not_extend_its_grant() {
    let withdraw_at_clear = "
        CREATE TRIGGER withdraw_at_clear
        BEFORE UPDATE OF drive_permission_expires_at ON recordings
        WHEN NEW.drive_permission_expires_at IS NULL
        BEGIN
            UPDATE interviews SET consent_withdrawn_at = 1000 WHERE id = 'int-1';
            SELECT RAISE(IGNORE);
        END;";
    for (label, trigger_sql, calls) in [
        (
            "reclaimed-before-extension",
            lapsed_grant_on_stage(
                "UPDATE delivery_queue SET claim = 'reclaimed' WHERE recording_id = OLD.id;",
            ),
            vec![],
        ),
        (
            "withdrawn-before-extension",
            format!("{}{withdraw_at_clear}", lapsed_grant_on_stage("")),
            vec![REVOKED],
        ),
    ] {
        let delivered = triggered_delivery(label, &trigger_sql, 0).await;
        assert_eq!(delivered.drive.calls(), calls, "{label}");
        assert_eq!(delivered.grant(), held(Some(LAPSED_DEADLINE)), "{label}");
        assert_eq!(delivered.retries(), (0, None), "{label}");
    }
}

/// The claim moves while Drive answers that the grant is gone: the row is the
/// successor's, and so is forgetting the grant it names.
#[tokio::test]
async fn lapsed_grant_stays_recorded_when_the_claim_was_lost() {
    let delivered = triggered_delivery("lapsed-grant-claim-lost", FAIL_ONCE, 0).await;
    *delivered.drive.grant_lapsed.lock().unwrap() = true;
    delivered.during_extension("UPDATE delivery_queue SET claim = 'reclaimed'");
    delivered.clock.advance(DELIVERY_CLAIM_SECONDS);
    delivered.run_queue().await;

    assert_eq!(delivered.extension_count(), 2);
    assert_eq!(delivered.shared(), vec![delivered.first_deadline]);
    assert_eq!(delivered.grant(), held(None));
    assert_eq!(delivered.retries().0, 1);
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
        replay_snapshot(&delivered.accounts, "int-1", 1, delivered.first_deadline).unwrap(),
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
