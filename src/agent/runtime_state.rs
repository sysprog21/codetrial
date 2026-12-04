//! The state one interview carries from its first turn to its report:
//! what was said and delivered, the code and its runs, the framework
//! evidence, hints and follow-ups. Split from `agent.rs`, which keeps the logic
//! that reads and changes it.

use super::{
    Analysis, CANCELLED_INTERVIEWER_OUTPUT, EvidenceLedger, FrameworkEvidence, HintAttempt,
    INTERVIEWER_SPEAKER, InterviewLoop, InterviewMode, InterviewerDelivery, ParseBudget,
    ParseCache, PhaseJudgeDue, Problem, REACTO_PHASE_IDS, TestedCode, ThinkingHold, ViewFor,
    turn_monitor,
};

impl RuntimeState {
    /// The transcript as model readers see it, borrowed when nothing is
    /// marked.
    pub(crate) fn delivery_transcript(&self) -> std::borrow::Cow<'_, [String]> {
        if !self.interviewer_delivery.any_uncertain_from(0) {
            return std::borrow::Cow::Borrowed(&self.transcript);
        }
        self.transcript
            .iter()
            .enumerate()
            .map(|(index, line)| {
                if self.interviewer_delivery.is_uncertain(index) {
                    format!("{INTERVIEWER_SPEAKER}: {CANCELLED_INTERVIEWER_OUTPUT}")
                } else {
                    line.clone()
                }
            })
            .collect()
    }
}

