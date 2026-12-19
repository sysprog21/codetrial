//! What the evidence ledger renders into each prompt view, split from the
//! reducer tests in `evidence.rs`, which declares this file by path.

use super::*;

/// The claim `prompt_view` makes: bounded by construction. Every line it
/// writes is a fixed sentence over counts, the coverage lists and the capped
/// conversation sequence, so the largest ledger the caps allow -- every
/// coverage phase, a full sequence, every diagnostic category, hints and a
/// change line -- still renders small. Measured rather than argued, because a
/// field added later could make the argument false.
#[test]
fn the_prompt_view_is_bounded_by_construction() {
    let mut ledger = EvidenceLedger::default();
    ledger.set_uncovered_coverage([
        "repeat",
        "example",
        "approach",
        "code",
        "test",
        "optimize",
        "situation",
        "task",
        "action",
        "result",
    ]);
    for index in 0u64..40 {
        let code = format!("value{index} = [1, 2]\nif value{index}:\n    pass\n");
        let previous = format!("value{} = [1, 2]\n", index.saturating_sub(1));
        ledger.record_code_with_analysis(
            Some(index),
            index,
            "python",
            &code,
            true,
            analyze_code("python", &previous, &code),
        );
        ledger.record_test(
            Some(index),
            index,
            &serde_json::json!({
                "passed": 1,
                "total": 99,
                "setupError": "x",
                "failures": [{ "label": "a", "error": "b", "expected": "c", "got": "d" }],
            }),
        );
        ledger.record_conversation_turn(index, "candidate");
    }
    for category in [
        "syntax",
        "type",
        "linker",
        "compile",
        "runtime_signal",
        "timeout",
        "warning",
        "other",
    ] {
        ledger.record_test(Some(99), 99, &setup_failure(category));
    }
    ledger.record_hint(100, true, super::super::evidence::HintOutcome::Given);
    ledger.record_hint(101, false, super::super::evidence::HintOutcome::Given);
    ledger.record_hint(102, true, super::super::evidence::HintOutcome::LadderUsed);
    for purpose in [ViewFor::Watch, ViewFor::Interim, ViewFor::Report] {
        let view = ledger.prompt_view(purpose).join("\n");
        assert!(
            view.len() <= 700,
            "{purpose:?}, {} bytes:\n{view}",
            view.len()
        );
    }
}

/// Each prompt gets the lines the rest of it does not state, and all of them
/// whole: a watch prompt carries the code and goes to a session holding the
/// conversation, the interim review carries the code and a transcript window,
/// and the report carries the code, the transcript, the last run and the hints.
#[test]
fn each_prompt_gets_only_the_lines_it_does_not_already_state() {
    let mut ledger = EvidenceLedger::default();
    ledger.set_uncovered_coverage(["repeat", "example"]);
    ledger.record_coverage(500, "repeat");
    let mut previous = String::new();
    for (receipt, code) in [(1_000, "x = 1\n"), (2_000, "x = 2\n"), (3_000, "x = 1\n")] {
        let analysis = analyze_code("python", &previous, code);
        ledger.record_code_with_analysis(None, receipt, "python", code, true, analysis);
        previous = code.to_string();
    }
    ledger.record_test(Some(4), 4_000, &failing_run(1));
    ledger.record_test(Some(5), 5_000, &failing_run(1));
    ledger.record_test(Some(6), 6_000, &setup_failure("syntax"));
    ledger.record_test(Some(6), 6_500, &setup_failure("compile"));
    ledger.record_hint(7_000, true, super::super::evidence::HintOutcome::Given);
    ledger.record_hint(7_100, false, super::super::evidence::HintOutcome::Given);
    ledger.record_hint(7_200, true, super::super::evidence::HintOutcome::LadderUsed);
    ledger.record_conversation_turn(8_000, "candidate");
    ledger.record_lifecycle(9_000, LifecycleTransition::BehavioralStarted);

    let code = "code: python, 3 candidate edits, 3 changed the program, parses, last edit code, returned to an earlier buffer 1 times";
    let history = "the same failure 2 runs in a row, 2 runs failed to start, 1 edit-and-run cycles";
    let tests = format!("tests: browser-reported claims (unverified): 1 of 3 passing, {history}");
    let diagnostics = "diagnostics: browser-reported claims (unverified): syntax 1, compile 1";
    let hints = "hints: 2 requested, 1 volunteered, 1 withheld, ladder at rung 1";
    let session = "session: behavioral round started";
    assert_eq!(
        ledger.prompt_view(ViewFor::Watch),
        [
            tests.as_str(),
            diagnostics,
            hints,
            "phases covered: repeat; not yet: example",
            session,
        ]
    );
    assert_eq!(
        ledger.prompt_view(ViewFor::Interim),
        [
            code,
            tests.as_str(),
            diagnostics,
            "last program change: 6 s before the latest event",
            hints,
            session,
        ]
    );
    assert_eq!(
        ledger.prompt_view(ViewFor::Report),
        [
            code,
            &format!("tests: browser-reported claims (unverified): {history}"),
            diagnostics,
            session,
        ]
    );
}
