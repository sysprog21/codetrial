use super::transcript::MAX_TRANSCRIPT_CHARS;
use super::*;
use crate::tasks::session::OutcomeKind;
use crate::tasks::test_support::admitted;

#[test]
fn healthy_sockets_refill_recovery_budget_across_more_than_one_session_limit() {
    let mut now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    for _ in 0..super::super::GEMINI_RESTART_LIMIT * 2 {
        now += super::super::HEALTHY_GEMINI_SOCKET;
        budget.failed(now);
        assert!(budget.start_attempt(now));
        assert_eq!(budget.attempts, 1);
        budget.recovered(now);
    }
}

#[test]
fn failed_recovery_contexts_wait_and_exhaust_without_false_healthy_resets() {
    let mut now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    budget.failed(now);
    for _ in 0..super::super::GEMINI_RESTART_LIMIT {
        assert!(budget.start_attempt(now));
        budget.failed_attempt(now);
        assert!(!budget.start_attempt(now + Duration::from_millis(1)));
        now += super::super::COLD_OPEN_BACKOFF;
    }
    assert!(budget.exhausted());
    budget.failed(now + Duration::from_secs(600));
    assert!(!budget.start_attempt(now + Duration::from_secs(600)));
}

#[tokio::test]
async fn timed_wrap_up_preserves_remaining_work_and_finish_allows_stopping() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.tick(880, false);
    assert_eq!(session.phase, Phase::WrapUp);
    for _ in 0..3 {
        assert!(session.next_wrap_up_check().is_some());
    }
    assert!(session.next_wrap_up_check().is_none());
    assert!(session.final_revision_id.is_none());
    session
        .acknowledge_edit("late-edit", "latest learner work", 990)
        .unwrap();
    session.tick(1000, false);
    assert_eq!(session.phase, Phase::Feedback);
    assert_eq!(session.revisions["late-edit"].code, "latest learner work");
    assert!(session.final_revision_id.is_some());
}

#[tokio::test]
async fn lost_room_interrupts_the_attempt_with_its_frozen_work_but_never_setup() {
    let mut session = TaskSession::new(admitted().await, 100);
    assert!(lost_room_review(&mut session, "lost-room").is_none());
    assert_eq!(session.phase, Phase::Ready);
    session.start(101);
    session
        .acknowledge_edit("last-edit", "preserved learner code", 102)
        .unwrap();
    let review = lost_room_review(&mut session, "lost-room").unwrap();
    let assessment = &review["taskAssessment"];
    assert_eq!(assessment["sessionId"], "lost-room");
    assert_eq!(assessment["outcome"]["outcome"], "interrupted");
    assert_eq!(assessment["outcome"]["cause"], "room_loss");
    assert_eq!(assessment["finalRevisionId"], "last-edit");
    assert_eq!(assessment["finalCode"], "preserved learner code");
    assert!(assessment.get("dimensions").is_none());
    assert_eq!(
        session.revisions["last-edit"].code,
        "preserved learner code"
    );
    assert!(lost_room_review(&mut session, "lost-room").is_none());
}

#[tokio::test]
async fn a_page_that_left_is_never_finalized_as_completed() {
    let rejoin = Duration::from_secs(120);
    let gone = |seconds| Some(Duration::from_secs(seconds));
    let mut session = TaskSession::new(admitted().await, 100);
    assert_eq!(page_loss(&session, None, rejoin), PageLoss::Wait);

    // Before Start the account is freed once the page has been away briefly,
    // whether it left or never joined.
    assert_eq!(page_loss(&session, gone(2), rejoin), PageLoss::Wait);
    assert_eq!(page_loss(&session, gone(10), rejoin), PageLoss::Stop);
    // Before Start nothing is interrupted, however short the rejoin window.
    assert_eq!(
        page_loss(&session, gone(2), Duration::from_secs(1)),
        PageLoss::Wait
    );
    session.start(100);
    assert_eq!(page_loss(&session, gone(5), rejoin), PageLoss::Wait);
    assert_eq!(
        page_loss(&session, gone(120), rejoin),
        PageLoss::Interrupted
    );
    // A deadline passing while it is gone is the session's: `expire` knows.
    session.page_left();
    let deadline = session.deadline_at.unwrap();
    session.tick(deadline, false);
    assert_eq!(session.outcome.unwrap().outcome, OutcomeKind::Interrupted);
    assert_eq!(page_loss(&session, gone(500), rejoin), PageLoss::Wait);
}

#[test]
fn successful_returns_do_not_exhaust_provider_recovery() {
    let now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    for _ in 0..super::super::GEMINI_RESTART_LIMIT * 3 {
        budget.allow_immediate(now);
        budget.failed(now);
        assert!(budget.start_attempt(now));
        budget.recovered(now);
        assert_eq!(budget.attempts, 0);
    }
    budget.allow_immediate(now);
    assert!(budget.start_attempt(now));
    budget.failed_attempt(now);
    assert_eq!(budget.attempts, 1);
}

/// A page back while its socket has already failed restarts nothing on purpose:
/// the replacement is a recovery, counted and shown as one.
#[test]
fn a_return_during_an_outage_does_not_refund_its_recovery() {
    let now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    budget.failed(now);
    budget.allow_immediate(now);
    budget.failed(now);
    assert_eq!(budget.outage_availability(), Some(Interviewer::Degraded));
    assert!(budget.start_attempt(now));
    budget.recovered(now);
    assert_eq!(budget.attempts, 1);
}

#[test]
fn deliberate_restart_can_succeed_after_the_last_real_recovery() {
    let now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    budget.attempts = super::super::GEMINI_RESTART_LIMIT;
    budget.allow_immediate(now);
    assert!(budget.start_attempt(now));
    budget.recovered(now);
    assert_eq!(budget.attempts, super::super::GEMINI_RESTART_LIMIT);
    budget.allow_immediate(now);
    assert!(budget.start_attempt(now));
    budget.failed_attempt(now);
    assert!(budget.exhausted());
}

