//! Minting the LiveKit tokens a page joins a room with, for candidates and
//! observers alike, plus the per-client rate limit that decides who gets to
//! ask. Distinct from `crate::token`, which does the signing.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::{ConnectInfo, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use ring::rand::SecureRandom;
use serde_json::{Value, json};

use crate::config::MIN_DURATION_MIN;
use crate::current_epoch_seconds;
use crate::token::{LivekitTokenInput, TOKEN_TTL_SECONDS, livekit_observer_token, livekit_token};

use super::consent::{checked_consent, claim_consent};
use super::limits::{default_duration, duration_ceiling, read_body_or_refuse, read_body_with};
use super::owner::{Owner, signed_in};
use super::pool::{ProviderChoice, room_and_available_provider};
use super::{
    AppState, MAX_BODY_BYTES, NoShowConsent, client_ip, coded_error, error_response, json_response,
    number_json, rate_limited_response, server_error, suffix, unauthorized_response,
};

/// No `Debug`, for the reason [`crate::config::AgentConfig`] has none: one
/// field is a credential, and a type that can print it will eventually be
/// printed. Nothing needs to format this, so the derive is the whole risk.
#[derive(Clone, PartialEq, Eq)]
pub struct TokenConfig<'a> {
    pub api_key: &'a str,
    pub api_secret: &'a str,
    pub server_url: &'a str,
    /// The deployment's recording cap, and `None` wherever recording is off.
    /// An interview may not outlast the recording made of it: `stale_after` in
    /// recording/sweeper.rs reaps one still running past this many minutes, so
    /// a longer interview loses exactly the stretch it was recorded for.
    pub recording_max_min: Option<u32>,
    /// `CODETRIAL_DURATION_MIN`: the length of a request that names none.
    pub default_duration_min: u32,
}

/// Same reason, and the sharpest case of it: `token` is a minted LiveKit
/// credential a holder can join a room with, not a key that merely mints them.
/// It is the shortest-lived secret here and the easiest to print by accident,
/// because it looks like a response body rather than a key.
///
/// No `Eq`, because `duration_min` is a JSON number and one of those can be a
/// float. Nothing compares these, and the alternative is rounding the value
/// that has to reach the page exactly as the agent reads it.
#[derive(Clone, PartialEq)]
pub struct TokenResponse {
    pub token: String,
    pub server_url: String,
    pub room_name: String,
    /// The length this interview actually runs for, which is not always the
    /// length that was asked for: `token_duration_min` clamps to the range and,
    /// where this server records, to the recording cap. The page runs its own
    /// countdown and its own round split, so it has to be told the answer
    /// rather than keep the question it asked.
    ///
    /// Read back out of the metadata with the agent's own
    /// `duration_from_metadata`, rather than taken from the value that went in.
    /// The metadata keeps a fractional request fractional and the agent
    /// truncates it to whole minutes before it builds the deadline, so handing
    /// the page the value as written would have it counting 42.8 minutes
    /// against an interview the interviewer ends at 42. One function, so the
    /// two cannot answer differently.
    pub duration_min: Value,
}

/// `/api/token` mints a real LiveKit credential and is necessarily
/// unauthenticated: the browser has nowhere to keep a secret. Cap it per client
/// so a stray script cannot drain the account's room minutes.
///
/// The ceiling, so nobody has to rediscover it from a bill: the counter lives
/// in this process, so the number an attacker actually gets is this times the
/// number of web processes behind the load balancer. `codetrial web` is built
/// to run as the web half of a split deployment, so more than one is a
/// supported shape rather than a hypothetical.
///
/// Left per process on purpose. A shared counter means every token request
/// takes a write lock on the account database, which is the one thing the
/// single guarded connection in `crate::accounts` is not built to absorb, and
/// the failure this bounds is a stray script rather than a determined
/// attacker: the factor is N, not unbounded. Move it into SQLite when N stops
/// being small enough to multiply in your head.
pub const TOKEN_RATE_LIMIT: u32 = 30;

