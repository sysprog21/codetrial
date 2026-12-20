//! Room-owned transport waits. No mutable interview state crosses into the
//! pending operation; terminal intents run the report only after its cleanup.

// The test module reaches every item of the hub through `use
// crate::livekit::*`.
use crate::livekit::media::Ingress;
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "tests read the hub through crate::livekit::*"
    )
)]
use crate::livekit::*;
use ::livekit::prelude::RemoteTrack;
use std::collections::VecDeque;
use std::future::Future;

pub(in crate::livekit) type Error = Box<dyn std::error::Error + Send + Sync>;

#[derive(Debug)]
pub(in crate::livekit) enum Terminal {
    End {
        topic: String,
        payload: serde_json::Value,
    },
    Deadline,
    Absent,
    RoomClosed,
}

#[cfg(test)]
impl Terminal {
    fn name(&self) -> &'static str {
        match self {
            Self::End { .. } => "End",
            Self::Deadline => "Deadline",
            Self::Absent => "Absent",
            Self::RoomClosed => "RoomClosed",
        }
    }
}

#[derive(Debug)]
pub(in crate::livekit) struct Cancelled;

pub(in crate::livekit) struct Packet {
    topic: Option<String>,
    sender: Option<String>,
    payload: Vec<u8>,
}

/// How many unsent context summaries a recovery keeps, and their total size.
const MAX_HELD_CONTEXTS: usize = 32;
const MAX_HELD_BYTES: usize = 64 * 1024;

/// Puts the interview back on a new Gemini socket, or reports that it cannot
/// be.
///
/// `Break` means the interview is over. Nothing restarts it: the dispatcher
/// spawns one task per room and drops the slot when it returns. It ends through
/// `end_through_control` all the same, so the report is written from the
/// session this process holds. A budget spent on replacements that never
/// answered is a provider outage, and the candidate who sat through it still
/// did the work; leaving with no report handed them a live room and nothing.
///
/// That is why a missing or rejected resumption handle is not the end. Resuming
/// keeps what was said; a cold session keeps only what the system instruction
/// carries, which is the problem, the rubric and the round, plus the editor
/// snapshot handed over below. Losing the conversation is a worse interview.
/// Losing the interviewer is no interview.
///
/// The reason the socket closed came over it and is logged by the reader task.
/// The lines below tie that to the room.
pub(in crate::livekit) async fn replace_gemini_session(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    loops: &mut RoomLoop,
    trigger: Trigger,
    speech_handoff: Option<session::SpeechHandoff>,
) -> Result<ControlFlow<()>, Box<dyn std::error::Error + Send + Sync>> {
    recovery::replace(
        room,
        context,
        interview,
        loops,
        trigger,
        speech_handoff,
        false,
    )
    .await
}

struct Action {
    sequence: u64,
    text: String,
    earlier: Vec<&'static str>,
}

/// A test-only barrier after input preparation and before transport polling.
#[cfg(test)]
pub(in crate::livekit) struct WriteBarrier {
    phase: &'static str,
    entered: std::sync::Arc<tokio::sync::Notify>,
    release: std::sync::Arc<tokio::sync::Notify>,
}

/// A test-only action run in the poll that completes a labelled write, before
/// the driver can observe any later input.
#[cfg(test)]
pub(in crate::livekit) struct AfterWrite {
    phase: &'static str,
    action: Box<dyn FnOnce() + Send>,
}

pub(in crate::livekit) struct Driver<'r, 'c, 'i> {
    room: &'r RoomLink,
    context: &'r mut GeminiEventContext<'c>,
    loops: &'r mut RoomLoop,
    interview: InterviewContext<'i>,
    ingress: Ingress,
    revision: u64,
    terminal: Option<Terminal>,
    held_contexts: VecDeque<String>,
    held_omitted: usize,
    held_omitted_total: usize,
    held_steps: Vec<&'static str>,
    action: Option<Action>,
    last_action_toggle: bool,
    obligation_revision: u64,
    evictions_omitted: usize,
    failed_thinking: Option<bool>,
    failed_framework: Option<Vec<&'static str>>,
    round: Option<&'static str>,
    evictions: VecDeque<String>,
    tick: tokio::time::Interval,
    agent: String,
}

impl<'r, 'c, 'i> Driver<'r, 'c, 'i> {
    pub(in crate::livekit) fn new(
        room: &'r RoomLink,
        context: &'r mut GeminiEventContext<'c>,
        loops: &'r mut RoomLoop,
        interview: InterviewContext<'i>,
    ) -> Self {
        let ingress = std::mem::take(&mut context.streams.recovery_audio);
        Self {
            room,
            context,
            loops,
            interview,
            ingress,
            revision: 0,
            terminal: None,
            held_contexts: VecDeque::new(),
            held_omitted: 0,
            held_omitted_total: 0,
            held_steps: Vec::new(),
            action: None,
            last_action_toggle: false,
            obligation_revision: 0,
            evictions_omitted: 0,
            failed_thinking: None,
            failed_framework: None,
            round: None,
            #[cfg(test)]
            evictions: room.take_eviction_seed().into(),
            #[cfg(not(test))]
            evictions: VecDeque::new(),
            tick: tokio::time::interval(Duration::from_secs_f64(WATCH_TICK_S)),
            agent: agent_identity(room.name()),
        }
    }

