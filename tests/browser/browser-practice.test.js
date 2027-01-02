import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  startStaticServer,
} from "./source.js";
import { historyKey, reviewHistoryKey } from "../../web/history.js";
import { openInterview } from "./interview-fixture.js";

let browser, server, base;
before(async () => {
  browser = await launchChromium();
  ({ server, base } = await startStaticServer({
    runtimeConfig: DEFAULT_RUNTIME_CONFIG,
  }));
});
after(async () => {
  await browser?.close();
  await new Promise((done) => server.close(done));
});

const query =
  "problem=chargeback-pair-match&language=javascript&interviewer=local&loop=coding_only";

async function practice(t, options = query, availability = "available") {
  if (!browser) {
    t.skip("playwright chromium unavailable");
    return null;
  }
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.addInitScript((availability) => {
    window.prompts = [];
    window.destroyed = 0;
    window.created = 0;
    if (availability === null) {
      delete window.LanguageModel;
      return;
    }
    function destroy() {
      window.destroyed++;
    }
    async function prompt(text, { responseConstraint, signal }) {
      window.lastSignal = signal;
      window.constraint = responseConstraint;
      const [task, data] = text.split("\n");
      window.prompts.push({ ...JSON.parse(data), task });
      const reply = `What happens at step ${window.prompts.length}?`;
      if (!window.hold) return reply;
      return new Promise((resolve, reject) => {
        window.release = () => resolve(reply);
        window.rejectReview = (message = "busy") => reject(new Error(message));
      });
    }
    window.baseModel = { clone: async () => ({ prompt, destroy }), destroy };
    window.LanguageModel = {
      availability: async () => availability,
      create: async () => {
        window.created++;
        return window.baseModel;
      },
    };
  }, availability);
  const page = await openInterview(
    { browser, base },
    t,
    options,
    (route) => route.fulfill({ status: 503 }),
    context,
    { signedIn: true, user: { login: "first" } },
  );

  await page.getByRole("heading", { name: "Browser AI practice" }).waitFor();
  assert.equal(await page.locator("#audio-check-title:focus").count(), 1);
  return page;
}

async function start(page) {
  await page.getByRole("button", { name: "Start text practice" }).click();
  await page.locator("#browser-turn").waitFor();
  assert.equal(await page.locator("#local-recording").isHidden(), true);
  assert.ok(await page.locator("#thinking").isHidden());
  assert.equal(await page.locator("#browser-turn textarea:focus").count(), 1);
}

