import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  needsPageMap,
  problemAttemptSummaries,
  normalizeProgressEntries,
  normalizeProgressEntry,
  parseHistoryDestination,
  pendingPageMapProblemId,
  savedAttemptFragment,
  phaseChartData,
  pickerEntry,
  progressModelFrom,
  progressPhases,
} from "../../web/progress.js";
import { pickProblem, suggestDifficulty } from "../../web/problem-picker.js";

/// The lobby's progress view of a raw history, as `app.js` builds it.
const buildProgressModel = (rows, filters) =>
  progressModelFrom(normalizeProgressEntries(rows), filters);

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web");
const assessment = (version, algorithm, action = null, tags = []) => ({
  rubricVersion: version,
  phases: progressPhases.map((phase) => ({
    phase,
    score:
      phase === "Algorithm" ? algorithm : phase === "Action" ? action : null,
    weaknessTags: phase === "Algorithm" ? tags : [],
  })),
});
const plan = (weakness) => [
  {
    phase: "Algorithm",
    weakness,
    impact: "high",
    frequency: 1,
    drill: "Narrate",
    durationMin: 5,
    successCriterion: "Justify bounds",
    selfReview: ["time"],
  },
];
const entry = (id, date, score, overrides = {}) => ({
  id,
  date,
  problemId: "two-sum",
  problemTitle: "Two Sum",
  difficulty: "Easy",
  language: "python",
  durationMin: 45,
  mode: "scored",
  report: {
    codingFeedback: {
      improvements: overrides.weakness ? [overrides.weakness] : [],
    },
    communicationFeedback: { improvements: [] },
    improvementPlan: overrides.weakness ? plan(overrides.weakness) : [],
    frameworkAssessment: assessment(
      1,
      score,
      null,
      overrides.weakness ? [overrides.weakness] : [],
    ),
  },
  ...overrides,
});

/// A January 2026 day as epoch milliseconds. Module level because two tests
/// below want the same clock and a copy each is a copy to keep in step.
const at = (day) => new Date(Date.UTC(2026, 0, day)).getTime();

test("progress normalizes local and account wrappers without rewriting legacy history", () => {
  const local = entry("local", "2026-01-02T00:00:00Z", 70);
  const account = {
    id: "db",
    createdAt: 1_767_225_600,
    payload: entry("payload", null, 80),
  };
  delete account.payload.date;
  assert.equal(normalizeProgressEntry(local).id, "local");
  assert.equal(normalizeProgressEntry(account).id, "payload");
  const legacy = normalizeProgressEntry({
    id: "old",
    date: "2025-01-01",
    report: { decision: "HIRE" },
  });
  assert.equal(legacy.report.frameworkAssessment, null);
  const hostile = normalizeProgressEntry({
    date: "not-a-date",
    difficulty: "Expert",
    language: "brainfuck",
    durationMin: 1,
    mode: "hire",
    report: {},
  });
  assert.equal(hostile.at, null);
  assert.deepEqual(
    [hostile.difficulty, hostile.language, hostile.durationMin],
    [null, null, null],
  );
});

test("problem filtering uses IDs and keeps every progress summary in sync", () => {
  const rows = [
    entry("last", "2026-01-03", 80, { weakness: "Explain complexity" }),
    entry("other", "2026-01-02", 95, {
      problemId: "two-sum-ii",
      problemTitle: "Two Sum",
      weakness: "Trace an example",
    }),
    entry("first", "2026-01-01", 55, { weakness: "Explain complexity" }),
  ];
  for (const row of rows) {
    row.report.topics = [row.id === "other" ? "sorting" : "arrays"];
    row.report.decision = "HIRE";
  }
  const model = buildProgressModel(rows, { problemId: "two-sum" });
  assert.equal(model.total, 3);
  assert.deepEqual(
    model.attempts.map((row) => row.id),
    ["first", "last"],
  );
  assert.deepEqual(
    model.series.Algorithm[0].points.map((point) => point.score),
    [55, 80],
  );
  assert.deepEqual(model.topics, [
    { topic: "arrays", attempts: 2, passes: 2, lastAttempt: at(3) },
  ]);
  assert.deepEqual(model.weaknesses, [
    {
      phase: "Algorithm",
      framework: "REACTO",
      count: 2,
      assessed: 2,
      tags: ["Explain complexity"],
    },
  ]);
});

test("problem options come from all saved attempts and use the latest saved title", () => {
  const rows = [
    entry("old", "2026-01-01", 50, { problemTitle: "Old title" }),
    entry("new", "2026-01-02", 60, { problemTitle: "Shared title" }),
    entry("retired", "2026-01-03", 70, {
      problemId: "retired-problem",
      problemTitle: "Shared title",
    }),
    entry("blank-title", "2026-01-04", 80, {
      problemId: "untitled-problem",
      problemTitle: " ",
    }),
    entry("missing", "2026-01-05", 90, { problemId: undefined }),
    entry("blank", "2026-01-06", 90, { problemId: " " }),
  ];
  const model = buildProgressModel(rows, { problemId: "two-sum" });
  assert.deepEqual(model.options.problemId, [
    { value: "retired-problem", label: "Shared title" },
    { value: "two-sum", label: "Shared title" },
    { value: "untitled-problem", label: "untitled-problem" },
  ]);
  assert.equal(model.attempts.length, 2);
  assert.equal(
    buildProgressModel(rows, { problemId: "all" }).attempts.length,
    6,
  );
  assert.equal(buildProgressModel(rows).attempts.length, 6);
  const empty = buildProgressModel(rows, { problemId: "unknown" });
  assert.deepEqual(empty.attempts, []);
  assert.deepEqual(empty.topics, []);
  assert.deepEqual(empty.weaknesses, []);
  assert.deepEqual(empty.series.Algorithm, []);
});

