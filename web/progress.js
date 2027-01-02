import {
  FRAMEWORKS,
  codingLoop,
  interviewMode,
  frameworkPhases,
  modeIsWhiteboard,
  sanitizeReport,
  unclearLinesOf,
} from "./lib.js";
import { BROWSER_PRACTICE_SOURCE, isBrowserPractice } from "./history.js";
import { LEVELS } from "./problem-picker.js";

export const progressPhases = frameworkPhases;

const phaseFramework = new Map(
  Object.values(FRAMEWORKS).flatMap((framework) =>
    framework.steps.map((step) => [step.label, framework.name]),
  ),
);

/// Which weakness wordings the progress panel lists once: they may differ in
/// case, spacing and a closing full stop, and in nothing that could change
/// what the sentence says. A display key only; no report is accepted or
/// refused on it.
const weaknessKey = (tag) =>
  tag.replace(/\s+/g, " ").trim().replace(/\.+$/, "").toLowerCase();

const allowedDifficulties = new Set(LEVELS);
const allowedLanguages = new Set(["python", "javascript", "c", "cpp", "java"]);

export function normalizeReportRevision(revision) {
  return Number.isSafeInteger(revision) ? Math.max(0, revision) : 0;
}

/// The lobby fragment that names a saved attempt. The interview builds it on
/// the way back to the lobby and the lobby parses it, so both sides live here.
export function savedAttemptFragment(attemptId, revision) {
  const fragment = new URLSearchParams({
    attempt: attemptId,
    revision: String(revision),
  });
  return `#${fragment}`;
}

/// Where a lobby fragment points: the Past attempts heading, a saved attempt,
/// or nothing. An empty attempt ID names nothing, and a link saved before
/// revisions existed expects revision 0.
export function parseHistoryDestination(hash) {
  if (!hash) return null;
  if (hash === "#attempt-history-title") return { heading: true };
  const fragment = new URLSearchParams(hash.slice(1));
  const attemptId = fragment.get("attempt");
  if (!attemptId) return null;
  // The fragment is text, so it is converted here rather than in
  // normalizeReportRevision, which rejects a stored numeric string.
  return {
    attemptId,
    expectedRevision: normalizeReportRevision(Number(fragment.get("revision"))),
  };
}

/// `/api/reports` wraps each entry in `payload` (accounts.rs list_reports) while
/// history.js stores the same entry flat. One rule for which of the two an entry
/// is, so the lobby's picker, its progress panel and a lookup by id cannot
/// disagree about it: the panel reads entries through `normalizeProgressEntry`,
/// the picker through `pickerEntry` and the lookup through `progressEntryId`,
/// and all of them choose here.
function storedEntry(raw) {
  const wrapper = raw && typeof raw === "object" ? raw : {};
  const entry =
    wrapper.payload && typeof wrapper.payload === "object"
      ? wrapper.payload
      : wrapper;
  return { wrapper, entry };
}

function unwrapEntry(raw) {
  const { wrapper, entry } = storedEntry(raw);
  // The wrapper is the stored row and the payload is what the browser saved
  // into it. Only the row is guaranteed to carry the problem id, so it is the
  // fallback: without it the picker saw every account report as unattributed
  // and recommended problems the candidate had already passed.
  return typeof entry.problemId === "string"
    ? entry
    : { ...entry, problemId: wrapper.problemId };
}

/// What the lobby's picker reads: the entry as it was saved, with only the
/// timestamp normalized. Not the sanitized report the progress panel draws,
/// because sanitizing a report from an older contract bundle drops its verdict
/// and turns a missing one into NO_HIRE, which forgot passes an earlier build
/// recorded and marched a candidate down a level for sessions nobody graded.
export function pickerEntry(raw) {
  return { ...unwrapEntry(raw), at: entryTime(raw) };
}

