import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const adjacency = (moduleCount, requirements, options = {}) => {
  const after = Array.from({ length: moduleCount }, () => []);
  const edges = options.lastPrerequisiteOnly
    ? new Map(requirements)
    : requirements;
  for (const [course, prerequisite] of edges) {
    if (options.skipSelf && moduleCount > 1 && course === prerequisite)
      continue;
    const from = options.reverse ? course : prerequisite;
    const to = options.reverse ? prerequisite : course;
    if (options.lastOutgoingOnly) after[from] = [];
    after[from].push(to);
  }

  return after;
};

const prerequisiteCounts = (moduleCount, requirements) => {
  const indegree = Array(moduleCount).fill(0);
  for (const [course] of requirements) indegree[course]++;
  return indegree;
};

const solve =
  (options = {}) =>
  (moduleCount, requirements) => {
    const after = adjacency(moduleCount, requirements, options);
    const done = options.keepFinished ? null : new Set();
    function visit(course, path) {
      if (done?.has(course)) return true;
      if (path.has(course)) return false;
      path.add(course);
      for (const next of after[course]) {
        if (options.breakOnFinished && done?.has(next)) break;
        if (!visit(next, path)) return false;
        if (options.firstOutgoingOnly) break;
      }
      done?.add(course);
      if (!options.keepFinished) path.delete(course);
      return true;
    }

    if (options.onlyZero) return visit(0, new Set());
    if (options.rootsOnly) {
      const indegree = prerequisiteCounts(moduleCount, requirements);
      const roots = [...after.keys()].filter((c) => indegree[c] === 0);
      return roots.length > 0 && roots.every((root) => visit(root, new Set()));
    }
    const starts = options.requirementBound
      ? after.slice(0, requirements.length)
      : after;
    return starts.every((_, course) => visit(course, new Set()));
  };

const unless = (guard, answer) => (moduleCount, requirements) =>
  guard(moduleCount, requirements)
    ? answer
    : solve()(moduleCount, requirements);

const singleGroupOnly = (moduleCount, requirements) => {
  if (!requirements.length) return true;
  const neighbors = adjacency(moduleCount, requirements);
  for (const [course, prerequisite] of requirements) {
    neighbors[course].push(prerequisite);
  }
  const seen = new Set([requirements[0][0]]);
  for (const course of seen) {
    for (const next of neighbors[course]) seen.add(next);
  }
  return (
    neighbors.every((edges, course) => !edges.length || seen.has(course)) &&
    solve()(moduleCount, requirements)
  );
};

const shortCyclesOnly = (moduleCount, requirements) => {
  const after = adjacency(moduleCount, requirements);
  return !after.some((neighbors, start) =>
    neighbors.some(
      (next) =>
        next === start ||
        after[next].some(
          (third) => third === start || after[third].includes(start),
        ),
    ),
  );
};

const inOrder = (_, requirements) =>
  requirements.every(([course, prerequisite]) => course > prerequisite);

const singlePass = (moduleCount, requirements) => {
  const indegree = prerequisiteCounts(moduleCount, requirements);
  for (const [course, prerequisite] of requirements) {
    if (indegree[prerequisite] === 0) indegree[course]--;
  }
  return indegree.every((count) => count === 0);
};

const earlyReturn = (reverse) => (moduleCount, requirements) => {
  const after = adjacency(moduleCount, requirements, { reverse });
  const state = Array(moduleCount).fill(0);
  function visit(course) {
    state[course] = 1;
    for (const next of after[course]) {
      if (state[next] === 1) return false;
      if (state[next] === 0) return visit(next);
    }
    state[course] = 2;
    return true;
  }
  return after.every((_, course) => state[course] !== 0 || visit(course));
};

const ascendingSweep = (moduleCount, requirements) => {
  const indegree = prerequisiteCounts(moduleCount, requirements);
  const after = adjacency(moduleCount, requirements);
  for (let course = 0; course < moduleCount; course++) {
    if (indegree[course] !== 0) continue;
    for (const next of after[course]) indegree[next]--;
  }
  return indegree.every((count) => count === 0);
};

const kahn =
  (options = {}) =>
  (moduleCount, requirements) => {
    const indegree = prerequisiteCounts(moduleCount, requirements);
    const after = adjacency(moduleCount, requirements);
    const firstRoot = indegree.findIndex(
      (count, c) => count === 0 && after[c].length > 0,
    );
    const ready = [...indegree.keys()].filter((c) => {
      if (indegree[c] === 0 && after[c].length === 0) return true;
      if (options.seedZero) return c === 0;
      if (options.firstRootOnly) return c === firstRoot;
      return indegree[c] === 0;
    });
    let completed = 0;
    while (ready.length) {
      const course = ready.pop();
      completed++;
      for (const next of after[course]) {
        indegree[next]--;
        if (indegree[next] === 0) ready.push(next);
      }
    }
    return options.allowOneUnfinished
      ? completed >= moduleCount - 1
      : completed === moduleCount;
  };

