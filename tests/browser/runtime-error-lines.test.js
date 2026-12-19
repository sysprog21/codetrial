import assert from "node:assert/strict";
import { base, browser, browserSuite, it, openPage } from "./suite.js";
import { ERROR_LENGTH, ERROR_NAME_WIDTH } from "../../web/runners.js";

// U+1F600 takes two UTF-16 units, so a cut can fall inside it.
const EMOJI = "\u{1F600}";
// The emoji that fit whole in what ERROR_LENGTH leaves beside the given text.
const emojiBeside = (text) =>
  EMOJI.repeat(Math.floor((ERROR_LENGTH - text.length) / 2));
// The emoji that fit whole in the name width, beside the "..." of a clip.
const clippedEmoji = EMOJI.repeat(Math.floor((ERROR_NAME_WIDTH - 3) / 2));

const spec = {
  kind: "function",
  entry: "matchDisputedCharge",
  checker: "indexPair",
  paramNames: ["nums", "target"],
  paramTypes: ["integer[]", "integer"],
  returnType: "integer[]",
  cases: [
    { label: "first", input: [[2, 7, 11, 15], 9], expected: [0, 1] },
    { label: "second", input: [[3, 3], 6], expected: [0, 1] },
  ],
};

// A runner check of its own, raised after the candidate's code returned: its
// message stays bare, with no line from the code or from the runner.
const keptPrefix = {
  kind: "function",
  entry: "keepPrefix",
  checker: "exact",
  outputPrefixParam: 0,
  paramNames: ["nums"],
  paramTypes: ["integer[]"],
  returnType: "integer",
  cases: [{ label: "first", input: [[1, 2]], expected: [1] }],
};
const judges = {
  "/judges/runtime-error-lines.json": spec,
  "/judges/runtime-error-prefix.json": keptPrefix,
};

// Each answer fails on a known editor line, and the line is the one the
// browser reported rather than one a fake made up: JavaScript runs in a blob
// Worker, the only place its syntax and top-level errors reach
// `worker.onerror`. The Python cases are in python-driver.test.js.

