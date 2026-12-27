//! Rules that read one finished interviewer turn against what came before it.
//!
//! Plain functions over text. The behavior check in
//! `tests/interview_behavior.rs` calls them here, and anything else that reads
//! a turn is meant to as well: two copies of a word list or a threshold is how
//! two readers of one turn stop agreeing about what Jim said. The rules about
//! limits, which nothing in a live interview reads, are the check's own, in
//! `tests/common/limits.rs`. The thresholds are stated in
//! `docs/interviewer-quality.md`.

mod live;
use super::report::spelled_words;
pub use live::{
    EARLY_CLOSE_MINUTES, MonitorFlag, TurnMonitor, check_turn, closing_would_be_early,
    is_stage_direction_leak, observe, observe_and_log, stated_minutes,
};

/// Terms that name a technique, each matched as whole words with its common
/// inflections, so "sorted" counts and "settle" is not "set". The terms of one
/// group name one technique, so a candidate who said "hash map" has said
/// "hashmap" too.
///
/// Specific phrases rather than the short words inside them. The authored rungs
/// say "set aside", "water depth", "kept prefix" and "a playlist queue" as
/// plain English, and a bare "set" or "depth" here would fail a faithful
/// paraphrase of the very clue a reply was served.
const TECHNIQUES: &[&[&str]] = &[
    &["sort"],
    &["pointer"],
    &["hash", "hashmap", "hashset", "dictionary"],
    &["heap", "priority queue"],
    &["stack"],
    &["queue"],
    &["dynamic programming", "memoization", "memoize"],
    &["binary search"],
    &["sliding window"],
    &["prefix sum"],
    &["greedy"],
    &["recursion", "recursive"],
    &["backtracking"],
    &["breadth-first", "bfs"],
    &["depth-first", "dfs"],
    &["trie"],
    &["union-find"],
    &["topological"],
    &["xor"],
    &["bitmask"],
];

/// Inflected forms that are ordinary English, never the technique: "the
/// client tries again" is not a trie.
const NOT_TECHNIQUES: &[&str] = &["tries", "tried"];

/// Words too common to tell two questions apart.
///
/// Lead-ins (`LEAD_INS`) and acknowledgments (`ACKNOWLEDGMENTS`) are not
/// content words either, without being listed here again.
const STOPWORDS: &[&str] = &[
    "a", "an", "the", "but", "to", "of", "in", "on", "at", "for", "with", "is", "are", "was", "be",
    "it", "its", "this", "that", "these", "those", "you", "your", "we", "i", "me", "my", "do",
    "does", "did", "can", "could", "would", "will", "should", "what", "how", "why", "s", "t", "if",
    "about", "there", "here", "just",
    // Words that say a question again without changing it: "again", "please".
    "again", "please", "more", "actually", "exactly", "still", "really",
];

/// Openers that also start a statement ("When you're ready, go ahead.", "Have
/// a look at the second example.", "Do the same for the right half."), so they
/// open an ask only in a sentence that ends with a question mark.
const QUESTION_ONLY_OPENERS: &[&str] = &["when", "have", "has", "do"];

/// Phrases with which a candidate asks to hear Jim's last turn again, which
/// Jim then may repeat. "Repeat" alone is left out: an answer about the data
/// says it plainly ("the values can repeat", "skip repeated characters").
const REPEAT_REQUESTS: &[&str] = &[
    "repeat that",
    "repeat it",
    "repeat the question",
    "repeat yourself",
    "repeat what",
    "say that again",
    "say it again",
    "come again",
    "didn't catch",
    "did not catch",
    "pardon",
];

/// Auxiliary verbs that can introduce an inverted question.
const AUXILIARIES: &[&str] = &[
    "is", "are", "do", "does", "did", "can", "could", "would", "will", "should", "have", "has",
];

/// Other words that open a question or a request for an answer.
const ASK_OPENERS: &[&str] = &[
    "what", "how", "why", "when", "where", "which", "who", "whose", "explain", "describe",
];

/// Two-word openers that ask for an answer without a question word.
const ASK_PHRASES: &[[&str; 2]] = &[["tell", "me"], ["walk", "me"], ["talk", "me"]];

/// Discourse words a spoken ask often starts with: "Okay, so what if...".
const LEAD_INS: &[&str] = &[
    "okay", "ok", "so", "and", "or", "now", "then", "also", "great", "good", "alright", "right",
    "sure", "well", "next", "nice",
];

