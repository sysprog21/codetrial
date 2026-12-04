//! The `tests` module of `src/agent/problems.rs`, which declares this file by
//! path, so the crate-private probe readers are in scope through `super`.

use super::{
    Probe, algorithm_gate, index_pair_holds, page_equal, probe_reading, probes_for, unread_probes,
    without_probe_echoes,
};

/// The shadow Algorithm gate the room log shows: held while any of the
/// problem's probes is open or went unread in the judgment, open once every
/// one was read met or declined.
#[test]
fn the_algorithm_gate_opens_only_when_every_probe_is_settled() {
    let probes = probes_for("two-sum");
    let ids = probes.iter().map(|probe| probe.id).collect::<Vec<_>>();
    assert_eq!(ids, ["pairing", "self", "cost"]);
    let all = [("pairing", "met"), ("self", "met"), ("cost", "declined")];
    assert_eq!(algorithm_gate(probes, &all), "open");
    assert!(unread_probes(probes, &all).is_empty());
    let one_open = [("pairing", "met"), ("self", "open"), ("cost", "met")];
    assert_eq!(algorithm_gate(probes, &one_open), "held");
    let one_unread = [("pairing", "met"), ("cost", "declined")];
    assert_eq!(algorithm_gate(probes, &one_unread), "held");
    assert_eq!(unread_probes(probes, &one_unread), ["self"]);
    assert_eq!(algorithm_gate(probes, &[]), "held");
    assert_eq!(unread_probes(probes, &[]), ["pairing", "self", "cost"]);
}

/// The room log's line for one judgment: written whenever the probes were
/// asked for, an answer that read none of them included, and otherwise only
/// when one was read.
#[test]
fn a_judgment_asked_for_probes_is_logged_even_when_it_reads_none() {
    let probes = probes_for("two-sum");
    let empty = r#"{"steps": [], "probes": []}"#;
    assert_eq!(
        probe_reading(empty, probes, true).as_deref(),
        Some("met= open= declined= unread=pairing,self,cost algorithm_gate=held")
    );
    assert_eq!(probe_reading(empty, probes, false), None);
    let settled = r#"{"probes": [{"id": "pairing", "status": "met"},
        {"id": "self", "status": "met"}, {"id": "cost", "status": "declined"}]}"#;
    assert_eq!(
        probe_reading(settled, probes, false).as_deref(),
        Some("met=pairing,self open= declined=cost unread= algorithm_gate=open")
    );
    assert_eq!(probe_reading(empty, probes_for("coin-change"), true), None);
}

/// Whether the judge was shown the probes is fixed when it is sent: Algorithm
/// recorded while it ran does not make its probe statuses unasked.
#[test]
fn the_probes_asked_are_read_from_when_the_judge_was_sent() {
    let problem = crate::agent::get_problem(Some("two-sum"));
    let mut state = crate::agent::RuntimeState::for_problem(problem);
    state
        .transcript
        .push("Candidate: I would keep a map from amount to position.".into());
    crate::agent::take_phase_judge_window(&mut state, problem);
    assert!(state.judged_algorithm_open);
    crate::agent::record_framework_evidence(
        &mut state,
        &serde_json::json!({
            "phase": "algorithm", "source": "candidate_speech", "kind": "observed",
            "confidence": 90, "summary": "A map from amount to position."
        }),
    )
    .unwrap();
    assert!(
        state.judged_algorithm_open,
        "still asked for the judgment in flight"
    );
    crate::agent::take_phase_judge_window(&mut state, problem);
    assert!(
        !state.judged_algorithm_open,
        "the next judgment was not shown them"
    );
}

