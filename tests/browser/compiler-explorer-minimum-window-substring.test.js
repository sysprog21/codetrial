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

function returnsLastValidSpan(s, t) {
  if (t.length === 0) return "";
  const required = counts(t);
  let last = "";
  let left = 0;
  for (let right = 0; right < s.length; right += 1) {
    let span = s.slice(left, right + 1);
    while (hasCopies(span, required)) {
      last = span;
      left += 1;
      span = s.slice(left, right + 1);
    }
  }
  return last;
}

function requiresExactCopies(s, t) {
  const required = counts(t);
  return shortestSpan(s, t.length, (span) => {
    const available = counts(span);
    return [...required].every(
      ([char, count]) => available.get(char) === count,
    );
  });
}

function trimsBothWays(s, t) {
  const required = counts(t);
  if (!t || !hasCopies(s, required)) return "";

  function trim(span, left) {
    for (const fromLeft of [left, !left]) {
      const shorter = () => (fromLeft ? span.slice(1) : span.slice(0, -1));
      while (hasCopies(shorter(), required)) span = shorter();
    }
    return span;
  }

  const leftFirst = trim(s, true);
  const rightFirst = trim(s, false);
  return leftFirst.length <= rightFirst.length ? leftFirst : rightFirst;
}

function requiresSameOrder(s, t) {
  if (s.length === t.length) return s === t ? s : "";
  return slidingWindow(s, t);
}

test("minimum-window-substring requires every copy and keeps the shortest span", () => {
  // Pin the wrong strings so an absent return cannot satisfy the rejection.
  assert.equal(returnsWholeRead("ABB", "AAB"), "ABB");
  assert.equal(shrinksByKinds("AAACAB", "AAB"), "CAB");
  assert.equal(returnsLastValidSpan("ABCA", "AB"), "BCA");
  assert.equal(requiresExactCopies("ABBC", "ABC"), "");

  assert.deepEqual(rejectingLabels(problem, requiresExactCopies), [
    "a span keeps a spare marker",
  ]);

  assert.equal(trimsBothWays("AXXBXXABXXAXXB", "AB"), "AXXB");
  assert.deepEqual(rejectingLabels(problem, trimsBothWays), [
    "a shorter span lies between longer spans",
  ]);

  assert.deepEqual(rejectingLabels(problem, returnsLastValidSpan), [
    "an earlier span is shorter",
    "a shorter span lies between longer spans",
  ]);
  assert.deepEqual(rejectingLabels(problem, returnsWholeRead), [
    "read as long as the markers but a copy short",
  ]);
  assert.deepEqual(rejectingLabels(problem, shrinksByKinds), [
    "shorter spans lack a required copy",
  ]);
  assert.deepEqual(rejectingLabels(problem, checksKindsOnly), [
    "read as long as the markers but a copy short",
    "shorter spans lack a required copy",
  ]);

  assert.equal(requiresSameOrder("BBAA", "ABBA"), "");
  assert.deepEqual(rejectingLabels(problem, requiresSameOrder), [
    "reordered markers",
  ]);

  assertSolves(
    problem,
    slidingWindow,
    (label) => `sliding window solves "${label}"`,
  );
});
