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
import {
  candidateSource,
  runCompiled,
  runJsWorker,
  runPythonDriver,
} from "./source.js";
import {
  judges,
  pinnedCase,
  rejectingLabels,
} from "./compiler-explorer-fixture.js";
import {
  run,
  noCc,
  noGpp,
  noJava,
  noPython,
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

// average-of-levels-in-binary-tree: each program in all five languages. The
// JavaScript row needs no compiler, so it checks the judge on any machine. The
// level mean is the level total over the node count.
// "int32" and "float32" keep the total in 32 bits, "wide" in a type that holds
// every sum, and "cents" rounds the wide mean to two decimals. "running",
// "scaled", "shares", "inverses" and "families" are correct like "wide": a
// running mean in two forms, and sums of each reading over the node count, of
// each reading times one over it, and of each parent's children total over it.
// "pairs" averages each parent's children and then those averages; "halves"
// does the same with the children's sum halved, a missing child counting as 0.
// "zerostop" fills one total per depth and takes the first total of 0 for the
// end of the tree; "restart" takes a total of 0 for a level not seen yet, so a
// level that begins with a 0 forgets it. JavaScript and Python have no 32-bit
// types, so they wrap or round by hand (`| 0`, Math.fround, a modulo, struct);
// C and C++ wrap with unsigned arithmetic because a signed overflow is
// undefined behavior.
const levelMeans = "average-of-levels-in-binary-tree";
const E = judges[levelMeans].entry;
const total = {
  js: (_, add, mean = "s / q.length") =>
    `function ${E}(root) { const out = []; let q = [root]; while (q.length) { let s = 0; const next = []; for (let i = 0; i < q.length; i++) { const t = q[i]; s = ${add}; if (t.left) next.push(t.left); if (t.right) next.push(t.right); } out.push(${mean}); q = next; } return out; }`,
  python: (init, add, mean = "s / len(q)") =>
    `import struct\ndef f32(x):\n    return struct.unpack('f', struct.pack('f', x))[0]\nclass Solution:\n    def ${E}(self, root):\n        out, q = [], [root]\n        while q:\n            s = ${init}\n            nxt = []\n            for i, t in enumerate(q):\n                s = ${add}\n                if t.left: nxt.append(t.left)\n                if t.right: nxt.append(t.right)\n            out.append(${mean})\n            q = nxt\n        return out\n`,
  c: (type, add, mean = "(double)s / size") =>
    `#include <stdlib.h>\ndouble* ${E}(struct TreeNode* root, int* returnSize) { struct TreeNode** q = malloc(sizeof *q * 10001); double* out = malloc(sizeof *out * 10001); int head = 0, tail = 0, n = 0; q[tail++] = root; while (head < tail) { int size = tail - head; ${type} s = 0; for (int i = 0; i < size; i++) { struct TreeNode* t = q[head++]; s = ${add}; if (t->left) q[tail++] = t->left; if (t->right) q[tail++] = t->right; } out[n++] = ${mean}; } free(q); *returnSize = n; return out; }\n`,
  cpp: (type, add, mean = "(double)s / size") =>
    `class Solution {\npublic:\n  vector<double> ${E}(TreeNode* root) { vector<double> out; queue<TreeNode*> q; q.push(root); while (!q.empty()) { int size = q.size(); ${type} s = 0; for (int i = 0; i < size; i++) { TreeNode* t = q.front(); q.pop(); s = ${add}; if (t->left) q.push(t->left); if (t->right) q.push(t->right); } out.push_back(${mean}); } return out; }\n};\n`,
  java: (type, add, mean = "(double) s / size") =>
    `class Solution {\n    public List<Double> ${E}(TreeNode root) {\n        List<Double> out = new ArrayList<>(); Queue<TreeNode> q = new LinkedList<>(); q.add(root);\n        while (!q.isEmpty()) { int size = q.size(); ${type} s = 0; for (int i = 0; i < size; i++) { TreeNode t = q.poll(); s = ${add}; if (t.left != null) q.add(t.left); if (t.right != null) q.add(t.right); } out.add(${mean}); }\n        return out; }\n}\n`,
};
// Per language, [type or start value, how `s` takes in a node, the mean when it
// is not a plain quotient] for each program.
const cSums = {
  int32: ["int", "(int)((unsigned)s + (unsigned)t->val)"],
  float32: ["float", "s + t->val"],
  wide: ["long long", "s + t->val"],
  running: ["double", "s + (t->val - s) / (i + 1)", "s"],
  shares: ["double", "s + (double)t->val / size", "s"],
  inverses: ["double", "s + t->val * (1.0 / size)", "s"],
  scaled: ["double", "s * i / (i + 1) + (double)t->val / (i + 1)", "s"],
  cents: [
    "long long",
    "s + t->val",
    "(long long)((double)s / size * 100 + (s < 0 ? -0.5 : 0.5)) / 100.0",
  ],
};
const sums = {
  js: {
    int32: ["", "(s + t.val) | 0"],
    float32: ["", "Math.fround(s + t.val)"],
    wide: ["", "s + t.val"],
    running: ["", "s + (t.val - s) / (i + 1)", "s"],
    shares: ["", "s + t.val / q.length", "s"],
    inverses: ["", "s + t.val * (1 / q.length)", "s"],
    scaled: ["", "(s * i) / (i + 1) + t.val / (i + 1)", "s"],
    cents: ["", "s + t.val", "Math.round((s / q.length) * 100) / 100"],
  },
  python: {
    int32: ["0", "(s + t.val + 2**31) % 2**32 - 2**31"],
    float32: ["0.0", "f32(s + t.val)"],
    wide: ["0", "s + t.val"],
    running: ["0.0", "s + (t.val - s) / (i + 1)", "s"],
    shares: ["0.0", "s + t.val / len(q)", "s"],
    inverses: ["0.0", "s + t.val * (1 / len(q))", "s"],
    scaled: ["0.0", "s * i / (i + 1) + t.val / (i + 1)", "s"],
    cents: ["0", "s + t.val", "round(s / len(q), 2)"],
  },
  c: cSums,
  // C++ rounds with std::round and shares every other row with C.
  cpp: {
    ...cSums,
    cents: [
      "long long",
      "s + t->val",
      "std::round((double)s / size * 100) / 100",
    ],
  },
  java: {
    int32: ["int", "s + t.val"],
    float32: ["float", "s + t.val"],
    wide: ["long", "s + t.val"],
    running: ["double", "s + (t.val - s) / (i + 1)", "s"],
    shares: ["double", "s + (double) t.val / size", "s"],
    inverses: ["double", "s + t.val * (1.0 / size)", "s"],
    scaled: ["double", "s * i / (i + 1) + (double) t.val / (i + 1)", "s"],
    cents: ["long", "s + t.val", "Math.round((double) s / size * 100) / 100.0"],
  },
};
// The sum over a level's parents of each children sum over `div`, over `count`:
// `div` is the children's count, 2 or 1, and `count` that of the parents or of
// the level's nodes.
const parent = {
  js: (div, count) =>
    `function ${E}(root) { const out = [root.val]; let q = [root]; while (true) { const next = []; const means = []; for (const t of q) { const kids = [t.left, t.right].filter(Boolean); if (kids.length) means.push(kids.reduce((a, k) => a + k.val, 0) / ${div}); next.push(...kids); } if (!next.length) return out; out.push(means.reduce((a, m) => a + m / ${count}, 0)); q = next; } }`,
  python: (div, count) =>
    `class Solution:\n    def ${E}(self, root):\n        out, q = [float(root.val)], [root]\n        while True:\n            nxt, means = [], []\n            for t in q:\n                kids = [k for k in (t.left, t.right) if k]\n                if kids: means.append(sum(k.val for k in kids) / ${div})\n                nxt += kids\n            if not nxt: return out\n            out.append(sum(m / ${count} for m in means))\n            q = nxt\n`,
  c: (div, count) =>
    `#include <stdlib.h>\ndouble* ${E}(struct TreeNode* root, int* returnSize) { struct TreeNode** q = malloc(sizeof *q * 10001); struct TreeNode** nx = malloc(sizeof *nx * 10001); double* out = malloc(sizeof *out * 10001); double* ms = malloc(sizeof *ms * 10001); int qn = 1, n = 0; q[0] = root; out[n++] = root->val; for (;;) { int nn = 0, m = 0; for (int i = 0; i < qn; i++) { struct TreeNode* t = q[i]; long long s = 0; int k = 0; if (t->left) { s += t->left->val; k++; nx[nn++] = t->left; } if (t->right) { s += t->right->val; k++; nx[nn++] = t->right; } if (k) ms[m++] = (double)s / ${div}; } if (!nn) break; double mean = 0; for (int i = 0; i < m; i++) mean += ms[i] / ${count}; out[n++] = mean; struct TreeNode** tmp = q; q = nx; nx = tmp; qn = nn; } free(q); free(nx); free(ms); *returnSize = n; return out; }\n`,
  cpp: (div, count) =>
    `class Solution {\npublic:\n  vector<double> ${E}(TreeNode* root) { vector<double> out{(double)root->val}; vector<TreeNode*> q{root}; for (;;) { vector<TreeNode*> nx; vector<double> ms; for (TreeNode* t : q) { long long s = 0; int k = 0; for (TreeNode* c : {t->left, t->right}) if (c) { s += c->val; k++; nx.push_back(c); } if (k) ms.push_back((double)s / ${div}); } if (nx.empty()) return out; double mean = 0; for (double m : ms) mean += m / ${count}; out.push_back(mean); q = nx; } }\n};\n`,
  java: (div, count) =>
    `class Solution {\n    public List<Double> ${E}(TreeNode root) {\n        List<Double> out = new ArrayList<>(); out.add((double) root.val); List<TreeNode> q = new ArrayList<>(); q.add(root);\n        while (true) { List<TreeNode> nx = new ArrayList<>(); List<Double> ms = new ArrayList<>(); for (TreeNode t : q) { long s = 0; int k = 0; for (TreeNode c : new TreeNode[] {t.left, t.right}) if (c != null) { s += c.val; k++; nx.add(c); } if (k > 0) ms.add((double) s / ${div}); } if (nx.isEmpty()) return out; double mean = 0; for (double m : ms) mean += m / ${count}; out.add(mean); q = nx; }\n    }\n}\n`,
};
// Every level's total and node count first, by walking the left subtree before
// the right one, then the means: `visit` takes in a node, and the means go on
// while `more` holds.
const depthFirst = {
  js: (visit, more) =>
    `function ${E}(root) { const sum = Array(10001).fill(0); const cnt = Array(10001).fill(0); const walk = (t, d) => { if (!t) return; ${visit} walk(t.left, d + 1); walk(t.right, d + 1); }; walk(root, 0); const out = []; for (let n = 0; ${more}; n++) out.push(sum[n] / cnt[n]); return out; }`,
  python: (visit, more) =>
    `class Solution:\n    def ${E}(self, root):\n        sum, cnt, out = [0] * 10001, [0] * 10001, []\n        def walk(t, d):\n            if not t: return\n            ${visit}\n            walk(t.left, d + 1)\n            walk(t.right, d + 1)\n        walk(root, 0)\n        n = 0\n        while ${more}:\n            out.append(sum[n] / cnt[n])\n            n += 1\n        return out\n`,
  c: (visit, more) =>
    `#include <stdlib.h>\nstatic void walk(struct TreeNode* t, int d, double* sum, int* cnt) { if (!t) return; ${visit} walk(t->left, d + 1, sum, cnt); walk(t->right, d + 1, sum, cnt); }\ndouble* ${E}(struct TreeNode* root, int* returnSize) { double* sum = calloc(10001, sizeof *sum); int* cnt = calloc(10001, sizeof *cnt); int n = 0; walk(root, 0, sum, cnt); while (${more}) { sum[n] /= cnt[n]; n++; } free(cnt); *returnSize = n; return sum; }\n`,
  cpp: (visit, more) =>
    `class Solution {\n  void walk(TreeNode* t, int d, vector<double>& sum, vector<int>& cnt) { if (!t) return; ${visit} walk(t->left, d + 1, sum, cnt); walk(t->right, d + 1, sum, cnt); }\npublic:\n  vector<double> ${E}(TreeNode* root) { vector<double> sum(10001); vector<int> cnt(10001); walk(root, 0, sum, cnt); int n = 0; while (${more}) { sum[n] /= cnt[n]; n++; } sum.resize(n); return sum; }\n};\n`,
  java: (visit, more) =>
    `class Solution {\n    double[] sum = new double[10001]; int[] cnt = new int[10001];\n    void walk(TreeNode t, int d) { if (t == null) return; ${visit} walk(t.left, d + 1); walk(t.right, d + 1); }\n    public List<Double> ${E}(TreeNode root) { walk(root, 0); List<Double> out = new ArrayList<>(); for (int n = 0; ${more}; n++) out.add(sum[n] / cnt[n]); return out; }\n}\n`,
};
// The two ways to take in a node: always add it, or start the level again
// whenever its total so far is 0.
const visits = (val) => ({
  add: `sum[d] += ${val}; cnt[d]++;`,
  restart: `if (sum[d] != 0) { sum[d] += ${val}; cnt[d]++; } else { sum[d] = ${val}; cnt[d] = 1; }`,
});
const visit = {
  js: visits("t.val"),
  python: {
    add: "sum[d] += t.val; cnt[d] += 1",
    restart:
      "sum[d], cnt[d] = (sum[d] + t.val, cnt[d] + 1) if sum[d] else (t.val, 1)",
  },
  c: visits("t->val"),
  cpp: visits("t->val"),
  java: visits("t.val"),
};
// How each language counts a parent's children, a level's parents and its nodes.
const counts = {
  js: ["kids.length", "means.length", "next.length"],
  python: ["len(kids)", "len(means)", "len(nxt)"],
  c: ["k", "m", "nn"],
  cpp: ["k", "ms.size()", "nx.size()"],
  java: ["k", "ms.size()", "nx.size()"],
};
const programs = (lang) => {
  const [kids, parents, nodes] = counts[lang];
  return {
    ...Object.fromEntries(
      Object.entries(sums[lang]).map(([kind, row]) => [
        kind,
        total[lang](...row),
      ]),
    ),
    pairs: parent[lang](kids, parents),
    halves: parent[lang](2, parents),
    families: parent[lang](1, nodes),
    zerostop: depthFirst[lang](visit[lang].add, "sum[n] != 0"),
    restart: depthFirst[lang](visit[lang].restart, "cnt[n] != 0"),
  };
};
const runMeans = {
  js: (code) =>
    runJsWorker(`${code}\n;self.__codetrialEntry = ${E};`, judges[levelMeans]),
  python: (code) => runPythonDriver(code, judges[levelMeans]).results,
  c: (code) => runJudge("c", levelMeans, code),
  cpp: (code) => runJudge("cpp", levelMeans, code),
  java: (code) => runJudge("java", levelMeans, code),
};

const maximum = "readings at the 32-bit maximum";
const uneven = "left-only and right-only parents";
const M = 2 ** 31 - 1;

// Each wrong program's answer on the cases that must reject it, and on no
// others. The answers tell apart programs that fail the same case.
const answers = {
  int32: { [maximum]: [M, -1, (3 * M - 2 ** 32) / 3] },
  float32: { [maximum]: [M + 1, M + 1, M + 1] },
  pairs: { [uneven]: [1, 0, 2, 4.75] },
  halves: { [maximum]: [M, M, 0.75 * M], [uneven]: [1, 0, 1, 3.25] },
  cents: { [uneven]: [1, 0, 2, 4.33] },
  zerostop: { [uneven]: [1] },
  restart: { [uneven]: [1, 0, 4, 13 / 3] },
};

// The correct programs, which every case must accept, however they round.
const correct = ["wide", "running", "scaled", "shares", "inverses", "families"];

// Exactly the cases listed for the program `name` reject `solve`, and it gives
// the listed answer on each; no case rejects a correct program.
const assertVerdict = (solve, name) => {
  const wrong = answers[name] ?? {};
  assert.deepEqual(
    rejectingLabels(levelMeans, solve),
    Object.keys(wrong),
    name,
  );
  for (const [label, answer] of Object.entries(wrong))
    assert.deepEqual(
      solve(...pinnedCase(levelMeans, label).input),
      answer,
      `${name}: "${label}"`,
    );
};

// The fixture helpers ask by input, so index a run's results by it.
const asSolve = (results) => {
  assert.equal(
    results.length,
    judges[levelMeans].cases.length,
    "the runner must answer every case once",
  );
  const byInput = new Map(
    judges[levelMeans].cases.map((row, i) => [
      JSON.stringify(row.input),
      results[i],
    ]),
  );
  return (...input) => {
    const result = byInput.get(JSON.stringify(input));
    assert.equal(result.error, undefined, JSON.stringify(input));
    return result.actual;
  };
};

describe("toolchain programs: level means", { concurrency: 4 }, () => {
  for (const [language, skip] of [
    ["js", false],
    ["python", noPython],
    ["c", noCc],
    ["cpp", noGpp],
    ["java", noJava],
  ]) {
    const code = programs(language);
    for (const name of [...Object.keys(answers), ...correct])
      it(`${language}: ${name}`, { skip }, async () =>
        assertVerdict(asSolve(await runMeans[language](code[name])), name),
      );
  }
});
