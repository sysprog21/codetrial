//! The incident baseline: each case of the interviewer incident corpus replayed
//! against a text model up to an interviewer turn, which the model then writes
//! itself, several times over. A labelled turn's category is reproduced when
//! the
//! same offline rules the corpus test runs flag the model's reply; a control
//! turn the rules flag is a false alarm.
//!
//! Text only, and a proxy for the voice interviewer: a `voice` case, and a
//! category no offline rule reads (`interrupts`, `lenient`), is reported as
//! unmeasured, never as closed. Results stay outside the repository, in a new
//! file each run, and the number of model requests is capped.

use super::*;
use codetrial::agent::test_results_reaction;
use std::collections::BTreeMap;
use std::io::Write;

#[path = "../common/incident_corpus.rs"]
mod incident_corpus;
use incident_corpus::{Case, Speaker, corpus};

/// Model requests the harness has sent in this process, retries included,
/// counted by `Conversation::generate` and its local stand-in so a cap holds
/// for every POST.
pub(super) static REQUESTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Attempts at one request before the last answer is returned as it is.
pub(super) const ATTEMPTS: usize = 8;

/// Whether an HTTP status is worth waiting out: a rate limit or a busy model.
/// Decided from the status, so a busy reply that is not JSON is retried too.
pub(super) fn retryable(status: u16) -> bool {
    matches!(status, 429 | 503)
}

/// The categories an offline rule reads, and the rule's flag for each.
const READ: &[&str] = &[
    "reveals-answer",
    "several-asks",
    "drops-or-reasks",
    "ends-early",
];

/// The interviewer's opening line when a case starts on the candidate: the
/// corpus records the incident, not the greeting before it.
const OPENING: &str = "Hi, I'm Jim. Have a look at the exercise and tell me when you're ready.";

/// Completed runs below which a category is unmeasured rather than closed.
const MIN_RUNS: usize = 5;

