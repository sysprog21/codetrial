import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSolves,
  pinnedCase,
  rejectingLabels,
  typedInWorker,
} from "./compiler-explorer-fixture.js";

const problem = "find-the-index-of-the-first-occurrence-in-a-string";
const last = "match at the last possible offset";
const inclusive = "<= image.length - signature.length";

// The early return handles whole images without testing the loop bound.
const search = (bound, first = 0) =>
  typedInWorker(
    problem,
    "image, signature",
    `if (image === signature) return 0;
     for (let i = 0; i ${bound}; ++i) {
       let j = ${first};
       while (j < signature.length && image[i + j] === signature[j]) ++j;
       if (j === signature.length) return i;
     }
     return -1;`,
    "number",
  );

test("Firmware Signature Scan checks the last possible offset", () => {
  const exclusive = search("< image.length - signature.length");
  assert.deepEqual(rejectingLabels(problem, exclusive), [last]);
  assertSolves(
    problem,
    search(inclusive),
    (label) => `inclusive bound: ${label}`,
  );
});

test("Firmware Signature Scan checks the first letter of each window", () => {
  assert.deepEqual(rejectingLabels(problem, search(inclusive, 1)), [last]);
});

test("Firmware Signature Scan can match beyond the signature length", () => {
  const shortScan = search("<= signature.length");
  assert.deepEqual(rejectingLabels(problem, shortScan), [last]);
});

test("Firmware Signature Scan rejects a longer signature", () => {
  const row = pinnedCase(problem, "signature longer than image");
  const [image, signature] = row.input;
  assert.ok(signature.length > image.length);
  assert.equal(row.expected, -1);
});
