//! Which support a check's evidence follows: a hint or a targeted
//! follow-up counts only for learner answers given after it.

use super::{Support, TaskSession, action, admitted, working};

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
    session.reply_completed();
    session
        .record_check("trace", "unresolved", "initial", "turn-2")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::None);
    session.observe_turn("turn-3", "The stack holds what is still open.", 103);
    session.reply_completed();
    session
        .record_check("trace", "covered", "initial", "turn-3")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
}

#[tokio::test]
async fn a_followup_asked_into_silence_is_answered_by_the_next_turn() {
    let mut session = working().await;
    session.observe_turn("turn-1", "I traced the input.", 101);
    session.reply_completed();
    session.targeted_followup("trace").unwrap();
    // The reply asking it completes with no learner speech to capture.
    session.reply_completed();
    session.observe_turn("turn-2", "The stack holds what is still open.", 102);
    session.reply_completed();
    session
        .record_check("trace", "covered", "initial", "turn-2")
        .unwrap();
    assert_eq!(session.checks["trace"].support, Support::TargetedFollowup);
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
