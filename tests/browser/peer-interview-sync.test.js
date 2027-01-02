import assert from "node:assert/strict";
import {
  base,
  browserSuite,
  it,
  openPage,
  waitForWords,
  waitForEnabled,
  suspendPage,
  restorePage,
  waitForText,
  serveLiveKit,
} from "./suite.js";
import {
  copiedFeedback,
  countResultTextReads,
  deferClipboard,
  denyClipboard,
  recordClipboard,
  recordHeadingAtFocus,
  resultsCopyControls,
} from "./clipboard.js";
import { pauseClock } from "./source.js";
import { until } from "./wait.js";
browserSuite();
async function fixture(t, role, deferredRun = false, options = {}) {
  const page = await openPage(t);
  if (options.clock) await page.clock.install();
  await recordClipboard(page, { missing: options.missingClipboard });
  await page.addInitScript(() => {
    window.peerTicks = [];
    window.watchTicks = [];
    const original = window.setInterval;
    window.setInterval = (fn, ms, ...args) =>
      ms === 5000
        ? (window.peerTicks.push(fn), 9999)
        : ms === 20000
          ? (window.watchTicks.push(fn), 8888)
          : original(fn, ms, ...args);
  });
  const state = {
    status: "active",
    version: 3,
    serverNow: Math.floor(Date.now() / 1000),
    you: { slot: 0 },
    settings: { language: "javascript" },
    members: [
      { slot: 0, login: "a" },
      { slot: 1, login: "b", identity: "candidate-b" },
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
    tests: options.tests ?? null,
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
        body: `export async function runBrowserTests(_problem, code, _language, { onStatus }) {
          onStatus("running");
          return new Promise(resolve => {
            window.finishPeerRun = (label = "obsolete result", setupError, output) =>
              resolve(setupError
                ? { code, at: Date.now(), diagnostic: null, passed: 0, total: 0, cases: [], setupError }
                : { passed: 1, total: 1, cases: [{ label, pass: true, timeMs: 1, output }] });
          });
        }`,
      }),
    );
  if (options.audio) {
    await page.route("**/api/peer/sessions/s/token", (r) =>
      r.fulfill({ json: { url: "wss://example", token: "token" } }),
    );
    await serveLiveKit(
      page,
      `window.connectionAttempts=0;window.roomHandlers={};window.LivekitClient={RoomEvent:{DataReceived:"data",Disconnected:"disconnected"},Room:class{localParticipant={trackPublications:new Map(),setMicrophoneEnabled:async()=>{}};on(event,handler){window.roomHandlers[event]=handler}async connect(){window.connectionAttempts++}async disconnect(){}}};`,
    );
  }
  if (options.snapshotTimeout)
    await page.addInitScript((ms) => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = () => timeout(ms);
    }, options.snapshotTimeout);
  await page.goto(`${base}/peer-interview.html?session=s`);
  if (options.failInitial)
    await waitForWords(page, "#peer-error", "The service is busy");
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
// Runs one session poll to its end. refresh() writes the language after
// updateEditing and before it paints the notice and the advance button, with
// no await between, so a language written again means those ran too. A tick
// that lands while another poll is in flight does nothing, so this ticks until
// one gets through, and never once the language is back.
async function pollThrough(page) {
  await page.evaluate(() => {
    document.querySelector("#peer-language").textContent = "";
  });
  await until(
    () =>
      page.evaluate(() => {
        if (document.querySelector("#peer-language").textContent !== "")
          return true;
        window.peerTicks[0]();
        return false;
      }),
    "a session poll that ran to its end",
  );
}
it("interviewer polling refreshes authoritative code and test results", async (t) => {
  const f = await fixture(t, "interviewer");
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

async function connectPreview(page, round, snapshot) {
  await page.route("**/api/peer/sessions/s/token", (r) =>
    r.fulfill({ json: { url: "wss://example", token: "token" } }),
  );
  await page.locator("#peer-connect").click();
  await page.waitForFunction(() => Boolean(window.roomHandlers.data));
  return (seq, code, language) =>
    page.evaluate(
      (packet) =>
        window.roomHandlers.data(
          new TextEncoder().encode(JSON.stringify(packet)),
          { identity: "candidate-b" },
          undefined,
          "peer.workspace.preview.v1",
        ),
      {
        kind: "preview",
        round,
        revision: snapshot.revision,
        seq,
        code,
        language,
      },
    );
}

it("interviewer reloads the snapshot for a missing or non-string preview language", async (t) => {
  const f = await fixture(t, "interviewer", false, { audio: true });
  const { page, snapshot } = f;
  const preview = await connectPreview(page, 0, snapshot);
  for (const language of [undefined, 42]) {
    snapshot.revision++;
    snapshot.code = `const saved = ${snapshot.revision};`;
    const reads = f.reads;
    await preview(snapshot.revision, "const untrusted = 1;", language);
    const editor = page.locator("#editor");
    assert.notEqual(await editor.inputValue(), "const untrusted = 1;");
    await until(
      async () =>
        f.reads > reads && (await editor.inputValue()) === snapshot.code,
      "the authoritative snapshot after a malformed preview",
    );
  }
});

it("an unknown preview language leaves saved results available to copy", async (t) => {
  const f = await fixture(t, "interviewer", false, {
    audio: true,
    tests: {
      passed: 1,
      total: 1,
      cases: [{ label: "saved result", pass: true, timeMs: 1 }],
    },
  });
  const { page, snapshot } = f;
  const preview = await connectPreview(page, 0, snapshot);
  const { button } = resultsCopyControls(page);
  const reads = f.reads;
  await preview(1, snapshot.code, "bogus");
  assert.equal(await button.isVisible(), true);
  await until(
    () => f.reads > reads,
    "snapshot reload after an unknown language",
  );
  await pollThrough(page);
  assert.equal(
    await page.locator("#peer-language").textContent(),
    snapshot.language,
  );
  await button.click();
  await copiedFeedback(page);
  assert.match(
    await page.evaluate(() => window.copiedResults[0]),
    /saved result/,
  );
});

it("interviewer previews hide stale results until the next snapshot", async (t) => {
  const f = await fixture(t, "interviewer", false, { audio: true });
  const { page, snapshot } = f;
  snapshot.revision++;
  snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "saved result", pass: true, timeMs: 1 }],
  };
  const preview = await connectPreview(page, 0, snapshot);
  const actions = page.locator("[data-copy-results-actions]");
  const results = page.locator("#peer-results");
  await preview(1, snapshot.code, snapshot.language);
  assert.equal(await actions.isVisible(), true);
  await preview(2, "const changed = 2;", snapshot.language);
  await pollThrough(page);
  assert.equal(
    await page.locator("#editor").inputValue(),
    "const changed = 2;",
  );
  assert.equal(await actions.isHidden(), true);
  assert.doesNotMatch(await results.textContent(), /saved result/);

  snapshot.revision++;
  await page.evaluate(() => window.peerTicks[0]());
  await actions.waitFor({ state: "visible" });
  assert.match(await results.textContent(), /saved result/);
  await preview(3, snapshot.code, "python");
  await pollThrough(page);
  assert.equal(await actions.isHidden(), true);

  // Resetting the results again would replace the placeholder text node.
  const placeholder = await results.evaluateHandle((node) => node.firstChild);
  await preview(4, snapshot.code, "python");
  assert.equal(await placeholder.evaluate((node) => node.isConnected), true);

  await preview(5, snapshot.code, snapshot.language);
  await pollThrough(page);
  const { button } = resultsCopyControls(page);
  assert.equal(await button.isVisible(), true);
  await button.click();
  await copiedFeedback(page);
  assert.deepEqual(await page.evaluate(() => window.copiedResults), [
    "1/1 test cases passed\n\nOK saved result 1ms",
  ]);
});

