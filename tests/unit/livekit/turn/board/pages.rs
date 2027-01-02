//! Boards of several whiteboard pages on their way to Gemini: which images go
//! out, in which order and how many, one per `BOARD_SEND_INTERVAL` with the
//! page on screen last.

use super::*;

/// A board of whiteboard page `page`, told apart from the others by `byte`.
fn page_board(page: u32, byte: u8) -> BoardSnapshot {
    BoardSnapshot {
        bytes: vec![0xff, 0xd8, byte],
        ink: BoardInk {
            strokes: 3,
            other_strokes: 0,
            page,
        },
        checkpoint: None,
        taken: None,
        order: None,
        edited: None,
    }
}

/// A board of page `page` that the browser captured `order`th.
fn opened(order: u64, page: u32, byte: u8) -> BoardSnapshot {
    BoardSnapshot {
        order: Some(order),
        edited: None,
        ..page_board(page, byte)
    }
}

/// The boards that go out when each of `boards` arrives at its offset from the
/// start, with a send offered after each as the room loop does, and one tick
/// a second for `ticks` seconds among them, followed by what `resend` shows.
/// Each is the base64 opening of its bytes, read off the socket up to a text
/// sent last, which frames written in order cannot pass.
async fn sent_in_order(boards: Vec<(u64, BoardSnapshot)>, ticks: u32) -> Vec<String> {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = played(&mut gemini, boards, ticks).await;
    board.resend(&mut gemini).await.unwrap();
    sent_until_done(&mut gemini, &mut frames).await
}

/// The boards the interval sends of `boards` alone, as `sent_in_order` reads
/// them, with no `resend` after the last tick to put the page on screen last.
/// On a session already open, so a run of many sequences opens one socket
/// rather than one each.
async fn sent_by_ticks(
    gemini: &mut GeminiLiveSession,
    frames: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
    boards: Vec<(u64, BoardSnapshot)>,
    ticks: u32,
) -> Vec<String> {
    played(gemini, boards, ticks).await;
    sent_until_done(gemini, frames).await
}

/// A new board after each of `boards` arrives at its offset from the start,
/// sending to `gemini`, with a send offered after each and one tick a second
/// for `ticks` seconds.
async fn played(
    gemini: &mut GeminiLiveSession,
    boards: Vec<(u64, BoardSnapshot)>,
    ticks: u32,
) -> Board {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    let mut tick = 1;
    for (at, snapshot) in boards {
        let now = start + Duration::from_millis(at);
        while tick <= ticks && start + BOARD_SEND_INTERVAL * tick <= now {
            board
                .send_if_due(gemini, start + BOARD_SEND_INTERVAL * tick)
                .await
                .unwrap();
            tick += 1;
        }
        record(&mut board, &mut state, snapshot);
        board.send_if_due(gemini, now).await.unwrap();
    }
    for tick in tick..=ticks {
        board
            .send_if_due(gemini, start + BOARD_SEND_INTERVAL * tick)
            .await
            .unwrap();
    }
    board
}

/// The boards read off the socket, each as the base64 opening of its bytes, up
/// to a text sent now: frames arrive in the order they were written, so a board
/// sent before it is never missed.
async fn sent_until_done(
    gemini: &mut GeminiLiveSession,
    frames: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
) -> Vec<String> {
    gemini
        .send_context("every board is out", false)
        .await
        .unwrap();
    let mut sent = Vec::new();
    loop {
        let frame = next_frame(frames).await;
        if frame.contains("every board is out") {
            return sent;
        }
        let opening = frame
            .split("/9")
            .nth(1)
            .map(|rest| format!("/9{}", &rest[..2]))
            .expect("a board this test sent");
        sent.push(opening);
    }
}

/// The case #1111 reports: page 1 goes out, the candidate draws on it again
/// inside the interval and moves to page 2. That second board of page 1 is the
/// last stroke the interviewer would see of it, so it is not replaced by page
/// 2's: the next tick shows it, and the one after shows page 2, the page on
/// screen, last. `read_board` then answers with page 2.
#[tokio::test]
async fn a_page_left_inside_the_interval_goes_out_before_the_page_on_screen() {
    let sent = sent_in_order(
        vec![
            (0, page_board(1, 0x10)),
            (500, page_board(1, 0x11)),
            (600, page_board(2, 0x20)),
        ],
        3,
    )
    .await;
    assert_eq!(sent, ["/9gQ", "/9gR", "/9gg", "/9gg"]);
}

/// Repeated edits of one page send only the newest of them, and so do repeated
/// edits of the page moved to: page 1's third board goes out and its second
/// never does, then page 2's second.
#[tokio::test]
async fn only_the_newest_board_of_each_page_goes_out() {
    let sent = sent_in_order(
        vec![
            (0, page_board(1, 0x10)),
            (200, page_board(1, 0x11)),
            (400, page_board(1, 0x12)),
            (600, page_board(2, 0x20)),
            (800, page_board(2, 0x21)),
        ],
        3,
    )
    .await;
    assert_eq!(sent, ["/9gQ", "/9gS", "/9gh", "/9gh"]);
}

