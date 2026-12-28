//! The account database and peer sessions the peer tests start from, declared
//! by path from `src/accounts.rs`.

use super::Accounts;
use super::peer::{Round, Session, Settings, accept, create, load};
use crate::config::PeerConfig;

/// A database in memory at version 0, for a migration test to bring up to the
/// version it starts from.
pub(crate) fn unmigrated_accounts() -> Accounts {
    Accounts::open(":memory:").unwrap()
}

/// A database in memory with the schema and no rows.
pub(crate) fn empty_accounts() -> Accounts {
    let accounts = unmigrated_accounts();
    accounts.initialize_schema().unwrap();
    accounts
}

/// A database in memory holding accounts 1 to 3: alice, bob and eve.
pub(crate) fn memory_accounts() -> Accounts {
    let accounts = empty_accounts();
    accounts
        .with(|c| {
            c.execute_batch(
                "INSERT INTO users(id,github_id,login,created_at,updated_at) VALUES
                 (1,1,'alice',1,1),(2,2,'bob',1,1),(3,3,'eve',1,1)",
            )
        })
        .unwrap();
    accounts
}

/// Recording `rec-1` of alice's interview `interview`, made in the room
/// `interview-aaa`.
pub(crate) fn insert_recording(accounts: &Accounts, interview: &str, state: &str) {
    accounts
        .wrote(
            "INSERT INTO recordings (id, account_id, interview_id, room_name, idempotency_key,
                recipient_email, state, created_at, updated_at)
             VALUES ('rec-1', 1, ?1, 'interview-aaa', 'k', 'one@example.test', ?2, 20, 20)",
            [interview, state],
        )
        .unwrap();
}

/// Settings every peer server admits, saving neither transcript nor audio.
pub(crate) fn easy_settings() -> Settings {
    Settings {
        topic: String::new(),
        difficulty: "easy".into(),
        language: "python".into(),
        round_minutes: 25,
        interviewer_first: 0,
        save_transcript: false,
        save_audio: false,
    }
}

/// The id of a session alice created at 100 and nobody has joined.
pub(crate) fn pending_session(accounts: &Accounts, settings: Settings) -> String {
    let created = create(accounts, 1, settings, &PeerConfig::default(), 100)
        .unwrap()
        .unwrap();
    created["sessionId"].as_str().unwrap().to_owned()
}

/// A session alice created at 100 and bob accepted at 101.
pub(crate) fn paired_session(accounts: &Accounts) -> Session {
    let created = create(accounts, 1, easy_settings(), &PeerConfig::default(), 100)
        .unwrap()
        .unwrap();
    accept(accounts, 2, created["inviteToken"].as_str().unwrap(), 101)
        .unwrap()
        .unwrap();
    accounts
        .with(|c| load(c, created["sessionId"].as_str().unwrap()))
        .unwrap()
        .unwrap()
}

/// The first round of a paired session, running from 100 with bob answering.
pub(crate) fn active_round() -> Round {
    Round {
        index: 0,
        interviewer_slot: 0,
        candidate_slot: 1,
        problem_id: "two-sum".into(),
        status: "active".into(),
        version: 0,
        started_at: Some(100),
        deadline: Some(1600),
        finishing_at: None,
        sealed_at: None,
        writer_lease: None,
        writer_lease_until: 0,
        final_capture_incomplete: false,
    }
}
