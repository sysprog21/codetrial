// Run with: node --test tests/browser/format-shortcut.test.js
//
// The Format JS button and Shift+Alt+F in a real interview page. What the
// formatter writes is pinned in editor-format.test.js; what can break here is
// the wiring: the button and the chord reaching the formatter in JavaScript
// and no other language, the result landing as one edit that undo takes back
// with the overlay and the gutter in step, and a refusal leaving everything as
// it was.

import { before } from "node:test";
import assert from "node:assert/strict";

import { createJavaScriptFormatter } from "../../web/format.js";
import {
  COMPILED_RUNTIME_CONFIG,
  PYTHON_MESSY,
  PYTHON_TIDY,
} from "./source.js";
import {
  browserSuite,
  fakeRoom,
  it,
  joinRoom,
  mediaBrowser,
  openPage,
  gotoInterview,
} from "./suite.js";

const PROBLEM = "chargeback-pair-match";
// A working answer to the problem, written with no formatting at all.
const MESSY =
  "function matchDisputedCharge(nums,target){const seen=new Map();for(let i=0;i<nums.length;i++){const want=target-nums[i];if(seen.has(want))return [seen.get(want),i];seen.set(nums[i],i)}return []}\n";
const CHORD = "Shift+Alt+F";
const FIND = process.platform === "darwin" ? "Meta+F" : "Control+F";

let tidy = "";

browserSuite({ runtimeConfig: COMPILED_RUNTIME_CONFIG });

before(async () => {
  tidy = (await createJavaScriptFormatter()(MESSY, 0, "    ")).value;
});

/// The interview page with the editor reachable, on the JavaScript tab unless
/// told otherwise. Waits on the placeholder bindEvents sets, because the
/// textarea looks ready before any listener exists.
///
/// A window listener records whether the last F keydown had its default
/// taken; it runs after the editor's own, so it sees the answer. Requests for
/// the vendored formatter are counted, to show it loads only when asked for.
async function interviewPage(t, { prepare, params = {} } = {}) {
  const page = await openPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const formatterRequests = [];
  const ruffRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/vendor/prettier"))
      formatterRequests.push(request.url());
    if (request.url().includes("/vendor/ruff-wasm"))
      ruffRequests.push(request.url());
  });
  await prepare?.(page);
  await openEditor(page, params);
  await page.locator("#language-select").selectOption("javascript");
  return { page, errors, formatterRequests, ruffRequests };
}

/// Loads the interview page and clears the way to its editor.
async function openEditor(page, params = {}) {
  await gotoInterview(
    page,
    `${new URLSearchParams({ problem: PROBLEM, ...params })}`,
  );
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await page.evaluate(() => {
    document.querySelector("#audio-check").hidden = true;
    window.addEventListener("keydown", (event) => {
      if (event.code === "KeyF")
        globalThis.fDefaultPrevented = event.defaultPrevented;
    });
  });
}

const formatButton = (page) =>
  page.getByRole("button", { name: "Format JS", exact: true });
const pythonFormatButton = (page) =>
  page.getByRole("button", { name: "Format Python", exact: true });

/// Replaces the buffer and places the caret. One input event rather than
/// typing, so auto-indent and bracket pairing have no say in the fixture.
const setBuffer = (page, value, start = 0, end = start) =>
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
const status = (page) => page.locator("#editor-format-status");
const fDefaultPrevented = (page) =>
  page.evaluate(() => globalThis.fDefaultPrevented);

/// Waits until the status line announces the formatter's answer.
const statusShown = (page) =>
  page.waitForFunction(
    () => document.querySelector("#editor-format-status").textContent !== "",
  );

