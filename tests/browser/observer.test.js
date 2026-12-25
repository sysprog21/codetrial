import { test } from "node:test";
import assert from "node:assert/strict";
import { read } from "./source.js";
import {
  base,
  browserSuite,
  it,
  openPage,
  waitForWords,
  serveLiveKit,
} from "./suite.js";

browserSuite();

const page = read("web/observer.html");
const script = read("web/observer.js");
const observerSource = `${page}\n${script}`;

test("observer page is a deliberate subscribe-only join", () => {
  assert.match(page, /id="join-observer"/);
  assert.match(
    page,
    /Observers\s+cannot\s+speak\s+or\s+use\s+a\s+camera\s+or\s+microphone/,
  );
  assert.match(page, /candidate has been told you are joining/);
  assert.match(script, /"\/api\/observer-token"/);
  assert.match(script, /addEventListener\("click"/);
  assert.match(
    script,
    /room\.connect\(connection\.serverUrl, connection\.token\)/,
  );
  assert.match(script, /TrackSubscribed/);
  assert.match(script, /track\.attach\(\)/);
});

test("observer page never captures, publishes, or enumerates devices", () => {
  assert.doesNotMatch(
    observerSource,
    /getUserMedia|createLocalTracks|publishTrack|publishData|enumerateDevices/,
  );
});

it("a dropped observer is told so and can join again", async (t) => {
  const page = await openPage(t);
  await serveLiveKit(
    page,
    `window.rooms = [];
        window.LivekitClient = {
          RoomEvent: new Proxy({}, { get: (_, key) => key }),
          Room: class {
            handlers = {};
            on(event, handler) { this.handlers[event] = handler; }
            async connect() { window.rooms.push(this); }
          },
        };`,
  );
  await page.route("**/api/observer-token", (route) =>
    route.fulfill({ json: { serverUrl: "wss://fake.invalid", token: "t" } }),
  );
  await page.goto(`${base}/observer.html?room=interview`);
  const join = page.locator("#join-observer");
  await join.click();
  await waitForWords(page, "#observer-status", "Listening");
  await page.evaluate(() => {
    const element = document.createElement("audio");
    element.play = async () => {};
    const track = {
      kind: "audio",
      attach: () => element,
      // The SDK detaches the track before it announces the unsubscription,
      // so by then the track names no elements.
      detach: () => [],
    };
    const { handlers } = window.rooms[0];
    handlers.TrackSubscribed(track);
    window.playing = document.querySelectorAll("audio").length;
    handlers.TrackUnsubscribed?.(track);
    window.left = document.querySelectorAll("audio").length;
    handlers.Disconnected?.();
  });
  assert.equal(await page.evaluate(() => window.playing), 1);
  assert.equal(await page.evaluate(() => window.left), 0);
  assert.equal(await page.locator("audio").count(), 0);
  assert.match(
    await page.locator("#observer-status").textContent(),
    /^Disconnected/,
  );
  await join.click();
  await page.waitForFunction(() => window.rooms.length === 2);
});
