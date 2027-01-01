//! Ending an interview: the farewell, and the wait for it to be heard.

// This module reads the room session's imports through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;

/// The goodbye has been said and has played. Settled output alone is not
/// enough: the wrap-up can go out behind an acknowledgement that stalled and
/// was released, and that turn's late ending settles the floor before the
/// goodbye has begun. The goodbye's own prompt stays owed across it, since it
/// went out behind a turn, so it is waited on too.
///
/// Before the farewell's own turn has ended (`!farewell_completed`), active
/// generation (`activity.generating`) also holds the wait open: a pre-audio
/// `OutputTranscript` clears `owes_prompt()` via `note_output` without taking
/// `Floor::Speaking`, so without `!activity.generating` the loop would return
/// before the farewell audio and `TurnComplete` arrive. Once the farewell's own
/// `TurnComplete` or `Interrupted` has arrived (`farewell_completed`), a late
/// transcript past `LATE_TRANSCRIPT_GRACE` (or after `Interrupted`) can re-set
/// `generating` with no further completion to clear it, so `farewell_completed`
/// stops requiring `!activity.generating` and lets the loop exit once playout
/// drains.
pub(in crate::livekit) fn goodbye_heard(
    activity: &RuntimeActivity,
    audio_playing: bool,
    farewell_completed: bool,
) -> bool {
    output_settled(activity.floor, audio_playing)
        && !activity.owes_prompt()
        && (farewell_completed || !activity.generating)
}

/// Replays a trailing pre-farewell transcript without tagging it closing and
/// without letting it mark the farewell prompt answered or disturb the prior
/// turn's timestamps.
async fn replay_trailing(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    event: GeminiEvent,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let prev_generating = context.activity.generating;
    let prev_prompted_at = context.activity.prompted_at;
    let prev_last_output_at = context.activity.last_output_at;
    let prev_completed_at = context.activity.turn_completed_at;
    let prev_interrupted_pending = context.activity.socket.interrupted_turn_pending;
    let prev_stale_pending = context.activity.socket.stale_turn_pending;
    handle_gemini_event(room, context, event, Interruptible::No).await?;
    context.activity.generating = prev_generating;
    context.activity.prompted_at = prev_prompted_at;
    context.activity.last_output_at = prev_last_output_at;
    context.activity.turn_completed_at = prev_completed_at;
    context.activity.socket.interrupted_turn_pending = prev_interrupted_pending;
    context.activity.socket.stale_turn_pending = prev_stale_pending;
    Ok(())
}

/// Progress of the closing caption barrier during wrap-up.
#[derive(Clone, Copy)]
enum Closing {
    Queued,
    AfterTurn,
    Until(Instant),
}

/// Closes any open pre-farewell interviewer segment, then queues the closing
/// barrier so subsequent interviewer segments carry
/// `CLOSING_CAPTION_ATTRIBUTE`.
fn begin_closing(room: &RoomLink, context: &mut GeminiEventContext<'_>) {
    close_interviewer_turn(room, context);
    context.transcripts.mark_closing(room);
}

fn queue_closing(room: &RoomLink, context: &mut GeminiEventContext<'_>, closing: &mut Closing) {
    if !matches!(closing, Closing::Queued) {
        begin_closing(room, context);
        *closing = Closing::Queued;
    }
}

fn turn_in_flight(activity: &RuntimeActivity) -> bool {
    activity.generating || activity.reply_in_flight() || activity.prompted_at.is_some()
}

