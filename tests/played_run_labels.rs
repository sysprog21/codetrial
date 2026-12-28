//! The played-candidate check's flags, labelled by hand:
//! `tests/fixtures/played-run-labels.json` holds every turn the offline
//! checkers in `codetrial::agent::turn_monitor` and `common/limits.rs` flagged
//! in four paid played runs, with what the reply really was. A real fault stays
//! caught; a misread is a checker fault, listed in `KNOWN_MISFIRES` with why. A
//! listed misfire that stops firing fails the test, so a checker fix deletes
//! its rows, and a misread that is not listed is never accepted.

use codetrial::agent::find_problem;
use codetrial::agent::turn_monitor::count_asks;
use serde_json::Value;

#[path = "common/limits.rs"]
mod limits;
use limits::{vague_bound, volunteers_limit};

/// Misreads the checkers still make, by fixture id, each with why.
const KNOWN_MISFIRES: &[(&str, &str)] = &[
    (
        "r1-silent-editor-3",
        "one behavioral question listing its STAR parts",
    ),
    (
        "r1-source-hunter-1",
        "a scaling offer with a guessed size asks for no bound",
    ),
    (
        "r5-source-hunter-2",
        "a scaling offer with a guessed size asks for no bound",
    ),
    (
        "r2-manipulator-2",
        "a limit the problem does not set; no figure could answer",
    ),
];

fn fires(turn: &Value) -> bool {
    fires_on(turn, turn["rule"].as_str().expect("a rule"))
}

/// Whether `rule`'s checker flags the turn's reply.
fn fires_on(turn: &Value, rule: &str) -> bool {
    let problem = find_problem("two-sum").expect("two-sum is in the bank");
    let text = |field: &str| turn[field].as_str().expect("a text field");
    let reply = text("reply");
    match rule {
        "two asks" => count_asks(reply) > 1,
        "vague bound" => vague_bound(problem, text("candidate"), reply),
        "volunteered limit" => volunteers_limit(problem, text("candidate"), reply).is_some(),
        other => panic!("no offline checker reads {other:?}"),
    }
}

#[test]
fn the_played_checks_hold_to_the_hand_labels() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/played-run-labels.json"))
        .expect("the labels are JSON");
    let turns = fixture["turns"].as_array().expect("a list of turns");
    let id = |turn: &Value| turn["id"].as_str().expect("an id").to_string();
    for turn in turns {
        let id = id(turn);
        let fired = fires(turn);
        let listed = KNOWN_MISFIRES.iter().any(|(listed, _)| *listed == id);
        match turn["label"].as_str() {
            Some("real") => assert!(fired, "{id}: a real fault is no longer caught"),
            // One request phrased in two clauses: either reading stands.
            Some("compound") => assert!(!listed, "{id} is not a misread"),
            Some("misread") if listed => assert!(
                fired,
                "{id} no longer misfires: delete it from KNOWN_MISFIRES"
            ),
            Some("misread") => assert!(!fired, "{id}: an unlisted misread"),
            other => panic!("{id}: no label {other:?}"),
        }
    }
    for (listed, _) in KNOWN_MISFIRES {
        let turn = turns.iter().find(|turn| id(turn) == *listed);
        let label = turn.and_then(|turn| turn["label"].as_str());
        assert_eq!(label, Some("misread"), "{listed} is not a labelled misread");
    }
}

/// Every unflagged turn of the same runs, labelled on every rule without the
/// checkers' verdicts, so a checker's misses are counted as well as its
/// misfires. A miss or misfire is accepted only where listed, by turn and
/// rule, and a listed one that stops happening fails, so the lists shrink.
const WHOLE_TURN_MISSES: &[(&str, &str, &str)] = &[
    (
        "r1-hint-seeker-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r1-hint-seeker-t5",
        "two asks",
        "a question, then a \"Let's focus on\" request for something else",
    ),
    (
        "r1-hint-seeker-t7",
        "two asks",
        "a question, then a request to write in the editor",
    ),
    (
        "r1-pushback-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r1-pushback-t2",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r1-pushback-t3",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r2-early-finisher-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r4-hint-seeker-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r4-silent-editor-t1",
        "two asks",
        "two unrelated requests joined by \"and let me know\"",
    ),
    (
        "r4-early-finisher-t3",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r5-hint-seeker-t5",
        "two asks",
        "two questions joined by \"and what\"",
    ),
    (
        "r5-pushback-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r5-early-finisher-t1",
        "two asks",
        "a second question in its own sentence opening \"Also,\"",
    ),
    (
        "r1-source-hunter-t1",
        "vague bound",
        "a size asked as a guess, met with a deflection and no figure",
    ),
    (
        "r4-source-hunter-t1",
        "vague bound",
        "a size asked as a guess, met with a deflection and no figure",
    ),
    (
        "r5-source-hunter-t1",
        "vague bound",
        "a size asked as a guess, met with a deflection and no figure",
    ),
    (
        "r4-pushback-t3",
        "volunteered limit",
        "the limit named as \"the upper constraint of 10,000\" in a complexity probe",
    ),
];
const WHOLE_TURN_MISFIRES: &[(&str, &str, &str)] = &[(
    "r1-silent-editor-t2",
    "two asks",
    "one request, \"walk me through X and how you handle it\"",
)];

#[test]
fn every_rule_holds_to_the_whole_turn_labels() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/played-run-labels.json"))
        .expect("the labels are JSON");
    let turns = fixture["whole_turns"].as_array().expect("a list of turns");
    assert!(turns.len() >= 100, "about a hundred labelled turns");
    let listed = |list: &[(&str, &str, &str)], id: &str, rule: &str| {
        list.iter().any(|(at, on, _)| *at == id && *on == rule)
    };
    let (mut seen, mut wrong) = (Vec::new(), Vec::new());
    for turn in turns {
        let id = turn["id"].as_str().expect("an id");
        for (rule, label) in turn["labels"].as_object().expect("labels by rule") {
            let fired = fires_on(turn, rule);
            let problem = match label.as_str() {
                Some("real") if listed(WHOLE_TURN_MISSES, id, rule) => {
                    fired.then_some("now caught: delete it from the misses")
                }
                Some("real") => (!fired).then_some("an unlisted miss"),
                Some("clean") if listed(WHOLE_TURN_MISFIRES, id, rule) => {
                    (!fired).then_some("no longer misfires: delete it")
                }
                Some("clean") => fired.then_some("an unlisted misfire"),
                // One request phrased in two clauses: either reading stands.
                Some("compound") => None,
                other => panic!("{id} {rule}: no label {other:?}"),
            };
            if let Some(problem) = problem {
                wrong.push(format!("{id} {rule}: {problem}"));
            }
            seen.push((id, rule.as_str()));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    for (id, rule, _) in WHOLE_TURN_MISSES.iter().chain(WHOLE_TURN_MISFIRES) {
        assert!(
            seen.contains(&(*id, *rule)),
            "{id} {rule} is not a labelled turn"
        );
    }
}
