import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ALL_LANGUAGES,
  COMPILED_LANGUAGES,
  compilerType,
  generateHarness,
  harnessAvailability,
  harnessGap,
  languagesFor,
  nativeLiteral,
} from "../../web/compiler-explorer.js";
import { parseCandidateCase, runnerSpec } from "../../web/runners.js";
import { webFile, pageMap, judges } from "./compiler-explorer-fixture.js";

const sampleValues = {
  boolean: true,
  "character[][]": [["a", "b"], ["c"]],
  double: 1.5,
  "double[]": [1.5, 2.25],
  integer: 42,
  "integer[]": [1, 2, 3],
  "integer[][]": [[1, 2], [3]],
  "list<double>": [1.5, 2.25],
  "list<integer>": [1, 2, 3],
  "list<list<integer>>": [[1, 2], [3]],
  "list<list<string>>": [["ab"], ["cd", "ef"]],
  "list<string>": ["ab", "cd"],
  ListNode: [1, 2, 3],
  "ListNode[]": [[1, 2], [3]],
  string: "abc",
  "string[]": ["ab", "cd"],
  TreeNode: [1, null, 2],
};

test("type mapper covers bank function types for C, C++ and Java", () => {
  assert.equal(compilerType("integer[]", "c"), "int*");
  assert.equal(compilerType("string[]", "c"), "char**");
  assert.equal(compilerType("integer[]", "cpp"), "vector<int>");
  assert.equal(compilerType("integer[]", "java"), "int[]");
  assert.equal(
    compilerType("list<list<string>>", "cpp"),
    "vector<vector<string>>",
  );
  assert.equal(
    compilerType("list<list<string>>", "java"),
    "java.util.List<java.util.List<String>>",
  );

  for (const type of bankFunctionTypes()) {
    if (type === "void" || type === "Node") continue;
    assert.doesNotThrow(() => compilerType(type, "c"), `C type ${type}`);
    assert.doesNotThrow(() => compilerType(type, "cpp"), `C++ type ${type}`);
    assert.doesNotThrow(() => compilerType(type, "java"), `Java type ${type}`);
  }
});

test("literal emitter covers every non-void function type in the bank", () => {
  assert.equal(nativeLiteral([1, 2], "integer[]", "cpp"), "{1, 2}");
  assert.equal(nativeLiteral([1, 2], "integer[]", "c"), "{1, 2}");
  assert.equal(nativeLiteral([1, 2], "integer[]", "java"), "new int[]{1, 2}");
  assert.equal(
    nativeLiteral([["a"]], "character[][]", "java"),
    "new char[][]{new char[]{'a'}}",
  );
  assert.equal(
    nativeLiteral([1, null, 2], "TreeNode", "java"),
    "treeNode(new Integer[]{1, null, 2})",
  );
  assert.equal(nativeLiteral(2147483648, "double", "java"), "2147483648.0");
  assert.equal(nativeLiteral(1.5, "double", "java"), "1.5");
  assert.equal(nativeLiteral(1e21, "double", "java"), "1e+21");
  assert.equal(
    nativeLiteral([2, 0.5], "double[]", "java"),
    "new double[]{2.0, 0.5}",
  );

  for (const type of bankFunctionTypes()) {
    if (type === "void" || type === "Node") continue;
    const value = sampleValues[type];
    assert.notEqual(value, undefined, `missing sample for ${type}`);
    assert.doesNotThrow(
      () => nativeLiteral(value, type, "c"),
      `C literal ${type}`,
    );
    assert.doesNotThrow(
      () => nativeLiteral(value, type, "cpp"),
      `C++ literal ${type}`,
    );
    assert.doesNotThrow(
      () => nativeLiteral(value, type, "java"),
      `Java literal ${type}`,
    );
  }
  assert.throws(
    () => nativeLiteral([[2], [1]], "Node", "cpp"),
    /argTypes preparation/,
  );
});

