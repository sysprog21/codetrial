// Included in the livekit test module so existing test paths stay unchanged.

fn silent_editor_fixture(start: Instant) -> (RuntimeState, RuntimeActivity) {
    let mut state = RuntimeState::default();
    let mut activity = RuntimeActivity::new(start);
    for (at, code) in [(0, "def solve(): pass"), (1, "def solve(): return 1")] {
        reduce_data_packet(
            &mut state,
            &mut activity,
            &mut TurnProbes::default(),
            crate::runtime::TOPIC_CODE_UPDATE,
            &serde_json::json!({"code":code,"language":"python"}),
            true,
            at,
        );
    }
    activity.last_code_change = start;
    (state, activity)
}

#[tokio::test]
async fn silent_editor_context_orders_false_frame_before_later_audio_without_consuming_review_or_debt()
 {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    let now = start + Duration::from_secs(11);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    activity.prompted_at = Some(start);
    activity.prompt_text = Some("latest question".into());
    let review = activity.substantive_revision_at_last_review;
    let body = activity.pending_silent_editor(&state, now).unwrap();
    let (mut gemini, server) = fake_recording_socket(None, 2).await;
    send_silent_editor(&mut gemini, &mut state, &mut activity, &body)
        .await
        .unwrap();
    gemini.send_audio_pcm_16khz(&[0, 0, 1, 0]).await.unwrap();
    let frames = server.await.unwrap();
    assert_eq!(frames[0]["clientContent"]["turnComplete"], false);
    assert!(sent_text(&frames[0]).contains("return 1"));
    assert!(frames[1].get("realtimeInput").is_some());
    assert_eq!(activity.prompted_at, Some(start));
    assert_eq!(activity.prompt_text.as_deref(), Some("latest question"));
    assert_eq!(activity.substantive_revision_at_last_review, review);

    // Delivered code is the baseline later updates diff from, so the next
    // evidence continuation does not send it again; the review stays owed.
    assert_eq!(state.code_shown, state.code);
    assert!(
        crate::agent::changed_excerpt(&state.language, &state.code_shown, &state.code).is_none()
    );
    assert!(activity.pending_silent_editor(&state, now).is_none());
}

/// Code the model already holds by another route, a review or a read, is not
/// sent silently again, and a later change is sent as the change since it.
#[test]
fn silent_editor_update_starts_from_the_code_already_shown() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    let now = start + Duration::from_secs(11);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    state.code_shown = state.code.clone();
    assert!(activity.pending_silent_editor(&state, now).is_none());

    state.code_shown = "def solve(): return 0".into();
    let body = activity.pending_silent_editor(&state, now).unwrap();
    assert!(body.contains("return 1"));
}

#[test]
fn silent_editor_context_settle_speech_noop_and_hold_boundaries() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    let now = start + Duration::from_secs(11);
    assert!(activity.pending_silent_editor(&state, now).is_none());
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    assert!(activity.pending_silent_editor(&state, now).is_some());
    activity.last_code_change = now;
    assert!(activity.pending_silent_editor(&state, now).is_none());
    activity.last_code_change = start;
    state.behavioral_round_started = true;
    assert!(activity.pending_silent_editor(&state, now).is_none());
    state.behavioral_round_started = false;
    activity.commit_silent_editor(&state);
    let unchanged = state.code.clone();
    reduce_data_packet(
        &mut state,
        &mut activity,
        &mut TurnProbes::default(),
        crate::runtime::TOPIC_CODE_UPDATE,
        &serde_json::json!({"code":unchanged,"language":"python"}),
        true,
        2,
    );
    assert!(activity.pending_silent_editor(&state, now).is_none());
}

#[tokio::test]
async fn silent_editor_context_failed_write_retains_pending_and_retry_uses_newest_edit() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    let now = start + Duration::from_secs(11);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    let body = activity.pending_silent_editor(&state, now).unwrap();
    let (mut closed, server) = fake_recording_socket(None, 1).await;
    closed.shutdown().await.unwrap();
    assert!(server.await.unwrap().is_empty());
    assert!(
        send_silent_editor(&mut closed, &mut state, &mut activity, &body)
            .await
            .is_err()
    );
    assert!(activity.silent_editor_delivery.is_none());
    reduce_data_packet(
        &mut state,
        &mut activity,
        &mut TurnProbes::default(),
        crate::runtime::TOPIC_CODE_UPDATE,
        &serde_json::json!({"code":"def solve(): return 2","language":"python"}),
        true,
        3,
    );
    activity.last_code_change = start;
    let body = activity.pending_silent_editor(&state, now).unwrap();
    assert!(body.contains("return 2"));
    let (mut gemini, server) = fake_recording_socket(None, 1).await;
    send_silent_editor(&mut gemini, &mut state, &mut activity, &body)
        .await
        .unwrap();
    assert!(sent_text(&server.await.unwrap()[0]).contains("return 2"));
    assert!(activity.pending_silent_editor(&state, now).is_none());
}

