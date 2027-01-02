import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entrySource,
  rejectingLabelsInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "validate-binary-search-tree";

// Passes each key down with the range its ancestors allow and asks `fits`,
// given as source text, whether the node lies inside it.
const ranged = (fits) => `
  const fits = ${fits};
  const within = (node, lo, hi) =>
    !node ||
    (fits(lo, node, hi) &&
      within(node.left, lo, node.val) &&
      within(node.right, node.val, hi));
  return within(root, -Infinity, Infinity);`;
const strict = "(lo, node, hi) => lo < node.val && node.val < hi";
const children =
  "(!node.left || node.left.val < node.val) && (!node.right || node.val < node.right.val)";
// Compares each key with its parent and with the root, and with no other
// ancestor.
const parentAndRoot = `
  const node = root;
  const side = (node, holds) =>
    !node ||
    (holds(node.val) && ${children} && side(node.left, holds) && side(node.right, holds));
  return !node || (${children} &&
    side(node.left, (key) => key < root.val) &&
    side(node.right, (key) => key > root.val));`;
// Returns [ordered, smallest key, largest key] for each subtree, bottom-up.
// A missing child has its own branch, as a compiled candidate writes to avoid
// sentinel bounds, so a slip in `both`, the source text of the result where
// both children exist, shows only there.
const spans = (both) => `
  const span = (node) => {
    if (!node.left && !node.right) return [true, node.val, node.val];
    if (!node.left) {
      const [ok, low, high] = span(node.right);
      return [ok && node.val < low, node.val, high];
    }
    if (!node.right) {
      const [ok, low, high] = span(node.left);
      return [ok && high < node.val, low, node.val];
    }
    const [leftOk, leftMin, leftMax] = span(node.left);
    const [rightOk, rightMin, rightMax] = span(node.right);
    return [${both}];
  };
  return !root || span(root)[0];`;

