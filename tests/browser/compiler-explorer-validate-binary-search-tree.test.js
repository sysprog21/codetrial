import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

// A case holds the tree as its level-order array, which the runner turns into
// nodes before the call. This builds the same nodes, the way treeBuilder in
// web/runners.js does, so the programs below read a tree as a candidate's do.
const fromLevels = (values) => {
  if (!values.length || values[0] === null) return null;
  const node = (val) => ({ val, left: null, right: null });
  const root = node(values[0]);
  const queue = [root];
  let index = 1;
  for (const parent of queue) {
    for (const side of ["left", "right"]) {
      if (index < values.length && values[index] !== null) {
        parent[side] = node(values[index]);
        queue.push(parent[side]);
      }
      index++;
    }
  }
  return root;
};

test("validate-binary-search-tree checks equal keys and 32-bit extremes", () => {
  const problem = "validate-binary-search-tree";
  // Passes each key down with the open range its ancestors allow, starting
  // from (low, high), and asks `fits` whether the key lies inside it.
  const ranged = (fits, low, high) => (levels) => {
    const within = (node, lo, hi) =>
      node === null ||
      (fits(lo, node.val, hi) &&
        within(node.left, lo, node.val) &&
        within(node.right, node.val, hi));
    return within(fromLevels(levels), low, high);
  };
  const strict = (lo, key, hi) => lo < key && key < hi;
  // Bounds each key inclusively but compares each child strictly with its
  // parent, so an equal key passes only when it sits deeper than one level
  // below the ancestor it equals.
  const parentStrict = (levels) => {
    const within = (node, lo, hi) =>
      node === null ||
      (lo <= node.val &&
        node.val <= hi &&
        (node.left === null || node.left.val < node.val) &&
        (node.right === null || node.val < node.right.val) &&
        within(node.left, lo, node.val) &&
        within(node.right, node.val, hi));
    return within(fromLevels(levels), -Infinity, Infinity);
  };

  for (const [description, solve, labels] of [
    [
      "accepts a left key equal to its upper bound",
      ranged((lo, key, hi) => lo < key && key <= hi, -Infinity, Infinity),
      ["left child equals root"],
    ],
    [
      "accepts a right key equal to its lower bound",
      ranged((lo, key, hi) => lo <= key && key < hi, -Infinity, Infinity),
      ["right child equals root", "key equals a non-parent ancestor"],
    ],
    [
      "starts from the 32-bit extremes as exclusive bounds",
      ranged(strict, -(2 ** 31), 2 ** 31 - 1),
      ["32-bit extreme keys"],
    ],
    [
      "checks children strictly against the parent only",
      parentStrict,
      ["key equals a non-parent ancestor"],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, description);
  }

  // Shares no code with `ranged`, so a wrong expected value cannot pass both.
  const inOrder = (levels) => {
    const keys = [];
    const walk = (node) => {
      if (node === null) return;
      walk(node.left);
      keys.push(node.val);
      walk(node.right);
    };
    walk(fromLevels(levels));
    return keys.every((key, i) => i === 0 || keys[i - 1] < key);
  };
  for (const [description, solve] of [
    ["unbounded range", ranged(strict, -Infinity, Infinity)],
    ["in-order", inOrder],
  ]) {
    assertSolves(
      problem,
      solve,
      (label) => `the ${description} check must pass "${label}"`,
    );
  }
});
