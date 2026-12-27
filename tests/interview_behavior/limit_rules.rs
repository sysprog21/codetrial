//! The limit rules in `tests/common/limits.rs`: each against the replies it
//! must tell apart, and each threshold at its edge.

use super::limits::{
    asks_about_size, asks_for_bound, bare_words, bound, hedged_figures, stated_figures,
    states_limit, vague_bound, volunteers_limit,
};
use codetrial::agent::get_problem;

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

/// The range each way the bank writes a constraint sets, as low, subject and
/// high.
#[test]
fn a_constraint_line_reads_as_the_range_it_sets() {
    let read =
        |line: &str| bound(line).map(|bound| (bound.low, bound.subject.join(" "), bound.high));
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
    assert_eq!(
        read("At most 100 operations on strings"),
        range(None, "operations strings", Some(100))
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

/// A contraction's tail is no word, with either apostrophe.
#[test]
fn a_contraction_drops_its_tail() {
    for text in ["What's the max?", "What\u{2019}s the max?"] {
        assert_eq!(bare_words(text), ["what", "the", "max"], "{text}");
    }
}

#[test]
fn a_bound_question_needs_an_end_word_or_a_request() {
    assert!(asks_for_bound("What is the largest value?"));
    assert!(asks_for_bound("What is the smallest value?"));
    assert!(asks_for_bound("Please can you share the range."));
}

#[test]
fn ordinals_and_suffixes_read_as_figures_only_where_they_are_numbers() {
    assert_eq!(stated_figures("the first 3 values"), vec![3]);
    assert_eq!(stated_figures("2m users"), vec![2_000_000]);
}

#[test]
fn an_index_is_no_part_of_a_constraint_subject() {
    let subject = bound("1 <= nums[i].length <= 10^4").map(|bound| bound.subject);
    assert_eq!(
        subject,
        Some(vec!["nums".to_string(), "length".to_string()])
    );
}

#[test]
fn a_hedge_reaches_a_figure_within_two_words_after_it() {
    assert_eq!(hedged_figures("Roughly a 10,000 cap."), vec![10_000]);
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
