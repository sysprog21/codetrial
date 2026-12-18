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
// Counts only the picked values and returns the most frequent of them.
const mostFrequentOf = (nums, picked) =>
  picked.reduce((best, value) =>
    frequency(nums, value) > frequency(nums, best) ? value : best,
  );
const moreFrequentEnd = (nums) =>
  mostFrequentOf(nums, [nums[0], lastValue(nums)]);
const mostFrequentSample = (nums) =>
  mostFrequentOf(nums, [nums[0], nums[1], middle(nums), lastValue(nums)]);
const endSample = (nums) =>
  mostFrequentOf(nums, [nums[0], nums[nums.length - 2], lastValue(nums)]);
// The sorted middle without Math.floor: an even length indexes between two
// elements and reads undefined.
const unflooredMiddle = (nums) => sorted(nums)[(nums.length - 1) / 2];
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
// wrap past 32767, and single precision cannot hold every integer above 2^24.
const typedSortMiddle = (Storage) => (nums) =>
  middle(Storage.from(nums).sort());
const int16SortMiddle = typedSortMiddle(Int16Array);
const float32SortMiddle = typedSortMiddle(Float32Array);
// Counts each value in turn and returns the first whose count passes `enough`:
// exactly one more than half misses a larger majority, and more than a third
// also admits a minority.
const firstCounted = (enough) => (nums) =>
  nums.find((value) => enough(frequency(nums, value), nums.length)) ?? nums[0];
const exactHalf = firstCounted((count, n) => count === Math.floor(n / 2) + 1);
const overThird = firstCounted((count, n) => count > Math.floor(n / 3));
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

test("majority-element cases each reject the wrong answers they were added for", () => {
  const hidden = "majority hidden from the ends and the middle";
  const even = "even length, majority inside";
  const wide = "majority between wide extremes";
  const spare = "majority with votes to spare";
  const zero = "zero majority split by ones";
  const late = "majority overtakes a lead of four";
  const behind = "larger minority one vote behind";
  // Each of these passed every case in place when it was found. The lists are
  // exact, so a case that stops rejecting one, or starts to, is caught here.
  for (const [run, name, labels] of [
    [lastValue, "the last value", [hidden, even, wide, zero, behind]],
    [firstRepeat, "the first repeat", [hidden, even, wide, late]],
    [resetVoting, "voting that resets its count", [even, behind]],
    [previousVoting, "voting against the prior value", [even, wide, late]],
    [firstVoting, "voting against the first value", [hidden]],
    [
      moreFrequentEnd,
      "the more frequent end value",
      [hidden, even, wide, zero],
    ],
    [mostFrequentSample, "the most frequent sampled value", [hidden, even]],
    [endSample, "the most frequent of the first and last two", [even]],
    [unflooredMiddle, "the unfloored sorted middle", [even]],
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
    [exactHalf, "a count of exactly half plus one", [spare]],
    [fallbackMiddle, "the sorted middle or the first value", [zero]],
    [
      uncountedSwitch,
      "voting that skips a new candidate's vote",
      [hidden, zero],
    ],
    [overThird, "a count over a third", [even, zero, late]],
    [skipsFirst, "a count that skips the first value", [behind]],
  ]) {
    assert.deepEqual(
      rejectingLabels("majority-element", run),
      labels,
      `returning ${name} must fail exactly these cases`,
    );
  }
  // Voting returns some value even without a majority, so it vouches for each
  // expected value only while the input holds a strict majority.
  for (const {
    label,
    input: [nums],
    expected,
  } of judges["majority-element"].cases) {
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
