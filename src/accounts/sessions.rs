//! Hashed session tokens and expiry of unused throwaway accounts.

use super::*;

/// Thirty days. Long enough that a candidate booking an interview next week is
/// still signed in when they arrive.
pub const SESSION_TTL_SECONDS: i64 = 60 * 60 * 24 * 30;

/// Creates the account and session atomically.
/// Only the OAuth callback may supply a positive GitHub id; self-declared
/// logins use fresh negative ids from `recorded_account_id`. Crate visibility
/// limits accidental use but does not authenticate an in-process caller.
pub(crate) fn create_session(
    accounts: &Accounts,
    profile: &GitHubProfile,
) -> rusqlite::Result<String> {
    accounts.transaction(|transaction| {
        let now = crate::current_epoch_seconds_i64();
        let session_id = random_token(32).map_err(crate::accounts::unwritable)?;

        // A positive id came from GitHub and names a returning person, so it
        // updates the row it already owns. A negative one is a freshly minted
        // account for a self-declared handle and must never adopt an existing
        // row: if the random id ever repeats, the insert has to fail rather
        // than hand the new arrival somebody else's reports.
        const INSERT_USER: &str = "
        INSERT INTO users (github_id, login, avatar_url, email, email_verified, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?5, ?6, ?4, ?4)
    ";
        const ADOPT_EXISTING: &str = "
        ON CONFLICT(github_id) DO UPDATE SET
            login = excluded.login,
            avatar_url = excluded.avatar_url,
            email = excluded.email,
            email_verified = excluded.email_verified,
            updated_at = excluded.updated_at
    ";
        let adopt = if profile.github_id < 0 {
            ""
        } else {
            ADOPT_EXISTING
        };
        let statement = format!("{INSERT_USER}{adopt} RETURNING id");

        // A verified address is only ever written for a positive id, which is
        // an account GitHub vouched for. A self-declared login carries a
        // negative id and gets a NULL address and a zero flag, so there is no
        // path by which typing a handle produces a delivery target. Trimmed and
        // non-empty here, not only at the caller. This function is the
        // persistence boundary: `email_verified` is derived from whether this
        // is `Some`, so a positive account whose address is nothing but spaces
        // would be recorded as verified with nothing to deliver to.
        let verified_email = profile
            .verified_email
            .as_deref()
            .map(str::trim)
            .filter(|email| !email.is_empty())
            .filter(|_| profile.github_id > 0);
        let user_id = transaction.query_row(
            &statement,
            (
                profile.github_id,
                profile.login.as_str(),
                profile.avatar_url.as_deref(),
                now,
                verified_email,
                i64::from(verified_email.is_some()),
            ),
            |row| row.get::<_, i64>(0),
        )?;
        transaction.execute(
            "
        INSERT INTO sessions (id, user_id, expires_at, created_at)
        VALUES (?1, ?2, ?3, ?4)
        ",
            (
                session_key(&session_id),
                user_id,
                now + SESSION_TTL_SECONDS,
                now,
            ),
        )?;
        Ok(session_id)
    })
}

pub fn session_user(
    accounts: &Accounts,
    session_id: &str,
) -> rusqlite::Result<Option<SignedInUser>> {
    accounts.with(|connection| {
        let now = crate::current_epoch_seconds_i64();
        connection.query_row(
            "
        SELECT users.id, users.login, users.avatar_url, users.email, users.email_verified, users.github_id
        FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.id = ?1 AND sessions.expires_at > ?2
        ",
            (session_key(session_id), now),
            |row| {
                // The flag gates the column. A row with an address and a zero
                // flag is one nobody checked, and reading the address anyway is
                // how an unverified value becomes a delivery target one
                // refactor later.
                let verified: i64 = row.get(4)?;
                Ok(SignedInUser {
                    id: row.get(0)?,
                    // Trusted only under create_session's caller invariant.
                    identity_verified: row.get::<_, i64>(5)? > 0,
                    login: row.get(1)?,
                    avatar_url: row.get(2)?,
                    verified_email: row.get::<_, Option<String>>(3)?.filter(|_| verified != 0),
                    github_id: u64::try_from(row.get::<_, i64>(5)?)
                        .ok()
                        .filter(|id| *id > 0),
                })
            },
        ).optional()
    })
}

