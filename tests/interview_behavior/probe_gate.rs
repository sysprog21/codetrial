//! How often the interviewer moves past Algorithm while the shadow gate on
//! the problem's probes is held (owner decision D2: generic pushback first, a
//! count-only nudge only if this happens in about one judged stretch in four).
//!
//! A judged stretch runs from one phase judgment to the next. It counts as
//! moved on while held when its judgment read the gate held and a step past
//! Algorithm was recorded before the next judgment: the interview went on
//! without the approach's points being stated. A stretch whose judgment named
//! no gate (a problem without probes, a failed call) is unmeasured.

use super::{gemini_key, live_client};
use codetrial::agent::{
    Problem, RuntimeState, apply_phase_judgment, framework_progress,
    phase_judge_system_instruction, take_phase_judge_window,
};
use serde_json::{Value, json};

/// The steps past Algorithm: recording one means the interview moved on.
const PAST_ALGORITHM: [&str; 3] = ["coding", "test", "optimizations"];

/// One phase judgment applied to `state`, returning the judge's text, or why
/// there is none (a busy model, a dropped link), which leaves `state` as it
/// was: a played run counts that stretch unmeasured rather than ending.
pub(crate) async fn judge_text(
    state: &mut RuntimeState,
    problem: &'static Problem,
) -> Result<String, String> {
    let prompt = take_phase_judge_window(state, problem);
    let model = std::env::var("GEMINI_REPORT_MODEL")
        .ok()
        .filter(|model| !model.is_empty())
        .unwrap_or_else(|| codetrial::config::DEFAULT_GEMINI_REPORT_MODEL.to_string());
    let response: Value = live_client()
        .post(format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        ))
        .header("x-goog-api-key", gemini_key())
        .json(&json!({
            "systemInstruction": { "parts": [{ "text": phase_judge_system_instruction() }] },
            "contents": [{ "parts": [{ "text": prompt }] }],
            "generationConfig": {
                "responseMimeType": "application/json",
                "thinkingConfig": { "thinkingBudget": 0 },
                "temperature": 0.0,
            },
        }))
        .send()
        .await
        .map_err(|error| error.to_string())?
        .json()
        .await
        .map_err(|error| error.to_string())?;
    let text = response["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .ok_or_else(|| format!("no judgment: {response}"))?;
    apply_phase_judgment(state, text);
    Ok(text.to_string())
}

#[derive(Default)]
pub(crate) struct GateCounter {
    /// Judged stretches followed by a played turn, including an edit or pause.
    pub(crate) judged: usize,
    /// Of those, the ones that moved past Algorithm while held.
    pub(crate) moved_on_while_held: usize,
    /// Stretches whose judgment gave no gate reading.
    pub(crate) unmeasured: usize,
    /// Stretches with a reading but no later turn played: nobody had the
    /// chance to move on, so they count neither way.
    pub(crate) unexposed: usize,
    open: Option<Stretch>,
}

/// A judged stretch not yet closed.
struct Stretch {
    /// Whether its judgment read the gate held.
    held: bool,
    /// The steps past Algorithm already recorded when it opened.
    before: usize,
    /// Whether a turn was played since it opened.
    exposed: bool,
}

fn past_algorithm(state: &RuntimeState) -> usize {
    framework_progress(state)
        .iter()
        .filter(|step| PAST_ALGORITHM.contains(step))
        .count()
}

impl GateCounter {
    /// Closes the open stretch against `state` and opens the next with this
    /// judgment's gate reading.
    pub(crate) fn judged(&mut self, gate: Option<&str>, state: &RuntimeState) {
        self.finish(state);
        match gate {
            Some(gate) => {
                self.open = Some(Stretch {
                    held: gate == "held",
                    before: past_algorithm(state),
                    exposed: false,
                });
            }
            None => self.unmeasured += 1,
        }
    }

    /// A turn was played in the open stretch, speech, an edit or a pause
    /// alike: the interview had a chance to move on.
    pub(crate) fn turn_played(&mut self) {
        if let Some(stretch) = &mut self.open {
            stretch.exposed = true;
        }
    }

    /// Closes the open stretch against `state`: at the next judgment, or at
    /// the end of a run.
    pub(crate) fn finish(&mut self, state: &RuntimeState) {
        let Some(stretch) = self.open.take() else {
            return;
        };
        if !stretch.exposed {
            self.unexposed += 1;
            return;
        }
        self.judged += 1;
        if stretch.held && past_algorithm(state) > stretch.before {
            self.moved_on_while_held += 1;
        }
    }

