import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "max-points-on-a-line";
const gcd = (a, b) => (b === 0 ? Math.abs(a) : gcd(b, a % b));

// Counts, for each point, the later points on each line through it, keyed by
// `slopeKey`. With `verticalsApart`, vertical lines are counted before any
// division, as a Java answer that checks dx == 0 does; without it, dx === 0
// reaches `slopeKey` and divides to Infinity or -Infinity.
function mostOnOneLine(points, slopeKey, verticalsApart = true) {
  let best = Math.min(points.length, 1);
  for (let i = 0; i < points.length; i++) {
    const count = new Map();
    let vertical = 0;
    let local = 0;
    for (let j = i + 1; j < points.length; j++) {
      const dx = points[j][0] - points[i][0];
      const dy = points[j][1] - points[i][1];
      if (verticalsApart && dx === 0) {
        local = Math.max(local, ++vertical);
        continue;
      }
      const key = slopeKey(dy, dx);
      count.set(key, (count.get(key) ?? 0) + 1);
      local = Math.max(local, count.get(key));
    }
    best = Math.max(best, local + 1);
  }
  return best;
}

// Java's Double.equals keeps 0.0 apart from -0.0, as a Map keeps Infinity apart
// from -Infinity, so a HashMap<Double, ...> splits a horizontal or vertical
// line whose later points lie on both sides of the first.
const signedSlope = (dy, dx) => {
  const slope = dy / dx;
  return Object.is(slope, -0) ? "-0" : String(slope);
};

// The same key with zero normalized, as slope + 0.0 does in Java.
const zeroNormalizedSlope = (dy, dx) => String(dy / dx + 0);

// Keys that merge different lines instead: an absolute value joins slopes 1
// and -1, and rounding joins slopes closer than its step, such as 1/9999 and
// 1/10000. Single precision, as a Java HashMap<Float, ...> keyed by
// (float) dy / dx does, joins 9999/10000 and 9998/9999.
const absoluteSlope = (dy, dx) => String(Math.abs(dy / dx));
const roundedSlope = (dy, dx) => (dy / dx).toFixed(4);
const singlePrecisionSlope = (dy, dx) => String(Math.fround(dy / dx));

test("slope keys neither split one line nor merge two", () => {
  assert.deepEqual(
    rejectingLabels(problem, (points) => mostOnOneLine(points, signedSlope)),
    ["horizontal line out of order"],
    "only the horizontal case must reject a signed zero with verticals apart",
  );
  assert.deepEqual(
    rejectingLabels(problem, (points) =>
      mostOnOneLine(points, zeroNormalizedSlope, false),
    ),
    ["vertical line out of order"],
    "only the vertical case must reject a signed infinity with zero normalized",
  );
  assert.deepEqual(
    rejectingLabels(problem, (points) =>
      mostOnOneLine(points, signedSlope, false),
    ),
    ["horizontal line out of order", "vertical line out of order"],
    "both cases must reject a key that keeps both signs",
  );
  for (const [slopeKey, name] of [
    [absoluteSlope, "an absolute slope"],
    [roundedSlope, "a rounded slope"],
    [singlePrecisionSlope, "a single-precision slope"],
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, (points) => mostOnOneLine(points, slopeKey)),
      ["mirrored and near slopes"],
      `only the mirrored and near case must reject ${name}`,
    );
  }
  const reducedSlope = (dy, dx) => {
    const divisor = gcd(dy, dx) * Math.sign(dx);
    return `${dy / divisor},${dx / divisor}`;
  };
  assertSolves(
    problem,
    (points) => mostOnOneLine(points, reducedSlope),
    (label) => `"${label}" must expect the most points on one line`,
  );
});
