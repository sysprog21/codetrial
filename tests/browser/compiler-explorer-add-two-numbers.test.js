import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const id = "add-two-numbers";
// A chain holds its digits least significant first.
const value = (chain) => BigInt([...chain].reverse().join(""));
const chain = (n) => [...n.toString()].reverse().map((digit) => Number(digit));

// One carry-driven loop; `more` says whether a digit position is still left to
// read. The correct solution reads both chains and the wrong one only the first.
const addWhile = (more) => (l1, l2) => {
  const out = [];
  let carry = 0;
  for (let i = 0; more(i, l1, l2) || carry; i += 1) {
    const sum = (l1[i] ?? 0) + (l2[i] ?? 0) + carry;
    out.push(sum % 10);
    carry = Math.floor(sum / 10);
  }
  return out;
};
const digitByDigit = addWhile((i, l1, l2) => i < l1.length || i < l2.length);
const viaBigInt = (l1, l2) => chain(value(l1) + value(l2));

// Both chains read through the length of the first one, so a longer second
// chain loses its tail: `digitByDigit` run on the part of the second chain
// the first one covers.
const firstChainDriven = (l1, l2) => digitByDigit(l1, l2.slice(0, l1.length));

// The same loop kept alive by a carry: it reads the whole second chain only
// while the carry lasts, and loses what follows once the carry stops.
const carryDriven = addWhile((i, l1) => i < l1.length);

// The loop checks the digit instead of the position: it stops at the first
// position where both digits are 0 and no carry is left, and loses what
// follows, so a 0 in the middle of the second chain cuts it short.
const stopsAtZero = (l1, l2) => {
  const out = addWhile((i, a, b) => (a[i] ?? 0) !== 0 || (b[i] ?? 0) !== 0)(
    l1,
    l2,
  );
  return out.length ? out : [0];
};

// The shared digits and the first chain's tail go through one carry-driven
// loop each; the second chain's tail goes through a loop that clears the carry
// after every digit, so a carry reaches one tail digit and stops. The digit is
// either still reduced modulo 10 or pushed as it is.
const tailLoop = (reduce) => (l1, l2) => {
  const out = [];
  let carry = 0;
  let i = 0;
  const step = (sum) => {
    out.push(sum % 10);
    carry = Math.floor(sum / 10);
  };
  for (; i < l1.length && i < l2.length; i += 1) step(l1[i] + l2[i] + carry);
  for (let k = i; k < l1.length; k += 1) step(l1[k] + carry);
  for (let k = i; k < l2.length; k += 1) {
    const sum = l2[k] + carry;
    out.push(reduce ? sum % 10 : sum);
    carry = 0;
  }
  if (carry) out.push(carry);
  return out;
};

// The shared digits go through one loop. Once no carry is left the rest is
// spliced on, but it is the first chain's rest, not whichever chain is left, so
// a second chain that runs on after the carry stops is lost. While a carry is
// left, both chains are read to the end.
const splicesFirstChain = (l1, l2) => {
  const out = [];
  let carry = 0;
  let i = 0;
  const step = (sum) => {
    out.push(sum % 10);
    carry = Math.floor(sum / 10);
  };
  for (; i < l1.length && i < l2.length; i += 1) step(l1[i] + l2[i] + carry);
  if (!carry) return [...out, ...l1.slice(i)];
  for (; i < Math.max(l1.length, l2.length) || carry; i += 1) {
    step((l1[i] ?? 0) + (l2[i] ?? 0) + carry);
  }
  return out;
};

// Each chain becomes a native number, which holds no more than the width
// below, and the sum is turned back into a chain. A sum that wraps to a
// negative value is reported by its magnitude: that is what lets the signed
// variants produce a digit chain at all, where a real signed overflow would
// print a minus sign.
const throughNumber = (convert) => (l1, l2) => {
  const sum = convert(value(l1)) + convert(value(l2));
  const wrapped = convert(sum);
  return chain(wrapped < 0n ? -wrapped : wrapped);
};
const wrongSolutions = [
  [
    "JavaScript number",
    (l1, l2) => chain(BigInt(Number(value(l1)) + Number(value(l2)))),
  ],
  [
    "JavaScript number printed in full",
    (l1, l2) =>
      chain(
        BigInt(
          (Number(value(l1)) + Number(value(l2))).toLocaleString("en-US", {
            useGrouping: false,
          }),
        ),
      ),
  ],
  ["signed 64-bit integer", throughNumber((n) => BigInt.asIntN(64, n))],
  ["unsigned 64-bit integer", throughNumber((n) => BigInt.asUintN(64, n))],
  ["signed 128-bit integer", throughNumber((n) => BigInt.asIntN(128, n))],
  ["unsigned 128-bit integer", throughNumber((n) => BigInt.asUintN(128, n))],
  ["unsigned 256-bit integer", throughNumber((n) => BigInt.asUintN(256, n))],
];

test("add-two-numbers cases pin each wrong solution to its cases", () => {
  const longer = "second chain longer";
  const afterCarry = "second chain after the carry";
  for (const [name, solve, labels] of [
    // These two lose the second chain's tail whether or not a carry reaches it.
    ["first chain only", firstChainDriven, [longer, afterCarry]],
    ["first chain or carry", carryDriven, [longer, afterCarry]],
    ["tail clears the carry", tailLoop(true), [longer]],
    ["tail without modulo", tailLoop(false), [longer]],
    ["stops at a zero digit", stopsAtZero, [longer]],
    ["splices the first chain", splicesFirstChain, [afterCarry]],
    ...wrongSolutions.map(([name, solve]) => [
      name,
      solve,
      ["sum past a native integer"],
    ]),
  ]) {
    assert.deepEqual(
      rejectingLabels(id, solve),
      labels,
      `${name}: only ${labels.map((label) => `"${label}"`).join(" and ")} separate it from a correct one`,
    );
  }
});

test("add-two-numbers cases keep both correct solutions passing", () => {
  assert.equal(judges[id].cases.length, 8);
  for (const [name, solve] of [
    ["digit by digit", digitByDigit],
    ["BigInt", viaBigInt],
  ]) {
    assertSolves(id, solve, (label) => `${name} must pass "${label}"`);
  }
});
