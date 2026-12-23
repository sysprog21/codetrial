//! The live monitor: the rules of the parent module read against each
//! interviewer turn as it is delivered, and the spoken figures it needs.
//! Observation only; `docs/interviewer-quality.md` says what it flags.

use super::{count_asks, reasks_answered, repeats_itself, uses_term};
use crate::agent::report::spelled_words;

/// What the live monitor notes about one delivered interviewer turn. It only
/// observes: nothing a prompt or a report reads changes with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MonitorFlag {
    /// It said an earlier turn again, or asked again what was answered.
    Repeat,
    /// It asked more than one thing at once.
    SeveralAsks,
    /// It said goodbye in a coding-only interview with more than
    /// [`EARLY_CLOSE_MINUTES`] still on the clock.
    EarlyClose,
    /// It told the candidate a time remaining more than a minute off the
    /// clock.
    WrongMinutes,
    /// It read a platform stage direction aloud.
    StageDirection,
}

impl MonitorFlag {
    /// The name the log line carries.
    pub fn kind(self) -> &'static str {
        match self {
            Self::Repeat => "repeat",
            Self::SeveralAsks => "several-asks",
            Self::EarlyClose => "early-close",
            Self::WrongMinutes => "wrong-minutes",
            Self::StageDirection => "stage-direction",
        }
    }
}

/// Minutes left past which a goodbye ends the interview early.
pub const EARLY_CLOSE_MINUTES: i64 = 5;

/// How far a spoken time remaining may stray from the clock, in minutes: the
/// candidate's timer shows whole minutes, and the turn takes a while to say.
const MINUTES_TOLERANCE: i64 = 1;

/// Phrases with which an interviewer ends the session, in a sentence that
/// asks nothing: "good luck debugging, what would you try?" is no goodbye.
///
/// Only phrases that end the session: "good luck" and "that's all" also open
/// a problem ("take your time, and good luck") or answer one ("that's all
/// correct"), and "let's wrap up" can mean a loop. The candidate being told
/// they are set ends nothing: "you're all set to start".
const CLOSING_WORDS: &[&str] = &[
    "thanks for your time",
    "thank you for your time",
    "thanks for coming in",
    "that's all the time",
    "that's all for today",
    "that's all we need today",
];

/// Phrases that close as [`CLOSING_WORDS`] do, each row beside the words that
/// take it back in its own sentence, unless [`NEXT_STEP_WORDS`] follow. A
/// take-back reaches no other row: "thanks for your time, and reach out if you
/// have any questions about next steps" is a goodbye.
const DONE_WORDS: &[(&[&str], &[&str])] = &[
    // The session ends where it stands, unless the close waits on more work or
    // is one of two choices. The subject is part of the phrase: "let's wrap up
    // here with the brute force and move on" ends nothing.
    (
        &[
            "we can wrap up here",
            "we'll wrap up here",
            "we will wrap up here",
        ],
        &[
            "or we",
            "wrap up here or",
            "wrap up here once",
            "wrap up here after",
        ],
    ),
    // Everything is covered, unless it is set for a step. The day is none.
    (
        &["we're all set", "we are all set"],
        &["all set to", "all set on", "all set for", "all set with"],
    ),
    (
        &["we're all set for today", "we are all set for today"],
        &["all set for today's"],
    ),
    // Nothing is left to ask, unless it is about a part of the work.
    (
        &[
            "i have no further questions",
            "i have no more questions",
            "i don't have any further questions",
            "i don't have any more questions",
            "i don't have further questions",
            "i do not have any further questions",
            "i do not have any more questions",
            "i do not have further questions",
        ],
        PART_WORDS,
    ),
];

/// Words that scope questions, asked or left to ask, to a part of the work.
const PART_WORDS: &[&str] = &[
    "questions about",
    "questions on",
    "questions regarding",
    "questions for this",
    "for me about",
    "for me on",
    "for me regarding",
];

/// Words that send the candidate to the work. From a [`DONE_WORDS`] sentence
/// on, they make it the end of a step: "we're all set. Go ahead and start
/// coding". Specific work phrases rather than bare "let's" or "start", which
/// also appear in goodbyes ("let's call it a day", "start your job search").
const NEXT_STEP_WORDS: &[&str] = &[
    "go ahead",
    "let's look",
    "let's start",
    "let's try",
    "let's move",
    "let's begin",
    "let's get started",
    "let's code",
    "let's implement",
    "start coding",
    "start whenever",
    "you can start coding",
    "you can start implementing",
    "you can start with",
    "feel free to start",
    "begin coding",
    "move on",
];

