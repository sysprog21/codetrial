import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const PROBLEM = "substring-with-concatenation-of-all-words";
const TWO_BEFORE = "two letters before the block";
const ONE_EACH_SIDE = "one letter on each side of the block";
const NEIGHBOURS = "block at two neighbouring offsets";
const EQUAL_CODES = "two equal codes at neighbouring offsets";
const DIFFERENT_CODES = "two different codes at offsets three apart";

// Checks a whole block at every offset that is a multiple of `step(size)`.
const scan = (step) => (s, words) => {
  const size = words[0].length;
  const wanted = [...words].sort().join();
  const found = [];
  for (let at = 0; at + size * words.length <= s.length; at += step(size)) {
    const chunks = words.map((_, i) =>
      s.slice(at + i * size, at + (i + 1) * size),
    );
    if (chunks.sort().join() === wanted) found.push(at);
  }
  return found;
};

// Slides one window per alignment, a chunk at a time. `alignments` is how many
// it tries, `clearsHave` and `clearsUsed` whether each one starts from empty
// counts and from a zero total, and `stops` tells from the chunk codes whether
// to end after the first alignment with a match.
const slide =
  (
    alignments,
    { clearsHave = true, clearsUsed = true, stops = () => false } = {},
  ) =>
  (s, words) => {
    const size = words[0].length;
    const need = new Map();
    for (const word of words) need.set(word, (need.get(word) ?? 0) + 1);
    const found = [];
    let have = new Map();
    let used = 0;
    const add = (chunk, by) => {
      have.set(chunk, (have.get(chunk) ?? 0) + by);
      used += by;
    };
    for (let start = 0; start < alignments(size, words); start++) {
      if (clearsHave) have = new Map();
      if (clearsUsed) used = 0;
      let left = start;
      for (let at = start; at + size <= s.length; at += size) {
        const chunk = s.slice(at, at + size);
        if (!need.has(chunk)) {
          [have, used, left] = [new Map(), 0, at + size];
          continue;
        }
        add(chunk, 1);
        // Counts left over from another alignment can stay too high after the
        // window is empty, so the wrong version needs the bound to stop.
        for (; have.get(chunk) > need.get(chunk) && left <= at; left += size)
          add(s.slice(left, left + size), -1);
        if (used === words.length) found.push(left);
      }
      if (stops(words) && found.length) break;
    }
    return found;
  };

for (const [fault, solve, labels] of [
  [
    "tries only multiples of the chunk length",
    scan((size) => size),
    [TWO_BEFORE, ONE_EACH_SIDE, NEIGHBOURS, EQUAL_CODES, DIFFERENT_CODES],
  ],
  [
    "slides a single alignment",
    slide(() => 1),
    [TWO_BEFORE, ONE_EACH_SIDE, NEIGHBOURS, EQUAL_CODES, DIFFERENT_CODES],
  ],
  [
    "keeps counts between alignments",
    slide((size) => size, { clearsHave: false, clearsUsed: false }),
    [ONE_EACH_SIDE, NEIGHBOURS, EQUAL_CODES],
  ],
  [
    "keeps only the total between alignments",
    slide((size) => size, { clearsUsed: false }),
    [NEIGHBOURS, EQUAL_CODES],
  ],
  [
    "keeps only the counts between alignments",
    slide((size) => size, { clearsHave: false }),
    [ONE_EACH_SIDE, NEIGHBOURS, EQUAL_CODES],
  ],
  [
    "stops at the first alignment with a match",
    slide((size) => size, { stops: () => true }),
    [NEIGHBOURS, EQUAL_CODES, DIFFERENT_CODES],
  ],
  [
    "stops at the first match only for several codes",
    slide((size) => size, { stops: (words) => words.length > 1 }),
    [EQUAL_CODES, DIFFERENT_CODES],
  ],
  [
    "stops at the first match only for different codes",
    slide((size) => size, { stops: (words) => new Set(words).size > 1 }),
    [DIFFERENT_CODES],
  ],
  [
    "slides one alignment per chunk code",
    slide((_, words) => words.length),
    [TWO_BEFORE, NEIGHBOURS],
  ],
]) {
  test(`${PROBLEM} rejects a search that ${fault}`, () => {
    assert.deepEqual(rejectingLabels(PROBLEM, solve), labels);
  });
}

for (const [name, solve] of [
  ["a scan of every offset", scan(() => 1)],
  ["a window per alignment", slide((size) => size)],
]) {
  test(`${PROBLEM} accepts ${name}`, () => {
    assertSolves(PROBLEM, solve, (label) => `${name} must pass "${label}"`);
  });
}
