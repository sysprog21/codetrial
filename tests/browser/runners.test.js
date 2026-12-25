// Both language runners build a Worker from a blob, and the two sources look
// identical at the call site: `new Blob([something])`. A search-and-replace
// across this file pointed the Python worker at the JavaScript runner's source,
// which boots a worker that never answers, so every Python run would have died
// on the "runtime did not start in time" timeout with nothing naming the cause.
//
// Nothing caught it. These files run in plain node with no DOM and no Worker,
// so no test here executes a runner; this one reads the source text instead,
// which is the same tripwire `meet-tab-audio.test.js` uses for `getUserMedia`.

import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext, runInNewContext } from "node:vm";
import {
  assertVoidTable,
  failFetchWith,
  finalVoidJudge,
  functionBody,
  operationsOf,
  read,
  SENTINEL,
  jsWorkerSource,
  runJsWorker,
  runnerSpec,
  stubGlobal,
} from "./source.js";
import { checkAnswer, testPayload } from "../../web/lib.js";
import {
  parseCandidateCase,
  refusedSavedCharacter,
  runBrowserTests,
  withOutputCapture,
} from "../../web/runners.js";
import { ORIGINAL_TREE_NODE_ERROR } from "../../web/compiler-explorer.js";

const runners = read("web/runners.js");

/// One call of the entry, for a test about what a single log shows.
const countOnce = {
  kind: "function",
  entry: "count",
  cases: [{ input: [1] }],
};

test("browser execution stamps the original-node contract before posting to a worker", async (t) => {
  t.mock.method(URL, "createObjectURL", () => "blob:test");
  t.mock.method(URL, "revokeObjectURL", () => {});
  const posted = [];
  stubGlobal(
    t,
    "Worker",
    class {
      postMessage(payload) {
        posted.push(payload.spec);
        queueMicrotask(() => this.onmessage({ data: { results: [] } }));
      }
      terminate() {}
    },
  );
  const ancestor = JSON.parse(read("web/judges/shared-approver-lookup.json"));
  const allocated = { ...ancestor, argTypes: ["binaryTree"] };
  for (const spec of [ancestor, allocated]) {
    await runBrowserTests("contract", "candidate", "javascript", {
      taskJudge: spec,
    });
  }
  assert.equal(posted[0].originalTreeNodeError, ORIGINAL_TREE_NODE_ERROR);
  assert.equal(posted[1].originalTreeNodeError, null);
  assert.equal(ancestor.originalTreeNodeError, undefined);
});

test("a malformed candidate case is refused", () => {
  const spec = {
    kind: "function",
    paramNames: ["count"],
    paramTypes: ["integer"],
  };
  assert.throws(
    () => parseCandidateCase(spec, "{ nope"),
    /JSON argument array/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[1.5]"),
    /Parameter 1 \(count\) must match integer/,
  );
});

test("a candidate integer outside the 32-bit range is refused", () => {
  const spec = {
    kind: "function",
    paramNames: [
      "count",
      "nums",
      "grid",
      "rows",
      "head",
      "lists",
      "root",
      "next",
      "random",
    ],
    paramTypes: [
      "integer",
      "integer[]",
      "integer[][]",
      "list<list<integer>>",
      "ListNode",
      "ListNode[]",
      "TreeNode",
      "Node",
      "Node",
    ],
    argTypes: [
      null,
      null,
      null,
      null,
      "linkedList",
      "linkedListArray",
      "binaryTree",
      "nextTree",
      "randomList",
    ],
  };
  const place = (value) => [
    value,
    [value],
    [[value]],
    [[value]],
    [value],
    [[value]],
    [value],
    [value],
    [[value, null]],
  ];
  for (const bound of [2147483647, -2147483648]) {
    const input = place(bound);
    assert.deepEqual(parseCandidateCase(spec, JSON.stringify(input)), input);
  }
  for (const outside of [2147483648, -2147483649]) {
    for (const [index, name] of spec.paramNames.entries()) {
      const input = place(0);
      input[index] = place(outside)[index];
      assert.throws(
        () => parseCandidateCase(spec, JSON.stringify(input)),
        new RegExp(
          `Parameter ${index + 1} \\(${name}\\) holds an integer outside -2147483648 to 2147483647\\.`,
        ),
      );
    }
  }
  const queue = {
    kind: "class",
    className: "EventQueue",
    cases: [
      {
        input: [
          ["EventQueue", "push"],
          [[2], [7]],
        ],
      },
    ],
  };
  const cursor = {
    kind: "class",
    className: "OrderedCursor",
    constructorArgTypes: ["binaryTree"],
    cases: [
      {
        input: [
          ["OrderedCursor", "next"],
          [[[7]], []],
        ],
      },
    ],
  };
  for (const [judge, operation, input] of [
    [
      queue,
      "push",
      (value) => [
        ["EventQueue", "push"],
        [[2], [value]],
      ],
    ],
    [
      queue,
      "EventQueue",
      (value) => [
        ["EventQueue", "push"],
        [[value], [7]],
      ],
    ],
    [cursor, "OrderedCursor", (value) => [["OrderedCursor"], [[[value]]]]],
  ]) {
    for (const bound of [2147483647, -2147483648]) {
      assert.deepEqual(
        parseCandidateCase(judge, JSON.stringify(input(bound))),
        input(bound),
      );
    }
    for (const outside of [2147483648, -2147483649]) {
      assert.throws(
        () => parseCandidateCase(judge, JSON.stringify(input(outside))),
        new RegExp(
          `Arguments for operation ${operation} hold an integer outside -2147483648 to 2147483647\\.`,
        ),
      );
    }
  }
  // The range is named only when it is the one fault: a number given for a
  // string, or a string for an integer, is still a type mismatch.
  assert.throws(
    () => parseCandidateCase(queue, '[["EventQueue", "push"], [[2], ["x"]]]'),
    /Arguments for operation push do not match its parameter types\./,
  );
  assert.throws(
    () =>
      parseCandidateCase(
        { kind: "function", paramNames: ["s"], paramTypes: ["string"] },
        "[3000000000]",
      ),
    /Parameter 1 \(s\) must match string\./,
  );
});

test("a cycle position, node reference and graph neighbor keep their checks", () => {
  const spec = {
    kind: "function",
    paramNames: ["head", "pos", "root", "node", "graph"],
    paramTypes: ["ListNode", "integer", "TreeNode", "TreeNode", "Node"],
    argTypes: [
      "linkedList",
      "cyclePos",
      "binaryTree",
      "treeNodeValue",
      "graphNode",
    ],
    cyclePosParam: 1,
    nodeRefRootParam: 2,
  };
  for (const [input, refusal] of [
    [
      [[1], 2147483648, [1], 1, [[]]],
      /Parameter 2 must name a list position or -1\./,
    ],
    [
      [[1], -1, [1], 2147483648, [[]]],
      /Parameter 4 must name a value in the tree\./,
    ],
    // Membership bounds a node reference only because the tree's own values
    // are bounded now: before, both this tree and the reference into it passed.
    [
      [[1], -1, [2147483648], 2147483648, [[]]],
      /Parameter 3 \(root\) holds an integer outside -2147483648 to 2147483647\./,
    ],
    [
      [[1], -1, [1], 1, [[2147483648]]],
      /Parameter 5 \(graph\) must match graphNode\./,
    ],
  ]) {
    assert.throws(
      () => parseCandidateCase(spec, JSON.stringify(input)),
      refusal,
    );
  }
});

test("a candidate case is typed by paramTypes", () => {
  const spec = {
    kind: "function",
    paramNames: ["grid", "name"],
    paramTypes: ["character[][]", "string"],
  };
  assert.deepEqual(parseCandidateCase(spec, '[[["a", "b"]], "edge"]'), [
    [["a", "b"]],
    "edge",
  ]);
  assert.throws(
    () => parseCandidateCase(spec, '[[["ab"]], "edge"]'),
    /Parameter 1 \(grid\)/,
  );
});

// A saved case is checked with no judge, so a string at any depth counts and
// a row that is not an argument array is left to the form's other checks.
test("a saved input is refused by its first string holding NUL or half a pair", () => {
  assert.match(
    refusedSavedCharacter([1, [["ok", "a\u0000"]], "a\ud800"]),
    /^"\\u0000" \(U\+0000\), which C and C\+\+ read as the end of a string$/,
  );
  for (const kept of [[1, "😀", null], undefined, { s: "a" }])
    assert.equal(refusedSavedCharacter(kept), undefined);
});

