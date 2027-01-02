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
  snapshotSize,
  imageSize,
  uploadImage,
  ops,
  draw,
  expectBoardUpload,
  openTwoPages,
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
  uploads = await expectBoardUpload(page, uploads, 0, 1);

  await draw(page, 80);
  uploads = await expectBoardUpload(page, uploads, 1, 1);
  const secondPage = await inspect(page);
  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  // Both pages hold ink, so the checkpoint shows both; the page on screen
  // still goes out after it.
  uploads = await expectBoardUpload(page, uploads, 1, 1);
  assert.notEqual(
    await page.evaluate(() => globalThis.boardTest.snapshot("repeat")),
    secondPage.jpeg,
  );
  assert.deepEqual(await snapshotSize(page, "repeat"), imageSize(2));

  await selector.selectOption("1");
  assert.equal((await inspect(page)).strokes.length, 1);
  assert.equal((await inspect(page)).image, firstPage.image);
  uploads = await expectBoardUpload(page, uploads, 1, 1);

  await selector.selectOption("2");
  assert.equal((await inspect(page)).strokes.length, 1);
  assert.equal((await inspect(page)).image, secondPage.image);
  uploads = await expectBoardUpload(page, uploads, 1, 1);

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
  await expectBoardUpload(page, uploads, 1, 1);
});

// Repeat can be recorded after the candidate has moved to a blank page, with
// the restatement on the page before it, and the report credits writing only
// when the Repeat image shows it: the checkpoint shows every page with ink,
// and the interviewer is still sent the page on screen beside it.
it("a checkpoint shows every page with ink and the page on screen still goes out", async (t) => {
  const { page } = await boardPage(t);
  await draw(page);
  let uploads = await expectBoardUpload(page, 0, 1);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  uploads = await expectBoardUpload(page, uploads, 0, 1);
  const blank = await inspect(page);

  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  const afterRepeat = await expectBoardUpload(page, uploads, 0, 1);
  const keys = ["checkpoint", "taken", "strokes", "other_strokes", "page"];
  assert.deepEqual(await uploadedAttributesSince(page, uploads, keys), [
    ["repeat", "1", "0", "1", "1"],
    [undefined, undefined, "0", "1", "1"],
  ]);
  const repeat = await page.evaluate(() =>
    globalThis.boardTest.snapshot("repeat"),
  );
  assert.notEqual(repeat, blank.jpeg, "not the blank page on screen");
  assert.equal(await uploadImage(page, uploads), repeat);
  assert.deepEqual(await snapshotSize(page, "repeat"), imageSize(1));

  await draw(page, 80);
  uploads = await expectBoardUpload(page, afterRepeat, 1, 1);
  await page.evaluate(() =>
    globalThis.boardTest.checkpoint(["repeat", "example"]),
  );
  await expectBoardUpload(page, uploads, 1, 1);
  assert.equal(
    await uploadImage(page, uploads),
    await page.evaluate(() => globalThis.boardTest.snapshot("example")),
  );
  assert.deepEqual(await snapshotSize(page, "example"), imageSize(2));
});

// Steps recorded together send the page on screen once after their images:
// a reconnect can deliver every coding step at once, and the agent reads only
// so many board streams.
it("steps recorded together send the page on screen once", async (t) => {
  const { page } = await boardPage(t);
  await draw(page);
  let uploads = await expectBoardUpload(page, 0, 1);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  uploads = await expectBoardUpload(page, uploads, 0, 1);

  await page.evaluate(() =>
    globalThis.boardTest.checkpoint(["repeat", "example", "algorithm"]),
  );
  await expectBoardUpload(page, uploads, 0, 1);
  assert.deepEqual(
    await uploadedAttributesSince(page, uploads, ["checkpoint", "taken"]),
    [
      ["repeat", "1"],
      ["example", "2"],
      ["algorithm", "3"],
      [undefined, undefined],
    ],
  );
});

