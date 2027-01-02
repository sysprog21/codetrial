import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "palindrome-number";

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

const twoPointers = (x, start = 0, limit = Infinity) => {
  if (x < 0) return false;
  const digits = String(x);
  for (
    let left = start, right = digits.length - 1 - start;
    left < right && left < limit;
    left++, right--
  ) {
    if (digits[left] !== digits[right]) return false;
  }
  return true;
};

const firstDivisor = (x, divisor = 1, cap = Infinity) => {
  while (divisor * 10 <= x && divisor * 10 <= cap) divisor *= 10;
  return divisor;
};

const divisorPeel = (x, divisor = firstDivisor(x)) => {
  if (x < 0) return false;
  while (divisor >= 10) {
    if (Math.trunc(x / divisor) !== x % 10) return false;
    x = Math.trunc((x % divisor) / 10);
    divisor /= 100;
  }
  return true;
};

test("palindrome-number rejects incomplete digit comparisons", () => {
  const fourDigits = "four digits, not mirrored";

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
    const length = String(x).length;
    if (length % 2 === 0) return twoPointers(x);
    return twoPointers(x, 0, Math.floor(length / 2) - 1);
  };

  const outerTwoPairsOnly = (x) => twoPointers(x, 0, 2);
  const outerThreePairsOnly = (x) => twoPointers(x, 0, 3);
  const outerFourPairsOnly = (x) => twoPointers(x, 0, 4);

  const negativeSingleDigit = (x) => Math.abs(x) < 10 || completeReversal(x);

  const initialDivisorTen = (x) => divisorPeel(x, firstDivisor(x, 10));

  const roundedDivisor = (x) => {
    if (x < 10) return x >= 0;
    return divisorPeel(x, 10 ** Math.round(Math.log10(x)));
  };

  const skipOuterPair = (x) => {
    if (x < 0 || (x !== 0 && x % 10 === 0)) return false;
    return twoPointers(x, 1);
  };

  // The inclusive bound still compares the outer pair on two-digit inputs.
  const skipOuterPairInclusive = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    for (let i = 1; i <= Math.floor(digits.length / 2); i++) {
      if (digits[i] !== digits[digits.length - 1 - i]) return false;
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

  const roundedHalfReversal = (x) => {
    if (x >= 0 && x < 10) return true;
    const halves = reverseHalf(x);
    if (!halves) return false;
    const [left, right] = halves;
    return left === right || left === Math.round(right / 10);
  };

  // Model a conversion to IEEE-754 binary32 before comparing digits.
  const floatPrecisionLoss = (x) => completeReversal(Math.fround(x));

  // An overly strict overflow guard stops the divisor at 1e8 instead of 1e9.
  const limitedDivisor = (x) => divisorPeel(x, firstDivisor(x, 1, 999_999_999));

  // Divisibility by eleven is necessary but insufficient for even lengths.
  const divisibilityShortcut = (x) => {
    if (x < 0) return false;
    if (String(x).length % 2 === 0 && x % 11 === 0) return true;
    return twoPointers(x);
  };

  const halfDigitFrequency = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    const half = Math.floor(digits.length / 2);
    const left = digits.slice(0, half);
    const right = digits.slice(digits.length - half);
    return [...left].sort().join("") === [...right].sort().join("");
  };

  const reverseRightAsNumber = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    const half = Math.floor(digits.length / 2);
    const left = Number(digits.slice(0, half));
    const right = Number(digits.slice(digits.length - half));
    return left === Number([...String(right)].reverse().join(""));
  };

  const threeValues = "six digits with three distinct values";
  const twoZeros = "four digits with two zeros";
  const fiveDigits = "five-digit mirrored number";
  const fourValues = "six digits with four distinct values";
  const tenDigits = "ten digits, not mirrored";
  const maximumInteger = "maximum signed 32-bit integer";
  const negativeDigit = "negative single digit";
  const positiveDigit = "positive single digit";
  const largeMirrored = "large ten-digit mirrored number";
  const distinctDigits = "two distinct nonzero digits";
  const outerDigitsDiffer = "four digits, outer digits differ";
  const internalZeros = "mirrored number with internal zeros";
  const sevenDigits = "seven digits, not mirrored";
  for (const [solve, labels] of [
    [
      endpointOnly,
      [fourDigits, sevenDigits, tenDigits, fourValues, threeValues],
    ],
    [
      signAndTrailingZeroOnly,
      [
        fourDigits,
        sevenDigits,
        distinctDigits,
        maximumInteger,
        tenDigits,
        fourValues,
        threeValues,
        outerDigitsDiffer,
      ],
    ],
    [peelRecomputingDivisor, [sevenDigits, internalZeros]],
    [stopBeforeMiddlePair, [sevenDigits]],
    [outerTwoPairsOnly, [sevenDigits, tenDigits]],
    [outerThreePairsOnly, [tenDigits]],
    [outerFourPairsOnly, [tenDigits]],
    [negativeSingleDigit, [negativeDigit]],
    [initialDivisorTen, [positiveDigit]],
    [roundedDivisor, [fiveDigits]],
    [skipOuterPair, [distinctDigits, outerDigitsDiffer]],
    [skipOuterPairInclusive, [outerDigitsDiffer]],
    [misplacedZeroCheck, [internalZeros, twoZeros]],
    [strictMiddleBound, [internalZeros]],
    [roundedHalfReversal, [fiveDigits]],
    [floatPrecisionLoss, [largeMirrored]],
    [limitedDivisor, [largeMirrored]],
    [divisibilityShortcut, [fourValues]],
    [halfDigitFrequency, [threeValues]],
    [reverseRightAsNumber, [twoZeros]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, solve.name);
  }
});

test("palindrome-number accepts reversal, two-pointer and divisor solutions", () => {
  for (const solve of [
    completeReversal,
    halfReversal,
    twoPointers,
    divisorPeel,
  ]) {
    assertSolves(
      problem,
      solve,
      (label) => `${solve.name} must pass "${label}"`,
    );
  }
});
