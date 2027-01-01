//! Unit tests for wrap-up exit conditions (`session::goodbye_heard`).

use std::time::{Duration, Instant};

use super::{GeminiEvent, PROMPT_STALL, RuntimeActivity, audio_chunk, session};

/// The wrap-up goes out behind a close acknowledgement that stalled and was
/// released. That turn's late `TurnComplete` settles the floor, and the wait
/// has to go on until the goodbye itself is said and played.
#[test]
fn a_late_acknowledgement_ending_does_not_cut_the_goodbye() {
    let start = Instant::now();
    let mut activity = RuntimeActivity::new(start);
    activity.note_tool_response(start);
    activity.note_output(start);
    activity.settle_stalls(start + PROMPT_STALL, false);
    assert!(
        !activity.socket.tool_response_outstanding,
        "the stalled ack is released"
    );

    let wrap_up_at = start + PROMPT_STALL;
    activity.mark_prompted(wrap_up_at, Some("goodbye"), false);
    assert!(activity.prompt_behind_turn);
    assert!(activity.accept_event(&GeminiEvent::TurnComplete, false, wrap_up_at));
    activity.settle_completed_turn(false);
    assert!(
        !session::goodbye_heard(&activity, false, false),
        "the goodbye is still owed"
    );

    let pre_audio = GeminiEvent::OutputTranscript("Thanks for your time.".to_string());
    assert!(activity.accept_event(&pre_audio, false, wrap_up_at));
    assert!(activity.generating && !activity.owes_prompt());
    assert!(
        !session::goodbye_heard(&activity, false, false),
        "a pre-audio transcript clears owes_prompt but generation is still active"
    );

    let chunk = audio_chunk();
    assert!(activity.accept_event(&chunk, false, wrap_up_at));
    activity.note_reply_audible();
    assert!(activity.accept_event(&GeminiEvent::TurnComplete, false, wrap_up_at));
    activity.settle_completed_turn(true);
    assert!(
        !session::goodbye_heard(&activity, true, true),
        "still playing"
    );
    assert!(session::goodbye_heard(&activity, false, true));
}

/// A trailing farewell `OutputTranscript` arriving past `LATE_TRANSCRIPT_GRACE`
/// after the farewell's own `TurnComplete` falls through to `note_output` and
/// sets `generating` again with no further completion to clear it. Once the
/// farewell turn has completed and playout drains, `goodbye_heard` must still
/// hold instead of waiting out `WRAP_UP_WAIT`.
#[test]
fn goodbye_heard_holds_after_late_post_farewell_transcript() {
    let start = Instant::now();
    let mut activity = RuntimeActivity::new(start);
    activity.mark_prompted(start, Some("goodbye"), false);

    let chunk = audio_chunk();
    assert!(activity.accept_event(&chunk, false, start));
    activity.note_reply_audible();
    assert!(activity.accept_event(&GeminiEvent::TurnComplete, false, start));
    activity.settle_completed_turn(true);

    let after_grace = start + crate::livekit::turn::LATE_TRANSCRIPT_GRACE + Duration::from_secs(1);
    let late = GeminiEvent::OutputTranscript("See you next time.".to_string());
    assert!(activity.accept_event(&late, false, after_grace));
    assert!(
        activity.generating,
        "post-grace transcript re-arms generating via note_output"
    );
    assert!(
        !session::goodbye_heard(&activity, false, false),
        "before farewell completes, active generation still blocks exit"
    );
    assert!(
        !session::goodbye_heard(&activity, true, true),
        "still waiting for farewell playout to drain"
    );
    assert!(
        session::goodbye_heard(&activity, false, true),
        "once farewell completed and playout drained, late transcript must not block exit"
    );
}
