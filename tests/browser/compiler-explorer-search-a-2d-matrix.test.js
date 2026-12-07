import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  assertRejects,
  judges,
  pinnedCase,
} from "./compiler-explorer-fixture.js";
import { jsWorkerSource, runnerSpec } from "./source.js";

const problem = "search-a-2d-matrix";
const judge = judges[problem];
const worker = jsWorkerSource();

function runJavaScriptCandidate(source) {
  let response;
  const self = {
    postMessage(message) {
      response = message;
    },
  };
  runInNewContext(source + worker, { self, performance });
  self.onmessage({
    data: {
      spec: runnerSpec(judge),
      name: judge.entry,
    },
  });
  return response.results;
}

test("search-a-2d-matrix cases reject row-selection shortcuts", () => {
  const firstRowOnly = (matrix, target) => matrix[0].includes(target);
  const firstValueBoundarySlip = (matrix, target) => {
    let lo = 0;
    let hi = matrix.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (matrix[mid][0] < target) lo = mid;
      else hi = mid - 1;
    }
    return matrix[lo].includes(target);
  };
  const firstAndLastRows = (matrix, target) =>
    matrix[0].includes(target) || matrix.at(-1).includes(target);
  const firstRowOrFirstColumn = (matrix, target) =>
    matrix[0].includes(target) || matrix.some((row) => row[0] === target);
  const rowEndBoundarySlip = (matrix, target) => {
    let lo = 0;
    let hi = matrix.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (matrix[mid].at(-1) <= target) lo = mid + 1;
      else hi = mid;
    }
    return matrix[lo].includes(target);
  };
  assertRejects(
    problem,
    "target in a later row",
    firstRowOnly,
    '"target in a later row" must reject looking only at the first row',
  );
  assertRejects(
    problem,
    "target in a later row",
    firstValueBoundarySlip,
    '"target in a later row" must reject a strict first-value row search',
  );
  for (const [name, shortcut] of [
    ["first and last rows", firstAndLastRows],
    ["first row or first column", firstRowOrFirstColumn],
    ["a row-end boundary slip", rowEndBoundarySlip],
  ]) {
    const failed = judge.cases
      .filter((row) => shortcut(...row.input) !== row.expected)
      .map((row) => row.label);
    assert.deepEqual(failed, ["middle row last value"], name);
  }
});

test("the runner rejects a row search that advances past the matrix", () => {
  const row = pinnedCase(problem, "above maximum value");
  const index = judge.cases.indexOf(row);
  const results = runJavaScriptCandidate(`
self.__codetrialEntry = (matrix, target) => {
  let lo = 0;
  let hi = matrix.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (matrix[mid][matrix[mid].length - 1] < target) lo = mid + 1;
    else hi = mid;
  }
  return matrix[lo].includes(target);
};
`);
  assert.equal(results.length, judge.cases.length);
  assert.ok(results[index]?.error);
});
