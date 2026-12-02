import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  candidateSource,
  compiledSkip,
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
describe("harness refusal messages", { concurrency: 4 }, () => {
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
          const results = await run(
            {
              kind: "function",
              entry,
              paramNames: ["value", "mode"],
              paramTypes: [type, "integer"],
              argTypes: [wire, "integer"],
              returnType: entry === "prefix" ? "integer" : type,
              outputType: wire,
              ...(entry === "prefix" ? { outputPrefixParam: 0 } : {}),
              cases,
            },
            "candidate",
          );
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
        assert.equal(results[0].error, `${prefix}: ${message}`);
        assert.equal(
          results[1].error,
          `${language === "java" ? "HarnessCheck" : "_HarnessCheck"}: ${message}`,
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
        assert.equal(results[0].error, `${prefix}: ${message}`);
        assert.equal(results[1].error, `${prefix}: ${message}`);
        assert.equal(results[2].error, undefined);
        assert.deepEqual(results[2].actual, [null, 7]);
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
