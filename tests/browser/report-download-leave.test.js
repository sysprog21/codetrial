import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import {
  closeSetupCheck,
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  startStaticServer,
} from "./source.js";

let browser = null;
let server = null;
let base = "";

before(async () => {
  browser = await launchChromium();
  if (!browser) return;
  ({ server, base } = await startStaticServer({
    runtimeConfig: DEFAULT_RUNTIME_CONFIG,
  }));
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

for (const [
  saveOrder,
  limit,
  count,
  newerCount,
  expectedPage,
  taskMode,
  localOnly,
] of [
  ["before download", 10, 10, 9, "Page 1 of 1"],
  ["before download", 10, 11, 9, "Page 1 of 2"],
  ["during download", 10, 11, 10, "Page 2 of 2"],
  ["after download", 5, 6, 5, "Page 2 of 2"],
  ["before download", 10, 2, 1, "Page 1 of 1", false, true],
  ["before download", 10, 11, 10, "Page 2 of 2", true],
]) {
  const lobbyPath = taskMode ? "/index.html" : "/";
  test(`Done waits for export when saving finishes ${saveOrder} with ${count} attempts at ${limit} per page on ${lobbyPath}`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({ acceptDownloads: true });
    const saved = Promise.withResolvers();
    const mapped = Promise.withResolvers();
    const history = Promise.withResolvers();
    const downloads = [];
    let savedReport;
    page.on("download", (download) => downloads.push(download));
    page.on("dialog", (dialog) => dialog.accept());
    if (taskMode) {
      await page.route("**/runtime-config.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `${DEFAULT_RUNTIME_CONFIG}globalThis.CODETRIAL_LOBBY_PATH = "/index.html";`,
        }),
      );
      await page.route(`${base}/`, (route) =>
        route.fulfill({
          status: 307,
          headers: { location: "/t/default/rubik" },
        }),
      );
    }
    await page.route("**/api/session", (route) =>
      route.fulfill({
        json: { signedIn: true, user: { login: "candidate" } },
      }),
    );
    await page.route("**/api/reports", async (route) => {
      if (route.request().method() === "POST") {
        savedReport = route.request().postDataJSON();
        await saved.promise;
        await route.fulfill({ status: localOnly ? 503 : 200, json: {} });
        return;
      }
      if (new URL(page.url()).pathname === lobbyPath) {
        await history.promise;
        const attempts = Array.from({ length: count }, (_, index) => {
          if (index === newerCount) return savedReport;
          return {
            ...savedReport,
            id: `other-${index}`,
            date: new Date(
              Date.UTC(index < newerCount ? 2100 : 2000, 0, index + 1),
            ).toISOString(),
            problemTitle: `Other attempt ${index}`,
          };
        });
        if (localOnly) attempts.splice(newerCount, 1);
        const reports = attempts.map((payload) => ({
          id: payload.id,
          payload,
        }));
        await route.fulfill({ json: { reports } });
        return;
      }
      await route.fulfill({ json: { reports: [] } });
    });
    await page.route("**/problem-pages.json", async (route) => {
      await mapped.promise;
      await route.continue();
    });
    try {
      if (saveOrder === "before download") saved.resolve();
      await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
        waitUntil: "domcontentloaded",
      });
      await page.waitForFunction(
        () =>
          document.querySelector("#candidate-case-input").placeholder !== "",
      );
      await closeSetupCheck(page);
      const saveRequested = page.waitForRequest(
        (request) =>
          request.url().endsWith("/api/reports") && request.method() === "POST",
      );
      await page.locator("#end").click();
      await saveRequested;
      const done = page.locator("#report-modal #done");
      const downloadButton = page.locator("#report-modal #download-report");
      await done.waitFor();
      const waitForSave = () =>
        page.waitForFunction(
          (message) =>
            document.querySelector("#report-save-status").textContent ===
            message,
          localOnly ? "Saved on this device only" : "Saved to your account",
        );
      if (saveOrder === "before download") {
        await waitForSave();
        assert.equal(await done.isEnabled(), true);
      }
      const downloading = page.waitForEvent("download");
      await downloadButton.click();
      assert.equal(await done.isDisabled(), true);
      assert.equal(await downloadButton.isDisabled(), true);
      if (saveOrder === "during download") {
        saved.resolve();
        await waitForSave();
        assert.equal(await done.isDisabled(), true);
      }
      // Exercise the leave handler too, even if a synthetic click bypasses
      // the disabled button. Navigation here would cancel the held export.
      await done.dispatchEvent("click");
      mapped.resolve();
      const download = await downloading;
      const chunks = [];
      for await (const chunk of await download.createReadStream())
        chunks.push(chunk);
      const markdown = Buffer.concat(chunks).toString("utf8");
      assert.match(markdown, /^# Interview Report/);
      assert.ok(
        markdown.includes(
          String.raw`Original problem: [1\. Two Sum](https://leetcode.com/problems/two-sum/)`,
        ),
      );
      assert.equal(await download.failure(), null);
      assert.equal(downloads.length, 1);
      await page.waitForFunction(
        () => !document.querySelector("#download-report").disabled,
      );
      if (saveOrder === "after download") {
        assert.equal(await done.isDisabled(), true);
        saved.resolve();
        await waitForSave();
      }
      assert.equal(await done.isEnabled(), true);
      if (localOnly) {
        const finishSession = Promise.withResolvers();
        await page.route("**/api/session", async (route) => {
          await finishSession.promise;
          await route.fallback();
        });
        try {
          const requested = page.waitForRequest("**/api/session", {
            timeout: 5000,
          });
          await Promise.all([requested, done.click()]);
          assert.ok(await downloadButton.isDisabled());
          assert.equal(
            await page
              .getByRole("status")
              .filter({ hasText: "Returning to the lobby" })
              .count(),
            1,
          );
        } finally {
          finishSession.resolve();
        }
      } else {
        await done.click();
      }
      const lobby = new URL(lobbyPath, base);
      lobby.hash = localOnly
        ? "attempt-history-title"
        : new URLSearchParams({ attempt: savedReport.id }).toString();
      await page.waitForURL((url) => url.pathname !== "/interview.html");
      assert.equal(page.url(), lobby.href);
      assert.ok(await page.locator("#past-attempts-link").isHidden());
      if (limit !== 10) {
        await page
          .locator("#attempt-page-size")
          .evaluate((select, value) => (select.value = String(value)), limit);
      }
      history.resolve();
      const rows = page.locator("#attempt-history > li");
      await rows.first().waitFor();
      assert.equal(
        await page.locator("#attempt-page-status").textContent(),
        expectedPage,
      );
      if (localOnly) {
        assert.equal(
          await page.evaluate(() => document.activeElement.id),
          "attempt-history-title",
        );
        return;
      }
      const row = rows.filter({ hasText: savedReport.problemTitle });
      const open = row.getByRole("button", {
        name: "Open report",
        exact: true,
      });
      await open.waitFor();
      assert.ok(
        await open.evaluate((button) => button === document.activeElement),
      );
      const bounds = await open.boundingBox();
      assert.ok(
        bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height,
      );
      if (saveOrder === "before download") {
        await page.goBack({ waitUntil: "domcontentloaded" });
        assert.equal(new URL(page.url()).pathname, "/interview.html");
      }
    } finally {
      saved.resolve();
      mapped.resolve();
      history.resolve();
      await page.close();
    }
  });
}
