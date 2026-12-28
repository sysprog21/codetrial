// Part of latency.rs: included in place, so every item here shares that file's
// module.

/// A prompt that superseded speech leaves that speech its late transcript, also
/// when an earlier output has already queued both for the next reply.
#[test]
fn a_transcript_received_before_a_queued_prompt_stays_with_the_queued_speech() {
    let (start, mut trace) = traced();
    trace.prompt(start);
    trace.voice_start();
    trace.voice(ms(start, 50));
    trace.prompt(ms(start, 60));
    trace.output(ms(start, 40), false);
    trace.transcript(ms(start, 55));
    trace.boundary(Boundary::TurnComplete, ms(start, 70));
    trace.output(ms(start, 58), false);
    let record = trace.audio(ms(start, 100)).unwrap();
    assert_eq!(record["origin"], "last_voiced_pcm");
    assert_eq!(record["first_transcript_ms"], 5);
}

/// A late end of speech takes a queued reply back to the prompt before it, and
/// the prompt still takes the words heard since.
#[test]
fn a_prompt_a_queued_end_goes_back_to_still_takes_transcripts() {
    let (start, mut trace) = traced();
    trace.voice(start);
    trace.voice_start();
    trace.prompt(ms(start, 30));
    trace.voice(ms(start, 60));
    trace.output(ms(start, 20), false);
    trace.voice_end(ms(start, 50));
    trace.prompt(ms(start, 80));
    trace.transcript(ms(start, 40));
    trace.boundary(Boundary::TurnComplete, ms(start, 90));
    trace.output(ms(start, 70), false);
    let record = trace.audio(ms(start, 100)).unwrap();
    assert_eq!(record["origin"], "prompt");
    assert_eq!(record["first_transcript_ms"], 10);
}
