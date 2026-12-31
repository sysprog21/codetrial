import assert from "node:assert/strict";
import { test } from "node:test";
import { judges, rejectingLabels } from "./compiler-explorer-fixture.js";

const search =
  (goRight) =>
  (levels, lo = 0, hi = levels.length - 1) => {
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (goRight(levels, mid, hi)) lo = mid + 1;
      else hi = mid;
    }
    return levels[lo];
  };

const binarySearchRight = search((levels, mid, hi) => levels[mid] > levels[hi]);
const compareFirst = search((levels, mid) => levels[mid] > levels[0]);

// Binary search comparing against levels[0] with strict `>` fails when mid
// reaches index 0 on a two-element wrap or when the minimum sits at index 1.
const compareFirstStrict = (levels) =>
  levels[0] <= levels.at(-1) ? levels[0] : compareFirst(levels);

// Skipping both endpoints after an unrotated check misses a tail minimum once
// the array has at least three entries.
const innerBoundsOnly = (levels) =>
  levels[0] <= levels.at(-1)
    ? levels[0]
    : compareFirst(levels, 1, levels.length - 2);

// Scanning without the final element passes whenever the minimum is earlier.
const skipLastElement = (levels) => {
  let best = levels[0];
  for (let i = 1; i < levels.length - 1; i++) {
    if (levels[i] < best) best = levels[i];
  }
  return best;
};

const linearMin = (levels) => Math.min(...levels);

// Guarding a tail-skipping scan for lengths up to 2 still fails when a longer
// wrap places the minimum at the last index.
const skipLastGuarded = (levels) =>
  levels.length <= 2 ? linearMin(levels) : skipLastElement(levels);

// Starting the search from the midpoint misses minimums in the left half.
const checkRightHalfOnly = (levels) => {
  if (levels[0] <= levels[levels.length - 1]) return levels[0];
  return binarySearchRight(levels, (levels.length - 1) >> 1);
};

// Testing only levels[mid] > levels[mid + 1] with strict levels[mid] > levels[0]
// falls back to levels[0] when mid already sits on the minimum.
const oneSidedInflection = (levels) => {
  if (levels[0] <= levels.at(-1)) return levels[0];
  let lo = 0;
  let hi = levels.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (levels[mid] > levels[mid + 1]) return levels[mid + 1];
    if (levels[mid] > levels[0]) lo = mid + 1;
    else hi = mid - 1;
  }
  return levels[0];
};

// Checking only neighbors of mid and always moving left passes [2, 3, 1]
// because the first midpoint sits next to the drop, but fails [2, 3, 4, 1].
const neverRight = (levels) => {
  let lo = 0;
  let hi = levels.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (levels[mid] > levels[mid + 1]) return levels[mid + 1];
    if (levels[mid - 1] > levels[mid]) return levels[mid];
    hi = mid;
  }
  return levels[lo];
};

const secondAndLast = "minimum at second and last index";
const leftHalf = "minimum in left half";
const fourEntryLast = "four-entry wrap with minimum last";
const fiveEntryMid = "five-entry wrap with minimum at midpoint";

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
      fourEntryLast,
      fiveEntryMid,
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
  [
    "Scan skipping last element",
    skipLastElement,
    [secondAndLast, fourEntryLast],
  ],
  ["Search starting at midpoint", checkRightHalfOnly, [leftHalf]],
  [
    "Inner-bound search skipping both endpoints",
    innerBoundsOnly,
    [fourEntryLast],
  ],
  ["Guarded scan skipping last element", skipLastGuarded, [fourEntryLast]],
  ["One-sided inflection check", oneSidedInflection, [fiveEntryMid]],
  ["Drop check that never moves right", neverRight, [fourEntryLast]],
]) {
  test(`rotated minimum: ${name}`, () => {
    assert.deepEqual(
      rejectingLabels("find-minimum-in-rotated-sorted-array", solve),
      labels,
      `the cases that reject "${name}"`,
    );
  });
}