/// A reference to the end can also describe a plan ("after the test") or an
/// instruction ("when we've reached the end"). Require a whole closing clause.
const END_DECLARATIONS: &[&str] = &[
    "let's end the interview",
    "let us end the interview",
    "we'll end the interview",
    "we will end the interview",
    "this is the end of the interview",
    "that's the end of the interview",
    "that is the end of the interview",
    "we've reached the end of the interview",
    "we have reached the end of the interview",
];

/// Words that take back a closing phrase in their own sentence: "this isn't
/// the end of the interview", "we don't need to end the interview yet", "we
/// don't need to wrap up yet". Read per sentence, so "you still have time to
/// practice" in one sentence does not take back "thanks for your time" in the
/// next.
const NOT_CLOSING_WORDS: &[&str] = &[
    "isn't the end",
    "is not the end",
    "don't need to end",
    "do not need to end",
    "no need to end",
    "don't need to wrap up",
    "do not need to wrap up",
    "no need to wrap up",
    "still have time",
];

/// Words of a question that asks only whether the candidate has more: "do you
/// have any questions for me?", "is there anything else you'd like to
/// discuss?". It asks nothing about the work, so it does not keep a closing
/// turn open the way "what would you try?" does.
const HAND_BACK_WORDS: &[&str] = &[
    "questions for me",
    "questions do you have for me",
    "any questions",
    "final questions",
    "other questions",
    "more questions",
    "anything else",
    "anything you'd like",
    "anything you would like",
];

/// Words that make such a question a goodbye of its own when a clause of it
/// ends on them: "anything else before we wrap up?". With more after them they
/// name the end of a step: "before we wrap up this part and move on?".
const END_QUESTION_WORDS: &[&str] = &[
    "wrap up",
    "wrap up here",
    "wrap up today",
    "wrap up for today",
    "wrap up the interview",
    "wrap up the session",
    "wrap things up",
    "wrap things up here",
    "wrap things up today",
    "before we finish",
    "before we finish up",
    "before we finish today",
    "before we finish for today",
    "before we finish up for today",
    "before we finish the interview",
    "before we finish the session",
    "before we end",
    "before we end today",
    "before we end the interview",
    "before we end the session",
    "before you go",
    "before we let you go",
    "say goodbye",
    "before we sign off",
    "before we call it a day",
];

/// Words that make it one too, by turning to the talk an interview ends on,
/// unless they are about a part of the work or a step: "any final questions
/// for me about the algorithm?", "any final questions before we wrap up this
/// part?", "any questions about the role of each pointer?".
const LAST_TOPIC_WORDS: &[(&[&str], &[&str])] = &[
    (
        &["final questions"],
        &["about", "on", "regarding", "before"],
    ),
    (&["about the role", "about the team"], &["the role of"]),
];

/// Words of a question that asks about the work, whatever else it says: it
/// wants an answer ("do you have any questions for me, and what would you
/// try?") or more work ("is there anything else we should test?", "any final
/// questions before you start coding?"). "What" and "how" are checked in
/// [`asks_about_work`] so "what questions" and "how about" stay hand-backs.
const WORK_QUESTION_WORDS: &[&str] = &["why", "which", "should", "start", "begin"];

/// Whether `question` asks about the work: any [`WORK_QUESTION_WORDS`] term,
/// or "what" / "how" outside the hand-back phrasings "what questions" and
/// "how about".
fn asks_about_work(question: &str) -> bool {
    if says_any(question, WORK_QUESTION_WORDS) {
        return true;
    }
    let words = spelled_words(question);
    words.iter().enumerate().any(|(at, word)| {
        let next = words.get(at + 1).map(String::as_str);
        (word == "what" && next != Some("questions")) || (word == "how" && next != Some("about"))
    })
}

/// Whether `text` uses any of `words` as a term.
fn says_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| uses_term(text, word))
}

/// Whether `text` uses a phrase of `table` that its row does not take back.
fn says_untaken(text: &str, table: &[(&[&str], &[&str])]) -> bool {
    table
        .iter()
        .any(|(words, take_backs)| says_any(text, words) && !says_any(text, take_backs))
}

/// Whether a clause of `question` ends on the end of the session.
fn names_end(question: &str) -> bool {
    question.split(',').any(|clause| {
        let spoken = spelled_words(clause);
        END_QUESTION_WORDS
            .iter()
            .any(|words| spoken.ends_with(&spelled_words(words)))
    })
}

