use super::{AskCli, DocumentModels, PER_CLIENT, RoomDispatcher, cli_reply, read_with_fallback};
use crate::document_reading::{ReadKind, Reading};
use crate::second_opinion::Failure;
use axum::http::StatusCode;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::net::TcpListener;

/// A server whose guests may start an interview or not.
async fn document_server(production: bool, guests: bool) -> (String, tokio::task::JoinHandle<()>) {
    document_server_with(production, guests, |_| {}).await
}

async fn document_server_with(
    production: bool,
    guests: bool,
    configure: impl FnOnce(&mut crate::web::WebServerConfig),
) -> (String, tokio::task::JoinHandle<()>) {
    let mut config = crate::launch::web_server_config(
        &BTreeMap::new(),
        Default::default(),
        production,
        &Default::default(),
    )
    .unwrap();
    config.probe_provider_quota = false;
    config.guest_mode_enabled = guests;
    config.document_models = DocumentModels::new(
        &BTreeMap::from([("GOOGLE_API_KEY".to_string(), "fixture-key".to_string())]),
        PathBuf::from("unused"),
        false,
    );
    configure(&mut config);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        // Guests review documents only where they may start an interview, which
        // takes a dispatcher that admits them.
        let dispatcher = Turns {
            asked: AtomicUsize::new(0),
            idle_for: usize::MAX,
        };
        axum::serve(
            listener,
            crate::web::web_service_with_dispatcher(config, Some(Arc::new(dispatcher))),
        )
        .await
        .unwrap();
    });
    (base, server)
}

