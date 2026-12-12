//! Deleting a recording's media, and the tombstone row that outlives it.

use std::sync::Arc;

use rusqlite::{OptionalExtension, named_params};

use crate::accounts::{Accounts, blocking};

use super::store::{
    CREATE_UNSETTLED, DELETABLE_STATES, DELIVERY_CLAIM_SECONDS, FORGET_DRIVE_FILE, Handle,
    clear_handle,
};
use super::{
    Clock, DeliveryProvider, Failure, Recorder, Recording, RecordingState, audit, gcs_object_path,
    transition,
};

/// One step of releasing a recording's media: what to ask the provider for, and
/// the handle the row stops naming once that lands.
///
/// The call is named rather than built. `DeliveryProvider` returns boxed
/// futures that happen to be lazy today, so building all three up front would
/// work, but nothing in the trait says an implementation cannot do its work
/// before it boxes anything. Deleting the file before the revoke landed is not
/// a failure worth resting on that.
struct Release<'a> {
    // `'static` and `Copy`: both cross into the blocking pool, which takes only
    // what it can own, and neither is anything a caller passed.
    step: &'static str,
    clear_step: &'static str,
    handle: Handle,
    call: Call<'a>,
}

/// Which provider call a [`Release`] makes when its turn comes.
enum Call<'a> {
    Revoke {
        drive_file_id: &'a str,
        permission_id: &'a str,
    },
    DeleteFile(&'a str),
    DeleteObject(&'a str),
}

/// Revokes, deletes, and tombstones, in that order.
///
/// A failure anywhere is `cleanup_failed`, which is terminal for the pipeline
/// and an alert for a person: the media outlived the attempt to delete it, and
/// nothing automatic is going to fix that.
pub async fn delete_recording(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
    recording: &Recording,
    deleted_by: &str,
) -> Result<RecordingState, String> {
    // The list this row came from was read before any of it was deleted, and a
    // retry can reopen the row in between. Deleting the Drive file under that
    // delivery and tombstoning a `transferring` row is the outcome this claim
    // refuses: one side's conditional write lands and the other's does not. A
    // retry that has already finished leaves the row `ready` or `failed` again,
    // so the claim also asks that the row was not written since.
    let claimed = {
        let accounts = Arc::clone(accounts);
        let now = recorder.clock.now();
        let (id, read_at) = (recording.id.clone(), recording.updated_at);
        blocking(move || claim_for_deletion(&accounts, now, &id, read_at)).await
    };
    let Held {
        drive_file_id,
        drive_permission_id,
        gcs_object,
        create_sent,
        create_unsettled: waiting_for_drive,
    } = match claimed {
        Ok(Claim::Taken(held)) => held,
        Ok(Claim::Refused(state)) => return Ok(state),
        Err(error) => return Err(format!("could not claim the recording: {error}")),
    };

    // An unnamed Drive file can be a metadata creation whose response was lost,
    // or an upload started by an older version. While a create the row sent may
    // still land, an empty search would race it, whether or not the delivery
    // still has a queue row: the last attempt drops its row and can still be
    // the one whose create Drive finishes. `waiting_for_drive` is that wait.
    //
    // A wait an earlier pass started. That pass deleted the staged object,
    // cleared its column and said the deletion waits; repeating both on every
    // pass of the sweep until the create settles asked storage for a `404` each
    // minute and buried the one line that mattered among copies of it.
    if waiting_for_drive && gcs_object.is_none() {
        return Ok(recording.state);
    }

    // A search is owed for a row that names no file and staged an object, or
    // sent a create. A search that fails still lets the staged object go, since
    // it is candidate media and a Drive outage or a missing scope is no reason
    // to keep it, but the column stays: for a row that sent no create it is the
    // only thing that says a search is still owed. The row ends
    // `cleanup_failed` with the search's error, and the next pass searches
    // again and repeats the object's deletion, whose `404` counts as done.
    let mut failed = None;
    let search_owed = drive_file_id.is_none() && (gcs_object.is_some() || create_sent);
    let found = if search_owed && !waiting_for_drive {
        delivery
            .find_file(&recording.id)
            .await
            .unwrap_or_else(|error| {
                failed = Some(("find_file", error));
                None
            })
    } else {
        None
    };
    let drive_file_id = drive_file_id.or(found);

    // Three steps, each written down as it succeeds. One call covering all
    // three records nothing between them, so a revoke that worked and a file
    // deletion that did not could only be retried from the start: the row still
    // named a permission that was already gone, and the retry's revoke failed
    // on it forever. Clearing each handle as its step lands makes the row the
    // progress, and every step idempotent by construction, because a handle
    // that is null is a step nothing repeats. The object is the one exception:
    // see below.
    let mut releases = Vec::new();
    if let (Some(file_id), Some(permission_id)) =
        (drive_file_id.as_deref(), drive_permission_id.as_deref())
    {
        releases.push(Release {
            step: "revoke",
            clear_step: "clear_permission",
            handle: Handle::DrivePermission,
            call: Call::Revoke {
                drive_file_id: file_id,
                permission_id,
            },
        });
    }
    if let Some(file_id) = drive_file_id.as_deref() {
        releases.push(Release {
            step: "delete_file",
            clear_step: "clear_file",
            handle: Handle::DriveFile,
            call: Call::DeleteFile(file_id),
        });
    }

    // The column is written when a delivery stages the object, but egress
    // writes the file from the moment it starts. A recording withdrawn before
    // any delivery has no column and still has bytes in the bucket, at the path
    // the id derives; a 404 on a file that never landed counts as done.
    //
    // So this step is pushed on every pass whatever the column holds, and must
    // stay unconditional: a retry after `clear_object` landed deletes the
    // derived path again and takes the 404 as done. The one pass that skips it
    // is inside a wait an earlier pass started, which returned above, and the
    // pass that ends the wait deletes the derived path again. It also means
    // deleting a row that never had media calls storage, so it needs the
    // storage token.
    let gcs_object =
        gcs_object.unwrap_or_else(|| gcs_object_path(&recorder.config.gcs_prefix, &recording.id));
    releases.push(Release {
        step: "delete_object",
        clear_step: "clear_object",
        handle: Handle::GcsObject,
        call: Call::DeleteObject(&gcs_object),
    });

    for Release {
        step,
        clear_step,
        handle,
        call,
    } in releases
    {
        let made = match call {
            Call::Revoke {
                drive_file_id,
                permission_id,
            } => delivery.revoke(drive_file_id, permission_id).await,
            Call::DeleteFile(drive_file_id) => delivery.delete_file(drive_file_id).await,
            Call::DeleteObject(gcs_object) => delivery.delete_object(gcs_object).await,
        };
        if let Err(error) = made {
            // After a failed search the search's error is the one reported: it
            // is what the next pass has to get past.
            failed.get_or_insert((step, error));
            break;
        }

        // After a failed search the staged object handle also records the
        // search still owed. While a create is waited on, its time records that
        // instead, so the object's handle is cleared like any other and the
        // next pass knows the object is gone.
        if failed.is_some() {
            continue;
        }
        let accounts = Arc::clone(accounts);
        let id = recording.id.clone();
        if let Err(error) = blocking(move || clear_handle(&accounts, &id, handle)).await {
            // The handle is gone from the provider and the row still names it.
            // Reported rather than swallowed: the next pass repeats a call that
            // will `404`, which is harmless, and an operator reading
            // `cleanup_failed` learns the database is the thing that is broken.
            failed = Some((clear_step, error.to_string()));
            break;
        }
    }

    if let Some((step, error)) = failed {
        let error = format!("{step}: {error}");

        if fail_cleanup(accounts, recorder, &recording.id, Failure::Cleanup).await {
            audit(
                "recording_cleanup_failed",
                &recording.id,
                &[
                    ("step", step),
                    ("error", &error),
                    ("reason", Failure::Cleanup.as_str()),
                    ("action", Failure::Cleanup.recovery()),
                ],
            );
        }
        return Err(error);
    }
    if waiting_for_drive {
        // Said out loud, because the contract promises a withdrawal deletes at
        // once and the sweep counts this as nothing. Once per wait, by the pass
        // that starts it. The wait is bounded by the claim window counted from
        // the create: an older one no longer defers.
        audit(
            "recording_deletion_deferred",
            &recording.id,
            &[("by", deleted_by), ("reason", "drive_create_unsettled")],
        );
        return Ok(recording.state);
    }

    let tombstoned = {
        let accounts = Arc::clone(accounts);
        let clock = Arc::clone(&recorder.clock);
        let id = recording.id.clone();
        let deleted_by = deleted_by.to_string();
        blocking(move || tombstone(&accounts, clock.as_ref(), &id, &deleted_by)).await
    };

    match tombstoned {
        Ok(Tombstone::Written) => {}

        // Somebody else's deletion, not this one's. Reporting
        // `recording_deleted` for it would put two deletions in the log for one
        // file.
        Ok(Tombstone::AlreadyDeleted) => return Ok(RecordingState::Deleted),

        // A start the provider was still answering named its job after the
        // claim. The row keeps the room the orphan sweep stops that job by, and
        // stays claimed, so the pass after the stop deletes what the job wrote
        // meanwhile.
        Ok(Tombstone::JobRunning(state)) => return Ok(state),
        Err(error) => {
            // The media is gone and the row still says otherwise, holding the
            // recipient address and handles for files that no longer exist.
            // That is a person's problem, and the row has to say so rather than
            // sitting in `ready` describing a recording nobody can watch.
            if fail_cleanup(accounts, recorder, &recording.id, Failure::Tombstone).await {
                audit(
                    "recording_cleanup_failed",
                    &recording.id,
                    &[
                        ("step", "tombstone"),
                        ("error", &error.to_string()),
                        ("reason", Failure::Tombstone.as_str()),
                        ("action", Failure::Tombstone.recovery()),
                        ("media", "already_deleted"),
                    ],
                );
            }
            return Err(format!("the deletion could not be written down: {error}"));
        }
    }
    audit("recording_deleted", &recording.id, &[("by", deleted_by)]);
    Ok(RecordingState::Deleted)
}

/// Moves a recording to `cleanup_failed`, and says whether this call is the one
/// that moved it.
///
/// The transition first, and the audit line only for whoever gets `true`. A
/// concurrent deletion can win, and a line telling an operator that cleanup
/// failed for a row that is `deleted` sends them looking for a file that is not
/// there.
async fn fail_cleanup(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording_id: &str,
    failure: Failure,
) -> bool {
    let accounts = Arc::clone(accounts);
    let clock = Arc::clone(&recorder.clock);
    let id = recording_id.to_string();
    let moved = blocking(move || {
        transition(
            &accounts,
            clock.as_ref(),
            &id,
            RecordingState::CleanupFailed,
            Some(failure.as_str()),
        )
    })
    .await;
    matches!(moved, Ok(Some((_, true))))
}

/// What a deletion claim found.
enum Claim {
    Taken(Held),
    /// The row is in this state instead; a missing row counts as deleted.
    Refused(RecordingState),
}

/// The media handles a claimed row names, read in the claim's own statement.
struct Held {
    drive_file_id: Option<String>,
    drive_permission_id: Option<String>,
    gcs_object: Option<String>,
    /// The row sent a Drive create and never recorded the file it made.
    create_sent: bool,
    /// That create may still finish a file the row does not name, as
    /// [`CREATE_UNSETTLED`] says.
    create_unsettled: bool,
}

/// Takes the row for a deletion and reads the handles it names in the same
/// statement, or says which state it is in instead.
///
/// The claim is a deadline on the row, now unless it already had one, and
/// `reopen_delivery` refuses a row that has one, so a retry and a deletion
/// cannot both proceed. A row outside the states retention deletes from was
/// reopened, or deleted by another pass, after the caller read it. A row whose
/// `updated_at` is no longer `read_at` was written after the caller read it:
/// a retry that delivered it again, or failed it again and so restarted its
/// retention window, and the caller's reason to delete it no longer holds.
///
/// In a transaction, because `query_row` takes the returned row and resets the
/// statement without stepping it to the end. Outside one, the commit happens
/// at that reset, and its error is dropped with the statement: a claim that
/// rolled back would read as taken.
fn claim_for_deletion(
    accounts: &Accounts,
    now: i64,
    recording_id: &str,
    read_at: i64,
) -> rusqlite::Result<Claim> {
    accounts.transaction(|connection| {
        let held = connection
            .query_row(
                &format!(
                    "
        UPDATE recordings
        SET expires_at = COALESCE(expires_at, :now)
        WHERE id = :id AND deleted_at IS NULL
          AND state IN {DELETABLE_STATES} AND updated_at = :read_at
        RETURNING drive_file_id, drive_permission_id, gcs_object,
            drive_create_sent_at IS NOT NULL, {CREATE_UNSETTLED}
        "
                ),
                named_params! {
                    ":id": recording_id,
                    ":now": now,
                    ":read_at": read_at,
                    ":claim_floor": now - DELIVERY_CLAIM_SECONDS,
                },
                |row| {
                    Ok(Held {
                        drive_file_id: row.get(0)?,
                        drive_permission_id: row.get(1)?,
                        gcs_object: row.get(2)?,
                        create_sent: row.get(3)?,
                        create_unsettled: row.get(4)?,
                    })
                },
            )
            .optional()?;
        if let Some(held) = held {
            return Ok(Claim::Taken(held));
        }
        let state: Option<String> = connection
            .query_row(
                "SELECT state FROM recordings WHERE id = ?1",
                [recording_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(Claim::Refused(
            state
                .as_deref()
                .and_then(RecordingState::parse)
                .unwrap_or(RecordingState::Deleted),
        ))
    })
}

/// What a tombstone write found.
enum Tombstone {
    Written,
    AlreadyDeleted,
    /// The row names an Egress job not confirmed stopped, and is in this
    /// state.
    JobRunning(RecordingState),
}

/// Clears identifying fields and replay events in the same transaction.
/// The schema's CHECK also refuses a tombstone retaining a recipient address.
///
/// Refused while the row names a job not confirmed stopped: the room name it
/// clears is the only thing the orphan sweep stops that job with.
fn tombstone(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    deleted_by: &str,
) -> rusqlite::Result<Tombstone> {
    let now = clock.now();
    accounts.transaction(|transaction| {
        let running: Option<String> = transaction
            .query_row(
                "
        SELECT state FROM recordings
        WHERE id = ?1 AND deleted_at IS NULL
          AND egress_id IS NOT NULL AND stopped_at IS NULL
        ",
                [recording_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(state) = running.as_deref().and_then(RecordingState::parse) {
            return Ok(Tombstone::JobRunning(state));
        }
        let changed = transaction.execute(
            &format!(
                "
        UPDATE recordings
        SET state = 'deleted',
            deleted_at = ?2,
            deleted_by = ?3,
            room_name = NULL,
            recipient_email = NULL,
            gcs_object = NULL,
            {FORGET_DRIVE_FILE},
            drive_permission_id = NULL,
            drive_permission_expires_at = NULL,
            updated_at = ?2
        WHERE id = ?1 AND deleted_at IS NULL
        "
            ),
            (recording_id, now, deleted_by),
        )?;

        // The replay goes with the media, in the same write. The consent
        // disclosure promises deletion, and a replay is the interview without
        // the video: what was said, what was typed, what the tests said.
        // Keeping it after the file is gone keeps the interview.
        transaction.execute(
            "
        DELETE FROM replay_events
        WHERE interview_id = (SELECT interview_id FROM recordings WHERE id = ?1)
        ",
            [recording_id],
        )?;
        Ok(if changed > 0 {
            Tombstone::Written
        } else {
            Tombstone::AlreadyDeleted
        })
    })
}

#[cfg(test)]
#[path = "../../tests/unit/recording/deletion.rs"]
mod tests;
