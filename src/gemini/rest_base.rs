//! Where the REST calls go: Google by default, or the server named by
//! `CODETRIAL_GEMINI_REST_BASE`, and the report deadlines that choice brings
//! with it. The live socket is not routed through here.

use std::time::Duration;

use super::REPORT_ATTEMPT_TIMEOUT;

/// The deadlines one report is held to: each call, and the whole report with
/// every call and backoff in it. Kept as a pair and chosen once, because each
/// total is held to paying for its own attempts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ReportDeadlines {
    pub(crate) attempt: Duration,
    pub(crate) total: Duration,
}

pub(crate) const HOSTED_REPORT_DEADLINES: ReportDeadlines = ReportDeadlines {
    attempt: REPORT_ATTEMPT_TIMEOUT,
    total: crate::livekit::REPORT_TIMEOUT,
};

/// The same report against a model on the operator's own hardware, chosen by
/// `report_endpoint_is_local`. A 9B to 14B model on one consumer GPU writes a
/// full report in 14 to 32 seconds, so the hosted 20 would cut off most of
/// them mid-sentence, and the total grows with it. Held apart from the hosted
/// pair rather than replacing it, because every second added here is a second
/// a Gemini candidate would otherwise wait on a call that has already failed.
pub(crate) const LOCAL_REPORT_DEADLINES: ReportDeadlines = ReportDeadlines {
    attempt: Duration::from_secs(45),
    total: Duration::from_secs(250),
};

/// No `?key=` here on purpose. A `reqwest` error Displays the URL it was built
/// from, and this call's errors reach the candidate's browser in the report
/// failure note, so the credential travels in a header instead.
pub fn gemini_generate_content_url(model: &str) -> String {
    generate_content_url(rest_base(), model)
}

/// Where the spoken tool acknowledgement goes: Google's own URL whatever the
/// base. It asks for audio, which a text model behind `scripts/gemini-shim.py`
/// cannot produce, and it is part of the live voice that still talks to Gemini.
pub(super) fn tool_ack_url() -> String {
    google_content_url(super::TOOL_ACK_TTS_MODEL)
}

/// Google's URL whatever the base, for calls whose recipient is named as
/// Google: the lobby's document reads, whose notice and consent check name it,
/// and the peer observer's transcription, which operators are told goes
/// through Google. A self-hosted base, perhaps another host over plain
/// `http://`, would receive that material unnamed.
pub(super) fn google_content_url(model: &str) -> String {
    generate_content_url(DEFAULT_REST_BASE, model)
}

fn generate_content_url(base: &str, model: &str) -> String {
    format!(
        "{base}/v1beta/models/{}:generateContent",
        gemini_model_id(model)
    )
}

const DEFAULT_REST_BASE: &str = "https://generativelanguage.googleapis.com";

/// Whether the report calls go somewhere other than Google, which is what
/// buys them the longer deadlines and keeps the Gemini key from them. Anything
/// but the default base is taken to be self-hosted: the variable exists to
/// reach a local model, and a proxy in front of Gemini is not supported, since
/// it would be sent no key to pass on.
pub fn report_endpoint_is_local() -> bool {
    rest_base() != DEFAULT_REST_BASE
}

/// Whether a call to `url` carries the Gemini key. A self-hosted base never
/// reads it, and the live interviewer still needs a real one, so sending it
/// would hand the operator's key to the shim's host, over plain `http://` when
/// that is another machine. A call still bound for Google (the spoken
/// acknowledgement, document reads, peer transcription) keeps it.
pub(super) fn sends_gemini_key(url: &str) -> bool {
    !report_endpoint_is_local() || url.starts_with(&format!("{DEFAULT_REST_BASE}/"))
}

/// The key a call to `url` carries: one from the report rotation for Google,
/// and none for a self-hosted base, which never reads it. Taking one there
/// anyway let Gemini's quota refuse a local call: with every key cooling from
/// a document read or peer transcription, the report failed with a credential
/// error and the base was never asked.
pub(super) fn report_key_for(
    keys: &super::GeminiKeys,
    url: &str,
) -> Result<String, std::io::Error> {
    if sends_gemini_key(url) {
        keys.select_report()
    } else {
        Ok(String::new())
    }
}

/// A POST to `url` with the headers its own destination gets, decided once for
/// both request paths so they cannot drift: Google gets the key, and the
/// self-hosted base gets the deadline in `X-Server-Timeout` instead, which the
/// shim stops its model at. A call kept on Google is told no deadline.
pub(super) fn routed_post(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    deadline: Option<Duration>,
) -> reqwest::RequestBuilder {
    let request = client.post(send_to(url).as_ref());
    if sends_gemini_key(url) {
        request.header("x-goog-api-key", key)
    } else if let Some(deadline) = deadline {
        request.header("X-Server-Timeout", deadline.as_secs().to_string())
    } else {
        request
    }
}

/// Where a request for `url` is sent: `url` itself, except that a test can
/// stand a loopback server in for Google. The headers are still decided by
/// where the call was bound, so a call kept on Google is seen to arrive with
/// the key.
fn send_to(url: &str) -> std::borrow::Cow<'_, str> {
    #[cfg(test)]
    if let Some(stand_in) = GOOGLE_STAND_IN
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .as_deref()
        && let Some(path) = url.strip_prefix(DEFAULT_REST_BASE)
    {
        return format!("{stand_in}{path}").into();
    }
    url.into()
}

/// The loopback server a test stands in for Google, if any.
#[cfg(test)]
pub(crate) static GOOGLE_STAND_IN: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// A `generateContent` POST for `model` at the base in force, routed as the
/// report's own calls are, for callers that build their own request body: the
/// behavior check's interviewer, candidates and judge.
pub fn generate_content_post(
    client: &reqwest::Client,
    model: &str,
    key: &str,
) -> reqwest::RequestBuilder {
    routed_post(client, &gemini_generate_content_url(model), key, None)
}

/// The deadlines in force: the local pair when the report calls go to a
/// self-hosted base, the hosted one otherwise.
pub(crate) fn report_deadlines() -> ReportDeadlines {
    if report_endpoint_is_local() {
        LOCAL_REPORT_DEADLINES
    } else {
        HOSTED_REPORT_DEADLINES
    }
}

/// `CODETRIAL_GEMINI_REST_BASE`, read from the process environment like
/// `INTERVIEW_ROOM_NAME` rather than from a config file. It points the report,
/// interim, phase-judgment, help-grade and task-review calls at another server
/// that answers `generateContent`, such as a local model behind
/// `scripts/gemini-shim.py`; the live socket is not affected. Read once,
/// because it names where every call in the process goes.
fn rest_base() -> &'static str {
    static BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BASE.get_or_init(|| {
        std::env::var("CODETRIAL_GEMINI_REST_BASE")
            .ok()
            .map(|base| base.trim().trim_end_matches('/').to_string())
            .filter(|base| !base.is_empty())
            .unwrap_or_else(|| DEFAULT_REST_BASE.to_string())
    })
}

/// Model names are accepted both bare and resource-qualified; the REST path
/// wants the bare id, the live socket wants the qualified one.
pub(super) fn gemini_model_id(model: &str) -> &str {
    model.trim_start_matches("models/")
}

#[cfg(test)]
#[path = "../../tests/unit/gemini/rest_base.rs"]
mod tests;
