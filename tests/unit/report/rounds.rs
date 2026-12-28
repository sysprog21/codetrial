use super::*;
use crate::agent::{CommunicationEvidence, EditorExplanation, RuntimeState};

fn spoke(state: &mut RuntimeState, speech: &str) {
    state.transcript.push(format!("Candidate: {speech}"));
    state
        .evidence_ledger
        .record_conversation_turn(1_000, "candidate");
}

/// A turn the recognizer returned in another script is hidden from the report
/// model, so it is no communication evidence. Counting it would require a
/// numeric communication score the prompt tells the model not to invent.
#[test]
fn communication_is_assessed_only_from_a_turn_the_report_can_read() {
    let mut state = RuntimeState::default();
    assert_eq!(
        ReportRounds::of(&state).communication_evidence,
        CommunicationEvidence::NoSpeech
    );
    spoke(
        &mut state,
        "αυτό δεν αναγνωρίστηκε από τον αναγνωριστή ομιλίας καθόλου",
    );
    assert_eq!(state.evidence_ledger.conversation.candidate_turns, 1);
    assert!(
        ReportRounds::of(&state).communication_evidence == CommunicationEvidence::Insufficient,
        "the only turn is one the report hides"
    );
    spoke(
        &mut state,
        "I would store the values I have already seen in a hash map so I can look up each complement in constant time.",
    );
    assert!(ReportRounds::of(&state).communication_assessed());
}

#[test]
fn cancelled_interviewer_turn_expires_after_two_delivered_turns() {
    let question = "Explain why your solution keeps the original indices and how it finds a matching complement without scanning the entire array again.";
    let mut state = RuntimeState {
        transcript: vec![
            format!("Interviewer: {question}"),
            "Interviewer: What constraints should we consider?".into(),
            "Interviewer: How would you test duplicate values?".into(),
        ],
        ..RuntimeState::default()
    };
    state.interviewer_delivery.uncertain.insert(0);
    spoke(&mut state, question);
    assert_eq!(
        ReportRounds::of(&state).communication_evidence,
        CommunicationEvidence::Sufficient
    );
}

#[test]
fn recent_echo_of_cancelled_output_does_not_qualify() {
    let question = "Explain why your solution keeps the original indices and how it finds a matching complement without scanning the entire array again.";
    let mut state = RuntimeState::default();
    state.transcript.push(format!("Interviewer: {question}"));
    state.interviewer_delivery.uncertain.insert(0);
    spoke(&mut state, question);
    assert_eq!(
        ReportRounds::of(&state).communication_evidence,
        CommunicationEvidence::Insufficient
    );
}

#[test]
fn echo_of_cancelled_output_after_behavioral_marker_does_not_qualify() {
    let mut state = RuntimeState {
        behavioral_round_started: true,
        behavioral_round_transcript_start: 1,
        transcript: vec![
            "Interviewer: Describe your approach.".into(),
            "Interviewer: Can you explain how your solution handles duplicate values?".into(),
            "Interviewer: What other constraints matter?".into(),
        ],
        ..RuntimeState::default()
    };
    state.interviewer_delivery.uncertain.insert(1);
    spoke(
        &mut state,
        "I store each value in a hash table and check it before inserting the next one",
    );
    spoke(&mut state, "how your solution handles duplicate");
    assert_eq!(
        ReportRounds::of(&state).communication_evidence,
        CommunicationEvidence::Insufficient
    );
}

#[test]
fn only_sufficient_evidence_with_null_score_logs_unassessed_communication() {
    for (evidence, score, expected) in [
        (
            CommunicationEvidence::Sufficient,
            serde_json::Value::Null,
            true,
        ),
        (
            CommunicationEvidence::Sufficient,
            serde_json::json!(80),
            false,
        ),
        (
            CommunicationEvidence::NoSpeech,
            serde_json::Value::Null,
            false,
        ),
        (
            CommunicationEvidence::Insufficient,
            serde_json::Value::Null,
            false,
        ),
    ] {
        let rounds = ReportRounds {
            communication_evidence: evidence,
            editor_explanation: None,
            behavioral_opened: false,
            follow_up_release: crate::agent::FollowUpRelease::Withheld,
        };
        let report = serde_json::json!({ "communicationScore": score });
        assert_eq!(
            communication_left_unassessed(rounds, &report),
            expected,
            "{evidence:?}: {report}"
        );
    }
}

