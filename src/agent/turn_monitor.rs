//! Rules that read one finished interviewer turn against what came before it.
//!
//! Plain functions over text. The behavior check in
//! `tests/interview_behavior.rs` calls them here, and anything else that reads
//! a turn is meant to as well: two copies of a word list or a threshold is how
//! two readers of one turn stop agreeing about what Jim said. The rules about
//! limits, which nothing in a live interview reads, are the check's own, in
//! `tests/common/limits.rs`. The thresholds are stated in
//! `docs/interviewer-quality.md`.

use std::ops::Range;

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
    "a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "is", "are", "was", "be", "it",
    "its", "this", "that", "these", "those", "you", "your", "we", "i", "me", "my", "do", "does",
    "did", "can", "could", "would", "will", "should", "what", "how", "why", "s", "t", "if",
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

/// Tags after a statement, which ask for no answer beyond a yes: "right?",
/// "correct?", "isn't it?". "Right", "okay" and "sure" are lead-ins as well,
/// and
/// "yeah" and "yes" acknowledgments, but "so" or "and" alone is no tag.
const TAGS: &[&[&str]] = &[
    &["right"],
    &["okay"],
    &["ok"],
    &["sure"],
    &["yeah"],
    &["yes"],
    &["correct"],
    &["no"],
    &["agreed"],
    &["isn", "t", "it"],
    &["don", "t", "you", "think"],
];

/// Question words that open a statement's subject or an object when a subject
/// or a noun phrase follows straight after ("what you have", "how it works").
const QUESTION_WORDS: &[&str] = &["what", "how", "why", "where", "who"];

/// Auxiliary verbs that can introduce an inverted question.
const AUXILIARIES: &[&str] = &[
    "is", "are", "do", "does", "did", "can", "could", "would", "will", "should", "have", "has",
];

/// Subject pronouns, and existential "there", that follow an auxiliary when it
/// opens a question ("could you", "is there").
const SUBJECTS: &[&str] = &["i", "you", "we", "he", "she", "it", "they", "there"];

/// Words that open a noun phrase, such as the subject in "could the loop".
const DETERMINERS: &[&str] = &[
    "the", "a", "an", "this", "that", "these", "those", "your", "its", "their",
];

/// Words that open a part but no noun phrase that could be the subject of a
/// later part's verb: prepositions and conjunctions ("before we wrap up", "to
/// confirm", "as you said") and openers such as "say" or "finally".
const NO_NOUN_OPENERS: &[&str] = &[
    "before", "after", "to", "looking", "in", "on", "at", "as", "for", "with", "without", "during",
    "while", "since", "until", "unless", "because", "though", "although", "from", "by", "say",
    "finally", "lastly", "here", "just", "like",
];

/// Words that open an opening, which leads a question, rather than an aside
/// about a subject: "before we wrap up", "to confirm", "looking at your code",
/// "one last thing", "quick question", "final question", "first".
const OPENINGS: &[&str] = &[
    "before", "to", "looking", "one", "quick", "last", "final", "first", "finally", "lastly",
    "just", "here",
];

