use super::*;
use serde_json::json;

/// The list is written into one buffer sized from the stored text before the
/// first row goes in. Reserving too little regrows it to twice the size while
/// the rows are written, and reserving far too much holds memory the response
/// never uses; either leaves the buffer well past what the response needs.
#[test]
fn the_report_list_buffer_is_sized_from_its_rows() {
    let accounts = crate::accounts::fixture::memory_accounts();
    let rows = 3;
    for index in 0..rows {
        let id = format!("{index}-{}", "r".repeat(40));
        let payload = json!({ "problemId": "two-sum", "notes": "n".repeat(10_000) });
        assert_eq!(
            save_report(&accounts, 1, &id, "two-sum", payload).unwrap(),
            ReportSave::Saved
        );
    }

    let body = list_reports(&accounts, 1).unwrap();
    let listed: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(listed["reports"].as_array().unwrap().len(), rows);
    let spare = body.capacity() - body.len();
    assert!(
        spare <= rows * LISTED_ROW_ALLOWANCE + LISTING_FRAME.len(),
        "{spare} bytes spare for a {} byte list",
        body.len()
    );
}

/// Ids count past `ID_ALLOWANCE` byte for byte, both of them, on a payload
/// already at the ceiling or one byte under it.
#[test]
fn ids_past_their_allowance_count_against_the_ceiling_byte_for_byte() {
    let accounts = crate::accounts::fixture::memory_accounts();
    // `{"x":""}` is eight bytes around the padding.
    let payload = |bytes: usize| json!({ "x": "a".repeat(bytes - 8) });
    let save = |id: &str, problem: &str, bytes| {
        save_report(&accounts, 1, id, problem, payload(bytes)).unwrap()
    };
    let at = |extra: usize| "i".repeat(ID_ALLOWANCE - 1 + extra);

    assert_eq!(save(&at(0), "p", MAX_REPORT_BYTES), ReportSave::Saved);
    assert_eq!(save(&at(1), "p", MAX_REPORT_BYTES), ReportSave::TooLarge);
    assert_eq!(save(&at(1), "p", MAX_REPORT_BYTES - 1), ReportSave::Saved);
    assert_eq!(
        save(&at(2), "p", MAX_REPORT_BYTES - 1),
        ReportSave::TooLarge
    );
}

fn save_revision(accounts: &Accounts, revision: serde_json::Value) -> ReportSave {
    let payload = json!({ "problemId": "two-sum", "reportRevision": revision });
    save_report(accounts, 1, "revised", "two-sum", payload).unwrap()
}

fn stored_revision(accounts: &Accounts) -> serde_json::Value {
    let listed: serde_json::Value =
        serde_json::from_slice(&list_reports(accounts, 1).unwrap()).unwrap();
    listed["reports"][0]["payload"]["reportRevision"].clone()
}

/// A save that timed out on the page can still reach the database after a
/// later save of the same report. The account keeps the later revision, and
/// the late write answers as saved: the id is the caller's, and the copy they
/// asked for is stored.
#[test]
fn an_older_revision_arriving_late_keeps_the_newer_report() {
    let accounts = crate::accounts::fixture::memory_accounts();

    assert_eq!(save_revision(&accounts, json!(2)), ReportSave::Saved);
    assert_eq!(save_revision(&accounts, json!(1)), ReportSave::Saved);
    assert_eq!(stored_revision(&accounts), json!(2));

    assert_eq!(save_revision(&accounts, json!(3)), ReportSave::Saved);
    assert_eq!(stored_revision(&accounts), json!(3));
}

/// The late save may name another interview than the stored one. It moves
/// neither the payload nor the interview the report is found by, which would
/// otherwise come apart; a save that is not older moves both.
#[test]
fn an_older_revision_naming_another_interview_moves_nothing() {
    let accounts = crate::accounts::fixture::memory_accounts();
    let save = |revision: u32, interview: &str| {
        let payload = json!({ "interviewId": interview, "reportRevision": revision });
        save_report(&accounts, 1, "revised", "two-sum", payload).unwrap()
    };
    let found = |interview: &str| {
        let body = report_for_interview(&accounts, 1, interview).unwrap();
        let found: serde_json::Value = serde_json::from_slice(&body).unwrap();
        found["reports"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["payload"].clone())
            .collect::<Vec<_>>()
    };
    let none: [serde_json::Value; 0] = [];

    assert_eq!(save(2, "first"), ReportSave::Saved);
    assert_eq!(save(1, "second"), ReportSave::Saved);
    let kept = json!({ "interviewId": "first", "reportRevision": 2 });
    assert_eq!(found("first"), [kept]);
    assert_eq!(found("second"), none);

    assert_eq!(save(2, "second"), ReportSave::Saved);
    let moved = json!({ "interviewId": "second", "reportRevision": 2 });
    assert_eq!(found("second"), [moved]);
    assert_eq!(found("first"), none);
}

/// A revision the page does not read as a whole number from 0 to
/// `Number.MAX_SAFE_INTEGER` counts as 0, so it neither holds back a numbered
/// save nor replaces one.
#[test]
fn a_revision_that_is_not_a_whole_number_counts_as_zero() {
    let accounts = crate::accounts::fixture::memory_accounts();
    let unsafe_integer = json!(9_007_199_254_740_992_u64);
    for odd in [
        json!("9"),
        json!(9.5),
        json!(-4),
        json!(null),
        unsafe_integer,
    ] {
        assert_eq!(save_revision(&accounts, odd.clone()), ReportSave::Saved);
        assert_eq!(save_revision(&accounts, json!(1)), ReportSave::Saved);
        assert_eq!(stored_revision(&accounts), json!(1), "{odd} held back 1");
        assert_eq!(save_revision(&accounts, odd.clone()), ReportSave::Saved);
        assert_eq!(stored_revision(&accounts), json!(1), "{odd} replaced 1");
        delete_report(&accounts, 1, "revised").unwrap();
        assert_eq!(save_revision(&accounts, json!(0)), ReportSave::Saved);
        assert_eq!(save_revision(&accounts, odd.clone()), ReportSave::Saved);
        assert_eq!(stored_revision(&accounts), odd, "{odd} did not replace 0");
        delete_report(&accounts, 1, "revised").unwrap();
    }
}

/// The page reads `2.0` as 2, and the largest safe integer as itself, so the
/// server orders them the same way.
#[test]
fn a_whole_number_revision_counts_however_it_is_written() {
    let accounts = crate::accounts::fixture::memory_accounts();
    assert_eq!(save_revision(&accounts, json!(1)), ReportSave::Saved);
    assert_eq!(save_revision(&accounts, json!(2.0)), ReportSave::Saved);
    assert_eq!(stored_revision(&accounts), json!(2.0));
    assert_eq!(save_revision(&accounts, json!(1)), ReportSave::Saved);
    assert_eq!(stored_revision(&accounts), json!(2.0));

    let largest = json!(9_007_199_254_740_991_u64);
    assert_eq!(save_revision(&accounts, largest.clone()), ReportSave::Saved);
    assert_eq!(save_revision(&accounts, json!(3)), ReportSave::Saved);
    assert_eq!(stored_revision(&accounts), largest);
}
