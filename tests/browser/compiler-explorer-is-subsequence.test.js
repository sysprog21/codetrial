import { test } from "node:test";
import { assertRejects } from "./compiler-explorer-fixture.js";

test("is-subsequence cases reject order-blind shortcuts", () => {
  // Whether t holds at least as many of each letter as s: right about
  // multiplicity, blind to order. Several shortcuts bolt an order check on.
  const enough = (s, t) => {
    const have = new Map();
    for (const c of t) have.set(c, (have.get(c) ?? 0) + 1);
    return [...s].every((c) => {
      const left = have.get(c) ?? 0;
      have.set(c, left - 1);
      return left > 0;
    });
  };

  // Whether every position is found and each keeps `order` with the one
  // before it.
  const ordered = (order) => (positions) =>
    positions.every(
      (at, i) => at >= 0 && (i === 0 || order(positions[i - 1], at)),
    );
  const increasing = ordered((a, b) => a < b);
  const nondecreasing = ordered((a, b) => a <= b);
  const firsts = (letters, t) => [...letters].map((c) => t.indexOf(c));
  const lasts = (letters, t) => [...letters].map((c) => t.lastIndexOf(c));

  const twoPointer = (s, t) => {
    let i = 0;
    for (const c of t) if (c === s[i]) i += 1;
    return i === s.length;
  };

  for (const [label, shortcut, why] of [
    [
      "reversed character order",
      enough,
      "having every letter often enough is not having them in order",
    ],
    [
      "same repeated letter in both",
      (s, t) => increasing(firsts(s, t)),
      "a repeated letter must match a later copy, not the first one again",
    ],
    [
      "same repeated letter in both",
      (s, t) => increasing(lasts(s, t)),
      "a repeated letter must match an earlier copy, not the last one again",
    ],
    [
      "second copy comes too late",
      (s, t) =>
        enough(s, t) &&
        (s.length < 2 || t.indexOf(s[0]) < t.lastIndexOf(s.at(-1))),
      "the letters between the first and the last must be in order too",
    ],
    [
      "second copy comes too late",
      (s, t) => {
        let at = 0;
        for (const c of s) {
          at = t.indexOf(c, at);
          if (at < 0) return false;
        }
        return enough(s, t);
      },
      "the search must step past each match",
    ],
    [
      "second copy comes too late",
      (s, t) => enough(s, t) && nondecreasing(firsts(s, t)),
      "first positions in order do not put the later copies in order",
    ],
    [
      "second copy comes too late",
      (s, t) => enough(s, t) && increasing(firsts(new Set(s), t)),
      "distinct letters in order do not put the repeated ones in order",
    ],
    [
      "second copy comes too late",
      (s, t) => (s.length >= t.length ? s === t : nondecreasing(firsts(s, t))),
      "a shorter s needs its later copies in order, not just its first ones",
    ],
    [
      "letters present but out of order",
      (s, t) => (s.length === t.length ? s === t : enough(s, t)),
      "a shorter s must be in order too",
    ],
    [
      "letters present but out of order",
      (s, t) => [...s].every((c, i) => t.indexOf(c, i) >= 0),
      "each search must start past the previous match",
    ],
    [
      "both empty",
      (s, t) => t.length > 0 && twoPointer(s, t),
      "the empty string is a subsequence of the empty string",
    ],
    [
      "empty t",
      (s, t) => s.length < 2 || twoPointer(s, t),
      "a single letter must still be found in t",
    ],
    [
      "single letter absent",
      (s, t) => (s.length < 2 ? s.length <= t.length : twoPointer(s, t)),
      "a single letter must be found in t, not just fit in it",
    ],
    [
      "single letter later in t",
      (s, t) => {
        if (s === "") return true;
        let at = t.indexOf(s[0]);
        for (let i = 1; i < s.length && at >= 0; i += 1) {
          at = t.indexOf(s[i], at + 1);
          if (i === s.length - 1) return at >= 0;
        }
        return false;
      },
      "a one-letter s is found once its only letter is",
    ],
    [
      "match away from both ends",
      (s, t) => (s === "" || s[0] === t[0]) && twoPointer(s, t),
      "the first match need not be at the start of t",
    ],
    [
      "match away from both ends",
      (s, t) => (s === "" || s.at(-1) === t.at(-1)) && twoPointer(s, t),
      "the last match need not be at the end of t",
    ],
    [
      "match away from both ends",
      (s, t) => [...t].filter((c) => s.includes(c)).join("") === s,
      "t may hold extra copies of the letters of s",
    ],
    [
      "match away from both ends",
      (s, t) => enough(s, t) && nondecreasing(lasts(s, t)),
      "an earlier copy can be the one that matches",
    ],
    [
      "match away from both ends",
      (s, t) => increasing([...s].map((c, i) => t.indexOf(c, i))),
      "each search must start past the previous match, not at the letter's index in s",
    ],
    [
      "match away from both ends",
      (s, t) => {
        const seen = new Map();
        return increasing(
          [...s].map((c) => {
            const nth = seen.get(c) ?? 0;
            seen.set(c, nth + 1);
            let at = -1;
            for (let k = 0; k <= nth && (k === 0 || at >= 0); k += 1) {
              at = t.indexOf(c, at + 1);
            }
            return at;
          }),
        );
      },
      "the nth copy in s need not match the nth copy in t",
    ],
    [
      "repeat after a gap",
      (s, t) => {
        let i = 0;
        let last = -1;
        for (let j = 0; j < t.length; j += 1) {
          if (s[i] !== t[j]) continue;
          if (i > 0 && s[i] === s[i - 1] && j !== last + 1) return false;
          last = j;
          i += 1;
        }
        return i === s.length;
      },
      "two copies of a letter may have other letters between them",
    ],
  ]) {
    assertRejects("is-subsequence", label, shortcut, why);
  }
});
