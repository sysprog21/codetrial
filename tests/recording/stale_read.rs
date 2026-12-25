//! A row that moves after the sweep read it as stale and before it acts on it.

use codetrial::recording::{RecordingState, claim_webhook_event, sweep_recordings};

use crate::lifecycle::{harness, move_to, recorded, start_live, state_of};

/// The file of a completed egress arrives while the sweep is busy: the row is
/// `transferring` and queued by the time the sweep reaches it. Failing it as
/// abandoned loses the delivery, whose cleanup then deletes a sound recording.
///
/// The kill switch ends that row all the same.
///
/// The webhook is a trigger on the ledger pruning, which every sweep does
/// between reading its stale rows and acting on them.
#[tokio::test]
async fn a_row_that_moved_during_the_sweep_is_not_abandoned() {
    for (label, kill_switch, state, stops) in [
        ("moved-mid-sweep", false, RecordingState::Transferring, 0),
        ("killed-mid-sweep", true, RecordingState::Failed, 1),
    ] {
        let (scratch, accounts, provider, clock, mut recorder) = harness(label);
        start_live(&accounts, &recorder, "EG_1");
        move_to(
            &accounts,
            &recorder,
            "rec-1",
            RecordingState::Finalizing,
            None,
        );
        claim_webhook_event(&accounts, "EV_old", 0).unwrap();
        clock.advance(codetrial::recording::EVENT_RETENTION_SECONDS + 1);
        let now = codetrial::recording::Clock::now(clock.as_ref());
        scratch.batch(&format!(
            "CREATE TRIGGER egress_completes AFTER DELETE ON recording_events
             BEGIN
                 UPDATE recordings
                 SET state = 'transferring', stopped_at = {now}, updated_at = {now};
                 INSERT INTO delivery_queue (recording_id, run_after, created_at, updated_at)
                 VALUES ('rec-1', {now}, {now}, {now});
             END;"
        ));

        recorder.config.kill_switch = kill_switch;
        let outcome = sweep_recordings(&accounts, &recorder).await;
        assert_eq!(state_of(&accounts, "rec-1"), state);
        assert_eq!(outcome.failed, stops);
        assert_eq!(provider.stops().len(), stops);
        assert_eq!(
            recorded(&accounts, "rec-1").error.as_deref(),
            kill_switch.then_some("kill_switch")
        );
    }
}
