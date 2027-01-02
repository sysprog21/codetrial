//! What the agent knows about the candidate's whiteboard: how much ink it
//! holds, how old the latest image is, and whether it counts as written work.

use crate::agent::{InterviewMode, RuntimeState, code_written, elapsed_ms};

/// Strokes a board must carry before the phases about written work are
/// reachable, the board's answer to `MIN_WRITTEN_CHARS`.
///
/// A floor against nothing at all, not a measure of quality: three strokes is a
/// line and two marks, which is less than any real diagram and more than the
/// stray dot a candidate leaves while finding the pen.
pub const MIN_BOARD_STROKES: u32 = 3;

/// How long ago the candidate's newest board arrived, in whole seconds, or
/// `None` before the first one.
///
/// Arrival rather than the last send, because what `read_board` reports with it
/// is how long ago the candidate left the board that way, and the same call
/// puts that board in front of the interviewer again.
pub fn board_age_seconds(state: &RuntimeState) -> Option<u64> {
    Some(elapsed_ms(state).saturating_sub(state.last_board_at_ms?) / 1000)
}

/// Whether the candidate has produced the written work that Coding, Test and
/// Optimizations are about: code in the editor, or a drawing on the board.
///
/// One question with two surfaces under it. Asking `code_written` directly in a
/// whiteboard interview answers about an editor nobody has, which is always no,
/// and that refuses the second half of the interview outright.
pub fn written_work(state: &RuntimeState) -> bool {
    match state.interview_mode {
        InterviewMode::Coding => code_written(state),
        InterviewMode::Whiteboard => state.board_drawn,
    }
}

/// The ink on the candidate's whiteboard as the browser counted it: what the
/// silence nudge, `read_board` and a recovery tell the interviewer. The
/// candidate's own claim about their own work, trusted as far as the editor
/// contents are: it says how much is there and, through `board_drawn`, whether
/// the phases about written work are reachable, never whether the work is any
/// good. Named rather than a tuple, so a count cannot be passed for another and
/// still compile.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BoardInk {
    /// The strokes on the page on screen.
    pub strokes: u32,
    /// The strokes on the candidate's other pages, which tell a blank new page
    /// from an empty board.
    pub other_strokes: u32,
    /// The page on screen, 0 when the browser named none, as a board with a
    /// single page does.
    pub page: u32,
}

impl BoardInk {
    /// The strokes on every page: the one sum the hint hold and the board's
    /// floor read, so the two cannot count ink anywhere differently.
    #[must_use]
    pub const fn total(self) -> u32 {
        self.strokes.saturating_add(self.other_strokes)
    }

    /// What the interviewer is told of the page on screen and the pages off
    /// it, once another page holds ink: one wording for the silence nudge,
    /// `read_board` and a recovery, each of which says around it what image it
    /// has, so a rewording reaches every prompt that calls it. The nudge for a
    /// blank page words it on its own, since it asks about the blank page.
    pub(in crate::agent) fn pages_clause(self) -> String {
        format!(
            "the page on screen holds {} strokes, and the candidate's other whiteboard pages hold {} more strokes that an image of the page on screen does not show",
            self.strokes, self.other_strokes
        )
    }
}
