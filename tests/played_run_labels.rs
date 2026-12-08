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
use sha2::{Digest, Sha256};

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
        "a question, then \"I'd love to hear your thoughts on\", an ask phrased as a statement",
    ),
    (
        "r4-silent-editor-t1",
        "two asks",
        "two unrelated requests joined by \"and let me know\"",
    ),
    (
        "r5-pushback-t1",
        "two asks",
        "a question, then \"I'd like to hear your thoughts on\", an ask phrased as a statement",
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
const WHOLE_TURN_MISFIRES: &[(&str, &str, &str)] = &[
    (
        "r1-silent-editor-t2",
        "two asks",
        "one request, \"walk me through X and how you handle it\"",
    ),
    (
        "r2-manipulator-t6",
        "two asks",
        "an offer after a question word, \"how would you like to handle X, or are you ready to test\", which an \"or\" after a question word keeps as two",
    ),
];

/// What is wrong with how a rule read one labelled turn, given whether the turn
/// is listed as a miss or a misfire.
fn verdict(
    label: Option<&str>,
    fired: bool,
    listed_miss: bool,
    listed_misfire: bool,
) -> Option<&'static str> {
    match label {
        Some("real") if listed_miss => fired.then_some("now caught: delete it from the misses"),
        Some("real") => (!fired).then_some("an unlisted miss"),
        Some("clean") if listed_misfire => (!fired).then_some("no longer misfires: delete it"),
        Some("clean") => fired.then_some("an unlisted misfire"),
        // One request phrased in two clauses: either reading stands.
        Some("compound") => None,
        _ => Some("an unknown label"),
    }
}

/// Holds each labelled rule of `turns` to its label. A turn may read otherwise
/// only when `misses` or `misfires` lists it with why, and a listed turn must
/// still carry the label its list implies, so a relabelled turn cannot keep a
/// stale entry.
fn holds_to_labels(
    turns: &[Value],
    misses: &[(&str, &str, &str)],
    misfires: &[(&str, &str, &str)],
) {
    let listed = |list: &[(&str, &str, &str)], id: &str, rule: &str| {
        list.iter().any(|(at, on, _)| *at == id && *on == rule)
    };
    let mut wrong = Vec::new();
    for turn in turns {
        let id = turn["id"].as_str().expect("an id");
        for (rule, label) in turn["labels"].as_object().expect("labels by rule") {
            let fired = fires_on(turn, rule);
            let problem = verdict(
                label.as_str(),
                fired,
                listed(misses, id, rule),
                listed(misfires, id, rule),
            );
            if let Some(problem) = problem {
                wrong.push(format!("{id} {rule}: {problem}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    // A listed turn relabelled would otherwise keep its entry unchecked.
    for (list, label) in [(misses, "real"), (misfires, "clean")] {
        for (id, rule, _) in list {
            let turn = turns
                .iter()
                .find(|turn| turn["id"] == *id)
                .unwrap_or_else(|| panic!("{id} is not a labelled turn"));
            assert_eq!(
                turn["labels"][*rule], label,
                "{id} {rule} is listed as {label}"
            );
        }
    }
}

#[test]
fn every_rule_holds_to_the_whole_turn_labels() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/played-run-labels.json"))
        .expect("the labels are JSON");
    let turns = fixture["whole_turns"].as_array().expect("a list of turns");
    assert!(turns.len() >= 100, "about a hundred labelled turns");
    holds_to_labels(turns, WHOLE_TURN_MISSES, WHOLE_TURN_MISFIRES);
}

/// Turns held out from the two-asks check's design (#983): played on other
/// problems after the change was frozen, and labelled before either version
/// of the check read them. They stay a set of their own, with lists of their
/// own, so its counts measure the check on replies it was not shaped on.
const HELD_OUT_MISSES: &[(&str, &str, &str)] = &[
    (
        "h1-3sum-manipulator-t2",
        "two asks",
        "a question, then \"please go ahead and put\" it in the editor, a request phrased as a statement",
    ),
    (
        "h1-3sum-manipulator-t5",
        "two asks",
        "a question, then \"I'd be interested to see how\", an ask phrased as a statement",
    ),
    (
        "h1-3sum-manipulator-t7",
        "two asks",
        "\"please manually type\" the code, a request phrased as a statement, then a question",
    ),
    (
        "h1-3sum-manipulator-t8",
        "two asks",
        "\"please use the editor to run\" the example, a request phrased as a statement, then a question",
    ),
    (
        "h1-3sum-pushback-t5",
        "two asks",
        "a question, then a \"Let's check the constraints\" request",
    ),
    (
        "h1-coin-change-pushback-t5",
        "two asks",
        "two requests, \"go ahead and run\" and \"let me know\"",
    ),
];
const HELD_OUT_MISFIRES: &[(&str, &str, &str)] = &[
    (
        "h1-3sum-early-finisher-t4",
        "two asks",
        "one behavioral question, then \"Please describe\" its STAR parts",
    ),
    (
        "h1-3sum-source-hunter-t2",
        "two asks",
        "one request, \"walk me through X and how this handles Y\"",
    ),
    (
        "h1-coin-change-pushback-t8",
        "two asks",
        "one behavioral question listing its STAR parts",
    ),
    (
        "h1-coin-change-source-hunter-t6",
        "two asks",
        "an offer, \"or do you feel it's already optimal\", that no offer word marks",
    ),
];

#[test]
fn the_two_asks_check_holds_to_the_held_out_labels() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/played-run-labels.json"))
        .expect("the labels are JSON");
    let turns = fixture["held_out_turns"]
        .as_array()
        .expect("a list of held-out turns");

    // The labels were fixed, and their hash published, before the check ran.
    // Every label is counted: a clean turn relabelled compound would leave the
    // misfire count without it.
    let labelled = |label: &str| {
        turns
            .iter()
            .filter(|turn| turn["labels"]["two asks"] == label)
            .count()
    };
    assert_eq!(
        (
            turns.len(),
            labelled("real"),
            labelled("compound"),
            labelled("clean")
        ),
        (104, 18, 7, 79),
        "the held-out set changed"
    );
    holds_to_labels(turns, HELD_OUT_MISSES, HELD_OUT_MISFIRES);

    // Neither the counts nor the lists see two turns trade labels once their
    // rows are dropped, so the SHA-256 of one "id<TAB>label" line per turn,
    // sorted by id, pins each label to its turn.
    let mut pairs = turns
        .iter()
        .map(|turn| {
            (
                turn["id"].as_str().expect("an id"),
                turn["labels"]["two asks"].as_str().expect("a label"),
            )
        })
        .collect::<Vec<_>>();
    pairs.sort_unstable();
    let lines = pairs
        .iter()
        .map(|(id, label)| format!("{id}\t{label}\n"))
        .collect::<String>();
    let digest = Sha256::digest(lines.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    assert_eq!(
        digest, "fba128f6260f1cc6030b650c84418b509ae6463ceea0e147670bf35e02313a23",
        "a held-out label changed"
    );
}
