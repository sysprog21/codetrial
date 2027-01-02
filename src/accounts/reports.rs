//! Saved reports, ownership checks, and per-account quotas.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::value::{RawValue, to_raw_value};

use super::{Accounts, Value};

/// A candidate accumulates one report per interview, so a few hundred is a
/// career. Without a ceiling `/api/reports` is an authenticated write whose
/// rate limit bounds only how often, and a client that picks its own row ids
/// can grow the database until the disk runs out.
pub const MAX_REPORTS_PER_USER: i64 = 200;

/// A report entry is the graded report, whose every field `sanitizeReport` in
/// `web/lib.js` bounds, with the attempt's details and up to ten unclear-line
/// marks. Like the other body ceilings, this sits above the largest entry that
/// validation accepts. Every field at its bound in the dearest characters that
/// survive comes to about 300 KiB (306,592 bytes when this was set): astral
/// text at four bytes a code point, since control characters become spaces and
/// a lone surrogate's six-byte escape fails the parse here; quotes at two bytes
/// in the marks, which are bounded in bytes. The browser test "the largest
/// report entry the page can save fits the server's ceiling" builds that entry
/// and reads this constant.
///
/// It bounds both the body read and the row stored, ids past `ID_ALLOWANCE`
/// included. The interview id the row is indexed under is outside it, and adds
/// at most `MAX_REPORT_INTERVIEW_ID_BYTES`. What is stored is the server's own
/// serialization of the parsed body, which can be several times longer than
/// what was sent (`1e15` is written back as `1000000000000000.0`), so the
/// stored form is measured again.
/// With `MAX_REPORTS_PER_USER` (200) per user, an account holds at most 75 MiB
/// of reports.
///
/// The parsed body is larger again, up to tens of MiB for a body of this size
/// made of small numbers, so the route bounds that too: one account may save
/// `REPORT_RATE_LIMIT` (30) reports a minute, and only a few bodies across all
/// accounts are held parsed at once, the rest answered 503 (`ReportSaves` in
/// `src/web/interviews.rs`).
///
/// The list reads every report an account holds, so it is bounded by the same
/// 200 x 384 KiB of stored text, and it never parses a payload
/// (`list_reports`): parsed, 200 such reports would come to gigabytes. One
/// interview's report is found by its indexed column (`report_for_interview`),
/// so that read parses none either and holds the connection for one row.
pub const MAX_REPORT_BYTES: usize = 384 * 1024;

/// The longest interview id a report is indexed under, in bytes. The ids this
/// server issues are 22; one past this is the client's own text, and is left
/// out of the index rather than stored a second time.
pub const MAX_REPORT_INTERVIEW_ID_BYTES: usize = 128;

/// Whether a report can be indexed under this interview id, and so asked for
/// by it. A save and the route both ask here: if they disagreed, a saved report
/// could be one its own replay cannot reach.
pub fn indexable_interview_id(id: &str) -> bool {
    (1..=MAX_REPORT_INTERVIEW_ID_BYTES).contains(&id.len())
}

/// Four outcomes the caller has to tell apart: a bool could not distinguish
/// "that id is someone else's" from "you are out of room", and they need
/// different status codes.
#[derive(Debug, PartialEq, Eq)]
pub enum ReportSave {
    Saved,
    NotOwner,
    AtCapacity,
    /// The stored row would be longer than `MAX_REPORT_BYTES`.
    TooLarge,
}

/// The report list as the browser reads it, `{"reports":[...]}`, newest first
/// and totally ordered.
///
/// Anything reading this list as a chronology, which the lobby does, needs the
/// order to be total. Both timestamps are whole seconds, so two reports written
/// inside one second tie on either key and SQLite is free to return them in any
/// order, putting that read at the mercy of the query plan. The id breaks the
/// tie so the answer is at least the same one twice.
///
/// The connection, which every request shares, is held only to read the
/// stored text. The response is then written into one buffer sized from that
/// text, and each row is let go once it is written: the list can be 200
/// reports at `MAX_REPORT_BYTES`, so a second whole copy of it, or of any
/// parsed payload, is what this avoids.
pub fn list_reports(accounts: &Accounts, user_id: i64) -> rusqlite::Result<Vec<u8>> {
    write_reports(
        accounts,
        &format!("WHERE user_id = ?1 {NEWEST_FIRST}"),
        [user_id],
    )
}

/// The newest report this account saved for one interview, in the shape of
/// [`list_reports`] with one row or none.
///
/// The order is the list's, so an interview two reports name answers with the
/// row a reader of the whole list would meet first. Matched on the owner as
/// well, because a report names whatever interview its client wrote in it.
pub fn report_for_interview(
    accounts: &Accounts,
    user_id: i64,
    interview_id: &str,
) -> rusqlite::Result<Vec<u8>> {
    write_reports(
        accounts,
        &format!("WHERE user_id = ?1 AND interview_id = ?2 {NEWEST_FIRST} LIMIT 1"),
        (user_id, interview_id),
    )
}

/// The one order reports are read in; [`list_reports`] says why the id is in
/// it.
const NEWEST_FIRST: &str = "ORDER BY updated_at DESC, created_at DESC, id DESC";

