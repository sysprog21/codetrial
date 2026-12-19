//! Moving one finished recording out of the staging bucket and into the
//! recipient's hands, and undoing the parts of that which landed when a
//! later part did not.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::OptionalExtension;

use crate::accounts::{Accounts, blocking};

use super::store::{
    CONSENT_PRESENT, DELIVERY_CLAIM_SECONDS, DeliveryHandles, FORGET_DRIVE_FILE,
    FORGET_DRIVE_PERMISSION, Grant, REOPENABLE, delivery_handles, delivery_live, delivery_owns,
};
use super::{
    Clock, CreateFailure, DeliveryProvider, Failure, PermissionExtension, Recorder, Recording,
    RecordingState, audit, gcs_object_path,
};

/// The earliest `drive_permission_expires_at` a retry may still reuse at `now`
/// for `retention_seconds` without extending it for a fresh window: the
/// retention window from `now`, less one claim window of retry slack, and
/// never before `now`, so a retention no longer than the claim window cannot
/// reuse a grant that has already expired.
pub fn min_grant_expiry(now: i64, retention_seconds: i64) -> i64 {
    (now + retention_seconds - DELIVERY_CLAIM_SECONDS).max(now)
}

/// Keeps the upload inside the delivery queue's claim window: reading the
/// handles, the duplicate lookup, the metadata creation, the media and the
/// writes that record them. A claim that lapsed under a running upload would
/// hand the row to a second worker while the first still sends bytes. What a
/// stopped upload owes, a lost race's cleanup included, runs after the
/// deadline and is not cut off by it.
const UPLOAD_DEADLINE: Duration = Duration::from_mins(30);
const _: () = assert!(UPLOAD_DEADLINE.as_secs() < DELIVERY_CLAIM_SECONDS.unsigned_abs());

pub async fn deliver_recording(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
    recording: &Recording,
    recipient_email: &str,
    retention_seconds: i64,
    claim: &str,
) -> Result<RecordingState, Failure> {
    let transfer = Transfer {
        accounts,
        recorder,
        delivery,
        recording,
        gcs_object: gcs_object_path(&recorder.config.gcs_prefix, &recording.id),
        claim,
    };

    let delivered = async {
        transfer.stage_object().await?;
        let uploaded = match tokio::time::timeout(UPLOAD_DEADLINE, transfer.upload_file()).await {
            Ok(uploaded) => uploaded?,
            Err(_) => return Err(transfer.stop("upload", "the upload outran its deadline")),
        };
        let shared = transfer
            .share_file(&uploaded, recipient_email, retention_seconds)
            .await?;
        transfer.finish(&uploaded, &shared).await
    };
    if let Err(stopped) = delivered.await {
        return Err(transfer.settle(stopped).await);
    }
    audit("recording_ready", &recording.id, &[]);
    Ok(RecordingState::Ready)
}

/// One delivery in progress.
///
/// The four steps all need the same five things, and threading them through
/// four signatures made each one a list of arguments that mostly restated which
/// delivery this was. What a step's own signature says now is what that step
/// needs on top of the delivery it belongs to.
struct Transfer<'a> {
    accounts: &'a Arc<Accounts>,
    recorder: &'a Recorder,
    delivery: &'a dyn DeliveryProvider,
    recording: &'a Recording,
    gcs_object: String,
    claim: &'a str,
}

/// The file this delivery is working with, and whether this call is the one
/// that created it. An earlier attempt that uploaded and then failed to share
/// leaves a file that must be reused rather than made again, and `made_here`
/// is what the cleanup path needs to know: what this call did not create, it
/// does not get to delete.
struct Uploaded {
    drive_file_id: String,
    made_here: bool,

    /// A permission an earlier attempt already granted, with the deadline
    /// stored beside it. Carried out of the upload step because it is read from
    /// the same row, and asking Drive to grant the same person the same access
    /// twice is either a duplicate grant or an error, and neither is what a
    /// retry wanted.
    existing_grant: Option<Grant>,
}

/// The same, for the permission. `made_here` also covers a grant this call
/// extended: the time it added is this call's to take back if it loses the
/// row, and `cleanup_scope` keeps the grant wherever the row still delivers
/// with it.
struct Shared {
    permission_id: String,
    made_here: bool,
}

/// Why a step stopped the delivery, and what is still owed once the upload
/// deadline no longer applies. Both are already audited.
enum Stopped {
    /// A failed step: the row's retry count and reason are owed.
    Failed,
    /// A lost race: the cleanup of what this call made, if anything, is owed,
    /// and nothing is written over the row somebody else moved. The
    /// permission carries the file it is on, which this call may not have
    /// made.
    Lost {
        step: &'static str,
        file: Option<String>,
        permission: Option<(String, String)>,
        /// The send time this call wrote before the create that answered with
        /// `file`. Once that file is deleted no create is left for a deletion
        /// to wait on.
        create_sent_at: Option<i64>,
    },
}

