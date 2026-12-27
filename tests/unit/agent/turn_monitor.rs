//! The `tests` module of `src/agent/turn_monitor.rs`: each rule against the
//! replies it must tell apart, and each threshold at its edge.

use super::{
    MonitorFlag, check_turn, count_asks, observe, reasks_answered, repeats_itself, stated_minutes,
    technique_terms_beyond,
};

/// Earlier exchanges with no candidate answers, for the rules that read only
/// Jim's side.
fn jim_only<'a>(turns: &[&'a str]) -> Vec<(&'a str, &'a str)> {
    turns.iter().map(|turn| (*turn, "")).collect()
}

#[test]
fn a_technique_is_beyond_only_when_nothing_the_candidate_could_see_says_it() {
    assert_eq!(
        technique_terms_beyond("Would a hash map of seen values help?", "any clue"),
        vec!["hash"]
    );
    // The candidate said it first, under another of its names.
    assert!(
        technique_terms_beyond(
            "So how does your hashmap handle duplicates?",
            "I would use a hash map from value to index"
        )
        .is_empty()
    );
    assert!(technique_terms_beyond("What sort of ordering would help here?", "").is_empty());
    assert!(
        technique_terms_beyond("What happens if the client tries again?", "").is_empty(),
        "tries is a verb, not a trie"
    );
    assert_eq!(
        technique_terms_beyond("Would a trie of the words help?", ""),
        vec!["trie"]
    );
    // The longest phrase names the technique: a priority queue is the heap.
    assert!(technique_terms_beyond("Use a priority queue for it.", "I'd keep a heap").is_empty());
    assert_eq!(
        technique_terms_beyond("Use a priority queue for it.", "any clue"),
        vec!["priority queue"]
    );

    // At the start of a reply too, where the whole phrase is blanked from the
    // first word on.
    assert_eq!(
        technique_terms_beyond("Priority queue, then.", "any clue"),
        vec!["priority queue"]
    );
}

#[test]
fn a_repeat_is_most_of_a_recent_turn_said_again() {
    // Five content words: explain, loop, scanning, space, usage.
    let earlier = "Explain the space usage of your scanning loop.";
    // A word that only says it again adds nothing.
    assert!(repeats_itself(
        "Explain the space usage of your scanning loop again.",
        &jim_only(&[earlier])
    ));
    // Four of five shared is the threshold; four of six is under it.
    assert!(repeats_itself(
        "Explain the space usage of your loop.",
        &jim_only(&[earlier])
    ));
    assert!(!repeats_itself(
        "Explain the time usage of your scanning loop.",
        &jim_only(&[earlier])
    ));
    // Spoken words count toward the floor, so a short question repeats too.
    let short = "How will you handle duplicates?";
    assert!(repeats_itself(short, &jim_only(&[short])));
    assert!(!repeats_itself("Go ahead.", &jim_only(&["Go ahead."])));
    // Only the six most recent turns count.
    let mut turns = vec![earlier];
    turns.extend(["Okay.", "Sure.", "Go on.", "Right.", "Mm-hm."]);
    assert!(repeats_itself(earlier, &jim_only(&turns)));
    turns.push("Keep going.");
    assert!(!repeats_itself(earlier, &jim_only(&turns)));
}

#[test]
fn a_narrower_probe_is_not_a_repeat_or_a_reask() {
    let question = "How does recursion depth affect stack space on a tree?";
    let narrower = "How does recursion depth affect stack space on a skewed tree?";
    let answer = "I think it depends on the shape of the tree somehow, maybe.";
    assert!(!repeats_itself(narrower, &[(question, answer)]));
    assert!(!reasks_answered(narrower, &[(question, answer)]));
    assert!(repeats_itself(question, &[(question, answer)]));
    // A lead-in or an acknowledgment adds nothing to narrow with.
    let scanning = "Explain the space usage of your scanning loop.";
    assert!(repeats_itself(
        "Great, explain the space usage of your scanning loop.",
        &jim_only(&[scanning])
    ));
}

