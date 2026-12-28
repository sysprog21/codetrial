//! The round transition held for the phase judge, and the interim review of a
//! pause.

use std::time::{Duration, Instant};

use super::super::{ParkedPacket, RuntimeActivity};
use crate::agent::RuntimeState;

impl RuntimeActivity {
    /// Holds a round-transition packet for the phase judge, until the judgment
    /// settles or `settle` has passed since `now`. A repeat of the same
    /// request keeps the first one's hold, and so its deadline.
    pub(in crate::livekit) fn hold_round_transition(
        &mut self,
        payload: &serde_json::Value,
        received: bool,
        now: Instant,
        settle: Duration,
    ) {
        self.pending_round_transition
            .get_or_insert_with(|| ParkedPacket {
                payload: payload.clone(),
                received,
                deadline: now + settle,
            });
    }

    /// The held transition, once it is ready to be applied; see
    /// `parked_transition_ready`.
    pub(in crate::livekit) fn take_ready_parked_transition(
        &mut self,
        state: &RuntimeState,
        now: Instant,
    ) -> Option<ParkedPacket> {
        if self.parked_transition_ready(state, now) {
            self.pending_round_transition.take()
        } else {
            None
        }
    }

    /// Starts the review `spawn` makes when this pause is worth one and none is
    /// still running.
    pub(in crate::livekit) fn start_due_interim_review(
        &mut self,
        state: &mut RuntimeState,
        now: Instant,
        spawn: impl FnOnce(&mut RuntimeState) -> tokio::task::JoinHandle<String>,
    ) {
        if !self.interim_review.is_running() && self.claim_interim_review(state, now) {
            self.interim_review.start(spawn(state));
        }
    }

    /// Keeps the notes of a review that has finished, on the watch tick and
    /// once more before the report is written. One that panicked did not
    /// happen, and the next pause may take another.
    pub(in crate::livekit) async fn collect_interim_review(&mut self, state: &mut RuntimeState) {
        if let Some(review) = self.interim_review.finished() {
            match review.await {
                Ok(notes) => crate::agent::record_interim_notes(state, &notes),
                Err(error) => eprintln!("interim review ended abnormally: {error}"),
            }
        }
    }
}

#[cfg(test)]
#[path = "../../../../tests/unit/livekit/turn/activity/judging.rs"]
mod tests;
