//! LiveKit's RoomService over Twirp, for any caller holding a project's URL,
//! API key and API secret.
//!
//! Split out of `rooms.rs`, where the transport read its credentials from
//! `AgentConfig`. The agent's duplicate handling still goes through it. Room
//! deletion for the web server uses the provider's credentials directly.

use std::time::Duration;

use crate::config::livekit_http_base;
use crate::token::livekit_room_admin_token;

/// The Twirp POST every RoomService caller makes. Only the token and the base
/// differ, and both are strings; the body comes back with the status because a
/// refusal explains itself there and not in the code.
pub(in crate::livekit) async fn post_room_service(
    base: &str,
    token: &str,
    method: &str,
    body: &serde_json::Value,
) -> Result<(reqwest::StatusCode, String), Box<dyn std::error::Error + Send + Sync>> {
    let response = crate::http_client()
        .post(format!("{base}/twirp/livekit.RoomService/{method}"))
        .bearer_auth(token)
        .json(body)
        .send()
        .await?;
    let status = response.status();
    Ok((status, response.text().await?))
}

/// How much of a refusal's body an error quotes. A wrong host answers with an
/// HTML page, and the message is logged and handed to callers.
const FAILURE_BODY_LIMIT: usize = 200;

/// The error for a RoomService call that did not succeed: the method, the
/// status and the start of the body, which is where a refusal explains itself.
pub(in crate::livekit) fn room_service_failure(
    method: &str,
    status: reqwest::StatusCode,
    text: &str,
) -> String {
    let quoted = crate::quote::quoted_body(text, FAILURE_BODY_LIMIT);
    format!("LiveKit RoomService {method} failed: {status} {quoted}")
}

/// A room-scoped call under a `roomAdmin` token, answered with LiveKit's parsed
/// reply.
pub(in crate::livekit) async fn livekit_room_service_request(
    url: &str,
    api_key: &str,
    api_secret: &str,
    room_name: &str,
    method: &str,
    body: serde_json::Value,
    now_seconds: u64,
) -> Result<serde_json::Value, Box<dyn std::error::Error + Send + Sync>> {
    let token = livekit_room_admin_token(api_key, api_secret, room_name, now_seconds)?;
    call_room_service(url, &token, method, &body).await
}