/// Last words that make a part opened by a word in `OPENINGS` an opening rather
/// than a noun phrase, words that name a remark: "one more thing", "last
/// question", "quick check", "final thought", "one more detail", "last one",
/// "first things first", "first off", "quick follow-up". A subject they head
/// reads as an opening too ("One detail, as you said, is the base case").
const OPENING_ENDS: &[&str] = &[
    "thing",
    "question",
    "point",
    "note",
    "off",
    "up",
    "check",
    "thought",
    "detail",
    "remark",
    "aside",
    "clarification",
    "item",
    "one",
    "first",
    "comment",
    "word",
    "request",
    "nitpick",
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
    "sure", "well", "next", "nice", "but",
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

/// Split a comma-delimited part at a colon before a space, or an en or em dash,
/// that sets a question apart from words that ask nothing: "but I can ask: what
/// kind of structure ...?". Words that already ask run on through the mark
/// ("Can you clarify one thing: is the input sorted?"), also when they came in
/// an earlier part of the sentence (`asked`: "Can you clarify, for example: is
/// the input sorted?"), and so do lead-ins alone. A "where" part after other
/// words, in an earlier part of the sentence (`opened`) or before an earlier
/// mark, asks nothing (`opens_ask_after`), so a mark after it still sets the
/// question apart. Neither is a colon inside a name such as `std::is_sorted`,
/// nor a hyphen, which the labelled replies use as a minus ("amount - token"),
/// nor a mark inside inline code (`lambda x: is_valid(x)`).
fn marked_parts(part: &str, asked: bool, opened: bool) -> Vec<&str> {
    if asked {
        return vec![part];
    }
    let mut parts = Vec::new();
    let mut from = 0;
    for (at, mark) in marks_outside_code(part, &[':', '\u{2013}', '\u{2014}']) {
        let after = at + mark.len_utf8();
        if mark == ':' && !part[after..].starts_with(char::is_whitespace) {
            continue;
        }
        let before = spelled_words(&part[from..at]);
        if !after_lead_ins(&before).is_empty() && !opens_ask_after(&before, opened || from > 0) {
            parts.push(&part[from..at]);
            from = after;
        }
    }
    parts.push(&part[from..]);
    parts
}

/// Each of `marks` in `text` with its byte offset, leaving out those inside
/// inline code. A backtick with no other after it opens no code.
fn marks_outside_code(text: &str, marks: &[char]) -> Vec<(usize, char)> {
    let mut found = Vec::new();
    let mut in_code = false;
    for (at, c) in text.char_indices() {
        if c == '`' && (in_code || text[at + 1..].contains('`')) {
            in_code = !in_code;
        } else if marks.contains(&c) && !in_code {
            found.push((at, c));
        }
    }
    found
}

/// `text` split at each of `marks` outside inline code (`marks_outside_code`),
/// with the mark kept at the end of its piece when `inclusive`. The comma in
/// "Looking at
/// `helper(nums, is_sorted)`, what does it return?" and the period in
/// `self.helper` belong to the code, and a name after either would open a part
/// of its own (`spelled_words` reads `is_sorted` as "is sorted"), as
/// `marked_parts` leaves the colons of `std::is_sorted` alone.
fn outside_code<'a>(text: &'a str, marks: &[char], inclusive: bool) -> Vec<&'a str> {
    let mut parts = Vec::new();
    let mut from = 0;
    for (at, c) in marks_outside_code(text, marks) {
        let end = at + c.len_utf8();
        parts.push(&text[from..if inclusive { end } else { at }]);
        from = end;
    }
    if !inclusive || from < text.len() {
        parts.push(&text[from..]);
    }
    parts
}

/// One sentence or joined clause of a reply, as words.
struct Clause {
    words: Vec<String>,
    /// Where in `words` an opening said before the ask now stands: it is said
    /// with the ask, but is not the ask itself. A condition is part of the ask,
    /// so it is not set apart here.
    moved: Range<usize>,
    /// Where in `words` each part stands that "which" or "whose" opens and that
    /// only describes what is asked ("which handles duplicates"). It says what
    /// the ask is about and asks nothing narrower, so a re-ask is read without
    /// it. A "where" or "when" part stays, as a condition does: "when the list
    /// is empty" narrows what is asked.
    described: Vec<Range<usize>>,
    /// Whether the sentence ends with a question mark.
    questioned: bool,
}

impl Clause {
    /// The words of the ask, without a part that only describes.
    fn asked_words(&self) -> Vec<String> {
        self.words_without(false)
    }

    /// The words of the ask, without an opening moved behind it or a part that
    /// only describes.
    fn own_words(&self) -> Vec<String> {
        self.words_without(true)
    }

    fn words_without(&self, opening: bool) -> Vec<String> {
        self.words
            .iter()
            .enumerate()
            .filter(|(at, _)| {
                !(opening && self.moved.contains(at))
                    && !self.described.iter().any(|part| part.contains(at))
            })
            .map(|(_, word)| word.clone())
            .collect()
    }
}

/// One comma part of a sentence, with what `clauses` reads about the parts
/// around it. Each is named and gathered in one pass (`read_parts`), so no two
/// of them can be paired with the wrong part.
struct Part {
    words: Vec<String>,
    /// Whether the part opens an ask where it stands (`opens_ask`). An
    /// instruction that "and" or "but" joins on after a part that asks
    /// (`joined_instruction`) does not: "Could you test it, and do that and the
    /// empty case too?" is one ask, while "And do this loop and the next loop
    /// share state?" asks, since nothing before it does.
    asks: bool,
    /// Whether a later part asks for itself (`read_parts`), not counting one
    /// that "and" or "or" joins on: "which approach is faster, and why would
    /// you pick it?" is two asks, so the second is no sign that the first is
    /// an aside.
    asked_later: bool,
    /// Whether a later part asks for itself, joined on by "and" or "or" or not,
    /// for a "but" part that goes on only where something asks (`goes_on`).
    asks_after: bool,
    /// Whether a later part is a tag (`is_tag`): a description before it stays
    /// behind (`aside`), as it does before a later ask.
    tag_after: bool,
    /// Whether no part before it could hold a subject that an auxiliary
    /// opening it would be the verb of (`holds_subject`).
    no_subject_before: bool,
}

