import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launchChromium, startStaticServer } from "./source.js";
import { until } from "./wait.js";
let browser, server, base;
before(async () => {
  browser = await launchChromium();
  if (browser) ({ server, base } = await startStaticServer());
});
after(async () => {
  await browser?.close();
  await new Promise((r) => (server ? server.close(r) : r()));
});
async function fixture(t, role, deferredRun = false, options = {}) {
  if (!browser) {
    t.skip("playwright chromium unavailable");
    return;
  }
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript((missingClipboard) => {
    window.peerCopies = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: missingClipboard
        ? undefined
        : { writeText: async (text) => window.peerCopies.push(text) },
    });
    window.peerTicks = [];
    window.watchTicks = [];
    const original = window.setInterval;
    window.setInterval = (fn, ms, ...args) =>
      ms === 5000
        ? (window.peerTicks.push(fn), 9999)
        : ms === 20000
          ? (window.watchTicks.push(fn), 8888)
          : original(fn, ms, ...args);
  }, options.missingClipboard);
  const state = {
    status: "active",
    version: 3,
    serverNow: Math.floor(Date.now() / 1000),
    you: { slot: 0 },
    settings: { language: "javascript" },
    members: [
      { slot: 0, login: "a" },
      { slot: 1, login: "b" },
    ],
    currentRound: {
      index: 0,
      status: options.feedback
        ? "feedback"
        : options.finishing
          ? "finishing"
          : "active",
      role,
      deadline: Math.floor(Date.now() / 1000) + 1500,
    },
  };
  const snapshot = {
    revision: options.emptyInitial ? 0 : 2,
    language: "javascript",
    code: options.emptyInitial ? "" : "const initial = 1;",
    tests: null,
  };
  let reads = 0,
    owner = "original",
    writes = 0;
  await page.route("**/api/peer/sessions/s", (r) => r.fulfill({ json: state }));
  let problemReads = 0;
  await page.route("**/api/peer/sessions/s/rounds/0/problem", (r) => {
    problemReads++;
    return r.fulfill(
      options.failInitial && problemReads === 1
        ? { status: 503, json: { code: "database_unavailable" } }
        : { json: { page: "chargeback-pair-match", title: "Pair" } },
    );
  });
  await page.route("**/api/peer/sessions/s/rounds/0/guide", (r) =>
    r.fulfill({ json: { contract: "Find pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/0/snapshot", (r) => {
    if (r.request().method() === "PUT") {
      writes++;
      if (options.cas) {
        const body = r.request().postDataJSON();
        if (body.expectedRevision !== snapshot.revision)
          return r.fulfill({ status: 409, json: { code: "version_conflict" } });
        snapshot.revision++;
        snapshot.code = body.code;
        snapshot.tests = body.tests;
        return r.fulfill({ json: { revision: snapshot.revision } });
      }
      return r.fulfill({ status: 409, json: { code: "lease_lost" } });
    }
    reads++;
    return r.fulfill({ json: snapshot });
  });
  const writerRequests = [];
  await page.route("**/api/peer/sessions/s/rounds/0/writer", (r) => {
    const body = r.request().postDataJSON();
    writerRequests.push(body);
    if (options.takeoverRace && reads > 0) snapshot.revision++;
    if (body.previousLease && body.previousLease !== owner)
      return r.fulfill({ status: 409, json: { code: "lease_lost" } });
    owner = body.previousLease ? "renewed" : "original";
    return r.fulfill({ json: { lease: owner } });
  });
  if (options.feedback)
    await page.route("**/api/peer/sessions/s/rounds/0/feedback", (r) => {
      if (r.request().method() === "PUT") {
        options.feedback.payload = r.request().postDataJSON();
        options.feedback.submitted = options.feedback.payload.submitted;
        return r.fulfill({ json: { saved: true } });
      }
      return r.fulfill({ json: { feedback: [options.feedback] } });
    });
  if (deferredRun)
    await page.route("**/runners.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: `export async function runBrowserTests(_problem, _code, _language, onStatus) { onStatus("running"); return new Promise(resolve => { window.finishPeerRun = (label = "obsolete result", setupError) => resolve(setupError ? {setupError} : {passed:1,total:1,cases:[{label,pass:true}]}); }); }`,
      }),
    );
  if (options.audio)
    await page.route("**/vendor/livekit-client.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: `window.connectionAttempts=0;window.LivekitClient={RoomEvent:{},Room:class{localParticipant={trackPublications:new Map(),setMicrophoneEnabled:async()=>{}};on(){}async connect(){window.connectionAttempts++}async disconnect(){}}};`,
      }),
    );
  await page.goto(`${base}/peer-interview.html?session=s`);
  if (options.failInitial)
    await page.waitForFunction(() =>
      document
        .getElementById("peer-error")
        .textContent.includes("The service is busy"),
    );
  else
    await page.waitForFunction(
      () =>
        document.getElementById("editor").value.length > 0 &&
        window.peerTicks.length === 2,
    );
  return {
    page,
    state,
    snapshot,
    writerRequests,
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    takeover() {
      owner = "other";
    },
  };
}
test("interviewer polling refreshes authoritative code and test results", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  f.snapshot.revision = 3;
  f.snapshot.code = "const authoritative = 2;";
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "fresh result", pass: true }],
  };
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () =>
      document.getElementById("editor").value === "const authoritative = 2;",
    {},
    { timeout: 3000 },
  );
  assert.match(
    await f.page.locator("#peer-results").textContent(),
    /fresh result/,
  );
});