/// The grader writes the evidence behind each phase before its score, the way
/// a human grader points to what they saw; the field is for the grader alone,
/// so the stored report holds phase and score only, as before.
#[test]
fn a_phase_row_may_carry_its_evidence_and_the_report_drops_it() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let mut raw = crate::gemini::tests::valid_report();
    for row in raw["frameworkAssessment"]["phases"].as_array_mut().unwrap() {
        row.as_object_mut()
            .unwrap()
            .insert("evidence".to_string(), serde_json::json!("They said it."));
    }
    let rounds = ReportRounds {
        behavioral_opened: true,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
        editor_explanation: None,
    };
    let card = final_report(
        Some(&raw),
        0,
        None,
        problem,
        rounds,
        InterviewMode::Coding,
        false,
    );
    assert!(
        card.get("incomplete").is_none(),
        "evidence is accepted: {card}"
    );
    for row in card["frameworkAssessment"]["phases"].as_array().unwrap() {
        assert!(
            row.get("evidence").is_none(),
            "the stored row drops it: {row}"
        );
    }
    let schema = report_response_schema(true);
    let ordering = &schema["properties"]["frameworkAssessment"]["properties"]["phases"]["items"]["propertyOrdering"];
    assert_eq!(
        ordering,
        &serde_json::json!(["phase", "evidence", "score"]),
        "evidence comes before the score"
    );
}

/// The grader is told to leave a phase's score null when it can point to no
/// evidence for it; a score it gave anyway, beside a null note, is refused
/// rather than shown, as is one beside an empty or whitespace note, while a
/// null score beside a null note passes.
#[test]
fn a_score_without_evidence_is_refused() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let rounds = ReportRounds {
        behavioral_opened: true,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
        editor_explanation: None,
    };
    let mut raw = crate::gemini::tests::valid_report();
    let scored = raw["frameworkAssessment"]["phases"]
        .as_array()
        .unwrap()
        .iter()
        .position(|row| row["score"].is_number())
        .expect("a scored phase");
    let card = |raw: &serde_json::Value| {
        final_report(
            Some(raw),
            0,
            None,
            problem,
            rounds,
            InterviewMode::Coding,
            false,
        )
    };
    for none in ["".into(), "   ".into(), serde_json::Value::Null] {
        raw["frameworkAssessment"]["phases"][scored]["evidence"] = none.clone();
        let card = card(&raw);
        assert_eq!(card["incomplete"], true, "{none:?}: {card}");
    }

    raw["frameworkAssessment"]["phases"][scored]["score"] = serde_json::Value::Null;
    let card = card(&raw);
    assert!(
        card.get("incomplete").is_none(),
        "null with null passes: {card}"
    );
}

/// A validation error names the field it refuses, and an unknown field's name
/// is the model's own text: neither a line break in it nor its length reaches
/// the log.
#[test]
fn an_incomplete_report_is_logged_on_one_bounded_line() {
    let line = incomplete_line("refused", &["$.x\nforged: unknown field".to_string()]);
    assert_eq!(
        line,
        "codetrial report_incomplete reason=refused | $.x\\nforged: unknown field"
    );
    let long = vec!["x".repeat(10_000); 40];
    assert!(incomplete_line("refused", &long).len() < 6 * (MAX_ERROR_CHARS + 10));
}

/// A report the validator accepts when the candidate never spoke: no
/// communication score or feedback, and no plan item on a STAR phase.
fn unspoken_report() -> serde_json::Value {
    let mut raw = crate::gemini::tests::valid_report();
    raw["communicationScore"] = serde_json::Value::Null;
    raw["communicationFeedback"]["strengths"] = serde_json::json!([]);
    raw["communicationFeedback"]["improvements"] = serde_json::json!([]);
    raw["improvementPlan"].as_array_mut().unwrap().truncate(2);
    raw
}

