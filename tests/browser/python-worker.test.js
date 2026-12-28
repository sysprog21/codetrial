import assert from "node:assert/strict";
import { base, browserSuite, it, openPage } from "./suite.js";

browserSuite();

const answer = "def count(n): return n";

it("Python keeps a live runtime and replaces one an answer ended", async (t) => {
  const page = await openPage(t);
  await page.route("**/judges/count.json", (route) =>
    route.fulfill({
      json: {
        kind: "function",
        entry: "count",
        cases: [1, 2, 3].map((n) => ({ input: [n], expected: n })),
      },
    }),
  );
  await page.goto(`${base}/observer.html`);
  let workers = 0;
  page.on("worker", () => workers++);
  const run = (code) =>
    page.evaluate(async (code) => {
      const { runBrowserTests } = await import("/runners.js");
      return runBrowserTests("count", code, "python");
    }, code);

  // Errors a healthy runtime survives, the last one past the driver's own
  // handlers.
  const raised = await run(`import sys
def count(n):
    if n == 2:
        sys.exit(3)
    return n`);
  assert.deepEqual(
    raised.cases.map((c) => c.pass),
    [true, false, true],
  );
  assert.match(raised.cases[1].error, /^SystemExit: 3/);
  assert.match((await run("def count(")).setupError, /SyntaxError/);
  assert.match(
    (await run("def count(n): raise KeyboardInterrupt")).setupError,
    /^Traceback/,
  );
  assert.equal((await run(answer)).passed, 3);
  assert.equal(workers, 1);

  const endings = [
    [
      /^Program terminated with exit\(3\)$/,
      `import os
def count(n):
    if n == 2:
        os._exit(3)
    return n`,
    ],
    [
      /call stack/,
      `import sys
from functools import lru_cache
sys.setrecursionlimit(10**6)
@lru_cache(None)
def depth(k): return 0 if k == 0 else 1 + depth(k - 1)
def count(n): return depth(100000)`,
    ],
  ];
  for (const [message, code] of endings) {
    const before = workers;
    const ended = await run(code);
    assert.match(ended.setupError, message);
    assert.equal(ended.passed, 0);
    assert.equal(ended.total, 3);
    assert.deepEqual(ended.cases, []);
    assert.equal(workers, before);

    const next = await run(answer);
    assert.equal(next.setupError, undefined);
    assert.equal(next.passed, 3);
    assert.equal(workers, before + 1);
  }

  // An exit left on the event loop ends the runtime after its own run passed,
  // so only the run after it can report the loss.
  const exit = page.waitForEvent("pageerror");
  const scheduled = await run(`import asyncio, os
asyncio.get_event_loop().call_later(0, os._exit, 3)
def count(n): return n`);
  assert.equal(scheduled.passed, 3);
  assert.match((await exit).message, /exit\(3\)/);
  assert.match((await run(answer)).setupError, /^Pyodide already exited/);
  assert.equal(workers, 3);
  assert.equal((await run(answer)).passed, 3);
  assert.equal(workers, 4);

  // The driver shares the answer's json module, so an answer can make the
  // worker post null. That is a setup error, not a run that never replied.
  const empty = await run(`import json
json.dumps = lambda *args, **kwargs: "null"
def count(n): return n`);
  assert.match(empty.setupError, /null/);
  assert.equal(workers, 4);
});