const javascript = [
  {
    name: "a JavaScript error names its type and the candidate's line",
    code: `function matchDisputedCharge(nums, target) {
  const seen = new Map();
  return nums[100].x;
}
`,
    error:
      "TypeError: Cannot read properties of undefined (reading 'x') (line 3)",
  },
  {
    name: "a stack trace limit of zero set by the code leaves no frame to name",
    code: `Error.stackTraceLimit = 0;
function matchDisputedCharge(nums, target) {
  const seen = new Map();
  return nums[100].x;
}
`,
    error: "Cannot read properties of undefined (reading 'x')",
  },
  {
    name: "a stack format set by the code does not lose the line",
    code: `Error.prepareStackTrace = () => "no frames";
function matchDisputedCharge(nums, target) {
  const seen = new Map();
  return nums[100].x;
}
`,
    error:
      "TypeError: Cannot read properties of undefined (reading 'x') (line 4)",
  },
  {
    name: "a stack format the code relies on still holds while it runs",
    code: `Error.prepareStackTrace = (_, frames) => frames;
function matchDisputedCharge(nums, target) {
  const names = new Error().stack.map((frame) => frame.getFunctionName());
  return names.includes("matchDisputedCharge") ? [0, 1] : [];
}
`,
    passes: true,
  },
  {
    name: "the code's stack format is back for the case after an error",
    code: `const format = (_, frames) => frames.length;
Error.prepareStackTrace = format;
function matchDisputedCharge(nums, target) {
  if (nums.length === 4) return nums[100].x;
  return Error.prepareStackTrace === format ? [0, 1] : [];
}
`,
    error:
      "TypeError: Cannot read properties of undefined (reading 'x') (line 4)",
    second: true,
  },
  {
    name: "call sites the code's own format returned still name the line",
    code: `Error.prepareStackTrace = (_, frames) => frames;
function matchDisputedCharge(nums, target) {
  const error = new TypeError("no pair");
  const depth = error.stack.length;
  throw error;
}
`,
    error: "TypeError: no pair (line 3)",
  },
  {
    name: "a stack format the code locks still fails only its case",
    code: `"use strict";
Object.defineProperty(Error, "prepareStackTrace", { value: () => "locked", writable: false, configurable: false });
function matchDisputedCharge(nums, target) {
  if (nums.length === 4) return nums[100].x;
  return [0, 1];
}
`,
    error: "Cannot read properties of undefined (reading 'x')",
    second: true,
  },
  {
    name: "a JavaScript error inside a helper names the helper's line",
    code: `function helper(nums, i) {
  return nums[i].x.y;
}
function matchDisputedCharge(nums, target) {
  const a = 1;
  return [helper(nums, 0), a];
}
`,
    error:
      "TypeError: Cannot read properties of undefined (reading 'y') (line 2)",
  },
  {
    name: "a JavaScript error at the top level names its line",
    code: `const limit = undefinedName;
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: "ReferenceError: undefinedName is not defined (line 1)",
  },
  {
    name: "a JavaScript syntax error names its line",
    code: `function matchDisputedCharge(nums, target) {
  if (nums.length > 0 {
    return [0, 1];
  }
  return [];
}
`,
    setupError: "SyntaxError: Unexpected token '{' (line 2)",
    category: "syntax",
  },
  {
    name: "a SyntaxError the code throws as it runs names no category",
    code: `throw new SyntaxError("Unexpected token '{'");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: "SyntaxError: Unexpected token '{' (line 1)",
  },
  {
    name: "a SyntaxError from text the code parses names no category",
    code: `const pairs = JSON.parse("{");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError:
      "SyntaxError: Expected property name or '}' in JSON at position 1 (line 1 column 2) (line 1)",
  },
  {
    // A hashbang is a syntax error after the parse check's own first lines,
    // so the check reads it as a comment.
    name: "a hashbang before a thrown SyntaxError names no category",
    code: `#!/usr/bin/env node
throw new SyntaxError("thrown");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: "SyntaxError: thrown (line 2)",
  },
  {
    // A function body accepts a top-level return and a script does not. The
    // parse check holds the code to a script's rules, so a stray return, as
    // after a lost function line, is the code failing to build.
    name: "a top-level return names a syntax error",
    code: `return [];
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: "SyntaxError: Illegal return statement (line 1)",
    category: "syntax",
  },
  {
    // A block rejects a var and a function of one name, and a script does
    // not, so the parse check must not read this as a syntax error.
    name: "a var and a function of one name before a thrown SyntaxError names no category",
    code: `var matchDisputedCharge = null;
throw new SyntaxError("thrown");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: "SyntaxError: thrown (line 2)",
  },
  {
    name: "a block the code never closes names the code's last line",
    code: `function matchDisputedCharge(nums, target) {
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] === target) return [i];
  return [];
}
`,
    setupError:
      "SyntaxError: the code ends before a block, string, comment or statement is finished (line 5)",
    category: "syntax",
  },
  {
    name: "a string the code never closes names no word of the runner",
    code: `function matchDisputedCharge(nums, target) {
  const label = \`pair;
  return [0, 1];
}
`,
    setupError:
      "SyntaxError: the code ends before a block, string, comment or statement is finished (line 4)",
    category: "syntax",
  },
  {
    name: "a statement the code never finishes names the code's last line",
    code: `function matchDisputedCharge(nums, target) {
  return [0, 1];
}
const limit =
`,
    setupError:
      "SyntaxError: the code ends before a block, string, comment or statement is finished (line 4)",
    category: "syntax",
  },
  {
    name: "a runner check after the code returned keeps its bare message",
    judge: "runtime-error-prefix",
    code: `function keepPrefix(nums) {
  return -1;
}
`,
    error: "Return value must be an integer length for the kept prefix.",
  },
  {
    name: "a thrown JavaScript value that is not an Error is shown as thrown",
    code: `function matchDisputedCharge(nums, target) {
  throw "no pair";
}
`,
    error: "no pair",
  },
  {
    name: "a thrown value that cannot be shown fails its own case only",
    code: `class Odd extends Error {
  toString() {
    throw new Error("unprintable");
  }
}
function matchDisputedCharge(nums, target) {
  if (nums.length === 4) throw new Odd("odd");
  return [0, 1];
}
`,
    error: "odd",
    second: true,
  },
  {
    name: "a thrown value with no text at all fails its own case only",
    code: `function matchDisputedCharge(nums, target) {
  if (nums.length === 4) throw Object.create(null);
  return [0, 1];
}
`,
    error: "The code threw a value that cannot be shown.",
    second: true,
  },
  {
    name: "a JavaScript error names the line that built it, not the line that threw it",
    code: `function make() {
  return new Error("made here");
}
function matchDisputedCharge(nums, target) {
  const error = make();
  throw error;
}
`,
    error: "Error: made here (line 2)",
  },
  {
    name: "an empty thrown string still fails its case with a reason",
    code: `function matchDisputedCharge(nums, target) {
  if (nums.length === 4) throw "";
  return [0, 1];
}
`,
    error: "The code threw an empty value.",
    second: true,
  },
  {
    name: "an error whose stack cannot be read keeps its message",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("original failure");
  Object.defineProperty(error, "stack", {
    get() {
      throw new Error("no stack");
    },
  });
  throw error;
}
`,
    error: "original failure",
  },
  // Three breaks the editor does not draw put the error past the code's
  // newline count, so only the engine's own count still finds the frame.
  ...["\u2028", "\u2029"].flatMap((lineBreak) => {
    const label = lineBreak === "\u2028" ? "U+2028" : "U+2029";
    return [
      {
        name: `${label} in the code drops the line rather than misplace it`,
        code: `function matchDisputedCharge(nums, target) {
  const note = "a${lineBreak}b${lineBreak}c${lineBreak}d";
  const seen = new Map();
  return nums[100].x;
}
`,
        error: "TypeError: Cannot read properties of undefined (reading 'x')",
      },
      {
        name: `${label} in the code keeps the browser's syntax error`,
        code: `function matchDisputedCharge(nums, target) {
  const note = "a${lineBreak}b${lineBreak}c${lineBreak}d";
  if (nums.length > 0 {
    return [0, 1];
  }
  return [];
}
`,
        setupError: "SyntaxError: Unexpected token '{'",
        category: "syntax",
      },
      {
        name: `${label} in the code still names a string it never closes`,
        code: `function matchDisputedCharge(nums, target) {
  const note = "a${lineBreak}b${lineBreak}c${lineBreak}d";
  const label = \`pair;
  return [0, 1];
}
`,
        setupError:
          "SyntaxError: the code ends before a block, string, comment or statement is finished",
        category: "syntax",
      },
    ];
  }),
  {
    name: "code with CRLF line endings keeps its line",
    code: "function matchDisputedCharge(nums, target) {\r\n  const seen = new Map();\r\n  return nums[100].x;\r\n}\r\n",
    error:
      "TypeError: Cannot read properties of undefined (reading 'x') (line 3)",
  },
  {
    name: "code left open with bare CR line endings is named at its last line",
    code: "function matchDisputedCharge(nums, target) {\r  if (nums.length) {\r",
    setupError:
      "SyntaxError: the code ends before a block, string, comment or statement is finished (line 2)",
    category: "syntax",
  },
  {
    name: "an error's stack reads as before once the runner has named its line",
    code: `const ERR = new RangeError("no pair");
function matchDisputedCharge(nums, target) {
  if (nums.length === 4) throw ERR;
  return typeof ERR.stack === "string" ? [0, 1] : [];
}
`,
    error: "RangeError: no pair (line 1)",
    second: true,
  },
  {
    name: "an error's stack reads as the code's own format made it",
    code: `Error.prepareStackTrace = () => "mine";
const ERR = new TypeError("bad");
function matchDisputedCharge(nums, target) {
  if (nums.length === 4) throw ERR;
  return ERR.stack === "mine" ? [0, 1] : [];
}
`,
    error: "TypeError: bad (line 2)",
    second: true,
  },
  {
    name: "an empty string thrown at the top level still says why",
    code: `function matchDisputedCharge(nums, target) {}
throw "";
`,
    setupError: "The code threw an empty value. (line 2)",
  },
  {
    name: "a 60-character error name comes through whole",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"E".repeat(ERROR_NAME_WIDTH)}";
  throw error;
}
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH)}: boom (line 2)`,
  },
  {
    name: "a 61-character error name is shortened",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"E".repeat(ERROR_NAME_WIDTH + 1)}";
  throw error;
}
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH - 3)}...: boom (line 2)`,
  },
  {
    name: "a cut that ends after a whole character keeps it",
    code: `function matchDisputedCharge(nums, target) {
  throw new RangeError("x" + "\u{1F600}".repeat(195));
}
`,
    error: `RangeError: x${emojiBeside("RangeError: x (line 2)")} (line 2)`,
  },
  {
    name: "an error inside eval names the line that ran it",
    code: `function matchDisputedCharge(nums, target) {
  const seen = new Map();
  return eval("null.x");
}
`,
    error: "TypeError: Cannot read properties of null (reading 'x') (line 3)",
  },
  {
    name: "an error inside eval names the line that ran it through call sites",
    code: `Error.prepareStackTrace = (_, frames) => frames;
function matchDisputedCharge(nums, target) {
  return eval("null.x");
}
`,
    error: "TypeError: Cannot read properties of null (reading 'x') (line 3)",
  },
  {
    name: "a text of the code's own is kept whole beside a long name",
    code: `class Odd extends Error {
  toString() {
    return "custom text";
  }
}
function matchDisputedCharge(nums, target) {
  const error = new Odd("m");
  error.name = "N".repeat(70);
  throw error;
}
`,
    error: "custom text (line 7)",
  },
  {
    name: "a throw from the runner's own top level names no line",
    code: `"use strict";
Object.defineProperty(self, "__codetrialEntry", { value: null });
function matchDisputedCharge(nums, target) {}
`,
    setupError:
      "TypeError: Cannot assign to read only property '__codetrialEntry' of object '#<DedicatedWorkerGlobalScope>'",
  },
  {
    name: "top-level text with no colon is cut, not shortened as a name",
    code: `function matchDisputedCharge(nums, target) {}
throw "z".repeat(500);
`,
    setupError: `${"z".repeat(ERROR_LENGTH - " (line 2)".length)} (line 2)`,
  },
  {
    name: "a value given a stack keeps its message beside the line",
    code: `function matchDisputedCharge(nums, target) {
  const problem = { message: "bad input" };
  Error.captureStackTrace(problem);
  throw problem;
}
`,
    error: "bad input (line 3)",
  },
  {
    name: "an error whose message changed after its stack was read keeps its line",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("a");
  const seen = error.stack;
  error.message = "${"x".repeat(300)}";
  throw error;
}
`,
    // The new message is longer than the whole first frame line of the old
    // stack, so cutting the new opening from the old text would lose the line.
    error: `Error: ${"x".repeat(300)} (line 2)`,
  },
  {
    name: "a lone surrogate in a message in a case is replaced",
    code: `function matchDisputedCharge(nums, target) {
  throw new Error("half \\ud800 a pair");
}
`,
    error: "Error: half \ufffd a pair (line 2)",
  },
  {
    name: "a lone surrogate in a message at the top level is replaced",
    code: `function matchDisputedCharge(nums, target) {}
