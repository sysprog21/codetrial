//! Logs each chance the editor watcher has to review the candidate's code.
//!
//! A timing comparison of the review speech clocks (`docs/turn-timing.md`)
//! needs a denominator: how many revisions a proactive review could have
//! covered, beside how many it did. A review that goes out already logs
//! `prompt: ... kind=review`; this logs the chance, once per revision, when it
//! first arises, with the clock setting in effect, so a run's log says which
//! arm it was.

// This module reads the hub's imports and types through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;
use crate::config::{ReviewSpeech, ReviewSpeechClock};

/// The revision a proactive review could now cover and no line has named yet:
/// a substantive change since the last review, in code that parses, during
/// the coding round and outside a thinking hold, as the watcher's own gate
/// reads it. Read once a tick, as the watcher reads it, so two edits between
/// ticks are one chance.
fn review_opportunity(state: &RuntimeState, reviewed: u64) -> Option<u64> {
    let revision = state.evidence_ledger.code.substantive_revision;
    (!state.behavioral_round_started
        && !state.interviewer_silenced()
        && revision > reviewed
        && revision > state.review_opportunity_logged
        && state.evidence_ledger.code.parser_observation
            == Some(crate::agent::CodeObservation::Parsed))
    .then_some(revision)
}

/// The log line for one opportunity: the revision and the clock in effect.
fn opportunity_line(revision: u64, speech: &ReviewSpeech, clock: &str, room: &str) -> String {
    let speech_clock = match speech.clock {
        ReviewSpeechClock::Both => "both",
        ReviewSpeechClock::Candidate => "candidate",
    };
    format!(
        "review_opportunity: at={clock} revision={revision} clock={speech_clock} settle_s={} room={room}",
        speech.settle_s
    )
}

/// Logs the review opportunity this tick finds, once per revision.
pub(super) fn tick(context: &mut GeminiEventContext<'_>, interview: InterviewContext<'_>) {
    let reviewed = context.activity.substantive_revision_at_last_review;
    let Some(revision) = review_opportunity(context.state, reviewed) else {
        return;
    };
    context.state.review_opportunity_logged = revision;
    eprintln!(
        "{}",
        opportunity_line(
            revision,
            &interview.config.review_speech,
            &log_clock(context.state),
            interview.boot.room_name,
        )
    );
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/side_calls/review_watch.rs"]
mod tests;
