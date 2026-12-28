//! Private, explicitly selected peer audio artifacts. These are member-scoped
//! session records, separate from the AI interview's email delivery pipeline.
use crate::accounts::Accounts;
use rusqlite::{OptionalExtension, params};
use std::path::Path;
use std::sync::Mutex;
mod wav;
#[cfg(test)]
pub(crate) use crate::config::ensure_private_directory;
pub(crate) use wav::{PeerAudioArtifact, PeerAudioWriter, audio_path, wav_header};
pub(crate) const RETENTION_SECONDS: i64 = 24 * 60 * 60;

/// Held from a row's claim until its files are gone and it is settled. The
/// timed sweep and a member's delete run on different threads, and a second
/// claim of the same row could unlink the file of a capture started again
/// once the first had settled it. It guards no data, so a panic under it
/// leaves nothing to distrust.
static PURGING: Mutex<()> = Mutex::new(());

/// Records that a capture began. A row that failed is a capture the member is
/// starting again, so it becomes a recording with a deadline of its own; any
/// other row is left as it is, so a withdrawal is never resurrected.
pub(crate) fn mark_started(
    accounts: &Accounts,
    id: &str,
    now: i64,
    max_seconds: u64,
) -> rusqlite::Result<()> {
    let expires_at = now
        .saturating_add(i64::try_from(max_seconds).unwrap_or(i64::MAX))
        .saturating_add(300);
    accounts.with(|c| {
        c.execute(
            "INSERT INTO peer_audio_records(session_id,status,created_at,expires_at)
             VALUES(?1,'recording',?2,?3) ON CONFLICT(session_id) DO UPDATE
             SET status='recording',expires_at=excluded.expires_at,purged_at=NULL
             WHERE peer_audio_records.status='failed'",
            params![id, now, expires_at],
        )
        .map(drop)
    })
}

pub(crate) fn mark_ready(
    accounts: &Accounts,
    id: &str,
    artifact: &PeerAudioArtifact,
    now: i64,
) -> rusqlite::Result<()> {
    let bytes = i64::try_from(artifact.bytes).unwrap_or(i64::MAX);
    let duration_ms = i64::try_from(artifact.duration_ms).unwrap_or(i64::MAX);
    accounts.with(|c| {
        c.execute(
            "UPDATE peer_audio_records SET status='ready',bytes=?2,duration_ms=?3,expires_at=?4
             WHERE session_id=?1 AND status='recording'",
            params![
                id,
                bytes,
                duration_ms,
                now.saturating_add(RETENTION_SECONDS)
            ],
        )
        .map(drop)
    })
}

pub(crate) fn mark_failed(accounts: &Accounts, id: &str, now: i64) -> rusqlite::Result<()> {
    accounts.with(|c| {
        c.execute(
            "UPDATE peer_audio_records SET status='failed',expires_at=?2
             WHERE session_id=?1 AND status='recording'",
            params![id, now],
        )
        .map(drop)
    })
}

/// Fails every capture still recording. Called once when the server starts: no
/// observer survives a restart, so a row left recording has no writer, and
/// without this it and its part file wait out the capture's whole deadline.
/// Returns how many rows it failed.
pub(crate) fn fail_interrupted(accounts: &Accounts, now: i64) -> rusqlite::Result<usize> {
    accounts.with(|c| {
        c.execute(
            "UPDATE peer_audio_records SET status='failed',expires_at=?1 WHERE status='recording'",
            params![now],
        )
    })
}

pub(crate) struct AudioRecord {
    pub status: String,
    pub bytes: u64,
    pub duration_ms: u64,
    pub expires_at: i64,
    pub purged_at: Option<i64>,
}

pub(crate) fn record(accounts: &Accounts, id: &str) -> rusqlite::Result<Option<AudioRecord>> {
    accounts.with(|c| {
        c.query_row(
            "SELECT status,bytes,duration_ms,expires_at,purged_at FROM peer_audio_records
             WHERE session_id=?1",
            [id],
            |row| {
                Ok(AudioRecord {
                    status: row.get(0)?,
                    bytes: u64::try_from(row.get::<_, i64>(1)?).unwrap_or(0),
                    duration_ms: u64::try_from(row.get::<_, i64>(2)?).unwrap_or(0),
                    expires_at: row.get(3)?,
                    purged_at: row.get(4)?,
                })
            },
        )
        .optional()
    })
}

/// Move a completed artifact into deletion before touching its file, so every
/// later read is refused even when unlink needs a retry. The observer closes
/// its writer before the request removes the saved or partial file.
pub(crate) fn withdraw(accounts: &Accounts, id: &str, now: i64) -> rusqlite::Result<()> {
    accounts.with(|c| {
        // A withdrawal before capture begins has no row to update; recording it
        // keeps the observer from starting a capture the member refused.
        c.execute(
            "INSERT INTO peer_audio_records(session_id,status,created_at,expires_at)
             VALUES(?1,'deleted',?2,?2) ON CONFLICT(session_id) DO UPDATE
             SET status='deleted',expires_at=excluded.expires_at",
            params![id, now],
        )
        .map(drop)
    })
}

pub(crate) fn sweep(accounts: &Accounts, dir: &Path, now: i64) -> rusqlite::Result<()> {
    let ids = accounts.with(|c| {
        c.prepare(
            "SELECT session_id FROM peer_audio_records WHERE expires_at<=?1 AND purged_at IS NULL",
        )?
        .query_map([now], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()
    })?;
    purge(accounts, dir, now, ids)
}

/// Removes the files of rows the sweep read as expired. A row is claimed first,
/// marked deleted only if it is still expired, as `withdraw` does before it
/// touches a file: a capture that was started again after the read has a new
/// deadline and is skipped, and one that starts after the claim finds the
/// refusal instead of a file about to vanish.
///
/// A capture that failed goes back to saying so once its files are gone, since
/// nobody deleted it. The claim marks it with an expiry of zero, which a
/// withdrawal made in the meantime overwrites, and then it stays deleted.
fn purge(accounts: &Accounts, dir: &Path, now: i64, ids: Vec<String>) -> rusqlite::Result<()> {
    for id in ids {
        let _purging = PURGING.lock().unwrap_or_else(|e| e.into_inner());
        let claimed = accounts.with(|c| {
            c.execute(
                "UPDATE peer_audio_records SET status='deleted',
                 expires_at=CASE status WHEN 'failed' THEN 0 ELSE expires_at END
                 WHERE session_id=?1 AND expires_at<=?2 AND purged_at IS NULL",
                params![id, now],
            )
        })?;
        if claimed == 0 {
            continue;
        }
        let Ok(path) = audio_path(dir, &id) else {
            continue;
        };
        let mut removed = true;

        // The part file first: a writer finishing in between renames it onto
        // the final name, which the second removal then still catches.
        for file in [&path.with_extension("wav.part"), &path] {
            if let Err(error) = std::fs::remove_file(file)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                eprintln!("could not delete peer audio {}: {error}", file.display());
                removed = false;
            }
        }
        accounts.with(|c| {
            c.execute(
                "UPDATE peer_audio_records SET bytes=0,
                 status=CASE WHEN ?2 AND expires_at=0 THEN 'failed' ELSE 'deleted' END,
                 purged_at=CASE WHEN ?2 THEN ?3 ELSE NULL END WHERE session_id=?1",
                params![id, removed, now],
            )
            .map(drop)
        })?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/unit/peer_audio/store.rs"]
mod tests;
