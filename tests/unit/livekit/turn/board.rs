//! The `tests` module of `src/livekit/turn/board.rs`, which declares this file
//! by path. Everything here reaches into that file through `super`, so it is a
//! unit test and not an integration test: private items are in scope.

use super::*;
use crate::agent::InterviewMode;

/// What the report calls each board it would show, in order.
fn report_labels(board: &Board) -> Vec<&'static str> {
    board
        .report_boards()
        .iter()
        .map(|image| image.label)
        .collect()
}

/// The state of a whiteboard interview, whose boards have pages.
fn whiteboard_state() -> RuntimeState {
    RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    }
}

const CANDIDATE: &str = "candidate-4f2c";

#[test]
fn example_stream_requires_the_signed_coding_opt_in() {
    assert_eq!(
        board_stream_refusal(
            InterviewMode::Coding,
            false,
            TOPIC_BOARD_IMAGE,
            CANDIDATE,
            CANDIDATE,
            Some(10)
        ),
        Some("example drawing is disabled")
    );
    assert_eq!(
        board_stream_refusal(
            InterviewMode::Coding,
            true,
            TOPIC_BOARD_IMAGE,
            CANDIDATE,
            CANDIDATE,
            Some(10)
        ),
        None
    );
    assert_eq!(
        board_stream_refusal(
            InterviewMode::Whiteboard,
            false,
            TOPIC_BOARD_IMAGE,
            CANDIDATE,
            CANDIDATE,
            Some(10)
        ),
        None
    );
}

fn refusal(topic: &str, sender: &str, declared_length: Option<u64>) -> Option<&'static str> {
    board_stream_refusal(
        InterviewMode::Whiteboard,
        false,
        topic,
        sender,
        CANDIDATE,
        declared_length,
    )
}

#[test]
fn accepts_a_board_from_the_candidate() {
    assert_eq!(refusal(TOPIC_BOARD_IMAGE, CANDIDATE, Some(96_318)), None);

    // A browser that did not declare a length still gets a board through: the
    // ceiling is then enforced while reading, which is what `drain` does.
    assert_eq!(refusal(TOPIC_BOARD_IMAGE, CANDIDATE, None), None);
}

#[test]
fn accepts_an_example_drawing_in_a_coding_interview() {
    assert_eq!(
        board_stream_refusal(
            InterviewMode::Coding,
            true,
            TOPIC_BOARD_IMAGE,
            CANDIDATE,
            CANDIDATE,
            Some(4_096)
        ),
        None
    );
    assert_eq!(
        refusal("lk.agent.pre-connect-audio-buffer", CANDIDATE, Some(4_096)),
        Some("not the board topic")
    );
}

#[test]
fn a_coding_drawing_is_auxiliary_and_has_no_whiteboard_checkpoints() {
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    let mut drawing = snapshot(1);
    drawing.checkpoint = Some("Example");
    record(&mut board, &mut state, drawing);
    assert_eq!(state.interview_mode, InterviewMode::Coding);
    assert_eq!(state.board_snapshots, 1);
    assert!(board.checkpoints.is_empty());
    let images = board.report_boards();
    assert!(images.is_empty());
}

#[test]
fn refuses_a_board_from_anyone_but_the_candidate() {
    // Every participant holds `canPublishData`, so the identity is the only
    // thing between the interviewer's eyes and a board an observer drew.
    assert_eq!(
        refusal(TOPIC_BOARD_IMAGE, "observer-9a11", Some(4_096)),
        Some("not the candidate")
    );
}

#[test]
fn refuses_a_header_larger_than_a_board() {
    assert_eq!(
        refusal(
            TOPIC_BOARD_IMAGE,
            CANDIDATE,
            Some(MAX_BOARD_BYTES as u64 + 1)
        ),
        Some("declared larger than a board may be")
    );

    // The ceiling itself is allowed: a bound refused at its own value is a
    // different bound from the one the browser is written against.
    assert_eq!(
        refusal(TOPIC_BOARD_IMAGE, CANDIDATE, Some(MAX_BOARD_BYTES as u64)),
        None
    );
}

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
                load_from_attributes(attributes),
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
                Some(2_718_281_828)
            ),
            (
                12,
                0,
                0,
                Some("Example checkpoint"),
                Some(2),
                Some(1_790_000_002_000),
                Some(2_718_281_828)
            ),
            (
                9,
                0,
                0,
                Some("Repeat checkpoint"),
                Some(1),
                Some(1_790_000_001_000),
                Some(2_718_281_828)
            ),
        ]
    );
}

/// Each case of the board wire fixture, its attributes as the agent reads them
/// off a stream header.
fn fixture_attributes() -> Vec<HashMap<String, String>> {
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
    assert_eq!(cases.len(), 7);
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
    for (byte, attributes) in fixture_attributes().iter().skip(5).enumerate() {
        let ink = ink_from_attributes(attributes);
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, u8::try_from(byte).unwrap()],
            ink: BoardInk { page: 0, ..ink },
            checkpoint: checkpoint_from_attributes(attributes),
            taken: taken_from_attributes(attributes),
            order: captured_from_attributes(attributes),
            load: None,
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
            load: None,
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
        ("page".to_string(), "".to_string()),
    ]);
    assert_eq!(ink_from_attributes(&unusable), BoardInk::default());
}

