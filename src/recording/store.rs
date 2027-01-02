use std::sync::Arc;

use rusqlite::OptionalExtension;

use crate::accounts::{Accounts, blocking};

use super::{Clock, Failure, RecordingState};

/// A recording, as the routes and the sweeper read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recording {
    pub id: String,
    pub account_id: i64,
    pub interview_id: String,
    pub room_name: Option<String>,
    pub egress_id: Option<String>,
    pub state: RecordingState,
    pub error: Option<String>,
    pub delete_error: Option<String>,
    pub retries: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

pub(super) const SELECT_RECORDING: &str = "
        SELECT id, account_id, interview_id, room_name, egress_id, state,
               error, retries, created_at, updated_at, delete_error
        FROM recordings
";

/// How long a delivery queue claim is honored before another worker may take
/// the row.
///
/// A worker that died with the process holds its claim forever otherwise, and
/// the recording sits in `transferring` until the sweeper abandons it.
///
/// An hour, which is longer than any upload this pipeline produces: a
/// forty-five minute interview at the configured bitrate is a few hundred
/// megabytes, and even a slow link finishes inside it. The number matters
/// because a claim that expires under a running upload is exactly how two
/// workers end up uploading at once, and the resumable session the first one
/// holds is invisible to the second.
pub const DELIVERY_CLAIM_SECONDS: i64 = 3600;

/// [`RecordingState::is_active`], as an SQL list.
const ACTIVE_STATES: &str = "('starting', 'recording', 'finalizing', 'transferring')";

/// The states retention deletes a recording from, as an SQL list: the pass
/// that picks the rows and the claim that takes one agree on it.
pub(super) const DELETABLE_STATES: &str = "('ready', 'failed', 'cleanup_failed')";

pub(super) const CONSENT_PRESENT: &str = "
    EXISTS (
        SELECT 1 FROM interviews
        WHERE id = recordings.interview_id AND consent_withdrawn_at IS NULL
    )
";

/// A delivery that failed for good and that a retry can still pick up, as an
/// SQL condition on `recordings`, consent aside. A deletion takes a row by
/// writing its `expires_at` and ends it by writing `deleted_at`, and after
/// either the file is going or gone. `reopen_delivery` moves only such a row,
/// and a worker that lost one keeps its grant only for that retry.
///
/// `IS` rather than `=`, so a row with no `error` answers false and not `NULL`
/// where this is read as a column.
pub(super) const REOPENABLE: &str = "
    (state = 'failed' AND error IS 'drive_failed'
        AND deleted_at IS NULL AND expires_at IS NULL)
";

/// The row is still being delivered, as an SQL condition on `recordings`: it is
/// `transferring` and consent is present. Named once, so a statement that
/// carries it, alone or through [`delivery_owns`], cannot keep the state check
/// and drop the consent one.
///
/// Alone, it guards the staged object's path, the read of the handles and the
/// upload's writes. The path is written before any provider call, and the rest
/// runs inside `UPLOAD_DEADLINE`, which a `const` assert keeps shorter than
/// `DELIVERY_CLAIM_SECONDS`, so the claim cannot lapse under them.
pub(super) fn delivery_live() -> String {
    format!("state = 'transferring' AND {CONSENT_PRESENT}")
}

/// [`delivery_live`], and the attempt that bound its claim to `?{param}` still
/// owns the row. Only the placeholder varies per statement.
///
/// The grant, failure and finish writes carry it, since they run after the
/// upload deadline and a worker whose claim lapsed and was taken over must not
/// write over its successor. A refused extension asks it too, to tell a failed
/// attempt from a lost one.
pub(super) fn delivery_owns(param: u8) -> String {
    format!(
        "{live} AND EXISTS (
        SELECT 1 FROM delivery_queue
        WHERE recording_id = recordings.id AND claim = ?{param}
    )",
        live = delivery_live(),
    )
}

