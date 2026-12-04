// A refused report whose repair the transient retries left no call for.

/// Transient retries share the five-call pool with the repairs, so a 503 run
/// can spend the call a refused answer was waiting to be repaired with. That
/// answer is still a refusal its repairs never fixed, and it fails as one, so
/// recovery offers the regeneration a refusal is owed rather than reading a
/// bare budget error as a failure no regeneration can fix.
#[tokio::test]
async fn a_refusal_left_unrepaired_by_a_spent_pool_fails_as_a_refusal() {
    let statuses = [200, 503, 503, 503, 200];
    assert_eq!(statuses.len(), MAX_REPORT_HTTP_ATTEMPTS);
    let seen = Arc::new(Mutex::new(0_usize));
    let counter = Arc::clone(&seen);
    let app = axum::Router::new().route(
        "/",
        axum::routing::post(move || {
            let counter = Arc::clone(&counter);
            async move {
                let mut calls = counter.lock().unwrap();
                let status = statuses[*calls];
                *calls += 1;
                (
                    axum::http::StatusCode::from_u16(status).unwrap(),
                    axum::Json(if status == 200 {
                        json!({"candidates":[{"content":{"parts":[{"text":"{}"}]}}]})
                    } else {
                        json!({"error":{"message":"service unavailable"}})
                    }),
                )
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let keys = GeminiKeys::single("refusal-pool-key");
    let refused = std::sync::atomic::AtomicBool::new(false);
    let run = ReportRun {
        scope: "refusal-pool",
        seed: GENERATION_SEED,
        refused: &refused,
    };
    let error = generate_report_at(
        &keys,
        &url,
        Duration::ZERO,
        "score this",
        report_problem(),
        run,
    )
    .await
    .expect_err("no answer was a report");
    server.abort();

    assert_eq!(*seen.lock().unwrap(), MAX_REPORT_HTTP_ATTEMPTS);
    assert!(refused.load(std::sync::atomic::Ordering::Relaxed));
    assert!(is_report_schema_failure(error.as_ref()), "{error}");
    assert!(
        error
            .to_string()
            .starts_with("Gemini report failed schema validation after 1 repair: $"),
        "{error}"
    );
}
