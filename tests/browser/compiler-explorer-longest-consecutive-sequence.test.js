import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "longest-consecutive-sequence";

const sorted = (nums) => [...nums].sort((a, b) => a - b);
const sortedDistinct = (nums) => sorted(new Set(nums));

// Counts up from each value lacking a predecessor; `up` -1 counts down from
// each run end, and `far` 2 looks two away for that neighbour. A lookup never
// finds `lost`, as when it marks an empty slot or is read for truth as a key.
const starts =
  ({ up = 1, far = 1, lost } = {}) =>
  (nums) => {
    const seen = new Set(nums);
    const has = (value) => value !== lost && seen.has(value);
    let best = 0;
    for (const value of seen) {
      if (has(value - up * far)) continue;
      let length = 1;
      while (has(value + up * length)) length += 1;
      best = Math.max(best, length);
    }
    return best;
  };

// One pass keeping each run's length at its two ends. A joining value sits at
// neither end, so unless `record` stores it too, its repeat rejoins the runs.
const ends =
  ({ record = true } = {}) =>
  (nums) => {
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

const empty = "empty array";
const apart = "two runs one apart";
const single = "single value";
const repeated = "joining and last values repeated";

test("longest consecutive sequence cases reject the listed wrong counts", () => {
  for (const [name, solve, labels] of [
    ["run start tested two below", starts({ far: 2 }), [apart]],
    ["empty list answered one", (nums) => starts()(nums) || 1, [empty]],
    [
      "short list taken as empty",
      (nums) => (nums.length < 2 ? 0 : starts()(nums)),
      [single],
    ],
    ["joining value left unrecorded", ends({ record: false }), [repeated]],
    [
      "joining value left unrecorded, adjacent repeats dropped",
      (nums) =>
        ends({ record: false })(nums.filter((v, i) => v !== nums[i - 1])),
      [repeated],
    ],
    [
      "joining value left unrecorded, list walked from its end",
      (nums) => ends({ record: false })([...nums].reverse()),
      [repeated],
    ],
    [
      "joining value left unrecorded, first value moved to the end",
      (nums) =>
        ends({ record: false })([...nums.slice(1), ...nums.slice(0, 1)]),
      [repeated],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  }
});

test("longest consecutive sequence cases stay out of reach of a guard", () => {
  const input = (label) => pinnedCase(problem, label).input[0];
  for (const label of [repeated]) {
    const values = sortedDistinct(input(label));
    const span = values.at(-1) - values[0] + 1;
    assert.notEqual(span, values.length, `"${label}" must not be one run`);
  }
});

test("longest consecutive sequence cases accept the listed solutions", () => {
  const sound = {
    starts: starts(),
    ends: ends(),
  };
  for (const [name, solve] of Object.entries(sound)) {
    assertSolves(problem, solve, (label) => `${name} must pass "${label}"`);
  }
});