fn phase_score(report: &serde_json::Value, phase: &str) -> serde_json::Value {
    report["frameworkAssessment"]["phases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["phase"] == phase)
        .map(|row| row["score"].clone())
        .unwrap()
}

fn silent_rounds(behavioral_opened: bool, written: EditorExplanation) -> ReportRounds {
    ReportRounds {
        behavioral_opened,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: CommunicationEvidence::NoSpeech,
        editor_explanation: Some(written),
    }
}

const NOTHING_WRITTEN: EditorExplanation = EditorExplanation {
    repeat: false,
    algorithm: false,
    optimizations: false,
};

/// A comment or docstring of the candidate's own in the final code, which
/// speaks for both plan phases but not for Repeat.
const EXPLAINED: EditorExplanation = EditorExplanation {
    repeat: false,
    algorithm: true,
    optimizations: true,
};

/// Whether the editor gives the plan phases something to score, which a
/// comment in the final code does for both at once.
fn plan(state: &RuntimeState) -> bool {
    ReportRounds::of(state)
        .editor_explanation
        .is_some_and(|written| {
            assert_eq!(written.algorithm, written.optimizations, "{written:?}");
            written.algorithm
        })
}

/// The Repeat, Algorithm and Optimizations scores that are left after
/// validating `unspoken_report` under `rounds` and `mode`.
fn explanation_scores(rounds: ReportRounds, mode: InterviewMode) -> [serde_json::Value; 3] {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let report = validate_report_for_round(&unspoken_report(), problem, rounds, mode, false)
        .unwrap_or_else(|errors| panic!("{rounds:?} {mode:?}: {errors:?}"));
    ["Repeat", "Algorithm", "Optimizations"].map(|phase| phase_score(&report, phase))
}

/// Repeat, Algorithm and Optimizations score only what the candidate said or
/// wrote about each (#1159). A candidate who never spoke and left no comment
/// of their own in the editor said and wrote nothing about them, so their
/// scores are cleared whatever the grader cited, while the phases the code
/// and its runs speak for, and the decision, stay the grader's.
#[test]
fn a_silent_candidate_with_no_comment_has_no_explanation_scores() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    for behavioral_opened in [true, false] {
        let report = validate_report_for_round(
            &unspoken_report(),
            problem,
            silent_rounds(behavioral_opened, NOTHING_WRITTEN),
            InterviewMode::Coding,
            false,
        )
        .expect("a silent report is accepted");
        for phase in ["Repeat", "Algorithm", "Optimizations"] {
            assert!(
                phase_score(&report, phase).is_null(),
                "{phase}, behavioral {behavioral_opened}: {report}"
            );
        }
        for phase in ["Example", "Coding", "Test"] {
            assert_eq!(phase_score(&report, phase), 75, "{phase}: {report}");
        }
        assert_eq!(report["decision"], "HIRE");
        assert_eq!(report["codingScore"], 82);
    }
}

/// A grader asked to score a silent candidate has nothing to cite, so it may
/// score an explanation phase beside a null evidence note. Validation refuses
/// that, and a repair could only end in the score cleared here, so the rows
/// the editor leaves unscored are cleared before validation and accepted;
/// a row the editor does speak for is still refused.
#[test]
fn an_uncited_explanation_score_is_cleared_rather_than_repaired() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let mut raw = unspoken_report();
    for row in raw["frameworkAssessment"]["phases"].as_array_mut().unwrap() {
        if row["phase"] == "Algorithm" {
            row["evidence"] = serde_json::Value::Null;
            row["score"] = 80.into();
        }
    }
    let report = validate_report_for_round(
        &raw,
        problem,
        silent_rounds(true, NOTHING_WRITTEN),
        InterviewMode::Coding,
        false,
    )
    .expect("an uncited score the editor leaves unscored is cleared, not refused");
    assert!(phase_score(&report, "Algorithm").is_null(), "{report}");
    let errors = validate_report_for_round(
        &raw,
        problem,
        silent_rounds(true, EXPLAINED),
        InterviewMode::Coding,
        false,
    )
    .expect_err("a phase the editor speaks for keeps the evidence rule");
    assert!(
        errors
            .iter()
            .any(|error| error.contains("expected null when evidence is null")),
        "{errors:?}"
    );
}