/// Waits until the newest format has answered, then one frame more for the
/// status line, so an absence can be asserted without a fixed sleep.
async function formatSettled(page) {
  await page.waitForFunction(
    () => !document.querySelector("#editor-format").classList.contains("busy"),
  );
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

/// Waits until a held Prettier load has answered and the format waiting on it
/// is handled, then one frame more. After a tab switch the button is no longer
/// busy, so formatSettled returns too early. Importing the same modules settles
/// with the formatter's own import, and what follows runs in microtasks, which
/// drain before the frame.
async function prettierSettled(page) {
  await page.evaluate(async () => {
    await Promise.all(
      [
        "/vendor/prettier/standalone.mjs",
        "/vendor/prettier-plugins/estree.mjs",
        "/vendor/prettier-plugins/acorn.mjs",
      ].map((path) => import(new URL(path, location.href).href)),
    );
    await new Promise(requestAnimationFrame);
  });
}

/// Waits until a held Ruff load has answered and the format waiting on it is
/// handled, then one frame more: holdPythonFormatter records when Ruff's
/// WebAssembly is instantiated, and the rest runs in microtasks.
async function ruffSettled(page) {
  await page.evaluate(async () => {
    await globalThis.ruffInstantiated;
    await new Promise(requestAnimationFrame);
  });
}

/// Presses the chord and waits for the formatter's answer, which arrives
/// asynchronously and is always announced in the status line.
async function formatNow(page) {
  await page.keyboard.press(CHORD);
  await statusShown(page);
}

/// The overlay and the gutter, once the next frame has painted them. The
/// overlay carries one more newline after a trailing one, which highlight.js
/// adds so the last row does not collapse.
async function assertPainted(page, code, message) {
  await page.waitForFunction(
    (overlay) =>
      document.querySelector("#editor-highlight code").textContent === overlay,
    code.endsWith("\n") ? `${code}\n` : code,
  );
  assert.equal(
    await page.locator("#editor-lines").textContent(),
    code
      .split("\n")
      .map((_, index) => index + 1)
      .join("\n"),
    `${message}: line numbers`,
  );
}

it("Format is available for JavaScript and Python only", async (t) => {
  const { page, errors, formatterRequests, ruffRequests } =
    await interviewPage(t);
  // Formatting is named only on JavaScript; the others work on every tab.
  assert.equal(
    await page.locator("#editor").getAttribute("aria-keyshortcuts"),
    `Alt+/ ${FIND} Shift+Alt+F`,
  );
  assert.match(await formatButton(page).getAttribute("title"), /in the editor/);
  await page.locator("#language-select").selectOption("python");
  assert.equal(await pythonFormatButton(page).isDisabled(), false);
  assert.equal(
    await page.locator("#editor").getAttribute("aria-keyshortcuts"),
    `Alt+/ ${FIND}`,
  );
  for (const language of ["c", "cpp", "java"]) {
    await page.locator("#language-select").selectOption(language);
    assert.equal(await formatButton(page).isDisabled(), true, language);
  }
  await page.locator("#language-select").selectOption("javascript");
  assert.equal(await formatButton(page).isDisabled(), false);
  // Nothing is downloaded until a candidate formats.
  assert.deepEqual(formatterRequests, []);
  assert.deepEqual(ruffRequests, []);
  const caret = MESSY.indexOf("new Map") + 2;
  await setBuffer(page, MESSY, caret);
  await formatButton(page).click();
  await statusShown(page);
  assert.equal(await buffer(page), tidy);
  await assertPainted(page, tidy, "formatted");
  assert.match(await status(page).textContent(), /^Formatted the code\./);
  // The editor has the focus back, with the caret where the formatter put
  // it, so typing goes on in the code.
  assert.equal(await page.evaluate(() => document.activeElement?.id), "editor");
  const [start] = await selection(page);
  assert.equal(tidy.slice(start - 2, start + 5), "new Map");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), MESSY);
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  assert.equal(await buffer(page), tidy);
  assert.deepEqual(errors, []);
});

it("Shift+Alt+F formats JavaScript as one edit undo takes back, with the overlay and gutter in step", async (t) => {
  const { page, errors } = await interviewPage(t);
  // Inside a token, where the caret has one place to go; at a boundary
  // between two, Prettier may keep it with either.
  const caret = MESSY.indexOf("new Map") + 2;
  await setBuffer(page, MESSY, caret);
  await formatNow(page);
  assert.equal(await fDefaultPrevented(page), true);
  assert.equal(await buffer(page), tidy);
  const [start, end] = await selection(page);
  assert.equal(start, end);
  assert.equal(tidy.slice(start - 2, start + 5), "new Map");
  assert.match(await status(page).textContent(), /^Formatted the code\./);
  assert.equal(await status(page).isVisible(), true);
  await assertPainted(page, tidy, "formatted");
  // Repeated, so a second round trip is not a different path from the first.
  for (let round = 0; round < 3; round += 1) {
    await page.keyboard.press("ControlOrMeta+Z");
    assert.equal(await buffer(page), MESSY, `undo ${round}`);
    await assertPainted(page, MESSY, `undo ${round}`);
    await page.keyboard.press("ControlOrMeta+Shift+Z");
    assert.equal(await buffer(page), tidy, `redo ${round}`);
    await assertPainted(page, tidy, `redo ${round}`);
  }
  // Formatting what is already formatted is no edit at all.
  await page.keyboard.press("ControlOrMeta+Z");
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await formatNow(page);
  assert.equal(
    await status(page).textContent(),
    "The code is already formatted.",
  );
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), MESSY);
  assert.deepEqual(errors, []);
});

