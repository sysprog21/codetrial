import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const sum = (values) => values.reduce((total, value) => total + value, 0);
const short = (gas, cost) => sum(gas) < sum(cost);

// A start picker that reports -1 on a route whose gas cannot cover its cost.
const feasible = (pick) => (gas, cost) =>
  short(gas, cost) ? -1 : pick(gas, cost);

const greedyStart = (gas, cost, first = 0) => {
  let tank = sum(gas.slice(0, first)) - sum(cost.slice(0, first));
  let start = 0;
  for (let i = first; i < gas.length; i += 1) {
    tank += gas[i] - cost[i];
    if (tank < 0) {
      tank = 0;
      start = i + 1;
    }
  }
  return start;
};
const greedy = feasible(greedyStart);

// The greedy seeded with station 0, so its loop never checks that station.
const seededGreedy = feasible((gas, cost) => greedyStart(gas, cost, 1));

// The greedy, but a lone station is always the start.
const loneStart = (gas, cost) => (gas.length === 1 ? 0 : greedy(gas, cost));

// The greedy, but a lone station with gas left over is not a start.
const loneExact = (gas, cost) =>
  gas.length === 1 && gas[0] > cost[0] ? -1 : greedy(gas, cost);

// The greedy start, but the total deficit in place of -1 on a short route.
const deficitOnShort = (gas, cost) =>
  short(gas, cost) ? sum(gas) - sum(cost) : greedy(gas, cost);

// The greedy start, but a short route is noticed only when station 0 loses.
const firstLossOnShort = (gas, cost) =>
  short(gas, cost) && gas[0] < cost[0] ? -1 : greedyStart(gas, cost);

// The greedy start, but a route is short only when no start is left in range.
const pastEndAsShort = (gas, cost) => {
  const start = greedyStart(gas, cost);
  return start === gas.length ? -1 : start;
};

// The greedy, but the tank at the end repays only the last deficit.
const lastDeficitOnly = (gas, cost) => {
  let [tank, deficit, start] = [0, 0, 0];
  for (let i = 0; i < gas.length; i += 1) {
    tank += gas[i] - cost[i];
    if (tank < 0) [tank, deficit, start] = [0, tank, i + 1];
  }
  return tank + deficit >= 0 ? start : -1;
};

// Whether station i begins a run of stations whose gas covers their cost.
// A run that wraps may reach station 0 from the last station.
const startsRun = (gas, cost, i, wraps = false) =>
  gas[i] >= cost[i] && !((i > 0 || wraps) && gas.at(i - 1) >= cost.at(i - 1));

// The largest single-station gain, taking the first or last on a tie.
const largestGain = (last) =>
  feasible((gas, cost) => {
    let best = 0;
    for (let i = 1; i < gas.length; i += 1) {
      const gain = gas[i] - cost[i];
      const top = gas[best] - cost[best];
      if (gain > top || (last && gain === top)) best = i;
    }
    return best;
  });

const mostGas = feasible((gas) => gas.indexOf(Math.max(...gas)));

// The largest single gain among stations that start a covered run.
const runStartGain = (wraps) =>
  feasible((gas, cost) => {
    let best = -1;
    for (let i = 0; i < gas.length; i += 1) {
      if (!startsRun(gas, cost, i, wraps)) continue;
      if (best < 0 || gas[i] - cost[i] > gas[best] - cost[best]) best = i;
    }
    return Math.max(best, 0);
  });

// The station right after the last one whose gas does not cover its cost.
const afterLastLoss = feasible(
  (gas, cost) => (gas.findLastIndex((g, i) => g < cost[i]) + 1) % gas.length,
);

