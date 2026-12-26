import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "longest-consecutive-sequence";

// The distinct values in order, counting a run while each step is at most
// `reach`. A step past it starts the count again unless `restart` is false,
// and `first` is the answer when no second value is ever read.
const scan =
  ({ reach = 1, restart = true, first = 1 } = {}) =>
  (nums) => {
    if (nums.length === 0) return 0;
    const values = [...new Set(nums)].sort((a, b) => a - b);
    let [best, run] = [first, 1];
    for (let i = 1; i < values.length; i++) {
      if (values[i] - values[i - 1] <= reach) run += 1;
      else if (restart) run = 1;
      best = Math.max(best, run);
    }
    return best;
  };

// Counts upward from each value whose predecessor is absent.
const starts = (nums) => {
  const seen = new Set(nums);
  let best = 0;
  for (const value of seen) {
    if (seen.has(value - 1)) continue;
    let length = 1;
    while (seen.has(value + length)) length += 1;
    best = Math.max(best, length);
  }
  return best;
};

// Every value with its successor present, plus one: right for one run only.
const pairs = (nums) => {
  const seen = new Set(nums);
  const steps = [...seen].filter((value) => seen.has(value + 1)).length;
  return seen.size === 0 ? 0 : steps + 1;
};

// One pass that keeps each run's length at its two ends. A value that joins
// two runs is at neither end, so it must be recorded too or its repeat joins
// them again; `record` false leaves it out.
const ends = (record) => (nums) => {
  const size = new Map();
  let best = 0;
  for (const value of nums) {
    if (size.has(value)) continue;
    const left = size.get(value - 1) ?? 0;
    const right = size.get(value + 1) ?? 0;
    const total = left + right + 1;
    if (record) size.set(value, total);
    size.set(value - left, total);
    size.set(value + right, total);
    best = Math.max(best, total);
  }
  return best;
};

// The sorted list with its repeats left in: a step of zero keeps the run and
// does not count. `back` 1 reads the pair before the one it is at.
const repeats =
  (back = 0) =>
  (nums) => {
    const values = [...nums].sort((a, b) => a - b);
    let [best, run] = [0, 0];
    for (let i = 0; i < values.length; i++) {
      if (i === 0 || values[i] - values[i - 1] > 1) run = 1;
      else if (values[i - back] !== values[i - 1 - back]) run += 1;
      best = Math.max(best, run);
    }
    return best;
  };

test("longest consecutive sequence rejects counts that join runs or miss one value", () => {
  const apart = "two runs one apart";
  const single = "single value";
  const repeated = "joining and last values repeated";
  const same = "one value repeated";
  for (const [name, solve, labels] of [
    ["count kept across a gap", scan({ restart: false }), [apart]],
    ["adjacent pairs plus one", pairs, [apart]],
    ["one missing value stepped over", scan({ reach: 2 }), [apart]],
    [
      "answer of zero before a second value",
      scan({ first: 0 }),
      [single, same],
    ],
    [
      "short list taken as empty",
      (nums) => (nums.length < 2 ? 0 : starts(nums)),
      [single],
    ],
    ["joining value left unrecorded", ends(false), [repeated]],
    ["repeat checked one pair back", repeats(1), [repeated, same]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  }
});

test("longest consecutive sequence accepts two sorts, run starts and run ends", () => {
  for (const solve of [scan(), repeats(), starts, ends(true)]) {
    assertSolves(problem, solve, (label) => `must pass "${label}"`);
  }
});