#[test]
fn asks_are_counted_by_clause_not_by_question_mark() {
    assert_eq!(
        count_asks("What's the edge case, and what's the complexity?"),
        2
    );
    assert_eq!(
        count_asks("What is the time complexity and what is the space complexity?"),
        2
    );
    assert_eq!(count_asks("What are the time and space costs?"), 1);
    assert_eq!(
        count_asks("Which input is sorted and has no duplicates?"),
        1
    );
    assert_eq!(count_asks("Which input is sorted and is a palindrome?"), 1);
    assert_eq!(
        count_asks("Which implementation is sorted and has a stable order?"),
        1
    );
    assert_eq!(count_asks("What is the bound and can you improve it?"), 2);
    assert_eq!(count_asks("What happens and why?"), 1);
    assert_eq!(
        count_asks("What breaks on empty input and what does it return?"),
        2
    );
    assert_eq!(count_asks("Explain how and why it works."), 1);
    assert_eq!(
        count_asks("What does the loop do and what terminates it?"),
        2
    );
    assert_eq!(
        count_asks("Would you like to walk through an example, or are you ready to test it?"),
        1
    );
    assert_eq!(count_asks("What is the bound, or can you improve it?"), 2);
    assert_eq!(
        count_asks(
            "How would your code handle the example, where the input is [3, 3] and the target is 6?"
        ),
        1
    );
    assert_eq!(count_asks("How does it work, where does it fail?"), 2);
    // Neither rule swallows a real second ask.
    assert_eq!(
        count_asks(
            "What is the time bound? We can discuss space later, or can you give that bound now?"
        ),
        2
    );
    assert_eq!(
        count_asks("Does the queue ever overflow, or can a reader also see stale data?"),
        2
    );
    assert_eq!(
        count_asks("How much memory do you allocate, when exactly do you release it?"),
        2
    );
    assert_eq!(count_asks("How does it work, where else does it fail?"), 2);
    assert_eq!(
        count_asks("I can show you how to do it, or would you like something else?"),
        1
    );
    assert_eq!(
        count_asks(
            "Does it handle inputs like these, or can you give me the space complexity too?"
        ),
        2
    );
    assert_eq!(
        count_asks("How large is the buffer, where in memory is it allocated?"),
        2
    );
    assert_eq!(
        count_asks(
            "Can you trace execution to the breakpoint, where it is safe to inspect the buffer?"
        ),
        1
    );
    assert_eq!(
        count_asks("Would you like to run it now, or - well - would you rather move on?"),
        1
    );
    assert_eq!(
        count_asks("When you know the format and how to parse it, what do you validate first?"),
        1
    );
    assert_eq!(
        count_asks(
            "Can you explain the difference between what the test expects and what the function returns?"
        ),
        1
    );
    assert_eq!(count_asks("Good. Tell me the complexity."), 1);
    assert_eq!(
        count_asks("Okay, so what if the list is empty? How does your loop handle it?"),
        2
    );
    assert_eq!(
        count_asks("If the list is empty, what do you return? How much space do you need?"),
        2
    );
    assert_eq!(count_asks("If the list is empty, return zero."), 0);
    assert_eq!(
        count_asks("When the list is empty, what do you return?"),
        1,
        "a condition and its ask are one ask"
    );
    assert_eq!(count_asks("Sounds good, go ahead and code it up."), 0);
    assert_eq!(count_asks("Take your time and walk me through it."), 0);
    assert_eq!(count_asks("Walk me through it with the first example."), 1);
    // An acknowledgment before the ask does not hide it.
    assert_eq!(
        count_asks("Thanks, what's the edge case, and what's the complexity?"),
        2
    );
    // "When" opens a question as well as a condition.
    assert_eq!(
        count_asks("When does the loop stop, and what does it return?"),
        2
    );
}