/// Rapid switches: page 0 goes out, then the candidate moves through pages 1
/// and 2, back to 1, back to 0 and on to 2, each inside the interval. A page
/// moved back to and left again keeps one held board, the newest; the page
/// returned to is no longer held, since it is on screen and goes last; and page
/// 0, left again with the board Gemini already saw of it, is skipped. Three
/// images in all, one a second.
#[tokio::test]
async fn rapid_switches_send_each_page_once_and_skip_one_already_seen() {
    let sent = sent_in_order(
        vec![
            (0, page_board(0, 0x30)),
            (100, page_board(1, 0x10)),
            (200, page_board(2, 0x20)),
            (300, page_board(1, 0x10)),
            (400, page_board(0, 0x30)),
            (500, page_board(2, 0x20)),
        ],
        4,
    )
    .await;
    assert_eq!(sent, ["/9gw", "/9gQ", "/9gg", "/9gg"]);
}

/// A held board that went out is what Gemini last saw of its page, so moving
/// back to that page and away again with the same board holds nothing: page
/// 0's second board goes out from the held boards at the first tick, and page
/// 1 is the only image after it.
#[tokio::test]
async fn a_page_shown_from_the_held_boards_is_not_held_again_unchanged() {
    let sent = sent_in_order(
        vec![
            (0, page_board(0, 0x30)),
            (500, page_board(0, 0x31)),
            (600, page_board(1, 0x10)),
            (1_100, page_board(0, 0x31)),
            (1_200, page_board(1, 0x10)),
        ],
        4,
    )
    .await;
    assert_eq!(sent, ["/9gw", "/9gx", "/9gQ", "/9gQ"]);
}

/// `read_board` answers with the page on screen while a page left is still
/// held, and does not cancel it: the held board goes out at the next tick, and
/// the page on screen after it again, so it is still the last image Gemini has.
#[tokio::test]
async fn a_read_inside_the_interval_leaves_the_held_page_owed() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, start).await.unwrap();
    record(&mut board, &mut state, page_board(1, 0x11));
    record(&mut board, &mut state, page_board(2, 0x20));
    board.resend(&mut gemini).await.unwrap();
    // `resend` reads the real clock, so the ticks start well past it.
    for tick in 2..=5 {
        board
            .send_if_due(&mut gemini, start + BOARD_SEND_INTERVAL * tick)
            .await
            .unwrap();
    }
    let sent = sent_until_done(&mut gemini, &mut frames).await;
    assert_eq!(sent, ["/9gQ", "/9gg", "/9gR", "/9gg"]);
}

/// Page 1 shown, page 2 shown a tick later, and a session started without
/// resumption on page 2 a tick after that: the start the cold-session tests
/// share. Returns the board, the state and when the new session started.
async fn cold_recovery_on_page_two(
    gemini: &mut GeminiLiveSession,
) -> (Board, RuntimeState, Instant) {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(gemini, start).await.unwrap();
    record(&mut board, &mut state, page_board(2, 0x20));
    let tick = start + BOARD_SEND_INTERVAL;
    board.send_if_due(gemini, tick).await.unwrap();

    let recovered = tick + BOARD_SEND_INTERVAL;
    let image = board.image_for_new_session().expect("the page on screen");
    board.recovered_image(&image, recovered);
    (board, state, recovered)
}

/// A session that starts without resumption has seen only the recovery image,
/// so what the old session was shown of the other pages no longer skips them:
/// page 1, shown to the old session, then left again unchanged right after a
/// cold recovery on page 2, is held and goes out before page 3.
#[tokio::test]
async fn a_cold_session_is_shown_a_page_only_the_old_session_saw() {
    let (mut gemini, mut frames) = live_session().await;
    let (mut board, mut state, recovered) = cold_recovery_on_page_two(&mut gemini).await;
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, recovered).await.unwrap();
    record(&mut board, &mut state, page_board(3, 0x30));
    for after in 1..=3 {
        board
            .send_if_due(&mut gemini, recovered + BOARD_SEND_INTERVAL * after)
            .await
            .unwrap();
    }
    let sent = sent_until_done(&mut gemini, &mut frames).await;
    assert_eq!(sent, ["/9gQ", "/9gg", "/9gQ", "/9gw"]);
}

/// A page the old session was shown and the candidate never goes back to is
/// still shown to a cold session, and the page on screen then goes out again
/// so it stays the last image: otherwise the interviewer is told of ink on
/// another page it has never seen.
#[tokio::test]
async fn a_cold_session_is_shown_a_page_left_before_it_started() {
    let (mut gemini, mut frames) = live_session().await;
    let (mut board, _state, recovered) = cold_recovery_on_page_two(&mut gemini).await;
    for after in 1..=3 {
        board
            .send_if_due(&mut gemini, recovered + BOARD_SEND_INTERVAL * after)
            .await
            .unwrap();
    }
    let sent = sent_until_done(&mut gemini, &mut frames).await;
    assert_eq!(sent, ["/9gQ", "/9gg", "/9gQ", "/9gg"]);
}

