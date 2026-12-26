// The whiteboard interview as the board tests drive it: the served interview
// page with a `boardTest` harness appended, a page opened on it, and the
// helpers that draw on the board and read what it uploaded. Shared by the
// keyboard shortcut tests and the page tests.

import assert from "node:assert/strict";
import { DEFAULT_RUNTIME_CONFIG, read } from "./source.js";
import { base, browserSuite, openPage } from "./suite.js";
import { pagesImageSize } from "../../web/whiteboard.js";

// Only the served copy exposes state setup. Pointer, key, paint, debounce,
// stream and replay handlers remain the production ones; no live room is used.
const setup = `
globalThis.boardTest = {
  uploads: [],
  start() {
    nodes.audioCheck.hidden = true;
    state.phase = "live";
    state.interviewId = "shortcut-test";
    state.connected = true;
    state.room = { localParticipant: { streamBytes: async (options) => {
      this.waiting += 1;
      await this.paused;
      this.waiting -= 1;
      if (
        this.failing ||
        this.failingCheckpoints.includes(options.attributes?.checkpoint)
      )
        throw new Error("upload failed");
      const upload = { options, bytes: 0, chunks: [], closed: false };
      this.uploads.push(upload);
      return {
        write: async (bytes) => {
          upload.bytes += bytes.length;
          upload.chunks.push(bytes.slice());
        },
        close: async () => { upload.closed = true; },
      };
    } } };
    board.ready = true;
    paintBoard();
  },
  inspect() {
    return {
      strokes: board.model.strokes(),
      drawing: board.model.isDrawing(),
      canRedo: board.model.canRedo(),
      pageCount: board.pages?.count(),
      pageIndex: board.pageIndex,
      focus: document.activeElement?.id,
      image: nodes.board.toDataURL(),
      jpeg: nodes.board.toDataURL("image/jpeg", BOARD_JPEG_QUALITY),
      uploads: this.uploads.map(({ chunks, ...upload }) => upload),
    };
  },
  addPage() {
    addBoardPage();
  },
  select(index) {
    selectBoardPage(index);
  },
  checkpoint(phases) {
    captureBoardCheckpoints(phases);
  },
  snapshot(phase) {
    return board.snapshots.get(phase);
  },
  settling() {
    return Boolean(board.settle);
  },
  fill(count) {
    while (board.model.strokeCount() < count)
      if (!board.model.push("#101418", 3, [10, 10, 20, 20]))
        throw new Error("the board refused a stroke below " + count);
    paintBoard();
  },
  strokeCount() {
    return board.model.strokeCount();
  },
  waitUploads() {
    return board.publishing;
  },
  failing: false,
  failingCheckpoints: [],
  paused: null,
  waiting: 0,
  pause() {
    this.paused = new Promise((resolve) => {
      this.resume = () => {
        this.paused = null;
        resolve();
      };
    });
  },
  disconnect() {
    state.connected = false;
  },
  reconnect() {
    state.connected = true;
    republishBoard();
  },
  jpeg() {
    return nodes.board.toDataURL("image/jpeg", BOARD_JPEG_QUALITY);
  },
  lock(kind) {
    board.ready = kind !== "not-ready";
    state.phase = kind === "before-start" ? "preflight" : kind === "ended" ? "report" : "live";
    frameworkRound = kind === "behavioral" ? "behavioral" : "coding";
    paintBoardKeepingControlFocus();
  },
  end() {
    endInterview("candidate");
  },
  behavioralRound() {
    const message = { type: "round_state", round: "behavioral", status: "started" };
    receiveControl(new TextEncoder().encode(JSON.stringify(message)), null, state.room);
  },
};
`;

/// Starts Chromium and a server for the interview page with `setup` appended
/// before the tests of the file that calls it, and stops both after them.
/// Each test file runs in a process of its own, and so has its own.
export function serveBoardPage() {
  browserSuite({
    runtimeConfig: DEFAULT_RUNTIME_CONFIG.replace(
      "CODETRIAL_RECORDING_ENABLED = false",
      "CODETRIAL_RECORDING_ENABLED = true",
    ),
    handle(request, response, url) {
      if (url.pathname === "/interview.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(read("web/interview.js") + setup);
        return true;
      }
      if (url.pathname === "/api/session") {
        response.setHeader("content-type", "application/json");
        response.end('{"signedIn":false}');
        return true;
      }
      return false;
    },
  });
}

