//! What the candidate has written and run: whether the code is past the
//! starter, which test run covers which version of it, and how a test is
//! recorded.

// This module reads the hub's imports and types through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;

/// How much the candidate must have added to the template before the editor
/// counts as holding their code: a short expression, not a keystroke. Counted
/// in non-whitespace characters, in order; see `changed_characters`. The same
/// bound, added or removed, is how far the editor may move from a tested
/// snapshot before that run stops covering it, so tuning one tunes both.
pub(super) const MIN_WRITTEN_CHARS: usize = 5;

/// Cells in the table `changed_characters` fills, a few milliseconds of work.
pub(super) const MAX_WRITTEN_TABLE: usize = 4_000_000;

/// Whether the editor holds code the candidate wrote.
///
/// The interviewer's say-so is not enough for the phases that are about code.
/// A session once ticked Coding with nothing typed at all, because the model
/// recorded it from what the candidate said they would write.
pub fn code_written(state: &RuntimeState) -> bool {
    written_in(state, &state.language, &state.code)
}

/// Whether the editor holds only the starter, give or take layout, or nothing
/// at all, as when the candidate cleared it: the states in which they have
/// certainly written nothing, where `code_written` being false may also mean
/// too little to count or a change too long to compare.
pub fn code_untouched(state: &RuntimeState) -> bool {
    content_chars(&state.code).next().is_none()
        || content_chars(&state.code).eq(content_chars(starter(state, &state.language)))
}

/// The starter the page served for `language`, or nothing for one it did not.
pub(super) fn starter<'a>(state: &'a RuntimeState, language: &str) -> &'a str {
    state
        .code_templates
        .get(language)
        .map_or("", String::as_str)
}

/// Whether `code` holds code the candidate wrote over the starter of
/// `language`.
pub(crate) fn written_in(state: &RuntimeState, language: &str, code: &str) -> bool {
    let template = starter(state, language);

    // Too long to compare is not written: the shortcut below already credits
    // anything that grew by the threshold, which is all a length can prove.
    written_beyond(template, code).unwrap_or(false)
}

/// Whether `code` adds at least `MIN_WRITTEN_CHARS` of content to `before`, or
/// `None` when the two differ over a stretch too long to compare. Each caller
/// decides which way an unknown answer fails, because the two readings of
/// "written" fail in opposite directions.
fn written_beyond(before: &str, code: &str) -> Option<bool> {
    let before = content_chars(before).collect::<Vec<_>>();
    let code = content_chars(code).collect::<Vec<_>>();

    // A common subsequence is never longer than the starter, so code that
    // outgrows it by the threshold has written that much whatever it kept, and
    // a large paste needs no table.
    if code.len() >= before.len() + MIN_WRITTEN_CHARS {
        return Some(true);
    }
    changed_characters(&before, &code).map(|(added, _)| added >= MIN_WRITTEN_CHARS)
}

/// Whether the runner reported itself unavailable for the language on screen.
pub(super) fn runner_unavailable_on_screen(state: &RuntimeState) -> bool {
    state.runner_unavailable.as_deref() == Some(state.language.as_str())
}

/// What Test can be recorded from right now, decided once for the evidence
/// gate, the test reactions and the wrap-up refusal, so none of them can tell
/// the interviewer to record something another refuses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TestSource {
    /// A run of the code on screen: recorded as `test_event`. It wins over an
    /// outage reported after it, because the run happened.
    Run,
    /// No such run, and the runner is reported missing for this language:
    /// the candidate's hand trace, recorded as `candidate_speech`.
    Trace,
    /// Neither: the candidate has to click Run.
    Neither,
    /// A whiteboard, where nothing runs at all: the cases the candidate names
    /// against the drawing are the testing, recorded as `candidate_speech` or
    /// `board_snapshot`. Not `Trace`, which is an outage in an interview that
    /// had a runner, and whose every sentence names one.
    Board,
}