it("a language-only preview survives polling until a newer snapshot arrives", async (t) => {
  const { page, snapshot } = await fixture(t, "interviewer", false, {
    audio: true,
  });
  const preview = await connectPreview(page, 0, snapshot);
  const language = page.locator("#peer-language");
  await preview(1, snapshot.code, "python");
  await pollThrough(page);
  assert.equal(await language.textContent(), "python");

  snapshot.revision++;
  await pollThrough(page);
  assert.equal(await language.textContent(), snapshot.language);
});

async function runWithPrintedOutput(page, output) {
  await page.evaluate(() => {
    window.finishPeerRun = null;
  });
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.evaluate(
    (text) => window.finishPeerRun("pair", undefined, text),
    output,
  );
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
}

it("peer copies visible printed output without repeating the accessible case label", async (t) => {
  const { page } = await fixture(t, "candidate", true, { cas: true });
  await runWithPrintedOutput(page, "first\nsecond\n");
  const { button } = resultsCopyControls(page);
  const toggle = page.locator(".printed-output > summary");
  const collapsed = "1/1 test cases passed\n\nOK pair 1ms\nprinted, 2 lines";
  await button.click();
  assert.match(await toggle.ariaSnapshot(), /pair: printed, 2 lines/);
  await toggle.click();
  await button.click();
  assert.match(await toggle.ariaSnapshot(), /pair: printed, 2 lines/);
  assert.deepEqual(await page.evaluate(() => window.copiedResults), [
    collapsed,
    `${collapsed}\nfirst\nsecond`,
  ]);
});

it("peer Copy results preserves trailing blank lines in expanded output", async (t) => {
  const { page } = await fixture(t, "candidate", true, { cas: true });
  await runWithPrintedOutput(page, "first\n\n\n");
  const toggle = page.locator(".printed-output > summary");
  await toggle.click();
  assert.match(await toggle.textContent(), /printed, 3 lines$/);
  await resultsCopyControls(page).button.click();
  await copiedFeedback(page);
  assert.equal(
    await page.evaluate(() => window.copiedResults[0]),
    "1/1 test cases passed\n\nOK pair 1ms\nprinted, 3 lines\nfirst\n\n",
  );
});

it("peer reads result text only on copy, never on snapshot updates", async (t) => {
  const f = await fixture(t, "interviewer");
  const { page, snapshot } = f;
  const textReads = await countResultTextReads(page.locator("#peer-results"));
  snapshot.tests = { setupError: "Diagnostic", cases: [] };
  snapshot.revision++;
  await repaintPeerSnapshot(page);
  assert.equal(await textReads(), 0);
  await resultsCopyControls(page).button.click();
  await copiedFeedback(page);
  snapshot.revision++;
  await repaintPeerSnapshot(page);
  assert.equal(await textReads(), 1);
});

it("peer changed printed output invalidates a pending copy even when collapsed labels match", async (t) => {
  const { page } = await fixture(t, "candidate", true, { cas: true });
  const { button, status } = resultsCopyControls(page);
  const finishCopy = await deferClipboard(page);
  await runWithPrintedOutput(page, "before");
  const toggle = page.locator(".printed-output > summary");
  const label = await toggle.textContent();
  await toggle.click();
  await button.click();
  assert.match(await page.evaluate(() => window.copiedResults[0]), /before$/);
  assert.equal(await status.textContent(), "Copying...");
  await runWithPrintedOutput(page, "after");
  assert.equal(await toggle.textContent(), label);
  assert.equal(
    await page.locator(".printed-output").evaluate((node) => node.open),
    false,
  );
  assert.equal(await status.textContent(), "");
  assert.equal(await button.getAttribute("aria-disabled"), null);
  await finishCopy();
  assert.equal(await status.textContent(), "");
  await toggle.click();
  await button.click();
  await finishCopy();
  await copiedFeedback(page);
  assert.match(await page.evaluate(() => window.copiedResults[1]), /after$/);
});

it("restoring a snapshot without local printed output invalidates a pending copy", async (t) => {
  const { page, snapshot } = await fixture(t, "candidate", true, { cas: true });
  const { button, status } = resultsCopyControls(page);
  const finishCopy = await deferClipboard(page);
  await runWithPrintedOutput(page, "local output");
  await page.locator(".printed-output > summary").click();
  await button.click();
  assert.equal(await status.textContent(), "Copying...");
  assert.match(
    await page.evaluate(() => window.copiedResults[0]),
    /local output$/,
  );

  // sanitize_tests drops printed output from the saved case.
  await suspendPage(page);
  delete snapshot.tests.cases[0].output;
  await restorePage(page);
  await page.waitForFunction(() => window.peerTicks.length === 4);
  assert.equal(await page.locator(".printed-output").count(), 0);
  assert.equal(await button.isVisible(), true);
  assert.equal(await button.getAttribute("aria-disabled"), null);
  assert.equal(await status.textContent(), "");
  await finishCopy();
  assert.equal(await status.textContent(), "");
});

it("peer Copy results only highlights on hover when available", async (t) => {
  const f = await fixture(t, "interviewer");
  const { page } = f;
  await page.emulateMedia({ reducedMotion: "reduce" });
  f.snapshot.revision++;
  f.snapshot.tests = { setupError: "Compiler error", cases: [] };
  await repaintPeerSnapshot(page);
  const { button, status } = resultsCopyControls(page);
  const background = () =>
    button.evaluate((node) => getComputedStyle(node).backgroundColor);
  const finishCopy = await deferClipboard(page);
  const idle = await background();
  await button.hover();
  assert.notEqual(await background(), idle);

  await button.click();
  await page.mouse.move(0, 0);
  const pending = await background();
  await button.hover();
  assert.equal(await status.textContent(), "Copying...");
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  assert.equal(await background(), pending);
  await finishCopy();
});

it("peer Copy results copies displayed text, retries failures and clears with the snapshot", async (t) => {
  const f = await fixture(t, "interviewer");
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
  await page.waitForFunction(() => window.copiedResults.length === 1);
  const copied = await page.evaluate(() => window.copiedResults[0]);
  assert.equal(
    copied,
    "1/2 test cases passed\n\nOK passing pair 1ms\nFAIL failed pair 2ms\ninput [[3,2,4],6]\nexpected [1,2]\ngot []",
  );
  assert.equal(await page.locator("#peer-results").innerHTML(), original);
  assert.equal(await page.locator("#editor").inputValue(), code);
  const restore = await denyClipboard(page);
  await button.click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-copy-results-status]")
      .textContent.includes("Could not copy results"),
  );
  await restore();
  await button.click();
  await page.waitForFunction(() => window.copiedResults.length === 2);
  assert.equal(await page.evaluate(() => window.copiedResults[1]), copied);
  const finishCopy = await deferClipboard(page);
  await button.click();
  await repaintPeerSnapshot(page);
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "Copying...",
  );
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await finishCopy();
  await copiedFeedback(page);
  await button.focus();
  const headingAtFocus = await recordHeadingAtFocus(page);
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
  assert.deepEqual(await headingAtFocus(), ["Tests"]);
});

