//! Append-only account database migrations, applied in version order.

use std::path::Path;

/// Bumped whenever a migration is added below. SQLite carries it in the file
/// header, so an existing database announces which migrations it has already
/// run instead of quietly keeping an old shape behind `IF NOT EXISTS`.
pub const ACCOUNT_SCHEMA_VERSION: i64 = 19;

/// Migrations in order, each one taking the database from index `n` to `n + 1`.
/// Append, never edit: an entry that has already run somewhere will not run
/// again.
const ACCOUNT_MIGRATIONS: &[&str] = &[
    CREATE_ACCOUNT_TABLES,
    INDEX_REPORTS_BY_USER,
    DISCARD_CLEARTEXT_SESSIONS,
    ADD_VERIFIED_EMAIL,
    CREATE_INTERVIEWS,
    CREATE_RECORDINGS,
    CREATE_RECORDING_EVENTS,
    CREATE_REPLAY_EVENTS,
    CREATE_DELIVERY_QUEUE,
    INDEX_RECORDINGS_BY_ROOM,
    ALLOW_BOARD_REPLAY_EVENTS,
    include_str!("peer/schema.sql"),
    include_str!("peer/discovery.sql"),
    concat!(
        include_str!("peer/observer.sql"),
        "\n",
        include_str!("../peer_audio/schema.sql")
    ),
    INDEX_PEER_SESSIONS_BY_CREATOR,
    ADD_DRIVE_DELIVERY_COLUMNS,
    INDEX_REPLAY_EVENTS_BY_SIZE,
    ADD_DRIVE_PERMISSION_EXPIRES_AT,
    INDEX_REPORTS_BY_INTERVIEW,
];

pub fn initialize_account_database(path: &Path) -> rusqlite::Result<()> {
    let mut connection = rusqlite::Connection::open(path)?;
    initialize_connection(&mut connection)
}

pub(crate) fn initialize_connection(connection: &mut rusqlite::Connection) -> rusqlite::Result<()> {
    // WAL, because every login is a write and the default rollback journal
    // fsyncs per statement while blocking readers. The timeout goes first:
    // converting a fresh database to WAL needs an exclusive lock, and without a
    // timeout already in force that conversion fails instantly the one time
    // another process is attached. Foreign keys belong here rather than inside
    // a migration, because SQLite ignores that pragma once a transaction is
    // open and a migration needing a cascade would find enforcement quietly
    // off.
    //
    // rusqlite already sets this exact timeout on every connection it opens, so
    // this line changes nothing today. It stays because the value is load
    // bearing for everything below and a library default is a thin place to
    // rest that on: the day rusqlite picks a different number, the failure
    // would be a startup race nobody could reproduce.
    connection.execute_batch("PRAGMA busy_timeout = 5000;")?;

    // Converting a fresh database to WAL takes an exclusive lock. Measured
    // against a held lock it waits out the full timeout and then fails anyway,
    // so it shares the retry boundary with the migration rather than getting
    // one shot at it. Both are idempotent and both fail the same way.
    //
    // No sleep between attempts: each one already spent up to five seconds
    // inside SQLite's busy handler, and a pause on top of that is rounding
    // error on a wait that long.
    //
    // One timeout is not always enough. `INDEX_REPORTS_BY_INTERVIEW` rewrites
    // every stored report under the write lock, over a second for each account
    // full of them, so a few such accounts outlast it. A second server started
    // meanwhile waits here, and once the first commits it finds the work done.
    // If every attempt expires it has written nothing: it refuses to start
    // (`launch::initialize_accounts`), and starting it again after the first
    // has committed works. No test reaches this, since one would have to sleep
    // past the timeout.
    let mut attempts = 0;
    loop {
        attempts += 1;
        match connection
            .execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
            .and_then(|()| migrate(connection))
        {
            Err(error) if attempts < MIGRATION_ATTEMPTS && is_locked(&error) => {}
            result => return result,
        }
    }
}

