//! The report Gemini is asked for, and whether what came back is one.
//!
//! Two halves that belong together: `report_response_schema` is the shape the
//! model is told to produce, and everything below it decides whether a response
//! actually is that shape. They are one concern because a schema nobody
//! validates against is a suggestion, and a validator that has drifted from the
//! schema refuses valid reports.
//!
//! The strictness is deliberate. A report reaches a candidate, so a field that
//! quietly defaults is a verdict nobody wrote.

use super::{InterviewMode, Problem, RUBRIC_VERSION};

mod example_drawings;
mod judgment_rules;
mod plan_key;
use example_drawings::{DrawingRule, example_drawing_judgments};
use judgment_rules::{JUDGMENT_RULES, SPEECH_WORDS};
use plan_key::{note_replacement, plan_key};

/// Lowercase ASCII words, split on anything that is not a letter or a digit
/// and inside identifiers where their case changes, the way `spelled_words` in
/// scripts/problem_bank/rules.py splits them: `minStackCreate` is min, stack,
/// create, and `LRUCache` is lru, cache.
///
/// Public because the generator, the prompt tests and this validator have to
/// agree on one splitting rule. A second copy is how they stop agreeing.
pub fn spelled_words(text: &str) -> Vec<String> {
    let characters = text.chars().collect::<Vec<_>>();
    let mut words = Vec::new();
    let mut current = String::new();
    for (at, &character) in characters.iter().enumerate() {
        if !character.is_ascii_alphanumeric() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
            continue;
        }
        let previous = at.checked_sub(1).map(|before| characters[before]);
        let next = characters.get(at + 1);
        let lower_then_upper = character.is_ascii_uppercase()
            && previous
                .is_some_and(|before| before.is_ascii_lowercase() || before.is_ascii_digit());
        let acronym_ends = character.is_ascii_uppercase()
            && previous.is_some_and(|before| before.is_ascii_uppercase())
            && next.is_some_and(char::is_ascii_lowercase);
        if (lower_then_upper || acronym_ends) && !current.is_empty() {
            words.push(std::mem::take(&mut current));
        }
        current.push(character.to_ascii_lowercase());
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

/// Whether text names a published problem rather than only its interview
/// scenario. Candidate-facing report fields use this to refuse published
/// titles, LeetCode, and Leet Code while allowing ordinary single-word titles
/// such as "Triangle" that a scenario may legitimately use.
pub fn names_published_problem(title: &str, text: &str) -> bool {
    let text_words = spelled_words(text);
    if text_words.iter().any(|word| word == "leetcode")
        || text_words.windows(2).any(|pair| pair == ["leet", "code"])
    {
        return true;
    }

    // One word, not merely one token. "Triangle" is a word a scenario may use
    // on its own account, so matching it would refuse honest prose. "LRUCache"
    // and "MinStack" have no space either, and the whole point of this check is
    // that a report must not spell them, so the split decides rather than the
    // absence of punctuation.
    let title_words = spelled_words(title);
    if title_words.len() == 1
        && title
            .chars()
            .all(|character| character.is_ascii_alphabetic())
    {
        return false;
    }
    let target = title_words.concat();
    (0..text_words.len()).any(|start| {
        let mut joined = String::new();
        for word in &text_words[start..] {
            joined.push_str(word);
            if joined == target {
                return true;
            }
            if joined.len() >= target.len() {
                return false;
            }
        }
        false
    })
}

/// An evaluation that could not be produced is not an evaluation of zero.
///
/// This used to emit `codingScore: 0`, `communicationScore: 0` and
/// `decision: "NO_HIRE"`, so a Gemini outage reached the candidate as a
/// rejection with 0/100 on both axes, and was then saved to their history and
/// synced to `/api/reports`. The `error: true` flag it set alongside was
/// dropped by the browser's own sanitizer, so nothing downstream could tell the
/// difference between a failed provider and a failed candidate. `incomplete`
/// is the shape the browser already renders as "No evaluation", with no
/// verdict, no scores and no badge, and it is the only flag: an `error: true`
/// that travelled beside it reached no consumer and was a second name for the
/// same fact.
pub fn fallback_report(hints_used: u32, note: &str) -> serde_json::Value {
    // Long enough for the reason to survive alongside the sentence that frames
    // it. At 240 the boilerplate about the runner and the editor filled the
    // budget and the actual cause was cut off mid-word, so a lost report said
    // only that it was lost.
    //
    // The advice is the one thing true of every cause. It used to send the
    // candidate to the agent logs and GOOGLE_API_KEY, which a candidate cannot
    // read and which a 503, the usual cause, has nothing to do with; the note
    // already names a rejected credential when that is what happened.
    let note = note.chars().take(600).collect::<String>();
    let note = note.trim_end().trim_end_matches('.');
    serde_json::json!({
        "incomplete": true,
        "summary": format!(
            "The automatic evaluation could not be completed: {note}. Your session ran end-to-end, but no scores were produced, so nothing here is an assessment of your work. Try the interview again later; if this keeps happening, whoever runs this server can find the cause in the agent logs."
        ),
        "improvementPlan": [],
        "frameworkAssessment": null,
        "hintsUsed": hints_used,
    })
}

/// The most strengths or improvements a feedback list may hold.
pub(crate) const MAX_FEEDBACK_ITEMS: usize = 4;

/// The most characters a strength or improvement may hold.
pub(crate) const MAX_FEEDBACK_ITEM_CHARS: usize = 400;

/// One plan entry per improvement, coding and communication together.
const MAX_PLAN_ITEMS: usize = 2 * MAX_FEEDBACK_ITEMS;

/// The most concepts the grader's notes may hold.
pub(crate) const MAX_CONCEPT_CHECKS: usize = 8;

pub fn report_response_schema(communication_assessed: bool) -> serde_json::Value {
    // `responseSchema` accepts only Gemini's OpenAPI subset, which has no
    // `additionalProperties`: sending it fails the whole call with a 400 naming
    // an unknown field, so every report came back as the incomplete fallback.
    // Object closure is enforced on the response instead, by the `unknown
    // field` arm of `validate_report_candidate`. Array and numeric bounds are
    // in the subset and are still sent.
    let text = || serde_json::json!({ "type": "STRING" });
    let strings = |min: usize, max: usize| {
        serde_json::json!({
            "type": "ARRAY", "minItems": min, "maxItems": max,
            "items": { "type": "STRING" }
        })
    };
    let coding_feedback = serde_json::json!({
        "type": "OBJECT",
        "propertyOrdering": ["strengths", "improvements"],
        "properties": { "strengths": strings(2, MAX_FEEDBACK_ITEMS), "improvements": strings(2, MAX_FEEDBACK_ITEMS) },
        "required": ["strengths", "improvements"]
    });
    let communication_max = if communication_assessed {
        MAX_FEEDBACK_ITEMS
    } else {
        0
    };
    let communication_feedback = serde_json::json!({
        "type": "OBJECT",
        "propertyOrdering": ["strengths", "improvements"],
        "properties": {
            "strengths": strings(0, communication_max),
            "improvements": strings(0, communication_max)
        },
        "required": ["strengths", "improvements"]
    });
    let plan = serde_json::json!({
        "type": "OBJECT",
        "propertyOrdering": ["phase", "weakness", "impact", "frequency", "drill", "durationMin", "successCriterion", "selfReview"],
        "properties": {
            "phase": { "type": "STRING", "enum": IMPROVEMENT_PHASES },
            "weakness": text(), "impact": { "type": "STRING", "enum": ["high", "medium", "low"] },
            "frequency": { "type": "INTEGER", "minimum": 1, "maximum": 99 },
            "drill": text(), "durationMin": { "type": "INTEGER", "minimum": 1, "maximum": 30 },
            "successCriterion": text(), "selfReview": strings(1, 4)
        },
        "required": ["phase", "weakness", "impact", "frequency", "drill", "durationMin", "successCriterion", "selfReview"]
    });

    // No `weaknessTags`: `apply_weakness_tags` derives the row from the plan
    // and overwrote whatever the model wrote, so asking for it bought output
    // tokens, each a repeated improvement, that nothing ever read. `evidence`
    // comes before the score, so the grader names what it saw before it scores,
    // as a human grader would; `final_report` drops it, so the stored row is
    // phase and score as before.
    let assessment_row = serde_json::json!({
        "type": "OBJECT", "propertyOrdering": ["phase", "evidence", "score"],
        "properties": {
            "phase": { "type": "STRING", "enum": IMPROVEMENT_PHASES },
            "evidence": {
                "type": "STRING", "nullable": true,
                "description": "The candidate's own words, code or test run that show this phase, quoted or pointed to; null when nothing shows it."
            },
            "score": { "type": "INTEGER", "minimum": 0, "maximum": 100, "nullable": true }
        },
        "required": ["phase", "evidence", "score"]
    });

    // Written before any feedback: without a line for what the candidate wrote,
    // the grader reports a false definition they corrected in writing.
    let concept_check = serde_json::json!({
        "type": "OBJECT", "propertyOrdering": ["concept", "said", "wrote", "verdict"],
        "properties": {
            "concept": text(),
            "said": {
                "type": "STRING", "nullable": true,
                "description": "The candidate's spoken words that define this concept, copied word for word without the rest of the turn; null when they only wrote about it."
            },
            "wrote": {
                "type": "STRING", "nullable": true,
                "description": "The part that mentions this concept of the candidate's own code comment, never one that came with the starter code, or of their writing on the board, copied word for word; null only when neither mentions it."
            },
            "verdict": { "type": "STRING", "enum": ["true", "corrected", "false"] }
        },
        "required": ["concept", "said", "wrote", "verdict"]
    });
    let follow_up = serde_json::json!({
        "type": "OBJECT", "propertyOrdering": ["index", "raised", "assessment"],
        "properties": {
            "index": { "type": "INTEGER", "minimum": 1, "maximum": MAX_FOLLOW_UPS },
            "raised": { "type": "BOOLEAN" },
            "assessment": { "type": "STRING", "nullable": true }
        },
        "required": ["index", "raised", "assessment"]
    });
    serde_json::json!({
        "type": "OBJECT",
        "propertyOrdering": ["conceptChecks", "codingScore", "communicationScore", "decision", "summary", "codingFeedback", "communicationFeedback", "improvementPlan", "frameworkAssessment", "followUps"],
        "properties": {
            "conceptChecks": { "type": "ARRAY", "minItems": 0, "maxItems": MAX_CONCEPT_CHECKS, "items": concept_check },
            "codingScore": { "type": "INTEGER", "minimum": 0, "maximum": 100 },
            "communicationScore": { "type": "INTEGER", "minimum": 0, "maximum": 100, "nullable": true },
            "decision": { "type": "STRING", "enum": ["HIRE", "NO_HIRE"] },
            "summary": text(), "codingFeedback": coding_feedback, "communicationFeedback": communication_feedback,
            "improvementPlan": { "type": "ARRAY", "minItems": 0, "maxItems": MAX_PLAN_ITEMS, "items": plan },
            "frameworkAssessment": {
                "type": "OBJECT", "propertyOrdering": ["rubricVersion", "phases"],
                "properties": {
                    // No `enum` here. Gemini's subset types `Schema.enum` as
                    // repeated string, so an integer entry fails the whole
                    // request with "Invalid value ... (TYPE_STRING)". The exact
                    // value is pinned on the response by
                    // `validate_framework_assessment`.
                    "rubricVersion": {
                        "type": "INTEGER",
                        "minimum": RUBRIC_VERSION,
                        "maximum": RUBRIC_VERSION
                    },
                    "phases": { "type": "ARRAY", "minItems": 10, "maxItems": 10, "items": assessment_row }
                },
                "required": ["rubricVersion", "phases"]
            },
            "followUps": { "type": "ARRAY", "minItems": 0, "maxItems": MAX_FOLLOW_UPS, "items": follow_up }
        },
        "required": ["conceptChecks", "codingScore", "communicationScore", "decision", "summary", "codingFeedback", "communicationFeedback", "improvementPlan", "frameworkAssessment", "followUps"]
    })
}

/// Whether a model response is a report, and the report if it is.
///
/// What comes back is not `raw`: the fields the server owns are applied to the
/// accepted copy, so the plan is in its final order and the phase rows carry
/// the tags that follow from it. A caller that keeps `raw` instead keeps a
/// report the model happened to order, which is not the one the candidate is
/// shown. The publish boundary adds the last server-owned field, `hintsUsed`,
/// which is counted here rather than claimed by the model.
///
/// Only the first `judged` follow-ups are judged: none when the interviewer
/// was never handed them, so an entry the debrief will discard is never scanned
/// and cannot cost a repair.
fn validate_report_candidate(
    raw: &serde_json::Value,
    problem: &Problem,
    judged: usize,
    communication_assessed: bool,
) -> Result<serde_json::Value, Vec<String>> {
    let mut snapped = snap_plan_weaknesses(raw);
    if let Some(report) = snapped.as_object_mut() {
        // The grader's working notes, never part of a report.
        report.remove("conceptChecks");
    }
    let raw = &snapped;
    let mut errors = Vec::new();
    let Some(object) = raw.as_object() else {
        return Err(vec!["$: expected object".to_string()]);
    };

    let mut fields = Fields {
        object,
        path: "$",
        errors: &mut errors,
    };

    // `followUps` is allowed rather than required. The response schema asks for
    // it, but a report that leaves it out has judged no follow-up, which the
    // debrief can say, and refusing it would spend a repair on the one field
    // nothing else in the report depends on.
    fields.exact_keys(
        &[
            "codingScore",
            "communicationScore",
            "decision",
            "summary",
            "codingFeedback",
            "communicationFeedback",
            "improvementPlan",
            "frameworkAssessment",
        ],
        &["followUps"],
    );
    fields.integer("codingScore", 0, 100);
    let unscored = object.get("communicationScore") == Some(&serde_json::Value::Null);
    let scored = communication_assessed && !unscored;
    if scored {
        fields.integer("communicationScore", 0, 100);
    } else if !unscored {
        fields.refuse(
            "communicationScore",
            "expected null because communication evidence is not sufficient",
        );
    }
    fields.one_of("decision", &["HIRE", "NO_HIRE"]);
    fields.text("summary", MAX_SUMMARY_TEXT);
    fields.validate_feedback("codingFeedback", 2);
    fields.validate_feedback("communicationFeedback", if scored { 2 } else { 0 });
    if !scored {
        for key in ["strengths", "improvements"] {
            if raw["communicationFeedback"][key]
                .as_array()
                .is_some_and(|items| !items.is_empty())
            {
                errors.push(format!(
                    "$.communicationFeedback.{key}: expected an empty array when communication is unassessed"
                ));
            }
        }
    }
    let improvements = feedback_improvements(raw);
    validate_improvement_plan(object.get("improvementPlan"), &improvements, &mut errors);
    validate_framework_assessment(object.get("frameworkAssessment"), &mut errors);

    // An original problem has no published title to leak, and an empty one
    // matches nothing, so the same walk covers both kinds.
    let source_title = problem.source_title().unwrap_or("");

    for key in [
        "summary",
        "codingFeedback",
        "communicationFeedback",
        "improvementPlan",
    ] {
        if let Some(value) = object.get(key) {
            validate_observable_judgments(value, &format!("$.{key}"), &mut errors);
            validate_published_problem_names(value, &format!("$.{key}"), source_title, &mut errors);
        }
    }

    // Mended before it is checked: an entry that is dropped never reaches the
    // candidate, so nothing in it is a reason to refuse the report. A kept one
    // is named by its place in the model's own response, which is what the
    // repair prompt shows it, rather than by its place among those kept.
    let follow_ups = object
        .get("followUps")
        .map(|entries| kept_follow_ups(entries, judged));
    for (position, entry) in follow_ups.iter().flatten() {
        let path = format!("$.followUps[{position}]");
        if entry["assessment"]
            .as_str()
            .is_some_and(|text| text.chars().count() > MAX_FOLLOW_UP_TEXT)
        {
            errors.push(format!(
                "{path}.assessment: expected non-empty string of at most {MAX_FOLLOW_UP_TEXT} characters"
            ));
        }
        validate_observable_judgments(entry, &path, &mut errors);
        validate_published_problem_names(entry, &path, source_title, &mut errors);
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut report = snapped;
    sort_improvement_plan(&mut report);
    apply_weakness_tags(&mut report);
    if let Some(follow_ups) = follow_ups {
        report["followUps"] =
            serde_json::Value::Array(follow_ups.into_iter().map(|(_, entry)| entry).collect());
    }
    Ok(report)
}

/// How many definitions a response's notes call false and its coding list does
/// not correct, out of as many as that list can hold. `None` when it is none.
pub(crate) fn uncorrected_definitions(raw: &serde_json::Value) -> Option<usize> {
    let count = |items: &serde_json::Value, wanted: fn(&serde_json::Value) -> bool| {
        let items = items.as_array().map_or(&[][..], Vec::as_slice);
        items.iter().filter(|item| wanted(item)).count()
    };
    let held =
        count(&raw["conceptChecks"], |check| check["verdict"] == "false").min(MAX_FEEDBACK_ITEMS);
    let corrected = count(&raw["codingFeedback"]["improvements"], |item| {
        item.as_str().is_some_and(|text| {
            (text.starts_with("You said") || text.starts_with("You wrote"))
                && text.contains("which is false")
        })
    });
    held.checked_sub(corrected).filter(|count| *count != 0)
}

/// The follow-ups the brief numbered, judged at most once each, and never
/// more of them than the problem has.
pub(crate) const MAX_FOLLOW_UPS: usize = 3;
/// What one follow-up's assessment may hold: a few sentences, as the brief
/// asks for.
const MAX_FOLLOW_UP_TEXT: usize = 600;

/// The `followUps` entries that can stand beside a follow-up the brief listed,
/// each with its position in the response: an index in range, judged once,
/// `raised` a boolean, and an assessment only where the follow-up was raised.
///
/// Shape is mended here rather than refused. An entry is a judgment about one
/// follow-up, not part of the verdict, so a malformed one costs only that
/// entry, which the debrief then shows as unjudged. The text it keeps then
/// faces the same length limit and scans as every other narrative field,
/// which do refuse.
fn kept_follow_ups(entries: &serde_json::Value, judged: usize) -> Vec<(usize, serde_json::Value)> {
    let mut seen = std::collections::HashSet::new();
    entries
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(position, entry)| {
            let index = entry["index"]
                .as_u64()
                .filter(|index| (1..=judged as u64).contains(index))?;
            let raised = entry["raised"].as_bool()?;
            if !seen.insert(index) {
                return None;
            }
            let assessment = entry["assessment"]
                .as_str()
                .map(str::trim)
                .filter(|text| raised && !text.is_empty());
            Some((
                position,
                serde_json::json!({
                    "index": index,
                    "raised": raised,
                    "assessment": assessment,
                }),
            ))
        })
        .collect()
}

/// Where the interview's rounds stood when its report was asked for, which
/// decides what the report may judge. Taken from the state the brief was
/// built from, so the brief, the validator and the debrief agree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReportRounds {
    pub behavioral_opened: bool,
    pub follow_up_release: super::FollowUpRelease,
    /// Derived from the retained report transcript, never editor activity.
    pub communication_evidence: super::CommunicationEvidence,
}

