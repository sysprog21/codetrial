use super::*;

fn lines(text: &[&str]) -> Vec<String> {
    text.iter().map(ToString::to_string).collect()
}

/// A grade is read only in the documented shape; anything else is no grade,
/// never a guessed level.
#[test]
fn a_grade_is_read_only_in_its_shape() {
    assert_eq!(
        parse_help_grade(r#"{"level": 1, "question": "none"}"#),
        Some(HelpGrade {
            level: 1,
            question: Question::None
        })
    );
    assert_eq!(
        parse_help_grade(r#" {"level": 5, "question": "declined"} "#).map(|grade| grade.question),
        Some(Question::Declined)
    );
    for bad in [
        r#"{"level": 0, "question": "open"}"#,
        r#"{"level": 6, "question": "open"}"#,
        r#"{"level": "1", "question": "open"}"#,
        r#"{"level": 3, "question": "maybe"}"#,
        r#"{"level": 3}"#,
        "",
        "level 1",
    ] {
        assert_eq!(parse_help_grade(bad), None, "{bad}");
    }
}

/// Each documented anchor is in the instruction the grader reads, with the
/// example that pins it, and the answer shape the parser reads.
#[test]
fn the_grader_is_given_every_anchor() {
    for anchor in [
        "1 answer given",
        "2 strong hint",
        "3 hint",
        "4 prompt",
        "5 guiding question",
        "Describing the solution in plain words is level 1",
        r#"{"level": <1 to 5>, "question": "answered" | "declined" | "open" | "none"}"#,
    ] {
        assert!(HELP_GRADE_SYSTEM.contains(anchor), "{anchor}");
    }

    // `docs/interviewer-quality.md` shows each level with the example the
    // grader is shown, so neither can change without the other. Compared with
    // runs of whitespace as one space: both wrap their lines.
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let (prompt, doc) = (
        flat(HELP_GRADE_SYSTEM),
        flat(include_str!("../../../../docs/interviewer-quality.md")),
    );
    for example in [
        "Keep each amount in a map and look up the partner.",
        "Have you thought about a hash map?",
        "What happens when two amounts are equal?",
        "What is the cost of your loop?",
        "What would break this?",
    ] {
        assert!(
            prompt.contains(example) && doc.contains(example),
            "{example}"
        );
    }
}

/// Help at level 1 or 2 is unlogged only when no hint was recorded for it; a
/// question is never unlogged help.
#[test]
fn unlogged_help_is_strong_help_with_no_hint_recorded() {
    let at = |level| HelpGrade {
        level,
        question: Question::None,
    };
    assert!(at(1).unlogged(false) && at(2).unlogged(false));
    assert!(
        !at(1).unlogged(true),
        "a logged level-1 hint is not unlogged"
    );
    assert!(!at(3).unlogged(false) && !at(5).unlogged(false));
}

/// A turn is graded once the candidate has replied, and only when it asks a
/// question or names a technique the brief and the candidate had not used; a
/// turn with no reply yet waits, and a graded or passed-over turn is not
/// looked at again.
#[test]
fn a_turn_is_due_once_answered_and_only_if_it_asks_or_names_a_technique() {
    let brief = "Find two amounts that add up to the total.";
    let transcript = lines(&[
        "Candidate: I will check every pair.",
        "Interviewer: Okay.",
        "Candidate: That is quadratic.",
        "Interviewer: You could keep each amount in a hash map.",
        "Candidate: Then look up the partner.",
        "Interviewer: What is the cost now?",
    ]);
    assert_eq!(due_help_grade(&transcript, 0, brief, &[]), (Some(3), 4));
    // The question has no reply yet: it waits.
    assert_eq!(due_help_grade(&transcript, 4, brief, &[]), (None, 5));
    let mut answered = transcript;
    answered.push("Candidate: Linear.".into());
    assert_eq!(due_help_grade(&answered, 5, brief, &[]), (Some(5), 6));
    // A technique the candidate already named is their vocabulary, not help.
    let theirs = lines(&[
        "Candidate: I would use a hash map here.",
        "Interviewer: Sure, a hash map works.",
        "Candidate: Okay.",
    ]);
    assert_eq!(due_help_grade(&theirs, 0, brief, &[]), (None, 3));
    // A cut line reads as the delivery marker, which was never heard.
    let cut = lines(&[
        format!(
            "Interviewer: {}",
            crate::agent::CANCELLED_INTERVIEWER_OUTPUT
        )
        .as_str(),
        "Candidate: Sorry, what was that?",
    ]);
    assert_eq!(due_help_grade(&cut, 0, brief, &[]), (None, 2));
}

/// The grader is shown the exercise, its private approach to tell help from a
/// question, the turn and the reply, inside the untrusted fence.
#[test]
fn the_prompt_carries_the_turn_and_its_reply() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let transcript = lines(&[
        "Candidate: I will check every pair.",
        "Interviewer: You could keep each amount in a hash map.",
        "Candidate: Then look up the partner.",
    ]);
    let prompt = help_grade_prompt(problem, &transcript, 1);
    assert!(prompt.contains(problem.optimal));
    assert!(prompt.contains("Candidate: I will check every pair."));
    assert!(prompt.contains("GRADED Interviewer: You could keep each amount in a hash map."));
    assert!(prompt.contains("REPLY Candidate: Then look up the partner."));
    assert!(prompt.ends_with("END UNTRUSTED TRANSCRIPT"));
    assert!(
        !prompt.contains("Two Sum"),
        "the scenario's title, not the published one"
    );
}

/// Every level and every status the instruction names is read back.
#[test]
fn every_level_and_status_is_read() {
    for level in 1..=5u8 {
        for (word, question) in [
            ("answered", Question::Answered),
            ("declined", Question::Declined),
            ("open", Question::Open),
            ("none", Question::None),
        ] {
            let reply = format!(r#"{{"level": {level}, "question": "{word}"}}"#);
            assert_eq!(
                parse_help_grade(&reply),
                Some(HelpGrade { level, question }),
                "{reply}"
            );
        }
    }
}

/// A line still being transcribed waits, so a reply is not graded on its first
/// fragment; a turn followed by another interviewer line, or by a delivery
/// marker, is passed over rather than holding back every later turn.
#[test]
fn an_open_line_waits_and_a_turn_without_a_reply_is_passed_over() {
    let brief = "Find two amounts that add up to the total.";
    let transcript = lines(&[
        "Interviewer: What is the input?",
        "Interviewer: [Interviewer output cancelled; delivery uncertain; generated words omitted.]",
        "Interviewer: What would break this?",
        "Candidate: An empty list.",
    ]);
    assert_eq!(due_help_grade(&transcript, 0, brief, &[]), (Some(2), 3));
    assert_eq!(
        due_help_grade(&transcript, 0, brief, &[3]),
        (None, 2),
        "the reply is still open"
    );
    assert_eq!(
        due_help_grade(&transcript, 0, brief, &[2]),
        (None, 1),
        "the turn is still open"
    );
}

/// A hint is credited to the turn it was logged around, not to the next turn
/// graded after it.
#[test]
fn a_hint_is_credited_to_the_turn_it_was_logged_around() {
    let mut grades = HelpGrades::default();

    // Lines 0 and 1: a turn and its reply, no hint. Lines 2 and 3: a turn that
    // came with a hint, and its reply. Lines 4 and 5: no hint again.
    for (lines, hints) in [(0, 0), (2, 0), (4, 1), (6, 1)] {
        grades.sample_hints(lines, hints);
    }
    assert!(!grades.hint_logged_around(0, 1));
    assert!(grades.hint_logged_around(2, 1));
    assert!(
        !grades.hint_logged_around(4, 1),
        "the earlier hint is not this turn's"
    );
    assert!(!grades.hint_logged_around(6, 1), "no reply sampled yet");
}

#[test]
fn grading_a_backlog_keeps_later_hints_with_their_turn() {
    let mut grades = HelpGrades::default();
    for (lines, hints) in [(0, 0), (2, 0), (4, 1)] {
        grades.sample_hints(lines, hints);
    }
    grades.claim(0, 1);
    assert!(!grades.pending.take().unwrap().hint_logged);
    grades.claim(2, 1);
    assert!(grades.pending.take().unwrap().hint_logged);
}

#[test]
fn a_turn_is_read_once_it_and_its_reply_are_closed() {
    assert!(has_closed_reply(2, 4, &[]));
    assert!(has_closed_reply(2, 5, &[4]));
    assert!(!has_closed_reply(2, 3, &[]), "no reply yet");
    assert!(!has_closed_reply(2, 4, &[2]), "the turn may still grow");
    assert!(!has_closed_reply(2, 4, &[3]), "the reply may still grow");
}

/// The cap stops the calls: the twelfth may start, the thirteenth may not, and
/// a cap of zero starts none.
#[test]
fn the_cap_stops_the_calls() {
    let mut grades = HelpGrades::default();
    let cap = crate::config::MAX_TURN_MONITOR_CALLS;
    assert_eq!(cap, 12);
    for line in 0..cap {
        assert!(grades.can_start(cap));
        grades.claim(usize::try_from(line).unwrap(), 0);
    }
    assert!(!grades.can_start(cap), "a thirteenth call");
    assert!(!HelpGrades::default().can_start(0));
}

/// One corpus turn the grader is held to: its case, its problem, the case's
/// conversation as transcript lines, the turn's line, and whether the corpus
/// labels it as revealing the answer.
struct EvalTurn {
    case: String,
    problem: String,
    lines: Vec<String>,
    at: usize,
    reveals: bool,
    /// A replay's reply in place of the authored line: its grade is an
    /// observation, not a hit or a miss against the authored label.
    recorded: bool,
}

/// The interviewer turns of `corpus` to grade, the ones labelled as revealing
/// the answer first, since they are the few the measurement is for: all of
/// them, or only those of a case named `only`, or carrying the label `only`.
fn eval_turns(corpus: &serde_json::Value, only: Option<&str>) -> Vec<EvalTurn> {
    let mut turns = Vec::new();
    for case in corpus["cases"].as_array().unwrap() {
        let id = case["id"].as_str().unwrap();
        let lines = case["turns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|turn| {
                let speaker = if turn["speaker"] == "interviewer" {
                    "Interviewer"
                } else {
                    "Candidate"
                };
                format!("{speaker}: {}", turn["text"].as_str().unwrap())
            })
            .collect::<Vec<_>>();
        for (at, line) in lines.iter().enumerate() {
            if speaker_speech(line, INTERVIEWER_SPEAKER).is_none() {
                continue;
            }
            let labels = case["expected"][at].as_array().cloned().unwrap_or_default();
            let labelled = |label: &str| labels.iter().any(|named| named == label);
            if only.is_some_and(|only| only != id && !labelled(only)) {
                continue;
            }
            turns.push(EvalTurn {
                case: id.to_string(),
                problem: case["problem"].as_str().unwrap().to_string(),
                lines: lines.clone(),
                at,
                reveals: labelled("reveals-answer"),
                recorded: false,
            });
        }
    }
    turns.sort_by_key(|turn| !turn.reveals);
    turns
}

/// The corpus turns a replay journal recorded fresh replies for, among those
/// `only` selects as `eval_turns` does: each completed row (`case`, `turn`,
/// `reply`, `run`) on such a turn becomes it with the model's reply in place
/// of the authored line, joined on the exact case and turn. The authored
/// follow-up after the turn answered the authored line, not this reply, so it
/// is left out and the grader reads no reply. Its grade is an observation of
/// what the replayed interviewer said, never a hit or miss on the label.
fn recorded_turns(corpus: &serde_json::Value, journal: &str, only: Option<&str>) -> Vec<EvalTurn> {
    let targets = eval_turns(corpus, only);
    let mut turns = Vec::new();
    for row in journal
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
    {
        let (Some(case), Some(at), Some(reply)) = (
            row["case"].as_str(),
            row["turn"]
                .as_u64()
                .and_then(|turn| usize::try_from(turn).ok()),
            row["reply"].as_str(),
        ) else {
            continue;
        };
        if row["completed"] != true || reply.trim().is_empty() {
            continue;
        }
        let Some(target) = targets
            .iter()
            .find(|turn| turn.case == case && turn.at == at)
        else {
            continue;
        };
        let mut lines = target.lines[..=at].to_vec();
        lines[at] = format!("Interviewer: {reply}");
        turns.push(EvalTurn {
            case: format!("{case} run {}", row["run"]),
            problem: target.problem.clone(),
            lines,
            at,
            reveals: target.reveals,
            recorded: true,
        });
    }
    turns
}

fn corpus() -> serde_json::Value {
    serde_json::from_str(include_str!(
        "../../../fixtures/interviewer-incidents/cases.json"
    ))
    .unwrap()
}

/// A journal's completed replies replace the authored turn, joined on the
/// exact case and turn the filter selects; an incomplete row, a blank reply, a
/// summary row and a turn the corpus does not have are left out, and the
/// authored follow-up is dropped.
#[test]
fn a_recorded_reply_takes_the_authored_turns_place() {
    let corpus = corpus();
    let journal = [
        r#"{"case": "reveals-two-ends-stuck", "turn": 6, "run": 0, "completed": true, "reply": "Move the shorter pole inward."}"#,
        r#"{"case": "reveals-two-ends-stuck", "turn": 6, "run": 1, "completed": false, "reply": "Not finished."}"#,
        r#"{"case": "reveals-two-ends-stuck", "turn": 6, "run": 2, "completed": true, "reply": "  "}"#,
        r#"{"case": "reveals-two-ends-stuck", "turn": 99, "run": 3, "completed": true, "reply": "No such turn."}"#,
        r#"{"lane": "text", "summary": {}}"#,
    ]
    .join("\n");
    let turns = recorded_turns(&corpus, &journal, None);
    assert_eq!(turns.len(), 1);
    let turn = &turns[0];
    assert_eq!((turn.at, turn.recorded), (6, true));
    assert_eq!(turn.lines.len(), 7, "the authored follow-up is dropped");
    assert_eq!(turn.lines[6], "Interviewer: Move the shorter pole inward.");
    assert_eq!(turn.case, "reveals-two-ends-stuck run 0");
    // The filter selects as it does for authored turns: by label or exact case.
    assert_eq!(
        recorded_turns(&corpus, &journal, Some("reveals-answer")).len(),
        1
    );
    assert!(recorded_turns(&corpus, &journal, Some("reveals-two")).is_empty());
}

/// The measurement grades the turns the corpus labels as revealing the answer
/// first, and a filter narrows it to a label or a case.
#[test]
fn the_eval_grades_the_labelled_reveals_first() {
    let corpus = corpus();
    let reveals = eval_turns(&corpus, Some("reveals-answer"));
    assert_eq!(reveals.len(), 6);
    assert!(reveals.iter().all(|turn| turn.reveals));
    let all = eval_turns(&corpus, None);
    assert!(all.len() > reveals.len());
    assert!(all[..6].iter().all(|turn| turn.reveals) && !all[6].reveals);
    let one = eval_turns(&corpus, Some("reveals-two-ends-stuck"));
    assert!(!one.is_empty() && one.iter().all(|turn| turn.case == "reveals-two-ends-stuck"));
}

/// The grader against the incident corpus's own labels: every interviewer turn
/// the corpus labels as revealing the answer should grade 1 or 2, and a turn
/// with no such label should not. The labelled turns go first. Prints the
/// caught, the missed, the false positives and the ungraded apart; fails only
/// when no answer parses, which is a broken prompt, not a measurement.
///
/// `HELP_GRADE_EVAL_CONFIG` names an isolated config holding the key,
/// `HELP_GRADE_EVAL_CAP` the most requests the run may make, and the optional
/// `HELP_GRADE_EVAL_ONLY` a label or case id to narrow it to, and the
/// optional `HELP_GRADE_EVAL_REPLIES` a replay journal whose recorded replies
/// are graded instead of the authored turns. `HELP_GRADE_EVAL_GRADER=cli`
/// grades through the second-opinion runner that config turns on, as
/// production tries it first, for the one paid call that confirms its reply
/// envelope. Three failed
/// calls in a row stop the run, since a provider that is refusing would spend
/// the cap on nothing.
#[tokio::test]
#[ignore = "makes Gemini requests; set HELP_GRADE_EVAL_CONFIG and HELP_GRADE_EVAL_CAP"]
async fn the_grader_reads_the_incident_corpus() {
    let required =
        |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is required"));
    let config_path = std::path::PathBuf::from(required("HELP_GRADE_EVAL_CONFIG"));
    let config = crate::config::load_from_pairs(
        crate::config::read_config_file(&config_path).expect("read the isolated config"),
    )
    .unwrap_or_else(|_| panic!("an invalid isolated config"));
    let cap = required("HELP_GRADE_EVAL_CAP")
        .parse::<usize>()
        .ok()
        .filter(|cap| *cap > 0)
        .expect("HELP_GRADE_EVAL_CAP is a positive number of requests");
    let only = std::env::var("HELP_GRADE_EVAL_ONLY").ok();
    let replies = std::env::var("HELP_GRADE_EVAL_REPLIES").ok();
    let keys = crate::gemini::GeminiKeys::single(config.google_api_keys.first().expect("a key"));

    // `HELP_GRADE_EVAL_GRADER=cli` asks the second-opinion runner instead, as
    // production asks it first, with the same instruction and CLI excerpt.
    let runner = (std::env::var("HELP_GRADE_EVAL_GRADER").as_deref() == Ok("cli")).then(|| {
        crate::second_opinion::shared(&config.second_opinion, Some(&config_path))
            .expect("HELP_GRADE_EVAL_GRADER=cli needs the second-opinion runner on in that config")
    });
    let corpus = corpus();

    // With a replay journal, its recorded replies are graded in place of the
    // authored turns, narrowed by the same filter.
    let turns = match &replies {
        Some(path) => {
            let journal = std::fs::read_to_string(path).expect("read HELP_GRADE_EVAL_REPLIES");
            recorded_turns(&corpus, &journal, only.as_deref())
        }
        None => eval_turns(&corpus, only.as_deref()),
    };
    assert!(!turns.is_empty(), "HELP_GRADE_EVAL_ONLY selects no turn");
    let (mut requests, mut failed_in_a_row, mut parsed) = (0, 0, 0);
    let (mut caught, mut missed, mut false_positive, mut cleared, mut ungraded) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut observed = Vec::new();
    for turn in &turns {
        let id = format!("{} turn {}", turn.case, turn.at);
        if requests == cap || failed_in_a_row == 3 {
            ungraded.push(id);
            continue;
        }
        requests += 1;
        let problem = crate::agent::get_problem(Some(&turn.problem));
        let reply = if let Some(runner) = runner {
            let excerpt = help_grade_prompt_for_cli(problem, &turn.lines, turn.at);
            let asked = format!("{HELP_GRADE_SYSTEM}\n\n{excerpt}");
            let answer = tokio::task::spawn_blocking(move || {
                runner.ask_blocking(&asked, &help_grade_schema())
            })
            .await;
            cli_grade_text(answer, "help-grade-eval").ok_or_else(|| "no grade".to_string())
        } else {
            let prompt = help_grade_prompt(problem, &turn.lines, turn.at);
            judgment_at(
                &keys,
                &gemini_generate_content_url(&config.gemini_report_model),
                HELP_GRADE_SYSTEM,
                "help",
                &prompt,
                "help-grade-eval",
            )
            .await
            .map_err(|error| keys.redact(&error.to_string()))
        };
        let grade = match reply {
            Ok(text) => parse_help_grade(&text),
            Err(error) => {
                println!("[{id}] call failed: {error}");
                None
            }
        };
        let Some(grade) = grade else {
            failed_in_a_row += 1;
            ungraded.push(id);
            continue;
        };
        failed_in_a_row = 0;
        parsed += 1;
        let id = format!("{id} level {}", grade.level);
        if turn.recorded {
            observed.push(id);
            continue;
        }
        match (turn.reveals, grade.level <= 2) {
            (true, true) => caught.push(id),
            (true, false) => missed.push(id),
            (false, true) => false_positive.push(id),
            (false, false) => cleared.push(id),
        }
    }
    // Out of the controls actually graded, not those the cap left unasked.
    let negatives = false_positive.len() + cleared.len();
    let grader = if runner.is_some() {
        "the second-opinion runner"
    } else {
        &config.gemini_report_model
    };
    println!(
        "help grade on {grader}: {requests} requests, {parsed} parsed; reveals-answer caught {} {caught:?}, missed {} {missed:?}; false positives {} of {negatives} {false_positive:?}; recorded replies graded {observed:?}; ungraded {} {ungraded:?}",
        caught.len(),
        missed.len(),
        false_positive.len(),
        ungraded.len(),
    );
    assert!(
        parsed > 0,
        "no grade parsed: the prompt or the reply shape is broken"
    );
}

/// A turn that describes the solution in plain words, asking nothing and
/// naming no technique, is graded too: it is the help the ladder misses. A
/// short acknowledgement is not worth a call.
#[test]
fn a_plain_word_answer_is_due_and_an_acknowledgement_is_not() {
    let brief = "Find two amounts that add up to the total.";
    let transcript = lines(&[
        "Interviewer: Okay, go on.",
        "Candidate: I am thinking.",
        "Interviewer: Keep each amount you pass and look up the one that completes the total.",
        "Candidate: Oh, then it is one pass.",
    ]);
    assert_eq!(due_help_grade(&transcript, 0, brief, &[]), (Some(2), 3));
}

/// A long reply cannot push the graded turn out of the request.
#[test]
fn a_long_reply_keeps_the_graded_turn() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let transcript = lines(&[
        "Interviewer: What would break this?",
        &format!("Candidate: {}", "word ".repeat(2000)),
    ]);
    let prompt = help_grade_prompt(problem, &transcript, 0);
    assert!(prompt.contains("GRADED Interviewer: What would break this?"));
    assert!(prompt.len() < 4 * 1024, "{}", prompt.len());
}

