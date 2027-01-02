//! The `report_interview_migration_tests` module of `src/accounts/schema.rs`,
//! kept apart because `schema.migration_tests.rs` is near its size ceiling.

use super::*;
use crate::accounts::{MAX_REPORT_INTERVIEW_ID_BYTES, ReportSave, save_report};
use serde_json::{Value, json};

/// Each report's id and the interview it is indexed under, by id.
fn indexed(connection: &rusqlite::Connection) -> rusqlite::Result<Vec<(String, Option<String>)>> {
    connection
        .prepare("SELECT id, interview_id FROM reports ORDER BY id")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}

/// A version 18 database holds reports that name their interview only in the
/// payload. The upgrade indexes each under it, and leaves out, without
/// failing, a payload that names none, names something no request can ask for,
/// or is not JSON at all.
#[test]
fn an_existing_report_is_indexed_under_the_interview_its_payload_names() {
    let path = crate::scratch::Scratch::new("report-interview-backfill");
    initialize_account_database(&path).unwrap();
    super::migration_tests::rewind_to(&path, 18);
    assert!(
        !super::migration_tests::columns(&path, "reports").contains(&"interview_id".to_string()),
        "the fixture did not drop interview_id at version 18"
    );
    assert_eq!(
        super::migration_tests::report_indexes(&path),
        ["reports_by_user"]
    );

    // Two bytes a character, so a bound counted in characters would keep the
    // one that is over.
    let longest = "\u{e9}".repeat(MAX_REPORT_INTERVIEW_ID_BYTES / 2);
    let over = format!("{longest}a");
    let named = |interview: Value| json!({ "interviewId": interview }).to_string();
    let rows = [
        ("array", named(json!(["int"])), None),
        ("empty", named(json!("")), None),
        ("longest", named(json!(longest)), Some(longest)),
        ("missing", "{}".to_string(), None),
        ("not-json", "not json".to_string(), None),
        ("null", named(Value::Null), None),
        ("number", named(json!(7)), None),
        ("one-byte", named(json!("i")), Some("i".to_string())),
        ("over", named(json!(over)), None),
        ("plain", named(json!("int-1")), Some("int-1".to_string())),
    ];
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO users (id, github_id, login, created_at, updated_at)
                 VALUES (1, 1, 'octo', 1, 1);",
            )
            .unwrap();
        for (id, payload, _) in &rows {
            connection
                .execute(
                    "INSERT INTO reports (id, user_id, problem_id, payload, created_at, updated_at)
                     VALUES (?1, 1, 'two-sum', ?2, 1, 1)",
                    (id, payload),
                )
                .unwrap();
        }
    }

    initialize_account_database(&path).unwrap();

    assert_eq!(
        super::migration_tests::user_version(&path),
        ACCOUNT_SCHEMA_VERSION
    );
    let connection = rusqlite::Connection::open(&path).unwrap();
    let expected = rows.map(|(id, _, interview)| (id.to_string(), interview));
    assert_eq!(indexed(&connection).unwrap(), expected);
}

/// The upgrade leaves one index on the account's reports, and every read that
/// narrows to an account uses it: the list, the quota's count, the delete of
/// them all, and the one interview's report, which is found by both columns so
/// that none of the account's others is read.
#[test]
fn one_index_serves_every_read_of_an_accounts_reports() {
    let path = crate::scratch::Scratch::new("report-interview-index");
    initialize_account_database(&path).unwrap();
    super::migration_tests::rewind_to(&path, 18);
    initialize_account_database(&path).unwrap();
    assert_eq!(
        super::migration_tests::report_indexes(&path),
        ["reports_by_interview"]
    );

    let newest_first = "ORDER BY updated_at DESC, created_at DESC, id DESC";
    let row = "SELECT id, problem_id, payload, created_at, updated_at FROM reports";
    for (query, columns) in [
        (
            format!("{row} WHERE user_id = ?1 {newest_first}"),
            "user_id=?",
        ),
        (
            "SELECT COUNT(*) FROM reports WHERE user_id = ?1".to_string(),
            "user_id=?",
        ),
        (
            "DELETE FROM reports WHERE user_id = ?1".to_string(),
            "user_id=?",
        ),
        (
            format!("{row} WHERE user_id = ?1 AND interview_id = ?1 {newest_first} LIMIT 1"),
            "user_id=? AND interview_id=?",
        ),
    ] {
        let plan = super::migration_tests::query_plan(&path, &query);
        assert!(
            plan.contains(&format!("INDEX reports_by_interview ({columns})")),
            "{query}: {plan}"
        );
    }
}

/// A save writes the index beside the payload under the bound the backfill
/// uses, and a later save of the same report moves it, so a report is never
/// found under an interview its payload no longer names.
#[test]
fn a_saved_report_is_indexed_under_the_interview_it_last_named() {
    let accounts = crate::accounts::fixture::memory_accounts();
    let longest = "\u{e9}".repeat(MAX_REPORT_INTERVIEW_ID_BYTES / 2);
    let over = format!("{longest}a");
    for (payload, expected) in [
        (json!({ "interviewId": "first" }), Some("first")),
        (json!({ "interviewId": "second" }), Some("second")),
        (json!({ "interviewId": longest }), Some(longest.as_str())),
        (json!({ "interviewId": over }), None),
        (json!({ "interviewId": "i" }), Some("i")),
        (json!({ "interviewId": "" }), None),
        (json!({ "interviewId": "fourth" }), Some("fourth")),
        (json!({}), None),
    ] {
        assert_eq!(
            save_report(&accounts, 1, "r", "two-sum", payload.clone()).unwrap(),
            ReportSave::Saved
        );
        assert_eq!(
            accounts.with(indexed).unwrap(),
            [("r".to_string(), expected.map(str::to_string))],
            "{payload}"
        );
    }
}
