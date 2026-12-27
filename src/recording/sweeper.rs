use std::sync::Arc;

use crate::accounts::{Accounts, blocking};

use super::store::{
    CONSENT_PRESENT, on_row, recordings_where, transition_unchanged, withdrawn_active,
};
use super::summary::deletion_reason;
use super::{
    Clock, EVENT_RETENTION_SECONDS, Failure, Recorder, Recording, RecordingState, StartEgress,
    audit, delete_recording, due_for_deletion, gcs_object_path, prune_webhook_events,
    record_egress_id, recording_by_id, recording_for_egress, requeue_orphaned_deliveries,
    stale_active, transition,
};

/// Moves the row and then stops the provider, in that order.
///
/// The order matters and is not obvious. Calling the provider first meant two
/// callers racing on one recording, a `room_finished` webhook and the sweeper
/// say, both sent a stop, and a process that died between a successful stop and
/// the write left a row that stayed active forever. Moving first makes the row
/// the record of intent, and only the caller that moved it talks to the
/// provider.
///
/// A failed stop leaves the row where it was moved to and the job still
/// running, which the sweeper finds once the row goes stale. That is the cost
/// of this order and it is the smaller one: the alternative loses the intent.
/// The `bool` is whether this call moved the row, and it is reported even when
/// the provider then refuses. The move happened; a caller that only audited on
/// `Ok` lost the record of a state change that is now in the database.
///
/// A recording abandoned before its row named a job is the exception to the
/// order: see `with_its_job`. While the provider cannot say, the row stays
/// active and the sweep ends it.
pub async fn stop_recording(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    next: RecordingState,
    reason: Option<&str>,
) -> Result<(RecordingState, bool), StopFailure> {
    if next != RecordingState::Failed {
        return move_and_stop(accounts, recorder, recording, next, reason).await;
    }
    let named = with_its_job(accounts, recorder, recording, 0)
        .await
        .map_err(|error| StopFailure {
            state: recording.state,
            moved: false,
            error,
        })?;
    move_and_stop(accounts, recorder, &named, next, reason).await
}

async fn move_and_stop(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    next: RecordingState,
    reason: Option<&str>,
) -> Result<(RecordingState, bool), StopFailure> {
    let clock = Arc::clone(&recorder.clock);
    let reason = reason.map(str::to_string);
    let moved = on_row(accounts, &recording.id, move |accounts, id| {
        transition(accounts, clock.as_ref(), id, next, reason.as_deref())
    })
    .await;
    stop_moved(accounts, recorder, recording, moved).await
}

/// The second half of [`move_and_stop`]: tells the provider, if `moved` says
/// this caller is the one that moved the row.
async fn stop_moved(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    moved: rusqlite::Result<Option<(RecordingState, bool)>>,
) -> Result<(RecordingState, bool), StopFailure> {
    let (state, mine) = moved
        .map_err(|error| StopFailure {
            state: recording.state,
            moved: false,
            error: format!("could not record the stop: {error}"),
        })?
        .ok_or_else(|| StopFailure {
            state: recording.state,
            moved: false,
            error: "the recording went away while it was being stopped".to_string(),
        })?;
    if !mine {
        // Somebody else moved it, and whatever they did includes telling the
        // provider. There is nothing left here, and the caller has to be told
        // that rather than counting a move it did not make.
        return Ok((state, false));
    }
    if let Some(egress_id) = &recording.egress_id
        && let Err(error) = stop_job(accounts, recorder, recording, egress_id).await
    {
        // The row moved and the provider did not agree. Both go back, so the
        // caller can audit the change it made and the sweeper can keep asking
        // about the job.
        return Err(StopFailure {
            state,
            moved: true,
            error,
        });
    }
    Ok((state, true))
}

/// Stops `recording`'s job `egress_id`, then writes on the row that it is
/// stopped. The provider's refusal is the caller's to report.
///
/// Written only after the provider agreed. A row with an egress id and no
/// `stopped_at` is a job that still needs stopping, which is the only thing
/// that can say so once the state is `failed` and terminal.
async fn stop_job(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    egress_id: &str,
) -> Result<(), String> {
    recorder
        .provider
        .stop(
            egress_id,
            recording.room_name.as_deref().unwrap_or_default(),
        )
        .await?;
    let clock = Arc::clone(&recorder.clock);
    let marked = on_row(accounts, &recording.id, move |accounts, id| {
        mark_stopped(accounts, clock.as_ref(), id)
    });
    if let Err(error) = marked.await {
        eprintln!(
            "recording {} was stopped and the row does not know: {error}",
            recording.id
        );
    }
    Ok(())
}