test("C string literals hand the candidate's text over unchanged", () => {
  // `-std=c17` keeps trigraphs: "??!" would compile to "|". C++ and Java read
  // the JSON form as typed, so only C is escaped.
  assert.equal(nativeLiteral("abc??!def", "string", "c"), '"abc\\?\\?!def"');
  assert.equal(nativeLiteral(["ab??=cd"], "string[]", "c"), '{"ab\\?\\?=cd"}');
  assert.equal(nativeLiteral("abc??!def", "string", "cpp"), '"abc??!def"');
  assert.equal(nativeLiteral("abc??!def", "string", "java"), '"abc??!def"');
  // The escapes C shares with JSON keep their spelling.
  assert.equal(
    nativeLiteral('tab\tline\n"q"\\', "string", "c"),
    '"tab\\tline\\n\\"q\\"\\\\"',
  );
  // C17 refuses JSON's `\u0001` as a universal character name; octal stops at
  // three digits, so the "7" after `\u001f` stays its own character, and a
  // typed backslash before "u0001" is not read as an escape.
  assert.equal(nativeLiteral("a\u0001b", "string", "c"), '"a\\001b"');
  assert.equal(nativeLiteral("\u001f7", "string", "c"), '"\\0377"');
  assert.equal(nativeLiteral("\\u0001", "string", "c"), '"\\\\u0001"');
});

test("character literals spell control characters in octal", () => {
  // A raw newline or carriage return between quotes ends the literal in all
  // three languages; the escapes C, C++ and Java share keep their spelling.
  for (const language of ["c", "cpp", "java"]) {
    assert.equal(nativeLiteral("\n", "character", language), "'\\012'");
    assert.equal(nativeLiteral("\r", "character", language), "'\\015'");
    assert.equal(nativeLiteral("\u0000", "character", language), "'\\000'");
    assert.equal(nativeLiteral("'", "character", language), "'\\''");
    assert.equal(nativeLiteral("\\", "character", language), "'\\\\'");
    assert.equal(nativeLiteral("7", "character", language), "'7'");
    assert.equal(nativeLiteral("\t", "character", language), "'\\011'");
    assert.equal(nativeLiteral("\u0001", "character", language), "'\\001'");
    assert.equal(nativeLiteral(" ", "character", language), "' '");
  }
  assert.equal(
    nativeLiteral([["X", "\n"]], "character[][]", "c"),
    "{{'X', '\\012'}}",
  );
});

// What adding a case says about a character no compiled harness can pass on
// as typed, and the judges whose parameters hold strings at each depth.
const addCase = (id, input) =>
  parseCandidateCase(judges[id], JSON.stringify(input));

const addTrieWord = (word) =>
  addCase("implement-trie-prefix-tree", [
    ["CommandIndex", "insert"],
    [[], [word]],
  ]);

const HOLDS_NUL = `"\\u0000" (U+0000), which C and C++ read as the end of a string`;

const HOLDS_HALF_PAIR = `"\\ud800" (U+D800), which is half of a surrogate pair and does not compile in C or C++`;

const LONGEST = "longest-substring-without-repeating-characters";

// `\000` compiles, but C and C++ hand the solution a string that ends there, so
// the case would run on "a" alone and fail a correct solution.
test("an added string holding NUL is refused and named", () => {
  assert.throws(() => addCase(LONGEST, ["a\u0000b"]), {
    message: `Parameter 1 (s) holds ${HOLDS_NUL}.`,
  });
  // A typed backslash before "u0000" is text, not NUL.
  assert.deepEqual(addCase(LONGEST, ["\\u0000"]), ["\\u0000"]);
  // Word Search II takes a `string[]` of words, and Evaluate Division nests its
  // strings two lists deep.
  assert.throws(() => addCase("word-search-ii", [[["a"]], ["x", "a\u0000"]]), {
    message: `Parameter 2 (words) holds ${HOLDS_NUL}.`,
  });
  assert.throws(
    () => addCase("evaluate-division", [[["a", "b\u0000"]], [2], [["a", "b"]]]),
    { message: `Parameter 1 (pairs) holds ${HOLDS_NUL}.` },
  );
});

