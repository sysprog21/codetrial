//! The repair guidance for a published title and for an improvement plan that
//! does not match its feedback.

use super::*;
use crate::agent::Problem;
use crate::gemini::tests::{attempt_for, report_problem, valid_report};

/// The repair names the title so the model can find it; the failure note, which
/// the candidate reads, still does not.
#[test]
fn only_the_repair_spells_out_the_published_title() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let title = problem.source_title().expect("an imported problem has one");
    let mut report = valid_report();
    report["summary"] = json!(format!("You worked a '{title}' style problem."));
    let guidance = repair_section(&report, problem);
    assert!(guidance.contains(&format!("\"{title}\"")), "{guidance}");
    assert!(guidance.contains(problem.variant().title), "{guidance}");

    let output = report.to_string();
    let ReportStep::Failed(error) = attempt_for(&output, MAX_REPORT_REPAIRS, problem) else {
        panic!("the last attempt has no repair left");
    };
    assert!(!error.to_string().contains(title), "{error}");
}

/// The validator gives the same error for the word LeetCode alone, so the
/// repair names it too; told only of a title the field does not hold, the
/// model sent the same field back and spent the repair.
#[test]
fn a_leetcode_mention_is_named_in_the_repair() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let mut report = valid_report();
    report["improvementPlan"][0]["drill"] = json!("Solve three LeetCode medium problems");
    let guidance = repair_section(&report, problem);
    assert!(guidance.contains("or the name LeetCode"), "{guidance}");
}

/// A plan that matches its feedback, or a response that is not JSON at all,
/// gets no plan guidance.
#[test]
fn a_matching_plan_gets_no_plan_guidance() {
    assert_eq!(improvement_plan_guidance(&valid_report().to_string()), None);
    assert_eq!(improvement_plan_guidance("not json"), None);
}

/// A weakness the validator snaps to its improvement is not a mismatch: a copy
/// off by case, spacing or a full stop gets no guidance to rewrite it.
#[test]
fn a_weakness_the_validator_snaps_gets_no_plan_guidance() {
    let mut report = valid_report();
    let improvement = report["codingFeedback"]["improvements"][0]
        .as_str()
        .unwrap()
        .to_string();
    let index = report["improvementPlan"]
        .as_array()
        .unwrap()
        .iter()
        .position(|item| item["weakness"] == improvement.as_str())
        .expect("the valid report plans for its first improvement");
    report["improvementPlan"][index]["weakness"] =
        json!(format!("  {}.", improvement.to_uppercase()));
    assert_eq!(improvement_plan_guidance(&report.to_string()), None);
}

/// The repair section `output` gets back on its first attempt at `problem`.
fn repair_section(output: &Value, problem: &Problem) -> String {
    let ReportStep::Repair(repair, _) = attempt_for(&output.to_string(), 0, problem) else {
        panic!("this output must trigger a repair");
    };
    repair
        .split("[SYSTEM REPORT REPAIR]")
        .nth(1)
        .expect("the repair section follows the original")
        .to_string()
}

