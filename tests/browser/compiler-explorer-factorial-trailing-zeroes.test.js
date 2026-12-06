import { test } from "node:test";
import assert from "node:assert/strict";
import {
  judges,
  pinnedCase,
  assertRejects,
} from "./compiler-explorer-fixture.js";

test("factorial-trailing-zeroes checks repeated factors across the input range", () => {
  const problem = "factorial-trailing-zeroes";
  // Count individual factors independently of the usual repeated-division solution.
  for (const { input, expected } of judges[problem].cases) {
    const [n] = input;
    let factors = 0;
    for (let multiple = 5; multiple <= n; multiple += 5) {
      for (let value = multiple; value % 5 === 0; value /= 5) factors++;
    }
    assert.equal(factors, expected, `trailing zero count for ${n}`);
  }
  // Each wrong solution names itself from the same argument that shapes it.
  const termwise = (name, take) => ({
    name,
    solve: (n) => {
      let total = 0;
      for (let power = 5; power <= n; power *= 5) {
        total += take(n / power, power);
      }
      return total;
    },
  });
  const through = (limit) =>
    termwise(`stopping at ${limit}`, (term, power) =>
      power <= limit ? Math.floor(term) : 0,
    );
  const roundAt = (roundedPower) =>
    termwise(`rounding the ${roundedPower} term`, (term, power) =>
      power === roundedPower ? Math.round(term) : Math.floor(term),
    );
  const roundHigherPowers = termwise("rounding higher powers", (term, power) =>
    power === 5 ? Math.floor(term) : Math.round(term),
  );
  // Truncating the running product discards twos needed by the five factors of five at 3125.
  const truncatedProduct = (modulus) => ({
    name: `keeping the product modulo ${modulus}`,
    solve: (n) => {
      let zeros = 0;
      let product = 1;
      for (let i = 2; i <= n; i++) {
        product *= i;
        while (product % 10 === 0) {
          product /= 10;
          zeros++;
        }
        product %= modulus;
      }
      return zeros;
    },
  });
  for (const [label, n, { name, solve }, wrongCount] of [
    ["medium scheduling batch", 125, through(25), 30],
    ["maximum job count", 10000, through(625), 2496],
    ["one fewer scheduled job", 124, roundHigherPowers, 29],
    ["two hundred scheduled jobs", 200, roundAt(125), 50],
    ["thousand scheduled jobs", 1000, roundAt(625), 250],
    ["half capacity", 5000, roundAt(3125), 1250],
    ["large odd batch", 3125, truncatedProduct(1000), 779],
    ["large odd batch", 3125, truncatedProduct(10000), 780],
  ]) {
    assert.deepEqual(pinnedCase(problem, label).input, [n], label);
    assert.equal(
      solve(n),
      wrongCount,
      `${name} must return ${wrongCount} at ${n}`,
    );
    const message = `"${label}" must reject ${name} (returns ${wrongCount} at ${n})`;
    assertRejects(problem, label, solve, message);
  }
});
