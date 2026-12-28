//! The `upload_pending_migration_tests` module of `src/accounts/schema.rs`,
//! kept apart because `scripts/check-rust-style.py` holds
//! `schema.migration_tests.rs` to its committed size.

use super::*;

/// Recording `rec-1` in `state`, with its Drive file and permission recorded.
/// The columns it names exist in every schema version the tests here start
/// from.
fn seed_existing_recording(connection: &rusqlite::Connection, state: &str) -> rusqlite::Result<()> {
    connection.execute_batch(&format!(
        "INSERT INTO users (id, github_id, login, created_at, updated_at)
         VALUES (1, 1, 'octo', 1, 1);
         INSERT INTO interviews (id, account_id, consent_version, consent_at)
         VALUES ('int-1', 1, 'v1', 1);
         INSERT INTO recordings (id, account_id, interview_id, room_name,
             idempotency_key, recipient_email, state, drive_file_id,
             drive_permission_id, created_at, updated_at)
         VALUES ('rec-1', 1, 'int-1', 'interview-aaa', 'k', 'one@example.test',
             '{state}', 'drive-file-1', 'permission-1', 20, 20);"
    ))
}

/// A version 15 database already holds delivered recordings. Their files were
/// written down only after the upload finished, so the upgrade must keep each
/// row and must not mark its file as still waiting for bytes, or the next
/// delivery would send them again. Nor does a row come out of the upgrade
/// with a Drive create to wait for: that would hold its deletion behind a
/// file it already names.
#[test]
fn an_existing_recording_keeps_its_file_and_owes_no_upload() {
    let accounts = crate::accounts::fixture::unmigrated_accounts();
    accounts
        .with(|connection| {
            for migration in &ACCOUNT_MIGRATIONS[..15] {
                connection.execute_batch(migration)?;
            }
            connection.execute_batch("PRAGMA user_version = 15;")?;
            seed_existing_recording(connection, "ready")
        })
        .unwrap();

    accounts.initialize_schema().unwrap();

    accounts
        .with(|connection| {
            let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            assert_eq!(version, crate::accounts::ACCOUNT_SCHEMA_VERSION);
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

/// A version 17 database can hold an in-flight delivery that already recorded
/// `drive_permission_id`, and delivered rows whose `expires_at` is their
/// retention deadline. Version 18 adds `drive_permission_expires_at` as NULL to
/// both: the next retry then extends the first, and the second keeps its
/// deadline.
#[test]
fn existing_grants_upgrade_with_no_recorded_expiry() {
    for (state, expires_at) in [("transferring", None), ("ready", Some(86_420_i64))] {
        let path = crate::scratch::Scratch::new(&format!("drive-permission-expiry-{state}"));
        initialize_account_database(&path).unwrap();
        {
            let connection = rusqlite::Connection::open(&path).unwrap();
            seed_existing_recording(&connection, state).unwrap();
            connection
                .execute("UPDATE recordings SET expires_at = ?1", [expires_at])
                .unwrap();
        }
        super::migration_tests::rewind_to(&path, 17);
        assert!(
            !super::migration_tests::columns(&path, "recordings")
                .contains(&"drive_permission_expires_at".to_string()),
            "the fixture did not drop drive_permission_expires_at at version 17"
        );

        initialize_account_database(&path).unwrap();

        assert_eq!(
            super::migration_tests::user_version(&path),
            ACCOUNT_SCHEMA_VERSION
        );
        let row: (String, Option<String>, Option<i64>, Option<i64>) =
            rusqlite::Connection::open(&path)
                .unwrap()
                .query_row(
                    "SELECT state, drive_permission_id, drive_permission_expires_at, expires_at
                     FROM recordings WHERE id = 'rec-1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
        assert_eq!(
            row,
            (
                state.to_string(),
                Some("permission-1".to_string()),
                None,
                expires_at
            )
        );
    }
}
