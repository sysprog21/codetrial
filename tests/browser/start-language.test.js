import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  FAKE_SPEECH_CAPTURE,
  pauseClock,
  startStaticServer,
} from "./source.js";
import { LANGUAGE_KEY } from "../../web/lib.js";

// C is offered only once the judge proves the problem function-style, so a
// compiled runner has to be on for the requested tab to exist at all.
const CE_RUNTIME_CONFIG = DEFAULT_RUNTIME_CONFIG.replace(
  "ENABLED = false",
  "ENABLED = true",
).replace('BASE_URL = ""', 'BASE_URL = "https://godbolt.org"');
let browser = null;
let server = null;
let base = "";

before(async () => {
  browser = await launchChromium({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      FAKE_SPEECH_CAPTURE,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  if (!browser) return;
  ({ server, base } = await startStaticServer({
    runtimeConfig: CE_RUNTIME_CONFIG,
  }));
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

/// Joins through the preflight and answers the token request's body. The
/// token is refused unless `granted`, which answers it with an empty grant:
/// enough for the page to count the interview as started, not to join a room.
async function joinAndCaptureToken(
  page,
  { granted = false, pauseJudge = false } = {},
) {
  await page.route("**/api/token", (route) =>
    route.fulfill(
      granted
        ? { status: 200, contentType: "application/json", body: "{}" }
        : {
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: "Token request captured by the test.",
            }),
          },
    ),
  );
  await page.locator("#audio-heard").click();
  await page.locator("#camera-skip").click();
  await page.waitForFunction(
    () => !document.querySelector("#audio-check-join").disabled,
  );
  if (pauseJudge) await pauseClock(page);
  const sent = page.waitForRequest((request) =>
    request.url().endsWith("/api/token"),
  );
  // The judge may be held; the token, rather than page load, marks completion.
  const [request] = await Promise.all([
    sent,
    page.locator("#audio-check-join").click({ noWaitAfter: true }),
  ]);
  return request;
}

/// Past `init()`, which runs after the problem loads and so after
/// `domcontentloaded`: until then both menus show the markup's Python, and a
/// pick made before it is overwritten. The placeholder is written once the
/// opening language is set and the menus have their handlers.
const interviewReady = (page) =>
  page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );

function waitForC(page) {
  return page.waitForFunction(() =>
    ["#language-select", "#preflight-language"].every(
      (menu) =>
        document.querySelector(`${menu} option[value="c"]`)?.disabled === false,
    ),
  );
}

for (const lookup of ["initial load", "retry on focus", "retry on Start"]) {
  test(`the token names C after a delayed ${lookup}`, (t) =>
    checkDelayedJudge(t, lookup));
}

async function checkDelayedJudge(t, lookup) {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  await page.clock.install();
  const releaseJudge = await holdJudges(page);
  try {
    if (lookup !== "initial load") await timeOutJudgeAttempts(page, 2);
    let requests = 0;
    let tokenSent = false;
    page.on("request", (request) => {
      if (request.url().includes("/judges/")) requests++;
      if (request.url().endsWith("/api/token")) tokenSent = true;
    });
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&language=c`,
      { waitUntil: "domcontentloaded" },
    );
    // The markup is visible before initialization binds the focus handler.
    if (lookup !== "initial load")
      await page
        .locator('#preflight-language option[value="c"]:disabled')
        .waitFor({ state: "attached" });
    if (lookup === "retry on focus") {
      const retry = page.waitForRequest("**/judges/*.json");
      await page.locator("#preflight-language").focus();
      await retry;
    }
    // The held judge must not race the real-time fallback on a loaded runner.
    const request = joinAndCaptureToken(page, { pauseJudge: true });
    await page.waitForFunction(
      () => document.querySelector("#audio-check").hidden,
    );
    assert.equal(tokenSent, false, "the token waits for the judge");
    releaseJudge();
    assert.equal((await request).postDataJSON().language, "c");
    assert.equal(requests, 1, "only one judge request reaches the server");
    await page.clock.resume();
    // The token was refused, so no interview started in C.
    await page.waitForFunction(() =>
      document
        .querySelector("#transcript-panel")
        .textContent.includes("Offline mode is ready"),
    );
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_KEY),
      null,
    );
  } finally {
    releaseJudge();
    await page.close();
  }
}

/// Holds every judge request until the returned function is called, so a
/// test can act while the page is still waiting for one.
async function holdJudges(page) {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        document.baseURI,
      );
      // Only held judge requests should outlive their native deadlines.
      if (
        url.origin === location.origin &&
        /^\/judges\/[^/]+\.json$/.test(url.pathname)
      )
        return fetch(input, { ...options, signal: null });
      return fetch(input, options);
    };
  });
  let release = () => {};
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/judges/*.json", async (route) => {
    await held;
    await route.continue();
  });
  return () => release();
}

for (const settle of ["judge", "timeout"]) {
  test(`Practice End during the ${settle} language wait never requests a token`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage();
    const releaseJudge = await holdJudges(page);
    let tokens = 0;
    await page.addInitScript(() => {
      window.startupTokenRequests = 0;
      const fetch = window.fetch.bind(window);
      window.fetch = (...args) => {
        if (args[0] === "/api/token") window.startupTokenRequests++;
        return fetch(...args);
      };
    });
    await page.route("**/api/token", (route) => {
      tokens++;
      return route.fulfill({
        status: 503,
        json: { error: "No token may be requested after End." },
      });
    });
    try {
      await page.goto(
        `${base}/interview.html?problem=chargeback-pair-match&language=c`,
        { waitUntil: "domcontentloaded" },
      );
      await page.locator("#audio-heard").click();
      await page.locator("#camera-skip").click();
      await page.waitForFunction(
        () => !document.querySelector("#audio-check-join").disabled,
      );
      await page.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
      // End must win before the language timeout, even on a stalled runner.
      await page.clock.pauseAt(new Date("2030-01-01T00:01:00Z"));
      await page.locator("#audio-check-join").click();
      await page.waitForFunction(
        () => document.querySelector("#audio-check").hidden,
      );
      assert.equal(tokens, 0);
      const timer = await page.locator("#timer").textContent();
      await page.locator("#end").click();
      await page.clock.resume();
      await page.waitForFunction(
        () => !document.querySelector("#report-modal").hidden,
      );
      if (settle === "judge") {
        releaseJudge();
        await page.waitForFunction(
          () =>
            !document.querySelector('#language-select option[value="c"]')
              .disabled,
        );
      }
      await page.clock.fastForward(5_001);
      assert.equal(await page.evaluate(() => window.startupTokenRequests), 0);
      assert.equal(tokens, 0);
      assert.equal(await page.locator("#ending-overlay").isVisible(), false);
      assert.equal(await page.locator("#timer").textContent(), timer);
      assert.match(
        await page.locator("#report-modal").textContent(),
        /No interviewer joined and this session produced no evaluation/,
      );
    } finally {
      releaseJudge();
      await page.close();
    }
  });
}

for (const [query, expected] of [
  ["", "python"],
  ["&language=java", "java"],
]) {
  test(`a ${expected} start neither waits for nor depends on a pending judge`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage();
    await page.clock.install();
    const releaseJudge = await holdJudges(page);
    try {
      await page.goto(
        `${base}/interview.html?problem=chargeback-pair-match${query}`,
        { waitUntil: "domcontentloaded" },
      );
      // The placeholder waits for the judge; the starter buffer does not.
      await page.waitForFunction(
        () => document.querySelector("#editor").value !== "",
      );
      // Only C needs the judge, so the tab is already the one asked for.
      assert.equal(
        await page.locator("#language-select").inputValue(),
        expected,
      );
      // Keep the language wait pending while checking for the token.
      const body = (
        await joinAndCaptureToken(page, { pauseJudge: true })
      ).postDataJSON();
      assert.equal(body.language, expected);
    } finally {
      releaseJudge();
      await page.close();
    }
  });
}

test("a judge slower than the wait does not hold the start", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  const releaseJudge = await holdJudges(page);
  try {
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&language=c`,
      { waitUntil: "domcontentloaded" },
    );
    // C stays unconfirmed, so the interview starts in the fallback.
    const body = (await joinAndCaptureToken(page)).postDataJSON();
    assert.equal(body.language, "python");
    releaseJudge();
    await waitForC(page);
    assert.equal(await page.locator("#language-select").inputValue(), "python");
  } finally {
    releaseJudge();
    await page.close();
  }
});