// With ink on the page on screen alone, a checkpoint is that page and nothing
// goes out beside it, as before there were pages.
it("a checkpoint with ink on the page on screen alone is that page", async (t) => {
  const { page } = await boardPage(t);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  let uploads = await expectBoardUpload(page, 0, 0);
  await draw(page);
  uploads = await expectBoardUpload(page, uploads, 1);
  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  await expectBoardUpload(page, uploads, 1);
  assert.deepEqual(
    await uploadedAttributesSince(page, uploads, ["checkpoint"]),
    [["repeat"]],
  );
  assert.equal(
    await page.evaluate(() => globalThis.boardTest.snapshot("repeat")),
    (await inspect(page)).jpeg,
  );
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
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "other_strokes",
    "page",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined, undefined],
    ["0", "1", "1"],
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

it("a page left while the room is down is sent when it comes back", async (t) => {
  const { page } = await boardPage(t);
  const before = await page.evaluate(() => {
    globalThis.boardTest.disconnect();
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  assert.equal(
    await page.evaluate(() => globalThis.boardTest.uploads.length),
    before,
    "nothing goes out while the room is down",
  );

  // The reconnect sends the first page as it was left, then the page on
  // screen: that page alone would leave the first page's stroke unseen.
  await page.evaluate(() => globalThis.boardTest.reconnect());
  await page.waitForFunction((before) => {
    const uploads = globalThis.boardTest.uploads.slice(before);
    return uploads.length >= 2 && uploads.every((upload) => upload.closed);
  }, before);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, ["strokes", "page"]);
  assert.deepEqual(sent, [
    ["1", undefined],
    ["0", "1"],
  ]);
});

it("an ended interview sends the final board without the pages held before it", async (t) => {
  const { page } = await boardPage(t);
  const before = await page.evaluate(() => {
    globalThis.boardTest.disconnect();
    return globalThis.boardTest.uploads.length;
  });
  // The first page is held while the room is down, and the interview ends
  // on the second. Only the checkpoints and the final board reach the report,
  // so a held page sent after the end only holds the final board back behind
  // it, past the wait `end_interview` gives the boards.
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 80);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await page.evaluate(() => globalThis.boardTest.end());
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  await page.evaluate(() => globalThis.boardTest.reconnect());
  await page.waitForFunction((before) => {
    const uploads = globalThis.boardTest.uploads.slice(before);
    return uploads.length >= 1 && uploads.every((upload) => upload.closed);
  }, before);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, ["page"]);
  assert.deepEqual(sent, [["1"]]);
});

it("ending while held pages go out sends no held page after the end", async (t) => {
  const { page } = await boardPage(t);
  await page.evaluate(() => globalThis.boardTest.disconnect());
  // The first two pages are held while the room is down, and the third is on
  // screen when it comes back.
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 80);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 120);
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // The first held page is still uploading when the candidate ends.
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    globalThis.boardTest.reconnect();
    return globalThis.boardTest.uploads.length;
  });
  await page.evaluate(() => globalThis.boardTest.end());
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  // The held page already uploading finishes; the other is dropped, and so is
  // the board the reconnect queued before the end, so the final board follows.
  const sent = await uploadedAttributesSince(page, before, ["page"]);
  assert.deepEqual(sent, [[undefined], ["2"]]);
});

it("flipping pages behind a slow upload sends only each page's newest board", async (t) => {
  const { page } = await boardPage(t);
  await openTwoPages(page);

  // While a write is held, each switch captures the page it lands on; only
  // the last capture of each page is still the board as it is.
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    const before = globalThis.boardTest.uploads.length;
    for (const index of [0, 1, 0, 1]) globalThis.boardTest.select(index);
    return before;
  });
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  const sent = await uploadedAttributesSince(page, before, [
    "page",
    "captured",
  ]);
  assert.deepEqual(
    sent.map(([index]) => index),
    [undefined, "1"],
  );
  assert.ok(Number(sent[0][1]) < Number(sent[1][1]), JSON.stringify(sent));
});

it("a newer capture of a page that yields no image does not drop the one before it", async (t) => {
  const { page } = await boardPage(t);
  await openTwoPages(page, { inkSecond: false });

  // The last switch back to the first page captures nothing, as a canvas that
  // fails to encode does, so the capture before it is still the page's board.
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    const before = globalThis.boardTest.uploads.length;
    globalThis.boardTest.select(0);
    globalThis.boardTest.select(1);
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      done(null);
    };
    globalThis.boardTest.select(0);
    return before;
  });
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(await uploadedAttributesSince(page, before, ["page"]), [
    [undefined],
    ["1"],
  ]);
});

it("a checkpoint taken behind a slow upload does not replace the board of its page", async (t) => {
  const { page } = await boardPage(t);
  await openTwoPages(page, { inkSecond: false });

  // The checkpoint is filed apart from the board on screen, so the switch to
  // the first page still has to reach the interviewer.
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    const before = globalThis.boardTest.uploads.length;
    globalThis.boardTest.select(0);
    globalThis.boardTest.checkpoint(["repeat"]);
    return before;
  });
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(
    await uploadedAttributesSince(page, before, ["page", "checkpoint"]),
    [
      [undefined, undefined],
      [undefined, "repeat"],
    ],
  );
});

