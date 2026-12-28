// Run with: node --test tests/browser/suite.test.js
//
// What the shared browser suite promises when a test's cleanup hangs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { boundCleanup } from "./suite.js";

/// The hook a test's context ends up with when the test registers `hook`.
function bounded(hook) {
  const context = { after: (registered) => registered };
  boundCleanup(context);
  return context.after(hook);
}

test("a cleanup that never settles is given up on", async (t) => {
  const stuck = bounded(() => new Promise(() => {}));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ended = assert.rejects(stuck(), /waiting for cleanup/);
  t.mock.timers.runAll();
  await ended;
});

test("a cleanup keeps its result and its own error", async () => {
  const closed = bounded(async () => "closed");
  const crashed = bounded(() => {
    throw new Error("the page crashed");
  });
  assert.equal(await closed(), "closed");
  await assert.rejects(crashed(), /the page crashed/);
});
