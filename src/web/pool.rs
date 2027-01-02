//! Provider pooling: which LiveKit project an interview runs on, and whether
//! that project can still take a connection.
//!
//! `config` decides what the pool *is* (discovery, ordering, resolving a room
//! name back to its project). This module decides what the pool *does* at
//! runtime: it keeps each project's quota verdict fresh in the background, and
//! picks a project that can actually answer when a candidate asks for a token.
//!
//! The probing is automatic on purpose. Learning that a project is spent from a
//! candidate's failed interview is learning it from the worst possible place:
//! LiveKit refuses the socket with 429, which reaches the browser as "could not
//! establish signal connection" and says nothing about quota. A pool that
//! probes at startup and on a timer knows before anyone asks.

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use futures_util::future::join_all;

use crate::config::{Provider, ProviderPool};
use crate::token::{LivekitTokenInput, livekit_token};

use super::{AppState, BackgroundTasks, suffix};

/// How long a project's quota verdict is trusted.
///
/// LiveKit Cloud bills connection minutes against a period, so a project that
/// has run out stays out for the rest of it, and one with room to spare does
/// not fill up inside a minute. Long enough that a burst of interview starts
/// costs one probe, short enough that topping a project up brings it back
/// without a restart.
const PROVIDER_QUOTA_TTL: Duration = Duration::from_secs(60);

/// How long the probe itself may take, which is not the shared client's
/// 30-second backstop.
///
/// This runs while a candidate waits on `/api/token`, and its answer is only an
/// optimization: a project that does not reply promptly is treated as available
/// and tried, which is what would have happened without any probe at all.
/// Waiting half a minute to learn something optional is the worse trade.
const PROVIDER_QUOTA_PROBE_TIMEOUT: Duration = Duration::from_secs(1);

/// Whether a verdict of this age may still be answered from cache.
///
/// A function taking a `Duration` rather than the comparison inline, so the
/// boundary can be stated. Inline it needed an `Instant` exactly
/// `PROVIDER_QUOTA_TTL` old, which a monotonic clock cannot be asked for: time
/// passes between constructing one and reading it, so `<` and `<=` behaved
/// identically for every input a test could build and the difference between
/// them was unfalsifiable. A `Duration` is exact.
fn is_fresh(age: Duration) -> bool {
    age < PROVIDER_QUOTA_TTL
}

/// How often the background refresher re-probes every project.
///
/// Derived from the TTL rather than written beside it, because the relation is
/// the design: a verdict has to be replaced before it can expire or
/// `verdict_for` starts paying for an HTTP probe on the request path
/// again, which is the cost the refresher exists to remove. Two independent
/// constants held in step by a comment would let someone halve the TTL for a
/// faster recovery and silently put that probe back, with no test failing.
const PROVIDER_QUOTA_REFRESH: Duration = Duration::from_secs(PROVIDER_QUOTA_TTL.as_secs() / 2);

/// What a project last said about its own quota.
///
/// In rising order of what speaks for the pool when several projects are down
/// at once. A refused credential is an account to fix and a spent quota is
/// minutes to buy, so the refusal is the more actionable thing to say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum ProviderVerdict {
    Available,

    /// The probe got no answer, or this status, which settles nothing. Still
    /// admitted: only the operator's log tells it apart from `Available`.
    Unconfirmed(Option<StatusCode>),
    OutOfMinutes,
    CredentialRefused(StatusCode),
}

impl ProviderVerdict {
    pub(crate) fn is_available(self) -> bool {
        matches!(self, Self::Available | Self::Unconfirmed(_))
    }