/// Asks the provider for an Egress job and ties the row to it.
///
/// `Ok(true)` means the row now names the job. `Ok(false)` means a job was
/// started, could not be recorded, and has been stopped again, so the caller
/// owes the provider nothing. `Err` is the provider refusing to start at all,
/// which is the one part the two callers answer differently: a first attempt
/// leaves the row in `starting` for the schedule to find, and a retry spends
/// one of its attempts.
///
/// Both callers need every other step to be identical, which is why this is one
/// function: the stop-the-orphan-job branch is the hard-won half, and two
/// copies of it are two chances to leave an Egress job running that no row
/// names and no consent withdrawal can reach.
pub async fn start_and_record_egress(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
) -> Result<bool, String> {
    let request = StartEgress {
        room_name: recording.room_name.clone().unwrap_or_default(),
        template_base_url: recorder.config.template_base_url.clone(),
        bucket: recorder.config.gcs_bucket.clone(),
        filepath: gcs_object_path(&recorder.config.gcs_prefix, &recording.id),
        service_account_json: recorder.config.service_account_json.clone(),
        bitrate: recorder.config.bitrate,
    };
    let egress_id = recorder.provider.start(&request).await?;

    let stored = store_egress_id(accounts, recorder, &recording.id, &egress_id)
        .await
        .unwrap_or(false);

    if stored {
        // A stop can land while the provider is still answering: consent
        // withdrawn or the room finished. The row keeps the id whatever state
        // it is in, and this is where a job that outlived its recording gets
        // stopped.
        settle_new_egress(accounts, recorder, &recording.id, &egress_id).await;
    } else {
        // Either the row already names another job, from the other caller
        // overtaking this one, or the write failed. Either way this attempt
        // owns a job the row does not, so it stops the one it just made rather
        // than leaving two running.
        stop_unrecorded_job(recorder, &recording.id, &egress_id, &request.room_name).await;
    }
    Ok(stored)
}

async fn store_egress_id(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording_id: &str,
    egress_id: &str,
) -> rusqlite::Result<bool> {
    let clock = Arc::clone(&recorder.clock);
    let egress_id = egress_id.to_owned();
    on_row(accounts, recording_id, move |accounts, id| {
        record_egress_id(accounts, clock.as_ref(), id, &egress_id)
    })
    .await
}

/// Stops a job the recording's row does not name, and says so. A failed stop is
/// logged and not retried: the room name that finds a job again is gone once
/// the
/// row is deleted.
async fn stop_unrecorded_job(
    recorder: &Recorder,
    recording_id: &str,
    egress_id: &str,
    room_name: &str,
) {
    eprintln!("recording {recording_id} started a job its row does not name; stopping it");
    let _ = recorder
        .provider
        .stop(egress_id, room_name)
        .await
        .inspect_err(|error| {
            eprintln!("recording {recording_id} left a job running: {error}");
        });
}

/// Stops a job whose recording stopped being active while the provider was
/// answering.
///
/// Reached two ways: through `start_and_record_egress`, which both the start
/// route and the sweeper's retry go through, and directly from the retry's
/// adopt branch when the provider turns out to already have a job for the room.
/// A candidate can withdraw consent, a room can finish, a tab can close, all
/// while `StartRoomCompositeEgress` is still in flight, and the row that comes
/// back is terminal with a live job attached.
pub async fn settle_new_egress(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording_id: &str,
    egress_id: &str,
) {
    let settled = on_row(accounts, recording_id, recording_by_id).await;
    let Ok(Some(settled)) = settled else { return };
    if settled.state.provider_should_run() {
        return;
    }
    if let Err(error) = stop_job(accounts, recorder, &settled, egress_id).await {
        eprintln!(
            "recording {} was stopped before it started and its job is still running: {error}",
            settled.id
        );
    }
}