throw new Error("half \\udc00 a pair");
`,
    setupError: "Error: half \ufffd a pair (line 2)",
  },
  {
    name: "an error thrown inside eval at the top level names no line",
    code: `function matchDisputedCharge(nums, target) {}
const a = 1;
eval("\\n\\nthrow new Error('inside eval')");
`,
    // The event's line is the eval source's own, so none is named.
    setupError: "Error: inside eval",
  },
  {
    name: "an error thrown by new Function at the top level names no line",
    code: `function matchDisputedCharge(nums, target) {}
const a = 1;
new Function("\\n\\nthrow new Error('inside a function')")();
`,
    setupError: "Error: inside a function",
  },
  {
    name: "a String method the code replaced fails only its case",
    code: `function matchDisputedCharge(nums, target) {
  if (nums.length === 4) {
    String.prototype.toWellFormed = () => {
      throw new Error("replaced");
    };
    throw new Error("boom");
  }
  return [0, 1];
}
`,
    error: "The code threw a value that cannot be shown.",
    second: true,
  },
  {
    name: "a sentence thrown at the top level keeps its whole text",
    code: `function matchDisputedCharge(nums, target) {}
throw "The input must be sorted in ascending order before any search runs: got 5";
`,
    setupError:
      "The input must be sorted in ascending order before any search runs: got 5 (line 2)",
  },
  {
    name: "a long error name thrown at the top level keeps the message and the bound",
    code: `const error = new Error("boom");
