use super::*;
use crate::livekit::tests::startup::room_context;
use crate::test_isolation as isolation;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

const OWED: &str = "[SYSTEM EVENT] Review the latest editor.";

struct TickFixture {
    config: AgentConfig,
    keys: Arc<GeminiKeys>,
    turn: TurnState,
    output: OutputAudio,
    _frames: mpsc::Receiver<QueuedOutputFrame>,
    gemini: GeminiLiveSession,
    server: tokio::task::JoinHandle<Vec<serde_json::Value>>,
    media: CandidateMedia,
    board: board::Board,
    room: room_link::RoomLink,
    loops: RoomLoop,
    events: tokio::sync::Mutex<RoomEventReader>,
    _events: mpsc::UnboundedSender<RoomEvent>,
    endpoint: String,
}

impl TickFixture {
    async fn new(silence_ms: u32, first_output: u32) -> Self {
        let silence = silence_ms.to_string();
        let first = first_output.to_string();
        let config = load_from_pairs([
            ("LIVEKIT_URL", "wss://example.livekit.cloud"),
            ("LIVEKIT_API_KEY", "devkey"),
            ("LIVEKIT_API_SECRET", "devsecret"),
            ("GOOGLE_API_KEY", "sequence-test-key"),
            ("GEMINI_SILENCE_MS", &silence),
            ("CODETRIAL_GEMINI_FIRST_OUTPUT_S", &first),
        ])
        .unwrap();
        let keys = Arc::new(GeminiKeys::from_config(&config));
        let mut turn = hold_turn(RuntimeState::default());
        turn.activity = RuntimeActivity::new(Instant::now())
            .with_first_output_deadline(Duration::from_secs(u64::from(first_output)));
        let armed = Instant::now() - Duration::from_secs(5);
        turn.activity.owe_prompt(armed, Some(OWED.into()));
        turn.activity.arm_handoff_reply(armed);
        let (output, frames) = test_output_audio();

        // Zero waits for close, but records an unexpected prompt instead of
        // treating silence as a passing scripted send.
        let (gemini, server) = fake_recording_socket(None, 0).await;
        let (event_sender, events) = mpsc::unbounded_channel();
        let (room, _) = room_link::RoomLink::recording("handoff-tick");
        Self {
            config,
            keys,
            turn,
            output,
            _frames: frames,
            gemini,
            server,
            media: CandidateMedia::new(),
            board: board::Board::new(),
            room,
            loops: crate::livekit::tests::startup::room_loop(0),
            events: tokio::sync::Mutex::new(events.into()),
            _events: event_sender,
            endpoint: "ws://127.0.0.1:9/".into(),
        }
    }

    async fn tick(&mut self) {
        let boot = crate::runtime::bootstrap(&self.config, "handoff-tick", Some("two-sum"), 45);
        let interview = InterviewContext {
            live_endpoint: Some(&self.endpoint),
            ..crate::livekit::tests::fixture_interview(
                &self.config,
                &self.keys,
                &boot,
                &self.events,
                Instant::now(),
            )
        };
        let flow = tokio::time::timeout(
            Duration::from_secs(3),
            on_watch_tick(
                &self.room,
                &mut room_context!(self),
                &mut self.loops,
                interview,
                Instant::now(),
            ),
        )
        .await
        .expect("the handoff tick must not wait on a provider")
        .unwrap();
        assert!(flow.is_continue());
    }

    async fn replace_speech(&mut self, handoff: session::SpeechHandoff) {
        let boot = crate::runtime::bootstrap(&self.config, "handoff-tick", Some("two-sum"), 45);
        let interview = InterviewContext {
            live_endpoint: Some(&self.endpoint),
            ..crate::livekit::tests::fixture_interview(
                &self.config,
                &self.keys,
                &boot,
                &self.events,
                Instant::now(),
            )
        };
        assert!(
            tokio::time::timeout(
                Duration::from_secs(10),
                replace_gemini_session(
                    &self.room,
                    &mut room_context!(self),
                    interview,
                    &mut self.loops,
                    Trigger::GoAway,
                    Some(handoff),
                ),
            )
            .await
            .expect("the local speech handoff must complete")
            .unwrap()
            .is_continue()
        );
    }

