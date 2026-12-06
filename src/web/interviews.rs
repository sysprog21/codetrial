//! The interview record itself: creating one, the consent that gates
//! recording, the replay events it accumulates, and the reports written
//! against it.

use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::{Path as UriPath, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::accounts::{
    Accounts, MAX_INTERVIEWS_PER_USER, MAX_REPORT_BYTES, MAX_REPORTS_PER_USER, ReportSave,
    blocking, create_interview, delete_report, delete_reports, list_reports, random_token,
    save_report,
};
use crate::current_epoch_seconds_i64;

use super::limits::{TokenRateLimit, read_body_or_refuse, read_body_with};
use super::owner::Owner;
use super::{AppState, MAX_BODY_BYTES, json_response, json_text_response, rate_limited_response};

/// What one account posting replay events may spend in a window.
///
/// Derived from the only first-party caller rather than picked.
/// `web/replay-feed.js` flushes on a `REPLAY_FLUSH_MS = 1000` timer and again
/// whenever its queue fills, so an honest browser posts about sixty times a
/// minute with short bursts over that. Twice that leaves the bursts room and
/// still cuts a looping browser from thousands a second to two.
pub const REPLAY_RATE_LIMIT: u32 = 120;

/// What one account may save to `/api/reports` in a window.
///
/// Derived from the only first-party caller, as `REPLAY_RATE_LIMIT` is:
/// `web/history.js` saves a report when an interview ends and again when a
/// later outcome replaces it under the same id, so an honest account saves a
/// handful in a minute. Thirty leaves that alone and stops one looping client
/// from keeping the parse permits in `ReportSaves` busy for everyone else.
pub const REPORT_RATE_LIMIT: u32 = 30;

/// Report bodies parsed at once, across every account.
///
/// A body inside `MAX_REPORT_BYTES` can parse into far more than itself: one
/// of zeros (`[0,0,...]`) measured 13.5 to 27 MiB at the peak of a single
/// request, since every element becomes a `Value`. `REPORT_RATE_LIMIT` bounds
/// how often one account asks, not how many accounts parse at once, so this
/// bounds the sum to a few times that peak.
const REPORT_PARSES: usize = 4;

/// What bounds `POST /api/reports` beyond the size of one body: how often one
/// account may save, and how many saves hold a parsed body at once.
#[derive(Clone)]
pub(crate) struct ReportSaves {
    per_account: TokenRateLimit<i64>,
    parsing: Arc<Semaphore>,
}

impl Default for ReportSaves {
    fn default() -> Self {
        Self::with_parses(REPORT_PARSES)
    }
}

impl ReportSaves {
    pub(super) fn with_parses(parses: usize) -> Self {
        Self {
            per_account: TokenRateLimit::with_limit(REPORT_RATE_LIMIT),
            parsing: Arc::new(Semaphore::new(parses)),
        }
    }

    /// Whether this account may spend one more save, asked before the body is
    /// read so that a refused save costs less than an accepted one.
    fn admit(&self, account_id: i64) -> Option<Response> {
        (!self.per_account.allow(account_id, Instant::now()))
            .then(|| rate_limited_response("Too many reports saved at once. Wait a minute."))
    }

    /// The body as JSON, with the permit that has to be held for as long as
    /// the parsed value is.
    ///
    /// Taken after the body is read rather than before, so a client that sends
    /// slowly holds its own connection, as on any route, and not one of the
    /// few permits every account shares. 503 rather than 429 when none is
    /// free: the server is busy, and this account is not over any budget.
    #[expect(
        clippy::result_large_err,
        reason = "the error is the response sent to the client"
    )]
    pub(super) fn parse(&self, body: &[u8]) -> Result<ParsedReport, Response> {
        let Ok(permit) = Arc::clone(&self.parsing).try_acquire_owned() else {
            return Err(json_response(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "error": "The server is saving too many reports at once. Try again in a moment." }),
            ));
        };
        let Ok(payload) = serde_json::from_slice::<Value>(body) else {
            return Err(json_response(
                StatusCode::BAD_REQUEST,
                json!({ "error": "Report must be JSON." }),
            ));
        };
        Ok(ParsedReport {
            payload,
            _permit: permit,
        })
    }
}

/// A report body parsed under one of the few parse permits, which goes with
/// the payload until the save that holds it ends.
#[derive(Debug)]
pub(super) struct ParsedReport {
    pub(super) payload: Value,
    _permit: OwnedSemaphorePermit,
}

/// Written straight from the stored text, in the blocking pool: the list can
/// be 200 reports at `MAX_REPORT_BYTES`, and `json!` would parse each payload
/// back into a value.
pub(crate) async fn list_reports_handler(Owner { accounts, user }: Owner) -> Response {
    match blocking(move || list_reports(&accounts, user.id)).await {
        Ok(body) => json_text_response(StatusCode::OK, body),
        Err(_) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not read reports." }),
        ),
    }
}

