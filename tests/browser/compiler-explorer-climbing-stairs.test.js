import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "climbing-stairs";
const maximum = "maximum destination";

function countPlans(n, counts) {
  counts[0] = counts[1] = 1;
  for (let i = 2; i <= n; i++) {
    counts[i] = counts[i - 1] + counts[i - 2];
  }
  return counts[n] ?? 0;
}

test("climbing-stairs checks the maximum destination", () => {
  const row = pinnedCase(problem, maximum);
  assert.deepEqual(row.input, [45]);
  assert.equal(row.expected, 1836311903);
});

test("climbing-stairs rejects 16-bit counts only at the maximum", () => {
  const narrow = (n) => countPlans(n, new Uint16Array(46));
  assert.deepEqual(rejectingLabels(problem, narrow), [maximum]);
});

test("climbing-stairs rejects a table missing slot 45 only at the maximum", () => {
  const short = (n) => countPlans(n, new Int32Array(45));
  assert.deepEqual(rejectingLabels(problem, short), [maximum]);
});

test("climbing-stairs accepts 32-bit counts for all 46 slots", () => {
  const control = (n) => countPlans(n, new Int32Array(46));
  assertSolves(problem, control, (label) => `control failed on ${label}`);
});
