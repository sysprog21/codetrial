use super::*;
use crate::agent::turn_monitor::MonitorFlag;
use crate::livekit::tests::startup::room_context;

/// One watch tick's worth of the room loop around a Gemini socket that
/// accepts what it is sent, with report keys all out on quota, so a side call
/// the tick starts fails at once instead of reaching the network. Help grades
/// are on, capped at `MAX_TURN_MONITOR_CALLS`.
pub(in crate::livekit) struct Rig {
    pub(in crate::livekit) turn: TurnState,
    pub(in crate::livekit) output: OutputAudio,
    /// The help grades the room loop would hold beside the turn.
    pub(in crate::livekit) help_grades: help_grade::HelpGrades,
    _queued: tokio::sync::mpsc::Receiver<crate::livekit::media::QueuedOutputFrame>,
    gemini: GeminiLiveSession,
    board: crate::livekit::board::Board,
    media: CandidateMedia,
    config: AgentConfig,
    keys: Arc<GeminiKeys>,
    events: tokio::sync::Mutex<RoomEventReader>,
    _room_events: tokio::sync::mpsc::UnboundedSender<RoomEvent>,
}

impl Rig {
    pub(in crate::livekit) async fn new(state: RuntimeState) -> Self {
        let (gemini, _server) = crate::livekit::tests::fake_socket(None).await;
        let (output, queued) = crate::livekit::tests::test_output_audio();
        let config = crate::config::load_from_pairs([
            ("LIVEKIT_URL", "wss://example.livekit.cloud"),
            ("LIVEKIT_API_KEY", "devkey"),
            ("LIVEKIT_API_SECRET", "devsecret"),
            ("GOOGLE_API_KEY", "side-calls-live-key"),
            ("CODETRIAL_MAX_TURN_MONITOR_CALLS", "12"),
        ])
        .unwrap();
        let keys = Arc::new(GeminiKeys::report_quota_exhausted(&[
            "side-calls-report-a",
            "side-calls-report-b",
        ]));
        let (room_events, events) = tokio::sync::mpsc::unbounded_channel();
        let mut media = CandidateMedia::new();
        media.identity = Some("candidate".into());
        Self {
            turn: crate::livekit::tests::hold_turn(state),
            output,
            help_grades: Default::default(),
            _queued: queued,
            gemini,
            board: crate::livekit::board::Board::new(),
            media,
            config,
            keys,
            events: tokio::sync::Mutex::new(RoomEventReader::from(events)),
            _room_events: room_events,
        }
    }

    /// The side calls the room loop's watch tick starts, at `at`.
    pub(in crate::livekit) async fn tick(&mut self, presence: &CandidatePresence, at: Instant) {
        let boot = crate::runtime::bootstrap(&self.config, "side-calls-test", Some("two-sum"), 45);
        let interview = crate::livekit::tests::fixture_interview(
            &self.config,
            &self.keys,
            &boot,
            &self.events,
            Instant::now(),
        );
        let mut context = room_context!(self);
        start_due_side_calls(&mut context, &mut self.help_grades, interview, at, presence).await;
    }
}

/// What a side call reads off is the provider's words, or nothing when the call
/// fails, whichever kind it is.
#[tokio::test]
async fn a_side_call_answers_with_the_reply_or_with_nothing() {
    use axum::http::StatusCode;
    let reply = serde_json::json!({"candidates": [{"content": {"parts": [{"text": "a note"}]}}]});
    for (status, expected) in [(StatusCode::OK, "a note"), (StatusCode::BAD_REQUEST, "")] {
        let answer = (status, axum::Json(reply.clone()));
        let app =
            axum::Router::new().route("/", axum::routing::post(move || async move { answer }));
        let (url, server) = crate::gemini::tests::serve(app).await;
        for kind in [
            SideCallKind::SideCall,
            SideCallKind::PhaseJudge,
            SideCallKind::HelpGrade,
        ] {
            let keys = GeminiKeys::single("side-call-reply-key");
            assert_eq!(
                side_call(kind, "prompt", &keys, &url, "room").await,
                expected
            );
        }
        server.abort();
    }
}