/// Three tries at five seconds each, which still fails inside a deployment's
/// patience. A migration over many full accounts can outlast all three.
const MIGRATION_ATTEMPTS: u32 = 3;

fn is_locked(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

/// The refusal must carry its own text: rusqlite's `InvalidQuery` displays as
/// "Query is not read-only", which sent a user who had only opened a newer
/// build's database looking at SQL.
fn schema_version_error(message: String) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
        Some(message),
    )
}

fn migrate(connection: &mut rusqlite::Connection) -> rusqlite::Result<()> {
    // Steady state is "already migrated", and every startup takes this path.
    // Reading first keeps it a plain read instead of a write transaction that
    // dirties the header page and fsyncs to store the version it already holds.
    // Out-of-range values fall through to be rejected below.
    let applied: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if applied == ACCOUNT_SCHEMA_VERSION {
        return Ok(());
    }

    // Take the write lock before re-reading user_version. Two processes
    // starting together must not both run the same migration batch, and the
    // read above is not part of this transaction, so it cannot be trusted.
    let transaction =
        connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let applied: i64 = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    // Below zero the counter is corrupt, and casting it to an index would panic
    // rather than say so. Past the last migration means running today's queries
    // against tomorrow's tables.
    let Ok(index) = usize::try_from(applied) else {
        return Err(schema_version_error(format!(
            "database schema version {applied} is not a valid version number; the file's user_version is corrupt"
        )));
    };
    let Some(pending) = ACCOUNT_MIGRATIONS.get(index..) else {
        return Err(schema_version_error(format!(
            "database schema version {applied} is newer than this build supports ({ACCOUNT_SCHEMA_VERSION}); run the build that wrote it, or a later one"
        )));
    };
    for migration in pending {
        transaction.execute_batch(migration)?;
    }
    transaction.execute_batch(&format!("PRAGMA user_version = {ACCOUNT_SCHEMA_VERSION}"))?;
    transaction.commit()
}

/// Rows written before [`session_key`] existed hold the bearer token itself, so
/// there is nothing to migrate: the value that would have to be hashed is the
/// secret being hidden, and anyone who already copied the file has it. Everyone
/// signs in again once, which is also the correct response to tokens that were
/// stored in the clear.
const DISCARD_CLEARTEXT_SESSIONS: &str = "DELETE FROM sessions;";