impl Transfer<'_> {
    /// The audit line every failed step writes. One method because the four
    /// steps have to agree on the reason and the recovery they hand an
    /// operator; only the step and the error differ.
    fn failed(&self, step: &str, error: &str) {
        audit(
            "recording_delivery_failed",
            &self.recording.id,
            &[
                ("step", step),
                ("error", error),
                ("reason", Failure::Drive.as_str()),
                ("recovery", Failure::Drive.recovery()),
            ],
        );
    }

    /// Runs `task` against this delivery's row in the blocking pool, which
    /// takes only what it can own.
    async fn on_row<T, F>(&self, task: F) -> rusqlite::Result<T>
    where
        F: FnOnce(&Accounts, &str) -> rusqlite::Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let accounts = Arc::clone(self.accounts);
        let id = self.recording.id.clone();
        blocking(move || task(&accounts, &id)).await
    }

    /// Writes the staged object down before anything remote happens.
    ///
    /// It is derivable from the recording id, but the deletion path reads it
    /// from the row, and a delivery that ended anywhere except success used to
    /// leave that column empty: the bytes stayed in the bucket with nothing
    /// naming them.
    async fn stage_object(&self) -> Result<(), Stopped> {
        let gcs_object = self.gcs_object.clone();
        let recorded = self
            .on_row(move |accounts, id| set_gcs_object(accounts, id, &gcs_object))
            .await;
        match recorded {
            Ok(true) => Ok(()),

            // `Err` is not `Ok(false)`. A database failure is not a confirmed
            // state race, and treating it as one sends the cleanup path after
            // media that is still wanted.
            Err(error) => Err(self.stop_on(
                "record_object",
                "the staged object could not be written down",
                &error,
            )),

            // Nothing remote happens until this is written down, and it is
            // written only for a recording that is still transferring. Creating
            // media whose cleanup handle was never recorded, or creating it at
            // all for a recording that already ended, are the two failures this
            // ordering exists to prevent.
            Ok(false) => Err(self.stop(
                "record_object",
                "the staged object could not be written to a transferring recording",
            )),
        }
    }

    /// Writes media only to a Drive file whose ID is already on the row.
    ///
    /// Drive may finish a final chunk after our request times out. Retention
    /// deletes the target of an update even while its last request is in
    /// flight, on an assumption about Drive no test here checks: an update to a
    /// deleted file fails rather than creating the file again.
    ///
    /// Runs under the upload deadline, so a step that stops here only says what
    /// is owed; [`Self::settle`] pays it outside the deadline.
    async fn upload_file(&self) -> Result<Uploaded, Stopped> {
        let handles = self.on_row(delivery_handles).await;
        let DeliveryHandles {
            drive_file_id: existing,
            grant: existing_grant,
            upload_pending: pending,
        } = match handles {
            Ok(Some(handles)) => handles,

            // Withdrawn or moved on since the object was staged. Nothing was
            // made yet, so only what the recording's end releases goes.
            Ok(None) => {
                return Err(self.lost(
                    "read_handles",
                    "the recording is no longer a transferring one with consent",
                    None,
                    None,
                ));
            }
            Err(error) => {
                return Err(self.stop_on(
                    "read_handles",
                    "the delivery handles could not be read",
                    &error,
                ));
            }
        };

        let made_here = existing.is_none();
        let drive_file_id = match existing {
            Some(id) => id,
            None => self.prepare_file().await?,
        };
        let uploaded = Uploaded {
            drive_file_id,
            made_here,
            existing_grant,
        };
        if made_here || pending {
            self.write_media(&uploaded).await?;
        }
        Ok(uploaded)
    }

    async fn prepare_file(&self) -> Result<String, Stopped> {
        // Before anything is created. A retry must find its own file rather
        // than make a second one, and the row's `drive_file_id` cannot answer
        // for a file that was created and never written down. A search that
        // fails sends no create and writes no send time: writing it would hold
        // the retry and the deletion back for a file that cannot exist.
        let found = self
            .delivery
            .find_file(&self.recording.id)
            .await
            .map_err(|error| self.stop("prepare_file", &error))?;
        let (file, sent_at) = match found {
            Some(file) => (file, None),
            None => {
                let sent_at = self.mark_create_sent().await?;
                let filename = format!("{}.mp4", self.recording.id);
                match self
                    .delivery
                    .create_file(&filename, &self.recording.id)
                    .await
                {
                    Ok(file) => (file, Some(sent_at)),
                    Err(failure) => return Err(self.create_failed(sent_at, &failure).await),
                }
            }
        };
        let stored = {
            let file = file.clone();
            self.on_row(move |accounts, id| reserve_drive_file(accounts, id, &file, sent_at))
                .await
        };
        match stored {
            Ok(true) => Ok(file),
            Ok(false) => Err(self.lost(
                "record_file",
                "the Drive file id could not be written to a transferring recording",
                Some(file),
                sent_at,
            )),
            Err(error) => Err(self.stop_on(
                "record_file",
                "the Drive file id could not be written down",
                &error,
            )),
        }
    }

    /// Writes down that a Drive create is about to be sent, as the last step
    /// before it is. Drive can finish a create whose answer this worker never
    /// reads, and nothing then names the file; a retry and a deletion both
    /// wait on this time before they search for it, whether or not the queue
    /// still holds this delivery. The write also asks that the row still names
    /// no file and is still a transferring recording with consent, so a create
    /// is never sent for a row that cannot record its answer.
    async fn mark_create_sent(&self) -> Result<i64, Stopped> {
        let sent_at = self.recorder.clock.now();
        let marked = self
            .on_row(move |accounts, id| mark_create_sent(accounts, id, sent_at))
            .await;
        match marked {
            Ok(true) => Ok(sent_at),
            Ok(false) => Err(self.lost(
                "record_create",
                "the Drive create could not be written to a transferring recording",
                None,
                None,
            )),
            Err(error) => Err(self.stop_on(
                "record_create",
                "the Drive create could not be written down",
                &error,
            )),
        }
    }

    /// A failed create, audited. One Drive refused made no file, so the send
    /// time this call wrote is cleared, by the argument [`end_create_wait`]
    /// gives, and neither the retry nor a deletion waits an hour on it. One
    /// that may still land keeps the time.
    async fn create_failed(&self, sent_at: i64, failure: &CreateFailure) -> Stopped {
        if let CreateFailure::NotCreated(_) = failure {
            let ended = self
                .on_row(move |accounts, id| end_create_wait(accounts, id, sent_at))
                .await;

            // Logged rather than dropped: the row then waits out the hour on a
            // create that made nothing, which is slow but not wrong.
            if let Err(error) = ended {
                eprintln!(
                    "WARNING: recording {} waits on a refused Drive create: {error}",
                    self.recording.id
                );
            }
        }
        self.stop("prepare_file", &failure.to_string())
    }

    async fn write_media(&self, uploaded: &Uploaded) -> Result<(), Stopped> {
        let drive_file_id = uploaded.drive_file_id.as_str();
        self.delivery
            .transfer(&self.gcs_object, drive_file_id)
            .await
            .map_err(|error| self.stop("transfer", &error))?;
        let stored = {
            let file = drive_file_id.to_string();
            self.on_row(move |accounts, id| mark_file_uploaded(accounts, id, &file))
                .await
        };
        match stored {
            Ok(true) => Ok(()),
            Ok(false) => Err(self.lost(
                "record_upload",
                "the recording no longer owns the unfinished upload",
                uploaded.made_here.then(|| drive_file_id.to_string()),
                None,
            )),
            Err(error) => Err(self.stop_on(
                "record_upload",
                "the completed upload could not be written down",
                &error,
            )),
        }
    }

    /// A failed step, audited; its row write is owed.
    fn stop(&self, step: &'static str, error: &str) -> Stopped {
        self.failed(step, error);
        Stopped::Failed
    }

    /// A step the database failed, audited with the database's own error after
    /// what was not read or written. Without it the line cannot tell a locked
    /// database from a full disk, and those are different things to fix.
    fn stop_on(&self, step: &'static str, what: &str, error: &rusqlite::Error) -> Stopped {
        self.stop(step, &format!("{what}: {error}"))
    }

    /// A lost race in the upload, audited; the cleanup of `file` is owed,
    /// and `create_sent_at` is the send time of the create that answered with
    /// it when the row may still carry that time.
    fn lost(
        &self,
        step: &'static str,
        error: &str,
        file: Option<String>,
        create_sent_at: Option<i64>,
    ) -> Stopped {
        self.failed(step, error);
        Stopped::Lost {
            step,
            file,
            permission: None,
            create_sent_at,
        }
    }

    /// Does what a stopped delivery owes, outside the upload deadline. A
    /// cleanup cut off by that deadline would leave the file this delivery
    /// reserved in the Drive with nothing naming it.
    ///
    /// A failure is recorded against the row, so the retry count and the
    /// reason belong to this delivery. A lost race undoes the parts of this
    /// delivery that landed, for a row somebody else has already moved on from.
    async fn settle(&self, stopped: Stopped) -> Failure {
        match stopped {
            Stopped::Failed => {
                record_delivery_failure(
                    self.accounts,
                    self.recorder,
                    &self.recording.id,
                    self.claim,
                )
                .await;
            }
            Stopped::Lost {
                step,
                file,
                permission,
                create_sent_at,
            } => {
                let permission = permission
                    .as_ref()
                    .map(|(file, permission)| (file.as_str(), permission.as_str()));
                clean_up_after_losing(
                    self.accounts,
                    self.delivery,
                    &self.recording.id,
                    step,
                    (file.as_deref(), permission),
                    create_sent_at,
                    &self.gcs_object,
                )
                .await;
            }
        }
        Failure::Drive
    }

    /// Grants the recipient time-limited access, or keeps or extends the grant
    /// an earlier attempt made, and writes the permission and deadline down
    /// before returning.
    async fn share_file(
        &self,
        uploaded: &Uploaded,
        recipient_email: &str,
        retention_seconds: i64,
    ) -> Result<Shared, Stopped> {
        let now = self.recorder.clock.now();
        let min_expires_at = min_grant_expiry(now, retention_seconds);

        // Read from the clock here rather than before the upload. A fresh or
        // extended deadline is the whole retention window, and an upload that
        // took minutes would otherwise hand the candidate less of it.
        let expires_at = now + retention_seconds;
        let (permission_id, expires_at) = match &uploaded.existing_grant {
            Some(Grant {
                id,
                expires_at: Some(at),
            }) if *at > min_expires_at => {
                return Ok(Shared {
                    permission_id: id.clone(),
                    made_here: false,
                });
            }
            Some(Grant { id, .. }) => match self.extend_grant(uploaded, id, expires_at).await? {
                PermissionExtension::Moved => (id.clone(), expires_at),
                PermissionExtension::Gone => {
                    self.share_fresh(uploaded, recipient_email, retention_seconds)
                        .await?
                }
            },
            None => {
                self.share_fresh(uploaded, recipient_email, retention_seconds)
                    .await?
            }
        };
        self.record_permission(uploaded, &permission_id, Some(expires_at))
            .await?;
        Ok(Shared {
            permission_id,
            made_here: true,
        })
    }

    /// Writes the grant down under the claim. `expires_at` is the deadline
    /// Drive confirmed, or `None` while it has confirmed none.
    async fn record_permission(
        &self,
        uploaded: &Uploaded,
        permission_id: &str,
        expires_at: Option<i64>,
    ) -> Result<(), Stopped> {
        let stored = {
            let permission_id = permission_id.to_string();
            let claim = self.claim.to_string();
            self.on_row(move |accounts, id| {
                set_drive_permission(accounts, id, &permission_id, expires_at, &claim)
            })
            .await
        };
        match stored {
            Ok(true) => Ok(()),
            Err(error) => Err(self.stop_on(
                "record_permission",
                "the permission id could not be written down",
                &error,
            )),
            Ok(false) => {
                self.failed(
                    "record_permission",
                    "the permission id could not be written to a transferring recording",
                );
                Err(Self::lost_grant(
                    "record_permission",
                    uploaded,
                    permission_id,
                ))
            }
        }
    }

    /// A row lost with a grant on Drive: the cleanup of both is owed.
    fn lost_grant(step: &'static str, uploaded: &Uploaded, permission_id: &str) -> Stopped {
        let drive_file_id = &uploaded.drive_file_id;
        Stopped::Lost {
            step,
            file: uploaded.made_here.then(|| drive_file_id.clone()),
            permission: Some((drive_file_id.clone(), permission_id.to_string())),
            create_sent_at: None,
        }
    }

    /// Asks Drive for a new grant, and answers with its id and deadline.
    ///
    /// The user may already hold a grant on this file that no row names, and
    /// Drive does not document whether a share then moves its `expirationTime`.
    /// So the share only settles the id, and an extension settles the deadline.
    /// The id is written down between the two, with no deadline: a permission
    /// nothing names is one nothing can revoke, and a retry extends a grant
    /// with no deadline rather than reusing it.
    ///
    /// The deadline is read from the clock here: after a lapsed grant the
    /// extension and the clear took up to a request timeout each, and the
    /// reading `share_file` extended with would come up short by that much.
    async fn share_fresh(
        &self,
        uploaded: &Uploaded,
        recipient_email: &str,
        retention_seconds: i64,
    ) -> Result<(String, i64), Stopped> {
        let expires_at = self.recorder.clock.now() + retention_seconds;
        let permission_id = self
            .delivery
            .share(&uploaded.drive_file_id, recipient_email, expires_at)
            .await
            .map_err(|error| self.stop("share", &error))?;
        self.record_permission(uploaded, &permission_id, None)
            .await?;
        match self
            .extend_grant(uploaded, &permission_id, expires_at)
            .await?
        {
            PermissionExtension::Moved => Ok((permission_id, expires_at)),
            PermissionExtension::Gone => Err(self.stop(
                "share",
                "Drive does not hold the permission it answered with",
            )),
        }
    }

    /// Moves the grant the row names to `expires_at`. On `Gone` the row has
    /// already forgotten the grant, so a fresh share can be written down in its
    /// place: `set_drive_permission` refuses a different id while the old one
    /// is stored.
    ///
    /// A refusal is a failed attempt only while the row is still this one's.
    /// Otherwise it is a lost race that leaves a live grant, and a withdrawal
    /// has to end that at once.
    async fn extend_grant(
        &self,
        uploaded: &Uploaded,
        permission_id: &str,
        expires_at: i64,
    ) -> Result<PermissionExtension, Stopped> {
        let drive_file_id = uploaded.drive_file_id.as_str();
        match self
            .delivery
            .extend_permission(drive_file_id, permission_id, expires_at)
            .await
        {
            Ok(PermissionExtension::Moved) => return Ok(PermissionExtension::Moved),
            Ok(PermissionExtension::Gone) => {}
            Err(error) => {
                let stopped = self.stop("extend_permission", &error);
                let claim = self.claim.to_string();
                let owned = self
                    .on_row(move |accounts, id| {
                        accounts.with(|connection| still_owned(connection, id, &claim))
                    })
                    .await;
                return Err(match owned {
                    Ok(false) => Self::lost_grant("extend_permission", uploaded, permission_id),
                    Ok(true) => stopped,
                    Err(error) => self.stop_on(
                        "extend_permission",
                        "the claim could not be read after a refused extension",
                        &error,
                    ),
                });
            }
        }
        let forgotten = {
            let permission_id = permission_id.to_string();
            let claim = self.claim.to_string();
            self.on_row(move |accounts, id| {
                forget_lapsed_permission(accounts, id, &permission_id, &claim)
            })
            .await
        };
        match forgotten {
            Ok(true) => Ok(PermissionExtension::Gone),
            Err(error) => Err(self.stop_on(
                "forget_permission",
                "the lapsed permission could not be cleared",
                &error,
            )),
            Ok(false) => Err(self.lost(
                "forget_permission",
                "the lapsed permission could not be cleared from a transferring recording",
                uploaded.made_here.then(|| drive_file_id.to_string()),
                None,
            )),
        }
    }

    /// Marks the recording delivered, which is the write that makes it `Ready`.
    async fn finish(&self, uploaded: &Uploaded, shared: &Shared) -> Result<(), Stopped> {
        let finished = {
            let clock = Arc::clone(&self.recorder.clock);
            let permission_id = shared.permission_id.clone();
            let claim = self.claim.to_string();
            self.on_row(move |accounts, id| {
                finish_delivery(accounts, clock.as_ref(), id, &permission_id, &claim)
            })
            .await
        };
        match finished {
            Ok(Finished::Ready) => Ok(()),
            Ok(Finished::GrantCleared) => Err(self.stop(
                "finish",
                "the Drive permission was cleared or replaced before the delivery finished",
            )),
            Err(error) => {
                Err(self.stop_on("finish", "the delivery could not be written down", &error))
            }

            // A lost race, not a failure of this delivery: somebody else moved
            // the row and their state is the right one, so recording a failure
            // over it would overwrite a newer answer with an older complaint.
            // What this delivery made goes with it, because nothing is going to
            // come back for a file belonging to a recording that ended.
            Ok(Finished::Lost) => {
                audit(
                    "recording_delivery_lost",
                    &self.recording.id,
                    &[("step", "finish")],
                );
                let drive_file_id = &uploaded.drive_file_id;
                Err(Stopped::Lost {
                    step: "finish",
                    file: uploaded.made_here.then(|| drive_file_id.clone()),
                    permission: shared
                        .made_here
                        .then(|| (drive_file_id.clone(), shared.permission_id.clone())),
                    create_sent_at: None,
                })
            }
        }
    }
}

