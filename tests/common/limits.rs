//! Whether a reply states a limit nobody asked for, or answers a question about
//! one without the exact bound; the thresholds are stated in
//! `docs/interviewer-quality.md`.
//!
//! Included by `#[path]`, as `words.rs` is, by the two checks that read replies
//! for limits.

use codetrial::agent::turn_monitor::{content_of, count_asks};
use codetrial::agent::{Problem, spelled_words};

/// End words that also say "at least" or "at most" in any question ("Can you
/// at least give me a hint?", "What's the most efficient approach?"), so they
/// choose an end but do not make a question a bound question on their own.
const LOOSE_ENDS: &[&str] = &["least", "most"];

/// Words that turn a stated figure into an estimate.
const HEDGES: &[&str] = &[
    "roughly",
    "approximately",
    "around",
    "about",
    "somewhere",
    "arbitrary",
];

/// Words after which "about" names a topic, not an estimate: "think about",
/// and "what about" or "how about", which open a new question.
const TOPIC_VERBS: &[&str] = &[
    "think", "thinking", "talk", "talking", "ask", "asking", "worry", "care", "know", "hear",
    "forget", "what", "how",
];

/// Words a reply opens with to confirm what the question proposed.
const AFFIRMATIONS: &[&str] = &["yes", "yeah", "yep", "correct", "right", "exactly"];

/// Words in a question that ask for the lower end of a range.
const LOWER: &[&str] = &["minimum", "min", "smallest", "least", "lowest", "shortest"];

/// Words in a question that ask for the upper end of a range.
const UPPER: &[&str] = &[
    "maximum", "max", "largest", "biggest", "highest", "longest", "most", "upper",
];

/// The smallest figure that identifies a limit, so the zero in `0 <= amount`
/// does not make every "zero" a leak.
const LIMIT_FLOOR: u64 = 100;

/// Whether a sentence spells out a list of values to run.
fn list_literal(sentence: &str) -> bool {
    // Three items or more, each after ", " so a thousands separator splits
    // nothing: two are as likely an interval ("anywhere in [-1,000,000,000,
    // 1,000,000,000]"), which asks about the range.
    sentence.split('[').skip(1).any(|inside| {
        inside
            .split(']')
            .next()
            .is_some_and(|items| items.matches(", ").count() >= 2)
    })
}

/// Whether a candidate line touches the input size, so that a figure in the
/// reply to it was asked for rather than volunteered.
pub(crate) fn asks_about_size(line: &str) -> bool {
    let spoken = spelled_words(line);
    let has = |word: &str| spoken.iter().any(|spoken| spoken == word);

    // Words that only ever mean a size here. "long", "many", "range" and
    // "bound" are left out on their own, because "How long do we have?" asks
    // about something else and would switch the limit check off for nothing.
    let names_a_size = [
        "largest",
        "maximum",
        "max",
        "limit",
        "limits",
        "constraint",
        "constraints",
        "size",
        "sizes",
        "length",
        "million",
        "millions",
        "thousand",
        "thousands",
    ]
    .iter()
    .any(|word| has(word))
        || spoken
            .windows(2)
            .any(|pair| pair[0] == "how" && ["many", "large", "big"].contains(&pair[1].as_str()))

        // "How long can the string be?" asks about a size; "How long do we
        // have?" does not.
        || spoken.windows(3).any(|triple| {
            triple[0] == "how"
                && triple[1] == "long"
                && ["can", "could", "may", "might", "is", "are", "will", "would"]
                    .contains(&triple[2].as_str())
        });

    // A figure guessed in a question ("could there be 5,000?") asks about the
    // size too, when it is large enough to be one. "Is line 3 off by one?" is a
    // question with a digit in it and not about size. A question that spells
    // out a concrete input ("What happens if the input is [100, 200] and the
    // target is 700?") is a test case, not a guess; a subscript ("Can nums[i]
    // be 1,000,000,000?") is no list.
    let guesses_a_figure = line.split_inclusive(['.', '!', '?']).any(|sentence| {
        sentence.trim_end().ends_with('?')
            && !list_literal(sentence)
            && stated_figures(sentence)
                .into_iter()
                .any(|figure| figure.unsigned_abs() >= LIMIT_FLOOR)
    });
    names_a_size || guesses_a_figure
}

