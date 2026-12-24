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
import { withBackstop } from "./wait.js";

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

/// Three times the slowest test on a CI runner, and below the file limit in
/// scripts/test.sh, which ends the file without naming the test that hung.
const TEST_TIMEOUT_MS = 180_000;

/// Bounds every `t.after` hook. Node reports a test only once its hooks end,
/// so a page that never closes would hide the test's name and its own error.
export function boundCleanup(t) {
  const after = t.after.bind(t);
  t.after = (hook, ...rest) =>
    after(async (...args) => withBackstop(hook(...args), "cleanup"), ...rest);
}

let holdLobby = null;

/// The `handle` to pass to `browserSuite` when a test calls `stopHeldLobby`.
export function heldLobby() {
  return (_request, response, url) => {
    if (url.pathname !== "/index.html" || !holdLobby) return false;
    holdLobby(response);
    holdLobby = null;
    return true;
  };
}

/// Runs `trigger`, holds the request for `/index.html` it causes once the
/// server has it, then stops the page loading it, so the return to the lobby
/// fails as a dropped connection would. Resolves to what `trigger` did.
export async function stopHeldLobby(page, trigger, { timeout = 5000 } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const pending = Promise.withResolvers();
  let heldResponse;
  holdLobby = (response) => {
    heldResponse = response;
    pending.resolve();
  };
  const timer = setTimeout(() => {
    pending.reject(
      new Error(`The lobby request did not reach the server in ${timeout} ms`),
    );
  }, timeout);
  try {
    const [result] = await Promise.all([trigger(), pending.promise]);
    await cdp.send("Page.stopLoading");
    return result;
  } finally {
    clearTimeout(timer);
    holdLobby = null;
    heldResponse?.destroy();
    await cdp.detach();
  }
}

/// A test that needs the browser, skipped where Chromium is missing; node's
/// own `test` beside it is for one that does not. Same arguments as `test`.
export function it(name, ...rest) {
  const body = rest.pop();
  test(name, { timeout: TEST_TIMEOUT_MS, ...rest[0] }, (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    boundCleanup(t);
    return body(t);
  });
}

/// A page of the suite's browser, closed when the test ends, passed or not.
/// Bounded here too, since `it` does not reach the context of a subtest.
export async function openPage(t, options) {
  const page = await browser.newPage(options);
  t.after(() => withBackstop(page.close(), "the page to close"));
  return page;
}

/// Another browser with a fake microphone and camera, closed when the test
/// ends, for the one case in a file that has to clear the real preflight.
export async function mediaBrowser(t) {
  const media = await launchChromium({ args: FAKE_MEDIA });
  t.after(() => media.close());
  return media;
}

/// Serves `body` in place of the LiveKit SDK: nothing by default, for a page
/// whose init script already made the room classes.
export function serveLiveKit(page, body = "") {
  return page.route("**/vendor/livekit-client.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body }),
  );
}

/// Puts the page in a room of `livekit`'s making: no SDK loads, and the token
/// names a server that does not exist.
export async function fakeRoom(
  page,
  livekit = fakeLiveKit({ startupReady: true }),
) {
  await page.addInitScript(livekit);
  await serveLiveKit(page);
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

/// Waits until the element at `selector` reads exactly `text`, or matches it
/// where `text` is a RegExp, for `timeout` milliseconds if given. These waits
/// also wait for the element itself, which a page may render late.
export const waitForText = (page, selector, text, timeout) =>
  page.waitForFunction(
    ([selector, text, flags]) => {
      const shown = document.querySelector(selector)?.textContent;
      if (shown === undefined) return false;
      return flags === undefined
        ? shown === text
        : new RegExp(text, flags).test(shown);
    },
    text instanceof RegExp
      ? [selector, text.source, text.flags]
      : [selector, text],
    { timeout },
  );

/// Waits until `words` appear anywhere in the text of the element at `selector`.
export const waitForWords = (page, selector, words) =>
  page.waitForFunction(
    ([selector, words]) =>
      document.querySelector(selector)?.textContent.includes(words),
    [selector, words],
  );

/// Waits until the control at `selector` can be used, for `timeout`
/// milliseconds if given.
export const waitForEnabled = (page, selector, timeout) =>
  page.waitForFunction(
    (selector) => {
      const control = document.querySelector(selector);
      return control !== null && !control.disabled;
    },
    selector,
    { timeout },
  );

/// Opens the interview page with `query`, a string without its "?". Its avatar
/// and vendored files can take longer to load than anything under test does.
export const gotoInterview = (page, query = "") =>
  page.goto(`${base}/interview.html${query && `?${query}`}`, {
    waitUntil: "domcontentloaded",
  });

/// Puts the page in the back/forward cache, as far as its handlers can tell.
export const suspendPage = (page) => transition(page, "pagehide");

/// Brings a page back from the back/forward cache.
export const restorePage = (page) => transition(page, "pageshow");

const transition = (page, type) =>
  page.evaluate((type) => {
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
  }, type);

/// Lets a test ask for the lobby poll with `window.poll()`, not wait for it.
export const pollOnDemand = (page) =>
  page.addInitScript(() => {
    const { setInterval, clearInterval } = window;
    const polls = new Map();
    // Far above any id the browser hands out.
    let id = 1e9;
    window.poll = () => polls.forEach((fn) => fn());
    window.setInterval = (fn, ms, ...args) =>
      ms === 5000
        ? (polls.set(++id, fn), id)
        : setInterval.call(window, fn, ms, ...args);
    window.clearInterval = (id) =>
      polls.delete(id) || clearInterval.call(window, id);
  });
