import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  completionCandidates,
  isCompletionShortcut,
} from "../../web/editor-completion.js";
import {
  closeSetupCheck,
  COMPILED_RUNTIME_CONFIG,
  FAKE_SPEECH_CAPTURE,
  fakeLiveKit,
  launchChromium,
  settled,
  startStaticServer,
} from "./source.js";

const SOURCE =
  "candidate_total = 1\ncandidate_target = 2\ncandidate_total\ncandidate_t";
let browser, server, base;
before(async () => {
  browser = await launchChromium({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      FAKE_SPEECH_CAPTURE,
    ],
  });
  ({ server, base } = await startStaticServer({
    runtimeConfig: COMPILED_RUNTIME_CONFIG,
  }));
});
after(async () => {
  await browser?.close();
  if (server) await new Promise((r) => server.close(r));
});
async function pageFor(t, live = false, options = {}) {
  if (!browser) {
    t.skip("playwright chromium unavailable");
    return null;
  }
  const page = await browser.newPage(options);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  if (live) {
    await page.addInitScript(fakeLiveKit({ startupReady: true }));
    await page.route("**/vendor/livekit-client.js", (r) =>
      r.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.route("**/api/token", (r) =>
      r.fulfill({
        json: {
          serverUrl: "wss://fake.invalid",
          token: "token",
          durationMin: 10,
        },
      }),
    );
  }
  await page.goto(`${base}/interview.html?problem=chargeback-pair-match`);
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  if (live) {
    await page.getByRole("button", { name: "Play test tone" }).click();
    await page.getByRole("button", { name: "I heard it" }).click();
    await page.waitForFunction(
      () => !document.querySelector("#audio-check-join").disabled,
    );
    await page.click("#audio-check-join");
    await page.waitForFunction(() =>
      (window.__published || []).some((p) => p.topic === "code_update"),
    );
  } else await closeSetupCheck(page);
  return page;
}
// The list closes on every editor resize, and a ResizeObserver reports one at
// the next frame, so every test settles the layout before Alt+Slash: a resize
// or scroll the page or the test caused then lands before the list opens
// rather than close it right after.
async function open(page, source = SOURCE) {
  const editor = page.locator("#editor");
  await editor.fill(source);
  await editor.evaluate((e) =>
    e.setSelectionRange(e.value.length, e.value.length),
  );
  await settled(page);
  await editor.press("Alt+Slash");
  assert.equal(await page.locator("#editor-completions").isVisible(), true);
}
async function hidden(page) {
  assert.equal(await page.locator("#editor-completions").isHidden(), true);
  assert.equal(
    await page.locator("#editor").getAttribute("aria-activedescendant"),
    null,
  );
}

test("matches whole identifier-like words, excluding exact matches and numeric suffixes", () => {
  const value = "total tally total 12tab $target _target \u03b1total ta";
  assert.deepEqual(completionCandidates(value, value.length).names, ["tally"]);
  assert.equal(completionCandidates("total to", 7), null);
  assert.equal(completionCandidates("total to", 8, 7), null);
  assert.equal(completionCandidates("total total", 11), null);
  const unicode = "\u03b1total \u03b1t";
  assert.deepEqual(completionCandidates(unicode, unicode.length).names, [
    "\u03b1total",
  ]);
  assert.equal(
    isCompletionShortcut({ altKey: true, key: "\u00f7", code: "Slash" }),
    true,
  );
  assert.equal(
    isCompletionShortcut({ altKey: true, ctrlKey: true, key: "/" }),
    false,
  );
});

test("identifier continuation characters cannot introduce a completion suffix", () => {
  for (const prefix of ["1", "\u0301", "\u200c", "\u200d"]) {
    const source = `${prefix}target ta`;
    assert.equal(completionCandidates(source, source.length), null);
    const inside = `target ${prefix}ta`;
    assert.equal(completionCandidates(inside, inside.length), null);
  }
  for (const joiner of ["\u200c", "\u200d"]) {
    const source = `ta${joiner}rget ta${joiner}`;
    assert.deepEqual(completionCandidates(source, source.length).names, [
      `ta${joiner}rget`,
    ]);
  }
});

test("plain word completion includes comments, strings and keywords", () => {
  for (const source of ["# target\nta", '"target"\nta', "return re"]) {
    assert.deepEqual(completionCandidates(source, source.length).names, [
      source.startsWith("return") ? "return" : "target",
    ]);
  }
});

test("whole names end at the caret across UTF-16 character boundaries", () => {
  for (const prefix of ["ta", "\u{10400}ta"]) {
    const source = `${prefix}rget ${prefix}`;
    const start = source.lastIndexOf(prefix);
    for (let caret = start + 1; caret < source.length; caret++)
      assert.equal(completionCandidates(source, caret), null);
    assert.deepEqual(completionCandidates(source, source.length), {
      start,
      end: source.length,
      names: [`${prefix}rget`],
    });
  }
});

test("completion renders at most 50 matches and announces truncation", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  for (const count of [50, 51]) {
    const source =
      Array.from(
        { length: count },
        (_, i) => `target_${String(i).padStart(2, "0")}`,
      ).join("\n") + "\nta";
    await open(page, source);
    assert.equal(
      await page.locator("#editor-completions").getByRole("option").count(),
      50,
    );
    const message =
      count === 50
        ? "50 matching names."
        : "Showing first 50 of 51 matching names.";
    await page.waitForFunction(
      (text) =>
        document
          .querySelector("#editor-completion-status")
          .textContent.startsWith(text),
      message,
    );
    const editor = page.locator("#editor");
    await editor.press("ArrowUp");
    assert.equal(
      await page.locator('[role="option"][aria-selected="true"]').textContent(),
      "target_49",
    );
    await editor.press("Enter");
    assert.equal(await editor.inputValue(), source.slice(0, -2) + "target_49");
  }
});

