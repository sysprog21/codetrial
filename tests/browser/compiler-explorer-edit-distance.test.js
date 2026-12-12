import { test } from "node:test";
import { assertRejects, assertSolves } from "./compiler-explorer-fixture.js";

function rollingDistance(source, target) {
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
  return lastComputed?.[source.length];
}

test("empty target requires deleting all source characters", () => {
  const problem = "edit-distance";
  for (const [name, fallback] of [
    ["returning zero when no row was computed", () => 0],
    ["counting distinct source characters", (source) => new Set(source).size],
  ]) {
    assertRejects(
      problem,
      "empty target",
      (source, target) => rollingDistance(source, target) ?? fallback(source),
      `"empty target" must reject ${name}`,
    );
  }
  assertSolves(
    problem,
    (source, target) => rollingDistance(source, target) ?? source.length,
    (label) => `"${label}" must expect the minimum edit distance`,
  );
});