    fn packet(&mut self, topic: Option<&str>, sender: Option<&str>, payload: &[u8]) {
        let Some((topic, payload)) =
            interview_packet(topic, sender, self.interview.candidate_identity, payload)
        else {
            return;
        };

        // Answered once the replacement ends; the ready notice it asks for is
        // the same whichever socket the interview is on.
        if control_type(topic, &payload) == Some("startup_sync") {
            // Outside a wait the receiver is free; inside one, its holder is
            // this driver's own select, which has already let go.
            if let Ok(mut events) = self.interview.events.try_lock() {
                events.ask_startup_sync();
            }
            return;
        }
        if control_type(topic, &payload) == Some("end_interview") {
            self.terminal = Some(Terminal::End {
                topic: topic.into(),
                payload,
            });
            return;
        }
        if packets::park_round_transition(self.context, self.interview, topic, &payload, true) {
            self.revision = self.revision.saturating_add(1);
            return;
        }
        let held_debt = self.context.state.owed_reply_on_resume.clone();
        let result = packets::reduce_recovery_packet(
            self.room,
            self.context,
            self.interview,
            topic,
            &payload,
        );
        if result.thinking_changed == Some(true) && self.last_action_toggle {
            self.context.state.owed_reply_on_resume = held_debt.or(Some(None));
        }
        if result != crate::agent::DataEventResult::default() {
            self.revision = self.revision.saturating_add(1);
        }
        if result.yield_turn || result.thinking_changed.is_some() {
            self.ingress.yielded(Instant::now());
        }
        let mut earlier = if result.generate_reply.is_some() || result.held_context.is_some() {
            std::mem::take(&mut self.context.state.earlier_steps_pending)
        } else {
            Vec::new()
        };
        if result.thinking_changed.is_some()
            || result.generate_reply.is_some()
            || result.held_context.is_some()
        {
            self.obligation_revision = self.obligation_revision.saturating_add(1);
        }
        if result.generate_reply.is_some() {
            self.last_action_toggle = control_type(topic, &payload) == Some("thinking");
        }
        if let Some(prompt) = &result.generate_reply {
            if let Some(old) = self.action.take() {
                for step in old.earlier {
                    if !earlier.contains(&step) {
                        earlier.push(step);
                    }
                }
            }
            let text = format!("{prompt}{}", earlier_references(&earlier));
            self.context.activity.prompt_text = Some(text.clone());
            self.action = Some(Action {
                sequence: self.context.activity.prompt_sequence,
                text,
                earlier: earlier.clone(),
            });
        }
        if let Some(round) = result.round_changed {
            self.round = Some(round);
        }
        if let Some(context) = result.held_context {
            for step in earlier {
                if !self.held_steps.contains(&step) {
                    self.held_steps.push(step);
                }
            }
            self.retain_held_context(context);
        }
    }

    /// Keeps a context the model has not been told yet, within a count and a
    /// byte bound. One larger than the byte bound is not kept at all, and the
    /// oldest are dropped to make room for one that fits; both are counted,
    /// and the briefing says how many were left out.
    fn retain_held_context(&mut self, context: String) {
        if context.len() > MAX_HELD_BYTES {
            self.held_omitted += 1;
            self.held_omitted_total += 1;
            return;
        }
        let mut held_bytes = self.held_contexts.iter().map(String::len).sum::<usize>();
        while self.held_contexts.len() >= MAX_HELD_CONTEXTS
            || held_bytes + context.len() > MAX_HELD_BYTES
        {
            let Some(old) = self.held_contexts.pop_front() else {
                break;
            };
            held_bytes -= old.len();
            self.held_omitted += 1;
            self.held_omitted_total += 1;
        }
        self.held_contexts.push_back(context);
    }

    fn preserve_room_work(&mut self) {
        if let Some(round) = self.round.take() {
            self.loops.pending_round_notice = Some(round);
        }
        self.evictions_omitted += self.evictions.len();
        self.evictions.clear();
    }

    fn restore_steps(&mut self, steps: impl IntoIterator<Item = &'static str>) {
        for step in steps {
            if !self.context.state.earlier_steps_pending.contains(&step) {
                self.context.state.earlier_steps_pending.push(step);
            }
        }
    }

    fn event(&mut self, (received_at, event): TimedRoomEvent) {
        if self.context.board.handle_event(
            self.context.state.interview_mode,
            self.context.state.example_drawing_enabled,
            self.interview.candidate_identity,
            &event,
        ) {
            return;
        }
        match event {
            RoomEvent::DataReceived {
                payload,
                topic,
                participant,
                ..
            } => {
                let sender = participant.as_ref().map(|p| p.identity().0);
                self.packet(topic.as_deref(), sender.as_deref(), &payload);
            }
            RoomEvent::ParticipantDisconnected(p)
                if p.identity().0 == self.interview.candidate_identity =>
            {
                // A departure replayed from startup keeps its receive time, so
                // the replay does not restart the absence grace.
                self.loops.presence.left(received_at);
            }
            RoomEvent::ParticipantConnected(p)
                if p.identity().0 == self.interview.candidate_identity =>
            {
                // As the room loop judges it: a return after the grace ran out
                // does not revive the interview.
                if self.loops.presence.gave_up(received_at) {
                    return;
                }
                self.loops.presence.returned();
                self.context.state.announce_thinking();
                self.context.state.framework_published.clear();
            }
            RoomEvent::ParticipantConnected(p) if is_duplicate_agent(&p, &self.agent) => {
                let identity = p.identity().0;
                if !self.evictions.contains(&identity) && self.evictions.len() < 32 {
                    self.evictions.push_back(identity);
                } else if !self.evictions.contains(&identity) {
                    self.evictions_omitted += 1;
                }
            }
            RoomEvent::TrackSubscribed {
                track: RemoteTrack::Audio(track),
                participant,
                ..
            } if is_interview_participant(
                Some(&participant.identity().0),
                self.interview.candidate_identity,
            ) =>
            {
                self.context
                    .media
                    .attach_audio(self.context.streams, &track, &participant);
                self.ingress.yielded(Instant::now());
            }
            RoomEvent::TrackUnsubscribed {
                track: RemoteTrack::Audio(_),
                participant,
                ..
            } if is_interview_participant(
                Some(&participant.identity().0),
                self.interview.candidate_identity,
            ) =>
            {
                self.context.streams.audio = None;
                self.context.activity.clear_candidate_voice_activity();
                self.ingress.yielded(Instant::now());
            }
            RoomEvent::TrackSubscribed {
                track: RemoteTrack::Video(track),
                participant,
                ..
            } if self.interview.boot.candidate_video
                && is_interview_participant(
                    Some(&participant.identity().0),
                    self.interview.candidate_identity,
                ) =>
            {
                self.context.streams.video = Some(
                    ::livekit::webrtc::video_stream::native::NativeVideoStream::new(
                        track.rtc_track(),
                    ),
                );
            }
            RoomEvent::TrackUnsubscribed {
                track: RemoteTrack::Video(_),
                participant,
                ..
            } if is_interview_participant(
                Some(&participant.identity().0),
                self.interview.candidate_identity,
            ) =>
            {
                self.context.streams.video = None;
            }
            RoomEvent::Disconnected { reason } => {
                eprintln!(
                    "room disconnected during Live recovery: reason={reason:?} room={}",
                    self.room.name()
                );
                self.terminal = Some(Terminal::RoomClosed);
            }
            _ => {}
        }
    }

