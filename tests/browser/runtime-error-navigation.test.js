// Run with: node --test tests/browser/runtime-error-navigation.test.js

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { webFile } from "./compiler-explorer-fixture.js";
import {
  codePacketCount,
  countInputEvents,
  editorState,
  interviewPage,
  replaceCode,
  waitForLocations,
} from "./diagnostic-navigation-fixture.js";
import { FAKE_MEDIA, browserSuite, it, waitForText } from "./suite.js";

// The fake microphone and camera let a page join a room, whose code packets
// show that navigating publishes nothing.
browserSuite({ args: FAKE_MEDIA });

// Every case of the judge fails in these answers, so each gets one button.
const CASES = JSON.parse(
  readFileSync(webFile("judges/marquee-letter-tiles.json"), "utf8"),
).cases.length;

// The editor offset where a 1-based line starts.
const lineStart = (code, line) =>
  code
    .split("\n")
    .slice(0, line - 1)
    .reduce((length, text) => length + text.length + 1, 0);

const resultsText = (page) => page.locator("#results-content").innerText();

async function waitForResults(page, text, timeout = 30_000) {
  await page.waitForFunction(
    (expected) =>
      document
        .querySelector("#results-content")
        ?.textContent.includes(expected),
    text,
    { timeout },
  );
}

// Presses the stale location button at `index` with the element's own click
// and waits for the status to speak.
async function pressStale(page, index) {
  await page.evaluate((index) => {
    document.querySelectorAll("[data-diagnostic-line]")[index].click();
  }, index);
  await waitForText(
    page,
    "[data-diagnostic-navigation-status]",
    "Code or language has changed. Run tests again to navigate to this location.",
  );
}

// Whether the status and the button at `index` lie wholly inside the
// drawer's visible area, within its border.
const shownAfterPress = (page, index) =>
  page.evaluate((index) => {
    const drawer = document.querySelector("#results-body");
    const top = drawer.getBoundingClientRect().top + drawer.clientTop;
    const within = (node) => {
      const box = node.getBoundingClientRect();
      return box.top >= top && box.bottom <= top + drawer.clientHeight;
    };
    return {
      status: within(
        document.querySelector("[data-diagnostic-navigation-status]"),
      ),
      pressed: within(
        document.querySelectorAll("[data-diagnostic-line]")[index],
      ),
    };
  }, index);