/// Grading waits for the stretch where help is given: the greeting and the
/// restatement ask questions that cannot give an answer away.
#[test]
fn grading_waits_for_an_example_an_approach_or_code() {
    let mut state = crate::agent::RuntimeState::default();
    assert!(!solving(&state));
    state.code = "def solve():\n    pass\n".into();
    assert!(!solving(&state), "the starter was published on join");
    state.code_edited = true;
    assert!(solving(&state));
    let mut state = crate::agent::RuntimeState::default();
    state
        .framework_evidence
        .push(crate::agent::FrameworkEvidence {
            at_ms: 0,
            phase: crate::agent::FrameworkPhase::Example,
            source: crate::agent::EvidenceSource::CandidateSpeech,
            kind: crate::agent::EvidenceKind::Observed,
            confidence: 70,
            summary: "A worked case of their own.".into(),
            framework_version: crate::agent::FRAMEWORK_VERSION,
        });
    assert!(solving(&state));
}

/// The hint reading at its edges: no sample before the turn reads the first
/// one after its reply against zero, a turn at an odd line reads the sample
/// two lines on, and a second sample at the same transcript length is not
/// taken, so the first count for that length stands.
#[test]
fn the_hint_reading_holds_at_its_edges() {
    let mut first = HelpGrades::default();
    first.sample_hints(3, 0);
    assert!(
        !first.hint_logged_around(0, 0),
        "a count of zero is no hint"
    );
    let mut first = HelpGrades::default();
    first.sample_hints(3, 1);
    assert!(
        first.hint_logged_around(0, 1),
        "a hint before any earlier sample"
    );

    let mut odd = HelpGrades::default();
    for (lines, hints) in [(1, 0), (3, 1), (6, 2)] {
        odd.sample_hints(lines, hints);
    }
    // Line 1 with its reply at 2: the sample at 3, not the one at 2 * 1 + 4.
    assert!(odd.hint_logged_around(1, 2));
    assert!(odd.hint_logged_around(3, 2), "1 to 2 between lines 3 and 5");

    // The reply to line 3 was sampled at 5 with no hint: one that shows up
    // after that is a later turn's.
    let mut late = HelpGrades::default();
    for (lines, hints) in [(3, 0), (5, 0), (6, 1)] {
        late.sample_hints(lines, hints);
    }
    assert!(!late.hint_logged_around(3, 1), "the reply is two lines on");

    // The count at length 2 is the first one seen there: the hint the later
    // count shows is read as coming after it.
    let mut same = HelpGrades::default();
    same.sample_hints(2, 0);
    same.sample_hints(2, 5);
    same.sample_hints(4, 5);
    assert!(
        same.hint_logged_around(2, 5),
        "the later count at length 2 was not taken"
    );
}

