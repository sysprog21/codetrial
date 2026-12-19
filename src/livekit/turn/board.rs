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

use crate::agent::RuntimeState;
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
/// The browser sends one at a time, so two is one more than it ever uses. A
/// reader holds up to `MAX_BOARD_BYTES` while it drains and then waits for room
/// in the queue rather than dropping its board, so without a cap a client that
/// is not the browser could open streams until the agent ran out of memory.
/// With it, what boards can hold is this many in flight plus `BOARD_QUEUE`
/// waiting, and a stream past the cap is refused before any of it is read.
const MAX_BOARD_READERS: usize = 2;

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
/// reader, and the permit with it, for the rest of the interview; two of them
/// and every later board is refused. A real board is tens of kilobytes and
/// arrives in well under a second, so this is generous for a slow link and
/// still short against an interview.
const BOARD_READ_TIMEOUT: Duration = Duration::from_secs(10);

/// One board as it left the browser.
pub(in crate::livekit) struct BoardSnapshot {
    bytes: Vec<u8>,
    /// How many strokes the browser counted on the board it sent. The
    /// candidate's own claim about their own work, exactly like the editor
    /// contents, and used the same way: to say how much is there, never to
    /// decide whether it is any good.
    strokes: u32,
    /// How many strokes the browser counted on the whiteboard pages this image
    /// does not show. A blank page on screen is not an empty board when
    /// another page holds the work, and the interviewer is told so.
    other_strokes: u32,
    /// The whiteboard page this image shows, 0 when the browser named none,
    /// as a board with a single page does.
    page: u32,
    /// The REACTO phase whose completion caused this snapshot, when it is a
    /// checkpoint rather than the ordinary settled board sent to Jim.
    checkpoint: Option<&'static str>,
    /// The order the browser took this checkpoint in, when it said.
    taken: Option<u32>,
}

