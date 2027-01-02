//! The candidate's whiteboard, from the data channel to Gemini's eyes.
//!
//! Its own module because a board does not arrive the way anything else the
//! browser sends does. Every other message is one small JSON packet, handled
//! where it is received; a board is tens of kilobytes of JPEG, several times
//! what a single LiveKit data packet carries, so it comes as a byte stream that
//! has to be drained before it is a message at all. Draining it inside the room
//! loop would park that loop on a read while the candidate's audio queued
//! behind it, so what the loop sees here is a channel of finished boards and
//! nothing else.
//!
//! Whiteboard changes reach Gemini through realtime image input. Coding example
//! drawings are retained locally and sent only for `read_board`; neither edits,
//! turn handovers nor reconnects send them automatically.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ::livekit::data_stream::api::StreamReader;
use ::livekit::prelude::RoomEvent;
use futures_util::{Stream, StreamExt};
use tokio::sync::Semaphore;
use tokio::sync::mpsc::{Receiver, Sender, channel};

use crate::agent::{BoardInk, RuntimeState};
use crate::gemini::GeminiLiveSession;
use crate::runtime::TOPIC_BOARD_IMAGE;

/// The most one board may weigh.
///
/// A board of ordinary handwriting at the size and quality the browser exports
/// encodes to well under a hundred kilobytes, so this is several times the
/// largest real one and exists to bound a client that is not the browser. The
/// room is opened with the same number, which refuses a stream whose header
/// declares more than this before any of it is read; this one catches a header
/// that declared nothing.
pub(crate) const MAX_BOARD_BYTES: usize = 512 * 1024;

/// Least time between two boards reaching Gemini.
///
/// The browser already waits for the drawing to settle before it exports one,
/// so this is not the debounce; it is the floor that holds when the browser is
/// not the one sending. A candidate drawing continuously would otherwise bill a
/// realtime image per stroke.
const BOARD_SEND_INTERVAL: Duration = Duration::from_secs(1);

/// Pages whose boards are remembered at once, each one weighing up to
/// `MAX_BOARD_BYTES`: those held for Gemini, and those it was last shown.
///
/// The browser's `MAX_PAGES`, which a board unit test reads from
/// `web/whiteboard.js` to keep the two equal, so a whiteboard never reaches it.
/// Only a stream naming pages the browser does not have would, and the oldest
/// page is then forgotten rather than memory spent on every page number it
/// names.
const MAX_BOARD_PAGES: usize = 4;

/// Boards that may be waiting for the room loop at once.
///
/// Small, because each one may weigh `MAX_BOARD_BYTES` and a board is the whole
/// state of the drawing rather than a change to it: the loop records every one
/// in the order it was read and only the newest is shown, so a longer queue
/// would only be more memory spent on boards about to be replaced.
const BOARD_QUEUE: usize = 2;

/// Board streams this process reads at once.
///
/// The browser writes one stream at a time, but opens the next as soon as the
/// last is written, and after a reconnect it sends back to back every held
/// checkpoint, the held board of every page but the one on screen, and the
/// board on screen, which replaces the one held of its page. A reader keeps its
/// permit until the room loop takes its board, so a loop held up by a slow
/// write leaves that whole burst in flight, and a board refused here is one the
/// browser counts as sent and never sends again. Hence one reader for each page
/// and each coding phase.
///
/// A reader holds up to `MAX_BOARD_BYTES` while it drains and then waits for
/// room in the queue rather than dropping its board, so without a cap a client
/// that is not the browser could open streams until the agent ran out of
/// memory. With it, what boards can hold is this many in flight plus
/// `BOARD_QUEUE` waiting, 6 MiB, and a stream past the cap is refused before
/// any of it is read.
const MAX_BOARD_READERS: usize = MAX_BOARD_PAGES + crate::agent::REACTO_PHASE_IDS.len();

/// The longest the report waits for boards still on their way when the
/// interview ends.
///
/// The browser puts the final board on the wire just before it sends
/// `end_interview`, and the two travel separately: the end can arrive while the
/// board is still being read, or read and queued behind it. A report frozen at
/// that moment would grade the board before the candidate's last work. Bounded,
/// because a stream that stalls must not hold the report hostage.
const BOARD_FINAL_WAIT: Duration = Duration::from_secs(2);

/// The longest one board stream may take to arrive whole.
///
/// The SDK ends an incoming stream only on its trailer or when the sender
/// leaves the room, so a writer that never closes would otherwise hold its
/// reader, and the permit with it, for the rest of the interview;
/// `MAX_BOARD_READERS` of them and every later board is refused. A real board
/// is tens of kilobytes and arrives in well under a second, so this is generous
/// for a slow link and still short against an interview.
const BOARD_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// One board as it left the browser.
pub(in crate::livekit) struct BoardSnapshot {
    bytes: Vec<u8>,
    /// The ink the browser counted when it captured this board, used to say
    /// how much is there, never to decide whether it is any good.
    ink: BoardInk,
    /// The REACTO phase whose completion caused this snapshot, when it is a
    /// checkpoint rather than the ordinary settled board sent to Jim.
    checkpoint: Option<&'static str>,
    /// The order the browser took this checkpoint in, when it said.
    taken: Option<u32>,
    /// When the browser captured this board, when it said. A retry keeps the
    /// number, so this, not the order boards arrive in, tells a board held
    /// after a failed upload from one drawn since; the readers, up to
    /// `MAX_BOARD_READERS` at once, can also finish in either order.
    order: Option<u64>,
    /// When the candidate last edited the whiteboard before this board was
    /// captured, when the browser said; see `Board::edited`.
    edited: Option<u64>,
}