    /// The API code a caller reports when this verdict is why an interview
    /// cannot start. Here rather than at the consumer: a new variant that
    /// forgets this match fails to compile, where an `any(matches!(..))` at
    /// the caller would have gone on reporting a spent quota for it.
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Available | Self::Unconfirmed(_) | Self::OutOfMinutes => {
                "livekit_quota_exhausted"
            }
            Self::CredentialRefused(_) => "livekit_provider_credential_refused",
        }
    }

    /// The verdict a caller should report for a whole pool.
    pub(crate) fn worst(verdicts: impl IntoIterator<Item = ProviderVerdict>) -> ProviderVerdict {
        verdicts.into_iter().max().unwrap_or(Self::OutOfMinutes)
    }

    pub(crate) fn description(self) -> String {
        match self {
            Self::Available => "available".to_string(),
            Self::Unconfirmed(None) => "no answer".to_string(),
            Self::Unconfirmed(Some(status)) => {
                format!("unexpected answer ({})", status.as_u16())
            }
            Self::OutOfMinutes => "out of connection minutes".to_string(),
            Self::CredentialRefused(status) => {
                format!("credential refused ({})", status.as_u16())
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct ProviderQuota {
    /// Each verdict with when it was asked for, which is what orders two
    /// probes of one project: the slower may answer last and know less.
    cache: Arc<Mutex<HashMap<String, (ProviderVerdict, Instant)>>>,
    /// Whether a verdict is worth an HTTP probe at all.
    ///
    /// Held here rather than checked by each caller: a deployment that does not
    /// probe still asks for verdicts, and a caller that forgot the check would
    /// pay a timeout per request and refuse a project the probe cannot reach.
    /// One place decides, so a later reader of a verdict inherits the answer.
    probe: bool,
}

impl ProviderQuota {
    pub(crate) fn new(probe: bool) -> Self {
        Self {
            cache: Arc::default(),
            probe,
        }
    }

    /// From cache where the last answer is recent enough, from the project
    /// itself otherwise. `Available` without asking where probing is off.
    pub(crate) async fn verdict_for(&self, provider: &Provider) -> ProviderVerdict {
        self.verdict_for_at(provider, Instant::now()).await
    }

    async fn verdict_for_at(&self, provider: &Provider, now: Instant) -> ProviderVerdict {
        if !self.probe {
            return ProviderVerdict::Available;
        }
        {
            let cache = self.cache.lock().unwrap_or_else(|error| error.into_inner());
            if let Some((verdict, asked)) = cache.get(&provider.id)
                && is_fresh(now.duration_since(*asked))
            {
                return *verdict;
            }
        }
        self.probe_at(provider, now).await
    }

    /// Asks the project at `asked` and returns the verdict the cache holds
    /// afterwards: this one, unless a probe that set out later has already
    /// answered.
    async fn probe_at(&self, provider: &Provider, asked: Instant) -> ProviderVerdict {
        let verdict = probe_verdict(provider).await;
        let mut cache = self.cache.lock().unwrap_or_else(|error| error.into_inner());
        let entry = cache.entry(provider.id.clone()).or_insert((verdict, asked));
        if entry.1 <= asked {
            *entry = (verdict, asked);
        }
        entry.0
    }

    /// Probes every project at once and replaces the cached verdicts.
    ///
    /// Concurrent rather than sequential: the probes are independent, and a
    /// nine-project pool run in series would take nine timeouts to finish where
    /// one is enough. Returns every verdict in pool order for the caller to
    /// report.
    pub(crate) async fn refresh_all(&self, pool: &ProviderPool) -> Vec<(String, ProviderVerdict)> {
        let asked = Instant::now();
        join_all(pool.providers.iter().map(|provider| async move {
            (provider.id.clone(), self.probe_at(provider, asked).await)
        }))
        .await
    }
}

/// Whether a project still has connection minutes.
///
/// `/rtc/validate` answers this without opening a socket, creating a room or
/// spending a minute of the quota it is asking about: 200 where the project has
/// room, 429 where it does not. The room management API is not a substitute --
/// it answers 200 on an exhausted project, because the limit is on media
/// connections rather than on the Twirp surface.
///
/// A 401 or 403 takes a project out as well: the credential cannot mint a room
/// token either. Other probe failures say nothing about availability, so they
/// are `Unconfirmed`: a brief network outage does not refuse an interview that
/// could still work.
async fn probe_verdict(provider: &Provider) -> ProviderVerdict {
    let Some(origin) = super::policy::livekit_http_origin(&provider.url) else {
        return ProviderVerdict::Unconfirmed(None);
    };
    let Ok(token) = livekit_token(LivekitTokenInput {
        api_key: &provider.api_key,
        api_secret: &provider.api_secret,
        name: "quota-probe",
        identity: "quota-probe",
        room: "quota-probe",
        metadata: "",
        now_seconds: crate::current_epoch_seconds(),
        agent: false,
    }) else {
        return ProviderVerdict::Unconfirmed(None);
    };
    let response = crate::no_redirect_http_client()
        .get(format!("{origin}/rtc/validate"))
        .bearer_auth(token)
        .timeout(PROVIDER_QUOTA_PROBE_TIMEOUT)
        .send()
        .await;
    match response.map(|response| response.status()) {
        Ok(StatusCode::TOO_MANY_REQUESTS) => ProviderVerdict::OutOfMinutes,
        Ok(status @ (StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)) => {
            ProviderVerdict::CredentialRefused(status)
        }
        Ok(status) if status.is_success() => ProviderVerdict::Available,
        other => ProviderVerdict::Unconfirmed(other.ok()),
    }
}

/// Which project this interview runs on, skipping any unavailable project.
pub(crate) enum ProviderChoice<'a> {
    Ready(String, &'a crate::config::Provider),
    NoneConfigured,
    AllUnavailable(Vec<(String, ProviderVerdict)>),
}

/// Round-robin as before, but an unavailable project is passed over rather than
/// handed to the candidate.
///
/// The counter advances per attempt, not per request, so a dead project does
/// not pin every later interview to the one after it.
/// `require_fresh_room` bypasses the pinned development room so a new attempt
/// cannot reuse its existing interviewer and evidence.
pub(crate) async fn room_and_available_provider(
    state: &AppState,
    require_fresh_room: bool,
) -> ProviderChoice<'_> {
    // A pinned development room names the project it belongs to, so it is
    // preferred while that project can still take a connection, and only while.
    // A pin whose project is out of minutes is a room nobody can join: the
    // token mints, the browser opens the socket, and LiveKit answers 429, which
    // reaches the candidate as "could not establish signal connection" with
    // nothing on this side saying why.
    //
    // Resolved straight from the pool rather than through the rotation: the pin
    // is the room name, so nothing here rotates and no counter is spent on it.
    // Spending one anyway would advance the rotation on every pinned request,
    // which is the opposite of what a pin is for.
    if !require_fresh_room
        && !state.config.production
        && let Some(room_name) = state
            .config
            .fixed_room_name
            .as_deref()
            .filter(|name| !name.is_empty())
    {
        let Some(provider) = state
            .config
            .pool
            .for_room(room_name, &state.config.room_prefix)
        else {
            return ProviderChoice::NoneConfigured;
        };
        let verdict = state.provider_quota.verdict_for(provider).await;
        if verdict.is_available() {
            return ProviderChoice::Ready(room_name.to_string(), provider);
        }
        eprintln!(
            "livekit provider {} owns pinned room {room_name} but is {}; falling back to the pool",
            provider.id,
            verdict.description(),
        );
    }

    if state.config.pool.providers.is_empty() {
        return ProviderChoice::NoneConfigured;
    }
    match rotate_to_available(state).await {
        Ok((room_name, provider)) => ProviderChoice::Ready(room_name, provider),
        Err(unavailable) => ProviderChoice::AllUnavailable(unavailable),
    }
}

/// The next pool provider in rotation whose quota still admits a room, with a
/// fresh room name on it, or every provider tried and why each was passed over.
pub(crate) async fn rotate_to_available(
    state: &AppState,
) -> Result<(String, &crate::config::Provider), Vec<(String, ProviderVerdict)>> {
    let mut unavailable = Vec::new();
    let mut untried: Vec<usize> = (0..state.config.pool.providers.len()).collect();
    while !untried.is_empty() {
        // Bumped per attempt rather than once per request: adding the attempt
        // number to one shared value locally would leave the next request
        // starting at the exhausted project again, so the project immediately
        // after a dead one absorbs its share as well as its own.
        let counter = state.provider_counter.fetch_add(1, Ordering::Relaxed);

        // The counter is shared, so another request can take the turn this one
        // expected next. The project tried is the first in rotation this
        // request has not asked, or it would ask one twice and miss another.
        let turn = counter % state.config.pool.providers.len();
        let next = untried.partition_point(|index| *index < turn) % untried.len();
        let index = untried.remove(next);

        // A fresh rotation name, never the pinned one: falling back off an
        // exhausted pin has to drop the pinned name along with the project. The
        // room name is the only thing a separately launched `codetrial
        // run-livekit ROOM` resolves the project from, so keeping
        // `interview-local` while minting credentials for another project is
        // exactly how the candidate and the agent end up in different ones.
        let provider = &state.config.pool.providers[index];
        let verdict = state.provider_quota.verdict_for(provider).await;
        if verdict.is_available() {
            return Ok((fresh_room(&state.config.room_prefix, provider), provider));
        }
        unavailable.push((provider.id.clone(), verdict));

        // Deliberately silent. This fires exactly when the pool already knows
        // the project is unavailable, so the refresher's `livekit quota:` line
        // has reported its cause already. Repeating it per interview would bury
        // the operator's one useful transition: every project unavailable.
    }
    Err(unavailable)
}

/// Writes the chosen provider's id into the room name, because the agent
/// process is launched separately and the room name is the only thing it is
/// handed. Recomputing the choice on the other side, from a pool assembled by a
/// second directory scan, is how a candidate ends up holding a token for one
/// LiveKit project while the agent waits in another.
///
/// The primary contributes no segment, so a single-provider deployment keeps
/// the `<prefix>-<suffix>` room names it already has. Comparing exactly is
/// sound only because `is_provider_id` reserves the word case-insensitively
/// upstream, so no provider spelled `Primary` can reach this line. The
/// asymmetry is load-bearing: do not "fix" one of the two comparisons on its
/// own.
fn fresh_room(prefix: &str, provider: &crate::config::Provider) -> String {
    let suffix = suffix(8);
    if provider.id == crate::config::PRIMARY_PROVIDER_ID {
        format!("{prefix}-{suffix}")
    } else {
        format!("{prefix}-{}-{suffix}", provider.id)
    }
}

/// Projects are named individually rather than counted. "8 of 9 available"
/// tells an operator to go looking; naming each unavailable project and why
/// tells them whether to top an account up or replace its credential.
pub(crate) fn unavailable_projects(verdicts: &[(String, ProviderVerdict)]) -> Vec<String> {
    verdicts
        .iter()
        .filter(|(_, verdict)| !verdict.is_available())
        .map(|(id, verdict)| format!("{id}: {}", verdict.description()))
        .collect()
}

/// The projects whose last probe settled nothing, which are still admitted.
fn unconfirmed_projects(verdicts: &[(String, ProviderVerdict)]) -> Vec<String> {
    verdicts
        .iter()
        .filter(|(_, verdict)| matches!(verdict, ProviderVerdict::Unconfirmed(_)))
        .map(|(id, verdict)| format!("{id}: {}", verdict.description()))
        .collect()
}

/// Names the setting to check, because the next sign of a wrong `LIVEKIT_URL`
/// is an interview that fails to connect.
fn unconfirmed_note(unconfirmed: &[String]) -> String {
    format!(
        "could not confirm {}; interviews will still be tried, \
         so check LIVEKIT_URL and the network if they fail",
        unconfirmed.join(", ")
    )
}

fn with_unconfirmed(line: String, unconfirmed: &[String]) -> String {
    if unconfirmed.is_empty() {
        return line;
    }
    format!("{line}; {}", unconfirmed_note(unconfirmed))
}

/// What the startup probe says it found.
///
/// A string rather than an `eprintln!` in each arm, because the arms are the
/// part worth checking and a branch that only prints is a branch no test can
/// reach. The caller prints it.
fn pool_health_line(verdicts: &[(String, ProviderVerdict)], total: usize) -> String {
    let unavailable = unavailable_projects(verdicts);
    let unconfirmed = unconfirmed_projects(verdicts);
    match (unavailable.len(), unconfirmed.len()) {
        (0, 0) => format!("livekit quota: all {total} project(s) can take connections"),
        (0, _) => format!("livekit quota: {}", unconfirmed_note(&unconfirmed)),
        (count, _) if count == total => format!(
            "livekit quota: every project is unavailable ({}); interviews will be refused until one recovers",
            unavailable.join(", ")
        ),
        (count, unanswered) => {
            let line = format!(
                "livekit quota: {} of {total} project(s) available; unavailable: {}",
                total - count - unanswered,
                unavailable.join(", ")
            );
            with_unconfirmed(line, &unconfirmed)
        }
    }
}

/// The line for a change in verdicts, or `None` when nothing moved.
///
/// Only the change is worth printing. Repeating the same verdict every thirty
/// seconds is how a log stops being read, and the startup line already said
/// what the steady state is. A project that was admitted and now goes
/// unconfirmed is no change either: it is still tried, and a line for every
/// network blip would bury the ones that matter.
fn quota_change_line(
    previous: &[(String, ProviderVerdict)],
    current: &[(String, ProviderVerdict)],
) -> Option<String> {
    let unavailable = unavailable_projects(current);
    let unconfirmed = unconfirmed_projects(current);
    let moved = unavailable != unavailable_projects(previous);
    if !unavailable.is_empty() {
        let line = format!("livekit quota: now unavailable: {}", unavailable.join(", "));
        return moved.then(|| with_unconfirmed(line, &unconfirmed));
    }
    if !unconfirmed.is_empty() {
        let line = "livekit quota: none now unavailable".to_string();
        return moved.then(|| with_unconfirmed(line, &unconfirmed));
    }
    (moved || !unconfirmed_projects(previous).is_empty())
        .then(|| "livekit quota: every project can take connections now".to_string())
}

/// Probes the pool once and says what it found.
///
/// The refresher's first action rather than a step before the listener binds:
/// an operator learns the same thing either way, and blocking startup on one
/// probe per project would make a slow network delay the server rather than
/// just the answer.
async fn report_pool_health(
    quota: &ProviderQuota,
    pool: &ProviderPool,
) -> Vec<(String, ProviderVerdict)> {
    let verdicts = quota.refresh_all(pool).await;
    eprintln!("{}", pool_health_line(&verdicts, pool.providers.len()));
    verdicts
}

/// Keeps every project's verdict fresh for as long as the server runs.
///
/// Without a runtime to spawn on the cache merely stays cold, which costs an
/// inline probe on the first request per project: what happened before this
/// existed.
pub(crate) fn spawn_provider_quota_refresher(
    quota: ProviderQuota,
    pool: ProviderPool,
) -> BackgroundTasks {
    let mut tasks = BackgroundTasks::default();

    // The same switch `verdict_for` reads, so a server that does not probe
    // starts no timer either, and no caller has to check it first.
    if !quota.probe || pool.providers.is_empty() {
        return tasks;
    }
    tasks.push("refresh provider quotas", async move {
        // The first pass runs immediately and says what it found, so the
        // startup log carries the pool's actual state. Held by the task rather
        // than by `ProviderQuota`, because it is the reporting state of this
        // one loop and not part of what a project last said.
        let mut previous = report_pool_health(&quota, &pool).await;
        loop {
            tokio::time::sleep(PROVIDER_QUOTA_REFRESH).await;

            let verdicts = quota.refresh_all(&pool).await;
            if let Some(line) = quota_change_line(&previous, &verdicts) {
                eprintln!("{line}");
                previous = verdicts;
            }
        }
    });
    tasks
}

#[cfg(test)]
#[path = "../../tests/unit/web/pool.rs"]
mod tests;
