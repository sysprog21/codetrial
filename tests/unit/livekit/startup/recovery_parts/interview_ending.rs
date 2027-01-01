type PeerSocket = tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>;

async fn peer_send_transcript(socket: &mut PeerSocket, text: &str) {
    let payload = serde_json::json!({
        "serverContent": {
            "outputTranscription": { "text": text }
        }
    });
    socket
        .send(Message::Text(payload.to_string().into()))
        .await
        .unwrap();
}

async fn peer_send_audio(socket: &mut PeerSocket) {
    let pcm = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [0u8; 960]);
    let audio = serde_json::json!({
        "serverContent": {
            "modelTurn": {
                "parts": [{
                    "inlineData": {
                        "mimeType": "audio/pcm;rate=24000",
                        "data": pcm,
                    }
                }]
            }
        }
    });
    socket
        .send(Message::Text(audio.to_string().into()))
        .await
        .unwrap();
}

async fn peer_send_turn_complete(socket: &mut PeerSocket) {
    socket
        .send(Message::Text(
            r#"{"serverContent":{"turnComplete":true}}"#.into(),
        ))
        .await
        .unwrap();
}

async fn peer_send_interrupted(socket: &mut PeerSocket) {
    socket
        .send(Message::Text(
            r#"{"serverContent":{"interrupted":true}}"#.into(),
        ))
        .await
        .unwrap();
}

async fn peer_recv_wrap_up(socket: &mut PeerSocket) {
    while let Some(frame) = socket.next().await {
        let frame = frame.unwrap();
        if let Message::Text(text) = frame
            && text.contains("[SYSTEM EVENT] The interview is over because")
        {
            return;
        }
    }
    panic!("peer socket closed before receiving the wrap-up prompt");
}

/// Returns whether any transcription segment containing `needle` was sent, and
/// if so whether any matching segment carried `codetrial.closing = "true"`.
fn transcript(sent: &[room_link::Sent], needle: &str) -> Option<bool> {
    let mut found = false;
    for event in sent {
        if let room_link::Sent::Text {
            topic,
            text,
            attributes,
            ..
        } = event
            && topic == crate::runtime::TOPIC_TRANSCRIPTION
            && text.contains(needle)
        {
            found = true;
            if attributes.get("codetrial.closing").map(String::as_str) == Some("true") {
                return Some(true);
            }
        }
    }
    found.then_some(false)
}

fn transcript_pos(sent: &[room_link::Sent], needle: &str, closing: bool) -> Option<usize> {
    sent.iter().position(|event| {
        matches!(
            event,
            room_link::Sent::Text {
                topic,
                text,
                attributes,
                ..
            } if topic == crate::runtime::TOPIC_TRANSCRIPTION
                && text.contains(needle)
                && if closing {
                    attributes.get("codetrial.closing").map(String::as_str) == Some("true")
                } else {
                    !attributes.contains_key("codetrial.closing")
                }
        )
    })
}

