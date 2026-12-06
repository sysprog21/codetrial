use std::time::{Duration, Instant};

use super::*;

/// The review passes once the gap reaches the shared threshold, the way
/// `timing_decision` reads it.
fn passes(review: ReviewSpeech, candidate_ago: u64, agent_ago: u64) -> bool {
    let now = Instant::now() + Duration::from_secs(60);
    let gap = review.gap(
        now,
        now - Duration::from_secs(candidate_ago),
        now - Duration::from_secs(agent_ago),
    );
    gap >= SPEECH_SETTLE_S
}

/// The default is today's: the later of either speaker's speech, four seconds.
#[test]
fn the_default_waits_on_either_speaker() {
    let review = ReviewSpeech::default();
    let now = Instant::now() + Duration::from_secs(60);
    let gap = review.gap(
        now,
        now - Duration::from_secs(10),
        now - Duration::from_secs(2),
    );
    assert!((gap - 2.0).abs() < 0.01, "{gap}");
    assert!(!passes(review, 10, 2));
    assert!(passes(review, 10, 5));
}

/// On the candidate's clock, Jim speaking two seconds ago no longer holds back
/// a review the candidate's ten seconds of quiet allow.
#[test]
fn the_candidate_clock_ignores_jim() {
    let review = ReviewSpeech {
        clock: ReviewSpeechClock::Candidate,
        settle_s: crate::config::DEFAULT_REVIEW_SPEECH_SETTLE_S,
    };
    let now = Instant::now() + Duration::from_secs(60);
    let gap = review.gap(
        now,
        now - Duration::from_secs(10),
        now - Duration::from_secs(2),
    );
    assert!((gap - 10.0).abs() < 0.01, "{gap}");
    assert!(passes(review, 10, 2));
}

/// A longer settle holds a gap the default lets through: six seconds of quiet
/// pass at four and not at eight.
#[test]
fn the_settle_tells_the_thresholds_apart() {
    let at = |settle_s| ReviewSpeech {
        clock: ReviewSpeechClock::Candidate,
        settle_s,
    };
    assert!(passes(at(4), 6, 10));
    assert!(!passes(at(8), 6, 10));
    assert!(passes(at(8), 9, 1));
}

/// The whole-second default the operator reads is the shared threshold.
#[test]
fn the_default_settle_is_the_shared_threshold() {
    assert_eq!(
        f64::from(crate::config::DEFAULT_REVIEW_SPEECH_SETTLE_S),
        SPEECH_SETTLE_S
    );
}

/// Whether the room loop, built from these settings, sends a code review now:
/// the candidate spoke `candidate_ago` seconds ago and Jim `agent_ago`, with a
/// settled edit that parses and nothing else holding the review back.
fn reviews(settings: &[(&'static str, &'static str)], candidate_ago: u64, agent_ago: u64) -> bool {
    let config = crate::gemini::tests::live_config(settings);
    let start = Instant::now();
    let now = start + Duration::from_secs(600);
    let mut activity = crate::livekit::readiness::runtime_activity(&config, start, 7);
    activity.last_code_change = now - Duration::from_secs(60);
    activity.last_user_speech = now - Duration::from_secs(candidate_ago);
    activity.last_agent_speech = now - Duration::from_secs(agent_ago);
    let mut state = crate::agent::RuntimeState {
        language: "python".into(),
        code: "def solve():\n    return 1\n".into(),
        ..crate::agent::RuntimeState::default()
    };
    state.evidence_ledger.code.parser_observation = Some(crate::agent::CodeObservation::Parsed);
    state.evidence_ledger.code.substantive_revision = 1;
    activity
        .watch_prompt(&mut state, now)
        .is_some_and(|prompt| prompt.allows_silence)
}

/// The settings reach the review the room loop sends, not only the gap: Jim
/// two seconds ago holds the review on both clocks but the candidate's, and a
/// longer settle holds a gap the default lets through.
#[test]
fn the_configured_clock_decides_the_rooms_review() {
    let candidate = [("CODETRIAL_REVIEW_SPEECH_CLOCK", "candidate")];
    let candidate_8 = [
        ("CODETRIAL_REVIEW_SPEECH_CLOCK", "candidate"),
        ("CODETRIAL_REVIEW_SPEECH_SETTLE_S", "8"),
    ];
    assert!(!reviews(&[], 10, 2), "both waits on Jim");
    assert!(reviews(&candidate, 10, 2), "candidate does not");
    assert!(!reviews(&[], 2, 10) && !reviews(&candidate, 2, 10));
    assert!(reviews(&candidate, 6, 30) && !reviews(&candidate_8, 6, 30));
    assert!(
        reviews(&[], 6, 30),
        "the default reviews after four seconds"
    );
}
