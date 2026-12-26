//! The conversation as the page's transcript shows it, and which reply Gemini's
//! transcribed words belong to. They can trail the completion of their own, and
//! then only audio says that another has begun.

use serde_json::{Value, json};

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
