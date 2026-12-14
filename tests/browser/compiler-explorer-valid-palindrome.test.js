import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

test("valid-palindrome checks ASCII endpoint filtering and folding", () => {
  const problem = "valid-palindrome";
  const lowerEnd = "last lowercase ASCII letter and digit";
  const mixedEnd = "mixed-case ASCII endpoint palindrome";
  const punctuation = "punctuation between Z and a";
  const isPalindrome = (text) => text === [...text].reverse().join("");
  const palindromeWith = (discard) => (text) =>
    isPalindrome(text.toLowerCase().replace(discard, ""));
  const filterThenLower = (discard) => (text) =>
    isPalindrome(text.replace(discard, "").toLowerCase());
  const foldToY = (text) =>
    isPalindrome(
      text
        .replace(/[A-Y]/g, (letter) => letter.toLowerCase())
        .replace(/[^A-Za-z0-9]/g, ""),
    );

  for (const [description, solve, labels] of [
    ["drops a", palindromeWith(/[^b-z0-9]/g), ["letters mismatch"]],
    ["drops 0", palindromeWith(/[^a-z1-9]/g), ["digits count"]],
    [
      "drops A before lowercasing",
      filterThenLower(/[^B-Za-z0-9]/g),
      ["punctuation and case"],
    ],
    ["drops z", palindromeWith(/[^a-y0-9]/g), [lowerEnd]],
    ["drops 9", palindromeWith(/[^a-z0-8]/g), [lowerEnd]],
    [
      "drops Z before lowercasing",
      filterThenLower(/[^A-Ya-z0-9]/g),
      [mixedEnd],
    ],
    ["lowercases only A through Y", foldToY, [mixedEnd]],
    ["keeps punctuation in A-z", filterThenLower(/[^A-z0-9]/g), [punctuation]],
    ["keeps underscore", palindromeWith(/\W/g), [punctuation]],
  ]) {
    assert.deepEqual(rejectingLabels(problem, solve), labels, description);
  }

  assertSolves(
    problem,
    palindromeWith(/[^a-z0-9]/g),
    (caseLabel) => `the complete ASCII filter must pass "${caseLabel}"`,
  );
});
