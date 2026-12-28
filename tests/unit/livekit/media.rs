//! The `tests` module of `src/livekit/media.rs`, which declares this file by
//! path.
//! Everything here reaches into `src/livekit/media.rs` through `super`, so it
//! is a unit
//! test and not an integration test: private items are in scope.

use super::*;
use crate::config::load_from_pairs;
use crate::livekit::GEMINI_OUTPUT_AUDIO_SAMPLE_RATE;
use crate::livekit::streams::{INGRESS_AGE, INGRESS_BYTES, INGRESS_FRAMES};
use crate::livekit::tests::test_output_audio;
use ::livekit::webrtc::video_frame::{I420Buffer, VideoBuffer, VideoFrame, VideoRotation};

/// A sink that records instead of dialling Gemini, and can be told to fail.
#[derive(Default)]
struct RecordingSink {
    sent: Vec<Vec<u8>>,
    fail: bool,
}

impl AudioSink for RecordingSink {
    async fn send_pcm_16khz(
        &mut self,
        bytes: &[u8],
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.fail {
            return Err("the socket is gone".into());
        }
        self.sent.push(bytes.to_vec());
        Ok(())
    }
}

fn frame_of(samples: usize) -> AudioFrame<'static> {
    AudioFrame {
        data: vec![0i16; samples].into(),
        sample_rate: 16_000,
        num_channels: 1,
        samples_per_channel: samples as u32,
    }
}

#[tokio::test]
async fn candidate_audio_retains_frames_while_the_room_reconnects() {
    let source = NativeAudioSource::new(
        AudioSourceOptions::default(),
        u32::try_from(GEMINI_AUDIO_SAMPLE_RATE).unwrap(),
        u32::try_from(GEMINI_AUDIO_CHANNELS).unwrap(),
        0,
    );
    let track = LocalAudioTrack::create_audio_track(
        "reconnect-buffer",
        RtcAudioSource::Native(source.clone()),
    );
    let mut stream = candidate_audio_stream(track.rtc_track());
    for marker in 1..=60 {
        let mut frame = frame_of(160);
        frame.data.to_mut().fill(marker);
        source.capture_frame(&frame).await.unwrap();
    }
    for marker in 1..=60 {
        let frame = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .expect("buffered audio frame missing")
            .unwrap();
        assert!(frame.data.iter().all(|sample| *sample == marker));
    }
}

/// The agent publishes its voice as a microphone track.
///
/// Left to the default the track has no source, and a client looking for
/// who is speaking does not find it: the browser subscribes by source.
#[test]
fn the_agent_voice_is_published_as_a_microphone() {
    assert_eq!(agent_voice_track_options().source, TrackSource::Microphone);
}

/// Playout is over on the deadline, not after it.
///
/// The room loop arms a timer on this and asks again when it fires, so a
/// deadline that still counts as playing at the instant it is reached
/// re-arms the timer for zero and spins.
#[test]
fn playout_ends_on_its_deadline() {
    let (mut output_audio, _frames) = test_output_audio();
    output_audio.playout_deadline = Instant::now() + Duration::from_secs(1);
    let deadline = output_audio.playout_deadline;
    assert!(output_audio.playing_at(deadline - Duration::from_nanos(1)));
    assert!(
        !output_audio.playing_at(deadline),
        "the deadline is the end of it"
    );
    assert!(!output_audio.playing_at(deadline + Duration::from_millis(1)));
}

/// A partial frame still waits for enough samples, and an ended track flushes
/// its remaining samples exactly once.
#[tokio::test]
async fn audio_is_buffered_to_a_threshold_and_the_tail_still_goes() {
    let mut media = CandidateMedia::new();
    let mut sink = RecordingSink::default();
    pump_audio(&mut media, &mut sink, Some(frame_of(80)))
        .await
        .unwrap();
    assert!(sink.sent.is_empty());
    assert_eq!(media.uplink.bytes.len(), 160);
    pump_audio(&mut media, &mut sink, Some(frame_of(80)))
        .await
        .unwrap();
    assert_eq!(sink.sent.len(), 1);
    assert_eq!(sink.sent[0].len(), 320);
    assert!(media.uplink.bytes.is_empty());

    pump_audio(&mut media, &mut sink, Some(frame_of(80)))
        .await
        .unwrap();
    pump_audio(&mut media, &mut sink, None).await.unwrap();
    assert_eq!(sink.sent.len(), 2);
    assert_eq!(sink.sent[1].len(), 160);
    pump_audio(&mut media, &mut sink, None).await.unwrap();
    assert_eq!(sink.sent.len(), 2);
}

/// Playout is cut into ten-millisecond frames and the remainder waits.
///
/// A partial frame handed to the audio source is a click, and a dropped
/// one is a gap, so what is left over has to survive until the next
/// packet arrives rather than being padded or discarded.
#[test]
fn pcm_is_framed_at_ten_milliseconds_and_the_remainder_waits() {
    // Stereo on purpose: at one channel a frame size computed by dividing by
    // the channel count instead of multiplying comes out the same.
    const RATE: u32 = 24_000;
    const CHANNELS: u32 = 2;
    let frame_bytes = (RATE / 100 * CHANNELS) as usize * 2;
    assert_eq!(frame_bytes, 960);

    let mut pending = Vec::new();
    let frames = take_pcm16_frames(&vec![7u8; frame_bytes + 480], RATE, CHANNELS, &mut pending);
    assert_eq!(frames.len(), 1, "one whole frame, not the half behind it");
    assert_eq!(frames[0].len(), frame_bytes / 2, "samples, not bytes");
    assert_eq!(pending.len(), 480, "the half frame is held, not padded out");

    // The held half joins what comes next instead of being dropped.
    let frames = take_pcm16_frames(&vec![7u8; 480], RATE, CHANNELS, &mut pending);
    assert_eq!(frames.len(), 1, "the two halves make one frame");
    assert!(pending.is_empty());

    // Nothing whole yet is nothing to play, and it is all still held.
    let frames = take_pcm16_frames(&[7u8; 16], RATE, CHANNELS, &mut pending);
    assert!(frames.is_empty());
    assert_eq!(pending.len(), 16);
}

/// A dead socket is reported rather than swallowed. The room loop logs it
/// and keeps going, which is only right because this says it went wrong.
#[tokio::test]
async fn a_failed_flush_is_an_error_the_caller_can_see() {
    let mut media = CandidateMedia::new();
    let mut sink = RecordingSink {
        fail: true,
        ..RecordingSink::default()
    };
    media.uplink.bytes.extend_from_slice(&[1, 2, 3, 4]);
    assert!(
        pump_audio(&mut media, &mut sink, None).await.is_err(),
        "a flush that never reached Gemini is not a success"
    );
}