for (const account of [false, true]) {
  test(`problem options retain the latest saved title across untitled ${account ? "account" : "device"} attempts`, () => {
    const older = entry("older", "2026-01-01", 50, { problemTitle: "Two Sum" });
    const missing = entry("missing", "2026-01-02", 60);
    delete missing.problemTitle;
    const options = (rows) =>
      buildProgressModel(account ? rows.map((payload) => ({ payload })) : rows)
        .options.problemId;
    assert.deepEqual(options([missing, older]), [
      { value: "two-sum", label: "Two Sum" },
    ]);
    const untitled = [missing];
    for (const problemTitle of [" ", null, 42]) {
      untitled.push(entry("untitled", "2026-01-03", 70, { problemTitle }));
      assert.deepEqual(options([older, ...untitled]), [
        { value: "two-sum", label: "Two Sum" },
      ]);
    }
    const renamed = entry("renamed", "2026-01-04", 80, {
      problemTitle: "Chargeback Pair Match",
    });
    assert.deepEqual(options([...untitled, renamed, older]), [
      { value: "two-sum", label: "Chargeback Pair Match" },
    ]);
  });

  test(`problem options distinguish absent titles from saved placeholders in ${account ? "account" : "device"} history`, () => {
    const missing = entry("missing-title", "2026-01-01", 50, {
      problemId: "retired-without-title",
    });
    delete missing.problemTitle;
    const rows = [
      missing,
      entry("invalid-title", "2026-01-02", 60, {
        problemId: "retired-invalid-title",
        problemTitle: 42,
      }),
      entry("null-title", "2026-01-03", 70, {
        problemId: "retired-null-title",
        problemTitle: null,
      }),
      entry("saved-placeholder", "2026-01-04", 80, {
        problemId: "named-problem",
        problemTitle: "Past interview",
      }),
    ];
    const history = account ? rows.map((payload) => ({ payload })) : rows;
    const model = buildProgressModel(history);
    const labels = new Map(
      model.options.problemId.map(({ value, label }) => [value, label]),
    );
    assert.equal(labels.get("retired-without-title"), "retired-without-title");
    assert.equal(labels.get("retired-invalid-title"), "retired-invalid-title");
    assert.equal(labels.get("retired-null-title"), "retired-null-title");
    assert.equal(labels.get("named-problem"), "Past interview");
    assert.equal(model.options.problemId.length, 4);
    assert.equal(model.attempts[0].problemTitle, "Past interview");
  });
}

test("date bounds filter the entire progress model for device and account history", () => {
  const rows = [1, 2, 3, 4].map((day) =>
    entry(`day-${day}`, `2026-01-0${day}T00:00:00Z`, 70, {
      language: day === 3 ? "javascript" : "python",
    }),
  );
  for (const history of [rows, rows.map((payload) => ({ payload }))]) {
    const selected = buildProgressModel(history, {
      from: at(2),
      to: at(4),
      language: "python",
    });
    assert.deepEqual(
      selected.attempts.map((row) => row.id),
      ["day-2"],
    );
    assert.equal(selected.total, 4);
    assert.equal(selected.series.Algorithm[0].points.length, 1);
    assert.equal(
      buildProgressModel(history, { from: at(4) }).attempts.length,
      1,
    );
    assert.equal(buildProgressModel(history, { to: at(2) }).attempts.length, 1);
    assert.equal(buildProgressModel(history).attempts.length, 4);
  }
});

test("problem filtering combines with every existing filter for local and account history", () => {
  const rows = [
    entry("match", "2026-01-01", 55),
    entry("difficulty", "2026-01-02", 60, { difficulty: "Hard" }),
    entry("language", "2026-01-03", 65, { language: "java" }),
    entry("duration", "2026-01-04", 70, { durationMin: 60 }),
    entry("problem", "2026-01-05", 75, { problemId: "other" }),
  ];
  for (const account of [false, true]) {
    const history = account
      ? rows.map(({ problemId, ...payload }) => ({ problemId, payload }))
      : rows;
    const filters = {
      problemId: "two-sum",
      difficulty: "Easy",
      language: "python",
      durationMin: "45",
    };
    assert.deepEqual(
      buildProgressModel(history, filters).attempts.map((row) => row.id),
      ["match"],
    );
    assert.deepEqual(
      buildProgressModel(history, {
        ...filters,
        problemId: "all",
      }).attempts.map((row) => row.id),
      ["match", "problem"],
    );
  }
});

test("workspace filtering separates coding and whiteboard attempts and their options", () => {
  const rows = [
    entry("coding", "2026-01-01", 55),
    entry("whiteboard", "2026-01-02", 65, { interviewMode: "whiteboard" }),
    entry("legacy", "2026-01-03", 75, { interviewMode: undefined }),
  ];
  const model = buildProgressModel(rows);
  assert.deepEqual(model.options.interviewMode, ["coding", "whiteboard"]);
  assert.deepEqual(
    buildProgressModel(rows, { interviewMode: "coding" }).attempts.map(
      (row) => row.id,
    ),
    ["coding", "legacy"],
    "a report saved before whiteboard mode existed is a coding attempt",
  );
  assert.deepEqual(
    buildProgressModel(rows, { interviewMode: "whiteboard" }).attempts.map(
      (row) => row.id,
    ),
    ["whiteboard"],
  );
  assert.equal(
    buildProgressModel(rows, { interviewMode: "all" }).attempts.length,
    3,
  );
});