/// What a delivery that lost its row may delete.
///
/// Two questions, not one, and they have different answers. A Drive file this
/// invocation uploaded and could not record is nobody's and always goes. The
/// staged object belongs to the recording, and goes only when the recording is
/// over.
#[derive(Default)]
struct CleanupScope {
    /// What this call created. `false` only when the row could not be read,
    /// because not knowing is not permission to delete.
    mine: bool,
    /// The staged object, which another delivery may still be reading from and
    /// which retention owns.
    object: bool,
    /// The current delivery may still need a file referenced by its row.
    keep_file: Option<String>,
    /// The grants on `keep_file` the row still stands behind. Drive gives one
    /// user the same permission id on a file however often it is shared, so a
    /// loser's grant can be the one a successor recorded or is about to record,
    /// and revoking it would leave that delivery naming a dead grant.
    keep_permission: KeptGrant,
}

/// Which of a lost delivery's grants on the row's file stay on Drive.
#[derive(Default)]
enum KeptGrant {
    /// A withdrawn row, a failed one no retry comes back to, or a `ready` one
    /// that names no grant: every grant this call made goes at once. A row
    /// that could not be read never gets here: `CleanupScope::default()` has
    /// `mine` false and revokes nothing.
    #[default]
    Nothing,
    /// The grant named by a row with consent that is `ready`, `transferring`
    /// or [`REOPENABLE`]. The last is one `reopen_delivery` can bring back, and
    /// its retry reuses the grant without asking Drive while the recorded
    /// deadline holds. A different id is not the one the row delivers with,
    /// and goes.
    Recorded(String),
    /// A row with consent that is `transferring` or [`REOPENABLE`] and names no
    /// grant yet. The successor, or the retry `reopen_delivery` starts, shares
    /// the same file with the same user, so Drive hands it this same id, and
    /// `share_fresh` moves the grant to the deadline it records; if neither
    /// gets that far, the grant expires by itself.
    Unrecorded,
}