// JSON writes a lone surrogate as `\ud800`, a universal character name clang
// and gcc refuse in C and C++, so the whole run stops compiling.
test("an added string holding a lone surrogate is refused and named", () => {
  assert.throws(() => addCase(LONGEST, ["a\ud800b"]), {
    message: `Parameter 1 (s) holds ${HOLDS_HALF_PAIR}.`,
  });
  assert.throws(() => addCase("word-search-ii", [[["a"]], ["x", "a\ud800"]]), {
    message: `Parameter 2 (words) holds ${HOLDS_HALF_PAIR}.`,
  });
  // A whole pair is one character outside the Basic Multilingual Plane.
  assert.deepEqual(addCase(LONGEST, ["a\u{1F600}b"]), ["a\u{1F600}b"]);
});

// A NUL cell reaches a C solution as 0, but Surrounded Regions returns its
// board in place, and C's `json_char_matrix` prints that cell as "", so a
// correct solution is graded wrong.
test("an added character holding NUL is refused and named", () => {
  assert.throws(() => addCase("surrounded-regions", [[["X", "\u0000"]]]), {
    message: `Parameter 1 (board) holds ${HOLDS_NUL}.`,
  });
  assert.throws(() => addCase("word-search-ii", [[["a", "\u0000"]], ["ab"]]), {
    message: `Parameter 1 (board) holds ${HOLDS_NUL}.`,
  });
});

// A class operation's strings reach C++ through the same string literal.
test("an added class operation holding NUL or a lone surrogate is refused and named", () => {
  assert.throws(() => addTrieWord("a\u0000b"), {
    message: `Arguments for operation insert hold ${HOLDS_NUL}.`,
  });
  assert.throws(() => addTrieWord("a\ud800b"), {
    message: `Arguments for operation insert hold ${HOLDS_HALF_PAIR}.`,
  });
  assert.deepEqual(addTrieWord("\\u0000")[1][1], ["\\u0000"]);
});