/// A transcript line the help grade read as unrecorded strong help, and the
/// hint count when it did: a hint recorded since settles it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnNote {
    pub line: usize,
    pub hints_at: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RuntimeState {
    pub started_at: std::time::Instant,
    pub interview_loop: InterviewLoop,
    /// Which surface the candidate works on. A whiteboard interview never
    /// publishes a code update or a test run, so `code`, `code_templates`,
    /// `last_test_run` and `test_runs` below stay at their defaults for its
    /// whole life, and every gate that reads them has to ask this first.
    pub interview_mode: InterviewMode,
    pub code_execution_disabled: bool,
    pub example_drawing_enabled: bool,
    /// The candidate opted to lead the Algorithm and Coding steps; see
    /// `prompts::candidate_led_policy` and the nudge it tells `silence_nudge`
    /// to send instead of naming the next step.
    pub candidate_led_enabled: bool,
    pub coding_minutes: u32,
    pub behavioral_minutes: u32,
    pub round_transition_seen: bool,
    /// The one five-minute warning the interviewer has accepted, so a warning
    /// that arrives twice does not become a second interruption.
    pub time_warning_seen: bool,
    pub behavioral_round_started: bool,
    /// Where the behavioral round begins in `transcript`. A cold restart whose
    /// bounded tail no longer reaches back this far cannot see whether the one
    /// follow-up was used or the candidate declined, so it asks for neither.
    pub behavioral_round_transcript_start: usize,
    /// The last interviewer entry when the round opened. An in-flight turn can
    /// grow in place, even with a candidate entry after it, without adding a
    /// transcript line. Recovery must include that turn if its text changed.
    pub behavioral_round_prior_turn: Option<(usize, String)>,
    /// Thinking keeps media and editor evidence live, but suppresses replies.
    /// Changed only through the methods in `turn_taking`.
    pub thinking_hold: ThinkingHold,
    /// When the Thinking button last ended a hold, so toggling it cannot make
    /// the interviewer answer every click; see `THINKING_RELEASE_COOLDOWN`.
    pub thinking_released_at: Option<std::time::Instant>,
    /// The declared hold state the page has not been told yet; see
    /// `take_thinking_notice`.
    pub thinking_notice: Option<bool>,
    /// The checklist the page was last told, cleared when the candidate
    /// rejoins with an empty one; see `framework_progress_unpublished`.
    pub framework_published: Vec<&'static str>,
    /// A reply the hold dropped is still in the model's history, and the
    /// release has to say so; see `thinking_resume`.
    pub thinking_unheard_reply: bool,
    /// A recovery briefing, sent at once or held for the end of a hold, asked
    /// for a reply that has not ended yet. Its answer proves
    /// nothing about the socket, so it does not reset the restart budget.
    pub recovery_reply_pending: bool,
    pub framework_evidence: Vec<FrameworkEvidence>,
    /// Deterministic, bounded facts derived from the live session.  The ledger
    /// deliberately holds no editor text or runner diagnostics: those remain
    /// at their existing boundary and are available to a model only on demand.
    pub evidence_ledger: EvidenceLedger,
    pub code: String,
    /// Kept only while an editor buffer is syntactically invalid, keyed by
    /// language so switching tabs cannot overwrite another tab's recovery
    /// baseline. These runtime-only recovery baselines never enter the
    /// evidence ledger.
    pub last_parseable_code: std::collections::BTreeMap<String, String>,
    /// The last buffer parsed and its tree, so the next update does not parse
    /// it again. Runtime-only for the same reason as the baselines above.
    pub parse_cache: ParseCache,
    /// The byte rate editor parsing is held to; see `ParseBudget`.
    pub parse_budget: ParseBudget,
    /// Whether the candidate has typed, as opposed to the browser having
    /// published a template. See `apply_code_update`.
    pub code_edited: bool,
    /// Each language's starter, seeded from the problem by
    /// [`RuntimeState::for_problem`] and never overwritten, because the browser
    /// keeps a buffer per tab and switching back restores the candidate's
    /// work, and because an emptied editor followed by a paste is work too.
    /// What the candidate wrote is measured against it; see `code_written`.
    pub code_templates: std::collections::BTreeMap<String, String>,
    pub language: String,
    /// Whether `language` is a choice the candidate made, as opposed to the
    /// default this state starts in. The two are indistinguishable in the field
    /// itself, and a cold-restarted interviewer that reads the default as a
    /// choice tells a candidate who wanted C++ that they picked Python and is
    /// forbidden from asking again.
    pub language_chosen: bool,
    /// How many board snapshots have reached the interviewer, and when the
    /// last one did in milliseconds since the interview started.
    ///
    /// The image itself is not here. It lives beside the Gemini socket in
    /// `livekit::board`, because nothing that can read this state is able to
    /// send one, and a copy here would be a megabyte of JPEG on a struct the
    /// report path clones.
    pub board_snapshots: u32,
    /// Ink strokes on the board the interviewer last saw, as the browser
    /// counted them. The candidate's own claim about their own work, exactly
    /// like the editor contents: it gates nothing that a lie about it would
    /// win. What the interviewer is told about the board now, and so it falls
    /// to zero when the candidate clears it.
    pub board_strokes: u32,
    /// Whether any board so far carried `MIN_BOARD_STROKES`. Sticky, unlike
    /// `board_strokes`, because it is what `written_work` asks: clearing the
    /// board between steps is how a whiteboard is used, and work the
    /// candidate drew and then wiped is still work they did.
    pub board_drawn: bool,
    pub last_board_at_ms: Option<u64>,
    /// `read_board` asking the room loop to put the latest board in front of
    /// the model again. A tool response carries JSON and cannot carry an
    /// image, so what the tool can do is ask, the same way `end_requested`
    /// asks for the interview to be closed.
    pub board_resend_requested: bool,
    pub transcript: Vec<String>,
    /// Local delivery evidence; raw transcript text retains recognition and
    /// independence provenance even when queued output is cancelled.
    pub interviewer_delivery: InterviewerDelivery,
    /// Observation-only flags on delivered interviewer turns.
    pub turn_monitor: turn_monitor::TurnMonitor,
    pub last_test_run: Option<serde_json::Value>,
    /// Submitted source belonging to the displayed report, including runs
    /// that earned no Test credit. Missing submission leaves provenance
    /// unknown.
    pub last_test_run_code: Option<TestedCode>,
    pub test_runs: u32,
    /// The language and code of the latest run that executed cases against
    /// code the candidate wrote, as the browser submitted it to the runner.
    /// Test is judged against this snapshot rather than a flag, so a run of an
    /// early stub, or of another language's buffer, does not vouch for code
    /// written after it.
    pub tested_code: Option<TestedCode>,
    /// Whether every case passed in the run that owns `tested_code`. Later
    /// outages, empty runs or uncredited submissions may replace the displayed
    /// test report without changing this execution's outcome.
    pub tested_passed: Option<bool>,
    /// What the complexity analysis last recorded describes, so a later run is
    /// judged against the solution that analysis described rather than against
    /// whatever ran before it.
    pub analysis: Option<Analysis>,
    /// The language whose latest run said the platform could not run tests at
    /// all: the judge is missing or the execution service could not start a
    /// run. A trace of the written code in that language can complete Test
    /// while it is unavailable; switching to a language whose runner works
    /// does not inherit the exception.
    pub runner_unavailable: Option<String>,
    pub hints_used: u32,
    pub volunteered_hints: u32,
    /// Notes sent about heard interviewer turns the help grade read as strong
    /// help with no hint recorded around them. Logged only.
    pub detected_hints: u32,
    /// The note owed to the interviewer about the latest such turn, until it is
    /// sent, the turn is recorded, or it goes stale.
    pub pending_turn_note: Option<TurnNote>,
    /// The line of the latest coding question the candidate's reply left
    /// open, owed one private note allowing a narrower re-ask, until it is
    /// sent or goes stale; and whether one was sent, which is once a session.
    pub pending_reask: Option<usize>,
    pub reasked: bool,
    /// The interviewer line whose early goodbye was answered: one a session.
    pub early_close_answered: Option<usize>,
    /// The latest revision a `review_opportunity:` line named, so each is
    /// named once.
    pub review_opportunity_logged: u64,
    /// Served one rung per request by `record_hint`, never held in the live
    /// prompt: a model holding all three leads with the third, undetected.
    pub hint_ladder: &'static [&'static str],
    /// The problem's input limits and guarantees, served by
    /// `read_constraints` when the candidate asks, never held in the live
    /// prompt: a model holding the figures cited them unasked in four played
    /// runs, whatever the prompt said.
    pub constraints: &'static [&'static str],
    /// The clarifications the bank marks as stating a limit, served by
    /// `read_constraints` beside `constraints`.
    pub limit_clarifications: Vec<(&'static str, &'static str)>,
    pub hint_rungs_given: usize,
    pub hint_attempt: HintAttempt,
    /// The variant's follow-ups: the first released by an early passing run,
    /// all by the evidence call that completes the coding round; see
    /// `released_follow_ups` and `early_follow_up_due`.
    pub follow_ups: &'static [&'static str],
    /// The first follow-up was released early, by a reacted run that passed on
    /// the code on screen before the coding round completed. Set once.
    pub early_follow_up: bool,
    pub integrity_events: Vec<serde_json::Value>,
    /// The chain cursor, held apart from the evidence above.
    ///
    /// Verification is the producer's contract and eviction is this process's
    /// housekeeping, and they used to share one vector. Dropping an event to
    /// stay under `MAX_INTEGRITY_EVENTS` therefore moved the sequence the next
    /// event had to match, so the chain died on the retention policy rather
    /// than on anything the browser did.
    pub integrity_chain: Option<(u64, String)>,
    /// The ends of the heartbeat run, kept out of the evidence above.
    ///
    /// A heartbeat is the only periodic record of analyzer state, so it is not
    /// disposable, but one arrives every five seconds and evidence does not.
    /// Sharing one capped vector meant either heartbeats crowded the evidence
    /// out or the eviction had to keep pushing them back out again. Two samples
    /// say what the whole run said: what the devices and the analyzer looked
    /// like when the interview started, and when it ended.
    ///
    /// Two fields rather than a pair, so that one heartbeat is one `Some` and
    /// nobody has to ask whether the two ends are the same event.
    pub integrity_first_heartbeat: Option<serde_json::Value>,
    pub integrity_last_heartbeat: Option<serde_json::Value>,
    /// Whether the interviewer owes this candidate a cold-restart briefing.
    ///
    /// Set when a cold briefing failed to send, so the socket that replaces
    /// this one gives it. A socket resumed from the cold one inherits the debt,
    /// since its memory starts from that cold session.
    pub needs_cold_brief: bool,
    /// A replacement socket took over from a session that owed a reply while
    /// a thinking hold kept the interviewer quiet. The reply cannot be asked
    /// for then, since it would be discarded; ending the hold asks for it.
    /// Hold the raw event, not its formatted request, so recovery cannot nest
    /// briefings. Some(None) owes a reply without a known event; None owes no
    /// reply.
    pub owed_reply_on_resume: Option<Option<String>>,
    /// Observations a reviewer recorded in the pauses, while the interview was
    /// still running. Held apart from `framework_evidence`, which is the
    /// interviewer's own bookkeeping about which phase happened: these are the
    /// reading of it, and only the final report consumes them.
    pub interim_notes: Vec<String>,
    /// How many transcript lines an idle-window reviewer has already been
    /// shown. The window it gets is everything after this, so a pause that
    /// arrives with nothing new said costs no call at all.
    pub interim_transcript_lines: usize,
    /// How many transcript lines the phase judge has been shown, and the
    /// editor it last read; a call is due only when one of them moved. See
    /// `phase_judge_due`.
    pub judged_transcript_lines: usize,
    pub judged_last_turn: String,
    /// Where the transcript the judge was last shown began, so a behavioral
    /// round found to open earlier is read again from there.
    pub judged_round_from: usize,
    pub judged_code: String,
    pub judged_language: String,
    /// What the judgment in flight was asked for, so a call that fails opens
    /// again only what it read: an editor-only call that failed is retried as
    /// one, at the editor's pace and against its cap, not as a speech call.
    pub judged_for: PhaseJudgeDue,
    /// Whether Algorithm was open when the latest judgment was sent, which is
    /// when the judge was shown the problem's probes: read when it comes back,
    /// since the interviewer may have recorded Algorithm meanwhile.
    pub judged_algorithm_open: bool,
    /// Whether the phase judge found the candidate declining the behavioral
    /// question. The steps of that probe stay unassessed rather than skipped
    /// at the end, which in a session without the evidence tool the platform
    /// writes on the interviewer's behalf.
    pub star_declined: bool,
    /// The editor the last idle-window review was sent. A review whose code
    /// has not changed since says so instead of sending up to four kilobytes
    /// a note on record already read; like the transcript cursor, it moves
    /// when the call goes out.
    pub interim_code: String,
    /// The earlier steps an evidence reply has already named as open, so each
    /// is named once; see `unrecorded_earlier_phases`. A reminder written into
    /// a reply waits in `earlier_steps_pending` until that reply is delivered,
    /// so one that never reaches the model does not use up the naming; see
    /// `settle_earlier_steps`.
    pub earlier_steps_named: Vec<&'static str>,
    pub earlier_steps_pending: Vec<&'static str>,
    /// The buffer the Live model was last shown, whole or around a change: by a
    /// watch prompt, a test reaction, `read_editor`, a requested hint or a
    /// cold-restart briefing. The next watch prompt or test reaction shows the
    /// change since this, and says the editor is unchanged when there is none,
    /// rather than sending code the model holds or telling it to read the
    /// editor again. Runtime-only, like the recovery baselines above.
    pub code_shown: String,
    /// The interviewer said the session is over. Read by the room loop, which
    /// ends the interview through the same packet the browser sends, so this is
    /// a request and not the end itself; `ended` is the end itself.
    pub end_requested: bool,
    pub ended: bool,
    /// The Live session's explicit compression window, if it has one: the one
    /// case in which older dialogue can leave the model's context, so tool
    /// answers then carry the pending utterance and the room watches for cuts.
    /// Held here alone, so the checkpoint and the tool answers cannot disagree
    /// about whether compression is on.
    pub context_compression: Option<crate::config::GeminiContextCompression>,
    /// Whether the next input could be the one the provider cuts the context
    /// on, as the room last measured it. Under compression the continuity a
    /// cut needs rides beside every input, and stays in the context billed
    /// again each turn, so it is attached only while this holds. True until
    /// something has been measured.
    pub context_cut_plausible: bool,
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
            constraints: variant.constraints,
            limit_clarifications: variant
                .limit_clarifications
                .iter()
                .filter_map(|at| variant.clarifications.get(*at).copied())
                .collect(),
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