/// A stop whose row moved and whose provider did not agree.
///
/// Both halves matter to the caller: the state change is real and has to be
/// audited, and the job is still running and has to be swept for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StopFailure {
    pub state: RecordingState,
    pub moved: bool,
    pub error: String,
}

impl std::fmt::Display for StopFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.error)
    }
}

/// Writes down that the provider is no longer running this job.
pub fn mark_stopped(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
) -> rusqlite::Result<()> {
    let now = clock.now();
    accounts
        .wrote(
            "UPDATE recordings SET stopped_at = ?2 WHERE id = ?1 AND stopped_at IS NULL",
            (recording_id, now),
        )
        .map(drop)
}

/// Recordings whose provider job should not be running and is not known to have
/// stopped.
///
/// Two cases need it. A candidate withdraws consent, the row moves to `failed`,
/// and the stop fails: `failed` is terminal, so no state will ever say the job
/// is still going, and the missing `stopped_at` is what does. And a stop that
/// arrived before the recording had an egress id leaves a `finalizing` row that
/// was never able to name the job it wanted stopped.
///
/// `room_name IS NOT NULL` because the adapter resolves credentials from the
/// room: a tombstoned row has given its room name up, and asking to stop a job
/// without one fails every minute forever. A tombstone also means the media is
/// already gone, so there is nothing left to stop.
pub fn unstopped_jobs(accounts: &Accounts) -> rusqlite::Result<Vec<Recording>> {
    recordings_where(
        accounts,
        "egress_id IS NOT NULL
          AND stopped_at IS NULL
          AND room_name IS NOT NULL
          AND state NOT IN ('starting', 'recording')",
        [],
    )
}

/// Takes the next retry, so that only one sweeper makes it.
///
/// Guarded on the `updated_at` the caller read, which is what stops two
/// processes from both reconciling and both starting. Touching `updated_at`
/// also restarts the staleness clock, because an attempt is now in flight.
///
/// Consent is read in the same statement, as it is for a first attempt: the
/// claim is what decides that the provider is asked to start.
pub fn claim_retry(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    seen_updated_at: i64,
) -> rusqlite::Result<bool> {
    let now = clock.now();
    accounts.wrote(
        &format!(
            "
        UPDATE recordings SET updated_at = ?3
        WHERE id = ?1
          AND updated_at = ?2
          AND state = 'starting'
          AND egress_id IS NULL
          AND {CONSENT_PRESENT}
        "
        ),
        (recording_id, seen_updated_at, now),
    )
}

/// One minute, five, then fifteen.
///
/// A provider that refused once is usually busy; a provider that has refused
/// three times over sixteen minutes is not going to answer for this interview,
/// which will be over by then.
pub const RETRY_BACKOFF_SECONDS: [i64; 3] = [60, 300, 900];

/// How long to wait before retry number `retries + 1`, or `None` when there is
/// no retry left to make.
///
/// `retries` counts retries, and the first attempt is not one. That is why the
/// route that makes the first attempt does not increment it when the provider
/// refuses: doing so made the first retry five minutes out rather than one, and
/// the schedule this names is one minute, then five, then fifteen.
pub fn retry_delay(retries: i64) -> Option<i64> {
    usize::try_from(retries)
        .ok()
        .and_then(|index| RETRY_BACKOFF_SECONDS.get(index))
        .copied()
}

/// How long a row may sit untouched before the pipeline decides nobody owns it.
///
/// Untouched, not unfinished: a recording that has been running for forty
/// minutes is a recording. One whose row has not moved for fifteen is a process
/// that died holding it.
pub const STALE_SECONDS: i64 = 900;

/// The slack on top of the interview's own maximum, before a `recording` row is
/// treated as abandoned.
///
/// `recording` is the one state with no periodic signal. LiveKit sends
/// `egress_updated` on a status change and not as a heartbeat, so a healthy
/// forty-minute interview touches its row once at the start and not again;
/// applying the fifteen-minute rule to it failed every recording that outlived
/// its own first quarter of an hour. What a recording cannot legitimately do is
/// outlive `CODETRIAL_RECORDING_MAX_MINUTES`, so that is the bound, plus enough
/// for the provider to finish writing and say so.
pub const RECORDING_STALE_SLACK_SECONDS: i64 = 300;