test("text practice uses no room or devices and keeps ungraded work on this device", async (t) => {
  const page = await practice(t);
  if (!page) return;
  const calls = [];
  assert.equal(
    await page.getByText("Think out loud.", { exact: true }).count(),
    0,
  );
  page.on("request", (r) => {
    if (r.method() === "POST" || r.url().includes("/api/token"))
      calls.push(r.url());
  });
  let login = "first";
  await page.route("**/api/session", async (route) => {
    await route.fulfill({ json: { signedIn: true, user: { login } } });
    login = "second";
  });
  await start(page);
  assert.ok(await page.locator(".toolbar-end .sync-state").isHidden());
  assert.deepEqual(
    await page.evaluate(() => [
      window.acquiredTracks.length,
      window.roomJoins.length,
    ]),
    [0, 0],
  );
  await page
    .locator("#editor")
    .fill("function matchDisputedCharge(){return []}");
  await page.locator("#browser-turn textarea").fill("I don't need a hint");
  await page.locator("#run-tests").click();
  await page.waitForFunction(() => window.prompts.length === 2);
  const run = await page.evaluate(() => window.prompts[1]);
  assert.match(run.code, /matchDisputedCharge/);
  assert.ok(run.tests.total > 0);
  assert.equal(run.tests.failure.expected, "[0,1]");
  assert.equal(run.tests.failure.got, "[]");
  assert.equal(run.tests.code, undefined);
  await page.locator("#editor").fill("const edited = true;");
  await page.getByRole("button", { name: "Send to Jim" }).click();
  await page.waitForFunction(() => window.destroyed === 3);
  const turn = await page.evaluate(() => window.prompts[2]);
  assert.equal(await page.evaluate(() => window.created), 1);
  assert.equal(turn.answer, "I don't need a hint");
  assert.equal(turn.code, "const edited = true;");
  assert.equal(turn.tests, null);
  assert.equal(turn.question, "What happens at step 1?");
  const constraint = await page.evaluate(() => window.constraint);
  assert.match(turn.question, constraint);
  assert.doesNotMatch("Question 1?", constraint);
  assert.doesNotMatch("Why now? What next?", constraint);
  await page.locator("#end").click();
  await page.locator("#report-modal").waitFor();
  assert.equal(await page.evaluate(() => window.destroyed), 4);
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.codetrial_history)[0],
  );
  assert.equal(saved.deviceLogin, "second");
  assert.equal(saved.report.incomplete, true);
  const summary = await page.locator("#report-modal").innerText();
  assert.match(summary, /Practice summary/);
  assert.doesNotMatch(
    summary,
    /Behavioral answer review|Legacy|INCOMPLETE|Integrity Evidence/,
  );
  const download = page.waitForEvent("download");
  await page.locator("#download-report").click();
  const markdown = await readFile(await (await download).path(), "utf8");
  assert.match(markdown, /^## Practice summary$/m);
  assert.doesNotMatch(markdown, /legacy|Integrity Evidence|not_configured/i);
  assert.equal(saved.report.rounds, undefined);
  assert.equal(saved.report.decision, undefined);
  assert.equal(saved.report.hintsUsed, undefined);
  assert.match(saved.report.summary, /No test results/);
  assert.deepEqual(calls, []);
  await page.route("**/api/reports", (r) =>
    r.fulfill({ json: { reports: [] } }),
  );
  await page.goto(base);
  await page
    .locator("#attempt-history")
    .getByText(/Chargeback Pair Match/)
    .first()
    .waitFor();
  const history = page.locator("#attempt-history");
  await history.getByText("Open report").first().click();
  assert.match(await history.innerText(), /Practice summary/);
  assert.doesNotMatch(
    await history.innerText(),
    /Legacy|INCOMPLETE|Integrity Evidence/,
  );
  await page.route("**/api/session", (r) =>
    r.fulfill({ json: { signedIn: true, user: { login: "first" } } }),
  );
  await page.reload();
  await page.locator("#random-problem:enabled").waitFor();
  assert.ok(await page.locator("#delete-reports").isHidden());
  assert.doesNotMatch(
    await page.locator("#attempt-history").innerText(),
    /Chargeback Pair Match/,
  );
  await page.route("**/api/session", (r) =>
    r.fulfill({ json: { signedIn: true, user: { login: "second" } } }),
  );
  await page.reload();
  page.on("request", (r) => {
    if (r.method() === "DELETE") calls.push(r.url());
  });
  await page.locator("#attempt-history [data-delete-report]").click();
  await page.waitForFunction(
    () => !JSON.parse(localStorage.codetrial_history).length,
  );
  assert.deepEqual(calls, []);
});

for (const action of ["release", "rejectReview"])
  test(`a run waits for the answer on ${action}`, async (t) => {
    const page = await practice(t);
    if (!page) return;
    await start(page);
    await page.evaluate(() => (window.hold = true));
    await page.locator("#browser-turn textarea").fill("Why?");
    await page.getByRole("button", { name: "Send to Jim" }).click();
    await page.waitForFunction(() => window.release !== undefined);
    await page.locator("#run-tests").click();
    await page.waitForFunction(
      () => !document.querySelector("#run-tests").disabled,
    );
    await page.evaluate((action) => window[action](), action);
    await page.waitForFunction(() => window.prompts.length === 3);
    assert.ok(await page.evaluate(() => window.prompts[2].tests.total));
    assert.deepEqual(await page.evaluate(() => window.prompts[2].turns), []);
    if (action === "rejectReview") {
      await page.evaluate(() => window.rejectReview("Review failed"));
      const form = page.locator("#browser-turn");
      await form.getByText("Review failed").waitFor();
      assert.match(await form.getByRole("alert").innerText(), /busy/);
      return;
    }
    const transcript = page.locator("#transcript-panel");
    const before = await transcript.textContent();
    await page.locator("#end").click();
    await page.locator("#report-modal").waitFor();
    await page.evaluate(() => window.release());
    await page.waitForFunction(() => window.destroyed === 4);
    assert.equal(await transcript.textContent(), before);
  });

async function holdNextRun(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      Worker.prototype.postMessage = post;
      window.finishRun = () => post.apply(this, args);
    };
  });
}

async function holdReview(t, code) {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  if (code) await page.fill("#editor", code);
  await page.evaluate(() => (window.hold = true));
  await page.click("#run-tests");
  await page.waitForFunction(() => window.release);
  return page;
}

