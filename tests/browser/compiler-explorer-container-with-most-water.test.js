import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "container-with-most-water";

// The two-pointer search over the widest pair first. With `stopAfter` drops it
// gives up once the current pair's area has fallen below its reference that
// many times: the best area so far (`"best"`), the widest pair's area
// (`"outer"`), or the previous pair's area (`"previous"`). With `skip` enabled
// it also applies the usual pruning of skipping lines no taller than the
// shorter end of the pair just left.
const twoPointers =
  ({ stopAfter = Infinity, against = "best", skip = false } = {}) =>
  (height) => {
    const outer = (height.length - 1) * Math.min(height[0], height.at(-1));
    let left = 0;
    let right = height.length - 1;
    let best = 0;
    let previous = 0;
    let drops = 0;
    while (left < right) {
      const bound = Math.min(height[left], height[right]);
      const area = (right - left) * bound;
      const reference = { best, outer, previous }[against];
      if (area < reference && ++drops >= stopAfter) break;
      best = Math.max(best, area);
      previous = area;
      if (height[left] < height[right]) {
        left++;
        if (skip) while (left < right && height[left] <= bound) left++;
      } else {
        right--;
        if (skip) while (left < right && height[right] <= bound) right--;
      }
    }
    return best;
  };

// Every pair, for a solution no early exit can fool.
const everyPair = (height) => {
  let best = 0;
  for (let i = 0; i < height.length; i++)
    for (let j = i + 1; j < height.length; j++)
      best = Math.max(best, (j - i) * Math.min(height[i], height[j]));
  return best;
};

test("twoPointers honors its skip and against options", () => {
  assert.equal(twoPointers({ stopAfter: 1 })([4, 1, 20, 20]), 12);
  assert.equal(twoPointers({ stopAfter: 1, skip: true })([4, 1, 20, 20]), 20);
  assert.equal(
    twoPointers({ stopAfter: 1, against: "best" })([1, 10, 5, 50, 50]),
    30,
  );
  assert.equal(
    twoPointers({ stopAfter: 1, against: "outer" })([1, 10, 5, 50, 50]),
    50,
  );
  assert.equal(
    twoPointers({ stopAfter: 2, against: "best" })([1, 20, 4, 9, 100, 100]),
    80,
  );
  assert.equal(
    twoPointers({ stopAfter: 2, against: "previous" })([1, 20, 4, 9, 100, 100]),
    100,
  );
});

test("the case after a long dip alone rejects each search that stops early", () => {
  const label = "long dip before the best pair";
  const input = pinnedCase(problem, label).input;
  // The widest pair is worth 1320, and the best pair 2000, which the search
  // only reaches after rising lines shrink the area strictly from 1320 down to
  // 210 across 30 steps, so pruning cannot skip the dip.
  for (const skip of [false, true]) {
    for (let stopAfter = 1; stopAfter <= 30; stopAfter++) {
      for (const against of ["best", "outer", "previous"]) {
        const name = `stops after ${stopAfter} drops against the ${against} area${skip ? " with pruning" : ""}`;
        const solve = twoPointers({ stopAfter, against, skip });
        assert.equal(solve(...input), 1320, name);
        assert.deepEqual(rejectingLabels(problem, solve), [label], name);
      }
    }
  }
});

test("container cases accept the two-pointer searches and every pair", () => {
  for (const [name, solve] of [
    ["the two-pointer search", twoPointers()],
    ["the pruned two-pointer search", twoPointers({ skip: true })],
    ["checking every pair", everyPair],
  ])
    assertSolves(problem, solve, (label) => `${name} must pass "${label}"`);
});
