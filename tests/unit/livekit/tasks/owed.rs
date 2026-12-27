//! What the room still owes the learner, and what each way a socket fails
//! leaves owed.

use super::*;

/// What the next socket is asked after its briefing, in the order sent.
async fn asked_of_the_next_socket(room: &mut TaskRoom<'_>, task: &PinnedTask) -> Vec<String> {
    let (replacement, mut frames) = live_fixture(task).await;
    room.gemini = replacement;
    room.resume_conversation().await;
    assert!(room.alive);
    room.gemini.shutdown().await.unwrap();
    next_frame(&mut frames).await.expect("the briefing");
    let mut asked = Vec::new();
    while let Some(frame) = next_frame(&mut frames).await {
        asked.push(frame);
    }
    asked
}

fn assert_asked(asked: &[String], expected: &[&str]) {
    assert_eq!(asked.len(), expected.len(), "{asked:?}");
    for (frame, request) in asked.iter().zip(expected) {
        assert!(frame.contains(request), "{request}: {asked:?}");
    }
}

/// A second request is one more thing owed, not a replacement for the first,
/// whose rung is already spent. The wrap-up question is one of them.
#[tokio::test]
async fn every_request_sent_is_owed_in_the_order_it_was_sent() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    let now = crate::current_epoch_seconds();
    room.session.tick(now + 780, false);
    room.ask_wrap_up(now).await;
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(
        &asked,
        &[
            HINT_REQUEST,
            DISCUSS_REQUEST,
            "Ask only this wrap-up question",
        ],
    );
}

/// Each reply that begins answers one request, the oldest, so a socket lost
/// between two answers still owes the second.
#[tokio::test]
async fn a_reply_answers_the_oldest_request_and_leaves_the_rest_owed() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    room.alive = false;
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[HINT_REQUEST, DISCUSS_REQUEST]);

    // However many pieces the reply comes in, it is one answer.
    room.on_gemini_event(Some(spoken())).await;
    room.on_gemini_event(Some(GeminiEvent::OutputTranscript("Look".into())))
        .await;
    room.on_gemini_event(Some(spoken())).await;
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[DISCUSS_REQUEST]);
    room.on_gemini_event(Some(GeminiEvent::OutputTranscript("Why".into())))
        .await;
    assert_asked(&asked_of_the_next_socket(&mut room, &task).await, &[]);
}

/// The rest of a reply already under way when the learner asked is not the
/// answer; the next reply is. A blank transcript is no reply at all.
#[tokio::test]
async fn a_reply_already_under_way_does_not_answer_a_new_request() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    room.on_gemini_event(Some(spoken())).await;
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    room.on_gemini_event(Some(spoken())).await;
    room.on_gemini_event(Some(GeminiEvent::OutputTranscript("Go on.".into())))
        .await;
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[HINT_REQUEST]);
    room.on_gemini_event(Some(GeminiEvent::OutputTranscript(" ".into())))
        .await;
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[HINT_REQUEST]);
}

/// The learner's confirmed Finish, which only tells Jim to wait.
async fn finish(room: &mut TaskRoom<'_>) {
    let finish = json!({"version": 1, "requestId": "finish-1", "action": "finish",
        "revisionId": "initial", "targetId": null})
    .to_string();
    room.on_data(Some(crate::runtime::TOPIC_TASK_ACTION), finish.as_bytes())
        .await;
    assert_eq!(room.session.phase, Phase::WrapUp);
}

/// `frame` told Jim of the Finish and asked for no reply.
fn assert_told_to_wait(frame: &str) {
    let frame: Value = serde_json::from_str(frame).unwrap();
    assert_eq!(frame["clientContent"]["turnComplete"], false, "{frame}");
    let text = frame["clientContent"]["turns"][0]["parts"][0]["text"].as_str();
    assert!(text.unwrap().contains("confirmed Finish"), "{frame}");
}