test("peer Copy results copies displayed text, retries failures and clears with the snapshot", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  const { page } = f;
  const button = page.getByRole("button", {
    name: "Copy results",
    exact: true,
  });
  assert.equal(await page.locator("[data-copy-results]").count(), 1);
  assert.equal(await button.isVisible(), false);
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 2,
    cases: [
      {
        label: "passing pair",
        pass: true,
        input: "[[2,7],9]",
        expected: "[0,1]",
        got: "[0,1]",
        timeMs: 1,
      },
      {
        label: "failed pair",
        pass: false,
        input: "[[3,2,4],6]",
        expected: "[1,2]",
        got: "[]",
        timeMs: 2,
      },
    ],
  };
  await page.evaluate(() => window.peerTicks[0]());
  await button.waitFor({ state: "visible" });
  const original = await page.locator("#peer-results").innerHTML();
  const code = await page.locator("#editor").inputValue();
  await button.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.peerCopies.length === 1);
  const copied = await page.evaluate(() => window.peerCopies[0]);
  assert.equal(
    copied,
    "1/2 test cases passed\n\nOK passing pair 1ms\nFAIL failed pair 2ms\ninput [[3,2,4],6]\nexpected [1,2]\ngot []",
  );
  assert.match(copied, /1\/2 test cases passed/);
  assert.match(copied, /OK passing pair/);
  assert.match(copied, /FAIL failed pair/);
  assert.match(copied, /input .*\nexpected .*\ngot /);
  assert.doesNotMatch(copied, /Run finished\.|Copy results|Copied!/);
  assert.equal(await page.locator("#peer-results").innerHTML(), original);
  assert.equal(await page.locator("#editor").inputValue(), code);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Denied");
    };
  });
  await button.click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-copy-results-status]")
      .textContent.includes("Could not copy results"),
  );
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) =>
      window.peerCopies.push(text);
  });
  await button.click();
  await page.waitForFunction(() => window.peerCopies.length === 2);
  assert.equal(await page.evaluate(() => window.peerCopies[1]), copied);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      new Promise((resolve) => {
        window.finishPeerCopy = resolve;
      });
  });
  await button.click();
  await repaintPeerSnapshot(page);
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "Copying...",
  );
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await page.evaluate(() => window.finishPeerCopy());
  await page.waitForFunction(
    () =>
      document.querySelector("[data-copy-results-status]").textContent ===
      "Copied!",
  );
  await button.focus();
  await page.evaluate(() => {
    window.headingAtFocus = [];
    document
      .querySelector("#peer-results-label")
      .addEventListener("focus", (event) => {
        window.headingAtFocus.push(event.target.textContent);
      });
  });
  f.snapshot.revision++;
  f.snapshot.tests = null;
  await page.evaluate(() => window.peerTicks[0]());
  await page.waitForFunction(
    () =>
      document.querySelector("#peer-results").textContent ===
      "Run your code to see results.",
  );
  assert.equal(await button.isVisible(), false);
  assert.equal(
    await page.locator("#peer-results").textContent(),
    "Run your code to see results.",
  );
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "peer-results-label",
  );
  assert.equal(
    await page.locator("#peer-results-label").textContent(),
    "Tests",
  );
  assert.deepEqual(await page.evaluate(() => window.headingAtFocus), ["Tests"]);
});

test("peer Copy results keeps the reader's scroll position", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  const { page } = f;
  await page.setViewportSize({ width: 900, height: 500 });
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "example result", pass: true }],
  };
  await page.evaluate(() => window.peerTicks[0]());
  const button = page.locator("[data-copy-results]");
  await button.waitFor({ state: "visible" });
  await button.click();
  await page.waitForFunction(() => window.scrollY > 0);
  await page.mouse.move(420, 220);
  await page.mouse.wheel(0, -5000);
  await page.waitForFunction(() => window.scrollY === 0);
  const before = await page.evaluate(() => window.scrollY);
  f.snapshot.revision++;
  f.snapshot.tests = null;
  f.snapshot.code = "const changed = 2;";
  await page.evaluate(() => window.peerTicks[0]());
  await button.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "peer-results-label",
  );
  assert.equal(
    await page.evaluate(() => window.scrollY),
    before,
    "snapshot invalidation must not scroll the reader's page",
  );
});