impl ReportRounds {
    pub fn communication_assessed(self) -> bool {
        self.communication_evidence == super::CommunicationEvidence::Sufficient
    }

    /// How many of `problem`'s follow-ups the report judges.
    fn judged_follow_ups(self, problem: &Problem) -> usize {
        self.follow_up_release
            .released(problem.variant().follow_ups)
            .len()
    }

    pub fn of(state: &super::RuntimeState) -> Self {
        Self {
            behavioral_opened: super::BehavioralRound::of(state).opened(),
            follow_up_release: super::follow_up_release(state),
            communication_evidence: super::communication::report_communication_evidence(
                state,
                &super::report_transcript_lines(state),
            ),
        }
    }
}

/// `validate_report_candidate`, which refuses picture-only credit in coding
/// reports and any STAR plan item when
/// the platform never opened the behavioral round, and clears the STAR scores
/// of the report it accepts.
///
/// The interviewer can ask a behavioral question without the platform's
/// transition, so the transcript can hold an answer to a round the report
/// card shows as skipped or not configured. A plan item is refused rather
/// than cut out: it copies a feedback improvement, and removing both can
/// leave a list below the two it must hold, so the repair loop rewrites them
/// from the coding round instead. A score is settled here: a phase row holds
/// only its phase and score, so nulling it shrinks nothing, and null is the
/// only right answer for an unopened round. Refusing it would spend a repair,
/// and a model that kept scoring a strong out-of-turn answer would run out of
/// repairs and leave the candidate with no report at all.
pub fn validate_report_for_round(
    raw: &serde_json::Value,
    problem: &Problem,
    rounds: ReportRounds,
    mode: InterviewMode,
    drawing_received: bool,
) -> Result<serde_json::Value, Vec<String>> {
    let judged = rounds.judged_follow_ups(problem);
    let report = validate_report_candidate(raw, problem, judged, rounds.communication_assessed())
        .and_then(|report| {
            let errors = example_drawing_judgments(&report, problem, mode, drawing_received);
            if errors.is_empty() {
                Ok(report)
            } else {
                Err(errors)
            }
        });
    if rounds.behavioral_opened {
        return report;
    }
    let mut unopened = unopened_round_errors(raw);
    match report {
        Ok(mut report) if unopened.is_empty() => {
            clear_star_scores(&mut report);
            Ok(report)
        }
        Ok(_) => Err(unopened),
        Err(mut errors) => {
            errors.append(&mut unopened);
            Err(errors)
        }
    }
}

