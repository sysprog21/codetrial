//! The repair guidance for a published title and for an improvement plan that
//! does not match its feedback.

use super::*;
use crate::agent::{InterviewMode, Problem};
use crate::gemini::tests::{attempt_for, report_problem, rounds, valid_report};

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
    assert_eq!(
        improvement_plan_guidance(&valid_report().to_string(), true, ""),
        None
    );
    assert_eq!(improvement_plan_guidance("not json", true, ""), None);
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
    assert_eq!(
        improvement_plan_guidance(&report.to_string(), true, ""),
        None
    );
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
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a wrong item");
    assert!(
        guidance.contains(&format!("\"{}...\"", "w".repeat(bound - 3))),
        "{guidance}"
    );
    assert!(!guidance.contains(&"w".repeat(bound - 2)), "{guidance}");

    // Longer than the error bound, still within the improvement limit.
    let improvement = "Test boundaries ".repeat(25).trim().to_string();
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!(improvement);
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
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
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
    assert!(
        guidance.contains("shorten it in the feedback first"),
        "{guidance}"
    );
    assert!(guidance.contains("once shortened"), "{guidance}");
    assert!(!guidance.contains(&improvement), "{guidance}");

    // One at the limit is still a valid improvement, copied as it is.
    let at_limit = "x".repeat(crate::agent::report::MAX_IMPROVEMENT_CHARS);
    report["codingFeedback"]["improvements"][1] = json!(at_limit);
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
    assert!(guidance.contains(&format!("No item has the weakness \"{at_limit}\"")));
    assert!(!guidance.contains("shorten"), "{guidance}");
}

/// With communication unscored the validator wants its improvements gone, so
/// the plan guidance counts only the coding ones; counted, they asked for items
/// that the emptied section would leave matching nothing.
#[test]
fn unassessed_communication_improvements_are_not_asked_for() {
    let mut report = valid_report();
    report["communicationScore"] = Value::Null;
    report["communicationFeedback"] =
        json!({"strengths": [], "improvements": ["Name your action"]});
    report["improvementPlan"]
        .as_array_mut()
        .unwrap()
        .truncate(2);
    let assessed = rounds(true).communication_assessed();
    let errors = crate::agent::validate_report_for_round(
        &report,
        report_problem(),
        rounds(true),
        InterviewMode::Coding,
        true,
    )
    .unwrap_err();

    // The plan rule also fails while the section is full; emptied, the two
    // coding items are the plan the validator accepts.
    let unassessed = "$.communicationFeedback.improvements: expected an empty array";
    assert!(
        errors.iter().any(|e| e.starts_with(unassessed)),
        "{errors:?}"
    );
    assert_eq!(
        improvement_plan_guidance(&report.to_string(), assessed, ""),
        None
    );
    assert_eq!(
        improvement_plan_guidance(&report.to_string(), false, ""),
        None
    );

    // Scored, the same improvement is one the plan has to cover.
    report["communicationScore"] = json!(74);
    let counted = improvement_plan_guidance(&report.to_string(), assessed, "").expect("missing");
    assert!(counted.contains("\"Name your action\""), "{counted}");
}

