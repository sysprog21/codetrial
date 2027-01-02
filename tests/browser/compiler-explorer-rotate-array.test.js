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
const tailZero = "shift a zero item right by one";
const fourItems = "shift four items with a zero right by two";
const twoZeros = "shift five items with two zeros right by two";
const oneTurn = "shift three elements right by three";

const cycle = (skipZero) => (nums, k) => {
  const n = nums.length;
  let cycles = n;
  let step = k;
  while (step) [cycles, step] = [step, cycles % step];
  for (let start = 0; start < cycles; start++) {
    if (skipZero && nums[start] === 0) continue;
    let i = start;
    let carry = nums[i];
    do {
      i = (i + k) % n;
      [nums[i], carry] = [carry, nums[i]];
    } while (i !== start);
  }
};

const reversal = (stopAtZero) => (nums, k) => {
  k %= nums.length;
  nums.reverse();
  for (let [lo, hi] of [
    [0, k - 1],
    [k, nums.length - 1],
  ]) {
    while (lo < hi) {
      if (stopAtZero && (!nums[lo] || !nums[hi])) break;
      [nums[lo], nums[hi]] = [nums[hi], nums[lo]];
      lo++;
      hi--;
    }
  }
};

const stopAtZero = (nums, k) => {
  const tail = nums.splice(nums.length - (k % nums.length));
  let item;
  while ((item = tail.pop())) nums.unshift(item);
};
const stopAtHeadZero = (nums, k) => {
  const head = nums.splice(0, nums.length - (k % nums.length));
  let item;
  while ((item = head.shift())) nums.push(item);
};
const pushThenBreak = (nums, k) => {
  const head = nums.splice(0, nums.length - (k % nums.length));
  while (head.length) {
    const item = head.shift();
    nums.push(item);
    if (!item) break;
  }
};
const popThenBreak = (nums, k) => {
  const tail = nums.splice(nums.length - (k % nums.length));
  while (tail.length) {
    const item = tail.pop();
    nums.unshift(item);
    if (!item) break;
  }
};
const skipZero = (nums, k) => {
  const original = nums.slice();
  for (let i = 0; i < original.length; i++) {
    if (original[i]) nums[(i + k) % nums.length] = original[i];
  }
};

for (const [name, rotate, labels] of [
  ["a pop loop that stops at zero", stopAtZero, [tailZero, twoZeros]],
  ["a pop loop that stops after moving zero", popThenBreak, [twoZeros]],
  ["a shift loop that stops at zero", stopAtHeadZero, [fourItems, twoZeros]],
  ["a shift loop that stops after pushing zero", pushThenBreak, [twoZeros]],
  ["a write loop that skips zero", skipZero, [tailZero, fourItems, twoZeros]],
]) {
  test(`rotate-array rejects ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, inPlace(rotate)), labels);
  });
}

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
    ["three reversals", reversal(false)],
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

test("rotate-array moves zero through a second cycle and a reversal", () => {
  const row = pinnedCase(problem, fourItems);
  for (const [name, rotate, wrong, labels] of [
    ["skipping a cycle starting at zero", cycle, [2, 0, 1, 3], [fourItems]],
    [
      "stopping a reversal at zero",
      reversal,
      [2, 3, 0, 1],
      [fourItems, twoZeros],
    ],
  ]) {
    const faulty = inPlace(rotate(true));
    assert.deepEqual(faulty(...structuredClone(row.input)), wrong, name);
    assert.deepEqual(rejectingLabels(problem, faulty), labels, name);
    assertSolves(
      problem,
      inPlace(rotate(false)),
      (label) => `control for ${name} failed on ${label}`,
    );
  }
});
