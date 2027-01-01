//! The `tests` module of `src/livekit/turn/transcripts.rs`, which declares this
//! file
//! by path. The writer task needs a connected room; the queue it drains does
//! not, and the queue is what decides what the page is sent.

use super::*;

fn segment(id: &str, text: &str, final_segment: bool) -> Segment {
    Segment {
        id: id.into(),
        text: text.into(),
        final_segment,
        identity: None,
    }
}

fn drain(pending: &mut Pending) -> Vec<Segment> {
    std::iter::from_fn(|| pending.pop()).collect()
}

#[test]
fn a_newer_view_of_a_waiting_segment_replaces_it_where_it_stands() {
    let mut pending = Pending::default();
    pending.push(segment("candidate-1", "I will", false));
    pending.push(segment("interviewer-1", "Go", false));
    pending.push(segment("candidate-1", "I will use a map", false));
    pending.push(segment("interviewer-1", "Go ahead.", false));
    assert_eq!(
        drain(&mut pending),
        [
            segment("candidate-1", "I will use a map", false),
            segment("interviewer-1", "Go ahead.", false),
        ]
    );
    assert!(pending.is_empty());
}

#[test]
fn a_final_replaces_its_waiting_update_and_is_never_replaced_itself() {
    let mut pending = Pending::default();
    pending.push(segment("interviewer-1", "Could you", false));
    pending.push(segment("candidate-1", "Wait", false));
    pending.push(segment("interviewer-1", "Could you explain?", true));

    // A later view under a finished id is queued behind the final, not over it:
    // the final is the last word on the segment the page shows.
    pending.push(segment("interviewer-1", "Could you explain? Sure", false));
    pending.push(segment("candidate-1", "Wait, one thing.", true));
    assert_eq!(
        drain(&mut pending),
        [
            segment("interviewer-1", "Could you explain?", true),
            segment("candidate-1", "Wait, one thing.", true),
            segment("interviewer-1", "Could you explain? Sure", false),
        ]
    );
}

/// The artifact can arrive in halves, so a view showing the first half is
/// withdrawn by the wordless one that replaces it.
#[test]
fn a_view_with_no_words_is_not_sent_and_withdraws_the_one_waiting() {
    let mut pending = Pending::default();
    pending.push(segment("candidate-1", "#hash", false));
    pending.push(segment("interviewer-1", "Go ahead.", true));
    pending.push(segment("candidate-1", "", false));
    assert_eq!(
        drain(&mut pending),
        [segment("interviewer-1", "Go ahead.", true)]
    );
}

#[tokio::test]
async fn flushing_a_writer_that_never_sent_returns_at_once() {
    let writer = TranscriptWriter::default();
    tokio::time::timeout(
        Duration::from_millis(50),
        writer.flush(Duration::from_secs(5)),
    )
    .await
    .expect("nothing queued, nothing to wait for");
}

