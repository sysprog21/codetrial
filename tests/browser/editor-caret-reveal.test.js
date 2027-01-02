// Run with: node --test tests/browser/editor-caret-reveal.test.js
//
// The browser scrolls to the caret after its own edits, not after a script
// assigns the buffer, and Enter, Tab, bracket pairs and undo are all script
// edits in the interview editor. Whether the caret can be seen depends on
// layout, so these drive a real browser with real keys.

import assert from "node:assert/strict";

import { closeSetupCheck, DEFAULT_RUNTIME_CONFIG, settled } from "./source.js";
import {
  browserSuite,
  gotoInterview,
  it,
  openPage,
  waitForWords,
} from "./suite.js";

browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

const LINES = Array.from({ length: 60 }, (_, i) => `x${i} = ${i}`);

async function openEditor(t, code, query) {
  const page = await openPage(t, { viewport: { width: 1280, height: 720 } });
  await gotoInterview(page, query);
  await page.waitForFunction(
    () => document.querySelector("#round-plan-summary").textContent !== "",
  );
  await closeSetupCheck(page);
  await page.evaluate((value) => {
    const editor = document.querySelector("#editor");
    editor.value = value;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.focus();
  }, code);
  await page.keyboard.press("Control+End");
  await settled(page);
  return page;
}

/// Whether the caret's row and column are in the pane, for a buffer whose lines
/// do not wrap, and how far the painted layers are from the textarea.
async function caretView(page) {
  await settled(page);
  return page.evaluate(() => {
    const find = (id) => document.querySelector(id);
    const editor = find("#editor");
    const highlight = find("#editor-highlight");
    const style = getComputedStyle(editor);
    const line = parseFloat(style.lineHeight);
    const before = editor.value.slice(0, editor.selectionStart).split("\n");
    const context = document.createElement("canvas").getContext("2d");
    context.font = style.font;
    const { scrollTop, scrollLeft } = editor;
    const padding = parseFloat(style.paddingTop);
    const top = padding + (before.length - 1) * line - scrollTop;
    const left =
      padding + context.measureText(before.at(-1)).width - scrollLeft;
    return {
      row: before.length,
      scrollTop,
      scrollLeft,
      // A pixel for the rounding between a fractional place and the scroll.
      rowVisible: top >= -1 && top + line <= editor.clientHeight + 1,
      columnVisible: left >= -1 && left <= editor.clientWidth + 1,
      layersFollow:
        highlight.scrollTop === scrollTop &&
        highlight.scrollLeft === scrollLeft &&
        find("#editor-lines").scrollTop === scrollTop,
    };
  });
}

function assertCaretVisible(view, label) {
  const { rowVisible, columnVisible, layersFollow } = view;
  assert.ok(
    rowVisible && columnVisible && layersFollow,
    `${label}: ${JSON.stringify(view)}`,
  );
}

it("keeps the new line in view when Enter is pressed at the bottom", async (t) => {
  const page = await openEditor(t, LINES.join("\n"));
  for (let i = 1; i <= 5; i++) {
    await page.keyboard.press("Enter");
    assertCaretVisible(await caretView(page), `Enter ${i}`);
  }
});

it("keeps the new line in view while long lines wrap", async (t) => {
  const page = await openEditor(
    t,
    LINES.map((line) => `${line} ${"word ".repeat(40)}`).join("\n"),
  );
  await page.locator("#editor-wrap-toggle").click();
  await page.locator("#editor").focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("Enter");
  await settled(page);
  // The caret ends the buffer, so its row is the last above the padding.
  const hidden = await page.evaluate(() => {
    const editor = document.querySelector("#editor");
    const padding = parseFloat(getComputedStyle(editor).paddingBottom);
    const { scrollHeight, clientHeight, scrollTop } = editor;
    return scrollHeight - padding - clientHeight - scrollTop;
  });
  assert.ok(hidden <= 1, `${hidden}px below the pane`);
});

it("goes to an edit that undo and redo make out of view", async (t) => {
  const page = await openEditor(t, LINES.join("\n"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Home");
  assert.equal((await caretView(page)).row, 1);
  await page.keyboard.press("Control+z");
  const undone = await caretView(page);
  assert.equal(undone.row, LINES.length);
  assertCaretVisible(undone, "undo");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+y");
  const redone = await caretView(page);
  assert.equal(redone.row, LINES.length + 1);
  assertCaretVisible(redone, "redo");
});

it("follows the caret sideways", async (t) => {
  const page = await openEditor(t, `    y = "${"z".repeat(300)}"`);
  await page.keyboard.type(" + f");
  for (let i = 0; i < 4; i++) await page.keyboard.type("(");
  assertCaretVisible(await caretView(page), "bracket pair past the right edge");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const view = await caretView(page);
  assert.equal(view.row, 2);
  // The indented line is shown from its start, not from the caret.
  assert.equal(view.scrollLeft, 0);
});

it("moves only for a caret that is out of view", async (t) => {
  const page = await openEditor(t, LINES.join("\n"));
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowDown");
  const bottomRow = await caretView(page);
  assert.ok(bottomRow.scrollTop > 0);
  await page.keyboard.press("End");
  await page.keyboard.type("(");
  // The browser leaves a pixel or two of the row's empty edge out of view.
  const moved = (await caretView(page)).scrollTop - bottomRow.scrollTop;
  assert.ok(moved <= 2, `${moved}px for a row in view`);
  await page.evaluate(
    () => (document.querySelector("#editor").scrollTop = 1e4),
  );
  await page.keyboard.press("Tab");
  assertCaretVisible(await caretView(page), "a caret above the view");
});

it("does not scroll a selection that an edit keeps", async (t) => {
  const page = await openEditor(t, LINES.join("\n"));
  await page.keyboard.press("Control+a");
  await page.evaluate(() => {
    document.querySelector("#editor").scrollTop = 200;
  });
  await settled(page);
  await page.keyboard.press("Tab");
  const view = await caretView(page);
  assert.equal(view.scrollTop, 200);
  assert.match(await page.locator("#editor").inputValue(), /^ +x0 = 0\n +x1/);
});

it("shows the caret's whole row under the first Format message", async (t) => {
  const calls = LINES.map((_, i) => `a${i}();`).join("");
  const page = await openEditor(t, "", "language=javascript");
  await page.keyboard.insertText(`function f() {${calls}}`);
  await page.keyboard.press("Shift+Alt+F");
  await waitForWords(page, "#editor-format-status", "Formatted the code");
  const view = await caretView(page);
  assert.ok(view.row > LINES.length);
  assertCaretVisible(view, "after Format");
});
