import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
} from "./compiler-explorer-fixture.js";

const cell = (board, square, reversed = (row) => row % 2 === 1) => {
  const n = board.length;
  const row = Math.floor((square - 1) / n);
  const col = (square - 1) % n;
  return board[n - 1 - row][reversed(row, n) ? n - 1 - col : col];
};

// Exact-turn sets avoid the reference's visited-state bookkeeping.
const search = (
  board,
  hops,
  {
    start = 1,
    lowestRoll = 1,
    highestRoll = 6,
    again = () => true,
    reversed,
  } = {},
) => {
  const finish = board.length ** 2;
  let reachable = new Set([start]);
  // A shortest route cannot revisit a square, so it takes fewer than n*n turns.
  for (let turn = 1; turn < finish; turn += 1) {
    const next = new Set();
    for (const square of reachable) {
      const end = Math.min(square + highestRoll, finish);
      for (let landing = square + lowestRoll; landing <= end; landing += 1) {
        let destination = landing;
        for (let hop = 0; hop < hops; hop += 1) {
          const portal = cell(board, destination, reversed);
          if (portal === -1 || (hop > 0 && !again(destination, portal))) break;
          destination = portal;
        }
        next.add(destination);
      }
    }
    if (next.has(finish)) return turn;
    reachable = next;
  }
  return -1;
};

const skipVisitedLanding = (board) => {
  const finish = board.length ** 2;
  const visited = new Set([1]);
  const queue = [[1, 0]];
  for (const [square, turns] of queue) {
    for (
      let landing = square + 1;
      landing <= Math.min(square + 6, finish);
      landing += 1
    ) {
      if (visited.has(landing)) continue;
      const portal = cell(board, landing);
      const destination = portal === -1 ? landing : portal;
      if (destination === finish) return turns + 1;
      if (!visited.has(destination)) queue.push([destination, turns + 1]);
      visited.add(landing).add(destination);
    }
  }
  return -1;
};

test("snakes-and-ladders cases reject wrong starts, rolls, row order and portal handling", () => {
  const problem = "snakes-and-ladders";
  const forward = "portal lands on another portal";
  const backward = "portal lands on a portal leading back";
  const seventh = "seventh square leads to the finish";
  const resting = "token rests on a portal";
  const third = "third square leads to the finish";
  assertSolves(
    problem,
    (board) => search(board, 1),
    (name) => `one portal per turn must solve "${name}"`,
  );
  assertRejects(
    problem,
    forward,
    skipVisitedLanding,
    "a roll onto a square first reached by a portal must still take that square's portal",
  );
  assertRejects(
    problem,
    backward,
    (board) => search(board, 2, { again: (from, to) => to < from }),
    "a turn must not take a back-leading second portal",
  );
  for (const [label, options, message] of [
    [backward, { highestRoll: 5 }, "a roll of 6 must be allowed"],
    [seventh, { highestRoll: 5 }, "a roll of 6 must reach the seventh square"],
    [seventh, { start: 0 }, "the token must start on square 1"],
    [resting, { lowestRoll: 0 }, "a roll of 0 must not be allowed"],
    [
      third,
      { reversed: (row, n) => (n - 1 - row) % 2 === 0 },
      "a row's direction must not depend on its index from the top",
    ],
  ]) {
    assertRejects(
      problem,
      label,
      (board) => search(board, 1, options),
      message,
    );
  }
  for (const options of [{ start: 2 }, { lowestRoll: 2 }, { highestRoll: 7 }]) {
    assertRejectsSome(
      problem,
      (board) => search(board, 1, options),
      `a search with ${JSON.stringify(options)} must fail`,
    );
  }

  for (const hops of [2, 3, Infinity]) {
    for (const [which, again] of [
      ["every further one", () => true],
      ["only forward-leading further ones", (from, to) => to > from],
      ["only back-leading further ones", (from, to) => to < from],
    ]) {
      assertRejectsSome(
        problem,
        (board) => search(board, Math.min(hops, board.length ** 2), { again }),
        `a turn taking up to ${hops} portals, ${which}, must fail`,
      );
    }
  }
});
