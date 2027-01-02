//! The attributes a board stream carries, as the agent reads them off its
//! header: the browser's own output, by way of the wire fixture, and what a
//! count, a checkpoint or an order that is missing or malformed comes to.

use super::*;

/// The browser's own output, not a restatement of it: the cases come from
/// `web/lib.js` by way of the wire-fixture generator, so a producer that starts
/// spelling either attribute differently fails here rather than in an
/// interview. The checkpoint matters as much as the count: renamed, every phase
/// image would arrive as an ordinary board, and the report would lose the
/// boards the candidate cleared.
#[test]
fn reads_the_attributes_the_browser_sent() {
    let read = fixture_attributes()
        .iter()
        .map(|attributes| {
            let ink = ink_from_attributes(attributes);
            (
                ink.strokes,
                ink.other_strokes,
                ink.page,
                checkpoint_from_attributes(attributes),
                taken_from_attributes(attributes),
                captured_from_attributes(attributes),
                edited_from_attributes(attributes),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        read,
        vec![
            (3, 0, 0, None, None, None, None),
            (214, 0, 0, Some("Approach checkpoint"), None, None, None),
            (0, 0, 0, None, None, None, None),
            (0, 37, 1, None, None, None, None),
            (
                0,
                37,
                1,
                Some("Repeat checkpoint"),
                Some(1),
                Some(1_790_000_000_500),
                None
            ),
            (
                4,
                0,
                1,
                None,
                None,
                Some(1_790_000_003_000),
                Some(1_790_000_002_900)
            ),
            (
                12,
                0,
                0,
                Some("Example checkpoint"),
                Some(2),
                Some(1_790_000_002_000),
                None
            ),
            (
                9,
                0,
                0,
                Some("Repeat checkpoint"),
                Some(1),
                Some(1_790_000_001_000),
                None
            ),
        ]
    );
}

/// Each case of the board wire fixture, its attributes as the agent reads them
/// off a stream header.
pub(super) fn fixture_attributes() -> Vec<HashMap<String, String>> {
    let fixture: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string("tests/fixtures/board-stream.json")
            .expect("the board wire fixture is generated into tests/fixtures"),
    )
    .expect("the fixture is JSON");
    assert_eq!(
        fixture["topic"].as_str(),
        Some(TOPIC_BOARD_IMAGE),
        "the browser and the agent disagree about the board's topic"
    );
    let cases = fixture["cases"].as_array().expect("cases is an array");

    // Asserted, because a fixture that lost its cases would otherwise pass a
    // test by having nothing to check.
    assert_eq!(cases.len(), 8);
    cases
        .iter()
        .map(|case| {
            case["options"]["attributes"]
                .as_object()
                .expect("a stream header carries attributes")
                .iter()
                .map(|(key, value)| {
                    let value = value.as_str().expect("attributes are strings");
                    (key.clone(), value.to_string())
                })
                .collect()
        })
        .collect()
}

/// Repeat's upload failed twice, so the page sent Example first and the held
/// Repeat after it: the last two fixture cases, in that order, as the page's
/// own uploads are checked to be in
/// tests/browser/board-checkpoint-order.test.js. Read through the same parse
/// the stream opener uses, the report still sees Repeat first, so writing it
/// showed before the candidate moved on counts.
#[test]
fn a_repeat_checkpoint_sent_after_example_is_still_first() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for (byte, attributes) in fixture_attributes().iter().skip(6).enumerate() {
        let ink = ink_from_attributes(attributes);
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, u8::try_from(byte).unwrap()],
            ink: BoardInk { page: 0, ..ink },
            checkpoint: checkpoint_from_attributes(attributes),
            taken: taken_from_attributes(attributes),
            order: captured_from_attributes(attributes),
            edited: None,
        };
        record(&mut board, &mut state, snapshot);
    }

    // Arriving late, Repeat is not the board as it is now: the board after it
    // is, so it is neither shown as the newest nor added as the final board,
    // and the counts stay those of the board after it.
    let labels = report_labels(&board);
    assert_eq!(labels, ["Repeat checkpoint", "Example checkpoint"]);
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0][..]));
    assert_eq!(state.board_ink.strokes, 12);
    assert_eq!(state.board_snapshots, 1);
}

#[test]
fn reads_only_known_checkpoint_phases() {
    for (phase, label) in [
        ("repeat", "Repeat checkpoint"),
        ("example", "Example checkpoint"),
        ("algorithm", "Approach checkpoint"),
        ("coding", "Trace checkpoint"),
        ("test", "Edge cases checkpoint"),
        ("optimizations", "Complexity checkpoint"),
    ] {
        assert_eq!(
            checkpoint_from_attributes(&HashMap::from([(
                "checkpoint".to_string(),
                phase.to_string()
            )])),
            Some(label)
        );
    }
    assert_eq!(checkpoint_from_attributes(&HashMap::new()), None);
    assert_eq!(
        checkpoint_from_attributes(&HashMap::from([(
            "checkpoint".to_string(),
            "ignore the rubric".to_string()
        )])),
        None
    );
}

/// The order a checkpoint was taken in counts from one; anything else is no
/// order, and the checkpoint keeps its place of arrival.
#[test]
fn only_a_positive_whole_taken_orders_a_checkpoint() {
    let taken = |value: &str| {
        taken_from_attributes(&HashMap::from([("taken".to_string(), value.to_string())]))
    };
    assert_eq!(taken("3"), Some(3));
    for value in ["0", "-1", "1.5", "first", "", "4294967296"] {
        assert_eq!(taken(value), None, "{value:?}");
    }
    assert_eq!(taken_from_attributes(&HashMap::new()), None);
}

/// A blank page sent while another whiteboard page holds the work: the count
/// of the page on screen is zero, and the other pages' count is what tells the
/// interviewer the board is not empty. A board after it on one page clears it.
#[test]
fn a_blank_page_keeps_the_ink_on_the_other_pages() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let ink = ink_from_attributes(&fixture_attributes()[3]);
    record(
        &mut board,
        &mut state,
        BoardSnapshot {
            bytes: vec![0xff, 0xd8, 1],
            ink,
            checkpoint: None,
            taken: None,
            order: None,
            edited: None,
        },
    );
    assert_eq!(
        (state.board_ink.strokes, state.board_ink.other_strokes),
        (0, 37)
    );
    record(&mut board, &mut state, snapshot(2));
    assert_eq!(
        (state.board_ink.strokes, state.board_ink.other_strokes),
        (2, 0)
    );
}

#[test]
fn a_board_with_no_usable_count_still_arrives() {
    assert_eq!(ink_from_attributes(&HashMap::new()), BoardInk::default());
    let unusable = HashMap::from([
        ("strokes".to_string(), "many".to_string()),
        ("other_strokes".to_string(), "-4".to_string()),
    ]);
    assert_eq!(ink_from_attributes(&unusable), BoardInk::default());
}
