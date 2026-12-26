use std::collections::HashMap;
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::extract::connect_info::IntoMakeServiceWithConnectInfo;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use ring::rand::SecureRandom;
use serde_json::{Value, json};

use crate::accounts::{Accounts, GitHubLoginConfig, blocking, release_interview_room};

pub use crate::accounts::{ACCOUNT_SCHEMA_VERSION, initialize_account_database};
pub use crate::current_epoch_seconds;

mod assets;
mod auth;
mod consent;
pub(crate) mod defense;
mod documents;
mod interviews;
mod limits;
mod owner;
mod peer;
mod policy;
mod pool;
mod recordings;
mod selection;
mod setup;
mod setup_edit;
mod tasks;
mod token;
mod update;

// Flattened back into one namespace so the split is a file boundary and not an
// API change: every path that named `web::thing` before still does.
pub(crate) use {
    assets::*, auth::*, consent::*, interviews::*, limits::*, policy::*, recordings::*, token::*,
};

// The whole of this module's public surface, named rather than left to fall out
// of whichever items happen to carry `pub`. A glob would re-export a future
// `pub fn` here silently; this way adding one is a deliberate line.
pub use auth::login_config;
pub use documents::DocumentModels;
pub use interviews::{REPLAY_RATE_LIMIT, REPORT_RATE_LIMIT};
use pool::{ProviderQuota, spawn_provider_quota_refresher};
pub use recordings::READ_RATE_LIMIT;

/// Peer-interview requests allowed per member per window, and the heavier
/// snapshot saves.
const PEER_RATE_LIMIT: u32 = 120;
const PEER_SNAPSHOT_RATE_LIMIT: u32 = 30;
pub use setup::{config_from_values, setup_service};
pub use setup_edit::{AfterSave, SetupContext};
pub use token::{TOKEN_RATE_LIMIT, TokenConfig, TokenResponse, token_response};

pub const MAX_BODY_BYTES: usize = 8 * 1024;
/// Ceilings above the largest body validation accepts, counting JSON escapes at
/// six bytes a character: a body validation would accept must not meet a 413.
/// A snapshot holds up to 48 KiB of code and 100 test cases of up to ~16 KiB of
/// text each, about 1.7 MB before escapes.
pub const MAX_PEER_SNAPSHOT_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_PEER_FEEDBACK_BYTES: usize = 256 * 1024;
/// A webhook body is not a session request. `egress_ended` carries the room,
/// the egress request that produced it, and every file result with its own
/// location and byte counts, and a body over the limit is answered `413` and
/// retried forever rather than applied.
pub const MAX_WEBHOOK_BODY_BYTES: usize = 64 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub struct WebServerConfig {
    pub web_dir: PathBuf,
    pub tasks: Option<crate::tasks::access::TaskService>,
    /// Whether `--task-mode` asked for task mode, so a refusal can say whether
    /// to pass it or why the server cannot honor it.
    pub task_mode_requested: bool,
    pub github_client_id: Option<String>,
    pub github_client_secret: Option<String>,
    pub session_secret: Option<String>,
    pub db_path: Option<PathBuf>,
    pub github_oauth_base_url: Option<String>,
    pub github_api_base_url: Option<String>,
    pub room_prefix: String,
    pub fixed_room_name: Option<String>,
    pub production: bool,
    pub compiler_explorer_enabled: bool,
    /// Guest interviews require explicit operator opt-in.
    pub guest_mode_enabled: bool,
    /// `CODETRIAL_DURATION_MIN`: the lobby's preselected length, and the one
    /// a token request that names none gets.
    pub default_duration_min: u32,
    /// Number of trusted reverse proxies in front of this server. Zero, the
    /// default, keys rate limiting on the TCP peer. Anything higher reads the
    /// client from `X-Forwarded-For`, which is only safe once every request is
    /// known to pass through that many proxies you control.
    pub trusted_proxy_hops: u32,
    /// The `Host` values this server answers, compared whole and without case,
    /// or empty to answer any. `CODETRIAL_ALLOWED_HOSTS` sets it.
    ///
    /// A loopback bind keeps the network out, but not a page on another origin:
    /// that page can give its own name a short TTL, repoint it at 127.0.0.1
    /// and then read this server as same origin. The desktop app sets this so
    /// such a page is refused, because it keeps a server on a fixed port for as
    /// long as it is open and its reports sit behind that port. Empty by
    /// default, because a reverse proxy that forwards the public name is an
    /// ordinary deployment and would otherwise be refused.
    pub allowed_hosts: Vec<String>,
    /// Production recording, or `None` when it is off, which is every
    /// deployment that has not provisioned the resources in
    /// `docs/recording-contract.md`.
    pub recording: Option<crate::config::RecordingConfig>,
    /// Peer practice is opt-in and requires verified GitHub accounts.
    pub peer: Option<crate::config::PeerConfig>,
    pub peer_observer: Option<crate::gemini::PeerObserverConfig>,
    /// Every LiveKit project this server can hand a candidate to, primary
    /// first. The single source: the primary used to be stored here and again
    /// in three flat fields, which cost a fallback chain at every read and a
    /// dedup pass over the policy that named it twice. An empty pool means no
    /// LiveKit credentials are configured.
    pub pool: crate::config::ProviderPool,

    /// Whether to probe provider availability and keep its verdict fresh in the
    /// background.
    ///
    /// Opt-in rather than automatic, because `web_router` is also what the
    /// tests build, dozens of times per binary. A timer started there probes a
    /// real LiveKit host on a thirty-second beat for the life of the test
    /// process, which is both live egress from a unit test and work nothing
    /// asked for. The binaries set it; a test enables it only when it is
    /// exercising provider availability and points it at a stub.
    pub probe_provider_quota: bool,

    /// The commit `/api/update` compares against the `latest` release, or
    /// `None` for a server that asks GitHub nothing; see
    /// `config::update_check_commit` for when the binary sets it. Read from the
    /// config rather than from the build, so a test can run the check from a
    /// build no CI made, pointed at a stub through `github_api_base_url`.
    pub update_check_commit: Option<String>,
    /// Whether `/api/token` creates the room on LiveKit, with the interview's
    /// own departure and empty timeouts, before it hands out the token.
    ///
    /// Opt-in for the reason `probe_provider_quota` is: `web_router` is also
    /// what the tests build against placeholder hosts, and a call there would
    /// be live egress from a unit test. The binaries set it.
    pub provision_rooms: bool,
    pub document_models: Option<DocumentModels>,
}