it("a board cleared behind a slow upload still sends the drawing before it", async (t) => {
  const { page } = await boardPage(t);
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    return globalThis.boardTest.uploads.length;
  });

  // The first stroke's upload is held, so the drawing and the cleared board
  // both queue behind it. Only the drawing says enough was drawn to reach the
  // phases about written work.
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await draw(page, 80);
  await draw(page, 160);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.locator("#board-clear").click();
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(await uploadedAttributesSince(page, before, ["strokes"]), [
    ["1"],
    ["3"],
    ["0"],
  ]);
});

it("a stroke drawn behind a slow upload is sent though its page is flipped back to", async (t) => {
  const { page } = await boardPage(t);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => {
    globalThis.boardTest.select(0);
    return globalThis.boardTest.waitUploads();
  });
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    return globalThis.boardTest.uploads.length;
  });

  // The second stroke changes the first page, and the switches after it only
  // show what is already queued; dropping the stroke for them would leave the
  // interviewer reading the page's return as a switch rather than as work.
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    globalThis.boardTest.select(1);
    globalThis.boardTest.select(0);
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(
    await uploadedAttributesSince(page, before, ["page", "strokes"]),
    [
      [undefined, "1"],
      [undefined, "2"],
      ["1", "0"],
      [undefined, "2"],
    ],
  );
});

/// Pauses the board's writes and holds one upload in them, a stroke on the
/// page on screen, so that whether a board queued behind it goes out is
/// decided only once the writes resume, against every capture queued by then.
async function holdAnUpload(page) {
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    return globalThis.boardTest.uploads.length;
  });
  await draw(page, 40);
  await page.waitForFunction(() => globalThis.boardTest.waiting > 0);
  return before;
}

/// Each board uploaded since `before`, as its page, its strokes and whether its
/// `edited` is above that of every board uploaded before it since then, which
/// is what the agent counts as new work.
async function uploadsWithNewEdits(page, before) {
  let highest = 0;
  return (
    await uploadedAttributesSince(page, before, ["page", "strokes", "edited"])
  ).map(([shown, strokes, edited = "0"]) => {
    const edit = Number(edited) > highest;
    highest = Math.max(highest, Number(edited));
    return [shown, strokes, edit];
  });
}

// A stroke drawn after a switch behind a slow upload leaves the switch's board
// nothing to show: the stroke's board shows the page as it is now, and its
// `edited`, above every board before it, tells the agent it is work though it
// is the first board of the page after another page's.
it("a stroke drawn behind a slow upload after a switch replaces the switch's board", async (t) => {
  const { page } = await boardPage(t);
  await openTwoPages(page, { inkSecond: false });
  const before = await holdAnUpload(page);
  await page.evaluate(() => globalThis.boardTest.select(0));
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(await uploadsWithNewEdits(page, before), [
    ["1", "1", true],
    [undefined, "2", true],
  ]);
});

// With a switch back to the page after the stroke, the switches between carry
// the stroke's `edited` and add nothing the agent counts.
it("switches after a stroke behind a slow upload carry its edit and count no more", async (t) => {
  const { page } = await boardPage(t);
  await openTwoPages(page, { inkSecond: false });
  const before = await holdAnUpload(page);
  await page.evaluate(() => globalThis.boardTest.select(0));
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    globalThis.boardTest.select(1);
    globalThis.boardTest.select(0);
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(await uploadsWithNewEdits(page, before), [
    ["1", "1", true],
    [undefined, "2", true],
    ["1", "1", false],
    [undefined, "2", false],
  ]);
});

// Strokes, text, undo, redo and clear each move `edited` on, on any page, and
// a page switch or Add page does not; an undo that brings the image back still
// moved it, since the candidate did something.
it("every edit moves edited on and a page switch does not", async (t) => {
  const { page } = await boardPage(t);
  const edited = async () => {
    await page.waitForFunction(() => !globalThis.boardTest.settling());
    await page.evaluate(() => globalThis.boardTest.waitUploads());
    return Number(
      (await uploadedAttributesSince(page, 0, ["edited"])).at(-1)[0],
    );
  };
  await draw(page);
  const stroke = await edited();
  assert.ok(stroke > 0);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  assert.equal(await edited(), stroke, "Add page");
  await draw(page, 80);
  const second = await edited();
  assert.ok(second > stroke, "a stroke on the new page");
  await page.locator("#board-undo").click();
  const undone = await edited();
  assert.ok(undone > second, "undo");
  await page.locator("#board-redo").click();
  const redone = await edited();
  assert.ok(redone > undone, "redo");
  await page.locator("#board-page-select").selectOption("1");
  assert.equal(await edited(), redone, "a page switch");
  await page.locator("#board-clear").click();
  assert.ok((await edited()) > redone, "clear");
});

