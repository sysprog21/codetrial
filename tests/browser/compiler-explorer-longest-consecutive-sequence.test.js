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

// Distinct values in order; a run grows on steps up to `reach`, and a longer
// step restarts it unless `restart` is false. `first` answers one value.
const scan =
  ({ reach = 1, restart = true, first = 1 } = {}) =>
  (nums) => {
    if (nums.length === 0) return 0;
    const values = sortedDistinct(nums);
    let [best, run] = [first, 1];
    for (let i = 1; i < values.length; i++) {
      if (values[i] - values[i - 1] <= reach) run += 1;
      else if (restart) run = 1;
      best = Math.max(best, run);
    }
    return best;
  };

// Distinct values in order, answered by their count when at most `few`. The
// best starts at `first` and changes only when a step of one makes the run
// longer than `over`, to the greater of the two, or the run if not `greater`.
const steps =
  ({ few = 1, first = 1, greater = true, over = 1 } = {}) =>
  (nums) => {
    const values = sortedDistinct(nums);
    if (values.length <= few) return values.length;
    let [best, run] = [first, 1];
    for (let i = 1; i < values.length; i++) {
      if (values[i] - values[i - 1] !== 1) run = 1;
      else if (++run > over) best = greater ? Math.max(best, run) : run;
    }
    return best;
  };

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

// The sorted list with repeats left in: a step of zero keeps the run without
// counting, `back` 1 reads the pair before but the first step always counts.
const repeats =
  ({ back = 0 } = {}) =>
  (nums) => {
    const values = sorted(nums);
    let [best, run] = [0, 0];
    for (let i = 0; i < values.length; i++) {
      if (i === 0 || values[i] - values[i - 1] > 1) run = 1;
      else if (i <= back || values[i - back] !== values[i - 1 - back]) run += 1;
      best = Math.max(best, run);
    }
    return best;
  };

const empty = "empty array";
const apart = "two runs one apart";
const single = "single value";
const repeated = "joining and last values repeated";
const same = "one value repeated";
const isolated = "no two values consecutive";
const three = "three values none consecutive";
const pair = "two consecutive values";

test("longest consecutive sequence cases reject the listed wrong counts", () => {
  for (const [name, solve, labels] of [
    ["run start tested two below", starts({ far: 2 }), [apart]],
    ["zero answered before a second value", scan({ first: 0 }), [single, same]],
    [
      "zero answered behind a guard for a short list",
      (nums) => (nums.length < 2 ? nums.length : scan({ first: 0 })(nums)),
      [same],
    ],
    ["zero kept until a step of one", steps({ first: 0 }), [isolated, three]],
    ["two distinct values taken as a run", steps({ few: 2 }), [isolated]],
    [
      "one answered for exactly two distinct values",
      (nums) => (new Set(nums).size === 2 ? 1 : starts()(nums)),
      [pair],
    ],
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
    ["repeat checked one pair back", repeats({ back: 1 }), [repeated, same]],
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
    scan: scan(),
    repeats: repeats(),
    starts: starts(),
    ends: ends(),
  };
  for (const [name, solve] of Object.entries(sound)) {
    assertSolves(problem, solve, (label) => `${name} must pass "${label}"`);
  }
});