it("a JavaScript error navigates to the runner's line, never to one its message names", async (t) => {
  const { page, errors } = await interviewPage(
    t,
    "javascript",
    "marquee-letter-tiles",
    { connected: true },
  );
  // Line 62 throws a message that names line 99, which the code does not
  // have: only the line the runner named is operable. Each case prints 30
  // lines first, as debugging does, so its output runs past the drawer.
  const code = [
    "function canSpellFromTiles(message, tiles) {",
    '  for (let i = 0; i < 30; i++) console.log("debug", i);',
    ...Array.from({ length: 59 }, (_, index) => `  // filler ${index}`),
    '  throw new Error("bad (line 99)");',
    "}",
  ].join("\n");
  await replaceCode(page, code);
  await countInputEvents(page);

  await page.click("#run-tests");
  await waitForLocations(page, CASES);
  assert.match(await resultsText(page), /Error: bad \(line 99\) \(line 62\)/);
  assert.equal(
    await page.locator('[data-diagnostic-line="62"]').count(),
    CASES,
  );
  const button = page.locator("[data-diagnostic-line]").first();
  assert.equal(
    await button.getAttribute("aria-label"),
    "line 62, go to editor line 62",
  );

  const packets = await codePacketCount(page);
  await button.focus();
  await page.keyboard.press("Enter");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const navigated = await editorState(page);
  assert.equal(navigated.start, lineStart(code, 62));
  assert.equal(navigated.end, lineStart(code, 62));
  assert.equal(navigated.focused, true);
  assert.equal(navigated.activeLine, "61");
  assert.ok(navigated.scrolls[0] > 0);
  // The highlight and line-number layers follow the editor's scroll.
  assert.deepEqual(navigated.scrolls.slice(1), [
    navigated.scrolls[0],
    navigated.scrolls[0],
  ]);
  assert.equal(navigated.value, code);
  assert.equal(navigated.inputEvents, 0);
  // Moving the caret is no edit: no code packet goes out.
  assert.equal(await codePacketCount(page), packets);

  // A result from code the editor has moved on from does not move it.
  const changed = `// edited\n${code}`;
  await replaceCode(page, changed);
  const beforeStale = await editorState(page);
  // The first row's button, with the drawer scrolled to its top: the status
  // starts under every row, and the row's own output runs past the drawer.
  await page.evaluate(() => {
    document.querySelector("#results-body").scrollTop = 0;
    // What happens to the live region, one entry per task: it moves empty,
    // and its text arrives in a later task, or a screen reader may read it as
    // a new region and stay silent.
    const status = document.querySelector(
      "[data-diagnostic-navigation-status]",
    );
    window.statusChanges = [];
    new MutationObserver((records) => {
      const changes = [];
      for (const record of records) {
        if ([...record.addedNodes].includes(status)) changes.push("moved");
        else if (record.target !== status) continue;
        else if (record.addedNodes.length) changes.push("said");
        else if (record.removedNodes.length) changes.push("cleared");
      }
      if (changes.length) window.statusChanges.push(changes.join("+"));
    }).observe(document.querySelector("#results-content"), {
      childList: true,
      subtree: true,
    });
  });
  await button.click();
  await waitForText(
    page,
    "[data-diagnostic-navigation-status]",
    "Code or language has changed. Run tests again to navigate to this location.",
  );
  assert.deepEqual(await page.evaluate(() => window.statusChanges), [
    "moved",
    "said",
  ]);
  // Said above the pressed output, beside its button, both in view, with
  // the page where it was.
  assert.deepEqual(
    await page.evaluate(() => {
      const drawer = document.querySelector("#results-body");
      const status = document.querySelector(
        "[data-diagnostic-navigation-status]",
      );
      const pressed = document.querySelector("[data-diagnostic-line]");
      const within = (node) => {
        const box = node.getBoundingClientRect();
        const top = drawer.getBoundingClientRect().top + drawer.clientTop;
        return box.top >= top && box.bottom <= top + drawer.clientHeight;
      };
      return {
        abovePressed: status.nextElementSibling === pressed.closest("pre"),
        statusShown: within(status),
        pressedShown: within(pressed),
        pageTop: document.scrollingElement.scrollTop,
      };
    }),
    {
      abovePressed: true,
      statusShown: true,
      pressedShown: true,
      pageTop: 0,
    },
  );
  const afterStale = await editorState(page);
  assert.equal(afterStale.value, changed);
  const packetsAfterEdit = await codePacketCount(page);
  assert.equal(afterStale.start, beforeStale.start);
  assert.equal(afterStale.end, beforeStale.end);

  // Pressed again in another row, the status already says it: it is
  // emptied before it moves, so the same words are announced again. The
  // drawer is scrolled so that row's button sits at its top edge: the
  // status, moved above the output, starts out of view, and the drawer
  // scrolls up to it with the button still in view. The press is the
  // element's own click, so no scroll of the test's makes room for it.
  await page.evaluate(() => {
    window.statusChanges = [];
    const drawer = document.querySelector("#results-body");
    const button = document.querySelectorAll("[data-diagnostic-line]")[1];
    drawer.scrollTop +=
      button.getBoundingClientRect().top - drawer.getBoundingClientRect().top;
  });
  await pressStale(page, 1);
  assert.deepEqual(await page.evaluate(() => window.statusChanges), [
    "cleared+moved",
    "said",
  ]);
  assert.deepEqual(await shownAfterPress(page, 1), {
    status: true,
    pressed: true,
  });

  // A drawer too short for both, as a location deep in a long compiler
  // output leaves it: the drawer scrolls up only as far as keeps the
  // pressed button in view.
  await page.evaluate(() => {
    const drawer = document.querySelector("#results-body");
    drawer.style.maxHeight = "40px";
    const button = document.querySelectorAll("[data-diagnostic-line]")[2];
    drawer.scrollTop +=
      button.getBoundingClientRect().top - drawer.getBoundingClientRect().top;
  });
  await pressStale(page, 2);
  assert.deepEqual(await shownAfterPress(page, 2), {
    status: false,
    pressed: true,
  });
  // The stale presses publish nothing either.
  assert.equal(await codePacketCount(page), packetsAfterEdit);
  assert.deepEqual(errors, []);
});