#[test]
fn the_latest_board_is_the_one_the_report_is_handed() {
    let mut board = Board::new();
    assert!(board.report_boards().is_empty());
    board.latest = Some(vec![0xff, 0xd8, 0x07]);
    let report = board.report_boards();
    assert_eq!(report.len(), 1);
    assert_eq!(report[0].label, "Final board");
    assert_eq!(report[0].bytes, [0xff, 0xd8, 0x07]);
}

/// The floor between two boards, at its edge: a whole interval since the last
/// one is not too soon, and a millisecond short of it is.
#[test]
fn a_board_waits_out_the_send_interval_and_no_longer() {
    let sent = Instant::now();
    assert!(!too_soon(None, sent), "the first board is never too soon");
    assert!(too_soon(Some(sent), sent));
    assert!(too_soon(
        Some(sent),
        sent + BOARD_SEND_INTERVAL - Duration::from_millis(1)
    ));
    assert!(!too_soon(Some(sent), sent + BOARD_SEND_INTERVAL));
}

fn snapshot(byte: u8) -> BoardSnapshot {
    BoardSnapshot {
        bytes: vec![0xff, 0xd8, byte],
        ink: BoardInk {
            strokes: u32::from(byte),
            other_strokes: 0,
            page: 0,
        },
        checkpoint: None,
        taken: None,
        order: None,
        load: None,
    }
}

/// A board that finds the queue full waits for room rather than being dropped.
/// Dropping it threw away the newest board and kept the older ones, so a
/// candidate who stopped drawing left the interviewer on a stale board.
#[tokio::test]
async fn a_board_behind_a_full_queue_waits_and_arrives_last() {
    let (tx, mut rx) = channel(BOARD_QUEUE);
    for byte in 0..BOARD_QUEUE as u8 {
        tx.try_send(snapshot(byte)).unwrap();
    }
    let newest = tokio::spawn(drain(
        futures_util::stream::iter([Ok::<_, &str>(vec![0xff, 0xd8, 9])]),
        BoardInk {
            strokes: 9,
            other_strokes: 0,
            page: 0,
        },
        None,
        (None, None),
        tx,
    ));
    tokio::task::yield_now().await;
    assert!(!newest.is_finished(), "it waits for room");

    let mut order = Vec::new();
    while let Some(board) = rx.recv().await {
        order.push(board.bytes[2]);
    }
    newest.await.unwrap();
    assert_eq!(order, [0, 1, 9], "read in order, newest last");
}

/// After a reconnect the browser sends every held page and every held
/// checkpoint back to back, and a reader keeps its permit until the room loop
/// takes its board, so a loop held up by a slow write must not leave any of
/// them refused. A stream past that burst is still refused.
#[test]
fn the_readers_cover_the_longest_burst_the_browser_sends() {
    let board = Board::new();
    let burst = MAX_BOARD_PAGES + crate::agent::REACTO_PHASE_IDS.len();
    let readers: Vec<_> = (0..burst)
        .map(|_| Arc::clone(&board.readers).try_acquire_owned())
        .collect();
    assert!(
        readers.iter().all(Result::is_ok),
        "every board of the burst is read"
    );
    assert!(
        Arc::clone(&board.readers).try_acquire_owned().is_err(),
        "a stream past the burst is refused"
    );
}

/// Boards still queued when the interview ends reach the report, and so does
/// one still being read, for as long as `BOARD_FINAL_WAIT` allows.
#[tokio::test(start_paused = true)]
async fn the_report_waits_for_boards_still_on_their_way() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    board.sender().try_send(snapshot(1)).unwrap();

    // A reader still draining holds its permit until its board is queued.
    let permit = Arc::clone(&board.readers).try_acquire_owned().unwrap();
    let tx = board.sender();
    tokio::spawn(async move {
        tokio::time::sleep(BOARD_FINAL_WAIT / 2).await;
        tx.send(snapshot(2)).await.unwrap();
        drop(permit);
    });

    board.settle_for_report(&mut state).await;
    assert_eq!(state.board_snapshots, 2);
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 2][..]));

    // A reader that never finishes costs the wait and no more.
    let _stuck = Arc::clone(&board.readers).try_acquire_owned().unwrap();
    let started = tokio::time::Instant::now();
    board.settle_for_report(&mut state).await;
    assert_eq!(started.elapsed(), BOARD_FINAL_WAIT);
    assert_eq!(state.board_snapshots, 2);
}

/// What `drain` hands the room loop for `chunks`, if anything.
async fn drained(chunks: Vec<Result<Vec<u8>, &'static str>>) -> Option<BoardSnapshot> {
    let (tx, mut rx) = channel(BOARD_QUEUE);
    drain(
        futures_util::stream::iter(chunks),
        BoardInk {
            strokes: 5,
            other_strokes: 0,
            page: 0,
        },
        None,
        (None, None),
        tx,
    )
    .await;
    rx.try_recv().ok()
}

