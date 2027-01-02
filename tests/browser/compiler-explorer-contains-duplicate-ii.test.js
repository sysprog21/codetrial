import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "contains-duplicate-ii";

function pairSearch(nums, k) {
  return nums.some((value, i) => nums.slice(i + 1, i + k + 1).includes(value));
}

function latestIndex(nums, k) {
  const last = new Map();
  return nums.some((value, i) => {
    if (last.has(value) && i - last.get(value) <= k) return true;
    last.set(value, i);
    return false;
  });
}

function exactDistance(nums, k) {
  return (
    k > 0 &&
    nums.some((value, i) => i + k < nums.length && value === nums[i + k])
  );
}

function checkShortcut(solve, labels, name = solve.name) {
  assert.deepEqual(rejectingLabels(problem, solve), labels, name);
}

test("a window can reach more than three positions back", () => {
  const wide = "repeat four positions apart";
  const capped = (nums, k) => pairSearch(nums, Math.min(k, 3));
  const fullOrCapped = (nums, k) =>
    k >= nums.length - 1 ? new Set(nums).size < nums.length : capped(nums, k);
  checkShortcut(capped, [wide]);
  checkShortcut(fullOrCapped, [wide]);
});

test("a nearby repeat can be neither adjacent nor exactly k apart", () => {
  const closer = "repeat closer than k";
  const clamped = (nums, k) =>
    exactDistance(nums, Math.min(k, nums.length - 1));
  const endpoints = (nums, k) =>
    exactDistance(nums, k) || (k > 0 && exactDistance(nums, 1));
  checkShortcut(exactDistance, [closer, "k beyond the array"]);
  checkShortcut(clamped, [closer]);
  const fullOrExact = (nums, k) =>
    k >= nums.length - 1
      ? new Set(nums).size < nums.length
      : exactDistance(nums, k);
  checkShortcut(fullOrExact, [closer]);
  checkShortcut(endpoints, [closer, "k beyond the array"]);
});

test("pair search must include partial windows at both ends", () => {
  function skipTail(nums, k) {
    k = Math.min(k, nums.length - 1);
    for (let i = 0; i + k < nums.length; i++) {
      for (let j = i + 1; j <= i + k; j++) {
        if (nums[i] === nums[j]) return true;
      }
    }
    return false;
  }
  const skipHead = (nums, k) => skipTail([...nums].reverse(), k);
  checkShortcut(skipTail, ["repeat closer than k"]);
  checkShortcut(skipHead, ["repeat closer than k"]);
});

test("a nearby pair can straddle two disjoint windows", () => {
  function blocks(nums, k) {
    for (let s = 0; s < nums.length; s += k + 1) {
      const block = nums.slice(s, s + k + 1);
      if (new Set(block).size < block.length) return true;
    }
    return false;
  }
  checkShortcut(blocks, ["late repeat within k"]);
});

test("an oversized window still needs a pair of equal values", () => {
  const rejectLarge = (nums, k) => k < nums.length && pairSearch(nums, k);
  const acceptLarge = (nums, k) => k >= nums.length || pairSearch(nums, k);
  const wrapped = (nums, k) => pairSearch(nums, k % nums.length);
  const neighborsOnly = (nums, k) =>
    k >= nums.length
      ? nums.some((value, i) => value === nums[i + 1])
      : pairSearch(nums, k);
  checkShortcut(neighborsOnly, ["k beyond the array"]);
  checkShortcut(wrapped, ["k beyond the array"]);
  checkShortcut(rejectLarge, ["k beyond the array"]);
  checkShortcut(acceptLarge, ["k beyond distinct values", "one card"]);
});

test("nearby duplicates require the full signed value", () => {
  const skipZero = (nums, k) =>
    nums.some((v, i) => v !== 0 && nums.slice(i + 1, i + k + 1).includes(v));
  checkShortcut(skipZero, ["repeat closer than k"]);
  const absolute = (nums, k) => pairSearch(nums.map(Math.abs), k);
  checkShortcut(absolute, ["opposite values are distinct"]);
  for (const [name, mask] of [
    ["low 8 bits", 0xff],
    ["low 16 bits", 0xffff],
  ]) {
    const key = (v) => v & mask;
    const truncated = (nums, k) => latestIndex(nums.map(key), k);
    checkShortcut(truncated, ["k beyond distinct values"], name);
  }
});