/// Finish and the wrap-up time tell Jim to wait, so nothing is owed for them
/// and they go as context, which starts no reply. One the interviewer never got
/// is in the next socket's briefing, once, when no reply is due before it.
#[tokio::test]
async fn a_notice_that_asks_jim_to_wait_owes_no_reply() {
    let config = task_config();
    let task = admitted().await;
    for alive in [true, false] {
        let (gemini, mut frames) = live_fixture(&task).await;
        let mut room = task_room(&config, task.clone(), gemini);
        room.alive = alive;
        finish(&mut room).await;
        assert!(owed(&room).is_empty());
        assert_eq!(room.owed.notices().is_some(), !alive);
        if !alive {
            let (replacement, replaced) = live_fixture(&task).await;
            room.gemini = replacement;
            frames = replaced;
            room.resume_conversation().await;
        }
        assert_told_to_wait(&next_frame(&mut frames).await.unwrap());
        assert!(room.owed.notices().is_none());
        assert_asked(&asked_of_the_next_socket(&mut room, &task).await, &[]);
    }
}

/// A notice still held came after every request owed and any speech left
/// unanswered, so a replacement that owes a reply gives it before being told to
/// wait, and the notice goes out with what is sent next.
#[tokio::test]
async fn a_replacement_that_owes_a_reply_gives_it_before_the_notice() {
    let config = task_config();
    let task = admitted().await;
    for speech in [false, true] {
        let (gemini, _frames) = live_fixture(&task).await;
        let mut room = task_room(&config, task.clone(), gemini);
        room.alive = false;
        if speech {
            room.transcript = "I think the stack".to_owned();
        } else {
            room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
        }
        finish(&mut room).await;

        let (replacement, mut frames) = live_fixture(&task).await;
        room.gemini = replacement;
        room.resume_conversation().await;
        assert!(room.alive);
        let briefing = next_frame(&mut frames).await.unwrap();
        assert!(!briefing.contains("confirmed Finish"), "{briefing}");
        if !speech {
            let asked = next_frame(&mut frames).await.unwrap();
            assert!(asked.contains(DISCUSS_REQUEST), "{asked}");
            assert!(!asked.contains("confirmed Finish"), "{asked}");
        }

        room.ask_wrap_up(crate::current_epoch_seconds()).await;
        let question = next_frame(&mut frames).await.unwrap();
        let told = question.find("confirmed Finish").expect("the notice");
        assert!(told < question.find("Ask only this wrap-up question").unwrap());
        assert!(room.owed.notices().is_none());
    }
}

/// Opening a replacement can take the last seconds of the attempt. Nothing is
/// sent to it then, and the attempt ends as it would have without the outage.
#[tokio::test]
async fn a_replacement_opened_past_the_deadline_is_told_nothing() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.alive = false;
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    room.session.deadline_at = Some(crate::current_epoch_seconds());
    room.resume_conversation().await;
    assert_eq!(room.session.phase, Phase::Feedback);
    room.gemini.shutdown().await.unwrap();
    assert_eq!(next_frame(&mut frames).await, None);
}

/// Context cuts off a reply being generated, so a notice that comes while Jim
/// is answering waits for him to finish.
#[tokio::test]
async fn a_notice_waits_for_the_reply_under_way() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    room.on_gemini_event(Some(spoken())).await;
    finish(&mut room).await;
    room.output.playout_deadline = std::time::Instant::now();

    // Asked already, so the tick has no question to put.
    room.wrap_up_asked_at = Some(crate::current_epoch_seconds());
    room.on_tick().await;
    assert!(room.owed.notices().is_some());
    assert!(frames.try_recv().is_err(), "sent over the reply");

    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    room.on_tick().await;
    assert_told_to_wait(&next_frame(&mut frames).await.unwrap());
    assert!(room.owed.notices().is_none());
    assert!(room.alive);
}

/// Any one sign of a reply or of speech under way is enough to hold a notice.
#[tokio::test]
async fn the_room_is_quiet_only_with_no_reply_or_speech_under_way() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    let now = crate::current_epoch_seconds();
    assert!(room.quiet(now));

    room.output.playout_deadline = std::time::Instant::now() + Duration::from_secs(60);
    assert!(!room.quiet(now), "Jim's audio is playing");
    room.output.playout_deadline = std::time::Instant::now();

    let idle = std::mem::replace(&mut room.words, Words::Current);
    assert!(!room.quiet(now), "his reply has begun");
    room.words = idle;

    room.reply.push_str("Look at");
    assert!(!room.quiet(now), "his reply is unfinished");
    room.reply.clear();

    room.suppress_output = true;
    assert!(!room.quiet(now), "a silent reply is under way");
    room.suppress_output = false;

    room.last_speech = now;
    assert!(!room.quiet(now), "the learner is speaking");
    room.last_speech = 0;
    assert!(room.quiet(now));
}

