import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  rejectingLabels,
  typedInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "merge-two-sorted-lists";

// The remainder step already returns the other list when either is empty.
const merge = (before = "") =>
  typedInWorker(
    problem,
    "list1, list2",
    `${before}
    const dummy = { next: null };
    let tail = dummy;
    while (list1 && list2) {
      if (list1.val <= list2.val) {
        tail.next = list1;
        list1 = list1.next;
      } else {
        tail.next = list2;
        list2 = list2.next;
      }
      tail = tail.next;
    }
    tail.next = list1 || list2;
    return dummy.next;`,
    "object",
  );

test("merge-two-sorted-lists cases reject dropping the left list", () => {
  assert.deepEqual(
    rejectingLabels(problem, merge("if (!list2) return null;")),
    ["right empty"],
  );
});

test("merge-two-sorted-lists cases accept a two-way merge", () => {
  assertSolves(problem, merge(), (label) => `two-way merge: ${label}`);
});
