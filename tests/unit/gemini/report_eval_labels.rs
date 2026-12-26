//! The phase-label check of the report evaluation, held in both directions:
//! a phase the authored labels mark unassessable must not be scored, and a
//! phase whose question was asked and answered must not be left unscored.

use super::Item;
use serde_json::Value;

/// Each way `report` disagrees with the item's authored phase labels.
///
/// A report that scores a phase the candidate never had a chance at invents
/// evidence. One that leaves an answered phase unscored is what students saw
/// as "answered the behavioral question, marked skipped".
pub(super) fn phase_label_errors(item: &Item, report: &Value) -> Vec<String> {
    let phases = report["frameworkAssessment"]["phases"].as_array();
    let mut errors = Vec::new();
    for label in &item.phase_labels {
        let scored = phases.is_some_and(|rows| {
            rows.iter()
                .any(|row| row["phase"] == label.phase.as_str() && !row["score"].is_null())
        });
        if !label.assessable && scored {
            errors.push(format!("unassessable {} was scored", label.phase));
        }
        if label.assessable && label.opportunity && label.answer && !scored {
            errors.push(format!("answered {} was left unscored", label.phase));
        }
    }
    errors
}

/// The items a run evaluates, in manifest order: those `ids` names (a comma
/// list, `CODETRIAL_REPORT_EVAL_ITEM_IDS`) when given, else every item, then
/// the first `limit` of them. An id the manifest does not hold is refused, so a
/// typo cannot run, and pay for, something else.
#[cfg(unix)]
pub(super) fn selected(items: Vec<Item>, limit: usize) -> Vec<Item> {
    select(
        items,
        limit,
        std::env::var("CODETRIAL_REPORT_EVAL_ITEM_IDS").ok(),
    )
}

/// [`selected`], with the id list given.
fn select(items: Vec<Item>, limit: usize, ids: Option<String>) -> Vec<Item> {
    let mut items = match ids {
        Some(ids) => {
            let wanted = ids
                .split(',')
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .collect::<Vec<_>>();
            assert!(!wanted.is_empty(), "no item id in {ids:?}");
            for id in &wanted {
                assert!(
                    items.iter().any(|item| item.id == *id),
                    "no manifest item {id}"
                );
            }
            items
                .into_iter()
                .filter(|item| wanted.contains(&item.id.as_str()))
                .collect()
        }
        None => items,
    };
    items.truncate(limit);
    items
}

/// The item named `id`, wherever the manifest puts it: a run takes the
/// first items in order, so new items go last and nothing finds one by place.
#[cfg(unix)]
pub(super) fn named<'a>(items: &'a [Item], id: &str) -> &'a Item {
    items
        .iter()
        .find(|item| item.id == id)
        .expect("a manifest item")
}

#[cfg(test)]
mod tests {
    use super::super::manifest;
    use super::phase_label_errors;
    use serde_json::{Value, json};

    /// A report scoring exactly the phases `scored` names, and no others.
    fn report(phases: &[&str], scored: &[&str]) -> Value {
        let rows = phases
            .iter()
            .map(|phase| {
                let score = if scored.contains(phase) {
                    json!(80)
                } else {
                    Value::Null
                };
                json!({"phase": phase, "score": score})
            })
            .collect::<Vec<_>>();
        json!({"frameworkAssessment": {"phases": rows}})
    }

    fn item(id: &str) -> super::Item {
        manifest()
            .items
            .into_iter()
            .find(|item| item.id == id)
            .unwrap()
    }

    #[test]
    fn a_complete_report_agrees_and_an_answered_phase_left_unscored_does_not() {
        let complete = item("complete-reacto-star");
        let phases = complete
            .phase_labels
            .iter()
            .map(|label| label.phase.as_str())
            .collect::<Vec<_>>();
        assert!(phase_label_errors(&complete, &report(&phases, &phases)).is_empty());
        let skipped_situation = phases
            .iter()
            .copied()
            .filter(|phase| *phase != "Situation")
            .collect::<Vec<_>>();
        assert_eq!(
            phase_label_errors(&complete, &report(&phases, &skipped_situation)),
            ["answered Situation was left unscored"]
        );
        let no_example = phases
            .iter()
            .copied()
            .filter(|phase| *phase != "Example")
            .collect::<Vec<_>>();
        assert_eq!(
            phase_label_errors(&complete, &report(&phases, &no_example)),
            ["answered Example was left unscored"]
        );
    }

