import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "zigzag-conversion";

// Places each character by its index in a cycle of `2 * numRows - 2`, with no
// one-row guard: at one row the cycle is 0, every index is NaN, and nothing lands.
const byCycleIndex = (s, numRows) => {
  const cycle = 2 * numRows - 2;
  const rows = Array(numRows).fill("");
  [...s].forEach((ch, i) => {
    const k = i % cycle;
    rows[k < numRows ? k : cycle - k] += ch;
  });
  return rows.join("");
};

// Reverses direction at either end row, starting upward so the first turn
// at row 0 points down. At one row it turns once, then climbs past the only
// row, and each later character joins an undefined slot as "undefined<ch>".
const flipAtEitherEnd = (s, numRows) => {
  const rows = Array(numRows).fill("");
  let row = 0;
  let step = -1;
  for (const ch of s) {
    rows[row] += ch;
    if (row === 0 || row === numRows - 1) step = -step;
    row += step;
  }
  return rows.join("");
};

const guardedBy = (skip) => (solve) => (s, numRows) =>
  skip(s, numRows) ? s : solve(s, numRows);
const guarded = guardedBy((s, numRows) => numRows === 1);

const oneCharacterGuard = guardedBy((s) => s.length === 1)(byCycleIndex);

// Reads the output row by row; on a middle row it also takes the character on
// the way back up, at `up`, when `hasUp(up, s.length)` holds.
const readRows = (hasUp) =>
  guarded((s, numRows) => {
    const cycle = 2 * numRows - 2;
    let out = "";
    for (let row = 0; row < numRows; row++)
      for (let i = row; i < s.length; i += cycle) {
        out += s[i];
        const up = i + cycle - 2 * row;
        if (row > 0 && row < numRows - 1 && hasUp(up, s.length)) out += s[up];
      }
    return out;
  });
const readUpToLength = readRows((up, n) => up <= n);
const readShortOfLast = readRows((up, n) => up < n - 1);

// Draws the zigzag on a grid whose empty cells hold `blank`, then reads the
// grid back skipping `blank`, so a message character equal to it is lost too.
const gridSkipping = (blank) =>
  guarded((s, numRows) => {
    const grid = Array.from({ length: numRows }, () =>
      Array(s.length).fill(blank),
    );
    let row = 0;
    let col = 0;
    let down = true;
    for (const ch of s) {
      grid[row][col] = ch;
      if (row === 0) down = true;
      else if (row === numRows - 1) down = false;
      if (down) row += 1;
      else [row, col] = [row - 1, col + 1];
    }
    return grid
      .flat()
      .filter((ch) => ch !== blank)
      .join("");
  });

const oneRow = "one row, fourteen letters";
const fiveRows = "five rows, six characters";

// One test per solver, so a judge that loses a case reports every solver it
// lets through, not only the first. Each faulty solver also carries an input
// that only its own mistake answers this way, so a row that is handed another
// faulty solver fails even while the labels still match.
for (const [name, solve, labels, witness] of [
  ["flip at either end", flipAtEitherEnd, [oneRow], [["AB", 1], "AundefinedB"]],
  ["one-character guard", oneCharacterGuard, [oneRow], [["AB", 1], ""]],
  [
    "read up to length",
    readUpToLength,
    [fiveRows],
    [["ABC", 3], "ABundefinedC"],
  ],
  ["read short of last", readShortOfLast, [fiveRows], [["ABCD", 3], "ABC"]],
  ["grid blank '.'", gridSkipping("."), [fiveRows], [["A.", 2], "A"]],
  ["grid blank ','", gridSkipping(","), [fiveRows], [["A,", 2], "A"]],
  ["guarded flip", guarded(flipAtEitherEnd), []],
  ["guarded cycle", guarded(byCycleIndex), []],
  ["read rows", readRows((up, n) => up < n), []],
  ["grid blank ' '", gridSkipping(" "), []],
])
  test(`zigzag-conversion judge: ${name}`, () => {
    if (witness) assert.equal(solve(...witness[0]), witness[1], name);
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  });
