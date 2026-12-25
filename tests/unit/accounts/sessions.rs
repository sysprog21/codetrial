use super::*;
use crate::accounts::GitHubLoginConfig;

/// No route lets a self-declared account into a peer table today, because
/// peer practice needs a verified identity and that needs a positive id. The
/// sweep must not rest on that rule, enforced in the web layer: the peer
/// tables reference `users` with no `ON DELETE`, so one such row would fail
/// the whole statement on every sweep, and expired sessions would never be
/// removed again. Rows are written directly, one per referencing column.
#[test]
fn a_throwaway_referenced_by_a_peer_table_is_kept_rather_than_failing_the_sweep() {
    let accounts = Accounts::open(GitHubLoginConfig {
        oauth: None,
        session_secret: "sweep-peer".into(),
        db_path: ":memory:".into(),
        oauth_base_url: String::new(),
        api_base_url: String::new(),
    })
    .unwrap();
    accounts.initialize_schema().unwrap();
    accounts
        .with(|connection| {
            connection.execute_batch(
                "
                INSERT INTO users (id, github_id, login, created_at, updated_at) VALUES
                  (-1, -1, 'gone', 1, 1), (-2, -2, 'creator', 1, 1), (-3, -3, 'member', 1, 1),
                  (-4, -4, 'invited', 1, 1), (-5, -5, 'active', 1, 1), (-6, -6, 'exposed', 1, 1),
                  (-7, -7, 'available', 1, 1), (-8, -8, 'asked', 1, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at)
                  SELECT 'expired' || id, id, 100, 1 FROM users;
                INSERT INTO peer_sessions (id, creator_id, status, version, settings_json,
                    state_json, created_at, expires_at)
                  VALUES ('s', -2, 'waiting', 1, '{}', '{}', 1, 9999999);
                INSERT INTO peer_members (session_id, slot, user_id, participant_identity)
                  VALUES ('s', 0, -3, 'p');
                INSERT INTO peer_invites (token_hash, session_id, expires_at, consumed_by)
                  VALUES ('t', 's', 9999999, -4);
                INSERT INTO peer_invites (token_hash, session_id, expires_at)
                  VALUES ('unconsumed', 's', 9999999);
                INSERT INTO peer_active_users (user_id, session_id) VALUES (-5, 's');
                INSERT INTO peer_problem_exposures (user_id, problem_id, kind, at)
                  VALUES (-6, 'two-sum', 'seen', 1);
                INSERT INTO peer_availability (availability_id, user_id, status, settings_json,
                    provider_id, room_name, participant_identity, created_at, expires_at)
                  VALUES ('a', -7, 'expired', '{}', 'p', 'room-a', 'p', 1, 100);
                INSERT INTO peer_pair_requests (request_id, availability_id, from_user_id,
                    to_user_id, status, settings_json, created_at, expires_at)
                  VALUES ('q', 'a', -8, -7, 'expired', '{}', 1, 100);
                ",
            )
        })
        .unwrap();

    let (sessions, users) = sweep_expired_sessions(&accounts, 1000).unwrap();
    assert_eq!(sessions, 8, "every session was past its expiry");
    assert_eq!(users, 1, "only the throwaway nothing references goes");
}
