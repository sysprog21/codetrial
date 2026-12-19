import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

// Follow each prerequisite to the modules it unlocks. Each shortcut
// changes one rule of the same DFS.
const solve =
  (options = {}) =>
  (moduleCount, requirements) => {
    const after = Array.from({ length: moduleCount }, () => []);
    const edges = options.lastPrerequisiteOnly
      ? new Map(requirements)
      : requirements;
    for (const [course, prerequisite] of edges) {
      if (options.lastOutgoingOnly) after[prerequisite] = [];
      after[prerequisite].push(course);
    }

    const done = options.breakOnFinished ? new Set() : null;
    function visit(course, path) {
      if (done?.has(course)) return true;
      if (path.has(course)) return false;
      path.add(course);
      for (const next of after[course]) {
        if (done?.has(next)) break;
        if (!visit(next, path)) return false;
        if (options.firstOutgoingOnly) break;
      }
      done?.add(course);
      if (!options.keepFinished) path.delete(course);
      return true;
    }

    if (options.onlyZero) return visit(0, new Set());
    if (options.rootsOnly) {
      const dependent = new Set(requirements.map(([course]) => course));
      const roots = [...after.keys()].filter((c) => !dependent.has(c));
      return roots.length > 0 && roots.every((root) => visit(root, new Set()));
    }
    const starts = options.requirementBound
      ? after.slice(0, requirements.length)
      : after;
    return starts.every((_, course) => visit(course, new Set()));
  };

test("course-schedule accepts DFS from every module with a path set", () => {
  assertSolves(
    "course-schedule",
    solve(),
    (label) => `a DFS from every module must pass "${label}"`,
  );
});

const inOrder = (_, requirements) =>
  requirements.every(([course, prerequisite]) => course > prerequisite);

const singlePass = (moduleCount, requirements) => {
  const indegree = Array(moduleCount).fill(0);
  for (const [course] of requirements) indegree[course]++;
  for (const [course, prerequisite] of requirements) {
    if (indegree[prerequisite] === 0) indegree[course]--;
  }
  return indegree.every((count) => count === 0);
};

const kahn = (options) => (moduleCount, requirements) => {
  const indegree = Array(moduleCount).fill(0);
  const after = Array.from({ length: moduleCount }, () => []);
  for (const [course, prerequisite] of requirements) {
    indegree[course]++;
    after[prerequisite].push(course);
  }
  const ready = [...indegree.keys()].filter((c) =>
    options.seedZero
      ? c === 0 || (indegree[c] === 0 && after[c].length === 0)
      : indegree[c] === 0,
  );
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

for (const [name, solver, ...labels] of [
  [
    "DFS from module 0 alone",
    solve({ onlyZero: true }),
    "cycle in a separate group of modules",
    "chain beside a two-module cycle",
    "loop between the last two modules",
  ],
  [
    "DFS from roots only",
    solve({ rootsOnly: true }),
    "chain beside a two-module cycle",
    "loop between the last two modules",
  ],
  [
    "DFS bounded by the number of requirements",
    solve({ requirementBound: true }),
    "loop between the last two modules",
  ],
  [
    "DFS that stops at a finished neighbor",
    solve({ breakOnFinished: true }),
    "loop between the last two modules",
  ],
  [
    "DFS that keeps finished modules on the path",
    solve({ keepFinished: true }),
    "paths converge without a cycle",
  ],
  [
    "DFS that follows only the first outgoing edge",
    solve({ firstOutgoingOnly: true }),
    "cycle in a separate group of modules",
    "loop between the last two modules",
  ],
  [
    "DFS that keeps only the last outgoing edge",
    solve({ lastOutgoingOnly: true }),
    "cycle in a separate group of modules",
  ],
  [
    "DFS that keeps only the last prerequisite",
    solve({ lastPrerequisiteOnly: true }),
    "cycle in a separate group of modules",
  ],
  [
    "assuming module numbers give a valid order",
    inOrder,
    "paths converge without a cycle",
    "module 0 follows module 1",
  ],
  [
    "Kahn traversal that scans requirements only once",
    singlePass,
    "paths converge without a cycle",
  ],
  [
    "Kahn traversal that allows one unfinished module",
    kahn({ allowOneUnfinished: true }),
    "module requires itself",
  ],
  [
    "Kahn traversal seeded with module 0 and isolated modules",
    kahn({ seedZero: true }),
    "module 0 follows module 1",
  ],
]) {
  test(`course-schedule rejects ${name}`, () => {
    assert.deepEqual(rejectingLabels("course-schedule", solver), labels);
  });
}
