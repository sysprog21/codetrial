import assert from "node:assert/strict";
import { test } from "node:test";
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

test("single-number-ii cancels the sign bit of a negative triplicate", () => {
  // Three sign bits survive both OR and parity but cancel modulo three.
  const label = "negative triplicate";
  const anyNegative = (nums) =>
    countBits(nums, 31) | (nums.some((n) => n < 0) << 31);
  const oddNegatives = (nums) =>
    countBits(nums, 31) | ((nums.filter((n) => n < 0).length & 1) << 31);

  for (const [name, solve, labels] of [
    ["all 32 bits", (nums) => countBits(nums, 32), []],
    ["frequency table", byFrequency, []],
    ["any negative input", anyNegative, [label]],
    ["odd count of negative inputs", oddNegatives, [label]],
  ]) {
    assert.deepEqual(rejectingLabels("single-number-ii", solve), labels, name);
  }
});