test("peer Copy results is hidden during reruns and editing invalidates pending feedback", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  if (!f) return;
  const { page } = f;
  const button = page.locator("[data-copy-results]");
  assert.equal(await button.count(), 1);
  assert.equal(await button.isVisible(), false);
  for (let run = 0; run < 2; run++) {
    if (run) assert.equal(await button.isVisible(), true);
    await page.evaluate(() => {
      window.finishPeerRun = null;
    });
    await page.locator("#peer-run").click();
    await page.waitForFunction(
      () => typeof window.finishPeerRun === "function",
    );
    assert.equal(await button.isVisible(), false);
    await page.evaluate(() => window.finishPeerRun());
    await page.waitForFunction(
      () => !document.querySelector("#peer-run").disabled,
    );
    assert.equal(await button.isVisible(), true);
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      window.peerCopies.push(text);
      return new Promise((resolve) => {
        window.finishPeerCopy = resolve;
      });
    };
  });
  await button.click();
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "Copying...",
  );
  await page.locator("#editor").fill("const changed = 3;");
  assert.equal(
    await page.locator("#peer-results-label").textContent(),
    "Tests",
  );
  assert.equal(await button.isVisible(), false);
  assert.equal(
    await page.locator("#peer-results").textContent(),
    "Run your code to see results.",
  );
  await page.evaluate(() => window.finishPeerCopy());
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "",
  );
});

test("peer round loading invalidates Copy results before the next problem arrives", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  const { page } = f;
  const button = page.locator("[data-copy-results]");
  assert.equal(await button.count(), 1);
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "prior round", pass: true }],
  };
  await page.evaluate(() => window.peerTicks[0]());
  await button.waitFor({ state: "visible" });
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      new Promise((resolve) => {
        window.finishPeerCopy = resolve;
      });
  });
  await button.click();
  await button.focus();
  await page.evaluate(() => {
    window.headingAtFocus = [];
    document
      .querySelector("#peer-results-label")
      .addEventListener("focus", (event) => {
        window.headingAtFocus.push(event.target.textContent);
      });
  });
  assert.equal(
    await page.locator("#peer-results-label").textContent(),
    "Test results · 1/1",
  );
  let releaseProblem;
  await page.route("**/api/peer/sessions/s/rounds/1/problem", async (route) => {
    await new Promise((resolve) => {
      releaseProblem = resolve;
    });
    await route.fulfill({
      json: { page: "chargeback-pair-match", title: "Pair" },
    });
  });
  await page.route("**/api/peer/sessions/s/rounds/1/guide", (route) =>
    route.fulfill({ json: { contract: "Find pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/1/snapshot", (route) =>
    route.fulfill({
      json: { revision: 0, language: "javascript", code: "", tests: null },
    }),
  );
  f.state.currentRound.index = 1;
  const refreshing = page.evaluate(() => window.peerTicks[0]());
  try {
    await until(() => typeof releaseProblem === "function");
    assert.equal(
      await page.locator("#peer-results-label").textContent(),
      "Tests",
    );
    assert.deepEqual(await page.evaluate(() => window.headingAtFocus), [
      "Tests",
    ]);
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "peer-results-label",
    );
    assert.equal(await button.isVisible(), false);
    assert.equal(
      await page.locator("#peer-results").textContent(),
      "Run your code to see results.",
    );
    await page.evaluate(() => window.finishPeerCopy());
    assert.equal(
      await page.locator("[data-copy-results-status]").textContent(),
      "",
    );
  } finally {
    releaseProblem?.();
    await refreshing;
  }
});
for (const replaced of [false, true])
  test(`expired writer recovery preserves dirty code, takeover=${replaced}`, async (t) => {
    const f = await fixture(t, "candidate");
    if (!f) return;
    await f.page.locator("#editor").fill("const unsaved = 9;");
    if (replaced) f.takeover();
    await f.page.evaluate(() => window.peerTicks[1]());
    await f.page.locator("#peer-download").waitFor({ state: "visible" });
    await f.page.locator("#peer-recover-writer").click({ timeout: 3000 });
    await f.page.waitForFunction(
      () => !document.getElementById("peer-recover-writer").disabled,
    );
    assert.deepEqual(f.writerRequests, [{}, { previousLease: "original" }]);
    assert.equal(
      await f.page.locator("#editor").inputValue(),
      "const unsaved = 9;",
    );
    assert.equal(
      await f.page.locator("#editor").getAttribute("readonly"),
      replaced ? "" : null,
    );
    assert.equal(await f.page.locator("#peer-download").isVisible(), replaced);
  });

test("persisted page restoration resumes polling and preserves unsaved candidate code", async (t) => {
  const f = await fixture(t, "candidate");
  if (!f) return;
  await f.page.locator("#editor").fill("const retained = 7;");
  await f.page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    ),
  );
  f.state.members[1].nickname = "Restored7";
  await f.page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  await f.page.waitForFunction(
    () =>
      document
        .getElementById("peer-partners")
        .textContent.includes("Restored7"),
    {},
    { timeout: 3000 },
  );
  assert.equal(
    await f.page.locator("#editor").inputValue(),
    "const retained = 7;",
  );
});

test("persisted page restoration restarts its timers even when the first refresh fails", async (t) => {
  const f = await fixture(t, "candidate");
  if (!f) return;
  await f.page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    ),
  );
  const before = await f.page.evaluate(() => window.peerTicks.length);
  let failures = 1;
  await f.page.route("**/api/peer/sessions/s", (r) =>
    failures-- > 0
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fallback(),
  );
  await f.page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  await f.page.waitForFunction(
    (count) => window.peerTicks.length === count + 2,
    before,
    { timeout: 3000 },
  );
});