/// The checkpoint, the order it was taken in, when it was captured and by
/// which page load, read off the stream header, reach the room loop with the
/// board.
#[tokio::test]
async fn a_drained_checkpoint_keeps_the_order_it_was_taken_in() {
    let (tx, mut rx) = channel(BOARD_QUEUE);
    let chunks = futures_util::stream::iter([Ok::<_, &str>(vec![0xff, 0xd8, 1])]);
    drain(
        chunks,
        BoardInk {
            strokes: 5,
            other_strokes: 0,
            page: 0,
        },
        Some(("Repeat checkpoint", Some(1))),
        (Some(1_790_000_001_000), Some(7)),
        tx,
    )
    .await;
    let board = rx.try_recv().expect("the board arrives");
    assert_eq!(board.checkpoint, Some("Repeat checkpoint"));
    assert_eq!(board.taken, Some(1));
    assert_eq!(board.order, Some(1_790_000_001_000));
    assert_eq!(board.load, Some(7));
}

#[tokio::test]
async fn a_board_is_read_whole_up_to_the_bound_and_not_past_it() {
    let board = drained(vec![Ok(vec![1, 2]), Ok(vec![3])])
        .await
        .expect("a board in pieces arrives whole");
    assert_eq!(board.bytes, [1, 2, 3]);
    assert_eq!(board.ink.strokes, 5);

    // Exactly the bound is a board; one byte past it, even in a later chunk, is
    // not, and the first chunk alone is not enough to decide that.
    let full = drained(vec![Ok(vec![0; MAX_BOARD_BYTES - 1]), Ok(vec![0])]).await;
    assert_eq!(full.map(|board| board.bytes.len()), Some(MAX_BOARD_BYTES));
    assert!(
        drained(vec![Ok(vec![0; MAX_BOARD_BYTES]), Ok(vec![0])])
            .await
            .is_none()
    );
}

#[tokio::test]
async fn a_broken_or_empty_stream_is_no_board() {
    assert!(
        drained(vec![Ok(vec![1, 2]), Err("reset")]).await.is_none(),
        "half a JPEG is not shown"
    );

    // A length mismatch against the declared total reaches `drain` as an error
    // item, with no bytes or after all of them.
    assert!(drained(vec![Err("length exceeded")]).await.is_none());
    assert!(drained(Vec::new()).await.is_none());
}

/// A writer that never closes gives its reader, and so its permit, back at the
/// deadline instead of holding it for the rest of the interview.
#[tokio::test(start_paused = true)]
async fn a_stream_that_never_finishes_is_given_up() {
    let (tx, mut rx) = channel(BOARD_QUEUE);
    let stalled = futures_util::stream::iter([Ok::<_, &str>(vec![1, 2])])
        .chain(futures_util::stream::pending());
    let started = tokio::time::Instant::now();
    drain(
        stalled,
        BoardInk {
            strokes: 5,
            other_strokes: 0,
            page: 0,
        },
        None,
        (None, None),
        tx,
    )
    .await;
    assert_eq!(started.elapsed(), BOARD_READ_TIMEOUT);
    assert!(rx.try_recv().is_err(), "half a board is not a board");
}

/// A Gemini Live socket that completes setup and reports every frame it is sent
/// afterwards.
async fn live_session() -> (
    GeminiLiveSession,
    tokio::sync::mpsc::UnboundedReceiver<String>,
) {
    use tokio_tungstenite::tungstenite::protocol::Message;

    let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "google");
    let boot = crate::runtime::bootstrap(&config, "interview-board", Some("two-sum"), 45);
    let (listener, url) = crate::livekit::tests::live_listener().await;
    let (frames, received) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut socket = crate::livekit::tests::accept_live(&listener).await;
        while let Some(Ok(frame)) = socket.next().await {
            if let Message::Text(text) = frame {
                let _ = frames.send(text.to_string());
            }
        }
    });
    let session = tokio::time::timeout(
        Duration::from_secs(2),
        crate::gemini::open_live_session_at(&url, &boot, None),
    )
    .await
    .expect("the fixture provider must complete setup")
    .unwrap();
    (session, received)
}

async fn next_frame(frames: &mut tokio::sync::mpsc::UnboundedReceiver<String>) -> String {
    tokio::time::timeout(Duration::from_secs(5), frames.recv())
        .await
        .expect("a frame within five seconds")
        .expect("the socket is still open")
}

