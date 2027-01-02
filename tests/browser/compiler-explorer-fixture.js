// Shared by the compiler-explorer-*.test.js suites. One problem's judge checks
// live in compiler-explorer-<problem-id>.test.js, so a pull request that
// hardens one judge edits one file and a new problem adds a file instead of
// appending to a shared one. What serves more than one suite (the judges, the
// pinned-case helpers) is here; a helper only one problem uses stays beside it.
// The toolchain runs are in compiler-explorer-toolchain-*.test.js, with their
// skip conditions in compiler-explorer-toolchain.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkAnswer } from "../../web/lib.js";
import { runJsWorker } from "./source.js";

// The per-problem files the browser fetches, not the bank they are generated
// from: the generator puts each variant's entry-point name in place of the
// published one, and a harness is built against what the candidate's starter
// code defines. The files are named by page; these tests speak in ids, which
// the generated map translates.
export const webFile = (path) => new URL(`../../web/${path}`, import.meta.url);

export const pageMap = JSON.parse(
  readFileSync(webFile("problem-pages.json"), "utf8"),
);

export const judges = Object.fromEntries(
  Object.entries(pageMap).map(([id, { page }]) => [
    id,
    JSON.parse(readFileSync(webFile(`judges/${page}.json`), "utf8")),
  ]),
);

/// Runs `source` in the JavaScript worker on one input of `problem`'s judge
/// and returns that run's `{ actual, error }`.
export const runJsWorkerCase = (problem, source, input) =>
  runJsWorker(source, { ...judges[problem], cases: [{ input }] })[0];

/// Source that installs `body` as the candidate entry `signature`, such as
/// `isMirrorBalanced(root)`, for `typedInWorker` and `rejectingLabelsInWorker`.
export const entrySource = (signature, body) =>
  `self.__codetrialEntry = function ${signature} { ${body} };`;

/// Run a solver that returns a `type` on the worker's decoded arguments. A
/// worker error or a result of another type must fail the test, not count as a
/// rejected case.
export const typedInWorker =
  (problem, params, body, type) =>
  (...input) => {
    const { actual, error } = runJsWorkerCase(
      problem,
      entrySource(`(${params})`, body),
      input,
    );
    assert.equal(error, undefined);
    assert.equal(typeof actual, type);
    return actual;
  };

/// `typedInWorker` for a solver that answers true or false.
export const booleanInWorker = (problem, params, body) =>
  typedInWorker(problem, params, body, "boolean");

/// The built-in case `label` of `problem`, which a test pinning a wrong
/// solution to it must still find, so dropping the case fails by its name.
export const pinnedCase = (problem, label) => {
  const row = judges[problem].cases.find((item) => item.label === label);
  assert.ok(row, `the built-in cases must keep "${label}"`);
  return row;
};

// Whether the judge rejects `solve` on the case `row`, run on a copy of its
// input.
const rejects = (judge, row, solve) =>
  !checkAnswer(judge, row, solve(...structuredClone(row.input)));

/// Asserts that the judge rejects `run` on the built-in case `label`. Only
/// that case is run: a wrong solution may throw on the others.
export const assertRejects = (problem, label, run, message) => {
  assert.ok(rejects(judges[problem], pinnedCase(problem, label), run), message);
};

/// Asserts that the judge rejects `run` on at least one built-in case of
/// `problem`, for a wrong solution that no one case is meant to pin.
export const assertRejectsSome = (problem, run, message) => {
  const judge = judges[problem];
  assert.ok(
    judge.cases.some((row) => rejects(judge, row, run)),
    message,
  );
};

/// Uses the named case when `label` is given, otherwise any rejecting case.
export const assertRejectsPinned = (problem, label, run, message) =>
  label === undefined
    ? assertRejectsSome(problem, run, message)
    : assertRejects(problem, label, run, message);

/// The labels of every built-in case of `problem` that rejects `solve`, in
/// case order, for a test that asks which cases a wrong solution depends on:
/// a solution only one case rejects is what the judge accepts again without
/// that case. `solve` must return on every case.
export const rejectingLabels = (problem, solve) => {
  const judge = judges[problem];
  return judge.cases
    .filter((row) => rejects(judge, row, solve))
    .map((row) => row.label);
};

// `typeof` with null and arrays told apart from other objects.
const shape = (value) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/// `rejectingLabels` for a solution that must run in the JavaScript worker,
/// where each case's input is built into the structure a candidate receives
/// (a tree, a list) and the worker checks what it returns. `source` defines
/// the solution and sets `self.__codetrialEntry`; one worker call runs every
/// case. A case whose run raises an error in `errors` counts as rejecting
/// it, and any other error, or a result of another shape than the expected
/// one (null, an array, or another `typeof`), fails the test, since it
/// means the solution is broken rather than that the case catches it.
export const rejectingLabelsInWorker = (
  problem,
  source,
  { errors = [] } = {},
) => {
  const judge = judges[problem];
  const results = runJsWorker(source, judge);
  assert.equal(results?.length, judge.cases.length);
  return judge.cases.flatMap((row, index) => {
    const { actual, error } = results[index];
    if (error === undefined) {
      assert.equal(
        shape(actual),
        shape(row.expected),
        `"${row.label}" returned ${JSON.stringify(actual)}`,
      );
      return checkAnswer(judge, row, actual) ? [] : [row.label];
    }
    assert.ok(errors.includes(error), `"${row.label}" raised ${error}`);
    return [row.label];
  });
};

/// Asserts that the judge accepts `solve` on every built-in case of `problem`.
export const assertSolves = (problem, solve, message) => {
  const judge = judges[problem];
  for (const row of judge.cases) {
    assert.ok(
      checkAnswer(judge, row, solve(...structuredClone(row.input))),
      message(row.label),
    );
  }
};

/// Count different positions in two equal-length names or gene sequences.
export const mismatches = (a, b) =>
  [...a].filter((letter, i) => letter !== b[i]).length;

/// Whether two equal-length names or gene sequences differ in exactly one place.
export const oneEditApart = (a, b) => mismatches(a, b) === 1;

/// The row-major key that gives each cell of a grid its own number.
export const cellKey = (r, c, rows, cols) => r * cols + c;
/// A wrong row-major key: its stride is the row count, so cells can share it.
export const rowCountKey = (r, c, rows) => r * rows + c;
/// Whether a cell lies on the outer edge of a grid.
export const onEdge = (r, c, rows, cols) =>
  r === 0 || c === 0 || r === rows - 1 || c === cols - 1;

/// The four moves to a neighbouring tile of a grid, as [row, column] offsets,
/// and the four diagonal ones, for the grid judges' searches.
export const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
export const corners = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/// Every order of `steps`, for a wrong search whose result depends on which
/// move it tries first: a case meant to reject it must do so in each order.
export const orders = (steps) =>
  steps.length < 2
    ? [steps]
    : steps.flatMap((step, at) =>
        orders(steps.filter((_, other) => other !== at)).map((rest) => [
          step,
          ...rest,
        ]),
      );
