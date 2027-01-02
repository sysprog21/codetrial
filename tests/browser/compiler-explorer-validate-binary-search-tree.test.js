import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entrySource,
  rejectingLabelsInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "validate-binary-search-tree";

// Passes each key down with the range its ancestors allow, starting from
// (low, high), and asks `fits` whether the node lies inside it. `narrow`
// turns a key into the bound it sets for its left (step -1) and right
// (step 1) subtrees. Each argument is source text.
const ranged = (
  fits,
  { low = "-Infinity", high = "Infinity", narrow = "(key) => key" } = {},
) => `
  const fits = ${fits};
  const narrow = ${narrow};
  const within = (node, lo, hi) =>
    !node ||
    (fits(lo, node, hi) &&
      within(node.left, lo, narrow(node.val, -1)) &&
      within(node.right, narrow(node.val, 1), hi));
  return within(root, ${low}, ${high});`;
const strict = "(lo, node, hi) => lo < node.val && node.val < hi";
const children =
  "(!node.left || node.left.val < node.val) && (!node.right || node.val < node.right.val)";
const INT_MIN = "-(2 ** 31)";
const INT_MAX = "2 ** 31 - 1";
// A range check that starts a side from `marker` and reads a bound still
// equal to it as no bound, on the sides given. The marker "null" stands for
// JavaScript's falsy test, which takes a zero bound for none as well.
// `also` is a further clause the check requires, such as `children`.
const noBound = ({ low, high, also }) => {
  const none = (bound, marker) =>
    marker === "null" ? `!${bound}` : `${bound} === ${marker}`;
  const side = (bound, marker, compare) =>
    marker === undefined ? compare : `(${none(bound, marker)} || ${compare})`;
  const clauses = [
    side("lo", low, "lo < node.val"),
    side("hi", high, "node.val < hi"),
    also,
  ];
  return ranged(`(lo, node, hi) => ${clauses.filter(Boolean).join(" && ")}`, {
    low,
    high,
  });
};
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
// Returns [ordered, smallest key, largest key] for each subtree, bottom-up,
// with an empty subtree as [true, MAX, MIN]. `ordered` compares a node with
// its subtrees and `leaf` may return early for a childless one, both as
// source text.
const sentinelSpans = (ordered, leaf = "") => `
  const MIN = ${INT_MIN};
  const MAX = ${INT_MAX};
  const span = (node) => {
    if (!node) return [true, MAX, MIN];
    ${leaf}
    const [leftOk, leftMin, leftMax] = span(node.left);
    const [rightOk, rightMin, rightMax] = span(node.right);
    const ok = leftOk && rightOk && ${ordered};
    return [ok, Math.min(leftMin, node.val), Math.max(rightMax, node.val)];
  };
  return span(root)[0];`;