/// A board that arrives is counted, kept, and shown; one that arrives inside
/// the interval is counted and kept but waits, so `read_board` still answers
/// with it, and it goes out on its own once the interval lapses.
///
/// The clock is passed in rather than read, so "inside the interval" is an
/// instant this test names and not a race against a loaded CI host.
#[tokio::test]
async fn a_board_is_counted_kept_and_sent_once_per_interval() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };

    let first = BoardSnapshot {
        bytes: vec![0xff, 0xd8, 0xff],
        ink: BoardInk {
            strokes: 4,
            other_strokes: 0,
            page: 0,
        },
        checkpoint: Some("Example checkpoint"),
        taken: None,
        order: None,
        load: None,
    };
    let start = Instant::now();
    record(&mut board, &mut state, first);
    board.send_if_due(&mut gemini, start).await.unwrap();
    let checkpoint_only = board.report_boards();
    assert_eq!(checkpoint_only.len(), 1);
    assert_eq!(checkpoint_only[0].label, "Example checkpoint");
    assert_eq!(state.board_snapshots, 1);
    assert_eq!(state.board_ink.strokes, 4);
    assert!(state.last_board_at_ms.is_some());
    let sent = board.last_sent.expect("the first board goes out");
    assert_eq!(sent, start);
    let frame = next_frame(&mut frames).await;
    assert!(frame.contains("image/jpeg"), "{frame}");
    assert!(frame.contains("/9j/"), "the board's own bytes: {frame}");

    let second = BoardSnapshot {
        bytes: vec![0xff, 0xd8, 0x00],
        ink: BoardInk {
            strokes: 6,
            other_strokes: 0,
            page: 0,
        },
        checkpoint: None,
        taken: None,
        order: None,
        load: None,
    };
    record(&mut board, &mut state, second);
    let early = start + BOARD_SEND_INTERVAL - Duration::from_millis(1);
    board.send_if_due(&mut gemini, early).await.unwrap();
    assert_eq!(state.board_snapshots, 2);
    assert_eq!(state.board_ink.strokes, 6);
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 0x00][..]));
    assert_eq!(board.last_sent, Some(sent), "too soon to go out");

    let report = board.report_boards();
    assert_eq!(report.len(), 2);
    assert_eq!(report[0].label, "Example checkpoint");
    assert_eq!(report[0].bytes, [0xff, 0xd8, 0xff]);
    assert_eq!(report[1].label, "Final board");
    assert_eq!(report[1].bytes, [0xff, 0xd8, 0x00]);

    // Owed rather than forgotten: once the interval lapses, the next tick sends
    // the board the candidate stopped on, with no new board to carry it.
    let lapsed = start + BOARD_SEND_INTERVAL;
    board.send_if_due(&mut gemini, lapsed).await.unwrap();
    assert_eq!(board.last_sent, Some(lapsed));
    let frame = next_frame(&mut frames).await;
    assert!(frame.contains("/9gA"), "the held-back board: {frame}");

    // And once shown it is not shown again on every later tick.
    let later = lapsed + BOARD_SEND_INTERVAL;
    board.send_if_due(&mut gemini, later).await.unwrap();
    assert_eq!(board.last_sent, Some(lapsed), "nothing new to send");

    // `read_board` is an explicit ask, so it is answered inside the interval.
    // It reads the real clock, so it is told apart from the synthetic instants
    // above by being different from them rather than later.
    board.resend(&mut gemini).await.unwrap();
    assert_ne!(board.last_sent, Some(lapsed));
    let frame = next_frame(&mut frames).await;
    assert!(frame.contains("/9gA"), "the current board again: {frame}");
}

/// Each phase keeps its own image: a second phase is added after the first
/// rather than written over it, and the same phase again keeps the image
/// already held rather than replacing it or adding a second one under the same
/// label.
#[test]
fn a_checkpoint_is_kept_per_phase() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for (bytes, checkpoint) in [
        (vec![0xff, 0xd8, 0x01], "Example checkpoint"),
        (vec![0xff, 0xd8, 0x02], "Approach checkpoint"),
        (vec![0xff, 0xd8, 0x03], "Example checkpoint"),
    ] {
        let snapshot = BoardSnapshot {
            bytes,
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(checkpoint),
            taken: None,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
    }

    let labels = board
        .checkpoints
        .iter()
        .map(|(label, _, bytes)| (*label, bytes.clone()))
        .collect::<Vec<_>>();
    assert_eq!(
        labels,
        [
            ("Example checkpoint", vec![0xff, 0xd8, 0x01]),
            ("Approach checkpoint", vec![0xff, 0xd8, 0x02]),
        ]
    );
}

