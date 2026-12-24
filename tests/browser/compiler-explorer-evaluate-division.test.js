import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const links = (pairs, ratios, bothWays = true) => {
  const graph = new Map();
  const add = (from, to, ratio) =>
    graph.set(from, [...(graph.get(from) ?? []), [to, ratio]]);
  pairs.forEach(([x, y], i) => {
    add(x, y, ratios[i]);
    if (bothWays) add(y, x, 1 / ratios[i]);
  });
  return graph;
};

const perQuery = (convert) => (pairs, ratios, queries) => {
  const graph = links(pairs, ratios);
  return queries.map(([from, to]) => {
    if (!graph.has(from) || !graph.has(to)) return -1;
    return from === to ? 1 : convert(graph, from, to, pairs, ratios);
  });
};

const depthFirst = (backtrack) =>
  perQuery((graph, from, to) => {
    const seen = new Set();
    const visit = (unit, product) => {
      if (unit === to) return product;
      seen.add(unit);
      for (const [next, ratio] of graph.get(unit)) {
        if (seen.has(next)) continue;
        const found = visit(next, product * ratio);
        if (found !== -1 || !backtrack) return found;
      }
      return -1;
    };
    return visit(from, 1);
  });

// A path longer than the graph has units is going round a loop.
const skipOnlyPrevious = (graph, from, to) => {
  const visit = (unit, previous, product, depth) => {
    if (unit === to) return product;
    if (depth > graph.size) return NaN;
    for (const [next, ratio] of graph.get(unit)) {
      if (next === previous) continue;
      const found = visit(next, unit, product * ratio, depth + 1);
      if (found !== -1) return found;
    }
    return -1;
  };
  return visit(from, null, 1, 1);
};

const search = (graph, from, to) => {
  const seen = new Map([[from, 1]]);
  for (const [unit, product] of seen)
    for (const [next, ratio] of graph.get(unit) ?? [])
      if (!seen.has(next)) seen.set(next, product * ratio);
  return seen.get(to) ?? -1;
};

const oneUnitBetween = (graph, from, to) => {
  for (const [next, ratio] of graph.get(from)) if (next === to) return ratio;
  for (const [middle, first] of graph.get(from))
    for (const [next, second] of graph.get(middle))
      if (next === to) return first * second;
  return -1;
};

const onePass = (graph, from, to, pairs, ratios) => {
  const known = new Map([[from, 1]]);
  pairs.forEach(([x, y], i) => {
    if (known.has(x) && !known.has(y)) known.set(y, known.get(x) * ratios[i]);
    else if (known.has(y) && !known.has(x))
      known.set(x, known.get(y) / ratios[i]);
  });
  return known.get(to) ?? -1;
};

const asWritten = (graph, from, to, pairs, ratios) => {
  const written = links(pairs, ratios, false);
  const forward = search(written, from, to);
  if (forward !== -1) return forward;
  const back = search(written, to, from);
  return back === -1 ? -1 : 1 / back;
};

const floydWarshall = (middleOutermost, sorted) => (pairs, ratios, queries) => {
  const graph = links(pairs, ratios);
  const units = [...graph.keys()];
  if (sorted) units.sort();
  const table = new Map(
    units.map((unit) => [unit, new Map([[unit, 1], ...graph.get(unit)])]),
  );
  const relax = (middle, from, to) => {
    const row = table.get(from);
    if (row.has(to) || !row.has(middle) || !table.get(middle).has(to)) return;
    row.set(to, row.get(middle) * table.get(middle).get(to));
  };
  for (const a of units)
    for (const b of units)
      for (const c of units)
        relax(...(middleOutermost ? [a, b, c] : [c, a, b]));
  return queries.map(([from, to]) => table.get(from)?.get(to) ?? -1);
};

const unionFind = (link) => (pairs, ratios, queries) => {
  const parent = new Map();
  const find = (unit) => {
    if (!parent.has(unit)) parent.set(unit, [unit, 1]);
    let product = 1;
    while (parent.get(unit)[0] !== unit) {
      const [up, ratio] = parent.get(unit);
      product *= ratio;
      unit = up;
    }
    return [unit, product];
  };
  pairs.forEach(([x, y], i) => {
    const [rootX, toRootX] = find(x);
    const [rootY, toRootY] = find(y);
    if (rootX === rootY) return;
    if (link === "roots")
      parent.set(rootX, [rootY, (ratios[i] * toRootY) / toRootX]);
    if (link === "roots, y as its own root")
      parent.set(rootX, [rootY, ratios[i] / toRootX]);
    if (link === "x under y") parent.set(x, [y, ratios[i]]);
    if (link === "y under x") parent.set(y, [x, 1 / ratios[i]]);
  });
  return queries.map(([from, to]) => {
    if (!parent.has(from) || !parent.has(to)) return -1;
    const [rootFrom, a] = find(from);
    const [rootTo, b] = find(to);
    return rootFrom === rootTo ? a / b : -1;
  });
};

const chain = "three links joined out of order";
const fork = "one unit linked to two others";
const join = "a later pair joins a linked unit";
const loop = "a loop apart from another pair";

test("the unit converter judge rejects searches that miss a path", () => {
  for (const [name, solve, labels] of [
    ["at most one unit in between", perQuery(oneUnitBetween), [chain]],
    ["one pass over the pairs", perQuery(onePass), [chain]],
    ["Floyd-Warshall, middle unit innermost", floydWarshall(false), [chain]],
    [
      "Floyd-Warshall, middle unit innermost, units sorted",
      floydWarshall(false, true),
      [chain],
    ],
    ["union-find, y linked under x", unionFind("y under x"), [chain]],
    ["DFS without backtracking", depthFirst(false), [fork]],
    ["union-find, x linked under y", unionFind("x under y"), [fork]],
    ["pairs followed only as written", perQuery(asWritten), [chain, fork]],
    [
      "union-find, y taken as its own root",
      unionFind("roots, y as its own root"),
      [join],
    ],
    [
      "DFS that skips only the previous unit",
      perQuery(skipOnlyPrevious),
      [loop],
    ],
  ])
    assert.deepEqual(rejectingLabels("evaluate-division", solve), labels, name);
});

test("the unit converter judge accepts complete searches", () => {
  for (const [name, solve] of [
    ["DFS", depthFirst(true)],
    ["BFS", perQuery(search)],
    ["weighted union-find", unionFind("roots")],
    ["Floyd-Warshall", floydWarshall(true)],
    ["Floyd-Warshall, units sorted", floydWarshall(true, true)],
  ])
    assertSolves(
      "evaluate-division",
      solve,
      (label) => `${name} must pass "${label}"`,
    );
});