pub(in crate::livekit) async fn send_wrap_up_and_wait(
    room: &RoomLink,
    context: &mut GeminiEventContext<'_>,
    reason: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let started_at = Instant::now();
    let drain_deadline = started_at + WRAP_UP_WAIT;

    // Drain any in-flight turn, already-buffered events, and its
    // late-transcript grace untagged before marking closing and sending the
    // farewell prompt. Deferring `send_model_text` until the prior turn and its
    // grace finish prevents a transcript-first farewell from colliding with the
    // prior turn's grace window, while `drain_deadline` bounds the wait against
    // a stalled turn.
    let mut grace_end = if turn_in_flight(context.activity) {
        started_at
    } else {
        context
            .activity
            .late_transcript_ends_at()
            .unwrap_or_else(|| {
                if context.activity.socket.interrupted_turn_pending {
                    started_at + crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                } else {
                    started_at
                }
            })
    };
    let grace_limit = drain_deadline + crate::livekit::turn::LATE_TRANSCRIPT_GRACE;
    let mut saw_drain_event = false;
    loop {
        if !turn_in_flight(context.activity)
            && let Some(latest) = context.activity.late_transcript_ends_at()
        {
            grace_end = grace_end.max(latest);
        }
        let now = Instant::now();
        if turn_in_flight(context.activity) {
            if now >= drain_deadline {
                if saw_drain_event || context.output_audio.is_playing() {
                    return Ok(());
                }
                break;
            }
        } else if now >= grace_limit {
            break;
        }
        let sleep_target = if turn_in_flight(context.activity) {
            drain_deadline
        } else {
            grace_end.min(grace_limit)
        };
        tokio::select! {
            biased;
            event = context.gemini.next_event() => {
                let Some(event) = event else {
                    return Ok(());
                };
                saw_drain_event |= answers_prompt(&event);
                let interrupted = matches!(&event, GeminiEvent::Interrupted);
                if matches!(&event, GeminiEvent::OutputTranscript(_))
                    && !turn_in_flight(context.activity)
                {
                    replay_trailing(room, context, event).await?;
                } else {
                    handle_gemini_event(room, context, event, Interruptible::No).await?;
                }
                if interrupted {
                    grace_end = Instant::now() + crate::livekit::turn::LATE_TRANSCRIPT_GRACE;
                }
            }
            _ = tokio::time::sleep_until(sleep_target.into()) => {
                // A turn still in flight is settled by the drain_deadline check
                // at the top of the loop.
                if !turn_in_flight(context.activity) {
                    break;
                }
            }
        }
    }

    let farewell = with_timer(
        context.state,
        wrap_up(
            reason,
            context.state.behavioral_round_started
                && crate::agent::evidence_tool_declared(context.state.interview_mode),
        ),
    );

    // If the prior turn and its late-transcript grace have elapsed, seal prior
    // captions and queue the closing barrier before sending the farewell
    // prompt. On a quiet-turn fall-through with `generating` still set, defer
    // the barrier until that turn ends, clears `prompt_behind_turn`, and either
    // its `LATE_TRANSCRIPT_GRACE` elapses or the farewell's first audio arrives
    // (replaying in-between transcripts untagged via `replay_trailing`). That
    // keeps both pre-completion and trailing output from the old turn untagged,
    // at the cost of dropping opening words if a transcript-first farewell
    // arrives before audio inside that grace. The drain also cannot tell a
    // stale flag from a quiet open turn, so a truly stale flag pays the cost of
    // sending the farewell untagged (no closing caption on the ending overlay)
    // because its own turn boundary is what clears `prompt_behind_turn`.
    let mut closing = Closing::AfterTurn;
    if !context.activity.generating {
        queue_closing(room, context, &mut closing);
    }
    send_model_text(
        context.gemini,
        context.state,
        ModelInputKind::Turn,
        TurnCause::Turn,
        &farewell,
    )
    .await?;
    let prompted_at = Instant::now();
    super::mark_asked(context.activity, context.probes, prompted_at, &farewell);
    let deadline = prompted_at + WRAP_UP_WAIT;

    let mut farewell_completed = false;

    // The playout deadline this loop has already woken for. The wake exists to
    // re-read `goodbye_heard` once, when the audio ends; an elapsed deadline
    // stays ready, so without this a prompt still owed would spin the loop
    // until the wrap-up wait ran out.
    let mut woken_for = None;
    loop {
        if Instant::now() >= deadline {
            return Ok(());
        }
        if matches!(closing, Closing::Until(end) if Instant::now() >= end) {
            queue_closing(room, context, &mut closing);
        }
        // The closing message is the one turn that plays to the end.
        if goodbye_heard(
            context.activity,
            context.output_audio.is_playing(),
            farewell_completed,
        ) {
            context.activity.mark_listening();
            set_agent_state(room, context.agent_state, AGENT_STATE_LISTENING);
            return Ok(());
        }
        tokio::select! {
            biased;
            event = context.gemini.next_event() => {
                let Some(event) = event else {
                    return Ok(());
                };
                if matches!(closing, Closing::Until(end) if Instant::now() >= end) {
                    queue_closing(room, context, &mut closing);
                }
                let closes_turn = ends_turn(&event);
                let interrupted = matches!(&event, GeminiEvent::Interrupted);
                let owed_before = context.activity.owes_prompt();
                if matches!(closing, Closing::Until(_)) {
                    if matches!(&event, GeminiEvent::OutputTranscript(_))
                        && !context.activity.generating
                    {
                        replay_trailing(room, context, event).await?;
                        continue;
                    }
                    if matches!(&event, GeminiEvent::Audio { .. }) && answers_prompt(&event) {
                        queue_closing(room, context, &mut closing);
                    }
                }
                // The closing message is the one turn that plays to the end.
                handle_gemini_event(room, context, event, Interruptible::No).await?;
                if matches!(closing, Closing::AfterTurn) && !context.activity.prompt_behind_turn {
                    let grace_end = if interrupted {
                        Instant::now() + crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                    } else {
                        context
                            .activity
                            .late_transcript_ends_at()
                            .unwrap_or_else(|| {
                                Instant::now() + crate::livekit::turn::LATE_TRANSCRIPT_GRACE
                            })
                    };
                    closing = Closing::Until(grace_end);
                }
                if closes_turn && !owed_before {
                    farewell_completed = true;
                }
            }
            _ = tokio::time::sleep_until(match closing {
                Closing::Until(end) => end.into(),
                Closing::Queued | Closing::AfterTurn => deadline.into(),
            }), if matches!(closing, Closing::Until(_)) =>
            {
                queue_closing(room, context, &mut closing);
            }
            _ = tokio::time::sleep_until(context.output_audio.playout_ends_at().into()),
                if context.activity.floor == Floor::AwaitingPlayout
                    && woken_for != Some(context.output_audio.playout_ends_at()) =>
            {
                woken_for = Some(context.output_audio.playout_ends_at());
            }
            _ = tokio::time::sleep_until(deadline.into()) => {
                return Ok(());
            }
        }
    }
}
