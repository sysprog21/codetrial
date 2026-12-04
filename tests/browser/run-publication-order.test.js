// Run with: node --test tests/browser/run-publication-order.test.js
//
// A run's results are judged against the code the server last received, so an
// edit made while the run was going has to reach the server before the
// results do. The edit's publish waits out a 300 ms debounce; a run that ends
// inside it would otherwise publish its results first, and the server would
// judge them exact against a buffer the candidate had already changed.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import {
  FAKE_SPEECH_CAPTURE,
  fakeLiveKit,
  launchChromium,
  startStaticServer,
} from "./source.js";

let browser = null;
let server = null;
let base = "";

before(async () => {
  browser = await launchChromium({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      FAKE_SPEECH_CAPTURE,
    ],
  });
  if (!browser) return;
  ({ server, base } = await startStaticServer());
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

/// When a test sets `window.__beforeRunAnswer`, the next worker the page
/// starts (the runner, as the run begins) takes it and runs it inside the task
/// that delivers its answer, just before the page reads it: an edit made there
/// is one the run never saw, and no debounce timer can fire between the edit
/// and the results. When it returns a number of milliseconds, the answer is
/// read that much later instead, so the edit's debounce fires first. Workers
/// started before it was set are left alone. `window.__type` types into the
/// editor as a candidate does.
const EDIT_AT_ANSWER = `
window.__beforeRunAnswer = null;
window.__type = (value) => {
  const editor = document.querySelector("#editor");
  editor.value = value;
  editor.dispatchEvent(new Event("input", { bubbles: true }));
};
window.Worker = class extends window.Worker {
  constructor(...args) {
    super(...args);
    this.before = window.__beforeRunAnswer;
    window.__beforeRunAnswer = null;
  }
  set onmessage(handler) {
    super.onmessage = (event) => {
      const before = this.before;
      this.before = null;
      const delay = before?.();
      if (typeof delay === "number") setTimeout(() => handler(event), delay);
      else handler(event);
    };
  }
};`;

async function connectedPage(t) {
  if (!browser) {
    t.skip("playwright chromium unavailable");
    return null;
  }
  const page = await browser.newPage();
  await page.addInitScript(fakeLiveKit({ startupReady: true }));
  await page.addInitScript(EDIT_AT_ANSWER);
  await page.route("**/vendor/livekit-client.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.route("**/api/token", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        serverUrl: "wss://fake.invalid",
        token: "token",
        durationMin: 10,
      }),
    }),
  );
  await page.goto(
    `${base}/interview.html?problem=two-sum&language=javascript`,
    {
      waitUntil: "domcontentloaded",
    },
  );
  // The judge's first case filling the input is the readiness signal; 120 s
  // is headroom for a busy gate, not a measured load time.
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
    undefined,
    { timeout: 120_000 },
  );
  await page.getByRole("button", { name: "Play test tone" }).click();
  await page.getByRole("button", { name: "I heard it" }).click();
  await page.waitForFunction(
    () => !document.querySelector("#audio-check-join").disabled,
  );
  await page.click("#audio-check-join");
  await page.waitForFunction(() =>
    (window.__published || []).some((item) => item.topic === "code_update"),
  );
  return page;
}

/// Types `code` and waits until the page has published it, so a run started
/// next begins from a settled editor.
async function typeAndPublish(page, code) {
  await page.evaluate((value) => {
    window.__type(value);
  }, code);
  await page.waitForFunction(
    (value) =>
      window.__published.some(
        (item) => item.topic === "code_update" && item.payload.code === value,
      ),
    code,
  );
}

/// Runs the tests, editing to `edit` as the runner answers when one is given,
/// and returns what the page published from the run's start to its results.
async function run(page, edit) {
  const from = await page.evaluate((value) => {
    if (value !== null) {
      window.__beforeRunAnswer = () => {
        window.__type(value);
      };
    }
    return window.__published.length;
  }, edit);
  await page.click("#run-tests");
  await page.waitForFunction(
    (start) =>
      window.__published
        .slice(start)
        .some((item) => item.topic === "test_results"),
    from,
  );
  const published = await page.evaluate(
    (start) => window.__published.slice(start),
    from,
  );
  return published.slice(
    0,
    published.findIndex((item) => item.topic === "test_results") + 1,
  );
}

const ran = "function twoSum(nums, target) { return [0, 1]; }";
const edited = "function twoSum(nums, target) { return [1, 0]; }";

test("an edit made while a run is going reaches the server before its results", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    const published = await run(page, edited);
    const updates = published.filter((item) => item.topic === "code_update");
    assert.equal(
      updates.at(-1)?.payload.code,
      edited,
      JSON.stringify(published),
    );
    assert.equal(published.at(-1).payload.code, ran);
  } finally {
    await page.close();
  }
});

