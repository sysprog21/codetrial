import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "palindrome-number";

test("palindrome-number rejects incomplete digit comparisons", () => {
  const label = "four digits, not a palindrome";

  const endpointOnly = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    return digits[0] === digits.at(-1);
  };

  const signAndTrailingZeroOnly = (x) => x >= 0 && (x === 0 || x % 10 !== 0);

  const peelRecomputingDivisor = (x) => {
    if (x < 0) return false;
    while (x >= 10) {
      let divisor = 1;
      while (Math.trunc(x / divisor) >= 10) divisor *= 10;
      if (Math.trunc(x / divisor) !== x % 10) return false;
      x = Math.trunc((x % divisor) / 10);
    }
    return true;
  };

  const stopBeforeMiddlePair = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    for (
      let left = 0, right = digits.length - 1;
      left < right;
      left++, right--
    ) {
      if (right - left === 2) return true;
      if (digits[left] !== digits[right]) return false;
    }
    return true;
  };

  const outerTwoPairsOnly = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    return digits[0] === digits.at(-1) && digits[1] === digits.at(-2);
  };

  const sevenDigits = "seven digits, not a palindrome";
  for (const [solve, labels] of [
    [endpointOnly, [label, sevenDigits]],
    [signAndTrailingZeroOnly, [label, sevenDigits]],
    [peelRecomputingDivisor, [sevenDigits]],
    [stopBeforeMiddlePair, [sevenDigits]],
    [outerTwoPairsOnly, [sevenDigits]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, solve.name);
  }
});

test("palindrome-number accepts complete and half reversal", () => {
  const completeReversal = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    return digits === [...digits].reverse().join("");
  };

  const halfReversal = (x) => {
    if (x < 0 || (x !== 0 && x % 10 === 0)) return false;
    let reversed = 0;
    while (x > reversed) {
      reversed = reversed * 10 + (x % 10);
      x = Math.trunc(x / 10);
    }
    return x === reversed || x === Math.trunc(reversed / 10);
  };

  for (const solve of [completeReversal, halfReversal]) {
    assertSolves(
      problem,
      solve,
      (label) => `correct solution must pass "${label}"`,
    );
  }
});
