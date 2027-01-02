use crate::test_isolation as isolation;

use super::*;
use crate::livekit::streams::{INGRESS_AGE, INGRESS_BYTES, INGRESS_FRAMES};
use crate::livekit::tests::startup::room_context;
use crate::livekit::tests::{
    fake_recording_socket, hold_turn, live_listener as listener, test_output_audio,
};
use ::livekit::webrtc::audio_frame::AudioFrame;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

fn isolated(name: &str) -> bool {
    isolated_checked(name, |_| {})
}

fn isolated_checked(name: &str, check: impl FnOnce(&std::process::Output)) -> bool {
    isolated_checked_with_loopback(name, false, check)
}

fn isolated_checked_with_loopback(
    name: &str,
    loopback_http: bool,
    check: impl FnOnce(&std::process::Output),
) -> bool {
    let name = format!("livekit::startup::recovery::tests::{name}");
    isolation::isolated_checked(&name, "CODETRIAL_RECOVERY_TEST", loopback_http, check)
}

#[test]
fn isolation_rejects_a_name_that_selects_no_test() {
    let failure = std::panic::catch_unwind(|| isolated("deliberately_missing_recovery_test"))
        .expect_err("a successful zero-test child must not qualify a recovery regression");
    let message = failure
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| failure.downcast_ref::<&str>().copied())
        .expect("the isolation guard must explain the rejected test count");
    assert!(
        message.contains("isolated child must execute exactly one passing test"),
        "an unrelated child failure is not a test-count regression: {message}"
    );
}

struct Rig {
    config: AgentConfig,
    keys: Arc<GeminiKeys>,
    turn: TurnState,
    gemini: GeminiLiveSession,
    old: Option<tokio::task::JoinHandle<Vec<serde_json::Value>>>,
    expected_old_messages: usize,
    prefix: bool,
    speech: Option<session::SpeechHandoff>,
    output: OutputAudio,
    _frames: mpsc::Receiver<QueuedOutputFrame>,
    board: Board,
    media: CandidateMedia,
    room: RoomLink,
    recorder: Arc<room_link::Recorder>,
    loops: RoomLoop,
    events: tokio::sync::Mutex<RoomEventReader>,
    tx: mpsc::UnboundedSender<Packet>,
    _room_sender: mpsc::UnboundedSender<RoomEvent>,
    terminal: mpsc::UnboundedReceiver<Terminal>,
    endpoint: String,
}

impl Rig {
    async fn new(endpoint: String) -> Self {
        Self::with_old_usage(endpoint, None).await
    }

    async fn with_old_usage(endpoint: String, old_usage: Option<u64>) -> Self {
        Self::with_old_checkpoint(endpoint, old_usage, false).await
    }

    async fn with_old_checkpoint(
        endpoint: String,
        old_usage: Option<u64>,
        checkpoint: bool,
    ) -> Self {
        Self::with_old_resumption(
            endpoint,
            old_usage,
            checkpoint
                .then(|| serde_json::json!({"resumable": true, "newHandle": "matrix-checkpoint"})),
        )
        .await
    }

