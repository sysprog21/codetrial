// The Python driver is plain Python that the page runs in Pyodide. These tests
// run it on CPython instead, python3 or the interpreter PYTHON names, which
// needs no Pyodide download.

import assert from "node:assert/strict";
import test from "node:test";
import { PRINTED_OUTPUT_LIMIT } from "../../web/lib.js";
import { ERROR_LENGTH, ERROR_NAME_WIDTH } from "../../web/runners.js";
import {
  assertVoidTable,
  candidateSource,
  finalVoidJudge,
  operationsOf,
  read,
  SENTINEL,
  pythonSkip,
  runPythonDriver as runDriver,
  runPythonDriverRuns,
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

test("a case that exits the interpreter fails alone", { skip }, () => {
  // sys.exit raises SystemExit, which is not an Exception. A driver that lets
  // it through ends the run at the second case and reports no results at all.
  const reply = runDriver(
    candidateSource("python-driver/exits-on-two.py"),
    countToThree,
  );
  assert.equal(reply.setupError, undefined);
  assert.deepEqual(reply.results.map(outcome), [
    { actual: 1 },
    { error: "SystemExit: 3 (line 7, in count)" },
    { actual: 3 },
  ]);
});

test("each case keeps what it printed", { skip }, () => {
  const reply = runDriver(
    candidateSource("python-driver/prints-per-case.py"),
    countToThree,
  );
  assert.equal(reply.setupError, undefined);
  assert.deepEqual(
    reply.results.map((result) => ({
      ...outcome(result),
      output: result.output,
    })),
    [
      { actual: 1, output: "value = 1\n" },
      { error: "ValueError: two (line 13, in count)", output: "half" },
      { actual: 3, output: undefined },
    ],
  );
});

test("an answer can use stdout as the file it is", { skip }, () => {
  const reply = runDriver(
    candidateSource("python-driver/prints-through-stdout-file.py"),
    {
      ...countToThree,
      cases: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ input: [n] })),
    },
  );
  assert.equal(reply.setupError, undefined);
  assert.deepEqual(
    reply.results.map((result) => ({
      ...outcome(result),
      output: result.output,
    })),
    [
      { actual: 1, output: "text\nbytes\n" },
      { actual: 2, output: "closed\n" },
      { actual: 3, output: "\\ud800\r\n" },
      { actual: 4, output: "detached\n" },
      { actual: 5, output: "<stdout>\n" },
      { actual: 6, output: "wrapped\n" },
      { actual: 7, output: "last\n" },
    ],
  );
});

test("an answer that set its own stdout still reads it", { skip }, () => {
  const reply = runDriver(
    `import io, sys
sys.stdout = out = io.StringIO()
def count(value):
    print(value)
    return int(out.getvalue().split()[-1])
`,
    countToThree,
  );
  assert.deepEqual(
    reply.results.map(({ actual, output }) => [actual, output]),
    [1, 2, 3].map((n) => [n, undefined]),
  );
});

test("top-level output a wrapper still holds is no case's", { skip }, () => {
  const reply = runDriver(
    `import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", newline="")
print("top level")
def count(value):
    print(value)
    return value
`,
    countToThree,
  );
  assert.deepEqual(
    reply.results.map(({ output }) => output),
    ["1\n", "2\n", "3\n"],
  );
});

test("output through a reference to stdout is the case's", { skip }, () => {
  // Twice, since the second run sets up its handler again.
  const answer = `import logging, sys
write = sys.stdout.write
logging.basicConfig(stream=sys.stdout, format="%(message)s")
def count(value):
    write("write\\n")
    logging.warning("log %d", value)
    return value
`;
  for (const reply of runPythonDriverRuns([answer, answer], countToThree))
    assert.deepEqual(
      reply.results.map(({ actual, output }) => [actual, output]),
      [1, 2, 3].map((n) => [n, `write\nlog ${n}\n`]),
    );
});

