// The Python driver is plain Python that the page runs in Pyodide. These tests
// run it on CPython instead, python3 or the interpreter PYTHON names, which
// needs no Pyodide download.

import assert from "node:assert/strict";
import test from "node:test";
import {
  assertVoidTable,
  candidateSource,
  finalVoidJudge,
  operationsOf,
  read,
  SENTINEL,
  pythonSkip,
  runPythonDriver as runDriver,
} from "./source.js";

const skip = pythonSkip();

const maxPathSum = () =>
  JSON.parse(read("web/judges/grid-segment-net-yield.json"));

const countToThree = {
  kind: "function",
  entry: "count",
  cases: [{ input: [1] }, { input: [2] }, { input: [3] }],
};

// A raised exception has to reach the page as the case's error, the one field
// that fails a case whatever it expected, not as the value it returned.
const outcome = (result) =>
  "error" in result ? { error: result.error } : { actual: result.actual };

test(
  "Python driver preserves exact add-binary sums beyond 64 bits",
  { skip },
  () => {
    const spec = JSON.parse(read("web/judges/wide-register-arithmetic.json"));
    assert.ok(spec.cases.some(({ expected }) => expected.length > 64));
    const reply = runDriver(
      candidateSource("python-driver/add-binary.py"),
      spec,
    );
    assert.equal(reply.setupError, undefined);
    assert.equal(reply.results.length, spec.cases.length);
    spec.cases.forEach(({ label, expected }, index) => {
      assert.equal(reply.results[index].error, undefined, label);
      assert.equal(reply.results[index].actual, expected, label);
    });
  },
);

test("add-binary cases reject per-character Python recursion", { skip }, () => {
  const spec = JSON.parse(read("web/judges/wide-register-arithmetic.json"));
  const label = "maximum length all ones plus one";
  const row = spec.cases.find((testCase) => testCase.label === label);
  assert.ok(row, `the built-in cases must keep "${label}"`);
  assert.equal(row.input[0].length, 10000);
  const reply = runDriver(
    candidateSource("python-driver/add-binary.per-character-recursion.py"),
    spec,
  );
  assert.equal(reply.setupError, undefined);
  assert.equal(reply.results.length, spec.cases.length);
  const index = spec.cases.indexOf(row);
  assert.match(reply.results[index].error ?? "", /RecursionError/, label);
});

test(
  "candidate diagnostics do not corrupt the Python host protocol",
  { skip },
  () => {
    const reply = runDriver(
      `print('module diagnostic')
class Solution:
    def count(self, value):
        print('{"results": []}')
        return value
`,
      countToThree,
    );
    assert.deepEqual(reply.results.map(outcome), [
      { actual: 1 },
      { actual: 2 },
      { actual: 3 },
    ]);
  },
);

test(
  "state an answer keeps on self starts fresh in every case",
  { skip },
  () => {
    const spec = maxPathSum();
    const expected = spec.cases.map((testCase) => testCase.expected);
    // This answer only ever raises self.best, so a Solution shared across
    // cases shows only when some case's answer is below one before it.
    assert.ok(
      expected.some(
        (value, index) => value < Math.max(...expected.slice(0, index)),
      ),
      "the judge's cases no longer expose a Solution shared across cases",
    );
    const reply = runDriver(
      candidateSource("python-driver/shared-self.py"),
      spec,
    );
    assert.deepEqual(
      reply.results.map((result) => result.actual),
      expected,
    );
  },
);

test(
  "each case runs on a new Solution that __init__ built for it",
  { skip },
  () => {
    // Each case reports how many times __init__ has run, counted on a class
    // attribute that carries over between cases, whether self is the newest
    // object it ran on and was never run on before, and the attributes self
    // already had. A driver that shares, copies, re-initializes or prebuilds
    // an instance gets at least one of the three wrong.
    const reply = runDriver(
      candidateSource("python-driver/counts-init.py"),
      countToThree,
    );
    assert.deepEqual(reply.results.map(outcome), [
      { actual: [1, true, []] },
      { error: "ValueError: two (line 12, in count)" },
      { actual: [3, true, []] },
    ]);
  },
);

test(
  "an exception from __init__ fails only the case it was raised in",
  { skip },
  () => {
    // Only the second construction raises, so a driver that repeats the
    // first constructor error, or stops at it, gets the third case wrong.
    const reply = runDriver(
      candidateSource("python-driver/init-raises.py"),
      countToThree,
    );
    assert.equal(reply.setupError, undefined);
    assert.deepEqual(reply.results.map(outcome), [
      { actual: 1 },
      { error: "KeyError: 0 (line 7, in __init__)" },
      { actual: 3 },
    ]);
  },
);

test(
  "a Solution without the entry method is still a setup error",
  { skip },
  () => {
    const reply = runDriver(
      `class Solution:
    def maxPathSum(self, root: Optional[TreeNode]) -> int:
        return 0
`,
      maxPathSum(),
    );
    assert.deepEqual(reply, {
      setupError:
        "Could not find bestRouteYield in your code - keep the starter signature.",
    });
  },
);