/// A page sends a phase twice only to retry the capture it holds, so a second
/// capture of a phase already kept is an older copy of that image, or one taken
/// later than the step it is labeled with: it changes no kept image, no number
/// and no order, but it is still an ordinary board, since it can be the only
/// upload carrying the candidate's newest stroke. Here the candidate went
/// straight to an example and restated later, so Example was taken first and
/// Repeat second; a second Repeat numbered 1 and a second Example numbered 2
/// leave Repeat behind, its image the one taken when Repeat was recorded, and
/// not the first taken.
#[test]
fn a_second_capture_of_a_kept_phase_is_an_ordinary_board() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let mut arrive = |byte: u8, checkpoint: Option<&'static str>, taken: Option<u32>| {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: u32::from(byte),
                other_strokes: 0,
                page: 0,
            },
            checkpoint,
            taken,
            order: None,
            load: None,
        };
        let changed = record(&mut board, &mut state, snapshot);
        (
            changed,
            board.latest.clone(),
            state.board_ink.strokes,
            state.board_snapshots,
        )
    };
    arrive(1, Some("Example checkpoint"), Some(1));
    arrive(2, Some("Repeat checkpoint"), Some(2));
    let (_, _, _, snapshots) = arrive(3, None, None);

    for (byte, label, taken) in [
        (4, "Repeat checkpoint", Some(1)),
        (5, "Example checkpoint", Some(2)),
        (6, "Repeat checkpoint", None),
    ] {
        let (changed, latest, strokes, count) = arrive(byte, Some(label), taken);
        assert!(changed);
        assert_eq!(latest, Some(vec![0xff, 0xd8, byte]));
        assert_eq!(strokes, u32::from(byte));
        assert_eq!(count, snapshots + u32::from(byte) - 3);
    }

    let kept = board
        .checkpoints
        .iter()
        .map(|(label, taken, bytes)| (*label, *taken, bytes.clone()))
        .collect::<Vec<_>>();
    assert_eq!(
        kept,
        [
            ("Example checkpoint", Some(1), vec![0xff, 0xd8, 1]),
            ("Repeat checkpoint", Some(2), vec![0xff, 0xd8, 2]),
        ]
    );
    let labels = report_labels(&board);
    assert_eq!(
        labels,
        ["Example checkpoint", UNPLACED_REPEAT, "Final board"]
    );
}

/// Checkpoints that carry no order reach the report in the order they arrived,
/// never sorted into REACTO order, and a Repeat with no number is not known to
/// be the first taken, so it never reaches the report as the Repeat checkpoint,
/// whatever its place.
#[test]
fn checkpoints_reach_the_report_in_the_order_they_arrived() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for checkpoint in ["Example checkpoint", "Repeat checkpoint"] {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, 0x01],
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(checkpoint),
            taken: None,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
    }
    let labels = report_labels(&board);
    assert_eq!(labels, ["Example checkpoint", UNPLACED_REPEAT]);
}

/// Numbered checkpoints that arrive in the order they were taken are each the
/// newest board, and one sent again under its own number is too, as an ordinary
/// board; only one taken before a checkpoint already kept is late. A checkpoint
/// with no number goes behind the numbered ones, and leaves a Repeat numbered 1
/// not known to be first.
#[test]
fn only_a_checkpoint_taken_before_one_kept_is_late() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let mut arrive = |byte: u8, label: &'static str, taken: Option<u32>| {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: u32::from(byte),
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(label),
            taken,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
        (board.latest.clone(), state.board_ink.strokes)
    };
    let newest = |byte: u8| (Some(vec![0xff, 0xd8, byte]), u32::from(byte));
    assert_eq!(arrive(1, "Example checkpoint", Some(2)), newest(1));
    assert_eq!(arrive(2, "Approach checkpoint", Some(3)), newest(2));
    assert_eq!(arrive(3, "Approach checkpoint", Some(3)), newest(3));
    assert_eq!(arrive(4, "Trace checkpoint", None), newest(4));
    assert_eq!(arrive(5, "Repeat checkpoint", Some(1)), newest(4));

    // Only a broken page numbers two checkpoints alike; neither was taken
    // before the other, so neither is late.
    assert_eq!(arrive(6, "Complexity checkpoint", Some(3)), newest(6));

    let labels = report_labels(&board);
    assert_eq!(
        labels,
        [
            UNPLACED_REPEAT,
            "Example checkpoint",
            "Approach checkpoint",
            "Complexity checkpoint",
            "Trace checkpoint",
            "Final board"
        ]
    );
}

/// A candidate who goes straight to an example and restates later has Example
/// taken first and Repeat second. When the Example image never reaches the
/// agent, still held when the interview ends or ignored while every reader was
/// busy, Repeat is the only checkpoint but was not taken first, so the report
/// is not handed it as the Repeat checkpoint at all: writing on it was drawn
/// after the candidate moved on.
#[test]
fn a_repeat_taken_after_a_missing_checkpoint_is_not_the_repeat_image() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let mut arrive = |byte: u8, checkpoint: Option<&'static str>, taken: Option<u32>| {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint,
            taken,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
        report_labels(&board)
    };
    assert_eq!(
        arrive(1, Some("Repeat checkpoint"), Some(2)),
        [UNPLACED_REPEAT]
    );
    assert_eq!(
        arrive(2, Some("Approach checkpoint"), Some(3)),
        [UNPLACED_REPEAT, "Approach checkpoint"]
    );
    assert_eq!(
        arrive(3, None, None),
        [UNPLACED_REPEAT, "Approach checkpoint", "Final board"]
    );

    // An image from a page that numbers nothing cannot show it came first.
    let mut unnumbered = Board::new();
    let snapshot = BoardSnapshot {
        bytes: vec![0xff, 0xd8, 1],
        ink: BoardInk {
            strokes: 1,
            other_strokes: 0,
            page: 0,
        },
        checkpoint: Some("Repeat checkpoint"),
        taken: None,
        order: None,
        load: None,
    };
    record(&mut unnumbered, &mut state, snapshot);
    let labels = unnumbered
        .report_boards()
        .iter()
        .map(|image| image.label)
        .collect::<Vec<_>>();
    assert_eq!(labels, [UNPLACED_REPEAT]);
}