// Compares each key with the largest key of its left subtree and the smallest
// of its right one. `low` and `high`, source text, are the values the two
// searches start from, and a key beyond them goes unseen.
const extremes = (low, high) => `
  const largest = (node) =>
    node ? Math.max(${low}, node.val, largest(node.left), largest(node.right)) : ${low};
  const smallest = (node) =>
    node ? Math.min(${high}, node.val, smallest(node.left), smallest(node.right)) : ${high};
  const ordered = (node) =>
    !node ||
    ((!node.left || largest(node.left) < node.val) &&
      (!node.right || node.val < smallest(node.right)) &&
      ordered(node.left) &&
      ordered(node.right));
  return ordered(root);`;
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
      "left child equals a maximum root",
      "left grandchild equals a maximum root",
      "left child equals a minimum root",
      "left key equals the root below nodes with two children",
    ],
  ],
  [
    "accepts a right key equal to its lower bound",
    ranged("(lo, node, hi) => lo <= node.val && node.val < hi"),
    [
      "right child equals root",
      "right key equals a non-parent ancestor",
      "right child equals a minimum root",
      "right grandchild equals a minimum root",
      "right child equals a maximum root",
      "right key equals the root below nodes with two children",
    ],
  ],
  [
    "treats a bound still at a 32-bit extreme as no bound",
    noBound({ low: INT_MIN, high: INT_MAX }),
    [
      "left child equals a maximum root",
      "right child equals a minimum root",
      "left grandchild equals a maximum root",
      "right grandchild equals a minimum root",
    ],
  ],
  [
    "treats a bound still at a 32-bit extreme as no bound but checks children strictly",
    noBound({ low: INT_MIN, high: INT_MAX, also: children }),
    [
      "left grandchild equals a maximum root",
      "right grandchild equals a minimum root",
    ],
  ],
  [
    "starts from the 32-bit minimum as an exclusive bound",
    ranged(strict, { low: INT_MIN }),
    ["32-bit extreme keys", "32-bit extremes below the root"],
  ],
  [
    "starts from the 32-bit maximum as an exclusive bound",
    ranged(strict, { high: INT_MAX }),
    [
      "32-bit extreme keys",
      "32-bit extremes below the root",
      "a maximum key with only a left child",
    ],
  ],
  [
    "bounds the root's subtrees but not the root, from the 32-bit minimum on the left",
    `
      const within = (node, lo, hi) =>
        !node ||
        (lo < node.val &&
          node.val < hi &&
          within(node.left, lo, node.val) &&
          within(node.right, node.val, hi));
      return (
        !root ||
        (within(root.left, ${INT_MIN}, root.val) &&
          within(root.right, root.val, Infinity))
      );`,
    ["32-bit extremes below the root"],
  ],
  [
    "bounds keys inclusively but checks children strictly",
    ranged(`(lo, node, hi) => lo <= node.val && node.val <= hi && ${children}`),
    [
      "left key equals a non-parent ancestor",
      "right key equals a non-parent ancestor",
      "left grandchild equals a maximum root",
      "right grandchild equals a minimum root",
      "left key equals the root below nodes with two children",
      "right key equals the root below nodes with two children",
    ],
  ],
  [
    "bounds the upper side inclusively but checks children strictly",
    ranged(`(lo, node, hi) => lo < node.val && node.val <= hi && ${children}`),
    [
      "left key equals a non-parent ancestor",
      "left grandchild equals a maximum root",
      "left key equals the root below nodes with two children",
    ],
  ],
  [
    "narrows int bounds that wrap around below an extreme root",
    // Java's int arithmetic, where INT_MIN - 1 is INT_MAX.
    ranged("(lo, node, hi) => lo <= node.val && node.val <= hi", {
      low: INT_MIN,
      high: INT_MAX,
      narrow: "(key, step) => (key + step) | 0",
    }),
    [
      "left child above a minimum root",
      "right child below a maximum root",
      "left child equals a minimum root",
      "right child equals a maximum root",
    ],
  ],
  [
    "treats a zero bound as no bound",
    noBound({ low: "null", high: "null" }),
    [
      "left child equals root",
      "right child equals root",
      "left grandchild above a zero root",
      "right grandchild below a zero root",
    ],
  ],
  [
    "treats a zero bound as no bound but checks children strictly",
    noBound({ low: "null", high: "null", also: children }),
    ["left grandchild above a zero root", "right grandchild below a zero root"],
  ],
  // A bound of -1 standing for no bound, the usual C, C++ and Java marker,
  // assumes keys are never negative.
  [
    "treats a bound of -1 as no bound",
    noBound({ low: "-1", high: "-1" }),
    ["left key above a root of -1", "right key below a root of -1"],
  ],
  [
    "treats a lower bound of -1 as no bound",
    noBound({ low: "-1" }),
    ["right key below a root of -1"],
  ],
  [
    "treats an upper bound of -1 as no bound",
    noBound({ high: "-1" }),
    ["left key above a root of -1"],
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
    "takes an extreme key for an empty subtree's 32-bit sentinel",
    // What a compiled candidate adds once MIN < key refuses a childless
    // -2147483648 leaf.
    sentinelSpans(
      "(leftMax === MIN || leftMax < node.val) && (rightMin === MAX || node.val < rightMin)",
    ),
    ["left child equals a minimum root", "right child equals a maximum root"],
  ],
  [
    "returns early at a leaf but guards only an empty left subtree's sentinel",
    sentinelSpans(
      "(!node.left || leftMax < node.val) && node.val < rightMin",
      "if (!node.left && !node.right) return [true, node.val, node.val];",
    ),
    ["a maximum key with only a left child"],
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
    ["valid with four levels", "valid with six levels"],
  ],
  [
    "keeps its bounds and keys in 32-bit floats",
    ranged(
      "(lo, node, hi) => lo < Math.fround(node.val) && Math.fround(node.val) < hi",
      { narrow: "(key) => Math.fround(key)" },
    ),
    [
      "32-bit extremes below the root",
      "adjacent large keys",
      "a maximum key with only a left child",
    ],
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
  [
    "starts each subtree's largest key from -1",
    extremes("-1", "Infinity"),
    ["32-bit extremes below the root", "valid with six levels"],
  ],
  [
    "starts each subtree's largest and smallest keys from -1e9 and 1e9",
    extremes("-1e9", "1e9"),
    ["32-bit extremes below the root"],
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
