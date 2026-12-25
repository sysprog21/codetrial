//! A withdrawal that was committed and whose stop never happened: the process
//! died, or the row could not be moved. The sweep is what ends the recording.

use std::sync::Arc;

use codetrial::accounts::withdraw_consent;
use codetrial::recording::{
    BoxFuture, Clock, Recorder, RecordingProvider, RecordingState, STALE_SECONDS, StartEgress,
    claim_retry, sweep_recordings,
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

    fn active_for_room<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, String>> {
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