/// Redacting by hand, because the derive printed `session_secret` and
/// `github_client_secret` in full. `Provider` and `RecordingConfig` already
/// redact for exactly this reason, and their comments name this struct as the
/// thing whose `Debug` they are defending against: the two fields it holds
/// itself were the ones nobody checked.
///
/// `session_secret` is the sharper of the two. It signs the session cookie, so
/// a copy in a log is not a credential to steal but the ability to mint any
/// user's session.
///
/// Destructured rather than read through `self`, and written as a full field
/// list rather than a `finish_non_exhaustive`. A `debug_struct` call chain
/// compiles happily whatever it omits, so a field added later would silently
/// stop being printed; the binding below fails to compile until someone decides
/// in this function whether the new field is a secret.
impl fmt::Debug for WebServerConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            web_dir,
            tasks,
            task_mode_requested,
            github_client_id,
            github_client_secret,
            session_secret,
            db_path,
            github_oauth_base_url,
            github_api_base_url,
            room_prefix,
            fixed_room_name,
            production,
            compiler_explorer_enabled,
            guest_mode_enabled,
            default_duration_min,
            trusted_proxy_hops,
            allowed_hosts,
            recording,
            peer,
            peer_observer,
            pool,
            probe_provider_quota,
            update_check_commit,
            provision_rooms,
            document_models,
        } = self;
        formatter
            .debug_struct("WebServerConfig")
            .field("web_dir", web_dir)
            .field("task_mode", &tasks.is_some())
            .field("task_mode_requested", task_mode_requested)
            .field("github_client_id", github_client_id)
            .field(
                "github_client_secret",
                &github_client_secret.as_ref().map(|_| "<redacted>"),
            )
            .field(
                "session_secret",
                &session_secret.as_ref().map(|_| "<redacted>"),
            )
            .field("db_path", db_path)
            .field("github_oauth_base_url", github_oauth_base_url)
            .field("github_api_base_url", github_api_base_url)
            .field("room_prefix", room_prefix)
            .field("fixed_room_name", fixed_room_name)
            .field("production", production)
            .field("compiler_explorer_enabled", compiler_explorer_enabled)
            .field("guest_mode_enabled", guest_mode_enabled)
            .field("default_duration_min", default_duration_min)
            .field("trusted_proxy_hops", trusted_proxy_hops)
            .field("allowed_hosts", allowed_hosts)
            .field("recording", recording)
            .field("peer", peer)
            .field("peer_observer", peer_observer)
            .field("pool", pool)
            .field("probe_provider_quota", probe_provider_quota)
            .field("update_check_commit", update_check_commit)
            .field("provision_rooms", provision_rooms)
            .field("document_models", &document_models.is_some())
            .finish()
    }
}

/// Cloned per request by axum, so the config sits behind an `Arc`: otherwise
/// every asset fetch deep-copies the LiveKit secret and the web root path.
#[derive(Clone)]
pub(crate) struct AppState {
    config: Arc<WebServerConfig>,
    /// Resolved once here rather than per request. `config.web_dir` is a
    /// relative default, so the shipped binary usually has no such directory
    /// and every asset would otherwise pay a blocking-pool `stat` that cannot
    /// succeed before the embedded store is consulted.
    web_dir_exists: bool,
    /// `None` when this server has no cookie secret and no database, and also
    /// when it has both but the database would not open. Those are different
    /// problems, so `accounts_required()` separates them.
    accounts: Option<Arc<Accounts>>,
    /// What signs a visitor in: the cookie secret and any OAuth app. `None`
    /// when accounts are not configured. Kept beside the database rather than
    /// in it, since no query needs a credential.
    login: Option<Arc<GitHubLoginConfig>>,
    /// Absent in a web-only deployment, where agents are started elsewhere.
    dispatcher: Option<Arc<dyn RoomDispatcher>>,
    /// Change keys, present only for the launch `SetupContext::new` allows.
    setup: Option<Arc<SetupContext>>,
    /// The provider and clock the recording pipeline runs against. `None`
    /// wherever `config.recording` is `None`, which is every deployment that
    /// has not provisioned it.
    recorder: Option<Arc<crate::recording::Recorder>>,
    /// Token requests made by signed-in candidates.
    token_limit: TokenRateLimit,
    /// Anonymous traffic must not spend a signed-in candidate's allowance.
    guest_token_limit: TokenRateLimit,
    document_limit: TokenRateLimit,
    document_slots: Arc<tokio::sync::Semaphore>,
    document_keys: Option<Arc<crate::gemini::GeminiKeys>>,
    /// Releases of abandoned starts. Reachable by guests and signed-in callers
    /// alike, so neither of the buckets above may pay for it.
    release_limit: TokenRateLimit,

    /// Every timer this server started, held only so they stop when it does.
    /// Never read. Why that matters is on `BackgroundTasks`.
    #[expect(dead_code, reason = "held only so the timers stop with the server")]
    background: Arc<BackgroundTasks>,

    // A separate bucket, for the same reason `/api/token` checks the session
    // before spending its own: login is reachable without any credential, so a
    // flood of it must not lock a signed-in candidate out of a token.
    login_limit: TokenRateLimit,

