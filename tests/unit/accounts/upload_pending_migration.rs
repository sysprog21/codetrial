//! The `upload_pending_migration_tests` module of `src/accounts/schema.rs`,
//! kept apart because `scripts/check-rust-style.py` holds
//! `schema.migration_tests.rs` to its committed size.

use super::*;
use crate::accounts::{Accounts, GitHubLoginConfig};

/// A version 15 database already holds delivered recordings. Their files were
/// written down only after the upload finished, so the upgrade must keep each
/// row and must not mark its file as still waiting for bytes, or the next
/// delivery would send them again. Nor does a row come out of the upgrade
/// with a Drive create to wait for: that would hold its deletion behind a
/// file it already names.
#[test]
fn an_existing_recording_keeps_its_file_and_owes_no_upload() {
    let accounts = Accounts::open(GitHubLoginConfig {
        oauth: None,
        session_secret: "migration".into(),
        db_path: ":memory:".into(),
        oauth_base_url: String::new(),
        api_base_url: String::new(),
    })
    .unwrap();
    accounts
        .with(|connection| {
            for migration in &ACCOUNT_MIGRATIONS[..15] {
                connection.execute_batch(migration)?;
            }
            connection.execute_batch(
                "PRAGMA user_version = 15;
                 INSERT INTO users (id, github_id, login, created_at, updated_at)
                 VALUES (1, 1, 'octo', 1, 1);
                 INSERT INTO interviews (id, account_id, consent_version, consent_at)
                 VALUES ('int-1', 1, 'v1', 1);
                 INSERT INTO recordings (id, account_id, interview_id, room_name,
                     idempotency_key, recipient_email, state, drive_file_id,
                     drive_permission_id, created_at, updated_at)
                 VALUES ('rec-1', 1, 'int-1', 'interview-aaa', 'k', 'one@example.test',
                     'ready', 'drive-file-1', 'permission-1', 20, 20);",
            )
        })
        .unwrap();

    accounts.initialize_schema().unwrap();

    accounts
        .with(|connection| {
            let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            assert_eq!(version, ACCOUNT_SCHEMA_VERSION);
            let row: (String, String, Option<String>, i64, Option<i64>) = connection.query_row(
                "SELECT state, drive_file_id, drive_permission_id, drive_upload_pending,
                        drive_create_sent_at
                 FROM recordings WHERE id = 'rec-1'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )?;
            assert_eq!(
                row,
                (
                    "ready".to_string(),
                    "drive-file-1".to_string(),
                    Some("permission-1".to_string()),
                    0,
                    None
                ),
                "no create is owed a wait for a file the row already names"
            );

            // The new column's rule holds for the rows that were already there:
            // a pending upload has to name its file.
            let refused = connection.execute(
                "UPDATE recordings SET drive_file_id = NULL, drive_upload_pending = 1
                 WHERE id = 'rec-1'",
                [],
            );
            assert!(refused.is_err(), "a pending upload named no file");
            Ok(())
        })
        .unwrap();
}

/// A version 16 database can hold an in-flight delivery that already recorded
/// `drive_permission_id` before the deadline column existed. Upgrading to
/// version 17 adds `drive_permission_expires_at` as NULL on that row so the
/// next retry takes the unrecorded-expiry extension path.
#[test]
fn an_existing_transfer_keeps_its_permission_with_no_recorded_expiry_on_upgrade() {
    let path = super::migration_tests::scratch("drive-permission-expiry");
    initialize_account_database(&path).unwrap();
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO users (id, github_id, login, created_at, updated_at)
                 VALUES (1, 1, 'octo', 1, 1);
                 INSERT INTO interviews (id, account_id, consent_version, consent_at)
                 VALUES ('int-1', 1, 'v1', 1);
                 INSERT INTO recordings (id, account_id, interview_id, room_name,
                     idempotency_key, recipient_email, state, drive_file_id,
                     drive_permission_id, created_at, updated_at)
                 VALUES ('rec-1', 1, 'int-1', 'interview-aaa', 'k', 'one@example.test',
                     'transferring', 'drive-file-1', 'permission-1', 20, 20);",
            )
            .unwrap();
    }
    super::migration_tests::rewind_to(&path, 16);
    let columns: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('recordings')
             WHERE name = 'drive_permission_expires_at'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        columns, 0,
        "the fixture did not drop drive_permission_expires_at at version 16"
    );

    initialize_account_database(&path).unwrap();

    assert_eq!(
        super::migration_tests::user_version(&path),
        ACCOUNT_SCHEMA_VERSION
    );
    let row: (String, Option<String>, Option<i64>) = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT state, drive_permission_id, drive_permission_expires_at
             FROM recordings WHERE id = 'rec-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        row,
        (
            "transferring".to_string(),
            Some("permission-1".to_string()),
            None
        )
    );
}
