//! Where the REST calls go: Google by default, or the server named by
//! `CODETRIAL_GEMINI_REST_BASE`, and the per-call report deadline that choice
//! brings with it. The live socket is not routed through here.

use std::time::Duration;

use super::REPORT_ATTEMPT_TIMEOUT;

/// The same attempt against a model on the operator's own hardware, chosen by
/// `report_endpoint_is_local`. A 9B to 14B model on one consumer GPU writes a
/// full report in 14 to 32 seconds, so the hosted 20 would cut off most of
/// them mid-sentence. Held apart from the hosted value rather than replacing
/// it, because every second added here is a second a Gemini candidate would
/// otherwise wait on a call that has already failed.
pub(super) const LOCAL_REPORT_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(45);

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
    generate_content_url(DEFAULT_REST_BASE, super::TOOL_ACK_TTS_MODEL)
}

fn generate_content_url(base: &str, model: &str) -> String {
    format!(
        "{base}/v1beta/models/{}:generateContent",
        gemini_model_id(model)
    )
}

const DEFAULT_REST_BASE: &str = "https://generativelanguage.googleapis.com";

/// Whether the report calls go somewhere other than Google, which is what
/// buys them the longer deadlines. Anything but the default base is taken to
/// be self-hosted: the variable exists to reach a local model, and a proxy in
/// front of Gemini that got the longer budget would only wait longer on a
/// failure, never lose a report it would otherwise have had.
pub fn report_endpoint_is_local() -> bool {
    rest_base() != DEFAULT_REST_BASE
}

pub(super) fn report_attempt_timeout() -> Duration {
    if report_endpoint_is_local() {
        LOCAL_REPORT_ATTEMPT_TIMEOUT
    } else {
        REPORT_ATTEMPT_TIMEOUT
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