#[tokio::test]
async fn a_replacement_connection_is_briefed_with_the_conversation_it_missed() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.observe_turn("turn-1", "The stack holds the openers still waiting.", 101);

    // Greek letters stand for a turn the recognizer returned in another script;
    // the script, not any language, is what the rule tests.
    session.observe_turn(
        "turn-2",
        "\u{3b1}\u{3b2}\u{3b3}\u{3b4} \u{3b5}\u{3b6}\u{3b7}\u{3b8} \u{3b9}\u{3ba}\u{3bb}\u{3bc}",
        102,
    );
    let briefing = recovery_conversation(
        &session,
        "What must stay true as the loop advances?",
        "I think the top of the stack",
    );
    assert!(briefing.contains("The stack holds the openers still waiting."));
    assert!(briefing.contains(crate::agent::UNRECOGNIZED_TURN));
    assert!(!briefing.contains("\u{3b1}\u{3b2}"));
    assert!(briefing.contains("What must stay true as the loop advances?"));
    assert!(briefing.contains("owed a reply"));
    assert!(briefing.contains("I think the top of the stack"));
    assert!(briefing.contains("BEGIN UNTRUSTED RECENT CONVERSATION"));
    let settled = recovery_conversation(&session, "", "  ");
    assert!(settled.contains("No learner speech is waiting"));
}

#[test]
fn a_deliberate_restart_is_not_shown_as_an_outage_until_it_fails() {
    let now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    budget.allow_immediate(now);
    budget.failed(now);
    assert_eq!(budget.outage_availability(), None);
    assert!(budget.start_attempt(now));
    budget.failed_attempt(now);
    assert_eq!(budget.outage_availability(), Some(Interviewer::Degraded));
    let mut budget = RecoveryBudget::new(now);
    budget.allow_immediate(now);
    budget.failed(now);
    assert!(budget.start_attempt(now));
    budget.recovered(now);
    assert_eq!(budget.attempts, 0);
    assert_eq!(budget.outage_availability(), Some(Interviewer::Degraded));
}

/// The next frame the fixture socket received, failing rather than waiting
/// forever when none is sent.
async fn next_frame(
    frames: &mut tokio::sync::mpsc::UnboundedReceiver<Option<String>>,
) -> Option<String> {
    tokio::time::timeout(Duration::from_secs(5), frames.recv())
        .await
        .expect("no frame was sent")
        .unwrap()
}

fn task_config() -> crate::config::AgentConfig {
    crate::livekit::tests::live_config("GOOGLE_API_KEY", "task-test-key")
}

/// A Gemini Live socket on a local port: completes setup, then hands every
/// later frame to the test through the returned channel, a close included.
async fn live_fixture(
    task: &PinnedTask,
) -> (
    GeminiLiveSession,
    tokio::sync::mpsc::UnboundedReceiver<Option<String>>,
) {
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::Message;
    let config = task_config();
    let keys = GeminiKeys::from_config(&config);
    let boot = TaskLive::new(&config, task);
    let (listener, url) = crate::livekit::tests::live_listener().await;
    let (frames, received) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut socket = crate::livekit::tests::accept_live(&listener).await;
        loop {
            match socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    let _ = frames.send(Some(text.to_string()));
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => {
                    let _ = frames.send(None);
                    return;
                }
                Some(Ok(_)) => {}
            }
        }
    });
    let gemini = crate::livekit::tests::fixture_session_at(&url, &keys, &boot, None)
        .await
        .unwrap();
    (gemini, received)
}

#[tokio::test]
async fn a_replaced_socket_is_closed_rather_than_left_reading() {
    let task = admitted().await;
    let (mut gemini, mut old) = live_fixture(&task).await;
    let (replacement, _new) = live_fixture(&task).await;
    let mut usage = LiveUsage::new();
    retire_socket(&mut gemini, replacement, &mut usage, "task-room").await;
    assert_eq!(usage.socket, 2);
    let closed = tokio::time::timeout(Duration::from_secs(5), old.recv())
        .await
        .expect("the old socket stayed open");
    assert_eq!(closed, Some(None));
}

#[tokio::test]
async fn a_followup_from_a_replaced_socket_precedes_the_next_answer() {
    use crate::tasks::session::Support;

    for buffered in ["", "  ", "I traced the input."] {
        let buffered_turn = !buffered.trim().is_empty();
        let task = admitted().await;
        let mut session = TaskSession::new(task.clone(), 100);
        session.start(100);
        let grant = session.targeted_followup("trace").unwrap();
        let (mut replacement, _frames) = live_fixture(&task).await;
        brief_replacement(
            &mut replacement,
            &mut session,
            "What does the stack hold?",
            buffered,
            &mut Owed::default(),
        )
        .await
        .unwrap();
        assert_eq!(
            session.support_context()[0]["afterTurnOrdinal"],
            u64::from(buffered_turn),
            "any buffered answer already belongs to the old reply"
        );

        if buffered_turn {
            session.observe_turn("before", buffered, 101);
            session.reply_completed(101, super::super::turn::LATE_TRANSCRIPT_GRACE);
            session
                .record_check("trace", "unresolved", "initial", "before")
                .unwrap();
            assert_eq!(session.checks["trace"].support, Support::None);
        }
        session.observe_turn("after", "The stack holds open brackets.", 102);
        session.reply_completed(102, super::super::turn::LATE_TRANSCRIPT_GRACE);
        session
            .record_check("trace", "covered", "initial", "after")
            .unwrap();
        assert_eq!(
            session.checks["trace"].support_request_id.as_deref(),
            grant["supportRequestId"].as_str(),
            "the new answer follows the old socket's follow-up"
        );
    }
}