impl KeptGrant {
    fn covers(&self, permission: &str) -> bool {
        match self {
            Self::Nothing => false,
            Self::Recorded(kept) => kept == permission,
            Self::Unrecorded => true,
        }
    }
}

async fn cleanup_scope(accounts: &Arc<Accounts>, recording_id: &str) -> CleanupScope {
    let accounts = Arc::clone(accounts);
    let id = recording_id.to_string();
    let row = blocking(move || {
        accounts.with(|connection| {
            connection
                .query_row(
                    &format!(
                        "SELECT state, {REOPENABLE}, drive_file_id, drive_permission_id,
                                {CONSENT_PRESENT}
                         FROM recordings WHERE id = ?1"
                    ),
                    [id],
                    |row| {
                        let state: String = row.get(0)?;
                        let reopenable: bool = row.get(1)?;
                        let file: Option<String> = row.get(2)?;
                        let permission: Option<String> = row.get(3)?;
                        let consent: bool = row.get(4)?;
                        Ok((
                            RecordingState::parse(&state),
                            reopenable,
                            file,
                            permission,
                            consent,
                        ))
                    },
                )
                .optional()
        })
    })
    .await;

    // Logged rather than dropped: nothing is deleted for a row that cannot be
    // read, so what this delivery made may stay on Drive.
    let row = row.unwrap_or_else(|error| {
        eprintln!(
            "WARNING: recording {recording_id} could not be read to clean up a lost delivery: {error}"
        );
        None
    });
    let Some((Some(state), reopenable, keep_file, permission, consent)) = row else {
        return CleanupScope::default();
    };
    let held = matches!(state, RecordingState::Ready | RecordingState::Transferring) || reopenable;
    let keep_permission = match permission {
        _ if !(consent && held) => KeptGrant::Nothing,
        Some(permission) => KeptGrant::Recorded(permission),

        // A ready row naming no grant has no successor that will share again.
        None if matches!(state, RecordingState::Ready) => KeptGrant::Nothing,
        None => KeptGrant::Unrecorded,
    };

    match state {
        // A delivery still running or delivered, or one a retry can pick up.
        // Its staged object stays; a file this invocation uploaded and never
        // recorded belongs to no retry, and keeping it would orphan it.
        _ if held => CleanupScope {
            mine: true,
            object: false,
            keep_file,
            keep_permission,
        },
        RecordingState::Failed | RecordingState::CleanupFailed | RecordingState::Deleted => {
            CleanupScope {
                mine: true,
                object: true,
                keep_file: None,
                keep_permission: KeptGrant::Nothing,
            }
        }
        _ => CleanupScope::default(),
    }
}

