// The whiteboard's pages: adding and switching them, what each upload of a
// page carries and in which order the uploads go out, the checkpoints of
// every page with ink, and the page controls themselves.

import { it } from "./suite.js";
import assert from "node:assert/strict";
import { MAX_PAGES, createReplayPages } from "../../web/whiteboard.js";
import {
  serveBoardPage,
  boardPage,
  inspect,
  uploadedAttributesSince,
  ops,
  draw,
  expectBoardUpload,
} from "./whiteboard-fixture.js";

serveBoardPage();

it("page navigation adds pages and sends the selected page and checkpoint image", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  const addPage = page.getByRole("button", { name: "Add page", exact: true });

  // The select sits in a visible "Page" label, so its options are numbers.
  assert.deepEqual(await selector.locator("option").allTextContents(), ["1"]);
  await draw(page);
  let uploads = await expectBoardUpload(page, 0, 1);
  const firstPage = await inspect(page);

  await addPage.click();
  assert.equal(await selector.inputValue(), "2");
  assert.equal((await inspect(page)).pageIndex, 1);
  assert.equal((await inspect(page)).pageCount, 2);
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.notEqual((await inspect(page)).image, firstPage.image);
  uploads = await expectBoardUpload(page, uploads, 0);

  await draw(page, 80);
  uploads = await expectBoardUpload(page, uploads, 1);
  const secondPage = await inspect(page);
  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  assert.equal(
    await page.evaluate(() => globalThis.boardTest.snapshot("repeat")),
    secondPage.jpeg,
  );
  uploads = await expectBoardUpload(page, uploads, 1);

  await selector.selectOption("1");
  assert.equal((await inspect(page)).strokes.length, 1);
  assert.equal((await inspect(page)).image, firstPage.image);
  uploads = await expectBoardUpload(page, uploads, 1);

  await selector.selectOption("2");
  assert.equal((await inspect(page)).strokes.length, 1);
  assert.equal((await inspect(page)).image, secondPage.image);
  uploads = await expectBoardUpload(page, uploads, 1);

  await selector.evaluate((select) => {
    select.value = "invalid";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.equal((await inspect(page)).pageIndex, 1);
  assert.equal(await selector.inputValue(), "2");
  assert.match(
    await page.locator("#board-page-status").textContent(),
    /unavailable/,
  );

  await page.locator("#board-text").click();
  await page.locator("#board").click({ position: { x: 150, y: 150 } });
  const draft = page.getByRole("textbox", { name: "Label text" });
  await draft.fill("keep this draft");
  await selector.selectOption("1");
  assert.equal(await selector.inputValue(), "2");
  assert.equal(await draft.inputValue(), "keep this draft");
  assert.match(
    await page.locator("#board-page-status").textContent(),
    /Confirm or cancel/,
  );
  await page.locator(".board-text-cancel").click();
  assert.equal(await page.locator("#board-page-status").textContent(), "");
  await page.locator("#board").click({ position: { x: 150, y: 150 } });
  await draft.fill("discard this draft");
  await selector.selectOption("1");
  assert.match(
    await page.locator("#board-page-status").textContent(),
    /Confirm or cancel/,
  );
  await draft.press("Escape");
  assert.equal(await page.locator("#board-page-status").textContent(), "");
  await selector.selectOption("1");
  assert.equal((await inspect(page)).pageIndex, 0);
  await expectBoardUpload(page, uploads, 1);
});

it("the whiteboard page selector border has at least 3:1 contrast", async (t) => {
  const ctx = await boardPage(t);
  const selector = ctx.page.getByRole("combobox", { name: "Whiteboard page" });
  assert.equal(await selector.count(), 1);
  const contrast = await selector.evaluate((node) => {
    const luminance = (color) => {
      const linear = (channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      };
      const [red, green, blue] = color.match(/\d+(?:\.\d+)?/g).map(Number);
      return (
        0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
      );
    };
    const border = luminance(getComputedStyle(node).borderTopColor);
    const background = luminance(getComputedStyle(node).backgroundColor);
    return (
      (Math.max(border, background) + 0.05) /
      (Math.min(border, background) + 0.05)
    );
  });
  assert.ok(contrast >= 3, `page selector border contrast is ${contrast}:1`);
});

it("page switching records settled operations before selecting the next page", async (t) => {
  const { page, events } = await boardPage(t);
  const addPage = page.getByRole("button", { name: "Add page", exact: true });
  assert.equal(await addPage.count(), 1);

  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await draw(page);
  assert.equal(
    await page.evaluate(() => globalThis.boardTest.settling()),
    true,
  );
  const before = await page.evaluate(() => globalThis.boardTest.uploads.length);

  await addPage.click();
  assert.equal((await inspect(page)).pageIndex, 1);
  await page.clock.runFor(1000);
  await page.waitForFunction(() => globalThis.recordedBoardOps >= 1);
  assert.equal(ops(events).filter((op) => op.op === "stroke").length, 1);

  // The page being left is uploaded with its unsettled stroke before the new
  // page, or the interviewer never sees that stroke until the candidate
  // returns to it.
  await page.waitForFunction((before) => {
    const uploads = globalThis.boardTest.uploads.slice(before);
    return uploads.length >= 2 && uploads.every((upload) => upload.closed);
  }, before);
  const sent = await uploadedAttributesSince(page, before, ["strokes", "page"]);
  assert.deepEqual(sent, [
    ["1", undefined],
    ["0", "1"],
  ]);
});

it("a recording replays each page on its own", async (t) => {
  const { page, events } = await boardPage(t);
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 80);
  await page.locator("#board-clear").click();
  await page.waitForFunction(() => globalThis.recordedBoardOps >= 3);

  // The recording as the replay page and the template read it: clearing page
  // 2 leaves page 1, and the page on screen at the end is the blank page 2.
  const boards = events.filter((event) => event.kind === "board");
  assert.ok(
    boards.some(({ payload }) => payload.page === 1 && !payload.ops.length),
    "the switch to the blank page is recorded as an event of its own",
  );
  const replay = createReplayPages();
  for (const event of boards) replay.apply(event.payload);
  assert.equal(replay.page(), 1);
  assert.equal(replay.shown().strokes().length, 0);
  replay.apply({ ops: [], page: 0 });
  assert.equal(replay.shown().strokes().length, 1);
});