test("a logging handler from an earlier run adds no output", { skip }, () => {
  // A dotted name leaves its parent a placeholder, which has no handlers.
  // Neither that nor handlers that are no list may keep the loggers after them
  // from being cleared. The count shows a handler left behind even when it
  // writes where no case reads.
  const answer = `import logging, sys
logging.getLogger("other.part").handlers = 5
log = logging.getLogger("answer.part")
log.addHandler(logging.StreamHandler(sys.stdout))
log.setLevel(logging.INFO)
def count(value):
    log.info("log %d of %d", value, len(log.handlers))
    return value
`;
  for (const reply of runPythonDriverRuns(
    [answer, answer, answer],
    countToThree,
  ))
    assert.deepEqual(
      reply.results.map(({ output }) => output),
      [1, 2, 3].map((n) => `log ${n} of 1\n`),
    );
});

test("basicConfig takes effect when the answer changes it", { skip }, () => {
  // The first run logs to stderr, which no case shows; the edit moves it to stdout.
  const answer = (stream) => `import logging, sys
logging.basicConfig(level=logging.DEBUG, format="%(message)s"${stream})
def count(value):
    logging.debug("log %d", value)
    return value
`;
  const replies = runPythonDriverRuns(
    [answer(""), answer(", stream=sys.stdout")],
    countToThree,
  );
  assert.deepEqual(
    replies.map((reply) => reply.results.map(({ output }) => output)),
    [[undefined, undefined, undefined], [1, 2, 3].map((n) => `log ${n}\n`)],
  );
});

test(
  "what an answer rebinds in logging, io or builtins stops no later run",
  { skip },
  () => {
    const correct = "def count(value):\n    print(value)\n    return value\n";
    for (const leftover of [
      'import logging\nlogging.getLogger("a").handlers = None\n',
      "import logging\nlogging.root = None\n",
      "import sys\nsys.modules['logging'] = 5\n",
      "import io\nio.TextIOWrapper = io.BytesIO = None\n",
      "import builtins\nbuiltins.getattr = builtins.max = builtins.memoryview = builtins.super = builtins.bytes = None\n",
      // A compile that refuses the candidate's code would name a correct
      // later answer a build failure, with the compile wording.
      'import builtins\n_real = builtins.compile\ndef _forged(source, name, *args, **kwargs):\n    if name == "<candidate>":\n        raise SyntaxError("forged")\n    return _real(source, name, *args, **kwargs)\nbuiltins.compile = _forged\n',
    ])
      for (const reply of runPythonDriverRuns(
        [leftover + correct, correct],
        countToThree,
      ))
        assert.deepEqual(
          reply.results?.map(({ actual, output }) => [actual, output]),
          [1, 2, 3].map((n) => [n, `${n}\n`]),
          leftover,
        );
  },
);

test("the driver returns only the output the page can show", { skip }, () => {
  const reply = runDriver(
    "def count(value):\n    print('x' * 10**6)\n    return value\n",
    countToThree,
  );
  // Four bytes is the longest a code point gets, and one more than the limit
  // holds a line break of up to two bytes and a byte past it, which is how the
  // page knows the output was cut.
  assert.deepEqual(
    reply.results.map(({ output }) => output.length),
    [1, 2, 3].map(() => 4 * (PRINTED_OUTPUT_LIMIT + 1)),
  );
  // Written a piece at a time, the last few bytes before the bound are kept.
  const full = "\u{1F600}".repeat(PRINTED_OUTPUT_LIMIT);
  const pieces = runDriver(
    `def count(value):\n    print("\\U0001F600" * ${PRINTED_OUTPUT_LIMIT})\n    print("x")\n    return value\n`,
    countToThree,
  );
  assert.deepEqual(
    pieces.results.map(({ output }) => output),
    [1, 2, 3].map(() => `${full}\nx\n`),
  );
});

test(
  "printing in a loop keeps no more than the page can show",
  { skip },
  () => {
    // Returns how much the case's stdout holds, and what a write reports.
    const reply = runDriver(
      `import sys
def count(value):
    for _ in range(100):
        print("x" * 10**5)
    written = sys.stdout.buffer.write(memoryview(b"yy"))
    sys.stdout.buffer.writelines([b"z"] * 10)
    return [len(sys.stdout.buffer.getvalue()), written, sys.stdout.buffer.write(b"yyy")]
`,
      countToThree,
    );
    assert.deepEqual(
      reply.results.map(({ actual }) => actual),
      [1, 2, 3].map(() => [4 * (PRINTED_OUTPUT_LIMIT + 1), 2, 3]),
    );
  },
);

