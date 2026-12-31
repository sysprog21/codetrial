use super::*;
use serde_json::Value;

#[test]
fn closing_transition_is_logged_once_for_received_and_server_controls() {
    const NAME: &str = "livekit::startup::packets::tests::closing_transition_is_logged_once_for_received_and_server_controls";
    if let Ok(origin) = std::env::var("CODETRIAL_REPLAY_END_TEST") {
        let received = origin == "received";
        let start = Instant::now();
        let mut state = RuntimeState::default();
        let mut activity = RuntimeActivity::for_interview(start, 0, 7);
        let mut probes = TurnProbes::default();
        probes.latency.bind("closing-test", 7, 1, 1500);
        probes.latency.anchor(start);
        let payload = serde_json::json!({"type":"end_interview", "reason":"synthetic-end"});
        let first = reduce_data_packet(
            &mut state,
            &mut activity,
            &mut probes,
            TOPIC_CONTROL,
            &payload,
            received,
            1000,
        );
        assert!(first.finish_interview.is_some());
        assert!(state.ended);

        // The record must precede this marker: logging only on a repeat would
        // still leave one record in total.
        eprintln!("step:first");
        let again = reduce_data_packet(
            &mut state,
            &mut activity,
            &mut probes,
            TOPIC_CONTROL,
            &payload,
            received,
            1001,
        );
        assert!(again.finish_interview.is_none());
        eprintln!("step:again");
        return;
    }
    for origin in ["received", "server"] {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", NAME, "--nocapture"])
            .env("CODETRIAL_REPLAY_END_TEST", origin)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stderr = String::from_utf8_lossy(&output.stderr);
        let order = stderr
            .lines()
            .filter_map(|line| {
                if line.starts_with("codetrial replay_gate ") {
                    Some("record")
                } else if line.starts_with("step:") {
                    Some(line)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(
            order,
            ["record", "step:first", "step:again"],
            "origin={origin}"
        );
        let records = stderr
            .lines()
            .filter_map(|line| line.strip_prefix("codetrial replay_gate "))
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(records[0]["stage"], "closing");
        assert_eq!(records[0]["session"], 7);
        assert_eq!(records[0]["socket"], 1);
        assert_eq!(records[0]["room"], "closing-test");
        assert!(records[0]["turn"].is_null());
    }
}

#[test]
fn a_test_result_reads_its_reaction_clock_for_received_and_server_packets() {
    for received in [false, true] {
        for expired in [false, true] {
            let now = Instant::now();

            // The pure decision pins the threshold. A synthetic future instant
            // gives zero elapsed without waiting at the cooldown edge; opposite
            // ages expose a wrong clock source.
            let old = now.checked_sub(Duration::from_secs(100)).unwrap();
            let future = now.checked_add(Duration::from_secs(3600)).unwrap();
            let mut state = RuntimeState::default();
            assert!(!state.ended && !state.thinking_hold.is_active());
            let mut activity = RuntimeActivity::for_interview(now, 0, 7);
            activity.last_test_reaction = if expired { old } else { future };
            activity.last_code_change = if expired { future } else { old };
            activity.last_interjection = activity.last_code_change;
            let result = reduce_data_packet(
                &mut state,
                &mut activity,
                &mut TurnProbes::default(),
                crate::runtime::TOPIC_TEST_RESULTS,
                &serde_json::json!({"passed":1,"total":2}),
                received,
                1000,
            );
            assert_eq!(state.test_runs, 1);
            assert_eq!(state.last_test_run.as_ref().unwrap()["passed"], 1);
            assert_eq!(state.last_test_run.as_ref().unwrap()["total"], 2);
            assert!(state.tested_code.is_none());
            assert!(state.framework_evidence.is_empty());
            assert!(state.runner_unavailable.is_none());
            assert!(!state.ended && !state.thinking_hold.is_active());
            assert_eq!(
                state.evidence_ledger.metrics.raw_events_received,
                u64::from(received)
            );
            assert!(result.test_run.is_some());
            assert_eq!(
                result.generate_reply.is_some(),
                expired,
                "{received}/{expired}"
            );
            assert_eq!(
                result.update_last_test_reaction, expired,
                "{received}/{expired}"
            );
            assert_eq!(
                result.update_last_interjection, expired,
                "{received}/{expired}"
            );
            assert!(result.held_context.is_none());
        }
    }
}

/// Only the candidate's own two ways of ending are the browser's to name. A
/// custom client can send any reason, and the one it picks gates the wrap-up
/// and becomes the report's account of who ended it, so a received end that
/// names another is the candidate's own. The server's end keeps its reason.
#[test]
fn a_received_end_can_only_name_the_candidates_own_reasons() {
    let end = |reason: &str, received: bool| {
        let start = Instant::now();
        let mut state = RuntimeState::default();
        let mut activity = RuntimeActivity::for_interview(start, 0, 7);
        reduce_data_packet(
            &mut state,
            &mut activity,
            &mut TurnProbes::default(),
            TOPIC_CONTROL,
            &serde_json::json!({"type": "end_interview", "reason": reason}),
            received,
            1000,
        )
        .finish_interview
    };
    assert_eq!(end("time_up", true).as_deref(), Some("time_up"));
    assert_eq!(
        end("face_missing_severe", true).as_deref(),
        Some("face_missing_severe"),
        "integrity detection ends the interview with its own reason"
    );
    assert_eq!(
        end("candidate_ended", true).as_deref(),
        Some("candidate_ended")
    );
    assert_eq!(
        end("interviewer_unavailable", true).as_deref(),
        Some("candidate_ended"),
        "a browser cannot say the interviewer ended it"
    );
    assert_eq!(
        end("interviewer_unavailable", false).as_deref(),
        Some("interviewer_unavailable"),
        "the server's own end keeps its reason"
    );
}

/// The end holds every interviewer turn to the turn rules twice: once the
/// farewell has closed every turn, and again after a line that was still
/// playing has played out, before the streams are dropped. The room loop's own
/// turn-complete check never sees a turn the end closed, so without these a
/// last line that broke a rule would leave no flag. The Skip path through the
/// second check is driven in `startup_publication`; the farewell's own check
/// and the order around it are read from the source, as the ending's other
/// tests do.
#[test]
fn the_end_holds_the_last_turns_to_the_turn_rules() {
    let source = include_str!("../../../../src/livekit/startup/packets.rs");
    let ending = source
        .split("async fn finish_interview(")
        .nth(1)
        .expect("finish_interview is still defined here")
        .split("\n}\n")
        .next()
        .unwrap_or_default();
    let observe = "crate::agent::turn_monitor::observe_and_log(context.state, &[]);";
    let at = |needle: &str, from: usize| {
        ending[from..]
            .find(needle)
            .map(|found| from + found)
            .unwrap_or_else(|| panic!("{needle} after byte {from} of finish_interview"))
    };
    let closed = at("close_turns(room, context);", 0);
    let first = at(observe, closed);
    let second = at(observe, first + observe.len());
    assert!(
        second < at("context.streams.audio = None;", second),
        "the second check precedes dropping the audio"
    );
}

/// A first follow-up the packet released stays released only once what
/// carried it reached the model or a replacement owes it; one released earlier
/// is never taken back by a later packet's failed write.
#[test]
fn a_follow_up_released_into_a_lost_write_is_taken_back() {
    let released = || crate::agent::RuntimeState {
        early_follow_up: true,
        ..crate::agent::RuntimeState::default()
    };
    let mut lost = released();
    settle_early_follow_up(&mut lost, false, false);
    assert!(
        !lost.early_follow_up,
        "released by this packet, never reached"
    );
    let mut reached = released();
    settle_early_follow_up(&mut reached, false, true);
    assert!(reached.early_follow_up, "delivered or owed");
    let mut earlier = released();
    settle_early_follow_up(&mut earlier, true, false);
    assert!(earlier.early_follow_up, "released by an earlier packet");
}

/// A passing run on the code on screen, before the coding round completed,
/// releases the first follow-up into the reaction it asks for; once that
/// reaction reaches the model, the release stands.
#[tokio::test]
async fn a_follow_up_released_into_a_delivered_reaction_stands() {
    let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "packets-test-key");
    let keys = std::sync::Arc::new(crate::gemini::GeminiKeys::from_config(&config));
    let boot = crate::runtime::bootstrap(&config, "room-test", Some("two-sum"), 45);
    let (_room_events, events) = tokio::sync::mpsc::unbounded_channel();
    let events = tokio::sync::Mutex::new(events.into());
    let interview =
        crate::livekit::tests::fixture_interview(&config, &keys, &boot, &events, Instant::now());
    let mut state = RuntimeState::for_problem(crate::agent::get_problem(Some("two-sum")));
    state.code_templates = [(state.language.clone(), String::new())].into();
    state.code = "def solve(nums):\n    return sorted(nums)\n".to_string();
    let packet = serde_json::json!({
        "language": state.language, "passed": 3, "total": 3, "code": state.code,
    });
    let mut turn = crate::livekit::tests::hold_turn(state);
    let (mut gemini, _server) = crate::livekit::tests::fake_socket(None).await;
    let (mut output, _queued) = crate::livekit::tests::test_output_audio();
    let mut board = crate::livekit::board::Board::new();
    let mut media = CandidateMedia::new();
    let (room, _sent) = RoomLink::recording("room-test");
    let mut context = turn.context(&mut output, &mut gemini, &mut board, &mut media);
    let flow = apply_data_packet(
        &room,
        &mut context,
        interview,
        crate::runtime::TOPIC_TEST_RESULTS,
        &packet,
        true,
    )
    .await
    .unwrap();
    assert!(flow.is_continue());
    assert!(
        context.state.early_follow_up,
        "released by this packet and delivered"
    );
}

/// A run inside the cooldown is told by its own packet if the write succeeds.
/// One that lands during a hold waits for the release and goes ahead of the
/// reply that ends it, even while the socket still counts as busy with what
/// the hold cut off.
#[tokio::test]
async fn a_run_the_cooldown_kept_quiet_is_told_by_its_packet_or_by_the_release() {
    let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "packets-test-key");
    let keys = std::sync::Arc::new(crate::gemini::GeminiKeys::from_config(&config));
    let boot = crate::runtime::bootstrap(&config, "room-test", Some("two-sum"), 45);
    let (_room_events, events) = tokio::sync::mpsc::unbounded_channel();
    let events = tokio::sync::Mutex::new(events.into());
    let interview =
        crate::livekit::tests::fixture_interview(&config, &keys, &boot, &events, Instant::now());
    let (room, _sent) = RoomLink::recording("room-test");
    let run = serde_json::json!({"language": "python", "passed": 1, "total": 3});
    let thinking = |on: bool| serde_json::json!({"type": "thinking", "thinking": on});
    for (closed, held, busy) in [
        (false, false, false),
        (true, false, false),
        (false, true, false),
        (false, true, true),
    ] {
        let case = format!("closed={closed} held={held} busy={busy}");
        let mut turn = crate::livekit::tests::hold_turn(RuntimeState::default());
        turn.activity.last_test_reaction = Instant::now();
        let (mut gemini, server) = crate::livekit::tests::fake_recording_socket(None, 16).await;
        let (mut output, _queued) = crate::livekit::tests::test_output_audio();
        let mut board = crate::livekit::board::Board::new();
        let mut media = CandidateMedia::new();
        let mut context = turn.context(&mut output, &mut gemini, &mut board, &mut media);
        if closed {
            context.gemini.shutdown().await.unwrap();
        }
        if busy {
            context.gemini.send_text("Cut off.").await.unwrap();
        }
        let mut packets = vec![(crate::runtime::TOPIC_TEST_RESULTS, run.clone())];
        if held {
            packets.insert(0, (TOPIC_CONTROL, thinking(true)));
            packets.push((TOPIC_CONTROL, thinking(false)));
        }
        for (topic, packet) in &packets {
            let flow = apply_data_packet(&room, &mut context, interview, topic, packet, true).await;
            assert!(flow.unwrap().is_continue(), "{case}");
            if held && *topic == crate::runtime::TOPIC_TEST_RESULTS {
                assert!(context.state.test_run_untold(), "the hold keeps it: {case}");
            }
        }
        assert_eq!(context.state.test_run_untold(), closed, "{case}");
        context.gemini.shutdown().await.unwrap();
        let sent = server.await.unwrap();
        let places = |text: &str| {
            let has = |frame: &Value| frame.to_string().contains(text);
            (0..sent.len())
                .filter(|&at| has(&sent[at]))
                .collect::<Vec<_>>()
        };
        let told = places("1/3 cases");
        assert_eq!(told.len(), usize::from(!closed), "{case}: {sent:?}");
        let replies = places("ready after thinking time");
        assert_eq!(replies.len(), usize::from(held), "{case}: {sent:?}");
        assert!(replies.iter().all(|reply| told[0] < *reply), "{case}");
    }
}
