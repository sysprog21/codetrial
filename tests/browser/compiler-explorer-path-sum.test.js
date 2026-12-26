import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  booleanInWorker,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "path-sum";

const inWorker = (body) => booleanInWorker(problem, "node, target", body);

const recursive = ({
  start = "return visit(node, target);",
  skip = "false",
  leaf = "!node.left && !node.right",
} = {}) =>
  inWorker(`
    function visit(node, target) {
      if (!node || (${skip})) return false;
      const rest = target - node.val;
      if ((${leaf}) && rest === 0) return true;
      return visit(node.left, rest) || visit(node.right, rest);
    }
    ${start}`);

const iterative = (push = "child") =>
  inWorker(`
    if (!node) return false;
    const stack = [[node, node.val]];
    while (stack.length) {
      const [room, sum] = stack.pop();
      if (!room.left && !room.right && sum === target) return true;
      for (const child of [room.left, room.right]) {
        if (${push}) stack.push([child, sum + child.val]);
      }
    }
    return false;`);

test("path-sum accepts both depth-first searches", () => {
  assertSolves(problem, recursive(), (label) => `recursive: ${label}`);
  assertSolves(problem, iterative(), (label) => `iterative: ${label}`);
});

for (const [name, solve, label] of [
  [
    "check only the left exit",
    recursive({ leaf: "!node.left" }),
    "right child only",
  ],
  [
    "prune above a nonnegative target",
    recursive({ skip: "target >= 0 && node.val > target" }),
    "negative after overshoot",
  ],
  [
    "skip zero scores",
    recursive({ skip: "node.val === 0" }),
    "zero-valued rooms",
  ],
  ["reject a zero target", recursive({ skip: "!target" }), "zero-valued rooms"],
  ["push only nonzero children", iterative("child?.val"), "zero-valued rooms"],
  [
    "reject a lone entrance",
    recursive({
      start: `if (!node || (!node.left && !node.right)) return false;
              return visit(node, target);`,
    }),
    "single room",
  ],
  [
    "start at the exits",
    recursive({
      start: `if (!node) return false;
              const rest = target - node.val;
              return visit(node.left, rest) || visit(node.right, rest);`,
    }),
    "single room",
  ],
  [
    "accept any lone entrance",
    recursive({
      start: `if (node && !node.left && !node.right) return true;
              return visit(node, target);`,
    }),
    "single room off target",
  ],
  [
    "accept any nonempty tree for a zero target",
    recursive({
      start: `if (node && target === 0) return true;
              return visit(node, target);`,
    }),
    "single room off target",
  ],
]) {
  test(`path-sum rejects the shortcut: ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), [label]);
  });
}
