import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertSolves,
  corners,
  orders,
  rejectingLabels,
  sides,
} from "./compiler-explorer-fixture.js";

const problem = "word-search";

// A depth-first trace of `word` from every cell, with one option per defect:
// `steps` are its moves; `release` frees a used cell when its branch fails;
// `fresh` clears the used cells at each start; `markStart` marks the starting
// tile; `onlyStart` marks the starting tile alone; `reuse` marks no tile; `unmarkInLoop` frees a tile after each failed
// move; `grid` false keeps no used cells and only refuses the previous tile;
// `same` compares a tile with a letter; `boundsFirst` checks bounds before the
// end of the word; `key` names a used tile; `flat` walks the row-major index
// with no row check on a "left" move, a "right" move or both (true); `torus`
// wraps a neighbour off the "rows" or the "cols" edges, or both (true), to
// the opposite one, and `wrapOnly` wraps it only past the "far" edge, as
// `(i + di) % rows` does without `+ rows`, or only past the "near" one;
// `starts` names the count, "rows" or "cols", that bounds both start loops;
// `guard` refuses an "up" move into row 0 or a "left" move into column 0,
// as `i - 1 > 0` does, or an up move from column 0 ("upFromLeft");
// `precheck` refuses a word needing more of a letter than the board holds.
const tracer =
  ({
    steps = sides,
    release = true,
    fresh = false,
    markStart = true,
    onlyStart = false,
    reuse = false,
    unmarkInLoop = false,
    grid = true,
    same = (tile, letter) => tile === letter,
    boundsFirst = false,
    key = (i, j, rows, cols) => i * cols + j,
    flat = false,
    torus = false,
    wrapOnly = false,
    starts = false,
    guard = false,
    precheck = false,
  } = {}) =>
  (board, word) => {
    if (precheck) {
      const held = board.flat().join("");
      const count = (text, letter) => text.split(letter).length - 1;
      if ([...word].some((letter) => count(word, letter) > count(held, letter)))
        return false;
    }
    const rows = board.length;
    const cols = board[0].length;
    const shared = new Set();
    const next = (i, j, [di, dj]) => {
      if (
        (guard === "up" && di < 0 && i + di <= 0) ||
        (guard === "left" && dj < 0 && j + dj <= 0) ||
        (guard === "upFromLeft" && di < 0 && j === 0)
      )
        return [-1, -1];
      // A negative remainder keeps its sign, so `at % size` falls off the
      // near edge.
      const wrap = (at, size) =>
        wrapOnly === "far"
          ? at % size
          : wrapOnly === "near" && at >= 0
            ? at
            : (at + size) % size;
      if (torus)
        return [
          torus === "cols" ? i + di : wrap(i + di, rows),
          torus === "rows" ? j + dj : wrap(j + dj, cols),
        ];
      const wraps = flat === true || flat === (dj < 0 ? "left" : "right");
      if (dj === 0 || !wraps) return [i + di, j + dj];
      const at = (i + di) * cols + j + dj;
      return at < 0 || at >= rows * cols
        ? [-1, -1]
        : [Math.floor(at / cols), at % cols];
    };
    // `before` is the tile the trace came from, `last` the one before that:
    // without a grid, the only tile it refuses is `last`.
    const trace = (used, i, j, k, before, last) => {
      const onBoard = board[i]?.[j] !== undefined;
      if (boundsFirst && !onBoard) return false;
      if (k === word.length) return true;
      if (!onBoard || used.has(key(i, j, rows, cols))) return false;
      if (!grid && last?.[0] === i && last?.[1] === j) return false;
      if (!same(board[i][j], word[k])) return false;
      const mark = !reuse && grid && (onlyStart ? k === 0 : markStart || k > 0);
      if (mark) used.add(key(i, j, rows, cols));
      const found = steps.some((step) => {
        const hit = trace(used, ...next(i, j, step), k + 1, [i, j], before);
        if (!hit && mark && unmarkInLoop) used.delete(key(i, j, rows, cols));
        return hit;
      });
      if (mark && release) used.delete(key(i, j, rows, cols));
      return found;
    };
    const bound = { rows, cols }[starts];
    const span = (n) => [...Array(bound ?? n).keys()];
    return span(rows).some((i) =>
      span(cols).some((j) =>
        trace(fresh ? new Set() : shared, i, j, 0, null, null),
      ),
    );
  };