test("a run with no edit while it goes publishes no extra code update", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    const published = await run(page, null);
    const updates = published.filter((item) => item.topic === "code_update");
    assert.deepEqual(updates, [], JSON.stringify(published));
  } finally {
    await page.close();
  }
});

test("results are not sent when the edit made during the run failed to send", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      window.__beforeRunAnswer = () => {
        window.__refusePublish = (topic) => topic === "code_update";
        window.__type(value);
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    await page.click("#run-tests");
    assert.deepEqual(
      await resultsWithheld(page, from),
      [],
      "results judged against a buffer the server never got are not sent",
    );
  } finally {
    await page.close();
  }
});

test("a refused case keeps the results label from an earlier run's late send failure", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    // The first run's results are held on a slow link, then refused.
    await page.evaluate(() => {
      const held = new Promise((release) => {
        window.__releaseResults = release;
      });
      window.__holdPublish = (topic) => topic === "test_results" && held;
      window.__refusePublish = (topic) =>
        topic === "test_results" && (window.__resultsRefused = true);
    });
    await page.click("#run-tests");
    await runFinished(page);
    await page.waitForFunction(() =>
      (window.__attempted || []).includes("test_results"),
    );
    // A case that cannot be parsed refuses the next run; the refusal is what
    // the results pane shows now.
    await page.evaluate(() => {
      document.querySelector("#candidate-case-input").value = "not json";
      document.querySelector("#run-tests").click();
    });
    await page.waitForFunction(() => {
      const results = document.querySelector("#results-content").textContent;
      return (
        results.length > 0 &&
        results === document.querySelector("#candidate-case-status").textContent
      );
    });
    await page.evaluate(() => window.__releaseResults());
    await page.waitForFunction(() => window.__resultsRefused === true);
    // Two macrotasks let the refused send's handlers run.
    await page.evaluate(
      () => new Promise((settled) => setTimeout(() => setTimeout(settled))),
    );
    assert.equal(
      await page.locator("#results-label").textContent(),
      "Test results",
      "the earlier run's failure must not label the refusal as unsent results",
    );
  } finally {
    await page.close();
  }
});

/// What the page published from index `from` on.
function publishedSince(page, from) {
  return page.evaluate((start) => window.__published.slice(start), from);
}

/// Waits until the run has drawn its results and the button is back.
async function runFinished(page) {
  await page.waitForFunction(() => {
    const button = document.querySelector("#run-tests");
    return !button.disabled && button.textContent === "Run tests";
  });
}

/// How many sends of `topic` the page has started so far.
function attempts(page, topic) {
  return page.evaluate(
    (name) => (window.__attempted || []).filter((item) => item === name).length,
    topic,
  );
}

/// Waits for the results label to say the results did not reach the
/// interviewer, and returns the results the page published since `from`.
async function resultsWithheld(page, from) {
  await page.waitForFunction(() =>
    document
      .querySelector("#results-label")
      ?.textContent.includes("not sent to the interviewer"),
  );
  return (await publishedSince(page, from)).filter(
    (item) => item.topic === "test_results",
  );
}

test("results wait for an edit the debounce already sent, and stay back when it fails", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      window.__beforeRunAnswer = () => {
        window.__refusePublish = (topic) => topic === "code_update";
        window.__type(value);
        return 900;
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    await page.click("#run-tests");
    assert.deepEqual(await resultsWithheld(page, from), []);
  } finally {
    await page.close();
  }
});

test("results queued behind an edit in an outage stay back when its drain fails", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      window.__beforeRunAnswer = () => {
        window.__handlers.Reconnecting();
        window.__refusePublish = (topic) => topic === "code_update";
        window.__type(value);
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    const sentBefore = await attempts(page, "code_update");
    await page.click("#run-tests");
    // The run answers inside the outage; its results wait on the queued edit,
    // which is tried only once the link is back.
    await runFinished(page);
    assert.equal(await attempts(page, "code_update"), sentBefore);
    await page.evaluate(() => window.__handlers.Reconnected());
    await page.waitForFunction(
      (count) =>
        window.__attempted.filter((item) => item === "code_update").length >
        count,
      sentBefore,
    );
    assert.deepEqual(await resultsWithheld(page, from), []);
  } finally {
    await page.close();
  }
});