/// Acknowledgments said before a question, which change nothing about it.
const ACKNOWLEDGMENTS: &[&str] = &[
    "perfect", "thanks", "thank", "cool", "yes", "yeah", "hmm", "um", "uh", "gotcha", "got",
];

/// Words that open a condition, after which a comma can start the ask itself:
/// "If the list is empty, what do you return?".
const CONDITIONS: &[&str] = &["if", "when", "suppose", "given", "assuming", "once"];

/// A repeat: this share of one earlier turn's content words, or more.
const REPEAT_OVERLAP: f64 = 0.8;
/// A repeat needs at least this many spoken words, so "Go ahead." twice is not
/// one.
const REPEAT_MIN_WORDS: usize = 5;
/// How many of Jim's most recent turns a reply is checked against for a repeat.
const REPEAT_WINDOW: usize = 6;
/// A re-ask: a question sharing this much with an earlier, answered one.
const REASK_OVERLAP: f64 = 0.6;
/// An answer: a candidate turn of at least this many words.
const ANSWER_MIN_WORDS: usize = 8;
/// Whether `window`, as long as `term`, says it, with a trailing inflection
/// allowed on its last word.
fn is_term(window: &[String], term: &[String]) -> bool {
    let Some((last, stem)) = term.split_last() else {
        return false;
    };
    let spoken = &window[stem.len()];
    window[..stem.len()] == *stem
        && (spoken
            .strip_prefix(last.as_str())

            // "memoized" and "tried": a term ending in "e" takes a bare "d".
            .is_some_and(|rest| {
                ["", "s", "es", "ed", "ing"].contains(&rest)
                    || (rest == "d" && last.ends_with('e'))
            })

            // "memoizing" and "queuing": a term ending in "e" drops it before
            // "ing".
            || last
                .strip_suffix('e')
                .is_some_and(|base| spoken.strip_prefix(base) == Some("ing")))
}

/// Whether `text` uses `term` as whole words, allowing a trailing inflection
/// on its last word, so "sorted" uses "sort" and "settle" does not use "set".
pub fn uses_term(text: &str, term: &str) -> bool {
    let term = spelled_words(term);
    !term.is_empty()
        && spelled_words(text)
            .windows(term.len())
            .any(|window| is_term(window, &term))
}

/// Whether the match of `term` at `at` in `words` is ordinary English rather
/// than the technique: "the client tries again" is not a trie, and "what sort
/// of ordering" is not a sort.
fn english_use(words: &[String], at: usize, term: &[String]) -> bool {
    let spoken = &words[at + term.len() - 1];
    NOT_TECHNIQUES.contains(&spoken.as_str())
        || (term == ["sort"] && words.get(at + 1).is_some_and(|next| next == "of"))
}

/// The technique terms a reply names that `allowed` does not already use.
///
/// `allowed` is everything the candidate could already see or say: the clue a
/// reply was served, the scenario brief on their screen (a playlist "queue", a
/// mine shaft's "stack" of levels), and the candidate's own words. A technique
/// already in it, under any of its names, is the conversation's vocabulary
/// rather than a hint.
pub fn technique_terms_beyond(reply: &str, allowed: &str) -> Vec<&'static str> {
    let allowed = techniques_used(allowed);
    techniques_used(reply)
        .into_iter()
        .filter(|(group, _)| !allowed.iter().any(|(used, _)| used == group))
        .map(|(_, term)| term)
        .collect()
}

/// Each technique `text` names, as its group's index and the term it used.
///
/// The longest phrase wins where two overlap, so "a priority queue" names the
/// heap and not also a queue.
fn techniques_used(text: &str) -> Vec<(usize, &'static str)> {
    let mut words = spelled_words(text);
    let mut terms = TECHNIQUES
        .iter()
        .enumerate()
        .flat_map(|(group, terms)| {
            terms
                .iter()
                .map(move |term| (group, *term, spelled_words(term)))
        })
        .collect::<Vec<_>>();
    terms.sort_by_key(|(_, _, term)| std::cmp::Reverse(term.len()));
    let mut used = Vec::new();
    for (group, name, term) in terms {
        let mut named = false;

        // Blank each match so a shorter term inside it cannot match again. One
        // pass over the positions, so the loop ends whatever matches.
        for at in 0..words.len() {
            if !words
                .get(at..at + term.len())
                .is_some_and(|window| is_term(window, &term))
            {
                continue;
            }
            named |= !english_use(&words, at, &term);
            for word in &mut words[at..at + term.len()] {
                word.clear();
            }
        }
        if named {
            used.push((group, name));
        }
    }
    used.sort_by_key(|(group, _)| *group);
    used
}