/// A release carries the join token `/api/token` minted, and that token embeds
/// the start's metadata, built from a request body of at most
/// `MAX_BODY_BYTES`. Escaped once more as a string inside the claims it at
/// most doubles, and base64 adds a third, so four times the request's cap
/// holds the largest token with room for the release's own two fields. At the
/// request's own cap, a start with a full grounding packet could not be
/// released, and nothing on the page would say so.
const RELEASE_BODY_BYTES: usize = 4 * MAX_BODY_BYTES;

#[derive(Clone, Copy)]
struct RoomAuthorization {
    owner_id: i64,
    expires_at: u64,
}

/// Who may watch which room, and for how long.
///
/// Granting sweeps and reading enforces expiry per entry, for the reason
/// [`TokenRateLimit::allow`] gives: a sweep on the read is O(rooms) under the
/// lock on the request path. It also put the pruning on the rare operation, so
/// a server nobody observed never swept and the map grew for every token it
/// minted.
#[derive(Default)]
pub(crate) struct RoomAuthorizations {
    grants: HashMap<String, RoomAuthorization>,
    last_sweep: u64,
}

impl RoomAuthorizations {
    /// Records that `owner_id` may observe `room_name` until their token
    /// expires, and says whether the room changed hands: no live grant on it
    /// was theirs.
    pub(crate) fn grant(&mut self, room_name: String, owner_id: i64, now: u64) -> bool {
        let kept = self.allows(&room_name, owner_id, now);

        // At most once per token lifetime, because nothing in the map can
        // expire faster than that and a sweep that finds nothing is pure cost.
        if now.saturating_sub(self.last_sweep) >= TOKEN_TTL_SECONDS {
            self.grants.retain(|_, grant| grant.expires_at > now);
            self.last_sweep = now;
        }
        self.grants.insert(
            room_name,
            RoomAuthorization {
                owner_id,
                expires_at: now + TOKEN_TTL_SECONDS,
            },
        );
        !kept
    }

    /// Ends any grant on `room_name`. A guest who starts in a pinned room has
    /// no account to grant it to, and the owner of the interview before must
    /// not go on listening to it.
    pub(crate) fn revoke(&mut self, room_name: &str) {
        self.grants.remove(room_name);
    }

    /// Whether `owner_id` may observe `room_name` right now. A grant left
    /// behind by a sweep that has not run yet is still expired.
    pub(crate) fn allows(&self, room_name: &str, owner_id: i64, now: u64) -> bool {
        self.grants
            .get(room_name)
            .is_some_and(|grant| grant.owner_id == owner_id && grant.expires_at > now)
    }
}

