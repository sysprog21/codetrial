//! Account-bound task unlock and public exercise loading.

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::response::Response;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::net::SocketAddr;

use crate::tasks::access::{AccessError, Admission, Preparation, ResultLookup, TaskService};
use crate::tasks::package::Assignment;

use super::limits::{BODY_TIMED_OUT, read_body_with};
use super::owner::Owner;
use super::{AppState, MAX_BODY_BYTES, json_response};

pub(crate) fn task_error(error: AccessError) -> Response {
    let (status, retryable, message) = match error.code {
        "credentials_missing" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "This CodeTrial has no Gemini API key, so no interviewer can join. Add GOOGLE_API_KEY to its configuration and restart it.",
        ),
        "task_mode_off" => (
            StatusCode::FORBIDDEN,
            false,
            "Task mode is off. Restart CodeTrial with --task-mode.",
        ),
        "loopback_required" => (
            StatusCode::FORBIDDEN,
            false,
            "Task mode runs only when CodeTrial listens on this computer alone.",
        ),
        "authentication_required" => (StatusCode::UNAUTHORIZED, false, "Sign in with GitHub."),
        "csrf_rejected" => (StatusCode::FORBIDDEN, false, "Reload the task page."),
        "site_invalid" => (
            StatusCode::BAD_REQUEST,
            false,
            "The assignment link names no valid HTTPS site.",
        ),
        "invalid_pin" => (StatusCode::FORBIDDEN, true, "The PIN is incorrect."),
        "unlock_required" => (
            StatusCode::FORBIDDEN,
            false,
            "Enter the PIN for this task set.",
        ),
        "package_unavailable" => (
            StatusCode::SERVICE_UNAVAILABLE,
            true,
            "The task set could not be downloaded.",
        ),
        "package_invalid" => (
            StatusCode::UNPROCESSABLE_ENTITY,
            false,
            "The published task set is damaged; ask your instructor.",
        ),
        "set_closed" => (StatusCode::GONE, false, "This task set is closed."),
        "task_not_found" => (StatusCode::NOT_FOUND, false, "This task is unavailable."),
        "rules_unacknowledged" => (
            StatusCode::FORBIDDEN,
            false,
            "Read and accept the rules before starting.",
        ),
        "calibration_required" => (
            StatusCode::FORBIDDEN,
            true,
            "Run the camera calibration before starting.",
        ),
        "client_override" => (
            StatusCode::BAD_REQUEST,
            false,
            "Task settings come from the task set.",
        ),
        "language_unsupported" => (
            StatusCode::BAD_REQUEST,
            false,
            "Choose one of this task's languages.",
        ),
        "language_unavailable" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "This task's languages compile on Compiler Explorer, which CODETRIAL_COMPILER_EXPLORER_ENABLED has turned off.",
        ),
        "platform_unsupported" => (
            StatusCode::BAD_REQUEST,
            false,
            "Use desktop Chromium or Firefox.",
        ),
        "request_key_expired" => (StatusCode::CONFLICT, false, "Start again."),
        "setup_pending" => (StatusCode::CONFLICT, true, "The task is still connecting."),
        "admission_throttled" => (
            StatusCode::TOO_MANY_REQUESTS,
            true,
            "Too many starts; wait a minute, then start again.",
        ),
        "request_too_large" => (
            StatusCode::PAYLOAD_TOO_LARGE,
            false,
            "The request is too large.",
        ),
        "active_task_session" => (
            StatusCode::CONFLICT,
            false,
            "Finish the active task before starting another.",
        ),
        "result_unavailable" => (
            StatusCode::NOT_FOUND,
            false,
            "No result is held for that attempt.",
        ),
        code => defense_refusal(code).unwrap_or((
            StatusCode::SERVICE_UNAVAILABLE,
            true,
            "The task could not connect.",
        )),
    };
    // `json_response` already marks every answer `no-store`.
    let mut response = json_response(
        status,
        json!({"code": error.code, "retryable": retryable, "message": message}),
    );
    if let Some(seconds) = error.retry_after {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, header::HeaderValue::from(seconds));
    }
    response
}

