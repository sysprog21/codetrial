//! What a task room counts of its Live usage.

use super::*;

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
    let summary = usage.summary("task-room", "live-model", crate::livekit::LiveOutcome::Ok);
    assert!(
        summary.starts_with("codetrial live_usage room=task-room "),
        "{summary}"
    );
    assert!(summary.contains(" model=live-model "), "{summary}");
    assert!(summary.contains(" sockets=1 "), "{summary}");
}