fn interviewer_choices() -> [(&'static str, &'static [&'static str]); 2] {
    [
        ("interviewerVoice", crate::agent::INTERVIEWER_VOICES),
        ("interviewerAccent", crate::agent::INTERVIEWER_ACCENTS),
    ]
}

fn validate_interviewer_selections(request: &Value) -> Result<(), String> {
    for (field, choices) in interviewer_choices() {
        match request.get(field) {
            None => {}
            Some(Value::String(value))
                if value.is_empty()
                    || value == "Default"
                    || value == "Random"
                    || choices.contains(&value.as_str()) => {}
            _ => return Err(format!("Unsupported {field} selection.")),
        }
    }
    Ok(())
}

fn resolve_interviewer_choice(
    value: Option<&Value>,
    choices: &[&'static str],
    mut draw: impl FnMut() -> Result<u8, &'static str>,
) -> Result<Option<&'static str>, Box<dyn std::error::Error + Send + Sync>> {
    if value.and_then(Value::as_str) != Some("Random") {
        return Ok(crate::agent::sanitize_interviewer_choice(value, choices));
    }

    // Reject the incomplete bucket so every named option has equal weight.
    // Resolve here only: the signed metadata carries a concrete choice through
    // participant reconnects and every subsequent Gemini setup.
    let limit = 256 - 256 % choices.len();
    loop {
        let byte = usize::from(draw()?);
        if byte < limit {
            return Ok(Some(choices[byte % choices.len()]));
        }
    }
}

pub fn token_response(
    config: &TokenConfig<'_>,
    body: &[u8],
    room_name: &str,
    default_identity: &str,
    now_seconds: u64,
) -> Result<TokenResponse, Box<dyn std::error::Error + Send + Sync>> {
    // No body means "give me the defaults". A body that is present but broken
    // is a client bug, and silently handing back a Two Sum interview hides it.
    let request = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice::<Value>(body)?
    };
    let problem_id = request
        .get("problemId")
        .and_then(Value::as_str)
        .unwrap_or(crate::agent::DEFAULT_PROBLEM_ID);
    let duration_min = token_duration_min(
        request.get("durationMin"),
        config.default_duration_min,
        config.recording_max_min,
    );
    let interview_loop =
        crate::agent::InterviewLoop::parse(request.get("interviewLoop").and_then(Value::as_str));
    let interview_mode =
        crate::agent::InterviewMode::parse(request.get("interviewMode").and_then(Value::as_str));
    let profile = crate::agent::sanitize_interview_profile(request.get("interviewProfile"));
    let grounding = crate::agent::sanitize_interview_grounding(request.get("interviewGrounding"));
    let mut metadata = json!({
        "problemId": problem_id,
        "durationMin": duration_min,
        "interviewLoop": interview_loop.as_str(),
        "interviewMode": interview_mode.as_str(),
        "interviewProfile": crate::agent::interview_profile_json(&profile),
        "candidateIdentity": default_identity,
    });
    if !grounding.is_empty() {
        metadata["interviewGrounding"] = crate::agent::interview_grounding_json(&grounding);
    }

    // Only a literal true hides them, and an absent key means shown, so a
    // session that never ticked the box mints the same metadata as before.
    if request.get("hideExamples") == Some(&Value::Bool(true)) {
        metadata["hideExamples"] = Value::Bool(true);
    }
    if !interview_mode.is_whiteboard() && request.get("exampleDrawing") == Some(&Value::Bool(true))
    {
        metadata["exampleDrawing"] = Value::Bool(true);
    }

    // Only an id the language tabs offer: the agent interpolates it into the
    // interviewer's opening, so anything else would be text written into it.
    if !interview_mode.is_whiteboard()
        && let Some(language) = request
            .get("language")
            .and_then(Value::as_str)
            .filter(|language| crate::agent::spoken_language(language).is_some())
    {
        metadata["language"] = json!(language);
    }
    if request.get("codeExecution") == Some(&Value::Bool(false)) {
        metadata["codeExecution"] = Value::Bool(false);
    }
    if request.get("candidateLed") == Some(&Value::Bool(true)) {
        metadata["candidateLed"] = Value::Bool(true);
    }
    for (field, choices) in interviewer_choices() {
        if let Some(choice) = resolve_interviewer_choice(request.get(field), choices, || {
            let mut byte = [0u8];
            ring::rand::SystemRandom::new()
                .fill(&mut byte)
                .map_err(|_| "Could not select an interviewer style.")?;
            Ok(byte[0])
        })? {
            metadata[field] = json!(choice);
        }
    }
    let metadata = metadata.to_string();

    Ok(TokenResponse {
        token: livekit_token(LivekitTokenInput {
            api_key: config.api_key,
            api_secret: config.api_secret,
            name: "Candidate",
            identity: default_identity,
            room: room_name,
            metadata: &metadata,
            now_seconds,
            agent: false,
        })?,
        server_url: config.server_url.to_string(),
        room_name: room_name.to_string(),
        duration_min: json!(crate::agent::duration_from_metadata(Some(&duration_min))),
    })
}

/// The server, rather than the browser, mints the identity the room agent uses
/// to recognize its candidate.
pub(crate) fn generated_candidate_identity() -> String {
    format!(
        "{}{}",
        crate::token::CANDIDATE_IDENTITY_PREFIX,
        suffix(CANDIDATE_SUFFIX_LEN)
    )
}

pub(crate) const CANDIDATE_SUFFIX_LEN: usize = 6;

pub(crate) fn token_duration_min(
    value: Option<&Value>,
    default_duration_min: u32,
    recording_max_min: Option<u32>,
) -> Value {
    let ceiling = duration_ceiling(recording_max_min);
    let duration = value.and_then(crate::agent::json_number).unwrap_or(0.0);
    if duration <= 0.0 || !duration.is_finite() {
        // The default is a request like any other where the cap is shorter than
        // it. Handing back a length this server cannot record, for a caller who
        // named no length at all, is the same lost stretch of interview.
        json!(default_duration(default_duration_min, recording_max_min))
    } else {
        // Fractional minutes stay fractional for a caller that sends them; the
        // interview page cuts to whole minutes before it asks.
        number_json(duration.clamp(MIN_DURATION_MIN.into(), ceiling.into()))
    }
}

/// A room on a provider that still has minutes, or the refusal to send back.
///
/// The two failures are one function because they are one question with two
/// answers a candidate cannot tell apart: no provider is a server the operator
/// never finished setting up, and every provider spent is a server that worked
/// until this morning.
#[expect(
    clippy::result_large_err,
    reason = "the error is the response sent to the client"
)]
pub(crate) async fn reserved_room(
    state: &AppState,
    require_fresh_room: bool,
) -> Result<(String, &crate::config::Provider), Response> {
    match room_and_available_provider(state, require_fresh_room).await {
        ProviderChoice::Ready(room_name, provider) => Ok((room_name, provider)),
        ProviderChoice::NoneConfigured => Err(server_error(
            "Server is missing LiveKit credentials. Create config/codetrial.env.local or set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET.",
        )),

        // Naming the cause, because the browser cannot. A refused upgrade
        // reaches the page as a bare socket error with no status attached, so a
        // candidate told only "could not connect" would go looking at their own
        // network for a quota this server already knows is spent.
        ProviderChoice::AllUnavailable(unavailable) => {
            let code = super::pool::ProviderVerdict::worst(
                unavailable.iter().map(|(_, verdict)| *verdict),
            )
            .code();
            let detail = super::pool::unavailable_projects(&unavailable).join(", ");
            Err(json_response(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({
                    "code": code,
                    "error": format!(
                        "Every configured LiveKit project is unavailable ({detail}). Ask the operator to restore a credential or connection minutes."
                    )
                }),
            ))
        }
    }
}