test("ordinary typing leaves the inactive completion DOM untouched", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  await editor.fill("");
  await settled(page);
  await page.evaluate(() => {
    window.completionMutations = 0;
    const observer = new MutationObserver((records) => {
      window.completionMutations += records.length;
    });
    for (const selector of ["#editor-completions", "#editor-completion-status"])
      observer.observe(document.querySelector(selector), {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true,
      });
    observer.observe(document.querySelector("#editor"), {
      attributes: true,
      attributeFilter: ["aria-activedescendant"],
    });
  });
  await editor.press("x");
  await editor.press("Backspace");
  assert.equal(await page.evaluate(() => window.completionMutations), 0);
});

test("reopening completion clears the live region until the next frame", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  for (const source of [SOURCE, "fresh_name"]) {
    await editor.fill(source);
    await settled(page);
    await editor.press("Alt+Slash");
    await page.waitForFunction(
      () =>
        document.querySelector("#editor-completion-status").textContent !== "",
    );
    const message = await page
      .locator("#editor-completion-status")
      .textContent();
    assert.equal(
      await editor.evaluate((e) => {
        e.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "/",
            code: "Slash",
            altKey: true,
            bubbles: true,
          }),
        );
        return document.querySelector("#editor-completion-status").textContent;
      }),
      "",
    );
    await page.waitForFunction(
      (text) =>
        document.querySelector("#editor-completion-status").textContent ===
        text,
      message,
    );
  }
});

test("dismissal cancels pending completion announcements", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  for (const source of [SOURCE, "fresh_name"]) {
    for (const action of ["edit", "blur", "selection", "lock"]) {
      await editor.fill(source);
      await editor.evaluate((e, action) => {
        e.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "/",
            code: "Slash",
            altKey: true,
            bubbles: true,
          }),
        );
        if (action === "edit") {
          e.value += "x";
          e.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (action === "blur") {
          e.blur();
        } else if (action === "selection") {
          e.setSelectionRange(0, 0);
        } else {
          e.readOnly = true;
        }
      }, action);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      assert.equal(
        await page.locator("#editor-completion-status").textContent(),
        "",
      );
      await editor.evaluate((e) => {
        e.readOnly = false;
      });
    }
  }
});

