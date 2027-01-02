import { storageArea } from "./audio-output.js";
import { REQUEST_TIMEOUT_MS } from "./request.js";

export const historyKey = "codetrial_history";
export const reviewHistoryKey = "codetrial_review_history";

// Full reports are what lets an older attempt reopen after the short history
// rolls over. Keep as many as fit in this budget, up to 500, rather than
// pretending every report has the same small serialized size.
const REVIEW_HISTORY_CAP = 500;
const REVIEW_HISTORY_BYTES = 164 * 1024;

export const BROWSER_PRACTICE_SOURCE = "browser_local";

export function isBrowserPractice(report) {
  return report?.assessmentSource === BROWSER_PRACTICE_SOURCE;
}

// Every request here is a small same-origin call, and every one of them is
// awaited by something the candidate is looking at: a stalled save leaves the
// report page saying "Saving report..." with no end, and a stalled clear leaves
// the Delete button disabled, because the finally that re-enables it never runs.
// REQUEST_TIMEOUT_MS turns both into the failure they already know how to report.

/// The store a caller passed, or this device's, and a throw where neither can be
/// reached. A caller such as `deleteReport` must report that failure even
/// when the account copy was removed.
function deviceStorage(storage) {
  const store = storage || storageArea("localStorage");
  if (!store) throw new Error("local storage is unavailable");
  return store;
}

/// Always a list. The key sits in the origin's local storage, which an older
/// build, another tab, or anyone with devtools open can write, so what it holds
/// is input rather than something this module chose. Unparseable JSON was
/// already answered with an empty list, but parseable JSON that is not one went
/// straight through to callers that all treat it as an array.
export function readLocalHistory(storage) {
  try {
    return storedList(historyKey, storage) ?? [];
  } catch {
    return [];
  }
}

