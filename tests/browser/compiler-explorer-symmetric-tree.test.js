import assert from "node:assert/strict";
import { test } from "node:test";
import {
  booleanInWorker,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "symmetric-tree";

// The worker decodes the level-order values, so each check receives the tree a
// candidate's code would.
const inWorker = (body) => booleanInWorker(problem, "root", body);

// The usual recursion over two mirrored nodes. Each option leaves out or
// weakens one of the three comparisons it needs; `top` marks the root's two
// children.
const mirrorCheck = ({
  values = "a.val === b.val",
  outer = "mirrored(a.left, b.right)",
  inner = "mirrored(a.right, b.left)",
} = {}) => `
  const mirrored = (a, b, top = false) => {
    if (!a || !b) return a === b;
    return (${values}) && ${outer} && ${inner};
  };
  return mirrored(root.left, root.right, true);`;

// A queue of mirrored pairs that returns at the first empty pair instead of
// going on to the next one.
const queueCheck = `
  const queue = [root.left, root.right];
  while (queue.length) {
    const a = queue.shift(), b = queue.shift();
    if (!a && !b) return true;
    if (!a || !b || a.val !== b.val) return false;
    queue.push(a.left, b.right, a.right, b.left);
  }
  return true;`;

test("symmetric-tree cases need both child pairs and their values", () => {
  // The smaller value is on the left in the inner and upper pairs and on the
  // right in the outer pair, so a check of one direction fails too.
  const inner = "inner values differ";
  const outer = "outer values differ";
  const upper = "upper values differ";
  const same = "same values unmirrored";
  const deeper = "empty pair before a deeper mismatch";
  for (const [name, body, labels] of [
    ["Control: full mirror check", mirrorCheck(), []],
    ["Outer pair only", mirrorCheck({ inner: true }), [inner, deeper]],
    ["Inner pair only", mirrorCheck({ outer: true }), [outer, deeper]],
    [
      "Shape only",
      mirrorCheck({ values: true }),
      [inner, outer, upper, same, deeper],
    ],
    [
      "Values of the root's children skipped",
      mirrorCheck({ values: "top || a.val === b.val" }),
      [upper],
    ],
    [
      "Left value not smaller",
      mirrorCheck({ values: "a.val >= b.val" }),
      [outer],
    ],
    [
      "Left value not larger",
      mirrorCheck({ values: "a.val <= b.val" }),
      [inner, upper, deeper],
    ],
    ["Stops at the first empty pair", queueCheck, [deeper]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, inWorker(body)), labels, name);
  }
});
