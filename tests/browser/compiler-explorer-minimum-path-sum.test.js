import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "minimum-path-sum";
const cheapest = (limit) => (grid) => {
  const memo = new Map();
  function visit(r, c, last, left) {
    if (left < 0 || r === grid.length || c === grid[0].length) return Infinity;
    if (r === grid.length - 1 && c === grid[0].length - 1) return grid[r][c];
    const key = [r, c, last, left].join(",");
    if (!memo.has(key)) {
      const right = visit(r, c + 1, "R", left - Number(last === "D"));
      const down = visit(r + 1, c, "D", left - Number(last === "R"));
      memo.set(key, grid[r][c] + Math.min(right, down));
    }
    return memo.get(key);
  }
  return visit(0, 0, "", limit);
};

// The only path that avoids every 9 alternates right and down for five turns.
const staircase = "staircase of ones";
for (const [limit, cost] of [
  [1, 31],
  [2, 23],
  [3, 15],
  [4, 15],
]) {
  test(`minimum-path-sum rejects a turn limit of ${limit}`, () => {
    const solve = cheapest(limit);
    assert.equal(solve(...pinnedCase(problem, staircase).input), cost);
    assert.deepEqual(rejectingLabels(problem, solve), [staircase]);
  });
}

test("minimum-path-sum distinguishes three turns from four", () => {
  const [grid] = pinnedCase(problem, staircase).input;
  const firstThreeRows = grid.slice(0, 3);
  assert.equal(cheapest(3)(firstThreeRows), 14);
  assert.equal(cheapest(4)(firstThreeRows), 6);
});

test("minimum-path-sum accepts unrestricted search", () => {
  assertSolves(
    problem,
    cheapest(Infinity),
    (label) => `full search failed on ${label}`,
  );
});