test("clicking a completion preserves focus, trailing code and undo history", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  const source = SOURCE + " + 2";
  const completed = SOURCE + "otal + 2";
  await editor.evaluate((e) => {
    e.addEventListener("input", () => window.completionInputs++);
  });
  for (const language of ["python", "javascript", "c", "cpp", "java"]) {
    await page.locator("#language-select").selectOption(language);
    await editor.fill(source);
    await editor.evaluate((e, offset) => {
      e.setSelectionRange(offset, offset);
      window.completionInputs = 0;
    }, SOURCE.length);
    await editor.press("Escape");
    await settled(page);
    await editor.press("Alt+Slash");
    await page
      .getByRole("option", { name: "candidate_total", exact: true })
      .click();
    assert.equal(await editor.inputValue(), completed, language);
    assert.equal(await page.evaluate(() => window.completionInputs), 1);
    assert.equal(
      await editor.evaluate((e) => document.activeElement === e),
      true,
    );
    assert.deepEqual(
      await editor.evaluate((e) => [e.selectionStart, e.selectionEnd]),
      [SOURCE.length + 4, SOURCE.length + 4],
    );
    await hidden(page);
    await editor.press("ControlOrMeta+z");
    assert.equal(await editor.inputValue(), source);
    assert.equal(await editor.evaluate((e) => e.selectionStart), SOURCE.length);
    await editor.press("ControlOrMeta+Shift+z");
    assert.equal(await editor.inputValue(), completed);
    await editor.press("Tab");
    assert.equal(await editor.inputValue(), SOURCE + "otal     + 2");
    assert.equal(
      await editor.evaluate((e) => document.activeElement === e),
      true,
    );
  }
});

test("right-clicking a completion does not insert a name", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  await open(page);
  await page
    .getByRole("option", { name: "candidate_total", exact: true })
    .click({ button: "right" });
  assert.equal(await page.locator("#editor").inputValue(), SOURCE);
});

test("tapping a completion inserts one undoable edit and keeps editor focus", async (t) => {
  const page = await pageFor(t, false, { hasTouch: true });
  if (!page) return;
  await open(page);
  const editor = page.locator("#editor");
  await editor.evaluate((e) => {
    window.completionInputs = 0;
    e.addEventListener("input", () => window.completionInputs++);
  });
  await page
    .getByRole("option", { name: "candidate_total", exact: true })
    .tap();
  await hidden(page);
  assert.equal(await editor.inputValue(), SOURCE + "otal");
  assert.equal(await page.evaluate(() => window.completionInputs), 1);
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    true,
  );
  await editor.press("ControlOrMeta+z");
  assert.equal(await editor.inputValue(), SOURCE);
  await editor.press("ControlOrMeta+Shift+z");
  assert.equal(await editor.inputValue(), SOURCE + "otal");
});

test("swiping a completion list scrolls without accepting a name", async (t) => {
  const page = await pageFor(t, false, { hasTouch: true });
  if (!page) return;
  const source =
    Array.from({ length: 30 }, (_, i) => `candidate_${i}`).join(" ") +
    "\ncandidate_";
  await open(page, source);
  const editor = page.locator("#editor");
  const list = page.locator("#editor-completions");
  await page.evaluate(() => {
    window.completionInputs = 0;
    window.completionGestures = [];
    document
      .querySelector("#editor")
      .addEventListener("input", () => window.completionInputs++);
    for (const type of ["pointercancel", "click"])
      document
        .querySelector("#editor-completions")
        .addEventListener(type, () => window.completionGestures.push(type));
  });
  const box = await list.boundingBox();
  assert.equal(
    await list.evaluate((e) => e.scrollHeight > e.clientHeight),
    true,
  );
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.75;
  const input = await page.context().newCDPSession(page);
  await input.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  assert.equal(await editor.inputValue(), source);
  assert.equal(await list.isVisible(), true);
  await input.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: y - box.height / 2 }],
  });
  await input.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await input.detach();
  await page.waitForFunction(
    () => document.querySelector("#editor-completions").scrollTop > 0,
  );
  assert.deepEqual(await page.evaluate(() => window.completionGestures), [
    "pointercancel",
  ]);
  assert.equal(await page.evaluate(() => window.completionInputs), 0);
  assert.equal(await editor.inputValue(), source);
  assert.equal(await list.isVisible(), true);
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    true,
  );
});

