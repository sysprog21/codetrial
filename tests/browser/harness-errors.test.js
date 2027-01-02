import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  candidateSource,
  compiledSkip,
  functionBody,
  read,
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

const candidateMarker = "${candidateCode}";
const cUnreadable = "C has a refusal the literal pattern cannot read";
const cPlaceholder = "C has a refusal with a literal placeholder";
const quadRouteFailure =
  "C quad-tree refusals no longer reach the JSON error field";
const quadRecursionFailure = "C quad-tree recursion must propagate refusals";
const quadSignature = "static void json_quad_tree(";
const quadErrorSignature = "static const char* quad_tree_error(";
const nextMemory = "Out of memory while checking next pointers.";
const treeLimit = "Returned tree must not have more than 100000 nodes.";
const cycleMessage = "Returned tree must not contain a cycle.";
const missingValue = '"Could not find tree node value {value}."';
const concatenatedValue = '"Could not find tree node value " + value + "."';
const templates = [
  [
    "JavaScript",
    "runners",
    /\bthrow\s+new\s+TypeError/g,
    /spec\.originalTreeNodeError/,
    concatenatedValue,
  ],
  [
    "Python",
    "runners",
    /\braise\s+_HarnessCheck/g,
    /spec\["originalTreeNodeError"\]/,
    "f" + missingValue,
  ],
  [
    "Java",
    "compiled",
    /\bthrow\s+new\s+HarnessCheck/g,
    compiledOriginalNodeMessage,
    concatenatedValue,
  ],
  [
    "C++",
    "compiled",
    /\bthrow\s+runtime_error/g,
    compiledOriginalNodeMessage,
    '"Could not find tree node value " + std::to_string(value) + "."',
  ],
];

function assertSharedOriginalNodeRefusal(language, count) {
  assert.equal(
    count,
    1,
    language + " must use the shared original-node refusal once",
  );
}