function timeOutJudgeAttempts(page, count) {
  return page.addInitScript((limit) => {
    const fetch = window.fetch.bind(window);
    let attempts = 0;
    window.fetch = async (url, options) => {
      if (
        typeof url === "string" &&
        url.startsWith("/judges/") &&
        ++attempts <= limit
      )
        throw new DOMException("Judge timed out", "TimeoutError");
      return fetch(url, options);
    };
  }, count);
}

for (const menu of ["#preflight-language", "#language-select"]) {
  test(`focus on ${menu} recovers C with execution disabled`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage();
    try {
      const preflight = menu === "#preflight-language";
      // To reach the editor with no judge, Start's lookup must fail too.
      await timeOutJudgeAttempts(page, preflight ? 2 : 4);
      await page.goto(
        `${base}/interview.html?problem=chargeback-pair-match&editorExecution=0&language=c`,
      );
      if (!preflight) await joinAndCaptureToken(page);
      const select = page.locator(menu);
      await select.waitFor();
      assert.equal(await page.locator("#run-tests").isVisible(), false);
      assert.equal(
        await select.locator('option[value="c"]').isDisabled(),
        true,
      );
      assert.equal(await select.inputValue(), "python");
      await select.focus();
      await waitForC(page);
      assert.equal(await select.inputValue(), preflight ? "c" : "python");
      if (preflight) {
        const token = await joinAndCaptureToken(page);
        assert.equal(token.postDataJSON().language, "c");
      }
    } finally {
      await page.close();
    }
  });
}

