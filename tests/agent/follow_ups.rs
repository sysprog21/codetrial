//! When the follow-ups reach the interviewer: the first on a reacted run that
//! passed on the code on screen before the coding round completed, the whole
//! list at the gate, and only those reach the report.

use super::*;
use codetrial::agent::{FollowUpRelease, follow_up_release, unreacted_test_run};

/// The release the early pass appends to its reaction, by its wording.
const EARLY: &str = "you may raise this follow-up";

fn two_sum() -> RuntimeState {
    with_written_code(RuntimeState::for_problem(get_problem(Some("two-sum"))))
}

fn pass_the_gate(state: &mut RuntimeState) {
    record_observed(state, "optimizations");
}

/// Two-sum in `interview_loop` past the gate, after one run passing `passed`
/// of three tests: a full pass released the first follow-up early.
fn gated(interview_loop: InterviewLoop, passed: i64) -> RuntimeState {
    let mut state = RuntimeState {
        interview_loop,
        ..two_sum()
    };
    run_tests(&mut state, passed, 3);
    pass_the_gate(&mut state);
    state
}

/// A report brief for two-sum with `released` and the behavioral round at
/// `round`, the rest left empty.
fn report_with(released: FollowUpRelease, round: BehavioralRound) -> String {
    report_prompt(ReportPromptInput {
        behavioral_round: round,
        follow_up_release: released,
        communication_evidence: CommunicationEvidence::NoSpeech,
        ..report_input(get_problem(Some("two-sum")))
    })
}