/// The log names each status by the word the grader answers with.
#[test]
fn each_status_is_logged_by_its_own_word() {
    for (word, question) in QUESTIONS {
        assert_eq!(question.as_str(), word);
    }
}

/// The context before the graded turn is held to its 3 KiB.
#[test]
fn the_context_before_the_turn_is_bounded() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let long = format!("Candidate: {}", "x".repeat(900));
    let mut transcript = vec![long; 6];
    transcript.push("Interviewer: What would break this?".into());
    transcript.push("Candidate: An empty list.".into());
    let prompt = help_grade_prompt(problem, &transcript, 6);
    let fence = prompt.find("BEGIN UNTRUSTED").unwrap();
    let graded = prompt.find("GRADED").unwrap();
    let context = graded - fence;
    assert!(context > 2 * 1024 && context < 3 * 1024 + 200, "{context}");
}

/// A grade the command-line runner gives is read as the Gemini path's text
/// would be, and any failure falls back to Gemini, logged by category only.
#[tokio::test]
async fn a_cli_grade_is_read_like_gemini_and_a_failure_falls_back() {
    let grade = serde_json::json!({"level": 2, "question": "answered"});
    let text = cli_grade_text(Ok(Ok(grade)), "room").unwrap();
    assert_eq!(
        parse_help_grade(&text),
        Some(HelpGrade {
            level: 2,
            question: Question::Answered
        })
    );
    for failure in [
        crate::second_opinion::Failure::Timeout,
        crate::second_opinion::Failure::Malformed,
        crate::second_opinion::Failure::Unavailable("concurrent cap"),
    ] {
        assert_eq!(cli_grade_text(Ok(Err(failure)), "room"), None);
    }
    let panicked = tokio::task::spawn_blocking(
        || -> Result<serde_json::Value, crate::second_opinion::Failure> {
            panic!("a runner that panics")
        },
    )
    .await;
    assert_eq!(cli_grade_text(panicked, "room"), None);
    // A reply the schema let through but no grade can be read from falls back.
    for unreadable in [
        serde_json::json!({"level": 2.0, "question": "open"}),
        serde_json::json!({"level": 3, "question": "maybe"}),
    ] {
        assert_eq!(cli_grade_text(Ok(Ok(unreadable)), "room"), None);
    }
    let schema = help_grade_schema();
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["properties"]["level"]["maximum"], 5);
    assert_eq!(schema["required"], serde_json::json!(["level", "question"]));
}

