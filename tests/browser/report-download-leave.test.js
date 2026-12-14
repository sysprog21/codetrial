import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import {
  closeSetupCheck,
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  startStaticServer,
  waitInViewport,
} from "./source.js";

let browser = null;
let server = null;
let base = "";
let holdLobby = null;

before(async () => {
  browser = await launchChromium();
  if (!browser) return;
  ({ server, base } = await startStaticServer({
    runtimeConfig: DEFAULT_RUNTIME_CONFIG,
    handle(_request, response, url) {
      if (url.pathname !== "/" || !holdLobby) return false;
      holdLobby(response);
      holdLobby = null;
      return true;
    },
  }));
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

for (const {
  saveOrder,
  limit,
  count,
  newerCount,
  expectedPage,
  taskMode = false,
  localOnly = false,
  cancelReturn = false,
} of [
  {
    saveOrder: "before download",
    limit: 10,
    count: 10,
    newerCount: 9,
    expectedPage: "Page 1 of 1",
    cancelReturn: true,
  },
  {
    saveOrder: "before download",
    limit: 10,
    count: 11,
    newerCount: 9,
    expectedPage: "Page 1 of 2",
  },
  {
    saveOrder: "during download",
    limit: 10,
    count: 11,
    newerCount: 10,
    expectedPage: "Page 2 of 2",
  },
  {
    saveOrder: "after download",
    limit: 5,
    count: 6,
    newerCount: 5,
    expectedPage: "Page 2 of 2",
  },
  {
    saveOrder: "before download",
    limit: 10,
    count: 2,
    newerCount: 1,
    expectedPage: "Page 1 of 1",
    localOnly: true,
  },
  {
    saveOrder: "before download",
    limit: 10,
    count: 1,
    newerCount: 0,
    expectedPage: null,
    localOnly: true,
  },
  {
    saveOrder: "before download",
    limit: 10,
    count: 11,
    newerCount: 10,
    expectedPage: "Page 2 of 2",
    taskMode: true,
  },
]) {
  const lobbyPath = taskMode ? "/index.html" : "/";
  test(`Done waits for export when saving finishes ${saveOrder} with ${count} attempts at ${limit} per page on ${lobbyPath}${cancelReturn ? " and can retry after a recording error and Stop" : ""}`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({ acceptDownloads: true });
    const saved = Promise.withResolvers();
    const mapped = Promise.withResolvers();
    const history = Promise.withResolvers();
    const downloads = [];
    let savedReport;
    let signedIn = true;
    let interviewSessionRequests = 0;
    page.on("download", (download) => downloads.push(download));
    page.on("dialog", (dialog) => dialog.accept());
    if (cancelReturn) {
      await page.route("**/local-recorder.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `
            import { initLocalRecording as initialize } from "./local-recorder.js?original";
            export function initLocalRecording(options) {
              const recording = initialize(options);
              const stop = recording.stop;
              let fail = true;
              recording.stop = (...args) => {
                if (!fail) return stop(...args);
                fail = false;
                return Promise.reject(new Error("Recording stop failed"));
              };
              return recording;
            }
          `,
        }),
      );
    }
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
    await page.route("**/api/session", (route) => {
      if (
        new URL(route.request().headers().referer).pathname ===
        "/interview.html"
      )
        interviewSessionRequests += 1;
      return route.fulfill({
        json: { signedIn, user: { login: "candidate" } },
      });
    });
    await page.route("**/api/logout", (route) => {
      signedIn = false;
      return route.fulfill({ json: {} });
    });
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
      if (expectedPage === null) {
        await page.setViewportSize({ width: 375, height: 390 });
        await page.emulateMedia({ colorScheme: "dark" });
      }
      const lobby = new URL(lobbyPath, base);
      lobby.hash = new URLSearchParams({
        attempt: savedReport.id,
        revision: String(savedReport.reportRevision),
      }).toString();
      const sessionRequestsBeforeDone = interviewSessionRequests;
      if (cancelReturn) {
        const navigationErrors = [];
        page.on("pageerror", (error) => navigationErrors.push(error.message));
        await page.evaluate(() => {
          const navigate = window.navigation.navigate.bind(window.navigation);
          window.navigation.navigate = (url) => {
            const { committed, finished } = navigate(url);
            // A derived promise needs its own rejection handler even when
            // the browser marks its native finished promise as handled.
            return { committed, finished: finished.then((entry) => entry) };
          };
        });
        const lobbyRequest = (request) =>
          request.isNavigationRequest() &&
          new URL(request.url()).pathname === lobbyPath;
        let lobbyRequests = 0;
        page.on("request", (request) => {
          if (lobbyRequest(request)) lobbyRequests += 1;
        });
        const leaveStatus = page.locator("#report-leave-status");
        await page.setViewportSize({ width: 375, height: 390 });
        await done.focus();
        const bottom = await done.evaluate((button) => {
          button.scrollIntoView({ block: "end" });
          button.closest("#report-modal").scrollTop += 2;
          return button.getBoundingClientRect().bottom;
        });
        assert.ok(bottom <= 390);
        await done.press("Enter");
        await leaveStatus
          .getByText("Could not return to the lobby. Try again.")
          .waitFor();
        await waitForSave();
        assert.ok(await done.isEnabled());
        assert.ok(
          await done.evaluate(
            (button) =>
              button === document.activeElement &&
              button.getBoundingClientRect().bottom <= innerHeight,
          ),
        );
        assert.ok(
          await leaveStatus.evaluate((status) => {
            const rect = status.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight;
          }),
        );
        assert.equal(lobbyRequests, 0);
        assert.deepEqual(navigationErrors, []);

        const cdp = await page.context().newCDPSession(page);
        const pending = Promise.withResolvers();
        let heldResponse;
        holdLobby = (response) => {
          heldResponse = response;
          pending.resolve();
        };
        const timeout = setTimeout(() => {
          pending.reject(
            new Error("The first lobby request did not reach the server"),
          );
        }, 10_000);
        try {
          // Playwright and the server observe the request independently.
          const [, pendingState] = await Promise.all([
            page.waitForRequest(lobbyRequest, { timeout: 10_000 }),
            page.evaluate(() => {
              const done = document.querySelector("#done");
              done.click();
              done.click();
              const download = document.querySelector("#download-report");
              download.click();
              return {
                downloadStarted: download.disabled,
                leaveMessage: document.querySelector("#report-leave-status")
                  .textContent,
              };
            }),
            pending.promise,
          ]);
          assert.deepEqual(pendingState, {
            downloadStarted: false,
            leaveMessage: "",
          });
          assert.equal(lobbyRequests, 1);
          assert.equal(downloads.length, 1);

          await cdp.send("Page.stopLoading");
          const retriedDownload = page.waitForEvent("download", {
            timeout: 5000,
          });
          await downloadButton.dispatchEvent("click");
          assert.equal(await (await retriedDownload).failure(), null);
          assert.deepEqual(navigationErrors, []);
        } finally {
          clearTimeout(timeout);
          holdLobby = null;
          heldResponse?.destroy();
          await cdp.detach();
        }
      }
      await done.click();
      await page.waitForURL((url) => url.pathname !== "/interview.html");
      assert.equal(interviewSessionRequests, sessionRequestsBeforeDone);
      assert.equal(page.url(), lobby.href);
      assert.ok(await page.locator("#past-attempts-link").isHidden());
      const note = page.locator("#device-report-note");
      assert.ok(await note.isHidden());
      if (limit !== 10) {
        await page
          .locator("#attempt-page-size")
          .evaluate((select, value) => (select.value = String(value)), limit);
      }
      history.resolve();
      const rows = page.locator("#attempt-history > li");
      const open = rows
        .filter({ hasText: savedReport.problemTitle })
        .getByRole("button", { name: "Open report", exact: true });
      if (expectedPage === null) {
        await note.waitFor();
        assert.match(
          await note.textContent(),
          /saved on this device.*Sign out/s,
        );
        assert.ok(
          await note.evaluate((node) => node === document.activeElement),
        );
        await waitInViewport(page, "#device-report-note");
        assert.ok(await page.locator("#past-attempts-link").isHidden());
        assert.ok(await page.locator("#history").isHidden());
        await page.evaluate(() =>
          window.dispatchEvent(
            new PageTransitionEvent("pageshow", { persisted: true }),
          ),
        );
        await page.locator("#start:enabled").waitFor();
        assert.ok(await note.isVisible());
        assert.ok(
          await note.evaluate((node) => node === document.activeElement),
        );
        await page.getByRole("button", { name: "Sign out" }).click();
        await open.waitFor();
        assert.ok(await note.isHidden());
        return;
      }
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
        assert.ok(await note.isHidden());
        return;
      }
      await open.waitFor();
      assert.ok(
        await open.evaluate((button) => button === document.activeElement),
      );
      await waitInViewport(page, "#attempt-history button:focus");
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
