import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAnswer } from "../../web/lib.js";
import {
  judges,
  pinnedCase,
  assertSolves,
} from "./compiler-explorer-fixture.js";

test("insert-interval cases reject an early last-block read and a kept block start", () => {
  const merge = (intervals, [start, end]) => {
    const before = intervals.filter(([, b]) => b < start);
    const after = intervals.filter(([a]) => a > end);
    const overlapping = intervals.filter(([a, b]) => b >= start && a <= end);
    return [
      ...before,
      [
        Math.min(start, ...overlapping.map(([a]) => a)),
        Math.max(end, ...overlapping.map(([, b]) => b)),
      ],
      ...after,
    ];
  };
  const lastBlockFirst = (intervals, block) =>
    block[0] > intervals[intervals.length - 1][1]
      ? [...intervals, block]
      : merge(intervals, block);
  const label = "no existing blocks";
  assertSolves(
    "insert-interval",
    merge,
    (name) => `"${name}" must expect the merged blocks`,
  );
  const { input } = pinnedCase("insert-interval", label);
  assert.throws(
    () => lastBlockFirst(...structuredClone(input)),
    TypeError,
    `"${label}" must reject reading the last block before checking for one`,
  );
  // Starts the merged block where the first overlapped block starts, even when
  // the new block starts earlier. `overlaps` decides whether a block that
  // begins where the new one ends counts as that first block.
  const keepsBlockStart =
    (overlaps) =>
    (intervals, [start, end]) => {
      const first = intervals.find(([a, b]) => b >= start && overlaps(a, end));
      return merge(intervals, [first ? first[0] : start, end]);
    };
  const early = "new block starts before the block it overlaps";
  const inclusive = keepsBlockStart((a, end) => a <= end);
  const strict = keepsBlockStart((a, end) => a < end);
  for (const [solve, comparison] of [
    [inclusive, "inclusive"],
    [strict, "strict"],
  ]) {
    const judge = judges["insert-interval"];
    const rejected = judge.cases
      .filter(
        (row) => !checkAnswer(judge, row, solve(...structuredClone(row.input))),
      )
      .map(({ label: name }) => name);
    assert.deepEqual(
      rejected,
      [early],
      `the ${comparison} overlap test must fail only "${early}"`,
    );
  }
  // Both miss the case above the same way. A new block ending where the old
  // one begins separates them: only the inclusive test keeps the old start,
  // and the judge's comparison must tell the two results apart.
  const boundary = {
    label: "new block ends where the old one starts",
    input: [[[3, 5]], [1, 3]],
    expected: [[1, 5]],
  };
  const judge = judges["insert-interval"];
  const answer = (solve) =>
    checkAnswer(judge, boundary, solve(...structuredClone(boundary.input)));
  assert.equal(answer(inclusive), false, "the inclusive test keeps [3, 5]");
  assert.equal(answer(strict), true, "the strict test merges to [1, 5]");
});