/// A flush that errored may still have reached the provider, so its bytes are
/// marked unconfirmed and kept; one with nothing to send marks nothing.
#[tokio::test]
async fn a_failed_flush_marks_the_bytes_it_may_have_sent_as_unconfirmed() {
    let mut sink = RecordingSink {
        fail: true,
        ..RecordingSink::default()
    };
    let mut media = CandidateMedia::new();
    media.uplink.bytes.extend_from_slice(&[1, 2]);
    assert!(media.flush_audio(&mut sink).await.is_err());
    assert!(media.uplink.unconfirmed);
    assert_eq!(media.uplink.bytes, [1, 2]);

    let mut empty = CandidateMedia::new();
    assert!(empty.flush_audio(&mut sink).await.is_ok());
    assert!(!empty.uplink.unconfirmed);
}

/// Bytes a socket refused with an error are still held, and a later flush on
/// another sink sends them. This pins the retention after a reported failure,
/// not delivery of everything said during a gap, and nothing about a write the
/// provider may have received before the error.
#[tokio::test]
async fn a_refused_flush_keeps_its_bytes_for_the_replacement_socket() {
    let mut media = CandidateMedia::new();
    let mut dead = RecordingSink {
        fail: true,
        ..RecordingSink::default()
    };
    media.uplink.bytes.extend_from_slice(&[1, 2, 3, 4]);
    assert!(pump_audio(&mut media, &mut dead, None).await.is_err());
    assert_eq!(media.uplink.bytes, [1, 2, 3, 4]);

    let mut replacement = RecordingSink::default();
    media.flush_audio(&mut replacement).await.unwrap();
    assert_eq!(replacement.sent, [vec![1, 2, 3, 4]]);
    assert!(media.uplink.bytes.is_empty());
}

/// An ended audio track is let go of even when the final flush fails.
///
/// The flush writes to Gemini, which is exactly what is broken when a
/// session dies mid-interview, and the room loop logs that failure and
/// keeps going. Releasing only on the success path left the ended stream
/// in place, and both `select!` arms are guarded on the stream being
/// present, so the arm re-fired forever. Read here as source because
/// failing a real flush needs a live websocket, while the ordering is the
/// whole of the bug.
#[test]
fn an_ended_audio_track_is_released_even_when_the_flush_fails() {
    let loop_source = include_str!("../../../src/livekit.rs");
    let arm = loop_source
        .split("async fn on_candidate_input(")
        .nth(1)
        .expect("the room loop still has a shared audio handler");
    let pump = arm.find("pump_audio").expect("the arm still pumps audio");
    let release = arm
        .find("release_if_ended(&mut context.streams.audio")
        .expect("the arm must let go of an ended audio stream itself");
    assert!(
        release > pump,
        "releasing inside pump_audio skips the error path, which is the one that repeats"
    );

    // Ordering alone would still hold if the release were made conditional on
    // the write succeeding, which is the original bug written a second way.
    // Nothing may stand between the pump and the release.
    let between = &arm[pump..release];
    for guard in ["is_ok", "if let Ok", "match ", "?;"] {
        assert!(
            !between.contains(guard),
            "the release must not be reachable only when the write succeeded: found {guard}"
        );
    }

    // And it has to sit at the arm's own level rather than inside the branch
    // that handles a failed write: every brace opened since the statement that
    // pumps is closed again before the release is reached.
    let statement = arm[..pump]
        .rfind('\n')
        .expect("the pump has a line of its own");
    let depth = arm[statement..release]
        .chars()
        .fold(0i32, |depth, c| match c {
            '{' => depth + 1,
            '}' => depth - 1,
            _ => depth,
        });
    assert_eq!(
        depth, 0,
        "the release is nested in a branch, so some path through the arm keeps an ended stream"
    );
    let pump_audio_source = include_str!("../../../src/livekit/media.rs")
        .split("pub(super) async fn pump_audio")
        .nth(1)
        .and_then(|rest| rest.split("\npub(super)").next())
        .expect("pump_audio is still defined here");
    assert!(
        !pump_audio_source.contains("media.audio = None"),
        "releasing here too would put the rule back in the place that skips the error path"
    );
}

/// Both `select!` arms in the room loop are guarded on the stream still
/// being present. An ended stream yields `None` the instant it is polled,
/// so leaving it in place re-arms the arm forever: the loop spins instead of
/// waiting. A camera taken by another application is exactly how a track
/// ends mid-interview.
#[test]
fn a_track_that_ends_is_let_go_of() {
    // A stand-in for the stream, because a real one needs a real track. What is
    // under test is the rule, and the rule is what was missing.
    let mut stream = Some("camera");
    release_if_ended(&mut stream, false);
    assert_eq!(stream, Some("camera"), "a live track is still wanted");
    release_if_ended(&mut stream, true);
    assert!(
        stream.is_none(),
        "an ended track re-arms the select arm forever"
    );
}

/// An unpublished microphone is gone whether or not its last samples could be
/// written. The write fails exactly when the socket has died, and a stream kept
/// then stays attached to nothing until the candidate publishes again.
#[tokio::test]
async fn an_unpublished_microphone_is_released_when_its_last_write_fails() {
    for fail in [false, true] {
        let mut sink = RecordingSink {
            fail,
            ..Default::default()
        };
        let mut media = CandidateMedia::new();
        media.uplink.push(&frame_of(160));
        let mut stream = Some("microphone");
        let ended = end_mic_stream(&mut stream, &mut sink, &mut media).await;
        assert_eq!(ended.is_err(), fail, "a failed write is still reported");
        assert_eq!(sink.sent.len(), usize::from(!fail));
        assert_eq!(stream, None, "write failed: {fail}");
    }
}

#[test]
fn jpeg_frame_geometry_rejects_overflowing_and_empty_frames() {
    assert_eq!(
        jpeg_frame_geometry(640, 480),
        Some((640, 480, 640 * 480 * 4))
    );
    // 4K fits, which is past any camera a candidate is interviewing on.
    assert_eq!(
        jpeg_frame_geometry(3840, 2160),
        Some((3840, 2160, 3840 * 2160 * 4))
    );

    // A quarter of a gigabyte for one frame, off a header this process does not
    // control, and the buffer is allocated before anything is encoded.
    assert_eq!(jpeg_frame_geometry(8192, 8192), None);

    // Would wrap a u32 multiply and under-allocate the buffer `to_argb` writes
    // into.
    assert_eq!(jpeg_frame_geometry(u32::MAX, 4), None);
    assert_eq!(jpeg_frame_geometry(0, 480), None);

    // Clears the byte budget and still has no representable JPEG side.
    assert_eq!(jpeg_frame_geometry(100_000, 1), None);

    // The budget itself, in both directions.
    assert_eq!(
        jpeg_frame_geometry(4096, 4096),
        Some((4096, 4096, 64 << 20))
    );
    assert_eq!(jpeg_frame_geometry(4097, 4096), None);

    // The exact boundary, in both directions, because 65535 is the largest side
    // a JPEG SOF can carry and off-by-one here is a silent truncation.
    assert_eq!(
        jpeg_frame_geometry(65_535, 1),
        Some((65_535, 1, 65_535 * 4))
    );
    assert_eq!(jpeg_frame_geometry(65_536, 1), None);
    assert_eq!(jpeg_frame_geometry(1, 65_536), None);
}

