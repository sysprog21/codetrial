import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "contains-duplicate-ii";

function pairSearch(nums, k) {
  return nums.some((value, i) => nums.slice(i + 1, i + k + 1).includes(value));
}

function latestIndex(nums, k) {
  const last = new Map();
  return nums.some((value, i) => {
    if (last.has(value) && i - last.get(value) <= k) return true;
    last.set(value, i);
    return false;
  });
}

function exactDistance(nums, k) {
  return k > 0 && nums.some((value, i) => value === nums[i + k]);
}

test("nearby duplicates distinguish a distance limit from an exact gap", () => {
  const closer = "repeat closer than k";
  const beyond = "k beyond the array";
  assert.deepEqual(rejectingLabels(problem, exactDistance), [closer, beyond]);
  // Clamping makes the two-element oversized case pass by accident.
  const clamped = (nums, k) =>
    exactDistance(nums, Math.min(k, nums.length - 1));
  assert.deepEqual(rejectingLabels(problem, clamped), [closer]);
  const oversized = (nums, k) => k < nums.length && pairSearch(nums, k);
  assert.deepEqual(rejectingLabels(problem, oversized), [beyond]);
});

test("nearby duplicates must match in sign as well as magnitude", () => {
  const absolute = (nums, k) => pairSearch(nums.map(Math.abs), k);
  assert.deepEqual(rejectingLabels(problem, absolute), [
    "opposite values are distinct",
  ]);
});

test("nearby duplicates accept pair search and a latest-index map", () => {
  for (const solve of [pairSearch, latestIndex])
    assertSolves(problem, solve, (label) => `${solve.name} failed "${label}"`);
});
