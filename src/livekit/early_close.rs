//! Takes back an interviewer's early goodbye.
//!
//! Students said Jim ends early. In a coding-only interview only the platform
//! timer or the candidate's End action ends the session, so a goodbye with time
//! on the clock leaves a candidate facing a closed interviewer and an open
//! session. The live monitor already flags such a goodbye once the candidate
//! has heard it (`MonitorFlag::EarlyClose`); this answers the first one once,
//! with a turn that says there is still time and goes on as a refused
//! `end_interview` would.

// This module reads the hub's imports and types through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;
use crate::agent::turn_monitor::{MonitorFlag, closing_would_be_early};

/// The heard early goodbye owed an answer, by transcript line: the latest
/// flagged line, while a goodbye would still close the session early and it
/// is still the interviewer's last word. Once the interviewer has spoken again
/// it has taken the goodbye back or gone on, and a correction would interrupt.
/// One a session: a reply to the correction that echoes its wording ("this
/// isn't the end of the interview") would otherwise earn another.
fn early_close_due(state: &RuntimeState) -> Option<usize> {
    if state.early_close_answered.is_some() || state.end_requested || !closing_would_be_early(state)
    {
        return None;
    }
    let (&line, _) = state
        .turn_monitor
        .flags
        .iter()
        .rev()
        .find(|(_, flags)| flags.contains(&MonitorFlag::EarlyClose))?;

    // A later line the candidate never heard (cut, or with no audio) leaves the
    // goodbye the last thing they heard.
    let spoke_since = (line + 1..state.transcript.len()).any(|later| {
        crate::agent::speaker_speech(&state.transcript[later], crate::agent::INTERVIEWER_SPEAKER)
            .is_some()
            && !state.interviewer_delivery.is_uncertain(later)
            && state.turn_monitor.voiced(later) != Some(false)
    });
    (!spoke_since).then_some(line)
}

/// Answers an owed early goodbye under the watch prompt's own gates: the
/// candidate is in the room, holds the floor and is neither speaking nor
/// typing, nothing is owed or under way, and no audio plays. A correction
/// never talks over anyone or takes the place of a reply owed. Sent, it starts
/// the interjection cooldown as a nudge does; a failed write leaves it owed.
pub(super) async fn tick(
    context: &mut GeminiEventContext<'_>,
    interview: InterviewContext<'_>,
    presence: &super::CandidatePresence,
    now: Instant,
) {
    let Some(line) = early_close_due(context.state) else {
        return;
    };
    let activity = &*context.activity;
    if presence.deadline(Duration::ZERO).is_some()
        || activity.floor != Floor::Listening
        || activity.candidate_voice_active
        || activity.candidate_transcription_pending(now)
        || now.saturating_duration_since(activity.last_code_change) < super::turn::CODE_SETTLE
        || activity.reply_unfinished()
        || context.output_audio.is_playing()
        || context.state.interviewer_silenced()
    {
        return;
    }
    let prompt = crate::agent::with_timer(
        context.state,
        crate::agent::early_close_correction(context.state),
    );
    let sent = super::session::send_model_text(
        context.gemini,
        context.state,
        ModelInputKind::Turn,
        super::session::TurnCause::Turn,
        &prompt,
    )
    .await;
    match super::record_event_prompt(context.activity, context.probes, &prompt, sent, now) {
        Ok(()) => {
            context.activity.last_interjection = now;
            context.state.early_close_answered = Some(line);
            eprintln!(
                "early_close: answered line={line} at={} room={}",
                log_clock(context.state),
                interview.boot.room_name
            );
        }
        Err(error) => eprintln!(
            "Gemini early-close correction failed ({error}); waiting for the close to be reported"
        ),
    }
}

#[cfg(test)]
#[path = "../../tests/unit/livekit/early_close.rs"]
mod tests;