/// The rows `selection` picks, as [`list_reports`] describes them.
fn write_reports(
    accounts: &Accounts,
    selection: &str,
    params: impl rusqlite::Params,
) -> rusqlite::Result<Vec<u8>> {
    let rows = accounts.with(|connection| {
        let mut statement = connection.prepare(&format!(
            "SELECT id, problem_id, payload, created_at, updated_at FROM reports {selection}"
        ))?;
        statement
            .query_map(params, |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
    })?;

    // The field names, two timestamps and punctuation of one row, and its page
    // name, fit in the allowance on top of its id and payload. An estimate, so
    // a page name far longer than usual costs a reallocation and nothing else.
    let capacity = rows
        .iter()
        .map(|(id, _, payload, ..)| id.len() + payload.len())
        .sum::<usize>()
        + rows.len() * LISTED_ROW_ALLOWANCE;
    let mut body = Vec::with_capacity(capacity + LISTING_FRAME.len());
    body.extend_from_slice(b"{\"reports\":[");
    for (index, (id, problem_id, payload, created_at, updated_at)) in rows.into_iter().enumerate() {
        if index > 0 {
            body.push(b',');
        }
        let page = page_named(&problem_id);
        let listed = Listed {
            created_at,
            id: &id,
            payload: ListedPayload {
                stored: &payload,
                page,
            },
            problem_id: page,
            updated_at,
        };
        serde_json::to_writer(&mut body, &listed)
            .expect("raw JSON values under string keys serialize");
    }
    body.extend_from_slice(b"]}");
    Ok(body)
}

/// What one listed row writes beyond its stored text, as
/// [`write_reports`] sizes its buffer.
const LISTED_ROW_ALLOWANCE: usize = 128;

/// The text around the rows of the list.
const LISTING_FRAME: &str = "{\"reports\":[]}";

/// One row of the report list, borrowing the text it was read as. Fields in
/// the order a JSON object of them serializes in, so the response reads as it
/// did when it was one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed<'a> {
    created_at: i64,
    id: &'a str,
    payload: ListedPayload<'a>,
    problem_id: &'a str,
    updated_at: i64,
}

/// A stored payload as the list sends it, with its `problemId` under the
/// page name.
struct ListedPayload<'a> {
    stored: &'a str,
    page: &'a str,
}

impl Serialize for ListedPayload<'_> {
    /// Read only to its top-level keys, each value borrowing the stored text:
    /// a payload near `MAX_REPORT_BYTES` made of small numbers parses into
    /// tens of MiB, and the list holds every report an account has. The
    /// handler stores the payload's own problemId in the row, so the one
    /// translation answers for both. Keys come back sorted, as the stored form
    /// already has them. A payload that is not an object goes out as stored,
    /// and one that is not JSON at all, which only a hand edit makes, as
    /// `null`.
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let Ok(mut fields) = serde_json::from_str::<BTreeMap<String, &RawValue>>(self.stored)
        else {
            let stored = serde_json::from_str::<&RawValue>(self.stored).unwrap_or(RawValue::NULL);
            return stored.serialize(serializer);
        };
        let page = to_raw_value(self.page).map_err(serde::ser::Error::custom)?;
        if let Some(problem_id) = fields.get_mut("problemId") {
            *problem_id = &page;
        }
        fields.serialize(serializer)
    }
}

/// A saved problem id under the page name the browser now knows it by.
///
/// Reports are stored under the published id, and older ones were saved under
/// it
/// by a browser that had no page names; an id matches no lobby card. A name the
/// bank does not know is returned as it is.
fn page_named(problem_id: &str) -> &str {
    crate::agent::find_problem(problem_id).map_or(problem_id, |problem| problem.variant().page)
}

/// The published id a report is stored under, whatever name it arrived with.
///
/// The browser saves the page name, and a page name follows the scenario's
/// title, which can be edited. Stored as the id, which never changes, a report
/// is read back under whatever the page is called then; stored as the page
/// name, a renamed scenario would leave it naming nothing.
fn stored_id(problem_id: &str) -> &str {
    crate::agent::find_problem(problem_id).map_or(problem_id, |problem| problem.id)
}

/// Deletes every saved report owned by one account and returns the row count.
/// Interviews, replay events, and recordings have separate lifecycles and are
/// deliberately untouched.
pub fn delete_reports(accounts: &Accounts, user_id: i64) -> rusqlite::Result<usize> {
    accounts
        .with(|connection| connection.execute("DELETE FROM reports WHERE user_id = ?1", [user_id]))
}

/// Deletes one saved report and returns the row count, 0 or 1.
///
/// Matched on the owner as well as the id, because the id is whatever the
/// client chose when it saved the report and is no secret: without the owner in
/// the WHERE, anyone who learned one could delete somebody else's report. A
/// report that is someone else's and one that does not exist both answer 0, so
/// the count says nothing about ids this account does not hold.
pub fn delete_report(accounts: &Accounts, user_id: i64, id: &str) -> rusqlite::Result<usize> {
    accounts.with(|connection| {
        connection.execute(
            "DELETE FROM reports WHERE id = ?1 AND user_id = ?2",
            (id, user_id),
        )
    })
}

