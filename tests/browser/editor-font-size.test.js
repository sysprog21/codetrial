// Run with: node --test tests/browser/editor-font-size.test.js
//
// The code font size is a candidate's choice kept between visits. What can
// break is the agreement between the textarea, its overlays and the gutter: one
// layer at a different size or offset and the caret drifts away from the glyphs
// it edits, so every offered size is checked in a real browser.

import assert from "node:assert/strict";

import { DEFAULT_RUNTIME_CONFIG } from "./source.js";
import { browserSuite, it, openPage, gotoInterview } from "./suite.js";

browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

/// Out from behind the media preflight, which covers the toolbar until a device
/// check clears it. Hidden rather than reached through with a scripted click,
/// so the clicks below still have to land on the buttons a candidate sees.
/// Waits on the placeholder `init()` sets, not on static markup, so the stored
/// size has been applied and the buttons have their handlers.
async function openEditor(page) {
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await page.evaluate(() => {
    document.querySelector("#audio-check").hidden = true;
  });
}

/// Four-digit line numbers, which the gutter is tightest for at the smallest
/// size. Refilled after every reload, because the buffer is not kept. Set with
/// one input event rather than `page.fill`, which takes half a minute to type
/// this many lines.
const fillLongBuffer = (page, endOf = () => "") =>
  page.evaluate(
    (lines) => {
      const editor = document.querySelector("#editor");
      editor.value = lines.join("\n");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    },
    Array.from({ length: 1200 }, (_, i) => `x = ${i}${endOf(i)}`),
  );

/// The long buffer with every hundredth line too long to fit, and the find
/// panel open on text that stands on both sides of the wrap. The emoji come
/// from a font of their own, at a width the code font does not set.
async function markLongBuffer(page) {
  await fillLongBuffer(page, (i) =>
    i % 100 ? "" : `  # ${"\u{1f600} word ".repeat(40)}x = 1`,
  );
  await page.locator("#editor").press("ControlOrMeta+f");
  await page.locator("#editor-find-query").fill("x = 1");
}

/// How far any find mark stands from the same text in the highlight, in px,
/// with the textarea scrolled and the layers left to follow it.
const marksDrift = (page) =>
  page.evaluate(async () => {
    const editor = document.querySelector("#editor");
    editor.scrollTop = editor.scrollHeight / 2;
    editor.scrollLeft = 300;
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
    const texts = document.createTreeWalker(
      document.querySelector("#editor-highlight"),
      NodeFilter.SHOW_TEXT,
    );
    let node = texts.nextNode();
    let offset = 0;
    let from = 0;
    let drift = 0;
    const marks = document.querySelectorAll("#editor-marks mark");
    for (const mark of marks) {
      const at = editor.value.indexOf("x = 1", from);
      from = at + 5;
      while (offset + node.length <= at) {
        offset += node.length;
        node = texts.nextNode();
      }
      const glyph = document.createRange();
      glyph.setStart(node, at - offset);
      glyph.setEnd(node, at - offset + 1);
      const [a] = glyph.getClientRects();
      const [b] = mark.getClientRects();
      drift = Math.max(drift, Math.abs(a.left - b.left));
      drift = Math.max(drift, Math.abs(a.top - b.top));
    }
    const scrolled = [editor.scrollTop, editor.scrollLeft];
    return { marks: marks.length, drift, scrolled };
  });

const editorMetrics = (page) =>
  page.evaluate(() => {
    const layers = [
      "#editor",
      "#editor-highlight",
      "#editor-lines",
      "#editor-marks",
    ].map((id) => document.querySelector(id));
    const [editor, , gutter, marks] = layers;
    return {
      wrap: editor.parentElement.classList.contains("wrap"),
      marksLeft: marks.getBoundingClientRect().left,
      sizes: layers.map((node) => getComputedStyle(node).fontSize),
      lineHeights: layers.map((node) => getComputedStyle(node).lineHeight),
      gutterRight: gutter.getBoundingClientRect().right,
      editorLeft: editor.getBoundingClientRect().left,
      highlightLeft: document
        .querySelector("#editor-highlight")
        .getBoundingClientRect().left,
      gutterOverflows: gutter.scrollWidth > gutter.clientWidth,
      smallerDisabled:
        document
          .querySelector("#editor-font-smaller")
          .getAttribute("aria-disabled") === "true",
      largerDisabled:
        document
          .querySelector("#editor-font-larger")
          .getAttribute("aria-disabled") === "true",
      focused: document.activeElement?.id ?? "",
      stored: localStorage.getItem("codetrial:editorFontSize"),
    };
  });

