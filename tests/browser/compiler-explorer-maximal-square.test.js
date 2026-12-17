import { test } from "node:test";
import { assertRejects, assertSolves } from "./compiler-explorer-fixture.js";

// The side of the largest square ending at each cell, grown from the
// neighbours `skip` does not name: "up", "left" and "diagonal" (above-left).
const largestPanelArea =
  (skip = "") =>
  (matrix) => {
    const side = matrix.map((row) => row.map(() => 0));
    let best = 0;
    matrix.forEach((row, i) =>
      row.forEach((cell, j) => {
        if (cell !== "1") return;
        const near = {
          up: i ? side[i - 1][j] : 0,
          left: j ? side[i][j - 1] : 0,
          diagonal: i && j ? side[i - 1][j - 1] : 0,
        };
        delete near[skip];
        side[i][j] = 1 + Math.min(...Object.values(near));
        best = Math.max(best, side[i][j]);
      }),
    );
    return best * best;
  };

test("maximal-square cases need every neighbour of a square's corner", () => {
  // In every other built-in case the upper-left and left cells of each larger
  // square are usable, so a DP that never looked at one of them still passed
  // them all. Only "square area four" catches the DP that skips the cell
  // above.
  for (const [skip, label] of [
    ["up", "square area four"],
    ["diagonal", "blocked diagonal corner"],
    ["left", "blocked left neighbour"],
  ]) {
    assertRejects(
      "maximal-square",
      label,
      largestPanelArea(skip),
      `a DP that skips the ${skip} neighbour must not pass`,
    );
  }
  // A half turn makes the same DP skip the original lower-right neighbour.
  const skipDiagonal = largestPanelArea("diagonal");
  assertRejects(
    "maximal-square",
    "blocked diagonal corner",
    (grid) => skipDiagonal(grid.map((row) => [...row].reverse()).reverse()),
    "a reverse DP that skips the lower-right neighbour must not pass",
  );
  assertSolves(
    "maximal-square",
    largestPanelArea(),
    (label) => `the three-neighbour DP must pass "${label}"`,
  );
});