test(
  "all five languages complete with one input, undo and redo",
  { timeout: 30000 },
  async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    await page.evaluate(() => {
      document
        .querySelector("#editor")
        .addEventListener("input", () => window.completionInputs++);
    });
    for (const language of ["python", "javascript", "c", "cpp", "java"]) {
      await page.locator("#language-select").selectOption(language);
      await open(page);
      await page.waitForFunction(
        () =>
          document.querySelector("#editor-completion-status").textContent !==
          "",
      );
      assert.deepEqual(
        await page.locator("#editor-completions li").allTextContents(),
        ["candidate_target", "candidate_total"],
      );
      assert.equal(
        await page.locator("#editor-completion-status").textContent(),
        "2 matching names. Use Up and Down to select, Enter to complete, Escape to dismiss.",
      );
      await page.evaluate(() => {
        window.completionInputs = 0;
      });
      await page.locator("#editor").press("ArrowDown");
      assert.equal(
        await page.locator("#editor").getAttribute("aria-activedescendant"),
        "editor-completions-1",
      );
      await page.locator("#editor").press("Enter");
      const completed = SOURCE + "otal";
      assert.equal(await page.locator("#editor").inputValue(), completed);
      assert.equal(await page.evaluate(() => window.completionInputs), 1);
      await hidden(page);
      await page.locator("#editor").press("ControlOrMeta+z");
      assert.equal(await page.locator("#editor").inputValue(), SOURCE);
      assert.equal(
        await page.locator("#editor").evaluate((e) => e.selectionStart),
        SOURCE.length,
      );
      await page.locator("#editor").press("ControlOrMeta+Shift+z");
      assert.equal(await page.locator("#editor").inputValue(), completed);
    }
  },
);

test("completion in the middle preserves trailing code through undo and redo", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  const source =
    "candidate_total = 1\ncandidate_to + 2\nremaining = candidate_total\n";
  const completed =
    "candidate_total = 1\ncandidate_total + 2\nremaining = candidate_total\n";
  const caret = source.indexOf(" + 2");
  const completedCaret = completed.indexOf(" + 2");
  const selection = () =>
    editor.evaluate((e) => [e.selectionStart, e.selectionEnd]);
  for (const language of ["python", "javascript", "c", "cpp", "java"]) {
    await page.locator("#language-select").selectOption(language);
    await editor.fill(source);
    await editor.evaluate(
      (e, offset) => e.setSelectionRange(offset, offset),
      caret,
    );
    await settled(page);
    await editor.press("Alt+Slash");
    await editor.press("Enter");
    assert.equal(await editor.inputValue(), completed, language);
    assert.deepEqual(await selection(), [completedCaret, completedCaret]);
    await hidden(page);
    await editor.press("ControlOrMeta+z");
    assert.equal(await editor.inputValue(), source, language);
    assert.deepEqual(await selection(), [caret, caret]);
    await editor.press("ControlOrMeta+Shift+z");
    assert.equal(await editor.inputValue(), completed, language);
    assert.deepEqual(await selection(), [completedCaret, completedCaret]);
  }
});

