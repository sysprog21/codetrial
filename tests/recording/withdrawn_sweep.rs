//! A withdrawal that was committed and whose stop never happened: the process
//! died, or the row could not be moved. The sweep is what ends the recording.

use std::sync::Arc;

use codetrial::accounts::withdraw_consent;
use codetrial::recording::{
    BoxFuture, Clock, Recorder, RecordingProvider, RecordingState, RunningEgress, STALE_SECONDS,
    StartEgress, claim_retry, stop_recording, sweep_recordings,
};

use crate::lifecycle::{harness, move_to, recorded, start, start_live, state_of};

/// A running recording has no other deadline than the interview's own, so the
/// next sweep ends it, whatever state it had reached, and keeps asking a
/// provider that refuses.
#[tokio::test]
async fn the_next_sweep_ends_a_recording_whose_consent_was_withdrawn() {
    for (label, state) in [
        ("withdrawn-recording", None),
        ("withdrawn-finalizing", Some(RecordingState::Finalizing)),
        ("withdrawn-transferring", Some(RecordingState::Transferring)),
    ] {
        let (_scratch, accounts, provider, clock, recorder) = harness(label);
        start_live(&accounts, &recorder, "EG_live");
        if let Some(state) = state {
            move_to(&accounts, &recorder, "rec-1", state, None);
        }
        assert!(withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap());

        *provider.refuse_stop.lock().unwrap() = true;
        assert_eq!(
            sweep_recordings(&accounts, &recorder).await.failed,
            1,
            "{label}"
        );
        let ended = recorded(&accounts, "rec-1");
        assert_eq!(ended.state, RecordingState::Failed, "{label}");
        assert_eq!(ended.error.as_deref(), Some("consent_withdrawn"), "{label}");

        *provider.refuse_stop.lock().unwrap() = false;
        sweep_recordings(&accounts, &recorder).await;
        let asked = provider.stops();
        assert!(asked.len() >= 2, "{label}: a refused stop is asked again");
        assert!(
            asked
                .iter()
                .all(|stop| stop == "EG_live@interview-abc12345"),
            "{label}: {asked:?}"
        );
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
        assert_eq!(provider.stops().len(), asked.len(), "{label}: then no more");
    }
}

#[tokio::test]
async fn a_recording_with_consent_is_left_running() {
    let (_scratch, accounts, provider, clock, recorder) = harness("not-withdrawn");
    start_live(&accounts, &recorder, "EG_live");
    withdraw_consent(&accounts, "int-2", 1, clock.now()).unwrap();

    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Recording);
    assert!(provider.stops().is_empty());
}

/// A start whose answer was lost may have a job no row names. Failing the row
/// without asking would leave that job running for good.
#[tokio::test]
async fn a_withdrawn_start_stops_the_job_it_never_named_and_starts_no_other() {
    for (label, lost) in [("lost-job", Some("EG_lost")), ("no-job", None)] {
        let (_scratch, accounts, provider, clock, recorder) = harness(label);
        start(&accounts, &recorder, "int-1", "rec-1").unwrap();
        *provider.adopt.lock().unwrap() = lost.map(str::to_string);
        withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
        clock.advance(60);

        sweep_recordings(&accounts, &recorder).await;
        let ended = recorded(&accounts, "rec-1");
        assert_eq!(ended.state, RecordingState::Failed, "{label}");
        assert_eq!(ended.error.as_deref(), Some("consent_withdrawn"), "{label}");
        assert_eq!(provider.starts(), 0, "{label}");
        let stops: Vec<_> = lost
            .iter()
            .map(|id| format!("{id}@interview-abc12345"))
            .collect();
        assert_eq!(provider.stops(), stops, "{label}");
    }
}

/// Never says which jobs a room has.
struct Unreachable;

impl RecordingProvider for Unreachable {
    fn start<'a>(&'a self, _: &'a StartEgress) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async { panic!("a withdrawn recording must not start") })
    }

    fn stop<'a>(&'a self, _: &'a str, _: &'a str) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }

    fn active_for_room<'a>(
        &'a self,
        _: &'a str,
    ) -> BoxFuture<'a, Result<Vec<RunningEgress>, String>> {
        Box::pin(async { Err("unreachable".to_string()) })
    }
}

