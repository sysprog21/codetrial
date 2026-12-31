//! A fresh `RuntimeState` for a problem, the steps that settle several of its
//! fields at once, the evidence a prompt is shown, and `TurnNote`. It builds
//! the state from the parts the other agent modules define, so none of them
//! may depend on it.

use super::{
    EvidenceLedger, HintAttempt, InterviewLoop, InterviewMode, InterviewerDelivery, ParseBudget,
    ParseCache, PhaseJudgeDue, Problem, ProblemVariant, REACTO_PHASE_IDS, RuntimeState,
    ThinkingHold, ViewFor, turn_monitor,
};

/// A transcript line the help grade read as unrecorded strong help, and the
/// hint count when it did: a hint recorded since settles it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnNote {
    pub line: usize,
    pub hints_at: u32,
}

impl RuntimeState {
    /// The reply carrying a reminder of open earlier steps went out, or did
    /// not: delivered, the steps count as named; lost, they may be named again.
    pub(crate) fn settle_earlier_steps(&mut self, delivered: bool) {
        let pending = std::mem::take(&mut self.earlier_steps_pending);
        if delivered {
            self.earlier_steps_named.extend(pending);
        }
    }

    /// The model has the latest run now.
    pub fn note_test_run_told(&mut self) {
        self.told_test_run = self
            .last_test_run
            .clone()
            .map(|run| (run, self.last_test_run_code.clone()));
    }

    /// Whether the latest run differs from the one the model was last told of,
    /// however many came between. Exact, unlike `SincePrevious`, whose bound
    /// ignores a one-character fix.
    pub(crate) fn test_run_untold(&self) -> bool {
        self.last_test_run.as_ref().is_some_and(|run| {
            self.told_test_run
                .as_ref()
                .is_none_or(|(told, code)| told != run || *code != self.last_test_run_code)
        })
    }

    /// Keeps a reply a replaced socket owed during a hold for the hold's
    /// release to ask for. A known event is never replaced by an unknown one:
    /// a candidate transcript landing in the hold leaves the handover no
    /// prompt text, but the event the hold began on is still the one the reply
    /// belongs to.
    pub(crate) fn hold_owed_reply(&mut self, owed_prompt: Option<&str>) {
        if owed_prompt.is_some() || self.owed_reply_on_resume.is_none() {
            self.owed_reply_on_resume = Some(owed_prompt.map(str::to_string));
        }
    }

    pub(crate) fn prompt_evidence(&self, purpose: ViewFor) -> Vec<String> {
        let mut lines = self.evidence_ledger.prompt_view(purpose);
        if self.code_execution_disabled {
            lines.push("Code execution: disabled by the candidate for this interview; testing evidence comes from hand traces, not executed cases.".to_string());
        }
        lines
    }

    /// A fresh interview of this problem: its hint ladder and its starters,
    /// which nothing the browser sends may replace. Built here rather than by
    /// whoever starts a room, because a state missing either answers every hint
    /// request with "every rung is used" and measures written code against
    /// nothing.
    pub fn for_problem(problem: &Problem) -> Self {
        let variant = problem.variant();
        let mut state = Self {
            hint_ladder: variant.hints,
            constraints_answer: constraints_answer(variant),
            follow_ups: variant.follow_ups,
            code_templates: variant
                .starters
                .iter()
                .map(|(language, code)| ((*language).to_string(), (*code).to_string()))
                .collect(),
            ..Self::default()
        };
        state
            .evidence_ledger
            .set_uncovered_coverage(REACTO_PHASE_IDS);
        state
    }
}

/// The limits and guarantees, then each clarification that states a limit.
fn constraints_answer(variant: &ProblemVariant) -> String {
    let mut answer = variant.constraints.join("; ");
    for (question, reply) in variant
        .limit_clarifications
        .iter()
        .filter_map(|at| variant.clarifications.get(*at))
    {
        answer.push_str(&format!("\nAsked: {question} Answer: {reply}"));
    }
    answer
}

impl Default for RuntimeState {
    fn default() -> Self {
        Self {
            started_at: std::time::Instant::now(),
            interview_loop: InterviewLoop::CodingBehavioral,
            interview_mode: InterviewMode::Coding,
            code_execution_disabled: false,
            example_drawing_enabled: false,
            candidate_led_enabled: false,
            coding_minutes: 37,
            behavioral_minutes: 8,
            round_transition_seen: false,
            time_warning_seen: false,
            behavioral_round_started: false,
            behavioral_round_transcript_start: 0,
            behavioral_round_prior_turn: None,
            thinking_hold: ThinkingHold::Off,
            thinking_released_at: None,
            thinking_notice: None,
            framework_published: Vec::new(),
            thinking_unheard_reply: false,
            recovery_reply_pending: false,
            framework_evidence: Vec::new(),
            evidence_ledger: EvidenceLedger::default(),
            code: String::new(),
            last_parseable_code: std::collections::BTreeMap::new(),
            parse_cache: ParseCache::default(),
            parse_budget: ParseBudget::default(),
            code_edited: false,
            code_templates: std::collections::BTreeMap::new(),
            language: "python".to_string(),
            language_chosen: false,
            board_snapshots: 0,
            board_strokes: 0,
            board_drawn: false,
            last_board_at_ms: None,
            board_resend_requested: false,
            transcript: Vec::new(),
            interviewer_delivery: InterviewerDelivery::default(),
            turn_monitor: turn_monitor::TurnMonitor::default(),
            last_test_run: None,
            last_test_run_code: None,
            told_test_run: None,
            test_runs: 0,
            tested_code: None,
            tested_passed: None,
            analysis: None,
            runner_unavailable: None,
            hints_used: 0,
            volunteered_hints: 0,
            detected_hints: 0,
            pending_turn_note: None,
            pending_reask: None,
            reasked: false,
            early_close_answered: None,
            review_opportunity_logged: 0,
            hint_ladder: &[],
            constraints_answer: String::new(),
            hint_rungs_given: 0,
            hint_attempt: HintAttempt::default(),
            follow_ups: &[],
            early_follow_up: false,
            integrity_events: Vec::new(),
            integrity_chain: None,
            integrity_first_heartbeat: None,
            integrity_last_heartbeat: None,
            needs_cold_brief: false,
            owed_reply_on_resume: None,
            interim_notes: Vec::new(),
            interim_transcript_lines: 0,
            judged_transcript_lines: 0,
            judged_last_turn: String::new(),
            judged_round_from: 0,
            judged_code: String::new(),
            judged_language: String::new(),
            judged_for: PhaseJudgeDue::No,
            judged_algorithm_open: false,
            star_declined: false,
            interim_code: String::new(),
            earlier_steps_named: Vec::new(),
            earlier_steps_pending: Vec::new(),
            code_shown: String::new(),
            end_requested: false,
            ended: false,
            context_compression: None,
            context_cut_plausible: true,
        }
    }
}
