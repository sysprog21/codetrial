use super::*;
use crate::accounts::fixture::{easy_settings, memory_accounts, pending_session};
use crate::accounts::peer::Settings;

fn fixture() -> (Accounts, String) {
    let accounts = memory_accounts();
    let settings = Settings {
        save_transcript: true,
        ..easy_settings()
    };
    let id = pending_session(&accounts, settings);
    (accounts, id)
}

fn segment(text: String) -> Segment {
    Segment {
        slot: 0,
        round_index: Some(0),
        started_at: 1,
        ended_at: 2,
        text,
    }
}

#[test]
fn an_observation_is_kept_for_the_capture_window_plus_a_day() {
    let (a, id) = fixture();
    begin(&a, &id, 1_000).unwrap();
    let expires: i64 = a
        .with(|c| {
            c.query_row(
                "SELECT expires_at FROM peer_observations WHERE session_id=?1",
                [&id],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(expires, 1_000 + 2 * 3_600 + 86_400);
}

#[test]
fn the_transcript_is_capped_at_half_a_mebibyte_in_total() {
    let (a, id) = fixture();
    begin(&a, &id, 1_000).unwrap();
    append(&a, &id, 0, &segment("a".repeat(MAX_TRANSCRIPT_BYTES - 1))).unwrap();
    append(&a, &id, 1, &segment("b".into())).unwrap();
    assert!(
        append(&a, &id, 2, &segment("c".into())).is_err(),
        "one byte past the cap is refused"
    );
    let stored: i64 = a
        .with(|c| {
            c.query_row(
                "SELECT sum(length(text)) FROM peer_transcripts WHERE session_id=?1",
                [&id],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(stored, 512 * 1024);
}

#[test]
fn a_status_change_is_recorded_with_its_error() {
    let (a, id) = fixture();
    begin(&a, &id, 1_000).unwrap();
    status(&a, &id, "processing", Some("slow")).unwrap();
    let viewed = view_at(&a, &id, 1, false, 1_001).unwrap().unwrap();
    assert_eq!(viewed["status"], "processing");
    assert_eq!(viewed["error"], "slow");
}

/// Nobody observes between a withdrawal made in the lobby and the start, so the
/// recovery pass marks the row interrupted. The observer that then begins is
/// live, and the page stops asking once it reads `unavailable`.
#[test]
fn an_observer_that_begins_after_an_early_withdrawal_is_observing() {
    let (a, id) = fixture();
    withdraw(&a, &id, 1, 1_000).unwrap().unwrap();
    recover(&a, 1_200).unwrap();
    begin(&a, &id, 1_300).unwrap();
    let viewed = view_at(&a, &id, 1, false, 1_301).unwrap().unwrap();
    assert_eq!(viewed["status"], "observing");
    assert_eq!(viewed["error"], serde_json::Value::Null);

    // It heartbeats like any other, and the refusal still holds.
    heartbeat(&a, &id, 1_400).unwrap();
    recover(&a, 1_450).unwrap();
    let viewed = view_at(&a, &id, 1, false, 1_451).unwrap().unwrap();
    assert_eq!(viewed["status"], "observing");
    append(&a, &id, 0, &segment("refused".into())).unwrap();
    assert_eq!(
        view_at(&a, &id, 1, true, 1_452).unwrap(),
        Err("not_found"),
        "the transcript stays withdrawn"
    );
}

/// Segments are appended as their transcriptions finish, so the row order says
/// which request was faster, not who spoke first.
#[test]
fn words_begun_in_the_same_second_read_in_slot_order() {
    let (a, id) = fixture();
    begin(&a, &id, 1_000).unwrap();
    for (seq, slot) in [(0, 1), (1, 0)] {
        let spoken = Segment {
            slot,
            ..segment(format!("member {slot}"))
        };
        append(&a, &id, seq, &spoken).unwrap();
    }
    let viewed = view_at(&a, &id, 1, true, 1_001).unwrap().unwrap();
    let slots = viewed["segments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|segment| segment["slot"].as_u64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(slots, [0, 1]);
}