it("Python, C, C++ and Java keep the chord", async (t) => {
  const { page, errors, formatterRequests, ruffRequests } =
    await interviewPage(t);
  for (const language of ["python", "c", "cpp", "java"]) {
    await page.locator("#language-select").selectOption(language);
    await setBuffer(page, "x  =  1\n");
    await page.keyboard.press(CHORD);
    assert.equal(await fDefaultPrevented(page), false, language);
    assert.equal(await buffer(page), "x  =  1\n", language);
    assert.equal(
      await page.locator("#editor-format").isDisabled(),
      language !== "python",
      language,
    );
    assert.equal(
      await page.locator("#editor").getAttribute("aria-keyshortcuts"),
      `Alt+/ ${FIND}`,
      language,
    );
  }
  assert.deepEqual(formatterRequests, []);
  assert.deepEqual(ruffRequests, []);
  assert.deepEqual(errors, []);
});

it("code that does not parse is left as it was, selection and history included", async (t) => {
  const { page, errors } = await interviewPage(t);
  const earlier = await buffer(page);
  const broken = "function f(a,b){return a+\n";
  await setBuffer(page, broken, 3, 9);
  await formatNow(page);
  assert.equal(
    await status(page).textContent(),
    "Formatting failed: Unexpected token at line 2, column 1. The code was not changed.",
  );
  assert.equal(await status(page).isVisible(), true);
  // Between the button and the code, where it is seen without scrolling.
  const [note, code] = await Promise.all([
    status(page).boundingBox(),
    page.locator(".editor-stack").boundingBox(),
  ]);
  assert.ok(note.y + note.height <= code.y + 1, JSON.stringify({ note, code }));
  assert.equal(await buffer(page), broken);
  assert.deepEqual(await selection(page), [3, 9]);
  // The editor is still the candidate's: typing goes on, and the note stays
  // so the editor does not move under the caret.
  const message = await status(page).textContent();
  await page.keyboard.press("End");
  await page.keyboard.type("b");
  assert.equal(await status(page).textContent(), message);
  // No history entry was added: two undos reach the buffer before the fixture.
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), broken);
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), earlier);
  assert.deepEqual(errors, []);
});

it("a formatter that cannot load changes nothing, and the next press loads it", async (t) => {
  let online = false;
  let aborted = 0;
  const ctx = await interviewPage(t, {
    // A regular expression, not a glob: a retry asks for the module under a
    // query string, which a `**/standalone.mjs` glob does not match.
    prepare: (page) =>
      page.route(/\/vendor\/prettier\/standalone\.mjs(\?.*)?$/, (route) => {
        if (online) return route.continue();
        aborted += 1;
        return route.abort();
      }),
  });
  const { page, errors } = ctx;
  t.after(() => page.close());
  await setBuffer(page, MESSY);
  await formatNow(page);
  assert.equal(
    await status(page).textContent(),
    "Formatting failed: The formatter could not be loaded. The code was not changed.",
  );
  assert.equal(await buffer(page), MESSY);
  // The retry fails too, under a fresh URL, so the route really sees it.
  await formatNow(page);
  assert.equal(aborted, 2);
  assert.equal(await buffer(page), MESSY);
  online = true;
  await formatNow(page);
  assert.match(await status(page).textContent(), /^Formatted the code\./);
  assert.equal(await buffer(page), tidy);
  assert.deepEqual(errors, []);
});

/// Holds the first formatter module until `release` is called, so a test can
/// act while the formatter is still loading.
function holdFormatter(glob = "**/vendor/prettier/standalone.mjs") {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  return {
    release,
    prepare: (page) =>
      page.route(glob, async (route) => {
        await held;
        await route.continue();
      }),
  };
}

function holdPythonFormatter() {
  const hold = holdFormatter("**/vendor/ruff-wasm/ruff_wasm_bg.wasm");
  return {
    release: hold.release,
    prepare: async (page) => {
      await page.addInitScript(() => {
        // Rejected when Ruff fails to instantiate, so ruffSettled throws that
        // error rather than waiting for the file's timeout.
        let instantiated;
        let failed;
        globalThis.ruffInstantiated = new Promise((resolve, reject) => {
          instantiated = resolve;
          failed = reject;
        });
        // The page instantiates other WebAssembly too; Ruff's glue streams
        // its own from the response it fetched.
        const original = WebAssembly.instantiateStreaming;
        WebAssembly.instantiateStreaming = async (source, imports) => {
          const response = await source;
          const result = original.call(WebAssembly, response, imports);
          if (response.url.endsWith("/ruff_wasm_bg.wasm"))
            result.then(instantiated, failed);
          return result;
        };
      });
      await hold.prepare(page);
    },
  };
}

/// On the Python tab, writes `code` and presses Format Python, returning once
/// the held Ruff download has been asked for.
async function startHeldPythonFormat(page, code, caret = 0) {
  await page.locator("#language-select").selectOption("python");
  await setBuffer(page, code, caret);
  const requested = page.waitForRequest(
    "**/vendor/ruff-wasm/ruff_wasm_bg.wasm",
  );
  await pythonFormatButton(page).click();
  await requested;
}