it("page Undo, Redo and Clear retain independent histories", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  const addPage = page.getByRole("button", { name: "Add page", exact: true });
  let uploads = 0;
  assert.equal(await selector.count(), 1);
  assert.equal(await addPage.count(), 1);

  await draw(page);
  uploads = await expectBoardUpload(page, uploads, 1);
  await page.locator("#board-undo").click();
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.equal((await inspect(page)).canRedo, true);
  uploads = await expectBoardUpload(page, uploads, 0);

  await addPage.click();
  uploads = await expectBoardUpload(page, uploads, 0);
  await draw(page, 80);
  uploads = await expectBoardUpload(page, uploads, 1);
  await page.locator("#board-undo").click();
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.equal((await inspect(page)).canRedo, true);
  await page.locator("#board-redo").click();
  assert.equal((await inspect(page)).strokes.length, 1);
  await page.locator("#board-clear").click();
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.equal((await inspect(page)).canRedo, false);
  uploads = await expectBoardUpload(page, uploads, 0);

  await selector.selectOption("1");
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.equal((await inspect(page)).canRedo, true);
  await page.locator("#board-redo").click();
  assert.equal((await inspect(page)).strokes.length, 1);
  await page.locator("#board-clear").click();
  assert.equal((await inspect(page)).strokes.length, 0);
  await page.locator("#board-undo").click();
  assert.equal((await inspect(page)).strokes.length, 1);
  uploads = await expectBoardUpload(page, uploads, 1);

  await selector.selectOption("2");
  assert.equal((await inspect(page)).strokes.length, 0);
  assert.equal((await inspect(page)).canRedo, false);
  await page.locator("#board-undo").click();
  assert.equal((await inspect(page)).strokes.length, 1);
  await expectBoardUpload(page, uploads, 1);
  await selector.selectOption("1");
  assert.equal((await inspect(page)).strokes.length, 1);
});

// A held Enter clicks a button again on every repeat, and a page cannot be
// removed, so one press adds one page however long the key is held.
it("holding Enter on Add page adds one page", async (t) => {
  const { page } = await boardPage(t);
  await page.getByRole("button", { name: "Add page", exact: true }).focus();
  // The second press of a key still held is sent as a repeat.
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  const { pageCount, pageIndex } = await inspect(page);
  assert.deepEqual([pageCount, pageIndex], [2, 1]);
});

