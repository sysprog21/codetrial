//! One line per played session that a run's reader can compare across
//! builds: how many turns were played, which REACTO steps the room recorded,
//! and how many turns broke each rule, by the kind `played_turn_failures`
//! names. It reads only what the played check already computes; whether a
//! count tracks what a human rater would call a leading or unclear question
//! is not established here.

use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct SessionCard {
    turns: usize,
    /// Turns that broke each rule, by kind; a turn breaking two counts once
    /// under each.
    faults: BTreeMap<&'static str, usize>,
}

impl SessionCard {
    /// A played turn, with the kinds of the rules its reply broke.
    pub(crate) fn turn(&mut self, kinds: impl IntoIterator<Item = &'static str>) {
        self.turns += 1;
        let mut seen = Vec::new();
        for kind in kinds {
            if !seen.contains(&kind) {
                seen.push(kind);
                *self.faults.entry(kind).or_default() += 1;
            }
        }
    }

    /// The card, with the REACTO steps recorded by the end of the session.
    pub(crate) fn line(&self, steps: &[&str]) -> String {
        let faults = self
            .faults
            .iter()
            .map(|(kind, count)| format!("{kind}={count}"))
            .collect::<Vec<_>>();
        format!(
            "card: turns={} steps={} faults={}",
            self.turns,
            if steps.is_empty() {
                "-".to_string()
            } else {
                steps.join(",")
            },
            if faults.is_empty() {
                "-".to_string()
            } else {
                faults.join(",")
            }
        )
    }
}

#[test]
fn a_card_counts_turns_steps_and_each_rule_once_per_turn() {
    let mut card = SessionCard::default();
    assert_eq!(card.line(&[]), "card: turns=0 steps=- faults=-");
    card.turn(["several-asks", "several-asks", "limit"]);
    card.turn([]);
    card.turn(["several-asks"]);
    assert_eq!(
        card.line(&["repeat", "examples"]),
        "card: turns=3 steps=repeat,examples faults=limit=1,several-asks=2"
    );
}