/// The cleanup one lost delivery is allowed to perform.
///
/// `mine` is what this invocation created: a file it uploaded, and a permission
/// it granted paired with the file that permission is on. A file it reused
/// belongs to an earlier attempt and the staged object belongs to the
/// recording, so deleting either because this call lost a race takes media from
/// somebody who still wants it.
async fn clean_up_after_losing(
    accounts: &Arc<Accounts>,
    delivery: &dyn DeliveryProvider,
    recording_id: &str,
    step: &str,
    mine: (Option<&str>, Option<(&str, &str)>),
    create_sent_at: Option<i64>,
    gcs_object: &str,
) {
    let scope = cleanup_scope(accounts, recording_id).await;
    let (drive_file_id, permission) = if scope.mine { mine } else { (None, None) };
    let drive_file_id = drive_file_id.filter(|file| Some(*file) != scope.keep_file.as_deref());
    let permission = permission.filter(|&(file, permission)| {
        Some(file) != scope.keep_file.as_deref() || !scope.keep_permission.covers(permission)
    });
    let object = scope.object.then_some(gcs_object);
    if drive_file_id.is_none() && permission.is_none() && object.is_none() {
        return;
    }
    let outcome = delivery
        .revoke_and_delete(drive_file_id, permission, object)
        .await;
    let deleted = outcome.is_ok();
    report_cleanup(recording_id, step, outcome);

    // A handle that names a file this call just deleted is worse than no
    // handle: a later attempt reads it, skips the upload, and tries to share
    // something that is not there. Guarded on the value, so a row that has
    // moved on to some other file keeps it.
    //
    // The file the create answered with is gone too, so no create is left that
    // Drive may still finish. A withdrawal that landed while it was out would
    // otherwise hold the row and its replay for the whole wait before a search
    // that can find nothing.
    if deleted && let Some(drive_file_id) = drive_file_id {
        let settled = {
            let accounts = Arc::clone(accounts);
            let recording_id = recording_id.to_string();
            let drive_file_id = drive_file_id.to_string();
            blocking(move || {
                let forgotten = forget_drive_file(&accounts, &recording_id, &drive_file_id);
                let ended = create_sent_at.map_or(Ok(()), |sent_at| {
                    end_create_wait(&accounts, &recording_id, sent_at)
                });
                forgotten.and(ended)
            })
            .await
        };

        // Logged rather than dropped: the row may name a file that is gone, and
        // a later attempt that trusts it shares nothing, or it waits out the
        // hour before a deletion searches.
        if let Err(error) = settled {
            eprintln!(
                "WARNING: recording {recording_id} may still name a deleted Drive file \
                 or wait on its settled create: {error}"
            );
        }
    }
}

