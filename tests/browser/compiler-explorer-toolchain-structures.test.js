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
} from "./compiler-explorer-toolchain.js";

describe("toolchain harnesses: structures", { concurrency: 4 }, () => {
  // A Java solution returns null for an empty list or tree, and the harness
  // holds the result as an Object, so only the judge's output type can say
  // that null is an empty list rather than a missing answer. Both judges
  // carry a case whose expected answer is [].
  for (const [id, solution] of [
    [
      "rotate-list",
      candidateSource(
        "compiler-explorer-toolchain-structures/rotate-list.java",
      ),
    ],
    [
      "invert-binary-tree",
      candidateSource(
        "compiler-explorer-toolchain-structures/invert-binary-tree.java",
      ),
    ],
  ]) {
    it(
      `Java ${id} harness reports an empty result as []`,
      { skip: noJava },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "codetrial-java-empty-"));
        try {
          const source = join(dir, "Main.java");
          writeFileSync(source, generateHarness("java", judges[id], solution));
          await run("javac", [source]);
          assert.deepEqual(
            parseCompilerResults(
              (await run("java", ["-cp", dir, "Main"], { encoding: "utf8" }))
                .stdout,
            ).results.map((result) => result.actual),
            judges[id].cases.map((testCase) => testCase.expected),
          );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }

  // A merge that links its last node back to the head returns the right values
  // in the right order, so only a serializer that refuses a revisited node can
  // tell it from a correct answer. "both empty" returns no node to link back.
  const cyclicMerges = {
    c: candidateSource(
      "compiler-explorer-toolchain-structures/merge-two-sorted-lists.cyclic.c",
    ),
    cpp: candidateSource(
      "compiler-explorer-toolchain-structures/merge-two-sorted-lists.cyclic.cpp",
    ),
    java: candidateSource(
      "compiler-explorer-toolchain-structures/merge-two-sorted-lists.cyclic.java",
    ),
  };

  const cyclicMergeRuns = {
    c: { skip: noCc, file: "merge.c" },
    cpp: { skip: noGpp, file: "merge.cpp" },
    java: { skip: noJava, file: "Main.java" },
  };

  for (const [language, { skip, file }] of Object.entries(cyclicMergeRuns)) {
    it(
      `${language} harness refuses a returned list that loops back into itself`,
      { skip },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), `codetrial-${language}-cycle-`));
        try {
          const source = join(dir, file);
          const binary = join(dir, "merge");
          writeFileSync(
            source,
            generateHarness(
              language,
              judges["merge-two-sorted-lists"],
              cyclicMerges[language],
            ),
          );
          let command = binary;
          let args = [];
          if (language === "c")
            await run("cc", ["-std=c17", source, "-o", binary]);
          if (language === "cpp")
            await run("g++", ["-std=c++20", source, "-o", binary]);
          if (language === "java") {
            await run("javac", [source]);
            command = "java";
            args = ["-cp", dir, "Main"];
          }
          const { results } = parseCompilerResults(
            (await run(command, args, { encoding: "utf8", timeout: 30000 }))
              .stdout,
          );
          judges["merge-two-sorted-lists"].cases.forEach((testCase, index) => {
            const result = results[index];
            if (testCase.expected.length === 0) {
              assert.deepEqual(result.actual, [], testCase.label);
              return;
            }
            assert.match(
              result.error ?? "",
              /Returned list must not reach a node twice\./,
              testCase.label,
            );
          });
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }

  const flattenLanguages = [
    ["c", noCc],
    ["cpp", noGpp],
    ["java", noJava],
  ];

  const addBits = {
    c: candidateSource("compiler-explorer-toolchain-structures/add-binary.c"),
    cpp: candidateSource(
      "compiler-explorer-toolchain-structures/add-binary.cpp",
    ),
    java: candidateSource(
      "compiler-explorer-toolchain-structures/add-binary.java",
    ),
  };

  for (const [language, skip] of flattenLanguages) {
    it(
      `${language} harness preserves exact add-binary sums beyond 64 bits`,
      { skip },
      async () => {
        const { cases } = judges["add-binary"];
        assert.ok(cases.some(({ expected }) => expected.length > 64));
        const results = await runJudge(
          language,
          "add-binary",
          addBits[language],
        );
        assert.equal(results.length, cases.length);
        cases.forEach(({ label, expected }, index) => {
          assert.equal(results[index].error, undefined, label);
          assert.equal(results[index].actual, expected, label);
        });
      },
    );
  }

  // The empty block list reaches a compiled harness as a matrix with no rows,
  // which the JavaScript model in the insert-interval test never builds or
  // prints. A correct solution in each language must return the new block
  // there, and every other case unchanged.
  const insertBlock = {
    c: candidateSource(
      "compiler-explorer-toolchain-structures/insert-interval.c",
    ),
    cpp: candidateSource(
      "compiler-explorer-toolchain-structures/insert-interval.cpp",
    ),
    java: candidateSource(
      "compiler-explorer-toolchain-structures/insert-interval.java",
    ),
  };

  for (const [language, skip] of flattenLanguages) {
    it(
      `${language} harness passes a correct insert-interval solution, no existing blocks included`,
      { skip },
      async () => {
        const { cases } = judges["insert-interval"];
        assert.ok(
          cases.some(({ label }) => label === "no existing blocks"),
          'the built-in cases must keep "no existing blocks"',
        );
        const results = await runJudge(
          language,
          "insert-interval",
          insertBlock[language],
        );
        assert.equal(results.length, cases.length);
        cases.forEach(({ label, expected }, index) => {
          assert.equal(results[index].error, undefined, label);
          assert.deepEqual(results[index].actual, expected, label);
        });
      },
    );
  }

  // A Morris-style flatten that leaves its last thread in place links the
  // chain back to the root. The serializer used to follow that link forever,
  // so the run timed out or was killed and no case reported anything. The
  // single-node and empty cases have no thread to leave, so they still pass.
  const cyclicFlatten = {
    c: candidateSource(
      "compiler-explorer-toolchain-structures/flatten-binary-tree-to-linked-list.cyclic.c",
    ),
    cpp: candidateSource(
      "compiler-explorer-toolchain-structures/flatten-binary-tree-to-linked-list.cyclic.cpp",
    ),
    java: candidateSource(
      "compiler-explorer-toolchain-structures/flatten-binary-tree-to-linked-list.cyclic.java",
    ),
  };

  for (const [language, skip] of flattenLanguages) {
    it(
      `${language} harness refuses a returned tree that reaches a node twice`,
      { skip },
      async () => {
        const judge = judges["flatten-binary-tree-to-linked-list"];
        const results = await runJudge(
          language,
          "flatten-binary-tree-to-linked-list",
          cyclicFlatten[language],
        );
        assert.equal(results.length, judge.cases.length);
        judge.cases.forEach((testCase, index) => {
          const result = results[index];
          if (testCase.input[0].length > 1)
            assert.match(
              result.error ?? "",
              /Returned tree must not reach a node twice\./,
              testCase.label,
            );
          else
            assert.deepEqual(result.actual, testCase.expected, testCase.label);
        });
      },
    );
  }

  // A child on both sides of the root is a second parent rather than a cycle,
  // so a check that only watched the path back to the root would print it.
  // The same shape built from two distinct nodes holding the root's value must
  // still print, which keeps the check keyed on the node rather than on val.
  // Every case with a root gets the shape, and the empty case stays empty.
  const twinChildren = {
    c: (shared) => `void linearizeMenu(struct TreeNode* root) {
    if (!root) return;
    root->left = calloc(1, sizeof(struct TreeNode));
    root->left->val = root->val;
    root->right = ${shared ? "root->left" : "calloc(1, sizeof(struct TreeNode))"};
    root->right->val = root->val;
}`,
    cpp: (shared) => `class Solution {
public:
    void linearizeMenu(TreeNode* root) {
        if (!root) return;
        root->left = new TreeNode(root->val);
        root->right = ${shared ? "root->left" : "new TreeNode(root->val)"};
    }
};`,
    java: (shared) => `class Solution {
    public void linearizeMenu(TreeNode root) {
        if (root == null) return;
        root.left = new TreeNode(root.val);
        root.right = ${shared ? "root.left" : "new TreeNode(root.val)"};
    }
}`,
  };

  for (const [language, skip] of flattenLanguages) {
    for (const shared of [true, false]) {
      it(
        shared
          ? `${language} harness refuses a returned tree whose two children are one node`
          : `${language} harness prints a returned tree whose two children only share a value`,
        { skip },
        async () => {
          const judge = judges["flatten-binary-tree-to-linked-list"];
          const results = await runJudge(
            language,
            "flatten-binary-tree-to-linked-list",
            twinChildren[language](shared),
          );
          assert.equal(results.length, judge.cases.length);
          judge.cases.forEach((testCase, index) => {
            const result = results[index];
            const [value] = testCase.input[0];
            if (value === undefined)
              assert.deepEqual(result.actual, [], testCase.label);
            else if (shared)
              assert.match(
                result.error ?? "",
                /Returned tree must not reach a node twice\./,
                testCase.label,
              );
            else
              assert.deepEqual(
                result.actual,
                [value, value, value],
                testCase.label,
              );
          });
        },
      );
    }
  }
});
