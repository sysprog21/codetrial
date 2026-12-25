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