/// The status, whether a retry may help, and what the page says, for each
/// refusal a defense adds; `None` for a code that is not the defense's.
fn defense_refusal(code: &str) -> Option<(StatusCode, bool, &'static str)> {
    let conflict = StatusCode::CONFLICT;
    let bad = StatusCode::BAD_REQUEST;
    Some(match code {
        "workspace_required" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "A defense needs your ca2026-mycpu checkout: restart CodeTrial with --task-mode --workspace <checkout>.",
        ),
        "workspace_not_git" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "The --workspace path is not the top of a git checkout.",
        ),
        "workspace_upstream" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "Your checkout has not fetched the course's upstream main: run `make review` once, or git fetch https://github.com/sysprog21/ca2026-mycpu.git main:refs/mycpu-review/upstream.",
        ),
        "workspace_student_id" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "Commit a valid STUDENT_ID (scripts/student-id.py check) before the defense.",
        ),
        "workspace_dirty" => (
            conflict,
            false,
            "A graded file differs from HEAD: commit your work, then Start again.",
        ),
        "workspace_no_lines" => (
            StatusCode::PRECONDITION_FAILED,
            false,
            "Your commits add no line the defense can ask about yet.",
        ),
        "defense_none" => (
            StatusCode::NOT_FOUND,
            false,
            "No defense attempt is running.",
        ),
        "defense_busy" => (
            conflict,
            true,
            "A run is still going: wait for it to finish.",
        ),
        "defense_closed" => (
            conflict,
            false,
            "The defense panel acts only while the attempt is under way.",
        ),
        "item_unknown" => (bad, false, "No such defense item."),
        "items_over" => (
            conflict,
            false,
            "The items are over: answer Jim's wrap-up questions.",
        ),
        "item_not_begun" => (
            conflict,
            false,
            "Read the item's overview and press Begin first.",
        ),
        "spec_unknown" => (bad, false, "Choose specs of the item's task."),
        "prediction_invalid" => (bad, false, "Say in a sentence how the change fails."),
        "prediction_unrun" => (bad, false, "Run every spec your prediction names."),
        "claim_final" => (conflict, false, "The bug has been stated already."),
        "claim_unrun" => (
            conflict,
            false,
            "Run the program on both models before stating the bug.",
        ),
        "run_limit" => (
            conflict,
            false,
            "This item has had all the runs it may have.",
        ),
        "prediction_required" => (conflict, false, "Record your prediction before the run."),
        "edit_mismatch" => (bad, false, "Make exactly the change the item states."),
        "model_not_built" => (conflict, false, "Build the two models first."),
        "model_build_failed" => (
            StatusCode::SERVICE_UNAVAILABLE,
            true,
            "The models did not build.",
        ),
        "program_unknown" => (bad, false, "Choose one of your built programs."),
        "claim_invalid" => (
            bad,
            false,
            "Give the cycle, the signal, the rule and the exercise.",
        ),
        "run_failed" | "run_lost" => (
            StatusCode::SERVICE_UNAVAILABLE,
            true,
            "The run could not be recorded.",
        ),
        _ => return None,
    })
}

/// Task mode is off unless `--task-mode` asked for it and the server listens
/// on loopback alone; the routes still answer, with that reason. A request must
/// also name a loopback host:
/// a page served under another name, by a proxy nobody declared or a DNS
/// name rebound to this machine, is not the learner at this computer.
pub(super) fn service<'a>(state: &'a AppState, headers: &HeaderMap) -> Option<&'a TaskService> {
    state
        .config
        .tasks
        .as_ref()
        .filter(|_| super::setup::host_names_loopback(headers.get(header::HOST)))
}

/// Why the routes have no service: `--task-mode` was not given, or it was and
/// this server (or this request's host) is not one task mode may run on.
pub(super) fn unavailable(state: &AppState) -> Response {
    refuse(
        if state.config.task_mode_requested || state.config.tasks.is_some() {
            "loopback_required"
        } else {
            "task_mode_off"
        },
    )
}