test("sealed round loads final empty code and clears prior test results", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "prior case", pass: true }],
  };
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(() =>
    document.getElementById("peer-results").textContent.includes("prior case"),
  );
  await f.page.route("**/api/peer/sessions/s/rounds/0/feedback", (r) =>
    r.fulfill({ json: {} }),
  );
  f.state.currentRound.status = "feedback";
  f.snapshot.revision++;
  f.snapshot.code = "";
  f.snapshot.tests = null;
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.locator("#peer-feedback-panel").waitFor({ state: "visible" });
  assert.equal(await f.page.locator("#editor").inputValue(), "");
  assert.doesNotMatch(
    await f.page.locator("#peer-results").textContent(),
    /prior case/,
  );
});

test("test completion for older code does not publish stale results or save newer edits", async (t) => {
  const f = await fixture(t, "candidate", true);
  if (!f) return;
  await f.page.locator("#peer-run").click();
  await f.page.waitForFunction(
    () => typeof window.finishPeerRun === "function",
  );
  await f.page.locator("#editor").fill("const newer = 3;");
  await f.page.evaluate(() => window.finishPeerRun());
  await f.page.waitForFunction(
    () => !document.getElementById("peer-run").disabled,
  );
  assert.equal(f.writes, 0);
  assert.doesNotMatch(
    await f.page.locator("#peer-results").textContent(),
    /obsolete result/,
  );
  assert.equal(
    await f.page.locator("#editor").inputValue(),
    "const newer = 3;",
  );
});

test("initial round fetch failure retries without reloading the page", async (t) => {
  const f = await fixture(t, "candidate", false, { failInitial: true });
  if (!f) return;
  assert.equal(await f.page.evaluate(() => window.peerTicks.length), 2);
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () => !document.getElementById("editor").readOnly,
    {},
    { timeout: 3000 },
  );
  assert.equal(
    await f.page.locator("#editor").inputValue(),
    "const initial = 1;",
  );
});

test("unsaved round uses starter while saved empty code remains empty", async (t) => {
  const f = await fixture(t, "interviewer", false, { emptyInitial: true });
  if (!f) return;
  assert.ok((await f.page.locator("#editor").inputValue()).length > 0);
  f.snapshot.revision = 1;
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () => document.getElementById("editor").value === "",
    {},
    { timeout: 3000 },
  );
});

test("token resolution during persisted suspension does not reconnect audio", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  if (!f) return;
  let release;
  let requested;
  const pending = new Promise((resolve) => {
    requested = resolve;
  });
  await f.page.route("**/api/peer/sessions/s/token", (r) => {
    release = () =>
      r.fulfill({ json: { url: "wss://example", token: "token" } });
    requested();
  });
  await f.page.locator("#peer-connect").click();
  await pending;
  await f.page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
  );
  await release();
  await f.page.waitForFunction(
    () => !document.getElementById("peer-connect").disabled,
    {},
    { timeout: 3000 },
  );
  assert.equal(await f.page.evaluate(() => window.connectionAttempts), 0);
});

test("writer takeover reads the snapshot after acquiring its lease", async (t) => {
  const f = await fixture(t, "candidate", false, {
    cas: true,
    takeoverRace: true,
  });
  if (!f) return;
  await f.page.locator("#editor").fill("const owned = 8;");
  await f.page.evaluate(() => window.peerTicks[1]());
  await f.page.waitForFunction(
    () =>
      document
        .getElementById("peer-save-status")
        .textContent.includes("Saved to session"),
    {},
    { timeout: 3000 },
  );
  assert.equal(f.snapshot.code, "const owned = 8;");
});

test("snapshot CAS conflict reconciles revision without replacing unsaved code", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  if (!f) return;
  f.snapshot.revision++;
  await f.page.locator("#editor").fill("const retained = 8;");
  const reads = f.reads;
  await f.page.evaluate(() => window.peerTicks[1]());
  await f.page.waitForFunction(
    () =>
      document
        .getElementById("peer-save-status")
        .textContent.includes("Unsaved changes retained"),
    {},
    { timeout: 3000 },
  );
  assert.ok(f.reads > reads);
  assert.equal(
    await f.page.locator("#editor").inputValue(),
    "const retained = 8;",
  );
  await f.page.evaluate(() => window.peerTicks[1]());
  await f.page.waitForFunction(
    () =>
      document
        .getElementById("peer-save-status")
        .textContent.includes("Saved to session"),
    {},
    { timeout: 3000 },
  );
  assert.equal(f.snapshot.code, "const retained = 8;");
});