/// A cold session is shown the pages the old one saw ahead of the pages held,
/// but no more boards than `MAX_BOARD_PAGES` in all: handed boards of more
/// pages, which `board_stream_refusal` keeps off the wire, the pages touched
/// longest ago are forgotten, as `Board::touch` forgets them.
#[tokio::test]
async fn a_cold_session_holds_no_more_pages_than_a_board_remembers() {
    let (mut gemini, _frames) = live_session().await;
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    for page in 0..4_u8 {
        record(&mut board, &mut state, page_board(page.into(), 0x10 + page));
        board
            .send_if_due(&mut gemini, start + BOARD_SEND_INTERVAL * page.into())
            .await
            .unwrap();
    }
    for page in 4..8_u8 {
        record(&mut board, &mut state, page_board(page.into(), 0x10 + page));
    }
    board.image_for_new_session().expect("the page on screen");
    let pages = held(&board)
        .iter()
        .map(|(page, _)| *page)
        .collect::<Vec<_>>();
    assert_eq!(pages, [3, 4, 5, 6]);
}

/// A cold session whose recovery image never went out is still owed the page
/// on screen, though the old session was shown it: the next tick sends it,
/// rather than leaving the new interviewer told of a drawing it never gets.
#[tokio::test]
async fn a_cold_session_whose_recovery_image_failed_is_owed_the_page_on_screen() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, start).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gQ"));

    board.image_for_new_session().expect("the page on screen");
    let (mut gemini, mut frames) = live_session().await;
    board
        .send_if_due(&mut gemini, start + BOARD_SEND_INTERVAL)
        .await
        .unwrap();
    assert_eq!(sent_until_done(&mut gemini, &mut frames).await, ["/9gQ"]);
}

/// A held board whose write fails stays where it was, owed, as the board on
/// screen does: the next tick on a working socket shows it before the page on
/// screen, and a page touched before it, here page 3, is still the one a page
/// past `MAX_BOARD_PAGES` forgets first.
#[tokio::test]
async fn a_held_board_whose_write_failed_is_still_sent_first() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let start = Instant::now();
    record(&mut board, &mut state, page_board(3, 0x30));
    board.send_if_due(&mut gemini, start).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gw"));
    let shown = start + BOARD_SEND_INTERVAL;
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, shown).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gQ"));
    record(&mut board, &mut state, page_board(1, 0x11));
    record(&mut board, &mut state, page_board(2, 0x20));
    let order = pages(&board);
    assert_ne!(order.first(), Some(&1), "{order:?}");

    let _ = gemini.shutdown().await;
    let failed = shown + BOARD_SEND_INTERVAL;
    assert!(board.send_if_due(&mut gemini, failed).await.is_err());
    assert_eq!(pages(&board), order);

    let (mut gemini, mut frames) = live_session().await;
    let again = failed + BOARD_SEND_INTERVAL;
    board.send_if_due(&mut gemini, again).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gR"));
    board
        .send_if_due(&mut gemini, again + BOARD_SEND_INTERVAL)
        .await
        .unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gg"));
}

/// The readers finish out of order: page 1's second board, sent before the
/// switch to page 2, arrives after page 2's. It is page 1's newest board, so it
/// is held to go out first, but page 2 stays the page on screen, last to go
/// out and the one `read_board` answers with.
#[tokio::test]
async fn a_board_of_the_page_left_that_arrives_late_does_not_take_the_screen_back() {
    let sent = sent_in_order(
        vec![
            (0, opened(1, 1, 0x10)),
            (100, opened(3, 2, 0x20)),
            (200, opened(2, 1, 0x11)),
        ],
        3,
    )
    .await;
    assert_eq!(sent, ["/9gQ", "/9gR", "/9gg", "/9gg"]);
}

/// A late board takes its place among the held boards by when it was
/// captured: pages 3, 0 and 1 are left in turn, page 3 with the board Gemini
/// saw, and page 0's board arrives after page 1 is already held, yet goes out
/// before it, in the order the pages were left, with page 2, on screen, last.
#[tokio::test]
async fn a_late_board_goes_out_in_the_order_its_page_was_left() {
    let sent = sent_in_order(
        vec![
            (0, opened(1, 3, 0x30)),
            (100, opened(3, 1, 0x10)),
            (200, opened(4, 2, 0x20)),
            (300, opened(2, 0, 0x00)),
        ],
        3,
    )
    .await;
    assert_eq!(sent, ["/9gw", "/9gA", "/9gQ", "/9gg", "/9gg"]);
}

/// A late board of the page left that is the one Gemini was already shown of
/// it is not held to be shown again, as a page left unchanged is not.
#[tokio::test]
async fn a_late_board_gemini_already_saw_is_not_held() {
    let sent = sent_in_order(
        vec![
            (0, opened(1, 1, 0x10)),
            (100, opened(3, 2, 0x20)),
            (200, opened(2, 1, 0x10)),
        ],
        2,
    )
    .await;
    assert_eq!(sent, ["/9gQ", "/9gg", "/9gg"]);
}

/// A late board of the page left that is the one Gemini was already shown of
/// it is the newest of that page all the same: a stroke drawn and undone
/// before the switch leaves a held board showing the stroke, and the undo
/// image arriving late clears it, so Gemini is never shown the removed stroke.
#[tokio::test]
async fn a_late_board_gemini_already_saw_clears_an_older_held_board_of_its_page() {
    let sent = sent_in_order(
        vec![
            (0, opened(1, 0, 0x00)),
            (100, opened(2, 0, 0x01)),
            (200, opened(4, 1, 0x10)),
            (300, opened(3, 0, 0x00)),
        ],
        2,
    )
    .await;
    assert_eq!(sent, ["/9gA", "/9gQ", "/9gQ"]);
}