/// Read each part of a sentence against the others (`Part`). A part asks for
/// itself when it opens an ask where it stands and is no "where" or "when"
/// part that only describes, so in "To confirm, which value is returned, when
/// the input list is empty?" the question leads.
fn read_parts(parts: &[Vec<String>]) -> Vec<Part> {
    let mut asks: Vec<bool> = Vec::with_capacity(parts.len());
    for words in parts {
        let instruction = joined_instruction(words) && asks.contains(&true);
        asks.push(!instruction && opens_ask(words));
    }
    let asks_itself = |at: usize| asks[at] && !describes(&parts[at], &["where", "when"]);
    (0..parts.len())
        .map(|at| Part {
            words: parts[at].clone(),
            asks: asks[at],
            asked_later: (at + 1..parts.len()).any(|later| {
                !matches!(parts[later].first().map(String::as_str), Some("and" | "or"))
                    && asks_itself(later)
            }),
            asks_after: (at + 1..parts.len()).any(asks_itself),
            tag_after: parts[at + 1..].iter().any(|later| is_tag(later)),
            no_subject_before: (0..at).all(|before| !holds_subject(parts, before, at)),
        })
        .collect()
}

/// Each sentence or joined clause of `reply`: split on `.`, `?`, `!` and `;`,
/// into parts at commas, colons and en or em dashes (`marked_parts`), and on
/// "and" or "or" between asks. A condition and the ask after it ("If the list
/// is empty, what do you return?") are one clause, with the ask first, and so
/// are a leading part that asks nothing and the question after it ("Before we
/// wrap up, could you ...?").
fn clauses(reply: &str) -> Vec<Clause> {
    let mut clauses = Vec::new();
    for sentence in outside_code(reply, &['.', '?', '!', ';'], true) {
        let questioned = sentence.trim_end().ends_with('?');
        let mut current: Vec<String> = Vec::new();

        // Whether the part that `current` opens with, after any lead-ins, asks
        // through a phrase with words of its own (`asks_by_phrase`).
        let mut phrase_led = false;
        let mut moved = 0..0;
        // Where in `current` a part that a condition opens begins.
        let mut condition_at = None;

        // Whether, since that condition, nothing but the condition itself, an
        // aside in it or a "but" part that goes on it has come: a part with a
        // subject of its own ("it returns zero") closes it (`goes_on`), unless
        // "and" or "or" joins it on as more of the condition ("or it has one
        // item").
        let mut condition_holds = false;
        // Where in `current` each part that only describes stands.
        let mut described: Vec<Range<usize>> = Vec::new();

        // Whether an earlier part of the sentence opened an ask, so that a mark
        // after it sets nothing apart. It is read from the pieces that
        // `marked_parts` returned, since a part may open with words set off by
        // a mark of its own ("One last thing: can you clarify, for example: is
        // the input sorted?"), and a "where" piece after other words opens no
        // ask (`opens_ask_after`).
        let mut asked = false;
        // Whether a piece with words beyond lead-ins came before.
        let mut opened = false;
        let parts: Vec<Vec<String>> = outside_code(sentence, &[','], false)
            .into_iter()
            .flat_map(|part| {
                let marked = marked_parts(part, asked, opened);
                for piece in &marked {
                    let words = spelled_words(piece);
                    asked = asked || opens_ask_after(&words, opened);
                    opened = opened || !after_lead_ins(&words).is_empty();
                }
                marked
            })
            .flat_map(coordinated_parts)
            .collect();

        for part in read_parts(&parts) {
            let words = &part.words;

            // The words of the ask so far, without an opening moved behind it:
            // a wish in the opening ("Since you would rather use a map, can you
            // bound the memory, or does it leak entries?") offers nothing.
            let ask: Vec<String> = current
                .iter()
                .enumerate()
                .filter(|(at, _)| !moved.contains(at))
                .map(|(_, word)| word.clone())
                .collect();
            let joined = matches!(words.first().map(String::as_str), Some("and" | "or"))
                && part.asks
                && !offers_alternative(&ask, words);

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
            //
            // After either, a part that opens like an ask but goes on as a
            // statement stays behind when a later part asks: in "You used a
            // hash map, which gives constant lookups, so what does it cost?"
            // the question is the last part. A part that plainly asks ("could
            // you", "how does") leads, and so does one that opens with an
            // auxiliary when no part before it could hold the subject that
            // auxiliary would be the verb of (`no_subject_before`): "If the
            // list is empty, is the input sorted, what does it return?" and
            // "Before we wrap up, does the loop stop, what does it return?" are
            // two asks each, and so is "Honestly, is the input sorted, what
            // does it return?", while in "The sort, once it runs, is the
            // bottleneck, so how would you speed it up?" and "Binary search, as
            // you said, is O(log n), so what is the total cost?" the part goes
            // on the subject before it.
            let aside = (part.asked_later || part.tag_after)
                && !plainly_asks(words)
                && !(part.no_subject_before
                    && first_word(words).is_some_and(|word| AUXILIARIES.contains(&word)));
            let condition_clause = after_lead_ins(&current);
            let opens_condition = condition_clause
                .first()
                .is_some_and(|word| CONDITIONS.contains(&word.as_str()));

            // A clause opens as an ask by a word that opens one or by a phrase
            // with words in its own part (`phrase_led`). An aside after "tell
            // me" is not what it asks for, so a bare phrase with an aside asks
            // nothing, as any other opening that asks nothing, and the first
            // question after it leads: "Tell me, in your own words, what does
            // the function return?" is one ask, and "Tell me, in your own
            // words, what does the function return, how much memory does it
            // use?" is two, as it is without "tell me". `fronted` and `asks_on`
            // read this one answer, so neither takes the clause as asking while
            // the other does not.
            let current_asks = opens_ask(&current)
                && !states_by_question_word(&current)
                && (first_word(&current).is_some_and(is_ask_opener) || phrase_led);
            let fronted = questioned
                && !condition_clause.is_empty()
                && !current_asks
                && !relative_clause(words);

            // A "but" part that opens with an auxiliary but does not plainly
            // ask (`plainly_asks`) goes on the predicate before it ("what
            // happens if the array is sorted, but has duplicates?", "what
            // happens if the worker retries, but does the same work twice?"),
            // so it opens no second ask, and after a condition it stays with
            // the condition rather than becoming its question ("If the list is
            // sorted, but has duplicates, what does it return?" is one ask). It
            // goes on only where something before it asks or sets a condition,
            // or a later part asks (`asks_after`): after a plain statement it
            // is the question, as after "so" ("That works, but does the loop
            // stop?"), at the cost of a tag ("Your loop is fast, but has a bug,
            // right?" counts as one). In a question a statement after the
            // condition closes it (`condition_holds`), so "If the list is
            // empty, it returns zero, but does the loop stop?" is one ask;
            // without a question mark the condition holds the part still ("If
            // the list is empty, it returns zero, but is still slow." asks
            // nothing).
            let condition_open = condition_at.is_some() && (condition_holds || !questioned);
            let goes_on = (current_asks || condition_open || part.asks_after)
                && words.first().is_some_and(|word| word == "but")
                && match after_lead_ins(words) {
                    [auxiliary, _, ..] => {
                        AUXILIARIES.contains(&auxiliary.as_str()) && !plainly_asks(words)
                    }
                    _ => false,
                };
            let starts_condition = after_lead_ins(words)
                .first()
                .is_some_and(|word| CONDITIONS.contains(&word.as_str()));
            let after_condition = !joined
                && !aside
                && !goes_on
                && (fronted
                    || opens_condition
                        && !condition_clause
                            .get(1)
                            .is_some_and(|word| is_ask_opener(word)))
                && part.asks;
            if after_condition {
                let condition = std::mem::take(&mut current);

                // A condition stays part of what is asked, so only an opening
                // that asks nothing is set apart from the ask's own words, and
                // only the words before a condition after it: "if the list is
                // empty" stays in the ask of "Before we move on, if the list is
                // empty, what does it return?".
                if !opens_condition {
                    let opening = condition_at.take().unwrap_or(condition.len());
                    moved = words.len()..words.len() + opening;
                }
                // A part that only describes moves with the condition it is in.
                for part in &mut described {
                    *part = part.start + words.len()..part.end + words.len();
                }
                phrase_led = asks_by_phrase(after_lead_ins(words));
                condition_holds = false;
                current.extend(part.words);
                current.extend(condition);
                continue;
            }

            // "When does it stop, what does it return?" and "Tell me the time
            // complexity, what is the space complexity?": a clause that opens
            // as an ask (`current_asks`) and a part after its comma that opens
            // another are two. A part that "which", "whose" or "when" opens and
            // that only describes ("could you explain the loop, which handles
            // duplicates?") stays with the question, as a "where" part does.
            // "Who" asks ("what does it return, who calls it?"): one that
            // describes rarely follows a question about code. A "which" or
            // "whose" part that describes is noted, so a re-ask leaves it out,
            // also one held back as an aside ("If the input, which is sorted,
            // holds one item, what does it return?").
            let asks_on = current_asks && part.asks && !goes_on;
            let second_question = asks_on
                && !describes(words, &["where", "which", "whose", "when"])
                && !offers_alternative(&ask, words);
            if (joined || second_question) && !current.is_empty() {
                clauses.push(Clause {
                    words: std::mem::take(&mut current),
                    moved: std::mem::take(&mut moved),
                    described: std::mem::take(&mut described),
                    questioned,
                });
            } else if (asks_on || aside) && describes(words, &["which", "whose"]) {
                described.push(current.len()..current.len() + words.len());
            }
            if condition_at.is_none() && starts_condition {
                condition_at = Some(current.len());
            }
            if starts_condition {
                condition_holds = true;
            } else if !goes_on
                && !matches!(words.first().map(String::as_str), Some("and" | "or"))
                && first_word(words).is_some_and(opens_subject)
            {
                condition_holds = false;
            }

            // A part opens `current` when nothing but lead-ins came before it,
            // so "Okay, tell me the time complexity, what is the space
            // complexity?" is two asks, as it is without "Okay".
            if after_lead_ins(&current).is_empty() {
                phrase_led = asks_by_phrase(after_lead_ins(words));
            }
            current.extend(part.words);
        }
        clauses.push(Clause {
            words: current,
            moved,
            described,
            questioned,
        });
    }
    clauses.retain(|clause| !clause.words.is_empty());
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
/// `current` comes without an opening moved behind the ask (`moved`), so a
/// wish there offers nothing.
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
    describes(words, &["where"])
}