/// The array at `pointer`, or no rows where the response holds none.
fn rows_mut<'a>(report: &'a mut serde_json::Value, pointer: &str) -> &'a mut [serde_json::Value] {
    report
        .pointer_mut(pointer)
        .and_then(serde_json::Value::as_array_mut)
        .map_or(&mut [], Vec::as_mut_slice)
}

fn unopened_round_errors(raw: &serde_json::Value) -> Vec<String> {
    let items = raw["improvementPlan"].as_array().into_iter().flatten();
    items
        .enumerate()
        .filter_map(|(index, item)| {
            let phase = item["phase"].as_str()?;
            is_star(phase).then(|| {
                format!(
                    "$.improvementPlan[{index}].phase: the behavioral round never opened, so no improvement may address {phase}; replace this item and the feedback improvement it copies with one grounded in the coding round"
                )
            })
        })
        .collect()
}

fn clear_star_scores(report: &mut serde_json::Value) {
    for row in rows_mut(report, "/frameworkAssessment/phases") {
        if row["phase"].as_str().is_some_and(is_star) {
            row["score"] = serde_json::Value::Null;
        }
    }
}

/// What a self-review list emptied by the filter is given instead, so the
/// plan item still has the one check the schema requires.
pub(crate) const SELF_REVIEW_REPLACEMENT: &str = "Review this step against the interview evidence";