it("results rebuilt before a stale press speaks are not scrolled by it", async (t) => {
  const { page, errors } = await interviewPage(t, "javascript");
  const code =
    'function canSpellFromTiles(message, tiles) {\n  if (message.length % 2) throw new Error("odd");\n  return true;\n}';
  await replaceCode(page, code);
  await page.click("#run-tests");
  await page.waitForFunction(
    () => document.querySelectorAll("[data-diagnostic-line]").length > 0,
  );
  await replaceCode(page, `// edited\n${code}`);
  // The press and the filter that rebuilds the results share a task, so the
  // status the press moved is detached before its text is due: it says
  // nothing, and the new results stay where the rebuild left them.
  const scrolled = await page.evaluate(async () => {
    const drawer = document.querySelector("#results-body");
    drawer.style.maxHeight = "120px";
    drawer.scrollTop = drawer.scrollHeight;
    document.querySelector("[data-diagnostic-line]").click();
    document.querySelector("#hide-passed-tests").click();
    const rebuilt = drawer.scrollTop;
    // One task: the status's own timer was queued first, so it has run.
    await new Promise((settled) => setTimeout(settled));
    return { rebuilt, after: drawer.scrollTop };
  });
  assert.equal(scrolled.after, scrolled.rebuilt);
  assert.deepEqual(errors, []);
});

it("a stale press whose edit is undone before it speaks still speaks", async (t) => {
  const { page, errors } = await interviewPage(t, "javascript");
  const code =
    'function canSpellFromTiles(message, tiles) {\n  throw new Error("bad");\n}';
  await replaceCode(page, code);
  await page.click("#run-tests");
  await waitForLocations(page, CASES);
  await replaceCode(page, `// edited\n${code}`);
  // The press found the code changed and moved nothing; undoing the edit
  // before its message is due takes back no press, so it still says so.
  const said = await page.evaluate(async (code) => {
    const editor = document.querySelector("#editor");
    document.querySelector("[data-diagnostic-line]").click();
    editor.value = code;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    // One task: the status's own timer was queued first, so it has run.
    await new Promise((settled) => setTimeout(settled));
    return document.querySelector("[data-diagnostic-navigation-status]")
      .textContent;
  }, code);
  assert.equal(
    said,
    "Code or language has changed. Run tests again to navigate to this location.",
  );
  assert.deepEqual(errors, []);
});

it("a stale press answered by a fresh one before it speaks stays silent", async (t) => {
  const { page, errors } = await interviewPage(t, "javascript");
  const code =
    'function canSpellFromTiles(message, tiles) {\n  throw new Error("bad");\n}';
  await replaceCode(page, code);
  await page.click("#run-tests");
  await waitForLocations(page, CASES);
  await replaceCode(page, `// edited\n${code}`);
  // A stale press, the edit undone and the press repeated, all in one task:
  // the second press navigates, so the first one's message, due a task
  // later, no longer applies.
  const said = await page.evaluate(async (code) => {
    const button = document.querySelector("[data-diagnostic-line]");
    const editor = document.querySelector("#editor");
    button.click();
    editor.value = code;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    button.click();
    // One task: the status's own timer was queued first, so it has run.
    await new Promise((settled) => setTimeout(settled));
    return document.querySelector("[data-diagnostic-navigation-status]")
      .textContent;
  }, code);
  assert.equal(said, "");
  assert.deepEqual(errors, []);
});

