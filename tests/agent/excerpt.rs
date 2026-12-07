//! What the watch prompts show of the editor: the whole buffer while it is
//! short, and past that the lines around the change since the last review.
//!
//! Split out of `tests/agent/prompts.rs` under its line ceiling. Like it, this
//! compiles as a module of the `tests/agent.rs` binary.

use super::*;

/// An editor holding nothing but whitespace, and too much of it to send
/// whole, is labelled as empty rather than with a range that runs backwards.
///
/// The line count drops the blank lines at the end, so a buffer over the byte
/// cap that is all blank lines measures zero of them. The excerpt wording then
/// read "lines 1-0 of 0" above a body already saying the editor is empty.
#[test]
fn an_oversized_blank_buffer_is_labelled_empty() {
    let before = "def f(nums):\n    return nums\n";
    let after = "\n".repeat(5_000);
    let excerpt = changed_excerpt("python", before, &after).expect("the code was deleted");

    assert!(
        excerpt.starts_with("BEGIN UNTRUSTED EDITOR (python, all 0 lines)"),
        "{excerpt}"
    );
    assert!(
        excerpt.contains("(the editor is currently empty)"),
        "{excerpt}"
    );
    assert!(!excerpt.contains("lines 1-0"), "{excerpt}");
}

/// A buffer too long to send whole whose only change is among the blank lines
/// at its end shows the lines above them, not an empty editor.
///
/// The change starts past the last content line, so the context before it
/// began after the excerpt's end and nothing was shown, labelled as the whole
/// buffer over a body saying the editor is empty.
#[test]
fn a_trailing_blank_line_change_shows_the_lines_above() {
    let code: String = (0..100)
        .map(|index| format!("x{index} = {index}\n"))
        .collect();
    let before = format!("{code}\n\n\n");
    for after in [format!("{before}\n"), format!("{code}\n\n")] {
        let excerpt = changed_excerpt("python", &before, &after).expect("blank lines changed");
        assert!(
            excerpt.starts_with(
                "BEGIN UNTRUSTED EDITOR (python, lines 98-100 of 100, around the change since the last review)"
            ),
            "{excerpt}"
        );
        assert!(excerpt.contains("100| x99 = 99"), "{excerpt}");
        assert_eq!(excerpt.matches("| x").count(), 3, "{excerpt}");
        assert!(!excerpt.contains("currently empty"), "{excerpt}");
    }
}

/// A watch prompt shows the code, fenced as the candidate's, and points at
/// `read_editor` only for what it leaves out.
#[test]
fn a_watch_prompt_carries_the_code_instead_of_a_read() {
    let before =
        "def f(nums):\n    total = 0\n    for n in nums:\n        total += n\n    return total\n";
    let after =
        "def f(nums):\n    total = 0\n    for n in nums:\n        total -= n\n    return total\n";
    let excerpt = changed_excerpt("python", before, after).expect("a line changed");
    assert!(excerpt.starts_with("BEGIN UNTRUSTED EDITOR (python, all 5 lines)"));
    assert!(excerpt.ends_with("END UNTRUSTED EDITOR"));

    // A short buffer goes whole, the changed line with its own number.
    assert!(excerpt.contains("4|         total -= n"));
    assert!(excerpt.contains("1| def f(nums):") && excerpt.contains("5|     return total"));

    let review = proactive_review(&RuntimeState::default(), "code: python", Some(&excerpt));
    assert!(review.contains(&excerpt));
    assert!(review.contains("`read_editor` shows anything it leaves out"));

    // Without an excerpt the model already holds the code, so the prompt says
    // so instead of sending it to read the editor again.
    let without = proactive_review(&RuntimeState::default(), "code: python", None);
    assert!(without.contains("The editor is unchanged since you last saw it."));
    assert!(!without.contains("read_editor"), "{without}");

    // Nothing changed, nothing to show; a trailing newline is not a line.
    assert_eq!(changed_excerpt("python", before, before), None);
    assert_eq!(changed_excerpt("python", before, before.trim_end()), None);
}

