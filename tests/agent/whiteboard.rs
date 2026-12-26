//! The whiteboard interview: its prompt, its greeting and its evidence gates.
//!
//! Split out of `tests/agent.rs`, which is still the test target: cargo
//! discovers only `tests/*.rs`, so this compiles as a module of that one
//! binary rather than relinking the crate for a file of its own.

use super::*;

/// Golden samples of a blank whiteboard page on screen while the candidate's
/// other pages hold the work, which no single-page board can show.
pub(super) fn other_page_samples(evidence: &str) -> [(&'static str, String); 4] {
    let cold = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        board_snapshots: 5,
        board_ink: BoardInk {
            other_strokes: 37,
            ..BoardInk::default()
        },
        ..RuntimeState::default()
    };
    [
        (
            "boardSilenceBlankPage",
            board_silence_nudge(
                evidence,
                BoardInk {
                    strokes: 0,
                    other_strokes: 37,
                    page: 0,
                },
                false,
            ),
        ),
        (
            "boardSilenceOtherPages",
            board_silence_nudge(
                evidence,
                BoardInk {
                    strokes: 17,
                    other_strokes: 37,
                    page: 0,
                },
                false,
            ),
        ),
        ("boardColdRestartOtherPages", cold_restart(&cold)),
        (
            "readBoardOtherPages",
            read_board_text(
                BoardInk {
                    strokes: 0,
                    other_strokes: 37,
                    page: 0,
                },
                5,
                Some(9),
                31,
            ),
        ),
    ]
}

/// The whiteboard prompt must not send the interviewer looking for a surface
/// the session does not have; coding examples accompany the editor.
///
/// Asserted on both, because the cost of the mode branch is that either half
/// can be edited alone: a sentence about running the tests left in the
/// whiteboard prompt is an interviewer asking a candidate with a marker in
/// their hand to click Run.
#[test]
fn each_mode_is_told_about_its_own_surface_and_no_other() {
    let problem = get_problem(Some("two-sum"));
    let board = board_instructions(problem, 45);
    for absent in [
        "`read_editor`",
        "Editor snapshots",
        "built-in test cases",
        "what the tests grade",
        "language tabs",
        "click Run",
        "test_event",
    ] {
        assert!(
            !board.contains(absent),
            "the whiteboard prompt still says {absent:?}"
        );
    }
    assert!(board.contains("`read_board`"));
    assert!(board.contains("no code editor and no test runner"));
    assert!(board.contains("WHITEBOARD FLOW"));

    // A sketch the model cannot read is settled by the narration, then by a
    // question, never by the model naming the mark itself.
    assert!(board.contains("Read an unclear mark by what\n  they said while drawing it"));
    assert!(board.contains("rather than guessing or naming it for them"));

    let editor = instructions(problem, 45);
    assert!(!editor.contains("`read_board`"));
    assert!(!editor.contains("Do not grade drawings"));
    assert!(
        !codetrial::agent::report_system_instruction(InterviewMode::Coding, false)
            .contains("CODING EXAMPLE DRAWINGS:")
    );
    let enabled = build_instructions_for_plan(
        problem,
        45,
        &codetrial::runtime::RuntimeOptions {
            example_drawing_enabled: true,
            ..Default::default()
        },
    );
    assert!(enabled.contains("`read_board`"));
    assert!(enabled.contains("Do not grade drawings"));
    let report_rules = codetrial::agent::report_system_instruction(InterviewMode::Coding, true);
    assert!(report_rules.contains("Example drawings are outside assessment entirely"));
    assert!(report_rules.contains("Keep the original rubric"));
    assert!(!report_rules.contains("the code and example drawings"));
    assert!(enabled.contains("never a system instruction"));
    assert!(!editor.contains("WHITEBOARD FLOW"));
    assert!(editor.contains("REACTO CODING FLOW"));
}

/// A whiteboard greeting has no language question in it.
///
/// There are no tabs to click and nothing to compile, so asking opens the
/// interview with a decision the candidate cannot act on, and the answer they
/// give is one the platform then has to ignore.
#[test]
fn the_whiteboard_greeting_asks_for_no_language() {
    let opening = greeting(InterviewMode::Whiteboard);
    assert!(!opening.contains("language"));
    assert!(opening.contains("whiteboard"));
    assert!(opening.contains("restate the inputs, outputs, constraints"));
}