/// The provider can be preparing an answer before the room sees any output.
#[tokio::test]
async fn a_notice_waits_for_provider_output_to_begin() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.gemini.send_text("Ask a question.").await.unwrap();
    next_frame(&mut frames).await.unwrap();
    assert!(room.gemini.busy());
    assert!(room.owed.waiting_since().is_none());

    finish(&mut room).await;
    assert!(room.owed.notices().is_some());
    assert!(frames.try_recv().is_err(), "sent before the reply began");
}

/// A wrap-up question that comes due while the notice is held carries it, so
/// Jim never reads the question before being told the work is over.
#[tokio::test]
async fn a_request_carries_the_notices_held_before_it() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.words = Words::Current;
    finish(&mut room).await;
    room.ask_wrap_up(crate::current_epoch_seconds()).await;
    let frame = next_frame(&mut frames).await.unwrap();
    let told = frame.find("confirmed Finish").expect("the notice");
    assert!(told < frame.find("Ask only this wrap-up question").unwrap());
    assert!(room.owed.notices().is_none());
    assert_eq!(owed(&room).len(), 1);
}

/// Ticks `room` once its clock has moved `after` on, and says whether it still
/// trusts its socket. The backoff keeps the tick from opening another. Playout
/// is timed on the clock a test cannot move, so what was playing is ended.
async fn trusts_socket_after(room: &mut TaskRoom<'_>, after: Duration) -> bool {
    room.output.playout_deadline = std::time::Instant::now();
    tokio::time::pause();
    tokio::time::advance(after).await;
    room.recovery.failed_attempt(Instant::now());
    room.on_tick().await;
    tokio::time::resume();
    room.alive
}

/// A completion that said nothing is no answer, so the socket still has only
/// the stall to give one.
#[tokio::test]
async fn a_socket_that_completes_in_silence_is_replaced_at_the_stall() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    let half = crate::livekit::turn::PROMPT_STALL / 2;
    assert!(trusts_socket_after(&mut room, half).await);
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert!(!trusts_socket_after(&mut room, half).await);
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[HINT_REQUEST]);
}

/// One reply can answer two requests sent back to back. A socket that spoke,
/// completed and then had nothing to add answered both, and is neither
/// replaced nor asked the second again. One that cut the reply short, or took
/// another turn and said nothing in it, did not. A muted turn was asked to say
/// nothing, so it tells neither way, spoken over or not.
#[tokio::test]
async fn a_socket_quiet_after_a_whole_answer_has_answered_what_came_before_it() {
    let config = task_config();
    let task = admitted().await;
    for (completions, muted, spoken_over, covered) in [
        (0, false, false, false),
        (1, false, false, true),
        (1, true, false, true),
        (1, true, true, true),
        (2, false, false, false),
    ] {
        let (gemini, _frames) = live_fixture(&task).await;
        let mut room = task_room(&config, task.clone(), gemini);
        let (output, _frames) = crate::livekit::tests::test_output_audio();
        room.output = output;
        room.send_or_queue(HINT_REQUEST.to_owned()).await;
        room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
        room.on_gemini_event(Some(spoken())).await;
        for _ in 0..completions {
            room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
        }
        if muted {
            room.suppress_output = true;
            if spoken_over {
                room.on_gemini_event(Some(spoken())).await;
                room.on_gemini_event(Some(GeminiEvent::Interrupted)).await;
            }
            room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
        }

        // The wait counts from the last of the answer the learner heard.
        let stall = crate::livekit::turn::PROMPT_STALL;
        assert!(trusts_socket_after(&mut room, stall / 2).await);
        assert_eq!(
            trusts_socket_after(&mut room, stall).await,
            covered,
            "{completions} completions, then muted: {muted}, spoken over: {spoken_over}"
        );
        let asked = asked_of_the_next_socket(&mut room, &task).await;
        let expected: &[&str] = if covered { &[] } else { &[DISCUSS_REQUEST] };
        assert_asked(&asked, expected);
    }
}