function assertLayersAgree(metrics, label) {
  assert.equal(new Set(metrics.sizes).size, 1, `${label}: ${metrics.sizes}`);
  assert.equal(
    new Set(metrics.lineHeights).size,
    1,
    `${label}: ${metrics.lineHeights}`,
  );
  assert.equal(metrics.editorLeft, metrics.highlightLeft, label);
  assert.equal(metrics.editorLeft, metrics.marksLeft, label);
  // Wrapping puts the gutter away.
  if (metrics.wrap) return;
  assert.equal(metrics.editorLeft, metrics.gutterRight, label);
  assert.equal(metrics.gutterOverflows, false, `${label}: gutter overflows`);
}

/// Clicks once per expected size rather than until the button disables, so a
/// button that stops stepping or never disables fails here instead of
/// clicking until CI times out.
async function stepThrough(page, direction, sizes) {
  const disabled = `${direction}Disabled`;
  for (const [index, size] of sizes.entries()) {
    await page.click(`#editor-font-${direction}`);
    const metrics = await editorMetrics(page);
    assert.equal(metrics.sizes[0], size, `${direction} to ${size}`);
    assertLayersAgree(metrics, `${direction} ${size}`);
    const { marks, drift, scrolled } = await marksDrift(page);
    const label = `wrap ${metrics.wrap}, ${size}`;
    // 1, 10 to 19, 100 to 199, 1000 to 1199 and the twelve long lines' ends.
    assert.equal(marks, 323, label);
    assert.ok(drift < 0.5, `${label}: a mark is ${drift}px off its text`);
    assert.ok(scrolled[0] > 0, `${label}: scrolled down`);
    assert.equal(scrolled[1] > 0, !metrics.wrap, `${label}: scrolled across`);
    assert.equal(
      metrics[disabled],
      index === sizes.length - 1,
      `${direction} at ${size}: disabled only at the end of the ladder`,
    );
    assert.equal(
      metrics.focused,
      `editor-font-${direction}`,
      `${direction} at ${size}: focus stays on the button`,
    );
  }
}

it("every offered code font size keeps the editor layers in line, and is remembered", async (t) => {
  const page = await openPage(t);
  await gotoInterview(page);
  await openEditor(page);
  await fillLongBuffer(page);

  const initial = await editorMetrics(page);
  assert.equal(initial.sizes[0], "14px", "0.875rem unless changed");
  assert.equal(initial.smallerDisabled, false);
  assert.equal(initial.largerDisabled, false);
  assertLayersAgree(initial, "default");

  await markLongBuffer(page);
  await stepThrough(page, "larger", ["16px", "18px", "20px", "24px"]);

  await page.reload({ waitUntil: "domcontentloaded" });
  await openEditor(page);
  await fillLongBuffer(page);
  const returning = await editorMetrics(page);
  assert.equal(returning.sizes[0], "24px", "the choice is remembered");
  assert.equal(returning.largerDisabled, true);

  const down = ["20px", "18px", "16px", "14px", "12px"];
  await markLongBuffer(page);
  await stepThrough(page, "smaller", down);
  await page.click("#editor-wrap-toggle");
  await stepThrough(page, "larger", ["14px", "16px", "18px", "20px", "24px"]);
  await stepThrough(page, "smaller", down);

  await page.click("#editor-font-larger");
  const back = await editorMetrics(page);
  assert.equal(back.sizes[0], "14px");
  assert.equal(back.stored, null, "the default is stored as no preference");
});