it("peer Copy results keeps the reader's scroll position", async (t) => {
  const f = await fixture(t, "interviewer");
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

it("peer rerun from Copy results focuses the results heading without the previous score", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  const { page } = f;
  const { button } = resultsCopyControls(page);
  const heading = page.locator("#peer-results-label");
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.evaluate(() => window.finishPeerRun("first run"));
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
  await button.focus();
  assert.match(await heading.textContent(), /1\/1/);
  const headingAtFocus = await recordHeadingAtFocus(page);
  // A pointer click would move focus off Copy results before the run starts.
  await page.locator("#peer-run").evaluate((run) => run.click());
  assert.equal(await button.isVisible(), false);
  assert.equal(
    await heading.evaluate((node) => node === document.activeElement),
    true,
  );
  assert.deepEqual(await headingAtFocus(), ["Test results"]);
});

it("peer Copy results is hidden during reruns and editing invalidates pending feedback", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  const { page } = f;
  const { button, status } = resultsCopyControls(page);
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
  const finishCopy = await deferClipboard(page);
  await button.click();
  assert.equal(await status.textContent(), "Copying...");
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
  await finishCopy();
  assert.equal(await status.textContent(), "");
});

it("a language-only preview received while loading the next problem survives its snapshot", async (t) => {
  const { page, state, snapshot } = await fixture(t, "candidate", false, {
    audio: true,
  });
  snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "saved result", pass: true, timeMs: 1 }],
  };
  const preview = await connectPreview(page, 1, snapshot);
  await page.route("**/api/peer/sessions/s/rounds/1/problem", async (route) => {
    await preview(1, snapshot.code, "python");
    await route.fulfill({
      json: { page: "chargeback-pair-match", title: "Pair" },
    });
  });
  await page.route("**/api/peer/sessions/s/rounds/1/guide", (route) =>
    route.fulfill({ json: { contract: "Find pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/1/snapshot", (route) =>
    route.fulfill({ json: snapshot }),
  );
  state.currentRound.index = 1;
  state.currentRound.role = "interviewer";
  await pollThrough(page);
  assert.equal(await page.locator("#peer-language").textContent(), "python");
  assert.equal(await resultsCopyControls(page).button.isHidden(), true);
  assert.doesNotMatch(
    await page.locator("#peer-results").textContent(),
    /saved result/,
  );
});

it("peer round loading invalidates Copy results before the next problem arrives", async (t) => {
  const f = await fixture(t, "interviewer");
  const { page } = f;
  const { button, status } = resultsCopyControls(page);
  assert.equal(await button.count(), 1);
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "prior round", pass: true }],
  };
  await page.evaluate(() => window.peerTicks[0]());
  await button.waitFor({ state: "visible" });
  const finishCopy = await deferClipboard(page);
  await button.click();
  await button.focus();
  const headingAtFocus = await recordHeadingAtFocus(page);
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
    assert.deepEqual(await headingAtFocus(), ["Tests"]);
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "peer-results-label",
    );
    assert.equal(await button.isVisible(), false);
    assert.equal(
      await page.locator("#peer-results").textContent(),
      "Run your code to see results.",
    );
    await finishCopy();
    assert.equal(await status.textContent(), "");
  } finally {
    releaseProblem?.();
    await refreshing;
  }
});
for (const replaced of [false, true])
  it(`expired writer recovery preserves dirty code, takeover=${replaced}`, async (t) => {
    const f = await fixture(t, "candidate");
    await f.page.locator("#editor").fill("const unsaved = 9;");
    if (replaced) f.takeover();
    await f.page.evaluate(() => window.peerTicks[1]());
    await f.page.locator("#peer-download").waitFor({ state: "visible" });
    await f.page.locator("#peer-recover-writer").click({ timeout: 3000 });
    await waitForEnabled(f.page, "#peer-recover-writer");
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

it("persisted page restoration resumes polling and preserves unsaved candidate code", async (t) => {
  const f = await fixture(t, "candidate");
  await f.page.locator("#editor").fill("const retained = 7;");
  await suspendPage(f.page);
  f.state.members[1].nickname = "Restored7";
  await restorePage(f.page);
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

it("persisted page restoration restarts its timers even when the first refresh fails", async (t) => {
  const f = await fixture(t, "candidate");
  await suspendPage(f.page);
  const before = await f.page.evaluate(() => window.peerTicks.length);
  let failures = 1;
  await f.page.route("**/api/peer/sessions/s", (r) =>
    failures-- > 0
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fallback(),
  );
  await restorePage(f.page);
  await f.page.waitForFunction(
    (count) => window.peerTicks.length === count + 2,
    before,
    { timeout: 3000 },
  );
});

it("sealed round loads final empty code and clears prior test results", async (t) => {
  const f = await fixture(t, "interviewer");
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "prior case", pass: true }],
  };
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForWords(f.page, "#peer-results", "prior case");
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

it("test completion for older code does not publish stale results or save newer edits", async (t) => {
  const f = await fixture(t, "candidate", true);
  await f.page.locator("#peer-run").click();
  await f.page.waitForFunction(
    () => typeof window.finishPeerRun === "function",
  );
  await f.page.locator("#editor").fill("const newer = 3;");
  await f.page.evaluate(() => window.finishPeerRun());
  await waitForEnabled(f.page, "#peer-run");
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

it("initial round fetch failure retries without reloading the page", async (t) => {
  const f = await fixture(t, "candidate", false, { failInitial: true });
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

it("unsaved round uses starter while saved empty code remains empty", async (t) => {
  const f = await fixture(t, "interviewer", false, { emptyInitial: true });
  assert.ok((await f.page.locator("#editor").inputValue()).length > 0);
  f.snapshot.revision = 1;
  await f.page.evaluate(() => window.peerTicks[0]());
  await f.page.waitForFunction(
    () => document.getElementById("editor").value === "",
    {},
    { timeout: 3000 },
  );
});

it("token resolution during persisted suspension does not reconnect audio", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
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
  await suspendPage(f.page);
  await release();
  await waitForEnabled(f.page, "#peer-connect", 3000);
  assert.equal(await f.page.evaluate(() => window.connectionAttempts), 0);
});

it("writer takeover reads the snapshot after acquiring its lease", async (t) => {
  const f = await fixture(t, "candidate", false, {
    cas: true,
    takeoverRace: true,
  });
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

it("snapshot CAS conflict reconciles revision without replacing unsaved code", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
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
  it(`saved feedback hydrates once and respects submitted=${submitted}`, async (t) => {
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

it("a candidate page opened while the round is finishing takes a writer lease and saves the final code", async (t) => {
  const f = await fixture(t, "candidate", false, {
    finishing: true,
    cas: true,
  });
  // Outwaits the lease request and the final save that follow the first load.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(f.writerRequests, [{}]);
  assert.equal(f.writes, 1);
});

it("finishing a round reads the session again even when the final save is refused", async (t) => {
  const f = await fixture(t, "candidate");
  await f.page.route("**/api/peer/sessions/s/rounds/0/finish", (r) =>
    r.fulfill({ json: {} }),
  );
  let reads = 0;
  f.page.on("request", (request) => {
    if (request.url().endsWith("/api/peer/sessions/s")) reads++;
  });
  // The fixture refuses every snapshot write with lease_lost.
  await f.page.locator("#peer-finish").click();
  await waitForWords(f.page, "#peer-save-status", "expired");
  await until(() => reads > 0, "a session read after the refused save");
});

it("a snapshot reload that fails after a save conflict is shown, not swallowed", async (t) => {
  const f = await fixture(t, "candidate", false, {
    finishing: true,
    cas: true,
  });
  // The server moved on, so the final save conflicts, and then the reload fails.
  f.snapshot.revision++;
  await f.page.route("**/api/peer/sessions/s/rounds/0/snapshot", (r) =>
    r.request().method() === "GET"
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fallback(),
  );
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForWords(f.page, "#peer-error", "busy");
});

it("a message from an action survives the next poll", async (t) => {
  const f = await fixture(t, "interviewer");
  // No route answers finishing, so the action fails and says so.
  await f.page.locator("#peer-finish").click();
  await f.page.waitForFunction(
    () => document.getElementById("peer-error").textContent !== "",
  );
  const message = await f.page.locator("#peer-error").textContent();
  await pollThrough(f.page);
  assert.equal(await f.page.locator("#peer-error").textContent(), message);
});

it("the partner's feedback is read as fields, not as raw data", async (t) => {
  const f = await fixture(t, "interviewer");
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
  await waitForWords(
    f.page,
    "#peer-feedback-results",
    "Named the invariant early",
  );
  const text = await f.page.locator("#peer-feedback-results").textContent();
  assert.match(text, /Your partner's feedback/);
  assert.match(text, /Rating 3 of 4/);
  assert.match(text, /To improve: State the complexity sooner/);
  assert.doesNotMatch(text, /authorSlot|payload|[{}]/);
});

it("a cancelled practice says so instead of asking to prepare", async (t) => {
  const f = await fixture(t, "interviewer");
  await f.page.route("**/api/peer/sessions/s/advice", (r) =>
    r.fulfill({ json: { status: "unavailable", advice: [] } }),
  );
  f.state.status = "cancelled";
  f.state.currentRound = null;
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForText(f.page, "#peer-title", "Practice cancelled");
  assert.match(
    await f.page.locator("#peer-error").textContent(),
    /cancelled\. Start another from the lobby/,
  );
});

it("confirming the swap shows that the partner is awaited", async (t) => {
  const feedback = {
    authorSlot: 0,
    submitted: true,
    payload: { dimensions: {} },
  };
  const f = await fixture(t, "candidate", false, { feedback });
  let advances = 0;
  await f.page.route("**/api/peer/sessions/s/advance", (r) => {
    advances++;
    return r.fulfill({ json: {} });
  });
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForEnabled(f.page, "#peer-advance");
  await f.page.locator("#peer-advance").click();
  await waitForText(
    f.page,
    "#peer-advance",
    "Waiting for your partner to confirm",
  );
  // The next poll must keep waiting, not offer the button again.
  await pollThrough(f.page);
  assert.equal(await f.page.locator("#peer-advance").isDisabled(), true);
  assert.equal(
    await f.page.locator("#peer-advance").textContent(),
    "Waiting for your partner to confirm",
  );
  assert.equal(advances, 1);
});

it("a partner who submits after the practice ended is still shown", async (t) => {
  const f = await fixture(t, "interviewer");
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
  await waitForWords(f.page, "#peer-feedback-results", "Late note");
});

it("the late-feedback watch spends nothing while hidden and reads one at a time", async (t) => {
  const f = await fixture(t, "interviewer");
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

/// Delivers a candidate's live preview to an interviewer's page.
async function preview(page, revision, seq, code) {
  await page.evaluate(
    ({ revision, seq, code }) =>
      window.roomHandlers.data(
        new TextEncoder().encode(
          JSON.stringify({
            kind: "preview",
            round: 0,
            revision,
            seq,
            language: "javascript",
            code,
          }),
        ),
        { identity: "candidate" },
        undefined,
        "peer.workspace.preview.v1",
      ),
    { revision, seq, code },
  );
}

/// An interviewer's page with its audio connected, so previews reach it.
async function watching(t) {
  const f = await fixture(t, "interviewer", false, { audio: true });
  f.state.members[1].identity = "candidate";
  await f.page.evaluate(() => document.querySelector("#peer-connect").click());
  await f.page.waitForFunction(() => window.roomHandlers.data);
  return f;
}

it("a preview typed on a later save outlasts an older poll that matches it", async (t) => {
  const f = await watching(t);
  const code = () => f.page.locator("#editor").inputValue();
  // The candidate saved other code as revision 3 and typed back to the code
  // of revision 2; the poll that answers next was read before that save.
  await preview(f.page, 3, 1, "const initial = 1;");
  await pollThrough(f.page);
  assert.equal(await code(), "const initial = 1;");
  f.snapshot.revision = 3;
  f.snapshot.code = "const saved = 3;";
  await pollThrough(f.page);
  assert.equal(await code(), "const initial = 1;");
});

it("a poll does not take the interviewer back behind the live preview", async (t) => {
  const f = await watching(t);
  const code = () => f.page.locator("#editor").inputValue();
  await preview(f.page, 2, 1, "const typed = 2;");
  assert.equal(await code(), "const typed = 2;");
  await pollThrough(f.page);
  assert.equal(await code(), "const typed = 2;");
  // Typed back to the saved code at the saved revision, the preview gives way
  // and the saved results show.
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "saved test result", pass: true }],
  };
  await preview(f.page, 2, 2, "const initial = 1;");
  await pollThrough(f.page);
  await waitForWords(f.page, "#peer-results", "saved test result");
  assert.equal(await code(), "const initial = 1;");

  f.snapshot.revision = 3;
  f.snapshot.code = "const saved = 3;";
  await pollThrough(f.page);
  assert.equal(await code(), "const saved = 3;");
});

it("results saved for other code leave with a live preview", async (t) => {
  const f = await watching(t);
  f.snapshot.revision = 3;
  f.snapshot.tests = {
    passed: 1,
    total: 1,
    cases: [{ label: "saved test result", pass: true }],
  };
  await pollThrough(f.page);
  const results = () => f.page.locator("#peer-results").textContent();
  const label = () => f.page.locator("#peer-results-label").textContent();
  assert.match(await results(), /saved test result/);
  assert.match(await label(), /1\/1/);
  await preview(f.page, 3, 1, "const typed = 2;");
  assert.doesNotMatch(await results(), /saved test result/);
  assert.equal(await label(), "Tests");
  await preview(f.page, 3, 2, "const initial = 1;");
  await pollThrough(f.page);
  assert.match(await results(), /saved test result/);
  assert.match(await label(), /1\/1/);
});

/// Serves round 1, where this member is the candidate, as the swap opens it.
async function swapRoles(f, readSnapshot) {
  const written = [];
  const round = "**/api/peer/sessions/s/rounds/1";
  await f.page.route(`${round}/problem`, (r) =>
    r.fulfill({ json: { page: "chargeback-pair-match", title: "Pair" } }),
  );
  await f.page.route(`${round}/writer`, (r) =>
    r.fulfill({ json: { lease: "next" } }),
  );
  await f.page.route(`${round}/snapshot`, (r) => {
    if (r.request().method() === "GET") return readSnapshot(r);
    written.push(r.request().postDataJSON());
    return r.fulfill({ json: { revision: written.length } });
  });
  Object.assign(f.state.currentRound, {
    index: 1,
    role: "candidate",
    status: "active",
  });
  return written;
}
it("nothing is saved for a new round until its own code has loaded", async (t) => {
  const f = await fixture(t, "interviewer");
  let reads = 0;
  const written = await swapRoles(f, (r) =>
    ++reads === 1
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fulfill({ json: { revision: 0, language: "javascript", code: "" } }),
  );
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForWords(f.page, "#peer-error", "busy");
  // The editor still holds the partner's code from the round before.
  await f.page.evaluate(() => window.peerTicks[1]());
  await pollThrough(f.page);
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => written.length > 0, "the first save of the round");
  assert.doesNotMatch(written[0].code, /const initial = 1;/);
  assert.equal(written.length, 1);
});

it("a swap that would drop unsaved code asks first", async (t) => {
  const feedback = {
    authorSlot: 0,
    submitted: true,
    payload: { dimensions: {} },
  };
  const f = await fixture(t, "candidate");
  let advances = 0;
  await f.page.route("**/api/peer/sessions/s/advance", (r) => {
    advances++;
    return r.fulfill({ json: {} });
  });
  await f.page.route("**/api/peer/sessions/s/rounds/0/feedback", (r) =>
    r.fulfill({ json: { feedback: [feedback] } }),
  );
  await f.page.locator("#editor").fill("const unsaved = 9;");
  f.state.currentRound.status = "feedback";
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForEnabled(f.page, "#peer-advance");
  const answers = [];
  f.page.on("dialog", (dialog) => {
    answers.push(dialog.message());
    return answers.length === 1 ? dialog.dismiss() : dialog.accept();
  });
  await f.page.locator("#peer-advance").click();
  assert.match(answers[0], /not saved/);
  assert.equal(advances, 0);
  await f.page.locator("#peer-download").waitFor({ state: "visible" });
  await f.page.locator("#peer-advance").click();
  await until(() => advances === 1, "the swap after confirming");
});

it("an audio drop holds the candidate's editor until audio connects again", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  const readOnly = () =>
    f.page.evaluate(() => document.getElementById("editor").readOnly);
  await f.page.locator("#peer-connect").click();
  await f.page.waitForFunction(() => window.roomHandlers.disconnected);
  await f.page.evaluate(() => window.roomHandlers.disconnected());
  assert.equal(await readOnly(), true);
  // The poll that once gave the editor back with no audio connected.
  await pollThrough(f.page);
  assert.equal(await readOnly(), true);
  await f.page.locator("#peer-connect").click();
  await f.page.waitForFunction(
    () => !document.getElementById("editor").readOnly,
    {},
    { timeout: 3000 },
  );
});

it("a restored page holds the candidate's editor until audio connects again", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  await f.page.locator("#peer-connect").click();
  await waitForWords(f.page, "#peer-error", "Audio connected");
  await suspendPage(f.page);
  await restorePage(f.page);
  await waitForWords(f.page, "#peer-error", "Connect audio to rejoin");
  await pollThrough(f.page);
  await editorReadOnly(f.page);
  await f.page.locator("#peer-connect").click();
  await f.page.waitForFunction(
    () => !document.getElementById("editor").readOnly,
    {},
    { timeout: 3000 },
  );
});

it("the microphone picker shows the one in use, a refused choice and a rejoin included", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  await f.page.evaluate(() => {
    navigator.mediaDevices.enumerateDevices = async () =>
      ["built-in", "headset", "unplugged"].map((deviceId) => ({
        kind: "audioinput",
        deviceId,
        label: deviceId,
      }));
    window.LivekitClient.Room.prototype.switchActiveDevice = async (_, id) => {
      if (id === "unplugged") throw new Error("no such device");
      return true;
    };
  });
  const picker = f.page.locator("#peer-device");
  const connect = async () => {
    await f.page.locator("#peer-connect").click();
    await waitForWords(f.page, "#peer-error", "Audio connected");
  };
  await connect();
  await picker.selectOption("headset");
  await picker.selectOption("unplugged");
  await waitForWords(f.page, "#peer-error", "no such device");
  const inUse = () =>
    f.page.waitForFunction(
      () => document.getElementById("peer-device").value === "headset",
      null,
      { timeout: 3000 },
    );
  await inUse();
  await connect();
  await inUse();
});

it("a slower, older microphone list does not replace a newer one", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  await f.page.evaluate(() => {
    window.lists = [];
    navigator.mediaDevices.enumerateDevices = () =>
      new Promise((resolve) =>
        window.lists.push((ids) =>
          resolve(
            ids.map((deviceId) => ({
              kind: "audioinput",
              deviceId,
              label: deviceId,
            })),
          ),
        ),
      );
  });
  const asked = (count) =>
    f.page.waitForFunction((count) => window.lists.length === count, count);
  await f.page.locator("#peer-connect").click();
  await asked(1);
  await f.page.evaluate(() => window.lists[0](["built-in"]));
  await waitForWords(f.page, "#peer-error", "Audio connected");
  const mute = f.page.locator("#peer-mute");
  await mute.click();
  await asked(2);
  await mute.click();
  await asked(3);
  assert.deepEqual(
    await f.page.evaluate(async () => {
      window.lists[2](["built-in", "headset"]);
      await new Promise((resolve) => setTimeout(resolve));
      window.lists[1](["built-in"]);
      await new Promise((resolve) => setTimeout(resolve));
      return [...document.getElementById("peer-device").options].map(
        (option) => option.value,
      );
    }),
    ["built-in", "headset"],
  );
});

it("an unmute that fails shows the microphone the page went back to", async (t) => {
  const f = await fixture(t, "candidate", false, { audio: true });
  await f.page.evaluate(() => {
    navigator.mediaDevices.enumerateDevices = async () =>
      ["built-in", "busy"].map((deviceId) => ({
        kind: "audioinput",
        deviceId,
        label: deviceId,
      }));
    // A muted switch only stores the choice, as the SDK's does.
    let active = "built-in";
    const track = {
      isMuted: false,
      mediaStreamTrack: {
        readyState: "live",
        getSettings: () => ({ deviceId: "built-in" }),
      },
      stop() {},
    };
    const { Room } = window.LivekitClient;
    window.LivekitClient.Room = class extends Room {
      constructor() {
        super();
        this.localParticipant.getTrackPublication = () => ({ track });
        this.localParticipant.setMicrophoneEnabled = async (enabled) => {
          if (enabled && active === "busy") throw new Error("device in use");
          track.isMuted = !enabled;
        };
      }
      getActiveDevice() {
        return active;
      }
      async switchActiveDevice(_kind, id) {
        active = id;
        return true;
      }
    };
  });
  await f.page.locator("#peer-connect").click();
  await waitForWords(f.page, "#peer-error", "Audio connected");
  const mute = f.page.locator("#peer-mute");
  await mute.click();
  await f.page.locator('#peer-mute[aria-pressed="true"]').waitFor();
  await f.page.locator("#peer-device").selectOption("busy");
  await mute.click();
  await waitForWords(f.page, "#peer-error", "device in use");
  await f.page.waitForFunction(
    () => document.getElementById("peer-device").value === "built-in",
    null,
    { timeout: 3000 },
  );
  assert.equal(await mute.getAttribute("aria-pressed"), "true");
});

// Holds snapshot writes until released, on top of the fixture's own answers.
// `sent` records each write as it leaves the page.
async function holdWrites(f) {
  const held = { sent: [], release: [] };
  await f.page.route("**/api/peer/sessions/s/rounds/0/snapshot", async (r) => {
    if (r.request().method() !== "PUT") return r.fallback();
    held.sent.push(r.request().postDataJSON());
    await new Promise((done) => held.release.push(done));
    return r.fallback();
  });
  return held;
}
const editorReadOnly = (page) =>
  page.waitForFunction(
    () => document.getElementById("editor").readOnly,
    {},
    { timeout: 3000 },
  );
async function countLeaves(f, answer = { json: {} }) {
  const leaves = [];
  await f.page.route("**/api/peer/sessions/s/leave", (r) => {
    leaves.push(f.snapshot.code);
    return r.fulfill(answer);
  });
  return leaves;
}

it("leaving waits for the autosave in flight and then saves newer edits", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  const held = await holdWrites(f);
  const leaves = await countLeaves(f);
  await f.page.locator("#editor").fill("const first = 1;");
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => held.release.length === 1, "the autosave");
  await f.page.locator("#editor").fill("const newest = 2;");
  await f.page.locator("#peer-exit").click();
  await editorReadOnly(f.page);
  // A poll that still reports an active round must not reopen the editor.
  await pollThrough(f.page);
  assert.equal(
    await f.page.evaluate(() => document.getElementById("editor").readOnly),
    true,
  );
  assert.deepEqual(leaves, [], "it does not leave over a pending save");
  held.release[0]();
  await until(() => held.release.length === 2, "the save of the newest code");
  held.release[1]();
  await until(() => leaves.length === 1, "leaving");
  assert.deepEqual(leaves, ["const newest = 2;"]);
  await f.page.waitForURL(/peer-lobby/);
});

it("a stalled autosave cannot block leaving with saved code", async (t) => {
  const f = await fixture(t, "candidate", false, { snapshotTimeout: 500 });
  const held = await holdWrites(f);
  t.after(() => held.release.forEach((release) => release()));
  const leaves = await countLeaves(f);
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => held.sent.length === 1, "the stalled autosave");
  await f.page.locator("#peer-exit").click();
  await f.page.waitForURL(/peer-lobby/, { timeout: 3000 });
  assert.deepEqual(leaves, ["const initial = 1;"]);
});

it("timed-out saves give the editor back when there is unsaved code", async (t) => {
  const f = await fixture(t, "candidate", false, { snapshotTimeout: 500 });
  const held = await holdWrites(f);
  t.after(() => held.release.forEach((release) => release()));
  const leaves = await countLeaves(f);
  const editor = f.page.locator("#editor");
  await editor.fill("const unsaved = 4;");
  await f.page.locator("#peer-exit").click();
  await waitForWords(f.page, "#peer-error", "Saving the code timed out");
  assert.equal(await editor.inputValue(), "const unsaved = 4;");
  assert.equal(await editor.evaluate((el) => el.readOnly), false);
  assert.deepEqual(leaves, []);
});

it("leaving saves again after a revision conflict", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  const leaves = await countLeaves(f);
  f.snapshot.revision++;
  await f.page.locator("#editor").fill("const kept = 3;");
  await f.page.locator("#peer-exit").click();
  await until(() => leaves.length === 1, "leaving");
  assert.deepEqual(leaves, ["const kept = 3;"]);
});

it("test results finished during an autosave are saved after it", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  // The server commits the write, and only its answer is late.
  const sent = [];
  let answer;
  await f.page.route("**/api/peer/sessions/s/rounds/0/snapshot", async (r) => {
    if (r.request().method() !== "PUT") return r.fallback();
    const body = r.request().postDataJSON();
    sent.push(body);
    f.snapshot.revision++;
    f.snapshot.code = body.code;
    f.snapshot.tests = body.tests;
    const revision = f.snapshot.revision;
    await new Promise((done) => (answer = done));
    return r.fulfill({ json: { revision } });
  });
  t.after(() => answer?.());
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => sent.length === 1, "the autosave");
  assert.equal(sent[0].tests, null);
  // The run ends while that write is out, with the code it carried unchanged:
  // its answer must not count the results as saved.
  await f.page.locator("#peer-run").click();
  await f.page.waitForFunction(() => window.finishPeerRun);
  await f.page.evaluate(() => window.finishPeerRun());
  await waitForWords(f.page, "#peer-results", "obsolete result");
  answer();
  await waitForWords(f.page, "#peer-save-status", "Unsaved changes");
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => sent.length === 2, "the save of the results");
  assert.equal(sent[1].tests.passed, 1);
});