    /// Its own bucket, keyed on the account rather than the address because
    /// `Owner` has already resolved one. Replay ingestion is a stream that runs
    /// for the length of an interview, so sharing the token bucket would have a
    /// candidate's own replay spend the budget their next token needs.
    replay_limit: TokenRateLimit<i64>,
    /// How often one account may save a report, and how many parse at once.
    report_saves: interviews::ReportSaves,

    /// The read side of the same reasoning, and a separate bucket from the
    /// write side so that a candidate mid-interview cannot be locked out of
    /// posting their own replay by a reviewer reading one.
    ///
    /// Every route behind it is already `Owner`-scoped and every answer is
    /// already bounded, by `MAX_REPLAY_EVENTS` and `MAX_REPLAY_BYTES` on a
    /// replay and by the page size on a listing. So this bounds neither the
    /// blast radius of one request nor who may ask: it bounds how often, which
    /// is the one of the three nothing else covered.
    read_limit: TokenRateLimit<i64>,
    peer_limit: TokenRateLimit<i64>,
    peer_snapshot_limit: TokenRateLimit<i64>,
    peer_observers: Arc<peer::observer::PeerObservers>,

    /// Which provider the next room goes to. Relaxed because nothing depends on
    /// the order two concurrent requests observe, only that they observe
    /// different values.
    provider_counter: Arc<AtomicUsize>,
    /// What each project last said about its own connection-minute quota, so a
    /// project that has run out is passed over instead of handed to a candidate
    /// whose browser can only report the refusal as an unexplained socket
    /// error.
    provider_quota: ProviderQuota,
    room_authorizations: Arc<Mutex<token::RoomAuthorizations>>,
    /// What GitHub last said the `latest` release is, shared by every tab
    /// that asks.
    latest_release: update::LatestRelease,
}

/// Opens the connection the server keeps, brings its schema up to date, and
/// reclaims what the last run leaked.
///
/// Fails closed on either database step: `None` means no accounts, which every
/// handler already answers with a 503. It is never downgraded to "no accounts
/// configured here", because that would drop the sign-in gate over a bad path.
/// `initialize_accounts` runs first and the migration retries through lock
/// contention, so reaching a failure arm means something is wrong with the
/// database itself, and saying so once at startup beats one log line per
/// request.
pub(crate) fn open_accounts(db_path: &Path) -> Option<Arc<Accounts>> {
    let accounts = Accounts::open(db_path)
        .inspect_err(|error| {
            eprintln!("account database will not open, refusing account requests: {error}");
        })
        .ok()?;
    accounts
        .initialize_schema()
        .inspect_err(|error| {
            eprintln!("account database will not initialize, refusing account requests: {error}");
        })
        .ok()?;

    // One pass before the server answers anything, because a process that died
    // leaves rows no request will ever touch again. The repeating half is
    // `spawn_session_sweeper`, and this is deliberately not it: `open_accounts`
    // is called from tests and from `web_router`, neither of which is
    // guaranteed a runtime to spawn on, and a schema that opens is worth more
    // than a timer that could not start.
    sweep_sessions_once(&accounts);
    Some(Arc::new(accounts))
}

/// Deletes what has expired, and says what it deleted.
///
/// Best effort, because a transient lock must not disable otherwise healthy
/// account requests. Said out loud either way, because a sweep nobody can see
/// is a database nobody notices growing.
fn sweep_sessions_once(accounts: &Accounts) {
    let now = crate::current_epoch_seconds_i64();
    match crate::accounts::sweep_expired_sessions(accounts, now) {
        Ok((0, 0)) => {}
        Ok((sessions, users)) => {
            eprintln!("swept {sessions} expired session(s) and {users} throwaway account(s)");
        }
        Err(error) => eprintln!("WARNING: session sweep failed: {error}"),
    }
}

/// How often expired sessions are reclaimed. An hour, because the rows are
/// small and the thing being bounded is a deployment's lifetime, not a
/// request's.
const SESSION_SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_hours(1);

/// Background tasks stopped when the server that started them is.
///
/// Held rather than detached. A router is built per test and more than one can
/// share a runtime, so a sweeper nothing aborted went on scanning a database
/// its own server had finished with, and a delivery worker went on uploading
/// from it.
///
/// One type for all of them. This was written out three times -- once for the
/// recording workers, once for the quota refresher, once for the session sweep
/// -- as the same `Drop` over the same handle, so the rule "a server owns its
/// timers" was stated three times and could have been got wrong in three
/// places.
#[derive(Default)]
pub(crate) struct BackgroundTasks(Vec<tokio::task::JoinHandle<()>>);

impl Drop for BackgroundTasks {
    fn drop(&mut self) {
        for handle in self.0.drain(..) {
            handle.abort();
        }
    }
}

impl BackgroundTasks {
    /// Spawns on the current runtime, or says which task it could not start
    /// and carries on.
    ///
    /// Degraded rather than fatal, because `web_router` is public and can be
    /// built outside a runtime: a server whose quota cache is cold, or whose
    /// expired sessions accumulate, still answers every request it is asked.
    /// Said once here rather than in each spawner that calls this.
    pub(crate) fn push(
        &mut self,
        what: &str,
        task: impl std::future::Future<Output = ()> + Send + 'static,
    ) {
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => self.0.push(handle.spawn(task)),
            Err(_) => eprintln!("no runtime to {what} on"),
        }
    }

    /// Takes another set's handles over, leaving it empty so its `Drop` aborts
    /// nothing. What a server holds is one set; what starts them is three
    /// functions that each know their own work.
    pub(crate) fn absorb(&mut self, mut other: Self) {
        self.0.append(&mut other.0);
    }

    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Reclaims expired sessions and the throwaway accounts behind them, for as
