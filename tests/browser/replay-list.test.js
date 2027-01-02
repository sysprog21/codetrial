import assert from "node:assert/strict";
import { base, browserSuite, it, openPage, waitForText } from "./suite.js";
import { until } from "./wait.js";

browserSuite();

const recording = (recordingId, interviewId = recordingId) => ({
  recordingId,
  interviewId,
  createdAt: 1_770_000_000,
  state: "ready",
});

it("pressing More twice lists the next page once", async (t) => {
  const page = await openPage(t);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let older = 0;
  await page.route("**/api/recordings*", async (route) => {
    if (!route.request().url().includes("before="))
      return route.fulfill({
        json: { recordings: [recording("newest")], nextCursor: "next" },
      });
    older += 1;
    await held;
    return route.fulfill({ json: { recordings: [recording("older")] } });
  });
  await page.goto(`${base}/replay.html`);
  await page.locator("#replay-more").waitFor({ state: "visible" });
  await page.evaluate(() => {
    const more = document.querySelector("#replay-more");
    more.click();
    more.click();
  });
  await until(() => older > 0, "the older page to be asked for");
  release();
  await page.locator('[data-recording="older"]').first().waitFor();
  await page.waitForFunction(
    () => document.querySelector("#replay-more").hidden,
  );
  assert.equal(older, 1);
  assert.equal(await page.locator("#replay-list li").count(), 2);
});

it("a list or a recording the network dropped is said to be unread", async (t) => {
  const page = await openPage(t);
  let offline = true;
  await page.route("**/api/recordings*", (route) =>
    offline
      ? route.abort()
      : route.fulfill({ json: { recordings: [recording("one")] } }),
  );
  await page.route("**/api/recordings/one", (route) => route.abort());
  await page.goto(`${base}/replay.html`);
  const empty = page.locator("#replay-empty");
  await empty.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await empty.textContent(), "Could not read your recordings.");
  offline = false;
  await page.reload();
  await page.locator('[data-recording="one"]').click();
  await waitForText(
    page,
    "#replay-tests",
    "Could not load the replay for this interview.",
    5000,
  );
});

it("a list, a recording or a report the server never answers is given up on", async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = () => timeout(300);
  });
  let stalled = "/api/recordings";
  const stall = (path, json) =>
    page.route(`**${path}`, (route) =>
      path === stalled ? new Promise(() => {}) : route.fulfill({ json }),
    );
  await stall("/api/recordings", { recordings: [recording("one")] });
  await stall("/api/recordings/one", recording("one"));
  await stall("/api/recordings/one/events?avatar=history", { events: [] });
  await stall("/api/reports?interview=one", { reports: [] });
  await page.goto(`${base}/replay.html`);
  await waitForText(page, "#replay-empty", "Could not read your recordings.");
  assert.equal(await page.locator("#replay-more").isEnabled(), true);
  for (const [path, node, words] of [
    [
      "/api/recordings/one",
      "#replay-tests",
      "Could not load the replay for this interview.",
    ],
    [
      "/api/recordings/one/events?avatar=history",
      "#replay-tests",
      "Could not load the replay for this interview.",
    ],
    [
      "/api/reports?interview=one",
      "#replay-report",
      "Could not load the report.",
    ],
  ]) {
    stalled = path;
    await page.reload();
    await page.locator('[data-recording="one"]').click();
    await waitForText(page, node, words);
  }
});