#[test]
fn candidate_video_frames_are_opt_in_for_gemini() {
    let default_config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "google-key");
    let enabled_config = load_from_pairs([
        ("LIVEKIT_URL", "wss://example.livekit.cloud"),
        ("LIVEKIT_API_KEY", "devkey"),
        ("LIVEKIT_API_SECRET", "devsecret"),
        ("GOOGLE_API_KEY", "google-key"),
        ("CODETRIAL_GEMINI_CANDIDATE_VIDEO_ENABLED", "true"),
    ])
    .unwrap();

    assert!(
        !candidate_video_frames_go_to_gemini(
            Some("candidate-fixed"),
            "candidate-fixed",
            default_config.gemini_candidate_video_enabled,
        ),
        "default integrity mode must not forward candidate video frames server-side"
    );
    assert!(candidate_video_frames_go_to_gemini(
        Some("candidate-fixed"),
        "candidate-fixed",
        enabled_config.gemini_candidate_video_enabled,
    ));
    assert!(!candidate_video_frames_go_to_gemini(
        Some("candidate-other"),
        "candidate-fixed",
        enabled_config.gemini_candidate_video_enabled,
    ));
}

#[test]
fn audio_sample_rate_reads_pcm_mime_rate() {
    assert_eq!(
        audio_sample_rate("audio/pcm;rate=24000", 16_000),
        Some(24_000)
    );
    assert_eq!(audio_sample_rate("audio/pcm", 24_000), Some(24_000));
    assert_eq!(audio_sample_rate("audio/webm", 24_000), None);
}

#[test]
fn only_frames_louder_than_room_noise_count_as_voice() {
    assert!(!pcm16_has_voice(&[]));
    assert!(!pcm16_has_voice(&[0; 480]));
    // A quiet room hovers about a hundred units either side of zero.
    assert!(!pcm16_has_voice(&[100, -100].repeat(240)));
    assert!(pcm16_has_voice(&[4_000, -4_000].repeat(240)));
    // Soft speech at -36 dBFS is still speech.
    assert!(pcm16_has_voice(&[500, -500].repeat(240)));
    // The threshold itself is not.
    assert!(!pcm16_has_voice(&[316, -316].repeat(240)));
    assert!(pcm16_has_voice(&[317, -317].repeat(240)));
    // And the room reads a whole frame the same way.
    let loud = AudioFrame {
        data: [4_000i16, -4_000].repeat(240).into(),
        ..frame_of(480)
    };
    assert!(frame_has_voice(&loud));
    assert!(!frame_has_voice(&frame_of(480)));
}

#[test]
fn video_frame_throttle_sends_one_frame_in_five_seconds() {
    assert!(!should_send_video_frame(
        Duration::from_millis(4_999),
        true,
        true
    ));
    assert!(should_send_video_frame(Duration::from_secs(5), true, true));
}

/// Outside speech a socket gets one presence frame and no more; speech opens
/// the camera again at the same interval.
#[test]
fn video_frames_outside_speech_stop_after_the_presence_frame() {
    let due = Duration::from_secs(5);
    assert!(should_send_video_frame(due, false, false));
    assert!(!should_send_video_frame(due, false, true));
    assert!(should_send_video_frame(due, true, true));
    assert!(!should_send_video_frame(
        Duration::from_secs(4),
        false,
        false
    ));
}

// Moved here from `livekit.rs`, where they tested these functions from the room
// loop's test module. `pcm16_bytes`, `OutputAudio`, `take_pcm16_frames` and the
// JPEG encoder all live in this file, so the tests that pin them were reaching
// across a module boundary to do it, and a reader of this file saw untested
// code that was in fact covered next door.

#[test]
fn pcm16_bytes_serializes_little_endian_samples() {
    let frame = AudioFrame {
        data: [1_i16, -2_i16, 0x1234_i16].as_slice().into(),
        sample_rate: GEMINI_AUDIO_SAMPLE_RATE as u32,
        num_channels: GEMINI_AUDIO_CHANNELS as u32,
        samples_per_channel: 3,
    };

    let mut bytes = Vec::new();
    append_pcm16_bytes(&frame, &mut bytes);

    assert_eq!(bytes, vec![1, 0, 254, 255, 0x34, 0x12]);
}

#[test]
fn output_audio_interrupt_clears_partial_pcm_frame_and_cancels_old_queue() {
    let (mut output_audio, _) = test_output_audio();
    output_audio.pending_bytes = vec![1, 2, 3];
    let old_cancellation = output_audio.output_cancellation.clone();
    output_audio.playout_deadline = Instant::now() + Duration::from_secs(10);

    output_audio.interrupt();

    assert!(output_audio.pending_bytes.is_empty());
    assert!(old_cancellation.is_cancelled());
    assert!(!output_audio.output_cancellation.is_cancelled());
    assert!(!output_audio.is_playing());
}

#[tokio::test]
async fn output_audio_capture_queues_frames_with_current_cancellation_token() {
    let (mut output_audio, mut queued_frames) = test_output_audio();
    let start_deadline = output_audio.playout_deadline;
    let bytes = vec![0_u8; 240 * 2];

    assert!(
        output_audio
            .capture(
                &bytes,
                &format!("audio/pcm;rate={GEMINI_OUTPUT_AUDIO_SAMPLE_RATE}"),
            )
            .await
            .unwrap()
    );

    let frame = queued_frames.try_recv().unwrap();
    assert!(!frame.output_cancellation.is_cancelled());
    assert_eq!(frame.samples.len(), 240);

    // By how much, not merely that it moved. The deadline is what paces
    // playout, and ten milliseconds of audio buys ten milliseconds of it:
    // arithmetic that divides where it should multiply still moves this
    // forward, only by minutes or by nothing.
    let advance = output_audio.playout_deadline - start_deadline;
    assert!(
        advance >= Duration::from_millis(10),
        "240 samples at 24 kHz is ten milliseconds of playout, got {advance:?}"
    );
    assert!(
        advance < Duration::from_millis(500),
        "ten milliseconds of audio must not reserve more, got {advance:?}"
    );
    output_audio.interrupt();
    assert!(frame.output_cancellation.is_cancelled());
    assert!(queued_frames.try_recv().is_err());
}

#[test]
fn take_pcm16_frames_decodes_full_ten_ms_frames_and_keeps_remainder() {
    let frame_bytes = 240 * 2;
    let mut bytes = vec![0_u8; frame_bytes + 2];
    bytes[0] = 1;
    bytes[1] = 0;
    bytes[frame_bytes] = 9;
    let mut pending = Vec::new();

    let frames = take_pcm16_frames(&bytes, 24_000, 1, &mut pending);

    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].len(), 240);
    assert_eq!(frames[0][0], 1);
    assert_eq!(pending, vec![9, 0]);
}