impl BoardSnapshot {
    /// How many strokes the browser counted on this board.
    pub(in crate::livekit) fn strokes(&self) -> u32 {
        self.strokes
    }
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
    example: bool,
    /// Whether `latest` is owed to Gemini as the last board it has. Set by
    /// every board that arrives, and by `send_held`, after which a board of
    /// another page is the last Gemini has; cleared by every send of `latest`,
    /// so a board the interval held back is still owed and goes out once it
    /// lapses.
    unsent: bool,
    /// The newest board of each page left before Gemini saw it, the page left
    /// first at the front. Apart from `latest`, so `read_board` still answers
    /// with the page on screen; see `hold`.
    held: Vec<(u32, Vec<u8>)>,
    /// The last board Gemini was shown of each page, so a page left with the
    /// board Gemini already has of it is not held to be shown it again.
    seen: Vec<(u32, Vec<u8>)>,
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

impl Board {
    /// Starts a Gemini session that has no resumption, and returns the board it
    /// is shown: the page on screen. Such a session has seen nothing the old
    /// one was shown, so what `seen` holds is forgotten, and a page left with a
    /// board only the old session got is held for this one rather than
    /// skipped; `recovered_image` then records the page this one got.
    pub(in crate::livekit) fn image_for_new_session(&mut self) -> Option<Vec<u8>> {
        self.seen.clear();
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
            example: false,
            unsent: false,
            held: Vec::new(),
            seen: Vec::new(),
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
    /// still held when the interview ends, or ignored while both readers were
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

/// Whether a stream that just opened is a board this interview wants.
///
/// Coding interviews use the same bounded stream for auxiliary example
/// drawings. Identity, topic and byte limits apply to both surfaces.
pub(in crate::livekit) fn board_stream_refusal(
    mode: crate::agent::InterviewMode,
    enabled: bool,
    topic: &str,
    sender: &str,
    candidate_identity: &str,
    declared_length: Option<u64>,
) -> Option<&'static str> {
    if !mode.is_whiteboard() && !enabled {
        return Some("example drawing is disabled");
    }
    if topic != TOPIC_BOARD_IMAGE {
        return Some("not the board topic");
    }
    if sender != candidate_identity {
        return Some("not the candidate");
    }
    if declared_length.is_some_and(|length| length > MAX_BOARD_BYTES as u64) {
        return Some("declared larger than a board may be");
    }
    None
}

/// How many strokes the browser says the board it sent carries.
///
/// The attributes are the only part of the header this reads, and they are
/// strings on the wire, so the parse is where a browser and an agent can come
/// to disagree; `tests/fixtures/board-stream.json` is the browser's own output
/// and this is tested against it. Anything missing or unparseable is zero
/// rather than an error: the picture is the message, and a board is still worth
/// showing when the count beside it did not survive.
pub(in crate::livekit) fn strokes_from_attributes(attributes: &HashMap<String, String>) -> u32 {
    count_from_attributes(attributes, "strokes")
}

/// The number under `key` in a board's attributes, read like the stroke count:
/// zero when missing or unparseable. Besides `strokes`, the browser sends
/// `other_strokes`, the ink on the pages the image does not show, and `page`,
/// the page it shows; it leaves both out at zero, and so from every board that
/// has a single page.
pub(in crate::livekit) fn count_from_attributes(
    attributes: &HashMap<String, String>,
    key: &str,
) -> u32 {
    attributes
        .get(key)
        .and_then(|count| count.parse::<u32>().ok())
        .unwrap_or(0)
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

/// The order the browser says it took a checkpoint in, counted from one. Like
/// the stroke count it is the candidate's own page speaking, and it only orders
/// images the page already chose to send; anything missing, zero or unparseable
/// is no order, and that checkpoint keeps its place of arrival.
fn taken_from_attributes(attributes: &HashMap<String, String>) -> Option<u32> {
    attributes
        .get("taken")
        .and_then(|taken| taken.parse::<u32>().ok())
        .filter(|taken| *taken > 0)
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
    strokes: u32,
    other_strokes: u32,
    page: u32,
    checkpoint: Option<(&'static str, Option<u32>)>,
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
        strokes,
        other_strokes,
        page,
        checkpoint: checkpoint.map(|(label, _)| label),
        taken: checkpoint.and_then(|(_, taken)| taken),
    };

    // Every board waits for room rather than being dropped. Dropping the one
    // that found the queue full threw away the newest and kept the older ones,
    // and a candidate who then stopped drawing left the interviewer on a stale
    // board for good. Waiting keeps them in the order they were read, so the
    // newest is the last the loop records. What it costs is bounded by
    // `MAX_BOARD_READERS`, and the room loop stays free because this is the
    // spawned drain task.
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
/// A checkpoint taken before one already kept arrived late, its upload held
/// after a failure: it takes its place among the checkpoints, and its strokes
/// still count as drawn, but nothing else, since the board and counts after it
/// are already here, and as the newest board it would show the interviewer, and
/// the report as its final board, a drawing the candidate has moved past. Only
/// a later checkpoint tells: an ordinary board carries no number, so a
/// checkpoint retried after one is the newest until the board the page sends
/// behind it arrives, a known limit. A checkpoint whose phase is already kept
/// is not filed again, but is still the newest board, since it can be the only
/// upload carrying a stroke drawn since; see `file_checkpoint`.
pub(in crate::livekit) fn record(
    board: &mut Board,
    state: &mut RuntimeState,
    snapshot: BoardSnapshot,
) -> bool {
    board.example = !state.interview_mode.is_whiteboard();
    // Every page's ink, since work spread over pages is still work drawn.
    let ink = snapshot.strokes.saturating_add(snapshot.other_strokes);
    if file_checkpoint(board, &snapshot) {
        // Not the newest board, but drawn on all the same: a later board may be
        // a cleared one, and the evidence that something was drawn is kept.
        state.board_drawn |= ink >= crate::agent::MIN_BOARD_STROKES;
        return false;
    }
    let changed = board.latest.as_deref() != Some(snapshot.bytes.as_slice());

    // A board of another page is a switch, not work: going back to a drawn page
    // would otherwise count as acting on a hint.
    let same_page = board.latest_page.is_none_or(|page| page == snapshot.page);
    state.board_snapshots = state.board_snapshots.saturating_add(1);
    let revisions = &mut state.hint_attempt.board_revisions;
    *revisions = revisions.saturating_add(u32::from(changed && same_page));
    state.board_strokes = snapshot.strokes;
    state.board_other_strokes = snapshot.other_strokes;
    state.board_drawn |= ink >= crate::agent::MIN_BOARD_STROKES;
    state.last_board_at_ms = Some(crate::agent::elapsed_ms(state));

    // Held whether or not it can go out yet, so a board that is too soon to
    // send is still the one `read_board` answers with. Dropping it here would
    // mean asking for the board during a busy stretch of drawing returns the
    // one before it.
    board.hold(snapshot.page, snapshot.bytes);
    changed
}

/// Keeps a checkpoint among the others, in the order the browser took them, and
/// says whether it arrived after a checkpoint taken later, so it is not the
/// newest board. A phase already kept is not filed again.
///
/// Ordered by when each was taken, not by when it arrived: one whose upload
/// failed is held and sent after a later one, and the readers that drain two
/// streams at once can finish out of order. The sort is stable, so checkpoints
/// that carry no order keep the one they arrived in, behind those that do.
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

/// Takes in a board for a room that has no interview state to count it in, and
/// says whether it differs from the last. What `record` does to the board
/// itself, so a board held here is the one `resend` shows.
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
        if topic != TOPIC_BOARD_IMAGE {
            return false;
        }

        // Taken before the stream is judged, and exactly once: a reader taken
        // twice is `None` the second time, and the refusal path used to consume
        // the one the accepted path then went looking for. Dropping it is what
        // closes the stream, so a refusal below ends the sender's wait rather
        // than leaving it writing into a reader nobody owns.
        let Some(reader) = reader.take() else {
            return true;
        };
        if let Some(refusal) = board_stream_refusal(
            mode,
            enabled,
            topic,
            &participant_identity.0,
            candidate_identity,
            reader.info().total_length,
        ) {
            eprintln!("ignoring a board stream: {refusal}");
            return true;
        }
        let Ok(permit) = Arc::clone(&self.readers).try_acquire_owned() else {
            eprintln!("ignoring a board stream: {MAX_BOARD_READERS} are already being read");
            return true;
        };
        let attributes = reader.info().attributes();
        let strokes = strokes_from_attributes(&attributes);
        let other_strokes = count_from_attributes(&attributes, "other_strokes");
        let page = count_from_attributes(&attributes, "page");
        let checkpoint = checkpoint_from_attributes(&attributes)
            .map(|label| (label, taken_from_attributes(&attributes)));
        let tx = self.sender();
        tokio::spawn(async move {
            drain(reader, strokes, other_strokes, page, checkpoint, tx).await;
            drop(permit);
        });
        true
    }

    pub(in crate::livekit) fn keep(&mut self, snapshot: BoardSnapshot) -> bool {
        let changed = self.latest.as_deref() != Some(snapshot.bytes.as_slice());
        self.hold(snapshot.page, snapshot.bytes);
        changed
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
        self.held.retain(|(held, _)| *held != page);
        if let Some(left) = self.latest_page.replace(page).filter(|left| *left != page)
            && let Some(board) = self.latest.take()
            && self.seen_of(left) != Some(board.as_slice())
        {
            remember(&mut self.held, left, board);
        }
        self.latest = Some(bytes);
        self.unsent = true;
    }

    /// The board Gemini was last shown of `page`.
    fn seen_of(&self, page: u32) -> Option<&[u8]> {
        self.seen
            .iter()
            .find(|(seen, _)| *seen == page)
            .map(|(_, bytes)| bytes.as_slice())
    }

    /// Notes that Gemini has been shown `bytes` of `page`.
    fn saw(&mut self, page: u32, bytes: Vec<u8>) {
        remember(&mut self.seen, page, bytes);
    }

    /// Shows Gemini the oldest board held of a page left, or else the newest
    /// board of the page on screen if it has not seen it, when the interval
    /// allows: one board a second, with the page on screen last.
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
        if !self.held.is_empty() {
            return self.send_held(gemini, now).await;
        }
        if !self.unsent {
            return Ok(());
        }
        self.send(gemini, now).await
    }