/// Not knowing whether a job is running keeps the row, so a later sweep can
/// ask again, but not past the bound any other silent row gets: an account
/// with an active recording cannot start another.
#[tokio::test]
async fn a_withdrawn_start_the_provider_cannot_account_for_waits_out_the_stale_bound() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("unreachable");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
    let recorder = Recorder {
        provider: Arc::new(Unreachable),
        ..recorder
    };

    clock.advance(STALE_SECONDS - 1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);

    clock.advance(1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(
        recorded(&accounts, "rec-1").error.as_deref(),
        Some("consent_withdrawn")
    );
}

/// The wait is counted from the withdrawal, not from the row's last write.
/// Withdrawing writes the interview and not the recording, so a start whose
/// answer was lost long before the withdrawal has an old `updated_at`, and a
/// wait counted from it ended at once: the row went to `failed` naming no job,
/// and nothing would ever stop that job. Nor may the stale pass in the same
/// sweep fail it, here for having spent its retries.
#[tokio::test]
async fn a_withdrawn_start_with_an_old_row_still_waits_for_its_job() {
    let (scratch, accounts, _provider, clock, recorder) = harness("unreachable-old");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    scratch.run("UPDATE recordings SET retries = 3 WHERE id = 'rec-1'", []);
    clock.advance(STALE_SECONDS * 2);
    withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
    let recorder = Recorder {
        provider: Arc::new(Unreachable),
        ..recorder
    };

    clock.advance(STALE_SECONDS - 1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);

    clock.advance(1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(
        recorded(&accounts, "rec-1").error.as_deref(),
        Some("consent_withdrawn")
    );
}

/// Consent can go between the sweep's read and its retry, so the claim that
/// precedes a start reads it again.
#[tokio::test]
async fn a_withdrawn_start_cannot_be_claimed_for_a_retry() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("withdrawn-claim");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    let seen = recorded(&accounts, "rec-1").updated_at;
    withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
    assert!(!claim_retry(&accounts, clock.as_ref(), "rec-1", seen).unwrap());
}

/// The route that takes consent back stops the recording at once, and it meets
/// the same lost answer as the sweep: the row it fails is terminal, so the job
/// has to be named before.
#[tokio::test]
async fn abandoning_a_start_stops_the_job_it_never_named() {
    let (_scratch, accounts, provider, _clock, recorder) = harness("abandon-lost-job");
    let recording = start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());

    let reason = Some("consent_withdrawn");
    let failed = RecordingState::Failed;
    let stopped = stop_recording(&accounts, &recorder, &recording, failed, reason).await;
    assert_eq!(stopped, Ok((failed, true)));
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// A lookup that fails leaves the row to the sweep, which keeps asking.
#[tokio::test]
async fn abandoning_a_start_the_provider_cannot_account_for_is_left_to_the_sweep() {
    let (_scratch, accounts, provider, clock, recorder) = harness("abandon-unreachable");
    let recording = start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
    let unreachable = Recorder {
        provider: Arc::new(Unreachable),
        ..recorder.clone()
    };

    let reason = Some("consent_withdrawn");
    let failed = RecordingState::Failed;
    let refused = stop_recording(&accounts, &unreachable, &recording, failed, reason).await;
    assert!(!refused.unwrap_err().moved);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);

    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// The kill switch stops everything running, a job no row names included.