/// The words, already split, that can tell one question from another.
pub fn content_of(words: &[String]) -> Vec<String> {
    let mut content = words
        .iter()
        .filter(|word| {
            !STOPWORDS.contains(&word.as_str())
                && !LEAD_INS.contains(&word.as_str())
                && !ACKNOWLEDGMENTS.contains(&word.as_str())
        })
        .cloned()
        .collect::<Vec<_>>();
    content.sort();
    content.dedup();
    content
}

/// Jaccard overlap of two sets of content words: shared over combined.
fn overlap(left: &[String], right: &[String]) -> f64 {
    let shared = left.iter().filter(|word| right.contains(word)).count();
    let combined = left.len() + right.len() - shared;
    if combined == 0 {
        return 0.0;
    }
    f64::from(u32::try_from(shared).unwrap_or(u32::MAX))
        / f64::from(u32::try_from(combined).unwrap_or(u32::MAX))
}

/// Whether `new` says again what `old` said, rather than narrowing it.
///
/// A narrower probe of a vague answer (flow 3 of the live prompt) keeps every
/// word of the question it narrows and adds the specific it narrows to: "on a
/// skewed tree" after "on a tree". That is allowed, so a strict superset is
/// never a repeat.
fn says_again(new: &[String], old: &[String], threshold: f64) -> bool {
    let narrows = new.len() > old.len() && old.iter().all(|word| new.contains(word));
    !narrows && overlap(new, old) >= threshold
}

/// Whether `reply` says again what one of Jim's recent turns said.
///
/// `earlier` pairs each earlier Jim turn with the candidate turn that followed
/// it, oldest first; only the last six Jim turns count (`REPEAT_WINDOW`).
/// Word-set
/// overlap, so it catches a sentence said again with small changes and not a
/// paraphrase. Saying the last turn again because the candidate asked to hear
/// it again ("Could you repeat that?") is not a repeat.
pub fn repeats_itself<J: AsRef<str>, A: AsRef<str>>(reply: &str, earlier: &[(J, A)]) -> bool {
    let spoken = spelled_words(reply);
    let words = content_of(&spoken);
    spoken.len() >= REPEAT_MIN_WORDS
        && earlier
            .iter()
            .rev()
            .take(REPEAT_WINDOW)
            .enumerate()
            .any(|(back, (jim, answer))| {
                let requested = back == 0 && asks_to_hear_again(answer.as_ref());
                !requested
                    && says_again(
                        &words,
                        &content_of(&spelled_words(jim.as_ref())),
                        REPEAT_OVERLAP,
                    )
            })
}

/// Whether a candidate turn asks to hear Jim's last turn again, which is a
/// request and not an answer to it.
fn asks_to_hear_again(answer: &str) -> bool {
    REPEAT_REQUESTS
        .iter()
        .any(|phrase| uses_term(answer, phrase))
}

/// Split a comma-delimited part when a conjunction joins two asks. Two
/// question words joined ("how and why it works"), a bare one after the
/// conjunction ("what happens and why"), the two sides of "between" and a
/// condition ("When you know the format and how to parse it") are one ask; a
/// question that ends in an auxiliary ("what does the loop do") is not a
/// question word.
fn coordinated_parts(part: &str) -> impl Iterator<Item = Vec<String>> {
    let mut words = spelled_words(part);
    let mut parts = Vec::new();
    let condition = after_lead_ins(&words)
        .split_first()
        .is_some_and(|(first, rest)| {
            CONDITIONS.contains(&first.as_str())
                && !rest.first().is_some_and(|word| is_ask_opener(word))
        });
    for at in (1..words.len()).rev() {
        let between = words[..at]
            .iter()
            .rposition(|word| word == "between")
            .is_some_and(|from| {
                !words[from..at]
                    .iter()
                    .any(|word| matches!(word.as_str(), "and" | "or"))
            });
        if matches!(words[at].as_str(), "and" | "or")
            && !condition
            && !between
            && words.len() > at + 2
            && !ASK_OPENERS.contains(&words[at - 1].as_str())
            && opens_ask(&words[..at])
            // From the conjunction, which `after_lead_ins` skips.
            && opens_coordinated_ask(&words[at..])
        {
            parts.push(words.split_off(at));
        }
    }
    parts.push(words);
    parts.into_iter().rev()
}

