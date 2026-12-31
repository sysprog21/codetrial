// `prompt_samples` names every prompt builder in one `json!` literal, which
// outgrew the macro's default expansion depth.
#![recursion_limit = "256"]

use codetrial::agent::*;
use codetrial::runtime::{TOPIC_CODE_UPDATE, TOPIC_CONTROL, TOPIC_INTEGRITY, TOPIC_TEST_RESULTS};
use serde_json::Value;
use serde_json::json;
use sha2::{Digest, Sha256};

#[path = "common/words.rs"]
mod words;
use words::shared_run;

/// The defaults src/runtime.rs supplies at the one production call site, so a
/// test that cares about a single argument does not spell out the other
/// defaults.
fn instructions(problem: &Problem, duration_min: u32) -> String {
    build_instructions_for_plan(
        problem,
        duration_min,
        &codetrial::runtime::RuntimeOptions::default(),
    )
}

/// The same, at a whiteboard.
fn board_instructions(problem: &Problem, duration_min: u32) -> String {
    build_instructions_for_plan(
        problem,
        duration_min,
        &codetrial::runtime::RuntimeOptions {
            interview_mode: InterviewMode::Whiteboard,
            ..Default::default()
        },
    )
}

/// Whether a piece of text gives away which published problem an exercise was
/// written from, by the rule `words::names_title` shares with the generator.
fn names_source(problem: &Problem, text: &str) -> bool {
    words::names_title(problem.source_title().unwrap_or(""), text)
}

/// A report request with nothing in it but the problem.
fn report_input(problem: &Problem) -> ReportPromptInput<'_> {
    ReportPromptInput {
        problem,
        interview_mode: InterviewMode::Coding,
        board_attached: false,
        transcript: "",
        rolling_assessment: "",
        final_code: "",
        language: "python",
        hints_used: 0,
        hint_rung: 0,
        volunteered_hints: 0,
        duration_min: 45,
        elapsed_min: 12.0,
        test_summary: "",
        practice_level: None,
        evidence: "",
        behavioral_round: BehavioralRound::Opened,
        follow_up_release: FollowUpRelease::Withheld,
        communication_evidence: CommunicationEvidence::Sufficient,
    }
}

/// An event that arrives long after the last test reaction.
fn deliver(state: &mut RuntimeState, topic: &str, payload: &Value) -> DataEventResult {
    apply_data_event(state, topic, payload, 99.0)
}

/// The interviewer recording `phase` as observed.
fn note_observed(
    state: &mut RuntimeState,
    phase: impl AsRef<str>,
    source: &str,
    confidence: impl Into<Value>,
    summary: impl AsRef<str>,
) -> Result<FrameworkEvidence, &'static str> {
    record_framework_evidence(
        state,
        &json!({
            "phase": phase.as_ref(),
            "source": source,
            "kind": "observed",
            "confidence": confidence.into(),
            "summary": summary.as_ref(),
        }),
    )
}

/// A phase recorded from what the candidate said.
fn spoken(at_ms: u64, phase: FrameworkPhase, summary: &str) -> FrameworkEvidence {
    FrameworkEvidence {
        at_ms,
        phase,
        source: EvidenceSource::CandidateSpeech,
        kind: EvidenceKind::Observed,
        confidence: 90,
        summary: summary.to_string(),
        framework_version: FRAMEWORK_VERSION,
    }
}

struct IntegrityEventInput<'a> {
    seq: u64,
    prev_hash: &'a str,
    event_type: &'a str,
    at: &'a str,
    severity: &'a str,
    source: &'a str,
    duration_ms: u64,
    detail: Option<&'a str>,
}

impl Default for IntegrityEventInput<'_> {
    fn default() -> Self {
        Self {
            seq: 1,
            prev_hash: "",
            event_type: "MEDIA_PREFLIGHT_PASSED",
            at: "2026-08-15T00:00:00.000Z",
            severity: "info",
            source: "preflight",
            duration_ms: 0,
            detail: None,
        }
    }
}

fn integrity_event(input: IntegrityEventInput<'_>) -> Value {
    integrity_event_with_source_ids(input, &[])
}

fn integrity_event_with_source_ids(
    input: IntegrityEventInput<'_>,
    source_event_ids: &[&str],
) -> Value {
    let mut event = json!({
        "type": input.event_type,
        "at": input.at,
        "severity": input.severity,
        "source": input.source,
        "durationMs": input.duration_ms,
        "seq": input.seq,
        "prevHash": input.prev_hash,
        "detail": input.detail,
        "sourceEventIds": source_event_ids,
    });
    let mut body = json!({
        "seq": input.seq,
        "prevHash": input.prev_hash,
        "type": input.event_type,
        "at": input.at,
        "severity": input.severity,
        "source": input.source,
        "durationMs": input.duration_ms,
        "detail": input.detail,
    });
    if !source_event_ids.is_empty() {
        body["sourceEventIds"] = json!(source_event_ids);
    }
    event["hash"] = Value::String(sha256_hex(canonical_json(&body).as_bytes()));
    event
}

/// Lowercase hex SHA-256 from the `sha2` crate, independent of the ring-backed
/// digest the code under test uses.
fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn canonical_json(value: &Value) -> String {
    match value {
        Value::Array(items) => format!(
            "[{}]",
            items
                .iter()
                .map(canonical_json)
                .collect::<Vec<_>>()
                .join(",")
        ),
        Value::Object(object) => format!(
            "{{{}}}",
            object
                .iter()
                .map(|(key, value)| format!(
                    "{}:{}",
                    serde_json::to_string(key).unwrap(),
                    canonical_json(value)
                ))
                .collect::<Vec<_>>()
                .join(",")
        ),
        _ => serde_json::to_string(value).unwrap(),
    }
}

/// A state whose editor holds code the candidate wrote. Coding, Test and
/// Optimizations evidence is refused without it, so a test about something else
/// that records those phases starts here.
fn with_written_code(state: RuntimeState) -> RuntimeState {
    // An empty starter on file, so a packet a test sends later is measured
    // against it instead of becoming the language's first buffer itself.
    let code_templates = [(state.language.clone(), String::new())].into();
    RuntimeState {
        code: "def solve(nums):\n    return sorted(nums)\n".to_string(),
        code_templates,
        ..state
    }
}