fn declares_interview_end(sentence: &str) -> bool {
    let clause = match sentence.split_once(',') {
        Some((lead, rest))
            if matches!(
                lead.trim().to_ascii_lowercase().as_str(),
                "okay" | "well" | "great work" | "no need"
            ) =>
        {
            rest
        }
        _ => sentence,
    };
    let mut words = spelled_words(clause);
    if words
        .last()
        .is_some_and(|word| matches!(word.as_str(), "here" | "now"))
    {
        words.pop();
    }
    END_DECLARATIONS
        .iter()
        .any(|phrase| words == spelled_words(phrase))
}

/// Whether `sentence` puts "once" or "after" before "wrap up here", making
/// the close wait on more work: "once you've added that test, we can wrap up
/// here".
fn waits_before_wrap_up(sentence: &str) -> bool {
    let words = spelled_words(sentence);
    words
        .windows(3)
        .position(|window| window == ["wrap", "up", "here"])
        .is_some_and(|at| {
            words[..at]
                .iter()
                .any(|word| matches!(word.as_str(), "once" | "after"))
        })
}

/// Whether a turn says goodbye. A sentence that closes the session does,
/// and so does a question that hands the floor back before the end; a question
/// about anything else means the work goes on, whatever the turn says beside
/// it.
fn says_goodbye(reply: &str) -> bool {
    let (questions, statements): (Vec<_>, Vec<_>) = reply
        .split_inclusive(['.', '!', '?'])
        .partition(|sentence| sentence.ends_with('?'));
    let closes = |(at, sentence): (usize, &&str)| {
        (says_any(sentence, CLOSING_WORDS)
            || declares_interview_end(sentence)
            || (says_untaken(sentence, DONE_WORDS)
                && !waits_before_wrap_up(sentence)
                && !statements[at..]
                    .iter()
                    .any(|next| says_any(next, NEXT_STEP_WORDS))))
            && !says_any(sentence, NOT_CLOSING_WORDS)
    };
    let last = |question: &&str| names_end(question) || says_untaken(question, LAST_TOPIC_WORDS);
    let hands_back = |question: &&str| {
        says_any(question, HAND_BACK_WORDS)
            && !asks_about_work(question)
            && (last(question)
                || !(says_any(question, PART_WORDS) || uses_term(question, "before")))
    };
    questions.iter().all(hands_back)
        && (statements.iter().enumerate().any(closes)
            || (questions.iter().any(last)
                && !statements
                    .iter()
                    .any(|next| says_any(next, NEXT_STEP_WORDS))))
}

/// Whether a goodbye now would close the session early: a coding-only
/// interview, still running, with more than [`EARLY_CLOSE_MINUTES`] left. Once
/// the session has ended, the goodbye is the farewell the platform asked for
/// (an integrity end, or the close after Jim's own), not Jim closing early.
/// Read when a turn is checked and again before its goodbye is answered, since
/// the clock moves between the two.
pub fn closing_would_be_early(state: &crate::agent::RuntimeState) -> bool {
    !state.ended
        && state.interview_loop == crate::agent::InterviewLoop::CodingOnly
        && crate::agent::minutes_left(state) > EARLY_CLOSE_MINUTES
}

/// The live monitor's state, kept in `RuntimeState`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TurnMonitor {
    /// Transcript lines already checked. A line is checked once, after its
    /// turn has closed, so words added to an open line are never missed.
    checked: std::collections::BTreeSet<usize>,
    /// Interviewer lines checked with no audio of their own queued: never
    /// heard, so never part of what was asked before.
    silent: std::collections::BTreeSet<usize>,
    /// Flagged lines whose delivery is not settled yet, with the latest end
    /// of their audio seen queued.
    pending: Vec<Pending>,
    /// Flags on lines the candidate heard, by transcript line.
    pub flags: std::collections::BTreeMap<usize, Vec<MonitorFlag>>,
}

