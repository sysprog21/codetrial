use super::*;
use crate::gemini::tests::{EDITOR, rounds};
use crate::gemini::{
    GENERATION_SEED, GeminiKeys, MAX_REPORT_HTTP_ATTEMPTS, REPORT_RETRY_BACKOFF, ReportRun,
    generate_report_with_keys, report_retry_backoff,
};
use serde_json::Value;

/// Whichever base this process has, the report attempt and the whole report
/// get that base's deadlines, and neither attempt deadline is zero: a zero
/// cancels every call before it is sent. The gate runs with the base unset, so
/// on its own this only ever checks the hosted branch;
/// `a_set_base_and_an_empty_one_pick_their_own_deadlines` runs it again in
/// processes that have one. `EXPECT_LOCAL`, when a parent sets it, says which
/// branch the parent's value must reach; the padded base it sets must also be
/// trimmed and given Google's path.
#[test]
fn the_base_this_process_has_picks_its_deadlines() {
    let local = report_endpoint_is_local();
    if let Some(expected) = std::env::var_os(EXPECT_LOCAL) {
        assert_eq!(
            local,
            expected == "1",
            "{BASE_VAR} reached the wrong branch"
        );
        if expected == "1" {
            assert_eq!(
                gemini_generate_content_url("models/qwen"),
                "http://127.0.0.1:8090/v1beta/models/qwen:generateContent"
            );
        }
    }
    let (attempt, report) = if local {
        (
            LOCAL_REPORT_ATTEMPT_TIMEOUT,
            crate::livekit::report::LOCAL_REPORT_TIMEOUT,
        )
    } else {
        (REPORT_ATTEMPT_TIMEOUT, crate::livekit::REPORT_TIMEOUT)
    };
    assert_eq!(report_attempt_timeout(), attempt);
    assert_eq!(crate::livekit::report::report_timeout(), report);
    assert!(REPORT_ATTEMPT_TIMEOUT < LOCAL_REPORT_ATTEMPT_TIMEOUT);
}

/// Whichever base this process has, the spoken acknowledgement still goes to
/// Google, and only a local base is told the deadline in `X-Server-Timeout`:
/// the shim stops its model at it, and a hosted request is left as it was.
/// `a_set_base_and_an_empty_one_pick_their_own_deadlines` runs it again in
/// processes that have a base.
#[tokio::test]
async fn the_base_this_process_has_routes_its_calls_and_deadline_header() {
    assert!(tool_ack_url().starts_with(DEFAULT_REST_BASE));
    let (sent, mut seen) = tokio::sync::mpsc::unbounded_channel();
    let app = axum::Router::new().fallback(move |headers: axum::http::HeaderMap| {
        let header = headers
            .get("x-server-timeout")
            .map(|value| value.to_str().unwrap().to_string());
        let _ = sent.send(header);
        async { axum::Json(serde_json::json!({})) }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "http://{}/v1beta/models/m:generateContent",
        listener.local_addr().unwrap()
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let request = serde_json::json!({});
    let timeout = Duration::from_secs(7);
    crate::gemini::http_calls::post_generate_content("key", &url, &request, timeout, "test")
        .await
        .expect("the listener answers");
    server.abort();
    let expected = report_endpoint_is_local().then(|| "7".to_string());
    assert_eq!(seen.recv().await.expect("one request"), expected);
}

const BASE_VAR: &str = "CODETRIAL_GEMINI_REST_BASE";
const EXPECT_LOCAL: &str = "CODETRIAL_TEST_EXPECT_LOCAL_BASE";

/// The base is read once per process, so each value gets a process of its
/// own: this test binary started again on the two tests above. A set base must
/// take the local deadlines and the header, and an empty or blank one must
/// keep the hosted ones, as an unset one does.
#[test]
fn a_set_base_and_an_empty_one_pick_their_own_deadlines() {
    if std::env::var_os(EXPECT_LOCAL).is_some() {
        return;
    }
    for (value, local) in [(" http://127.0.0.1:8090/ ", "1"), ("", "0"), ("  ", "0")] {
        // libtest takes any number of filters, so one child runs both; a
        // renamed test would match nothing and still exit 0, so the count is
        // checked as well as the status.
        let child = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args([
                "--exact",
                "gemini::rest_base::tests::the_base_this_process_has_picks_its_deadlines",
                "gemini::rest_base::tests::the_base_this_process_has_routes_its_calls_and_deadline_header",
            ])
            .env(BASE_VAR, value)
            .env(EXPECT_LOCAL, local)
            .output()
            .expect("rerun the test binary");
        let report = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && report.contains("test result: ok. 2 passed"),
            "{BASE_VAR}={value:?} picked the wrong deadlines:\n{report}"
        );
    }
}

/// The local deadline pays for every local call and every backoff it hands
/// out, as the hosted one does in
/// `report_network_budget_covers_every_repair_and_retry_per_generation`.
#[test]
fn the_local_report_deadline_pays_for_every_local_call() {
    let worst_case = LOCAL_REPORT_ATTEMPT_TIMEOUT * MAX_REPORT_HTTP_ATTEMPTS as u32
        + (1..MAX_REPORT_HTTP_ATTEMPTS)
            .map(|failure| report_retry_backoff(REPORT_RETRY_BACKOFF, failure as u32))
            .sum::<Duration>();
    let deadline = crate::livekit::report::LOCAL_REPORT_TIMEOUT;
    assert!(
        worst_case < deadline,
        "{worst_case:?} of calls against a {deadline:?} deadline"
    );
}

/// One real report through `CODETRIAL_GEMINI_REST_BASE`, against a local
/// model behind `scripts/gemini-shim.py`. Not part of the gate.
///
/// `REPORT_PROMPT_FILE` swaps in another prompt and `REPORT_PROBLEM` names the
/// problem it was written for, which is what the report is validated against:
/// the published title it must not name, among other things. Both default to
/// the Two Sum golden prompt. `find_problem` rather than `get_problem`, which
/// opens the default for a name it does not know, so a typo cannot validate
/// against Two Sum and pass a report that names the real problem.
#[tokio::test]
#[ignore = "needs a generateContent server at CODETRIAL_GEMINI_REST_BASE"]
async fn a_local_model_writes_a_report() {
    // Without a base this would send the golden prompt to Google with the
    // placeholder key and fail on a 400 that says nothing about the local path.
    assert!(
        report_endpoint_is_local(),
        "set CODETRIAL_GEMINI_REST_BASE to the shim first"
    );
    let prompt = match std::env::var("REPORT_PROMPT_FILE") {
        Ok(path) => std::fs::read_to_string(path).unwrap(),
        Err(_) => {
            let golden: Value = serde_json::from_str(
                &std::fs::read_to_string("tests/golden/prompts.json").unwrap(),
            )
            .unwrap();
            golden["report"].as_str().unwrap().to_string()
        }
    };
    let id = std::env::var("REPORT_PROBLEM").unwrap_or_else(|_| "two-sum".to_string());
    let problem = crate::agent::find_problem(&id)
        .unwrap_or_else(|| panic!("REPORT_PROBLEM names no problem: {id}"));
    let started = std::time::Instant::now();
    let refused = std::sync::atomic::AtomicBool::default();
    let report = generate_report_with_keys(
        &GeminiKeys::single("local"),
        "local",
        &prompt,
        EDITOR,
        problem,
        rounds(false),
        ReportRun {
            scope: "local-report",
            seed: GENERATION_SEED,
            refused: &refused,
        },
    )
    .await
    .expect("report");
    println!("elapsed {:.1}s", started.elapsed().as_secs_f64());
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}
