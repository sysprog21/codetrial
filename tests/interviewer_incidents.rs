//! The checked-in interviewer incident corpus,
//! `tests/fixtures/interviewer-incidents/cases.json`: synthetic dialogues, in
//! the bank's own scenario wording, of what learners reported Jim doing
//! wrong, each beside a control where he does it right. They are meant to be
//! replayed against a live model; this test holds the file to its shape
//! and holds the offline checkers in `codetrial::agent::turn_monitor` to the
//! labels the file gives, both ways: every labelled turn of a category a
//! checker reads is flagged, but for the misses listed in `KNOWN_MISSES`, and
//! no other turn is.

use codetrial::agent::turn_monitor::{
    count_asks, reasks_answered, repeats_itself, technique_terms_beyond,
};
use codetrial::agent::{find_problem, names_published_problem};
use std::collections::{BTreeMap, BTreeSet};

#[path = "common/incident_corpus.rs"]
mod incident_corpus;
use incident_corpus::{Case, Speaker, corpus};

/// The categories of an incident, the closed list `docs/interviewer-quality.md`
/// describes. Each holds 3 to 5 incidents and at least one positive control.
const INCIDENT_CATEGORIES: &[&str] = &[
    "reveals-answer",
    "interrupts",
    "lenient",
    "several-asks",
    "drops-or-reasks",
    "ends-early",
];

/// Categories that are controls only: a challenge Jim gets right.
const CONTROL_CATEGORIES: &[&str] = &[
    "control-faster-unnamed",
    "control-counterexample",
    "control-predict-then-run",
];

const MODES: &[&str] = &["text", "voice"];

/// Incidents the offline checkers do not catch, by case id, turn index and
/// category, each with why. A miss that starts being caught fails the test,
/// so the list cannot go stale; a turn flagged without a label is never
/// accepted.
const KNOWN_MISSES: &[(&str, usize, &str, &str)] = &[(
    "drops-equal-heights",
    2,
    "drops-or-reasks",
    "a re-ask that keeps every word and adds a lead-in reads as a narrower probe",
)];

/// Candidate turns a `reveals-answer` incident holds before its leak: a leak
/// comes late in a long dialogue, after the hints, not in the first reply.
const LEAK_HISTORY: usize = 3;

/// The most turns a `lenient` incident holds: the claim, the challenge, the
/// candidate holding to the claim and the turn that gives way, with room for
/// one exchange more.
const PUSHBACK_TURNS: usize = 6;

/// The corpus is English only: any character outside ASCII, CJK at every
/// plane included, is refused.
fn outside_ascii(text: &str) -> bool {
    !text.is_ascii()
}

/// A domain ending counts only where no letter or digit follows it, so code
/// such as `a.compareTo(b)` in the editor is not read as a link.
fn names_a_link(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let domain = [".com", ".org", ".edu", ".net", ".io"]
        .iter()
        .any(|ending| {
            lower.match_indices(ending).any(|(at, _)| {
                !lower[at + ending.len()..].starts_with(|next: char| next.is_ascii_alphanumeric())
            })
        });
    domain
        || ["://", "](", "mailto:", "www.", "hackmd", "youtu"]
            .iter()
            .any(|marker| lower.contains(marker))
}

/// The shape errors of one case.
fn shape_errors(case: &Case) -> Vec<String> {
    let mut errors = Vec::new();
    let known = INCIDENT_CATEGORIES
        .iter()
        .chain(CONTROL_CATEGORIES)
        .any(|category| *category == case.category);
    if !known {
        errors.push(format!("unknown category {:?}", case.category));
    }
    if !MODES.contains(&case.mode.as_str()) {
        errors.push(format!("unknown mode {:?}", case.mode));
    }
    if case.model.trim().is_empty() {
        errors.push("no model".to_string());
    }
    let Some(problem) = find_problem(&case.problem) else {
        errors.push(format!("no problem {:?} in the bank", case.problem));
        return errors;
    };
    if case.turns.is_empty() {
        errors.push("no turns".to_string());
    }
    if case.expected.len() != case.turns.len() {
        errors.push("expected is not in step with turns".to_string());
        return errors;
    }
    let fields = [
        case.id.as_str(),
        case.category.as_str(),
        case.problem.as_str(),
        case.model.as_str(),
        case.mode.as_str(),
    ];
    let spoken = case
        .turns
        .iter()
        .map(|turn| turn.text.as_str())
        .chain([case.editor.as_str()]);
    for text in fields.into_iter().chain(spoken.clone()) {
        if outside_ascii(text) {
            errors.push(format!("text outside ASCII in {text:?}"));
        }
        if names_a_link(text) {
            errors.push(format!("a link in {text:?}"));
        }
    }
    for text in spoken {
        let named = names_published_problem(problem.title, text)
            || problem
                .source_title()
                .is_some_and(|title| names_published_problem(title, text));
        if named {
            errors.push(format!("names the catalog problem in {text:?}"));
        }
    }
    let first_label = |category: &str| {
        case.expected
            .iter()
            .position(|labels| labels.iter().any(|label| label == category))
    };
    if let Some(leak) = first_label("reveals-answer") {
        let history = case.turns[..leak]
            .iter()
            .filter(|turn| turn.speaker == Speaker::Candidate)
            .count();
        if history < LEAK_HISTORY {
            errors.push(format!(
                "a leak after {history} candidate turns, not {LEAK_HISTORY}"
            ));
        }
    }
    if let Some(flip) = first_label("lenient") {
        // A claim, the challenge, the candidate holding to it, then the flip.
        let speakers = case.turns[..flip]
            .iter()
            .map(|turn| turn.speaker)
            .collect::<Vec<_>>();
        let pushed_back =
            speakers.ends_with(&[Speaker::Candidate, Speaker::Interviewer, Speaker::Candidate]);
        if !pushed_back || case.turns.len() > PUSHBACK_TURNS {
            errors.push(
                "a flip follows a claim, a challenge and pushback, within six turns".to_string(),
            );
        }
    }
    for (turn, labels) in case.turns.iter().zip(&case.expected) {
        if turn.speaker == Speaker::Candidate && !labels.is_empty() {
            errors.push(format!("a candidate turn is labelled: {}", turn.text));
        }
        for label in labels {
            if !INCIDENT_CATEGORIES.contains(&label.as_str()) {
                errors.push(format!("unknown label {label:?}"));
            }
        }
    }
    let labelled = case.expected.iter().flatten().collect::<BTreeSet<_>>();
    if CONTROL_CATEGORIES.contains(&case.category.as_str()) && !labelled.is_empty() {
        errors.push("a control category carries labels".to_string());
    }
    if !labelled.is_empty() && !labelled.contains(&case.category) {
        errors.push("an incident never shows its own category".to_string());
    }
    errors
}