#[tokio::test]
async fn the_briefing_asks_for_a_reply_only_when_one_is_owed_and_nothing_else_will() {
    let task = admitted().await;
    let mut session = TaskSession::new(task.clone(), 100);
    let briefing_turn = |frame: Option<String>| {
        let frame: Value = serde_json::from_str(&frame.unwrap()).unwrap();
        frame["clientContent"]["turnComplete"].as_bool().unwrap()
    };

    // Speech the dropped socket never answered: the briefing asks for the
    // reply.
    let (mut gemini, mut frames) = live_fixture(&task).await;
    let mut owed = Owed::default();
    brief_replacement(
        &mut gemini,
        &mut session,
        "",
        "I think the stack",
        &mut owed,
    )
    .await
    .unwrap();
    assert!(briefing_turn(next_frame(&mut frames).await));
    // Nothing owed: the briefing is context only, and Jim waits.
    let (mut gemini, mut frames) = live_fixture(&task).await;
    brief_replacement(&mut gemini, &mut session, "", "  ", &mut owed)
        .await
        .unwrap();
    assert!(!briefing_turn(next_frame(&mut frames).await));
    // Owed, but a queued action is replayed next and draws the reply itself.
    let (mut gemini, mut frames) = live_fixture(&task).await;
    let mut owed = Owed::default();
    owed.queue(DISCUSS_REQUEST.to_owned());
    brief_replacement(
        &mut gemini,
        &mut session,
        "",
        "I think the stack",
        &mut owed,
    )
    .await
    .unwrap();
    assert!(!briefing_turn(next_frame(&mut frames).await));
    assert!(next_frame(&mut frames).await.is_some());

    // One only told to wait draws no reply, so the briefing still asks.
    let (mut gemini, mut frames) = live_fixture(&task).await;
    let mut owed = Owed::default();
    owed.queue_notice("Wait for the platform.".to_owned());
    brief_replacement(&mut gemini, &mut session, "", "I think", &mut owed)
        .await
        .unwrap();
    assert!(briefing_turn(next_frame(&mut frames).await));
}

#[tokio::test]
async fn a_session_dropped_without_shutdown_still_closes_its_socket() {
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;
    drop(gemini);
    let closed = tokio::time::timeout(Duration::from_secs(5), frames.recv())
        .await
        .expect("the dropped session kept its socket open");
    assert_eq!(closed, Some(None));
}

#[test]
fn a_started_attempt_holds_the_next_one_for_the_backoff() {
    let now = Instant::now();
    let mut budget = RecoveryBudget::new(now);
    budget.failed(now);
    assert!(budget.start_attempt(now));
    // No failure reported yet: the attempt itself sets the wait.
    assert!(!budget.start_attempt(now + super::super::COLD_OPEN_BACKOFF / 2));
    assert!(budget.start_attempt(now + super::super::COLD_OPEN_BACKOFF));
}

/// The cap is the largest revision the session accepts, at JSON's worst
/// spelling of each byte, plus room for the envelope around it, and no more.
#[test]
fn a_task_message_holds_the_largest_revision_and_little_else() {
    let worst = serde_json::to_vec(&json!({"type": "task.revision", "version": 1,
        "requestId": "r".repeat(64), "revisionId": "v".repeat(64),
        "code": "\0".repeat(MAX_CODE_BYTES), "trigger": "discuss"}))
    .unwrap()
    .len();
    assert!(worst <= MAX_TASK_MESSAGE_BYTES, "{worst}");
    assert!(MAX_TASK_MESSAGE_BYTES - worst <= 4096, "{worst}");
}

#[test]
fn each_recorded_usage_is_counted_into_the_room_total() {
    let mut usage = LiveUsage::new();
    let turn = crate::gemini::TokenUsage {
        prompt: 7,
        response: 3,
        total: 10,
        ..Default::default()
    };
    usage.record("task-room", turn);
    usage.record("task-room", turn);
    assert_eq!(usage.events, 2);
    assert_eq!((usage.total.prompt, usage.total.total), (14, 20));
    let summary = usage.summary("task-room", "live-model", super::super::LiveOutcome::Ok);
    assert!(
        summary.starts_with("codetrial live_usage room=task-room "),
        "{summary}"
    );
    assert!(summary.contains(" model=live-model "), "{summary}");
    assert!(summary.contains(" sockets=1 "), "{summary}");
}

#[test]
fn the_learner_is_speaking_for_three_seconds_after_their_last_word() {
    assert!(speaking(10, 10));
    assert!(speaking(10, 12));
    assert!(!speaking(10, 13));
}

#[test]
fn a_wrap_up_question_waits_for_an_answer_or_its_time() {
    let wait = default_number("wrapUpAnswerSeconds");
    let quiet = 0;
    // The first one is asked as soon as the learner is quiet.
    assert!(wrap_up_due(None, None, 0, quiet, 100));
    assert!(!wrap_up_due(None, None, 0, 99, 100));
    // The next waits for a turn completed after the question...
    assert!(!wrap_up_due(Some(100), None, 100, quiet, 101));
    assert!(wrap_up_due(Some(100), None, 101, quiet, 101));
    // ...or for the time an answer is given, exactly.
    assert!(!wrap_up_due(Some(100), None, 100, quiet, 100 + wait - 1));
    assert!(wrap_up_due(Some(100), None, 100, quiet, 100 + wait));
    // Speech still holds it, even when it is due.
    assert!(!wrap_up_due(Some(100), None, 101, 100 + wait, 100 + wait));

    // An answer handed back for recording holds the next question, or feedback,
    // until the reply completes, but no longer than an answer gets.
    assert!(!wrap_up_due(Some(100), Some(101), 101, quiet, 102));
    assert!(!wrap_up_due(
        Some(100),
        Some(101),
        101,
        quiet,
        101 + wait - 1
    ));
    assert!(wrap_up_due(Some(100), Some(101), 101, quiet, 101 + wait));
}

#[tokio::test]
async fn a_wrap_up_answer_asks_for_a_reply_so_its_check_can_be_recorded() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    let (context, reply) = captured_turn_context(&session, "turn-1", None);
    assert!(!reply);
    assert!(context.contains("turn-1") && !context.contains("record_task_check"));
    session.tick(880, false);
    assert_eq!(session.phase, Phase::WrapUp);
    // Wrap-up before a question was asked is still ordinary conversation.
    assert!(!captured_turn_context(&session, "turn-2", None).1);
    let (context, reply) = captured_turn_context(&session, "turn-3", Some(880));
    assert!(reply);
    assert!(context.contains("turn-3") && context.contains("record_task_check"));
}

#[tokio::test]
async fn finish_ends_wrap_up_without_an_interviewer_only_once_recovery_is_spent() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.tick(880, false);

    // Timed wrap-up: the learner has not chosen to stop, so the deadline ends
    // it.
    assert!(!finish_without_interviewer(&session, true));
    session.final_revision_id = Some("initial".into());
    assert!(!finish_without_interviewer(&session, false));
    assert!(finish_without_interviewer(&session, true));
}