// C and C++ take a `character` as one `char`, so a code point past ASCII
// either fails to compile or reaches the solution as a different value; javac
// refuses one past the Basic Multilingual Plane. Every `character` judge takes
// ASCII, so the case is refused when it is added and the refusal names it.
test("a candidate character outside ASCII is refused and named", () => {
  // A character reaches the harness alone, nested in an array, or in a list,
  // and each shape is checked on its own path, so each one is pinned here.
  for (const [type, place] of [
    ["character", (chars) => chars.at(-1)],
    ["character[][]", (chars) => [chars]],
    ["list<character>", (chars) => chars],
  ]) {
    const spec = {
      kind: "function",
      paramNames: ["chars", "word"],
      paramTypes: [type, "string"],
    };
    // Letters, digits, punctuation, the space and DEL (U+007F), the last
    // ASCII code point, which pins the cutoff from below.
    for (const ascii of ["a", "0", ".", "~", " ", "\u007f"]) {
      const input = [place([ascii]), "edge"];
      assert.deepEqual(parseCandidateCase(spec, JSON.stringify(input)), input);
    }
    for (const [wide, code] of [
      // A Latin-1 letter: two bytes in UTF-8, which g++ reads as a
      // multi-character constant and clang refuses.
      ["\u00e9", "U\\+00E9"],
      // The first code point past ASCII, which pins the cutoff from above.
      ["\u0080", "U\\+0080"],
      // Past the Basic Multilingual Plane: two UTF-16 code units, which javac
      // refuses as a char literal.
      ["\u{1F600}", "U\\+1F600"],
    ]) {
      assert.throws(
        () =>
          parseCandidateCase(
            spec,
            JSON.stringify([place(["a", wide]), "edge"]),
          ),
        new RegExp(
          `Parameter 1 \\(chars\\) holds "${wide}" \\(${code}\\), which is outside ASCII`,
        ),
        type,
      );
    }
    // A string parameter is not a char: non-ASCII text stays accepted there.
    const text = [place(["a"]), "caf\u00e9"];
    assert.deepEqual(parseCandidateCase(spec, JSON.stringify(text)), text);
  }
});

// Every arm here is the last thing between a candidate case and a harness that
// does not bound-check it: C indexes `nodes[adjacency[i][j] - 1]` and C++
// `nodes[*items[i].second]` with no guard of their own. An arm that goes
// missing instead refuses every case for the scenarios that use it, so the
// accepting rows matter as much as the refusing ones.
test("node candidate cases are typed by argTypes", () => {
  const spec = {
    kind: "function",
    paramNames: ["head", "tree", "random", "graph"],
    paramTypes: ["ListNode", "TreeNode", "Node", "Node"],
    argTypes: ["linkedList", "binaryTree", "randomList", "graphNode"],
  };
  assert.deepEqual(
    parseCandidateCase(spec, "[[1,2],[1,null,2],[[7,null],[9,0]],[[2],[1]]]"),
    [
      [1, 2],
      [1, null, 2],
      [
        [7, null],
        [9, 0],
      ],
      [[2], [1]],
    ],
  );
  assert.throws(
    () =>
      parseCandidateCase(
        spec,
        '[[1,"two"],[1,null,2],[[7,null],[9,0]],[[2],[1]]]',
      ),
    /Parameter 1 \(head\)/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[1,2],[1,{}],[[7,null],[9,0]],[[2],[1]]]"),
    /Parameter 2 \(tree\)/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[1,2],[1,null,2],[[7],[9,0]],[[2],[1]]]"),
    /Parameter 3 \(random\)/,
  );
  assert.throws(
    () =>
      parseCandidateCase(
        spec,
        '[[1,2],[1,null,2],[[7,null],[9,0]],[["two"],[1]]]',
      ),
    /Parameter 4 \(graph\)/,
  );
  assert.throws(
    () =>
      parseCandidateCase(spec, "[[1,2],[1,null,2],[[7,2],[9,0]],[[2],[1]]]"),
    /Parameter 3 \(random\)/,
  );
  assert.throws(
    () =>
      parseCandidateCase(spec, "[[1,2],[1,null,2],[[7,null],[9,0]],[[3],[1]]]"),
    /Parameter 4 \(graph\)/,
  );
  // A zero neighbour reaches the C harness as nodes[-1], and a negative random
  // index reaches the C++ one as nodes[negative]; neither bounds-checks.
  assert.throws(
    () =>
      parseCandidateCase(spec, "[[1,2],[1,null,2],[[7,null],[9,0]],[[0],[1]]]"),
    /Parameter 4 \(graph\)/,
  );
  assert.throws(
    () =>
      parseCandidateCase(spec, "[[1,2],[1,null,2],[[7,-1],[9,0]],[[2],[1]]]"),
    /Parameter 3 \(random\)/,
  );
});

// Both are reachable (org-chart-row-navigation, shard-result-consolidation),
// and an arm that drops out falls through to `return false`, refusing every
// candidate case for that scenario rather than failing loudly.
test("next-pointer trees and linked list arrays are typed too", () => {
  const spec = {
    kind: "function",
    paramNames: ["rows", "shards"],
    paramTypes: ["Node", "ListNode[]"],
    argTypes: ["nextTree", "linkedListArray"],
  };
  assert.deepEqual(parseCandidateCase(spec, "[[1,2,3,null,4],[[1,4],[1,3]]]"), [
    [1, 2, 3, null, 4],
    [
      [1, 4],
      [1, 3],
    ],
  ]);
  assert.throws(
    () => parseCandidateCase(spec, '[[1,"two"],[[1,4]]]'),
    /Parameter 1 \(rows\) must match nextTree/,
  );
  assert.throws(
    () => parseCandidateCase(spec, '[[1,2],[[1,"four"]]]'),
    /Parameter 2 \(shards\) must match linkedListArray/,
  );
});

// The one arm that answers for a judge carrying no `argTypes` override. Every
// `Node` in the bank has one today, so without this the arm is dead code that
// still decides what a future judge accepts.
test("a node parameter with no argTypes override still admits an array", () => {
  const spec = { kind: "function", paramNames: ["node"], paramTypes: ["Node"] };
  assert.deepEqual(parseCandidateCase(spec, "[[1,2,3]]"), [[1, 2, 3]]);
  assert.throws(
    () => parseCandidateCase(spec, "[7]"),
    /Parameter 1 \(node\) must match Node/,
  );
});

// Both parameters below are "Node" in the language signature, so a message
// naming `paramTypes` would describe neither constraint.
test("the refusal names the node shape that was checked", () => {
  const spec = {
    kind: "function",
    paramNames: ["random", "graph"],
    paramTypes: ["Node", "Node"],
    argTypes: ["randomList", "graphNode"],
  };
  assert.throws(
    () => parseCandidateCase(spec, "[[[7,2]],[[1]]]"),
    /Parameter 1 \(random\) must match randomList/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[[7,null]],[[9]]]"),
    /Parameter 2 \(graph\) must match graphNode/,
  );
});

test("a cycle position names a list slot or -1", () => {
  const spec = {
    kind: "function",
    paramNames: ["head", "pos"],
    paramTypes: ["ListNode", "integer"],
    argTypes: ["linkedList", "cyclePos"],
    cyclePosParam: 1,
  };
  assert.deepEqual(parseCandidateCase(spec, "[[3,2,0,-4],1]"), [
    [3, 2, 0, -4],
    1,
  ]);
  assert.deepEqual(parseCandidateCase(spec, "[[3,2,0,-4],-1]"), [
    [3, 2, 0, -4],
    -1,
  ]);
  assert.deepEqual(parseCandidateCase(spec, "[[3,2,0,-4],3]"), [
    [3, 2, 0, -4],
    3,
  ]);
  assert.throws(
    () => parseCandidateCase(spec, "[[3,2,0,-4],4]"),
    /Parameter 2 must name a list position or -1/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[3,2,0,-4],-2]"),
    /Parameter 2 must name a list position or -1/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[],0]"),
    /Parameter 2 must name a list position or -1/,
  );
});

// The runner looks the value up in the tree it was given. Letting an absent
// one through is a thrown TypeError in JavaScript and Python, and a null node
// in C, so the five languages disagree about a case the parser accepted.
test("a tree node reference names a value the tree holds", () => {
  const spec = {
    kind: "function",
    paramNames: ["root", "p", "q"],
    paramTypes: ["TreeNode", "integer", "integer"],
    argTypes: ["binaryTree", "treeNodeValue", "treeNodeValue"],
  };
  assert.deepEqual(
    parseCandidateCase(spec, "[[3,5,1,6,2,0,8,null,null,7,4],5,4]"),
    [[3, 5, 1, 6, 2, 0, 8, null, null, 7, 4], 5, 4],
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[3,5,1],5,99]"),
    /Parameter 3 must name a value in the tree/,
  );
  assert.throws(
    () => parseCandidateCase(spec, "[[3,5,1],99,1]"),
    /Parameter 2 must name a value in the tree/,
  );
});

test("a class candidate case matches the judge operation signatures", () => {
  const spec = {
    kind: "class",
    className: "EventQueue",
    cases: [
      {
        input: [
          ["EventQueue", "push", "pop", "size"],
          [[2], [7], [], []],
        ],
      },
    ],
  };
  assert.deepEqual(
    parseCandidateCase(
      spec,
      '[["EventQueue", "push", "size"], [[2], [7], []]]',
    ),
    [
      ["EventQueue", "push", "size"],
      [[2], [7], []],
    ],
  );
  assert.throws(
    () => parseCandidateCase(spec, '[["EventQueue", "push"], [[2], []]]'),
    /Operation push does not accept 0 arguments/,
  );
  assert.throws(
    () =>
      parseCandidateCase(spec, '[["EventQueue", "push"], [[2], ["seven"]]]'),
    /Arguments for operation push do not match its parameter types/,
  );
  assert.throws(
    () => parseCandidateCase(spec, '[["EventQueue"], [["two"]]]'),
    /Arguments for operation EventQueue do not match its parameter types/,
  );
  assert.throws(
    () =>
      parseCandidateCase(spec, '[["EventQueue", "EventQueue"], [[2], [2]]]'),
    /Only the first operation may be EventQueue/,
  );
});

