//! The operator's retention cleanup script, run against a scratch database.

use std::path::Path;

use codetrial::accounts::Accounts;
use codetrial::recording::{
    Clock, RETENTION_SECONDS, due_for_deletion, enqueue_delivery, run_delivery_queue,
    sweep_recordings,
};

use crate::failure::{FakeDelivery, transferring};
use crate::lifecycle::harness;

/// `scripts/recording-cleanup.sh`, found only where the `sqlite3` it runs is
/// installed.
pub(crate) struct CleanupScript;

impl CleanupScript {
    /// `None`, and a skip on stderr, without `sqlite3`. CI installs it, so a
    /// skip there hides a lost test and fails instead.
    pub(crate) fn find() -> Option<Self> {
        let missing = std::process::Command::new("sh")
            .args(["-c", "command -v sqlite3"])
            .output()
            .map(|out| !out.status.success())
            .unwrap_or(true);
        if missing {
            assert_ne!(
                std::env::var("CI").as_deref(),
                Ok("true"),
                "sqlite3 is not installed, and CI must run this test"
            );
            eprintln!("skipping: sqlite3 is not installed");
            return None;
        }
        Some(Self)
    }

    /// Runs the script on the database at `db` with `args` after it.
    pub(crate) fn run(&self, db: &Path, args: &[&str]) -> std::process::Output {
        std::process::Command::new("sh")
            .arg("./scripts/recording-cleanup.sh")
            .arg("--db")
            .arg(db)
            .args(args)
            .output()
            .unwrap()
    }

    /// The ids the script lists as due at `now`, which have to be the rows the
    /// sweeper would take. It says so in words when there are none.
    fn due(&self, db: &Path, accounts: &Accounts, now: i64) -> Vec<String> {
        let out = self.run(db, &["--now", &now.to_string()]);
        assert!(out.status.success(), "{out:?}");
        let stdout = String::from_utf8(out.stdout).unwrap();
        assert!(
            !stdout.trim().is_empty(),
            "the cleanup script produced no listing at {now}"
        );
        let listed: Vec<String> = match stdout.trim() {
            "nothing is due for deletion" => Vec::new(),
            ids => ids.lines().map(str::to_string).collect(),
        };
        let swept: Vec<String> = due_for_deletion(accounts, now)
            .unwrap()
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(listed, swept, "the script and the sweeper at {now}");
        listed
    }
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

    let due = |now: i64| script.due(scratch.path(), &accounts, now);
    let killed_at = clock.now();
    assert!(due(killed_at + RETENTION_SECONDS - 1).is_empty());
    assert_eq!(
        due(killed_at + RETENTION_SECONDS),
        [recording.id.as_str()],
        "the killed delivery's Drive file is due"
    );

    // A deletion that failed halfway is due on its own, with no deadline.
    scratch.run(
        "UPDATE recordings SET state = 'cleanup_failed', error = 'cleanup_failed'
             WHERE id = ?1",
        [&recording.id],
    );
    assert_eq!(
        due(killed_at),
        [recording.id.as_str()],
        "a partial deletion resumes"
    );
}

/// The script measures a failed delivery's window with the server's number.
#[test]
fn the_cleanup_script_retention_is_the_servers() {
    assert!(
        std::fs::read_to_string("./scripts/recording-cleanup.sh")
            .unwrap()
            .contains(&format!("\nretention={RETENTION_SECONDS}\n")),
        "recording-cleanup.sh retention must match RETENTION_SECONDS"
    );
}

/// An operator's deadline decides when a failed row is due, and without one the
/// retention window does. The deadline Drive holds on the grant decides
/// neither: every failed row here carries one long past.
#[tokio::test]
async fn the_cleanup_script_follows_the_deadline_of_a_failed_row() {
    let Some(script) = CleanupScript::find() else {
        return;
    };
    let (scratch, accounts, _provider, clock, recorder) = harness("cleanup-script-deadline");
    let recording = transferring(&accounts, &recorder).await;
    let db = scratch.open();
    let due = |now: i64| script.due(scratch.path(), &accounts, now);
    let listed = |is_due: bool| {
        if is_due {
            vec![recording.id.clone()]
        } else {
            vec![]
        }
    };

    for (expires_at, is_due) in [(None, true), (Some(5), true), (Some(100), false)] {
        db.execute(
            "UPDATE recordings
             SET state = 'cleanup_failed', error = 'cleanup_failed', expires_at = ?2
             WHERE id = ?1",
            (&recording.id, expires_at),
        )
        .unwrap();
        assert_eq!(due(9), listed(is_due), "cleanup_failed, {expires_at:?}");
    }

    let failed_at = clock.now();
    let window = failed_at + RETENTION_SECONDS;
    for (expires_at, before, at) in [
        (None, false, true),
        (Some(500), true, true),
        (Some(window + 100), false, false),
    ] {
        db.execute(
            "UPDATE recordings
             SET state = 'failed', error = 'drive_failed', updated_at = ?3,
                 expires_at = ?2, drive_permission_id = 'permission-1',
                 drive_permission_expires_at = 1
             WHERE id = ?1",
            (&recording.id, expires_at, failed_at),
        )
        .unwrap();
        assert_eq!(due(window - 1), listed(before), "failed, {expires_at:?}");
        assert_eq!(due(window), listed(at), "failed, {expires_at:?}");
    }

    let expired_at = failed_at + 50;
    let expired = script.run(
        scratch.path(),
        &["--now", &expired_at.to_string(), "--expire", &recording.id],
    );
    assert!(expired.status.success(), "{expired:?}");
    assert_eq!(
        due(expired_at),
        listed(true),
        "--expire makes a failed row due at once"
    );
}