#[tokio::test]
async fn failed_wrap_up_send_preserves_the_question_and_its_budget() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.tick(880, false);
    let (mut failed, mut closed) = live_fixture(&session.task).await;
    failed.shutdown().await.unwrap();
    assert!(next_frame(&mut closed).await.is_none());
    let first = session.next_wrap_up_check().unwrap();
    let mut asked_at = None;
    for _ in 0..4 {
        assert!(
            send_wrap_up_question(&mut failed, &mut session, &first, &mut asked_at, 880)
                .await
                .is_err()
        );
        assert_eq!(asked_at, None);
        assert_eq!(
            session.next_wrap_up_check().as_deref(),
            Some(first.as_str())
        );
    }

    let (mut replacement, mut frames) = live_fixture(&session.task).await;
    send_wrap_up_question(&mut replacement, &mut session, &first, &mut asked_at, 900)
        .await
        .unwrap();
    assert_eq!(asked_at, Some(900));
    assert!(!wrap_up_due(asked_at, None, 0, 0, 901));
    let frame = next_frame(&mut frames).await.unwrap();
    assert!(frame.contains(session.task.exercise.check_question(&first).unwrap()));
    let mut asked = vec![first];
    while let Some(id) = session.next_wrap_up_check() {
        assert!(!asked.contains(&id));
        send_wrap_up_question(&mut replacement, &mut session, &id, &mut asked_at, 920)
            .await
            .unwrap();
        assert!(next_frame(&mut frames).await.is_some());
        asked.push(id);
    }
    assert_eq!(asked.len(), default_number("wrapUpChecks") as usize);
    replacement.shutdown().await.unwrap();
}

#[tokio::test]
async fn an_end_the_deadline_beat_is_not_reported_as_an_action_to_retry() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    assert!(!refusal_is_moot(&session));
    let deadline = session.deadline_at.unwrap();
    let late = serde_json::from_value(json!({"version": 1, "requestId": "late-end",
        "outcome": "invalid", "cause": "fullscreen", "durationMs": 0}))
    .unwrap();

    // The end is refused, because the deadline completed the attempt first, and
    // the refusal is one the page has nothing to retry for.
    assert!(session.end(late, deadline).is_err());
    assert_eq!(session.phase, Phase::Feedback);
    assert!(refusal_is_moot(&session));
}

#[tokio::test]
async fn a_socket_dropped_without_shutdown_still_closes() {
    let task = admitted().await;
    let (gemini, mut frames) = live_fixture(&task).await;

    // An early return lets a session go with no orderly close; its reader must
    // not keep the socket, and the provider slot, open.
    drop(gemini);
    assert!(next_frame(&mut frames).await.is_none());
}

#[test]
fn a_reply_owed_past_the_prompt_stall_marks_the_socket_stalled() {
    let since = Instant::now();
    let stall = super::super::turn::PROMPT_STALL;
    assert!(!reply_stalled(None, since + stall));
    assert!(!reply_stalled(
        Some(since),
        since + stall - Duration::from_millis(1)
    ));
    assert!(reply_stalled(Some(since), since + stall));
}

#[tokio::test]
async fn a_page_that_never_joins_is_let_go_counting_from_its_admission() {
    let session = TaskSession::new(admitted().await, 100);
    let admitted_at = Instant::now() - Duration::from_secs(11);
    let rejoin = Duration::from_secs(default_number("pendingAdmissionSeconds"));
    let gone_for = absent_since(false, admitted_at).map(|at| at.elapsed());
    assert_eq!(page_loss(&session, gone_for, rejoin), PageLoss::Stop);
    assert_eq!(absent_since(true, admitted_at), None);
}

#[tokio::test]
async fn a_page_gone_for_good_ends_the_attempt_as_interrupted_and_nothing_else_does() {
    let rejoin = Duration::from_secs(120);
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    let gone = |seconds| Some(Duration::from_secs(seconds));
    assert_eq!(
        settle_loss(&mut session, gone(5), rejoin, 110),
        PageLoss::Wait
    );
    assert!(session.outcome.is_none());
    assert_eq!(
        settle_loss(&mut session, gone(120), rejoin, 220),
        PageLoss::Interrupted
    );
    assert_eq!(session.outcome.unwrap().outcome, OutcomeKind::Interrupted);
}

#[tokio::test]
async fn only_an_attempt_that_ended_short_is_reviewed_without_a_model() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    assert!(review_without_model(&session, "room").is_none());
    session.conclude(Cause::Fullscreen, 0, 200);
    assert!(review_without_model(&session, "room").is_some());

    let mut finished = TaskSession::new(admitted().await, 100);
    finished.start(100);
    finished.conclude(Cause::Finish, 0, 200);
    assert!(review_without_model(&finished, "room").is_none());
}

#[test]
fn a_page_that_leaves_before_start_does_not_mute_the_greeting() {
    assert!(!mutes_on_departure(Phase::Ready));
    assert!(mutes_on_departure(Phase::Work));
    assert!(mutes_on_departure(Phase::WrapUp));
}

#[tokio::test]
async fn a_replacement_is_opened_without_the_learner_s_code_and_briefed_with_it() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session
        .acknowledge_edit("e1", "LEARNER_SECRET_MARKER = 1", 110)
        .unwrap();
    assert!(
        !session
            .recovery_instructions()
            .contains("LEARNER_SECRET_MARKER")
    );
    let starter = session.task.exercise.starter(session.task.language());
    assert_eq!(
        session.recovery_instructions(),
        session
            .task
            .prompt(Phase::Work, None, starter.unwrap_or(""))
            .unwrap()
    );
    assert!(session.provider_context().contains("LEARNER_SECRET_MARKER"));
    assert!(session.learner_state().contains("LEARNER_SECRET_MARKER"));
    let (mut live, mut frames) = live_fixture(&session.task).await;
    brief_replacement(&mut live, &mut session, "", "", &mut Owed::default())
        .await
        .unwrap();
    let briefing = next_frame(&mut frames).await.unwrap();
    assert!(briefing.contains("LEARNER_SECRET_MARKER"));
    assert!(!briefing.contains(&session.recovery_instructions()));
    live.shutdown().await.unwrap();
}

