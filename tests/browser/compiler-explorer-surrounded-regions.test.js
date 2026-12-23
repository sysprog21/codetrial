import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertRejects,
  assertSolves,
  corners,
  orders,
  rejectingLabels,
  sides,
} from "./compiler-explorer-fixture.js";

const problem = "surrounded-regions";
const onEdge = (r, c, rows, cols) =>
  r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
const fill = (board, safe) => {
  board.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell === "O" && !safe(r, c)) row[c] = "X";
    }),
  );
  return board;
};

const cellKey = (r, c, rows, cols) => r * cols + c;
// A search over air from the cells `start` picks, moving by `steps`, at most
// `reach` moves deep, telling visited cells apart by `key`. The correct answer
// starts on every edge, moves to the four side neighbours, has no depth limit
// and gives each cell its own key.
const search =
  (steps, start = onEdge, reach = Infinity, key = cellKey) =>
  (board) => {
    const [rows, cols] = [board.length, board[0].length];
    const safe = new Set();
    const queue = [];
    const visit = (r, c, depth) => {
      if (board[r]?.[c] !== "O" || safe.has(key(r, c, rows, cols))) return;
      safe.add(key(r, c, rows, cols));
      queue.push([r, c, depth]);
    };
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if (start(r, c, rows, cols)) visit(r, c, 0);
    for (let at = 0; at < queue.length; at++) {
      const [r, c, depth] = queue[at];
      if (depth < reach)
        for (const [dr, dc] of steps) visit(r + dr, c + dc, depth + 1);
    }
    return fill(board, (r, c) => safe.has(key(r, c, rows, cols)));
  };

// Marks air safe in fixed passes over the grid, forward then backward in
// turn, instead of searching: a cell is safe when it is on the edge or a
// side neighbour is already safe. The cases reject one and two passes and
// accept three or more, on purpose. A path needs one more pass for each time
// it reverses against the sweep, so a board with a longer winding path would
// reject three passes and accept four, and the next would reject four and
// accept five: each board moves the count up by one and none ends it, while a
// loop that sweeps until nothing changes is a correct answer. The cases stop
// at two; a board added to reject `sweeps(3)` only moves the count to four.
const sweeps = (passes) => (board) => {
  const [rows, cols] = [board.length, board[0].length];
  const safe = board.map((row) => row.map(() => false));
  for (let pass = 0; pass < passes; pass++) {
    for (let k = 0; k < rows * cols; k++) {
      const at = pass % 2 ? rows * cols - 1 - k : k;
      const [r, c] = [Math.floor(at / cols), at % cols];
      if (board[r][c] !== "O") continue;
      safe[r][c] ||=
        onEdge(r, c, rows, cols) ||
        sides.some(([dr, dc]) => safe[r + dr]?.[c + dc]);
    }
  }
  return fill(board, (r, c) => safe[r][c]);
};

// Fills a cell when a rock lies somewhere on each side of it in its row and
// in its column, without asking whether the air between them connects.
const rays = (board) => {
  const rock = (cells) => cells.includes("X");
  const column = (c) => board.map((row) => row[c]);
  const sealed = board.map((row, r) =>
    row.map(
      (_, c) =>
        rock(row.slice(0, c)) &&
        rock(row.slice(c + 1)) &&
        rock(column(c).slice(0, r)) &&
        rock(column(c).slice(r + 1)),
    ),
  );
  return fill(board, (r, c) => !sealed[r][c]);
};

// Fills a cell only when its four side neighbours are all rock.
const boxed = (board) => {
  const sealed = board.map((row, r) =>
    row.map((_, c) =>
      sides.every(([dr, dc]) => board[r + dr]?.[c + dc] === "X"),
    ),
  );
  return fill(board, (r, c) => !sealed[r][c]);
};

// On a board one cell thick every cell is on the edge, so all air stays. These
// solutions handle the boards `thin` picks wrongly and search the rest: one
// fills all of their air, the other keeps only the first air cell.
const flattens = (thin) => (board) =>
  thin(board.length, board[0].length)
    ? fill(board, () => false)
    : search(sides)(board);
const keepsFirst = (thin) => (board) => {
  if (!thin(board.length, board[0].length)) return search(sides)(board);
  let kept = false;
  return fill(board, () => !kept && (kept = true));
};
const oneHigh = (rows) => rows === 1;
const oneWide = (rows, cols) => cols === 1;

const without = (dr, dc) => sides.filter(([r, c]) => r !== dr || c !== dc);
const corner = (r, c, rows, cols) =>
  (r === 0 || r === rows - 1) && (c === 0 || c === cols - 1);