/// The prompt golden's samples of the gate's release after an early pass, in
/// each plan, and of the coding-only brief that repeats its limit: the states
/// `prompt_samples` builds itself list no follow-ups.
pub(super) fn golden_samples() -> [(&'static str, String); 3] {
    let two_round = gated(InterviewLoop::CodingBehavioral, 3);
    let coding_only = gated(InterviewLoop::CodingOnly, 3);
    [
        (
            "releasedFollowUps",
            released_follow_ups(&two_round).unwrap(),
        ),
        (
            "releasedFollowUpsCodingOnly",
            released_follow_ups(&coding_only).unwrap(),
        ),
        (
            "reportCodingOnly",
            report_with(
                follow_up_release(&coding_only),
                BehavioralRound::of(&coding_only),
            ),
        ),
    ]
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

/// The gate's release in each plan: a coding-only interview may raise every
/// follow-up short of the wrap-up, one with a behavioral round at most two. The
/// last line, on the first going out early, is there only when it did.
/// `golden_samples` freezes both texts word for word.
#[test]
fn each_plan_hands_over_the_follow_ups_under_its_own_limit() {
    let [coding_only, two_round] = [InterviewLoop::CodingOnly, InterviewLoop::CodingBehavioral]
        .map(|interview_loop| {
            let after_early = released_follow_ups(&gated(interview_loop, 3)).unwrap();
            let (listed, _) = after_early.rsplit_once('\n').unwrap();
            assert_eq!(
                released_follow_ups(&gated(interview_loop, 1)).as_deref(),
                Some(listed),
                "{interview_loop:?} with nothing released early"
            );
            after_early
        });
    assert!(!coding_only.contains("at most two"), "{coding_only}");
    assert!(
        coding_only.contains(", and never at the cost of wrap-up:"),
        "{coding_only}"
    );
    assert!(
        coding_only.ends_with("do not raise it again."),
        "{coding_only}"
    );
    assert!(two_round.contains("at most two of these"), "{two_round}");
    assert!(
        two_round.ends_with("it counts as one of the two."),
        "{two_round}"
    );
}

#[test]
fn the_report_judges_only_the_follow_ups_the_interviewer_held() {
    let follow_ups = get_problem(Some("two-sum")).variant().follow_ups;
    let early = report_with(FollowUpRelease::First, BehavioralRound::Opened);
    assert!(
        early.contains(follow_ups[0]) && !early.contains(follow_ups[1]),
        "{early}"
    );
    assert!(
        early.contains("released only the first follow-up"),
        "{early}"
    );
    let all = report_with(FollowUpRelease::All, BehavioralRound::Opened);
    assert!(
        follow_ups.iter().all(|follow_up| all.contains(follow_up)),
        "{all}"
    );
    let none = report_with(FollowUpRelease::Withheld, BehavioralRound::Opened);
    assert!(none.contains("None were released"), "{none}");
    assert!(FollowUpRelease::First.released(&[]).is_empty());
}

/// The brief repeats the limit the interviewer was given: no cap in a
/// coding-only interview, at most two where a behavioral round follows, even
/// one that never opened. The release keys on the plan and the brief on the
/// behavioral round, so both are read off one state per plan. The early
/// release alone reads the same in a coding-only interview.
#[test]
fn the_report_brief_repeats_the_limit_of_its_plan() {
    for interview_loop in [InterviewLoop::CodingOnly, InterviewLoop::CodingBehavioral] {
        let state = gated(interview_loop, 3);
        let release = released_follow_ups(&state).unwrap();
        let brief = report_with(follow_up_release(&state), BehavioralRound::of(&state));
        assert_eq!(
            release.contains("at most two"),
            brief.contains("at most two"),
            "{interview_loop:?}"
        );
    }
    let state = gated(InterviewLoop::CodingOnly, 3);
    let coding_only = report_with(follow_up_release(&state), BehavioralRound::of(&state));
    assert!(
        coding_only.contains("to raise in order and one at a time"),
        "{coding_only}"
    );
    assert!(!coding_only.contains("at most two"), "{coding_only}");
    let two_round = report_with(FollowUpRelease::All, BehavioralRound::NeverOpened);
    assert!(
        two_round.contains("to raise at most two of them in order"),
        "{two_round}"
    );
    let early = report_with(FollowUpRelease::First, BehavioralRound::NotConfigured);
    assert!(
        early.contains("released only the first follow-up"),
        "{early}"
    );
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

/// A run the cooldown keeps quiet waits to be told, and only the latest is. A
/// rerun is no news once the model has heard it, and still is until then.
#[test]
fn a_run_inside_the_cooldown_waits_to_be_told() {
    let mut state = two_sum();
    let run = |state: &mut RuntimeState, code: &str, got: &str, seconds: f64| {
        let packet = json!({"language": "python", "passed": 0, "total": 3, "code": code,
            "failures": [{"label": "Case 1", "expected": "[0,1]", "got": got}]});
        let result = apply_data_event(state, TOPIC_TEST_RESULTS, &packet, seconds);
        assert_eq!(result.generate_reply.is_some(), seconds > 20.0);
        unreacted_test_run(state)
    };
    let code = state.code.clone();
    assert_eq!(run(&mut state, &code, "[0,0]", 99.0), None, "reacted to");
    assert_eq!(run(&mut state, &code, "[0,0]", 5.0), None, "a repeat");
    let edited = format!("{code}\n# again");
    type_code(&mut state, "python", &edited);
    run(&mut state, &edited, "[1,1]", 5.0);
    run(&mut state, &edited, "[2,2]", 5.0);
    let told = run(&mut state, &edited, "[2,2]", 5.0).unwrap();
    for part in ["run #5", "[2,2]", "# again", "on screen", "no reply"] {
        assert!(told.contains(part), "{told}");
    }
    assert!(!told.contains("[1,1]"), "{told}");
    state.runner_unavailable = Some("python".into());
    let outage = unreacted_test_run(&state).unwrap();
    assert!(outage.contains("not the candidate's error"), "{outage}");

    // Back to the result the model was last told is no news either, though
    // another run came between.
    let mut again = two_sum();
    assert_eq!(run(&mut again, &code, "[0,0]", 99.0), None, "reacted to");
    assert!(run(&mut again, &code, "[1,1]", 5.0).is_some());
    assert_eq!(run(&mut again, &code, "[0,0]", 5.0), None, "already told");

    // Another result for the same code is news, and so is the reverse.
    state.note_test_run_told();
    assert!(run(&mut state, &edited, "[3,3]", 5.0).is_some());
    state.note_test_run_told();
    let told = run(&mut state, &code, "[3,3]", 5.0).unwrap();
    assert!(told.contains("different source or language"), "{told}");
    // Kept through a hold, and never told once coding is over.
    let since = std::time::Instant::now();
    state.thinking_hold = ThinkingHold::Held { since };
    assert_eq!(unreacted_test_run(&state), None);
    state.thinking_hold = ThinkingHold::Off;
    for over in 0..4 {
        state.ended = over == 0;
        state.end_requested = over == 1;
        state.behavioral_round_started = over == 2;
        assert_eq!(unreacted_test_run(&state).is_some(), over == 3, "{over}");
    }
    assert_eq!(run(&mut state, &code, "[4,4]", 99.0), None, "reacted to");
}
