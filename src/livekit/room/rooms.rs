//! The agent's room administration over the LiveKit server API.
//!
//! Named apart from the rest because it talks to LiveKit over HTTP rather than
//! over the room's own event stream; the HTTP itself is `room_service`'s.
//! Everything in it exists for one problem: a previous run of this agent can
//! leave a participant behind, and a second agent in a room answers over the
//! top of the first. `run_room` and `open_session` in the parent call two of
//! these and nothing outside this module calls any of them.
//!
//! Split out of `livekit.rs` along the line its module doc already drew.

use std::time::Duration;

use crate::config::AgentConfig;
use crate::token::livekit_room_admin_token;

use crate::livekit::DUPLICATE_AGENT_ISOLATION_ATTEMPTS;
use crate::livekit::room_service::{
    call_room_service, livekit_room_service_request, remove_unless_gone,
};

/// The whole duplicate check before the greeting, its removal rounds
/// included: twenty rounds of half a second fit, and a stalled management
/// call no longer holds the candidate for the client's thirty seconds.
const DUPLICATE_AGENT_ISOLATION_LIMIT: Duration = Duration::from_secs(15);

/// Leaves this agent the only one in the room, as far as LiveKit lets it.
///
/// Best effort, and bounded by `DUPLICATE_AGENT_ISOLATION_LIMIT`: the
/// candidate has already joined, so a management API that fails or stalls
/// costs a log line, not the start. A failure is the same uncertainty about
/// the room as a duplicate that would not leave, and gets the same answer.
pub(in crate::livekit) async fn isolate_local_agent(
    config: &AgentConfig,
    room_name: &str,
    local_identity: &str,
) {
    let outcome = tokio::time::timeout(
        DUPLICATE_AGENT_ISOLATION_LIMIT,
        remove_duplicate_agents(config, room_name, local_identity),
    )
    .await;
    let failure = match outcome {
        Ok(Ok(())) => return,
        Ok(Err(error)) => error.to_string(),
        Err(_elapsed) => format!("no answer within {DUPLICATE_AGENT_ISOLATION_LIMIT:?}"),
    };
    eprintln!("{}", isolation_failed_line(room_name, &failure));
}