/// long as the server runs.
///
/// Returns the timer so the caller owns its lifetime; what it does on each tick
/// is [`sweep_sessions_once`], tested directly against a database in
/// tests/unit/web/setup/setup.rs.
///
/// Every unverified sign-in leaves a session row and a throwaway account row,
/// and nothing else reclaims either. Sweeping once at startup bounded that to
/// one uptime, which is no bound at all on the deployment this is written for:
/// a server that stays up for a month swept in its first second and never
/// again.
pub(crate) fn spawn_session_sweeper(accounts: Arc<Accounts>) -> BackgroundTasks {
    let mut tasks = BackgroundTasks::default();
    tasks.push("sweep expired sessions", async move {
        loop {
            // Sleeps first on purpose. `open_accounts` has already swept by the
            // time this is spawned, and a second pass in the same second would
            // scan a table it just emptied.
            tokio::time::sleep(SESSION_SWEEP_INTERVAL).await;

            // Off the async worker, because rusqlite is synchronous and this
            // one holds a transaction across two deletes. `spawn_blocking`
            // directly rather than `accounts::blocking`, whose `Result` this
            // has nothing to put in: the sweep reports its own failures, and a
            // task that did not finish is already reported by the join.
            let accounts = Arc::clone(&accounts);
            let _ = tokio::task::spawn_blocking(move || sweep_sessions_once(&accounts)).await;
        }
    });
    tasks
}
/// Whether interviews are recorded but no account can be verified, since only
/// GitHub OAuth does that.
fn records_without_oauth(config: &WebServerConfig) -> bool {
    config.recording.is_some() && auth::github_oauth(config).is_none()
}

/// Not public: `/api/token` extracts `ConnectInfo`, so a bare `Router` served
/// without connect info answers every token request with a 500. Callers go
/// through [`web_service`].
pub(crate) fn web_router(
    mut config: WebServerConfig,
    dispatcher: Option<Arc<dyn RoomDispatcher>>,
    recorder: Option<crate::recording::Recorder>,
    setup: Option<Arc<SetupContext>>,
) -> Router {
    if config
        .peer_observer
        .as_ref()
        .is_some_and(|observer| observer.validate_audio_storage(&config.web_dir).is_err())
        && let Some(observer) = &mut config.peer_observer
    {
        observer.audio_dir = None;
        eprintln!("peer audio storage is publicly served or unavailable; refusing audio capture");
    }
    let login = login_config(&config);

    // The binaries refuse to start in this state, because an operator can fix
    // it. This constructor is also public, and an embedder reaching it with the
    // same configuration gets a server that answers 403 to every token request
    // for a reason nothing on the wire explains. Said out loud rather than made
    // fatal: the gate itself is what the recording tests exercise, and a router
    // that panicked here could not be tested at all.
    //
    // Keyed on the OAuth pair itself rather than on `login_config`, which also
    // returns `None` for a missing session secret or database path. That is a
    // different deployment problem with a different answer on the wire, and one
    // warning describing both would be wrong about whichever it did not mean.
    if records_without_oauth(&config) {
        eprintln!(
            "recording is configured without a GitHub OAuth app, so every account is \
             self-declared and /api/token will refuse every interview"
        );
    }
    let accounts = login
        .as_ref()
        .and_then(|login| open_accounts(&login.db_path));
    let mut background = BackgroundTasks::default();
    let recorder = recorder.map(Arc::new);
    if let (Some(accounts), Some(recorder)) = (&accounts, &recorder) {
        background.absorb(spawn_recording_workers(
            Arc::clone(accounts),
            Arc::clone(recorder),
        ));
    }
    if let Some(accounts) = accounts.clone() {
        background.absorb(spawn_session_sweeper(accounts));
    }

    // Built here rather than in the state literal below, because the refresher
    // and the request path have to share one cache: a second `ProviderQuota`
    // would give the background task its own map and leave every token request
    // probing inline exactly as it did before.
    let provider_quota = ProviderQuota::new(config.probe_provider_quota);
    background.absorb(spawn_provider_quota_refresher(
        provider_quota.clone(),
        config.pool.clone(),
    ));
    if config.peer.is_some()
        && let Some(accounts) = &accounts
    {
        background.absorb(peer::spawn_sweeper(
            Arc::clone(accounts),
            config.pool.clone(),
        ));
        background.absorb(peer::observer::spawn_retention(Arc::clone(accounts)));
        peer::fail_interrupted_audio(accounts);
    }
    if let (Some(accounts), Some(dir)) = (
        &accounts,
        config
            .peer_observer
            .as_ref()
            .and_then(|observer| observer.audio_dir.clone()),
    ) {
        background.absorb(peer::spawn_audio_retention(Arc::clone(accounts), dir));
    }
    let router = Router::new()
        .route("/healthz", get(|| async { "ok\n" }))
        .route("/api/token", post(token_handler))
        .route("/api/documents/{kind}", post(documents::read_document))
        .route("/api/token/release", post(release_start_handler))
        .route(
            "/api/task-sets/{set_id}/unlock",
            post(tasks::task_unlock_handler),
        )
        .route(
            "/api/task-sets/{set_id}/tasks/{task_id}",
            get(tasks::task_load_handler),
        )
        .route(
            "/api/task-sets/{set_id}/tasks/{task_id}/attempts",
            post(tasks::task_start_handler),
        )
        .route("/api/observer-token", post(observer_token_handler))
        .route("/api/task-reviews/{room}", get(tasks::task_result_handler))
        .route("/api/defense", get(defense::defense_view_handler))
        .route(
            "/api/defense/predict",
            post(defense::defense_predict_handler),
        )
        .route("/api/defense/begin", post(defense::defense_begin_handler))
        .route("/api/defense/run", post(defense::defense_run_handler))
        .route("/api/defense/models", post(defense::defense_models_handler))
        .route(
            "/api/defense/simulate",
            post(defense::defense_simulate_handler),
        )
        .route("/api/defense/claim", post(defense::defense_claim_handler))
        .route("/api/login", get(login_handler).post(record_login_handler))
        .route("/api/callback", get(callback_handler))
        .route("/api/session", get(session_handler))
        .route("/api/github/device", post(auth::device_start_handler))
        .route("/api/github/device/poll", post(auth::device_poll_handler))
        .route("/api/logout", post(logout_handler))
        .route("/api/update", get(update::update_handler))
        .route("/api/interviews", post(create_interview_handler))
        .route(
            "/api/interviews/{id}/consent",
            delete(withdraw_consent_handler),
        )
        .route(
            "/api/interviews/{id}/recording",
            post(start_recording_handler).get(recording_status_handler),
        )
        .route("/api/interviews/{id}/events", post(replay_events_handler))
        .route(
            crate::recording::WEBHOOK_ROUTE,
            post(recording_webhook_handler),
        )
        .route(
            crate::recording::REPLAY_ROUTE,
            get(recording_replay_handler),
        )
        .route("/api/recordings", get(list_recordings_handler))
        .route("/api/recordings/{id}", get(recording_handler))
        .route("/api/recordings/{id}/events", get(recording_events_handler))
        .route("/runtime-config.js", get(runtime_config_handler))
        .route("/setup", get(setup_edit::page_handler))
        .route(
            "/api/setup",
            get(setup_edit::summary_handler).post(setup_edit::save_handler),
        )
        .route(
            "/api/reports",
            get(list_reports_handler)
                .post(save_report_handler)
                .delete(delete_reports_handler),
        )
        .route("/api/reports/{id}", delete(delete_report_handler))
        .fallback(web_static_handler);

    let router = if config.peer.is_some() {
        router.merge(peer::routes())
    } else {
        router
    };

    let router = router.layer(axum::middleware::from_fn_with_state(
        security_header_state(&config),
        security_headers,
    ));

    // Only when there is a list, so a deployment that names no host pays
    // nothing per request for a check that would pass everything.
    let router = if config.allowed_hosts.is_empty() {
        router
    } else {
        router.layer(axum::middleware::from_fn_with_state(
            Arc::new(config.allowed_hosts.clone()),
            allowed_host,
        ))
    };

    router
        // Outermost, so it sees the finished response whatever produced it.
        // Most of `web/` is wasm, and shipping it verbatim is the one cost a
        // candidate pays before the timer is useful to them.
        //
        // This used to carve out `model/gltf-binary`, because gzipping the
        // avatar model spent 2.3 seconds of CPU per request to take 10.9 MB
        // down to 8.1 MB, and that was most of the delay before Jim had a face.
        // Nothing here serves a .vrm any more: the model comes from its pinned
        // upstream host straight to the browser, so the exception guarded a URL
        // that no longer exists. Bring it back with a measurement if a model is
        // ever served from this tree again.
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(AppState {
            web_dir_exists: config.web_dir.is_dir(),
            document_keys: config
                .document_models
                .as_ref()
                .map(|models| Arc::new(models.keys())),
            config: Arc::new(config),
            accounts,
            login: login.map(Arc::new),
            dispatcher,
            setup,
            recorder,
            token_limit: TokenRateLimit::with_limit(token::TOKEN_RATE_LIMIT),
            guest_token_limit: TokenRateLimit::with_limit(token::TOKEN_RATE_LIMIT),
            document_limit: TokenRateLimit::with_limit(documents::PER_CLIENT),
            document_slots: Arc::new(tokio::sync::Semaphore::new(4)),
            release_limit: TokenRateLimit::with_limit(token::TOKEN_RATE_LIMIT),
            login_limit: TokenRateLimit::with_limit(token::TOKEN_RATE_LIMIT),
            replay_limit: TokenRateLimit::with_limit(interviews::REPLAY_RATE_LIMIT),
            report_saves: interviews::ReportSaves::default(),
            read_limit: TokenRateLimit::with_limit(recordings::READ_RATE_LIMIT),
            peer_limit: TokenRateLimit::with_limit(PEER_RATE_LIMIT),
            peer_snapshot_limit: TokenRateLimit::with_limit(PEER_SNAPSHOT_RATE_LIMIT),
            peer_observers: Arc::new(peer::observer::PeerObservers::default()),
            provider_counter: Arc::new(AtomicUsize::new(0)),
            provider_quota,
            background: Arc::new(background),
            room_authorizations: Arc::default(),
            latest_release: update::LatestRelease::default(),
        })
}