for (const submitted of [false, true])
  test(`saved feedback hydrates once and respects submitted=${submitted}`, async (t) => {
    const feedback = {
      authorSlot: 0,
      submitted,
      payload: {
        dimensions: {
          preparation: {
            score: 3,
            example: "Saved example",
            improvement: "Try next",
          },
        },
      },
    };
    const f = await fixture(t, "candidate", false, { feedback });
    if (!f) return;
    const input = f.page.locator('[name="preparation:example"]');
    assert.equal(await input.inputValue(), "Saved example");
    assert.equal(await input.isDisabled(), submitted);
    assert.equal(
      await f.page
        .locator('#peer-feedback button[value="submit"]')
        .isDisabled(),
      submitted,
    );
    assert.equal(
      await f.page.locator("#peer-advance").isDisabled(),
      !submitted,
      "the role swap waits for this round's own submitted feedback",
    );
    if (submitted) return;
    await input.fill("Edited example");
    await f.page.evaluate(() => window.peerTicks[0]());
    assert.equal(await input.inputValue(), "Edited example");
    await f.page.locator('#peer-feedback button[value="submit"]').click();
    await input.waitFor({ state: "visible" });
    await f.page.waitForFunction(
      () => document.querySelector('[name="preparation:example"]').disabled,
      {},
      { timeout: 3000 },
    );
    assert.equal(
      feedback.payload.dimensions.preparation.example,
      "Edited example",
    );
  });

test("a candidate page opened while the round is finishing takes a writer lease and saves the final code", async (t) => {
  const f = await fixture(t, "candidate", false, {
    finishing: true,
    cas: true,
  });
  if (!f) return;
  // Outwaits the lease request and the final save that follow the first load.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(f.writerRequests, [{}]);
  assert.equal(f.writes, 1);
});

test("finishing a round reads the session again even when the final save is refused", async (t) => {
  const f = await fixture(t, "candidate");
  if (!f) return;
  await f.page.route("**/api/peer/sessions/s/rounds/0/finish", (r) =>
    r.fulfill({ json: {} }),
  );
  let reads = 0;
  f.page.on("request", (request) => {
    if (request.url().endsWith("/api/peer/sessions/s")) reads++;
  });
  // The fixture refuses every snapshot write with lease_lost.
  await f.page.locator("#peer-finish").click();
  await f.page.waitForFunction(() =>
    document.getElementById("peer-save-status").textContent.includes("expired"),
  );
  await until(() => reads > 0, "a session read after the refused save");
});

test("a snapshot reload that fails after a save conflict is shown, not swallowed", async (t) => {
  const f = await fixture(t, "candidate", false, {
    finishing: true,
    cas: true,
  });
  if (!f) return;
  // The server moved on, so the final save conflicts, and then the reload fails.
  f.snapshot.revision++;
  await f.page.route("**/api/peer/sessions/s/rounds/0/snapshot", (r) =>
    r.request().method() === "GET"
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fallback(),
  );
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(() =>
    document.getElementById("peer-error").textContent.includes("busy"),
  );
});

test("a message from an action survives the next poll", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  // No route answers finishing, so the action fails and says so.
  await f.page.locator("#peer-finish").click();
  await f.page.waitForFunction(
    () => document.getElementById("peer-error").textContent !== "",
  );
  const message = await f.page.locator("#peer-error").textContent();
  // A tick is skipped while another poll is in flight, so keep ticking until
  // a session response lands after the click.
  let polled = 0;
  f.page.on("response", (r) => {
    if (r.url().endsWith("/api/peer/sessions/s")) polled++;
  });
  for (let attempt = 0; attempt < 50 && polled === 0; attempt++) {
    await f.page.evaluate(() => window.peerTicks[0]());
    // Give the response a moment to arrive before ticking again.
    await f.page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  }
  assert.ok(polled > 0, "the session was never polled after the click");
  // The response arriving is not the handler finishing; give it a turn.
  await f.page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  assert.equal(await f.page.locator("#peer-error").textContent(), message);
});

test("the partner's feedback is read as fields, not as raw data", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  await f.page.route("**/api/peer/sessions/s/rounds/0/feedback", (r) =>
    r.fulfill({
      json: {
        feedback: [
          {
            authorSlot: 1,
            submitted: true,
            payload: {
              dimensions: {
                reasoning: {
                  score: 3,
                  example: "Named the invariant early",
                  improvement: "State the complexity sooner",
                },
              },
            },
          },
        ],
      },
    }),
  );
  f.state.currentRound.status = "feedback";
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(() =>
    document
      .getElementById("peer-feedback-results")
      .textContent.includes("Named the invariant early"),
  );
  const text = await f.page.locator("#peer-feedback-results").textContent();
  assert.match(text, /Your partner's feedback/);
  assert.match(text, /Rating 3 of 4/);
  assert.match(text, /To improve: State the complexity sooner/);
  assert.doesNotMatch(text, /authorSlot|payload|[{}]/);
});

test("a cancelled practice says so instead of asking to prepare", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  await f.page.route("**/api/peer/sessions/s/advice", (r) =>
    r.fulfill({ json: { status: "unavailable", advice: [] } }),
  );
  f.state.status = "cancelled";
  f.state.currentRound = null;
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () =>
      document.getElementById("peer-title").textContent ===
      "Practice cancelled",
  );
  assert.match(
    await f.page.locator("#peer-error").textContent(),
    /cancelled\. Start another from the lobby/,
  );
});