    async fn with_old_resumption(
        endpoint: String,
        old_usage: Option<u64>,
        update: Option<serde_json::Value>,
    ) -> Self {
        let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "sequence-test-key");
        let keys = Arc::new(GeminiKeys::from_config(&config));
        let (old_listener, old_endpoint) = listener().await;
        let old = tokio::spawn(async move {
            let mut socket = crate::livekit::tests::accept_live(&old_listener).await;
            if let Some(prompt) = old_usage {
                let mut observation = serde_json::json!({
                    "usageMetadata": {"promptTokenCount": prompt}
                });
                if let Some(update) = &update {
                    observation["sessionResumptionUpdate"] = update.clone();
                }
                socket
                    .send(Message::Text(observation.to_string().into()))
                    .await
                    .unwrap();
            }
            let mut messages = Vec::new();
            drain_peer(&mut socket, &mut messages).await;
            messages
        });
        let boot = crate::runtime::bootstrap(&config, "recovery-test", Some("two-sum"), 45);
        let gemini = crate::livekit::tests::fixture_session_at(&old_endpoint, &keys, &boot, None)
            .await
            .unwrap();
        let (output, frames) = test_output_audio();
        let (room, recorder) = room_link::RoomLink::recording("recovery-test");
        let (room_sender, events) = mpsc::unbounded_channel();
        let (tx, inputs) = mpsc::unbounded_channel();
        let (probe, terminal) = mpsc::unbounded_channel();
        Self {
            config,
            keys,
            turn: hold_turn(RuntimeState::default()),
            gemini,
            old: Some(old),
            expected_old_messages: 0,
            prefix: false,
            speech: None,
            output,
            _frames: frames,
            board: Board::new(),
            media: CandidateMedia::new(),
            room,
            recorder,
            loops: RoomLoop {
                recovery_terminal: Some(probe),
                recovery_inputs: Some(inputs),
                ..crate::livekit::tests::startup::room_loop(0)
            },
            events: tokio::sync::Mutex::new(events.into()),
            tx,
            _room_sender: room_sender,
            terminal,
            endpoint,
        }
    }

    async fn run(&mut self) -> ControlFlow<()> {
        self.run_within(Duration::from_secs(10)).await
    }

    async fn run_within(&mut self, bound: Duration) -> ControlFlow<()> {
        tokio::time::timeout(bound, self.run_result())
            .await
            .expect("the real room recovery must be bounded in the test")
            .unwrap()
    }

    /// Lends `step` this rig's room, turn and loop the way the room task does.
    async fn on_room<T>(
        &mut self,
        step: impl AsyncFnOnce(
            &RoomLink,
            &mut GeminiEventContext<'_>,
            &mut RoomLoop,
            InterviewContext<'_>,
        ) -> T,
    ) -> T {
        let boot = crate::runtime::bootstrap(&self.config, self.room.name(), Some("two-sum"), 45);
        let interview = InterviewContext {
            live_endpoint: Some(&self.endpoint),
            ..crate::livekit::tests::fixture_interview(
                &self.config,
                &self.keys,
                &boot,
                &self.events,
                Instant::now(),
            )
        };
        let mut context = room_context!(self);
        step(&self.room, &mut context, &mut self.loops, interview).await
    }

    /// Runs `step` on a recovery driver that owns this rig's room and turn.
    async fn drive<T>(&mut self, step: impl AsyncFnOnce(&mut Driver<'_, '_, '_>) -> T) -> T {
        self.on_room(async |room, context, loops, interview| {
            step(&mut Driver::new(room, context, loops, interview)).await
        })
        .await
    }

    async fn run_result(&mut self) -> Result<ControlFlow<()>, Error> {
        let prefix = self.prefix;
        let speech = self.speech.take();
        self.on_room(async |room, context, loops, interview| {
            if speech.is_some() {
                replace_gemini_session(room, context, interview, loops, Trigger::GoAway, speech)
                    .await
            } else if prefix {
                spend_deferred_restart(room, context, loops, interview, "test").await
            } else {
                on_gemini_event(room, context, None, loops, interview).await
            }
        })
        .await
    }

    /// Sends a Thinking change while the write named `phase` is held.
    fn think_at_write(&mut self, phase: &'static str, thinking: bool) {
        let entered = Arc::new(tokio::sync::Notify::new());
        let open = Arc::new(tokio::sync::Notify::new());
        self.loops.recovery_writes.push_back(WriteBarrier {
            phase,
            entered: Arc::clone(&entered),
            release: Arc::clone(&open),
        });
        let tx = self.tx.clone();
        tokio::spawn(async move {
            entered.notified().await;
            control(
                &tx,
                serde_json::json!({"type":"thinking", "thinking":thinking}),
            );
            open.notify_one();
        });
    }

    async fn next_input(&mut self) -> CandidateInput {
        let streams = &mut self.turn.streams;
        next_candidate_input(&mut streams.audio, &mut streams.recovery_audio).await
    }

    async fn take_input(&mut self, input: CandidateInput) {
        let mut context = room_context!(self);
        on_candidate_input(&mut context, input, 1500).await;
    }

    /// Joins the old socket's peer and returns every frame it received.
    async fn old_frames(&mut self) -> Vec<serde_json::Value> {
        self.gemini.shutdown().await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), self.old.take().unwrap())
            .await
            .unwrap()
            .unwrap()
    }

    async fn finish(mut self) {
        let frames = self.old_frames().await;
        assert_eq!(frames.len(), self.expected_old_messages);
    }
}

