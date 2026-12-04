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

    assert!(matches!(
        tombstone(&accounts, &Fixed, "rec-1", "expiry"),
        Ok(Tombstone::Written)
    ));
    assert!(matches!(
        tombstone(&accounts, &Fixed, "rec-1", "expiry"),
        Ok(Tombstone::AlreadyDeleted)
    ));
}