test("confirming the swap shows that the partner is awaited", async (t) => {
  const feedback = {
    authorSlot: 0,
    submitted: true,
    payload: { dimensions: {} },
  };
  const f = await fixture(t, "candidate", false, { feedback });
  if (!f) return;
  let advances = 0;
  await f.page.route("**/api/peer/sessions/s/advance", (r) => {
    advances++;
    return r.fulfill({ json: {} });
  });
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () => !document.getElementById("peer-advance").disabled,
  );
  await f.page.locator("#peer-advance").click();
  await f.page.waitForFunction(
    () =>
      document.getElementById("peer-advance").textContent ===
      "Waiting for your partner to confirm",
  );
  // The next poll must keep waiting, not offer the button again.
  // A tick that lands while the click's own refresh is running does nothing,
  // so keep ticking until a poll actually goes out.
  let polled = 0;
  f.page.on("response", (r) => {
    if (r.url().endsWith("/api/peer/sessions/s")) polled++;
  });
  await until(async () => {
    await f.page.evaluate(() => window.peerTicks[0]());
    return polled > 0;
  }, "a session poll after the click");
  // The response arriving is not the handler finishing; give it a turn.
  await f.page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  assert.equal(await f.page.locator("#peer-advance").isDisabled(), true);
  assert.equal(
    await f.page.locator("#peer-advance").textContent(),
    "Waiting for your partner to confirm",
  );
  assert.equal(advances, 1);
});

test("a partner who submits after the practice ended is still shown", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  await f.page.route("**/api/peer/sessions/s/advice", (r) =>
    r.fulfill({ json: { status: "processing", advice: [] } }),
  );
  let partner = false;
  await f.page.route("**/api/peer/sessions/s/rounds/0/feedback", (r) =>
    r.fulfill({
      json: {
        feedback: partner
          ? [
              {
                authorSlot: 1,
                submitted: true,
                payload: {
                  dimensions: { reasoning: { score: 2, example: "Late note" } },
                },
              },
            ]
          : [],
      },
    }),
  );
  f.state.status = "complete";
  f.state.currentRound.status = "feedback";
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(() => window.watchTicks.length === 1);
  partner = true;
  await f.page.evaluate(() => window.watchTicks[0]());
  await f.page.waitForFunction(() =>
    document
      .getElementById("peer-feedback-results")
      .textContent.includes("Late note"),
  );
});

test("the late-feedback watch spends nothing while hidden and reads one at a time", async (t) => {
  const f = await fixture(t, "interviewer");
  if (!f) return;
  await f.page.route("**/api/peer/sessions/s/advice", (r) =>
    r.fulfill({ json: { status: "processing", advice: [] } }),
  );
  let reads = 0;
  let hold = false;
  let release;
  const gate = new Promise((done) => (release = done));
  await f.page.route("**/api/peer/sessions/s/rounds/0/feedback", async (r) => {
    reads++;
    if (hold) await gate;
    await r.fulfill({ json: { feedback: [] } });
  });
  f.state.status = "complete";
  f.state.currentRound.status = "feedback";
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(() => window.watchTicks.length === 1);
  const baseline = reads;
  await f.page.evaluate(async () => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    for (let i = 0; i < 70; i++) await window.watchTicks[0]();
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
  });
  assert.equal(reads, baseline, "a hidden tab reads nothing");
  hold = true;
  await f.page.evaluate(() => {
    void window.watchTicks[0]();
    void window.watchTicks[0]();
  });
  await until(async () => reads === baseline + 1, "one read in flight");
  // Outwaits a second request that would already have left the page.
  await f.page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  assert.equal(reads, baseline + 1, "a second read waits for the first");
  release();
  hold = false;
  await until(async () => {
    await f.page.evaluate(() => window.watchTicks[0]());
    return reads > baseline + 1;
  }, "a read after the first finished, and a budget that hidden ticks left");
});

async function waitForPeerMutation(page, selector, options, action) {
  const watch = await page.evaluateHandle(
    ({ selector, options }) => {
      const watch = { changed: false };
      watch.observer = new MutationObserver(() => {
        watch.changed = true;
      });
      watch.observer.observe(document.querySelector(selector), options);
      return watch;
    },
    { selector, options },
  );
  try {
    await action();
    await until(
      () => watch.evaluate((watch) => watch.changed),
      `peer update at ${selector}`,
    );
  } finally {
    await watch.evaluate(({ observer }) => observer.disconnect());
    await watch.dispose();
  }
}

async function repaintPeerSnapshot(page) {
  await waitForPeerMutation(page, "#peer-results", { childList: true }, () =>
    page.evaluate(() => window.peerTicks[0]()),
  );
}