/// The set and task an assignment page's path names, when it is one.
pub(crate) fn task_page(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix("/t/")?;
    let (set_id, task_id) = rest.split_once('/')?;
    (crate::tasks::identifier(set_id) && crate::tasks::record_id(task_id))
        .then_some((set_id, task_id))
}

/// Where a sign-in may return to: an assignment page, its link's site and
/// version checked as `Assignment::new` checks them, rebuilt from those
/// parts so nothing else in the original survives. Exactly one `site` and one
/// `version`, or none.
pub(crate) fn task_return_path(path: &str) -> Option<String> {
    if path.len() > 4096 || path.contains('#') || path.chars().any(|c| c.is_control()) {
        return None;
    }
    let (pathname, query) = path.split_once('?').unwrap_or((path, ""));
    let (set_id, _) = task_page(pathname)?;
    if query.is_empty() {
        return Some(pathname.to_owned());
    }

    // Parsed as a list, not a map, so a repeated key is refused rather than one
    // copy of it silently winning.
    let query_url = reqwest::Url::parse(&format!("http://localhost/?{query}")).ok()?;
    let pairs: Vec<_> = query_url.query_pairs().collect();
    let value = |key: &str| {
        pairs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_ref())
    };
    let (site, version) = (value("site")?, value("version")?.parse::<u32>().ok()?);
    if pairs.len() != 2 {
        return None;
    }
    Assignment::new(site, set_id, version).ok()?;
    Some(format!(
        "{pathname}?site={}&version={version}",
        crate::percent_encode_component(site)
    ))
}

/// Why a device sign-in request is refused, in the task error shape the page
/// recovers from: the page's own header missing, or a host that does not name
/// this machine.
pub(crate) fn device_refusal(headers: &HeaderMap) -> Option<Response> {
    if !task_csrf(headers) {
        Some(refuse("csrf_rejected"))
    } else if !super::setup::host_names_loopback(headers.get(header::HOST)) {
        Some(refuse("loopback_required"))
    } else {
        None
    }
}

/// Who is working a task. A signed-in account, or, where task mode is on, a
/// guest: one process serves one learner on their own machine, so a guest needs
/// no account, only a stable identity to hold the attempt and its result by.
/// An account's GitHub login is what an instructor's result names; a guest may
/// open only the default task, and its result names them as the guest.
pub(crate) struct Learner {
    pub id: i64,
    pub login: String,
    pub github_id: Option<u64>,
}

/// An account's id is never 0, so this one cannot hold anyone else's attempt.
const GUEST_ID: i64 = 0;
const GUEST_LOGIN: &str = "guest";

impl Learner {
    /// The login and id a result records for an attempt at `assignment`:
    /// GitHub's, or the guest's where nothing else is needed, which is the
    /// default task alone. `None` where the assignment needs a GitHub sign-in.
    fn recorded(&self, assignment: &Assignment) -> Option<(String, u64)> {
        match self.github_id {
            Some(id) => Some((self.login.clone(), id)),
            None if assignment.is_built_in() => Some((GUEST_LOGIN.to_owned(), 0)),
            None => None,
        }
    }
}

/// The learner at the page, refused in the task error shape: the interview
/// routes' refusal carries no `code`, and the page would offer no sign-in.
pub(crate) struct TaskOwner(Learner);

impl TaskOwner {
    /// The account id; a guest's is 0.
    pub(super) fn id(&self) -> i64 {
        self.0.id
    }
}

impl axum::extract::FromRequestParts<AppState> for TaskOwner {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &AppState,
    ) -> Result<Self, Response> {
        match Owner::from_request_parts(parts, state).await {
            Ok(owner) => Ok(Self(Learner {
                id: owner.user.id,
                login: owner.user.login.clone(),
                github_id: owner.user.github_id,
            })),

            // Nobody signed in is a guest, but only where task mode is on;
            // elsewhere the routes answer as they always did.
            Err(refusal) if refusal.status() == StatusCode::UNAUTHORIZED => {
                if state.config.tasks.is_some() {
                    Ok(Self(Learner {
                        id: GUEST_ID,
                        login: GUEST_LOGIN.to_owned(),
                        github_id: None,
                    }))
                } else {
                    Err(refuse("authentication_required"))
                }
            }
            Err(refusal) => Err(refusal),
        }
    }
}