/// How long this state may sit untouched.
pub fn stale_after(state: RecordingState, max_minutes: u32) -> i64 {
    match state {
        RecordingState::Recording => i64::from(max_minutes) * 60 + RECORDING_STALE_SLACK_SECONDS,
        _ => STALE_SECONDS,
    }
}

pub fn bump_retry(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
) -> rusqlite::Result<()> {
    let now = clock.now();
    accounts
        .wrote(
            "UPDATE recordings SET retries = retries + 1, updated_at = ?2 WHERE id = ?1",
            (recording_id, now),
        )
        .map(drop)
}

/// What one sweep did, so the caller can say so rather than sweeping silently.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SweepOutcome {
    pub retried: usize,
    pub failed: usize,
    /// Recordings whose media was deleted by this pass.
    pub deleted: usize,
}

/// Resolves recordings nobody is looking after.
///
/// Run at startup, because a process that died mid-interview leaves rows that
/// no request will ever touch again, and on an interval, because the retry
/// schedule is the only thing that turns a provider's bad minute into a
/// recording rather than a failure.
///
/// The kill switch is handled here too. It refuses new starts at
/// [`crate::recording::begin_recording`], and an operator who throws it while
/// interviews are running means the running ones as well.
pub async fn sweep_recordings(accounts: &Arc<Accounts>, recorder: &Recorder) -> SweepOutcome {
    let now = recorder.clock.now();
    let kill_switch = recorder.config.kill_switch;
    let mut outcome = SweepOutcome::default();

    // Before everything else: a person said stop, and each step below can spend
    // minutes on provider calls or start the recording again.
    end_withdrawn_recordings(accounts, recorder, now, &mut outcome).await;

    // Before the stale read, not after it. A restart longer than the stale
    // window leaves exactly the row this repairs, and a sweep that read it as
    // stale first would fail the recording it had just queued a delivery for.
    requeue_orphaned_work(accounts, now).await;

    let cutoff = if kill_switch { None } else { Some(now - 60) };
    let stale = {
        let accounts = Arc::clone(accounts);
        match blocking(move || stale_active(&accounts, cutoff)).await {
            Ok(stale) => stale,
            Err(error) => {
                eprintln!("WARNING: recording sweep could not read its work: {error}");
                return outcome;
            }
        }
    };

    // Bounded, because a ledger that only grows is a table that eventually
    // matters. LiveKit gives up retrying long before this.
    {
        let accounts = Arc::clone(accounts);
        let before = now - EVENT_RETENTION_SECONDS;
        if let Err(error) = blocking(move || prune_webhook_events(&accounts, before)).await {
            eprintln!("WARNING: could not prune the webhook ledger: {error}");
        }
    }

    // Retention, before the stale pass rather than after it. A recording whose
    // media is due to go does not need chasing for a webhook first, and a row
    // this pass tombstones is one the pass below no longer sees.
    delete_due_recordings(accounts, recorder, now, &mut outcome).await;
    for recording in stale {
        sweep_stale_recording(
            accounts,
            recorder,
            &recording,
            now,
            kill_switch,
            &mut outcome,
        )
        .await;
    }
    stop_orphaned_jobs(accounts, recorder).await;
    outcome
}

/// Ends the recordings whose withdrawal was committed and whose stop was not.
///
/// Moved whatever wrote the row last, unlike a stale one: nothing the provider
/// says since makes consent come back.
async fn end_withdrawn_recordings(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    now: i64,
    outcome: &mut SweepOutcome,
) {
    let withdrawn = {
        let accounts = Arc::clone(accounts);
        blocking(move || withdrawn_active(&accounts)).await
    };
    let withdrawn = match withdrawn {
        Ok(withdrawn) => withdrawn,
        Err(error) => {
            eprintln!("WARNING: recording sweep could not read withdrawals: {error}");
            return;
        }
    };
    let failure = Failure::ConsentWithdrawn;
    for (recording, withdrawn_at) in withdrawn {
        // Counted from the withdrawal: the row's own last write can be a start
        // whose answer was lost long before, and a wait counted from that one
        // would not wait at all.
        let waited = now - withdrawn_at;
        let Ok(recording) = with_its_job(accounts, recorder, &recording, waited).await else {
            continue;
        };
        let stopped = move_and_stop(
            accounts,
            recorder,
            &recording,
            RecordingState::Failed,
            Some(failure.as_str()),
        )
        .await;
        if moved_by_this_call(&recording.id, stopped) {
            count_failure(&recording.id, "recording_failed", failure, outcome);
        }
    }
}