it("ending sends no board a page switch queued ahead of the final board", async (t) => {
  const { page } = await boardPage(t);
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // The room never drops, but the first upload after this point is slow, so
  // the boards two page switches queue are still waiting when the candidate
  // ends on the third page.
  const before = await page.evaluate(() => {
    globalThis.boardTest.pause();
    return globalThis.boardTest.uploads.length;
  });
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 80);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 120);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    globalThis.boardTest.end();
  });
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  // The blank second page already uploading finishes; the ordinary boards
  // queued behind it before the end are dropped, while the checkpoint, which
  // the report reads, still goes out ahead of the final board.
  const sent = await uploadedAttributesSince(page, before, [
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined],
    ["2", "repeat"],
    ["2", undefined],
  ]);
});

// Each of the two waits between a board's capture and its stream opening: the
// canvas encoding its JPEG, then the JPEG being read into bytes. A candidate
// who ends during either has made the board one with no reader.
for (const [wait, stall] of [
  [
    "encoded",
    () => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        HTMLCanvasElement.prototype.toBlob = toBlob;
        globalThis.finishWait = () => toBlob.apply(this, args);
      };
    },
  ],
  [
    "read into bytes",
    () => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        Blob.prototype.arrayBuffer = read;
        return new Promise((resolve) => {
          globalThis.finishWait = () => resolve(read.call(this));
        });
      };
    },
  ],
]) {
  it(`ending while a board is still being ${wait} sends only the final board`, async (t) => {
    const { page } = await boardPage(t);
    await draw(page);
    await page.waitForFunction(() => !globalThis.boardTest.settling());
    await page.evaluate(() => globalThis.boardTest.waitUploads());

    // Nothing is held, so the chain reaches the board settled by the second
    // stroke at once, and waits there for its image while the candidate ends.
    await page.evaluate(stall);
    const before = await page.evaluate(
      () => globalThis.boardTest.uploads.length,
    );
    await draw(page, 80);
    await page.waitForFunction(() => Boolean(globalThis.finishWait));
    await page.evaluate(() => {
      globalThis.boardTest.end();
      globalThis.finishWait();
      return globalThis.boardTest.waitUploads();
    });
    assert.deepEqual(await uploadedAttributesSince(page, before, ["strokes"]), [
      ["2"],
    ]);
  });
}

it("held pages go out in the order they were last left", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  const before = await page.evaluate(() => {
    globalThis.boardTest.disconnect();
    return globalThis.boardTest.uploads.length;
  });
  // With the room down: page 0 is left, then page 1, then page 0 again for a
  // new page 2, so page 1 was left before page 0 was last left.
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await draw(page, 80);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await selector.selectOption("1");
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  await page.evaluate(() => globalThis.boardTest.reconnect());
  await page.waitForFunction((before) => {
    const uploads = globalThis.boardTest.uploads.slice(before);
    return uploads.length >= 3 && uploads.every((upload) => upload.closed);
  }, before);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, ["page"]);
  assert.deepEqual(sent, [["1"], [undefined], ["2"]]);
});

it("a page whose capture yields no image keeps its held board", async (t) => {
  const { page } = await boardPage(t);
  // The stroke on the first page settles while every write fails, so the
  // page's board is held. Writes then work, but the next capture of the page
  // yields no image, as a canvas toBlob may.
  await page.evaluate(() => {
    globalThis.boardTest.failing = true;
  });
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const before = await page.evaluate(() => {
    globalThis.boardTest.failing = false;
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (resolve, ...rest) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      resolve(null);
    };
    globalThis.boardTest.reconnect();
    return globalThis.boardTest.uploads.length;
  });
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // Leaving the page still sends it with its stroke, ahead of the new page.
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, ["strokes", "page"]);
  assert.deepEqual(sent, [
    ["1", undefined],
    ["0", "1"],
  ]);
});

