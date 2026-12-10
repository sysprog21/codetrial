import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
} from "./compiler-explorer-fixture.js";

const cell = (board, square) => {
  const n = board.length;
  const row = Math.floor((square - 1) / n);
  const col = (square - 1) % n;
  return board[n - 1 - row][row % 2 ? n - 1 - col : col];
};

// Exact-turn sets avoid the reference's visited-state bookkeeping.
const search = (board, hops, again = () => true) => {
  const finish = board.length ** 2;
  let reachable = new Set([1]);
  // A shortest route cannot revisit a square, so it takes fewer than n*n turns.
  for (let turn = 1; turn < finish; turn += 1) {
    const next = new Set();
    for (const square of reachable) {
      const end = Math.min(square + 6, finish);
      for (let landing = square + 1; landing <= end; landing += 1) {
        let destination = landing;
        for (let hop = 0; hop < hops; hop += 1) {
          const portal = cell(board, destination);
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

test("snakes-and-ladders cases reject portal chaining and premature visits", () => {
  const problem = "snakes-and-ladders";
  const forward = "portal lands on another portal";
  const backward = "portal lands on a portal leading back";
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
    (board) => search(board, 2, (from, to) => to < from),
    "a turn must not take a back-leading second portal",
  );

  for (const hops of [2, 3, Infinity]) {
    for (const [which, again] of [
      ["every further one", () => true],
      ["only forward-leading further ones", (from, to) => to > from],
      ["only back-leading further ones", (from, to) => to < from],
    ]) {
      assertRejectsSome(
        problem,
        (board) => search(board, Math.min(hops, board.length ** 2), again),
        `a turn taking up to ${hops} portals, ${which}, must fail`,
      );
    }
  }
});