test("runBrowserTests keeps inputs on every non-passing case", async () => {
  const restoreFetch = failFetchWith(async (url) => {
    if (String(url).startsWith("/judges/")) {
      return new Response(
        JSON.stringify({
          kind: "function",
          entry: "pair",
          paramNames: ["values", "target"],
          paramTypes: ["integer[]", "integer"],
          returnType: "integer[]",
          checker: "indexPair",
          cases: [
            { label: "judge pass", input: [[2, 7], 9], expected: [0, 1] },
            {
              label: "judge mismatch",
              input: [[3, 4], 99],
              expected: [0, 1],
            },
            {
              label: "judge exception",
              input: [[5, 6], 11],
              expected: [0, 1],
            },
            {
              label: "judge missing",
              input: [[7, 8], 15],
              expected: [0, 1],
            },
            {
              label: "judge checker exception",
              input: [null, 0],
              expected: [0, 1],
            },
          ],
        }),
      );
    }
    return new Response(
      JSON.stringify({
        stdout: [
          {
            text: JSON.stringify({
              results: [
                { actual: [0, 1], timeMs: 1 },
                { actual: [0, 1], timeMs: 2 },
                { error: "built-in boom", timeMs: 3 },
                null,
                { actual: [0, 1], timeMs: 4 },
                { actual: [1, 1], timeMs: 5 },
                { error: "candidate boom", timeMs: 6 },
                { actual: [9, 8], timeMs: 7 },
                { actual: "<output>", timeMs: 8 },
              ],
            }),
          },
        ],
      }),
    );
  });
  try {
    const summary = await runBrowserTests("failed-inputs", "", "cpp", {
      candidateCases: [
        {
          label: "candidate mismatch",
          input: [[5, 5], 10],
          expected: [0, 1],
        },
        { label: "candidate exception", input: [[1], 1] },
        { label: "candidate output one", input: [[9, 8], 17] },
        { label: "candidate output two", input: [[4], 4] },
      ],
    });
    assert.equal(summary.passed, 1);
    assert.equal(summary.total, 5);
    assert.equal(
      summary.code,
      "",
      "the summary carries the code this run executed",
    );
    assert.equal(
      summary.runnerUnavailable,
      undefined,
      "a run that reached the runner never says it is missing",
    );
    assert.deepEqual(summary.cases, [
      {
        label: "judge pass",
        pass: true,
        got: "[0,1]",
        expected: "[0,1]",
        timeMs: 1,
        candidate: false,
      },
      {
        label: "judge mismatch",
        pass: false,
        got: "[0,1]",
        expected: "[0,1]",
        input: "[[3,4],99]",
        timeMs: 2,
        candidate: false,
      },
      {
        label: "judge exception",
        pass: false,
        got: "-",
        expected: "[0,1]",
        input: "[[5,6],11]",
        error: "built-in boom",
        timeMs: 3,
        candidate: false,
      },
      {
        label: "judge missing",
        pass: false,
        got: "-",
        expected: "[0,1]",
        input: "[[7,8],15]",
        error: "No result produced.",
        timeMs: 0,
        candidate: false,
      },
      {
        label: "judge checker exception",
        pass: false,
        got: "[0,1]",
        expected: "[0,1]",
        input: "[null,0]",
        error: "Cannot read properties of null (reading 'length')",
        timeMs: 4,
        candidate: false,
      },
      {
        label: "candidate mismatch",
        pass: false,
        got: "[1,1]",
        expected: "[0,1]",
        input: "[[5,5],10]",
        timeMs: 5,
        candidate: true,
      },
      {
        label: "candidate exception",
        pass: false,
        got: "-",
        expected: undefined,
        input: "[[1],1]",
        error: "candidate boom",
        timeMs: 6,
        candidate: true,
      },
      {
        label: "candidate output one",
        pass: null,
        got: "[9,8]",
        expected: undefined,
        input: "[[9,8],17]",
        timeMs: 7,
        candidate: true,
      },
      {
        label: "candidate output two",
        pass: null,
        got: '"<output>"',
        expected: undefined,
        input: "[[4],4]",
        timeMs: 8,
        candidate: true,
      },
    ]);
  } finally {
    restoreFetch();
  }
});

test("each case carries what it printed, cut at 500 code points", async () => {
  const mark = "\u001fCT\u001f";
  // The third case is an error, which takes the other branch of the mapping.
  // The 500th code point is a surrogate pair, so a cut counted in UTF-16 units
  // would split it or keep the 501st; 500 emoji are 1000 units and no cut,
  // and one more is a cut. The newline that ends a line is no more text.
  const long = `${"a".repeat(499)}\u{1F600}b`;
  const full = "\u{1F600}".repeat(500);
  const restoreFetch = failFetchWith(async (url) => {
    if (String(url).startsWith("/judges/"))
      return new Response(
        JSON.stringify({
          kind: "function",
          entry: "same",
          paramNames: ["n"],
          paramTypes: ["integer"],
          returnType: "integer",
          checker: "exact",
          cases: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
            label: `case ${n}`,
            input: [n],
            expected: n,
          })),
        }),
      );
    return new Response(
      JSON.stringify({
        stdout: [
          { text: `before main${mark}n=1\ud83d` },
          {
            text: `${mark}${mark}${long}${mark}${full}${mark}${full}\u{1F600}${mark}${full}\n${mark}${full}\r\n${mark}${full}\r${mark}${full}\n\n${mark}${JSON.stringify(
              {
                results: [1, 2, { error: "boom" }, 4, 5, 6, 7, 8, 9].map(
                  (actual) =>
                    actual.error
                      ? { ...actual, timeMs: 1 }
                      : { actual, timeMs: 1 },
                ),
              },
            )}`,
          },
        ],
      }),
    );
  });
  try {
    const summary = await runBrowserTests("printed-output", "", "cpp");
    assert.deepEqual(
      summary.cases.map(({ label, pass, output, outputCut }) => ({
        label,
        pass,
        output,
        outputCut,
      })),
      [
        {
          label: "case 1",
          pass: true,
          output: "n=1\ufffd\n",
          outputCut: undefined,
        },
        {
          label: "case 2",
          pass: true,
          output: undefined,
          outputCut: undefined,
        },
        {
          label: "case 3",
          pass: false,
          output: `${"a".repeat(499)}\u{1F600}`,
          outputCut: true,
        },
        { label: "case 4", pass: true, output: full, outputCut: undefined },
        { label: "case 5", pass: true, output: full, outputCut: true },
        {
          label: "case 6",
          pass: true,
          output: `${full}\n`,
          outputCut: undefined,
        },
        // A CRLF or a lone CR ends a line as a newline does; a blank line
        // after it is more text.
        {
          label: "case 7",
          pass: true,
          output: `${full}\r\n`,
          outputCut: undefined,
        },
        {
          label: "case 8",
          pass: true,
          output: `${full}\r`,
          outputCut: undefined,
        },
        { label: "case 9", pass: true, output: full, outputCut: true },
      ],
    );
  } finally {
    restoreFetch();
  }
});

test("a results line an answer printed with its own output fails no run", async () => {
  // A compiled answer can print a results line and exit before the harness's.
  const restoreFetch = failFetchWith(async (url) => {
    if (String(url).startsWith("/judges/"))
      return new Response(
        JSON.stringify({
          kind: "function",
          entry: "same",
          paramNames: ["n"],
          paramTypes: ["integer"],
          returnType: "integer",
          checker: "exact",
          cases: [{ label: "case 1", input: [1], expected: 1 }],
        }),
      );
    return new Response(
      JSON.stringify({
        stdout: [
          {
            text: JSON.stringify({
              results: [{ actual: 1, timeMs: 1, output: 5 }],
            }),
          },
        ],
      }),
    );
  });
  try {
    // Its own name: the judge an earlier test loaded is cached by name.
    const summary = await runBrowserTests("printed-own-results", "", "cpp");
    assert.equal(summary.setupError, undefined);
    assert.deepEqual(
      summary.cases.map(({ pass, output }) => [pass, output]),
      [[true, undefined]],
    );
  } finally {
    restoreFetch();
  }
});