pub(crate) async fn delete_reports_handler(Owner { accounts, user }: Owner) -> Response {
    match blocking(move || delete_reports(&accounts, user.id)).await {
        Ok(deleted) => json_response(StatusCode::OK, json!({ "deleted": deleted })),
        Err(_) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not delete reports." }),
        ),
    }
}

/// 200 with a count of 0 rather than a 404 when nothing matched, the same shape
/// the bulk delete answers with. The report is gone either way, so a retry
/// after a timed-out first attempt succeeds instead of reporting a failure.
pub(crate) async fn delete_report_handler(
    Owner { accounts, user }: Owner,
    UriPath(id): UriPath<String>,
) -> Response {
    match blocking(move || delete_report(&accounts, user.id, &id)).await {
        Ok(deleted) => json_response(StatusCode::OK, json!({ "deleted": deleted })),
        Err(_) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not delete report." }),
        ),
    }
}

pub(crate) async fn save_report_handler(
    State(state): State<AppState>,
    Owner { accounts, user }: Owner,
    request: Request<Body>,
) -> Response {
    if let Some(refusal) = state.report_saves.admit(user.id) {
        return refusal;
    }
    let body = match read_body_or_refuse(request.into_body(), MAX_REPORT_BYTES).await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };

    let parsed = state.report_saves.parse(&body);

    // Only the parsed form is read from here on, and the save can wait in the
    // blocking pool, so the raw body goes now rather than with the handler.
    drop(body);
    let report = match parsed {
        Ok(report) => report,
        Err(refusal) => return refusal,
    };
    let Some(problem_id) = report
        .payload
        .get("problemId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "error": "Report is missing problemId." }),
        );
    };
    let report_id = report
        .payload
        .get("id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| random_token(18).ok());
    let Some(report_id) = report_id else {
        return json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not create report id." }),
        );
    };
    let problem_id = problem_id.to_string();
    let saved = save_parsed(accounts, user.id, report_id.clone(), problem_id, report).await;
    match saved {
        Ok(ReportSave::Saved) => json_response(StatusCode::OK, json!({ "id": report_id })),
        Ok(ReportSave::NotOwner) => json_response(
            StatusCode::CONFLICT,
            json!({ "error": "Report id belongs to another user." }),
        ),

        // Not 429: waiting does not help, and telling a client to retry a
        // request that can never succeed is worse than saying it is full.
        Ok(ReportSave::AtCapacity) => json_response(
            StatusCode::INSUFFICIENT_STORAGE,
            json!({ "error": format!("This account is at its limit of {MAX_REPORTS_PER_USER} saved reports.") }),
        ),

        // The answer an over-limit body gets, since the stored form is what the
        // limit bounds.
        Ok(ReportSave::TooLarge) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Err(_) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not save report." }),
        ),
    }
}

/// Saves a parsed report in the blocking pool, which takes the permit with
/// the payload it bounds.
///
/// A client that disconnects cancels the handler, not the blocking task: that
/// runs on to the end of the save with the parsed payload. A permit the
/// handler held came back while the payload was still in memory, so enough
/// disconnects held any number of parsed bodies at once.
pub(super) async fn save_parsed(
    accounts: Arc<Accounts>,
    user_id: i64,
    report_id: String,
    problem_id: String,
    report: ParsedReport,
) -> rusqlite::Result<ReportSave> {
    blocking(move || {
        let ParsedReport {
            payload,
            _permit: permit,
        } = report;
        let saved = save_report(&accounts, user_id, &report_id, &problem_id, payload);
        drop(permit);
        saved
    })
    .await
}

/// Records consent, before anything can be recorded.
///
/// This is the ordering the whole feature rests on: the row exists first, and
/// `/api/token` refuses without it, so there is no path where an Egress call
/// precedes a candidate agreeing to one. The refusal is the enforcement; a
/// comment saying "call this first" is not.
pub(crate) async fn create_interview_handler(
    State(state): State<AppState>,
    Owner { accounts, user }: Owner,
    request: Request<Body>,
) -> Response {
    // A server that records nothing has no consent to take. Refusing keeps a
    // stale page from writing rows that mean nothing.
    if state.config.recording.is_none() {
        return json_response(
            StatusCode::NOT_FOUND,
            json!({ "code": "recording_not_enabled", "error": "This server does not record interviews." }),
        );
    }
    let body = match read_body_or_refuse(request.into_body(), MAX_BODY_BYTES).await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };
    let version = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|body| body.get("consentVersion")?.as_str().map(str::to_string));

    // The version has to match, not merely be present. It names the wording the
    // candidate was actually shown, and a page left open across a deploy that
    // changed that wording would otherwise be recorded as having agreed to text
    // it never displayed.
    if version.as_deref() != Some(crate::recording::CONSENT_VERSION) {
        return json_response(
            StatusCode::CONFLICT,
            json!({
                "code": "consent_version_mismatch",
                "error": "The recording disclosure changed. Reload the page and read it again."
            }),
        );
    }

    let Ok(interview_id) = random_token(16) else {
        return json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not start an interview." }),
        );
    };
    let now = current_epoch_seconds_i64();
    let recorded = {
        let interview_id = interview_id.clone();
        blocking(move || {
            create_interview(
                &accounts,
                &interview_id,
                user.id,
                crate::recording::CONSENT_VERSION,
                now,
            )
        })
        .await
    };
    match recorded {
        Ok(Some(interview)) => json_response(
            StatusCode::CREATED,
            json!({
                "interviewId": interview.id,
                "consentVersion": interview.consent_version,
                "consentAt": interview.consent_at
            }),
        ),

        // Not 429, for the same reason `/api/reports` is not: waiting does not
        // help, and telling a client to retry a request that can never succeed
        // is worse than saying it is full.
        Ok(None) => json_response(
            StatusCode::INSUFFICIENT_STORAGE,
            json!({
                "code": "interview_limit_reached",
                "error": format!("This account is at its limit of {MAX_INTERVIEWS_PER_USER} interviews.")
            }),
        ),
        Err(error) => {
            eprintln!("could not record interview consent: {error}");
            json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Could not record consent." }),
            )
        }
    }
}