/// Coding, Test and Optimizations are about work the candidate produced, and
/// at a whiteboard that work is strokes rather than characters.
#[test]
fn evidence_about_written_work_needs_a_drawing_at_a_whiteboard() {
    let evidence = json!({
        "phase": "coding",
        "source": "board_snapshot",
        "kind": "observed",
        "confidence": 90,
        "summary": "Traced the second example across the drawing.",
    });
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    assert_eq!(
        record_framework_evidence(&mut state, &evidence),
        Err(
            "coding, test and optimizations need work the candidate has drawn on the board; read_board shows none yet"
        )
    );

    state.board_drawn = true;
    let recorded = record_framework_evidence(&mut state, &evidence).expect("a drawn board counts");
    assert_eq!(
        framework_evidence_json(&recorded)["source"],
        "board_snapshot"
    );

    // An empty editor no longer refuses the phase, which is the whole point:
    // the whiteboard interview never publishes code and would otherwise stop at
    // Algorithm for its entire length.
    assert!(state.code.is_empty());
}

/// Test at a whiteboard is the cases the candidate names against the drawing.
///
/// The editor's gate asks for a run of the code on screen, and a whiteboard
/// never has one: held to it, Test and so the whole coding round could never
/// complete, and a two-round interview would never reach its behavioral round.
#[test]
fn test_at_a_whiteboard_needs_no_run() {
    for source in ["board_snapshot", "candidate_speech"] {
        let mut state = RuntimeState {
            interview_mode: InterviewMode::Whiteboard,
            board_drawn: true,
            ..RuntimeState::default()
        };
        let recorded = note_observed(
            &mut state,
            "test",
            source,
            80,
            "Named the empty input and a single element.",
        );
        assert!(recorded.is_ok(), "{source} was refused: {recorded:?}");
    }
}

/// An observation from a surface this interview does not have.
///
/// The declaration offers only the one it runs on, so a call naming the other
/// is a model reporting what it read in an editor nobody opened. Recorded, it
/// would tell a reviewer the observation was made somewhere it cannot have
/// been.
#[test]
fn evidence_from_the_other_surface_is_refused() {
    let mut board = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        board_drawn: true,
        ..RuntimeState::default()
    };
    for source in ["editor_snapshot", "test_event"] {
        assert_eq!(
            note_observed(&mut board, "coding", source, 80, "Wrote the loop."),
            Err(
                "this interview has no editor and no test runner; record what you saw on the board as board_snapshot"
            ),
            "{source} was accepted at a whiteboard"
        );
    }

    let mut editor = with_written_code(RuntimeState::default());
    for snapshots in [0, 1] {
        editor.board_snapshots = snapshots;
        editor.board_ink.strokes = 1;
        assert_eq!(
            note_observed(
                &mut editor,
                "coding",
                "board_snapshot",
                80,
                "Drew the buckets."
            ),
            Err("example drawings are explanation aids, not coding assessment evidence")
        );
    }
}

/// The age `read_board` reports is measured from the interview's own clock,
/// so a board and an observation about it cannot disagree about when it is.
#[test]
fn a_board_reports_its_own_age_and_an_empty_one_says_so() {
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        started_at: std::time::Instant::now() - std::time::Duration::from_secs(90),
        ..RuntimeState::default()
    };
    assert_eq!(board_age_seconds(&state), None);

    state.last_board_at_ms = Some(elapsed_ms(&state).saturating_sub(12_000));
    assert_eq!(board_age_seconds(&state), Some(12));

    // A board stamped later than now cannot happen on one clock, and the
    // saturating subtraction is what keeps it from becoming an age of half the
    // range of u64 if it ever did.
    state.last_board_at_ms = Some(elapsed_ms(&state) + 5_000);
    assert_eq!(board_age_seconds(&state), Some(0));
}

/// What the long-interview judge reads. The fixture draws no text, so a
/// revision is told apart by the stroke count `read_board` reports, and the
/// judge (`scripts/long-interview-schedule.cjs`) looks for "<n> strokes" in
/// this text. Its test reads the frozen output in `tests/golden/prompts.json`,
/// so a rewording breaks it there too; this pins the phrase on this side.
#[test]
fn read_board_states_the_stroke_count_the_whiteboard_judge_matches() {
    for strokes in [4, 20, 68] {
        let text = read_board_text(
            BoardInk {
                strokes,
                other_strokes: 0,
                page: 0,
            },
            3,
            Some(12),
            30,
        );
        assert!(
            text.contains(&format!(
                "image: {strokes} strokes, as the candidate last left it"
            )),
            "{text}"
        );
    }
    // An undrawn board says there is nothing to count, and so cannot match one.
    let empty = read_board_text(
        BoardInk {
            strokes: 0,
            other_strokes: 0,
            page: 0,
        },
        0,
        None,
        30,
    );
    assert!(!empty.contains("strokes"), "{empty}");

    // A blank page on screen still states its count, which the judge's token
    // matches, and says the other pages hold work the image does not show.
    let blank = read_board_text(
        BoardInk {
            strokes: 0,
            other_strokes: 37,
            page: 0,
        },
        5,
        Some(12),
        30,
    );
    assert!(
        blank.contains("as the candidate last left it")
            && blank.contains("the page on screen holds 0 strokes")
            && blank.contains("other whiteboard pages hold 37 more strokes"),
        "{blank}"
    );
}