    async fn finish(mut self) -> Vec<serde_json::Value> {
        self.gemini.shutdown().await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), self.server)
            .await
            .expect("the local peer must finish after shutdown")
            .unwrap()
    }
}

#[tokio::test]
async fn a_tick_requests_the_quiet_handoff_once_before_the_same_tick_watchdog() {
    let mut fixture = TickFixture::new(1500, 5).await;
    assert_eq!(
        reply_watch(
            &fixture.turn.state,
            &fixture.turn.activity,
            Instant::now(),
            false
        ),
        ReplyWatch::Recover
    );
    let before = Instant::now();
    fixture.tick().await;
    assert!(fixture.turn.activity.prompted_at.unwrap() >= before);
    assert_eq!(fixture.turn.activity.prompt_text.as_deref(), Some(OWED));
    assert!(fixture.turn.activity.owes_prompt());
    assert_eq!(
        fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
        1
    );
    let requested = fixture.turn.activity.prompted_at.unwrap();
    assert_eq!(
        fixture
            .turn
            .activity
            .expired_reply_wait(requested + Duration::from_secs(9), false),
        None
    );
    assert_eq!(
        fixture
            .turn
            .activity
            .expired_reply_wait(requested + Duration::from_secs(10), false),
        Some(Duration::from_secs(10))
    );
    fixture.tick().await;
    assert_eq!(
        fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
        1
    );
    assert_eq!(fixture.loops.restarts, 0);
    let messages = fixture.finish().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0]["clientContent"]["turnComplete"], true);
    assert!(sent_text(&messages[0]).contains("has finished speaking"));
}

#[tokio::test]
async fn a_failed_handoff_request_keeps_debt_and_the_original_deadline() {
    let mut fixture = TickFixture::new(1500, 10).await;
    fixture.gemini.shutdown().await.unwrap();
    let prompted = fixture.turn.activity.prompted_at;
    fixture.tick().await;
    fixture.tick().await;
    assert_eq!(fixture.turn.activity.prompted_at, prompted);
    assert_eq!(fixture.turn.activity.prompt_text.as_deref(), Some(OWED));
    assert!(fixture.turn.activity.owes_prompt());
    assert!(!fixture.turn.activity.handoff_reply_due(
        Instant::now() + Duration::from_secs(60),
        Duration::ZERO,
        false
    ));
    // Input accounting measures constructed input, even when transport fails.
    assert_eq!(
        fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
        1
    );
    assert!(fixture.finish().await.is_empty());
}

#[tokio::test]
async fn the_tick_keeps_handoff_requests_out_of_held_or_superseded_turns() {
    for case in [
        "playout",
        "provider",
        "microphone",
        "both",
        "thinking",
        "ending",
    ] {
        let mut fixture = TickFixture::new(1500, 10).await;
        let now = Instant::now();
        match case {
            "playout" => fixture.output.playout_deadline = now + Duration::from_secs(5),
            "provider" => fixture
                .turn
                .activity
                .note_candidate_voice_activity(true, now),
            "microphone" => fixture.turn.activity.note_candidate_voice(now),
            "both" => {
                fixture
                    .turn
                    .activity
                    .note_candidate_voice_activity(true, now);
                fixture.turn.activity.note_candidate_voice(now);
            }
            "thinking" => fixture.turn.state.thinking_hold = ThinkingHold::Held { since: now },
            "ending" => {
                fixture.turn.state.end_requested = true;
                fixture.turn.activity.socket.tool_response_outstanding = true;
            }
            _ => unreachable!(),
        }
        fixture.tick().await;
        assert_eq!(
            fixture.turn.state.evidence_ledger.metrics.turn_prompt_count, 0,
            "{case}"
        );
        fixture.turn.activity.clear_candidate_voice_activity();
        assert!(
            fixture.turn.activity.handoff_reply_due(
                now + Duration::from_secs(60),
                Duration::ZERO,
                false
            ),
            "{case}"
        );
        assert!(fixture.finish().await.is_empty(), "{case}");
    }
}

