import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

// The judge reads the first argument after the function returns.
const inPlace = (rotate) => (nums, k) => {
  rotate(nums, k);
  return nums;
};

const problem = "rotate-array";
const oneTurn = "shift three elements right by three";

test("rotate-array keeps zero-valued items", () => {
  const stopAtZero = (nums, k) => {
    const tail = nums.splice(nums.length - (k % nums.length));
    let item;
    while ((item = tail.pop())) nums.unshift(item);
  };
  const skipZero = (nums, k) => {
    const original = nums.slice();
    for (let i = 0; i < original.length; i++) {
      if (original[i]) nums[(i + k) % nums.length] = original[i];
    }
  };
  for (const [name, rotate] of [
    ["a pop loop that stops at zero", stopAtZero],
    ["a write loop that skips zero", skipZero],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, inPlace(rotate)),
      ["shift a zero item right by one"],
      `the zero-valued item must reject ${name}`,
    );
  }
});

test("rotate-array handles multiple turns and repeated values", () => {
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
    [
      "shift three elements right by five",
      "shift three elements right by six",
      oneTurn,
    ],
    "fixing the shift at one after wraparound must fail on shifts of three, five and six",
  );
  assert.deepEqual(
    rejectingLabels(problem, inPlace(stepAtLeastOnce)),
    ["shift three elements right by six", oneTurn],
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

test("rotate-array exposes a stalled block swap when k equals the length", () => {
  const stalled = pinnedCase(problem, oneTurn);
  const blockSwap = (nums, k) => {
    const n = nums.length;
    if (k > n) k %= n;
    if (k === 0) return;

    const swap = (a, b, size) => {
      for (let offset = 0; offset < size; offset++) {
        [nums[a + offset], nums[b + offset]] = [
          nums[b + offset],
          nums[a + offset],
        ];
      }
    };
    const d = n - k;
    let i = d;
    let j = n - d;
    // Each nonempty swap decreases i + j, initially n.
    let steps = 0;
    while (i !== j) {
      if (++steps > n) throw new Error("block swap did not converge");
      if (i > j) {
        swap(d - i, d, j);
        i -= j;
      } else {
        swap(d - i, d + j - i, i);
        j -= i;
      }
    }
    swap(d - i, d, i);
  };

  for (const row of judges[problem].cases) {
    const [nums, k] = structuredClone(row.input);
    if (row === stalled) {
      assert.throws(() => blockSwap(nums, k), /block swap did not converge/);
    } else {
      blockSwap(nums, k);
      assert.deepEqual(nums, row.expected, row.label);
    }
  }
});