/// Clearing the board between steps does not take back the work drawn before
/// it: the count the interviewer is told falls to zero, while Coding, Test and
/// Optimizations stay reachable.
#[test]
fn a_cleared_board_keeps_the_work_drawn_before_it() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let mut drawn = |strokes| {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8],
            ink: BoardInk {
                strokes,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: None,
            taken: None,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
        (state.board_ink.strokes, crate::agent::written_work(&state))
    };

    // One stroke short, because a floor that is only tested from zero is a
    // floor any number above zero would pass.
    assert_eq!(drawn(crate::agent::MIN_BOARD_STROKES - 1), (2, false));
    assert_eq!(drawn(crate::agent::MIN_BOARD_STROKES), (3, true));
    assert_eq!(drawn(0), (0, true), "cleared, and still drawn");
}

#[tokio::test]
async fn asking_for_a_board_before_one_arrived_sends_nothing() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    board.resend(&mut gemini).await.unwrap();
    assert_eq!(board.last_sent, None);
    assert!(frames.try_recv().is_err());
}

#[test]
fn completed_coding_idle_board_progress_uses_encoded_bytes_not_repeated_receipt() {
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    let snapshot = |bytes, strokes| BoardSnapshot {
        bytes,
        ink: BoardInk {
            strokes,
            other_strokes: 0,
            page: 0,
        },
        checkpoint: None,
        taken: None,
        order: None,
        load: None,
    };
    assert!(record(&mut board, &mut state, snapshot(vec![1, 2, 3], 1)));
    assert!(!record(&mut board, &mut state, snapshot(vec![1, 2, 3], 2)));
    assert!(record(&mut board, &mut state, snapshot(vec![1, 2, 4], 2)));
    assert!(
        record(&mut board, &mut state, snapshot(vec![0], 0)),
        "clearing is new work"
    );
    assert!(!record(&mut board, &mut state, snapshot(vec![0], 0)));
    assert_eq!(state.board_snapshots, 5);
    assert_eq!(state.hint_attempt.board_revisions, 3);
}

/// Switching to a page that differs from the board before it is not work on
/// either page, or going back to a drawn page would count as acting on a hint,
/// and would restart the completed-coding idle count `record` reports to. A
/// change on the same page still is.
#[test]
fn switching_pages_alone_is_not_a_board_revision() {
    let mut board = Board::new();
    let mut state = whiteboard_state();
    let mut arrive = |bytes, strokes, page| {
        let snapshot = BoardSnapshot {
            bytes,
            ink: BoardInk {
                strokes,
                other_strokes: 0,
                page,
            },
            checkpoint: None,
            taken: None,
            order: None,
            load: None,
        };
        let recorded = record(&mut board, &mut state, snapshot);
        (recorded, state.hint_attempt.board_revisions)
    };
    assert_eq!(
        arrive(vec![1], 2, 0),
        (true, 1),
        "the first board is new work"
    );
    assert_eq!(arrive(vec![0], 0, 1), (false, 1), "Add page");
    assert_eq!(arrive(vec![1], 2, 0), (false, 1), "back to page 1");
    assert_eq!(arrive(vec![1, 2], 3, 0), (true, 2), "drawn on page 1");
}

#[tokio::test]
async fn coding_edits_stay_out_of_gemini_until_an_explicit_read() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    record(&mut board, &mut state, snapshot(1));
    board
        .send_if_due(&mut gemini, Instant::now())
        .await
        .unwrap();
    record(&mut board, &mut state, snapshot(7));
    board
        .send_if_due(&mut gemini, Instant::now() + Duration::from_secs(2))
        .await
        .unwrap();
    gemini
        .send_context("unreferenced drawing", false)
        .await
        .unwrap();
    let unseen = next_frame(&mut frames).await;
    assert!(unseen.contains("unreferenced drawing"), "{unseen}");
    assert!(board.unsent);
    board.resend(&mut gemini).await.unwrap();
    let seen = next_frame(&mut frames).await;
    assert!(seen.contains("/9gH"), "{seen}");
    assert!(!board.unsent);
    assert!(board.report_boards().is_empty());
}

/// A `read_board` of a board Gemini was already shown still sends the frame
/// and settles what is owed, but keeps the copy `seen` holds rather than
/// copying the same JPEG again.
#[tokio::test]
async fn reading_a_board_already_seen_sends_it_without_copying_it_again() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    record(&mut board, &mut state, snapshot(7));
    board.resend(&mut gemini).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gH"));
    let kept = board.seen_of(0).map(<[u8]>::as_ptr);
    assert!(kept.is_some());

    board.unsent = true;
    board.resend(&mut gemini).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gH"));
    assert!(!board.unsent);
    assert_eq!(board.seen_of(0).map(<[u8]>::as_ptr), kept);
}