pub(crate) fn test_source(state: &RuntimeState) -> TestSource {
    if state.interview_mode.is_whiteboard() {
        TestSource::Board
    } else if state.code_execution_disabled {
        TestSource::Trace
    } else if tested_code_is_current(state) {
        TestSource::Run
    } else if runner_unavailable_on_screen(state) {
        TestSource::Trace
    } else {
        TestSource::Neither
    }
}

/// What a recorded complexity analysis describes; see
/// `RuntimeState::analysis`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Analysis {
    /// Given with no run of the code on screen, so possibly over a draft: the
    /// next credited run's code is what it describes.
    AwaitingRun,
    /// The code it describes.
    Of(TestedCode),
}

/// Code a test run executed; see `RuntimeState::tested_code`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TestedCode {
    pub language: String,
    pub code: String,
}

impl TestedCode {
    /// The same source the editor holds now, language included.
    fn is_current(&self, language: &str, code: &str) -> bool {
        self.language == language && self.code == code
    }
}

/// Whether the editor still holds the code the latest executed run covered:
/// the same language, with less than a short expression added or removed
/// since. Fixing a failing case in place keeps the run; writing the solution
/// after running a stub does not, and neither does deleting a guard the run
/// exercised, which changes what runs without typing anything. A change too
/// long to compare is not current: a same-length rewrite of a long solution
/// would otherwise count as the code that ran.
pub(crate) fn tested_code_is_current(state: &RuntimeState) -> bool {
    state
        .tested_code
        .as_ref()
        .is_some_and(|tested| covers(tested, &state.language, &state.code))
}

/// Outcome claims require identical source and language. The Test gate keeps
/// credit through small edits, but even whitespace or comments can affect
/// literals, indentation, token boundaries or compiler directives. Comparing
/// bytes avoids claiming semantic equivalence without a language parser.
pub(crate) fn tested_code_is_exact(state: &RuntimeState) -> bool {
    state
        .tested_code
        .as_ref()
        .is_some_and(|tested| tested.is_current(&state.language, &state.code))
}

/// Displayed-report outcomes belong to exact submitted source, independently
/// of the older run whose Test credit can survive edits or later outages.
pub(crate) fn latest_test_report_is_exact(state: &RuntimeState) -> bool {
    state.last_test_run.is_some()
        && state
            .last_test_run_code
            .as_ref()
            .is_some_and(|tested| tested.is_current(&state.language, &state.code))
}

/// Trusted source provenance, outside candidate-controlled report text. No
/// notice is needed when the exact source is known or no editor outcome
/// applies.
pub(crate) fn latest_test_report_provenance_note(state: &RuntimeState) -> Option<&'static str> {
    if state.interview_mode.is_whiteboard()
        || state.code_execution_disabled
        || state.last_test_run.is_none()
        || latest_test_report_is_exact(state)
    {
        None
    } else if state.last_test_run_code.is_some() {
        Some(
            "The displayed browser report belongs to different source or language. Its outcome does not establish whether the current editor code passes or fails.",
        )
    } else {
        Some(
            "The displayed browser report has no recorded source provenance. Its outcome does not establish whether the current editor code passes or fails.",
        )
    }
}

/// Whether `code` in `language` is still the code `tested` holds, by the Test
/// gate's rule: the same language, with less than a short expression added or
/// removed. The one definition every comparison of two runs, or of a run and
/// the editor, goes through.
pub(crate) fn covers(tested: &TestedCode, language: &str, code: &str) -> bool {
    tested.language == language
        && (tested.code == code || edited_within(language, &tested.code, code))
}

