//! What the browser sends: one decoded data packet at a time, from the hold
//! the Thinking button takes to the ending an `end_interview` control writes
//! the report from. The other two sources the loop drains are elsewhere,
//! `handle_gemini_event` in `session` and `handle_media_event` in `media`.
//!
//! Like `session`, this borrows `GeminiEventContext` for the length of one
//! packet and hands it straight back, and names the loop's own items through
//! `super` for that one handover.

use crate::livekit::{
    AGENT_STATE_LISTENING, CandidateMedia, ControlFlow, Duration, Floor, GeminiEventContext,
    GeminiLiveSession, Instant, InterviewContext, ModelInputKind, PHASE_JUDGE_SETTLE, RoomLink,
    RuntimeActivity, RuntimeState, TOPIC_CONTROL, TRANSCRIPT_FLUSH_LIMIT, TestRunLine, TurnCause,
    TurnProbes, apply_data_event_at, close_turns, defers_round_transition, floor,
    freeze_assessment, generate_report_bounded, latency, log_clock, prompt_line, publish_control,
    record_event_prompt, report, send_model_context, send_model_text, send_wrap_up_and_wait,
    session, set_agent_state, settle_phase_judge, settles_phase_judge, should_send_wrap_up,
    spawn_phase_judge, thinking_transcript_grace,
};

/// The candidate chose Thinking at `at`. Ending the audio stream makes Gemini
/// transcribe what came before the click now, inside the window
/// `ignore_input_before_hold` opens, rather than a silence window later; in a
/// measured session the transcript followed the stream end by about 0.3s. The
/// reply Gemini starts for it is dropped by the hold.
pub(in crate::livekit) async fn begin_button_hold(
    gemini: &mut GeminiLiveSession,
    media: &mut CandidateMedia,
    activity: &mut RuntimeActivity,
    probes: &mut TurnProbes,
    at: Instant,
    grace: Duration,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    activity.clear_candidate_voice_activity();
    activity.ignore_input_before_hold(at, grace);
    probes.latency.close(latency::Boundary::Held, at);
    media.flush_audio(gemini).await?;
    gemini.end_audio_turn().await
}

/// Told to the model when a Thinking click cuts off a reply it was giving.
pub(in crate::livekit) const THINKING_CUT_OFF: &str = "[SYSTEM EVENT] The candidate is thinking and has kept the floor. Any reply interrupted by this hold was not heard in full. Stay silent until they speak again or yield the turn.";

/// What a control packet's thinking outcome leaves for the room to do.
#[derive(Debug, Default, PartialEq, Eq)]
pub(in crate::livekit) struct HoldEffects {
    /// Jim was cut off: his turn has to be closed and his state shown as
    /// listening.
    pub(in crate::livekit) cut_off: bool,
    /// Finalizing the candidate's turn failed and its reply is marked owed,
    /// so nothing more is sent for this packet.
    pub(in crate::livekit) abandoned: bool,
}

