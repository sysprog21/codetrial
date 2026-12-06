use super::*;

/// A state whose code reached `revision` and parses.
fn parsed_at(revision: u64) -> RuntimeState {
    let mut state = RuntimeState::default();
    state.evidence_ledger.code.substantive_revision = revision;
    state.evidence_ledger.code.parser_observation = Some(crate::agent::CodeObservation::Parsed);
    state
}

/// An opportunity is a revision past the last review, in code that parses,
/// during the coding round, named once.
#[test]
fn each_reviewable_revision_is_named_once() {
    let mut state = parsed_at(3);
    assert_eq!(review_opportunity(&state, 2), Some(3));
    assert_eq!(review_opportunity(&state, 3), None, "already reviewed");
    state.review_opportunity_logged = 3;
    assert_eq!(review_opportunity(&state, 2), None, "already named");
    state.evidence_ledger.code.substantive_revision = 4;
    assert_eq!(review_opportunity(&state, 2), Some(4));

    let mut unparsed = parsed_at(3);
    unparsed.evidence_ledger.code.parser_observation = None;
    assert_eq!(
        review_opportunity(&unparsed, 0),
        None,
        "code that does not parse"
    );
    let mut behavioral = parsed_at(3);
    behavioral.behavioral_round_started = true;
    assert_eq!(
        review_opportunity(&behavioral, 0),
        None,
        "the behavioral round"
    );

    // A thinking hold is no chance: the watcher sends nothing while it holds.
    let mut held = parsed_at(3);
    held.thinking_hold = crate::agent::ThinkingHold::Held {
        since: std::time::Instant::now(),
    };
    assert!(held.interviewer_silenced());
    assert_eq!(review_opportunity(&held, 0), None, "a thinking hold");
}

/// The line carries the revision and the clock setting in effect, so a
/// comparison of settings can tell its arms apart from the log alone.
#[test]
fn the_line_names_the_clock_in_effect() {
    let speech = ReviewSpeech {
        clock: ReviewSpeechClock::Candidate,
        settle_s: 8,
    };
    assert_eq!(
        opportunity_line(4, &speech, "0:12.000", "room-a"),
        "review_opportunity: at=0:12.000 revision=4 clock=candidate settle_s=8 room=room-a"
    );
}