it("slow replay events still load, and a slow report is given up on", async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => timeout(ms / 60);
  });
  const answer = (path, json, ms = 0) =>
    page.route(`**${path}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      await route.fulfill({ json }).catch(() => {});
    });
  await answer("/api/recordings", { recordings: [recording("one")] });
  await answer("/api/recordings/one", recording("one"));
  await answer(
    "/api/recordings/one/events?avatar=history",
    {
      events: [
        {
          seq: 0,
          at: "2026-01-01T00:00:00Z",
          kind: "transcript",
          payload: { speaker: "candidate", text: "slow words" },
        },
      ],
    },
    1000,
  );
  await answer("/api/reports?interview=one", { reports: [] }, 1000);
  await page.goto(`${base}/replay.html`);
  await page.locator('[data-recording="one"]').click();
  await page
    .locator("#replay-transcript", { hasText: "slow words" })
    .waitFor({ timeout: 5000 });
  await waitForText(page, "#replay-report", "Could not load the report.");
});

it("the replay asks for its own interview's report and no other", async (t) => {
  const page = await openPage(t);
  // Not the shape of an id the server issues: it shows the id is escaped.
  const interviewId = "one&two";
  await page.route("**/api/recordings", (route) =>
    route.fulfill({ json: { recordings: [recording("one", interviewId)] } }),
  );
  await page.route("**/api/recordings/one", (route) =>
    route.fulfill({ json: recording("one", interviewId) }),
  );
  await page.route("**/api/recordings/one/events*", (route) =>
    route.fulfill({ json: { events: [] } }),
  );
  const asked = [];
  await page.route("**/api/reports*", (route) => {
    const { search, searchParams } = new URL(route.request().url());
    asked.push(search);
    const payload = {
      interviewId: searchParams.get("interview"),
      problemTitle: "The interview's own problem",
      report: {},
    };
    return route.fulfill({ json: { reports: [{ payload }] } });
  });
  await page.goto(`${base}/replay.html`);
  await page.locator('[data-recording="one"]').click();
  await page
    .locator("#replay-report", { hasText: "The interview's own problem" })
    .waitFor({ timeout: 5000 });
  assert.deepEqual(asked, ["?interview=one%26two"]);
});

for (const [
  name,
  events,
  words,
  tests = "Could not load the replay for this interview.",
] of [
  [
    "times out",
    () => new Promise(() => {}),
    "(final code could not be loaded)",
  ],
  [
    "has no list of events",
    (_id, route) => route.fulfill({ json: { events: {} } }),
    "(final code could not be loaded)",
  ],
  [
    "finds the recording deleted",
    (_id, route) => route.fulfill({ status: 410 }),
    "(final code was deleted with the recording)",
    "",
  ],
  [
    "carries no editor snapshot",
    (_id, route) => route.fulfill({ json: { events: [] } }),
    "(final code was not saved)",
    "",
  ],
]) {
  it(`a saved report loads when the events request ${name}`, async (t) => {
    const page = await replayPage(t, ["a"], events);
    await page.evaluate(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => timeout(ms === 120_000 ? 100 : ms);
    });
    await page.route("**/api/reports?interview=*", (route) =>
      route.fulfill({
        json: {
          reports: [
            {
              payload: {
                interviewId: "a",
                problemTitle: "Saved report's problem",
                report: {},
              },
            },
          ],
        },
      }),
    );
    await page.locator('[data-recording="a"]').click();
    await page
      .locator("#replay-report", { hasText: "Saved report's problem" })
      .waitFor({ timeout: 5000 });
    assert.equal(await page.locator("#replay-tests").textContent(), tests);
    const code = page.locator("#replay-report .final-code");
    assert.equal(await code.locator("pre").textContent(), words);
    assert.equal(await code.locator("[data-copy-code]").count(), 0);
  });
}

it("opening another recording stops the report download of the last one", async (t) => {
  const page = await replayPage(t, ["a", "b"], (_id, route) =>
    route.fulfill({ json: { events: [] } }),
  );
  let asked = 0;
  await page.route("**/api/reports?interview=*", (route) =>
    ++asked === 1
      ? new Promise(() => {})
      : route.fulfill({ json: { reports: [] } }),
  );
  const stopped = [];
  page.on("requestfailed", (request) => stopped.push(request.url()));
  await page.locator('[data-recording="a"]').click();
  await until(() => asked === 1, "the first report download");
  await page.locator('[data-recording="b"]').click();
  await waitForText(
    page,
    "#replay-report",
    "No report was saved for this interview.",
  );
  await until(() => stopped.length, "the first download to stop");
  assert.deepEqual(stopped, [`${base}/api/reports?interview=a`]);
});

it("a report loads in an engine without AbortSignal.any", async (t) => {
  const page = await replayPage(t, ["a"], (_id, route) =>
    route.fulfill({ json: { events: [] } }),
  );
  await page.evaluate(() => delete AbortSignal.any);
  await page.route("**/api/reports?interview=*", (route) =>
    route.fulfill({ json: { reports: [] } }),
  );
  await page.locator('[data-recording="a"]').click();
  await waitForText(
    page,
    "#replay-report",
    "No report was saved for this interview.",
  );
});

it("an expired replay with no error body still replaces the earlier availability", async (t) => {
  const page = await replayPage(t, ["a"], (_id, route) =>
    route.fulfill({ status: 410 }),
  );
  await page.route("**/api/reports?interview=*", (route) =>
    route.fulfill({ json: { reports: [] } }),
  );
  await page.locator('[data-recording="a"]').click();
  await waitForText(page, "#replay-status", "Deleted");
  await waitForText(page, "#replay-media", "This recording has been deleted.");
});

/// A page of recordings whose events and reports the test answers.
async function replayPage(t, ids, events) {
  const page = await openPage(t);
  await page.route("**/api/recordings", (route) =>
    route.fulfill({ json: { recordings: ids.map((id) => recording(id)) } }),
  );
  for (const id of ids) {
    await page.route(`**/api/recordings/${id}`, (route) =>
      route.fulfill({ json: recording(id) }),
    );
    await page.route(`**/api/recordings/${id}/events*`, (route) =>
      events(id, route),
    );
  }
  await page.goto(`${base}/replay.html`);
  return page;
}

it("a recording opened again shows one transcript, not two", async (t) => {
  let reads = 0;
  let release;
  const page = await replayPage(t, ["a", "b"], async (id, route) => {
    if (id === "a" && ++reads === 1)
      await new Promise((resolve) => (release = resolve));
    return route.fulfill({
      json: { events: [{ kind: "transcript", at: 1, payload: { text: id } }] },
    });
  });
  await page.route("**/api/reports?interview=*", (route) =>
    route.fulfill({ json: { reports: [] } }),
  );
  await page.locator('[data-recording="a"]').click();
  await until(() => release, "the first read of the events");
  await page.locator('[data-recording="b"]').click();
  await page.locator('[data-recording="a"]').click();
  await waitForText(
    page,
    "#replay-report",
    "No report was saved for this interview.",
  );
  const late = page.waitForResponse("**/api/recordings/a/events*");
  release();
  await (await late).finished();
  // Outwaits the page handling the late events: a second transcript would
  // have been drawn by then.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.equal(await page.locator("#replay-transcript li").count(), 1);
});

it("a report the network dropped leaves the replay it belongs to", async (t) => {
  const page = await replayPage(t, ["a"], (_id, route) =>
    route.fulfill({
      json: {
        events: [{ kind: "tests", at: 1, payload: { passed: 2, total: 3 } }],
      },
    }),
  );
  await page.route("**/api/reports?interview=*", (route) => route.abort());
  await page.locator('[data-recording="a"]').click();
  await waitForText(page, "#replay-report", "Could not load the report.");
  assert.equal(
    await page.locator("#replay-tests").textContent(),
    "2/3 passing",
  );
});
