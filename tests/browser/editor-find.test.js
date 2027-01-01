// Find and replace in the interview editor: what Ctrl+F takes and leaves, what
// counts as a match, and that a replacement is one edit for undo and for the
// interviewer, driven through the real page.

import { test } from "node:test";
import assert from "node:assert/strict";

import { findMatches } from "../../web/editor-find.js";
import {
  closeSetupCheck,
  COMPILED_RUNTIME_CONFIG,
  pauseClock,
  settled,
} from "./source.js";
import {
  browserSuite,
  FAKE_MEDIA,
  fakeRoom,
  gotoInterview,
  it,
  joinRoom,
  openPage,
  waitForText,
} from "./suite.js";

browserSuite({ args: FAKE_MEDIA, runtimeConfig: COMPILED_RUNTIME_CONFIG });

// "count" nine times: three inside a longer name, two inside a string.
const SOURCE = `def pairs(amounts, target):
    count = 0
    seen = {}
    for amount in amounts:
        count += seen.get(target - amount, 0)
        print("count so far", count, "discount")
        seen[amount] = seen.get(amount, 0) + 1
    account = count * 2
    return count + account
`;

const QUERY = "#editor-find-query";
const REPLACEMENT = "#editor-find-replacement";
const STATUS = "#editor-find-status";
const REPLACE = "#editor-find-replace";
const REPLACE_ALL = "#editor-find-replace-all";

/// The platform is fixed, or a Mac running this would answer to Cmd alone.
async function interview(
  t,
  { live = false, platform = "Win32", query = "" } = {},
) {
  const page = await openPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((name) => {
    Object.defineProperty(navigator, "platform", { get: () => name });
  }, platform);
  if (live) await fakeRoom(page);
  await gotoInterview(page, `problem=chargeback-pair-match${query}`);
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  if (live) await joinRoom(page);
  else await closeSetupCheck(page);
  await setBuffer(page, SOURCE);
  return page;
}

const select = (page, start, end = start) =>
  page.evaluate(
    ([start, end]) =>
      document.querySelector("#editor").setSelectionRange(start, end),
    [start, end],
  );

async function setBuffer(page, text) {
  await page.locator("#editor").fill(text);
  await select(page, 0);
  await settled(page);
}

async function find(page, query) {
  await page.locator("#editor").press("Control+f");
  await page.locator(QUERY).fill(query);
}

/// As Safari can do.
const focusFollowsSelection = (page) =>
  page.evaluate(() => {
    const set = HTMLTextAreaElement.prototype.setSelectionRange;
    HTMLTextAreaElement.prototype.setSelectionRange = function (...range) {
      set.apply(this, range);
      this.focus();
    };
  });

const value = (page) => page.locator("#editor").inputValue();
const panelOpen = (page) => page.locator("#editor-find").isVisible();
const focused = (page) => page.evaluate(() => document.activeElement.id);
const markCount = (page) => page.locator("#editor-marks mark").count();
const selection = (page) =>
  page.evaluate(() => {
    const { selectionStart, selectionEnd } = document.querySelector("#editor");
    return [selectionStart, selectionEnd];
  });
const codeUpdates = (page) =>
  page.evaluate(() =>
    window.__published
      .filter(({ topic }) => topic === "code_update")
      .map(({ payload }) => payload.code),
  );

/// Waits until the buffer as it is now has gone out.
const bufferSent = async (page) =>
  page.waitForFunction(
    (code) =>
      window.__published.findLast(({ topic }) => topic === "code_update")
        ?.payload.code === code,
    await value(page),
  );

/// The code_update packets `action` causes.
async function sentBy(page, action) {
  // The buffer the test set goes out first, or it would be counted here.
  await bufferSent(page);
  const before = (await codeUpdates(page)).length;
  await action();
  await bufferSent(page);
  // Three times the debounce, for a packet that must not come.
  await page.waitForTimeout(900);
  return (await codeUpdates(page)).slice(before);
}

