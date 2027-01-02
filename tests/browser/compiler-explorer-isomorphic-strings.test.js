import test from "node:test";
import assert from "node:assert/strict";
import { pinnedCase, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "isomorphic-strings";
const distinctCountOnly = (s, t) => new Set(s).size === new Set(t).size;
const count = (text, ch) => text.split(ch).length - 1;
const sameCounts = (s, t) => {
  const profile = (text) =>
    [...new Set(text)]
      .map((ch) => count(text, ch))
      .sort((a, b) => a - b)
      .join();
  return profile(s) === profile(t);
};
const forwardOnly = (s, t) => {
  const forward = new Map();
  for (let index = 0; index < s.length; index += 1) {
    if (forward.has(s[index]) && forward.get(s[index]) !== t[index])
      return false;
    forward.set(s[index], t[index]);
  }
  return true;
};
const backwardOnly = (s, t) => forwardOnly(t, s);
const twoWayMapping = (s, t) =>
  s.length === t.length && forwardOnly(s, t) && backwardOnly(s, t);
const perPositionFrequency = (s, t) =>
  [...s].every((ch, index) => count(s, ch) === count(t, t[index]));
const lowercaseOnly = (s, t) =>
  /^[a-z]+$/.test(s) && /^[a-z]+$/.test(t) && twoWayMapping(s, t);
const caseFoldedMapping = (s, t) =>
  twoWayMapping(s.toLowerCase(), t.toLowerCase());
const lowercaseTarget = (s, t) => twoWayMapping(s, t.toLowerCase());
const trimmedMapping = (s, t) => twoWayMapping(s.trim(), t.trim());
const lettersOnly = (s, t) => {
  const letters = (text) => text.replace(/[^A-Za-z]/g, "");
  return twoWayMapping(letters(s), letters(t));
};
const isLetter = (ch) => /[A-Za-z]/.test(ch);
const mapFilteredPairs = (s, t, keep) => {
  let left = "";
  let right = "";
  for (let i = 0; i < s.length; i += 1) {
    if (!keep(s[i], t[i])) continue;
    left += s[i];
    right += t[i];
  }
  return twoWayMapping(left, right);
};
const skipNonLetterPairs = (s, t) =>
  mapFilteredPairs(s, t, (a, b) => isLetter(a) && isLetter(b));
const skipSpacePairs = (s, t) =>
  mapFilteredPairs(s, t, (a, b) => a !== " " && b !== " ");
const skipTargetSpaces = (s, t) => mapFilteredPairs(s, t, (_, b) => b !== " ");
const skipSourceNonletters = (s, t) => mapFilteredPairs(s, t, isLetter);
const skipSourceAfterCountCheck = (s, t) =>
  distinctCountOnly(s, t) && skipSourceNonletters(s, t);
const skipTargetAfterCountCheck = (s, t) => skipSourceAfterCountCheck(t, s);
const trimTarget = (s, t) => twoWayMapping(s, t.trim());
const endpointsMatch = (s, t) =>
  [...s].every((ch) => t[s.indexOf(ch)] === t[s.lastIndexOf(ch)]);
const endpointsOnly = (s, t) => endpointsMatch(s, t) && endpointsMatch(t, s);
const seenOnly = (s, t) => {
  const seenS = new Set();
  const seenT = new Set();
  for (let index = 0; index < s.length; index += 1) {
    if (seenS.has(s[index]) !== seenT.has(t[index])) return false;
    seenS.add(s[index]);
    seenT.add(t[index]);
  }
  return true;
};
const requiresChange = (s, t) => s !== t && twoWayMapping(s, t);
const noSelfMapping = (s, t) =>
  twoWayMapping(s, t) && [...s].every((ch, index) => ch !== t[index]);
const inPlaceReplacement = (s, t) => {
  if (!distinctCountOnly(s, t)) return false;
  const pairs = [...s].map((ch, index) => [ch, t[index]]);
  for (const [from, to] of pairs) s = s.replaceAll(from, to);
  return s === t;
};
const lastSeen = (s, t, Table, offset) => {
  if (!distinctCountOnly(s, t)) return false;
  const left = new Table(128);
  const right = new Table(128);
  for (let i = 0; i < s.length; i += 1) {
    const a = s.charCodeAt(i);
    const b = t.charCodeAt(i);
    if (left[a] !== right[b]) return false;
    left[a] = right[b] = i + offset;
  }
  return true;
};
const lastSeenAfterCountCheck = (s, t) => lastSeen(s, t, Uint32Array, 0);
const bytePositions = (s, t) => lastSeen(s, t, Uint8Array, 1);
const widePositions = (s, t) => lastSeen(s, t, Uint32Array, 1);
const joinedIndices = (s, t, offset = 0) =>
  [...s].map((ch) => s.indexOf(ch) + offset).join("") ===
  [...t].map((ch) => t.indexOf(ch) + offset).join("");
const joinedOneBased = (s, t) => joinedIndices(s, t, 1);
const joinedAfterCountCheck = (s, t) =>
  distinctCountOnly(s, t) && joinedIndices(s, t);
const boxedIndices = (s, t, firstOnly = false) => {
  // Model Java Integer identity with the default cache through 127.
  const box = (i) => (i < 128 ? i : [i]);
  const source = new Map();
  const target = new Map();
  return [...s].every((ch, i) => {
    const same = source.get(ch) === target.get(t[i]);
    if (!firstOnly || !source.has(ch)) source.set(ch, box(i));
    if (!firstOnly || !target.has(t[i])) target.set(t[i], box(i));
    return same;
  });
};
const boxedFirstIndices = (s, t) => boxedIndices(s, t, true);
const rejectThird = (s, t) =>
  [...new Set(s)].every((ch) => count(s, ch) < 3) && twoWayMapping(s, t);
const overwriteResult = (s, t) => {
  const forward = new Map();
  const backward = new Map();
  let valid = true;
  for (let index = 0; index < s.length; index += 1) {
    const from = s[index];
    const to = t[index];
    valid =
      (!forward.has(from) || forward.get(from) === to) &&
      (!backward.has(to) || backward.get(to) === from);
    forward.set(from, to);
    backward.set(to, from);
  }
  return valid;
};
const forgetMappings = (s, t, forgetForward) => {
  const forward = new Map();
  const backward = new Map();
  for (let index = 0; index < s.length; index += 1) {
    const from = s[index];
    const to = t[index];
    if (
      (forward.has(from) && forward.get(from) !== to) ||
      (backward.has(to) && backward.get(to) !== from)
    )
      return false;
    if (forward.has(from) && backward.has(to)) {
      if (forgetForward) forward.delete(from);
      backward.delete(to);
    } else {
      forward.set(from, to);
      backward.set(to, from);
    }
  }
  return true;
};
const forgetAfterSecond = (s, t) => forgetMappings(s, t, true);
const forgetBackwardAfterSecond = (s, t) => forgetMappings(s, t, false);
const forgetForwardAfterSecond = (s, t) => forgetBackwardAfterSecond(t, s);
const overwriteAfterCountCheck = (s, t) =>
  distinctCountOnly(s, t) && overwriteResult(s, t);
const forgetAfterCountCheck = (s, t) =>
  distinctCountOnly(s, t) && forgetAfterSecond(s, t);
const newFinalPair = "third occurrence before a new pair";
const thirdTarget = "third target occurrence";
const longRepeat = "one letter repeated 130 times";
const collision = "twelfth letter trades places with a repeat";
const firstRepeat = "different first repeat positions";
const oneBasedCollision = "late letter trades places with its repeat";
const middlePair = "different middle pair";
const sourceDigits = "two distinct source digits";
const targetDigits = "two distinct target digits";
const outerSpaces = "spaces at both ends";
const trailingSpaces = "two trailing spaces";
const unchanged = "unchanged letter pairs";
const latePair = "new pair after a long run";
const targetSpaces = "two trailing target spaces";
const conflictingLast = "conflicting last substitution";
const countRejections = [
  "repeated positions differ",
  "different earlier occurrences",
  "swapped second appearances",
  collision,
  firstRepeat,
  oneBasedCollision,
  middlePair,
  sourceDigits,
  targetDigits,
  newFinalPair,
  trailingSpaces,
  targetSpaces,
];

test("isomorphic-strings: a byte wraps the last position of x", () => {
  // The last b and x were at positions 2 and 258, both stored as 2 in a byte,
  // so only this case rejects bytePositions in the table below.
  const s = "ab" + "a".repeat(256) + "b";
  const t = "xy" + "x".repeat(256) + "x";
  assert.deepEqual(pinnedCase(problem, conflictingLast).input, [s, t]);
});

for (const [run, labels] of [
  [twoWayMapping, []],
  [bytePositions, [conflictingLast]],
  [widePositions, []],
  [distinctCountOnly, [...countRejections, conflictingLast]],
  [sameCounts, countRejections],
  [
    forwardOnly,
    ["two sources one target", "late target collision", thirdTarget],
  ],
  [
    backwardOnly,
    [
      "inconsistent source mapping",
      "third occurrence changes",
      "repeated source digit",
      "new pair at the end",
    ],
  ],
  [
    seenOnly,
    [
      "different earlier occurrences",
      "swapped second appearances",
      collision,
      oneBasedCollision,
      trailingSpaces,
      targetSpaces,
      conflictingLast,
    ],
  ],
  [lowercaseOnly, ["mixed character pairs", "mixed case target", outerSpaces]],
  [caseFoldedMapping, ["mixed character pairs", "mixed case target"]],
  [lettersOnly, ["mixed character pairs", outerSpaces]],
  [lowercaseTarget, ["mixed case target"]],
  [trimmedMapping, ["mixed character pairs", outerSpaces]],
  [lastSeenAfterCountCheck, [firstRepeat, sourceDigits, targetDigits]],
  [joinedIndices, [collision]],
  [joinedOneBased, [oneBasedCollision]],
  [joinedAfterCountCheck, [collision]],
  [requiresChange, [unchanged]],
  [noSelfMapping, ["partially unchanged string", unchanged]],
  [inPlaceReplacement, ["partially unchanged string"]],
  [overwriteResult, ["new pair at the end", newFinalPair]],
  [forgetAfterSecond, ["third occurrence changes", thirdTarget, newFinalPair]],
  [overwriteAfterCountCheck, [newFinalPair]],
  [forgetAfterCountCheck, [newFinalPair]],
  [forgetForwardAfterSecond, ["third occurrence changes"]],
  [forgetBackwardAfterSecond, [thirdTarget]],
  [
    skipNonLetterPairs,
    [
      "third occurrence changes",
      "repeated source digit",
      sourceDigits,
      targetDigits,
      trailingSpaces,
      targetSpaces,
    ],
  ],
  [skipSpacePairs, [trailingSpaces, targetSpaces]],
  [skipTargetSpaces, [targetSpaces]],
  [
    skipSourceNonletters,
    ["repeated source digit", sourceDigits, trailingSpaces],
  ],
  [endpointsOnly, [middlePair]],
  [skipSourceAfterCountCheck, [sourceDigits, trailingSpaces]],
  [skipTargetAfterCountCheck, [targetDigits, targetSpaces]],
  [trimTarget, [outerSpaces]],
  [rejectThird, ["third occurrence stays the same", longRepeat, latePair]],
  [boxedIndices, [longRepeat, latePair]],
  [boxedFirstIndices, [latePair]],
  [
    perPositionFrequency,
    ["swapped second appearances", collision, oneBasedCollision],
  ],
]) {
  test(`isomorphic-strings judge: ${run.name}`, () => {
    assert.deepEqual(rejectingLabels(problem, run), labels);
  });
}
