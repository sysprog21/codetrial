import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { SUPPORTED_MODELS } from "../../web/avatar/model.js";
import { until } from "./wait.js";
import {
  DEFAULT_RUNTIME_CONFIG,
  FAKE_SPEECH_CAPTURE,
  launchChromium,
  read,
  startStaticServer,
} from "./source.js";

let browser;
let server;
let base;

before(async () => {
  browser = await launchChromium({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      FAKE_SPEECH_CAPTURE,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  if (browser)
    ({ server, base } = await startStaticServer({
      runtimeConfig: DEFAULT_RUNTIME_CONFIG,
    }));
});
after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

function routeModelFixture(page, bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  let source = read("web/avatar/model.js");
  for (const model of SUPPORTED_MODELS)
    source = source
      .replace(model.sha256, digest)
      .replace(`bytes: ${model.bytes},`, `bytes: ${bytes.byteLength},`);
  return page.route("**/avatar/model.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: source }),
  );
}

function routeRenderer(page) {
  return page.route("**/avatar/vrm.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export function loadVrm({ mount, bytes }) {
        window.renderedBytes = [...new Uint8Array(bytes)];
        const canvas = document.createElement('canvas');
        mount.append(canvas);
        return { apply() {}, dispose() { canvas.remove(); } };
      }`,
    }),
  );
}

function routePendingRecordingStart(page) {
  return page.route("**/local-recorder.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export function initLocalRecording() {
        return {
          start: () => new Promise(resolve => { window.finishRecordingStart = resolve; }),
          stop: async () => {}, finish() {}, dispose() {}, refreshMicrophone() {}
        };
      }`,
    }),
  );
}

test("appearance descriptions suggest voices independently during byte prefetch", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const requested = [];
  const renderers = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/avatar/vrm.js")) renderers.push(request.url());
  });
  await page.route("https://raw.githubusercontent.com/**", async (route) => {
    requested.push(route.request().url());
    await route.abort();
  });
  try {
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    const avatar = page.getByLabel("Jim's appearance", { exact: true });
    const voice = page.getByLabel("Jim's voice", { exact: true });
    await page.waitForFunction(
      () => document.querySelector("#interviewer-avatar").options.length === 2,
    );
    assert.deepEqual(
      await avatar
        .locator("option")
        .evaluateAll((options) => options.map((option) => option.textContent)),
      ["Jim (younger engineer, default)", "Jim (middle-aged senior engineer)"],
    );
    assert.equal(await avatar.inputValue(), "jim");
    assert.equal(await voice.inputValue(), "");
    const hint = page.locator("#avatar-voice-suggestion");
    assert.equal(await hint.getAttribute("role"), "status");
    assert.equal(
      await avatar.getAttribute("aria-describedby"),
      "avatar-voice-suggestion",
    );
    await page.waitForFunction(() =>
      document
        .querySelector("#avatar-voice-suggestion")
        .textContent.includes("Puck"),
    );
    for (const choice of ["", "Random", "Kore", "Orus", "Puck", "Charon"]) {
      await voice.selectOption(choice);
      for (const [id, suggested] of [
        ["jim-business-male-04", "Charon"],
        ["jim", "Puck"],
      ]) {
        await avatar.selectOption(id);
        await page.waitForFunction(
          (suggested) =>
            document.querySelector("#avatar-voice-suggestion").textContent ===
            `Suggested voice: ${suggested}. You can choose any voice.`,
          suggested,
        );
        assert.equal(await voice.inputValue(), choice);
      }
    }
    await until(
      () => SUPPORTED_MODELS.every((model) => requested.includes(model.url)),
      "prefetches for both appearances",
    );
    await until(() => renderers.length === 1, "preflight renderer module");
    assert.equal(
      await page.locator("#jim-avatar canvas").count(),
      0,
      "importing the module does not build WebGL or parse a model",
    );
  } finally {
    await page.close();
  }
});