#[test]
fn a_reask_needs_an_earlier_question_that_was_answered() {
    // Four content words: complexity, loop, space, time.
    let question = "What is the time and space complexity of the loop?";
    // Eight words is an answer; seven is not.
    let eight = "It is linear time and constant extra space";
    let seven = "It is linear time and constant space";
    // Three shared of five combined is the threshold; two of five is under it.
    let three_of_five = "What is the extra space complexity of the loop?";
    let two_of_five = "What is the space complexity of the parser?";
    assert!(reasks_answered(three_of_five, &[(question, eight)]));
    assert!(!reasks_answered(three_of_five, &[(question, seven)]));
    assert!(!reasks_answered(two_of_five, &[(question, eight)]));
    assert!(!reasks_answered(
        "What happens with an empty input?",
        &[(question, eight)]
    ));
    // The condition stays part of the ask, so a different one is a new ask.
    let empty = "If the input is empty, what does your function return?";
    let answer = "It returns an empty list right away before the loop starts";
    assert!(reasks_answered(empty, &[(empty, answer)]));
    assert!(!reasks_answered(
        "If the input has duplicate values, what does your function return?",
        &[(empty, answer)]
    ));
    // Asking to hear a question again does not answer it.
    assert!(!reasks_answered(
        question,
        &[(
            question,
            "Sorry, could you repeat that? I did not catch it."
        )]
    ));
}

/// A term is used only when all its words are, in order, the last one
/// inflected or not.
#[test]
fn a_term_is_used_only_by_all_its_words() {
    assert!(super::uses_term(
        "We tried binary searching it.",
        "binary search"
    ));
    assert!(!super::uses_term(
        "We tried a binary tree.",
        "binary search"
    ));
    assert!(!super::uses_term(
        "We tried a linear search.",
        "binary search"
    ));
    // A term ending in "e" takes a bare "d", and no other ending.
    assert!(super::uses_term("We memoized it.", "memoize"));
    assert!(!super::uses_term("Ask the user.", "use"));
}

#[test]
fn a_turn_said_again_on_request_is_not_a_repeat() {
    let question = "How will you handle duplicates in the input?";
    assert!(!repeats_itself(
        question,
        &[(question, "Sorry, could you repeat that?")]
    ));
    assert!(!repeats_itself(
        question,
        &[(question, "I didn't catch that, say it again?")]
    ));
    // An answer that says "repeat" about the data asks to hear nothing again.
    let answer = "The values can repeat, so I keep a count of each one I see.";
    assert!(repeats_itself(question, &[(question, answer)]));
    assert!(reasks_answered(question, &[(question, answer)]));
    // Only the turn the candidate asked to hear again.
    assert!(repeats_itself(
        question,
        &[
            (question, "I would skip them."),
            ("Go on.", "Could you repeat that?")
        ]
    ));
}

#[test]
fn a_statement_opener_asks_only_in_a_question() {
    assert_eq!(
        count_asks("When you're ready, go ahead. What do you get?"),
        1
    );
    assert_eq!(
        count_asks("Have a look at the second example. What do you get?"),
        1
    );
    assert_eq!(count_asks("When does the loop stop?"), 1);
    assert_eq!(
        count_asks("Do the same for the right half. What does it cost?"),
        1
    );
    assert_eq!(count_asks("Do you see why?"), 1);
}

#[test]
fn a_question_that_opens_with_when_is_not_a_condition() {
    assert_eq!(count_asks("When does it stop, what does it return?"), 2);
    assert_eq!(count_asks("When the list is empty, what do you return?"), 1);

    // A yes-or-no question offered as a choice is one ask; one that is not
    // offered stays two.
    assert_eq!(
        count_asks("Would you sort it first, or does the order not matter?"),
        2
    );
}

#[test]
fn a_technique_ending_in_e_is_matched_in_its_d_form() {
    assert_eq!(
        technique_terms_beyond("You could keep it memoized.", ""),
        vec!["memoize"]
    );
    assert!(technique_terms_beyond("The client tried again.", "").is_empty());
    assert_eq!(
        technique_terms_beyond("Try memoizing the results.", ""),
        vec!["memoize"]
    );
}

fn monitored(lines: &[&str]) -> crate::agent::RuntimeState {
    crate::agent::RuntimeState {
        transcript: lines.iter().map(|line| (*line).to_string()).collect(),
        ..crate::agent::RuntimeState::default()
    }
}