/// A long answer can play for longer than the stall. The learner is hearing
/// Jim all that time, so the wait for the next answer starts when it ends.
#[tokio::test]
async fn the_wait_for_an_answer_starts_once_jim_has_finished_speaking() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.owed.asked(HINT_REQUEST.to_owned());
    let stall = crate::livekit::turn::PROMPT_STALL;
    tokio::time::pause();
    tokio::time::advance(stall).await;
    assert!(!room.owed.stalled(true, true));
    tokio::time::advance(stall / 2).await;
    assert!(!room.owed.stalled(false, true));
    tokio::time::advance(stall / 2).await;
    assert!(room.owed.stalled(false, true));
}

/// A learner who speaks over the answer cuts it short, so it answered only the
/// request it began on, though Gemini then completes the turn.
#[tokio::test]
async fn an_answer_spoken_over_leaves_the_second_request_owed() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    for event in [
        spoken(),
        GeminiEvent::Interrupted,
        GeminiEvent::TurnComplete,
    ] {
        room.on_gemini_event(Some(event)).await;
    }
    let stall = crate::livekit::turn::PROMPT_STALL;
    assert!(!trusts_socket_after(&mut room, stall + Duration::from_secs(1)).await);
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[DISCUSS_REQUEST]);
}

/// A request sent after an answer began is not one that answer can cover.
#[tokio::test]
async fn a_request_sent_during_an_answer_is_still_owed_after_it() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    room.send_or_queue(HINT_REQUEST.to_owned()).await;
    room.on_gemini_event(Some(spoken())).await;
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    let stall = crate::livekit::turn::PROMPT_STALL;
    assert!(!trusts_socket_after(&mut room, stall + Duration::from_secs(1)).await);
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[DISCUSS_REQUEST]);
}

/// A tool call answers nothing, but it is the socket at work: the wait starts
/// over from the answer it is sent.
#[tokio::test]
async fn a_tool_call_answers_no_request_and_restarts_the_wait() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    room.send_or_queue(DISCUSS_REQUEST.to_owned()).await;
    let stall = crate::livekit::turn::PROMPT_STALL;
    assert!(trusts_socket_after(&mut room, stall / 2).await);
    let call = crate::gemini::GeminiFunctionCall {
        id: "call-1".into(),
        name: "read_editor".into(),
        args: json!({}),
    };
    room.on_gemini_event(Some(GeminiEvent::ToolCall(vec![call])))
        .await;
    assert!(trusts_socket_after(&mut room, stall / 2).await);
    assert!(!trusts_socket_after(&mut room, stall / 2).await);
    let asked = asked_of_the_next_socket(&mut room, &task).await;
    assert_asked(&asked, &[DISCUSS_REQUEST]);
}

/// A follow-up granted in answers the socket never took was never asked, so it
/// is not spent and no later answer reads as given after it.
#[tokio::test]
async fn a_followup_in_answers_that_failed_to_send_is_taken_back() {
    let config = task_config();
    let task = admitted().await;
    for sent in [true, false] {
        let (mut gemini, _frames) = live_fixture(&task).await;
        if !sent {
            gemini.shutdown().await.unwrap();
        }
        let mut room = task_room(&config, task.clone(), gemini);
        let call = crate::gemini::GeminiFunctionCall {
            id: "call-1".into(),
            name: "request_targeted_followup".into(),
            args: json!({"checkId": "trace"}),
        };
        room.on_gemini_event(Some(GeminiEvent::ToolCall(vec![call])))
            .await;
        assert_eq!(room.alive, sent);
        let granted = room.session.support_context();
        assert_eq!(granted.as_array().unwrap().len(), usize::from(sent));
    }
}

/// Sockets that open and never answer live one stall each, too short to earn
/// the budget back, so a request nobody answers is not replayed for ever.
#[test]
fn sockets_that_only_stall_use_up_the_recovery_budget() {
    let mut now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    for _ in 0..crate::livekit::GEMINI_RESTART_LIMIT {
        now += crate::livekit::turn::PROMPT_STALL + Duration::from_secs(3);
        budget.failed(now);
        assert!(budget.start_attempt(now));
        budget.recovered(now);
    }
    budget.failed(now + crate::livekit::turn::PROMPT_STALL);
    assert!(budget.exhausted());
}

