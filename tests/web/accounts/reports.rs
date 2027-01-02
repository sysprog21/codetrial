//! What a saved report costs the account that keeps it: how large one may be,
//! as read and as stored, how many one account keeps, and how often it may
//! save.
//!
//! A module of the `tests/web.rs` target, declared there by path beside the
//! other `tests/web/` modules, so it shares that binary and its helpers.

use super::*;

use codetrial::accounts::{MAX_REPORT_BYTES, MAX_REPORT_INTERVIEW_ID_BYTES, MAX_REPORTS_PER_USER};
use codetrial::web::REPORT_RATE_LIMIT;

/// `/api/reports` is an authenticated write whose rate limit bounds how often,
/// not how much, and the client picks its own row ids, so without a ceiling one
/// account can grow the database until the disk runs out. 507 rather than 429:
/// waiting does not help, so telling the client to retry would be a lie.
#[tokio::test]
async fn a_full_account_cannot_grow_the_report_database() {
    let (config, cookie, path) = signed_in_web_config("report-quota");
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        for index in 0..MAX_REPORTS_PER_USER {
            connection.execute(
                "INSERT INTO reports (id, user_id, problem_id, payload, created_at, updated_at) VALUES (?1, 1, 'two-sum', '{}', 1, 1)",
                [format!("seeded-{index}")],
            ).unwrap();
        }
    }
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    let refused = json!({"id":"one-too-many","problemId":"three-sum","score":9});
    let refused = post_report(&client, &base, &cookie, refused.to_string()).await;
    assert_eq!(refused.status(), 507);

    // The interview in progress still has to be able to save, or the ceiling
    // breaks the feature it protects.
    let rewritten = json!({"id":"seeded-0","problemId":"two-sum","score":10});
    let rewritten = post_report(&client, &base, &cookie, rewritten.to_string()).await;
    assert_eq!(rewritten.status(), 200);

    let stored = listed_ids(&client, &base, &cookie).await;
    assert_eq!(
        stored.len() as i64,
        MAX_REPORTS_PER_USER,
        "the refused write must not have landed",
    );

    server.shutdown().await;
    remove_database(path).await;
}

/// A report gets its own ceiling, and the endpoint has to use it.
///
/// `body_limit_matches_non_working_reference` pins the two constants and no
/// more: swapping `MAX_REPORT_BYTES` for `MAX_BODY_BYTES` at the one place the
/// report body is read passed every test in this file, and a graded report is
/// routinely larger than a session request. The failure would arrive as a 413
/// at the end of a finished interview, which is the worst moment to lose one.
///
/// Sized off the constants rather than off numbers, so raising either ceiling
/// keeps this asking the question it means.
#[tokio::test]
async fn a_report_is_bounded_by_its_own_ceiling_rather_than_the_session_one() {
    let (config, cookie, path) = signed_in_web_config("report-size");
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();
    let report = |id: &str, bytes: usize| {
        let summary = "s".repeat(bytes);
        json!({ "id": id, "problemId": "two-sum", "summary": summary })
    };

    let post = |body: String| post_report(&client, &base, &cookie, body);

    // Past what a session request may be, and well inside what a report may be.
    let accepted = post(report("roomy", MAX_BODY_BYTES * 4).to_string()).await;
    assert_eq!(
        accepted.status(),
        200,
        "a report larger than a session request is still a report"
    );

    // A body of exactly the ceiling is accepted, and one byte more is not.
    let sized = |id: &str, bytes: usize| {
        let overhead = report(id, 0).to_string().len();
        let body = report(id, bytes - overhead).to_string();
        assert_eq!(body.len(), bytes);
        body
    };
    let at_ceiling = post(sized("full", MAX_REPORT_BYTES)).await;
    assert_eq!(at_ceiling.status(), 200, "the ceiling itself is accepted");
    let refused = post(sized("enormous", MAX_REPORT_BYTES + 1)).await;
    assert_eq!(refused.status(), 413, "and the ceiling is still a ceiling");

    // A body that is not JSON, and one naming no problem, are the client's
    // mistake and each says which.
    let malformed = post("not json".to_string()).await;
    assert_eq!(malformed.status(), 400);
    assert_eq!(
        malformed.json::<Value>().await.unwrap()["error"],
        "Report must be JSON."
    );

    // A lone surrogate is the one six-byte escape the page's sanitizing keeps,
    // and the parse here refuses it, so the ceiling need not count it.
    let lone = r#"{"id":"lone","problemId":"two-sum","summary":"\ud83c"}"#;
    assert_eq!(post(lone.to_string()).await.status(), 400);

    let orphan = json!({ "id": "orphan", "score": 7 }).to_string();
    let unattributed = post(orphan).await;
    assert_eq!(unattributed.status(), 400);
    assert_eq!(
        unattributed.json::<Value>().await.unwrap()["error"],
        "Report is missing problemId."
    );

    // Only the accepted one landed: a refusal that had already written the row
    // would answer the same way and leave the account a report it never saved.
    let mut ids = listed_ids(&client, &base, &cookie).await;
    ids.sort_unstable();
    assert_eq!(ids, vec!["full", "roomy"]);

    server.shutdown().await;
    remove_database(path).await;
}