/// A checkpoint taken while another page holds ink shows every page with ink,
/// not the page on screen, so it is kept for the report alone: Gemini and
/// `read_board` keep the page on screen, which the browser sends beside it as
/// an ordinary board, and the hint hold counts no change to the board. Read
/// off the browser's own stream header in the wire fixture.
#[test]
fn a_checkpoint_of_every_page_with_ink_is_kept_for_the_report_alone() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let blank = BoardSnapshot {
        ink: BoardInk {
            strokes: 0,
            other_strokes: 37,
            page: 1,
        },
        ..page_board(1, 0x10)
    };
    record(&mut board, &mut state, blank);
    let revisions = state.hint_attempt.board_revisions;
    let attributes = &attributes::fixture_attributes()[4];
    let every_page = BoardSnapshot {
        bytes: vec![0xff, 0xd8, 0x77],
        ink: ink_from_attributes(attributes),
        checkpoint: checkpoint_from_attributes(attributes),
        taken: taken_from_attributes(attributes),
        order: captured_from_attributes(attributes),
        edited: None,
    };
    assert!(!record(&mut board, &mut state, every_page));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x10][..]));
    assert_eq!(state.hint_attempt.board_revisions, revisions);
    assert_eq!(state.board_snapshots, 1);
    assert!(held(&board).is_empty());
    let report = board
        .report_boards()
        .into_iter()
        .map(|image| (image.label, image.bytes))
        .collect::<Vec<_>>();
    assert_eq!(
        report,
        [
            ("Repeat checkpoint", vec![0xff, 0xd8, 0x77]),
            ("Final board", vec![0xff, 0xd8, 0x10]),
        ]
    );
}

/// A checkpoint of the page left can be the only capture of its last drawing,
/// the browser having seen its upload succeed: arriving after a checkpoint
/// taken later, of every page with ink, and the page on screen sent beside it,
/// it is still filed in its place and held for Gemini, while the page on
/// screen and its counts stay as they are.
#[test]
fn a_late_checkpoint_of_the_page_left_is_held_for_gemini() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let ink = BoardInk {
        strokes: 0,
        other_strokes: 3,
        page: 1,
    };
    let approach = BoardSnapshot {
        ink,
        checkpoint: Some("Approach checkpoint"),
        taken: Some(2),
        ..opened(2, 1, 0x10)
    };
    record(&mut board, &mut state, approach);
    let on_screen = BoardSnapshot {
        ink,
        ..opened(3, 1, 0x10)
    };
    record(&mut board, &mut state, on_screen);
    let example = BoardSnapshot {
        checkpoint: Some("Example checkpoint"),
        taken: Some(1),
        ..opened(1, 0, 0x00)
    };
    assert!(!record(&mut board, &mut state, example));
    assert_eq!(board.latest_page, Some(1));
    assert_eq!(
        (state.board_ink.strokes, state.board_ink.other_strokes),
        (0, 3)
    );
    assert_eq!(held(&board), [(0, vec![0xff, 0xd8, 0x00])]);
    let labels = board
        .checkpoints
        .iter()
        .map(|(label, _, _)| *label)
        .collect::<Vec<_>>();
    assert_eq!(labels, ["Example checkpoint", "Approach checkpoint"]);
}

/// A checkpoint is late when one taken after it is already kept, and only an
/// earlier capture makes a board older, as in `record`: boards that carry no
/// capture number are not older than one another, so a checkpoint of the page
/// left that was taken earlier still replaces the board held of its page.
#[test]
fn a_late_checkpoint_no_older_by_capture_is_held_for_its_page() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    record(&mut board, &mut state, page_board(1, 0x10));
    let approach = BoardSnapshot {
        checkpoint: Some("Approach checkpoint"),
        taken: Some(2),
        ..page_board(2, 0x20)
    };
    record(&mut board, &mut state, approach);
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x10])]);
    let example = BoardSnapshot {
        checkpoint: Some("Example checkpoint"),
        taken: Some(1),
        ..page_board(1, 0x11)
    };
    assert!(!record(&mut board, &mut state, example));
    assert_eq!(board.latest_page, Some(2));
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x11])]);
}

/// Page 1's Repeat failed and was held while the stroke drawn after it went
/// out, then page 2 took Example; the Repeat, retried last, was captured before
/// page 1's newer board, so it does not replace it among the held boards.
#[test]
fn a_retried_checkpoint_does_not_replace_a_newer_board_of_its_page() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    record(&mut board, &mut state, opened(2, 1, 0x11));
    record(&mut board, &mut state, opened(3, 2, 0x20));
    let example = BoardSnapshot {
        checkpoint: Some("Example checkpoint"),
        taken: Some(2),
        ..opened(4, 2, 0x21)
    };
    record(&mut board, &mut state, example);
    let repeat = BoardSnapshot {
        checkpoint: Some("Repeat checkpoint"),
        taken: Some(1),
        ..opened(1, 1, 0x10)
    };
    assert!(!record(&mut board, &mut state, repeat));
    assert_eq!(board.latest_page, Some(2));
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x11])]);
}