test("each worker is built from its own source", () => {
  const blobs = [...runners.matchAll(/new Blob\(\[[^\]]*?(\w+)\]/g)].map(
    (match) => match[1],
  );
  assert.equal(blobs.length, 2, "a third worker needs its own assertion here");

  assert.match(
    functionBody(runners, "runWorker"),
    /new Blob\(\[\.\.\.prelude, JS_RUNNER_SOURCE\]/,
    "the JavaScript runner must build its worker from the hoisted runner source",
  );

  const python = functionBody(runners, "startPythonWorker");
  assert.match(
    python,
    /new Blob\(\[source\]/,
    "the Python worker must build its worker from the Pyodide loader it just fetched, not from the JavaScript runner",
  );
  assert.match(
    python,
    /loadPyodide\(/,
    "the Python worker source has to load Pyodide",
  );
});

test("both runners refuse a returned list that loops back into itself", () => {
  // Stopping at the first revisited node prints a cycle as the acyclic list it
  // loops over, which the exact checker then accepts as a correct answer.
  const javascript = runners.slice(
    runners.indexOf("const listToArray"),
    runners.indexOf("};", runners.indexOf("const listToArray")),
  );
  assert.match(
    javascript,
    /if \(seen\.has\(node\)\)\s*throw new TypeError\("Returned list must not reach a node twice\."\)/,
  );
  assert.doesNotMatch(javascript, /while \(node && !seen\.has\(node\)\)/);

  const python = runners.slice(
    runners.indexOf("def _list_to_array"),
    runners.indexOf("return values", runners.indexOf("def _list_to_array")),
  );
  assert.match(
    python,
    /if id\(node\) in seen:\s*raise _HarnessCheck\("Returned list must not reach a node twice\."\)/,
  );
  assert.doesNotMatch(python, /id\(node\) not in seen/);
});

test("both runners refuse a copied random list that loops back into itself", () => {
  // A copy whose last node links back to the first holds every value and
  // random pointer, so stopping at the revisit would print a correct answer.
  const javascript = runners.slice(
    runners.indexOf("const randomListToArray"),
    runners.indexOf("};", runners.indexOf("const randomListToArray")),
  );
  assert.match(
    javascript,
    /if \(seen\.has\(node\)\)\s*throw new TypeError\("Returned list must not reach a node twice\."\)/,
  );
  assert.doesNotMatch(javascript, /while \(node && !seen\.has\(node\)\)/);

  const python = runners.slice(
    runners.indexOf("def _random_list_to_array"),
    runners.indexOf("def _graph_to_adjacency"),
  );
  assert.match(
    python,
    /if id\(node\) in seen:\s*raise _HarnessCheck\("Returned list must not reach a node twice\."\)/,
  );
  assert.doesNotMatch(python, /id\(node\) not in seen/);
});

test("the runner evaluates no string, so the page needs no unsafe-eval", () => {
  // The candidate's code is the first statements of the worker, not an
  // argument to eval inside it. This is what lets the page's
  // Content-Security-Policy withhold `unsafe-eval`: a blob worker inherits the
  // document's policy, so an eval here would have to be permitted for every
  // script on the interview page, which is where the candidate's own text is
  // already rendered.
  assert.doesNotMatch(
    runners,
    /\beval\s*\(/,
    "web/runners.js evaluates a string",
  );
  assert.doesNotMatch(
    runners,
    /new Function\s*\(/,
    "web/runners.js builds a function from text",
  );
  assert.match(
    functionBody(runners, "runWorker"),
    /__codetrialEntry/,
    "the entry point must be resolved by the worker prelude",
  );
});

// Module-level constants are safe here; values local to runWorker are not.
// jsWorkerSource refuses an interpolation it does not supply.
test("the hoisted runner source is still a worker", () => {
  assert.match(
    jsWorkerSource(),
    /self\.onmessage/,
    "it has to still be a worker",
  );
});

test("the JavaScript worker enforces its budget with only spec and name", () => {
  const workerSource = jsWorkerSource();
  const leaf = { isLeaf: true, val: true };
  let root = leaf;
  for (let depth = 0; depth < 6; depth++) {
    root = {
      isLeaf: false,
      topLeft: root,
      topRight: root,
      bottomLeft: root,
      bottomRight: root,
    };
  }
  const overLimit = { isLeaf: false, topLeft: root };
  let response;
  const self = {
    __codetrialEntry: (large) => (large ? overLimit : leaf),
    postMessage: (message) => (response = message),
  };
  runInNewContext(workerSource, { self, performance });
  self.onmessage({
    data: {
      name: "buildTiles",
      spec: {
        kind: "function",
        outputType: "quadTree",
        cases: [{ input: [true] }, { input: [false] }],
      },
    },
  });
  assert.equal(response.results.length, 2);
  assert.equal(
    response.results[0].error,
    "Returned quad tree must not expand to more than 5461 nodes.",
  );
  assert.equal(response.results[1].error, undefined);
  assert.equal(JSON.stringify(response.results[1].actual), "[[1,1]]");
});

for (const wrongRoot of [false, true]) {
  test(`JavaScript graph clone ${wrongRoot ? "rejects another entry node" : "accepts the corresponding entry node"} across built-in cases`, () => {
    const workerSource = jsWorkerSource();
    const spec = JSON.parse(read("web/judges/sandbox-topology-replica.json"));
    let response;
    const self = {
      postMessage: (message) => {
        response = message;
      },
    };
    self.__codetrialEntry = (node) => {
      const copies = new Map();
      function clone(current) {
        if (!current) return null;
        if (copies.has(current)) return copies.get(current);
        const copy = new self.Node(current.val);
        copies.set(current, copy);
        copy.neighbors = current.neighbors.map(clone).reverse();
        return copy;
      }
      const root = clone(node);
      return wrongRoot && root?.neighbors.length ? root.neighbors[0] : root;
    };
    runInNewContext(workerSource, { self, performance });
    self.onmessage({ data: { spec, name: spec.entry } });
    assert.equal(response.results.length, spec.cases.length);
    response.results.forEach((result, index) => {
      const testCase = spec.cases[index];
      if (wrongRoot && testCase.input[0][0]?.length) {
        assert.match(result.error, /must start at node 1/, testCase.label);
      } else {
        assert.equal(result.error, undefined, testCase.label);
        assert.ok(checkAnswer(spec, testCase, result.actual), testCase.label);
      }
    });
  });
}

test("execution infrastructure failures allow tracing but candidate failures do not", async (t) => {
  const spec = {
    kind: "function",
    entry: "sum",
    paramNames: ["value"],
    paramTypes: ["integer"],
    returnType: "integer",
    checker: "exact",
    cases: [{ label: "judge", input: [1], expected: 1 }],
  };
  const scenarios = [
    {
      name: "HTTP outage",
      response: () => new Response("", { status: 503 }),
      unavailable: true,
    },
    {
      name: "rate limited",
      response: () => new Response("", { status: 429 }),
      unavailable: true,
    },
    // Refused requests and unbuildable harnesses are this run's own, and an
    // edit can fix them: a hand trace must not stand in for Test on them.
    {
      name: "request rejected",
      response: () => new Response("", { status: 413 }),
      unavailable: false,
    },
    {
      name: "harness cannot be built",
      spec: { paramTypes: ["Unrepresentable"] },
      unavailable: false,
    },
    {
      name: "network failure",
      response: () => {
        throw new TypeError("Failed to fetch");
      },
      unavailable: true,
    },
    {
      name: "request timeout",
      response: () => {
        throw new DOMException("Timed out", "AbortError");
      },
      unavailable: true,
    },
    {
      name: "invalid response",
      response: () => new Response("<html>down</html>"),
      unavailable: true,
    },
    {
      name: "compilation error",
      response: () =>
        Response.json({
          didExecute: false,
          stderr: [{ text: "syntax error" }],
        }),
      unavailable: false,
    },
    {
      name: "execution timeout",
      response: () => Response.json({ timedOut: true }),
      unavailable: false,
    },
    {
      name: "runtime error",
      response: () =>
        Response.json({ code: 1, stderr: [{ text: "runtime error" }] }),
      unavailable: false,
    },
    {
      name: "Python loader failure",
      language: "python",
      response: () => new Response("", { status: 503 }),
      unavailable: true,
    },
    {
      name: "Python boot failure",
      language: "python",
      boot: { setupError: "Wasm failed to initialize" },
      unavailable: true,
    },
    {
      name: "Python syntax error",
      language: "python",
      boot: { ready: true },
      unavailable: false,
    },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, async (t) => {
      const restoreFetch = failFetchWith(async (url) =>
        String(url).startsWith("/judges/")
          ? Response.json({ ...spec, ...scenario.spec })
          : (scenario.response?.() ?? new Response("")),
      );
      if (scenario.boot) {
        t.mock.method(globalThis.URL, "createObjectURL", () => "blob:test");
        t.mock.method(globalThis.URL, "revokeObjectURL", () => {});
        const previous = globalThis.Worker;
        globalThis.Worker = class {
          constructor() {
            queueMicrotask(() => this.onmessage({ data: scenario.boot }));
          }
          postMessage() {
            queueMicrotask(() =>
              this.onmessage({
                data: { setupError: "SyntaxError: invalid syntax" },
              }),
            );
          }
          terminate() {}
        };
        t.after(() => {
          if (previous === undefined) delete globalThis.Worker;
          else globalThis.Worker = previous;
        });
      }
      try {
        const summary = await runBrowserTests(
          "infrastructure-" + scenario.name,
          "candidate code",
          scenario.language ?? "cpp",
        );
        assert.ok(summary.setupError);
        assert.equal(Boolean(summary.runnerUnavailable), scenario.unavailable);
        assert.equal(
          testPayload(summary).runnerUnavailable,
          scenario.unavailable,
        );
        assert.equal(summary.passed, 0);
        assert.deepEqual(summary.cases, []);
      } finally {
        restoreFetch();
      }
    });
  }
});

test("a compile error reaches the summary on the candidate's line", async () => {
  const restoreFetch = failFetchWith(async (url, request) => {
    if (String(url).startsWith("/judges/")) {
      return Response.json({
        kind: "function",
        entry: "sum",
        paramNames: ["value"],
        paramTypes: ["integer"],
        returnType: "integer",
        checker: "exact",
        cases: [{ label: "judge", input: [1], expected: 1 }],
      });
    }
    const { source } = JSON.parse(request.body);
    const line = source.split("\n").indexOf("  return value") + 1;
    return Response.json({
      didExecute: false,
      stderr: [{ text: `<source>:${line}:15: error: expected ';'` }],
    });
  });
  try {
    const summary = await runBrowserTests(
      "compile-error-line",
      "int sum(int value) {\n  return value\n}",
      "cpp",
    );
    assert.equal(summary.setupError, "<source>:2:15: error: expected ';'");
  } finally {
    restoreFetch();
  }
});

const sumJudge = {
  kind: "function",
  entry: "sum",
  paramNames: ["value"],
  paramTypes: ["integer"],
  returnType: "integer",
  checker: "exact",
  cases: [{ label: "judge", input: [1], expected: 1 }],
};

// A dropped connection or a stalled compile says nothing about the code, and
// the next run usually succeeds, so one more request goes out before the
// candidate and Jim hear about it. Any answer, even an error, is final: a
// compile error comes back inside a 200, and sending it twice only doubles the
// wait for the same message.
test("a compiled run is sent once more only when no answer came back", async (t) => {
  const dropped = () => {
    throw new TypeError("Failed to fetch");
  };
  const stalled = () => {
    throw new DOMException("Timed out", "AbortError");
  };
  const passed = () =>
    Response.json({
      stdout: [
        { text: JSON.stringify({ results: [{ actual: 1, timeMs: 1 }] }) },
      ],
    });
  const scenarios = [
    { name: "dropped, then answered", answers: [dropped, passed], sent: 2 },
    { name: "stalled, then answered", answers: [stalled, passed], sent: 2 },
    // However the two unanswered requests failed, the message counts them
    // without naming a wait, and only one that stalled is called a timeout.
    {
      name: "dropped twice",
      answers: [dropped, dropped, passed],
      sent: 2,
      unavailable: true,
      says: /^Compiler Explorer did not respond to 2 requests\. /,
      timeout: false,
    },
    {
      name: "stalled twice",
      answers: [stalled, stalled, passed],
      sent: 2,
      unavailable: true,
      says: /^Compiler Explorer did not respond to 2 requests\. /,
      timeout: true,
    },
    {
      name: "dropped, then stalled",
      answers: [dropped, stalled, passed],
      sent: 2,
      unavailable: true,
      says: /^Compiler Explorer did not respond to 2 requests\. /,
      timeout: true,
    },
    {
      name: "stalled, then dropped",
      answers: [stalled, dropped, passed],
      sent: 2,
      unavailable: true,
      says: /^Compiler Explorer did not respond to 2 requests\. /,
      timeout: true,
    },
    {
      name: "server error",
      answers: [() => new Response("", { status: 503 }), passed],
      sent: 1,
      unavailable: true,
    },
    {
      name: "request rejected",
      answers: [() => new Response("", { status: 413 }), passed],
      sent: 1,
      unavailable: false,
    },
    {
      name: "compilation error",
      answers: [
        () =>
          Response.json({
            didExecute: false,
            stderr: [{ text: "syntax error" }],
          }),
        passed,
      ],
      sent: 1,
      unavailable: false,
    },
    {
      name: "unreadable answer",
      answers: [() => new Response("<html>down</html>"), passed],
      sent: 1,
      unavailable: true,
    },
    {
      name: "answered, then stalled",
      answers: [
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new DOMException("Timed out", "AbortError"));
              },
            }),
          ),
        passed,
      ],
      sent: 1,
      unavailable: true,
      says: /did not finish its answer within 20 seconds/,
      timeout: true,
    },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      let sent = 0;
      const restoreFetch = failFetchWith(async (url) => {
        if (String(url).startsWith("/judges/")) return Response.json(sumJudge);
        sent += 1;
        return scenario.answers[sent - 1]();
      });
      try {
        const summary = await runBrowserTests(
          "retry-" + scenario.name,
          "int sum(int value) { return value; }",
          "cpp",
        );
        assert.equal(sent, scenario.sent);
        if (scenario.says) assert.match(summary.setupError, scenario.says);
        if (scenario.timeout !== undefined) {
          assert.equal(
            summary.diagnostic?.category === "timeout",
            scenario.timeout,
          );
        }
        if (scenario.unavailable === undefined) {
          assert.equal(summary.setupError, undefined);
          assert.equal(summary.passed, 1);
        } else {
          assert.ok(summary.setupError);
          assert.equal(
            Boolean(summary.runnerUnavailable),
            scenario.unavailable,
          );
        }
      } finally {
        restoreFetch();
      }
    });
  }
});

