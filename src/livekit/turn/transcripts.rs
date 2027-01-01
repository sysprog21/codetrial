//! Transcript segments on their way to the page, and the one task that sends
//! them.
//!
//! Each fragment either speaker says republishes its whole turn so far as a
//! LiveKit text stream: a deflate of the turn, then a header, a chunk and a
//! trailer, each waiting on the data channel, and before them a check that the
//! publisher is connected, which a signal reconnect can stretch to fifteen
//! seconds. Awaited in the room loop, that held the next Gemini event and the
//! candidate's microphone frames behind it, several times a second while
//! either side spoke. The loop now only queues a segment, the same way the
//! agent state attribute already had its own writer.
//!
//! Nothing is lost by sending less often than the loop queues. A turn's text is
//! cumulative under one segment id, so a newer view of a segment still waiting
//! replaces it where it stands, and the page patches one row per segment. The
//! order segments first appear in is kept, so a final follows its turn's
//! updates and the two speakers' turns go out in the order they were closed.

use std::collections::VecDeque;
use std::time::Duration;

use ::livekit::DataPacket;
use ::livekit::data_stream::api::SendTextOptions;
use tokio::sync::{mpsc, oneshot};

use crate::livekit::room_link::{ParticipantLink, RoomLink};
use crate::runtime::TOPIC_TRANSCRIPTION;

/// Text-stream attribute marking interviewer segments queued once the closing
/// farewell turn can begin. Once the page ends the interview it shows only
/// segments carrying this flag, so pre-end segments that arrive late (flushed
/// after a local End, buffered across `SignalReconnecting`, or trailing from a
/// pre-end generation) cannot repaint on the ending overlay.
pub(in crate::livekit) const CLOSING_CAPTION_ATTRIBUTE: &str = "codetrial.closing";

/// `lk.segment_id` is what lets the browser patch one row per turn instead of
/// reassembling sentences from timestamps, and `lk.transcription_final` says
/// whether the turn is still being spoken.
pub(in crate::livekit) fn transcript_stream_options(
    segment_id: String,
    final_segment: bool,
    sender_identity: Option<&str>,
) -> SendTextOptions {
    let options = SendTextOptions::new_with_topic(TOPIC_TRANSCRIPTION)
        .with_attribute("lk.segment_id", &segment_id)
        .with_attribute(
            "lk.transcription_final",
            if final_segment { "true" } else { "false" },
        );
    match sender_identity {
        Some(identity) => options.with_sender_identity(identity),
        None => options,
    }
}

/// One segment as the page shows it: the whole turn so far, under its id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::livekit) struct Segment {
    pub(in crate::livekit) id: String,
    pub(in crate::livekit) text: String,
    pub(in crate::livekit) final_segment: bool,
    /// The candidate's identity for their own speech; `None` publishes as the
    /// agent participant.
    pub(in crate::livekit) identity: Option<String>,
}

struct Control {
    packet: DataPacket,
    what: &'static str,
    done: oneshot::Sender<()>,
}

enum Queued {
    Segment(Segment),
    Control(Control),
    Closing,
}

/// The segments and ordered control notices waiting to be sent.
#[derive(Default)]
pub(in crate::livekit) struct Pending {
    queue: VecDeque<Queued>,
}

impl Pending {
    /// Queues `segment`, replacing an update of the same segment still waiting
    /// after the last control barrier rather than sending both. A final is
    /// never replaced: it is the last word on its segment, and nothing is
    /// queued under that id after it.
    pub(in crate::livekit) fn push(&mut self, segment: Segment) {
        if let Some(waiting) = self
            .queue
            .iter_mut()
            .rev()
            .map_while(|item| match item {
                Queued::Segment(waiting) => Some(waiting),
                Queued::Control(_) | Queued::Closing => None,
            })
            .find(|waiting| waiting.id == segment.id && !waiting.final_segment)
        {
            *waiting = segment;
        } else {
            self.queue.push_back(Queued::Segment(segment));
        }
    }

    fn push_item(&mut self, item: Queued) {
        match item {
            Queued::Segment(segment) => self.push(segment),
            barrier => self.queue.push_back(barrier),
        }
    }

    /// The next queued item, dropping any segment with no words left. A turn
    /// holding only a transcription artifact has none, so its view is dropped;
    /// it is queued all the same, because it replaces a waiting view that
    /// showed half of the artifact.
    fn pop_item(&mut self) -> Option<Queued> {
        std::iter::from_fn(|| self.queue.pop_front()).find(|item| match item {
            Queued::Segment(segment) => !segment.text.is_empty(),
            Queued::Control(_) | Queued::Closing => true,
        })
    }

    #[cfg(test)]
    pub(in crate::livekit) fn pop(&mut self) -> Option<Segment> {
        loop {
            match self.pop_item()? {
                Queued::Segment(segment) => return Some(segment),
                Queued::Control(_) | Queued::Closing => {}
            }
        }
    }

    #[cfg(test)]
    pub(in crate::livekit) fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}

/// What the loop hands the writer task.
enum Message {
    Item(Queued),
    /// Answered once everything queued before it has been sent.
    Flush(oneshot::Sender<()>),
}

/// The room loop's handle to the transcript writer task.
///
/// The task starts on the first publish, so a room that never writes a segment
/// spawns nothing. Dropping the writer closes the channel; the task finishes
/// whatever is already queued and exits.
#[derive(Default)]
pub(in crate::livekit) struct TranscriptWriter {
    task: Option<mpsc::UnboundedSender<Message>>,
}