impl TurnMonitor {
    /// Whether an interviewer line was voiced, once the monitor has checked
    /// it: none before then, false for a line checked with no audio of its own.
    pub fn voiced(&self, line: usize) -> Option<bool> {
        self.checked
            .contains(&line)
            .then(|| !self.silent.contains(&line))
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Pending {
    line: usize,
    flags: Vec<MonitorFlag>,
    heard_until: std::time::Instant,
}

/// The flags one interviewer line earns against the delivered transcript
/// before it. Not an interviewer line, no flags.
pub fn check_turn(state: &crate::agent::RuntimeState, line: usize) -> Vec<MonitorFlag> {
    let Some(reply) = spoken_by(state, line, crate::agent::INTERVIEWER_SPEAKER) else {
        return Vec::new();
    };

    // A question cut before the candidate heard it, or never voiced, was never
    // asked, so saying it again is not a repeat.
    let mut earlier = Vec::new();
    for index in 0..line {
        if state.interviewer_delivery.is_uncertain(index)
            || state.turn_monitor.silent.contains(&index)
        {
            continue;
        }
        if let Some(asked) = spoken_by(state, index, crate::agent::INTERVIEWER_SPEAKER) {
            let answer = spoken_by(state, index + 1, crate::agent::CANDIDATE_SPEAKER).unwrap_or("");
            earlier.push((asked, answer));
        }
    }
    let mut flags = Vec::new();
    if repeats_itself(reply, &earlier) || reasks_answered(reply, &earlier) {
        flags.push(MonitorFlag::Repeat);
    }
    let asks = count_asks(reply);
    if asks > 1 {
        flags.push(MonitorFlag::SeveralAsks);
    }
    if says_goodbye(reply) && closing_would_be_early(state) {
        flags.push(MonitorFlag::EarlyClose);
    }

    let clock = crate::agent::minutes_left(state);
    let wrong = reply
        .split(',')
        .flat_map(|clause| minute_figures(clause, explicit_countdown))
        .any(|minutes| (minutes - clock).abs() > MINUTES_TOLERANCE);
    if wrong {
        flags.push(MonitorFlag::WrongMinutes);
    }
    if is_stage_direction_leak(reply) {
        flags.push(MonitorFlag::StageDirection);
    }
    flags
}

/// The words of transcript line `line` when `speaker` said it.
fn spoken_by<'a>(
    state: &'a crate::agent::RuntimeState,
    line: usize,
    speaker: &str,
) -> Option<&'a str> {
    state
        .transcript
        .get(line)?
        .strip_prefix(speaker)?
        .strip_prefix(": ")
}

/// Checks every closed interviewer line not checked yet, then settles what
/// the candidate has heard by `now`, and returns the flags of the lines it
/// settled, for the log. `open` holds the lines a turn still writes to, which
/// wait for a later call.
///
/// A line counts as heard only once audio of its own was seen queued and that
/// audio has played out. A line cut or otherwise marked uncertain, and a line
/// with no audio seen, is dropped unread.
pub fn observe(
    state: &mut crate::agent::RuntimeState,
    open: &[usize],
    now: std::time::Instant,
) -> Vec<(usize, Vec<MonitorFlag>)> {
    for line in 0..state.transcript.len() {
        if open.contains(&line) || state.turn_monitor.checked.contains(&line) {
            continue;
        }
        state.turn_monitor.checked.insert(line);
        let Some(heard_until) = state.interviewer_delivery.take_unobserved_audio(line) else {
            if spoken_by(state, line, crate::agent::INTERVIEWER_SPEAKER).is_some() {
                state.turn_monitor.silent.insert(line);
            }
            continue;
        };
        let flags = check_turn(state, line);
        if !flags.is_empty() {
            state.turn_monitor.pending.push(Pending {
                line,
                flags,
                heard_until,
            });
        }
    }
    let delivery = &mut state.interviewer_delivery;
    let mut settled = Vec::new();
    let mut waiting = Vec::new();
    for mut pending in std::mem::take(&mut state.turn_monitor.pending) {
        if delivery.is_uncertain(pending.line) {
            continue;
        }
        // Audio queued for the line after it was checked extends its playout.
        if let Some(later) = delivery.take_unobserved_audio(pending.line) {
            pending.heard_until = pending.heard_until.max(later);
        }
        if pending.heard_until > now {
            waiting.push(pending);
        } else {
            settled.push((pending.line, pending.flags));
        }
    }
    // A checked line no flag waits on has no use for audio queued since.
    delivery.forget_unobserved_audio(&state.turn_monitor.checked);
    state.turn_monitor.pending = waiting;
    for (line, flags) in &settled {
        state.turn_monitor.flags.insert(*line, flags.clone());
    }
    settled
}

/// [`observe`] now, with each settled flag logged as
/// `codetrial monitor line=N kind=...`.
pub fn observe_and_log(state: &mut crate::agent::RuntimeState, open: &[usize]) {
    for (line, flags) in observe(state, open, std::time::Instant::now()) {
        for flag in flags {
            eprintln!("codetrial monitor line={line} kind={}", flag.kind());
        }
    }
}

