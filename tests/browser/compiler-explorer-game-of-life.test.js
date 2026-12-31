import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  corners,
  rejectingLabels,
  sides,
} from "./compiler-explorer-fixture.js";

const problem = "game-of-life";
const staircase = "staircase of live cells";

// One tick in which `alive` decides a cell's next state from its current state
// and its count of live neighbours.
const tick = (alive) => (board) => {
  const before = structuredClone(board);
  const steps = [...sides, ...corners];
  before.forEach((row, r) =>
    row.forEach((cell, c) => {
      const live = steps.filter(([dr, dc]) => before[r + dr]?.[c + dc]).length;
      board[r][c] = Number(alive(cell, live));
    }),
  );
  return board;
};
const survivesWhen = (survives) =>
  tick((cell, live) => (cell ? survives(live) : live === 3));
const capped = (cap) => survivesWhen((live) => live >= 2 && live <= cap);

test("game-of-life cases accept a cap of three neighbours", () => {
  assertSolves(problem, capped(3), (label) => `the rule must pass "${label}"`);
});

// A cell has at most eight neighbours, so a cap of eight is no upper limit.
for (const cap of [4, 5, 6, 7, 8]) {
  test(`game-of-life cases reject a cap of ${cap} neighbours`, () => {
    assert.deepEqual(rejectingLabels(problem, capped(cap)), [staircase]);
  });
}

// Each of the 511 wrong sets of live counts that let a cell survive.
test("game-of-life cases reject every other survival rule", () => {
  for (let bits = 0; bits < 512; bits++) {
    if (bits === 0b1100) continue;
    const counts = [...Array(9).keys()].filter((n) => (bits >> n) & 1);
    const solve = survivesWhen((live) => counts.includes(live));
    assert.notDeepEqual(rejectingLabels(problem, solve), [], `${counts}`);
  }
});

test("game-of-life cases reject overcrowding at exactly four neighbours", () => {
  const solve = survivesWhen((live) => live >= 2 && live !== 4);
  assert.deepEqual(rejectingLabels(problem, solve), [staircase]);
});

test("game-of-life cases reject a 3x3 sum of four for a dead cell", () => {
  const solve = tick((cell, live) => [3, 4].includes(cell + live));
  assert.deepEqual(rejectingLabels(problem, solve), [
    staircase,
    "four neighbours give no birth",
  ]);
});