/// What a success criterion the filter refuses is given instead. The schema
/// requires one, and the rest of the plan item, which passed the same filter,
/// is still the model's.
pub(crate) const SUCCESS_CRITERION_REPLACEMENT: &str =
    "Complete the drill again without the weakness above appearing";

/// What `sanitize_report_candidate` took out of a report.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Sanitized {
    /// Example drawing references removed from assessment text.
    pub drawings: usize,
    /// Self-review checks dropped.
    pub checks: usize,
    /// Success criteria replaced.
    pub criteria: usize,
    /// Follow-up assessments dropped.
    pub assessments: usize,
}

/// Keep valid assessment evidence when repair attempts repeat visual wording.
/// Scores and decisions are left untouched; an unrelated validation error
/// still prevents this candidate from becoming a salvage.
pub(crate) fn sanitize_example_drawing_candidate(
    mut report: serde_json::Value,
    problem: &Problem,
    mode: InterviewMode,
    drawing_received: bool,
) -> (serde_json::Value, usize) {
    let Some(rule) = DrawingRule::of(problem, mode, drawing_received) else {
        return (report, 0);
    };
    let refused = |text: &str| rule.refuses(text);
    let clean = |text: &str, fallback: &str| {
        let kept = rule.kept(text);
        if kept.is_empty() {
            fallback.to_owned()
        } else {
            kept
        }
    };
    let mut removed = 0;
    if let Some(value) = report.get_mut("summary")
        && let Some(text) = value.as_str()
        && refused(text)
    {
        *value = serde_json::json!(clean(
            text,
            "Assessment uses the retained code, tests and conversation evidence."
        ));
        removed += 1;
    }
    const SECTIONS: [&str; 2] = ["codingFeedback", "communicationFeedback"];
    const KINDS: [&str; 2] = ["strengths", "improvements"];

    // Two items may differ only in the sentence taken out of them, and the
    // validator refuses a list, or a plan, that says one thing twice. The plan
    // names improvements of both sections, so those share one scope.
    let scope = |section, kind| (kind == "strengths").then_some(section);
    let mut taken = std::collections::HashSet::new();
    for section in SECTIONS {
        for kind in KINDS {
            let items = report[section][kind].as_array().into_iter().flatten();
            taken.extend(
                items
                    .filter_map(serde_json::Value::as_str)
                    .filter(|text| !refused(text))
                    .map(|text| (scope(section, kind), text.trim().to_owned())),
            );
        }
    }
    let mut replacements = std::collections::HashMap::new();
    for section in SECTIONS {
        for kind in KINDS {
            let items = rows_mut(&mut report, &format!("/{section}/{kind}"));
            for (index, value) in items.iter_mut().enumerate() {
                if let Some(text) = value.as_str()
                    && refused(text)
                {
                    // Preserve the schema's list bounds without inventing
                    // candidate evidence. Linked practice items use the same
                    // omission note instead of the removed wording.
                    let label = if section == "codingFeedback" {
                        "implementation"
                    } else {
                        "conversation"
                    };
                    let note = format!(
                        "Additional {label} feedback item {} was omitted from this report.",
                        index + 1
                    );
                    let kept = Some(clean(text, &note))
                        .filter(|kept| taken.insert((scope(section, kind), kept.clone())))
                        .unwrap_or(note);
                    if kind == "improvements" {
                        note_replacement(&mut replacements, text, kept.clone());
                    }
                    *value = serde_json::json!(kept);
                    removed += 1;
                }
            }
        }
    }
    for item in rows_mut(&mut report, "/improvementPlan") {
        if let Some(weakness) = item.get_mut("weakness")
            && let Some(text) = weakness.as_str()
            && let Some(Some(kept)) = replacements.get(&plan_key(text))
        {
            *weakness = serde_json::json!(kept);
            removed += 1;
        }
        for (key, fallback) in [
            (
                "weakness",
                "This feedback item was omitted from the assessment.",
            ),
            (
                "drill",
                "Review the retained code and explain one evidence-supported improvement.",
            ),
            (
                "successCriterion",
                "Support the improvement with code, tests or actual conversation.",
            ),
        ] {
            if let Some(value) = item.get_mut(key)
                && let Some(text) = value.as_str()
                && refused(text)
            {
                *value = serde_json::json!(clean(text, fallback));
                removed += 1;
            }
        }
        if let Some(checks) = item
            .get_mut("selfReview")
            .and_then(serde_json::Value::as_array_mut)
        {
            let before = checks.len();
            checks.retain(|value| value.as_str().is_none_or(|text| !refused(text)));
            removed += before - checks.len();
            if before > 0 && checks.is_empty() {
                checks.push(serde_json::json!("Uses retained assessment evidence."));
            }
        }
    }
    for entry in rows_mut(&mut report, "/followUps") {
        if let Some(value) = entry.get_mut("assessment")
            && let Some(text) = value.as_str()
            && refused(text)
        {
            let kept = clean(text, "");
            *value = if kept.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::json!(kept)
            };
            removed += 1;
        }
    }
    (report, removed)
}