/// The caller admitted to request an interview token.
enum AdmittedCaller {
    Guest,
    Owner(Owner),
}

/// Every gate that can refuse a request before any external work happens.
///
/// One function rather than four checks spread down the handler, because the
/// order between them is the property worth protecting and it is invisible
/// when they are apart. Account and verified-email checks run before the rate
/// limit, so requests that cannot be admitted do not consume token capacity.
///
/// Guests and authenticated callers use separate IP-based token limits,
/// so anonymous traffic cannot spend a signed-in candidate's allowance.
/// Guests are admitted only when recording is disabled.
#[expect(
    clippy::result_large_err,
    reason = "the error is the response sent to the client"
)]
async fn admit_caller(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    peer: SocketAddr,
) -> Result<AdmittedCaller, Response> {
    let user = signed_in(state, headers).await?;

    let client = client_ip(headers, peer, state.config.trusted_proxy_hops);
    let now = Instant::now();

    let Some(user) = user else {
        if !state.config.guest_mode_enabled {
            return Err(error_response(
                StatusCode::UNAUTHORIZED,
                "Enter your GitHub username to start an interview.",
            ));
        }

        // A configured but unavailable account database must fail closed.
        if state.accounts_required() && state.accounts.is_none() {
            return Err(state.accounts_error());
        }

        if state.config.recording.is_some() {
            return Err(error_response(
                StatusCode::UNAUTHORIZED,
                "Sign in with GitHub to start a recorded interview.",
            ));
        }

        if !state.guest_mode_available() {
            return Err(error_response(
                StatusCode::FORBIDDEN,
                "Guest interviews are disabled.",
            ));
        }

        if !state.guest_token_limit.allow(client, now) {
            return Err(rate_limited_response(
                "Too many session requests. Wait a minute and try again.",
            ));
        }

        return Ok(AdmittedCaller::Guest);
    };

    let Some(accounts) = state.accounts.clone() else {
        return Err(state.accounts_error());
    };

    if state.config.recording.is_some() && user.verified_email.is_none() {
        return Err(coded_error(
            StatusCode::FORBIDDEN,
            "recording_requires_verified_identity",
            "This interview is recorded, so it needs a GitHub sign-in. A typed username cannot receive the recording.",
        ));
    }

    if !state.token_limit.allow(client, now) {
        return Err(rate_limited_response(
            "Too many session requests. Wait a minute and try again.",
        ));
    }

    Ok(AdmittedCaller::Owner(Owner { accounts, user }))
}
/// Release recorded interview consent when dispatch refuses a room.
/// Guests have no persisted consent to release.
async fn dispatch_or_release_consent(
    state: &AppState,
    owner: Option<&Owner>,
    interview: Option<&str>,
    room_name: &str,
    provider: &crate::config::Provider,
    identity: &str,
) -> Option<Response> {
    let Some(dispatcher) = &state.dispatcher else {
        return None;
    };

    let no_show = owner.zip(interview).map(|(owner, interview)| {
        NoShowConsent::new(
            Arc::clone(&owner.accounts),
            interview.to_owned(),
            owner.user.id,
            room_name.to_string(),
        )
    });

    let dispatch_result = if owner.is_none() {
        dispatcher.ensure_guest_agent(room_name, provider, identity)
    } else {
        dispatcher.ensure_agent_with_no_show_release(
            room_name,
            provider,
            identity,
            no_show.clone(),
            owner.map(|owner| owner.user.id),
        )
    };

    let Err(refusal) = dispatch_result else {
        return None;
    };

    if let Some(no_show) = no_show {
        match no_show.release().await {
            Ok(true) => {}
            Ok(false) => eprintln!(
                "codetrial consent_release_skipped room={room_name} \
                 reason=claim_changed_or_pending_interview"
            ),
            Err(error) => {
                eprintln!("could not release interview consent after a refused dispatch: {error}");
            }
        }
    }

    let error = match refusal {
        super::DispatchRefusal::TooManyWaiting => {
            return Some(error_response(
                StatusCode::TOO_MANY_REQUESTS,
                "You already have several interviews waiting to start. Join or close one, or wait a few minutes.",
            ));
        }
        super::DispatchRefusal::AtCapacity => {
            "The server is running as many interviews as it can right now. Try again in a few minutes."
        }
        super::DispatchRefusal::Finalizing => {
            "This room is still finishing the previous interview's report. Try again in a few minutes."
        }
        super::DispatchRefusal::Stopping => {
            "The server is shutting down and is not starting new interviews. Try again later."
        }
    };

    Some(error_response(StatusCode::SERVICE_UNAVAILABLE, error))
}