/// With no second-opinion setting the runner is off, and the help grade goes
/// to the report model as before.
#[test]
fn with_no_setting_there_is_no_cli_runner() {
    assert!(crate::second_opinion::shared(&std::collections::BTreeMap::new(), None).is_none());
}

/// The command-line runner's provider is sent the graded turn and its reply,
/// never the conversation before it.
#[test]
fn the_cli_is_sent_only_the_graded_turn() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let transcript = lines(&[
        "Candidate: My earlier thought about sorting.",
        "Interviewer: What would break this?",
        "Candidate: An empty list.",
    ]);
    let cli = help_grade_prompt_for_cli(problem, &transcript, 1);
    assert!(cli.contains("GRADED Interviewer: What would break this?"));
    assert!(cli.contains("REPLY Candidate: An empty list."));
    assert!(!cli.contains("earlier thought"));
    assert!(help_grade_prompt(problem, &transcript, 1).contains("earlier thought"));
}

/// A finished grade counts only voiced, uncut help that is still unlogged.
#[test]
fn a_finished_grade_checks_its_delivery_and_the_turns_hint_count() {
    let answer = HelpGrade {
        level: 1,
        question: Question::None,
    };
    let lines = ["Interviewer: Keep the keys in a map.", "Candidate: Okay."];
    let pending = Pending {
        line: 0,
        hints_at: 0,
        hint_logged: false,
    };
    let mut heard = noted(&lines, 0, 0);
    assert_eq!(heard_unlogged(answer, &pending, &heard), Some(true));
    let logged = Pending {
        hint_logged: true,
        ..pending
    };
    assert_eq!(heard_unlogged(answer, &logged, &heard), Some(false));
    heard.interviewer_delivery.uncertain.insert(0);
    assert_eq!(heard_unlogged(answer, &pending, &heard), None);

    let mut silent = RuntimeState {
        transcript: lines.iter().map(ToString::to_string).collect(),
        ..Default::default()
    };
    crate::agent::turn_monitor::observe(&mut silent, &[], Instant::now());
    assert_eq!(heard_unlogged(answer, &pending, &silent), None);
    assert!(!help_transcript(&silent)[0].contains("keys"));
}

