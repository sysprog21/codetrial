import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateHarness,
  harnessLineOffset,
  mapCompilerResponse,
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

/// What the page shows when javac refuses the harness around `code`.
async function javacError(spec, code) {
  const dir = mkdtempSync(join(tmpdir(), "codetrial-javac-"));
  try {
    const source = join(dir, "Main.java");
    writeFileSync(source, generateHarness("java", spec, code));
    const { stderr } = await run("javac", [source]).then(
      () => assert.fail("javac accepted the answer"),
      (error) => error,
    );
    return mapCompilerResponse(
      {
        didExecute: false,
        buildResult: { stderr: stderr.replaceAll(source, "<source>") },
      },
      {
        offset: harnessLineOffset("java", spec),
        lineCount: code.split("\n").length,
      },
    ).setupError;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("toolchain harnesses: class judges", { concurrency: 4 }, () => {
  for (const [title, skip, language, id, candidate] of [
    [
      "C Merge k Sorted Lists harness can produce passing Compiler Explorer JSON",
      noCc,
      "c",
      "merge-k-sorted-lists",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/merge-k-sorted-lists.c",
      ),
    ],
    [
      "C Construct Quad Tree harness can produce passing Compiler Explorer JSON",
      noCc,
      "c",
      "construct-quad-tree",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/construct-quad-tree.c",
      ),
    ],
    [
      "C++ BidLedger class harness can produce passing Compiler Explorer JSON",
      noGpp,
      "cpp",
      "min-stack",
      candidateSource("compiler-explorer-toolchain-class-judges/min-stack.cpp"),
    ],
    [
      "Java OrderedCursor class harness can produce passing Compiler Explorer JSON",
      noJava,
      "java",
      "binary-search-tree-iterator",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/binary-search-tree-iterator.java",
      ),
    ],
    [
      "Java function harness runs an answer that starts with imports",
      noJava,
      "java",
      "two-sum",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/two-sum-imports.java",
      ),
    ],
    [
      "Java class harness runs an answer that starts with imports",
      noJava,
      "java",
      "lru-cache",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/lru-cache-imports.java",
      ),
    ],
    [
      "C++ Construct Quad Tree harness can produce passing Compiler Explorer JSON",
      noGpp,
      "cpp",
      "construct-quad-tree",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/construct-quad-tree.cpp",
      ),
    ],
    [
      "C++ ThumbnailStore class harness supports standard list-based solutions",
      noGpp,
      "cpp",
      "lru-cache",
      candidateSource("compiler-explorer-toolchain-class-judges/lru-cache.cpp"),
    ],
    [
      "C++ EventQueue original class judge runs end to end",
      noGpp,
      "cpp",
      "fixed-capacity-ring-buffer",
      candidateSource(
        "compiler-explorer-toolchain-class-judges/fixed-capacity-ring-buffer.cpp",
      ),
    ],
  ])
    it(title, { skip }, async () => {
      const results = await runJudge(language, id, candidate);
      assert.deepEqual(
        results.map((result) => result.actual),
        judges[id].cases.map((testCase) => testCase.expected),
      );
    });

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

  for (const imports of ["import java.awt.List;", "import java.awt.*;"])
    it(
      `Java harness runs an answer with ${imports}`,
      { skip: noJava },
      async () => {
        const spec = judges["word-break"];
        const code = `${imports}
class Solution {
    public boolean ${spec.entry}(String s, java.util.List<String> words) {
        boolean[] ends = new boolean[s.length() + 1];
        ends[0] = true;
        for (int i = 0; i < s.length(); i++)
            for (String word : words)
                if (ends[i] && s.startsWith(word, i)) ends[i + word.length()] = true;
        return ends[s.length()];
    }
}`;
        assert.deepEqual(
          (await runJudge("java", "word-break", code)).map((r) => r.actual),
          spec.cases.map((testCase) => testCase.expected),
        );
      },
    );

  // javac ends a line at CR, LF or both, and nowhere else.
  it("Java harness reads line ends above and after imports as javac does", () => {
    const harness = (code) => generateHarness("java", judges["two-sum"], code);
    assert.match(
      harness("// a\u2028import java.awt.List;\nclass Solution {}"),
      /^import java\.util\.\*;class ListNode/,
    );
    assert.match(
      harness("import java.util.*\r\nclass Solution {}"),
      /\*class ListNode .*\}\r\nclass Solution/,
    );
  });

  // The node types share a line with the answer's last import, so javac's
  // excerpt of that line carries them too.
  for (const [what, id, code, location] of [
    [
      "a mistyped import",
      "two-sum",
      "import java.util.*;\nimport java.utl.*;\nclass Solution {}",
      "<source>:2: error: package java.utl does not exist\nimport java.utl.*;\n",
    ],
    [
      "a mistyped import in a class problem",
      "lru-cache",
      "import java.utl.*;\nclass ThumbnailStore {}",
      "<source>:1: error: package java.utl does not exist\nimport java.utl.*;\n",
    ],
    [
      "an import with no semicolon",
      "two-sum",
      "import java.util.*\nclass Solution {}",
      "<source>:1: error: ';' expected\nimport java.util.*\n                  ^\n",
    ],
    [
      "a class on the line of a tab-indented import",
      "two-sum",
      "\timport java.util.*; class Solution { Foo x; }",
      "<source>:1: error: cannot find symbol\n\timport java.util.*; class Solution { Foo x; }\n\t                                     ^\n",
    ],
    [
      "a node type the answer defines again",
      "two-sum",
      "import java.util.*;\n\nclass Node {}\nclass Solution {}",
      "<source>:3: error: duplicate class: Node\nclass Node {}\n^\n",
    ],
  ])
    it(
      `javac's error for ${what} cites the answer`,
      { skip: noJava },
      async () => {
        const error = await javacError(judges[id], code);
        const start = error.indexOf("<source>");
        assert.equal(error.slice(start, start + location.length), location);
      },
    );

  // 2147483648 is a valid double but too large for an int, and javac refuses
  // it as an int literal even when the variable it initializes is a double.
  it(
    "Java harness passes a whole-number double past the int range",
    { skip: noJava },
    async () => {
      const spec = judges["powx-n"];
      const results = await runCompiled(
        "java",
        {
          ...spec,
          cases: [{ label: "Your case 1", input: [2147483648, 1] }],
        },
        `class Solution {
    public double ${spec.entry}(double x, int n) { return x; }
}`,
      );
      assert.deepEqual(
        results.map((result) => result.actual),
        [2147483648],
      );
    },
  );
});