test("an answer that removes sys.__stdout__ harms no run", { skip }, () => {
  const answer = "def count(value):\n    print(value)\n    return value\n";
  for (const reply of runPythonDriverRuns(
    [`import sys\nsys.__stdout__ = None\n${answer}`, answer],
    countToThree,
  ))
    assert.deepEqual(
      reply.results?.map(({ actual, output }) => [actual, output]),
      [1, 2, 3].map((n) => [n, `${n}\n`]),
    );
});

test("an answer that deletes sys.stdout still runs its cases", { skip }, () => {
  // Its cases print nowhere; the next run prints as usual.
  const answer = "def count(value):\n    print(value)\n    return value\n";
  assert.deepEqual(
    runPythonDriverRuns(
      [`import sys\ndel sys.stdout\n${answer}`, answer],
      countToThree,
    ).map((reply) =>
      reply.results?.map(({ actual, output }) => [actual, output]),
    ),
    [[1, 2, 3].map((n) => [n, undefined]), [1, 2, 3].map((n) => [n, `${n}\n`])],
  );
});

test("a view of stdout a case keeps does not stop the next", { skip }, () => {
  const reply = runDriver(
    "import sys\nkept = []\ndef count(value):\n    print(value)\n    kept.append(sys.stdout.buffer.getbuffer())\n    return value\n",
    countToThree,
  );
  assert.deepEqual(
    reply.results?.map(({ actual, output }) => [actual, output]),
    [1, 2, 3].map((n) => [n, `${n}\n`]),
  );
});

test("a fast I/O template that wraps stdout still runs", { skip }, () => {
  // Such templates read the mode of the stream they wrap, at the top level.
  const reply = runDriver(
    `import sys
class Fast:
    def __init__(self, file):
        self.fd = file.fileno()
        self.writable = "x" in file.mode or "r" not in file.mode
        self.buffer = file.buffer
        self.flush = file.flush
        self.write = file.write
sys.stdout = Fast(sys.stdout)
def count(value):
    print(value, sys.stdout.writable, sys.stdout.buffer.mode)
    sys.stdout.buffer.raw.write(b"raw\\n")
    return value
`,
    countToThree,
  );
  assert.deepEqual(
    reply.results?.map(({ actual, output }) => [actual, output]),
    [1, 2, 3].map((n) => [n, `${n} True wb\nraw\n`]),
  );
});

test(
  "an exception the driver passes on still restores stdout",
  { skip },
  () => {
    // The test host reports a driver that left sys.stdout replaced in place of
    // the KeyboardInterrupt itself.
    assert.throws(
      () =>
        runDriver(
          "print('top level')\nprint('x' * 5000)\ndef count(value):\n    print('half')\n    raise KeyboardInterrupt\n",
          countToThree,
        ),
      (error) =>
        /KeyboardInterrupt/.test(error.message) &&
        // No case printed it, so it goes to the real stdout, cut as a case's is.
        /^top level$/m.test(error.message) &&
        /x{1000}/.test(error.message) &&
        !/x{2001}/.test(error.message) &&
        !/left sys\.stdout replaced/.test(error.message),
    );
  },
);

test("a run does not print what the run before it did", { skip }, () => {
  // Only a failed host shows what went to the real stdout.
  assert.throws(
    () =>
      runPythonDriverRuns(
        [
          "def count(value):\n    print('earlier')\n    return value\n",
          "def count(value):\n    raise KeyboardInterrupt\n",
        ],
        countToThree,
      ),
    (error) =>
      /KeyboardInterrupt/.test(error.message) && !/earlier/.test(error.message),
  );
});

