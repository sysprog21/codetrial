use super::*;

/// The stage an answer's body failure is logged under says what failed: the
/// size cap, a body that would not decode, or the read itself, a reset or a
/// timeout, which is not a decode failure however it was read.
#[tokio::test]
async fn a_body_failure_is_named_for_what_failed() {
    let over: Box<dyn std::error::Error + Send + Sync> =
        io::Error::new(io::ErrorKind::InvalidData, "too long").into();
    assert_eq!(body_stage(over.as_ref()), "body_limit");

    let undecodable = reqwest::Response::from(axum::http::Response::new("not json"))
        .json::<Value>()
        .await
        .unwrap_err();
    assert_eq!(body_stage(&undecodable), "decode");

    let reset: Box<dyn std::error::Error + Send + Sync> = "connection reset".into();
    assert_eq!(body_stage(reset.as_ref()), "body_read");

    let whole = answer_carrying("cut");
    let (url, server) = answering_in_turn(vec![whole[..whole.len() - 1].to_string()]).await;
    let cut = post_generate_content("k", &url, &json!({}), Duration::from_secs(20), "cut")
        .await
        .unwrap_err();
    server.abort();
    assert_eq!(body_stage(cut.as_ref()), "body_read");

    // The report journal has no stage of its own for a lost read.
    let failure = super::super::report_calls::report_attempt_failure(&Err(cut)).unwrap();
    assert_eq!(failure.stage, "send_or_timeout");
}

/// A refusal is logged with the reason its body gave, which is the provider's
/// text: one that echoes the key back must not put it in the log, a key that
/// falls across the cut included.
#[tokio::test]
async fn a_refusal_that_echoes_the_key_is_logged_without_it() {
    let key = "echoed-report-key";
    for before in [String::new(), "x".repeat(190)] {
        let message = format!("{before}{key} is overloaded");
        let app = axum::Router::new().fallback(move || {
            let body = json!({"error": {"code": 503, "message": message}});
            async move {
                (
                    axum::http::StatusCode::SERVICE_UNAVAILABLE,
                    axum::Json(body),
                )
            }
        });
        let (url, server) = crate::gemini::tests::serve(app).await;
        let failure = post_generate_content(key, &url, &json!({}), Duration::from_secs(20), "echo")
            .await
            .unwrap_err()
            .to_string();
        server.abort();
        assert!(failure.contains("status=503"), "{failure}");
        assert!(!failure.contains("echoed-rep"), "{failure}");
    }
}

/// The cap is on the body's bytes: one at the cap is read, one past it is not.
#[tokio::test]
async fn the_answer_cap_admits_exactly_its_size() {
    let cap = MAX_RESPONSE_BODY_BYTES;
    // `{"p":"` and `"}` take eight bytes around the padding.
    let answer = |padding: usize| {
        let padding = "x".repeat(padding);
        let app = axum::Router::new().route(
            "/",
            axum::routing::post(move || {
                let padding = padding.clone();
                async move { axum::Json(json!({ "p": padding })) }
            }),
        );
        async move {
            let (url, server) = crate::gemini::tests::serve(app).await;
            let read =
                post_generate_content("k", &url, &json!({}), Duration::from_secs(20), "cap").await;
            server.abort();
            read
        }
    };

    // A stated size, which the constant cannot move with it.
    assert!(answer(3 << 20).await.is_ok(), "a body well under the cap");
    assert!(answer(cap - 8).await.is_ok(), "a body of exactly the cap");
    assert!(answer(cap - 7).await.is_err(), "a body one byte past it");
}

fn answer_carrying(text: &str) -> String {
    let body = json!({"candidates":[{"content":{"parts":[{"text":text}]}}]}).to_string();
    format!(
        "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// A server that reads each request whole, so what is lost is the answer and
/// not a send the client can tell never arrived, then writes the next of
/// `answers` and closes.
async fn answering_in_turn(answers: Vec<String>) -> (String, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        for answer in answers {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = String::new();
            while request
                .to_ascii_lowercase()
                .split_once("\r\n\r\n")
                .is_none_or(|(head, body)| {
                    let length = head.split("content-length: ").nth(1).unwrap();
                    body.len() < length.lines().next().unwrap().parse::<usize>().unwrap()
                })
            {
                let mut chunk = [0; 65_536];
                let read = socket.read(&mut chunk).await.unwrap();
                assert_ne!(read, 0, "the client gave up mid-request");
                request.extend(chunk[..read].iter().map(|&byte| char::from(byte)));
            }
            socket.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    (url, server)
}

/// A connection lost after the request was sent, before any answer or partway
/// through one, clears on the next call as a 503 does, so the report is asked
/// for again rather than lost with calls left in the pool.
#[tokio::test]
async fn a_report_connection_dropped_mid_call_is_asked_for_again() {
    let answer = answer_carrying(&crate::gemini::tests::valid_report().to_string());
    for (dropped_after, sent) in [("the request", 0), ("part of the answer", 200)] {
        let (url, server) =
            answering_in_turn(vec![answer[..sent].to_string(), answer.clone()]).await;
        let refused = std::sync::atomic::AtomicBool::new(false);
        let got = crate::gemini::tests::generate_report_at(
            &GeminiKeys::single("dropped-connection-key"),
            &url,
            Duration::ZERO,
            "score this",
            crate::agent::get_problem(None),
            ReportRun {
                scope: "dropped-connection",
                seed: GENERATION_SEED,
                refused: &refused,
            },
        )
        .await;
        server.abort();
        assert!(got.is_ok(), "dropped after {dropped_after}: {got:?}");
    }
}
