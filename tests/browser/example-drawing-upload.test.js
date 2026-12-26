// Run with: node --test tests/browser/example-drawing-upload.test.js
//
// What the Example drawing tells the agent when it goes out from a coding
// interview, read off the stream header the page opens.

import assert from "node:assert/strict";

import { fakeLiveKit } from "./source.js";
import { FAKE_MEDIA, base, browserSuite, it, openPage } from "./suite.js";

browserSuite({ args: FAKE_MEDIA });

// The agent orders boards by when they were captured, so an Example drawing
// whose reader finishes after a later one's is not taken as the newest: the
// upload has to say when it was captured, as the whiteboard's does, and by
// which page load, since the agent compares captures within one load alone.
it("an Example drawing upload says when it was captured", async (t) => {
  const page = await openPage(t, {
    viewport: { width: 1440, height: 1200 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeLiveKit({ startupReady: true }));
  await page.route("**/vendor/livekit-client.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.route("**/api/token", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        serverUrl: "wss://fake.invalid",
        token: "token",
        durationMin: 10,
      }),
    }),
  );
  await page.goto(
    `${base}/interview.html?problem=two-sum&language=javascript&exampleDrawing=1`,
    { waitUntil: "domcontentloaded" },
  );
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
    undefined,
    { timeout: 120_000 },
  );
  await page.getByRole("button", { name: "Play test tone" }).click();
  await page.getByRole("button", { name: "I heard it" }).click();
  await page.waitForFunction(
    () => !document.querySelector("#audio-check-join").disabled,
  );
  await page.click("#audio-check-join");
  await page.waitForFunction(() =>
    (window.__published || []).some((item) => item.topic === "code_update"),
  );

  const drawing = page.locator("#example-board");
  await drawing.locator("summary").click();
  await drawing.getByRole("button", { name: "Pen", exact: true }).click();
  const box = await drawing.locator("canvas").boundingBox();
  const uploads = () =>
    page.evaluate(() =>
      (window.__byteStreams || []).filter(
        (options) => options.topic === "board_image",
      ),
    );
  // Each stroke goes out on its own once it settles, so the second upload is
  // the board after the second stroke.
  for (const [from, to] of [
    [0.3, 0.6],
    [0.6, 0.3],
  ]) {
    const before = (await uploads()).length;
    await page.mouse.move(box.x + box.width * from, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * to, box.y + box.height * 0.6, {
      steps: 6,
    });
    await page.mouse.up();
    await page.waitForFunction(
      (count) =>
        (window.__byteStreams || []).filter(
          (options) => options.topic === "board_image",
        ).length > count,
      before,
      { timeout: 10_000 },
    );
  }
  const [first, second] = await uploads();
  assert.ok(Number(second.attributes.strokes) >= 2);
  assert.ok(
    Number(first.attributes.captured) > 0,
    `the drawing says when it was captured, got ${first.attributes.captured}`,
  );
  assert.ok(
    Number(second.attributes.captured) > Number(first.attributes.captured),
    `the later drawing is captured later: ${first.attributes.captured}, then ${second.attributes.captured}`,
  );
  assert.ok(
    Number(first.attributes.load) > 0,
    `the drawing names its page load, got ${first.attributes.load}`,
  );
  assert.equal(second.attributes.load, first.attributes.load);
  assert.deepEqual(errors, []);
});