/// What the status region says from here on. Writing the text it already has
/// is no change, and says nothing.
const listen = (page) =>
  page.evaluate((status) => {
    window.__spoken = [];
    const region = document.querySelector(status);
    let last = region.textContent;
    new MutationObserver(() => {
      if (region.textContent === last) return;
      last = region.textContent;
      if (last) window.__spoken.push(last);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  }, STATUS);
const spoken = (page) => page.evaluate(() => window.__spoken);

/// Whether the editor shows the current mark whole.
const currentInView = (page) =>
  page.evaluate(() => {
    const [mark, editor] = ["#editor-marks .current", "#editor"].map(
      (selector) => document.querySelector(selector).getBoundingClientRect(),
    );
    return (
      mark.top >= editor.top &&
      mark.bottom <= editor.bottom &&
      mark.left >= editor.left &&
      mark.right <= editor.right
    );
  });

const textsOf = (text, query, options) =>
  findMatches(text, query, options).map(([start, end]) => [
    start,
    text.slice(start, end),
  ]);

test("a query is plain text, matched without overlap", () => {
  assert.deepEqual(textsOf("a.b axb a.b", "a.b"), [
    [0, "a.b"],
    [8, "a.b"],
  ]);
  const operators = "\\^$.*+?()[]{}|/-";
  assert.deepEqual(textsOf(`x${operators}y`, operators), [[1, operators]]);
  assert.deepEqual(textsOf("aaaa", "aa"), [
    [0, "aa"],
    [2, "aa"],
  ]);
  assert.deepEqual(findMatches("anything", ""), []);
});

test("case is ignored unless asked for", () => {
  assert.equal(findMatches("Count count COUNT", "count").length, 3);
  assert.deepEqual(textsOf("Count count", "count", { matchCase: true }), [
    [6, "count"],
  ]);
});

test("a whole word is bounded by what completion calls a name", () => {
  const whole = (text, query) => textsOf(text, query, { wholeWord: true });
  assert.deepEqual(whole("count counter account $count count2", "count"), [
    [0, "count"],
  ]);
  assert.deepEqual(
    whole("\u03b1count count\u03b1 count\u0301 count", "count"),
    [[21, "count"]],
  );
  // The "[" is no name character, so whatever follows it is fine.
  assert.deepEqual(whole("dp[i] xdp[i]", "dp["), [[0, "dp["]]);
  assert.deepEqual(whole("y=xs y=x", "=x"), [[6, "=x"]]);
});

it("Ctrl+F opens the panel from the editor and is left alone elsewhere", async (t) => {
  const page = await interview(t);
  await page.evaluate(() => {
    window.__prevented = [];
    window.addEventListener("keydown", (event) => {
      if (event.key === "f") window.__prevented.push(event.defaultPrevented);
    });
  });
  await page.locator("#problem-tab").press("Control+f");
  assert.equal(await panelOpen(page), false);
  await page.locator("#editor").press("Control+f");
  const panel = page.getByRole("search", { name: "Find and replace" });
  assert.equal(await panel.isVisible(), true);
  assert.equal(await focused(page), "editor-find-query");
  // Again from the panel: the browser's own search stays shut here too.
  await page.locator(REPLACEMENT).press("Control+f");
  assert.equal(await focused(page), "editor-find-query");
  assert.deepEqual(await page.evaluate(() => window.__prevented), [
    false,
    true,
    true,
  ]);
  // Held down it is one press, though still not the browser's.
  await page.locator(QUERY).fill("count");
  await page.keyboard.down("Control");
  await page.keyboard.down("f");
  const caret = () =>
    page
      .locator(QUERY)
      .evaluate((field) => [field.selectionStart, field.selectionEnd]);
  assert.deepEqual(await caret(), [0, 5]);
  await page.locator(QUERY).evaluate((field) => field.setSelectionRange(2, 2));
  await page.keyboard.down("f");
  await page.keyboard.up("f");
  await page.keyboard.up("Control");
  assert.deepEqual(await caret(), [2, 2]);
  assert.equal(await page.evaluate(() => window.__prevented.at(-1)), true);
});

it("only the platform's own chord opens the panel", async (t) => {
  for (const [platform, chord, others] of [
    ["Win32", "Control+f", ["Meta+f"]],
    ["MacIntel", "Meta+f", ["Control+f"]],
  ]) {
    const page = await interview(t, { platform });
    await page.evaluate(() => {
      window.addEventListener("keydown", (event) => {
        window.__prevented = event.defaultPrevented;
      });
    });
    for (const other of [
      ...others,
      "Control+Meta+f",
      "Control+Alt+f",
      "Control+Shift+f",
      "Meta+Shift+f",
      "Control+h",
      "Meta+h",
    ]) {
      await page.locator("#editor").press(other);
      assert.equal(await panelOpen(page), false, `${platform} ${other}`);
      assert.equal(
        await page.evaluate(() => window.__prevented),
        false,
        `${platform} ${other} is the browser's`,
      );
    }
    await page.locator("#editor").press(chord);
    assert.equal(await panelOpen(page), true, `${platform} ${chord}`);
  }
});

it("a keydown during composition opens nothing", async (t) => {
  const page = await interview(t);
  const press = (init) =>
    page.evaluate((init) => {
      const event = new KeyboardEvent("keydown", {
        key: "f",
        code: "KeyF",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      document.querySelector("#editor").dispatchEvent(event);
      return event.defaultPrevented;
    }, init);
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(await press(init), false, JSON.stringify(init));
    assert.equal(await panelOpen(page), false, JSON.stringify(init));
  }
  assert.equal(await press({ repeat: true }), true, "a held key");
  assert.equal(await panelOpen(page), false, "a held key");
  assert.equal(
    await press({ key: "\u0430" }),
    true,
    "outside a composition, on a Cyrillic layout",
  );
  assert.equal(await panelOpen(page), true);
});

it("composition keys in the panel stay with the input method", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  const before = await selection(page);
  const prevented = await page.evaluate(
    (query) =>
      ["Enter", "Escape"].flatMap((key) =>
        [{ isComposing: true }, { keyCode: 229 }].map((init) => {
          const event = new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
            ...init,
          });
          document.querySelector(query).dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ),
    QUERY,
  );
  assert.deepEqual(prevented, [false, false, false, false]);
  assert.equal(await panelOpen(page), true);
  assert.deepEqual(await selection(page), before);
});

it("a word from an input method is searched for once it is whole", async (t) => {
  const page = await interview(t);
  const word = "\u4e2d\u6587";
  await setBuffer(page, `${word} ${word[0]} ${word}\n`);
  await focusFollowsSelection(page);
  await find(page, "absent");
  await waitForText(page, STATUS, "No matches");
  // Selects the query, so the word takes its place.
  await page.keyboard.press("Control+f");
  const input = await page.context().newCDPSession(page);
  for (const text of [word[0], word])
    await input.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  assert.deepEqual(await selection(page), [0, 0], "not while it is written");
  assert.equal(await page.locator(STATUS).textContent(), "", "the old count");
  await input.send("Input.insertText", { text: word });
  assert.equal(await page.locator(QUERY).inputValue(), word);
  assert.deepEqual(await selection(page), [0, 2]);
  assert.equal(await markCount(page), 2);
});

it("the selected name becomes the query, and a selection of lines does not", async (t) => {
  const page = await interview(t);
  const start = SOURCE.indexOf("seen");
  await select(page, start, start + 4);
  await page.locator("#editor").press("Control+f");
  assert.equal(await page.locator(QUERY).inputValue(), "seen");
  await waitForText(page, STATUS, "1 of 4");
  await page.locator(QUERY).press("Escape");
  await select(page, 0, SOURCE.length);
  await page.locator("#editor").press("Control+f");
  assert.equal(await page.locator(QUERY).inputValue(), "seen");
  // From the panel the selection is a match, in its own case.
  await page.locator(QUERY).fill("SEEN");
  await page.locator(QUERY).press("Control+f");
  assert.equal(await page.locator(QUERY).inputValue(), "SEEN");
  await page.keyboard.type("x");
  assert.equal(
    await page.locator(QUERY).inputValue(),
    "x",
    "the chord selects the query, so typing replaces it",
  );
});

it("the panel opens on a match its own height would cover", async (t) => {
  const page = await interview(t);
  const name = (i) => `name_${String(i).padStart(3, "0")}`;
  await setBuffer(
    page,
    Array.from({ length: 300 }, (_, i) => `${name(i)} = 1`).join("\n"),
  );
  // The last row the editor shows while the panel is closed.
  const row = await page.evaluate(() => {
    const editor = document.querySelector("#editor");
    const height = Number.parseFloat(getComputedStyle(editor).lineHeight);
    editor.scrollTop = 100 * height;
    return Math.floor((editor.scrollTop + editor.clientHeight) / height) - 2;
  });
  await settled(page);
  const at = `${name(0)} = 1\n`.length * row;
  await select(page, at, at + 8);
  await page.locator("#editor").press("Control+f");
  assert.equal(await page.locator(QUERY).inputValue(), name(row));
  await settled(page);
  assert.equal(await currentInView(page), true);
  const scrolls = await page.evaluate(() =>
    ["#editor", "#editor-marks"].map(
      (layer) => document.querySelector(layer).scrollTop,
    ),
  );
  assert.ok(scrolls[0] > 0);
  assert.equal(scrolls[0], scrolls[1], "the marks are scrolled as the code is");
});

it("match case and whole word narrow the matches, a string's included", async (t) => {
  const page = await interview(t);
  await setBuffer(page, 'count = Count\nprint("count", account)\n');
  await find(page, "count");
  assert.equal(await markCount(page), 4);
  await page.getByLabel("Match case").check();
  assert.equal(await markCount(page), 3);
  assert.deepEqual(await selection(page), [0, 5], "still on a match");
  await page.getByLabel("Whole word").check();
  assert.equal(await markCount(page), 2);
  await page.locator(REPLACEMENT).fill("$& total");
  await page.locator(REPLACE_ALL).click();
  assert.equal(
    await value(page),
    '$& total = Count\nprint("$& total", account)\n',
  );
});

it("Replace all is one code_update and one undo", async (t) => {
  const page = await interview(t, { live: true });
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("tally");
  const replaced = SOURCE.replaceAll("count", "tally");
  const sent = await sentBy(page, () => page.locator(REPLACE_ALL).click());
  assert.deepEqual(sent, [replaced]);
  assert.equal(await value(page), replaced);
  assert.equal(
    await page.locator(STATUS).textContent(),
    "Replaced 9 matches.",
    "the result outlasts the repaint it causes",
  );
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), SOURCE);
  await waitForText(page, STATUS, "1 of 9");
  await page.keyboard.press("Control+y");
  assert.equal(await value(page), replaced);
  assert.equal(await page.locator(REPLACEMENT).inputValue(), "tally");
});

