import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  mismatches,
  oneEditApart,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

test("word-ladder can require a step away from the desired name", () => {
  const problem = "word-ladder";
  const bfs = (mode) => (start, end, names) => {
    const remaining = new Set(names);
    remaining.delete(start);
    const queue = [[start, 1]];
    for (const [name, length] of queue) {
      if (name === end) return length;
      const neighbors = [...remaining].filter((next) =>
        oneEditApart(name, next),
      );
      let limit = Infinity;
      if (mode === "prune") limit = mismatches(name, end);
      if (mode === "closest") {
        limit = Math.min(...neighbors.map((next) => mismatches(next, end)));
      }
      for (const next of neighbors) {
        if (mismatches(next, end) > limit) continue;
        remaining.delete(next);
        queue.push([next, length + 1]);
      }
    }
    return 0;
  };

  const closestFirstDfs = (start, end, names) => {
    const visited = new Set();
    const visit = (name, length) => {
      if (name === end) return length;
      if (visited.has(name)) return 0;
      visited.add(name);
      const neighbors = names
        .filter((next) => oneEditApart(name, next))
        .sort((a, b) => mismatches(a, end) - mismatches(b, end));
      for (const next of neighbors) {
        const found = visit(next, length + 1);
        if (found) return found;
      }
      return 0;
    };
    return visit(start, 1);
  };

  const label = "first rename increases mismatches";
  const { input } = pinnedCase(problem, label);
  for (const [mode, solve, wrong] of [
    ["prune", bfs("prune"), 0],
    ["closest", bfs("closest"), 6],
    ["closest-first DFS", closestFirstDfs, 6],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), [label], mode);
    assert.equal(solve(...structuredClone(input)), wrong, mode);
  }
  assertSolves(problem, bfs("all"), (label) => `BFS must pass "${label}"`);
});