const isBusy = (page) =>
  formatButton(page).evaluate((node) => node.classList.contains("busy"));

it("a delayed format keeps the Tab exit armed after Escape", async (t) => {
  const hold = holdFormatter();
  t.after(hold.release);
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, MESSY.length);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  await page.keyboard.press("Escape");
  hold.release();
  await statusShown(page);
  assert.equal(await buffer(page), tidy);
  assert.equal(
    await page
      .locator("#editor")
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await page.keyboard.press("Tab");
  assert.equal(await buffer(page), tidy);
  assert.equal(
    await page
      .locator("#editor")
      .evaluate((node) => node === document.activeElement),
    false,
  );
  assert.deepEqual(errors, []);
});

it("the button shows its press, and keeps that look until the formatter answers", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  // Read where the toolbar's eased colors settle.
  const border = () =>
    formatButton(page).evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((a) => a.finished));
      return getComputedStyle(node).borderColor;
    });
  await setBuffer(page, MESSY);
  const idle = await border();
  const box = await formatButton(page).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressed = await border();
  assert.notEqual(pressed, idle, "pressed");
  await page.mouse.up();
  // Prettier is still loading, and the button keeps the pressed look.
  await page.mouse.move(0, 0);
  assert.equal(await border(), pressed, "working");
  hold.release();
  await statusShown(page);
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await border(), idle, "answered");
  assert.equal(await buffer(page), tidy);
  await page.locator("#editor").focus();
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), MESSY);
  assert.deepEqual(errors, []);
});

it("an edit made while the formatter loads is kept, and the result dropped", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, MESSY.length);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  await page.keyboard.type("//x");
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), `${MESSY}//x`);
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("an edit undone while the formatter loads still drops the result and keeps its redo", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, MESSY.length);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  // Typed and taken back: the buffer and caret are as they were at the
  // press, but the candidate did edit, and the x waits on the redo stack.
  await page.keyboard.type("x");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), MESSY);
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), MESSY);
  assert.equal(await status(page).textContent(), "");
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  assert.equal(await buffer(page), `${MESSY}x`);
  assert.deepEqual(errors, []);
});

it("a tab switch while the formatter loads drops the result", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  await page.locator("#language-select").selectOption("python");
  const python = await buffer(page);
  hold.release();
  await prettierSettled(page);
  assert.equal(await buffer(page), python);
  await page.locator("#language-select").selectOption("javascript");
  assert.equal(await buffer(page), MESSY);
  assert.deepEqual(errors, []);
});

it("a second press while the formatter loads formats the newer buffer", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, MESSY.length);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await formatButton(page).click();
  await requested;
  // The candidate edits and asks again before the first answer is in. The
  // first result no longer fits the buffer; the second press is the one
  // that counts.
  await page.keyboard.type("let  after=1");
  await formatButton(page).click();
  hold.release();
  await formatSettled(page);
  const newer = (
    await createJavaScriptFormatter()(`${MESSY}let  after=1`, 0, "    ")
  ).value;
  assert.equal(await buffer(page), newer);
  assert.match(await status(page).textContent(), /^Formatted the code\./);
  assert.deepEqual(errors, []);
});

it("a caret moved while the formatter loads is where the caret lands", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, 0);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  // Moved without typing: the buffer is the same, the caret is not.
  const moved = MESSY.indexOf("seen.set") + 2;
  await page.evaluate(
    (at) => document.querySelector("#editor").setSelectionRange(at, at),
    moved,
  );
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), tidy);
  const [start, end] = await selection(page);
  assert.equal(start, end);
  assert.equal(tidy.slice(start - 2, start + 6), "seen.set");
  assert.deepEqual(errors, []);
});

it("an editor locked while the formatter loads keeps its code", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  // Locked the way the interview page locks it: Strict before readiness, a
  // refused selection and the behavioral round all set disabled.
  await page.evaluate(() => {
    document.querySelector("#editor").disabled = true;
  });
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), MESSY);
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("a composition begun while the formatter loads keeps its code", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY, MESSY.length);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  // An input method has opened its candidate window but changed nothing yet.
  await page.evaluate(() =>
    document
      .querySelector("#editor")
      .dispatchEvent(new CompositionEvent("compositionstart")),
  );
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), MESSY);
  assert.deepEqual(errors, []);
});

it("a repeated keydown after the formatter answered does not format again", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  await formatNow(page);
  const formatted = await status(page).textContent();
  assert.match(formatted, /^Formatted the code\./);
  // The key still held: another format would announce that the code is
  // already formatted, replacing the message.
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: "F",
      code: "KeyF",
      shiftKey: true,
      altKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.querySelector("#editor").dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(prevented, true);
  await formatSettled(page);
  assert.equal(await status(page).textContent(), formatted);
  assert.deepEqual(errors, []);
});