/// The label of the checkpoint the report reads a restatement on the board
/// from.
const REPEAT_CHECKPOINT: &str = "Repeat checkpoint";

/// What a Repeat checkpoint is called in the report when nothing shows it was
/// the first image taken; see `Board::report_boards`. Without "Repeat
/// checkpoint" in it, so the rule that credits that image never reads it, and
/// still saying what it is, as a later checkpoint does.
const UNPLACED_REPEAT: &str = "Checkpoint not known to be the first taken";

/// One image handed to the report model, with the words that precede it in the
/// multimodal request.
pub(in crate::livekit) struct ReportBoard {
    pub(in crate::livekit) label: &'static str,
    pub(in crate::livekit) bytes: Vec<u8>,
}

/// The latest board, the boards of other pages still owed, and when one last
/// went out.
pub(in crate::livekit) struct Board {
    latest: Option<Vec<u8>>,
    /// The whiteboard page `latest` shows, so a board of another page is told
    /// apart from a change to this one.
    latest_page: Option<u32>,
    /// The newest `order` taken in, which a board with none leaves as it was.
    /// A board captured before it that arrives after it is not the board as it
    /// is now; see `record`.
    latest_order: Option<u64>,
    /// The newest `edited` counted as new work. A board captured later carries
    /// every edit one captured earlier does, and a page switch is no edit, so a
    /// board whose `edited` is above this shows an edit no board taken in
    /// counted, whatever page it shows and whenever it arrives; a retry keeps
    /// the one it was captured with. A checkpoint kept only for the report
    /// leaves it, so the ordinary board sent beside it still counts.
    edited: Option<u64>,
    /// What is kept of each page beside `latest`, the page touched last at the
    /// back. Held boards go out in this order, the page left first at the
    /// front. Past `MAX_BOARD_PAGES` the page touched longest ago is forgotten
    /// whole, so its newest capture, its held board and the board Gemini was
    /// shown of it cannot outlive one another.
    pages: Vec<PageBoards>,
    /// The strokes the browser counted on the board `keep` took in last, which
    /// a task room's `read_board` reports.
    kept_strokes: u32,
    example: bool,
    /// Whether `latest` is owed to Gemini as the last board it has. Set by
    /// every board that arrives, by `send_held`, after which a board of
    /// another page is the last Gemini has, and by a session with no
    /// resumption, which has none; cleared by every send of `latest`,
    /// so a board the interval held back is still owed and goes out once it
    /// lapses.
    unsent: bool,
    /// At most one image per coding phase. Kept beside the socket rather than
    /// in `RuntimeState` for the same reason as `latest`: these JPEGs are not
    /// cloned with the interview state and nothing else needs to mutate them.
    /// Each keeps the order the browser took it in; see `file_checkpoint`.
    checkpoints: Vec<(&'static str, Option<u32>, Vec<u8>)>,
    last_sent: Option<Instant>,
    tx: Sender<BoardSnapshot>,
    /// Finished boards, in the order their readers finished. Held here rather
    /// than by the room loop so the ending can take what is still queued before
    /// the report is frozen; see `settle_for_report`.
    rx: Receiver<BoardSnapshot>,
    /// One permit per stream being read; see `MAX_BOARD_READERS`.
    readers: Arc<Semaphore>,
}

/// What `Board` keeps of one whiteboard page beside the board on screen.
#[derive(Debug, Default, PartialEq, Eq)]
struct PageBoards {
    page: u32,
    /// The `order` of the newest board taken in of the page, so a late board
    /// does not replace a newer one of it.
    newest: Option<u64>,
    /// The newest board of the page, left before Gemini saw it. Apart from
    /// `latest`, so `read_board` still answers with the page on screen; see
    /// `hold`.
    held: Option<Vec<u8>>,
    /// The last board Gemini was shown of the page, so a page left with the
    /// board Gemini already has of it is not held to be shown it again.
    seen: Option<Vec<u8>>,
}

impl Board {
    /// Starts a Gemini session that has no resumption, and returns the board it
    /// is shown: the page on screen. Such a session has seen nothing the old
    /// one was shown, so what `seen` holds is forgotten, and every other page
    /// the old session was shown is held for this one, ahead of the pages
    /// already held, since it was left before their boards were drawn; the page
    /// on screen goes out again after them. Otherwise a page the candidate
    /// never goes back to is one the interviewer is told holds ink and never
    /// sees. Those pages move to the front, as touched before the others, so
    /// they are also the first forgotten past `MAX_BOARD_PAGES`. The page on
    /// screen is owed until `recovered_image` says this one got it, so a
    /// failed write leaves it for the next send.
    pub(in crate::livekit) fn image_for_new_session(&mut self) -> Option<Vec<u8>> {
        let latest_page = self.latest_page;
        let (again, others): (Vec<_>, Vec<_>) = std::mem::take(&mut self.pages)
            .into_iter()
            .map(|mut entry| {
                let shown = entry.seen.take();
                let again =
                    shown.is_some() && entry.held.is_none() && Some(entry.page) != latest_page;
                if again {
                    entry.held = shown;
                }
                (again, entry)
            })
            .partition(|(again, _)| *again);
        self.pages = again
            .into_iter()
            .chain(others)
            .map(|(_, entry)| entry)
            .collect();
        self.unsent = self.latest.is_some();
        self.latest.clone()
    }