test("results waiting on a code send flush an edit made before it settles", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    const from = await page.evaluate((value) => {
      const held = new Promise((done) => (window.__releaseEdit = done));
      window.__holdPublish = (topic) =>
        topic === "code_update" ? held : undefined;
      window.__type(value);
      return window.__published.length;
    }, ran);
    await page.click("#run-tests");
    await runFinished(page);
    await page.evaluate((value) => {
      window.__type(value);
      window.__releaseEdit();
    }, edited);
    await page.waitForFunction(() =>
      window.__published.some((item) => item.topic === "test_results"),
    );
    const packets = await publishedSince(page, from);
    const results = packets.findIndex((item) => item.topic === "test_results");
    const updates = packets
      .slice(0, results)
      .filter((item) => item.topic === "code_update");
    assert.equal(updates.at(-1)?.payload.code, edited);
    assert.equal(packets[results].payload.code, ran);
  } finally {
    await page.close();
  }
});

test("End waits for results that wait on a slow edit", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      let release;
      window.__releaseEdit = () => release();
      const held = new Promise((done) => (release = done));
      window.__beforeRunAnswer = () => {
        window.__holdPublish = (topic) =>
          topic === "code_update" ? held : undefined;
        window.__type(value);
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    const sentBefore = await attempts(page, "code_update");
    await page.click("#run-tests");
    await runFinished(page);
    assert.ok(
      (await attempts(page, "code_update")) > sentBefore,
      "the edit's send is under way and held",
    );
    const finalEdit = edited + "\n// final edit";
    await page.evaluate((value) => {
      window.__type(value);
      document.querySelector("#end").click();
    }, finalEdit);
    // Outwaits an End that does not wait: one would send end_interview within
    // a task or two of the click, and 300 ms is well inside End's 2 s bound.
    await page.waitForTimeout(300);
    assert.equal(
      (await publishedSince(page, from)).some(
        (item) => item.payload?.type === "end_interview",
      ),
      false,
      "End holds while the results wait on the edit",
    );
    await page.evaluate(() => window.__releaseEdit());
    await page.waitForFunction(
      (start) =>
        window.__published
          .slice(start)
          .some((item) => item.payload?.type === "end_interview"),
      from,
    );
    const packets = await publishedSince(page, from);
    const order = packets.map((item) => item.payload?.type ?? item.topic);
    assert.equal(
      packets
        .slice(0, order.indexOf("test_results"))
        .filter((item) => item.topic === "code_update")
        .at(-1)?.payload.code,
      finalEdit,
    );
    assert.ok(
      order.indexOf("test_results") !== -1 &&
        order.indexOf("test_results") < order.indexOf("end_interview"),
      JSON.stringify(order),
    );
  } finally {
    await page.close();
  }
});

test("a run after a failed edit sends the buffer again, then its results", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      window.__beforeRunAnswer = () => {
        window.__refusePublish = (topic) => topic === "code_update";
        window.__type(value);
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    await page.click("#run-tests");
    assert.deepEqual(await resultsWithheld(page, from), []);
    // The link recovers; the candidate runs again on the same code.
    await page.evaluate(() => {
      window.__refusePublish = null;
    });
    const published = await run(page, null);
    const updates = published.filter((item) => item.topic === "code_update");
    assert.equal(
      updates.at(-1)?.payload.code,
      edited,
      JSON.stringify(published),
    );
    assert.equal(published.at(-1).topic, "test_results");
  } finally {
    await page.close();
  }
});

test("results waiting when the room drops for good say they were not sent", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    await page.evaluate((value) => {
      window.__beforeRunAnswer = () => {
        window.__handlers.Reconnecting();
        window.__type(value);
      };
    }, edited);
    const from = await page.evaluate(() => window.__published.length);
    await page.click("#run-tests");
    await runFinished(page);
    await page.evaluate(() => window.__handlers.Disconnected());
    assert.deepEqual(await resultsWithheld(page, from), []);
  } finally {
    await page.close();
  }
});

test("a room lost while Run adds a candidate case leaves a delivery warning", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    const from = await page.evaluate(() => {
      const start = window.__published.length;
      document.querySelector("#candidate-case-input").value = "[[2,7],9]";
      document.querySelector("#run-tests").click();
      window.__handlers.Disconnected();
      return start;
    });
    assert.deepEqual(await resultsWithheld(page, from), []);
  } finally {
    await page.close();
  }
});

test("End waits for a run whose worker is finishing", async (t) => {
  const page = await connectedPage(t);
  if (!page) return;
  try {
    await typeAndPublish(page, ran);
    const from = await page.evaluate(() => {
      window.__beforeRunAnswer = () => {
        document.querySelector("#end").click();
        return 100;
      };
      return window.__published.length;
    });
    await page.click("#run-tests");
    await page.waitForFunction(() =>
      window.__published.some((item) => item.payload?.type === "end_interview"),
    );
    const packets = await publishedSince(page, from);
    const end = packets.findIndex((p) => p.payload?.type === "end_interview");
    assert.ok(packets.slice(0, end).some((p) => p.topic === "test_results"));
  } finally {
    await page.close();
  }
});
