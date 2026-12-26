// The fake Drive's provider methods, included into `failure` in
// `tests/recording.rs`, which sits at its line ceiling.
impl DeliveryProvider for FakeDelivery {
    fn create_file<'a>(
        &'a self,
        _filename: &'a str,
        _recording_id: &'a str,
    ) -> BoxFuture<'a, Result<String, codetrial::recording::CreateFailure>> {
        Box::pin(async move {
            if let Some(hook) = self.on_create_file.lock().unwrap().as_ref() {
                hook();
            }
            Ok("drive-file-1".to_string())
        })
    }

    fn transfer<'a>(
        &'a self,
        _gcs_object: &'a str,
        _drive_file_id: &'a str,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push("transfer".to_string());
            let wait = self.on_transfer.lock().unwrap().as_ref().map(|hook| hook());
            if let Some(wait) = wait {
                wait.await;
            }
            if let Some(path) = self.preempt.lock().unwrap().as_ref() {
                let statement = self.preempt_sql.lock().unwrap().clone().unwrap_or_else(|| {
                    "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE state = 'transferring'"
                        .to_string()
                });
                rusqlite::Connection::open(path)
                    .unwrap()
                    .execute(&statement, [])
                    .unwrap();
            }
            if *self.refuse_transfer.lock().unwrap() {
                return Err("the upload was refused".to_string());
            }
            Ok(())
        })
    }

    fn share<'a>(
        &'a self,
        _drive_file_id: &'a str,
        _recipient_email: &'a str,
        expires_at: i64,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push("share".to_string());
            self.shared_expires_at.lock().unwrap().push(expires_at);
            if let Some(path) = self.preempt_share.lock().unwrap().as_ref() {
                rusqlite::Connection::open(path)
                    .unwrap()
                    .execute(
                        "UPDATE recordings SET state = 'failed', error = 'consent_withdrawn' WHERE state = 'transferring'",
                        [],
                    )
                    .unwrap();
            }
            if *self.refuse_share.lock().unwrap() {
                return Err("the permission was refused".to_string());
            }
            Ok("permission-1".to_string())
        })
    }

    fn extend_permission<'a>(
        &'a self,
        drive_file_id: &'a str,
        permission_id: &'a str,
        expires_at: i64,
    ) -> BoxFuture<'a, Result<codetrial::recording::PermissionExtension, String>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(format!(
                "extend_permission on={drive_file_id} permission={permission_id}"
            ));
            let hook = self.on_extend.lock().unwrap().take();
            if let Some(hook) = hook {
                hook();
            }
            if *self.refuse_extend.lock().unwrap() {
                return Err("the permission extension was refused".to_string());
            }

            // Drive's 404 for a grant whose `expirationTime` has passed. It
            // answers once: the share that follows makes a grant Drive holds.
            if std::mem::take(&mut *self.grant_lapsed.lock().unwrap()) {
                return Ok(codetrial::recording::PermissionExtension::Gone);
            }
            self.extended_expires_at.lock().unwrap().push(expires_at);
            Ok(codetrial::recording::PermissionExtension::Moved)
        })
    }

    fn revoke_and_delete<'a>(
        &'a self,
        drive_file_id: Option<&'a str>,
        permission: Option<(&'a str, &'a str)>,
        gcs_object: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            // The arguments, not just the call. A cleanup that removed the
            // Drive file and left the staged bytes would pass an assertion that
            // only counted calls. The permission carries the file it is on,
            // which is not always the file being deleted.
            self.calls.lock().unwrap().push(format!(
                "revoke_and_delete file={} permission={} on={} object={}",
                drive_file_id.unwrap_or("-"),
                permission.map_or("-", |(_, id)| id),
                permission.map_or("-", |(file, _)| file),
                gcs_object.unwrap_or("-")
            ));
            if *self.refuse_delete.lock().unwrap() {
                return Err("the file would not delete".to_string());
            }
            Ok(())
        })
    }

    fn revoke<'a>(
        &'a self,
        drive_file_id: &'a str,
        permission_id: &'a str,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            self.calls.lock().unwrap().push(format!(
                "revoke on={drive_file_id} permission={permission_id}"
            ));
            if *self.refuse_revoke.lock().unwrap() {
                return Err("the permission would not revoke".to_string());
            }
            Ok(())
        })
    }

    fn delete_file<'a>(&'a self, drive_file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        if let Some(hook) = self.on_delete_file.lock().unwrap().as_ref() {
            hook();
        }
        Box::pin(async move {
            self.calls
                .lock()
                .unwrap()
                .push(format!("delete_file file={drive_file_id}"));
            if *self.refuse_delete.lock().unwrap() {
                return Err("the file would not delete".to_string());
            }
            Ok(())
        })
    }

    fn delete_object<'a>(&'a self, gcs_object: &'a str) -> BoxFuture<'a, Result<(), String>> {
        if let Some(hook) = self.on_delete_object.lock().unwrap().as_ref() {
            hook();
        }
        Box::pin(async move {
            self.calls
                .lock()
                .unwrap()
                .push(format!("delete_object object={gcs_object}"));
            if *self.refuse_object_delete.lock().unwrap() {
                return Err("the staged object would not delete".to_string());
            }
            Ok(())
        })
    }

    fn find_file<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, String>> {
        self.calls.lock().unwrap().push(format!("find_file {id}"));
        Box::pin(async move { self.drive_holds.lock().unwrap().clone().transpose() })
    }
}

/// The call that sets a grant's deadline, which also follows every share.
pub(crate) const EXTENDED: &str = "extend_permission on=drive-file-1 permission=permission-1";

/// The Drive grant a row names, and its deadline.
pub(crate) fn grant(db: &rusqlite::Connection, id: &str) -> (Option<String>, Option<i64>) {
    db.query_row(
        "SELECT drive_permission_id, drive_permission_expires_at FROM recordings WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

/// One delivery attempt, to the recording's own recipient.
pub(crate) async fn deliver(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
    recording: &Recording,
) -> Result<RecordingState, Failure> {
    deliver_for(accounts, recorder, delivery, recording, RETENTION_SECONDS).await
}

/// Queues, claims and delivers once with `retention_seconds`, then lets the
/// queue row go.
pub(crate) async fn deliver_for(
    accounts: &Arc<Accounts>,
    recorder: &Recorder,
    delivery: &dyn DeliveryProvider,
    recording: &Recording,
    retention_seconds: i64,
) -> Result<RecordingState, Failure> {
    let now = recorder.clock.now();
    codetrial::recording::enqueue_delivery(accounts, &recording.id, now).unwrap();
    let (_, claim) = codetrial::recording::claim_delivery(accounts, now)
        .unwrap()
        .unwrap();
    let outcome = deliver_recording(
        accounts,
        recorder,
        delivery,
        recording,
        "one@example.test",
        retention_seconds,
        &claim,
    )
    .await;
    codetrial::recording::finish_delivery_work(accounts, &recording.id, &claim).unwrap();
    outcome
}