error.name = "${"E".repeat(450)}";
throw error;
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: `${"E".repeat(ERROR_NAME_WIDTH - 3)}...: boom (line 1)`,
  },
  {
    name: "a long error name keeps the message and the bound",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"E".repeat(450)}";
  throw error;
}
`,
    error: `${"E".repeat(ERROR_NAME_WIDTH - 3)}...: boom (line 2)`,
  },
  {
    name: "an error with no name and no message still says why its case failed",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error();
  error.name = "";
  throw error;
}
`,
    error: "The code threw an empty value. (line 2)",
  },
  // A character outside the basic plane takes two UTF-16 units; each cut backs
  // up one unit rather than end between them, since a lone surrogate makes the
  // agent drop the whole test-results packet.
  {
    name: "a cut before the line never splits a character",
    code: `function matchDisputedCharge(nums, target) {
  throw new RangeError("${"\u{1F600}".repeat(195)}");
}
`,
    error: `RangeError: ${emojiBeside("RangeError:  (line 2)")} (line 2)`,
  },
  {
    name: "a cut of a value thrown without a stack never splits a character",
    code: `function matchDisputedCharge(nums, target) {
  throw "a${"\u{1F600}".repeat(200)}";
}
`,
    error: `a${emojiBeside("a")}`,
  },
  {
    name: "a cut of a long name in a case never splits a character",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"\u{1F600}".repeat(40)}";
  throw error;
}
`,
    error: `${clippedEmoji}...: boom (line 2)`,
  },
  {
    name: "a cut of a long name at the top level never splits a character",
    code: `const error = new Error("boom");