const pastTen = "repeat past the tenth card";

test("two-digit indices need numeric ordering within each value", () => {
  function sortedPairs(nums, k, gap, compare) {
    const pairs = nums.map((value, i) => [value, i]).sort(compare);
    return pairs.some(
      ([value, i], j) =>
        j > 0 && value === pairs[j - 1][0] && gap(i - pairs[j - 1][1]) <= k,
    );
  }
  const signed = (d) => d;
  const stringAbs = (nums, k) => sortedPairs(nums, k, Math.abs);
  const stringSigned = (nums, k) => sortedPairs(nums, k, signed);
  const numeric = (nums, k) =>
    sortedPairs(nums, k, signed, ([a, i], [b, j]) => a - b || i - j);
  checkShortcut(stringAbs, [pastTen]);
  checkShortcut(stringSigned, ["distant repeat past the tenth card"]);
  assertSolves(problem, numeric, (label) => `numeric failed "${label}"`);
});

const middle = "only the middle copies are close";

test("a nearby pair can exclude both the first and last copies", () => {
  const outerCopies = (nums, k) =>
    nums.some((value, i) => {
      const first = nums.indexOf(value);
      const last = nums.lastIndexOf(value);
      return (first < i && i - first <= k) || (last > i && last - i <= k);
    });
  checkShortcut(outerCopies, [middle]);
});

test("a later repeat can be closer than the first", () => {
  function stopEarly(nums, k) {
    const i = nums.findIndex((v, j) => nums.indexOf(v) < j);
    return i >= 0 && i - nums.indexOf(nums[i]) <= k;
  }
  const firstOnly = (nums, k) =>
    nums.some((v, i) => {
      const first = nums.indexOf(v);
      return first < i && i - first <= k;
    });
  checkShortcut(stopEarly, ["adjacent duplicate", middle, pastTen]);
  checkShortcut(firstOnly, ["adjacent duplicate", middle, pastTen]);
});

test("a distant repeat cannot undo an earlier match", () => {
  function overwrite(nums, k) {
    const last = new Map();
    let found = false;
    for (const [i, value] of nums.entries()) {
      if (last.has(value)) found = i - last.get(value) <= k;
      last.set(value, i);
    }
    return found;
  }
  const lastOnly = (nums, k) =>
    nums.some((value, i) => {
      const last = nums.lastIndexOf(value);
      return last > i && last - i <= k;
    });
  checkShortcut(lastOnly, ["early repeat then a distant one", middle]);
  checkShortcut(overwrite, ["early repeat then a distant one", middle]);
});

test("a nearby pair cannot wrap around the array", () => {
  function wrapAround(nums, k) {
    k = Math.min(k, nums.length - 1);
    return nums.some((value, i) => {
      for (let j = 1; j <= k; j++) {
        if (value === nums.at(i - j)) return true;
      }
      return false;
    });
  }
  checkShortcut(wrapAround, ["duplicate beyond k"]);
});

test("zero must expire and cannot stand for an empty slot", () => {
  function staleZero(nums, k) {
    const window = new Set();
    return nums.some((value, i) => {
      const expired = nums[i - k - 1];
      if (expired) window.delete(expired);
      if (window.has(value)) return true;
      window.add(value);
      return false;
    });
  }
  function zeroFilled(nums, k) {
    if (!k) return false;
    const ring = Array(k).fill(0);
    return nums.some((value, i) => {
      if (ring.includes(value)) return true;
      ring[i % k] = value;
      return false;
    });
  }
  checkShortcut(staleZero, ["duplicate beyond k"]);
  checkShortcut(zeroFilled, ["duplicate beyond k"]);
});

test("nearby duplicates accept pair search and a latest-index map", () => {
  for (const solve of [pairSearch, latestIndex])
    assertSolves(problem, solve, (label) => `${solve.name} failed "${label}"`);
});
