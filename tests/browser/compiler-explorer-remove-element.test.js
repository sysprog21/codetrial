import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAnswer } from "../../web/lib.js";
import { judges, pinnedCase } from "./compiler-explorer-fixture.js";

test("remove-element cases reject skipping a last unchecked target", () => {
  const kept = (nums, val) => nums.filter((code) => code !== val);
  // Swaps kept codes in from the right, but tests left === right only
  // after right moves, so a lone unchecked target is copied and counted.
  const skipsLastTarget = (nums, val) => {
    let left = 0;
    let right = nums.length - 1;
    while (left <= right) {
      if (nums[left] !== val) {
        left += 1;
      } else {
        while (left <= right && nums[right] === val) {
          right -= 1;
          if (left === right) return left;
        }
        nums[left] = nums[right];
        left += 1;
        right -= 1;
      }
    }
    return left;
  };
  const judge = judges["remove-element"];
  for (const testCase of judge.cases) {
    assert.ok(
      checkAnswer(judge, testCase, kept(...testCase.input)),
      `"${testCase.label}" must expect the codes that are not muted`,
    );
  }
  for (const label of [
    "last unchecked element is the target",
    "only element is the target",
  ]) {
    const pinned = pinnedCase("remove-element", label);
    const [nums, val] = structuredClone(pinned.input);
    const size = skipsLastTarget(nums, val);
    assert.equal(
      checkAnswer(judge, pinned, nums.slice(0, size)),
      false,
      `"${label}" must reject skipping a last unchecked target`,
    );
  }
});