#[test]
fn encode_video_frame_jpeg_outputs_jpeg_bytes() {
    let buffer: Box<dyn VideoBuffer> = Box::new(I420Buffer::new_black(16, 16));
    let frame = VideoFrame {
        rotation: VideoRotation::VideoRotation0,
        timestamp_us: 0,
        frame_metadata: None,
        buffer,
    };

    let (rgba, width, height) = frame_to_rgba(&frame).unwrap();
    let bytes = encode_rgba_jpeg(&rgba, width, height, GEMINI_VIDEO_JPEG_QUALITY).unwrap();

    assert!(bytes.starts_with(&[0xff, 0xd8]));
    assert!(bytes.ends_with(&[0xff, 0xd9]));
}

/// A black frame cannot catch a permuted channel, because every channel
/// holds the same value. This one is solid red in BT.601 limited range, so
/// the four libyuv layouts land on four different byte patterns.
#[test]
fn channel_order_survives_the_libyuv_naming_trap() {
    let mut buffer = I420Buffer::new(16, 16);
    let (luma, blue, red) = buffer.data_mut();
    luma.fill(81);
    blue.fill(90);
    red.fill(240);
    let frame = VideoFrame {
        rotation: VideoRotation::VideoRotation0,
        timestamp_us: 0,
        frame_metadata: None,
        buffer: Box::new(buffer) as Box<dyn VideoBuffer>,
    };

    let (rgba, width, height) = frame_to_rgba(&frame).unwrap();

    assert_eq!((width, height), (16, 16));

    // Checked on the first pixel and on the last. The first is right whatever
    // the row stride is, because row zero starts at offset zero, so a stride
    // computed any other way still paints it correctly and leaves the bottom of
    // the image as the zeroes it was allocated with.
    for (where_, pixel) in [("first", &rgba[..4]), ("last", &rgba[rgba.len() - 4..])] {
        assert!(
            pixel[0] > 200,
            "red belongs in byte 0 of the {where_}, got {pixel:?}"
        );
        assert!(
            pixel[1] < 60,
            "green belongs in byte 1 of the {where_}, got {pixel:?}"
        );
        assert!(
            pixel[2] < 60,
            "blue belongs in byte 2 of the {where_}, got {pixel:?}"
        );
        assert_eq!(
            pixel[3], 255,
            "alpha belongs in byte 3 of the {where_}, got {pixel:?}"
        );
    }
}

/// The camera gate's own witness: voice within the quiet window, from the
/// frames themselves, so it holds without any provider speech event.
#[test]
fn voiced_recently_spans_the_quiet_window_only() {
    let start = Instant::now();
    let mut streams = CandidateStreams::default();
    assert!(!voiced_recently(streams.voiced_at, start));
    streams.voiced_at = Some(start);
    assert!(voiced_recently(
        streams.voiced_at,
        start + Duration::from_millis(1_999)
    ));
    assert!(!voiced_recently(
        streams.voiced_at,
        start + super::super::timing::CHECKPOINT_VOICE_QUIET
    ));
}

#[tokio::test]
async fn each_complete_input_frame_flushes_without_waiting_for_another() {
    let mut media = CandidateMedia::new();
    let mut sink = RecordingSink::default();
    for expected_messages in 1..=2 {
        pump_audio(&mut media, &mut sink, Some(frame_of(160)))
            .await
            .unwrap();
        assert_eq!(sink.sent.len(), expected_messages);
        assert_eq!(sink.sent.last().unwrap().len(), 320);
        assert!(media.uplink.bytes.is_empty());
    }
}

/// A chunk short of a frame queues nothing, so the reply's marker waits for the
/// one that completes it.
#[tokio::test]
async fn only_a_chunk_that_completes_a_frame_fills_one() {
    let (mut output, _frames) = test_output_audio();
    assert!(!output.fills_frame(&[0; 2]));
    assert!(output.fills_frame(&[0; 480]));
    output
        .capture(&[0; 2], "audio/pcm;rate=24000")
        .await
        .unwrap();
    assert!(!output.fills_frame(&[0; 477]));
    assert!(output.fills_frame(&[0; 478]));
}

/// A finished reply's tail short of a frame is completed with silence, which
/// then queues it and leaves the output idle; a reply that ended on a frame
/// needs none.
#[tokio::test]
async fn a_tail_short_of_a_frame_is_padded_out() {
    let (mut output, mut frames) = test_output_audio();
    assert_eq!(output.tail_padding(), None);
    output
        .capture(&[1; 482], "audio/pcm;rate=24000")
        .await
        .unwrap();
    assert!(frames.try_recv().is_ok());
    let padding = output.tail_padding().unwrap();
    assert_eq!(padding, vec![0; 478]);
    assert!(output.capture(&padding, "audio/pcm").await.unwrap());
    assert!(output.pending_bytes.is_empty());
    assert_eq!(output.tail_padding(), None);
}

/// A reply that outruns the worker by more than the queue holds is cut short,
/// not fatal: the error used to leave the room loop and end the interview with
/// no report, because Gemini can send faster than real time and the worker
/// drains at real time. Only frames that were queued count toward playout.
#[tokio::test]
async fn a_full_output_queue_drops_the_rest_of_the_reply_and_carries_on() {
    let (mut output, mut frames) = test_output_audio();
    let before = output.playout_deadline;
    let queued = output
        .capture(&[1; 480 * 6], "audio/pcm;rate=24000")
        .await
        .expect("a full queue is not an error");
    let after = Instant::now();
    assert!(queued, "the frames that fit were queued");
    assert_eq!(output.queued_frames(), 4);

    // Each queued frame moves the deadline 10 ms past the later of itself and
    // the clock, so four frames land it at least 40 ms past `before` and at
    // most 40 ms past `after`, however slowly the capture ran.
    let playout = Duration::from_millis(40);
    assert!(output.playout_deadline >= before + playout);
    assert!(
        output.playout_deadline <= after + playout,
        "four frames are 40 ms of playout; a dropped frame adds none"
    );

    assert!(
        !output
            .capture(&[1; 480], "audio/pcm;rate=24000")
            .await
            .unwrap(),
        "a chunk that finds the queue already full queued nothing"
    );

    while frames.try_recv().is_ok() {}
    assert!(
        output
            .capture(&[1; 480], "audio/pcm;rate=24000")
            .await
            .unwrap(),
        "the next chunk is queued once the worker has caught up"
    );
}

/// A worker that has stopped is the other way a send fails, and that one is
/// still an error the caller must see.
#[tokio::test]
async fn a_stopped_output_worker_is_still_an_error() {
    let (mut output, frames) = test_output_audio();
    drop(frames);
    assert!(
        output
            .capture(&[1; 480], "audio/pcm;rate=24000")
            .await
            .is_err()
    );
}

