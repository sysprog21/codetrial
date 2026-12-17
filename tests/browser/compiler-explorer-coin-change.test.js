import { test } from "node:test";
import { assertRejects } from "./compiler-explorer-fixture.js";

test("coin-change cases reject largest-first token payouts", () => {
  // Pays from the largest token down, taking as many of each as fit, and
  // returns -1 when a remainder is left.
  const largestFirst = (coins, amount) => {
    let tokens = 0;
    for (const coin of [...coins].sort((a, b) => b - a)) {
      tokens += Math.floor(amount / coin);
      amount %= coin;
    }
    return amount === 0 ? tokens : -1;
  };
  // Runs that greedy once from each token down and keeps the fewest. Each run
  // still takes as many of its first token as fit, so it misses a payout that
  // uses fewer of the larger token.
  const everyStart = (coins, amount) => {
    const sorted = [...coins].sort((a, b) => b - a);
    const counts = sorted
      .map((_, start) => largestFirst(sorted.slice(start), amount))
      .filter((count) => count >= 0);
    return counts.length ? Math.min(...counts) : -1;
  };
  for (const [name, payout] of [
    ["paying from the largest token down", largestFirst],
    ["running that greedy from each token and keeping the fewest", everyStart],
  ]) {
    assertRejects(
      "coin-change",
      "larger token used only once",
      payout,
      `"larger token used only once" must reject ${name}`,
    );
  }
});
