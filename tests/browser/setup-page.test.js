// Run with: node --test tests/browser/setup-page.test.js
// The setup page is embedded in Rust, so serve that exact HTML to Chromium.

import assert from "node:assert/strict";

import { read } from "./source.js";
import { base, browser, browserSuite, it, openPage } from "./suite.js";

const source = read("src/web/setup.rs");
const start = source.indexOf('const SETUP_PAGE: &str = r#"');
assert.notEqual(start, -1, "setup page constant exists");
const htmlStart = start + 'const SETUP_PAGE: &str = r#"'.length;
const htmlEnd = source.indexOf('"#;', htmlStart);
assert.notEqual(htmlEnd, -1, "setup page constant ends");
const html = source.slice(htmlStart, htmlEnd);
// The lobby's palette is the theme plus the lobby's own rules, in page order.
const lobbyCss = read("web/theme.css") + read("web/styles.css");
const paletteTokens = [
  ...new Set([...html.matchAll(/^\s+(--[a-z-]+):/gm)].map((match) => match[1])),
];
assert.ok(paletteTokens.length > 0, "setup palette tokens exist");

let submissions = [];
// What /api/setup/offer answers, or null for the 404 of no offer.
let offered = null;
// What GET /api/setup answers: null for the cold-start service, or the running
// config's summary when the page is Change keys.
let running = null;
// What a submission is answered with, or null for a refusal.
let saved = null;

browserSuite({
  handle: async (request, response, url) => {
    if (url.pathname === "/setup") {
      response.setHeader("content-type", "text/html");
      response.end(html);
      return true;
    }
    if (url.pathname === "/api/setup/offer") {
      response.statusCode = offered ? 200 : 404;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(offered ?? {}));
      return true;
    }
    if (url.pathname === "/api/setup" && request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(running ?? { configured: false }));
      return true;
    }
    if (url.pathname === "/api/setup") {
      let body = "";
      for await (const chunk of request) body += chunk;
      submissions.push(JSON.parse(body));
      // A save leaves the running server with a restart pending, as the server does.
      if (saved && running) running = { ...running, restartPending: true };
      response.statusCode = saved ? 200 : 400;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(saved ?? { error: "Check the LiveKit credentials" }),
      );
      return true;
    }
    return false;
  },
});

it("setup palette stays aligned with the lobby", async (t) => {
  for (const colorScheme of ["light", "dark"]) {
    const setupPage = await browser.newPage({ colorScheme });
    const lobbyPage = await browser.newPage({ colorScheme });
    t.after(() => Promise.all([setupPage.close(), lobbyPage.close()]));
    await setupPage.goto(`${base}/setup`);
    await lobbyPage.setContent('<body class="practice-page"></body>');
    await lobbyPage.addStyleTag({ content: lobbyCss });

    const tokensOn = (page, selector) =>
      page.locator(selector).evaluate((element, names) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(
          names.map((name) => [name, style.getPropertyValue(name)]),
        );
      }, paletteTokens);
    const setupTokens = await tokensOn(setupPage, ":root");
    const lobbyTokens = await tokensOn(lobbyPage, ".practice-page");
    for (const name of paletteTokens) {
      const compact = (value) => value.replace(/\s+/g, "");
      assert.equal(
        compact(setupTokens[name]),
        compact(lobbyTokens[name]),
        `${colorScheme} ${name} differs from the lobby`,
      );
    }
  }
});