/// When an entry was saved, in milliseconds, or null. The local entry carries
/// its date; an account row carries `createdAt` in seconds beside the payload.
function entryTime(raw) {
  const wrapper = raw && typeof raw === "object" ? raw : {};
  const dateValue =
    unwrapEntry(raw).date ??
    (Number.isFinite(wrapper.createdAt) ? wrapper.createdAt * 1000 : null);
  const at = dateValue == null ? NaN : new Date(dateValue).getTime();
  return Number.isFinite(at) ? at : null;
}

/// The non-blank string problem id of an unchecked stored row, or null.
/// Shared by `needsPageMap` and `normalizeProgressEntry` so they cannot
/// drift apart.
export function pendingPageMapProblemId(raw) {
  const entry = unwrapEntry(raw);
  return raw?.pageMapChecked !== true &&
    entry.pageMapChecked !== true &&
    typeof entry.problemId === "string" &&
    entry.problemId.trim() !== ""
    ? entry.problemId
    : null;
}

/// Whether any entry in a history list still needs a page-map lookup because
/// it carries an unchecked non-blank string problem id outside `known`.
export function needsPageMap(entries, known) {
  return entries.some((entry) => {
    const id = pendingPageMapProblemId(entry);
    return id !== null && !known(id);
  });
}

/// The id `normalizeProgressEntry` gives a stored row, read without sanitizing
/// the rest of it, so a lookup by id does not pay for every report it skips.
export function progressEntryId(raw) {
  const { wrapper, entry } = storedEntry(raw);
  return String(entry.id ?? wrapper.id ?? "");
}

export function normalizeProgressEntry(raw) {
  const entry = unwrapEntry(raw);
  const browserPractice = isBrowserPractice(entry.report);
  const report = sanitizeReport(entry.report);
  const recordedDecision = ["HIRE", "NO_HIRE"].includes(entry.report?.decision)
    ? entry.report.decision
    : null;
  const recordedMetric = (key) =>
    typeof entry.report?.[key] === "number" &&
    Number.isFinite(entry.report[key])
      ? report[key]
      : null;
  const savedMetric = (key) => {
    const value = recordedMetric(key);
    return value !== null && value === entry.report[key] ? value : undefined;
  };
  const durationMin =
    Number.isInteger(entry.durationMin) &&
    entry.durationMin >= 10 &&
    entry.durationMin <= 90
      ? entry.durationMin
      : null;
  return {
    id: progressEntryId(raw),
    reportRevision: normalizeReportRevision(entry.reportRevision),
    browserPractice,
    deviceOnly: browserPractice && !raw?.payload,
    at: entryTime(raw),
    problemId: typeof entry.problemId === "string" ? entry.problemId : "",
    // Only an unchecked row with a non-blank string problem id offers a reload.
    pageMapPending: pendingPageMapProblemId(raw) !== null,
    // Keep the saved title separate from the history display placeholder.
    savedProblemTitle:
      typeof entry.problemTitle === "string" ? entry.problemTitle.trim() : "",
    problemTitle:
      typeof entry.problemTitle === "string"
        ? entry.problemTitle
        : "Past interview",
    difficulty: allowedDifficulties.has(entry.difficulty)
      ? entry.difficulty
      : null,
    language: allowedLanguages.has(entry.language) ? entry.language : null,
    durationMin,
    interviewLoop: codingLoop(
      entry.interviewLoop ?? entry.report?.interviewLoop,
    ),
    interviewMode: interviewMode(
      entry.interviewMode ?? entry.report?.interviewMode,
    ),
    recordedDecision,
    scored: !report.incomplete && recordedDecision !== null,
    recordedCodingScore: recordedMetric("codingScore"),
    recordedCommunicationScore: recordedMetric("communicationScore"),
    recordedHintsUsed: recordedMetric("hintsUsed"),
    savedMetrics: {
      codingScore: savedMetric("codingScore"),
      communicationScore:
        entry.report?.communicationScore === null
          ? null
          : savedMetric("communicationScore"),
      hintsUsed: savedMetric("hintsUsed"),
    },
    // Only the short local history keeps it; anything else reopens without.
    code: typeof entry.code === "string" ? entry.code : null,
    report,
    unclearLines: unclearLinesOf(entry.unclearLines),
  };
}

