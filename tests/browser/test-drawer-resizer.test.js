// Run with: node --test tests/browser/test-drawer-resizer.test.js

import assert from "node:assert/strict";

import {
  checkDividerRecaptures,
  DEFAULT_RUNTIME_CONFIG,
  dividerCaptured,
  holdDivider,
  settled,
} from "./source.js";
import { browserSuite, it, openPage, gotoInterview } from "./suite.js";

const STORAGE_KEY = "codetrial:testDrawerHeight";
const TALL_TOOLBAR = "10rem";

browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

async function openInterview(page, query = "") {
  await gotoInterview(page, query);
  await page.waitForFunction(
    () => document.querySelector("#test-drawer-resizer").ariaValueNow !== null,
  );
  await page.evaluate(() => {
    document.querySelector("#audio-check").hidden = true;
  });
}

const layout = (page) =>
  page.evaluate((key) => {
    const rect = (selector) =>
      document.querySelector(selector).getBoundingClientRect();
    const handle = document.querySelector("#test-drawer-resizer");
    const drawerElement = document.querySelector("#test-drawer");
    const drawer = drawerElement.getBoundingClientRect();
    const editorElement = document.querySelector(".editor-stack");
    return {
      editor: editorElement.getBoundingClientRect().height,
      editorMin: Number.parseFloat(getComputedStyle(editorElement).minHeight),
      drawer: drawer.height,
      drawerTop: drawer.top,
      drawerClientHeight: drawerElement.clientHeight,
      drawerScrollHeight: drawerElement.scrollHeight,
      addCaseBottom: rect("#candidate-case").bottom,
      resultsToggleTop: rect("#results-toggle").top,
      resultsToggleBottom: rect("#results-toggle").bottom,
      resultsHidden: document.querySelector("#results-body").hidden,
      drawerBottom: drawer.bottom,
      min: Number(handle.ariaValueMin),
      max: Number(handle.ariaValueMax),
      now: Number(handle.ariaValueNow),
      stored: localStorage.getItem(key),
    };
  }, STORAGE_KEY);

// Keep the layout change, the final coordinate and both capture checks
// in one task. An observer could otherwise finish the drag for us.
async function releaseDrawer(page, clientY, change) {
  const captured = await page.locator("#test-drawer-resizer").evaluate(
    (handle, { clientY, change, height }) => {
      const before = handle.hasPointerCapture(1);
      if (change === "grow")
        document.querySelector(".editor-toolbar").style.minHeight = height;
      if (change === "collapse")
        document.querySelector("#results-toggle").click();
      handle.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 1, clientY }),
      );
      return [before, handle.hasPointerCapture(1)];
    },
    { clientY, change, height: TALL_TOOLBAR },
  );
  assert.deepEqual(captured, [true, false]);
  await page.mouse.up();
}

async function checkReopenedDrawer(page, chosen) {
  const reopened = await layout(page);
  assert.equal(reopened.resultsHidden, false);
  assert.equal(reopened.drawer, chosen.drawer);
  assert.equal(reopened.stored, chosen.stored);
  await checkDividerRecaptures(page, "#test-drawer-resizer");
}

it("the test drawer resizes vertically and remembers the chosen height", async (t) => {
  const page = await openPage(t, {
    viewport: { width: 1280, height: 720 },
  });
  await openInterview(page);
  const initial = await layout(page);
  assert.equal(initial.stored, null);

  const { x, y } = await holdDivider(page, "#test-drawer-resizer");
  await page.mouse.move(x, y - 48, { steps: 4 });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.mouse.up();
  const taller = await layout(page);
  assert.equal(taller.drawer, Math.round(initial.drawer) + 48);
  assert.equal(taller.editor, initial.editor - 48);
  assert.equal(taller.now, taller.drawer);
  assert.equal(taller.stored, String(taller.drawer));

  await page.focus("#test-drawer-resizer");
  await page.keyboard.press("End");
  const chosen = await layout(page);
  assert.ok(chosen.drawer > taller.drawer);
  assert.equal(Math.round(Number(chosen.stored)), chosen.drawer);

  await page.click("#results-toggle");
  await page.waitForFunction(
    () =>
      Number(document.querySelector("#test-drawer-resizer").ariaValueNow) ===
      Math.round(
        document.querySelector("#test-drawer").getBoundingClientRect().height,
      ),
  );
  const collapsed = await layout(page);
  assert.equal(collapsed.resultsHidden, true);
  assert.equal(await page.locator("#test-drawer-resizer").isHidden(), true);
  assert.ok(collapsed.drawer < chosen.drawer);
  assert.equal(collapsed.now, Math.round(collapsed.drawer));
  assert.equal(collapsed.stored, chosen.stored);

  await page.click("#results-toggle");
  await page.waitForFunction(
    (height) =>
      document.querySelector("#test-drawer").getBoundingClientRect().height ===
        height &&
      Number(document.querySelector("#test-drawer-resizer").ariaValueNow) ===
        height,
    chosen.drawer,
  );
  const reopened = await layout(page);
  assert.equal(reopened.resultsHidden, false);
  assert.equal(await page.locator("#test-drawer-resizer").isVisible(), true);
  assert.equal(reopened.now, chosen.drawer);

  await page.locator(".editor-toolbar").evaluate((toolbar, height) => {
    toolbar.style.minHeight = height;
  }, TALL_TOOLBAR);
  await page.waitForFunction(
    (height) =>
      document.querySelector("#test-drawer").getBoundingClientRect().height <
      height,
    chosen.drawer,
  );
  const toolbarClamped = await layout(page);
  assert.ok(toolbarClamped.drawer < chosen.drawer);
  assert.ok(toolbarClamped.editor >= toolbarClamped.editorMin - 1);
  assert.equal(toolbarClamped.stored, chosen.stored);

  await page.locator(".editor-toolbar").evaluate((toolbar) => {
    toolbar.style.removeProperty("min-height");
  });
  await page.waitForFunction(
    (height) =>
      document.querySelector("#test-drawer").getBoundingClientRect().height ===
      height,
    chosen.drawer,
  );

  await page.setViewportSize({ width: 1280, height: 640 });
  await page.waitForFunction(
    (height) =>
      document.querySelector("#test-drawer").getBoundingClientRect().height <
      height,
    chosen.drawer,
  );
  const constrained = await layout(page);
  assert.ok(constrained.drawer < chosen.drawer);
  assert.equal(constrained.stored, chosen.stored);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForFunction(
    (height) =>
      document.querySelector("#test-drawer").getBoundingClientRect().height ===
      height,
    chosen.drawer,
  );
  const restored = await layout(page);
  assert.equal(restored.drawer, chosen.drawer);
  assert.equal(restored.stored, chosen.stored);

  await openInterview(page);
  const reloaded = await layout(page);
  assert.equal(reloaded.drawer, chosen.drawer);
  assert.equal(reloaded.now, chosen.drawer);
});

