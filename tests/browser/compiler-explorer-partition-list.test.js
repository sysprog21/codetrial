import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pinnedCase,
  rejectingLabels,
  typedInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "partition-list";

// The worker builds the queue from the case's scores and reads the returned
// head back, so each solution relinks the nodes a candidate's code would get.
const inWorker = (body) => typedInWorker(problem, "head, x", body, "object");

// The queue sorted on `key`, the source of a function of one node, and
// relinked, so the correct and the faulty sort differ only in their key.
const sortedBy = (key) => `
  const nodes = [];
  for (let node = head; node; node = node.next) nodes.push(node);
  const key = ${key};
  nodes.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  nodes.forEach((node, i) => {
    node.next = nodes[i + 1] ?? null;
  });
  return nodes[0] ?? null;`;

test("partition-list keeps the small jobs in queue order and a queue with none", () => {
  const outOfOrder = "small jobs out of score order";
  const noneSmall = "no job below the threshold";
  for (const [name, body, labels, output] of [
    [
      "Two lists behind dummy heads",
      `const small = { next: null }, large = { next: null };
       let low = small, high = large;
       for (let node = head; node; node = node.next) {
         if (node.val < x) low = low.next = node;
         else high = high.next = node;
       }
       high.next = null;
       low.next = large.next;
       return small.next;`,
      [],
    ],
    [
      "Stable sort on score below the threshold",
      sortedBy("(node) => (node.val < x ? 0 : 1)"),
      [],
    ],
    [
      "Move each small job after the last one",
      `const dummy = { next: head };
       let last = dummy, prev = dummy;
       while (prev.next) {
         const node = prev.next;
         if (node.val >= x) prev = node;
         else if (last === prev) last = prev = node;
         else {
           prev.next = node.next;
           node.next = last.next;
           last.next = node;
           last = node;
         }
       }
       return dummy.next;`,
      [],
    ],
    [
      "Sort the small jobs by score",
      sortedBy("(node) => (node.val < x ? node.val : Infinity)"),
      [outOfOrder],
      [-1, 0, 1, 3, 4],
    ],
    [
      "Insert each later small job after the first",
      `const small = { next: null }, large = { next: null };
       let first = null, high = large;
       for (let node = head, next; node; node = next) {
         next = node.next;
         if (node.val >= x) high = high.next = node;
         else if (first) [node.next, first.next] = [first.next, node];
         else (first = small.next = node).next = null;
       }
       let low = first ?? small;
       while (low.next) low = low.next;
       [low.next, high.next] = [large.next, null];
       return small.next;`,
      [outOfOrder],
      [1, -1, 0, 3, 4],
    ],
    [
      "Return the first small job",
      `let smallHead = null, smallTail = null, largeHead = null, largeTail = null;
       for (let node = head; node; node = node.next) {
         if (node.val < x) {
           smallTail ? (smallTail.next = node) : (smallHead = node);
           smallTail = node;
         } else {
           largeTail ? (largeTail.next = node) : (largeHead = node);
           largeTail = node;
         }
       }
       if (largeTail) largeTail.next = null;
       if (smallTail) smallTail.next = largeHead;
       return smallHead;`,
      [noneSmall],
      [],
    ],
  ]) {
    const solve = inWorker(body);
    // A faulty program must go wrong the way it was added for.
    if (output !== undefined) {
      const { input } = pinnedCase(problem, labels[0]);
      assert.deepEqual(solve(...structuredClone(input)), output, name);
    }
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  }
});