for (const event of ["pagehide", "Leave"]) {
  test(`preflight ${event} aborts pending model fetch explicitly`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    await page.addInitScript(
      (urls) => {
        window.modelFetch = null;
        window.pagehides = 0;
        window.addEventListener("pagehide", () => window.pagehides++);
        const fetch = window.fetch.bind(window);
        window.fetch = (input, options) => {
          if (urls.includes(input)) {
            window.modelFetch = { aborted: false };
            options.signal.addEventListener("abort", () => {
              window.modelFetch.aborted = true;
            });
          }
          return fetch(input, options);
        };
      },
      SUPPORTED_MODELS.map((model) => model.url),
    );
    await page.route("https://raw.githubusercontent.com/**", async (route) => {
      await pending;
      await route.abort().catch(() => {});
    });
    // A navigation must not satisfy the abort assertion by unloading the page.
    await page.route(`${base}/`, async (route) => {
      await pending;
      await route.fulfill({ body: "Left preflight" }).catch(() => {});
    });
    try {
      await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
        waitUntil: "domcontentloaded",
      });
      await page.waitForFunction(() => window.modelFetch !== null);
      const observed = await page.evaluate((event) => {
        if (event === "pagehide")
          window.dispatchEvent(new PageTransitionEvent("pagehide"));
        else document.querySelector("#audio-check-leave").click();
        return { ...window.modelFetch, pagehides: window.pagehides };
      }, event);
      assert.equal(observed.aborted, true, "the handler must abort its fetch");
      assert.equal(observed.pagehides, event === "pagehide" ? 1 : 0);
    } finally {
      release();
      await page.close();
    }
  });
}

for (const model of SUPPORTED_MODELS) {
  test(`preflight commits ${model.id} without changing the voice`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    const requested = [];
    await page.route("https://raw.githubusercontent.com/**", async (route) => {
      requested.push(route.request().url());
      await route.fulfill({
        status: 404,
        body: "Model unavailable in this fixture",
      });
    });
    await page.route("**/api/token", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Token request captured" }),
      }),
    );
    try {
      await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
        waitUntil: "domcontentloaded",
      });
      const avatar = page.getByLabel("Jim's appearance", { exact: true });
      await avatar.waitFor({ timeout: 5000 });
      assert.deepEqual(
        await avatar
          .locator("option")
          .evaluateAll((options) => options.map((option) => option.value)),
        SUPPORTED_MODELS.map((entry) => entry.id),
      );
      assert.equal(await avatar.inputValue(), "jim");
      await until(
        () => requested.includes(SUPPORTED_MODELS[0].url),
        "default preflight prefetch",
      );
      const voice = page.getByLabel("Jim's voice", { exact: true });
      await voice.selectOption("Charon");
      await avatar.selectOption(model.id);
      assert.equal(await voice.inputValue(), "Charon");
      await voice.selectOption("Puck");
      assert.equal(await avatar.inputValue(), model.id);
      await until(
        () => requested.includes(model.url),
        "selected preflight prefetch",
      );
      const expected = [...new Set([SUPPORTED_MODELS[0].url, model.url])];
      assert.deepEqual(
        requested,
        expected,
        "preflight follows the selected appearance",
      );
      await page.locator("#audio-heard").click();
      await page.locator("#camera-skip").click();
      await page.waitForFunction(
        () => !document.querySelector("#audio-check-join").disabled,
      );
      const token = page.waitForRequest((request) =>
        request.url().endsWith("/api/token"),
      );
      await page.locator("#audio-check-join").click();
      const body = (await token).postDataJSON();
      assert.equal(body.interviewerVoice, "Puck");
      assert.equal(
        Object.hasOwn(body, "interviewerAvatar"),
        false,
        "presentation does not enter interviewer behavior metadata",
      );
      await page.waitForFunction(
        () =>
          document.querySelector("#jim-avatar").dataset.avatarState ===
          "unavailable",
      );
      assert.deepEqual(
        requested,
        expected,
        "Start reuses its prefetch, and a 404 is not retried",
      );
      assert.equal(await avatar.isDisabled(), true);
    } finally {
      await page.close();
    }
  });
}

