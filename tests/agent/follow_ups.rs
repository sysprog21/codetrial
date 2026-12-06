//! When the follow-ups reach the interviewer: the first on a reacted run that
//! passed on the code on screen before the coding round completed, the whole
//! list at the gate, and only those reach the report.

use super::*;
use codetrial::agent::{FollowUpRelease, follow_up_release};

/// The release the early pass appends to its reaction, by its wording.
const EARLY: &str = "you may raise this follow-up";

fn two_sum() -> RuntimeState {
    with_written_code(RuntimeState::for_problem(get_problem(Some("two-sum"))))
}

fn pass_the_gate(state: &mut RuntimeState) {
    record_observed(state, "optimizations");
}

/// A report brief for `state`'s problem with `released`, the rest left empty.
fn report_with(released: FollowUpRelease) -> String {
    report_prompt(ReportPromptInput {
        problem: get_problem(Some("two-sum")),
        interview_mode: InterviewMode::Coding,
        board_attached: false,
        transcript: "",
        rolling_assessment: "",
        final_code: "",
        language: "python",
        hints_used: 0,
        hint_rung: 0,
        volunteered_hints: 0,
        duration_min: 45,
        elapsed_min: 12.0,
        test_summary: "",
        practice_level: None,
        evidence: "",
        behavioral_round: BehavioralRound::Opened,
        follow_up_release: released,
        communication_evidence: CommunicationEvidence::Sufficient,
    })
}

#[test]
fn an_early_pass_on_the_code_on_screen_releases_the_first_follow_up_once() {
    let mut state = two_sum();
    let (first, second) = (state.follow_ups[0], state.follow_ups[1]);
    let failing = run_tests(&mut state, 1, 3)
        .generate_reply
        .unwrap_or_default();
    assert!(
        !failing.contains(EARLY),
        "a failing run releases nothing: {failing}"
    );
    assert_eq!(follow_up_release(&state), FollowUpRelease::Withheld);

    let passing = run_tests(&mut state, 3, 3).generate_reply.unwrap();
    assert!(
        passing.contains(EARLY) && passing.contains(first),
        "{passing}"
    );
    assert!(!passing.contains(second), "the first alone: {passing}");
    assert_eq!(follow_up_release(&state), FollowUpRelease::First);
    let again = run_tests(&mut state, 3, 3)
        .generate_reply
        .unwrap_or_default();
    assert!(!again.contains(EARLY), "released once: {again}");

    // A warm or a cold restart before the gate hands it over again.
    for resumed in [resumed_context(&state, false, None), cold_restart(&state)] {
        assert!(
            resumed.contains("A passing run released this follow-up"),
            "{resumed}"
        );
        assert!(
            resumed.contains(first) && !resumed.contains(second),
            "{resumed}"
        );
    }
}

#[test]
fn a_pass_the_candidate_no_longer_sees_or_did_not_submit_releases_nothing() {
    // The run's code is one byte off the editor.
    let mut state = two_sum();
    let stale = format!("{} ", state.code);
    let packet = json!({"language": state.language, "passed": 3, "total": 3, "code": stale});
    let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &packet, 100.0);
    assert!(!reply.generate_reply.unwrap_or_default().contains(EARLY));
    assert!(!state.early_follow_up);

    // A packet with no code earns no credit, whatever counts it claims.
    let mut state = two_sum();
    run_tests(&mut state, 1, 3);
    let packet = json!({"language": state.language, "passed": 3, "total": 3});
    let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &packet, 100.0);
    assert!(!reply.generate_reply.unwrap_or_default().contains(EARLY));

    // A problem with no follow-ups has nothing to release.
    let mut state = two_sum();
    state.follow_ups = &[];
    run_tests(&mut state, 3, 3);
    assert_eq!(follow_up_release(&state), FollowUpRelease::Withheld);
}

#[test]
fn the_gate_releases_the_rest_and_says_the_first_went_earlier() {
    // A gate reached with no passing run released nothing early.
    let mut state = two_sum();
    run_tests(&mut state, 1, 3);
    pass_the_gate(&mut state);
    let released = released_follow_ups(&state).unwrap();
    assert!(!released.contains("offered earlier"), "{released}");

    let mut state = two_sum();
    run_tests(&mut state, 3, 3);
    pass_the_gate(&mut state);
    assert_eq!(follow_up_release(&state), FollowUpRelease::All);
    let released = released_follow_ups(&state).unwrap();
    assert!(
        released.contains("The first was offered earlier"),
        "{released}"
    );
    let resumed = resumed_context(&state, false, None);
    assert!(
        !resumed.contains("A passing run released"),
        "the whole list stands: {resumed}"
    );
}

#[test]
fn the_report_judges_only_the_follow_ups_the_interviewer_held() {
    let follow_ups = get_problem(Some("two-sum")).variant().follow_ups;
    let early = report_with(FollowUpRelease::First);
    assert!(
        early.contains(follow_ups[0]) && !early.contains(follow_ups[1]),
        "{early}"
    );
    assert!(
        early.contains("released only the first follow-up"),
        "{early}"
    );
    let all = report_with(FollowUpRelease::All);
    assert!(
        follow_ups.iter().all(|follow_up| all.contains(follow_up)),
        "{all}"
    );
    let none = report_with(FollowUpRelease::Withheld);
    assert!(none.contains("None were released"), "{none}");
    assert!(FollowUpRelease::First.released(&[]).is_empty());
}

/// A whiteboard has no runner: editor packets sent there release nothing.
#[test]
fn a_whiteboard_releases_no_follow_up_from_a_run() {
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..two_sum()
    };
    run_tests(&mut state, 3, 3);
    assert_eq!(follow_up_release(&state), FollowUpRelease::Withheld);
}

/// A fix that passes inside the reaction cooldown after a failing run is
/// still reacted to, as the run that makes Test recordable is: the early
/// follow-up rides that reaction rather than waiting for the gate. A small fix
/// is not a repeat of the failing result.
#[test]
fn a_quick_fix_inside_the_cooldown_still_releases_the_first_follow_up() {
    let mut state = two_sum();
    run_tests(&mut state, 1, 3);
    let fixed = state.code.replace("sorted(nums)", "sorted(nums)[:]");
    let language = state.language.clone();
    type_code(&mut state, &language, &fixed);

    // Counts with no code earn no credit, so they cannot cut the cooldown.
    let uncredited = json!({"language": language, "passed": 3, "total": 3});
    let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &uncredited, 5.0);
    assert!(reply.generate_reply.is_none(), "{reply:?}");

    let packet = json!({"language": language, "passed": 3, "total": 3, "code": fixed});
    let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &packet, 5.0)
        .generate_reply
        .unwrap();
    assert!(reply.contains(EARLY), "{reply}");
    assert!(!reply.contains("repeats a result"), "{reply}");
    assert_eq!(follow_up_release(&state), FollowUpRelease::First);

    // Once released, a later pass inside the cooldown is not reacted to.
    let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &packet, 5.0);
    assert!(reply.generate_reply.is_none());
}
