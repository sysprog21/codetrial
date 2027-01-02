import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "best-time-to-buy-and-sell-stock-ii";
const flatTurns = "flat peak and flat valley";
const fourTrades = "four trades from zero";
const flatRise = "flat stretch during a rise";
const flatEndLabel = "level first and last prices";
const lowerPeak = "lower peak after a sale";

// A strict comparison on either side of a trade misses a flat turning point.
const tradeAtTurns =
  ({ valley, peak }) =>
  (prices) => {
    let bought = null;
    let profit = 0;
    for (let i = 0; i < prices.length; i++) {
      const price = prices[i];
      const left = prices[i - 1];
      const right = prices[i + 1];
      if (bought === null) {
        if (i === 0 ? price <= right : valley(price, left, right)) {
          bought = price;
        }
      } else if (
        i === prices.length - 1 ? price >= left : peak(price, left, right)
      ) {
        profit += price - bought;
        bought = null;
      }
    }
    return profit;
  };

// Requiring a rise on the last day misses a sale at a flat end.
const flatEnd = (prices) => {
  let bought = null;
  let profit = 0;
  for (let i = 0; i < prices.length; i++) {
    const last = i === prices.length - 1;
    if (bought === null) {
      if (!last && prices[i] < prices[i + 1]) bought = prices[i];
    } else if (last ? prices[i] > prices[i - 1] : prices[i] > prices[i + 1]) {
      profit += prices[i] - bought;
      bought = null;
    }
  }
  return profit;
};

// Keeping the previous trade's high blocks a sale at a lower peak.
const staleMax = (prices) => {
  let best = -Infinity;
  let bought = null;
  let profit = 0;
  const last = prices.length - 1;
  for (let i = 0; i < prices.length; i++) {
    const price = prices[i];
    if (bought === null) {
      if (i < last && price < prices[i + 1]) bought = price;
    } else {
      best = Math.max(best, price);
      if ((i === last || prices[i + 1] < price) && price === best) {
        profit += price - bought;
        bought = null;
      }
    }
  }
  return profit;
};

// A rise can be profitable even below the highest price on earlier rising days.
const gainAtHigh = (prices) => {
  let best = -Infinity;
  let profit = 0;
  for (let i = 1; i < prices.length; i++) {
    const price = prices[i];
    if (price > prices[i - 1] && price >= best) {
      profit += price - prices[i - 1];
      best = price;
    }
  }
  return profit;
};

const positiveGains = (prices) => {
  let profit = 0;
  for (let i = 1; i < prices.length; i++) {
    profit += Math.max(0, prices[i] - prices[i - 1]);
  }
  return profit;
};

// A zero price is a valid purchase, but this guard skips every gain after it.
const skipZeroPrice = (prices) => {
  let profit = 0;
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1]) profit += Math.max(0, prices[i] - prices[i - 1]);
  }
  return profit;
};

// Each slot tracks the best cash and holding values for a trade budget.
const threeTrades = (prices) => {
  const cash = [0, 0, 0, 0];
  const hold = Array(4).fill(-Infinity);
  for (const price of prices) {
    for (let k = 3; k > 0; k--) {
      cash[k] = Math.max(cash[k], hold[k] + price);
      hold[k] = Math.max(hold[k], cash[k - 1] - price);
    }
  }
  return cash[3];
};

const holdCash = (prices) => {
  let cash = 0;
  let hold = -Infinity;
  for (const price of prices) {
    const previousCash = cash;
    cash = Math.max(cash, hold + price);
    hold = Math.max(hold, previousCash - price);
  }
  return cash;
};

for (const [name, solve, labels] of [
  [
    "sell only at a strict peak",
    tradeAtTurns({
      valley: (p, l, r) => p <= l && p <= r,
      peak: (p, l, r) => p > l && p > r,
    }),
    [flatTurns],
  ],
  [
    "buy only at a strict valley",
    tradeAtTurns({
      valley: (p, l, r) => p < l && p < r,
      peak: (p, l, r) => p >= l && p >= r,
    }),
    [flatTurns, flatRise],
  ],
  [
    "take the first day of each plateau",
    tradeAtTurns({
      valley: (p, l, r) => p < l && p <= r,
      peak: (p, l, r) => p > l && p >= r,
    }),
    [flatTurns, flatRise],
  ],
  ["sell on the last day only after a rise", flatEnd, [flatEndLabel]],
  ["keep the previous trade's high", staleMax, [lowerPeak]],
  [
    "count only rises reaching the highest rising price",
    gainAtHigh,
    [lowerPeak],
  ],
  ["skip gains after a zero price", skipZeroPrice, [fourTrades]],
  ["limit trades to three", threeTrades, [fourTrades]],
]) {
  test(`${problem}: ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), labels);
  });
}

test(`${problem}: correct solvers pass`, () => {
  for (const [name, solve] of [
    ["sum positive daily gains", positiveGains],
    ["track holding and cash", holdCash],
  ]) {
    assertSolves(problem, solve, (label) => `${name} must pass "${label}"`);
  }
});
