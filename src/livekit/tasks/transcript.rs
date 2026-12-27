//! The conversation as the page's transcript shows it, and which reply Gemini's
//! transcribed words belong to. They can trail the completion of their own, and
//! then only audio says that another has begun.

use serde_json::{Value, json};
use tokio::time::Instant;

use super::{LAST_REPLY_BYTES, TOPIC_TASK_TRANSCRIPT, TaskRoom, publish};
use crate::livekit::turn::LATE_TRANSCRIPT_GRACE;

/// The most of one spoken turn the page is sent for the transcript it keeps.
pub(super) const MAX_TRANSCRIPT_CHARS: usize = 4000;

/// One line of the conversation for the page to keep, `role` being `learner`
/// or `jim`. The learner's carries the id of the turn the review cites.
pub(super) fn transcript_line(role: &str, turn_id: Option<&str>, text: &str, at: u64) -> Value {
    json!({
        "version": 1,
        "role": role,
        "turnId": turn_id,
        "at": at,
        "text": text.trim().chars().take(MAX_TRANSCRIPT_CHARS).collect::<String>(),
    })
}

/// The reply the next transcribed words belong to.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Words {
    /// The one to come: the last turn said nothing.
    Next,
    /// The one arriving.
    Current,
    /// The last one, which the learner heard.
    Heard,
    /// The last one, which was muted.
    Muted,
}

impl Words {
    /// Whose words come after a completion of a turn that was `muted`, or in
    /// which the learner heard words `transcribed` in time.
    pub(super) fn after_completion(self, muted: bool, transcribed: bool) -> Self {
        if muted {
            Self::Muted
        } else if transcribed || self == Self::Current {
            Self::Heard
        } else {
            Self::Next
        }
    }
}

/// The words of a completed reply the page has not been sent. Gemini
/// transcribes in small pieces, some of them after the completion, and the
/// page is sent one line for the whole reply, once its words are over.
#[derive(Default)]
pub(super) struct Ending {
    text: String,
    /// Wall-clock second the first of them came.
    at: u64,
    last_words: Option<Instant>,
}

impl Ending {
    fn add(&mut self, words: &str) {
        if self.last_words.is_none() {
            self.at = crate::current_epoch_seconds();
        }
        self.text.push_str(words);
        self.last_words = Some(Instant::now());
    }

    /// Whether no more words are expected.
    fn is_over(&self) -> bool {
        self.last_words
            .is_some_and(|at| at.elapsed() >= LATE_TRANSCRIPT_GRACE)
    }

    fn take(&mut self) -> Option<Value> {
        let Self { text, at, .. } = std::mem::take(self);
        (!text.trim().is_empty()).then(|| transcript_line("jim", None, &text, at))
    }
}

impl TaskRoom<'_> {
    /// Makes `reply` the last one the learner heard. Its line waits for the
    /// words that can still trail it.
    pub(super) fn keep_last_reply(&mut self, reply: String) {
        self.ending.add(&reply);
        self.last_reply = reply;
    }

    /// Adds words that trailed the last reply to it. They answer nothing asked
    /// since, so what is owed stays owed.
    pub(super) fn end_last_reply(&mut self, tail: &str) {
        if self.session.page_present() && self.last_reply.len() + tail.len() <= LAST_REPLY_BYTES {
            self.last_reply.push_str(tail);
            self.ending.add(tail);
        }
    }

    /// Sends the page the last reply, whose words are over because something
    /// has followed it.
    pub(super) async fn publish_last_reply(&mut self) {
        if let Some(line) = self.ending.take() {
            publish(&self.room, TOPIC_TASK_TRANSCRIPT, &line).await;
        }
    }

    /// Sends the page the last reply once nothing more of it is expected. One
    /// that ended as the page left is kept for its return.
    pub(super) async fn publish_finished_reply(&mut self) {
        if self.ending.is_over() && self.session.page_present() {
            self.publish_last_reply().await;
        }
    }
}
