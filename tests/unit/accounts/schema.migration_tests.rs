//! The `migration_tests` module of `src/accounts/schema.rs`, which declares
//! this file by path.
//! Everything here reaches into `src/accounts/schema.rs` through `super`, so it
//! is a unit test and not an integration test: private items are in scope.

use super::*;
use crate::accounts::*;
use serde_json::json;

#[test]
fn failed_session_insert_rolls_back_account_changes() {
    let accounts = accounts_at(Path::new(":memory:"));
    accounts.initialize_schema().unwrap();
    let mut profile = GitHubProfile {
        github_id: 42,
        login: "original".into(),
        avatar_url: None,
        verified_email: Some("original@example.com".into()),
    };
    let session = create_session(&accounts, &profile).unwrap();
    accounts
        .with(|connection| {
            connection.execute_batch(
                "CREATE TRIGGER refuse_session BEFORE INSERT ON sessions
                 BEGIN SELECT RAISE(ABORT, 'session refused'); END;",
            )
        })
        .unwrap();

    profile.login = "changed".into();
    profile.verified_email = Some("changed@example.com".into());
    assert!(create_session(&accounts, &profile).is_err());
    let user = session_user(&accounts, &session).unwrap().unwrap();
    assert_eq!(user.login, "original");
    assert_eq!(user.verified_email.as_deref(), Some("original@example.com"));

    profile.github_id = -42;
    assert!(create_session(&accounts, &profile).is_err());
    let count = accounts
        .with(|connection| {
            connection.query_row("SELECT COUNT(*) FROM users", [], |row| row.get::<_, i64>(0))
        })
        .unwrap();
    assert_eq!(count, 1, "the failed sign-in must not leave an account");
}

