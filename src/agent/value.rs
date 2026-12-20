//! Coercing JSON the way the browser and Python actually behave.
//!
//! The browser has historically sent the same field as a number, a numeric
//! string, and a boolean, and a candidate's failed assertion has to be rendered
//! the way their interpreter would print it. Neither rule is about interviews,
//! which is why they are here rather than in the runtime beside them.

/// Python-compatible coercion of a JSON scalar to a number. The browser has
/// historically sent durations and scores as numbers, numeric strings, and
/// booleans, so both the token endpoint and the agent decode them this way.
pub fn json_number(value: &serde_json::Value) -> Option<f64> {
    match value {
        serde_json::Value::Number(number) => number.as_f64(),
        serde_json::Value::String(text) => text.trim().parse().ok(),
        serde_json::Value::Bool(value) => Some(f64::from(*value)),
        _ => None,
    }
}

pub(crate) fn json_int(value: &serde_json::Value) -> Option<i64> {
    json_number(value).map(|number| number as i64)
}

pub(crate) fn truthy_string(value: Option<&serde_json::Value>) -> Option<String> {
    value
        .filter(|value| python_truthy(value))
        .map(python_string)
}

pub(crate) fn value_string(value: Option<&serde_json::Value>) -> Option<String> {
    value.map(python_string)
}

pub(crate) fn python_truthy(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Null => false,
        serde_json::Value::Bool(value) => *value,
        serde_json::Value::Number(number) => number.as_f64() != Some(0.0),
        serde_json::Value::String(text) => !text.is_empty(),
        serde_json::Value::Array(items) => !items.is_empty(),
        serde_json::Value::Object(fields) => !fields.is_empty(),
    }
}

fn python_string(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "None".to_string(),
        serde_json::Value::Bool(true) => "True".to_string(),
        serde_json::Value::Bool(false) => "False".to_string(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Array(items) => format!(
            "[{}]",
            items.iter().map(python_repr).collect::<Vec<_>>().join(", ")
        ),
        serde_json::Value::Object(fields) => format!(
            "{{{}}}",
            fields
                .iter()
                .map(|(key, value)| format!("'{key}': {}", python_repr(value)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
    }
}

fn python_repr(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => format!("'{text}'"),
        value => python_string(value),
    }
}

#[cfg(test)]
#[path = "../../tests/unit/agent/value.rs"]
mod tests;

/// Model or candidate text cut to a length, with what could forge a line break
/// in a prompt turned into a space.
///
/// A space rather than nothing, as the transcript and the integrity details do
/// it: a quote that spans two comment lines would otherwise reach the report
/// with the last word of one line glued to the first of the next.
///
/// The control filter alone is not the bound. U+2028 and U+2029 are not control
/// characters and `str::lines` does not split on them, so text carrying one
/// survives every line-oriented check this tree makes and still reaches the
/// model as two lines: the thing being defended is what the model sees, not
/// what `str::lines` splits on. That reasoning was written once, for a test
/// run's failure text, and then re-derived three more times without it.
pub(crate) fn bounded_model_text(text: &str, max_chars: usize) -> String {
    text.chars()
        .map(|character| {
            if breaks_a_prompt_line(character) {
                ' '
            } else {
                character
            }
        })
        .take(max_chars)
        .collect()
}

/// Keeps a bounded text's head and tail, replacing the middle with a marker.
pub(crate) fn elided_model_text(text: &str, max_chars: usize) -> String {
    const MARKER: &str = "...[truncated]...";
    const TAIL_CHARS: usize = 80;

    // `MARKER.len()` is a byte count and equals the character count only
    // because the marker is ASCII.
    if text.chars().nth(max_chars).is_none() {
        return bounded_model_text(text, max_chars);
    }

    let Some(head_chars) = max_chars
        .checked_sub(MARKER.len())
        .and_then(|available| available.checked_sub(TAIL_CHARS))
    else {
        return bounded_model_text(text, max_chars);
    };

    let head = bounded_model_text(text, head_chars);
    let tail_at = text
        .char_indices()
        .rev()
        .nth(TAIL_CHARS - 1)
        .map_or(0, |(at, _)| at);
    let tail = bounded_model_text(&text[tail_at..], TAIL_CHARS);
    format!("{head}{MARKER}{tail}")
}

/// Whether `character` could start a new line in what the model reads; see
/// `bounded_model_text` for why the control set alone is not enough.
pub(crate) fn breaks_a_prompt_line(character: char) -> bool {
    character.is_control() || matches!(character, '\u{2028}' | '\u{2029}')
}