/// Refuses a request whose `Host` is not on [`WebServerConfig::allowed_hosts`],
/// before any route sees it, `/healthz` included.
///
/// 421 rather than 403: the request is not forbidden to its sender, it reached
/// a server that does not answer to the name it used.
async fn allowed_host(
    axum::extract::State(allowed): axum::extract::State<Arc<Vec<String>>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if host_is_allowed(&allowed, request.headers().get(header::HOST)) {
        return next.run(request).await;
    }
    error_response(
        StatusCode::MISDIRECTED_REQUEST,
        "This server does not answer to that host name.",
    )
}

fn host_is_allowed(allowed: &[String], host: Option<&axum::http::HeaderValue>) -> bool {
    host.and_then(|value| value.to_str().ok())
        .is_some_and(|host| allowed.iter().any(|name| name.eq_ignore_ascii_case(host)))
}

impl AppState {
    /// Whether this deployment allows callers to use guest mode.
    fn guest_mode_available(&self) -> bool {
        self.config.guest_mode_enabled
            && self.config.recording.is_none()
            && (!self.accounts_required() || self.accounts.is_some())
            && self
                .dispatcher
                .as_ref()
                .is_some_and(|dispatcher| dispatcher.supports_guest_admission())
    }

    /// Whether accounts are configured at all, which is what the browser needs
    /// to know: a server whose database is merely broken still requires a
    /// login, and must not answer as though anyone may start an interview.
    fn accounts_required(&self) -> bool {
        self.login.is_some()
    }

    /// The account database and what signs people in to it, for the routes that
    /// need both. `None` where either is missing, as [`Self::accounts_error`]
    /// then explains.
    fn accounts_and_login(&self) -> Option<(Arc<Accounts>, Arc<GitHubLoginConfig>)> {
        self.accounts.clone().zip(self.login.clone())
    }