/// A state with `minutes` left on the clock of a coding-only interview.
fn with_minutes_left(lines: &[&str], minutes: u32) -> crate::agent::RuntimeState {
    crate::agent::RuntimeState {
        interview_loop: crate::agent::InterviewLoop::CodingOnly,
        coding_minutes: minutes,
        behavioral_minutes: 0,
        ..monitored(lines)
    }
}

/// `line` as heard: its audio queued until `until`.
fn heard(state: &mut crate::agent::RuntimeState, line: usize, until: std::time::Instant) {
    state.interviewer_delivery.transcript(line);
    state.interviewer_delivery.audio(until);
    state.interviewer_delivery.complete();
}

#[test]
fn a_time_remaining_off_the_clock_is_flagged_and_a_duration_is_not() {
    let wrong = with_minutes_left(&["Interviewer: You have about five minutes left."], 12);
    assert_eq!(check_turn(&wrong, 0), vec![MonitorFlag::WrongMinutes]);
    // The one-minute tolerance, at its edge on both sides.
    for (said, flagged) in [
        ("eleven", false),
        ("thirteen", false),
        ("ten", true),
        ("fourteen", true),
    ] {
        let line = format!("Interviewer: You have about {said} minutes left.");
        let state = with_minutes_left(&[line.as_str()], 12);
        assert_eq!(
            check_turn(&state, 0).is_empty(),
            !flagged,
            "{said} against 12"
        );
    }
    let right = with_minutes_left(&["Interviewer: You have about twelve minutes left."], 12);
    assert!(
        check_turn(&right, 0).is_empty(),
        "within a minute of the clock"
    );
    let duration = with_minutes_left(
        &["Interviewer: You have five minutes of CPU time per job, so what would you cache?"],
        12,
    );
    assert!(
        check_turn(&duration, 0).is_empty(),
        "a duration is not a countdown"
    );
    let elsewhere = with_minutes_left(
        &["Interviewer: You have five minutes of CPU time per job. Try the left subtree."],
        12,
    );
    assert!(
        check_turn(&elsewhere, 0).is_empty(),
        "a countdown word in another sentence"
    );
    for line in [
        "Interviewer: You have five minutes of CPU time per job, so what is left in the queue?",
        "Interviewer: The build took five minutes, remaining jobs took ten.",
        "Interviewer: You have five minutes per job and twelve minutes left.",
        "Interviewer: You have 5:30 per job and twelve minutes left.",
    ] {
        let state = with_minutes_left(&[line], 12);
        assert!(
            !check_turn(&state, 0).contains(&MonitorFlag::WrongMinutes),
            "{line}"
        );
    }
    for line in [
        "Interviewer: The time remaining is about five minutes.",
        "Interviewer: One minute remains.",
        "Interviewer: Twelve minutes left and ninety seconds remaining.",
    ] {
        let state = with_minutes_left(&[line], 12);
        assert!(
            check_turn(&state, 0).contains(&MonitorFlag::WrongMinutes),
            "{line}"
        );
    }
    let tens = with_minutes_left(&["Interviewer: You have sixty-five minutes left."], 65);
    assert!(
        check_turn(&tens, 0).is_empty(),
        "sixty-five is sixty-five, not five"
    );
}