test("a class judge calls a case's methods on one instance", { skip }, () => {
  const reply = runDriver(candidateSource("python-driver/counter-class.py"), {
    kind: "class",
    className: "Counter",
    cases: [
      {
        input: [
          ["Counter", "add", "add"],
          [[], [], []],
        ],
      },
      {
        input: [
          ["Counter", "add"],
          [[], []],
        ],
      },
    ],
  });
  assert.deepEqual(
    reply.results.map((result) => result.actual),
    [
      [null, 1, 2],
      [null, 1],
    ],
  );
});

// The Python counterpart of the JavaScript candidate in runners.test.js: every
// operation returns the sentinel with its call number on the instance.
const sentinelClass = (spec) =>
  [
    `class ${spec.className}:`,
    "    def __init__(self, *args):",
    "        self.calls = 0",
    ...operationsOf(spec).map(
      (method) =>
        `    def ${method}(self, *args):\n        self.calls += 1\n        return ${JSON.stringify(SENTINEL)} + " " + str(self.calls)`,
    ),
  ].join("\n") + "\n";

test(
  "a void class operation records null whatever it returns",
  { skip },
  () => {
    assertVoidTable((spec) => runDriver(sentinelClass(spec), spec).results);
  },
);

test("a final void call still reports its error", { skip }, () => {
  const reply = runDriver(
    `class Counter:
    def finish(self):
        raise ValueError("final void ran")
`,
    finalVoidJudge,
  );
  assert.match(reply.results[0].error, /final void ran/);
});

test("an answer written as a plain function still runs", { skip }, () => {
  const reply = runDriver(
    `def double(value):
    return value * 2
`,
    {
      kind: "function",
      entry: "double",
      cases: [{ input: [2] }, { input: [5] }],
    },
  );
  assert.deepEqual(
    reply.results.map((result) => result.actual),
    [4, 10],
  );
});

test(
  "Python host preserves Unicode candidate source, input and reply",
  { skip },
  () => {
    const reply = runDriver("def echo(value):\n    return value + 'λ😀'", {
      kind: "function",
      entry: "echo",
      argTypes: ["string"],
      cases: [{ input: ["é"] }],
    });
    assert.equal(reply.setupError, undefined);
    assert.equal(reply.results[0].error, undefined);
    assert.equal(reply.results[0].actual, "éλ😀");
  },
);

// A runtime error names the candidate's editor line: the driver compiles the
// code as <candidate> and reports its innermost frame there.
const indexPair = {
  kind: "function",
  entry: "matchDisputedCharge",
  checker: "indexPair",
  paramNames: ["nums", "target"],
  paramTypes: ["integer[]", "integer"],
  returnType: "integer[]",
  cases: [{ label: "first", input: [[2, 7, 11, 15], 9], expected: [0, 1] }],
};

// Two cases where only the first raises, so a second that still returns
// [0, 1] shows the failure stayed in its own case.
const twoCases = {
  kind: "function",
  entry: "matchDisputedCharge",
  cases: [{ input: [[2, 7, 11, 15], 9] }, { input: [[3, 3], 6] }],
};