/// The source an observation of `phase` is recorded from: Test is the run's.
fn observed_source(phase: &str) -> &'static str {
    if phase == "test" {
        "test_event"
    } else {
        "candidate_speech"
    }
}

/// A run that executed one case against the code in the editor now. The unit
/// tests keep the same helper in tests/unit/livekit.rs, which this crate cannot
/// reach; change the two together.
fn receive_test_run(state: &mut RuntimeState) {
    let run = json!({"passed": 1, "total": 1, "code": state.code, "language": state.language});
    apply_data_event(state, TOPIC_TEST_RESULTS, &run, 99.0);
}

/// A state whose clock has reached the point the browser announces the warning
/// at, which the agent now checks before believing the packet.
fn near_time_up(state: RuntimeState) -> RuntimeState {
    let planned = u64::from(state.coding_minutes + state.behavioral_minutes) * 60;
    RuntimeState {
        started_at: std::time::Instant::now()
            - std::time::Duration::from_secs(planned - TIME_WARNING_S),
        ..state
    }
}

/// One candidate turn that outruns the 12,000 bytes a cold restart recovers on
/// its own, so whatever came before it is out of the replacement's view.
fn overflowing_turn() -> String {
    format!("Candidate: {}", "so ".repeat(4_000))
}

/// What `EvidenceLedger::prompt_view` renders for a session nobody has typed in
/// yet (`early`), and for one a few minutes in (`working`).
///
/// Real output, and held to it. `prompt_view` is crate-internal, so this file
/// cannot call it. The projections live in the fixture named below, and the
/// unit test `the_prompt_samples_carry_what_prompt_view_renders` builds the two
/// ledgers and fails when the fixture stops matching. Frozen strings here used
/// to be checked against nothing, so a change to the projection's shape would
/// have been regenerated straight into the prompt golden while the samples
/// described a ledger production no longer sends.
fn evidence_projection(which: &str) -> String {
    let projections: Value =
        serde_json::from_str(include_str!("fixtures/evidence-projections.json"))
            .expect("the projection fixture parses");
    projections[which]
        .as_str()
        .expect("the projection fixture holds this sample")
        .to_string()
}

