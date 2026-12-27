//! Whose job a room's Egress list shows. A pinned room is handed from one
//! interview to the next, so it can list the job of the recording before
//! beside the one whose start answer was lost.

use std::sync::{Arc, Mutex};

use codetrial::accounts::withdraw_consent;
use codetrial::recording::{
    Clock, LiveKitEgress, Recorder, RecordingState, STALE_SECONDS, sweep_recordings,
};
use serde_json::{Value, json};

use crate::lifecycle::{TestClock, harness, recorded, start, start_live, state_of};

/// LiveKit's Egress service over HTTP: `listed` is what the room has, and a
/// stop takes a job off it.
struct Room {
    listed: Arc<Mutex<Vec<Value>>>,
    stopped: Arc<Mutex<Vec<String>>>,
    served: tokio::task::JoinHandle<()>,
    provider: Arc<LiveKitEgress>,
}

impl Drop for Room {
    fn drop(&mut self) {
        self.served.abort();
    }
}

async fn room(jobs: Vec<Value>) -> Room {
    let listed = Arc::new(Mutex::new(jobs));
    let stopped = Arc::new(Mutex::new(Vec::new()));
    let (list, stops) = (Arc::clone(&listed), Arc::clone(&stopped));
    let app = axum::Router::new().fallback(move |uri: axum::http::Uri, body: axum::Json<Value>| {
        let mut list = list.lock().unwrap();
        let answer = if uri.path().ends_with("/ListEgress") {
            json!({ "items": *list })
        } else {
            assert!(uri.path().ends_with("/StopEgress"), "{uri}");
            let id = body["egress_id"].as_str().unwrap().to_string();
            if id.starts_with("EG_stuck") {
                return std::future::ready(Err(axum::http::StatusCode::BAD_GATEWAY));
            }
            list.retain(|job| job["egress_id"] != id.as_str());
            stops.lock().unwrap().push(id);
            json!({})
        };
        std::future::ready(Ok(axum::Json(answer)))
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    Room {
        listed,
        stopped,
        served: tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
        provider: Arc::new(LiveKitEgress {
            pool: codetrial::config::ProviderPool {
                providers: vec![codetrial::config::Provider {
                    id: codetrial::config::PRIMARY_PROVIDER_ID.to_string(),
                    url,
                    api_key: "APIkey".to_string(),
                    api_secret: "a-secret".to_string(),
                    google_api_keys: Vec::new(),
                }],
            },
            room_prefix: "interview".to_string(),
            livekit: None,
        }),
    }
}

/// A job as the list shows it, writing the file of `recording`.
fn job(egress_id: &str, recording: &str) -> Value {
    json!({
        "egress_id": egress_id,
        "room_composite": {
            "file_outputs": [{ "filepath": format!("codetrial/{recording}.mp4") }]
        },
        "file_results": [],
    })
}

/// A job of `rec-2`, started before the deployment's prefix changed.
fn moved(egress_id: &str) -> Value {
    json!({ "egress_id": egress_id, "file_results": [{ "filename": "old/rec-2.mp4" }] })
}

/// `rec-1` over and named `EG_prior`, and `rec-2` withdrawn while its row names
/// no job, in a room that lists `jobs`.
async fn withdrawn_beside(
    label: &str,
    jobs: Vec<Value>,
) -> (
    crate::Scratch,
    Arc<codetrial::accounts::Accounts>,
    Arc<TestClock>,
    Recorder,
    Room,
) {
    let (scratch, accounts, _fake, clock, recorder) = harness(label);
    let room = room(jobs).await;
    start_live(&accounts, &recorder, "EG_prior");
    scratch.run(
        "UPDATE recordings SET state = 'failed', error = 'abandoned', stopped_at = 1",
        [],
    );
    start(&accounts, &recorder, "int-2", "rec-2").unwrap();
    withdraw_consent(&accounts, "int-2", 1, clock.now()).unwrap();
    let recorder = Recorder {
        provider: Arc::<LiveKitEgress>::clone(&room.provider),
        ..recorder
    };
    (scratch, accounts, clock, recorder, room)
}

/// Every listed job is looked at, in whatever order, and only those writing
/// this recording's file are stopped.
#[tokio::test]
async fn a_withdrawal_stops_its_own_job_and_no_other() {
    let prior = || job("EG_prior", "rec-1");
    let lost = || job("EG_lost", "rec-2");
    let named = json!({ "egress_id": "EG_named", "file_results": [
        { "filename": "codetrial/rec-2.mp4" }] });
    let unlabelled = json!({ "egress_id": "EG_prior" });
    for (label, jobs, stops) in [
        ("prior-first", vec![prior(), lost()], vec!["EG_lost"]),
        ("prior-last", vec![lost(), prior()], vec!["EG_lost"]),
        ("prior-only", vec![prior()], vec![]),
        ("unnamed-prior", vec![job("EG_other", "rec-1")], vec![]),
        ("prior-by-id", vec![unlabelled, lost()], vec!["EG_lost"]),
        ("by-result", vec![prior(), named], vec!["EG_named"]),
        ("prefix-changed", vec![moved("EG_moved")], vec!["EG_moved"]),
        (
            "started-twice",
            vec![lost(), prior(), job("EG_again", "rec-2")],
            vec!["EG_again", "EG_lost"],
        ),
        (
            "listed-the-other-way",
            vec![job("EG_again", "rec-2"), prior(), lost()],
            vec!["EG_again", "EG_lost"],
        ),
    ] {
        let (_scratch, accounts, _clock, recorder, room) = withdrawn_beside(label, jobs).await;
        assert_eq!(
            sweep_recordings(&accounts, &recorder).await.failed,
            1,
            "{label}"
        );
        assert_eq!(
            state_of(&accounts, "rec-2"),
            RecordingState::Failed,
            "{label}"
        );
        assert_eq!(*room.stopped.lock().unwrap(), stops, "{label}");
    }
}

/// A job that says nothing of its file may be this recording's or another's
/// lost start: it is not stopped, and the row is not ended while it runs.
#[tokio::test]
async fn a_job_that_could_be_anyones_keeps_the_row_until_it_is_gone() {
    let (_scratch, accounts, clock, recorder, room) =
        withdrawn_beside("ambiguous", vec![json!({ "egress_id": "EG_who" })]).await;
    clock.advance(STALE_SECONDS * 2);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    let row = recorded(&accounts, "rec-2");
    assert_eq!((row.state, row.egress_id), (RecordingState::Starting, None));

    room.listed.lock().unwrap().clear();
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(state_of(&accounts, "rec-2"), RecordingState::Failed);
    assert!(room.stopped.lock().unwrap().is_empty());
}

/// A job that will not stop is the one the row names, so that its stop is asked
/// for again, and it does not keep the recording's other jobs running.
#[tokio::test]
async fn a_job_that_will_not_stop_spares_no_other() {
    // Jobs are stopped in the order of their ids, whatever the list says, until
    // one is left: the one that refuses comes last here, and then first.
    for (label, other) in [("refused-last", "EG_lost"), ("refused-first", "EG_twin")] {
        let jobs = ["EG_stuck", other].map(|id| job(id, "rec-2")).to_vec();
        let (_scratch, accounts, _clock, recorder, room) = withdrawn_beside(label, jobs).await;
        sweep_recordings(&accounts, &recorder).await;
        assert_eq!(*room.stopped.lock().unwrap(), [other], "{label}");
        let named = recorded(&accounts, "rec-2").egress_id;
        assert_eq!(named.as_deref(), Some("EG_stuck"), "{label}");
    }
}
