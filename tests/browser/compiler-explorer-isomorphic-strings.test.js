import test from "node:test";
import assert from "node:assert/strict";
import { judges, assertRejects } from "./compiler-explorer-fixture.js";

test("isomorphic-strings cases reject count-only and one-way substitutions", () => {
  const problem = "isomorphic-strings";
  const label = "repeated positions differ";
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
  const twoWayMapping = (s, t) => {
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
      forward.set(from, to);
      backward.set(to, from);
    }
    return true;
  };
  const perPositionFrequency = (s, t) =>
    [...s].every((ch, index) => count(s, ch) === count(t, t[index]));
  const lowercaseOnly = (s, t) =>
    /^[a-z]+$/.test(s) && /^[a-z]+$/.test(t) && twoWayMapping(s, t);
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
  const joinedIndices = (s, t) =>
    [...s].map((ch) => s.indexOf(ch)).join("") ===
    [...t].map((ch) => t.indexOf(ch)).join("");
  const forgetAfterSecond = (s, t) => {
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
        forward.delete(from);
        backward.delete(to);
      } else {
        forward.set(from, to);
        backward.set(to, from);
      }
    }
    return true;
  };
  for (const [caseLabel, run] of [
    [label, distinctCountOnly],
    [label, sameCounts],
    ["two sources one target", forwardOnly],
    ["inconsistent source mapping", backwardOnly],
    ["mixed character pairs", lowercaseOnly],
    ["joined indices collide past ten", joinedIndices],
    ["different earlier occurrences", seenOnly],
    ["partially unchanged string", noSelfMapping],
    ["partially unchanged string", inPlaceReplacement],
    ["third occurrence changes", forgetAfterSecond],
    ["swapped second appearances", perPositionFrequency],
  ]) {
    assertRejects(
      problem,
      caseLabel,
      run,
      `${caseLabel} must reject ${run.name}`,
    );
  }
  for (const { input, expected, label: caseLabel } of judges[problem].cases) {
    assert.equal(
      twoWayMapping(...input),
      expected,
      `${twoWayMapping.name} must pass "${caseLabel}"`,
    );
  }
});
