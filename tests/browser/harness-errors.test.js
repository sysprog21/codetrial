import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { webFile } from "./compiler-explorer-fixture.js";
import {
  candidateSource,
  compiledSkip,
  runJsWorker,
  pythonSkip,
  runCompiled,
  runPythonDriver,
} from "./source.js";

const fixtures = {
  java: {
    candidate: candidateSource("harness-errors/candidate.java"),
    counter: candidateSource("harness-errors/counter.java"),
  },
  python: {
    candidate: candidateSource("harness-errors/candidate.py"),
    counter: candidateSource("harness-errors/counter.py"),
  },
};
const message = "Returned graph must be a deep copy.";
function cRefusalMessages(compiled) {
  const harness = compiled.match(
    /^function cHarness\([\s\S]*?(?=^function cppHarness\()/m,
  );
  assert.ok(harness, "C harness source not found");

  // C writes errors to JSON, stores them for later, or returns them from a helper.
  const literals =
    /\b(?:json_string\(\s*(?:out|harnessOut)\s*,|error\s*=|return\s+)\s*"([^"\n]*)"/g;
  const messages = new Set(
    Array.from(harness[0].matchAll(literals), ([, text]) => text),
  );

  // cDeclaration writes the missing-node error directly into the result JSON.
  const formattedErrors =
    /\bfprintf\(harnessOut,\s*"[^\n]*?\\+"error\\+":\\+"([^"\\\n]*)\\+"/g;
  for (const [, text] of compiled.matchAll(formattedErrors))
    messages.add(text.replace("%d", "{value}"));

  // These refusals enforce limits specific to the C harness.
  for (const text of [
    "Out of memory while checking next pointers.",
    "Returned graph node IDs must be between 1 and 1023.",
    "Returned list must not have more nodes than the input.",
    "Returned tree must not have more than 100000 nodes.",
  ])
    messages.delete(text);
  return messages;
}

it("harness refusal literals agree across all five languages", () => {
  const runners = readFileSync(webFile("runners.js"), "utf8");
  const compiled = readFileSync(webFile("compiler-explorer.js"), "utf8");
  const templates = [
    ["JavaScript", runners, /\bthrow\s+new\s+TypeError/g],
    ["Python", runners, /\braise\s+_HarnessCheck/g],
    ["Java", compiled, /\bthrow\s+new\s+HarnessCheck/g],
    ["C++", compiled, /\bthrow\s+runtime_error/g],
  ];
  const messages = templates.map(([language, source, refusal]) => {
    // The shared original-node message is passed through the spec, not a literal.
    const literal =
      /\(\s*f?"([^"\n]*)"(?:\s*\+\s*(?:value|std::to_string\(value\))\s*\+\s*"([^"\n]*)")?\s*\)/;
    const matches = Array.from(
      source.matchAll(new RegExp(refusal.source + literal.source, "g")),
    );
    const sites = Array.from(source.matchAll(refusal)).length;
    assert.equal(
      matches.length,
      sites - 1,
      `${language} has a refusal the literal pattern cannot read`,
    );
    const texts = new Set(
      Array.from(matches, ([, first, last]) =>
        last === undefined ? first : first + "{value}" + last,
      ),
    );
    assert.ok(texts.size, `No refusal literals found for ${language}`);
    return [language, texts];
  });
  messages.push(["C", cRefusalMessages(compiled)]);
  const [[reference, expected], ...others] = messages;
  for (const [language, actual] of others) {
    assert.deepEqual(
      actual,
      expected,
      `${language} refusals differ from ${reference}`,
    );
  }
});

it("Java and Python harness templates raise no generic exception type", () => {
  assert.doesNotMatch(
    readFileSync(webFile("compiler-explorer.js"), "utf8"),
    /throw new (?:java\.lang\.)?(?:IllegalArgument|IllegalState|Runtime)Exception\(/,
  );
  assert.doesNotMatch(
    readFileSync(webFile("runners.js"), "utf8"),
    /\braise\s+(?!_HarnessCheck\(|KeyError\(entry\))\w+\(/,
  );
});

function runRefusalCases(language, code, spec) {
  if (language === "python") return runPythonDriver(code, spec).results;
  if (language !== "javascript") return runCompiled(language, spec, code);

  return runJsWorker(
    `${code}\nself.__codetrialEntry = harnessAnswers[${JSON.stringify(spec.entry)}];`,
    spec,
  );
}

describe("harness refusal messages", { concurrency: 4 }, () => {
  for (const [language, code] of [
    ["c", candidateSource("harness-errors/candidate.c")],
    ["cpp", candidateSource("harness-errors/candidate.cpp")],
    ["java", fixtures.java.candidate],
    ["javascript", candidateSource("harness-errors/candidate.js")],
    ["python", fixtures.python.candidate],
  ]) {
    const skip =
      language === "javascript"
        ? false
        : language === "python"
          ? pythonSkip()
          : compiledSkip(language);
    for (const [entry, type, wire, input, errors, expected] of [
      [
        "list",
        "ListNode",
        "linkedList",
        [7],
        ["Returned list must not reach a node twice."],
        [7],
      ],
      [
        "tree",
        "TreeNode",
        "binaryTree",
        [7],
        ["Returned tree must not reach a node twice."],
        [7],
      ],
      [
        "random",
        "Node",
        "randomList",
        [[7, null]],
        [
          "Returned list must be a deep copy.",
          "Returned list must not reach a node twice.",
          "Returned random pointer must stay inside the copied list.",
        ],
        [[7, null]],
      ],
      [
        "graph",
        "Node",
        "graphNode",
        [[]],
        ["Returned graph must be a deep copy."],
        [[]],
      ],
      [
        "next",
        "Node",
        "nextTree",
        [7, 7, 7],
        ["next pointers do not match the tree level order."],
        [[7], [7, 7]],
      ],
      [
        "prefix",
        "integer[]",
        undefined,
        [7],
        ["Return value must be an integer length for the kept prefix."],
        [7],
      ],
    ]) {
      it(
        `${language} ${entry} refusals report exact messages and retain valid answers`,
        { skip },
        async () => {
          const cases = Array.from(
            { length: errors.length + 1 },
            (_, mode) => ({
              input: [input, mode],
            }),
          );
          const nullControl = entry === "graph" || entry === "next";
          if (nullControl) cases.push({ input: [[], errors.length + 1] });
          const results = await runRefusalCases(language, code, {
            kind: "function",
            entry:
              language === "c" && entry === "random" ? "randomAnswer" : entry,
            paramNames: ["value", "mode"],
            paramTypes: [type, "integer"],
            argTypes: [wire, "integer"],
            returnType: entry === "prefix" ? "integer" : type,
            outputType: wire,
            ...(entry === "prefix" ? { outputPrefixParam: 0 } : {}),
            cases,
          });
          assert.equal(results.length, errors.length + 1 + Number(nullControl));
          errors.forEach((error, index) =>
            assert.equal(results[index].error, error),
          );
          assert.equal(results[errors.length].error, undefined);
          assert.deepEqual(results[errors.length].actual, expected);
          if (nullControl) {
            assert.equal(results.at(-1).error, undefined);
            assert.deepEqual(results.at(-1).actual, []);
          }
        },
      );
    }
  }
  for (const language of ["java", "python"]) {
    const skip = language === "java" ? compiledSkip(language) : pythonSkip();
    const run = async (spec, fixture) => {
      const code = fixtures[language][fixture];
      return language === "java"
        ? runCompiled(language, spec, code)
        : runPythonDriver(code, spec).results;
    };
    const prefix =
      language === "java" ? "java.lang.IllegalArgumentException" : "TypeError";
    // A Python error the candidate raised names its editor line (#783); the
    // Java harness names none.
    const at = (line, name) =>
      language === "python" ? ` (line ${line}, in ${name})` : "";
    it(
      `${language} preserves candidate exception identity and continues cases`,
      { skip },
      async () => {
        const results = await run(
          {
            kind: "function",
            entry: "inspect",
            paramNames: ["mode"],
            paramTypes: ["integer"],
            returnType: "integer",
            cases: [0, 1, 2].map((mode) => ({ input: [mode] })),
          },
          "candidate",
        );
        assert.equal(
          results[0].error,
          `${prefix}: ${message}${at(27, "inspect")}`,
        );
        assert.equal(
          results[1].error,
          `${language === "java" ? "HarnessCheck" : "_HarnessCheck"}: ${message}${at(29, "inspect")}`,
        );
        assert.equal(results[2].error, undefined);
        assert.equal(results[2].actual, 7);
      },
    );
    it(
      `${language} preserves constructor and method exceptions`,
      { skip },
      async () => {
        const results = await run(
          {
            kind: "class",
            className: "Counter",
            constructorArgTypes: ["integer"],
            methodReturnTypes: { inspect: "integer" },
            cases: [
              [0, 2],
              [2, 0],
              [2, 2],
            ].map(([constructor, method]) => ({
              input: [
                ["Counter", "inspect"],
                [[constructor], [method]],
              ],
            })),
          },
          "counter",
        );
        assert.equal(
          results[0].error,
          `${prefix}: ${message}${at(4, "__init__")}`,
        );
        assert.equal(
          results[1].error,
          `${prefix}: ${message}${at(8, "inspect")}`,
        );
        assert.equal(results[2].error, undefined);
        assert.deepEqual(results[2].actual, [null, 7]);
      },
    );
  }

  it(
    "Python retains refusal messages and recovers from candidate exits",
    { skip: pythonSkip() },
    () => {
      const reply = runPythonDriver(fixtures.python.candidate, {
        kind: "function",
        entry: "recover",
        paramNames: ["head", "mode"],
        paramTypes: ["ListNode", "integer"],
        argTypes: ["linkedList", "integer"],
        outputType: "linkedList",
        returnType: "ListNode",
        cases: [0, 1, 2, 3].map((mode) => ({ input: [[7], mode] })),
      });
      assert.equal(reply.setupError, undefined);
      assert.equal(reply.results.length, 4);
      assert.deepEqual(
        reply.results.map((result) => result.error),
        [
          "Returned list must not reach a node twice.",
          "SystemExit: 3 (line 69, in recover)",
          "_UnprintableError: <exception str() failed> (line 71, in recover)",
          undefined,
        ],
      );
      assert.deepEqual(reply.results.at(-1).actual, [7]);
    },
  );

  for (const [mode, expected] of [
    // Raised by the candidate on line 74, so each names that line.
    [
      4,
      "_ForgedHarnessCheck: Returned list must not reach a node twice. (line 74, in recover)",
    ],
    [5, "_BrokenHarnessCheck: <exception str() failed> (line 74, in recover)"],
    [6, "_ExitingHarnessCheck: <exception str() failed> (line 74, in recover)"],
  ]) {
    it(
      `Python subclasses of the harness check retain their identity (${mode})`,
      { skip: pythonSkip() },
      () => {
        const reply = runPythonDriver(fixtures.python.candidate, {
          kind: "function",
          entry: "recover",
          paramNames: ["head", "mode"],
          paramTypes: ["ListNode", "integer"],
          argTypes: ["linkedList", "integer"],
          outputType: "linkedList",
          returnType: "ListNode",
          cases: [0, mode, 3].map((value) => ({ input: [[7], value] })),
        });
        assert.equal(reply.setupError, undefined);
        assert.equal(reply.results.length, 3);
        assert.deepEqual(
          reply.results.map((result) => result.error),
          ["Returned list must not reach a node twice.", expected, undefined],
        );
        assert.deepEqual(reply.results.at(-1).actual, [7]);
      },
    );
  }

  for (const mode of [0, 1, 2]) {
    it(
      `Python harness messages ignore overridden str (${mode})`,
      { skip: pythonSkip() },
      () => {
        const reply = runPythonDriver(
          candidateSource("harness-errors/str-alias.py"),
          {
            kind: "function",
            entry: "inspect",
            paramNames: ["head", "mode"],
            paramTypes: ["ListNode", "integer"],
            argTypes: ["linkedList", "integer"],
            outputType: "linkedList",
            returnType: "ListNode",
            cases: [{ input: [[7], mode] }, { input: [[], mode] }],
          },
        );
        assert.equal(reply.setupError, undefined);
        assert.equal(reply.results.length, 2);
        assert.equal(
          reply.results[0].error,
          "Returned list must not reach a node twice.",
        );
        assert.equal(reply.results[1].error, undefined);
        assert.deepEqual(reply.results[1].actual, []);
      },
    );
  }
});