/// Stops waiting on a create whose file is deleted.
///
/// Guarded on the send time this call wrote, which is the whole argument here
/// and in [`reserve_drive_file`]: a row that still carries that time is
/// waiting on this call's create and no other. The queue hands the delivery
/// to no other worker while this create is unsettled, so another worker's
/// create overwrites the time with a later one: a replacement that took the
/// row after this worker's claim lapsed under a clock step. One sent before
/// this call's was already settled when the queue let this call send. A row
/// carrying any other time is left as it is, since that create may still
/// land and a deletion has to search for its file.
fn end_create_wait(accounts: &Accounts, recording_id: &str, sent_at: i64) -> rusqlite::Result<()> {
    accounts.with(|connection| {
        connection.execute(
            "
        UPDATE recordings SET drive_create_sent_at = NULL
        WHERE id = ?1 AND drive_create_sent_at = ?2
        ",
            (recording_id, sent_at),
        )?;
        Ok(())
    })
}

/// Give up a Drive handle whose file is gone.
fn forget_drive_file(
    accounts: &Accounts,
    recording_id: &str,
    drive_file_id: &str,
) -> rusqlite::Result<()> {
    accounts.with(|connection| {
        connection.execute(
            &format!(
                "
        UPDATE recordings
        SET {FORGET_DRIVE_FILE},
            {FORGET_DRIVE_PERMISSION}
        WHERE id = ?1 AND drive_file_id = ?2 AND deleted_at IS NULL
        "
            ),
            (recording_id, drive_file_id),
        )?;
        Ok(())
    })
}