#[tokio::test]
async fn output_or_a_new_prompt_does_not_resurrect_a_handoff_on_the_next_tick() {
    for output in [true, false] {
        let mut fixture = TickFixture::new(1500, 10).await;
        let now = Instant::now();
        if output {
            fixture.turn.activity.note_output(now);
        } else {
            fixture
                .turn
                .activity
                .mark_prompted(now, Some("new prompt"), false);
        }
        assert!(!fixture.turn.activity.handoff_reply_due(
            now + Duration::from_secs(60),
            Duration::ZERO,
            false
        ));
        fixture.tick().await;
        assert_eq!(
            fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
            0
        );
        assert!(fixture.finish().await.is_empty());
    }
}

#[tokio::test]
async fn expiring_a_stale_voice_start_restarts_quiet_instead_of_prompting_immediately() {
    for timestamp in [None, Some(Instant::now() - Duration::from_secs(15))] {
        let mut fixture = TickFixture::new(1500, 10).await;
        fixture.turn.activity.candidate_voice_active = true;
        fixture.turn.activity.candidate_voice_at = timestamp;
        fixture.tick().await;
        assert!(!fixture.turn.activity.candidate_voice_active);
        assert!(fixture.turn.activity.candidate_voice_ended());
        assert_eq!(
            fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
            0
        );
        assert!(!fixture.turn.activity.handoff_reply_due(
            Instant::now(),
            Duration::from_millis(1500),
            false
        ));
        assert!(fixture.turn.activity.handoff_reply_due(
            Instant::now() + Duration::from_secs(5),
            Duration::from_millis(1500),
            false
        ));
        assert!(fixture.finish().await.is_empty());
    }
}

#[tokio::test]
async fn a_tick_recovers_when_long_quiet_or_a_failed_request_leaves_the_watchdog_due() {
    for (silence, first, age, failed_request) in [(30_000, 10, 11, false), (1500, 5, 5, true)] {
        let mut fixture = TickFixture::new(silence, first).await;
        let old = Instant::now() - Duration::from_secs(age);
        fixture.turn.activity.owe_prompt(old, Some(OWED.into()));
        fixture.turn.activity.arm_handoff_reply(old);
        if failed_request {
            fixture.gemini.shutdown().await.unwrap();
        }
        assert_eq!(
            reply_watch(
                &fixture.turn.state,
                &fixture.turn.activity,
                Instant::now(),
                false
            ),
            ReplyWatch::Recover
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        fixture.endpoint = format!("ws://{}/", listener.local_addr().unwrap());
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            let setup = socket.next().await.unwrap().unwrap();
            let setup: serde_json::Value = serde_json::from_str(setup.to_text().unwrap()).unwrap();
            assert_eq!(setup["setup"]["sessionResumption"], serde_json::json!({}));
            socket
                .send(Message::Text(r#"{"setupComplete":{}}"#.into()))
                .await
                .unwrap();
            let mut messages = Vec::new();
            loop {
                let message = tokio::time::timeout(Duration::from_secs(3), socket.next())
                    .await
                    .expect("the replacement must finish its briefing and close")
                    .unwrap()
                    .unwrap();
                if message.is_close() {
                    break;
                }
                messages.push(
                    serde_json::from_str::<serde_json::Value>(message.to_text().unwrap()).unwrap(),
                );
                assert!(messages.len() <= 2, "no repeated recovery request");
            }
            messages
        });
        let socket = fixture.turn.activity.live_socket;
        fixture.tick().await;
        assert_eq!(fixture.turn.activity.live_socket, socket + 1);
        assert_eq!(fixture.loops.restarts, 1);
        assert!(fixture.turn.activity.owes_prompt());
        assert_eq!(
            fixture.turn.state.evidence_ledger.metrics.turn_prompt_count,
            if failed_request { 2 } else { 1 }
        );
        assert!(!fixture.turn.activity.handoff_reply_due(
            Instant::now() + Duration::from_secs(60),
            Duration::ZERO,
            false
        ));
        assert!(
            fixture.finish().await.is_empty(),
            "the old socket received no handoff request"
        );
        let messages = tokio::time::timeout(Duration::from_secs(3), peer)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["clientContent"]["turnComplete"], false);
        assert_eq!(messages[1]["clientContent"]["turnComplete"], true);
        assert!(sent_text(&messages[1]).contains("Review the latest editor."));
    }
}