it("the result gives way to the next search, and then follows the caret", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  for (const [search, status] of [
    [() => page.locator("#editor-find-next").click(), / of 9$/],
    [() => page.locator(QUERY).fill("recount"), / of 9$/],
  ]) {
    await page.locator(QUERY).fill("count");
    await page.locator(REPLACE_ALL).click();
    await waitForText(page, STATUS, "Replaced 9 matches.");
    await search();
    await waitForText(page, STATUS, status);
    await select(page, 0);
    await page.locator("#editor").focus();
    await waitForText(page, STATUS, "9 matches");
  }
  // An edit ends it for good, also when the code is the same again.
  await page.locator(QUERY).fill("count");
  await page.locator(REPLACE_ALL).click();
  await waitForText(page, STATUS, "Replaced 9 matches.");
  const first = (await value(page)).indexOf("recount");
  await select(page, first, first + 7);
  await page.locator("#editor").focus();
  await page.keyboard.press("Delete");
  await waitForText(page, STATUS, "8 matches");
  await page.keyboard.press("Control+z");
  await waitForText(page, STATUS, "9 matches");
  // So does another name taken from the code.
  await page.locator(REPLACE_ALL).click();
  await waitForText(page, STATUS, "Replaced 9 matches.");
  const at = (await value(page)).indexOf("seen");
  await select(page, at, at + 4);
  await page.locator("#editor").press("Control+f");
  await waitForText(page, STATUS, "1 of 4");
});

it("Replace all says so each time it replaced something", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  await waitForText(page, STATUS, "1 of 9");
  await listen(page);
  for (const times of [1, 2]) {
    await page.locator(REPLACE_ALL).click();
    await page.waitForFunction((n) => window.__spoken.length === n, times);
  }
  assert.deepEqual(await spoken(page), Array(2).fill("Replaced 9 matches."));
  await page.locator(REPLACEMENT).fill("count");
  await page.locator(REPLACE_ALL).click();
  await waitForText(page, STATUS, "9 matches");
  // With no result to keep, the count follows the caret.
  const at = (await value(page)).indexOf("count");
  await select(page, at, at + 5);
  await page.locator("#editor").focus();
  await waitForText(page, STATUS, "1 of 9");
  await setBuffer(page, "count\n");
  await page.locator(REPLACEMENT).fill("n");
  await page.locator(REPLACE_ALL).click();
  await waitForText(page, STATUS, "Replaced 1 match.");
});