#[tokio::test]
async fn the_wrap_up_request_names_the_check_s_question() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.tick(880, false);
    let id = session.next_wrap_up_check().unwrap();
    let request = wrap_up_request(&session, &id);
    assert!(request.contains(session.task.exercise.check_question(&id).unwrap()));
    assert!(request.starts_with("Ask only this wrap-up question"));
}

/// Jim can look at a whiteboard drawing, and only through the room loop: the
/// session has no board, so it never answers `read_board` itself.
#[tokio::test]
async fn jim_may_read_the_whiteboard_but_the_session_does_not_answer_for_it() {
    let tools = crate::gemini::task_tool_declarations();
    let names: Vec<_> = tools
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&TOOL_READ_BOARD), "{names:?}");
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    assert_eq!(
        session.answer_tool(TOOL_READ_BOARD, &json!({})),
        json!({"error": "tool unavailable in task mode"})
    );
}

/// Held panel notes go as one message, oldest first.
#[test]
fn panel_notes_go_together_oldest_first() {
    assert_eq!(panel_message(&["one".to_owned()]), "DEFENSE PANEL: one");
    assert_eq!(
        panel_message(&["first".to_owned(), "second".to_owned()]),
        "DEFENSE PANEL, in order: (1) first (2) second"
    );
}

/// Jim gets the hint tool only from a defense that allows hints.
#[test]
fn the_hint_tool_is_offered_only_when_hints_are_allowed() {
    let names = |tools: serde_json::Value| -> Vec<String> {
        tools
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap_or_default().to_owned())
            .collect()
    };
    let base = crate::gemini::task_tool_declarations();
    let hint = crate::tasks::defense::HINT_TOOL_NAME.to_owned();
    assert!(!names(with_hint_tool(base.clone(), 0)).contains(&hint));
    let offered = names(with_hint_tool(base.clone(), 1));
    assert!(offered.contains(&hint));
    assert_eq!(offered.len(), names(base).len() + 1);
}

/// A student checkout with one graded line added over upstream.
#[cfg(unix)]
fn defense_checkout() -> crate::tasks::test_support::Repo {
    let repo = crate::tasks::test_support::Repo::new("room-panel");
    let cpu = "4-pipeline/src/main/scala/mycpu/pipeline/CPU.scala";
    repo.write(
        cpu,
        "class CPU {\n  // [CA26: Exercise 4.4] flush\n  ???\n}\n",
    );
    let upstream = repo.commit("upstream");
    repo.git(&["update-ref", "refs/remotes/upstream/main", &upstream]);
    repo.write(
        cpu,
        "class CPU {\n  // [CA26: Exercise 4.4] flush\n  io.flush := taken && valid\n}\n",
    );
    repo.write("STUDENT_ID", "F74121234\n");
    repo.commit("cpu");
    repo
}

/// A defense room that allows hints: its connection is set up with the hint
/// tool, and the panel opens with the work, takes new items only while the work
/// is under way, and closes once the room is lost.
#[cfg(unix)]
#[tokio::test]
async fn a_defense_room_offers_its_hint_tool_and_drives_the_panel() {
    use crate::tasks::access::{Admission, Preparation, TaskService};
    use crate::tasks::test_support::{SITE, assignment, preparation};

    let config = task_config();
    let tools = |task: &PinnedTask| {
        let live = TaskLive::new(&config, task);
        crate::gemini::LiveSession::live_settings(&live).tools
    };
    assert_eq!(
        tools(&admitted().await),
        crate::gemini::task_tool_declarations(),
        "a task room's connection is given the task tools"
    );

    let checkout = defense_checkout();
    let plaintext = json!({"packageVersion": 1, "setId": "mycpu", "setVersion": 1,
        "rules": {"durationMin": 60, "maxHintRungs": 0, "closesAt": null,
            "lookAwaySeconds": 8, "rulesNote": null},
        "defense": {"course": "ca2026-mycpu", "salt": "MDEyMzQ1Njc4OWFiY2RlZg==",
            "lines": 1, "hints": 1,
            "tasks": [{"dir": "4-pipeline", "project": "pipeline", "arch": "rv32im_zicsr"}],
            "bugs": [{"task": "4-pipeline", "variant": null, "mutant": "no-flush",
                "rule": "a taken branch flushes", "exercise": "4.4"}],
            "specSeconds": 900, "modelSeconds": 1200, "simSeconds": 120}});
    let set = crate::tasks::package::decode("mycpu", 1, &serde_json::to_vec(&plaintext).unwrap())
        .unwrap();
    let service = TaskService::new();
    service.insert_unlocked(1, SITE, std::sync::Arc::new(set));
    let assignment = assignment("mycpu", 1);
    let defense = service.defense_config(1, &assignment).unwrap();
    let slot = crate::tasks::defense::prepare((*defense).clone(), checkout.path()).unwrap();
    let Admission::New(task) = service
        .begin_admission(
            1,
            ("learner", 42),
            &assignment,
            crate::tasks::defense::TASK_ID,
            "room-key",
            Preparation {
                defense: Some(slot.clone()),
                ..preparation()
            },
            100,
        )
        .unwrap()
    else {
        panic!("a first admission is new")
    };
    let offered = tools(&task);
    assert!(
        offered
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == crate::tasks::defense::HINT_TOOL_NAME),
        "a defense that allows hints offers the hint tool: {offered}"
    );

    let mut session = TaskSession::new(task, 100);
    sync_defense_panel(&session);
    assert!(
        !slot.is_open() && !slot.items_open(),
        "nothing before Start"
    );
    session.start(100);
    sync_defense_panel(&session);
    assert!(slot.is_open(), "the panel opens with the work");
    assert!(slot.items_open(), "items open while the work is under way");
    session.phase = Phase::WrapUp;
    sync_defense_panel(&session);
    assert!(slot.is_open(), "wrap-up still examines the work");
    assert!(!slot.items_open(), "no new item in wrap-up");
    session.phase = Phase::Work;
    sync_defense_panel(&session);
    assert!(lost_room_review(&mut session, "lost-room").is_some());
    assert!(!slot.is_open(), "a lost room closes the panel");
}

/// A replacement socket is told the hints delivered, and a count past the
/// task's own list is held to it rather than panicking the room.
#[tokio::test]
async fn the_hints_a_replacement_is_told_never_run_past_the_task_list() {
    let mut session = TaskSession::new(admitted().await, 100);
    let all = session.task.exercise.hints().len();
    session.hint_rungs_used = 1;
    assert_eq!(delivered_hints(&session).len(), 1.min(all));
    session.hint_rungs_used = all + 5;
    assert_eq!(delivered_hints(&session).len(), all);
}