for (const { name, keys, suffix } of [
  {
    name: "closing completion with Escape keeps Tab indenting",
    keys: ["Alt+Slash", "Escape"],
    suffix: "",
  },
  {
    name: "completion after Escape disarms the earlier Tab exit",
    keys: ["Escape", "Alt+Slash", "Enter"],
    suffix: "arget",
  },
  {
    name: "navigating completion after Escape keeps Tab indenting",
    keys: ["Escape", "Alt+Slash", "ArrowDown", "ArrowUp"],
    suffix: "",
  },
]) {
  test(name, async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    await editor.fill(SOURCE);
    await settled(page);
    for (const key of keys) await editor.press(key);
    await editor.press("Tab");
    await hidden(page);
    assert.equal(await editor.inputValue(), SOURCE + suffix + "    ");
    assert.equal(
      await editor.evaluate((e) => document.activeElement === e),
      true,
    );
  });
}

for (const listOpen of [false, true]) {
  test(`AltGraph preserves ${listOpen ? "the completion list" : "the armed Tab exit"}`, async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    if (listOpen) await open(page);
    else {
      await editor.fill(SOURCE);
      await settled(page);
      await editor.press("Escape");
    }
    for (const type of ["keydown", "keyup"])
      await editor.dispatchEvent(type, {
        key: "AltGraph",
        code: "AltRight",
        ctrlKey: true,
        altKey: true,
      });
    if (listOpen) {
      assert.equal(await page.locator("#editor-completions").isVisible(), true);
      await editor.press("Enter");
      assert.equal(await editor.inputValue(), SOURCE + "arget");
    } else {
      await editor.press("Tab");
      assert.equal(await editor.inputValue(), SOURCE);
      assert.equal(
        await editor.evaluate((e) => document.activeElement === e),
        false,
      );
    }
  });
}

test("a completion shortcut with no matches disarms the earlier Tab exit", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  await editor.fill("fresh_name");
  await editor.press("Escape");
  await settled(page);
  await editor.press("Alt+Slash");
  await hidden(page);
  await editor.press("Tab");
  assert.equal(await editor.inputValue(), "fresh_name    ");
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    true,
  );
});

test("Escape with no completion list still lets Tab leave the editor", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  for (const keys of [["Escape"], ["Alt+Slash", "Escape", "Escape"]]) {
    await editor.fill(SOURCE);
    await settled(page);
    for (const key of keys) await editor.press(key);
    await hidden(page);
    await editor.press("Tab");
    assert.equal(await editor.inputValue(), SOURCE);
    assert.equal(
      await editor.evaluate((e) => document.activeElement === e),
      false,
    );
  }
});

test(
  "dismisses on movement, selection, edits, blur, language and locking",
  { timeout: 30000 },
  async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    for (const key of ["Escape", "ArrowLeft", "Shift+ArrowLeft", "Home"]) {
      await open(page);
      await editor.press(key);
      await hidden(page);
      assert.equal(await editor.inputValue(), SOURCE);
    }
    await open(page);
    await editor.evaluate((e) => e.setSelectionRange(0, 3));
    await page.waitForFunction(
      () => document.querySelector("#editor-completions").hidden,
    );
    assert.equal(await editor.inputValue(), SOURCE);
    await open(page);
    await editor.press("x");
    await hidden(page);
    assert.equal(await editor.inputValue(), SOURCE + "x");
    await open(page);
    await page.locator("#language-select").focus();
    await hidden(page);
    await open(page);
    await page.locator("#language-select").selectOption("javascript");
    await hidden(page);
    for (const attribute of ["readOnly", "disabled"]) {
      await open(page);
      await editor.evaluate((e, a) => {
        e[a] = true;
      }, attribute);
      await page.waitForFunction(
        () => document.querySelector("#editor-completions").hidden,
      );
      assert.equal(await editor.inputValue(), SOURCE);
      await editor.evaluate((e, a) => {
        e[a] = false;
      }, attribute);
    }
  },
);