it("a round trip to another tab while the formatter loads drops the result", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await setBuffer(page, MESSY);
  const requested = page.waitForRequest("**/vendor/prettier/standalone.mjs");
  await page.keyboard.press(CHORD);
  await requested;
  // Back on the same tab, with the same buffer and caret it left with.
  await page.locator("#language-select").selectOption("python");
  await page.locator("#language-select").selectOption("javascript");
  hold.release();
  await prettierSettled(page);
  assert.equal(await buffer(page), MESSY);
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("the undo hint does not outlive the edit that makes it untrue", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  await formatNow(page);
  assert.match(await status(page).textContent(), /undoes this/);
  const top = (await page.locator(".editor-stack").boundingBox()).y;
  await page.keyboard.type("x");
  // One undo now takes back the x, not the format.
  assert.doesNotMatch(await status(page).textContent(), /undoes this/);
  // And the editor did not move under the caret.
  assert.equal((await page.locator(".editor-stack").boundingBox()).y, top);
  assert.deepEqual(errors, []);
});

it("Restore clears what Format JS said", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  await formatNow(page);
  await page.locator("#editor-restore-starter").click();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await status(page).textContent(), "");
  // A failure survives typing, so Restore is what takes it away: its line
  // and column belong to code that is no longer there.
  await setBuffer(page, "function f(a,b){return a+\n");
  await formatNow(page);
  assert.match(await status(page).textContent(), /^Formatting failed/);
  await page.locator("#editor-restore-starter").click();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("a result is not announced over a buffer that changed before the frame", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  // The edit lands after the result was applied and before the frame that
  // writes the status. The button is also not busy before the chord, when a
  // repaint can still be due, so the formatted text is what marks the moment.
  await page.evaluate((formatted) => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      frame((time) => {
        const editor = document.querySelector("#editor");
        if (editor.value === formatted) editor.value += "// later";
        callback(time);
      });
  }, tidy);
  await page.keyboard.press(CHORD);
  await page.waitForFunction(() =>
    document.querySelector("#editor").value.endsWith("// later"),
  );
  // Absence proof: outwait any later frame that could still write the
  // status over the changed buffer.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("a result is not announced over an editor locked before the frame", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  // The lock lands after the result was applied and before the frame that
  // writes the status, as the behavioral round or the end of coding can.
  await page.evaluate((formatted) => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      frame((time) => {
        const editor = document.querySelector("#editor");
        if (editor.value === formatted) editor.disabled = true;
        callback(time);
      });
  }, tidy);
  await page.keyboard.press(CHORD);
  await page.waitForFunction(() => document.querySelector("#editor").disabled);
  assert.equal(await buffer(page), tidy);
  // Absence proof: outwait any later frame that could still write the
  // status over the locked editor.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("a Format button that turns off hands the focus on", async (t) => {
  const { page, errors } = await interviewPage(t);
  await formatButton(page).focus();
  // The tab changes without the select taking the focus itself.
  await page.evaluate(() => {
    const select = document.querySelector("#language-select");
    select.value = "c";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.equal(await formatButton(page).isDisabled(), true);
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "language-select",
  );
  assert.deepEqual(errors, []);
});

it("a held chord formats once", async (t) => {
  const { page, errors } = await interviewPage(t);
  await setBuffer(page, MESSY);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Alt");
  await page.keyboard.down("F");
  // A second down with no up between is how Playwright sends a repeat.
  await page.keyboard.down("F");
  assert.equal(await fDefaultPrevented(page), true);
  await page.keyboard.up("F");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  await statusShown(page);
  assert.equal(await buffer(page), tidy);
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), MESSY);
  assert.deepEqual(errors, []);
});

