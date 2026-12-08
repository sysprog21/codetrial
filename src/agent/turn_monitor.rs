//! Rules that read one finished interviewer turn against what came before it.
//!
//! Plain functions over text. The behavior check in
//! `tests/interview_behavior.rs`
//! calls them here, and anything else that reads a turn is meant to as well:
//! two copies of a word list or a threshold is how two readers of one turn stop
//! agreeing about what Jim said. The thresholds are stated in
//! `docs/interviewer-quality.md`.

use super::Problem;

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

/// End words that also say "at least" or "at most" in any question ("Can you
/// at least give me a hint?", "What's the most efficient approach?"), so they
/// choose an end but do not make a question a bound question on their own.
const LOOSE_ENDS: &[&str] = &["least", "most"];

/// Auxiliary verbs that can introduce an inverted question.
const AUXILIARIES: &[&str] = &[
    "is", "are", "do", "does", "did", "can", "could", "would", "will", "should", "have", "has",
];

/// Subject pronouns, and existential "there", that follow an auxiliary when it
/// opens a question ("could you", "is there").
const SUBJECTS: &[&str] = &["i", "you", "we", "he", "she", "it", "they", "there"];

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
/// The smallest figure that identifies a limit, so the zero in `0 <= amount`
/// does not make every "zero" a leak.
const LIMIT_FLOOR: u64 = 100;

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
fn content_of(words: &[String]) -> Vec<String> {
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
/// and `;`, into parts at commas, colons before a space and em dashes, and on
/// "and" or "or" between asks. A condition and the ask after it ("If the list
/// is empty, what do you return?") are one clause, with the ask first, and so
/// are a leading part that asks nothing and the question after it ("Before we
/// wrap up, could you ...?"). Each clause carries whether its sentence ends
/// with a question mark.
fn clauses(reply: &str) -> Vec<(Vec<String>, bool)> {
    let mut clauses = Vec::new();
    for sentence in reply.split_inclusive(['.', '?', '!', ';']) {
        let questioned = sentence.trim_end().ends_with('?');
        let mut current: Vec<String> = Vec::new();

        // A colon before a space or an em dash sets a question apart as a comma
        // does: "but I can ask: what kind of structure ...?". A colon inside a
        // name stays, so `std::is_sorted` is no break.
        let parts: Vec<Vec<String>> = sentence
            .replace(": ", ", ")
            .split([',', '\u{2014}'])
            .flat_map(coordinated_parts)
            .collect();

        // Whether a later part of the sentence opens an ask of its own, not
        // counting one that "and" or "or" joins on.
        let asked_later: Vec<bool> = (0..parts.len())
            .map(|at| {
                parts[at + 1..].iter().any(|part| {
                    !matches!(part.first().map(String::as_str), Some("and" | "or"))
                        && opens_ask(part)
                        && !relative_clause(part)
                })
            })
            .collect();
        for (words, asked_later) in parts.into_iter().zip(asked_later) {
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
            //
            // A question mark lets any leading part that asks nothing stand
            // where a condition does: in "Before we wrap up, could you explain
            // the complexity?" or "To confirm, what is the total?", the ask
            // after the comma is the sentence's question, and left behind a
            // part that opens no ask it would go uncounted. A sentence without
            // one keeps its order ("Before we start, let's restate the task."),
            // and a "where" part that describes stays behind what it describes.
            // So does a part that opens like an ask but goes on as a statement
            // when a later part asks: in "You used a hash map, which gives
            // constant lookups, so what does it cost?" the question is the last
            // part. A part that plainly asks ("could you", "how does") leads.
            let condition_clause = after_lead_ins(&current);
            let fronted = questioned
                && !condition_clause.is_empty()
                && !opens_ask(&current)
                && !relative_clause(&words)
                && (!asked_later || plainly_asks(&words));
            let after_condition = !joined
                && (fronted
                    || condition_clause
                        .first()
                        .is_some_and(|word| CONDITIONS.contains(&word.as_str()))
                        && !condition_clause
                            .get(1)
                            .is_some_and(|word| is_ask_opener(word)))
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
/// "ready", "confident" or "comfortable" after. Two questions joined by "or"
/// ("Does it overflow, or can a reader see stale data?") stay two. So does a
/// question word's question with an offer after it, whether or not a part
/// that asks nothing came first: "Before we start, how would you handle it,
/// or are you ready to test?" is two, as it is without "Before we start".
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
    let offered = after.iter().any(|word| {
        matches!(
            word.as_str(),
            "else" | "other" | "ready" | "confident" | "comfortable"
        )
    });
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

/// Whether a part plainly asks by how it opens: an auxiliary before its subject
/// ("could you", "is there"), a question word before an auxiliary ("how does",
/// "what is"), "explain", "describe" or a request such as "tell me". "Which
/// gives constant lookups" and "has duplicates adjacent" open like an ask but
/// go on as statements.
fn plainly_asks(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    match rest {
        [first, second, ..] if AUXILIARIES.contains(&first.as_str()) => {
            SUBJECTS.contains(&second.as_str())
        }
        [first, ..] if matches!(first.as_str(), "explain" | "describe") => true,
        [first, second, ..] if ASK_OPENERS.contains(&first.as_str()) => {
            AUXILIARIES.contains(&second.as_str())
        }
        _ => ASK_PHRASES
            .iter()
            .any(|phrase| rest.get(..2).is_some_and(|pair| pair == *phrase)),
    }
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
        return tail
            .first()
            .is_some_and(|word| SUBJECTS.contains(&word.as_str()));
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
pub fn asks_about_size(line: &str) -> bool {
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
fn bare_words(text: &str) -> Vec<String> {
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
pub fn asks_for_bound(candidate_line: &str) -> bool {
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
    sentence.trim_end().ends_with('?') || !asks(sentence).is_empty() || request || indirect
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
pub fn stated_figures(text: &str) -> Vec<i64> {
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
pub fn volunteers_limit(problem: &Problem, candidate_line: &str, reply: &str) -> Option<i64> {
    if asks_for_bound(candidate_line) {
        return None;
    }
    states_limit(problem, reply)
}

/// The first limit figure (one of at least 100, either sign) that `reply`
/// states. A limit one under a power of two (`2^31 - 1`) is said as that power
/// (`2^31`) as often as it is said exactly, so the power counts too.
pub fn states_limit(problem: &Problem, reply: &str) -> Option<i64> {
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
struct Bound {
    subject: Vec<String>,
    low: Option<i64>,
    high: Option<i64>,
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
fn bound(line: &str) -> Option<Bound> {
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
    let subject = content_of(&words)
        .into_iter()
        .filter(|word| !word.is_empty() && !is_digits(word))
        .collect();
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
fn hedged_figures(reply: &str) -> Vec<i64> {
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
pub fn vague_bound(problem: &Problem, candidate_line: &str, reply: &str) -> bool {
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

#[cfg(test)]
#[path = "../../tests/unit/agent/turn_monitor.rs"]
mod tests;
