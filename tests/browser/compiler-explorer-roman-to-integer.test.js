import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
} from "./compiler-explorer-fixture.js";

const VALUES = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const PAIRS = { IV: 4, IX: 9, XL: 40, XC: 90, CD: 400, CM: 900 };

const fromRoman = (pairs) => (s) => {
  let total = 0;
  for (let i = 0; i < s.length;) {
    const pair = s.slice(i, i + 2);
    if (pair in pairs) {
      total += pairs[pair];
      i += 2;
    } else {
      total += VALUES[s[i]];
      i += 1;
    }
  }
  return total;
};

const without = (missing) =>
  Object.fromEntries(
    Object.entries(PAIRS).filter(([pair]) => pair !== missing),
  );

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
  assertSolves(
    "roman-to-integer",
    fromRoman(PAIRS),
    (label) => `the full pair table must pass "${label}"`,
  );
});
