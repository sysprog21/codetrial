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
const graphIdRange = "Returned graph node IDs must be between 1 and 1023.";
const compiledOriginalNodeMessage =
  /\$\{JSON\.stringify\(spec\.originalTreeNodeError\)\}/;

function assertSharedOriginalNodeRefusal(language, count) {
  assert.equal(
    count,
    1,
    language + " must use the shared original-node refusal once",
  );
}

function cStaticDefinitions(source) {
  return source.split(/(?=^static |^\$\{candidateCode\})/m);
}

function cJsonHelper(helpers, name) {
  return helpers.find((helper) =>
    helper.startsWith("static void " + name + "("),
  );
}

function cRefusalMessages(compiled) {
  const [harness] =
    compiled.match(/^function cHarness\([\s\S]*?(?=^function cppHarness\()/m) ??
    [];
  const [declarations] =
    compiled.match(
      /^function cDeclaration\([\s\S]*?(?=^function callParamNames\()/m,
    ) ?? [];
  assert.ok(harness && declarations, "C harness source not found");

  const unreadable = "C has a refusal the literal pattern cannot read";
  const errorField = /\berror\\+"\s*:/g;
  const directErrors = new RegExp(
    String.raw`\berror\\+":",\s*(\w+)\);\s*json_string\(\s*\1\s*,\s*(?:"([^"\n]*)"|error|(${compiledOriginalNodeMessage.source}))\s*\)`,
    "g",
  );
  const direct = Array.from(harness.matchAll(directErrors));
  assertSharedOriginalNodeRefusal(
    "C",
    direct.filter(([, , , shared]) => shared !== undefined).length,
  );
  assert.equal(
    direct.length,
    Array.from(harness.matchAll(errorField)).length,
    unreadable,
  );
  const messages = new Set(
    direct.map(([, , text]) => text).filter((text) => text !== undefined),
  );

  // Some JSON error sites write a message stored in the error variable.
  assert.doesNotMatch(
    harness,
    /\berror\s*=(?!=)(?!\s*(?:NULL\s*;|"[^"\n]*"\s*;|quad_tree_error\())/,
    unreadable,
  );
  const helpers = cStaticDefinitions(harness);
  for (const helper of helpers) {
    if (
      !/^static void json_\w+\(/.test(helper) ||
      !/\bjson_string\(\s*\w+\s*,\s*error\s*\)/.test(helper)
    )
      continue;
    for (const [, text] of helper.matchAll(/\berror\s*=\s*"([^"\n]*)"\s*;/g))
      messages.add(text);
  }

  const quadTreeError = helpers.find((helper) =>
    helper.startsWith("static const char* quad_tree_error("),
  );
  assert.ok(quadTreeError, "C quad-tree refusal helper not found");
  assert.match(
    cJsonHelper(helpers, "json_quad_tree") ?? "",
    /\berror\s*=\s*quad_tree_error\([\s\S]*?\bjson_string\(\s*\w+\s*,\s*error\s*\)/,
    "C quad-tree refusals no longer reach the JSON error field",
  );
  const returns = /\breturn\b(?:\s+(NULL|error|"[^"\n]*")\s*;)?|"[^"\n]*"/g;
  for (const [site, value] of quadTreeError.matchAll(returns)) {
    if (site.startsWith('"')) continue;
    assert.notEqual(value, undefined, unreadable);
    if (value.startsWith('"')) messages.add(value.slice(1, -1));
  }

  // cDeclaration writes the missing-node error directly into the result JSON.
  const formattedErrors =
    /\bfprintf\(\s*harnessOut\s*,\s*"\{\\+"actual\\+":null,\\+"error\\+":\\+"([^"\\\n]*)\\+"/g;
  const formatted = Array.from(declarations.matchAll(formattedErrors));
  assert.equal(
    formatted.length,
    Array.from(declarations.matchAll(errorField)).length,
    unreadable,
  );
  for (const [, text] of formatted) {
    assert.equal(text.split("%d").length, 2, unreadable);
    messages.add(text.replace("%d", "{value}"));
  }

  // These refusals enforce limits specific to the C harness.
  for (const text of [
    "Out of memory while checking next pointers.",
    "Returned graph node IDs must be between 1 and 1023.",
    "Returned list must not have more nodes than the input.",
    "Returned tree must not have more than 100000 nodes.",
  ])
    assert.ok(messages.delete(text), `C no longer reports: ${text}`);
  return messages;
}

function literalRefusals(language, source, refusal, originalNodeMessage) {
  // The shared original-node message is passed through the spec, not a literal.
  const literal =
    /\(\s*(f)?"([^"\n]*)"(?:\s*\+\s*(?:value|std::to_string\(value\))\s*\+\s*"([^"\n]*)")?\s*\)/;
  const matches = Array.from(
    source.matchAll(new RegExp(refusal.source + literal.source, "g")),
  );
  const sharedSites = Array.from(
    source.matchAll(
      new RegExp(
        refusal.source + "\\(\\s*" + originalNodeMessage.source + "\\s*\\)",
        "g",
      ),
    ),
  ).length;
  assertSharedOriginalNodeRefusal(language, sharedSites);
  const sites = Array.from(source.matchAll(refusal)).length;
  assert.equal(
    matches.length + sharedSites,
    sites,
    `${language} has a refusal the literal pattern cannot read`,
  );
  return new Set(
    matches.map(([, formatted, first, last]) => {
      if (language !== "Python" || !formatted) {
        // The outer template expands the quad-tree limit before the harness runs.
        assert.doesNotMatch(
          (first + (last ?? "")).replace("${MAX_QUAD_TREE_NODES}", ""),
          /\{/,
          language + " has a refusal with a literal placeholder",
        );
      }
      return last === undefined ? first : first + "{value}" + last;
    }),
  );
}

function assertRefusalParity(runners, compiled) {
  const templates = [
    [
      "JavaScript",
      runners,
      /\bthrow\s+new\s+TypeError/g,
      /spec\.originalTreeNodeError/,
    ],
    [
      "Python",
      runners,
      /\braise\s+_HarnessCheck/g,
      /spec\["originalTreeNodeError"\]/,
    ],
    [
      "Java",
      compiled,
      /\bthrow\s+new\s+HarnessCheck/g,
      compiledOriginalNodeMessage,
    ],
    ["C++", compiled, /\bthrow\s+runtime_error/g, compiledOriginalNodeMessage],
  ];
  const messages = templates.map(([language, ...args]) => [
    language,
    literalRefusals(language, ...args),
  ]);
  messages.push(["C", cRefusalMessages(compiled)]);
  for (const [language, texts] of messages)
    assert.ok(texts.size, `No refusal literals found for ${language}`);
  const [[reference, expected], ...others] = messages;
  for (const [language, actual] of others) {
    assert.deepEqual(
      actual,
      expected,
      `${language} refusals differ from ${reference}`,
    );
  }
}

const runners = readFileSync(webFile("runners.js"), "utf8");
const compiled = readFileSync(webFile("compiler-explorer.js"), "utf8");

it("harness refusal literals agree across all five languages", () => {
  assertRefusalParity(runners, compiled);
});

it("C helper checks ignore error handling after the candidate code", () => {
  const marker = "${candidateCode}";
  const extra = compiled.replace(
    marker,
    marker + '\nerror = "unrelated"; json_string(harnessOut, error);',
  );
  assert.notEqual(extra, compiled);
  assertRefusalParity(runners, extra);
});

it("C quad-tree refusal parity tolerates wrapping and shared wording", () => {
  const original = "Returned tree must not contain a cycle.";
  const wrapped = compiled.replace(
    'return "' + original + '"',
    'return\n    "' + original + '"',
  );
  assert.notEqual(wrapped, compiled);
  const renamed = "Cannot return a tree containing a cycle.";
  assert.ok(runners.includes(original) && wrapped.includes(original));
  assertRefusalParity(
    runners.replaceAll(original, renamed),
    wrapped.replaceAll(original, renamed),
  );
});

// Each row breaks one refusal and names the check that must catch it.
const refusalMutations = [
  [
    "C original-node refusal",
    "compiled",
    new RegExp(
      String.raw`\bjson_string\(\s*harnessOut\s*,\s*${compiledOriginalNodeMessage.source}\s*\)`,
      "g",
    ),
    "json_string(harnessOut, otherError)",
    "C must use the shared original-node refusal once",
  ],
  [
    "JavaScript original-node refusal",
    "runners",
    /new TypeError\(spec\.originalTreeNodeError\)/g,
    "new TypeError(requiresOriginal)",
    "JavaScript must use the shared original-node refusal once",
  ],
  [
    "Python original-node refusal",
    "runners",
    /_HarnessCheck\(spec\["originalTreeNodeError"\]\)/g,
    "_HarnessCheck(requires_original)",
    "Python must use the shared original-node refusal once",
  ],
  [
    "Java original-node refusal",
    "compiled",
    new RegExp(
      String.raw`new HarnessCheck\(${compiledOriginalNodeMessage.source}\)`,
      "g",
    ),
    "new HarnessCheck(otherError)",
    "Java must use the shared original-node refusal once",
  ],
  [
    "C++ original-node refusal",
    "compiled",
    new RegExp(
      String.raw`runtime_error\(${compiledOriginalNodeMessage.source}\)`,
      "g",
    ),
    "runtime_error(otherError)",
    "C++ must use the shared original-node refusal once",
  ],
  [
    "C json_string literal",
    "compiled",
    /\bjson_string\(\s*out\s*,\s*"Returned graph must start at node 1\."\s*\)/g,
    'json_string(out, "Returned graph must begin at node 1.")',
    "C refusals differ from JavaScript",
  ],
  [
    "C error assignment",
    "compiled",
    'error = "Returned list must be a deep copy."',
    'error = "Returned list must be a fresh copy."',
    "C refusals differ from JavaScript",
  ],
  [
    "C quad_tree_error return",
    "compiled",
    'return "Returned tree must not contain a cycle."',
    'return "Returned tree must not include a cycle."',
    "C refusals differ from JavaScript",
  ],
  [
    "C cDeclaration fprintf",
    "compiled",
    "Could not find tree node value %d.",
    "Could not locate tree node value %d.",
    "C refusals differ from JavaScript",
  ],
  [
    "C tree error output",
    "compiled",
    /\bjson_string\(\s*out\s*,\s*error\s*\)/g,
    'json_string(out, "Returned tree must not reach a node twice.")',
    "C no longer reports: Returned tree must not have more than 100000 nodes.",
    "json_tree",
  ],
  [
    "C cDeclaration literal placeholder",
    "compiled",
    "Could not find tree node value %d.",
    "Could not find tree node value {value}.",
    "C has a refusal the literal pattern cannot read",
  ],
  [
    "C cDeclaration repeated conversion",
    "compiled",
    "Could not find tree node value %d.",
    "Could not find tree node value %d %d.",
    "C has a refusal the literal pattern cannot read",
  ],
  [
    "C quad-tree error output",
    "compiled",
    /\bjson_string\(\s*out\s*,\s*error\s*\)/g,
    'json_string(out, "Returned tree must not reach a node twice.")',
    "C quad-tree refusals no longer reach the JSON error field",
    "json_quad_tree",
  ],
  ...[
    ["Python", "runners", 'f"Could not find tree node value {value}."'],
    [
      "JavaScript",
      "runners",
      '"Could not find tree node value " + value + "."',
    ],
    ["Java", "compiled", '"Could not find tree node value " + value + "."'],
    [
      "C++",
      "compiled",
      '"Could not find tree node value " + std::to_string(value) + "."',
    ],
  ].map(([language, source, expression]) => [
    language + " literal placeholder",
    source,
    expression,
    '"Could not find tree node value {value}."',
    language + " has a refusal with a literal placeholder",
  ]),
];

for (const [
  name,
  source,
  target,
  replacement,
  failure,
  helper,
] of refusalMutations) {
  it(`harness refusal parity detects a changed ${name}`, () => {
    const sources = { runners, compiled };
    const input = sources[source];
    const section = helper
      ? cJsonHelper(cStaticDefinitions(input), helper)
      : input;
    assert.ok(section, "mutation source section");
    assert.equal(section.split(target).length, 2, "one mutation site");
    const changed = section.replace(target, replacement);
    sources[source] = helper ? input.replace(section, () => changed) : changed;
    assert.throws(
      () => assertRefusalParity(sources.runners, sources.compiled),
      (error) => error.message.startsWith(failure),
    );
  });
}

it("Java and Python harness templates raise no generic exception type", () => {
  assert.doesNotMatch(
    compiled,
    /throw new (?:java\.lang\.)?(?:IllegalArgument|IllegalState|Runtime)Exception\(/,
  );
  assert.doesNotMatch(
    runners,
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
        language === "c"
          ? [
              message, // Original root.
              message, // Original neighbor.
              graphIdRange, // Root ID 1024.
              graphIdRange, // Neighbor ID 1024.
              "Returned graph has a NULL neighbor.",
              "Returned graph must not contain distinct nodes with the same ID.",
              "Returned graph must start at node 1.",
              graphIdRange, // Root ID 0.
              graphIdRange, // Neighbor ID 0.
            ]
          : [message],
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