it("a held Enter replaces once and closes without typing into the code", async (t) => {
  const page = await interview(t);
  const hold = async (button) => {
    await page.locator(button).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
  };
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  await hold(REPLACE_ALL);
  const replaced = SOURCE.replaceAll("count", "recount");
  assert.equal(await value(page), replaced);
  await page.locator(QUERY).press("Enter");
  await hold("#editor-find-close");
  assert.equal(await panelOpen(page), false);
  assert.equal(await focused(page), "editor");
  assert.equal(await value(page), replaced);
  assert.equal(await page.locator(STATUS).textContent(), "");
});

it("Enter on Close counts only if it goes down and comes up there", async (t) => {
  const page = await interview(t, { live: true });
  await find(page, "count");
  await page.locator("#editor-find-close").focus();
  await page.keyboard.down("Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.up("Enter");
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "editor-find-close");
  assert.equal(await panelOpen(page), true, "let go elsewhere");
  await page.locator("#editor-find-next").focus();
  await page.keyboard.down("Enter");
  await page.locator("#editor-find-close").focus();
  await page.keyboard.up("Enter");
  assert.equal(await panelOpen(page), true, "gone down elsewhere");
  await page.keyboard.down("Enter");
  await page.keyboard.press("Shift");
  assert.equal(await panelOpen(page), true, "another key came up");
  await page.locator(QUERY).focus();
  await page.keyboard.up("Enter");
  // With a modifier it is the page's: Alt+Enter hands the turn to Jim.
  await page.locator("#editor-find-close").press("Alt+Enter");
  assert.equal(await panelOpen(page), true);
  assert.deepEqual(
    await page.evaluate(() =>
      window.__published
        .filter(({ payload }) => payload.type === "yield_turn")
        .map(({ topic }) => topic),
    ),
    ["control"],
  );
  const before = await selection(page);
  for (const chord of ["Alt+Enter", "Control+Enter", "Meta+Enter"]) {
    await page.locator(QUERY).press(chord);
    assert.deepEqual(await selection(page), before, chord);
  }
});

it("undo in a field stops at the field's own typing", async (t) => {
  const page = await interview(t);
  await setBuffer(page, "");
  await page.locator("#candidate-case-input").evaluate((input) => {
    input.closest("details").open = true;
    input.focus();
  });
  await page.keyboard.type("[1]");
  await page.locator("#editor").focus();
  await page.keyboard.type("total = 1");
  await page.keyboard.press("Control+f");
  await page.keyboard.insertText("to");
  // The browser's own chords, so a Mac's on a Mac.
  for (const [chord, field] of [
    ["ControlOrMeta+z", ""],
    ["ControlOrMeta+Shift+z", "to"],
  ]) {
    for (let i = 0; i < 6; i++) await page.keyboard.press(chord);
    assert.equal(await page.locator(QUERY).inputValue(), field, chord);
    assert.equal(await value(page), "total = 1", chord);
  }
  // The field typed in last is not the one with the focus.
  await page.locator(REPLACEMENT).focus();
  await page.keyboard.insertText("sum");
  await page.locator(QUERY).focus();
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await focused(page), "editor-find-query");
  assert.equal(await page.locator(QUERY).inputValue(), "to");
  assert.equal(await page.locator(REPLACEMENT).inputValue(), "sum");
  assert.equal(await page.locator("#candidate-case-input").inputValue(), "[1]");
  // Nor does a step come to the panel from a field elsewhere. After that
  // field's own the code is next, as it is without the panel.
  const expected = page.locator("#candidate-case-expected");
  await expected.focus();
  await page.keyboard.type("7");
  for (const code of ["total = 1", "total = "]) {
    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await expected.inputValue(), "");
    assert.equal(await focused(page), "candidate-case-expected");
    assert.equal(await page.locator(REPLACEMENT).inputValue(), "sum");
    assert.equal(await value(page), code);
  }
  await page.locator(QUERY).focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.equal(await focused(page), "editor-find-query");
  assert.equal(await expected.inputValue(), "", "redone");
  // And leaves the code's own history whole.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), "total =");
});

it("undo away from the panel passes over the typing in it", async (t) => {
  const page = await interview(t);
  // An edit elsewhere, but not the last one.
  await page.locator("#candidate-case-input").evaluate((input) => {
    input.closest("details").open = true;
    input.focus();
  });
  await page.keyboard.type("[1]");
  await setBuffer(page, "count count\n");
  const cdp = await page.context().newCDPSession(page);
  const typeInto = async (field, text) => {
    await page.locator(field).focus();
    await page.locator(field).selectText();
    await page.keyboard.type(text);
  };
  for (const [control, open] of [
    ["#editor-font-larger", true],
    ["#language-select", true],
    ["#editor-wrap-toggle", false],
    ["#jim-volume", false],
    ["#editor", false],
  ]) {
    await page.locator("#editor").press("Control+f");
    await typeInto(QUERY, "count");
    await typeInto(REPLACEMENT, "tally");
    for (let i = 0; i < 2; i++) await page.locator(REPLACE).click();
    assert.equal(await value(page), "tally tally\n");
    if (!open) await page.keyboard.press("Escape");
    await page.locator(control).evaluate((element) => {
      for (const details of document.querySelectorAll("details"))
        if (details.contains(element)) details.open = true;
      element.focus();
    });
    // Moving the volume is an input event too, but nothing to undo.
    if (control === "#jim-volume") await page.keyboard.press("ArrowLeft");
    for (const code of ["tally count\n", "count count\n"]) {
      // The editor takes the chord itself, but not the browser's menu.
      if (control === "#editor")
        await cdp.send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          commands: ["undo"],
        });
      else await page.keyboard.press("ControlOrMeta+z");
      assert.equal(await value(page), code, control);
    }
    assert.equal(`#${await focused(page)}`, control);
    await settled(page);
    assert.equal((await markCount(page)) > 0, open, "marks");
    assert.deepEqual(
      [
        await page.locator(QUERY).inputValue(),
        await page.locator(REPLACEMENT).inputValue(),
      ],
      ["count", "tally"],
    );
  }
  // Redo as well, where the typing in the panel is what the browser would redo.
  await page.locator("#editor").press("Control+f");
  await page.keyboard.insertText("total");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await page.locator(QUERY).inputValue(), "count");
  await page.locator("#editor-font-larger").focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  assert.equal(await page.locator(QUERY).inputValue(), "count");
  assert.equal(await focused(page), "editor-font-larger");
});

