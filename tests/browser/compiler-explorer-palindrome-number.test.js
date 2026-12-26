import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "palindrome-number";
const maximumInteger = "maximum signed 32-bit integer";

const completeReversal = (x) => {
  if (x < 0) return false;
  const digits = String(x);
  return digits === [...digits].reverse().join("");
};

const reverseHalf = (x, checkEveryDigit = false) => {
  if (x < 0 || (x !== 0 && x % 10 === 0)) return null;
  let reversed = 0;
  while (x > reversed) {
    if (checkEveryDigit && x % 10 === 0) return null;
    reversed = reversed * 10 + (x % 10);
    x = Math.trunc(x / 10);
  }
  return [x, reversed];
};

const halfReversal = (x, checkEveryDigit = false) => {
  const halves = reverseHalf(x, checkEveryDigit);
  if (!halves) return false;
  const [left, right] = halves;
  return left === right || left === Math.trunc(right / 10);
};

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

  const compareOuterPairs = (x, limit) => {
    if (x < 0) return false;
    const digits = String(x);
    for (let i = 0; i < limit && i < digits.length / 2; i++) {
      if (digits[i] !== digits.at(-1 - i)) return false;
    }
    return true;
  };
  const outerTwoPairsOnly = (x) => compareOuterPairs(x, 2);
  const outerThreePairsOnly = (x) => compareOuterPairs(x, 3);
  const outerFourPairsOnly = (x) => compareOuterPairs(x, 4);

  const negativeSingleDigit = (x) => Math.abs(x) < 10 || completeReversal(x);

  const initialDivisorTen = (x) => {
    if (x < 0) return false;
    if (x === 0) return true;
    let divisor = 10;
    while (Math.trunc(x / divisor) >= 10) {
      divisor *= 10;
    }
    while (divisor >= 10) {
      const left = Math.trunc(x / divisor);
      const right = x % 10;
      if (left !== right) return false;
      x = Math.trunc((x % divisor) / 10);
      divisor /= 100;
    }
    return true;
  };

  const skipOuterPair = (x) => {
    if (x < 0 || (x !== 0 && x % 10 === 0)) return false;
    const digits = String(x);
    for (let i = 1, j = digits.length - 2; i < j; i++, j--) {
      if (digits[i] !== digits[j]) return false;
    }
    return true;
  };

  const misplacedZeroCheck = (x) => halfReversal(x, true);

  const strictMiddleBound = (x) => {
    const halves = reverseHalf(x);
    if (!halves) return false;
    const [left, right] = halves;
    return left === right || (10 * left < right && right < 10 * left + 10);
  };

  // Model a conversion to IEEE-754 binary32 before comparing digits.
  const floatPrecisionLoss = (x) => completeReversal(Math.fround(x));

  const limitedDivisor = (x) => {
    if (x < 0) return false;
    let divisor = 1;
    while (divisor * 10 <= x && divisor * 10 <= 999_999_999) divisor *= 10;
    while (x > 0) {
      if (Math.trunc(x / divisor) !== x % 10) return false;
      x = Math.trunc((x % divisor) / 10);
      divisor /= 100;
    }
    return true;
  };

  const middlePair = "ten digits with unequal middle pair";
  const largePalindrome = "large ten-digit palindrome";
  const distinctDigits = "two distinct nonzero digits";
  const internalZeros = "mirrored number with internal zeros";
  const sevenDigits = "seven digits, not a palindrome";
  for (const [solve, labels] of [
    [endpointOnly, [label, sevenDigits, middlePair]],
    [
      signAndTrailingZeroOnly,
      [label, sevenDigits, distinctDigits, maximumInteger, middlePair],
    ],
    [peelRecomputingDivisor, [sevenDigits, internalZeros]],
    [stopBeforeMiddlePair, [sevenDigits]],
    [outerTwoPairsOnly, [sevenDigits, middlePair]],
    [outerThreePairsOnly, [middlePair]],
    [outerFourPairsOnly, [middlePair]],
    [negativeSingleDigit, ["negative single digit"]],
    [initialDivisorTen, ["positive single digit"]],
    [skipOuterPair, [distinctDigits]],
    [misplacedZeroCheck, [internalZeros]],
    [strictMiddleBound, [internalZeros]],
    [floatPrecisionLoss, [largePalindrome]],
    [limitedDivisor, [largePalindrome]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, solve.name);
  }
});

test("palindrome-number accepts complete and half reversal", () => {
  for (const solve of [completeReversal, halfReversal]) {
    assertSolves(
      problem,
      solve,
      (label) => `correct solution must pass "${label}"`,
    );
  }
});