#[tokio::test]
async fn latency_marker_follows_only_the_first_complete_frame() {
    let (mut output, mut frames) = test_output_audio();
    output.latency_marker = Some((serde_json::json!({"turn": 42}), Instant::now()));
    assert!(
        !output
            .capture(&[0; 2], "audio/pcm;rate=24000")
            .await
            .unwrap()
    );
    assert!(output.latency_marker.is_some());
    assert!(
        output
            .capture(&[0; 958], "audio/pcm;rate=24000")
            .await
            .unwrap()
    );
    let first = frames.try_recv().unwrap();
    assert_eq!(first.latency_marker.unwrap().0["turn"], 42);
    assert!(frames.try_recv().unwrap().latency_marker.is_none());
    assert!(frames.try_recv().is_err());
    output.latency_marker = Some((serde_json::json!({"turn": 43}), Instant::now()));
    output.interrupt();
    assert!(output.latency_marker.is_none());
}

#[test]
fn a_partial_first_audio_frame_has_a_cancellation_record() {
    let (mut output, _frames) = test_output_audio();
    output.latency_marker = Some((
        serde_json::json!({"turn": 42, "elapsed_ms": 100, "observed_ms": 200}),
        Instant::now(),
    ));
    let record = output.cancel_latency_marker().unwrap();
    assert_eq!(record["turn"], 42);
    assert_eq!(record["stage"], "native_audio_cancelled");
    assert_eq!(record["captured"], false);
    assert!(output.latency_marker.is_none());
    assert!(output.cancel_latency_marker().is_none());
}

#[test]
fn a_failed_first_frame_enqueue_is_not_misreported_as_native_capture() {
    let now = Instant::now();
    let record = enqueue_failure_record(
        (
            serde_json::json!({"turn": 8, "elapsed_ms": 500, "observed_ms": 900}),
            now,
        ),
        now + Duration::from_millis(10),
    );
    assert_eq!(record["turn"], 8);
    assert_eq!(record["stage"], "audio_enqueue_failed");
    assert_eq!(record["captured"], false);
    assert_eq!(record["enqueued"], false);
    assert_eq!(record["native_capture_ms"], 0);
    assert_eq!(record["server_total_ms"], 510);
}

/// Generated speech arrives padded with silence, which in front of a reply is
/// only delay: the voiced stretch is kept with a little margin either side.
#[test]
fn an_acknowledgement_loses_its_padding_but_not_its_edges() {
    let pcm = |samples: &[i16]| {
        samples
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect::<Vec<u8>>()
    };
    let rate = 1_000; // a 20-sample margin
    let mut samples = vec![0i16; 100];
    samples.extend([600, -700, 800]);
    samples.extend(vec![10i16; 100]);
    let trimmed = trim_silence(&pcm(&samples), rate);
    // 20 + 3 + 20 samples, padded to whole 10-sample frames with silence.
    assert_eq!(trimmed.len(), 50 * 2);
    assert_eq!(&trimmed[40..46], &pcm(&[600, -700, 800])[..]);
    assert_eq!(&trimmed[46..86], &pcm(&[10; 20])[..]);
    assert!(trimmed[86..].iter().all(|byte| *byte == 0));
    assert!(trim_silence(&pcm(&[0, 5, -5]), rate).is_empty());
    let mut lone = pcm(&[900]);
    lone.resize(20, 0);
    assert_eq!(trim_silence(&pcm(&[900]), rate), lone);
}

/// Audio queued into idle output is heard alone: not after a frame still
/// playing, and not onto a chunk or a first-audio marker of a reply that has
/// not made a frame yet.
#[tokio::test]
async fn idle_output_has_nothing_playing_or_waiting_to() {
    let (mut output, _frames) = test_output_audio();
    let now = Instant::now();
    output.playout_deadline = now;
    assert!(output.idle_at(now));
    output.playout_deadline = now + Duration::from_millis(1);
    assert!(!output.idle_at(now));
    output.playout_deadline = now;
    output.pending_bytes = vec![0; 2];
    assert!(!output.idle_at(now));
    output.pending_bytes.clear();
    output.latency_marker = Some((serde_json::json!({}), now));
    assert!(!output.idle_at(now));
}

/// The queue depth logged with a reply's first audio is the frames the worker
/// has not taken yet, which is what says whether playout is backed up.
#[tokio::test]
async fn queued_frames_counts_the_frames_the_worker_has_not_taken() {
    let (mut output, mut frames) = test_output_audio();
    assert_eq!(output.queued_frames(), 0);
    assert!(
        output
            .capture(&[0; 240 * 2 * 3], "audio/pcm;rate=24000")
            .await
            .unwrap()
    );
    assert_eq!(output.queued_frames(), 3);
    frames.try_recv().unwrap();
    assert_eq!(output.queued_frames(), 2);
}

/// The guard ends its task when it goes, so a session that closes or fails to
/// open leaves no acknowledgement request running behind it.
#[tokio::test]
async fn dropping_the_guard_cancels_its_task() {
    let task = tokio::spawn(std::future::pending::<()>());
    drop(AbortOnDrop(task.abort_handle()));
    let ended = tokio::time::timeout(Duration::from_secs(1), task).await;
    assert!(ended.expect("the task ended").unwrap_err().is_cancelled());
}

/// The reply's first chunk cuts the acknowledgement: every clip frame is
/// cancelled, the reply's own frames and marker are not, and playout is no
/// longer counted behind the clip. A chunk the output refuses cuts nothing.
#[tokio::test]
async fn a_reply_cuts_the_acknowledgement_it_would_wait_behind() {
    let (mut output, mut frames) = test_output_audio();
    let size = output.sample_rate as usize / 100 * 2;
    let mime = format!("audio/pcm;rate={}", output.sample_rate);
    output
        .capture_tool_ack(&vec![0; size * 3], &mime)
        .await
        .unwrap();
    let clip = output.output_cancellation.clone();
    assert!(!output.prepare_reply(&[0; 2], "audio/pcm;rate=16000"));
    assert!(!clip.is_cancelled());
    assert!(output.prepare_reply(&[2], &mime));
    assert!(clip.is_cancelled());
    assert!(!output.is_playing());
    output.latency_marker = Some((serde_json::json!({"turn": 42}), Instant::now()));
    assert!(!output.capture(&[2], &mime).await.unwrap());
    assert!(output.capture(&vec![0; size - 1], &mime).await.unwrap());
    for _ in 0..3 {
        let ack = frames.try_recv().unwrap();
        assert!(ack.output_cancellation.is_cancelled());
        assert!(ack.latency_marker.is_none());
    }
    let reply = frames.try_recv().unwrap();
    assert!(!reply.output_cancellation.is_cancelled());
    assert_eq!(reply.samples[0], 2);
    assert_eq!(reply.latency_marker.unwrap().0["turn"], 42);
    assert!(frames.try_recv().is_err());

    // Cut once: the next reply chunk leaves the reply's own frames alone.
    let reply_token = output.output_cancellation.clone();
    assert!(output.prepare_reply(&[0; 2], &mime));
    assert!(!reply_token.is_cancelled());
}

