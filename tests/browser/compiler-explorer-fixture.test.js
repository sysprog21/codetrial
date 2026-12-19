// The helpers in compiler-explorer-fixture.js that the judge suites trust.
//
// A suite that loops over `orders(sides)` checks a wrong search in each order
// it gets back, and only those. An `orders` that dropped an order, repeated
// one, or added a step to one would leave that loop green while it checked
// fewer than the real orders.

import { test } from "node:test";
import assert from "node:assert/strict";

import { orders, sides } from "./compiler-explorer-fixture.js";

test("orders gives every order of the steps, each once", () => {
  const steps = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const every = orders(sides);
  assert.deepEqual(sides, steps, "orders leaves its argument as it was");
  const sorted = [...steps].sort();
  assert.equal(every.length, 24, "every order of the four steps");
  assert.equal(
    new Set(every.map((order) => JSON.stringify(order))).size,
    every.length,
    "each order once",
  );
  for (const order of every)
    assert.deepEqual(
      [...order].sort(),
      sorted,
      "each order uses each of the four steps once",
    );
});