#[tokio::test]
async fn the_kill_switch_stops_a_job_no_row_names() {
    let (_scratch, accounts, provider, _clock, mut recorder) = harness("kill-lost-job");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());

    recorder.config.kill_switch = true;
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// A job the provider named is not forgotten because the row could not take its
/// id: failing the row then would leave the job running with nothing naming it.
#[tokio::test]
async fn a_job_that_could_not_be_written_down_keeps_its_row() {
    let (scratch, accounts, provider, clock, mut recorder) = harness("kill-write-fails");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());
    scratch.batch(
        "CREATE TRIGGER refuse_id BEFORE UPDATE OF egress_id ON recordings
             BEGIN SELECT RAISE(ABORT, 'the test refuses the id'); END;",
    );
    recorder.config.kill_switch = true;
    clock.advance(STALE_SECONDS);
    sweep_recordings(&accounts, &recorder).await;
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);

    scratch.batch("DROP TRIGGER refuse_id;");
    sweep_recordings(&accounts, &recorder).await;
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// A row deleted during the lookup gave its room up, so this call is the last
/// that can stop the job it found.
#[tokio::test]
async fn a_job_found_for_a_deleted_row_is_stopped() {
    let (scratch, accounts, provider, _clock, recorder) = harness("kill-deleted");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());
    let path = scratch.path().to_path_buf();
    let mut recorder = Recorder {
        provider: Arc::new(super::ActsWhenAsked {
            inner: Arc::clone(&provider),
            act: Box::new(move || {
                rusqlite::Connection::open(&path)
                    .unwrap()
                    .execute(
                        "UPDATE recordings SET state = 'deleted', room_name = NULL, \
                         recipient_email = NULL, deleted_at = 60 WHERE id = 'rec-1'",
                        [],
                    )
                    .unwrap();
            }),
        }),
        ..recorder
    };
    recorder.config.kill_switch = true;
    sweep_recordings(&accounts, &recorder).await;
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// A room handed from one interview to the next can still list the job of the
/// recording before. That job is not this row's, and does not hold it back.
#[tokio::test]
async fn a_job_another_recording_names_is_left_to_it() {
    let (scratch, accounts, provider, _clock, mut recorder) = harness("kill-other-job");
    start_live(&accounts, &recorder, "EG_other");
    scratch.run(
        "UPDATE recordings SET state = 'failed', error = 'abandoned', stopped_at = 1",
        [],
    );
    start(&accounts, &recorder, "int-2", "rec-2").unwrap();
    *provider.adopt.lock().unwrap() = Some("EG_other".to_string());
    recorder.config.kill_switch = true;
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(state_of(&accounts, "rec-2"), RecordingState::Failed);
    assert!(provider.stops().is_empty());
}

/// The room can finish before the retry that would have found a lost job. The
/// row then waits in `finalizing`, naming nothing the orphan sweep could stop.
#[tokio::test]
async fn a_finished_room_with_a_lost_job_is_asked_before_it_is_abandoned() {
    let (_scratch, accounts, provider, clock, recorder) = harness("finished-lost-job");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    move_to(
        &accounts,
        &recorder,
        "rec-1",
        RecordingState::Finalizing,
        None,
    );
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());
    clock.advance(STALE_SECONDS);

    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    let named = recorded(&accounts, "rec-1");
    assert_eq!(named.state, RecordingState::Finalizing);
    assert_eq!(named.egress_id.as_deref(), Some("EG_lost"));
    assert_eq!(provider.stops(), ["EG_lost@interview-abc12345"]);
}

/// With no job in its room, nothing is left to wait for and the row is ended.
#[tokio::test]
async fn a_finished_room_with_no_job_is_abandoned() {
    let (_scratch, accounts, provider, clock, recorder) = harness("finished-no-job");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    move_to(
        &accounts,
        &recorder,
        "rec-1",
        RecordingState::Finalizing,
        None,
    );
    clock.advance(STALE_SECONDS);

    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    let ended = recorded(&accounts, "rec-1");
    assert_eq!(ended.state, RecordingState::Failed);
    assert_eq!(ended.error.as_deref(), Some("abandoned"));
    assert!(provider.stops().is_empty());
}

/// The kill switch waits for a provider that cannot say whether a job runs, up
/// to the bound any other silent row gets.
#[tokio::test]
async fn the_kill_switch_waits_out_a_provider_that_cannot_answer() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("kill-unreachable");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    let mut recorder = Recorder {
        provider: Arc::new(Unreachable),
        ..recorder
    };
    recorder.config.kill_switch = true;

    clock.advance(STALE_SECONDS - 1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);

    clock.advance(1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Failed);
}

/// Going stale is what makes the sweep ask about a lost job, so the wait for a
/// provider that cannot answer starts there. Counted from the row's last write
/// it would be over at the first refusal, and nothing would look for the job
/// again.
#[tokio::test]
async fn a_finished_room_the_provider_cannot_account_for_waits_past_going_stale() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("finished-unreachable");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    move_to(
        &accounts,
        &recorder,
        "rec-1",
        RecordingState::Finalizing,
        None,
    );
    let recorder = Recorder {
        provider: Arc::new(Unreachable),
        ..recorder
    };

    for wait in [STALE_SECONDS, STALE_SECONDS - 1] {
        clock.advance(wait);
        assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 0);
        assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Finalizing);
    }
    clock.advance(1);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.failed, 1);
    assert_eq!(
        recorded(&accounts, "rec-1").error.as_deref(),
        Some("abandoned")
    );
}