/// The room-free half of a control packet's thinking outcome: the socket
/// writes and the activity bookkeeping, split from `handle_data_packet` so a
/// fake socket can drive it. `reply` is the prompt the packet asks for, and
/// comes back `None` when this has already delivered it as context.
///
/// A new hold ends the audio stream and cuts off a reply in progress. Ending
/// a hold with something to say, or yielding, finalizes the candidate's turn:
/// buffered audio goes, then the stream ends so Gemini answers without waiting
/// out its silence window. A candidate turn still open takes the prompt as
/// context instead, since a realtime prompt would answer before the
/// candidate's own words.
pub(in crate::livekit) async fn settle_hold(
    context: &mut GeminiEventContext<'_>,
    result: &crate::agent::DataEventResult,
    reply: &mut Option<String>,
    at: Instant,
    grace: Duration,
) -> HoldEffects {
    let mut effects = HoldEffects::default();
    if result.thinking_changed == Some(true) {
        if let Err(error) = begin_button_hold(
            context.gemini,
            context.media,
            context.activity,
            context.probes,
            at,
            grace,
        )
        .await
        {
            eprintln!(
                "Gemini audio stream end failed ({error}); waiting for the close to be reported"
            );
        }
        let had_floor = context.activity.floor != Floor::Listening;
        session::cut_off_for_hold(
            context.state,
            context.activity,
            context.probes,
            context.output_audio,
        );
        if had_floor {
            // Owed until a prompt that carries it is sent: the note below can
            // fail to send, and a resumed socket keeps the partial reply.
            context.state.thinking_unheard_reply = true;
            effects.cut_off = true;
            if let Err(error) = send_model_context(
                context.gemini,
                context.state,
                ModelInputKind::Turn,
                THINKING_CUT_OFF,
                None,
            )
            .await
            {
                eprintln!(
                    "Gemini thinking context failed ({error}); waiting for the close to be reported"
                );
            }
        }
    }
    if result.thinking_changed == Some(false) {
        context.activity.resume_reply_wait(at);
    }
    let release = result.thinking_changed == Some(false) && reply.is_some();
    if !(result.yield_turn || release) {
        return effects;
    }
    if release {
        tell_run_after_hold(context.gemini, context.state).await;
    }
    context.activity.clear_candidate_voice_activity();
    if result.yield_turn {
        context.probes.latency.yielded(at);
    }
    let finalize_prompt = reply.clone();
    let finalize = async {
        context.media.flush_audio(context.gemini).await?;
        if context.turns.candidate_is_open()
            && let Some(prompt) = reply.as_deref()
        {
            context.probes.latency.recovery_prompt(at);
            send_model_context(
                context.gemini,
                context.state,
                ModelInputKind::Turn,
                prompt,
                None,
            )
            .await?;
            context.activity.defer_thinking_reply(prompt);
            if !context.activity.socket.discarding_output {
                context.activity.arm_thinking_reply_fallback(at, prompt);
            }
            *reply = None;
            context.state.clear_thinking_debt();
        }
        context.gemini.end_audio_turn().await
    }
    .await;
    if let Err(error) = finalize {
        eprintln!(
            "Gemini turn finalization failed ({error}); waiting for the close to be reported"
        );
        session::mark_recovery_prompted(
            context.activity,
            context.probes,
            at,
            finalize_prompt.as_deref(),
        );
        effects.abandoned = true;
    }
    effects
}

/// Ends the interview by handing the loop the packet the browser would send.
///
/// Three routes reach the same ending now -- the candidate's own button, the
/// server-side deadline, and the interviewer's `end_interview` tool -- and the
/// last two arrive at the first one's path rather than at a copy of it, because
/// that is where the wrap-up, the report and the teardown are, and where they
/// are already tested. The result is always `Break` and the report has been
/// published by the time this returns, so there is nothing for a caller to do
/// but stop -- which holds because both callers check `ended` first. Called on
/// an interview that has already ended it would return having published
/// nothing, and the caller would stop just the same.
pub(in crate::livekit) async fn end_through_control(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    reason: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let _ = handle_data_packet(
        room,
        context,
        interview,
        TOPIC_CONTROL,
        &serde_json::json!({ "type": "end_interview", "reason": reason }),
        false,
    )
    .await?;
    Ok(())
}

/// The interview reached the deadline the server holds for it.
pub(in crate::livekit) async fn on_hard_deadline(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
) -> Result<ControlFlow<()>, Box<dyn std::error::Error + Send + Sync>> {
    eprintln!(
        "interview reached its server-side deadline: room={} duration={}min",
        interview.boot.room_name, interview.boot.duration_min
    );

    end_through_control(room, context, interview, "time_up").await?;
    // `end_through_control` has already published the report and left the room.
    Ok(ControlFlow::Break(()))
}

/// Applies one decoded data packet. `Break` means the interview is over and the
/// report has been published.
pub(in crate::livekit) async fn handle_data_packet(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    topic: &str,
    payload: &serde_json::Value,
    received: bool,
) -> Result<ControlFlow<()>, Box<dyn std::error::Error + Send + Sync>> {
    if settles_phase_judge(context.state, topic, payload) {
        settle_phase_judge(context, interview).await;
    }
    if park_round_transition(context, interview, topic, payload, received) {
        return Ok(ControlFlow::Continue(()));
    }
    apply_data_packet(room, context, interview, topic, payload, received).await
}

