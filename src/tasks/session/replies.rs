//! Where support Jim was granted during a reply falls among the learner's
//! captured turns.

use std::time::Duration;

use super::{Support, TaskSession};

impl TaskSession {
    pub(super) fn grant_in_reply(&mut self, id: &str) {
        if self.granted_in_reply.is_empty() {
            self.turns_at_grant = self.turns.len();
        }
        self.granted_in_reply.push(id.to_owned());
    }

    /// Jim's reply completed at `now`, after the learner turn it answers was
    /// captured. Support granted during the reply follows that turn, even
    /// when the turn's transcription reached the room only after the grant:
    /// the Live API does not order input transcription against the model's
    /// output, and it can arrive after the completion too. With no turn
    /// captured since the grant, the support waits `grace` for that answer
    /// rather than counting it as given after the support.
    pub(crate) fn reply_completed(&mut self, now: u64, grace: Duration) {
        let granted = std::mem::take(&mut self.granted_in_reply);
        if !granted.is_empty() && self.turns.len() == self.turns_at_grant {
            let until = now.saturating_add(grace.as_secs());
            self.awaiting_late_answer
                .extend(granted.into_iter().map(|id| (id, until)));
            return;
        }
        let answered = self.turns.len();
        for id in granted {
            self.settle_support(&id, answered);
        }
    }

    /// Whether the speech buffered since `buffered` is the late answer
    /// support is waiting for, now that its grace is over: captured as a
    /// turn of its own, the learner's next answer is not joined to it.
    /// Support that waited in vain follows the turns captured by then, as
    /// it would have when the reply completed, which the next turn settles.
    pub(crate) fn late_answer_due(&self, buffered: Option<u64>, now: u64) -> bool {
        buffered.is_some_and(|began| {
            self.awaiting_late_answer
                .iter()
                .any(|&(_, until)| now > until && began <= until)
        })
    }

    /// A replaced socket sends no turn completion. Its buffered answer will
    /// be captured later, so reserve its ordinal before the next reply.
    pub(crate) fn reply_retired(&mut self, transcript: &str) {
        let answered = self.turns.len() + usize::from(!transcript.trim().is_empty());
        let waiting = std::mem::take(&mut self.awaiting_late_answer);
        let granted = std::mem::take(&mut self.granted_in_reply);
        for id in waiting.into_iter().map(|(id, _)| id).chain(granted) {
            self.settle_support(&id, answered);
        }
    }

    /// Places support `id` after the first `answered` turns.
    pub(super) fn settle_support(&mut self, id: &str, answered: usize) {
        let Some(opportunity) = self.support_opportunities.get_mut(id) else {
            return;
        };
        opportunity.after_turn = opportunity.after_turn.max(answered);

        // The same answer earns one defense hint.
        if opportunity.kind == Support::ConceptualHint {
            self.answers_at_last_hint = self.answers_at_last_hint.max(Some(answered));
        }
    }
}