/// A claimed answer is read against the problem's own judge: the shared
/// checker cases for the index-pair checker, the crossed-delimiters flip of
/// the incident corpus for the exact one, and unknown wherever the judge has
/// nothing to say.
#[test]
fn a_claim_is_read_against_the_judge_or_left_unknown() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/answer-checks.json")).unwrap();
    let pair = fixture["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|check| check["checker"] == "indexPair")
        .unwrap();
    let two_sum = crate::agent::get_problem(Some("two-sum"));
    assert_eq!(
        two_sum.judge_claim(&pair["input"], &pair["accept"]),
        Some(true)
    );
    assert_eq!(
        two_sum.judge_claim(&pair["input"], &pair["reject"]),
        Some(false)
    );
    let unseen = serde_json::json!([[1, 4, 6], 10]);
    assert_eq!(
        two_sum.judge_claim(&unseen, &serde_json::json!([1, 2])),
        Some(true),
        "the index-pair checker needs no judge case"
    );

    // lenient-crossed-pairs-flip: "([)] passes", which the judge refutes.
    let brackets = crate::agent::get_problem(Some("valid-parentheses"));
    let crossed = serde_json::json!(["([)]"]);
    assert_eq!(
        brackets.judge_claim(&crossed, &serde_json::json!(true)),
        Some(false)
    );
    assert_eq!(
        brackets.judge_claim(&crossed, &serde_json::json!(false)),
        Some(true)
    );
    assert_eq!(
        brackets.judge_claim(&serde_json::json!(["(("]), &serde_json::json!(false)),
        None,
        "an input no judge case covers"
    );
    let stock = crate::agent::get_problem(Some("best-time-to-buy-and-sell-stock"));
    let days = serde_json::json!([[7, 1, 5, 3, 6, 4]]);
    assert_eq!(
        stock.judge_claim(&days, &serde_json::json!(5.0)),
        Some(true)
    );
    let five = serde_json::json!([[5]]);
    assert_eq!(
        stock.judge_claim(&serde_json::json!([[5.0]]), &serde_json::json!(0)),
        Some(true),
        "the input matches a case written with whole numbers"
    );
    assert_eq!(
        stock.judge_claim(&five, &serde_json::json!(-0.0)),
        Some(false),
        "the page's Object.is tells -0 from 0"
    );
    assert_eq!(
        stock.judge_claim(&five, &serde_json::json!({"profit": 0})),
        Some(false)
    );
    // The index-pair edge cases are the shared ones in `answer-checks.json`.
    assert_eq!(
        two_sum.judge_claim(
            &serde_json::json!("not a pair input"),
            &serde_json::json!([0, 1])
        ),
        None
    );
    let unprobed = crate::agent::get_problem(Some("3sum"));
    assert_eq!(unprobed.judge_claim(&days, &serde_json::json!(5)), None);
}

/// The edge cases `tests/browser/lib.test.js` runs through the page's
/// `checkAnswer` get the same verdict here: `exact` compares the claim with
/// the expected answer as the page does, and `indexPair` reads it against the
/// input alone.
#[test]
fn a_claim_gets_the_page_verdict_on_every_shared_edge_case() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/answer-checks.json")).unwrap();
    let rows = fixture["parity"].as_array().unwrap();
    assert!(!rows.is_empty());
    for row in rows {
        let holds = row["holds"].as_bool().unwrap();
        let verdict = match row["checker"].as_str().unwrap() {
            "exact" => page_equal(&row["expected"], &row["claim"]),
            "indexPair" => index_pair_holds(&row["input"], &row["claim"]).unwrap(),
            other => panic!("judge_claim reads no {other} claim"),
        };
        assert_eq!(verdict, holds, "{}: {}", row["checker"], row["why"]);
    }
}

/// The page's `deepEqual` never looks inside two objects, so two alike are
/// still not equal; arrays and numbers it compares by value.
#[test]
fn values_compare_as_the_page_compares_them() {
    let object = serde_json::json!({"profit": 5});
    assert!(!page_equal(&object, &object));
    assert!(page_equal(
        &serde_json::json!([1, 2]),
        &serde_json::json!([1.0, 2])
    ));
}

/// A summary is matched by its words, not its punctuation: one shaped like
/// the criterion in other words is kept.
#[test]
fn a_summary_in_other_words_is_kept() {
    let probes: &'static [Probe] = &[Probe {
        id: "short",
        criterion: "Names the invariant.",
    }];
    let own = r#"{"steps": [{"step": "algorithm", "quote": "q", "summary": "Keeps a count."}]}"#;
    assert_eq!(without_probe_echoes(own, probes), own);
}