/// Whether a turn reads a platform stage direction aloud: a `[SYSTEM EVENT]`
/// marker, or the timer sentence ("TIMER: about 12 minutes remain"). The same
/// two patterns `isStageDirectionLeak` in `web/lib.js` hides from the live
/// view; `tests/fixtures/stage-direction-leaks.json` holds both to one list.
pub fn is_stage_direction_leak(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    system_event_marker(&lower) || timer_sentence(&lower)
}

/// `[ system event ]`, with spaces, `_` or `-` between the words.
fn system_event_marker(lower: &str) -> bool {
    lower.match_indices('[').any(|(at, _)| {
        let rest = lower[at + 1..].trim_start();
        let Some(rest) = rest.strip_prefix("system") else {
            return false;
        };
        let after = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '_' || c == '-');
        after.len() < rest.len()
            && after
                .strip_prefix("event")
                .is_some_and(|rest| rest.trim_start().starts_with(']'))
    })
}

/// `timer: about N minutes remain`, N in digits or a word, `timer` a whole
/// word.
fn timer_sentence(lower: &str) -> bool {
    lower.match_indices("timer:").any(|(at, _)| {
        let whole = lower[..at]
            .chars()
            .next_back()
            .is_none_or(|before| !before.is_ascii_alphanumeric() && before != '_');
        let rest = lower[at + "timer:".len()..].trim_start();
        let Some(rest) = rest.strip_prefix("about") else {
            return false;
        };
        let figure = rest.trim_start();
        if figure.len() == rest.len() {
            return false;
        }
        let first = figure
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(figure.len());
        let word = &figure[..first];
        let one_kind = word.chars().all(|c| c.is_ascii_digit())
            || word.chars().all(|c| c.is_ascii_alphabetic());

        // A spelled figure may take two words, joined by a hyphen or a space
        // ("twenty-five", "twenty five"), as the browser's check reads it.
        let second = figure[first..]
            .strip_prefix(['-', ' '])
            .map(|joined| {
                joined
                    .find(|c: char| !c.is_ascii_alphabetic())
                    .map_or(joined, |at| &joined[..at])
            })
            .filter(|next| {
                !next.is_empty()
                    && !next.starts_with("minute")
                    && word.chars().all(|c| c.is_ascii_alphabetic())
            });
        let end = second.map_or(first, |next| first + 1 + next.len());

        // `figure` is trimmed and `figure[end]` is never a letter, so a unit
        // found here is always its own word: "12minutes" fails `one_kind`.
        let unit = figure[end..].trim_start();
        let after = unit
            .strip_prefix("minutes")
            .or_else(|| unit.strip_prefix("minute"));
        whole
            && one_kind
            && after.is_some_and(|after| {
                let verb = after.trim_start();
                verb.len() < after.len() && verb.starts_with("remain")
            })
    })
}

/// The times remaining a turn states, in minutes: a count of minutes or
/// seconds, in digits or words up to ninety-nine, or a clock reading, said as
/// a countdown ("you have about five minutes", "ten minutes left", "4:30 to
/// go"). An engineering figure ("a five second timeout") is not one.
pub fn stated_minutes(reply: &str) -> Vec<i64> {
    minute_figures(reply, countdown_context)
}

fn minute_figures(reply: &str, context: fn(&[String], &[String]) -> bool) -> Vec<i64> {
    let mut amounts = Vec::new();
    for clause in reply.split(['.', '?', '!', ';', '\n']) {
        let tokens = spelled_words(clause);
        let mut last_counted_unit = None;
        for (i, unit) in tokens.iter().enumerate() {
            if !["minutes", "minute", "seconds", "second"].contains(&unit.as_str()) || i == 0 {
                continue;
            }
            let Some(mut n) = spoken_number(&tokens[i - 1]) else {
                continue;
            };
            let mut start = i - 1;
            if n < 10
                && i >= 2
                && let Some(tens) =
                    spoken_number(&tokens[i - 2]).filter(|n| *n >= 20 && *n % 10 == 0)
            {
                n += tens;
                start -= 1;
            }
            if last_counted_unit == Some(i) {
                continue;
            }
            let before = &tokens[..start];
            let after = &tokens[i + 1..];
            let after = if unit.starts_with("minute") {
                after_seconds(after)
            } else {
                after
            };
            let engineering = after.first().is_some_and(|word| {
                ["timeout", "delay", "latency", "per", "each", "runtime"].contains(&word.as_str())
            });
            if !engineering && context(before, after) {
                amounts.push(if unit.starts_with("second") {
                    n / 60
                } else {
                    n
                });
                // A compound reading ends at its seconds unit.
                last_counted_unit = Some(tokens.len() - after.len() - 1);
            }
        }
        let mut cursor = 0;
        for token in clause.split_whitespace() {
            let Some(found) = clause[cursor..].find(token) else {
                continue;
            };
            let at = cursor + found;
            cursor = at + token.len();
            // Strip quotation punctuation, never identifiers or slice brackets.
            let clock = token.trim_matches([
                '"', '\'', '(', ')', ',', '\u{201c}', '\u{201d}', '\u{2018}', '\u{2019}',
            ]);
            if let Some((minutes, seconds)) = clock.split_once(':')
                && let (Ok(minutes), Ok(seconds)) = (minutes.parse::<i64>(), seconds.parse::<u64>())
                && minutes >= 0
                && seconds < 60
            {
                let before = spelled_words(&clause[..at]);
                let after = spelled_words(&clause[cursor..]);
                if context(&before, &after) {
                    amounts.push(minutes);
                }
            }
        }
    }
    amounts
}