/// A Repeat retried after the board drawn after it, with no checkpoint taken
/// since, is not late by its number, but it was captured first, so the newer
/// board stays the one on screen and its counts stand.
#[test]
fn a_retried_checkpoint_does_not_take_the_screen_from_a_newer_board() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let newer = BoardSnapshot {
        ink: BoardInk {
            strokes: 4,
            other_strokes: 0,
            page: 0,
        },
        ..opened(2, 0, 0x11)
    };
    record(&mut board, &mut state, newer);
    let repeat = BoardSnapshot {
        checkpoint: Some("Repeat checkpoint"),
        taken: Some(1),
        ..opened(1, 0, 0x10)
    };
    assert!(!record(&mut board, &mut state, repeat));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x11][..]));
    assert_eq!(state.board_ink.strokes, 4);
    assert!(held(&board).is_empty());
    assert_eq!(board.checkpoints.len(), 1, "still filed for the report");
}

/// Only an earlier capture makes a board late: one captured with the same
/// number as the newest, as a retry of a board that did arrive is, and one that
/// carries no number are both taken in as the board on screen. A board with no
/// number leaves the newest number as it was, so one captured before that still
/// arrives late.
#[test]
fn a_board_captured_no_earlier_than_the_newest_is_taken_in() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    record(&mut board, &mut state, opened(2, 0, 0x10));
    record(&mut board, &mut state, opened(2, 0, 0x11));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x11][..]));
    record(&mut board, &mut state, page_board(0, 0x12));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x12][..]));
    assert!(!record(&mut board, &mut state, opened(1, 0, 0x13)));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x12][..]));
}

/// A checkpoint of the page on screen that arrives after one taken later is
/// not held: the page on screen goes out as it is now, never as an image of
/// it from before.
#[test]
fn a_late_checkpoint_of_the_page_on_screen_is_not_held() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let approach = BoardSnapshot {
        checkpoint: Some("Approach checkpoint"),
        taken: Some(2),
        ..opened(2, 0, 0x01)
    };
    record(&mut board, &mut state, approach);
    let example = BoardSnapshot {
        checkpoint: Some("Example checkpoint"),
        taken: Some(1),
        ..opened(1, 0, 0x00)
    };
    assert!(!record(&mut board, &mut state, example));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x01][..]));
    assert!(held(&board).is_empty());

    // One with no capture is late by its number alone, so no capture of its
    // page is newer than it: only being the page on screen keeps it unheld.
    let unordered = BoardSnapshot {
        checkpoint: Some("Trace checkpoint"),
        taken: Some(1),
        order: None,
        edited: None,
        ..opened(0, 0, 0x02)
    };
    assert!(!record(&mut board, &mut state, unordered));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x01][..]));
    assert!(held(&board).is_empty(), "the page on screen is never held");
}

/// The counts beside the board are those of the page on screen: a late board of
/// the page left does not replace them, though it is held as that page's board.
#[test]
fn a_late_board_of_the_page_left_keeps_the_counts_of_the_page_on_screen() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    record(&mut board, &mut state, opened(1, 1, 0x10));
    let on_screen = BoardSnapshot {
        ink: BoardInk {
            strokes: 0,
            other_strokes: 3,
            page: 2,
        },
        ..opened(4, 2, 0x20)
    };
    record(&mut board, &mut state, on_screen);
    let late = BoardSnapshot {
        ink: BoardInk {
            strokes: 5,
            other_strokes: 0,
            page: 1,
        },
        ..opened(3, 1, 0x11)
    };
    record(&mut board, &mut state, late);
    assert_eq!(board.latest_page, Some(2));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x20][..]));
    assert_eq!(
        (state.board_ink.strokes, state.board_ink.other_strokes),
        (0, 3)
    );
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x11])]);

    // A later arrival older still does not replace the late board held.
    record(&mut board, &mut state, opened(2, 1, 0x12));
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x11])]);
}

/// A late board older than one already here of its page is dropped: on the
/// page on screen it is not the board as it is now, and for a page left it
/// does not replace the newer board held. What it shows was still drawn.
#[test]
fn a_late_board_older_than_its_page_newest_is_dropped_but_counts_as_drawn() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let cleared = BoardSnapshot {
        ink: BoardInk {
            strokes: 0,
            other_strokes: 0,
            page: 1,
        },
        ..opened(3, 1, 0x11)
    };
    record(&mut board, &mut state, cleared);
    assert!(!record(&mut board, &mut state, opened(2, 1, 0x10)));
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x11][..]));
    assert_eq!(state.board_ink.strokes, 0);
    assert_eq!(state.hint_attempt.board_revisions, 1);
    assert!(state.board_drawn, "the late board showed three strokes");
    assert!(held(&board).is_empty(), "the page on screen is not held");

    record(&mut board, &mut state, opened(5, 2, 0x20));
    record(&mut board, &mut state, opened(1, 1, 0x12));
    assert_eq!(board.latest_page, Some(2));
    assert_eq!(held(&board), [(1, vec![0xff, 0xd8, 0x11])]);
}

/// A board of page `page` captured `order`th, after the candidate's last edit
/// at `edited`, as a whiteboard sends it.
fn edited(order: u64, page: u32, byte: u8, edited: u64) -> BoardSnapshot {
    BoardSnapshot {
        edited: Some(edited),
        ..opened(order, page, byte)
    }
}

