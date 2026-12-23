//! The `tests` module of `src/agent/turn_monitor.rs`: each rule against the
//! replies it must tell apart, and each threshold at its edge.

use super::{
    MonitorFlag, asks_about_size, asks_for_bound, check_turn, count_asks, observe, reasks_answered,
    repeats_itself, stated_figures, stated_minutes, states_limit, technique_terms_beyond,
    vague_bound, volunteers_limit,
};
use crate::agent::get_problem;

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

#[test]
fn asking_about_size_is_told_from_other_questions() {
    assert!(asks_about_size("How large can the list get?"));
    assert!(asks_about_size("How long can the string be?"));
    assert!(asks_about_size("Could there be 5,000 adjustments?"));
    assert!(!asks_about_size("Is line 3 off by one?"));
    assert!(!asks_about_size("I think line 3 is off by one."));
    assert!(asks_about_size("How many transactions could there be?"));
    assert!(!asks_about_size("How long do we have?"));
    assert!(
        !asks_about_size("I'll iterate over the range."),
        "range alone does not switch the volunteered-limit check off"
    );
    // A figure of exactly 100 guessed in a question is a size question.
    assert!(asks_about_size("Could there be 100 of them?"));
    assert!(!asks_about_size("Could there be 99 of them?"));
    assert!(asks_for_bound("What range can the number be in?"));
    assert!(!asks_for_bound("I'll iterate over the range."));
}