it("closing Example keeps the drawer height while results stay open", async (t) => {
  const page = await openPage(t, { viewport: { width: 900, height: 800 } });
  await openInterview(page, "exampleDrawing=1");
  const example = page.locator("#example-board > summary");
  await page.click("#results-toggle");
  await settled(page);
  const results = await layout(page);
  assert.equal(results.resultsHidden, false);
  await example.click();
  await settled(page);
  const withDrawing = await layout(page);
  assert.ok(withDrawing.drawer > results.drawer);

  await example.click();
  await settled(page);
  const closed = await layout(page);
  assert.equal(await page.locator("#example-board[open]").count(), 0);
  assert.equal(closed.resultsHidden, false);
  assert.equal(closed.drawer, withDrawing.drawer);
  assert.equal(closed.editor, withDrawing.editor);
  assert.equal(closed.now, withDrawing.now);

  // Reopening Example still follows the panel until the user resizes it.
  await page.setViewportSize({ width: 900, height: 1000 });
  await settled(page);
  assert.equal((await layout(page)).drawer, withDrawing.drawer);
  await example.click();
  await settled(page);
  const automatic = await page
    .locator(".editor-panel")
    .evaluate((panel) => Math.round(panel.clientHeight * 0.45));
  assert.ok(automatic > withDrawing.drawer);
  const reopened = await layout(page);
  assert.equal(Math.round(reopened.drawer), automatic);
  assert.equal(reopened.now, automatic);
});

it("a drawer drag uses the release position after the last move", async (t) => {
  const page = await openPage(t);
  await openInterview(page);
  const initial = await layout(page);
  const { x, y } = await holdDivider(page, "#test-drawer-resizer");
  await page.mouse.move(x, y - 10);
  // Playwright releases at the last move. Send a final coordinate that
  // arrives on pointerup alone while the handle still holds the pointer.
  await releaseDrawer(page, y - 30);
  const released = await layout(page);
  assert.equal(released.drawer, Math.round(initial.drawer) + 30);
  assert.equal(released.now, released.drawer);
  assert.equal(released.stored, String(released.drawer));
});

it("a taller toolbar lowers the limit of an active drawer drag", async (t) => {
  const page = await openPage(t);
  await openInterview(page);
  const initial = await layout(page);
  await holdDivider(page, "#test-drawer-resizer");
  await releaseDrawer(page, 1, "grow");
  await settled(page);
  const released = await layout(page);
  assert.ok(released.max < initial.max);
  assert.equal(released.drawer, released.max);
  assert.equal(released.stored, String(released.max));
});

it("collapsing results ends an active drawer drag", async (t) => {
  const page = await openPage(t);
  await openInterview(page);
  const handle = page.locator("#test-drawer-resizer");
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  const chosen = await layout(page);
  await page.focus("#results-toggle");
  const { x, y } = await holdDivider(page, "#test-drawer-resizer");
  await page.keyboard.press("Enter");
  await settled(page);
  assert.equal(await dividerCaptured(handle), false);
  await page.mouse.move(x, y - 48);
  await page.mouse.up();
  assert.equal((await layout(page)).resultsHidden, true);
  await page.keyboard.press("Enter");
  await settled(page);
  await checkReopenedDrawer(page, chosen);
});