test("workspace filtering combines with every existing filter for local and account history", () => {
  const rows = [
    entry("match", "2026-01-01", 55, { interviewMode: "whiteboard" }),
    entry("coding", "2026-01-02", 60),
    entry("difficulty", "2026-01-03", 65, {
      interviewMode: "whiteboard",
      difficulty: "Hard",
    }),
    entry("language", "2026-01-04", 70, {
      interviewMode: "whiteboard",
      language: "java",
    }),
    entry("duration", "2026-01-05", 75, {
      interviewMode: "whiteboard",
      durationMin: 60,
    }),
    entry("problem", "2026-01-06", 80, {
      interviewMode: "whiteboard",
      problemId: "other",
    }),
  ];
  for (const account of [false, true]) {
    const history = account
      ? rows.map(({ problemId, ...payload }) => ({ problemId, payload }))
      : rows;
    const filters = {
      interviewMode: "whiteboard",
      problemId: "two-sum",
      difficulty: "Easy",
      language: "python",
      durationMin: "45",
    };
    assert.deepEqual(
      buildProgressModel(history, filters).attempts.map((row) => row.id),
      ["match"],
    );
    assert.deepEqual(
      buildProgressModel(history, {
        ...filters,
        interviewMode: "all",
      }).attempts.map((row) => row.id),
      ["match", "coding"],
    );
  }
});

test("problem filtering preserves unassessed gaps and rubric boundaries", () => {
  const first = entry("first", "2026-01-01", 55);
  const gap = entry("gap", "2026-01-02", null);
  gap.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Coding",
  ).score = 70;
  const second = entry("second", "2026-01-04", 70);
  const newer = entry("newer", "2026-01-05", 80);
  newer.report.frameworkAssessment.rubricVersion = 2;
  const model = buildProgressModel(
    [
      newer,
      second,
      entry("other", "2026-01-03", 99, { problemId: "other" }),
      gap,
      first,
    ],
    { problemId: "two-sum" },
  );
  assert.deepEqual(
    model.series.Algorithm.map(({ rubricVersion, points }) => ({
      rubricVersion,
      scores: points.map((point) => point.score),
    })),
    [
      { rubricVersion: 1, scores: [55] },
      { rubricVersion: 1, scores: [70] },
      { rubricVersion: 2, scores: [80] },
    ],
  );
  assert.deepEqual(
    phaseChartData(model.attempts, "Algorithm", [
      "Algorithm",
      "Coding",
    ]).points.map((point) => point.score),
    [55, null, 70, 80],
  );
});

test("progress filters metadata, orders attempts, ranks tags, and keeps null as a gap", () => {
  const rows = [
    entry("later", "2026-02-01", 80, { weakness: "Explain complexity" }),
    entry("earlier", "2026-01-01", 60, { weakness: "Explain complexity" }),
    entry("other", "2026-03-01", 99, {
      difficulty: "Hard",
      language: "java",
      durationMin: 60,
    }),
  ];
  const model = buildProgressModel(rows, {
    difficulty: "Easy",
    language: "python",
    durationMin: "45",
  });
  assert.deepEqual(
    model.attempts.map((item) => item.id),
    ["earlier", "later"],
  );
  assert.deepEqual(
    model.series.Algorithm[0].points.map((point) => point.score),
    [60, 80],
  );
  assert.deepEqual(
    model.series.Action,
    [],
    "null STAR values are gaps, not zeroes",
  );
  assert.deepEqual(model.weaknesses, [
    {
      phase: "Algorithm",
      framework: "REACTO",
      count: 2,
      assessed: 2,
      tags: ["Explain complexity"],
    },
  ]);
});

/// One attempt whose Algorithm row carries `weaknesses`, in the order given,
/// each grounded by a plan item so sanitizing keeps it.
const flaggedAttempt = (id, date, weaknesses, score = 60) => {
  const attempt = entry(id, date, score);
  attempt.report.codingFeedback.improvements = [...weaknesses];
  attempt.report.improvementPlan = weaknesses.map(
    (weakness) => plan(weakness)[0],
  );
  attempt.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Algorithm",
  ).weaknessTags = [...weaknesses];
  return attempt;
};

// Each report words its weaknesses afresh, so grouping by the exact sentence
// listed the same gap once per attempt and nothing ever recurred.
test("weaknesses group reworded tags by phase and count attempts", () => {
  const rows = [
    entry("first", "2026-01-01", 50, {
      weakness:
        "Develop a concrete algorithmic plan before attempting to write code.",
    }),
    entry("second", "2026-01-02", 55, {
      weakness:
        "Develop a systematic approach to problem-solving before writing code.",
    }),
    entry("third", "2026-01-03", 60, {
      weakness:
        "Practice articulating a step-by-step algorithm before attempting to write code.",
    }),
    entry("repeat", "2026-01-04", 65, {
      weakness:
        "Develop a concrete algorithmic plan before attempting to write code.",
    }),
  ];
  // Tags survive sanitizing only when the plan grounds them in that phase.
  const star = entry("star", "2026-01-05", null);
  for (const [phase, weakness] of [
    ["Result", "Quantify the outcome"],
    ["Action", "Say what you did"],
  ]) {
    star.report.communicationFeedback.improvements.push(weakness);
    star.report.improvementPlan.push({ ...plan(weakness)[0], phase });
    star.report.frameworkAssessment.phases.find(
      (row) => row.phase === phase,
    ).weaknessTags = [weakness];
  }
  const model = buildProgressModel([...rows, star]);
  assert.deepEqual(
    model.weaknesses,
    [
      {
        phase: "Algorithm",
        framework: "REACTO",
        count: 4,
        assessed: 4,
        tags: [
          "Develop a concrete algorithmic plan before attempting to write code.",
          "Practice articulating a step-by-step algorithm before attempting to write code.",
          "Develop a systematic approach to problem-solving before writing code.",
        ],
      },
      {
        phase: "Action",
        framework: "STAR",
        count: 1,
        assessed: 1,
        tags: ["Say what you did"],
      },
      {
        phase: "Result",
        framework: "STAR",
        count: 1,
        assessed: 1,
        tags: ["Quantify the outcome"],
      },
    ],
    "one row per phase, newest first, ties in framework order, and the unscored Algorithm row of the STAR round is not an assessment",
  );
});