#[tokio::test]
async fn a_failed_listening_note_keeps_the_cold_brief_due_and_never_arms_the_tick() {
    if isolation::isolated!("CODETRIAL_HANDOFF_LISTENING_NOTE_TEST") {
        return;
    }
    let mut fixture = TickFixture::new(1500, 10).await;
    let listener = tokio::net::TcpSocket::new_v4().unwrap();
    listener.set_recv_buffer_size(1024).unwrap();
    let listener_recv = listener.recv_buffer_size().unwrap();
    assert!((1..=16_384).contains(&listener_recv), "{listener_recv}");
    listener.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let listener = listener.listen(1).unwrap();
    fixture.endpoint = format!("ws://{}/", listener.local_addr().unwrap());
    let registration = GeminiLiveSession::loopback_send_limit_for_test(&format!(
        "{}?key=sequence-test-key",
        fixture.endpoint
    ))
    .unwrap();
    let peer = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
        let setup = socket.next().await.unwrap().unwrap();
        assert!(
            serde_json::from_str::<serde_json::Value>(setup.to_text().unwrap()).unwrap()["setup"]
                .is_object()
        );

        // macOS grows a receive buffer as data arrives, one just set included,
        // so the resize waits for the setup: the client sends nothing more
        // until it is answered, and the size read back is the one set.
        let accepted_recv = {
            let socket_ref = socket2::SockRef::from(socket.get_ref());
            socket_ref.set_recv_buffer_size(1024).unwrap();
            socket_ref.recv_buffer_size().unwrap()
        };
        assert!((1..=16_384).contains(&accepted_recv), "{accepted_recv}");
        socket
            .send(Message::Text(r#"{"setupComplete":{}}"#.into()))
            .await
            .unwrap();

        // Reset only once the listening note is being sent. A small frame could
        // fit in the TCP buffer and falsely report a successful send.
        assert_eq!(socket.get_ref().peek(&mut [0]).await.unwrap(), 1);
        drop(socket);
    });
    fixture
        .replace_speech(session::SpeechHandoff {
            checkpoint_after: Instant::now(),
            transcript_fragments: vec!["x".repeat(128 * 1024)],
            discarded: 0,
        })
        .await;
    let sender_buffers = registration.sender_buffers();
    assert!(fixture.turn.state.needs_cold_brief);
    assert!(fixture.turn.activity.owes_prompt());
    assert_eq!(fixture.turn.activity.prompt_text.as_deref(), Some(OWED));
    assert!(!fixture.turn.activity.handoff_reply_due(
        Instant::now() + Duration::from_secs(60),
        Duration::ZERO,
        false
    ));
    assert!(fixture.finish().await.is_empty());
    tokio::time::timeout(Duration::from_secs(3), peer)
        .await
        .unwrap()
        .unwrap();
    let (before, connected) = sender_buffers.expect("the replacement must use the bounded socket");
    assert!((1..=16_384).contains(&before), "{before}");
    assert!((1..=16_384).contains(&connected), "{connected}");
    drop(registration);
}