it("a field of the panel keeps its undo where the focus comes straight back", async (t) => {
  const page = await interview(t);
  await focusFollowsSelection(page);
  await page.locator("#editor").press("Control+f");
  await page.keyboard.insertText("count");
  assert.equal((await selection(page))[1] - (await selection(page))[0], 5);
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await focused(page), "editor-find-query");
  assert.equal(await page.locator(QUERY).inputValue(), "");
});

it("undo reaches a test case typed before the panel was typed in", async (t) => {
  const page = await interview(t, { live: true });
  const expected = page.locator("#candidate-case-expected");
  await expected.evaluate((input) => {
    input.closest("details").open = true;
  });
  const sent = await sentBy(page, async () => {
    for (const from of ["#candidate-case-expected", "#candidate-case-add"]) {
      await expected.focus();
      await page.keyboard.insertText("[0,1");
      await page.locator("#editor").press("Control+f");
      await page.locator(QUERY).fill("count");
      await page.locator(REPLACEMENT).fill("tally");
      await page.keyboard.press("Escape");
      await page.locator(from).focus();
      await page.keyboard.press("ControlOrMeta+z");
      assert.equal(await expected.inputValue(), "", from);
      assert.equal(await page.locator(QUERY).inputValue(), "count");
      assert.equal(await page.locator(REPLACEMENT).inputValue(), "tally");
    }
  });
  assert.deepEqual(sent, []);
  assert.equal(await value(page), SOURCE);
});

it("Replace takes one match at a time, one undo each", async (t) => {
  const page = await interview(t);
  await setBuffer(page, "count count count\n");
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  await page.locator(REPLACE).click();
  assert.equal(await value(page), "recount count count\n");
  assert.deepEqual(await selection(page), [8, 13], "on to the next match");
  await page.locator(REPLACE).click();
  assert.equal(await value(page), "recount recount count\n");
  // Straight from the button, from another control and from the editor.
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), "recount count count\n");
  await page.getByLabel("Match case").focus();
  await page.keyboard.press("Control+y");
  assert.equal(await value(page), "recount recount count\n");
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), "recount count count\n");
  assert.deepEqual(await selection(page), [8, 13], "the match it replaced");
  await page.locator("#editor").focus();
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), "count count count\n");
  // From a field it is the browser's undo, which stays in the field.
  await page.locator(REPLACEMENT).focus();
  await page.keyboard.insertText("er");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await value(page), "count count count\n");
  assert.equal(await page.locator(REPLACEMENT).inputValue(), "recount");
});

it("Replace away from a match goes to the next one and changes nothing", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await select(page, 0);
  await page.locator(REPLACE).click();
  assert.equal(await value(page), SOURCE);
  const start = SOURCE.indexOf("count");
  assert.deepEqual(await selection(page), [start, start + 5]);
});

it("a click that comes before the paint of an edit acts on the code as it is", async (t) => {
  const page = await interview(t);
  await setBuffer(page, "count\n");
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("tally");
  for (const [button, code, range] of [
    ["#editor-find-next", "a count count\n", [8, 13]],
    [REPLACE, "a tally count\n", [8, 13]],
    [REPLACE_ALL, "a tally tally\n", [2, 2]],
  ]) {
    await setBuffer(page, "count\n");
    await page.evaluate((id) => {
      const editor = document.querySelector("#editor");
      editor.value = "a count count\n";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.setSelectionRange(2, 7);
      document.querySelector(id).click();
    }, button);
    assert.equal(await value(page), code, button);
    assert.deepEqual(await selection(page), range, button);
  }
});

it("Replace all leaves the caret beside the text it was in", async (t) => {
  const page = await interview(t);
  for (const [caret, after] of [
    [0, 0],
    // Inside the second match, then in the word past it.
    ["count + co".length, "n + n".length],
    ["count + count + to".length, "n + n + to".length],
  ]) {
    await setBuffer(page, "count + count + total + count");
    await find(page, "count");
    await page.locator(REPLACEMENT).fill("n");
    await select(page, caret);
    await page.locator(REPLACE_ALL).click();
    assert.equal(await value(page), "n + n + total + n");
    assert.deepEqual(await selection(page), [after, after], `from ${caret}`);
  }
});

it("searching sends nothing, and no match changes nothing", async (t) => {
  const page = await interview(t, { live: true });
  const sent = await sentBy(page, async () => {
    await find(page, "count");
    await page.locator("#editor-find-next").click();
    await page.locator("#editor-find-previous").click();
    await page.locator(QUERY).fill("absent");
    await page.locator(REPLACEMENT).fill("present");
    await page.locator("#editor-find-next").click();
    await page.locator("#editor-find-previous").click();
    await page.locator(REPLACE).click();
    await page.locator(REPLACE_ALL).click();
    await waitForText(page, STATUS, "No matches");
    await page.locator(QUERY).fill("");
    await page.locator(REPLACE_ALL).click();
    assert.equal(await page.locator(STATUS).textContent(), "", "no query");
  });
  assert.deepEqual(sent, []);
  assert.equal(await value(page), SOURCE);
});

