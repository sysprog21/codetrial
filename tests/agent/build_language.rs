//! A run that failed to build or start, told against the language on screen.
//!
//! Split out of `tests/agent.rs`, which is still the test target: cargo
//! discovers only `tests/*.rs`, so this compiles as a module of that one
//! binary rather than relinking the crate for a file of its own.

use super::*;

/// The packet a run that never reached its cases sends, with the category the
/// runner named, if any.
pub(super) fn run_that_never_ran(
    state: &RuntimeState,
    language: &str,
    category: Option<&str>,
) -> Value {
    let mut run = json!({"passed": 0, "total": 5, "language": language,
        "setupError": "<source>:3:5: error: expected ';'", "code": state.code});
    if let Some(category) = category {
        run["diagnostic"] = json!({"category": category});
    }
    run
}

/// A failed run in another language says nothing about the code on screen. A
/// candidate who finished in Python, failed a C++ build and switched back to
/// the unchanged Python answer holds the code the credited run executed, so
/// the silence nudge stays what it was before that run, with no compile or
/// setup-error words, and so it does for a session with nothing recorded.
#[test]
fn a_failed_run_in_another_language_leaves_the_silence_nudge_alone() {
    for finished in [true, false] {
        for category in ["compile", "other"] {
            let mut state = with_written_code(RuntimeState::default());
            if finished {
                record_coding_gate_evidence(&mut state);
            }
            let before = silence_nudge(&state, "", None);
            let run = json!({"total": 0, "setupError": "<source>:1:20: error: expected ';'",
                "code": "int f() { return 1 }", "language": "cpp",
                "diagnostic": {"category": category}});
            apply_data_event(&mut state, TOPIC_TEST_RESULTS, &run, 99.0);
            let after = silence_nudge(&state, "", None);
            assert_eq!(after, before, "{finished} {category}");
        }
    }
}

/// A build failure of an edit the candidate undid before its result arrived
/// says nothing about the code on screen either: the editor holds exactly the
/// code the credited run executed, which keeps its credit, so the silence
/// nudge stays what it was before that run instead of asking for a run the
/// finished-round line forbids.
#[test]
fn a_build_failure_of_an_undone_edit_leaves_the_silence_nudge_alone() {
    let mut state = with_written_code(RuntimeState::default());
    record_coding_gate_evidence(&mut state);
    let before = silence_nudge(&state, "", None);
    let run = json!({"total": 0, "setupError": "<source>:2:5: error: invalid syntax",
        "code": format!("{}    x = (\n", state.code), "language": state.language,
        "diagnostic": {"category": "syntax"}});
    apply_data_event(&mut state, TOPIC_TEST_RESULTS, &run, 99.0);
    let after = silence_nudge(&state, "", None);
    assert_eq!(after, before);
}

/// A build result that arrives after the candidate typed on describes code no
/// longer on screen, so the reaction asks for a new run instead of sending
/// them to its compiler error, as the silence nudge after it does. While the
/// code on screen is the code that was built, both send them to the error.
#[test]
fn a_build_result_for_code_since_edited_asks_for_a_new_run() {
    const READ: &str = "ask them to read the first compiler error";
    const RUN: &str = "ask them to run it again";
    for edited in [false, true] {
        let mut state = with_written_code(RuntimeState::default());
        let built = if edited {
            format!("{}    x = (\n", state.code)
        } else {
            state.code.clone()
        };
        let run = json!({"total": 0, "setupError": "<source>:2:5: error: invalid syntax",
            "code": built, "language": state.language,
            "diagnostic": {"category": "syntax"}});
        let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &run, 99.0)
            .generate_reply
            .unwrap();
        let nudge = silence_nudge(&state, "", None);
        let (said, unsaid) = if edited { (RUN, READ) } else { (READ, RUN) };
        for text in [&reply, &nudge] {
            assert!(text.contains(said), "{edited}: {text}");
            assert!(!text.contains(unsaid), "{edited}: {text}");
        }
    }
}

/// The browser and the agent keep one list of the categories that say the
/// candidate's code did not build, each in its own language: `BUILD_FAILURES`
/// beside the browser's `DIAGNOSTIC`, which picks the offline line, and
/// `DiagnosticCategory::is_build_failure`, which picks the agent's words. The
/// fixture carries one case per browser entry, so the agent must give the
/// compile wording to exactly those categories, of every word the wire allows,
/// and a list that gains or loses an entry on one side alone fails here. The
/// reaction and the silence nudge after it tell the interviewer it is not the
/// platform in the same sentence, the one the probe measured (#1115).
#[test]
fn the_browser_and_the_agent_agree_on_which_runs_failed_to_build() {
    const NOT_THE_RUNNER: &str = "This is the candidate's code, not the platform: \
        never call it a setup, environment, or runner problem.";
    const WIRE: [&str; 8] = [
        "syntax",
        "type",
        "linker",
        "compile",
        "runtime_signal",
        "timeout",
        "warning",
        "other",
    ];
    let (topic, cases) = wire_fixture(include_str!("../fixtures/test-results.json"));
    let browser: Vec<(&str, &Value)> = cases
        .iter()
        .filter_map(|(name, payload)| Some((name.strip_prefix("build failure ")?, payload)))
        .collect();
    assert!(
        browser.len() >= 4,
        "the fixture carries {} build failures",
        browser.len()
    );

    for (category, payload) in &browser {
        assert!(
            WIRE.contains(category),
            "{category} is not a word the wire allows"
        );
        let mut state = with_written_code(RuntimeState::default());

        // A run in another language than the editor's is the stale case the
        // silence nudge ignores, so the fixture must be the in-editor build.
        assert_eq!(
            payload["language"], state.language,
            "{category} is labelled with another language than the editor's"
        );
        let reply = apply_data_event(&mut state, &topic, payload, 99.0).generate_reply;
        let reply = reply.unwrap_or_else(|| panic!("{category} drew no reply"));
        assert!(reply.contains(NOT_THE_RUNNER), "{category}: {reply}");
    }
    for category in WIRE {
        let mut state = with_written_code(RuntimeState::default());
        let run = run_that_never_ran(&state, &state.language, Some(category));
        let reply = apply_data_event(&mut state, TOPIC_TEST_RESULTS, &run, 99.0).generate_reply;
        let reply = reply.unwrap_or_else(|| panic!("{category} drew no reply"));
        let named = browser.iter().any(|(entry, _)| *entry == category);
        assert_eq!(
            reply.contains("their code did not compile"),
            named,
            "{category}: {reply}"
        );
        let nudge = silence_nudge(&state, "", None);
        assert_eq!(reply.contains(NOT_THE_RUNNER), named, "{category}: {reply}");
        assert_eq!(nudge.contains(NOT_THE_RUNNER), named, "{category}: {nudge}");
    }
}