#[tokio::test]
async fn explicit_reads_settle_queued_ink_without_sending_it() {
    let (mut gemini, mut frames) = live_session().await;
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    board.sender().try_send(snapshot(7)).unwrap();
    board.settle_for_read(&mut state).await;
    assert_eq!(state.board_snapshots, 1);
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 7][..]));
    gemini
        .send_context("waiting for read_board", false)
        .await
        .unwrap();
    assert!(
        next_frame(&mut frames)
            .await
            .contains("waiting for read_board")
    );
    board.resend(&mut gemini).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("/9gH"));
}

#[tokio::test]
async fn an_explicit_read_bounds_an_unfinished_upload() {
    let mut board = Board::new();
    let mut state = RuntimeState::default();
    tokio::time::pause();
    let _reader = Arc::clone(&board.readers).try_acquire_owned().unwrap();
    let start = tokio::time::Instant::now();
    board.settle_for_read(&mut state).await;
    assert!((Duration::from_millis(100)..=Duration::from_millis(101)).contains(&start.elapsed()));
}

/// A task room's board readers can finish out of order too: a drawing captured
/// before the board kept, such as the one a learner then cleared, that arrives
/// after the cleared board is not taken in, so `read_board` keeps showing the
/// cleared board once both readers finish. A board with no capture order is
/// taken in without forgetting the last order, so a drawing captured before
/// that is still not.
#[test]
fn a_task_room_keeps_the_board_captured_last_whatever_order_its_readers_finish() {
    let mut board = Board::example();
    let mut keep = |order, byte| {
        board.keep(BoardSnapshot {
            order,
            ..snapshot(byte)
        });
        (
            board.latest.as_ref().map(|bytes| bytes[2]),
            board.kept_strokes(),
        )
    };
    assert_eq!(keep(Some(2), 0), (Some(0), 0), "the cleared board");
    assert_eq!(keep(Some(1), 5), (Some(0), 0), "the drawing cleared");
    assert_eq!(keep(Some(3), 6), (Some(6), 6), "a later drawing");
    assert_eq!(keep(Some(4), 6), (Some(6), 6), "the same picture again");
    assert_eq!(keep(Some(4), 7), (Some(7), 7), "captured no earlier");
    assert_eq!(keep(Some(3), 8), (Some(7), 7), "still before the last");
    assert_eq!(keep(None, 9), (Some(9), 9), "no capture order");
    assert_eq!(keep(Some(3), 10), (Some(9), 9), "before the last order");
}

/// A task room has no interview state to count a board in, so it keeps one
/// directly, and the board it holds is the one `read_board` shows. An example
/// board is never sent unprompted and never reaches a report.
#[tokio::test]
async fn a_task_room_keeps_a_board_for_read_board_alone() {
    let mut board = Board::example();
    assert!(!board.has_board());
    assert!(board.report_boards().is_empty());

    board.keep(snapshot(1));
    board.keep(snapshot(2));
    assert_eq!(board.kept_strokes(), 2);
    assert!(board.has_board());
    assert_eq!(board.latest.as_deref(), Some(&[0xff, 0xd8, 2][..]));
    assert!(board.report_boards().is_empty(), "never judged");

    // Nothing is sent because it arrived, however long it has waited.
    let (mut session, mut frames) = live_session().await;
    board
        .send_if_due(&mut session, Instant::now() + Duration::from_secs(60))
        .await
        .unwrap();
    assert!(frames.try_recv().is_err());
    // Asked for, it goes out, however recently it did.
    board.resend(&mut session).await.unwrap();
    assert!(next_frame(&mut frames).await.contains("image"));
}

/// `read_board` waits for a board still being read, and only that long.
#[tokio::test(start_paused = true)]
async fn the_boards_that_arrived_include_one_still_being_read() {
    let mut board = Board::example();
    board.sender().try_send(snapshot(1)).unwrap();
    let permit = Arc::clone(&board.readers).try_acquire_owned().unwrap();
    let tx = board.sender();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(40)).await;
        tx.send(snapshot(2)).await.unwrap();
        drop(permit);
    });
    let arrived = board.arrived(Duration::from_millis(100)).await;
    assert_eq!(
        arrived
            .iter()
            .map(|snapshot| snapshot.ink.strokes)
            .collect::<Vec<_>>(),
        [1, 2]
    );

    // A reader that never finishes costs the wait and no more.
    let _stuck = Arc::clone(&board.readers).try_acquire_owned().unwrap();
    let started = tokio::time::Instant::now();
    assert!(board.arrived(Duration::from_millis(100)).await.is_empty());
    assert_eq!(started.elapsed(), Duration::from_millis(100));
}

/// A recovery briefing that carried the latest drawing settles it; one that
/// carried an older drawing must leave the newer one still to be sent. Either
/// way the send time moves, because the model has just been written to.
#[test]
fn a_recovered_image_settles_only_the_drawing_it_carried() {
    let mut board = Board::new();
    let at = Instant::now();
    board.seed_recovery_image(vec![1, 2, 3]);
    board.unsent = true;
    board.recovered_image(&[1, 2, 3], at);
    assert!(!board.unsent);
    assert_eq!(board.seen_of(0), Some(&[1, 2, 3][..]), "shown of its page");
    assert_eq!(board.last_sent, Some(at));

    board.seed_recovery_image(vec![4, 5, 6]);
    board.unsent = true;
    board.recovered_image(&[1, 2, 3], at);
    assert!(board.unsent, "a newer drawing is still owed");
}