impl RuntimeState {
    /// What `read_constraints` answers: the limits and guarantees, then each
    /// clarification that states a limit.
    pub fn constraints_answer(&self) -> String {
        let mut answer = self.constraints.join("; ");
        for (question, reply) in &self.limit_clarifications {
            answer.push_str(&format!("\nAsked: {question} Answer: {reply}"));
        }
        answer
    }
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
            constraints: &[],
            limit_clarifications: Vec::new(),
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

impl InterviewerDelivery {
    /// Whether audio queued for `line` is still to play at `now`.
    pub(crate) fn is_playing(&self, line: usize, now: std::time::Instant) -> bool {
        self.queued.get(&line).is_some_and(|end| *end > now)
    }
}

/// Which of the variant's follow-ups the interviewer was handed, so the report
/// judges only those: a follow-up it never held cannot have been raised.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FollowUpRelease {
    Withheld,
    /// The first alone, by an early passing run.
    First,
    /// The whole list, once the coding round completed.
    All,
}

impl FollowUpRelease {
    /// The follow-ups of `listed` that were handed over: always a prefix.
    pub fn released<'a>(self, listed: &'a [&'a str]) -> &'a [&'a str] {
        let count = match self {
            Self::Withheld => 0,
            Self::First => listed.len().min(1),
            Self::All => listed.len(),
        };
        &listed[..count]
    }
}

impl RuntimeState {
    /// The first follow-up a credited run that passed on the exact code on
    /// screen would release, if none was released yet. A whiteboard has no
    /// runner, so editor packets sent there release nothing.
    pub(crate) fn early_follow_up_due(&self, credited_pass: bool) -> Option<&'static str> {
        let due = credited_pass
            && self.follow_up_release() == FollowUpRelease::Withheld
            && !self.interview_mode.is_whiteboard()
            && super::tested_code_is_exact(self);
        self.follow_ups.first().copied().filter(|_| due)
    }

    /// Which follow-ups the interviewer holds now: all once the coding round
    /// completed, else the first if an early pass released it.
    pub fn follow_up_release(&self) -> FollowUpRelease {
        if super::coding_round_complete(self) {
            FollowUpRelease::All
        } else if self.early_follow_up {
            FollowUpRelease::First
        } else {
            FollowUpRelease::Withheld
        }
    }
}