impl Sanitized {
    pub(crate) fn is_empty(self) -> bool {
        self == Self::default()
    }
}

/// Remove the self-review checks that judge delivery or personality, replace
/// a success criterion that does, drop a follow-up assessment that does, and
/// say how many of each.
///
/// A self-review check is optional coaching text, unlike a score, decision, or
/// feedback improvement, and a success criterion only says when its drill is
/// done. Keeping the rest of a report when one of them judges delivery or
/// personality is more useful than turning an otherwise complete interview
/// into an incomplete one: a criterion asking for eye contact, refused through
/// both repairs, cost a candidate every score. A follow-up assessment is the
/// same kind of text, and its follow-up still says whether it was raised
/// without it. This is the provider's fallback
/// for when its repairs run out or its calls stop answering, not part of
/// validation: while a repair can still be asked for, the model rewriting the
/// text gives the candidate something specific, and `validate_report` stays
/// strict so no other caller learns to lean on it.
///
/// Only a string that trips the judgment filter is touched. A malformed entry
/// or an empty list is left for validation to refuse, because nothing unsafe
/// was taken out of it. A list over the length limit can come back within it,
/// and is then accepted: what is left is the model's own safe checks. A list
/// this emptied is refilled, and a refused criterion replaced, because the
/// schema requires one, not because the line is worth reading; both are fixed
/// text rather than model-authored evidence, so neither can smuggle the same
/// judgment back. A dropped assessment becomes null, which the schema allows.
pub(crate) fn sanitize_report_candidate(
    mut report: serde_json::Value,
) -> (serde_json::Value, Sanitized) {
    let refused = |text: &serde_json::Value| {
        text.as_str()
            .is_some_and(|text| !refused_judgments(text, true).is_empty())
    };
    let mut sanitized = Sanitized::default();
    for item in rows_mut(&mut report, "/improvementPlan") {
        if let Some(criterion) = item.get_mut("successCriterion")
            && refused(criterion)
        {
            *criterion = serde_json::json!(SUCCESS_CRITERION_REPLACEMENT);
            sanitized.criteria += 1;
        }
        let Some(checks) = item
            .get_mut("selfReview")
            .and_then(serde_json::Value::as_array_mut)
        else {
            continue;
        };
        let before = checks.len();
        checks.retain(|check| !refused(check));
        let removed = before - checks.len();
        sanitized.checks += removed;
        if removed > 0 && checks.is_empty() {
            checks.push(serde_json::json!(SELF_REVIEW_REPLACEMENT));
        }
    }
    for entry in rows_mut(&mut report, "/followUps") {
        if let Some(assessment) = entry.get_mut("assessment")
            && refused(assessment)
        {
            *assessment = serde_json::Value::Null;
            sanitized.assessments += 1;
        }
    }
    (report, sanitized)
}

/// Reject published-problem names from candidate-facing `summary`,
/// `codingFeedback`, `communicationFeedback`, `improvementPlan`, and
/// `followUps` fields.
///
/// The validator receives the complete fields, rather than a copied list of
/// strings, so a newly nested strength, improvement, drill, or self-review is
/// checked before it can reach history, Markdown, or replay.
fn validate_published_problem_names(
    value: &serde_json::Value,
    path: &str,
    title: &str,
    errors: &mut Vec<String>,
) {
    visit_strings(value, path, &mut |path, text| {
        if names_published_problem(title, text) {
            errors.push(format!("{path}: names the published problem"));
        }
    });
}

/// Call `visit` with every string in a report field and the path that names it.
///
/// One recursion rather than one per rule. The two validators here are driven
/// from the same five fields over the same tree, so a sixth candidate-facing
/// field, or any change to how a path is spelled, used to be two edits that had
/// to agree: the paths reach the candidate through the repair prompt, so a
/// disagreement is not caught by either validator failing.
fn visit_strings(value: &serde_json::Value, path: &str, visit: &mut impl FnMut(&str, &str)) {
    match value {
        serde_json::Value::String(text) => visit(path, text),
        serde_json::Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                visit_strings(item, &format!("{path}[{index}]"), visit);
            }
        }
        serde_json::Value::Object(object) => {
            for (key, item) in object {
                visit_strings(item, &format!("{path}.{key}"), visit);
            }
        }
        _ => {}
    }
}