/// Every prompt the agent sends, in one place, so the frozen fixture and the
/// regeneration path cannot drift apart.
fn prompt_samples() -> Value {
    let empty = evidence_projection("empty");
    let early = evidence_projection("early");
    let working = evidence_projection("working");
    let board_working = evidence_projection("board");
    let working_changed = evidence_projection("workingChanged");
    let working_interim = evidence_projection("workingInterim");
    let working_report = evidence_projection("workingReport");
    let excerpt = changed_excerpt(
        "python",
        "def two_sum(nums, target):\n    return []\n",
        "def two_sum(nums, target):\n    seen = {}\n    return []\n",
    )
    .expect("an edit has an excerpt");

    // The editor the excerpt was cut from, so the nudge and the code it quotes
    // describe one editor.
    let working_state = RuntimeState {
        language: "python".to_string(),
        code_templates: [(
            "python".to_string(),
            "def two_sum(nums, target):\n    return []\n".to_string(),
        )]
        .into(),
        code: "def two_sum(nums, target):\n    seen = {}\n    return []\n".to_string(),
        ..RuntimeState::default()
    };
    let problem = get_problem(Some("two-sum"));
    let full_profile = InterviewProfile {
        role: "backend engineer".to_string(),
        seniority: Some(Seniority::Staff),
        target_company: "Example Co".to_string(),
        practice_focus: "Test boundaries".to_string(),
    };
    let cold_state = RuntimeState {
        code: "def two_sum(nums, target):".to_string(),
        ..RuntimeState::default()
    };
    let behavioral_state = RuntimeState {
        behavioral_round_started: true,
        transcript: vec![
            "Interviewer: Tell me about a tricky debugging problem you solved.".to_string(),
            "Candidate: I cannot think of an example right now.".to_string(),
        ],
        ..RuntimeState::default()
    };
    let sample_test_run = sanitize_test_run(&json!({
        "language": "python",
        "passed": 2,
        "total": 3,
        "failures": [{
            "label": "duplicate values",
            "input": "[[3,3],6]",
            "expected": "[0,1]",
            "got": "[]",
        }],
        "candidateCases": [{
            "label": "empty input",
            "input": "[[]]",
            "got": "[]",
        }],
    }));
    let reaction_test_summary = format_test_run_for_reaction(&sample_test_run, 1);
    let report_test_summary = format_test_run(Some(&sample_test_run), 1);
    let mut prompts = json!({
            "roundStarted": round_started(),
            "roundSkipped": round_skipped(InterviewMode::Coding),
            "roundSkippedBoard": round_skipped(InterviewMode::Whiteboard),
            "compressedContextBehavioral": compressed_context(&behavioral_state),
            "compressedContextEmpty": compressed_context(&RuntimeState::default()),
            "compressedContextCoding": compressed_context(&cold_state),
            "compressedContextBehavioralTruncated": compressed_context(&RuntimeState {
                behavioral_round_started: true,
                behavioral_round_transcript_start: 0,
                transcript: vec![overflowing_turn()],
                ..RuntimeState::default()
            }),
            "coldRestartBehavioral": cold_restart(&behavioral_state),
            "coldRestartBehavioralInFlight": cold_restart(&RuntimeState {
                behavioral_round_started: true,
                behavioral_round_transcript_start: 1,
                behavioral_round_prior_turn: Some((0, "Interviewer: That covers the code.".to_string())),
                transcript: vec!["Interviewer: That covers the code. Tell me about a tricky bug you tracked down.".to_string()],
                ..RuntimeState::default()
            }),
            "coldRestartBehavioralOpened": cold_restart(&RuntimeState {
                behavioral_round_started: true,
                behavioral_round_transcript_start: 1,
                transcript: vec!["Candidate: The map lookup is constant time.".to_string()],
                ..RuntimeState::default()
            }),
            "coldRestartBehavioralTruncated": cold_restart(&RuntimeState {
                behavioral_round_started: true,
                behavioral_round_transcript_start: 0,
                transcript: vec![overflowing_turn()],
                ..RuntimeState::default()
            }),
            "timeBehavioral": behavioral_time_warning(),
            "interviewerAccents": INTERVIEWER_ACCENTS.iter().map(|accent| (*accent, interviewer_accent_instruction(accent).unwrap())).collect::<std::collections::BTreeMap<_, _>>(),
            "instructions": instructions(problem, 45),
            "instructionsProfile": build_instructions_for_plan(problem,
                45,
                &codetrial::runtime::RuntimeOptions {
                    profile: full_profile,
    ..Default::default()
    },
            ),
            "instructionsExamplesHidden": build_instructions_for_plan(problem,
                45,
                &codetrial::runtime::RuntimeOptions {
                    examples_hidden: true,
    ..Default::default()
    },
            ),
            "boardInstructions": board_instructions(problem, 45),
            "greeting": greeting(InterviewMode::Coding),
            "chosenLanguageGreeting": greeting_with_language("Java"),
            "boardGreeting": greeting(InterviewMode::Whiteboard),
            "boardSilenceEmpty": board_silence_nudge(&empty, 0, false),
            "boardSilenceDrawn": board_silence_nudge(&board_working, 17, false),
            "boardSilenceCandidateLed": board_silence_nudge(&board_working, 17, true),
            "boardColdRestart": cold_restart(&RuntimeState {
                interview_mode: InterviewMode::Whiteboard,
                board_snapshots: 4,
                board_strokes: 22,
                ..RuntimeState::default()
            }),
            "boardColdRestartEmpty": cold_restart(&RuntimeState {
                interview_mode: InterviewMode::Whiteboard,
                ..RuntimeState::default()
            }),
            "readBoard": read_board_text(22, 4, Some(9), 31),
            "readBoardEmpty": read_board_text(0, 0, None, 44),
            "languageChoice": language_choice("C++", LanguageChoiceContext::Start),
            "languageSwitch": language_choice("Java", LanguageChoiceContext::SwitchWithCode),
            "languageContinue": language_choice("C", LanguageChoiceContext::Continue),
            "silenceBehavioral": behavioral_silence_nudge(),
            "silenceEmpty": silence_nudge(&RuntimeState::default(), &empty, None),
            "silenceEarly": silence_nudge(&RuntimeState::default(), &early, None),
            "silenceWorking": silence_nudge(&working_state, &working, Some(&excerpt)),
            "silenceCandidateLed": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    ..RuntimeState::default()
                },
                &empty,
                None,
            ),

            // Repeat and Example recorded but Algorithm is not: the
            // conversation could still be back in Example, so
            // `candidate_led_certain` must stay false and the hedged
            // `unwritten` branch, with the trailing candidate-led clause
            // appended, must run unchanged.
            "silenceCandidateLedInExample": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    framework_evidence: vec![
                        spoken(0, FrameworkPhase::Repeat, "Restated the problem."),
                        spoken(0, FrameworkPhase::Example, "Walked through an example."),
                    ],
                    ..RuntimeState::default()
                },
                &empty,
                None,
            ),

            // Repeat, Example and Algorithm all recorded, an untouched editor,
            // and `unwritten` would name the next step: the scoped open
            // question must lead the branch instead of being appended beside
            // the unwritten text, which is what caused the two instructions at
            // once this guards against.
            "silenceCandidateLedBeforeCoding": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    framework_evidence: vec![
                        spoken(0, FrameworkPhase::Repeat, "Restated the problem."),
                        spoken(0, FrameworkPhase::Example, "Walked through an example."),
                        spoken(0, FrameworkPhase::Algorithm, "Outlined a planned algorithm."),
                    ],
                    ..RuntimeState::default()
                },
                &empty,
                None,
            ),

            // Same evidence as `silenceCandidateLedBeforeCoding`, but Example
            // has a second entry recorded after Algorithm: accumulated evidence
            // cannot tell this apart from a candidate who covered all three
            // phases once and stalled before touching the editor, which is
            // exactly the gap `candidate_led_scoped_question` closes. The
            // output must be the same scoped text, not an outright open
            // question, so a live return to Example still gets what it would
            // without candidate-led enabled.
            "silenceCandidateLedReturnedToExample": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    framework_evidence: vec![
                        spoken(0, FrameworkPhase::Repeat, "Restated the problem."),
                        spoken(0, FrameworkPhase::Example, "Walked through an example."),
                        spoken(0, FrameworkPhase::Algorithm, "Outlined a planned algorithm."),
                        spoken(1_000, FrameworkPhase::Example, "Reconsidered the example after a new edge case."),
                    ],
                    ..RuntimeState::default()
                },
                &empty,
                None,
            ),

            // Repeat, Example and Algorithm recorded, same as above, but the
            // editor already holds the candidate's own code: the usual Coding
            // stall, where `candidate_led_certain` is also true but `branch`
            // never touches `unwritten`. The trailing append must still carry
            // the candidate-led instruction here, or an opted-in candidate gets
            // none at all on the stall they hit most.
            "silenceCandidateLedWriting": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    framework_evidence: vec![
                        spoken(0, FrameworkPhase::Repeat, "Restated the problem."),
                        spoken(0, FrameworkPhase::Example, "Walked through an example."),
                        spoken(0, FrameworkPhase::Algorithm, "Outlined a planned algorithm."),
                    ],
                    language: "python".to_string(),
                    code_templates: [(
                        "python".to_string(),
                        "def two_sum(nums, target):\n    return []\n".to_string(),
                    )]
                    .into(),
                    code: "def two_sum(nums, target):\n    seen = {}\n    return []\n".to_string(),
                    ..RuntimeState::default()
                },
                &working,
                Some(&excerpt),
            ),

            // Repeat, Example and Algorithm recorded, same as
            // `silenceCandidateLedBeforeCoding`, but the editor holds one
            // character over the starter: too little to count as written
            // (`code_written` needs `MIN_WRITTEN_CHARS`), yet not the starter
            // either, so `code_untouched` is also false. This is the one
            // `candidate_led_certain` branch with no prior golden coverage;
            // replacing it with the plain open question would leave the suite
            // green.
            "silenceCandidateLedTouchedNotWritten": silence_nudge(
                &RuntimeState {
                    candidate_led_enabled: true,
                    framework_evidence: vec![
                        spoken(0, FrameworkPhase::Repeat, "Restated the problem."),
                        spoken(0, FrameworkPhase::Example, "Walked through an example."),
                        spoken(0, FrameworkPhase::Algorithm, "Outlined a planned algorithm."),
                    ],
                    language: "python".to_string(),
                    code_templates: [(
                        "python".to_string(),
                        "def two_sum(nums, target):\n    return []\n".to_string(),
                    )]
                    .into(),
                    code: "def two_sum(nums, target):\n    return [x]\n".to_string(),
                    ..RuntimeState::default()
                },
                &empty,
                None,
            ),
            "coldRestart": cold_restart(&cold_state),
            "coldRestartEmpty": cold_restart(&RuntimeState::default()),

            // The form a recovery actually sends when a reply was owed: a cold
            // briefing naming the lost event. Joined at the call site rather
            // than built by one builder, so without this the digest could not
            // see it.
            "coldRestartOwed": with_owed_reply(
                cold_restart(&cold_state),
                Some(Some("[SYSTEM EVENT] The candidate just ran the built-in test cases and every one passed.")),
            ),
            "review": proactive_review(&RuntimeState::default(), &working_changed, Some(&excerpt)),
            "reviewWithoutExcerpt": proactive_review(&RuntimeState::default(), &working, None),
            "time": time_warning(&RuntimeState::default()),
            "wrapCandidate": wrap_up("candidate_ended", false),
            "wrapTimer": wrap_up("time_up", false),
            "wrapBehavioral": wrap_up("time_up", true),
            "wrapComplete": wrap_up("interview_complete", false),
            "interim": interim_review_prompt(&InterimReviewInput {
                example_drawing_enabled: false,
                problem,
                interview_mode: InterviewMode::Coding,
                transcript_window: "Candidate: I will use a hash map.",
                code: "seen = {}",
                language: "python",
                already_recorded: "Candidate restated the inputs and the return shape.",
                evidence: &working_interim,
            }),
            "boardInterim": interim_review_prompt(&InterimReviewInput {
                example_drawing_enabled: false,
                problem,
                interview_mode: InterviewMode::Whiteboard,
                transcript_window: "Candidate: I will draw the array and walk two pointers inward.",
                code: "",
                language: "python",
                already_recorded: "",
                evidence: &empty,
            }),
            "interimEmpty": interim_review_prompt(&InterimReviewInput {
                example_drawing_enabled: false,
                problem,
                interview_mode: InterviewMode::Coding,
                transcript_window: "",
                code: "",
                language: "python",
                already_recorded: "",
                evidence: &empty,
            }),
            "interimSystem": interim_system_instruction(),
            "phaseJudge": phase_judge_prompt(&PhaseJudgeInput {
                problem,
                open: &["repeat", "optimizations"],
                repeat: RepeatCue::None,
                transcript_window: "Candidate: I return the indices of the two numbers.",
                code: "seen = {}",
                language: "python",
                interview_mode: InterviewMode::Coding,
            }),
            "phaseJudgeBoard": phase_judge_prompt(&PhaseJudgeInput {
                problem,
                open: &["repeat", "algorithm"],
                repeat: RepeatCue::None,
                transcript_window: "Candidate: I draw the array and sweep it once.",
                code: "",
                language: "python",
                interview_mode: InterviewMode::Whiteboard,
            }),
            "phaseJudgeSystem": phase_judge_system_instruction(),
            "receivedTestNote": received_test_note(&RuntimeState::default(), false),
            "unvoicedRecordNote": unvoiced_record_note(),
            "phaseJudgmentNote": phase_judgment_note(
                &RuntimeState::default(),
                &[FrameworkEvidence {
                    at_ms: 0,
                    phase: FrameworkPhase::Repeat,
                    source: EvidenceSource::CandidateSpeech,
                    kind: EvidenceKind::Observed,
                    confidence: 70,
                    summary: "Restated it.".to_string(),
                    framework_version: FRAMEWORK_VERSION,
                }],
                false,
            ),
            "exampleInstructions": build_instructions_for_plan(problem, 45, &codetrial::runtime::RuntimeOptions { example_drawing_enabled: true, ..Default::default() }),
            "candidateLedInstructions": build_instructions_for_plan(problem, 45, &codetrial::runtime::RuntimeOptions { candidate_led_enabled: true, ..Default::default() }),
            "exampleReportSystem": report_system_instruction(InterviewMode::Coding, true),
            "exampleInterim": interim_review_prompt(&InterimReviewInput { problem, example_drawing_enabled: true, interview_mode: InterviewMode::Coding, transcript_window: "Candidate: I will use a hash map.", code: "seen = {}", language: "python", already_recorded: "", evidence: &working_interim }),
            "reportSystem": report_system_instruction(InterviewMode::Coding, false),
            "boardReportSystem": report_system_instruction(InterviewMode::Whiteboard, false),
            "testsPass": test_results_reaction("3/3 passed", true, TestRecord::Record, None, &RuntimeState::default(), SincePrevious::Other,),
            "testsFail": test_results_reaction(
                &reaction_test_summary,
                false,
                TestRecord::Record,
                changed_excerpt("python", "", "def two_sum(nums, target):\n    return []").as_deref(),
                &RuntimeState::default(),
                SincePrevious::Other,
            ),
            "testsSetupError": test_setup_error_reaction("The runner could not start.", None),
            "logHint": log_hint_text(2),
            "unloggedHelpNote": codetrial::agent::unlogged_help_note(3),
            "hintRung": hint_rung_text(2, 2, "Compare the current value with what you recorded."),
            "hintRungWithheld": hint_rung_withheld_text(2),
            "hintLadderUsed": hint_ladder_used_text(4),
            "hintRungHeld": ({ let mut state = RuntimeState { candidate_led_enabled: true, hint_ladder: &["Look at the ends."; 3], ..RuntimeState::default() }; record_hint(&mut state, true); record_hint(&mut state, true) }),
            "hintRungHeldForWork": ({ let mut state = RuntimeState { candidate_led_enabled: true, hint_ladder: &["Look at the ends."; 3], ..RuntimeState::default() }; record_hint(&mut state, true); for phase in ["repeat", "example", "algorithm"] { let said = json!({"phase": phase, "source": "candidate_speech", "kind": "observed", "confidence": 90, "summary": "Said it."}); record_framework_evidence(&mut state, &said).unwrap(); } record_hint(&mut state, true) }),
            "report": report_prompt(ReportPromptInput {
                transcript: "Candidate: I will use a hash map.",
                final_code: "def two_sum(nums, target): return []",
                hints_used: 2,
                hint_rung: 2,
                elapsed_min: 12.4,
                test_summary: &report_test_summary,
                evidence: &working_report,
                follow_up_release: codetrial::agent::FollowUpRelease::All,
    ..report_input(problem)
    }),
            "boardReport": report_prompt(ReportPromptInput {
                interview_mode: InterviewMode::Whiteboard,
                board_attached: true,
                transcript: "Candidate: I will keep a map of what I have seen.",
                hints_used: 1,
                hint_rung: 1,
                elapsed_min: 31.0,
                behavioral_round: BehavioralRound::NotConfigured,
    ..report_input(problem)
    }),
            "boardReportNoBoard": report_prompt(ReportPromptInput {
                interview_mode: InterviewMode::Whiteboard,
                transcript: "Candidate: I would rather talk it through.",
                elapsed_min: 8.0,
                behavioral_round: BehavioralRound::NotConfigured,
    ..report_input(problem)
    }),
            "reportEmpty": report_prompt(ReportPromptInput {
                elapsed_min: 0.0,
                behavioral_round: BehavioralRound::NeverOpened,
                communication_evidence: CommunicationEvidence::NoSpeech,
    ..report_input(problem)
    }),
            "reportInsufficient": report_prompt(ReportPromptInput {
                transcript: "Candidate: yes",
                elapsed_min: 0.0,
                behavioral_round: BehavioralRound::NeverOpened,
                communication_evidence: CommunicationEvidence::Insufficient,
    ..report_input(problem)
    }),
            "reportHalfElapsed": report_prompt(ReportPromptInput {
                elapsed_min: 12.5,
                behavioral_round: BehavioralRound::NotConfigured,
                communication_evidence: CommunicationEvidence::NoSpeech,
    ..report_input(problem)
    }),

            // Assembled by the real builder rather than written out here. A
            // hand-copied literal would freeze the shape this fixture believes
            // in, which is the one thing a golden fixture must not do: the two
            // labels could then drift and nothing would notice.
            "reportProgressive": report_prompt(ReportPromptInput {
                transcript: "Candidate: I will use a hash map.",
                rolling_assessment: &rolling_assessment(

                    // A real row, not a hand-copied approximation of one.
                    // `at_ms` is the only field a fixture cannot freeze, and
                    // the rendering deliberately leaves it out.
                    &[spoken(0, FrameworkPhase::Algorithm, "Candidate chose a hash map and said why.")],
                    &["Candidate named the duplicate-value case unprompted.".to_string()],
                ),
                final_code: "def two_sum(nums, target): return []",
                hints_used: 2,
                hint_rung: 2,
                elapsed_min: 12.4,
                test_summary: "Latest test run: 2/3 cases passed.",
    ..report_input(problem)
    }),
            "reportMultiline": report_prompt(ReportPromptInput {
                transcript: "Candidate: I will use a hash map.",
                final_code: "def two_sum(nums, target):\n    return [0, 1]",
                hints_used: 1,
                hint_rung: 1,
                test_summary: "Latest test run (run #1, python): 2/3 cases passed.",
    ..report_input(problem)
    }),
        });
    for (key, prompt) in report_grounding::phase_judge_repeat_samples(problem) {
        prompts[key] = json!(prompt);
    }
    prompts["openQuestionNote"] = json!(codetrial::agent::open_question_note(3));
    prompts["earlyCloseCorrection"] =
        json!(codetrial::agent::early_close_correction(&RuntimeState {
            interview_loop: InterviewLoop::CodingOnly,
            coding_minutes: 45,
            behavioral_minutes: 0,
            ..RuntimeState::default()
        }));

    // Outside the literal because more keys there pass the json! macro's
    // recursion limit. The map is sorted, so where a key is added changes
    // nothing in the golden. The warning offers a trace instead of a run when
    // the browser cannot run the language on screen.
    prompts["timeRunnerMissing"] = json!(time_warning(&RuntimeState {
        language: "python".to_string(),
        runner_unavailable: Some("python".to_string()),
        ..RuntimeState::default()
    }));
    let execution_disabled = RuntimeState {
        code_execution_disabled: true,
        ..RuntimeState::default()
    };
    prompts["instructionsExecutionDisabled"] = json!(build_instructions_for_plan(
        problem,
        45,
        &codetrial::runtime::RuntimeOptions {
            code_execution_disabled: true,
            ..Default::default()
        },
    ));
    prompts["timeExecutionDisabled"] = json!(time_warning(&execution_disabled));
    prompts["coldRestartExecutionDisabled"] = json!(cold_restart(&execution_disabled));
    prompts["silenceExecutionDisabled"] = json!(silence_nudge(&execution_disabled, "", None));

    // The states the #66 prompts differ on: a run of the code on screen, and
    // that run with the coding gate passed.
    let tested_state = RuntimeState {
        last_test_run: Some(json!({"language": "python", "passed": 3, "total": 3})),
        test_runs: 1,
        last_test_run_code: Some(TestedCode {
            language: "python".to_string(),
            code: "def two_sum(nums, target):".to_string(),
        }),
        tested_code: Some(TestedCode {
            language: "python".to_string(),
            code: "def two_sum(nums, target):".to_string(),
        }),
        code: "def two_sum(nums, target):".to_string(),
        ..RuntimeState::default()
    };
    let mut solved_state = tested_state.clone();
    note_observed(
        &mut solved_state,
        "optimizations",
        "candidate_speech",
        90,
        "candidate completed optimizations",
    )
    .unwrap();
    let mut both = solved_state.clone();
    note_observed(
        &mut both,
        "test",
        "test_event",
        90,
        "candidate completed test",
    )
    .unwrap();
    let solved_state = both;
    let behavioral_state = RuntimeState {
        behavioral_round_started: true,
        ..RuntimeState::default()
    };
    for (name, prompt) in [
        ("silenceTested", silence_nudge(&tested_state, "", None)),
        ("silenceSolved", silence_nudge(&solved_state, "", None)),
        (
            "silenceSetupError",
            silence_nudge(
                &RuntimeState {
                    last_test_run: Some(json!({"setupError": "runner unavailable"})),
                    tested_code: None,
                    last_test_run_code: None,
                    ..tested_state.clone()
                },
                "",
                None,
            ),
        ),
        ("compressedContext", compressed_context(&tested_state)),
        ("compressedContextSolved", compressed_context(&solved_state)),
        ("reviewTested", proactive_review(&tested_state, "", None)),
        ("timeTested", time_warning(&tested_state)),
        ("timeSolved", time_warning(&solved_state)),
        (
            "resumedContext",
            resumed_context(&tested_state, false, None),
        ),
        (
            "resumedContextReply",
            resumed_context(&tested_state, true, None),
        ),
        (
            "resumedContextSolved",
            resumed_context(&solved_state, false, None),
        ),
        (
            "resumedContextBehavioral",
            resumed_context(&behavioral_state, false, None),
        ),
        (
            "testsPassAnalysed",
            test_results_reaction(
                "3/3 passed",
                true,
                TestRecord::Settled,
                None,
                &solved_state,
                SincePrevious::Unchanged,
            ),
        ),
        (
            "testsPassRewritten",
            test_results_reaction(
                "3/3 passed",
                true,
                TestRecord::Settled,
                None,
                &solved_state,
                SincePrevious::Rewritten,
            ),
        ),
    ] {
        prompts[name] = json!(prompt);
    }
    prompts["testsPassRunAgain"] = json!(test_results_reaction(
        "3/3 passed",
        true,
        TestRecord::RunAgain,
        None,
        &RuntimeState::default(),
        SincePrevious::Other,
    ));
    prompts["testsRecordEarlier"] = json!(uncredited_test_results_reaction(
        "3/3 passed",
        None,
        &RuntimeState::default(),
        true,
    ));
    prompts["testsUncredited"] = json!(uncredited_test_results_reaction(
        "3/3 passed",
        None,
        &RuntimeState::default(),
        false,
    ));
    prompts["testsFailNotRecordable"] = json!(test_results_reaction(
        "2/3 passed",
        false,
        TestRecord::Settled,
        None,
        &RuntimeState::default(),
        SincePrevious::Other,
    ));
    prompts["testsFailRunAgain"] = json!(test_results_reaction(
        "2/3 passed",
        false,
        TestRecord::RunAgain,
        None,
        &RuntimeState::default(),
        SincePrevious::Other,
    ));
    prompts["testsRunnerUnavailable"] = json!(test_runner_unavailable_reaction(
        "Compiler Explorer returned HTTP 503.",
        None
    ));
    prompts["testsRunnerOutage"] = json!(test_runner_outage_reaction(
        "Compiler Explorer returned HTTP 503.",
        None
    ));

    // A run the reaction cooldown kept quiet, told as context.
    let ran = "def two_sum(nums, target):\n    return []\n";
    for (name, code, unavailable) in [
        ("testsUnreacted", ran, false),
        ("testsUnreactedOtherSource", "def two_sum(", false),
        ("testsUnreactedOutage", ran, true),
    ] {
        let run = if unavailable {
            json!({"setupError": "Compiler Explorer returned HTTP 503."})
        } else {
            json!({"language": "python", "passed": 2, "total": 3})
        };
        let state = RuntimeState {
            language: "python".into(),
            code: code.into(),
            code_shown: code.into(),
            last_test_run: Some(run),
            last_test_run_code: Some(TestedCode {
                language: "python".into(),
                code: ran.into(),
            }),
            test_runs: 2,
            runner_unavailable: unavailable.then(|| "python".into()),
            ..RuntimeState::default()
        };
        prompts[name] = json!(codetrial::agent::unreacted_test_run(&state));
    }
    for (name, prompt) in follow_ups::golden_samples() {
        prompts[name] = json!(prompt);
    }
    prompts
}

