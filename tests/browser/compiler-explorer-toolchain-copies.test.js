import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSource } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";
import {
  noCc,
  noGpp,
  noJava,
  noAsan,
  runJudge,
} from "./compiler-explorer-toolchain.js";

describe("toolchain harnesses: copies", { concurrency: 4 }, () => {
  // A deep copy whose last node links back to the first copies every value
  // and every random pointer, so only a serializer that refuses a revisited
  // node can tell it from a correct answer. "empty random list" has no node.
  const cyclicCopies = {
    c: candidateSource(
      "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.cyclic.c",
    ),
    cpp: candidateSource(
      "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.cyclic.cpp",
    ),
    java: candidateSource(
      "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.cyclic.java",
    ),
  };

  const cyclicCopyRuns = [
    ["c", noCc],
    ["cpp", noGpp],
    ["java", noJava],
  ];

  for (const [language, skip] of cyclicCopyRuns) {
    it(
      `${language} harness refuses a copied random list that loops back into itself`,
      { skip },
      async () => {
        const spec = judges["copy-list-with-random-pointer"];
        const results = await runJudge(
          language,
          "copy-list-with-random-pointer",
          cyclicCopies[language],
        );
        spec.cases.forEach((testCase, index) => {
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
      },
    );
  }

  // C used to print these two refusals where the answer goes, so the case
  // failed as a wrong answer with no reason. C++ and Java throw them, and C
  // reports them through the same error field. A shallow copy that also
  // loops is refused as a shallow copy, as the other four harnesses refuse
  // it, because the original head comes before any revisit.
  const deepCopy = "Returned list must be a deep copy.";

  const strayRandom =
    "Returned random pointer must stay inside the copied list.";

  const strayCopies = [
    {
      name: "a shallow copy",
      message: deepCopy,
      candidate: `struct Node* snapshotOutline(struct Node* head) { return head; }`,
    },
    {
      name: "a shallow copy that loops",
      message: deepCopy,
      candidate: candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.shallow-loop.c",
      ),
    },
    {
      name: "a full copy whose last node links back into the input",
      message: deepCopy,
      candidate: candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.links-into-input.c",
      ),
    },
    {
      name: "a random pointer into the original",
      message: strayRandom,
      candidate: candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.random-into-input.c",
      ),
    },
  ];

  for (const { name, message, candidate } of strayCopies) {
    it(`c harness reports ${name} as an error`, { skip: noCc }, async () => {
      const spec = judges["copy-list-with-random-pointer"];
      const results = await runJudge(
        "c",
        "copy-list-with-random-pointer",
        candidate,
      );
      spec.cases.forEach((testCase, index) => {
        const result = results[index];
        const nodes = testCase.input[0];
        const strays =
          message === deepCopy
            ? nodes.length > 0
            : nodes.some(([, random]) => random !== null);
        if (!strays) {
          assert.deepEqual(result.actual, testCase.expected, testCase.label);
          return;
        }
        assert.equal(result.actual, null, testCase.label);
        assert.equal(result.error, message, testCase.label);
      });
    });
  }

  // The C harness kept the input's nodes in 10000-entry arrays, written once
  // per node with no bound, and read a returned list only that far. A
  // 10001-node case wrote past the array before the candidate ran, and a
  // correct copy came back one node short. The registries are now sized from
  // the input, as C++ and Java size theirs, and a returned list is read no
  // further than one node past the input it copies, so that a loop or an
  // overlong answer cannot grow it without bound. The short copy fails
  // on any build. A shallow copy of the last node does not: the slot past the
  // array may still hold the node written there, so the overflow shows only
  // under AddressSanitizer, and that case runs under it.
  const longList = Array.from({ length: 10001 }, (_, i) => [
    i,
    i ? i - 1 : null,
  ]);

  const longListCases = [
    { label: "10001 nodes", input: [longList], expected: longList },
  ];

  for (const [name, candidate, check, flags] of [
    [
      "copies a 10001-node random list",
      candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.c",
      ),
      (result) => assert.deepEqual(result.actual, longList),
    ],
    [
      "refuses the last node of a 10001-node random list as a shallow copy",
      candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.last-node.c",
      ),
      (result) => assert.equal(result.error, deepCopy),
      ["-fsanitize=address"],
    ],
  ]) {
    it(`c harness ${name}`, { skip: flags ? noAsan : noCc }, async () => {
      const [result] = await runJudge(
        "c",
        "copy-list-with-random-pointer",
        candidate,
        longListCases,
        flags,
      );
      check(result);
    });
  }

  // With the 10000-node cut gone, a returned list is read no further than
  // one node past its input, since a correct copy has exactly as many nodes
  // as its input. Each node read is compared with every input node, so the
  // bound is what keeps a long answer to a long input from running until the
  // timeout. The judge's cases are too small for that cost to show, so the
  // bound is pinned by what it never reaches: n + 1 fresh nodes in front of
  // an n-node input fill the read exactly, so they are refused on length
  // before the read gets to the input, at any case size, while one more node
  // read would reach it and be refused as a deep copy. A copy with one extra
  // node is read to that one node and refused only because it outgrew the
  // input.
  for (const [name, candidate] of [
    [
      "a 200000-node random list",
      candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.fresh-200000.c",
      ),
    ],
    [
      "n + 1 fresh nodes in front of its input",
      candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.fresh-prefix.c",
      ),
    ],
    [
      "a copy with one node more than its input",
      candidateSource(
        "compiler-explorer-toolchain-copies/copy-list-with-random-pointer.one-node-more.c",
      ),
    ],
  ]) {
    it(`c harness refuses ${name}`, { skip: noCc }, async () => {
      const spec = judges["copy-list-with-random-pointer"];
      const results = await runJudge(
        "c",
        "copy-list-with-random-pointer",
        candidate,
      );
      spec.cases.forEach((testCase, index) => {
        assert.equal(
          results[index].error,
          "Returned list must not have more nodes than the input.",
          testCase.label,
        );
      });
    });
  }
});
