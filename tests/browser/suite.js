// The Chromium and static server one browser test file runs against.
//
// `browser`, `server` and `base` are live bindings: node runs each test file
// in a process of its own, so a file that calls `browserSuite` once reads its
// own browser through them. `browser` stays null where Chromium is missing,
// and `it` is the one place that skips on that.

import { after, before, test } from "node:test";

import {
  DEFAULT_RUNTIME_CONFIG,
  FAKE_SPEECH_CAPTURE,
  fakeLiveKit,
  launchChromium,
  startStaticServer,
} from "./source.js";

export let browser = null;
export let server = null;
export let base = "";

/// Chromium flags for a page that opens the microphone or the camera.
export const FAKE_MEDIA = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  FAKE_SPEECH_CAPTURE,
];

export const AUTOPLAY = "--autoplay-policy=no-user-gesture-required";

/// Offers the compiled languages, at an origin nothing answers.
export const COMPILER_RUNTIME_CONFIG = DEFAULT_RUNTIME_CONFIG.replace(
  "COMPILER_EXPLORER_ENABLED = false",
  "COMPILER_EXPLORER_ENABLED = true",
).replace(
  'COMPILER_EXPLORER_BASE_URL = ""',
  'COMPILER_EXPLORER_BASE_URL = "https://compiler.invalid"',
);

/// `args` are Chromium's; the rest is what `startStaticServer` takes.
export function browserSuite({ args = [], ...serving } = {}) {
  before(async () => {
    browser = await launchChromium({ args });
    if (browser) ({ server, base } = await startStaticServer(serving));
  });
  after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    await new Promise((closed) => (server ? server.close(closed) : closed()));
  });
}

/// A test that needs the browser, skipped where Chromium is missing; node's
/// own `test` beside it is for one that does not. Same arguments as `test`.
export function it(name, ...rest) {
  const body = rest.pop();
  test(name, ...rest, (t) =>
    browser ? body(t) : t.skip("playwright chromium unavailable"),
  );
}

/// A page of the suite's browser, closed when the test ends, passed or not.
export async function openPage(t, options) {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  return page;
}

/// Another browser with a fake microphone and camera, closed when the test
/// ends, for the one case in a file that has to clear the real preflight.
export async function mediaBrowser(t) {
  const media = await launchChromium({ args: FAKE_MEDIA });
  t.after(() => media.close());
  return media;
}

/// Puts the page in a room of `livekit`'s making: no SDK loads, and the token
/// names a server that does not exist.
export async function fakeRoom(
  page,
  livekit = fakeLiveKit({ startupReady: true }),
) {
  await page.addInitScript(livekit);
  await page.route("**/vendor/livekit-client.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.route("**/api/token", (route) =>
    route.fulfill({
      json: {
        serverUrl: "wss://fake.invalid",
        token: "token",
        durationMin: 10,
      },
    }),
  );
}

/// Answers the real media preflight until it offers to join.
export async function clearPreflight(page) {
  await page.getByRole("button", { name: "Play test tone" }).click();
  await page.getByRole("button", { name: "I heard it" }).click();
  await page.waitForFunction(
    () => !document.querySelector("#audio-check-join").disabled,
  );
}

/// Skips the camera and vouches for the speaker, up to where Start is enabled.
export async function readyToStart(page) {
  await page.locator("#audio-heard").click();
  await page.locator("#camera-skip").click();
  await page.waitForFunction(
    () => !document.querySelector("#audio-check-join").disabled,
  );
}

/// Joins from the preflight. The connect call publishes the first buffer, so
/// that packet says the page has joined and not merely started to.
export async function joinRoom(page) {
  await clearPreflight(page);
  await page.click("#audio-check-join");
  await page.waitForFunction(() =>
    (window.__published || []).some(({ topic }) => topic === "code_update"),
  );
}
