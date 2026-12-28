import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pinnedCase,
  rejectingLabels,
  typedInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "minimum-absolute-difference-in-bst";

// The worker decodes the level-order values, so each solution receives the
// tree a candidate's code would.
const inWorker = (body) =>
  typedInWorker(
    problem,
    "root",
    `let best = Infinity; ${body} return best;`,
    "number",
  );

// The usual inorder walk, which compares each value with the one before it.
// The options change what it starts from or how it tells that no value came
// before.
const inorderWalk = ({
  previous = "null",
  hasPrevious = "previous !== null",
  start = "Infinity",
} = {}) => `
  let previous = ${previous};
  best = ${start};
  const visit = (node) => {
    if (!node) return;
    visit(node.left);
    if (${hasPrevious}) best = Math.min(best, node.val - previous);
    previous = node.val;
    visit(node.right);
  };
  visit(root);`;

// Without a comparator, `sort` orders the values as text.
const sortedValues = (compare = "") => `
  const values = [];
  const visit = (node) => {
    if (!node) return;
    values.push(node.val);
    visit(node.left);
    visit(node.right);
  };
  visit(root);
  values.sort(${compare});
  for (let i = 1; i < values.length; i++)
    best = Math.min(best, values[i] - values[i - 1]);`;

// Compares each node with the largest value of its left subtree and never with
// the smallest of its right one.
const leftSubtreeOnly = `
  const visit = (node) => {
    if (!node) return;
    let largest = node.left;
    while (largest?.right) largest = largest.right;
    if (largest) best = Math.min(best, node.val - largest.val);
    visit(node.left);
    visit(node.right);
  };
  visit(root);`;

const twoNearestAncestors = `
  const visit = (node, parent, grandparent) => {
    if (!node) return;
    for (const above of [parent, grandparent])
      if (above) best = Math.min(best, Math.abs(node.val - above.val));
    visit(node.left, node, parent);
    visit(node.right, node, parent);
  };
  visit(root, null, null);`;

test("minimum-absolute-difference-in-bst cases need 0, wide gaps and both subtrees", () => {
  // The root is 0 and the closest value to it is the leaf three levels down on
  // its right. As text, 100000 comes before 20000.
  const deep = "zero with its successor three levels down";
  // Every wrong solution fails only that case, so its answers there and on this
  // tree tell it from the others. The closest values to the root 50 are 47 and
  // 52, each three levels down.
  const apart = [50, 10, 90, null, 30, 70, null, null, 47, 52];
  for (const [name, body, labels, answers] of [
    ["Control: inorder walk", inorderWalk(), [], [20000, 2]],
    [
      "Control: sort of all values",
      sortedValues("(a, b) => a - b"),
      [],
      [20000, 2],
    ],
    [
      "Previous value starts at -1",
      inorderWalk({ previous: "-1", hasPrevious: "true" }),
      [deep],
      [1, 2],
    ],
    [
      "Previous value of 0 read as none",
      inorderWalk({ hasPrevious: "previous" }),
      [deep],
      [30000, 2],
    ],
    // The new case answers 20000, so a start of 20000 or more still passes.
    [
      "Best starts below 20000",
      inorderWalk({ start: "10000" }),
      [deep],
      [10000, 2],
    ],
    ["Left subtree only", leftSubtreeOnly, [deep], [30000, 3]],
    ["Two nearest ancestors only", twoNearestAncestors, [deep], [30000, 17]],
    ["Values sorted as text", sortedValues(), [deep], [-80000, 2]],
  ]) {
    const solve = inWorker(body);
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
    assert.deepEqual(
      [solve(...pinnedCase(problem, deep).input), solve(apart)],
      answers,
      name,
    );
  }
});
