//! The delivery queue: the work between a recording that has a file and one
//! that has been handed to the person it belongs to.
//!
//! One row per recording that still owes a delivery, and none for one that does
//! not. Success deletes the row; giving up deletes it too, because
//! `recordings.state` and `recordings.error` are where an outcome lives and a
//! queue that kept its own history would be a second answer that can disagree.

use std::ops::ControlFlow;
use std::sync::Arc;

use rusqlite::{OptionalExtension, named_params};

use crate::accounts::{Accounts, blocking};

use super::store::{
    CONSENT_PRESENT, CREATE_UNSETTLED, DELIVERY_CLAIM_SECONDS, REOPENABLE, on_row, recording_row,
    transition_on,
};
use super::{
    Clock, DeliveryProvider, Failure, Recorder, Recording, RecordingState, audit, deliver_recording,
};

const DROP_CLAIMED: &str = "DELETE FROM delivery_queue WHERE recording_id = ?1 AND claim = ?2";

/// Three attempts, at zero, one minute and five. The first is the delivery
/// itself; a Drive call that failed twice in six minutes is failing for a
/// reason another minute will not fix, and the bytes are still in the staging
/// bucket for an operator to retry deliberately.
pub const DELIVERY_ATTEMPTS: i64 = 3;
pub const DELIVERY_BACKOFF_SECONDS: [i64; 2] = [60, 300];

/// Put a recording in line for delivery.
///
/// Called when a recording reaches `transferring`, and idempotent: a webhook
/// LiveKit sent twice must not become two deliveries. `run_after` is now,
/// because the first attempt is the delivery itself rather than a retry.
pub fn enqueue_delivery(accounts: &Accounts, recording_id: &str, now: i64) -> rusqlite::Result<()> {
    accounts
        .wrote(
            "
        INSERT INTO delivery_queue (recording_id, attempts, run_after, created_at, updated_at)
        VALUES (?1, 0, ?2, ?2, ?2)
        ON CONFLICT (recording_id) DO NOTHING
        ",
            (recording_id, now),
        )
        .map(drop)
}

/// Take one due row, or nothing.
///
/// The claim and the attempt count move in the same statement as the selection,
/// so two workers cannot both take the same row: SQLite serializes the writes,
/// and the second one finds a row whose `claimed_at` no longer matches what it
/// selected on.
///
/// Rows are due when `run_after` has passed and they are either unclaimed or
/// claimed longer ago than a delivery can take. The recording itself is read
/// back with the claim, because a queue row on its own says nothing about what
/// to deliver.
///
/// Nor while the recording's last Drive create may still land. The retry would
/// search for its file before creating one, and a search that ran before
/// Drive finished would make a second file and leave the first to nobody.
pub fn claim_delivery(
    accounts: &Accounts,
    now: i64,
) -> rusqlite::Result<Option<(Recording, String)>> {
    accounts.transaction(|transaction| {
        // The claim is a fresh token every time, so a worker whose claim
        // expired cannot finish or reschedule the row its replacement now
        // holds: its writes name a claim the row no longer has. A failure here
        // is the system's random source, which is not a condition to deliver
        // through: without a token this claim could be written over by the
        // worker it replaced.
        let claim = crate::accounts::random_token(16).map_err(crate::accounts::unwritable)?;
        let claimed: Option<String> = transaction
            .query_row(
                &format!(
                    "
        UPDATE delivery_queue
        SET claimed_at = :now, claim = :claim, attempts = attempts + 1, updated_at = :now
        WHERE recording_id = (
            SELECT recording_id FROM delivery_queue
            WHERE run_after <= :now
              AND (claimed_at IS NULL OR claimed_at <= :claim_floor)
              AND NOT EXISTS (
                  SELECT 1 FROM recordings
                  WHERE recordings.id = delivery_queue.recording_id AND {CREATE_UNSETTLED}
              )
            ORDER BY run_after
            LIMIT 1
        )
        RETURNING recording_id
        "
                ),
                named_params! {
                    ":now": now,
                    ":claim": &claim,
                    ":claim_floor": now - DELIVERY_CLAIM_SECONDS,
                },
                |row| row.get(0),
            )
            .optional()?;
        let Some(recording_id) = claimed else {
            return Ok(None);
        };
        let recording = recording_row(transaction, &recording_id).optional()?;
        Ok(recording.map(|recording| (recording, claim)))
    })
}

