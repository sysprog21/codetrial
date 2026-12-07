//! The task room's budget for replacing its Gemini socket.

use tokio::time::{Duration, Instant};

use crate::tasks::session::Interviewer;

/// When the task room may open another Gemini socket. How many restarts a
/// session gets, and when a long-lived socket earns the count back, is the
/// interview's rule, `take_restart_attempt`; this adds only what a task room
/// does differently: a backoff between attempts, and deliberate restarts that
/// do not count against a failure.
pub(super) struct RecoveryBudget {
    pub(super) attempts: usize,
    opened_at: Instant,
    /// How long the socket that just failed had lived, until the first
    /// attempt to replace it spends it.
    failed_socket_age: Option<Duration>,
    outage_started: bool,
    retry_at: Instant,
    intentional_restart: bool,
}

impl RecoveryBudget {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            attempts: 0,
            opened_at: now,
            failed_socket_age: None,
            outage_started: false,
            retry_at: now,
            intentional_restart: false,
        }
    }

    pub(super) fn failed(&mut self, now: Instant) {
        if !self.outage_started {
            self.failed_socket_age = Some(now.saturating_duration_since(self.opened_at));
            self.outage_started = true;
        }
    }

    pub(super) fn exhausted(&self) -> bool {
        self.attempts >= crate::livekit::GEMINI_RESTART_LIMIT && !self.intentional_restart
    }

    pub(super) fn start_attempt(&mut self, now: Instant) -> bool {
        if now < self.retry_at {
            return false;
        }
        let allowed = if self.intentional_restart {
            self.attempts += 1;
            true
        } else {
            // Only the first attempt after a failure is measured against the
            // socket that failed; one that never opened lived for nothing.
            let age = self.failed_socket_age.take().unwrap_or_default();
            crate::livekit::take_restart_attempt(&mut self.attempts, age)
        };
        if allowed {
            self.retry_at = now + crate::livekit::COLD_OPEN_BACKOFF;
        }
        allowed
    }

    pub(super) fn failed_attempt(&mut self, now: Instant) {
        self.intentional_restart = false;
        self.retry_at = now + crate::livekit::COLD_OPEN_BACKOFF;
    }

    pub(super) fn recovered(&mut self, now: Instant) {
        if self.intentional_restart {
            self.attempts = self.attempts.saturating_sub(1);
            self.intentional_restart = false;
        }
        self.opened_at = now;
        self.outage_started = false;
    }

    /// What the learner is told about Jim while no socket is open: nothing
    /// new during a deliberate restart, which discards speech queued while
    /// the learner was away rather than recovering from a fault, and Hint or
    /// Discuss sent
    /// meanwhile waits for the new socket. Only a failure is shown.
    pub(super) fn outage_availability(&self) -> Option<Interviewer> {
        if self.intentional_restart {
            None
        } else if self.exhausted() {
            Some(Interviewer::Unavailable)
        } else {
            Some(Interviewer::Degraded)
        }
    }

    /// Restarts the open socket at once, as a returned page asks, without
    /// counting it. A socket that already failed is left to its recovery.
    pub(super) fn allow_immediate(&mut self, now: Instant) {
        if self.outage_started {
            return;
        }
        self.retry_at = now;
        self.intentional_restart = true;
    }
}