/// `session` with what the page needs to open the default task without a link,
/// where task mode is on, and unchanged where it is off. Sent with the session,
/// so the page asks once.
pub(crate) fn with_built_in_task(state: &AppState, mut session: Value) -> Value {
    if state.config.tasks.is_some() {
        session["builtInTask"] = json!({
            "setId": crate::tasks::package::BUILT_IN_SET,
            "taskId": crate::tasks::package::BUILT_IN_TASK,
            "site": crate::tasks::package::BUILT_IN_SITE,
            "version": crate::tasks::package::BUILT_IN_VERSION,
        });
    }
    session
}

pub(super) fn refuse(code: &'static str) -> Response {
    task_error(AccessError::new(code))
}

pub(crate) async fn task_result_handler(
    State(state): State<AppState>,
    Path(room): Path<String>,
    headers: HeaderMap,
    TaskOwner(learner): TaskOwner,
) -> Response {
    let Some(service) = service(&state, &headers) else {
        return unavailable(&state);
    };

    // Held by the learner's own id, so no sign-in is needed to ask for one's
    // own result.
    match service.result(learner.id, &room, crate::current_epoch_seconds()) {
        ResultLookup::Ready(result) => json_response(StatusCode::OK, result),
        ResultLookup::Pending => json_response(StatusCode::ACCEPTED, json!({"pending": true})),
        ResultLookup::Unavailable => refuse("result_unavailable"),
    }
}

/// Whether a state-changing task request came from the task page itself.
///
/// The custom header is what carries it: a cross-origin page cannot send one
/// without a CORS preflight, and this server answers none. `Sec-Fetch-Site`
/// refuses a cross-site request from a browser that reports it. A same-origin
/// page under another name, a DNS name rebound to this machine, is refused
/// by the loopback `Host` check in `service` instead.
pub(crate) fn task_csrf(headers: &HeaderMap) -> bool {
    if headers
        .get("x-codetrial-task-request")
        .and_then(|v| v.to_str().ok())
        != Some("1")
    {
        return false;
    }
    super::owner::fetched_from_this_site(headers).unwrap_or(true)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnlockRequest {
    site: String,
    version: u32,
    pin: String,
}

/// The JSON body of a task request, or the refusal `invalid` when it is not a
/// `T`.
#[expect(
    clippy::result_large_err,
    reason = "the error is the response sent to the client"
)]
pub(super) async fn task_body<T: DeserializeOwned>(
    request: Request<Body>,
    invalid: &'static str,
) -> Result<T, Response> {
    let bytes = read_body_with(request.into_body(), MAX_BODY_BYTES, BODY_TIMED_OUT, || {
        refuse("request_too_large")
    })
    .await?;
    serde_json::from_slice(&bytes).map_err(|_| refuse(invalid))
}

pub(crate) async fn task_unlock_handler(
    State(state): State<AppState>,
    Path(set_id): Path<String>,
    TaskOwner(learner): TaskOwner,
    request: Request<Body>,
) -> Response {
    let Some(service) = service(&state, request.headers()) else {
        return unavailable(&state);
    };
    if !task_csrf(request.headers()) {
        return refuse("csrf_rejected");
    }
    // A guest has the default task and nothing to unlock.
    if learner.github_id.is_none() {
        return refuse("authentication_required");
    }
    let body: UnlockRequest = match task_body(request, "site_invalid").await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };
    let assignment = match Assignment::new(&body.site, &set_id, body.version) {
        Ok(assignment) => assignment,
        Err(error) => return task_error(error),
    };
    match service
        .unlock(
            learner.id,
            &assignment,
            &body.pin,
            crate::current_epoch_seconds(),
        )
        .await
    {
        Ok(value) => json_response(StatusCode::OK, value),
        Err(error) => task_error(error),
    }
}