/// A Drive create the row sent and never recorded the answer to, recent
/// enough that Drive may still finish the file, on a row that names no file,
/// as an SQL condition on `recordings`. A retry's search before creating and
/// a deletion's search for an unnamed file would both miss that file, so the
/// claim that picks a retry and the claim that takes a deletion read this one
/// fact, and neither needs a queue row to still be there. A row that names a
/// file searches for none: a retry uploads to it and a deletion deletes it.
///
/// A statement that uses it binds `:claim_floor` to its clock's now less
/// [`DELIVERY_CLAIM_SECONDS`]: the claim window, counted from the request
/// rather than from a claim. Drive documents no time by which it finishes a
/// create the client stopped waiting for, which happens after the client's
/// own timeout of a few minutes; an hour is many times that, and is the
/// longest a withdrawal already waited for a claim. Counting it from the send
/// keeps that promise on the path where the queue row is gone, and spends it
/// only where a create was sent.
pub(super) const CREATE_UNSETTLED: &str = "
    (recordings.drive_file_id IS NULL
        AND recordings.drive_create_sent_at IS NOT NULL
        AND recordings.drive_create_sent_at > :claim_floor)
";

pub(super) fn row_to_recording(row: &rusqlite::Row<'_>) -> rusqlite::Result<Recording> {
    let state: String = row.get(5)?;
    Ok(Recording {
        id: row.get(0)?,
        account_id: row.get(1)?,
        interview_id: row.get(2)?,
        room_name: row.get(3)?,
        egress_id: row.get(4)?,

        // An unreadable state is not a state. It comes back as `Failed` rather
        // than panicking, because a row written by a newer binary must not take
        // the sweeper down with it.
        state: RecordingState::parse(&state).unwrap_or(RecordingState::Failed),
        error: row.get(6)?,
        retries: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        delete_error: row.get(10)?,
    })
}

/// Why a start was refused. Each one is a different sentence to the candidate
/// and a different thing for an operator to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartRefusal {
    /// No such interview, not this account's, or consent has been withdrawn.
    NoConsent,
    /// The interview never claimed a room, so there is nothing to record.
    NoRoom,
    KillSwitch,
    /// This account already has a recording the pipeline owes work on.
    AlreadyActive,
    Database,
}

