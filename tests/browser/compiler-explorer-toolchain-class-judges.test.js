import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateHarness,
  parseCompilerResults,
} from "../../web/compiler-explorer.js";
import { candidateSource } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";
import {
  run,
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
      const dir = mkdtempSync(join(tmpdir(), "codetrial-c-"));
      try {
        const source = join(dir, "mergek.c");
        const binary = join(dir, "mergek");
        writeFileSync(
          source,
          generateHarness(
            "c",
            judges["merge-k-sorted-lists"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/merge-k-sorted-lists.c",
            ),
          ),
        );
        await run("cc", ["-std=c17", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["merge-k-sorted-lists"].cases.map(
            (testCase) => testCase.expected,
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C Construct Quad Tree harness can produce passing Compiler Explorer JSON",
    { skip: noCc },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-c-quad-"));
      try {
        const source = join(dir, "quad.c");
        const binary = join(dir, "quad");
        writeFileSync(
          source,
          generateHarness(
            "c",
            judges["construct-quad-tree"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/construct-quad-tree.c",
            ),
          ),
        );
        await run("cc", ["-std=c17", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["construct-quad-tree"].cases.map(
            (testCase) => testCase.expected,
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C++ BidLedger class harness can produce passing Compiler Explorer JSON",
    { skip: noGpp },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-cpp-class-"));
      try {
        const source = join(dir, "minstack.cpp");
        const binary = join(dir, "minstack");
        writeFileSync(
          source,
          generateHarness(
            "cpp",
            judges["min-stack"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/min-stack.cpp",
            ),
          ),
        );
        await run("g++", ["-std=c++20", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["min-stack"].cases.map((testCase) => testCase.expected),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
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
      const dir = mkdtempSync(join(tmpdir(), "codetrial-java-class-"));
      try {
        const source = join(dir, "Main.java");
        writeFileSync(
          source,
          generateHarness(
            "java",
            judges["binary-search-tree-iterator"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/binary-search-tree-iterator.java",
            ),
          ),
        );
        await run("javac", [source]);
        assert.deepEqual(
          parseCompilerResults(
            (await run("java", ["-cp", dir, "Main"], { encoding: "utf8" }))
              .stdout,
          ).results.map((result) => result.actual),
          judges["binary-search-tree-iterator"].cases.map(
            (testCase) => testCase.expected,
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // 2147483648 is a valid double but too large for an int, and javac refuses
  // it as an int literal even when the variable it initializes is a double.
  it(
    "Java harness passes a whole-number double past the int range",
    { skip: noJava },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-java-double-"));
      try {
        const source = join(dir, "Main.java");
        const spec = judges["powx-n"];
        writeFileSync(
          source,
          generateHarness(
            "java",
            {
              ...spec,
              cases: [{ label: "Your case 1", input: [2147483648, 1] }],
            },
            `class Solution {
    public double ${spec.entry}(double x, int n) { return x; }
}`,
          ),
        );
        await run("javac", [source]);
        assert.deepEqual(
          parseCompilerResults(
            (await run("java", ["-cp", dir, "Main"], { encoding: "utf8" }))
              .stdout,
          ).results.map((result) => result.actual),
          [2147483648],
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C++ Construct Quad Tree harness can produce passing Compiler Explorer JSON",
    { skip: noGpp },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-cpp-quad-"));
      try {
        const source = join(dir, "quad.cpp");
        const binary = join(dir, "quad");
        writeFileSync(
          source,
          generateHarness(
            "cpp",
            judges["construct-quad-tree"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/construct-quad-tree.cpp",
            ),
          ),
        );
        await run("g++", ["-std=c++20", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["construct-quad-tree"].cases.map(
            (testCase) => testCase.expected,
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C++ ThumbnailStore class harness supports standard list-based solutions",
    { skip: noGpp },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-cpp-lru-"));
      try {
        const source = join(dir, "lru.cpp");
        const binary = join(dir, "lru");
        writeFileSync(
          source,
          generateHarness(
            "cpp",
            judges["lru-cache"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/lru-cache.cpp",
            ),
          ),
        );
        await run("g++", ["-std=c++20", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["lru-cache"].cases.map((testCase) => testCase.expected),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C++ EventQueue original class judge runs end to end",
    { skip: noGpp },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-cpp-event-queue-"));
      try {
        const source = join(dir, "event-queue.cpp");
        const binary = join(dir, "event-queue");
        writeFileSync(
          source,
          generateHarness(
            "cpp",
            judges["fixed-capacity-ring-buffer"],
            candidateSource(
              "compiler-explorer-toolchain-class-judges/fixed-capacity-ring-buffer.cpp",
            ),
          ),
        );
        await run("g++", ["-std=c++20", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          judges["fixed-capacity-ring-buffer"].cases.map(
            (testCase) => testCase.expected,
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