// Option+Shift+F on a Mac arrives as a composed letter, U+00CF. Taken in
// JavaScript, typed as ever anywhere else.
it("the Mac spelling of the chord is the chord", async (t) => {
  const { page, errors } = await interviewPage(t);
  for (const [language, taken] of [
    ["javascript", true],
    ["python", false],
  ]) {
    await page.locator("#language-select").selectOption(language);
    await setBuffer(page, "x");
    const prevented = await page.evaluate(() => {
      const event = new KeyboardEvent("keydown", {
        key: "Ï",
        code: "KeyF",
        shiftKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.querySelector("#editor").dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(prevented, taken, language);
  }
  assert.deepEqual(errors, []);
});

it("typing, Ctrl+/ and the other Alt chords are untouched", async (t) => {
  const { page, errors, formatterRequests } = await interviewPage(t);
  await setBuffer(page, "x", 1);
  await page.keyboard.type("fF");
  assert.equal(await buffer(page), "xfF");
  await page.keyboard.press("Alt+F");
  assert.equal(await fDefaultPrevented(page), false);
  await page.keyboard.press("Control+Shift+F");
  assert.equal(await fDefaultPrevented(page), false);
  assert.equal(await buffer(page), "xfF");
  await page.keyboard.press("Control+/");
  assert.equal(await buffer(page), "// xfF");
  assert.deepEqual(formatterRequests, []);
  assert.deepEqual(errors, []);
});

it("Run tests runs the formatted buffer", async (t) => {
  const ctx = await interviewPage(t, {
    // The runner builds its Worker from a Blob whose first part is the code,
    // after the console capture when the code opens with no directive.
    prepare: (page) =>
      page.addInitScript(() => {
        const NativeBlob = Blob;
        globalThis.__workerSources = [];
        globalThis.Blob = class extends NativeBlob {
          constructor(parts, options) {
            super(parts, options);
            if (typeof parts?.[0] === "string")
              globalThis.__workerSources.push(parts[0]);
          }
        };
      }),
  });
  const { page, errors } = ctx;
  t.after(() => page.close());
  await setBuffer(page, MESSY);
  await formatNow(page);
  assert.equal(await buffer(page), tidy);
  await page.click("#run-tests");
  await page.waitForFunction(
    (tidy) => globalThis.__workerSources.some((s) => s.endsWith(tidy)),
    tidy,
  );
  assert.equal(
    await page.evaluate(
      (messy) => globalThis.__workerSources.some((s) => s.endsWith(messy)),
      MESSY,
    ),
    false,
  );
  assert.deepEqual(errors, []);
});

// The interviewer reads the editor through code_update, so the formatted
// buffer has to reach it the way a typed one does.
it("the formatted buffer reaches the interviewer like any edit", async (t) => {
  const page = await (await mediaBrowser(t)).newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fakeRoom(page);
  await gotoInterview(page, `problem=${PROBLEM}`);
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await joinRoom(page);
  await page.locator("#language-select").selectOption("javascript");
  await setBuffer(page, MESSY);
  await formatNow(page);
  await page.waitForFunction(
    (tidy) =>
      (window.__published || []).some(
        (p) =>
          p.topic === "code_update" &&
          p.payload.language === "javascript" &&
          p.payload.code === tidy,
      ),
    tidy,
    { timeout: 5000 },
  );
  assert.deepEqual(errors, []);
});

it("Format Python applies one undoable edit and leaves failures untouched", async (t) => {
  const { page, errors, ruffRequests } = await interviewPage(t);
  await page.locator("#language-select").selectOption("python");
  const button = pythonFormatButton(page);
  assert.equal(await button.isDisabled(), false);
  assert.equal(await button.getAttribute("title"), "Format the Python code");
  assert.deepEqual(ruffRequests, []);
  await setBuffer(page, PYTHON_MESSY, 5, 9);
  await button.click();
  await statusShown(page);
  assert.equal(await buffer(page), PYTHON_TIDY);
  assert.deepEqual(await selection(page), [
    PYTHON_TIDY.length,
    PYTHON_TIDY.length,
  ]);
  assert.match(await status(page).textContent(), /^Formatted the code\./);
  assert.ok(ruffRequests.some((url) => url.endsWith("ruff_wasm_bg.wasm")));
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), PYTHON_MESSY);
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  assert.equal(await buffer(page), PYTHON_TIDY);

  const broken = "def f(:\n  pass\n";
  await setBuffer(page, broken, 3, 5);
  await button.click();
  await statusShown(page);
  assert.equal(await buffer(page), broken);
  assert.deepEqual(await selection(page), [3, 5]);
  assert.match(
    await status(page).textContent(),
    /^Formatting failed: Expected a parameter.*at line 1, column 7\. The code was not changed\.$/,
  );
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), PYTHON_TIDY);
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  assert.equal(await buffer(page), broken);
  assert.deepEqual(errors, []);
});

it("an edit undone while Ruff loads keeps its redo and drops the result", async (t) => {
  const hold = holdPythonFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  const original = "x  =  1\n";
  await startHeldPythonFormat(page, original, original.length);
  await page.keyboard.insertText("#x");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), original);
  hold.release();
  await formatSettled(page);
  assert.equal(await buffer(page), original);
  assert.equal(await status(page).textContent(), "");
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  assert.equal(await buffer(page), `${original}#x`);
  assert.deepEqual(errors, []);
});