/// The site and set version a task is loaded from: the assignment link names
/// both.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AssignmentQuery {
    site: String,
    version: u32,
}

pub(crate) async fn task_load_handler(
    State(state): State<AppState>,
    Path((set_id, task_id)): Path<(String, String)>,
    headers: HeaderMap,

    TaskOwner(learner): TaskOwner,
    query: Result<Query<AssignmentQuery>, axum::extract::rejection::QueryRejection>,
) -> Response {
    let Some(service) = service(&state, &headers) else {
        return unavailable(&state);
    };

    // A query that does not parse is a malformed assignment link, said in the
    // task error shape rather than the framework's.
    let Ok(Query(query)) = query else {
        return refuse("site_invalid");
    };
    let assignment = match Assignment::new(&query.site, &set_id, query.version) {
        Ok(assignment) => assignment,
        Err(error) => return task_error(error),
    };
    // Only the default task is open to someone not signed in with GitHub.
    if learner.recorded(&assignment).is_none() {
        return refuse("authentication_required");
    }

    // Said when the task is first shown, not after the PIN, the rules and a
    // calibration have all been spent on an attempt that cannot start.
    if state.dispatcher.is_none() {
        return refuse("credentials_missing");
    }
    match service.load_task(learner.id, &assignment, &task_id) {
        Ok(mut value) => {
            let languages =
                offered_languages(&value["languages"], state.config.compiler_explorer_enabled);
            if languages.is_empty() {
                return refuse("language_unavailable");
            }
            value["languages"] = json!(languages);
            json_response(StatusCode::OK, value)
        }
        Err(error) => task_error(error),
    }
}

/// A task's languages this server can run, in the instructor's order, which
/// is the order the page offers them in.
fn offered_languages(languages: &Value, compiler_explorer: bool) -> Vec<&str> {
    languages
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|language| crate::tasks::runnable(language, compiler_explorer))
        .collect()
}

/// Bytes of the calibration a page reports with its Start.
const MAX_CALIBRATION_BYTES: usize = 4096;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AdmissionRequest {
    site: String,
    version: u32,
    request_key: String,
    language: String,
    supported_platform: bool,
    rules_acknowledged_at: Option<String>,
    calibration: Option<Value>,
}

