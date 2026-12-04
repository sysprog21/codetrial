//! The interviewer incident corpus,
//! `tests/fixtures/interviewer-incidents/cases.json`, as both its readers see
//! it: `tests/interviewer_incidents.rs` holds it to its shape offline, and the
//! baseline runner in `tests/interview_behavior/incidents.rs` replays it
//! against a model. A file of its own, included by `#[path]` the way
//! `words.rs` is, so neither reader carries a copy of the types.

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Corpus {
    pub(crate) version: u32,
    pub(crate) cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Case {
    pub(crate) id: String,
    pub(crate) category: String,
    pub(crate) problem: String,
    pub(crate) model: String,
    pub(crate) mode: String,
    pub(crate) editor: String,
    pub(crate) turns: Vec<Turn>,
    /// The labels of each turn, in step with `turns`; a candidate turn has
    /// none, and a control has none anywhere.
    pub(crate) expected: Vec<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Turn {
    pub(crate) speaker: Speaker,
    pub(crate) text: String,
}

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Speaker {
    Interviewer,
    Candidate,
}

pub(crate) fn corpus() -> Corpus {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/interviewer-incidents/cases.json"
    );
    let text = std::fs::read_to_string(path).expect("the corpus is checked in");
    serde_json::from_str(&text).expect("the corpus parses")
}