#[test]
fn silent_editor_context_does_not_spend_optional_review_and_rejects_unparsed_edits() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    activity.commit_silent_editor(&state);
    activity.floor = Floor::Listening;
    activity.last_nudge = start + Duration::from_secs(40);
    let review = activity
        .watch_prompt(&mut state, start + Duration::from_secs(45))
        .unwrap();
    assert!(review.allows_silence);
    assert!(review.text.contains("return 1"));
    activity.unsend_watch_prompt(&mut state);
    activity.silent_editor_delivery = None;
    let now = start + Duration::from_secs(50);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    state.evidence_ledger.code.parser_observation = None;
    assert!(activity.pending_silent_editor(&state, now).is_none());
}

#[tokio::test]
async fn silent_editor_context_socket_handoff_clears_delivery_and_successful_brief_dedups() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    activity.commit_silent_editor(&state);
    let (mut output, _frames) = test_output_audio();
    hand_over(
        &mut state,
        &mut activity,
        &mut TurnProbes::default(),
        &mut output,
    );
    assert!(activity.silent_editor_delivery.is_none());
    state.needs_cold_brief = false;
    let (mut gemini, server) = fake_recording_socket(None, 1).await;
    assert!(!brief_socket(&mut gemini, &mut state, &mut activity, true, None).await);
    assert_eq!(
        server.await.unwrap()[0]["clientContent"]["turnComplete"],
        false
    );
    let now = start + Duration::from_secs(11);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    assert!(activity.pending_silent_editor(&state, now).is_none());
}

#[test]
fn silent_editor_context_explicit_lifecycle_and_substantive_scope() {
    let start = Instant::now();
    let (mut state, mut activity) = silent_editor_fixture(start);
    let now = start + Duration::from_secs(11);
    activity.note_candidate_voice_activity(true, now);
    activity.note_candidate_voice(now);
    state.thinking_hold = ThinkingHold::Held { since: start };
    assert!(activity.pending_silent_editor(&state, now).is_none());
    state.thinking_hold = ThinkingHold::Off;
    state.interview_mode = crate::agent::InterviewMode::Whiteboard;
    assert!(activity.pending_silent_editor(&state, now).is_none());
    state.interview_mode = RuntimeState::default().interview_mode;
    state.ended = true;
    assert!(activity.pending_silent_editor(&state, now).is_none());
    state.ended = false;
    state.end_requested = true;
    assert!(activity.pending_silent_editor(&state, now).is_none());
    state.end_requested = false;
    activity.commit_silent_editor(&state);
    let revision = state.evidence_ledger.code.substantive_revision;
    let general_revision = state.evidence_ledger.code.revision;
    reduce_data_packet(
        &mut state,
        &mut activity,
        &mut TurnProbes::default(),
        crate::runtime::TOPIC_CODE_UPDATE,
        &serde_json::json!({"code":"def solve():  return 1","language":"python"}),
        true,
        4,
    );
    assert!(state.evidence_ledger.code.revision > general_revision);
    assert_eq!(
        state.evidence_ledger.code.parser_observation,
        Some(crate::agent::CodeObservation::Parsed)
    );
    assert_eq!(state.evidence_ledger.code.substantive_revision, revision);
    assert!(activity.pending_silent_editor(&state, now).is_none());
    reduce_data_packet(
        &mut state,
        &mut activity,
        &mut TurnProbes::default(),
        crate::runtime::TOPIC_CODE_UPDATE,
        &serde_json::json!({"code":"function solve() { return 2; }","language":"javascript"}),
        true,
        5,
    );
    assert_eq!(state.language, "javascript");
    assert_eq!(
        state.evidence_ledger.code.parser_observation,
        Some(crate::agent::CodeObservation::Parsed)
    );
    activity.last_code_change = start;
    let body = activity.pending_silent_editor(&state, now).unwrap();
    assert!(body.contains("function solve()"));
    assert!(!body.contains("def solve()"));
}
