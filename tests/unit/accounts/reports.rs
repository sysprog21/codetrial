use super::*;
use crate::accounts::GitHubLoginConfig;
use serde_json::json;

/// The list is written into one buffer sized from the stored text before the
/// first row goes in. Reserving too little regrows it to twice the size while
/// the rows are written, and reserving far too much holds memory the response
/// never uses; either leaves the buffer well past what the response needs.
#[test]
fn the_report_list_buffer_is_sized_from_its_rows() {
    let accounts = Accounts::open(GitHubLoginConfig {
        oauth: None,
        session_secret: "report-list".into(),
        db_path: ":memory:".into(),
        oauth_base_url: String::new(),
        api_base_url: String::new(),
    })
    .unwrap();
    accounts.initialize_schema().unwrap();
    accounts
        .with(|connection| {
            connection.execute(
                "INSERT INTO users (id, github_id, login, created_at, updated_at)
                 VALUES (1, 101, 'one', 1, 1)",
                [],
            )
        })
        .unwrap();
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
