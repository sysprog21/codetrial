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
  for (const [title, skip, language, id, candidate] of [
    [
      "C Merge k Sorted Lists harness can produce passing Compiler Explorer JSON",
      noCc,
      "c",
      "merge-k-sorted-lists",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/merge-k-sorted-lists.c",
      ),
    ],
    [
      "C Construct Quad Tree harness can produce passing Compiler Explorer JSON",
      noCc,
      "c",
      "construct-quad-tree",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/construct-quad-tree.c",
      ),
    ],
    [
      "C++ BidLedger class harness can produce passing Compiler Explorer JSON",
      noGpp,
      "cpp",
      "min-stack",
      candidateSource("compiler-explorer-toolchain-class-judges/min-stack.cpp"),
    ],
    [
      "Java OrderedCursor class harness can produce passing Compiler Explorer JSON",
      noJava,
      "java",
      "binary-search-tree-iterator",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/binary-search-tree-iterator.java",
      ),
    ],
    [
      "C++ Construct Quad Tree harness can produce passing Compiler Explorer JSON",
      noGpp,
      "cpp",
      "construct-quad-tree",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/construct-quad-tree.cpp",
      ),
    ],
    [
      "C++ ThumbnailStore class harness supports standard list-based solutions",
      noGpp,
      "cpp",
      "lru-cache",
      candidateSource("compiler-explorer-toolchain-class-judges/lru-cache.cpp"),
    ],
    [
      "C++ EventQueue original class judge runs end to end",
      noGpp,
      "cpp",
      "fixed-capacity-ring-buffer",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/fixed-capacity-ring-buffer.cpp",
      ),
    ],
  ])
    it(title, { skip }, async () => {
      const results = await runJudge(language, id, candidate);
      assert.deepEqual(
        results.map((result) => result.actual),
        judges[id].cases.map((testCase) => testCase.expected),
      );
    });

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
});