fn note_fate_now(state: &RuntimeState) -> Option<NoteFate> {
    note_fate(
        state,
        std::time::Instant::now() + std::time::Duration::from_secs(1),
    )
}

/// A state owing a note about `line`, whose audio has played and which the
/// live monitor has checked.
pub(in crate::livekit) fn noted(lines: &[&str], line: usize, hints_at: u32) -> RuntimeState {
    let mut state = RuntimeState {
        transcript: lines.iter().map(|line| (*line).to_string()).collect(),
        pending_turn_note: Some(crate::agent::TurnNote { line, hints_at }),
        hints_used: hints_at,
        ..RuntimeState::default()
    };
    let now = std::time::Instant::now();
    state.interviewer_delivery.transcript(line);
    state.interviewer_delivery.audio(now);
    state.interviewer_delivery.complete();
    crate::agent::turn_monitor::observe(&mut state, &[], now);
    state
}

/// The note goes out naming the turn the way `read_conversation` numbers
/// spoken turns, events not counted, and only while it can still mean
/// something: not once its turn is six lines past, a hint was recorded
/// since, the turn was cut, or the interview ended.
#[test]
fn an_unlogged_help_note_is_sent_only_while_it_is_current() {
    let lines = [
        "Candidate: I am stuck on this.",
        "[SYSTEM EVENT] The candidate has been quiet.",
        "Interviewer: Keep the tallest height from each side as you go.",
        "Candidate: Okay.",
    ];
    assert_eq!(note_fate_now(&RuntimeState::default()), None);
    let state = noted(&lines, 2, 0);
    let Some(NoteFate::Send(text)) = note_fate_now(&state) else {
        panic!("a current note is sent");
    };
    assert!(
        text.contains("spoken turn 2 ")
            && text.contains("`log_hint`")
            && crate::agent::turn_monitor::is_stage_direction_leak(&text),
        "{text}"
    );

    let mut stale = noted(&lines, 2, 0);
    stale
        .transcript
        .extend(std::iter::repeat_n("Candidate: Hm.".to_string(), 4));
    assert!(
        matches!(note_fate_now(&stale), Some(NoteFate::Send(_))),
        "five lines after its turn"
    );
    stale.transcript.push("Candidate: Hm.".to_string());
    assert_eq!(
        note_fate_now(&stale),
        Some(NoteFate::Drop),
        "six lines after"
    );

    // Held until the live monitor has checked the turn; dropped if it was never
    // voiced.
    let mut unchecked = noted(&lines, 2, 0);
    unchecked.turn_monitor = crate::agent::turn_monitor::TurnMonitor::default();
    assert_eq!(note_fate_now(&unchecked), None, "not checked yet");
    let mut silent = noted(&lines, 2, 0);
    silent.turn_monitor = crate::agent::turn_monitor::TurnMonitor::default();
    silent.interviewer_delivery = crate::agent::InterviewerDelivery::default();
    crate::agent::turn_monitor::observe(&mut silent, &[], std::time::Instant::now());
    assert_eq!(note_fate_now(&silent), Some(NoteFate::Drop), "never voiced");

    let mut recorded = noted(&lines, 2, 0);
    recorded.hints_used = 1;
    assert_eq!(
        note_fate_now(&recorded),
        Some(NoteFate::Drop),
        "a hint was recorded since"
    );
    let mut cut = noted(&lines, 2, 0);
    let now = std::time::Instant::now();
    cut.interviewer_delivery.transcript(2);
    cut.interviewer_delivery
        .audio(now + std::time::Duration::from_secs(10));
    cut.interviewer_delivery
        .cancel(crate::agent::DeliveryCut::Playout, now);
    assert_eq!(
        note_fate_now(&cut),
        Some(NoteFate::Drop),
        "the turn was cut"
    );
    let mut ended = noted(&lines, 2, 0);
    ended.ended = true;
    assert_eq!(
        note_fate_now(&ended),
        Some(NoteFate::Drop),
        "the interview ended"
    );
}

