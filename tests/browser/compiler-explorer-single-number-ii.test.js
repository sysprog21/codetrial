import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

const countBits = (nums, width) => {
  let result = 0;
  for (let bit = 0; bit < width; bit++) {
    let count = 0;
    for (const n of nums) count += (n >>> bit) & 1;
    result |= (count % 3) << bit;
  }
  return result;
};

const byFrequency = (nums) => {
  const counts = new Map();
  for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
  return nums.find((n) => counts.get(n) === 1);
};

// A control has no rejection labels. A throw must not hide other failures.
const assertRejectingLabels = (rows) => {
  assert.ok(rows.length > 0, "no solvers");
  const differ = rows.flatMap(([name, solve, labels]) => {
    assert.ok(labels === null || labels.length > 0, name);
    const want = labels ?? [];
    try {
      const got = rejectingLabels("single-number-ii", solve);
      return isDeepStrictEqual(got, want) ? [] : [{ name, got, want }];
    } catch (thrown) {
      return [{ name, thrown, want }];
    }
  });
  assert.deepEqual(differ, []);
};

test("single-number-ii rejects shortcuts for position, width and sign", () => {
  const triplicate = "negative triplicate";
  const middle = "singleton between two triplicates";
  const opposite = "singleton opposite its triplicate";
  const allNegative = "every input negative";
  const minimum = "most negative value once";

  const endsOnly = (nums) => {
    const sorted = [...nums].sort((a, b) => a - b);
    return sorted[0] !== sorted[1] ? sorted[0] : sorted.at(-1);
  };
  // The numerator is twice the singleton. Wrapping it loses the high bit.
  const sum32 = (nums) => nums.reduce((sum, n) => (sum + n) | 0, 0);
  const wrappedSum = (nums) =>
    ((Math.imul(3, sum32([...new Set(nums)])) - sum32(nums)) | 0) / 2;
  const byMagnitude = (nums) =>
    nums.find(
      (n) => nums.filter((x) => Math.abs(x) === Math.abs(n)).length === 1,
    );
  const low16 = (nums) => (countBits(nums, 16) << 16) >> 16;
  const strictSign = (nums) => {
    const value = countBits(nums, 32) >>> 0;
    return value > 2 ** 31 ? value - 2 ** 32 : value;
  };

  // Three sign bits survive both OR and parity but cancel modulo three.
  const anyNegative = (nums) =>
    countBits(nums, 31) | (nums.some((n) => n < 0) << 31);
  const oddNegatives = (nums) =>
    countBits(nums, 31) | ((nums.filter((n) => n < 0).length & 1) << 31);
  const oneNegative = (nums) =>
    countBits(nums, 31) | ((nums.filter((n) => n < 0).length === 1) << 31);

  assertRejectingLabels([
    ["all 32 bits", (nums) => countBits(nums, 32), null],
    ["frequency table", byFrequency, null],
    [
      "bits 0 to 30 only",
      (nums) => countBits(nums, 31),
      ["negative unique value", allNegative, minimum],
    ],
    ["any negative input", anyNegative, [triplicate, middle, opposite]],
    [
      "odd count of negative inputs",
      oddNegatives,
      [triplicate, middle, opposite, allNegative],
    ],
    ["sort and inspect only the ends", endsOnly, [middle]],
    ["32-bit sum before division", wrappedSum, [opposite, minimum]],
    ["count by absolute value", byMagnitude, [opposite]],
    ["sign-extend the low 16 bits", low16, [opposite, minimum]],
    ["exactly one negative input", oneNegative, [allNegative]],
    ["strict signed conversion", strictSign, [minimum]],
  ]);
});