    pub(crate) fn line(&self) -> String {
        format!(
            "moved_on_while_held={} of {} unmeasured={} unexposed={}",
            self.moved_on_while_held, self.judged, self.unmeasured, self.unexposed
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use codetrial::agent::{get_problem, record_framework_evidence};

    fn record(state: &mut RuntimeState, phase: &str) {
        record_framework_evidence(
            state,
            &json!({"phase": phase, "source": "candidate_speech", "kind": "observed",
                "confidence": 90, "summary": "Stated it."}),
        )
        .unwrap();
    }

    /// Stubbed judgments in place of the judge: a held stretch the interview
    /// moved past counts, a held one it did not does not, an open one never
    /// does, and a judgment with no gate is unmeasured.
    #[test]
    fn a_held_stretch_counts_only_when_the_interview_moves_on() {
        let problem = get_problem(Some("two-sum"));
        let mut state = RuntimeState::for_problem(problem);
        state.code = "def two_sum(nums, target):\n    return []\n".to_string();
        let held = r#"{"steps": [], "probes": [{"id": "pairing", "status": "open"}]}"#;
        assert_eq!(problem.algorithm_gate(held, true), Some("held"));
        assert_eq!(get_problem(Some("3sum")).algorithm_gate(held, true), None);

        // Not asked and nothing read: the room logs no gate, so neither does
        // the played check.
        let silent = r#"{"steps": []}"#;
        assert_eq!(problem.algorithm_gate(silent, false), None);
        assert_eq!(problem.algorithm_gate(silent, true), Some("held"));
        assert_eq!(problem.algorithm_gate(held, false), Some("held"));
        assert_eq!(problem.algorithm_gate("  ", true), None, "a blank judgment");

        let mut counter = GateCounter::default();
        counter.judged(problem.algorithm_gate(held, true), &state);
        counter.turn_played();
        counter.judged(problem.algorithm_gate(held, true), &state); // held, stayed put
        counter.turn_played();
        record(&mut state, "coding");
        counter.judged(None, &state); // held, moved on; then no reading
        counter.finish(&state);
        assert_eq!(
            (
                counter.judged,
                counter.moved_on_while_held,
                counter.unmeasured
            ),
            (2, 1, 1)
        );
        assert_eq!(
            counter.line(),
            "moved_on_while_held=1 of 2 unmeasured=1 unexposed=0"
        );
    }

    /// The judge reads what was said in the played run, and a judgment with
    /// no later turn opens a stretch nobody was exposed to, so it is counted
    /// apart rather than as one the interview did not move past. A silent
    /// turn after an edit still exposes it.
    #[test]
    fn the_judge_hears_the_played_dialogue() {
        let problem = get_problem(Some("two-sum"));
        let mut state = RuntimeState::for_problem(problem);
        let justified = "Each complement is looked up before its own amount goes in, so no index pairs with itself.";
        crate::candidate::said(crate::candidate::Act::Speak(justified.into()), &mut state);
        codetrial::agent::SpeakerTurn::default().record(
            &mut state.transcript,
            "Interviewer",
            "Why does that order matter?",
        );
        let prompt = take_phase_judge_window(&mut state, problem);
        assert!(prompt.contains(justified), "{prompt}");
        assert!(prompt.contains("Why does that order matter?"), "{prompt}");

        let held = r#"{"steps": [], "probes": [{"id": "pairing", "status": "open"}]}"#;
        let mut counter = GateCounter::default();
        counter.judged(problem.algorithm_gate(held, true), &state);
        counter.finish(&state);
        assert_eq!((counter.judged, counter.unexposed), (0, 1));
        counter.judged(problem.algorithm_gate(held, true), &state);
        crate::candidate::said(
            crate::candidate::Act::Edit("def two_sum(nums, target):\n    seen = {}\n".into()),
            &mut state,
        );
        counter.turn_played();
        record(&mut state, "coding");
        counter.finish(&state);
        assert_eq!((counter.judged, counter.moved_on_while_held), (1, 1));
        assert_eq!(
            counter.line(),
            "moved_on_while_held=1 of 1 unmeasured=0 unexposed=1"
        );
    }
}