it("a save answered without its revision is not taken as saved", async (t) => {
  const f = await fixture(t, "candidate");
  await f.page.route("**/api/peer/sessions/s/rounds/0/snapshot", (r) =>
    r.request().method() === "PUT" ? r.fulfill({ json: {} }) : r.fallback(),
  );
  await f.page.locator("#editor").fill("const unsaved = 4;");
  await f.page.evaluate(() => window.peerTicks[1]());
  await waitForWords(f.page, "#peer-save-status", "Could not save");
});

it("a save that keeps failing can still be left after confirming", async (t) => {
  const f = await fixture(t, "candidate", false, { snapshotTimeout: 500 });
  const held = await holdWrites(f);
  t.after(() => held.release.forEach((release) => release()));
  const leaves = await countLeaves(f);
  await f.page.locator("#editor").fill("const unsaved = 4;");
  const asked = f.page.waitForEvent("dialog");
  await f.page.locator("#peer-exit").click();
  const dialog = await asked;
  assert.equal(dialog.type(), "confirm");
  assert.match(dialog.message(), /could not be saved/);
  await dialog.accept();
  await f.page.waitForURL(/peer-lobby/, { timeout: 3000 });
  assert.deepEqual(leaves, ["const initial = 1;"]);
});

it("a lease lost by the pending autosave keeps the page open", async (t) => {
  const f = await fixture(t, "candidate");
  const held = await holdWrites(f);
  const leaves = await countLeaves(f);
  await f.page.locator("#editor").fill("const unsaved = 4;");
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => held.release.length === 1, "the autosave");
  await f.page.locator("#peer-exit").click();
  await editorReadOnly(f.page);
  // The fixture refuses the write with lease_lost.
  held.release[0]();
  await waitForWords(f.page, "#peer-error", "not saved");
  await f.page.locator("#peer-download").waitFor({ state: "visible" });
  const stay = f.page.waitForEvent("dialog");
  await f.page.evaluate(() =>
    setTimeout(() => document.querySelector("#peer-exit").click(), 0),
  );
  const dismissed = await stay;
  assert.equal(dismissed.type(), "confirm");
  await dismissed.dismiss();
  assert.deepEqual(leaves, []);

  const leave = f.page.waitForEvent("dialog");
  await f.page.evaluate(() =>
    setTimeout(() => document.querySelector("#peer-exit").click(), 0),
  );
  const confirmed = await leave;
  assert.equal(confirmed.type(), "confirm");
  await confirmed.accept();
  await f.page.waitForURL(/peer-lobby/, { timeout: 3000 });
  assert.deepEqual(leaves, ["const initial = 1;"]);
});

