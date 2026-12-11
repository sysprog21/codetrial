import { test } from "node:test";
import { assertRejects, assertSolves } from "./compiler-explorer-fixture.js";

function rollingDistance(source, target, useInitialRow) {
  let row = Array.from({ length: source.length + 1 }, (_, index) => index);
  let lastComputed;
  for (let i = 1; i <= target.length; i++) {
    lastComputed = [i];
    for (let j = 1; j <= source.length; j++) {
      const cost = source[j - 1] === target[i - 1] ? 0 : 1;
      lastComputed[j] = Math.min(
        row[j] + 1,
        lastComputed[j - 1] + 1,
        row[j - 1] + cost,
      );
    }
    row = lastComputed;
  }
  if (useInitialRow) return row[source.length];
  return lastComputed?.[source.length] ?? 0;
}

test("empty target requires deleting all source characters", () => {
  const problem = "edit-distance";
  assertRejects(
    problem,
    "empty target",
    (source, target) => rollingDistance(source, target, false),
    "The judge must reject returning zero when no row was computed",
  );
  assertSolves(
    problem,
    (source, target) => rollingDistance(source, target, true),
    (label) => `"${label}" must expect the minimum edit distance`,
  );
});