fn control(tx: &mpsc::UnboundedSender<Packet>, payload: serde_json::Value) {
    tx.send(Packet {
        payload: serde_json::to_vec(&payload).unwrap(),
        topic: Some(TOPIC_CONTROL.into()),
        sender: Some("candidate".into()),
    })
    .unwrap();
}

/// A port whose accepted sockets take in little, so a peer that stops reading
/// blocks the writer.
fn narrow_listener() -> (tokio::net::TcpListener, String) {
    let listener = tokio::net::TcpSocket::new_v4().unwrap();
    listener.set_recv_buffer_size(1024).unwrap();
    listener.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let listener = listener.listen(1).unwrap();
    let endpoint = format!("ws://{}/", listener.local_addr().unwrap());
    (listener, endpoint)
}

/// Fills the socket to a peer that is not reading until a write blocks.
async fn stall_writer(gemini: &mut GeminiLiveSession) {
    for _ in 0..64 {
        let write = gemini
            .writer_for_test()
            .send(Message::Binary(vec![0; 256 * 1024].into()));
        if tokio::time::timeout(Duration::from_millis(30), write)
            .await
            .is_err()
        {
            return;
        }
    }
    panic!("the fixture must establish real writer backpressure");
}

/// Accepts a fresh socket opened with these instructions and this checkpoint,
/// answers its setup, and reports one usage sample.
async fn accept_briefed(
    socket: tokio::net::TcpStream,
    instructions: &str,
    checkpoint: Option<&str>,
) -> tokio_tungstenite::WebSocketStream<tokio::net::TcpStream> {
    let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
    let setup = socket.next().await.unwrap().unwrap();
    let setup: serde_json::Value = serde_json::from_str(setup.to_text().unwrap()).unwrap();
    let setup = &setup["setup"];
    assert_eq!(setup["systemInstruction"]["parts"][0]["text"], instructions);
    assert_eq!(
        setup["sessionResumption"]["handle"],
        serde_json::json!(checkpoint)
    );
    for answer in [
        r#"{"setupComplete":{}}"#,
        r#"{"usageMetadata":{"promptTokenCount":29}}"#,
    ] {
        socket.send(Message::Text(answer.into())).await.unwrap();
    }
    socket
}

/// Collects what the driver sends until it closes or drops the socket.
async fn drain_peer(
    socket: &mut tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    messages: &mut Vec<serde_json::Value>,
) {
    use tokio_tungstenite::tungstenite::{Error as WsError, error::ProtocolError};
    while let Some(frame) = socket.next().await {
        match frame {
            Ok(frame) if frame.is_close() => break,
            Ok(frame) => messages.push(serde_json::from_str(frame.to_text().unwrap()).unwrap()),
            Err(WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake)) => break,
            Err(WsError::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::UnexpectedEof
                ) =>
            {
                break;
            }
            Err(error) => panic!("unexpected peer error: {error}"),
        }
    }
}

/// Reads a stalled transport until the driver releases it, for the bytes it
/// carried.
async fn drained_tcp(mut socket: tokio::net::TcpStream) -> usize {
    use tokio::io::AsyncReadExt;
    let mut bytes = [0; 65536];
    let mut received = 0;
    loop {
        match socket.read(&mut bytes).await {
            Ok(0) => return received,
            Ok(count) => received += count,
            Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => return received,
            other => panic!("a retired socket must release its transport: {other:?}"),
        }
    }
}

/// The lines a child process logged for `event`.
fn log_lines<'a>(log: &'a str, event: &str) -> Vec<&'a str> {
    log.lines().filter(|line| line.starts_with(event)).collect()
}

/// One `live_turn_usage` line, field by field.
fn assert_usage(line: &str, socket: u64, cause: &str, prompt: u64, event: u64) {
    for field in [
        format!("socket={socket}"),
        format!("cause={cause}"),
        format!("prompt_tokens={prompt}"),
        format!("usage_event={event}"),
    ] {
        assert!(has_field(line, &field), "{line}");
    }
}

async fn closed_tcp(mut socket: tokio::net::TcpStream) {
    use tokio::io::AsyncReadExt;
    let mut byte = [0];
    match socket.read(&mut byte).await {
        Ok(0) => {}
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {}
        other => panic!("cancelled socket still carried bytes: {other:?}"),
    }
}

