// Fixed-corpus pointer probes; no interview, model, or personal data is used.
// Run: node scripts/measure-drawing-controls.mjs <base> <head> <output-dir>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  closeSetupCheck,
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  startStaticServer,
} from "../tests/browser/source.js";

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 4e6 }).trimEnd();
const [before, after, output] = process.argv.slice(2);
assert.ok(before && after && output, "supply base, head, and output directory");
assert.equal(
  git("status", "--porcelain"),
  "",
  "commit the measured tree first",
);
const revisions = [before, after].map((ref) => git("rev-parse", ref));
assert.equal(revisions[1], git("rev-parse", "HEAD"));
mkdirSync(output, { recursive: true });
const cases = [
  [1280, 800],
  [1440, 900],
  [1920, 1080],
  [1250, 630],
  [1920, 630],
  [1024, 768],
  [1024, 768, true],
  [1280, 800, true],
  [481, 800],
  [900, 800],
  [900, 500],
  [1023, 800],
  [1024, 800, false, 32],
  [1640, 800, false, 32],
  [900, 320, false, 32],
];
const positions = [
  [0.05, 0.05],
  [0.5, 0.5],
  [0.95, 0.95],
  [0.05, 0.95],
  [0.95, 0.05],
];
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
const assets = revisions.map((ref) =>
  Object.fromEntries(
    ["interview.js", "styles.css", "board-text.js"].map((file) => {
      let body = git("show", `${ref}:web/${file}`);
      if (file === "interview.js") {
        const unlocked = body.replace(
          /locked: \(\) =>\s*!board\.ready \|\|\s*state\.phase !== "live" \|\|\s*frameworkRound !== "coding"/,
          "locked: () => false",
        );
        assert.notEqual(unlocked, body, "update the board admission fixture");
        body = unlocked;
      }
      return [file, body];
    }),
  ),
);
const browser = await launchChromium();
assert.ok(browser, "Playwright Chromium is required");
const { server, base } = await startStaticServer({
  runtimeConfig: DEFAULT_RUNTIME_CONFIG,
});
const rows = [];
const errors = [];
const startedAt = new Date().toISOString();
try {
  for (const [
    caseId,
    [width, height, wideSidebar = false, font = 16],
  ] of cases.entries()) {
    // ABAB across configurations; each condition starts in a fresh page.
    for (const condition of [0, 1]) {
      const page = await browser.newPage({ viewport: { width, height } });
      page.on("pageerror", (error) =>
        errors.push({ caseId, condition, error: error.message }),
      );
      try {
        for (const [file, body] of Object.entries(assets[condition]))
          await page.route(`**/${file}`, (route) =>
            route.fulfill({
              body,
              contentType: file.endsWith(".css")
                ? "text/css"
                : "text/javascript",
            }),
          );
        await page.goto(
          `${base}/interview.html?problem=chargeback-pair-match&exampleDrawing=1`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(
          () =>
            document.querySelector("#candidate-case-input").placeholder !== "",
        );
        await closeSetupCheck(page);
        await page.evaluate((font) => {
          document.documentElement.style.fontSize = `${font}px`;
        }, font);
        await settle(page);
        if (wideSidebar) {
          await page.locator("#sidebar-resizer").focus();
          await page.keyboard.press("End");
        }
        await page.locator("#example-board").evaluate((node) => {
          node.open = true;
        });
        await page.locator(".drawer-resizer").focus();
        await page.keyboard.press("End");
        await page.getByRole("button", { name: "Expand drawing" }).click();
        await page.evaluate(() => {
          document.querySelector("#self-view").hidden = false;
          document.querySelector("#captions-bar").hidden = false;
          document.querySelector("#captions-text").textContent =
            "Explain the boundary cases and how your approach handles each one. ".repeat(
              30,
            );
        });
        await settle(page);
        await page.getByRole("button", { name: "Text", exact: true }).click();
        const canvas = page.locator("#example-board canvas");
        for (const [labelX, labelY] of positions) {
          for (const action of ["Confirm", "Cancel"]) {
            const row = {
              caseId,
              condition,
              width,
              height,
              wideSidebar,
              font,
              labelX,
              labelY,
              action,
            };
            await canvas.evaluate((node) => {
              node.parentElement.scrollTop = 0;
              node.scrollIntoView({ block: "center" });
            });
            assert.ok(
              await page
                .locator("#example-board")
                .evaluate((node) => node.hasAttribute("data-expanded")),
              "every probe requires an expanded drawing",
            );
            const rect = await canvas.boundingBox();
            const point = {
              x: rect.x + rect.width * labelX,
              y: rect.y + rect.height * labelY,
            };
            const canvasHit = await canvas.evaluate(
              (node, point) =>
                node.contains(document.elementFromPoint(point.x, point.y)),
              point,
            );
            if (canvasHit) await page.mouse.click(point.x, point.y);
            if (labelX === 0.05 && labelY === 0.95 && action === "Confirm")
              await page.screenshot({
                path: join(output, `case-${caseId}-${condition}.png`),
              });
            if (
              !canvasHit ||
              (await page
                .locator(".board-text-draft")
                .evaluate((node) => node.hidden))
            ) {
              rows.push({
                ...row,
                hit: false,
                closed: false,
                reason: "label creation obstructed",
              });
              continue;
            }
            // Supply text without Playwright scrolling the input or action into view.
            await page
              .getByRole("textbox", { name: "Label text" })
              .evaluate((node) => {
                node.value = "boundary label";
                node.dispatchEvent(new Event("input", { bubbles: true }));
              });
            await settle(page);
            const target = await page
              .getByRole("button", { name: action, exact: true })
              .evaluate((button) => {
                const box = button.getBoundingClientRect();
                const x = box.x + box.width / 2,
                  y = box.y + box.height / 2;
                return {
                  x,
                  y,
                  buttonWidth: box.width,
                  buttonHeight: box.height,
                  hit: button.contains(document.elementFromPoint(x, y)),
                };
              });
            // A failed hit is already an endpoint failure. Do not activate
            // an unrelated control and change the next probe's preconditions.
            if (target.hit) await page.mouse.click(target.x, target.y);
            await settle(page);
            const closed = await page
              .locator(".board-text-draft")
              .evaluate((node) => node.hidden);
            rows.push({ ...row, ...target, closed });
            if (!closed) await page.keyboard.press("Escape");
          }
        }
      } finally {
        await page.close();
      }
    }
  }
} finally {
  writeFileSync(
    join(output, "measurements.json"),
    JSON.stringify(
      {
        startedAt,
        revisions,
        browser: browser.version(),
        node: process.version,
        platform: process.platform,
        cases,
        positions,
        errors,
        rows,
      },
      null,
      2,
    ) + "\n",
  );
  await browser.close();
  await new Promise((done) => server.close(done));
}
assert.equal(errors.length, 0, "page errors invalidate the comparison");
assert.equal(rows.length, cases.length * positions.length * 2 * 2);
for (const condition of [0, 1]) {
  const group = rows.filter((row) => row.condition === condition);
  const passed = group.filter((row) => row.hit && row.closed).length;
  console.log(
    JSON.stringify({
      revision: revisions[condition],
      passed,
      total: group.length,
    }),
  );
}
