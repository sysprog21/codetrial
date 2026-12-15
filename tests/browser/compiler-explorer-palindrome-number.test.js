import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("palindrome-number rejects incomplete digit comparisons", () => {
  const problem = "palindrome-number";
  const label = "matching endpoints with unequal inner digits";

  const endpointOnly = (x) => {
    if (x < 0) return false;
    const digits = String(x);
    return digits[0] === digits.at(-1);
  };

  const signAndTrailingZeroOnly = (x) => x >= 0 && (x === 0 || x % 10 !== 0);

  for (const solve of [endpointOnly, signAndTrailingZeroOnly]) {
    assert.deepEqual(rejectingLabels(problem, solve), [label]);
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
      "palindrome-number",
      solve,
      (label) => `correct solution must pass "${label}"`,
    );
  }
});