for (const [storage, expectedRequests, expectedState] of [
  ["unavailable", 1, "ready"],
  ["write pending", 1, "ready"],
  ["download pending", 1, "ready"],
  ["history restore", 1, "ready"],
  ["failed prefetch", 3, "ready"],
  ["prefetch fails after Start", 3, "ready"],
  ["HTTP 503", 1, "unavailable"],
  ["short body followed by a complete body", 2, "ready"],
  ["repeated short bodies", 2, "unavailable"],
  ["digest mismatch", 2, "unavailable"],
]) {
  test(`Start handles ${storage} without unnecessary downloads`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    t.after(async () => {
      release();
      await page.close();
    });
    // A small, correctly hashed payload exercises the real loader/cache path;
    // only its expensive renderer is replaced, and records the bytes received.
    const bytes = Buffer.from("Verified avatar bytes for the preload fixture");
    const requests = [];
    const failedRequests = [];
    page.on("requestfailed", (request) => {
      if (request.url() === SUPPORTED_MODELS[0].url)
        failedRequests.push(request.url());
    });
    await routeModelFixture(page, bytes);
    await routeRenderer(page);
    await page.addInitScript((storage) => {
      Object.defineProperty(window, "caches", {
        value: {
          keys: async () => [],
          open: async () => {
            if (storage !== "write pending")
              throw new Error("Storage unavailable");
            return {
              match: async () => undefined,
              put: () => {
                window.cachePutStarted = true;
                return new Promise((resolve) => {
                  window.finishCachePut = resolve;
                });
              },
            };
          },
        },
      });
    }, storage);
    await page.route(SUPPORTED_MODELS[0].url, async (route) => {
      requests.push(route.request().url());
      if (storage === "HTTP 503") {
        await route.fulfill({ status: 503, body: "Unavailable" });
        return;
      }
      if (
        ["failed prefetch", "prefetch fails after Start"].includes(storage) &&
        requests.length <= 2
      ) {
        if (storage === "prefetch fails after Start") await held;
        await route.abort("internetdisconnected");
        return;
      }
      if (["download pending", "history restore"].includes(storage)) await held;
      let body = bytes;
      if (
        storage === "short body followed by a complete body" &&
        requests.length === 1
      ) {
        await held;
        body = bytes.subarray(1);
      }
      if (storage === "repeated short bodies" && requests.length <= 2)
        body = bytes.subarray(1);
      if (storage === "digest mismatch" && requests.length <= 2)
        body = Buffer.alloc(bytes.byteLength);
      await route.fulfill({
        contentType: "application/octet-stream",
        body,
      });
    });
    await page.route("**/api/token", (route) =>
      route.fulfill({ status: 503, json: { error: "Fixture has no room" } }),
    );
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    await until(
      () => requests.length >= 1,
      "default bytes prefetched before Start",
    );
    if (storage === "failed prefetch")
      await until(
        () => failedRequests.length === 2,
        "both prefetch attempts failed",
      );
    if (storage === "write pending")
      await page.waitForFunction(() => window.cachePutStarted);
    if (["unavailable", "write pending"].includes(storage)) {
      await page.waitForFunction(() => window.renderedBytes !== undefined);
      assert.deepEqual(await page.evaluate(() => window.renderedBytes), [
        ...bytes,
      ]);
      assert.equal(await page.locator("#audio-check").isVisible(), true);
    } else {
      assert.equal(await page.evaluate(() => window.renderedBytes), undefined);
    }
    await page.locator("#audio-heard").click();
    await page.locator("#camera-skip").click();
    await page.waitForFunction(
      () => !document.querySelector("#audio-check-join").disabled,
    );
    const token = page.waitForRequest((request) =>
      request.url().endsWith("/api/token"),
    );
    await page.locator("#audio-check-join").click();
    await token;
    if (
      [
        "download pending",
        "prefetch fails after Start",
        "history restore",
        "short body followed by a complete body",
      ].includes(storage)
    ) {
      assert.equal(
        await page.evaluate(() => window.renderedBytes),
        undefined,
        "room join proceeds while bytes are pending",
      );
      if (storage === "history restore")
        await page.evaluate(() => {
          dispatchEvent(
            new PageTransitionEvent("pagehide", { persisted: true }),
          );
          dispatchEvent(
            new PageTransitionEvent("pageshow", { persisted: true }),
          );
        });
      release();
    }
    await page.waitForFunction(() =>
      ["ready", "unavailable"].includes(
        document.querySelector("#jim-avatar").dataset.avatarState,
      ),
    );
    assert.equal(
      await page.locator("#jim-avatar").getAttribute("data-avatar-state"),
      expectedState,
    );
    assert.deepEqual(
      await page.evaluate(() => window.renderedBytes),
      expectedState === "ready" ? [...bytes] : undefined,
    );
    assert.deepEqual(
      requests,
      Array(expectedRequests).fill(SUPPORTED_MODELS[0].url),
      "only transport failures get a fresh Start-time load",
    );
    await page.evaluate(() => window.finishCachePut?.());
  });
}