async function expectDiscardedReview(page) {
  await page.evaluate(() => {
    window.hold = false;
    window.release();
  });
  await page.waitForFunction(
    () => !document.querySelector("#browser-turn button").disabled,
  );
  assert.equal(await page.evaluate(() => window.prompts.length), 2);
  assert.doesNotMatch(
    await page.locator("#transcript-panel").textContent(),
    /step 2/,
  );
  assert.equal(
    await page.locator("#browser-turn [role=status]").textContent(),
    "",
  );
}

test("a new run discards the previous review before its tests finish", async (t) => {
  const page = await holdReview(t);
  if (!page) return;
  await holdNextRun(page);
  await page.click("#run-tests");
  await page.waitForFunction(() => window.finishRun);
  assert.ok(await page.evaluate(() => window.lastSignal.aborted));
  await page.evaluate(() => (window.hold = false));
  assert.equal(await page.textContent("#run-tests"), "Running...");
  await page.evaluate(() => window.finishRun());
  await page
    .locator("#transcript-panel")
    .getByText("What happens at step 3?")
    .waitFor();
});

test("editing after dispatch keeps the review of the code that ran", async (t) => {
  const page = await holdReview(t);
  if (!page) return;
  await page.fill("#editor", "// not run");
  await page.evaluate(() => window.release());
  await page.waitForFunction(
    () => !document.querySelector("#browser-turn button").disabled,
  );
  assert.match(await page.textContent("#transcript-panel"), /step 2/);
});

test("editing drops a review queued behind an answer", async (t) => {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  await page.evaluate(() => (window.hold = true));
  await page.fill("#browser-turn textarea", "Why?");
  await page.click("#browser-turn button");
  await page.waitForFunction(() => window.release);
  await page.click("#run-tests");
  await page.waitForFunction(
    () => !document.querySelector("#run-tests").disabled,
  );
  await page.fill("#editor", "// not run");
  await page.evaluate(() => window.release());
  await page.waitForFunction(
    () => !document.querySelector("#browser-turn button").disabled,
  );
  assert.equal(await page.evaluate(() => window.prompts.length), 2);
});

test("changing language cancels a review even when switching back", async (t) => {
  const page = await holdReview(t);
  if (!page) return;
  await page.selectOption("#language-select", "python");
  assert.ok(await page.evaluate(() => window.lastSignal.aborted));
  assert.ok(await page.locator("#browser-turn button").isEnabled());
  await page.selectOption("#language-select", "javascript");
  await expectDiscardedReview(page);
});

test("a refused case replaces the results under review", async (t) => {
  const page = await holdReview(t);
  if (!page) return;
  await page.evaluate(() => {
    document.querySelector("#candidate-case-input").value = "not json";
    document.querySelector("#run-tests").click();
  });
  await page.locator("#results-content").getByText(/JSON/).waitFor();
  await expectDiscardedReview(page);
});

test("a newer run replaces feedback and includes failing custom cases", async (t) => {
  const page = await holdReview(
    t,
    'function matchDisputedCharge(){throw Error("oops")}',
  );
  if (!page) return;
  const failed = await page.evaluate(() => window.prompts[1]);
  assert.match(failed.tests.failure.error, /oops/);
  assert.match(failed.task, /failed/);
  assert.equal(failed.question, undefined);
  assert.equal(failed.problem, undefined);
  await page.fill(
    "#editor",
    `function matchDisputedCharge(nums, target) {
    for (let i = 0; i < nums.length; i++)
      for (let j = i + 1; j < nums.length; j++)
        if (nums[i] + nums[j] === target) return [i, j];
  }`,
  );
  await page.evaluate(() => (window.hold = false));
  await page.click("#run-tests");
  await page.waitForFunction(
    () => !document.querySelector("#run-tests").disabled,
  );
  await page.waitForFunction(() => window.prompts.length === 3);
  const transcript = page.locator("#transcript-panel");
  assert.match(await transcript.textContent(), /step 3/);
  await page.evaluate(() => window.release());
  assert.doesNotMatch(await transcript.textContent(), /step 2/);
  assert.match(
    await page.evaluate(() => window.prompts[2].task),
    /All tests passed/,
  );
  await page.click("#candidate-case summary");
  await page.fill("#candidate-case-input", "[[2,7],8]");
  await page.fill("#candidate-case-expected", "[0,1]");
  await page.evaluate(() => (window.hold = true));
  await page.click("#run-tests");
  await page.waitForFunction(() => window.prompts.length === 4);
  const custom = await page.evaluate(() => window.prompts[3]);
  assert.match(custom.task, /failed/);
  assert.equal(custom.tests.candidateCases[0].expected, "[0,1]");
  await page.click('[data-remove-case="0"]');
  assert.ok(await page.evaluate(() => window.lastSignal.aborted));
  assert.ok(await page.locator("#browser-turn button").isEnabled());
  await page.evaluate(() => window.release());
  assert.doesNotMatch(await transcript.textContent(), /step 4/);
});