test("each new word-search case is the only one that rejects its trace", () => {
  // Each defective trace must be rejected by its own case and by no other,
  // so dropping that case lets it pass, with and without the precheck, which
  // a case must hold every letter of its word to get past.
  for (const [name, options, label] of [
    // Every single corner, all four at once, and a neighbour loop that skips
    // di === dj to drop [0, 0].
    ...[
      ...corners.map((corner) => [
        `also steps to ${JSON.stringify(corner)}`,
        [...sides, corner],
      ]),
      ["also steps diagonally", [...sides, ...corners]],
      [
        "loops over every offset but skips di === dj",
        [-1, 0, 1]
          .flatMap((di) => [-1, 0, 1].map((dj) => [di, dj]))
          .filter(([di, dj]) => di !== dj),
      ],
    ].map(([name, steps]) => [
      name,
      { steps },
      "diagonal cell is not adjacent",
    ]),
    ...[
      ["guards the up move with i - 1 > 0", "up"],
      ["never steps up from column 0", "upFromLeft"],
    ].map(([name, guard]) => [
      name,
      { guard },
      "word starts below the first row",
    ]),
    // Only a trace that keeps its marks can depend on the move order.
    ...orders(sides).flatMap((steps) =>
      [false, true].map((fresh) => [
        `keeps the cells of a dead end in ${fresh ? "a grid cleared at each start" : "one grid for every start"}, trying ${JSON.stringify(steps)}`,
        { release: false, fresh, steps },
        "dead end frees its cells",
      ]),
    ),
    [
      "never marks the starting tile",
      { markStart: false },
      "loop back to the first tile",
    ],
    [
      "keeps no used grid and only refuses to step straight back",
      { grid: false },
      "loop back to the first tile",
    ],
    [
      "checks the bounds before the end of the word",
      { boundsFirst: true },
      "word fills a one-tile board",
    ],
    [
      "keys used tiles by row * rows + column",
      { key: (i, j, rows) => i * rows + j },
      "wide board keys every tile apart",
    ],
    [
      "wraps a column off the near edge only",
      { torus: "cols", wrapOnly: "near" },
      "loop back to the first tile",
    ],
    [
      "wraps a row off the near edge only",
      { torus: "rows", wrapOnly: "near" },
      "top row does not touch the bottom row",
    ],
    ...["rows", "cols", true].map((torus) => [
      `wraps ${torus === true ? "rows and columns" : torus} off the far edge only`,
      { torus, wrapOnly: "far" },
      "bottom-right tile does not wrap around",
    ]),
    [
      "bounds both start loops by the column count",
      { starts: "cols" },
      "word starts below the first row",
    ],
    [
      "uppercases the word but not the tiles",
      { same: (tile, letter) => tile === letter.toUpperCase() },
      "word fills a one-tile board",
    ],
    ...[true, "left", "right"].map((flat) => [
      `walks the row-major index with no row check${flat === true ? "" : ` on a ${flat} move`}`,
      { flat },
      "row end does not touch the next row",
    ]),
    [
      "compares letters without regard to case",
      { same: (tile, letter) => tile.toLowerCase() === letter.toLowerCase() },
      "letter case must match",
    ],
  ]) {
    for (const precheck of [false, true]) {
      assert.deepEqual(
        rejectingLabels(problem, tracer({ ...options, precheck })),
        [label],
        `only "${label}" must reject a trace that ${name}${precheck ? ", after a letter-count precheck" : ""}`,
      );
    }
  }
  // A search that cannot step straight up also fails the case whose word
  // steps up into row 0, and a left guard that is off by one fails two
  // earlier cases, so these pin every case that rejects them.
  for (const [name, options, labels] of [
    [
      "types up as [-1, 1]",
      {
        steps: [
          [1, 0],
          [-1, 1],
          [0, 1],
          [0, -1],
        ],
      },
      ["diagonal cell is not adjacent", "word starts below the first row"],
    ],
    [
      "never steps up",
      { steps: sides.filter(([di]) => di !== -1) },
      ["dead end frees its cells", "word starts below the first row"],
    ],
    [
      "guards the left move with j - 1 > 0",
      { guard: "left" },
      ["dead end frees its cells", "wide board keys every tile apart"],
    ],
  ])
    for (const precheck of [false, true])
      assert.deepEqual(
        rejectingLabels(problem, tracer({ ...options, precheck })),
        labels,
        `the cases that reject a trace that ${name}${precheck ? ", after a letter-count precheck" : ""}`,
      );
  // Bounding both start loops by the row count misses columns on a wide
  // board, which three earlier cases already have, so no case is added.
  for (const precheck of [false, true])
    assert.deepEqual(
      rejectingLabels(problem, tracer({ starts: "rows", precheck })),
      [
        "horizontal and vertical path",
        "path bends twice",
        "wide board keys every tile apart",
      ],
      "the earlier wide boards must reject a trace that bounds both start loops by the row count",
    );
  // The "cannot reuse cell" board lacks a second "B", so a trace that marks
  // no tile shows that the precheck prunes before the search.
  assert.deepEqual(rejectingLabels(problem, tracer({ reuse: true })), [
    "cannot reuse cell",
    "loop back to the first tile",
    "word steps back onto a used tile",
  ]);
  assert.deepEqual(
    rejectingLabels(problem, tracer({ reuse: true, precheck: true })),
    ["loop back to the first tile", "word steps back onto a used tile"],
  );
  // Marking only the starting tile lets the search step back onto any other
  // tile. Without the precheck, "cannot reuse cell" also rejects it; behind
  // it, only a board that holds every letter of its word does.
  for (const precheck of [false, true])
    assert.deepEqual(
      rejectingLabels(problem, tracer({ onlyStart: true, precheck })),
      [
        ...(precheck ? [] : ["cannot reuse cell"]),
        "word steps back onto a used tile",
      ],
      `a trace that marks only the starting tile${precheck ? ", after a letter-count precheck" : ""}`,
    );
  // A full wrap crosses both edges, so the far-edge case rejects it too.
  for (const [torus, label] of [
    ["cols", "loop back to the first tile"],
    ["rows", "top row does not touch the bottom row"],
  ])
    for (const precheck of [false, true])
      assert.deepEqual(
        rejectingLabels(problem, tracer({ torus, precheck })),
        [label, "bottom-right tile does not wrap around"],
        `a trace that wraps ${torus} off both edges${precheck ? ", after a letter-count precheck" : ""}`,
      );
  // Freeing a tile inside the move loop lets later moves reuse it. Unless
  // right is first, "word steps back onto a used tile" also rejects it, and
  // so does "cannot reuse cell" without the precheck.
  for (const steps of orders(sides))
    for (const precheck of [false, true]) {
      const rightFirst = steps[0][0] === 0 && steps[0][1] === 1;
      assert.deepEqual(
        rejectingLabels(
          problem,
          tracer({ unmarkInLoop: true, steps, precheck }),
        ),
        rightFirst
          ? ["loop back to the first tile"]
          : [
              ...(precheck ? [] : ["cannot reuse cell"]),
              "loop back to the first tile",
              "word steps back onto a used tile",
            ],
        `a trace that frees a tile inside its move loop, trying ${JSON.stringify(steps)}`,
      );
    }
  for (const precheck of [false, true]) {
    assertSolves(
      problem,
      tracer({ precheck }),
      (label) => `the four-direction trace must pass "${label}"`,
    );
  }
});