it("closing results releases the divider even when the editor stays at its minimum", async (t) => {
  const page = await openPage(t, { viewport: { width: 320, height: 640 } });
  await openInterview(page);
  await page.locator("#candidate-case > summary").click();
  const handle = page.locator("#test-drawer-resizer");
  await handle.press("End");
  await settled(page);
  const chosen = await layout(page);
  assert.equal(chosen.editor, chosen.editorMin);
  await page.focus("#results-toggle");
  await handle.scrollIntoViewIfNeeded();
  const { x, y } = await holdDivider(page, "#test-drawer-resizer");
  await page.keyboard.press("Enter");
  await settled(page);
  assert.equal(await handle.isHidden(), true);
  assert.equal((await layout(page)).editor, chosen.editor);
  assert.equal(await dividerCaptured(handle), false);
  // Reopening the drawer while still pressed must not revive the drag.
  await page.keyboard.press("Enter");
  await settled(page);
  await page.mouse.move(x, y + 48);
  await page.mouse.up();
  await checkReopenedDrawer(page, chosen);
});

it("a release before the hide notification cannot resize the drawer", async (t) => {
  const page = await openPage(t);
  await openInterview(page);
  const handle = page.locator("#test-drawer-resizer");
  await handle.press("ArrowUp");
  const chosen = await layout(page);
  const { y } = await holdDivider(page, "#test-drawer-resizer");
  await releaseDrawer(page, y - 48, "collapse");
  const closed = await layout(page);
  assert.equal(closed.resultsHidden, true);
  assert.equal(closed.stored, chosen.stored);
});

it("the horizontal divider supports keys and keeps both panels usable", async (t) => {
  const page = await openPage(t, {
    viewport: { width: 1280, height: 720 },
  });
  await openInterview(page);
  const initial = await layout(page);
  await page.focus("#test-drawer-resizer");

  await page.keyboard.press("ArrowUp");
  assert.equal((await layout(page)).drawer, Math.round(initial.drawer) + 16);
  await page.keyboard.press("ArrowDown");
  assert.equal((await layout(page)).drawer, Math.round(initial.drawer));

  await page.locator("#candidate-case > summary").click();
  await page.focus("#test-drawer-resizer");
  await page.keyboard.press("Home");
  const smallest = await layout(page);
  assert.equal(smallest.drawer, smallest.min);
  assert.ok(smallest.addCaseBottom <= smallest.resultsToggleTop);
  assert.ok(smallest.resultsToggleBottom <= smallest.drawerBottom);

  await page.locator("#candidate-case-list").evaluate((list) => {
    list.innerHTML = Array.from(
      { length: 8 },
      (_, index) => `<li>Candidate case ${index + 1}</li>`,
    ).join("");
  });
  const overflowing = await layout(page);
  assert.ok(overflowing.drawerScrollHeight > overflowing.drawerClientHeight);
  await page.locator("#results-toggle").scrollIntoViewIfNeeded();
  const scrolled = await layout(page);
  assert.ok(scrolled.resultsToggleTop >= scrolled.drawerTop - 1);
  assert.ok(scrolled.resultsToggleBottom <= scrolled.drawerBottom + 1);
  await page.locator("#candidate-case-list").evaluate((list) => {
    list.replaceChildren();
    document.querySelector("#test-drawer").scrollTop = 0;
  });
  await page.focus("#test-drawer-resizer");
  await page.keyboard.press("End");
  const largest = await layout(page);
  assert.equal(largest.drawer, largest.max);
  const shared = largest.editor + largest.drawer;
  assert.ok(
    largest.drawer >= shared - 97,
    `drawer leaves more than 6rem of the ${shared}px shared room unused`,
  );
  assert.ok(largest.editor >= 95, `editor is only ${largest.editor}px tall`);

  await page.locator("#candidate-case > summary").click();
  await page.focus("#test-drawer-resizer");
  await page.keyboard.press("Enter");
  const reset = await layout(page);
  assert.equal(reset.drawer, initial.drawer);
  assert.equal(reset.stored, null);
});

it("automatic drawer sizing keeps a usable editor", async (t) => {
  const page = await openPage(t, {
    viewport: { width: 1280, height: 600 },
  });
  await openInterview(page);
  await page.locator("#candidate-case > summary").click();
  await page.evaluate(() => {
    document.querySelector("#candidate-case-list").innerHTML = Array.from(
      { length: 8 },
      (_, index) => `<li>Candidate case ${index + 1}</li>`,
    ).join("");
    document.querySelector("#results-body").innerHTML =
      `<pre>${"compiler output\n".repeat(80)}</pre>`;
  });
  const crowded = await layout(page);
  assert.equal(crowded.editorMin, 96);
  assert.ok(crowded.editor >= crowded.editorMin - 1);
});

it("disabled execution hides the test drawer divider", async (t) => {
  const page = await openPage(t);
  await gotoInterview(page, "editorExecution=0");
  // Waited for, not read once: init() hides both only after the module's
  // top-level await on the problem fetch, which DOMContentLoaded does not
  // wait for, so a single read races it on a loaded runner.
  await page.locator("#test-drawer-resizer").waitFor({ state: "hidden" });
  await page.locator("#test-drawer").waitFor({ state: "hidden" });
});
