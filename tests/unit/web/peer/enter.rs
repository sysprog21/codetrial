use super::*;
use crate::accounts::fixture::{memory_accounts, paired_session};
use std::time::Duration;

/// Entering waits for a project's answer and then for the database, and either
/// wait can carry it past the session's expiry. The clock that decides is the
/// one read once both are over, or it would reopen a session that has ended.
#[test]
fn an_entry_that_outwaits_the_expiry_finds_the_session_closed() {
    let accounts = memory_accounts();
    let mut session = paired_session(&accounts);
    let id = session.id.clone();
    let (entering, begun) = std::sync::mpsc::channel();
    let entered = std::thread::scope(|scope| {
        let entry = accounts
            .with(|c| {
                session.expires_at = crate::current_epoch_seconds_i64() + 2;
                peer::save(c, &session)?;
                let entry = scope.spawn(|| {
                    entering.send(crate::current_epoch_seconds_i64()).unwrap();
                    admit(&accounts, &id, 1, "room".into(), "primary".into(), 1)
                });
                assert!(begun.recv().unwrap() < session.expires_at);
                while crate::current_epoch_seconds_i64() < session.expires_at {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Ok(entry)
            })
            .unwrap();
        entry.join().unwrap().unwrap()
    });
    assert_eq!(entered.unwrap_err(), "session_closed");
}
