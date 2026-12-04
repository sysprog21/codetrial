//! Which speech holds a review back, and for how long.
//!
//! A review of the candidate's code goes out only once the room has been quiet
//! for `SPEECH_SETTLE_S`, so it does not talk over a sentence. Measured from
//! anyone's speech, as it is by default, Jim's own words restart that wait,
//! and a review then lands on the candidate's next breath; measured from the
//! candidate's speech alone it waits for them, not for Jim. Both settings are
//! the operator's (README, "Configuration"), for a timing comparison of how
//! often reviews talk over the candidate.

use std::time::Instant;

use crate::agent::SPEECH_SETTLE_S;
use crate::config::{ReviewSpeech, ReviewSpeechClock};

use super::RuntimeActivity;

impl ReviewSpeech {
    /// The speech gap the review gate compares with `SPEECH_SETTLE_S`, so that
    /// it passes once `settle_s` of quiet has gone by on this clock. Only that
    /// gate reads the gap, which is why a settle other than the default can be
    /// carried by shifting the gap rather than the shared threshold.
    fn gap(&self, now: Instant, candidate: Instant, agent: Instant) -> f64 {
        let since = match self.clock {
            ReviewSpeechClock::Both => candidate.max(agent),
            ReviewSpeechClock::Candidate => candidate,
        };
        now.duration_since(since).as_secs_f64() - (f64::from(self.settle_s) - SPEECH_SETTLE_S)
    }
}

impl RuntimeActivity {
    /// The operator's review speech clock, in place of the default.
    pub(in crate::livekit) fn with_review_speech(mut self, review_speech: ReviewSpeech) -> Self {
        self.review_speech = review_speech;
        self
    }

    /// The speech gap as the review gate is to read it now.
    pub(super) fn review_speech_gap(&self, now: Instant) -> f64 {
        self.review_speech
            .gap(now, self.last_user_speech, self.last_agent_speech)
    }
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/turn/review_speech.rs"]
mod tests;
