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

/// The strokes on the page on screen and on the candidate's other pages, in
/// that order: what the silence nudge and `read_board` tell the interviewer.
pub fn board_ink(state: &RuntimeState) -> (u32, u32) {
    (state.board_strokes, state.board_other_strokes)
}

/// What the interviewer is told of the ink on the pages off screen, beside a
/// count of the page on screen: one wording for the silence nudge, `read_board`
/// and a recovery, so a rewording reaches each prompt that calls it. The nudge
/// for a blank page words it on its own, since it has no count on screen for
/// the other pages to hold more than.
pub(in crate::agent) fn other_pages_clause(other: u32) -> String {
    format!("the candidate's other whiteboard pages hold {other} more strokes")
}
