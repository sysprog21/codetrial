import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
  cellKey,
  onEdge,
  rejectingLabels,
  rowCountKey,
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

const interior = "two interior copper cells";
const wide = "copper beyond the square on the right";
const tall = "copper beyond the square below";
const leftFromTop = "copper joined along the top edge";
const winding = "winding copper around bare gaps";
const singleRow = "two regions in one row";
const singleColumn = "two regions in one column";
const copperCount = (grid) => grid.flat().filter((cell) => cell === "1").length;
const fullBounds = (rows, cols) => [rows, cols];
const borders = (rows, cols) => ({
  top: (r) => r === 0,
  bottom: (r) => r === rows - 1,
  left: (r, c) => c === 0,
  right: (r, c) => c === cols - 1,
});

// The first scan direction advances the outer loop, the second the inner loop.
const countRegions =
  (
    moves,
    scan,
    {
      fillBounds = fullBounds,
      scanBounds = fullBounds,
      start = () => true,
      guard,
      key = cellKey,
    } = {},
  ) =>
  (grid) => {
    const size = [grid.length, grid[0].length];
    const [down, right, top = 0, left = 0] = fillBounds(...size);
    const [height, width] = scanBounds(...size);
    // Each group takes only its first available move, like an if/else if.
    const steps = Array.from(moves, (group) =>
      Array.from(group, (move) => offset[move]),
    );
    const [blocked, atBorder] = guard
      ? [offset[guard[0]], borders(...size)[guard[1]]]
      : [[], () => false];
    const seen = new Set();
    const fill = (r, c) => {
      if (grid[r]?.[c] !== "1") return 0;
      const id = key(r, c, ...size);
      if (seen.has(id)) return 0;
      seen.add(id);
      for (const group of steps) {
        for (const [dr, dc] of group) {
          if (dr === 1 && r + 1 >= down) continue;
          if (dr === -1 && r <= top) continue;
          if (dc === -1 && c <= left) continue;
          if (dc === 1 && c + 1 >= right) continue;
          if (dr === blocked[0] && dc === blocked[1] && atBorder(r, c))
            continue;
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
        if (start(r, c, ...size)) count += fill(r, c);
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
        const solve = countRegions(moves, scan);
        const labels = rejectingLabels(problem, solve);
        const forward = scan.includes("R") ? "R" : "L";
        assert.equal(labels.includes(interior), !moves.includes(forward), name);
        const escaped = pinned[scan].includes(moves);
        assert.equal(
          labels.some((item) => original.has(item)),
          !escaped,
          name,
        );
        if (escaped) assertRejects(problem, label, solve, name);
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
          const solve = countRegions(moves, scan);
          const fork = forks.find(
            ([pairs, orders]) => pairs.includes(pair) && orders.includes(scan),
          );
          if (fork)
            assert.deepEqual(rejectingLabels(problem, solve), [fork[2]], name);
          else assertRejectsSome(problem, solve, name);
          if (["DU", "UD", "RL", "LR"].includes(pair)) {
            assertRejects(problem, label, solve, name);
            assert.equal(
              rejectingLabels(problem, solve).some((item) =>
                original.has(item),
              ),
              scan === "UL" && first === "L",
              name,
            );
          }
        });
      }
    }
  }
});

test("number of islands checks all four fill bounds", async (t) => {
  for (const [mistake, bounds, witness] of [
    ["down uses columns", (r, c) => [c, c], "long columns joined above"],
    ["right uses rows", (r) => [r, r], "long rows joined on the left"],
    ["up stops early", (r, c) => [r, c, 1, 0], label],
    ["left stops early", (r, c) => [r, c, 0, 1], label],
    ["down stops early", (r, c) => [r - 1, c], "long columns joined above"],
    ["right stops early", (r, c) => [r, c - 1], "long rows joined on the left"],
  ]) {
    for (const scan of scans) {
      await t.test(`scan ${scan} when ${mistake}`, () => {
        const solve = countRegions(directions, scan, { fillBounds: bounds });
        assertRejects(problem, witness, solve, `scan ${scan} when ${mistake}`);
      });
    }
  }
});