#[tokio::test]
async fn a_flush_behind_queued_segments_returns_once_they_are_sent() {
    let (room, recorder) = crate::livekit::room_link::RoomLink::recording("room");
    let mut writer = TranscriptWriter::default();
    writer.publish(&room, segment("candidate-1", "I will", false));
    writer.publish(&room, segment("candidate-1", "I will use a map", true));
    tokio::time::timeout(
        Duration::from_millis(500),
        writer.flush(Duration::from_secs(5)),
    )
    .await
    .expect("the flush is answered once the queue is out, not at its limit");
    let sent: Vec<_> = recorder
        .take()
        .into_iter()
        .filter_map(|sent| match sent {
            crate::livekit::room_link::Sent::Text { text, .. } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(sent.last().map(String::as_str), Some("I will use a map"));
}

/// A candidate's own speech is published under their identity, an interviewer
/// turn under the agent's own.
#[tokio::test]
async fn a_segment_is_sent_under_the_identity_it_carries() {
    let (room, recorder) = crate::livekit::room_link::RoomLink::recording("room");
    let mut writer = TranscriptWriter::default();
    let mut candidate = segment("candidate-1", "I will use a map", true);
    candidate.identity = Some("candidate-fixed".into());
    writer.publish(&room, candidate);
    writer.publish(&room, segment("interviewer-1", "Go ahead.", true));
    writer.flush(Duration::from_secs(5)).await;
    let identities: Vec<_> = recorder
        .take()
        .into_iter()
        .filter_map(|sent| match sent {
            crate::livekit::room_link::Sent::Text {
                sender_identity, ..
            } => Some(sender_identity),
            _ => None,
        })
        .collect();
    assert_eq!(identities, [Some("candidate-fixed".to_string()), None]);
}

/// The browser patches one row per segment id, so an in-progress turn has
/// to carry the same id it will carry when it closes.
#[test]
fn transcript_stream_options_carry_a_segment_id_and_final_flag() {
    let open = transcript_stream_options("interviewer-0".to_string(), false, None);

    assert_eq!(open.topic, TOPIC_TRANSCRIPTION);
    assert_eq!(
        open.attributes.get("lk.segment_id"),
        Some(&"interviewer-0".to_string())
    );
    assert_eq!(
        open.attributes.get("lk.transcription_final"),
        Some(&"false".to_string())
    );
    assert_eq!(open.sender_identity, None);

    let closed = transcript_stream_options("interviewer-0".to_string(), true, None);

    assert_eq!(
        closed.attributes.get("lk.segment_id"),
        Some(&"interviewer-0".to_string()),
        "closing a turn must not change the row it patches"
    );
    assert_eq!(
        closed.attributes.get("lk.transcription_final"),
        Some(&"true".to_string())
    );
}

#[test]
fn transcript_stream_options_can_preserve_candidate_identity() {
    let options =
        transcript_stream_options("candidate-0".to_string(), true, Some("candidate-fixed"));

    assert_eq!(
        options.sender_identity.as_ref().map(ToString::to_string),
        Some("candidate-fixed".to_string())
    );
}

#[tokio::test]
async fn a_control_notice_is_ordered_between_earlier_and_later_segments() {
    let (room, recorder) = crate::livekit::room_link::RoomLink::recording("room");
    let mut writer = TranscriptWriter::default();
    writer.publish(&room, segment("pre-1", "Before ending.", true));
    let packet = crate::livekit::browser_packet(
        crate::runtime::TOPIC_CONTROL,
        &serde_json::json!({
            "type": "interview_ending",
            "reason": "interview_complete",
        }),
    );
    writer
        .publish_control(&room, packet, "interview_ending")
        .await;
    writer.publish(
        &room,
        segment("leftover-1", "Still finishing old turn.", true),
    );
    writer.mark_closing(&room);
    writer.publish(
        &room,
        Segment {
            identity: Some("candidate-1".into()),
            ..segment("cand-late-1", "One last thought.", true)
        },
    );
    writer.publish(&room, segment("farewell-1", "Thanks for joining.", true));
    writer.flush(Duration::from_secs(5)).await;

    let mut events = Vec::new();
    for sent in recorder.take() {
        match sent {
            crate::livekit::room_link::Sent::Text {
                text, attributes, ..
            } if text == "Before ending." => {
                assert_eq!(attributes.get(CLOSING_CAPTION_ATTRIBUTE), None);
                events.push("pre");
            }
            crate::livekit::room_link::Sent::Data { message, .. }
                if message["type"] == "interview_ending" =>
            {
                events.push("control");
            }
            crate::livekit::room_link::Sent::Text {
                text, attributes, ..
            } if text == "Still finishing old turn." => {
                assert_eq!(attributes.get(CLOSING_CAPTION_ATTRIBUTE), None);
                events.push("leftover");
            }
            crate::livekit::room_link::Sent::Text {
                text, attributes, ..
            } if text == "One last thought." => {
                assert_eq!(attributes.get(CLOSING_CAPTION_ATTRIBUTE), None);
                events.push("candidate");
            }
            crate::livekit::room_link::Sent::Text {
                text, attributes, ..
            } if text == "Thanks for joining." => {
                assert_eq!(
                    attributes
                        .get(CLOSING_CAPTION_ATTRIBUTE)
                        .map(String::as_str),
                    Some("true")
                );
                events.push("farewell");
            }
            _ => {}
        }
    }
    assert_eq!(
        events,
        ["pre", "control", "leftover", "candidate", "farewell"]
    );
}

#[test]
fn pending_pop_skips_control_barriers_without_hiding_later_segments() {
    let mut pending = Pending::default();
    pending.push(segment("pre-1", "Before.", false));
    let (done, _rx) = oneshot::channel();
    let packet = crate::livekit::browser_packet(
        crate::runtime::TOPIC_CONTROL,
        &serde_json::json!({ "type": "interview_ending" }),
    );
    pending.push_item(Queued::Control(Control {
        packet,
        what: "interview_ending",
        done,
    }));
    pending.push(segment("pre-1", "After barrier.", true));

    let mut ids = Vec::new();
    while let Some(seg) = pending.pop() {
        ids.push((seg.id, seg.text));
    }
    assert!(pending.is_empty());
    assert_eq!(
        ids,
        [
            ("pre-1".to_string(), "Before.".to_string()),
            ("pre-1".to_string(), "After barrier.".to_string()),
        ]
    );
}

#[test]
fn browser_lib_matches_closing_caption_attribute() {
    let lib = std::fs::read_to_string("web/lib.js").unwrap();
    let entry = format!("CLOSING_CAPTION_ATTRIBUTE = {CLOSING_CAPTION_ATTRIBUTE:?}");
    assert!(lib.contains(&entry), "web/lib.js must define {entry}");
}

#[test]
fn late_transcript_ends_at_adds_grace_to_completion_time() {
    let mut activity = crate::livekit::turn::RuntimeActivity::new(std::time::Instant::now());
    assert_eq!(activity.late_transcript_ends_at(), None);

    let completed_at = std::time::Instant::now();
    activity.turn_completed_at = Some(completed_at);
    assert_eq!(
        activity.late_transcript_ends_at(),
        Some(completed_at + crate::livekit::turn::LATE_TRANSCRIPT_GRACE),
    );
}