    /// The response for a request that needed accounts when there are none.
    /// Not configured and configured-but-unreachable are different operator
    /// problems and must not answer alike.
    fn accounts_error(&self) -> Response {
        if self.accounts_required() {
            accounts_unavailable_response()
        } else {
            account_disabled_response()
        }
    }
}

/// The recorded consent to release if a candidate never reaches its room.
#[derive(Clone)]
pub struct NoShowConsent {
    accounts: Arc<Accounts>,
    interview_id: String,
    account_id: i64,
    room_name: String,
}

impl NoShowConsent {
    pub(crate) fn new(
        accounts: Arc<Accounts>,
        interview_id: String,
        account_id: i64,
        room_name: String,
    ) -> Self {
        Self {
            accounts,
            interview_id,
            account_id,
            room_name,
        }
    }

    /// Gives a recorded interview's consent back only if it is still bound to
    /// the room whose candidate never arrived, and reports whether it did.
    pub async fn release(self) -> rusqlite::Result<bool> {
        blocking(move || {
            release_interview_room(
                &self.accounts,
                &self.interview_id,
                self.account_id,
                &self.room_name,
            )
        })
        .await
    }
}

/// Puts an interviewer in a room this server just named.
///
/// `/api/token` invents a room name per request in production, and the agent
/// joins exactly one room named on its command line, so nothing connected the
/// two: a production deployment handed candidates tokens for rooms no operator
/// could know the name of, and the interview never started. This is the seam
/// that closes it. It lives here because this is where rooms are named, and it
/// is a trait because `web` must not reach into the agent runtime; `main.rs`
/// supplies the implementation.
///
/// The provider is handed over rather than looked up again from the room name.
/// Re-deriving it is precisely the mistake `pool::fresh_room` documents:
/// two pools assembled by two directory scans can disagree, and the candidate
/// then holds a token for one LiveKit project while the interviewer waits in
/// another. There is one lookup, and this is its result.
///
/// Returns the refusal when no interviewer will come, so the caller can refuse
/// instead of handing out a token for a room nobody will ever join.
///
/// Implementations must be idempotent per room and must not block: this is
/// called on the request path.
pub trait RoomDispatcher: Send + Sync + 'static {
    fn ensure_agent(
        &self,
        room_name: &str,
        provider: &crate::config::Provider,
        job: AgentJob,
    ) -> Result<(), DispatchRefusal>;

    /// Starts an interviewer and releases recorded consent if no candidate
    /// reaches the dispatched room. Dispatchers that cannot observe a no-show
    /// keep their existing behavior.
    ///
    /// `candidate` is the identity the start's token joins as, the one
    /// [`RoomDispatcher::release_start`] has to be shown to end the wait, and
    /// `owner` the account that made the start, whether or not a consent was
    /// recorded for it, so a dispatcher can bound what one account holds.
    fn ensure_agent_with_no_show_release(
        &self,
        room_name: &str,
        provider: &crate::config::Provider,
        candidate: &str,
        no_show: Option<NoShowConsent>,
        owner: Option<i64>,
    ) -> Result<(), DispatchRefusal> {
        let _ = (candidate, no_show, owner);
        self.ensure_agent(room_name, provider, AgentJob::Interview)
    }

    /// Ends the wait for `candidate` in `room_name` if that start is still
    /// waiting for them, and says whether it did.
    ///
    /// `false` from a dispatcher that cannot reach its rooms, so the wait runs
    /// out on its own as it always has.
    fn release_start(&self, _room_name: &str, _candidate: &str) -> bool {
        false
    }

    /// Whether this dispatcher enforces guest-specific admission limits.
    ///
    /// Custom dispatchers must opt in only when they enforce those limits.
    fn supports_guest_admission(&self) -> bool {
        false
    }

    /// Whether the interviewer this dispatcher starts sends candidate video to
    /// Gemini, so the lobby can say what a coding interview is billed on.
    ///
    /// `None` unless the dispatcher runs the interviewer from a config it
    /// holds. An agent that joins from another host reads its own environment,
    /// and the web side guessing at it would put a promise in front of the
    /// candidate that nothing here can keep.
    fn candidate_video(&self) -> Option<bool> {
        None
    }

    /// Whether no interview this dispatcher started is running or still
    /// writing its report, which is when Change keys may save. `false` unless
    /// the dispatcher can tell, so one that cannot refuses the save.
    fn is_idle(&self) -> bool {
        false
    }

    /// Stops admitting new rooms; those already admitted keep running. A
    /// stopping server calls it as its shutdown begins, so "nothing live" can
    /// mean nothing will be. The default does nothing, for a dispatcher that
    /// cannot refuse; with `is_idle` also left at its default, a server that
    /// bounds its stop waits out the whole bound and reports rooms running.
    fn close_admission(&self) {}

    /// `close_admission` for a restart that follows, which the server asks its
    /// launcher for after Change keys saved: a start refused meanwhile is told
    /// the server is restarting rather than shutting down. A dispatcher that
    /// cannot tell the two apart closes as it does for a stop.
    fn close_admission_for_restart(&self) {
        self.close_admission();
    }

    fn ensure_guest_agent(
        &self,
        _room_name: &str,
        _provider: &crate::config::Provider,
        _candidate: &str,
    ) -> Result<(), DispatchRefusal> {
        // Never route a guest through an unrestricted signed-in path.
        Err(DispatchRefusal::AtCapacity)
    }
}

/// What the agent a room is reserved for does there. One reservation, one
/// capacity count and one refusal log for both.
pub enum AgentJob {
    Interview,
    /// A task attempt: the learner's identity in the room, and the task the
    /// admission pinned.
    Task {
        candidate: String,
        task: Box<crate::tasks::access::PinnedTask>,
    },
}