/// Whether one of `openers` opens `words` as a description rather than a
/// question: no auxiliary inverts with its subject in the next four words
/// ("which uses two pointers", but not "which inputs would you pick"), and
/// none comes straight after "where" or "when" ("where is it allocated", "when
/// does it stop"). "Which" and "whose" ask only by inverting, as `plainly_asks`
/// reads them, so "which is quadratic" describes. After "where" only a pronoun
/// inverts (`before_pronoun`): in "where both branches do the same work" the
/// subject comes first, and "do the same work" is its verb and object.
fn describes(words: &[String], openers: &[&str]) -> bool {
    let rest = after_lead_ins(words);
    let Some(first) = rest.first().filter(|word| openers.contains(&word.as_str())) else {
        return false;
    };
    let auxiliary_first = matches!(first.as_str(), "where" | "when")
        && rest
            .get(1)
            .is_some_and(|word| AUXILIARIES.contains(&word.as_str()));
    let subject: fn(&str, &str, &[String]) -> bool = if first.as_str() == "where" {
        before_pronoun
    } else {
        before_subject
    };
    !inverts(rest, subject) && !auxiliary_first
}

/// Whether an auxiliary comes straight before its subject, as `subject` reads
/// one, in the four words after the first, as in a question ("which approach
/// would you pick", "which case does the loop miss", "where in memory is it
/// allocated") and not in a description ("which is O(n log n)"). Straight after
/// "which" or "whose", "do", "does" or "did" before a noun phrase is their own
/// verb, with "which" its subject ("which does the merging"), so that pair does
/// not invert; a later one still can.
fn inverts(words: &[String], subject: fn(&str, &str, &[String]) -> bool) -> bool {
    let next = words.iter().skip(1).take(4).collect::<Vec<_>>();
    let which = matches!(words.first().map(String::as_str), Some("which" | "whose"));
    next.windows(2).enumerate().any(|(at, pair)| {
        let verb = which
            && at == 0
            && matches!(pair[0].as_str(), "do" | "does" | "did")
            && DETERMINERS.contains(&pair[1].as_str());
        !verb && subject(pair[0], pair[1], &words[at + 3..])
    })
}

