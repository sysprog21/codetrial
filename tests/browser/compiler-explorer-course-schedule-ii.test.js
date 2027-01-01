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

// The order Kahn's algorithm reaches from the queue `ready`, which leaves out
// every migration that never became ready.
const drain = ({ after, waiting }, ready) => {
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

// The order Kahn's algorithm reaches from every migration without
// dependencies.
const reached = (count, dependencies) => {
  const edges = graph(count, dependencies);
  const { waiting } = edges;
  return drain(
    edges,
    [...waiting.keys()].filter((m) => waiting[m] === 0),
  );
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

// DFS from the migrations without dependencies that keeps only a visited
// flag, so it never sees a loop and relies on the count of migrations reached.
const visitedOnly = (count, dependencies) => {
  const { after, waiting } = graph(count, dependencies);
  const seen = Array(count).fill(false);
  const finished = [];
  const visit = (migration) => {
    if (seen[migration]) return;
    seen[migration] = true;
    for (const next of after[migration]) visit(next);
    finished.push(migration);
  };
  for (const m of waiting.keys()) if (waiting[m] === 0) visit(m);
  return finished.length === count ? finished.reverse() : [];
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

// Kahn's algorithm over only the migrations some dependency names, which
// returns every migration when there are no dependencies.
const fromPairs = (count, dependencies) => {
  if (!dependencies.length) return [...Array(count).keys()];
  const named = [...new Set(dependencies.flat())];
  const edges = graph(count, dependencies);
  const order = drain(
    edges,
    named.filter((m) => edges.waiting[m] === 0),
  );
  return order.length === named.length ? order : [];
};

// Kahn's algorithm that accepts an order with one migration left out.
const oneUnplaced = (count, dependencies) => {
  const order = reached(count, dependencies);
  return order.length >= count - 1 ? order : [];
};

// Kahn's algorithm that seeds its queue with only the first migration without
// dependencies.
const firstReadyOnly = (count, dependencies) => {
  const edges = graph(count, dependencies);
  const first = edges.waiting.indexOf(0);
  const order = drain(edges, first < 0 ? [] : [first]);
  return order.length === count ? order : [];
};

// Kahn's algorithm behind a mutual-pair guard that returns every migration
// when none is ready.
const noneReadyAll = pairGuard((count, dependencies) => {
  const order = reached(count, dependencies);
  if (!order.length) return [...Array(count).keys()];
  return order.length === count ? order : [];
});

// DFS that returns [] when no migration is ready and, as undirected cycle
// detection does, skips the edge back to the migration it came from.
const parentSkip = (count, dependencies) => {
  const { after, waiting } = graph(count, dependencies);
  if (!waiting.includes(0)) return [];
  const state = Array(count).fill(0);
  const finished = [];
  const visit = (migration, parent) => {
    if (state[migration] === 2) return true;
    if (state[migration] === 1) return false;
    state[migration] = 1;
    for (const next of after[migration]) {
      if (next !== parent && !visit(next, migration)) return false;
    }
    state[migration] = 2;
    finished.push(migration);
    return true;
  };
  return [...waiting.keys()].every((m) => visit(m, -1))
    ? finished.reverse()
    : [];
};

// Kahn's algorithm that accepts an order with more than half of the migrations
// placed.
const halfPlaced = (count, dependencies) => {
  const order = reached(count, dependencies);
  return order.length * 2 > count ? order : [];
};

// A correct cycle check, then the migrations sorted by how many dependencies
// each has.
const byDependencyCount = (count, dependencies) => {
  if (kahn(count, dependencies).length !== count) return [];
  const { waiting } = graph(count, dependencies);
  return [...waiting.keys()].sort((a, b) => waiting[a] - waiting[b]);
};

// A correct cycle check, then the migrations sorted by how many migrations
// depend on each, most first.
const byDependentCount = (count, dependencies) => {
  if (kahn(count, dependencies).length !== count) return [];
  const { after } = graph(count, dependencies);
  return [...after.keys()].sort((a, b) => after[b].length - after[a].length);
};

const freeLoop = "loop beside a free migration";
const longLoop = "three-migration loop";
const freeLongLoop = "loop of three beside a free migration";
const unlisted = "migration outside every dependency";
const selfLoop = "migration requires itself";
const added = [freeLoop, longLoop, freeLongLoop, unlisted, selfLoop];

const regressions = [
  [
    "Kahn's algorithm without the completeness check",
    reached,
    [freeLoop, freeLongLoop, selfLoop],
  ],
  [
    "DFS only from migrations without dependencies",
    dfs(true),
    [freeLoop, freeLongLoop],
  ],
  ["DFS that keeps only a visited flag", visitedOnly, [selfLoop]],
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
  [
    "Kahn's algorithm over only the migrations a dependency names",
    fromPairs,
    [unlisted],
  ],
  [
    "Kahn's algorithm that accepts one migration left out",
    oneUnplaced,
    [selfLoop],
  ],
  [
    "Kahn's algorithm seeded with only the first migration without dependencies",
    firstReadyOnly,
    [unlisted],
  ],
  [
    "a mutual-pair guard that returns every migration when none is ready",
    noneReadyAll,
    [longLoop],
  ],
  ["DFS that skips the edge back to its parent", parentSkip, [freeLoop]],
  [
    "Kahn's algorithm that accepts more than half of the migrations placed",
    halfPlaced,
    [selfLoop],
  ],
  [
    "a cycle check, then migrations sorted by dependency count",
    byDependencyCount,
    [unlisted],
  ],
  [
    "a cycle check, then migrations sorted by dependent count",
    byDependentCount,
    [unlisted],
  ],
];

test("course-schedule-ii appends cases in order and each alone rejects a pinned solver", () => {
  assert.deepEqual(
    judges["course-schedule-ii"].cases.slice(5).map(({ label }) => label),
    added,
  );
  const rejected = regressions.map(([, solver]) =>
    rejectingLabels("course-schedule-ii", solver),
  );
  for (const label of added) {
    assert.ok(
      rejected.some((labels) => labels.length === 1 && labels[0] === label),
      `"${label}" must be the only case that rejects some pinned solver`,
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
