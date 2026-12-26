//! What the interviewer still owes the learner: every platform request no
//! reply has answered, in the order the platform made them.

use std::collections::VecDeque;
use tokio::time::Instant;

/// Where a request stands with the sockets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Standing {
    /// Asks for no reply, so it is owed only until a socket has it.
    Notice,
    /// No socket has been sent it.
    Queued,
    /// Sent, and no reply to it was heard.
    Asked,
    /// Sent before the last reply the learner heard began, which may have
    /// answered it along with an older one.
    Covered,
}

struct Request {
    text: String,
    standing: Standing,
}

/// One reply answers one request, the oldest, when the learner hears it begin.
/// Gemini does not say which request a reply is for, and it can answer two sent
/// back to back in one, so the later stays owed until the socket shows which it
/// did: one that finishes the reply and then adds nothing answered both, while
/// one that drops, or takes a turn and says nothing, still owes the later. A
/// tool call answers nothing, as the learner hears none of it; it only shows
/// the socket is at work.
#[derive(Default)]
pub(super) struct Owed {
    requests: VecDeque<Request>,
    /// Since when a reply has been owed, to a request or to a turn, with
    /// nothing back from the socket.
    since: Option<Instant>,
}

impl Owed {
    /// Keeps a request no socket is open for.
    pub(super) fn queue(&mut self, text: String) {
        self.push(text, Standing::Queued);
    }

    /// Keeps something Jim is only to be told until a socket is open.
    pub(super) fn queue_notice(&mut self, text: String) {
        self.push(text, Standing::Notice);
    }

    /// Keeps a request the socket was just sent. One it already owed keeps its
    /// clock: asking again must not put off replacing a silent socket.
    pub(super) fn asked(&mut self, text: String) {
        let waiting = self.since.is_some()
            && self
                .requests
                .iter()
                .any(|request| request.standing == Standing::Asked);
        self.push(text, Standing::Asked);
        if !waiting {
            self.expect_turn();
        }
    }

    fn push(&mut self, text: String, standing: Standing) {
        self.requests.push_back(Request { text, standing });
    }

    /// The socket was asked for a turn that answers no request, such as the one
    /// its tool answers continue.
    pub(super) fn expect_turn(&mut self) {
        self.since = Some(Instant::now());
    }

    /// The learner heard a reply begin.
    pub(super) fn reply_began(&mut self) {
        self.requests.pop_front();
        self.mark(Standing::Covered);
    }

    /// Moves every request to `standing`. A notice stays one: it asks for no
    /// reply, whatever the socket does.
    fn mark(&mut self, standing: Standing) {
        for request in &mut self.requests {
            if request.standing != Standing::Notice {
                request.standing = standing;
            }
        }
    }

    /// The socket produced something other than a turn's completion.
    pub(super) fn produced(&mut self) {
        self.since = (!self.requests.is_empty()).then(Instant::now);
    }

    /// The socket completed a turn. One that said nothing answered nothing, so
    /// the wait for the requests goes on from where it was.
    pub(super) fn completed(&mut self, silent: bool) {
        if self.requests.is_empty() {
            self.since = None;
        } else if silent {
            self.mark(Standing::Asked);
        }
    }

    /// Whether the socket has stopped answering. The wait does not run while
    /// the learner is still hearing Jim. `mid_reply` is whether the reply they
    /// heard last never completed.
    pub(super) fn stalled(&mut self, playing: bool, mid_reply: bool) -> bool {
        let now = Instant::now();
        if playing {
            self.since = self.since.map(|_| now);
        }
        if !super::reply_stalled(self.since, now) {
            return false;
        }
        if mid_reply || self.requests.is_empty() {
            return true;
        }
        self.requests
            .retain(|request| request.standing != Standing::Covered);
        if self.requests.is_empty() {
            self.since = None;
            return false;
        }
        true
    }

    pub(super) fn waiting_since(&self) -> Option<Instant> {
        self.since
    }

    pub(super) fn owes_reply(&self) -> bool {
        self.requests
            .iter()
            .any(|request| request.standing != Standing::Notice)
    }

    /// What a replacement socket is sent, one turn each. A request an earlier
    /// socket had is always older than one none had, so the first carries the
    /// note for all of them.
    pub(super) fn turns(&self) -> impl Iterator<Item = String> {
        self.requests.iter().enumerate().map(|(i, request)| {
            if i == 0 && matches!(request.standing, Standing::Asked | Standing::Covered) {
                super::unanswered_request(&request.text)
            } else {
                request.text.clone()
            }
        })
    }

    /// A replacement socket has been sent every one of `turns`, and owes a
    /// reply to those that ask for one and to any `speech` it was told of.
    pub(super) fn sent_all(&mut self, speech: bool) {
        self.requests
            .retain(|request| request.standing != Standing::Notice);
        self.mark(Standing::Asked);
        self.since = (speech || self.owes_reply()).then(Instant::now);
    }
}