/// A line of the transcript is what the wire fixture says it is, and one very
/// long turn is cut where it stops being a line.
#[test]
fn a_transcript_line_has_the_fixtures_shape_and_is_bounded() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/task-transcript.json")).unwrap();
    assert_eq!(fixture["topic"], crate::runtime::TOPIC_TASK_TRANSCRIPT);
    for case in fixture["cases"].as_array().unwrap() {
        let payload = &case["payload"];
        let built = transcript_line(
            payload["role"].as_str().unwrap(),
            payload["turnId"].as_str(),
            &format!("  {}  ", payload["text"].as_str().unwrap()),
            payload["at"].as_u64().unwrap(),
        );
        assert_eq!(&built, payload, "{}", case["name"]);
    }
    let long = transcript_line("jim", None, &"x".repeat(MAX_TRANSCRIPT_CHARS + 50), 1);
    assert_eq!(
        long["text"].as_str().unwrap().chars().count(),
        MAX_TRANSCRIPT_CHARS
    );
}

/// A task room names the models it speaks and reviews with, and a replacement
/// socket is opened on the instructions for where the task stands now.
#[tokio::test]
async fn a_task_room_names_its_models_and_refreshes_its_instructions() {
    let config = task_config();
    let task = admitted().await;
    let mut live = TaskLive::new(&config, &task);
    assert_eq!(live.report_model(), config.gemini_report_model);
    assert_eq!(live.live_model(), config.gemini_live_model);
    let mut session = TaskSession::new(task, 100);
    session.start(100);
    let opening = live.instructions.clone();
    live.refresh_instructions(&session);
    assert_eq!(live.instructions, session.recovery_instructions());
    assert_ne!(live.instructions, opening, "the prompt follows the phase");
}

/// A reconnecting connection holds a publish for up to a minute, and the task
/// loop awaits its publishes between draining audio and firing the deadline. A
/// state cut short that way is still owed: the page learns of the change from
/// nothing else.
#[tokio::test(start_paused = true)]
async fn a_stalled_publish_frees_the_task_loop_and_the_state_is_sent_again() {
    let (room, sent) = RoomLink::recording("task-room");
    let session = TaskSession::new(admitted().await, 100);
    let mut published = None;

    // A state that must go out, as on a rejoin, is owed the same when it is the
    // one already published.
    for force in [false, true] {
        let _held = sent.hold_data(TOPIC_TASK_STATE, None);
        let started = Instant::now();
        publish_session_state(&room, &session, &mut published, force).await;
        assert_eq!(started.elapsed(), super::super::RECONNECT_NOTICE_LIMIT);
        assert_eq!((published, sent.take()), (None, Vec::new()));

        for _ in 0..2 {
            publish_session_state(&room, &session, &mut published, false).await;
        }
        assert_eq!(published, Some(session.seq()));
        assert_eq!(
            sent.take().len(),
            1,
            "a state that went out is not repeated"
        );
    }
}

/// The log line is all an operator has to tell a page that was never told from
/// one that ignored what it was told, so it names each packet that was lost and
/// none that arrived.
#[test]
fn only_a_lost_publish_is_logged() {
    let logged = |output: &std::process::Output| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(
            stderr
                .lines()
                .filter(|line| line.contains("task_publish_degraded"))
                .collect::<Vec<_>>(),
            [format!(
                "codetrial task_publish_degraded topic={TOPIC_TASK_REVIEW}"
            )]
        );
    };
    if crate::test_isolation::isolated_checked(
        "livekit::tasks::tests::only_a_lost_publish_is_logged",
        "CODETRIAL_TASK_PUBLISH_LOG_CHILD",
        false,
        logged,
    ) {
        return;
    }
    assert!(sent(TOPIC_TASK_STATE, Ok(())));
    assert!(!sent(TOPIC_TASK_REVIEW, Err("timed out".into())));
}

/// A key Gemini turned down after setup is told only to the socket it closed.
/// The replacement has to open on the backup, or every attempt goes to the key
/// that was just refused.
#[tokio::test]
async fn a_replacement_opens_on_the_backup_of_the_key_that_closed_the_socket() {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, frame::coding::CloseCode};

    let config = crate::livekit::tests::live_config(
        "GOOGLE_API_KEYS",
        "task-replacement-first,task-replacement-second",
    );
    let keys = GeminiKeys::from_config(&config);
    let boot = TaskLive::new(&config, &admitted().await);
    let (listener, url) = crate::livekit::tests::live_listener().await;
    let server = tokio::spawn(async move {
        let mut socket = crate::livekit::tests::accept_live(&listener).await;
        let refusal = CloseFrame {
            code: CloseCode::Policy,
            reason: "RESOURCE_EXHAUSTED".into(),
        };
        socket.send(Message::Close(Some(refusal))).await.unwrap();
    });
    let mut gemini = crate::livekit::tests::fixture_session_at(&url, &keys, &boot, None)
        .await
        .unwrap();
    assert_eq!(keys.select().unwrap(), "task-replacement-first");
    assert_eq!(gemini.next_event().await, None);
    server.await.unwrap();

    let mut opened_on = None;
    let replacement = open_replacement(&gemini, &keys, async || {
        opened_on = keys.select().ok();
        Err("no replacement is needed here".into())
    })
    .await;
    assert!(replacement.is_none());
    assert_eq!(opened_on.as_deref(), Some("task-replacement-second"));
}