// The covered run with the largest total gain, first or last on a tie.
const bestCoveredRun = (last) =>
  feasible((gas, cost) => {
    let [best, bestGain] = [0, -1];
    for (let i = 0; i < gas.length; i += 1) {
      if (!startsRun(gas, cost, i)) continue;
      let gain = 0;
      for (let j = i; j < gas.length && gas[j] >= cost[j]; j += 1) {
        gain += gas[j] - cost[j];
      }
      if (gain > bestGain || (last && gain === bestGain))
        [best, bestGain] = [i, gain];
    }
    return best;
  });

// The greedy, but a route with more than `most` units left over is short.
const leftAtMost = (most) => (gas, cost) =>
  sum(gas) - sum(cost) > most ? -1 : greedy(gas, cost);

// The first or last start whose first few legs keep the tank non-negative.
const lookahead = (legs, last) =>
  feasible((gas, cost) => {
    const passes = (_, start) => {
      let tank = 0;
      for (let k = 0; k < Math.min(legs, gas.length); k += 1) {
        const i = (start + k) % gas.length;
        tank += gas[i] - cost[i];
        if (tank < 0) return false;
      }
      return true;
    };
    return last ? gas.findLastIndex(passes) : gas.findIndex(passes);
  });

test("gas-station cases reject starts that are not always viable", () => {
  const problem = "gas-station";
  const deficit = "start after deficit";
  const fallsShort = "total charge falls short";
  const wraparound = "wraparound start";
  const equalDrains = "one viable start among equal drains";
  const surplus = "surplus left after the only viable start";
  const firstLoss = "loss at the first depot";
  const allShort = "every stop falls short";
  const earlyGain = "early gain on a short route";
  const loneShort = "single depot falls short";
  const spare = "several units left over";
  const eleventhLeg = "dry on the eleventh leg";
  assertSolves(
    problem,
    greedy,
    (name) => `the one-pass greedy start must solve "${name}"`,
  );
  for (const [name, start, labels] of [
    ["a greedy seeded with station 0", seededGreedy, [firstLoss]],
    ["the deficit on a short route", deficitOnShort, [allShort, earlyGain]],
    ["a total checked only on a first loss", firstLossOnShort, [earlyGain]],
    ["a start past the end as short", pastEndAsShort, [fallsShort]],
    ["only the last deficit repaid", lastDeficitOnly, [fallsShort]],
    ["a lone station as the start", loneStart, [loneShort]],
    ["a lone station only when exact", loneExact, [spare]],
    ["more than one unit left as short", leftAtMost(1), [spare]],
    [
      "the first largest gain",
      largestGain(false),
      [equalDrains, surplus, eleventhLeg],
    ],
    [
      "the last largest gain",
      largestGain(true),
      [deficit, equalDrains, firstLoss, eleventhLeg],
    ],
    [
      "the most gas",
      mostGas,
      [deficit, wraparound, equalDrains, surplus, eleventhLeg],
    ],
    [
      "the start after the last loss",
      afterLastLoss,
      [surplus, firstLoss, eleventhLeg],
    ],
    [
      "the first best covered run",
      bestCoveredRun(false),
      [surplus, eleventhLeg],
    ],
    [
      "the last best covered run",
      bestCoveredRun(true),
      [surplus, firstLoss, eleventhLeg],
    ],
    ["the largest gain at a run start", runStartGain(false), [eleventhLeg]],
    ["the gain at a wrapping run start", runStartGain(true), [eleventhLeg]],
    ["an exact-fuel route", leftAtMost(0), [surplus, spare]],
    ["a one-leg lookahead", lookahead(1), [wraparound, surplus, eleventhLeg]],
    ["a two-leg lookahead", lookahead(2), [surplus, eleventhLeg]],
    ["a three-leg lookahead", lookahead(3), [surplus, eleventhLeg]],
    ["a four-leg lookahead", lookahead(4), [eleventhLeg]],
    ["a ten-leg lookahead", lookahead(10), [eleventhLeg]],
    ["the last three-leg lookahead", lookahead(3, true), [eleventhLeg]],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, start),
      labels,
      `${name} is not always a viable start`,
    );
  }
});