fn valid_strict_report() -> Value {
    let mut report = json!({
        "codingScore": 82,
        "communicationScore": 74,
        "decision": "HIRE",
        "summary": "You produced a grounded solution and explained the main trade-offs.",
        "codingFeedback": {"strengths": ["Correct core", "Clear implementation"]},
        "communicationFeedback": {"strengths": ["Clear narration", "Direct answers"]},
    });
    set_improvements(
        &mut report,
        &[
            ("Algorithm", "Explain complexity"),
            ("Test", "Test boundaries"),
            ("Action", "Name your own action"),
            ("Result", "State the result"),
        ],
    );
    report
}

/// What a report of an interview that said `lines` is told about its speech.
fn communication_evidence(lines: &[String]) -> CommunicationEvidence {
    ReportRounds::of(&RuntimeState {
        transcript: lines.to_vec(),
        ..RuntimeState::default()
    })
    .communication_evidence
}

/// The rounds a report is judged under, with the follow-ups released.
fn rounds(behavioral_opened: bool) -> ReportRounds {
    ReportRounds {
        behavioral_opened,
        follow_up_release: codetrial::agent::FollowUpRelease::All,
        communication_evidence: CommunicationEvidence::Sufficient,
    }
}

/// A report as the longest interview is judged: both rounds, every follow-up,
/// enough speech, and no example drawing.
fn validate_report_candidate(raw: &Value, problem: &Problem) -> Result<Value, Vec<String>> {
    validate_report_for_round(raw, problem, rounds(true), InterviewMode::Coding, false)
}