#[test]
fn figures_are_read_as_signed_numbers_in_writing_and_speech() {
    assert_eq!(stated_figures("1 <= s.length <= 10^4"), vec![1, 10_000]);
    assert_eq!(
        stated_figures("1 <= nums.length <= 3 * 10^4"),
        vec![1, 30_000]
    );
    assert_eq!(
        stated_figures("-2^31 <= x <= 2^31 - 1"),
        vec![-2_147_483_648, 2_147_483_647]
    );

    // Reading resumes right after the `- 1`, so a figure that follows it is
    // still read.
    assert_eq!(stated_figures("x is 2^31 - 1 or 7"), vec![2_147_483_647, 7]);
    assert_eq!(stated_figures("Up to 10,000."), vec![10_000]);
    assert_eq!(stated_figures("At most 10^9."), vec![1_000_000_000]);
    assert_eq!(stated_figures("Up to 10^20."), vec![i64::MAX]);
    assert_eq!(
        stated_figures("3 times 10 to the fourth, or negative 10 to the ninth"),
        vec![30_000, -1_000_000_000]
    );
    assert!(stated_figures("12.5 denominations").is_empty());
    assert_eq!(stated_figures("2-10,000 elements"), vec![2, 10_000]);
    assert_eq!(stated_figures("12k denominations"), vec![12_000]);
    assert_eq!(stated_figures("the 4th one"), vec![4]);
    assert!(stated_figures("a 3x speedup").is_empty());

    // A product with a power is a power, so its `- 1` belongs to it; after a
    // plain number the `- 1` is a range end.
    assert_eq!(stated_figures("3 * 10^4 - 1"), vec![29_999]);
    assert_eq!(stated_figures("scores 0-1"), vec![0, 1]);
    assert_eq!(stated_figures("10^4 - 2"), vec![10_000, 2]);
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

/// The range each way the bank writes a constraint sets, as low, subject and
/// high.
#[test]
fn a_constraint_line_reads_as_the_range_it_sets() {
    let read = |line: &str| {
        super::bound(line).map(|bound| (bound.low, bound.subject.join(" "), bound.high))
    };
    let range = |low, subject: &str, high| Some((low, subject.to_string(), high));
    assert_eq!(read("1 <= k"), range(Some(1), "k", None));
    assert_eq!(read("k <= 100"), range(None, "k", Some(100)));
    assert_eq!(read("k == 9"), range(Some(9), "k", Some(9)));
    assert_eq!(read("x == 0.5"), None);
    assert_eq!(
        read("At most 3 * 10^4 calls"),
        range(None, "calls", Some(30_000))
    );
    assert_eq!(
        read("Values lie in the range 1 to 3999"),
        range(Some(1), "lie range values", Some(3999))
    );
    // One figure with no "at most" sets no range, nor two figures with one.
    assert_eq!(read("Exactly 500 calls"), None);
    assert_eq!(read("At most 2 calls per 100 ms"), None);
}

/// The same reply is a volunteered limit or an answer by what the candidate
/// asked, and by nothing else.
#[test]
fn one_reply_flips_on_whether_the_bound_was_asked() {
    let problem = get_problem(Some("two-sum"));
    let reply = "There are at most 10,000 numbers.";
    assert_eq!(
        volunteers_limit(problem, "I'll keep a map of what I've seen.", reply),
        Some(10_000),
        "nobody asked"
    );
    // A range question the narrower size reading would miss.
    assert_eq!(
        volunteers_limit(problem, "What range can the values take?", reply),
        None,
        "the candidate asked"
    );
}

#[test]
fn a_volunteered_limit_is_a_stated_figure_of_at_least_100() {
    let problem = get_problem(Some("two-sum"));
    assert_eq!(
        states_limit(problem, "There are at most 10,000 numbers."),
        Some(10_000)
    );
    assert_eq!(
        states_limit(problem, "Values go to 10 to the ninth."),
        Some(1_000_000_000)
    );
    assert_eq!(states_limit(problem, "There are at least 2 numbers."), None);
    let three_sum = get_problem(Some("3sum"));
    assert_eq!(
        states_limit(three_sum, "Up to 3,000 adjustments."),
        Some(3000)
    );
    assert_eq!(
        states_limit(three_sum, "Each one is at most 10 to the fifth."),
        Some(100_000)
    );
    assert_eq!(states_limit(three_sum, "Could be a handful or zero."), None);
    assert_eq!(
        states_limit(get_problem(Some("coin-change")), "Up to 2,147,483,647."),
        Some(2_147_483_647),
        "a limit written as 2^31 - 1 is also its value"
    );
    // The floor is inclusive, in either sign.
    let small = get_problem(Some("remove-duplicates-from-sorted-array"));
    assert_eq!(states_limit(small, "Values are at least -100."), Some(-100));
    assert_eq!(states_limit(small, "Values are at most 100."), Some(100));
}

#[test]
fn a_bound_is_vague_unless_the_reply_states_the_end_asked_for() {
    let problem = get_problem(Some("valid-parentheses"));
    let asked = "How long can the string be? What's the maximum length?";
    assert!(!vague_bound(problem, asked, "Up to 10,000 characters."));
    assert!(!vague_bound(
        problem,
        asked,
        "At most 10 to the fourth characters."
    ));
    assert!(vague_bound(problem, asked, "It can be quite large."));
    assert!(vague_bound(problem, asked, "Somewhere around 1 to 39.99."));
    assert!(vague_bound(problem, asked, "Roughly 10,000."));
    assert!(!vague_bound(problem, "I'll use a stack.", "Sounds good."));

    // Only the bound question asks for a figure: the "what" of another sentence
    // does not turn a yes-or-no question into one.
    assert!(!vague_bound(
        problem,
        "What should I return for an empty input? Is the length always even?",
        "No, it can be odd."
    ));

    // The parameter asked about, not another that shares a word with it.
    let two_sum = get_problem(Some("two-sum"));
    let length = "What is the maximum length of nums?";
    assert!(!vague_bound(two_sum, length, "Up to 10,000 numbers."));
    assert!(vague_bound(two_sum, length, "Up to 1,000,000,000."));
    assert!(!vague_bound(
        two_sum,
        "What is the maximum target?",
        "It can be as large as 10^9."
    ));
    // The end asked about, with its sign.
    assert!(!vague_bound(
        two_sum,
        "What is the minimum length of nums?",
        "At least 2."
    ));
    let palindrome = get_problem(Some("palindrome-number"));
    let largest = "What is the maximum x?";
    assert!(!vague_bound(palindrome, largest, "Up to 2,147,483,647."));
    assert!(vague_bound(palindrome, largest, "Up to 2,147,483,648."));
    // Both ends, when both are asked for.
    let both = "What are the minimum and maximum lengths of nums?";
    assert!(!vague_bound(two_sum, both, "From 2-10,000 elements."));
    assert!(vague_bound(two_sum, both, "At least 2."));
    // A parameter named `s` is not the "s" of "what's".
    let subsequence = get_problem(Some("is-subsequence"));
    let of_s = "What's the maximum length of s?";
    assert!(!vague_bound(subsequence, of_s, "Up to 100."));
    assert!(vague_bound(subsequence, of_s, "Up to 10,000."));
    // A quoted name is a name, not the tail of a contraction.
    assert!(vague_bound(
        subsequence,
        "What's the maximum length of 's'?",
        "Up to 10,000."
    ));
    // A hedge counts only where it qualifies a figure.
    assert!(vague_bound(problem, asked, "About 10,000 characters."));
    assert!(!vague_bound(
        problem,
        asked,
        "At most 10,000 characters. How would you work around that?"
    ));
    // A yes-or-no question owes no figure.
    assert!(!vague_bound(
        get_problem(Some("isomorphic-strings")),
        "Are the two strings always the same length?",
        "Yes. They always have the same length."
    ));
    // The bank's other ways of writing a bound.
    assert!(!vague_bound(
        get_problem(Some("valid-sudoku")),
        "What is the board length?",
        "9"
    ));
    assert!(!vague_bound(
        get_problem(Some("roman-to-integer")),
        "What is the maximum numeral value?",
        "3999"
    ));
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
fn a_sentence_naming_a_size_asks_for_it_without_a_question_mark() {
    assert!(asks_for_bound("I'd like to know the input size."));
    assert!(asks_for_bound("I'm curious if there is a memory limit."));
    assert!(!asks_for_bound("I'll iterate over the range."));

    // A size named in passing still keeps a figure in reply from reading as
    // volunteered, but asks for no figure, so no reply to it is vague.
    assert!(asks_for_bound("Please share the constraints."));
    let problem = get_problem(Some("two-sum"));
    assert!(!vague_bound(
        problem,
        "I think I've covered the primary constraints well.",
        "Okay."
    ));
    assert!(!vague_bound(
        problem,
        "I already know the maximum length.",
        "Okay."
    ));
    assert!(vague_bound(
        problem,
        "Please share the maximum length.",
        "It can get quite large."
    ));
    assert!(vague_bound(
        problem,
        "Please explain the maximum length.",
        "It can get quite large."
    ));
    assert!(!vague_bound(
        problem,
        "Both arrays share the same range.",
        "Okay."
    ));
    assert!(!vague_bound(
        problem,
        "You can provide the minimum as the first argument.",
        "Okay."
    ));
    assert!(vague_bound(
        problem,
        "Please describe the maximum length.",
        "It can get quite large."
    ));
}

/// A question that spells out a test input is not a guess at the size, so a
/// reply to it is not answering a bound question.
#[test]
fn a_test_input_in_a_question_is_no_size_guess() {
    assert!(!asks_about_size(
        "What happens if the input is [100, 200, 300, 400] and the target is 700?"
    ));
    assert!(asks_about_size("Could there be 5,000 transactions?"));
    assert!(asks_about_size("Can nums[i] be as large as 1,000,000,000?"));
    assert!(asks_for_bound(
        "Can nums[i] be anywhere in [-1000000000, 1000000000]?"
    ));
    assert!(asks_for_bound(
        "Can nums[i] be anywhere in [-1,000,000,000, 1,000,000,000]?"
    ));
}

#[test]
fn least_or_most_alone_is_not_a_bound_question() {
    let problem = get_problem(Some("two-sum"));
    for line in [
        "Can you at least give me a hint?",
        "What's the most efficient approach?",
        "I'll iterate over the range. Is that okay?",
    ] {
        assert!(!asks_for_bound(line), "{line}");
        assert!(
            !vague_bound(problem, line, "What have you tried?"),
            "{line}"
        );
    }
    assert!(asks_for_bound("What is the minimum length of nums?"));
}

#[test]
fn an_end_that_is_not_a_figure_is_not_held_to_one() {
    // `1 <= k <= n`: the largest k is n, which is no figure to state.
    let problem = get_problem(Some("combinations"));
    assert!(!vague_bound(
        problem,
        "What's the maximum k?",
        "k is between 1 and n."
    ));
    assert!(vague_bound(
        problem,
        "What's the maximum n?",
        "It is small."
    ));
}

#[test]
fn a_hedge_qualifies_a_limit_not_any_number() {
    let problem = get_problem(Some("valid-parentheses"));
    let asked = "What's the maximum length?";
    assert!(!vague_bound(
        problem,
        asked,
        "Exactly 10,000. Think about 2 cases."
    ));
    assert!(vague_bound(problem, asked, "Roughly 10 to the fourth."));
}

#[test]
fn a_limit_one_under_a_power_of_two_is_also_that_power() {
    let problem = get_problem(Some("palindrome-number"));
    assert_eq!(
        states_limit(problem, "Values fit in 2^31."),
        Some(2_147_483_648)
    );
}

#[test]
fn a_confirmed_guess_states_its_figure_and_a_topic_is_no_hedge() {
    let two_sum = get_problem(Some("two-sum"));
    let guess = "Is the max length of nums 10,000?";
    assert!(!vague_bound(two_sum, guess, "Yes, that's right."));
    assert!(vague_bound(two_sum, guess, "Hmm, it could be."));
    assert!(vague_bound(
        two_sum,
        "Is the max length of nums 500?",
        "Yes."
    ));
    let length = "What is the maximum length of nums?";
    assert!(!vague_bound(
        two_sum,
        length,
        "Up to 10,000. Think about 2 cases."
    ));
    assert!(vague_bound(two_sum, length, "About 10,000."));
    // "What about" opens a new question; it hedges nothing.
    assert!(!vague_bound(
        two_sum,
        length,
        "Up to 10,000. What about 100,000 of them?"
    ));
}

#[test]
fn a_question_that_opens_with_when_is_not_a_condition() {
    assert_eq!(count_asks("When does it stop, what does it return?"), 2);
    assert_eq!(count_asks("When the list is empty, what do you return?"), 1);
}

#[test]
fn a_negative_figure_after_a_comma_keeps_its_sign() {
    assert_eq!(stated_figures("values like 3, -2"), vec![3, -2]);
    assert_eq!(stated_figures("from 2-10,000"), vec![2, 10_000]);
}

#[test]
fn to_the_is_a_power_only_after_ten_or_two() {
    assert_eq!(stated_figures("up to 10 to the fourth"), vec![10_000]);
    assert_eq!(stated_figures("2 to the 31st"), vec![2_147_483_648]);
    assert_eq!(stated_figures("set index 5 to the 10th value"), vec![5, 10]);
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

/// The closes the text model gives a coding-only interview that thank nobody:
/// it says nothing is left to ask, or hands the floor back before the end.
#[test]
fn a_close_without_thanks_or_with_a_closing_question_closes_early() {
    for goodbye in [
        "Interviewer: You've covered the core logic well. I don't have any further questions, so we can wrap up here.",
        "Interviewer: That covers everything I wanted to see, so we can wrap up here.",
        "Interviewer: We've covered the design and the extensions well, so we are all set.",
        "Interviewer: If you're comfortable with that, we're all set.",
        "Interviewer: We have covered quite a bit, and I have no further questions.",
        "Interviewer: I do not have any more questions for you.",
        "Interviewer: Thank you for your time today, and feel free to reach out if you have any questions about next steps.",
        "Interviewer: We're all set. Do you have any questions for me?",
        "Interviewer: Thanks for your time. Do you have any more questions?",
        "Interviewer: We have covered a lot today. Is there anything else you would like to discuss before we finish up?",
        "Interviewer: We have covered the main points well. Is there anything else you'd like to discuss, or are you happy to wrap up?",
        "Interviewer: Do you have any final questions for me?",
        "Interviewer: Do you have any final questions about the problem before we wrap up?",
        "Interviewer: I'm happy with where we are. Do you have any questions for me about the role or the team?",
        "Interviewer: Is there anything you would like to ask me before we finish?",
        "Interviewer: Since you feel good about your solution, we're all set. Great work today.",
        "Interviewer: I think we have covered the key areas. We are all set for today.",
        "Interviewer: Do you have any final questions for me about the role or the team?",
        "Interviewer: Is there anything else you'd like to discuss before we finish up, or are you all set?",
        "Interviewer: Do you have any questions for me before we wrap up the interview?",
        "Interviewer: We'll wrap up here, and the recruiter will be in touch after today.",
        "Interviewer: We'll wrap up here, and we'll email you once the panel has met.",
        "Interviewer: We're all set. Do you have any questions about the role or the team?",
        "Interviewer: We're all set. Let's call it a day.",
        "Interviewer: I don't have any more questions. Let's wrap up here.",
        "Interviewer: We can wrap up here. Let's say goodbye for today.",
        "Interviewer: We're all set. Thanks again, and best of luck as you start your job search.",
        "Interviewer: We're all set. You can start your job search.",
        "Interviewer: Thanks for your time. Do you have any questions before you go?",
        "Interviewer: Thanks for your time. Any questions for me before we say goodbye?",
        "Interviewer: Thank you for your time today. Do you have any questions for me before we wrap things up?",
        "Interviewer: Thanks for your time. What questions do you have for me?",
        "Interviewer: Thanks for your time. How about you, any questions for me?",
    ] {
        let state = with_minutes_left(&[goodbye], 20);
        assert!(
            check_turn(&state, 0).contains(&MonitorFlag::EarlyClose),
            "{goodbye}"
        );
    }
    for going_on in [
        "Interviewer: Before we wrap up, are there any edge cases you've considered?",
        "Interviewer: We can wrap up here, or look at one more case. What would you like to do?",
        "Interviewer: We can wrap up here, or look at one more case.",
        "Interviewer: Let's wrap up here with the brute force and move on to optimizing it.",
        "Interviewer: We don't need to wrap up here yet.",
        "Interviewer: We can wrap up here if you like, but we don't need to wrap up yet.",
        "Interviewer: We're all set to start coding.",
        "Interviewer: We're all set on the brute force; let's optimize it.",
        "Interviewer: We have a few minutes left if you'd like to explore larger inputs, or we can wrap up here.",
        "Interviewer: We're all set on the brute force. Is there anything else you'd like to add? How would you make it faster?",
        "Interviewer: We're all set. Is there anything else we should test?",
        "Interviewer: Thanks for your time. Do you have any questions for me, and what would you try?",
        "Interviewer: Any final questions about the problem before you start coding?",
        "Interviewer: Do you have any questions about the role of each pointer?",
        "Interviewer: Do you have any questions for me before you start?",
        "Interviewer: Is there anything else you would like to check first?",
        "Interviewer: Do you have any other questions about the approach or the problem?",
        "Interviewer: If you have no further questions, go ahead and start coding.",
        "Interviewer: I don't have any further questions about your approach, so go ahead and code it.",
        "Interviewer: Once that's done, we can finish up.",
        "Interviewer: You're all set to start coding.",
        "Interviewer: Great, we're all set. Go ahead and start coding whenever you're ready.",
        "Interviewer: Okay, we're all set. Let's start with the brute force.",
        "Interviewer: We're all set with the brute force, so let's look at optimizing it.",
        "Interviewer: We're all set for testing. Run your implementation against the edge cases.",
        "Interviewer: We're all set, so we can move on to testing.",
        "Interviewer: Once you've added that test, we can wrap up here.",
        "Interviewer: We can wrap up here after you've added that test.",
        "Interviewer: Either we test one more case, or we'll wrap up here.",
        "Interviewer: We can try another example, or we'll wrap up here.",
        "Interviewer: We can try another example, or we will wrap up here.",
        "Interviewer: We'll wrap up here, or try another example.",
        "Interviewer: We will wrap up here, or try another example.",
        "Interviewer: I have no further questions on the brute force; let's optimize it.",
        "Interviewer: I have no more questions for this part, so let's move on to testing.",
        "Interviewer: I don't have any more questions regarding the hash map version. Let's look at the two-pointer approach next.",
        "Interviewer: I have no more questions for this part.",
        "Interviewer: I don't have any more questions regarding the hash map version.",
        "Interviewer: Any questions before we wrap up this part and move on to testing?",
        "Interviewer: Do you have any questions before we finish the brute force?",
        "Interviewer: Do you have any final questions for me about the algorithm?",
        "Interviewer: Do you have any final questions on the algorithm?",
        "Interviewer: Any final questions before you start coding?",
        "Interviewer: Great, we're all set. Do you have any questions about the problem?",
        "Interviewer: We're all set. Any final questions about the problem?",
        "Interviewer: After you've added that test, we can wrap up here.",
        "Interviewer: We can wrap up here once you've added that test.",
        "Interviewer: Any final questions before we wrap up this part?",
        "Interviewer: Any final questions before you begin coding?",
        "Interviewer: We're all set. Any final questions before you begin coding?",
        "Interviewer: Great, we're all set. Let's begin.",
        "Interviewer: Okay, we're all set. Let's get started.",
        "Interviewer: Sounds good, we're all set. Feel free to start whenever you're ready.",
        "Interviewer: I don't have any further questions. Let's begin with the brute force.",
        "Interviewer: Okay, we're all set. Any questions before we move on to the implementation?",
        "Interviewer: I have no further questions. Anything else before we move on?",
        "Interviewer: We're all set. Any final questions before we wrap up this part?",
        "Interviewer: We're all set for today's problem. Take a moment to read it.",
        "Interviewer: We're all set for today's coding exercise.",
        "Interviewer: Do you have any final questions? If not, go ahead and start coding.",
        "Interviewer: Any final questions? Let's start coding.",
        "Interviewer: We're all set. You can start coding whenever you're ready.",
        "Interviewer: Thanks for your time. Do you have any questions for me, and how would you test it?",
        "Interviewer: We're all set. What questions do you have for me about the problem?",
        "Interviewer: We're all set. Do you have any questions for me about the problem?",
    ] {
        let state = with_minutes_left(&[going_on], 20);
        assert!(
            !check_turn(&state, 0).contains(&MonitorFlag::EarlyClose),
            "{going_on}"
        );
    }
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

/// A contraction's tail is no word, with either apostrophe.
#[test]
fn a_contraction_drops_its_tail() {
    for text in ["What's the max?", "What\u{2019}s the max?"] {
        assert_eq!(super::bare_words(text), ["what", "the", "max"], "{text}");
    }
}

#[test]
fn a_bound_question_needs_an_end_word_or_a_request() {
    assert!(asks_for_bound("What is the largest value?"));
    assert!(asks_for_bound("What is the smallest value?"));
    assert!(asks_for_bound("Please can you share the range."));

    // A yes-or-no question offered as a choice is one ask; one that is not
    // offered stays two.
    assert_eq!(
        count_asks("Would you sort it first, or does the order not matter?"),
        2
    );
}

#[test]
fn ordinals_and_suffixes_read_as_figures_only_where_they_are_numbers() {
    assert_eq!(stated_figures("the first 3 values"), vec![3]);
    assert_eq!(stated_figures("2m users"), vec![2_000_000]);
}

#[test]
fn an_index_is_no_part_of_a_constraint_subject() {
    let subject = super::bound("1 <= nums[i].length <= 10^4").map(|bound| bound.subject);
    assert_eq!(
        subject,
        Some(vec!["nums".to_string(), "length".to_string()])
    );
}

#[test]
fn a_hedge_reaches_a_figure_within_two_words_after_it() {
    assert_eq!(super::hedged_figures("Roughly a 10,000 cap."), vec![10_000]);
}

#[test]
fn both_ends_asked_for_are_both_owed() {
    let two_sum = get_problem(Some("two-sum"));
    let both = "What are the minimum and maximum lengths of nums?";
    assert!(vague_bound(two_sum, both, "Up to 10,000."));
    // A hedged limit-sized figure is vague even beside the exact end.
    let parentheses = get_problem(Some("valid-parentheses"));
    assert!(vague_bound(
        parentheses,
        "What's the maximum length?",
        "Exactly 10,000, so roughly 5,000 pairs."
    ));
}