test(
  "no matches and IME leave editing usable",
  { timeout: 30000 },
  async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    await editor.fill("fresh_name");
    await settled(page);
    await editor.press("Alt+Slash");
    await hidden(page);
    await page.waitForFunction(
      () =>
        document.querySelector("#editor-completion-status").textContent ===
        "No matching names.",
    );
    assert.equal(
      await page.locator("#editor-completion-status").textContent(),
      "No matching names.",
    );
    assert.equal(await editor.inputValue(), "fresh_name");
    await editor.press("x");
    assert.equal(await editor.inputValue(), "fresh_namex");
    await open(page);
    await editor.dispatchEvent("compositionstart");
    await hidden(page);
    await editor.press("Alt+Slash");
    await hidden(page);
    await editor.dispatchEvent("compositionend");
    for (const fields of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
    ]) {
      await editor.dispatchEvent("keydown", {
        key: "/",
        code: "Slash",
        altKey: true,
        ...fields,
      });
      await hidden(page);
    }
    await editor.press("Alt+Slash");
    assert.equal(await page.locator("#editor-completions").isVisible(), true);
    assert.equal(await editor.inputValue(), SOURCE);
  },
);

test(
  "confirmation publishes the completed buffer through the interview path",
  { timeout: 30000 },
  async (t) => {
    const page = await pageFor(t, true);
    if (!page) return;
    await open(page);
    await page.waitForFunction(
      (source) =>
        (window.__published || []).some(
          (p) => p.topic === "code_update" && p.payload.code === source,
        ),
      SOURCE,
    );
    await page.clock.install();
    await page.evaluate(() => {
      window.__published.length = 0;
    });
    await page.locator("#editor").press("ArrowDown");
    await page.locator("#editor").press("Enter");
    await page.clock.runFor(1000);
    assert.deepEqual(
      await page.evaluate(() =>
        window.__published
          .filter((p) => p.topic === "code_update")
          .map((p) => p.payload.code),
      ),
      [SOURCE + "otal"],
    );
  },
);

test(
  "list stays within the editor in both themes and narrow viewports",
  { timeout: 30000 },
  async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ["dark", "light"]) {
        await page.locator(".editor-stack").evaluate((e, value) => {
          e.dataset.theme = value;
        }, theme);
        await open(page);
        const list = await page.locator("#editor-completions").boundingBox();
        const editor = await page.locator(".editor-stack").boundingBox();
        assert.ok(
          list.x >= editor.x &&
            list.x + list.width <= editor.x + editor.width + 1,
        );
        assert.ok(
          list.y >= editor.y &&
            list.y + list.height <= editor.y + editor.height + 1,
        );
        await page.locator("#editor").press("ArrowUp");
        assert.equal(
          await page
            .locator('#editor-completions [aria-selected="true"]')
            .textContent(),
          "candidate_total",
        );
        await page.locator("#editor").press("Escape");
        await hidden(page);
      }
    }
  },
);