for (const rejectCopy of [false, true]) {
  test(`peer autosave preserves pending copy ${rejectCopy ? "failure" : "success"} when results are unchanged`, async (t) => {
    const f = await fixture(t, "interviewer");
    if (!f) return;
    const { page } = f;
    f.snapshot.revision++;
    f.snapshot.tests = {
      passed: 1,
      total: 1,
      cases: [{ label: "saved result", pass: true }],
    };
    await repaintPeerSnapshot(page);
    await page.evaluate((rejectCopy) => {
      navigator.clipboard.writeText = (text) => {
        window.peerCopies.push(text);
        return new Promise((resolve, reject) => {
          window.finishPeerCopy = () =>
            rejectCopy ? reject(new Error("Denied")) : resolve();
        });
      };
    }, rejectCopy);
    const button = page.locator("[data-copy-results]");
    const status = page.locator("[data-copy-results-status]");
    await button.click();
    f.snapshot.revision++;
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), "Copying...");
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    await button.focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.peerCopies.length), 1);
    await page.evaluate(() => window.finishPeerCopy());
    const expected = rejectCopy
      ? "Could not copy results. Select the results and copy them manually."
      : "Copied!";
    await page.waitForFunction(
      (expected) =>
        document.querySelector("[data-copy-results-status]").textContent ===
        expected,
      expected,
    );
    f.snapshot.revision++;
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), expected);
    f.snapshot.revision++;
    f.snapshot.tests.cases[0].label = "changed result";
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), "");
    assert.equal(await button.isVisible(), true);
    await button.click();
    assert.equal(await page.evaluate(() => window.peerCopies.length), 2);
    assert.match(
      await page.evaluate(() => window.peerCopies[1]),
      /changed result/,
    );
    await page.evaluate(() => window.finishPeerCopy());
  });
}

test("peer restoration preserves a pending copy of unchanged diagnostics", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  if (!f) return;
  const { page } = f;
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.evaluate(() => window.finishPeerRun("", "Compiler diagnostic"));
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
  assert.equal(f.snapshot.tests.setupError, "Compiler diagnostic");
  const notice = page.locator("#peer-results [data-runner-status]");
  assert.equal(await notice.textContent(), "Running test cases...");
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      window.peerCopies.push(text);
      return new Promise((resolve) => {
        window.finishPeerCopy = resolve;
      });
    };
  });
  const button = page.locator("[data-copy-results]");
  const status = page.locator("[data-copy-results-status]");
  await button.click();
  assert.equal(await status.textContent(), "Copying...");
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await page.waitForFunction(() => window.peerTicks.length === 4);
  assert.equal(await notice.count(), 0);
  assert.equal(await status.textContent(), "Copying...");
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await button.focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.peerCopies), [
    "Couldn't run your code\n\nCompiler diagnostic",
  ]);
  await page.evaluate(() => window.finishPeerCopy());
  await page.waitForFunction(
    () =>
      document.querySelector("[data-copy-results-status]").textContent ===
      "Copied!",
  );
});

test("peer restoration during a rerun cannot copy the saved previous run", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  if (!f) return;
  const { page } = f;
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.evaluate(() => window.finishPeerRun("saved result"));
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
  const button = page.locator("[data-copy-results]");
  assert.equal(await button.isVisible(), true);
  await page.evaluate(() => {
    window.finishPeerRun = null;
  });
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  assert.equal(await button.isVisible(), false);
  f.snapshot.revision++;
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await page.waitForFunction(() => window.peerTicks.length === 4);
  assert.equal(await button.isVisible(), false);
  assert.doesNotMatch(
    await page.locator("#peer-results").textContent(),
    /saved result/,
  );
  await page.locator("[data-copy-results]").dispatchEvent("click");
  assert.deepEqual(await page.evaluate(() => window.peerCopies), []);
  await page.evaluate(() => window.finishPeerRun("rerun result"));
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
  assert.equal(await button.isVisible(), true);
  await button.click();
  await page.waitForFunction(() => window.peerCopies.length === 1);
  assert.match(await page.evaluate(() => window.peerCopies[0]), /rerun result/);
  assert.doesNotMatch(
    await page.evaluate(() => window.peerCopies[0]),
    /saved result/,
  );
});

for (const transition of ["feedback", "writer recovery"]) {
  test(`discarding the first peer run after ${transition} clears its running status without a snapshot refresh`, async (t) => {
    const f = await fixture(t, "candidate", true, { cas: true });
    if (!f) return;
    const { page } = f;
    await page.route("**/api/peer/sessions/s/rounds/0/feedback", (route) =>
      route.fulfill({ json: {} }),
    );
    await page.locator("#peer-run").click();
    await page.waitForFunction(
      () => typeof window.finishPeerRun === "function",
    );
    assert.equal(
      await page.locator("#peer-results [data-runner-status]").textContent(),
      "Running test cases...",
    );
    if (transition === "feedback") {
      f.state.currentRound.status = "feedback";
      await page.evaluate(() => window.peerTicks[0]());
      await page.locator("#peer-feedback-panel").waitFor({ state: "visible" });
    } else {
      await page.route("**/api/peer/sessions/s/rounds/0/snapshot", (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: 409, json: { code: "lease_lost" } })
          : route.fallback(),
      );
      await page.evaluate(() => window.peerTicks[1]());
      const recover = page.locator("#peer-recover-writer");
      await recover.waitFor({ state: "visible" });
      await recover.click();
      await recover.waitFor({ state: "hidden" });
      assert.deepEqual(f.writerRequests, [{}, { previousLease: "original" }]);
      assert.equal(f.state.currentRound.status, "active");
    }
    assert.equal(
      await page.locator("#peer-results [data-runner-status]").textContent(),
      "Running test cases...",
    );
    const reads = f.reads;
    const writes = f.writes;
    await page.evaluate(() => window.finishPeerRun("discarded first run"));
    await page.waitForFunction(
      () => document.querySelector("#peer-run").textContent === "Run tests",
    );
    assert.equal(
      await page.locator("#peer-results").textContent(),
      "Run your code to see results.",
    );
    assert.equal(f.reads, reads);
    assert.equal(f.writes, writes);
    assert.equal(f.snapshot.tests, null);
    const copy = page.locator("[data-copy-results]");
    assert.equal(await copy.isVisible(), false);
    await copy.dispatchEvent("click");
    assert.deepEqual(await page.evaluate(() => window.peerCopies), []);
  });
}