/// Like the native source, refuses a frame while it still holds an earlier
/// capture, which completes only on the tick after its buffer empties.
struct PreemptibleOutputSink {
    events: mpsc::UnboundedSender<&'static str>,
    cancel_on_capture: Option<CancellationToken>,
    holding: std::sync::atomic::AtomicBool,
    emptied: tokio::sync::Notify,
}

impl PreemptibleOutputSink {
    fn new(
        events: mpsc::UnboundedSender<&'static str>,
        cancel_on_capture: Option<CancellationToken>,
    ) -> Self {
        Self {
            events,
            cancel_on_capture,
            holding: Default::default(),
            emptied: Default::default(),
        }
    }
}

impl OutputAudioSink for PreemptibleOutputSink {
    async fn capture_frame(
        &self,
        frame: &AudioFrame<'_>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        use std::sync::atomic::Ordering::SeqCst;
        if self.holding.load(SeqCst) {
            self.events.send("refused").unwrap();
            return Err("still holding a capture".into());
        }
        if frame.data[0] == 1 {
            self.events.send("ack capture").unwrap();
            if let Some(token) = &self.cancel_on_capture {
                token.cancel();
                return Ok(());
            }
            self.holding.store(true, SeqCst);
            self.emptied.notified().await;
            self.holding.store(false, SeqCst);
            return Ok(());
        }
        self.events.send("reply capture").unwrap();
        Ok(())
    }

    fn clear_buffer(&self) {
        self.events.send("clear").unwrap();
        self.emptied.notify_one();
    }
}

#[tokio::test]
async fn reply_does_not_wait_for_queued_or_inflight_ack_capture() {
    for inflight in [false, true] {
        let (mut output, frames) = test_output_audio();
        let samples = output.sample_rate as usize / 100;
        let mime = format!("audio/pcm;rate={}", output.sample_rate);
        let ack: Vec<u8> = vec![1_i16; samples * 3]
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect();
        output.capture_tool_ack(&ack, &mime).await.unwrap();
        let (events, mut observed) = mpsc::unbounded_channel();
        let sink = PreemptibleOutputSink::new(events, None);
        let mut worker = None;
        let mut waiting = Some((sink, frames));
        if inflight {
            let (sink, frames) = waiting.take().unwrap();
            worker = Some(tokio::spawn(output_audio_worker(
                sink,
                output.sample_rate,
                frames,
            )));
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(1), observed.recv())
                    .await
                    .expect("the clip reaches the sink")
                    .unwrap(),
                "ack capture"
            );
        }
        let reply: Vec<u8> = vec![2_i16; samples]
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect();
        assert!(output.prepare_reply(&reply, &mime));
        output.capture(&reply, &mime).await.unwrap();
        if let Some((sink, frames)) = waiting {
            worker = Some(tokio::spawn(output_audio_worker(
                sink,
                output.sample_rate,
                frames,
            )));
        }
        if inflight {
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(1), observed.recv())
                    .await
                    .unwrap()
                    .unwrap(),
                "clear"
            );
        }
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(1), observed.recv())
                .await
                .unwrap()
                .unwrap(),
            "reply capture"
        );
        drop(output);
        worker.unwrap().await.unwrap();
        assert!(observed.recv().await.is_none());
    }
}

#[tokio::test]
async fn cancellation_during_successful_capture_clears_before_next_frame() {
    let token = CancellationToken::new();
    let (frames, queued) = mpsc::channel(2);
    for (sample, cancellation) in [(1, token.clone()), (2, CancellationToken::new())] {
        frames
            .send(QueuedOutputFrame {
                latency_marker: None,
                output_cancellation: cancellation,
                samples: vec![sample; 240],
            })
            .await
            .unwrap();
    }
    drop(frames);
    let (events, mut observed) = mpsc::unbounded_channel();
    output_audio_worker(
        PreemptibleOutputSink::new(events, Some(token)),
        24_000,
        queued,
    )
    .await;
    let mut actual = Vec::new();
    while let Some(event) = observed.recv().await {
        actual.push(event);
    }
    assert_eq!(actual, ["ack capture", "clear", "reply capture"]);
}

/// The first of the three candidate-audio stores: the SDK's own queue, which
/// the owned recovery ingress and the socket write buffer sit behind.
///
/// `libwebrtc-0.3.53/src/native/audio_stream.rs` builds a bounded ring of
/// `queue_size_frames` and, when it is full, `push_bounded` (line 160) pops
/// the oldest frame and `record_drop` bumps a private counter that only
/// reaches a log line. Nothing on `NativeAudioStream` exposes that count and
/// `AudioFrame` carries no capture time. The capture below stalls the reader
/// for the whole run, as a blocked room loop would, and reads afterwards.
async fn sdk_frames_after_a_stalled_reader(captured: i16) -> Vec<i16> {
    let source = NativeAudioSource::new(
        AudioSourceOptions::default(),
        u32::try_from(GEMINI_AUDIO_SAMPLE_RATE).unwrap(),
        u32::try_from(GEMINI_AUDIO_CHANNELS).unwrap(),
        0,
    );
    let track = LocalAudioTrack::create_audio_track(
        "sdk-store-characterization",
        RtcAudioSource::Native(source.clone()),
    );
    let mut stream = candidate_audio_stream(track.rtc_track());
    for marker in 1..=captured {
        let mut frame = frame_of(160);
        frame.data.to_mut().fill(marker);
        source.capture_frame(&frame).await.unwrap();
    }

    // Capture hands frames to the sink on the calling thread, so all of them
    // are queued by now; each expected frame is still awaited generously and
    // the quiet period afterwards only proves that nothing extra is queued.
    let mut delivered = Vec::new();
    for _ in 0..captured.min(4000) {
        let frame = tokio::time::timeout(Duration::from_secs(5), stream.next())
            .await
            .expect("a retained frame never arrived")
            .unwrap();

        // Every sample of a numbered frame carries its number, so a split or
        // merged frame would show here rather than only as a count.
        assert_eq!(frame.data.len(), 160);
        assert!(frame.data.iter().all(|sample| *sample == frame.data[0]));
        delivered.push(frame.data[0]);
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(300), stream.next())
            .await
            .is_err(),
        "the queue holds more than its bound"
    );
    delivered
}