for (const availability of [null, "unavailable"])
  test(`no start or cloud fallback for model availability ${availability}`, async (t) => {
    const page = await practice(t, query, availability);
    if (!page) return;
    await page
      .getByText(availability ? /model is unavailable/ : /does not support/)
      .waitFor();
    assert.ok(await page.locator("#audio-check button").isHidden());
    assert.equal(
      await page.locator("#audio-check a").getAttribute("href"),
      "/index.html",
    );
    assert.equal(await page.evaluate(() => window.roomJoins.length), 0);
  });

test("only an allowed guest can start and their report stays temporary", async (t) => {
  for (const loginRequired of [true, false]) {
    const page = await practice(t);
    if (!page) return;
    let guestModeAvailable = !loginRequired;
    await page.route("**/api/session", (route) =>
      route.fulfill({
        json: { signedIn: false, loginRequired, guestModeAvailable },
      }),
    );
    if (loginRequired) {
      await page.getByRole("button", { name: "Start text practice" }).click();
      await page.getByText("Sign in from the lobby to practice.").waitFor();
      assert.equal(await page.evaluate(() => window.prompts.length), 0);
      assert.ok(await page.locator("#audio-check button:focus").count());
      guestModeAvailable = true;
    }
    await start(page);
    await page.locator("#end").click();
    await page.locator("#report-modal").waitFor();
    assert.deepEqual(
      await page.evaluate(
        (keys) => keys.map((key) => localStorage.getItem(key)),
        [historyKey, reviewHistoryKey],
      ),
      [null, null],
    );
    assert.match(
      await page.locator("#report-modal").innerText(),
      /Temporary guest/,
    );
  }
});

test("End includes a run still in progress", async (t) => {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  await holdNextRun(page);
  await page.evaluate(() => {
    document.querySelector("#run-tests").click();
    document.querySelector("#end").click();
  });
  const editor = page.locator("#editor");
  const code = await editor.inputValue();
  await editor.focus();
  await page.keyboard.insertText("late edit");
  assert.equal(await editor.inputValue(), code);
  await page.evaluate(() => window.finishRun());
  await page.locator("#report-modal").waitFor();
  assert.match(
    await page.locator("#report-modal").innerText(),
    /tests passed for the final code/,
  );
});

test("End stops waiting for a stalled run", async (t) => {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  await page.clock.install();
  await page.selectOption("#language-select", "python");
  await page.evaluate(() => {
    window.Worker = class {
      constructor() {
        window.booting = true;
      }
      terminate() {}
      postMessage() {}
    };
  });
  await page.click("#run-tests");
  await page.waitForFunction(() => window.booting);
  await page.click("#end");
  await page.clock.fastForward(10001);
  await page.locator("#report-modal").waitFor();
  assert.match(await page.innerText("#report-modal"), /No test results/);
});

test("failed prompts preserve the draft for retry", async (t) => {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  await page.evaluate(() => {
    const clone = window.baseModel.clone;
    window.baseModel.clone = async () => {
      window.baseModel.clone = clone;
      throw new Error("No memory");
    };
  });
  const draft = page.locator("#browser-turn textarea");
  await draft.fill("What about negative numbers?");
  await page.getByRole("button", { name: "Send to Jim" }).click();
  await page.locator("#browser-turn").getByText("No memory").waitFor();
  assert.equal(await draft.inputValue(), "What about negative numbers?");
  assert.ok(await draft.evaluate((el) => el === document.activeElement));
  await page.locator("#run-tests").click();
  await page.getByText("Reply added to Transcript.").waitFor();
  await draft.fill("What about negative inputs?");
  await page.locator("#browser-turn button").click();
  await page.waitForFunction(() => window.prompts.length === 3);
  assert.equal(
    await page.evaluate(() => window.prompts[2].question),
    "What happens at step 1?",
  );
  await draft.fill("What next?");
  await page.locator("#browser-turn button").click();
  await page.waitForFunction(() => window.prompts.length === 4);
  assert.deepEqual(await page.evaluate(() => window.prompts[3].turns), [
    {
      question: "What happens at step 1?",
      answer: "What about negative inputs?",
    },
  ]);
  await page.locator("#end").click();
  await page.getByRole("heading", { name: "Practice summary" }).waitFor();
});

