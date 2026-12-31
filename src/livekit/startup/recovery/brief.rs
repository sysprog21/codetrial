//! What a replacement socket is told before the interview goes on with it.

use super::{Cancelled, Driver, add_missing_steps};
use crate::gemini::GeminiLiveSession;
use crate::livekit::replacement::{Replacement, prepare_recovery_brief};
use crate::livekit::session::{self, RecoveryBrief};
use std::time::Instant;

impl Driver<'_, '_, '_> {
    /// Tells a replacement socket what it cannot know on its own: the listening
    /// note of a speech `handoff`, or the recovery briefing. Sent once more if
    /// the room changed what is owed during the first write. Reports whether a
    /// reply was owed and whether the briefing asked for one.
    ///
    /// A failed write is not an error: the socket that died again reports its
    /// close through `next_event`, and what the briefing carried stays owed to
    /// the socket after it.
    pub(in crate::livekit) async fn brief(
        &mut self,
        session: &mut GeminiLiveSession,
        handoff: Option<&session::SpeechHandoff>,
        resumed: bool,
    ) -> Result<(bool, bool), Cancelled> {
        let mut spoke = false;
        let mut initial_owed = false;
        for correction in 0..2 {
            let revision = self.revision;
            let obligation_revision = self.obligation_revision;
            let was_held = self.context.state.interviewer_silenced();
            let sequence = self.context.activity.prompt_sequence;
            let owed = self.context.activity.reply_unfinished();
            initial_owed = owed;
            let prompt = self.context.activity.prompt_text.clone();
            let code = self.context.state.code.clone();
            let told = self.context.state.told_test_run.clone();
            let editor = (
                self.context.state.evidence_ledger.code.substantive_revision,
                self.context.state.language.clone(),
            );
            let state = &mut *self.context.state;
            let RecoveryBrief {
                input,
                reply,
                pays_debt,
                shows_editor,
            } = match handoff {
                Some(handoff) => {
                    session::prepare_listening_handoff(state, handoff, resumed, prompt.as_deref())
                }
                None => {
                    let replacement = Replacement { resumed, owed };
                    prepare_recovery_brief(state, replacement, prompt.as_deref())
                }
            };
            if shows_editor {
                // It shows the latest run too. Counted before the write, so
                // that one landing during it stands on its own.
                self.context.state.note_test_run_told();
            }
            let mut earlier = self
                .action
                .take_if(|action| action.sequence == sequence)
                .map_or_else(Vec::new, |action| action.earlier);
            add_missing_steps(
                &mut earlier,
                std::mem::take(&mut self.context.state.earlier_steps_pending),
            );
            let phase = if handoff.is_some() {
                "listening_brief"
            } else {
                "recovery_brief"
            };
            let sent = self.send(phase, input, session).await?;
            if sent.is_ok() {
                if shows_editor {
                    self.context
                        .activity
                        .record_editor_delivered(self.context.state, editor, code);
                }
                if self.obligation_revision == obligation_revision {
                    if pays_debt {
                        self.pay_thinking_debt();
                    }
                    self.context.state.needs_cold_brief = false;
                }
                add_missing_steps(&mut self.context.state.earlier_steps_named, earlier);
                if sequence == self.context.activity.prompt_sequence {
                    if reply && !self.context.state.interviewer_silenced() {
                        session::mark_recovery_prompted(
                            self.context.activity,
                            self.context.probes,
                            Instant::now(),
                            prompt.as_deref(),
                        );
                        self.context.state.recovery_reply_pending = true;
                        spoke = true;
                    } else if handoff.is_some() && owed {
                        self.context
                            .activity
                            .owe_handoff_reply(Instant::now(), prompt);
                    }
                }
            } else {
                self.restore_steps(earlier);
                self.context.state.told_test_run = told;
                if !resumed || handoff.is_some() {
                    self.context.state.needs_cold_brief = true;
                }
                if sequence == self.context.activity.prompt_sequence && owed {
                    self.context.activity.owe_prompt(Instant::now(), prompt);
                }
                break;
            }
            if correction == 1
                || self.revision == revision
                || (self.action.is_none() && was_held == self.context.state.interviewer_silenced())
            {
                break;
            }
            if reply {
                self.context.activity.socket.discarding_output = true;
            }
        }
        Ok((initial_owed, spoke))
    }
}
