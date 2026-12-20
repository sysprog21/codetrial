import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";

const problem = "candy";

// Points from a left-to-right pass, then a right-to-left one. With `wrap` the
// first pass starts at index 0, where `at(-1)` reads the last score the way
// Python's `scores[-1]` does, so the first picker is compared with the last,
// whose station is not next to theirs. With `cap` the second pass raises no
// picker above `cap` points.
const twoPasses =
  ({ wrap = false, cap = Infinity } = {}) =>
  (scores) => {
    const points = scores.map(() => 1);
    for (let i = wrap ? 0 : 1; i < scores.length; i++)
      if (scores[i] > scores.at(i - 1)) points[i] = points.at(i - 1) + 1;
    for (let i = scores.length - 2; i >= 0; i--)
      if (scores[i] > scores[i + 1])
        points[i] = Math.max(points[i], Math.min(points[i + 1] + 1, cap));
    return points.reduce((total, given) => total + given, 0);
  };

// One pass over the slopes: a rise gives each new picker one more point than
// the last, and each step of a fall adds a point to every picker already on
// it. The peak is left out of that while the fall is no longer than the rise
// before it, which already gave the peak enough. A `slip` makes one mistake:
// `keepSkipping` keeps leaving the peak out after the fall outruns its rise,
// `staleDown` keeps a fall's length through the next rise, `staleUp` keeps a
// rise's length through the next fall, and `riseOnly` records only that a
// rise reached the peak, not how long it was.
const slopeCount = (slip) => (scores) => {
  let total = 1;
  let up = 0;
  let down = 0;
  let peak = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > scores[i - 1]) {
      up += 1;
      if (slip !== "staleDown") down = 0;
      peak = slip === "riseOnly" ? Math.min(up, 1) : up;
      total += 1 + up;
    } else if (scores[i] === scores[i - 1]) {
      up = down = peak = 0;
      total += 1;
    } else {
      if (slip !== "staleUp") up = 0;
      down += 1;
      const skipsPeak = slip === "keepSkipping" ? peak > 0 : peak >= down;
      total += skipsPeak ? down : 1 + down;
    }
  }
  return total;
};

test("each added candy case alone rejects the program it was added for", () => {
  for (const [label, name, solve, total] of [
    // No other case scores the first picker above the last.
    ["first outscores the last", "wrap", twoPasses({ wrap: true }), 6],
    // No other case falls more than three scores in a row, and none follows a
    // rise with a longer fall.
    ["long descent", "cap 3", twoPasses({ cap: 3 }), 10],
    ["long descent", "keepSkipping", slopeCount("keepSkipping"), 9],
    // No other case has a fall, a rise and another fall; a rise, a fall and
    // another rise; or a two-step rise straight into a two-step fall.
    ["two peaks", "staleDown", slopeCount("staleDown"), 15],
    ["two peaks", "staleUp", slopeCount("staleUp"), 14],
    ["two peaks", "riseOnly", slopeCount("riseOnly"), 13],
  ]) {
    assert.equal(solve(...pinnedCase(problem, label).input), total, name);
    assert.deepEqual(rejectingLabels(problem, solve), [label], name);
  }
});

test("candy cases accept the two-pass solution and the slope count", () => {
  assertSolves(
    problem,
    twoPasses(),
    (label) => `the two-pass solution must pass "${label}"`,
  );
  assertSolves(
    problem,
    slopeCount(),
    (label) => `the slope count must pass "${label}"`,
  );
});
