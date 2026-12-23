import assert from "node:assert/strict";
import { test } from "node:test";
import { judges, rejectingLabels } from "./compiler-explorer-fixture.js";
import { runJsWorker } from "./source.js";

const problem = "populating-next-right-pointers-in-each-node-ii";

// Runs `code`, which defines linkRowNeighbors, in the JavaScript worker on one
// tree and returns its levels, read along the child pointers, or the error
// the worker raises when a `next` pointer breaks that order, which no case
// expects. Any other error fails the test: it means the program is broken,
// not that a case rejects it.
const mismatch = "next pointers do not match the tree level order.";
const inWorker = (code) => (tree) => {
  const [{ actual, error }] = runJsWorker(
    `${code}\nself.__codetrialEntry = linkRowNeighbors;`,
    { ...judges[problem], cases: [{ input: [tree] }] },
  );
  assert.ok(error === undefined || error === mismatch, error);
  return error ?? actual;
};

// Each node links its own children, then the recursion enters `first` before
// `second`. `findNext` is given the node after the parent on its level and
// returns the child that the parent's last child links to.
const recursive = (findNext, first, second) => `
const findNext = ${findNext};
function linkRowNeighbors(root) {
  if (!root) return root;
  if (root.left) root.left.next = root.right || findNext(root.next);
  if (root.right) root.right.next = findNext(root.next);
  linkRowNeighbors(root.${first});
  linkRowNeighbors(root.${second});
  return root;
}`;
// The first child of `p` or of a node after it on its level.
const scan = `(p) => {
  for (; p; p = p.next) if (p.left || p.right) return p.left || p.right;
  return null;
}`;
// The first child of `p` alone, without walking on along `next`.
const oneStep = "(p) => (p ? p.left || p.right : null)";

const levelQueue = `
function linkRowNeighbors(root) {
  let level = root ? [root] : [];
  while (level.length) {
    level.forEach((node, i) => (node.next = level[i + 1] || null));
    level = level.flatMap((node) => [node.left, node.right].filter(Boolean));
  }
  return root;
}`;
// The solution scripts/browser-check.cjs submits, which calls `new _Node`. In
// a worker `self` is the global object, where the runner sets `_Node`;
// runJsWorker passes `self` as a plain object, so the class is reached
// through it.
const dummyHead = `
function linkRowNeighbors(root) {
  let level = root;
  while (level) {
    const dummy = new self._Node(0);
    let tail = dummy;
    for (let node = level; node; node = node.next) {
      if (node.left) tail = tail.next = node.left;
      if (node.right) tail = tail.next = node.right;
    }
    level = dummy.next;
  }
  return root;
}`;

test("populating-next-right-pointers-in-each-node-ii cases reject links that cannot reach past a childless node", () => {
  // Each wrong solution fails only the case where a childless node sits
  // between a child's parent and the parent of its right neighbour, so
  // dropping that case lets it pass again.
  const childless = "childless middle node on the third level";
  for (const [name, code, labels] of [
    ["Control: right-first recursion", recursive(scan, "right", "left"), []],
    ["Control: level queue", levelQueue, []],
    ["Control: dummy head per level", dummyHead, []],
    [
      "Next child looked up one node over only",
      recursive(oneStep, "right", "left"),
      [childless],
    ],
    ["Left-first recursion", recursive(scan, "left", "right"), [childless]],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, inWorker(code)),
      labels,
      `the cases that reject "${name}"`,
    );
  }
});