/// Puts each phase's weakness everywhere the validator looks for it. The first
/// half are the coding feedback's and the rest the communication feedback's.
fn set_improvements(report: &mut Value, improvements: &[(&str, &str)]) {
    let weaknesses: Vec<_> = improvements.iter().map(|(_, weakness)| *weakness).collect();
    let (coding, communication) = weaknesses.split_at(weaknesses.len() / 2);
    report["codingFeedback"]["improvements"] = json!(coding);
    report["communicationFeedback"]["improvements"] = json!(communication);
    report["improvementPlan"] = improvements
        .iter()
        .map(|(phase, weakness)| {
            json!({
                "phase": phase, "weakness": weakness, "impact": "medium", "frequency": 1,
                "drill": "Practice the missing step", "durationMin": 5,
                "successCriterion": "State it without prompting",
                "selfReview": ["Grounded in evidence"],
            })
        })
        .collect();
    let phases: Vec<_> = FRAMEWORK_PHASE_NAMES
        .iter()
        .map(|phase| {
            let tags: Vec<_> = improvements
                .iter()
                .filter(|(assigned, _)| assigned == phase)
                .map(|(_, weakness)| *weakness)
                .collect();
            json!({"phase": phase, "score": 75, "weaknessTags": tags})
        })
        .collect();
    report["frameworkAssessment"] = json!({"rubricVersion": 1, "phases": phases});
}

