//! The `tests` module of `src/recording/store.rs`, which declares this file by
//! path.

use super::*;
use crate::accounts::fixture::memory_accounts;
use crate::recording::Failure;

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

struct Fixed;

impl Clock for Fixed {
    fn now(&self) -> i64 {
        100
    }
}

/// The sweeper fails a row because nothing has written it, and a failed row's
/// media is deleted. Either half of what it read moving alone says somebody
/// wrote it: a webhook can touch a row without moving its state, and can move
/// one within the second it was last written.
#[test]
fn a_row_written_since_it_was_read_is_not_moved() {
    for (written, moved) in [
        ("updated_at = updated_at", true),
        ("updated_at = updated_at + 1", false),
        ("state = 'transferring'", false),
    ] {
        let accounts = memory_accounts();
        crate::accounts::interviews::create_interview(&accounts, "rec-1", 1, "v1", 5)
            .unwrap()
            .unwrap();
        let write = |sql: &str| accounts.with(|c| c.execute(sql, [])).unwrap();
        write(
            "INSERT INTO recordings (id, account_id, interview_id, room_name,
                 idempotency_key, recipient_email, state, created_at, updated_at)
             VALUES ('rec-1', 1, 'rec-1', 'interview-1', 'rec-1', 'a@example.test', 'finalizing', 10, 10)",
        );
        let read = recording_by_id(&accounts, "rec-1").unwrap().unwrap();
        write(&format!("UPDATE recordings SET {written}"));
        let found = recording_by_id(&accounts, "rec-1").unwrap().unwrap().state;

        let next = RecordingState::Failed;
        assert_eq!(
            transition_unchanged(&accounts, &Fixed, &read, next, None).unwrap(),
            Some((if moved { next } else { found }, moved)),
            "{written}"
        );
        let left = recording_by_id(&accounts, "rec-1").unwrap().unwrap().state;
        assert_eq!(left == next, moved, "{written}");
    }
}

/// The condition spells the reason inside SQL. If it drifted from the one a
/// failed delivery writes, no retry would find its row.
#[test]
fn reopenable_names_the_reason_a_failed_delivery_records() {
    let reason = format!("'{}'", Failure::Drive.as_str());
    assert!(REOPENABLE.contains(&reason), "{REOPENABLE}");
}