for (const invalid of ["short body", "bad digest"]) {
  test(`a model retry replaces an HTTP-cached ${invalid}`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const complete = Buffer.from("Complete verified model fixture");
    const invalidBytes =
      invalid === "short body"
        ? complete.subarray(1)
        : Buffer.alloc(complete.byteLength);
    let downloads = 0;
    const http = await startStaticServer({
      handle(_request, response, url) {
        if (url.pathname === "/cache-fixture.html") {
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end("<!doctype html>");
          return true;
        }
        if (url.pathname !== "/cache-fixture.vrm") return false;
        downloads++;
        response.writeHead(200, {
          "Cache-Control": "public, max-age=300",
          "Content-Type": "application/octet-stream",
        });
        response.end(downloads === 1 ? invalidBytes : complete);
        return true;
      },
    });
    t.after(() => new Promise((resolve) => http.server.close(resolve)));
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(`${http.base}/cache-fixture.html`);
    const pin = {
      url: `${http.base}/cache-fixture.vrm`,
      sha256: createHash("sha256").update(complete).digest("hex"),
      bytes: complete.byteLength,
    };

    // Request interception disables the browser HTTP cache. The served model
    // and a null Cache API argument let this exercise only the HTTP cache.
    const load = () =>
      page.evaluate(async (pin) => {
        const { modelBytes } = await import("/avatar/model.js");
        return [...new Uint8Array(await modelBytes(pin, null))];
      }, pin);
    assert.deepEqual(await load(), [...complete]);
    assert.equal(downloads, 2, "the retry reached the origin");
    assert.deepEqual(await load(), [...complete]);
    assert.equal(downloads, 2, "the next load reused the refreshed HTTP cache");
  });
}

