//! A start the provider refused, between its retries, and the claim a retry
//! takes before it asks again.

use std::sync::Arc;

use codetrial::accounts::withdraw_consent;
use codetrial::recording::{
    Clock, RETRY_BACKOFF_SECONDS, Recorder, RecordingState, claim_retry, sweep_recordings,
};

use super::ActsWhenAsked;
use crate::lifecycle::{harness, recorded, start, state_of};

/// A refused start waits out its next delay; a sweep inside it neither asks
/// again nor gives up, since retries are left.
#[tokio::test]
async fn a_refused_start_waits_between_retries_without_failing() {
    let (_scratch, accounts, provider, clock, recorder) = harness("between-retries");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    *provider.refuse_start.lock().unwrap() = true;
    clock.advance(RETRY_BACKOFF_SECONDS[0]);
    sweep_recordings(&accounts, &recorder).await;
    assert_eq!(provider.starts(), 1);

    clock.advance(RETRY_BACKOFF_SECONDS[1] / 2);
    let outcome = sweep_recordings(&accounts, &recorder).await;
    assert_eq!((outcome.retried, outcome.failed), (0, 0));
    assert_eq!(provider.starts(), 1);
    assert_eq!(state_of(&accounts, "rec-1"), RecordingState::Starting);
}

/// The claim is a compare-and-set on the row a sweeper read: only the first of
/// two that read the same row gets it, so only one asks the provider.
#[tokio::test]
async fn only_the_first_claim_on_a_row_it_read_wins() {
    let (_scratch, accounts, _provider, clock, recorder) = harness("claim-once");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    let seen = recorded(&accounts, "rec-1").updated_at;
    clock.advance(60);

    assert!(claim_retry(&accounts, clock.as_ref(), "rec-1", seen).unwrap());
    assert!(!claim_retry(&accounts, clock.as_ref(), "rec-1", seen).unwrap());
}

/// Asking whether the room has a job can take seconds, and consent withdrawn in
/// them is consent withdrawn before the start.
#[tokio::test]
async fn a_withdrawal_during_the_lookup_starts_nothing() {
    let (_scratch, accounts, provider, clock, recorder) = harness("withdrawn-in-lookup");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    let recorder = Recorder {
        provider: Arc::new(ActsWhenAsked {
            inner: Arc::clone(&provider),
            act: Box::new({
                let (accounts, clock) = (Arc::clone(&accounts), Arc::clone(&clock));
                move || {
                    withdraw_consent(&accounts, "int-1", 1, clock.now()).unwrap();
                }
            }),
        }),
        ..recorder
    };

    clock.advance(RETRY_BACKOFF_SECONDS[0]);
    assert_eq!(sweep_recordings(&accounts, &recorder).await.retried, 0);
    assert_eq!(provider.starts(), 0);
}

/// The last attempt's answer can be lost like any other, so the row is not
/// failed as never started while its room has a job.
#[tokio::test]
async fn a_job_the_last_attempt_started_is_adopted() {
    let (scratch, accounts, provider, clock, recorder) = harness("last-answer-lost");
    start(&accounts, &recorder, "int-1", "rec-1").unwrap();
    scratch.run("UPDATE recordings SET retries = 3 WHERE id = 'rec-1'", []);
    *provider.adopt.lock().unwrap() = Some("EG_lost".to_string());

    clock.advance(60);
    let outcome = sweep_recordings(&accounts, &recorder).await;
    assert_eq!((outcome.retried, outcome.failed), (1, 0));
    let adopted = recorded(&accounts, "rec-1");
    assert_eq!(adopted.state, RecordingState::Recording);
    assert_eq!(adopted.egress_id.as_deref(), Some("EG_lost"));
    assert_eq!(provider.starts(), 0);
}