export function savedAttemptReport(attempt) {
  return {
    ...attempt.report,
    ...((modeIsWhiteboard(attempt.interviewMode) ||
      attempt.report.interviewMode !== undefined) && {
      interviewMode: attempt.interviewMode,
    }),
    incomplete: !attempt.scored,
    unscored:
      attempt.browserPractice ||
      (!attempt.scored && !attempt.report.incomplete),
    ...(attempt.browserPractice
      ? { assessmentSource: BROWSER_PRACTICE_SOURCE }
      : {}),
    ...attempt.savedMetrics,
  };
}

/// Every stored row read as an attempt, oldest first.
///
/// Separate from the model because a filter change rebuilds the model and does
/// not change this: `normalizeProgressEntry` sanitizes a whole report each
/// time, and the device history is up to twenty short rows plus five hundred
/// full ones, so re-running it on every dropdown change was five hundred
/// report sanitizations to re-sort rows that had not moved.
export function normalizeProgressEntries(rawEntries) {
  return (Array.isArray(rawEntries) ? rawEntries : [])
    .map(normalizeProgressEntry)
    .filter((entry) => entry.at !== null)
    .sort((left, right) => left.at - right.at);
}

// The caller supplies merged, normalized history. Deduplicating here by date
// or content would erase separate interviews that happened to look alike.
export function problemAttemptSummaries(attempts) {
  const summaries = new Map();
  for (const { problemId, at } of attempts) {
    if (!problemId) continue;
    const previous = summaries.get(problemId);
    summaries.set(problemId, {
      count: (previous?.count ?? 0) + 1,
      lastAttemptAt: previous ? Math.max(previous.lastAttemptAt, at) : at,
    });
  }
  return summaries;
}

export function phaseChartData(attempts, phase, frameworkPhases) {
  const framework = new Set(frameworkPhases);
  return {
    points: (Array.isArray(attempts) ? attempts : []).map(
      (attempt, attemptIndex) => {
        const assessment = attempt.report.incomplete
          ? null
          : attempt.report.frameworkAssessment;
        const row = assessment?.phases.find((item) => item.phase === phase);
        const frameworkAssessed = (assessment?.phases ?? []).some(
          (item) => framework.has(item.phase) && item.score !== null,
        );
        return {
          attemptIndex,
          frameworkAssessed,
          rubricVersion: assessment?.rubricVersion ?? null,
          score: row?.score ?? null,
        };
      },
    ),
  };
}

