// The interview page and editor probes shared by the tests that navigate from
// an error location to the editor: compiler diagnostics and runtime errors.

import assert from "node:assert/strict";

import { closeSetupCheck } from "./source.js";
import { fakeRoom, gotoInterview, joinRoom, openPage } from "./suite.js";

export async function interviewPage(
  t,
  language,
  problem = "marquee-letter-tiles",
  { connected = false } = {},
) {
  // Closed when the test ends, even when a wait below times out.
  const page = await openPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (connected) {
    await fakeRoom(page);
  }
  await gotoInterview(page, `problem=${problem}&language=${language}`);
  // The first judge case's input, shown once the page has loaded the judge,
  // is the readiness signal. This wait has timed out at Playwright's 30 s
  // default on a busy gate; 120 s is headroom, not a measured load time.
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
    undefined,
    { timeout: 120_000 },
  );
  if (connected) {
    await joinRoom(page);
  } else {
    await closeSetupCheck(page);
  }
  assert.equal(await page.locator("#language-select").inputValue(), language);
  return { page, errors };
}

export async function replaceCode(page, code) {
  return page.evaluate((value) => {
    const editor = document.querySelector("#editor");
    const before = editor.value;
    editor.value = value;
    editor.setSelectionRange(value.length, value.length);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return before;
  }, code);
}

/// Counts the editor's input events from here on, which editorState reports:
/// navigating moves the caret without editing the code.
export const countInputEvents = (page) =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor");
    editor.dataset.navigationInputEvents = "0";
    editor.addEventListener("input", () => {
      editor.dataset.navigationInputEvents = String(
        Number(editor.dataset.navigationInputEvents) + 1,
      );
    });
  });

export const editorState = (page) =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor");
    return {
      value: editor.value,
      start: editor.selectionStart,
      end: editor.selectionEnd,
      focused: document.activeElement === editor,
      activeLine: document
        .querySelector(".editor-stack")
        .style.getPropertyValue("--active-line"),
      scrolls: [
        editor.scrollTop,
        document.querySelector("#editor-highlight").scrollTop,
        document.querySelector("#editor-lines").scrollTop,
      ],
      inputEvents: Number(editor.dataset.navigationInputEvents || 0),
    };
  });

export const codePacketCount = (page) =>
  page.evaluate(
    () =>
      (window.__published || []).filter((item) => item.topic === "code_update")
        .length,
  );

export async function waitForLocations(page, count) {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll("[data-diagnostic-line]").length === expected,
    count,
  );
}