/// The replay, arriving one batch at a time.
///
/// Authenticated and owner-scoped like everything else about an interview, and
/// redacted before it is stored: this is the last place a payload is the
/// candidate's and the first it is this server's.
pub(crate) async fn replay_events_handler(
    State(state): State<AppState>,
    UriPath(interview_id): UriPath<String>,
    Owner { accounts, user }: Owner,
    request: Request<Body>,
) -> Response {
    use crate::recording::{Ingest, MAX_REPLAY_BATCH, MAX_REPLAY_BATCH_BYTES};

    if state.recorder.is_none() {
        return json_response(
            StatusCode::NOT_FOUND,
            json!({ "code": "recording_not_enabled", "error": "This server does not record interviews." }),
        );
    }

    // Before the body, so a refused batch costs less than an accepted one: the
    // per-batch caps bound one request and the stored quota bounds what an
    // interview keeps, but neither bounds how often a looping browser may ask.
    // After the recorder check, which is free and answers the same for every
    // request.
    //
    // Keyed on the account, which `Owner` has already resolved. The address
    // would put a whole office behind one budget, where a single looping
    // browser could refuse everyone beside it.
    if !state.replay_limit.allow(user.id, Instant::now()) {
        return rate_limited_response("Too much replay at once. Wait a minute.");
    }

    let too_large = || {
        json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "code": "replay_batch_too_large", "error": "Too much replay at once." }),
        )
    };
    let body = match read_body_with(request.into_body(), MAX_REPLAY_BATCH_BYTES, too_large).await {
        Ok(body) => body,
        Err(refusal) => return refusal,
    };
    let Some(events) = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|body| body.get("events")?.as_array().cloned())
    else {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "code": "replay_envelope_invalid", "error": "Replay events must be a list." }),
        );
    };
    if events.is_empty() {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "code": "replay_envelope_invalid", "error": "A batch with no events in it." }),
        );
    }
    if events.len() > MAX_REPLAY_BATCH {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "code": "replay_batch_too_large", "error": "Too many events at once." }),
        );
    }

    // Every event, or none. A batch that stored its first half and refused the
    // second would be a replay with a hole in it, and the producer has no way
    // to know which half survived.
    let mut parsed = Vec::with_capacity(events.len());
    for event in &events {
        match crate::recording::parse_replay_event(event) {
            Ok(event) => parsed.push(event),
            Err(rejection) => {
                return json_response(
                    if rejection == crate::recording::ReplayRejection::Oversize {
                        StatusCode::PAYLOAD_TOO_LARGE
                    } else {
                        StatusCode::BAD_REQUEST
                    },
                    json!({ "code": rejection.as_str(), "error": "That is not a replay event." }),
                );
            }
        }
    }

    let now = current_epoch_seconds_i64();
    let stored = blocking(move || {
        crate::recording::append_replay_events(&accounts, &interview_id, user.id, &parsed, now)
    })
    .await;
    match stored {
        Ok(Ingest::Stored { first, last }) => json_response(
            StatusCode::OK,
            json!({ "firstSeq": first, "lastSeq": last }),
        ),

        // Not a failed recording. A replay that stopped growing is still a
        // recording worth keeping, and the flag is where a reviewer will see
        // that its tail is missing.
        Ok(Ingest::QuotaExceeded) => json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({
                "code": "replay_quota_exceeded",
                "error": "This interview has recorded as much replay as it can."
            }),
        ),
        Ok(Ingest::Empty) => json_response(
            StatusCode::BAD_REQUEST,
            json!({ "code": "replay_envelope_invalid", "error": "A batch with no events in it." }),
        ),
        Ok(Ingest::NoInterview) => json_response(
            StatusCode::NOT_FOUND,
            json!({ "code": "recording_not_found", "error": "No such interview." }),
        ),
        Err(error) => {
            eprintln!("could not store replay events: {error}");
            json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Could not store the replay." }),
            )
        }
    }
}
