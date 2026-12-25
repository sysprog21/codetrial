import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

// Route counts kept in one row, top to bottom. On every open row at least
// `resetWidth` bays wide the first cell goes back to 1 instead of keeping the
// count from the row above, so a shelf higher up the first column blocks
// nothing below it. The default width is one no row reaches.
const rowCounts =
  (resetWidth = Infinity) =>
  (layout) => {
    const ways = layout[0].map((_, c) => (c ? 0 : 1));
    for (const row of layout)
      row.forEach((shelf, c) => {
        if (shelf) ways[c] = 0;
        else if (c) ways[c] += ways[c - 1];
        else if (row.length >= resetWidth) ways[c] = 1;
      });
    return ways.at(-1);
  };

// A full table. An open first-column cell below the start takes the count of
// the cell above it. In a layout at least `resetWidth` bays wide it is set
// instead: to 1 with `edge` "self", and with "bay above" to 1 unless the bay
// above it is a shelf, so a shelf two or more bays up blocks nothing. The
// default width is one no layout reaches.
const tableCounts =
  (edge, resetWidth = Infinity) =>
  (layout) => {
    const ways = layout.map((row) => row.map(() => 0));
    layout.forEach((row, r) =>
      row.forEach((shelf, c) => {
        if (shelf) return;
        if (r === 0 && c === 0) ways[r][c] = 1;
        else if (c === 0 && row.length >= resetWidth)
          ways[r][c] = edge === "bay above" && layout[r - 1][0] ? 0 : 1;
        else ways[r][c] = (r ? ways[r - 1][c] : 0) + (c ? ways[r][c - 1] : 0);
      }),
    );
    return ways.at(-1).at(-1);
  };

// Swapping rows and columns keeps the number of routes and moves a
// first-column slip to the first row.
const transposed = (count) => (layout) =>
  count(layout[0].map((_, c) => layout.map((row) => row[c])));

test("unique-paths-ii cases reject routes counted past a shelf on either edge", () => {
  // Each slip fails only the cases that put a shelf on its edge, so dropping
  // those cases lets it pass again. A slip that counts a one-bay-wide layout
  // correctly, or clears only the bay right past a shelf, fails only the
  // two-bay case on its edge. Each row is checked with its first-row mirror
  // too, so no slip is pinned on one edge only.
  const column = "single column blocked path";
  const row = "single row blocked path";
  const wideColumn = "shelf below the start in two columns";
  const wideRow = "shelf beside the start in two rows";
  for (const [name, count, columns, rows] of [
    ["Control: 1-D row", rowCounts(), [], []],
    ["Control: 2-D table", tableCounts(), [], []],
    [
      "1-D row resets the first column to 1",
      rowCounts(1),
      [column, wideColumn],
      [row, wideRow],
    ],
    [
      "2-D first column filled cell by cell",
      tableCounts("self", 1),
      [column, wideColumn],
      [row, wideRow],
    ],
    [
      "1-D row resets the first column only when two bays wide",
      rowCounts(2),
      [wideColumn],
      [wideRow],
    ],
    [
      "2-D first column filled cell by cell only when two bays wide",
      tableCounts("self", 2),
      [wideColumn],
      [wideRow],
    ],
    [
      "2-D first column read from the bay above",
      tableCounts("bay above", 1),
      [wideColumn],
      [wideRow],
    ],
  ]) {
    assert.deepEqual(
      rejectingLabels("unique-paths-ii", count),
      columns,
      `the cases that reject "${name}"`,
    );
    assert.deepEqual(
      rejectingLabels("unique-paths-ii", transposed(count)),
      rows,
      `the cases that reject "Mirror: ${name}"`,
    );
  }
});
