import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "minimum-window-substring";

const counts = (text) => {
  const result = new Map();
  for (const char of text) result.set(char, (result.get(char) ?? 0) + 1);
  return result;
};

const hasCopies = (span, required) => {
  const available = counts(span);
  return [...required].every(([char, count]) => available.get(char) >= count);
};

const hasKinds = (span, kinds) =>
  [...kinds].every((char) => span.includes(char));

function shortestSpan(s, minLength, covers) {
  for (let length = minLength; length <= s.length; length += 1) {
    for (let start = 0; start + length <= s.length; start += 1) {
      const span = s.slice(start, start + length);
      if (covers(span)) return span;
    }
  }
  return "";
}

function returnsWholeRead(s, t) {
  if (s.length < t.length || !hasKinds(s, new Set(t))) return "";
  const required = counts(t);
  return shortestSpan(s, t.length, (span) => hasCopies(span, required)) || s;
}

function checksKindsOnly(s, t) {
  const kinds = new Set(t);
  return shortestSpan(s, t.length, (span) => hasKinds(span, kinds));
}

function shrinksByKinds(s, t) {
  return hasCopies(s, counts(t)) ? checksKindsOnly(s, t) : "";
}

function slidingWindow(s, t) {
  if (t.length === 0) return "";
  const balance = counts(t);
  let missing = t.length;
  let left = 0;
  let bestStart = 0;
  let bestLength = Infinity;
  for (let right = 0; right < s.length; right += 1) {
    const added = s[right];
    if (balance.has(added)) {
      const count = balance.get(added);
      if (count > 0) missing -= 1;
      balance.set(added, count - 1);
    }
    while (missing === 0) {
      const length = right - left + 1;
      if (length < bestLength) {
        bestStart = left;
        bestLength = length;
      }
      const removed = s[left];
      left += 1;
      if (balance.has(removed)) {
        const count = balance.get(removed) + 1;
        balance.set(removed, count);
        if (count > 0) missing += 1;
      }
    }
  }
  return Number.isFinite(bestLength)
    ? s.slice(bestStart, bestStart + bestLength)
    : "";
}

test("minimum-window-substring distinguishes missing copies from short spans", () => {
  assert.deepEqual(rejectingLabels(problem, returnsWholeRead), [
    "input lacks a required copy",
  ]);
  assert.deepEqual(rejectingLabels(problem, shrinksByKinds), [
    "shorter spans lack a required copy",
  ]);
  assert.deepEqual(rejectingLabels(problem, checksKindsOnly), [
    "input lacks a required copy",
    "shorter spans lack a required copy",
  ]);
  assertSolves(
    problem,
    slidingWindow,
    (label) => `sliding window solves "${label}"`,
  );
});
