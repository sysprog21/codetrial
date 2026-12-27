//! How a Live session ends and how a test looks at it: retiring the transport
//! while the room keeps the session's metadata, joining the reader, reporting
//! the event channel's pressure, and the read-only views fixtures use.

use super::GeminiLiveSession;
use super::pressure::{Pressure, SocketPressure};
#[cfg(test)]
use super::{ApiFailure, TokenUsage, credentials, locked};
#[cfg(test)]
use futures_util::stream::SplitSink;
use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;
#[cfg(test)]
use tokio::net::TcpStream;
use tokio::sync::mpsc::channel;
#[cfg(test)]
use tokio_tungstenite::tungstenite::Message;
#[cfg(test)]
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// A rotation that ran dry on quota alone with its first key back at
/// `retry_at`, and a bare provider failure with `status` (0 is a connect or
/// setup failure), for logical-time retry fixtures that cannot wait out a real
/// cooldown or open a real socket.
#[cfg(test)]
pub(crate) fn quota_exhausted_for_test(
    retry_at: std::time::Instant,
) -> Box<dyn std::error::Error + Send + Sync> {
    credentials::exhausted_for_test(retry_at).into()
}

#[cfg(test)]
pub(crate) fn provider_failure_for_test(status: u16) -> Box<dyn std::error::Error + Send + Sync> {
    ApiFailure {
        status,
        credential: None,
        detail: None,
    }
    .into()
}

/// Read-only ownership and receipt observation for local lifecycle fixtures.
#[cfg(test)]
pub(crate) struct LiveReaderInspection {
    task: tokio::task::AbortHandle,
    usage: Arc<Mutex<std::collections::VecDeque<TokenUsage>>>,
}

#[cfg(test)]
impl LiveReaderInspection {
    pub(crate) fn is_finished(&self) -> bool {
        self.task.is_finished()
    }

    /// Ends the reader the way a server hang-up does from the loop's side:
    /// its event stream closes and the room loop takes its Close path.
    #[cfg(unix)]
    pub(crate) fn abort(&self) {
        self.task.abort();
    }

    pub(crate) fn pending_usage_count(&self) -> usize {
        locked(&self.usage).len()
    }
}

/// The latest point the server says a new socket can resume from. The handle
/// is valid for two hours after the session ends, so a caller that reconnects
/// promptly can hand it straight back.
#[derive(Default)]
pub(super) struct Checkpoint {
    pub(super) handle: Option<String>,
    /// When this socket received `handle`, or `None` for one it was opened
    /// with. A resumed replacement starts from that moment, so its age is how
    /// much of the interview the replacement cannot remember on its own.
    pub(super) at: Option<std::time::Instant>,
}

impl Checkpoint {
    pub(super) fn inherited(handle: Option<&str>) -> Self {
        Self {
            handle: handle.map(str::to_string),
            at: None,
        }
    }
}

impl GeminiLiveSession {
    /// Limits one authored loopback connection without replacing its transport.
    #[cfg(test)]
    pub(crate) fn loopback_send_limit_for_test(
        endpoint: &str,
    ) -> std::io::Result<super::socket::loopback::Registration> {
        super::socket::loopback::install(endpoint)
    }

    /// Leaves a fail-fast session in the room while its owner retires the
    /// transport. Metadata and unconsumed usage stay with the returned socket.
    pub(crate) fn retire(&mut self) -> Self {
        std::mem::replace(
            self,
            Self {
                writer: None,
                reader: None,
                events: channel(1).1,
                pressure: Pressure::already_reported(),
                event_received_at: None,
                pending_events: std::collections::VecDeque::new(),
                first_output: Arc::default(),
                opened_at: std::time::Instant::now(),
                checkpoint: Arc::default(),
                usage: Arc::default(),
                busy: Arc::default(),
                credential: None,
                failure: Arc::default(),
                failure_recorded: Default::default(),
                dead: true,
                queued_audio: false,
                last_ping: tokio::time::Instant::now(),
                input_cause: None,
            },
        )
    }

    /// Can be retried after cancellation: the handle stays owned until the
    /// join finishes, so Drop can still abort it at every suspension point.
    pub(crate) async fn stop_reader(&mut self) {
        if let Some(reader) = &mut self.reader {
            reader.abort();
            let _ = reader.await;
        }
        self.reader = None;
    }

    /// Makes this socket look `age` old, which a test cannot wait for.
    #[cfg(test)]
    pub(crate) fn age_for_test(&mut self, age: std::time::Duration) {
        self.opened_at = std::time::Instant::now() - age;
    }

    #[cfg(test)]
    pub(crate) fn checkpoint_at(&self) -> Option<std::time::Instant> {
        locked(&self.checkpoint).at
    }

    #[cfg(test)]
    pub(crate) fn resumption_handle(&self) -> Option<String> {
        locked(&self.checkpoint).handle.clone()
    }

    #[cfg(test)]
    pub(crate) fn inspect_reader_for_test(&self) -> Option<LiveReaderInspection> {
        self.reader.as_ref().map(|reader| LiveReaderInspection {
            task: reader.abort_handle(),
            usage: Arc::clone(&self.usage),
        })
    }

    #[cfg(test)]
    pub(crate) fn writer_for_test(
        &mut self,
    ) -> &mut SplitSink<WebSocketStream<MaybeTlsStream<TcpStream>>, Message> {
        self.writer
            .as_mut()
            .expect("the test owns a connected writer")
    }

    /// The channel pressure of this socket, once: a socket let go reports it
    /// at its replacement or at the end of the interview, whichever comes
    /// first, and a retired placeholder never does.
    pub(crate) fn take_pressure(&mut self) -> Option<SocketPressure> {
        self.pressure.take_report()
    }

    #[cfg(test)]
    pub(crate) fn pressure_for_test(&self) -> SocketPressure {
        self.pressure.peek()
    }
}

#[cfg(test)]
#[path = "../../tests/unit/gemini/lifecycle.rs"]
mod tests;