export async function boardPage(
  t,
  mac = false,
  deviceScaleFactor = 1,
  viewport = { width: 1440, height: 1000 },
) {
  const page = await openPage(t, {
    viewport,
    deviceScaleFactor,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((mac) => {
    Object.defineProperty(navigator, "platform", {
      value: mac ? "MacIntel" : "Linux x86_64",
    });
  }, mac);
  const events = [];
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (url === `${base}/api/interviews/shortcut-test/events`) {
      events.push(...route.request().postDataJSON().events);
      await page.evaluate((count) => {
        globalThis.recordedBoardOps = count;
      }, ops(events).length);
      return route.fulfill({ status: 200, body: "{}" });
    }
    return url.startsWith(base + "/") ? route.continue() : route.abort();
  });
  await page.goto(
    `${base}/interview.html?problem=chargeback-pair-match&mode=whiteboard`,
  );
  await page.waitForFunction(() => Boolean(globalThis.boardTest));
  await page.evaluate(() => {
    globalThis.boardTest.start();
    window.addEventListener("keydown", (event) => {
      globalThis.keyTaken = event.defaultPrevented;
    });
  });
  return { page, events };
}

export const inspect = (page) =>
  page.evaluate(() => globalThis.boardTest.inspect());

/// The named wire attributes of each board uploaded since `before`, one row per
/// upload in the order they went out.
export async function uploadedAttributesSince(page, before, keys) {
  return page.evaluate(
    ({ before, keys }) =>
      globalThis.boardTest.uploads
        .slice(before)
        .map(({ options }) => keys.map((key) => options.attributes[key])),
    { before, keys },
  );
}

/// The width and height of the checkpoint image the report card keeps for
/// `phase`.
export function snapshotSize(page, phase) {
  return page.evaluate(async (phase) => {
    const image = new Image();
    image.src = globalThis.boardTest.snapshot(phase);
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  }, phase);
}

/// The width and height of an image of `count` pages.
export function imageSize(count) {
  const { width, height } = pagesImageSize(count);
  return { width, height };
}

/// The image upload `index` carried, as a JPEG data URL.
export function uploadImage(page, index) {
  return page.evaluate(
    (index) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(
          new Blob(globalThis.boardTest.uploads[index].chunks, {
            type: "image/jpeg",
          }),
        );
      }),
    index,
  );
}

export const ops = (events) =>
  events
    .filter((event) => event.kind === "board")
    .flatMap((event) => event.payload.ops);

export async function draw(page, offset = 0, dot = false) {
  const canvas = page.locator("#board");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 40 + offset, box.y + 40);
  await page.mouse.down();
  if (!dot)
    await page.mouse.move(box.x + 90 + offset, box.y + 70, { steps: 3 });
  await page.mouse.up();
}

/// `other` is the ink on the pages not on screen, which the interviewer is told
/// beside the image so a blank page does not read as an empty board.
export async function expectBoardUpload(page, previous, strokes, other = 0) {
  await page.waitForFunction((previous) => {
    const test = globalThis.boardTest;
    return (
      !test.settling() &&
      test.uploads.length > previous &&
      test.uploads.slice(previous).every((upload) => upload.closed)
    );
  }, previous);
  await page.evaluate(() => globalThis.boardTest.waitUploads());
  const sent = await page.evaluate(async () => {
    const upload = globalThis.boardTest.uploads.at(-1);
    const image = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob(upload.chunks, { type: "image/jpeg" }));
    });
    return {
      count: globalThis.boardTest.uploads.length,
      options: upload.options,
      bytes: upload.bytes,
      image,
      expected: globalThis.boardTest.jpeg(),
    };
  });
  assert.ok(sent.bytes > 0);
  assert.equal(sent.options.totalSize, sent.bytes);
  assert.equal(sent.options.topic, "board_image");
  assert.equal(sent.options.mimeType, "image/jpeg");
  assert.equal(sent.options.attributes.strokes, String(strokes));
  assert.equal(
    sent.options.attributes.other_strokes,
    other ? String(other) : undefined,
  );
  assert.equal(sent.image, sent.expected);
  return sent.count;
}

/// The opening most page tests share: a stroke on the first page, Add page, a
/// stroke on the second unless `inkSecond` is false, and every upload settled.
export async function openTwoPages(page, { inkSecond = true } = {}) {
  await draw(page);
  await page.getByRole("button", { name: "Add page", exact: true }).click();
  if (inkSecond) await draw(page, 80);
  await page.waitForFunction(() => !globalThis.boardTest.settling());
  await page.evaluate(() => globalThis.boardTest.waitUploads());
}
