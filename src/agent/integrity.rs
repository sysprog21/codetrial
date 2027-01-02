//! Integrity evidence: bounding what the browser reports, and hashing it into
//! a chain the server can check.
//!
//! Test runs are bounded here too, since every field of these browser packets
//! is read back to a model.
//!
//! # What the chain proves, and what it does not
//!
//! Every event carries `seq`, `prevHash` and `hash`. `apply_integrity` in the
//! parent module recomputes the hash, requires `seq` to be exactly one past the
//! last accepted event, and requires `prevHash` to match the last accepted
//! hash. So an event cannot be edited, reordered, dropped from the middle, or
//! replayed once the server has accepted its successor.
//!
//! That is the whole of it. The digest is unkeyed SHA-256 over fields the
//! browser supplies, and in a proctoring product the candidate owns the
//! browser. Nothing here stops someone computing a perfectly valid chain over
//! events that never happened, or over an interview with the inconvenient ones
//! left out. The chain establishes that the log was not altered after it was
//! submitted. It does not establish that the log is true, and no amount of
//! hashing on the reporting side can, because the reporter is the adversary.
//!
//! What can carry weight is what the server sees for itself. The agent already
//! observes LiveKit participant and track state directly: a camera that stops
//! publishing is visible server-side whether or not the browser says so. Treat
//! browser-authored events as a candidate's own account of the session, and
//! anything corroborated by the room as evidence.

use std::borrow::Cow;

use crate::sha256_hex;

use super::value::{bounded_model_text, breaks_a_prompt_line};
use super::{
    MAX_INTEGRITY_TEXT, MAX_TEST_CASES, MAX_TEST_FAILURES, MAX_TEST_TEXT, json_int, python_truthy,
    spoken_language,
};

/// What is trimmed off a diagnostic, shared by the bound and the length test
/// below so that "fits" means one thing.
fn trim_diagnostic(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || breaks_a_prompt_line(c))
}

/// A long diagnostic starts at its first `<source>:` line number or `: error:`
/// line, whichever comes first, so an include chain cannot push it past the
/// head that `elided_model_text` keeps. A library header's path can fill that
/// head by itself, so a first error found in one keeps only the file name,
/// behind the first `<source>:` location outside a warning and its notes.
fn from_first_source_location(text: &str) -> Cow<'_, str> {
    if trim_diagnostic(text).chars().nth(MAX_TEST_TEXT).is_none() {
        return text.into();
    }
    // Warnings may point anywhere, so they cannot anchor retained diagnostics.
    let mut first: Option<usize> = None;
    let mut location = None;
    let mut error = None;
    let mut in_warning = false;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        // A note belongs to the warning or error printed above it.
        if trimmed.contains(": warning:") {
            in_warning = true;
        } else if trimmed.contains(": error:") {
            in_warning = false;
        }
        if trimmed
            .strip_prefix("<source>:")
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
            && !trimmed.contains(": warning:")
            && !(in_warning && trimmed.contains(": note:"))
        {
            first = first.or(Some(at));
            location = location.or_else(|| trimmed.split_whitespace().next());
        }

        // A linker's closing summary has no location, and starting there would
        // drop the name of the missing reference.
        if error.is_none()
            && trimmed.contains(": error:")
            && (trimmed.starts_with("<source>:")
                || trimmed.starts_with("<test harness>:")
                || trimmed.starts_with('/'))
        {
            error = Some((at, trimmed));
        }
        at += line.len();
    }
    if let Some((error_at, line)) = error
        && line.starts_with('/')
        && let Some((path, _)) = line.split_once(": error:")
        && let Some(slash) = path.rfind('/')
    {
        let from_name = &text[error_at..].trim_start()[slash + 1..];
        return match location {
            Some(token) => format!("{token} {from_name}").into(),
            None => from_name.into(),
        };
    }
    let start = [first, error.map(|(at, _)| at)]
        .into_iter()
        .flatten()
        .min()
        .unwrap_or(0);
    text[start..].into()
}