const FRAMEWORK_PHASE_NAMES: [&str; 10] = [
    "Repeat",
    "Example",
    "Algorithm",
    "Coding",
    "Test",
    "Optimizations",
    "Situation",
    "Task",
    "Action",
    "Result",
];

fn exact_fixture_keys(value: &Value, expected: &[&str], path: &str) {
    let object = value
        .as_object()
        .unwrap_or_else(|| panic!("{path} must be an object"));
    let actual = object
        .keys()
        .map(String::as_str)
        .collect::<std::collections::BTreeSet<_>>();
    let expected = expected
        .iter()
        .copied()
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(actual, expected, "{path} has schema drift");
}

/// What the report model reads: the system instruction and the brief.
fn model_report_input(brief: String) -> String {
    format!(
        "{}\n\n{brief}",
        report_system_instruction(InterviewMode::Coding, false)
    )
}

/// Puts the interview past its coding round, which is the state the browser's
/// one `round_transition` announcement arrives in.
///
/// Spends the budget rather than winding `started_at` back: `Instant` counts
/// from boot, and subtracting the default thirty-seven minute budget panics
/// outright on a machine that has been up for less than that.
fn past_the_coding_round(state: &mut RuntimeState) {
    state.coding_minutes = 0;
}

/// Past the coding round with Test and Optimizations evidence recorded, so the
/// round transition's completion gate opens the behavioral round.
fn past_the_coding_gate(state: &mut RuntimeState) {
    past_the_coding_round(state);
    record_coding_gate_evidence(state);
}