it("a capture that throws keeps the held board and rejects nothing unhandled", async (t) => {
  const { page } = await boardPage(t);
  // Every write fails while the first page gets a stroke and a second page is
  // added, so both pages' boards are held.
  await page.evaluate(() => {
    globalThis.boardTest.failing = true;
    globalThis.unhandled = [];
    addEventListener("unhandledrejection", (event) =>
      globalThis.unhandled.push(String(event.reason)),
    );
  });
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // Writes work again, but the first page's retry waits on its write while
  // the capture of the second page throws, so nothing awaits that capture yet.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failing = false;
    globalThis.boardTest.pause();
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function () {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      throw new DOMException("The canvas has been tainted.", "SecurityError");
    };
    globalThis.boardTest.reconnect();
    return globalThis.boardTest.uploads.length;
  });
  // Outwaits the report of an unhandled rejection, which the browser makes
  // only after the throwing capture's microtasks have run.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
  await page.evaluate(() => {
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  assert.deepEqual(await page.evaluate(() => globalThis.unhandled), []);
  // Only the first page went out: the failed capture sent nothing.
  assert.deepEqual(
    await uploadedAttributesSince(page, before, ["strokes", "page"]),
    [["1", undefined]],
  );

  // The second page's board is still held: going back to the first page sends
  // it ahead of the first page.
  await page.locator("#board-page-select").selectOption("1");
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, ["strokes", "page"]);
  assert.deepEqual(sent, [
    ["1", undefined],
    ["0", "1"],
    ["1", undefined],
  ]);
});

it("a board a failed write held goes out before the next upload", async (t) => {
  const { page } = await boardPage(t);
  // With the room up and every write failing: a Repeat checkpoint of the first
  // page is held, then the stroke drawn after it, then the blank second page.
  await page.evaluate(() => {
    globalThis.boardTest.failing = true;
    globalThis.boardTest.checkpoint(["repeat"]);
  });
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // Writes work again, with no reconnect to wait for: the next upload sends
  // the held Repeat, then the first page as it was left, which the older
  // Repeat must not replace, and then the second page with its stroke, in
  // place of the blank board the switch held. Its `edited` is above every one
  // before it, so the agent counts it as work though it is the first board of
  // the page it sees.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failing = false;
    return globalThis.boardTest.uploads.length;
  });
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["0", undefined, "repeat"],
    ["1", undefined, undefined],
    ["1", "1", undefined],
  ]);
  const [, left, drawn] = await uploadsWithNewEdits(page, before);
  assert.deepEqual([left[2], drawn[2]], [true, true]);
  assert.equal(
    await page.evaluate(() => globalThis.boardTest.heldPages()),
    0,
    "the blank board held of the second page is dropped, not kept",
  );
});

it("a page left after a checkpoint is not sent as its older held board", async (t) => {
  const { page } = await boardPage(t);
  // With the room down: the first stroke settles and is held, the second is
  // taken by a Repeat checkpoint, which ends the settle, and the page is left.
  const before = await page.evaluate(() => {
    globalThis.boardTest.disconnect();
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await draw(page, 80);
  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // The first page goes out after the checkpoint as it was left, with both
  // strokes, not as the one-stroke board held before the checkpoint.
  await page.evaluate(() => globalThis.boardTest.reconnect());
  await page.waitForFunction((before) => {
    const uploads = globalThis.boardTest.uploads.slice(before);
    return uploads.length >= 3 && uploads.every((upload) => upload.closed);
  }, before);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["2", undefined, "repeat"],
    ["2", undefined, undefined],
    ["0", "1", undefined],
  ]);
});

it("a page left while only a failing checkpoint covers it is sent as it was left", async (t) => {
  const { page } = await boardPage(t);
  // A Repeat checkpoint ends the settle of the stroke on the first page, its
  // upload fails and is held, and the page is left. The agent files a Repeat
  // that arrives after a later checkpoint without showing it to the
  // interviewer, so the page has to go out as an ordinary board too.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["repeat"];
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.evaluate(() => globalThis.boardTest.checkpoint(["repeat"]));
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined, undefined],
    ["0", "1", undefined],
  ]);
});

it("a page left after its checkpoint arrived is not sent again", async (t) => {
  const { page } = await boardPage(t);
  const before = await page.evaluate(() => globalThis.boardTest.uploads.length);
  await draw(page);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    return globalThis.boardTest.waitUploads();
  });
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined, "repeat"],
    ["0", "1", undefined],
  ]);
});