/// Unverified sign-ins used to accumulate one account row and one session
/// row each, forever. Rate limiting bounds the rate, not the total.
#[test]
fn sweeping_removes_expired_throwaways_and_keeps_everything_earned() {
    let path = scratch("sweep");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);

    accounts
        .with(|connection| {
            // An expired throwaway, a live throwaway, an expired throwaway that
            // owns a report, and an expired real GitHub account.
            connection.execute_batch(
                "
                INSERT INTO users (id, github_id, login, created_at, updated_at)
                  VALUES (-1, -1, 'gone', 1, 1);
                INSERT INTO users (id, github_id, login, created_at, updated_at)
                  VALUES (-2, -2, 'live', 1, 1);
                INSERT INTO users (id, github_id, login, created_at, updated_at)
                  VALUES (-3, -3, 'authored', 1, 1);
                INSERT INTO users (id, github_id, login, created_at, updated_at)
                  VALUES (7, 7, 'real', 1, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('a', -1, 100, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('b', -2, 9999999, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('c', -3, 100, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('d', 7, 100, 1);
                INSERT INTO reports (id, user_id, problem_id, payload, created_at, updated_at)
                  VALUES ('r', -3, 'two-sum', '{}', 1, 1);
                -- A recording is not reachable for a negative id through
                -- any route, because recording needs a verified address.
                -- Written directly, because the sweep must not depend on
                -- that rule holding two modules away: deleting this account
                -- cascades into `interviews`, and `recordings` references
                -- that with RESTRICT, so the row would fail the delete
                -- rather than be skipped by it.
                INSERT INTO users (id, github_id, login, created_at, updated_at)
                  VALUES (-4, -4, 'recorded', 1, 1);
                INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('e', -4, 100, 1);
                INSERT INTO interviews (id, account_id, consent_version, consent_at, room_name)
                  VALUES ('int-sweep', -4, '2026-08-21', 1, 'interview-sweep01');
                INSERT INTO recordings (
                    id, account_id, interview_id, room_name, idempotency_key,
                    recipient_email, state, created_at, updated_at
                ) VALUES ('rec-sweep', -4, 'int-sweep', 'interview-sweep01', 'key-sweep',
                    'four@example.test', 'ready', 1, 1);
                ",
            )?;
            Ok(())
        })
        .unwrap();

    let (sessions, users) = sweep_expired_sessions(&accounts, 1000).unwrap();
    assert_eq!(sessions, 4, "four sessions were past their expiry");
    assert_eq!(users, 1, "only the throwaway that earned nothing goes");

    let remaining: Vec<i64> = accounts
        .with(|connection| {
            let mut statement = connection.prepare("SELECT id FROM users ORDER BY id")?;
            let rows = statement
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            Ok(rows)
        })
        .unwrap();

    // -1 swept. -2 kept, its session is live. -3 kept, it owns a report. -4
    // kept, it owns a recording, and sweeping it would have failed the
    // statement rather than skipped the row. 7 kept, a real GitHub account
    // outlives its sessions.
    assert_eq!(remaining, vec![-4, -3, -2, 7]);
}

/// A scratch database that removes itself, WAL sidecars included, when the
/// test ends. Drop rather than a call at the end of each test, because a
/// test that ends by panicking is exactly the one whose leftovers you want
/// gone.
///
/// The path used to be the label alone. That bounded the mess, since each
/// run overwrote the last, but it also let two concurrent `cargo test` runs
/// migrate each other's database. Making it unique without also cleaning up
/// traded a rare race for an unbounded pile in the system temp directory.
pub(super) struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        // Both shapes, because one test wants a directory to assert about what
        // the sweep left on disk and the rest want a single database. A scratch
        // path is whatever the test made of it.
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.0.display()));
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl AsRef<Path> for Scratch {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl std::ops::Deref for Scratch {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

pub(super) fn scratch(label: &str) -> Scratch {
    Scratch(std::env::temp_dir().join(format!(
        "codetrial-migration-{label}-{}-{}.db",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )))
}

pub(super) fn user_version(path: &Path) -> i64 {
    rusqlite::Connection::open(path)
        .unwrap()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap()
}

fn set_user_version(path: &Path, version: i64) {
    rusqlite::Connection::open(path)
        .unwrap()
        .execute_batch(&format!("PRAGMA user_version = {version}"))
        .unwrap();
}

#[path = "schema_rewind.rs"]
mod rewind;
pub(super) use rewind::rewind_to;

fn tables(path: &Path) -> Vec<String> {
    let connection = rusqlite::Connection::open(path).unwrap();
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// Thirty days, as the constant's own comment claims, asserted rather than
/// assumed.
///
/// Every arithmetic mutation of `60 * 60 * 24 * 30` survived the suite:
/// nothing anywhere read the value, so `60 + 60 * 24 * 30` would have cut
/// every session to forty-four thousand seconds and `60 * 60 * 24 / 30` to
/// under an hour, and a candidate booking next week would be signed out
/// before they arrived. The expected side is a plain literal, because an
/// expression here would be mutated the same way the definition is and the
/// two would agree on the wrong number.
#[test]
fn the_session_lifetime_is_the_thirty_days_it_claims() {
    assert_eq!(SESSION_TTL_SECONDS, 2_592_000);
}

/// A GitHub id adopts the row it already owns. A self-declared one never
/// adopts a row at all.
///
/// The sign of the id is what picks the statement, and inverting that
/// comparison survived every test. It is the difference between a returning
/// candidate's second sign-in updating their row and failing outright, and
/// -- the half that matters -- between a repeated random negative id being
/// refused and being handed somebody else's reports, which is what
/// `create_session` says it must never do.
#[test]
fn only_a_github_id_adopts_the_row_it_already_owns() {
    let dir = scratch("adopt-existing");
    initialize_account_database(dir.as_ref()).unwrap();

    // Positive: GitHub vouched for it, so signing in again updates the row
    // rather than colliding with it.
    sign_in_as(dir.as_ref(), "octocat", 42);
    sign_in_as(dir.as_ref(), "octocat-renamed", 42);
    assert_eq!(logins(dir.as_ref()), vec!["octocat-renamed".to_string()]);

    // Negative: a self-declared handle. A second one carrying the same id has
    // to fail rather than take over the first one's row.
    sign_in_as(dir.as_ref(), "declared", -7);
    let collision = create_session(
        &accounts_at(dir.as_ref()),
        &GitHubProfile {
            github_id: -7,
            login: "impostor".to_string(),
            avatar_url: None,
            verified_email: None,
        },
    );
    assert!(
        collision.is_err(),
        "a repeated self-declared id must not adopt the row it collided with"
    );
    assert_eq!(
        logins(dir.as_ref()),
        vec!["declared".to_string(), "octocat-renamed".to_string()],
        "the collision must leave the row it hit exactly as it was"
    );
}

/// The stored expiry is the constant applied, not merely a number near it.
///
/// Pinning `SESSION_TTL_SECONDS` alone left the arithmetic that uses it
/// free: turning `now + SESSION_TTL_SECONDS` into a product survived,
/// because nothing read the row the session actually got.
#[test]
fn a_session_expires_one_lifetime_after_it_was_created() {
    let dir = scratch("session-expiry");
    initialize_account_database(dir.as_ref()).unwrap();
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    sign_in(dir.as_ref(), "clockwatcher");
    let after = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;

    let expires: i64 = rusqlite::Connection::open(dir.as_ref())
        .unwrap()
        .query_row("SELECT expires_at FROM sessions", [], |row| row.get(0))
        .unwrap();
    assert!(
        expires >= before + SESSION_TTL_SECONDS && expires <= after + SESSION_TTL_SECONDS,
        "expiry {expires} is not one lifetime after a creation between \
         {before} and {after}"
    );
}

/// Zero is the boundary of the sign test, and neither caller produces it.
///
/// `recorded_account_id` is negative by construction and GitHub ids are
/// positive, so nothing reaches this value in the product; the comparisons
/// still have to resolve it one way, and both of them resolve it to the
/// GitHub side. Asserted because the alternatives survive otherwise: a
/// zero id that adopted nothing would collide with itself on the second
/// sign-in, and one treated as vouched for would keep an address GitHub
/// never confirmed.
#[test]
fn a_zero_github_id_adopts_its_row_and_earns_no_verified_address() {
    let dir = scratch("zero-github-id");
    initialize_account_database(dir.as_ref()).unwrap();
    let profile = |login: &str| GitHubProfile {
        github_id: 0,
        login: login.to_string(),
        avatar_url: None,
        verified_email: Some("zero@example.test".to_string()),
    };
    create_session(&accounts_at(dir.as_ref()), &profile("zero")).unwrap();
    create_session(&accounts_at(dir.as_ref()), &profile("zero-renamed")).unwrap();
    assert_eq!(logins(dir.as_ref()), vec!["zero-renamed".to_string()]);

    let (email, verified): (Option<String>, i64) = rusqlite::Connection::open(dir.as_ref())
        .unwrap()
        .query_row("SELECT email, email_verified FROM users", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(email, None, "only a positive id is one GitHub vouched for");
    assert_eq!(verified, 0);
}

/// A report id somebody else holds is refused, not overwritten.
///
/// The ownership guard is the whole of that refusal, and dropping it
/// survived every test: the write below would have gone through and
/// replaced another account's report with this one's.
#[test]
fn a_report_id_another_account_holds_is_refused() {
    let dir = scratch("report-owner");
    initialize_account_database(dir.as_ref()).unwrap();
    let accounts = accounts_at(dir.as_ref());
    let holder = user_id_for(&accounts, &sign_in_as(dir.as_ref(), "holder", -1));
    let other = user_id_for(&accounts, &sign_in_as(dir.as_ref(), "other", -2));

    assert_eq!(
        save_report(
            &accounts,
            holder,
            "shared",
            "two-sum",
            json!({"whose": "holder"})
        )
        .unwrap(),
        ReportSave::Saved
    );
    assert_eq!(
        save_report(
            &accounts,
            other,
            "shared",
            "two-sum",
            json!({"whose": "other"})
        )
        .unwrap(),
        ReportSave::NotOwner
    );
    assert_eq!(list_reports(&accounts, other).unwrap().len(), 0);
    assert_eq!(
        json!(list_reports(&accounts, holder).unwrap())[0]["payload"]["whose"],
        "holder",
        "the refused write must not have replaced the row it collided with"
    );
}

/// A room is claimed once, and the second claim says so.
///
/// The claim is an UPDATE guarded on the room still being unset, so its
/// row count is what separates taking the room from finding it taken.
/// Reading that count as anything but positive survived, which would have
/// handed two tokens the same interview.
#[test]
fn an_interview_room_is_claimed_once() {
    let dir = scratch("claim-room");
    initialize_account_database(dir.as_ref()).unwrap();
    let accounts = accounts_at(dir.as_ref());
    let account = user_id_for(&accounts, &sign_in(dir.as_ref(), "claimer"));
    create_interview(&accounts, "int-claim", account, "2026-08-21", 5).unwrap();

    assert!(claim_interview_room(&accounts, "int-claim", account, "interview-aaa").unwrap());
    assert!(
        !claim_interview_room(&accounts, "int-claim", account, "interview-bbb").unwrap(),
        "a room already claimed is not claimed again"
    );
}

fn accounts_at(path: &Path) -> Accounts {
    Accounts::open(GitHubLoginConfig {
        oauth: None,
        session_secret: "migration-test".to_string(),
        db_path: path.to_path_buf(),
        oauth_base_url: String::new(),
        api_base_url: String::new(),
    })
    .unwrap()
}

fn sign_in(path: &Path, login: &str) -> String {
    sign_in_as(path, login, -1)
}

/// `github_id` is UNIQUE, and production mints a fresh negative id per
/// self-declared login. A test needing two distinct accounts has to do the
/// same or it collides on the constraint.
fn sign_in_as(path: &Path, login: &str, github_id: i64) -> String {
    create_session(
        &accounts_at(path),
        &GitHubProfile {
            // Negative: a self-declared handle, which must never adopt an
            // existing row.
            github_id,
            login: login.to_string(),
            avatar_url: None,
            verified_email: None,
        },
    )
    .unwrap()
}

/// Migration 3 empties `sessions`, and `open_accounts` runs the sweep
/// immediately behind it, so the two delete more together than either does
/// alone. What survives is the part worth pinning: a real GitHub account
/// keeps its row, and anything holding a report keeps its row whatever its
/// id, while the throwaway accounts whose only reason to exist was the
/// session that just went away are reclaimed.
#[test]
fn the_upgrade_and_the_sweep_together_spare_real_accounts_and_reports() {
    let path = scratch("upgrade-sweep");
    initialize_account_database(&path).unwrap();
    let real = sign_in_as(&path, "real-candidate", 4242);
    let throwaway = sign_in_as(&path, "unverified", -7);
    let author = sign_in_as(&path, "wrote-something", -8);
    let accounts = accounts_at(&path);
    save_report(
        &accounts,
        user_id_for(&accounts, &author),
        "kept-report",
        "two-sum",
        json!({}),
    )
    .unwrap();
    // Rewind to a database the hashing migration has not reached.
    rewind_to(&path, 2);
    drop(accounts);

    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let (swept_sessions, swept_users) =
        sweep_expired_sessions(&accounts, crate::current_epoch_seconds_i64()).unwrap();

    // Migration 3 already emptied the table, so the sweep finds no expired
    // session of its own to remove.
    assert_eq!(swept_sessions, 0);
    assert_eq!(swept_users, 1, "only the throwaway with nothing to keep");
    assert_eq!(
        logins(&path),
        vec!["real-candidate".to_string(), "wrote-something".to_string()]
    );
    assert!(session_ids(&path).is_empty());
    for session in [&real, &throwaway, &author] {
        assert!(
            session_user(&accounts, session).unwrap().is_none(),
            "every pre-upgrade cookie stops working"
        );
    }
    assert_eq!(
        list_reports(&accounts, user_id_for_login(&path, "wrote-something"))
            .unwrap()
            .len(),
        1,
        "the report outlives the session that produced it"
    );
}

/// History saved under published ids comes back under page names, in the row
/// and in the payload, so a signed-in lobby never fetches the page map for it.
#[test]
fn reports_saved_under_published_ids_are_read_under_page_names() {
    let path = scratch("page-names");
    initialize_account_database(&path).unwrap();
    let author = sign_in_as(&path, "page-names", 4343);
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &author);
    let page = crate::agent::get_problem(Some("two-sum")).variant().page;
    for (id, problem_id) in [
        ("old", "two-sum"),
        ("new", page),
        ("gone", "retired-problem"),
    ] {
        save_report(
            &accounts,
            user,
            id,
            problem_id,
            json!({ "problemId": problem_id }),
        )
        .unwrap();
    }

    // Stored under the published id whatever name it arrived with, so a later
    // rename of the scenario still finds it.
    let stored = accounts
        .with(|connection| {
            connection.query_row(
                "SELECT problem_id, payload FROM reports WHERE id = 'new'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
        })
        .unwrap();
    assert_eq!(stored.0, "two-sum");
    assert_eq!(stored.1, json!({ "problemId": "two-sum" }).to_string());

    let rows = list_reports(&accounts, user).unwrap();
    let read = |id: &str| {
        let row = rows.iter().find(|row| row["id"] == id).unwrap();
        [&row["problemId"], &row["payload"]["problemId"]].map(Value::clone)
    };
    assert_eq!(
        read("old"),
        [json!(page), json!(page)],
        "a published id is renamed"
    );
    assert_eq!(read("new"), [json!(page), json!(page)], "a page name stays");
    assert_eq!(
        read("gone"),
        [json!("retired-problem"), json!("retired-problem")],
        "a name the bank lacks is left alone"
    );
}

/// The report list as the route sends it, read back.
fn list_reports(accounts: &Accounts, user: i64) -> rusqlite::Result<Vec<Value>> {
    let body = crate::accounts::list_reports(accounts, user)?;
    let mut list: Value = serde_json::from_slice(&body).unwrap();
    Ok(serde_json::from_value(list["reports"].take()).unwrap())
}

fn user_id_for_login(path: &Path, login: &str) -> i64 {
    rusqlite::Connection::open(path)
        .unwrap()
        .query_row("SELECT id FROM users WHERE login = ?1", [login], |row| {
            row.get(0)
        })
        .unwrap()
}

/// The column pair is what makes "verified" a thing the server can check
/// rather than a thing it assumes, and an existing deployment has to gain
/// it without losing anyone's account.
#[test]
fn an_existing_database_gains_the_verified_email_columns() {
    let path = scratch("verified-email");
    initialize_account_database(&path).unwrap();
    sign_in_as(&path, "early-candidate", 4242);
    rewind_to(&path, 3);
    assert!(!columns(&path, "users").contains(&"email".to_string()));

    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    let columns = columns(&path, "users");
    assert!(columns.contains(&"email".to_string()));
    assert!(columns.contains(&"email_verified".to_string()));
    assert_eq!(logins(&path), vec!["early-candidate".to_string()]);

    // Everyone who predates the migration is unverified, which is what they
    // were. Defaulting the flag the other way would hand a delivery target to
    // every account that already existed.
    let (email, verified): (Option<String>, i64) = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT email, email_verified FROM users WHERE github_id = 4242",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(email, None);
    assert_eq!(verified, 0);
}

/// An index that exists but that the planner declines to use buys nothing,
/// so this asserts the plan rather than the schema. `recording_for_room` is
/// on the webhook path, which LiveKit retries, and it scanned the whole
/// table before the index existed.
#[test]
fn an_existing_database_gains_the_room_lookup_index() {
    let path = scratch("room-index");
    initialize_account_database(&path).unwrap();
    rewind_to(&path, 9);
    assert!(!index_names(&path).contains(&"recordings_by_room".to_string()));

    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    let plan = query_plan(&path);
    assert!(
        plan.contains("USING INDEX recordings_by_room"),
        "the room lookup still does not use the index: {plan}"
    );
}

/// A database from before the whiteboard refused its strokes at the `CHECK`,
/// so the upgrade has to widen the list without losing the rows already there.
#[test]
fn an_existing_database_accepts_board_replay_events_on_upgrade() {
    let path = scratch("replay-board");
    initialize_account_database(&path).unwrap();
    let insert = |connection: &rusqlite::Connection, seq: i64, kind: &str| {
        connection.execute(
            "INSERT INTO replay_events (interview_id, seq, kind, at, payload, bytes, received_at)
             VALUES ('int-1', ?1, ?2, 1, '{}', 2, 1)",
            rusqlite::params![seq, kind],
        )
    };
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO users (id, github_id, login, created_at, updated_at)
                 VALUES (1, 1, 'octo', 1, 1);
                 INSERT INTO interviews (id, account_id, consent_version, consent_at)
                 VALUES ('int-1', 1, 'v1', 1);",
            )
            .unwrap();
        insert(&connection, 0, "transcript").unwrap();
    }
    rewind_to(&path, 10);
    assert!(
        insert(&rusqlite::Connection::open(&path).unwrap(), 1, "board").is_err(),
        "the fixture did not rebuild the version 10 list"
    );

    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    let connection = rusqlite::Connection::open(&path).unwrap();
    insert(&connection, 1, "board").unwrap();
    let kinds: Vec<String> = connection
        .prepare("SELECT kind FROM replay_events ORDER BY seq")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(kinds, ["transcript", "board"], "the upgrade lost a row");
    assert!(index_names(&path).contains(&"replay_events_by_interview_and_kind".to_string()));
}

/// How SQLite says it will answer the query `recording_for_room` issues.
fn query_plan(path: &Path) -> String {
    rusqlite::Connection::open(path)
        .unwrap()
        .query_row(
            "EXPLAIN QUERY PLAN SELECT id FROM recordings WHERE room_name = ?1",
            ["interview-anything"],
            |row| row.get::<_, String>(3),
        )
        .unwrap()
}

fn columns(path: &Path, table: &str) -> Vec<String> {
    let connection = rusqlite::Connection::open(path).unwrap();
    let mut statement = connection
        .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// The persistence boundary, exercised directly. `primary_verified_email`
/// trims its own output, but `create_session` is public and is the thing
/// that derives the flag, so the guard has to hold when it is called with
/// something the OAuth path would never produce.
#[test]
fn a_blank_address_is_not_a_verified_one() {
    let path = scratch("blank-address");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    create_session(
        &accounts,
        &GitHubProfile {
            github_id: 4242,
            login: "real-candidate".to_string(),
            avatar_url: None,
            verified_email: Some("   ".to_string()),
        },
    )
    .unwrap();

    let (email, verified): (Option<String>, i64) = accounts
        .with(|connection| {
            connection.query_row(
                "SELECT email, email_verified FROM users WHERE github_id = 4242",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        })
        .unwrap();
    assert_eq!(email, None);
    assert_eq!(verified, 0, "whitespace is not a delivery address");
}

/// The upgrade an existing deployment actually performs. A fresh database
/// runs every migration in one go and proves nothing about the one that
/// runs alone against rows that are already there.
#[test]
fn an_existing_database_gains_the_recordings_table_on_upgrade() {
    let path = scratch("recordings-upgrade");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    create_session(
        &accounts,
        &GitHubProfile {
            github_id: 4242,
            login: "real-candidate".to_string(),
            avatar_url: None,
            verified_email: Some("real@example.test".to_string()),
        },
    )
    .unwrap();
    let user_id = user_id_for_login(&path, "real-candidate");
    create_interview(&accounts, "int-upgrade", user_id, "2026-08-21", 5).unwrap();
    drop(accounts);
    rewind_to(&path, 5);
    assert!(!tables(&path).contains(&"recordings".to_string()));

    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    assert!(tables(&path).contains(&"recordings".to_string()));
    assert_eq!(logins(&path), vec!["real-candidate".to_string()]);

    // The composite foreign key needs a unique index on the parent, and the
    // parent table already existed when this migration ran.
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .unwrap();
    connection
        .execute(
            "
            INSERT INTO recordings (
                id, account_id, interview_id, room_name, idempotency_key,
                recipient_email, state, created_at, updated_at
            ) VALUES ('rec-upgrade', ?1, 'int-upgrade', 'interview-up000001', 'key-upgrade',
                'real@example.test', 'starting', 6, 6)
            ",
            [user_id],
        )
        .unwrap();
}

/// The case that matters when a second migration is appended: startup runs
/// this on every boot, so it has to be a no-op against a database that is
/// already current, and it has to leave the rows alone.
#[test]
fn re_initialising_is_a_no_op_and_keeps_existing_rows() {
    let path = scratch("idempotent");
    initialize_account_database(&path).unwrap();
    let session = sign_in(&path, "returning-candidate");

    initialize_account_database(&path).unwrap();
    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    let user = session_user(&accounts_at(&path), &session).unwrap();
    assert_eq!(
        user.map(|user| user.login),
        Some("returning-candidate".to_string())
    );
}

/// A binary rolled back after a migration ran. Today's queries against
/// tomorrow's tables is the one situation where continuing is worse than
/// refusing to start.
#[test]
fn a_database_from_a_future_version_is_refused() {
    let path = scratch("future");
    initialize_account_database(&path).unwrap();
    let session = sign_in(&path, "someone");
    set_user_version(&path, ACCOUNT_SCHEMA_VERSION + 1);

    assert!(initialize_account_database(&path).is_err());

    // Refused, not damaged: the rows are still there for the correct binary.
    set_user_version(&path, ACCOUNT_SCHEMA_VERSION);
    assert!(
        session_user(&accounts_at(&path), &session)
            .unwrap()
            .is_some()
    );
}

/// The retry loop only helps if it can tell a busy database from a broken
/// one. Classify a lock as permanent and a contended startup answers 503
/// for its whole uptime; classify a refusal as transient and a rolled-back
/// binary spends three timeouts discovering it.
#[test]
fn only_lock_contention_is_treated_as_worth_retrying() {
    let path = scratch("locked");
    initialize_account_database(&path).unwrap();

    let holder = rusqlite::Connection::open(&path).unwrap();
    holder.execute_batch("BEGIN IMMEDIATE").unwrap();
    let blocked = rusqlite::Connection::open(&path).unwrap();
    blocked.execute_batch("PRAGMA busy_timeout = 0").unwrap();
    let error = blocked.execute_batch("BEGIN IMMEDIATE").unwrap_err();
    assert!(is_locked(&error), "{error} should be worth retrying");
    holder.execute_batch("ROLLBACK").unwrap();

    set_user_version(&path, ACCOUNT_SCHEMA_VERSION + 1);
    let mut refused = rusqlite::Connection::open(&path).unwrap();
    let error = migrate(&mut refused).unwrap_err();
    assert!(!is_locked(&error), "{error} should be fatal");
}

/// `applied as usize` on a negative counter would wrap to an enormous index
/// and panic inside the slice. Refusing names the problem instead.
#[test]
fn a_corrupt_schema_counter_is_refused_rather_than_panicking() {
    let path = scratch("corrupt");
    initialize_account_database(&path).unwrap();
    set_user_version(&path, -1);

    assert!(initialize_account_database(&path).is_err());
}

fn user_id_for(accounts: &Accounts, session: &str) -> i64 {
    session_user(accounts, session).unwrap().unwrap().id
}

fn index_names(path: &Path) -> Vec<String> {
    let connection = rusqlite::Connection::open(path).unwrap();
    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn session_ids(path: &Path) -> Vec<String> {
    let connection = rusqlite::Connection::open(path).unwrap();
    let mut statement = connection.prepare("SELECT id FROM sessions").unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// The point of the whole exercise: a copy of the file must not be a list
/// of live cookies. Checked against the token that was handed out rather
/// than against a digest this test computes itself, so a `session_key` that
/// quietly became the identity function fails here instead of passing by
/// agreeing with itself.
#[test]
fn the_database_never_holds_the_cookie_it_handed_out() {
    let path = scratch("hashed");
    initialize_account_database(&path).unwrap();
    let session = sign_in(&path, "candidate");
    let stored = session_ids(&path);

    assert_eq!(stored.len(), 1);
    assert_ne!(stored[0], session, "the cookie value was written down");
    assert!(
        session_user(&accounts_at(&path), &session)
            .unwrap()
            .is_some(),
        "the cookie itself still authenticates"
    );
    assert!(
        session_user(&accounts_at(&path), &stored[0])
            .unwrap()
            .is_none(),
        "what is stored must not work as a cookie on its own"
    );
}

fn logins(path: &Path) -> Vec<String> {
    let connection = rusqlite::Connection::open(path).unwrap();
    let mut statement = connection
        .prepare("SELECT login FROM users ORDER BY login")
        .unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// The upgrade path, not just the fresh one: a database created before the
/// index migration existed has to gain it on the next boot and keep its
/// rows. `IF NOT EXISTS` alone would hide a migration that never ran.
///
/// The session is the one thing that must not survive. It was written
/// before session ids were hashed, so v3 discards it, and the account it
/// belonged to has to outlive it or the migration is throwing away more
/// than the tokens.
#[test]
fn an_existing_database_gains_the_report_index_on_upgrade() {
    let path = scratch("upgrade");
    initialize_account_database(&path).unwrap();
    let session = sign_in(&path, "early-candidate");
    assert!(user_id_for(&accounts_at(&path), &session) > 0);
    // Rewind to the shape a v1 binary left behind.
    rewind_to(&path, 1);
    assert!(!index_names(&path).contains(&"reports_by_user".to_string()));

    initialize_account_database(&path).unwrap();

    assert_eq!(user_version(&path), ACCOUNT_SCHEMA_VERSION);
    assert!(index_names(&path).contains(&"reports_by_user".to_string()));
    assert_eq!(logins(&path), vec!["early-candidate".to_string()]);
    assert!(
        session_user(&accounts_at(&path), &session)
            .unwrap()
            .is_none(),
        "a session id stored in the clear does not survive the upgrade"
    );
}

#[test]
fn a_full_account_refuses_new_reports_but_still_rewrites_its_own() {
    let path = scratch("quota");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &sign_in(&path, "prolific"));
    for index in 0..MAX_REPORTS_PER_USER {
        assert_eq!(
            save_report(&accounts, user, &format!("r{index}"), "two-sum", json!({})).unwrap(),
            ReportSave::Saved,
        );
    }

    assert_eq!(
        save_report(&accounts, user, "one-too-many", "two-sum", json!({})).unwrap(),
        ReportSave::AtCapacity,
    );

    // The interview in progress must still be able to save its result, or the
    // ceiling would break the feature it exists to protect.
    assert_eq!(
        save_report(&accounts, user, "r0", "two-sum", json!({ "v": 2 })).unwrap(),
        ReportSave::Saved,
    );
    assert_eq!(
        list_reports(&accounts, user).unwrap().len() as i64,
        MAX_REPORTS_PER_USER
    );
}

#[test]
fn deleting_reports_is_scoped_idempotent_and_reclaims_quota() {
    let path = scratch("delete-reports");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let deleting = user_id_for(&accounts, &sign_in_as(&path, "deleting", -1));
    let other = user_id_for(&accounts, &sign_in_as(&path, "other", -2));
    for index in 0..MAX_REPORTS_PER_USER {
        save_report(
            &accounts,
            deleting,
            &format!("r{index}"),
            "two-sum",
            json!({}),
        )
        .unwrap();
    }
    save_report(&accounts, other, "other-report", "two-sum", json!({})).unwrap();

    assert_eq!(
        delete_reports(&accounts, deleting).unwrap() as i64,
        MAX_REPORTS_PER_USER
    );
    assert!(list_reports(&accounts, deleting).unwrap().is_empty());
    assert_eq!(list_reports(&accounts, other).unwrap().len(), 1);
    assert_eq!(delete_reports(&accounts, deleting).unwrap(), 0);
    assert_eq!(
        save_report(&accounts, deleting, "after-clear", "two-sum", json!({})).unwrap(),
        ReportSave::Saved,
    );
}

#[test]
fn deleting_one_report_takes_only_that_report_of_its_owner() {
    let path = scratch("delete-report");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let deleting = user_id_for(&accounts, &sign_in_as(&path, "deleting", -1));
    let other = user_id_for(&accounts, &sign_in_as(&path, "other", -2));
    for id in ["keep", "drop"] {
        save_report(&accounts, deleting, id, "two-sum", json!({})).unwrap();
    }
    save_report(&accounts, other, "theirs", "two-sum", json!({})).unwrap();

    assert_eq!(delete_report(&accounts, deleting, "theirs").unwrap(), 0);
    assert_eq!(list_reports(&accounts, other).unwrap().len(), 1);

    assert_eq!(delete_report(&accounts, deleting, "drop").unwrap(), 1);
    let left = list_reports(&accounts, deleting).unwrap();
    assert_eq!((left.len(), &left[0]["id"]), (1, &json!("keep")));
    assert_eq!(delete_report(&accounts, deleting, "drop").unwrap(), 0);
}

/// Reports written inside one second still come back in one order.
///
/// Both timestamps are whole seconds, so a candidate who finishes two
/// interviews in the same second ties on either sort key, and without a
/// third the answer would be whatever the query plan felt like. Anything
/// reading the list as a chronology needs it to be the same answer twice.
#[test]
fn reports_saved_in_the_same_second_come_back_in_a_stable_order() {
    let path = scratch("report-order");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &sign_in(&path, "quick"));
    for id in ["a", "b", "c"] {
        assert_eq!(
            save_report(&accounts, user, id, "two-sum", json!({})).unwrap(),
            ReportSave::Saved,
        );
    }

    let ids = |accounts: &Accounts| -> Vec<Value> {
        let rows = list_reports(accounts, user).unwrap();
        rows.iter().map(|row| row["id"].clone()).collect()
    };

    // The tie-break named, not merely "the same twice": SQLite happens to
    // return small tables in insertion order, so asserting only that two reads
    // agree passes just as well with no third sort key at all.
    assert_eq!(ids(&accounts), ["c", "b", "a"]);
    // And on a connection that planned the statement for itself.
    assert_eq!(ids(&accounts_at(&path)), ["c", "b", "a"]);
}

/// The quota is per account, so one candidate filling up must not lock out
/// anyone else, and it must not change who owns which id.
#[test]
fn the_quota_is_per_account_and_does_not_leak_ownership() {
    let path = scratch("quota-scope");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let full = user_id_for(&accounts, &sign_in_as(&path, "full-account", -1));
    let fresh = user_id_for(&accounts, &sign_in_as(&path, "fresh-account", -2));
    for index in 0..MAX_REPORTS_PER_USER {
        save_report(&accounts, full, &format!("r{index}"), "two-sum", json!({})).unwrap();
    }

    assert_eq!(
        save_report(&accounts, fresh, "mine", "two-sum", json!({})).unwrap(),
        ReportSave::Saved,
    );
    // Someone else's id is refused as theirs, not absorbed into the quota.
    assert_eq!(
        save_report(&accounts, fresh, "r0", "two-sum", json!({})).unwrap(),
        ReportSave::NotOwner,
    );
    assert_eq!(list_reports(&accounts, fresh).unwrap().len(), 1);

    // And the full account gets the same answer: a taken id is a conflict, not
    // a ceiling, or the 409 the caller needs would arrive as a 507.
    assert_eq!(
        save_report(&accounts, full, "mine", "two-sum", json!({})).unwrap(),
        ReportSave::NotOwner,
    );
}

/// The expiry is enforced by the lookup, not by the sweep. The sweep runs at
/// startup and on a timer, so between two runs the only thing standing
/// between a stale cookie and a signed-in session is the `expires_at`
/// comparison inside the query. Drop it and every cookie this deployment
/// ever issued is immortal, including the ones on machines that were lost,
/// which is the reason the column exists at all.
///
/// The row is asserted to still be there afterwards, because a test that
/// only checked for `None` would pass just as well against a lookup with no
/// expiry guard if something had quietly deleted the session first.
#[test]
fn a_session_stops_working_once_its_expiry_has_passed() {
    let path = scratch("expired-session");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let session = sign_in(&path, "late-candidate");
    assert!(
        session_user(&accounts, &session).unwrap().is_some(),
        "a fresh session authenticates, or the rest of this proves nothing"
    );

    // Backdated rather than waited out: the lifetime is thirty days.
    accounts
        .with(|connection| connection.execute("UPDATE sessions SET expires_at = 1", []))
        .unwrap();

    assert!(
        session_user(&accounts, &session).unwrap().is_none(),
        "an expired cookie must not sign anyone in"
    );
    assert_eq!(
        session_ids(&path).len(),
        1,
        "the row is still on disk, so it is the query that refused it"
    );
}

/// `email_verified` gates the column, and nothing but this filter reads it
/// on the way out. The flag can go to zero after the address was stored:
/// GitHub reports an address as unverified once its owner removes the
/// confirmation, and the next sign-in writes that back. An address the flag
/// no longer vouches for is a recording-delivery target nobody confirmed,
/// which is a report mailed to whoever holds that mailbox now.
///
/// Written to the column directly, because the OAuth path clears the
/// address and the flag together and the guard exists for the case where
/// they disagree.
#[test]
fn an_address_the_flag_no_longer_vouches_for_is_not_handed_back() {
    let path = scratch("unvouched-address");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let session = create_session(
        &accounts,
        &GitHubProfile {
            // Positive, because only an id GitHub issued ever earns a stored
            // address.
            github_id: 4242,
            login: "verified-candidate".to_string(),
            avatar_url: None,
            verified_email: Some("candidate@example.test".to_string()),
        },
    )
    .unwrap();
    assert_eq!(
        session_user(&accounts, &session)
            .unwrap()
            .unwrap()
            .verified_email,
        Some("candidate@example.test".to_string()),
        "a vouched-for address is handed back, or the rest of this proves nothing"
    );

    accounts
        .with(|connection| connection.execute("UPDATE users SET email_verified = 0", []))
        .unwrap();

    assert_eq!(
        session_user(&accounts, &session)
            .unwrap()
            .unwrap()
            .verified_email,
        None,
        "the flag went to zero, so the address is not a delivery target"
    );
    let stored: Option<String> = accounts
        .with(|connection| connection.query_row("SELECT email FROM users", [], |row| row.get(0)))
        .unwrap();
    assert_eq!(
        stored,
        Some("candidate@example.test".to_string()),
        "the column is unchanged, so it is the flag that withheld it"
    );
}

/// One logout signs out one browser. The `WHERE id = ?1` is the whole of
/// that: widen it and every sign-out is a sign-out of the deployment,
/// dropping every candidate mid-interview and answering the next request
/// from anyone with a 401 they cannot explain.
///
/// Three sessions, because the two widenings fail differently and a
/// narrower fixture cannot tell them apart. Dropping the clause outright
/// empties the table; scoping it to the account instead of the session
/// signs the same person out of their other browser, which is the shape a
/// "log me out" that reads the row first would naturally take. The signing
/// out account holds two of the three so that both are refused here.
///
/// The second session needs a positive `github_id`: a self-declared login
/// mints a fresh negative id per sign-in and `github_id` is UNIQUE, so
/// signing in twice as one account is only reachable through the id GitHub
/// issued, which adopts the row it already owns.
#[test]
fn signing_one_account_out_leaves_every_other_signed_in() {
    let path = scratch("scoped-logout");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let leaving = sign_in_as(&path, "leaving", 7);
    let other_browser = sign_in_as(&path, "leaving", 7);
    let staying = sign_in_as(&path, "staying", -2);
    assert_eq!(session_ids(&path).len(), 3);

    delete_session(&accounts, &leaving).unwrap();

    assert!(
        session_user(&accounts, &leaving).unwrap().is_none(),
        "the browser that signed out is signed out"
    );
    assert_eq!(
        session_user(&accounts, &other_browser)
            .unwrap()
            .map(|user| user.login),
        Some("leaving".to_string()),
        "the same account's other browser is still signed in"
    );
    assert_eq!(
        session_user(&accounts, &staying)
            .unwrap()
            .map(|user| user.login),
        Some("staying".to_string()),
        "nobody else was signed out"
    );
    assert_eq!(
        session_ids(&path).len(),
        2,
        "exactly one row went, so the delete was scoped rather than lucky"
    );
}

/// The interview id is the candidate's own and travels in a request they
/// control, so ownership is the only thing separating claiming your own
/// interview from binding somebody else's consent to a room you are about
/// to be handed a token for. `AND account_id = ?2` is that check, and it is
/// the whole of it: the other guards ask whether the interview is claimable,
/// not whose it is.
///
/// The refused claim is followed by the owner's, because a claim that
/// refused everyone would satisfy the first assertion on its own.
#[test]
fn a_room_claim_is_refused_to_an_account_that_does_not_hold_the_interview() {
    let path = scratch("claim-owner");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let holder = user_id_for(&accounts, &sign_in_as(&path, "holder", -1));
    let stranger = user_id_for(&accounts, &sign_in_as(&path, "stranger", -2));
    create_interview(&accounts, "int-owned", holder, "2026-08-21", 5).unwrap();

    assert!(
        !claim_interview_room(&accounts, "int-owned", stranger, "interview-bbb").unwrap(),
        "an interview this account does not hold is not claimable by it"
    );
    assert_eq!(
        interview_for_account(&accounts, "int-owned", holder)
            .unwrap()
            .unwrap()
            .room_name,
        None,
        "the refused claim must not have bound a room either"
    );

    assert!(
        claim_interview_room(&accounts, "int-owned", holder, "interview-aaa").unwrap(),
        "the account that does hold it still claims it"
    );
}

/// The constant and the list are one fact written twice, and only the list
/// is append-only by construction. A migration appended without bumping the
/// constant reaches a fresh database, because `migrate` runs everything
/// from index zero, and never reaches an existing one, because that
/// database's `user_version` already equals the constant and `migrate`
/// returns before looking. The deployment then holds two different schemas
/// and neither the startup nor the queries say so; the first symptom is a
/// missing table on the machine that has been up longest.
///
/// Stated as the count rather than as a literal so it stays true as the
/// list grows: each entry takes the database from index `n` to `n + 1`, so
/// the version after all of them is exactly how many there are.
#[test]
fn the_schema_version_is_the_number_of_migrations_there_are() {
    assert_eq!(
        ACCOUNT_SCHEMA_VERSION,
        ACCOUNT_MIGRATIONS.len() as i64,
        "a migration was appended without bumping ACCOUNT_SCHEMA_VERSION"
    );
}

#[test]
fn interview_lookup_is_scoped_to_its_account() {
    let path = scratch("lookup-owner");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let holder = user_id_for(&accounts, &sign_in_as(&path, "holder", -1));
    let stranger = user_id_for(&accounts, &sign_in_as(&path, "stranger", -2));
    create_interview(&accounts, "int-owned", holder, "2026-08-21", 5).unwrap();

    assert_eq!(
        interview_for_account(&accounts, "missing", holder).unwrap(),
        None
    );
    assert_eq!(
        interview_for_account(&accounts, "int-owned", stranger).unwrap(),
        None
    );
    assert_eq!(
        interview_for_account(&accounts, "int-owned", holder).unwrap(),
        Some(Interview {
            id: "int-owned".into(),
            account_id: holder,
            consent_version: "2026-08-21".into(),
            consent_at: 5,
            consent_withdrawn_at: None,
            room_name: None,
        })
    );
}

fn seed_claimed_interviews(accounts: &Accounts, user: i64, count: i64) {
    accounts
        .with(|connection| {
            connection.execute(
                "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
             INSERT INTO interviews (id, account_id, consent_version, consent_at, room_name)
             SELECT 'claimed-' || i, ?2, 'v1', 1, 'room-' || i FROM n",
                (count, user),
            )?;
            Ok(())
        })
        .unwrap();
}

fn race_account_writes<T: Send>(
    path: &Path,
    write: impl Fn(&Accounts, usize) -> T + Sync,
) -> Vec<T> {
    let writers: Vec<_> = (0..8).map(|_| accounts_at(path)).collect();
    let barrier = std::sync::Barrier::new(writers.len());
    std::thread::scope(|scope| {
        let handles: Vec<_> = writers
            .iter()
            .enumerate()
            .map(|(index, writer)| {
                let barrier = &barrier;
                let write = &write;
                scope.spawn(move || {
                    barrier.wait();
                    write(writer, index)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    })
}

#[test]
fn concurrent_report_saves_cannot_overshoot_the_account_quota() {
    let path = scratch("concurrent-report-quota");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &sign_in(&path, "candidate"));
    accounts
        .with(|connection| {
            connection.execute(
                "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
             INSERT INTO reports (id, user_id, problem_id, payload, created_at, updated_at)
             SELECT 'r' || i, ?2, 'two-sum', '{}', 1, 1 FROM n",
                (MAX_REPORTS_PER_USER - 1, user),
            )?;
            Ok(())
        })
        .unwrap();
    let outcomes = race_account_writes(&path, |writer, index| {
        save_report(
            writer,
            user,
            &format!("concurrent-{index}"),
            "two-sum",
            json!({}),
        )
        .unwrap()
    });
    assert_eq!(
        outcomes
            .iter()
            .filter(|outcome| **outcome == ReportSave::Saved)
            .count(),
        1
    );
    assert_eq!(
        outcomes
            .iter()
            .filter(|outcome| **outcome == ReportSave::AtCapacity)
            .count(),
        7
    );
    assert_eq!(
        list_reports(&accounts, user).unwrap().len() as i64,
        MAX_REPORTS_PER_USER
    );
}

#[test]
fn account_transactions_reserve_the_writer_and_rollback_on_error() {
    let path = scratch("transaction");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let other = rusqlite::Connection::open(&path).unwrap();
    other.busy_timeout(std::time::Duration::ZERO).unwrap();
    let insert = "INSERT INTO users (github_id, login, created_at, updated_at)
                  VALUES (42, 'candidate', 1, 1)";
    let result: rusqlite::Result<()> = accounts.transaction(|connection| {
        let error = other.execute(insert, []).unwrap_err();
        assert_eq!(
            error.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DatabaseBusy)
        );
        connection.execute(insert, [])?;
        Err(rusqlite::Error::InvalidQuery)
    });
    assert!(matches!(result, Err(rusqlite::Error::InvalidQuery)));
    assert_eq!(
        other
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
    accounts
        .transaction(|connection| connection.execute(insert, []))
        .unwrap();
    assert_eq!(
        other
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn concurrent_interview_creation_reuses_the_original_consent() {
    let path = scratch("concurrent-interview");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &sign_in(&path, "candidate"));
    let interviews = race_account_writes(&path, |writer, index| {
        create_interview(writer, &format!("int-{index}"), user, "v1", index as i64)
            .unwrap()
            .unwrap()
    });
    assert_eq!(interviews.len(), 8);
    assert!(
        interviews
            .iter()
            .all(|interview| interview == &interviews[0])
    );
    assert_eq!(
        interview_for_account(&accounts, &interviews[0].id, user)
            .unwrap()
            .as_ref(),
        Some(&interviews[0])
    );
    seed_claimed_interviews(&accounts, user, MAX_INTERVIEWS_PER_USER - 1);
    assert_eq!(
        create_interview(&accounts, "unused", user, "v1", 99).unwrap(),
        Some(interviews[0].clone())
    );
    assert_eq!(
        create_interview(&accounts, "refused", user, "v2", 99).unwrap(),
        None
    );
}

#[test]
fn concurrent_interview_creation_cannot_overshoot_the_account_quota() {
    let path = scratch("concurrent-interview-quota");
    initialize_account_database(&path).unwrap();
    let accounts = accounts_at(&path);
    let user = user_id_for(&accounts, &sign_in(&path, "candidate"));
    seed_claimed_interviews(&accounts, user, MAX_INTERVIEWS_PER_USER - 1);
    let outcomes = race_account_writes(&path, |writer, index| {
        create_interview(
            writer,
            &format!("int-{index}"),
            user,
            &format!("racing-{index}"),
            99,
        )
        .unwrap()
    });
    assert_eq!(
        outcomes.iter().filter(|outcome| outcome.is_some()).count(),
        1
    );
}

/// Task mode takes the signed-in user's GitHub id as the learner's identity,
/// so only an id GitHub issued counts: zero and the negative ids minted for a
/// self-declared login are no one's.
#[test]
fn only_a_positive_github_id_is_reported_on_the_session() {
    let dir = scratch("session-github-id");
    initialize_account_database(dir.as_ref()).unwrap();
    let accounts = accounts_at(dir.as_ref());
    for (login, github_id, expected) in [
        ("issued", 42, Some(42)),
        ("zero", 0, None),
        ("declared", -7, None),
    ] {
        let session = sign_in_as(dir.as_ref(), login, github_id);
        let user = session_user(&accounts, &session).unwrap().unwrap();
        assert_eq!(user.github_id, expected, "{login}");
    }
}