// Each wrong check is pinned to every case that rejects it, not only the
// case aimed at it: a new case that rejects one of them too must be added
// to its list here, so a change in which cases a wrong check depends on is
// seen rather than absorbed.
for (const [description, body, labels] of [
  [
    "accepts a left key equal to its upper bound",
    ranged("(lo, node, hi) => lo < node.val && node.val <= hi"),
    [
      "left child equals root",
      "left key equals a non-parent ancestor",
      "left key equals the root below nodes with two children",
    ],
  ],
  [
    "accepts a right key equal to its lower bound",
    ranged("(lo, node, hi) => lo <= node.val && node.val < hi"),
    [
      "right child equals root",
      "right key equals a non-parent ancestor",
      "right key equals the root below nodes with two children",
    ],
  ],
  [
    "bounds keys inclusively but checks children strictly",
    ranged(`(lo, node, hi) => lo <= node.val && node.val <= hi && ${children}`),
    [
      "left key equals a non-parent ancestor",
      "right key equals a non-parent ancestor",
      "left key equals the root below nodes with two children",
      "right key equals the root below nodes with two children",
    ],
  ],
  [
    "bounds the upper side inclusively but checks children strictly",
    ranged(`(lo, node, hi) => lo < node.val && node.val <= hi && ${children}`),
    [
      "left key equals a non-parent ancestor",
      "left key equals the root below nodes with two children",
    ],
  ],
  [
    "compares each key with its parent and the root only",
    parentAndRoot,
    [
      "left key equals a non-parent ancestor",
      "right key equals a non-parent ancestor",
      "left key above a non-parent ancestor",
      "right key below a non-parent ancestor",
      "left key above a great-grandparent",
      "right key below a great-grandparent",
    ],
  ],
  [
    "compares each key with its parent and the root only, refusing repeats",
    `
      const keys = new Set();
      const distinct = (node) =>
        !node ||
        (!keys.has(node.val) && keys.add(node.val) && distinct(node.left) && distinct(node.right));
      if (!distinct(root)) return false;${parentAndRoot}`,
    [
      "left key above a non-parent ancestor",
      "right key below a non-parent ancestor",
      "left key above a great-grandparent",
      "right key below a great-grandparent",
    ],
  ],
  [
    "compares each key with its parent and grandparent only",
    `
      // Each entry is an ancestor's key and whether the key must lie below it.
      const within = (node, nearest) =>
        !node ||
        (nearest.every(([key, below]) => (below ? node.val < key : node.val > key)) &&
          within(node.left, [[node.val, true], ...nearest].slice(0, 2)) &&
          within(node.right, [[node.val, false], ...nearest].slice(0, 2)));
      return within(root, []);`,
    [
      "left great-grandchild above the root",
      "right great-grandchild below the root",
      "left key above a great-grandparent",
      "right key below a great-grandparent",
      "left key equals the root below nodes with two children",
      "right key equals the root below nodes with two children",
    ],
  ],
  [
    "compares each key with its parent, grandparent and the root only",
    `
      // As above, and \`top\` holds the root's entry once below it.
      const within = (node, nearest, top) =>
        !node ||
        ([...nearest, ...top].every(([key, below]) => (below ? node.val < key : node.val > key)) &&
          within(node.left, [[node.val, true], ...nearest].slice(0, 2), top.length ? top : [[node.val, true]]) &&
          within(node.right, [[node.val, false], ...nearest].slice(0, 2), top.length ? top : [[node.val, false]]));
      return within(root, [], []);`,
    [
      "left key above a great-grandparent",
      "right key below a great-grandparent",
    ],
  ],
  [
    "merges its children's key ranges without its own key",
    `
      // The smallest and largest key of a subtree, or null when it is not
      // ordered. A node with children reports only theirs.
      const span = (node) => {
        if (!node.left && !node.right) return [node.val, node.val];
        let lo = Infinity;
        let hi = -Infinity;
        for (const [child, ordered] of [
          [node.left, (range) => range[1] < node.val],
          [node.right, (range) => range[0] > node.val],
        ]) {
          if (!child) continue;
          const range = span(child);
          if (!range || !ordered(range)) return null;
          lo = Math.min(lo, range[0]);
          hi = Math.max(hi, range[1]);
        }
        return [lo, hi];
      };
      return !root || span(root) !== null;`,
    [
      "left key above the root with only a left child",
      "right key below the root with only a right child",
    ],
  ],
  [
    "refuses any key below the third level",
    `
      const within = (node, lo, hi, depth) =>
        !node ||
        (depth <= 3 &&
          lo < node.val &&
          node.val < hi &&
          within(node.left, lo, node.val, depth + 1) &&
          within(node.right, node.val, hi, depth + 1));
      return within(root, -Infinity, Infinity, 1);`,
    ["valid with four levels"],
  ],
  [
    "joins its two subtree results with || instead of &&",
    spans(
      "(leftOk || rightOk) && leftMax < node.val && node.val < rightMin, leftMin, rightMax",
    ),
    [
      "left subtree breaks below a root with two children",
      "right subtree breaks below a root with two children",
    ],
  ],
  [
    "accepts a left key equal to a node with two children",
    spans(
      "leftOk && rightOk && leftMax <= node.val && node.val < rightMin, leftMin, rightMax",
    ),
    ["left key equals the root below nodes with two children"],
  ],
  [
    "accepts a right key equal to a node with two children",
    spans(
      "leftOk && rightOk && leftMax < node.val && node.val <= rightMin, leftMin, rightMax",
    ),
    ["right key equals the root below nodes with two children"],
  ],
  [
    "returns a node with two children as its subtree's largest key",
    spans(
      "leftOk && rightOk && leftMax < node.val && node.val < rightMin, leftMin, node.val",
    ),
    ["left key equals the root below nodes with two children"],
  ],
  [
    "returns the left subtree's largest key as the smallest",
    spans(
      "leftOk && rightOk && leftMax < node.val && node.val < rightMin, leftMax, rightMax",
    ),
    ["right key equals the root below nodes with two children"],
  ],
  ["unbounded range", ranged(strict), []],
  [
    // Shares no code with `ranged`, so a wrong expected value cannot pass
    // both controls.
    "in-order",
    `
      const keys = [];
      const walk = (node) => {
        if (!node) return;
        walk(node.left);
        keys.push(node.val);
        walk(node.right);
      };
      walk(root);
      return keys.every((key, i) => i === 0 || keys[i - 1] < key);`,
    [],
  ],
])
  test(`validate-binary-search-tree judge: ${description}`, () => {
    assert.deepEqual(
      rejectingLabelsInWorker(
        problem,
        entrySource("indexOrderingHolds(root)", body),
      ),
      labels,
    );
  });