for (const [scenario, draft] of [
  ["an empty input", ""],
  ["a typed draft", "[[4,8],12]"],
]) {
  test(`a recovered judge refreshes C and the case hint with ${scenario}`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage();
    const releaseJudge = await holdJudges(page);
    try {
      await timeOutJudgeAttempts(page, 4);
      await page.goto(
        `${base}/interview.html?problem=chargeback-pair-match&language=c`,
        { waitUntil: "domcontentloaded" },
      );
      await joinAndCaptureToken(page);
      const language = page.locator("#language-select");
      await language.selectOption("javascript");
      const editor = page.locator("#editor");
      await editor.fill("function matchDisputedCharge() { return []; }");
      const code = await editor.inputValue();
      const caseInput = page.locator("#candidate-case-input");
      assert.equal(await caseInput.getAttribute("placeholder"), "");
      assert.equal(
        await language.locator('option[value="c"]').isDisabled(),
        true,
      );
      await page.locator("#run-tests").click();
      if (draft) {
        await page.locator("#candidate-case > summary").click();
        await caseInput.fill(draft);
      }
      releaseJudge();
      await waitForC(page);
      assert.equal(await language.inputValue(), "javascript");
      assert.equal(await editor.inputValue(), code);
      assert.equal(
        await caseInput.getAttribute("placeholder"),
        "[[2,7,11,15],9]",
      );
      assert.equal(await caseInput.inputValue(), draft);
    } finally {
      releaseJudge();
      await page.close();
    }
  });
}

test("a started interview remembers its language", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&language=java`,
      { waitUntil: "domcontentloaded" },
    );
    await interviewReady(page);
    const body = (
      await joinAndCaptureToken(page, { granted: true })
    ).postDataJSON();
    assert.equal(body.language, "java");
    await page.waitForFunction(
      (key) => localStorage.getItem(key) === "java",
      LANGUAGE_KEY,
    );
  } finally {
    await page.close();
  }
});

test("a whiteboard token carries no language", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&mode=whiteboard`,
      { waitUntil: "domcontentloaded" },
    );
    const body = (await joinAndCaptureToken(page)).postDataJSON();
    assert.equal(Object.hasOwn(body, "language"), false);
  } finally {
    await page.close();
  }
});

/// What the interview page wrote after the candidate's last interview.
const rememberLanguage = (page, language) =>
  page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [LANGUAGE_KEY, language],
  );

/// The two menus that name the language: the preflight's and the editor's.
const shown = (page) =>
  page.evaluate(() => [
    document.querySelector("#preflight-language").value,
    document.querySelector("#language-select").value,
  ]);

test("the preflight preselects the language last interviewed in", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await rememberLanguage(page, "javascript");
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    await interviewReady(page);
    assert.deepEqual(await shown(page), ["javascript", "javascript"]);
    const body = (await joinAndCaptureToken(page)).postDataJSON();
    assert.equal(body.language, "javascript");
  } finally {
    await page.close();
  }
});

test("a language the lobby asked for wins over the remembered one", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await rememberLanguage(page, "javascript");
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&language=java`,
      { waitUntil: "domcontentloaded" },
    );
    await interviewReady(page);
    assert.deepEqual(await shown(page), ["java", "java"]);
  } finally {
    await page.close();
  }
});

test("the language picked before joining is the one the token names", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    await interviewReady(page);
    // Python with nothing remembered, so the pick below is a change.
    assert.deepEqual(await shown(page), ["python", "python"]);
    await page.selectOption("#preflight-language", "java");
    assert.deepEqual(await shown(page), ["java", "java"]);
    const body = (await joinAndCaptureToken(page)).postDataJSON();
    assert.equal(body.language, "java");
  } finally {
    await page.close();
  }
});

test("the preflight withholds C from a class problem", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await rememberLanguage(page, "c");
    await page.goto(`${base}/interview.html?problem=backend-pool-sampler`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() =>
      document
        .querySelector('#preflight-language option[value="c"]')
        .textContent.includes("class problem"),
    );
    assert.equal(
      await page
        .locator('#preflight-language option[value="c"]')
        .evaluate((option) => option.disabled),
      true,
    );
    assert.deepEqual(await shown(page), ["python", "python"]);
  } finally {
    await page.close();
  }
});

test("a whiteboard preflight offers no language", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  try {
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&mode=whiteboard`,
      { waitUntil: "domcontentloaded" },
    );
    await page.waitForFunction(
      () => document.querySelector("#audio-step-language").hidden,
    );
    assert.equal(await page.locator("#preflight-language").isVisible(), false);
  } finally {
    await page.close();
  }
});
