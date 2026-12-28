import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("ipo keeps payouts paired and considers all affordable contracts", () => {
  const problem = "ipo";
  const ascending = (a, b) => a - b;
  const scan =
    (order, forget = false) =>
    (k, w, payouts, required) => {
      if (order === "required" || order === "both") required.sort(ascending);
      if (order === "both") payouts.sort(ascending);
      const contracts = required.map((cost, i) => [cost, payouts[i]]);
      if (order === "pairs") contracts.sort((a, b) => a[0] - b[0]);
      if (order === "lexical") contracts.sort();

      const ready = [];
      let i = 0;
      while (k-- > 0) {
        if (forget) ready.length = 0;
        while (i < contracts.length && contracts[i][0] <= w) {
          ready.push(contracts[i++][1]);
        }
        if (!ready.length) break;
        w += ready.sort(ascending).pop();
      }
      return w;
    };

  const bestInSuffix = (k, w, payouts, required) => {
    let start = 0;
    while (k-- > 0) {
      let best = -1;
      for (let i = start; i < required.length; i++) {
        if (required[i] <= w && (best < 0 || payouts[i] > payouts[best])) {
          best = i;
        }
      }
      if (best < 0) break;
      w += payouts[best];
      start = best + 1;
    }
    return w;
  };
  const forwardPass = (k, w, payouts, required) => {
    for (let i = 0; i < required.length && k > 0; i++) {
      if (required[i] > w) continue;
      w += payouts[i];
      k--;
    }
    return w;
  };

  const unsorted = "unsorted contract requirements";
  const free = "two free contracts, larger listed last";
  const revisit = "skipped contract becomes affordable";
  for (const [name, solve, labels] of [
    ["input order", scan("input"), [unsorted, revisit]],
    ["sort requirements", scan("required"), [unsorted, revisit]],
    ["sort both arrays", scan("both"), [unsorted, revisit]],
    ["lexical pair sort", scan("lexical"), [unsorted]],
    ["discard ready contracts", scan("pairs", true), [free]],
    ["search only later indices", bestInSuffix, [free, revisit]],
    [
      "single forward pass",
      forwardPass,
      [
        "unlocks better project",
        "choose best affordable not first",
        "stop after k projects",
        revisit,
      ],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, name);
  }
  assertSolves(
    problem,
    scan("pairs"),
    (label) => `sorting pairs must pass "${label}"`,
  );
});