/// A stall of the room loop up to 40 s of ten millisecond frames loses
/// nothing; past it the SDK drops the oldest numbered frames, so the oldest
/// frame
/// delivered is `captured - 3999`. The only trace is an SDK log line; no
/// count or error reaches the caller.
#[tokio::test]
async fn sdk_queue_keeps_the_newest_4000_frames_and_drops_the_oldest_with_no_count() {
    let exact = sdk_frames_after_a_stalled_reader(4000).await;
    assert_eq!(exact, (1..=4000).collect::<Vec<i16>>());

    let over = sdk_frames_after_a_stalled_reader(4010).await;
    assert_eq!(over.len(), 4000);
    assert_eq!(
        over,
        (11..=4010).collect::<Vec<i16>>(),
        "frames 1..=10 were dropped oldest-first and the rest keep their order"
    );

    // The frame type has no capture-time field. Destructuring without `..`
    // stops compiling if the SDK ever adds one, which is when the local 40 s
    // figure could start to say something about capture age.
    let AudioFrame {
        data: _,
        sample_rate: _,
        num_channels: _,
        samples_per_channel: _,
    } = frame_of(160);
}

/// The stores stack: the SDK queue holds up to 40 s of audio of unknown age,
/// and each frame is stamped afresh with the local clock when the room loop
/// finally moves it into the owned ingress, which then keeps it for up to
/// another 40 s. The 40 s ingress age bounds only the local dwell, not
/// capture-to-send age, and the SDK's own losses never reach the local
/// dropped-byte count.
#[tokio::test]
async fn stacked_sdk_and_ingress_stores_exceed_the_local_age_bound_in_capture_age() {
    let capture_start = Instant::now();
    let capture_time = |marker: i16| {
        capture_start + Duration::from_millis(10 * (u64::try_from(marker).unwrap() - 1))
    };
    // 40.10 s of audio captured while the loop does not read the stream.
    let stalled = sdk_frames_after_a_stalled_reader(4010).await;
    let drained_at = capture_start + Duration::from_millis(40_100);
    let fill = |ingress: &mut Ingress| {
        for marker in &stalled {
            let mut frame = frame_of(160);
            frame.data.to_mut().fill(*marker);
            ingress.push(frame, drained_at);
        }
    };

    // 39 s of ingress dwell: every retained frame is delivered, oldest first.
    let mut ingress = Ingress::default();
    fill(&mut ingress);
    assert_eq!(ingress.dropped_bytes, 0);
    let delivered_at = drained_at + Duration::from_secs(39);
    let Some(CandidateInput::BufferedFrame(first)) = ingress.pop(delivered_at) else {
        panic!("a frame within the local age bound is delivered");
    };
    assert_eq!(first.data[0], 11, "the oldest delivered numbered frame");
    let age = delivered_at.duration_since(capture_time(first.data[0]));
    assert_eq!(age, Duration::from_secs(79));
    assert!(
        age > Duration::from_secs(40),
        "local dwell under 40 s still lets capture-to-send age pass 40 s"
    );
    assert_eq!(
        ingress.dropped_bytes, 0,
        "SDK drops are not locally counted"
    );

    // At 40 s of dwell the whole ingress expires, counted in bytes. The ten
    // frames the SDK dropped before it are not in this figure.
    let mut ingress = Ingress::default();
    fill(&mut ingress);
    assert!(ingress.pop(drained_at + Duration::from_secs(40)).is_none());
    assert_eq!(ingress.dropped_bytes, 4000 * 320);
    assert!(ingress.is_empty());
}

/// A queue that stays full says so once per backlog, naming the room, through
/// the path that fills it. A backlog ends when the worker has taken everything:
/// under sustained overload it frees a slot between chunks, and a line each
/// time would repeat for every chunk of the reply.
#[tokio::test]
async fn a_full_output_queue_is_reported_once_per_backlog_with_its_room() {
    let (mut output, mut frames) = test_output_audio();
    let mime = format!("audio/pcm;rate={GEMINI_OUTPUT_AUDIO_SAMPLE_RATE}");
    // Ten frames into a queue of four.
    let chunk = vec![0_u8; 240 * 2 * 10];

    output.capture(&chunk, &mime).await.unwrap();
    assert_eq!(output.queue_full_lines, 1, "the first drop is reported");
    assert!(output.queue_full_line().contains("room=test-room"));

    output.capture(&chunk, &mime).await.unwrap();
    assert_eq!(
        output.queue_full_lines, 1,
        "the same backlog is not repeated"
    );

    // The worker frees one slot between chunks: still the same backlog.
    frames.try_recv().unwrap();
    output.capture(&chunk, &mime).await.unwrap();
    assert_eq!(
        output.queue_full_lines, 1,
        "sustained overload is one backlog"
    );

    // Once everything was taken, the next full queue is a new backlog.
    while frames.try_recv().is_ok() {}
    output.capture(&chunk, &mime).await.unwrap();
    assert_eq!(
        output.queue_full_lines, 2,
        "a drained queue ends the backlog"
    );
}

#[test]
fn ingress_has_independent_frame_byte_and_age_bounds() {
    let now = Instant::now();
    let frame = |samples| AudioFrame {
        data: std::borrow::Cow::Owned(vec![1; samples]),
        sample_rate: 16000,
        num_channels: 1,
        samples_per_channel: samples as u32,
    };
    let mut ring = Ingress::default();
    for _ in 0..4001 {
        ring.push(frame(1), now);
    }
    assert_eq!(ring.frames.len(), 4000);
    assert_eq!(ring.dropped_bytes, 2);
    assert!(ring.pop(now + INGRESS_AGE).is_none());
    assert_eq!(ring.bytes, 0);
    assert_eq!(ring.dropped_bytes, 8002);
    ring.push(frame(INGRESS_BYTES / 2 + 1), now);
    assert!(ring.is_empty());
    ring.push(frame(INGRESS_BYTES / 2), now);
    // Exactly the byte bound is kept: only one past it is refused.
    assert_eq!(ring.bytes, INGRESS_BYTES);
    ring.push(frame(160), now);
    assert_eq!(ring.frames.len(), 1);
    assert_eq!(ring.bytes, 320);
    assert!(
        matches!(ring.pop(now), Some(CandidateInput::BufferedFrame(frame)) if frame.data.len() == 160)
    );
    assert_eq!(ring.bytes, 0, "popping a frame gives its bytes back");
    ring.push(frame(0), now);
    assert!(ring.is_empty());
}

/// The analyzer sums the `recovery ingress` line per room, and the ingress
/// count is cumulative across replacements, so a line must carry only the
/// drops the previous line did not.
#[test]
fn each_ingress_log_line_carries_only_new_drops() {
    let now = Instant::now();
    let frame = |samples| AudioFrame {
        data: std::borrow::Cow::Owned(vec![1; samples]),
        sample_rate: 16000,
        num_channels: 1,
        samples_per_channel: samples as u32,
    };
    let mut ring = Ingress::default();
    assert_eq!(ring.take_unlogged_drops(), 0);
    for _ in 0..4001 {
        ring.push(frame(1), now);
    }
    assert_eq!(ring.take_unlogged_drops(), 2);
    assert_eq!(
        ring.take_unlogged_drops(),
        0,
        "asking again repeats nothing"
    );
    assert!(ring.pop(now + INGRESS_AGE).is_none());
    assert_eq!(ring.take_unlogged_drops(), 8000);
    assert_eq!(ring.dropped_bytes, 8002, "the cumulative count is kept");
}

