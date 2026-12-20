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

/// Whichever base this process has, the spoken acknowledgement, the lobby's
/// document reads and peer transcription still go to Google with the key, and
/// only a local base is told the deadline in `X-Server-Timeout` and kept from
/// the key: the shim stops its model at the one and never reads the other, and
/// a hosted request is left as it was.
/// `a_set_base_and_an_empty_one_pick_their_own_deadlines` runs it again in
/// processes that have a base.
#[tokio::test]
async fn the_base_this_process_has_routes_its_calls_and_deadline_header() {
    assert!(tool_ack_url().starts_with(DEFAULT_REST_BASE));
    assert!(sends_gemini_key(&tool_ack_url()));
    // A call kept on Google under a set base gets the key and no deadline.
    let kept = routed_post(
        crate::http_client(),
        &tool_ack_url(),
        "key",
        Some(Duration::from_secs(7)),
    );
    let kept = kept.build().expect("a request builds");
    assert!(kept.headers().contains_key("x-goog-api-key"));
    assert!(!kept.headers().contains_key("x-server-timeout"));
    // Document reads and peer transcription name Google, so they stay there.
    assert!(google_content_url("m").starts_with(&format!("{DEFAULT_REST_BASE}/")));
    assert!(sends_gemini_key(&google_content_url("m")));
    let (sent, mut seen) = tokio::sync::mpsc::unbounded_channel();
    let app = axum::Router::new().fallback(move |headers: axum::http::HeaderMap| {
        let header = |name| headers.get(name).map(|v| v.to_str().unwrap().to_string());
        let _ = sent.send((header("x-server-timeout"), header("x-goog-api-key")));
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
    let local = report_endpoint_is_local();
    let expected = (local.then(|| "7".into()), (!local).then(|| "key".into()));
    assert_eq!(seen.recv().await.expect("one request"), expected);

    // The behavior check builds its own requests, under the same rule.
    let built = generate_content_post(crate::http_client(), "m", "key").build();
    let built = built.expect("a request builds");
    assert_eq!(built.headers().contains_key("x-goog-api-key"), !local);
    assert_eq!(built.url().as_str(), gemini_generate_content_url("m"));

    // A 401 from a server that was not sent the key says nothing about it, so a
    // local base's refusal cannot take Gemini keys out of rotation.
    let refuse = axum::Router::new().fallback(|| async {
        (
            axum::http::StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({})),
        )
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/m", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, refuse).await.unwrap() });
    let call = crate::gemini::http_calls::post_generate_content;
    let error = call("key", &url, &request, timeout, "test")
        .await
        .unwrap_err();
    server.abort();
    let verdict = crate::gemini::credentials::credential_failure(error.as_ref());
    let invalid = crate::gemini::credentials::CredentialFailure::Invalid;
    assert_eq!(verdict, (!local).then_some(invalid));
}

/// A rotation whose every key is cooling on report quota, from document reads
/// or peer transcription that stay on Google, still lets a report, a side call
/// and a report retry reach a local base, which is sent no key; a hosted one
/// is refused before any call. Two keys, since a sole key is never taken out of
/// rotation.
#[tokio::test]
async fn the_base_this_process_has_takes_no_key_from_a_cooled_rotation() {
    let answer = serde_json::json!({"candidates": [{"content": {"parts": [{"text": "ok"}]}}]});
    let app = axum::Router::new().fallback(move || async move { axum::Json(answer) });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/m", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let keys = GeminiKeys::report_quota_exhausted(&["cooling-first", "cooling-second"]);
    let request = serde_json::json!({});
    let mut budget = crate::gemini::report_calls::ReportCallBudget::new();
    let report = crate::gemini::report_calls::generate_report_transport(
        &keys,
        &url,
        &request,
        &mut budget,
        Duration::ZERO,
        "room",
        &mut None,
    )
    .await;
    let side = crate::gemini::side_calls::side_call_once(&keys, &url, &request, "t", "room", true);
    let side = side.await;
    server.abort();
    let local = report_endpoint_is_local();
    assert_eq!(report.ok().as_deref(), local.then_some("ok"));
    assert_eq!(side.ok().as_deref(), local.then_some("ok"));
    // So does the key a transport retry takes after its backoff.
    let after = crate::gemini::report_key_after_backoff(
        &keys,
        &url,
        Duration::ZERO,
        String::new(),
        "room",
        1,
    );
    assert_eq!(after.await.ok().as_deref(), local.then_some(""));
    // The regeneration's retry offer asks the same question.
    let readiness = crate::livekit::report::report_readiness(&keys);
    let ready = readiness == crate::livekit::report::Readiness::Ready;
    assert_eq!(ready, local, "{readiness:?}");
}

const BASE_VAR: &str = "CODETRIAL_GEMINI_REST_BASE";
const EXPECT_LOCAL: &str = "CODETRIAL_TEST_EXPECT_LOCAL_BASE";

/// The base is read once per process, so each value gets a process of its
/// own: each of the three tests above is run again alone under every value,
/// through the same helper every other isolated test uses. A set base must take
/// the local deadlines and the header, and an empty or blank one must keep the
/// hosted ones, as an unset one does.
#[test]
fn a_set_base_and_an_empty_one_pick_their_own_deadlines() {
    if std::env::var_os(EXPECT_LOCAL).is_some() {
        return;
    }
    for (value, local) in [(" http://127.0.0.1:8090/ ", "1"), ("", "0"), ("  ", "0")] {
        for test in [
            "the_base_this_process_has_picks_its_deadlines",
            "the_base_this_process_has_routes_its_calls_and_deadline_header",
            "the_base_this_process_has_takes_no_key_from_a_cooled_rotation",
        ] {
            crate::test_isolation::isolated_checked_with_env(
                &format!("gemini::rest_base::tests::{test}"),
                "CODETRIAL_REST_BASE_TEST",
                true,
                &[(BASE_VAR, value), (EXPECT_LOCAL, local)],
                |_| {},
            );
        }
    }
}

/// Peer transcription and suggestions stay on Google under a self-hosted base:
/// driven through `generate_peer_content` itself, the call arrives on Google's
/// path with the key, at a loopback server standing in for Google. Sent to the
/// base instead, it would reach the dead port the base names and fail.
#[tokio::test]
async fn peer_content_reaches_google_with_the_key_under_a_local_base() {
    if crate::test_isolation::isolated_checked_with_env(
        "gemini::rest_base::tests::peer_content_reaches_google_with_the_key_under_a_local_base",
        "CODETRIAL_REST_BASE_TEST",
        true,
        &[(BASE_VAR, "http://127.0.0.1:9")],
        |_| {},
    ) {
        return;
    }
    assert!(report_endpoint_is_local());
    let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
    let recorded = std::sync::Arc::clone(&seen);
    let app = axum::Router::new().fallback(
        move |uri: axum::http::Uri, headers: axum::http::HeaderMap| {
            let recorded = std::sync::Arc::clone(&recorded);
            async move {
                let key = headers
                    .get("x-goog-api-key")
                    .map(|key| key.to_str().unwrap().to_string());
                *recorded.lock().unwrap() = Some((uri.path().to_string(), key));
                axum::Json(
                    serde_json::json!({"candidates":[{"content":{"parts":[{"text":"{}"}]}}]}),
                )
            }
        },
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let stand_in = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    *GOOGLE_STAND_IN.lock().unwrap() = Some(stand_in);
    let config = crate::gemini::load_peer_observer(&std::collections::BTreeMap::from([(
        "GOOGLE_API_KEY".into(),
        "peer-google-key".into(),
    )]))
    .unwrap()
    .unwrap();
    assert!(config.endpoint.is_none());
    crate::gemini::peer::generate_peer_content(&config, "Transcribe", vec![], "peer-base")
        .await
        .expect("the stand-in for Google answers");
    let (path, key) = seen
        .lock()
        .unwrap()
        .take()
        .expect("the call reached Google");
    assert_eq!(
        format!("{DEFAULT_REST_BASE}{path}"),
        google_content_url(&config.model)
    );
    assert_eq!(key.as_deref(), Some("peer-google-key"));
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
