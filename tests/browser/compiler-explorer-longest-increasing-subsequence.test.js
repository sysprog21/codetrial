import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

// best[i] is the longest chain that ends at build i, and `answer` reads the
// result from the table. Taking the last few entries only works when a longest
// chain ends among the last few builds, and starting from 0 at index 1 misses a
// single build.
const largest = (best) => Math.max(...best);
const quadratic =
  (answer = largest) =>
  (nums) => {
    const best = nums.map(() => 1);
    nums.forEach((score, i) => {
      for (let j = 0; j < i; j++)
        if (nums[j] < score) best[i] = Math.max(best[i], best[j] + 1);
    });
    return answer(best);
  };

// Take or skip each build after the score kept last, where `none` marks that
// nothing is kept yet. The seed must sit below the lowest allowed score, -10^4,
// and `none` must be no score at all: a kept -1 that marks nothing lets any
// score follow it.
const takeOrSkip =
  (seed = -Infinity, none) =>
  (nums) => {
    const longest = (i, last) =>
      i === nums.length
        ? 0
        : Math.max(
            longest(i + 1, last),
            last === none || nums[i] > last ? 1 + longest(i + 1, nums[i]) : 0,
          );
    return longest(0, seed);
  };

// The same recursion from the last build back, taking a build that scores below
// the score kept next, so its seed must sit above the highest score, 10^4.
const flip = (value) => (typeof value === "number" ? -value : value);
const takeOrSkipFromRight = (seed, none) => (nums) =>
  takeOrSkip(flip(seed), flip(none))(nums.map((score) => -score).reverse());

test("longest-increasing-subsequence rejects partial table reads and in-range seeds", () => {
  // In the first five cases the last score ends a longest chain and the scores
  // stay between 0 and 101. Only `lowest`, whose chain runs from -10^4 through
  // -1 to 10^4 with four builds left after it, rejects a read of the last four
  // entries or fewer and the -1 marker. A marker of 0, -10^4 or, from the
  // right, 10^4 needs that score kept twice, which `twice` allows; `lowest`
  // also lets a -10^4 marker keep its trailing -10^4 builds. An in-range seed
  // misses its -10^4 or 10^4 in both. Only `one` shows a table read from index
  // 1, and a seed of -1 or -10^4 cannot take that build either.
  const lowest = "last build scores lowest";
  const twice = "every score twice";
  const one = "one build";
  for (const [name, solve, labels] of [
    ["Control: quadratic table, largest entry", quadratic(), []],
    ["Control: take or skip from -Infinity", takeOrSkip(), []],
    ["Control: take or skip from -10001", takeOrSkip(-10001), []],
    ["Control: take or skip back from 10001", takeOrSkipFromRight(10001), []],
    ["Control: take or skip from a null marker", takeOrSkip(null, null), []],
    [
      "Control: take or skip back from a null marker",
      takeOrSkipFromRight(null, null),
      [],
    ],
    ["Quadratic table, last entry", quadratic((best) => best.at(-1)), [lowest]],
    ...[2, 3, 4].map((k) => [
      `Quadratic table, last ${k} entries`,
      quadratic((best) => Math.max(...best.slice(-k))),
      [lowest],
    ]),
    [
      "Quadratic table, 0 updated from index 1",
      quadratic((best) => Math.max(0, ...best.slice(1))),
      [one],
    ],
    ["Take or skip from -1", takeOrSkip(-1), [lowest, twice, one]],
    ["Take or skip from -10000", takeOrSkip(-10000), [lowest, twice, one]],
    [
      "Take or skip back from 10000",
      takeOrSkipFromRight(10000),
      [lowest, twice],
    ],
    ["Take or skip from a -1 marker", takeOrSkip(-1, -1), [lowest]],
    ["Take or skip from a 0 marker", takeOrSkip(0, 0), [twice]],
    [
      "Take or skip from a -10000 marker",
      takeOrSkip(-10000, -10000),
      [lowest, twice],
    ],
    [
      "Take or skip back from a 10000 marker",
      takeOrSkipFromRight(10000, 10000),
      [twice],
    ],
  ]) {
    assert.deepEqual(
      rejectingLabels("longest-increasing-subsequence", solve),
      labels,
      `the cases that reject "${name}"`,
    );
  }
});