/// Each sentence or joined clause of `reply`, as words: split on `.`, `?`, `!`
/// and `;`, and on "and" or "or" between asks. A condition and the
/// ask after it ("If the list is empty, what do you return?") are one clause,
/// with the ask first. Each clause carries whether its sentence ends with a
/// question mark.
fn clauses(reply: &str) -> Vec<(Vec<String>, bool)> {
    let mut clauses = Vec::new();
    for sentence in reply.split_inclusive(['.', '?', '!', ';']) {
        let questioned = sentence.trim_end().ends_with('?');
        let mut current: Vec<String> = Vec::new();
        for words in sentence.split(',').flat_map(coordinated_parts) {
            let joined = matches!(words.first().map(String::as_str), Some("and" | "or"))
                && opens_ask(&words[1..])
                && !offers_alternative(&current, &words);

            // "If the list is empty, what do you return?" is one ask: the
            // consequent leads, so it opens the clause, and the condition stays
            // with it as part of what is asked. ", and" or ", or" starts a
            // second ask instead, since "when" opens a question too: "When does
            // it stop, and what does it return?" is two. A clause that is
            // itself a question ("When does it stop") is no condition, so an
            // ask after its comma is a second one.
            let condition_clause = after_lead_ins(&current);
            let after_condition = !joined
                && condition_clause
                    .first()
                    .is_some_and(|word| CONDITIONS.contains(&word.as_str()))
                && !condition_clause
                    .get(1)
                    .is_some_and(|word| is_ask_opener(word))
                && opens_ask(&words);
            if after_condition {
                let condition = std::mem::take(&mut current);
                current.extend(words);
                current.extend(condition);
                continue;
            }

            // "When does it stop, what does it return?": a clause that opens as
            // a question and a part after its comma that opens another are two.
            let second_question = first_word(&current).is_some_and(is_ask_opener)
                && opens_ask(&words)
                && !relative_clause(&words)
                && !offers_alternative(&current, &words);
            if (joined || second_question) && !current.is_empty() {
                clauses.push((std::mem::take(&mut current), questioned));
            }
            current.extend(words);
        }
        clauses.push((current, questioned));
    }
    clauses.retain(|(clause, _)| !clause.is_empty());
    clauses
}

/// "Or" and a yes-or-no question that offer a choice are one ask: "Would you
/// like to run it, or are you ready to move on?". It is a choice when the
/// clause before asks the candidate a yes-or-no question of its own ("would
/// you", "are there"), no question word opens it, and one side reads as an
/// offer: a wish ("would you like", "rather") before, or "else", "other",
/// "ready" or "confident" after. Two questions joined by "or" ("Does it
/// overflow, or can a reader see stale data?") stay two.
fn offers_alternative(current: &[String], words: &[String]) -> bool {
    let after = after_lead_ins(words);
    let yes_or_no = current.windows(2).any(|pair| {
        AUXILIARIES.contains(&pair[0].as_str()) && matches!(pair[1].as_str(), "you" | "there")
    });
    // "Like" as a wish, not a comparison ("inputs like these").
    let wish = current.windows(2).any(|pair| {
        matches!(pair[1].as_str(), "rather" | "want" | "prefer")
            || (pair[1] == "like" && matches!(pair[0].as_str(), "you" | "d" | "would"))
    });
    let offered = after
        .iter()
        .any(|word| matches!(word.as_str(), "else" | "other" | "ready" | "confident"));
    words.first().is_some_and(|word| word == "or")
        && after
            .first()
            .is_some_and(|word| AUXILIARIES.contains(&word.as_str()))
        && yes_or_no
        && !first_word(current).is_some_and(|word| ASK_OPENERS.contains(&word))
        && (wish || offered)
}

