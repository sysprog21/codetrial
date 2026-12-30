// Run with: node --test tests/browser/compiler-diagnostic-navigation.test.js

import assert from "node:assert/strict";

import {
  codePacketCount,
  countInputEvents,
  editorState,
  interviewPage,
  replaceCode,
  waitForLocations,
} from "./diagnostic-navigation-fixture.js";
import {
  FAKE_MEDIA,
  browserSuite,
  it,
  waitForText,
  waitForWords,
} from "./suite.js";

let compilerReply = null;

const runtimeConfig = `globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED = true;
globalThis.CODETRIAL_COMPILER_EXPLORER_BASE_URL = globalThis.location.origin;
globalThis.CODETRIAL_RECORDING_ENABLED = false;
globalThis.CODETRIAL_CONSENT_VERSION = "";
globalThis.CODETRIAL_REPLAY_VERSION = 1;
`;

const requestText = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

browserSuite({
  args: FAKE_MEDIA,
  runtimeConfig,
  handle: async (request, response, url) => {
    if (!url.pathname.startsWith("/api/compiler/")) return false;
    const payload = JSON.parse(await requestText(request));
    const reply = await compilerReply(payload.source);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(reply));
    return true;
  },
});

const compilationFailure = (lines) => ({
  didExecute: false,
  stderr: lines.map((text) => ({ text })),
});

function locationsIn(source, names, withColumns = true) {
  const lines = source.split("\n");
  const positions = names.map((name) => {
    const line = lines.findIndex((text) => text.includes(name)) + 1;
    assert.ok(line > 0, `${name} is present in the submitted source`);
    return `<source>:${line}${withColumns ? ":17" : ""}: error: ${name}`;
  });
  return compilationFailure([
    ...positions,
    `<source>:${lines.length + 1}:9: error: harness-only`,
    "/usr/include/string.h:2:17: note: external header",
  ]);
}

function javaLocationsIn(source, names) {
  const reply = locationsIn(source, names, false);
  reply.stderr.splice(
    1,
    0,
    { text: "<source>:1:2: candidate source text" },
    { text: "        ^" },
  );
  return reply;
}

it("multiple C diagnostics navigate by keyboard without editing or publishing code", async (t) => {
  compilerReply = (source) =>
    locationsIn(source, ["missing_first", "missing_second"]);
  const { page, errors } = await interviewPage(t, "c", "marquee-letter-tiles", {
    connected: true,
  });
  const code = [
    "bool canSpellFromTiles(char* message, char* tiles) {",
    ...Array.from({ length: 60 }, (_, index) => `  // filler ${index}`),
    "  int first = missing_first;",
    ...Array.from({ length: 20 }, (_, index) => `  // more ${index}`),
    "  int second = missing_second;",
    "  return true;",
    "}",
  ].join("\n");
  const starter = await replaceCode(page, code);
  await countInputEvents(page);

  await page.click("#run-tests");
  await waitForLocations(page, 2);
  const buttons = page.locator("[data-diagnostic-line]");
  assert.equal(
    await buttons.nth(0).getAttribute("aria-label"),
    "<source>:62:17, go to editor line 62",
  );
  assert.equal(
    await buttons.nth(1).getAttribute("aria-label"),
    "<source>:83:17, go to editor line 83",
  );
  const output = await page.locator("#results-content pre").innerText();
  assert.ok(output.indexOf("missing_first") < output.indexOf("missing_second"));
  assert.match(output, /harness-only/);
  assert.match(output, /external header/);

  const packetsBeforeNavigation = await codePacketCount(page);
  await buttons.nth(1).focus();
  await page.keyboard.press("Enter");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const navigated = await editorState(page);
  const secondStart = code.indexOf("  int second = missing_second;");
  assert.equal(navigated.start, secondStart);
  assert.equal(navigated.end, secondStart);
  assert.equal(navigated.focused, true);
  assert.equal(navigated.activeLine, "82");
  assert.ok(navigated.scrolls[0] > 0);
  assert.deepEqual(navigated.scrolls.slice(1), [
    navigated.scrolls[0],
    navigated.scrolls[0],
  ]);
  assert.equal(navigated.value, code);
  assert.equal(navigated.inputEvents, 0);
  assert.equal(await codePacketCount(page), packetsBeforeNavigation);

  await buttons.nth(0).click();
  const firstNavigation = await editorState(page);
  assert.equal(
    firstNavigation.start,
    code.indexOf("  int first = missing_first;"),
  );
  assert.equal(firstNavigation.value, code);
  assert.equal(firstNavigation.inputEvents, 0);
  assert.equal(await codePacketCount(page), packetsBeforeNavigation);

  await page.keyboard.press("ControlOrMeta+Z");
  await page.waitForFunction(
    (expected) => document.querySelector("#editor").value === expected,
    starter,
  );
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await page.waitForFunction(
    (expected) => document.querySelector("#editor").value === expected,
    code,
  );

  compilerReply = () => ({
    didExecute: true,
    code: 1,
    stderr: [{ text: "<source>:1:2: candidate runtime text" }],
  });
  await page.click("#run-tests");
  await waitForWords(page, "#results-content pre", "candidate runtime text");
  assert.equal(await page.locator("[data-diagnostic-line]").count(), 0);
  assert.deepEqual(errors, []);
});