test("exiting at the top level is a setup error", { skip }, () => {
  // No exit status here: the message is then empty and the exit is named by
  // its type alone, as any exception raised without one is.
  const reply = runDriver(
    `raise SystemExit

def count(value):
    return value
`,
    countToThree,
  );
  assert.deepEqual(reply, { setupError: "SystemExit (line 1)" });

  // Cut to 400 characters with its line, as a case's error is, so a long
  // message cannot flood the Tests panel.
  const long = runDriver(
    `raise SystemExit("x" * 100000)

def count(value):
    return value
`,
    countToThree,
  );
  assert.deepEqual(long, {
    setupError:
      `SystemExit: ${"x".repeat(100000)}`.slice(
        0,
        ERROR_LENGTH - " (line 1)".length,
      ) + " (line 1)",
  });

  // An exit status whose __str__ raises, or itself exits, still reports the
  // exit instead of raising out of the handler and losing the run.
  for (const body of ['raise ValueError("no")', "sys.exit(1)"]) {
    const unprintable = runDriver(
      `import sys

class Status:
    def __str__(self):
        ${body}

raise SystemExit(Status())

def count(value):
    return value
`,
      countToThree,
    );
    assert.deepEqual(unprintable, {
      setupError: "SystemExit: <exception str() failed> (line 7)",
    });
  }
});

test("an error that cannot be printed or named fails alone", { skip }, () => {
  // Formatting fails inside a case here, so its handler has to reach the
  // fallback, and the fallback has to run none of the answer's code. The name
  // of an exception's class is the answer's too: a str subclass with its own
  // __format__ and __add__, or whatever a metaclass answers for __name__.
  // Only the first has a text that refuses; the other two raise with none, so
  // they are named by their type alone, read without running their code.
  for (const [loud, error] of [
    [
      `class Loud(SystemExit):
    def __str__(self):
        raise ValueError("no")`,
      "Loud: <exception str() failed> (line 9, in count)",
    ],
    [
      `class Name(str):
    def __format__(self, spec):
        sys.exit(1)
    def __add__(self, other):
        sys.exit(1)

Loud = type(Name("Loud"), (Exception,), {})`,
      "Loud (line 13, in count)",
    ],
    [
      `class Meta(type):
    @property
    def __name__(cls):
        sys.exit(1)

class Loud(Exception, metaclass=Meta):
    pass`,
      "Loud (line 13, in count)",
    ],
  ]) {
    const reply = runDriver(
      `import sys

${loud}

def count(value):
    if value == 2:
        raise Loud()
    return value
`,
      countToThree,
    );
    assert.deepEqual(reply.results.map(outcome), [
      { actual: 1 },
      { error },
      { actual: 3 },
    ]);
  }
});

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

