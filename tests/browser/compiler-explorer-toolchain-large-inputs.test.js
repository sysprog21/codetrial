import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSource } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";
import { noCc, noAsan, runJudge } from "./compiler-explorer-toolchain.js";

describe("toolchain harnesses: large inputs", { concurrency: 4 }, () => {
  // The graph registry had the same 10000-entry bound. Returning the input's
  // last node must be refused as a shallow copy, which the harness can say
  // only if that node was recorded, and only the sanitizer is sure to see the
  // write that recorded it past the array (a write one slot past a global
  // array can go unseen without it).
  it(
    "c harness refuses the last node of a 10001-node graph as a shallow copy",
    { skip: noAsan },
    async () => {
      const ring = Array.from({ length: 10001 }, (_, i) => [
        ((i + 1) % 10001) + 1,
        ((i + 10000) % 10001) + 1,
      ]);
      const [result] = await runJudge(
        "c",
        "clone-graph",
        `struct Node* replicateTopology(struct Node* node) {
    return node ? node->neighbors[1] : NULL;
}`,
        [{ label: "10001 nodes", input: [ring], expected: ring }],
        // The generated main declares one stack array per adjacency row, and
        // instrumenting 10001 of them for use-after-scope takes over a
        // minute to build under gcc; the build is clean with the check on,
        // and the overflow this test guards is in a global or heap array.
        ["-fsanitize=address", "-fno-sanitize-address-use-after-scope"],
      );
      assert.equal(result.error, "Returned graph must be a deep copy.");
    },
  );

  // n nodes take 2n + 1 queue slots. The C queue and the visited set sized
  // with it start at 64 slots and double from there, so a 2048-node chain
  // outgrows them several times, and a chain linked back to its root or one
  // whose last node is also the root's left child repeats a node only after
  // that growth. The walk stops past 100000 nodes, the largest tree the bank
  // allows (the subtree lowest-common-ancestor-of-a-binary-tree returns), and
  // the 100000-node chain pins that bound from below inside a timeout that a
  // scan of every dequeued node would overrun. The chain replaces the tree on
  // every case with a root, and the empty case returns nothing to replace.
  for (const [nodes, link, shape] of [
    [2048, "", "chain"],
    [100000, "", "chain"],
    [100001, "", "chain"],
    [2048, "last->right = root;", "chain linked back to its root"],
    [
      2048,
      "root->left = last;",
      "chain whose last node is also the root's left child",
    ],
  ]) {
    const refusal = link
      ? /Returned tree must not reach a node twice\./
      : nodes > 100000
        ? /Returned tree must not have more than 100000 nodes\./
        : null;
    it(
      `c harness ${refusal ? "refuses" : "prints"} a returned ${nodes}-node ${shape}`,
      { skip: noCc },
      async () => {
        const judge = judges["flatten-binary-tree-to-linked-list"];
        const results = await runJudge(
          "c",
          "flatten-binary-tree-to-linked-list",
          `void linearizeMenu(struct TreeNode* root) {
    if (!root) return;
    struct TreeNode* last = root;
    root->left = NULL;
    for (int i = 1; i < ${nodes}; i++) {
        last->right = calloc(1, sizeof(struct TreeNode));
        last = last->right;
    }
    ${link}
}`,
        );
        assert.equal(results.length, judge.cases.length);
        judge.cases.forEach((testCase, index) => {
          const result = results[index];
          if (testCase.input[0].length === 0)
            assert.deepEqual(result.actual, [], testCase.label);
          else if (refusal)
            assert.match(result.error ?? "", refusal, testCase.label);
          else
            assert.equal(
              result.actual?.filter((value) => value !== null).length,
              nodes,
              testCase.label,
            );
        });
      },
    );
  }

  // The C harness finds p and q by value with its own walk over the input
  // tree. Its queue held 4096 nodes on the stack, and a complete tree puts
  // every node in it, so a larger input wrote past the end before the
  // solution ran. The bank allows 100000 nodes here. Where cc has
  // AddressSanitizer the harness is built with it, since a queue that grows
  // one slot too late writes past its heap block without crashing a plain
  // build. The solution refuses a missing node, so a walk that stops short
  // fails too.
  for (const nodes of [5000, 100000]) {
    it(
      `c harness finds a node by value in a ${nodes}-node input tree`,
      { skip: noCc },
      async () => {
        const id = "lowest-common-ancestor-of-a-binary-tree";
        const leaf = nodes - 1;
        const parent = (leaf - 1) >> 1;
        const results = await runJudge(
          "c",
          id,
          candidateSource(
            "compiler-explorer-toolchain-large-inputs/lowest-common-ancestor-of-a-binary-tree.c",
          ),
          [
            {
              input: [
                Array.from({ length: nodes }, (_, value) => value),
                leaf,
                parent,
              ],
            },
          ],
          noAsan ? [] : ["-fsanitize=address"],
        );
        // The answer is two nodes. Only three values are compared, since a
        // wrong answer can be the whole tree, and the assertion's diff of
        // 100000 values takes more memory than a runner has.
        assert.deepEqual(
          results.map((result) => result.actual?.slice(0, 3)),
          [[parent, leaf]],
        );
      },
    );
  }
});