pub(in crate::livekit) fn park_round_transition(
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    topic: &str,
    payload: &serde_json::Value,
    received: bool,
) -> bool {
    let judge_running = context.activity.phase_judge.is_running();
    if defers_round_transition(context.state, judge_running, topic, payload)
        && (judge_running || context.activity.reserve_phase_judge(Instant::now()))
    {
        if !judge_running {
            let judgment = spawn_phase_judge(context.state, interview);
            context.activity.phase_judge.start(judgment);
        }
        context.activity.hold_round_transition(
            payload,
            received,
            Instant::now(),
            PHASE_JUDGE_SETTLE,
        );
        return true;
    }
    false
}

/// Transport is owned by recovery while these effects are reduced. Keep the
/// current obligation without constructing a send against the placeholder.
pub(in crate::livekit) fn reduce_recovery_packet(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    topic: &str,
    payload: &serde_json::Value,
) -> crate::agent::DataEventResult {
    let at = Instant::now();
    let was_requested = context.state.thinking_hold.is_requested();
    let result = reduce_data_packet(
        context.state,
        context.activity,
        context.probes,
        topic,
        payload,
        true,
        crate::current_epoch_millis(),
    );
    context.activity.stamp_packet_effects(&result, at);
    context
        .activity
        .settle_thinking_request(was_requested, context.state, &result);
    let summary = context
        .probes
        .turn_timing
        .finish_thinking_change(at, result.thinking_changed);
    session::log_timing(room, context, summary, &mut std::io::stderr().lock());
    if result.thinking_changed == Some(true) {
        if context.activity.reply_unfinished() {
            let prompt = context.activity.prompt_text.clone();
            context.state.hold_owed_reply(prompt.as_deref());
        }
        let had_floor = context.activity.floor != Floor::Listening;
        context.activity.clear_candidate_voice_activity();
        context
            .activity
            .ignore_input_before_hold(at, thinking_transcript_grace(interview.boot.silence_ms));
        context.probes.latency.close(latency::Boundary::Held, at);
        session::cut_off_for_hold(
            context.state,
            context.activity,
            context.probes,
            context.output_audio,
        );
        context.state.thinking_unheard_reply |= had_floor;
        close_turns(room, context);
        set_agent_state(room, context.agent_state, AGENT_STATE_LISTENING);
    } else if result.thinking_changed == Some(false) {
        context.activity.resume_reply_wait(at);
    }
    if result.yield_turn {
        context.activity.clear_candidate_voice_activity();
        context.probes.latency.yielded(at);
    }
    if let Some(prompt) = result.generate_reply.as_deref() {
        session::mark_recovery_prompted(context.activity, context.probes, at, Some(prompt));
    }
    if let Some(judged) = test_run_line(
        topic,
        context.state,
        &result,
        result.generate_reply.is_some(),
    ) {
        eprintln!(
            "tests: at={} {judged} room={}",
            log_clock(context.state),
            room.name()
        );
    }
    result
}

pub(in crate::livekit) fn reduce_data_packet(
    state: &mut RuntimeState,
    activity: &mut RuntimeActivity,
    probes: &mut TurnProbes,
    topic: &str,
    payload: &serde_json::Value,
    received: bool,
    receipt_timestamp_ms: u64,
) -> crate::agent::DataEventResult {
    let reduction_started = Instant::now();
    let was_ended = state.ended;
    let code_revision_before = state.evidence_ledger.code.revision;
    let test_runs_before = state.test_runs;
    let result = if received {
        apply_data_event_at(
            state,
            topic,
            payload,
            activity.test_reaction_age_secs(),
            receipt_timestamp_ms,
        )
    } else {
        crate::agent::apply_server_event_at(
            state,
            topic,
            payload,
            activity.test_reaction_age_secs(),
            receipt_timestamp_ms,
        )
    };
    if !was_ended && state.ended {
        probes.latency.closing(reduction_started, Instant::now());
    }
    activity.observe_candidate_work(state, code_revision_before, test_runs_before);
    result
}