/// The row is done with, whichever way it ended.
///
/// Named with the claim it was done under. A worker whose claim expired while
/// it worked would otherwise delete the row its replacement is holding, and the
/// replacement's delivery would finish into a queue that had forgotten it.
pub fn finish_delivery_work(
    accounts: &Accounts,
    recording_id: &str,
    claim: &str,
) -> rusqlite::Result<()> {
    accounts
        .wrote(DROP_CLAIMED, (recording_id, claim))
        .map(drop)
}

/// Release a failed claim so the next attempt can happen later.
///
/// Returns whether there is another attempt. When there is not, the row is gone
/// and the caller is the one that has to fail the recording: a queue row for a
/// delivery nobody will attempt again is work that never happens, and the
/// sweeper would eventually abandon the recording with a less useful reason.
pub fn reschedule_delivery(
    accounts: &Accounts,
    recording_id: &str,
    claim: &str,
    error: &str,
    now: i64,
) -> rusqlite::Result<Reschedule> {
    accounts.transaction(|transaction| {
        // One transaction, because the read and the write are one decision: a
        // row reclaimed between them would be read as this worker's and written
        // as somebody else's.

        // Under this claim, or not at all. A row that has been reclaimed is
        // somebody else's work now, and rescheduling it would push their
        // attempt into the future for a failure that was not theirs.
        let attempts: Option<i64> = transaction
            .query_row(
                "SELECT attempts FROM delivery_queue WHERE recording_id = ?1 AND claim = ?2",
                (recording_id, claim),
                |row| row.get(0),
            )
            .optional()?;

        // Not this worker's row any more: it was reclaimed while this attempt
        // ran, or finished by somebody else. Saying "exhausted" here would fail
        // a recording another worker is in the middle of delivering, and take
        // its Drive file with it.
        let Some(attempts) = attempts else {
            return Ok(Reschedule::NotOurs);
        };
        let Some(backoff) = usize::try_from(attempts.max(1) - 1)
            .ok()
            .and_then(|index| DELIVERY_BACKOFF_SECONDS.get(index))
        else {
            // The row stays, still claimed. Deleting it here would leave a
            // `transferring` recording with an empty queue until the caller
            // fails it, which is exactly what the sweeper's repair looks for:
            // it would queue the row again and the next claim would reopen it,
            // turning an operator-only retry into an automatic one. The caller
            // deletes it in the transaction that fails the recording.
            return Ok(Reschedule::Exhausted);
        };

        // The claim is released even when this attempt may have sent a Drive
        // create whose answer it never read. The wait for that file is the
        // recording's, not this row's: the claim reads it before handing the
        // retry out, and a deletion reads it after the last attempt has dropped
        // the row.
        transaction.execute(
            "
        UPDATE delivery_queue
        SET claimed_at = NULL, claim = NULL, run_after = ?2, error = ?3, updated_at = ?4
        WHERE recording_id = ?1 AND claim = ?5
        ",
            (recording_id, now + backoff, error, now, claim),
        )?;
        Ok(Reschedule::Again)
    })
}

/// What became of a failed attempt. Three answers, because the caller does
/// something different with each and a bool could only carry two.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reschedule {
    /// Due again after the backoff.
    Again,
    /// Out of attempts. The caller fails the recording.
    Exhausted,
    /// The row is somebody else's now. The caller does nothing at all.
    NotOurs,
}

/// What one pass of the delivery queue did, for the caller to log.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DeliveryOutcome {
    pub delivered: usize,
    pub retrying: usize,
    pub failed: usize,
}

