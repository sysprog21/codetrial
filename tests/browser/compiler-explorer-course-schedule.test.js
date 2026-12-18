import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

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

    function visit(course, path) {
      if (path.has(course)) return false;
      path.add(course);
      for (const next of after[course]) {
        if (!visit(next, path)) return false;
        if (options.firstOutgoingOnly) break;
      }
      if (!options.keepFinished) path.delete(course);
      return true;
    }

    if (options.onlyZero) return visit(0, new Set());
    if (options.rootsOnly) {
      const dependent = new Set(requirements.map(([course]) => course));
      const roots = after
        .map((_, course) => course)
        .filter((c) => !dependent.has(c));
      return roots.length > 0 && roots.every((root) => visit(root, new Set()));
    }
    return after.every((_, course) => visit(course, new Set()));
  };

test("course-schedule accepts DFS from every module with a path set", () => {
  assert.deepEqual(rejectingLabels("course-schedule", solve()), []);
});

for (const [name, options, ...labels] of [
  [
    "DFS from module 0 alone",
    { onlyZero: true },
    "cycle in a separate group of modules",
    "cycle unreachable from any root",
  ],
  [
    "DFS from roots only",
    { rootsOnly: true },
    "cycle unreachable from any root",
  ],
  [
    "DFS that keeps finished modules on the path",
    { keepFinished: true },
    "paths converge without a cycle",
  ],
  [
    "DFS that follows only the first outgoing edge",
    { firstOutgoingOnly: true },
    "cycle in a separate group of modules",
  ],
  [
    "DFS that keeps only the last outgoing edge",
    { lastOutgoingOnly: true },
    "cycle in a separate group of modules",
  ],
  [
    "DFS that keeps only the last prerequisite",
    { lastPrerequisiteOnly: true },
    "cycle in a separate group of modules",
  ],
]) {
  test(`course-schedule rejects ${name}`, () => {
    assert.deepEqual(
      rejectingLabels("course-schedule", solve(options)),
      labels,
    );
  });
}

test("course-schedule rejects assuming module numbers give a valid order", () => {
  const inOrder = (_, requirements) =>
    requirements.every(([course, prerequisite]) => course > prerequisite);
  assert.deepEqual(rejectingLabels("course-schedule", inOrder), [
    "paths converge without a cycle",
  ]);
});