/// Whether `auxiliary` is an auxiliary verb that comes straight before `word`
/// as its subject, as a question puts it: a pronoun, "this", "that" or "there"
/// (`before_pronoun`), or a word that opens a noun phrase ("does the loop").
/// After "is", "are", "have" or "has" only the first kind counts, since "is the
/// fastest" and "has the same length" go on as statements, and neither counts
/// after the "do" of an instruction (`imperative_do`: "do this in place"). Both
/// `inverts` and `plainly_asks` read a subject here, so they cannot disagree.
fn before_subject(auxiliary: &str, word: &str, after: &[String]) -> bool {
    before_pronoun(auxiliary, word, after)
        || (AUXILIARIES.contains(&auxiliary)
            && !matches!(auxiliary, "is" | "are" | "have" | "has")
            && !imperative_do(auxiliary, word, after)
            && DETERMINERS.contains(&word))
}

/// Whether `auxiliary` is an auxiliary verb that comes straight before a
/// pronoun, "this", "that" or "there" as its subject ("could you", "is there",
/// "is that"), and not the "do" of an instruction (`imperative_do`).
fn before_pronoun(auxiliary: &str, word: &str, after: &[String]) -> bool {
    AUXILIARIES.contains(&auxiliary)
        && (SUBJECTS.contains(&word) || matches!(word, "this" | "that"))
        && !imperative_do(auxiliary, word, after)
}

