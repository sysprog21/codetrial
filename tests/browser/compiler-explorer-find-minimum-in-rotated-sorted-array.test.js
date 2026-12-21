import assert from "node:assert/strict";
import { test } from "node:test";
import { judges, rejectingLabels } from "./compiler-explorer-fixture.js";

// Binary search comparing against levels[0] with strict `>` fails when mid
// reaches index 0 on a two-element wrap or when the minimum sits at index 1.
const compareFirstStrict = (levels) => {
  if (levels[0] <= levels[levels.length - 1]) return levels[0];
  let lo = 0;
  let hi = levels.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (levels[mid] > levels[0]) lo = mid + 1;
    else hi = mid;
  }
  return levels[lo];
};

// Scanning without the final element passes whenever the minimum is earlier.
const skipLastElement = (levels) => {
  if (levels.length === 1) return levels[0];
  let best = levels[0];
  for (let i = 1; i < levels.length - 1; i++) {
    if (levels[i] < best) best = levels[i];
  }
  return best;
};

const binarySearchRight = (levels, lo = 0) => {
  let hi = levels.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (levels[mid] > levels[hi]) lo = mid + 1;
    else hi = mid;
  }
  return levels[lo];
};

// Starting the search from the midpoint misses minimums in the left half.
const checkRightHalfOnly = (levels) => {
  if (levels[0] <= levels[levels.length - 1]) return levels[0];
  return binarySearchRight(levels, (levels.length - 1) >> 1);
};

const linearMin = (levels) => Math.min(...levels);

const secondAndLast = "minimum at second and last index";
const leftHalf = "minimum in left half";

test("rotated minimum appends cases without moving the existing examples", () => {
  assert.deepEqual(
    judges["find-minimum-in-rotated-sorted-array"].cases.map(
      ({ label }) => label,
    ),
    [
      "wraps in middle",
      "wraps with zero",
      "not wrapped",
      "single value",
      "minimum near end",
      secondAndLast,
      leftHalf,
    ],
  );
});

for (const [name, solve, labels] of [
  ["Control: binary search against right", binarySearchRight, []],
  ["Control: linear minimum", linearMin, []],
  [
    "Strict > against first element",
    compareFirstStrict,
    [secondAndLast, leftHalf],
  ],
  ["Scan skipping last element", skipLastElement, [secondAndLast]],
  ["Search starting at midpoint", checkRightHalfOnly, [leftHalf]],
]) {
  test(`rotated minimum: ${name}`, () => {
    assert.deepEqual(
      rejectingLabels("find-minimum-in-rotated-sorted-array", solve),
      labels,
      `the cases that reject "${name}"`,
    );
  });
}