#[tokio::test]
async fn without_guests_document_review_requires_a_session_before_spending_the_rate() {
    // Whether or not the server runs in production: whom an interview admits.
    for production in [true, false] {
        let (base, server) = document_server(production, false).await;
        let client = crate::http_client();

        // A caller with no session shares a NAT with signed-in learners; it
        // must not use up their allowance.
        for _ in 0..=PER_CLIENT {
            let response = client
                .post(format!("{base}/api/documents/jd_snippets"))
                .header("x-codetrial-document-recipients", "google")
                .json(&serde_json::json!([]))
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        server.abort();
    }
}

#[tokio::test]
async fn document_routes_check_disclosed_recipients_body_and_rate() {
    let (base, server) = document_server(false, true).await;
    let url = format!("{base}/api/documents/jd_snippets");
    let client = crate::http_client();
    let post = || client.post(&url).header("content-type", "application/json");
    assert_eq!(
        client
            .post(&url)
            .header("content-type", "text/plain")
            .header("x-codetrial-document-recipients", "google")
            .body("[]")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(
        post().body("[]").send().await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let consented = || post().header("x-codetrial-document-recipients", "google");

    // The 32 KiB docs/provider-cost-and-degradation.md states, which the
    // browser checks before it sends.
    let limit = 32 * 1024;
    assert_eq!(
        consented()
            .body(" ".repeat(limit + 1))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE,
    );
    // At the limit the body is read, and refused only for what it holds.
    assert_eq!(
        consented()
            .body(format!("{}[]", " ".repeat(limit - 2)))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST,
    );
    for _ in 3..PER_CLIENT {
        assert_eq!(
            consented().body("[]").send().await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        consented().body("[]").send().await.unwrap().status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    server.abort();
}

#[tokio::test]
async fn valid_cli_results_skip_gemini_and_refused_results_fall_back() {
    let reading = Reading::read(
        ReadKind::JdSnippets,
        br#"[{"id":1,"kind":"requirements","text":"Rust"}]"#,
    )
    .unwrap();
    let result = serde_json::json!({"ids":[1]});
    let given = result.clone();
    assert_eq!(
        read_with_fallback(&reading, Some(Ok(given)), async {
            panic!("a valid CLI reply must skip Gemini");
        })
        .await,
        Ok(result.clone()),
    );
    for cli in [
        None,
        Some(Err("timeout")),
        Some(Ok(serde_json::json!({"ids":[99]}))),
    ] {
        assert_eq!(
            read_with_fallback(&reading, cli, async { Ok(result.clone()) }).await,
            Ok(result.clone())
        );
    }
}

fn models(runner: Option<&str>) -> DocumentModels {
    let mut values = BTreeMap::from([("GOOGLE_API_KEY".to_string(), "fixture-key".to_string())]);
    if let Some(runner) = runner {
        values.insert("CODETRIAL_SECOND_OPINION".to_string(), runner.to_string());
    }
    DocumentModels::new(&values, PathBuf::from("unused"), true).unwrap()
}

#[test]
fn recipients_name_the_cli_runner_before_gemini() {
    for (runner, recipients) in [
        (None, "google"),
        (Some("off"), "google"),
        (Some("claude"), "anthropic,google"),
        (Some("codex"), "openai,google"),
        (Some("auto"), "anthropic,openai,google"),
    ] {
        // Outside Linux no CLI runner may read documents, so Gemini alone does.
        let recipients = if cfg!(target_os = "linux") {
            recipients
        } else {
            "google"
        };
        assert_eq!(models(runner).recipients(), recipients, "{runner:?}");
    }
}

/// Idle for its first `idle_for` questions, then running an interview.
struct Turns {
    asked: AtomicUsize,
    idle_for: usize,
}

impl RoomDispatcher for Turns {
    fn is_idle(&self) -> bool {
        self.asked.fetch_add(1, Ordering::SeqCst) < self.idle_for
    }

    fn supports_guest_admission(&self) -> bool {
        true
    }

    fn ensure_agent(
        &self,
        _: &str,
        _: &crate::config::Provider,
        _: super::super::AgentJob,
    ) -> Result<(), super::super::DispatchRefusal> {
        Ok(())
    }

    fn ensure_guest_agent(
        &self,
        _: &str,
        _: &crate::config::Provider,
        _: &str,
    ) -> Result<(), super::super::DispatchRefusal> {
        Ok(())
    }
}

// Closures, so each fits the runner's signature without a needless Result.
const ECHO: AskCli = |_, _, prompt, _| Ok(json!({ "prompt": prompt }));
const TIME_OUT: AskCli = |_, _, _, _| Err(Failure::Timeout);
const UNASKED: AskCli = |_, _, _, _| panic!("no CLI may be asked here");

#[tokio::test]
async fn the_cli_is_asked_only_while_no_interview_runs() {
    let reading = Reading::read(
        ReadKind::JdSnippets,
        br#"[{"id":1,"kind":"requirements","text":"RUST_ITEM_MARKER"}]"#,
    )
    .unwrap();
    let slot = Arc::new(
        Arc::new(tokio::sync::Semaphore::new(1))
            .try_acquire_owned()
            .unwrap(),
    );
    let turns = |idle_for| -> Arc<dyn RoomDispatcher> {
        Arc::new(Turns {
            asked: AtomicUsize::new(0),
            idle_for,
        })
    };
    let claude = models(Some("claude"));

    assert_eq!(
        cli_reply(&models(None), Some(&turns(9)), &reading, &slot, UNASKED).await,
        None
    );
    assert_eq!(
        cli_reply(&claude, None, &reading, &slot, UNASKED).await,
        None
    );
    assert_eq!(
        cli_reply(&claude, Some(&turns(0)), &reading, &slot, UNASKED).await,
        None
    );
    if claude.recipients() == "google" {
        assert_ne!(
            std::env::consts::OS,
            "linux",
            "Linux keeps a CLI runner for document review"
        );
        // Where no CLI runner may read documents, none is asked.
        assert_eq!(
            cli_reply(&claude, Some(&turns(9)), &reading, &slot, UNASKED).await,
            None
        );
        return;
    }
    // An interview that starts while the request waits for the worker.
    assert_eq!(
        cli_reply(&claude, Some(&turns(1)), &reading, &slot, UNASKED).await,
        Some(Err("interview active")),
    );
    assert_eq!(
        cli_reply(&claude, Some(&turns(9)), &reading, &slot, TIME_OUT).await,
        Some(Err("timeout")),
    );
    let Some(Ok(reply)) = cli_reply(&claude, Some(&turns(9)), &reading, &slot, ECHO).await else {
        panic!("an idle server asks the CLI");
    };
    let prompt = reply["prompt"].as_str().unwrap();
    assert!(prompt.starts_with(crate::document_reading::UNTRUSTED_ITEMS));
    assert!(prompt.contains(reading.instructions()));
    assert!(prompt.ends_with(&reading.prompt()));
}

/// A signed-in caller passes where an interview would admit them: anywhere
/// unless the server records, and then only with a verified address. A
/// configured account database that will not open refuses everyone.
#[tokio::test]
async fn signed_in_document_review_follows_interview_admission() {
    let dir = std::env::temp_dir().join(format!(
        "codetrial-document-admission-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("accounts.sqlite");
    crate::accounts::initialize_account_database(&db).unwrap();
    let connection = rusqlite::Connection::open(&db).unwrap();
    connection
        .execute(
            "INSERT INTO users (id, github_id, login, created_at, updated_at) VALUES (1, 101, 'one', 1, 1)",
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?1, 1, 9999999999, 1)",
            [crate::accounts::session_key("session-one")],
        )
        .unwrap();
    let cookie = crate::web::auth::session_cookie("session-one", "session-secret", false);
    let cookie = cookie.split(';').next().unwrap().to_string();
    let status = |db: PathBuf, recording: bool, cookie: Option<String>| async move {
        let (base, server) = document_server_with(false, true, |config| {
            config.session_secret = Some("session-secret".to_string());
            config.db_path = Some(db);
            config.recording = recording.then(|| crate::config::RecordingConfig {
                livekit: None,
                gcs_bucket: "codetrial-staging".to_string(),
                gcs_prefix: "codetrial".to_string(),
                drive_id: "0AKfixtureDriveId".to_string(),
                service_account_json: "{}".to_string(),
                max_minutes: 45,
                bitrate: 2000,
                kill_switch: false,
                template_base_url: "https://recording.codetrial.example".to_string(),
            });
        })
        .await;
        let mut request = crate::http_client()
            .post(format!("{base}/api/documents/doctor"))
            .header("content-type", "application/json")
            .header("x-codetrial-document-recipients", "google")
            .body("[]");
        if let Some(cookie) = cookie {
            request = request.header("cookie", cookie);
        }
        let status = request.send().await.unwrap().status();
        server.abort();
        status
    };
    // Admitted, then refused for the empty list it sent.
    assert_eq!(
        status(db.clone(), false, Some(cookie.clone())).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        status(db.clone(), true, Some(cookie.clone())).await,
        StatusCode::FORBIDDEN
    );
    connection
        .execute(
            "UPDATE users SET email = 'me@example.com', email_verified = 1",
            [],
        )
        .unwrap();
    assert_eq!(
        status(db.clone(), true, Some(cookie)).await,
        StatusCode::BAD_REQUEST
    );
    // A directory is a path SQLite cannot open as a database file.
    assert_eq!(
        status(dir.clone(), false, None).await,
        StatusCode::SERVICE_UNAVAILABLE
    );
    std::fs::remove_dir_all(dir).unwrap();
}
