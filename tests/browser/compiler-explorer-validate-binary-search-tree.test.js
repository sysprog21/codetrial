import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabelsInWorker } from "./compiler-explorer-fixture.js";

const problem = "validate-binary-search-tree";

// The labels of the cases that reject `body` as a candidate's
// indexOrderingHolds, run in the worker so each tree is built from its case
// exactly as a candidate receives it.
const rejecting = (body) =>
  rejectingLabelsInWorker(
    problem,
    `function indexOrderingHolds(root) {${body}}
self.__codetrialEntry = indexOrderingHolds;`,
  );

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

test("validate-binary-search-tree checks equal keys and 32-bit bounds", () => {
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
      ],
    ],
    [
      "starts from the 32-bit extremes as exclusive bounds",
      ranged(strict, { low: "-(2 ** 31)", high: "2 ** 31 - 1" }),
      ["32-bit extreme keys", "32-bit extremes below the root"],
    ],
    [
      "treats a bound still at a 32-bit extreme as no bound",
      ranged(
        "(lo, node, hi) => (lo === -(2 ** 31) || lo < node.val) && (hi === 2 ** 31 - 1 || node.val < hi)",
        { low: "-(2 ** 31)", high: "2 ** 31 - 1" },
      ),
      [
        "left child equals a maximum root",
        "right child equals a minimum root",
        "left grandchild equals a maximum root",
        "right grandchild equals a minimum root",
      ],
    ],
    [
      "treats a bound still at a 32-bit extreme as no bound but checks children strictly",
      ranged(
        `(lo, node, hi) => (lo === -(2 ** 31) || lo < node.val) && (hi === 2 ** 31 - 1 || node.val < hi) && ${children}`,
        { low: "-(2 ** 31)", high: "2 ** 31 - 1" },
      ),
      [
        "left grandchild equals a maximum root",
        "right grandchild equals a minimum root",
      ],
    ],
    [
      "starts from the 32-bit minimum as an exclusive bound",
      ranged(strict, { low: "-(2 ** 31)" }),
      ["32-bit extreme keys", "32-bit extremes below the root"],
    ],
    [
      "starts from the 32-bit maximum as an exclusive bound",
      ranged(strict, { high: "2 ** 31 - 1" }),
      ["32-bit extreme keys", "32-bit extremes below the root"],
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
        (within(root.left, -(2 ** 31), root.val) &&
          within(root.right, root.val, Infinity))
      );`,
      ["32-bit extremes below the root"],
    ],
    [
      "bounds keys inclusively but checks children strictly",
      ranged(
        `(lo, node, hi) => lo <= node.val && node.val <= hi && ${children}`,
      ),
      [
        "left key equals a non-parent ancestor",
        "right key equals a non-parent ancestor",
        "left grandchild equals a maximum root",
        "right grandchild equals a minimum root",
      ],
    ],
    [
      "bounds the upper side inclusively but checks children strictly",
      ranged(
        `(lo, node, hi) => lo < node.val && node.val <= hi && ${children}`,
      ),
      [
        "left key equals a non-parent ancestor",
        "left grandchild equals a maximum root",
      ],
    ],
    [
      "narrows int bounds that wrap around below an extreme root",
      // Java's int arithmetic, where INT_MIN - 1 is INT_MAX. Signed overflow is
      // undefined in C and C++, but usually wraps the same way.
      ranged("(lo, node, hi) => lo <= node.val && node.val <= hi", {
        low: "-(2 ** 31)",
        high: "2 ** 31 - 1",
        narrow: "(key, step) => (key + step) | 0",
      }),
      ["left child above a minimum root", "right child below a maximum root"],
    ],
    [
      "treats a zero bound as no bound",
      ranged(
        "(lo, node, hi) => (!lo || lo < node.val) && (!hi || node.val < hi)",
        {
          low: "null",
          high: "null",
        },
      ),
      [
        "left child equals root",
        "right child equals root",
        "left grandchild above a zero root",
        "right grandchild below a zero root",
      ],
    ],
    [
      "treats a zero bound as no bound but checks children strictly",
      ranged(
        `(lo, node, hi) => (!lo || lo < node.val) && (!hi || node.val < hi) && ${children}`,
        {
          low: "null",
          high: "null",
        },
      ),
      [
        "left grandchild above a zero root",
        "right grandchild below a zero root",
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
  ]) {
    assert.deepEqual(rejecting(body), labels, description);
  }
});