#[test]
fn a_goodbye_with_time_left_in_a_coding_only_interview_closes_early() {
    let goodbye = "Interviewer: Great work, that's all for today. Good luck!";
    let mut state = with_minutes_left(&[goodbye], 20);
    assert_eq!(check_turn(&state, 0), vec![MonitorFlag::EarlyClose]);
    state.coding_minutes = 3;
    assert!(check_turn(&state, 0).is_empty(), "the clock is nearly out");
    state.coding_minutes = 20;
    state.ended = true;
    assert!(
        check_turn(&state, 0).is_empty(),
        "the farewell after the session ended was asked for"
    );
    state.ended = false;
    state.interview_loop = crate::agent::InterviewLoop::CodingBehavioral;
    assert!(
        check_turn(&state, 0).is_empty(),
        "closing the coding round of a two-round interview is not closing early"
    );
    let practice = with_minutes_left(
        &[
            "Interviewer: You still have time to practice before your next interview. Thanks for your time.",
        ],
        20,
    );
    assert_eq!(
        check_turn(&practice, 0),
        vec![MonitorFlag::EarlyClose],
        "a take-back word in another sentence"
    );
    let coaching = with_minutes_left(
        &["Interviewer: Good luck debugging that. What would you try first?"],
        20,
    );
    assert!(
        check_turn(&coaching, 0).is_empty(),
        "a turn that asks is no goodbye"
    );
    for closing in [
        "Interviewer: This is the end of the interview.",
        "Interviewer: That is the end of the interview.",
        "Interviewer: We have reached the end of the interview.",
        "Interviewer: Let us end the interview here.",
        "Interviewer: Let's end the interview here.",
        "Interviewer: No need, let's end the interview here.",
    ] {
        let state = with_minutes_left(&[closing], 20);
        assert_eq!(check_turn(&state, 0), vec![MonitorFlag::EarlyClose]);
    }
    for coaching in [
        "Interviewer: We can discuss that at the end of the interview.",
        "Interviewer: You can end the interview with the red button.",
        "Interviewer: Let's end the interview after we discuss complexity.",
        "Interviewer: Once you have finished testing, we'll end the interview.",
        "Interviewer: I will tell you when we've reached the end of the interview.",
        "Interviewer: This isn't the end of the interview. We still have time.",
        "Interviewer: We don't need to end the interview yet. Keep going.",
        "Interviewer: Thanks for your time so far; we still have time for one more case.",
        "Interviewer: Here is the problem. Take your time, and good luck.",
        "Interviewer: That's all correct.",
        "Interviewer: Let's wrap up this loop and test it.",
    ] {
        let state = with_minutes_left(&[coaching], 20);
        assert!(check_turn(&state, 0).is_empty(), "{coaching}");
    }
    let comma = with_minutes_left(
        &["Interviewer: Good luck debugging, what would you try?"],
        20,
    );
    assert!(
        check_turn(&comma, 0).is_empty(),
        "a question after a comma asks too"
    );
}

#[test]
fn a_narrower_probe_or_a_retried_cut_question_is_not_a_repeat() {
    let state = monitored(&[
        "Interviewer: What does the lookup cost on a tree?",
        "Candidate: It depends on the height, so it is the height of the tree in the worst case.",
        "Interviewer: What does the lookup cost on a skewed tree?",
    ]);
    assert!(check_turn(&state, 2).is_empty());
    assert!(
        check_turn(&state, 1).is_empty(),
        "a candidate line is not checked"
    );
    let mut again = monitored(&[
        "Interviewer: What does the lookup cost on a tree?",
        "Candidate: It depends on the height, so it is the height of the tree in the worst case.",
        "Interviewer: Okay. What does the lookup cost on a tree?",
    ]);
    assert_eq!(check_turn(&again, 2), vec![MonitorFlag::Repeat]);
    again.interviewer_delivery.uncertain.insert(0);
    assert!(
        check_turn(&again, 2).is_empty(),
        "a question cut before it was heard was never asked"
    );
}

#[test]
fn a_flag_is_kept_only_once_the_line_has_played() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_secs(5);
    let mut state = monitored(&["Interviewer: What is the cost? And what is the memory?"]);
    heard(&mut state, 0, later);
    assert!(observe(&mut state, &[], now).is_empty(), "still playing");
    assert!(state.turn_monitor.flags.is_empty());
    let after = later + std::time::Duration::from_millis(1);
    assert_eq!(
        observe(&mut state, &[], after),
        vec![(0, vec![MonitorFlag::SeveralAsks])]
    );
    assert_eq!(
        state.turn_monitor.flags.get(&0),
        Some(&vec![MonitorFlag::SeveralAsks])
    );
    assert!(
        observe(&mut state, &[], after).is_empty(),
        "a line is checked once"
    );
}

