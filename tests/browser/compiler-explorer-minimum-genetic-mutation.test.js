import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pinnedCase,
  assertRejects,
  assertSolves,
} from "./compiler-explorer-fixture.js";

test("minimum-genetic-mutation cases require shortest approved paths", async (t) => {
  const problem = "minimum-genetic-mutation";
  const label = "separate target and neighboring constructs";
  const oneEditApart = (left, right) =>
    [...left].filter((base, index) => base !== right[index]).length === 1;
  const distanceOnly = (current, target, approved) => {
    if (current === target) return 0;
    if (!approved.includes(target)) return -1;
    return [...current].filter((base, i) => base !== target[i]).length;
  };
  const firstPath = (current, target, approved) => {
    const remaining = new Set(approved);
    remaining.delete(current);
    const visit = (gene) => {
      if (gene === target) return 0;
      const neighbors = approved.filter(
        (next) => [...gene].filter((base, i) => base !== next[i]).length === 1,
      );
      for (const next of neighbors) {
        if (!remaining.delete(next)) continue;
        const steps = visit(next);
        if (steps >= 0) return steps + 1;
      }
      return -1;
    };
    return visit(current);
  };
  const stepsPerPop = (current, target, approved) => {
    const remaining = new Set(approved);
    remaining.delete(current);
    const queue = [current];
    let steps = 0;
    for (const gene of queue) {
      if (gene === target) return steps;
      steps += 1;
      for (let i = 0; i < gene.length; i++) {
        for (const base of "ACGT") {
          const next = gene.slice(0, i) + base + gene.slice(i + 1);
          if (remaining.delete(next)) queue.push(next);
        }
      }
    }
    return -1;
  };
  const noVisited = (current, target, approved) => {
    if (current === target) return 0;
    if (!approved.includes(target)) return -1;
    const queue = [[current, 0]];
    for (let head = 0; head < queue.length; head++) {
      // Stop a cycling solution without returning a valid unreachable answer.
      if (head === 10000) return null;
      const [gene, steps] = queue[head];
      if (gene === target) return steps;
      for (const next of approved) {
        if (oneEditApart(gene, next)) queue.push([next, steps + 1]);
      }
    }
    return -1;
  };
  const parentOnly = (current, target, approved) => {
    if (current === target) return 0;
    if (!approved.includes(target)) return -1;
    const queue = [[current, 0, null]];
    for (let head = 0; head < queue.length; head++) {
      if (head === 10000) return null;
      const [gene, steps, prev] = queue[head];
      if (gene === target) return steps;
      for (const next of approved) {
        if (next !== prev && oneEditApart(gene, next))
          queue.push([next, steps + 1, gene]);
      }
    }
    return -1;
  };
  const shortestPath = (current, target, approved) => {
    const remaining = new Set(approved);
    remaining.delete(current);
    const queue = [[current, 0]];
    for (let head = 0; head < queue.length; head++) {
      const [gene, steps] = queue[head];
      if (gene === target) return steps;
      for (const next of remaining) {
        if (oneEditApart(gene, next)) {
          remaining.delete(next);
          queue.push([next, steps + 1]);
        }
      }
    }
    return -1;
  };
  for (const caseLabel of [
    "approved target without intermediate constructs",
    "three approved constructs",
  ]) {
    await t.test(caseLabel, () => {
      assertRejects(
        problem,
        caseLabel,
        distanceOnly,
        `"${caseLabel}" must reject counting only differing characters`,
      );
    });
  }
  for (const [description, solve] of [
    ["BFS without visited tracking", noVisited],
    ["BFS that only skips the previous construct", parentOnly],
  ]) {
    await t.test(description, () => {
      const row = pinnedCase(problem, label);
      assert.equal(
        solve(...structuredClone(row.input)),
        null,
        `"${label}" must make ${description} reach the step limit`,
      );
      assertRejects(
        problem,
        label,
        solve,
        `"${label}" must reject ${description}`,
      );
    });
  }
  const later = "shorter route through a later construct";
  for (const wrong of [firstPath, stepsPerPop]) {
    await t.test(`${later}: ${wrong.name}`, () => {
      assertRejects(
        problem,
        later,
        wrong,
        `"${later}" must reject ${wrong.name}`,
      );
    });
  }
  assertSolves(
    problem,
    shortestPath,
    (caseLabel) => `"${caseLabel}" must accept BFS with visited tracking`,
  );
});
