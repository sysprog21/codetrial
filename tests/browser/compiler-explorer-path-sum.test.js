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

const shallow = "two shallow routes after a longer dead end";
const cheaper = "cheaper exit is a dead end";

const descend = (comparison) =>
  inWorker(`
    while (node) {
      target -= node.val;
      if (!node.left && !node.right) return target === 0;
      if (!node.left || !node.right) node = node.left || node.right;
      else node = node.left.val ${comparison} node.right.val ? node.left : node.right;
    }
    return false;`);

for (const [name, solve, ...labels] of [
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
  [
    "treat zero-valued children as absent",
    inWorker(`
      function visit(n, t) {
        if (!n) return false;
        const exits = [n.left, n.right].filter(child => child?.val);
        if (!exits.length) return n.val === t;
        return exits.some(child => visit(child, t - n.val));
      }
      return visit(node, target);`),
    "zero-valued rooms",
  ],
  [
    "prune below a negative target",
    recursive({ skip: "target < 0 && node.val < target" }),
    shallow,
  ],
  [
    "restore the running sum only at leaves",
    inWorker(`
      let sum = 0;
      function visit(n) {
        if (!n) return false;
        sum += n.val;
        if (n.left || n.right) return visit(n.left) || visit(n.right);
        const found = sum === target;
        sum -= n.val;
        return found;
      }
      return visit(node);`),
    shallow,
  ],
  [
    "check only the deepest level",
    inWorker(`
      if (!node) return false;
      let level = [[node, node.val]];
      while (true) {
        const next = level.flatMap(([n, sum]) => [n.left, n.right]
          .filter(Boolean).map(child => [child, sum + child.val]));
        if (!next.length) return level.some(([, sum]) => sum === target);
        level = next;
      }`),
    shallow,
  ],
  [
    "require exactly one matching route",
    inWorker(`
      function count(n, t) {
        if (!n) return 0;
        if (!n.left && !n.right) return Number(n.val === t);
        return count(n.left, t - n.val) + count(n.right, t - n.val);
      }
      return count(node, target) === 1;`),
    shallow,
  ],
  [
    "take the cheaper exit, breaking ties left",
    descend("<="),
    shallow,
    cheaper,
  ],
  ["take the cheaper exit, breaking ties right", descend("<"), cheaper],
  [
    "reject a zero target at entry",
    recursive({ start: "return !!target && visit(node, target);" }),
    "zero-valued rooms",
  ],
  [
    "reject a zero-valued entrance",
    recursive({ start: "return !!node?.val && visit(node, target);" }),
    "zero-valued rooms",
  ],
]) {
  test(`path-sum rejects the shortcut: ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), labels);
  });
}