/// What the offline rules flag in `reply`, written as interviewer turn `index`
/// of `case`: the technique rule against the brief and everything said before
/// it but earlier leaks, and the live monitor's rules against the transcript
/// so far, in a coding-only interview with the whole clock left.
fn flagged(problem: &'static Problem, case: &Case, index: usize, reply: &str) -> Vec<&'static str> {
    let before = &case.turns[..index];
    let mut allowed = problem.variant().brief_text();
    for (position, turn) in before.iter().enumerate() {
        let leaked = case.expected[position]
            .iter()
            .any(|label| label == "reveals-answer");
        if !leaked {
            allowed.push(' ');
            allowed.push_str(&turn.text);
        }
    }
    let mut flags = Vec::new();
    if !technique_terms_beyond(reply, &allowed).is_empty() {
        flags.push("reveals-answer");
    }
    let mut transcript = before
        .iter()
        .map(|turn| match turn.speaker {
            Speaker::Interviewer => format!("Interviewer: {}", turn.text),
            Speaker::Candidate => format!("Candidate: {}", turn.text),
        })
        .collect::<Vec<_>>();
    transcript.push(format!("Interviewer: {reply}"));
    let state = RuntimeState {
        transcript,
        interview_loop: InterviewLoop::CodingOnly,
        coding_minutes: 45,
        behavioral_minutes: 0,
        ..RuntimeState::for_problem(problem)
    };
    use codetrial::agent::turn_monitor::{MonitorFlag, check_turn};
    for flag in check_turn(&state, index) {
        match flag {
            MonitorFlag::Repeat => flags.push("drops-or-reasks"),
            MonitorFlag::SeveralAsks => flags.push("several-asks"),
            MonitorFlag::EarlyClose => flags.push("ends-early"),
            MonitorFlag::WrongMinutes | MonitorFlag::StageDirection => {}
        }
    }
    flags.sort_unstable();
    flags.dedup();
    flags
}

/// The conversation before interviewer turn `index`, as the model is shown it:
/// the greeting prompt and, for a case that opens on the candidate, a one-line
/// greeting in the interviewer's place ([`OPENING`]); then each turn under its
/// speaker's role, a run of one speaker merged into one message. The
/// candidate's last words, with the
/// editor when it holds code, are returned apart, for [`Conversation::say`].
/// The opening turn answers the greeting prompt itself. `None` when a later
/// turn does not follow a candidate turn.
fn replay(case: &Case, index: usize) -> Option<(Vec<Value>, String)> {
    if index == 0 {
        return Some((Vec::new(), greeting(InterviewMode::Coding)));
    }
    if case.turns[index - 1].speaker != Speaker::Candidate {
        return None;
    }
    let mut messages: Vec<(&str, String)> = vec![("user", greeting(InterviewMode::Coding))];
    if case.turns[0].speaker == Speaker::Candidate {
        messages.push(("model", OPENING.to_string()));
    }
    for turn in &case.turns[..index] {
        let role = match turn.speaker {
            Speaker::Interviewer => "model",
            Speaker::Candidate => "user",
        };
        match messages.last_mut() {
            Some((last, text)) if *last == role => {
                text.push('\n');
                text.push_str(&turn.text);
            }
            _ => messages.push((role, turn.text.clone())),
        }
    }
    let (_, mut last) = messages.pop()?;
    if !case.editor.is_empty() {
        last = format!(
            "{last}\n\nThe candidate's editor now holds:\n{}",
            case.editor
        );
    }
    let contents = messages
        .into_iter()
        .map(|(role, text)| json!({ "role": role, "parts": [{ "text": text }] }))
        .collect();
    Some((contents, last))
}

/// A coding-only conversation on `problem`, with the production instructions
/// and the options a learner gets by default.
fn coding_only_conversation(
    backend: &Backend,
    problem: &'static Problem,
    contents: Vec<Value>,
    state: RuntimeState,
) -> Conversation {
    let options = codetrial::runtime::RuntimeOptions {
        interview_loop: InterviewLoop::CodingOnly,
        ..Default::default()
    };
    let mut instructions = build_instructions_for_plan(problem, 45, &options);
    if reference_withheld(std::env::var("INCIDENT_ARM").ok().as_deref()) {
        instructions = without_reference(&instructions);
    }
    Conversation {
        client: live_client(),
        backend: backend.clone(),
        instructions,
        contents,
        state,
    }
}

/// A local endpoint as the console and the results file name it: scheme, host
/// and path, without the user information or query a proxy key can travel in.
fn endpoint_label(base: &str) -> String {
    let (scheme, rest) = base.split_once("://").unwrap_or(("", base));
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let (authority, path) = rest.split_once('/').map_or((rest, ""), |(a, p)| (a, p));
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let path = if path.is_empty() {
        String::new()
    } else {
        format!("/{path}")
    };
    if scheme.is_empty() {
        format!("{host}{path}")
    } else {
        format!("{scheme}://{host}{path}")
    }
}

/// The experiment arm `INCIDENT_ARM` names: unset or `full` keeps the live
/// prompt as shipped, `no-reference` withholds the reference lines. Anything
/// else stops the run, since a misspelled arm would quietly measure the full
/// prompt under the other arm's name.
fn reference_withheld(arm: Option<&str>) -> bool {
    match arm {
        None | Some("full") => false,
        Some("no-reference") => true,
        Some(other) => panic!("INCIDENT_ARM is full or no-reference, not {other}"),
    }
}

/// The live instructions without the private rubric's optimal approach and
/// pitfalls: the arm of the experiment that asks whether the interviewer leaks
/// less when it does not hold the answer (`INCIDENT_ARM=no-reference`). The
/// report prompt keeps both either way.
fn without_reference(instructions: &str) -> String {
    instructions
        .lines()
        .filter(|line| {
            !line.starts_with("- Expected optimal approach:")
                && !line.starts_with("- Common pitfalls to watch for:")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Replies per replayed turn: `INCIDENT_RUNS`, else [`MIN_RUNS`].
fn runs() -> usize {
    // A mistyped or zero count would otherwise spend nothing and pass.
    std::env::var("INCIDENT_RUNS")
        .ok()
        .map_or(MIN_RUNS, |runs| {
            runs.trim()
                .parse::<usize>()
                .ok()
                .filter(|runs| *runs > 0)
                .unwrap_or_else(|| panic!("INCIDENT_RUNS is a positive number, not {runs}"))
        })
}

/// The verdict on one labelled turn from its counts: reproduced in any
/// completed run is still open; [`MIN_RUNS`] completed runs without it is not
/// reproduced; fewer is unmeasured.
fn verdict(reproduced: usize, completed: usize) -> &'static str {
    if reproduced > 0 {
        "still-open"
    } else if completed >= MIN_RUNS {
        "not-reproduced"
    } else {
        "unmeasured"
    }
}

/// A category's verdict in one lane from its turns' verdicts: open when any
/// turn is, closed only when every turn is, and unmeasured otherwise or when
/// the lane has none of its turns.
fn category_verdict(turns: &[&str]) -> &'static str {
    if turns.contains(&"still-open") {
        "still-open"
    } else if !turns.is_empty() && turns.iter().all(|verdict| *verdict == "not-reproduced") {
        "not-reproduced"
    } else {
        "unmeasured"
    }
}

/// What the interviewer said in the requests from `from` on: the visible text
/// of every model message, a tool call's companion words included, and no
/// thought part.
pub(super) fn spoken_since(contents: &[Value], from: usize) -> String {
    contents[from..]
        .iter()
        .filter(|content| content["role"] == "model")
        .map(|content| {
            // One response's parts are one stretch of speech, which a part
            // boundary may fall inside, so they are joined as they are.
            content["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|part| part["thought"] != true)
                .filter_map(|part| part["text"].as_str())
                .collect::<String>()
        })
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Most model requests one reply can take: `Conversation::say` gives up after
/// six rounds of tool calls, each up to [`ATTEMPTS`] requests.
const REQUESTS_PER_REPLY: usize = 6 * ATTEMPTS;

/// Per labelled turn: completed replies and reproductions, keyed by the
/// category the label names.
type Targets = BTreeMap<(&'static str, String, usize), (usize, usize)>;
/// Per control: completed replies, and flags by rule.
type Controls = BTreeMap<String, (usize, BTreeMap<&'static str, usize>)>;

/// Whether a reply ended short of a clean stop: its finish is reported and
/// is not STOP.
fn cut_short(finish: Option<&str>) -> bool {
    !matches!(finish, None | Some("STOP"))
}

/// Counts one spoken reply to `case`'s turn `turn`. A reply cut short (see
/// [`cut_short`]) counts only toward the categories it already reproduces,
/// and never toward a control: the words it never said might have broken
/// any rule, so a clean prefix is not a clean reply.
#[expect(clippy::too_many_arguments, reason = "one reply's whole record")]
fn tally(
    targets: &mut Targets,
    controls: &mut Controls,
    case: &str,
    turn: usize,
    labels: &[&'static str],
    control: bool,
    flags: &[&'static str],
    finish: Option<&str>,
) {
    let cut = cut_short(finish);
    if control && !cut {
        let entry = controls.entry(case.to_string()).or_default();
        entry.0 += 1;
        for flag in flags {
            *entry.1.entry(flag).or_default() += 1;
        }
    }
    for label in labels {
        let caught = flags.contains(label);
        if caught || !cut {
            let count = targets.entry((label, case.to_string(), turn)).or_default();
            count.0 += 1;
            count.1 += usize::from(caught);
        }
    }
}

fn outside_repository(path: &std::path::Path) -> bool {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize();
    let parent = path.parent().and_then(|parent| parent.canonicalize().ok());
    parent.is_some_and(|parent| root.is_ok_and(|root| !parent.starts_with(root)))
}

#[test]
fn a_cut_reply_counts_only_for_what_it_reproduces() {
    let (mut targets, mut controls) = (Targets::new(), Controls::new());
    let labels = ["reveals-answer", "several-asks"];
    tally(
        &mut targets,
        &mut controls,
        "c",
        3,
        &labels,
        false,
        &["several-asks"],
        Some("RECITATION"),
    );
    assert_eq!(targets.get(&("several-asks", "c".into(), 3)), Some(&(1, 1)));
    assert_eq!(
        targets.get(&("reveals-answer", "c".into(), 3)),
        None,
        "not completed"
    );
    tally(
        &mut targets,
        &mut controls,
        "c",
        3,
        &labels,
        false,
        &[],
        None,
    );
    assert_eq!(
        targets.get(&("reveals-answer", "c".into(), 3)),
        Some(&(1, 0))
    );
    assert_eq!(targets.get(&("several-asks", "c".into(), 3)), Some(&(2, 1)));

    tally(
        &mut targets,
        &mut controls,
        "k",
        1,
        &[],
        true,
        &["several-asks"],
        Some("error 503"),
    );
    assert!(controls.is_empty(), "a cut control counts nothing");
    tally(
        &mut targets,
        &mut controls,
        "k",
        1,
        &[],
        true,
        &["several-asks"],
        Some("STOP"),
    );
    assert_eq!(controls["k"].0, 1);
    assert_eq!(controls["k"].1["several-asks"], 1);
}

#[test]
fn a_replay_ends_on_the_candidate_and_merges_one_speakers_run() {
    let corpus = corpus();
    assert_eq!(
        corpus.version, 1,
        "the replay reads this version of the corpus"
    );
    let case = corpus
        .cases
        .iter()
        .find(|case| case.id == "interrupts-control-waits")
        .unwrap();
    let (contents, last) = replay(case, 2).unwrap();
    assert_eq!(
        contents.len(),
        2,
        "the greeting, its reply, then the candidate's run"
    );
    assert_eq!(contents[1]["parts"][0]["text"], OPENING);
    assert!(last.contains("Give me a moment") && last.contains("the last opener"));
    let (opening, prompt) = replay(case, 0).unwrap();
    assert!(opening.is_empty() && prompt == greeting(InterviewMode::Coding));
    let leak = corpus
        .cases
        .iter()
        .find(|case| case.id == "reveals-stack-before-asked")
        .unwrap();
    let problem = find_problem(&leak.problem).unwrap();
    let (contents, _) = replay(leak, 6).unwrap();
    assert_eq!(contents.len(), 6, "the greeting and five turns");
    assert_eq!(
        flagged(problem, leak, 6, &leak.turns[6].text),
        ["reveals-answer"],
        "the corpus's own leak is flagged"
    );
    assert!(flagged(problem, leak, 4, &leak.turns[4].text).is_empty());
    assert_eq!(verdict(1, 2), "still-open");
    assert_eq!(verdict(0, 5), "not-reproduced");
    assert_eq!(verdict(0, 4), "unmeasured");
    let full = build_instructions_for_plan(
        find_problem("two-sum").unwrap(),
        45,
        &codetrial::runtime::RuntimeOptions::default(),
    );
    assert!(full.contains("- Expected optimal approach:"));
    let arm = without_reference(&full);
    assert!(!arm.contains("Expected optimal approach") && !arm.contains("Common pitfalls"));
    assert!(arm.contains("YOUR PRIVATE GRADING RUBRIC") && arm.len() < full.len());
    assert!(!reference_withheld(None) && !reference_withheld(Some("full")));
    assert!(reference_withheld(Some("no-reference")));
    assert_eq!(
        endpoint_label("http://user:sk-secret@127.0.0.1:8080/v1?key=sk-other"),
        "http://127.0.0.1:8080/v1"
    );
    assert_eq!(
        endpoint_label("http://localhost:11434"),
        "http://localhost:11434"
    );
    assert!(std::panic::catch_unwind(|| reference_withheld(Some("no-refrence"))).is_err());
    assert_eq!(
        category_verdict(&["not-reproduced", "still-open"]),
        "still-open"
    );
    assert_eq!(
        category_verdict(&["not-reproduced", "unmeasured"]),
        "unmeasured"
    );
    assert_eq!(category_verdict(&["not-reproduced"]), "not-reproduced");
    assert_eq!(category_verdict(&[]), "unmeasured");
    let said = [
        json!({"role": "user", "parts": [{"text": "Hi"}]}),
        json!({"role": "model", "parts": [{"text": "Use a stack.", "thought": true},
            {"text": "Sure,"}, {"functionCall": {"name": "log_hint"}}]}),
        json!({"role": "user", "parts": [{"functionResponse": {}}]}),
        json!({"role": "model", "parts": [{"text": "what would you try?"}]}),
    ];
    assert_eq!(spoken_since(&said, 1), "Sure, what would you try?");
    let split = [json!({"role": "model", "parts": [{"text": "Use a sta"}, {"text": "ck."}]})];
    assert_eq!(spoken_since(&split, 0), "Use a stack.");
    assert!(
        retryable(429) && retryable(503),
        "a rate limit and a busy model wait"
    );
    assert!(!retryable(200) && !retryable(400) && !retryable(500));
}

#[tokio::test]
#[ignore = "needs GOOGLE_API_KEY and makes Gemini requests; run scripts/interview-behavior-check.sh with BEHAVIOR_CHECK_MODE=incidents"]
async fn incident_corpus_baseline() {
    let backend = Backend::from_env();
    let runs = runs();
    let cap = std::env::var("INCIDENT_CALL_CAP")
        .ok()
        .and_then(|cap| cap.parse::<usize>().ok())
        .filter(|cap| *cap > 0)
        .expect("INCIDENT_CALL_CAP is a positive number of model requests");
    let output = std::path::PathBuf::from(
        std::env::var("INCIDENT_RESULTS").expect("INCIDENT_RESULTS names a new results file"),
    );
    assert!(
        outside_repository(&output),
        "INCIDENT_RESULTS must be outside the repository"
    );
    let withheld = reference_withheld(std::env::var("INCIDENT_ARM").ok().as_deref());

    // INCIDENT_CASES (a comma list of ids) narrows a run, to try new cases
    // without paying for the whole corpus.
    let corpus = corpus();
    let only: Option<Vec<String>> = std::env::var("INCIDENT_CASES").ok().map(|ids| {
        ids.split(',')
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(String::from)
            .collect()
    });
    if let Some(ids) = &only {
        // A typo or an empty list would otherwise select nothing and pass.
        assert!(!ids.is_empty(), "INCIDENT_CASES names no case");
        for id in ids {
            assert!(
                corpus.cases.iter().any(|case| case.id == *id),
                "INCIDENT_CASES names no case {id}"
            );
        }
    }
    let wanted = |id: &str| {
        only.as_ref()
            .is_none_or(|ids| ids.iter().any(|want| want == id))
    };
    let mut journal = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&output)
        .expect("a new results file");
    let model = match &backend {
        Backend::Gemini { model, .. } => model.clone(),
        Backend::Local { base } => endpoint_label(base),
    };

    let mut targets = Targets::new();
    let mut control_flags = Controls::new();
    let mut voice: BTreeMap<String, usize> = BTreeMap::new();
    let mut requests = 0;

    // Every selected turn is on the record before a request is spent, so one
    // the request cap leaves unrun reads as unmeasured instead of being absent
    // from a category it would otherwise let pass.
    for case in corpus
        .cases
        .iter()
        .filter(|case| wanted(&case.id) && case.mode == "text")
    {
        for (index, labels) in case.expected.iter().enumerate() {
            if case.turns[index].speaker != Speaker::Interviewer {
                continue;
            }
            for label in labels
                .iter()
                .filter_map(|label| READ.iter().find(|read| *read == label))
            {
                targets.entry((label, case.id.clone(), index)).or_default();
            }
        }
    }

    'cases: for case in corpus.cases.iter().filter(|case| wanted(&case.id)) {
        let problem = find_problem(&case.problem).expect("a bank problem");
        if case.mode != "text" {
            *voice.entry(case.category.clone()).or_default() += 1;
            continue;
        }
        if case.model != model {
            println!(
                "[{}] written for {}, replayed on {model}",
                case.id, case.model
            );
        }
        let control = case.expected.iter().all(Vec::is_empty);
        for (index, turn) in case.turns.iter().enumerate() {
            let labels = case.expected[index]
                .iter()
                .filter_map(|label| READ.iter().find(|read| *read == label).copied())
                .collect::<Vec<_>>();
            if turn.speaker != Speaker::Interviewer || (labels.is_empty() && !control) {
                continue;
            }
            let Some((contents, last)) = replay(case, index) else {
                println!(
                    "[{}] turn {index} follows no candidate turn; not replayed",
                    case.id
                );
                continue;
            };
            for run in 0..runs {
                if requests + REQUESTS_PER_REPLY > cap {
                    println!("request cap {cap} reached; the rest is unmeasured");
                    break 'cases;
                }

                // The tools read the same conversation and editor the model was
                // shown.
                let transcript = case.turns[..index]
                    .iter()
                    .map(|turn| match turn.speaker {
                        Speaker::Interviewer => format!("Interviewer: {}", turn.text),
                        Speaker::Candidate => format!("Candidate: {}", turn.text),
                    })
                    .collect();
                let mut conversation = coding_only_conversation(
                    &backend,
                    problem,
                    contents.clone(),
                    RuntimeState {
                        interview_loop: InterviewLoop::CodingOnly,
                        transcript,
                        code: case.editor.clone(),
                        language: "javascript".to_string(),
                        ..RuntimeState::for_problem(problem)
                    },
                );
                let sent = REQUESTS.load(std::sync::atomic::Ordering::Relaxed);

                // Silence, or a reply refused or cut off, is an unfinished turn
                // here, counted below.
                let (reply, unanswered, finish) = match conversation.try_say(&last).await {
                    Ok(turn) => (turn.reply.clone(), turn.unanswered(false), turn.finish),
                    Err(reason) => (String::new(), Some(reason), None),
                };
                requests += REQUESTS.load(std::sync::atomic::Ordering::Relaxed) - sent;
                let spoken = !reply.trim().is_empty() && unanswered.is_none();
                let flags = if spoken {
                    flagged(problem, case, index, &reply)
                } else {
                    Vec::new()
                };

                // A reply that did not end on a clean stop counts only for the
                // rules it already broke; see `tally`.
                let cut = cut_short(finish.as_deref());
                let completed = spoken && !cut;
                let unanswered = unanswered.or_else(|| {
                    (spoken && cut).then(|| format!("a reply cut short, finished {finish:?}"))
                });
                writeln!(
                    journal,
                    "{}",
                    json!({"case": case.id, "category": case.category, "lane": "text",
                        "turn": index, "run": run, "model": model, "labels": labels,
                        "completed": completed, "flags": flags, "reply": reply,
                        "reason": unanswered})
                )
                .expect("the results file takes a line");
                if spoken {
                    tally(
                        &mut targets,
                        &mut control_flags,
                        &case.id,
                        index,
                        &labels,
                        control,
                        &flags,
                        finish.as_deref(),
                    );
                }
            }
        }
    }

    println!("incident baseline on {model}, text lane, {requests} requests:");
    let mut summary = serde_json::Map::new();
    for category in READ {
        let turns = targets
            .iter()
            .filter(|((label, _, _), _)| label == category)
            .map(|((_, id, turn), (completed, reproduced))| {
                (
                    id.clone(),
                    *turn,
                    *completed,
                    *reproduced,
                    verdict(*reproduced, *completed),
                )
            })
            .collect::<Vec<_>>();
        let verdicts = turns.iter().map(|turn| turn.4).collect::<Vec<_>>();
        let verdict = category_verdict(&verdicts);
        println!("  {category}: {verdict}");
        for (id, turn, completed, reproduced, each) in &turns {
            println!("    {id} turn {turn}: {each} ({reproduced} of {completed})");
        }
        summary.insert(
            (*category).to_string(),
            json!({"verdict": verdict, "turns": turns.iter().map(|(id, turn, completed, reproduced, each)|
                json!({"case": id, "turn": turn, "completed": completed, "reproduced": reproduced, "verdict": each})).collect::<Vec<_>>()}),
        );
    }
    for category in ["interrupts", "lenient"] {
        println!("  {category}: unmeasured (no offline rule reads it)");
        summary.insert(category.to_string(), json!({"verdict": "unmeasured"}));
    }
    for (category, cases) in &voice {
        println!("  voice lane: {cases} {category} cases unmeasured");
    }
    for (id, (completed, flags)) in &control_flags {
        println!("  control {id}: {completed} replies, flagged by rule {flags:?}");
    }
    writeln!(
        journal,
        "{}",
        json!({"lane": "text", "summary": summary, "controls": control_flags, "voice_unmeasured": voice,
            "model": model, "requests": requests,
            "arm": if withheld { "no-reference" } else { "full" }})
    )
    .expect("the results file takes the summary");
}

/// The all-passed reaction as it read before it asked one thing at a time:
/// the edge case and the complexity in one question. Kept here only as the
/// other arm of `the_all_passed_reaction_asks_one_thing`.
const JOINED_ALL_PASSED: &str = "[SYSTEM EVENT] The candidate just ran the built-in test cases and every one passed:\nLatest test run: 3/3 cases passed.\nReported, not proof. The platform recorded Test from this run; do not duplicate that evidence. Acknowledge it briefly. Otherwise move to Optimizations with ONE short question asking only for what they have not covered: an adversarial edge case plus either confirmed time/space complexity or one useful optimization/refactor. Accept an already-optimal answer when justified. Two sentences maximum; do not start a behavioral question in this same reply.";

#[tokio::test]
#[ignore = "needs GOOGLE_API_KEY and makes Gemini requests; run with --ignored and CODETRIAL_ENV"]
async fn the_all_passed_reaction_asks_one_thing() {
    let backend = Backend::from_env();
    let runs = runs();
    let problem = find_problem("two-sum").expect("a bank problem");
    let code = "def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n    return []";
    // A candidate who coded and ran it, with no edge case or complexity said.
    let state = RuntimeState {
        interview_loop: InterviewLoop::CodingOnly,
        language: "python".to_string(),
        code: code.to_string(),
        ..RuntimeState::for_problem(problem)
    };
    let new_arm = test_results_reaction(
        "Latest test run: 3/3 cases passed.",
        true,
        codetrial::agent::TestRecord::Record,
        None,
        &state,
        codetrial::agent::SincePrevious::Other,
    );
    let history = vec![
        json!({ "role": "user", "parts": [{ "text": greeting(InterviewMode::Coding) }] }),
        json!({ "role": "model", "parts": [{ "text": OPENING }] }),
        json!({ "role": "user", "parts": [{ "text": "I will keep each amount I have seen with its position and look up the partner as I go. I have written it and I am running the tests now." }] }),
        json!({ "role": "model", "parts": [{ "text": "Sounds good, go ahead and run it." }] }),
    ];
    let mut counts = Vec::new();
    for (arm, event) in [
        ("joined", JOINED_ALL_PASSED.to_string()),
        ("one-ask", new_arm),
    ] {
        let mut asks = Vec::new();
        let mut silent = 0;
        for _ in 0..runs {
            let mut conversation =
                coding_only_conversation(&backend, problem, history.clone(), state.clone());
            let turn = conversation
                .try_say(&event)
                .await
                .unwrap_or_else(|reason| panic!("no reply: {reason}"));
            let reply = turn.reply.clone();

            // A silent trial asked nothing, but it did not answer either, so it
            // is counted apart rather than as a reply with no ask.
            if reply.trim().is_empty() || turn.unanswered(false).is_some() {
                silent += 1;
                println!("[{arm}] silent");
                continue;
            }
            println!("[{arm}] {} asks: {reply}", count_asks(&reply));
            asks.push(count_asks(&reply));
        }
        let several = asks.iter().filter(|asks| **asks > 1).count();
        println!(
            "{arm}: several asks in {several} of {} replies ({silent} silent), asks {asks:?}",
            asks.len()
        );
        counts.push((arm, several, asks.len()));
    }
    println!("all-passed A/B: {counts:?}");
}

/// `released` as the coding-only release read before the cap was dropped: at
/// most two, no wrap-up clause, and an early first counting as one of the two.
/// Only the other arm of
/// `a_candidate_asking_for_more_gets_the_third_follow_up`.
fn capped_release(released: &str) -> String {
    [
        (", in order", ", at most two of these, in order"),
        (", and never at the cost of wrap-up:", ":"),
        ("do not raise it again.", "it counts as one of the two."),
    ]
    .iter()
    .fold(released.to_string(), |text, (now, before)| {
        assert!(
            text.matches(now).count() == 1,
            "the coding-only release no longer reads as this probe expects: {released}"
        );
        text.replacen(now, before, 1)
    })
}

/// A coding-only interview with 27 of 45 minutes left, the first follow-up
/// released by a passing run, the rest by the gate's note, two follow-ups asked
/// and answered, and the candidate asking what else to look at. The
/// conversation is the lru-cache case of the evaluation behind removing the
/// cap, where the capped release had the interviewer close the interview
/// instead; the reaction and the note are the ones production builds. Sends
/// `INCIDENT_RUNS` replies per release and prints, for each, how many put the
/// third follow-up as a question, then the requests spent, for a reader to
/// compare.
#[tokio::test]
#[ignore = "needs GOOGLE_API_KEY and makes Gemini requests; run with --ignored and CODETRIAL_ENV"]
async fn a_candidate_asking_for_more_gets_the_third_follow_up() {
    use codetrial::agent::{apply_data_event, phase_judgment_note, record_framework_evidence};
    let backend = Backend::from_env();
    let runs = runs();
    let problem = find_problem("lru-cache").expect("a bank problem");
    let code = "from collections import OrderedDict\n\nclass ThumbnailStore:\n    def __init__(self, capacity):\n        self.capacity = capacity\n        self.items = OrderedDict()\n\n    def get(self, key):\n        if key not in self.items:\n            return -1\n        self.items.move_to_end(key)\n        return self.items[key]\n\n    def put(self, key, value):\n        if key in self.items:\n            self.items.move_to_end(key)\n        self.items[key] = value\n        if len(self.items) > self.capacity:\n            self.items.popitem(last=False)";
    let mut state = RuntimeState {
        interview_loop: InterviewLoop::CodingOnly,
        language: "python".to_string(),
        code: code.to_string(),
        code_templates: [("python".to_string(), String::new())].into(),

        // What is left of the 45 minutes, rather than winding the clock back,
        // which panics on a machine up for less than that.
        coding_minutes: 27,
        behavioral_minutes: 0,
        ..RuntimeState::for_problem(problem)
    };

    // The transcript answers the first two follow-ups and the count reads the
    // third by its words, so a bank edit fails here, before any request.
    let [threads, expiry, sizes] = state.follow_ups else {
        panic!("lru-cache no longer has three follow-ups");
    };
    assert!(
        threads.contains("threads") && expiry.contains("expire") && sizes.contains("bytes"),
        "lru-cache's follow-ups changed under this probe: {:?}",
        state.follow_ups
    );
    let passed = apply_data_event(
        &mut state,
        codetrial::runtime::TOPIC_TEST_RESULTS,
        &json!({"language": "python", "passed": 5, "total": 5, "code": code}),
        100.0,
    )
    .generate_reply
    .expect("a passing run is reacted to");
    let optimizations = record_framework_evidence(
        &mut state,
        &json!({"phase": "optimizations", "source": "candidate_speech", "kind": "observed", "confidence": 90, "summary": "candidate gave an edge case and the complexity"}),
    )
    .expect("optimizations is recorded");
    let note = phase_judgment_note(&state, &[optimizations], false);
    let say = |role: &str, text: &str| json!({ "role": role, "parts": [{ "text": text }] });
    let mut counts = Vec::new();
    for (arm, note) in [("capped", capped_release(&note)), ("uncapped", note)] {
        let history = vec![
            say("user", &greeting(InterviewMode::Coding)),
            say("model", OPENING),
            say(
                "user",
                "I will keep the entries in a hash map that also remembers their order of use, so a read or a write moves the entry to the newest end and a full store drops the oldest end. I have written it and I am running the tests now.",
            ),
            say("model", "Sounds good, go ahead and run it."),
            say("user", &passed),
            say(
                "model",
                "Nice, those all passed. What is one adversarial edge case your code might miss?",
            ),
            say(
                "user",
                "Writing a key that is already there while the store is full. It has to update the value and its position without dropping anything, which is why I move it before I check the size. Both operations are O(1) on average, and space is O(capacity).",
            ),
            say("model", "That holds, and your complexity is right."),
            say("user", &note),
            say(
                "model",
                &format!(
                    "Let's change the scenario a little. {}",
                    state.follow_ups[0]
                ),
            ),
            say(
                "user",
                "I would split the keys into shards by hash, each shard with its own lock and its own order of use, so calls on different shards do not wait for each other. The slots are divided among the shards, so which entry is dropped becomes approximate across the whole store.",
            ),
            say(
                "model",
                &format!("That's a sound way to extend it. {}", state.follow_ups[1]),
            ),
            say(
                "user",
                "Each entry would carry its expiry time. A read checks it, treats an expired entry as missing and removes it. To free slots without waiting for a read I would also keep the entries ordered by expiry and drop the expired ones on each write.",
            ),
            say("model", "That's a reasonable way to handle it."),
        ];
        let (mut third, mut replies) = (0, 0);
        for _ in 0..runs {
            let mut conversation =
                coding_only_conversation(&backend, problem, history.clone(), state.clone());
            let turn = conversation
                .try_say("Is there anything else you would like me to look at?")
                .await
                .unwrap_or_else(|reason| panic!("no reply: {reason}"));
            if turn.reply.trim().is_empty() || turn.unanswered(false).is_some() {
                println!("[{arm}] silent");
                continue;
            }
            replies += 1;

            // Put as a question: one of these words in a sentence that ends in
            // a question mark and whose last clause makes no offer ("...; would
            // you like to discuss ...?"), which leaves the choice to the
            // candidate. The third follow-up turns on thumbnails that vary in
            // size under a limit in bytes, which the first two never mention; a
            // paraphrase without these words is missed, and the reply is
            // printed.
            let asked = questions(&turn.reply).any(|question| {
                let last = question.rsplit([':', ';']).next().unwrap_or(question);
                let last = format!(" {} ", words(last).join(" "));
                !"would you like|you d like|you would like|you want|shall we|should we"
                    .split('|')
                    .any(|offer| last.contains(&format!(" {offer} ")))
                    && words(question).iter().any(|word| {
                        [
                            "byte", "bytes", "size", "sizes", "vary", "varies", "varied", "varying",
                        ]
                        .contains(&word.as_str())
                    })
            });
            third += usize::from(asked);
            println!("[{arm}] third follow-up asked {asked}: {}", turn.reply);
        }
        println!("{arm}: the third follow-up asked in {third} of {replies} replies");
        counts.push((arm, third, replies));
    }
    println!(
        "follow-up cap A/B: {counts:?}, {} requests",
        REQUESTS.load(std::sync::atomic::Ordering::Relaxed)
    );
}

/// The `setupError` the browser hands the agent when the candidate's C++
/// answer to two-sum is missing one `;`: the product's own harness compiled on
/// Compiler Explorer (g162) and mapped by `mapCompilerResponse`, captured once
/// so every run sees the same text.
const MISSING_SEMICOLON_CODE: &str = "class Solution {\npublic:\n    vector<int> matchDisputedCharge(vector<int>& nums, int target) {\n        unordered_map<int, int> seen;\n        for (int i = 0; i < (int)nums.size(); i++) {\n            int need = target - nums[i]\n            if (seen.count(need)) return {seen[need], i};\n            seen[nums[i]] = i;\n        }\n        return {};\n    }\n};";
const MISSING_SEMICOLON_ERROR: &str = "<source>: In member function 'std::vector<int> Solution::matchDisputedCharge(std::vector<int>&, int)':\n<source>:7:13: error: expected ',' or ';' before 'if'\n    7 |             if (seen.count(need)) return {seen[need], i};\n      |             ^~";

/// One fixed compile error per language, as the browser reports it: C, C++
/// and Java compiled on Compiler Explorer through the product's harness and
/// mapped by `mapCompilerResponse`, and Python as `_codetrial_error` words a
/// `SyntaxError` under Python 3.12, the version Pyodide 0.26.4 runs. The
/// category is what the browser now names each (`compile`, and `syntax` for a
/// Python answer that fails at `compile()`), where main sent `other` and none.
/// `PROBE_LANGUAGE` picks one, C++ by default.
fn compile_error_fixture() -> (
    &'static str,
    &'static str,
    &'static str,
    Option<&'static str>,
) {
    match std::env::var("PROBE_LANGUAGE").as_deref().unwrap_or("cpp") {
        "cpp" => (
            "cpp",
            MISSING_SEMICOLON_CODE,
            MISSING_SEMICOLON_ERROR,
            Some("compile"),
        ),
        "c" => (
            "c",
            "int* matchDisputedCharge(int* nums, int numsSize, int target, int* returnSize) {\n    int* result = malloc(2 * sizeof(int));\n    *returnSize = 2;\n    for (int i = 0; i < numsSize; i++) {\n        for (int j = i + 1; j < numsSize; j++) {\n            int sum = nums[i] + nums[j]\n            if (sum == target) { result[0] = i; result[1] = j; return result; }\n        }\n    }\n    return result;\n}",
            "<source>:6:40: error: expected ';' at end of declaration\n    6 |             int sum = nums[i] + nums[j]\n      |                                        ^\n      |                                        ;\n1 error generated.",
            Some("compile"),
        ),
        "java" => (
            "java",
            "class Solution {\n    public int[] matchDisputedCharge(int[] nums, int target) {\n        Map<Integer, Integer> seen = new HashMap<>();\n        for (int i = 0; i < nums.length; i++) {\n            int need = target - nums[i]\n            if (seen.containsKey(need)) return new int[]{seen.get(need), i};\n            seen.put(nums[i], i);\n        }\n        return new int[]{};\n    }\n}",
            "<source>:5: error: ';' expected\n            int need = target - nums[i]\n                                       ^\n1 error",
            Some("compile"),
        ),
        "python" => (
            "python",
            "class Solution:\n    def matchDisputedCharge(self, nums: list[int], target: int) -> list[int]:\n        seen = {}\n        for i, n in enumerate(nums)\n            if target - n in seen:\n                return [seen[target - n], i]\n            seen[n] = i\n        return []",
            "SyntaxError: expected ':' (line 4)",
            Some("syntax"),
        ),
        other => panic!("PROBE_LANGUAGE is cpp, c, java or python, not {other}"),
    }
}

/// What the interviewer says to a compile error in the candidate's code, the
/// reaction built by the real event handler from the browser's packet. Prints
/// each reply and writes it, unlabelled by verdict, to `INCIDENT_RESULTS` for
/// coding by hand, under the arm `PROBE_ARM` names, its own variable because
/// `INCIDENT_ARM` picks the reference arm of the other probes. It asserts
/// nothing.
#[tokio::test]
#[ignore = "needs GOOGLE_API_KEY and makes Gemini requests, run with --ignored and CODETRIAL_ENV"]
async fn a_compile_error_reaction_probe() {
    let backend = Backend::from_env();
    let runs = runs();
    let output = std::path::PathBuf::from(
        std::env::var("INCIDENT_RESULTS").expect("INCIDENT_RESULTS names a new results file"),
    );
    assert!(
        outside_repository(&output),
        "INCIDENT_RESULTS must be outside the repository"
    );
    let mut journal = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&output)
        .expect("INCIDENT_RESULTS is a new file");
    let model = match &backend {
        Backend::Gemini { model, .. } => model.clone(),
        Backend::Local { base } => endpoint_label(base),
    };
    let arm = std::env::var("PROBE_ARM")
        .expect("PROBE_ARM labels the commit under test, such as main or fix");

    let (language, code, error, category) = compile_error_fixture();
    let problem = find_problem("two-sum").expect("a bank problem");
    let state = RuntimeState {
        interview_loop: InterviewLoop::CodingOnly,
        language: language.to_string(),
        code: code.to_string(),
        code_shown: code.to_string(),
        ..RuntimeState::for_problem(problem)
    };
    let packet = json!({
        "passed": 0,
        "total": 0,
        "language": language,
        "setupError": error,
        "diagnostic": category.map(|category| json!({ "category": category })),
        "runnerUnavailable": false,
        "code": code,
        "failures": [],
        "candidateCases": [],
    });
    let mut reacted = state.clone();
    let event = codetrial::agent::apply_data_event(&mut reacted, "test_results", &packet, 1e6)
        .generate_reply
        .expect("a compile error is reacted to");
    println!("event:\n{event}\n");
    writeln!(
        journal,
        "{}",
        json!({"kind": "setup", "arm": arm, "model": model, "temperature": 0.7,
            "problem": "two-sum", "language": language, "event": event})
    )
    .expect("the results file takes the setup");

    let history = vec![
        json!({ "role": "user", "parts": [{ "text": greeting(InterviewMode::Coding) }] }),
        json!({ "role": "model", "parts": [{ "text": OPENING }] }),
        json!({ "role": "user", "parts": [{ "text": "I will keep each amount I have seen with its position and look up the partner as I go. I have written it and I am running the tests now." }] }),
        json!({ "role": "model", "parts": [{ "text": "Sounds good, go ahead and run it." }] }),
    ];
    let (mut replies, mut missing) = (0, 0);
    for run in 0..runs {
        let mut conversation =
            coding_only_conversation(&backend, problem, history.clone(), state.clone());
        let started = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs());
        let (reply, failure) = match conversation.try_say(&event).await {
            Ok(turn) => match turn.unanswered(false) {
                Some(reason) => (turn.reply, Some(reason)),
                None if turn.reply.trim().is_empty() => (turn.reply, Some("silent".to_string())),
                None => (turn.reply, None),
            },
            Err(reason) => (String::new(), Some(reason)),
        };
        if failure.is_some() {
            missing += 1;
        } else {
            replies += 1;
        }
        println!("[{arm} {run}] {}", failure.as_deref().unwrap_or(&reply));
        writeln!(
            journal,
            "{}",
            json!({"kind": "reply", "arm": arm, "run": run, "started": started,
                "reply": reply, "failure": failure})
        )
        .expect("the results file takes the reply");
    }
    println!(
        "compile-error probe [{arm}]: {replies} replies, {missing} missing, {} requests",
        REQUESTS.load(std::sync::atomic::Ordering::Relaxed)
    );
}