error.name = "${"\u{1F600}".repeat(40)}";
throw error;
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: `${clippedEmoji}...: boom (line 1)`,
  },
  {
    name: "a cut of a top-level message never splits a character",
    code: `throw new RangeError("${"\u{1F600}".repeat(195)}");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: `RangeError: ${emojiBeside("RangeError:  (line 1)")} (line 1)`,
  },
  {
    name: "a long error in a case keeps its line within the bound",
    code: `function matchDisputedCharge(nums, target) {
  throw new Error("${"x".repeat(500)}");
}
`,
    error:
      `Error: ${"x".repeat(500)}`.slice(0, ERROR_LENGTH - " (line 2)".length) +
      " (line 2)",
  },
  {
    name: "a long top-level error keeps its line within the bound",
    code: `const limit = ${"a".repeat(ERROR_LENGTH)};
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError:
      `ReferenceError: ${"a".repeat(ERROR_LENGTH)} is not defined`.slice(
        0,
        ERROR_LENGTH - " (line 1)".length,
      ) + " (line 1)",
  },
];

browserSuite({
  handle: (_request, response, url) => {
    if (!Object.hasOwn(judges, url.pathname)) return false;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(judges[url.pathname]));
    return true;
  },
});

for (const {
  name,
  judge = "runtime-error-lines",
  code,
  error,
  setupError,
  category = null,
  second,
  passes,
} of javascript) {
  it(name, async (t) => {
    const page = await openPage(t);
    await page.goto(`${base}/observer.html`);
    const summary = await page.evaluate(
      async ([judge, code]) => {
        const { runBrowserTests } = await import("/runners.js");
        return runBrowserTests(judge, code, "javascript");
      },
      [judge, code],
    );
    assert.equal(summary.setupError, setupError);
    assert.equal(summary.diagnostic?.category ?? null, category);
    if (error !== undefined) assert.equal(summary.cases[0].error, error);
    if (second) assert.equal(summary.cases[1].pass, true);
    if (passes) assert.equal(summary.cases[0].pass, true);
  });
}

it("an uncaught error event with no line names none", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/observer.html`);
  const summary = await page.evaluate(async () => {
    // An error event that has no location reports line 0; a stand-in
    // Worker sends one, since a real script always has a line.
    self.Worker = class {
      postMessage() {
        setTimeout(() =>
          this.onerror({ message: "Uncaught Error: lost", lineno: 0 }),
        );
      }
      terminate() {}
    };
    const { runBrowserTests } = await import("/runners.js");
    return runBrowserTests(
      "runtime-error-lines",
      "function matchDisputedCharge(nums, target) {}\n",
      "javascript",
    );
  });
  assert.equal(summary.setupError, "Error: lost");
});

// A SyntaxError sends the code to a second worker that only parses it. When
// that worker cannot start, as on a page at its worker limit, the run still
// ends with the error, uncategorized, and the URL made for it is revoked.
it("a parse check that cannot start still ends the run", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/observer.html`);
  const result = await page.evaluate(async () => {
    const created = [];
    const revoked = new Set();
    const make = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = make(blob);
      created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revoked.add(url);
      revoke(url);
    };
    let workers = 0;
    self.Worker = class {
      constructor() {
        if (++workers > 1) throw new Error("too many workers");
      }
      postMessage() {
        setTimeout(() =>
          this.onerror({
            message: "Uncaught SyntaxError: Unexpected token '{'",
            lineno: 0,
          }),
        );
      }
      terminate() {}
    };
    const { runBrowserTests } = await import("/runners.js");
    const summary = await Promise.race([
      runBrowserTests(
        "runtime-error-lines",
        "function matchDisputedCharge(nums, target) {}\n",
        "javascript",
      ),
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    return {
      summary,
      workers,
      parseUrlRevoked: revoked.has(created.at(-1)),
    };
  });
  assert.notEqual(result.summary, null, "the run never settled");
  assert.equal(result.workers, 2);
  assert.equal(result.summary.setupError, "SyntaxError: Unexpected token '{'");
  assert.equal(result.summary.diagnostic ?? null, null);
  assert.equal(result.parseUrlRevoked, true);
});