test("one report's weaknesses keep their priority order and count as one attempt", () => {
  const ranked = [
    "Explain the algorithm before coding",
    "Justify time complexity",
    "Justify space complexity",
    "Name an alternative",
  ];
  const older = flaggedAttempt("older", "2026-01-01", [
    "Trace an example first",
  ]);
  const newer = flaggedAttempt("newer", "2026-01-02", ranked);
  const [algorithm] = buildProgressModel([newer, older]).weaknesses;
  assert.equal(
    algorithm.count,
    2,
    "four tags in one report are one flagged attempt",
  );
  assert.deepEqual(
    algorithm.tags,
    [...ranked, "Trace an example first"],
    "the report's own order leads, so the cap never hides its highest-ranked weakness",
  );
});

test("a wording that differs only in case, spacing or a full stop is listed once, as last written", () => {
  const model = buildProgressModel([
    flaggedAttempt("first", "2026-01-01", ["Explain complexity."]),
    flaggedAttempt("second", "2026-01-02", ["explain  complexity"]),
    flaggedAttempt("third", "2026-01-03", ["Explain complexity bounds"]),
  ]);
  assert.deepEqual(model.weaknesses[0].tags, [
    "Explain complexity bounds",
    "explain  complexity",
  ]);
  assert.equal(model.weaknesses[0].count, 3);
});

// The model is rebuilt on every filter change, over as many as five hundred
// reports, so deduplicating wordings has to stay linear. Counted rather than
// timed, so a slow CI host cannot fail it and a fast one cannot hide it: each
// wording is normalized, and so lowercased, once.
test("a long history normalizes each weakness wording once", () => {
  const history = Array.from({ length: 500 }, (_, index) =>
    flaggedAttempt(
      String(index),
      new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
      [0, 1, 2, 3].map((rank) => `Attempt ${index} weakness ${rank}`),
    ),
  );
  const normalized = normalizeProgressEntries(history);
  const lower = String.prototype.toLowerCase;
  let calls = 0;
  String.prototype.toLowerCase = function toLowerCase() {
    calls += 1;
    return lower.call(this);
  };
  let model;
  try {
    model = progressModelFrom(normalized);
  } finally {
    String.prototype.toLowerCase = lower;
  }
  assert.equal(model.weaknesses[0].tags.length, 2000);
  assert.equal(model.weaknesses[0].tags[0], "Attempt 499 weakness 0");
  assert.ok(calls <= 2000, `normalized ${calls} times for 2000 wordings`);
});

test("the denominator counts assessed attempts, and filters narrow both counts", () => {
  const counts = (model) =>
    model.weaknesses.map(({ count, assessed }) => ({ count, assessed }));
  const clean = entry("clean", "2026-01-02", 90, { language: "java" });
  const unscored = entry("unscored", "2026-01-03", null);
  const model = buildProgressModel([
    flaggedAttempt("flagged", "2026-01-01", ["Explain complexity"]),
    clean,
    unscored,
  ]);
  assert.deepEqual(
    counts(model),
    [{ count: 1, assessed: 2 }],
    "a scored phase without a weakness is assessed, an unscored one is not",
  );
  const history = [
    flaggedAttempt("flagged", "2026-01-01", ["Explain complexity"]),
    clean,
    entry("scored", "2026-01-04", 70),
  ];
  assert.deepEqual(counts(buildProgressModel(history)), [
    { count: 1, assessed: 3 },
  ]);
  assert.deepEqual(
    counts(buildProgressModel(history, { language: "python" })),
    [{ count: 1, assessed: 2 }],
    "the filter drops the java attempt from the denominator",
  );
  assert.deepEqual(
    buildProgressModel(history, { language: "java" }).weaknesses,
    [],
    "a phase flagged only outside the filter has no row",
  );
});

test("reports without a usable phase assessment add neither a weakness nor an assessment", () => {
  const incomplete = flaggedAttempt("incomplete", "2026-01-02", [
    "Explain complexity",
  ]);
  incomplete.report.incomplete = true;
  const legacy = {
    id: "legacy",
    date: "2026-01-03",
    report: { decision: "NO_HIRE" },
  };
  const ungrounded = flaggedAttempt("ungrounded", "2026-01-04", [
    "Trace an example",
  ]);
  ungrounded.report.improvementPlan = [];
  const counted = flaggedAttempt("counted", "2026-01-01", [
    "Name the invariant",
  ]);
  assert.deepEqual(
    buildProgressModel([incomplete, legacy, ungrounded, counted]).weaknesses,
    [
      {
        phase: "Algorithm",
        framework: "REACTO",
        count: 1,
        assessed: 2,
        tags: ["Name the invariant"],
      },
    ],
    "only the counted attempt flags; the ungrounded one still scored the phase, so it is assessed",
  );
});

test("progress groups attempts by topic", () => {
  const first = entry("first", "2026-01-01", 70);
  first.report = {
    ...first.report,
    topics: ["arrays", "hash tables"],
    decision: "HIRE",
  };
  const second = entry("second", "2026-01-03", 70);
  second.report = {
    ...second.report,
    topics: ["arrays", "arrays"],
    decision: "NO_HIRE",
  };
  const incomplete = entry("incomplete", "2026-01-04", 70);
  incomplete.report = {
    ...incomplete.report,
    topics: ["hash tables"],
    decision: "HIRE",
    incomplete: true,
  };
  const model = buildProgressModel([incomplete, second, first]);
  assert.deepEqual(model.topics, [
    { topic: "arrays", attempts: 2, passes: 1, lastAttempt: at(3) },
    { topic: "hash tables", attempts: 2, passes: 1, lastAttempt: at(4) },
  ]);
});