for (const finishAction of [true, false]) {
  test(`peer ${finishAction ? "Finish" : "deadline transition"} during a rerun restores the accepted results`, async (t) => {
    const f = await fixture(t, "candidate", true, { cas: true });
    if (!f) return;
    const { page } = f;
    await page.locator("#peer-run").click();
    await page.waitForFunction(
      () => typeof window.finishPeerRun === "function",
    );
    await page.evaluate(() => window.finishPeerRun("saved result"));
    await page.waitForFunction(
      () => !document.querySelector("#peer-run").disabled,
    );
    assert.equal(await page.locator("[data-copy-results]").isVisible(), true);
    await page.evaluate(() => {
      window.finishPeerRun = null;
    });
    await page.locator("#peer-run").click();
    await page.waitForFunction(
      () => typeof window.finishPeerRun === "function",
    );
    const writes = f.writes;
    await waitForPeerMutation(
      page,
      "#peer-error",
      { attributes: true, attributeFilter: ["data-tone"] },
      async () => {
        if (finishAction) {
          await page.route(
            "**/api/peer/sessions/s/rounds/0/finish",
            (route) => {
              f.state.currentRound.status = "finishing";
              return route.fulfill({ json: {} });
            },
          );
          await page.locator("#peer-finish").click();
        } else {
          f.state.currentRound.status = "finishing";
          await page.evaluate(() => window.peerTicks[0]());
        }
        await until(() => f.writes > writes, "the final snapshot write");
      },
    );
    await page.route("**/api/peer/sessions/s/rounds/0/feedback", (route) =>
      route.fulfill({ json: {} }),
    );
    f.state.currentRound.status = "feedback";
    await page.evaluate(() => window.peerTicks[0]());
    await page.locator("#peer-feedback-panel").waitFor({ state: "visible" });
    const finalWrites = f.writes;
    await page.evaluate(() => window.finishPeerRun("discarded rerun"));
    await page.waitForFunction(
      () => document.querySelector("#peer-run").textContent === "Run tests",
    );
    await page.waitForFunction(() =>
      document
        .querySelector("#peer-results")
        .textContent.includes("saved result"),
    );
    const button = page.locator("[data-copy-results]");
    assert.equal(await button.isVisible(), true);
    assert.equal(f.writes, finalWrites);
    await button.click();
    await page.waitForFunction(() => window.peerCopies.length === 1);
    assert.match(
      await page.evaluate(() => window.peerCopies[0]),
      /saved result/,
    );
    assert.doesNotMatch(
      await page.evaluate(() => window.peerCopies[0]),
      /discarded rerun/,
    );
  });
}

test("peer Copy results is hidden without the Clipboard API", async (t) => {
  const f = await fixture(t, "interviewer", false, { missingClipboard: true });
  if (!f) return;
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "saved result", pass: true }],
  };
  await repaintPeerSnapshot(f.page);
  assert.match(
    await f.page.locator("#peer-results").textContent(),
    /saved result/,
  );
  assert.equal(await f.page.locator("[data-copy-results]").isVisible(), false);
  assert.equal(
    await f.page.locator("[data-copy-results-status]").textContent(),
    "",
  );
  assert.deepEqual(await f.page.evaluate(() => window.peerCopies), []);
});

test("a pending run from the old round cannot hide or replace new round results", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  if (!f) return;
  const { page } = f;
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.route("**/api/peer/sessions/s/rounds/1/problem", (route) =>
    route.fulfill({ json: { page: "chargeback-pair-match", title: "Pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/1/guide", (route) =>
    route.fulfill({ json: { contract: "Find pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/1/snapshot", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        language: "javascript",
        code: "const nextRound = 1;",
        tests: {
          passed: 1,
          total: 1,
          cases: [{ label: "new round result", pass: true }],
        },
      },
    }),
  );
  f.state.currentRound.index = 1;
  f.state.currentRound.role = "interviewer";
  await page.evaluate(() => window.peerTicks[0]());
  await page.waitForFunction(
    () => document.querySelector("#editor").value === "const nextRound = 1;",
  );
  assert.match(
    await page.locator("#peer-results").textContent(),
    /new round result/,
  );
  const button = page.locator("[data-copy-results]");
  assert.equal(await button.isVisible(), true);
  await page.evaluate(() => window.finishPeerRun("old round result"));
  await button.click();
  await page.waitForFunction(() => window.peerCopies.length === 1);
  assert.match(
    await page.evaluate(() => window.peerCopies[0]),
    /new round result/,
  );
  assert.doesNotMatch(
    await page.evaluate(() => window.peerCopies[0]),
    /old round result/,
  );
});
