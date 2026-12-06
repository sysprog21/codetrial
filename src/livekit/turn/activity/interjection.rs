//! An interjection the interviewer makes unasked, such as taking back an
//! early goodbye: a prompt like any other, and the start of the cooldown the
//! watch's nudges and reviews wait out.

use std::time::Instant;

use super::super::RuntimeActivity;

impl RuntimeActivity {
    /// An interjection went out as `text` at `now`: its reply is owed as a
    /// prompt's is, and the interjection cooldown starts from it.
    pub(in crate::livekit) fn mark_interjected(&mut self, now: Instant, text: &str) {
        self.mark_prompted(now, Some(text), false);
        self.last_interjection = now;
    }
}