/// `recording` as it has to be read before it is failed: naming the job its
/// room has, when its row names none.
///
/// `failed` is terminal and the orphan sweep finds a job by the id on the row,
/// so a row failed without asking leaves a job from a lost start answer running
/// for good. Not knowing is not permission to forget that job, so a lookup that
/// fails is an error until `waited` reaches the bound of any silent row, and
/// after that the row is ended without one. A job that was found and is not on
/// the row is an error however long that takes.
async fn with_its_job(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    waited: i64,
) -> Result<Recording, String> {
    let mut named = recording.clone();
    if named.egress_id.is_some() {
        return Ok(named);
    }
    match adopt_room_job(accounts, recorder, recording).await {
        Ok(RoomJob::Absent) => {}
        Ok(RoomJob::Named(egress_id)) => named.egress_id = Some(egress_id),
        Ok(RoomJob::NotNamed) => return Err("its job is not on the row".to_string()),
        Err(error) => {
            eprintln!(
                "recording {} is to end and its job could not be looked up: {error}",
                recording.id
            );
            if waited < STALE_SECONDS {
                return Err(format!("its job could not be looked up: {error}"));
            }
        }
    }
    Ok(named)
}

/// What a room's provider and an unnamed row settled between them.
enum RoomJob {
    /// The room has no job of this recording's.
    Absent,
    /// The row names this job now.
    Named(String),
    /// The room has a job and the row does not name it: it was stopped, or the
    /// write failed or nothing says whose it is, and a later pass has to ask
    /// again.
    NotNamed,
}

/// Looks for the job a recording's room has although its row names none, which
/// a start whose answer was lost leaves behind, and writes it on the row, so a
/// stop that then fails can be asked for again. The error is the provider's.
///
/// The file a job writes says whose it is, since each is named by one
/// recording's id. Not its whole path: the deployment's prefix may have changed
/// since the job began. A job that names none and is on no row may be this
/// recording's or another's lost start: it is not ours to stop, and it is not
/// proof that nothing of ours is running.
async fn adopt_room_job(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
) -> Result<RoomJob, String> {
    let room_name = recording.room_name.as_deref().unwrap_or_default();
    let file = format!("{}.mp4", recording.id);
    let jobs = recorder.provider.active_for_room(room_name).await?;
    let (mut ours, others): (Vec<_>, Vec<_>) = jobs.into_iter().partition(|job| {
        job.objects
            .iter()
            .any(|object| object.rsplit('/').next() == Some(&file))
    });

    // Two lost starts leave two jobs, and a row names one. The others are
    // stopped first: once the row names a job, nothing asks the room again. The
    // one left may be the one that would not stop, and the row's own stop then
    // asks it again. In a fixed order, so that two callers with the same list
    // do not each stop the job the other keeps.
    ours.sort_by(|a, b| b.egress_id.cmp(&a.egress_id));
    let mut refused = Vec::new();
    while ours.len() + refused.len() > 1
        && let Some(job) = ours.pop()
    {
        if let Err(error) = recorder.provider.stop(&job.egress_id, room_name).await {
            eprintln!(
                "recording {} could not stop its job {}: {error}",
                recording.id, job.egress_id
            );
            refused.push(job);
        }
    }
    ours.append(&mut refused);
    if ours.len() > 1 {
        return Ok(RoomJob::NotNamed);
    }
    let Some(egress_id) = ours.pop().map(|job| job.egress_id) else {
        for job in others.iter().filter(|job| job.objects.is_empty()) {
            let named = on_row(accounts, &job.egress_id, recording_for_egress).await;
            if !matches!(named, Ok(Some(_))) {
                eprintln!(
                    "recording {} cannot tell whose job {} is",
                    recording.id, job.egress_id
                );
                return Ok(RoomJob::NotNamed);
            }
        }
        return Ok(RoomJob::Absent);
    };
    match store_egress_id(accounts, recorder, &recording.id, &egress_id).await {
        Ok(true) => Ok(RoomJob::Named(egress_id)),

        // The row was deleted meanwhile, or another caller recorded a job
        // first. Either way nothing else can find this one, so it is stopped.
        Ok(false) => {
            stop_unrecorded_job(recorder, &recording.id, &egress_id, room_name).await;
            Ok(RoomJob::NotNamed)
        }

        // The write failed, which says nothing about the job.
        Err(error) => {
            eprintln!(
                "recording {} could not record the job its room has: {error}",
                recording.id
            );
            Ok(RoomJob::NotNamed)
        }
    }
}