async fn remove_duplicate_agents(
    config: &AgentConfig,
    room_name: &str,
    local_identity: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Every call is signed from the clock as it is then. Isolation runs after
    // the wait for the candidate, which can take up to five minutes, and the
    // credential lives five minutes: a time taken when the interview began
    // would have lapsed by the time the first call is made. A bounded number of
    // removal rounds, then one more look. The last look is what confirms the
    // final removal landed, and writing the budget as the range rather than as
    // a counter is what keeps "one pass more" a property of the shape instead
    // of an arithmetic accident.
    for _ in 0..DUPLICATE_AGENT_ISOLATION_ATTEMPTS {
        let participants =
            list_room_participants(config, room_name, crate::current_epoch_seconds()).await?;
        let duplicate_agents = duplicate_agent_identities(&participants, local_identity);
        if duplicate_agents.is_empty() {
            return Ok(());
        }
        for identity in &duplicate_agents {
            eprintln!("{}", removing_duplicate_line(room_name, identity));
            remove_room_participant(
                config,
                room_name,
                identity,
                crate::current_epoch_seconds(),
                &mut std::io::stderr(),
            )
            .await?;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    let participants =
        list_room_participants(config, room_name, crate::current_epoch_seconds()).await?;
    let duplicate_agents = duplicate_agent_identities(&participants, local_identity);
    if duplicate_agents.is_empty() {
        return Ok(());
    }

    // Loud, not fatal. This used to return Err, and in `serve` an agent error
    // aborts the web task and exits the process, so one stubborn
    // auto-dispatched agent took the whole server down mid-interview. Two
    // interviewers talking over each other is bad; no interviewer, no editor
    // and no report is worse, and the operator can see this line and act on it
    // while the candidate finishes.
    eprintln!("{}", duplicates_remained_line(room_name, &duplicate_agents));
    Ok(())
}

async fn list_room_participants(
    config: &AgentConfig,
    room_name: &str,
    now_seconds: u64,
) -> Result<serde_json::Value, Box<dyn std::error::Error + Send + Sync>> {
    livekit_room_service_request(
        &config.livekit_url,
        &config.livekit_api_key,
        &config.livekit_api_secret,
        room_name,
        "ListParticipants",
        serde_json::json!({ "room": room_name }),
        now_seconds,
    )
    .await
}

/// A removal that finds nothing to remove has achieved what it was asked to do.
///
/// This used to propagate the 404 and kill the interview. The duplicate agents
/// being evicted here are the ones that leave on their own, so losing the race
/// with them is the common case, not the exceptional one: the agent greeted the
/// candidate, tried to evict a participant that had already gone, took the
/// `not_found` as fatal, and exited. The candidate was left in a room with no
/// interviewer, talking to nobody, with the status pill correctly reading
/// "Waiting" and nothing on screen explaining why.
async fn remove_room_participant(
    config: &AgentConfig,
    room_name: &str,
    identity: &str,
    now_seconds: u64,
    output: &mut (impl std::io::Write + Send),
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let token = livekit_room_admin_token(
        &config.livekit_api_key,
        &config.livekit_api_secret,
        room_name,
        now_seconds,
    )?;
    let body = serde_json::json!({ "room": room_name, "identity": identity });
    if !remove_unless_gone(&config.livekit_url, &token, "RemoveParticipant", body).await? {
        writeln!(output, "{}", participant_gone_line(room_name, identity))
            .expect("failed to write the departed participant line");
    }
    Ok(())
}

/// Removes every interviewer observer still in `room_name` and returns how
/// many it found.
///
/// A pinned room passes from one interview to the next, and an observer who
/// joined the interview before stays connected through the change of owner:
/// ending their grant only stops them minting another seat. One that left
/// between the listing and its removal is not an error, and one that could not
/// be removed does not keep the rest in the room: every one is tried, and the
/// first failure is what is returned.
pub(crate) async fn remove_observers(
    provider: &crate::config::Provider,
    room_name: &str,
    now_seconds: u64,
) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
    let participants = livekit_room_service_request(
        &provider.url,
        &provider.api_key,
        &provider.api_secret,
        room_name,
        "ListParticipants",
        serde_json::json!({ "room": room_name }),
        now_seconds,
    )
    .await?;
    let observers = observer_identities(&participants);
    if observers.is_empty() {
        return Ok(0);
    }
    let token = livekit_room_admin_token(
        &provider.api_key,
        &provider.api_secret,
        room_name,
        now_seconds,
    )?;
    let mut first_failure = None;
    for identity in &observers {
        let body = serde_json::json!({ "room": room_name, "identity": identity });
        if let Err(error) =
            remove_unless_gone(&provider.url, &token, "RemoveParticipant", body).await
        {
            first_failure.get_or_insert(error);
        }
    }
    first_failure.map_or(Ok(observers.len()), Err)
}

fn observer_identities(participants: &serde_json::Value) -> Vec<&str> {
    participants
        .get("participants")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|participant| participant.get("identity")?.as_str())
        .filter(|identity| identity.starts_with(crate::token::OBSERVER_IDENTITY_PREFIX))
        .collect()
}

/// Why a credential check did not pass, kept apart because only one of the two
/// says anything about the credentials.
#[derive(Debug)]
pub(crate) enum CredentialCheckError {
    /// The request failed before a usable reply, and this is what stopped it.
    NotTested(String),
    /// Something replied, and not as LiveKit does to a credential it accepts.
    Refused(String),
}

/// Proves credentials like `check-gemini` proves a Google key: the server
/// must accept a signed request. `ListRooms` needs no room to exist.
pub(crate) async fn validate_livekit_credentials(
    url: &str,
    api_key: &str,
    api_secret: &str,
    now_seconds: u64,
) -> Result<(), CredentialCheckError> {
    let token = crate::token::livekit_room_list_token(api_key, api_secret, now_seconds)
        .map_err(|error| CredentialCheckError::Refused(error.to_string()))?;

    // A refusal carries LiveKit's own account of it, bounded: the Setup form is
    // the one place a reader can act on it, and the form is one line.
    let reply = call_room_service(url, &token, "ListRooms", &serde_json::json!({}))
        .await
        .map_err(|error| {
            // `is_builder` is a URL that `validate_livekit_url` lets through
            // and `reqwest` cannot parse, such as an IPv4 octet over 255, and
            // `is_redirect` a loop that led to no answer. A failure while
            // reading the body comes after a status, so it is a reply.
            match error.downcast_ref::<reqwest::Error>() {
                Some(sent) if sent.is_request() || sent.is_builder() || sent.is_redirect() => {
                    CredentialCheckError::NotTested(innermost_cause(sent))
                }
                _ => CredentialCheckError::Refused(error.to_string()),
            }
        })?;

    // A project with no rooms may leave the list out.
    if reply["rooms"].is_array() || reply == serde_json::json!({}) {
        Ok(())
    } else {
        Err(CredentialCheckError::Refused(
            "LiveKit RoomService ListRooms returned no room list".to_string(),
        ))
    }
}