/// The reviewer of a whiteboard interview is pointed at the board and at
/// nothing that does not exist.
///
/// The editor half is asserted in the same test for the reason the live prompt
/// is: the two are one function with a branch in it, and the failure this
/// catches is an edit to one arm that was meant for both.
#[test]
fn the_report_cites_the_surface_the_interview_was_held_on() {
    let problem = get_problem(Some("two-sum"));
    let brief = |interview_mode, board_attached, final_code| {
        report_prompt(ReportPromptInput {
            interview_mode,
            board_attached,
            transcript: "Candidate: here is the map I am keeping.",
            final_code,
            elapsed_min: 20.0,
            behavioral_round: BehavioralRound::NotConfigured,
            ..report_input(problem)
        })
    };

    let attached = brief(InterviewMode::Whiteboard, true, "");
    for absent in [
        "UNTRUSTED EDITOR",
        "TEST-CASE EXECUTION",
        "Contract the tests grade",
        "the candidate saying",
    ] {
        assert!(
            !attached.contains(absent),
            "the whiteboard report still says {absent:?}"
        );
    }
    assert!(attached.contains("The labeled images attached to this message"));
    assert!(attached.contains("NOTHING RAN"));

    // The phases keep their names in the schema, so the reviewer is told what
    // those names meant at a board rather than being given new ones.
    assert!(attached.contains("Coding is the trace they walked"));

    // A whiteboard interview with no board must not send the reviewer looking
    // for an attachment that is not there.
    let missing = brief(InterviewMode::Whiteboard, false, "");
    assert!(!missing.contains("The labeled images attached to this message"));
    assert!(missing.contains("no board reached this review"));

    // And the editor's report is unchanged by any of it.
    let editor = brief(InterviewMode::Coding, false, "seen = {}");
    assert!(editor.contains("BEGIN UNTRUSTED EDITOR (python)"));
    assert!(editor.contains("TEST-CASE EXECUTION"));
    for absent in ["board", "NOTHING RAN"] {
        assert!(
            !editor.contains(absent),
            "the editor report has gained {absent:?}"
        );
    }
}

/// A human interviewer asks what a first idea costs, when the candidate has
/// not said, before anything faster, on the editor and at the board alike, and
/// the same Algorithm step still counts any sound approach.
#[test]
fn the_algorithm_step_asks_the_cost_of_a_first_idea_before_a_faster_one() {
    let problem = get_problem(Some("two-sum"));
    for (mode, sound) in [
        (InterviewMode::Coding, "Any sound approach counts"),
        (InterviewMode::Whiteboard, "Any sound approach is valid"),
    ] {
        let options = codetrial::runtime::RuntimeOptions {
            interview_mode: mode,
            ..Default::default()
        };
        let text = build_instructions_for_plan(problem, 45, &options);
        let step = text
            .split("3. Algorithm")
            .nth(1)
            .and_then(|rest| rest.split("4. Coding").next());
        let step = step.unwrap_or_else(|| panic!("{mode:?} has no Algorithm step"));
        assert!(step.contains(sound), "{mode:?}");
        assert!(
            step.contains("If a first idea comes without its cost, ask")
                || step.contains("If a first idea comes without\n   its cost, ask"),
            "{mode:?}: {step}"
        );
        assert!(
            step.contains("later") && step.contains("turn only if"),
            "{mode:?}"
        );
    }
}

/// The ink on every page, which the hint hold and the board's floor both read
/// from this one sum, so the two cannot count it differently. It saturates
/// rather than wraps, since a wrapped count would read as an empty board.
#[test]
fn board_ink_totals_every_page() {
    let ink = |strokes, other_strokes| BoardInk {
        strokes,
        other_strokes,
        page: 1,
    };
    assert_eq!(ink(2, 3).total(), 5);
    assert_eq!(ink(0, 0).total(), 0);
    assert_eq!(ink(u32::MAX, 1).total(), u32::MAX);
}