/// The row that says a recording exists, written before the provider is called.
///
/// The `bool` is whether this call inserted the row, and it is the whole answer
/// to "may I call the provider". Two concurrent starts both see a `starting`
/// row with no egress id, and if both treated that as work to do there would be
/// two Egress jobs. Only the caller that inserted it starts; a row whose
/// creator never got that far is the sweeper's.
///
/// Every rule the insert has to obey is inside the insert. Consent, ownership
/// and a claimed room are its `WHERE`; one-per-interview and
/// one-active-per-account are unique indexes. Reading them first and inserting
/// second is serialized by this process's one connection and by nothing across
/// two, and the reads that remain exist only to say *why* an insert that landed
/// nowhere landed nowhere.
pub fn begin_recording(
    accounts: &Accounts,
    clock: &dyn Clock,
    interview_id: &str,
    account_id: i64,
    recording_id: &str,
    recipient_email: &str,
    kill_switch: bool,
) -> Result<(Recording, bool), StartRefusal> {
    let now = clock.now();
    accounts
        .with(|connection| {
            // The switch is read before anything else, including before an
            // existing recording is handed back. An operator who throws it
            // means every start, not only the ones that have not happened yet.
            if kill_switch {
                return Ok(Err(StartRefusal::KillSwitch));
            }

            // Consent, ownership and a claimed room are the insert's own
            // `WHERE`, so nothing can change between checking them and writing.
            let inserted = connection.execute(
                "
        INSERT INTO recordings (
            id, account_id, interview_id, room_name, idempotency_key,
            recipient_email, state, created_at, updated_at
        )
        SELECT ?1, ?2, ?3, interviews.room_name, ?3, ?4, 'starting', ?5, ?5
        FROM interviews
        WHERE interviews.id = ?3
          AND interviews.account_id = ?2
          AND interviews.consent_withdrawn_at IS NULL
          AND interviews.room_name IS NOT NULL
        ",
                (
                    recording_id,
                    account_id,
                    interview_id,
                    recipient_email,
                    now,
                ),
            );
            if inserted.as_ref().is_ok_and(|rows| *rows > 0) {
                return Ok(Ok((recording_row(connection, recording_id)?, true)));
            }

            // From here on, everything is about explaining a refusal. An
            // existing recording for this interview is the common one, and it
            // is not a refusal at all: a repeated start finds the first
            // caller's row rather than making a second Egress job.
            let existing = connection
                .query_row(
                    &format!("{SELECT_RECORDING} WHERE interview_id = ?1"),
                    [interview_id],
                    row_to_recording,
                )
                .optional()?;
            if let Some(existing) = existing {
                return Ok(if existing.account_id == account_id {
                    Ok((existing, false))
                } else {
                    Err(StartRefusal::NoConsent)
                });
            }

            let interview: Option<(Option<String>, Option<i64>)> = connection
                .query_row(
                    "SELECT room_name, consent_withdrawn_at FROM interviews WHERE id = ?1 AND account_id = ?2",
                    (interview_id, account_id),
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((room_name, withdrawn)) = interview else {
                return Ok(Err(StartRefusal::NoConsent));
            };
            if withdrawn.is_some() {
                return Ok(Err(StartRefusal::NoConsent));
            }
            if room_name.is_none() {
                return Ok(Err(StartRefusal::NoRoom));
            }

            let active: i64 = connection.query_row(
                &format!(
                    "SELECT COUNT(*) FROM recordings
                     WHERE account_id = ?1 AND state IN {ACTIVE_STATES}"
                ),
                [account_id],
                |row| row.get(0),
            )?;
            if active > 0 {
                return Ok(Err(StartRefusal::AlreadyActive));
            }

            // The insert obeyed every rule this function knows and still did
            // not land, so whatever stopped it is a database problem rather
            // than a refusal.
            Err(inserted.err().unwrap_or(rusqlite::Error::QueryReturnedNoRows))
        })
        .unwrap_or_else(|error| {
            eprintln!("could not begin a recording: {error}");
            Err(StartRefusal::Database)
        })
}

/// Records the provider's answer.
///
/// The id is written whatever the state, and the state moves only from
/// `starting`. Guarding the id on the state as well was a leak: a stop that
/// landed first left the row in `finalizing`, the id was discarded, and the
/// Egress job it named could no longer be stopped by anything.
///
/// It is never overwritten. A slow first attempt and a sweeper retry can both
/// come back with a job, and the second to arrive must not replace the first:
/// that would leave a job nothing can name. `false` means somebody else's id is
/// already there, or the row was deleted meanwhile and has no room name left
/// to stop it by, and the caller has a job of its own to stop.
pub fn record_egress_id(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    egress_id: &str,
) -> rusqlite::Result<bool> {
    let now = clock.now();
    accounts.with(|connection| {
        let changed = connection.execute(
            "
        UPDATE recordings
        SET egress_id = ?2,
            state = CASE WHEN state = 'starting' THEN 'recording' ELSE state END,
            updated_at = ?3
        WHERE id = ?1 AND egress_id IS NULL AND deleted_at IS NULL
        ",
            (recording_id, egress_id, now),
        )?;
        if changed > 0 {
            return Ok(true);
        }

        // Already ours is not a loss. A retry that adopted the same job, or an
        // answer that arrived twice, should not send the caller off to stop it.
        let current: Option<String> = connection.query_row(
            "SELECT egress_id FROM recordings WHERE id = ?1",
            [recording_id],
            |row| row.get(0),
        )?;
        Ok(current.as_deref() == Some(egress_id))
    })
}

/// Moves a recording, refusing any move the table does not have.
///
/// Returns the state the row is in afterwards and whether this call is what put
/// it there. The state is not always the one that was asked for: a duplicate
/// webhook asks for a transition that has already happened, and the answer to
/// that is the current state rather than an error.
///
/// The `bool` is what makes a concurrent stop safe. Two callers can both find a
/// recording active, and only the one that moved it should talk to the
/// provider; the other has nothing left to do.
pub fn transition(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    next: RecordingState,
    error: Option<&str>,
) -> rusqlite::Result<Option<(RecordingState, bool)>> {
    transition_if(accounts, clock, recording_id, |_, _| true, next, error)
}

/// [`transition`], refused unless the row is still in one of `only_from`.
///
/// For a caller whose news can arrive late about a row somebody else now owns.
/// The table cannot express that: it allows `transferring` to `failed` because
/// the delivery worker needs that move, which also let a provider failure
/// arriving after a completed egress fail a recording whose file was already
/// queued and sound. Reading the state first and then moving would leave the
/// same race in a wider window, so the guard is inside the one closure that
/// already reads and writes under the same lock.
pub fn transition_within(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    only_from: &[RecordingState],
    next: RecordingState,
    error: Option<&str>,
) -> rusqlite::Result<Option<(RecordingState, bool)>> {
    transition_if(
        accounts,
        clock,
        recording_id,
        |state, _| only_from.contains(&state),
        next,
        error,
    )
}

/// [`transition`], refused unless the row is still as `read` found it.
///
/// For the sweeper, whose reason to fail a row is that nothing has written it.
/// Its list is read once and worked through over provider calls that can take
/// minutes, and a webhook that lands meanwhile makes the row somebody's again.
/// The table would still let a `transferring` row fail, and a failed row's
/// media is deleted.
pub(super) fn transition_unchanged(
    accounts: &Accounts,
    clock: &dyn Clock,
    read: &Recording,
    next: RecordingState,
    error: Option<&str>,
) -> rusqlite::Result<Option<(RecordingState, bool)>> {
    transition_if(
        accounts,
        clock,
        &read.id,
        |state, updated_at| state == read.state && updated_at == read.updated_at,
        next,
        error,
    )
}

/// The move itself, made only when `allowed` accepts the state and
/// `updated_at` the row has now.
fn transition_if(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    allowed: impl FnOnce(RecordingState, i64) -> bool,
    next: RecordingState,
    error: Option<&str>,
) -> rusqlite::Result<Option<(RecordingState, bool)>> {
    let now = clock.now();
    accounts.with(|connection| transition_on(connection, now, recording_id, allowed, next, error))
}

/// [`transition_if`] on a connection the caller holds, for a move that is one
/// half of a transaction.
pub(super) fn transition_on(
    connection: &rusqlite::Connection,
    now: i64,
    recording_id: &str,
    allowed: impl FnOnce(RecordingState, i64) -> bool,
    next: RecordingState,
    error: Option<&str>,
) -> rusqlite::Result<Option<(RecordingState, bool)>> {
    let current: Option<(String, i64)> = connection
        .query_row(
            "SELECT state, updated_at FROM recordings WHERE id = ?1",
            [recording_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((current, updated_at)) =
        current.and_then(|(state, updated_at)| Some((RecordingState::parse(&state)?, updated_at)))
    else {
        return Ok(None);
    };

    // Once the media is gone, a failed retry on the derived object path cannot
    // make it need deletion again.
    let retry = current == next
        && next == RecordingState::CleanupFailed
        && error == Some(Failure::Tombstone.as_str());
    if !allowed(current, updated_at) || (!retry && (current == next || !current.may_become(next))) {
        return Ok(Some((current, false)));
    }

    // Guarded on the state it was read in, so two callers racing on one
    // recording cannot both come away believing they moved it.
    let (error, delete_error) = if next == RecordingState::CleanupFailed {
        (None, error)
    } else {
        (error, None)
    };
    let changed = connection.execute(
        "
        UPDATE recordings
        SET state = ?2, error = COALESCE(?3, error), updated_at = ?4,
            delete_error = COALESCE(?6, delete_error)
        WHERE id = ?1 AND state = ?5
          AND (state <> ?2 OR COALESCE(delete_error, error) IS NOT ?6)
        ",
        (
            recording_id,
            next.as_str(),
            error,
            now,
            current.as_str(),
            delete_error,
        ),
    )?;
    if changed > 0 {
        return Ok(Some((next, true)));
    }

    // Somebody else moved it first, so the state to report is theirs and not
    // the one that was asked for. Reporting `next` here told the stop path that
    // a recording was `finalizing` when it had already failed.
    let actual: String = connection.query_row(
        "SELECT state FROM recordings WHERE id = ?1",
        [recording_id],
        |row| row.get(0),
    )?;
    Ok(RecordingState::parse(&actual).map(|state| (state, false)))
}

/// Runs `task` for one recording in the blocking pool, which takes only what it
/// can own.
pub(super) async fn on_row<T, F>(
    accounts: &Arc<Accounts>,
    recording_id: &str,
    task: F,
) -> rusqlite::Result<T>
where
    F: FnOnce(&Accounts, &str) -> rusqlite::Result<T> + Send + 'static,
    T: Send + 'static,
{
    let accounts = Arc::clone(accounts);
    let id = recording_id.to_string();
    blocking(move || task(&accounts, &id)).await
}

/// Every recording the `WHERE` clause `filter` names over `params`.
pub(super) fn recordings_where(
    accounts: &Accounts,
    filter: &str,
    params: impl rusqlite::Params,
) -> rusqlite::Result<Vec<Recording>> {
    accounts.with(|connection| {
        connection
            .prepare(&format!("{SELECT_RECORDING} WHERE {filter}"))?
            .query_map(params, row_to_recording)?
            .collect()
    })
}

/// One recording by id, on a connection the caller holds.
pub(super) fn recording_row(
    connection: &rusqlite::Connection,
    recording_id: &str,
) -> rusqlite::Result<Recording> {
    connection.query_row(
        &format!("{SELECT_RECORDING} WHERE id = ?1"),
        [recording_id],
        row_to_recording,
    )
}

/// The one recording the `WHERE` clause `filter` names over `params`.
fn one_recording(
    accounts: &Accounts,
    filter: &str,
    params: impl rusqlite::Params,
) -> rusqlite::Result<Option<Recording>> {
    accounts.with(|connection| {
        connection
            .query_row(
                &format!("{SELECT_RECORDING} WHERE {filter}"),
                params,
                row_to_recording,
            )
            .optional()
    })
}

pub fn recording_by_id(
    accounts: &Accounts,
    recording_id: &str,
) -> rusqlite::Result<Option<Recording>> {
    accounts.with(|connection| recording_row(connection, recording_id).optional())
}

pub fn recording_for_interview(
    accounts: &Accounts,
    interview_id: &str,
    account_id: i64,
) -> rusqlite::Result<Option<Recording>> {
    one_recording(
        accounts,
        "interview_id = ?1 AND account_id = ?2",
        (interview_id, account_id),
    )
}

/// The recording a room is on now: the newest one still in progress, or the
/// newest of all once none is.
///
/// A pinned development room is handed to one interview after another, so its
/// name stands on several rows and an old one may belong to another account. A
/// finished row still answers, because the recorder has to be told that its
/// replay expired rather than that there was none.
pub fn recording_for_room(
    accounts: &Accounts,
    room_name: &str,
) -> rusqlite::Result<Option<Recording>> {
    one_recording(
        accounts,
        &format!(
            "room_name = ?1
         ORDER BY state IN {ACTIVE_STATES} DESC,
                  created_at DESC, rowid DESC
         LIMIT 1"
        ),
        [room_name],
    )
}

pub fn recording_for_egress(
    accounts: &Accounts,
    egress_id: &str,
) -> rusqlite::Result<Option<Recording>> {
    one_recording(accounts, "egress_id = ?1", [egress_id])
}

/// Rows the pipeline still owes work on that nothing has touched for a while.
///
/// "Touched", not "created": a recording that has been running for forty
/// minutes is a recording, and one whose row has not moved for fifteen is a
/// process that died holding it.
pub fn stale_active(
    accounts: &Accounts,
    older_than: Option<i64>,
) -> rusqlite::Result<Vec<Recording>> {
    // `None` means every active row, which is what the kill switch wants.
    // Written as a null-checked comparison rather than as a sentinel timestamp,
    // because `updated_at <= i64::MAX` reads as a bug even when it is not one.
    //
    // A recording the delivery queue still owes work on is not stale, whatever
    // its `updated_at` says. An upload runs for up to half an hour and touches
    // nothing while it does, and a second delivery waits behind it, so without
    // this the sweeper fails a transfer that is running and the worker then
    // deletes the file it had just uploaded. Every outstanding row, not only
    // the claimed one, for the queued case. The kill switch still takes them,
    // because a kill switch that waited for an upload is not one.
    //
    // A withdrawn recording is not stale either, kill switch or not: the pass
    // over [`withdrawn_active`] owns it, and a row that pass kept because its
    // job could not be looked up would otherwise be failed here by its old
    // `updated_at`, naming no job for anything to stop.
    recordings_where(
        accounts,
        &format!(
            "state IN {ACTIVE_STATES}
          AND (?1 IS NULL OR updated_at <= ?1)
          AND (?1 IS NULL OR id NOT IN (SELECT recording_id FROM delivery_queue))
          AND {CONSENT_PRESENT}"
        ),
        [older_than],
    )
}

/// Recordings the pipeline still owes work on although consent was taken back.
///
/// The route that takes consent back also ends the recording, and this is what
/// is left when it could not: the process died between the two writes, or the
/// second one failed. No age is asked for, since the withdrawal is the reason.
///
/// Each comes with when consent was withdrawn, which is the clock a row whose
/// job cannot be looked up waits by. Withdrawing writes the interview and not
/// the recording, so the row's own `updated_at` can be long past by then.
pub(super) fn withdrawn_active(accounts: &Accounts) -> rusqlite::Result<Vec<(Recording, i64)>> {
    accounts.with(|connection| {
        connection
            .prepare(&format!(
                "SELECT recording.*,
                        (SELECT consent_withdrawn_at FROM interviews
                         WHERE id = recording.interview_id)
                 FROM ({SELECT_RECORDING}
                       WHERE state IN {ACTIVE_STATES}
                         AND NOT {CONSENT_PRESENT}) AS recording"
            ))?
            .query_map([], |row| Ok((row_to_recording(row)?, row.get(11)?)))?
            .collect()
    })
}

/// Whether this webhook still needs dealing with.
///
/// `false` means it has already been applied. LiveKit resends an event it got a
/// 429, a 5xx other than 501 or a connection error for, and the same event can
/// also arrive again under a new `createdAt`, so the `id` is the only thing
/// that can tell a redelivery from a new event.
///
/// An event that was claimed and never applied comes back `true`. Deleting the
/// claim on failure was the first answer and it had a hole: if the delete
/// itself failed, or the process died between the two, the id stayed and the
/// redelivery did nothing. A null `applied_at` is an attempt that did not
/// finish, and there is no second write to lose.
pub fn claim_webhook_event(
    accounts: &Accounts,
    event_id: &str,
    received_at: i64,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        connection.execute(
            "
        INSERT INTO recording_events (event_id, received_at) VALUES (?1, ?2)
        ON CONFLICT(event_id) DO NOTHING
        ",
            (event_id, received_at),
        )?;
        let applied: Option<i64> = connection.query_row(
            "SELECT applied_at FROM recording_events WHERE event_id = ?1",
            [event_id],
            |row| row.get(0),
        )?;
        Ok(applied.is_none())
    })
}

/// Marks an event dealt with, so its retries are no-ops.
pub fn mark_webhook_applied(
    accounts: &Accounts,
    event_id: &str,
    applied_at: i64,
) -> rusqlite::Result<()> {
    accounts
        .wrote(
            "UPDATE recording_events SET applied_at = ?2 WHERE event_id = ?1",
            (event_id, applied_at),
        )
        .map(drop)
}

/// How long the ledger remembers. LiveKit gives up retrying long before this,
/// and a table that only grows is a table that eventually matters.
pub const EVENT_RETENTION_SECONDS: i64 = 7 * 24 * 60 * 60;

pub fn prune_webhook_events(accounts: &Accounts, before: i64) -> rusqlite::Result<usize> {
    accounts.with(|connection| {
        connection.execute(
            "DELETE FROM recording_events WHERE received_at < ?1",
            [before],
        )
    })
}

/// A Drive grant an earlier attempt wrote down. The schema refuses a deadline
/// without a grant on the row, so one cannot be written here either.
pub(super) struct Grant {
    pub(super) id: String,
    /// `None` on a row from before schema 18, and on one whose delivery
    /// stopped before it recorded a deadline it asked Drive for. A retry
    /// extends either rather than reusing it, since nothing says how long the
    /// grant has left.
    pub(super) expires_at: Option<i64>,
}

/// What a delivery resumes from: the Drive handles an earlier attempt wrote
/// down.
pub(super) struct DeliveryHandles {
    pub(super) drive_file_id: Option<String>,
    pub(super) grant: Option<Grant>,
    /// The file is reserved and still waits for its bytes.
    pub(super) upload_pending: bool,
}

/// The handles a delivery resumes from, or `None` once the row stopped being a
/// transferring recording with consent: a lost race, not a database failure.
pub(super) fn delivery_handles(
    accounts: &Accounts,
    recording_id: &str,
) -> rusqlite::Result<Option<DeliveryHandles>> {
    accounts.with(|connection| {
        connection
            .query_row(
                &format!(
                    "SELECT drive_file_id, drive_permission_id, drive_permission_expires_at,
                        drive_upload_pending
                 FROM recordings WHERE id = ?1 AND {live}",
                    live = delivery_live(),
                ),
                [recording_id],
                |row| {
                    let permission: Option<String> = row.get(1)?;
                    let expires_at: Option<i64> = row.get(2)?;
                    Ok(DeliveryHandles {
                        drive_file_id: row.get(0)?,
                        grant: permission.map(|id| Grant { id, expires_at }),
                        upload_pending: row.get(3)?,
                    })
                },
            )
            .optional()
    })
}

/// A row giving up the Drive file it names, as an SQL `SET` list. The id goes,
/// and with it everything that only means something while a file is named or
/// about to be, so the tombstone, the deletion step and a lost delivery cannot
/// each forget a different part of it. A create still being waited on ends
/// here too: the file it may have made is the one being given up.
pub(super) const FORGET_DRIVE_FILE: &str =
    "drive_file_id = NULL, drive_upload_pending = 0, drive_create_sent_at = NULL";

/// A row giving up the Drive grant it names, as an SQL `SET` list. The id and
/// its deadline clear together, since the schema's `CHECK` refuses a write that
/// clears the id alone.
pub(super) const FORGET_DRIVE_PERMISSION: &str =
    "drive_permission_id = NULL, drive_permission_expires_at = NULL";

/// Which of the three handles a row can hold.
///
/// An enum rather than the column name as a `&str`, because the set is closed:
/// a typo in a string compiles and aborts the deletion pass at runtime.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Handle {
    DrivePermission,
    DriveFile,
    GcsObject,
}

/// Give up one handle, now that what it named is gone.
pub(super) fn clear_handle(
    accounts: &Accounts,
    recording_id: &str,
    handle: Handle,
) -> rusqlite::Result<()> {
    let cleared = match handle {
        Handle::DrivePermission => FORGET_DRIVE_PERMISSION,
        Handle::DriveFile => FORGET_DRIVE_FILE,
        Handle::GcsObject => "gcs_object = NULL",
    };
    accounts
        .wrote(
            &format!("UPDATE recordings SET {cleared} WHERE id = ?1"),
            [recording_id],
        )
        .map(drop)
}

#[cfg(test)]
#[path = "../../tests/unit/recording/store.rs"]
mod tests;
