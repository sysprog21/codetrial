import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

// The judge reads the first argument after the function returns.
const inPlace = (rotate) => (nums, k) => {
  rotate(nums, k);
  return nums;
};

test("rotate-array handles multiple turns and repeated values", () => {
  const problem = "rotate-array";
  assert.equal(judges[problem].outputParam, 0);

  const rotateWith = (reduce) => (nums, k) => {
    const shift = k >= nums.length ? reduce(k, nums.length) : k;
    if (shift === 0) return;
    const rotated = nums.slice(-shift).concat(nums.slice(0, -shift));
    for (let i = 0; i < nums.length; i++) nums[i] = rotated[i];
  };
  const subtractOneTurn = rotateWith((k, length) => k - length);
  const fixedOne = rotateWith(() => 1);
  const stepAtLeastOnce = (nums, k) => {
    if (!k) return;
    k %= nums.length;
    do nums.unshift(nums.pop());
    while (--k > 0);
  };
  const stopAtSameValue = (nums, k) => {
    const n = nums.length;
    for (let start = 0, moved = 0; moved < n; start++) {
      const first = nums[start];
      let at = start;
      let carried = first;
      do {
        const next = (at + k) % n;
        [nums[next], carried] = [carried, nums[next]];
        at = next;
        moved++;
      } while (carried !== first);
    }
  };
  const byIndex = (nums, k) => {
    const original = nums.slice();
    for (let i = 0; i < nums.length; i++) {
      nums[(i + k) % nums.length] = original[i];
    }
  };
  const stepByStep = (nums, k) => {
    for (let i = 0; i < k; i++) nums.unshift(nums.pop());
  };

  const reversal = (nums, k) => {
    const reverse = (lo, hi) => {
      while (lo < hi) {
        [nums[lo], nums[hi]] = [nums[hi], nums[lo]];
        lo++;
        hi--;
      }
    };
    const shift = k % nums.length;
    reverse(0, nums.length - 1);
    reverse(0, shift - 1);
    reverse(shift, nums.length - 1);
  };

  assert.deepEqual(
    rejectingLabels(problem, inPlace(subtractOneTurn)),
    ["shift three elements right by seven"],
    "subtracting one full turn must fail only on the seven-step shift",
  );
  assert.deepEqual(
    rejectingLabels(problem, inPlace(fixedOne)),
    ["shift three elements right by five", "shift three elements right by six"],
    "fixing the shift at one after wraparound must fail on five and six steps",
  );
  assert.deepEqual(
    rejectingLabels(problem, inPlace(stepAtLeastOnce)),
    ["shift three elements right by six"],
    "a positive whole number of turns must leave the array unchanged",
  );
  assert.deepEqual(
    rejectingLabels(problem, inPlace(stopAtSameValue)),
    ["shift repeated values right by one"],
    "equal values at different indices must not end a cycle early",
  );
  for (const [name, rotate] of [
    ["modular indices", byIndex],
    ["single steps", stepByStep],
    ["three reversals", reversal],
  ]) {
    assertSolves(
      problem,
      inPlace(rotate),
      (label) => `rotation by ${name} must pass "${label}"`,
    );
  }
});