/// The SQL for the `reportRevision` of the payload in `$payload`, read the way
/// `normalizeReportRevision` in `web/progress.js` reads it: a whole number from
/// 0 to `Number.MAX_SAFE_INTEGER` is itself, whether the JSON wrote it as `2`
/// or `2.0`, and anything else counts as 0.
macro_rules! report_revision {
    ($payload:literal) => {
        concat!(
            "(SELECT CASE
                WHEN kind IN ('integer', 'real')
                    AND revision BETWEEN 0 AND 9007199254740991
                    AND revision = CAST(revision AS INTEGER)
                THEN CAST(revision AS INTEGER)
                ELSE 0
            END FROM (SELECT json_type(",
            $payload,
            ", '$.reportRevision') AS kind, json_extract(",
            $payload,
            ", '$.reportRevision') AS revision))"
        )
    };
}

pub fn save_report(
    accounts: &Accounts,
    user_id: i64,
    id: &str,
    problem_id: &str,
    mut payload: Value,
) -> rusqlite::Result<ReportSave> {
    let problem_id = stored_id(problem_id);
    if payload.get("problemId").is_some() {
        payload["problemId"] = problem_id.into();
    }
    let interview_id = indexed_interview(&payload);
    let mut stored = Capped(Vec::new());

    // A value's only serialization error is its writer's, and this writer
    // refuses only the write that would pass the ceiling.
    if serde_json::to_writer(&mut stored, &payload).is_err() {
        return Ok(ReportSave::TooLarge);
    }

    // Both ids are the client's text, and a row keeps them beside the payload
    // that names them already: a body that is mostly an id would store as much
    // again outside the ceiling.
    let ids = (id.len() + problem_id.len()).saturating_sub(ID_ALLOWANCE);
    if stored.0.len() + ids > MAX_REPORT_BYTES {
        return Ok(ReportSave::TooLarge);
    }
    let payload = String::from_utf8(stored.0).expect("serde_json writes UTF-8");
    accounts.transaction(|connection| {
        let now = crate::current_epoch_seconds_i64();

        // Who holds the id, and how full the account is, in one round trip.
        // Counting only the rows matching both columns could not tell "that id
        // is someone else's" from "that id is new", so a full account was told
        // it was out of room when the real answer was that the id was taken.
        let (owner, total): (Option<i64>, i64) = connection.query_row(
            "
        SELECT
            (SELECT user_id FROM reports WHERE id = ?1),
            (SELECT COUNT(*) FROM reports WHERE user_id = ?2)
        ",
            (id, user_id),
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        match owner {
            Some(existing) if existing != user_id => return Ok(ReportSave::NotOwner),

            // Only a new row counts against the quota. Rewriting a report the
            // candidate already owns has to keep working at the ceiling, or
            // finishing an interview would fail once the account filled up.
            Some(_) => {}
            None if total >= MAX_REPORTS_PER_USER => return Ok(ReportSave::AtCapacity),
            None => {}
        }

        // The page numbers each save of one report (`reportRevision`) and sends
        // them in order, but a save that timed out on the page can still land
        // after a later one, so an older revision never replaces a newer one.
        connection.execute(
            concat!(
                "
        INSERT INTO reports
            (id, user_id, problem_id, payload, created_at, updated_at, interview_id)
        VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
        ON CONFLICT(id) DO UPDATE SET
            problem_id = excluded.problem_id,
            interview_id = excluded.interview_id,
            payload = excluded.payload,
            updated_at = excluded.updated_at
        WHERE reports.user_id = excluded.user_id
        AND ",
                report_revision!("excluded.payload"),
                " >= ",
                report_revision!("reports.payload"),
            ),
            (id, user_id, problem_id, payload.as_str(), now, interview_id),
        )?;

        // The id is the caller's, checked above with the writer reserved, so a
        // write that changed no row was an older revision: the newer copy the
        // caller asked for is already stored.
        Ok(ReportSave::Saved)
    })
}

/// The interview a report's row is indexed under, or none when the payload
/// names none or names one no request can ask for.
fn indexed_interview(payload: &Value) -> Option<&str> {
    payload
        .get("interviewId")
        .and_then(Value::as_str)
        .filter(|id| indexable_interview_id(id))
}

/// What a row's two id columns may hold without counting against
/// `MAX_REPORT_BYTES`. The ids the page sends fit, so a payload of exactly the
/// ceiling is still saved.
const ID_ALLOWANCE: usize = 128;

/// The stored form of a report, as it is written, up to `MAX_REPORT_BYTES`.
///
/// Refuses the write that would pass the ceiling, so an oversized payload
/// stops being serialized there rather than being built whole, which for a
/// payload of small numbers is several times the ceiling, only to be measured
/// and thrown away.
struct Capped(Vec<u8>);

impl std::io::Write for Capped {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.0.len() + bytes.len() > MAX_REPORT_BYTES {
            return Err(std::io::Error::other("the report is over MAX_REPORT_BYTES"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "../../tests/unit/accounts/reports.rs"]
mod tests;
