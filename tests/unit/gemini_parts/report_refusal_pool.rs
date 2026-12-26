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
    let (url, server) = serve(app).await;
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

/// The rest keeps its order, so a report still over the cap loses its tail and
/// not the fields that led it. The accents are there for their byte width.
#[test]
fn oversized_concept_notes_do_not_push_the_failed_field_out_of_the_repair_echo() {
    let notes = "é".repeat(12_000);
    let raw = format!(r#"{{"conceptChecks":[{{"said":"{notes}"}}],"summary":7,"a":1.0}}"#);
    let rest = r#"{"conceptChecks":"left out here for length","summary":7,"a":"#;
    assert_eq!(compact_report_repair_echo(&raw), format!("{rest}1.0}}"));
    let short = raw.replace(&notes, &"é".repeat(7_000));
    let spaced = short.replace(":7", ": 7");
    assert_eq!(compact_report_repair_echo(&spaced), short);
    let list = format!("[{raw}]");
    assert!(list.starts_with(&compact_report_repair_echo(&list)));
    let long = raw.replace("1.0", &format!("\"{notes}\""));
    let cut: String = format!("{rest}\"{notes}").chars().take(12_000).collect();
    assert_eq!(compact_report_repair_echo(&long), cut);
    let even = "one nóte exactly as long";
    let whole =
        format!(r#"{{"summary":"{even}","conceptChecks":"{even}","b":"{even}","a":"{notes}"}}"#);
    assert!(whole.starts_with(&compact_report_repair_echo(&whole)));
    let over = "nótes given as one string";
    let lead = r#"{"c":"conceptChecks","conceptChecks":[],"#;
    let alike = whole.replace(even, over).replacen('{', lead, 1);
    let kept = format!(
        r#"{lead}"summary":"{over}","conceptChecks":"left out here for length","b":"{over}""#
    );
    assert!(compact_report_repair_echo(&alike).starts_with(&kept));
}

/// Counted for the response that becomes the report, accepted or salvaged.
#[test]
fn an_uncorrected_definition_is_counted_for_the_report_that_leaves_it() {
    let mut report = valid_report();
    report["conceptChecks"] = json!([{ "verdict": "false" }]);
    let step = attempt_for(&report.to_string(), 0, report_problem());
    assert!(matches!(step, ReportStep::Complete(_, Some(1))));
    report["improvementPlan"][0]["selfReview"] = json!(["Check whether you appeared nervous."]);
    let (_, line) = run_for(&[&report.to_string()], report_problem()).unwrap();
    assert!(line.unwrap().contains(" uncorrected=1 attempt=0 "));
}
