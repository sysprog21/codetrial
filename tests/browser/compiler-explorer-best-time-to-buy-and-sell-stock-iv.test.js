import { test } from "node:test";
import assert from "node:assert/strict";
import {
  judges,
  assertRejects,
  assertSolves,
} from "./compiler-explorer-fixture.js";
import { checkAnswer } from "../../web/lib.js";

const oneTrade = (prices) => {
  let minimum = Infinity;
  let profit = 0;
  for (const price of prices) {
    profit = Math.max(profit, price - minimum);
    minimum = Math.min(minimum, price);
  }
  return profit;
};

// Exhaustive walk over buy, sell and wait, independent of the reference DP.
const limitedTrades = (k, prices) => {
  const visit = (day, holding, left) => {
    if (day === prices.length) return 0;
    const price = prices[day];
    const wait = visit(day + 1, holding, left);
    if (holding) return Math.max(wait, price + visit(day + 1, false, left));
    if (left === 0) return wait;
    return Math.max(wait, visit(day + 1, true, left - 1) - price);
  };
  return visit(0, false, k);
};

const sumsEveryRise = (k, prices) => {
  if (k === 0) return 0;
  if (k === 1) return oneTrade(prices);
  return prices
    .slice(1)
    .reduce(
      (profit, price, index) => profit + Math.max(0, price - prices[index]),
      0,
    );
};

const takesTopKRisingRuns = (k, prices) => {
  if (k === 0) return 0;
  if (k === 1) return oneTrade(prices);
  const gains = [];
  for (let start = 0; start < prices.length - 1;) {
    let end = start;
    while (end + 1 < prices.length && prices[end + 1] >= prices[end]) end += 1;
    if (prices[end] > prices[start]) gains.push(prices[end] - prices[start]);
    start = end + 1;
  }
  return gains
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((profit, gain) => profit + gain, 0);
};

const fixedTwoTrades = (k, prices) => {
  if (k === 0) return 0;
  if (k === 1) return oneTrade(prices);
  let [buy1, sell1, buy2, sell2] = [-Infinity, 0, -Infinity, 0];
  for (const price of prices) {
    buy1 = Math.max(buy1, -price);
    sell1 = Math.max(sell1, buy1 + price);
    buy2 = Math.max(buy2, sell1 - price);
    sell2 = Math.max(sell2, buy2 + price);
  }
  return sell2;
};

test("stock IV cases enforce transaction limits beyond two trades", () => {
  const problem = "best-time-to-buy-and-sell-stock-iv";
  assertSolves(
    problem,
    limitedTrades,
    (label) => `reference behavior for "${label}"`,
  );

  const mutants = [
    [
      sumsEveryRise,
      "three rises with two trades",
      "the k >= 2 unlimited-rises shortcut must fail when k = 2",
    ],
    [
      takesTopKRisingRuns,
      "three rises with two trades",
      "choosing the top k separate rises must fail when merging pays more",
    ],
    [
      fixedTwoTrades,
      "three rises with three trades",
      "a fixed two-trade DP must fail when k = 3",
    ],
  ];
  for (const [solve, label, message] of mutants) {
    assertRejects(problem, label, solve, message);
    const judge = judges[problem];
    for (const row of judge.cases) {
      if (row.label === label) continue;
      assert.ok(
        checkAnswer(judge, row, solve(...structuredClone(row.input))),
        '"' + label + '" must still accept "' + row.label + '"',
      );
    }
  }
});