it("test completion during Leave does not start a new snapshot", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
  let finishLeave;
  await f.page.route("**/api/peer/sessions/s/leave", async (r) => {
    await new Promise((resolve) => (finishLeave = resolve));
    return r.fulfill({ json: {} });
  });
  t.after(() => finishLeave?.());
  await f.page.locator("#peer-run").click();
  await f.page.waitForFunction(() => window.finishPeerRun);
  await f.page.locator("#peer-exit").click();
  await until(() => finishLeave, "the leave request");
  await f.page.evaluate(() => window.finishPeerRun());
  await waitForWords(f.page, "#peer-results", "obsolete result");
  assert.equal(f.writes, 0);
  finishLeave();
  await f.page.waitForURL(/peer-lobby/, { timeout: 3000 });
});

it("a refused leave gives the editor back", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  const leaves = await countLeaves(f, {
    status: 503,
    json: { code: "database_unavailable" },
  });
  await f.page.locator("#editor").fill("const more = 5;");
  await f.page.locator("#peer-exit").click();
  await waitForWords(f.page, "#peer-error", "busy");
  assert.deepEqual(leaves, ["const more = 5;"]);
  assert.equal(
    await f.page.evaluate(() => document.getElementById("editor").readOnly),
    false,
  );
});

it("finishing freezes the editor and seals the newest code", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  const held = await holdWrites(f);
  await f.page.route("**/api/peer/sessions/s/rounds/0/finish", (r) =>
    r.fulfill({ json: {} }),
  );
  await f.page.locator("#editor").fill("const first = 1;");
  await f.page.evaluate(() => window.peerTicks[1]());
  await until(() => held.release.length === 1, "the autosave");
  await f.page.locator("#editor").fill("const last = 2;");
  await f.page.locator("#peer-finish").click();
  await editorReadOnly(f.page);
  // A poll answered from before the finish must not reopen the editor.
  await pollThrough(f.page);
  assert.equal(
    await f.page.evaluate(() => document.getElementById("editor").readOnly),
    true,
  );
  held.release[0]();
  await until(() => held.release.length === 2, "the final save");
  assert.equal(held.sent[1].final, true);
  assert.equal(held.sent[1].code, "const last = 2;");
  held.release[1]();
  await waitForWords(f.page, "#peer-save-status", "Saved to session");
  assert.equal(f.snapshot.code, "const last = 2;");
});

