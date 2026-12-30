use super::tests::report_test_config;
use super::*;
use crate::runtime::bootstrap;

/// A run of other code sits beside the final code in the report brief, so the
/// brief has to say so where the candidate's own text cannot.
#[test]
fn the_report_brief_says_when_the_latest_run_was_not_of_the_final_code() {
    let config = report_test_config();
    let boot = bootstrap(&config, "interview-fixed", Some("two-sum"), 45);
    let ran = "def solve(nums):\n    return [0, 0]";
    for (scenario, passed, noted) in [
        ("current", 0, false),
        ("edited", 0, true),
        ("edited", 2, true),
        ("language", 2, true),
        ("unknown", 0, true),
        ("compile error", 0, true),
        ("disabled", 0, false),
        ("no run", 0, false),
    ] {
        let mut state = RuntimeState {
            code: ran.into(),
            language: "python".into(),
            ..RuntimeState::default()
        };
        if scenario != "no run" {
            let mut packet =
                serde_json::json!({"language": "python", "passed": passed, "total": 2});
            if scenario != "unknown" {
                packet["code"] = serde_json::json!(ran);
            }
            if scenario == "compile error" {
                packet["setupError"] = serde_json::json!("SyntaxError: invalid syntax");
            }
            crate::agent::apply_data_event(
                &mut state,
                crate::runtime::TOPIC_TEST_RESULTS,
                &packet,
                99.0,
            );
        }
        match scenario {
            "edited" | "compile error" | "disabled" => state.code = ran.replace("[0, 0]", "[0, 1]"),
            "language" => state.language = "javascript".into(),
            _ => {}
        }
        state.code_execution_disabled = scenario == "disabled";

        let brief = report_prompt_text(&boot, &state, 45.0, false);
        let (evidence, material) = brief.split_once("The three blocks below").unwrap();
        let rule = "do not cite its passes or failures as results of the final code";
        assert_eq!(evidence.contains(rule), noted, "{scenario}: {evidence}");
        assert!(!material.contains(rule), "{scenario}: {material}");
        if noted {
            let note = crate::agent::latest_test_report_provenance_note(&state).unwrap();
            assert!(evidence.contains(note), "{scenario}: {evidence}");
            let run = if scenario == "compile error" {
                "could not execute the code: SyntaxError".to_string()
            } else {
                format!("{passed}/2 cases passed.")
            };
            assert!(
                material.contains(&run),
                "{scenario}: the run itself must stay in the brief"
            );
        }
    }
}