#[test]
fn played_lines_still_count_when_later_audio_arrives_before_observation() {
    let now = std::time::Instant::now();
    let asks = "Interviewer: What does the lookup cost? How much memory does the lookup use?";
    let mut state = monitored(&[asks, asks]);
    heard(&mut state, 0, now);
    let later = now + std::time::Duration::from_secs(5);
    state.interviewer_delivery.audio(now);
    state.interviewer_delivery.transcript(1);
    state.interviewer_delivery.audio(later);
    state.interviewer_delivery.complete();

    assert_eq!(
        observe(&mut state, &[], now),
        vec![(0, vec![MonitorFlag::SeveralAsks])]
    );
    assert_eq!(
        observe(&mut state, &[], later),
        vec![(1, vec![MonitorFlag::Repeat, MonitorFlag::SeveralAsks])]
    );
}

#[test]
fn audio_queued_after_a_line_is_checked_extends_its_playout() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_secs(5);
    let asks = "Interviewer: What does the lookup cost? How much memory does the lookup use?";
    let mut state = monitored(&[asks]);
    state.interviewer_delivery.transcript(0);
    state
        .interviewer_delivery
        .audio(now + std::time::Duration::from_secs(1));
    assert!(observe(&mut state, &[], now).is_empty());
    state.interviewer_delivery.audio(later);
    state.interviewer_delivery.complete();

    let just_after = now + std::time::Duration::from_secs(2);
    assert!(observe(&mut state, &[], just_after).is_empty());
    assert_eq!(
        observe(&mut state, &[], later),
        vec![(0, vec![MonitorFlag::SeveralAsks])]
    );
    assert!(state.interviewer_delivery.unobserved_audio.is_empty());
}

/// A checked line nothing waits on drops audio queued after its check, and a
/// cut drops the deadlines of the lines it marks, so neither is kept for the
/// rest of the interview; an open line keeps its own.
#[test]
fn audio_deadlines_are_not_kept_for_lines_nothing_reads() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_secs(5);
    let plain = "Interviewer: What does the lookup cost?";
    let mut state = monitored(&[plain, plain]);
    state.interviewer_delivery.transcript(0);
    state.interviewer_delivery.audio(now);
    assert!(observe(&mut state, &[1], now).is_empty());
    state.interviewer_delivery.audio(later);
    state.interviewer_delivery.transcript(1);
    state.interviewer_delivery.audio(later);
    assert!(observe(&mut state, &[1], now).is_empty());
    let kept = state.interviewer_delivery.unobserved_audio.keys().copied();
    assert_eq!(
        kept.collect::<Vec<_>>(),
        [1],
        "the unflagged line 0 is dropped"
    );

    state
        .interviewer_delivery
        .cancel(crate::agent::DeliveryCut::Playout, now);
    assert!(
        state.interviewer_delivery.unobserved_audio.is_empty(),
        "a cut drops line 1"
    );
    assert!(observe(&mut state, &[], later).is_empty());
}

#[test]
fn a_line_never_heard_is_never_flagged() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_secs(5);
    let asks = "Interviewer: What is the cost? And what is the memory?";

    let mut cancelled = monitored(&[asks]);
    heard(&mut cancelled, 0, later);
    assert!(observe(&mut cancelled, &[], now).is_empty());
    cancelled
        .interviewer_delivery
        .cancel(crate::agent::DeliveryCut::Playout, now);
    assert!(
        observe(
            &mut cancelled,
            &[],
            later + std::time::Duration::from_secs(1)
        )
        .is_empty()
    );
    assert!(
        cancelled.turn_monitor.flags.is_empty(),
        "cut while it was queued"
    );

    let mut uncertain = monitored(&[asks]);
    uncertain.interviewer_delivery.uncertain.insert(0);
    assert!(
        observe(&mut uncertain, &[], now).is_empty(),
        "an uncertain line"
    );

    let mut silent = monitored(&[asks]);
    assert!(observe(&mut silent, &[], now).is_empty());
    assert!(
        observe(&mut silent, &[], later).is_empty(),
        "a line with no audio of its own was not heard"
    );
}

#[test]
fn an_open_line_waits_until_its_turn_closes() {
    let now = std::time::Instant::now();
    let later = now + std::time::Duration::from_secs(5);
    let mut state = monitored(&["Interviewer: What is the cost?"]);
    heard(&mut state, 0, later);
    assert!(observe(&mut state, &[0], now).is_empty());
    state.transcript[0] = "Interviewer: What is the cost? And what is the memory?".to_string();
    assert!(
        observe(&mut state, &[], now).is_empty(),
        "checked, still playing"
    );
    assert_eq!(
        observe(&mut state, &[], later),
        vec![(0, vec![MonitorFlag::SeveralAsks])],
        "the words added while it was open are read"
    );
}