/// A call under `token` that has to succeed, answered with LiveKit's parsed
/// reply. Any other status is a [`room_service_failure`].
pub(in crate::livekit) async fn call_room_service(
    url: &str,
    token: &str,
    method: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, Box<dyn std::error::Error + Send + Sync>> {
    let (status, text) = post_room_service(&livekit_http_base(url), token, method, body).await?;
    if !status.is_success() {
        return Err(room_service_failure(method, status, &text).into());
    }
    parse_room_service_response(method, &text)
}

/// A call that removes something LiveKit may already have dropped on its
/// own: whether it was still there. A 2xx body still has to be LiveKit's, and
/// any other refusal is a [`room_service_failure`].
pub(in crate::livekit) async fn remove_unless_gone(
    url: &str,
    token: &str,
    method: &str,
    body: serde_json::Value,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    let (status, text) = post_room_service(&livekit_http_base(url), token, method, &body).await?;
    if is_twirp_not_found(status, &text) {
        return Ok(false);
    }
    if !status.is_success() {
        return Err(room_service_failure(method, status, &text).into());
    }
    parse_room_service_response(method, &text).map(|_| true)
}

/// Every RoomService reply is a JSON object. Anything else came from another
/// server on that host, such as a proxy that answers 200 with a page.
pub(in crate::livekit) fn parse_room_service_response(
    method: &str,
    text: &str,
) -> Result<serde_json::Value, Box<dyn std::error::Error + Send + Sync>> {
    serde_json::from_str(text)
        .map(serde_json::Value::Object)
        .map_err(|error| {
            format!("LiveKit RoomService {method} returned invalid JSON: {error}").into()
        })
}

/// Deletes a room, which disconnects everyone still in it.
///
/// A room that is already gone counts as deleted: cleanup runs after the fact,
/// and LiveKit drops an empty room on its own, so losing that race is the
/// ordinary case.
pub(crate) async fn delete_room(
    url: &str,
    api_key: &str,
    api_secret: &str,
    room_name: &str,
    now_seconds: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let token = crate::token::livekit_room_create_token(api_key, api_secret, now_seconds)?;
    let body = serde_json::json!({ "room": room_name });
    remove_unless_gone(url, &token, "DeleteRoom", body)
        .await
        .map(|_| ())
}

/// How hard a production room's creation is tried before the interview starts
/// without it. The candidate is waiting on this call, so the bound is a few
/// seconds in all rather than the HTTP client's thirty.
#[derive(Clone, Copy)]
pub(in crate::livekit) struct RoomCreatePolicy {
    pub(in crate::livekit) attempts: u32,
    pub(in crate::livekit) attempt_timeout: Duration,
    pub(in crate::livekit) backoff: Duration,
}

pub(in crate::livekit) const ROOM_CREATE_POLICY: RoomCreatePolicy = RoomCreatePolicy {
    attempts: 2,
    attempt_timeout: Duration::from_secs(3),
    backoff: Duration::from_millis(250),
};

/// The `CreateRoom` body for an interview room.
///
/// LiveKit closes a room `departure_timeout` seconds after its last
/// non-agent participant leaves, and the default is 20. The agent is a
/// dependent participant, so an agent alone in the room does not hold it open:
/// a candidate gone for half a minute used to end the interview with no report
/// long before the absence limit. The timeout is derived from that limit plus
/// one watch tick and a margin so the product's own rule decides, not
/// LiveKit's default. `empty_timeout` is how long a room nobody ever joined
/// survives: the agent's own wait for a candidate plus a margin, so the agent's
/// no-show path fires first.
pub(in crate::livekit) fn interview_room_request(room_name: &str) -> serde_json::Value {
    serde_json::json!({
        "name": room_name,
        "empty_timeout": crate::livekit::interview_room_empty_timeout_secs(),
        "departure_timeout": crate::livekit::interview_room_departure_timeout_secs(),
    })
}

/// Creates the interview room with its timeouts before anyone joins it.
///
/// LiveKit answers a create for a room that exists with that room, unchanged,
/// so a repeat is a success; an explicit `already_exists` or 409 from a server
/// that reports it instead counts the same. Transport failures, 429 and 5xx
/// are retried within `policy`; any other refusal (a bad credential, a bad
/// request) is returned at once, because a second try would say the same. The
/// error carries the method, status and LiveKit's body, never the token.
pub(in crate::livekit) async fn create_interview_room_with(
    url: &str,
    api_key: &str,
    api_secret: &str,
    room_name: &str,
    now_seconds: u64,
    policy: RoomCreatePolicy,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    create_room_with(
        url,
        api_key,
        api_secret,
        now_seconds,
        interview_room_request(room_name),
        policy,
    )
    .await
}

async fn create_room_with(
    url: &str,
    api_key: &str,
    api_secret: &str,
    now_seconds: u64,
    body: serde_json::Value,
    policy: RoomCreatePolicy,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let token = crate::token::livekit_room_create_token(api_key, api_secret, now_seconds)?;
    let base = livekit_http_base(url);
    let mut last = String::new();
    for attempt in 0..policy.attempts {
        if attempt > 0 {
            tokio::time::sleep(policy.backoff).await;
        }
        let sent = tokio::time::timeout(
            policy.attempt_timeout,
            post_room_service(&base, &token, "CreateRoom", &body),
        )
        .await;
        let (status, text) = match sent {
            Err(_) => {
                last = "LiveKit RoomService CreateRoom timed out".to_string();
                continue;
            }
            Ok(Err(error)) => {
                last = format!("LiveKit RoomService CreateRoom failed: {error}");
                continue;
            }
            Ok(Ok(reply)) => reply,
        };
        if status.is_success() {
            return parse_room_service_response("CreateRoom", &text).map(|_| ());
        }
        if status == reqwest::StatusCode::CONFLICT || twirp_code_is(&text, "already_exists") {
            return Ok(());
        }
        last = room_service_failure("CreateRoom", status, &text);
        if status != reqwest::StatusCode::TOO_MANY_REQUESTS && !status.is_server_error() {
            break;
        }
    }
    Err(last.into())
}

/// [`create_interview_room_with`] under the production policy.
pub(crate) async fn create_interview_room(
    url: &str,
    api_key: &str,
    api_secret: &str,
    room_name: &str,
    now_seconds: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    create_interview_room_with(
        url,
        api_key,
        api_secret,
        room_name,
        now_seconds,
        ROOM_CREATE_POLICY,
    )
    .await
}

/// Reserves room capacity for the host, partner and a publish-disabled
/// observer.
/// The empty timeout covers the waiting lobby; departure allows the configured
/// reconnect grace plus a thirty-second cleanup margin.
pub(crate) async fn create_peer_waiting_room(
    url: &str,
    api_key: &str,
    api_secret: &str,
    room_name: &str,
    now_seconds: u64,
    reconnect_grace_seconds: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    create_room_with(
        url,
        api_key,
        api_secret,
        now_seconds,
        serde_json::json!({
            "name": room_name, "empty_timeout": 600,
            "departure_timeout": reconnect_grace_seconds.saturating_add(30),
            "max_participants": 3,
        }),
        ROOM_CREATE_POLICY,
    )
    .await
}

/// Both the status and the Twirp code, because a bare 404 could also be a
/// wrong host or path answering with an HTML page, and that is a failure to
/// report rather than a room or participant to forget.
pub(in crate::livekit) fn is_twirp_not_found(status: reqwest::StatusCode, text: &str) -> bool {
    status == reqwest::StatusCode::NOT_FOUND && twirp_code_is(text, "not_found")
}

/// Whether a Twirp error body carries `code`.
fn twirp_code_is(text: &str, code: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|body| body["code"] == code)
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/room/room_service.rs"]
mod tests;
