use super::*;

/// A coding-only interview whose interviewer said goodbye at line 1 with
/// twenty minutes left, the line heard and flagged by the live monitor.
fn said_goodbye() -> RuntimeState {
    let mut state = RuntimeState {
        interview_loop: crate::agent::InterviewLoop::CodingOnly,
        coding_minutes: 30,
        behavioral_minutes: 0,
        started_at: Instant::now() - std::time::Duration::from_mins(10),
        transcript: vec![
            "Candidate: I think that is my final answer.".into(),
            "Interviewer: Great work, thanks for your time today.".into(),
        ],
        ..RuntimeState::default()
    };
    state
        .turn_monitor
        .flags
        .insert(1, vec![MonitorFlag::EarlyClose]);
    state
}

/// A heard early goodbye is owed one answer a session, while it is still the
/// interviewer's last word and the interview could still run on.
#[test]
fn an_early_goodbye_is_answered_once_while_it_stands() {
    assert_eq!(early_close_due(&RuntimeState::default()), None);
    let state = said_goodbye();
    assert_eq!(early_close_due(&state), Some(1));

    let mut answered = said_goodbye();
    answered.early_close_answered = Some(1);
    assert_eq!(early_close_due(&answered), None, "answered once");

    // The candidate replying leaves it owed; the interviewer speaking again has
    // gone on.
    let mut replied = said_goodbye();
    replied.transcript.push("Candidate: Oh, thanks!".into());
    assert_eq!(early_close_due(&replied), Some(1));
    replied
        .transcript
        .push("Interviewer: Actually, we still have time.".into());
    assert_eq!(early_close_due(&replied), None, "spoke since");

    let mut ended = said_goodbye();
    ended.ended = true;
    assert_eq!(early_close_due(&ended), None, "ended");
    let mut requested = said_goodbye();
    requested.end_requested = true;
    assert_eq!(early_close_due(&requested), None, "end requested");
    let mut late = said_goodbye();
    late.started_at = Instant::now() - std::time::Duration::from_mins(26);
    assert_eq!(early_close_due(&late), None, "five minutes or less left");
    let mut two_rounds = said_goodbye();
    two_rounds.interview_loop = crate::agent::InterviewLoop::CodingBehavioral;
    assert_eq!(early_close_due(&two_rounds), None, "not coding-only");

    // A later goodbye after an answered one is not answered again: it may be
    // the reply to the correction, echoing its wording.
    let mut again = said_goodbye();
    again.early_close_answered = Some(1);
    again.transcript.push("Candidate: Okay.".into());
    again
        .transcript
        .push("Interviewer: That's all for today.".into());
    again
        .turn_monitor
        .flags
        .insert(3, vec![MonitorFlag::EarlyClose]);
    assert_eq!(early_close_due(&again), None, "one a session");
}

/// The correction says how long is left and goes on as a refused
/// `end_interview` would; read aloud it is hidden like any stage direction.
#[test]
fn the_correction_takes_the_goodbye_back() {
    let state = said_goodbye();
    let text = crate::agent::early_close_correction(&state);
    assert!(text.contains("about 20 minutes remain"), "{text}");
    assert!(
        text.ends_with(&crate::agent::end_interview_refusal(&state)),
        "{text}"
    );
    assert!(crate::agent::turn_monitor::is_stage_direction_leak(&text));
}
