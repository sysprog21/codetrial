import {
  frameworkPhases,
  IMPROVEMENT_PLAN_TEXT_MAX,
  reportContractStatus,
} from "./lib.js";

/// The lobby's address in every mode: task mode serves an assignment at the
/// root, so a page that returns to the lobby goes here.
export const LOBBY_PATH = "/index.html";

export const LEVELS = ["Easy", "Medium", "Hard"];

/// How many results in a row at one level move a candidate off it. One is a
/// single lucky or unlucky problem. Three means somebody practising once a week
/// never moves at all.
const STREAK = 2;

/// Each successful recall earns a longer break before the same problem returns.
/// This is intentionally a small, explainable schedule: reports record a
/// verdict and a timestamp, not a confidence rating, so guessing a more precise
/// retention model would promise accuracy the interview never measured.
const REVIEW_INTERVAL_DAYS = [1, 3, 7, 14, 30];
const DAY_MS = 24 * 60 * 60 * 1000;

/// Which level to practise next, read off what the candidate has already done.
///
/// `reports` is newest first, which both sources guarantee: `list_reports`
/// orders by `updated_at DESC` and `history.js` prepends. Reading it the other
/// way round would answer with the oldest interview on record.
///
/// Null is "no opinion", and the lobby leaves its checkboxes as they are. The
/// judgment used is `decision`, not `codingScore`: the agent already folds the
/// scores into that verdict, and a score threshold here would be a number
/// invented in the browser to second-guess it.
///
/// `from` comes back alongside `difficulty` because the sentence the lobby
/// writes is about the level just finished, which is not the level being
/// suggested whenever the streak moves the candidate.
export function suggestDifficulty(problems, reports) {
  const levelOf = new Map(
    problems.map((problem) => [problem.id, problem.difficulty]),
  );
  const attempts = reports
    .map((entry) => ({
      level: levelOf.get(entry?.problemId),
      decision: entry?.report?.decision,
    }))
    // A problem since dropped from the bank has no level to count towards one,
    // and an entry with no verdict is not a result: an interview that ended
    // without a report writes one anyway. Reading anything that is not "HIRE"
    // as a failure marched those candidates down a level for interviews nobody
    // ever graded.
    .filter(
      (attempt) =>
        attempt.level &&
        (attempt.decision === "HIRE" || attempt.decision === "NO_HIRE"),
    );
  if (!attempts.length) return null;

  const from = attempts[0].level;
  const recent = attempts
    .filter((attempt) => attempt.level === from)
    .slice(0, STREAK);
  if (recent.length < STREAK) return null;
  if (recent.every((attempt) => attempt.decision === "HIRE")) {
    return { difficulty: step(from, 1), from, reason: "passed" };
  }
  if (recent.every((attempt) => attempt.decision === "NO_HIRE")) {
    return { difficulty: step(from, -1), from, reason: "struggled" };
  }
  return null;
}

const sharedFocusKey = "codetrial.sharedPracticeFocus";
const selectedPracticeFocusKey = "codetrial.selectedPracticeFocus";
const PRACTICE_FOCUS_PHASES = new Set(frameworkPhases);

/// The focus a candidate chose to share, handed from the lobby to the interview
/// in this tab's session storage rather than the address bar. A URL carrying
/// it is one anybody can craft, putting their text into the interviewer's
/// instructions with no consent given, and it lands in history and access
/// logs. Read once: a reload does not share it again unasked.
export function storeSharedFocus(storage, focus) {
  try {
    if (focus) storage.setItem(sharedFocusKey, focus);
    else storage.removeItem(sharedFocusKey);
  } catch {
    /* an unshared focus is the safe outcome */
  }
}

export function consumeSharedFocus(storage) {
  try {
    const focus = storage.getItem(sharedFocusKey);
    storage.removeItem(sharedFocusKey);
    return typeof focus === "string" ? focus : "";
  } catch {
    return "";
  }
}

/// `problemId` is the page of the problem whose report the item came from, kept
/// so the lobby can offer that problem's sibling; a focus without one offers
/// none.
export function practiceFocusFrom(item, problemId) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;

  const { phase, weakness, drill, successCriterion } = item;
  if (!PRACTICE_FOCUS_PHASES.has(phase)) return null;

  const text = (value) =>
    typeof value === "string" &&
    value.length > 0 &&
    value === value.trim() &&
    Array.from(value).length <= IMPROVEMENT_PLAN_TEXT_MAX;

  if (![weakness, drill, successCriterion].every(text)) return null;

  return {
    phase,
    weakness,
    drill,
    successCriterion,
    ...(typeof problemId === "string" && problemId ? { problemId } : {}),
  };
}