it("Enter and Shift+Enter walk the matches and wrap, the current one in view", async (t) => {
  const page = await interview(t);
  await setBuffer(
    page,
    `count${"\n".repeat(200)}${" ".repeat(400)}count${"\n".repeat(200)}count`,
  );
  await find(page, "count");
  for (const [key, status] of [
    ["Enter", "2 of 3"],
    ["Enter", "3 of 3"],
    ["Enter", "1 of 3"],
    ["Shift+Enter", "3 of 3"],
    ["Shift+Enter", "2 of 3"],
  ]) {
    await page.locator(QUERY).press(key);
    await settled(page);
    assert.equal(await page.locator(STATUS).textContent(), status, key);
    assert.equal(await currentInView(page), true, key);
  }
  assert.equal(await focused(page), "editor-find-query");
  for (const [button, status] of [
    ["next", "3 of 3"],
    ["previous", "2 of 3"],
  ]) {
    await page.locator(`#editor-find-${button}`).click();
    assert.equal(await page.locator(STATUS).textContent(), status, button);
  }
  // Replacing goes on to the third match, and undoing it back to the second.
  await page.locator(REPLACE).click();
  await page.keyboard.press("Control+z");
  await settled(page);
  assert.equal(await currentInView(page), true, "undone in view");
  // From a caret between the first match and the second, and past the last.
  for (const [caret, key, status] of [
    [50, "Shift+Enter", "1 of 3"],
    [50, "Enter", "2 of 3"],
    [1e6, "Shift+Enter", "3 of 3"],
    [1e6, "Enter", "1 of 3"],
  ]) {
    await select(page, caret);
    await page.locator(QUERY).press(key);
    assert.equal(
      await page.locator(STATUS).textContent(),
      status,
      `${key} from ${caret}`,
    );
  }
});

it("the code stays still for a match already in view", async (t) => {
  const page = await interview(t);
  // Past the middle of the editor both ways, where centering would move it.
  await setBuffer(
    page,
    `${" ".repeat(60)}count${" ".repeat(300)}\n`.repeat(60),
  );
  await find(page, "count");
  const rows = await page.locator("#editor").evaluate((editor) => {
    const height = Number.parseFloat(getComputedStyle(editor).lineHeight);
    return Math.floor(editor.clientHeight / height);
  });
  assert.ok(rows > 10, `${rows} rows`);
  for (let row = 1; row < rows - 2; row++) await page.keyboard.press("Enter");
  await settled(page);
  assert.equal(await currentInView(page), true);
  assert.deepEqual(
    await page
      .locator("#editor")
      .evaluate((editor) => [editor.scrollLeft, editor.scrollTop]),
    [0, 0],
  );
});

it("a long name is shown whole where it fits, or from its start", async (t) => {
  const page = await interview(t);
  const name = "longest_increasing_subsequence";
  const pad = " ".repeat(200);
  await setBuffer(page, `${pad}${name}${pad}# end\n`);
  const place = () =>
    page.evaluate(() => {
      const [mark, editor] = ["#editor-marks .current", "#editor"].map(
        (selector) => document.querySelector(selector).getBoundingClientRect(),
      );
      return {
        start: mark.left - editor.left,
        middle: (mark.left + mark.right - editor.left - editor.right) / 2,
      };
    });
  await find(page, name);
  await settled(page);
  const { middle } = await place();
  assert.ok(Math.abs(middle) <= 1, `${middle}px off the middle`);
  await setBuffer(page, `${pad}${name.repeat(9)}${pad}# end\n`);
  await find(page, name.repeat(9));
  await settled(page);
  const { start } = await place();
  assert.ok(Math.abs(start) <= 1, `${start}px`);
});

it("the panel keeps the focus where setting a selection takes it", async (t) => {
  const page = await interview(t);
  await setBuffer(page, "count count count\n");
  await focusFollowsSelection(page);
  await page.locator("#editor").press("Control+f");
  await page.keyboard.type("count");
  assert.equal(await page.locator(QUERY).inputValue(), "count");
  await page.locator(REPLACEMENT).fill("n");
  await page.locator(REPLACE).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  assert.equal(await value(page), "n n count\n");
  await page.keyboard.press("Control+z");
  assert.equal(await focused(page), "editor-find-replace");
  assert.equal(await value(page), "n count count\n");
  await page.locator(REPLACE_ALL).focus();
  await page.keyboard.press("Enter");
  assert.equal(await focused(page), "editor-find-replace-all");
  assert.equal(await value(page), "n n n\n");
});

it("the count waits for a pause in typing", async (t) => {
  const page = await interview(t);
  await page.locator("#editor").press("Control+f");
  await listen(page);
  await page.clock.install();
  await pauseClock(page);
  await page.keyboard.type("coun");
  await page.clock.runFor(300);
  await page.keyboard.type("t");
  await page.clock.runFor(300);
  assert.deepEqual(await spoken(page), [], "no pause was long enough");
  await page.clock.runFor(200);
  assert.deepEqual(await spoken(page), ["1 of 9"]);
  await page.keyboard.type("zz");
  assert.equal(await page.locator(STATUS).textContent(), "", "the old count");
  await page.clock.runFor(1000);
  assert.deepEqual(await spoken(page), ["1 of 9", "No matches"]);
  assert.equal(await page.locator(STATUS).getAttribute("role"), "status");
});

