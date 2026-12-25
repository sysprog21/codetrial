use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::{
    AppState, RoomDispatcher, client_ip, json_response, rate_limited_response, read_body_or_refuse,
};
use crate::document_reading::{DOCUMENT_BODY_BYTES, ReadKind, Reading, UNTRUSTED_ITEMS};
use crate::gemini::GeminiKeys;
use crate::second_opinion::{self, Failure};

pub(super) const PER_CLIENT: u32 = 8;

#[derive(Clone, PartialEq, Eq)]
pub struct DocumentModels {
    keys: Vec<String>,
    model: String,
    settings: BTreeMap<String, String>,
    config_path: PathBuf,
}

impl DocumentModels {
    pub(crate) fn new(
        values: &BTreeMap<String, String>,
        config_path: PathBuf,
        allow_cli: bool,
    ) -> Option<Self> {
        let keys = crate::config::google_api_keys(values).ok()?;
        if keys.is_empty() {
            return None;
        }
        let settings = second_opinion::SETTINGS
            .iter()
            .filter(|_| allow_cli && cfg!(target_os = "linux"))
            .filter_map(|name| {
                values
                    .get(*name)
                    .map(|value| ((*name).to_string(), value.clone()))
            })
            .collect();
        Some(Self {
            keys,
            model: crate::config::report_model_or_default(values),
            settings,
            config_path,
        })
    }

    pub(super) fn keys(&self) -> GeminiKeys {
        GeminiKeys::new(self.keys.clone())
    }

    pub(super) fn recipients(&self) -> &'static str {
        match self
            .settings
            .get("CODETRIAL_SECOND_OPINION")
            .map(|value| value.trim())
        {
            Some("claude") => "anthropic,google",
            Some("codex") => "openai,google",
            Some("auto") => "anthropic,openai,google",
            _ => "google",
        }
    }
}

/// The callers an interview admits, before any of them spends the rate: a
/// signed-in account (verified where the server records), or a guest where
/// guests may start an interview.
#[expect(
    clippy::result_large_err,
    reason = "the error is the response sent to the client"
)]
async fn admit(state: &AppState, headers: &axum::http::HeaderMap) -> Result<(), Response> {
    let user = super::owner::current_user(state, headers)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;
    let recording = state.config.recording.is_some();
    match user {
        Some(user) if recording && user.verified_email.is_none() => {
            Err(StatusCode::FORBIDDEN.into_response())
        }
        Some(_) => Ok(()),
        None if state.accounts_required() && state.accounts.is_none() => {
            Err(state.accounts_error())
        }
        None if state.guest_mode_available() => Ok(()),
        None => Err(super::unauthorized_response()),
    }
}

pub(super) async fn read_document(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(kind): Path<ReadKind>,
    request: Request<Body>,
) -> Response {
    let (Some(models), Some(keys)) = (&state.config.document_models, &state.document_keys) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let headers = request.headers();
    if !super::auth::declares_json(headers) {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    if let Err(response) = admit(&state, headers).await {
        return response;
    }
    let client = client_ip(headers, peer, state.config.trusted_proxy_hops);
    if !state.document_limit.allow(client, Instant::now()) {
        return rate_limited_response("Too many document requests. Wait a minute and try again.");
    }
    if headers
        .get("x-codetrial-document-recipients")
        .and_then(|value| value.to_str().ok())
        != Some(models.recipients())
    {
        return json_response(
            StatusCode::CONFLICT,
            json!({ "code": "recipients_changed" }),
        );
    }
    let body = match read_body_or_refuse(request.into_body(), DOCUMENT_BODY_BYTES).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let Some(reading) = Reading::read(kind, &body) else {
        return json_response(StatusCode::BAD_REQUEST, json!({ "code": "invalid_items" }));
    };
    let Ok(slot) = Arc::clone(&state.document_slots).try_acquire_owned() else {
        return rate_limited_response("Document reading is busy. Try again shortly.");
    };
    // A dropped HTTP request cannot cancel a blocking CLI process.
    let slot = Arc::new(slot);
    let cli = cli_reply(
        models,
        state.dispatcher.as_ref(),
        &reading,
        &slot,
        ask_shared_cli,
    )
    .await;
    let reply = read_with_fallback(
        &reading,
        cli,
        crate::gemini::document::read_document(keys, &models.model, &reading),
    )
    .await;
    match reply {
        Ok(reply) => json_response(StatusCode::OK, reply),
        Err(code) => {
            eprintln!("document_reader {} refused {code}", reading.label());
            json_response(
                StatusCode::BAD_GATEWAY,
                json!({ "code": "reader_unavailable" }),
            )
        }
    }
}

async fn read_with_fallback(
    reading: &Reading,
    cli: Option<Result<Value, &'static str>>,
    gemini: impl Future<Output = Result<Value, &'static str>>,
) -> Result<Value, &'static str> {
    if let Some(reply) = cli {
        match reply.and_then(|value| reading.validate(value)) {
            Ok(reply) => return Ok(reply),
            Err(code) => eprintln!("document_reader {} CLI fallback {code}", reading.label()),
        }
    }
    gemini.await
}

/// How the configured CLI runner is asked, on a blocking thread. A parameter
/// of `cli_reply`, so its tests stand in for a runner that only an installed
/// binary provides.
type AskCli =
    fn(&BTreeMap<String, String>, &std::path::Path, &str, &Value) -> Result<Value, Failure>;

/// The process's one runner, discovered on `PATH` once. Excluded from the
/// mutation gate: no test can install a CLI under a `OnceLock` shared with
/// every other test.
fn ask_shared_cli(
    settings: &BTreeMap<String, String>,
    config_path: &std::path::Path,
    prompt: &str,
    schema: &Value,
) -> Result<Value, Failure> {
    second_opinion::shared(settings, Some(config_path))
        .ok_or(Failure::Unavailable("no CLI runner"))?
        .ask_document_blocking(prompt, schema)
}

async fn cli_reply(
    models: &DocumentModels,
    dispatcher: Option<&Arc<dyn RoomDispatcher>>,
    reading: &Reading,
    slot: &Arc<tokio::sync::OwnedSemaphorePermit>,
    ask: AskCli,
) -> Option<Result<Value, &'static str>> {
    if models.recipients() == "google" {
        return None;
    }
    let dispatcher = Arc::clone(dispatcher?);
    if !dispatcher.is_idle() {
        return None;
    }
    let settings = models.settings.clone();
    let path = models.config_path.clone();
    let schema = reading.schema();
    let instructions = reading.instructions();
    let prompt = reading.prompt();
    let slot = Arc::clone(slot);
    let reply = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        if !dispatcher.is_idle() {
            return Err(Failure::Unavailable("interview active"));
        }
        ask(
            &settings,
            &path,
            &format!("{UNTRUSTED_ITEMS}\n{instructions}\n\n{prompt}"),
            &schema,
        )
    })
    .await;
    Some(match reply {
        Ok(result) => result.map_err(|failure| failure.category()),
        Err(_) => Err("worker_failed"),
    })
}

#[cfg(test)]
#[path = "../../tests/unit/web/documents.rs"]
mod tests;
