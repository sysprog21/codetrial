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
import { until } from "./wait.js";
browserSuite();
async function fixture(t, role, deferredRun = false, options = {}) {
  const page = await openPage(t);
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
    r.fulfill({ json: options.guide ?? { contract: "Find pair" } }),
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
        body: `export async function runBrowserTests() { return new Promise(resolve => { window.finishPeerRun = () => resolve({passed:1,total:1,cases:[{label:"obsolete result",pass:true}]}); }); }`,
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

/// The guide as the interviewer finds it: each section's heading, whether it
/// starts open, the element under the heading and that element's own lines.
const guideSections = (page) =>
  page
    .locator("#peer-guide > details")
    .evaluateAll((sections) =>
      sections.map(({ open, children: [heading, body] }) => [
        heading.textContent,
        open,
        body.localName,
        body.children.length
          ? Array.from(body.children, (line) => line.textContent)
          : body.textContent,
      ]),
    );

it("the interviewer guide is read as headed text and lists, not as raw data", async (t) => {
  // The shape src/web/peer/guide.rs answers with, keys in the order it sends.
  const { page } = await fixture(t, "interviewer", false, {
    guide: {
      clarifications: [
        ["Can I use the same charge twice?", "No."],
        ["Can amounts be negative?", "Yes, down to -10^9."],
      ],
      constraints: ["2 <= nums.length <= 10^4", "One answer exists."],
      contract: "Returns i and j with nums[i] + nums[j] == target.",
      followUps: ["What if three charges make the total?"],
      hints: ["What would its partner be?", "What to remember?", "Where?"],
      optimal: "One-pass map<value, index>; O(n) time.",
      pitfalls: "Using one element twice.",
    },
  });
  assert.deepEqual(await guideSections(page), [
    [
      "Contract",
      true,
      "p",
      "Returns i and j with nums[i] + nums[j] == target.",
    ],
    [
      "Constraints",
      true,
      "ul",
      ["2 <= nums.length <= 10^4", "One answer exists."],
    ],
    [
      "Clarifications",
      true,
      "dl",
      [
        "Can I use the same charge twice?",
        "No.",
        "Can amounts be negative?",
        "Yes, down to -10^9.",
      ],
    ],
    [
      "Hints",
      false,
      "ol",
      ["What would its partner be?", "What to remember?", "Where?"],
    ],
    ["Follow-ups", false, "ul", ["What if three charges make the total?"]],
    ["Optimal approach", false, "p", "One-pass map<value, index>; O(n) time."],
    ["Pitfalls", false, "p", "Using one element twice."],
  ]);
});

it("the interviewer guide leaves out empty fields and still shows ones it does not know", async (t) => {
  const { page } = await fixture(t, "interviewer", false, {
    guide: {
      timeBox: ["Ten minutes"],
      examples: [["input", "expected", "reason"]],
      contract: "",
      clarifications: [],
      hints: null,
      optimal: "Use a map.",
      scoring: { pass: 1 },
    },
  });
  assert.deepEqual(await guideSections(page), [
    ["Optimal approach", false, "p", "Use a map."],
    ["time box", false, "ul", ["Ten minutes"]],
    ["examples", false, "ul", ['["input","expected","reason"]']],
    ["scoring", false, "p", '{"pass":1}'],
  ]);
});

it("a new round replaces the guide once, however often its code fails to load", async (t) => {
  const f = await fixture(t, "interviewer");
  await swapRoles(f, (r) =>
    r.fulfill({ status: 503, json: { code: "database_unavailable" } }),
  );
  f.state.currentRound.role = "interviewer";
  await f.page.route("**/api/peer/sessions/s/rounds/1/guide", (r) =>
    r.fulfill({ json: { hints: ["one", "two", "three"] } }),
  );
  const failedLoad = async () => {
    const read = f.page.waitForResponse("**/rounds/1/snapshot");
    await f.page.evaluate(() => window.peerTicks[0]());
    await read;
  };
  await failedLoad();
  await f.page.locator("#peer-guide summary").click();
  await failedLoad();
  assert.deepEqual(await guideSections(f.page), [
    ["Hints", true, "ol", ["one", "two", "three"]],
  ]);
});

it("a guide that fails to load is asked for again and shown once", async (t) => {
  const f = await fixture(t, "interviewer");
  await swapRoles(f, (r) =>
    r.fulfill({ json: { revision: 0, language: "javascript", code: "" } }),
  );
  f.state.currentRound.role = "interviewer";
  let asked = 0;
  await f.page.route("**/api/peer/sessions/s/rounds/1/guide", (r) =>
    ++asked === 1
      ? r.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : r.fulfill({ json: { hints: ["one"] } }),
  );
  await f.page.evaluate(() => window.peerTicks[0]());
  await waitForWords(f.page, "#peer-error", "busy");
  await pollThrough(f.page);
  await pollThrough(f.page);
  assert.equal(asked, 2);
  assert.deepEqual(await guideSections(f.page), [
    ["Hints", false, "ol", ["one"]],
  ]);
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
