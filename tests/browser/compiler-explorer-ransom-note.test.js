import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "ransom-note";

const countOf = (text, letter) => text.split(letter).length - 1;
const sorted = (text) => [...text].sort().join("");

// Whether the box holds as many tiles of each letter as the message uses. With
// `only` just the letter at that place in the message is counted, and any other
// letter only has to appear in the box. With `exact` a spare tile of a letter
// the message uses is refused.
const counts =
  ({ only, exact = false } = {}) =>
  (message, tiles) =>
    [...message].every((letter) => {
      const have = countOf(tiles, letter);
      if (only !== undefined && letter !== message.at(only)) return have > 0;
      const need = countOf(message, letter);
      return exact ? have === need : have >= need;
    });

// How often the most used letter appears.
const largestCount = (text) =>
  Math.max(...[...text].map((letter) => countOf(text, letter)));

// Counts every letter tied as the message's most used. A program that picks one
// of the tied letters accepts whatever this one accepts.
const mostUsed = (message, tiles) => {
  const top = largestCount(message);
  return [...message].every((letter) => {
    const have = countOf(tiles, letter);
    return countOf(message, letter) === top ? have >= top : have > 0;
  });
};

// Compares the largest counts, whichever letters they belong to.
const largestCounts = (message, tiles) =>
  [...message].every((letter) => tiles.includes(letter)) &&
  largestCount(tiles) >= largestCount(message);

// Refuses a message longer than the box before asking `solve`, so a case that
// such a message fails says nothing about `solve`.
const lengthFirst = (solve) => (message, tiles) =>
  message.length <= tiles.length && solve(message, tiles);

// Compares each run of equal letters with the tiles, starting over when the
// letter changes, so a repeat that is spread apart is never added up.
const eachRun = (message, tiles) =>
  message.match(/(.)\1*/g).every((run) => countOf(tiles, run[0]) >= run.length);

// Counts every letter but `z`, as a tally one slot short does.
const skipsZ = (message, tiles) => counts()(message.replaceAll("z", ""), tiles);

// The same slip on the box, which finds no tile for a `z` the message uses.
const tilesSkipZ = (message, tiles) =>
  counts()(message, tiles.replaceAll("z", ""));

// Checks every letter but overwrites the answer each time, so only the last
// letter to appear for the first time decides.
const overwritten = (message, tiles) => {
  let ok = true;
  for (const letter of new Set(message))
    ok = countOf(tiles, letter) >= countOf(message, letter);
  return ok;
};

// Tells one tile of a letter from several but never counts how many.
const oneOrMany = (message, tiles) =>
  [...message].every(
    (letter) => countOf(tiles, letter) >= Math.min(countOf(message, letter), 2),
  );

// Sorting both strings and looking for one inside the other needs the used
// tiles to be neighbors, so an unused letter between them hides the message.
const sortedSubstring = (message, tiles) =>
  sorted(tiles).includes(sorted(message));
const sortedPrefix = (message, tiles) =>
  sorted(tiles).startsWith(sorted(message));

// Walks the message along the sorted tiles, which works only when the message
// is in sorted order too.
const sortedTilesSubsequence = (message, tiles) => {
  let next = 0;
  for (const tile of sorted(tiles)) if (tile === message[next]) next++;
  return next === message.length;
};

test("each added ransom-note case alone rejects its wrong programs", () => {
  for (const [label, name, solve] of [
    // No other case runs short of a letter that is neither at an end of the
    // message nor tied as its most used while the box still holds a tile of it,
    // holds two tiles of a letter that needs three, spreads a repeat apart,
    // uses a `z`, or ends on a new letter the box can supply after one it
    // cannot.
    ["later letter runs short", "first only", counts({ only: 0 })],
    ["later letter runs short", "last only", counts({ only: -1 })],
    ["later letter runs short", "most used", mostUsed],
    ["later letter runs short", "largest counts", largestCounts],
    ["later letter runs short", "eachRun", eachRun],
    ["later letter runs short", "skips z", skipsZ],
    ["later letter runs short", "overwritten", overwritten],
    ["later letter runs short", "one or many", oneOrMany],
    // No other case that can be spelled leaves a spare tile of a letter the
    // message uses, leaves a letter unused between two that it needs, has a
    // message out of sorted order, or uses a `z`.
    ["unused letter between", "exact", counts({ exact: true })],
    ["unused letter between", "sortedSubstring", sortedSubstring],
    ["unused letter between", "sortedPrefix", sortedPrefix],
    ["unused letter between", "subsequence", sortedTilesSubsequence],
    ["unused letter between", "tiles skip z", tilesSkipZ],
  ]) {
    for (const run of [solve, lengthFirst(solve)])
      assert.deepEqual(rejectingLabels(problem, run), [label], name);
  }
});

test("ransom-note cases accept counting every letter", () => {
  assertSolves(
    problem,
    counts(),
    (label) => `counting every letter must pass "${label}"`,
  );
});