/// Test and Optimizations evidence, which is what the coding completion gate
/// reads, with the run Test needs received first. The state needs code in the
/// editor for either to be accepted.
fn record_coding_gate_evidence(state: &mut RuntimeState) {
    receive_test_run(state);
    for phase in ["test", "optimizations"] {
        record_observed(state, phase);
    }
}

/// Observed evidence for `phase` from its usual source.
fn record_observed(state: &mut RuntimeState, phase: &str) {
    record_framework_evidence(state, &json!({"phase": phase, "source": observed_source(phase), "kind": "observed", "confidence": 90, "summary": format!("candidate completed {phase}")})).unwrap();
}

/// Reports a test run of the code `state` holds, as the page submits it.
fn run_tests(state: &mut RuntimeState, passed: i64, total: i64) -> DataEventResult {
    let packet = json!({
        "language": state.language, "passed": passed, "total": total, "code": state.code,
    });
    apply_data_event(state, TOPIC_TEST_RESULTS, &packet, 100.0)
}

/// Publishes the editor buffer under `language`, as a keystroke or a tab click
/// sends it.
fn type_code(state: &mut RuntimeState, language: &str, code: &str) -> DataEventResult {
    deliver(
        state,
        TOPIC_CODE_UPDATE,
        &json!({"language": language, "code": code}),
    )
}

/// Applies one control packet, as the page sends it.
fn control(state: &mut RuntimeState, payload: Value) -> DataEventResult {
    apply_data_event(state, TOPIC_CONTROL, &payload, 0.0)
}

/// The Thinking button, pressed (`true`) or released with Continue.
fn toggle_thinking(state: &mut RuntimeState, thinking: bool) -> DataEventResult {
    control(state, json!({"type":"thinking","thinking":thinking}))
}

fn evaluation_reaction(case: &Value, state: &mut RuntimeState) -> String {
    let reaction = &case["reaction"];
    let code = reaction["code"].as_str().expect("reaction code is text");
    if !code.is_empty() && case["round"] != "started" {
        let result = deliver(
            state,
            TOPIC_CODE_UPDATE,
            &json!({"code": code, "language": "python"}),
        );
        assert!(
            result.update_last_code_change,
            "scenario code did not reach production state"
        );
        assert_eq!(state.code, code);
    }
    match reaction["kind"].as_str().expect("reaction kind is text") {
        "silence" => {
            // An empty scenario editor is an empty production editor: the nudge
            // leaves out the branch the server can rule out itself.
            if code.is_empty() {
                state.code.clear();
            }
            silence_nudge(state, "", changed_excerpt("python", "", code).as_deref())
        }
        "proactive" => proactive_review(state, "", changed_excerpt("python", "", code).as_deref()),
        "tests_failed" | "tests_passed" => {
            let all_passed = reaction["kind"] == "tests_passed";
            let before = state.test_runs;
            let result = deliver(
                state,
                TOPIC_TEST_RESULTS,
                &json!({
                    "language": "python", "passed": if all_passed { 3 } else { 1 },
                    "total": 3, "cases": [], "setupError": null, "code": state.code
                }),
            );
            assert_eq!(state.test_runs, before + 1);
            assert!(state.last_test_run.is_some());
            result
                .generate_reply
                .expect("test event produces a reaction")
        }
        "round_gate" => {
            past_the_coding_round(state);
            deliver(
                state,
                TOPIC_CONTROL,
                &json!({"type":"round_transition", "round":"behavioral"}),
            )
            .generate_reply
            .expect("round gate produces a reaction")
        }
        "report" => {
            let transcript = case["transcript"].as_str().expect("transcript is text");
            let communication_evidence =
                communication_evidence(&transcript.lines().map(str::to_owned).collect::<Vec<_>>());
            model_report_input(report_prompt(ReportPromptInput {
                transcript,
                final_code: code,
                hints_used: case["hintsUsed"].as_u64().expect("hint count is integer") as u32,
                elapsed_min: 20.0,
                test_summary: "No trusted server-side test was available.",
                behavioral_round: BehavioralRound::of(state),
                communication_evidence,
                ..report_input(get_problem(Some("two-sum")))
            }))
        }
        other => panic!("unknown reaction kind {other}"),
    }
}