it("a Python tab round trip while Ruff loads drops its result", async (t) => {
  const hold = holdPythonFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  const original = "x  =  1\n";
  await startHeldPythonFormat(page, original);
  await page.locator("#language-select").selectOption("javascript");
  await page.locator("#language-select").selectOption("python");
  hold.release();
  await ruffSettled(page);
  assert.equal(await buffer(page), original);
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

it("a Python format still loading does not keep Format JS busy", async (t) => {
  const hold = holdPythonFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  const python = "x  =  1\n";
  await startHeldPythonFormat(page, python);
  await page.locator("#language-select").selectOption("javascript");
  await setBuffer(page, MESSY);
  await formatButton(page).click();
  await statusShown(page);
  assert.equal(await buffer(page), tidy);
  assert.equal(await isBusy(page), false);
  hold.release();
  await ruffSettled(page);
  assert.equal(await buffer(page), tidy);
  // The late Ruff answer must not count down this tab's formats too, or the
  // next press would leave the button busy for good.
  await formatButton(page).click();
  await page.waitForFunction(
    () =>
      document.querySelector("#editor-format-status").textContent ===
      "The code is already formatted.",
  );
  assert.equal(await isBusy(page), false);
  await page.locator("#language-select").selectOption("python");
  assert.equal(await buffer(page), python);
  assert.deepEqual(errors, []);
});

// The status is written a frame after the result lands. A switch to the other
// formatting tab inside that frame, onto the same text (both tabs emptied),
// must drop it, since setLanguage has already cleared the status.
it("a switch to Python before the status frame drops the JavaScript status", async (t) => {
  const hold = holdFormatter();
  const { page, errors } = await interviewPage(t, { prepare: hold.prepare });
  await page.locator("#language-select").selectOption("python");
  await setBuffer(page, "");
  await page.locator("#language-select").selectOption("javascript");
  await setBuffer(page, "");
  await formatButton(page).click();
  // Frames wait in a queue from here, so the switch lands between the
  // result and the frame that would write its status.
  await page.evaluate(() => {
    globalThis.heldFrames = [];
    globalThis.realFrame = requestAnimationFrame;
    globalThis.requestAnimationFrame = (callback) =>
      globalThis.heldFrames.push(callback);
  });
  hold.release();
  await page.waitForFunction(
    () => !document.querySelector("#editor-format").classList.contains("busy"),
    null,
    { polling: 20 },
  );
  await page.evaluate(() => {
    const select = document.querySelector("#language-select");
    select.value = "python";
    select.dispatchEvent(new Event("change"));
    globalThis.requestAnimationFrame = globalThis.realFrame;
    for (const callback of globalThis.heldFrames.splice(0))
      callback(performance.now());
  });
  assert.equal(await buffer(page), "");
  assert.equal(await status(page).textContent(), "");
  assert.deepEqual(errors, []);
});

/// The leading whitespace of the line holding `text`.
const leadOf = (value, text) => {
  const at = value.indexOf(text);
  return value.slice(value.lastIndexOf("\n", at) + 1, at);
};

/// A Python solution at the starters' four spaces, and as Ruff writes it under
/// the lobby's two.
const FOUR_SPACE_SOLUTION = "class Solution:\n    def f(self):\n        pass\n";
const TWO_SPACE_SOLUTION = "class Solution:\n  def f(self):\n    pass\n";

/// On the Python tab, writes `code`, presses Format Python and waits for its
/// answer. Returns what the tab held first, the starter on a fresh page.
async function pythonFormatNow(page, code) {
  await page.locator("#language-select").selectOption("python");
  const starter = await buffer(page);
  await setBuffer(page, code);
  await pythonFormatButton(page).click();
  await statusShown(page);
  return starter;
}

/// Puts the caret just before `text` in the editor.
const caretBefore = (page, text) =>
  page.evaluate((text) => {
    const editor = document.querySelector("#editor");
    const at = editor.value.indexOf(text);
    editor.setSelectionRange(at, at);
  }, text);

// A Python starter indents by four, and under the lobby's two spaces the
// editor keeps stepping by the starter's four. Ruff writes two, so once its
// result lands the editor steps by two as well, until an undo takes the
// buffer back to the starter's four.
it("after Format Python under two spaces, Shift+Tab steps by two until undone", async (t) => {
  const { page, errors } = await interviewPage(t, {
    params: { editorIndent: "2" },
  });
  await pythonFormatNow(page, FOUR_SPACE_SOLUTION);
  assert.equal(await buffer(page), TWO_SPACE_SOLUTION);
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "  ");
  await page.keyboard.press("Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "    ");
  // Back past the format, the buffer is four-space again and so is a step.
  await page.keyboard.press("ControlOrMeta+Z");
  await page.keyboard.press("ControlOrMeta+Z");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), FOUR_SPACE_SOLUTION);
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "    ");
  assert.deepEqual(errors, []);
});

