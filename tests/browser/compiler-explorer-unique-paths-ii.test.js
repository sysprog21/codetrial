import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

// Route counts kept in one row, top to bottom. With `resetEdge` the first cell
// goes back to 1 on every open row instead of keeping the count from the row
// above, so a shelf higher up the first column blocks nothing below it.
const rowCounts =
  (resetEdge = false) =>
  (layout) => {
    const ways = layout[0].map((_, c) => (c ? 0 : 1));
    for (const row of layout)
      row.forEach((shelf, c) => {
        if (shelf) ways[c] = 0;
        else if (c) ways[c] += ways[c - 1];
        else if (resetEdge) ways[c] = 1;
      });
    return ways.at(-1);
  };

// A full table. With `edgeFromSelf` an open first-column cell is 1 instead of
// the count of the cell above it.
const tableCounts =
  (edgeFromSelf = false) =>
  (layout) => {
    const ways = layout.map((row) => row.map(() => 0));
    layout.forEach((row, r) =>
      row.forEach((shelf, c) => {
        if (shelf) return;
        if (r === 0 && c === 0) ways[r][c] = 1;
        else if (c === 0 && edgeFromSelf) ways[r][c] = 1;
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
  // Each slip fails only the case that puts a shelf on its edge, so dropping
  // that case lets it pass again.
  const column = "single column blocked path";
  const row = "single row blocked path";
  for (const [name, count, labels] of [
    ["Control: 1-D row", rowCounts(), []],
    ["Control: 2-D table", tableCounts(), []],
    ["1-D row resets the first column to 1", rowCounts(true), [column]],
    ["2-D first column filled cell by cell", tableCounts(true), [column]],
    [
      "Mirror: 1-D column resets the first row to 1",
      transposed(rowCounts(true)),
      [row],
    ],
    [
      "Mirror: 2-D first row filled cell by cell",
      transposed(tableCounts(true)),
      [row],
    ],
  ]) {
    assert.deepEqual(
      rejectingLabels("unique-paths-ii", count),
      labels,
      `the cases that reject "${name}"`,
    );
  }
});