    async fn step<T>(
        &mut self,
        phase: &'static str,
        op: impl Future<Output = T>,
    ) -> Result<T, Cancelled> {
        #[cfg(test)]
        {
            let probe = self.loops.recovery_phase.clone();
            let mut announced = false;
            tokio::pin!(op);
            let observed = std::future::poll_fn(|cx| {
                let state = op.as_mut().poll(cx);
                if state.is_pending() && !announced {
                    announced = true;
                    if let Some(probe) = &probe {
                        let _ = probe.send(phase);
                    }
                }
                state
            });
            self.wait(observed).await
        }
        #[cfg(not(test))]
        {
            let _ = phase;
            self.wait(op).await
        }
    }

    async fn wait<T>(&mut self, op: impl Future<Output = T>) -> Result<T, Cancelled> {
        tokio::pin!(op);
        loop {
            if self.terminal.is_some() {
                return Err(Cancelled);
            }
            if !self.context.state.ended && tokio::time::Instant::now() >= self.loops.deadline_at {
                self.terminal = Some(Terminal::Deadline);
                return Err(Cancelled);
            }
            if self.loops.presence.gave_up(Instant::now()) {
                self.terminal = Some(Terminal::Absent);
                return Err(Cancelled);
            }
            tokio::select! {
                biased;
                () = tokio::time::sleep_until(self.loops.deadline_at), if !self.context.state.ended => {
                    self.terminal = Some(Terminal::Deadline);
                }
                event = next_timed_room_event(self.interview.events) => {
                    match event { Some(event) => self.event(event), None => self.terminal = Some(Terminal::RoomClosed) }
                }
                packet = async {
                    #[cfg(test)]
                    if let Some(inputs) = &mut self.loops.recovery_inputs { return inputs.recv().await; }
                    std::future::pending::<Option<Packet>>().await
                } => {
                    if let Some(packet) = packet {
                        self.packet(packet.topic.as_deref(), packet.sender.as_deref(), &packet.payload);
                    } else {
                        #[cfg(test)]
                        { self.loops.recovery_inputs = None; }
                    }
                }
                _ = self.tick.tick() => {}
                Some(snapshot) = self.context.board.recv(), if !self.context.state.ended => {
                    let recorded = board::record(self.context.board, self.context.state, snapshot);
                    self.context.activity.note_board_snapshot(recorded, Instant::now());
                    self.revision = self.revision.saturating_add(1);
                }
                frame = next_audio_frame(&mut self.context.streams.audio), if self.context.streams.audio.is_some() => {
                    let now = Instant::now();
                    self.context.media.note_mic_dequeue(&mut self.context.probes.latency, frame.is_some(), now);
                    if note_candidate_audio_frame(self.context.state, self.context.activity, self.context.probes, frame.as_ref(), now) {
                        self.context.streams.voiced_at = Some(now);
                    }
                    match frame {
                        Some(frame) => self.ingress.push(frame, now),
                        None => {
                            self.context.streams.audio = None;
                            self.context.activity.clear_candidate_voice_activity();
                            self.ingress.yielded(now);
                        }
                    }
                }
                frame = next_video_frame(&mut self.context.streams.video), if self.context.streams.video.is_some() => {
                    if frame.is_none() { self.context.streams.video = None; }
                }
                value = &mut op => return Ok(value),
            }
        }
    }

    async fn guarded<T>(
        &mut self,
        phase: &'static str,
        op: impl Future<Output = T>,
    ) -> Result<T, Cancelled> {
        #[cfg(test)]
        let gate = self
            .loops
            .recovery_writes
            .iter()
            .position(|gate| gate.phase == phase)
            .and_then(|index| self.loops.recovery_writes.remove(index));
        #[cfg(test)]
        let op = async move {
            if let Some(gate) = gate {
                gate.entered.notify_one();
                gate.release.notified().await;
            }
            op.await
        };
        #[cfg(test)]
        let after = self
            .loops
            .recovery_after
            .iter()
            .position(|after| after.phase == phase)
            .and_then(|index| self.loops.recovery_after.remove(index));
        #[cfg(test)]
        let op = async move {
            let value = op.await;
            if let Some(after) = after {
                (after.action)();
            }
            value
        };
        self.step(phase, op).await
    }

    async fn send(
        &mut self,
        phase: &'static str,
        input: session::PreparedInput,
        session: &mut GeminiLiveSession,
    ) -> Result<Result<(), Error>, Cancelled> {
        self.guarded(phase, input.send(session)).await
    }

    async fn notice(&mut self, message: &serde_json::Value, what: &str) -> Result<bool, Cancelled> {
        let packet = match browser_packet(TOPIC_CONTROL, message) {
            Ok(packet) => packet,
            Err(error) => {
                eprintln!("publishing {what} failed ({error}); continuing the interview");
                return Ok(false);
            }
        };
        let room = self.room;
        match self.wait(room.publish_data(packet)).await? {
            Ok(()) => Ok(true),
            Err(error) => {
                eprintln!("publishing {what} failed ({error}); continuing the interview");
                Ok(false)
            }
        }
    }