it("a refused finish gives the editor back", async (t) => {
  const f = await fixture(t, "candidate", false, { cas: true });
  await f.page.route("**/api/peer/sessions/s/rounds/0/finish", (r) =>
    r.fulfill({ status: 503, json: { code: "database_unavailable" } }),
  );
  await f.page.locator("#peer-finish").click();
  await waitForWords(f.page, "#peer-error", "busy");
  assert.equal(
    await f.page.evaluate(() => document.getElementById("editor").readOnly),
    false,
  );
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
  it(`peer autosave preserves pending copy ${rejectCopy ? "failure" : "success"} when results are unchanged`, async (t) => {
    const f = await fixture(t, "interviewer", false, { clock: true });
    const { page } = f;
    f.snapshot.revision++;
    f.snapshot.tests = {
      passed: 1,
      total: 1,
      cases: [{ label: "saved result", pass: true, timeMs: 1 }],
    };
    await repaintPeerSnapshot(page);
    const finishCopy = await deferClipboard(page, { reject: rejectCopy });
    const { button, status } = resultsCopyControls(page);
    await button.click();
    // JSON object key order can change on a server round trip.
    f.snapshot.tests.cases[0] = {
      pass: true,
      timeMs: 1,
      label: "saved result",
    };
    f.snapshot.revision++;
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), "Copying...");
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    await button.focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.copiedResults.length), 1);
    // Only a changed snapshot should clear feedback during these repaints.
    await pauseClock(page);
    await finishCopy();
    const expected = rejectCopy
      ? "Could not copy results. Select the results and copy them manually."
      : "Copied!";
    await copiedFeedback(page, expected);
    f.snapshot.revision++;
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), expected);
    f.snapshot.revision++;
    f.snapshot.tests.cases[0].label = "changed result";
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), "");
    assert.equal(await button.isVisible(), true);
    await button.click();
    assert.equal(await page.evaluate(() => window.copiedResults.length), 2);
    assert.match(
      await page.evaluate(() => window.copiedResults[1]),
      /changed result/,
    );
    await finishCopy();
  });
}