/// Keeps the consent claim and its dispatch in one task if the client drops
/// the request while the blocking database claim is still finishing.
async fn claim_and_dispatch(
    state: AppState,
    owner: Option<Owner>,
    interview: Option<String>,
    room_name: String,
    provider: crate::config::Provider,
    identity: String,
) -> Option<Response> {
    if let (Some(owner), Some(interview)) = (owner.as_ref(), interview.as_ref())
        && let Err(response) = claim_consent(
            &owner.accounts,
            owner.user.id,
            interview.clone(),
            &room_name,
        )
        .await
    {
        return Some(response);
    }

    if state.config.provision_rooms {
        provision_room(&provider, &room_name).await;
    }

    let refusal = dispatch_or_release_consent(
        &state,
        owner.as_ref(),
        interview.as_deref(),
        &room_name,
        &provider,
        &identity,
    )
    .await;

    // Here rather than in the handler, which a dropped request ends early: a
    // start that goes on without its request still takes the room over from
    // whoever could observe it.
    if refusal.is_some() {
        return refusal;
    }
    let changed_hands = {
        let mut authorizations = state
            .room_authorizations
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match &owner {
            Some(owner) => {
                authorizations.grant(room_name.clone(), owner.user.id, current_epoch_seconds())
            }
            None => {
                authorizations.revoke(&room_name);
                true
            }
        }
    };

    // Only a change of hands: the owner asking again for the interview they are
    // in, after a reload, keeps the observers they admitted.
    if changed_hands
        && state.config.provision_rooms
        && state.config.fixed_room_name.as_deref() == Some(room_name.as_str())
    {
        remove_stale_observers(&provider, &room_name).await;
    }
    None
}

