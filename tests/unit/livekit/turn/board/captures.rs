//! Which board is the newest when the numbers the browser sent cannot be
//! compared as they are: a checkpoint numbered again by a page that reloaded,
//! and a page load whose clock runs behind the one before it; and which
//! capture and load attributes count as numbers at all.

use super::*;

/// A board of page 0 that page load `load` captured at `order`, told apart from
/// the others by `byte`.
fn captured(load: Option<u64>, order: u64, byte: u8) -> BoardSnapshot {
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
        load,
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
            ..captured(None, order, byte)
        };
        record(&mut board, &mut state, checkpoint);
    }
    let renumbered = BoardSnapshot {
        checkpoint: Some("Trace checkpoint"),
        taken: Some(1),
        ..captured(None, 30, 3)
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
        ..captured(None, 0, 4)
    };
    record(&mut board, &mut state, unordered);
    assert_eq!(shown(&board), Some(3), "numbered before a checkpoint kept");
    assert_eq!(
        board.report_boards().len(),
        5,
        "each is kept for the report"
    );
}

/// A new page load captures on its own clock, which can run behind the load
/// before it: it is the newest board whatever its numbers, and its boards are
/// compared with each other alone. A board of a load before it is late, and
/// still counts as drawn.
#[test]
fn a_new_page_load_is_compared_with_its_own_captures_alone() {
    let (mut board, mut state) = (Board::new(), whiteboard_state());
    let mut arrive = |snapshot| {
        record(&mut board, &mut state, snapshot);
        shown(&board)
    };
    assert_eq!(arrive(captured(Some(7), 2_000, 1)), Some(1));
    assert_eq!(arrive(captured(Some(9), 500, 2)), Some(2), "a clock behind");
    assert_eq!(
        arrive(captured(Some(9), 400, 3)),
        Some(2),
        "older in its load"
    );
    assert_eq!(
        arrive(captured(Some(7), 3_000, 4)),
        Some(2),
        "a load before"
    );
    assert_eq!(arrive(captured(Some(9), 600, 5)), Some(5));
    assert_eq!(arrive(captured(None, 700, 6)), Some(6), "no load named");
    assert_eq!(arrive(captured(None, 650, 7)), Some(6), "its capture alone");
    assert!(state.board_drawn);
}

/// A board of a load before the newest one's is not held for its page either,
/// since the page that drew it is gone.
#[test]
fn a_board_of_a_load_before_is_not_held_for_its_page() {
    let (mut board, mut state) = (Board::new(), whiteboard_state());
    record(&mut board, &mut state, captured(Some(7), 2_000, 1));
    record(&mut board, &mut state, captured(Some(9), 500, 2));
    let page_left = BoardSnapshot {
        ink: BoardInk {
            strokes: 3,
            other_strokes: 0,
            page: 1,
        },
        ..captured(Some(7), 3_000, 3)
    };
    record(&mut board, &mut state, page_left);
    assert!(board.pages.iter().all(|entry| entry.held.is_none()));
}

/// A new page load clears the newest capture of every page, so a board of the
/// new load that arrives late is held for its page against that load's
/// captures alone, not dropped for a capture of the load before.
#[test]
fn a_late_board_of_a_new_load_is_held_against_its_own_captures() {
    let (mut board, mut state) = (Board::new(), whiteboard_state());
    let second_page = |snapshot: BoardSnapshot| BoardSnapshot {
        ink: BoardInk {
            page: 1,
            ..snapshot.ink
        },
        ..snapshot
    };
    record(
        &mut board,
        &mut state,
        second_page(captured(Some(7), 2_000, 1)),
    );
    record(&mut board, &mut state, captured(Some(7), 2_100, 2));
    record(&mut board, &mut state, captured(Some(9), 500, 3));
    record(
        &mut board,
        &mut state,
        second_page(captured(Some(9), 400, 4)),
    );
    let held = board
        .pages
        .iter()
        .find(|entry| entry.page == 1)
        .and_then(|entry| entry.held.as_deref());
    assert_eq!(held, Some(&[0xff, 0xd8, 4][..]));
}

/// Loads are remembered as earlier ones up to `MAX_BOARD_LOADS`; one forgotten
/// past that is taken as a new load again.
#[test]
fn a_board_remembers_the_loads_before_up_to_its_bound() {
    let mut board = Board::example();
    let loads = u64::try_from(MAX_BOARD_LOADS).unwrap() + 2;
    for load in 1..=loads {
        board.keep(captured(Some(load), 100, 1));
    }
    assert_eq!(board.loads_before.len(), MAX_BOARD_LOADS);
    board.keep(captured(Some(2), 200, 2));
    assert_eq!(shown(&board), Some(1), "remembered as a load before");
    board.keep(captured(Some(1), 200, 3));
    assert_eq!(shown(&board), Some(3), "forgotten, so a load again");
}

/// A task room keeps the board of a new load whatever its clock says, and
/// refuses one of the load before it, as an interview does.
#[test]
fn a_task_room_takes_a_new_page_load_whatever_its_clock() {
    let mut board = Board::example();
    board.keep(captured(Some(7), 2_000, 1));
    board.keep(captured(Some(9), 500, 2));
    assert_eq!(shown(&board), Some(2), "a clock behind");
    board.keep(captured(Some(7), 3_000, 3));
    assert_eq!(shown(&board), Some(2), "a load before");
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

/// Only a positive whole number names a page load, as for a capture.
#[test]
fn only_a_positive_whole_number_names_a_page_load() {
    let load = |value: &str| {
        load_from_attributes(&HashMap::from([(String::from("load"), value.to_string())]))
    };
    assert_eq!(load("4294967296"), Some(4_294_967_296));
    for refused in ["0", "-3", "1.5", "", "x"] {
        assert_eq!(load(refused), None, "{refused}");
    }
    assert_eq!(load_from_attributes(&HashMap::new()), None);
}