/// A transferring recording nobody is delivering.
///
/// The transition and the queue insert are two writes, so a process that died
/// between them leaves a row that owes a delivery and a queue that has never
/// heard of it. Repaired here rather than guarded against with a wider
/// transaction: this is the sweep that already exists to find work nothing is
/// moving.
async fn requeue_orphaned_work(accounts: &Arc<Accounts>, now: i64) {
    let accounts = Arc::clone(accounts);
    match blocking(move || requeue_orphaned_deliveries(&accounts, now)).await {
        Ok(0) => {}
        Ok(requeued) => eprintln!("recording sweep queued {requeued} orphaned deliveries"),
        Err(error) => eprintln!("WARNING: could not queue orphaned deliveries: {error}"),
    }
}

/// Recordings whose media retention says is due to go.
///
/// Only with a delivery provider: without one there is nothing holding media to
/// delete, and a tombstone written anyway would claim a deletion that never
/// happened.
async fn delete_due_recordings(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    now: i64,
    outcome: &mut SweepOutcome,
) {
    let Some(delivery) = recorder.delivery.as_ref() else {
        return;
    };
    let due = {
        let accounts = Arc::clone(accounts);
        blocking(move || due_for_deletion(&accounts, now)).await
    };
    let due = match due {
        Ok(due) => due,
        Err(error) => {
            eprintln!("WARNING: retention could not read its work: {error}");
            return;
        }
    };
    for recording in due {
        let reason = {
            let accounts = Arc::clone(accounts);
            let recording = recording.clone();
            blocking(move || deletion_reason(&accounts, &recording)).await
        };

        // The row stays due, so the next pass asks again.
        let reason = match reason {
            Ok(reason) => reason,
            Err(error) => {
                eprintln!("WARNING: retention could not read why a recording is due: {error}");
                outcome.failed += 1;
                continue;
            }
        };
        match delete_recording(accounts, recorder, delivery.as_ref(), &recording, reason).await {
            Ok(RecordingState::Deleted) => outcome.deleted += 1,

            // Reopened for a retry after this pass read it as due, naming a job
            // that has to be stopped before the row can go, or waiting for a
            // Drive create that may still land, which the deletion audits.
            Ok(_) => {}

            // Already audited as `recording_cleanup_failed`, which is the line
            // an operator acts on. Counted here so the sweep's own summary says
            // a pass had trouble.
            Err(_) => outcome.failed += 1,
        }
    }
}