/// A bound on clearing a pinned room's observers, which a stalled LiveKit
/// must not turn into a start that never answers. Room creation before it can
/// take six seconds, and the page gives up on the whole start at twenty.
const OBSERVER_REMOVAL_LIMIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Disconnects whoever still observes the pinned room from the interview
/// before, after the grant above has stopped them taking another seat.
///
/// Only the pinned room is reused, so only it can hold an observer from an
/// earlier interview. Best effort, as `provision_room` is: a failure is
/// logged, never a refused start. Every observer goes, the new owner's
/// included, since none of them was admitted to this interview.
async fn remove_stale_observers(provider: &crate::config::Provider, room_name: &str) {
    let outcome = tokio::time::timeout(
        OBSERVER_REMOVAL_LIMIT,
        crate::livekit::remove_observers(provider, room_name, current_epoch_seconds()),
    )
    .await;
    match outcome {
        Ok(Ok(0)) => {}
        Ok(Ok(removed)) => {
            eprintln!("codetrial observers_removed room={room_name} count={removed}");
        }
        Ok(Err(error)) => {
            eprintln!("codetrial observer_removal_failed room={room_name}: {error}");
        }
        Err(_elapsed) => eprintln!(
            "codetrial observer_removal_failed room={room_name}: no answer within \
             {OBSERVER_REMOVAL_LIMIT:?}"
        ),
    }
}

/// Creates the room with the interview's timeouts before the agent or the
/// candidate can join it and let LiveKit create it with its own defaults.
///
/// After the consent claim, so a refused claim creates nothing, and before
/// the dispatcher spawns the agent, which would otherwise race the call. A
/// failure is logged and ignored: the interview then runs on LiveKit's default
/// departure timeout, which is the behaviour before this call existed, and
/// refusing to start would turn a cosmetic LiveKit hiccup into an outage. A
/// dispatch refused after this leaves an empty room until its timeout. The
/// message carries the room and LiveKit's error, never a token.
async fn provision_room(provider: &crate::config::Provider, room_name: &str) {
    if let Err(error) = crate::livekit::create_interview_room(
        &provider.url,
        &provider.api_key,
        &provider.api_secret,
        room_name,
        current_epoch_seconds(),
    )
    .await
    {
        eprintln!("codetrial room_create_failed room={room_name}: {error}");
    }
}

fn minted_token(
    state: &AppState,
    provider: &crate::config::Provider,
    body: &[u8],
    room_name: &str,
    identity: &str,
) -> Result<TokenResponse, String> {
    token_response(
        &TokenConfig {
            api_key: &provider.api_key,
            api_secret: &provider.api_secret,
            server_url: &provider.url,
            recording_max_min: state.config.recording.as_ref().map(|it| it.max_minutes),
            default_duration_min: state.config.default_duration_min,
        },
        body,
        room_name,
        identity,
        current_epoch_seconds(),
    )
    // No arm for a parse failure. `token_response` parses only a body that is
    // not empty, and `token_handler` has already refused a non-empty body that
    // will not parse, with the same call and the same 400. An arm here could
    // only answer a request that cannot reach it, which is why both of its
    // mutants survived the gate: nothing distinguishes a guard that is never
    // true from one that is never false.
    .map_err(|error| error.to_string())
}