/// The phase judge starts on a tick only once one is due and none is running.
#[tokio::test]
async fn a_tick_starts_the_phase_judge_only_when_one_is_due() {
    let spoke = || RuntimeState {
        transcript: vec!["Candidate: so I merge the overlapping intervals".to_string()],
        ..RuntimeState::default()
    };
    let idle = || Instant::now() + crate::livekit::turn::PHASE_JUDGE_IDLE;
    let presence = CandidatePresence::default();

    let mut due = Rig::new(spoke()).await;
    due.tick(&presence, idle()).await;
    assert!(due.turn.activity.phase_judge.is_running(), "due");

    // Due again, fresh speech past the cooldown, but the first still runs.
    due.turn
        .state
        .transcript
        .push("Candidate: then I sort them by start first".to_string());
    due.tick(
        &presence,
        idle() + crate::livekit::turn::PHASE_JUDGE_COOLDOWN,
    )
    .await;
    assert_eq!(due.turn.activity.phase_judges, 1, "one running, none more");

    let mut quiet = Rig::new(RuntimeState::default()).await;
    quiet.tick(&presence, idle()).await;
    assert!(
        !quiet.turn.activity.phase_judge.is_running(),
        "nothing said, nothing to judge"
    );
}

/// A coding-only interview whose interviewer said goodbye at line 1 with
/// twenty minutes left, the line heard and flagged by the live monitor.
fn said_goodbye() -> RuntimeState {
    let mut state = RuntimeState {
        interview_loop: crate::agent::InterviewLoop::CodingOnly,
        coding_minutes: 30,
        behavioral_minutes: 0,
        started_at: Instant::now() - Duration::from_mins(10),
        transcript: vec![
            "Candidate: I think that is my final answer.".into(),
            "Interviewer: Great work, thanks for your time today.".into(),
        ],
        ..RuntimeState::default()
    };
    state
        .turn_monitor
        .flags
        .insert(1, vec![MonitorFlag::EarlyClose]);
    state
}

/// Which of the watch prompt's gates is closed for an owed early goodbye.
#[derive(Clone, Copy, Debug)]
enum Gate {
    None,
    /// Open, at the moment the code has just settled.
    Settled,
    Away,
    FloorTaken,
    Speaking,
    Transcribing,
    Typing,
    ReplyOwed,
    Playing,
    Held,
}

/// Ticks once over an owed early goodbye with `gate` closed and every other
/// gate open, and returns the line the correction answered, if it went out.
async fn early_close_with(gate: Gate) -> Option<usize> {
    let mut rig = Rig::new(said_goodbye()).await;
    let now = Instant::now();
    let mut presence = CandidatePresence::default();
    let activity = &mut rig.turn.activity;
    activity.last_code_change = now - Duration::from_mins(1);
    match gate {
        Gate::None => {}
        Gate::Settled => activity.last_code_change = now - crate::livekit::turn::CODE_SETTLE,
        Gate::Away => presence.left(now),
        Gate::FloorTaken => activity.floor = Floor::Speaking,
        Gate::Speaking => activity.candidate_voice_active = true,
        Gate::Transcribing => activity.note_candidate_voice_activity(false, now),
        Gate::Typing => activity.last_code_change = now,
        Gate::ReplyOwed => activity.generating = true,
        Gate::Playing => rig.output.playout_deadline = now + Duration::from_mins(1),
        Gate::Held => {
            rig.turn.state.thinking_hold = crate::agent::ThinkingHold::Held { since: now };
        }
    }
    rig.tick(&presence, now).await;
    rig.turn.state.early_close_answered
}

/// The correction goes out under the watch prompt's own gates and no others:
/// with every gate open it answers the goodbye, and each gate closed alone
/// holds it back.
#[tokio::test]
async fn an_early_goodbye_is_answered_only_with_every_gate_open() {
    assert_eq!(
        early_close_with(Gate::None).await,
        Some(1),
        "every gate open"
    );
    assert_eq!(
        early_close_with(Gate::Settled).await,
        Some(1),
        "just settled"
    );
    for gate in [
        Gate::Away,
        Gate::FloorTaken,
        Gate::Speaking,
        Gate::Transcribing,
        Gate::Typing,
        Gate::ReplyOwed,
        Gate::Playing,
        Gate::Held,
    ] {
        assert_eq!(early_close_with(gate).await, None, "{gate:?}");
    }
}

