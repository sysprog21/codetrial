import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  rejectingLabels,
  runJsWorkerCase,
} from "./compiler-explorer-fixture.js";

const problem = "path-sum";

const inWorker =
  (body) =>
  (...input) => {
    const { actual, error } = runJsWorkerCase(
      problem,
      `self.__codetrialEntry = function visit(node, target) { ${body} };`,
      input,
    );
    assert.equal(error, undefined);
    assert.equal(typeof actual, "boolean");
    return actual;
  };

const recursive = ({
  skip = "false",
  leaf = "!node.left && !node.right",
} = {}) =>
  inWorker(`
    if (!node || (${skip})) return false;
    const rest = target - node.val;
    if ((${leaf}) && rest === 0) return true;
    return visit(node.left, rest) || visit(node.right, rest);`);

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
]) {
  test(`path-sum rejects the shortcut: ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), [label]);
  });
}