/// Work the queue until there is nothing due.
///
/// This is what makes completion asynchronous: the webhook that ends a
/// recording queues the delivery and answers, and the upload happens here,
/// under a claim, with a schedule behind it.
pub async fn run_delivery_queue(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
) -> DeliveryOutcome {
    let mut outcome = DeliveryOutcome::default();
    loop {
        let now = recorder.clock.now();
        let claimed = {
            let accounts = Arc::clone(accounts);
            match blocking(move || claim_delivery(&accounts, now)).await {
                Ok(claimed) => claimed,
                Err(error) => {
                    eprintln!("WARNING: the delivery queue could not read its work: {error}");
                    return outcome;
                }
            }
        };
        let Some((recording, claim)) = claimed else {
            return outcome;
        };
        if deliver_claimed(
            accounts,
            recorder,
            delivery,
            recording,
            &claim,
            &mut outcome,
        )
        .await
        .is_break()
        {
            return outcome;
        }
    }
}

/// One claimed row, from reopening it to releasing it.
///
/// `Break` stops the whole pass rather than this row: it is the database
/// failing to answer, and the next row would ask it the same question. A row
/// this gives up on leaves its claim to expire, which is what makes a later
/// pass pick it up again.
async fn deliver_claimed(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
    recording: Recording,
    claim: &str,
    outcome: &mut DeliveryOutcome,
) -> ControlFlow<()> {
    let Some(recording) = reopen_if_asked(accounts, recorder, recording, claim).await? else {
        return ControlFlow::Continue(());
    };

    // A row that left `transferring` while it waited: a withdrawal, a kill
    // switch, an operator. Its media is somebody else's problem now, and
    // delivering it would hand out a file that has been recalled.
    if recording.state != RecordingState::Transferring {
        release_claim(accounts, &recording.id, claim).await;
        return ControlFlow::Continue(());
    }

    // Read from the row rather than from the account, and read now rather than
    // at start: the address was copied into the row when the recording began,
    // which is the address the candidate consented with.
    let recipient = on_row(accounts, &recording.id, recipient_of).await;
    let recipient = match recipient {
        Ok(Some(recipient)) => recipient,

        // A read that failed is a bad moment for the database, not a recording
        // without an address. The claim is left to expire, which is what makes
        // the next pass pick this row up again.
        Err(error) => {
            eprintln!("WARNING: a delivery could not read its recipient: {error}");
            return ControlFlow::Break(());
        }

        // No address on a `transferring` row is a state the schema's own
        // `CHECK` does not have, so this is a row somebody wrote around it.
        // There is nobody to share with and no retry that invents one, so it is
        // failed with the code an operator can act on.
        Ok(None) => {
            let step = ("step", "recipient");
            fail_and_release(accounts, recorder, &recording.id, claim, outcome, step).await;
            return ControlFlow::Continue(());
        }
    };

    let delivered =
        deliver_recording(accounts, recorder, delivery, &recording, &recipient, claim).await;
    let Err(failure) = delivered else {
        outcome.delivered += 1;
        release_claim(accounts, &recording.id, claim).await;
        return ControlFlow::Continue(());
    };

    let again = {
        let reason = failure.as_str();
        let claim = claim.to_string();

        // Read again rather than reused. The claim was taken before the upload,
        // and an attempt that took longer than the backoff would schedule its
        // retry in the past.
        let failed_at = recorder.clock.now();
        on_row(accounts, &recording.id, move |accounts, id| {
            reschedule_delivery(accounts, id, &claim, reason, failed_at)
        })
        .await
    };
    match again {
        Ok(Reschedule::Again) => {
            outcome.retrying += 1;
            return ControlFlow::Continue(());
        }

        // Reclaimed while this attempt ran, or already finished. Failing the
        // recording here would stop a delivery another worker is in the middle
        // of and delete the file it uploaded.
        Ok(Reschedule::NotOurs) => return ControlFlow::Continue(()),
        Ok(Reschedule::Exhausted) => {}
        Err(error) => {
            eprintln!("WARNING: a delivery could not be rescheduled: {error}");
            return ControlFlow::Continue(());
        }
    }

    // Out of attempts, or a queue row that has gone. The recording is failed
    // here rather than left for the sweeper, because `drive_failed` says what
    // an operator can do about it and `abandoned` does not.
    let attempts = ("attempts", &*DELIVERY_ATTEMPTS.to_string());
    fail_and_release(accounts, recorder, &recording.id, claim, outcome, attempts).await;
    ControlFlow::Continue(())
}