it("peer keeps copied feedback when a snapshot trims a passing answer", async (t) => {
  const f = await fixture(t, "interviewer", false, { clock: true });
  const { page } = f;
  const { button, status } = resultsCopyControls(page);
  const answer = "a".repeat(4097);
  const item = {
    label: "long answer",
    pass: true,
    timeMs: 1,
    got: answer,
    expected: answer,
  };
  f.snapshot.tests = { passed: 1, total: 1, cases: [item] };
  f.snapshot.revision++;
  await repaintPeerSnapshot(page);
  const results = page.locator("#peer-results");
  const before = await results.innerText();
  assert.match(before, /OK long answer/);
  await pauseClock(page);
  await button.click();
  await copiedFeedback(page);
  item.got = answer.slice(0, 4096);
  item.expected = answer.slice(0, 4096);
  f.snapshot.revision++;
  await repaintPeerSnapshot(page);
  assert.equal(await results.innerText(), before);
  assert.equal(await status.textContent(), "Copied!");
});

it("peer releases a pending copy when only the failed case's got value changes", async (t) => {
  const f = await fixture(t, "interviewer");
  const { page } = f;
  const { button, status } = resultsCopyControls(page);
  f.snapshot.revision++;
  f.snapshot.tests = {
    passed: 0,
    total: 1,
    cases: [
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
  await repaintPeerSnapshot(page);
  const finishCopy = await deferClipboard(page);
  await button.click();
  assert.equal(await status.textContent(), "Copying...");
  assert.equal(await button.getAttribute("aria-disabled"), "true");

  f.snapshot.revision++;
  f.snapshot.tests.cases[0].got = "[0,2]";
  await repaintPeerSnapshot(page);
  assert.equal(await status.textContent(), "");
  assert.equal(await button.getAttribute("aria-disabled"), null);
  await button.click();
  const copies = await page.evaluate(() => window.copiedResults);
  assert.equal(copies.length, 2);
  assert.match(copies[0], /got \[\]$/);
  assert.match(copies[1], /got \[0,2\]$/);
  await finishCopy();
  assert.equal(await status.textContent(), "Copying...");
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await finishCopy();
  await copiedFeedback(page);
  assert.equal(await button.getAttribute("aria-disabled"), null);
});

it("changed peer diagnostics release a pending copy without stale feedback", async (t) => {
  const f = await fixture(t, "interviewer");
  const { page } = f;
  const { button, status } = resultsCopyControls(page);
  const finishCopy = await deferClipboard(page);
  for (const setupError of ["Diagnostic A", "Diagnostic B"]) {
    f.snapshot.revision++;
    f.snapshot.tests = { setupError, cases: [] };
    await repaintPeerSnapshot(page);
    assert.equal(await status.textContent(), "");
    assert.equal(await button.getAttribute("aria-disabled"), null);
    await button.click();
    assert.equal(await status.textContent(), "Copying...");
  }
  assert.deepEqual(await page.evaluate(() => window.copiedResults), [
    "Couldn't run your code\n\nDiagnostic A",
    "Couldn't run your code\n\nDiagnostic B",
  ]);
  await finishCopy();
  assert.equal(await status.textContent(), "Copying...");
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await finishCopy();
  assert.equal(await status.textContent(), "Copied!");
  assert.equal(await button.getAttribute("aria-disabled"), null);
});

for (const { name, navigation, reject } of [
  { name: "unchanged diagnostics" },
  { name: "unchanged diagnostics when the write fails", reject: true },
  {
    name: "unchanged diagnostics when a navigation notice disappears",
    navigation: true,
  },
]) {
  it(`peer restoration preserves a pending copy of ${name}`, async (t) => {
    const f = await fixture(t, "candidate", true, { cas: true });
    const { page } = f;
    await page.locator("#peer-run").click();
    await page.waitForFunction(
      () => typeof window.finishPeerRun === "function",
    );
    await page.evaluate(() => window.finishPeerRun("", "Compiler diagnostic"));
    await page.waitForFunction(
      () => !document.querySelector("#peer-run").disabled,
    );
    assert.equal(f.snapshot.tests.setupError, "Compiler diagnostic");
    // sanitize_tests drops runner metadata when the server saves the snapshot.
    const { passed, total, cases, setupError } = f.snapshot.tests;
    f.snapshot.tests = { passed, total, cases, setupError };
    const notice = page.locator("#peer-results [data-runner-status]");
    assert.equal(await notice.textContent(), "Running test cases...");
    if (navigation) {
      await page.locator("#peer-results").evaluate((content) => {
        const hint = document.createElement("span");
        hint.dataset.diagnosticNavigationStatus = "";
        hint.textContent = "Moved to line 3";
        content.append(hint);
      });
    }
    const finishCopy = await deferClipboard(page, { reject });
    const { button, status } = resultsCopyControls(page);
    await button.click();
    assert.equal(await status.textContent(), "Copying...");
    await suspendPage(page);
    await restorePage(page);
    await page.waitForFunction(() => window.peerTicks.length === 4);
    assert.equal(await notice.count(), 0);
    assert.equal(
      await page
        .locator("#peer-results [data-diagnostic-navigation-status]")
        .count(),
      0,
    );
    assert.equal(await status.textContent(), "Copying...");
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    await button.focus();
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.copiedResults), [
      "Couldn't run your code\n\nCompiler diagnostic",
    ]);
    await finishCopy();
    await copiedFeedback(
      page,
      reject
        ? "Could not copy results. Select the results and copy them manually."
        : "Copied!",
    );
    assert.equal(await button.getAttribute("aria-disabled"), null);
  });
}

