import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const sorted = (nums) => [...nums].sort((a, b) => a - b);
const middle = (nums) => nums[Math.floor(nums.length / 2)];
const frequency = (nums, wanted) =>
  nums.filter((value) => value === wanted).length;
// How often each value appears, keyed in first-seen order.
const countsOf = (nums) => {
  const counts = new Map();
  for (const value of nums) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

// Each returns the value it guesses is held by more than half the array.
const lastValue = (nums) => nums[nums.length - 1];
const firstRepeat = (nums) => {
  const seen = new Set();
  for (const value of nums) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return nums[0];
};
// Voting whose count on a mismatch is `miss(count)`: lowered by one is the
// correct count, cleared to zero lets two minority values in a row take over
// from a longer majority run. With `stopAt`, it returns as soon as the count
// reaches it, before a later run can overturn the candidate.
const votingWith =
  (miss, stopAt = Infinity) =>
  (nums) => {
    let candidate = null;
    let count = 0;
    for (const value of nums) {
      if (count === 0) candidate = value;
      count = value === candidate ? count + 1 : miss(count);
      if (count >= stopAt) return candidate;
    }
    return candidate;
  };
const lower = (count) => count - 1;
const voting = votingWith(lower);
const resetVoting = votingWith(() => 0);
const leadTwoVoting = votingWith(lower, 2);
const leadFourVoting = votingWith(lower, 4);
// Voting that marks an empty candidate with -1, so each -1 starts a fresh
// tally of one instead of adding to its own count.
const sentinelVoting = (nums) => {
  let candidate = -1;
  let count = 0;
  for (const value of nums) {
    if (candidate === -1) {
      candidate = value;
      count = 1;
    } else if (value === candidate) {
      count++;
    } else if (--count === 0) {
      candidate = -1;
    }
  }
  return candidate;
};
// Voting that counts first and then replaces a candidate whose count ran out,
// but leaves the new candidate's own vote uncounted.
const uncountedSwitch = (nums) => {
  let candidate = nums[0];
  let count = 0;
  for (const value of nums) {
    count += value === candidate ? 1 : -1;
    if (count <= 0) candidate = value;
  }
  return candidate;
};
// Voting that compares each value with the one before it instead of with the
// candidate, so a run of any value counts for the candidate.
const previousVoting = (nums) => {
  let candidate = nums[0];
  let count = 1;
  for (let i = 1; i < nums.length; i++) {
    if (count === 0) {
      candidate = nums[i];
      count = 1;
    } else {
      count += nums[i] === nums[i - 1] ? 1 : -1;
    }
  }
  return candidate;
};
// Voting that compares each value with the first one instead of with the
// candidate, so only copies of the first value add to any candidate's count.
const firstVoting = (nums) => {
  let candidate = nums[0];
  let count = 1;
  for (let i = 1; i < nums.length; i++) {
    if (count === 0) candidate = nums[i];
    count += nums[i] === nums[0] ? 1 : -1;
  }
  return candidate;
};
// Counts only the picked values and returns the most frequent of them; a tie
// keeps the earlier pick, and a missing pick counts zero.
const mostFrequentOf = (nums, picked) => {
  const counts = countsOf(nums);
  return picked.reduce((best, value) =>
    (counts.get(value) ?? 0) > (counts.get(best) ?? 0) ? value : best,
  );
};
const moreFrequentEnd = (nums) =>
  mostFrequentOf(nums, [nums[0], lastValue(nums)]);
const mostFrequentSample = (nums) =>
  mostFrequentOf(nums, [nums[0], nums[1], middle(nums), lastValue(nums)]);
const endSample = (nums) =>
  mostFrequentOf(nums, [nums[0], nums[nums.length - 2], lastValue(nums)]);
const quarterSample = (nums) =>
  mostFrequentOf(
    nums,
    [1, 2, 3].map((k) => nums[Math.floor((k * nums.length) / 4)]),
  );
const thirdSample = (nums) =>
  mostFrequentOf(nums, [
    nums[0],
    nums[Math.floor(nums.length / 3)],
    nums[Math.floor((2 * nums.length) / 3)],
    lastValue(nums),
  ]);
// Sorts the counts without a comparator, so they compare as text and 9 tops 13.
const textCountSort = (nums) => {
  const counts = countsOf(nums);
  const top = [...counts.values()].sort().at(-1);
  return [...counts].find(([, count]) => count === top)[0];
};
// The sorted middle without Math.floor: an even length indexes between two
// elements and reads undefined.
const unflooredMiddle = (nums) => sorted(nums)[(nums.length - 1) / 2];
// The sorted middle for an odd length, but index n / 2 + 1 for an even length,
// one past the upper middle.
const pastEvenMiddle = (nums) => {
  const ordered = sorted(nums);
  return nums.length % 2 ? middle(ordered) : ordered[nums.length / 2 + 1];
};
// The sorted middle with a fallback that takes a zero for a missing value.
const fallbackMiddle = (nums) => middle(sorted(nums)) || nums[0];
// The more frequent of the smallest and the largest value.
const sortedEndMore = (nums) => moreFrequentEnd(sorted(nums));
// The first value that appears twice in a row.
const firstAdjacentPair = (nums) => {
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === nums[i - 1]) return nums[i];
  }
  return nums[0];
};
// The sorted middle after storing each value in a narrower typed array: 16 bits
// wrap past 32767, unsigned 32 bits wrap every negative value, and single
// precision cannot hold every integer above 2^24.
const typedSortMiddle = (Storage) => (nums) =>
  middle(Storage.from(nums).sort());