test("direct practice links require coding only and a known recording setting", async (t) => {
  const page = await practice(
    t,
    query.replace("coding_only", "coding_behavioral"),
  );
  if (!page) return;
  assert.equal(await page.locator("#audio-check button").isVisible(), false);
  assert.match(await page.locator("#audio-check").innerText(), /Coding only/);
  await page.route("**/runtime-config.js", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto(`${base}/interview.html?${query}`);
  await page.getByText(/Could not check server recording/).waitFor();
  assert.ok(await page.locator("#audio-check button").isHidden());
});

test("the lobby keeps browser practice out of Strict and whiteboard interviews", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route("**/api/session", (r) =>
    r.fulfill({
      json: { signedIn: true, user: { login: "test" }, candidateVideo: true },
    }),
  );
  await page.route("**/api/reports", (r) =>
    r.fulfill({ json: { reports: [] } }),
  );
  await page.goto(base);
  await page.locator(".advanced-settings > summary").click();
  await page.locator("#browser-practice").check();
  await page.reload();
  assert.ok(await page.locator("#browser-practice").isChecked());
  const start = page.locator("#start");
  assert.equal(await start.isDisabled(), true);
  const note = page.locator("#browser-practice-note");
  assert.match(
    await note.innerText(),
    /clear Browser AI .*in Advanced settings/i,
  );
  await page.locator(".advanced-settings > summary").click();
  await page.locator('[data-loop="coding_only"]').click();
  assert.equal(await start.isEnabled(), true);
  await page.locator(".advanced-settings > summary").click();
  await page.locator('[data-mode="whiteboard"]').click();
  assert.ok(await note.isVisible());
  const message = await note.innerText();
  for (const selector of [
    '#selection-mode option[value="practice"]',
    '[data-loop="coding_only"]',
    '[data-mode="coding"]',
    "label:has(#enable-example-drawing)",
    "label:has(#enable-candidate-led)",
  ]) {
    const label = (await page.locator(selector).textContent())
      .trim()
      .replace(/\s+/g, " ");
    assert.ok(message.includes(label), label);
  }
  assert.equal(await start.isDisabled(), true);
  await page.locator('[data-mode="coding"]').click();
  await page.selectOption("#selection-mode", "strict");
  assert.equal(await start.isDisabled(), true);
  await page.selectOption("#selection-mode", "practice");
  await start.click();
  await page.waitForURL("**/interview?**");
  assert.equal(new URL(page.url()).searchParams.get("interviewer"), "local");
});

test("download progress extends startup but a stalled download expires", async (t) => {
  const page = await practice(t, query, "downloadable");
  if (!page) return;
  assert.match(
    await page.locator("#audio-check p").innerText(),
    /will download/i,
  );
  await page.clock.install();
  await page.evaluate(() => {
    window.LanguageModel.create = ({ monitor }) => {
      const events = new EventTarget();
      monitor(events);
      window.progress = (loaded) =>
        events.dispatchEvent(
          Object.assign(new Event("downloadprogress"), { loaded }),
        );
      return new Promise(() => {});
    };
  });
  const start = page.getByRole("button", { name: "Start text practice" });
  const session = page.waitForResponse("**/api/session");
  assert.ok(
    await start.evaluate((button) => {
      button.click();
      return !!window.progress;
    }),
  );
  await (await session).finished();
  await page.clock.fastForward(60000);
  await page.evaluate(() => window.progress(0.5));
  await page.clock.fastForward(60000);
  assert.match(await page.locator("#audio-check p").innerText(), /50%/);
  assert.ok(await start.isDisabled());
  await page.evaluate(() => window.progress(0.5));
  await page.clock.fastForward(31000);
  assert.match(await page.locator("#audio-check p").innerText(), /timed out/);
  assert.ok(await start.isEnabled());
});

test("empty and repeated replies retry once without duplicating the transcript", async (t) => {
  const page = await practice(t);
  if (!page) return;
  await start(page);
  await page.evaluate(() => {
    window.responses = ["", "First hint", "First hint", "Another hint", "", ""];
    window.baseModel.clone = async () => ({
      prompt: async () => window.responses.shift(),
      destroy() {},
    });
  });
  const input = page.locator("#browser-turn textarea");
  for (const answer of ["one", "two", "three"]) {
    await input.fill(answer);
    await page.locator("#browser-turn button").click();
  }
  assert.equal(await input.inputValue(), "three");
  assert.match(
    await page.locator("#browser-turn [role=alert]").innerText(),
    /No new reply/,
  );
  assert.equal(await page.locator(".transcript-row.you").count(), 2);
  assert.equal(await page.locator(".transcript-row.alex").count(), 3);
});