#[test]
fn body_limit_matches_non_working_reference() {
    assert_eq!(MAX_BODY_BYTES, 8192);

    // Reports carry graded prose, so they get their own, larger ceiling, sized
    // above the largest entry web/lib.js lets the page save; the browser test
    // "the largest report entry the page can save fits the server's ceiling"
    // reads it from src/accounts/reports.rs and holds it to that.
    assert_eq!(MAX_REPORT_BYTES, 393_216);
    assert_eq!(DEFAULT_WEB_DIR, "web");
}

/// The bound on a report holds for the copy that is stored, not only for the
/// body that was read.
///
/// The server parses the body and stores its own serialization, which can be
/// several times longer than what was sent: `1e15` comes back as
/// `1000000000000000.0`. A body inside the read limit could then store a row
/// past it, and the per-account total the limit is meant to bound would not
/// hold. Such a body is refused as an over-limit body is, and nothing lands.
#[tokio::test]
async fn a_report_whose_stored_form_outgrows_the_ceiling_is_refused() {
    let (config, cookie, path) = signed_in_web_config("report-inflated");
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();
    let post = |body: String| post_report(&client, &base, &cookie, body);

    let count = MAX_REPORT_BYTES / 10;
    let numbers = vec!["1e15"; count].join(",");
    let inflated = format!(r#"{{"id":"inflated","problemId":"two-sum","scores":[{numbers}]}}"#);
    assert!(
        inflated.len() < MAX_REPORT_BYTES,
        "the body itself is inside the limit"
    );
    let stored = serde_json::from_str::<Value>(&inflated)
        .unwrap()
        .to_string();
    assert!(
        stored.len() > MAX_REPORT_BYTES,
        "and its stored form is past it, or this asks nothing"
    );
    let refused = post(inflated).await;
    assert_eq!(refused.status(), 413);

    let honest = json!({ "id": "honest", "problemId": "two-sum", "scores": [1, 2.5] });
    let saved = post(honest.to_string()).await;
    assert_eq!(saved.status(), 200, "an ordinary report is still saved");

    assert_eq!(
        listed_ids(&client, &base, &cookie).await,
        vec!["honest"],
        "the refused report was not stored"
    );

    server.shutdown().await;
    remove_database(path).await;
}

/// A body inside the ceiling still parses into many times its size, so how
/// often one account may save is bounded too. The refusal is the 429 every
/// rate limit here answers with, and it is the account that is over its
/// budget, not the server: another account still saves.
#[tokio::test]
async fn an_account_saving_reports_in_a_loop_is_told_to_wait() {
    let (config, cookie, path) = signed_in_web_config("report-rate");
    let other = super::tasks::second_session_account(&path);
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    // An id per account, since a report id belongs to the account that saved it
    // first.
    let report = |id: &str| json!({ "id": id, "problemId": "two-sum", "score": 1 }).to_string();

    for attempt in 0..REPORT_RATE_LIMIT {
        let saved = post_report(&client, &base, &cookie, report("looped")).await;
        assert_eq!(saved.status(), 200, "save {attempt} is inside the budget");
    }
    let refused = post_report(&client, &base, &cookie, report("looped")).await;
    assert_eq!(refused.status(), 429);
    assert_eq!(refused.headers()["retry-after"], "60");

    let elsewhere = post_report(&client, &base, &other, report("elsewhere")).await;
    assert_eq!(
        elsewhere.status(),
        200,
        "another account keeps its own budget"
    );

    server.shutdown().await;
    remove_database(path).await;
}

/// A stored report near the ceiling made of small numbers parses into tens of
/// MiB, and a list answers every report an account holds, so the list embeds
/// each stored payload as the text it is. Its numbers come back as written: a
/// payload read into a JSON value first would round an integer past what a
/// float holds. The page name still replaces the stored id inside it. A
/// payload that is not an object goes out as stored, and one that is not JSON,
/// which only a hand edit stores, as `null`.
#[tokio::test]
async fn a_listed_report_is_its_stored_text() {
    let (config, cookie, path) = signed_in_web_config("report-raw-list");
    let big = "123456789012345678901234567890";
    let zeros = vec!["0"; (MAX_REPORT_BYTES - 200) / 2].join(",");
    let payload = format!(r#"{{"big":{big},"dense":[{zeros}],"problemId":"two-sum"}}"#);
    assert!(payload.len() <= MAX_REPORT_BYTES);
    run(
        &path,
        "INSERT INTO reports (id, user_id, problem_id, payload, created_at, updated_at)
             VALUES ('dense', 1, 'two-sum', ?1, 1, 2), ('listed', 1, 'two-sum', '[1,2]', 1, 1),
                    ('edited', 1, 'two-sum', 'not json', 1, 0)",
        [&payload],
    );
    let (base, server) = spawn_web_server(config).await;

    let listed = http_client()
        .get(format!("{base}/api/reports"))
        .header("cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(listed.status(), 200);
    assert_eq!(listed.headers()["content-type"], "application/json");
    let text = listed.text().await.unwrap();
    assert!(
        text.contains(&format!(r#""big":{big}"#)),
        "the number was rewritten"
    );
    let listed: Value = serde_json::from_str(&text).unwrap();
    let report = &listed["reports"][0];
    let page = codetrial::agent::get_problem(Some("two-sum"))
        .variant()
        .page;
    assert_eq!(
        (
            &report["id"],
            &report["problemId"],
            &report["createdAt"],
            &report["updatedAt"]
        ),
        (&json!("dense"), &json!(page), &json!(1), &json!(2))
    );
    assert_eq!(report["payload"]["problemId"], page);
    assert_eq!(
        report["payload"]["dense"].as_array().unwrap().len(),
        (MAX_REPORT_BYTES - 200) / 2
    );
    assert_eq!(listed["reports"][1]["payload"], json!([1, 2]));
    assert_eq!(listed["reports"][2]["payload"], Value::Null);

    server.shutdown().await;
    remove_database(path).await;
}

/// Posts `body` to `/api/reports` as the account `cookie` signs in.
async fn post_report(
    client: &reqwest::Client,
    base: &str,
    cookie: &str,
    body: String,
) -> reqwest::Response {
    client
        .post(format!("{base}/api/reports"))
        .header("cookie", cookie)
        .header("content-type", "application/json")
        .body(body)
        .send()
        .await
        .unwrap()
}

/// The ids `/api/reports` lists for the account `cookie` signs in, in the
/// order listed.
async fn listed_ids(client: &reqwest::Client, base: &str, cookie: &str) -> Vec<String> {
    ids_at(client, &format!("{base}/api/reports"), cookie).await
}

/// The ids `?interview=` answers with for the account `cookie` signs in.
async fn ids_for_interview(
    client: &reqwest::Client,
    base: &str,
    cookie: &str,
    interview: &str,
) -> Vec<String> {
    let url = format!("{base}/api/reports?interview={interview}");
    ids_at(client, &url, cookie).await
}

async fn ids_at(client: &reqwest::Client, url: &str, cookie: &str) -> Vec<String> {
    let listed = get(client, url, cookie).await;
    assert_eq!(listed.status(), 200, "{url}");
    let listed = listed.json::<Value>().await.unwrap();
    listed["reports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|report| report["id"].as_str().unwrap().to_string())
        .collect()
}

/// A row keeps the report's id and problem beside the payload that names them,
/// so a body that is mostly an id stored nearly twice the ceiling.
#[tokio::test]
async fn a_report_that_is_mostly_its_id_is_held_to_the_ceiling() {
    let (config, cookie, path) = signed_in_web_config("report-long-id");
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();
    let long = "i".repeat(MAX_REPORT_BYTES * 2 / 3);
    for (id, problem) in [(long.as_str(), "two-sum"), ("short", long.as_str())] {
        let body = json!({ "id": id, "problemId": problem }).to_string();
        assert!(
            body.len() < MAX_REPORT_BYTES,
            "the body is inside the limit"
        );
        let refused = post_report(&client, &base, &cookie, body).await;
        assert_eq!(refused.status(), 413);
    }
    assert!(listed_ids(&client, &base, &cookie).await.is_empty());
    server.shutdown().await;
    remove_database(path).await;
}

/// Writes a report row as `save_report` leaves it, with the times a test needs
/// to place it in the order.
fn insert_report(
    path: &std::path::Path,
    (id, user): (&str, i64),
    interview: &str,
    (created_at, updated_at): (i64, i64),
) {
    let payload = json!({ "interviewId": interview, "problemId": "two-sum" }).to_string();
    run(
        path,
        "INSERT INTO reports
             (id, user_id, problem_id, payload, created_at, updated_at, interview_id)
         VALUES (?1, ?2, 'two-sum', ?3, ?4, ?5, ?6)",
        (id, user, payload, created_at, updated_at, interview),
    );
}

/// The replay page wants one report, and the account may hold 200. A saved
/// report is answered alone, in the list's own shape; an interview with none is
/// an empty list, not an error; and the bare route still lists everything.
#[tokio::test]
async fn one_interviews_report_is_answered_alone() {
    let (config, cookie, path) = signed_in_web_config("report-one-interview");
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();
    for (id, interview) in [("one", "int-1"), ("two", "int-2")] {
        let report = json!({ "id": id, "interviewId": interview, "problemId": "two-sum" });
        let saved = post_report(&client, &base, &cookie, report.to_string()).await;
        assert_eq!(saved.status(), 200);
    }

    let url = format!("{base}/api/reports");
    let listed = get(&client, &url, &cookie).await;
    let listed = listed.json::<Value>().await.unwrap();
    let rows = listed["reports"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "the bare route lists every report");
    let expected = rows.iter().find(|row| row["id"] == "one").unwrap();

    let answered = get(&client, &format!("{url}?interview=int-1"), &cookie).await;
    assert_eq!(answered.status(), 200);
    assert_eq!(
        answered.json::<Value>().await.unwrap(),
        json!({ "reports": [expected] }),
        "the row is the one the list holds"
    );
    let missing = get(&client, &format!("{url}?interview=int-3"), &cookie).await;
    assert_eq!(missing.status(), 200);
    assert_eq!(
        missing.json::<Value>().await.unwrap(),
        json!({ "reports": [] })
    );

    server.shutdown().await;
    remove_database(path).await;
}

/// A report names whatever interview its client wrote, so another account can
/// save one naming this account's interview. It is not this account's report,
/// even when it is the newer of the two or the only one.
#[tokio::test]
async fn another_accounts_report_for_the_interview_is_not_answered() {
    let (config, cookie, path) = signed_in_web_config("report-foreign-interview");
    let other = super::tasks::second_session_account(&path);
    insert_report(&path, ("mine", 1), "shared", (1, 1));
    insert_report(&path, ("theirs", 2), "shared", (2, 2));
    insert_report(&path, ("only-theirs", 2), "foreign", (2, 2));
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    assert_eq!(
        ids_for_interview(&client, &base, &cookie, "shared").await,
        ["mine"]
    );
    assert_eq!(
        ids_for_interview(&client, &base, &other, "shared").await,
        ["theirs"]
    );
    assert!(
        ids_for_interview(&client, &base, &cookie, "foreign")
            .await
            .is_empty()
    );

    server.shutdown().await;
    remove_database(path).await;
}

/// Two reports can name one interview, and the replay has always shown the one
/// that comes first in the list. Each pair ties on every key before the one it
/// is about. The winner goes in last, since rows that tie come back in the
/// order they went in when nothing sorts them.
#[tokio::test]
async fn the_newest_report_for_an_interview_is_answered() {
    let (config, cookie, path) = signed_in_web_config("report-newest-interview");
    insert_report(&path, ("z-old", 1), "updated", (9, 1));
    insert_report(&path, ("a-new", 1), "updated", (1, 2));
    insert_report(&path, ("z-first", 1), "created", (1, 3));
    insert_report(&path, ("a-second", 1), "created", (2, 3));
    insert_report(&path, ("a", 1), "tied", (4, 4));
    insert_report(&path, ("b", 1), "tied", (4, 4));
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    let all = listed_ids(&client, &base, &cookie).await;
    for (interview, newest, older) in [
        ("updated", "a-new", "z-old"),
        ("created", "a-second", "z-first"),
        ("tied", "b", "a"),
    ] {
        let place = |id: &str| all.iter().position(|listed| listed == id).unwrap();
        assert!(place(newest) < place(older), "the list says so too");
        assert_eq!(
            ids_for_interview(&client, &base, &cookie, interview).await,
            [newest],
            "{interview}"
        );
    }

    server.shutdown().await;
    remove_database(path).await;
}

/// A malformed interview is refused, never answered with the whole list, which
/// is what the parameter exists to avoid sending. The bound is in bytes and is
/// the one a report is indexed under, so the longest id indexed can be asked
/// for. Someone signed out learns nothing about the parameter.
#[tokio::test]
async fn an_empty_repeated_or_oversized_interview_is_refused() {
    let (config, cookie, path) = signed_in_web_config("report-bad-interview");
    let longest = "i".repeat(MAX_REPORT_INTERVIEW_ID_BYTES);
    insert_report(&path, ("longest", 1), &longest, (1, 1));
    insert_report(&path, ("shortest", 1), "i", (1, 1));
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    assert_eq!(
        ids_for_interview(&client, &base, &cookie, &longest).await,
        ["longest"]
    );
    assert_eq!(
        ids_for_interview(&client, &base, &cookie, "i").await,
        ["shortest"]
    );
    let over = format!("interview={longest}i");

    // 65 characters of two bytes each, so a bound counted in characters would
    // accept it.
    let over_in_bytes = format!("interview={}", "%C3%A9".repeat(65));
    for query in [
        "interview",
        "interview=",
        "interview=a&interview=b",
        over.as_str(),
        over_in_bytes.as_str(),
    ] {
        let url = format!("{base}/api/reports?{query}");
        let refused = get(&client, &url, &cookie).await;
        assert_eq!(refused.status(), 400, "{query}");
        assert_eq!(
            refused.json::<Value>().await.unwrap()["error"],
            "The interview must be one id of 1 to 128 bytes."
        );
        let signed_out = client.get(&url).send().await.unwrap();
        assert_eq!(signed_out.status(), 401, "{query}");
    }

    server.shutdown().await;
    remove_database(path).await;
}

/// A payload that is not JSON, which only a hand edit stores, is listed as
/// `null`. It must not take the lookup of a sound report down with it, as a
/// filter that parsed every payload would.
#[tokio::test]
async fn an_unreadable_report_does_not_hide_another() {
    let (config, cookie, path) = signed_in_web_config("report-unreadable-neighbor");
    insert_report(&path, ("sound", 1), "int-1", (1, 1));
    insert_report(&path, ("edited", 1), "int-2", (2, 2));
    run(
        &path,
        "UPDATE reports SET payload = 'not json' WHERE id = 'edited'",
        [],
    );
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();

    assert_eq!(
        ids_for_interview(&client, &base, &cookie, "int-1").await,
        ["sound"]
    );

    server.shutdown().await;
    remove_database(path).await;
}
