use super::*;
use crate::recording::{ReplayKind, Snapshot, SnapshotView};

/// A server with every optional feature off and no LiveKit project, for a test
/// to name only the fields it is about.
pub(crate) fn web_config() -> WebServerConfig {
    WebServerConfig {
        tasks: None,
        task_mode_requested: false,
        web_dir: std::path::PathBuf::new(),
        github_client_id: None,
        github_client_secret: None,
        session_secret: None,
        db_path: None,
        github_oauth_base_url: None,
        github_api_base_url: None,
        room_prefix: "interview".to_string(),
        fixed_room_name: None,
        production: false,
        compiler_explorer_enabled: false,
        guest_mode_enabled: false,
        default_duration_min: crate::config::DEFAULT_DURATION_MIN,
        trusted_proxy_hops: 0,
        allowed_hosts: Vec::new(),
        recording: None,
        peer: None,
        peer_observer: None,
        probe_provider_quota: false,
        update_check_commit: None,
        provision_rooms: false,
        document_models: None,
        pool: crate::config::ProviderPool::default(),
    }
}

fn missing() -> Response {
    json_response(
        StatusCode::NOT_FOUND,
        json!({ "code": "recording_not_found" }),
    )
}

async fn answer(view: SnapshotView) -> (StatusCode, Value) {
    let response = replay_response(Ok(view), missing, "test");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

/// The history route answers a deletion it can see before reading, so this arm
/// is reached only when the recording is deleted between that check and the
/// read. It still owes the same `410` the history route gives.
#[tokio::test]
async fn a_replay_deleted_under_the_read_is_gone_not_missing() {
    let (status, body) = answer(SnapshotView::Deleted).await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(body["code"], "recording_deleted");
}

#[tokio::test]
async fn the_replay_body_says_whether_the_replay_stopped_at_its_quota() {
    for quota_exceeded in [false, true] {
        let (status, body) = answer(SnapshotView::Ready(Snapshot {
            seq: 4,
            events: Vec::new(),
            quota_exceeded,
        }))
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({ "seq": 4, "quotaExceeded": quota_exceeded, "events": [] })
        );
    }
}

#[tokio::test]
async fn the_replay_body_carries_each_event_whole_and_in_order() {
    let event = |kind, at, payload| crate::recording::ReplayEvent { kind, at, payload };
    let (_, body) = answer(SnapshotView::Ready(Snapshot {
        seq: 7,
        events: vec![
            (3, event(ReplayKind::Editor, 10, json!({ "code": ["a"] }))),
            (7, event(ReplayKind::Stage, 20, json!("coding"))),
        ],
        quota_exceeded: false,
    }))
    .await;
    assert_eq!(
        body["events"],
        json!([
            { "seq": 3, "kind": "editor", "at": 10, "payload": { "code": ["a"] } },
            { "seq": 7, "kind": "stage", "at": 20, "payload": "coding" },
        ])
    );
}

/// A parsed report holds its permit for as long as the caller keeps it, so the
/// saves sharing the server's few permits are refused while it is held, with
/// the 503 of a busy server rather than a budget, and served once it is let go.
#[test]
fn a_report_parse_waits_for_a_permit_another_save_is_holding() {
    let saves = ReportSaves::with_parses(1);
    let body = br#"{"problemId":"two-sum"}"#;

    let held = saves.parse(body).expect("the one permit is free");
    let busy = saves
        .parse(body)
        .expect_err("the permit is held with the payload");
    assert_eq!(busy.status(), StatusCode::SERVICE_UNAVAILABLE);

    drop(held);
    let parsed = saves.parse(body).expect("the permit came back");
    assert_eq!(parsed.payload["problemId"], "two-sum");
}

/// A body that is not JSON is the client's mistake whether or not a permit was
/// free, and it does not keep the permit it was given.
#[test]
fn a_report_that_is_not_json_gives_its_permit_back() {
    let saves = ReportSaves::with_parses(1);
    let refused = saves.parse(b"not json").expect_err("not JSON");
    assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    assert!(saves.parse(b"{}").is_ok(), "the refused parse kept nothing");
}

