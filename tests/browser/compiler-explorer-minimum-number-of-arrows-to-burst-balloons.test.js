import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "minimum-number-of-arrows-to-burst-balloons";
const extremeEndpoints = "extreme signed 32-bit endpoints";
const bothExtremes = "windows at both signed 32-bit extremes";
const minimumStarts = "two windows opening at the 32-bit minimum";

const safeCompare = (i) => (a, b) => (a[i] < b[i] ? -1 : a[i] > b[i] ? 1 : 0);
const safeAfter = (start, end) => start > end;
// Simulate signed 32-bit subtraction wrap with `| 0`.
const wrappedCompare = (i) => (a, b) => (a[i] - b[i]) | 0;
const wrappedAfter = (start, end) => ((start - end) | 0) > 0;

const greedy =
  (compare, { start, isAfter = safeAfter, shrink = false } = {}) =>
  (points) => {
    const sorted = [...points].sort(compare);
    const [first, initialEnd] =
      start === undefined ? [1, sorted[0][1]] : [0, start];
    let arrows = first;
    let end = initialEnd;
    for (let i = first; i < sorted.length; i++) {
      if (isAfter(sorted[i][0], end)) {
        arrows++;
        end = sorted[i][1];
      } else if (shrink) {
        end = Math.min(end, sorted[i][1]);
      }
    }
    return arrows;
  };

test("minimum-number-of-arrows rejects wrapped subtraction and negative sentinels", () => {
  const cases = [
    [greedy(wrappedCompare(1)), [extremeEndpoints, bothExtremes]],
    [
      greedy(safeCompare(1), { start: -1000 }),
      [extremeEndpoints, bothExtremes, minimumStarts],
    ],
    [greedy(safeCompare(1), { isAfter: wrappedAfter }), [bothExtremes]],
    [greedy(wrappedCompare(1), { isAfter: wrappedAfter }), [minimumStarts]],
    [
      greedy(wrappedCompare(0), { isAfter: wrappedAfter, shrink: true }),
      [extremeEndpoints],
    ],
    [
      (points) => {
        const sorted = [...points].sort((a, b) => safeCompare(0)(b, a));
        let arrows = 0;
        let end = 2147483647;
        for (const [start, finish] of sorted) {
          if (finish < end) {
            arrows++;
            end = start;
          }
        }
        return arrows;
      },
      [extremeEndpoints, bothExtremes],
    ],
  ];
  for (const [solve, expected] of cases) {
    assert.deepEqual(rejectingLabels(problem, solve), expected);
  }
});

test("minimum-number-of-arrows accepts overflow-safe greedy solutions", () => {
  const byEnd = greedy(safeCompare(1));
  const byStart = greedy(safeCompare(0), { shrink: true });
  for (const solve of [byEnd, byStart]) {
    assertSolves(problem, solve, (label) => `must pass "${label}"`);
  }
});