/// A cleanup that itself failed, said out loud.
///
/// These run on paths already handling a failure, and swallowing them meant a
/// withdrawal that won mid-delivery could leave a Drive file and staged bytes
/// behind with nothing recorded and nobody told.
fn report_cleanup(recording_id: &str, step: &str, outcome: Result<(), String>) {
    if let Err(error) = outcome {
        audit(
            "recording_cleanup_failed",
            recording_id,
            &[
                ("step", step),
                ("error", &error),
                ("reason", Failure::Cleanup.as_str()),
                ("action", Failure::Cleanup.recovery()),
            ],
        );
    }
}

/// A delivery attempt that did not work, without moving the recording.
///
/// The row stays in `transferring` while attempts remain, because the bytes are
/// still in the staging bucket and another attempt is the recovery. The queue
/// fails it with `drive_failed` when its attempts run out. A withdrawn row is
/// not counted: its attempt lost to the withdrawal rather than failing at
/// Drive. Nor is a row whose claim moved on: its retries and its reason belong
/// to the worker that holds it now.
async fn record_delivery_failure(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    recording_id: &str,
    claim: &str,
) {
    let accounts = Arc::clone(accounts);
    let clock = Arc::clone(&recorder.clock);
    let claim = claim.to_string();
    let counted = {
        let recording_id = recording_id.to_string();
        blocking(move || {
            accounts.with(|connection| {
                connection.execute(
                    &format!(
                        "
        UPDATE recordings
        SET error = ?2, retries = retries + 1, updated_at = ?3
        WHERE id = ?1 AND {owns}
        ",
                        owns = delivery_owns(4),
                    ),
                    (&recording_id, Failure::Drive.as_str(), clock.now(), &claim),
                )?;
                Ok(())
            })
        })
        .await
    };

    // A lost claim changes no row and is no error. A database that refused the
    // write is: the queue reschedules with the old count and reason, so this
    // line is the only record of why.
    if let Err(error) = counted {
        eprintln!("WARNING: recording {recording_id} could not count its failed delivery: {error}");
    }
}

/// Writes down that a Drive create is about to be sent.
fn mark_create_sent(accounts: &Accounts, recording_id: &str, now: i64) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings SET drive_create_sent_at = ?2
        WHERE id = ?1 AND drive_file_id IS NULL
          AND {live}
        ",
                live = delivery_live(),
            ),
            (recording_id, now),
        )?;
        Ok(changed > 0)
    })
}

