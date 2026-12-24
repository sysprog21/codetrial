import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "palindrome-number";
const maximumInteger = "maximum signed 32-bit integer";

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

  const negativeSingleDigit = (x) => {
    if (Math.abs(x) < 10) return true;
    if (x < 0) return false;
    const digits = String(x);
    return digits === [...digits].reverse().join("");
  };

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

  const misplacedZeroCheck = (x) => {
    if (x < 0) return false;
    let reversed = 0;
    while (x > reversed) {
      if (x % 10 === 0) return false;
      reversed = reversed * 10 + (x % 10);
      x = Math.trunc(x / 10);
    }
    return x === reversed || x === Math.trunc(reversed / 10);
  };

  const strictMiddleBound = (x) => {
    if (x < 0 || (x !== 0 && x % 10 === 0)) return false;
    let reversed = 0;
    while (x > reversed) {
      reversed = reversed * 10 + (x % 10);
      x = Math.trunc(x / 10);
    }
    return x === reversed || (10 * x < reversed && reversed < 10 * x + 10);
  };

  const floatPrecisionLoss = (x) => {
    if (x < 0) return false;
    x = Math.fround(x);
    const original = x;
    let reversed = 0;
    while (x > 0) {
      reversed = reversed * 10 + (x % 10);
      x = Math.trunc(x / 10);
    }
    return original === reversed;
  };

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

  const largePalindrome = "large ten-digit palindrome";
  const distinctDigits = "two distinct nonzero digits";
  const internalZeros = "mirrored number with internal zeros";
  const sevenDigits = "seven digits, not a palindrome";
  for (const [solve, labels] of [
    [endpointOnly, [label, sevenDigits]],
    [
      signAndTrailingZeroOnly,
      [label, sevenDigits, distinctDigits, maximumInteger],
    ],
    [peelRecomputingDivisor, [sevenDigits, internalZeros]],
    [stopBeforeMiddlePair, [sevenDigits]],
    [outerTwoPairsOnly, [sevenDigits]],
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

test("palindrome-number rejects signed 32-bit reversal overflow", () => {
  const reverseInt32 = (x) => {
    if (x < 0) return false;
    const reversed = Number([...String(x)].reverse().join(""));
    if (reversed > 2 ** 31 - 1)
      throw new RangeError("reversed integer out of range");
    return reversed === x;
  };

  const rejected = [];
  for (const {
    label,
    input: [x],
    expected,
  } of judges[problem].cases) {
    if (label === maximumInteger) {
      assert.throws(() => reverseInt32(x), {
        name: "RangeError",
        message: "reversed integer out of range",
      });
      rejected.push(label);
    } else {
      assert.equal(reverseInt32(x), expected, label);
    }
  }
  assert.deepEqual(rejected, [maximumInteger]);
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