test("task-mode JavaScript candidate errors are distinct from worker infrastructure outages", async (t) => {
  const spec = {
    kind: "function",
    entry: "sum",
    paramNames: ["value"],
    paramTypes: ["integer"],
    returnType: "integer",
    checker: "exact",
    cases: [{ label: "ordinary", input: [1], expected: 1 }],
  };
  for (const scenario of ["syntax", "timeout", "platform"]) {
    await t.test(scenario, async (t) => {
      const restoreFetch = failFetchWith(async () => Response.json(spec));
      t.mock.method(URL, "createObjectURL", () => "blob:test");
      t.mock.method(URL, "revokeObjectURL", () => {});
      const originalWorker = globalThis.Worker;
      globalThis.Worker = class {
        constructor() {
          if (scenario === "platform") throw new Error("Worker unavailable");
        }
        postMessage() {
          if (scenario === "syntax")
            queueMicrotask(() =>
              this.onerror({ message: "SyntaxError: invalid code" }),
            );
        }
        terminate() {}
      };
      if (scenario === "timeout") {
        const originalTimeout = globalThis.setTimeout;
        t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
          if (delay === 5000) {
            queueMicrotask(callback);
            return originalTimeout(() => {}, 0);
          }
          return originalTimeout(callback, delay, ...args);
        });
      }
      try {
        const summary = await runBrowserTests(
          `worker-${scenario}`,
          "candidate code",
          "javascript",
          { taskJudge: spec },
        );
        assert.equal(
          Boolean(summary.runnerUnavailable),
          scenario === "platform",
        );
        assert.ok(summary.setupError);
        assert.equal(summary.total, 1);
        // An interview keeps its contract: a runner that threw is a setup
        // error, never an outage that would let a hand trace stand for Test.
        const interview = await runBrowserTests(
          `worker-${scenario}-interview`,
          "candidate code",
          "javascript",
        );
        assert.equal(interview.runnerUnavailable, undefined);
        assert.ok(interview.setupError);
      } finally {
        restoreFetch();
        if (originalWorker === undefined) delete globalThis.Worker;
        else globalThis.Worker = originalWorker;
      }
    });
  }
});

// The scenarios above throw the abort themselves, so they would still pass
// with the timer removed or shared between attempts. Here the real timer has
// to fire: each request is cut off by its own, and the second only after its
// full budget.
test("each compiled request is cut off by a timer of its own", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = [];
  const restoreFetch = failFetchWith((url, request) => {
    if (String(url).startsWith("/judges/")) {
      return Promise.resolve(Response.json(sumJudge));
    }
    signals.push(request.signal);
    return new Promise((_, reject) =>
      request.signal.addEventListener("abort", () =>
        reject(new DOMException("Timed out", "AbortError")),
      ),
    );
  });
  const requests = async (count) => {
    for (let turn = 0; turn < 100 && signals.length < count; turn += 1) {
      await new Promise(setImmediate);
    }
    assert.equal(signals.length, count);
  };
  try {
    const summary = runBrowserTests(
      "retry-own-timer",
      "int sum(int value) { return value; }",
      "cpp",
    );
    await requests(1);
    t.mock.timers.tick(19_999);
    assert.equal(signals[0].aborted, false);
    t.mock.timers.tick(1);
    assert.equal(signals[0].aborted, true);

    await requests(2);
    assert.equal(signals[1].aborted, false, "the retry is not sent aborted");
    t.mock.timers.tick(19_999);
    assert.equal(signals[1].aborted, false, "the retry gets its full budget");
    t.mock.timers.tick(1);

    const result = await summary;
    assert.equal(signals.length, 2);
    assert.equal(result.runnerUnavailable, true);
    assert.equal(result.diagnostic?.category, "timeout");
    assert.match(
      result.setupError,
      /^Compiler Explorer did not respond to 2 requests\. /,
      "the message counts the requests without naming a wait",
    );
  } finally {
    restoreFetch();
  }
});

// A JavaScript candidate for a class judge: the constructor ignores its
// arguments and every operation returns the sentinel with its call number.
function sentinelCandidate(spec) {
  class Candidate {
    calls = 0;
  }
  for (const method of operationsOf(spec))
    Candidate.prototype[method] = function () {
      return `${SENTINEL} ${++this.calls}`;
    };
  return Candidate;
}

function runJavaScriptClass(spec, Candidate = sentinelCandidate(spec)) {
  let response;
  const self = {
    __codetrialEntry: Candidate,
    postMessage: (message) => (response = message),
  };
  runInNewContext(jsWorkerSource(), { self, performance });
  self.onmessage({ data: { spec, name: spec.className } });
  return response.results;
}

test("JavaScript records null for every void class operation", () => {
  assertVoidTable(runJavaScriptClass);
});

test("JavaScript reports what a final void call throws", () => {
  class Counter {
    finish() {
      throw new Error("final void ran");
    }
  }
  const [result] = runJavaScriptClass(finalVoidJudge, Counter);
  assert.match(result.error, /final void ran/);
});

