import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entrySource,
  rejectingLabelsInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "path-sum";

const rejected = (body) =>
  rejectingLabelsInWorker(
    problem,
    entrySource("hasExactRoute(node, target)", body),
  );

const recursive = ({
  start = "return visit(node, target);",
  skip = "false",
  leaf = "!node.left && !node.right",
} = {}) =>
  `
    function visit(node, target) {
      if (!node || (${skip})) return false;
      const rest = target - node.val;
      if ((${leaf}) && rest === 0) return true;
      return visit(node.left, rest) || visit(node.right, rest);
    }
    ${start}`;

const iterative = (push = "child", onPush = "") =>
  `
    if (!node) return false;
    const stack = [[node, node.val]];
    while (stack.length) {
      const [room, sum] = stack.pop();
      if (!room.left && !room.right && sum === target) return true;
      for (const child of [room.left, room.right]) {
        if (!(${push})) continue;
        const next = sum + child.val;
        ${onPush}
        stack.push([child, next]);
      }
    }
    return false;`;

test("path-sum accepts both depth-first searches", () => {
  assert.deepEqual(rejected(recursive()), [], "recursive");
  assert.deepEqual(rejected(iterative()), [], "iterative");
});

const shallow = "two shallow routes after a longer dead end";
const cheaper = "cheaper exit is a dead end";
const cancel = "nonzero rooms cancel at the exit";
const zero = "zero-valued rooms";
const falseExit = "zero child hides a longer route";
const zeroStep = "zero room before a nonzero exit";
const overshoot = "overshoot below the entrance";
const negative = "positive entrance with a negative target";
const positive = "negative entrance with a positive target";
const negativeMiss = "negative target opposite a route sum";
const fork = "target at a fork between route sums";
const lone = "node && !node.left && !node.right";
const offTarget = "single room off target";
const leafTest = (leaf) => recursive({ leaf });
const prune = (condition) => iterative("child", `if (${condition}) continue;`);

const atEntry = (condition, result) =>
  recursive({
    start: `if (${condition}) return ${result}; return visit(node, target);`,
  });

const checkSums = (condition) =>
  `
    const sums = [];
    function visit(n, sum) {
      if (!n) return;
      sum += n.val;
      if (!n.left && !n.right) sums.push(sum);
      visit(n.left, sum);
      visit(n.right, sum);
    }
    visit(node, 0);
    return ${condition};`;

const descend = (comparison) =>
  `
    while (node) {
      target -= node.val;
      if (!node.left && !node.right) return target === 0;
      if (!node.left || !node.right) node = node.left || node.right;
      else node = node.left.val ${comparison} node.right.val ? node.left : node.right;
    }
    return false;`;

for (const [name, body, ...labels] of [
  [
    "accept every negative target",
    checkSums("sums.includes(target) || target < 0"),
    negativeMiss,
  ],
  [
    "compare route sums and targets by magnitude",
    checkSums("sums.some((s) => Math.abs(s) === Math.abs(target))"),
    negativeMiss,
  ],
  [
    "accept any target between the route sums",
    checkSums("Math.min(...sums) <= target && target <= Math.max(...sums)"),
    fork,
  ],
  ["accept a fork as a leaf", leafTest("!!node.left === !!node.right"), fork],
  [
    "start at any room",
    recursive({
      start: `function anyStart(n) {
                return !!n && (visit(n, target) || anyStart(n.left) || anyStart(n.right));
              }
              return anyStart(node);`,
    }),
    "route starts at the entrance",
    "target reached before the exit",
    fork,
  ],
  ["check only the left exit", leafTest("!node.left"), "right child only"],
  [
    "prune above a nonnegative target",
    recursive({ skip: "target >= 0 && node.val > target" }),
    "negative after overshoot",
    overshoot,
    cancel,
  ],
  ["prune before pushing a child", prune("next > target"), overshoot],
  [
    "drop a positive room for a negative target",
    recursive({ skip: "target < 0 && node.val > 0" }),
    negative,
  ],
  [
    "drop a negative room for a positive target",
    recursive({ skip: "target > 0 && node.val < 0" }),
    positive,
  ],
  [
    "drop a room of either opposite sign",
    recursive({ skip: "target * node.val < 0" }),
    negative,
    positive,
  ],
  [
    "prune for nonnegative targets",
    prune("target >= 0 && next > target"),
    overshoot,
  ],
  [
    "identify exits by child values",
    leafTest("!node.left?.val && !node.right?.val"),
    falseExit,
  ],
  [
    "skip zero rooms with a nonzero remaining target",
    recursive({ skip: "node.val === 0 && target !== 0" }),
    zeroStep,
  ],
  ["skip zero scores", recursive({ skip: "node.val === 0" }), zero, zeroStep],
  ["reject a zero target", recursive({ skip: "!target" }), zero, cancel],
  ["push only nonzero children", iterative("child?.val"), zero, zeroStep],
  [
    "accept a matching sum when pushing a child",
    iterative("child", "if (next === target) return true;"),
    "target reached before the exit",
    fork,
    falseExit,
  ],
  ["reject a lone entrance", atEntry(lone, false), "single room"],
  [
    "start at the exits",
    recursive({
      start: `if (!node) return false;
              const rest = target - node.val;
              return visit(node.left, rest) || visit(node.right, rest);`,
    }),
    "single room",
  ],
  ["accept any lone entrance", atEntry(lone, true), offTarget],
  ["accept zero on any tree", atEntry("node && target === 0", true), offTarget],
  [
    "treat zero-valued children as absent",
    `
      function visit(n, t) {
        if (!n) return false;
        const exits = [n.left, n.right].filter(child => child?.val);
        if (!exits.length) return n.val === t;
        return exits.some(child => visit(child, t - n.val));
      }
      return visit(node, target);`,
    zero,
    falseExit,
    zeroStep,
  ],
  [
    "prune below a negative target",
    recursive({ skip: "target < 0 && node.val < target" }),
    shallow,
  ],
  [
    "restore the running sum only at leaves",
    `
      let sum = 0;
      function visit(n) {
        if (!n) return false;
        sum += n.val;
        if (n.left || n.right) return visit(n.left) || visit(n.right);
        const found = sum === target;
        sum -= n.val;
        return found;
      }
      return visit(node);`,
    shallow,
  ],
  [
    "check only the deepest level",
    `
      if (!node) return false;
      let level = [[node, node.val]];
      while (true) {
        const next = level.flatMap(([n, sum]) => [n.left, n.right]
          .filter(Boolean).map(child => [child, sum + child.val]));
        if (!next.length) return level.some(([, sum]) => sum === target);
        level = next;
      }`,
    shallow,
  ],
  [
    "require exactly one matching route",
    checkSums("sums.filter(sum => sum === target).length === 1"),
    shallow,
  ],
  [
    "take the cheaper exit, breaking ties left",
    descend("<="),
    shallow,
    cheaper,
  ],
  ["take the cheaper exit, breaking ties right", descend("<"), cheaper],
  ["reject a zero target at entry", atEntry("!target", false), zero, cancel],
  [
    "require a zero entrance for a zero target",
    atEntry("node && target === 0", "node.val === 0"),
    cancel,
  ],
  ["reject a zero-valued entrance", atEntry("!node?.val", false), zero],
]) {
  test(`path-sum rejects the shortcut: ${name}`, () => {
    assert.deepEqual(rejected(body), labels);
  });
}