/// Applies a packet after any judgment wait has been settled. Released round
/// transitions enter here so new speech or a slow judge cannot renew the hold.
pub(in crate::livekit) async fn apply_data_packet(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    topic: &str,
    payload: &serde_json::Value,
    received: bool,
) -> Result<ControlFlow<()>, Box<dyn std::error::Error + Send + Sync>> {
    // One reading per packet, shared by every entry the packet produces.
    let receipt_timestamp_ms = crate::current_epoch_millis();
    let packet_at = Instant::now();
    let was_requested = context.state.thinking_hold.is_requested();
    let released_before = context.state.early_follow_up;
    let mut result = reduce_data_packet(
        context.state,
        context.activity,
        context.probes,
        topic,
        payload,
        received,
        receipt_timestamp_ms,
    );
    context
        .activity
        .stamp_packet_effects(&result, Instant::now());
    context
        .activity
        .settle_thinking_request(was_requested, context.state, &result);

    // Before the reply goes to the model, so a tick the packet earned reaches
    // the page without waiting on that write.
    session::flush_framework_progress(room, context.state).await;
    let mut reply = result.generate_reply.take();
    let summary = context
        .probes
        .turn_timing
        .finish_thinking_change(Instant::now(), result.thinking_changed);
    session::log_timing(room, context, summary, &mut std::io::stderr().lock());
    let grace = thinking_transcript_grace(interview.boot.silence_ms);
    if result.thinking_changed == Some(true) {
        session::observe_floor(
            room.name(),
            context.activity,
            context.probes,
            context.state,
            floor::Event::Reset,
        );
    }
    // Before any reply this packet asks for, which would answer without it.
    tell_unreacted_run(context.gemini, context.state, context.activity, packet_at).await;
    let effects = settle_hold(context, &result, &mut reply, packet_at, grace).await;
    if effects.cut_off {
        close_turns(room, context);
        set_agent_state(room, context.agent_state, AGENT_STATE_LISTENING);
    }

    // The reply is already marked owed. Everything else the packet changed
    // still has to reach the page: a round it started cannot be started again.
    let mut owed = effects.abandoned;
    if effects.abandoned {
        reply = None;
    }

    // Whether what this packet asked the model to read reached it, which is
    // what settles a reminder of open earlier steps written into it.
    let mut delivered = false;
    if let Some(held) = result.held_context.take() {
        let held = crate::agent::with_timer(context.state, held);
        match send_model_context(
            context.gemini,
            context.state,
            ModelInputKind::Turn,
            &held,
            None,
        )
        .await
        {
            Ok(()) => delivered = true,
            Err(error) => eprintln!(
                "Gemini held context failed ({error}); waiting for the close to be reported"
            ),
        }
    }
    if let Some(status) = result.round_changed {
        publish_control(room, &behavioral_round_notice(status), "the round state").await;
    }

    // Every result the browser reports, reacted to or not: one inside the
    // reaction cooldown updates the record without Jim saying anything, and a
    // later prompt that describes it is otherwise unexplained.
    if let Some(judged) = test_run_line(topic, context.state, &result, reply.is_some()) {
        eprintln!(
            "tests: at={} {judged} room={}",
            log_clock(context.state),
            interview.boot.room_name
        );
    }
    if let Some(prompt) = reply {
        // Not `?`: a failed write here ended the interview with no report, and
        // the socket it failed on is replaced when the close is reported.
        let sent = send_model_text(
            context.gemini,
            context.state,
            ModelInputKind::Turn,
            TurnCause::Turn,
            &prompt,
        )
        .await;
        match record_event_prompt(
            context.activity,
            context.probes,
            &prompt,
            sent,
            Instant::now(),
        ) {
            Ok(()) => {
                delivered = true;
                if result.carries_thinking_debt {
                    context.state.clear_thinking_debt();
                }

                // Which data event made Jim speak, against the progress it was
                // sent with, so a transcript that repeats a step can be matched
                // to the prompt that asked for it. After the send, so it
                // records a prompt that reached the socket.
                eprintln!(
                    "{}",
                    prompt_line(
                        context.state,
                        context.activity,
                        &format!("topic={topic}"),
                        interview.boot.room_name,
                    )
                );
            }
            Err(error) => {
                // The debt the prompt carried is still in the state, unpaid,
                // for the next socket.
                if owes_failed_reply(&result) {
                    owed = true;
                    session::mark_asked(context.activity, context.probes, Instant::now(), &prompt);
                }
                eprintln!(
                    "Gemini reply request failed ({error}); waiting for the close to be reported"
                );
            }
        }
    }
    context.state.settle_earlier_steps(delivered);
    settle_early_follow_up(context.state, released_before, delivered || owed);
    let Some(reason) = result.finish_interview else {
        return Ok(ControlFlow::Continue(()));
    };
    finish_interview(room, context, interview, reason).await
}