it("Java locations without columns use the pending run snapshot and newer runs replace it", async (t) => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  compilerReply = async (source) => {
    await held;
    return javaLocationsIn(source, ["missing_first", "missing_second"]);
  };
  const { page, errors } = await interviewPage(t, "java");
  try {
    const firstCode = [
      "class Solution {",
      "  boolean canSpellFromTiles(String message, String tiles) {",
      "    int first = missing_first;",
      "    int second = missing_second;",
      "    return true;",
      "  }",
      "}",
    ].join("\n");
    await replaceCode(page, firstCode);
    await Promise.all([
      page.waitForRequest((request) =>
        request.url().includes("/api/compiler/"),
      ),
      page.click("#run-tests"),
    ]);
    const changedCode = firstCode.replace(
      "    int first = missing_first;",
      "    // edited while compiling\n    int first = missing_first;",
    );
    await replaceCode(page, changedCode);
    const beforeStaleActivation = await editorState(page);
    release();
    await waitForLocations(page, 2);
    await page
      .getByRole("button", {
        name: "<source>:3, go to editor line 3",
      })
      .click();
    await waitForText(
      page,
      "[data-diagnostic-navigation-status]",
      "Code or language has changed. Run tests again to navigate to this location.",
    );
    const afterStaleActivation = await editorState(page);
    assert.equal(afterStaleActivation.value, changedCode);
    assert.equal(afterStaleActivation.start, beforeStaleActivation.start);
    assert.equal(afterStaleActivation.end, beforeStaleActivation.end);

    compilerReply = (source) =>
      javaLocationsIn(source, ["missing_first", "missing_second"]);
    await page.click("#run-tests");
    await waitForWords(page, '[data-diagnostic-line="4"]', "<source>:4");
    assert.match(
      await page.locator("#results-content pre").innerText(),
      /<source>:1:2: candidate source text/,
    );
    await page
      .getByRole("button", {
        name: "<source>:4, go to editor line 4",
      })
      .press(" ");
    const freshNavigation = await editorState(page);
    assert.equal(
      freshNavigation.start,
      changedCode.indexOf("    int first = missing_first;"),
    );
    assert.equal(freshNavigation.focused, true);

    await page.selectOption("#language-select", "cpp");
    const beforeLanguageMismatch = await editorState(page);
    await page
      .getByRole("button", {
        name: "<source>:4, go to editor line 4",
      })
      .click();
    await waitForText(
      page,
      "[data-diagnostic-navigation-status]",
      "Code or language has changed. Run tests again to navigate to this location.",
    );
    const afterLanguageMismatch = await editorState(page);
    assert.equal(afterLanguageMismatch.start, beforeLanguageMismatch.start);
    assert.equal(afterLanguageMismatch.end, beforeLanguageMismatch.end);
    assert.deepEqual(errors, []);
  } finally {
    release();
  }
});
