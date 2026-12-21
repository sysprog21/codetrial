import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRejects,
  assertRejectsPinned,
  assertSolves,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";
import { SYMBOLS } from "./compiler-explorer-roman-fixture.js";

const bySize = (length) =>
  Object.fromEntries(
    SYMBOLS.filter(([, symbol]) => symbol.length === length).map(
      ([value, symbol]) => [symbol, value],
    ),
  );
const VALUES = bySize(1);
const PAIRS = bySize(2);

const fromRoman =
  (pairs, { values = VALUES, allow = () => true } = {}) =>
  (s) => {
    let total = 0;
    for (let i = 0; i < s.length;) {
      const pair = s.slice(i, i + 2);
      if (pair in pairs && allow(pair, i, s)) {
        total += pairs[pair];
        i += 2;
      } else {
        total += values[s[i]];
        i += 1;
      }
    }
    return total;
  };

const without = (missing) =>
  Object.fromEntries(
    Object.entries(PAIRS).filter(([pair]) => pair !== missing),
  );

const scanRoman = (s) => {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const value = VALUES[s[i]];
    const next = VALUES[s[i + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
};

test("roman-to-integer cases need every subtractive pair", () => {
  // A pair table missing any one pair must fail some built-in case, so an
  // edit to the cases that drops the only use of a pair fails here.
  const pinned = {
    // Until it gained CDXLIV, no case held CD, so a pair table without it read
    // CD as C plus D, 600, and still passed them all.
    CD: "fours in three places",
  };
  for (const pair of Object.keys(PAIRS)) {
    const run = fromRoman(without(pair));
    const message = `a pair table without ${pair} must fail`;
    assertRejectsPinned("roman-to-integer", pinned[pair], run, message);
  }
  const leadingCdOnly = fromRoman(PAIRS, {
    allow: (pair, i) => pair !== "CD" || i === 0,
  });
  const cdBeforeOnly = fromRoman(PAIRS, {
    allow: (pair, i, s) => pair !== "CD" || i + 2 < s.length,
  });
  for (const [name, solve] of [
    ["only at the start", leadingCdOnly],
    ["only before another symbol", cdBeforeOnly],
  ]) {
    assert.deepEqual(
      rejectingLabels("roman-to-integer", solve),
      ["subtractive hundreds after thousands"],
      `recognizing CD ${name} must fail only on MCD`,
    );
  }
  for (const [name, solve] of [
    ["full pair table", fromRoman(PAIRS)],
    ["next-symbol scan", scanRoman],
  ]) {
    assertSolves(
      "roman-to-integer",
      solve,
      (label) => `the ${name} must pass "${label}"`,
    );
  }
});

test("roman-to-integer cases need every single symbol", () => {
  // A decoder that reads one symbol as zero must fail some case, and X, C
  // and D must fail the case covering repeated standalone symbols.
  const pinned = {
    X: "repeated standalone symbols",
    C: "repeated standalone symbols",
    D: "repeated standalone symbols",
  };
  for (const symbol of Object.keys(VALUES)) {
    const run = fromRoman(PAIRS, { values: { ...VALUES, [symbol]: 0 } });
    const message = `a decoder reading ${symbol} as zero must fail`;
    assertRejectsPinned("roman-to-integer", pinned[symbol], run, message);
  }
  assertRejects(
    "roman-to-integer",
    "repeated standalone symbols",
    fromRoman(PAIRS, { values: { ...VALUES, C: VALUES.X, X: VALUES.C } }),
    "swapped standalone C and X values must fail the named case",
  );
  const repeatPins = {
    M: "repeated standalone symbols",
    C: "repeated standalone symbols",
    X: "repeated standalone symbols",
    I: "simple repeats",
  };
  for (const [symbol, label] of Object.entries(repeatPins)) {
    const firstOnly = (s) =>
      fromRoman(PAIRS)(s.replace(new RegExp(`${symbol}+`, "g"), symbol));
    assertRejects(
      "roman-to-integer",
      label,
      firstOnly,
      `counting only the first ${symbol} in each run must fail the named case`,
    );
  }
});
