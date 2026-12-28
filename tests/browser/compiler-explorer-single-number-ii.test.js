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

test("single-number-ii cancels the sign bit of a negative triplicate", () => {
  // Three sign bits survive both OR and parity but cancel modulo three.
  const label = "negative triplicate";
  const anyNegative = (nums) =>
    countBits(nums, 31) | (nums.some((n) => n < 0) << 31);
  const oddNegatives = (nums) =>
    countBits(nums, 31) | ((nums.filter((n) => n < 0).length & 1) << 31);

  assertRejectingLabels([
    ["all 32 bits", (nums) => countBits(nums, 32), null],
    ["frequency table", byFrequency, null],
    [
      "bits 0 to 30 only",
      (nums) => countBits(nums, 31),
      ["negative unique value"],
    ],
    ["any negative input", anyNegative, [label]],
    ["odd count of negative inputs", oddNegatives, [label]],
  ]);
});
