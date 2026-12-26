import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const sum = (values) => values.reduce((total, value) => total + value, 0);
const short = (gas, cost) => sum(gas) < sum(cost);

const greedyStart = (gas, cost) => {
  let tank = 0;
  let start = 0;
  for (let i = 0; i < gas.length; i += 1) {
    tank += gas[i] - cost[i];
    if (tank < 0) {
      tank = 0;
      start = i + 1;
    }
  }
  return start;
};
const greedy = (gas, cost) => (short(gas, cost) ? -1 : greedyStart(gas, cost));

// The greedy seeded with station 0, so its loop never checks that station.
const seededGreedy = (gas, cost) => {
  let tank = gas[0] - cost[0];
  let total = tank;
  let start = 0;
  for (let i = 1; i < gas.length; i += 1) {
    total += gas[i] - cost[i];
    tank += gas[i] - cost[i];
    if (tank < 0) {
      tank = 0;
      start = i + 1;
    }
  }
  return total < 0 ? -1 : start;
};

// The greedy start, but the total deficit in place of -1 on a short route.
const deficitOnShort = (gas, cost) =>
  short(gas, cost) ? sum(gas) - sum(cost) : greedy(gas, cost);

// The greedy start, but a short route is noticed only when station 0 loses.
const firstLossOnShort = (gas, cost) =>
  short(gas, cost) && gas[0] >= cost[0]
    ? greedyStart(gas, cost)
    : greedy(gas, cost);

// The largest single-station gain, taking the first or last on a tie.
const largestGain = (last) => (gas, cost) => {
  if (short(gas, cost)) return -1;
  let best = 0;
  for (let i = 1; i < gas.length; i += 1) {
    const gain = gas[i] - cost[i];
    const top = gas[best] - cost[best];
    if (gain > top || (last && gain === top)) best = i;
  }
  return best;
};

const mostGas = (gas, cost) =>
  short(gas, cost) ? -1 : gas.indexOf(Math.max(...gas));

const firstCovered = (gas, cost) =>
  short(gas, cost) ? -1 : gas.findIndex((g, i) => g >= cost[i]);

// The station right after the last one whose gas does not cover its cost.
const afterLastLoss = (gas, cost) =>
  short(gas, cost)
    ? -1
    : (gas.findLastIndex((g, i) => g < cost[i]) + 1) % gas.length;

// The covered run with the largest total gain, first or last on a tie.
const bestCoveredRun = (last) => (gas, cost) => {
  if (short(gas, cost)) return -1;
  let [best, bestGain] = [0, -1];
  for (let i = 0; i < gas.length; i += 1) {
    if (gas[i] < cost[i] || (i > 0 && gas[i - 1] >= cost[i - 1])) continue;
    let gain = 0;
    for (let j = i; j < gas.length && gas[j] >= cost[j]; j += 1) {
      gain += gas[j] - cost[j];
    }
    if (gain > bestGain || (last && gain === bestGain))
      [best, bestGain] = [i, gain];
  }
  return best;
};

// Only a route that uses up every unit of gas counts as feasible.
const exactFuel = (gas, cost) =>
  sum(gas) === sum(cost) ? greedy(gas, cost) : -1;

// The first start whose first few legs keep the tank non-negative.
const lookahead = (legs) => (gas, cost) => {
  if (short(gas, cost)) return -1;
  return gas.findIndex((_, start) => {
    let tank = 0;
    for (let k = 0; k < Math.min(legs, gas.length); k += 1) {
      const i = (start + k) % gas.length;
      tank += gas[i] - cost[i];
      if (tank < 0) return false;
    }
    return true;
  });
};

test("gas-station cases reject starts that are not always viable", () => {
  const problem = "gas-station";
  const deficit = "start after deficit";
  const wraparound = "wraparound start";
  const equalDrains = "one viable start among equal drains";
  const surplus = "surplus left after the only viable start";
  const firstLoss = "loss at the first depot";
  const allShort = "every stop falls short";
  const earlyGain = "early gain on a short route";
  assertSolves(
    problem,
    greedy,
    (name) => `the one-pass greedy start must solve "${name}"`,
  );
  for (const [name, start, labels] of [
    ["a greedy seeded with station 0", seededGreedy, [firstLoss]],
    [
      "the total deficit on a short route",
      deficitOnShort,
      [allShort, earlyGain],
    ],
    ["a total checked only on a first loss", firstLossOnShort, [earlyGain]],
    ["the first largest gain", largestGain(false), [equalDrains, surplus]],
    [
      "the last largest gain",
      largestGain(true),
      [deficit, equalDrains, firstLoss],
    ],
    ["the most gas", mostGas, [deficit, wraparound, equalDrains, surplus]],
    ["the first covered station", firstCovered, [wraparound, surplus]],
    ["the start after the last loss", afterLastLoss, [surplus, firstLoss]],
    ["the first best covered run", bestCoveredRun(false), [surplus]],
    ["the last best covered run", bestCoveredRun(true), [surplus, firstLoss]],
    ["an exact-fuel route", exactFuel, [surplus]],
    ["a two-leg lookahead", lookahead(2), [surplus]],
    ["a three-leg lookahead", lookahead(3), [surplus]],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, start),
      labels,
      `${name} is not always a viable start`,
    );
  }
});
