//! The `tests` module of `src/livekit/turn/agent_state.rs`, which declares this
//! file
//! by path.

use super::*;
use crate::gemini::rest_base::LOCAL_REPORT_DEADLINES;

#[test]
fn agent_state_attributes_preserve_existing_values() {
    let attributes = agent_state_attributes(
        HashMap::from([("role".to_string(), "interviewer".to_string())]),
        AGENT_STATE_SPEAKING,
    );

    assert_eq!(attributes.get("role"), Some(&"interviewer".to_string()));
    assert_eq!(
        attributes.get(LIVEKIT_AGENT_STATE),
        Some(&AGENT_STATE_SPEAKING.to_string())
    );
}

#[test]
fn the_turn_window_rides_beside_the_agent_state() {
    let attributes = turn_window_attributes(
        agent_state_attributes(HashMap::new(), AGENT_STATE_LISTENING),
        3_000,
    );
    assert_eq!(attributes[TURN_WINDOW_ATTRIBUTE], "3000");
    assert_eq!(attributes[LIVEKIT_AGENT_STATE], AGENT_STATE_LISTENING);
    let attributes = agent_state_attributes(attributes, AGENT_STATE_SPEAKING);
    assert_eq!(attributes[TURN_WINDOW_ATTRIBUTE], "3000");
}

#[test]
fn the_page_reads_the_turn_window_under_the_same_key() {
    let page = std::fs::read_to_string("web/lib.js").expect("the page is readable");
    assert!(
        page.contains(&format!(
            "export const TURN_WINDOW_ATTRIBUTE = \"{TURN_WINDOW_ATTRIBUTE}\";"
        )),
        "web/lib.js must name {TURN_WINDOW_ATTRIBUTE}"
    );
}

#[test]
fn the_agent_tells_the_page_the_report_waits_of_its_own_deadline() {
    for deadline in [REPORT_TIMEOUT, LOCAL_REPORT_DEADLINES.total] {
        let attributes = report_wait_attributes(HashMap::new(), deadline);
        assert_eq!(
            attributes[REPORT_ESCAPE_ATTRIBUTE],
            report_escape_wait(deadline).as_millis().to_string()
        );
        assert_eq!(
            attributes[REPORT_RETRY_ATTRIBUTE],
            report_retry_wait(deadline).as_secs().to_string()
        );
    }
    let hosted = report_wait_attributes(HashMap::new(), REPORT_TIMEOUT);
    assert_eq!(hosted[REPORT_ESCAPE_ATTRIBUTE], "155000");
    assert_eq!(hosted[REPORT_RETRY_ATTRIBUTE], "175");
    let local = report_wait_attributes(HashMap::new(), LOCAL_REPORT_DEADLINES.total);
    assert_eq!(local[REPORT_ESCAPE_ATTRIBUTE], "280000");
    assert_eq!(local[REPORT_RETRY_ATTRIBUTE], "300");
}

#[test]
fn the_page_reads_the_report_waits_under_the_same_keys() {
    let page = std::fs::read_to_string("web/lib.js").expect("the page is readable");
    for (name, key) in [
        ("REPORT_ESCAPE_ATTRIBUTE", REPORT_ESCAPE_ATTRIBUTE),
        ("REPORT_RETRY_ATTRIBUTE", REPORT_RETRY_ATTRIBUTE),
    ] {
        assert!(
            page.contains(&format!("export const {name} = \"{key}\";")),
            "web/lib.js must name {key}"
        );
    }
}