pub(crate) async fn token_handler(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    let owner = match admit_caller(&state, request.headers(), peer).await {
        Ok(AdmittedCaller::Guest) => None,
        Ok(AdmittedCaller::Owner(owner)) => Some(owner),
        Err(response) => return response,
    };

    let timed_out = "Session request body timed out.";
    let too_large = || StatusCode::PAYLOAD_TOO_LARGE.into_response();
    let body = match read_body_with(request.into_body(), MAX_BODY_BYTES, timed_out, too_large).await
    {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };

    // Before the token is minted, and therefore before any Egress call can be
    // made for this room. A recorded interview with no persisted consent is the
    // one state this whole feature exists to make impossible. The parse comes
    // ahead of the consent check, which answers 403 to a body naming no
    // interview. A malformed body is a client error whether or not this server
    // records, and turning it into "you did not consent" sends the candidate
    // looking for a checkbox they already ticked.
    let mut request = if body.is_empty() {
        json!({})
    } else if let Ok(request) = serde_json::from_slice::<Value>(&body) {
        request
    } else {
        return error_response(StatusCode::BAD_REQUEST, "Session request must be JSON.");
    };
    if let Err(error) = validate_interviewer_selections(&request) {
        return error_response(StatusCode::BAD_REQUEST, &error);
    }

    let interview = if let Some(owner) = owner.as_ref() {
        match checked_consent(&state, &owner.accounts, &owner.user, &request).await {
            Ok(interview) => interview,
            Err(response) => return response,
        }
    } else {
        // Guests are admitted only when recording is disabled.
        None
    };

    let assignment = if let Some(owner) = owner.as_ref() {
        // An owner was read from a cookie this secret signed.
        let Some(login) = &state.login else {
            return state.accounts_error();
        };
        match super::selection::assign(&request, owner.user.id, &login.session_secret) {
            Ok(assignment) => assignment,
            Err(error) => return error.response(),
        }
    } else {
        // Strict receipts authenticate an account's preceding assignment.
        // Practice guests need neither an account nor a receipt secret.
        match super::selection::strict(&request) {
            Ok(false) => None,
            Ok(true) => {
                return coded_error(
                    StatusCode::UNAUTHORIZED,
                    "strict_login_required",
                    "Sign in to start Strict Interview. Guest interviews use Practice.",
                );
            }
            Err(error) => return error.response(),
        }
    };

    // Strict starts a new attempt even on a server with a pinned development
    // room. Reusing that room would reuse its interviewer and evidence.
    let (room_name, provider) = match reserved_room(&state, assignment.is_some()).await {
        Ok(reserved) => reserved,
        Err(response) => return response,
    };
    let body = if let Some(assignment) = &assignment {
        request["problemId"] = json!(assignment.page);
        serde_json::to_vec(&request).expect("JSON value is serializable")
    } else {
        body.to_vec()
    };
    let identity = generated_candidate_identity();
    let response = match minted_token(&state, provider, body.as_ref(), &room_name, &identity) {
        Ok(response) => response,
        Err(error) => return server_error(&error),
    };

    // Before the dispatcher, so two requests racing on one interview cannot
    // both start an interviewer, and after the token, so a signing failure
    // costs nothing. Spawned as one operation because dropping a request must
    // not cancel the handler after the blocking claim commits but before the
    // matching dispatcher sees it. Dropping a Tokio join handle detaches its
    // task, so this pair finishes even when the browser has gone away.
    let startup = tokio::spawn(claim_and_dispatch(
        state.clone(),
        owner.clone(),
        interview,
        room_name,
        provider.clone(),
        identity,
    ));
    match startup.await {
        Ok(Some(refusal)) => return refusal,
        Ok(None) => {}
        Err(error) => {
            eprintln!("could not finish the consent claim and room dispatch: {error}");
            return server_error("Could not start the interview.");
        }
    }

    let mut body = json!({
        "token": response.token,
        "serverUrl": response.server_url,
        "roomName": response.room_name,
        "guest": owner.is_none(),
        // The same granted length the agent reads from its token metadata.
        "durationMin": response.duration_min
    });
    if let Some(assignment) = assignment {
        body["problemPage"] = json!(assignment.page);
        body["previousAssignment"] = json!(assignment.receipt);
    }
    json_response(StatusCode::OK, body)
}