// Start cells of a search that walks three of the four edges and forgets the
// one numbered `skipped` (top, bottom, left, right). A corner belongs to two
// edges, so it is still a start through the other one.
const edges = (skipped) => (r, c, rows, cols) =>
  [r === 0, r === rows - 1, c === 0, c === cols - 1].some(
    (on, edge) => on && edge !== skipped,
  );
// The correct search with every bound taken from the row count, as on a
// square board. On a board wider than that, columns past the count are never
// read and the column at the count is taken for the right edge. On a narrower
// one, the cells past the last column read as nothing, so the last column is
// not an edge.
const square = (board) => {
  const size = board.length;
  const within = board.map((row) =>
    Array.from({ length: size }, (_, c) => row[c]),
  );
  search(sides)(within).forEach((row, r) =>
    board[r].splice(0, size, ...row.slice(0, board[r].length)),
  );
  return board;
};
// Start cells of an edge walk whose loops stop one short of the corner at
// (`row`, `col`), each 0 for the first and 1 for the last.
const missing = (row, col) => (r, c, rows, cols) =>
  onEdge(r, c, rows, cols) &&
  !(r === row * (rows - 1) && c === col * (cols - 1));
// Asks of each air pocket in turn whether it has a way out, trying the side
// neighbours in `order` and stopping at the first step off the board, with one
// visited set for all pockets. The cells the early stop never reached are
// asked again later, find their way out already visited, and are filled.
const pockets = (order) => (board) => {
  const [rows, cols] = [board.length, board[0].length];
  const seen = new Set();
  const escapes = (r, c, pocket) => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) return true;
    const key = cellKey(r, c, rows, cols);
    if (board[r][c] !== "O" || seen.has(key)) return false;
    seen.add(key);
    pocket.push([r, c]);
    return order.some(([dr, dc]) => escapes(r + dr, c + dc, pocket));
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const pocket = [];
      if (!escapes(r, c, pocket))
        for (const [y, x] of pocket) board[y][x] = "X";
    }
  return board;
};
const [down, up, right, left] = sides;
const corridor = "corridor with four turns stays";
const loneAir = "lone air on every side stays";
const wide = "wide board with open air stays";
const tall = "tall board with open air stays";
const edgePocket = "sealed and edge pockets";
const sealedPocket = "sealed pocket fills";
const oneRow = "one row with air stays";
const oneColumn = "one column with air stays";
// [what the solution does, the solution, a case that rejects it, and `true`
// if that case is an added one and the only case that rejects it]. A row
// marked `true` holds a solution the judge would accept again if the case were
// dropped. A later case that also rejects the solution takes the mark away,
// so the column stays the account of what each added case is needed for.
const wrong = [
  ["keeping only air on the edge", search(sides, onEdge, 0), edgePocket],
  ["keeping air one step from the edge", search(sides, onEdge, 1), corridor],
  ["a search that never moves up", search(without(-1, 0)), corridor],
  ["a search that never moves down", search(without(1, 0)), corridor],
  ["a search that never moves left", search(without(0, -1)), edgePocket],
  ["a search that never moves right", search(without(0, 1)), corridor],
  ["joining air at corners", search([...sides, ...corners]), sealedPocket],
  [
    "starting from the top and bottom rows only",
    search(sides, (r, c, rows) => r === 0 || r === rows - 1),
    edgePocket,
  ],
  [
    "starting from the left and right columns only",
    search(sides, (r, c, rows, cols) => c === 0 || c === cols - 1),
    sealedPocket,
  ],
  [
    "starting from the top row and left column only",
    search(sides, (r, c) => r === 0 || c === 0),
    sealedPocket,
  ],
  [
    "starting from the bottom row and right column only",
    search(sides, (r, c, rows, cols) => r === rows - 1 || c === cols - 1),
    corridor,
  ],
  ["one forward sweep", sweeps(1), edgePocket],
  ["a forward then a backward sweep", sweeps(2), corridor],
  ["filling where rock lies in all four directions", rays, corridor],
  ["filling only where four neighbours are rock", boxed, sealedPocket],
  ...["top row", "bottom row", "left column", "right column"].map(
    (side, skipped) => [
      `starting from every edge but the ${side}`,
      search(sides, edges(skipped)),
      loneAir,
    ],
  ),
  [
    "starting from every edge cell but the corners",
    search(
      sides,
      (r, c, rows, cols) =>
        onEdge(r, c, rows, cols) && !corner(r, c, rows, cols),
    ),
    loneAir,
    true,
  ],
  [
    "a search whose step right moves two cells",
    search([...without(0, 1), [0, 2]]),
    loneAir,
  ],
  ["taking the row count for the column count", square, loneAir],
  [
    "taking the column count for the last row and the row count for the last column",
    search(
      sides,
      (r, c, rows, cols) =>
        r === 0 || c === 0 || r === cols - 1 || c === rows - 1,
    ),
    loneAir,
  ],
  ...[
    ["top left", 0, 0],
    ["top right", 0, 1],
    ["bottom left", 1, 0],
    ["bottom right", 1, 1],
  ].map(([at, row, col]) => [
    `an edge walk that misses the ${at} corner`,
    search(sides, missing(row, col)),
    loneAir,
    true,
  ]),
  [
    "an edge walk whose top and bottom loop runs to the row count",
    search(
      sides,
      (r, c, rows, cols) =>
        c === 0 || c === cols - 1 || ((r === 0 || r === rows - 1) && c < rows),
    ),
    wide,
  ],
  [
    "an edge walk whose left and right loop runs to the column count",
    search(
      sides,
      (r, c, rows, cols) =>
        r === 0 || r === rows - 1 || ((c === 0 || c === cols - 1) && r < cols),
    ),
    tall,
  ],
  [
    "a visited key of the row times the row count plus the column",
    search(sides, onEdge, Infinity, (r, c, rows) => r * rows + c),
    wide,
    true,
  ],
  [
    "a pocket check that stops at the first way out, trying down first",
    pockets([down, up, right, left]),
    wide,
    true,
  ],
  [
    "a pocket check that stops at the first way out, trying right first",
    pockets([right, down, up, left]),
    tall,
    true,
  ],
  [
    "keeping air two steps from the edge",
    search(sides, onEdge, 2),
    corridor,
    true,
  ],
  [
    "filling all air on a board one row high or one column wide",
    flattens((rows, cols) => oneHigh(rows) || oneWide(rows, cols)),
    oneRow,
  ],
  ["filling all air on a board one row high", flattens(oneHigh), oneRow, true],
  [
    "filling all air on a board one column wide",
    flattens(oneWide),
    oneColumn,
    true,
  ],
  [
    "keeping only the first air cell on a board one row high",
    keepsFirst(oneHigh),
    oneRow,
    true,
  ],
  [
    "keeping only the first air cell on a board one column wide",
    keepsFirst(oneWide),
    oneColumn,
    true,
  ],
];

