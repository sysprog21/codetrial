import { test } from "node:test";
import { assertRejects, assertSolves } from "./compiler-explorer-fixture.js";

const problem = "coin-change";

const descending = (coins) => [...coins].sort((a, b) => b - a);
const fewest = (counts) => {
  const paid = [...counts].filter((count) => count >= 0);
  return paid.length ? Math.min(...paid) : -1;
};
// Runs `payout` once from each token down and keeps the fewest.
const fromEach = (payout) => (coins, amount) =>
  fewest(
    descending(coins).map((_, start, sorted) =>
      payout(sorted.slice(start), amount),
    ),
  );

// Takes as many of each token as fit, from the largest down.
const largestFirst = (coins, amount) => {
  let tokens = 0;
  for (const coin of descending(coins)) {
    tokens += Math.floor(amount / coin);
    amount %= coin;
  }
  return amount === 0 ? tokens : -1;
};
// Yields what `payRest` makes of each count of the largest token, most first.
const perCount = (payRest) =>
  function* (coins, amount) {
    const [largest, ...rest] = descending(coins);
    for (let given = Math.floor(amount / largest); given >= 0; given--) {
      const tokens = payRest(rest, amount - given * largest);
      yield tokens < 0 ? -1 : given + tokens;
    }
  };
// Stops at the first payout, or after `attempts` counts without one.
const firstPaid = (counts, attempts = Infinity) => {
  for (const count of counts) {
    if (count >= 0) return count;
    if (--attempts === 0) break;
  }
  return -1;
};
// Every count of the `depth` largest tokens, largest-first for the rest.
const everyCountTo = (depth) => (coins, amount) =>
  depth && coins.length
    ? fewest(perCount(everyCountTo(depth - 1))(coins, amount))
    : largestFirst(coins, amount);
const everyCount = everyCountTo(1);
const everyTwoCounts = everyCountTo(2);
const giveBackOne = (coins, amount) =>
  firstPaid(perCount(largestFirst)(coins, amount), 2);
const firstFound = (coins, amount) =>
  coins.length
    ? firstPaid(perCount(firstFound)(coins, amount))
    : largestFirst(coins, amount);

const bottomUp =
  ({ unreachable = () => Infinity, stopAtLarger = false } = {}) =>
  (coins, amount) => {
    if (amount === 0) return 0;
    const none = unreachable(amount);
    const best = [0, ...Array(amount).fill(none)];
    for (let total = 1; total <= amount; total++) {
      for (const coin of coins) {
        if (coin <= total)
          best[total] = Math.min(best[total], best[total - coin] + 1);
        else if (stopAtLarger) break;
      }
    }
    return best[amount] >= none ? -1 : best[amount];
  };
const dropsLarger = (coins, amount) =>
  bottomUp({ stopAtLarger: true })(
    coins.filter((coin) => coin <= amount),
    amount,
  );
const refusesSmallest = (coins, amount) =>
  amount > 0 && amount <= Math.min(...coins) ? -1 : bottomUp()(coins, amount);
const refusesSingle = (coins, amount) =>
  amount > 0 && coins.length === 1 ? -1 : bottomUp()(coins, amount);
// A bounded knapsack: `best` is updated from the top down, once per use.
const atMostEach = (uses) => (coins, amount) => {
  const best = [0, ...Array(amount).fill(Infinity)];
  for (const coin of coins)
    for (let use = 0; use < uses; use++)
      for (let total = amount; total >= coin; total--)
        best[total] = Math.min(best[total], best[total - coin] + 1);
  return best[amount] === Infinity ? -1 : best[amount];
};
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
// Only these two checks return -1, so any other unreachable amount gives 0.
const trustsChecks = (coins, amount) => {
  if (amount > 0 && amount < Math.min(...coins)) return -1;
  if (amount % coins.reduce(gcd)) return -1;
  return Math.max(0, bottomUp()(coins, amount));
};
// Breadth-first over totals with Java's int arithmetic: `total + coin` wraps
// past 2^31 - 1, the negative total passes `next <= amount`, and indexing
// `visited` with it throws, which this returns as -1.
const wrapsAt32Bits = (coins, amount) => {
  const visited = new Set([0]);
  let level = [0];
  for (let tokens = 0; level.length; tokens++) {
    if (level.includes(amount)) return tokens;
    const next = [];
    for (const total of level)
      for (const coin of coins) {
        const sum = (total + coin) | 0;
        if (sum > amount) continue;
        if (sum < 0) return -1;
        if (visited.has(sum)) continue;
        visited.add(sum);
        next.push(sum);
      }
    level = next;
  }
  return -1;
};

test("coin-change cases reject payouts that miss the fewest tokens", () => {
  for (const [label, name, payout] of [
    ["indivisible amount", "largest-first", largestFirst],
    ["indivisible amount", "largest-first from each", fromEach(largestFirst)],
    [
      "smaller tokens divide the largest",
      "every count of the largest token with largest-first for the rest",
      everyCount,
    ],
    [
      "smaller tokens divide the largest",
      "every count of the largest token, from each",
      fromEach(everyCount),
    ],
    [
      "mixed denominations",
      "largest-first from each, giving one token back on a remainder",
      fromEach(giveBackOne),
    ],
    [
      "mixed denominations",
      "the first payout a search finds from each",
      fromEach(firstFound),
    ],
    [
      "unordered tokens",
      "a table that stops at the first token above the total",
      bottomUp({ stopAtLarger: true }),
    ],
    [
      "unordered tokens",
      "a table that marks unreachable totals with the amount",
      bottomUp({ unreachable: (amount) => amount }),
    ],
    [
      "unordered tokens",
      "a search that adds before comparing and wraps at 32 bits",
      wrapsAt32Bits,
    ],
    [
      "descending tokens below the amount",
      "a table that drops larger tokens, then stops at the first above the total",
      dropsLarger,
    ],
    [
      "descending tokens below the amount",
      "a table that uses each token at most three times",
      atMostEach(3),
    ],
    [
      "single token equal to the amount",
      "a table that refuses the smallest token as an amount",
      refusesSmallest,
    ],
    [
      "single token equal to the amount",
      "a table that refuses every amount from a single token",
      refusesSingle,
    ],
    [
      "amount just below the token sum",
      "a table that pays 0 when its two checks miss an impossible amount",
      trustsChecks,
    ],
    [
      "four denominations",
      "every count of the two largest tokens, from each",
      fromEach(everyTwoCounts),
    ],
  ]) {
    assertRejects(problem, label, payout, `"${label}" must reject ${name}`);
  }
  assertSolves(
    problem,
    bottomUp(),
    (label) => `the bottom-up table must pass "${label}"`,
  );
});
