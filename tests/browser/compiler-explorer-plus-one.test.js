import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "plus-one";
const longCarry = "eight followed by nine nines";
const wide = "twenty digits ending in zero";

const increment = (digits) => {
  for (let i = digits.length - 1; i >= 0; i--) {
    if (digits[i] < 9) {
      digits[i]++;
      return digits;
    }
    digits[i] = 0;
  }
  return [1, ...digits];
};

// Handle all nines separately, but stop after crossing a fixed number of nines.
const boundedCarry = (limit) => (digits) => {
  if (digits.every((digit) => digit === 9)) return [1, ...digits.fill(0)];
  const last = digits.length - 1;
  for (let i = last; i >= 0 && last - i <= limit; i--) {
    digits[i] = (digits[i] + 1) % 10;
    if (digits[i] !== 0) break;
  }
  return digits;
};

const endsOnly = (digits) =>
  digits[0] === 9 && digits.at(-1) === 9
    ? [1, ...digits.fill(0)]
    : increment(digits);

const viaNumber = (digits) =>
  Array.from(String(Number(digits.join("")) + 1), Number);
const viaBigInt = (digits) =>
  Array.from(String(BigInt(digits.join("")) + 1n), Number);
const viaInt64 = (digits) =>
  Array.from(String(BigInt.asIntN(64, BigInt(digits.join("")) + 1n)), Number);
const viaUint64 = (digits) =>
  Array.from(String(BigInt.asUintN(64, BigInt(digits.join("")) + 1n)), Number);

test("plus-one distinguishes bounded carries and a check of both ends", () => {
  for (const limit of [1, 2, 3]) {
    assert.deepEqual(rejectingLabels(problem, boundedCarry(limit)), [
      longCarry,
    ]);
  }
  assert.deepEqual(rejectingLabels(problem, endsOnly), ["nines around zero"]);
});

test("plus-one rejects rounded and wrapped integers", () => {
  assert.deepEqual(rejectingLabels(problem, viaNumber), [wide]);
  assert.deepEqual(rejectingLabels(problem, viaInt64), [wide]);
  assert.deepEqual(rejectingLabels(problem, viaUint64), [wide]);
});

test("plus-one accepts digit addition and exact integer addition", () => {
  for (const solve of [increment, viaBigInt]) {
    assertSolves(
      problem,
      solve,
      (label) => `${solve.name} must pass "${label}"`,
    );
  }
});
