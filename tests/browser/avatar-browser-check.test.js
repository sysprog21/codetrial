import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { SUPPORTED_MODELS } from "../../web/avatar/model.js";

const root = fileURLToPath(new URL("../../", import.meta.url));

// Run the real CLI with only Playwright replaced. Responses and DOM snapshots
// vary independently: delivery alone cannot prove that the model rendered.
function playwrightFixture(models, settings) {
  const listeners = new Map();
  let selected;
  let current;
  const page = {
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(listener);
    },
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    async setViewportSize() {},
    async goto() {
      selected = models[0].id;
    },
    locator(selector) {
      return {
        async waitFor() {},
        async selectOption(id) {
          if (selector !== "#interviewer-avatar")
            throw new Error(`unexpected selector: ${selector}`);
          selected = id;
        },
        async innerText() {
          return "Confirmed";
        },
      };
    },
    getByRole(role, { name }) {
      return {
        async waitFor() {},
        async isDisabled() {
          return false;
        },
        async click() {
          if (name !== "Start interview") return;
          console.log(`loaded:${selected}`);
          current = settings[selected] ?? {};
          const responseModel = models.find(
            (model) => model.id === (current.responseId ?? selected),
          );
          for (const listener of listeners.get("response") ?? []) {
            listener({
              status: () => current.status ?? 200,
              url: () => responseModel.url,
            });
          }
        },
      };
    },
    async waitForFunction(fn, from, options) {
      if (from === null && current?.readyAfterMs > options.timeout)
        throw new Error("synthetic recovery exceeded the observation deadline");
      if (from !== null && current.stalled)
        throw new Error("synthetic stalled renderer");
      if (from !== null || !current.swapPending) return;
      const mount = { dataset: { avatarState: "stopped" } };
      globalThis.document = { querySelector: () => mount };
      try {
        if (fn()) {
          current = { state: "stopped" };
          return;
        }
        mount.dataset.avatarState = current.state ?? "ready";
        if (!fn()) throw new Error("replacement never reached its final state");
      } finally {
        delete globalThis.document;
      }
    },
    async evaluate(fn) {
      if (!fn.toString().includes("const mount")) return 1;
      const state = current.state ?? "ready";
      return {
        state,
        renderedModelId: current.renderedModelId ?? selected,
        canvases: state === "ready" ? 1 : 0,
        boxHidden: state === "degraded",
        banner: "keep the interview responsive",
        fallbackVisible: state === "unavailable",
        note: "Jim's avatar is unavailable",
      };
    },
  };
  return {
    chromium: {
      async launch() {
        return { newPage: async () => page, close: async () => {} };
      },
    },
  };
}

function check(t, settings = {}, strict = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-live-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = path.join(dir, "playwright.cjs");
  fs.writeFileSync(
    fixture,
    `module.exports = (${playwrightFixture.toString()})(${JSON.stringify(SUPPORTED_MODELS)}, ${JSON.stringify(settings)});`,
  );
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts/browser-check.cjs")],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        ROOT: root,
        BASE_URL: "http://127.0.0.1:1",
        PLAYWRIGHT_PATH: fixture,
        BROWSER_CHECK_FLOW: "avatar",
        BROWSER_CHECK_COMPILER_EXPLORER_BASE_URL: "__default__",
        BROWSER_CHECK_REQUIRE_MODEL: strict ? "1" : "0",
      },
      encoding: "utf8",
      timeout: 30000,
    },
  );
  assert.ifError(result.error);
  return { ...result, output: result.stdout + result.stderr };
}

test("the avatar CLI selects and renders every supported appearance", (t) => {
  const result = check(t);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(
    result.stdout.match(/loaded:[^\n]+/g),
    SUPPORTED_MODELS.map((model) => `loaded:${model.id}`),
  );
});

test("the avatar CLI allows recovery beyond the first download deadline", (t) => {
  const result = check(t, {
    [SUPPORTED_MODELS[0].id]: { readyAfterMs: 81000 },
  });
  assert.equal(result.status, 0, result.output);
});

const replacement = SUPPORTED_MODELS.find((model) => model.id !== "jim");
test("the avatar CLI waits for a replacement queued behind an old parse", (t) => {
  const result = check(t, { [replacement.id]: { swapPending: true } });
  assert.equal(result.status, 0, result.output);
});

for (const status of [0, 404, 500]) {
  test(`strict avatar CLI rejects replacement delivery status ${status}`, (t) => {
    const result = check(t, {
      [replacement.id]: { status, state: "unavailable" },
    });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, new RegExp(replacement.id));
    assert.match(result.output, /model was never delivered/);
  });
}

test("a ready panel cannot hide a missing response in strict mode", (t) => {
  const result = check(t, { [replacement.id]: { status: 404 } });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /model was never delivered/);
});

test("the original response cannot satisfy replacement delivery", (t) => {
  const result = check(t, { [replacement.id]: { responseId: "jim" } });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /model was never delivered/);
});

test("replacement delivery cannot satisfy a canvas rendering original Jim", (t) => {
  const result = check(t, { [replacement.id]: { renderedModelId: "jim" } });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /expected rendered model .* found jim/);
});

test("a revalidated replacement response counts as delivery", (t) => {
  const result = check(t, { [replacement.id]: { status: 304 } });
  assert.equal(result.status, 0, result.output);
});

test("delivered replacement bytes must render even outside strict mode", (t) => {
  const result = check(
    t,
    { [replacement.id]: { state: "unavailable" } },
    false,
  );
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /delivered but did not render/);
});

test("a stalled replacement render loop fails the avatar CLI", (t) => {
  const result = check(t, { [replacement.id]: { stalled: true } });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /render loop is not running/);
});

test("non-strict mode accepts an unreachable replacement's neutral panel", (t) => {
  const result = check(
    t,
    { [replacement.id]: { status: 404, state: "unavailable" } },
    false,
  );
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, new RegExp(`loaded:${replacement.id}`));
});
