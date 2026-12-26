import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  rejectingLabels,
  sides,
} from "./compiler-explorer-fixture.js";

const problem = "number-of-islands";
const [D, U, R, L] = sides;
const offset = { D, U, R, L };
const directions = Object.keys(offset);
const scans = ["DR", "RD", "DL", "LD", "UR", "RU", "LU", "UL"];
const original = new Set([
  "one big region",
  "three regions",
  "single copper cell",
  "all bare board",
  "diagonal cells stay apart",
]);
// This case alone catches every original escape and all opposite else-if pairs.
const label = "branches joined through the middle";

// These fills passed the original five cases in the listed scan orders.
const pinned = {
  DR: ["DR", "DUR", "DRL"],
  RD: ["DR", "DUR", "DRL"],
  DL: ["DL", "DUL", "DRL"],
  LD: ["DL", "DUL", "DRL"],
  UR: ["DUR"],
  RU: ["DUR"],
  LU: ["DUL"],
  UL: [],
};

const fullBounds = (rows, cols) => [rows, cols];

// The first scan direction advances the outer loop, the second the inner loop.
const countRegions =
  (moves, scan, { fillBounds = fullBounds, scanBounds = fullBounds } = {}) =>
  (grid) => {
    const [down, right] = fillBounds(grid.length, grid[0].length);
    const [height, width] = scanBounds(grid.length, grid[0].length);
    // Each group takes only its first available move, like an if/else if.
    const steps = Array.from(moves, (group) =>
      Array.from(group, (move) => offset[move]),
    );
    const fill = (r, c) => {
      if (grid[r]?.[c] !== "1") return 0;
      grid[r][c] = "0";
      for (const group of steps) {
        for (const [dr, dc] of group) {
          if (dr === 1 && r + 1 >= down) continue;
          if (dc === 1 && c + 1 >= right) continue;
          if (fill(r + dr, c + dc)) break;
        }
      }
      return 1;
    };
    const rows = [...Array(height).keys()];
    const cols = [...Array(width).keys()];
    if (scan.includes("U")) rows.reverse();
    if (scan.includes("L")) cols.reverse();
    const rowMajor = "DU".includes(scan[0]);
    let count = 0;
    for (const i of rowMajor ? rows : cols) {
      for (const j of rowMajor ? cols : rows) {
        const [r, c] = rowMajor ? [i, j] : [j, i];
        count += fill(r, c);
      }
    }
    return count;
  };

test("number of islands requires a complete flood fill", async (t) => {
  for (const scan of scans) {
    await t.test(`scan ${scan} with all four directions`, () => {
      assertSolves(problem, countRegions(directions, scan), (label) => label);
    });
    for (let mask = 1; mask < 15; mask++) {
      const moves = directions.filter((_, i) => mask & (1 << i)).join("");
      const name = `scan ${scan} moving only ${moves}`;
      await t.test(name, () => {
        const labels = rejectingLabels(problem, countRegions(moves, scan));
        const escaped = pinned[scan].includes(moves);
        assert.equal(
          labels.some((item) => original.has(item)),
          !escaped,
          name,
        );
        if (escaped) assert.ok(labels.includes(label), name);
      });
    }
  }
});

test("number of islands requires independent neighbour checks", async (t) => {
  const forks = [
    [["DL", "LD"], ["UR", "RU"], "forks around a diagonal gap"],
    [["UR", "RU"], ["DL", "LD"], "forks rotated half a turn"],
    [["UL", "LU"], ["DR", "RD"], "forks rotated clockwise"],
    [["DR", "RD"], ["LU", "UL"], "forks mirrored left to right"],
  ];
  for (const first of directions) {
    for (const second of directions) {
      if (first === second) continue;
      const pair = first + second;
      const moves = [pair, ...directions.filter((d) => !pair.includes(d))];
      for (const scan of scans) {
        const name = `scan ${scan} checking ${first} else ${second}`;
        await t.test(name, () => {
          const labels = rejectingLabels(problem, countRegions(moves, scan));
          const fork = forks.find(
            ([pairs, orders]) => pairs.includes(pair) && orders.includes(scan),
          );
          if (fork) assert.deepEqual(labels, [fork[2]], name);
          else assert.ok(labels.length > 0, name);
          if (["DU", "UD", "RL", "LR"].includes(pair)) {
            assert.ok(labels.includes(label), name);
            assert.equal(
              labels.some((item) => original.has(item)),
              scan === "UL" && first === "L",
              name,
            );
          }
        });
      }
    }
  }
});

test("number of islands checks both fill bounds", async (t) => {
  for (const [mistake, bounds, witness] of [
    ["down uses columns", (r, c) => [c, c], "long columns joined above"],
    ["right uses rows", (r) => [r, r], "long rows joined on the left"],
    ["down stops early", (r, c) => [r - 1, c], "long columns joined above"],
    ["right stops early", (r, c) => [r, c - 1], "long rows joined on the left"],
  ]) {
    for (const scan of scans) {
      await t.test(`scan ${scan} when ${mistake}`, () => {
        const solve = countRegions(directions, scan, { fillBounds: bounds });
        assert.ok(rejectingLabels(problem, solve).includes(witness));
      });
    }
  }
});

test("number of islands scans the entire rectangle", async (t) => {
  const wide = "copper beyond the square on the right";
  const tall = "copper beyond the square below";
  for (const [mistake, bounds, witnesses] of [
    ["rows use columns", (r, c) => [c, c], [tall]],
    ["columns use rows", (r) => [r, r], [wide]],
    ["dimensions are swapped", (r, c) => [c, r], [wide, tall]],
  ]) {
    for (const scan of scans) {
      await t.test(`scan ${scan} when ${mistake}`, () => {
        const solve = countRegions(directions, scan, { scanBounds: bounds });
        assert.deepEqual(rejectingLabels(problem, solve), witnesses);
      });
    }
  }
});