/// A reworded weakness is the usual way the plan and the feedback disagree,
/// and the generic error did not repair it: the model copied the list back
/// unchanged. The repair names the item, the string it should have been, and
/// the swap.
#[test]
fn a_reworded_plan_weakness_is_named_with_its_replacement() {
    let mut report = valid_report();
    report["improvementPlan"][1]["weakness"] = json!("Test the boundaries");
    let repair = repair_section(&report, report_problem());

    assert!(repair.contains("holds 4 improvements"), "{repair}");
    assert!(
        repair.contains(
            r#"improvementPlan[1].weakness "Test the boundaries" is not a feedback improvement"#
        ),
        "{repair}"
    );
    assert!(
        repair.contains(r#"No item has the weakness "Test boundaries""#),
        "{repair}"
    );
    assert!(
        repair.contains(r#"Rewrite improvementPlan[1] as the item for "Test boundaries""#),
        "{repair}"
    );
}

/// A repeat standing where a missing improvement belongs is the other case
/// seen, and a list of strings for the model to find did not repair it either.
#[test]
fn a_repeated_plan_item_is_named_by_index() {
    let mut report = valid_report();
    report["improvementPlan"][3]["weakness"] = json!("Explain complexity");
    let repair = repair_section(&report, report_problem());

    assert!(
        repair.contains("improvementPlan[3] repeats the weakness of an earlier item"),
        "{repair}"
    );
    assert!(
        repair.contains(r#"Rewrite improvementPlan[3] as the item for "State the result""#),
        "{repair}"
    );
}

/// With more than one of each, a positional pairing could hand one item's
/// drill to another weakness, so the model is not told which goes where.
#[test]
fn several_wrong_plan_items_are_not_paired_by_position() {
    let mut report = valid_report();
    report["improvementPlan"][0]["weakness"] = json!("Explain the complexity");
    report["improvementPlan"][1]["weakness"] = json!("Test the boundaries");
    let repair = repair_section(&report, report_problem());

    assert!(repair.contains("improvementPlan[0].weakness"), "{repair}");
    assert!(repair.contains("improvementPlan[1].weakness"), "{repair}");
    assert!(!repair.contains("Rewrite improvementPlan["), "{repair}");
    assert!(
        repair.contains("as the item for one of the improvements named above"),
        "{repair}"
    );

    // An item dropped outright has nothing to rewrite, only something to add.
    let mut report = valid_report();
    report["improvementPlan"].as_array_mut().unwrap().pop();
    let repair = repair_section(&report, report_problem());
    assert!(
        repair.contains(r#"No item has the weakness "State the result""#),
        "{repair}"
    );
    assert!(
        repair.contains("Add one item for each improvement named above"),
        "{repair}"
    );
}

/// The validator counts an improvement named under both feedback sections
/// once, so the guidance does too; counted twice, it asked for an item the
/// validator then rejected as a duplicate.
#[test]
fn an_improvement_in_both_sections_is_counted_once() {
    let mut report = valid_report();
    report["communicationFeedback"]["improvements"][0] = json!("Explain complexity");
    report["improvementPlan"][2]["weakness"] = json!("Name your action");
    let repair = repair_section(&report, report_problem());

    assert!(repair.contains("holds 3 improvements"), "{repair}");
    assert!(!repair.contains("No item has the weakness"), "{repair}");
}

/// An item without a weakness keeps its place in the count, so every index
/// the repair names is the item's own, the one the validator reports.
#[test]
fn an_item_without_a_weakness_does_not_shift_later_indexes() {
    let mut report = valid_report();
    report["improvementPlan"][0]
        .as_object_mut()
        .unwrap()
        .remove("weakness");
    let repair = repair_section(&report, report_problem());
    assert!(
        repair.contains("improvementPlan[0] has no weakness string"),
        "{repair}"
    );
    assert!(
        repair.contains(r#"Rewrite improvementPlan[0] as the item for "Explain complexity""#),
        "{repair}"
    );

    report["improvementPlan"][2]["weakness"] = json!("Say what you did");
    let repair = repair_section(&report, report_problem());
    assert!(
        repair.contains(r#"improvementPlan[2].weakness "Say what you did""#),
        "{repair}"
    );
    assert!(!repair.contains("improvementPlan[1]"), "{repair}");
}

/// The guidance is for the model. A report that breaks some other rule gets
/// none of it, and the note a candidate reads when the repairs run out never
/// carries it.
#[test]
fn plan_guidance_stays_out_of_other_repairs_and_the_failure_note() {
    let mut report = valid_report();
    report["codingScore"] = json!(101);
    assert!(!repair_section(&report, report_problem()).contains("improvementPlan must hold"));

    let mut report = valid_report();
    report["improvementPlan"][1]["weakness"] = json!("Test the boundaries");
    let ReportStep::Failed(error) =
        attempt_for(&report.to_string(), MAX_REPORT_REPAIRS, report_problem())
    else {
        panic!("the last attempt has no repair left");
    };
    let note = error.to_string();
    assert!(!note.contains("Rewrite"), "{note}");
    assert!(!note.contains("Test the boundaries"), "{note}");
}

/// A wrong weakness is only pointed at, so a long one is cut to the bound the
/// rest of the repair keeps; an improvement is quoted whole, because the model
/// is told to copy it character for character.
#[test]
fn a_long_wrong_weakness_is_cut_and_an_improvement_is_not() {
    let bound = crate::agent::MAX_ERROR_CHARS;
    let mut report = valid_report();
    report["improvementPlan"][1]["weakness"] = json!("w".repeat(bound + 50));
    let guidance = improvement_plan_guidance(&report.to_string()).expect("a wrong item");
    assert!(
        guidance.contains(&format!("\"{}...\"", "w".repeat(bound - 3))),
        "{guidance}"
    );
    assert!(!guidance.contains(&"w".repeat(bound - 2)), "{guidance}");

    // Longer than the error bound, still within the improvement limit.
    let improvement = "Test boundaries ".repeat(25).trim().to_string();
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!(improvement);
    let guidance = improvement_plan_guidance(&report.to_string()).expect("a missing item");
    assert!(
        guidance.contains(&format!("No item has the weakness \"{improvement}\"")),
        "{guidance}"
    );
}

/// An improvement over its own limit cannot be copied as it is, since the
/// copy would fail validation again, so the repair says to shorten it first
/// and never quotes it whole.
#[test]
fn an_improvement_over_its_limit_is_shortened_before_it_is_copied() {
    let improvement = "Test boundaries ".repeat(30).trim().to_string();
    assert!(improvement.chars().count() > crate::agent::report::MAX_IMPROVEMENT_CHARS);
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!(improvement);
    let guidance = improvement_plan_guidance(&report.to_string()).expect("a missing item");
    assert!(
        guidance.contains("shorten it in the feedback first"),
        "{guidance}"
    );
    assert!(guidance.contains("once shortened"), "{guidance}");
    assert!(!guidance.contains(&improvement), "{guidance}");
}
