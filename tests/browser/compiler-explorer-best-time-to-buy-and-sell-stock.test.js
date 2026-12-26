import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("best-time-to-buy-and-sell-stock cases reject the pinned shortcuts", () => {
  const problem = "best-time-to-buy-and-sell-stock";
  const gain = (prices, buy) =>
    Math.max(...prices.slice(buy).map((price) => price - prices[buy]));
  // Tries only trades that buy on the lowest day or sell on the highest day.
  const extremesOnly = (prices) => {
    const high = Math.max(...prices);
    const until = prices.slice(0, prices.indexOf(high) + 1);
    const lowest = prices.indexOf(Math.min(...prices));
    return Math.max(gain(prices, lowest), high - Math.min(...until));
  };
  const extremesOrAdjacent = (prices) =>
    Math.max(
      extremesOnly(prices),
      ...prices.slice(1).map((price, i) => price - prices[i]),
    );
  const firstValley = (prices) => {
    let buy = 0;
    while (prices[buy + 1] < prices[buy]) buy++;
    return gain(prices, buy);
  };
  const withinFourDays = (prices) =>
    Math.max(
      ...prices.map((price, i) => Math.max(...prices.slice(i, i + 5)) - price),
    );
  // The one-pass scan. `stopEarly` ends its loop a day early, and
  // `zeroUnset` reads a price of 0 as "no minimum yet".
  const scan =
    ({ stopEarly = false, zeroUnset = false } = {}) =>
    (prices) => {
      let low = prices[0];
      let best = 0;
      for (let i = 1; i < prices.length - (stopEarly ? 1 : 0); i++) {
        if (prices[i] < low || (zeroUnset && !low)) low = prices[i];
        best = Math.max(best, prices[i] - low);
      }
      return best;
    };
  const highLow = "highest price first, lowest price last";
  const lastDay = "highest price on the last day";
  for (const [name, shortcut, label] of [
    ["trading only on the extreme days", extremesOnly, highLow],
    ["adding adjacent days to the extremes", extremesOrAdjacent, highLow],
    ["buying at the first valley", firstValley, highLow],
    ["selling within four days", withinFourDays, highLow],
    ["skipping the last day", scan({ stopEarly: true }), lastDay],
    ["reading a price of 0 as unset", scan({ zeroUnset: true }), lastDay],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, shortcut),
      [label],
      `only "${label}" must reject ${name}`,
    );
  }

  assertSolves(
    problem,
    scan(),
    (caseLabel) => `one pass must pass "${caseLabel}"`,
  );
});
