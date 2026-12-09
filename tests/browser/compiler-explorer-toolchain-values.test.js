import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateHarness,
  ORIGINAL_TREE_NODE_ERROR,
  parseCompilerResults,
} from "../../web/compiler-explorer.js";
import { candidateSource, runCompiled } from "./source.js";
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

describe("toolchain harnesses: values", { concurrency: 4 }, () => {
  for (const [id, solution] of [
    [
      "reverse-words-in-a-string",
      candidateSource(
        "compiler-explorer-toolchain-values/reverse-words-in-a-string.c",
      ),
    ],
    [
      "valid-anagram",
      candidateSource("compiler-explorer-toolchain-values/valid-anagram.c"),
    ],
    [
      "longest-common-prefix",
      candidateSource(
        "compiler-explorer-toolchain-values/longest-common-prefix.c",
      ),
    ],
  ]) {
    it(
      `C ${id} harness accepts an in-place string solution`,
      { skip: noCc },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "codetrial-c-string-"));
        try {
          const source = join(dir, "solution.c");
          const binary = join(dir, "solution");
          writeFileSync(source, generateHarness("c", judges[id], solution));
          await run("cc", ["-std=c17", source, "-o", binary]);
          const parsed = parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          );
          assert.equal(parsed.setupError, undefined);
          assert.deepEqual(
            parsed.results.map((result) => result.actual),
            judges[id].cases.map((testCase) => testCase.expected),
          );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }

  for (const value of ["INFINITY", "-INFINITY", "NAN"]) {
    it(
      `C double harness preserves all cases when returning ${value}`,
      { skip: noCc },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "codetrial-c-double-"));
        try {
          const source = join(dir, "growth.c");
          const binary = join(dir, "growth");
          writeFileSync(
            source,
            generateHarness(
              "c",
              judges["powx-n"],
              `double growthOverPeriods(double x, int n) {
    if (n < 0) return ${value};
    double result = 1.0;
    for (int i = 0; i < n; i++) result *= x;
    return result;
}`,
            ),
          );
          await run("cc", ["-std=c17", source, "-o", binary]);
          const parsed = parseCompilerResults((await run(binary)).stdout);
          assert.equal(parsed.setupError, undefined);
          assert.deepEqual(
            parsed.results.map((result) => result.actual),
            [1024, 9.261000000000001, null, 1, null, null],
          );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }

  it(
    "C double array harness preserves finite elements beside non-finite values",
    { skip: noCc },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-c-double-array-"));
      try {
        const source = join(dir, "array.c");
        const binary = join(dir, "array");
        const spec = {
          kind: "function",
          entry: "numbers",
          paramNames: [],
          paramTypes: [],
          returnType: "double[]",
          cases: [{ input: [], expected: [1.25, null, null, null, 2.5] }],
        };
        writeFileSync(
          source,
          generateHarness(
            "c",
            spec,
            `double* numbers(int* returnSize) {
    static double values[] = {1.25, INFINITY, -INFINITY, NAN, 2.5};
    *returnSize = 5;
    return values;
}`,
          ),
        );
        await run("cc", ["-std=c17", source, "-o", binary]);
        const parsed = parseCompilerResults((await run(binary)).stdout);
        assert.equal(parsed.setupError, undefined);
        assert.deepEqual(
          parsed.results.map((result) => result.actual),
          [[1.25, null, null, null, 2.5]],
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "C Two Sum harness can produce passing Compiler Explorer JSON",
    { skip: noCc },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-c-"));
      try {
        const source = join(dir, "twosum.c");
        const binary = join(dir, "twosum");
        writeFileSync(
          source,
          generateHarness(
            "c",
            judges["two-sum"],
            candidateSource("compiler-explorer-toolchain-values/two-sum.c"),
          ),
        );
        await run("cc", ["-std=c17", source, "-o", binary]);
        assert.deepEqual(
          parseCompilerResults(
            (await run(binary, [], { encoding: "utf8" })).stdout,
          ).results.map((result) => result.actual),
          [
            [0, 1],
            [1, 2],
            [0, 1],
            [0, 2],
            [1, 2],
          ],
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // #945: what an answer prints must stay out of the results JSON, or every
  // result is lost. Returning n makes each case's value its own exponent.
  const exponents = (results, cases) =>
    assert.deepEqual(
      results.map((result) => result.actual),
      cases.map(({ input: [, n] }) => n),
    );

  for (const [name, id, solution, check] of [
    [
      "a returned value",
      "powx-n",
      `#include <stdio.h>
double growthOverPeriods(double x, int n) {
    printf("{debug x=%g n=%d}\\n", x, n);
    puts("[");
    return (double)n;
}`,
      exponents,
    ],
    [
      "a returned value after wprintf",
      "powx-n",
      `#include <wchar.h>
double growthOverPeriods(double x, int n) {
    wprintf(L"{debug x=%g n=%d}\\n", x, n);
    return (double)n;
}`,
      exponents,
    ],
    [
      "the original-node error",
      "lowest-common-ancestor-of-a-binary-tree",
      `#include <stdio.h>
#include <stdlib.h>
struct TreeNode* nearestSharedApprover(struct TreeNode* root, struct TreeNode* p, struct TreeNode* q) {
    printf("visit %d\\n", root ? root->val : -1);
    struct TreeNode* copy = calloc(1, sizeof(*copy));
    copy->val = p->val;
    return copy;
}`,
      (results, cases) =>
        assert.deepEqual(
          results.map((result) => result.error),
          cases.map(() => ORIGINAL_TREE_NODE_ERROR),
        ),
    ],
  ]) {
    it(
      `C harness keeps ${name} when the answer prints to stdout`,
      { skip: noCc },
      async () => check(await runJudge("c", id, solution), judges[id].cases),
    );
  }

  // #1007: the harness called dup, so an answer's dup replaced libc's or,
  // as a variable, did not compile.
  for (const [what, globals] of [
    ["defines its own dup", "int dup(int fd) { return -1; }"],
    ["has a global variable named dup", "int dup;"],
  ]) {
    it(
      `C harness keeps a returned value when the answer ${what}`,
      { skip: noCc },
      async () =>
        exponents(
          await runJudge(
            "c",
            "powx-n",
            `#include <wchar.h>
${globals}
double growthOverPeriods(double x, int n) {
    wprintf(L"{debug n=%d}\\n", n);
    return (double)n;
}`,
          ),
          judges["powx-n"].cases,
        ),
    );
  }

  // An atexit handler prints after the harness closed descriptor 1, so its
  // output is dropped; on a copy of the descriptor it followed the JSON.
  it(
    "C harness keeps a returned value when the answer prints at exit",
    { skip: noCc },
    async () =>
      exponents(
        await runJudge(
          "c",
          "powx-n",
          `#include <stdio.h>
#include <stdlib.h>
static void late(void) { printf("{debug at exit}\\n"); }
double growthOverPeriods(double x, int n) {
    static int registered;
    if (!registered++) atexit(late);
    return (double)n;
}`,
        ),
        judges["powx-n"].cases,
      ),
  );

  // A failed reopen keeps the results: a failing exit status would make the
  // page discard them.
  for (const [language, skip, solution] of [
    [
      "c",
      noCc,
      "double growthOverPeriods(double x, int n) { return (double)n; }",
    ],
    [
      "cpp",
      noGpp,
      "class Solution { public: double growthOverPeriods(double x, int n) { return (double)n; } };",
    ],
  ])
    it(
      `${language === "c" ? "C" : "C++"} harness keeps the results when stdout cannot be reopened`,
      { skip },
      async () =>
        exponents(
          await runCompiled(language, judges["powx-n"], solution, {
            transformHarness: (source) => {
              assert.ok(source.includes('freopen("/dev/null"'), source);
              return source.replace(
                'freopen("/dev/null"',
                'freopen("/nonexistent/null"',
              );
            },
          }),
          judges["powx-n"].cases,
        ),
    );

  // #981: wide output leaves C's stdout wide-oriented, where the bytes cout
  // writes afterwards are dropped. Unsynced streams buffer apart from stdout,
  // so what they hold must still land ahead of the JSON.
  const unsynced = "std::ios::sync_with_stdio(false); ";
  for (const [name, print] of [
    ["wprintf", 'wprintf(L"{debug x=%g n=%d}\\n", x, n);'],
    ["std::wcout", 'std::wcout << L"{debug n=" << n << L"}\\n";'],
    [
      "unsynced std::wcout",
      `${unsynced}std::wcout << L"{debug n=" << n << L"}\\n";`,
    ],
    [
      "unsynced std::cout",
      `${unsynced}std::cout << "{debug n=" << n << "}\\n";`,
    ],
    ["unsynced printf", `${unsynced}printf("{debug n=%d}\\n", n);`],
  ]) {
    it(
      `C++ harness keeps a returned value after ${name}`,
      { skip: noGpp },
      async () =>
        exponents(
          await runJudge(
            "cpp",
            "powx-n",
            `#include <cwchar>
class Solution {
public:
    double growthOverPeriods(double x, int n) {
        ${print}
        return (double)n;
    }
};`,
          ),
          judges["powx-n"].cases,
        ),
    );
  }

  for (const [what, globals] of [
    [
      "reuses its helper names",
      `int dup(int) { return -1; }
string jsonFragments(const vector<string>&) { return "[]"; }
int writeHarnessResults(const vector<string>&) { return 0; }`,
    ],
    // A global variable's name is not mangled, so it takes a C function's symbol.
    ["has a global variable named dup", "unordered_set<int> dup;"],
  ]) {
    it(
      `C++ harness keeps a returned value when the answer ${what}`,
      { skip: noGpp },
      async () =>
        exponents(
          await runJudge(
            "cpp",
            "powx-n",
            `#include <cwchar>
${globals}
class Solution {
public:
    double growthOverPeriods(double x, int n) {
        wprintf(L"{debug n=%d}\\n", n);
        return (double)n;
    }
};`,
          ),
          judges["powx-n"].cases,
        ),
    );
  }

  for (const [what, id, code] of [
    [
      "the JSON",
      "powx-n",
      "class Solution { public: double growthOverPeriods(double x, int n) { return x; } };",
    ],
    // Past the stream buffer fwrite comes back short and fclose still succeeds.
    [
      "a JSON larger than the stream buffer",
      "powx-n",
      "class Solution { public: double growthOverPeriods(double x, int n) { throw runtime_error(string(8192, 'x')); } };",
    ],
  ]) {
    it(
      `C++ harness fails the run when ${what} cannot be written`,
      { skip: noGpp || noDevFull },
      async () => assert.equal(await cppStatusOnFullStdout(id, code), 1),
    );
  }

  it(
    "C harness keeps trigraph sequences and control characters in candidate strings",
    { skip: noCc },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codetrial-c-"));
      // Symbols are in this problem's domain. Under -std=c17 "??!" read as
      // "|" and "??=" as "#", so the run was 7 and 5 rather than 5 and 4, and
      // a trailing "??/" read as a backslash that escaped the closing quote, so
      // the harness did not compile. Inside a string "??/" only escapes the
      // next character, which can leave the count unchanged. clang refuses
      // JSON's `\u0001` in C17; gcc accepts it.
      const counted = ["abc??!def", "ab??=cd", "ab??/", "a\u0001b"];
      // The echo also takes spellings no count would show: octal stopping at
      // three digits, and a typed backslash before "u0001" or a trigraph.
      const echoed = [...counted, "\u001f7", "\\u0001", "a\\??/b"];
      const results = async (name, spec, solution, texts) => {
        const source = join(dir, `${name}.c`);
        const binary = join(dir, name);
        const cases = texts.map((text) => ({ input: [text], expected: 0 }));
        writeFileSync(
          source,
          generateHarness("c", { ...spec, cases }, solution),
        );
        await run("cc", ["-std=c17", source, "-o", binary]);
        return parseCompilerResults(
          (await run(binary, [], { encoding: "utf8" })).stdout,
        ).results.map((result) => result.actual);
      };
      try {
        assert.deepEqual(
          await results(
            "distinct",
            judges["longest-substring-without-repeating-characters"],
            candidateSource(
              "compiler-explorer-toolchain-values/longest-substring-without-repeating-characters.c",
            ),
            counted,
          ),
          [5, 4, 3, 3],
        );
        // A count cannot tell "abc??!def" from "abc??@def"; a solution that
        // returns its input shows every byte arrived as typed.
        assert.deepEqual(
          await results(
            "echo",
            {
              kind: "function",
              entry: "echo",
              checker: "exact",
              paramNames: ["s"],
              paramTypes: ["string"],
              returnType: "string",
            },
            "char* echo(char* s) { return s; }",
            echoed,
          ),
          echoed,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // A newline or carriage return in a cell sat raw between quotes and ended the
  // character literal, so no compiled language built the harness. Surrounded
  // Regions hands its board back, so a solution that leaves it alone shows
  // every cell arrived as typed.
  const untouchedBoard = {
    c: "void backfillSealedPockets(char** board, int boardSize, int* boardColSize) {}",
    cpp: "class Solution {\npublic:\n    void backfillSealedPockets(vector<vector<char>>& board) {}\n};",
    java: "class Solution {\n    public void backfillSealedPockets(char[][] board) {}\n}",
  };

  const controlBoard = [
    ["X", "\n", "X"],
    ["\r", "\t", "\u0001"],
  ];

  for (const [language, skip] of [
    ["c", noCc],
    ["cpp", noGpp],
    ["java", noJava],
  ]) {
    it(
      `${language} harness hands control characters in a board over as typed`,
      { skip },
      async () => {
        const results = await runJudge(
          language,
          "surrounded-regions",
          untouchedBoard[language],
          [{ input: [controlBoard], expected: controlBoard }],
        );
        assert.deepEqual(
          results.map((result) => result.actual),
          [controlBoard],
        );
      },
    );
  }
});