#[tokio::test]
async fn an_end_control_cancels_a_pending_connect_without_releasing_the_peer() {
    if isolated("an_end_control_cancels_a_pending_connect_without_releasing_the_peer") {
        return;
    }
    let (listener, endpoint) = listener().await;
    let mut rig = Rig::new(endpoint).await;
    let tx = rig.tx.clone();
    let (ready, entered) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        use tokio::io::AsyncReadExt;
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            assert!(request.len() < 4096);
            request.push(socket.read_u8().await.unwrap());
        }
        ready.send(()).unwrap();
        closed_tcp(socket).await;
    });
    let stimulus = async {
        entered.await.unwrap();
        control(
            &tx,
            serde_json::json!({"type":"end_interview", "reason":"user"}),
        );
    };
    let (flow, ()) = tokio::join!(rig.run(), stimulus);
    assert!(flow.is_break());
    assert!(matches!(
        rig.terminal.try_recv().unwrap(),
        Terminal::End { .. }
    ));
    assert_eq!(rig.loops.restarts, 1);
    assert_eq!(rig.turn.activity.live_socket, 1);
    assert_eq!(rig.turn.state.evidence_ledger.metrics.live_setup_count, 0);
    server.await.unwrap();
    rig.finish().await;
}

include!("recovery_parts/entry_cancellation_and_driver_decisions.rs");
include!("recovery_parts/terminal_matrices.rs");
include!("recovery_parts/retry_and_room_waits.rs");
include!("recovery_parts/write_sites_and_replacement_classification.rs");
include!("recovery_parts/tool_work_and_final_sends.rs");
include!("recovery_parts/episode_logs_and_queued_frames.rs");
include!("recovery_parts/ingress_stamping_and_wire_order.rs");

// Declared before running. A prompt is owed with its latency trace open, and a
// tool call is consumed on the live socket before the rotation. The call is
// output, so the prompt itself is answered: the hand-over debt reads
// `prompt=none tool=true generating=true` and the owed text is not replayed.
// The reply is still owed through the continuation, so the replacement keeps
// the trace: `obligation` is the open trace's number (1) and its origin stays
// `prompt`, not `none`/`provider_event`, and the replacement asks once.
#[tokio::test(flavor = "current_thread")]
async fn a_tool_call_consumed_while_a_prompt_is_owed_keeps_the_original_obligation() {
    let name = "a_tool_call_consumed_while_a_prompt_is_owed_keeps_the_original_obligation";
    if isolated_checked(name, |output| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let start = stderr
            .lines()
            .find(|line| line.starts_with("replacement start: "))
            .map(line_fields)
            .expect("start line");
        assert_eq!(start["obligation"], "1", "{stderr}");
        assert_eq!(start["obligation_origin"], "prompt", "{stderr}");
        let installed = stderr
            .lines()
            .find(|line| line.starts_with("replacement: "))
            .expect("replacement line");
        assert!(
            installed.contains("owed=true (candidate=false prompt=none tool=true generating=true)"),
            "{installed}"
        );
        assert!(installed.contains("obligation=1"), "{installed}");
    }) {
        return;
    }
    let checkpoint = serde_json::json!({"resumable": true, "newHandle": "tool-owed-handle"});
    let (fresh, endpoint) = listener().await;
    let mut rig =
        Rig::with_old_resumption("ws://127.0.0.1:9/".into(), Some(11), Some(checkpoint)).await;
    rig.endpoint = endpoint;
    let old_reader = rig.gemini.inspect_reader_for_test().unwrap();
    wait_for_received_usage(&old_reader).await;
    rig.turn.probes.latency.anchor(Instant::now());
    rig.receive_trail_step(TrailStep::Prompt).await;
    assert!(rig.turn.activity.owes_prompt());
    rig.receive_tool_call("call-1").await;
    assert!(!rig.turn.activity.owes_prompt(), "the call answered it");
    assert!(rig.turn.activity.socket.tool_response_outstanding);
    rig.turn.state.last_test_run = Some(serde_json::json!({"passed": 1, "total": 3}));
    let server = tokio::spawn(recording_fresh_gemini(fresh, vec![FreshStep::Ready]));
    assert!(rig.run().await.is_continue());
    assert!(!rig.turn.state.test_run_untold(), "the briefing told it");
    let _ = rig.old_frames().await;
    let seen = server.await.unwrap();
    assert_eq!(seen.len(), 1);
    let turns = briefing_turns(&seen[0].1);
    assert_eq!(turns.iter().filter(|asked| **asked).count(), 1, "{turns:?}");
    let told = seen[0].1.iter().filter(|frame| {
        let text = frame.to_string();
        text.contains("1/3 cases passed")
    });
    assert_eq!(told.count(), 1, "{:?}", seen[0].1);
}

