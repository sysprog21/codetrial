use super::*;
use crate::agent::{CommunicationEvidence, RuntimeState};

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
/// rather than shown, while a null score beside a null note passes.
#[test]
fn a_score_beside_null_evidence_is_refused() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let rounds = ReportRounds {
        behavioral_opened: true,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
    };
    let mut raw = crate::gemini::tests::valid_report();
    let row = raw["frameworkAssessment"]["phases"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| row["score"].is_number())
        .expect("a scored phase");
    row["evidence"] = serde_json::Value::Null;
    let card = final_report(
        Some(&raw),
        0,
        None,
        problem,
        rounds,
        InterviewMode::Coding,
        false,
    );
    assert_eq!(card["incomplete"], true, "a score without evidence: {card}");

    let row = raw["frameworkAssessment"]["phases"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| row["evidence"].is_null())
        .unwrap();
    row["score"] = serde_json::Value::Null;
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
        "null with null passes: {card}"
    );
}

/// Blank evidence is no evidence: a score beside an empty or whitespace note
/// goes back for repair as one beside null does.
#[test]
fn a_score_beside_blank_evidence_is_refused() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let rounds = ReportRounds {
        behavioral_opened: true,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
    };
    for blank in ["", "   "] {
        let mut raw = crate::gemini::tests::valid_report();
        let row = raw["frameworkAssessment"]["phases"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["score"].is_number())
            .expect("a scored phase");
        row["evidence"] = blank.into();
        let card = final_report(
            Some(&raw),
            0,
            None,
            problem,
            rounds,
            InterviewMode::Coding,
            false,
        );
        assert_eq!(card["incomplete"], true, "{blank:?}: {card}");
    }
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