// The desktop app's starting page loads before any server can serve the lobby's
// stylesheet, so it carries a copy; this is what keeps the copy from drifting.
it("desktop start page palette stays aligned with the lobby", async (t) => {
  const startCss = read("desktop/ui/start.css");
  const startTokens = [
    ...new Set(
      [...startCss.matchAll(/^\s+(--[a-z-]+):/gm)].map((match) => match[1]),
    ),
  ];
  assert.ok(startTokens.length > 0, "start page tokens exist");
  for (const colorScheme of ["light", "dark"]) {
    const startPage = await browser.newPage({ colorScheme });
    const lobbyPage = await browser.newPage({ colorScheme });
    t.after(() => Promise.all([startPage.close(), lobbyPage.close()]));
    await startPage.setContent("<body></body>");
    await startPage.addStyleTag({ content: startCss });
    await lobbyPage.setContent('<body class="practice-page"></body>');
    await lobbyPage.addStyleTag({ content: lobbyCss });

    const tokensOn = (page, selector) =>
      page.locator(selector).evaluate((element, names) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(
          names.map((name) => [name, style.getPropertyValue(name)]),
        );
      }, startTokens);
    const startValues = await tokensOn(startPage, ":root");
    const lobbyValues = await tokensOn(lobbyPage, ".practice-page");
    const compact = (value) => value.replace(/\s+/g, "");
    let compared = 0;
    for (const name of startTokens) {
      // A token the lobby does not define is the start page's own.
      if (!lobbyValues[name].trim()) continue;
      compared++;
      assert.equal(
        compact(startValues[name]),
        compact(lobbyValues[name]),
        `${colorScheme} ${name} differs from the lobby`,
      );
    }
    assert.ok(
      compared >= 8,
      `${colorScheme}: only ${compared} tokens compared`,
    );
  }
});

it("setup shows distinct credential groups without narrow-screen overflow", async (t) => {
  for (const colorScheme of ["light", "dark"]) {
    const page = await openPage(t, {
      viewport: { width: 320, height: 800 },
      colorScheme,
    });
    await page.goto(`${base}/setup`);
    assert.equal(await page.locator("fieldset").count(), 2);
    assert.match(
      await page.locator("fieldset").first().innerText(),
      /Required/i,
    );
    assert.match(
      await page.locator("fieldset").last().innerText(),
      /Needed for the interviewer/i,
    );
    // Beside the key, so whoever enters it learns whose project pays.
    assert.match(
      await page.locator("fieldset").last().innerText(),
      /Each Gemini Live turn is billed on the whole context it runs in, to the Google AI project of whichever configured key it uses: this key or an exported key list, unless the interview's LiveKit provider sets Google keys of its own\./,
    );
    // The report requests spend keys from the same list, so a note naming Live
    // alone would understate what the operator is charged for. They fail over
    // apart from Live, so with keys from two projects a report can bill the
    // other one, and the note must not promise a single project.
    assert.match(
      await page.locator("fieldset").last().innerText(),
      /The reports, interim reviews and phase judge draw from the same configured keys and bill the project of whichever key each request uses\./,
    );
    assert.doesNotMatch(
      await page.locator("fieldset").last().innerText(),
      /same project/,
    );
    assert.equal(await page.locator("input:required").count(), 3);
    assert.equal(await page.locator("#googleApiKey:required").count(), 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
      `${colorScheme} setup overflows a 320px viewport`,
    );
    const button = page.locator("#submit");
    const bodyColor = await page
      .locator("body")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(
      bodyColor,
      colorScheme === "light" ? "rgb(246, 246, 249)" : "rgb(17, 17, 15)",
    );
    assert.equal(
      await button.evaluate((el) => getComputedStyle(el).backgroundColor),
      colorScheme === "light" ? "rgb(110, 43, 240)" : "rgb(116, 76, 230)",
    );
  }
});

it("setup validates required fields and preserves retry after server error", async (t) => {
  submissions = [];
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  assert.notEqual(
    await page
      .locator("#status")
      .evaluate((element) => getComputedStyle(element).display),
    "none",
    "the live status region is present before its first update",
  );
  await page.locator("#submit").click();
  assert.equal(submissions.length, 0, "empty required fields block submission");

  await page.locator("#livekitUrl").fill("wss://example.livekit.cloud");
  await page.locator("#livekitApiKey").fill("key");
  await page.locator("#livekitApiSecret").fill("secret");
  await page.locator("#submit").click();
  await page.locator("#status.error").waitFor();
  assert.equal(
    await page.locator("#status").innerText(),
    "Check the LiveKit credentials",
  );
  assert.equal(await page.locator("#submit").isEnabled(), true);
  assert.deepEqual(submissions, [
    {
      livekitUrl: "wss://example.livekit.cloud",
      livekitApiKey: "key",
      livekitApiSecret: "secret",
      googleApiKey: "",
    },
  ]);
});