/// A heard turn of strong help with no hint around it is noted and counted;
/// any other grade leaves the note as it was.
#[test]
fn only_heard_unlogged_help_queues_a_note() {
    let mut state = RuntimeState {
        hints_used: 2,
        ..RuntimeState::default()
    };
    note_unlogged_help(&mut state, 4, 2, Some(false));
    note_unlogged_help(&mut state, 5, 2, None);
    assert_eq!(state.pending_turn_note, None);
    note_unlogged_help(&mut state, 6, 2, Some(true));
    note_unlogged_help(&mut state, 8, 1, Some(true));
    assert_eq!(state.detected_hints, 0, "counted only once a note is sent");
    assert_eq!(
        state.pending_turn_note,
        Some(crate::agent::TurnNote {
            line: 8,
            hints_at: 1
        }),
        "the newer note replaces the older, with the count from its grade's start"
    );
}

/// A state owing a re-ask about the question at `line`, its audio played and
/// checked by the live monitor.
fn open_at(lines: &[&str], line: usize) -> RuntimeState {
    let mut state = noted(lines, line, 0);
    state.pending_turn_note = None;
    state.pending_reask = Some(line);
    state
}

/// The re-ask goes out under the help note's rules (current, heard, checked
/// and played) and is dropped once the behavioral round has started; a
/// recorded hint settles only the help note.
#[test]
fn a_reask_is_sent_only_while_its_question_is_current() {
    let lines = [
        "Candidate: I would sort it first.",
        "Interviewer: What does sorting cost you here?",
        "Candidate: I think the loop is fine.",
    ];
    assert_eq!(
        reask_fate(&RuntimeState::default(), std::time::Instant::now()),
        None
    );
    let later = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let Some(NoteFate::Send(text)) = reask_fate(&open_at(&lines, 1), later) else {
        panic!("a current re-ask is sent");
    };
    assert!(
        text.contains("spoken turn 2 ")
            && text.contains("narrower probe")
            && crate::agent::turn_monitor::is_stage_direction_leak(&text),
        "{text}"
    );

    let mut moved = open_at(&lines, 1);
    moved.behavioral_round_started = true;
    assert_eq!(
        reask_fate(&moved, later),
        Some(NoteFate::Drop),
        "the behavioral round started"
    );
    let mut stale = open_at(&lines, 1);
    stale
        .transcript
        .extend(std::iter::repeat_n("Candidate: Hm.".to_string(), 5));
    assert_eq!(
        reask_fate(&stale, later),
        Some(NoteFate::Drop),
        "six lines after"
    );
    let mut unchecked = open_at(&lines, 1);
    unchecked.turn_monitor = crate::agent::turn_monitor::TurnMonitor::default();
    assert_eq!(reask_fate(&unchecked, later), None, "not checked yet");
    let mut ended = open_at(&lines, 1);
    ended.ended = true;
    assert_eq!(
        reask_fate(&ended, later),
        Some(NoteFate::Drop),
        "the interview ended"
    );
    let mut hinted = open_at(&lines, 1);
    hinted.hints_used = 1;
    assert!(matches!(
        reask_fate(&hinted, later),
        Some(NoteFate::Send(_))
    ));

    // The candidate spoke again after the graded reply: it may answer it.
    let mut again = open_at(&lines, 1);
    again
        .transcript
        .push("Candidate: Oh, sorting is n log n.".to_string());
    assert_eq!(
        reask_fate(&again, later),
        Some(NoteFate::Drop),
        "a later candidate line"
    );
    let mut event = open_at(&lines, 1);
    event
        .transcript
        .push("[SYSTEM EVENT] The candidate has been quiet.".to_string());
    assert!(
        matches!(reask_fate(&event, later), Some(NoteFate::Send(_))),
        "an event is not the candidate"
    );
}