it("a stored size the page does not offer falls back to the default", async (t) => {
  const page = await openPage(t);
  await page.addInitScript(() =>
    localStorage.setItem("codetrial:editorFontSize", "9"),
  );
  await gotoInterview(page);
  await openEditor(page);
  const metrics = await editorMetrics(page);
  assert.equal(metrics.sizes[0], "14px");
  assertLayersAgree(metrics, "fallback");
});

// The repaint waits for the next frame and a scroll event does not, so Enter
// at the bottom scrolls the textarea while the overlay still holds the old
// text: its scrollTop clamps to the old height, and every row would sit one
// above its code until something scrolled again. Headless Chromium does not
// scroll a textarea to its caret, so the scroll a real browser makes is made
// here, between the input and the frame that paints it.
it("a scroll before the repaint leaves the overlay on its rows", async (t) => {
  const page = await openPage(t);
  await gotoInterview(page);
  await openEditor(page);
  await fillLongBuffer(page);
  for (let line = 0; line < 3; line += 1) {
    const scroll = await page.evaluate(
      () =>
        new Promise((settled) => {
          const editor = document.querySelector("#editor");
          editor.value += "\n";
          editor.dispatchEvent(new Event("input", { bubbles: true }));
          editor.scrollTop = editor.scrollHeight;
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              settled(
                ["#editor", "#editor-highlight", "#editor-lines"].map(
                  (id) => document.querySelector(id).scrollTop,
                ),
              ),
            ),
          );
        }),
    );
    assert.deepEqual(scroll.slice(1), [scroll[0], scroll[0]], `line ${line}`);
  }
});

it("the active line highlight tracks the caret and clears on blur or selection", async (t) => {
  const page = await openPage(t);
  await gotoInterview(page);
  await openEditor(page);
  await fillLongBuffer(page);

  const activeLine = () =>
    page.evaluate(() =>
      document
        .querySelector("#editor")
        .parentElement.style.getPropertyValue("--active-line"),
    );

  const expectActiveLine = async (expected, message) => {
    await page.waitForFunction(
      (exp) =>
        document
          .querySelector("#editor")
          .parentElement.style.getPropertyValue("--active-line") === exp,
      expected,
    );

    assert.equal(await activeLine(), expected, message);
  };

  await page.focus("#editor");
  await page.evaluate(() => {
    const editor = document.querySelector("#editor");
    editor.setSelectionRange(0, 0);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await expectActiveLine("0", "highlight initializes at line 0");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expectActiveLine(
    "2",
    "highlight tracks a collapsed caret moved by the keyboard",
  );

  await page.evaluate(() => {
    document.querySelector("#editor").scrollBy(0, 10);
  });

  const scrollStyles = await page.evaluate(() => {
    const hlStyle = window.getComputedStyle(
      document.querySelector("#editor-highlight"),
    );
    const gutterStyle = window.getComputedStyle(
      document.querySelector("#editor-lines"),
    );
    return {
      hlImage: hlStyle.backgroundImage,
      hlAttachment: hlStyle.backgroundAttachment,
      gutterImage: gutterStyle.backgroundImage,
      gutterAttachment: gutterStyle.backgroundAttachment,
    };
  });

  assert.ok(
    scrollStyles.hlImage.includes("linear-gradient"),
    "editor highlight has gradient",
  );
  assert.equal(
    scrollStyles.hlAttachment,
    "local",
    "editor highlight scrolls locally",
  );
  assert.ok(
    scrollStyles.gutterImage.includes("linear-gradient"),
    "gutter highlight has gradient",
  );
  assert.equal(
    scrollStyles.gutterAttachment,
    "local",
    "gutter highlight scrolls locally",
  );

  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await expectActiveLine("", "highlight clears on a range selection");

  await page.keyboard.press("ArrowRight");
  await expectActiveLine("2", "highlight restores when selection collapses");

  await page.evaluate(() => {
    document.querySelector("#editor").blur();
    document.dispatchEvent(new Event("selectionchange"));
  });
  await expectActiveLine("", "highlight clears when the editor loses focus");
});
