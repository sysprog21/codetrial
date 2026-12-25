//! The change part b of a line item asks for: the first rule of the course's
//! `scripts/defense.py` that applies to the line, or deleting it.

use crate::tasks::word_char;

/// What the student is asked to do to a line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// The line after the change, or `None` when the change deletes it.
    pub changed: Option<String>,
    /// The change in words, as the page and Jim state it.
    pub what: String,
}

/// The change of the first rule that applies to `line`, in the order of the
/// course's table: `&&`, `||`, `=/=`, `===`, `<=`, a lone `<`, a `!` not
/// before `=`, a decimal `<k>.U`, `+`; a line none of them fits is deleted.
pub fn change_of(line: &str) -> Change {
    let swaps: [(&str, &str); 5] = [
        ("&&", "||"),
        ("||", "&&"),
        ("=/=", "==="),
        ("===", "=/="),
        ("<=", "<"),
    ];
    for (from, to) in swaps {
        if let Some(at) = line.find(from) {
            return replaced(line, at, from.len(), to, format!("`{from}` becomes `{to}`"));
        }
    }
    if let Some(at) = lone_less(line) {
        return replaced(line, at, 1, "<=", "`<` becomes `<=`".to_owned());
    }
    if let Some(at) = bang_not_equal(line) {
        return replaced(line, at, 1, "", "the `!` is removed".to_owned());
    }
    if let Some((at, digits)) = unsigned_literal(line) {
        let k = match digits.trim_start_matches('0') {
            "" => "0",
            value => value,
        };
        let next = successor(k);
        return replaced(
            line,
            at,
            digits.len(),
            &next,
            format!("the constant {k}.U becomes {next}.U"),
        );
    }
    if let Some(at) = line.find('+') {
        return replaced(line, at, 1, "-", "`+` becomes `-`".to_owned());
    }
    Change {
        changed: None,
        what: "delete the line".to_owned(),
    }
}

fn replaced(line: &str, at: usize, len: usize, with: &str, what: String) -> Change {
    let mut changed = String::with_capacity(line.len() + with.len());
    changed.push_str(&line[..at]);
    changed.push_str(with);
    changed.push_str(&line[at + len..]);
    Change {
        changed: Some(changed),
        what,
    }
}

/// The first `<` with no `<`, `=` or `!` before it and no `<` or `=` after it.
fn lone_less(line: &str) -> Option<usize> {
    line.match_indices('<').map(|(at, _)| at).find(|&at| {
        !line[..at].ends_with(['<', '=', '!']) && !line[at + 1..].starts_with(['<', '='])
    })
}

/// The first `!` that is not the start of `!=`.
fn bang_not_equal(line: &str) -> Option<usize> {
    line.match_indices('!')
        .map(|(at, _)| at)
        .find(|&at| !line[at + 1..].starts_with('='))
}

/// `digits` plus one, in decimal digits, of any length.
fn successor(digits: &str) -> String {
    let mut out = digits.as_bytes().to_vec();
    // From the last digit, nines become zeros until one digit takes the one.
    let carried = out.iter_mut().rev().all(|digit| {
        let nine = *digit == b'9';
        *digit = if nine { b'0' } else { *digit + 1 };
        nine
    });
    if carried {
        out.insert(0, b'1');
    }
    String::from_utf8(out).unwrap_or_default()
}

/// The digits of the first `<digits>.U` standing as a word of its own, and
/// where they start.
fn unsigned_literal(line: &str) -> Option<(usize, &str)> {
    // A run of digits starts a word where the character before it is no word
    // character; the digits after its first are inside that run.
    line.match_indices(|c: char| c.is_ascii_digit())
        .filter(|&(at, _)| !line[..at].ends_with(word_char))
        .find_map(|(at, _)| {
            let word = &line[at..];
            let after = word.trim_start_matches(|c: char| c.is_ascii_digit());
            let literal = after
                .strip_prefix(".U")
                .is_some_and(|rest| !rest.starts_with(word_char));
            literal.then(|| (at, &word[..word.len() - after.len()]))
        })
}