// A move blocked on a border it does not cross, such as up from the left column.
// Scans that rest on one case pin its label.
test("number of islands checks the axis each move crosses", async (t) => {
  for (const [move, border, exact] of [
    ["U", "left", { DR: [winding], RD: [winding] }],
    ["U", "right", { DL: [winding], LD: [winding] }],
    ["D", "left", { UR: [winding], RU: [winding] }],
    ["D", "right", { LU: [winding] }],
    ["L", "top", { DR: [leftFromTop] }],
    ["L", "bottom", { UR: [winding], RU: [winding] }],
    ["R", "top", { DL: [winding], LD: [winding] }],
    ["R", "bottom", { UL: [winding] }],
  ]) {
    for (const scan of scans) {
      const name = `scan ${scan} never moving ${move} from the ${border}`;
      await t.test(name, () => {
        const solve = countRegions(directions, scan, { guard: [move, border] });
        if (exact[scan])
          assert.deepEqual(rejectingLabels(problem, solve), exact[scan], name);
        else assertRejectsSome(problem, solve, name);
      });
    }
  }
});

// The column runs the other way from the row, so a count that reads only one
// side of each gap fails one of them.
test("number of islands counts regions in a single row or column", () => {
  const solve = countRegions(directions, "DR");
  const both = [singleRow, singleColumn];
  const besideGap = (line, step) =>
    line.filter((cell, i) => cell === "1" && line[i + step] === "0").length;
  for (const [mistake, shortcut, labels] of [
    ["counting copper cells", copperCount, both],
    [
      "adding one to the bare cells",
      (line) => 1 + line.length - copperCount(line),
      both,
    ],
    [
      "adding one to the starts after a gap",
      (line) => 1 + besideGap(line, -1),
      [singleRow],
    ],
    [
      "adding one to the ends before a gap",
      (line) => 1 + besideGap(line, 1),
      [singleColumn],
    ],
  ]) {
    const wrong = (grid) =>
      grid.length === 1 || grid[0].length === 1
        ? shortcut(grid.flat())
        : solve(grid);
    assert.deepEqual(rejectingLabels(problem, wrong), labels, mistake);
  }
});

test("number of islands scans the entire rectangle", async (t) => {
  for (const [mistake, bounds, witnesses] of [
    ["rows use columns", (r, c) => [c, c], [tall, singleColumn]],
    ["columns use rows", (r) => [r, r], [wide, singleRow]],
    [
      "dimensions are swapped",
      (r, c) => [c, r],
      [wide, tall, singleRow, singleColumn],
    ],
  ]) {
    for (const scan of scans) {
      await t.test(`scan ${scan} when ${mistake}`, () => {
        const solve = countRegions(directions, scan, { scanBounds: bounds });
        assert.deepEqual(rejectingLabels(problem, solve), witnesses);
      });
    }
  }
});

test("number of islands checks row-major and column-major keys", async (t) => {
  for (const scan of scans) {
    await t.test(`scan ${scan} with the wrong row-major stride`, () => {
      const solve = countRegions(directions, scan, {
        key: rowCountKey,
      });
      const expected = ["DL", "LD"].includes(scan)
        ? ["long rows joined on the left", wide, leftFromTop]
        : [wide, leftFromTop];
      assert.deepEqual(rejectingLabels(problem, solve), expected);
    });
    await t.test(`scan ${scan} with the wrong column-major stride`, () => {
      const solve = countRegions(directions, scan, {
        key: (r, c, rows, cols) => c * cols + r,
      });
      const expected = ["DL", "LD", "LU", "UL"].includes(scan)
        ? [tall]
        : ["long columns joined above", tall];
      assert.deepEqual(rejectingLabels(problem, solve), expected);
    });
    await t.test(`scan ${scan} with the correct column-major stride`, () => {
      const solve = countRegions(directions, scan, {
        key: (r, c, rows) => c * rows + r,
      });
      assertSolves(problem, solve, (label) => label);
    });
  }
});

// Counts each copper cell its fills from the edge never reach as one more region.
const edgeOnly = (scan) => (grid) => {
  const reached = new Set();
  const key = (...cell) => {
    reached.add(cellKey(...cell));
    return cellKey(...cell);
  };
  const count = countRegions(directions, scan, { start: onEdge, key })(grid);
  return count + copperCount(grid) - reached.size;
};

test("number of islands fills regions away from the edge", async (t) => {
  for (const scan of scans) {
    await t.test(`scan ${scan} starting fills only on the edge`, () => {
      assert.deepEqual(rejectingLabels(problem, edgeOnly(scan)), [interior]);
    });
  }
});