/// One stale row, and the four different things being stale can mean.
///
/// Every branch ends the same way, and it is the reason this is written around
/// `moved_by_this_call` rather than around the state: two sweepers can read the
/// same row, and the one whose transition did not land must not audit or count
/// an ending it did not cause.
async fn sweep_stale_recording(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    now: i64,
    kill_switch: bool,
    outcome: &mut SweepOutcome,
) {
    let age = now - recording.updated_at;
    if kill_switch {
        end_stale(
            accounts,
            recorder,
            recording,
            "recording_killed",
            Failure::KillSwitch,
            outcome,
        )
        .await;
        return;
    }

    // A start that never got an egress id is the one case worth another
    // provider call: everything else is waiting on the provider to speak, and
    // asking again would not make it.
    let never_started =
        recording.state == RecordingState::Starting && recording.egress_id.is_none();
    if never_started && retry_delay(recording.retries).is_some_and(|delay| age >= delay) {
        if retry_start(accounts, recorder, recording).await {
            outcome.retried += 1;
        }
        return;
    }

    // Out of retries and still with nothing to show for them. This is its own
    // ending rather than the stale one: the provider refused every time, which
    // is a different thing from nobody having said anything, and
    // `Failure::Start` is the word for it.
    if never_started && retry_delay(recording.retries).is_none() {
        match with_its_job(accounts, recorder, recording, age).await {
            Ok(named) if named.egress_id.is_none() => {}

            // The last attempt did start a job, and its row now says so.
            Ok(_) => {
                outcome.retried += 1;
                return;
            }
            Err(_) => return,
        }
        end_stale(
            accounts,
            recorder,
            recording,
            "recording_failed",
            Failure::Start,
            outcome,
        )
        .await;
        return;
    }
    let stale_for = age - stale_after(recording.state, recorder.config.max_minutes);
    if stale_for < 0 {
        return;
    }

    // The room can finish before the retry that finds a lost job. A row that
    // names it now is no longer silent: the orphan pass stops the job, and its
    // end completes the recording. The wait for a provider that cannot answer
    // is counted from here: this is the first pass to ask it.
    if recording.egress_id.is_none()
        && !matches!(
            with_its_job(accounts, recorder, recording, stale_for).await,
            Ok(named) if named.egress_id.is_none()
        )
    {
        return;
    }

    // A delivery that already failed keeps its own reason. Overwriting it with
    // `abandoned` would change the recovery from "retry the delivery" to
    // "record again", for a recording whose media may still exist.
    let already = recording
        .error
        .as_deref()
        .and_then(Failure::parse)
        .filter(|failure| *failure == Failure::Drive);
    let reason = already.unwrap_or(Failure::LostWebhook);

    // `None` where the row already says why: `transition` coalesces, and a
    // reason passed here would replace it.
    if fail_stale(
        accounts,
        recorder,
        recording,
        already.is_none().then_some(reason.as_str()),
    )
    .await
    {
        audit(
            "recording_abandoned",
            &recording.id,
            &[
                ("state", recording.state.as_str()),
                ("reason", reason.as_str()),
                ("recovery", reason.recovery()),
                ("age_seconds", &age.to_string()),
            ],
        );
        outcome.failed += 1;
    }
}

/// Fails a stale recording for `failure`, under its own audit `event`.
async fn end_stale(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    event: &str,
    failure: Failure,
    outcome: &mut SweepOutcome,
) {
    if fail_stale(accounts, recorder, recording, Some(failure.as_str())).await {
        count_failure(&recording.id, event, failure, outcome);
    }
}

/// Audits the recording this sweep failed for `failure`, under `event`, and
/// counts it.
fn count_failure(id: &str, event: &str, failure: Failure, outcome: &mut SweepOutcome) {
    audit(
        event,
        id,
        &[
            ("reason", failure.as_str()),
            ("recovery", failure.recovery()),
        ],
    );
    outcome.failed += 1;
}

/// Moves a stale recording to `failed`, and says whether this call is the one
/// that moved it. The audit line belongs to whoever gets `true`.
///
/// A row written since the sweep read it is no longer stale, so it is left for
/// the next pass to judge. The kill switch asks no such question: it ends
/// whatever is running, however recently something was heard from it.
async fn fail_stale(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording: &Recording,
    reason: Option<&str>,
) -> bool {
    let next = RecordingState::Failed;
    let stopped = if recorder.config.kill_switch {
        let waited = recorder.clock.now() - recording.updated_at;
        let Ok(named) = with_its_job(accounts, recorder, recording, waited).await else {
            return false;
        };
        move_and_stop(accounts, recorder, &named, next, reason).await
    } else {
        let clock = Arc::clone(&recorder.clock);
        let reason = reason.map(str::to_string);
        let read = recording.clone();
        let moved = on_row(accounts, &recording.id, move |accounts, _| {
            transition_unchanged(accounts, clock.as_ref(), &read, next, reason.as_deref())
        })
        .await;
        stop_moved(accounts, recorder, recording, moved).await
    };
    moved_by_this_call(&recording.id, stopped)
}