/// What `record` returns for each of `boards` in turn, on a fresh board, and
/// the revisions they added up to, which a late board adds to as well.
fn counted(boards: Vec<BoardSnapshot>) -> (Vec<bool>, u32) {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let returned = boards
        .into_iter()
        .map(|snapshot| record(&mut board, &mut state, snapshot))
        .collect();
    (returned, state.hint_attempt.board_revisions)
}

/// Two readers finish out of order across a switch, either way round. A stroke
/// on page 2 that overtakes the board the switch to it captured counts when it
/// arrives, and the switch's board after it does not; a stroke on page 1 drawn
/// just before the switch, overtaken by the switch's board, counts as that
/// board, which carries its edit, and not again when it arrives. Page 2 stays
/// on screen, and either way the stroke counts once.
#[test]
fn a_stroke_and_a_switch_count_once_in_either_order() {
    let overtakes = counted(vec![
        edited(100, 1, 0x10, 100),
        edited(102, 2, 0x21, 102),
        edited(101, 2, 0x20, 100),
    ]);
    assert_eq!(overtakes, (vec![true, true, false], 2));

    let overtaken = counted(vec![
        edited(100, 1, 0x10, 100),
        edited(102, 2, 0x20, 101),
        edited(101, 1, 0x11, 101),
    ]);
    assert_eq!(overtaken, (vec![true, true, false], 2));
    let in_order = counted(vec![
        edited(100, 1, 0x10, 100),
        edited(101, 1, 0x11, 101),
        edited(102, 2, 0x20, 101),
    ]);
    assert_eq!(in_order, (vec![true, true, false], 2));
}

/// Switching pages is no edit, whichever page a switch shows and however
/// unlike the page as it was last taken in: switches, returns and retries of
/// them, in any order, add nothing after the board that counted the ink.
#[test]
fn switches_alone_are_no_revision_in_any_order() {
    for arrivals in [[2, 3, 4, 5], [5, 4, 3, 2], [3, 5, 2, 4], [4, 2, 5, 3]] {
        let mut boards = vec![edited(1, 1, 0x10, 1)];
        boards.extend(
            arrivals
                .iter()
                .map(|&order| edited(order, 1 + u32::from(order % 2 == 0), 0x20, 1)),
        );
        let (returned, revisions) = counted(boards);
        assert_eq!(revisions, 1, "arrivals {arrivals:?} gave {returned:?}");
    }
}

/// A page first seen with ink is work: disconnected, a page is added, whose
/// blank upload fails, and drawn on, whose upload fails too and replaces the
/// held blank one. After the reconnect the agent meets page 2 with strokes on
/// it and no board of it before, and counts them.
#[test]
fn a_page_first_seen_drawn_after_two_failed_uploads_counts() {
    let (returned, revisions) = counted(vec![edited(100, 0, 0x10, 100), edited(102, 1, 0x21, 102)]);
    assert_eq!((returned, revisions), (vec![true, true], 2));
}

/// A retry is sent with the `edited` it was captured with, so a board that
/// already counted, or one captured before a board that did, counts no more,
/// and a late board captured before a newer one that counted shows nothing
/// that board did not.
#[test]
fn a_retry_or_a_late_board_counts_no_edit_twice() {
    let (returned, revisions) = counted(vec![
        edited(1, 1, 0x10, 1),
        edited(3, 1, 0x12, 3),
        edited(2, 1, 0x11, 2),
        edited(3, 1, 0x12, 3),
        edited(1, 1, 0x10, 1),
    ]);
    assert_eq!(returned, [true, true, false, false, false]);
    assert_eq!(revisions, 2);
}

/// A stroke drawn and undone before the board settles is an edit, so it counts
/// though the image is the one the board before it showed.
#[test]
fn an_undone_stroke_counts_though_the_image_is_unchanged() {
    let (returned, _) = counted(vec![edited(1, 1, 0x10, 1), edited(2, 1, 0x10, 2)]);
    assert_eq!(returned, [true, true]);
}

/// A checkpoint kept only for the report counts no edit and leaves the highest
/// counted, so the ordinary board of the page on screen sent beside it, with
/// the same `edited`, still counts.
#[test]
fn a_report_only_checkpoint_leaves_its_edit_to_the_board_beside_it() {
    let checkpoint = BoardSnapshot {
        ink: BoardInk {
            strokes: 2,
            other_strokes: 3,
            page: 1,
        },
        checkpoint: Some(REPEAT_CHECKPOINT),
        taken: Some(1),
        ..edited(3, 1, 0x30, 2)
    };
    let (returned, revisions) = counted(vec![
        edited(1, 1, 0x10, 1),
        checkpoint,
        edited(4, 1, 0x11, 2),
    ]);
    assert_eq!((returned, revisions), (vec![true, false, true], 2));
}

/// A board that carries no `edited`, as the Example drawing's does not, is
/// new work when it differs from the board before it on the same page.
#[test]
fn a_board_without_edited_counts_a_change_on_the_same_page() {
    let (returned, _) = counted(vec![
        opened(1, 0, 0x10),
        opened(2, 0, 0x11),
        opened(3, 0, 0x11),
        opened(4, 1, 0x20),
        opened(5, 0, 0x12),
    ]);
    assert_eq!(returned, [true, true, false, false, false]);
}