it("page controls announce and enforce the MAX_PAGES limit", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  const addPage = page.getByRole("button", { name: "Add page", exact: true });
  assert.equal(await selector.count(), 1);
  assert.equal(await addPage.count(), 1);
  assert.equal(await addPage.getAttribute("title"), null);

  await addPage.focus();
  for (let count = 1; count < MAX_PAGES; count += 1)
    await page.keyboard.press("Enter");
  assert.equal((await inspect(page)).pageCount, MAX_PAGES);
  assert.equal(await selector.locator("option").count(), MAX_PAGES);
  assert.equal(await addPage.isDisabled(), true);
  // The last page disables the button that made it, so focus moves to the
  // board rather than dropping to the page and taking the shortcuts with it.
  assert.equal((await inspect(page)).focus, "board");
  assert.match(
    await page.locator("#board-page-status").textContent(),
    new RegExp(`^Maximum of ${MAX_PAGES} pages reached\\.$`),
  );
  // The limit stays on the disabled button, off the canvas.
  assert.equal(
    await addPage.getAttribute("title"),
    `Maximum of ${MAX_PAGES} pages reached.`,
  );

  await page.evaluate(() => globalThis.boardTest.addPage());
  assert.equal((await inspect(page)).pageCount, MAX_PAGES);
  assert.equal(await selector.locator("option").count(), MAX_PAGES);
  // A refused add says what the last add did.
  assert.match(
    await page.locator("#board-page-status").textContent(),
    new RegExp(`^Maximum of ${MAX_PAGES} pages reached\\.$`),
  );
  // Cancelling a draft that held the page brings the limit back at once.
  await page.locator("#board-text").click();
  await page.locator("#board").click({ position: { x: 150, y: 150 } });
  await page.getByRole("textbox", { name: "Label text" }).fill("draft");
  await selector.selectOption("1");
  assert.match(
    await page.locator("#board-page-status").textContent(),
    /Confirm or cancel/,
  );
  await page.locator(".board-text-cancel").click();
  assert.match(
    await page.locator("#board-page-status").textContent(),
    new RegExp(`^Maximum of ${MAX_PAGES} pages reached\\.$`),
  );
  await page.getByRole("button", { name: "Black pen", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // The status floats over the board, so the next stroke clears the limit
  // rather than leave it over the canvas for the rest of the interview.
  await draw(page);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  assert.equal(await page.locator("#board-page-status").textContent(), "");
  assert.equal(
    await addPage.getAttribute("title"),
    `Maximum of ${MAX_PAGES} pages reached.`,
  );
  // A draft closed with no refusal showing leaves the status clear.
  await page.locator("#board-text").click();
  await page.locator("#board").click({ position: { x: 200, y: 200 } });
  await page.locator(".board-text-cancel").click();
  assert.equal(await page.locator("#board-page-status").textContent(), "");
  await page.getByRole("button", { name: "Black pen", exact: true }).click();

  // A live region whose text node is replaced may be read again, so a later
  // stroke must leave the unchanged status alone.
  await page.evaluate(() => {
    globalThis.statusWrites = 0;
    new MutationObserver((records) => {
      globalThis.statusWrites += records.length;
    }).observe(document.querySelector("#board-page-status"), {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await draw(page, 40);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  assert.ok((await inspect(page)).strokes.length > 1);
  assert.equal(await page.evaluate(() => globalThis.statusWrites), 0);
});

it("Add page says which page it added", async (t) => {
  const { page } = await boardPage(t);
  const addPage = page.getByRole("button", { name: "Add page", exact: true });
  const status = page.locator("#board-page-status");
  // Focus stays on Add page and the new page is blank, so without a word a
  // screen reader hears nothing happen.
  await addPage.click();
  assert.equal(await status.textContent(), "Page 2 added.");
  await draw(page);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  assert.equal(await status.textContent(), "");
  await addPage.focus();
  await page.keyboard.press("Enter");
  assert.equal(await status.textContent(), "Page 3 added.");
});

// A page message in the toolbar's flow wrapped it onto one more row at some
// widths, and cleared by the next `pointerdown` moved the canvas back under a
// stroke whose first point was already taken, so the stroke jumped by a row.
it("a page message floats over the board instead of moving it", async (t) => {
  for (const width of [390, 700, 1024, 1440]) {
    const { page } = await boardPage(t, false, 1, { width, height: 1000 });
    const canvas = page.locator("#board");
    const status = page.locator("#board-page-status");
    const top = () =>
      canvas.evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const before = await top();

    await page.getByRole("button", { name: "Add page", exact: true }).click();
    assert.equal(await status.textContent(), "Page 2 added.");
    assert.equal(await top(), before, `after Add page at ${width}px`);

    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    assert.equal(await status.textContent(), "");
    assert.equal(await top(), before, `after pointerdown at ${width}px`);
    await page.mouse.up();

    await page.locator("#board-text").click();
    await canvas.click({ position: { x: 150, y: 150 } });
    await page.getByRole("textbox", { name: "Label text" }).fill("draft");
    await page
      .getByRole("combobox", { name: "Whiteboard page" })
      .selectOption("1");
    assert.equal(
      await status.textContent(),
      "Confirm or cancel the text label before changing pages.",
    );
    assert.equal(await top(), before, `after a refusal at ${width}px`);
    await page.close();
  }
});

it("a page refusal repeated word for word is announced again", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.locator("#board-text").click();
  await page.locator("#board").click({ position: { x: 150, y: 150 } });
  await page.getByRole("textbox", { name: "Label text" }).fill("draft");
  const refusal = "Confirm or cancel the text label before changing pages.";
  await selector.selectOption("1");
  assert.equal(await page.locator("#board-page-status").textContent(), refusal);

  await page.evaluate(() => {
    globalThis.statusTexts = [];
    const status = document.querySelector("#board-page-status");
    new MutationObserver(() => {
      globalThis.statusTexts.push(status.textContent);
    }).observe(status, { childList: true, characterData: true, subtree: true });
  });
  await selector.selectOption("1");
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  // A live region speaks only when its text changes.
  assert.deepEqual(await page.evaluate(() => globalThis.statusTexts), [
    "",
    refusal,
  ]);
  assert.equal((await inspect(page)).pageIndex, 1);

  // A draft closed before that frame takes the refusal's reason with it.
  await page.evaluate(() => {
    const select = document.querySelector("#board-page-select");
    select.value = "1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector(".board-text-cancel").click();
  });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  assert.equal(await page.locator("#board-page-status").textContent(), "");
});

it("page switching and adding follow the board's editing restrictions", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  const addPage = page.getByRole("button", { name: "Add page", exact: true });
  await addPage.click();
  assert.deepEqual(
    [(await inspect(page)).pageCount, (await inspect(page)).pageIndex],
    [2, 1],
  );

  // Disabled controls are what the candidate sees; the forced change and add
  // are what the handlers refuse when something reaches them anyway.
  const expectRefused = async (label) => {
    assert.equal(await selector.isDisabled(), true, label);
    assert.equal(await addPage.isDisabled(), true, label);
    await selector.evaluate((select) => {
      select.value = "1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.evaluate(() => globalThis.boardTest.addPage());
    const state = await inspect(page);
    assert.deepEqual([state.pageCount, state.pageIndex], [2, 1], label);
    assert.equal(await selector.inputValue(), "2", label);
  };

  for (const kind of ["not-ready", "before-start", "behavioral", "ended"]) {
    // A lock that disables the focused page control hands focus to the board
    // rather than dropping it to the page.
    for (const control of [selector, addPage]) {
      await page.evaluate(() => globalThis.boardTest.lock("live"));
      await control.focus();
      const id = await control.evaluate((node) => node.id);
      await page.evaluate(() => globalThis.boardTest.lock("live"));
      assert.equal((await inspect(page)).focus, id, kind);
      await page.evaluate((kind) => globalThis.boardTest.lock(kind), kind);
      assert.equal((await inspect(page)).focus, "board", kind);
    }
    await expectRefused(kind);
  }
  // The round change the agent announces takes the same path.
  for (const control of [selector, addPage]) {
    await page.evaluate(() => globalThis.boardTest.lock("live"));
    await control.focus();
    await page.evaluate(() => globalThis.boardTest.behavioralRound());
    assert.equal(await selector.isDisabled(), true);
    assert.equal((await inspect(page)).focus, "board");
  }
  await page.evaluate(() => globalThis.boardTest.lock("live"));
  assert.equal(await selector.isDisabled(), false);
  // A lock leaves focus outside the board where it was, even on a control
  // the same round change disables, as it does the editor and Run.
  await page.locator("#end").focus();
  await page.evaluate(() => globalThis.boardTest.lock("behavioral"));
  assert.equal((await inspect(page)).focus, "end");
  // Read in the task that disables it: Chromium drops focus from a disabled
  // element at its next rendering update, which a later call can land after.
  const kept = await page.evaluate(() => {
    document.querySelector("#end").disabled = true;
    globalThis.boardTest.lock("live");
    return document.activeElement?.id;
  });
  assert.equal(kept, "end");
  await page.evaluate(() => {
    document.querySelector("#end").disabled = false;
  });

  const box = await page.locator("#board").boundingBox();
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 70, { steps: 3 });
  assert.equal((await inspect(page)).drawing, true);
  await expectRefused("mid-stroke");
  await page.mouse.up();
  assert.equal(await selector.isDisabled(), false);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
});