test("JavaScript keeps what each case logged with that case", () => {
  // Bound in the worker's own global, as runWorker's prelude binds it, so the
  // answer's console is the one the runner replaced.
  const results = runJsWorker(
    `function count(n) {
      if (n === 1) console.log("n =", n, { n }, [n], undefined);
      if (n === 2) { console.info("half"); console.error("err"); throw new Error("two"); }
      if (n === 4) {
        const head = { val: 1 };
        head.next = { val: 2, prev: head };
        console.log(head);
        const twice = [1];
        console.log({ a: twice, b: twice });
        // Logging runs none of the answer's code: no getter, setter or toJSON.
        console.log({ get x() { throw 1; }, toString: null });
        console.log({ toJSON() { console.log("inner"); return "outer"; } });
        let calls = 0;
        console.log({ get a() { return ++calls; }, set b(v) { calls = v; }, get c() { return ++calls; }, set c(v) { calls = v; } }, [{ get d() { return ++calls; } }]);
        console.log(Object.defineProperty([1], 0, { get: () => ++calls }));
        const own = { [Symbol.iterator]() { calls++; return [][Symbol.iterator](); } };
        console.log(new (class extends Map { *[Symbol.iterator]() { calls++; } })([[1, 2]]), Object.assign(new Set([3]), own), Object.assign(new Int8Array(1), own));
        // What the built-in methods refuse is shown as a plain object, or as
        // [object] for a Map, Set or RegExp.
        console.log({ a: Object.create(Number.prototype), b: Object.create(Date.prototype), c: 1, d: Object.create(Int8Array.prototype) });
        console.log(Object.create(Map.prototype), Object.create(Set.prototype), Object.create(RegExp.prototype));
        // An Error, a RegExp and a function are shown without their own methods.
        const counted = { toString() { calls++; return "own"; } };
        const error = Object.assign(new RangeError("m"), counted);
        Object.defineProperty(error, Symbol.toStringTag, { get() { calls++; } });
        const named = Object.defineProperty(new Error("e"), "name", { get() { calls++; } });
        console.log(error, named, [Object.assign(/r/y, counted)], Object.assign(function f() {}, counted));
        console.log(Object.assign(new Error("m"), { name: counted }), Object.assign(new Error(), { message: counted }));
        // The built-in flags getter would read each of these from the object.
        const flagged = (item) => {
          for (const key of ["flags", "source", "hasIndices", "global", "ignoreCase", "multiline", "dotAll", "unicode", "unicodeSets", "sticky"])
            Object.defineProperty(item, key, { get() { calls++; } });
          return item;
        };
        console.log(flagged(/r/dgimsuy), [flagged(/s/v)]);
        if (calls) throw new Error("logging ran " + calls + " of the answer's methods");
        // What still throws, a Proxy's trap, shows the value as [object].
        console.log(new Proxy({}, { ownKeys() { throw 1; } }));
      }
      if (n === 3) {
        console.debug(1n);
        console.warn("w", NaN, [-Infinity], new Map([[1, 2]]), new Set([3]), new Error("bad"));
        console.log({ a: undefined, b: 2n, c: new Error("in") });
        console.log(/a+/, [/b/g, Symbol("wall")], new Int32Array(2), [new DataView(new ArrayBuffer(1))]);
        console.log(Object.assign(new Error(), { toString() { throw 1; } }));
        console.log(new Date(0), [new Date(NaN)], new Number(NaN), new Boolean(false));
      }
      return n;
    }
    self.__codetrialEntry = count;`,
    {
      kind: "function",
      entry: "count",
      cases: [1, 2, 3, 4, 5].map((n) => ({ input: [n] })),
    },
  );
  assert.deepEqual(
    results.map(({ actual, error, output }) => ({
      actual,
      error,
      output,
    })),
    [
      { actual: 1, error: undefined, output: 'n = 1 {"n":1} [1] undefined\n' },
      { actual: undefined, error: "two", output: "half\nerr\n" },
      {
        actual: 3,
        error: undefined,
        output:
          '1n\nw NaN ["-Infinity"] [[1,2]] [3] Error: bad\n{"a":"undefined","b":"2n","c":"Error: in"}\n/a+/ ["/b/g","Symbol(wall)"] [0,0] [{}]\nError\n"1970-01-01T00:00:00.000Z" [null] "NaN" false\n',
      },
      {
        actual: 4,
        error: undefined,
        output:
          '{"val":1,"next":{"val":2,"prev":"[Circular]"}}\n{"a":[1],"b":[1]}\n{"x":"[Getter]","toString":null}\n{}\n{"a":"[Getter]","b":"[Setter]","c":"[Getter/Setter]"} [{"d":"[Getter]"}]\n["[Getter]"]\n[[1,2]] [3] [0]\n{"a":{},"b":{},"c":1,"d":{}}\n[object] [object] [object]\nRangeError: m Error: e ["/r/y"] function f() {}\nError: m Error\n/r/dgimsuy ["/s/v"]\n[object]\n',
      },
      { actual: 5, error: undefined, output: undefined },
    ],
  );
});

test("JavaScript stops opening objects once the panel would cut the text", () => {
  let response;
  const self = { postMessage: (message) => (response = message) };
  // Written out in full, 16 nodes that all link to each other have more paths
  // than any run could follow.
  runInNewContext(
    jsWorkerSource(`function count(n) {
      const nodes = Array.from({ length: 16 }, (_, val) => ({ val }));
      for (const node of nodes) node.neighbors = nodes.filter((other) => other !== node);
      let list = null;
      for (let val = 20000; val > 0; val--) list = { val, next: list };
      const seen = [];
      seen[2 ** 31] = true;
      const around = Array(600).fill(0);
      around[0] = new Map([[1, around]]);
      if (n === 6) {
        const wide = { __proto__: null, ["__proto__"]: 0, boxed: new Number(7) };
        for (let key = 0; key < 300000; key++) wide["k" + key] = key;
        console.log(wide);
      } else if (n === 10) {
        // Counts how many of its keys are read.
        const counted = {};
        self.reads = 0;
        for (let key = 0; key < 2000; key++)
          Object.defineProperty(counted, key, { enumerable: true, get: () => ++self.reads });
        console.log(counted);
      } else if (n === 11) {
        // Notes each key it is asked about: past 501 none should be.
        self.asked = new Set();
        const listed = new Proxy(Object.fromEntries(Array.from({ length: 2000 }, (_, key) => ["k" + key, 0])), {
          getOwnPropertyDescriptor: (target, key) => (self.asked.add(key), Reflect.getOwnPropertyDescriptor(target, key)),
        });
        console.log(listed);
      } else if (n === 12) {
        // An inherited key counts too: past 501 keys none is asked about.
        self.inherited = 0;
        const shared = Object.fromEntries(Array.from({ length: 2000 }, (_, key) => ["k" + key, 0]));
        console.log(new Proxy(Object.create(shared), {
          getOwnPropertyDescriptor: (target, key) => (self.inherited++, Reflect.getOwnPropertyDescriptor(target, key)),
        }));
      } else if (n === 13) {
        // The line is full before the second argument, which is not converted.
        self.late = 0;
        console.log("x".repeat(2000), new Proxy({}, { ownKeys: (target) => (self.late++, Reflect.ownKeys(target)) }));
      } else if (n === 14) {
        // Notes each element of a Set that is read: past 501 none should be.
        self.touched = new Set();
        const elements = Array.from({ length: 2000 }, () => {
          const element = new Proxy({}, { getPrototypeOf: (target) => (self.touched.add(element), Reflect.getPrototypeOf(target)) });
          return element;
        });
        console.log(new Set(elements));
      } else if (n === 15) {
        // Arrays alone, with no key or string to fill the text, so only the
        // count of objects opened stops it.
        const linked = Array.from({ length: 16 }, () => []);
        for (const node of linked) node.push(...linked.filter((other) => other !== node));
        console.log(linked[0]);
      } else if (n === 9)
        console.log(Object.assign(Object.create({ inherited: 1 }), { own: 2 }));
      else if (n === 7) console.log("x".repeat(5e6));
      else if (n === 8) console.log(...Array(100000).fill(""));
      else console.log([nodes[0], list, Array(500).fill([]), seen, around][n - 1]);
      return n;
    }
    self.__codetrialEntry = count;`),
    { self, performance },
  );
  // The logging runs here, so this is what the time limit has to bound.
  runInNewContext(
    "self.onmessage(message)",
    {
      self,
      message: {
        data: {
          name: "count",
          spec: {
            kind: "function",
            entry: "count",
            cases: Array.from({ length: 15 }, (_, n) => ({ input: [n + 1] })),
          },
        },
      },
    },
    { timeout: 20000 },
  );
  assert.equal(response.results[14].actual, 15);
  const [graph, list, flat, sparse, around, wide, long, many, inherited] =
    response.results.map(({ output }) => output);
  // Only the object's own keys are shown, and a getter is named, not called.
  assert.equal(self.reads, 0);
  assert.equal(self.asked.size, 501);
  // for-in and the own-key check each ask once about every key reached, 4000
  // if all 2000 were.
  assert.equal(self.inherited, 2 * 501);
  assert.equal(self.late, 0);
  // A Set, Map or typed array is read one element past the limit, 2000 if all were.
  assert.equal(self.touched.size, 501);
  assert.equal(inherited, '{"own":2}\n');
  assert.ok(
    graph.startsWith(
      '{"val":0,"neighbors":[{"val":1,"neighbors":["[Circular]",{"val":2,',
    ),
    graph.slice(0, 80),
  );
  assert.ok(graph.length > 1000 && graph.length < 100000, `${graph.length}`);
  assert.ok(
    list.startsWith('{"val":1,"next":{"val":2,"next":{"val":3,'),
    list.slice(0, 80),
  );
  // What the panel keeps, its first 500 characters, is as it was printed.
  assert.equal(flat.slice(0, 501), `[${"[],".repeat(167)}`.slice(0, 501));
  assert.equal(
    sparse.slice(0, 501),
    `[${'"undefined",'.repeat(42)}`.slice(0, 501),
  );
  assert.ok(sparse.length < 10000, `${sparse.length}`);
  assert.equal(
    around.slice(0, 501),
    `[[[1,"[Circular]"]],${"0,".repeat(300)}`.slice(0, 501),
  );
  // A key named __proto__ stays a key, and a boxed number is still a number.
  assert.ok(
    wide.startsWith('{"__proto__":0,"boxed":7,"k0":0,"k1":1,'),
    wide.slice(0, 80),
  );
  // Past 1003 UTF-16 units the rest of the text is dropped as it is made, and
  // the arguments after that are not converted.
  for (const output of [graph, wide, long, many])
    assert.equal(output.length, 1003);
  assert.equal(many, " ".repeat(1003));
});