/// Store only the one explicit report choice needed to reach the lobby.
/// The lobby consumes this value once; persistence beyond that lobby session
/// is deliberately outside this feature's scope.
export function storeSelectedPracticeFocus(storage, item, problemId) {
  const focus = practiceFocusFrom(item, problemId);
  if (!focus) return false;

  try {
    storage.setItem(selectedPracticeFocusKey, JSON.stringify(focus));
    return true;
  } catch {
    return false;
  }
}

export function storeReportPracticeFocus(storage, report, button, problemId) {
  const item = report?.improvementPlan?.[Number(button.dataset.practiceFocus)];
  if (storeSelectedPracticeFocus(storage, item, problemId)) return true;
  const status = button.parentElement?.querySelector(
    "[data-practice-focus-status]",
  );
  if (status) status.textContent = "Could not save this practice focus.";
  return false;
}

export function consumeSelectedPracticeFocus(storage) {
  try {
    const raw = storage.getItem(selectedPracticeFocusKey);
    storage.removeItem(selectedPracticeFocusKey);
    if (!raw) return null;

    const stored = JSON.parse(raw);
    return practiceFocusFrom(stored, stored?.problemId);
  } catch {
    try {
      storage.removeItem(selectedPracticeFocusKey);
    } catch {
      /* clearing is best effort */
    }
    return null;
  }
}

/// Carry one concrete action from the reports into the lobby. A focus repeated
/// across reports wins; a tie goes to the newest report and its already-ranked
/// first item. This does not alter the next problem or become new assessment
/// evidence: it is the candidate's own reminder until they explicitly share it
/// with the interviewer.
export function practiceFocus(reports) {
  const text = (value) => typeof value === "string" && value.trim() !== "";
  // Insertion order is newest report first and plan order within it, and the
  // sort below is stable, so ties keep exactly that order without a key.
  const focuses = new Map();
  for (const { report } of reports) {
    if (
      report?.incomplete ||
      (report?.decision !== "HIRE" && report?.decision !== "NO_HIRE") ||
      !Array.isArray(report?.improvementPlan)
    )
      continue;
    const reported = new Set();
    for (const item of report.improvementPlan) {
      if (
        !text(item?.weakness) ||
        !text(item?.drill) ||
        !text(item?.successCriterion)
      )
        continue;
      const weakness = item.weakness.trim();
      if (reported.has(weakness)) continue;
      reported.add(weakness);
      const existing = focuses.get(weakness);
      if (existing) existing.occurrences += 1;
      else
        focuses.set(weakness, {
          weakness,
          drill: item.drill.trim(),
          successCriterion: item.successCriterion.trim(),
          occurrences: 1,
        });
    }
  }
  return (
    [...focuses.values()].sort(
      (left, right) => right.occurrences - left.occurrences,
    )[0] ?? null
  );
}

/// Clamped at both ends: passing two Hard problems leaves the candidate on
/// Hard, which is still the right answer, and the lobby still says why.
function step(level, by) {
  const index = LEVELS.indexOf(level) + by;
  return LEVELS[Math.min(Math.max(index, 0), LEVELS.length - 1)];
}

/// Pick what to interview on next. A completed problem returns when its review
/// is due; otherwise choose an unseen problem before repeating one early.
/// `reports` is the `pickerEntry` shape from `progress.js`: the entry as saved,
/// keyed by page name, with a normalized `at`.
///
/// The optional clock keeps the scheduling rule deterministic in its tests.
/// An explicit redraw avoids the current problem whenever another is available.
/// `reviewProblems` stays broader than `problems` when an opt-in filter narrows
/// new practice: a due review remains the first priority across those filters.
/// `random` mode draws uniformly from the selected levels instead of giving
/// overdue reviews or unseen problems priority.
export function pickProblem(
  problems,
  difficulties,
  reports,
  random = Math.random,
  now = Date.now(),
  avoid,
  reviewProblems = problems,
  mode = "recommend",
) {
  const eligible = problems.filter((problem) =>
    difficulties.has(problem.difficulty),
  );
  // Explicit random draws give every problem at the selected levels a chance,
  // regardless of its attempt history or review schedule.
  if (mode === "random") {
    const alternatives = eligible.filter((problem) => problem.id !== avoid);
    const choices = alternatives.length ? alternatives : eligible;
    const picked = choices[Math.floor(random() * choices.length)];
    return picked ? { picked, repeat: false, review: null } : null;
  }
  const reportList = Array.isArray(reports) ? reports : [];
  const reviews = reviewStatus(reportList, now);
  const passed = new Set(
    reportList
      .filter((entry) => entry?.report?.decision === "HIRE")
      .map((entry) => entry.problemId),
  );
  const due = reviewProblems.filter((problem) => reviews.get(problem.id)?.due);
  const fresh = eligible.filter((problem) => !passed.has(problem.id));
  const choices =
    [due, fresh, eligible]
      .map((pool) => pool.filter((problem) => problem.id !== avoid))
      .find((pool) => pool.length) ??
    (due.length ? due : fresh.length ? fresh : eligible);
  const picked = choices[Math.floor(random() * choices.length)];
  if (!picked) return null;
  const review = reviews.get(picked.id);
  return {
    picked,
    repeat: !fresh.length,
    review: due.includes(picked) ? review : null,
  };
}

