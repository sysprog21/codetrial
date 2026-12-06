import { test } from "node:test";
import { assertRejects } from "./compiler-explorer-fixture.js";

test("search-a-2d-matrix cases reject row-selection shortcuts", () => {
  const firstRowOnly = (matrix, target) => matrix[0].includes(target);
  const firstValueBoundarySlip = (matrix, target) => {
    let lo = 0;
    let hi = matrix.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (matrix[mid][0] < target) lo = mid;
      else hi = mid - 1;
    }
    return matrix[lo].includes(target);
  };

  assertRejects(
    "search-a-2d-matrix",
    "target in a later row",
    firstRowOnly,
    '"target in a later row" must reject looking only at the first row',
  );
  assertRejects(
    "search-a-2d-matrix",
    "target in a later row",
    firstValueBoundarySlip,
    '"target in a later row" must reject a strict first-value row search',
  );
});
