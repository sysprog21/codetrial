import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("ipo keeps each payout with its requirement when sorting", () => {
  const problem = "ipo";
  const ascending = (a, b) => a - b;
  const scan = (order) => (k, w, payouts, required) => {
    if (order === "required" || order === "both") required.sort(ascending);
    if (order === "both") payouts.sort(ascending);
    const contracts = required.map((cost, i) => [cost, payouts[i]]);
    if (order === "pairs") contracts.sort((a, b) => a[0] - b[0]);

    const ready = [];
    let i = 0;
    while (k-- > 0) {
      while (i < contracts.length && contracts[i][0] <= w) {
        ready.push(contracts[i++][1]);
      }
      if (!ready.length) break;
      w += ready.sort(ascending).pop();
    }
    return w;
  };

  for (const order of ["input", "required", "both"]) {
    assert.deepEqual(
      rejectingLabels(problem, scan(order)),
      ["unsorted contract requirements"],
      `wrong order: ${order}`,
    );
  }
  assertSolves(
    problem,
    scan("pairs"),
    (label) => `sorting pairs must pass "${label}"`,
  );
});