// How many rows each added case alone rejects, so that deleting one of
// several rows pinned to the same case fails too.
const soleCount = {
  [corridor]: 1,
  [loneAir]: 5,
  [wide]: 2,
  [tall]: 1,
  [oneRow]: 2,
  [oneColumn]: 2,
};
const added = Object.keys(soleCount);

test("surrounded-regions cases reject each wrong search by name", () => {
  assertSolves(
    problem,
    search(sides),
    (label) => `"${label}" must accept a full search from every edge`,
  );
  for (const [name, solve, label] of wrong) {
    assertRejects(problem, label, solve, `"${label}" must reject ${name}`);
  }
});

// The solver of the `wrong` row with this name, so a test of what a row does
// reads the row itself.
const solverNamed = (name) => {
  const row = wrong.find(([rowName]) => rowName === name);
  assert.ok(row, `no wrong row named ${name}`);
  return row[1];
};

// A rows x cols rock board with air on the cells given.
const withAir = (rows, cols, cells) => {
  const board = Array.from({ length: rows }, () => Array(cols).fill("X"));
  for (const [r, c] of cells) board[r][c] = "O";
  return board;
};

test("each added case is the only one rejecting the solutions it covers", () => {
  assert.equal(
    new Set(wrong.map(([name]) => name)).size,
    wrong.length,
    "each wrong solution named once",
  );
  const counted = Object.fromEntries(added.map((label) => [label, 0]));
  for (const [name, solve, label, sole] of wrong) {
    const labels = rejectingLabels(problem, solve);
    const only = labels.length === 1 && added.includes(labels[0]) ? labels : [];
    assert.deepEqual(
      only,
      sole ? [label] : [],
      `the added case that alone rejects ${name}`,
    );
    if (sole) counted[label] += 1;
  }
  assert.deepEqual(
    counted,
    soleCount,
    "how many solutions each added case alone rejects",
  );
});

test("both thin boards reject filling every board one cell thick", () => {
  const solve = solverNamed(
    "filling all air on a board one row high or one column wide",
  );
  assert.deepEqual(rejectingLabels(problem, solve), [oneRow, oneColumn]);
});