/// Ends the wait for a start the page gave up on before its candidate joined,
/// so the interviewer slot, the guest slot and the consent claim come back now
/// rather than when the agent's no-show wait runs out.
///
/// The caller proves which start it is ending with the join token
/// `/api/token` gave it, which a guest holds as surely as a signed-in
/// candidate does. The room name alone is not proof: a fixed development room
/// is handed out again and again, and a token from an earlier start in it is
/// still valid for hours. The dispatcher compares the token's identity with
/// the one its start recorded.
///
/// A verified token gets 204 whether or not anything was released. A release
/// that comes too late, twice, or for another start has nothing to undo, and
/// the page does nothing different either way.
pub(crate) async fn release_start_handler(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    // Its own bucket: nothing names the caller before the body is read, and a
    // flood here must not spend the allowance a candidate's next `/api/token`
    // needs.
    let client = client_ip(request.headers(), peer, state.config.trusted_proxy_hops);
    if !state.release_limit.allow(client, Instant::now()) {
        return rate_limited_response("Too many release requests. Wait a minute and try again.");
    }

    let timed_out = "Release request body timed out.";
    let too_large = || StatusCode::PAYLOAD_TOO_LARGE.into_response();
    let body = match read_body_with(
        request.into_body(),
        RELEASE_BODY_BYTES,
        timed_out,
        too_large,
    )
    .await
    {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };
    let request = serde_json::from_slice::<Value>(&body).ok();
    let field = |name: &str| {
        request
            .as_ref()
            .and_then(|request| request.get(name)?.as_str())
            .filter(|value| !value.is_empty())
    };
    let (Some(room_name), Some(token)) = (field("roomName"), field("token")) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Release requests need a room name and a token.",
        );
    };

    let forbidden = || {
        error_response(
            StatusCode::FORBIDDEN,
            "This token cannot release that room.",
        )
    };
    let Some(provider) = state
        .config
        .pool
        .for_room(room_name, &state.config.room_prefix)
    else {
        return forbidden();
    };
    let Ok((granted_room, identity)) = crate::token::livekit_join_from_token(
        &provider.api_key,
        &provider.api_secret,
        token,
        current_epoch_seconds(),
    ) else {
        return forbidden();
    };
    if granted_room != room_name {
        return forbidden();
    }

    if let Some(dispatcher) = &state.dispatcher
        && dispatcher.release_start(room_name, &identity)
    {
        eprintln!("codetrial start_released room={room_name}");
    }
    StatusCode::NO_CONTENT.into_response()
}

pub(crate) async fn observer_token_handler(
    State(state): State<AppState>,
    request: Request<Body>,
) -> Response {
    let user = match signed_in(&state, request.headers()).await {
        Ok(Some(user)) => user,
        Ok(None) => return unauthorized_response(),
        Err(refusal) => return refusal,
    };
    let body = match read_body_or_refuse(request.into_body(), MAX_BODY_BYTES).await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };
    let Some(room_name) = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|body| body.get("roomName")?.as_str().map(str::to_owned))
    else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "Observer requests need a room name.",
        );
    };
    let now = current_epoch_seconds();
    let authorized = state
        .room_authorizations
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .allows(&room_name, user.id, now);
    if !authorized {
        return error_response(
            StatusCode::FORBIDDEN,
            "You are not allowed to observe this room.",
        );
    }
    let Some(provider) = state
        .config
        .pool
        .for_room(&room_name, &state.config.room_prefix)
    else {
        return server_error("Server is missing LiveKit credentials.");
    };
    let identity = format!("{}{}", crate::token::OBSERVER_IDENTITY_PREFIX, suffix(12));
    match livekit_observer_token(
        &provider.api_key,
        &provider.api_secret,
        &identity,
        &room_name,
        now,
    ) {
        Ok(token) => json_response(
            StatusCode::OK,
            json!({ "token": token, "serverUrl": provider.url, "roomName": room_name }),
        ),
        Err(error) => server_error(&error.to_string()),
    }
}

#[cfg(test)]
#[path = "../../tests/unit/web/token.rs"]
mod tests;
