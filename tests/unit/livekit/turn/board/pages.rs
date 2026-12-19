//! Boards of several whiteboard pages on their way to Gemini: which images go
//! out, in which order and how many, one per `BOARD_SEND_INTERVAL` with the
//! page on screen last.

use super::*;

/// A board of whiteboard page `page`, told apart from the others by `byte`.
fn page_board(page: u32, byte: u8) -> BoardSnapshot {
    BoardSnapshot {
        bytes: vec![0xff, 0xd8, byte],
        strokes: 3,
        other_strokes: 0,
        page,
        checkpoint: None,
        taken: None,
    }
}

/// The boards that go out when each of `boards` arrives at its offset from the
/// start, with a send offered after each as the room loop does, and one tick
/// a second for `ticks` seconds among them, followed by what `resend` shows.
/// Each is the base64 opening of its bytes, read off the socket up to a text
/// sent last, which frames written in order cannot pass.
async fn sent_in_order(boards: Vec<(u64, BoardSnapshot)>, ticks: u32) -> Vec<String> {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let start = Instant::now();
    let mut tick = 1;
    for (at, snapshot) in boards {
        let now = start + Duration::from_millis(at);
        while tick <= ticks && start + BOARD_SEND_INTERVAL * tick <= now {
            board
                .send_if_due(&mut gemini, start + BOARD_SEND_INTERVAL * tick)
                .await
                .unwrap();
            tick += 1;
        }
        record(&mut board, &mut state, snapshot);
        board.send_if_due(&mut gemini, now).await.unwrap();
    }
    for tick in tick..=ticks {
        board
            .send_if_due(&mut gemini, start + BOARD_SEND_INTERVAL * tick)
            .await
            .unwrap();
    }
    board.resend(&mut gemini).await.unwrap();
    sent_until_done(&mut gemini, &mut frames).await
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
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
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

/// A session that starts without resumption has seen only the recovery image,
/// so what the old session was shown of the other pages no longer skips them:
/// page 1, shown to the old session, then left again unchanged right after a
/// cold recovery on page 2, is held and goes out before page 3.
#[tokio::test]
async fn a_cold_session_is_shown_a_page_only_the_old_session_saw() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let start = Instant::now();
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, start).await.unwrap();
    record(&mut board, &mut state, page_board(2, 0x20));
    let tick = start + BOARD_SEND_INTERVAL;
    board.send_if_due(&mut gemini, tick).await.unwrap();

    let recovered = tick + BOARD_SEND_INTERVAL;
    let image = board.image_for_new_session().expect("the page on screen");
    board.recovered_image(&image, recovered);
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

/// A held board whose write fails stays at the front, owed, as the board on
/// screen does: the next tick on a working socket shows it before the page on
/// screen.
#[tokio::test]
async fn a_held_board_whose_write_failed_is_still_sent_first() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let start = Instant::now();
    record(&mut board, &mut state, page_board(1, 0x10));
    board.send_if_due(&mut gemini, start).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gQ"));
    record(&mut board, &mut state, page_board(1, 0x11));
    record(&mut board, &mut state, page_board(2, 0x20));

    let _ = gemini.shutdown().await;
    let failed = start + BOARD_SEND_INTERVAL;
    assert!(board.send_if_due(&mut gemini, failed).await.is_err());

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

/// Boards of at most `MAX_BOARD_PAGES` pages are remembered, one per page, the
/// oldest forgotten past it: every page a whiteboard can have, and no more for
/// a stream naming pages the browser does not have.
#[test]
fn boards_of_more_pages_than_a_whiteboard_has_forget_the_oldest() {
    let mut boards = Vec::new();
    for page in 0..u32::try_from(MAX_BOARD_PAGES).unwrap() {
        remember(&mut boards, page, vec![0xff]);
    }
    assert_eq!(boards.len(), MAX_BOARD_PAGES, "every page a board can have");
    remember(&mut boards, 9, vec![0xff]);
    let pages = boards.iter().map(|(page, _)| *page).collect::<Vec<_>>();
    assert_eq!(pages, [1, 2, 3, 9]);

    // A page remembered again replaces its board and moves to the back.
    remember(&mut boards, 2, vec![0x01]);
    let pages = boards.iter().map(|(page, _)| *page).collect::<Vec<_>>();
    assert_eq!(pages, [1, 3, 9, 2]);
    assert_eq!(boards[3].1, [0x01]);
}