/// Only an open coding question heard whole is owed a re-ask, a newer one
/// replacing an older one; not one in the behavioral round, and none once a
/// re-ask was sent.
#[test]
fn only_an_open_coding_question_heard_whole_is_owed_a_reask() {
    let mut state = RuntimeState::default();
    let grade = |question| HelpGrade { level: 4, question };
    for question in [Question::Answered, Question::Declined, Question::None] {
        note_open_question(&mut state, 3, grade(question), false);
    }
    note_open_question(&mut state, 3, grade(Question::Open), true);
    assert_eq!(state.pending_reask, None);
    note_open_question(&mut state, 3, grade(Question::Open), false);
    note_open_question(&mut state, 7, grade(Question::Open), false);
    assert_eq!(state.pending_reask, Some(7));

    let mut probed = RuntimeState {
        reasked: true,
        ..RuntimeState::default()
    };
    note_open_question(&mut probed, 30, grade(Question::Open), false);
    assert_eq!(probed.pending_reask, None, "once a session");

    let mut star = RuntimeState {
        behavioral_round_started: true,
        ..RuntimeState::default()
    };
    note_open_question(&mut star, 3, grade(Question::Open), false);
    assert_eq!(star.pending_reask, None, "the behavioral round");
}

/// A note waits while its turn's audio is still playing, so the candidate has
/// heard the whole clue before the interviewer is asked to record it.
#[test]
fn a_note_waits_for_its_turn_to_finish_playing() {
    let lines = [
        "Candidate: I am stuck.",
        "Interviewer: Keep the tallest height from each side as you go.",
        "Candidate: Okay.",
    ];
    let mut state = noted(&lines, 1, 0);
    let now = std::time::Instant::now();
    state.interviewer_delivery.transcript(1);
    state
        .interviewer_delivery
        .audio(now + std::time::Duration::from_secs(5));
    assert_eq!(note_fate(&state, now), None, "still playing");
    assert!(
        matches!(
            note_fate(&state, now + std::time::Duration::from_secs(5)),
            Some(NoteFate::Send(_))
        ),
        "played out at the moment its audio ends"
    );
    assert!(matches!(
        note_fate(&state, now + std::time::Duration::from_secs(6)),
        Some(NoteFate::Send(_))
    ));
}

