//! Which support a check's evidence follows: a hint or a targeted
//! follow-up counts only for learner answers given after it.

use std::time::Duration;

use super::{Support, TaskSession, action, admitted, working};

/// How long the room waits after a reply for the answer it replied to.
const GRACE: Duration = Duration::from_secs(2);

#[tokio::test]
async fn support_is_linked_to_subsequent_evidence_and_followups_are_bounded() {
    let mut session = TaskSession::new(admitted().await, 100);
    session.start(100);
    session.observe_turn("before", "Independent reasoning before support.", 101);
    session.action(action("clue", "hint", None), 102).unwrap();
    assert!(
        session
            .record_check_with_support("trace", "covered", "initial", "before", Some("hint-1"))
            .is_err()
    );
    session.observe_turn("after", "Reasoning after the conceptual clue.", 103);
    session
        .record_check_with_support("trace", "covered", "initial", "after", Some("hint-1"))
        .unwrap();
    session
        .record_check("contract", "covered", "initial", "after")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::ConceptualHint);
    session.observe_turn("later", "I revised the explanation.", 104);
    session
        .record_check("trace", "covered", "initial", "later")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::ConceptualHint);
    assert_eq!(session.checks["contract"].support, Support::None);
    let followup = session.targeted_followup("revision").unwrap();
    session.observe_turn("repair", "I checked a changed assumption.", 104);
    let request = followup["supportRequestId"].as_str().unwrap();
    assert!(
        session
            .record_check_with_support("trace", "covered", "initial", "repair", Some(request))
            .is_err()
    );
    session
        .record_check_with_support("revision", "covered", "initial", "repair", None)
        .unwrap();
    assert_eq!(
        session.checks["revision"].support,
        Support::TargetedFollowup
    );
    session.targeted_followup("trace").unwrap();
    assert!(session.targeted_followup("contract").is_err());
}

#[tokio::test]
async fn a_followup_counts_only_for_a_turn_after_it_was_asked() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);
    let followup = session.targeted_followup("trace").unwrap();
    assert_eq!(followup["supportRequestId"], "followup-1");
    // The turn it was asked after is not an answer to it.
    session
        .record_check("trace", "unresolved", "initial", "turn-1")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::None);
    session.observe_turn("turn-2", "The stack holds what is still open.", 102);
    session
        .record_check("trace", "covered", "initial", "turn-2")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
    assert_eq!(
        session.checks["trace"].support_request_id.as_deref(),
        Some("followup-1")
    );
}

#[tokio::test]
async fn a_followup_follows_the_answer_its_reply_completes() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);

    // Jim asks while replying to an answer whose transcription has not yet
    // reached the room; it is captured when his reply completes.
    let followup = session.targeted_followup("trace").unwrap();
    assert_eq!(followup["supportRequestId"], "followup-1");
    session.observe_turn("turn-2", "The loop keeps the open brackets.", 102);
    session.reply_completed(102, GRACE);
    session
        .record_check("trace", "unresolved", "initial", "turn-2")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::None);
    session.observe_turn("turn-3", "The stack holds what is still open.", 103);
    session.reply_completed(103, GRACE);
    session
        .record_check("trace", "covered", "initial", "turn-3")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
}

#[tokio::test]
async fn a_followup_asked_into_silence_is_answered_by_the_next_turn() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);
    session.reply_completed(101, GRACE);
    session.targeted_followup("trace").unwrap();

    // The reply asking it completes with no learner speech to capture, and none
    // is transcribed within the grace.
    session.reply_completed(110, GRACE);
    session.observe_turn_begun("turn-2", "The stack holds what is still open.", 120, 125);
    session.reply_completed(125, GRACE);
    session
        .record_check("trace", "covered", "initial", "turn-2")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
}

/// The Live API does not order input transcription against the model's
/// output: the answer a reply asked its follow-up after can be transcribed
/// only once that reply completed. Transcribed within the grace, it is
/// captured on its own and the follow-up follows it.
#[tokio::test]
async fn a_followup_follows_an_answer_transcribed_after_its_reply() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);
    session.reply_completed(101, GRACE);
    session.targeted_followup("trace").unwrap();
    session.reply_completed(110, GRACE);
    assert!(
        !session.late_answer_due(Some(112), 112),
        "the grace is not over"
    );
    assert!(
        session.late_answer_due(Some(112), 113),
        "speech begun in the grace's last second is the late answer, captured once it is over"
    );
    session.observe_turn_begun("turn-2", "The loop keeps the open brackets.", 112, 113);
    assert_eq!(session.support_context()[0]["afterTurnOrdinal"], 2);
    session
        .record_check("trace", "unresolved", "initial", "turn-2")
        .unwrap();
    assert_eq!(
        session.checks["trace"].support,
        Support::None,
        "the answer the follow-up was asked after does not bind to it"
    );
    session.observe_turn_begun("turn-3", "The stack holds what is still open.", 120, 125);
    session.reply_completed(125, GRACE);
    session
        .record_check("trace", "covered", "initial", "turn-3")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
}