it("a page whose own board arrived after a failing checkpoint is not sent again", async (t) => {
  const { page } = await boardPage(t);
  // The Repeat stays held, but the stroke drawn after it settles and goes out
  // as an ordinary board of the page, which covers the page as it is left.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["repeat"];
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    return globalThis.boardTest.waitUploads();
  });
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["2", undefined, undefined],
    ["0", "1", undefined],
  ]);
});

it("a held board retried after a failing checkpoint clears its page", async (t) => {
  const { page } = await boardPage(t);
  const selector = page.getByRole("combobox", { name: "Whiteboard page" });
  // The Repeat of the first page fails and stays held. The stroke drawn after
  // it settles while every write fails, so the page's board is held too, and
  // so is the blank second page added then.
  await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["repeat"];
  });
  await draw(page);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    globalThis.boardTest.failing = true;
    return globalThis.boardTest.waitUploads();
  });
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // Writes work again: the second page's next board retries the first page's,
  // captured after the Repeat. Back on the first page, its capture yields no
  // image, so nothing newer of it goes out before it is left again.
  await page.evaluate(() => {
    globalThis.boardTest.failing = false;
  });
  await draw(page, 120);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (resolve) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      resolve(null);
    };
    return globalThis.boardTest.waitUploads();
  });
  await selector.selectOption("1");
  await page.evaluate(() => globalThis.boardTest.waitUploads());

  // The retried board covers the first page, so leaving it sends only the new
  // page.
  const before = await page.evaluate(() => globalThis.boardTest.uploads.length);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [["0", "2", undefined]]);
});

it("a checkpoint retried after a later board keeps the order it was captured in", async (t) => {
  const { page } = await boardPage(t);
  // The Repeat fails and is held, the stroke drawn after it goes out, and the
  // Repeat goes out only with the board after that: last but one, though it
  // was captured first. The clock stands still, so only each capture staying
  // above the last keeps them apart.
  const before = await page.evaluate(() => {
    Date.now = () => 1_790_000_000_000;
    globalThis.boardTest.failingCheckpoints = ["repeat"];
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    return globalThis.boardTest.waitUploads();
  });
  await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = [];
    return globalThis.boardTest.waitUploads();
  });
  await draw(page, 120);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "checkpoint",
    "captured",
  ]);
  assert.deepEqual(
    sent.map(([strokes, checkpoint]) => [strokes, checkpoint]),
    [
      ["2", undefined],
      ["1", "repeat"],
      ["3", undefined],
    ],
  );
  const [drawn, repeat, last] = sent.map(([, , captured]) => Number(captured));
  assert.ok(repeat > 0, `the Repeat carries its capture, got ${sent[1][2]}`);
  assert.ok(
    repeat < drawn,
    "the Repeat was captured before the board after it",
  );
  assert.ok(drawn < last, "boards are captured in the order they were drawn");
});

it("a board taken before a failing checkpoint leaves the page owed", async (t) => {
  const { page } = await boardPage(t);
  // The first stroke settles and its upload is still on its way when the
  // second is drawn and a Repeat checkpoint takes both. That board arrives
  // after the checkpoint was taken, the Repeat fails, and the page is left.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["repeat"];
    globalThis.boardTest.pause();
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await draw(page, 80);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    globalThis.boardTest.resume();
    return globalThis.boardTest.waitUploads();
  });
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined, undefined],
    ["2", undefined, undefined],
    ["0", "1", undefined],
  ]);
});

it("an older checkpoint arriving leaves a page covered by a later one owed", async (t) => {
  const { page } = await boardPage(t);
  // A held Repeat goes out on the Example's upload, which fails: only the
  // Example covers the page as it is now, and it has not arrived.
  const before = await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["repeat"];
    return globalThis.boardTest.uploads.length;
  });
  await draw(page);
  await page.evaluate(() => {
    globalThis.boardTest.checkpoint(["repeat"]);
    return globalThis.boardTest.waitUploads();
  });
  await page.evaluate(() => {
    globalThis.boardTest.failingCheckpoints = ["example"];
    globalThis.boardTest.checkpoint(["repeat", "example"]);
    return globalThis.boardTest.waitUploads();
  });
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await uploadedAttributesSince(page, before, [
    "strokes",
    "page",
    "checkpoint",
  ]);
  assert.deepEqual(sent, [
    ["1", undefined, "repeat"],
    ["1", undefined, undefined],
    ["0", "1", undefined],
  ]);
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
  await expectBoardUpload(page, uploads, 1, 1);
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
