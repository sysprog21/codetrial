//! The tombstone write, and how it tells its own deletion from somebody
//! else's.

use super::*;

struct Fixed;

impl Clock for Fixed {
    fn now(&self) -> i64 {
        100
    }
}

/// Only the write that moved the row reports `Written`. The caller audits
/// `recording_deleted` on that answer alone, so a second tombstone of the same
/// row has to say it found the deletion already there.
#[test]
fn only_the_first_tombstone_of_a_row_is_written() {
    let accounts = one_ready_recording();

    assert!(matches!(
        tombstone(&accounts, &Fixed, "rec-1", "expiry"),
        Ok(Tombstone::Written)
    ));
    assert!(matches!(
        tombstone(&accounts, &Fixed, "rec-1", "expiry"),
        Ok(Tombstone::AlreadyDeleted)
    ));
}

/// A tombstone clears the Drive file, so it clears the pending flag with it:
/// the table refuses a pending upload that names no file, and a refused
/// tombstone leaves the row holding the recipient's address.
#[test]
fn a_tombstone_clears_an_upload_still_pending() {
    let accounts = one_ready_recording();
    accounts
        .with(|c| {
            c.execute(
                "UPDATE recordings SET drive_file_id = 'drive-file-1', drive_upload_pending = 1
                 WHERE id = 'rec-1'",
                [],
            )
        })
        .unwrap();

    assert!(matches!(
        tombstone(&accounts, &Fixed, "rec-1", "withdrawal"),
        Ok(Tombstone::Written)
    ));
    let pending: bool = accounts
        .with(|c| {
            c.query_row(
                "SELECT drive_upload_pending FROM recordings WHERE id = 'rec-1'",
                [],
                |row| row.get(0),
            )
        })
        .unwrap();
    assert!(!pending);
}

/// A reason the database fails to read is an error, not `expiry`. The
/// tombstone keeps its reason for good, and a withdrawal or an operator's
/// request written down as the deadline says the deadline came when it did
/// not.
#[test]
fn a_deletion_reason_the_database_cannot_read_is_an_error() {
    use crate::recording::store::recording_by_id;
    use crate::recording::summary::deletion_reason;

    let accounts = one_ready_recording();
    let recording = recording_by_id(&accounts, "rec-1").unwrap().unwrap();
    assert_eq!(deletion_reason(&accounts, &recording), Ok("expiry"));

    accounts
        .with(|c| {
            c.execute_batch(
                "ALTER TABLE interviews RENAME COLUMN consent_withdrawn_at TO withdrawn_gone",
            )
        })
        .unwrap();
    assert!(deletion_reason(&accounts, &recording).is_err());
}

/// An account database holding one `ready` recording, `rec-1`.
fn one_ready_recording() -> Accounts {
    let accounts = Accounts::open(crate::accounts::GitHubLoginConfig {
        oauth: None,
        session_secret: "tombstone".into(),
        db_path: ":memory:".into(),
        oauth_base_url: String::new(),
        api_base_url: String::new(),
    })
    .unwrap();
    accounts.initialize_schema().unwrap();
    accounts
        .with(|c| {
            c.execute_batch(
                "INSERT INTO users(id,github_id,login,created_at,updated_at) VALUES(1,1,'alice',1,1)",
            )
        })
        .unwrap();
    crate::accounts::interviews::create_interview(&accounts, "int-1", 1, "2026-08-21", 5).unwrap();
    accounts
        .with(|c| {
            c.execute(
                "INSERT INTO recordings (id, account_id, interview_id, room_name, idempotency_key,
                    recipient_email, state, created_at, updated_at)
                 VALUES ('rec-1', 1, 'int-1', 'interview-aaa', 'k', 'one@example.test', 'ready', 20, 20)",
                [],
            )
        })
        .unwrap();
    accounts
}
