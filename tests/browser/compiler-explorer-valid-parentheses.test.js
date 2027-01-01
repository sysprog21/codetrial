import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  booleanInWorker,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "valid-parentheses";
const unclosed = 'unclosed after a pair: s="()((()"';
const onePass =
  's.replaceAll("()", "").replaceAll("[]", "").replaceAll("{}", "")';

// Keep the odd-length guard so the existing single opener cannot distinguish
// these checks. Only the empty stack at the end settles the even-length case.
const walk = ({ finish = "stack.length === 0", onPair = "" } = {}) =>
  booleanInWorker(
    problem,
    "s",
    `if (s.length % 2) return false;
     const stack = [], pairs = { ")": "(", "]": "[", "}": "{" };
     for (const c of s) {
       if (c in pairs) {
         if (stack.pop() !== pairs[c]) return false;
         ${onPair}
       } else stack.push(c);
     }
     return ${finish};`,
  );

for (const [name, solve, label] of [
  ["a walk without the final stack check", walk({ finish: "true" }), unclosed],
  [
    "the first balanced prefix",
    walk({ onPair: "if (!stack.length) return true;" }),
    unclosed,
  ],
  ["a closing last character", walk({ finish: "s.at(-1) in pairs" }), unclosed],
  [
    "a single pass of pair removal",
    booleanInWorker(problem, "s", `return ${onePass}.length === 0;`),
    'nested parentheses: s="(())"',
  ],
]) {
  test(`valid-parentheses cases reject ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), [label]);
  });
}

test("valid-parentheses cases accept a full stack walk and pair removal", () => {
  assertSolves(problem, walk(), (name) => `stack: ${name}`);
  const removePairs = booleanInWorker(
    problem,
    "s",
    `let previous;
     do {
       previous = s;
       s = ${onePass};
     } while (s !== previous);
     return s.length === 0;`,
  );
  assertSolves(problem, removePairs, (name) => `pair removal: ${name}`);
});