for (const [width, widening] of [
  [1024, "before Start"],
  [1024, "before Start pending"],
  [1024, "after Start"],
  [390, "none"],
  [1440, "CSS hidden"],
]) {
  test(`hidden preflight skips models at ${width}px (${widening})`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const beforeStart = widening.startsWith("before Start");
    const pending = widening === "before Start pending";
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    t.after(async () => {
      release();
      await page.close();
    });
    const bytes = Buffer.from("Verified bytes for a widened avatar stage");
    const requested = [];
    const renderers = [];
    const failed = [];
    page.on("requestfailed", (request) => {
      if (SUPPORTED_MODELS.some((model) => request.url() === model.url))
        failed.push(request.url());
    });
    page.on("request", (request) => {
      if (request.url().endsWith("/avatar/vrm.js"))
        renderers.push(request.url());
    });
    await page.addInitScript(() => {
      Object.defineProperty(window, "caches", {
        value: {
          keys: async () => [],
          open: async () => ({
            match: async () => undefined,
            put: async () => {
              window.verifiedPreloads = (window.verifiedPreloads ?? 0) + 1;
            },
          }),
        },
      });
    });
    await routeModelFixture(page, bytes);
    await routeRenderer(page);
    for (const model of SUPPORTED_MODELS) {
      await page.route(model.url, async (route) => {
        requested.push(route.request().url());
        if (pending) await held;
        if (route.request().failure()) return;
        return route.fulfill({
          contentType: "application/octet-stream",
          body: bytes,
        });
      });
    }
    if (widening === "CSS hidden") {
      await page.route("**/styles.css", (route) =>
        route.fulfill({
          contentType: "text/css",
          body:
            read("web/styles.css") +
            "\n#jim-avatar { display: none !important; }\n",
        }),
      );
    }
    await page.route("**/api/token", (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Fixture has no room" },
      }),
    );
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator("#audio-heard").click();
    await page.locator("#camera-skip").click();
    await page.waitForFunction(
      () => !document.querySelector("#audio-check-join").disabled,
    );
    const choice = page.locator("#interviewer-avatar");
    for (const id of [
      SUPPORTED_MODELS[1].id,
      SUPPORTED_MODELS[0].id,
      SUPPORTED_MODELS[1].id,
    ]) {
      await choice.selectOption(id);
    }
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(
      await page
        .locator("#jim-avatar")
        .evaluate((node) => getComputedStyle(node).display),
      "none",
    );
    if (widening === "CSS hidden") {
      assert.equal(
        await page
          .locator("#jim-stage")
          .evaluate((node) => node.classList.contains("compact")),
        false,
      );
    }
    assert.deepEqual(
      requested,
      [],
      "neither supported model is prefetched while hidden",
    );
    assert.deepEqual(renderers, []);
    if (beforeStart) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector("#jim-avatar")).display !==
          "none",
      );
      await until(
        () => requested.length === 1,
        "widening starts prefetch before Start",
      );
      assert.equal(await page.locator("#audio-check").isVisible(), true);
      if (!pending)
        await page.waitForFunction(() => window.verifiedPreloads === 1);
      await until(
        () => renderers.length === 1,
        "widening warms renderer import",
      );
      if (pending)
        assert.equal(await page.locator("#jim-avatar canvas").count(), 0);
      else {
        await page.waitForFunction(
          () =>
            document.querySelector("#jim-avatar").dataset.avatarState ===
            "ready",
        );
        assert.equal(await page.locator("#jim-avatar canvas").count(), 1);
      }
      await page.setViewportSize({ width: 1024, height: 1000 });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector("#jim-avatar")).display ===
          "none",
      );
      if (pending)
        await until(
          () => failed.length === 1,
          "narrowing aborts the pending prefetch",
        );
      else
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
      await page.setViewportSize({ width: 1440, height: 1000 });
      await until(
        () => requested.length === 2,
        "widening again prepares a new prefetch",
      );
      if (!pending)
        await page.waitForFunction(() => window.verifiedPreloads === 2);
      assert.deepEqual(requested, [
        SUPPORTED_MODELS[1].url,
        SUPPORTED_MODELS[1].url,
      ]);
      assert.equal(renderers.length, 1, "ES modules share the warmed import");
    }
    const token = page.waitForRequest((request) =>
      request.url().endsWith("/api/token"),
    );
    await page.locator("#audio-check-join").click();
    await token;
    if (!beforeStart) {
      assert.deepEqual(
        requested,
        [],
        "Start also avoids loading a hidden avatar",
      );
      assert.deepEqual(renderers, []);
    }
    if (widening === "after Start") {
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    if (pending) {
      assert.equal(
        await page.evaluate(() => window.renderedBytes),
        undefined,
        "joining does not wait for the prefetch",
      );
      release();
    }
    if (beforeStart || widening === "after Start") {
      await page.waitForFunction(
        () =>
          document.querySelector("#jim-avatar").dataset.avatarState === "ready",
      );
      assert.deepEqual(
        requested,
        Array(beforeStart ? 2 : 1).fill(SUPPORTED_MODELS[1].url),
        "Start reuses its prefetch without a third request",
      );
      assert.deepEqual(await page.evaluate(() => window.renderedBytes), [
        ...bytes,
      ]);
      assert.equal(renderers.length, 1);
    }
  });
}