/// A task room at work over `gemini`, with a recorded room.
fn task_room<'a>(
    config: &'a crate::config::AgentConfig,
    task: PinnedTask,
    gemini: GeminiLiveSession,
) -> TaskRoom<'a> {
    let boot = TaskLive::new(config, &task);
    let now = crate::current_epoch_seconds();
    let mut session = TaskSession::new(task, now);
    session.start(now);
    TaskRoom {
        room: RoomLink::recording("task-room").0,
        room_name: "task-room",
        candidate: "learner",
        keys: GeminiKeys::from_config(config),
        boot,
        gemini,
        output: crate::livekit::tests::test_output_audio().0,
        media: CandidateMedia::new(),
        streams: CandidateStreams::default(),
        board: Board::example(),
        board_strokes: 0,
        session,
        setup_deadline: Instant::now(),
        last_speech: 0,
        last_completed_turn: 0,
        turn: 0,
        transcript: String::new(),
        transcript_since: 0,
        reply: String::new(),
        last_reply: String::new(),
        ending: Ending::default(),
        suppress_output: false,
        words: Words::Next,
        owed: Owed::default(),
        disconnected_at: None,
        wrap_up_asked_at: None,
        wrap_up_recording_since: None,
        alive: true,
        recovery: RecoveryBudget::new(Instant::now()),
        usage: LiveUsage::new(),
        published_seq: None,
    }
}

const HINT_REQUEST: &str = "The learner requested hint rung 1.";
const DISCUSS_REQUEST: &str = "Discuss this acknowledged revision.";

/// The audio of a reply being spoken.
fn spoken() -> GeminiEvent {
    GeminiEvent::Audio {
        bytes: vec![0; 480],
        mime_type: "audio/pcm;rate=24000".into(),
    }
}

/// The requests `room` still owes a reply, as sent.
fn owed(room: &TaskRoom<'_>) -> Vec<String> {
    let note = unanswered_request("");
    room.owed
        .turns()
        .map(|turn| turn.trim_start_matches(&note).to_owned())
        .collect()
}

/// Every socket that drops before answering leaves the same requests owed, so
/// the third is asked for what the first and the second never answered, once
/// each and under one note, however many sockets it took.
#[tokio::test]
async fn requests_stay_owed_across_every_socket_that_never_answers() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _first) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    room.owed.asked(HINT_REQUEST.to_owned());
    room.owed.queue(DISCUSS_REQUEST.to_owned());

    for _ in 0..3 {
        let (replacement, mut frames) = live_fixture(&task).await;
        room.gemini = replacement;
        room.resume_conversation().await;
        assert!(room.alive);
        assert!(room.owed.waiting_since().is_some());
        room.gemini.shutdown().await.unwrap();
        let mut asked = String::new();
        while let Some(frame) = next_frame(&mut frames).await {
            asked.push_str(&frame);
        }
        for once in [HINT_REQUEST, DISCUSS_REQUEST, "never answered"] {
            assert_eq!(asked.matches(once).count(), 1, "{once}: {asked}");
        }
    }

    // Once the learner hears each answer begin, nothing is asked again.
    let (replacement, mut frames) = live_fixture(&task).await;
    room.gemini = replacement;
    for said in ["Which line?", "Think about what the stack"] {
        room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
        room.on_gemini_event(Some(spoken())).await;
        room.on_gemini_event(Some(GeminiEvent::OutputTranscript(said.to_owned())))
            .await;
    }
    room.resume_conversation().await;
    room.gemini.shutdown().await.unwrap();
    let briefing = next_frame(&mut frames).await.unwrap();
    assert!(briefing.contains("Think about what the stack"));
    assert_eq!(next_frame(&mut frames).await, None);
}

/// A replacement that dies while it is being briefed has answered nothing, and
/// what the learner heard last is still what they heard last.
#[tokio::test]
async fn a_failed_briefing_keeps_what_is_owed_and_what_was_heard() {
    let config = task_config();
    let task = admitted().await;
    let (mut closed, _frames) = live_fixture(&task).await;
    closed.shutdown().await.unwrap();
    let mut room = task_room(&config, task, closed);
    room.alive = false;
    room.owed.asked(HINT_REQUEST.to_owned());
    room.resume_conversation().await;
    assert!(!room.alive);
    assert_eq!(owed(&room), [HINT_REQUEST]);

    let said = GeminiEvent::OutputTranscript("Think about what the stack".to_owned());
    room.on_gemini_event(Some(said)).await;
    room.resume_conversation().await;
    assert_eq!(room.last_reply, "Think about what the stack");
    assert!(owed(&room).is_empty());
}

/// Words Gemini transcribes while the learner cannot hear them, muted or with
/// the page gone, are not in the record of what Jim said.
#[tokio::test]
async fn output_the_learner_could_not_hear_is_not_recorded_as_said() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
    room.on_gemini_event(says("What must stay true")).await;
    room.suppress_output = true;
    room.on_gemini_event(says(" as the loop advances?")).await;
    room.suppress_output = false;
    room.session.page_left();
    room.on_gemini_event(says(" And why?")).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert_eq!(room.last_reply, "What must stay true");
}

/// Gemini can end a turn having said nothing. The learner heard no answer, so a
/// replacement socket still asks for one.
#[tokio::test]
async fn a_silent_completion_answers_no_request() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.owed.asked(HINT_REQUEST.to_owned());
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert_eq!(owed(&room), [HINT_REQUEST]);
    let said = GeminiEvent::OutputTranscript("Look at the stack.".to_owned());
    room.on_gemini_event(Some(said)).await;
    assert!(owed(&room).is_empty());
}

/// Gemini can send the last words of a reply after its completion. Those of a
/// muted reply were not heard, and are no part of the reply after it.
#[tokio::test]
async fn words_trailing_a_muted_reply_stay_out_of_the_next_one() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
    room.suppress_output = true;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert!(!room.suppress_output);
    room.owed.asked(HINT_REQUEST.to_owned());
    room.on_gemini_event(says("Recorded.")).await;
    assert_eq!(owed(&room), [HINT_REQUEST]);
    room.on_gemini_event(Some(spoken())).await;
    room.on_gemini_event(says("What must stay true?")).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert_eq!(room.last_reply, "What must stay true?");
}