/// Which weaknesses tag a phase is not a judgment: the rule was always
/// "the weakness of every plan item whose phase is this one", which is a
/// `filter` the model was being asked to run by hand across ten rows. It got it
/// wrong often enough to lose reports over, so the rows are filled here from
/// the plan they had to agree with. Runs after `sort_improvement_plan` and not
/// before: a phase can hold more items than a row has tags, and what the cap
/// drops has to be the cheapest of them rather than whichever the model wrote
/// last.
///
/// The counterpart copy, `improvementPlan[].weakness` against the feedback
/// improvements, stays the model's to write; see `snap_plan_weaknesses`.
fn apply_weakness_tags(report: &mut serde_json::Value) {
    let tags = |phase: &str| {
        report["improvementPlan"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["phase"].as_str() == Some(phase))
            .filter_map(|item| item.get("weakness").cloned())
            .take(MAX_WEAKNESS_TAGS)
            .collect::<Vec<_>>()
    };
    let derived = IMPROVEMENT_PHASES.map(tags);
    let rows = rows_mut(report, "/frameworkAssessment/phases");
    for (row, tags) in rows.iter_mut().zip(derived) {
        if let Some(row) = row.as_object_mut() {
            row.insert("weaknessTags".to_string(), serde_json::Value::Array(tags));

            // The grader's `evidence` note is for naming what it saw before
            // scoring, not for the candidate's report.
            row.remove("evidence");
        }
    }
}

/// Every feedback improvement, coding first, trimmed as the plan is matched.
fn feedback_improvements(report: &serde_json::Value) -> Vec<&str> {
    ["codingFeedback", "communicationFeedback"]
        .into_iter()
        .filter_map(|key| report[key]["improvements"].as_array())
        .flatten()
        .filter_map(serde_json::Value::as_str)
        .map(str::trim)
        .collect()
}

/// Each plan weakness that differs from exactly one feedback improvement only
/// in case, spacing or a closing full stop, rewritten to that improvement.
///
/// The plan item is a mapping the model makes, one per improvement, and a
/// copy that changed nothing but the capitals or a trailing period was a
/// rejected report and a whole repair call. Referencing improvements by index
/// instead would spare the copy, but a wrong index is a plan item silently
/// attached to someone else's weakness, where a wrong copy is refused and
/// repaired; so the copy stays, and only what cannot change its meaning is
/// forgiven. A match against two improvements, or a paraphrase, is left for
/// validation to refuse.
fn snap_plan_weaknesses(raw: &serde_json::Value) -> serde_json::Value {
    let improvements = feedback_improvements(raw)
        .into_iter()
        .map(|improvement| (improvement, plan_key(improvement)))
        .collect::<Vec<_>>();
    let mut snapped = raw.clone();
    for item in rows_mut(&mut snapped, "/improvementPlan") {
        let Some(weakness) = item["weakness"].as_str() else {
            continue;
        };
        let key = plan_key(weakness);
        let matches = improvements
            .iter()
            .filter(|(_, improvement)| *improvement == key)
            .map(|(improvement, _)| *improvement)
            .collect::<Vec<_>>();

        // An exact copy is the one match, or one of several and so left as it
        // is.
        if let [only] = matches.as_slice() {
            item["weakness"] = serde_json::Value::String(only.to_string());
        }
    }
    snapped
}

/// Plan order is presentation, not judgment: the same items in the wrong
/// sequence are the same assessment. The model got this wrong often enough that
/// whole reports were rejected over it and the candidate saw "no evaluation",
/// so the order is applied here instead of demanded from the model. Stable, so
/// items of equal impact and frequency keep the order they were written in.
fn sort_improvement_plan(report: &mut serde_json::Value) {
    rows_mut(report, "/improvementPlan").sort_by_key(|item| {
        let rank = match item["impact"].as_str() {
            Some("high") => 3,
            Some("medium") => 2,
            _ => 1,
        };
        let frequency = item["frequency"].as_i64().unwrap_or(0);
        std::cmp::Reverse((rank, frequency))
    });
}

/// Whether a Learning review narrative passes the judgments an interview
/// report is held to. `improvement` marks a gap or next action, which also
/// gets the rules for advice, such as never coaching a learner to speak so a
/// recognizer understands them.
pub(crate) fn task_narrative_permitted(text: &str, improvement: bool) -> bool {
    refused_judgments(text, improvement).is_empty()
}

fn validate_observable_judgments(value: &serde_json::Value, path: &str, errors: &mut Vec<String>) {
    visit_strings(value, path, &mut |path, text| {
        let improvement = IMPROVEMENT_PATHS
            .iter()
            .any(|prefix| path.starts_with(prefix));
        for (reason, phrases) in refused_judgments(text, improvement) {
            errors.push(judgment_error(path, reason, &phrases));
        }
    });
}

/// The longest a validation error gets, both in the repair prompt and in the
/// note a candidate reads when no repair succeeded.
pub(crate) const MAX_ERROR_CHARS: usize = 240;

/// Names as many phrases as fit in `MAX_ERROR_CHARS` and counts the rest. Cut
/// at the bound instead, a field with many phrases loses its last one midway,
/// and the repair never learns to remove it.
fn judgment_error(path: &str, reason: &str, phrases: &[&str]) -> String {
    let quoted = phrases
        .iter()
        .map(|phrase| format!("{phrase:?}"))
        .collect::<Vec<_>>();
    let naming = |named: usize| {
        let list = quoted[..named].join(", ");
        match quoted.len() - named {
            0 => format!("{path}: {reason} ({list})"),
            more => format!("{path}: {reason} ({list}, and {more} more)"),
        }
    };

    // One phrase always, even past the bound: a path that long is cut by the
    // repair prompt anyway, and an error naming nothing gives a repair less.
    (2..=quoted.len())
        .rev()
        .map(naming)
        .find(|error| error.chars().count() <= MAX_ERROR_CHARS)
        .unwrap_or_else(|| naming(1))
}

/// Where a report tells the candidate what to fix: the two improvement lists
/// and the plan copied from them, self-review checks included, and what a
/// follow-up answer missed.
const IMPROVEMENT_PATHS: [&str; 4] = [
    "$.codingFeedback.improvements",
    "$.communicationFeedback.improvements",
    "$.improvementPlan",
    "$.followUps",
];