// Format JS marks its result the same way. Every JavaScript starter indents
// by two, so the lobby's tab is where the difference shows: Prettier writes
// tabs, after which a step is a tab too, until an undo takes the buffer back
// to the starter's two.
it("after Format JS under tabs, Tab steps by a tab until undone", async (t) => {
  const { page, errors } = await interviewPage(t, {
    params: { editorIndent: "tab" },
  });
  const two = "function f() {\n  return 1;\n}\n";
  await setBuffer(page, two);
  await formatButton(page).click();
  await statusShown(page);
  assert.equal(await buffer(page), "function f() {\n\treturn 1;\n}\n");
  await caretBefore(page, "}");
  await page.keyboard.press("Tab");
  assert.equal(leadOf(await buffer(page), "}"), "\t");
  // Back past the format, the buffer is two-space again and so is a step.
  await page.keyboard.press("ControlOrMeta+Z");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), two);
  await caretBefore(page, "}");
  await page.keyboard.press("Tab");
  assert.equal(leadOf(await buffer(page), "}"), "  ");
  assert.deepEqual(errors, []);
});

// Ruff maps no caret, so a caret moved during the load changes nothing, and a
// failed load is said once rather than retried without a press.
it("a failed Ruff load after the caret moved is announced, not retried", async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const glue = /\/vendor\/ruff-wasm\/ruff_wasm\.js(\?.*)?$/;
  let requests = 0;
  const ctx = await interviewPage(t, {
    prepare: (page) =>
      page.route(glue, async (route) => {
        requests += 1;
        await held;
        await route.abort();
      }),
  });
  const { page, errors } = ctx;
  await page.locator("#language-select").selectOption("python");
  await setBuffer(page, FOUR_SPACE_SOLUTION);
  const requested = page.waitForRequest(glue);
  await pythonFormatButton(page).click();
  await requested;
  await caretBefore(page, "pass");
  release();
  await statusShown(page);
  assert.equal(
    await status(page).textContent(),
    "Formatting failed: The formatter could not be loaded. The code was not changed.",
  );
  assert.equal(requests, 1);
  assert.equal(await buffer(page), FOUR_SPACE_SOLUTION);
  assert.deepEqual(errors, []);
});

// Restore on the starter changes no text, so only the dropped format tells the
// result apart from one the candidate still wants.
it("Restore on the starter while Ruff loads keeps the starter", async (t) => {
  const hold = holdPythonFormatter();
  const { page, errors } = await interviewPage(t, {
    prepare: hold.prepare,
    params: { editorIndent: "2" },
  });
  await page.locator("#language-select").selectOption("python");
  const starter = await buffer(page);
  await startHeldPythonFormat(page, starter);
  await page.locator("#editor-restore-starter").click();
  hold.release();
  await ruffSettled(page);
  assert.equal(await buffer(page), starter);
  assert.equal(await status(page).textContent(), "");
  await page.locator("#editor").focus();
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "    ");
  assert.deepEqual(errors, []);
});

// Restore writes the four-space starter back over Ruff's two, so a step is
// the starter's four again; undoing the Restore brings the two back.
it("Restore after Format Python steps by the starter's four until undone", async (t) => {
  const { page, errors } = await interviewPage(t, {
    params: { editorIndent: "2" },
  });
  const starter = await pythonFormatNow(page, FOUR_SPACE_SOLUTION);
  assert.equal(await buffer(page), TWO_SPACE_SOLUTION);
  await page.locator("#editor-restore-starter").click();
  assert.equal(await buffer(page), starter);
  assert.equal(leadOf(starter, "pass"), "        ");
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "    ");
  await page.keyboard.press("ControlOrMeta+Z");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await buffer(page), TWO_SPACE_SOLUTION);
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "  ");
  assert.deepEqual(errors, []);
});

// Pasting the starter back over Ruff's two is an ordinary edit, so the format
// is still the newest mark. Restore then finds the starter already there,
// and says so with the starter's width, as a Restore that wrote it would.
it("Restore on the starter pasted back after Format Python steps by four", async (t) => {
  const { page, errors } = await interviewPage(t, {
    params: { editorIndent: "2" },
  });
  const starter = await pythonFormatNow(page, FOUR_SPACE_SOLUTION);
  await setBuffer(page, starter);
  await page.locator("#editor-restore-starter").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#editor-restore-status").textContent ===
      "The code is already the starter code.",
  );
  await page.locator("#editor").focus();
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "    ");
  assert.deepEqual(errors, []);
});

// A buffer already at the lobby's two spaces leaves Ruff nothing to change,
// and that answer says as much about the width as a change would.
it("an already formatted two-space buffer steps by two", async (t) => {
  const { page, errors } = await interviewPage(t, {
    params: { editorIndent: "2" },
  });
  await pythonFormatNow(page, TWO_SPACE_SOLUTION);
  assert.equal(
    await status(page).textContent(),
    "The code is already formatted.",
  );
  await caretBefore(page, "pass");
  await page.keyboard.press("Shift+Tab");
  assert.equal(leadOf(await buffer(page), "pass"), "  ");
  assert.deepEqual(errors, []);
});
