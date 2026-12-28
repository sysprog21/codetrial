//! What a task room spends on Gemini Live, as the logs report it.

use tokio::time::Instant;

use crate::gemini::{GeminiLiveSession, TokenUsage};

/// A task room's Live usage, logged in the interview's spelling so
/// `scripts/analyze-gemini-usage.py` prices both the same way.
pub(super) struct LiveUsage {
    session: u64,
    started: Instant,
    socket: u64,
    events: u64,
    total: TokenUsage,
}

impl LiveUsage {
    pub(super) fn new() -> Self {
        Self {
            session: crate::current_epoch_millis(),
            started: Instant::now(),
            socket: 1,
            events: 0,
            total: TokenUsage::default(),
        }
    }

    pub(super) fn record(&mut self, room: &str, usage: TokenUsage) {
        self.events += 1;
        eprintln!(
            "{}",
            crate::livekit::turn::live_turn_usage_line(
                room,
                self.session,
                &crate::livekit::session::clock(self.started.elapsed()),
                self.socket,
                self.events,
                "task",
                &usage,
            )
        );
        self.total.add(usage);
    }

    /// Everything a socket recorded that the loop never took, for a socket
    /// being let go.
    pub(super) fn drain(&mut self, room: &str, gemini: &mut GeminiLiveSession) {
        for usage in gemini.drain_usage() {
            self.record(room, usage);
        }
    }

    /// Takes what a socket being let go recorded, and counts the one after it.
    pub(super) fn retire(&mut self, room: &str, gemini: &mut GeminiLiveSession) {
        self.drain(room, gemini);
        self.socket += 1;
    }

    pub(super) fn summary(
        &self,
        room: &str,
        model: &str,
        outcome: crate::livekit::LiveOutcome,
    ) -> String {
        crate::livekit::live_usage_line(
            room,
            self.session,
            model,
            self.started.elapsed().as_secs(),
            outcome,
            Some(self.socket),
            &self.total,
        )
    }
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/tasks/usage.rs"]
mod tests;