/// A refused read throws. Null lets the review store rebuild a missing or
/// malformed list while preserving a deliberately empty one.
function storedList(key, storage) {
  const raw = deviceStorage(storage).getItem(key);
  try {
    const stored = JSON.parse(raw);
    return Array.isArray(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function readReviewHistory(storage) {
  return (
    loadReviews(storage) ?? boundedReviews(readLocalHistory(storage)).retained
  );
}

// A refused read leaves the contents unknown. Only rebuild when both
// the missing or malformed value and its replacement could be read.
function loadReviews(storage, history) {
  try {
    storage = deviceStorage(storage);
    const stored = storedList(reviewHistoryKey, storage);
    if (stored) return stored;
    const { retained, json } = boundedReviews(
      history ?? storedList(historyKey, storage) ?? [],
    );
    try {
      storage.setItem(reviewHistoryKey, json);
    } catch {
      /* the readable history still belongs on screen */
    }
    return retained;
  } catch {
    return null;
  }
}

/// Everything this device has, newest first.
///
/// Two stores, one answer, because neither is a superset of the other. The
/// short history keeps the 20 newest attempts whatever they weigh, while
/// `boundedReviews` skips a report too large for the byte budget, so an attempt
/// the lobby can still reopen was missing from the review store and the panel
/// drawn from it alone. The review store extends the 20 with the older attempts
/// the history has rolled past, and those are all older than anything in it, so
/// the two concatenate newest first without a sort.
///
/// The history is taken whole and only the review store is filtered against it.
/// Two attempts that serialize alike are still two attempts, and a rule that
/// deduplicated within a store quietly merged them.
///
/// `rolled` is attempts a save has just dropped from the end of the history,
/// newest first, which the review store may not hold yet.
export function readDeviceHistory(storage, rolled = []) {
  let history;
  try {
    history = storedList(historyKey, storage) ?? [];
  } catch {
    // Pairing against an unreadable list can give a legacy review a
    // second id. Show the readable copies without migrating either list.
    try {
      return storedList(reviewHistoryKey, storage) ?? readLocalHistory(storage);
    } catch {
      return readLocalHistory(storage);
    }
  }
  return mergedHistory(storage, rolled, history) ?? history;
}

function mergedHistory(storage, rolled, history) {
  try {
    storage = deviceStorage(storage);
    const reviews = loadReviews(storage, history);
    if (!reviews) return null;
    // Mutates both arrays, and writes both stores when it has anything to say.
    migrateLegacyIds(history, reviews, storage, rolled);
    const newest = [...history, ...rolled.filter(pairable)];
    const shown = new Set(
      newest.map((entry) => entry?.id).filter((id) => id != null),
    );
    // `shown` never holds a nullish id, so a row without one is kept by the miss.
    return [...newest, ...reviews.filter((entry) => !shown.has(entry?.id))];
  } catch {
    return null;
  }
}

/// Give pre-id attempts one durable identity in both stores before merging.
/// `problemId` and `pageMapChecked` are excluded only while pairing the copies:
/// a refused second rename write may have changed those fields in one store.
function migrateLegacyIds(history, reviews, storage, rolled) {
  // Every report this app has saved carries an id, so the usual answer is that
  // there is nothing to pair. Decide that from the rows themselves, before
  // building a content key for each one and walking one store against the
  // other: serializing a full review store to answer "no" costs more than the
  // read it is part of.
  const unidentified = (entry) => pairable(entry) && entry.id == null;
  const historyChanged = history.some(unidentified);
  const reviewsChanged = reviews.some(unidentified);
  if (!historyChanged && !reviewsChanged && !rolled.some(unidentified)) return;

  // One history row pairs with one review row, so a matched candidate is
  // withdrawn rather than left to match a second time.
  const candidates = [...history, ...rolled]
    .filter(pairable)
    .map((entry) => ({ entry, key: legacyKey(entry), used: false }));
  for (const review of reviews) {
    if (!pairable(review)) continue;
    const key = legacyKey(review);
    const match = candidates.find(
      (candidate) => !candidate.used && candidate.key === key,
    );
    const id = match?.entry.id ?? review.id ?? assignedId();
    if (match) {
      match.used = true;
      match.entry.id ??= id;
    }
    review.id ??= id;
  }
  for (const { entry } of candidates) entry.id ??= assignedId();

  if (historyChanged) {
    try {
      storage.setItem(historyKey, JSON.stringify(history));
    } catch {
      /* the ids still apply to this read */
    }
  }
  if (reviewsChanged) {
    try {
      const serialized = JSON.stringify(reviews);
      if (
        reviews.length <= REVIEW_HISTORY_CAP &&
        new TextEncoder().encode(serialized).length <= REVIEW_HISTORY_BYTES
      ) {
        storage.setItem(reviewHistoryKey, serialized);
      }
    } catch {
      /* the ids still apply to this read */
    }
  }
}

/// An id for a row that predates them, in the shape `randomId` in interview.js
/// gives every report saved since.
///
/// Not `crypto.randomUUID`: it exists only in a secure context, so on an
/// http:// origin it is undefined and calling it throws. That throw reached
/// `readDeviceHistory`'s catch, which answered with no history at all, and the
/// next save then wrote a store built from nothing. Losing a candidate's
/// attempts because the page was served over plain HTTP is a far worse trade
/// than the collision odds this gives up, which over tens of rows are nil.
export function assignedId() {
  return Math.random().toString(36).slice(2);
}

/// Whether a stored row is a record this can pair at all. Both stores are
/// parsed from text anyone with devtools can edit, so a row may be anything.
function pairable(entry) {
  return entry != null && typeof entry === "object" && !Array.isArray(entry);
}

/// What two copies of one attempt have in common. `problemId` and
/// `pageMapChecked` are excluded because `renameLocalHistory` writes its two
/// stores through separate calls, so a refused second write leaves exactly
/// those two fields disagreeing between the copies. `code` is excluded because
/// the review store never holds it.
function legacyKey(entry) {
  // Copied field by field rather than spread-then-deleted: a `delete` drops the
  // copy into dictionary mode and the stringify that follows it pays for that,
  // which is most of what this function used to cost. The target has a null
  // prototype so a stored `__proto__` stays an ordinary field of the key
  // instead of silently becoming the object's prototype and vanishing from it.
  const stable = Object.create(null);
  for (const field of Object.keys(entry)) {
    if (["id", "problemId", "pageMapChecked", "code"].includes(field)) continue;
    stable[field] = entry[field];
  }
  return JSON.stringify(stable);
}

/// History saved before problems had page names carries published ids, and a
/// lobby translating them fetches the page map on every visit. Rewritten once
/// here, the next visit finds page names and fetches nothing. `pages` is that
/// map; entries it does not name are left as they are.
///
/// Both local stores, by one rule. The review list is read against page names
/// too, and an interview saved before the first lobby visit builds it from the
/// unrenamed history, so renaming only the history left those reviews matching
/// no card. Only an existing review list is rewritten: a missing one is built
/// from the history when it is first read, after this has run.
export function renameLocalHistory(pages, storage, markUnmapped = false) {
  try {
    storage = deviceStorage(storage);
    const history = renamedEntries(
      readLocalHistory(storage),
      pages,
      markUnmapped,
    );
    if (history.renamed)
      storage.setItem(historyKey, JSON.stringify(history.next));
    const stored = storedList(reviewHistoryKey, storage);
    if (stored) {
      const reviews = renamedEntries(stored, pages, markUnmapped);
      // Bounded on the way back out. A page name is not the same length as the
      // published id it replaces, so a rename can push a store that was inside
      // the budget past it, and the write that finally fails is a later save
      // rather than this one.
      if (reviews.renamed) {
        storage.setItem(reviewHistoryKey, boundedReviews(reviews.next).json);
      }
    }
    return history.next;
  } catch {
    return readLocalHistory(storage);
  }
}

/// Resolve displayed rows even when the rename could not be saved.
export function resolveHistoryProblemIds(entries, pages) {
  return renamedEntries(entries, pages, false).next;
}

function renamedEntries(entries, pages, markUnmapped) {
  let renamed = false;
  const next = entries.map((entry) => {
    const id = entry?.problemId;
    if (typeof id !== "string" || !Object.hasOwn(pages, id)) {
      if (
        !markUnmapped ||
        typeof id !== "string" ||
        entry?.pageMapChecked === true
      )
        return entry;
      renamed = true;
      return { ...entry, pageMapChecked: true };
    }
    renamed = true;
    return { ...entry, problemId: pages[id].page };
  });
  return { next, renamed };
}

export async function saveReportHistory(
  entry,
  { fetcher = fetch, storage, persistAccount = true } = {},
) {
  if (!persistAccount) {
    return { local: "skipped", account: "guest" };
  }

  const local = saveLocalReport(entry, storage);
  if (isBrowserPractice(entry?.report)) return { local, account: "skipped" };
  const account = await inOrder(entry?.id, () =>
    saveAccountReport(entry, fetcher),
  );
  return { local, account };
}

/// At least one copy the Past attempts flow can read was written successfully.
export function reportIsPersisted(result) {
  return (
    result?.local === "saved" ||
    result?.local === "partial" ||
    result?.account === "saved"
  );
}

// Account saves of one report id, in the order they were asked for. A report
// saved again under its id -- an outcome over the provisional failure it
// replaces -- otherwise raced the first save's session check, and whichever
// POST landed last was the copy the account kept.
const accountSaves = new Map();

function inOrder(id, save) {
  if (id == null) return save();
  const next = (accountSaves.get(id) ?? Promise.resolve()).then(save, save);
  accountSaves.set(id, next);
  const forget = () => {
    if (accountSaves.get(id) === next) accountSaves.delete(id);
  };
  next.then(forget, forget);
  return next;
}

/// `account` is what the page knows: whether the history it is showing came
/// from an account. The session is still rechecked here rather than trusted
/// from page load, because signing in from another tab has to reach the
/// account copy. The pair matters in the other direction too: signing out from
/// another tab leaves a copy this browser can no longer authenticate a delete
/// for, and clearing the local half of that would report an erasure that only
/// happened on this device.
/// A known login must still match so a stale lobby cannot clear another
/// user's reports. A signed-out lobby follows a new sign-in in another tab
/// to clear the account copy too.
export async function clearReportHistory({
  account = false,
  login,
  fetcher = fetch,
  storage,
} = {}) {
  try {
    const session = await sessionState(fetcher);
    if (!session) return "failed";
    const currentLogin = session.signedIn ? session.user?.login : null;
    if (login && login !== currentLogin) return "failed";
    if (session.signedIn) {
      const deleted = await fetcher("/api/reports", {
        method: "DELETE",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!deleted.ok) return "failed";
    } else if (account !== false) {
      return "failed";
    }
    try {
      storage = deviceStorage(storage);
      for (const key of [historyKey, reviewHistoryKey]) {
        const kept = storedList(key, storage)?.filter(
          (row) => row?.deviceLogin && row.deviceLogin !== currentLogin,
        );
        if (kept?.length) storage.setItem(key, JSON.stringify(kept));
        else storage.removeItem(key);
      }
      return "cleared";
    } catch {
      return session.signedIn ? "account-cleared-local-failed" : "failed";
    }
  } catch {
    return "failed";
  }
}

/// One report, named by the id its copies share rather than by where it sits in
/// a list. The list on screen is filtered and both stores hold it in their own
/// order, so a position means a different report in each of the three.
///
/// Every copy goes, from both stores: `readDeviceHistory` merges them on this
/// id, so a copy left in either one draws the attempt again on the next read.
/// The session is rechecked for the reasons `clearReportHistory` gives, and the
/// answers are its answers, plus "missing" when neither the account nor either
/// store held the id. A row `migrateLegacyIds` gave an id it could not write
/// back is one: both stores still hold it without that id, so it is drawn
/// again on the next read, and "deleted" reported a removal that never ran.
/// Browser practice skips the session check because `saveReportHistory` never
/// sends these reports to the account, so there is no account copy to delete.
export async function deleteReport(
  id,
  { account = false, deviceOnly = false, fetcher = fetch, storage } = {},
) {
  if (typeof id !== "string" || id === "") return "failed";
  try {
    const session = deviceOnly
      ? { signedIn: false }
      : await sessionState(fetcher);
    if (!session) return "failed";
    let fromAccount = false;
    if (session.signedIn) {
      const deleted = await fetcher(`/api/reports/${encodeURIComponent(id)}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!deleted.ok) return "failed";
      // Only a count of 0 is a miss. A 200 whose body did not parse still ran
      // the delete, and calling that missing would hide a removal.
      const body = await deleted.json().catch(() => null);
      fromAccount = body?.deleted !== 0;
    } else if (!deviceOnly && account !== false) {
      return "failed";
    }
    let removed = fromAccount;
    try {
      storage = deviceStorage(storage);
      // A deferred report may live only in the short history. Read both
      // lists before removing it from either one.
      const lists = [historyKey, reviewHistoryKey].map((key) => [
        key,
        storedList(key, storage),
      ]);
      for (const [key, stored] of lists) {
        if (!stored) continue;
        // Compared as `normalizeProgressEntry` spells the id, which is where
        // the one the candidate clicked came from.
        const kept = stored.filter(
          (entry) => entry?.id == null || String(entry.id) !== id,
        );
        if (kept.length === stored.length) continue;
        storage.setItem(key, JSON.stringify(kept));
        removed = true;
      }
      return removed ? "deleted" : "missing";
    } catch {
      return fromAccount ? "account-deleted-local-failed" : "failed";
    }
  } catch {
    return "failed";
  }
}

function saveLocalReport(entry, storage) {
  try {
    storage = deviceStorage(storage);
    const previous = storedList(historyKey, storage) ?? [];
    // The short history first, and before the review store is even read.
    // Reading it can rebuild it, and that write is the 164 KB one: spending the
    // remaining quota on it here refused the save of a report the device had
    // room for, and the candidate was told it was gone.
    // A save under an id already held replaces that row: an interview's final
    // outcome is saved over the provisional failure it kept while the report
    // could still be regenerated.
    const others = previous.filter(
      (row) => entry?.id == null || row?.id !== entry.id,
    );
    const rows = [entry, ...others].slice(0, 20);
    // The final code is what makes this history heavy enough to meet the
    // quota, so each step gives some up: the older rows' first, since this
    // report's code is the one the candidate came back for, then its own.
    // Refusing the save would lose the whole attempt, and the next save would
    // meet the same rows and fail too.
    const steps = [
      ...new Set(
        [
          rows,
          rows.map((row, index) => (index ? withoutCode(row) : row)),
          rows.map(withoutCode),
        ].map((step) => JSON.stringify(step)),
      ),
    ];
    // A successful merge on save 21 can still archive the first attempt.
    // If review reads or writes fail on all 21 saves, that attempt rolls
    // out of the short history before either store can keep it long term.
    const rolled = others.slice(rows.length - 1);
    const write = (key, json) => {
      try {
        storage.setItem(key, json);
        return true;
      } catch {
        return false;
      }
    };
    const keep = (step) => write(historyKey, step);
    const landed = steps.findIndex(keep);
    if (landed < 0) return "failed";
    // The short history is what the lobby draws this report from, so a review
    // store that refuses the write costs the reopen twenty attempts from now,
    // not this save. Reporting "Report was not saved" for it told the candidate
    // their report was gone while it sat in the panel behind them.
    //
    // Rebuilt from the merged view rather than from the review store alone, so
    // an attempt whose own review write was refused goes back in the next time
    // one lands, instead of being lost the moment it rolls past the twenty.
    //
    // A refusal here may be the code's doing too: a history that fits with it
    // can leave too little for this write, and an attempt it drops is gone
    // once it rolls past the twenty. So the history takes the next step and
    // the write is tried again, until it lands or no code is left to give up.
    //
    // When nothing given up lets it land, the refusal was never the code's,
    // as on an origin already near its quota, and the history goes back to
    // the step it first landed at: leaving it at the last would save every
    // attempt there without its code, this one included.
    //
    // Then once more without the rolled attempts, whose weight may be all that
    // was in the way, unless the archive held them already.
    //
    // Rebuilding missing reviews can spend the space the original code
    // occupied. The report survives even if restoring that code fails.
    const original = steps[landed];
    let json;
    for (const extra of rolled.length ? [rolled, []] : [[]]) {
      const refused = json;
      for (const step of steps.slice(landed)) {
        if (step !== original && !keep(step)) break;
        const merged = mergedHistory(storage, extra, JSON.parse(step));
        if (!merged) {
          if (step !== original && !keep(original)) return "partial";
          return "saved";
        }
        ({ json } = boundedReviews(merged));
        if (json === refused) return "saved";
        if (write(reviewHistoryKey, json)) return "saved";
      }
      if (!keep(original)) return "partial";
    }
    return "saved";
  } catch {
    return "failed";
  }
}

// One report at a time against a running total, rather than re-serializing
// everything retained so far on each step: that measured the same 164 KB five
// hundred times over on a single save. A review too large for what is left is
// skipped and the walk carries on, so one outsized report costs itself and not
// the older attempts behind it.
//
// Without the final code. It stays in the short history, so the newest twenty
// reopen with it, while the budget here buys as many older attempts as before.
function boundedReviews(reviews) {
  const encoder = new TextEncoder();
  const retained = [];
  const texts = [];
  // The brackets the array itself serializes to, before any element.
  let bytes = 2;
  for (const row of reviews) {
    if (retained.length === REVIEW_HISTORY_CAP) break;
    const review = withoutCode(row);
    const text = JSON.stringify(review);
    // A separator for every element after the first.
    const size = encoder.encode(text).length + (retained.length ? 1 : 0);
    if (bytes + size > REVIEW_HISTORY_BYTES) continue;
    bytes += size;
    retained.push(review);
    texts.push(text);
  }
  // The text as well as the rows. Measuring already serialized every retained
  // report, so a caller that writes `JSON.stringify(retained)` serializes all
  // five hundred of them a second time for the same string.
  return { retained, json: `[${texts.join(",")}]` };
}

/// A stored row with its final code left out, and any other row as it is.
/// Copied field by field for the reason `legacyKey` gives, and defined rather
/// than assigned: assigning a stored `__proto__` field would set the copy's
/// prototype instead and drop the field from the row written back. Not a
/// null-prototype object as there, because these rows go on to the lobby.
function withoutCode(entry) {
  if (!pairable(entry) || !Object.hasOwn(entry, "code")) return entry;
  const copy = {};
  for (const field of Object.keys(entry)) {
    if (field === "code") continue;
    Object.defineProperty(copy, field, {
      value: entry[field],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

/// Account rows, each given the final code this device kept for its report.
///
/// The account copy carries none, so a signed-in lobby drew the placeholder
/// even on the device that still had the code. Paired by the report id the
/// two copies share, the way `normalizeProgressEntry` reads it; a row this
/// device holds no code for is passed through as it came. Storage that cannot
/// be read is no history to `readLocalHistory`, so it costs the code alone.
export function withLocalCode(reports, storage) {
  const codes = new Map();
  for (const row of readLocalHistory(storage)) {
    if (row?.id != null && typeof row.code === "string")
      codes.set(String(row.id), row.code);
  }
  if (codes.size === 0) return reports;
  return reports.map((row) => {
    if (!pairable(row?.payload)) return row;
    const code = codes.get(String(row.payload.id ?? row.id ?? ""));
    return code === undefined
      ? row
      : { ...row, payload: { ...row.payload, code } };
  });
}

/// The account copy carries no code: README.md says code snapshots stay in
/// memory unless recording is enabled, and the server keeps this body as sent.
async function saveAccountReport(entry, fetcher) {
  const session = await sessionState(fetcher);
  if (!session) return "failed";
  if (!session.signedIn) return "skipped";
  try {
    const saved = await fetcher("/api/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(withoutCode(entry)),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return saved.ok ? "saved" : "failed";
  } catch {
    return "failed";
  }
}

export async function sessionState(
  fetcher,
  signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS),
) {
  try {
    const response = await fetcher("/api/session", { signal });
    if (!response.ok) return null;
    const session = await response.json();
    return typeof session.signedIn === "boolean" ? session : null;
  } catch {
    return null;
  }
}