/// A client that disconnects cancels the save's handler, but not the blocking
/// task that holds the parsed payload, which runs on to the end of the save.
/// The permit bounds that payload, so it stays held until the save is done
/// rather than coming back with the handler while the payload is still in
/// memory.
#[tokio::test]
async fn a_cancelled_report_save_keeps_its_permit_until_the_save_ends() {
    let accounts = Arc::new(crate::accounts::fixture::memory_accounts());
    let saves = ReportSaves::with_parses(1);
    let body = br#"{"problemId":"two-sum"}"#;
    let parsed = saves.parse(body).expect("the one permit is free");

    // The connection held elsewhere, so the save waits in the blocking pool.
    let (held, wait_held) = std::sync::mpsc::channel();
    let (release, wait_release) = std::sync::mpsc::channel::<()>();
    let holder = {
        let accounts = Arc::clone(&accounts);
        std::thread::spawn(move || {
            accounts.with(|_| {
                held.send(()).unwrap();
                wait_release.recv().unwrap();
                Ok(())
            })
        })
    };
    wait_held.recv().unwrap();
    let mut save = Box::pin(interviews::save_parsed(
        Arc::clone(&accounts),
        1,
        "report-1".to_string(),
        "two-sum".to_string(),
        parsed,
    ));

    // One poll runs the save as far as the blocking pool, which is where its
    // permit has to be by the time it is cancelled. Polled here rather than
    // left to the scheduler, so the save has always started when it is dropped.
    let first = std::future::poll_fn(|cx| std::task::Poll::Ready(save.as_mut().poll(cx))).await;
    assert!(first.is_pending(), "the save waits on the held connection");
    drop(save);
    let busy = saves
        .parse(body)
        .expect_err("the save still holds the payload");
    assert_eq!(busy.status(), StatusCode::SERVICE_UNAVAILABLE);

    release.send(()).unwrap();
    holder.join().unwrap().unwrap();
    let freed = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if let Ok(parsed) = saves.parse(body) {
                return parsed;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(freed.is_ok(), "the permit came back once the save ended");
}

#[test]
fn a_percent_escape_takes_two_hex_digits_and_nothing_else() {
    assert_eq!(query_unescape("a%41b+c").as_deref(), Some("aAb c"));

    // u8::from_str_radix reads a leading sign, so "+f" parsed as 15 and an
    // escape no browser writes decoded to a control byte.
    assert_eq!(query_unescape("%+f"), None);
    assert_eq!(query_unescape("%-1"), None);
    assert_eq!(query_unescape("%4"), Some("%4".to_owned()));
    assert_eq!(query_unescape("%FF"), None);
}

#[test]
fn only_recording_without_an_oauth_app_is_warned_about() {
    let recording = || crate::config::RecordingConfig {
        livekit: None,
        gcs_bucket: String::new(),
        gcs_prefix: String::new(),
        drive_id: String::new(),
        service_account_json: String::new(),
        max_minutes: 1,
        bitrate: 1,
        kill_switch: false,
        template_base_url: String::new(),
    };
    for (records, oauth, warned) in [
        (true, false, true),
        (true, true, false),
        (false, false, false),
        (false, true, false),
    ] {
        let mut config = web_config();
        config.recording = records.then(recording);
        config.github_client_id = oauth.then(|| "client".into());
        config.github_client_secret = oauth.then(|| "secret".into());
        assert_eq!(records_without_oauth(&config), warned, "{records} {oauth}");
    }
}

/// A dispatcher that cannot tell a restart from a stop closes admission for a
/// restart as it would for a stop, so a server whose keys Change keys replaced
/// still admits no new interview while it waits to be restarted.
#[test]
fn a_dispatcher_without_a_restart_refusal_closes_as_for_a_stop() {
    #[derive(Default)]
    struct StopOnly(std::sync::atomic::AtomicBool);
    impl RoomDispatcher for StopOnly {
        fn close_admission(&self) {
            self.0.store(true, std::sync::atomic::Ordering::SeqCst);
        }

        fn ensure_agent(
            &self,
            _: &str,
            _: &crate::config::Provider,
            _: AgentJob,
        ) -> Result<(), DispatchRefusal> {
            Ok(())
        }
    }
    let dispatcher = StopOnly::default();
    dispatcher.close_admission_for_restart();
    assert!(dispatcher.0.load(std::sync::atomic::Ordering::SeqCst));
}
