import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels, typedInWorker } from "./compiler-explorer-fixture.js";

const problem = "count-complete-tree-nodes";

// The worker decodes the level-order values, so each solver receives the tree
// a candidate's code would.
const inWorker = (body) =>
  typedInWorker(
    problem,
    "root",
    `const height = (node, side) =>
       node ? 1 + height(node[side], side) : 0;
     ${body}`,
    "number",
  );

// Visits every node for which `present` holds.
const visit = (present) => `
  const count = (node) =>
    ${present} ? 1 + count(node.left) + count(node.right) : 0;
  return count(root);`;

// Answers a subtree whose two edges are equally deep with `full`.
const heights = (full) => `
  const count = (node) => {
    if (!node) return 0;
    const h = height(node, "left");
    if (h === height(node, "right")) return ${full};
    return 1 + count(node.left) + count(node.right);
  };
  return count(root);`;

// Runs `last` on a tree of two or more levels whose last level is `width`
// slots wide, under `width - 1` nodes in the full levels. `last` returns the
// whole count, those nodes included. A slot's bits spell the path to it.
const lastLevel = (last) => `
  if (!root) return 0;
  const width = 2 ** (height(root, "left") - 1);
  if (width === 1) return 1;
  const taken = (slot) => {
    let node = root;
    for (let bit = width / 2; bit >= 1; bit /= 2)
      node = slot & bit ? node.right : node.left;
    return node !== null;
  };
  ${last}`;

// Binary search for the last taken slot, from 0 to `hi`.
const search = (hi) =>
  lastLevel(`
  let lo = 0, hi = ${hi};
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (taken(mid)) lo = mid;
    else hi = mid - 1;
  }
  return width + lo;`);

const firstEmptySlot = lastLevel(`
  let empty = 0;
  for (let slot = 0; slot < width; slot++)
    if (!taken(slot)) { empty = slot; break; }
  return width - 1 + empty;`);

// Reads the values in level order, which the task says do not matter.
const values = (answer) => `
  const nodes = root ? [root] : [];
  for (const node of nodes)
    nodes.push(...[node.left, node.right].filter(Boolean));
  const values = nodes.map((node) => node.val);
  return ${answer};`;

test("count-complete-tree-nodes checks last-level shapes and ignores values", () => {
  // Eight of the slips fail only the case for their kind, so dropping any of
  // the three cases lets that kind pass again. The half-full guess fails every
  // tree of two or more levels whose last level is not half full.
  const full = "full last level";
  const zeros = "every value zero";
  const leftOnly = "root with only a left child";
  for (const [name, body, labels] of [
    ["Control: visit every node", visit("node"), []],
    ["Control: height shortcut", heights("2 ** h - 1"), []],
    ["Control: binary search", search("width - 1"), []],
    [
      "No right child means the root is a leaf",
      `if (root && !root.right) return 1;
      ${visit("node")}`,
      [leftOnly],
    ],
    ["Search omits the last slot", search("width - 2"), [full]],
    ["No empty slot means 0", firstEmptySlot, [full]],
    ["2 * h - 1 for a full subtree", heights("2 * h - 1"), [full]],
    [
      "Last level taken as half full",
      lastLevel("return width - 1 + width / 2;"),
      [
        "last level missing one",
        "partial final level",
        "last level partly full",
        full,
      ],
    ],
    ["Largest value", values("Math.max(0, ...values)"), [zeros]],
    ["Value of the last node", values("values.at(-1) ?? 0"), [zeros]],
    ["Number of distinct values", values("new Set(values).size"), [zeros]],
    ["Value 0 means no node", visit("node?.val"), [zeros]],
  ])
    assert.deepEqual(
      rejectingLabels(problem, inWorker(body)),
      labels,
      `the cases that reject "${name}"`,
    );
});
