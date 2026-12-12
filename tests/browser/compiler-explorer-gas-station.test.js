import { test } from "node:test";
import {
  assertRejects,
  assertRejectsSome,
  assertSolves,
} from "./compiler-explorer-fixture.js";

const short = (gas, cost) =>
  gas.reduce((sum, g) => sum + g, 0) < cost.reduce((sum, c) => sum + c, 0);

const greedy = (gas, cost) => {
  if (short(gas, cost)) return -1;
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

// The start with the largest single-station gain, taking the first or the
// last station on a tie.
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

test("gas-station cases reject starts chosen by a single station's gain", () => {
  const problem = "gas-station";
  assertSolves(
    problem,
    greedy,
    (name) => `the one-pass greedy start must solve "${name}"`,
  );
  assertRejects(
    problem,
    "one viable start among equal costs",
    largestGain(false),
    "the first station with the largest gain is not always a viable start",
  );
  assertRejectsSome(
    problem,
    largestGain(true),
    "the last station with the largest gain is not always a viable start",
  );
  assertRejectsSome(
    problem,
    mostGas,
    "the station with the most gas is not always a viable start",
  );
  assertRejectsSome(
    problem,
    firstCovered,
    "the first station whose gas covers its cost is not always a viable start",
  );
});