impl TranscriptWriter {
    fn sender(&mut self, room: &RoomLink) -> &mpsc::UnboundedSender<Message> {
        self.task.get_or_insert_with(|| {
            let (task, messages) = mpsc::unbounded_channel();
            tokio::spawn(send_segments(room.participant(), messages));
            task
        })
    }

    /// Queues a segment for the page without waiting on the room. A failed
    /// send is logged by the task: the transcript is already recorded, and the
    /// report is written from that record, so a segment the page misses is
    /// cosmetic.
    pub(in crate::livekit) fn publish(&mut self, room: &RoomLink, segment: Segment) {
        // The task only ends once this sender is dropped, so this cannot fail.
        let _ = self
            .sender(room)
            .send(Message::Item(Queued::Segment(segment)));
    }

    /// Marks the point where the interviewer's closing farewell turn can begin.
    /// Every agent segment queued after this barrier carries
    /// `CLOSING_CAPTION_ATTRIBUTE`, while leftover pre-end turns queued ahead
    /// of it stay untagged.
    pub(in crate::livekit) fn mark_closing(&mut self, room: &RoomLink) {
        // The task only ends once this sender is dropped, so this cannot fail.
        let _ = self.sender(room).send(Message::Item(Queued::Closing));
    }

    /// Waits up to `limit` for every segment already queued to go out. Used
    /// before grading or leaving the room so the last turn reaches the browser,
    /// while a broken data channel still cannot stall shutdown forever.
    pub(in crate::livekit) async fn flush(&self, limit: Duration) {
        let Some(task) = &self.task else {
            return;
        };
        let (done, sent) = oneshot::channel();
        if task.send(Message::Flush(done)).is_err() {
            return;
        }
        if tokio::time::timeout(limit, sent).await.is_err() {
            eprintln!(
                "transcript segments still unsent after {:.1}s; going on without them",
                limit.as_secs_f64()
            );
        }
    }

    /// Queues a control notice behind every segment already queued and waits up
    /// to `RECONNECT_NOTICE_LIMIT` for it to go out. Segments queued after a
    /// later `mark_closing` carry `CLOSING_CAPTION_ATTRIBUTE`, so the browser
    /// shows only post-end closing lines on the ending overlay.
    pub(in crate::livekit) async fn publish_control(
        &mut self,
        room: &RoomLink,
        packet: DataPacket,
        what: &'static str,
    ) {
        let (done, sent) = oneshot::channel();
        if self
            .sender(room)
            .send(Message::Item(Queued::Control(Control {
                packet,
                what,
                done,
            })))
            .is_err()
        {
            eprintln!("{what} not sent: the transcript writer has stopped");
            return;
        }
        let limit = crate::livekit::RECONNECT_NOTICE_LIMIT;
        match tokio::time::timeout(limit, sent).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                eprintln!("{what} not sent: the transcript writer stopped before sending it");
            }
            Err(_) => {
                eprintln!(
                    "{what} still unsent after {:.1}s; continuing the interview",
                    limit.as_secs_f64()
                );
            }
        }
    }
}

async fn send_segments(
    participant: ParticipantLink,
    mut messages: mpsc::UnboundedReceiver<Message>,
) {
    let mut pending = Pending::default();
    let mut flushes: Vec<oneshot::Sender<()>> = Vec::new();
    let mut open = true;
    let mut closing = false;

    loop {
        let Some(item) = pending.pop_item() else {
            // Answered before waiting again: a flush queued behind segments is
            // owed its answer once they are out, not on the next message.
            for flush in flushes.drain(..) {
                let _ = flush.send(());
            }
            if !open {
                return;
            }
            match messages.recv().await {
                Some(message) => take(message, &mut pending, &mut flushes),
                None => return,
            }
            continue;
        };
        if matches!(item, Queued::Closing) {
            closing = true;
            continue;
        }
        let participant = &participant;
        let send = async move {
            match item {
                Queued::Segment(segment) => {
                    let mut options = transcript_stream_options(
                        segment.id,
                        segment.final_segment,
                        segment.identity.as_deref(),
                    );
                    if closing && segment.identity.is_none() {
                        options = options.with_attribute(CLOSING_CAPTION_ATTRIBUTE, "true");
                    }
                    if let Err(error) = participant.send_text(&segment.text, options).await {
                        eprintln!(
                            "publishing a transcript segment failed ({error}); continuing the interview"
                        );
                    }
                }
                Queued::Control(Control { packet, what, done }) => {
                    if let Err(error) = participant.publish_data_within_notice_limit(packet).await {
                        eprintln!("publishing {what} failed ({error}); continuing the interview");
                    }
                    let _ = done.send(());
                }
                Queued::Closing => {}
            }
        };
        tokio::pin!(send);

        // Taken in while the send is under way, not after it, so a send the
        // room holds for seconds leaves the newest view of each segment queued
        // rather than every fragment said meanwhile.
        loop {
            tokio::select! {
                () = &mut send => break,
                message = messages.recv(), if open => match message {
                    Some(message) => take(message, &mut pending, &mut flushes),
                    None => open = false,
                },
            }
        }
    }
}

fn take(message: Message, pending: &mut Pending, flushes: &mut Vec<oneshot::Sender<()>>) {
    match message {
        Message::Item(item) => pending.push_item(item),
        Message::Flush(done) => flushes.push(done),
    }
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/turn/transcripts.rs"]
mod tests;
