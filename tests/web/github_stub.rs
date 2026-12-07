//! A GitHub OAuth and API stub for the sign-in tests: the token exchange
//! answers only the fixture credentials, and the API answers only the token
//! the exchange issued.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use super::{TestServer, spawn_test_server};

/// The OAuth fixtures every caller of the two GitHub stubs configures: the
/// client id and the secret each test writes into its `WebServerConfig`, and
/// the `?code=` its callback request carries. Credentials of a server that
/// exists only inside this test binary, so nothing here is a real secret.
pub(super) const MOCK_GITHUB_CLIENT_ID: &str = "client";
pub(super) const MOCK_GITHUB_CLIENT_SECRET: &str = "secret";
pub(super) const MOCK_GITHUB_CODE: &str = "ok";

type MockGitHubResponse = (
    axum::http::StatusCode,
    [(axum::http::HeaderName, &'static str); 1],
    String,
);

/// The token a stub has issued so far, `None` before its first successful
/// exchange. Cloned out from under the guard at every read so no lock is held
/// across an await.
type MockGitHubIssued = std::sync::Arc<std::sync::Mutex<Option<String>>>;

/// Distinguishes tokens minted within the same clock tick, which two stubs
/// spawned back to back in one test can be.
static MOCK_GITHUB_MINTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn mock_github_mint() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let sequence = MOCK_GITHUB_MINTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("mock-github-token-{nanos:x}-{sequence}")
}

/// GitHub's answer to a request carrying a token it never issued.
fn mock_github_unauthorized() -> MockGitHubResponse {
    (
        axum::http::StatusCode::UNAUTHORIZED,
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        json!({"message":"Bad credentials"}).to_string(),
    )
}

/// Whether this request may read the account: only if the stub has issued a
/// token and this is that token.
fn mock_github_authorized(headers: &axum::http::HeaderMap, issued: &MockGitHubIssued) -> bool {
    let Some(token) = issued.lock().unwrap().clone() else {
        return false;
    };
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        == Some(format!("Bearer {token}").as_str())
}

/// GitHub as the sign-in path sees it, with the two checks that make the
/// handshake load bearing: the token endpoint answers only the fixture
/// credentials, and the API endpoints answer only the token it issued.
///
/// Both checks are here because without them the stub answered every caller
/// the same profile, so a `github_access_token` that never contacted GitHub
/// and returned a constant, or the empty string, completed sign-in exactly as
/// the real one does and no test could tell the difference.
///
/// The token is issued by the exchange rather than fixed in advance, which is
/// two separate properties and both are needed. Until a POST carrying the
/// fixture credentials succeeds this stub holds no token at all, so an
/// implementation that skipped the exchange has nothing `/user` accepts,
/// whatever string it returns. And the issued value mixes a clock reading with
/// a process-wide counter, so it cannot be spelled ahead of time either --
/// which a value derived from the stub's address could be, the code under test
/// being handed that address.
///
async fn spawn_github_stub(emails: (axum::http::StatusCode, Value)) -> (String, TestServer) {
    spawn_github_stub_with_id(emails, 303).await
}

/// Separate OAuth accounts let peer tests prove membership boundaries through
/// the real callback rather than writing trusted identity flags into rows.
pub(super) async fn spawn_github_stub_with_id(
    emails: (axum::http::StatusCode, Value),
    github_id: i64,
) -> (String, TestServer) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let emails = std::sync::Arc::new(emails);
    let issued = MockGitHubIssued::default();
    let exchange_issued = std::sync::Arc::clone(&issued);
    let user_issued = std::sync::Arc::clone(&issued);
    let router = axum::Router::new()
        .route(
            "/login/oauth/access_token",
            axum::routing::post(move |body: String| {
                let exchange_issued = std::sync::Arc::clone(&exchange_issued);
                async move {
                    let posted = serde_json::from_str::<Value>(&body).unwrap_or(Value::Null);
                    let field = |name: &str| {
                        posted
                            .get(name)
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string()
                    };
                    if field("client_id") != MOCK_GITHUB_CLIENT_ID
                        || field("client_secret") != MOCK_GITHUB_CLIENT_SECRET
                        || field("code") != MOCK_GITHUB_CODE
                    {
                        return (
                            axum::http::StatusCode::BAD_REQUEST,
                            [(axum::http::header::CONTENT_TYPE, "application/json")],
                            json!({"error":"bad_verification_code"}).to_string(),
                        );
                    }
                    let token = mock_github_mint();
                    *exchange_issued.lock().unwrap() = Some(token.clone());
                    (
                        axum::http::StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        json!({ "access_token": token }).to_string(),
                    )
                }
            }),
        )
        .route(
            "/user",
            axum::routing::get(move |headers: axum::http::HeaderMap| {
                let user_issued = std::sync::Arc::clone(&user_issued);
                async move {
                    if !mock_github_authorized(&headers, &user_issued) {
                        return mock_github_unauthorized();
                    }
                    (
                        axum::http::StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        json!({"id":github_id,"login":if github_id == 303 { "octocat".to_string() } else { format!("octocat-{github_id}") },"avatar_url":"https://example.test/avatar.png"})
                            .to_string(),
                    )
                }
            }),
        )
        .route(
            "/user/emails",
            axum::routing::get(move |headers: axum::http::HeaderMap| {
                let emails = std::sync::Arc::clone(&emails);
                let issued = std::sync::Arc::clone(&issued);
                async move {
                    if !mock_github_authorized(&headers, &issued) {
                        return mock_github_unauthorized();
                    }
                    (
                        emails.0,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        emails.1.to_string(),
                    )
                }
            }),
        );
    let server = spawn_test_server(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    );
    (format!("http://{addr}"), server)
}

pub(super) async fn spawn_mock_github() -> (String, TestServer) {
    // What `read:user` alone cannot answer. The unverified and secondary
    // entries are here because selecting the wrong one is the failure this
    // endpoint exists to make possible.
    spawn_github_stub((
        axum::http::StatusCode::OK,
        json!([
            {"email":"unverified@example.test","primary":false,"verified":false},
            {"email":"secondary@example.test","primary":false,"verified":true},
            {"email":"octocat@example.test","primary":true,"verified":true}
        ]),
    ))
    .await
}

/// GitHub with a working `/user` and a rate-limited `/user/emails`. The 403
/// body is JSON and parses, which is what makes this failure look like an
/// answer rather than an error to anything that does not check the status.
pub(super) async fn spawn_rate_limited_github() -> (String, TestServer) {
    spawn_github_stub((
        axum::http::StatusCode::FORBIDDEN,
        json!({"message":"API rate limit exceeded"}),
    ))
    .await
}
