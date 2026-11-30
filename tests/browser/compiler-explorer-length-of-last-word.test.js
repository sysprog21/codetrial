import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("length-of-last-word cases reject only the targeted shortcuts", () => {
  const problem = "length-of-last-word";
  const label = "last word shorter than the first";
  const longest = (s) =>
    Math.max(
      ...s
        .split(" ")
        .filter(Boolean)
        .map((w) => w.length),
    );
  assert.deepEqual(rejectingLabels(problem, longest), [label]);

  const forwardScan = (s) => {
    let len = 0;
    let last = 0;
    for (const c of s) {
      if (c === " ") {
        if (len > 0) last = len;
        len = 0;
      } else len++;
    }
    return Math.max(len, last);
  };
  assert.deepEqual(rejectingLabels(problem, forwardScan), [label]);

  const backwardScan = (s) => {
    let len = 0;
    for (let i = s.length - 1; i > 0; i--) {
      if (s[i] === " ") {
        if (len > 0) break;
      } else {
        len++;
      }
    }
    return Math.max(1, len);
  };
  assert.deepEqual(rejectingLabels(problem, backwardScan), [
    "single word without spaces",
  ]);

  assertSolves(
    problem,
    (s) => s.trimEnd().split(" ").pop().length,
    (caseLabel) => `the last word must pass "${caseLabel}"`,
  );
});
