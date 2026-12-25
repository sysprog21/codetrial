//! The compressed-context checkpoint, the token accounting behind it, and what
//! a replacement socket starts over.

use std::time::Instant;

use super::super::RuntimeActivity;
use crate::agent::RuntimeState;

impl RuntimeActivity {
    /// Whether a compressed-context checkpoint is due. Runs after every Gemini
    /// event, most of them audio, and nothing pending is the common case, so
    /// `gates` (output playing, the candidate's turn open) is read only once
    /// something is pending: the second reads the candidate's open turn to say
    /// no.
    pub(in crate::livekit) fn context_checkpoint_due(
        &self,
        state: &RuntimeState,
        now: Instant,
        gates: impl FnOnce() -> (bool, bool),
    ) -> bool {
        if !self.tokens.context_refresh_needed() {
            return false;
        }
        let (audio_playing, candidate_open) = gates();
        self.checkpoint_due(state, audio_playing, candidate_open, now)
    }

    /// The checkpoint reached the model: nothing is pending, and whether the
    /// provider may cut the context is read again.
    pub(in crate::livekit) fn context_refreshed(&mut self, state: &mut RuntimeState) {
        self.tokens.context_refreshed();
        self.sync_cut_plausible(state);
    }

    /// Every completion ends a generation the provider billed and whose context
    /// it may have cut, including the late one an interruption or a hold leaves
    /// behind.
    pub(in crate::livekit) fn observe_turn_complete(&mut self, state: &mut RuntimeState) {
        self.tokens.observe_turn_complete(state.context_compression);
        self.sync_cut_plausible(state);
    }

    /// A replacement socket finished its setup. The socket it replaces was let
    /// go before that, so what was watched on that one ends here, whether the
    /// new one is installed or discarded.
    pub(in crate::livekit) fn open_socket(&mut self, resumed: bool) {
        self.live_socket += 1;
        self.reset_context_observations(resumed);
    }

    /// A replacement's briefing already carries the local state a checkpoint
    /// would, so a pending one is dropped. A resumed socket keeps the
    /// provider's context and so its baseline, or a cut in its first turn
    /// would have nothing to be measured against; a cold one starts over.
    pub(in crate::livekit) fn reset_context_observations(&mut self, resumed: bool) {
        self.tokens.reset(resumed);
        self.transcribed_on_socket = false;

        // A watch left by the previous replacement belongs to a socket that is
        // gone; the new one arms its own only when its briefing asks for a
        // reply.
        self.drop_rotation_watch();
        self.drop_handoff_reply();
        self.clear_candidate_voice_activity();
    }
}

#[cfg(test)]
#[path = "../../../../tests/unit/livekit/turn/activity/context_refresh.rs"]
mod tests;