/// Every rule `text` breaks, each with every phrase it breaks it with, so a
/// repair need not discover another violation in the same field on its next
/// attempt. Listed phrases come in list order, then adjectives before a speech
/// word in the order the text uses them. `improvement` says whether the field
/// tells the candidate what to fix.
fn refused_judgments(text: &str, improvement: bool) -> Vec<(&'static str, Vec<&'static str>)> {
    let words = spelled_words(text);
    let padded = format!(" {} ", words.join(" "));
    let mut matches = Vec::new();
    for rule in JUDGMENT_RULES
        .iter()
        .filter(|rule| improvement || !rule.improvements_only)
    {
        let mut phrases = rule
            .phrases
            .iter()
            .filter(|phrase| padded.contains(**phrase))
            .map(|phrase| phrase.trim())
            .collect::<Vec<_>>();
        for (at, word) in words.iter().enumerate() {
            let Some(adjective) = rule.before_speech.iter().find(|name| **name == word) else {
                continue;
            };
            let next = match words.get(at + 1).map(String::as_str) {
                Some("language") => words.get(at + 2),
                _ => words.get(at + 1),
            };
            if next.is_some_and(|next| SPEECH_WORDS.contains(&next.as_str()))
                && !phrases.contains(adjective)
            {
                phrases.push(*adjective);
            }
        }
        if !phrases.is_empty() {
            matches.push((rule.reason, phrases));
        }
    }
    matches
}

/// An object of the response being checked, the path its errors are named by,
/// and where they go.
struct Fields<'a> {
    object: &'a serde_json::Map<String, serde_json::Value>,
    path: &'a str,
    errors: &'a mut Vec<String>,
}

impl Fields<'_> {
    /// Every key in `expected`, and no key outside it and `optional`.
    fn exact_keys(&mut self, expected: &[&str], optional: &[&str]) {
        for key in expected {
            if !self.object.contains_key(*key) {
                self.refuse(key, "required");
            }
        }
        for key in self.object.keys() {
            if !expected.contains(&key.as_str()) && !optional.contains(&key.as_str()) {
                self.refuse(key, "unknown field");
            }
        }
    }

    fn refuse(&mut self, key: &str, reason: impl std::fmt::Display) {
        self.errors.push(format!("{}.{key}: {reason}", self.path));
    }

    fn integer(&mut self, key: &str, min: i64, max: i64) {
        let value = self.object.get(key).and_then(serde_json::Value::as_i64);
        if !value.is_some_and(|value| (min..=max).contains(&value)) {
            self.refuse(key, format_args!("expected integer {min}..={max}"));
        }
    }

    fn one_of(&mut self, key: &str, allowed: &[&str]) {
        let value = self.object.get(key).and_then(serde_json::Value::as_str);
        if !value.is_some_and(|value| allowed.contains(&value)) {
            self.refuse(key, "invalid enum");
        }
    }

    fn text(&mut self, key: &str, max: usize) -> Option<String> {
        let path = format!("{}.{key}", self.path);
        strict_text(self.object.get(key), max, &path, self.errors)
    }

    fn strings(&mut self, key: &str, (min, max): (usize, usize), text_max: usize) {
        let Some(items) = self.object.get(key).and_then(serde_json::Value::as_array) else {
            self.refuse(key, "expected array");
            return;
        };
        if !(min..=max).contains(&items.len()) {
            self.refuse(key, format_args!("expected {min}..={max} items"));
        }
        let mut seen = std::collections::HashSet::new();
        for (index, item) in items.iter().take(max.saturating_add(1)).enumerate() {
            let path = format!("{}.{key}[{index}]", self.path);
            if let Some(text) = strict_text(Some(item), text_max, &path, self.errors)
                && !seen.insert(text)
            {
                self.errors.push(format!("{path}: duplicate"));
            }
        }
    }

    fn validate_feedback(&mut self, key: &str, min: usize) {
        let path = format!("{}.{key}", self.path);
        let Some(object) = self.object.get(key).and_then(serde_json::Value::as_object) else {
            self.refuse(key, "expected object");
            return;
        };
        let mut fields = Fields {
            object,
            path: &path,
            errors: self.errors,
        };
        fields.exact_keys(&["strengths", "improvements"], &[]);
        fields.strings(
            "strengths",
            (min, MAX_FEEDBACK_ITEMS),
            MAX_FEEDBACK_ITEM_CHARS,
        );
        fields.strings(
            "improvements",
            (min, MAX_FEEDBACK_ITEMS),
            MAX_FEEDBACK_ITEM_CHARS,
        );
    }
}

fn strict_text(
    value: Option<&serde_json::Value>,
    max: usize,
    path: &str,
    errors: &mut Vec<String>,
) -> Option<String> {
    let text = value
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.chars().count() <= max)
        .map(|value| value.trim().to_string());
    if text.is_none() {
        errors.push(format!(
            "{path}: expected non-empty string of at most {max} characters"
        ));
    }
    text
}

