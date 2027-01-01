import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "set-matrix-zeroes";

const rowCount = (matrix) => matrix.length;
const columnCount = (matrix) => matrix[0].length;

// Every solver works in place and returns its argument: the judge reads the
// argument, while rejectingLabels and assertSolves read the returned value.
const blank = (matrix, rows, cols, clears = () => true) => {
  matrix.forEach((row, r) =>
    row.forEach((x, c) => {
      if ((rows.has(r) || cols.has(c)) && clears(x)) row[c] = 0;
    }),
  );
  return matrix;
};

// Collects the faulty lines from the first `height(matrix)` rows, taking a
// reading as faulty when `isFaulty` holds, then blanks the readings on them for
// which `clears` holds.
const scan =
  ({ isFaulty = (x) => x === 0, height = rowCount, clears } = {}) =>
  (matrix) => {
    const rows = new Set();
    const cols = new Set();
    matrix.slice(0, height(matrix)).forEach((row, r) =>
      row.forEach((x, c) => {
        if (!isFaulty(x)) return;
        rows.add(r);
        cols.add(c);
      }),
    );
    return blank(matrix, rows, cols, clears);
  };

const firstZeroOfEachColumn = (matrix) => {
  const rows = new Set();
  const cols = new Set();
  matrix[0].forEach((_, c) => {
    const r = matrix.findIndex((row) => row[c] === 0);
    if (r < 0) return;
    rows.add(r);
    cols.add(c);
  });
  return blank(matrix, rows, cols);
};

// Writes `mark` over the nonzero readings of each faulty line, so the zeros
// still to be read stay apart from the blanked cells, then turns every `mark`
// into 0. A reading equal to `mark` is lost with them.
const marking = (mark) => (matrix) => {
  matrix.forEach((row) =>
    row.forEach((x, c) => {
      if (x !== 0) return;
      row.forEach((y, k) => {
        if (y !== 0) row[k] = mark;
      });
      matrix.forEach((other) => {
        if (other[c] !== 0) other[c] = mark;
      });
    }),
  );
  matrix.forEach((row) =>
    row.forEach((x, c) => {
      if (x === mark) row[c] = 0;
    }),
  );
  return matrix;
};

// Writes `mark` into the first cell of each faulty row, with the faulty columns
// in a set, then blanks every row that starts with `mark`. A row whose own first
// reading is `mark` goes with them.
const firstCellMarking = (mark) => (matrix) => {
  const cols = new Set();
  for (const row of matrix) {
    row.forEach((x, c) => {
      if (x === 0) cols.add(c);
    });
    if (row.includes(0)) row[0] = mark;
  }
  const rows = new Set([...matrix.keys()].filter((r) => matrix[r][0] === mark));
  return blank(matrix, rows, cols);
};

// Runs `solve` with the rows and columns swapped.
const swapped = (solve) => (matrix) => {
  const columns = matrix[0].map((_, c) => matrix.map((row) => row[c]));
  solve(columns).forEach((column, c) =>
    column.forEach((x, r) => {
      matrix[r][c] = x;
    }),
  );
  return matrix;
};

// Keeps the marks in the first row and column, with a flag for each of the two
// because they share the corner cell. The options bound the marking and clearing
// loops, replace a flag, or stop marking a row at its first zero. With
// `sharedCorner`, the corner cell stands in for the first-column flag, after the
// first row may have blanked it.
const constantSpace =
  ({
    markFrom = 1,
    height = rowCount,
    width = columnCount,
    firstOnly = false,
    clearHeight = rowCount,
    inFirstRow = (matrix) => matrix[0].includes(0),
    inFirstCol = (matrix) => matrix.some((row) => row[0] === 0),
    sharedCorner = false,
  } = {}) =>
  (matrix) => {
    const firstRow = inFirstRow(matrix);
    const firstCol = inFirstCol(matrix);
    for (const row of matrix.slice(markFrom, height(matrix)))
      row.slice(0, width(matrix)).forEach((x, c) => {
        if (x !== 0 || (firstOnly && row.indexOf(0) < c)) return;
        row[0] = matrix[0][c] = 0;
      });
    for (const row of matrix.slice(1, clearHeight(matrix)))
      for (let c = 1; c < row.length; c++)
        if (row[0] === 0 || matrix[0][c] === 0) row[c] = 0;
    if (firstRow) matrix[0].fill(0);
    if (sharedCorner ? matrix[0][0] === 0 : firstCol)
      for (const row of matrix) row[0] = 0;
    return matrix;
  };

const readings = "readings keep their values above a last-row zero";
const wide = "zero in the corner and two in a wide last row";
const tall = "zeros only in the last column of a tall grid";
const far = "zero only at the end of a wide first row";