test("JavaScript shows the name and message of a DOMException", () => {
  // Both are accessors on its prototype. This context has no DOMException, so
  // one shaped like the platform's is in place before the worker's script.
  let response;
  const self = { postMessage: (message) => (response = message) };
  const context = createContext({ self, performance });
  runInContext(
    `this.DOMException = class extends Error {
      get name() { return "DataCloneError"; }
      get message() { return "not cloned"; }
    };`,
    context,
  );
  runInContext(
    jsWorkerSource(`class Own extends Error { get name() { throw 1; } }
    self.__codetrialEntry = (n) => {
      console.log(new DOMException(), [new DOMException()], new Own("m"));
      return n;
    };`),
    context,
  );
  self.onmessage({ data: { name: "count", spec: countOnce } });
  assert.deepEqual(
    [response.results[0].actual, response.results[0].output],
    [1, 'DataCloneError: not cloned ["DataCloneError: not cloned"] Error: m\n'],
  );
});

test("JavaScript leaves a console the answer changed as it is", () => {
  const plain = "(n) => n";
  for (const [setup, entry] of [
    ["globalThis.console = null;", plain],
    ["delete globalThis.console;", plain],
    ["Object.freeze(console);", plain],
    // These read back what they logged, so taking the method over would turn a
    // right answer into a wrong one.
    [
      "const lines = []; const console = { log: (line) => lines.push(line) };",
      "(n) => (console.log(n), lines.pop())",
    ],
    [
      "const lines = []; console.log = function log(line) { lines.push(line); };",
      "(n) => (console.log(n), lines.pop())",
    ],
    [
      "const lines = []; console.log = lines.push.bind(lines);",
      "(n) => (console.log(n), lines.pop())",
    ],
  ]) {
    const results = runJsWorker(
      `"use strict";
      ${setup}
      self.__codetrialEntry = ${entry};`,
      countOnce,
    );
    assert.deepEqual(
      results.map(({ actual, output }) => [actual, output]),
      [[1, undefined]],
      setup,
    );
  }
});

test("JavaScript writes no more of a log than the page can show", () => {
  // Written out 300 times, 2 ** 21 characters pass the longest string the
  // engine makes, so JSON would throw and the log would show no element; as
  // 300 arguments, joining the line would throw and fail the case.
  for (const [setup, logged, output] of [
    [
      'const s = "x".repeat(2 ** 21);',
      "Array(300).fill(s)",
      `["${"x".repeat(1001)}`,
    ],
    [
      'const s = new String("x".repeat(2 ** 21));',
      "Array(300).fill(s)",
      `["${"x".repeat(1001)}`,
    ],
    [
      'const s = "x".repeat(2 ** 21);',
      "...Array(300).fill(s)",
      "x".repeat(1003),
    ],
    // A key counts as a string does.
    [
      'const o = { ["x".repeat(2 ** 21)]: 1 };',
      "Array(300).fill(o)",
      `[{"${"x".repeat(1000)}`,
    ],
    // A key cut to one already kept does not replace it.
    [
      'const o = { ab: "x".repeat(999), abc: "y" };',
      "o",
      `{"ab":"${"x".repeat(996)}`,
    ],
    // 500 code points in 1000 units, a two-unit line break and what follows
    // it are all kept, so the page sees the output goes on.
    [
      'const s = "\\u{1F600}".repeat(500) + "\\r\\nX";',
      "s",
      `${"\u{1F600}".repeat(500)}\r\nX`,
    ],
  ]) {
    const results = runJsWorker(
      `${setup}\nself.__codetrialEntry = (n) => (console.log(${logged}), n);`,
      countOnce,
    );
    assert.deepEqual(
      [results[0].actual, results[0].output],
      [1, output],
      logged,
    );
  }
});

test("JavaScript hands JSON no string longer than the page can show", () => {
  // The answer wraps the JSON the capture uses and measures what it is given.
  const results = runJsWorker(
    `const stringify = JSON.stringify;
    let longest = 0;
    JSON.stringify = (value) => {
      const text = stringify(value);
      longest = Math.max(longest, text.length);
      return text;
    };
    self.__codetrialEntry = (n) => {
      longest = 0;
      console.log([
        ["x".repeat(1e6)],
        { ["y".repeat(1e6)]: 1 },
        Array(501).fill(Array(501).fill(1)),
        new Set(Array.from({ length: 500 }, () => Array(500).fill(1))),
        Array(501).fill(Array(501).fill("z".repeat(100))),
        Array(501).fill({ ["y".repeat(1000)]: 1 }),
        { a: "x".repeat(1e6), b: "x".repeat(3e6) },
      ][n - 1]);
      return longest;
    };`,
    {
      kind: "function",
      entry: "count",
      cases: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ input: [n] })),
    },
  );
  // 1003 units of the string or the key, and the JSON around them; a number
  // counts as one, so a table stops after 1003 of them. A string or a key held
  // many times is counted each time, and what follows a full text is left out.
  assert.deepEqual(
    results.map(({ actual }) => actual),
    [1007, 1009, 2013, 2013, 1039, 1017, 1011],
  );
});

test("JavaScript logs when the answer declares a built-in's name", () => {
  // The capture runs ahead of these declarations, so a bare built-in name in
  // it would still be uninitialized and stop the worker, or later be the
  // answer's own. The entry reaches the real ones through the script's this.
  const logged =
    "{ n }, new this.Map([[n, /a/g]]), new this.Set([n]), new this.Number(n), new this.String('s'), new this.Boolean(true), new this.Date(0), new this.Int8Array([n]), new this.DataView(new this.ArrayBuffer(1))";
  const all =
    '{"n":1} [[1,"/a/g"]] [1] 1 "s" true "1970-01-01T00:00:00.000Z" [1] {}\n';
  for (const [setup, output] of [
    ["const Function = null;", all],
    ["const Object = null;", all],
    ["class Map {}", all],
    ["class Set extends globalThis.Set {}", all],
    ["class Number extends globalThis.Number {}", all],
    [
      "let RegExp, Error, Array, ArrayBuffer, Boolean, DataView, Date, Int8Array, String;",
      all,
    ],
    ["const globalThis = {};", all],
    // A function declaration replaces the built-in before the capture runs;
    // the case still runs, with nothing shown.
    ["function Object() {}", undefined],
    ["function RegExp() {}", undefined],
  ]) {
    const results = runJsWorker(
      `${setup}\nself.__codetrialEntry = (n) => (console.log(${logged}), n);`,
      countOnce,
    );
    assert.deepEqual(
      [results[0].actual, results[0].output],
      [1, output],
      setup,
    );
  }
  // Logging converts each primitive and the copied value without calling the
  // answer's own String or JSON.
  const results = runJsWorker(
    `let calls = 0;
    function String() { calls++; return 7; }
    const JSON = { parse: globalThis.JSON.parse, stringify: (...args) => (calls++, globalThis.JSON.stringify(...args)) };
    self.__codetrialEntry = (n) => { const before = calls; console.log(n, "x", { n }); return n + calls - before; };`,
    countOnce,
  );
  assert.deepEqual(
    [results[0].actual, results[0].output],
    [1, '1 x {"n":1}\n'],
  );
  // The built-in methods are taken before the answer runs, so one it put in
  // their place, or on a constructor it declared, is not called by a log.
  for (const [setup, logged, output] of [
    [
      `for (const [type, ...names] of [[String, "valueOf"], [Number, "valueOf"], [Boolean, "valueOf"],
        [Date, "getTime", "toISOString"], [Map, "entries"], [Set, "values"],
        [Object.getPrototypeOf(Int8Array), "values"], [Array, "toJSON"], [Object, "toJSON"]])
        for (const name of names) type.prototype[name] = () => { calls++; };`,
      'new String("s"), new Number(n), new Boolean(true), new Date(0), new Map([[n, n]]), new Set([n]), new Int8Array([n]), [n, { n }]',
      '"s" 1 true "1970-01-01T00:00:00.000Z" [[1,1]] [1] [1] [1,{"n":1}]\n',
    ],
    [
      `function Map() {} Map.prototype.entries = () => (calls++, []);
      function Set() {} Set.prototype.values = () => (calls++, []);
      function Date() {} Date.prototype.getTime = () => calls++;`,
      "new Map(), new Set(), new Date()",
      "[object] [object] {}\n",
    ],
  ]) {
    // runJsWorker reads the reply through JSON, which would call the answer's
    // toJSON; the page gets it by structured clone.
    let response;
    const worker = { postMessage: (message) => (response = message) };
    runInNewContext(
      jsWorkerSource(`let calls = 0;
      ${setup}
      self.__codetrialEntry = (n) => { const before = calls; console.log(${logged}); return n + calls - before; };`),
      { self: worker, performance },
    );
    worker.onmessage({ data: { name: "count", spec: countOnce } });
    assert.deepEqual(
      [response.results[0].actual, response.results[0].output],
      [1, output],
      setup,
    );
  }
  // An answer's own self would leave the runner nothing to answer on, but the
  // capture still does not stop the script before it.
  const self = {};
  runInNewContext(withOutputCapture("let self = 1;").code, { self });
  assert.equal(typeof self.__codetrialPrinted, "function");
});