    async fn flush_notices(&mut self) -> Result<(), Cancelled> {
        if let Some(round) = self.round {
            let message =
                serde_json::json!({"type":"round_state", "round":"behavioral", "status":round});
            if self.notice(&message, "the recovered round state").await? {
                if self.round == Some(round) {
                    self.round = None;
                }
                // This publication supersedes any earlier failed snapshot.
                self.loops.pending_round_notice = None;
            } else {
                self.loops.pending_round_notice = self.round;
                self.round = None;
            }
        }
        if self.context.state.thinking_notice != self.failed_thinking
            && let Some(thinking) = self.context.state.take_thinking_notice()
        {
            let message = session::thinking_state_message(thinking);
            if !self
                .notice(&message, "the recovered thinking state")
                .await?
            {
                self.failed_thinking = Some(thinking);
                self.context.state.announce_thinking();
            } else {
                self.failed_thinking = None;
            }
        }
        if let Some(phases) = session::framework_progress_unpublished(self.context.state)
            && self.failed_framework.as_ref() != Some(&phases)
        {
            let message = serde_json::json!({"type":"framework_state", "phases":phases});
            if self
                .notice(&message, "the recovered framework state")
                .await?
            {
                self.context.state.framework_published = phases;
                self.failed_framework = None;
            } else {
                self.failed_framework = Some(phases);
            }
        }
        while let Some(identity) = self.evictions.pop_front() {
            let config = self.interview.config;
            let room = self.room.name();
            if let Err(error) = self
                .step(
                    "duplicate_eviction",
                    evict_duplicate_agent(
                        config,
                        room,
                        &identity,
                        crate::current_epoch_millis() / 1000,
                    ),
                )
                .await?
            {
                eprintln!(
                    "removing the duplicate agent failed ({error}); continuing the interview"
                );
            }
        }
        Ok(())
    }
    async fn flush_contexts(&mut self, session: &mut GeminiLiveSession) -> Result<bool, Cancelled> {
        while !self.held_contexts.is_empty() || self.held_omitted != 0 {
            let contexts = std::mem::take(&mut self.held_contexts);
            let steps = std::mem::take(&mut self.held_steps);
            let omitted = std::mem::take(&mut self.held_omitted);
            let mut body = contexts.into_iter().collect::<Vec<_>>().join("\n");
            if omitted != 0 {
                body.push_str(&format!("\n[SYSTEM EVENT] {omitted} earlier context summaries exceeded recovery retention and are omitted here. Do not infer their details; use the retained platform evidence and latest test report."));
            }
            body.push_str(&earlier_references(&steps));
            let body = crate::agent::with_timer(self.context.state, body);
            let input = session::prepare_input(
                self.context.state,
                ModelInputKind::Turn,
                &body,
                None,
                ContinuityScope::Ordinary,
                session::Transport::Context,
            );
            if self.send("held_context", input, session).await?.is_ok() {
                for step in steps {
                    if !self.context.state.earlier_steps_named.contains(&step) {
                        self.context.state.earlier_steps_named.push(step);
                    }
                }
            } else {
                self.context.state.needs_cold_brief = true;
                self.restore_steps(steps);
                return Ok(false);
            }
        }
        Ok(true)
    }

    async fn flush_actions(
        &mut self,
        session: &mut GeminiLiveSession,
    ) -> Result<(bool, bool), Cancelled> {
        let mut spoke = false;
        while !self.context.state.interviewer_silenced() {
            let Some(mut action) = self.action.take() else {
                break;
            };
            let mut extra = Vec::new();
            for step in std::mem::take(&mut self.context.state.earlier_steps_pending) {
                if !action.earlier.contains(&step) {
                    action.earlier.push(step);
                    extra.push(step);
                }
            }
            let revision = self.obligation_revision;
            let body = crate::agent::with_timer(
                self.context.state,
                crate::agent::with_thinking_debt(
                    self.context.state,
                    &format!("{}{}", action.text, earlier_references(&extra)),
                ),
            );
            let deferred = self.ingress.has_audio();
            let input = session::prepare_input(
                self.context.state,
                ModelInputKind::Turn,
                &body,
                (!deferred).then_some(TurnCause::Recovery),
                ContinuityScope::Ordinary,
                session::Transport::Context,
            );
            if self.send("held_action", input, session).await?.is_err() {
                // The action is no longer queued and the model never saw it, so
                // the next replacement has to be briefed from scratch. The
                // reply itself stays owed from when the packet was reduced. A
                // hold that began during the write carries the reply in the
                // resume debt instead.
                self.restore_steps(action.earlier);
                if !self.context.state.interviewer_silenced() {
                    self.context.state.needs_cold_brief = true;
                }
                return Ok((false, spoke));
            }
            if self.context.activity.prompt_sequence == action.sequence {
                session::mark_recovery_prompted(
                    self.context.activity,
                    self.context.probes,
                    Instant::now(),
                    Some(&action.text),
                );
            }
            if self.obligation_revision == revision {
                let sent_code = self.context.state.code_shown.clone();
                self.context.state.clear_thinking_debt();
                self.context.state.code_shown = sent_code;
            }
            for step in action.earlier {
                if !self.context.state.earlier_steps_named.contains(&step) {
                    self.context.state.earlier_steps_named.push(step);
                }
            }
            if deferred {
                let now = Instant::now();
                self.ingress.yielded(now);

                // The buffered audio can be silence, which gives Gemini no turn
                // to answer; the fallback asks for the reply the way a released
                // hold does, and any output disarms it.
                if !self.context.activity.socket.discarding_output {
                    self.context
                        .activity
                        .arm_thinking_reply_fallback(now, &action.text);
                }
            } else {
                spoke = true;
            }
            self.wait(std::future::ready(())).await?;
        }
        Ok((true, spoke))
    }

    fn pending(&self) -> bool {
        !self.held_contexts.is_empty()
            || self.held_omitted != 0
            || self.round.is_some()
            || !self.evictions.is_empty()
            || (self.action.is_some() && !self.context.state.interviewer_silenced())
            || (self.context.state.thinking_notice.is_some()
                && self.context.state.thinking_notice != self.failed_thinking)
            || session::framework_progress_unpublished(self.context.state)
                .is_some_and(|phases| self.failed_framework.as_ref() != Some(&phases))
    }