for (const { row, side } of [
  { row: 1, side: "below" },
  { row: 3, side: "above" },
]) {
  test(`a tall completion list fits ${side} the caret in a short pane`, async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    await editor.evaluate((e) => {
      Object.assign(e.parentElement.style, {
        flex: "none",
        height: "140px",
        minHeight: "0",
      });
    });
    const names = Array.from({ length: 20 }, (_, i) => `candidate_${i}`);
    const source = names.join(" ") + "\n".repeat(row) + "candidate_";
    await editor.fill(source);
    await page.waitForFunction(
      (value) =>
        document.querySelector("#editor-highlight code").textContent === value,
      source,
    );
    await editor.evaluate((e) =>
      e.setSelectionRange(e.value.length, e.value.length),
    );
    await settled(page);
    await editor.press("Alt+Slash");
    assert.equal(await page.locator("#editor-completions").isVisible(), true);
    const geometry = await editor.evaluate((e) => {
      const code = document.querySelector("#editor-highlight code");
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node, last;
      while ((node = walker.nextNode())) last = node;
      const range = document.createRange();
      range.setStart(last, last.length - 1);
      range.setEnd(last, last.length);
      const glyph = range.getBoundingClientRect();
      const box = e.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        caretTop: glyph.top,
        caretBottom: glyph.bottom,
      };
    });
    const list = page.locator("#editor-completions");
    const box = await list.boundingBox();
    assert.ok(box.y >= geometry.top);
    assert.ok(box.y + box.height <= geometry.bottom + 1);
    if (side === "below")
      assert.ok(
        box.y >= geometry.caretBottom,
        JSON.stringify({ box, geometry }),
      );
    else
      assert.ok(
        box.y + box.height <= geometry.caretTop,
        JSON.stringify({ box, geometry }),
      );
    assert.equal(
      await list.evaluate((e) => e.scrollHeight > e.clientHeight),
      true,
    );
    await editor.press("ArrowUp");
    const selected = await list.locator('[aria-selected="true"]').boundingBox();
    assert.ok(
      selected.y >= box.y && selected.y + selected.height <= box.y + box.height,
    );
    await editor.press("Enter");
    assert.equal(await editor.inputValue(), source + "9");
    await editor.evaluate((e) => {
      e.parentElement.style.height = "320px";
    });
    await open(page, source);
    assert.ok((await list.boundingBox()).height > box.height);
  });
}

for (const { name, wrap, suffix, row } of [
  { name: "a wrapped overflowing closer", wrap: true, suffix: ")", row: 2 },
  { name: "an unwrapped closer", wrap: false, suffix: ")", row: 1 },
  { name: "the end of the buffer", wrap: true, suffix: "", row: 1 },
  { name: "a newline after the caret", wrap: true, suffix: "\n", row: 1 },
]) {
  test(`completion stays below the caret with ${name}`, async (t) => {
    const page = await pageFor(t);
    if (!page) return;
    const editor = page.locator("#editor");
    if (wrap) await page.locator("#editor-wrap-toggle").click();
    const prefix = "candidate_target = 1\naaaa aaaa f(candidate_t";
    const source = prefix + suffix;
    await editor.evaluate((e) => {
      const style = getComputedStyle(e);
      const context = document.createElement("canvas").getContext("2d");
      context.font = `${style.fontSize} ${style.fontFamily}`;
      const width =
        context.measureText("aaaa aaaa f(candidate_t").width +
        context.measureText(")").width / 2;
      e.parentElement.style.width = `${width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)}px`;
      e.parentElement.style.minHeight = "320px";
    });
    await editor.fill(source);
    await editor.evaluate(
      (e, caret) => e.setSelectionRange(caret, caret),
      prefix.length,
    );
    await page.waitForFunction(
      (value) =>
        document.querySelector("#editor-highlight code").textContent === value,
      source.endsWith("\n") ? source + "\n" : source,
      { timeout: 5000 },
    );
    await settled(page);
    await editor.press("Alt+Slash");
    const layout = await editor.evaluate((e, caret) => {
      const code = document.querySelector("#editor-highlight code");
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let offset = caret - 1;
      let node = walker.nextNode();
      while (node && offset >= node.length) {
        offset -= node.length;
        node = walker.nextNode();
      }
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const glyph = range.getBoundingClientRect();
      const style = getComputedStyle(e);
      return {
        glyphTop: glyph.top,
        glyphBottom: glyph.bottom,
        textTop: e.getBoundingClientRect().top + parseFloat(style.paddingTop),
        lineHeight: parseFloat(style.lineHeight),
      };
    }, prefix.length);
    assert.equal(
      Math.floor((layout.glyphTop - layout.textTop) / layout.lineHeight),
      row,
    );
    const list = await page.locator("#editor-completions").boundingBox();
    assert.ok(
      list.y >= layout.glyphBottom,
      `${name}: list overlaps the caret row`,
    );
    assert.ok(
      list.y < layout.glyphBottom + layout.lineHeight,
      `${name}: list is too far below the caret`,
    );
    await editor.press("Enter");
    assert.equal(await editor.inputValue(), prefix + "arget" + suffix);
  });
}

