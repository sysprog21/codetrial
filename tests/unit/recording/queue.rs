//! The `tests` module of `src/recording/queue.rs`, which declares this file by
//! path.

use super::*;
use crate::accounts::fixture::{insert_recording, memory_accounts};
use crate::recording::SystemClock;
use crate::recording::store::recording_by_id;

/// A worker can lose its claim between learning it is out of attempts and
/// failing the recording. The recording is then its replacement's to deliver,
/// and failing it would have the sweeper delete the file being shared.
#[test]
fn a_worker_whose_claim_was_taken_over_cannot_fail_the_recording() {
    let accounts = memory_accounts();
    crate::accounts::interviews::create_interview(&accounts, "int-1", 1, "v1", 5).unwrap();
    insert_recording(&accounts, "int-1", "transferring");
    enqueue_delivery(&accounts, "rec-1", 20).unwrap();
    let claim = |now| claim_delivery(&accounts, now).unwrap().unwrap().1;
    let state = || recording_by_id(&accounts, "rec-1").unwrap().unwrap().state;

    let lapsed = claim(20);
    let held = claim(21 + DELIVERY_CLAIM_SECONDS);
    assert!(!fail_claimed(&accounts, &SystemClock, "rec-1", &lapsed).unwrap());
    assert_eq!(state(), RecordingState::Transferring);

    // A failure that cannot be written leaves the row under its claim. Without
    // the row the sweeper would queue another round of attempts.
    let queued = || {
        accounts.with(|c| {
            c.query_row("SELECT claim FROM delivery_queue", [], |row| {
                row.get::<_, String>(0)
            })
            .optional()
        })
    };
    let run = |sql: &str| accounts.with(|c| c.execute_batch(sql)).unwrap();
    run("CREATE TRIGGER unwritable BEFORE UPDATE ON recordings
         BEGIN SELECT RAISE(ABORT, 'no'); END");
    assert!(fail_claimed(&accounts, &SystemClock, "rec-1", &held).is_err());
    assert_eq!(queued(), Ok(Some(held.clone())));
    run("DROP TRIGGER unwritable");

    assert!(fail_claimed(&accounts, &SystemClock, "rec-1", &held).unwrap());
    assert_eq!(state(), RecordingState::Failed);
    assert_eq!(queued(), Ok(None));
}

/// A move the database leaves unmade is reported as the state the row is in, so
/// the caller does not act on one that never happened.
#[test]
fn a_move_that_changes_no_row_is_not_reported_as_made() {
    let accounts = memory_accounts();
    crate::accounts::interviews::create_interview(&accounts, "int-1", 1, "v1", 5).unwrap();
    insert_recording(&accounts, "int-1", "transferring");
    accounts
        .with(|c| {
            c.execute_batch(
                "CREATE TRIGGER skipped BEFORE UPDATE ON recordings
                 BEGIN SELECT RAISE(IGNORE); END",
            )
        })
        .unwrap();
    let moved = accounts
        .with(|c| transition_on(c, 30, "rec-1", |_, _| true, RecordingState::Failed, None))
        .unwrap();
    assert_eq!(moved, Some((RecordingState::Transferring, false)));
}
