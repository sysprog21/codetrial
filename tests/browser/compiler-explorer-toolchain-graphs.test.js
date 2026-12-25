import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { candidateSource, runCompiled } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";
import { noCc, noGpp } from "./compiler-explorer-toolchain.js";

describe("toolchain harnesses: graphs", { concurrency: 4 }, () => {
  // The list<T> spellings reach C through the same pointer-and-returnSize
  // shape as T[], so a correct solution must print what it returned.
  for (const [id, solution] of [
    [
      "average-of-levels-in-binary-tree",
      candidateSource(
        "compiler-explorer-toolchain-graphs/average-of-levels-in-binary-tree.c",
      ),
    ],
    [
      "spiral-matrix",
      candidateSource("compiler-explorer-toolchain-graphs/spiral-matrix.c"),
    ],
    [
      "binary-tree-right-side-view",
      candidateSource(
        "compiler-explorer-toolchain-graphs/binary-tree-right-side-view.c",
      ),
    ],
    [
      "substring-with-concatenation-of-all-words",
      candidateSource(
        "compiler-explorer-toolchain-graphs/substring-with-concatenation-of-all-words.c",
      ),
    ],
  ]) {
    it(
      `C harness prints the ${judges[id].returnType} that ${id} returns`,
      { skip: noCc },
      async () => {
        const results = await runCompiled("c", judges[id], solution);
        assert.deepEqual(
          results.map((result) => result.actual),
          judges[id].cases.map((testCase) => testCase.expected),
        );
      },
    );
  }

  // A degree-three node distinguishes rotation from simple reversal.
  const cloneGraphSpec = {
    ...judges["clone-graph"],
    cases: [
      ...judges["clone-graph"].cases,
      {
        label: "three-neighbor star",
        input: [[[2, 3, 4], [1], [1], [1]]],
        expected: [[2, 3, 4], [1], [1], [1]],
      },
    ],
  };

  for (const [order, neighborIndex] of [
    ["original neighbor order", "i"],
    ["reversed neighbors", "s->numNeighbors - 1 - i"],
    [
      "reversed neighbors on odd nodes",
      "s->val % 2 ? s->numNeighbors - 1 - i : i",
    ],
    ["rotated neighbors", "(i + 1) % s->numNeighbors"],
  ]) {
    it(
      `C Clone Graph harness accepts numNeighbors with ${order}`,
      { skip: noCc },
      async () => {
        const results = await runCompiled(
          "c",
          cloneGraphSpec,
          `static struct Node* copies[101];
static struct Node* copyNode(struct Node* s) {
    if (!s) return NULL;
    if (copies[s->val]) return copies[s->val];
    struct Node* copy = calloc(1, sizeof(*copy));
    copy->val = s->val;
    copies[s->val] = copy;
    copy->numNeighbors = s->numNeighbors;
    copy->neighbors = calloc(s->numNeighbors + 1, sizeof(*copy->neighbors));
    for (int i = 0; i < s->numNeighbors; i++)
        copy->neighbors[i] = copyNode(s->neighbors[${neighborIndex}]);
    return copy;
}
struct Node* replicateTopology(struct Node* s) {
    memset(copies, 0, sizeof(copies));
    return copyNode(s);
}`,
        );
        assert.deepEqual(
          results.map((result) => result.actual),
          cloneGraphSpec.cases.map((testCase) => testCase.expected),
        );
      },
    );
  }

  it(
    "C Clone Graph harness rejects original nodes",
    { skip: noCc },
    async () => {
      const results = await runCompiled(
        "c",
        cloneGraphSpec,
        "struct Node* replicateTopology(struct Node* s) { return s; }",
      );
      // A refusal is the case's error, not a string the candidate returned:
      // as an actual, a case without an expected value showed it as OUTPUT.
      assert.deepEqual(
        results.map(({ actual, error }) =>
          error === undefined ? { actual } : { error },
        ),
        cloneGraphSpec.cases.map((testCase) =>
          testCase.input[0].length
            ? { error: "Returned graph must be a deep copy." }
            : { actual: [] },
        ),
      );
    },
  );

  // A non-root NULL must be rejected before any adjacency rows are emitted.
  for (const [position, nodeValue] of [
    ["the root node", 1],
    ["a reachable non-root node", 2],
  ]) {
    it(
      `C Clone Graph harness reports a NULL neighbor on ${position}`,
      { skip: noCc },
      async () => {
        const results = await runCompiled(
          "c",
          cloneGraphSpec,
          `static struct Node* copies[101];
static struct Node* copyNode(struct Node* s) {
    if (!s) return NULL;
    if (copies[s->val]) return copies[s->val];
    struct Node* copy = calloc(1, sizeof(*copy));
    copy->val = s->val;
    copies[s->val] = copy;
    copy->numNeighbors = s->numNeighbors;
    copy->neighbors = calloc(s->numNeighbors, sizeof(*copy->neighbors));
    for (int i = 0; i < s->numNeighbors; i++) {
        if (s->val == ${nodeValue} && i == s->numNeighbors - 1) continue;
        copy->neighbors[i] = copyNode(s->neighbors[i]);
    }
    return copy;
}
struct Node* replicateTopology(struct Node* s) {
    memset(copies, 0, sizeof(copies));
    return copyNode(s);
}`,
        );
        assert.deepEqual(
          results.map(({ actual, error }) =>
            error === undefined ? { actual } : { error },
          ),
          cloneGraphSpec.cases.map((testCase) =>
            testCase.input[0][nodeValue - 1]?.length
              ? { error: "Returned graph has a NULL neighbor." }
              : { actual: testCase.expected },
          ),
        );
      },
    );
  }

  for (const [behavior, nullNeighborValue] of [
    ["accepts reordered neighbors", null],
    ["reports a NULL neighbor on the root node", 1],
    ["reports a NULL neighbor on a reachable non-root node", 2],
  ]) {
    it(`C++ Clone Graph harness ${behavior}`, { skip: noGpp }, async () => {
      const results = await runCompiled(
        "cpp",
        cloneGraphSpec,
        `class Solution {
    map<Node*, Node*> copies;
    Node* copyNode(Node* node) {
        if (!node) return nullptr;
        if (copies.count(node)) return copies[node];
        auto* copy = new Node(node->val);
        copies[node] = copy;
        copy->neighbors.resize(node->neighbors.size(), nullptr);
        for (size_t i = 0; i < node->neighbors.size(); i++) {
            if (node->val == ${nullNeighborValue ?? 0} && i + 1 == node->neighbors.size()) continue;
            copy->neighbors[i] = copyNode(node->neighbors[node->neighbors.size() - 1 - i]);
        }
        return copy;
    }
public:
    Node* replicateTopology(Node* node) { return copyNode(node); }
};`,
      );
      assert.equal(results.length, cloneGraphSpec.cases.length);
      cloneGraphSpec.cases.forEach((testCase, index) => {
        const result = results[index];
        if (
          nullNeighborValue !== null &&
          testCase.input[0][nullNeighborValue - 1]?.length
        ) {
          assert.equal(
            result.error,
            "Returned graph has a NULL neighbor.",
            testCase.label,
          );
          assert.equal(result.actual, undefined, testCase.label);
        } else {
          assert.equal(result.error, undefined, testCase.label);
          assert.deepEqual(result.actual, testCase.expected, testCase.label);
        }
      });
    });
  }

  it(
    "C next-pointer tree harness checks every next pointer, up to 6000 nodes",
    { skip: noCc },
    async () => {
      const judge = judges["populating-next-right-pointers-in-each-node-ii"];
      const completeTree = (label, size, value = (n) => n) => {
        const levels = [];
        for (let first = 1; first <= size; first *= 2) {
          const count = Math.min(first * 2, size + 1) - first;
          levels.push(
            Array.from({ length: count }, (_, i) => value(first + i)),
          );
        }
        const input = [Array.from({ length: size }, (_, i) => value(i + 1))];
        return { label, input, expected: levels };
      };
      // 64 nodes fill the harness's first queue exactly, so they never need
      // it to grow, and all of them hold the same value, so only a node's
      // address tells a repeat from a sibling. A candidate case can be as
      // large as the problem's 6000-node limit, past what a fixed 4096-entry
      // queue holds.
      const exactFit = completeTree("exact fit", 64, () => 1);
      const spec = {
        ...judge,
        cases: [...judge.cases, exactFit, completeTree("full-size tree", 6000)],
      };
      // A broken program's result on every case: `outcome` on each tree with
      // a node, `[]` on the empty one, and `fullSize` on the full-size tree,
      // the only case that makes the queue grow.
      const outcomes = (outcome, fullSize = outcome) => [
        ...judge.cases.map((testCase) =>
          testCase.expected.length ? outcome : [],
        ),
        outcome,
        fullSize,
      ];
      // The bottom row's last node can point back to that row's first node
      // instead of NULL, which printing the values alone hides, or take
      // itself as a left child, which passes every next check while the
      // tree never ends.
      const linkRows = (lastNext, lastLeft) => `static struct Node* rows[6000];
struct Node* linkRowNeighbors(struct Node* root) {
    int head = 0, tail = 0;
    if (root) rows[tail++] = root;
    while (head < tail) {
        int end = tail;
        for (int i = head; i < end; i++) {
            rows[i]->next = i + 1 < end ? rows[i + 1] : NULL;
            if (rows[i]->left) rows[tail++] = rows[i]->left;
            if (rows[i]->right) rows[tail++] = rows[i]->right;
        }
        if (tail == end) {
            rows[end - 1]->next = ${lastNext};
            rows[end - 1]->left = ${lastLeft};
        }
        head = end;
    }
    return root;
}`;
      const actuals = async (code, flags = []) =>
        (await runCompiled("c", spec, code, { flags })).map((result) =>
          result.error === undefined ? result.actual : { error: result.error },
        );
      assert.deepEqual(
        await actuals(linkRows("NULL", "NULL")),
        spec.cases.map((testCase) => testCase.expected),
      );
      const mismatch = {
        error: "next pointers do not match the tree level order.",
      };
      assert.deepEqual(
        await actuals(linkRows("rows[head]", "NULL")),
        outcomes(mismatch),
      );
      // Only the root's left child is wrong: its next points back at the
      // root instead of across to its sibling. That is an upper level, a
      // pointer that is not NULL, and in the exact fit a node with the
      // sibling's value, so checking only the last pointer of each level,
      // only whether a pointer is NULL, or only values would all miss it.
      const linkAllRows = linkRows("NULL", "NULL").replace(
        "linkRowNeighbors",
        "linkAllRows",
      );
      const interior = `${linkAllRows}
struct Node* linkRowNeighbors(struct Node* root) {
    linkAllRows(root);
    if (root && root->left && root->right) root->left->next = root;
    return root;
}`;
      assert.deepEqual(
        await actuals(interior),
        spec.cases.map((testCase) =>
          testCase.expected[1]?.length === 2 ? mismatch : testCase.expected,
        ),
      );
      const twice = { error: "Returned tree must not reach a node twice." };
      // The root's right child is its left child again, a repeat inside the
      // level being queued rather than one already walked.
      const sharedChild = `${linkAllRows}
struct Node* linkRowNeighbors(struct Node* root) {
    linkAllRows(root);
    if (root && root->left) root->right = root->left;
    return root;
}`;
      assert.deepEqual(
        await actuals(sharedChild),
        spec.cases.map((testCase) =>
          testCase.expected.length > 1 ? twice : testCase.expected,
        ),
      );
      // Every realloc in the harness is the queue's, so renaming it to one
      // that always fails takes the full-size case down the grow failure,
      // while the exact fit never asks to grow.
      const failingRealloc = `void* failing_realloc(void* ptr, size_t size) {
    (void)ptr;
    (void)size;
    return NULL;
}
`;
      const noMemory = {
        error: "Out of memory while checking next pointers.",
      };
      assert.deepEqual(
        await actuals(failingRealloc + linkRows("NULL", "NULL"), [
          "-Drealloc=failing_realloc",
        ]),
        [
          ...judge.cases.map((testCase) => testCase.expected),
          exactFit.expected,
          noMemory,
        ],
      );
      // A repeated child is refused before the queue would grow for it, so
      // the exact fit reports the repeat rather than the failed grow.
      assert.deepEqual(
        await actuals(failingRealloc + linkRows("NULL", "rows[end - 1]"), [
          "-Drealloc=failing_realloc",
        ]),
        outcomes(twice, noMemory),
      );
      // The bottom row's last node takes the root as its left child, a
      // repeat of a level already walked. These repeats run with growth
      // failing first, so a scan that missed one would report memory at 64
      // nodes instead of growing the queue until the run is killed.
      assert.deepEqual(
        await actuals(failingRealloc + linkRows("NULL", "root"), [
          "-Drealloc=failing_realloc",
        ]),
        outcomes(twice, noMemory),
      );
      // With growth working, the full-size tree finds its repeat as well.
      assert.deepEqual(
        await actuals(linkRows("NULL", "rows[end - 1]")),
        outcomes(twice),
      );
      // The queue grows and then the level ends cannot, so the failure frees
      // the queue at its new address and the old level ends.
      const levelEndsFail = `#undef realloc
void* realloc(void* ptr, size_t size);
void* failing_realloc(void* ptr, size_t size) {
    static int calls;
    return ++calls % 2 ? realloc(ptr, size) : NULL;
}
`;
      assert.deepEqual(
        await actuals(levelEndsFail + linkRows("NULL", "NULL"), [
          "-Drealloc=failing_realloc",
        ]),
        [
          ...judge.cases.map((testCase) => testCase.expected),
          exactFit.expected,
          noMemory,
        ],
      );
      // In this problem only json_next_tree calls malloc (nextTree uses
      // calloc), twice per non-empty case: the queue, then the level ends.
      // Failing every odd call loses only the queue and every even call
      // only the level ends, and each loss must be reported by itself; an
      // empty tree never allocates.
      for (const lost of [1, 0]) {
        const failingMalloc = `#undef malloc
void* malloc(size_t size);
void* failing_malloc(size_t size) {
    static int calls;
    return ++calls % 2 == ${lost} ? NULL : malloc(size);
}
`;
        assert.deepEqual(
          await actuals(failingMalloc + linkRows("NULL", "NULL"), [
            "-Dmalloc=failing_malloc",
          ]),
          outcomes(noMemory),
        );
      }
    },
  );
});
