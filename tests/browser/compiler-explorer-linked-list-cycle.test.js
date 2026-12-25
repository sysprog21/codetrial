import assert from "node:assert/strict";
import { test } from "node:test";
import {
  rejectingLabels,
  runJsWorkerCase,
} from "./compiler-explorer-fixture.js";

const problem = "linked-list-cycle";

// Only the worker sees pos. The candidate receives the head of the list it built.
const inWorker = (body) => (values, pos) => {
  const { actual, error } = runJsWorkerCase(
    problem,
    `self.__codetrialEntry = function hasHandoffLoop(head) { ${body} };`,
    [values, pos],
  );
  assert.equal(error, undefined);
  assert.equal(typeof actual, "boolean");
  return actual;
};

const visited = (key) => `
  const seen = new Set();
  for (let node = head; node; node = node.next) {
    if (seen.has(${key})) return true;
    seen.add(${key});
  }
  return false;`;

const floyd = ({
  before = "",
  meeting = "slow === fast",
  exit = "false",
} = {}) => `
  let slow = head, fast = head;
  while (fast && fast.next) {
    ${before}
    slow = slow.next;
    fast = fast.next.next;
    if (${meeting}) return true;
  }
  return ${exit};`;

test("linked-list-cycle distinguishes revisiting a task from seeing its value again", () => {
  // All four tasks share a value, so comparing values fails whether
  // fast starts at the head or one task ahead.
  const even = "four tasks with repeated values and no loop";
  const odd = "five tasks with no loop";
  const selfLoop = "single task points to itself";
  const pair = "two tasks with no loop";
  const longLoop = "five tasks in a loop";
  for (const [name, body, labels] of [
    ["Floyd", floyd(), []],
    ["Node references", visited("node"), []],
    [
      "Remember only three tasks",
      `const recent = [];
       for (let n = 0; head && n < 10000; n++, head = head.next) {
         if (recent.includes(head)) return true;
         recent.push(head);
         if (recent.length > 3) recent.shift();
       }
       return false;`,
      [longLoop],
    ],
    [
      "Look ahead only three links",
      `for (let n = 0; head && n < 10000; n++, head = head.next) {
         let next = head.next;
         for (let i = 0; next && i < 3; i++, next = next.next) {
           if (next === head) return true;
         }
       }
       return false;`,
      [longLoop],
    ],
    ["Successor", "return !!head?.next;", [even, odd, pair]],
    ["Visited values", visited("node.val"), [even]],
    [
      "Equal values",
      floyd({ meeting: "fast && slow.val === fast.val" }),
      [even],
    ],
    [
      "Equal values with fast one task ahead",
      `let slow = head, fast = head?.next;
       while (fast && fast.next) {
         if (slow.val === fast.val) return true;
         slow = slow.next;
         fast = fast.next.next;
       }
       return false;`,
      [even],
    ],
    [
      "Compare before moving",
      floyd({ before: "if (slow === fast) return true;" }),
      [even, odd, pair],
    ],
    ["Fast reaches null", floyd({ exit: "!!head && !fast" }), [even, pair]],
    [
      "Compare after a walk that may take no steps",
      `if (!head || !head.next) return false;
       let slow = head, fast = head;
       while (fast.next && fast.next.next) {
         slow = slow.next;
         fast = fast.next.next;
         if (slow === fast) break;
       }
       return slow === fast;`,
      [pair],
    ],
    [
      "Mark visited tasks with zero",
      `while (head) {
         if (head.val === 0) return true;
         head.val = 0;
         head = head.next;
       }
       return false;`,
      [odd],
    ],
    ["Fast stops at tail", floyd({ exit: "!!head?.next && !!fast" }), [odd]],
    [
      "Dismiss a self-loop",
      "if (head && head.next === head) return false;" + floyd(),
      [selfLoop],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, inWorker(body)), labels, name);
  }
});
