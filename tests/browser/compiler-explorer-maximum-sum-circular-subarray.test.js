import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRejects,
  assertSolves,
  pinnedCase,
} from "./compiler-explorer-fixture.js";

const problem = "maximum-sum-circular-subarray";

function extrema(nums) {
  let hi = 0;
  let lo = 0;
  let best = -Infinity;
  let worst = Infinity;
  let total = 0;
  for (const x of nums) {
    hi = Math.max(x, hi + x);
    lo = Math.min(x, lo + x);
    best = Math.max(best, hi);
    worst = Math.min(worst, lo);
    total += x;
  }
  return { best, worst, total };
}

function skipNegativeTotal(nums) {
  const { best, worst, total } = extrema(nums);
  return total < 0 ? best : Math.max(best, total - worst);
}

function excludeFullRuns(nums) {
  if (nums.length === 1) return nums[0];
  let best = -Infinity;
  for (let start = 0; start < nums.length; start++) {
    let sum = 0;
    for (let offset = 0; offset < nums.length - 1; offset++) {
      sum += nums[(start + offset) % nums.length];
      best = Math.max(best, sum);
    }
  }
  return best;
}

test("orbital energy window rejects skipping wraparound on a negative total", () => {
  const label = "net energy loss";
  assertRejects(
    problem,
    label,
    skipNegativeTotal,
    `"${label}" must reject the shortcut`,
  );
  const witness = pinnedCase(problem, label);
  assert.deepEqual(witness.input, [[2, -5, 2]]);
  assert.equal(witness.expected, 4);
});

test("orbital energy window rejects excluding full runs", () => {
  const label = "whole orbit is best";
  assertRejects(
    problem,
    label,
    excludeFullRuns,
    `"${label}" must reject excluding full runs`,
  );
  const witness = pinnedCase(problem, label);
  assert.deepEqual(witness.input, [[2, 3]]);
  assert.equal(witness.expected, 5);
});

test("orbital energy window accepts the best run on every case", () => {
  const solve = (nums) => {
    const { best, worst, total } = extrema(nums);
    return best < 0 ? best : Math.max(best, total - worst);
  };
  assertSolves(problem, solve, (label) => `${label} must accept the best run`);
});