it("a thrown message that only reads like a location stays text", async (t) => {
  const { page, errors } = await interviewPage(t, "javascript");
  // A thrown string has no stack, so the runner names no line. Line 99 is
  // not one of the code's three; line 2 is, so only a page that took the
  // line from the text would make that one a button.
  for (const message of ["bad (line 99)", "bad (line 2)"]) {
    await replaceCode(
      page,
      `function canSpellFromTiles(message, tiles) {\n  throw "${message}";\n}`,
    );
    await page.click("#run-tests");
    await waitForResults(page, message);
    assert.equal(await page.locator("[data-diagnostic-line]").count(), 0);
  }
  assert.deepEqual(errors, []);
});

it("a JavaScript setup error navigates to its line", async (t) => {
  const { page, errors } = await interviewPage(t, "javascript");
  const code =
    "function canSpellFromTiles(message, tiles) {\n  return true;\n}\nundefinedName;";
  await replaceCode(page, code);
  await page.click("#run-tests");
  await waitForLocations(page, 1);
  assert.match(
    await resultsText(page),
    /ReferenceError: undefinedName is not defined \(line 4\)/,
  );
  await page
    .getByRole("button", { name: "line 4, go to editor line 4" })
    .click();
  const navigated = await editorState(page);
  assert.equal(navigated.start, lineStart(code, 4));
  assert.equal(navigated.focused, true);
  assert.deepEqual(errors, []);
});

it(
  "a Python error navigates to the driver's line in a case and in setup",
  {
    // Pyodide comes from scripts/fetch-vendor.sh, which the gate runs first.
    skip: existsSync(webFile("vendor/pyodide/pyodide.asm.wasm"))
      ? false
      : "Pyodide is not vendored",
  },
  async (t) => {
    const { page, errors } = await interviewPage(t, "python");
    const code = [
      "class Solution:",
      "    def canSpellFromTiles(self, message, tiles):",
      "        return helper()",
      "",
      "def helper():",
      '    raise ValueError("bad (line 99)")',
    ].join("\n");
    await replaceCode(page, code);
    await page.click("#run-tests");
    // The first run starts the Python runtime, which takes its own time.
    await waitForResults(page, "(line 6, in helper)", 120_000);
    assert.match(
      await resultsText(page),
      /ValueError: bad \(line 99\) \(line 6, in helper\)/,
    );
    assert.equal(
      await page.locator('[data-diagnostic-line="6"]').count(),
      CASES,
    );
    assert.equal(await page.locator("[data-diagnostic-line]").count(), CASES);
    await page.locator("[data-diagnostic-line]").first().click();
    assert.equal((await editorState(page)).start, lineStart(code, 6));

    const broken =
      "class Solution:\n    def canSpellFromTiles(self, message, tiles)\n        return True";
    await replaceCode(page, broken);
    await page.click("#run-tests");
    await waitForLocations(page, 1);
    assert.match(await resultsText(page), /SyntaxError: .* \(line 2\)/);
    await page.locator('[data-diagnostic-line="2"]').click();
    assert.equal((await editorState(page)).start, lineStart(broken, 2));

    // A Python result from code the editor has moved on from moves nothing.
    await replaceCode(page, `# edited\n${broken}`);
    const beforeStale = await editorState(page);
    await page.locator('[data-diagnostic-line="2"]').click();
    await waitForText(
      page,
      "[data-diagnostic-navigation-status]",
      "Code or language has changed. Run tests again to navigate to this location.",
    );
    const afterStale = await editorState(page);
    assert.equal(afterStale.start, beforeStale.start);
    assert.equal(afterStale.value, `# edited\n${broken}`);
    assert.deepEqual(errors, []);
  },
);