test("harness generator builds one batched function harness", () => {
  const spec = judges["two-sum"];
  const c = generateHarness(
    "c",
    spec,
    `int* matchDisputedCharge(int* nums, int numsSize, int target, int* returnSize) {
    return NULL;
  }`,
  );
  const cpp = generateHarness(
    "cpp",
    spec,
    "class Solution { public: vector<int> matchDisputedCharge(vector<int>& nums, int target) { return {0, 1}; } };",
  );
  const java = generateHarness(
    "java",
    spec,
    "class Solution { public int[] matchDisputedCharge(int[] nums, int target) { return new int[]{0, 1}; } }",
  );

  assert.match(c, /#include <stdbool\.h>/);
  assert.match(
    c,
    /int\* matchDisputedCharge\(int\* nums, int numsSize, int target, int\* returnSize\)/,
  );
  assert.match(c, /json_int_array\(harnessOut, actual, returnSize\)/);
  assert.match(c, /results/);
  assert.match(cpp, /class Solution/);
  assert.match(cpp, /#include <unordered_map>/);
  assert.match(cpp, /set<ListNode\*> seen/);
  assert.match(cpp, /solution\.matchDisputedCharge\(nums, target\)/);
  assert.match(cpp, /chrono::steady_clock/);
  assert.match(cpp, /results/);
  assert.match(java, /class Main/);
  assert.match(java, /ListNode\(int val, ListNode next\)/);
  assert.match(java, /TreeNode\(int val, TreeNode left, TreeNode right\)/);
  assert.match(java, /Node\(int val, Node left, Node right, Node next\)/);
  assert.match(java, /solution\.matchDisputedCharge\(nums, target\)/);
  assert.match(java, /System\.nanoTime/);
  assert.match(java, /results/);
});

// A string answer holding a newline or a tab used to emit invalid JSON, so the
// whole run came back as "no JSON results" instead of a test failure. Same for
// a non-finite double, which has no JSON spelling at all.
test("generated harnesses emit JSON for control characters and non-finite doubles", () => {
  const spec = judges["two-sum"];
  const cpp = generateHarness("cpp", spec, "class Solution {};");
  const java = generateHarness("java", spec, "class Solution {}");

  assert.match(cpp, /c < 0x20/, "C++ must escape control characters");
  assert.match(cpp, /if \(!isfinite\(value\)\) return "null"/);
  assert.match(
    cpp,
    /setprecision\(17\)/,
    "6 significant digits mis-compares doubles",
  );
  assert.match(cpp, /#include <iomanip>/);
  assert.match(java, /c < 0x20/, "Java must escape control characters");
  assert.match(
    java,
    /Double\.isFinite\(value\) \? String\.valueOf\(value\) : "null"/,
  );
});

test("harness generator covers every function problem without network access", () => {
  for (const [id, spec] of Object.entries(judges)) {
    if (spec.kind !== "function") continue;
    // #945: the C harness buffers its results and writes them to descriptor 1
    // once, so what an answer prints cannot land inside them. Names that can
    // write to descriptor 1 may appear only in the fdopen prototype, the
    // harness's own stream, the flush of the answer's output before the first
    // case and after each, and the reopen of stdout on /dev/null at the end.
    // runnerSpec adds the original-node check the browser runs.
    const runnable = runnerSpec(spec);
    const c = generateHarness(
      "c",
      runnable,
      "int placeholder(void) { return 0; }",
    );
    const cStdout = c
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .match(
        /\w*\(?\bstdout\b|(?<![\w.])(?:v?w?printf|v?dprintf|puts|putw?char(?:_unlocked)?|write|fdopen|freopen|dup2?)\s*\(\d*/g,
      );
    assert.deepEqual(
      cStdout,
      [
        "fdopen(",
        "fdopen(1",
        "fflush(stdout",
        ...runnable.cases.map(() => "fflush(stdout"),
        "freopen(",
        "stdout",
      ],
      `C harness for ${id}`,
    );
    assertCaseEnds(
      c,
      runnable,
      `fputs(${CASE_END_C}, harnessStdout);`,
      `C harness for ${id}`,
    );
    const cpp = generateHarness("cpp", runnable, "class Solution {};");
    // #981: each C++ main returns through writeHarnessResults, which writes
    // the results on a stream of the harness's own.
    assert.match(
      cpp,
      /\n  return codetrial_harness::writeHarnessResults\(results\);\n\}$/,
      `C++ harness for ${id}`,
    );
    assertCaseEnds(
      cpp,
      runnable,
      "codetrial_harness::endCase();",
      `C++ harness for ${id}`,
    );
    assertCaseEnds(
      generateHarness("java", runnable, "class Solution {}"),
      runnable,
      `System.out.print(${CASE_END_C});`,
      `Java harness for ${id}`,
    );
  }
});

// The page splits what a compiled run printed at these markers, drops the
// piece from before the first case and hands the rest to the results in order,
// so one missing or extra marker gives every later case another case's output.
const CASE_END_C = '"\\037CT\\037"';
function assertCaseEnds(source, spec, statement, message) {
  assert.equal(
    source.split(statement).length - 1,
    spec.cases.length + 1,
    `${message}: one ${statement} before the cases and one per case`,
  );
}

test("harness generator covers every class problem without network access", () => {
  for (const [id, spec] of Object.entries(judges)) {
    if (spec.kind !== "class") continue;
    const runnable = runnerSpec(spec);
    const cpp = generateHarness("cpp", runnable, `class ${spec.className} {};`);
    assert.match(
      cpp,
      /\n  return codetrial_harness::writeHarnessResults\(results\);\n\}$/,
      `C++ class harness for ${id}`,
    );
    assertCaseEnds(
      cpp,
      runnable,
      "codetrial_harness::endCase();",
      `C++ class harness for ${id}`,
    );
    assertCaseEnds(
      generateHarness("java", runnable, `class ${spec.className} {}`),
      runnable,
      `System.out.print(${CASE_END_C});`,
      `Java class harness for ${id}`,
    );
    assert.throws(
      () => generateHarness("c", spec, ""),
      /Only function judges are supported for C/,
    );
  }
});

test("a candidate case without an expected value builds the C++ and Java class harnesses", () => {
  const spec = judges["min-stack"];
  const candidate = {
    label: "Your case 1",
    input: [
      [spec.className, "push", "getMin"],
      [[], [3], []],
    ],
  };
  // Asserted on the generated code, not on the absence of a JS expression that
  // was never going to appear in C++ or Java. What proves the contract was read
  // is that a value-returning method is serialized while a void one is not: the
  // fallback this replaces reads the expected value, which a candidate case
  // does not have, and would call every method a value.
  const serialized = {
    cpp: ["toJson(instance.getMin())", "instance.push(3);"],
    java: ["jsonAny(instance.getMin())", "instance.push(3);"],
  };
  for (const language of ["cpp", "java"]) {
    const harness = generateHarness(
      language,
      { ...spec, cases: [...spec.cases, candidate] },
      `class ${spec.className} {}`,
    );
    for (const fragment of serialized[language]) {
      assert.ok(
        harness.includes(fragment),
        `${language} must emit ${fragment}, which is the return type coming from the judge contract`,
      );
    }
    assert.ok(
      !harness.includes("jsonAny(instance.push(") &&
        !harness.includes("toJson(instance.push("),
      `${language} must not serialize a void method`,
    );
  }
});

test("harness generator handles output parameter and output prefix specs", () => {
  const merge = generateHarness(
    "cpp",
    judges["merge-sorted-array"],
    "class Solution { public: void spliceReadings(vector<int>& nums1, int m, vector<int>& nums2, int n) {} };",
  );
  const remove = generateHarness(
    "java",
    judges["remove-element"],
    "class Solution { public int dropMutedCode(int[] nums, int val) { return 0; } }",
  );
  const removeC = generateHarness(
    "c",
    judges["remove-element"],
    "int dropMutedCode(int* nums, int numsSize, int val) { return 0; }",
  );

  assert.match(merge, /solution\.spliceReadings\(nums1, m, nums2, n\)/);
  assert.match(merge, /auto actual = nums1/);
  assert.match(remove, /outputSize < 0 \|\| outputSize > nums\.length/);
  assert.match(remove, /int outputSize = solution\.dropMutedCode\(nums, val\)/);
  assert.match(remove, /Arrays\.copyOf\(nums, outputSize\)/);
  assert.match(
    removeC,
    /actualSize < 0 \|\| actualSize > numsSize[\s\S]*Return value must be an integer length for the kept prefix\./,
  );
});

test("class harness generator handles constructor, mutator, query, and tree constructor calls", () => {
  const minStack = generateHarness(
    "cpp",
    judges["min-stack"],
    "class BidLedger { public: BidLedger() {} void push(int) {} void pop() {} int top() { return 0; } int getMin() { return 0; } };",
  );
  const iterator = generateHarness(
    "java",
    judges["binary-search-tree-iterator"],
    "class OrderedCursor { OrderedCursor(TreeNode root) {} int next() { return 0; } boolean hasNext() { return false; } }",
  );

  assert.match(minStack, /BidLedger instance\{\}/);
  assert.match(minStack, /instance\.push\(-2\)/);
  assert.match(minStack, /instance\.pop\(\);\n    actual\.push_back\("null"\)/);
  assert.match(minStack, /actual\.push_back\(toJson\(instance\.getMin\(\)\)\)/);
  assert.match(
    iterator,
    /new OrderedCursor\(treeNode\(new Integer\[\]\{7, 3, 15, null, null, 9, 20\}\)\)/,
  );
  assert.match(iterator, /actual\.add\(jsonAny\(instance\.hasNext\(\)\)\)/);
});

test("harness generator prepares adapter arguments and mutable char matrices", () => {
  const cList = generateHarness(
    "c",
    judges["merge-two-sorted-lists"],
    "struct ListNode* interleaveEvents(struct ListNode* list1, struct ListNode* list2) { return list1; }",
  );
  const cTree = generateHarness(
    "c",
    judges["lowest-common-ancestor-of-a-binary-tree"],
    "struct TreeNode* nearestSharedApprover(struct TreeNode* root, struct TreeNode* p, struct TreeNode* q) { return p; }",
  );
  const cSurrounded = generateHarness(
    "c",
    judges["surrounded-regions"],
    "void backfillSealedPockets(char** board, int boardSize, int* boardColSize) {}",
  );
  const cycle = generateHarness(
    "cpp",
    judges["linked-list-cycle"],
    "class Solution { public: bool hasHandoffLoop(ListNode* head) { return head != nullptr; } };",
  );
  const lca = generateHarness(
    "java",
    judges["lowest-common-ancestor-of-a-binary-tree"],
    "class Solution { public TreeNode nearestSharedApprover(TreeNode root, TreeNode p, TreeNode q) { return p; } }",
  );
  const surrounded = generateHarness(
    "java",
    judges["surrounded-regions"],
    "class Solution { public void backfillSealedPockets(char[][] board) {} }",
  );
  const randomList = generateHarness(
    "cpp",
    judges["copy-list-with-random-pointer"],
    "class Solution { public: Node* snapshotOutline(Node* head) { return head; } };",
  );
  const cRandomList = generateHarness(
    "c",
    judges["copy-list-with-random-pointer"],
    "struct Node* snapshotOutline(struct Node* head) { return head; }",
  );
  const graph = generateHarness(
    "java",
    judges["clone-graph"],
    "class Solution { public Node replicateTopology(Node node) { return node; } }",
  );
  const cGraph = generateHarness(
    "c",
    judges["clone-graph"],
    "struct Node* replicateTopology(struct Node* s) { return s; }",
  );
  const nextTree = generateHarness(
    "cpp",
    judges["populating-next-right-pointers-in-each-node-ii"],
    "class Solution { public: Node* linkRowNeighbors(Node* root) { return root; } };",
  );
  const quadTree = generateHarness(
    "cpp",
    judges["construct-quad-tree"],
    "class Solution { public: Node* buildTileTree(vector<vector<int>>& grid) { return new Node(grid[0][0], true); } };",
  );
  const cQuadTree = generateHarness(
    "c",
    judges["construct-quad-tree"],
    "struct Node* buildTileTree(int** grid, int gridSize, int* gridColSize) { return NULL; }",
  );
  const javaQuadTree = generateHarness(
    "java",
    judges["construct-quad-tree"],
    "class Solution { public Node buildTileTree(int[][] grid) { return new Node(grid[0][0], true); } }",
  );

  assert.match(cList, /interleaveEvents\(list1, list2\)/);
  assert.doesNotMatch(cList, /interleaveEvents\(list1, list1Size/);
  assert.match(cTree, /nearestSharedApprover\(root, p, q\)/);
  assert.match(cTree, /findTreeNode\(root, 5\)/);
  assert.match(
    cSurrounded,
    /backfillSealedPockets\(board, boardSize, boardColSize\)/,
  );
  assert.match(
    cSurrounded,
    /json_char_matrix\(harnessOut, board, boardSize, boardColSize\)/,
  );
  assert.match(cycle, /ListNode\* head = listNode\(\{3, 2, 0, -4\}, 1\)/);
  assert.match(cycle, /solution\.hasHandoffLoop\(head\)/);
  assert.doesNotMatch(cycle, /solution\.hasHandoffLoop\(head, pos\)/);
  assert.match(lca, /TreeNode p = findTreeNode\(root, 5\)/);
  assert.match(lca, /solution\.nearestSharedApprover\(root, p, q\)/);
  assert.match(
    surrounded,
    /char\[\]\[\] board = new char\[\]\[\]\{new char\[\]\{'X', 'X', 'X', 'X'\}/,
  );
  assert.match(surrounded, /jsonAny\(actual\)/);
  assert.match(randomList, /\{13, 0\}, \{11, 4\}, \{10, 2\}, \{1, 0\}/);
  assert.match(randomList, /\{3, nullopt\}/);
  assert.match(randomList, /Returned list must be a deep copy/);
  assert.match(
    randomList,
    /Returned random pointer must stay inside the copied list/,
  );
  assert.match(randomList, /set<Node\*> seen/);
  assert.match(cRandomList, /Returned list must be a deep copy/);
  assert.match(
    cRandomList,
    /Returned random pointer must stay inside the copied list/,
  );
  // The browser runners serialize the same list, once in JavaScript and once
  // in Python, and have to refuse the same pointer before indexing it.
  const runners = readFileSync(webFile("runners.js"), "utf8");
  assert.match(
    runners,
    /item\.random != null && !seen\.has\(item\.random\)\) throw new TypeError\("Returned random pointer must stay inside the copied list\."\)/,
  );
  assert.match(
    runners,
    /node\.random is not None and id\(node\.random\) not in seen:\n\s+raise _HarnessCheck\("Returned random pointer must stay inside the copied list\."\)/,
  );
  assert.match(graph, /Returned graph must be a deep copy/);
  assert.match(cGraph, /Returned graph must be a deep copy/);
  assert.match(nextTree, /next pointers do not match the tree level order/);
  assert.match(quadTree, /quadTreeToJson\(actual\)/);
  assert.match(quadTree, /topLeft/);
  assert.match(cQuadTree, /json_quad_tree\(harnessOut, actual\)/);
  assert.match(javaQuadTree, /quadTreeJson\(\(Node\) actual\)/);
});

function bankFunctionTypes() {
  const types = new Set();
  for (const spec of Object.values(judges)) {
    if (spec.kind !== "function") continue;
    for (const type of spec.paramTypes) types.add(type);
    types.add(spec.returnType);
  }
  return [...types].sort();
}

test("a class-style judge withholds C, and says why", () => {
  assert.equal(judges["lru-cache"].kind, "class");
  assert.deepEqual(
    languagesFor(judges["lru-cache"]),
    ALL_LANGUAGES.filter((one) => one !== "c"),
  );
  assert.deepEqual(harnessAvailability("c", judges["lru-cache"]), {
    message: harnessGap("c", judges["lru-cache"]),
    reason: "class problem",
  });
  assert.match(
    harnessGap("c", judges["lru-cache"]),
    /only builds function judges/,
  );
  assert.equal(harnessGap("cpp", judges["lru-cache"]), null);
});

test("C is offered only once a function-style judge is known", () => {
  assert.equal(judges["two-sum"].kind, "function");
  assert.deepEqual(languagesFor(judges["two-sum"]), ALL_LANGUAGES);
  assert.deepEqual(
    languagesFor(null),
    ALL_LANGUAGES.filter((one) => one !== "c"),
  );
  assert.deepEqual(harnessAvailability("c", null), {
    message: harnessGap("c", null),
    reason: "waiting for judge",
  });
  assert.match(harnessGap("c", null), /only after function-style tests load/);
});

test("disabled compiled runners withhold their languages for every judge", () => {
  // The module reads the runtime config on every call, as the page's own
  // /runtime-config.js would leave it on a server with the runs turned off.
  const previous = globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED;
  globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED = false;
  try {
    for (const spec of [null, judges["two-sum"], judges["lru-cache"]]) {
      assert.deepEqual(languagesFor(spec), ["python", "javascript"]);
      for (const language of COMPILED_LANGUAGES) {
        assert.deepEqual(harnessAvailability(language, spec), {
          message: harnessGap(language, spec),
          reason: "disabled by server",
        });
        assert.match(harnessGap(language, spec), /disabled by this server/);
      }
      const available =
        spec?.kind === "function"
          ? ALL_LANGUAGES
          : ALL_LANGUAGES.filter((language) => language !== "c");
      assert.deepEqual(languagesFor(spec, false), available);
      for (const language of available) {
        assert.equal(harnessGap(language, spec, false), null);
      }
      if (!available.includes("c"))
        assert.match(harnessGap("c", spec, false), /function/);
    }
  } finally {
    if (previous === undefined)
      delete globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED;
    else globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED = previous;
  }
});

test("execution-disabled languages have starter code for every problem", () => {
  for (const [id, spec] of Object.entries(judges)) {
    const problem = JSON.parse(
      readFileSync(webFile(`problems/${pageMap[id].page}.json`), "utf8"),
    );
    for (const language of languagesFor(spec, false))
      assert.equal(
        typeof problem.starterCode[language],
        "string",
        `${id}: ${language}`,
      );
  }
});