fn validate_improvement_plan(
    value: Option<&serde_json::Value>,
    weaknesses: &[&str],
    errors: &mut Vec<String>,
) {
    let Some(items) = value.and_then(serde_json::Value::as_array) else {
        errors.push("$.improvementPlan: expected array".to_string());
        return;
    };
    if items.len() > MAX_PLAN_ITEMS {
        errors.push(format!(
            "$.improvementPlan: expected at most {MAX_PLAN_ITEMS} items"
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for (index, item) in items.iter().take(MAX_PLAN_ITEMS + 1).enumerate() {
        let path = format!("$.improvementPlan[{index}]");
        let Some(object) = item.as_object() else {
            errors.push(format!("{path}: expected object"));
            continue;
        };
        let mut fields = Fields {
            object,
            path: &path,
            errors,
        };
        fields.exact_keys(
            &[
                "phase",
                "weakness",
                "impact",
                "frequency",
                "drill",
                "durationMin",
                "successCriterion",
                "selfReview",
            ],
            &[],
        );
        fields.one_of("phase", &IMPROVEMENT_PHASES);
        if let Some(weakness) = fields.text("weakness", MAX_FEEDBACK_ITEM_CHARS) {
            if !weaknesses.contains(&weakness.as_str()) {
                fields.refuse("weakness", "must exactly reference a feedback improvement");
            }
            if !seen.insert(weakness) {
                fields.refuse("weakness", "duplicate");
            }
        }
        fields.one_of("impact", &["high", "medium", "low"]);
        fields.integer("frequency", 1, 99);
        fields.text("drill", 400);
        fields.integer("durationMin", 1, 30);
        fields.text("successCriterion", 400);
        fields.strings("selfReview", (1, 4), 240);
    }
    let expected = weaknesses
        .iter()
        .copied()
        .collect::<std::collections::HashSet<_>>();
    let actual = seen
        .iter()
        .map(String::as_str)
        .collect::<std::collections::HashSet<_>>();
    if actual != expected {
        errors.push(
            "$.improvementPlan: must contain exactly one item for every feedback improvement"
                .to_string(),
        );
    }
}

fn validate_framework_assessment(value: Option<&serde_json::Value>, errors: &mut Vec<String>) {
    let Some(object) = value.and_then(serde_json::Value::as_object) else {
        errors.push("$.frameworkAssessment: expected object".to_string());
        return;
    };
    let mut fields = Fields {
        object,
        path: "$.frameworkAssessment",
        errors,
    };
    fields.exact_keys(&["rubricVersion", "phases"], &[]);
    fields.integer(
        "rubricVersion",
        i64::from(RUBRIC_VERSION),
        i64::from(RUBRIC_VERSION),
    );
    let Some(rows) = object.get("phases").and_then(serde_json::Value::as_array) else {
        fields.refuse("phases", "expected array");
        return;
    };
    if rows.len() != IMPROVEMENT_PHASES.len() {
        fields.refuse("phases", "expected exactly 10 ordered phases");
    }
    for (index, expected_phase) in IMPROVEMENT_PHASES.iter().enumerate() {
        let path = format!("$.frameworkAssessment.phases[{index}]");
        let Some(row) = rows.get(index).and_then(serde_json::Value::as_object) else {
            errors.push(format!("{path}: expected object"));
            continue;
        };
        let mut fields = Fields {
            object: row,
            path: &path,
            errors,
        };

        // `weaknessTags` is allowed and never required: the response schema no
        // longer asks for it, and a report this validated once carries the tags
        // `apply_weakness_tags` wrote, which is the shape `final_report` hands
        // back here. Its contents are not checked, since that function
        // overwrites them from the plan. `evidence` is the grader's own note,
        // dropped from the stored report. A score beside evidence that is null,
        // blank or no text at all is one the grader cannot point to, so it goes
        // back for repair rather than reaching the candidate.
        let unsupported = row.get("evidence").is_some_and(|evidence| {
            evidence
                .as_str()
                .is_none_or(|written| written.trim().is_empty())
        });
        if unsupported && row.get("score").is_some_and(|score| !score.is_null()) {
            fields.refuse("score", "expected null when evidence is null");
        }
        fields.exact_keys(&["phase", "score"], &["weaknessTags", "evidence"]);
        if row.get("phase").and_then(serde_json::Value::as_str) != Some(*expected_phase) {
            fields.refuse("phase", format_args!("expected {expected_phase}"));
        }
        if row.get("score") != Some(&serde_json::Value::Null) {
            fields.integer("score", 0, 100);
        }
    }
}

/// The longest summary the grader may write, and the number `web/lib.js` has to
/// bound the same field at. Named rather than typed into the validator call
/// because the browser's copy was 300 for the life of the field: every real
/// summary runs 400 characters and up, so every candidate read one that stopped
/// mid-sentence, and nothing in either tree pointed at the other. Held together
/// by `the_summary_bound_is_the_same_number_on_both_sides`.
pub const MAX_SUMMARY_TEXT: usize = 1200;

/// The most weakness tags derived for one phase row.
const MAX_WEAKNESS_TAGS: usize = 4;

fn is_star(phase: &str) -> bool {
    matches!(phase, "Situation" | "Task" | "Action" | "Result")
}

const IMPROVEMENT_PHASES: [&str; 10] = [
    "Repeat",
    "Example",
    "Algorithm",
    "Coding",
    "Test",
    "Optimizations",
    "Situation",
    "Task",
    "Action",
    "Result",
];

fn communication_left_unassessed(rounds: ReportRounds, report: &serde_json::Value) -> bool {
    rounds.communication_assessed() && report["communicationScore"].is_null()
}

/// The report, or a stub saying why there is none.
///
/// Every fallback is logged, because the note it carries reaches the candidate
/// and nobody else. A schema the provider refused answered 400 on every
/// interview for the life of a branch while the suite stayed green, and the
/// only place that was visible was a sentence in the candidate's own report.
/// An operator reading the log sees it now, on the line that produced it, with
/// the validation errors rather than only the fact that there were some: which
/// field the model got wrong is the whole diagnostic, and the stub the
/// candidate receives cannot carry it.
pub fn final_report(
    raw_report: Option<&serde_json::Value>,
    hints_used: u32,
    error_note: Option<&str>,
    problem: &Problem,
    rounds: ReportRounds,
    mode: InterviewMode,
    drawing_received: bool,
) -> serde_json::Value {
    let (reason, errors) = match (raw_report, error_note) {
        (Some(raw_report), None) => {
            match validate_report_for_round(raw_report, problem, rounds, mode, drawing_received) {
                Ok(mut report) => {
                    if communication_left_unassessed(rounds, &report) {
                        eprintln!("codetrial report_communication_unassessed evidence=sufficient");
                    }
                    report
                        .as_object_mut()
                        .expect("validated object")
                        .insert("hintsUsed".to_string(), serde_json::json!(hints_used));
                    return report;
                }
                Err(errors) => ("report schema validation failed", errors),
            }
        }
        _ => (error_note.unwrap_or("report generation failed"), Vec::new()),
    };

    eprintln!("{}", incomplete_line(reason, &errors));
    fallback_report(hints_used, reason)
}

/// Bounded, because a wholly wrong shape produces an error per field and this
/// is a log line, not the report. Quoted, because an error names the key the
/// model chose, and a line break in one would forge a line of the log.
fn incomplete_line(reason: &str, errors: &[String]) -> String {
    let quoted = |text| crate::quote::quoted_body(text, MAX_ERROR_CHARS);
    let detail = errors
        .iter()
        .take(5)
        .map(|error| format!(" | {}", quoted(error)))
        .collect::<String>();
    format!(
        "codetrial report_incomplete reason={}{detail}",
        quoted(reason)
    )
}

#[cfg(test)]
#[path = "../../tests/unit/report/rounds.rs"]
mod rounds_tests;