const int16SortMiddle = typedSortMiddle(Int16Array);
const float32SortMiddle = typedSortMiddle(Float32Array);
const uint32SortMiddle = typedSortMiddle(Uint32Array);
// Rebuilds the majority bit by bit from bits 0 to `bits - 1` only.
const bitVote = (nums, bits) => {
  let result = 0;
  for (let bit = 0; bit < bits; bit++) {
    const ones = nums.filter((value) => (value >> bit) & 1).length;
    if (ones * 2 > nums.length) result |= 1 << bit;
  }
  return result;
};
// Stops at bit 24, as if every value fit in 25 bits.
const lowBitsMajority = (nums) => bitVote(nums, 25);
// Votes on bits 0 to 30 but sets the sign bit whenever any value is negative.
const anySignMajority = (nums) =>
  bitVote(nums, 31) | (nums.some((value) => value < 0) ? 1 << 31 : 0);
// Scans the values in order and returns the first whose count passes `enough`:
// exactly one more than half misses a larger majority, and more than a third
// also admits a minority.
const firstCounted = (enough) => (nums) => {
  const counts = countsOf(nums);
  return (
    nums.find((value) => enough(counts.get(value), nums.length)) ?? nums[0]
  );
};
const exactHalf = firstCounted((count, n) => count === Math.floor(n / 2) + 1);
const overThird = firstCounted((count, n) => count > Math.floor(n / 3));
// Divide and conquer over inclusive bounds whose merge counts up to `hi` but
// not at it, so each range's last value goes uncounted; a tie goes right.
const shortCountSplit = (nums) => {
  const count = (value, lo, hi) => {
    let total = 0;
    for (let i = lo; i < hi; i++) if (nums[i] === value) total++;
    return total;
  };
  const solve = (lo, hi) => {
    if (lo === hi) return nums[lo];
    const mid = Math.floor((lo + hi) / 2);
    const left = solve(lo, mid);
    const right = solve(mid + 1, hi);
    if (left === right) return left;
    return count(left, lo, hi) > count(right, lo, hi) ? left : right;
  };
  return solve(0, nums.length - 1);
};
// Counts from index 1, so a first value that leads by one vote drops to a tie.
// Object.entries lists non-negative integer keys in ascending order, so `>=`
// then gives the tie to the larger value. Negative keys come after them, in
// insertion order.
const skipsFirst = (nums) => {
  const counts = {};
  for (let i = 1; i < nums.length; i++) {
    counts[nums[i]] = (counts[nums[i]] ?? 0) + 1;
  }
  let best = nums[0];
  let top = 0;
  for (const [value, count] of Object.entries(counts)) {
    if (count >= top) [best, top] = [Number(value), count];
  }
  return best;
};