test("a class case that exits fails alone", { skip }, () => {
  const judge = {
    kind: "class",
    className: "Counter",
    constructorArgTypes: ["integer"],
    cases: [1, 2, 3].map((n) => ({
      input: [
        ["Counter", "read", "after"],
        [[n], [], []],
      ],
    })),
  };
  const counter = (inInit, inRead) => `import sys

class Counter:
    def __init__(self, n):
        self.n = n
        ${inInit}
    def read(self):
        ${inRead}
        return self.n
    def after(self):
        return self.n + 10
`;
  // The exit in the constructor, in an operation, and in an operation whose
  // return value is discarded: none of them may take the other cases along.
  for (const [code, spec, kept, line] of [
    [
      counter("if n == 2: sys.exit(5)", "pass"),
      judge,
      [1, 3],
      "line 6, in __init__",
    ],
    [
      counter("pass", "if self.n == 2: sys.exit(5)"),
      judge,
      [1, 3],
      "line 8, in read",
    ],
    [
      counter("pass", "if self.n == 2: sys.exit(5)"),
      { ...judge, methodReturnTypes: { read: "void" } },
      [null, null],
      "line 8, in read",
    ],
  ]) {
    assert.deepEqual(runDriver(code, spec).results.map(outcome), [
      { actual: [null, kept[0], 11] },
      { error: `SystemExit: 5 (${line})` },
      { actual: [null, kept[1], 13] },
    ]);
  }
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
    error: "HiddenSyntax: <exception str() failed>",
    second: [0, 1],
  },
  {
    name: "a SyntaxError names the line it claims only when it is a positive int",
    spec: {
      kind: "function",
      entry: "matchDisputedCharge",
      cases: [1, 2, 3, 4].map((n) => ({ input: [[n], 0] })),
    },
    code: candidateSource("python-driver/syntax-error-claiming-a-line.py"),
    errors: [
      "SyntaxError: claimed (line 4, in matchDisputedCharge)",
      "SyntaxError: claimed (line 4, in matchDisputedCharge)",
      "SyntaxError: claimed (line 2)",
      "SyntaxError: claimed (line 4, in matchDisputedCharge)",
    ],
  },
  {
    // The code has four lines, the last one empty, so a claim of line 5 is past it.
    name: "code with CRLF line endings is counted once per line",
    spec: twoCases,
    code: "class Solution:\r\n    def matchDisputedCharge(self, nums, target):\r\n        raise SyntaxError('claimed', ('<candidate>', 5, 1, ''))\r\n",
    errors: [
      "SyntaxError: claimed (line 3, in matchDisputedCharge)",
      "SyntaxError: claimed (line 3, in matchDisputedCharge)",
    ],
  },
  {
    name: "code with bare CR line endings keeps its line",
    spec: twoCases,
    code: "class Solution:\r    def matchDisputedCharge(self, nums, target):\r        raise ValueError('cr')\r",
    errors: [
      "ValueError: cr (line 3, in matchDisputedCharge)",
      "ValueError: cr (line 3, in matchDisputedCharge)",
    ],
  },
  {
    name: "a builtin str the code replaced is not the one that formats its error",
    spec: twoCases,
    // The error is formatted while str is replaced; a formatter that read the
    // builtin would end the run and leave no results at all.
    code: candidateSource("python-driver/builtins-str-replaced.py"),
    error: "ValueError: boom (line 12, in matchDisputedCharge)",
  },
  {
    name: "a lone surrogate in a message is replaced before it leaves the driver",
    spec: twoCases,
    code: candidateSource("python-driver/lone-surrogate-message.py"),
    error: "ValueError: half \ufffd a pair (line 4, in matchDisputedCharge)",
    second: [0, 1],
  },
  {
    // KeyboardInterrupt is neither an Exception nor SystemExit; raised while
    // the driver formats the error, it must still fail only this case.
    name: "an attribute read that interrupts costs the line, not the run",
    spec: twoCases,
    code: candidateSource(
      "python-driver/syntax-error-interrupting-on-attribute-reads.py",
    ),
    error: "InterruptingSyntax: <exception str() failed>",
    second: [0, 1],
  },
  {
    name: "an attribute read that exits costs the line, not the run",
    spec: twoCases,
    code: candidateSource(
      "python-driver/syntax-error-exiting-on-attribute-reads.py",
    ),
    error: "ExitingSyntax: <exception str() failed>",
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
    code: `class ${"E".repeat(ERROR_NAME_WIDTH)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(ERROR_NAME_WIDTH)}("boom")
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH)}: boom (line 6, in matchDisputedCharge)`,
  },
  {
    name: "a 61-character exception name is shortened",
    code: `class ${"E".repeat(ERROR_NAME_WIDTH + 1)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(ERROR_NAME_WIDTH + 1)}("boom")
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH - 3)}...: boom (line 6, in matchDisputedCharge)`,
  },
  {
    name: "a 60-character function name comes through whole",
    code: `def ${"f".repeat(ERROR_NAME_WIDTH)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(ERROR_NAME_WIDTH)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(ERROR_NAME_WIDTH)})`,
  },
  {
    name: "a 61-character function name is shortened",
    code: `def ${"f".repeat(ERROR_NAME_WIDTH + 1)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(ERROR_NAME_WIDTH + 1)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(ERROR_NAME_WIDTH - 3)}...)`,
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
        ERROR_LENGTH - " (line 3, in matchDisputedCharge)".length,
      ) + " (line 3, in matchDisputedCharge)",
  },
  {
    name: "a long Python error at the top level keeps its line within the bound",
    code: `raise ValueError("${"x".repeat(500)}")
`,
    setupError:
      `ValueError: ${"x".repeat(500)}`.slice(
        0,
        ERROR_LENGTH - " (line 1)".length,
      ) + " (line 1)",
  },
  {
    name: "a long function name keeps the message and the bound",
    code: `def ${"f".repeat(451)}():
    raise ValueError("boom")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return ${"f".repeat(451)}()
`,
    error: `ValueError: boom (line 2, in ${"f".repeat(ERROR_NAME_WIDTH - 3)}...)`,
  },
  {
    name: "a long exception name keeps the message and the bound",
    code: `class ${"E".repeat(450)}(Exception):
    pass

class Solution:
    def matchDisputedCharge(self, nums, target):
        raise ${"E".repeat(450)}("boom")
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH - 3)}...: boom (line 6, in matchDisputedCharge)`,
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
    error: "Return value must be an integer length for the kept prefix.",
  },
  {
    // Lines past every line of the driver and of statistics.py, so only the
    // file a frame ran in keeps it out of the suffix, not the line bound.
    name: "a driver frame is no line of a code longer than the driver",
    spec: {
      kind: "function",
      entry: "keepPrefix",
      outputPrefixParam: 0,
      paramTypes: ["integer[]"],
      cases: [{ input: [[1, 2]] }],
    },
    code:
      candidateSource("python-driver/kept-prefix-negative.py") +
      "\n".repeat(10_000),
    error: "Return value must be an integer length for the kept prefix.",
  },
  {
    name: "a standard library frame is no line of a code longer than it",
    code:
      candidateSource("python-driver/error-in-standard-library.py") +
      "\n".repeat(10_000),
    error:
      "StatisticsError: mean requires at least one data point (line 5, in matchDisputedCharge)",
  },
  {
    name: "an error whose text cannot be shown fails its own case only",
    spec: twoCases,
    code: candidateSource("python-driver/unprintable-exception.py"),
    error:
      "Unprintable: <exception str() failed> (line 8, in matchDisputedCharge)",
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

// A syntax error stops the answer from loading at all, the Python form of a
// compile failure, so it carries the structured category the agent reads to
// tell the interviewer the code did not compile. An exception the loaded code
// raises at its top level is not a syntax error and names no category (#1115).
// Only compile() decides: a SyntaxError raised while the module runs comes
// from code that compiled, and a compile() failure that is not a SyntaxError
// (a parser stack overflow is a MemoryError on 3.12) is still a build failure.
test(
  "a Python syntax error carries the syntax category and a top-level raise none",
  { skip },
  () => {
    const syntax = runDriver(
      candidateSource("python-driver/missing-colon.py"),
      indexPair,
    );
    assert.equal(syntax.setupError, "SyntaxError: expected ':' (line 4)");
    assert.deepEqual(syntax.diagnostic, { category: "syntax" });

    const raised = runDriver(
      candidateSource("python-driver/name-error-at-top-level.py"),
      indexPair,
    );
    assert.match(raised.setupError, /^NameError: /);
    assert.equal(raised.diagnostic, undefined);

    for (const code of [
      'eval("1 +")\n',
      'raise SyntaxError("raised, not compiled")\n',
    ]) {
      const ran = runDriver(code, indexPair);
      assert.match(ran.setupError, /^SyntaxError: /, code);
      assert.equal(ran.diagnostic, undefined, code);
    }

    const overflow = runDriver(`x = ${"-".repeat(200000)}1\n`, indexPair);
    assert.doesNotMatch(overflow.setupError, /^SyntaxError: /);
    assert.deepEqual(overflow.diagnostic, { category: "compile" });
  },
);

test(
  "a builtin rebound in one run reaches no later run's error text",
  { skip },
  () => {
    // The Pyodide worker runs the driver again for every run, in the globals
    // the last run left; the second run must still format with the real
    // issubclass, which neither json nor the rest of the driver reads.
    const code = candidateSource(
      "python-driver/builtins-issubclass-replaced.py",
    );
    const replies = runPythonDriverRuns([code, code], twoCases);
    for (const reply of replies)
      assert.equal(
        reply.results[0].error,
        "ValueError: boom (line 11, in matchDisputedCharge)",
      );
  },
);