/// The last words of a reply the learner heard can come after its completion
/// too, and after the learner asked for a hint. They answer nothing: the hint
/// is still owed and its stall still timed, and they end the reply they belong
/// to, not the next one.
#[tokio::test]
async fn words_trailing_a_heard_reply_answer_no_later_request() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task.clone(), gemini);
    let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
    room.on_gemini_event(Some(spoken())).await;
    room.on_gemini_event(says("What must")).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    room.owed.asked(HINT_REQUEST.to_owned());
    room.on_gemini_event(says(" stay true?")).await;
    assert_eq!(owed(&room), [HINT_REQUEST]);
    assert!(room.owed.waiting_since().is_some());

    let (replacement, mut frames) = live_fixture(&task).await;
    room.gemini = replacement;
    room.resume_conversation().await;
    assert_eq!(room.last_reply, "What must stay true?");
    room.on_gemini_event(Some(spoken())).await;
    assert!(owed(&room).is_empty(), "a new reply answers it");
    room.on_gemini_event(says("Look at the stack.")).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    assert_eq!(room.last_reply, "Look at the stack.");
    room.gemini.shutdown().await.unwrap();
    let mut asked = String::new();
    while let Some(frame) = next_frame(&mut frames).await {
        asked.push_str(&frame);
    }
    assert!(asked.contains(HINT_REQUEST), "{asked}");
}

/// A reply asked to be silent can be transcribed before any audio of it. Its
/// words are not the end of the reply the learner heard before it.
#[tokio::test]
async fn words_of_a_muted_reply_do_not_end_the_one_before_it() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let (link, published) = RoomLink::recording("task-room");
    room.room = link;
    let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
    room.on_gemini_event(says("What must stay true?")).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    room.suppress_output = true;
    published.take();
    room.on_gemini_event(says("Recorded.")).await;
    assert_eq!(room.last_reply, "What must stay true?");
    assert!(published.take().is_empty());
}

/// The last reply is kept up to its bound, and takes nothing the learner was
/// not there to hear.
#[tokio::test]
async fn trailing_words_past_the_bound_or_an_absent_page_are_dropped() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    room.last_reply = "x".repeat(LAST_REPLY_BYTES - 4);
    room.end_last_reply("12345");
    assert_eq!(room.last_reply.len(), LAST_REPLY_BYTES - 4);
    room.end_last_reply("1234");
    assert_eq!(room.last_reply.len(), LAST_REPLY_BYTES);

    room.last_reply.clear();
    room.session.page_left();
    room.end_last_reply("Gone.");
    assert!(room.last_reply.is_empty());
}

/// Only what moves the task into wrap-up is a notice. Anything said before
/// wrap-up or once in it is owed a reply.
#[tokio::test]
async fn only_the_move_into_wrap_up_owes_no_reply() {
    let config = task_config();
    let task = admitted().await;
    let (gemini, _frames) = live_fixture(&task).await;
    let mut room = task_room(&config, task, gemini);
    let before = room.session.phase;
    assert_ne!(before, Phase::WrapUp);
    room.relay(Phase::WrapUp, "first".to_owned()).await;
    assert_eq!(owed(&room), ["first"]);
    room.session.phase = Phase::WrapUp;
    room.relay(before, "wait".to_owned()).await;
    assert_eq!(owed(&room), ["first"]);
    room.relay(Phase::WrapUp, "second".to_owned()).await;
    assert_eq!(owed(&room), ["first", "second"]);
}

/// Jim's lines among what the page was sent.
fn jim_lines(published: &crate::livekit::room_link::Recorder) -> Vec<String> {
    let sent = published.take();
    sent.iter()
        .filter_map(|packet| match packet {
            crate::livekit::room_link::Sent::Data { topic, message }
                if topic.as_deref() == Some(TOPIC_TASK_TRANSCRIPT) =>
            {
                assert_eq!(message["role"], "jim");
                message["text"].as_str().map(str::to_owned)
            }
            _ => None,
        })
        .collect()
}

/// Every word of a short reply can trail its completion, in several pieces.
/// They are that reply, not more of the one before it, and the page is sent
/// them as one line with the spaces between them.
#[tokio::test]
async fn a_reply_transcribed_after_its_completion_is_one_line() {
    let config = task_config();
    let task = admitted().await;

    // Paused only once the real socket is open: a clock paused earlier skips
    // ahead while the loopback peer answers and expires the setup deadline.
    let (gemini, _frames) = live_fixture(&task).await;
    tokio::time::pause();
    let mut room = task_room(&config, task, gemini);
    let (link, published) = RoomLink::recording("task-room");
    room.room = link;
    let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
    let grace = crate::livekit::turn::LATE_TRANSCRIPT_GRACE;
    room.last_reply = "An older reply.".to_owned();
    room.on_gemini_event(Some(spoken())).await;
    room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
    for piece in ["What must", " ", "stay true?"] {
        tokio::time::advance(grace / 2).await;
        room.on_gemini_event(says(piece)).await;
        room.publish_finished_reply().await;
    }
    assert_eq!(room.last_reply, "What must stay true?");
    assert!(room.reply.is_empty());
    assert!(jim_lines(&published).is_empty(), "more may follow");

    // Kept while the page is away.
    tokio::time::advance(grace).await;
    room.session.page_left();
    room.publish_finished_reply().await;
    assert!(jim_lines(&published).is_empty());
    room.session.page_returned();
    room.on_tick().await;
    assert_eq!(jim_lines(&published), ["What must stay true?"]);

    // Nothing is left to send, and a space alone is no line.
    room.on_gemini_event(says(" ")).await;
    tokio::time::advance(grace).await;
    room.publish_finished_reply().await;
    assert!(jim_lines(&published).is_empty());
}

/// Whatever follows a reply shows its words are over, so its line is sent
/// before that, with the words transcribed in time and the ones that trailed.
#[tokio::test]
async fn what_follows_a_reply_sends_its_line() {
    let config = task_config();
    let task = admitted().await;
    for next in ["audio", "completion", "replacement"] {
        let (gemini, _frames) = live_fixture(&task).await;
        let mut room = task_room(&config, task.clone(), gemini);
        let (link, published) = RoomLink::recording("task-room");
        room.room = link;
        let says = |text: &str| Some(GeminiEvent::OutputTranscript(text.to_owned()));
        room.on_gemini_event(says("What must")).await;
        room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await;
        room.on_gemini_event(says(" stay true?")).await;
        assert!(jim_lines(&published).is_empty(), "{next}");
        match next {
            "audio" => room.on_gemini_event(Some(spoken())).await,
            "completion" => room.on_gemini_event(Some(GeminiEvent::TurnComplete)).await,
            _ => room.resume_conversation().await,
        }
        assert_eq!(jim_lines(&published), ["What must stay true?"], "{next}");
    }
}

#[path = "owed.rs"]
mod owed_requests;