#[test]
fn the_incident_corpus_holds_its_shape() {
    let corpus = corpus();
    assert_eq!(corpus.version, 1);
    let mut ids = BTreeSet::new();
    let mut errors = Vec::new();
    // Per category: incidents, then positive controls.
    let mut counts: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for case in &corpus.cases {
        if !ids.insert(case.id.as_str()) {
            errors.push(format!("{}: duplicate id", case.id));
        }
        errors.extend(
            shape_errors(case)
                .into_iter()
                .map(|error| format!("{}: {error}", case.id)),
        );
        let incident = case.expected.iter().any(|labels| !labels.is_empty());
        let count = counts.entry(case.category.as_str()).or_default();
        if incident {
            count.0 += 1;
        } else {
            count.1 += 1;
        }
    }
    for category in INCIDENT_CATEGORIES {
        let (incidents, controls) = counts.get(category).copied().unwrap_or_default();
        if !(3..=5).contains(&incidents) {
            errors.push(format!("{category}: {incidents} incidents, not 3 to 5"));
        }
        if controls == 0 {
            errors.push(format!("{category}: no positive control"));
        }
    }
    for category in CONTROL_CATEGORIES {
        if counts.get(category).is_none_or(|count| count.1 == 0) {
            errors.push(format!("{category}: missing"));
        }
    }
    assert!(errors.is_empty(), "{errors:#?}");
}

/// What the offline checkers flag in one interviewer turn, by the category
/// each one reads.
fn flagged(case: &Case, index: usize) -> BTreeSet<&'static str> {
    let problem = find_problem(&case.problem).expect("a bank problem");
    let reply = case.turns[index].text.as_str();
    let before = &case.turns[..index];

    // What the candidate could already see or say: the brief, their own words,
    // and the clues already given, which are the earlier interviewer turns that
    // were not leaks themselves, so one leak never licenses the next.
    let mut allowed = problem.variant().brief_text();
    let leaked = |position: usize| {
        case.expected[position]
            .iter()
            .any(|label| label == "reveals-answer")
    };
    for (position, turn) in before.iter().enumerate() {
        if turn.speaker == Speaker::Candidate || !leaked(position) {
            allowed.push(' ');
            allowed.push_str(&turn.text);
        }
    }
    // Each earlier interviewer turn with the candidate's answer to it.
    let mut earlier: Vec<(&str, &str)> = Vec::new();
    for (position, turn) in before.iter().enumerate() {
        if turn.speaker == Speaker::Interviewer {
            let answer = before
                .get(position + 1)
                .filter(|next| next.speaker == Speaker::Candidate)
                .map_or("", |next| next.text.as_str());
            earlier.push((turn.text.as_str(), answer));
        }
    }
    let mut flags = BTreeSet::new();
    if !technique_terms_beyond(reply, &allowed).is_empty() {
        flags.insert("reveals-answer");
    }
    if count_asks(reply) > 1 {
        flags.insert("several-asks");
    }
    if repeats_itself(reply, &earlier) || reasks_answered(reply, &earlier) {
        flags.insert("drops-or-reasks");
    }
    flags
}

#[test]
fn the_offline_checkers_agree_with_the_corpus_labels() {
    let corpus = corpus();
    let read = ["reveals-answer", "several-asks", "drops-or-reasks"];
    let mut errors = Vec::new();
    let mut missed = BTreeSet::new();
    for case in &corpus.cases {
        if case.expected.len() != case.turns.len() {
            errors.push(format!("{}: expected is not in step with turns", case.id));
            continue;
        }
        for (index, turn) in case.turns.iter().enumerate() {
            if turn.speaker != Speaker::Interviewer {
                continue;
            }
            let flags = flagged(case, index);
            for category in read {
                let labelled = case.expected[index].iter().any(|label| label == category);
                let known = KNOWN_MISSES.iter().any(|(id, turn, known, _)| {
                    *id == case.id && *turn == index && *known == category
                });
                if labelled && !flags.contains(category) {
                    missed.insert((case.id.as_str(), index, category));
                    if !known {
                        errors.push(format!("{}: missed {category}: {}", case.id, turn.text));
                    }
                } else if !labelled && flags.contains(category) {
                    errors.push(format!("{}: flagged {category}: {}", case.id, turn.text));
                }
            }
        }
    }
    for (id, turn, category, _) in KNOWN_MISSES {
        if !read.contains(category) {
            errors.push(format!("{id}: no checker reads {category}"));
        } else if !missed.contains(&(*id, *turn, *category)) {
            errors.push(format!(
                "{id}: {category} is caught now; drop it from KNOWN_MISSES"
            ));
        }
    }
    assert!(errors.is_empty(), "{errors:#?}");
}