export function progressModelFrom(normalized, filters = {}) {
  const matches = (entry, key) =>
    filters[key] == null ||
    filters[key] === "all" ||
    String(entry[key]) === String(filters[key]);
  const attempts = normalized.filter(
    (entry) =>
      matches(entry, "problemId") &&
      matches(entry, "interviewMode") &&
      matches(entry, "difficulty") &&
      matches(entry, "language") &&
      matches(entry, "durationMin") &&
      (filters.from == null || entry.at >= filters.from) &&
      (filters.to == null || entry.at < filters.to),
  );
  const series = Object.fromEntries(progressPhases.map((phase) => [phase, []]));
  const weaknessByPhase = new Map();
  let activeVersion = null;
  let activeSegments = null;
  for (const [attemptIndex, attempt] of attempts.entries()) {
    const assessment = attempt.report.incomplete
      ? null
      : attempt.report.frameworkAssessment;
    const version = assessment?.rubricVersion ?? null;
    if (version !== activeVersion) {
      activeVersion = version;
      activeSegments =
        version === null
          ? null
          : Object.fromEntries(progressPhases.map((phase) => [phase, null]));
    }
    if (!assessment || !activeSegments) continue;
    const assessedFrameworks = new Set(
      assessment.phases
        .filter((row) => row.score !== null)
        .map((row) => phaseFramework.get(row.phase)),
    );
    for (const row of assessment.phases) {
      if (row.score !== null) {
        let segment = activeSegments[row.phase];
        if (segment === null) {
          segment = { rubricVersion: version, points: [] };
          series[row.phase].push(segment);
          activeSegments[row.phase] = segment;
        }
        segment.points.push({
          attemptIndex,
          at: attempt.at,
          score: row.score,
          problemTitle: attempt.problemTitle,
        });
      } else if (assessedFrameworks.has(phaseFramework.get(row.phase))) {
        activeSegments[row.phase] = null;
      }
      const flagged = row.weaknessTags.length > 0;
      if (row.score === null && !flagged) continue;
      const group = weaknessByPhase.get(row.phase) || {
        phase: row.phase,
        assessed: 0,
        reports: [],
      };
      group.assessed += 1;
      if (flagged) group.reports.push(row.weaknessTags);
      weaknessByPhase.set(row.phase, group);
    }
  }
  for (const phase of progressPhases) {
    series[phase] = series[phase].filter(
      (segment) => segment.points.length > 0,
    );
  }
  // Grouped by phase, not by wording: the model words every report afresh, so
  // the same gap never matched itself across attempts. The phase is a closed
  // set every stored report carries, old ones included. It is coarse, which is
  // why a row says the phase was flagged rather than that a weakness recurred.
  // `assessed` is the denominator because a coding round never scores a STAR
  // step and a behavioral round never scores a REACTO one.
  const weaknesses = [...weaknessByPhase.values()]
    .filter((group) => group.reports.length > 0)
    .map(({ phase, assessed, reports }) => ({
      phase,
      framework: phaseFramework.get(phase),
      count: reports.length,
      assessed,
      tags: newestWordings(reports),
    }))
    .sort(
      (left, right) =>
        right.count - left.count ||
        progressPhases.indexOf(left.phase) -
          progressPhases.indexOf(right.phase),
    );
  const topics = new Map();
  for (const attempt of attempts) {
    for (const topic of new Set(attempt.report.topics || [])) {
      const row = topics.get(topic) || { topic, attempts: 0, passes: 0 };
      row.attempts += 1;
      row.passes += Number(
        !attempt.report.incomplete && attempt.report.decision === "HIRE",
      );
      row.lastAttempt = attempt.at;
      topics.set(topic, row);
    }
  }
  const topicProgress = [...topics.values()].sort((left, right) =>
    left.topic.localeCompare(right.topic),
  );
  return {
    total: normalized.length,
    attempts,
    series,
    weaknesses,
    topics: topicProgress,
  };
}

/// The distinct wordings of a phase's weaknesses, newest report first, each
/// report's tags kept in the order the server wrote them, most important
/// first, so the display cap keeps a report's top weakness. One pass from the
/// newest report back, because this runs on every filter change.
function newestWordings(reports) {
  const seen = new Map();
  for (const tags of [...reports].reverse()) {
    for (const tag of tags) {
      const key = weaknessKey(tag);
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()];
}

/// What each history filter offers.
export function progressOptions(entries) {
  const problems = new Map();
  for (const entry of entries) {
    if (entry.problemId.trim()) {
      if (entry.savedProblemTitle || !problems.has(entry.problemId)) {
        problems.set(
          entry.problemId,
          entry.savedProblemTitle || entry.problemId,
        );
      }
    }
  }
  const values = (key, compare = undefined) =>
    [
      ...new Set(
        entries.map((entry) => entry[key]).filter((value) => value != null),
      ),
    ].sort(compare);
  return {
    problemId: [...problems]
      .map(([value, label]) => ({ value, label }))
      .sort(
        (left, right) =>
          left.label.localeCompare(right.label) ||
          left.value.localeCompare(right.value),
      ),
    interviewMode: values("interviewMode"),
    difficulty: values(
      "difficulty",
      (left, right) => LEVELS.indexOf(left) - LEVELS.indexOf(right),
    ),
    language: values("language"),
    durationMin: values("durationMin", (left, right) => left - right),
  };
}