/// Whether `auxiliary` and `word` are the verb and object of an instruction,
/// as in "do it step by step" or "do that without extra memory": a question
/// puts "does" before "it", "he" or "she". After "do", "this" or "that" opens a
/// question's subject only when the words after it (`after`) make that subject
/// plural (`plural_subject`: "do this function and its helper both mutate the
/// list"). An instruction's object can be plural too ("and do that and the
/// empty case too"), so a part that "and" or "but" joins on after a part that
/// asks is read by its place instead (`joined_instruction`).
fn imperative_do(auxiliary: &str, word: &str, after: &[String]) -> bool {
    auxiliary == "do"
        && match word {
            "it" | "he" | "she" => true,
            "this" | "that" => !plural_subject(after),
            _ => false,
        }
}

/// Whether the words after "this" or "that" make a plural subject of it: two
/// noun phrases joined by "and" or "or", the second with a determiner ("this
/// loop and the next loop", "this and the previous loop"), or a bare noun
/// (`bare_noun`: "this loop and recursion") when the first has a noun of its
/// own before the conjunction, since a bare word straight after "this and" is
/// mostly an instruction's next verb ("do this and return the index"). It is
/// read only up to a word that opens no noun phrase (`NO_NOUN_OPENERS`), so "do
/// that for the left half and the right half" stays an instruction, or a
/// possessive straight after the noun ("this function's callers"), not a later
/// one ("do that so it's faster").
fn plural_subject(after: &[String]) -> bool {
    let end = after
        .iter()
        .position(|word| NO_NOUN_OPENERS.contains(&word.as_str()))
        .unwrap_or(after.len());
    after[..end].windows(2).enumerate().any(|(at, pair)| {
        matches!(pair[0].as_str(), "and" | "or")
            && (DETERMINERS.contains(&pair[1].as_str()) || (at > 0 && bare_noun(&pair[1])))
    }) || after.get(1).is_some_and(|word| word == "s")
}

/// Whether a word after "and" or "or" can open a noun phrase without a
/// determiner, as a technique's name does ("binary search", "recursion"): it
/// is no lead-in ("and then"), no word that opens an ask ("and explain") and
/// not the first word of an ask phrase ("and tell me").
fn bare_noun(word: &str) -> bool {
    !LEAD_INS.contains(&word)
        && !is_ask_opener(word)
        && !ASK_PHRASES.iter().any(|phrase| phrase[0] == word)
}

/// Whether a part that "and" or "but" joins on opens with "do this" or "do
/// that", which after a part that asks is an instruction whatever follows
/// (`read_parts`): in "Could you test it, and do that and the empty case too?"
/// the object is plural, as a question's subject can be, so the part's place
/// decides, not the words after the object. Where nothing before it asks, the
/// words after the object decide (`plural_subject`), as they do for "do this"
/// that opens the sentence: "That works, but do this loop and recursion use
/// the same memory?" and "Do this loop and recursion use the same memory?" ask.
fn joined_instruction(words: &[String]) -> bool {
    matches!(words.first().map(String::as_str), Some("and" | "but"))
        && matches!(after_lead_ins(words), [first, second, ..]
            if first == "do" && matches!(second.as_str(), "this" | "that"))
}

