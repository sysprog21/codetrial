//! Which board is the newest when a page that reloaded numbers a checkpoint
//! again, and which capture attributes count as numbers at all.

use super::*;

/// A board of page 0 captured at `order`, told apart from the others by `byte`.
fn captured(order: u64, byte: u8) -> BoardSnapshot {
    BoardSnapshot {
        bytes: vec![0xff, 0xd8, byte],
        ink: BoardInk {
            strokes: 3,
            other_strokes: 0,
            page: 0,
        },
        checkpoint: None,
        taken: None,
        order: Some(order),
        edited: None,
    }
}

/// The board `read_board` would answer with, by its last byte.
fn shown(board: &Board) -> Option<u8> {
    board.latest.as_ref().map(|bytes| bytes[2])
}

/// A page that reloads numbers its checkpoints from one again, so the first it
/// takes can be numbered below those kept while it was captured after every
/// board before it: its capture says it is the newest board. Only a checkpoint
/// that carries no capture is dated by its number.
#[test]
fn a_checkpoint_numbered_again_after_a_reload_is_dated_by_its_capture() {
    let (mut board, mut state) = (Board::new(), whiteboard_state());
    for (label, taken, order, byte) in [
        ("Example checkpoint", 2, 10, 1),
        ("Approach checkpoint", 3, 20, 2),
    ] {
        let checkpoint = BoardSnapshot {
            checkpoint: Some(label),
            taken: Some(taken),
            ..captured(order, byte)
        };
        record(&mut board, &mut state, checkpoint);
    }
    let renumbered = BoardSnapshot {
        checkpoint: Some("Trace checkpoint"),
        taken: Some(1),
        ..captured(30, 3)
    };
    record(&mut board, &mut state, renumbered);
    assert_eq!(
        shown(&board),
        Some(3),
        "captured after every board before it"
    );

    let unordered = BoardSnapshot {
        checkpoint: Some("Edge cases checkpoint"),
        taken: Some(1),
        order: None,
        edited: None,
        ..captured(0, 4)
    };
    record(&mut board, &mut state, unordered);
    assert_eq!(shown(&board), Some(3), "numbered before a checkpoint kept");
    assert_eq!(
        board.report_boards().len(),
        5,
        "each is kept for the report"
    );
}

/// When a board was captured is a positive whole number of milliseconds;
/// anything else is no order, and the board is older than no other.
#[test]
fn only_a_positive_whole_capture_orders_a_board() {
    let order = |value: &str| {
        captured_from_attributes(&HashMap::from([(
            "captured".to_string(),
            value.to_string(),
        )]))
    };
    assert_eq!(order("1790000001000"), Some(1_790_000_001_000));
    for value in ["0", "-1", "1.5", "now", ""] {
        assert_eq!(order(value), None, "{value:?}");
    }
    assert_eq!(captured_from_attributes(&HashMap::new()), None);
}