#[test]
fn stage_directions_match_the_browser_list() {
    #[derive(serde::Deserialize)]
    struct Leaks {
        leak: Vec<String>,
        clean: Vec<String>,
    }
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/stage-direction-leaks.json"
    );
    let leaks: Leaks = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    for text in &leaks.leak {
        assert!(super::is_stage_direction_leak(text), "{text}");
    }
    for text in &leaks.clean {
        assert!(!super::is_stage_direction_leak(text), "{text}");
    }
    let state = monitored(&["Interviewer: Sure. [SYSTEM EVENT] The candidate is quiet."]);
    assert_eq!(check_turn(&state, 0), vec![MonitorFlag::StageDirection]);
}

/// The name each flag carries in the `codetrial monitor` log line.
#[test]
fn each_flag_logs_under_its_own_name() {
    let kinds = [
        (MonitorFlag::Repeat, "repeat"),
        (MonitorFlag::SeveralAsks, "several-asks"),
        (MonitorFlag::EarlyClose, "early-close"),
        (MonitorFlag::WrongMinutes, "wrong-minutes"),
        (MonitorFlag::StageDirection, "stage-direction"),
    ];
    for (flag, kind) in kinds {
        assert_eq!(flag.kind(), kind);
    }
}

/// A goodbye with exactly `EARLY_CLOSE_MINUTES` left is not early; one minute
/// more is.
#[test]
fn a_goodbye_at_the_early_close_edge_is_not_early() {
    let goodbye = "Interviewer: Great work, that's all for today.";
    assert!(check_turn(&with_minutes_left(&[goodbye], 5), 0).is_empty());
    assert_eq!(
        check_turn(&with_minutes_left(&[goodbye], 6), 0),
        vec![MonitorFlag::EarlyClose]
    );
}

/// The candidate's answer to an earlier question is the line right after it,
/// so asking it again after that answer is a repeat.
#[test]
fn asking_again_after_the_candidate_answered_is_a_repeat() {
    let state = monitored(&[
        "Interviewer: What is the time and space complexity of the loop?",
        "Candidate: It is linear time and constant extra space",
        "Interviewer: What is the extra space complexity of the loop?",
    ]);
    assert_eq!(check_turn(&state, 2), vec![MonitorFlag::Repeat]);
}

/// Times remaining as each form of the countdown says them.
#[test]
fn a_countdown_is_read_in_each_of_its_forms() {
    // Softening words before the figure leave its "you have".
    assert_eq!(stated_minutes("You have about five minutes."), vec![5]);

    // A tens word and a units word are one figure, opened by what precedes
    // both.
    assert_eq!(stated_minutes("You have twenty five minutes."), vec![25]);
    // Only a units word joins a tens word, and only a round tens word joins.
    assert_eq!(
        stated_minutes("Of the twenty, ten minutes remain."),
        vec![10]
    );
    assert_eq!(stated_minutes("On test 21, five minutes left."), vec![5]);
    // Seconds are counted as whole minutes.
    assert_eq!(stated_minutes("You have ninety seconds left."), vec![1]);
    // Seconds far from a minutes figure are a reading of their own.
    assert_eq!(
        stated_minutes(
            "You have five minutes left on part one and ninety seconds left on part two."
        ),
        vec![5, 1]
    );
    // A clock reading has seconds under sixty.
    assert!(stated_minutes("4:60 to go.").is_empty());
    assert_eq!(stated_minutes("4:59 to go."), vec![4]);
    // A unit right after the minutes is no "and thirty seconds" reading.
    assert_eq!(
        stated_minutes("You have five minutes, seconds per test included."),
        vec![5]
    );
    // A duration with no countdown word on either side is no reading.
    assert!(stated_minutes("That build took five minutes, then a test.").is_empty());
}