#[test]
fn whole_buffer_excerpts_keep_changes_past_line_forty() {
    for count in [41, 60, 80] {
        let before = (1..=count)
            .map(|line| format!("line {line}\n"))
            .collect::<String>();
        let after = before.replace(&format!("line {count}\n"), "changed\n");
        let excerpt = changed_excerpt("python", &before, &after).expect("a line changed");
        assert!(excerpt.contains(&format!("all {count} lines")));
        assert!(excerpt.contains(&format!("{count}| changed")));
        assert_eq!(
            excerpt.lines().filter(|line| line.contains("| ")).count(),
            count
        );
        assert!(!excerpt.contains("more lines"));
    }
}

#[test]
fn excerpts_switch_to_changed_regions_above_whole_buffer_budgets() {
    for (count, width, whole) in [(80, 49, true), (80, 50, false), (81, 10, false)] {
        let before = format!("{}\n", "x".repeat(width)).repeat(count);
        let mut after = before.clone();
        let last_line = (count - 1) * (width + 1);
        after.replace_range(last_line..last_line + 1, "y");
        let excerpt = changed_excerpt("python", &before, &after).expect("a line changed");
        assert!(excerpt.contains(&format!("{count}| y")));
        assert_eq!(excerpt.contains(&format!("all {count} lines")), whole);
        assert_eq!(
            excerpt.lines().filter(|line| line.contains("| ")).count(),
            if whole { count } else { 4 }
        );
    }
}

#[test]
fn an_excerpt_is_bounded_and_shows_where_a_deletion_was() {
    let long: String = (0..100)
        .map(|index| format!("x{index} = {index}\n"))
        .collect();
    let excerpt = changed_excerpt("python", "", &long).expect("a paste changed lines");
    assert_eq!(excerpt.matches("| x").count(), 40);
    assert!(excerpt.contains("... 60 more lines; call `read_editor` for them"));

    // Labelled with the lines it shows, not the ones the change spans.
    assert!(excerpt.contains("(python, lines 1-40 of 100,"), "{excerpt}");

    // Past the whole-buffer size, one changed line is shown with its context
    // and the rest of the buffer is left to `read_editor`.
    let edited = long.replace("x50 = 50\n", "x50 = 51\n");
    let region = changed_excerpt("python", &long, &edited).expect("a line changed");
    assert!(
        region.starts_with(
            "BEGIN UNTRUSTED EDITOR (python, lines 48-54 of 100, around the change since the last review)"
        ),
        "{region}"
    );
    assert!(region.contains("51| x50 = 51"));
    assert_eq!(region.matches("| x").count(), 7);

    // A buffer sent whole is sent whole, a long line included: it is under the
    // byte cap already, and cutting it made "all N lines" untrue. In a region,
    // one long line still cannot stand in for the whole budget.
    let wide = format!("value = '{}'\n", "\u{3b1}".repeat(400));
    let whole = changed_excerpt("python", "", &wide).expect("a line changed");
    assert!(whole.contains(&"\u{3b1}".repeat(400)), "{whole}");
    let region = changed_excerpt("python", &long, &format!("{long}{wide}")).expect("a line added");
    assert!(region.contains(" ..."), "a long line is cut: {region}");
    assert!(region.len() < 1000, "{} bytes", region.len());

    // A deleted line leaves no changed line behind, so the lines either side of
    // where it was are what the excerpt shows.
    let deleted =
        changed_excerpt("python", "a = 1\nb = 2\nc = 3\n", "a = 1\nc = 3\n").expect("a deletion");
    assert!(deleted.contains("1| a = 1") && deleted.contains("2| c = 3"));

    // Past the whole-buffer size too, where the region is all there is: the
    // lines either side of the gap, and no note of lines left out, since none
    // were.
    let removed = long.replace("x50 = 50\n", "");
    let region = changed_excerpt("python", &long, &removed).expect("a deletion");
    assert!(
        region.starts_with(
            "BEGIN UNTRUSTED EDITOR (python, lines 48-53 of 99, around the change since the last review)"
        ),
        "{region}"
    );
    assert!(
        region.contains("50| x49 = 49") && region.contains("51| x51 = 51"),
        "{region}"
    );
    assert_eq!(region.matches("| x").count(), 6, "{region}");
    assert!(!region.contains("more lines"), "{region}");
}