test("history without topics still builds", () => {
  const model = buildProgressModel([entry("old", "2026-01-01", 70)]);
  assert.deepEqual(model.topics, []);
  assert.equal(model.attempts.length, 1);
});

test("chart data distinguishes an unscored framework from a missing phase", () => {
  const first = entry("first", "2026-01-01", 60);
  const missing = entry("missing", "2026-01-02", null);
  missing.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Coding",
  ).score = 70;
  const behavioral = entry("behavioral", "2026-01-03", null);
  behavioral.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Action",
  ).score = 80;
  const attempts = buildProgressModel([first, missing, behavioral]).attempts;
  const chart = phaseChartData(attempts, "Algorithm", [
    "Repeat",
    "Example",
    "Algorithm",
    "Coding",
    "Test",
    "Optimizations",
  ]);
  assert.deepEqual(
    chart.points.map(({ score, frameworkAssessed }) => ({
      score,
      frameworkAssessed,
    })),
    [
      { score: 60, frameworkAssessed: true },
      { score: null, frameworkAssessed: true },
      { score: null, frameworkAssessed: false },
    ],
  );
});

test("an assessed null phase breaks only its own framework trend", () => {
  const actionFirst = entry("action-first", "2026-01-01", null);
  actionFirst.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Action",
  ).score = 40;
  const first = entry("first", "2026-01-02", 60);
  const missing = entry("missing", "2026-01-03", null);
  missing.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Coding",
  ).score = 70;
  const last = entry("last", "2026-01-04", 80);
  const actionLast = entry("action-last", "2026-01-05", null);
  actionLast.report.frameworkAssessment.phases.find(
    (row) => row.phase === "Action",
  ).score = 80;
  const model = buildProgressModel([
    actionFirst,
    first,
    missing,
    last,
    actionLast,
  ]);

  assert.deepEqual(
    model.series.Algorithm.map((segment) =>
      segment.points.map((point) => point.score),
    ),
    [[60], [80]],
    "an assessed null Algorithm phase breaks the REACTO line",
  );
  assert.deepEqual(
    model.series.Action.map((segment) =>
      segment.points.map((point) => point.score),
    ),
    [[40, 80]],
    "REACTO attempts do not split a STAR trend",
  );
});

test("rubric changes and legacy attempts split otherwise comparable series", () => {
  const one = entry("one", "2026-01-01", 50);
  const legacy = { id: "legacy", date: "2026-02-01", report: {} };
  const two = entry("two", "2026-03-01", 70);
  const three = entry("three", "2026-04-01", 90);
  three.report.frameworkAssessment.rubricVersion = 2;
  const model = buildProgressModel([three, legacy, two, one]);
  assert.deepEqual(
    model.series.Algorithm.map((segment) => ({
      version: segment.rubricVersion,
      scores: segment.points.map((point) => point.score),
    })),
    [
      { version: 1, scores: [50] },
      { version: 1, scores: [70] },
      { version: 2, scores: [90] },
    ],
    "legacy data and a rubric change create explicit discontinuities",
  );
});

