import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launchChromium, startStaticServer } from "./source.js";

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
    name: "a stack trace limit set by the code does not lose the line",
    code: `Error.stackTraceLimit = 0;
function matchDisputedCharge(nums, target) {
  const seen = new Map();
  return nums[100].x;
}
`,
    error:
      "TypeError: Cannot read properties of undefined (reading 'x') (line 4)",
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
    name: "a stack trace setting the code locks still fails only its case",
    code: `"use strict";
Object.defineProperty(Error, "stackTraceLimit", { value: 0, writable: false, configurable: false });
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
    setupError: `${"E".repeat(57)}...: boom (line 1)`,
  },
  {
    name: "a long error name keeps the message and the bound",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"E".repeat(450)}";
  throw error;
}
`,
    error: `${"E".repeat(57)}...: boom (line 2)`,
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
    error: `RangeError: ${"\u{1F600}".repeat(189)} (line 2)`,
  },
  {
    name: "a cut of a value thrown without a stack never splits a character",
    code: `function matchDisputedCharge(nums, target) {
  throw "a${"\u{1F600}".repeat(200)}";
}
`,
    error: `a${"\u{1F600}".repeat(199)}`,
  },
  {
    name: "a cut of a long name in a case never splits a character",
    code: `function matchDisputedCharge(nums, target) {
  const error = new Error("boom");
  error.name = "${"\u{1F600}".repeat(40)}";
  throw error;
}
`,
    error: `${"\u{1F600}".repeat(28)}...: boom (line 2)`,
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
    setupError: `${"\u{1F600}".repeat(28)}...: boom (line 1)`,
  },
  {
    name: "a cut of a top-level message never splits a character",
    code: `throw new RangeError("${"\u{1F600}".repeat(195)}");
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError: `RangeError: ${"\u{1F600}".repeat(189)} (line 1)`,
  },
  {
    name: "a long error in a case keeps its line within the bound",
    code: `function matchDisputedCharge(nums, target) {
  throw new Error("${"x".repeat(500)}");
}
`,
    error:
      `Error: ${"x".repeat(500)}`.slice(0, 400 - " (line 2)".length) +
      " (line 2)",
  },
  {
    name: "a long top-level error keeps its line within the bound",
    code: `const limit = ${"a".repeat(400)};
function matchDisputedCharge(nums, target) {
  return [];
}
`,
    setupError:
      `ReferenceError: ${"a".repeat(400)} is not defined`.slice(
        0,
        400 - " (line 1)".length,
      ) + " (line 1)",
  },
];

let browser, server, base;
before(async () => {
  browser = await launchChromium();
  if (!browser) return;
  ({ server, base } = await startStaticServer({
    handle: (_request, response, url) => {
      if (!Object.hasOwn(judges, url.pathname)) return false;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(judges[url.pathname]));
      return true;
    },
  }));
});
after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

for (const {
  name,
  judge = "runtime-error-lines",
  code,
  error,
  setupError,
  second,
} of javascript) {
  test(name, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage();
    try {
      await page.goto(`${base}/observer.html`);
      const summary = await page.evaluate(
        async ([judge, code]) => {
          const { runBrowserTests } = await import("/runners.js");
          return runBrowserTests(judge, code, "javascript");
        },
        [judge, code],
      );
      assert.equal(summary.setupError, setupError);
      if (error !== undefined) assert.equal(summary.cases[0].error, error);
      if (second) assert.equal(summary.cases[1].pass, true);
    } finally {
      await page.close();
    }
  });
}