/// Jobs this side has finished with that the provider is still running.
///
/// The stop that was supposed to end them failed after the row had already
/// moved, and `failed` is terminal, so nothing else will ever ask again.
async fn stop_orphaned_jobs(accounts: &Arc<Accounts>, recorder: &Recorder) {
    let orphans = {
        let accounts = Arc::clone(accounts);
        match blocking(move || unstopped_jobs(&accounts)).await {
            Ok(orphans) => orphans,
            Err(error) => {
                eprintln!("WARNING: recording sweep could not read its unstopped jobs: {error}");
                return;
            }
        }
    };
    for orphan in orphans {
        let Some(egress_id) = &orphan.egress_id else {
            continue;
        };
        if let Err(error) = stop_job(accounts, recorder, &orphan, egress_id).await {
            audit(
                "recording_still_running",
                &orphan.id,
                &[("error", &error), ("action", "stop_by_hand")],
            );
        }
    }
}

/// Counts a retry that asked the provider and got nothing.
async fn spend_retry(accounts: &Arc<Accounts>, recorder: &Recorder, recording: &Recording) {
    let clock = Arc::clone(&recorder.clock);
    let _ = on_row(accounts, &recording.id, move |accounts, id| {
        bump_retry(accounts, clock.as_ref(), id)
    })
    .await;
}

async fn retry_start(accounts: &Arc<Accounts>, recorder: &Recorder, recording: &Recording) -> bool {
    // Asked before starting, not after failing. A start that succeeded and
    // whose id this side never wrote down leaves a job nothing knows about;
    // starting again would make a second one, and neither would be stoppable by
    // a candidate withdrawing consent.
    let unnamed = match adopt_room_job(accounts, recorder, recording).await {
        Ok(RoomJob::Named(egress_id)) => {
            settle_new_egress(accounts, recorder, &recording.id, &egress_id).await;
            return true;
        }
        Ok(RoomJob::NotNamed) => return false,
        Ok(RoomJob::Absent) => Ok(()),

        // Not knowing is not permission to start a second one.
        Err(error) => Err(format!("its room could not be asked for a job: {error}")),
    };

    // Taken last, because the claim reads consent and the lookup above can take
    // seconds in which it is withdrawn. Two sweepers can read the same stale
    // row and both find no job for the room; only the one that claims it starts
    // one, or spends an attempt.
    let claimed = {
        let clock = Arc::clone(&recorder.clock);
        let seen = recording.updated_at;
        on_row(accounts, &recording.id, move |accounts, id| {
            claim_retry(accounts, clock.as_ref(), id, seen)
        })
        .await
    };
    if !claimed.unwrap_or(false) {
        return false;
    }
    let started = match unnamed {
        Ok(()) => start_and_record_egress(accounts, recorder, recording).await,
        Err(error) => Err(error),
    };
    match started {
        Ok(stored) => stored,

        // A retry that could not start spends one of its attempts, which is
        // what moves the row down the one-then-five-then-fifteen schedule.
        Err(error) => {
            eprintln!(
                "recording {} could not start on retry: {error}",
                recording.id
            );
            spend_retry(accounts, recorder, recording).await;
            false
        }
    }
}

/// Whether this call is the one that moved the row.
///
/// A provider that refused the stop does not undo the move: the row is in its
/// new state either way, and a caller that audited only on success lost the
/// record of a change that is now in the database. The refusal is the
/// sweeper's, and the missing `stopped_at` is what brings it back.
fn moved_by_this_call(
    recording_id: &str,
    outcome: Result<(RecordingState, bool), StopFailure>,
) -> bool {
    match outcome {
        Ok((_, moved)) => moved,
        Err(failure) => {
            report_stop_failure(recording_id, None, &failure);
            failure.moved
        }
    }
}

/// One place that decides which of the two stop failures this is.
///
/// `moved` is the difference. With it the transition happened and the provider
/// refused; without it the transition never happened and no stop was asked for,
/// and reporting that as a refusal sends an operator to the wrong service.
pub fn report_stop_failure(recording_id: &str, step: Option<&str>, failure: &StopFailure) {
    let event = if failure.moved {
        "recording_stop_refused"
    } else {
        "recording_stop_not_recorded"
    };
    match step {
        Some(step) => audit(
            event,
            recording_id,
            &[("step", step), ("error", &failure.error)],
        ),
        None => audit(event, recording_id, &[("error", &failure.error)]),
    };
}