/// Tells the model about a run the reaction cooldown kept quiet. Context cuts
/// off a reply being generated, so it waits for a quiet socket or candidate
/// speech, which has already stopped that reply. A failed write is retried.
pub(in crate::livekit) async fn tell_unreacted_run(
    gemini: &mut GeminiLiveSession,
    state: &mut RuntimeState,
    activity: &RuntimeActivity,
    now: Instant,
) {
    let replying = gemini.busy() || activity.reply_unfinished();
    if !replying || activity.incoming_speech_active(now) {
        tell_run_after_hold(gemini, state).await;
    }
}

/// The same with nothing to wait for: ahead of the reply that ends a hold.
/// Nobody hears what was being generated when the hold began, but the socket
/// can count as busy with it long after.
async fn tell_run_after_hold(gemini: &mut GeminiLiveSession, state: &mut RuntimeState) {
    if let Some(text) = crate::agent::unreacted_test_run(state) {
        if let Err(error) = session::send_plain_context(gemini, state, &text).await {
            eprintln!("Gemini test run context failed ({error}); waiting for the close");
            return;
        }
        state.note_test_run_told();
        state.code_shown.clone_from(&state.code);
    }
}

/// The check-in a hold that ran out asks for, once the run it kept is told.
pub(in crate::livekit) async fn prepare_check_in(
    gemini: &mut GeminiLiveSession,
    state: &mut RuntimeState,
) -> String {
    tell_run_after_hold(gemini, state).await;
    crate::agent::with_timer(state, crate::agent::thinking_check_in(state))
}

async fn finish_interview(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    reason: String,
) -> Result<ControlFlow<()>, Box<dyn std::error::Error + Send + Sync>> {
    if let Some(slot) = interview.slot {
        slot.assessment_finished();
    }

    session::flush_thinking_notice(room, context.state).await;

    // The assessment ends here, before the goodbye: the reducer has closed the
    // unasked steps of a round that never opened, and the turns still open are
    // the candidate's last words. The report is written from this point while
    // the farewell plays, so the candidate waits for the longer of the two
    // rather than for both. The farewell stays out of what is assessed: all it
    // can add is the skips a started behavioral round leaves to it, and the
    // report scores those steps as unassessed with or without them.
    //
    // Nothing between here and `publish_with_recovery` propagates an error. The
    // turns go out as a LiveKit text stream and the report as a data packet, so
    // the one failing says nothing about the other, and a final segment the
    // panel never saw is cosmetic where a missing report is not.
    let assessment = finish_assessment(room, context, interview).await;
    let report_boards = assessment.report_boards();
    let mut recovery_events = interview.events.lock().await;
    let api_key = &**interview.keys;
    let farewell = async {
        // The goodbye is the only part of the ending that needs the Live
        // socket. The report is written over HTTP from what this process
        // already holds, so a socket that died under the goodbye costs the
        // goodbye and nothing else; propagating here dropped the report call
        // and left the candidate waiting on a report nobody was writing.
        if should_send_wrap_up(&reason)
            && let Err(error) = send_wrap_up_and_wait(room, context, &reason).await
        {
            eprintln!("wrap-up failed ({error}); writing the report without it");
        }

        // The goodbye is the last turn there will be. Closing here keeps the
        // panel from leaving it rendered as still-in-progress for the rest of
        // the page's life, and costs one publish.
        close_turns(room, context);

        // Every turn is closed now, with or without a goodbye: what the monitor
        // still holds and the candidate heard is settled here.
        crate::agent::turn_monitor::observe_and_log(context.state, &[]);
        context.transcripts.flush(TRANSCRIPT_FLUSH_LIMIT).await;
    };
    let generation = async {
        tokio::join!(
            generate_report_bounded(
                interview.boot,
                &assessment.prompt,
                &report_boards,
                (assessment.rounds(), assessment.drawing_received()),
                api_key,
                crate::gemini::GENERATION_SEED,
                &assessment.refused,
            ),
            farewell
        )
    };

    // The candidate can give up on the report while it is being written. This
    // handler is the only thing reading the room until it returns, so the wait
    // is raced against a `skip_report` packet. `biased` so a skip that arrives
    // with the report loses nothing: the report is then discarded rather than
    // published. Dropping `generation` stops the wait on the model; a request
    // already on the wire still finishes server-side, and its answer is never
    // read.
    let outcome = tokio::select! {
        biased;
        () = report::wait_for_skip(&mut recovery_events, interview.candidate_identity) => None,
        done = generation => Some(done),
    };

    // A line still playing when the farewell ended has played out by now,
    // unless what is dropped next cuts it.
    crate::agent::turn_monitor::observe_and_log(context.state, &[]);
    context.streams.audio = None;
    context.streams.video = None;
    context.media.drop_unsent_audio();
    let Some((generated, ())) = outcome else {
        eprintln!(
            "candidate skipped the report; discarding it room={}",
            interview.boot.room_name
        );
        // A stalled ACK must not delay Gemini shutdown indefinitely.
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            publish_control(
                room,
                &report::skip_report_ack(),
                "skip report acknowledgement",
            ),
        )
        .await;
        if let Err(error) = context.gemini.shutdown().await {
            eprintln!("Gemini close failed ({error}); leaving anyway");
        }
        room.leave().await;
        return Ok(ControlFlow::Break(()));
    };
    let close_live = async {
        if let Err(error) = context.gemini.shutdown().await {
            eprintln!("Gemini close failed ({error}); leaving anyway");
        }
    };
    report::publish_with_recovery(
        report::ReportRecovery {
            boot: interview.boot,
            assessment,
            reason: &reason,
            keys: api_key,
            candidate: interview.candidate_identity,
        },
        generated,
        &mut recovery_events,
        room.connected(),
        close_live,
    )
    .await?;

    // Every report went out through a receipt wait, so leaving now drops
    // nothing the candidate has not acknowledged or stopped listening for.
    room.leave().await;
    Ok(ControlFlow::Break(()))
}

