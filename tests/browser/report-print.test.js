// Print media has no scrolling: whatever a scroll box clips on screen is lost
// on paper, and a fixed box is painted again on every page. These read the
// layout the printer would get, so they need no PDF reader.

import assert from "node:assert/strict";

import { closeSetupCheck, DEFAULT_RUNTIME_CONFIG } from "./source.js";
import { base, browserSuite, it, openPage, gotoInterview } from "./suite.js";

browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

const code = `unbroken = "${"x".repeat(400)}"\n${"step()\n".repeat(120)}last()`;

/// What paper would lose or make unreadable in the open report.
const lostInPrint = (page) =>
  page.evaluate(() => {
    const seen = (node) => node.checkVisibility();
    const card = [...document.querySelectorAll(".report-card")].find(seen);
    const inside = [...card.querySelectorAll("*")].filter(seen);
    const around = [];
    for (let node = card; node !== document.body; node = node.parentElement)
      around.push(node);
    const luminance = (color) => {
      const [r, g, b] = color
        .match(/[\d.]+/g)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const lost = [...card.querySelectorAll("details > :not(summary)")]
      .filter((node) => !seen(node))
      .map((node) => `folded: ${node.tagName}`);
    for (const node of [...around, ...inside]) {
      const style = getComputedStyle(node);
      const { color, backgroundColor, display, position } = style;
      const note = (bad, what) =>
        bad &&
        lost.push(`${what}: ${node.id || node.className || node.tagName}`);
      const wide = node.scrollWidth > node.clientWidth + 1;
      const tall = node.scrollHeight > node.clientHeight + 1;
      note(position === "fixed", "fixed");
      note(node.tagName === "BUTTON", "button");
      note(display !== "inline" && wide, "too wide");
      note(display !== "inline" && tall, "too tall");
      if (!card.contains(node)) continue;
      // Against white, since a browser leaves backgrounds out by default.
      note(1.05 / (luminance(color) + 0.05) < 4.5, "pale");
      const painted = !/, 0\)$/.test(backgroundColor);
      note(painted && luminance(backgroundColor) < 0.8, "dark box");
    }
    if (card.offsetWidth < innerWidth / 2) lost.push("squeezed: card");
    return lost;
  });

it("a finished interview prints its whole report and nothing behind it", async (t) => {
  const page = await openPage(t, { colorScheme: "dark" });
  page.on("dialog", (dialog) => dialog.accept());
  await gotoInterview(page, "problem=chargeback-pair-match");
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await closeSetupCheck(page);
  await page.locator("#editor").fill(code);
  const workspace = page.locator(".editor-panel");
  await page.emulateMedia({ media: "print" });
  assert.equal(await workspace.isVisible(), true, "no report to print yet");

  await page.emulateMedia({ media: "screen" });
  await page.locator("#end").click();
  await page.locator("#report-modal #done").waitFor();
  // The self-review that a session with a voice in it adds to the card.
  await page.evaluate(async () => {
    const { mountBehavioralReview } = await import("/behavioral-review.js");
    mountBehavioralReview(document.querySelector("#report-modal"), [
      { speaker: "candidate", final: true, text: "We had an outage." },
    ]);
  });
  await page
    .locator("[data-star-field]")
    .first()
    .fill("An outage. ".repeat(60));

  await page.emulateMedia({ media: "print" });
  assert.deepEqual(await lostInPrint(page), []);
  assert.match(await page.locator(".final-code pre").innerText(), /last\(\)$/);
  assert.equal(await workspace.isVisible(), false);
  assert.deepEqual(
    await page.evaluate(() => [
      getComputedStyle(document.documentElement).colorScheme,
      getComputedStyle(document.body).backgroundColor,
    ]),
    ["light", "rgba(0, 0, 0, 0)"],
  );
});

it("a report opened from past attempts prints whole", async (t) => {
  const page = await openPage(t, { colorScheme: "dark" });
  const serve = (path, json) =>
    page.route(path, (route) => route.fulfill({ json }));
  const payload = {
    problemId: "chargeback-pair-match",
    date: "2026-01-02T03:04:05.000Z",
    code,
    report: { decision: "HIRE", debrief: { approach: "A" } },
  };
  await serve("**/api/session", { signedIn: true, user: { login: "a" } });
  await serve("**/api/reports", { reports: [{ id: "A", payload }] });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Open report" }).click();
  await page.emulateMedia({ media: "print" });
  const notice = page.locator("#update-notice");
  await notice.evaluate((node) => (node.hidden = false));
  assert.deepEqual(await lostInPrint(page), []);
  assert.equal(await notice.isVisible(), false, "it would cover every page");
});

it("paper takes the lobby's light palette", async (t) => {
  const page = await openPage(t, { colorScheme: "light" });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.evaluate(() =>
    document.body.insertAdjacentHTML("beforeend", "<p class=report-card></p>"),
  );
  const palette = (selector) =>
    page.locator(selector).evaluate((node) => {
      const names = [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .filter((rule) => rule.media?.mediaText === "print")
        .flatMap((rule) => [...rule.cssRules])
        .filter((rule) => rule.selectorText === ".report-card")
        .flatMap((rule) => [...rule.style])
        .filter((name) => /^(--|color-scheme)/.test(name));
      const style = getComputedStyle(node);
      return names.map((name) => [name, style.getPropertyValue(name)]);
    });
  const lobby = await palette(".practice-page");
  assert.ok(lobby.length > 1, "no palette found");
  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  assert.deepEqual(await palette("p.report-card"), lobby);
});