const configFile = (name, text) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(text),
});

it("setup fills its fields from a chosen config file without sending it", async (t) => {
  submissions = [];
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  assert.notEqual(
    await page
      .locator("#import-status")
      .evaluate((element) => getComputedStyle(element).display),
    "none",
    "the import status region is present before its first update",
  );
  assert.equal(
    await page.locator("#import-file").isVisible(),
    false,
    "the button stands in for the file input",
  );

  // What read_config_file accepts: comments, blank lines, spaces around the
  // equals sign, quotes at either end, an export a shell would take, and keys
  // Setup does not take.
  await page
    .locator("#import-file")
    .setInputFiles(
      configFile(
        "codetrial.env.local",
        [
          "# saved by the CLI",
          "",
          'LIVEKIT_URL = "wss://example.livekit.cloud"',
          "export LIVEKIT_API_KEY=key",
          "LIVEKIT_API_SECRET='secret'",
          "export\tGOOGLE_API_KEY=google",
          "CODETRIAL_DB_PATH=/elsewhere/codetrial.db",
        ].join("\r\n"),
      ),
    );
  await page.locator("#import-status.ok").waitFor();
  assert.match(
    await page.locator("#import-status").innerText(),
    /^Filled from codetrial\.env\.local\./,
  );
  assert.equal(submissions.length, 0, "importing sends nothing");
  for (const [field, value] of [
    ["#livekitUrl", "wss://example.livekit.cloud"],
    ["#livekitApiKey", "key"],
    ["#livekitApiSecret", "secret"],
    ["#googleApiKey", "google"],
  ]) {
    assert.equal(await page.locator(field).inputValue(), value, field);
  }

  await page.locator("#submit").click();
  await page.locator("#status.error").waitFor();
  assert.deepEqual(submissions, [
    {
      livekitUrl: "wss://example.livekit.cloud",
      livekitApiKey: "key",
      livekitApiSecret: "secret",
      googleApiKey: "google",
    },
  ]);
});

it("setup takes the first key of an imported rotation list and says so", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  await page
    .locator("#import-file")
    .setInputFiles(
      configFile(
        "rotation.env",
        [
          "LIVEKIT_URL=wss://example.livekit.cloud",
          "LIVEKIT_API_KEY=key",
          "LIVEKIT_API_SECRET=secret",
          "GOOGLE_API_KEY=single",
          "GOOGLE_API_KEYS= first , second ",
        ].join("\n"),
      ),
    );
  await page.locator("#import-status.ok").waitFor();
  assert.equal(await page.locator("#googleApiKey").inputValue(), "first");
  assert.match(
    await page.locator("#import-status").innerText(),
    /GOOGLE_API_KEYS lists 2 keys; Setup saves the first/,
  );
});

it("setup refuses an imported file it cannot read and keeps the fields", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  await page.locator("#livekitApiKey").fill("typed");

  await page
    .locator("#import-file")
    .setInputFiles(
      configFile(
        "broken.env",
        "LIVEKIT_URL=wss://example.livekit.cloud\nnot a setting\n",
      ),
    );
  await page.locator("#import-status.error").waitFor();
  assert.equal(
    await page.locator("#import-status").innerText(),
    "broken.env: line 2 is not KEY=value",
  );
  assert.equal(await page.locator("#livekitApiKey").inputValue(), "typed");

  await page
    .locator("#import-file")
    .setInputFiles(
      configFile("partial.env", "LIVEKIT_URL=wss://example.livekit.cloud\n"),
    );
  // The status already shows the last refusal, so wait for this one.
  await page
    .locator("#import-status.error", { hasText: "partial.env" })
    .waitFor();
  assert.match(
    await page.locator("#import-status").innerText(),
    /^partial\.env does not set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET\.$/,
  );
  assert.equal(await page.locator("#livekitApiKey").inputValue(), "typed");
  assert.equal(await page.locator("#livekitUrl").inputValue(), "");
});