/// A short transcript can state an approach, and so can a board, so the
/// editor is not read for either and nothing is cleared. An editor that was
/// not read is not one that holds nothing, so rounds that never read it clear
/// nothing beside `NoSpeech` either.
#[test]
fn speech_or_a_board_leaves_explanation_scores_to_the_grader() {
    use CommunicationEvidence::{Insufficient, NoSpeech};
    let problem = crate::agent::get_problem(Some("two-sum"));
    for (evidence, mode) in [
        (Insufficient, InterviewMode::Coding),
        (NoSpeech, InterviewMode::Whiteboard),
        (NoSpeech, InterviewMode::Coding),
    ] {
        let unread = ReportRounds {
            communication_evidence: evidence,
            editor_explanation: None,
            ..silent_rounds(true, NOTHING_WRITTEN)
        };
        assert_eq!(
            explanation_scores(unread, mode),
            [75, 75, 75],
            "{evidence:?} {mode:?}"
        );
    }
    let spoken = ReportRounds {
        communication_evidence: CommunicationEvidence::Sufficient,
        editor_explanation: None,
        ..silent_rounds(true, NOTHING_WRITTEN)
    };
    let report = validate_report_for_round(
        &crate::gemini::tests::valid_report(),
        problem,
        spoken,
        InterviewMode::Coding,
        false,
    )
    .expect("a spoken report is accepted");
    for phase in ["Repeat", "Algorithm", "Optimizations"] {
        assert_eq!(phase_score(&report, phase), 75, "{phase}: {report}");
    }
}

/// Bundle 51 credits a written restatement only through a recorded
/// `editor_snapshot` Repeat row, so a comment in the final code keeps the
/// plan phases scorable but not Repeat, and each recorded row keeps its own
/// phase alone.
#[test]
fn a_silent_candidates_phase_needs_its_own_recorded_row() {
    let null = || serde_json::Value::Null;
    for (written, scores) in [
        (EXPLAINED, [null(), 75.into(), 75.into()]),
        (
            EditorExplanation {
                repeat: true,
                ..NOTHING_WRITTEN
            },
            [75.into(), null(), null()],
        ),
        (
            EditorExplanation {
                algorithm: true,
                ..NOTHING_WRITTEN
            },
            [null(), 75.into(), null()],
        ),
        (
            EditorExplanation {
                optimizations: true,
                ..NOTHING_WRITTEN
            },
            [null(), null(), 75.into()],
        ),
        (
            EditorExplanation {
                repeat: true,
                ..EXPLAINED
            },
            [75.into(), 75.into(), 75.into()],
        ),
    ] {
        assert_eq!(
            explanation_scores(silent_rounds(true, written), InterviewMode::Coding),
            scores,
            "{written:?}"
        );
    }
}

fn python_state(starter: &str) -> RuntimeState {
    let mut state = RuntimeState {
        language: "python".into(),
        ..RuntimeState::default()
    };
    state.code_templates.insert("python".into(), starter.into());
    state
}

/// What the editor shows the report, read with the phase judge's starter cut,
/// so a comment the starter served is not the candidate's and one they typed
/// is, though only for the plan phases.
#[test]
fn only_a_comment_beyond_the_starter_is_the_candidates() {
    let mut state =
        python_state("def two_sum(nums, target):\n    # Write your solution here\n    pass\n");
    let body = "    seen = {}\n    for i, value in enumerate(nums):\n        if target - value in seen:\n            return [seen[target - value], i]\n        seen[value] = i\n";
    state.code = format!("def two_sum(nums, target):\n    # Write your solution here\n{body}");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "starter only"
    );
    state.code = format!("def two_sum(nums, target):\n{body}");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "no comment"
    );
    state.code =
        format!("def two_sum(nums, target):\n    # store each value's index, one pass\n{body}");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(EXPLAINED),
        "their own"
    );
}

/// Only a candidate who wrote nothing of their own has nothing to score: one
/// word, code commented out or a comment in another script is the candidate's,
/// and the grader, who reads it, decides whether it explains anything. Past the
/// judge's window only words the starter never holds are counted.
#[test]
fn any_word_of_their_own_leaves_the_comment_to_the_grader() {
    let mut state = python_state("def two_sum(nums, target):\n    # Write your solution here\n");
    let body = "def two_sum(nums, target):\n    return [0, 1]\n";
    let filler = "x = 0\n".repeat(2048);
    for (comment, theirs) in [
        ("# Write your solution here", false),
        ("# done", true),
        ("# here", true),
        ("# print(nums)", true),
        ("# \u{3c4}\u{3ad}\u{3bb}\u{3bf}\u{3c2}", true),
    ] {
        state.code = format!("{body}{comment}\n");
        assert_eq!(plan(&state), theirs, "{comment}");
    }
    state.code = format!("{body}{filler}# done\n");
    assert!(plan(&state), "a word of their own past the window");
    state.code = format!("{body}{filler}# here\n");
    assert!(!plan(&state), "a starter word past the window");
}