/// Whether fewer than `MIN_WRITTEN_CHARS` were added and fewer removed, from
/// one table: the common subsequence is the same either way round. Comments
/// are left out, so noting the complexity after a run, or deleting the
/// starter's prompt line, does not void a run of code that did not change.
pub(super) fn edited_within(language: &str, before: &str, code: &str) -> bool {
    let before = uncommented_chars(language, before);
    let code = uncommented_chars(language, code);
    changed_characters(&before, &code)
        .is_some_and(|(added, removed)| added < MIN_WRITTEN_CHARS && removed < MIN_WRITTEN_CHARS)
}

/// The content characters of `code` with its comments left out.
pub(super) fn uncommented_chars(language: &str, code: &str) -> Vec<char> {
    split_comments(language, code).0
}

/// `code` lexed into its content characters and its comments' text, one
/// comment to a line. Comments are `#` to the end of the line in Python, `//`
/// to the end of the line and `/* */` in the other tabs. A quote opens a string
/// until the same quote closes it, past a backslash escape, so a `#` or `//`
/// inside a literal is code; in Python and Java a tripled quote opens a string
/// only the same three close, so a lone quote inside a docstring does not end
/// it, and a C++ raw string runs to its closing delimiter. A string other than
/// a tripled one, a raw string or a template literal also ends with its line,
/// as no other spans lines in these languages, so a quote misread,
/// as one inside a regex literal, hides nothing past its line. An unterminated
/// block comment hides the rest, and what it hid is counted as removed.
pub(super) fn split_comments(language: &str, code: &str) -> (Vec<char>, String) {
    let (kept, comments, _) = lex(language, code);
    (kept, comments)
}

/// The comments in `code`, then the text of each Python docstring, one to a
/// line, read in one pass of the lexer `split_comments` uses, so a docstring is
/// found exactly where it sees a string and never inside a comment.
pub(super) fn comments_and_docstrings(language: &str, code: &str) -> String {
    let (_, mut written, docstrings) = lex(language, code);
    written.push_str(&docstrings);
    written
}