/// A recording reply that never completes leaves its audio behind it. The
/// question asked once its time ran out has a reply of its own, so hearing it
/// begin answers it.
#[tokio::test]
async fn a_question_after_a_recording_reply_that_never_ended_is_answered_once_heard() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let (output, _frames) = crate::livekit::tests::test_output_audio();
    room.output = output;
    let now = crate::current_epoch_seconds();
    room.session.tick(now + 780, false);
    room.wrap_up_recording_since = Some(0);
    room.suppress_output = true;
    room.on_gemini_event(Some(spoken())).await;
    room.last_speech = 0;
    room.ask_wrap_up(now).await;
    assert_eq!(owed(&room).len(), 1);
    room.on_gemini_event(Some(spoken())).await;
    assert!(owed(&room).is_empty());
}

/// With no hint left, Hint about another target only tells Jim which one the
/// learner chose, so a socket that keeps quiet has done as told.
#[tokio::test]
async fn a_new_target_with_no_request_owes_no_reply() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.session.hint_rungs_used = room.session.task.hint_limit;
    let language = room.session.task.language().to_owned();
    let target = room.session.task.exercise.targets_in(&language)[0]
        .id
        .clone();
    let hint = json!({"version": 1, "requestId": "hint-1", "action": "hint",
        "revisionId": null, "targetId": target})
    .to_string();
    room.on_data(Some(crate::runtime::TOPIC_TASK_ACTION), hint.as_bytes())
        .await;
    assert_eq!(room.session.active_target_id, Some(target));
    assert!(owed(&room).is_empty());
    assert!(room.owed.waiting_since().is_none());
}

/// A held notice is no request: nothing is owed for it or waited for, and a
/// reply that begins does not use it up.
#[test]
fn a_held_notice_is_not_a_request() {
    let mut owed = Owed::default();
    owed.queue_notice("Wait for the platform.".to_owned());
    owed.reply_began();
    owed.produced();
    owed.completed(true);
    assert!(!owed.owes_reply());
    assert!(owed.waiting_since().is_none());
    assert_eq!(owed.turns().count(), 0);
    assert_eq!(owed.notices().as_deref(), Some("Wait for the platform."));
}

/// Asking again does not give a silent socket more time, or a learner who keeps
/// asking would never get another one.
#[tokio::test(start_paused = true)]
async fn asking_again_does_not_put_off_the_stall() {
    let stall = crate::livekit::turn::PROMPT_STALL;
    let mut owed = Owed::default();
    owed.asked(HINT_REQUEST.to_owned());
    tokio::time::advance(stall / 2).await;
    owed.asked(DISCUSS_REQUEST.to_owned());
    tokio::time::advance(stall / 2).await;
    assert!(owed.stalled(false, false));
}

/// A request made while the last reply may still have answered an older one
/// gets the whole wait.
#[tokio::test(start_paused = true)]
async fn a_request_after_a_reply_starts_its_own_wait() {
    let stall = crate::livekit::turn::PROMPT_STALL;
    let mut owed = Owed::default();
    owed.asked(HINT_REQUEST.to_owned());
    owed.asked(DISCUSS_REQUEST.to_owned());
    owed.reply_began();
    owed.produced();
    owed.completed(false);
    tokio::time::advance(stall / 2).await;
    owed.asked(HINT_REQUEST.to_owned());
    tokio::time::advance(stall / 2).await;
    assert!(!owed.stalled(false, false));
    tokio::time::advance(stall / 2).await;
    assert!(owed.stalled(false, false));
}

/// Anything the socket produces shows it is at work, so the wait starts again,
/// and ends when no request is left to wait for.
#[tokio::test(start_paused = true)]
async fn output_restarts_the_wait_only_for_what_is_owed() {
    let stall = crate::livekit::turn::PROMPT_STALL;
    let mut owed = Owed::default();
    owed.asked(HINT_REQUEST.to_owned());
    tokio::time::advance(stall / 2).await;
    owed.produced();
    tokio::time::advance(stall / 2).await;
    assert!(!owed.stalled(false, false));
    tokio::time::advance(stall / 2).await;
    assert!(owed.stalled(false, false));

    owed.reply_began();
    owed.produced();
    assert!(owed.waiting_since().is_none());
}