/// The harder problem to offer after the latest interview, or null.
///
/// Only a pass earns the offer: a fail or an unscored interview already leaves
/// the problem to the review schedule above, which is the better next step than
/// one a level up. The latest interview is found by its time rather than by
/// position, so an older pass cannot speak for a newer attempt that did not
/// pass. Read beside the selection rather than inside `pickProblem`, so nothing
/// the lobby selects changes until the candidate takes the offer.
export function sequelSuggestion(cards, reports) {
  const latest = (Array.isArray(reports) ? reports : [])
    .filter((entry) => Number.isFinite(entry?.at))
    .reduce(
      (newest, entry) => (newest && newest.at >= entry.at ? newest : entry),
      null,
    );
  if (!passedReport(latest?.report)) return null;
  const from = cards.find((card) => card.id === latest.problemId);
  const to = from?.sequel && cards.find((card) => card.id === from.sequel);
  if (!to) return null;
  return passedProblem(reports, to.id) ? null : { from, to };
}

/// A new problem at the same level for a practice focus the candidate chose from
/// a report: the sibling of the problem that report was about, so the focus is
/// tried on an idea they have met under a surface they have not, rather than on
/// the same problem again. Only an explicit choice carries a problem; the
/// automatic carry-forward focus, which no one report chose, offers nothing.
/// Like the sequel, it is read beside the selection and selects nothing until
/// the candidate takes it.
export function siblingSuggestion(cards, reports, focus) {
  if (!focus?.problemId) return null;
  const from = cards.find((card) => card.id === focus.problemId);
  const to = from?.sibling && cards.find((card) => card.id === from.sibling);
  if (!to) return null;
  return passedProblem(reports, to.id) ? null : { from, to };
}

/// Whether a saved report passed its problem, as the progress panel reads it:
/// `normalizeProgressEntry` scores an interview only when `sanitizeReport`
/// leaves it complete, and that sanitizer marks incomplete both an unfinished
/// interview and one recorded under a contract this build cannot score. Both
/// offers ask this, so they and the panel agree on what passing means. Not
/// `pickProblem`, whose fresh pool keeps a pass from an older contract on
/// purpose (see `pickerEntry` in `web/progress.js`).
function passedReport(report) {
  return (
    report?.decision === "HIRE" &&
    !report.incomplete &&
    reportContractStatus(report) !== "unsupported"
  );
}

function passedProblem(reports, problemId) {
  return (Array.isArray(reports) ? reports : []).some(
    (entry) => entry?.problemId === problemId && passedReport(entry.report),
  );
}

function reviewStatus(reports, now) {
  const outcomes = new Map();
  for (const entry of reports) {
    const decision = entry?.report?.decision;
    if (
      (decision !== "HIRE" && decision !== "NO_HIRE") ||
      !Number.isFinite(entry.at)
    )
      continue;
    const entries = outcomes.get(entry.problemId) ?? [];
    entries.push({ at: entry.at, decision });
    outcomes.set(entry.problemId, entries);
  }
  return new Map(
    [...outcomes].map(([problemId, entries]) => {
      // History is persisted newest first, while a failed result resets only
      // the streak that follows it. Ordering explicitly keeps an older miss
      // from erasing newer successful reviews and leaving no interval.
      entries.sort((left, right) => left.at - right.at);
      let successes = 0;
      for (const entry of entries)
        successes = entry.decision === "HIRE" ? successes + 1 : 0;
      const latest = entries.at(-1);
      const intervalDays =
        REVIEW_INTERVAL_DAYS[
          Math.max(Math.min(successes, REVIEW_INTERVAL_DAYS.length) - 1, 0)
        ];
      return [
        problemId,
        { due: latest.at + intervalDays * DAY_MS <= now, intervalDays },
      ];
    }),
  );
}