for (const mode of ["preflight", "ordinary"])
  for (const model of SUPPORTED_MODELS) {
    test(`model framing reaches the renderer (${mode}, ${model.id})`, async (t) => {
      if (!browser) return t.skip("playwright chromium unavailable");
      const page = await browser.newPage();
      t.after(() => page.close());
      const bytes = Buffer.from("Verified framing fixture");
      const requests = [];
      await page.addInitScript(() =>
        Object.defineProperty(window, "caches", { value: undefined }),
      );
      await page.route("**/framing-fixture.html", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><div id="mount"></div>',
        }),
      );
      await routeModelFixture(page, bytes);
      await page.route(model.url, (route) => {
        requests.push(route.request().url());
        return route.fulfill({
          contentType: "application/octet-stream",
          body: bytes,
        });
      });
      await page.route("**/avatar/vrm.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `export function loadVrm(options) {
          window.framingDropM = options.framingDropM;
          return { apply() {}, dispose() {} };
        }`,
        }),
      );
      await page.goto(`${base}/framing-fixture.html`);
      const drop = await page.evaluate(
        async ({ mode, id }) => {
          const { createModelPreload, loadAvatarModel } =
            await import("/avatar/model.js");
          const mount = document.querySelector("#mount");
          if (mode === "ordinary") await loadAvatarModel(mount, undefined, id);
          else {
            const preload = createModelPreload();
            preload.select(id);
            const bytes = await preload.preview(undefined, id);
            await preload.load(mount, undefined, id, bytes);
          }
          return window.framingDropM;
        },
        { mode, id: model.id },
      );
      assert.equal(
        typeof drop,
        "number",
        "the renderer must receive explicit framing",
      );
      assert.equal(drop, model.framingDropM);
      assert.deepEqual(requests, [model.url]);
    });
  }

for (const preparation of ["downloading", "parsing", "ready"]) {
  test(`recording setup leaves a hidden avatar released (${preparation})`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    t.after(async () => {
      release();
      await page.close();
    });
    const bytes = Buffer.from("Verified bytes for recording setup resize");
    const requested = [];
    await page.addInitScript(
      (urls) => {
        Object.defineProperty(window, "caches", { value: undefined });
        window.modelAborts = 0;
        const fetch = window.fetch.bind(window);
        window.fetch = (input, options) => {
          if (urls.includes(input))
            options.signal.addEventListener(
              "abort",
              () => window.modelAborts++,
            );
          return fetch(input, options);
        };
      },
      SUPPORTED_MODELS.map((model) => model.url),
    );
    await routeModelFixture(page, bytes);
    await page.route("**/avatar/vrm.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `window.liveModels = 0; window.disposedModels = 0;
        export async function loadVrm({ mount }) {
          window.liveModels++;
          if (${preparation === "parsing"} && !window.finishModelParse)
            await new Promise(resolve => { window.finishModelParse = resolve; });
          const canvas = document.createElement('canvas'); mount.append(canvas);
          return { apply() {}, dispose() {
            canvas.remove(); window.liveModels--; window.disposedModels++;
          } };
        }`,
      }),
    );
    for (const model of SUPPORTED_MODELS)
      await page.route(model.url, async (route) => {
        requested.push(route.request().url());
        if (preparation === "downloading" && requested.length === 1) await held;
        await route
          .fulfill({ contentType: "application/octet-stream", body: bytes })
          .catch(() => {});
      });
    await routePendingRecordingStart(page);
    await page.route("**/api/token", (route) =>
      route.fulfill({ status: 503, json: { error: "Fixture has no room" } }),
    );
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    await until(() => requested.length === 1, "initial avatar preparation");
    if (preparation === "parsing")
      await page.waitForFunction(
        () => typeof window.finishModelParse === "function",
      );
    if (preparation === "ready")
      await page.waitForFunction(
        () =>
          document.querySelector("#jim-avatar").dataset.avatarState === "ready",
      );
    await page.locator("#audio-heard").click();
    await page.locator("#camera-skip").click();
    await page.waitForFunction(
      () => !document.querySelector("#local-recording-join").disabled,
    );
    await page.locator("#local-recording-join").click();
    await page.waitForFunction(
      () => typeof window.finishRecordingStart === "function",
    );
    await page.setViewportSize({ width: 1024, height: 1000 });
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector("#jim-avatar")).display ===
        "none",
    );
    const token = page.waitForRequest((request) =>
      request.url().endsWith("/api/token"),
    );
    await page.evaluate(() => window.finishRecordingStart(true));
    await token;
    assert.equal(
      await page.locator("#jim-avatar").getAttribute("data-avatar-state"),
      "stopped",
      "a compact handoff releases the preflight model",
    );
    if (preparation === "downloading")
      assert.equal(
        await page.evaluate(() => window.modelAborts),
        1,
        "hidden Start must abort its unconsumed download",
      );
    if (preparation === "parsing")
      await page.evaluate(() => window.finishModelParse());
    if (preparation !== "downloading")
      await page.waitForFunction(() => window.disposedModels === 1);
    assert.equal(await page.locator("#jim-avatar canvas").count(), 0);
    assert.equal(await page.evaluate(() => window.liveModels ?? 0), 0);
    assert.deepEqual(requested, [SUPPORTED_MODELS[0].url]);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(
      () =>
        document.querySelector("#jim-avatar").dataset.avatarState === "ready",
    );
    assert.deepEqual(
      requested,
      [SUPPORTED_MODELS[0].url, SUPPORTED_MODELS[0].url],
      "widening loads the committed choice without retained preflight bytes",
    );
    assert.equal(await page.evaluate(() => window.liveModels), 1);
  });
}

for (const started of [true, false]) {
  test(`Start locks the appearance while local recording is pending (${started})`, async (t) => {
    if (!browser) return t.skip("playwright chromium unavailable");
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => page.close());
    const requested = [];
    await page.route("https://raw.githubusercontent.com/**", async (route) => {
      requested.push(route.request().url());
      await route.fulfill({ status: 404, body: "Unavailable fixture" });
    });
    await routePendingRecordingStart(page);
    await page.route("**/api/token", (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Fixture has no room" },
      }),
    );
    await page.goto(`${base}/interview.html?problem=chargeback-pair-match`, {
      waitUntil: "domcontentloaded",
    });
    const choice = page.locator("#interviewer-avatar");
    await page.locator("#audio-heard").click();
    await page.locator("#camera-skip").click();
    const join = page.locator("#local-recording-join");
    await page.waitForFunction(
      () => !document.querySelector("#local-recording-join").disabled,
    );
    await join.click();
    await page.waitForFunction(
      () => typeof window.finishRecordingStart === "function",
    );
    assert.equal(
      await choice.isDisabled(),
      true,
      "Start locks before the recorder resolves",
    );
    await page.setViewportSize({ width: 1024, height: 1000 });
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector("#jim-avatar")).display ===
        "none",
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector("#jim-avatar")).display !==
        "none",
    );
    assert.deepEqual(
      requested,
      [SUPPORTED_MODELS[0].url],
      "recording setup cannot restart preflight prefetching",
    );
    await page.evaluate(() => {
      document.querySelector("#interviewer-avatar").value =
        "jim-business-male-04";
      document
        .querySelector("#interviewer-avatar")
        .dispatchEvent(new Event("change"));
    });
    await page.evaluate(
      (started) => window.finishRecordingStart(started),
      started,
    );
    if (started) {
      await page.waitForFunction(
        () => document.querySelector("#audio-check").hidden,
      );
      await page.waitForFunction(
        () =>
          document.querySelector("#jim-avatar").dataset.avatarState ===
          "unavailable",
      );
      assert.deepEqual(
        requested,
        [SUPPORTED_MODELS[0].url],
        "the Start-time appearance remains committed",
      );
    } else {
      await page.waitForFunction(
        () => !document.querySelector("#local-recording-join").disabled,
      );
      assert.equal(
        await choice.isDisabled(),
        false,
        "a failed recording attempt unlocks the selector",
      );
      assert.equal(await page.locator("#audio-check").isVisible(), true);
      await until(
        () => requested.includes(SUPPORTED_MODELS[1].url),
        "failed recording setup immediately resumes observation",
      );
      await page.setViewportSize({ width: 1024, height: 1000 });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector("#jim-avatar")).display ===
          "none",
      );
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      await page.setViewportSize({ width: 1440, height: 1000 });
      await until(
        () => requested.length === 3,
        "resumed preflight observes later widening",
      );
      await choice.selectOption("jim-business-male-04");
      await until(
        () => requested.includes(SUPPORTED_MODELS[1].url),
        "retry appearance prefetch",
      );
      await page.locator("#audio-check-join").click();
      await page.waitForFunction(
        () =>
          document.querySelector("#jim-avatar").dataset.avatarState ===
          "unavailable",
      );
      assert.equal(await choice.isDisabled(), true);
      assert.deepEqual(requested, [
        SUPPORTED_MODELS[0].url,
        SUPPORTED_MODELS[1].url,
        SUPPORTED_MODELS[1].url,
      ]);
    }
  });
}

test("an empty recording snapshot downloads nothing before its selected stage arrives", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage();
  const requested = [];
  let polls = 0;
  let release;
  const secondSnapshot = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/vendor/livekit-client.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.LivekitClient = {
      Room: class { remoteParticipants = new Map(); on() { return this; } async connect() {} },
      RoomEvent: {}, Track: { Source: { Camera: "camera" } }
    };`,
    }),
  );
  await page.route("https://raw.githubusercontent.com/**", async (route) => {
    requested.push(route.request().url());
    await route.fulfill({ status: 404, body: "Unavailable model fixture" });
  });
  await page.route("**/api/recording/replay*", async (route) => {
    polls += 1;
    if (polls === 1) return route.fulfill({ json: { events: [], seq: -1 } });
    await secondSnapshot;
    await route.fulfill({
      json: {
        events: [
          { kind: "avatar", payload: { state: "thinking" } },
          {
            kind: "stage",
            payload: {
              title: "Recorded problem",
              avatarId: "jim-business-male-04",
            },
          },
        ],
        seq: 1,
      },
    });
  });
  try {
    await page.goto(
      `${base}/recording/index.html?url=ws://fixture.invalid&token=test-not-a-credential`,
      { waitUntil: "domcontentloaded" },
    );
    const selected = page.waitForRequest(
      (request) => request.url() === SUPPORTED_MODELS[1].url,
    );
    await page.waitForRequest((request) =>
      request.url().includes("/api/recording/replay"),
    );
    assert.deepEqual(requested, []);
    release();
    await selected;
    await page.waitForFunction(
      () =>
        document.querySelector("#jim-avatar").dataset.avatarState ===
        "unavailable",
    );
    await page.evaluate(async () => {
      const { applyReplayEvent } = await import("/recording/recording.js");
      applyReplayEvent({
        kind: "stage",
        payload: { avatarId: "jim-business-male-04" },
      });
    });
    assert.deepEqual(requested, [SUPPORTED_MODELS[1].url]);
    assert.equal(
      await page.locator("#problem-title").textContent(),
      "Recorded problem",
    );
  } finally {
    release();
    await page.close();
  }
});
