// A run that uses up its budget, in the real Worker of each local runner: the
// page stops the worker from outside, so what the worker said before then is
// all it can show.

import assert from "node:assert/strict";
import { base, browserSuite, it, openPage } from "./suite.js";

browserSuite();

const cases = [
  { label: "one", input: [1], expected: 1 },
  { label: "two", input: [2], expected: 2 },
  { label: "three", input: [3], expected: 3 },
];
const stuckOnTwo =
  "Execution timed out after 5s while running case 2 (two) - check for an infinite loop.\ninput [2]";

it("a timed-out run names the case it was on", async (t) => {
  const page = await openPage(t);
  await page.route("**/judges/count.json", (route) =>
    route.fulfill({ json: { kind: "function", entry: "count", cases } }),
  );
  await page.goto(`${base}/observer.html`);
  const run = (language, code) =>
    page.evaluate(
      async ([language, code]) => {
        const { runBrowserTests } = await import("/runners.js");
        return runBrowserTests("count", code, language);
      },
      [language, code],
    );
  // Each run has a worker of its own, so they wait out their budgets together.
  const [python, javascript, topLevel] = await Promise.all([
    run("python", "def count(n):\n    while n == 2: pass\n    return n"),
    run("javascript", "function count(n) { while (n === 2); return n; }"),
    run("javascript", "while (true);"),
  ]);
  assert.equal(python.setupError, stuckOnTwo);
  assert.equal(javascript.setupError, stuckOnTwo);
  assert.equal(
    topLevel.setupError,
    "Execution timed out after 5s - check for an infinite loop.",
  );
  for (const summary of [python, javascript, topLevel]) {
    assert.deepEqual(summary.diagnostic, { category: "timeout" });
    assert.deepEqual(summary.cases, []);
  }

  // The answer can post to the page too. A case it could not have been told is
  // an odd result that ends the run, as any other message of its own does.
  const forged = await run(
    "javascript",
    "self.postMessage({ running: 0n }); while (true);",
  );
  assert.equal(forged.setupError, "The run produced no results.");
});