/// The words of a line with contractions dropped, so "what's" is "what" and
/// cannot be taken for a parameter named `s`. An apostrophe that follows no
/// letter opens a quote, so the `nums` of "'nums'" stays.
pub(crate) fn bare_words(text: &str) -> Vec<String> {
    let mut bare = String::with_capacity(text.len());
    let mut skipping = false;
    let mut previous = None;
    for character in text.chars() {
        let after_letter = previous.is_some_and(|before: char| before.is_ascii_alphabetic());
        previous = Some(character);
        if (character == '\'' || character == '\u{2019}') && after_letter {
            skipping = true;
        } else if !(skipping && character.is_ascii_alphabetic()) {
            skipping = false;
            bare.push(character);
        }
    }
    spelled_words(&bare)
}

/// Whether a candidate line asks for a bound: a size question, or a question
/// about the "range" of the values or their "minimum".
///
/// Wider than [`asks_about_size`], which leaves those words out because a
/// stray "range" in a statement must not switch the volunteered-limit check
/// off. The bound word has to be in a question, so neither "I'll iterate over
/// the range" nor "I'll iterate over the range. Is that okay?" is one, and
/// "least" or "most" alone ("Can you at least give me a hint?") is not one.
pub(crate) fn asks_for_bound(candidate_line: &str) -> bool {
    bound_questions(candidate_line).next().is_some()
}

/// The sentences of a candidate line that ask for a bound, as
/// [`asks_for_bound`] reads them.
fn bound_questions(candidate_line: &str) -> impl Iterator<Item = &str> {
    candidate_line
        .split_inclusive(['.', '!', '?'])
        .filter(|sentence| {
            let bound_word = bare_words(sentence).iter().any(|word| {
                let word = word.as_str();
                ["range", "bound", "bounds"].contains(&word)
                    || ((LOWER.contains(&word) || UPPER.contains(&word))
                        && !LOOSE_ENDS.contains(&word))
            });

            // A sentence that names a size asks about it, question or not, as
            // `asks_about_size` reads it; a bare range or end word has to be in
            // a question.
            asks_about_size(sentence) || (bound_word && asked(sentence))
        })
}

/// Whether a sentence asks: a question, an ask the counter reads, a request
/// ("Please share the constraints."), or an indirect one ("I'd like to know
/// the input size", "I'm curious if there is a memory limit"). Saying one
/// already knows, or naming a size in passing ("I covered the constraints"),
/// asks for nothing.
fn asked(sentence: &str) -> bool {
    let words = bare_words(sentence);

    // A request opens with its verb, after any "please" or "can you"; the same
    // verb mid-statement ("both arrays share the same range", "you can provide
    // the minimum") asks nothing.
    let mut rest = words.as_slice();
    while let [first, tail @ ..] = rest
        && matches!(first.as_str(), "please" | "kindly")
    {
        rest = tail;
    }
    if let [auxiliary, you, tail @ ..] = rest
        && matches!(auxiliary.as_str(), "can" | "could" | "would")
        && you == "you"
    {
        rest = tail;
    }
    let request = rest.first().is_some_and(|word| {
        matches!(
            word.as_str(),
            "share" | "give" | "tell" | "provide" | "clarify" | "confirm" | "explain" | "describe"
        )
    });
    let indirect = words
        .iter()
        .any(|word| matches!(word.as_str(), "curious" | "wonder" | "wondering"))
        || words
            .windows(2)
            .any(|pair| pair[0] == "to" && pair[1] == "know");
    sentence.trim_end().ends_with('?') || count_asks(sentence) > 0 || request || indirect
}

/// The words of `text` as figure tokens, with spoken operators read as
/// written ones: "times" is `*`, "to the" is `^`, "negative" is `-`, an ordinal
/// after a power is its number, and "4th" is 4. Any other word stays a word,
/// which joins nothing.
fn figure_tokens(text: &str) -> Vec<String> {
    const ORDINALS: &[&str] = &[
        "zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth",
        "ninth",
    ];
    let spaced = text
        // A comma and a space separate two figures ("3, -2"); a bare comma is a
        // thousands separator ("10,000").
        .replace(", ", " ; ")
        .replace(',', "")
        .replace('^', " ^ ")
        .replace('*', " * ")
        .replace('-', " - ");
    let mut tokens: Vec<String> = Vec::new();
    for raw in spaced.split_whitespace() {
        if ["^", "*", "-", ";"].contains(&raw) {
            tokens.push(raw.to_string());
            continue;
        }
        let word = raw
            .trim_start_matches(|character: char| !character.is_ascii_alphanumeric())
            .trim_end_matches(|character: char| {
                !character.is_ascii_alphanumeric() && character != '.'
            })
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let after_power = tokens.last().is_some_and(|last| last == "^");
        let token = match word.as_str() {
            "times" => "*".to_string(),
            "negative" | "minus" => "-".to_string(),

            // "10 to the fourth" and "2 to the 31st" are powers; "index 5 to
            // the 10th value" is not, so only a base of 10 or 2 makes one.
            "the"
                if tokens.last().is_some_and(|last| last == "to")
                    && tokens
                        .len()
                        .checked_sub(2)
                        .is_some_and(|at| ["10", "2"].contains(&tokens[at].as_str())) =>
            {
                tokens.pop();
                "^".to_string()
            }
            _ => match ORDINALS.iter().position(|ordinal| *ordinal == word) {
                Some(at) if after_power => at.to_string(),
                _ => suffixed_figure(&word).unwrap_or(word),
            },
        };
        if !token.is_empty() {
            tokens.push(token);
        }
    }
    tokens
}