#[test]
fn configured_handoff_quiet_and_recovery_deadlines_have_exact_boundaries() {
    let start = Instant::now();
    let state = RuntimeState::default();
    let mut cases = 0;
    for silence_ms in [0, 1500, 7000, 30_000] {
        for quiet_offset_ms in [0, 1500, 2500, 7000, 7500, 30_000] {
            for requested_first_s in [5, 10, 120] {
                for reply_s in [20, 45, 120] {
                    let first = Duration::from_secs(requested_first_s.min(reply_s));
                    let reply = Duration::from_secs(reply_s);
                    let silence = Duration::from_millis(silence_ms);
                    let quiet = start + Duration::from_millis(quiet_offset_ms);
                    let due = quiet + silence + Duration::from_millis(2500);
                    let mut activity = RuntimeActivity::new(start)
                        .with_first_output_deadline(first)
                        .with_reply_timeout(reply);
                    activity.owe_prompt(start, Some(OWED.into()));
                    activity.arm_handoff_reply(start);
                    activity.note_candidate_voice_activity(false, quiet);
                    assert!(!activity.handoff_reply_due(
                        due - Duration::from_millis(1),
                        silence,
                        false
                    ));
                    assert!(activity.handoff_reply_due(due, silence, false));
                    assert_eq!(
                        reply_watch(&state, &activity, due, false) == ReplyWatch::Recover,
                        due >= start + first
                    );
                    activity.renew_handoff_prompt(due);
                    let recovery = first.max(Duration::from_secs(10)).min(reply);
                    assert_eq!(
                        activity
                            .expired_reply_wait(due + recovery - Duration::from_millis(1), false),
                        None
                    );
                    assert_eq!(
                        activity.expired_reply_wait(due + recovery, false),
                        Some(recovery)
                    );
                    cases += 1;
                }
            }
        }
    }
    assert_eq!(cases, 216);
}

/// Context cuts off a reply being generated, so a run the cooldown kept quiet
/// waits while one is owed, unless speech has stopped that reply already.
#[tokio::test]
async fn a_tick_tells_an_unreacted_run_without_cutting_off_a_reply() {
    for speaking in [false, true] {
        let mut fixture = TickFixture::new(1500, 5).await;
        fixture.gemini.shutdown().await.unwrap();
        (fixture.gemini, fixture.server) = fake_recording_socket(None, 3).await;
        fixture.gemini.send_text("Asked.").await.unwrap();
        let activity = &mut fixture.turn.activity;
        *activity = RuntimeActivity::new(Instant::now());
        if speaking {
            activity.note_candidate_voice_activity(true, Instant::now());
            activity.note_candidate_voice(Instant::now());
        }
        let state = &mut fixture.turn.state;
        state.code = "def solve(): return 2".into();
        state.last_test_run = Some(serde_json::json!({"passed": 1, "total": 3}));
        fixture.tick().await;
        fixture.tick().await;
        assert_eq!(fixture.turn.state.test_run_untold(), !speaking);
        assert_eq!(fixture.turn.state.code_shown.contains("return 2"), speaking);
        assert_eq!(fixture.finish().await.len(), 1 + usize::from(speaking));
    }
}

/// A hold that runs out asks for a check-in, which would be answered without
/// the run the hold kept unless that goes first. The socket still counts as
/// busy with the reply the hold cut off, which nobody hears.
#[tokio::test]
async fn a_check_in_follows_the_run_its_hold_kept() {
    let mut fixture = TickFixture::new(1500, 5).await;
    fixture.gemini.shutdown().await.unwrap();
    (fixture.gemini, fixture.server) = fake_recording_socket(None, 16).await;
    fixture.gemini.send_text("Cut off.").await.unwrap();
    fixture.turn.activity = RuntimeActivity::new(Instant::now());
    let state = &mut fixture.turn.state;
    let held = Duration::from_secs(crate::agent::THINKING_CHECK_IN_S);
    state.declare_thinking(Instant::now() - held, 1);
    let run = serde_json::json!({"passed": 1, "total": 3});
    let topic = crate::runtime::TOPIC_TEST_RESULTS;
    let quiet = crate::agent::apply_data_event(state, topic, &run, 5.0);
    assert!(quiet.held_context.is_none() && state.test_run_untold());
    fixture.tick().await;
    assert!(!fixture.turn.state.test_run_untold());
    let sent = fixture.finish().await;
    let place = |text: &str| {
        let mut frames = sent.iter();
        frames.position(|frame| frame.to_string().contains(text))
    };
    let (told, asked) = (place("1/3 cases"), place("silent for 2 minutes"));
    assert!(told.is_some() && told < asked, "{sent:?}");
}