test("completion accepts a shifted slash but rejects other chords", () => {
  assert.equal(
    isCompletionShortcut({ altKey: true, shiftKey: true, key: "/" }),
    true,
  );
  for (const event of [
    { altKey: true, shiftKey: true, key: "?", code: "Slash" },
    { altKey: true, shiftKey: true, key: "F", code: "KeyF" },
    { altKey: true, shiftKey: true, key: "\u00cf", code: "KeyF" },
    { altKey: true, ctrlKey: true, shiftKey: true, key: "/" },
    { altKey: true, metaKey: true, shiftKey: true, key: "/" },
    { altKey: false, shiftKey: true, key: "/" },
  ])
    assert.equal(isCompletionShortcut(event), false, JSON.stringify(event));
});

test("holding Escape dismisses completion without arming Tab exit", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  await open(page);
  await page.keyboard.down("Escape");
  await hidden(page);
  for (let i = 0; i < 3; i++)
    await editor.dispatchEvent("keydown", { key: "Escape", repeat: true });
  await page.keyboard.up("Escape");
  await page.keyboard.press("Tab");
  assert.equal(await editor.inputValue(), SOURCE + "    ");
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    true,
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  assert.equal(await editor.inputValue(), SOURCE + "    ");
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    false,
  );
});

test("releasing Escape outside the editor preserves the next Escape exit", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  const editor = page.locator("#editor");
  await open(page);
  await page.keyboard.down("Escape");
  await page.locator("#language-select").focus();
  await page.keyboard.up("Escape");
  await editor.focus();
  await page.keyboard.down("Escape");
  await editor.dispatchEvent("keydown", { key: "Escape", repeat: true });
  await page.keyboard.up("Escape");
  await page.keyboard.press("Tab");
  assert.equal(await editor.inputValue(), SOURCE);
  assert.equal(
    await editor.evaluate((e) => document.activeElement === e),
    false,
  );
});

for (const wrap of [false, true]) {
  for (const [handle, axis, distance] of [
    ["sidebar-resizer", "width", 80],
    ["test-drawer-resizer", "height", -60],
  ]) {
    test(`${handle} dismisses completion with wrap ${wrap}`, async (t) => {
      const page = await pageFor(t);
      if (!page) return;
      await page.setViewportSize({ width: 1280, height: 900 });
      if (wrap) await page.locator("#editor-wrap-toggle").click();
      await open(page);
      const editor = page.locator("#editor");
      assert.equal(await page.locator("#editor-completions").isVisible(), true);
      const before = await editor.boundingBox();
      const box = await page.locator(`#${handle}`).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(
        x + (axis === "width" ? distance : 0),
        y + (axis === "height" ? distance : 0),
        { steps: 4 },
      );
      await page.mouse.up();
      await page.waitForFunction(
        ({ axis, size }) =>
          document.querySelector("#editor").getBoundingClientRect()[axis] !==
          size,
        { axis, size: before[axis] },
        { timeout: 5000 },
      );
      await settled(page);
      assert.equal(
        await editor.evaluate((e) => document.activeElement === e),
        true,
      );
      await hidden(page);
      assert.equal(await editor.inputValue(), SOURCE);
      await editor.press("Alt+Slash");
      assert.equal(await page.locator("#editor-completions").isVisible(), true);
    });
  }
}

test("window resizing dismisses completion", async (t) => {
  const page = await pageFor(t);
  if (!page) return;
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page);
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.waitForFunction(
    () => document.querySelector("#editor-completions").hidden,
    null,
    { timeout: 5000 },
  );
  await hidden(page);
});