/// A Python docstring is the candidate's writing too, single or triple
/// quoted, with the starter's own docstring cut out the way its comments are.
/// A string that does not open a statement is data, not a docstring.
#[test]
fn only_a_docstring_beyond_the_starter_is_the_candidates() {
    let mut state =
        python_state("def flatten(items):\n    \"\"\"Return the items in order.\"\"\"\n    pass\n");
    let body = "    out = []\n    for item in items:\n        out.append(item)\n    return out\n";
    state.code = format!("def flatten(items):\n    \"\"\"Return the items in order.\"\"\"\n{body}");
    assert!(!plan(&state), "starter docstring");
    state.code = format!(
        "def flatten(items):\n    \"\"\"One pass, appending each item, O(n).\"\"\"\n{body}"
    );
    assert!(plan(&state), "their own");
    for quote in ['"', '\''] {
        state.code = format!("def flatten(items):\n    {quote}Use a list, O(n).{quote}\n{body}");
        assert!(plan(&state), "their own, single-quoted {quote}");
        state.code = format!("def flatten(items):\n    note = {quote}one pass{quote}\n{body}");
        assert!(!plan(&state), "a single-quoted literal assigned {quote}");
    }
    state.code = format!(
        "def flatten(items):\n    expected = \"\"\"one two\nthree four\"\"\"\n    print(\"\"\"a b c\"\"\")\n    print(\n        \"\"\"d e f\"\"\"\n    )\n{body}    return \"\"\"abc\"\"\"\n"
    );
    assert!(!plan(&state), "data literals");
    state.code = format!(
        "def flatten(items):\n    expected = \\\n        \"\"\"one pass with a dict\"\"\"\n{body}"
    );
    assert!(!plan(&state), "a literal on a continued line");
    state.code =
        format!("def flatten(items):\r\n    expected = \\\r\n        \"one pass\"\r\n{body}");
    assert!(!plan(&state), "a literal on a continued line, CRLF");
    state.code = format!("def flatten(items):\r\n    \"\"\"One pass, O(n).\"\"\"\r\n{body}");
    assert!(plan(&state), "their own, CRLF");
    for prefix in ["r", "F", "Rb"] {
        state.code =
            format!("def flatten(items):\n    {prefix}\"\"\"One pass, O(n).\"\"\"\n{body}");
        assert!(plan(&state), "their own, prefixed {prefix}");
        state.code = format!(
            "def flatten(items):\n    {prefix}\"\"\"Return the items in order.\"\"\"\n{body}"
        );
        assert!(!plan(&state), "the starter's, prefixed {prefix}");
    }
    state.code = format!("def flatten(items):\n    note = r\"\"\"one pass\"\"\"\n{body}");
    assert!(!plan(&state), "a prefixed literal assigned");
    state.code = format!("def flatten(items):\n    rb\n    \"\"\"One pass, O(n).\"\"\"\n{body}");
    assert!(plan(&state), "prefix letters on the line above");
}

