//! Where support Jim was granted during a reply falls among the learner's
//! captured turns.

use super::{Support, TaskSession};

impl TaskSession {
    /// Jim's reply completed, after the learner turn it answers was captured.
    /// Support granted during the reply follows that turn, even when the
    /// turn's transcription reached the room only after the grant: the Live
    /// API does not order input transcription against the model's calls.
    pub(crate) fn reply_completed(&mut self) {
        self.settle_reply(self.turns.len());
    }

    /// A replaced socket sends no turn completion. Its buffered answer will
    /// be captured later, so reserve its ordinal before the next reply.
    pub(crate) fn reply_retired(&mut self, transcript: &str) {
        let answered = self.turns.len() + usize::from(!transcript.trim().is_empty());
        self.settle_reply(answered);
    }

    fn settle_reply(&mut self, answered: usize) {
        for id in std::mem::take(&mut self.granted_in_reply) {
            let Some(opportunity) = self.support_opportunities.get_mut(&id) else {
                continue;
            };
            opportunity.after_turn = opportunity.after_turn.max(answered);

            // The same answer earns one defense hint.
            if opportunity.kind == Support::ConceptualHint {
                self.answers_at_last_hint = self.answers_at_last_hint.max(Some(answered));
            }
        }
    }
}