it("peer restoration during a rerun cannot copy the saved previous run", async (t) => {
  const f = await fixture(t, "candidate", true, { cas: true });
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
  await suspendPage(page);
  await restorePage(page);
  await page.waitForFunction(() => window.peerTicks.length === 4);
  assert.equal(await button.isVisible(), false);
  assert.doesNotMatch(
    await page.locator("#peer-results").textContent(),
    /saved result/,
  );
  await page.locator("[data-copy-results]").dispatchEvent("click");
  assert.deepEqual(await page.evaluate(() => window.copiedResults), []);
  await page.evaluate(() => window.finishPeerRun("rerun result"));
  await page.waitForFunction(
    () => !document.querySelector("#peer-run").disabled,
  );
  assert.equal(await button.isVisible(), true);
  await button.click();
  await page.waitForFunction(() => window.copiedResults.length === 1);
  assert.match(
    await page.evaluate(() => window.copiedResults[0]),
    /rerun result/,
  );
  assert.doesNotMatch(
    await page.evaluate(() => window.copiedResults[0]),
    /saved result/,
  );
});

for (const transition of ["feedback", "writer recovery"]) {
  it(`discarding the first peer run after ${transition} clears its running status without a snapshot refresh`, async (t) => {
    const f = await fixture(t, "candidate", true, { cas: true });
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
    assert.deepEqual(await page.evaluate(() => window.copiedResults), []);
  });
}

for (const finishAction of [true, false]) {
  it(`peer ${finishAction ? "Finish" : "deadline transition"} during a rerun restores the accepted results`, async (t) => {
    const f = await fixture(t, "candidate", true, { cas: true });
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
    await page.waitForFunction(() => window.copiedResults.length === 1);
    assert.match(
      await page.evaluate(() => window.copiedResults[0]),
      /saved result/,
    );
    assert.doesNotMatch(
      await page.evaluate(() => window.copiedResults[0]),
      /discarded rerun/,
    );
  });
}

it("peer Copy results is hidden without the Clipboard API", async (t) => {
  const f = await fixture(t, "interviewer", false, { missingClipboard: true });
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
  const { button, status } = resultsCopyControls(f.page);
  assert.equal(await button.isVisible(), false);
  assert.equal(await status.textContent(), "");
  assert.deepEqual(await f.page.evaluate(() => window.copiedResults), []);
});

async function pendingRunAcrossRounds(t) {
  const f = await fixture(t, "candidate", true, { cas: true, audio: true });
  const { page } = f;
  await page.locator("#peer-run").click();
  await page.waitForFunction(() => typeof window.finishPeerRun === "function");
  await page.route("**/api/peer/sessions/s/rounds/1/problem", (route) =>
    route.fulfill({ json: { page: "chargeback-pair-match", title: "Pair" } }),
  );
  await page.route("**/api/peer/sessions/s/rounds/1/guide", (route) =>
    route.fulfill({ json: { contract: "Find pair" } }),
  );
  const snapshot = {
    revision: 1,
    language: "javascript",
    code: "const nextRound = 1;",
    tests: {
      passed: 1,
      total: 1,
      cases: [{ label: "new round result", pass: true }],
    },
  };
  await page.route("**/api/peer/sessions/s/rounds/1/snapshot", (route) =>
    route.fulfill({ json: snapshot }),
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
  return { page, button, snapshot };
}

it("a pending run from the old round cannot hide or replace new round results", async (t) => {
  const { page, button } = await pendingRunAcrossRounds(t);
  await page.evaluate(() => window.finishPeerRun("old round result"));
  await button.click();
  await page.waitForFunction(() => window.copiedResults.length === 1);
  assert.match(
    await page.evaluate(() => window.copiedResults[0]),
    /new round result/,
  );
  assert.doesNotMatch(
    await page.evaluate(() => window.copiedResults[0]),
    /old round result/,
  );
});

it("an old run cannot restore results hidden by a new round preview", async (t) => {
  const { page, button, snapshot } = await pendingRunAcrossRounds(t);
  const preview = await connectPreview(page, 1, snapshot);
  const code = "const changed = 2;";
  await preview(1, code, snapshot.language);

  async function assertPreview() {
    assert.equal(await page.locator("#editor").inputValue(), code);
    assert.equal(await button.isVisible(), false);
    assert.doesNotMatch(
      await page.locator("#peer-results").textContent(),
      /new round result|old round result/,
    );
  }
  await assertPreview();
  await page.evaluate(() => window.finishPeerRun("old round result"));
  await assertPreview();
});