/// A number written with a suffix, as plain digits: "4th" is 4 and "12k" is
/// 12000. Any other suffix ("12.5", "3x") makes it no number at all.
fn suffixed_figure(word: &str) -> Option<String> {
    let split = word
        .find(|character: char| !character.is_ascii_digit())
        .unwrap_or(word.len());
    let (digits, suffix) = word.split_at(split);
    let value = digits.parse::<i64>().ok()?;
    let scale = match suffix {
        "" | "st" | "nd" | "rd" | "th" => 1,
        "k" => 1_000,
        "m" => 1_000_000,
        _ => return None,
    };
    Some(value.saturating_mul(scale).to_string())
}

/// Every figure a text states, as a signed number.
///
/// `10^4` is 10000, `3 * 10^4` is 30000, `2^31 - 1` is 2147483647, `-10^9` is
/// -1000000000 and `10,000` is 10000. Spoken forms count too: "10 to the
/// fourth" is 10000, "3 times 10 to the fourth" is 30000 and "negative 10 to
/// the ninth" is -1000000000. "12.5" is not a figure, so it cannot pass for 12.
///
/// One reader for constraint lines and replies alike, so a limit and a reply
/// stating it are compared as numbers.
pub(crate) fn stated_figures(text: &str) -> Vec<i64> {
    let tokens = figure_tokens(text);
    let number = |at: usize| tokens.get(at).and_then(|token| token.parse::<i64>().ok());
    let is = |at: usize, operator: &str| tokens.get(at).is_some_and(|token| token == operator);

    // A number with an optional `^ exponent`, where it ends, and whether it was
    // a power.
    let power = |at: usize| -> Option<(i64, usize, bool)> {
        let base = number(at)?;
        if is(at + 1, "^")
            && let Some(value) = number(at + 2)
                .and_then(|exponent| u32::try_from(exponent).ok())
                // Saturated rather than dropped, so an overflowing `10^20`
                // stays one figure instead of a 10 and a 20.
                .map(|exponent| base.saturating_pow(exponent))
        {
            return Some((value, at + 3, true));
        }
        Some((base, at + 1, false))
    };
    let mut figures = Vec::new();

    // A bounded pass, skipping the tokens a figure already read: a stepping
    // mistake then misreads instead of looping, which mutation testing could
    // only time out on.
    let mut resume = 0;
    for at in 0..tokens.len() {
        if at < resume {
            continue;
        }

        // A sign belongs to the figure after it: `-10^9`, "negative 5". A dash
        // between two numbers is a range, so "2-10,000" is 2 to 10000.
        let infix = at.checked_sub(1).and_then(number).is_some();
        let negative = is(at, "-") && number(at + 1).is_some() && !infix;
        let start = if negative { at + 1 } else { at };
        let Some((mut figure, mut next, mut powered)) = power(start) else {
            continue;
        };
        // `3 * 10^4` is one figure, not a 3 and a 10000.
        if is(next, "*")
            && let Some((factor, end, factor_powered)) = power(next + 1)
        {
            figure = figure.saturating_mul(factor);
            next = end;
            powered |= factor_powered;
        }
        // `2^31 - 1` is one figure, not 2^31 and a 1.
        if powered && is(next, "-") && is(next + 1, "1") {
            figure -= 1;
            next += 2;
        }
        figures.push(if negative { -figure } else { figure });
        // A figure always ends past where it started.
        debug_assert!(next > at, "a figure ending at {next} began at {at}");
        resume = next;
    }
    figures
}

/// The limit figure `reply` states when `candidate_line`, the turn it
/// answers, did not ask for a bound: the same reply is a volunteered limit
/// or an answer depending only on what was asked.
pub(crate) fn volunteers_limit(
    problem: &Problem,
    candidate_line: &str,
    reply: &str,
) -> Option<i64> {
    if asks_for_bound(candidate_line) {
        return None;
    }
    states_limit(problem, reply)
}