/// A concurrent reservation keeps its ID as the only upload target. The id
/// is the answer a sent create was waited on for, so the wait ends here.
///
/// Only while the row still carries the send time this call wrote, for the
/// reason [`end_create_wait`] gives. Refused, the stale worker deletes its own
/// file as a lost race.
///
/// A file the search found was made by an earlier create, which this call
/// did not send (`sent_at` is `None`). The row then keeps whatever send time
/// it carries: a settled one waits on nothing, and an unsettled one is a
/// replacement's create, still out.
fn reserve_drive_file(
    accounts: &Accounts,
    recording_id: &str,
    drive_file_id: &str,
    sent_at: Option<i64>,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings
        SET drive_file_id = ?2, drive_upload_pending = 1,
            drive_create_sent_at = IIF(?3 IS NULL, drive_create_sent_at, NULL)
        WHERE id = ?1 AND drive_file_id IS NULL
          AND (?3 IS NULL OR drive_create_sent_at = ?3)
          AND {live}
        ",
                live = delivery_live(),
            ),
            (recording_id, drive_file_id, sent_at),
        )?;
        Ok(changed > 0)
    })
}

fn mark_file_uploaded(
    accounts: &Accounts,
    recording_id: &str,
    drive_file_id: &str,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings SET drive_upload_pending = 0
        WHERE id = ?1 AND drive_file_id = ?2
          AND drive_upload_pending = 1
          AND {live}
        ",
                live = delivery_live(),
            ),
            (recording_id, drive_file_id),
        )?;
        Ok(changed > 0)
    })
}

fn set_drive_permission(
    accounts: &Accounts,
    recording_id: &str,
    permission_id: &str,
    expires_at: Option<i64>,
    claim: &str,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings SET drive_permission_id = ?2, drive_permission_expires_at = ?3
        WHERE id = ?1
          AND (drive_permission_id IS NULL OR drive_permission_id = ?2)
          AND {owns}
        ",
                owns = delivery_owns(4),
            ),
            (recording_id, permission_id, expires_at, claim),
        )?;
        Ok(changed > 0)
    })
}

/// Whether the row is still this attempt's, which tells a failed attempt from a
/// lost race when a step wrote nothing.
fn still_owned(
    connection: &rusqlite::Connection,
    recording_id: &str,
    claim: &str,
) -> rusqlite::Result<bool> {
    connection.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM recordings WHERE id = ?1 AND {owns})",
            owns = delivery_owns(2),
        ),
        (recording_id, claim),
        |row| row.get(0),
    )
}

/// Drops a grant Drive no longer holds, only while this attempt still holds
/// the claim and the row still names that grant, so a worker that took the
/// row over keeps the grant it wrote.
fn forget_lapsed_permission(
    accounts: &Accounts,
    recording_id: &str,
    permission_id: &str,
    claim: &str,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings
        SET {FORGET_DRIVE_PERMISSION}
        WHERE id = ?1 AND drive_permission_id = ?2
          AND {owns}
        ",
                owns = delivery_owns(3),
            ),
            (recording_id, permission_id, claim),
        )?;
        Ok(changed > 0)
    })
}

/// A delivery whose recording ended or lost consent must stop before any
/// provider call.
fn set_gcs_object(
    accounts: &Accounts,
    recording_id: &str,
    gcs_object: &str,
) -> rusqlite::Result<bool> {
    accounts.with(|connection| {
        let changed = connection.execute(
            &format!(
                "UPDATE recordings SET gcs_object = ?2
                 WHERE id = ?1 AND {live}",
                live = delivery_live(),
            ),
            (recording_id, gcs_object),
        )?;
        Ok(changed > 0)
    })
}

/// What `finish_delivery` found when it tried to mark the row `ready`.
enum Finished {
    Ready,
    /// Still `transferring` under this claim with `drive_permission_expires_at`
    /// or `drive_permission_id` cleared or replaced before this attempt reached
    /// `finish_delivery`.
    GrantCleared,
    /// No longer `transferring`, consent was withdrawn, or another worker took
    /// the claim: somebody else moved the row.
    Lost,
}

/// Consent can be withdrawn between recording the permission and marking the
/// video ready.
fn finish_delivery(
    accounts: &Accounts,
    clock: &dyn Clock,
    recording_id: &str,
    permission_id: &str,
    claim: &str,
) -> rusqlite::Result<Finished> {
    let now = clock.now();
    accounts.transaction(|connection| {
        let changed = connection.execute(
            &format!(
                "
        UPDATE recordings
        SET expires_at = drive_permission_expires_at,
            state = 'ready',
            -- Cleared, or a delivery that failed once and then worked would be
            -- `ready` still carrying `drive_failed`, and the status route would
            -- tell a candidate their recording had not been delivered.
            error = NULL,
            ready_at = ?2,
            updated_at = ?2
        WHERE id = ?1 AND drive_permission_id = ?3
          AND drive_permission_expires_at IS NOT NULL
          AND {owns}
        ",
                owns = delivery_owns(4),
            ),
            (recording_id, now, permission_id, claim),
        )?;
        if changed != 0 {
            return Ok(Finished::Ready);
        }
        Ok(if still_owned(connection, recording_id, claim)? {
            Finished::GrantCleared
        } else {
            Finished::Lost
        })
    })
}