/// `split_comments`, plus the text of the Python docstrings it read: a string,
/// single or tripled and prefixed or not, that opens its line outside any
/// bracket, as a docstring opens a module, class or function body, rather than
/// a literal assigned, passed or returned.
fn lex(language: &str, code: &str) -> (Vec<char>, String, String) {
    let hash_comments = language == "python";
    let mut kept = Vec::with_capacity(code.len());
    let mut comments = String::new();
    let mut docstrings = String::new();
    let mut chars = code.chars().peekable();

    // The quote that opened the current string, whether it was tripled, and
    // whether it is a docstring.
    let mut quote: Option<(char, bool, bool)> = None;

    // Whether only whitespace precedes this point on its line, and how many
    // brackets are open, kept as the code is read so no quote looks back. A
    // letter of a Python string prefix (`r`, `b`, `u`, `f`, either case) leaves
    // it unchanged, so `r"""` still opens its line; no Python keyword is
    // spelled with those letters alone, and only Python has docstrings.
    let (mut line_blank, mut depth) = (true, 0usize);
    let tripled = |chars: &std::iter::Peekable<std::str::Chars<'_>>, quote: char| {
        let mut ahead = chars.clone();
        ahead.next() == Some(quote) && ahead.next() == Some(quote)
    };

    // A backslash escapes the next character, in a string or out of one: out of
    // one, as in a regex literal (`/\/\//`) or a line continuation, an escaped
    // slash opens no comment and an escaped newline ends no line. A CRLF is
    // escaped whole.
    let escape = |chars: &mut std::iter::Peekable<std::str::Chars<'_>>, kept: &mut Vec<char>| {
        if let Some(next) = chars.next() {
            kept.push(next);
            if next == '\r' {
                kept.extend(chars.next_if_eq(&'\n'));
            }
        }
    };
    while let Some(character) = chars.next() {
        if let Some((open, triple, docstring)) = quote {
            kept.push(character);
            if character == '\\' {
                escape(&mut chars, &mut kept);
            } else if character == '\n' && !triple && open != '`' {
                // Only a tripled string, a Java text block or a template
                // literal spans lines. Any other ends with its line, so a quote
                // misread, as one inside a regex literal, takes no more.
                quote = None;
                line_blank = true;
            } else if character == open && (!triple || tripled(&chars, open)) {
                if triple {
                    kept.extend(chars.by_ref().take(2));
                }
                if docstring {
                    docstrings.push('\n');
                }
                quote = None;
                continue;
            }
            if docstring {
                docstrings.push(character);
            }
            continue;
        }
        match character {
            '\'' if digit_separator(language, &kept, chars.peek()) => kept.push(character),
            '"' if language == "cpp" && raw_prefix(&kept) && raw_opening(&chars) => {
                kept.push(character);
                raw_string(&mut chars, &mut kept);
                line_blank = false;
            }
            '"' | '\'' | '`' => {
                let triple = (hash_comments || language == "java") && tripled(&chars, character);
                let docstring = hash_comments && line_blank && depth == 0;
                line_blank = false;
                kept.push(character);
                if triple {
                    kept.extend(chars.by_ref().take(2));
                }
                quote = Some((character, triple, docstring));
            }
            '#' if hash_comments => {
                comments.extend(std::iter::from_fn(|| chars.next_if(|&next| next != '\n')));
                comments.push('\n');
            }
            '/' if !hash_comments && chars.peek() == Some(&'/') => {
                chars.next();
                comments.extend(std::iter::from_fn(|| chars.next_if(|&next| next != '\n')));
                comments.push('\n');
            }
            '/' if !hash_comments && chars.peek() == Some(&'*') => {
                chars.next();
                while let Some(next) = chars.next() {
                    if next == '*' && chars.next_if_eq(&'/').is_some() {
                        break;
                    }
                    comments.push(next);
                }
                comments.push('\n');
            }
            '\\' => {
                kept.push(character);
                escape(&mut chars, &mut kept);
            }
            _ => {
                kept.push(character);
                if "rRbBuUfF".contains(character) {
                    continue;
                }
                match character {
                    '\n' => line_blank = true,
                    '(' | '[' | '{' => depth += 1,
                    ')' | ']' | '}' => depth = depth.saturating_sub(1),
                    _ => {}
                }
                line_blank &= character.is_whitespace();
            }
        }
    }
    kept.retain(|character| !character.is_whitespace());
    (kept, comments, docstrings)
}

/// Whether the quote about to open a string follows a C++ raw string prefix:
/// `R`, after an optional `u8`, `u`, `U` or `L`, with no identifier character
/// before it, so `R"(` opens a raw string and `FOR"(` does not. The browser's
/// tokenizer reads the prefix and the delimiter the same way.
fn raw_prefix(kept: &[char]) -> bool {
    let Some(before) = kept.strip_suffix(&['R']) else {
        return false;
    };
    let before = [&['u', '8'][..], &['u'], &['U'], &['L']]
        .into_iter()
        .find_map(|encoding| before.strip_suffix(encoding))
        .unwrap_or(before);
    !before
        .last()
        .is_some_and(|last| last.is_ascii_alphanumeric() || matches!(last, '_' | '$'))
}

/// Whether a raw string's delimiter, at most 16 characters with no whitespace,
/// parenthesis or backslash, and then its `(` follow the opening quote. A quote
/// with neither opens an ordinary string.
fn raw_opening(chars: &std::iter::Peekable<std::str::Chars<'_>>) -> bool {
    chars
        .clone()
        .take(17)
        .position(|next| next == '(')
        .is_some_and(|length| {
            chars
                .clone()
                .take(length)
                .all(|next| !next.is_whitespace() && !matches!(next, ')' | '\\'))
        })
}