/// Starts an attempt at one task: the room, the agent and the token the page
/// joins with. Its own route, not a mode of the interview's `/api/token`.
pub(crate) async fn task_start_handler(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((set_id, task_id)): Path<(String, String)>,
    TaskOwner(learner): TaskOwner,
    request: Request<Body>,
) -> Response {
    let Some(service) = service(&state, request.headers()) else {
        return unavailable(&state);
    };
    if !task_csrf(request.headers()) {
        return refuse("csrf_rejected");
    }
    let client = super::client_ip(request.headers(), peer, state.config.trusted_proxy_hops);
    if !state.token_limit.allow(client, std::time::Instant::now()) {
        return task_error(AccessError {
            code: "admission_throttled",
            retry_after: Some(super::limits::TOKEN_RATE_WINDOW.as_secs()),
        });
    }
    let body: AdmissionRequest = match task_body(request, "client_override").await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };

    // Whether the task allows it, and whether this server can run it, is the
    // admission's to say once it has the task.
    if !crate::tasks::LANGUAGES.contains(&body.language.as_str()) {
        return refuse("language_unsupported");
    }
    if !body.supported_platform {
        return refuse("platform_unsupported");
    }
    // Recorded, not proof: the learner's own page reports both.
    let Some(acknowledged) = body
        .rules_acknowledged_at
        .filter(|at| chrono::DateTime::parse_from_rfc3339(at).is_ok())
    else {
        return refuse("rules_unacknowledged");
    };
    let Some(calibration) = body
        .calibration
        .filter(|value| value.is_object() && value.to_string().len() <= MAX_CALIBRATION_BYTES)
    else {
        return refuse("calibration_required");
    };
    // A server without the interviewer's credentials has no agent to run.
    let Some(dispatcher) = state.dispatcher.as_ref() else {
        return refuse("credentials_missing");
    };
    let assignment = match Assignment::new(&body.site, &set_id, body.version) {
        Ok(assignment) => assignment,
        Err(error) => return task_error(error),
    };

    // The result records the learner's GitHub login and numeric id, or the
    // guest's where the assignment is the default task.
    let Some((login, github_id)) = learner.recorded(&assignment) else {
        return refuse("authentication_required");
    };

    match service.replay_admission(
        learner.id,
        &assignment,
        &task_id,
        &body.request_key,
        &body.language,
        crate::current_epoch_seconds(),
    ) {
        Ok(Some(response)) => return json_response(StatusCode::OK, response),
        Ok(None) => {}
        Err(error) => return task_error(error),
    }

    // A defense set's attempt checks the checkout and chooses its items now, so
    // a checkout that cannot be defended is refused before any room.
    let defense = match service.defense_config(learner.id, &assignment) {
        None => None,
        Some(config) => {
            let Some(workspace) = service.workspace().map(std::path::Path::to_path_buf) else {
                return refuse("workspace_required");
            };
            let config = (*config).clone();
            match tokio::task::spawn_blocking(move || {
                crate::tasks::defense::prepare(config, &workspace)
            })
            .await
            {
                Ok(Ok(slot)) => Some(slot),
                Ok(Err(code)) => return refuse(code),
                Err(_) => return refuse("setup_failed"),
            }
        }
    };
    let task = match service.begin_admission(
        learner.id,
        (&login, github_id),
        &assignment,
        &task_id,
        &body.request_key,
        Preparation {
            rules_acknowledged_at: acknowledged,
            calibration,
            language: body.language,
            compiler_explorer: state.config.compiler_explorer_enabled,
            defense,
        },
        crate::current_epoch_seconds(),
    ) {
        Ok(Admission::Replayed(response)) => {
            return json_response(StatusCode::OK, response);
        }
        Ok(Admission::New(task)) => task,
        Err(error) => return task_error(error),
    };
    let claim_id = task.claim_id;
    let duration_min = task.config.rules.duration_min;

    // Every way out short of the answer, a failure or the page dropping the
    // request mid-setup, releases the request key it claimed.
    let pending = service.unanswered_start(learner.id, &body.request_key, claim_id);
    let (room_name, provider) = match super::token::reserved_room(&state, false).await {
        Ok(reserved) => reserved,
        Err(_) => {
            eprintln!("task start refused: no room could be reserved");
            return refuse("setup_failed");
        }
    };
    let identity = super::token::generated_candidate_identity();
    let metadata = json!({"assessmentMode": "task", "setId": set_id, "setVersion": task.config.version, "taskId": task_id, "candidateIdentity": identity, "taskContractVersion": 1}).to_string();
    let token = match crate::token::livekit_token(crate::token::LivekitTokenInput {
        api_key: &provider.api_key,
        api_secret: &provider.api_secret,
        name: "Learner",
        identity: &identity,
        room: &room_name,
        metadata: &metadata,
        now_seconds: crate::current_epoch_seconds(),
        agent: false,
    }) {
        Ok(token) => token,
        Err(error) => {
            eprintln!("task start refused: the join token could not be signed: {error}");
            return refuse("setup_failed");
        }
    };
    if dispatcher
        .ensure_agent(
            &room_name,
            provider,
            super::AgentJob::Task {
                candidate: identity,
                task: Box::new(task),
            },
        )
        .is_err()
    {
        return refuse("setup_failed");
    }
    let response = json!({"token": token, "serverUrl": provider.url, "agentIdentity": crate::runtime::task_agent_identity(&room_name), "roomName": room_name, "durationMin": duration_min});
    pending.answer(response.clone());
    json_response(StatusCode::OK, response)
}

#[cfg(test)]
#[path = "../../tests/unit/web/tasks.rs"]
mod tests;