it("a count that comes and goes leaves the editor where it is", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  const toolbar = () =>
    page.locator(".editor-toolbar").evaluate((bar) => bar.offsetHeight);
  await page.setViewportSize({ width: 1024, height: 768 });
  // The sidebar dragged wider, up to about half the window.
  for (let width = 380; width <= 500; width += 20) {
    await page.evaluate((px) => {
      document.documentElement.style.setProperty("--sidebar-width", px);
    }, `${width}px`);
    await page.locator(QUERY).fill("");
    const without = await toolbar();
    await page.locator(QUERY).fill("count");
    await page.locator(REPLACE_ALL).click();
    await waitForText(page, STATUS, "Replaced 9 matches.");
    assert.equal(await toolbar(), without, `${width}px`);
  }
});

it("beside a wide sidebar the panel is the toolbar's last row", async (t) => {
  const page = await interview(t);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--sidebar-width", "500px");
  });
  await page.locator("#editor").press("Control+f");
  const [panel, controls] = await page.evaluate(() =>
    ["#editor-find", ".editor-view-controls"].map((selector) =>
      document.querySelector(selector).getBoundingClientRect(),
    ),
  );
  assert.ok(panel.top >= controls.bottom, `${panel.top}, ${controls.bottom}`);
});

it("a step puts nothing new into the page around the code", async (t) => {
  // The browser restyles all of the code for a node put in beside it.
  const page = await interview(t);
  await find(page, "count");
  await waitForText(page, STATUS, "1 of 9");
  await page.evaluate(() => {
    window.__added = 0;
    new MutationObserver((changes) => {
      window.__added += changes.length;
    }).observe(document.querySelector(".editor-panel"), {
      childList: true,
      subtree: true,
    });
  });
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await settled(page);
  await waitForText(page, STATUS, "4 of 9");
  assert.equal(await page.evaluate(() => window.__added), 0);
});

it("the marks show with syntax highlighting switched off", async (t) => {
  const page = await interview(t, { query: "&editorHighlight=0" });
  await find(page, "nowhere");
  await settled(page);
  const without = await page.locator(".editor-stack").screenshot();
  await page.locator(QUERY).fill("count");
  await settled(page);
  const marked = await page.locator(".editor-stack").screenshot();
  assert.equal(await markCount(page), 9);
  assert.ok(!marked.equals(without));
});

it("forced colors keep the boxes, and the current match the heavier one", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  const outlines = () =>
    page.evaluate(() =>
      [".current", "mark:not(.current)"].map((mark) => {
        const style = getComputedStyle(
          document.querySelector(`#editor-marks ${mark}`),
        );
        return [style.outlineWidth, style.outlineColor];
      }),
    );
  const [current, other] = await outlines();
  assert.deepEqual([current[0], other[0]], ["3px", "1px"]);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ forcedColors: "active", colorScheme });
    const [[, outline]] = await outlines();
    const text = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "CanvasText";
      document.body.append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });
    assert.equal(outline, text, colorScheme);
    assert.equal(
      await page.evaluate(() =>
        Number(
          getComputedStyle(document.querySelector("#editor-marks")).zIndex,
        ),
      ),
      1,
      "over the backing of the text",
    );
    assert.deepEqual(
      await page.evaluate(() => {
        const layer = document.querySelector("#editor-marks");
        const { left, top } = layer.firstElementChild.getBoundingClientRect();
        return [
          getComputedStyle(layer).color,
          document.elementFromPoint(left + 2, top + 2).id,
        ];
      }),
      ["rgba(0, 0, 0, 0)", "editor"],
      "without text of its own, or a hold on the pointer",
    );
  }
});

it("the marks and the count follow the buffer", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await waitForText(page, STATUS, "1 of 9");
  await page.locator("#editor").focus();
  await settled(page);
  assert.equal(
    await page.locator(STATUS).textContent(),
    "1 of 9",
    "a repaint does not write the same count again",
  );
  await select(page, SOURCE.length);
  await page.keyboard.type("count");
  await waitForText(page, STATUS, "10 matches");
  assert.equal(await markCount(page), 10);
  // To the last row, which is empty behind the final newline, in the frame
  // that paints it.
  const scrolls = await page.evaluate(async () => {
    const editor = document.querySelector("#editor");
    editor.value = "count\n".repeat(200);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.scrollTop = editor.scrollHeight;
    await new Promise(requestAnimationFrame);
    return [editor, document.querySelector("#editor-marks")].map((layer) =>
      Math.round(layer.scrollTop),
    );
  });
  assert.ok(scrolls[0] > 0);
  assert.equal(scrolls[1], scrolls[0], "the marks follow to the bottom");
  await page.selectOption("#language-select", "javascript");
  await settled(page);
  assert.equal(
    await markCount(page),
    findMatches(await value(page), "count").length,
  );
  assert.equal(
    await page.locator("#editor-marks").getAttribute("aria-hidden"),
    "true",
  );
});

it("a locked editor disables replacing, and a focused button hands its focus on", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  const set = (lock, on) =>
    page.evaluate(
      ([lock, on]) => {
        document.querySelector("#editor")[lock] = on;
      },
      [lock, on],
    );
  const disabled = async () => [
    await page.locator(REPLACE).isDisabled(),
    await page.locator(REPLACE_ALL).isDisabled(),
  ];
  for (const lock of ["disabled", "readOnly"])
    for (const button of [REPLACE, REPLACE_ALL]) {
      await page.locator(button).focus();
      await set(lock, true);
      const name = `${lock} ${button}`;
      assert.deepEqual(await disabled(), [true, true], name);
      assert.equal(await focused(page), "editor-find-query", name);
      await set(lock, false);
      assert.deepEqual(await disabled(), [false, false], name);
    }
  await set("disabled", true);
  await page.locator(QUERY).press("Enter");
  assert.equal(await page.locator(STATUS).textContent(), "2 of 9", "search");
});

