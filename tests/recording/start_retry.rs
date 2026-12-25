//! A start the provider refused, between its retries, and the claim a retry
//! takes before it asks again.

use codetrial::recording::{RETRY_BACKOFF_SECONDS, RecordingState, claim_retry, sweep_recordings};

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