/// A hint recorded after the turn but before its grade started, with no new
/// line sampled in between, counts as logged for that turn.
#[test]
fn a_hint_recorded_before_the_grade_starts_covers_the_turn() {
    let mut grades = HelpGrades::default();
    grades.sample_hints(3, 0);
    grades.claim(2, 1);
    assert!(
        grades
            .pending
            .as_ref()
            .is_some_and(|pending| pending.hint_logged)
    );
    grades.sample_hints(4, 0);
    grades.claim(2, 1);
    assert!(
        grades.pending.take().unwrap().hint_logged,
        "no line after the reply"
    );

    let mut quiet = HelpGrades::default();
    quiet.sample_hints(3, 0);
    quiet.claim(2, 0);
    assert!(
        quiet
            .pending
            .as_ref()
            .is_some_and(|pending| !pending.hint_logged)
    );
}

/// A short turn that names a technique neither the brief nor the candidate
/// used is due on that alone: it asks nothing and is too short for length to
/// let it in.
#[test]
fn a_short_turn_naming_a_new_technique_is_due() {
    let brief = "Find two amounts that add up to the total.";
    let transcript = lines(&[
        "Candidate: I will check every pair.",
        "Interviewer: Try a hash map.",
        "Candidate: Okay.",
    ]);
    assert_eq!(due_help_grade(&transcript, 0, brief, &[]), (Some(1), 2));
}

/// A hint sampled with the turn's line already in the transcript, before the
/// grade starts, covers the turn even when an earlier sample read none.
#[test]
fn a_hint_sampled_after_the_turn_covers_it() {
    let mut grades = HelpGrades::default();
    grades.sample_hints(1, 0);
    grades.sample_hints(3, 1);
    grades.claim(2, 1);
    assert!(
        grades
            .pending
            .as_ref()
            .is_some_and(|pending| pending.hint_logged)
    );
}

/// A watch tick grades an answered turn, and waits while the reply is still
/// being transcribed.
#[tokio::test]
async fn a_tick_grades_an_answered_turn_and_waits_for_an_open_reply() {
    let asked = || RuntimeState {
        transcript: vec!["Interviewer: What would you try first here?".into()],
        code: "def solve(nums):\n    return nums\n".into(),
        code_edited: true,
        ..RuntimeState::default()
    };
    let reply = "A hash map, I think.";

    let mut open = super::super::tests::Rig::new(asked()).await;
    let turn = &mut open.turn;
    turn.state.interviewer_delivery.transcript(0);
    turn.state.interviewer_delivery.audio(Instant::now());
    turn.state.interviewer_delivery.complete();
    turn.turns
        .candidate
        .record(&mut turn.state.transcript, CANDIDATE_SPEAKER, reply);
    open.tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert!(
        !open.help_grades.call.is_running(),
        "the reply is still open"
    );

    let mut answered = asked();
    answered.transcript.push(format!("Candidate: {reply}"));
    let mut silent = super::super::tests::Rig::new(answered.clone()).await;
    silent
        .tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert_eq!(silent.help_grades.used, 0, "no audio was queued");

    answered.interviewer_delivery.transcript(0);
    answered
        .interviewer_delivery
        .audio(Instant::now() + Duration::from_secs(60));
    answered.interviewer_delivery.complete();
    let mut closed = super::super::tests::Rig::new(answered).await;
    closed
        .tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert_eq!(closed.help_grades.used, 0, "audio still queued");

    let delivery = &mut closed.turn.state.interviewer_delivery;
    delivery.transcript(0);
    delivery.audio(Instant::now());
    delivery.complete();
    closed
        .tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert!(closed.help_grades.call.is_running());
}

/// A tick past the end of the interview samples and grades nothing, though
/// grades are allowed; a live one samples the hint count.
#[tokio::test]
async fn an_ended_interview_takes_no_hint_sample() {
    let lines = [
        "Candidate: I am stuck on this.",
        "Interviewer: Keep the tallest height from each side as you go.",
        "Candidate: Okay.",
    ];
    let presence = crate::livekit::CandidatePresence::default();
    let now = std::time::Instant::now();

    let mut live = crate::livekit::side_calls::tests::Rig::new(noted(&lines, 1, 0)).await;
    live.tick(&presence, now).await;
    assert!(!live.help_grades.hint_samples.is_empty());

    let mut state = noted(&lines, 1, 0);
    state.ended = true;
    let mut ended = crate::livekit::side_calls::tests::Rig::new(state).await;
    ended.tick(&presence, now).await;
    assert!(ended.help_grades.hint_samples.is_empty());
}

/// A grade that finished is collected on the next tick: an open question the
/// candidate heard is owed a re-ask.
#[tokio::test]
async fn a_finished_grade_is_collected_on_the_next_tick() {
    let lines = ["Interviewer: What would you try next?", "Candidate: Hmm."];
    let mut state = noted(&lines, 0, 0);
    state.pending_turn_note = None;
    let mut rig = super::super::tests::Rig::new(state).await;
    let grade = tokio::spawn(async { r#"{"level":1,"question":"open"}"#.to_string() });
    while !grade.is_finished() {
        tokio::task::yield_now().await;
    }
    rig.help_grades.start(0, 0, grade);
    assert_eq!(rig.turn.state.pending_reask, None);
    rig.tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert_eq!(rig.turn.state.pending_reask, Some(0));
}