/// Why no interviewer will come. Each answers the candidate differently: a
/// full server frees up as any interview ends, a finalizing room only when its
/// own report is out, and a stopping server not until it is started again.
/// A restarting one is back once the interviews it admitted have finished, or
/// its wait for them has run out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatchRefusal {
    AtCapacity,
    TooManyWaiting,
    Finalizing,
    Stopping,
    Restarting,
}

/// The router with a recording provider supplied rather than built.
///
/// Every failure the pipeline has to survive is the provider's: a start that
/// refuses, a stop that never arrives, a webhook that goes missing. None can be
/// produced against LiveKit on demand, so the seam is the constructor.
pub fn web_service_with_recorder(
    config: WebServerConfig,
    dispatcher: Option<Arc<dyn RoomDispatcher>>,
    recorder: crate::recording::Recorder,
) -> IntoMakeServiceWithConnectInfo<Router, SocketAddr> {
    warn_about_unfetched_vendor(&config.web_dir);
    web_router(config, dispatcher, Some(recorder), None)
        .into_make_service_with_connect_info::<SocketAddr>()
}

/// The router, served with connect info attached, which is where rate limiting
/// gets the peer address.
///
/// The dispatcher is optional because a web-only deployment is a supported
/// shape: an operator may run `codetrial web` here and `codetrial run-livekit`
/// elsewhere, and that server has no Gemini key and no business starting
/// agents. `setup` is Change keys, which only `run_web` can grant: whether a
/// launch may rewrite its own config depends on how it was started.
pub fn web_service(
    config: WebServerConfig,
    dispatcher: Option<Arc<dyn RoomDispatcher>>,
    setup: Option<SetupContext>,
) -> IntoMakeServiceWithConnectInfo<Router, SocketAddr> {
    warn_about_unfetched_vendor(&config.web_dir);

    // The whole pool, not the primary project. Rooms are routed by provider id
    // and a recording belongs to whichever project holds its room, so signing
    // every Egress call with the primary key would work for a single-provider
    // deployment and record nothing at all for the others.
    let recorder = config
        .recording
        .as_ref()
        .map(|recording| crate::recording::Recorder {
            provider: Arc::new(crate::recording::LiveKitEgress {
                pool: config.pool.clone(),
                room_prefix: config.room_prefix.clone(),
                livekit: recording.livekit.clone(),
            }),
            clock: Arc::new(crate::recording::SystemClock),
            delivery: delivery_provider(recording),
            config: recording.clone(),
        });
    web_router(config, dispatcher, recorder, setup.map(Arc::new))
        .into_make_service_with_connect_info::<SocketAddr>()
}

pub(crate) fn unauthorized_response() -> Response {
    error_response(StatusCode::UNAUTHORIZED, "Sign in to use account reports.")
}

/// What every recording route answers on a server that records nothing.
pub(crate) fn recording_not_enabled() -> Response {
    coded_error(
        StatusCode::NOT_FOUND,
        "recording_not_enabled",
        "This server does not record interviews.",
    )
}

pub(crate) fn account_disabled_response() -> Response {
    error_response(
        StatusCode::NOT_FOUND,
        "GitHub username recording is not configured.",
    )
}

pub(crate) fn accounts_unavailable_response() -> Response {
    error_response(
        StatusCode::SERVICE_UNAVAILABLE,
        "The account database is unavailable.",
    )
}

pub(crate) fn oauth_not_configured_response() -> Response {
    error_response(
        StatusCode::BAD_REQUEST,
        "Submit a GitHub username to start an interview.",
    )
}

/// The wait a refusal advertises: the window every `TokenRateLimit` counts in.
pub(crate) fn retry_after() -> HeaderValue {
    HeaderValue::from(limits::TOKEN_RATE_WINDOW.as_secs())
}

pub(crate) fn rate_limited_response(message: &str) -> Response {
    let mut response = error_response(StatusCode::TOO_MANY_REQUESTS, message);
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, retry_after());
    response
}

/// The query's pairs, decoded; of a repeated key, the last. A pair with bad
/// UTF-8, or a `%` whose next two characters are not both hex, is dropped,
/// where
/// axum's `Query` would keep it, and it would then replace a sound pair before
/// it. A `%` with fewer than two characters after it is kept as written.
pub(crate) fn query_pairs(query: &str) -> HashMap<String, String> {
    query
        .split('&')
        .filter_map(|part| {
            let (key, value) = part.split_once('=').unwrap_or((part, ""));
            Some((query_unescape(key)?, query_unescape(value)?))
        })
        .collect()
}

pub(crate) fn query_unescape(value: &str) -> Option<String> {
    let mut output = Vec::with_capacity(value.len());
    let bytes = value.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                output.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let digit = |byte: u8| char::from(byte).to_digit(16);
                let value = digit(bytes[index + 1])? * 16 + digit(bytes[index + 2])?;
                output.push(u8::try_from(value).expect("two hex digits fit a byte"));
                index += 3;
            }
            byte => {
                output.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(output).ok()
}

/// A refusal in the one shape every page reads: a sentence under `error`.
pub(crate) fn error_response(status: StatusCode, message: &str) -> Response {
    json_response(status, json!({ "error": message }))
}

/// The same refusal with a `code` a page branches on.
pub(crate) fn coded_error(status: StatusCode, code: &str, message: &str) -> Response {
    json_response(status, json!({ "code": code, "error": message }))
}

/// A refusal for a failure of this server rather than of the request.
pub(crate) fn server_error(message: &str) -> Response {
    error_response(StatusCode::INTERNAL_SERVER_ERROR, message)
}

pub(crate) fn json_response(status: StatusCode, value: Value) -> Response {
    json_text_response(status, value.to_string())
}