fn spawn_skip_report_when(
    recorder: Arc<room_link::Recorder>,
    sent: Arc<std::sync::Mutex<Vec<room_link::Sent>>>,
    room_tx: mpsc::UnboundedSender<RoomEvent>,
    candidate: ::livekit::participant::RemoteParticipant,
    ready: impl Fn(&[room_link::Sent]) -> bool + Send + 'static,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline {
            let done = {
                let mut sent = sent.lock().unwrap();
                sent.extend(recorder.take());
                ready(&sent)
            };
            if done {
                let _ = room_tx.send(RoomEvent::DataReceived {
                    payload: Arc::new(
                        serde_json::to_vec(&serde_json::json!({"type": "skip_report"})).unwrap(),
                    ),
                    topic: Some(crate::runtime::TOPIC_CONTROL.into()),
                    kind: ::livekit::DataPacketKind::Reliable,
                    participant: Some(candidate),
                });
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
}

struct EndingHarness {
    room_name: String,
    candidate: ::livekit::participant::RemoteParticipant,
    room: room_link::RoomLink,
    recorder: Arc<room_link::Recorder>,
    shared_sent: Arc<std::sync::Mutex<Vec<room_link::Sent>>>,
    report_start_idx: Arc<std::sync::Mutex<Option<usize>>>,
    _report_scope: crate::gemini::tests::ScopedReport,
    report_server: tokio::task::JoinHandle<()>,
}

async fn pending_report_harness(room_name: &str) -> EndingHarness {
    let (sdk_room, _sdk_events, _arrive, sdk_server) =
        crate::livekit::tests::startup::publication::candidate_room("candidate", "{}", true).await;
    let candidate = sdk_room.remote_participants().into_values().next().unwrap();
    let _ = sdk_room.close().await;
    let _ = sdk_server.await;

    let (room, recorder) = room_link::RoomLink::recording(room_name);
    let shared_sent = Arc::new(std::sync::Mutex::new(Vec::<room_link::Sent>::new()));
    let report_start_idx = Arc::new(std::sync::Mutex::new(None::<usize>));

    let report_recorder = Arc::clone(&recorder);
    let report_sent = Arc::clone(&shared_sent);
    let report_idx_handle = Arc::clone(&report_start_idx);
    let report_app = axum::Router::new().route(
        "/",
        axum::routing::post(move || {
            let report_recorder = Arc::clone(&report_recorder);
            let report_sent = Arc::clone(&report_sent);
            let report_idx_handle = Arc::clone(&report_idx_handle);
            async move {
                {
                    let mut sent = report_sent.lock().unwrap();
                    sent.extend(report_recorder.take());
                    report_idx_handle.lock().unwrap().get_or_insert(sent.len());
                }
                std::future::pending::<axum::http::StatusCode>().await
            }
        }),
    );
    let report_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let report_endpoint = format!("http://{}/", report_listener.local_addr().unwrap());
    let _report_scope =
        crate::gemini::tests::ScopedReport::register(room_name, &report_endpoint).unwrap();
    let report_server = tokio::spawn(async move {
        axum::serve(report_listener, report_app).await.unwrap();
    });

    EndingHarness {
        room_name: room_name.to_string(),
        candidate,
        room,
        recorder,
        shared_sent,
        report_start_idx,
        _report_scope,
        report_server,
    }
}

impl EndingHarness {
    async fn run<F, Fut>(
        self,
        script: F,
        reason: &str,
        prime: impl FnOnce(&mut crate::livekit::session::GeminiEventContext<'_>),
    ) -> Vec<room_link::Sent>
    where
        F: FnOnce(PeerSocket) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        self.run_buffered(script, reason, 0, None, None, |ctx, _| prime(ctx))
            .await
    }

    async fn run_buffered<F, Fut>(
        self,
        script: F,
        reason: &str,
        buffer_events: usize,
        ready_rx: Option<tokio::sync::oneshot::Receiver<()>>,
        sleep_after_first: Option<Duration>,
        prime: impl FnOnce(&mut crate::livekit::session::GeminiEventContext<'_>, Option<Instant>),
    ) -> Vec<room_link::Sent>
    where
        F: FnOnce(PeerSocket) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        let config = g2_fixture_config();
        let keys = Arc::new(GeminiKeys::from_config(&config));
        let boot = crate::runtime::bootstrap(&config, &self.room_name, Some("two-sum"), 45);
        let (ws_listener, ws_endpoint) = listener().await;
        let peer = tokio::spawn(async move {
            let (socket, _) = ws_listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            socket.next().await.unwrap().unwrap();
            socket
                .send(Message::Text(r#"{"setupComplete":{}}"#.into()))
                .await
                .unwrap();
            script(socket).await;
        });

        let mut gemini =
            crate::livekit::tests::fixture_session_at(&ws_endpoint, &keys, &boot, None)
                .await
                .unwrap();
        let mut turn = hold_turn(RuntimeState::default());
        let (mut output, _frames) = test_output_audio();
        let mut board = Board::new();
        let mut media = CandidateMedia::new();
        let (room_tx, room_rx) = mpsc::unbounded_channel();
        let events = tokio::sync::Mutex::new(room_rx.into());
        let interview = InterviewContext {
            config: &config,
            keys: &keys,
            boot: &boot,
            live_endpoint: None,
            started_at: Instant::now(),
            candidate_identity: "candidate",
            events: &events,
            slot: None,
        };

        let watcher_report = Arc::clone(&self.report_start_idx);
        let watcher = spawn_skip_report_when(
            Arc::clone(&self.recorder),
            Arc::clone(&self.shared_sent),
            room_tx,
            self.candidate,
            move |sent| {
                let has_closing = sent.iter().any(|event| {
                    matches!(
                        event,
                        room_link::Sent::Text {
                            topic,
                            attributes,
                            ..
                        } if topic == crate::runtime::TOPIC_TRANSCRIPTION
                            && attributes.get("codetrial.closing").map(String::as_str)
                                == Some("true")
                            && attributes.get("lk.transcription_final").map(String::as_str)
                                == Some("true")
                    )
                });
                has_closing && watcher_report.lock().unwrap().is_some()
            },
        );

        if let Some(rx) = ready_rx {
            rx.await.unwrap();
        }
        let mut first_buffered_at = None;
        for i in 0..buffer_events {
            let at = gemini
                .buffer_next_event()
                .await
                .expect("expected pre-prompt event to be buffered");
            if i == 0 {
                first_buffered_at = Some(at);
            }
        }
        if let (Some(first_at), Some(wait)) = (first_buffered_at, sleep_after_first) {
            tokio::time::sleep_until((first_at + wait).into()).await;
        }

        let mut context = turn.context(&mut output, &mut gemini, &mut board, &mut media);
        prime(&mut context, first_buffered_at);

        let flow = tokio::time::timeout(
            Duration::from_secs(5),
            packets::finish_interview(&self.room, &mut context, interview, reason.to_string()),
        )
        .await
        .expect("finish_interview should complete within timeout")
        .unwrap();
        assert!(flow.is_break());
        watcher.await.unwrap();
        let mut sent = self.shared_sent.lock().unwrap().clone();
        sent.extend(self.recorder.take());
        self.report_server.abort();
        peer.abort();
        if let Err(error) = peer.await
            && error.is_panic()
        {
            std::panic::resume_unwind(error.into_panic());
        }
        sent
    }
}

#[test]
fn the_interview_ending_message_is_the_shape_the_page_parses() {
    let path = "tests/fixtures/interview-ending.json";
    let rendered = format!(
        "{}\n",
        serde_json::to_string_pretty(&packets::interview_ending_message("interview_complete"))
            .unwrap()
    );
    if std::env::var_os("CODETRIAL_UPDATE_FIXTURES").is_some() {
        std::fs::write(path, &rendered).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        rendered,
        "regenerate with CODETRIAL_UPDATE_FIXTURES=1"
    );
}

/// The `interview_ending` control notice must reach the room before the
/// wrap-up turn's first transcript chunk and before report generation starts,
/// so the page retires pre-end captions before Jim's farewell stream opens.
/// `RoomLink::recording` cannot hand out a live connection for
/// `publish_with_recovery`, so once both the farewell transcript and the
/// report HTTP request are observed, a `skip_report` packet ends the wait
/// cleanly.
#[tokio::test]
async fn interview_ending_precedes_wrap_up_transcript_and_report() {
    let harness = pending_report_harness("interview-ending-order").await;
    let report_start_idx = Arc::clone(&harness.report_start_idx);
    let prior_text = "Earlier prompt before wrap-up.";
    let leftover_text = "Still finishing the previous thought.";
    let farewell_text = "Thanks for walking through your solution today.";

    let sent = harness
        .run(
            move |mut socket| async move {
                peer_send_transcript(&mut socket, leftover_text).await;
                peer_send_turn_complete(&mut socket).await;
                peer_recv_wrap_up(&mut socket).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "interview_complete",
            |context| {
                // Left open, so only `close_turns` inside `finish_assessment`
                // publishes it.
                let _ = context
                    .turns
                    .record_interviewer(&mut context.state.transcript, prior_text);

                // Simulate a pre-end generation still producing when the
                // interview ends, so `send_wrap_up_and_wait` drains it and its
                // grace before sending the farewell.
                context.activity.generating = true;
            },
        )
        .await;

    let prior_idx = transcript_pos(&sent, prior_text, false)
        .expect("pre-end transcript segment must be flushed");
    let ending_idx = sent
        .iter()
        .position(|event| {
            matches!(
                event,
                room_link::Sent::Data { message, .. }
                    if message["type"] == "interview_ending"
                        && message["reason"] == "interview_complete"
            )
        })
        .expect("interview_ending control packet must be recorded");
    let leftover_idx = transcript_pos(&sent, leftover_text, false)
        .expect("leftover pre-end chunk must stay untagged");
    let farewell_idx = transcript_pos(&sent, farewell_text, true).expect(
        "wrap-up farewell transcript chunk must carry codetrial.closing without trailing old text",
    );
    let report_idx = report_start_idx
        .lock()
        .unwrap()
        .expect("report generation request must have arrived");
    let ack_idx = sent
        .iter()
        .position(|event| {
            matches!(
                event,
                room_link::Sent::Data { message, .. } if message["type"] == "skip_report_ack"
            )
        })
        .expect("skip_report_ack must be recorded after report generation starts");

    assert_eq!(transcript(&sent, leftover_text), Some(false));
    assert_eq!(transcript(&sent, farewell_text), Some(true));
    assert!(
        prior_idx < ending_idx,
        "pre-end transcript ({prior_idx}) must precede interview_ending ({ending_idx}): {sent:?}"
    );
    assert!(
        ending_idx < leftover_idx && leftover_idx < farewell_idx,
        "interview_ending ({ending_idx}) must precede untagged leftover ({leftover_idx}) and tagged farewell ({farewell_idx}): {sent:?}"
    );
    assert!(
        ending_idx < report_idx,
        "interview_ending ({ending_idx}) must precede report generation start ({report_idx}): {sent:?}"
    );
    assert!(
        ending_idx < ack_idx,
        "interview_ending ({ending_idx}) must precede report exit ({ack_idx}): {sent:?}"
    );
}

#[tokio::test]
async fn late_transcript_after_completed_turn_is_not_tagged_closing() {
    let harness = pending_report_harness("interview-ending-late-transcript").await;
    let trailing_text = "Trailing words from the finished turn.";
    let farewell_text = "Thanks for joining today.";
    let (trailing_sent_tx, trailing_sent_rx) = tokio::sync::oneshot::channel();

    let sent = harness
        .run_buffered(
            move |mut socket| async move {
                // Send the trailing outputTranscription of the completed turn
                // before `finish_interview` runs, so it sits buffered in the
                // events channel while the grace expires in wall-clock time.
                peer_send_transcript(&mut socket, trailing_text).await;
                let _ = trailing_sent_tx.send(());
                peer_recv_wrap_up(&mut socket).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            1,
            Some(trailing_sent_rx),
            Some(Duration::from_millis(100)),
            |context, first_at| {
                // Anchor `turn_completed_at` to the receipt instant so the
                // chunk is deterministically inside `LATE_TRANSCRIPT_GRACE`,
                // while wall-clock time has already passed the grace end before
                // `finish_interview` drains it.
                let turn_completed_at = first_at.unwrap()
                    - crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                    + Duration::from_millis(50);
                context.activity.generating = false;
                context.activity.last_user_speech = turn_completed_at;
                context.activity.turn_completed_at = Some(turn_completed_at);
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, trailing_text),
        Some(false),
        "trailing transcript must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let trailing_idx = transcript_pos(&sent, trailing_text, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        trailing_idx < farewell_idx,
        "untagged trailing transcript ({trailing_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// A farewell whose opening `outputTranscription` arrives before its first
/// audio chunk while still inside `LATE_TRANSCRIPT_GRACE` must not be sealed as
/// an untagged pre-end segment. Keeping the post-prompt segment open across
/// `mark_closing` lets its final publish carry `codetrial.closing` with the
/// full goodbye from its first word.
#[tokio::test]
async fn farewell_transcript_before_audio_after_grace_is_tagged_closing() {
    let harness = pending_report_harness("interview-ending-farewell-early-transcript").await;
    let farewell_opening = "Thanks for taking the time";
    let farewell_tail = "to walk through your solution today.";

    let sent = harness
        .run(
            move |mut socket| async move {
                peer_recv_wrap_up(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_opening).await;
                tokio::time::sleep(Duration::from_millis(20)).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, &format!(" {farewell_tail}")).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            |context| {
                // Jim's previous turn just finished; the pre-prompt drain waits
                // out `LATE_TRANSCRIPT_GRACE` before sending the farewell
                // prompt.
                context.activity.generating = false;
                context.activity.turn_completed_at = Some(Instant::now());
            },
        )
        .await;

    let tagged_farewell = sent.iter().find(|event| {
        matches!(
            event,
            room_link::Sent::Text {
                topic,
                text,
                attributes,
                ..
            } if topic == crate::runtime::TOPIC_TRANSCRIPTION
                && text.contains(farewell_opening)
                && text.contains(farewell_tail)
                && attributes.get("codetrial.closing").map(String::as_str) == Some("true")
        )
    });
    assert!(
        tagged_farewell.is_some(),
        "farewell must stay in one closing-tagged segment from its first word: {sent:?}"
    );
    assert_eq!(transcript(&sent, farewell_opening), Some(true));
}

/// When the interview ends while a turn is still generating, the pre-prompt
/// drain waits for that turn's `TurnComplete` and `LATE_TRANSCRIPT_GRACE`
/// before calling `begin_closing` and sending the farewell prompt. A
/// transcript-first farewell therefore keeps its opening words tagged
/// `codetrial.closing` from the first word.
#[tokio::test]
async fn farewell_transcript_before_audio_after_behind_turn_is_tagged_closing() {
    let harness = pending_report_harness("interview-ending-behind-turn-early-transcript").await;
    let leftover_text = "Finishing the previous explanation.";
    let farewell_opening = "Thanks for walking through your solution";
    let farewell_tail = " and have a great rest of your day.";

    let sent = harness
        .run(
            move |mut socket| async move {
                peer_send_transcript(&mut socket, leftover_text).await;
                peer_send_turn_complete(&mut socket).await;
                peer_recv_wrap_up(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_opening).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_tail).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            |context| {
                let _ = context.turns.record_interviewer(
                    &mut context.state.transcript,
                    "Opening of the old question.",
                );
                context.activity.generating = true;
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, leftover_text),
        Some(false),
        "leftover text must remain untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_opening),
        Some(true),
        "farewell opening must be tagged codetrial.closing: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_tail.trim()),
        Some(true),
        "post-audio farewell tail must be tagged codetrial.closing: {sent:?}"
    );
}