    /// Shows Gemini the oldest board held of a page left, after which the page
    /// on screen is owed again, even one `read_board` just showed, so it is
    /// the last image Gemini has. A failed write puts the held board back at
    /// the front, still owed, as `send` leaves the board on screen.
    async fn send_held(
        &mut self,
        gemini: &mut GeminiLiveSession,
        now: Instant,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let (page, bytes) = self.held.remove(0);
        self.last_sent = Some(now);
        if let Err(error) = gemini
            .send_video_frame(&bytes, crate::gemini::GEMINI_IMAGE_MIME_TYPE)
            .await
        {
            self.held.insert(0, (page, bytes));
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
        let shown = bytes.clone();
        self.saw(self.latest_page.unwrap_or(0), shown);
        Ok(())
    }

    /// The next finished board, in the order its readers finished.
    pub(in crate::livekit) async fn recv(&mut self) -> Option<BoardSnapshot> {
        self.rx.recv().await
    }
}

/// Adds `bytes` of `page` behind the boards in `boards`, in place of any
/// earlier board of `page`, forgetting the oldest past `MAX_BOARD_PAGES`.
fn remember(boards: &mut Vec<(u32, Vec<u8>)>, page: u32, bytes: Vec<u8>) {
    boards.retain(|(kept, _)| *kept != page);
    boards.push((page, bytes));
    if boards.len() > MAX_BOARD_PAGES {
        boards.remove(0);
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
