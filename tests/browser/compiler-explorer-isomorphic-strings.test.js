import test from "node:test";
import assert from "node:assert/strict";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

test("isomorphic-strings cases reject count-only and one-way substitutions", () => {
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
  const skipSourceNonletters = (s, t) => mapFilteredPairs(s, t, isLetter);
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
  const noSelfMapping = (s, t) =>
    twoWayMapping(s, t) && [...s].every((ch, index) => ch !== t[index]);
  const inPlaceReplacement = (s, t) => {
    if (!distinctCountOnly(s, t)) return false;
    const pairs = [...s].map((ch, index) => [ch, t[index]]);
    for (const [from, to] of pairs) s = s.replaceAll(from, to);
    return s === t;
  };
  const lastSeenAfterCountCheck = (s, t) => {
    if (!distinctCountOnly(s, t)) return false;
    const left = new Uint32Array(128);
    const right = new Uint32Array(128);
    for (let i = 0; i < s.length; i += 1) {
      const a = s.charCodeAt(i);
      const b = t.charCodeAt(i);
      if (left[a] !== right[b]) return false;
      left[a] = right[b] = i;
    }
    return true;
  };
  const joinedIndices = (s, t, offset = 0) =>
    [...s].map((ch) => s.indexOf(ch) + offset).join("") ===
    [...t].map((ch) => t.indexOf(ch) + offset).join("");
  const joinedOneBased = (s, t) => joinedIndices(s, t, 1);
  const joinedAfterCountCheck = (s, t) =>
    distinctCountOnly(s, t) && joinedIndices(s, t);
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
  const thirdTarget = "third target occurrence";
  const collision = "joined indices collide past ten";
  const firstRepeat = "different first repeat positions";
  const oneBasedCollision = "one-based indices collide past ten";
  const countRejections = [
    "repeated positions differ",
    "different earlier occurrences",
    "swapped second appearances",
    collision,
    firstRepeat,
    oneBasedCollision,
  ];
  for (const [run, labels] of [
    [twoWayMapping, []],
    [distinctCountOnly, countRejections],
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
      ],
    ],
    [lowercaseOnly, ["mixed character pairs", "mixed case target"]],
    [caseFoldedMapping, ["mixed character pairs", "mixed case target"]],
    [lettersOnly, ["mixed character pairs"]],
    [lowercaseTarget, ["mixed case target"]],
    [trimmedMapping, ["mixed character pairs"]],
    [lastSeenAfterCountCheck, [firstRepeat]],
    [joinedIndices, [collision]],
    [joinedOneBased, [oneBasedCollision]],
    [joinedAfterCountCheck, [collision]],
    [noSelfMapping, ["partially unchanged string"]],
    [inPlaceReplacement, ["partially unchanged string"]],
    [overwriteResult, ["new pair at the end"]],
    [forgetAfterSecond, ["third occurrence changes", thirdTarget]],
    [forgetForwardAfterSecond, ["third occurrence changes"]],
    [forgetBackwardAfterSecond, [thirdTarget]],
    [skipNonLetterPairs, ["third occurrence changes", "repeated source digit"]],
    [skipSourceNonletters, ["repeated source digit"]],
    [rejectThird, ["third occurrence stays the same"]],
    [
      perPositionFrequency,
      ["swapped second appearances", collision, oneBasedCollision],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, run), labels, run.name);
  }
});