/// Whether a part plainly asks by how it opens: an auxiliary before its subject
/// (`before_subject`: "could you", "could the algorithm"), but not "do", "does"
/// or "did" before a noun phrase, which is mostly a statement's verb ("this" or
/// "that" after them is still a subject: "does that make sense"); "what",
/// "how", "why", "where" or "who" not straight before a subject ("how does",
/// "what inputs", "who retries"), "when" before an auxiliary, "which" or
/// "whose" before an auxiliary that inverts with its subject ("which approach
/// would you pick"), "explain", "describe", or a phrase that asks
/// (`asks_by_phrase`: "tell me the complexity"). "Which is fast", "what we call
/// the window", "has duplicates adjacent" and "does the real work" open like an
/// ask but go on as statements.
fn plainly_asks(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    match rest {
        [first, second, after @ ..] if AUXILIARIES.contains(&first.as_str()) => {
            before_subject(first, second, after)
                && !(matches!(first.as_str(), "do" | "does" | "did")
                    && DETERMINERS.contains(&second.as_str())
                    && !matches!(second.as_str(), "this" | "that"))
        }
        [first, second, ..] if QUESTION_WORDS.contains(&first.as_str()) => {
            !opens_subject(second) || elides_verb(first, second)
        }
        [first, second, ..] if first == "when" => AUXILIARIES.contains(&second.as_str()),
        [first, ..] if matches!(first.as_str(), "which" | "whose") => inverts(rest, before_subject),
        [first, ..] => matches!(first.as_str(), "explain" | "describe") || asks_by_phrase(rest),
        [] => false,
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

/// Whether the comma part at `before` could hold the subject that an auxiliary
/// opening the part at `at` would be the verb of. After any lead-in, a part
/// that opens with a condition, a word that opens an ask, a word that opens no
/// noun phrase (`NO_NOUN_OPENERS`) or an ask phrase (`opens_with_phrase`: "Tell
/// me") cannot, and one that opens with a determiner or a subject pronoun ("The
/// sort", "you") can. A bare first word ("Binary search", "Excellent") is read
/// by what follows it. Straight before the auxiliary part it holds a subject
/// only when its own part has an auxiliary after it, a clause the auxiliary
/// part goes on ("Quicksort is in place, has no extra memory"), not an opener
/// ("Honestly, is the input sorted"). Further back it holds one when the part
/// after it is an aside, a condition among them ("Binary search, as you said,
/// is", "Binary search, once it runs, is"), and none when that part is an
/// opening (`OPENINGS`: "Excellent, before we wrap up, is the input sorted");
/// after an opening of its own ("One last thing", "Final question"), any part
/// but an aside counts as one too ("Final question, if the list is empty, is
/// the input sorted"). An opening of its own that is one word or ends in a word
/// that names it (`OPENING_ENDS`: "First", "One more thing", "Last question")
/// holds none whatever follows it ("One more thing, in the worst case, is the
/// loop quadratic"), which tells it from a noun phrase such as "One pass".
fn holds_subject(parts: &[Vec<String>], before: usize, at: usize) -> bool {
    let Some(word) = first_word(&parts[before]) else {
        return false;
    };
    if CONDITIONS.contains(&word)
        || is_ask_opener(word)
        || NO_NOUN_OPENERS.contains(&word)
        || opens_with_phrase(after_lead_ins(&parts[before]))
    {
        return false;
    }
    if opens_subject(word) {
        return true;
    }
    if before + 1 == at {
        return after_lead_ins(&parts[before])[1..]
            .iter()
            .any(|later| AUXILIARIES.contains(&later.as_str()));
    }
    let own = after_lead_ins(&parts[before]);
    if OPENINGS.contains(&word)
        && (own.len() == 1
            || own
                .last()
                .is_some_and(|last| OPENING_ENDS.contains(&last.as_str())))
    {
        return false;
    }
    !first_word(&parts[before + 1]).is_none_or(|next| {
        OPENINGS.contains(&next) || (OPENINGS.contains(&word) && !NO_NOUN_OPENERS.contains(&next))
    })
}

/// Whether a word opens a subject: a determiner or a subject pronoun ("the
/// sort", "it").
fn opens_subject(word: &str) -> bool {
    DETERMINERS.contains(&word) || SUBJECTS.contains(&word)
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

/// Whether words, after any lead-in, open an ask. An instruction that opens
/// with "do" (`imperative_do`) does not, so in "Could you explain the
/// invariant, and do it in one pass?" the part "and" joins on asks nothing. A
/// part's place in its sentence is read by `read_parts`.
fn opens_ask(words: &[String]) -> bool {
    let rest = after_lead_ins(words);
    if let [first, second, after @ ..] = rest
        && imperative_do(first, second, after)
    {
        return false;
    }
    rest.first().is_some_and(|word| is_ask_opener(word)) || asks_by_phrase(rest)
}

/// Whether words after any lead-in open with a phrase in `ASK_PHRASES` that
/// goes on: "tell me the complexity" asks, but "tell me" alone only leads the
/// question after it in ("Tell me, what is the complexity?"). Any word after
/// the phrase counts, an adverb too ("tell me honestly"). It reads one part:
/// the words of a later part are not the phrase's, so `clauses` keeps
/// whether the part that opens a clause asks so (`phrase_led`).
fn asks_by_phrase(rest: &[String]) -> bool {
    rest.len() > 2 && opens_with_phrase(rest)
}

/// Whether words open with a phrase in `ASK_PHRASES`, with words after it or
/// not: a bare "tell me" asks nothing (`asks_by_phrase`), yet it is still no
/// subject for a later auxiliary (`holds_subject`).
fn opens_with_phrase(rest: &[String]) -> bool {
    ASK_PHRASES
        .iter()
        .any(|phrase| rest.get(..2).is_some_and(|pair| pair == *phrase))
}

/// Whether words open an ask where they stand. A "where" part after other words
/// (`opened`) only describes them, as `relative_clause` reads it, so it opens
/// none: in "In the second example, where the input is empty, your loop exits
/// early, so one question: what does it return?" the question after the colon
/// is the ask. One that opens the sentence is its ask ("Where the input is
/// empty, for example: what does it return?").
fn opens_ask_after(words: &[String], opened: bool) -> bool {
    opens_ask(words) && (!opened || !relative_clause(words))
}

/// The asks in `reply`, as clauses. A clause opened by a word that also opens
/// a statement (`QUESTION_ONLY_OPENERS`), or by a question word straight before
/// a subject or a noun phrase (`question_word_subject`), is an ask only in a
/// question: "Walk me through your approach, how it handles duplicates.",
/// "But what you have is a good start." and "Walk me through your approach, why
/// the early return matters." ask nothing after "how", "what" or "why".
fn asks(reply: &str) -> Vec<Clause> {
    clauses(reply)
        .into_iter()
        .filter(|clause| {
            opens_ask(&clause.words)
                && (clause.questioned
                    || (!first_word(&clause.words)
                        .is_some_and(|word| QUESTION_ONLY_OPENERS.contains(&word))
                        && !question_word_subject(&clause.words)))
        })
        .collect()
}

/// Whether a part is a tag after a statement (`TAGS`), with nothing before it
/// but lead-ins: "right?", "and right?", "correct?". A bare "so" goes on to
/// what follows it ("so, one more thing: what does it return?").
fn is_tag(words: &[String]) -> bool {
    TAGS.iter().any(|tag| {
        words.len() >= tag.len() && {
            let (before, end) = words.split_at(words.len() - tag.len());
            end == *tag && after_lead_ins(before).is_empty()
        }
    })
}

/// Whether words open, after any lead-in, with a question word straight before
/// a subject or a noun phrase: "how it handles duplicates", "what you have",
/// "why the early return matters". Without a question mark such a clause is a
/// statement or an object (`asks`).
fn question_word_subject(words: &[String]) -> bool {
    matches!(after_lead_ins(words), [first, second, ..]
        if QUESTION_WORDS.contains(&first.as_str()) && opens_subject(second))
}

/// Whether a part, read in a question, opens as a statement by a question word
/// (`question_word_subject`), which `plainly_asks` reads as no ask: "how it
/// handles duplicates", "what you have". "Why" before a noun phrase asks there
/// with its verb left out (`elides_verb`).
fn states_by_question_word(words: &[String]) -> bool {
    question_word_subject(words)
        && !matches!(after_lead_ins(words), [first, second, ..] if elides_verb(first, second))
}

/// Whether "why" comes straight before a word in `DETERMINERS`, a question
/// with its verb left out ("why the early return", "why this approach"), where
/// another question word there opens a statement's subject ("what you have").
/// `states_by_question_word` and `plainly_asks` both read it, so they stay in
/// step; a sentence without a question mark does not (`question_word_subject`).
/// The cost is a "why" clause as a subject: "Why this is slow is clear,
/// but what would you change?" counts two.
fn elides_verb(first: &str, second: &str) -> bool {
    first == "why" && DETERMINERS.contains(&second)
}

/// The content words of each ask in `reply`, with the part moved behind it and
/// without, and never with a part that only describes; and the ask's own words
/// as spoken, after any lead-in, which tell apart two asks with no content
/// words of their own ("can you do that", "what does it do").
fn asked_content(reply: &str) -> Vec<(Vec<String>, Vec<String>, Vec<String>)> {
    asks(reply)
        .iter()
        .map(|ask| {
            let own = ask.own_words();
            (
                content_of(&ask.asked_words()),
                content_of(&own),
                after_lead_ins(&own).to_vec(),
            )
        })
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
/// narrows it. The asks have to share as much, and not only narrow, without an
/// opening said before them, or a long opening said twice would make a new
/// question a re-ask and a different one would hide a narrower probe; a
/// condition stays, since it is part of what is asked. A "which" or "whose"
/// part that only describes is left out of both, or its words would read as a
/// narrower probe. Two asks with no content words of their own are the same
/// only when they are said in the same words.
pub fn reasks_answered<J: AsRef<str>, A: AsRef<str>>(reply: &str, earlier: &[(J, A)]) -> bool {
    let answered = earlier
        .iter()
        .filter(|(_, answer)| {
            spelled_words(answer.as_ref()).len() >= ANSWER_MIN_WORDS
                && !asks_to_hear_again(answer.as_ref())
        })
        .flat_map(|(question, _)| asked_content(question.as_ref()))
        .collect::<Vec<_>>();
    asked_content(reply).iter().any(|(words, own, said)| {
        !words.is_empty()
            && answered.iter().any(|(earlier, earlier_own, earlier_said)| {
                // "Before we wrap up, what then?" has no content words of its
                // own to overlap, so it asks again only in the same words: "can
                // you do that" does not ask again "what does it do".
                says_again(words, earlier, REASK_OVERLAP)
                    && (said == earlier_said || says_again(own, earlier_own, REASK_OVERLAP))
            })
    })
}

#[cfg(test)]
#[path = "../../tests/unit/agent/turn_monitor.rs"]
mod tests;
