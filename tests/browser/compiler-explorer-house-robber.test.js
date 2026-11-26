import { test } from "node:test";
import { assertRejects } from "./compiler-explorer-fixture.js";

test("house-robber cases reject greedy leasing shortcuts", () => {
  const best = (nums) => {
    let [skip, take] = [0, 0];
    for (const offer of nums)
      [skip, take] = [take, Math.max(take, skip + offer)];
    return take;
  };
  // Leases sites from the largest offer down, each one whose neighbours are
  // still free, so a large site can block two smaller ones worth more. Equal
  // offers go to the earlier site unless laterOnTie is set.
  const largestFirst = (nums, laterOnTie = false) => {
    const leased = new Set();
    let total = 0;
    const order = [...nums.keys()].sort(
      (a, b) => nums[b] - nums[a] || (laterOnTie ? b - a : a - b),
    );
    for (const site of order) {
      if (leased.has(site - 1) || leased.has(site + 1)) continue;
      leased.add(site);
      total += nums[site];
    }
    return total;
  };
  // Sums every other site from whichever end pays more, which is the answer
  // only when the best lease never skips two sites in a row.
  const alternateSites = (nums) =>
    Math.max(
      ...[0, 1].map((start) =>
        nums.reduce(
          (sum, offer, site) => sum + (site % 2 === start ? offer : 0),
          0,
        ),
      ),
    );
  // Leases one end site and solves the rest, so it misses a best lease that
  // skips both ends.
  const oneEndFirst = (nums) =>
    nums.length === 1
      ? nums[0]
      : Math.max(
          nums[0] + best(nums.slice(2)),
          nums.at(-1) + best(nums.slice(0, -2)),
        );
  // Leases a site when it plus the site two ahead is at least the one between.
  const lookAhead = (nums) => {
    let total = 0;
    for (let site = 0; site < nums.length;) {
      if (nums[site] + (nums[site + 2] ?? 0) >= (nums[site + 1] ?? 0)) {
        total += nums[site];
        site += 2;
      } else site += 1;
    }
    return total;
  };
  // Starts the table at the second offer instead of the better of the
  // first two, so a road whose first site pays more loses it.
  const secondOfferStart = (nums) => {
    if (nums.length < 2) return nums[0] ?? 0;
    const table = [nums[0], nums[1]];
    for (let site = 2; site < nums.length; site++)
      table[site] = Math.max(table[site - 1], table[site - 2] + nums[site]);
    return table.at(-1);
  };
  // Stands in for a rolling table that skips a zero offer with `continue`,
  // so the sites on either side of the zero count as neighbours.
  const dropZeros = (nums) => best(nums.filter((offer) => offer !== 0));
  const pinned = [
    [
      "leasing the largest free offer first",
      largestFirst,
      "high offer between two modest ones",
    ],
    ["leasing every other site", alternateSites, "uneven neighbors"],
    ["leasing one end site first", oneEndFirst, "both ends lose to the middle"],
    [
      "comparing each site with the one two ahead",
      lookAhead,
      "last site pays the most",
    ],
    ["dropping zero offers first", dropZeros, "zero offer between two sites"],
    [
      "adding both offers of a two-site road",
      (nums) => (nums.length === 2 ? nums[0] + nums[1] : best(nums)),
      "two adjacent sites",
    ],
    [
      "returning the first offer on a road of up to two sites",
      (nums) => (nums.length <= 2 ? nums[0] : best(nums)),
      "second of two sites pays more",
    ],
    [
      "returning the last offer on a road of up to two sites",
      (nums) => (nums.length <= 2 ? nums.at(-1) : best(nums)),
      "two adjacent sites",
    ],
    [
      "starting the table with the second offer",
      secondOfferStart,
      "uneven neighbors",
    ],
  ];
  for (const [name, shortcut, label] of pinned) {
    assertRejects(
      "house-robber",
      label,
      shortcut,
      `"${label}" must reject ${name}`,
    );
  }
  // Taking the better of two shortcuts covers each one's blind spot, so
  // one case has to reject every pair at once. Four shortcuts are not in
  // this list on purpose. Adding both offers of a two-site road overcounts
  // [3, 2], and taking the better of two answers cannot hide an overcount.
  // Returning the first or the last offer on a road of up to two sites is
  // right on any longer road, so every pair with it scores the pair case.
  // Starting the table with the second offer has its own loop below.
  const notPaired = [
    "adding both offers of a two-site road",
    "returning the first offer on a road of up to two sites",
    "returning the last offer on a road of up to two sites",
    "starting the table with the second offer",
  ];
  // No current case changes the total under either tie order. The
  // largest-first entry with ties to the later site is here so that a
  // future case where the tie order does change it still has to reject
  // both sort orders.
  const singles = [
    ...pinned
      .filter(([name]) => !notPaired.includes(name))
      .map(([name, shortcut]) => [name, shortcut]),
    [
      "leasing the largest free offer first, ties to the later site",
      (nums) => largestFirst(nums, true),
    ],
    // Stands in for a fixed-size table (`int dp[5]`), so the pair case has
    // to be longer than any earlier case.
    ["reading only the first five sites", (nums) => best(nums.slice(0, 5))],
  ];
  const pairLabel = "both ends and two middle sites stay empty";
  for (const [i, [firstName, first]] of singles.entries())
    for (const [secondName, second] of singles.slice(i + 1))
      assertRejects(
        "house-robber",
        pairLabel,
        (nums) => Math.max(first(nums), second(nums)),
        `"${pairLabel}" must reject the better of ${firstName} and ${secondName}`,
      );
  // On non-negative offers the second-offer start goes wrong only when the
  // best lease takes the first site, and one-end-first scores that lease
  // exactly. The better of those two is a correct solution, so that pair
  // is left out.
  const secondLabel = "first site, then two empty ones";
  for (const [name, other] of singles.filter(
    ([, shortcut]) => shortcut !== oneEndFirst,
  ))
    assertRejects(
      "house-robber",
      secondLabel,
      (nums) => Math.max(secondOfferStart(nums), other(nums)),
      `"${secondLabel}" must reject the better of starting the table with the second offer and ${name}`,
    );
});
