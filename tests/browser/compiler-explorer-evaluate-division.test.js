import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  orders,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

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

// Backtrack at every unit (true), nowhere (false), only at the start
// ("start"), or everywhere except the start ("after"). Check one link
// with direct or up to two with lookahead before following the given order.
const depthFirst = (
  backtrack,
  { direct = false, lookahead = false, order } = {},
) =>
  perQuery((graph, from, to) => {
    const seen = new Set();
    const visit = (unit, product) => {
      if (unit === to) return product;
      seen.add(unit);
      const edges = graph.get(unit);
      if (lookahead) {
        const nearby = oneUnitBetween(graph, unit, to);
        if (nearby !== -1) return product * nearby;
      }
      const neighbors =
        order &&
        edges.length === 3 &&
        order.every((name) => edges.some(([next]) => next === name))
          ? order.map((name) => edges.find(([next]) => next === name))
          : edges;
      const hit = direct && edges.find(([next]) => next === to);
      if (hit) return product * hit[1];
      const stop =
        { after: unit === from, start: unit !== from }[backtrack] ?? !backtrack;
      for (const [next, ratio] of neighbors) {
        if (seen.has(next)) continue;
        const found = visit(next, product * ratio);
        if (found !== -1 || stop) return found;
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

const eitherWay = (solve) => (pairs, ratios, queries) => {
  const forward = solve(pairs, ratios, queries);
  const back = solve(
    pairs,
    ratios,
    queries.map(([from, to]) => [to, from]),
  );
  return forward.map((found, i) =>
    found !== -1 || back[i] === -1 ? found : 1 / back[i],
  );
};

const asWritten = eitherWay(
  perQuery((_, from, to, pairs, ratios) =>
    search(links(pairs, ratios, false), from, to),
  ),
);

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

const deadEnd = "dead end before an indirect destination";
const chain = "three links joined out of order";
const fork = "one unit linked to two others";
const join = "a later pair joins a linked unit";
const loop = "a loop apart from another pair";

const orderedSearches = [
  ["direct first", (order) => depthFirst(false, { direct: true, order })],
  ["retry", (order) => eitherWay(depthFirst(false, { direct: true, order }))],
  ["start only", (order) => depthFirst("start", { order })],
  ["after start", (order) => depthFirst("after", { direct: true, order })],
  [
    "retry after start",
    (order) => eitherWay(depthFirst("after", { direct: true, order })),
  ],
  ["lookahead", (order) => depthFirst(false, { lookahead: true, order })],
  [
    "lookahead after start",
    (order) => depthFirst("after", { lookahead: true, order }),
  ],
  [
    "retry with lookahead after start",
    (order) => eitherWay(depthFirst("after", { lookahead: true, order })),
  ],
];

test("the unit converter judge rejects searches that miss a path", () => {
  for (const [name, solve, labels] of [
    ["at most one unit in between", perQuery(oneUnitBetween), [chain, deadEnd]],
    ["one pass over the pairs", perQuery(onePass), [chain, deadEnd]],
    [
      "Floyd-Warshall, middle unit innermost",
      floydWarshall(false),
      [chain, deadEnd],
    ],
    [
      "Floyd-Warshall, middle unit innermost, units sorted",
      floydWarshall(false, true),
      [chain],
    ],
    ["union-find, y linked under x", unionFind("y under x"), [chain]],
    ["DFS without backtracking", depthFirst(false), [fork, deadEnd]],
    ["union-find, x linked under y", unionFind("x under y"), [fork, deadEnd]],
    ...orderedSearches.map(([name, create]) => [name, create(), [deadEnd]]),
    ["pairs followed only as written", asWritten, [chain, fork, deadEnd]],
    [
      "union-find, y taken as its own root",
      unionFind("roots, y as its own root"),
      [join, deadEnd],
    ],
    [
      "DFS that skips only the previous unit",
      perQuery(skipOnlyPrevious),
      [loop],
    ],
  ])
    assert.deepEqual(rejectingLabels("evaluate-division", solve), labels, name);
});

test("the unit converter checks every branch order at a", () => {
  const [pairs, ratios] = pinnedCase("evaluate-division", deadEnd).input;
  assert.deepEqual(
    links(pairs, ratios)
      .get("a")
      .map(([next]) => next)
      .sort(),
    ["b", "c", "f"],
    "the order loop needs the dead end's three branches at a",
  );
  for (const order of orders(["b", "c", "f"])) {
    for (const [name, create] of orderedSearches) {
      const solve = create(order);
      assert.deepEqual(
        rejectingLabels("evaluate-division", solve),
        [deadEnd],
        name + " " + order,
      );
    }
    assertSolves(
      "evaluate-division",
      depthFirst(true, { order }),
      (label) => order + " " + label,
    );
  }
});

test("the unit converter judge accepts complete searches", () => {
  for (const [name, solve] of [
    ["DFS", depthFirst(true)],
    ["DFS, direct neighbors first", depthFirst(true, { direct: true })],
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