    #[cfg(test)]
    pub(in crate::livekit) fn seed_recovery_image(&mut self, bytes: Vec<u8>) {
        self.latest = Some(bytes);
    }

    pub(in crate::livekit) fn recovered_image(&mut self, bytes: &[u8], at: Instant) {
        self.last_sent = Some(at);
        if self.latest.as_deref() == Some(bytes) {
            self.unsent = false;
            self.saw(self.latest_page.unwrap_or(0), bytes.to_vec());
        }
    }

    pub(in crate::livekit) fn new() -> Self {
        let (tx, rx) = channel(BOARD_QUEUE);
        Self {
            latest: None,
            latest_page: None,
            latest_order: None,
            edited: None,
            pages: Vec::new(),
            kept_strokes: 0,
            example: false,
            unsent: false,
            checkpoints: Vec::new(),
            last_sent: None,
            tx,
            rx,
            readers: Arc::new(Semaphore::new(MAX_BOARD_READERS)),
        }
    }

    /// A board for a room that shows it to the model only when asked, which is
    /// how a task room uses it: nothing is sent unprompted, and none of it is
    /// kept for a report.
    pub(in crate::livekit) fn example() -> Self {
        let mut board = Self::new();
        board.example = true;
        board
    }

    /// Whether any board has arrived.
    pub(in crate::livekit) fn has_board(&self) -> bool {
        self.latest.is_some()
    }

    /// The end the reader tasks write finished boards to.
    pub(in crate::livekit) fn sender(&self) -> Sender<BoardSnapshot> {
        self.tx.clone()
    }

    /// Records every board still on its way, for a report about to be frozen.
    ///
    /// Waits for streams still being read as well as for boards already queued,
    /// and at most `BOARD_FINAL_WAIT`. Readers are done when every permit is
    /// back; a reader waiting on a full queue holds its permit, so the queue is
    /// drained while waiting rather than after.
    pub(in crate::livekit) async fn settle_for_report(&mut self, state: &mut RuntimeState) {
        self.settle_pending(state, BOARD_FINAL_WAIT).await;
    }

    /// Takes a board still being read before `read_board` answers, so the model
    /// sees what the candidate just drew rather than the board before it.
    ///
    /// Returns at once when no stream is in flight, since every reader permit
    /// is then free; only a board actually on its way holds the room loop, and
    /// for at most 100 ms, while the tool acknowledgement plays.
    pub(in crate::livekit) async fn settle_for_read(&mut self, state: &mut RuntimeState) {
        self.settle_pending(state, Duration::from_millis(100)).await;
    }

    /// The boards that finished arriving, taken after waiting up to `wait` for
    /// streams still being read; the wait ends the moment none is.
    pub(in crate::livekit) async fn arrived(&mut self, wait: Duration) -> Vec<BoardSnapshot> {
        let deadline = tokio::time::Instant::now() + wait;
        let mut arrived = Vec::new();
        loop {
            tokio::select! {
                biased;
                Some(snapshot) = self.rx.recv() => arrived.push(snapshot),
                idle = self.readers.acquire_many(MAX_BOARD_READERS as u32) => {
                    drop(idle);
                    while let Ok(snapshot) = self.rx.try_recv() {
                        arrived.push(snapshot);
                    }
                    break;
                }
                () = tokio::time::sleep_until(deadline) => break,
            }
        }
        arrived
    }

    async fn settle_pending(&mut self, state: &mut RuntimeState, wait: Duration) {
        for snapshot in self.arrived(wait).await {
            record(self, state, snapshot);
        }
    }