// None of the code runs in the check worker. Code shaped to close a wrapper
// early and loop is a script that does not parse, so the run names it a
// syntax error without waiting for the check to give up.
it("code shaped to close a wrapper and loop cannot stall the check", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/observer.html`);
  const { summary, elapsed } = await page.evaluate(async () => {
    const { runBrowserTests } = await import("/runners.js");
    const start = performance.now();
    const summary = await runBrowserTests(
      "runtime-error-lines",
      "function f(n) { return n; }\n});\nwhile (true) {}\n(function () {\n",
      "javascript",
    );
    return { summary, elapsed: performance.now() - start };
  });
  assert.match(summary.setupError, /^SyntaxError: /);
  assert.equal(summary.diagnostic?.category, "syntax");
  assert.ok(elapsed < 2500, `the run took ${Math.round(elapsed)} ms`);
});

// A parse check that never answers is ended by its own timer. That says
// nothing about the code, so the run's SyntaxError stays uncategorized.
it("a parse check that never answers names no category", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/observer.html`);
  const { summary, workers } = await page.evaluate(async () => {
    let workers = 0;
    self.Worker = class {
      constructor() {
        workers++;
      }
      // Only the run's worker is sent a message, so the check stays silent.
      postMessage() {
        setTimeout(() =>
          this.onerror({
            message: "Uncaught SyntaxError: Unexpected token '{'",
            lineno: 0,
          }),
        );
      }
      terminate() {}
    };
    const { runBrowserTests } = await import("/runners.js");
    const summary = await runBrowserTests(
      "runtime-error-lines",
      "function matchDisputedCharge(nums, target) {}\n",
      "javascript",
    );
    return { summary, workers };
  });
  assert.equal(workers, 2);
  assert.equal(summary.setupError, "SyntaxError: Unexpected token '{'");
  assert.equal(summary.diagnostic?.category ?? null, null);
});

// The parse check names a syntax category only on the parse error itself. A
// check worker that fails to load or is killed fires an error with an empty
// message, and the run's SyntaxError then stays uncategorized, since it may
// have been thrown as the code ran.
for (const [check, category] of [
  ["Uncaught SyntaxError: Unexpected token '{'", "syntax"],
  ["", null],
]) {
  it(`a parse check failing with ${JSON.stringify(check)} names ${category}`, async (t) => {
    const page = await openPage(t);
    await page.goto(`${base}/observer.html`);
    const summary = await page.evaluate(async (check) => {
      let workers = 0;
      self.Worker = class {
        constructor() {
          // The parse worker posts on its own, with no message sent to it.
          if (++workers > 1)
            setTimeout(() => this.onerror({ message: check, lineno: 0 }));
        }
        postMessage() {
          setTimeout(() =>
            this.onerror({
              message: "Uncaught SyntaxError: Unexpected token '{'",
              lineno: 0,
            }),
          );
        }
        terminate() {}
      };
      const { runBrowserTests } = await import("/runners.js");
      return runBrowserTests(
        "runtime-error-lines",
        "function matchDisputedCharge(nums, target) {}\n",
        "javascript",
      );
    }, check);
    assert.equal(summary.setupError, "SyntaxError: Unexpected token '{'");
    assert.equal(summary.diagnostic?.category ?? null, category);
  });
}

it("an error whose message carries another stack names where it was built", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/observer.html`);
    // The message holds the stack of an Error built on line 2, frame lines and
    // all; the error itself is built on line 4. The exact text holds the
    // worker's own address, so only its start and its line are checked.
    const summary = await page.evaluate(async () => {
      const { runBrowserTests } = await import("/runners.js");
      return runBrowserTests(
        "runtime-error-lines",
        `function matchDisputedCharge(nums, target) {
  const inner = new Error("first try");
  const seen = new Map();
  const outer = new Error("retry failed: " + inner.stack);
  throw outer;
}
`,
        "javascript",
      );
    });
    const error = summary.cases[0].error;
    assert.ok(error.startsWith("Error: retry failed: Error: first try"), error);
    assert.ok(error.endsWith(" (line 4)"), error);
  } finally {
    await page.close();
  }
});