/// Every sequence of up to four strokes and switches over three pages, sent in
/// every order its boards can arrive in, after a first board already counted:
/// a stroke among them adds a revision whatever the order, a switch alone
/// never does, and no order adds more revisions than there were strokes.
#[test]
fn strokes_count_and_switches_do_not_in_every_arrival_order() {
    fn permutations(items: &[usize]) -> Vec<Vec<usize>> {
        if items.len() <= 1 {
            return vec![items.to_vec()];
        }
        (0..items.len())
            .flat_map(|at| {
                let mut rest = items.to_vec();
                let first = rest.remove(at);
                permutations(&rest).into_iter().map(move |mut tail| {
                    tail.insert(0, first);
                    tail
                })
            })
            .collect()
    }
    // 0 is a stroke on the page on screen, 1 to 3 a switch to page 0 to 2.
    let mut sequences: Vec<Vec<u8>> = vec![vec![]];
    for _ in 0..4 {
        let longer = sequences
            .iter()
            .filter(|sequence| sequence.len() == sequences.last().map_or(0, Vec::len))
            .flat_map(|sequence| {
                (0..4).map(move |step| {
                    let mut next = sequence.clone();
                    next.push(step);
                    next
                })
            })
            .collect::<Vec<_>>();
        sequences.extend(longer);
    }
    for steps in sequences.iter().filter(|steps| !steps.is_empty()) {
        let (mut page, mut last_edit, mut ink) = (0_u32, 1_u64, [1_u8, 0, 0]);
        let boards = steps
            .iter()
            .zip(2_u64..)
            .map(|(&step, order)| {
                if step == 0 {
                    last_edit = order;
                    ink[page as usize] += 1;
                } else {
                    page = u32::from(step - 1);
                }
                (order, page, ink[page as usize] + 0x10 * step, last_edit)
            })
            .collect::<Vec<_>>();
        let strokes = steps.iter().filter(|&&step| step == 0).count();
        let indexes = (0..boards.len()).collect::<Vec<_>>();
        for arrival in permutations(&indexes) {
            let mut list = vec![edited(1, 0, 0x01, 1)];
            list.extend(arrival.iter().map(|&at| {
                let (order, page, byte, last) = boards[at];
                edited(order, page, byte, last)
            }));
            let (_, revisions) = counted(list);
            let added = usize::try_from(revisions - 1).unwrap();
            assert_eq!(
                added > 0,
                strokes > 0,
                "{steps:?} arriving {arrival:?} added {added}"
            );
            assert!(added <= strokes, "{steps:?} arriving {arrival:?}");
        }
    }
}

/// `MAX_BOARD_PAGES` is the browser's own page limit: a browser allowed more
/// pages would leave the agent forgetting a held page whose last strokes never
/// reached Gemini.
#[test]
fn the_agent_remembers_as_many_pages_as_the_browser_allows() {
    let browser = include_str!("../../../../../web/whiteboard.js");
    let limit = format!("export const MAX_PAGES = {MAX_BOARD_PAGES};");
    assert!(
        browser.contains(&limit),
        "web/whiteboard.js must say {limit}"
    );
}

/// What is kept of at most `MAX_BOARD_PAGES` pages, one entry per page, the
/// page touched longest ago forgotten whole past it: every page a whiteboard
/// can have, and no more for a page past them, which `board_stream_refusal`
/// keeps off the wire.
#[test]
fn a_page_past_what_a_whiteboard_has_is_forgotten_whole() {
    let mut board = Board::new();
    for page in 0..u32::try_from(MAX_BOARD_PAGES).unwrap() {
        board.touch(page, |entry| entry.seen = Some(vec![0xff]));
    }
    assert_eq!(pages(&board), [0, 1, 2, 3], "every page a board can have");
    board.touch(9, |entry| entry.newest = Some(1));
    assert_eq!(pages(&board), [1, 2, 3, 9]);

    // A page touched again keeps what it had and moves to the back.
    board.touch(2, |entry| entry.held = Some(vec![0x01]));
    assert_eq!(pages(&board), [1, 3, 9, 2]);
    assert_eq!(
        board.page(2),
        Some(&PageBoards {
            page: 2,
            newest: None,
            held: Some(vec![0x01]),
            seen: Some(vec![0xff]),
        })
    );
}

/// A page held is one whose newest capture is still known, however many pages
/// a board is handed, so a late board captured before the board held of its
/// page never replaces it. Kept apart, the captures were forgotten sooner than
/// the boards held, since every board taken in adds one.
#[test]
fn a_held_page_keeps_its_newest_capture_past_what_a_whiteboard_has() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    for page in 0..=u32::try_from(MAX_BOARD_PAGES).unwrap() {
        let byte = u8::try_from(page).unwrap();
        record(
            &mut board,
            &mut state,
            opened(u64::from(page + 1) * 10, page, byte),
        );
    }
    assert!(
        board
            .pages
            .iter()
            .all(|entry| entry.held.is_none() || entry.newest.is_some()),
        "{:?}",
        board.pages
    );
    let page = held(&board)
        .first()
        .map(|(page, _)| *page)
        .expect("a page held");
    let before = held(&board);
    record(&mut board, &mut state, opened(1, page, 0x7f));
    assert_eq!(held(&board), before, "the capture before it is late");
}