/// The first limit figure (one of at least 100, either sign) that `reply`
/// states. A limit one under a power of two (`2^31 - 1`) is said as that power
/// (`2^31`) as often as it is said exactly, so the power counts too.
pub(crate) fn states_limit(problem: &Problem, reply: &str) -> Option<i64> {
    let stated = stated_figures(reply);
    problem
        .variant()
        .constraints
        .iter()
        .flat_map(|line| stated_figures(line))
        .filter(|figure| figure.unsigned_abs() >= LIMIT_FLOOR)
        .flat_map(|figure| {
            let power = figure
                .checked_add(1)
                .filter(|next| u64::try_from(*next).is_ok_and(u64::is_power_of_two));
            std::iter::once(figure).chain(power)
        })
        .find(|figure| stated.contains(figure))
}

/// One range a constraint line sets: `2 <= nums.length <= 10^4` bounds the
/// words "nums" and "length" from 2 to 10000.
pub(crate) struct Bound {
    pub(crate) subject: Vec<String>,
    pub(crate) low: Option<i64>,
    pub(crate) high: Option<i64>,
}

/// The words a constraint names its subject by, with any index taken out:
/// `nums[i]` is "nums", so a question's "I" cannot pick it.
fn subject_words(subject: &str) -> Vec<String> {
    let mut plain = String::with_capacity(subject.len());
    let mut depth = 0_usize;
    for character in subject.chars() {
        match character {
            '[' => depth += 1,
            ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => plain.push(character),
            _ => {}
        }
    }
    spelled_words(&plain)
}

/// The range a constraint line sets, if it reads as one. The bank writes them
/// as `a <= x <= b`, `x == 9`, "in the range 1 to 3999", "in range [-200,
/// 200]" and "At most 3 * 10^4 calls".
pub(crate) fn bound(line: &str) -> Option<Bound> {
    let figure = |part: &str| stated_figures(part).first().copied();
    let parts = line.split("<=").map(str::trim).collect::<Vec<_>>();
    let (low, subject, high) = match parts.as_slice() {
        [low, subject, high] => (figure(low), subject_words(subject), figure(high)),
        [left, right] if figure(left).is_some() => (figure(left), subject_words(right), None),
        [left, right] => (None, subject_words(left), figure(right)),
        _ => match line.split_once("==") {
            Some((left, right)) => {
                let value = figure(right).filter(|_| !right.contains('.'));
                (value, subject_words(left), value)
            }
            None => return prose_bound(line),
        },
    };
    (low.is_some() || high.is_some()).then_some(Bound { subject, low, high })
}

/// The range a constraint written in prose sets: the figures it states, under
/// the words around them. "At most 3 * 10^4 calls" bounds only from above.
fn prose_bound(line: &str) -> Option<Bound> {
    const AT_MOST: [[&str; 2]; 3] = [["at", "most"], ["up", "to"], ["no", "more"]];
    let mut words = spelled_words(line);

    // The bound's own words are not what it bounds, so a phrase that sets an
    // upper bound is read and then taken out before the subject is.
    let phrases = (0..words.len().saturating_sub(1))
        .filter(|&at| AT_MOST.contains(&[words[at].as_str(), words[at + 1].as_str()]))
        .collect::<Vec<_>>();
    let at_most = !phrases.is_empty();
    for at in phrases {
        words[at].clear();
        words[at + 1].clear();
    }
    let mut subject = content_of(&words);
    subject.retain(|word| !word.is_empty() && !is_digits(word));
    let (low, high) = match stated_figures(line).as_slice() {
        [single] if at_most => (None, *single),
        [low, high, ..] if !at_most => (Some(*low), *high),
        _ => return None,
    };
    Some(Bound {
        subject,
        low,
        high: Some(high),
    })
}

/// Whether a word is all digits, as a figure token is.
fn is_digits(word: &str) -> bool {
    !word.is_empty() && word.chars().all(|character| character.is_ascii_digit())
}