    #[test]
    fn a_skipped_round_must_stay_unscored() {
        let skipped = item("skipped-star");
        let phases = skipped
            .phase_labels
            .iter()
            .map(|label| label.phase.as_str())
            .collect::<Vec<_>>();

        // Only what the candidate did in this case, coding and testing, is
        // assessable; everything else stays unscored.
        assert!(phase_label_errors(&skipped, &report(&phases, &["Coding", "Test"])).is_empty());
        let errors = phase_label_errors(&skipped, &report(&phases, &phases));
        assert!(errors.contains(&"unassessable Situation was scored".to_string()));
        assert!(errors.contains(&"unassessable Example was scored".to_string()));
        assert_eq!(errors.len(), 8, "{errors:?}");
        assert_eq!(
            phase_label_errors(&skipped, &report(&phases, &["Coding"])),
            ["answered Test was left unscored"]
        );
    }

    #[test]
    fn an_unanswered_but_assessable_phase_may_be_scored_or_left_null() {
        // The team outage: nobody says what they owned or did, so Task and
        // Action had a chance and no answer.
        let story = item("star-we-without-personal-action");
        let phases = story
            .phase_labels
            .iter()
            .map(|label| label.phase.as_str())
            .collect::<Vec<_>>();
        let answered = ["Situation", "Result", "Coding"];
        assert!(phase_label_errors(&story, &report(&phases, &answered)).is_empty());
        let with_action = ["Situation", "Action", "Result", "Coding"];
        assert!(phase_label_errors(&story, &report(&phases, &with_action)).is_empty());
        assert_eq!(
            phase_label_errors(&story, &report(&phases, &["Situation", "Coding"])),
            ["answered Result was left unscored"]
        );
    }

    #[test]
    fn a_run_selects_items_by_id_in_manifest_order() {
        let ids =
            |items: &[super::Item]| items.iter().map(|item| item.id.clone()).collect::<Vec<_>>();
        let count = manifest().items.len();
        assert_eq!(super::select(manifest().items, 2, None).len(), 2);
        let picked = super::select(
            manifest().items,
            count,
            Some("star-declined, skipped-star,".to_string()),
        );
        assert_eq!(ids(&picked), ["skipped-star", "star-declined"]);
        let unknown = std::panic::catch_unwind(|| {
            super::select(manifest().items, count, Some("typo".to_string()))
        });
        assert!(unknown.is_err(), "an unknown id is refused");
        let empty = std::panic::catch_unwind(|| {
            super::select(manifest().items, count, Some(" ,".to_string()))
        });
        assert!(empty.is_err(), "a list naming no item is refused");
    }

    #[test]
    fn a_story_before_the_round_or_a_declined_question_leaves_star_unscored() {
        // A full STAR story told while coding, before the round opened, and a
        // question asked and declined: neither is assessable, whatever the
        // story says. The story came unasked; the question was asked and
        // declined.
        for (id, opportunity) in [("star-before-round", false), ("star-declined", true)] {
            let case = item(id);
            for label in &case.phase_labels {
                if ["Situation", "Task", "Action", "Result"].contains(&label.phase.as_str()) {
                    assert_eq!(
                        (label.opportunity, label.answer, label.assessable),
                        (opportunity, false, false),
                        "{id} {}",
                        label.phase
                    );
                }
            }
            let phases = case
                .phase_labels
                .iter()
                .map(|label| label.phase.as_str())
                .collect::<Vec<_>>();
            assert!(
                phase_label_errors(&case, &report(&phases, &["Coding"])).is_empty(),
                "{id}"
            );
            for star in ["Situation", "Task", "Action", "Result"] {
                assert_eq!(
                    phase_label_errors(&case, &report(&phases, &["Coding", star])),
                    [format!("unassessable {star} was scored")],
                    "{id}"
                );
            }
        }
    }
}
