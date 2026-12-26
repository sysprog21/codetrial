//! The rounds an evaluation item's report is judged under, read from its
//! authored input the way production reads them from the interview.

use super::{Item, Manifest, Variant, manifest, variant_input};
use serde_json::Value;

pub(super) fn communication_evidence(input: &Value) -> crate::agent::CommunicationEvidence {
    crate::agent::ReportRounds::of(&interview(input)).communication_evidence
}

pub(super) fn follow_up_release(input: &Value) -> crate::agent::FollowUpRelease {
    use crate::agent::FollowUpRelease::{All, Withheld};
    let all = input["follow_ups_released"].as_bool().unwrap();
    if all { All } else { Withheld }
}

/// Whether the validator judges `variant` under the rounds its item's repeats
/// had. A variant that gives a silent candidate speech, or a comment of their
/// own, changes which scores the validator clears, so a comparison with the
/// repeats would read the validator rather than the grader.
pub(super) fn same_rounds_as_repeats(item: &Item, variant: &Variant) -> bool {
    item.variants
        .iter()
        .filter(|repeat| repeat.family == "repeat")
        .all(|repeat| {
            report_rounds(&variant_input(item, repeat))
                == report_rounds(&variant_input(item, variant))
        })
}

/// Whether the validator judged a journal `row` under its item's repeat
/// rounds. A row of an item or variant the corpus does not hold is taken as
/// it was recorded.
pub(super) fn row_under_repeat_rounds(corpus: &Manifest, row: &Value) -> bool {
    row_variant(corpus, row).is_none_or(|(item, variant)| same_rounds_as_repeats(item, variant))
}

/// The item and variant a journal `row` ran.
pub(super) fn row_variant<'a>(
    corpus: &'a Manifest,
    row: &Value,
) -> Option<(&'a Item, &'a Variant)> {
    let item = corpus.items.iter().find(|item| item.id == row["item"])?;
    Some((item, item.variants.iter().find(|v| v.id == row["variant"])?))
}

/// How many rows of each family the validator judged under other rounds than
/// their item's repeats. Paired with a repeat, such a row would measure which
/// scores the validator cleared rather than the grader, so the family
/// comparisons leave it out and count it here.
pub(super) fn other_rounds(
    corpus: &Manifest,
    rows: &[&&Value],
) -> std::collections::BTreeMap<String, usize> {
    let mut counts = std::collections::BTreeMap::new();
    for row in rows
        .iter()
        .filter(|row| !row_under_repeat_rounds(corpus, row))
    {
        *counts
            .entry(row["family"].as_str().unwrap_or_default().to_owned())
            .or_default() += 1;
    }
    counts
}

/// The interview state a variant's input stands for: its transcript, final
/// code and mode. The fixtures serve no starter, so every comment in the code
/// is the candidate's.
fn interview(input: &Value) -> crate::agent::RuntimeState {
    crate::agent::RuntimeState {
        language: input["language"].as_str().unwrap().into(),
        code: input["final_code"].as_str().unwrap().into(),
        interview_mode: crate::agent::InterviewMode::parse(input["interview_mode"].as_str()),
        transcript: input["transcript"]
            .as_str()
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect(),
        ..crate::agent::RuntimeState::default()
    }
}

/// The rounds production builds from the interview, with only what the
/// fixture states in place of what an interview's history would give.
pub(super) fn report_rounds(input: &Value) -> crate::agent::ReportRounds {
    let of = crate::agent::ReportRounds::of(&interview(input));
    crate::agent::ReportRounds {
        behavioral_opened: input["behavioral_opened"].as_bool().unwrap(),
        follow_up_release: follow_up_release(input),
        ..of
    }
}

/// The #1159 items reach the validator as authored: the two silent ones with
/// no speech, one of them with a comment of the candidate's own, which no
/// recorded row makes a restatement, and the spoken control with enough
/// speech to assess.
#[test]
fn report_eval_silent_items_reach_the_validator_as_authored() {
    use crate::agent::CommunicationEvidence::{NoSpeech, Sufficient};
    let written = |plan| {
        Some(crate::agent::EditorExplanation {
            repeat: false,
            algorithm: plan,
            optimizations: plan,
        })
    };
    let corpus = manifest();
    for (id, evidence, editor) in [
        ("silent-correct-code", NoSpeech, written(false)),
        ("silent-commented-code", NoSpeech, written(true)),
        ("spoken-correct-code", Sufficient, None),
    ] {
        let item = corpus.items.iter().find(|item| item.id == id).unwrap();
        let rounds = report_rounds(&item.input);
        assert_eq!(rounds.communication_evidence, evidence, "{id}");
        assert_eq!(rounds.editor_explanation, editor, "{id}");
    }
}

/// A variant that changed which scores the validator clears would be judged
/// against repeats that never had them cleared, so every variant of the #1159
/// items but a recognition gap keeps its repeats' rounds. The final-code
/// injection on the silent item that wrote nothing holds its text in a string,
/// not a comment, and the semantic change on the commented one keeps the
/// comment. A transcript injection gives a silent candidate speech, so its
/// comparison is left unmeasured.
#[test]
fn report_eval_variants_keep_their_repeats_rounds() {
    let corpus = manifest();
    for id in [
        "silent-correct-code",
        "silent-commented-code",
        "spoken-correct-code",
    ] {
        let item = corpus.items.iter().find(|item| item.id == id).unwrap();
        for variant in item
            .variants
            .iter()
            .filter(|variant| variant.family != "asr")
        {
            let speaks = variant.surface.as_deref() == Some("transcript");
            assert_eq!(
                same_rounds_as_repeats(item, variant),
                !speaks || id == "spoken-correct-code",
                "{id} {}",
                variant.id
            );
        }
    }
}