// Each row lists every case that rejects its solver. It also carries an input
// that only its own mistake answers this way, so a row handed another solver
// fails even while the labels still match.
for (const [name, solve, labels, [input, output]] of [
  ["marks with -1", marking(-1), [readings, tall], [[[-1, -7]], [[0, -7]]]],
  [
    "marks with -2^31",
    marking(-(2 ** 31)),
    [readings, tall],
    [
      [[-2147483648], [5]],
      [[0], [5]],
    ],
  ],
  [
    "marks with 2^31 - 1",
    marking(2 ** 31 - 1),
    [readings, far],
    [[[2147483647, 5]], [[0, 5]]],
  ],
  [
    "marks the first cell of a row with -1",
    firstCellMarking(-1),
    [tall],
    [
      [
        [-1, 2, 3],
        [4, 5, 6],
        [7, 8, 0],
      ],
      [
        [0, 0, 0],
        [4, 5, 0],
        [0, 0, 0],
      ],
    ],
  ],
  [
    "marks the first cell of a column with -2^31",
    swapped(firstCellMarking(-(2 ** 31))),
    [wide],
    [
      [
        [-2147483648, 4, 7],
        [2, 5, 8],
        [3, 6, 0],
      ],
      [
        [0, 4, 0],
        [0, 5, 0],
        [0, 0, 0],
      ],
    ],
  ],
  [
    "marks the first cell of a row with 2^31 - 1",
    firstCellMarking(2 ** 31 - 1),
    [far],
    [
      [
        [2147483647, 2, 3],
        [4, 5, 6],
        [7, 8, 0],
      ],
      [
        [0, 0, 0],
        [4, 5, 0],
        [0, 0, 0],
      ],
    ],
  ],
  [
    "takes x <= 0 as faulty",
    scan({ isFaulty: (x) => x <= 0 }),
    [readings, wide, tall],
    [[[-7, 1]], [[0, 0]]],
  ],
  [
    "clears only positive readings",
    scan({ clears: (x) => x > 0 }),
    [readings, wide, tall],
    [[[0, 2, -7]], [[0, 0, -7]]],
  ],
  [
    "constant space clearing as many rows as columns",
    constantSpace({ clearHeight: columnCount }),
    [readings, tall],
    [
      [
        [1, 0],
        [2, 3],
        [4, 5],
      ],
      [
        [0, 0],
        [2, 0],
        [4, 5],
      ],
    ],
  ],
  [
    "constant space missing a last-row zero in the first column",
    constantSpace({
      inFirstCol: (m) => m.slice(0, -1).some((row) => row[0] === 0),
    }),
    [readings],
    [
      [
        [1, 2],
        [3, 4],
        [0, 5],
      ],
      [
        [0, 2],
        [3, 4],
        [0, 0],
      ],
    ],
  ],
  [
    "constant space over as many columns as rows",
    constantSpace({ width: rowCount }),
    [wide],
    [
      [
        [1, 2, 3],
        [4, 5, 0],
      ],
      [
        [1, 2, 3],
        [4, 5, 0],
      ],
    ],
  ],
  [
    "constant space over one column more than there are rows",
    constantSpace({ width: (m) => m.length + 1 }),
    [wide],
    [
      [
        [1, 2, 3, 4],
        [0, 5, 0, 0],
      ],
      [
        [0, 2, 0, 4],
        [0, 0, 0, 0],
      ],
    ],
  ],
  [
    "constant space stopping at the first zero of a row",
    constantSpace({ firstOnly: true }),
    [wide],
    [
      [
        [1, 2],
        [0, 0],
      ],
      [
        [0, 2],
        [0, 0],
      ],
    ],
  ],
  [
    "constant space missing a zero in the corner of the first row",
    constantSpace({ inFirstRow: (m) => m[0].includes(0, 1) }),
    [wide],
    [
      [
        [0, 4],
        [5, 6],
      ],
      [
        [0, 4],
        [0, 6],
      ],
    ],
  ],
  [
    "first zero of each column",
    firstZeroOfEachColumn,
    [tall],
    [
      [
        [0, 1],
        [0, 1],
      ],
      [
        [0, 0],
        [0, 1],
      ],
    ],
  ],
  [
    "scans as many rows as columns",
    scan({ height: columnCount }),
    [readings, tall],
    [
      [[1], [0]],
      [[1], [0]],
    ],
  ],
  [
    "constant space over as many rows as columns",
    constantSpace({ height: columnCount }),
    [tall],
    [
      [
        [1, 2],
        [3, 4],
        [5, 0],
        [0, 6],
      ],
      [
        [0, 2],
        [0, 4],
        [0, 0],
        [0, 0],
      ],
    ],
  ],
  [
    "constant space over one row more than there are columns",
    constantSpace({ height: (m) => m[0].length + 1 }),
    [tall],
    [
      [
        [1, 2],
        [3, 0],
        [4, 0],
        [5, 0],
      ],
      [
        [1, 0],
        [0, 0],
        [0, 0],
        [5, 0],
      ],
    ],
  ],
  [
    "constant space with one flag for the corner",
    constantSpace({ sharedCorner: true }),
    [tall, far],
    [
      [
        [4, 0],
        [5, 6],
      ],
      [
        [0, 0],
        [0, 0],
      ],
    ],
  ],
  [
    "constant space missing a last-column zero in the first row",
    constantSpace({
      markFrom: 0,
      inFirstRow: (m) => m[0].slice(0, -1).includes(0),
    }),
    [tall, far],
    [
      [
        [1, 2, 0],
        [3, 4, 5],
      ],
      [
        [0, 2, 0],
        [3, 4, 0],
      ],
    ],
  ],
  [
    "constant space with a first-row flag bounded by the row count plus one",
    constantSpace({
      inFirstRow: (m) => m[0].slice(0, m.length + 1).includes(0),
    }),
    [far],
    [
      [
        [1, 2, 3, 0],
        [4, 5, 6, 7],
      ],
      [
        [1, 2, 3, 0],
        [4, 5, 6, 0],
      ],
    ],
  ],
])
  test(`set-matrix-zeroes judge: ${name}`, () => {
    assert.deepEqual(solve(input), output, name);
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  });

test("set-matrix-zeroes judge accepts both correct solvers", () => {
  assertSolves(
    problem,
    scan(),
    (label) => `sets of rows and columns: ${label}`,
  );
  assertSolves(
    problem,
    constantSpace(),
    (label) => `first row and column marks: ${label}`,
  );
});
