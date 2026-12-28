use serde_json::json;

use super::plan_key;
use crate::agent::{InterviewMode, get_problem, sanitize_example_drawing_candidate};

/// The key forgives case, spacing and a final period, including the blank a
/// stripped period leaves behind.
#[test]
fn a_plan_key_forgives_case_spacing_and_a_final_period() {
    assert_eq!(plan_key("Improve  X ."), "improve x");
    assert_eq!(plan_key("improve x"), "improve x");
    assert_eq!(plan_key("Improve X.."), "improve x");
    assert_ne!(plan_key("Improve X"), plan_key("Improve Y"));
}

/// Two improvements that differ only in case or a final period are one key, so
/// a weakness cannot say which it means. It is left for validation to refuse,
/// as the validator's own matching leaves it, and does not take whichever
/// replacement happened to be written last.
#[test]
fn a_weakness_two_replaced_improvements_could_name_is_left_unresolved() {
    let drawing = "Draw a diagram of the pointer moves before coding.";
    let report = json!({
        "summary": "You explained a map-based approach.",
        "codingFeedback": {
            "strengths": ["Correct core"],
            "improvements": [drawing, drawing.to_lowercase().trim_end_matches('.')]
        },
        "improvementPlan": [{"weakness": drawing}]
    });
    let (clean, _) = sanitize_example_drawing_candidate(
        report,
        get_problem(Some("two-sum")),
        InterviewMode::Coding,
        true,
    );
    let notes = clean["codingFeedback"]["improvements"].as_array().unwrap();
    let weakness = clean["improvementPlan"][0]["weakness"].as_str().unwrap();
    assert_ne!(notes[0], notes[1], "each item has its own omission note");
    assert!(
        notes.iter().all(|note| note != weakness),
        "{weakness:?} took one of {notes:?}"
    );
}

/// Two feedback items can differ only in the drawing sentence taken out of
/// them. What is left is one text twice, which the validator refuses as a
/// duplicate, so the second becomes its omission note and the plan item that
/// names it follows it.
#[test]
fn items_a_removed_drawing_sentence_told_apart_stay_apart() {
    let rounds = crate::agent::ReportRounds {
        behavioral_opened: true,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
        editor_explanation: None,
    };
    let problem = get_problem(Some("two-sum"));
    let mut raw = crate::gemini::tests::valid_report();
    for kind in ["strengths", "improvements"] {
        for (at, drawn) in ["Your sketch was clear.", "Your diagram was clear."]
            .iter()
            .enumerate()
        {
            let text = format!("State the {kind} of the map. {drawn}");
            if kind == "improvements" {
                raw["improvementPlan"][at]["weakness"] = json!(text);
            }
            raw["codingFeedback"][kind][at] = json!(text);
        }
    }
    let (clean, _) = sanitize_example_drawing_candidate(raw, problem, InterviewMode::Coding, true);
    assert_eq!(
        clean["codingFeedback"]["improvements"],
        json!([
            "State the improvements of the map.",
            "Additional implementation feedback item 2 was omitted from this report."
        ])
    );
    crate::agent::validate_report_for_round(&clean, problem, rounds, InterviewMode::Coding, true)
        .expect("the cleaned report is valid");
}

/// Only a repeat the validator refuses is a repeat: the two strengths lists
/// are separate, and a strength may read like an improvement.
#[test]
fn a_cleaned_item_is_kept_when_only_another_list_says_it() {
    let said = "Clear explanation.";
    let drawn = format!("{said} Your sketch was clear.");
    let mut raw = crate::gemini::tests::valid_report();
    raw["codingFeedback"]["strengths"][0] = json!(said);
    raw["communicationFeedback"]["strengths"][0] = json!(drawn);
    raw["communicationFeedback"]["improvements"][0] = json!(drawn);
    let problem = get_problem(Some("two-sum"));
    let (clean, _) = sanitize_example_drawing_candidate(raw, problem, InterviewMode::Coding, true);
    for kind in ["strengths", "improvements"] {
        assert_eq!(clean["communicationFeedback"][kind][0], said, "{kind}");
    }
}

/// The plan names an improvement of either section by its text, so the two
/// improvement lists share one set of taken wordings.
#[test]
fn a_cleaned_improvement_does_not_repeat_the_other_section() {
    let said = "Explain the map.";
    let drawn = format!("{said} Your sketch was clear.");
    let mut raw = crate::gemini::tests::valid_report();
    raw["codingFeedback"]["improvements"][0] = json!(said);
    raw["communicationFeedback"]["improvements"][0] = json!(drawn);
    raw["improvementPlan"][0]["weakness"] = json!(said);
    raw["improvementPlan"][2]["weakness"] = json!(drawn);
    let problem = get_problem(Some("two-sum"));
    let (clean, _) = sanitize_example_drawing_candidate(raw, problem, InterviewMode::Coding, true);
    assert_eq!(
        clean["communicationFeedback"]["improvements"][0],
        "Additional conversation feedback item 1 was omitted from this report."
    );
    for (item, section) in [(0, "codingFeedback"), (2, "communicationFeedback")] {
        assert_eq!(
            clean["improvementPlan"][item]["weakness"], clean[section]["improvements"][0],
            "{section}"
        );
    }
}