test("JavaScript keeps what a console reference taken at the top level logs", () => {
  for (const setup of [
    "const log = console.log;",
    "const { log } = console;",
    "const log = console.log.bind(console);",
    // The capture reads console from the script's this, so the answer's own
    // console, not yet initialized when it runs, does not stop it.
    "const log = globalThis.console.log; const console = null;",
  ]) {
    // What the top level logs belongs to no case.
    const results = runJsWorker(
      `globalThis.console.log("top");\n${setup}\nself.__codetrialEntry = (n) => (log(n), n);`,
      {
        kind: "function",
        entry: "count",
        cases: [{ input: [1] }, { input: [2] }],
      },
    );
    assert.deepEqual(
      results.map(({ actual, output }) => [actual, output]),
      [
        [1, "1\n"],
        [2, "2\n"],
      ],
      setup,
    );
  }
});

test("the console capture keeps the answer's directives and lines", () => {
  const body =
    "\nself.strict = (function () { return this; })() === undefined;";
  const lines = /\r\n|[\n\r\u2028\u2029]/;
  for (const [code, strict] of [
    ['"use strict";', true],
    ["'use strict'\n", true],
    ['// note\n/* more\n */ "other"; "use strict"\n', true],
    ['"use strict" // on\n', true],
    ['"use strict" /* on */;', true],
    ['"use strict"\n++x;', true],
    ['"use strict"\n<!-- note\n', true],
    ['"use strict";\n--> note\n', true],
    // Labels that start with in or instanceof, one of them escaped.
    ['"use strict"\nin\u5e8f: ;', true],
    ['"use strict"\ninstanceofx: ;', true],
    ['"use strict"\nin\\u0061: ;', true],
    ['#!/usr/bin/env node\n"use strict";', true],
    // A string continued over a CRLF line break.
    ['"a\\\r\nb"; "use strict";', true],
    ['"use strict" + 1;', false],
    ['"use strict"\n+ 1;', false],
    ['"use strict"\n.length;', false],
    ['"use strict"\n[0];', false],
    ['x = "use strict";', false],
    ['// "use strict"\n', false],
    ["#!/usr/bin/env node\n", false],
    ["#!/usr/bin/env node\r\n", false],
  ]) {
    const { code: source, capture } = withOutputCapture(code + body);
    const self = {};
    runInNewContext(source, { self, x: 0 });
    assert.equal(self.strict, strict, code);
    assert.equal(typeof self.__codetrialPrinted, "function", code);
    assert.equal(
      source.split(lines).length,
      (code + body).split(lines).length,
      code,
    );
    // The columns it reports hold the capture and nothing else.
    const [line, from, to] = capture;
    const held = source.split(lines)[line - 1].slice(from - 1, to);
    assert.ok(held.startsWith(";{") && held.endsWith("}"), code);
    assert.equal(
      source.replace(held, ""),
      code + body,
      `${code}: only the capture is added`,
    );
  }
  // A hashbang and a directive may end on any line break JavaScript knows,
  // and the capture's line and column count them the same way.
  assert.deepEqual(
    withOutputCapture('#!x\r"use strict"\r\u2028y').capture.slice(0, 2),
    [2, 13],
  );
  // A parenthesis on the next line calls the string, so it is no directive.
  assert.deepEqual(
    withOutputCapture('"use strict"\n(0)').capture.slice(0, 2),
    [1, 1],
  );
  // A string that runs into another token on its line is no directive, and the
  // code stays the syntax error it was.
  assert.throws(
    () => runInNewContext(withOutputCapture('"use strict" x = 1;').code, {}),
    // Thrown from the context, so it is not this realm's SyntaxError.
    (error) => error.name === "SyntaxError",
  );
  // Neither a comment the code ends on nor a hashbang it is made of takes the
  // capture with it.
  for (const code of ["// note", "#!/usr/bin/env node"]) {
    const self = {};
    runInNewContext(withOutputCapture(code).code, { self });
    assert.equal(typeof self.__codetrialPrinted, "function", code);
  }
});

test("a frame inside the console capture names no line of the answer", () => {
  // The log that runs out of stack is the capture's, on the answer's first line.
  // An answer that sets its own prepareStackTrace gives call sites, not text.
  const body = `function count(n) {
  console.log(n);
  return count(n + 1);
}
self.__codetrialEntry = count;`;
  for (const [code, lines] of [
    [body, /[23]/],
    [`Error.prepareStackTrace = (_, frames) => frames;\n${body}`, /[34]/],
  ]) {
    let response;
    const self = {
      location: { href: "blob:worker" },
      postMessage: (message) => (response = message),
    };
    runInNewContext(
      jsWorkerSource(code),
      { self, performance },
      {
        filename: "blob:worker",
      },
    );
    self.onmessage({
      data: {
        name: "count",
        spec: countOnce,
        lines: code.split("\n").length,
        showLine: true,
        capture: withOutputCapture(code).capture,
      },
    });
    assert.match(
      response.results[0].error,
      new RegExp(`^RangeError: .* \\(line ${lines.source}\\)$`),
      code,
    );
  }
});

test("JavaScript stops converting what a case logs past the cut", () => {
  let response;
  let conversions = 0;
  const self = { postMessage: (message) => (response = message) };
  // Listing its keys is the start of converting it.
  const value = new Proxy(
    {},
    {
      ownKeys: () => (conversions++, ["x"]),
      getOwnPropertyDescriptor: () => ({
        value: "x".repeat(93),
        enumerable: true,
        configurable: true,
      }),
    },
  );
  const console = {};
  self.__codetrialEntry = (n) => {
    for (let i = 0; i < 1000; i++) console.log(value);
    return n;
  };
  runInNewContext(jsWorkerSource(), { self, performance, console });
  self.onmessage({
    data: {
      name: "count",
      spec: {
        kind: "function",
        entry: "count",
        cases: [{ input: [1] }, { input: [2] }],
      },
    },
  });
  // 102 characters a line, the object with its newline: the tenth passes the
  // 1003 UTF-16 units where the capture stops, so the page still sees that the
  // output was cut.
  assert.deepEqual(
    [...response.results].map(({ actual, output }) => [actual, output.length]),
    [
      [1, 1003],
      [2, 1003],
    ],
  );
  assert.equal(conversions, 20);
});

test("JavaScript builds no line once the output is full", () => {
  // The answer's own slice counts the strings logging cuts; once the page has
  // all it shows, a log costs no copy of what was kept. The last one it cuts is
  // the joined line, which holds each argument already cut: joined whole, a
  // string near the engine's longest would throw and fail the case.
  const results = runJsWorker(
    `const slice = String.prototype.slice;
    let slices = 0;
    let line;
    String.prototype.slice = function (...args) { slices++; line = this.length; return slice.apply(this, args); };
    self.__codetrialEntry = (n) => {
      console.log("a", "x".repeat(2000));
      const before = slices;
      for (let i = 0; i < 1000; i++) console.log(i);
      return [slices - before, line];
    };`,
    countOnce,
  );
  assert.deepEqual(results[0].actual, [0, "a ".length + 1003 + "\n".length]);
});

test("direct runner hosts share the browser's runnable spec builder", async () => {
  const production = await import("../../web/runners.js");
  assert.equal(runnerSpec, production.runnerSpec);
  const { loadJudges } = await import("../../scripts/dump-harness.mjs");
  assert.equal(
    loadJudges()["lowest-common-ancestor-of-a-binary-tree"]
      .originalTreeNodeError,
    ORIGINAL_TREE_NODE_ERROR,
  );
  const ancestor = JSON.parse(read("web/judges/shared-approver-lookup.json"));
  const custom = { input: [[10, 5, 20], 5, 20] };
  const labeled = { ...custom, label: "Chosen label" };
  const built = runnerSpec(ancestor, [custom, labeled]);
  assert.equal(built.originalTreeNodeError, ORIGINAL_TREE_NODE_ERROR);
  assert.equal(built.cases.length, ancestor.cases.length + 2);
  assert.equal(built.cases.at(-2).label, "Your case 1");
  assert.equal(built.cases.at(-1).label, "Chosen label");
  assert.equal(custom.label, undefined);
  assert.equal(ancestor.originalTreeNodeError, undefined);
  const allocated = runnerSpec({
    ...ancestor,
    argTypes: ["binaryTree"],
    originalTreeNodeError: ORIGINAL_TREE_NODE_ERROR,
  });
  assert.equal(allocated.originalTreeNodeError, null);
});