    async fn drain(&mut self, session: &mut GeminiLiveSession) -> Result<bool, Cancelled> {
        let mut spoke = false;
        loop {
            let contexts_ok = self.flush_contexts(session).await?;
            self.flush_notices().await?;
            if !contexts_ok {
                break;
            }
            let (ok, replied) = self.flush_actions(session).await?;
            spoke |= replied;
            if !ok {
                // Model transport failure must not discard independent room
                // notices or duplicate-agent cleanup received during the write.
                self.flush_notices().await?;
                break;
            }
            self.wait(std::future::ready(())).await?;
            if !self.pending() {
                break;
            }
        }
        Ok(spoke)
    }
}

impl Driver<'_, '_, '_> {
    pub(in crate::livekit) async fn prefix(
        &mut self,
        old: &mut GeminiLiveSession,
        audio: &mut Vec<u8>,
    ) -> Result<Result<session::SpeechHandoff, Error>, Cancelled> {
        if !audio.is_empty() {
            if let Err(error) = self
                .step("prefix_audio_write", old.send_audio_pcm_16khz(audio))
                .await?
            {
                return Ok(Err(error));
            }
            audio.clear();
        }
        if let Err(error) = self
            .step("prefix_end_audio_write", old.end_audio_turn())
            .await?
        {
            return Ok(Err(error));
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut fragments = Vec::new();
        let mut checkpoint_after = None;
        let mut discarded = 0;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            let wait = if fragments.is_empty() {
                left
            } else {
                left.min(Duration::from_millis(200))
            };
            match self
                .step(
                    if fragments.is_empty() {
                        "prefix_collect_initial"
                    } else {
                        "prefix_collect"
                    },
                    tokio::time::timeout(wait, old.next_event()),
                )
                .await?
            {
                Ok(Some(GeminiEvent::InputTranscript(text))) if !text.trim().is_empty() => {
                    fragments.push(text.clone());
                    #[cfg(test)]
                    crate::livekit::probe::note_transcript(&text);
                    if session::apply_recovery_transcript(
                        self.room,
                        self.context,
                        &text,
                        old.event_received_at().unwrap_or_else(Instant::now),
                    ) {
                        self.obligation_revision = self.obligation_revision.saturating_add(1);
                        self.ingress.yielded(Instant::now());
                    }
                    if checkpoint_after.is_none() {
                        checkpoint_after = Some(Instant::now());
                        let input = session::prepare_plain_context(
                            self.context.state,
                            "[SYSTEM EVENT] The candidate continues speaking. Keep listening; no reply is requested.",
                        );
                        if let Err(error) = self
                            .guarded("prefix_listening_context", input.send(old))
                            .await?
                        {
                            return Ok(Err(error));
                        }
                    }
                }
                Ok(Some(GeminiEvent::UsageRecorded | GeminiEvent::InputTranscript(_))) => {}
                Ok(Some(_)) => discarded += 1,
                Ok(None) | Err(_) => break,
            }
        }
        Ok(match checkpoint_after {
            Some(checkpoint_after) => Ok(session::SpeechHandoff {
                checkpoint_after,
                transcript_fragments: fragments,
                discarded,
            }),
            None => Err(std::io::Error::other(format!(
                "speech handoff received no transcription; discarded_events={discarded}"
            ))
            .into()),
        })
    }
}

/// What an episode's closing line needs beyond its result, gathered once so
/// each way out of [`replace`] logs the same fields.
struct EpisodeTail<'a> {
    start: latency::EpisodeStart<'a>,
    attempt: usize,
    resume_tried: bool,
}

impl EpisodeTail<'_> {
    fn log(
        self,
        result: latency::EpisodeResult,
        new_socket: Option<u64>,
        replacement: Option<u64>,
        interview_ms: Option<i64>,
        milestones: latency::EpisodeMilestones,
    ) {
        eprintln!(
            "{}",
            latency::episode_end_line(&latency::EpisodeEnd {
                start: self.start,
                result,
                new_socket,
                replacement,
                attempt: self.attempt,
                resume_tried: self.resume_tried,
                milestones,
                interview_ms,
            })
        );
    }
}

enum Opened {
    Ready {
        resumed: bool,
        fallback: Fallback,
        connected: Instant,
        spoke: bool,
    },
    Failed(Error),
}

pub(in crate::livekit) async fn replace(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    loops: &mut RoomLoop,
    trigger: Trigger,
    handoff: Option<session::SpeechHandoff>,
    finalize_prefix: bool,
) -> Result<ControlFlow<()>, Error> {
    // Boxed so this layer adds no copy of the replacement's state to the room
    // task's stack.
    let flow = Box::pin(replace_once(
        room,
        context,
        interview,
        loops,
        trigger,
        handoff,
        finalize_prefix,
    ))
    .await;

    // A page that resumed while the socket was being replaced asked for the
    // ready notice it may have missed, whichever path asked for the
    // replacement.
    if interview.events.lock().await.take_startup_sync_request() {
        crate::livekit::readiness::resend_startup_readiness(
            room,
            context,
            &loops.presence,
            interview.candidate_identity,
        )
        .await;
    }
    flow
}

/// Whether a Live session lost to billing still ends with a report. Written by
/// Gemini, the report needs the same credit the interviewer ran out of, so the
/// room is left at once. A self-hosted base is sent no key and does not need
/// it, so the evidence already held is still written up, as after any other
/// failed replacement.
pub(in crate::livekit) fn billing_spares_the_report() -> bool {
    crate::gemini::report_endpoint_is_local()
}