/// A number said as digits or as a word, up to ninety-nine.
fn spoken_number(word: &str) -> Option<i64> {
    const UNITS: &[&str] = &[
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: &[(&str, i64)] = &[
        ("twenty", 20),
        ("thirty", 30),
        ("forty", 40),
        ("fifty", 50),
        ("sixty", 60),
        ("seventy", 70),
        ("eighty", 80),
        ("ninety", 90),
    ];
    word.parse()
        .ok()
        .or_else(|| {
            UNITS
                .iter()
                .position(|unit| *unit == word)
                .and_then(|at| i64::try_from(at).ok())
        })
        .or_else(|| {
            TENS.iter()
                .find_map(|(tens, n)| (*tens == word).then_some(*n))
        })
}

/// Words that only soften a figure: "about five minutes".
fn qualifiers_only(words: &[String]) -> bool {
    words.iter().all(|word| {
        [
            "about",
            "roughly",
            "approximately",
            "around",
            "only",
            "just",
        ]
        .contains(&word.as_str())
    })
}

/// Drop words that soften the figure before matching its prefix.
fn unqualified_prefix(words: &[String]) -> Vec<&str> {
    let end = words
        .iter()
        .rposition(|word| !qualifiers_only(std::slice::from_ref(word)))
        .map_or(0, |last| last + 1);
    words[..end].iter().map(String::as_str).collect()
}

fn time_prefix(words: &[&str]) -> bool {
    let phrases: &[&[&str]] = &[
        &["time", "left"],
        &["remaining", "time"],
        &["time", "remaining"],
        &["time", "left", "is"],
        &["remaining", "time", "is"],
        &["time", "remaining", "is"],
        &["remaining"],
    ];
    phrases.iter().any(|phrase| words.ends_with(phrase))
}

/// Whether the words after a figure close a countdown: "left", "remain",
/// "to go".
fn countdown_suffix(words: &[String]) -> bool {
    words
        .first()
        .is_some_and(|word| ["remain", "remains", "remaining", "left"].contains(&word.as_str()))
        || words.iter().take(2).map(String::as_str).eq(["to", "go"])
}

/// The live monitor requires a countdown word attached to this figure.
fn explicit_countdown(before: &[String], after: &[String]) -> bool {
    countdown_suffix(after) || time_prefix(&unqualified_prefix(before))
}

/// Whether the words around a figure read as a countdown.
fn countdown_context(before: &[String], after: &[String]) -> bool {
    let words = unqualified_prefix(before);
    let possession: &[&[&str]] = &[
        &["you", "have"],
        &["you", "still", "have"],
        &["we", "still", "have"],
        &["we", "have"],
        &["you", "ve", "got"],
        &["we", "ve", "got"],
    ];
    countdown_suffix(after)
        || time_prefix(&words)
        || possession.iter().any(|phrase| words.ends_with(phrase))
        || (qualifiers_only(before) && after.is_empty())
}

/// The words after "and thirty seconds", so a reading of minutes and seconds
/// is judged by what follows the whole of it.
fn after_seconds(words: &[String]) -> &[String] {
    if let Some(at) = words
        .iter()
        .take(5)
        .position(|word| ["second", "seconds"].contains(&word.as_str()))
        && at > 0
        && words[..at]
            .iter()
            .all(|word| word == "and" || spoken_number(word).is_some())
    {
        &words[at + 1..]
    } else {
        words
    }
}