/// A delivery an operator asked for again.
///
/// `retry_delivery` is the recovery `drive_failed` names, and this is where it
/// happens: the row goes back to `transferring` and the attempt runs like any
/// other. The guard is in the statement rather than in the transition table,
/// because "failed for this one reason" is not a state the table has and giving
/// it one would make every other failure re-openable too.
///
/// A database error breaks the pass. Releasing the claim would delete the
/// retry before the worker could determine its outcome.
async fn reopen_if_asked(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: Recording,
    claim: &str,
) -> ControlFlow<(), Option<Recording>> {
    // The operator can retry after a partial deletion or a tombstone.
    if !matches!(
        recording.state,
        RecordingState::Failed | RecordingState::CleanupFailed | RecordingState::Deleted
    ) {
        return ControlFlow::Continue(Some(recording));
    }
    let reopened = {
        let clock = Arc::clone(&recorder.clock);
        let claim = claim.to_owned();
        on_row(accounts, &recording.id, move |accounts, id| {
            reopen_delivery(accounts, clock.as_ref(), id, &claim)
        })
        .await
    };
    match reopened {
        Ok(reopened) => ControlFlow::Continue(reopened),
        Err(error) => {
            eprintln!("WARNING: a delivery retry could not be reopened: {error}");
            ControlFlow::Break(())
        }
    }
}

/// Drops the queue row without touching the recording.
async fn release_claim(accounts: &Arc<Accounts>, recording_id: &str, claim: &str) {
    let claim = claim.to_string();
    let _ = on_row(accounts, recording_id, move |accounts, id| {
        finish_delivery_work(accounts, id, &claim)
    })
    .await;
}

/// Fails the recording and drops its queue row, and counts and audits the
/// failure when this call is the one that moved it. `detail` is what the audit
/// line says beyond the reason.
///
/// A database that cannot write it leaves the row queued and the next pass
/// tries again. That is the right answer for a moment of trouble and no answer
/// at all for a database that stays broken, which is a condition nothing else
/// here survives either.
async fn fail_and_release(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording_id: &str,
    claim: &str,
    outcome: &mut DeliveryOutcome,
    detail: (&str, &str),
) {
    let clock = Arc::clone(&recorder.clock);
    let claim = claim.to_string();
    let moved = on_row(accounts, recording_id, move |accounts, id| {
        fail_claimed(accounts, clock.as_ref(), id, &claim)
    })
    .await;
    match moved {
        Ok(true) => {
            outcome.failed += 1;
            audit(
                "recording_failed",
                recording_id,
                &[
                    ("reason", Failure::Drive.as_str()),
                    ("recovery", Failure::Drive.recovery()),
                    detail,
                ],
            );
        }
        Ok(false) => {}
        Err(error) => {
            eprintln!("WARNING: a failed delivery could not be written down: {error}");
        }
    }
}

/// One transaction, for two readers of the pair. A `transferring` recording
/// with an empty queue is what the sweeper's repair looks for, and it would
/// queue an attempt nobody authorized. And a claim that lapsed is somebody
/// else's delivery, which this must not fail.
fn fail_claimed(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    claim: &str,
) -> rusqlite::Result<bool> {
    accounts.transaction(|transaction| {
        let ours = transaction.execute(DROP_CLAIMED, (recording_id, claim))?;
        if ours == 0 {
            return Ok(false);
        }
        let moved = transition_on(
            transaction,
            clock.now(),
            recording_id,
            |_, _| true,
            RecordingState::Failed,
            Some(Failure::Drive.as_str()),
        )?;
        Ok(matches!(moved, Some((_, true))))
    })
}