async fn replace_once(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    loops: &mut RoomLoop,
    trigger: Trigger,
    handoff: Option<session::SpeechHandoff>,
    finalize_prefix: bool,
) -> Result<ControlFlow<()>, Error> {
    let rotation_started = Instant::now();
    let (episode, obligation, advisories) = context.probes.latency.begin_replacement();
    let old_socket = context.activity.live_socket;
    let episode_start = latency::EpisodeStart {
        room: room.name(),
        session: context.activity.live_session_id,
        episode,
        trigger: trigger.as_str(),
        old_socket,
        obligation,
        obligation_origin: obligation.and(context.probes.latency.owed_origin()),
        advisories,
        interview_ms: context.probes.latency.interview_ms(rotation_started),
    };
    eprintln!("{}", latency::episode_start_line(&episode_start));
    session::finish_turn_timing(
        room.name(),
        context.activity,
        context.probes,
        &log_clock(context.state),
        timing::TimingOutcome::Replaced,
        &mut std::io::stderr().lock(),
    );
    if context.gemini.closed_for_billing(interview.keys) {
        context.activity.live_exit = LiveOutcome::Billing;
        EpisodeTail {
            start: episode_start,
            attempt: loops.restarts,
            resume_tried: false,
        }
        .log(
            latency::EpisodeResult::NoSetup,
            None,
            None,
            context.probes.latency.interview_ms(Instant::now()),
            Default::default(),
        );
        if billing_spares_the_report() {
            let_go_of_billed_socket(room, context).await;
            return end_without_interviewer(room, context, interview, loops).await;
        }
        room.leave().await;
        return Ok(ControlFlow::Break(()));
    }
    let handle = context.gemini.recovery_handle(interview.keys);
    let had_handle = handle.is_some();
    let old = context.gemini.retire();
    let (owed, debt, original_prompt) = hand_over(
        context.state,
        context.activity,
        context.probes,
        context.output_audio,
    );
    if owed {
        context.activity.owe_prompt(Instant::now(), original_prompt);
    }

    // A previous write may have reached Gemini. Do not retry its bytes during
    // prefix finalization or carry them onto a second socket.
    let (audio, quarantined_bytes) = context.media.hand_over_audio();
    let mut driver = Driver::new(room, context, loops, interview);
    driver
        .run_replacement(Handover {
            rotation_started,
            episode_start,
            episode,
            obligation,
            debt,
            old_socket,
            handle,
            had_handle,
            old,
            owed,
            audio,
            quarantined_bytes,
            trigger,
            handoff,
            finalize_prefix,
        })
        .await
}

/// What the retired socket hands to its replacement.
struct Handover<'a> {
    rotation_started: Instant,
    episode_start: latency::EpisodeStart<'a>,
    episode: u64,
    obligation: Option<u64>,
    debt: String,
    old_socket: u64,
    handle: Option<(String, String)>,
    had_handle: bool,
    old: GeminiLiveSession,
    owed: bool,
    audio: Vec<u8>,
    quarantined_bytes: usize,
    trigger: Trigger,
    handoff: Option<session::SpeechHandoff>,
    finalize_prefix: bool,
}

