import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "h-index";
const high = "one small and two larger counts";
const low = "equal groups of small and large counts";

const scan = (counts) => {
  let h = 0;
  while (h < counts.length && counts[h] >= h + 1) h++;
  return h;
};
const cited = (counts, h) => counts.filter((count) => count >= h).length;

const textSort = (counts) => scan(counts.sort().reverse());
const loweredTextSort = (counts) => {
  let h = textSort(counts);
  while (cited(counts, h) < h) h--;
  return h;
};
const raisedTextSort = (counts) => {
  let h = textSort(counts);
  while (cited(counts, h + 1) > h) h++;
  return h;
};
const clampedTextSort = (counts) =>
  textSort(counts.map((count) => Math.min(count, counts.length)));
const smallBuckets = (counts) => {
  const seen = Array(101).fill(0);
  for (const count of counts) if (count <= 100) seen[count]++;
  for (let h = 100, sum = 0; h > 0; h--) {
    if ((sum += seen[h]) >= h) return h;
  }
  return 0;
};

test("h-index cases reject text sorting and capped counting", () => {
  for (const [solve, labels, message] of [
    [
      textSort,
      [high, low],
      "both new cases must reject descending text sorting",
    ],
    [
      loweredTextSort,
      [low],
      "the second case must reject a downward correction",
    ],
    [raisedTextSort, [high], "the first case must reject an upward correction"],
    [smallBuckets, [low], "the second case must reject buckets capped at 100"],
    [
      clampedTextSort,
      [high],
      "the first case must reject clamped text sorting",
    ],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, solve),
      labels,
      `${solve.name}: ${message}`,
    );
  }
});

test("h-index cases accept numeric sorting and threshold counting", () => {
  const numericSort = (counts) => scan(counts.sort((a, b) => b - a));
  const thresholdCount = (counts) => {
    let best = 0;
    for (let h = 1; h <= counts.length; h++) {
      if (cited(counts, h) >= h) best = h;
    }
    return best;
  };
  for (const solve of [numericSort, thresholdCount]) {
    assertSolves(
      problem,
      solve,
      (label) => `${solve.name} must pass "${label}"`,
    );
  }
});
