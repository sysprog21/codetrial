import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
} from "./compiler-explorer-fixture.js";

const SYMBOLS = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

const toRoman = (table) => (num) => {
  let out = "";
  for (const [value, symbol] of table) {
    while (num >= value) {
      out += symbol;
      num -= value;
    }
  }
  return out;
};

const without = (missing) =>
  toRoman(SYMBOLS.filter(([, symbol]) => symbol !== missing));

test("integer-to-roman cases need every subtractive pair", () => {
  // A table missing any one pair must fail some built-in case, so an edit to
  // the cases that drops the only use of a pair fails here, whichever it is.
  for (const [, pair] of SYMBOLS.filter(([, symbol]) => symbol.length === 2)) {
    assertRejectsSome(
      "integer-to-roman",
      without(pair),
      `a table without ${pair} must fail a built-in case`,
    );
  }
  // Until it gained 444, no case had 4 in the hundreds place, so a table
  // without CD wrote CCCC for 400 and still passed them all.
  assertRejects(
    "integer-to-roman",
    "fours in three places",
    without("CD"),
    "a table without CD must not pass",
  );
  assertSolves(
    "integer-to-roman",
    toRoman(SYMBOLS),
    (label) => `the full table must pass "${label}"`,
  );
});
