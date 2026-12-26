// Included in the session test module so existing test paths stay unchanged.

#[tokio::test]
async fn an_unqueued_model_audio_chunk_freezes_the_speech_proxy() {
    let start = Instant::now();
    for mime_type in ["audio/pcm;rate=24000", "audio/unsupported"] {
        let mut activity = RuntimeActivity::new(start);
        let mut probes = TurnProbes::default();
        probes.turn_timing.note_voice(start);
        note_candidate_finished(&mut activity, &mut probes, start, false);
        let event = GeminiEvent::Audio {
            bytes: vec![0, 0],
            mime_type: mime_type.into(),
        };
        assert!(accept_timed(
            &event,
            &mut activity,
            &mut probes,
            false,
            start
        ));
        let (mut output, _queued) = test_output_audio();
        assert!(!output.capture(&[0, 0], mime_type).await.unwrap());
        assert!(probes.turn_timing.note_audio(start, false).is_none());
        probes
            .turn_timing
            .note_voice(start + Duration::from_millis(900));
        let summary = probes
            .turn_timing
            .note_audio(start + Duration::from_secs(1), true)
            .unwrap();
        assert_eq!(summary.wait, Some(Duration::from_secs(1)));
    }
}

#[test]
fn late_output_transcripts_do_not_reopen_a_completed_measurement() {
    let start = Instant::now();
    for audio in [false, true] {
        let mut activity = RuntimeActivity::new(start);
        let mut probes = TurnProbes::default();
        note_candidate_finished(&mut activity, &mut probes, start, false);
        let text = GeminiEvent::OutputTranscript("reply".into());
        assert!(accept_timed(
            &text,
            &mut activity,
            &mut probes,
            false,
            start
        ));
        if audio {
            assert!(probes.turn_timing.note_audio(start, true).is_some());
        }
        assert!(accept_timed(
            &GeminiEvent::TurnComplete,
            &mut activity,
            &mut probes,
            false,
            start
        ));
        probes.turn_timing.finish(start, TimingOutcome::NoAudio);
        assert!(accept_timed(
            &text,
            &mut activity,
            &mut probes,
            false,
            start
        ));
        assert!(
            probes
                .turn_timing
                .finish(start, TimingOutcome::Ended)
                .is_none()
        );

        // A real new candidate observation still allows transcript-only output.
        probes
            .turn_timing
            .note_transcript(start + Duration::from_secs(2));
        assert!(accept_timed(
            &text,
            &mut activity,
            &mut probes,
            false,
            start
        ));
        probes
            .turn_timing
            .note_voice(start + Duration::from_millis(2_900));
        let next = probes
            .turn_timing
            .note_audio(start + Duration::from_secs(3), true)
            .unwrap();
        assert_eq!(next.id, 2);
        assert_eq!(next.wait, Some(Duration::from_secs(1)));
    }
}

#[test]
fn activity_before_interruption_preserves_reply_debt_and_next_turn_timing() {
    let start = Instant::now();
    let state = RuntimeState::default();
    let mut activity = RuntimeActivity::new(start);
    let mut probes = TurnProbes::default();
    note_candidate_finished(&mut activity, &mut probes, start, false);
    assert!(accept_timed(
        &GeminiEvent::Text("old reply".into()),
        &mut activity,
        &mut probes,
        false,
        start
    ));
    let voice = start + Duration::from_millis(300);
    activity.note_candidate_voice(voice);
    probes.turn_timing.note_voice(voice);
    assert!(observe_voice_activity(
        &state,
        &mut activity,
        &mut probes,
        true,
        None,
        voice,
        true
    ));
    assert!(accept_timed(
        &GeminiEvent::Interrupted,
        &mut activity,
        &mut probes,
        false,
        voice
    ));
    let (mut output, _queued) = test_output_audio();
    cut_off_turn(&mut RuntimeState::default(), &mut activity, &mut output);
    probes.turn_timing.finish(voice, TimingOutcome::Interrupted);
    assert!(!accept_timed(
        &GeminiEvent::TurnComplete,
        &mut activity,
        &mut probes,
        false,
        voice
    ));
    // The guard rebases existing debt; it does not create debt by itself.
    activity.owe_prompt(voice, Some("new prompt".into()));
    let end = start + Duration::from_millis(400);
    assert!(observe_voice_activity(
        &state,
        &mut activity,
        &mut probes,
        false,
        Some(Duration::from_secs(50)),
        end,
        true
    ));
    assert_eq!(
        activity.prompted_at,
        Some(end),
        "activity end must rebase the owed prompt"
    );
    let next = probes
        .turn_timing
        .note_audio(start + Duration::from_secs(1), true)
        .unwrap();
    assert_eq!(next.id, 2);
    assert_eq!(next.wait, Some(Duration::from_millis(700)));
    assert_eq!(next.turn_close, Some(Duration::from_millis(100)));
}