pub(in crate::livekit) async fn finish_assessment(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
) -> report::FrozenAssessment {
    session::preserve_startup_speech(room, context);
    close_turns(room, context);
    context.transcripts.flush(TRANSCRIPT_FLUSH_LIMIT).await;

    // The board the browser sent just before ending can still be on its way;
    // see `BOARD_FINAL_WAIT`. Copied out rather than borrowed: the farewell
    // holds the context, board and all, while the report call runs beside it,
    // and a regeneration grades the same boards. Phase checkpoints preserve
    // work the candidate cleared before the final board.
    context.board.settle_for_report(context.state).await;

    // A review that came back since the last watch tick is a pause already paid
    // for, and no tick runs after this one.
    context.activity.collect_interim_review(context.state).await;
    freeze_assessment(
        interview.boot,
        context.state,
        interview.elapsed_min(),
        context.board.report_boards(),
    )
}

/// The `tests:` log line for a packet, which only a test-results packet has:
/// every one is logged, reacted to or not, since one inside the reaction
/// cooldown updates the record without the interviewer saying anything.
pub(in crate::livekit) fn test_run_line<'a>(
    topic: &str,
    state: &'a RuntimeState,
    result: &crate::agent::DataEventResult,
    reacted: bool,
) -> Option<TestRunLine<'a>> {
    (topic == crate::runtime::TOPIC_TEST_RESULTS).then(|| TestRunLine {
        run: state.last_test_run.as_ref(),
        note: result.test_run,
        credited_run_is_current: crate::agent::tested_code_is_current(state),
        reacted,
        ended: state.ended,
    })
}

/// Takes back a first follow-up this packet released when what carried it
/// never reached the model and no replacement owes it: a later passing run
/// may offer it again, and the report does not judge a follow-up the
/// interviewer never held. One the replacement owes is kept, since the owed
/// prompt carries it.
fn settle_early_follow_up(
    state: &mut crate::agent::RuntimeState,
    released_before: bool,
    reached: bool,
) {
    if !released_before && !reached {
        state.early_follow_up = false;
    }
}

/// Whether a reply this packet asked for, and that failed to send, is still
/// owed. Only one that carried a thinking hold's debt is: the debt stays in
/// the state for the next socket.
pub(in crate::livekit) fn owes_failed_reply(result: &crate::agent::DataEventResult) -> bool {
    result.carries_thinking_debt
}

/// What tells the page the behavioral round moved to `status`.
pub(in crate::livekit) fn behavioral_round_notice(status: &str) -> serde_json::Value {
    serde_json::json!({"type": "round_state", "round": "behavioral", "status": status})
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/startup/packets.rs"]
mod tests;