/// A comment the phase judge recorded for an explanation phase is the
/// candidate's writing for that phase even after they overwrote it with
/// code, and for that phase alone: a Repeat row for Repeat, an Algorithm row
/// for Algorithm, an Optimizations row for Optimizations. A skipped row, or one
/// for a phase the code speaks for, is not.
#[test]
fn a_recorded_comment_survives_its_deletion_from_the_code() {
    use crate::agent::{EvidenceKind, EvidenceSource, FrameworkEvidence, FrameworkPhase};
    let mut state = RuntimeState {
        language: "python".into(),
        code: "def two_sum(nums, target):\n    return [0, 1]\n".into(),
        ..RuntimeState::default()
    };
    let row = |phase, kind| FrameworkEvidence {
        at_ms: 1,
        phase,
        source: EvidenceSource::EditorSnapshot,
        kind,
        confidence: 90,
        summary: "given nums and a target, return the two distinct indices".into(),
        framework_version: 1,
    };
    state.framework_evidence = vec![
        row(FrameworkPhase::Repeat, EvidenceKind::Skipped),
        row(FrameworkPhase::Coding, EvidenceKind::Observed),
    ];
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "no recorded comment"
    );
    state
        .framework_evidence
        .push(row(FrameworkPhase::Repeat, EvidenceKind::Observed));
    let rounds = ReportRounds::of(&state);
    assert_eq!(
        rounds.communication_evidence,
        CommunicationEvidence::NoSpeech
    );
    assert_eq!(
        explanation_scores(rounds, InterviewMode::Coding),
        [75.into(), serde_json::Value::Null, serde_json::Value::Null]
    );
    state.framework_evidence.pop();
    for (phase, written) in [
        (
            FrameworkPhase::Algorithm,
            EditorExplanation {
                algorithm: true,
                ..NOTHING_WRITTEN
            },
        ),
        (
            FrameworkPhase::Optimizations,
            EditorExplanation {
                optimizations: true,
                ..NOTHING_WRITTEN
            },
        ),
    ] {
        state.framework_evidence[0] = row(phase, EvidenceKind::Observed);
        assert_eq!(
            ReportRounds::of(&state).editor_explanation,
            Some(written),
            "{phase:?}"
        );
    }
}

/// The grader reads the whole final code, so a comment past the phase
/// judge's window still counts as the candidate's when it holds a word the
/// starter's comments do not. Only a comment made wholly of the starter's
/// words needs the quadratic cut, and that is read in the judge's window.
#[test]
fn a_comment_past_the_judge_window_is_read_whole_unless_all_starter_words() {
    let mut state = python_state("def two_sum(nums, target):\n    # Write your solution here\n");
    let filler = "x = 0\n".repeat(2048);
    state.code = format!("{filler}# store each value's index, one pass\n");
    assert!(plan(&state), "a word of their own");
    state.code = "# here your solution write".into();
    assert!(
        plan(&state),
        "starter words reordered, last line, no newline"
    );
    let line = "# here your solution write";
    let pad = "x".repeat(6 * 1024 - line.len() - 1);
    state.code = format!("{pad}\n{line}\nreturn 0\n");
    assert!(
        plan(&state),
        "starter words reordered, window ends with the line"
    );
    let given = "    # Write your solution here";
    let pad = "x".repeat(6 * 1024 - given.len() - 10);
    state.code = format!("{pad}\n{given}\nreturn 0 if nums else 1\n");
    assert!(!plan(&state), "the starter line whole before the cut line");
    state.code = format!("{filler}# here your solution write\n");
    assert!(!plan(&state), "starter words reordered, past the window");
    state.code = format!("# here\n{filler}# memoize\n");
    assert!(plan(&state), "one word in the window and one past it");
}

/// A silent candidate at an editor in `language`, with no starter.
fn blank_starter(language: &str) -> RuntimeState {
    let mut state = RuntimeState {
        language: language.into(),
        ..RuntimeState::default()
    };
    state.code_templates.insert(language.into(), String::new());
    state
}

/// The comments are read from the parse tree, so a JavaScript regex that ends
/// in an escaped slash is code, not a `//` comment of the candidate's own.
#[test]
fn an_escaped_slash_in_a_regex_opens_no_comment() {
    let mut state = blank_starter("javascript");
    state.code =
        "function valid(url) {\n  const ok = /^https?:\\/\\//.test(url);\n  return ok;\n}\n".into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN)
    );
    state.code.push_str("// test the scheme once\n");
    assert_eq!(ReportRounds::of(&state).editor_explanation, Some(EXPLAINED));
}