it("setup offers nothing when the launcher found no config", async (t) => {
  offered = null;
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  await page.locator("#offer[data-checked]").waitFor({ state: "attached" });
  assert.equal(await page.locator("#offer").isVisible(), false);
  assert.equal(await page.locator("#import-status").innerText(), "");
});

it("setup names an offered config and uses it without the keys", async (t) => {
  submissions = [];
  offered = {
    path: "/home/me/checkout/config/codetrial.env.local",
    livekitEndpoint: "wss://example.livekit.cloud",
    google: true,
    note: null,
  };
  t.after(() => {
    offered = null;
  });
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  await page.locator("#offer").waitFor();
  assert.equal(
    await page.locator("#offer-text").innerText(),
    "Keys found in /home/me/checkout/config/codetrial.env.local: LiveKit " +
      "wss://example.livekit.cloud, with a Google key.",
  );

  await page.locator("#use-offer").click();
  await page.locator("#offer-status.error").waitFor();
  assert.deepEqual(submissions, [{ useOffer: true }]);
  assert.equal(
    await page.locator("#offer-status").innerText(),
    "Check the LiveKit credentials",
  );
  assert.equal(await page.locator("#use-offer").isEnabled(), true);
  assert.equal(await page.locator("#submit").isEnabled(), true);
  // A refusal hands the keyboard back to the button that was pressed, and the
  // button's description is the line naming whose keys it uses.
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "use-offer",
  );
  assert.equal(
    await page.locator("#use-offer").getAttribute("aria-describedby"),
    "offer-text",
  );
  for (const field of ["#livekitUrl", "#livekitApiKey", "#livekitApiSecret"]) {
    assert.equal(await page.locator(field).inputValue(), "", field);
  }
});

it("setup reports an offered config it cannot use", async (t) => {
  offered = {
    path: "/home/me/codetrial.env.local",
    error:
      "/home/me/codetrial.env.local does not set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET.",
  };
  t.after(() => {
    offered = null;
  });
  const page = await openPage(t);
  await page.goto(`${base}/setup`);
  await page.locator("#offer").waitFor();
  assert.match(
    await page.locator("#offer-text").innerText(),
    /^\/home\/me\/codetrial\.env\.local does not set LIVEKIT_URL/,
  );
  assert.equal(await page.locator("#use-offer").isVisible(), false);
  assert.equal(await page.locator("#import-status").innerText(), "");
});

const inView = (page, selector) =>
  page.locator(selector).evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  });

it("change keys keeps blank fields, asks for the code and says a restart is due", async (t) => {
  submissions = [];
  running = {
    configured: true,
    livekitEndpoint: "wss://example.livekit.cloud",
    googleApiKey: false,
    restartPending: false,
  };
  t.after(() => {
    running = null;
    saved = null;
  });
  const page = await openPage(t, { viewport: { width: 320, height: 800 } });
  await page.goto(`${base}/setup`);
  await page.getByRole("heading", { name: "Change keys" }).waitFor();
  assert.equal(
    await page.locator("#current-keys").innerText(),
    "This server uses LiveKit at wss://example.livekit.cloud, without a Google API key.",
  );
  // Only the code: a blank key is one the file keeps.
  assert.deepEqual(
    await page
      .locator("input:required")
      .evaluateAll((inputs) => inputs.map((input) => input.id)),
    ["code"],
  );
  assert.equal(await page.locator("#offer").isVisible(), false);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "change keys overflows a 320px viewport",
  );

  // A refused save leaves the form as it was, ready to try again.
  await page.locator("#code").fill("printed-code");
  await page.locator("#submit").click();
  await page.locator("#status.error").waitFor();
  assert.equal(await page.locator("#submit").isEnabled(), true);
  // Its reason is beside the button, so the page stays there.
  assert.equal(await inView(page, "#status"), true);

  saved = { saved: true };
  await page.locator("#googleApiKey").fill("new-google");
  await page.locator("#submit").click();
  await page.locator("#restart-notice").waitFor();
  assert.equal(
    await inView(page, "#restart-notice"),
    true,
    "notice is off screen",
  );
  // Its first line is what counts when the notice is taller than the window, so
  // it sits at the top, one `scroll-margin-top` down.
  const notice = await page.locator("#restart-notice").boundingBox();
  assert.equal(Math.round(notice.y), 16);
  assert.match(
    await page.locator("#restart-notice").innerText(),
    /Until then it keeps using the old ones, and so does every interview it starts\./,
  );
  assert.equal(await page.locator("#submit").isEnabled(), false);
  const blank = { livekitUrl: "", livekitApiKey: "", livekitApiSecret: "" };
  assert.deepEqual(submissions, [
    { ...blank, googleApiKey: "", code: "printed-code" },
    { ...blank, googleApiKey: "new-google", code: "printed-code" },
  ]);

  // Until the restart, coming back says so and offers no second save.
  running = { ...running, restartPending: true };
  await page.reload();
  await page.locator("#restart-notice").waitFor();
  assert.equal(await page.locator("#submit").isEnabled(), false);
});

