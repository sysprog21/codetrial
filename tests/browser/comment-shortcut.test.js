// Run with: node --test tests/browser/comment-shortcut.test.js
//
// A browser-level pin for the comment toggle in web/interview.js. What the
// toggle writes is covered in editor.test.js; what can break here is the
// wiring: the chord reaching it, the marker following the language tab rather
// than the language the page loaded with, and the edit landing where one undo
// takes it back.

import assert from "node:assert/strict";

import { DEFAULT_RUNTIME_CONFIG } from "./source.js";
import { base, browserSuite, it, openPage } from "./suite.js";

browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

/// The interview page with the editor reachable. Waits on the placeholder
/// bindEvents sets, because the textarea looks ready before any listener
/// exists and a press sent then would only show that nothing listened.
///
/// A window listener records whether the last slash had its default taken. It
/// runs after the editor's own, so it sees the answer.
async function interviewPage(t) {
  const page = await openPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await page.evaluate(() => {
    document.querySelector("#audio-check").hidden = true;
    window.addEventListener("keydown", (event) => {
      if (event.key === "/")
        globalThis.slashDefaultPrevented = event.defaultPrevented;
    });
  });
  return { page, errors };
}

/// Replaces the buffer and selects `[start, end)`. One input event rather
/// than typing, so auto-indent and bracket pairing have no say in the fixture.
const setBuffer = (page, value, start, end = start) =>
  page.evaluate(
    ([value, start, end]) => {
      const editor = document.querySelector("#editor");
      editor.value = value;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.focus();
      editor.setSelectionRange(start, end);
    },
    [value, start, end],
  );

const buffer = (page) => page.locator("#editor").inputValue();
const selection = (page) =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor");
    return [editor.selectionStart, editor.selectionEnd];
  });
const slashDefaultPrevented = (page) =>
  page.evaluate(() => globalThis.slashDefaultPrevented);

it("Ctrl+/ and Cmd+/ toggle a comment on the selected lines", async (t) => {
  const { page, errors } = await interviewPage(t);
  const code = "a = 1\nb = 2\nc = 3";
  for (const chord of ["Control+/", "Meta+/"]) {
    await setBuffer(page, code, 0, 11);
    await page.keyboard.press(chord);
    assert.equal(await buffer(page), "# a = 1\n# b = 2\nc = 3", chord);
    assert.equal(await slashDefaultPrevented(page), true, chord);
    assert.deepEqual(await selection(page), [2, 15], chord);
    await page.keyboard.press(chord);
    assert.equal(await buffer(page), code, chord);
    assert.deepEqual(await selection(page), [0, 11], chord);
  }
  assert.deepEqual(errors, []);
});

for (const direction of ["forward", "backward"]) {
  it(`comment toggling preserves a ${direction} selection and one-step undo`, async (t) => {
    const { page, errors } = await interviewPage(t);
    for (const { code, end, edited, start, finish } of [
      {
        code: "alpha\nbeta\ngamma",
        end: 10,
        edited: "# alpha\n# beta\ngamma",
        start: 2,
        finish: 14,
      },
      {
        code: "# alpha\n# beta\ngamma",
        end: 14,
        edited: "alpha\nbeta\ngamma",
        start: 0,
        finish: 10,
      },
    ]) {
      await setBuffer(page, code, direction === "backward" ? end : 0);
      for (let i = 0; i < end; i++)
        await page.keyboard.press(
          direction === "backward" ? "Shift+ArrowLeft" : "Shift+ArrowRight",
        );
      const selectionDirection = () =>
        page.locator("#editor").evaluate((editor) => editor.selectionDirection);
      assert.equal(await selectionDirection(), direction);
      await page.keyboard.press("Control+/");
      assert.equal(await buffer(page), edited);
      assert.deepEqual(await selection(page), [start, finish]);
      assert.equal(await selectionDirection(), direction);
      await page.keyboard.press("Shift+ArrowRight");
      assert.deepEqual(await selection(page), [
        start + (direction === "backward" ? 1 : 0),
        finish + (direction === "forward" ? 1 : 0),
      ]);
      await page.keyboard.press("ControlOrMeta+Z");
      assert.equal(await buffer(page), code);
    }
    assert.deepEqual(errors, []);
  });
}

// The page loads on Python. A toggle that read the language once would go on
// writing `#` into every other tab.
it("the comment marker follows the language tab", async (t) => {
  const { page, errors } = await interviewPage(t);
  for (const [language, marker] of [
    ["javascript", "//"],
    ["python", "#"],
  ]) {
    await page.locator("#language-select").selectOption(language);
    await setBuffer(page, "x", 0);
    await page.keyboard.press("Control+/");
    assert.equal(await buffer(page), `${marker} x`, language);
  }
  assert.deepEqual(errors, []);
});

// One toggle over several lines is one edit to take back, not one per line.
it("one undo takes a toggled block back", async (t) => {
  const { page, errors } = await interviewPage(t);
  const code = "a = 1\nb = 2\nc = 3";
  await setBuffer(page, code, 0, code.length);
  await page.keyboard.press("Control+/");
  assert.equal(await buffer(page), "# a = 1\n# b = 2\n# c = 3");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), code);
  assert.deepEqual(errors, []);
});

// Holding the chord sends the keydown again with `repeat` set. Toggling on
// each one flips the block back and forth for as long as the key is down, so
// where it ends up depends on when the candidate lets go.
it("a held chord toggles once", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, "a = 1", 0);
  await page.keyboard.down("Control");
  await page.keyboard.down("/");
  // A second down with no up between is how Playwright sends a repeat.
  await page.keyboard.down("/");
  assert.equal(await slashDefaultPrevented(page), true);
  await page.keyboard.up("/");
  await page.keyboard.up("Control");
  assert.equal(await buffer(page), "# a = 1");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), "a = 1");
  assert.deepEqual(errors, []);
});

it("a slash with no modifier is still typed", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, "a  b", 2);
  await page.keyboard.press("/");
  assert.equal(await buffer(page), "a / b");
  assert.equal(await slashDefaultPrevented(page), false);
  assert.deepEqual(errors, []);
});
