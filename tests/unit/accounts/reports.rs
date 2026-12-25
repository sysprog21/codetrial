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