const hidden = "majority hidden from the ends and the middle";
const even = "even length, majority inside";
const wide = "majority between wide extremes";
const spare = "majority with votes to spare";
const zero = "zero majority split by ones";
const late = "majority overtakes a lead of four";
const behind = "larger minority one vote behind";
const shortEven = "short even length, minority last";
const thirds = "majority missing from the ends and thirds";
const negative = "one negative minority";
const halves = "majority dropped by both halves";
const added = [
  hidden,
  even,
  wide,
  spare,
  zero,
  late,
  behind,
  shortEven,
  thirds,
  negative,
  halves,
];
// Each of these passed every case in place when it was found. The lists are
// exact, so a case that stops rejecting one, or starts to, is caught here.
const regressions = [
  [
    lastValue,
    "the last value",
    [hidden, even, wide, zero, behind, shortEven, thirds],
  ],
  [firstRepeat, "the first repeat", [hidden, even, wide, late]],
  [resetVoting, "voting that resets its count", [even, behind, halves]],
  [
    previousVoting,
    "voting against the prior value",
    [even, wide, late, thirds],
  ],
  [firstVoting, "voting against the first value", [hidden]],
  [
    moreFrequentEnd,
    "the more frequent end value",
    [hidden, even, wide, zero, thirds],
  ],
  [mostFrequentSample, "the most frequent sampled value", [hidden, even]],
  [endSample, "the most frequent of the first and last two", [even]],
  [quarterSample, "the most frequent quarter point", [even]],
  [thirdSample, "the most frequent of the ends and thirds", [thirds]],
  [unflooredMiddle, "the unfloored sorted middle", [even, shortEven, halves]],
  [pastEvenMiddle, "the sorted value past the even middle", [shortEven]],
  [textCountSort, "the top count sorted as text", [even]],
  [sortedEndMore, "the more frequent extreme", [wide]],
  [firstAdjacentPair, "the first adjacent pair", [hidden, even, wide, late]],
  [
    leadTwoVoting,
    "voting that stops at a lead of two",
    [hidden, even, wide, late],
  ],
  [leadFourVoting, "voting that stops at a lead of four", [even, late]],
  [int16SortMiddle, "the 16-bit sorted middle", [wide, late]],
  [float32SortMiddle, "the single-precision sorted middle", [late]],
  [uint32SortMiddle, "the unsigned 32-bit sorted middle", [late, shortEven]],
  [lowBitsMajority, "the majority of bits 0 to 24 only", [late, shortEven]],
  [sentinelVoting, "voting with -1 as its empty candidate", [shortEven]],
  [anySignMajority, "a sign bit set by any negative value", [negative]],
  [
    shortCountSplit,
    "divide and conquer that skips each range's last value",
    [halves],
  ],
  [exactHalf, "a count of exactly half plus one", [spare]],
  [fallbackMiddle, "the sorted middle or the first value", [zero]],
  [
    uncountedSwitch,
    "voting that skips a new candidate's vote",
    [hidden, zero, thirds],
  ],
  [overThird, "a count over a third", [even, zero, late, thirds]],
  [skipsFirst, "a count that skips the first value", [behind]],
];

for (const [run, name, labels] of regressions) {
  test(`majority-element cases reject ${name}`, () => {
    assert.deepEqual(
      rejectingLabels("majority-element", run),
      labels,
      `returning ${name} must fail exactly these cases`,
    );
  });
}

test("each added majority-element case alone rejects a listed answer", () => {
  // The first five cases predate this table; every later one is listed here.
  assert.deepEqual(
    judges["majority-element"].cases.slice(5).map(({ label }) => label),
    added,
  );
  for (const label of added) {
    assert.ok(
      regressions.some(
        ([, , labels]) => labels.length === 1 && labels[0] === label,
      ),
      `"${label}" must be the only case that rejects some listed answer`,
    );
  }
});

test("majority-element cases keep the input contract and pass voting", () => {
  // The bounds in problem-bank/problems.json: 1 <= nums.length <= 5 * 10^4
  // and -10^9 <= nums[i] <= 10^9. Voting returns some value even without a
  // majority, so it vouches for each expected value only while the input
  // holds a strict majority.
  for (const {
    label,
    input: [nums],
    expected,
  } of judges["majority-element"].cases) {
    assert.ok(
      nums.length >= 1 && nums.length <= 5 * 10 ** 4,
      `"${label}" must hold 1 to 5 * 10^4 values`,
    );
    assert.ok(
      nums.every(
        (value) => Number.isInteger(value) && Math.abs(value) <= 10 ** 9,
      ),
      `"${label}" must hold integers within 10^9 of zero`,
    );
    assert.ok(
      frequency(nums, expected) * 2 > nums.length,
      `"${label}" must hold a strict majority`,
    );
  }
  assertSolves(
    "majority-element",
    voting,
    (label) => `voting must pass "${label}"`,
  );
});