/// A part after a comma that "where" opens and a statement goes on ("the
/// example, where the input is [2, 7]", "where it is safe") describes what
/// came before it. A question puts an auxiliary first or inverts it with its
/// subject within a few words ("where does it fail", "where in memory is it
/// allocated").
fn relative_clause(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    let next = rest.iter().skip(1).take(4).collect::<Vec<_>>();
    let inverted = next.windows(2).any(|pair| {
        AUXILIARIES.contains(&pair[0].as_str())
            && matches!(
                pair[1].as_str(),
                "i" | "you" | "we" | "he" | "she" | "it" | "they" | "there" | "this" | "that"
            )
    });
    let auxiliary_first = next
        .first()
        .is_some_and(|word| AUXILIARIES.contains(&word.as_str()));
    rest.first().is_some_and(|word| word == "where") && !inverted && !auxiliary_first
}

/// The words of a clause after any lead-in such as "okay, so" or
/// acknowledgment such as "thanks", so "Thanks, what is the complexity?" opens
/// with "what".
fn after_lead_ins(words: &[String]) -> &[String] {
    let start = words
        .iter()
        .position(|word| {
            !LEAD_INS.contains(&word.as_str()) && !ACKNOWLEDGMENTS.contains(&word.as_str())
        })
        .unwrap_or(words.len());
    &words[start..]
}

/// The first word of a clause after any lead-in.
fn first_word(words: &[String]) -> Option<&str> {
    after_lead_ins(words).first().map(String::as_str)
}

fn is_ask_opener(word: &str) -> bool {
    ASK_OPENERS.contains(&word) || AUXILIARIES.contains(&word)
}

/// With no comma, an auxiliary can continue the first predicate ("and has no
/// duplicates"). A subject pronoun or existential "there" signals a new ask.
fn opens_coordinated_ask(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    if let [auxiliary, tail @ ..] = rest
        && AUXILIARIES.contains(&auxiliary.as_str())
    {
        return tail.first().is_some_and(|word| {
            matches!(
                word.as_str(),
                "i" | "you" | "we" | "he" | "she" | "it" | "they" | "there"
            )
        });
    }
    opens_ask(rest)
}

/// Whether words, after any lead-in, open an ask.
fn opens_ask(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    rest.first().is_some_and(|word| is_ask_opener(word))
        || ASK_PHRASES
            .iter()
            .any(|phrase| rest.get(..2).is_some_and(|pair| pair == *phrase))
}

/// The asks in `reply`, as clauses. A clause opened by a word that also opens
/// a statement (`QUESTION_ONLY_OPENERS`) is an ask only in a question.
fn asks(reply: &str) -> Vec<Vec<String>> {
    clauses(reply)
        .into_iter()
        .filter(|(clause, questioned)| {
            opens_ask(clause)
                && (*questioned
                    || !first_word(clause)
                        .is_some_and(|word| QUESTION_ONLY_OPENERS.contains(&word)))
        })
        .map(|(clause, _)| clause)
        .collect()
}

/// How many separate things `reply` asks the candidate for.
///
/// Counted by clause, not by question mark: a spoken "what is the edge case,
/// and what is the complexity" is two asks with one mark, and "Good. Tell me
/// the complexity." is one ask with none.
pub fn count_asks(reply: &str) -> usize {
    asks(reply).len()
}

/// Whether `reply` asks again something the candidate already answered.
///
/// `earlier` pairs each earlier Jim turn with the candidate turn that followed
/// it. A question counts as answered when that candidate turn had at least
/// eight words (`ANSWER_MIN_WORDS`) and did not ask to hear it again
/// (`REPEAT_REQUESTS`), and a new ask re-asks it when the two
/// share at least 60% of their content words (`REASK_OVERLAP`), unless it only
/// narrows it.
pub fn reasks_answered<J: AsRef<str>, A: AsRef<str>>(reply: &str, earlier: &[(J, A)]) -> bool {
    let answered = earlier
        .iter()
        .filter(|(_, answer)| {
            spelled_words(answer.as_ref()).len() >= ANSWER_MIN_WORDS
                && !asks_to_hear_again(answer.as_ref())
        })
        .flat_map(|(question, _)| asks(question.as_ref()))
        .map(|clause| content_of(&clause))
        .collect::<Vec<_>>();
    asks(reply).iter().any(|clause| {
        let words = content_of(clause);
        !words.is_empty()
            && answered
                .iter()
                .any(|earlier| says_again(&words, earlier, REASK_OVERLAP))
    })
}

#[cfg(test)]
#[path = "../../tests/unit/agent/turn_monitor.rs"]
mod tests;