/// A follow-up asked into silence holds no turn: past the grace it follows
/// the turns captured so far, and speech begun after the grace is not split
/// off as the late answer, with or without a tick in between.
#[tokio::test]
async fn a_followup_asked_into_silence_reserves_no_turn() {
    for ticked in [false, true] {
        let mut session = working().await;
        session.observe_turn("turn-1", "I traced the input.", 101);
        session.reply_completed(101, GRACE);
        session.targeted_followup("trace").unwrap();
        session.reply_completed(110, GRACE);
        if ticked {
            assert!(!session.late_answer_due(None, 113));
            assert!(!session.late_answer_due(Some(113), 113));
            assert_eq!(session.support_context()[0]["afterTurnOrdinal"], 1);
        }
        session.observe_turn_begun("turn-2", "The stack holds what is still open.", 113, 120);
        session.reply_completed(120, GRACE);
        assert_eq!(session.support_context()[0]["afterTurnOrdinal"], 1);
        session
            .record_check("trace", "covered", "initial", "turn-2")
            .unwrap();
        assert_eq!(
            session.checks["trace"].support,
            Support::TargetedFollowup,
            "the next answer follows the follow-up (ticked: {ticked})"
        );
    }
}

/// A follow-up still waiting for its late answer when Jim's next reply asks
/// another: each follows the answer its own reply addressed, so the turn the
/// second was asked after does not bind to it.
#[tokio::test]
async fn a_followup_asked_while_another_waits_follows_its_own_answer() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);
    session.reply_completed(101, GRACE);
    session.targeted_followup("trace").unwrap();
    session.reply_completed(110, GRACE);

    // No answer is transcribed within the grace. The learner then speaks, and
    // Jim asks again while replying, before that speech is captured.
    assert!(!session.late_answer_due(None, 115));
    session.targeted_followup("contract").unwrap();
    session.observe_turn_begun("turn-2", "The stack holds what is still open.", 120, 125);
    session.reply_completed(125, GRACE);
    let context = session.support_context();
    assert_eq!(context[0]["afterTurnOrdinal"], 1);
    assert_eq!(context[1]["afterTurnOrdinal"], 2);
    session
        .record_check("contract", "unresolved", "initial", "turn-2")
        .unwrap();
    assert_eq!(
        session.checks["contract"].support,
        Support::None,
        "the answer the second follow-up was asked after does not bind to it"
    );
    session.observe_turn_begun("turn-3", "Every opener has its closer.", 130, 135);
    session.reply_completed(135, GRACE);
    session
        .record_check("contract", "covered", "initial", "turn-3")
        .unwrap();
    assert_eq!(
        session.checks["contract"].support,
        Support::TargetedFollowup
    );
}

/// A socket retired while its follow-up waits for a late answer: an answer
/// it buffered is the one the follow-up was asked after, and without one the
/// follow-up reserves no turn.
#[tokio::test]
async fn a_followup_waiting_for_a_late_answer_survives_a_retired_socket() {
    for buffered in ["", "The loop keeps the open brackets."] {
        let late = !buffered.is_empty();
        let mut session = working().await;
        session.observe_turn("turn-1", "I traced the input.", 101);
        session.reply_completed(101, GRACE);
        session.targeted_followup("trace").unwrap();
        session.reply_completed(110, GRACE);
        session.reply_retired(buffered);
        assert_eq!(
            session.support_context()[0]["afterTurnOrdinal"],
            1 + u64::from(late),
            "buffered: {buffered:?}"
        );
        assert!(!session.late_answer_due(Some(111), 120));
        if late {
            session.observe_turn_begun("turn-2", buffered, 111, 130);
            session.reply_completed(130, GRACE);
            session
                .record_check("trace", "unresolved", "initial", "turn-2")
                .unwrap();
            assert_eq!(session.checks["trace"].support, Support::None);
        }
        session.observe_turn_begun("turn-3", "The stack holds what is still open.", 140, 145);
        session.reply_completed(145, GRACE);
        session
            .record_check("trace", "covered", "initial", "turn-3")
            .unwrap();
        assert_eq!(
            session.checks["trace"].support,
            Support::TargetedFollowup,
            "buffered: {buffered:?}"
        );
    }
}

#[tokio::test]
async fn a_turn_keeps_the_support_it_was_last_linked_to() {
    let mut session = working().await;
    session.action(action("hint", "hint", None), 101).unwrap();
    session.observe_turn("turn-1", "I used the clue about the stack.", 102);
    let before = session.seq();
    session
        .record_check("trace", "unresolved", "initial", "turn-1")
        .unwrap();
    // One recorded check is one new snapshot.
    assert_eq!(session.seq(), before + 1);
    assert_eq!(
        session.checks["trace"].turn_support["turn-1"],
        Support::None
    );
    session
        .record_check_with_support("trace", "covered", "initial", "turn-1", Some("hint-1"))
        .unwrap();
    assert_eq!(
        session.checks["trace"].turn_support["turn-1"],
        Support::ConceptualHint
    );
    // Citing it again without the link does not launder the hint away.
    session
        .record_check("trace", "covered", "initial", "turn-1")
        .unwrap();
    assert_eq!(
        session.checks["trace"].turn_support["turn-1"],
        Support::ConceptualHint
    );
}