/// Keeps a bounded text's head and tail, replacing the middle with a marker.
fn elided_model_text(text: &str) -> String {
    const MARKER: &str = "...[truncated]...";

    // Fits the longest editor location web/runners.js appends, " (line N, in
    // NAME)" with N up to MAX_CODE_BYTES + 1 and NAME at most ERROR_NAME_WIDTH
    // (60): 78 characters.
    const TAIL_CHARS: usize = 80;

    // A bound with no room for both fails to build.
    const _: () = assert!(MAX_TEST_TEXT >= MARKER.len() + TAIL_CHARS);

    if text.chars().nth(MAX_TEST_TEXT).is_none() {
        return bounded_model_text(text, MAX_TEST_TEXT);
    }

    // `MARKER.len()` is a byte count and equals the character count only
    // because the marker is ASCII.
    let head_chars = MAX_TEST_TEXT - MARKER.len() - TAIL_CHARS;
    let head = bounded_model_text(text, head_chars);
    let tail_at = text
        .char_indices()
        .rev()
        .nth(TAIL_CHARS - 1)
        .map_or(0, |(at, _)| at);
    let tail = bounded_model_text(&text[tail_at..], TAIL_CHARS);
    format!("{head}{MARKER}{tail}")
}

/// Bounds a test-run packet before anything stores or renders it.
///
/// `apply_test_results` in the parent module says why these counts are narrated
/// and never scored. This is the other half of that boundary, and it is the
/// half that matters more: the counts are one number a reader can discount,
/// while `setupError` and the failure strings are free text that lands verbatim
/// in `read_editor_text` and in the report prompt. Unbounded, they are a way
/// for the candidate to write directly into the prompt that decides the hire.
///
/// Unlike `sanitize_integrity_event` this does not reject a run for being
/// malformed: one is still a run the interviewer should react to, so every
/// field falls back to something harmless rather than dropping the event. The
/// one thing it will not do is invent a run, which is what the empty case below
/// is about.
pub fn sanitize_test_run(payload: &serde_json::Value) -> serde_json::Value {
    // An absent or empty packet reads as "no run happened", and that has to
    // survive sanitizing. Bounding one into shape would build a packet out of
    // nothing and tell the report a run occurred and scored zero, which is the
    // same kind of false claim this function exists to stop.
    if !python_truthy(payload) {
        return serde_json::Value::Null;
    }

    // Test summaries reserve a line for each failure inside the event prompt.
    let text = |value: Option<&serde_json::Value>| {
        value
            .and_then(serde_json::Value::as_str)
            .map(elided_model_text)
    };
    let bounded_diagnostic = |value: &str, blank: &str| {
        let trimmed = trim_diagnostic(value);
        if trimmed.is_empty() {
            return blank.to_string();
        }
        elided_model_text(trimmed)
    };
    let case_error = |value: Option<&serde_json::Value>| {
        let value = value.and_then(serde_json::Value::as_str)?;
        if value.is_empty() {
            return Some(String::new());
        }
        Some(bounded_diagnostic(value, "an error with no message"))
    };

    // Clamped against each other and not only against the ceiling.
    // `apply_test_results` reads `passed == total` as every case passing, so
    // two independent clamps map a claimed 100 of 150 onto 99 of 99 and hand
    // the congratulatory reaction to a run that failed a third of its cases. A
    // sanitizer is allowed to drop meaning, never to upgrade a failing run into
    // a clean one, so what carries across the ceiling is whether the claim was
    // "all of them" and not the digits it was written with.
    let claimed = |key| payload.get(key).and_then(json_int).unwrap_or(0).max(0);
    let claimed_total = claimed("total");
    let claimed_passed = claimed("passed").min(claimed_total);
    let total = claimed_total.min(MAX_TEST_CASES);
    let passed = if claimed_passed == claimed_total {
        total
    } else {
        // The branch is only reached with `claimed_passed < claimed_total`, so
        // `claimed_total` is at least one and `total - 1` cannot go negative.
        claimed_passed.min(total - 1)
    };

    // One reader for both lists: they are the same record shape from the same
    // untrusted payload, and a bound or a stripped field applied to only one of
    // them is how candidate-controlled text reaches the report prompt.
    let reported_cases = |key: &str, limit: usize| {
        payload[key]
            .as_array()
            .map(|cases| {
                cases
                    .iter()
                    .filter_map(serde_json::Value::as_object)
                    .take(limit)
                    .map(|case| {
                        serde_json::json!({
                            // "?" rather than null: the renderer prints `label`
                            // unconditionally, and a null reads as a test named
                            // None.
                            "label": text(case.get("label")).unwrap_or_else(|| "?".to_string()),
                            "input": text(case.get("input")),
                            "expected": text(case.get("expected")),
                            "got": text(case.get("got")),
                            "error": case_error(case.get("error")),
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    let failures = reported_cases("failures", MAX_TEST_FAILURES);
    let candidate_cases = reported_cases("candidateCases", crate::agent::MAX_CANDIDATE_CASES);

    // A category is useful deterministic metadata only when the runner named it
    // from structured execution state. Free-form compiler prose never gets
    // classified here, and a string outside the list is dropped rather than
    // passed on. The evidence reducer counts a listed category even when the
    // run carries no setup error, taking the setup error's text as its material
    // when there is one and `structured:<Category>` otherwise. A missing or
    // dropped category counts as `other` only on a run with a setup error,
    // which is also the only run the browser ever attaches a category to.
    // Recording one on any other run would put a runner failure on a run that
    // reported no failure at all.
    let diagnostic = payload["diagnostic"]["category"]
        .as_str()
        .filter(|category| super::evidence::DiagnosticCategory::from_wire(category).is_some())
        .map(|category| serde_json::json!({ "category": category }));

    // A truthy error the bound leaves nothing of (a bare `true`, a lone line
    // break) is still an error. Dropping it read as a clean run and handed the
    // candidate the congratulation for code that never executed.
    let setup_error = match payload.get("setupError") {
        Some(error) if python_truthy(error) => Some(bounded_diagnostic(
            &from_first_source_location(error.as_str().unwrap_or_default()),
            "The runner reported a setup error.",
        )),
        other => text(other),
    };

    serde_json::json!({
        "passed": passed,
        "total": total,
        "candidateCases": candidate_cases,

        // The same allowlist the spoken acknowledgement uses, so a run cannot
        // claim a language the product does not offer. Note this stores the
        // display name, "Python" and not "python": the renderer speaks this
        // field, and the slug the rest of the runtime keys off lives in
        // `RuntimeState::language`.
        "language": payload["language"].as_str()
            .and_then(spoken_language)
            .unwrap_or(super::evidence::UNKNOWN_TEST_LANGUAGE),
        "setupError": setup_error,
        "diagnostic": diagnostic,
        "failures": failures,
    })
}

/// A day, in milliseconds. No interview runs that long, so this is a ceiling on
/// a candidate-supplied number rather than a real duration.
///
/// Written as the number rather than 24 * 60 * 60 * 1000, which read well and
/// cost six mutants: every operator in it is a separate thing the mutation gate
/// has to prove a test notices, and none of them is a decision anyone will
/// revisit.
const MAX_DURATION_MS: i64 = 86_400_000;

/// Characters that hide themselves or reorder what is printed around them.
///
/// Must match `INTEGRITY_DETAIL_STRIPPED` in `web/lib.js` code point for code
/// point. Written out rather than derived, because the browser has `\p{Cf}` and
/// std has no general-category lookup: expressing one intent two different ways
/// is how the sides drift, and a character stripped there but kept here is a
/// hash this verifier cannot reproduce.
///
/// Not paranoia about exotic text. A camera label is whatever the candidate
/// named their device, and it is rendered into the interviewer's report, where
/// `escapeHtml` handles markup and nothing handles a right-to-left override.
fn hidden_or_reordering(character: char) -> bool {
    character.is_control()
        || matches!(character,
            '\u{00AD}'

            // U+061C is the Arabic letter mark, the third bidi mark beside
            // U+200E and U+200F. Missing it left one of Unicode's twelve
            // Bidi_Control code points able to reorder a report.
            | '\u{061C}'

            // U+200C and U+200D are left out on purpose: the zero-width
            // non-joiner is orthographic in Persian and Urdu, the zero-width
            // joiner builds Indic conjuncts, and neither reorders anything.
            | '\u{200B}'
            | '\u{200E}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}')
}

/// The event types the page sends; any other is refused.
const EVENT_TYPES: &[&str] = &[
    "SESSION_START",
    "MEDIA_PREFLIGHT_PASSED",
    "SCREEN_SHARE_STARTED",
    "SCREEN_SHARE_STOPPED",
    "SCREEN_SHARE_UNHEALTHY",
    "SCREEN_SHARE_RECOVERED",
    "SCREEN_CHANGED",
    "FACE_DETECTED",
    "FACE_MISSING",
    "FACE_MISSING_SEVERE",
    "FACE_DETECTOR_UNAVAILABLE",
    "MULTIPLE_FACES",
    "REVIEW_EVENT",
    "CAMERA_STOPPED",
    "MICROPHONE_STOPPED",
    "INTEGRITY_HEARTBEAT",
    "SCREEN_MUTED",
    "SCREEN_UNMUTED",
    "CAMERA_MUTED",
    "CAMERA_UNMUTED",
    "MICROPHONE_MUTED",
    "MICROPHONE_UNMUTED",
    "SCREEN_STATE_CHANGED",
    "CAMERA_STATE_CHANGED",
    // Meet presentation mode hands the camera to Google Meet, so no camera
    // evidence exists for the rest of the session. Recorded as an event rather
    // than silence: a report with no face events must not be mistaken for a
    // report where the camera was watched and saw nothing.
    "CAMERA_RELEASED_TO_PRESENTER",
    "CAMERA_NOT_USED",
    "MICROPHONE_STATE_CHANGED",
    // The candidate moved the interview to another input, or the page did after
    // the one in use ended. Without it the heartbeat goes on naming a live
    // microphone and nothing says it is no longer the one the interview started
    // with.
    "MICROPHONE_SWITCHED",
];
const SEVERITIES: &[&str] = &["info", "warning", "high", "critical"];
const SOURCES: &[&str] = &[
    "media",
    "preflight",
    "heartbeat",
    "screen",
    "camera",
    "microphone",
    "review",
];

pub fn sanitize_integrity_event(payload: &serde_json::Value) -> Option<serde_json::Value> {
    let text = |key| {
        payload[key]
            .as_str()
            .map(|value| value.chars().take(MAX_INTEGRITY_TEXT).collect::<String>())
    };
    let one_of = |key, known: &[&'static str]| {
        let named = payload[key].as_str()?;
        known.iter().copied().find(|known| *known == named)
    };
    let event_type = one_of("type", EVENT_TYPES)?;
    let at = text("at")?;
    let severity = one_of("severity", SEVERITIES)?;
    let source = one_of("source", SOURCES)?;
    let seq = payload["seq"].as_u64()?;
    let prev_hash = text("prevHash")?;
    let hash = text("hash")?;
    if hash.len() != 64 || !hash.chars().all(|char| char.is_ascii_hexdigit()) {
        return None;
    }
    let duration_ms = payload
        .get("durationMs")
        .and_then(json_int)
        .unwrap_or(0)
        .clamp(0, MAX_DURATION_MS);

    // Browser device labels are localized, so every printable Unicode character
    // is kept. What is refused is what the browser strips before hashing: the
    // two must agree exactly or the hashes differ and the chain stops.
    let detail = text("detail").filter(|value| !value.chars().any(hidden_or_reordering));
    let source_event_ids = payload["sourceEventIds"]
        .as_array()
        .map(|ids| {
            ids.iter()
                .filter_map(serde_json::Value::as_str)
                .filter(|value| value.chars().all(|char| char.is_ascii_digit()))
                .take(4)
                .map(|value| value.chars().take(12).collect::<String>())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Some(serde_json::json!({
        "type": event_type,
        "at": at,
        "severity": severity,
        "source": source,
        "durationMs": duration_ms,
        "seq": seq,
        "prevHash": prev_hash,
        "hash": hash,
        "detail": detail,
        "sourceEventIds": source_event_ids,
    }))
}

pub(crate) fn integrity_hash(event: &serde_json::Value) -> String {
    let mut body = serde_json::json!({
        "seq": event.get("seq"),
        "prevHash": event.get("prevHash"),
        "type": event.get("type"),
        "at": event.get("at"),
        "severity": event.get("severity"),
        "source": event.get("source"),
        "durationMs": event.get("durationMs"),
        "detail": event.get("detail"),
    });
    if let Some(ids) = event["sourceEventIds"]
        .as_array()
        .filter(|ids| !ids.is_empty())
    {
        body["sourceEventIds"] = serde_json::json!(ids);
    }

    // Compact Value serialization follows the map's key order, as pinned by the
    // browser-generated integrity fixtures.
    sha256_hex(&[serde_json::to_string(&body).unwrap_or_default().as_bytes()])
}