/// The pages a board keeps anything of, touched longest ago first.
fn pages(board: &Board) -> Vec<u32> {
    board.pages.iter().map(|entry| entry.page).collect()
}

/// The boards held, in the order they go out.
fn held(board: &Board) -> Vec<(u32, Vec<u8>)> {
    board
        .pages
        .iter()
        .filter_map(|entry| Some((entry.page, entry.held.clone()?)))
        .collect()
}

/// A small generator with no dependency, so a seed names one sequence and a
/// failing one can be replayed by number.
struct Seeded(u64);

impl Seeded {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    /// A number below `bound`, from xorshift64*.
    fn below(&mut self, bound: u64) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) % bound
    }
}

/// The last byte of a board `sent_until_done` read off the socket.
fn last_byte(board: &str) -> u8 {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(board)
        .unwrap();
    bytes[2]
}

/// Whether the boards one seed sends end up right: each of 14 steps draws on
/// the page on screen, switches to another page, or lets the reader of the
/// last upload finish before the one before it, with every upload arriving up
/// to 1.5 s after the last. A board's last byte is its page in the high
/// nibble and how often that page was drawn on in the low one, and boards are
/// captured in the order the browser took them. Only the boards the interval
/// sends count, with no `resend` after them. Right means the page on screen
/// was shown last, every page uploaded was last shown to Gemini as it
/// was last drawn, and no page was shown as it was before a board of it
/// already shown.
async fn seed_ends_right(
    seed: u64,
    gemini: &mut GeminiLiveSession,
    frames: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
) -> bool {
    let mut random = Seeded::new(seed);
    let mut drawn = vec![0_u8];
    let mut uploaded = [false; 4];
    let mut screen = 0_usize;
    let mut captured = 0;
    let mut at = 0;
    let mut boards: Vec<(u64, BoardSnapshot)> = Vec::new();
    for _ in 0..14 {
        let step = random.below(4);
        if step == 3 && boards.len() >= 2 {
            let last = boards.len() - 1;
            let (earlier, later) = boards.split_at_mut(last);
            std::mem::swap(&mut earlier[earlier.len() - 1].1, &mut later[0].1);
            continue;
        }
        if step == 2 {
            let pages = drawn.len();
            screen = if pages < 4 && (pages == 1 || random.below(2) == 0) {
                drawn.push(0);
                pages
            } else {
                let other =
                    usize::try_from(random.below(u64::try_from(pages - 1).unwrap())).unwrap();
                if other >= screen { other + 1 } else { other }
            };
        } else {
            drawn[screen] = (drawn[screen] + 1).min(15);
        }
        captured += 1;
        at += random.below(1500);
        uploaded[screen] = true;
        let page = u8::try_from(screen).unwrap();
        boards.push((
            at,
            opened(captured, u32::from(page), page * 0x10 + drawn[screen]),
        ));
    }
    let ticks = u32::try_from(at / 1000).unwrap() + 8;
    let sent: Vec<u8> = sent_by_ticks(gemini, frames, boards, ticks)
        .await
        .iter()
        .map(|board| last_byte(board))
        .collect();
    let of = |page: usize| {
        sent.iter()
            .filter(move |byte| usize::from(**byte >> 4) == page)
            .map(|byte| byte & 0x0f)
    };
    sent.last().map(|byte| usize::from(byte >> 4)) == Some(screen)
        && (0..drawn.len()).all(|page| {
            of(page).is_sorted() && (!uploaded[page] || of(page).next_back() == Some(drawn[page]))
        })
}

/// The seeds of `seeds` that do not end right, as `seed_ends_right` says, each
/// on a new board and all on one socket, since opening a socket per seed made
/// this the slowest test in the suite.
async fn wrong_seeds(seeds: std::ops::Range<u64>) -> Vec<u64> {
    let (mut gemini, mut frames) = live_session().await;
    let mut wrong = Vec::new();
    for seed in seeds {
        if !seed_ends_right(seed, &mut gemini, &mut frames).await {
            wrong.push(seed);
        }
    }
    wrong
}

/// The hand-written sequences above pin cases; these sample them. Every one of
/// 2,000 seeds, 0 to 1,999, fixed before the run, has to end right, in four
/// tests of 500 so they run side by side. A failing seed is named so it can be
/// replayed. The browser here is simulated and Gemini is the fake socket, so
/// this covers the agent's board only.
async fn seeds_end_right(seeds: std::ops::Range<u64>) {
    let wrong = wrong_seeds(seeds).await;
    assert!(
        wrong.is_empty(),
        "{} seeds end wrong: {:?}",
        wrong.len(),
        &wrong[..wrong.len().min(10)]
    );
}

#[tokio::test]
async fn sampled_sequences_end_right_for_seeds_0_to_499() {
    seeds_end_right(0..500).await;
}

#[tokio::test]
async fn sampled_sequences_end_right_for_seeds_500_to_999() {
    seeds_end_right(500..1_000).await;
}

#[tokio::test]
async fn sampled_sequences_end_right_for_seeds_1000_to_1499() {
    seeds_end_right(1_000..1_500).await;
}

#[tokio::test]
async fn sampled_sequences_end_right_for_seeds_1500_to_1999() {
    seeds_end_right(1_500..2_000).await;
}