    /// Phase checkpoints in the order the browser took them, plus the final
    /// board when it differs from the last one taken.
    ///
    /// The report reads that order as such: writing on the board counts for
    /// Repeat only when the Repeat checkpoint is the first, so sorting them
    /// into REACTO order would credit a Repeat image taken after the candidate
    /// moved on, and keeping the order they arrived in would refuse one whose
    /// upload failed and went out after a later one.
    ///
    /// First among those that arrived is not first taken: an Example image
    /// still held when the interview ends, or ignored while every reader was
    /// busy, leaves a Repeat taken second at the front. So a Repeat image goes
    /// to the report as the Repeat checkpoint only when it was taken first, and
    /// otherwise under `UNPLACED_REPEAT`, which no rule credits. A label rather
    /// than a later place, since it may be the only image.
    ///
    /// Copied only when the report begins, because the farewell keeps using the
    /// live board and the report runs beside it. Six ordinary JPEGs are still
    /// well below the memory bound the byte-stream ceiling establishes.
    pub(in crate::livekit) fn report_boards(&self) -> Vec<ReportBoard> {
        // Auxiliary drawings are displayed by the browser, never sent to the
        // assessment model. Whiteboard work remains assessable.
        if self.example {
            return Vec::new();
        }
        let mut images = self
            .checkpoints
            .iter()
            .map(|(label, taken, bytes)| ReportBoard {
                label: if *label == REPEAT_CHECKPOINT && !first_taken(&self.checkpoints, *taken) {
                    UNPLACED_REPEAT
                } else {
                    label
                },
                bytes: bytes.clone(),
            })
            .collect::<Vec<_>>();
        if let Some(latest) = self.latest.as_ref()
            && self
                .checkpoints
                .last()
                .is_none_or(|(_, _, checkpoint)| checkpoint != latest)
        {
            images.push(ReportBoard {
                label: "Final board",
                bytes: latest.clone(),
            });
        }
        images
    }
}

/// Whether a Repeat image numbered `taken` was the first one taken. Two kept
/// images numbered 1 come from a page that was reloaded and counted again, so
/// neither is known to be first, and an image with no number may have been
/// taken before it.
fn first_taken(checkpoints: &[(&'static str, Option<u32>, Vec<u8>)], taken: Option<u32>) -> bool {
    taken == Some(1)
        && checkpoints.iter().all(|(_, other, _)| other.is_some())
        && checkpoints
            .iter()
            .filter(|(_, other, _)| *other == Some(1))
            .count()
            == 1
}

/// What `take` gives for a stream on the board topic. A stream on any other is
/// not this module's, and `take` is not called for it.
fn claim_reader<R>(topic: &str, take: impl FnOnce() -> Option<R>) -> Option<Option<R>> {
    (topic == TOPIC_BOARD_IMAGE).then(take)
}

/// Whether a stream that just opened is a board this interview wants.
///
/// Coding interviews use the same bounded stream for auxiliary example
/// drawings. Identity and byte limits apply to both surfaces, and so does the
/// page `ink_from_attributes` read: a board naming one past the pages a
/// whiteboard has would make `Board::touch` forget a page drawn on.
pub(in crate::livekit) fn board_stream_refusal(
    mode: crate::agent::InterviewMode,
    enabled: bool,
    sender: &str,
    candidate_identity: &str,
    declared_length: Option<u64>,
    page: u32,
) -> Option<&'static str> {
    if !mode.is_whiteboard() && !enabled {
        return Some("example drawing is disabled");
    }
    if sender != candidate_identity {
        return Some("not the candidate");
    }
    if declared_length.is_some_and(|length| length > MAX_BOARD_BYTES as u64) {
        return Some("declared larger than a board may be");
    }
    if !usize::try_from(page).is_ok_and(|page| page < MAX_BOARD_PAGES) {
        return Some("names a page the whiteboard does not have");
    }
    None
}

/// The ink the browser says the board it sent carries: the strokes on the page
/// the image shows, the strokes on the pages it does not, and that page. The
/// browser leaves the last two out at zero, and so from every board that has a
/// single page.
///
/// The attributes are the only part of the header this reads, and they are
/// strings on the wire, so the parse is where a browser and an agent can come
/// to disagree; `tests/fixtures/board-stream.json` is the browser's own output
/// and this is tested against it. A count missing or unparseable is zero
/// rather than an error: the picture is the message, and a board is still worth
/// showing when the count beside it did not survive. A page is which board the
/// image is, not a count: a missing one is page 0, as the browser leaves it,
/// and one that does not parse, like one past the pages a whiteboard has,
/// is a page `board_stream_refusal` turns away, as the replay's `replayPage`
/// refuses it.
pub(in crate::livekit) fn ink_from_attributes(attributes: &HashMap<String, String>) -> BoardInk {
    let count = |key: &str| {
        attributes
            .get(key)
            .and_then(|count| count.parse::<u32>().ok())
            .unwrap_or(0)
    };
    BoardInk {
        strokes: count("strokes"),
        other_strokes: count("other_strokes"),
        page: attributes
            .get("page")
            .map_or(0, |page| page.parse().unwrap_or(u32::MAX)),
    }
}

/// A browser-provided phase id, reduced to the six values a whiteboard report
/// understands and to the candidate-facing label the request will put beside
/// its image. Unknown values make an ordinary board, never an attachment with
/// attacker-chosen instructions for the reviewer.
pub(in crate::livekit) fn checkpoint_from_attributes(
    attributes: &HashMap<String, String>,
) -> Option<&'static str> {
    match attributes.get("checkpoint").map(String::as_str) {
        Some("repeat") => Some(REPEAT_CHECKPOINT),
        Some("example") => Some("Example checkpoint"),
        Some("algorithm") => Some("Approach checkpoint"),
        Some("coding") => Some("Trace checkpoint"),
        Some("test") => Some("Edge cases checkpoint"),
        Some("optimizations") => Some("Complexity checkpoint"),
        _ => None,
    }
}

/// An order the browser put on what it sent, under `key`: `taken`, the order
/// it took a checkpoint in, counted from one, or `captured`, when it captured a
/// board, in milliseconds (see `nextBoardCapture` in `web/lib.js`). Like the
/// stroke counts it is the candidate's own page speaking, and it only orders
/// images the page already chose to send; anything missing, zero or
/// unparseable is no order, so a checkpoint keeps its place of arrival and a
/// board is older than no other.
fn order_from_attributes(attributes: &HashMap<String, String>, key: &str) -> Option<u64> {
    attributes
        .get(key)
        .and_then(|order| order.parse::<u64>().ok())
        .filter(|order| *order > 0)
}

/// The `taken` order of a checkpoint, which the checkpoints keep as a `u32`;
/// one too large for that is no order either.
fn taken_from_attributes(attributes: &HashMap<String, String>) -> Option<u32> {
    order_from_attributes(attributes, "taken").and_then(|taken| u32::try_from(taken).ok())
}

/// The `captured` order of a board. A function of its own rather than the key
/// at the stream handler, which no test reaches, so the key stays tested.
fn captured_from_attributes(attributes: &HashMap<String, String>) -> Option<u64> {
    order_from_attributes(attributes, "captured")
}

/// The `edited` of a whiteboard board: when the candidate last edited it, in
/// the milliseconds `captured` counts in, so a reload does not start it over.
fn edited_from_attributes(attributes: &HashMap<String, String>) -> Option<u64> {
    order_from_attributes(attributes, "edited")
}

/// Whether a board captured at `order` was captured before one at `than`;
/// either without a number is older than nothing.
fn older(order: Option<u64>, than: Option<u64>) -> bool {
    order.zip(than).is_some_and(|(order, than)| order < than)
}

/// Reads one board off the wire and hands it to the room loop.
///
/// Both bounds are applied while reading rather than after: a sender that
/// declares nothing and then writes forever would otherwise be a stream this
/// process buffers to the end of memory before deciding it was too big, and one
/// that never finishes would hold its permit for good. The deadline covers the
/// read and not the wait for the queue below, which is the room loop's to end,
/// not the sender's.
///
/// Any stream of chunks rather than the LiveKit reader alone, because the SDK
/// offers no way to build one outside a room and the bounds are the part of
/// this worth a test.
async fn drain<C, E>(
    chunks: impl Stream<Item = Result<C, E>> + Unpin,
    ink: BoardInk,
    checkpoint: Option<(&'static str, Option<u32>)>,
    order: Option<u64>,
    edited: Option<u64>,
    tx: Sender<BoardSnapshot>,
) where
    C: AsRef<[u8]>,
    E: std::fmt::Display,
{
    let bytes = match tokio::time::timeout(BOARD_READ_TIMEOUT, read_board(chunks)).await {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return,
        Err(_) => {
            eprintln!(
                "dropping a board stream unfinished after {}s",
                BOARD_READ_TIMEOUT.as_secs()
            );
            return;
        }
    };
    let snapshot = BoardSnapshot {
        bytes,
        ink,
        checkpoint: checkpoint.map(|(label, _)| label),
        taken: checkpoint.and_then(|(_, taken)| taken),
        order,
        edited,
    };

    // Every board waits for room rather than being dropped. Dropping the one
    // that found the queue full threw away the newest and kept the older ones,
    // and a candidate who then stopped drawing left the interviewer on a stale
    // board for good. Two readers can still finish out of order, which `order`
    // lets `record` tell. What it costs is bounded by `MAX_BOARD_READERS`, and
    // the room loop stays free because this is the spawned drain task.
    let _ = tx.send(snapshot).await;
}

/// The whole of one board stream, or `None` for one that is no board.
async fn read_board<C, E>(mut chunks: impl Stream<Item = Result<C, E>> + Unpin) -> Option<Vec<u8>>
where
    C: AsRef<[u8]>,
    E: std::fmt::Display,
{
    let mut bytes = Vec::new();
    while let Some(chunk) = chunks.next().await {
        match chunk {
            Ok(chunk) => {
                let chunk = chunk.as_ref();
                if bytes.len() + chunk.len() > MAX_BOARD_BYTES {
                    eprintln!("dropping a board over {MAX_BOARD_BYTES} bytes");
                    return None;
                }
                bytes.extend_from_slice(chunk);
            }

            // A board that arrived in pieces is not a board. Half a JPEG shown
            // to the interviewer is worse than no board at all: the candidate
            // is asked about a drawing they can see is complete.
            Err(error) => {
                eprintln!("dropping an incomplete board: {error}");
                return None;
            }
        }
    }
    (!bytes.is_empty()).then_some(bytes)
}

/// Takes in a board that just arrived: its counts, its checkpoint, and the
/// image `read_board` and the next send will use. Sends nothing, so an ending
/// interview can keep a board without showing it.
///
/// The counts land in the interview state whether or not the image ever reaches
/// the socket, because they are what the candidate drew.
///
/// A checkpoint takes its place among the checkpoints whenever it arrives, and
/// a checkpoint whose phase is already kept is not filed again; see
/// `file_checkpoint`. Whether it is also the newest board is its capture's to
/// say, as for any board: the number it was taken with restarts at one when the
/// page reloads, so it decides only for a checkpoint that carries no capture,
/// which is late when taken before one already kept.
///
/// A board captured before the newest one taken in is late, whether its
/// upload was held and retried or its reader finished after the newer one's:
/// a retry opens a new stream, so only the capture number the browser sends
/// tells it from a board drawn since. A late board still counts as drawn, and
/// is held as its page's board when it is the newest capture of a page left,
/// since a checkpoint whose upload the browser saw succeed can be the only
/// capture of that page's last drawing; but it is not the board on screen, and
/// the page and counts stay those of the newer board. Taking it in as the
/// newest would put the page left back on screen for `read_board` until the
/// candidate sent another board. Nor is a late board new work: the newer
/// board taken in was captured after it, with every edit it shows, and counted
/// them; see `Board::edited`.
///
/// Returns whether the board is new work: the hint ladder and the
/// completed-coding idle count both read it, so a switch alone restarts
/// neither. A whiteboard's board says so by its `edited`, which a page switch
/// leaves as it was, whatever page it shows and whenever it arrives. A board
/// that carries none, as the Example drawing's does not, is new work when the
/// newest board differs from the one before it on the same page.
pub(in crate::livekit) fn record(
    board: &mut Board,
    state: &mut RuntimeState,
    snapshot: BoardSnapshot,
) -> bool {
    board.example = !state.interview_mode.is_whiteboard();

    // Every page's ink, since work spread over pages is still work drawn, and a
    // late board or a report-only checkpoint is still drawn on.
    state.board_drawn |= snapshot.ink.total() >= crate::agent::MIN_BOARD_STROKES;

    // A checkpoint taken while another page holds ink shows every page with
    // ink, not the page on screen (`checkpointBoard` in web/interview.js), so
    // it is kept for the report alone: shown to the interviewer or answering
    // `read_board`, it would be pages not on screen, and against the board
    // before it, a change the candidate never made. The browser sends the page
    // on screen as an ordinary board after the steps it records together.
    if snapshot.checkpoint.is_some() && snapshot.ink.other_strokes > 0 {
        file_checkpoint(board, &snapshot);
        return false;
    }
    let filed_late = file_checkpoint(board, &snapshot);
    if older(snapshot.order, board.latest_order) || (filed_late && snapshot.order.is_none()) {
        // Not the newest board, but drawn on all the same, as counted above: a
        // later board may be a cleared one.
        board.late(snapshot.ink.page, snapshot.order, snapshot.bytes);
        return false;
    }
    let changed = board.latest.as_deref() != Some(snapshot.bytes.as_slice());

    // Without `edited`, a board of another page is a switch, not work: going
    // back to a drawn page would otherwise count as acting on a hint.
    let same_page = board
        .latest_page
        .is_none_or(|page| page == snapshot.ink.page);
    let revised = match snapshot.edited {
        Some(edited) => board.count_edit(edited),
        None => changed && same_page,
    };
    state.board_snapshots = state.board_snapshots.saturating_add(1);
    let revisions = &mut state.hint_attempt.board_revisions;
    *revisions = revisions.saturating_add(u32::from(revised));
    state.board_ink = snapshot.ink;
    state.last_board_at_ms = Some(crate::agent::elapsed_ms(state));

    board.latest_order = snapshot.order.or(board.latest_order);
    if let Some(order) = snapshot.order {
        board.touch(snapshot.ink.page, |entry| entry.newest = Some(order));
    }

    // Held whether or not it can go out yet, so a board that is too soon to
    // send is still the one `read_board` answers with. Dropping it here would
    // mean asking for the board during a busy stretch of drawing returns the
    // one before it.
    board.hold(snapshot.ink.page, snapshot.bytes);
    revised
}

/// Keeps a checkpoint among the others, in the order the browser took them, and
/// says whether it arrived after a checkpoint taken later, so it is not the
/// newest board. A phase already kept is not filed again.
///
/// Ordered by when each was taken, not by when it arrived: one whose upload
/// failed is held and sent after a later one, and the readers, up to
/// `MAX_BOARD_READERS` at once, can finish out of order. The sort is stable, so
/// checkpoints that carry no order keep the one they arrived in, behind those
/// that do.
///
/// The first image of a phase is the one kept, with its number. A page takes
/// each phase once and sends it again only as a retry of that held capture, so
/// a second one is an older copy of the image already here, and one from a page
/// that did not take the first, which starts with no phase taken and counts
/// from one, was taken when it was sent the phases recorded so far and numbered
/// against its own images: replacing the first would let it date a Repeat the
/// candidate moved on from, or move a Repeat taken second to the front.
fn file_checkpoint(board: &mut Board, snapshot: &BoardSnapshot) -> bool {
    let Some(label) = snapshot.checkpoint.filter(|_| !board.example) else {
        return false;
    };
    if board.checkpoints.iter().any(|(kept, _, _)| *kept == label) {
        return false;
    }
    let late = snapshot.taken.is_some_and(|taken| {
        board
            .checkpoints
            .iter()
            .any(|(_, kept, _)| kept.is_some_and(|kept| kept > taken))
    });
    board
        .checkpoints
        .push((label, snapshot.taken, snapshot.bytes.clone()));
    board
        .checkpoints
        .sort_by_key(|(_, taken, _)| taken.unwrap_or(u32::MAX));
    late
}

impl Board {
    /// Takes a `ByteStreamOpened` event off the room and starts draining it.
    ///
    /// Returns whether the event was this module's, so the room loop can pass
    /// anything else along. The reader is moved onto its own task: the loop
    /// learns about the board when the whole of it has arrived, and stays free
    /// to carry the interview's audio in the meantime.
    pub(in crate::livekit) fn handle_event(
        &self,
        mode: crate::agent::InterviewMode,
        enabled: bool,
        candidate_identity: &str,
        event: &RoomEvent,
    ) -> bool {
        let RoomEvent::ByteStreamOpened {
            reader,
            topic,
            participant_identity,
        } = event
        else {
            return false;
        };

        // Taken before the stream is judged, and exactly once: a reader taken
        // twice is `None` the second time, and the refusal path used to consume
        // the one the accepted path then went looking for. Dropping it is what
        // closes the stream, so a refusal below ends the sender's wait rather
        // than leaving it writing into a reader nobody owns.
        let Some(claimed) = claim_reader(topic, || reader.take()) else {
            return false;
        };
        let Some(reader) = claimed else {
            return true;
        };
        let attributes = reader.info().attributes();
        let ink = ink_from_attributes(&attributes);
        if let Some(refusal) = board_stream_refusal(
            mode,
            enabled,
            &participant_identity.0,
            candidate_identity,
            reader.info().total_length,
            ink.page,
        ) {
            eprintln!("ignoring a board stream: {refusal}");
            return true;
        }
        let Ok(permit) = Arc::clone(&self.readers).try_acquire_owned() else {
            eprintln!("ignoring a board stream: {MAX_BOARD_READERS} are already being read");
            return true;
        };
        let checkpoint = checkpoint_from_attributes(&attributes)
            .map(|label| (label, taken_from_attributes(&attributes)));
        let captured = captured_from_attributes(&attributes);
        let edited = edited_from_attributes(&attributes);
        let tx = self.sender();
        tokio::spawn(async move {
            drain(reader, ink, checkpoint, captured, edited, tx).await;
            drop(permit);
        });
        true
    }

    /// Takes `snapshot` in as a task room's board, with its strokes, unless it
    /// was captured before the board kept: a task room's readers can finish
    /// out of order as an interview's do, and a drawing the learner then
    /// cleared must not come back, picture or strokes, once both have arrived.
    /// The same picture captured again is still taken in, as an interview's is.
    pub(in crate::livekit) fn keep(&mut self, snapshot: BoardSnapshot) {
        if older(snapshot.order, self.latest_order) {
            return;
        }
        self.latest_order = snapshot.order.or(self.latest_order);
        self.kept_strokes = snapshot.ink.strokes;
        self.hold(snapshot.ink.page, snapshot.bytes);
    }

    /// The strokes the browser counted on the board `keep` took in last.
    pub(in crate::livekit) fn kept_strokes(&self) -> u32 {
        self.kept_strokes
    }

    /// Makes `bytes`, a board of `page`, the board `read_board` and the next
    /// send of the page on screen will show.
    ///
    /// A board of another page leaves the page before it, and that page's
    /// board, unless it is the one Gemini was last shown of that page, is held
    /// to go out ahead of this one rather than replaced: it can carry the last
    /// stroke drawn there. Held boards go out in the order their pages were
    /// left, and a page moved back to is no longer held, since its board is now
    /// the one on screen.
    fn hold(&mut self, page: u32, bytes: Vec<u8>) {
        if let Some(entry) = self.page_mut(page) {
            entry.held = None;
        }
        if let Some(left) = self.latest_page.replace(page).filter(|left| *left != page)
            && let Some(board) = self.latest.take()
            && self.seen_of(left) != Some(board.as_slice())
        {
            self.touch(left, |entry| entry.held = Some(board));
        }
        self.latest = Some(bytes);
        self.unsent = true;
    }

    /// Whether the newest board, whose `edited` is `edited`, shows an edit no
    /// board taken in has counted, which then counts; see `Board::edited`.
    fn count_edit(&mut self, edited: u64) -> bool {
        let new = self.edited.is_none_or(|highest| edited > highest);
        if new {
            self.edited = Some(edited);
        }
        new
    }

    /// Keeps `bytes`, a late board of `page`, as the board held of its page
    /// when it is the newest of a page left, and drops it otherwise: the page
    /// on screen goes out as it is now. The newest of a page left that is the
    /// board Gemini was already shown of it is not held, and clears any older
    /// board held of that page, which a stroke drawn and undone before the
    /// switch otherwise leaves for Gemini to be shown.
    ///
    /// Older means captured earlier, as in `record`: a board no older than the
    /// newest of its page is that page's newest, so a checkpoint retried after
    /// a board drawn since on its page does not replace that board.
    ///
    /// Held among the others by when it was captured rather than at the back,
    /// so the held boards still go out in the order their pages were left: a
    /// page is held when the board of the next page arrives, which was
    /// captured after every board of the page left.
    fn late(&mut self, page: u32, order: Option<u64>, bytes: Vec<u8>) {
        let newer = self
            .page(page)
            .and_then(|entry| entry.newest)
            .is_some_and(|newest| older(order, Some(newest)));
        if newer || self.latest_page == Some(page) {
            return;
        }
        let shown = self.seen_of(page) == Some(bytes.as_slice());
        self.touch(page, |entry| {
            entry.newest = order.or(entry.newest);
            entry.held = (!shown).then_some(bytes);
        });
        if !shown {
            self.sort_held();
        }
    }

    /// Puts the held boards in the order they were captured in, among the
    /// pages kept, leaving each page that holds none where it is.
    fn sort_held(&mut self) {
        let slots = self
            .pages
            .iter()
            .enumerate()
            .filter(|(_, entry)| entry.held.is_some())
            .map(|(slot, _)| slot)
            .collect::<Vec<_>>();
        let mut held = slots
            .iter()
            .filter_map(|slot| self.pages.get_mut(*slot).map(std::mem::take))
            .collect::<Vec<_>>();
        held.sort_by_key(|entry| entry.newest);
        for (slot, entry) in slots.into_iter().zip(held) {
            if let Some(place) = self.pages.get_mut(slot) {
                *place = entry;
            }
        }
    }

    /// What is kept of `page`, if anything is.
    fn page(&self, page: u32) -> Option<&PageBoards> {
        self.pages.iter().find(|entry| entry.page == page)
    }

    /// Changes what is kept of `page`, if anything is, where it is: unlike
    /// `touch`, it leaves the order the held boards go out in.
    fn page_mut(&mut self, page: u32) -> Option<&mut PageBoards> {
        self.pages.iter_mut().find(|entry| entry.page == page)
    }

    /// Changes what is kept of `page`, which becomes the page touched last,
    /// and forgets the page touched longest ago past `MAX_BOARD_PAGES`.
    fn touch(&mut self, page: u32, change: impl FnOnce(&mut PageBoards)) {
        let mut entry = match self.pages.iter().position(|entry| entry.page == page) {
            Some(slot) => self.pages.remove(slot),
            None => PageBoards {
                page,
                ..PageBoards::default()
            },
        };
        change(&mut entry);
        self.pages.push(entry);
        if self.pages.len() > MAX_BOARD_PAGES {
            self.pages.remove(0);
        }
    }

    /// The board Gemini was last shown of `page`.
    fn seen_of(&self, page: u32) -> Option<&[u8]> {
        self.page(page).and_then(|entry| entry.seen.as_deref())
    }

    /// Notes that Gemini has been shown `bytes` of `page`.
    fn saw(&mut self, page: u32, bytes: Vec<u8>) {
        self.touch(page, |entry| entry.seen = Some(bytes));
    }

    /// Shows Gemini the oldest board held of a page left, or else the newest
    /// board of the page on screen if it has not seen it, when the interval
    /// allows: at most one board a second, on a board's arrival or a watch
    /// tick, with the page on screen last.
    ///
    /// Called for every board that arrives and on every watch tick. The tick is
    /// what makes a board the interval held back go out once it lapses, rather
    /// than waiting for the candidate's next stroke, which a candidate who has
    /// stopped drawing to explain never makes.
    pub(in crate::livekit) async fn send_if_due(
        &mut self,
        gemini: &mut GeminiLiveSession,
        now: Instant,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.example || too_soon(self.last_sent, now) {
            return Ok(());
        }
        if self.pages.iter().any(|entry| entry.held.is_some()) {
            return self.send_held(gemini, now).await;
        }
        if !self.unsent {
            return Ok(());
        }
        self.send(gemini, now).await
    }

    /// Shows Gemini the oldest board held of a page left, after which the page
    /// on screen is owed again, even one `read_board` just showed, so it is
    /// the last image Gemini has. A failed write puts the held board back where
    /// it was, still the first to go out and still owed, as `send` leaves the
    /// board on screen; moving its page would change which page `touch`
    /// forgets first.
    async fn send_held(
        &mut self,
        gemini: &mut GeminiLiveSession,
        now: Instant,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let Some((page, bytes)) = self
            .pages
            .iter_mut()
            .find_map(|entry| Some((entry.page, entry.held.take()?)))
        else {
            return Ok(());
        };
        self.last_sent = Some(now);
        if let Err(error) = gemini
            .send_video_frame(&bytes, crate::gemini::GEMINI_IMAGE_MIME_TYPE)
            .await
        {
            if let Some(entry) = self.page_mut(page) {
                entry.held = Some(bytes);
            }
            return Err(error);
        }
        self.saw(page, bytes);
        self.unsent = self.latest.is_some();
        Ok(())
    }

    /// Puts the board the interviewer already has in front of it again, for
    /// `read_board` and for a session that lost its memory.
    ///
    /// Not throttled: this is an explicit ask rather than the drawing arriving
    /// on its own, and answering it with silence leaves the model looking at a
    /// board several minutes old while the tool has told it the current one is
    /// there.
    pub(in crate::livekit) async fn resend(
        &mut self,
        gemini: &mut GeminiLiveSession,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.latest.is_none() {
            return Ok(());
        }
        self.send(gemini, Instant::now()).await
    }

    async fn send(
        &mut self,
        gemini: &mut GeminiLiveSession,
        now: Instant,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let Some(bytes) = self.latest.as_ref() else {
            return Ok(());
        };
        self.last_sent = Some(now);
        gemini
            .send_video_frame(bytes, crate::gemini::GEMINI_IMAGE_MIME_TYPE)
            .await?;

        // Only once the socket took it. A failed write leaves the board owed,
        // so the next tick tries again rather than leaving the interviewer on
        // the one before it; `last_sent` is set either way, which spaces those
        // tries out.
        self.unsent = false;

        // A board Gemini already has of its page, as a repeated `read_board`
        // sends, is not copied into `seen` again.
        let page = self.latest_page.unwrap_or(0);
        let shown = (self.seen_of(page) != Some(bytes.as_slice())).then(|| bytes.clone());
        if let Some(shown) = shown {
            self.saw(page, shown);
        }
        Ok(())
    }

    /// The next finished board, in the order its readers finished.
    pub(in crate::livekit) async fn recv(&mut self) -> Option<BoardSnapshot> {
        self.rx.recv().await
    }
}

/// Whether a board sent at `last_sent` is too recent for another at `now`. A
/// whole interval since is not too soon.
fn too_soon(last_sent: Option<Instant>, now: Instant) -> bool {
    last_sent.is_some_and(|sent| now.duration_since(sent) < BOARD_SEND_INTERVAL)
}

#[cfg(test)]
#[path = "../../../tests/unit/livekit/turn/board.rs"]
mod tests;
