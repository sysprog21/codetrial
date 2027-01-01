import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "text-justification";

const fourSpare = "four spare spaces over five gaps";
const oneSpare = "one spare space over five gaps";
const wideGaps = "two spare spaces over three wide gaps";
const twoLines = "one spare space on each of two lines";
const twoSpare = "two spare spaces over five gaps";
const gapCounts = "different gap counts on consecutive stretched lines";
const twoWords = "two-word line before a three-word last line";
const threeThenFive = "three, then five spare spaces on consecutive lines";

// Every program here is this greedy packer with one rule replaced.
// `gap(s, g, k, line)` is the width of gap k on a stretched line whose g gaps
// share s spaces, `leftAligned(last, g)` says which lines are not stretched, and
// `fits(used, lineWidth, count)` whether a word joins the `count` words already
// on a line, which would then need `used` characters.
const layout =
  (
    gap,
    {
      leftAligned = (last, g) => last || g === 0,
      fits = (used, lineWidth) => used <= lineWidth,
    } = {},
  ) =>
  (words, lineWidth) => {
    const lines = [];
    for (let i = 0; i < words.length;) {
      let end = i + 1;
      let letters = words[i].length;
      while (
        end < words.length &&
        fits(letters + words[end].length + (end - i), lineWidth, end - i)
      )
        letters += words[end++].length;
      const line = words.slice(i, end);
      const gaps = line.length - 1;
      const spaces = lineWidth - letters;
      lines.push(
        leftAligned(end === words.length, gaps)
          ? line.join(" ").padEnd(lineWidth)
          : line
              .map((word, k) =>
                k < gaps ? word + " ".repeat(gap(spaces, gaps, k, line)) : word,
              )
              .join(""),
      );
      i = end;
    }
    return lines;
  };

const atMost = (most) => (s, g, k) =>
  Math.floor(s / g) + (k < Math.min(most, s % g) ? 1 : 0);
const leftmost = atMost(Infinity);

// Gives every gap but the last `width` spaces and the last one what is left.
const lastTakesRest = (width) => (s, g, k) =>
  k < g - 1 ? width(s / g) : Math.max(0, s - width(s / g) * (g - 1));

// Deals the spaces of a stretched line over its gaps one at a time, from the
// leftmost gap. `carry` goes on from the gap after the one the line before ended
// on, and `keepSize` deals over as many gaps as the first stretched line has.
const dealing =
  ({ carry = false, keepSize = false } = {}) =>
  (words, lineWidth) => {
    let next = 0;
    let size;
    let widths;
    return layout((s, g, k) => {
      if (k === 0) {
        if (!carry) next = 0;
        if (!keepSize || size === undefined) size = g;
        widths = Array(size).fill(0);
        for (let space = 0; space < s; space++) widths[next++ % size]++;
      }
      return widths[k] ?? 0;
    })(words, lineWidth);
  };

// Remembers the spare count of the first uneven line; `widened(first, spare)` is
// how many gaps a later uneven line widens.
const remembersSpare = (widened) => (words, lineWidth) => {
  let first;
  return layout((s, g, k) => {
    const spare = s % g;
    if (spare) first ??= spare;
    return Math.floor(s / g) + (spare && k < widened(first, spare) ? 1 : 0);
  })(words, lineWidth);
};

// Never makes the even share of a gap wider than on the first stretched line.
const capsEvenShare = (words, lineWidth) => {
  let first;
  return layout((s, g, k) => {
    const share = Math.floor(s / g);
    first ??= share;
    return Math.min(first, share) + (k < s % g ? 1 : 0);
  })(words, lineWidth);
};

// Each row is a wrong layout's name, its gap function and the labels of exactly
// the cases that reject it.
const assertRejectedBy = (table) => {
  for (const [name, gap, labels] of table)
    assert.deepEqual(
      rejectingLabels(problem, layout(gap)),
      labels,
      `the cases that reject "${name}"`,
    );
};

