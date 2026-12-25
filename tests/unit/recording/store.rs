//! The `tests` module of `src/recording/store.rs`, which declares this file by
//! path.

use super::*;
use crate::accounts::fixture::memory_accounts;

/// A pinned development room is handed out again and again, so its name stands
/// on the row of every interview held in it. A webhook that ends the room, and
/// the recorder reading its replay, are both about the one going on now.
#[test]
fn a_room_names_its_newest_recording_still_in_progress() {
    let accounts = memory_accounts();
    let insert = |id: &str, account: i64, state: &str, created_at: i64| {
        crate::accounts::interviews::create_interview(&accounts, id, account, "v1", 5)
            .unwrap()
            .unwrap();
        accounts
            .with(|c| {
                c.execute(
                    "INSERT INTO recordings (id, account_id, interview_id, room_name,
                         idempotency_key, recipient_email, state, created_at, updated_at)
                     VALUES (?1, ?2, ?1, 'interview-local', ?1, 'a@example.test', ?3, ?4, ?4)",
                    rusqlite::params![id, account, state, created_at],
                )?;
                c.execute(
                    "UPDATE interviews SET room_name = 'interview-local' WHERE id = ?1",
                    [id],
                )
            })
            .unwrap();
    };
    let named = || {
        recording_for_room(&accounts, "interview-local")
            .unwrap()
            .map(|recording| (recording.id, recording.account_id))
    };
    assert_eq!(named(), None);

    insert("older", 1, "ready", 10);
    insert("newer", 2, "failed", 20);
    assert_eq!(
        named(),
        Some(("newer".into(), 2)),
        "with none in progress, the newest answers for the room"
    );

    insert("current", 3, "recording", 15);
    assert_eq!(
        named(),
        Some(("current".into(), 3)),
        "one in progress goes before a newer one that ended"
    );
}