function cHarnessSource(compiled) {
  const [harness] =
    compiled.match(/^function cHarness\([\s\S]*?(?=^function cppHarness\()/m) ??
    [];
  assert.ok(harness, "C harness source not found");
  return harness;
}

function cStaticDefinitions(harness) {
  const end = harness.indexOf(candidateMarker);
  assert.ok(end > 0, "C candidate insertion point not found");
  return harness.slice(0, end).split(/(?=^static )/m);
}

function cHelper(helpers, signature) {
  return helpers.find((helper) => helper.startsWith(signature));
}

function checkLiteral(language, text) {
  // The outer template expands the quad-tree limit before the harness runs.
  assert.doesNotMatch(
    text.replaceAll("${MAX_QUAD_TREE_NODES}", ""),
    /\{/,
    language + " has a refusal with a literal placeholder",
  );
}

function refusalCounts(texts) {
  const counts = new Map();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
}

function cRefusalMessages(compiled) {
  const harness = cHarnessSource(compiled);
  const declarations = functionBody(compiled, "cDeclaration");

  const errorField = /\berror\\+"\s*:/g;
  const directErrors = new RegExp(
    String.raw`\berror\\+":",\s*(\w+)\);\s*json_string\(\s*\1\s*,\s*(?:"(?<literal>[^"\n]*)"|(?<variable>error)|(?<shared>${compiledOriginalNodeMessage.source}))\s*\)`,
    "g",
  );
  const direct = Array.from(harness.matchAll(directErrors));
  assertSharedOriginalNodeRefusal(
    "C",
    direct.filter(({ groups }) => groups.shared).length,
  );
  assert.equal(
    direct.length,
    Array.from(harness.matchAll(errorField)).length,
    cUnreadable,
  );
  const messages = [];
  function addLiteral(text) {
    checkLiteral("C", text);
    messages.push(text);
  }
  for (const { groups } of direct)
    if (groups.literal !== undefined) addLiteral(groups.literal);

  // Some JSON error sites write a message stored in the error variable.
  const helpers = cStaticDefinitions(harness);
  const usesError = ({ groups }) => groups.variable === "error";
  let helperErrorSites = 0;
  for (const helper of helpers) {
    if (!/^static void json_\w+\(/.test(helper)) continue;
    const errorSites = Array.from(helper.matchAll(directErrors)).filter(
      usesError,
    ).length;
    if (!errorSites) continue;
    helperErrorSites += errorSites;
    // Only the declaration may initialize error to NULL.
    const assignments = helper.replace(
      /\bconst\s+char\s*\*\s*error\s*=\s*NULL\s*;/,
      "",
    );
    assert.doesNotMatch(
      assignments,
      /\berror\s*=(?!=)(?!\s*(?:"[^"\n]*"\s*;|quad_tree_error\())/,
      cUnreadable,
    );
    for (const [, text] of helper.matchAll(/\berror\s*=\s*"([^"\n]*)"\s*;/g))
      addLiteral(text);
  }

  assert.equal(helperErrorSites, direct.filter(usesError).length, cUnreadable);

  const quadTreeError = cHelper(helpers, quadErrorSignature);
  assert.ok(quadTreeError, "C quad-tree refusal helper not found");
  // Both callers must handle the result before it can be overwritten.
  function afterQuadCall(helper, failure) {
    const parts = helper.split(/\berror\s*=(?!=)/);
    assert.equal(parts.length, 2, cUnreadable);
    const call = /^\s*quad_tree_error\s*\([^;()]*\)\s*;/;
    assert.match(parts[1], call, cUnreadable);
    const result = parts[1].replace(call, "");
    const guard = /^\s*if\s*\(\s*error\s*\)\s*/;
    assert.match(result, guard, failure);
    return result.replace(guard, "");
  }
  const quad = cHelper(helpers, quadSignature);
  assert.ok(quad, quadRouteFailure);
  const output = new RegExp(
    String.raw`^\{\s*fputs\(\s*"null,\\+"${directErrors.source}\s*;\s*return\s*;\s*\}`,
  );
  const field = output.exec(afterQuadCall(quad, quadRouteFailure));
  assert.ok(field && usesError(field), quadRouteFailure);
  assert.match(
    afterQuadCall(quadTreeError, quadRecursionFailure),
    /^(?:return\s+error\s*;|\{\s*return\s+error\s*;\s*\})/,
    quadRecursionFailure,
  );
  const returns = /\breturn\b(?:\s+(NULL|error|"[^"\n]*")\s*;)?|"[^"\n]*"/g;
  for (const [site, value] of quadTreeError.matchAll(returns)) {
    if (site.startsWith('"')) continue;
    assert.notEqual(value, undefined, cUnreadable);
    if (value.startsWith('"')) addLiteral(value.slice(1, -1));
  }

  // cDeclaration writes the missing-node error directly into the result JSON.
  const formattedErrors =
    /\bfprintf\(\s*harnessOut\s*,\s*"\{\\+"actual\\+":null,\\+"error\\+":\\+"([^"\\\n]*)\\+"/g;
  const formatted = Array.from(declarations.matchAll(formattedErrors));
  assert.equal(
    formatted.length,
    Array.from(declarations.matchAll(errorField)).length,
    cUnreadable,
  );
  for (const [, text] of formatted) {
    checkLiteral("C", text);
    assert.equal(text.split("%d").length, 2, cUnreadable);
    messages.push(text.replace("%d", "{value}"));
  }

  const counts = refusalCounts(messages);
  // Count extracted diagnostics, so an unrelated string cannot replace a site.
  for (const [text, sites] of [
    [nextMemory, 2],
    [graphIdRange, 2],
    ["Returned list must not have more nodes than the input.", 1],
    [treeLimit, 1],
  ]) {
    assert.equal(counts.get(text), sites, `C no longer reports: ${text}`);
    counts.delete(text);
  }
  // C checks the current node and its neighbors separately for a deep copy.
  assert.equal(counts.get(message), 2, `C no longer reports: ${message}`);
  counts.set(message, 1);
  return counts;
}

function sharedRefusalSite(refusal, originalNodeMessage) {
  return new RegExp(
    String.raw`(${refusal.source}\(\s*)${originalNodeMessage.source}\s*\)`,
    "g",
  );
}

function literalRefusals(language, source, refusal, originalNodeMessage) {
  // The shared original-node message is passed through the spec, not a literal.
  const literal =
    /\(\s*(f)?"([^"\n]*)"(?:\s*\+\s*(?:value|std::to_string\(value\))\s*\+\s*"([^"\n]*)")?\s*\)/;
  const matches = Array.from(
    source.matchAll(new RegExp(refusal.source + literal.source, "g")),
  );
  const sharedSites = Array.from(
    source.matchAll(sharedRefusalSite(refusal, originalNodeMessage)),
  ).length;
  assertSharedOriginalNodeRefusal(language, sharedSites);
  const sites = Array.from(source.matchAll(refusal)).length;
  assert.equal(
    matches.length + sharedSites,
    sites,
    `${language} has a refusal the literal pattern cannot read`,
  );
  return refusalCounts(
    matches.map(([, formatted, first, last]) => {
      if (language !== "Python" || !formatted)
        checkLiteral(language, first + (last ?? ""));
      return last === undefined ? first : first + "{value}" + last;
    }),
  );
}

function assertRefusalParity(runners, compiled) {
  const sources = { runners, compiled };
  const messages = templates.map(([language, source, refusal, original]) => [
    language,
    literalRefusals(language, sources[source], refusal, original),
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

const runners = read("web/runners.js");
const compiled = read("web/compiler-explorer.js");

it("harness refusal literals agree across all five languages", () => {
  assertRefusalParity(runners, compiled);
});

function afterCandidate(code) {
  const harness = cHarnessSource(compiled);
  const extra = compiled.replace(harness, () =>
    harness.replace(candidateMarker, () => candidateMarker + "\n" + code),
  );
  assert.notEqual(extra, compiled);
  return extra;
}

function assertParityFailure(sources, failure) {
  // Some Node versions append the compared values to the assertion message.
  assert.throws(
    () => assertRefusalParity(sources.runners, sources.compiled),
    (error) => error.message.startsWith(failure),
  );
}

it("C helper checks ignore error handling after the candidate code", () => {
  assertRefusalParity(
    runners,
    afterCandidate(
      'error = "unrelated"; error = strerror(errno); json_string(harnessOut, error);',
    ),
  );
});

it("C refuses an unchecked dynamic JSON error after the candidate code", () => {
  const extra = afterCandidate(
    String.raw`error = strerror(errno); fputs("null,\\"error\\":", harnessOut); json_string(harnessOut, error);`,
  );
  assertParityFailure({ runners, compiled: extra }, cUnreadable);
});

it("C quad-tree refusal parity tolerates wrapping and shared wording", () => {
  const original = cycleMessage;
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

for (const [text, failure] of [
  ...[nextMemory, graphIdRange, message].map((text) => [
    text,
    `C no longer reports: ${text}`,
  ]),
  ...[
    "Returned list must not reach a node twice.",
    "Returned tree must not reach a node twice.",
  ].map((text) => [text, "C refusals differ from JavaScript"]),
]) {
  it(`detects replacing one of two C refusals: ${text}`, () => {
    const harness = cHarnessSource(compiled);
    const literal = JSON.stringify(text);
    const other = JSON.stringify(cycleMessage);
    const parts = harness.split(literal);
    assert.equal(parts.length, 3);
    const [before, between, after] = parts;
    for (const [first, second] of [
      [other, literal],
      [literal, other],
    ]) {
      const changed = compiled.replace(
        harness,
        () => before + first + between + second + after,
      );
      assertParityFailure({ runners, compiled: changed }, failure);
    }
  });
}

// Each row breaks one refusal and names the check that must catch it.
const errorGuard = /\bif\s*\(\s*error\s*\)/g;
const clearError = "error = NULL; if (error)";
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
  ...templates.map(([language, source, refusal, originalNodeMessage]) => [
    language + " original-node refusal",
    source,
    sharedRefusalSite(refusal, originalNodeMessage),
    "$1otherError)",
    language + " must use the shared original-node refusal once",
  ]),
  ...[
    [
      "literal",
      '"Returned graph must begin at node 1."',
      "C refusals differ from JavaScript",
    ],
    ["placeholder", missingValue, cPlaceholder],
  ].map(([name, value, failure]) => [
    "C json_string " + name,
    "compiled",
    /\bjson_string\(\s*out\s*,\s*"Returned graph must start at node 1\."\s*\)/g,
    "json_string(out, " + value + ")",
    failure,
  ]),
  ...[
    [
      "error assignment",
      'error = "Returned list must be a fresh copy."',
      "C refusals differ from JavaScript",
    ],
    ["nonliteral error assignment", "error = strerror(errno)", cUnreadable],
    ["error assignment placeholder", "error = " + missingValue, cPlaceholder],
  ].map(([name, replacement, failure]) => [
    "C " + name,
    "compiled",
    'error = "Returned list must be a deep copy."',
    replacement,
    failure,
  ]),
  ...[
    [
      "return",
      '"Returned tree must not include a cycle."',
      "C refusals differ from JavaScript",
    ],
    ["placeholder", missingValue, cPlaceholder],
  ].map(([name, value, failure]) => [
    "C quad_tree_error " + name,
    "compiled",
    'return "' + cycleMessage + '"',
    "return " + value,
    failure,
  ]),
  [
    "C quad-tree local error assignment",
    "compiled",
    /\berror\s*=\s*quad_tree_error\s*\(/g,
    'error = node->topLeft == node ? "Unexpected child." : quad_tree_error(',
    cUnreadable,
    quadErrorSignature,
  ],
  [
    "C quad-tree JSON fallthrough",
    "compiled",
    /\breturn\s*;/g,
    "",
    quadRouteFailure,
    quadSignature,
  ],
  [
    "C quad-tree recursive return",
    "compiled",
    /\breturn\s+error\s*;/g,
    "return NULL;",
    quadRecursionFailure,
    quadErrorSignature,
  ],
  ...[
    ["recursive", quadErrorSignature, quadRecursionFailure],
    ["JSON", quadSignature, quadRouteFailure],
  ].flatMap(([name, signature, failure]) =>
    [
      ["inverted guard", "if (!error)", failure],
      ["overwritten error", clearError, cUnreadable],
    ].map(([change, replacement, reason]) => [
      `C quad-tree ${name} ${change}`,
      "compiled",
      errorGuard,
      replacement,
      reason,
      signature,
    ]),
  ),
  ...["tree", "random_list"].map((name) => [
    "C json_" + name + " error cleared before output",
    "compiled",
    errorGuard,
    clearError,
    cUnreadable,
    "static void json_" + name + "(",
  ]),
  ...[
    ["tree", "static void json_tree(", "C no longer reports: " + treeLimit],
    ["quad-tree", quadSignature, quadRouteFailure],
  ].map(([name, signature, failure]) => [
    "C " + name + " error output",
    "compiled",
    /\bjson_string\(\s*out\s*,\s*error\s*\)/g,
    'json_string(out, "Returned tree must not reach a node twice.")',
    failure,
    signature,
  ]),
  ...[
    [
      "fprintf",
      "Could not locate tree node value %d.",
      "C refusals differ from JavaScript",
    ],
    [
      "literal placeholder",
      "Could not find tree node value {value}.",
      cPlaceholder,
    ],
    [
      "repeated conversion",
      "Could not find tree node value %d %d.",
      cUnreadable,
    ],
  ].map(([name, replacement, failure]) => [
    "C cDeclaration " + name,
    "compiled",
    "Could not find tree node value %d.",
    replacement,
    failure,
  ]),
  ...templates.map(([language, source, , , expression]) => [
    language + " literal placeholder",
    source,
    expression,
    missingValue,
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
      ? cHelper(cStaticDefinitions(cHarnessSource(input)), helper)
      : input;
    assert.ok(section, "mutation source section");
    const sites =
      typeof target === "string"
        ? section.split(target).length - 1
        : Array.from(section.matchAll(target)).length;
    assert.equal(sites, 1, "one mutation site");
    const changed = section.replace(target, replacement);
    sources[source] = helper ? input.replace(section, () => changed) : changed;
    assertParityFailure(sources, failure);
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