/// Queue any `transferring` recording the queue does not know about.
///
/// Idempotent and cheap: the insert names rows the queue is missing, so a
/// database where nothing went wrong writes nothing.
pub fn requeue_orphaned_deliveries(accounts: &Accounts, now: i64) -> rusqlite::Result<usize> {
    accounts.with(|connection| {
        connection.execute(
            "
        INSERT INTO delivery_queue (recording_id, attempts, run_after, created_at, updated_at)
        SELECT id, 0, ?1, ?1, ?1 FROM recordings
        WHERE state = 'transferring'
          AND id NOT IN (SELECT recording_id FROM delivery_queue)
        ",
            [now],
        )
    })
}

/// Put a recording that failed its delivery back in line for one.
///
/// Only from `failed` with `drive_failed`, and only while the media is still
/// there: a tombstoned row has nothing to deliver, and a recording that failed
/// for any other reason has no file in the staging bucket to try again with.
/// Nor once a deletion has claimed it by writing its `expires_at`: that
/// deletion is already taking the file this attempt would share.
///
/// Returns the reopened row or consumes the claimed retry on refusal.
/// A worker whose claim has been replaced leaves both rows alone.
pub fn reopen_delivery(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    claim: &str,
) -> rusqlite::Result<Option<Recording>> {
    // Keep the refusal and its cause in one transaction. An operator can
    // otherwise expire the row between the failed update and the read.
    let (recording, expired) = accounts.transaction(|connection| {
        let moved = connection.execute(
            &format!(
                "
        UPDATE recordings
        SET state = 'transferring', updated_at = ?2
        WHERE id = ?1 AND {REOPENABLE}
          AND {CONSENT_PRESENT}
          AND EXISTS (SELECT 1 FROM delivery_queue
                      WHERE recording_id = recordings.id AND claim = ?3)
        "
            ),
            (recording_id, clock.now(), claim),
        )?;
        if moved == 0 {
            // Only the worker that consumed the retry can report its refusal. A
            // failed delete leaves the claim to expire without an audit.
            let removed = connection.execute(DROP_CLAIMED, (recording_id, claim))?;
            if removed == 0 {
                return Ok((None, false));
            }
            let expired: bool = connection.query_row(
                &format!(
                    "SELECT EXISTS (
                    SELECT 1 FROM recordings
                    WHERE id = ?1 AND deleted_by = 'operator' AND error = ?2
                      AND (state = 'deleted'
                           OR ({CONSENT_PRESENT}
                               AND (state = 'cleanup_failed'
                                    OR (state = 'failed' AND expires_at IS NOT NULL))))
                )"
                ),
                (recording_id, Failure::Drive.as_str()),
                |row| row.get(0),
            )?;
            return Ok((None, expired));
        }
        Ok((Some(recording_row(connection, recording_id)?), false))
    })?;
    if expired {
        audit(
            "recording_delivery_reopen_refused",
            recording_id,
            &[("reason", Failure::Drive.as_str()), ("by", "operator")],
        );
    } else if recording.is_some() {
        audit(
            "recording_delivery_reopened",
            recording_id,
            &[("reason", Failure::Drive.as_str())],
        );
    }
    Ok(recording)
}

fn recipient_of(accounts: &Accounts, recording_id: &str) -> rusqlite::Result<Option<String>> {
    accounts.with(|connection| {
        connection.query_row(
            "SELECT recipient_email FROM recordings WHERE id = ?1",
            [recording_id],
            |row| row.get(0),
        )
    })
}

#[cfg(test)]
#[path = "../../tests/unit/recording/queue.rs"]
mod tests;