/// The same answer for a body already serialized, which a body that embeds
/// stored JSON as its text has to be.
pub(crate) fn json_text_response(
    status: StatusCode,
    body: impl Into<axum::body::Body>,
) -> Response {
    let body: axum::body::Body = body.into();
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json"),
            // `/api/session` answers with the signed-in account name, so none
            // of these belong in a shared cache or the back/forward cache.
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

pub(crate) fn number_json(value: f64) -> Value {
    if value.fract() == 0.0 {
        #[expect(
            clippy::cast_sign_loss,
            reason = "a whole number below zero is written as 0 on the wire"
        )]
        let whole = value.max(0.0) as u64;
        json!(whole)
    } else {
        json!(value)
    }
}

/// Who to charge for a token request. Behind a proxy every request arrives from
/// the same peer, so without this one bucket would cover every candidate; but
/// trusting `X-Forwarded-For` unconditionally lets any direct client forge a
/// fresh identity per request, so the header is only read when the operator has
/// declared how many proxies actually sit in front.
///
/// Each proxy appends the address it saw, so with `hops` trusted proxies the
/// client is the `hops`-th entry from the right.
///
/// An IPv6 client is charged by its /64, since a single host is routinely given
/// the whole prefix and could otherwise rotate addresses to get a new bucket
/// for every request.
pub(crate) fn client_ip(headers: &header::HeaderMap, peer: SocketAddr, hops: u32) -> IpAddr {
    // Canonical first: a dual-stack listener reports an IPv4 client as a mapped
    // IPv6 address, which the prefix mask would turn into `::` for everyone.
    match forwarded_client(headers, peer, hops).to_canonical() {
        IpAddr::V6(address) => IpAddr::V6((u128::from(address) & (u128::MAX << 64)).into()),
        v4 @ IpAddr::V4(_) => v4,
    }
}

fn forwarded_client(headers: &header::HeaderMap, peer: SocketAddr, hops: u32) -> IpAddr {
    if hops == 0 {
        return peer.ip();
    }

    // Every line, in order: HTTP reads repeated lines as one list, and a proxy
    // may add its own line rather than append to the client's, so the first
    // line alone is the client's to write.
    let entries = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(','))
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .collect::<Vec<_>>();
    entries
        .len()
        .checked_sub(hops as usize)
        .and_then(|index| entries.get(index))
        .and_then(|entry| {
            // Bare address, or "ip:port" / "[v6]:port" if a proxy appended one.
            // Parsing IPv6 first keeps its colons from being read as a port.
            entry
                .parse::<IpAddr>()
                .ok()
                .or_else(|| entry.parse::<SocketAddr>().ok().map(|address| address.ip()))
        })
        .unwrap_or_else(|| peer.ip())
}

/// One answer for every replay read, so the history events route and the
/// template's replay read cannot drift apart.
///
/// They differ in two things and this takes both: what "no such replay" means
/// to the caller, which is a recording id to one route and a room to another,
/// and the sentence a read error is logged under. Everything else was written
/// out three times before the fold, including the two `410` bodies, and those
/// are the retention promise: a copy that said something slightly different
/// would be a second answer to a question the product gives one answer to.
/// `recordings::gone_response` exists for the same reason on the route ahead of
/// this one.
///
/// A function pointer rather than a closure, because no route captures
/// anything: what a route answers here is a constant, and a signature that
/// allowed a captured one would be inviting another thing to differ.
pub(crate) fn replay_response(
    view: rusqlite::Result<crate::recording::SnapshotView>,
    missing: fn() -> Response,
    context: &str,
) -> Response {
    use crate::recording::SnapshotView;

    match view {
        Ok(SnapshotView::Ready(snapshot)) => json_response(StatusCode::OK, replay_body(snapshot)),
        Ok(SnapshotView::Expired) => coded_error(
            StatusCode::GONE,
            "replay_expired",
            "This replay is past its retention deadline.",
        ),
        Ok(SnapshotView::Deleted) => coded_error(
            StatusCode::GONE,
            "recording_deleted",
            "This recording has been deleted.",
        ),
        Ok(SnapshotView::NoInterview) => missing(),
        Err(error) => {
            eprintln!("{context}: {error}");
            server_error("Could not read the replay.")
        }
    }
}

/// One body shape for both replay reads, so a caller that starts with a
/// snapshot and carries on with the tail parses one thing.
///
/// Private since the fold: `replay_response` above is the only caller, and the
/// routes that used to build this themselves now go through it.
///
/// Payloads are moved in by assignment, since `json!` copies every value it is
/// given and a replay can hold thousands of them.
fn replay_body(snapshot: crate::recording::Snapshot) -> Value {
    let events = snapshot
        .events
        .into_iter()
        .map(|(seq, event)| {
            let mut row = json!({ "seq": seq, "kind": event.kind.as_str(), "at": event.at });
            row["payload"] = event.payload;
            row
        })
        .collect();
    let mut body = json!({ "seq": snapshot.seq, "quotaExceeded": snapshot.quota_exceeded });
    body["events"] = Value::Array(events);
    body
}

/// Room-name suffix. Random, not clock-derived.
///
/// Room names are not secrets, so the old `SystemTime::now().as_nanos()` was
/// not an exploit. It was the wrong tool for a namespace that must not collide,
/// and it read as random to anyone who did not look. Two tokens minted inside
/// the same nanosecond tick produced the same suffix.
///
/// Falls back to the clock only if the OS entropy source fails, which is the
/// same behaviour as before rather than a panic in the middle of a request.
pub(crate) fn suffix(len: usize) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut bytes = vec![0u8; len];
    if ring::rand::SystemRandom::new().fill(&mut bytes).is_err() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        for (byte, clock) in bytes.iter_mut().zip(nanos.to_le_bytes()) {
            *byte = clock;
        }
    }
    bytes
        .iter()
        .map(|byte| DIGITS[(*byte as usize) % DIGITS.len()] as char)
        .collect()
}

#[cfg(test)]
#[path = "../../tests/unit/web/mod.rs"]
pub(crate) mod tests;
