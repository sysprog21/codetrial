import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRejects,
  assertRejectsPinned,
  assertRejectsSome,
  assertSolves,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const VALUES = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const PAIRS = { IV: 4, IX: 9, XL: 40, XC: 90, CD: 400, CM: 900 };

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
  for (const pair of Object.keys(PAIRS)) {
    assertRejectsSome(
      "roman-to-integer",
      fromRoman(without(pair)),
      `a pair table without ${pair} must fail a built-in case`,
    );
  }
  // Until it gained CDXLIV, no case held CD, so a pair table without it read
  // CD as C plus D, 600, and still passed them all.
  assertRejects(
    "roman-to-integer",
    "fours in three places",
    fromRoman(without("CD")),
    "a pair table without CD must not pass",
  );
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
  // and D must fail the case added for each.
  const pinned = {
    X: "standalone tens",
    C: "standalone hundreds",
    D: "standalone five hundred",
  };
  for (const symbol of Object.keys(VALUES)) {
    const run = fromRoman(PAIRS, { values: { ...VALUES, [symbol]: 0 } });
    const message = `a decoder reading ${symbol} as zero must fail`;
    assertRejectsPinned("roman-to-integer", pinned, symbol, run, message);
  }
});