test("text-justification cases reject spare spaces in the wrong gaps", () => {
  assertRejectedBy([
    [
      "all spare spaces in the first gap",
      (s, g, k) => Math.floor(s / g) + (k === 0 ? s % g : 0),
      [fourSpare, wideGaps, twoSpare, gapCounts, threeThenFive],
    ],
    [
      "at most one spare space placed",
      atMost(1),
      [fourSpare, wideGaps, twoSpare, gapCounts, threeThenFive],
    ],
    ["at most two spare spaces placed", atMost(2), [fourSpare, threeThenFive]],
    [
      "at most three spare spaces placed",
      atMost(3),
      [fourSpare, threeThenFive],
    ],
    ["at most four spare spaces placed", atMost(4), [threeThenFive]],
    [
      "gaps rounded up",
      lastTakesRest(Math.ceil),
      [oneSpare, twoSpare, threeThenFive],
    ],
    [
      "gaps rounded to nearest",
      lastTakesRest(Math.round),
      [oneSpare, twoSpare, threeThenFive],
    ],
    [
      "first half of the gaps widened",
      (s, g, k) => Math.floor(s / g) + (s % g && k < g / 2 ? 1 : 0),
      [fourSpare, oneSpare, twoSpare, threeThenFive],
    ],
    [
      "every gap but the last widened for two or more spare spaces",
      (s, g, k) =>
        Math.floor(s / g) + (k < (s % g > 1 ? g - 1 : s % g) ? 1 : 0),
      [twoSpare, threeThenFive],
    ],
    [
      "every gap but the last widened for three or more spare spaces",
      (s, g, k) =>
        Math.floor(s / g) + (k < (s % g > 2 ? g - 1 : s % g) ? 1 : 0),
      [threeThenFive],
    ],
    [
      "widened gaps always two spaces",
      (s, g, k) => (k < s % g ? 2 : Math.floor(s / g)),
      [wideGaps],
    ],
  ]);
});

// The first line of each "over five gaps" case repeats two words, its last one
// included.
test("text-justification cases reject gaps found by word instead of index", () => {
  assertRejectedBy([
    [
      "no gap after a word equal to the last",
      (s, g, k, line) => (line[k] === line.at(-1) ? 0 : leftmost(s, g, k)),
      [fourSpare, oneSpare, twoSpare],
    ],
    [
      "gap looked up at the first equal word",
      (s, g, k, line) => leftmost(s, g, line.indexOf(line[k])),
      [fourSpare, twoSpare],
    ],
  ]);
});

test("text-justification cases reject state kept from the line before", () => {
  for (const [name, solve, labels] of [
    [
      "dealing goes on",
      dealing({ carry: true }),
      [twoLines, gapCounts, threeThenFive],
    ],
    ["gap count kept", dealing({ keepSize: true }), [gapCounts, threeThenFive]],
    [
      "spare count kept",
      remembersSpare((first) => first),
      [gapCounts, threeThenFive],
    ],
    ["spare count capped", remembersSpare(Math.min), [threeThenFive]],
    ["even share capped", capsEvenShare, [threeThenFive]],
  ])
    assert.deepEqual(
      rejectingLabels(problem, solve),
      labels,
      `the cases that reject "${name}"`,
    );
});

test("text-justification cases reject lines aligned or packed wrong", () => {
  for (const [name, options, labels] of [
    [
      "two words aligned left like one",
      { leftAligned: (last, g) => last || g <= 1 },
      [twoWords, threeThenFive],
    ],
    [
      "last line of three or more words stretched",
      { leftAligned: (last, g) => (last && g <= 1) || g === 0 },
      [twoWords],
    ],
    [
      "third or later word refused when it fits exactly",
      {
        fits: (used, lineWidth, count) =>
          count < 2 ? used <= lineWidth : used < lineWidth,
      },
      [twoLines],
    ],
    [
      "space before the second word not counted",
      {
        fits: (used, lineWidth, count) =>
          used - (count === 1 ? 1 : 0) <= lineWidth,
      },
      [threeThenFive],
    ],
  ])
    assert.deepEqual(
      rejectingLabels(problem, layout(leftmost, options)),
      labels,
      `the cases that reject "${name}"`,
    );
});

test("text-justification cases accept spare spaces over the leftmost gaps", () => {
  for (const [name, solve] of [
    ["remainder to the left", layout(leftmost)],
    ["spaces dealt one at a time", dealing()],
  ])
    assertSolves(
      problem,
      solve,
      (caseLabel) => `${name} must pass "${caseLabel}"`,
    );
});