/// The rest of a C++ raw string after its opening quote: the delimiter, then
/// everything through `)`, the delimiter and `"`, newlines included, with no
/// escape. An unterminated one runs to the end of the code.
fn raw_string(chars: &mut std::iter::Peekable<std::str::Chars<'_>>, kept: &mut Vec<char>) {
    let delimiter: Vec<char> = std::iter::from_fn(|| chars.next_if(|&next| next != '(')).collect();
    kept.extend(&delimiter);
    let close: Vec<char> = std::iter::once(')')
        .chain(delimiter)
        .chain(std::iter::once('"'))
        .collect();
    for next in chars.by_ref() {
        kept.push(next);
        if kept.ends_with(&close) {
            break;
        }
    }
}

/// Whether a quote inside a number is C or C++'s digit separator, as in
/// `1'000'000` or `0xFF'FF`, and not the start of a character literal. The
/// number is the run of letters, digits, underscores and dots before the quote,
/// and it has to begin with a digit, or a dot and a digit, so `a'b'`, `case'b'`
/// and `u8'A'` all open
/// a literal. The browser's tokenizer reads a separator the same way in C++,
/// and this reads one in C as well, since C23 has them.
fn digit_separator(language: &str, kept: &[char], after: Option<&char>) -> bool {
    if !matches!(language, "c" | "cpp")
        || !kept.last().is_some_and(char::is_ascii_hexdigit)
        || !after.is_some_and(char::is_ascii_hexdigit)
    {
        return false;
    }

    // Back over the number so far, including the separators already in it: a
    // quote between two hex digits is one of them, as in `0xFF'FF'FF`. Bounded,
    // so a long chain of them is not read again from its start at every quote;
    // a run that fills the window is a number, not an identifier before a
    // character literal.
    let mut number_start = kept.len();
    let mut ended = false;
    for at in (0..kept.len()).rev().take(NUMBER_LOOKBACK) {
        let character = kept[at];
        let inside = character.is_ascii_alphanumeric()
            || matches!(character, '_' | '.')
            || (character == '\''
                && at >= 1
                && kept[at - 1].is_ascii_hexdigit()
                && kept.get(at + 1).is_some_and(char::is_ascii_hexdigit));
        if !inside {
            ended = true;
            break;
        }
        number_start = at;
    }
    if !ended && number_start > 0 {
        return true;
    }
    kept.get(number_start).is_some_and(|&first| {
        first.is_ascii_digit()
            || (first == '.' && kept.get(number_start + 1).is_some_and(char::is_ascii_digit))
    })
}

/// How far back a digit separator looks for the start of its number.
const NUMBER_LOOKBACK: usize = 64;

/// Changed by enough that an analysis of `before` may not describe `code`:
/// another language, more than 80 characters of code added and removed
/// together, comments aside, or a change too long to compare. Counting what
/// changed rather than the net size is what catches a new algorithm of about
/// the same length, which an unchanged size would pass as the same solution.
pub(crate) fn rewritten(before: &TestedCode, language: &str, code: &str) -> bool {
    if before.language != language {
        return true;
    }
    let old = uncommented_chars(language, &before.code);
    let new = uncommented_chars(language, code);
    changed_characters(&old, &new).is_none_or(|(added, removed)| added + removed > 80)
}

/// Records which code a complexity analysis just given describes. One given
/// over a run of the code on screen describes that code. One given ahead of
/// any such run may describe a draft, and finishing the same algorithm is not
/// a rewrite, so the first credited run after it is what it describes.
pub(super) fn anchor_analysis(state: &mut RuntimeState) {
    state.analysis = Some(if tested_code_is_current(state) {
        Analysis::Of(TestedCode {
            language: state.language.clone(),
            code: state.code.clone(),
        })
    } else {
        Analysis::AwaitingRun
    });
}

/// A test run that ran something: not a runner setup error, and not the 0/0
/// record a packet with no counts is sanitized into.
pub(crate) fn real_test_run(run: &serde_json::Value) -> bool {
    !evidence::run_failed_to_start(run) && run["total"].as_i64().is_some_and(|total| total > 0)
}