#[test]
fn trimming_audio_carries_the_boundary_before_retained_later_frames() {
    let at = Instant::now();
    let frame = |value| AudioFrame {
        data: vec![value; 160].into(),
        sample_rate: 16000,
        num_channels: 1,
        samples_per_channel: 160,
    };
    let mut ring = Ingress::default();
    ring.push(frame(7), at);
    ring.yielded(at);
    ring.push(frame(9), at + Duration::from_secs(5));
    assert!(matches!(
        ring.pop(at),
        Some(CandidateInput::BufferedFrame(_))
    ));
    assert!(matches!(
        ring.pop(at + INGRESS_AGE),
        Some(CandidateInput::Yield)
    ));
    assert!(
        matches!(ring.pop(at + INGRESS_AGE), Some(CandidateInput::BufferedFrame(frame)) if frame.data[0] == 9)
    );
    assert!(ring.is_empty());
}

#[test]
fn expired_audio_cannot_defer_a_reply_and_empty_boundaries_are_coalesced() {
    let now = Instant::now();
    let mut ring = Ingress::default();
    ring.yielded(now - INGRESS_AGE);
    ring.push(
        AudioFrame {
            data: vec![7; 160].into(),
            sample_rate: 16000,
            num_channels: 1,
            samples_per_channel: 160,
        },
        now - INGRESS_AGE,
    );
    assert!(!ring.has_audio(), "expired bytes cannot defer the action");
    ring.yielded(now);
    assert!(matches!(ring.pop(now), Some(CandidateInput::Yield)));
    assert!(ring.pop(now).is_none(), "one empty boundary is sufficient");
    assert_eq!(ring.dropped_bytes, 320);
}

#[test]
fn a_yield_at_frame_capacity_drops_only_the_oldest_audio() {
    let now = Instant::now();
    let mut ring = Ingress::default();
    for value in 0..INGRESS_FRAMES {
        ring.push(
            AudioFrame {
                data: vec![i16::try_from(value).unwrap()].into(),
                sample_rate: 16000,
                num_channels: 1,
                samples_per_channel: 1,
            },
            now,
        );
    }
    ring.yielded(now);
    assert_eq!(ring.frames.len(), INGRESS_FRAMES);
    assert_eq!(ring.dropped_bytes, 2);
    assert_eq!(ring.bytes, (INGRESS_FRAMES - 1) * 2);
    for value in 1..INGRESS_FRAMES {
        assert!(matches!(
            ring.pop(now),
            Some(CandidateInput::BufferedFrame(frame)) if frame.data[0] == i16::try_from(value).unwrap()
        ));
    }
    assert!(matches!(ring.pop(now), Some(CandidateInput::Yield)));
    assert!(ring.pop(now).is_none());
}

/// The camera gate: outside the candidate's speech only a socket's first frame
/// is due, speech sends one a second apart, and a frame tried at all restarts
/// the interval.
#[test]
fn the_camera_gate_follows_presence_speech_and_the_last_attempt() {
    let mut media = CandidateMedia::new();
    let after = |intervals| Instant::now() + GEMINI_VIDEO_FRAME_INTERVAL * intervals;
    let first = after(1);
    assert!(
        media.begin_video_attempt(first, false),
        "a new socket owes a frame"
    );
    assert!(
        !media.begin_video_attempt(first, true),
        "an attempt restarts the interval"
    );
    media.mark_presence_sent();
    let second = after(3);
    assert!(
        !media.begin_video_attempt(second, false),
        "silent frames are not sent"
    );
    assert!(
        media.begin_video_attempt(second, true),
        "speech earns another, a refused frame having cost nothing"
    );
    media.forget_presence_frame();
    assert!(
        media.begin_video_attempt(after(5), false),
        "a replacement has seen none"
    );
}

/// An acknowledgement still being generated, or generated with no sound in it,
/// is not queued; one with sound is, and the output adopts whichever slot it
/// is handed.
#[tokio::test]
async fn a_tool_acknowledgement_is_queued_only_once_it_has_sound() {
    let (mut output, mut frames) = test_output_audio();
    assert!(!output.tool_ack_ready());
    assert!(!output.queue_tool_ack().await.unwrap());

    let slot = std::sync::Arc::new(std::sync::OnceLock::new());
    output.tool_ack = ToolAck {
        clip: std::sync::Arc::clone(&slot),
        _task: None,
    };
    assert!(!output.tool_ack_ready(), "still being generated");
    slot.set(Vec::new()).unwrap();
    assert!(!output.tool_ack_ready(), "generated with no sound");
    assert!(!output.queue_tool_ack().await.unwrap());

    let size = output.sample_rate as usize / 100 * 2;
    let slot = std::sync::Arc::new(std::sync::OnceLock::new());
    slot.set(vec![1; size * 2]).unwrap();
    output.tool_ack = ToolAck {
        clip: slot,
        _task: None,
    };
    assert!(output.tool_ack_ready());
    assert!(output.queue_tool_ack().await.unwrap());
    assert!(frames.try_recv().is_ok(), "the clip's frames were queued");
}

/// A write that may have reached the provider is counted, not replayed, and
/// the count is read once and then cleared.
#[test]
fn an_unconfirmed_write_is_quarantined_and_counted_once() {
    let mut media = CandidateMedia::new();
    assert_eq!(media.quarantined_bytes(), 0);
    media.uplink.bytes.extend_from_slice(&[1, 2, 3]);
    media.uplink.unconfirmed = true;
    media.uplink.quarantine_unconfirmed();
    assert_eq!(media.quarantined_bytes(), 3);
    assert_eq!(media.take_quarantined(), 3);
    assert_eq!(media.quarantined_bytes(), 0);
    assert_eq!(media.take_quarantined(), 0);
}

/// Generating the tool acknowledgement starts the request that makes it, and
/// the acknowledgement owns it, so dropping it cancels the request. Dropped
/// here before the runtime first polls the task, so no request goes out.
#[tokio::test]
async fn a_generated_acknowledgement_owns_the_request_making_it() {
    let config = crate::livekit::tests::live_config("GOOGLE_API_KEY", "ack-test-key");
    let keys = std::sync::Arc::new(crate::gemini::GeminiKeys::from_config(&config));
    let ack = ToolAck::generate(&keys, "Puck", None, GEMINI_OUTPUT_AUDIO_SAMPLE_RATE);
    let request = ack
        ._task
        .as_ref()
        .map(|task| task.0.clone())
        .expect("generating starts a request");
    assert!(!request.is_finished());
    drop(ack);
    tokio::task::yield_now().await;
    assert!(
        request.is_finished(),
        "dropping the acknowledgement cancels it"
    );
}