// The credentialed real-room fixture and its offline pieces.
#[cfg(unix)]
#[path = "recovery_live.rs"]
mod live;

// Microphone dequeue gap accounting in the room loop.
//
// Declared before running: the recovery driver's audio arm counts the frames it
// takes from the SDK queue, so a loop that was away for 300 ms between two
// frames measures about 300 ms; a stream that ended, and a stream attached
// later, are not gaps however long they were apart; a buffered frame replayed
// from the ingress is not a dequeue.

#[tokio::test]
async fn the_recovery_drivers_audio_arm_measures_the_gap_between_dequeues() {
    if isolated("the_recovery_drivers_audio_arm_measures_the_gap_between_dequeues") {
        return;
    }
    use ::livekit::webrtc::audio_source::AudioSourceOptions;
    use ::livekit::webrtc::audio_source::native::NativeAudioSource;
    let mut rig = Rig::new("ws://127.0.0.1:9/".into()).await;
    let source = NativeAudioSource::new(AudioSourceOptions::default(), 16_000, 1, 0);
    let track = ::livekit::prelude::LocalAudioTrack::create_audio_track(
        "driver-gap",
        ::livekit::prelude::RtcAudioSource::Native(source.clone()),
    );
    rig.turn.streams.audio = Some(crate::livekit::media::candidate_audio_stream(
        track.rtc_track(),
    ));
    let drain = async |driver: &mut Driver<'_, '_, '_>| {
        let queued = tokio::time::sleep(Duration::from_millis(40));
        driver.wait(queued).await.unwrap();
        assert_eq!(driver.ingress.frames.len(), 1);
        driver.context.probes.latency.mic_gaps().fields()
    };
    source.capture_frame(&numbered_frame(7, 160)).await.unwrap();
    let fields = rig.drive(drain).await;
    // Only one frame so far: nothing is measured.
    assert!(fields.contains("mic_gap_max_ms=none"), "{fields}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    source.capture_frame(&numbered_frame(7, 160)).await.unwrap();
    let fields = rig.drive(drain).await;
    let max: u64 = fields
        .split_whitespace()
        .find_map(|t| t.strip_prefix("mic_gap_max_ms="))
        .unwrap()
        .parse()
        .unwrap();
    assert!((300..1000).contains(&max), "{fields}");
    assert!(fields.contains("mic_gap_over_1s=0"), "{fields}");
    rig.finish().await;
}

#[test]
fn a_stream_end_or_a_new_stream_breaks_the_gap_and_replayed_frames_are_not_dequeues() {
    let mut media = crate::livekit::media::CandidateMedia::new();
    let mut latency = crate::livekit::latency::ReplyLatency::default();
    let start = Instant::now();
    let at = |ms: u64| start + Duration::from_millis(ms);
    media.note_mic_dequeue(&mut latency, true, at(0));
    media.note_mic_dequeue(&mut latency, true, at(20));
    let measured = latency.mic_gaps().fields();
    assert!(measured.contains("mic_gap_max_ms=20 "), "{measured}");
    // The stream ended; a minute later a new one began and delivered.
    media.note_mic_dequeue(&mut latency, false, at(30));
    media.note_mic_dequeue(&mut latency, true, at(60_000));
    assert_eq!(
        latency.mic_gaps().fields(),
        measured,
        "no gap across the end"
    );
    // A new stream attached with no end seen in between.
    media.note_mic_dequeue(&mut latency, true, at(60_010));
    media.begin_mic_stream();
    media.note_mic_dequeue(&mut latency, true, at(120_000));
    media.note_mic_dequeue(&mut latency, true, at(120_010));
    let after = latency.mic_gaps().fields();
    assert!(after.contains("mic_gap_max_ms=20 "), "{after}");
    assert!(after.contains("mic_gap_over_1s=0 "), "{after}");
}

include!("recovery_parts/report_generation_cardinality.rs");

include!("recovery_parts/acquisition_tool_sends.rs");