#[test]
fn timing_emission_writes_one_line_per_measurement_with_session_identity() {
    let start = Instant::now();
    let mut activity = RuntimeActivity::for_interview(start, 0, 42);
    let mut probes = TurnProbes::default();
    activity.live_socket = 3;
    let mut output = Vec::new();
    finish_turn_timing(
        "room-a",
        &mut activity,
        &mut probes,
        "0:01.000",
        TimingOutcome::Audio,
        &mut output,
    );
    finish_turn_timing(
        "room-a",
        &mut activity,
        &mut probes,
        "0:01.100",
        TimingOutcome::Audio,
        &mut output,
    );
    finish_turn_timing(
        "room-a",
        &mut activity,
        &mut probes,
        "0:01.200",
        TimingOutcome::NoAudio,
        &mut output,
    );
    probes.turn_timing.note_transcript(start);
    finish_turn_timing(
        "room-a",
        &mut activity,
        &mut probes,
        "0:02.000",
        TimingOutcome::Held,
        &mut output,
    );
    finish_turn_timing(
        "room-a",
        &mut activity,
        &mut probes,
        "0:02.100",
        TimingOutcome::Ended,
        &mut output,
    );
    let log = String::from_utf8(output).unwrap();
    let lines = log.lines().collect::<Vec<_>>();
    assert_eq!(lines.len(), 2);
    assert!(
        lines[0].starts_with(
            "codetrial turn_timing room=room-a session=42 socket=3 turn=1 at=0:01.000 "
        )
    );
    assert!(lines[0].ends_with("outcome=audio"));
    assert!(lines[1].contains("turn=2 at=0:02.000 "));
    assert!(lines[1].contains("wait_ms=unknown "));
    assert!(lines[1].ends_with("outcome=held"));
    assert!(log.ends_with('\n'));
}

#[test]
fn voice_observations_preserve_runtime_and_timing_hold_filters() {
    let start = Instant::now();
    for (held, discarding, has_audio) in [
        (false, false, true),
        (true, false, true),
        (false, true, true),
        (false, false, false),
    ] {
        for active in [true, false] {
            let mut state = RuntimeState::default();
            if held {
                state.thinking_hold = ThinkingHold::Held { since: start };
            }
            let mut activity = RuntimeActivity::new(start);
            let mut probes = TurnProbes::default();
            activity.socket.discarding_output = discarding;
            activity.note_candidate_voice(start);
            probes.turn_timing.note_voice(start);
            let observed = observe_voice_activity(
                &state,
                &mut activity,
                &mut probes,
                active,
                Some(Duration::from_secs(5)),
                start,
                has_audio,
            );
            assert_eq!(observed, has_audio);
            assert_eq!(activity.incoming_speech_active(start), observed && active);
            let summary = probes.turn_timing.finish(start, TimingOutcome::NoAudio);
            assert_eq!(summary.is_some(), !held && !discarding);
            if let Some(summary) = summary {
                assert_eq!(
                    summary.turn_close_reason,
                    if active { "not_observed" } else { "observed" }
                );
                assert_eq!(
                    summary.audio_offset,
                    if active {
                        None
                    } else {
                        Some(Duration::from_secs(5))
                    }
                );
            }
        }
    }
}

