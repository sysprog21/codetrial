import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  judges,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

// Each dependency [a, b] runs migration b before migration a.
const graph = (count, dependencies) => {
  const after = Array.from({ length: count }, () => []);
  const waiting = Array(count).fill(0);
  for (const [migration, prerequisite] of dependencies) {
    after[prerequisite].push(migration);
    waiting[migration]++;
  }
  return { after, waiting };
};

// The order Kahn's algorithm reaches, which leaves out every migration that
// never became ready.
const reached = (count, dependencies) => {
  const { after, waiting } = graph(count, dependencies);
  const ready = [...waiting.keys()].filter((m) => waiting[m] === 0);
  const order = [];
  while (ready.length) {
    const migration = ready.shift();
    order.push(migration);
    for (const next of after[migration]) {
      if (--waiting[next] === 0) ready.push(next);
    }
  }
  return order;
};

const kahn = (count, dependencies) => {
  const order = reached(count, dependencies);
  return order.length === count ? order : [];
};

// Three-state DFS from every migration, or with `rootsOnly` only from the
// migrations without dependencies.
const dfs = (rootsOnly) => (count, dependencies) => {
  const { after, waiting } = graph(count, dependencies);
  const state = Array(count).fill(0);
  const finished = [];
  const visit = (migration) => {
    if (state[migration] === 2) return true;
    if (state[migration] === 1) return false;
    state[migration] = 1;
    if (!after[migration].every(visit)) return false;
    state[migration] = 2;
    finished.push(migration);
    return true;
  };
  const starts = [...waiting.keys()].filter(
    (m) => !rootsOnly || waiting[m] === 0,
  );
  return starts.every(visit) ? finished.reverse() : [];
};

const hasMutualPair = (dependencies) => {
  const pairs = new Set(dependencies.map((pair) => pair.join()));
  return dependencies.some(([a, b]) => pairs.has(`${b},${a}`));
};

// Returns [] when two migrations require each other, and otherwise what
// `solve` returns.
const pairGuard = (solve) => (count, dependencies) =>
  hasMutualPair(dependencies) ? [] : solve(count, dependencies);

// Treats a loop as two migrations that require each other, and otherwise runs
// every migration that Kahn's algorithm leaves out after the ones it reached.
const mutualPairsOnly = pairGuard((count, dependencies) => {
  const order = reached(count, dependencies);
  const left = [...Array(count).keys()].filter((m) => !order.includes(m));
  return [...order, ...left];
});

const freeLoop = "loop beside a free migration";
const longLoop = "three-migration loop";
const freeLongLoop = "loop of three beside a free migration";
const added = [freeLoop, longLoop, freeLongLoop];

const regressions = [
  [
    "Kahn's algorithm without the completeness check",
    reached,
    [freeLoop, freeLongLoop],
  ],
  [
    "DFS only from migrations without dependencies",
    dfs(true),
    [freeLoop, freeLongLoop],
  ],
  [
    "a cycle check for mutual pairs only",
    mutualPairsOnly,
    [longLoop, freeLongLoop],
  ],
  [
    "a mutual-pair guard in front of Kahn's algorithm without the completeness check",
    pairGuard(reached),
    [freeLongLoop],
  ],
  [
    "a mutual-pair guard in front of DFS only from migrations without dependencies",
    pairGuard(dfs(true)),
    [freeLongLoop],
  ],
];

test("course-schedule-ii appends cases in order and each rejects a pinned solver", () => {
  assert.deepEqual(
    judges["course-schedule-ii"].cases.slice(5).map(({ label }) => label),
    added,
  );
  for (const label of added) {
    assert.ok(
      regressions.some(([, , labels]) => labels.includes(label)),
      `"${label}" must reject some pinned solver`,
    );
  }
});

for (const [name, solver, labels] of regressions) {
  test(`course-schedule-ii rejects ${name}`, () => {
    assert.deepEqual(rejectingLabels("course-schedule-ii", solver), labels);
  });
}

test("course-schedule-ii accepts Kahn's algorithm and three-state DFS", () => {
  assertSolves(
    "course-schedule-ii",
    kahn,
    (label) => `Kahn's algorithm must pass "${label}"`,
  );
  assertSolves(
    "course-schedule-ii",
    dfs(false),
    (label) => `three-state DFS must pass "${label}"`,
  );
});