pub fn delete_session(accounts: &Accounts, session_id: &str) -> rusqlite::Result<()> {
    accounts.with(|connection| {
        connection.execute(
            "DELETE FROM sessions WHERE id = ?1",
            [session_key(session_id)],
        )?;
        Ok(())
    })
}

/// Deletes expired sessions and the throwaway accounts left behind by them.
///
/// `POST /api/login` mints a fresh negative account id per submission, so every
/// unverified sign-in inserted one `users` row and one `sessions` row and
/// nothing ever removed either. Rate limiting bounded the rate, not the total,
/// so the database grew for the lifetime of the deployment.
///
/// Only negative ids are collected. A positive id is a real GitHub account and
/// must outlive its sessions, and any account still owning a report is kept
/// whatever its id, because the report is the thing worth keeping.
///
/// Recordings and the peer tables are excluded for a harder reason than
/// reports. Deleting an account cascades into `interviews`, and `recordings`
/// references that with `ON DELETE RESTRICT`; the peer tables reference `users`
/// with no `ON DELETE` at all. Such a row would not be skipped, it would fail
/// this statement. No self-declared account can own either today, because
/// recording needs a verified address and peer practice a verified identity,
/// and both need a positive id, but a sweep whose correctness rests on a rule
/// enforced two modules away is one refactor from failing on every boot.
/// `consumed_by` is the one nullable column, and a NULL inside `NOT IN` would
/// keep every row.
///
/// Returns the rows removed, so the caller can say so rather than sweeping
/// silently.
pub fn sweep_expired_sessions(accounts: &Accounts, now: i64) -> rusqlite::Result<(usize, usize)> {
    accounts.transaction(|transaction| {
        // One transaction, because the two statements are one decision. The
        // mutex around this connection serializes this process and says nothing
        // about a second `codetrial web` on the same database: a recording
        // inserted between them makes the account delete fail under RESTRICT,
        // after the sessions have already gone.
        let sessions = transaction.execute("DELETE FROM sessions WHERE expires_at <= ?1", [now])?;
        let users = transaction.execute(
            "
            DELETE FROM users
            WHERE github_id < 0
              AND id NOT IN (SELECT user_id FROM sessions)
              AND id NOT IN (
                SELECT user_id FROM reports
                UNION ALL SELECT account_id FROM recordings
                UNION ALL SELECT creator_id FROM peer_sessions
                UNION ALL SELECT user_id FROM peer_members
                UNION ALL SELECT consumed_by FROM peer_invites WHERE consumed_by IS NOT NULL
                UNION ALL SELECT user_id FROM peer_active_users
                UNION ALL SELECT user_id FROM peer_problem_exposures
                UNION ALL SELECT user_id FROM peer_availability
                UNION ALL SELECT from_user_id FROM peer_pair_requests
                UNION ALL SELECT to_user_id FROM peer_pair_requests
              )
            ",
            [],
        )?;
        Ok((sessions, users))
    })
}

/// What the `sessions` table stores. The cookie carries the token itself and
/// only its digest is written down, so a copy of the database is a list of
/// useless strings rather than thirty days of live logins.
///
/// Unsalted on purpose: the input is 32 bytes from the OS, so there is no
/// dictionary to precompute, and a per-row salt would cost the lookup the
/// primary-key index it currently rides on.
///
/// Public so integration fixtures that pin explicit user ids can still write
/// the row `create_session` would have written, rather than keeping a second
/// copy of this rule that drifts.
pub fn session_key(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(ring::digest::digest(&ring::digest::SHA256, token.as_bytes()).as_ref())
}

pub fn random_token(bytes: usize) -> std::io::Result<String> {
    let mut token = vec![0; bytes];
    fill_random(&mut token)?;
    Ok(URL_SAFE_NO_PAD.encode(token))
}

#[cfg(test)]
#[path = "../../tests/unit/accounts/sessions.rs"]
mod tests;
