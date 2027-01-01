import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "group-anagrams";

function groupByKey(words, keyFor) {
  const groups = new Map();
  for (const word of words) {
    const key = keyFor(word);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(word);
  }
  return [...groups.values()];
}

test("group-anagrams judge rejects a distinct-letter key", () => {
  const groupByDistinctLetters = (words) =>
    groupByKey(words, (word) => [...new Set(word)].sort().join(""));
  assert.deepEqual(rejectingLabels(problem, groupByDistinctLetters), [
    "same letters with different counts",
    "long words with swapped letter counts",
  ]);
});

test("group-anagrams judge rejects a character-code sum key", () => {
  const groupBySum = (words) =>
    groupByKey(words, (word) =>
      [...word].reduce((sum, char) => sum + char.charCodeAt(0), 0),
    );
  assert.deepEqual(rejectingLabels(problem, groupBySum), [
    "different letter sets must stay separate",
  ]);
});

test("group-anagrams judge rejects a character-code XOR key", () => {
  const groupByXor = (words) =>
    groupByKey(words, (word) =>
      [...word].reduce((xor, char) => xor ^ char.charCodeAt(0), 0),
    );
  assert.deepEqual(rejectingLabels(problem, groupByXor), [
    "different letter sets must stay separate",
    "long words with swapped letter counts",
  ]);
});

test("group-anagrams judge rejects a combined sum and XOR key", () => {
  const groupBySumAndXor = (words) =>
    groupByKey(words, (word) => {
      let sum = 0;
      let xor = 0;
      for (const char of word) {
        const code = char.charCodeAt(0);
        sum += code;
        xor ^= code;
      }
      return `${sum}:${xor}`;
    });
  assert.deepEqual(rejectingLabels(problem, groupBySumAndXor), [
    "different letter sets must stay separate",
  ]);
});

test("group-anagrams judge rejects a count key without separators", () => {
  const groupByJoinedCounts = (words) =>
    groupByKey(words, (word) => {
      const counts = Array(26).fill(0);
      for (const char of word) counts[char.charCodeAt(0) - 97]++;
      return counts.join("");
    });
  assert.deepEqual(rejectingLabels(problem, groupByJoinedCounts), [
    "long words with swapped letter counts",
  ]);
});

test("group-anagrams judge accepts a sorted key that preserves counts", () => {
  const groupBySortedWord = (words) =>
    groupByKey(words, (word) => [...word].sort().join(""));
  assertSolves(problem, groupBySortedWord, (label) => label);
});
