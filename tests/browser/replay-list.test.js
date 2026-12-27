import assert from "node:assert/strict";
import { base, browserSuite, it, openPage, waitForText } from "./suite.js";
import { until } from "./wait.js";

browserSuite();

const recording = (recordingId) => ({
  recordingId,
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

/// A page of recordings whose events and reports the test answers.
async function replayPage(t, ids, events) {
  const page = await openPage(t);
  await page.route("**/api/recordings", (route) =>
    route.fulfill({ json: { recordings: ids.map(recording) } }),
  );
  for (const id of ids) {
    await page.route(`**/api/recordings/${id}`, (route) =>
      route.fulfill({ json: { ...recording(id), interviewId: id } }),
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
  await page.route("**/api/reports", (route) =>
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
  await page.route("**/api/reports", (route) => route.abort());
  await page.locator('[data-recording="a"]').click();
  await waitForText(page, "#replay-report", "Could not load the report.");
  assert.equal(
    await page.locator("#replay-tests").textContent(),
    "2/3 passing",
  );
});