test("lobby progress surface is accessible and separates the two frameworks", () => {
  const page = readFileSync(join(web, "index.html"), "utf8");
  const app = readFileSync(join(web, "app.js"), "utf8");
  const styles = readFileSync(join(web, "styles.css"), "utf8");
  for (const id of [
    "progress-difficulty",
    "progress-language",
    "progress-duration",
    "progress-summary",
    "progress-trends",
    "progress-weaknesses",
    "progress-topics",
  ]) {
    assert.match(page, new RegExp(`id="${id}"`));
  }
  assert.match(page, /aria-labelledby="progress-title"/);
  assert.match(
    page,
    /<fieldset class="progress-filters">\s*<legend>Filter attempts<\/legend>/,
  );
  assert.match(app, /Rubric v\$\{point\.rubricVersion\}/);
  assert.match(app, /Not assessed in these attempts/);
  assert.match(app, /not assessed, not a score of zero/);
  assert.match(app, /formative phase scores, not calibrated hiring evidence/);
  assert.match(app, /No topic labels are available for these attempts/);
  assert.match(app, /nodes\.progressTopics\.append\(item\)/);
  // REACTO and STAR remain separate tables, but a framework with scores uses
  // one chart whose selected step is controlled from the left column.
  assert.match(app, /for \(const framework of Object\.values\(FRAMEWORKS\)\)/);
  assert.match(
    app,
    /caption\.textContent = `\$\{framework\.name\} · \$\{framework\.scenario\}`/,
  );
  assert.match(app, /renderFrameworkChart\(framework, model\)/);
  assert.match(app, /progress-phase-button/);
  assert.match(app, /progress-chart-point-missing/);
  assert.match(app, /progress-chart-scroll/);
  assert.match(app, /progress-chart-tooltip-version/);
  assert.match(app, /classList\.toggle\("below"/);
  assert.match(app, /tooltipCenter/);
  assert.match(app, /target\.scrollLeft \+ target\.clientWidth/);
  assert.match(app, /aria-describedby/);
  assert.match(app, /wrapper\.tabIndex = 0/);
  assert.match(app, /"aria-hidden": "true"/);
  assert.match(app, /Score details/);
  assert.match(app, /model\.series\[selected\.label\]/);
  assert.match(app, /selectedProgressPhases/);
  assert.match(app, /requestAnimationFrame/);
  assert.match(app, /chartScroll\.scrollLeft = chartScroll\.scrollWidth/);
  assert.match(app, /previousScrollLeft/);
  assert.doesNotMatch(app, /svgElement\("title"\)/);
  assert.doesNotMatch(app, /Math\.min\(2400/);
  assert.match(app, /mouseenter/);
  assert.match(app, /marker\.addEventListener\("click"/);
  assert.match(app, /aria-pressed/);
  assert.doesNotMatch(styles, /\.progress-chart-point:focus/);
  assert.match(styles, /@media \(max-width: 720px\)/);
  assert.match(styles, /flex-wrap: wrap/);
  assert.doesNotMatch(app, /progress-chart-version/);
  assert.doesNotMatch(app, /colgroup/);
});

// The lobby's picker and its progress panel both unwrap entries the same way
// (`pickerEntry` and `normalizeProgressEntry`), and the unwrap fallback is a
// named past regression:
// `/api/reports` carries the problem id on the stored row while the browser's
// own payload may not, and without the fallback every account report read as
// unattributed, so the picker recommended problems the candidate had already
// passed.
test("an account row lends its problem id to a payload that has none", () => {
  // The row carries it, the payload does not: the fallback is the whole point.
  const lent = normalizeProgressEntry({
    problemId: "two-sum",
    payload: { id: "a", report: { decision: "HIRE" } },
  });
  assert.equal(lent.problemId, "two-sum");
  assert.equal(lent.id, "a");
  // The payload's own id wins when it has one, so a row cannot relabel a report.
  assert.equal(
    normalizeProgressEntry({
      problemId: "two-sum",
      payload: { problemId: "lru-cache" },
    }).problemId,
    "lru-cache",
  );
  // A flat entry, the shape history.js stores, is read as itself.
  assert.equal(
    normalizeProgressEntry({ problemId: "valid-anagram" }).problemId,
    "valid-anagram",
  );
  // Neither has one: the result says so rather than inventing an id.
  assert.equal(normalizeProgressEntry({ payload: {} }).problemId, "");
  // A wrapper that is not an object, and a payload that is not one, are both
  // read as no wrapper at all rather than throwing on a property access.
  assert.equal(normalizeProgressEntry(null).problemId, "");
  assert.equal(
    normalizeProgressEntry({ payload: "not an object", problemId: "x" })
      .problemId,
    "x",
  );
});

// The filter menus the lobby renders come from here, and nothing looked at
// them at all: `model.options` was asserted by no test in the suite.
//
// Not asserted here: that the duration list sorts numerically rather than
// lexicographically. `normalizeProgressEntry` above admits only integers from
// 10 to 90, so every value is two digits and the two orderings agree on all of
// them. The comparator is unreachable as a difference through this surface, so
// a test claiming to pin it would be pinning nothing.
test("filter options are deduplicated, ordered, and free of unreadable values", () => {
  const entry = (day, difficulty, language, durationMin) => ({
    id: `r${day}`,
    date: at(day),
    problemId: "two-sum",
    difficulty,
    language,
    durationMin,
  });
  const model = buildProgressModel([
    entry(1, "Medium", "python", 45),
    entry(2, "Easy", "c", 10),
    entry(3, "Medium", "python", 90),
    // Rejected by normalizeProgressEntry, so they must not reach the menus.
    entry(4, "Impossible", "cobol", 7),
  ]);
  assert.deepEqual(
    model.options.durationMin,
    [10, 45, 90],
    "ascending, and 45 appears once",
  );
  assert.deepEqual(model.options.difficulty, ["Easy", "Medium"]);
  assert.deepEqual(model.options.language, ["c", "python"]);
});

// The alphabet and the scale disagree only when Hard and Medium are both in
// the history, so that pair is what pins the comparator. The test above
// cannot: "Easy" and "Medium" sort the same either way.
test("the difficulty menu follows the scale, not the alphabet", () => {
  const entry = (day, difficulty) => ({
    id: `r${day}`,
    date: at(day),
    problemId: "two-sum",
    difficulty,
    language: "python",
    durationMin: 45,
  });
  const model = buildProgressModel([
    entry(1, "Hard"),
    entry(2, "Easy"),
    entry(3, "Medium"),
  ]);
  assert.deepEqual(model.options.difficulty, ["Easy", "Medium", "Hard"]);
});

// "all" is the sentinel the menus send when nothing is selected, and it has to
// mean "no filter" rather than being compared against as a value.
test("the all sentinel and a missing filter both select every attempt", () => {
  const entries = [
    {
      id: "a",
      date: at(1),
      problemId: "two-sum",
      difficulty: "Easy",
      language: "c",
      durationMin: 30,
    },
    {
      id: "b",
      date: at(2),
      problemId: "two-sum",
      difficulty: "Hard",
      language: "python",
      durationMin: 60,
    },
  ];
  assert.equal(buildProgressModel(entries, {}).attempts.length, 2);
  assert.equal(
    buildProgressModel(entries, { difficulty: "all", language: "all" }).attempts
      .length,
    2,
  );
  assert.equal(
    buildProgressModel(entries, { difficulty: null }).attempts.length,
    2,
  );
  assert.equal(
    buildProgressModel(entries, { difficulty: "Easy" }).attempts.length,
    1,
  );
  // A filter naming something nobody attempted empties the panel rather than
  // falling back to showing everything.
  assert.equal(
    buildProgressModel(entries, { difficulty: "Medium" }).attempts.length,
    0,
  );
});

// A body that is not a list is what a failed or half-written fetch produces.
test("a history that is not a list is an empty model, not a throw", () => {
  for (const nonsense of [undefined, null, "entries", 7, {}]) {
    const model = buildProgressModel(nonsense);
    assert.equal(model.total, 0, JSON.stringify(nonsense));
    assert.deepEqual(model.attempts, []);
    assert.deepEqual(model.options.difficulty, []);
  }
});

// The picker reads verdicts as they were saved. Through the sanitized report a
// pass from an older contract bundle lost its decision and an ungraded session
// became NO_HIRE, so the lobby recommended passed problems again and moved a
// candidate down a level for interviews nobody graded.
test("the picker keeps saved verdicts that the progress panel cannot score", () => {
  const bundle3 = {
    bundleVersion: 3,
    livePromptVersion: 1,
    reportPromptVersion: 3,
    reportSchemaVersion: 1,
    rubricVersion: 1,
  };
  const cards = [
    { id: "a", difficulty: "Medium" },
    { id: "b", difficulty: "Medium" },
  ];
  const oldPass = {
    problemId: "a",
    payload: {
      date: "2026-08-01T00:00:00Z",
      report: { decision: "HIRE", interviewContract: bundle3 },
    },
  };
  const entry = pickerEntry(oldPass);
  assert.equal(entry.report.decision, "HIRE");
  assert.equal(entry.at, Date.parse("2026-08-01T00:00:00Z"));
  assert.equal(
    normalizeProgressEntry(oldPass).report.incomplete,
    true,
    "the panel still refuses to score it",
  );
  assert.equal(
    pickProblem(
      cards,
      new Set(["Medium"]),
      [entry],
      () => 0,
      Date.parse("2026-08-01T12:00:00Z"),
    ).picked.id,
    "b",
  );

  const levels = [
    { id: "a", difficulty: "Medium" },
    { id: "b", difficulty: "Medium" },
    { id: "e", difficulty: "Easy" },
  ];
  const ungraded = [{ problemId: "a", report: null }, { problemId: "b" }].map(
    pickerEntry,
  );
  assert.equal(
    suggestDifficulty(levels, ungraded),
    null,
    "ungraded sessions read as failures",
  );
});

test("progress retains whether a verdict was actually stored for export", () => {
  for (const decision of ["HIRE", "NO_HIRE", null, undefined, "MAYBE"]) {
    for (const account of [false, true]) {
      const row = { date: "2026-01-02", report: { decision } };
      const normalized = normalizeProgressEntry(
        account ? { payload: row } : row,
      );
      assert.equal(
        normalized.recordedDecision,
        decision === "HIRE" || decision === "NO_HIRE" ? decision : null,
      );
    }
  }
});

for (const account of [false, true]) {
  test(`retry settings survive ${account ? "account" : "device"} history normalization`, () => {
    const saved = {
      date: "2026-01-01",
      durationMin: 60,
      interviewLoop: "coding_only",
      interviewMode: "whiteboard",
      report: {},
    };
    const attempt = normalizeProgressEntry(
      account ? { payload: saved } : saved,
    );
    assert.equal(attempt.durationMin, 60);
    assert.equal(attempt.interviewLoop, "coding_only");
    assert.equal(attempt.interviewMode, "whiteboard");
    assert.equal(saved.interviewMode, "whiteboard");
  });
}

test("retry mode metadata falls back to the original report and defaults safely", () => {
  const older = normalizeProgressEntry({
    report: { interviewLoop: "coding_only", interviewMode: "whiteboard" },
  });
  assert.equal(older.interviewLoop, "coding_only");
  assert.equal(older.interviewMode, "whiteboard");
  const legacy = normalizeProgressEntry({ report: {} });
  assert.equal(legacy.durationMin, null);
  assert.equal(legacy.interviewLoop, "coding_behavioral");
  assert.equal(legacy.interviewMode, "coding");
  const invalid = normalizeProgressEntry({
    interviewLoop: "invalid",
    interviewMode: "invalid",
    durationMin: "60",
    report: {},
  });
  assert.equal(invalid.durationMin, null);
  assert.equal(invalid.interviewLoop, "coding_behavioral");
  assert.equal(invalid.interviewMode, "coding");
});
test("an entry at the unclear-line cap keeps every marked line", () => {
  const lines = Array.from({ length: 10 }, (_, index) => `Line ${index + 1}.`);
  const attempt = normalizeProgressEntry(
    entry("cap", "2026-01-02T00:00:00Z", 70, { unclearLines: lines }),
  );
  assert.deepEqual(attempt.unclearLines, lines);
});

test("unclearLines is ignored unless it is an array of strings", () => {
  for (const unclearLines of [
    undefined,
    null,
    "Line 1.",
    42,
    { 0: "Line 1." },
    ["Line 1.", 2],
    ["Line 1.", null],
  ]) {
    const attempt = normalizeProgressEntry(
      entry("bad", "2026-01-02T00:00:00Z", 70, { unclearLines }),
    );
    assert.deepEqual(attempt.unclearLines, [], String(unclearLines));
  }
});
test("unclearLines past the cap or too long is bounded on read", () => {
  const lines = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}.`);
  lines[0] = "x".repeat(5000);
  const attempt = normalizeProgressEntry(
    entry("over", "2026-01-02T00:00:00Z", 70, { unclearLines: lines }),
  );
  assert.equal(attempt.unclearLines.length, 10);
  assert.ok(attempt.unclearLines[0].length < 5000);
  assert.deepEqual(attempt.unclearLines.slice(1), lines.slice(1, 10));
});

test("problem summaries count retained attempts across outcomes, languages and modes", () => {
  const attempts = normalizeProgressEntries([
    entry("a", "2026-01-03T00:00:00Z", 70),
    entry("b", "2026-01-01T00:00:00Z", 50, { language: "cpp" }),
    entry("c", "2026-01-03T00:00:00Z", 0, {
      report: { incomplete: true },
      interviewMode: "whiteboard",
    }),
    entry("d", "2026-01-02T00:00:00Z", 90, { problemId: "climbing-stairs" }),
    entry("bad-time", "not a date", 90),
    entry("missing-time", null, 90),
    entry("no-problem", "2026-01-04T00:00:00Z", 90, { problemId: "" }),
  ]);
  const before = structuredClone(attempts);
  assert.deepEqual(
    problemAttemptSummaries(attempts),
    new Map([
      ["two-sum", { count: 3, lastAttemptAt: at(3) }],
      ["climbing-stairs", { count: 1, lastAttemptAt: at(2) }],
    ]),
  );
  assert.deepEqual(attempts, before);
  assert.deepEqual(problemAttemptSummaries([]), new Map());
  assert.equal(
    problemAttemptSummaries([...attempts].reverse()).get("two-sum")
      .lastAttemptAt,
    at(3),
  );
});

test("problem summaries preserve distinct id-less attempts and epoch timestamps", () => {
  const same = { problemId: "same", date: "1970-01-01T00:00:00Z", report: {} };
  const attempts = normalizeProgressEntries([same, { ...same }]);
  assert.deepEqual(problemAttemptSummaries(attempts).get("same"), {
    count: 2,
    lastAttemptAt: 0,
  });
});

test("an attempt carries its final code only as a string", () => {
  const code = "return 42;\n";
  assert.equal(normalizeProgressEntry({ code, report: {} }).code, code);
  assert.equal(normalizeProgressEntry({ code: "", report: {} }).code, "");
  assert.equal(
    normalizeProgressEntry({ payload: { code, report: {} } }).code,
    code,
  );
  for (const stored of [undefined, null, 42, { text: code }, [code]])
    assert.equal(
      normalizeProgressEntry({ code: stored, report: {} }).code,
      null,
    );
});

test("an attempt marks pageMapPending only for unchecked non-blank string problem IDs", () => {
  const retired = { problemId: "retired-problem", report: {} };
  for (const [raw, expected, expectedId] of [
    [{ ...retired, pageMapChecked: true }, null, "retired-problem"],
    [
      { payload: { ...retired, pageMapChecked: true } },
      null,
      "retired-problem",
    ],
    [
      {
        problemId: "retired-problem",
        pageMapChecked: true,
        payload: { report: {} },
      },
      null,
      "retired-problem",
    ],
    ...[undefined, false, "true", 1, null].map((stored) => [
      { ...retired, pageMapChecked: stored },
      "retired-problem",
      "retired-problem",
    ]),
    ...["", "  ", "\t\n"].map((problemId) => [
      { problemId, report: {} },
      null,
      problemId,
    ]),
    ...[undefined, 42, null, ["chargeback-pair-match"], { toString: 0 }].map(
      (problemId) => [{ problemId, report: {} }, null, ""],
    ),
    [
      { problemId: ["chargeback-pair-match"], payload: { report: {} } },
      null,
      "",
    ],
    [{ problemId: { toString: 0 }, payload: { report: {} } }, null, ""],
    ...[undefined, null, ["chargeback-pair-match"], { toString: 0 }].map(
      (payloadProblemId) => [
        {
          problemId: "retired-problem",
          payload: { problemId: payloadProblemId, report: {} },
        },
        "retired-problem",
        "retired-problem",
      ],
    ),
    [
      {
        problemId: "retired-problem",
        payload: { problemId: "", report: {} },
      },
      null,
      "",
    ],
  ]) {
    assert.equal(pendingPageMapProblemId(raw), expected);
    const normalized = normalizeProgressEntry(raw);
    assert.equal(normalized.pageMapPending, expected !== null);
    assert.equal(normalized.problemId, expectedId);
  }
  for (const [payloadProblemId, expectedId] of [
    [undefined, "retired-problem"],
    [null, "retired-problem"],
    [["chargeback-pair-match"], "retired-problem"],
    [{ toString: 0 }, "retired-problem"],
    ["", ""],
  ]) {
    assert.equal(
      pickerEntry({
        problemId: "retired-problem",
        payload: { problemId: payloadProblemId, report: {} },
      }).problemId,
      expectedId,
    );
  }
  const known = (id) => id === "known-problem";
  assert.equal(
    needsPageMap(
      [
        { problemId: "known-problem" },
        { problemId: "retired-problem", pageMapChecked: true },
        { problemId: "  " },
        { problemId: ["unknown-problem"] },
        { problemId: { toString: 0 } },
      ],
      known,
    ),
    false,
  );
  assert.equal(needsPageMap([{ problemId: "unknown-problem" }], known), true);
  assert.equal(
    needsPageMap(
      [
        {
          problemId: "unknown-problem",
          payload: { problemId: ["known-problem"], report: {} },
        },
      ],
      known,
    ),
    true,
  );
});

test("a saved-attempt link parses back to the attempt and revision it names", () => {
  const attemptId = "a b&revision=9#x/\u00e9";
  const fragment = savedAttemptFragment(attemptId, 4);
  assert.deepEqual(new URLSearchParams(fragment.slice(1)).getAll("revision"), [
    "4",
  ]);
  assert.deepEqual(parseHistoryDestination(fragment), {
    attemptId,
    expectedRevision: 4,
  });
  assert.deepEqual(parseHistoryDestination("#attempt=saved-0"), {
    attemptId: "saved-0",
    expectedRevision: 0,
  });
  assert.deepEqual(parseHistoryDestination("#attempt-history-title"), {
    heading: true,
  });
  assert.equal(parseHistoryDestination("#attempt="), null);
  assert.equal(parseHistoryDestination(""), null);
});
