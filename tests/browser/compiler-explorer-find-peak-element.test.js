import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "find-peak-element";
const lowest = -(2 ** 31);

// A scan that reads `left` and `right` in place of the readings beyond the ends.
const scan = (left, right) => (nums) =>
  nums.findIndex(
    (r, i) => r > (nums[i - 1] ?? left) && r > (nums[i + 1] ?? right),
  );

const zeroAsMissing = (find) => (nums) =>
  nums[find](
    (r, i) => r > (nums[i - 1] || -Infinity) && r > (nums[i + 1] || -Infinity),
  );

const linearScan = scan(-Infinity, -Infinity);

// Answers roads of up to `most` readings correctly, which hides a fault there.
const guarded = (most, solve) => (nums) =>
  nums.length <= most ? linearScan(nums) : solve(nums);

const search = (rises) => (nums) => {
  let lo = 0;
  let hi = nums.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rises(nums[mid], nums[mid + 1])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const wrappedSlope = search((here, next) => ((next - here) | 0) > 0);

// Answers a crest at either end, and leaves the other roads to `inside`.
const endsFirst = (inside) => (nums) => {
  const last = nums.length - 1;
  if (last === 0 || nums[0] > nums[1]) return 0;
  if (nums[last] > nums[last - 1]) return last;
  return inside(nums, last);
};

const middleOnce = endsFirst((nums) => {
  const mid = nums.length >> 1;
  return nums[mid] > nums[mid - 1] && nums[mid] > nums[mid + 1] ? mid : mid - 1;
});

// Narrows the road to two readings and never compares them.
const lastPairUnchecked = endsFirst((nums, last) => {
  let lo = 1;
  let hi = last - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (nums[mid] < nums[mid + 1]) lo = mid;
    else hi = mid;
  }
  return hi;
});

const alone = "lowest reading alone";
const falling = "lowest readings falling";
const rising = "lowest readings rising";
const wide = "drop wider than 32 bits";

for (const [name, solve, labels] of [
  ["both ends read as 0", scan(0, 0), [alone, falling, rising]],
  ["both ends read as -2^31", scan(lowest, lowest), [alone]],
  ["left end read as 0", guarded(1, scan(0, -Infinity)), [falling]],
  ["right end read as 0", guarded(1, scan(-Infinity, 0)), [rising]],
  [
    "both ends read as 0 past two readings",
    guarded(2, scan(0, 0)),
    [falling, rising],
  ],
  ["slope by 32-bit subtraction", wrappedSlope, [wide]],
  [
    "slope by 32-bit subtraction past two readings",
    guarded(2, wrappedSlope),
    [wide],
  ],
  ["middle checked once", middleOnce, ["crest late in a longer road"]],
  [
    "zero read as a missing neighbour",
    zeroAsMissing("findIndex"),
    ["rise through zero"],
  ],
  [
    "zero read as a missing neighbour, from the right",
    zeroAsMissing("findLastIndex"),
    ["fall through zero"],
  ],
  [
    "last two readings left uncompared",
    lastPairUnchecked,
    ["crest right after the start"],
  ],
])
  test(`${problem}: ${name}`, () => {
    assert.deepEqual(rejectingLabels(problem, solve), labels);
  });

test(`${problem} accepts a linear scan and a slope search`, () => {
  assertSolves(problem, linearScan, (label) => `linear scan: ${label}`);
  assertSolves(
    problem,
    search((here, next) => here < next),
    (label) => `slope search: ${label}`,
  );
});