it("ending the interview with the panel open locks it", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.evaluate(() => document.querySelector("#end").click());
  const state = await page.evaluate(
    ([replace, all]) => {
      const buttons = [replace, all].map((id) => document.querySelector(id));
      return {
        // Ending leaves the textarea itself enabled, so the lock is the phase.
        editor: document.querySelector("#editor").disabled,
        buttons: buttons.map((button) => button.disabled),
      };
    },
    [REPLACE, REPLACE_ALL],
  );
  assert.deepEqual(state, { editor: false, buttons: [true, true] });
});

it("a report that arrives with the panel open locks it", async (t) => {
  const page = await interview(t, { live: true });
  await find(page, "count");
  await page.evaluate(() =>
    window.__handlers.DataReceived(
      new TextEncoder().encode(JSON.stringify({ summary: "Time is up." })),
      { identity: "interviewer-room", kind: "AGENT" },
      undefined,
      "report",
    ),
  );
  await page.waitForFunction(
    () => !document.querySelector("#report-modal").hidden,
  );
  assert.equal(await page.locator(REPLACE).isDisabled(), true);
  assert.equal(await page.locator(REPLACE_ALL).isDisabled(), true);
});

it("Escape closes the panel into the editor, where Tab still indents", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator(REPLACEMENT).focus();
  await page.keyboard.down("Escape");
  // Held: the repeats land in the editor, and are not a press made there.
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  assert.equal(await panelOpen(page), false);
  assert.equal(await focused(page), "editor");
  assert.equal(await markCount(page), 0);
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "editor");
  assert.notEqual(await value(page), SOURCE);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  assert.notEqual(
    await focused(page),
    "editor",
    "its own Escape arms the exit",
  );
});

it("a click on a button that takes no focus leaves the panel its keys", async (t) => {
  const page = await interview(t);
  // As in Safari, and in Firefox on macOS.
  await page.evaluate(() => {
    for (const button of document.querySelectorAll("#editor-find button"))
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const taker = button.parentElement.closest("[tabindex]");
        if (taker) taker.focus();
        else document.activeElement.blur();
      });
  });
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("tally");
  await page.locator(REPLACE_ALL).click();
  await page.keyboard.press("Control+z");
  assert.equal(await value(page), SOURCE);
  await page.keyboard.press("Escape");
  assert.equal(await panelOpen(page), false);
});

it("an undo the browser will not have stopped is the editor's to put right", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  const reached = await page.locator("#editor").evaluate((editor) => {
    let reached = false;
    editor.addEventListener("beforeinput", () => {
      reached = true;
    });
    editor.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyUndo",
        bubbles: true,
      }),
    );
    return reached;
  });
  assert.equal(reached, true);
  // And one in the query of a closed panel starts no search.
  await page.locator(QUERY).press("Escape");
  await select(page, 0);
  await page.locator(QUERY).evaluate((query) => {
    query.value = "seen";
    query.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.deepEqual(await selection(page), [0, 0]);
  assert.equal(await markCount(page), 0);
});

it("reopening the panel marks and counts the same query again", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator(REPLACEMENT).fill("recount");
  await page.locator(REPLACE_ALL).click();
  await page.keyboard.press("Escape");
  assert.equal(await panelOpen(page), false);
  await page.locator("#editor").press("Control+f");
  await waitForText(page, STATUS, "9 matches");
  assert.equal(await markCount(page), 9);
  // With the code scrolled in between, and no match selected.
  await setBuffer(page, "count\n".repeat(200));
  await page.locator(QUERY).press("Escape");
  await page.locator("#editor").evaluate((editor) => {
    editor.scrollTop = 1500;
  });
  await settled(page);
  await page.locator("#editor").press("Control+f");
  await settled(page);
  const scrolls = await page.evaluate(() =>
    ["#editor", "#editor-marks"].map(
      (layer) => document.querySelector(layer).scrollTop,
    ),
  );
  assert.ok(scrolls[0] > 0);
  assert.equal(scrolls[1], scrolls[0], "the marks are scrolled as the code is");
});

it("closing over a disabled editor keeps the focus on the page", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.evaluate(() => {
    document.querySelector("#editor").disabled = true;
  });
  await page.locator("#editor-find-close").click();
  assert.equal(await panelOpen(page), false);
  assert.equal(await focused(page), "language-select");
});

it("the completion list keeps its own Escape while the panel is open", async (t) => {
  const page = await interview(t);
  await find(page, "count");
  await page.locator("#editor").focus();
  await select(page, SOURCE.length);
  await page.keyboard.type("amou");
  await settled(page);
  await page.keyboard.press("Alt+Slash");
  assert.equal(await page.locator("#editor-completions").isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#editor-completions").isVisible(), false);
  assert.equal(await panelOpen(page), true);
  assert.equal(await focused(page), "editor");
});

it("the editor announces the platform's chord", async (t) => {
  for (const [platform, chord] of [
    ["Win32", "Control+F"],
    ["MacIntel", "Meta+F"],
  ]) {
    const page = await interview(t, { platform });
    const keys = await page
      .locator("#editor")
      .getAttribute("aria-keyshortcuts");
    assert.ok(keys.split(" ").includes(chord), `${platform}: ${keys}`);
  }
  const page = await interview(t);
  assert.match(
    await page.locator("#editor-completion-help").textContent(),
    /Ctrl\+F \(Cmd\+F on macOS\)/,
  );
  // As served, before the page knows its platform.
  const served = await page.evaluate(async () => {
    const html = await (await fetch(location.pathname)).text();
    return new DOMParser()
      .parseFromString(html, "text/html")
      .querySelector("#editor")
      .getAttribute("aria-keyshortcuts");
  });
  assert.equal(served, "Alt+/ Control+F Meta+F");
});