/// A section holds at most four improvements, so a fifth is not counted: five
/// and four would ask for a nine-item plan the eight-item cap rejects. The
/// section over its cap is cut first, and with the plan already matching the
/// first four, that cut is the whole repair.
#[test]
fn a_section_over_its_cap_is_cut_before_the_plan_is_matched() {
    let mut report = valid_report();
    report["codingFeedback"]["improvements"] = json!([
        "Explain complexity",
        "Test boundaries",
        "Name the invariant",
        "Trace one input",
        "Fifth over the cap"
    ]);
    report["communicationFeedback"]["improvements"] = json!([
        "Name your action",
        "State the result",
        "Pause less",
        "Summarize"
    ]);
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(guidance.contains("holds 8 improvements"), "{guidance}");
    assert!(guidance.contains("exactly 8 items"), "{guidance}");
    assert!(
        guidance.contains("codingFeedback.improvements holds 5 improvements, over its limit of 4"),
        "{guidance}"
    );
    assert!(guidance.contains(r#""Name the invariant""#), "{guidance}");
    assert!(!guidance.contains("Fifth over the cap"), "{guidance}");
    // A section at its cap, not over it, is not told to cut.
    assert!(
        !guidance.contains("communicationFeedback.improvements holds"),
        "{guidance}"
    );

    // The plan already covers the first four, so only the cut is asked for.
    report["communicationFeedback"]["improvements"] =
        json!(["Name your action", "State the result"]);
    let plan = report["improvementPlan"].as_array_mut().unwrap();
    for weakness in ["Name the invariant", "Trace one input"] {
        let mut item = plan[0].clone();
        item["weakness"] = json!(weakness);
        plan.push(item);
    }
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a cut");
    assert!(guidance.contains("cut it to 4 first"), "{guidance}");
    assert!(!guidance.contains("No item has"), "{guidance}");
    assert!(!guidance.contains("Add one item"), "{guidance}");
}

/// A section under its minimum is brought up to two before the plan is matched
/// to it, and no exact count is given: counted as it stood, the repair asked
/// for a plan one item short and told the model to drop the item that could
/// fill it, so the validator's error came back either way.
#[test]
fn a_section_under_its_minimum_is_filled_before_the_plan_is_matched() {
    let mut report = valid_report();
    report["communicationFeedback"]["improvements"] = json!(["Name your action"]);
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(
        guidance.contains(
            "communicationFeedback.improvements holds 1 distinct improvements, under its minimum of 2: bring it to 2 first"
        ),
        "{guidance}"
    );
    assert!(!guidance.contains("exactly"), "{guidance}");
    assert!(guidance.contains("improvementPlan[3]"), "{guidance}");
    assert!(!guidance.contains("or remove it"), "{guidance}");
    assert!(!guidance.contains("Rewrite"), "{guidance}");

    // A repeat counts once, as the validator's duplicate check counts it.
    report["communicationFeedback"]["improvements"] =
        json!(["Name your action", "Name your action"]);
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(
        guidance.contains("holds 1 distinct improvements"),
        "{guidance}"
    );
    assert!(!guidance.contains("exactly"), "{guidance}");

    // A section at its minimum is not told to grow.
    let report = valid_report();
    assert_eq!(
        improvement_plan_guidance(&report.to_string(), true, ""),
        None
    );
}

/// A blank improvement is not one to match: the validator refuses it as a
/// weakness too, so it is removed from the feedback first, and a section left
/// with one real improvement gets the note that it is short.
#[test]
fn a_blank_improvement_is_removed_rather_than_matched() {
    let mut report = valid_report();
    report["codingFeedback"]["improvements"] = json!(["Explain complexity", ""]);
    report["improvementPlan"][1]["weakness"] = json!("Test the edges");
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(
        guidance.contains("codingFeedback.improvements holds a blank improvement: remove it"),
        "{guidance}"
    );
    assert!(
        guidance.contains("codingFeedback.improvements holds 1 distinct improvements"),
        "{guidance}"
    );
    assert!(!guidance.contains("exactly"), "{guidance}");
    assert!(!guidance.contains(r#""""#), "{guidance}");

    // Beside two real improvements a blank is still removed, and the count
    // leaves it out.
    report["codingFeedback"]["improvements"] =
        json!(["Explain complexity", "  ", "Test boundaries"]);
    report["improvementPlan"][1]["weakness"] = json!("Test boundaries");
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a blank to cut");
    assert!(guidance.contains("holds a blank improvement"), "{guidance}");
    assert!(guidance.contains("holds 4 improvements"), "{guidance}");
    assert!(!guidance.contains("No item has"), "{guidance}");

    // A blank among the first four does not push a real fifth out of the count:
    // removed, it leaves four the validator accepts.
    report["codingFeedback"]["improvements"] = json!([
        "Explain complexity",
        "",
        "Test boundaries",
        "Name the invariant",
        "Trace one input"
    ]);
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(guidance.contains("holds 6 improvements"), "{guidance}");
    assert!(guidance.contains(r#""Trace one input""#), "{guidance}");
    assert!(!guidance.contains("over its limit"), "{guidance}");
}

/// Only the nine plan items the validator reads are named, so a long run of
/// empty ones cannot grow the repair past the bound kept on its echo.
#[test]
fn plan_guidance_reads_only_the_items_the_validator_reads() {
    let mut report = valid_report();
    report["improvementPlan"] = json!(vec![json!({}); 200]);
    let guidance = improvement_plan_guidance(&report.to_string(), true, "").expect("a plan to fix");
    assert!(
        guidance.contains("improvementPlan[8] has no weakness"),
        "{guidance}"
    );
    assert!(!guidance.contains("improvementPlan[9]"), "{guidance}");
}

/// A missing improvement that names the published problem is not quoted for a
/// copy: the validator refuses the name in the plan too, so a copy spends the
/// repair the way an over-long one does. It is pointed at, and the name comes
/// out of the feedback before the plan copies it, for "LeetCode" under an
/// original problem's empty title as well.
#[test]
fn an_improvement_naming_the_problem_is_edited_before_it_is_copied() {
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!("Test Two Sum boundaries");
    let repair = repair_section(&report, report_problem());
    assert!(
        repair.contains(
            r#"The improvement "Test Two Sum boundaries" names the published problem: remove the name from it in the feedback first"#
        ),
        "{repair}"
    );
    assert!(
        repair.contains(
            "Rewrite improvementPlan[1] as the item for that improvement once the name is removed."
        ),
        "{repair}"
    );
    assert!(!repair.contains("No item has the weakness"), "{repair}");
    assert!(
        !repair.contains(r#"as the item for "Test Two Sum"#),
        "{repair}"
    );

    report["codingFeedback"]["improvements"][1] = json!("Drill LeetCode boundaries");
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
    assert!(
        guidance.contains("names the published problem"),
        "{guidance}"
    );
    assert!(!guidance.contains("No item has the weakness"), "{guidance}");

    // Quoted whole, so a name past the error bound is still shown.
    let long = format!("{} on LeetCode", "Test edge cases ".repeat(16).trim());
    assert!((241..=400).contains(&long.chars().count()));
    report["codingFeedback"]["improvements"][1] = json!(long);
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
    assert!(
        guidance.contains(&format!("\"{long}\" names the published problem")),
        "{guidance}"
    );
}

/// An original problem has no title, but "LeetCode" is refused in it all the
/// same, and an improvement saying it that the plan copied leaves no mismatch
/// for the plan guidance to find. The published-name guidance names LeetCode
/// and keeps the copy in step with the edit.
#[test]
fn a_copied_leetcode_improvement_in_an_original_problem_is_named() {
    let problem = crate::agent::get_problem(Some("fixed-capacity-ring-buffer"));
    assert_eq!(problem.source_title(), None);
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!("Drill LeetCode boundaries");
    report["improvementPlan"][1]["weakness"] = json!("Drill LeetCode boundaries");
    let guidance = repair_section(&report, problem);
    assert!(guidance.contains("contain the name LeetCode"), "{guidance}");
    assert!(
        guidance.contains("A plan weakness that copies a feedback improvement changes with it"),
        "{guidance}"
    );
}

/// A missing improvement holding a judgment the rules refuse in the plan as
/// well, such as "filler words", is not quoted for a copy either: copied, it
/// puts the phrase back in the plan. The judgment comes out of the feedback
/// before the plan copies it.
#[test]
fn an_improvement_holding_a_refused_judgment_is_edited_before_it_is_copied() {
    let improvement = "Use fewer filler words when explaining complexity";
    assert!(!crate::agent::report::task_narrative_permitted(
        improvement,
        true
    ));
    let mut report = valid_report();
    report["codingFeedback"]["improvements"][1] = json!(improvement);
    let guidance =
        improvement_plan_guidance(&report.to_string(), true, "").expect("a missing item");
    assert!(
        guidance.contains(&format!(
            "The improvement \"{improvement}\" holds a judgment the report rules refuse: remove that judgment from it in the feedback first"
        )),
        "{guidance}"
    );
    assert!(
        guidance.contains("Rewrite improvementPlan[1] as the item for that improvement once that judgment is removed."),
        "{guidance}"
    );
    assert!(!guidance.contains("No item has the weakness"), "{guidance}");
}