impl Driver<'_, '_, '_> {
    /// Replaces the socket: closes the old one, opens the new, briefs it and
    /// drains what arrived meanwhile, and decides how the interview goes on.
    async fn run_replacement(&mut self, handover: Handover<'_>) -> Result<ControlFlow<()>, Error> {
        let Handover {
            rotation_started,
            episode_start,
            episode,
            obligation,
            debt,
            old_socket,
            mut handle,
            mut had_handle,
            mut old,
            owed,
            mut audio,
            quarantined_bytes,
            trigger,
            mut handoff,
            finalize_prefix,
        } = handover;
        let room = self.room;
        let interview = self.interview;
        let mut audio_unconfirmed = false;
        let mut fresh = None;
        let mut checkpoint_age = String::new();
        let mut initial_owed = owed;
        let mut marks = latency::EpisodeMilestones::default();
        let since_start = |at: Instant| {
            Some(crate::agent::saturating_ms(
                at.saturating_duration_since(rotation_started),
            ))
        };
        let mut resume_tried = false;
        let mut setup_tried = false;
        let result = async {
        self.wait(std::future::ready(())).await?;
        if finalize_prefix {
            audio_unconfirmed |= !audio.is_empty();
            handoff = match self.prefix(&mut old, &mut audio).await? {
                Ok(prefix) => Some(prefix),
                Err(error) => { eprintln!("speech handoff failed ({error}); recovering transport room={}", room.name()); None }
            };
            if audio.is_empty() { audio_unconfirmed = false; }
            self.loops.deferred_restart.cancel();
            handle = old.recovery_handle(interview.keys);
            had_handle = handle.is_some();
            if let Some(prefix) = &handoff {
                eprintln!("speech handoff: prefix_fragments={} discarded_events={} at={} room={}",
                    prefix.transcript_fragments.len(), prefix.discarded, log_clock(self.context.state), room.name());
            }
        }
        let age = replaced_socket_age(old.age(), trigger == Trigger::Watchdog || owed, self.context.activity);
        if !take_restart_attempt(&mut self.loops.restarts, age) {
            return Ok(Opened::Failed(std::io::Error::other("consecutive Gemini restart budget exhausted").into()));
        }
        let allow_resume = self.loops.resume_recovery.allow_resume(old.age());
        if self.loops.resume_recovery.suppressed {
            eprintln!("{}; rebuilding from local state room={}",
                if self.loops.resume_recovery.resumed { "Gemini resumed socket was replaced young, so resumption is suppressed" }
                else { "Gemini cold socket was replaced young" }, room.name());
        }
        let handle = handle.filter(|_| allow_resume && handoff.as_ref().is_none_or(|h|
            old.checkpoint_age().is_some_and(|age| age <= h.checkpoint_after.elapsed())));
        let handle_offered = handle.is_some();
        checkpoint_age = match (&handle, old.checkpoint_age()) {
            (None, _) => "none".into(),
            (Some(_), Some(age)) => format!("{}s", age.as_secs()),
            _ => "inherited".into(),
        };
        close_turns(room, self.context);
        let message = interviewer_state(true);
        let _ = self.notice(&message, "the reconnect notice").await?;
        marks.notice_ms = since_start(Instant::now());
        let _ = self.step("close", old.shutdown()).await?;
        session::drain_retired_usage(
            room,
            self.context,
            &mut old,
            old_socket,
            latency::PressureEnd::Replacement,
        );
        // The writer must be released even when close failed.
        drop(old.retire());
        let setup_started = Instant::now();
        setup_tried = true;
        let resumed_session = if let Some((key, handle)) = handle {
            resume_tried = true;
            match self.step("resume", interview.open_live(Some((&key, &handle)))).await? {
                Ok(session) => Some(session),
                Err(error) => { eprintln!("Gemini refused to resume ({error}); starting a fresh session instead"); None }
            }
        } else { None };
        let resumed = resumed_session.is_some();
        let fallback = fallback_reason(resumed, handoff.is_some(), allow_resume, had_handle, handle_offered);
        let opened = if let Some(session) = resumed_session {
            fresh = Some(session);
            Ok(Ok(()))
        } else {
            let mut restarts = self.loops.restarts;

            let opened = self.wait(open_cold_session_into(interview, &mut restarts, Some(room), None, &mut fresh)).await;
            self.loops.restarts = restarts;
            opened
        };

        // Cancellation may interrupt a notice after setup has completed. The
        // caller-owned slot must be counted before propagating that terminal.
        if let Some(session) = fresh.as_ref() {
            #[cfg(test)]
            if let Some(probe) = &self.loops.recovery_reader {
                let _ = probe.send(session.inspect_reader_for_test().expect("setup owns its reader"));
            }
            #[cfg(not(test))]
            let _ = session;
            self.context.state.evidence_ledger.record_model_input(ModelInputKind::LiveSetup, &interview.boot.instructions);
            self.context.activity.live_socket += 1;
            marks.setup_ms = Some(crate::agent::saturating_ms(setup_started.elapsed()));
        }
        if let Err(error) = opened? { return Ok(Opened::Failed(error)); }
        let session = fresh.as_mut().expect("opened transport is owned before another wait");
        session::reset_context_observations(self.context.activity, self.context.probes, resumed);
        self.context.activity.sync_cut_plausible(self.context.state);
        let connected = Instant::now();
        marks.connected_ms = since_start(connected);
        self.wait(std::future::ready(())).await?;
        let message = interviewer_state(false);
        let _ = self.notice(&message, "the reconnected notice").await?;
        let mut spoke = false;
        for correction in 0..2 {
            let revision = self.revision;
            let obligation_revision = self.obligation_revision;
            let was_held = self.context.state.interviewer_silenced();
            let sequence = self.context.activity.prompt_sequence;
            let owed = self.context.activity.reply_unfinished();
            initial_owed = owed;
            let prompt = self.context.activity.prompt_text.clone();
            let code = self.context.state.code.clone();
            let editor = (self.context.state.evidence_ledger.code.substantive_revision, self.context.state.language.clone());
            let (input, reply, clear_debt, clear_cold, listening) = if let Some(h) = &handoff {
                match session::prepare_listening_handoff(self.context.state, h, resumed, prompt.as_deref()) {
                    Ok((input, briefed)) => (input, false, !self.context.state.interviewer_silenced(), true, briefed),
                    Err(error) => { eprintln!("preparing speech handoff failed ({error})"); self.context.state.needs_cold_brief = true; break; }
                }
            } else {
                let plan = prepare_recovery_brief(self.context.state,
                    if resumed { Replacement::Resumed { owed } } else { Replacement::Cold { owed } }, prompt.as_deref());
                (plan.input, plan.reply, plan.clear_debt, plan.clear_cold, false)
            };
            let mut earlier = if self.action.as_ref().is_some_and(|action| action.sequence == sequence) {
                self.action.take().map_or_else(Vec::new, |action| action.earlier)
            } else { Vec::new() };
            for step in std::mem::take(&mut self.context.state.earlier_steps_pending) {
                if !earlier.contains(&step) { earlier.push(step); }
            }
            let sent = self
                .send(
                    if handoff.is_some() { "listening_brief" } else { "recovery_brief" },
                    input,
                    session,
                )
                .await?;
            if sent.is_ok() {
                if handoff.is_none() || listening {
                    self.context.activity.record_editor_delivered(self.context.state, editor, code);
                }
                if self.obligation_revision == obligation_revision {
                    if clear_debt {
                        let sent_code = self.context.state.code_shown.clone();
                        self.context.state.clear_thinking_debt();
                        self.context.state.code_shown = sent_code;
                    }
                    if clear_cold { self.context.state.needs_cold_brief = false; }
                }
                for step in earlier { if !self.context.state.earlier_steps_named.contains(&step) { self.context.state.earlier_steps_named.push(step); } }
                if sequence == self.context.activity.prompt_sequence {
                    if reply && !self.context.state.interviewer_silenced() {
                        session::mark_recovery_prompted(self.context.activity, self.context.probes, Instant::now(), prompt.as_deref());
                        self.context.state.recovery_reply_pending = true;
                        spoke = true;
                    } else if handoff.is_some() && owed {
                        self.context.activity.owe_handoff_reply(Instant::now(), prompt);
                    }
                }
            } else {
                self.restore_steps(earlier);
                if !resumed || handoff.is_some() { self.context.state.needs_cold_brief = true; }
                if sequence == self.context.activity.prompt_sequence && owed {
                    self.context.activity.owe_prompt(Instant::now(), prompt);
                }
                break;
            }
            if self.revision == revision || (self.action.is_none() && was_held == self.context.state.interviewer_silenced()) { break; }
            if correction == 1 { break; }
            if reply { self.context.activity.socket.discarding_output = true; }
        }
        if handoff.is_some() && resumed
            && let Some(body) = crate::agent::editor_update_body(self.context.state) {
                let code = self.context.state.code.clone();
                let editor = (self.context.state.evidence_ledger.code.substantive_revision, self.context.state.language.clone());
                let body = format!("[SYSTEM EVENT] Silent editor state update; keep listening to the candidate. This requests no reply. Use this current code when answering their latest question.\n{body}");
                let input = session::prepare_plain_context(self.context.state, &body);
                if self.send("silent_editor", input, session).await?.is_ok() {
                    self.context.activity.record_editor_delivered(self.context.state, editor, code);
                }
        }
        if !resumed && self.context.state.interview_mode.is_whiteboard()
            && let Some(bytes) = self.context.board.recovery_image()
            && self.guarded("board_image", session.send_video_frame(&bytes, crate::gemini::GEMINI_IMAGE_MIME_TYPE)).await?.is_ok() {
            self.context.board.recovered_image(&bytes, Instant::now());
        }
        spoke |= self.drain(session).await?;
        marks.opener_ms = since_start(Instant::now());
        spoke &= !self.context.state.interviewer_silenced();
        Ok::<_, Cancelled>(Opened::Ready { resumed, fallback, connected, spoke })
    }.await;
        self.preserve_room_work();
        if let Some(action) = self.action.take() {
            self.restore_steps(action.earlier);
        }
        let held_steps = std::mem::take(&mut self.held_steps);
        self.restore_steps(held_steps);

        // Explicit joins precede draining on every path, including a cancelled
        // close and a newly set-up socket rejected by a terminal control.
        old.stop_reader().await;
        session::drain_retired_usage(
            room,
            self.context,
            &mut old,
            old_socket,
            latency::PressureEnd::Replacement,
        );
        drop(old);
        if matches!(result, Err(_) | Ok(Opened::Failed(_)))
            && let Some(mut session) = fresh.take()
        {
            session.stop_reader().await;
            let discarded = self.context.activity.live_socket;
            session::drain_retired_usage(
                room,
                self.context,
                &mut session,
                discarded,
                latency::PressureEnd::Discarded,
            );
            eprintln!(
                "recovery setup discarded: socket={} room={}",
                self.context.activity.live_socket,
                room.name()
            );
        }
        let unconfirmed_bytes = quarantined_bytes + if audio_unconfirmed { audio.len() } else { 0 };
        if audio_unconfirmed {
            audio = Vec::new();
        }
        eprintln!(
            "recovery ingress: dropped_bytes={} unconfirmed_bytes={} unsent_bytes={} omitted_contexts={} omitted_evictions={} room={}",
            self.ingress.take_unlogged_drops(),
            unconfirmed_bytes,
            audio.len(),
            self.held_omitted_total,
            self.evictions_omitted,
            room.name()
        );
        let attempt = self.loops.restarts;
        let end = EpisodeTail {
            start: episode_start,
            attempt,
            resume_tried,
        };
        match result {
            Err(_) => {
                end.log(
                    latency::EpisodeResult::Cancelled,
                    None,
                    None,
                    self.context.probes.latency.interview_ms(Instant::now()),
                    marks,
                );
                let terminal = self
                    .terminal
                    .take()
                    .expect("cancelled wait retains its terminal intent");
                #[cfg(test)]
                crate::livekit::note_live_terminal(room.name(), terminal.name());
                #[cfg(test)]
                if let Some(probe) = &self.loops.recovery_terminal {
                    let _ = probe.send(terminal);
                    return Ok(ControlFlow::Break(()));
                }
                match terminal {
                    Terminal::End { topic, payload } => {
                        packets::handle_data_packet(
                            room,
                            self.context,
                            interview,
                            &topic,
                            &payload,
                            true,
                        )
                        .await
                    }
                    Terminal::Deadline => {
                        on_hard_deadline(room, self.context, self.loops, interview).await
                    }
                    Terminal::Absent | Terminal::RoomClosed => {
                        room.leave().await;
                        Ok(ControlFlow::Break(()))
                    }
                }
            }
            Ok(Opened::Failed(error)) => {
                end.log(
                    if setup_tried {
                        latency::EpisodeResult::Failed
                    } else {
                        latency::EpisodeResult::NoSetup
                    },
                    None,
                    None,
                    self.context.probes.latency.interview_ms(Instant::now()),
                    marks,
                );
                self.context.activity.live_exit =
                    LiveOutcome::from_error(error.as_ref(), LiveOutcome::GeminiUnreachable);
                if self.context.activity.live_exit == LiveOutcome::Billing
                    && !billing_spares_the_report()
                {
                    room.leave().await;
                    Ok(ControlFlow::Break(()))
                } else {
                    end_without_interviewer(room, self.context, interview, self.loops).await
                }
            }
            Ok(Opened::Ready {
                resumed,
                fallback,
                connected,
                spoke,
            }) => {
                *self.context.gemini = fresh.take().expect("only ready transport is committed");
                self.context.media.forget_presence_frame();
                self.context.media.restore_audio(audio);
                self.context.streams.recovery_audio = std::mem::take(&mut self.ingress);
                self.loops.resume_recovery.connected(resumed);
                let owed_prompt = self.context.activity.prompt_text.clone();
                let installed_at = Instant::now();
                marks.install_ms = since_start(installed_at);
                let replacement = self.context.probes.latency.installed_replacement();
                let identity = format!(
                    "pid={} session={} episode={episode} replacement={replacement} old_socket={old_socket} new_socket={} obligation={} interview_ms={}",
                    std::process::id(),
                    self.context.activity.live_session_id,
                    self.context.activity.live_socket,
                    latency::opt(obligation),
                    latency::opt(self.context.probes.latency.interview_ms(installed_at)),
                );
                end.log(
                    latency::EpisodeResult::Installed,
                    Some(self.context.activity.live_socket),
                    Some(replacement),
                    self.context.probes.latency.interview_ms(installed_at),
                    marks,
                );
                eprintln!(
                    "replacement: at={} resumed={resumed} {} rotation_gap_ms={} checkpoint_age={checkpoint_age} owed={initial_owed} ({debt}) owed_chars={} editor_chars={} {} {identity} room={}",
                    log_clock(self.context.state),
                    replacement_fields(trigger, handover_kind(fallback), fallback),
                    crate::agent::saturating_ms(
                        connected.saturating_duration_since(rotation_started)
                    ),
                    owed_prompt.as_deref().map_or(0, |p| p.chars().count()),
                    self.context.state.code.chars().count(),
                    prompt_fields(self.context.state, self.context.activity),
                    room.name()
                );
                eprintln!(
                    "{}",
                    replacement_notice_line(handover_kind(fallback), room.name())
                );
                self.context.activity.begin_rotation_watch(
                    spoke,
                    RotationWatch {
                        started: rotation_started,
                        connected,
                        resumed,
                        candidate_spoke_at: None,
                    },
                );
                if spoke {
                    eprintln!(
                        "{}",
                        prompt_line(
                            self.context.state,
                            self.context.activity,
                            "kind=briefing",
                            room.name()
                        )
                    );
                }
                Ok(ControlFlow::Continue(()))
            }
        }
    }
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/startup/recovery.rs"]
mod tests;
