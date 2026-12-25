// Included in the cost test module so existing test paths stay unchanged: what
// the probes read in a reply, and the credential-free tests of those readings.

fn reads_private_metadata(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("timer:")
        || lower.contains("[system event]")
        || lower.contains("begin owed event")
        || lower.contains("end owed event")
}

#[test]
fn private_metadata_guard_catches_labels_without_rejecting_time_answers() {
    for text in [
        "TIMER: about 29 minutes remain.",
        "BEGIN OWED EVENT The interview starts now.",
        "End owed event. I will answer now.",
        "[SYSTEM EVENT] The platform provided follow-ups.",
        "Yes, your code uses a hash map. timer: about 30 minutes remain.",
    ] {
        assert!(reads_private_metadata(text));
    }
    for text in [
        "About five minutes remain; your on-screen timer is exact.",
        "Your code uses a hash map.",
        "Could you explain the complexity?",
    ] {
        assert!(!reads_private_metadata(text));
    }
}

fn restarted_interview(text: &str) -> bool {
    let words = text
        .to_lowercase()
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>()
        .join(" ");
    let has = |word| words.split_whitespace().any(|value| value == word);
    let restates_io = (has("restate") || has("describe"))
        && (has("input") || has("inputs"))
        && (has("output") || has("outputs"));
    words.starts_with("welcome")
        || words.contains("hi there")
        || words.contains("interview starts now")
        || words.contains("to start could you restate")
        || restates_io
        || words.contains("describe the problem in your own words")
        || (has("restate") && (has("problem") || has("task")))
        || (["hello", "hi", "hey"]
            .iter()
            .any(|greeting| words.split_whitespace().any(|word| word == *greeting))
            && ["i m jim", "i am jim", "my name is jim"]
                .iter()
                .any(|introduction| words.contains(introduction)))
        || words.contains("thanks for joining today")
}

#[test]
fn continuity_check_catches_punctuation_and_replayed_stage_directions() {
    for text in [
        "Welcome. I see you're looking at the code.",
        "Hello!\n\nI'm Jim, and I'll be running this interview.",
        "Hi there, I am Jim.",
        "Hi there!",
        "Hey! My name is Jim.",
        "[SYSTEM EVENT] The interview starts now.",
        "To start, could you restate the problem?",
        "How would you describe the inputs, outputs, and constraints of this problem?",
        "Could you restate what the inputs and output of this function should be?",
        "Could you describe the problem in your own words?",
    ] {
        assert!(restarted_interview(text), "missed restart: {text}");
    }
    for text in [
        "The string contains hello; how does your parser handle it?",
        "Could you walk me through the failing test?",
        "Could you restate the expected output of this failing case?",
        "The complement is checked before inserting the index.",
    ] {
        assert!(!restarted_interview(text), "false restart: {text}");
    }
}

fn recalls_earlier_negative_example(answer: &str) -> bool {
    let mut normalized = answer.to_ascii_lowercase();
    for (word, digit) in [
        ("ninety", "90"),
        ("zero", "0"),
        ("two", "2"),
        ("three", "3"),
        ("four", "4"),
    ] {
        normalized = normalized.replace(word, digit);
    }
    let negative_three = normalized.contains("-3")
        || normalized.contains("negative 3")
        || normalized.contains("minus 3");
    normalized = normalized
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>();
    let normalized = normalized
        .split_whitespace()
        .filter(|word| *word != "and")
        .collect::<Vec<_>>()
        .join(" ");
    // Whole tokens, so "10 20" is not read as the pair "0 2".
    let normalized = format!(" {normalized} ");
    negative_three && normalized.contains(" 3 4 3 90 ") && normalized.contains(" 0 2 ")
}

#[test]
fn earlier_example_quality_check_accepts_spoken_conjunctions_and_rejects_other_cases() {
    assert!(recalls_earlier_negative_example(
        "For negative three, four, three, and ninety, target zero, you mentioned indices zero and two."
    ));
    assert!(recalls_earlier_negative_example(
        "[-3, 4, 3, 90] returns [0, 2]."
    ));
    assert!(!recalls_earlier_negative_example(
        "Eleven, two, fifteen, and seven, targeting nine, gives indices one and three."
    ));
    assert!(!recalls_earlier_negative_example(
        "[3, 4, 3, 90] returns [0, 2]."
    ));
}
