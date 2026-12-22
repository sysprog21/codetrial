import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  runJudgeOutput,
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
  // The flushes before the JSON keep what the answer printed: without them it
  // is dropped with descriptor 1, which the harness closes and reopens on
  // /dev/null after the results.
  const printedFirst = (stdout) => {
    const printed = stdout.lastIndexOf("{debug");
    const results = stdout.indexOf('{"results"');
    assert.ok(
      printed >= 0 && printed < results,
      `answer output should precede the results: ${JSON.stringify(results < 0 ? stdout : stdout.slice(0, results + 12))}`,
    );
  };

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
    printf("{debug visit %d}\\n", root ? root->val : -1);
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
      async () => {
        const { results, stdout } = await runJudgeOutput("c", id, solution);
        check(results, judges[id].cases);
        printedFirst(stdout);
      },
    );
  }

  // #1007: the harness declares the POSIX names -std=c17 hides, so an answer's
  // own function replaces libc's or a global of that name does not compile.
  // dup is no longer called; fdopen and open_memstream still clash, so their
  // cases expect the compile error. They run even once the block stops
  // declaring them, so the #1007 follow-up turns them red until it drops them
  // here. A todo would do the same, but CI fails a run that leaves one unchecked.
  const stillClashes = ["fdopen", "open_memstream"];
  const posixBlock = generateHarness("c", judges["powx-n"], "").match(
    /hidden by -std=c17[\s\S]*?\*\/([\s\S]*?)\nstruct /,
  );
  assert.ok(posixBlock, "the C harness lost its POSIX prototype block");
  const posixNames = posixBlock[1].match(/\w+(?=\()/g) ?? [];
  for (const name of new Set(["dup", ...stillClashes, ...posixNames])) {
    const clashes = stillClashes.includes(name);
    for (const [what, globals] of [
      [`defines its own ${name}`, `int ${name}(int n) { return -1; }`],
      [`has a global variable named ${name}`, `int ${name};`],
    ])
      it(
        `C harness ${clashes ? "still fails to compile" : "keeps a returned value"} when the answer ${what}`,
        { skip: noCc },
        async () => {
          const run = runJudgeOutput(
            "c",
            "powx-n",
            `#include <wchar.h>
${globals}
double growthOverPeriods(double x, int n) {
    wprintf(L"{debug n=%d}\\n", n);
    return (double)n;
}`,
          );
          // gcc quotes with ‘’ under a UTF-8 locale and '' otherwise.
          const quoted = `[‘']${name}[’']`;
          if (clashes)
            return assert.rejects(run, (error) =>
              new RegExp(
                `conflicting types for ${quoted}|${quoted} (redeclared )?as different kind of symbol`,
              ).test(error.stderr),
            );
          const { results, stdout } = await run;
          exponents(results, judges["powx-n"].cases);
          printedFirst(stdout);
        },
      );
  }

  // What prints at exit comes after the harness gave descriptor 1 to
  // /dev/null, so it is dropped: on a copy of the descriptor it followed the
  // JSON, and with descriptor 1 left closed it landed in the next file opened.
  // The handler opens one, which must exist, showing it ran, and stay empty.
  for (const [what, language, skip, solution] of [
    [
      "an atexit handler",
      "c",
      noCc,
      (file) => `#include <stdio.h>
#include <stdlib.h>
static void late(void) { printf("{debug at exit}\\n"); fopen(${file}, "w"); }
double growthOverPeriods(double x, int n) {
    static int registered;
    if (!registered++) atexit(late);
    return (double)n;
}`,
    ],
    [
      "an atexit handler",
      "cpp",
      noGpp,
      (file) => `#include <cstdio>
#include <cstdlib>
static void late() { std::printf("{debug at exit}\\n"); std::fopen(${file}, "w"); }
class Solution {
public:
    double growthOverPeriods(double x, int n) {
        static bool registered = (std::atexit(late), true);
        return registered ? (double)n : 0;
    }
};`,
    ],
    [
      "a static destructor",
      "cpp",
      noGpp,
      (file) => `#include <cstdio>
struct Late {
    ~Late() { std::printf("{debug at exit}\\n"); std::fopen(${file}, "w"); }
};
static Late late;
class Solution {
public:
    double growthOverPeriods(double x, int n) { return (double)n; }
};`,
    ],
  ])
    it(
      `${language === "c" ? "C" : "C++"} harness drops what ${what} prints`,
      { skip },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "codetrial-at-exit-"));
        try {
          const file = join(dir, "late.txt");
          const { results, stdout } = await runJudgeOutput(
            language,
            "powx-n",
            solution(JSON.stringify(file)),
          );
          exponents(results, judges["powx-n"].cases);
          assert.ok(!stdout.includes("{debug at exit}"), stdout);
          assert.equal(readFileSync(file, "utf8"), "");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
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
      async () => {
        const { results, stdout } = await runJudgeOutput(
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
        );
        exponents(results, judges["powx-n"].cases);
        printedFirst(stdout);
      },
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

  // #991: each case gets what the answer printed while it ran, so a marker
  // that comes out ahead of the case's own output, or not at all, moves every
  // later case's output.
  const powCases = judges["powx-n"].cases;
  const byCase = (results, expected) =>
    assert.deepEqual(
      results.map((result) => result.output),
      powCases.map(({ input: [, n] }, index) => expected(n, index)),
    );
  for (const [language, what, code, skip, expected] of [
    [
      "c",
      "the answer",
      candidateSource("compiler-explorer-toolchain-values/prints-per-case.c"),
      noCc,
      (n, index) => [`line ${n}\n`, "no newline", undefined][index % 3],
    ],
    [
      "c",
      "a wide answer",
      candidateSource("compiler-explorer-toolchain-values/prints-wide.c"),
      noCc,
      (n) => `wide ${n}\n`,
    ],
    [
      "cpp",
      "the answer",
      candidateSource("compiler-explorer-toolchain-values/prints-per-case.cpp"),
      noGpp,
      (n, index) =>
        [`cout ${n}\n`, `printf ${n}`, `wcout ${n}\n`, `throw ${n}\n`][
          index % 4
        ],
    ],
    [
      "cpp",
      "a wide answer",
      candidateSource("compiler-explorer-toolchain-values/prints-wide.cpp"),
      noGpp,
      (n) => `wide ${n}\n`,
    ],
    [
      "java",
      "the answer",
      candidateSource(
        "compiler-explorer-toolchain-values/prints-per-case.java",
      ),
      noJava,
      (n, index) => [`line ${n}\n`, "no newline", `throw ${n}\n`][index % 3],
    ],
  ])
    it(
      `${language} harness gives each case what ${what} printed in it`,
      { skip },
      async () => byCase(await runJudge(language, "powx-n", code), expected),
    );

  for (const [language, code, skip] of [
    [
      "cpp",
      candidateSource("compiler-explorer-toolchain-values/prints-in-push.cpp"),
      noGpp,
    ],
    [
      "java",
      candidateSource("compiler-explorer-toolchain-values/prints-in-push.java"),
      noJava,
    ],
  ])
    it(
      `${language} class harness gives each case what its calls printed`,
      { skip },
      async () => {
        const { cases } = judges["min-stack"];
        assert.deepEqual(
          (await runJudge(language, "min-stack", code)).map(
            (result) => result.output,
          ),
          cases.map(
            ({ input: [methods, args] }) =>
              methods
                .map((method, index) =>
                  method === "push" ? `push ${args[index][0]}\n` : "",
                )
                .join("") || undefined,
          ),
        );
      },
    );

  it(
    "C harness ends a case it refuses before calling the answer",
    { skip: noCc },
    async () => {
      // The refusal breaks out of the case's block; its marker must not go
      // with it, or the next case's output would show on this one.
      const results = await runJudge(
        "c",
        "lowest-common-ancestor-of-a-binary-tree",
        `#include <stdio.h>
struct TreeNode* nearestSharedApprover(struct TreeNode* root, struct TreeNode* p, struct TreeNode* q) {
    printf("visit %d\\n", root->val);
    return root;
}`,
        [
          [[1], 7, 1],
          [[2], 2, 2],
        ].map((input) => ({ input })),
      );
      assert.equal(results[0].error, "Could not find tree node value 7.");
      assert.deepEqual(
        results.map((result) => result.output),
        [undefined, "visit 2\n"],
      );
    },
  );

  it(
    "Java harness keeps non-ASCII output where the runner's locale is ASCII",
    { skip: noJava },
    async () => {
      // There System.out writes "?" for every character it cannot encode. The
      // function and class harnesses each have a main of their own.
      for (const [id, code, actual] of [
        [
          "integer-to-roman",
          candidateSource(
            "compiler-explorer-toolchain-values/prints-non-ascii.java",
          ),
          "αβ café 😀",
        ],
        [
          "min-stack",
          candidateSource(
            "compiler-explorer-toolchain-values/prints-non-ascii-in-push.java",
          ),
        ],
      ]) {
        const [result] = await runCompiled(
          "java",
          { ...judges[id], cases: judges[id].cases.slice(0, 1) },
          code,
          { env: { LC_ALL: "C" } },
        );
        assert.match(result.output, /^(αβ café 😀\n)+$/, id);
        if (actual) assert.equal(result.actual, actual);
      }
    },
  );

  it(
    "Java harness runs an answer whose own System has no setOut",
    { skip: noJava },
    async () => {
      const [result] = await runCompiled(
        "java",
        { ...judges["powx-n"], cases: judges["powx-n"].cases.slice(0, 1) },
        `class System {
          static final java.io.PrintStream out = java.lang.System.out;
          static long nanoTime() { return java.lang.System.nanoTime(); }
        }
        class Solution { public double growthOverPeriods(double x, int n) { System.out.println("own"); return 1; } }`,
      );
      assert.deepEqual([result.actual, result.output], [1, "own\n"]);
    },
  );

  // A newer javac checks the syntax and the library against Java 8 when asked;
  // javac 8 has no such option and checks both by itself. One too new to know
  // Java 8 cannot tell, so it skips.
  for (const [id, solution] of [
    [
      "integer-to-roman",
      candidateSource(
        "compiler-explorer-toolchain-values/prints-non-ascii.java",
      ),
    ],
    [
      "min-stack",
      candidateSource(
        "compiler-explorer-toolchain-values/prints-non-ascii-in-push.java",
      ),
    ],
  ]) {
    it(`Java ${id} harness compiles on Java 8`, { skip: noJava }, async (t) => {
      const { stdout, stderr } = await run("javac", ["-version"]);
      const release = /^javac 1\.8/m.test(stdout + stderr)
        ? []
        : ["--release", "8"];
      const known = run("javac", [...release, "-version"]).then(
        () => true,
        () => false,
      );
      if (!(await known)) return t.skip("javac no longer compiles for Java 8");
      const dir = mkdtempSync(join(tmpdir(), "codetrial-java-8-"));
      try {
        const source = join(dir, "Main.java");
        writeFileSync(source, generateHarness("java", judges[id], solution));
        await run("javac", [...release, source]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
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
