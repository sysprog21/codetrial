/// When the end lands inside `LATE_TRANSCRIPT_GRACE` with nothing generating,
/// `send_wrap_up_and_wait` waits for the grace window to pass before sending
/// the farewell prompt while handling arriving events untagged. A trailing
/// `outputTranscription` from the prior turn therefore stays untagged even
/// when the farewell audio arrives immediately after the prompt.
#[tokio::test]
async fn late_transcript_during_pre_prompt_grace_stays_untagged_before_farewell() {
    let harness = pending_report_harness("interview-ending-late-after-prompt").await;
    let late_tail = "Late tail of the previous question after prompt.";
    let farewell_text = "Thanks for your time today.";

    let sent = harness
        .run(
            move |mut socket| async move {
                peer_send_transcript(&mut socket, late_tail).await;
                peer_recv_wrap_up(&mut socket).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            |context| {
                let turn_completed_at = Instant::now()
                    - crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                    + Duration::from_millis(120);
                context.activity.generating = false;
                context.activity.last_user_speech = turn_completed_at;
                context.activity.turn_completed_at = Some(turn_completed_at);
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, late_tail),
        Some(false),
        "late tail must never be tagged codetrial.closing: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let tail_idx = transcript_pos(&sent, late_tail, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        tail_idx < farewell_idx,
        "untagged late tail ({tail_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// When an active turn finishes near the drain deadline so its
/// `LATE_TRANSCRIPT_GRACE` extends past `drain_deadline`,
/// `send_wrap_up_and_wait` must still wait out the bounded grace (replaying
/// late transcripts untagged) and then send the tagged farewell rather than
/// returning early without a goodbye.
#[tokio::test]
async fn turn_completing_near_drain_deadline_waits_out_grace_and_sends_farewell() {
    let late_tail = "Late tail arriving after drain_deadline inside grace.";
    let farewell_opening = "Thanks for taking the time";
    let farewell_tail = " to walk through your solution today.";

    let sent = run_wrap_up_only(
        "interview-ending-turn-near-drain-deadline",
        move |mut socket| async move {
            // Active turn finishes 7 s in, pushing its 2 s grace to ~9 s (past
            // the 8 s drain_deadline). A late transcript arriving past 8 s must
            // still stay untagged, and the farewell prompt must still follow
            // once grace elapses.
            peer_send_audio(&mut socket).await;
            tokio::time::sleep(Duration::from_secs(7)).await;
            peer_send_turn_complete(&mut socket).await;
            tokio::time::sleep(Duration::from_millis(1200)).await;
            peer_send_transcript(&mut socket, late_tail).await;

            peer_recv_wrap_up(&mut socket).await;

            peer_send_transcript(&mut socket, farewell_opening).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, farewell_tail).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, late_tail),
        Some(false),
        "late tail arriving inside grace past drain_deadline must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_opening),
        Some(true),
        "farewell opening must still be sent and tagged codetrial.closing: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_tail.trim()),
        Some(true),
        "farewell tail must be tagged codetrial.closing: {sent:?}"
    );
    let tail_idx = transcript_pos(&sent, late_tail, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_opening, true).unwrap();
    assert!(
        tail_idx < farewell_idx,
        "untagged late tail ({tail_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// When `time_up` arrives with no `turn_completed_at` (for example after an
/// interruption) and a new reply's
/// audio and transcript already buffered, draining that transcript before the
/// wrap-up prompt must not clear `generating`. The rest of that reply stays
/// untagged and `finish_interview` still waits for the actual farewell.
#[tokio::test]
async fn buffered_reply_during_pre_prompt_drain_is_not_tagged_closing() {
    let harness = pending_report_harness("interview-ending-buffered-reply").await;
    let reply_part_1 = "Let me check that edge case first.";
    let reply_part_2 = "Yes, empty input returns zero.";
    let farewell_text = "Thanks for your time today.";
    let (buffered_sent_tx, buffered_sent_rx) = tokio::sync::oneshot::channel();

    let sent = harness
        .run_buffered(
            move |mut socket| async move {
                // Buffer the opening audio and transcript of a real reply
                // before `finish_interview` runs.
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, reply_part_1).await;
                let _ = buffered_sent_tx.send(());

                // Finish the in-progress reply first; the pre-prompt drain
                // holds the wrap-up prompt until it completes and its grace
                // elapses.
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, reply_part_2).await;
                peer_send_turn_complete(&mut socket).await;

                peer_recv_wrap_up(&mut socket).await;

                // Now send the actual farewell turn.
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            2,
            Some(buffered_sent_rx),
            None,
            |context, _| {
                context.activity.generating = false;
                context.activity.turn_completed_at = None;
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, reply_part_1),
        Some(false),
        "buffered reply opening must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, reply_part_2),
        Some(false),
        "rest of in-progress reply must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let reply_tail_idx = transcript_pos(&sent, reply_part_2, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        reply_tail_idx < farewell_idx,
        "untagged reply tail ({reply_tail_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// When the pre-prompt drain consumes a newly completed reply whose audio and
/// `TurnComplete` were already buffered, the drain loop must re-read
/// `late_transcript_ends_at()` so that reply gets its own grace window and its
/// trailing transcript stays untagged instead of landing behind
/// `begin_closing`.
#[tokio::test]
async fn buffered_completed_reply_trailing_transcript_stays_untagged_before_farewell() {
    let harness = pending_report_harness("interview-ending-buffered-completed-reply").await;
    let trailing_reply = "That covers the time complexity.";
    let farewell_text = "Thanks for joining today.";
    let (buffered_sent_tx, buffered_sent_rx) = tokio::sync::oneshot::channel();

    let sent = harness
        .run_buffered(
            move |mut socket| async move {
                peer_send_audio(&mut socket).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = buffered_sent_tx.send(());

                // Trailing transcript of the buffered reply arrives shortly
                // after its TurnComplete, while the refreshed grace window is
                // running.
                tokio::time::sleep(Duration::from_millis(20)).await;
                peer_send_transcript(&mut socket, trailing_reply).await;

                peer_recv_wrap_up(&mut socket).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            2,
            Some(buffered_sent_rx),
            None,
            |context, first_at| {
                let turn_completed_at = first_at.unwrap()
                    - crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                    - Duration::from_secs(1);
                context.activity.generating = false;
                context.activity.turn_completed_at = Some(turn_completed_at);
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, trailing_reply),
        Some(false),
        "trailing transcript of buffered completed reply must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let reply_idx = transcript_pos(&sent, trailing_reply, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        reply_idx < farewell_idx,
        "untagged reply tail ({reply_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// When the candidate interrupts Jim and `time_up` arrives before the cut
/// reply's tail `TurnComplete` and late transcript hit the socket,
/// `turn_completed_at` stays `None` (the swallowed `InterruptedTail` does not
/// stamp it) while `interrupted_turn_pending` is armed. Starting the
/// pre-prompt drain with `LATE_TRANSCRIPT_GRACE` and replaying non-generating
/// transcripts via `replay_trailing` keeps the delayed transcript untagged
/// without setting `generating`, and holds the wrap-up prompt for the full
/// grace window.
#[tokio::test]
async fn interrupted_delayed_late_transcript_before_wrap_up_stays_untagged() {
    let harness = pending_report_harness("interview-ending-interrupted-delayed-tail").await;
    let sent_for_peer = Arc::clone(&harness.shared_sent);
    let ending_seen = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let peer_ending_seen = Arc::clone(&ending_seen);
    let early_wrap_up = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let peer_early_wrap_up = Arc::clone(&early_wrap_up);
    let wrap_up_wait = Arc::new(std::sync::Mutex::new(None::<Duration>));
    let peer_wrap_up_wait = Arc::clone(&wrap_up_wait);
    let old_tail = "Delayed tail of the interrupted turn.";
    let farewell_text = "Thanks for joining today.";

    let sent = harness
        .run(
            move |mut socket| async move {
                // Wait until `interview_ending` is recorded so setup and
                // `finish_assessment` finish before timing the pre-prompt
                // drain.
                let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
                while tokio::time::Instant::now() < wait_deadline {
                    let seen = sent_for_peer.lock().unwrap().iter().any(|event| {
                        matches!(
                            event,
                            room_link::Sent::Data { message, .. }
                                if message["type"] == "interview_ending"
                        )
                    });
                    if seen {
                        peer_ending_seen.store(true, std::sync::atomic::Ordering::SeqCst);
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                let drain_started_at = Instant::now();

                // A buggy `Instant::now()` deadline exits the drain immediately
                // and sends the wrap-up prompt before the delayed tail arrives.
                let got_wrap_up = tokio::select! {
                    msg = socket.next() => {
                        if msg.is_some() {
                            peer_early_wrap_up.store(true, std::sync::atomic::Ordering::SeqCst);
                            *peer_wrap_up_wait.lock().unwrap() = Some(drain_started_at.elapsed());
                        }
                        true
                    }
                    _ = tokio::time::sleep(Duration::from_millis(100)) => false,
                };

                // Send the swallowed tail `turnComplete` before the cut reply's
                // late `outputTranscription` (the trailing order) so
                // `turn_completed_at` stays `None` when the transcript arrives.
                peer_send_turn_complete(&mut socket).await;
                peer_send_transcript(&mut socket, old_tail).await;

                if !got_wrap_up {
                    peer_recv_wrap_up(&mut socket).await;
                    *peer_wrap_up_wait.lock().unwrap() = Some(drain_started_at.elapsed());
                }
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            |context| {
                context.activity.generating = false;
                context.activity.turn_completed_at = None;
                context.activity.socket.interrupted_turn_pending = true;
            },
        )
        .await;

    assert!(
        ending_seen.load(std::sync::atomic::Ordering::SeqCst),
        "interview_ending should be recorded before sending the delayed tail"
    );
    assert!(
        !early_wrap_up.load(std::sync::atomic::Ordering::SeqCst),
        "wrap-up prompt must not arrive before the delayed tail is sent"
    );
    let waited = wrap_up_wait
        .lock()
        .unwrap()
        .expect("wrap-up prompt should be received after LATE_TRANSCRIPT_GRACE");
    assert!(
        waited >= crate::livekit::turn::LATE_TRANSCRIPT_GRACE - Duration::from_millis(250),
        "wrap-up prompt arrived too early ({waited:?}); expected close to full {:?}",
        crate::livekit::turn::LATE_TRANSCRIPT_GRACE
    );
    assert_eq!(
        transcript(&sent, old_tail),
        Some(false),
        "delayed tail of interrupted turn must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let old_idx = transcript_pos(&sent, old_tail, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        old_idx < farewell_idx,
        "untagged delayed tail ({old_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}
/// When the interview ends mid-turn, a late `outputTranscription` arriving
/// inside `LATE_TRANSCRIPT_GRACE` after that active turn's `turnComplete` is
/// held and flushed untagged before `begin_closing` when farewell audio
/// arrives,
/// so the farewell starts a separate `codetrial.closing` segment.
#[tokio::test]
async fn mid_turn_late_transcript_after_turn_complete_stays_untagged_before_farewell() {
    let harness = pending_report_harness("interview-ending-mid-turn-late").await;
    let late_tail = "That finishes the active explanation.";
    let farewell_text = "Thanks for joining today.";

    let sent = harness
        .run(
            move |mut socket| async move {
                // Active turn completes, then its trailing transcript arrives
                // inside `LATE_TRANSCRIPT_GRACE` before the wrap-up prompt goes
                // out.
                peer_send_turn_complete(&mut socket).await;
                peer_send_transcript(&mut socket, late_tail).await;
                peer_recv_wrap_up(&mut socket).await;
                peer_send_audio(&mut socket).await;
                peer_send_transcript(&mut socket, farewell_text).await;
                peer_send_turn_complete(&mut socket).await;
                let _ = socket.close(None).await;
                while socket.next().await.is_some() {}
            },
            "time_up",
            |context| {
                context.activity.generating = true;
            },
        )
        .await;

    assert_eq!(
        transcript(&sent, late_tail),
        Some(false),
        "late tail of active turn must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
    let tail_idx = transcript_pos(&sent, late_tail, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_text, true).unwrap();
    assert!(
        tail_idx < farewell_idx,
        "untagged late tail ({tail_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

async fn run_wrap_up_only<F, Fut>(room_name: &'static str, script: F) -> Vec<room_link::Sent>
where
    F: FnOnce(PeerSocket) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    run_wrap_up_with_activity(room_name, |activity| activity.generating = true, script).await
}

async fn run_wrap_up_with_activity<P, F, Fut>(
    room_name: &'static str,
    prime: P,
    script: F,
) -> Vec<room_link::Sent>
where
    P: FnOnce(&mut crate::livekit::turn::RuntimeActivity),
    F: FnOnce(PeerSocket) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let config = g2_fixture_config();
    let keys = Arc::new(GeminiKeys::from_config(&config));
    let boot = crate::runtime::bootstrap(&config, room_name, Some("two-sum"), 45);
    let EndingHarness {
        room,
        recorder,
        _report_scope,
        report_server,
        ..
    } = pending_report_harness(boot.room_name).await;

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

    let mut gemini = crate::livekit::tests::fixture_session_at(&ws_endpoint, &keys, &boot, None)
        .await
        .unwrap();
    let mut turn = hold_turn(RuntimeState::default());
    let (mut output, _frames) = test_output_audio();
    let mut board = Board::new();
    let mut media = CandidateMedia::new();
    let mut context = turn.context(&mut output, &mut gemini, &mut board, &mut media);
    prime(context.activity);

    tokio::time::timeout(
        Duration::from_secs(12),
        crate::livekit::session::send_wrap_up_and_wait(&room, &mut context, "time_up"),
    )
    .await
    .expect("send_wrap_up_and_wait should complete within timeout")
    .unwrap();
    context.transcripts.flush(Duration::from_secs(2)).await;
    let sent = recorder.take();
    report_server.abort();
    peer.abort();
    if let Err(error) = peer.await
        && error.is_panic()
    {
        std::panic::resume_unwind(error.into_panic());
    }
    sent
}

#[tokio::test]
async fn interrupted_tail_turn_complete_does_not_end_before_farewell_audio() {
    let farewell_text = "Goodbye and good luck.";
    let farewell_audio_sent = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let peer_audio_sent = Arc::clone(&farewell_audio_sent);

    let sent = run_wrap_up_only(
        "interview-ending-interrupted-tail",
        move |mut socket| async move {
            // Active turn is interrupted, followed by its swallowed tail
            // turnComplete, before the wrap-up prompt goes out.
            peer_send_interrupted(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            peer_recv_wrap_up(&mut socket).await;

            // Farewell sends its transcript before its audio.
            peer_send_transcript(&mut socket, farewell_text).await;

            // Give an early-exit bug time to return before audio is sent.
            tokio::time::sleep(Duration::from_millis(150)).await;

            peer_audio_sent.store(true, std::sync::atomic::Ordering::SeqCst);
            peer_send_audio(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert!(
        farewell_audio_sent.load(std::sync::atomic::Ordering::SeqCst),
        "send_wrap_up_and_wait must not return before farewell audio is sent"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
}

/// When a behind-turn `Interrupted` is followed by a late transcript of the cut
/// reply and then its tail `TurnComplete`, holding the late transcript inside
/// the post-interruption grace keeps it untagged and keeps the farewell prompt
/// owed until the real farewell audio arrives.
#[tokio::test]
async fn interrupted_turn_late_transcript_before_tail_complete_stays_untagged() {
    let cut_tail = "Cut words from the interrupted turn.";
    let farewell_text = "Thanks for speaking with us today.";
    let farewell_audio_sent = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let peer_audio_sent = Arc::clone(&farewell_audio_sent);

    let sent = run_wrap_up_only(
        "interview-ending-interrupted-late-transcript",
        move |mut socket| async move {
            peer_send_interrupted(&mut socket).await;
            peer_send_transcript(&mut socket, cut_tail).await;
            peer_send_turn_complete(&mut socket).await;
            peer_recv_wrap_up(&mut socket).await;

            // Give an early-exit bug time to return before farewell audio
            // arrives.
            tokio::time::sleep(Duration::from_millis(150)).await;

            peer_audio_sent.store(true, std::sync::atomic::Ordering::SeqCst);
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert!(
        farewell_audio_sent.load(std::sync::atomic::Ordering::SeqCst),
        "send_wrap_up_and_wait must wait for farewell audio after cut reply's late transcript"
    );
    assert_eq!(
        transcript(&sent, cut_tail),
        Some(false),
        "late transcript of cut reply must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell must be tagged codetrial.closing: {sent:?}"
    );
}

/// When an active turn takes several seconds to finish before the drain
/// deadline, deferring `send_model_text` until both the turn and its
/// `LATE_TRANSCRIPT_GRACE` finish keeps the old turn's late transcript
/// untagged and lets a subsequent transcript-first farewell keep its opening
/// words tagged `codetrial.closing` with a full wrap-up wait budget.
#[tokio::test]
async fn long_drain_before_prompt_keeps_transcript_first_farewell_tagged() {
    let late_tail = "Late tail of the long pre-end turn.";
    let farewell_opening = "Thanks for taking the time";
    let farewell_tail = " to walk through your solution today.";

    let sent = run_wrap_up_only(
        "interview-ending-long-drain-transcript-first",
        move |mut socket| async move {
            // Active turn finishes after 3 s and emits a late transcript inside
            // its 2 s grace; the wrap-up prompt must wait until grace elapses.
            peer_send_audio(&mut socket).await;
            tokio::time::sleep(Duration::from_secs(3)).await;
            peer_send_turn_complete(&mut socket).await;
            peer_send_transcript(&mut socket, late_tail).await;

            peer_recv_wrap_up(&mut socket).await;

            // Transcript-first farewell: opening words arrive before audio.
            peer_send_transcript(&mut socket, farewell_opening).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, farewell_tail).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, late_tail),
        Some(false),
        "late tail from the drained turn must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_opening),
        Some(true),
        "transcript-first farewell opening must be tagged codetrial.closing: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_tail.trim()),
        Some(true),
        "farewell tail must be tagged codetrial.closing: {sent:?}"
    );
    let tail_idx = transcript_pos(&sent, late_tail, false).unwrap();
    let farewell_idx = transcript_pos(&sent, farewell_opening, true).unwrap();
    assert!(
        tail_idx < farewell_idx,
        "untagged late tail ({tail_idx}) must precede tagged farewell ({farewell_idx}): {sent:?}"
    );
}

/// When an active turn never finishes before the pre-prompt drain deadline,
/// `send_wrap_up_and_wait` exits cleanly without sending the wrap-up prompt or
/// tagging any pre-end text as `codetrial.closing`.
#[tokio::test]
async fn stalled_turn_past_drain_deadline_skips_wrap_up_without_tagging_closing() {
    let stalled_text = "Still talking past the drain deadline.";
    let saw_wrap_up = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let peer_saw_wrap_up = Arc::clone(&saw_wrap_up);

    let sent = run_wrap_up_only(
        "interview-ending-stalled-drain-timeout",
        move |mut socket| async move {
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, stalled_text).await;
            while let Some(Ok(msg)) = socket.next().await {
                if let Message::Text(text) = msg
                    && text.contains("clientContent")
                {
                    peer_saw_wrap_up.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            }
        },
    )
    .await;

    assert!(
        !saw_wrap_up.load(std::sync::atomic::Ordering::SeqCst),
        "wrap-up prompt must not be sent while the stalled turn is still generating"
    );
    assert_eq!(
        transcript(&sent, stalled_text),
        Some(false),
        "stalled turn transcript must stay untagged: {sent:?}"
    );
}

/// When `generating` is stale on entry and the socket stays silent with no
/// audio playing through `drain_deadline`, `send_wrap_up_and_wait` still falls
/// through to send the farewell rather than returning without a goodbye.
/// Because `generating` stays set and the closing barrier is deferred until
/// `prompt_behind_turn` clears, the farewell's own `turnComplete` is what
/// clears it, so this stale-flag path sends the farewell untagged.
#[tokio::test]
async fn stale_generating_without_drain_activity_falls_through_to_farewell() {
    let farewell_text = "Thanks for walking through your solution today.";

    let sent = run_wrap_up_only(
        "interview-ending-stale-generating",
        move |mut socket| async move {
            // Peer sends only a candidate-side inputTranscription frame during
            // the pre-prompt drain; it must not count as interviewer output, so
            // the wrap-up prompt must still go out once `drain_deadline`
            // elapses.
            socket
                .send(Message::Text(
                    r#"{"serverContent":{"inputTranscription":{"text":"Still thinking."}}}"#.into(),
                ))
                .await
                .unwrap();
            peer_recv_wrap_up(&mut socket).await;

            peer_send_transcript(&mut socket, farewell_text).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
            peer_send_audio(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, farewell_text),
        Some(false),
        "stale generating must still send the farewell, staying untagged while the deferred closing barrier waits on the stale flag: {sent:?}"
    );
}

/// If a genuinely open but silent turn finishes right after the wrap-up prompt
/// goes out, `send_wrap_up_and_wait` must keep `generating` set across the
/// fall-through so the prompt is marked behind that turn, the old
/// `turnComplete` re-stamps the owed prompt, and the wait does not return
/// before the farewell audio arrives.
#[tokio::test]
async fn quiet_stalled_turn_completing_after_wrap_up_still_waits_for_farewell() {
    let farewell_text = "Thank you for your time today, your report is on the way.";

    let sent = run_wrap_up_only(
        "interview-ending-quiet-stalled-turn",
        move |mut socket| async move {
            // Peer sends nothing during the pre-prompt drain.
            peer_recv_wrap_up(&mut socket).await;

            // The old quiet turn finishes right after the wrap-up prompt goes
            // out.
            peer_send_turn_complete(&mut socket).await;
            tokio::time::sleep(Duration::from_millis(200)).await;

            // Farewell arrives after the old turn closed (audio first inside
            // `LATE_TRANSCRIPT_GRACE`); the wait must still be listening and
            // tag the farewell as `codetrial.closing`.
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "wrap-up wait must not return before the farewell arrives after a quiet turn completes: {sent:?}"
    );
}

/// If a quiet in-flight turn speaks after the wrap-up prompt goes out, its
/// output must remain untagged (no `codetrial.closing`) while the actual
/// farewell that follows its `turnComplete` is tagged `codetrial.closing`.
#[tokio::test]
async fn quiet_stalled_turn_speaking_after_wrap_up_stays_untagged() {
    let old_text = "Let me check that edge case before moving on.";
    let old_trailing = "Actually, one last note on that earlier branch.";
    let farewell_text = "Thank you for your time today, your report is ready soon.";

    let sent = run_wrap_up_only(
        "interview-ending-quiet-stalled-turn-speaks",
        move |mut socket| async move {
            // Peer sends nothing during the pre-prompt drain.
            peer_recv_wrap_up(&mut socket).await;

            // The old quiet turn finally speaks, finishes, and sends a trailing
            // transcript inside LATE_TRANSCRIPT_GRACE after its turnComplete.
            peer_send_transcript(&mut socket, old_text).await;
            peer_send_turn_complete(&mut socket).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
            peer_send_transcript(&mut socket, old_trailing).await;
            tokio::time::sleep(Duration::from_millis(30)).await;

            // Then the actual farewell arrives, starting with audio.
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, old_text),
        Some(false),
        "old turn output arriving after wrap-up prompt must not carry codetrial.closing: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, old_trailing),
        Some(false),
        "old turn trailing transcript inside LATE_TRANSCRIPT_GRACE must stay untagged: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell arriving after the old turn ends must carry codetrial.closing: {sent:?}"
    );
}

/// When a candidate just finished speaking (`reply_in_flight()` is true) but
/// Gemini has not emitted its first output yet (`generating` is still false),
/// the pre-prompt drain must wait for that owed reply before queuing the
/// closing barrier and sending the farewell prompt.
#[tokio::test]
async fn owed_reply_before_first_output_drains_before_farewell() {
    let reply_text = "That looks right for the base case.";
    let farewell_text = "Thank you for your time today, your report is on the way.";

    let sent = run_wrap_up_with_activity(
        "interview-ending-owed-reply-drain",
        |activity| {
            activity.note_candidate_finished(std::time::Instant::now(), false);
            assert!(activity.reply_in_flight());
            assert!(!activity.generating);
        },
        move |mut socket| async move {
            // Wait until the pre-prompt drain has started with no events
            // buffered.
            tokio::time::sleep(Duration::from_millis(80)).await;

            // Gemini's owed reply to the candidate arrives and completes.
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, reply_text).await;
            peer_send_turn_complete(&mut socket).await;

            // Only after the owed reply drains does the wrap-up prompt go out.
            peer_recv_wrap_up(&mut socket).await;

            // Farewell arrives after the closing barrier and is tagged closing.
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_audio(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, reply_text),
        Some(false),
        "owed reply to candidate must drain untagged before the closing barrier: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell after the drained owed reply must carry codetrial.closing: {sent:?}"
    );
}

/// When the server sent a prompt (`owes_prompt()` is true, e.g. via
/// `mark_asked` / `mark_prompted`) and Gemini has not emitted its first output
/// yet (`generating` is still false), the pre-prompt drain must wait for that
/// owed reply before queuing the closing barrier and sending the farewell.
#[tokio::test]
async fn owed_prompt_before_first_output_drains_before_farewell() {
    let reply_text = "Your tests passed; let us review the complexity.";
    let farewell_text = "Thank you for your time today, your report is on the way.";

    let sent = run_wrap_up_with_activity(
        "interview-ending-owed-prompt-drain",
        |activity| {
            activity.mark_prompted(std::time::Instant::now(), Some("test results"), false);
            assert!(activity.owes_prompt());
            assert!(!activity.reply_in_flight());
            assert!(!activity.generating);
        },
        move |mut socket| async move {
            // Wait until the pre-prompt drain has started with no events
            // buffered.
            tokio::time::sleep(Duration::from_millis(80)).await;

            // Gemini's owed reply to the server prompt arrives and completes.
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, reply_text).await;
            peer_send_turn_complete(&mut socket).await;

            // Only after the owed reply drains does the wrap-up prompt go out.
            peer_recv_wrap_up(&mut socket).await;

            // Farewell arrives after the closing barrier and is tagged closing.
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_audio(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, reply_text),
        Some(false),
        "owed prompt reply must drain untagged before the closing barrier: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell after the drained owed prompt must carry codetrial.closing: {sent:?}"
    );
}

#[tokio::test]
async fn silence_allowing_prompt_before_first_output_drains_before_farewell() {
    let review_text = "Consider handling the empty input case before the loop.";
    let farewell_text = "Thank you for your time today, your report is on the way.";

    let sent = run_wrap_up_with_activity(
        "interview-ending-silence-allowing-prompt-drain",
        |activity| {
            activity.mark_prompted(std::time::Instant::now(), Some("review"), true);
            assert!(activity.prompted_at.is_some());
            assert!(!activity.owes_prompt());
            assert!(!activity.reply_in_flight());
            assert!(!activity.generating);
        },
        move |mut socket| async move {
            // Wait until the pre-prompt drain has started with no events
            // buffered.
            tokio::time::sleep(Duration::from_millis(80)).await;

            // Gemini's review comment for the silence-allowing prompt arrives
            // and completes.
            peer_send_audio(&mut socket).await;
            peer_send_transcript(&mut socket, review_text).await;
            peer_send_turn_complete(&mut socket).await;

            // Only after the review drains does the wrap-up prompt go out.
            peer_recv_wrap_up(&mut socket).await;

            // Farewell arrives after the closing barrier and is tagged closing.
            peer_send_transcript(&mut socket, farewell_text).await;
            peer_send_audio(&mut socket).await;
            peer_send_turn_complete(&mut socket).await;
            let _ = socket.close(None).await;
            while socket.next().await.is_some() {}
        },
    )
    .await;

    assert_eq!(
        transcript(&sent, review_text),
        Some(false),
        "silence-allowing prompt reply must drain untagged before the closing barrier: {sent:?}"
    );
    assert_eq!(
        transcript(&sent, farewell_text),
        Some(true),
        "farewell after the drained review prompt must carry codetrial.closing: {sent:?}"
    );
}