test("course-schedule accepts DFS from every module with a path set", () => {
  assertSolves(
    "course-schedule",
    solve(),
    (label) => `a DFS from every module must pass "${label}"`,
  );
});

test("course-schedule accepts Kahn traversal from all roots", () => {
  assertSolves(
    "course-schedule",
    kahn(),
    (label) => `Kahn traversal must pass "${label}"`,
  );
});

const added = [
  "cycle in a separate group of modules",
  "paths converge without a cycle",
  "module requires itself",
  "module 0 follows module 1",
  "nine modules with five requirements",
  "four modules with six requirements",
  "three modules with two requirements",
  "six modules with three requirements",
  "three modules without requirements",
];
const [
  separateCycle,
  diamond,
  selfLoop,
  zeroAfterOne,
  fourCycle,
  dense,
  mixed,
  independentGroups,
  noRequirements,
] = added;

const regressions = [
  [
    "three-state DFS returning after the first unvisited dependent",
    earlyReturn(false),
    [zeroAfterOne],
  ],
  [
    "three-state DFS returning after the first unvisited prerequisite",
    earlyReturn(true),
    [zeroAfterOne],
  ],
  [
    "DFS that accepts every single module",
    unless((n) => n === 1, true),
    [selfLoop],
  ],
  [
    "requiring module 0 to be a root",
    unless((_, r) => r.some(([course]) => course === 0), false),
    [zeroAfterOne],
  ],
  [
    "DFS that requires an edge for multiple modules",
    unless((n, r) => n > 1 && !r.length, false),
    [noRequirements],
  ],
  [
    "requiring all non-isolated modules to be connected",
    singleGroupOnly,
    [independentGroups],
  ],
  [
    "DFS that requires module 0 in nonempty requirements",
    unless(
      (_, r) => r.length > 0 && !r.some((pair) => pair.includes(0)),
      false,
    ),
    [independentGroups],
  ],
  [
    "DFS that skips self-edges in larger graphs",
    solve({ skipSelf: true }),
    [mixed],
  ],
  [
    "checking only cycles of length at most three",
    shortCyclesOnly,
    [fourCycle],
  ],
  [
    "DFS that rejects more edges than modules",
    unless((n, r) => r.length > n, false),
    [dense],
  ],
  [
    "DFS from module 0 alone",
    solve({ onlyZero: true }),
    [separateCycle, fourCycle, mixed],
  ],
  ["DFS from roots only", solve({ rootsOnly: true }), [fourCycle, mixed]],
  [
    "DFS bounded by the number of requirements",
    solve({ requirementBound: true }),
    [fourCycle, mixed],
  ],
  [
    "DFS toward prerequisites bounded by the number of requirements",
    solve({ requirementBound: true, reverse: true }),
    [fourCycle, mixed],
  ],
  [
    "DFS that stops at a finished neighbor",
    solve({ breakOnFinished: true }),
    [separateCycle],
  ],
  [
    "DFS that keeps finished modules on the path",
    solve({ keepFinished: true }),
    [diamond, dense],
  ],
  [
    "DFS that follows only the first outgoing edge",
    solve({ firstOutgoingOnly: true }),
    [separateCycle],
  ],
  [
    "DFS that keeps only the last outgoing edge",
    solve({ lastOutgoingOnly: true }),
    [separateCycle],
  ],
  [
    "DFS that keeps only the last prerequisite",
    solve({ lastPrerequisiteOnly: true }),
    [separateCycle],
  ],
  [
    "assuming module numbers give a valid order",
    inOrder,
    [diamond, zeroAfterOne],
  ],
  [
    "Kahn traversal that scans modules once in ascending order",
    ascendingSweep,
    [zeroAfterOne],
  ],
  ["Kahn traversal that scans requirements only once", singlePass, [diamond]],
  [
    "Kahn traversal that allows one unfinished module",
    kahn({ allowOneUnfinished: true }),
    [selfLoop, mixed],
  ],
  [
    "Kahn traversal seeded with module 0 and isolated modules",
    kahn({ seedZero: true }),
    [diamond, zeroAfterOne, independentGroups],
  ],
  [
    "Kahn traversal seeded with only the first root with outgoing edges and isolated modules",
    kahn({ firstRootOnly: true }),
    [diamond, independentGroups],
  ],
];

test("course-schedule appends cases in order and each catches a distinct fault", () => {
  assert.deepEqual(
    judges["course-schedule"].cases.slice(5).map(({ label }) => label),
    added,
  );
  for (const label of added) {
    assert.ok(
      regressions.some(
        ([, , labels]) => labels.length === 1 && labels[0] === label,
      ),
      `"${label}" must be the sole rejection for some solver`,
    );
  }
});

for (const [name, solver, labels] of regressions) {
  test(`course-schedule rejects ${name}`, () => {
    assert.ok(labels.length > 0);
    assert.deepEqual(rejectingLabels("course-schedule", solver), labels);
  });
}