const errorLines = [
  {
    name: "a Python error names the candidate's innermost line and function",
    code: candidateSource("python-driver/error-in-helper.py"),
    error: "IndexError: list index out of range (line 2, in helper)",
  },
  {
    name: "a Python error at the top level names its line",
    code: candidateSource("python-driver/name-error-at-top-level.py"),
    setupError: "NameError: name 'undefined_name' is not defined (line 1)",
  },
  {
    name: "a Python syntax error names its line without the code's file name",
    code: candidateSource("python-driver/missing-colon.py"),
    setupError: "SyntaxError: expected ':' (line 4)",
  },
  {
    name: "a Python syntax error raised by eval names the line that ran it",
    code: candidateSource("python-driver/syntax-error-in-eval.py"),
    error: "SyntaxError: invalid syntax (line 3, in matchDisputedCharge)",
  },
  {
    name: "an exception raised again in a later case names the later raise",
    spec: {
      kind: "function",
      entry: "matchDisputedCharge",
      cases: [
        { input: [[2, 7, 11, 15], 9] },
        { input: [[3, 3], 6] },
        { input: [[1, 2], 3] },
      ],
    },
    code: candidateSource("python-driver/reraised-shared-exception.py"),
    errors: [
      "ValueError: no pair (line 4, in helper)",
      "ValueError: no pair (line 10, in matchDisputedCharge)",
      "ValueError: no pair (line 10, in matchDisputedCharge)",
    ],
  },
  {
    name: "an exception that refuses attribute writes still fails only its case",
    spec: twoCases,
    code: candidateSource("python-driver/exception-with-locked-attributes.py"),
    error: "Locked: boom (line 8, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "an exception that refuses attribute reads still fails only its case",
    spec: twoCases,
    code: candidateSource("python-driver/exception-with-hidden-attributes.py"),
    error: "Hidden: boom (line 8, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "an attribute an exception refuses costs the line, not the run",
    spec: twoCases,
    code: candidateSource(
      "python-driver/syntax-error-with-hidden-attributes.py",
    ),
    error: "HiddenSyntax: the message cannot be shown",
    second: [0, 1],
  },
  {
    name: "an exception that raises on any attribute read keeps its message and line",
    spec: twoCases,
    code: candidateSource(
      "python-driver/exception-raising-on-attribute-reads.py",
    ),
    error: "Refusing: boom (line 8, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "an exception type whose name is not text is named by its class",
    spec: twoCases,
    code: candidateSource("python-driver/exception-with-odd-type-name.py"),
    error: "Odd: boom (line 12, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "a message that refuses formatting still fails only its case",
    spec: twoCases,
    code: candidateSource("python-driver/message-that-refuses-formatting.py"),
    error: "Loud: hi (line 12, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "a 60-character exception name comes through whole",
    code: `class ${"E".repeat(60)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(60)}("boom")
`,
    error: `${"E".repeat(60)}: boom (line 6, in matchDisputedCharge)`,
  },
  {
    name: "a 61-character exception name is shortened",
    code: `class ${"E".repeat(61)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(61)}("boom")
`,
    error: `${"E".repeat(57)}...: boom (line 6, in matchDisputedCharge)`,
  },
  {
    name: "a 60-character function name comes through whole",
    code: `def ${"f".repeat(60)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(60)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(60)})`,
  },
  {
    name: "a 61-character function name is shortened",
    code: `def ${"f".repeat(61)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(61)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(57)}...)`,
  },
  {
    name: "a traceback limit set by the code does not move the line",
    code: candidateSource("python-driver/traceback-limit.py"),
    error: "ValueError: deep (line 5, in helper)",
  },
  {
    name: "a SyntaxError raised without a line names the line that raised it",
    code: candidateSource("python-driver/syntax-error-without-line.py"),
    error: "SyntaxError: bad token (line 3, in matchDisputedCharge)",
  },
  {
    name: "an exception name that is a str subclass still fails only its case",
    spec: twoCases,
    code: candidateSource("python-driver/exception-name-as-str-subclass.py"),
    error: "NotFound: no pair (line 12, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "a function name that is a str subclass keeps the line",
    spec: twoCases,
    code: candidateSource("python-driver/function-name-as-str-subclass.py"),
    error: "ValueError: deep (line 6, in helper)",
    second: [0, 1],
  },
  {
    name: "a frame without line information names the nearest frame with one",
    spec: twoCases,
    code: candidateSource("python-driver/function-without-line-table.py"),
    error: "ValueError: deep (line 8, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    name: "an exception with no message is named by its type alone",
    code: candidateSource("python-driver/assert-without-message.py"),
    error: "AssertionError (line 3, in matchDisputedCharge)",
  },
  {
    name: "an error raised inside the standard library names the candidate's line",
    code: candidateSource("python-driver/error-in-standard-library.py"),
    error:
      "StatisticsError: mean requires at least one data point (line 5, in matchDisputedCharge)",
  },
  {
    name: "a long Python error in a case keeps its line within the bound",
    code: `class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ValueError("${"x".repeat(500)}")
`,
    error:
      `ValueError: ${"x".repeat(500)}`.slice(
        0,
        400 - " (line 3, in matchDisputedCharge)".length,
      ) + " (line 3, in matchDisputedCharge)",
  },
  {
    name: "a long Python error at the top level keeps its line within the bound",
    code: `raise ValueError("${"x".repeat(500)}")
`,
    setupError:
      `ValueError: ${"x".repeat(500)}`.slice(0, 400 - " (line 1)".length) +
      " (line 1)",
  },
  {
    name: "a long function name keeps the message and the bound",
    code: `def ${"f".repeat(451)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(451)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(57)}...)`,
  },
  {
    name: "a long exception name keeps the message and the bound",
    code: `class ${"E".repeat(450)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(450)}("boom")
`,
    error: `${"E".repeat(57)}...: boom (line 6, in matchDisputedCharge)`,
  },
  {
    name: "a driver check after the code returned keeps its bare message",
    spec: {
      kind: "function",
      entry: "keepPrefix",
      outputPrefixParam: 0,
      paramTypes: ["integer[]"],
      cases: [{ input: [[1, 2]] }],
    },
    code: candidateSource("python-driver/kept-prefix-negative.py"),
    error:
      "TypeError: Return value must be an integer length for the kept prefix.",
  },
  {
    name: "an error whose text cannot be shown fails its own case only",
    spec: twoCases,
    code: candidateSource("python-driver/unprintable-exception.py"),
    error:
      "Unprintable: the message cannot be shown (line 8, in matchDisputedCharge)",
    second: [0, 1],
  },
];

for (const {
  name,
  spec = indexPair,
  code,
  error,
  errors,
  setupError,
  second,
} of errorLines) {
  test(name, { skip }, () => {
    const reply = runDriver(code, spec);
    assert.equal(reply.setupError, setupError);
    if (error !== undefined) assert.equal(reply.results[0].error, error);
    if (errors !== undefined)
      assert.deepEqual(
        reply.results.map((result) => result.error),
        errors,
      );
    if (second !== undefined) assert.deepEqual(reply.results[1].actual, second);
  });
}