/// A correction that went out is owed its reply like any prompt, and starts
/// the interjection cooldown that a nudge or a review starts.
#[tokio::test]
async fn an_answered_early_goodbye_starts_the_interjection_cooldown() {
    let mut rig = Rig::new(said_goodbye()).await;
    let now = Instant::now();
    rig.turn.activity.last_code_change = now - Duration::from_mins(1);
    rig.turn.activity.last_interjection = now - Duration::from_mins(5);
    rig.tick(&CandidatePresence::default(), now).await;
    assert_eq!(rig.turn.state.early_close_answered, Some(1));
    assert_eq!(rig.turn.activity.last_interjection, now);
    assert_eq!(rig.turn.activity.prompted_at, Some(now));
    assert_eq!(rig.turn.probes.latency.owed_origin(), Some("prompt"));
}

/// A tick names a reviewable revision once, in the state the watcher reads.
#[tokio::test]
async fn a_tick_names_a_review_opportunity() {
    let mut state = RuntimeState::default();
    state.evidence_ledger.code.substantive_revision = 3;
    state.evidence_ledger.code.parser_observation = Some(crate::agent::CodeObservation::Parsed);
    let mut rig = Rig::new(state).await;
    rig.tick(&CandidatePresence::default(), Instant::now())
        .await;
    assert_eq!(rig.turn.state.review_opportunity_logged, 3);
}

/// The help grade is judged with its own instruction on its own surface, the
/// phase judge with its own, and the interim review is no judgment.
#[test]
fn each_judging_side_call_has_its_own_instruction() {
    let (label, system, surface) = judge_of(SideCallKind::HelpGrade).unwrap();
    assert_eq!(
        (label, system.as_str(), surface),
        ("help grade", help_grade::HELP_GRADE_SYSTEM, "help")
    );
    let (label, system, surface) = judge_of(SideCallKind::PhaseJudge).unwrap();
    assert_eq!(
        (label, system, surface),
        (
            "phase judge",
            crate::agent::phase_judge_system_instruction(),
            "phase"
        )
    );
    assert!(judge_of(SideCallKind::SideCall).is_none());
}

/// A state owing both a help note and a re-ask about Jim's turn at line 2,
/// heard whole, played and checked by the live monitor.
fn owing_notes(hints_used: u32) -> RuntimeState {
    let lines = [
        "Candidate: I am stuck on this.",
        "[SYSTEM EVENT] The candidate has been quiet.",
        "Interviewer: Keep the tallest height from each side as you go.",
        "Candidate: Okay.",
    ];
    let mut state = crate::livekit::side_calls::help_grade::tests::noted(&lines, 2, 0);
    state.pending_reask = Some(2);
    state.hints_used = hints_used;
    state
}

/// One note a tick, the record of help first: a help note written counts the
/// hint and holds the re-ask to the next tick; one dropped, because a hint
/// was recorded since, lets the re-ask out on the same tick.
#[tokio::test]
async fn a_tick_writes_the_help_note_before_the_reask() {
    let presence = CandidatePresence::default();

    let mut written = Rig::new(owing_notes(0)).await;
    written.tick(&presence, Instant::now()).await;
    let state = &written.turn.state;
    assert_eq!(state.detected_hints, 1, "the note counts the hint");
    assert_eq!(state.pending_turn_note, None);
    assert_eq!(state.pending_reask, Some(2), "held to the next tick");
    assert!(!state.reasked);

    let mut dropped = Rig::new(owing_notes(1)).await;
    dropped.tick(&presence, Instant::now()).await;
    let state = &dropped.turn.state;
    assert_eq!(state.detected_hints, 0, "a dropped note counts nothing");
    assert_eq!(state.pending_turn_note, None);
    assert_eq!(state.pending_reask, None);
    assert!(state.reasked, "the re-ask goes out on the same tick");
}

/// No later pause reads this stretch again, so an answer longer than the window
/// keeps its end even when a short line follows it.
#[test]
fn a_pause_review_keeps_the_end_of_a_long_answer_before_a_short_one() {
    let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "google");
    let boot = crate::runtime::bootstrap(&config, "interview-fixed", Some("two-sum"), 45);
    let long = "and then ".repeat(crate::livekit::turn::INTERIM_WINDOW_BYTES / 9);
    let mut state = RuntimeState {
        transcript: vec![
            format!("Candidate: {long}the invariant holds"),
            "Candidate: that is all".to_string(),
        ],
        ..RuntimeState::default()
    };
    let window = take_interim_review_window(&mut state, &boot);
    assert!(window.contains("the invariant holds\nCandidate: that is all"));
}