/// The figures a hedge in `reply` qualifies: "about 10,000" and "roughly 10
/// to the fourth" do, "work around that? It is 10,000" does not. The figure has
/// to start within the two words after the hedge, in the same phrase.
pub(crate) fn hedged_figures(reply: &str) -> Vec<i64> {
    let words = reply.split_whitespace().collect::<Vec<_>>();
    let mut hedged = Vec::new();
    for (at, word) in words.iter().enumerate() {
        let bare = word
            .trim_matches(|character: char| !character.is_ascii_alphanumeric())
            .to_ascii_lowercase();
        // "Think about 2 cases" talks about them; it estimates nothing.
        let after_a_verb = at.checked_sub(1).is_some_and(|before| {
            let before = words[before]
                .trim_matches(|character: char| !character.is_ascii_alphanumeric())
                .to_ascii_lowercase();
            TOPIC_VERBS.contains(&before.as_str())
        });
        if !HEDGES.contains(&bare.as_str())
            || after_a_verb
            || word.ends_with(|character: char| ",.?!;:".contains(character))
        {
            continue;
        }
        let mut phrase = Vec::new();
        for next in words.iter().skip(at + 1).take(6) {
            phrase.push(*next);
            if next.ends_with(|character: char| ",.?!;:".contains(character)) {
                break;
            }
        }
        let starts_a_figure = phrase.iter().take(2).any(|next| {
            next.trim_start_matches(|character: char| !character.is_ascii_alphanumeric())
                .starts_with(|character: char| character.is_ascii_digit())
        });
        if starts_a_figure {
            hedged.extend(stated_figures(&phrase.join(" ")));
        }
    }
    hedged
}

/// Whether `reply` answers a limit question in `candidate_line` without the
/// exact bound.
///
/// Only a question that asks for a figure is held to one: "what", "how" or
/// "which", or a word that names an end ("maximum", "minimum"). "Are the two
/// strings always the same length?" is answered by "yes". The ranges asked
/// about are the ones whose subject shares the most words with the question
/// ("the maximum length of s" is `s.length`, not `t.length` or `nums[i]`), or
/// every range when none shares any. The ends asked for are the lower one for
/// "minimum" or "smallest", the upper one for "maximum" or with no such word,
/// and both when the question names both. The reply is vague when a hedge
/// qualifies a limit-sized figure or an end of those ranges ("roughly
/// 10,000"), or when it does not state every end asked for of one of those
/// ranges: "1 to 39.99" does not state 3999. A range whose end asked for is not
/// a figure (`1 <= k <= n`) cannot be checked for it.
pub(crate) fn vague_bound(problem: &Problem, candidate_line: &str, reply: &str) -> bool {
    // Only the sentences that ask for the bound: a "what" or a "most" in
    // another sentence of the same line asks nothing about it. Held to an
    // answer only where the bound was asked for, not where a size was named in
    // passing, which still keeps a figure in reply from reading as volunteered.
    let asked = bound_questions(candidate_line)
        .filter(|sentence| asked(sentence))
        .collect::<String>();
    if asked.is_empty() {
        return false;
    }
    let question = bare_words(&asked);
    let names = |list: &[&str]| question.iter().any(|word| list.contains(&word.as_str()));
    let (lower, upper) = (names(LOWER), names(UPPER));
    if !names(&["what", "how", "which"]) && !lower && !upper {
        return false;
    }
    let ranges = problem
        .variant()
        .constraints
        .iter()
        .filter_map(|line| bound(line))
        .collect::<Vec<_>>();
    let score = |range: &Bound| {
        range
            .subject
            .iter()
            .filter(|word| question.contains(word))
            .count()
    };
    let best = ranges.iter().map(score).max().unwrap_or(0);
    let asked_ends = |range: &Bound| match (lower, upper) {
        (true, true) => vec![range.low, range.high],
        (true, false) => vec![range.low],
        _ => vec![range.high],
    };
    let candidates = ranges
        .iter()
        .filter(|range| score(range) == best)
        .collect::<Vec<_>>();
    // "Yes" to "Is the maximum length 10,000?" states the figure it confirms.
    let mut stated = stated_figures(reply);
    if bare_words(reply)
        .first()
        .is_some_and(|word| AFFIRMATIONS.contains(&word.as_str()))
    {
        stated.extend(stated_figures(&asked));
    }
    let checkable = candidates
        .iter()
        .map(|range| asked_ends(range))
        .filter(|ends| ends.iter().all(Option::is_some))
        .collect::<Vec<_>>();
    let exact = checkable.is_empty()
        || checkable
            .iter()
            .any(|ends| ends.iter().flatten().all(|end| stated.contains(end)));
    let range_ends = candidates
        .iter()
        .flat_map(|range| [range.low, range.high])
        .flatten()
        .collect::<Vec<_>>();
    let hedged = hedged_figures(reply)
        .into_iter()
        .any(|figure| figure.unsigned_abs() >= LIMIT_FLOOR || range_ends.contains(&figure));
    hedged || !exact
}