it("a refused save keeps its reason in view when the restart notice appears late", async (t) => {
  const page = await openPage(t, { viewport: { width: 320, height: 800 } });
  // The form can be sent before the page learns that a restart is pending.
  const held = {};
  await page.route("**/api/setup", (route) => {
    held[route.request().method()] = route;
  });
  await page.goto(`${base}/setup`);
  await page.locator("#livekitUrl").fill("wss://example.livekit.cloud");
  await page.locator("#livekitApiKey").fill("key");
  await page.locator("#livekitApiSecret").fill("secret");
  const sent = page.waitForRequest((request) => request.method() === "POST");
  await page.locator("#submit").click();
  await sent;
  await held.GET.fulfill({
    json: {
      configured: true,
      livekitEndpoint: "wss://example.livekit.cloud",
      googleApiKey: false,
      restartPending: true,
    },
  });
  await page.locator("#restart-notice").waitFor();
  await held.POST.fulfill({ status: 403, json: { error: "Enter the code." } });
  await page.locator("#status.error").waitFor();
  assert.equal(await inView(page, "#status"), true, "the reason is off screen");
});

it("change keys in the desktop app says the app restarts on the new keys", async (t) => {
  submissions = [];
  running = {
    configured: true,
    livekitEndpoint: "wss://example.livekit.cloud",
    googleApiKey: true,
    restartPending: false,
    appRestarts: true,
  };
  t.after(() => {
    running = null;
    saved = null;
  });
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${base}/setup`);
  await page.getByRole("heading", { name: "Change keys" }).waitFor();

  saved = { saved: true, appRestarts: true };
  await page.locator("#code").fill("printed-code");
  await page.locator("#googleApiKey").fill("new-google");
  await page.locator("#submit").click();
  await page.locator("#restart-notice").waitFor();
  assert.equal(await inView(page, "#restart-notice"), true);
  const appRestarts =
    /^The app starts the server again on the new keys once no interview is running\./;
  assert.match(await page.locator("#restart-notice").innerText(), appRestarts);
  assert.match(
    await page.locator("#restart-notice").innerText(),
    /An interview still running 100 minutes after the save is ended without its report\./,
  );
  assert.match(
    await page.locator("#restart-notice").innerText(),
    /Reciprocal practice sessions are not waited for: .* recording .* transcript .* neither it nor one still preparing its AI suggestions gets them\.$/,
  );

  // A reload while the app waits for a running interview says the same.
  await page.reload();
  await page.locator("#restart-notice").waitFor();
  assert.match(await page.locator("#restart-notice").innerText(), appRestarts);
  assert.equal(await page.locator("#submit").isEnabled(), false);

  // The restarted server has no restart pending: the page goes to the lobby
  // rather than leaving the person on a notice that no longer holds.
  await page.waitForTimeout(2500);
  assert.equal(new URL(page.url()).pathname, "/setup", "still waiting");
  running = { ...running, restartPending: false };
  await page.waitForURL(`${base}/`, { timeout: 5000 });
});
