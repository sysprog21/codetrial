#[test]
fn the_interview_ending_message_is_the_shape_the_page_parses() {
    // tests/browser/turn-taking.test.js feeds these same bytes to
    // `receiveControl`.
    assert_eq!(
        crate::livekit::session::wrap_up::interview_ending_message("interview_complete")
            .to_string(),
        r#"{"reason":"interview_complete","type":"interview_ending"}"#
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
    let config = g2_fixture_config();
    let keys = Arc::new(GeminiKeys::from_config(&config));
    let boot = crate::runtime::bootstrap(&config, "interview-ending-order", Some("two-sum"), 45);

    let (sdk_room, _sdk_events, _arrive, sdk_server) =
        crate::livekit::tests::startup::publication::candidate_room("candidate", "{}", true).await;
    let candidate = sdk_room.remote_participants().into_values().next().unwrap();
    let _ = sdk_room.close().await;
    let _ = sdk_server.await;

    let report_started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let report_flag = Arc::clone(&report_started);
    let report_app = axum::Router::new().route(
        "/",
        axum::routing::post(move || {
            let report_flag = Arc::clone(&report_flag);
            async move {
                report_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                std::future::pending::<axum::http::StatusCode>().await
            }
        }),
    );
    let report_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let report_endpoint = format!("http://{}/", report_listener.local_addr().unwrap());
    let _report_scope =
        crate::gemini::tests::ScopedReport::register(boot.room_name, &report_endpoint).unwrap();
    let report_server = tokio::spawn(async move {
        axum::serve(report_listener, report_app).await.unwrap();
    });

    let (ws_listener, ws_endpoint) = listener().await;
    let farewell_text = "Thanks for walking through your solution today.";
    let peer = tokio::spawn(async move {
        let (socket, _) = ws_listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
        socket.next().await.unwrap().unwrap();
        socket
            .send(Message::Text(r#"{"setupComplete":{}}"#.into()))
            .await
            .unwrap();
        let _wrap_up = socket.next().await.unwrap().unwrap();
        let chunk = serde_json::json!({
            "serverContent": {
                "outputTranscription": { "text": farewell_text }
            }
        });
        socket
            .send(Message::Text(chunk.to_string().into()))
            .await
            .unwrap();
        socket
            .send(Message::Text(
                r#"{"serverContent":{"turnComplete":true}}"#.into(),
            ))
            .await
            .unwrap();
        let _ = socket.close(None).await;
    });

    let mut gemini = crate::livekit::tests::fixture_session_at(&ws_endpoint, &keys, &boot, None)
        .await
        .unwrap();
    let mut turn = hold_turn(RuntimeState::default());
    let (mut output, _frames) = test_output_audio();
    let mut board = Board::new();
    let mut media = CandidateMedia::new();
    let (room, recorder) = room_link::RoomLink::recording(boot.room_name);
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

    let watcher_recorder = Arc::clone(&recorder);
    let watcher_report = Arc::clone(&report_started);
    let watcher = tokio::spawn(async move {
        let mut collected = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        let mut saw_ending_before_report = false;
        while tokio::time::Instant::now() < deadline {
            collected.extend(watcher_recorder.take());
            let has_ending = collected.iter().any(|event| {
                matches!(
                    event,
                    room_link::Sent::Data { message, .. }
                        if message["type"] == "interview_ending"
                            && message["reason"] == "interview_complete"
                )
            });
            let has_farewell = collected.iter().any(|event| {
                matches!(
                    event,
                    room_link::Sent::Text { topic, text, .. }
                        if topic == crate::runtime::TOPIC_TRANSCRIPTION
                            && text.contains(farewell_text)
                )
            });
            if has_ending && !watcher_report.load(std::sync::atomic::Ordering::SeqCst) {
                saw_ending_before_report = true;
            }
            if has_ending
                && has_farewell
                && watcher_report.load(std::sync::atomic::Ordering::SeqCst)
            {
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
        (collected, saw_ending_before_report)
    });

    let mut context = turn.context(&mut output, &mut gemini, &mut board, &mut media);
    let flow = tokio::time::timeout(
        Duration::from_secs(5),
        packets::finish_interview(
            &room,
            &mut context,
            interview,
            "interview_complete".to_string(),
        ),
    )
    .await
    .expect("finish_interview should complete within timeout")
    .unwrap();
    assert!(flow.is_break());

    let (mut sent, _saw_ending_before_report) = watcher.await.unwrap();
    sent.extend(recorder.take());
    report_server.abort();
    let _ = peer.await;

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
    let farewell_idx = sent
        .iter()
        .position(|event| {
            matches!(
                event,
                room_link::Sent::Text { topic, text, .. }
                    if topic == crate::runtime::TOPIC_TRANSCRIPTION
                        && text.contains(farewell_text)
            )
        })
        .expect("wrap-up farewell transcript chunk must be recorded");
    let ack_idx = sent
        .iter()
        .position(|event| {
            matches!(
                event,
                room_link::Sent::Data { message, .. } if message["type"] == "skip_report_ack"
            )
        })
        .expect("skip_report_ack must be recorded after report generation starts");

    assert!(
        report_started.load(std::sync::atomic::Ordering::SeqCst),
        "report generation must have started"
    );
    assert!(
        ending_idx < farewell_idx,
        "interview_ending ({ending_idx}) must precede wrap-up transcript ({farewell_idx}): {sent:?}"
    );
    assert!(
        ending_idx < ack_idx,
        "interview_ending ({ending_idx}) must precede report exit ({ack_idx}): {sent:?}"
    );
}