fn record_evaluation_evidence(state: &mut RuntimeState, item: &Value, id: &str) -> String {
    let existing_test = (item["phase"] == "test" && item["source"] == "test_event")
        .then(|| {
            state
                .framework_evidence
                .iter()
                .find(|row| {
                    row.phase == FrameworkPhase::Test
                        && row.source == EvidenceSource::TestEvent
                        && row.kind != EvidenceKind::Skipped
                })
                .cloned()
        })
        .flatten();
    let recorded = record_framework_evidence(state, item)
        .unwrap_or_else(|error| panic!("{id}: invalid evidence: {error}"));
    if let Some(existing) = existing_test {
        assert_eq!(
            recorded, existing,
            "{id}: a model call must retain the received Test row"
        );
        return "test".to_string();
    }
    let recorded_json = framework_evidence_json(&recorded);
    for key in ["phase", "source", "kind", "confidence", "summary"] {
        assert_eq!(
            recorded_json[key], item[key],
            "{id}: evidence drift at {key}"
        );
    }
    recorded_json["phase"].as_str().unwrap().to_string()
}

// Cross-implementation wire fixtures.
//
// Every data-channel topic has a producer in `web/lib.js` and a consumer in
// `src/agent.rs`, and each used to be tested only against itself. That is how
// the integrity hash diverged: both sides passed their own tests, the agent
// refused every event the browser sent, and the gate stayed green while camera
// interviews shipped reports with the evidence section empty.
//
// The fixtures below are real producer output, generated by
// `scripts/gen-wire-fixtures.mjs`, which also runs `--check` in
// `scripts/test.sh` so a producer change cannot leave them stale. Do not
// hand-edit them; regenerating them is the only thing that makes them evidence.

fn wire_fixture(raw: &str) -> (String, Vec<(String, Value)>) {
    let fixture: Value = serde_json::from_str(raw).expect("fixture parses");
    let topic = fixture["topic"]
        .as_str()
        .expect("fixture names the topic it was published on")
        .to_string();
    let cases = fixture["cases"]
        .as_array()
        .expect("fixture carries cases")
        .iter()
        .map(|case| {
            let name = case["name"].as_str().expect("case is named").to_string();
            (name, case["payload"].clone())
        })
        .collect();
    (topic, cases)
}

fn wire_case<'a>(cases: &'a [(String, Value)], name: &str) -> &'a Value {
    cases
        .iter()
        .find(|(case, _)| case == name)
        .map(|(_, payload)| payload)
        .unwrap_or_else(|| panic!("the fixture no longer carries the {name} case"))
}

/// The agent's reaction to a test run is chosen from `passed`, `total`, and
/// `setupError`. A renamed field on the producer side does not fail anything;
///
/// Builds a chain the way `web/interview.js` does: every event takes the next
/// sequence number and hangs off the previous hash, whatever the agent decides
/// to do with it.
struct Chain {
    seq: u64,
    prev_hash: String,
}

impl Chain {
    fn new() -> Self {
        Self {
            seq: 0,
            prev_hash: String::new(),
        }
    }

    fn push(&mut self, state: &mut RuntimeState, event_type: &str, severity: &str) {
        self.push_citing(state, event_type, severity, &[]);
    }

    fn push_citing(
        &mut self,
        state: &mut RuntimeState,
        event_type: &str,
        severity: &str,
        source_event_ids: &[&str],
    ) {
        self.seq += 1;
        let event = integrity_event_with_source_ids(
            IntegrityEventInput {
                seq: self.seq,
                prev_hash: &self.prev_hash,
                event_type,
                severity,
                source: if event_type == "INTEGRITY_HEARTBEAT" {
                    "heartbeat"
                } else {
                    "camera"
                },
                ..Default::default()
            },
            source_event_ids,
        );
        self.prev_hash = event["hash"].as_str().expect("hash").to_string();
        apply_data_event(state, "integrity", &event, TEST_REACTION_COOLDOWN_S);
    }
}

fn stored_types(state: &RuntimeState) -> Vec<&str> {
    state
        .integrity_events
        .iter()
        .filter_map(|event| event["type"].as_str())
        .collect()
}

// The tests live in `tests/agent/`, declared below, as modules of this target
// rather than targets of their own: cargo discovers only `tests/*.rs`, and this
// crate statically links libwebrtc, so a file per subject there would pay that
// link once per file. Helpers and imports stay here.
//
// `include_str!` resolves against the file that writes it, so a fixture path
// that moved into `tests/agent/` carries one more `../` than it does here.

#[path = "agent/prompts.rs"]
mod prompts;

#[path = "agent/excerpt.rs"]
mod excerpt;

#[path = "agent/report_grounding.rs"]
mod report_grounding;

#[path = "agent/framework.rs"]
mod framework;

#[path = "agent/follow_ups.rs"]
mod follow_ups;

#[path = "agent/pushback.rs"]
mod pushback;

#[path = "agent/restatement_comments.rs"]
mod restatement_comments;

#[path = "agent/wire.rs"]
mod wire;

#[path = "agent/integrity.rs"]
mod integrity;

#[path = "agent/report.rs"]
mod report;

#[path = "agent/communication.rs"]
mod communication;

#[path = "agent/problems.rs"]
mod problems;

#[path = "agent/runtime.rs"]
mod runtime;

#[path = "agent/whiteboard.rs"]
mod whiteboard;

#[path = "agent/hints.rs"]
mod hints;