#[tokio::test]
async fn the_next_finished_board_is_handed_over_in_the_order_it_finished() {
    let mut board = Board::new();
    board.sender().try_send(snapshot(1)).unwrap();
    board.sender().try_send(snapshot(2)).unwrap();
    assert_eq!(board.recv().await.unwrap().bytes[2], 1);
    assert_eq!(board.recv().await.unwrap().bytes[2], 2);
}

/// Two checkpoints both numbered 1 come from a page that was reloaded and
/// counted again, so neither is known to be first.
#[test]
fn two_checkpoints_numbered_one_do_not_date_a_repeat() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for (byte, label) in [(1, "Example checkpoint"), (2, "Repeat checkpoint")] {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(label),
            taken: Some(1),
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
    }
    let labels = report_labels(&board);
    assert_eq!(labels[1], UNPLACED_REPEAT);
}

/// A Repeat numbered 1 among later numbered images is the one known to be
/// first, however many other images there are.
#[test]
fn a_repeat_numbered_first_among_several_is_placed() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for (byte, label, taken) in [
        (1, "Repeat checkpoint", 1),
        (2, "Example checkpoint", 2),
        (3, "Approach checkpoint", 3),
    ] {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(label),
            taken: Some(taken),
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
    }
    let labels = report_labels(&board);
    assert!(labels.contains(&REPEAT_CHECKPOINT));
    assert!(!labels.contains(&UNPLACED_REPEAT));
}

/// A late checkpoint is not the newest board, but its strokes still count
/// toward the sticky drawn flag, since a later board may be a cleared one.
#[test]
fn a_late_checkpoint_still_shows_something_was_drawn() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    let arrive = |board: &mut Board, state: &mut RuntimeState, label, taken, strokes| {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, taken as u8],
            ink: BoardInk {
                strokes,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(label),
            taken: Some(taken),
            order: None,
            load: None,
        };
        record(board, state, snapshot);
    };
    arrive(&mut board, &mut state, "Example checkpoint", 2, 0);
    assert!(!state.board_drawn);
    arrive(
        &mut board,
        &mut state,
        "Repeat checkpoint",
        1,
        crate::agent::MIN_BOARD_STROKES,
    );
    assert!(state.board_drawn);
}

/// Ink spread over whiteboard pages counts toward the floor as a whole, on an
/// ordinary board, on a late one and on a checkpoint of every page alike: two
/// strokes on one page and one on another is the same work as three on one.
#[test]
fn ink_spread_over_pages_counts_as_drawn() {
    let whiteboard = || whiteboard_state();
    let board_with = |strokes, other_strokes, checkpoint, taken: Option<u32>| BoardSnapshot {
        bytes: vec![0xff, 0xd8],
        ink: BoardInk {
            strokes,
            other_strokes,
            page: 0,
        },
        checkpoint,
        taken,
        order: None,
        load: None,
    };
    let (mut board, mut state) = (Board::new(), whiteboard());
    record(&mut board, &mut state, board_with(2, 0, None, None));
    assert!(!state.board_drawn, "one stroke short on one page");
    record(&mut board, &mut state, board_with(2, 1, None, None));
    assert!(crate::agent::written_work(&state));

    let (mut board, mut state) = (Board::new(), whiteboard());
    let later = BoardSnapshot {
        order: Some(2),
        ..board_with(0, 0, None, None)
    };
    record(&mut board, &mut state, later);
    let late = BoardSnapshot {
        order: Some(1),
        ..board_with(2, 1, None, None)
    };
    record(&mut board, &mut state, late);
    assert!(state.board_drawn, "a late board");

    let (mut board, mut state) = (Board::new(), whiteboard());
    let pages = board_with(1, 2, Some("Repeat checkpoint"), Some(1));
    record(&mut board, &mut state, pages);
    assert!(state.board_drawn, "a checkpoint of every page with ink");
}

/// An image with no number may have been taken before a Repeat numbered 1, so
/// that Repeat is not known to be first.
#[test]
fn an_unnumbered_checkpoint_leaves_a_repeat_unplaced() {
    let mut board = Board::new();
    let mut state = RuntimeState {
        interview_mode: InterviewMode::Whiteboard,
        ..RuntimeState::default()
    };
    for (byte, label, taken) in [
        (1, "Example checkpoint", None),
        (2, "Repeat checkpoint", Some(1)),
    ] {
        let snapshot = BoardSnapshot {
            bytes: vec![0xff, 0xd8, byte],
            ink: BoardInk {
                strokes: 1,
                other_strokes: 0,
                page: 0,
            },
            checkpoint: Some(label),
            taken,
            order: None,
            load: None,
        };
        record(&mut board, &mut state, snapshot);
    }
    let labels = report_labels(&board);
    assert!(labels.contains(&UNPLACED_REPEAT));
}

#[path = "board/pages.rs"]
mod pages;

#[path = "board/captures.rs"]
mod captures;