test("the row-count key keeps interior air it aliases to an edge cell", () => {
  // On three rows of five, r * rows + c gives 4 for both (0, 4) and (1, 1), so
  // reaching the edge air at (0, 4) marks the sealed air at (1, 1) as seen.
  const solve = solverNamed(
    "a visited key of the row times the row count plus the column",
  );
  const board = () =>
    withAir(3, 5, [
      [0, 4],
      [1, 1],
    ]);
  assert.deepEqual(solve(board()), board());
  const filled = withAir(3, 5, [[0, 4]]);
  assert.deepEqual(
    solverNamed(
      "a pocket check that stops at the first way out, trying down first",
    )(board()),
    filled,
  );
});

test("each pocket row takes its first step from its name", () => {
  // The scan meets the edge air at (1, 0) first. A check that steps down or
  // right first walks into the inner air before stepping off the board, so
  // both cells stay; one that steps left first leaves the board at once, and
  // the inner air, asked later, finds its way out visited and is filled.
  const board = () =>
    withAir(3, 3, [
      [1, 0],
      [1, 1],
    ]);
  for (const first of ["down", "right"]) {
    const name = `a pocket check that stops at the first way out, trying ${first} first`;
    assert.deepEqual(solverNamed(name)(board()), board(), name);
  }
});

test("the thin-board rows do what their names say", () => {
  const row = [["X", "O", "O", "X"]];
  const column = [["X"], ["O"], ["O"], ["X"]];
  for (const [name, board, expected] of [
    [
      "keeping only the first air cell on a board one row high",
      row,
      [["X", "O", "X", "X"]],
    ],
    [
      "keeping only the first air cell on a board one column wide",
      column,
      [["X"], ["O"], ["X"], ["X"]],
    ],
    ["filling all air on a board one row high", row, [["X", "X", "X", "X"]]],
    [
      "filling all air on a board one column wide",
      column,
      [["X"], ["X"], ["X"], ["X"]],
    ],
  ])
    assert.deepEqual(solverNamed(name)(structuredClone(board)), expected, name);
});

test("the two-step row keeps air only two steps from the edge", () => {
  // A straight corridor whose far end is three steps in: the two-step search
  // keeps the first three cells and must fill only the far one.
  const path = [
    [1, 0],
    [1, 1],
    [1, 2],
    [1, 3],
  ];
  const solve = solverNamed("keeping air two steps from the edge");
  assert.deepEqual(solve(withAir(3, 5, path)), withAir(3, 5, path.slice(0, 3)));
});

test("the generated rows each miss the edge or corner their name gives", () => {
  // On a 3 x 3 rock board, each generated row must fill only the air cell its
  // name says it misses, and the row that skips every corner must fill all four.
  const midpoints = [
    ["top row", [0, 1]],
    ["bottom row", [2, 1]],
    ["left column", [1, 0]],
    ["right column", [1, 2]],
  ];
  const cornerCells = [
    ["top left", [0, 0]],
    ["top right", [0, 2]],
    ["bottom left", [2, 0]],
    ["bottom right", [2, 2]],
  ];
  for (const [cells, name] of [
    [midpoints, (side) => `starting from every edge but the ${side}`],
    [cornerCells, (at) => `an edge walk that misses the ${at} corner`],
  ])
    for (const [where, cell] of cells) {
      const air = cells.map(([, at]) => at);
      const kept = air.filter((at) => at !== cell);
      assert.deepEqual(
        solverNamed(name(where))(withAir(3, 3, air)),
        withAir(3, 3, kept),
        name(where),
      );
    }
  const allCorners = cornerCells.map(([, at]) => at);
  assert.deepEqual(
    solverNamed("starting from every edge cell but the corners")(
      withAir(3, 3, allCorners),
    ),
    withAir(3, 3, []),
  );
});

test("the wide and tall boards reject the early pocket check in every order", () => {
  const rejecting = orders(sides).map((order) =>
    rejectingLabels(problem, pockets(order)),
  );
  for (const label of [wide, tall]) {
    const other = label === wide ? tall : wide;
    assert.ok(
      rejecting.some(
        (labels) => labels.includes(label) && !labels.includes(other),
      ),
      `some order must pass "${other}" and fail "${label}"`,
    );
  }
  assert.ok(
    rejecting.every((labels) => labels.includes(wide) || labels.includes(tall)),
    "every order of the four steps must fail the wide or the tall board",
  );
});