/// A quote or a `/*` inside a regex literal opens nothing, so the candidate's
/// comment after it is still read, and a comment marker inside a template
/// literal, a Java text block or a C++ raw string is not a comment.
#[test]
fn a_quote_in_a_regex_hides_no_comment_past_its_line() {
    let mut state = blank_starter("javascript");
    for line in ["const pattern = /['\"]/;", "s = s.replace(/'/g, \"\");"] {
        state.code = format!("{line}\n// one pass, remember each index\n");
        assert_eq!(
            ReportRounds::of(&state).editor_explanation,
            Some(EXPLAINED),
            "{line}"
        );
    }

    let regex = "const separator = /[/*]/;\n";
    state.code = format!("{regex}return separator.test(input);\n");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "unclosed block comment"
    );
    state.code = format!("{regex}// one pass with a hash map\nfunction f() {{ return 1; }}\n");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(EXPLAINED),
        "a comment after the regex"
    );
    state.code = "const page = `a\n// not a comment\n`;\n".into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "template literal"
    );
    let mut state = blank_starter("java");
    state.code = "String page = \"\"\"\n    // not a comment\n    \"\"\";\n".into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "text block"
    );
    let mut state = blank_starter("cpp");
    state.code =
        "std::string page = R\"(\n  // header row\n  /api/*\n)\";\nint main() { return 0; }\n"
            .into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "raw string"
    );
    state.code.push_str("// one pass over the rows\n");
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(EXPLAINED),
        "a comment after the raw string"
    );
    let mut state = blank_starter("javascript");
    state.code = "\"use strict\";\nconst seen = new Set();\n".into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(NOTHING_WRITTEN),
        "only Python has docstrings"
    );
}

/// The phase judge is shown the same window its quotes and the report's count
/// are checked against: a line the 6 KiB cut ends inside keeps its whole words
/// up to the cut, and only a starter line the cut ends inside is left out,
/// since its head would read as the candidate's words.
#[test]
fn the_judge_is_shown_the_window_its_quotes_are_checked_against() {
    let given = "def two_sum(nums, target):\n    # Write your solution here\n    pass\n";
    let mut state = python_state(given);
    let shown = |state: &mut RuntimeState| {
        crate::agent::take_phase_judge_window(state, crate::agent::get_problem(Some("two-sum")))
    };
    let omitted = |head: &str| format!("{head}\n(remainder of the editor omitted)");

    // One long comment under the starter, restating the problem at its start.
    state.code = format!("{given}# return the two indices {}\n", "word ".repeat(1300));
    let cut = &state.code[..6 * 1024];
    let expected = omitted(&cut[..cut.rfind(' ').unwrap()]);
    let prompt = shown(&mut state);
    assert!(prompt.contains(&expected), "{prompt}");

    // A starter line the cut ends inside reaches neither.
    let pad = "x".repeat(6 * 1024 - 10);
    state.code = format!("{pad}\n    # Write your solution here\n");
    let prompt = shown(&mut state);
    assert!(prompt.contains(&omitted(&pad)), "{prompt}");
    assert!(
        !prompt.contains("# Wri"),
        "the cut starter line reached the judge"
    );

    // A line longer than the cut is judged on its whole words up to the cut,
    // first in the editor or under a starter line, indented or not, and on the
    // bytes up to the cut when it has no word break past its indent.
    let spaced = format!("x = [{}]\n", "1, ".repeat(3 * 1024));
    let minified = format!("{}\n", "x++;".repeat(2000));
    for above in ["", "class Solution:\n", "class Solution:\n    "] {
        for long in [&spaced, &minified] {
            state.code = format!("{above}{long}");
            let cut = &state.code[..6 * 1024];
            let expected = omitted(if long == &spaced {
                &cut[..cut.rfind(' ').unwrap()]
            } else {
                cut
            });
            let prompt = shown(&mut state);
            assert!(prompt.contains(&expected), "{above:?} {}", &long[..8]);
        }
    }
}

/// The editor is read only when it can clear a score: a candidate who spoke
/// or drew is never silent here, so their comments are not cut at all.
#[test]
fn the_editor_is_read_only_for_a_silent_candidate_at_an_editor() {
    let mut state = python_state("");
    state.code = "# store each value's index, one pass\n".into();
    assert_eq!(
        ReportRounds::of(&state).editor_explanation,
        Some(EXPLAINED),
        "silent"
    );
    state.interview_mode = InterviewMode::Whiteboard;
    assert_eq!(ReportRounds::of(&state).editor_explanation, None, "board");
    state.interview_mode = InterviewMode::Coding;
    spoke(
        &mut state,
        "I keep a map from each value to its index and look up the complement",
    );
    let rounds = ReportRounds::of(&state);
    assert_ne!(
        rounds.communication_evidence,
        CommunicationEvidence::NoSpeech
    );
    assert_eq!(rounds.editor_explanation, None, "spoken");
}