/// The bottom of an error chain. `reqwest` prints "error sending request"
/// whatever went wrong and leaves the reason, such as a failed name lookup or a
/// refused certificate, to its sources.
fn innermost_cause(error: &dyn std::error::Error) -> String {
    let mut cause = error;
    while let Some(source) = cause.source() {
        cause = source;
    }
    cause.to_string()
}

fn duplicate_agent_identities(
    participants: &serde_json::Value,
    local_identity: &str,
) -> Vec<String> {
    participants
        .get("participants")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter(|participant| is_agent_participant(participant))
        .filter_map(|participant| {
            participant
                .get("identity")
                .and_then(serde_json::Value::as_str)
        })
        .filter(|identity| *identity != local_identity)
        .map(ToString::to_string)
        .collect()
}

fn is_agent_participant(participant: &serde_json::Value) -> bool {
    participant
        .pointer("/permission/agent")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
        || participant
            .get("kind")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|kind| kind == "AGENT")
}

/// The lines on the removal path below say which room they are for, since one
/// process hosts several and the removals run from tasks of their own.
fn removing_duplicate_line(room_name: &str, identity: &str) -> String {
    format!("removing duplicate LiveKit agent participant room={room_name} identity={identity}")
}

fn participant_gone_line(room_name: &str, identity: &str) -> String {
    format!("duplicate LiveKit agent participant already gone room={room_name} identity={identity}")
}

fn duplicates_remained_line(room_name: &str, identities: &[String]) -> String {
    format!(
        "WARNING: duplicate LiveKit agent participants remained after \
         {DUPLICATE_AGENT_ISOLATION_ATTEMPTS} attempts, continuing anyway: \
         room={room_name} {identities:?}"
    )
}

/// Says which room the duplicate check gave up on, and why.
fn isolation_failed_line(room_name: &str, error: &str) -> String {
    format!(
        "WARNING: checking for duplicate LiveKit agents failed room={room_name} ({error}); \
         continuing the interview"
    )
}

/// Says which room a late duplicate is being removed from.
fn eviction_line(room_name: &str, identity: &str) -> String {
    format!(
        "removing late duplicate LiveKit agent participant room={room_name} identity={identity}"
    )
}

/// Says which room a failed removal was for, since it is written from a task
/// that outlives the loop arm that knew.
fn eviction_failure_line(room_name: &str, error: &str) -> String {
    format!(
        "removing the duplicate agent failed room={room_name} ({error}); continuing the interview"
    )
}

/// A second agent in the room would answer over the top of this one, so the
/// late joiner is removed rather than tolerated.
pub(in crate::livekit) async fn evict_duplicate_agent(
    config: &AgentConfig,
    room_name: &str,
    identity: &str,
    now_seconds: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    eprintln!("{}", eviction_line(room_name, identity));
    remove_room_participant(
        config,
        room_name,
        identity,
        now_seconds,
        &mut std::io::stderr(),
    )
    .await
}

/// Evicts a duplicate agent from a task of its own. The room loop calls this
/// and must not wait on it: the call to LiveKit has a client timeout of thirty
/// seconds, and the loop drains the model's audio and fires the hard deadline.
/// Best effort, as it was inline: a duplicate left in place costs some
/// confusion in the room, while ending the loop over it cost the report.
///
/// Detached on purpose, unlike a side call: it makes one request that its own
/// client timeout ends within thirty seconds, writes at most one log line and
/// holds the cloned config only for that time, so an interview that ends under
/// it leaves nothing running that nothing else bounds.
pub(in crate::livekit) fn spawn_duplicate_eviction(
    config: &AgentConfig,
    room_name: &str,
    identity: String,
) {
    let config = config.clone();
    let room_name = room_name.to_owned();

    // Signed from the clock now: the credential lives five minutes, and a time
    // taken when the interview began would have lapsed by the time a duplicate
    // joins.
    let now_seconds = crate::current_epoch_seconds();
    tokio::spawn(async move {
        if let Err(error) = evict_duplicate_agent(&config, &room_name, &identity, now_seconds).await
        {
            eprintln!("{}", eviction_failure_line(&room_name, &error.to_string()));
        }
    });
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/room/rooms.rs"]
mod tests;