const CREATE_ACCOUNT_TABLES: &str = "
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY,
            github_id INTEGER NOT NULL UNIQUE,
            login TEXT NOT NULL,
            avatar_url TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS reports (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            problem_id TEXT NOT NULL,
            payload TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
";

/// Where a recording can be delivered, and whether anyone checked.
///
/// Two columns rather than one, because "no address" and "an address nobody
/// verified" have to be told apart: the second is what a self-declared sign-in
/// would produce if it were ever allowed to write one, and delivering a
/// recording to it would mean mailing an interview to whoever typed the
/// handle. `email_verified` defaults to 0, so every row that predates this
/// migration is unverified, which is what it was.
const ADD_VERIFIED_EMAIL: &str = "
        ALTER TABLE users ADD COLUMN email TEXT;
        ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
";

/// One row per interview a candidate agreed to have recorded.
///
/// Consent is a fact with a time and a version, not a boolean: the disclosure
/// text changes, and "they agreed" is worthless without "to what, and when".
/// The row is written before anything is recorded, so an interview with no row
/// here is an interview no Egress call may be made for.
///
/// `consent_withdrawn_at` is nullable and set once. Withdrawal does not delete
/// the row, because the record that consent existed and was taken back is
/// exactly what a later deletion has to be justified by.
///
/// `room_name` is claimed once, by the token request. One consent is one
/// interview: without the claim the same id mints recorded rooms without limit,
/// and a candidate who agreed to be recorded once would have agreed to all of
/// them.
///
/// The partial unique index is what makes "one pending interview per account
/// and wording" true across processes rather than only inside one. The
/// in-process mutex serializes this server's own queries and says nothing about
/// a second `codetrial web` on the same database, which is a supported shape.
/// It is keyed on the wording too, so a version bump takes fresh consent
/// instead of being blocked by the row it replaces.
///
/// `ON DELETE CASCADE` follows `reports`: an account that goes takes its
/// interviews with it.
const CREATE_INTERVIEWS: &str = "
        CREATE TABLE IF NOT EXISTS interviews (
            id TEXT PRIMARY KEY,
            account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            consent_version TEXT NOT NULL,
            consent_at INTEGER NOT NULL,
            consent_withdrawn_at INTEGER,
            room_name TEXT
        );

        CREATE INDEX IF NOT EXISTS interviews_by_account ON interviews(account_id);

        CREATE UNIQUE INDEX IF NOT EXISTS interviews_pending_per_account
            ON interviews(account_id, consent_version)
            WHERE room_name IS NULL AND consent_withdrawn_at IS NULL;
";

/// One row per recording, and the only place CodeTrial knows a media file
/// exists.
///
/// Nothing here holds media. What it holds is the handles: which room, which
/// Egress job, which staged object, which Drive file and permission, and who
/// the file was shared with. Losing a row does not lose a recording, it loses
/// the ability to find and delete one, which is why the foreign key is
/// `RESTRICT` rather than `CASCADE`. Deleting an account cascades into
/// `interviews`, that cascade reaches this `RESTRICT`, and the whole delete
/// fails; the file outlives the row and nothing else knows where it is.
///
/// The two `CHECK`s are one rule read in both directions: a recording that
/// exists must know which room it recorded and who it is for, and a recording
/// that has been deleted must have given up both, along with every locator for
/// bytes that are gone. `NOT NULL` could state the first half and not the
/// second, and a tombstone that quietly kept a candidate's address would be a
/// deletion that deleted the wrong thing. The ids stay: `egress_id` and the
/// tombstone fields are what a later audit is answered from.
///
/// Removing the row itself stays an explicit step. `RESTRICT` does not soften
/// once `deleted_at` is set, so whatever deletes accounts has to delete their
/// recordings first.
///
/// The foreign key is composite, `(account_id, interview_id)` into
/// `interviews(account_id, id)`, rather than two independent references. Two
/// references can disagree: each would be satisfied, and the row would attach
/// one account's recording to another account's interview, which is an
/// authorization bug the schema would have permitted. There is no separate
/// reference to `users`, because it would add nothing: an account cannot be
/// deleted without cascading through `interviews`, and that is where the
/// refusal happens.
///
/// `interview_id` is UNIQUE: one interview is one recording. `idempotency_key`
/// is UNIQUE for the same reason a webhook dedups on its event id, which is
/// that a retried start must not become a second Egress job.
///
/// `room_name` and `recipient_email` are nullable and guarded by a `CHECK`
/// instead. A deletion clears them when it tombstones the row, so `NOT NULL`
/// would make the deletion write impossible and force a sentinel; the `CHECK`
/// says the real rule, which is that a recording that has not been deleted
/// must have both.
///
/// `egress_id` is null until the provider answers, so its uniqueness is a
/// partial index. A plain UNIQUE would be satisfied by any number of nulls in
/// SQLite, which is the right behaviour and the wrong place to rely on it.
///
/// `recipient_email` is a copy, not a lookup. It records the address the file
/// was actually shared with; the account's verified address can change
/// afterwards and the permission that was granted did not.
///
/// `id TEXT PRIMARY KEY NOT NULL` says the same thing twice on purpose. SQLite
/// permits NULL in any primary key that is not an INTEGER rowid alias, and
/// permits several of them, so `PRIMARY KEY` alone is not the constraint it
/// reads as. `interviews.id` and `reports.id` carry the same hole; nothing
/// inserts a NULL id, and rebuilding a table another table's foreign key
/// already points at costs more than a hole no code path reaches. New tables
/// spell it out.
const CREATE_RECORDINGS: &str = "
        CREATE UNIQUE INDEX IF NOT EXISTS interviews_account_and_id
            ON interviews(account_id, id);

        CREATE TABLE IF NOT EXISTS recordings (
            id TEXT PRIMARY KEY NOT NULL,
            account_id INTEGER NOT NULL,
            interview_id TEXT NOT NULL UNIQUE,
            room_name TEXT,
            idempotency_key TEXT NOT NULL UNIQUE,
            egress_id TEXT,
            gcs_object TEXT,
            drive_file_id TEXT,
            drive_permission_id TEXT,
            recipient_email TEXT,
            state TEXT NOT NULL,
            error TEXT,
            retries INTEGER NOT NULL DEFAULT 0,
            duration_seconds INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            started_at INTEGER,
            ended_at INTEGER,
            ready_at INTEGER,
            expires_at INTEGER,
            deleted_at INTEGER,
            delete_error TEXT,
            deleted_by TEXT,
            FOREIGN KEY (account_id, interview_id)
                REFERENCES interviews(account_id, id) ON DELETE RESTRICT,
            CHECK (
                deleted_at IS NOT NULL
                OR (room_name IS NOT NULL AND recipient_email IS NOT NULL)
            ),
            CHECK (
                deleted_at IS NULL
                OR (
                    room_name IS NULL
                    AND recipient_email IS NULL
                    AND gcs_object IS NULL
                    AND drive_file_id IS NULL
                    AND drive_permission_id IS NULL
                )
            )
        );

        CREATE INDEX IF NOT EXISTS recordings_by_account ON recordings(account_id);

        CREATE UNIQUE INDEX IF NOT EXISTS recordings_by_egress
            ON recordings(egress_id) WHERE egress_id IS NOT NULL;

        CREATE INDEX IF NOT EXISTS recordings_by_expiry
            ON recordings(expires_at) WHERE expires_at IS NOT NULL AND deleted_at IS NULL;
";

/// `recording_for_room` is the webhook's first query, and it ran as a full scan
/// of `recordings` until this existed. LiveKit delivers at-least-once, so the
/// scan repeated per retry, and the table it scanned grows with retention
/// rather than with load.
///
/// Partial, like `recordings_by_egress`: the table's own CHECK forces
/// `room_name` to NULL once `deleted_at` is set, so restricting the index to
/// non-null rooms leaves out exactly the soft-deleted rows the lookup can never
/// match. `room_name = ?1` implies the index predicate, so SQLite still uses
/// it.
const INDEX_RECORDINGS_BY_ROOM: &str = "
        CREATE INDEX IF NOT EXISTS recordings_by_room
            ON recordings(room_name) WHERE room_name IS NOT NULL;
";

/// One account's sessions by status, for the invitation cap, which counts an
/// account's pending sessions on every create. The cleanup index leads with
/// `status`, so without this the count read every account's pending rows.
const INDEX_PEER_SESSIONS_BY_CREATOR: &str = "
        CREATE INDEX IF NOT EXISTS peer_sessions_by_creator
            ON peer_sessions(creator_id, status);
";

/// Whether the Drive file `drive_file_id` names still waits for its bytes,
/// and when a Drive create was sent whose file id the row has not learned.
///
/// A delivery reserves the file's metadata before it sends media, so a row can
/// name a file that is still empty. Existing rows take `0`: a file an older
/// version recorded was written down only after its upload finished. The
/// `CHECK` keeps a pending upload from naming no file.
///
/// The create's send time is written before the request goes out, because
/// Drive can finish a create whose answer the worker never read. A retry and
/// a deletion both wait on it before searching for that file, whether or not
/// a queue row is left to hold a claim. Existing rows take NULL: an older
/// version that crashed mid-create left only its staged object, which
/// retention already searches behind.
const ADD_DRIVE_DELIVERY_COLUMNS: &str = "
        ALTER TABLE recordings ADD COLUMN drive_upload_pending INTEGER NOT NULL DEFAULT 0
            CHECK (drive_upload_pending = 0
                OR (drive_upload_pending = 1 AND drive_file_id IS NOT NULL));
        ALTER TABLE recordings ADD COLUMN drive_create_sent_at INTEGER;
";

/// The deadline Google Drive holds on the grant `drive_permission_id` names,
/// written once Drive has confirmed it and copied into `expires_at` when
/// `finish_delivery` marks the recording `ready`, so `expires_at` stays the
/// retention deadline only. The `CHECK` keeps a deadline from standing on a
/// row that names no grant, so a statement that clears the id has to clear the
/// deadline with it.
const ADD_DRIVE_PERMISSION_EXPIRES_AT: &str = "
        ALTER TABLE recordings ADD COLUMN drive_permission_expires_at INTEGER
            CHECK (drive_permission_expires_at IS NULL OR drive_permission_id IS NOT NULL);
";

/// Every webhook LiveKit has delivered, by its own event id.
///
/// Delivery is at-least-once: LiveKit resends the same request after a 429, a
/// 5xx other than 501 or a lost connection, and the same event can also arrive
/// again under a new `createdAt`, so only the `id` tells a redelivery apart
/// from the first attempt. `recordings.egress_id` cannot
/// serve, because `egress_started`, `egress_updated` and `egress_ended` all
/// carry the same one.
///
/// No foreign key. An event can arrive for a recording this server has never
/// heard of, and refusing to write it down is how the same unknown event gets
/// processed forever.
///
/// `recordings.stopped_at` arrives with them, because a recording can be
/// finished on this side and still running on the provider's: a stop that
/// failed after the row moved leaves a job nobody is watching, and `failed` is
/// terminal so the state alone can never say so again. A row with an egress id
/// and no `stopped_at` is a job that still needs stopping, whatever its state.
///
/// The migration orders by `created_at` before `rowid`. Insertion order is not
/// lifecycle order once a restore or an import is in the picture, and the
/// promise being made is that the newest active recording is the one kept.
///
/// `applied_at` is the difference between "seen" and "dealt with". Claiming an
/// event and then failing to apply it would lose it: LiveKit's retry finds the
/// id already there and does nothing. A row with a null `applied_at` is an
/// attempt that did not finish, and redelivery is allowed to try again.
///
/// The partial unique index alongside it is the one-active-per-account rule,
/// moved out of a `SELECT COUNT(*)` and into the database. Counting first and
/// inserting second is serialized by the mutex around this process's one
/// connection and by nothing at all across two, and a second `codetrial web` on
/// the same database is a supported shape. A second concurrent Egress job is a
/// second bill and a second file nobody consented to.
///
/// The `UPDATE` before it exists because the previous schema allowed what the
/// index forbids. An upgrade that met two active recordings for one account
/// would fail to create the index and take startup with it, so the older ones
/// are failed as `superseded` first. Nothing in production has reached that
/// state; a migration that only works on databases nobody has is not a
/// migration.
const CREATE_RECORDING_EVENTS: &str = "
        CREATE TABLE IF NOT EXISTS recording_events (
            event_id TEXT PRIMARY KEY NOT NULL,
            received_at INTEGER NOT NULL,
            applied_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS recording_events_by_receipt
            ON recording_events(received_at);

        ALTER TABLE recordings ADD COLUMN stopped_at INTEGER;

        UPDATE recordings
        SET state = 'failed', error = COALESCE(error, 'superseded')
        WHERE state IN ('starting', 'recording', 'finalizing', 'transferring')
          AND rowid <> (
            SELECT other.rowid FROM recordings other
            WHERE other.account_id = recordings.account_id
              AND other.state IN ('starting', 'recording', 'finalizing', 'transferring')
            ORDER BY other.created_at DESC, other.rowid DESC
            LIMIT 1
          );

        CREATE UNIQUE INDEX IF NOT EXISTS recordings_one_active_per_account
            ON recordings(account_id)
            WHERE state IN ('starting', 'recording', 'finalizing', 'transferring');

        CREATE INDEX IF NOT EXISTS recordings_active_by_update
            ON recordings(updated_at)
            WHERE state IN ('starting', 'recording', 'finalizing', 'transferring');
";

/// The interview, replayable without the video.
///
/// A recording is an MP4 and a transcript; a replay is what the candidate was
/// looking at while it happened. The two are delivered together and stored
/// apart, because one of them is media a provider owns and the other is small
/// enough to keep and cheap enough to serve.
///
/// `(interview_id, seq)` is the primary key, so no two events can claim one
/// position. It does not rule out a gap: only the server allocating the number
/// does that, and this is what makes the allocation's answer durable.
///
/// The `CHECK`s carry what the application would otherwise be the only place to
/// know. A `kind` nothing renders and a negative sequence are both rows this
/// table has no meaning for, whoever wrote them. `at` is the browser's clock
/// and `received_at` is this server's, because the two disagree and only one of
/// them is trustworthy.
///
/// `ON DELETE CASCADE`, unlike `recordings`. Nothing here is a handle to media
/// somewhere else, so losing these rows loses only what they say.
const CREATE_REPLAY_EVENTS: &str = "
        CREATE TABLE IF NOT EXISTS replay_events (
            interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            kind TEXT NOT NULL,
            at INTEGER NOT NULL,
            payload TEXT NOT NULL,
            bytes INTEGER NOT NULL,
            received_at INTEGER NOT NULL,
            PRIMARY KEY (interview_id, seq),
            CHECK (seq >= 0),
            CHECK (at >= 0),
            CHECK (bytes >= 0),
            CHECK (kind IN ('transcript', 'editor', 'tests', 'stage', 'avatar', 'lifecycle'))
        );

        CREATE INDEX IF NOT EXISTS replay_events_by_interview_and_kind
            ON replay_events(interview_id, kind, seq);

        ALTER TABLE recordings ADD COLUMN quota_exceeded INTEGER NOT NULL DEFAULT 0;
";

/// The whiteboard's strokes, as a replay kind the table accepts.
///
/// SQLite cannot alter a `CHECK`, so the table is rebuilt under the wider list
/// and its rows copied across. Nothing references `replay_events`, so dropping
/// the old one breaks no foreign key, and the index goes with it and is made
/// again on the new one.
const ALLOW_BOARD_REPLAY_EVENTS: &str = "
        CREATE TABLE replay_events_next (
            interview_id TEXT NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            kind TEXT NOT NULL,
            at INTEGER NOT NULL,
            payload TEXT NOT NULL,
            bytes INTEGER NOT NULL,
            received_at INTEGER NOT NULL,
            PRIMARY KEY (interview_id, seq),
            CHECK (seq >= 0),
            CHECK (at >= 0),
            CHECK (bytes >= 0),
            CHECK (kind IN ('transcript', 'editor', 'board', 'tests', 'stage', 'avatar', 'lifecycle'))
        );

        INSERT INTO replay_events_next
            (interview_id, seq, kind, at, payload, bytes, received_at)
        SELECT interview_id, seq, kind, at, payload, bytes, received_at
        FROM replay_events;

        DROP TABLE replay_events;
        ALTER TABLE replay_events_next RENAME TO replay_events;

        CREATE INDEX IF NOT EXISTS replay_events_by_interview_and_kind
            ON replay_events(interview_id, kind, seq);
";

/// The replay ceiling adds up one interview's `bytes` on every batch. Without
/// this the sum read every event's row, payload included, so each batch cost
/// more than the one before it.
const INDEX_REPLAY_EVENTS_BY_SIZE: &str = "
        CREATE INDEX IF NOT EXISTS replay_events_by_interview_and_bytes
            ON replay_events(interview_id, bytes);
";

/// The work outstanding between a finished recording and a delivered one.
///
/// One row per recording that still owes a delivery, and no row for one that
/// does not: success deletes the row, and giving up deletes it too, because
/// `recordings.state` and `recordings.error` are where the outcome lives. A
/// queue that kept its history would be a second, disagreeing answer to what
/// happened to a recording.
///
/// `claimed_at` and `claim` are the whole concurrency story. A worker claims a
/// row before it touches Drive, so two workers cannot both see no
/// `drive_file_id`, both upload, and leave the loser's file in the Shared Drive
/// with nothing naming it. A claim older than the stale window is reclaimable,
/// because the worker holding it may have died with the process, and `claim` is
/// what keeps the worker that was replaced from writing over its replacement:
/// every later write names the claim it was made under.
///
/// `ON DELETE CASCADE` from `recordings`: a recording that is gone owes no
/// delivery. That is the opposite of the `RESTRICT` on the account key, and for
/// the opposite reason, since nothing here is a handle to media.
const CREATE_DELIVERY_QUEUE: &str = "
        CREATE TABLE IF NOT EXISTS delivery_queue (
            recording_id TEXT PRIMARY KEY NOT NULL
                REFERENCES recordings(id) ON DELETE CASCADE,
            attempts INTEGER NOT NULL DEFAULT 0,
            run_after INTEGER NOT NULL,
            claimed_at INTEGER,
            claim TEXT,
            error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            CHECK (attempts >= 0),
            CHECK (run_after >= 0)
        );

        CREATE INDEX IF NOT EXISTS delivery_queue_due ON delivery_queue(run_after);
";

/// Every report read and the per-account quota below both filter on `user_id`,
/// which was a full scan of the table for want of one index.
const INDEX_REPORTS_BY_USER: &str = "
        CREATE INDEX IF NOT EXISTS reports_by_user ON reports(user_id);
";

/// The interview a report grades, beside the payload that names it, so one
/// interview's report is found without reading the others.
///
/// Filtering on `json_extract` instead parses every payload the account holds
/// while the one connection is held: for 200 reports at `MAX_REPORT_BYTES`
/// made of small numbers that took longer than reading them all.
///
/// The backfill keeps what `save_report` would: a string of 1 to 128 bytes.
/// `json_valid` comes first in a `CASE`, because one payload that is not JSON,
/// which only a hand edit stores, would otherwise fail the statement and take
/// startup with it.
///
/// The index leads with the account, so it also serves every read
/// `reports_by_user` did, and that one goes: a save would maintain both.
const INDEX_REPORTS_BY_INTERVIEW: &str = "
        ALTER TABLE reports ADD COLUMN interview_id TEXT;

        UPDATE reports SET interview_id = json_extract(payload, '$.interviewId')
        WHERE CASE WHEN json_valid(payload)
            THEN json_type(payload, '$.interviewId') = 'text'
                AND length(CAST(json_extract(payload, '$.interviewId') AS BLOB))
                    BETWEEN 1 AND 128
            ELSE 0 END;

        CREATE INDEX reports_by_interview ON reports(user_id, interview_id);
        DROP INDEX IF EXISTS reports_by_user;
";

#[cfg(test)]
#[path = "../../tests/unit/accounts/schema.migration_tests.rs"]
mod migration_tests;

#[cfg(test)]
#[path = "../../tests/unit/accounts/peer_migration.rs"]
mod peer_migration_tests;

#[cfg(test)]
#[path = "../../tests/unit/accounts/peer_sessions_index.rs"]
mod peer_sessions_index_tests;

#[cfg(test)]
#[path = "../../tests/unit/accounts/report_interview_migration.rs"]
mod report_interview_migration_tests;

#[cfg(test)]
#[path = "../../tests/unit/accounts/schema_version_error.rs"]
mod schema_version_error_tests;

#[cfg(test)]
#[path = "../../tests/unit/accounts/upload_pending_migration.rs"]
mod upload_pending_migration_tests;