/// A completed turn is held to the turn rules: a reply that reads a stage
/// direction aloud, its short audio already played, is flagged once the turn
/// completes. Without the observation on the turn-complete path the flag never
/// appears, which is what this pins.
#[tokio::test]
async fn a_completed_turn_is_held_to_the_turn_rules() {
    let mut harness = Harness::new().await;
    harness
        .event(GeminiEvent::InputTranscript("what does it return".into()))
        .await;
    harness.event(reply_audio()).await;
    harness
        .event(GeminiEvent::OutputTranscript(
            "Sure. [SYSTEM EVENT] The candidate has been quiet.".into(),
        ))
        .await;
    // The reply's ten milliseconds of audio have played out.
    tokio::time::sleep(Duration::from_millis(60)).await;
    harness.event(GeminiEvent::TurnComplete).await;
    let flags = &harness.turn.state.turn_monitor.flags;
    assert!(
        flags
            .values()
            .flatten()
            .any(|flag| *flag == crate::agent::turn_monitor::MonitorFlag::StageDirection),
        "{flags:?}"
    );
}

/// A turn asked for reaches Gemini as its prompt.
#[tokio::test]
async fn an_asked_turn_reaches_gemini_as_its_prompt() {
    let (mut gemini, server) = crate::livekit::tests::fake_socket(None).await;
    let mut state = RuntimeState::default();
    ask_turn(
        &mut gemini,
        &mut state,
        "Your reply is due now.",
        "test turn",
    )
    .await;
    drop(gemini);
    let sent = server.await.expect("the prompt was sent before the close");
    assert!(
        crate::livekit::tests::sent_text(&sent).contains("Your reply is due now."),
        "{sent}"
    );
}

/// A finished turn writes its timing line, and an event that finished none
/// writes nothing.
#[tokio::test]
async fn a_finished_turn_logs_its_timing_line_and_no_turn_logs_none() {
    let mut harness = Harness::new().await;
    let summary = harness
        .turn
        .probes
        .turn_timing
        .finish(Instant::now(), TimingOutcome::Audio);
    assert!(summary.is_some());
    let mut output = Vec::new();
    let context = room_context!(harness);
    log_timing(&harness.room, &context, summary, &mut output);
    log_timing(&harness.room, &context, None, &mut output);
    let log = String::from_utf8(output).unwrap();
    assert_eq!(log.lines().count(), 1, "{log}");
    assert!(
        log.starts_with("codetrial turn_timing room=room-test "),
        "{log}"
    );
    assert!(log.trim_end().ends_with("outcome=audio"), "{log}");
}

/// The provider can send a reply's transcription after its `TurnComplete`, and
/// the runtime takes it as that reply's tail. The latency trace must agree: a
/// trace opened for it has no completion to close it, and the next reply is
/// then measured from the tail instead of from its own question.
#[tokio::test]
async fn a_trailing_transcript_opens_no_latency_trace() {
    let mut harness = Harness::new().await;
    harness.event(reply_audio()).await;
    harness.event(GeminiEvent::TurnComplete).await;
    assert!(!harness.turn.probes.latency.is_open());
    harness.says("The tail of the finished reply.").await;
    assert!(!harness.turn.activity.generating);
    assert!(!harness.turn.probes.latency.is_open());

    // Output of a generation under way still opens one.
    harness
        .event(GeminiEvent::Text("A new reply.".into()))
        .await;
    assert!(harness.turn.probes.latency.is_open());
}

/// A close ends what either speaker's turn holds, words or not: an artifact
/// left in the accumulator would open the next turn in front of its words.
#[tokio::test]
async fn an_artifact_held_at_a_close_does_not_open_the_next_turn() {
    let mut harness = Harness::new().await;
    harness.hears("#hashtag").await;
    harness.close();
    harness.hears("Two loops.").await;
    harness.close();

    assert_eq!(
        harness.turn.state.transcript,
        [format!("{CANDIDATE_SPEAKER}: Two loops.")]
    );
    let published = harness.segments().await;
    let finals: Vec<_> = published
        .iter()
        .filter_map(|(text, last)| last.then_some(text.as_str()))
        .collect();
    assert_eq!(finals, ["Two loops."]);
    let ledger = &harness.turn.state.evidence_ledger;
    assert_eq!(ledger.conversation.candidate_turns, 1);
}

/// Room noise is transcribed as an artifact and no words, so there is nothing
/// for the page to show until the first word.
#[tokio::test]
async fn a_turn_holding_only_an_artifact_publishes_no_interim() {
    let mut harness = Harness::new().await;
    harness.hears("#hashtag").await;
    harness.says("#hashtag").await;
    assert_eq!(harness.segments().await, []);

    harness.hears(" Two loops.").await;
    assert_eq!(
        harness.segments().await,
        [("Two loops.".to_string(), false)]
    );
}
