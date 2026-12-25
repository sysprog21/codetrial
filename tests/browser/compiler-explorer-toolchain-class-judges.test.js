import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSource, runCompiled } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";
import {
  noCc,
  noGpp,
  noJava,
  runJudge,
  noDevFull,
  cppStatusOnFullStdout,
} from "./compiler-explorer-toolchain.js";

describe("toolchain harnesses: class judges", { concurrency: 4 }, () => {
  it(
    "C Merge k Sorted Lists harness can produce passing Compiler Explorer JSON",
    { skip: noCc },
    async () => {
      const results = await runCompiled(
        "c",
        judges["merge-k-sorted-lists"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/merge-k-sorted-lists.c",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["merge-k-sorted-lists"].cases.map(
          (testCase) => testCase.expected,
        ),
      );
    },
  );

  it(
    "C Construct Quad Tree harness can produce passing Compiler Explorer JSON",
    { skip: noCc },
    async () => {
      const results = await runCompiled(
        "c",
        judges["construct-quad-tree"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/construct-quad-tree.c",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["construct-quad-tree"].cases.map(
          (testCase) => testCase.expected,
        ),
      );
    },
  );

  it(
    "C++ BidLedger class harness can produce passing Compiler Explorer JSON",
    { skip: noGpp },
    async () => {
      const results = await runCompiled(
        "cpp",
        judges["min-stack"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/min-stack.cpp",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["min-stack"].cases.map((testCase) => testCase.expected),
      );
    },
  );

  const minStack = candidateSource(
    "compiler-explorer-toolchain-class-judges/min-stack.cpp",
  );
  for (const [when, candidate] of [
    [
      "after the constructor prints with std::wcout",
      minStack.replace(
        "BidLedger() {}",
        'BidLedger() { wcout << L"init\\n"; }',
      ),
    ],
    [
      "when the answer defines jsonFragments",
      `string jsonFragments(const vector<string>&) { return "[]"; }
${minStack}`,
    ],
  ]) {
    it(`C++ class harness keeps results ${when}`, { skip: noGpp }, async () => {
      assert.notEqual(candidate, minStack, "answer to change");
      const results = await runJudge("cpp", "min-stack", candidate);
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["min-stack"].cases.map((testCase) => testCase.expected),
      );
    });
  }

  it(
    "C++ class harness fails the run when the JSON cannot be written",
    { skip: noGpp || noDevFull },
    async () =>
      assert.equal(await cppStatusOnFullStdout("min-stack", minStack), 1),
  );

  it(
    "Java OrderedCursor class harness can produce passing Compiler Explorer JSON",
    { skip: noJava },
    async () => {
      const results = await runCompiled(
        "java",
        judges["binary-search-tree-iterator"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/binary-search-tree-iterator.java",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["binary-search-tree-iterator"].cases.map(
          (testCase) => testCase.expected,
        ),
      );
    },
  );

  // 2147483648 is a valid double but too large for an int, and javac refuses
  // it as an int literal even when the variable it initializes is a double.
  it(
    "Java harness passes a whole-number double past the int range",
    { skip: noJava },
    async () => {
      const spec = judges["powx-n"];
      const results = await runCompiled(
        "java",
        {
          ...spec,
          cases: [{ label: "Your case 1", input: [2147483648, 1] }],
        },
        `class Solution {
    public double ${spec.entry}(double x, int n) { return x; }
}`,
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        [2147483648],
      );
    },
  );

  it(
    "C++ Construct Quad Tree harness can produce passing Compiler Explorer JSON",
    { skip: noGpp },
    async () => {
      const results = await runCompiled(
        "cpp",
        judges["construct-quad-tree"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/construct-quad-tree.cpp",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["construct-quad-tree"].cases.map(
          (testCase) => testCase.expected,
        ),
      );
    },
  );

  it(
    "C++ ThumbnailStore class harness supports standard list-based solutions",
    { skip: noGpp },
    async () => {
      const results = await runCompiled(
        "cpp",
        judges["lru-cache"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/lru-cache.cpp",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["lru-cache"].cases.map((testCase) => testCase.expected),
      );
    },
  );

  it(
    "C++ EventQueue original class judge runs end to end",
    { skip: noGpp },
    async () => {
      const results = await runCompiled(
        "cpp",
        judges["fixed-capacity-ring-buffer"],
        candidateSource(
          "compiler-explorer-toolchain-class-judges/fixed-capacity-ring-buffer.cpp",
        ),
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        judges["fixed-capacity-ring-buffer"].cases.map(
          (testCase) => testCase.expected,
        ),
      );
    },
  );
});
