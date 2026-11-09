import assert from "node:assert/strict";
import {
  copiedFeedback,
  countResultTextReads,
  deferClipboard,
  denyClipboard,
  recordClipboard,
  resultsCopyControls,
  stubClipboard,
} from "./clipboard.js";
import {
  closeSetupCheck,
  DEFAULT_RUNTIME_CONFIG,
  pauseClock,
} from "./source.js";

import { base, browserSuite, it, openPage } from "./suite.js";
browserSuite({ runtimeConfig: DEFAULT_RUNTIME_CONFIG });

async function open(t, { missingClipboard = false } = {}) {
  const page = await openPage(t);
  await page.clock.install();
  await recordClipboard(page, { missing: missingClipboard });
  await page.goto(`${base}/interview.html?problem=chargeback-pair-match`);
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );
  await closeSetupCheck(page);
  await page.locator("#language-select").selectOption("javascript");
  return page;
}
async function run(
  page,
  code = "function matchDisputedCharge(nums, target) { return [0, 1]; }",
) {
  await page.locator("#editor").fill(code);
  await page.locator("#run-tests").click();
  await page.waitForFunction(
    () => document.querySelector("#run-tests").textContent === "Run tests",
  );
}
const visibleText = async (page) =>
  (await page.locator("#results-content").innerText()).replace(
    /^Run finished\.\s*/,
    "",
  );

it("candidate reads result text only when Copy results is clicked", async (t) => {
  const page = await open(t);
  const textReads = await countResultTextReads(
    page.locator("#results-content"),
  );
  await run(page);
  await page.locator("#hide-passed-tests").check();
  assert.equal(await textReads(), 0);
  await page.locator("[data-copy-results]").click();
  await copiedFeedback(page);
  assert.equal(await textReads(), 1);
});

it("a refused run keeps old results unavailable through filter changes", async (t) => {
  const page = await open(t);
  await run(page);
  const button = page.locator("[data-copy-results]");
  const filter = page.locator("#results-filter");
  assert.equal(await button.isVisible(), true);
  assert.equal(await filter.isVisible(), true);
  await page.locator("#candidate-case").evaluate((node) => {
    node.open = true;
  });
  await page.locator("#candidate-case-input").fill("not json");
  await page.locator("#run-tests").click();
  await page.waitForFunction(
    () => document.querySelector("#run-tests").textContent === "Run tests",
  );
  const refusal = await page.locator("#candidate-case-status").textContent();
  assert.match(refusal, /JSON/);
  assert.equal(await page.locator("#results-content").textContent(), refusal);
  assert.equal(await filter.isVisible(), false);
  assert.equal(await button.isVisible(), false);
  await page.locator("#hide-passed-tests").evaluate((node) => {
    node.checked = !node.checked;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.equal(await page.locator("#results-content").textContent(), refusal);
  assert.equal(await button.isVisible(), false);
  await button.evaluate((node) => node.click());
  assert.deepEqual(await page.evaluate(() => globalThis.copiedResults), []);
});

it("opening the report clears pending results feedback even after the write settles", async (t) => {
  const page = await open(t);
  await run(page);
  const { button, status } = resultsCopyControls(page);
  const finishCopy = await deferClipboard(page);
  await button.click();
  assert.equal(await status.textContent(), "Copying...");
  await page.locator("#force-report").evaluate((node) => node.click());
  await page.locator("#download-report").waitFor();
  assert.equal(await status.textContent(), "");
  await finishCopy();
  assert.equal(await status.textContent(), "");
});

/// The worker never answers a test run, so the page stays mid-run.
const holdWorkerRuns = (page) =>
  page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      if (args[0]?.name === "matchDisputedCharge" && args[0]?.spec) return;
      return post.apply(this, args);
    };
  });

it("Copy results copies visible plain text and respects the existing filter", async (t) => {
  const page = await open(t);
  await run(page);
  await pauseClock(page);
  const original = await page.locator("#results-content").innerHTML();
  const code = await page.locator("#editor").inputValue();
  const text = (await visibleText(page)).trim();
  assert.match(text, /OK/);
  assert.match(text, /FAIL/);
  assert.match(text, /input .*\nexpected .*\ngot /);
  const button = page.getByRole("button", {
    name: "Copy results",
    exact: true,
  });
  await button.focus();
  await page.keyboard.press("Enter");
  await copiedFeedback(page);
  const copied = await page.evaluate(() => globalThis.copiedResults.at(-1));
  assert.doesNotMatch(copied, /Run finished\./);
  assert.equal(copied, text);
  assert.equal(
    await button.evaluate((node) => node === document.activeElement),
    true,
  );
  assert.equal(await page.locator("#results-content").innerHTML(), original);
  assert.equal(await page.locator("#editor").inputValue(), code);
  await page.clock.fastForward(1000);
  await page.getByRole("checkbox", { name: "Hide passed tests" }).check();
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "Copied!",
  );
  await page.clock.fastForward(1100);
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "",
  );
  const filtered = (await visibleText(page)).trim();
  assert.doesNotMatch(filtered, /\bOK\b/);
  await button.click();
  await copiedFeedback(page);
  assert.equal(
    await page.evaluate(() => globalThis.copiedResults.at(-1)),
    filtered,
  );
});

for (const rejectCopy of [false, true]) {
  it(`filter changes preserve a pending clipboard ${rejectCopy ? "failure" : "success"}`, async (t) => {
    const page = await open(t);
    await run(page);
    await pauseClock(page);
    const original = (await visibleText(page)).trim();
    const finishCopy = await deferClipboard(page, { reject: rejectCopy });
    const { button, status } = resultsCopyControls(page);
    const filter = page.getByRole("checkbox", { name: "Hide passed tests" });
    await button.click();
    assert.equal(await status.textContent(), "Copying...");
    await filter.check();
    assert.doesNotMatch(await visibleText(page), /\bOK\b/);
    assert.equal(await button.isVisible(), true);
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    assert.equal(await status.textContent(), "Copying...");
    await finishCopy();
    const expected = rejectCopy
      ? "Could not copy results. Select the results and copy them manually."
      : "Copied!";
    await copiedFeedback(page, expected);
    assert.equal(await button.getAttribute("aria-disabled"), null);
    assert.deepEqual(await page.evaluate(() => globalThis.copiedResults), [
      original,
    ]);
    await filter.uncheck();
    assert.equal(await status.textContent(), expected);
  });
}

it("Enter presses while copying produce one clipboard write", async (t) => {
  const page = await open(t);
  await run(page);
  const finishCopy = await deferClipboard(page);
  const { button, status } = resultsCopyControls(page);
  await button.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => globalThis.copiedResults.length), 1);
  assert.equal(await status.textContent(), "Copying...");
  await finishCopy();
  await copiedFeedback(page);
  assert.equal(await page.evaluate(() => globalThis.copiedResults.length), 1);
});

it("another results copy restarts the full success feedback interval", async (t) => {
  const page = await open(t);
  await run(page);
  await pauseClock(page);
  const { button, status } = resultsCopyControls(page);
  await button.click();
  await copiedFeedback(page);
  await page.clock.fastForward(1000);
  await button.click();
  await page.waitForFunction(
    () =>
      globalThis.copiedResults.length === 2 &&
      document.querySelector("[data-copy-results-status]").textContent ===
        "Copied!",
  );
  await page.clock.fastForward(1100);
  assert.equal(await status.textContent(), "Copied!");
  await page.clock.fastForward(1000);
  assert.equal(await status.textContent(), "");
});

it("clipboard rejection preserves results and allows retry", async (t) => {
  const page = await open(t);
  await run(
    page,
    "function matchDisputedCharge() { throw new Error('diagnostic <tag> & detail\\n    second line'); }",
  );
  const text = (await visibleText(page)).trim();
  assert.match(text, /diagnostic <tag> & detail\n    second line/);
  const original = await page.locator("#results-content").innerHTML();
  const button = page.getByRole("button", {
    name: "Copy results",
    exact: true,
  });
  const restore = await denyClipboard(page);
  await button.click();
  await page.waitForFunction(() =>
    document
      .querySelector("[data-copy-results-status]")
      .textContent.includes("Could not copy results"),
  );
  assert.equal(
    await page.locator("[data-copy-results-status]").getAttribute("role"),
    "status",
  );
  assert.equal(await page.locator("#results-content").innerHTML(), original);
  assert.notEqual(await button.getAttribute("aria-disabled"), "true");
  await restore();
  await button.click();
  await copiedFeedback(page);
  assert.equal(
    await page.evaluate(() => globalThis.copiedResults.at(-1)),
    text,
  );
});

it("Copy results is hidden without the Clipboard API", async (t) => {
  const page = await open(t, { missingClipboard: true });
  await run(page);
  assert.match(await visibleText(page), /test cases passed/);
  const { button, status } = resultsCopyControls(page);
  assert.equal(await button.isVisible(), false);
  assert.equal(await status.textContent(), "");
  assert.deepEqual(await page.evaluate(() => globalThis.copiedResults), []);
});

it("Copy results is unavailable before a run, during a run and after invalidation", async (t) => {
  const page = await open(t);
  const button = page.locator("[data-copy-results]");
  assert.equal(await button.count(), 1);
  assert.equal(await button.isVisible(), false);
  await page.locator("#candidate-case > summary").click();
  await page.locator("#candidate-case-input").fill("[[2,7],9]");
  await page.locator("#candidate-case-add").click();
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-list").children.length === 1,
  );
  await run(page);
  assert.equal(await button.isVisible(), true);
  await page.locator("[data-remove-case]").click();
  assert.equal(await button.isVisible(), false);
  await run(page);
  assert.equal(await button.isVisible(), true);
  await holdWorkerRuns(page);
  await page.locator("#run-tests").click();
  assert.equal(await button.isVisible(), false);
});

it("a stale clipboard completion cannot announce newer results", async (t) => {
  for (const rejectCopy of [false, true]) {
    const page = await open(t);
    await run(page);
    const finishCopy = await deferClipboard(page, { reject: rejectCopy });
    const { button, status } = resultsCopyControls(page);
    await button.click();
    assert.equal(await status.textContent(), "Copying...");
    await button.evaluate((node) => node.click());
    assert.equal(await page.evaluate(() => globalThis.copiedResults.length), 1);
    await run(page);
    assert.equal(await button.isVisible(), true);
    assert.notEqual(await button.getAttribute("aria-disabled"), "true");
    await button.click();
    assert.equal(await page.evaluate(() => globalThis.copiedResults.length), 2);
    assert.equal(await status.textContent(), "Copying...");
    await finishCopy();
    assert.equal(await status.textContent(), "Copying...");
    assert.equal(await button.getAttribute("aria-disabled"), "true");
    await button.evaluate((node) => node.click());
    assert.equal(await page.evaluate(() => globalThis.copiedResults.length), 2);
    await finishCopy();
    const expected = rejectCopy
      ? "Could not copy results. Select the results and copy them manually."
      : "Copied!";
    await copiedFeedback(page, expected);
    assert.equal(await button.getAttribute("aria-disabled"), null);
  }
});

it("keyboard rerun returns focus to Results without the previous score", async (t) => {
  const page = await open(t);
  await run(page);
  const button = page.locator("[data-copy-results]");
  const toggle = page.locator("#results-toggle");
  assert.match(await toggle.textContent(), /\d+\/\d+/);
  await button.focus();
  await holdWorkerRuns(page);
  await toggle.evaluate((node) => {
    node.addEventListener(
      "focus",
      () => {
        node.labelAtFocus = node.textContent.trim();
      },
      { once: true },
    );
  });
  await page.keyboard.press("Control+Enter");
  assert.equal(await button.isVisible(), false);
  assert.equal(
    await toggle.evaluate((node) => node === document.activeElement),
    true,
  );
  assert.equal(
    await toggle.evaluate((node) => node.labelAtFocus),
    "Test results",
  );
});

it("copy actions wrap with spacing and a pending copy stays visibly waiting", async (t) => {
  const page = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await run(page);
  const actions = page.locator("[data-copy-results-actions]");
  const layout = await actions.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      display: style.display,
      wrap: style.flexWrap,
      gap: style.gap,
      margin: style.marginBottom,
    };
  });
  assert.deepEqual(layout, {
    display: "flex",
    wrap: "wrap",
    gap: "8px",
    margin: "8px",
  });
  const finishCopy = await deferClipboard(page);
  const button = page.locator("[data-copy-results]");
  await page.mouse.move(0, 0);
  const idle = await button.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      color: style.color,
      border: style.borderColor,
      background: style.backgroundColor,
    };
  });
  const controlBorder = await actions.evaluate((node) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--control-border)";
    node.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  assert.equal(idle.border, controlBorder);
  await button.click();
  await button.hover();
  const waiting = await button.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      opacity: style.opacity,
      cursor: style.cursor,
      color: style.color,
      border: style.borderColor,
      background: style.backgroundColor,
    };
  });
  assert.deepEqual(waiting, { opacity: "0.55", cursor: "progress", ...idle });
  await finishCopy();
});

it("Copy results accepts an injected clipboard and a page-independent focus target", async (t) => {
  const page = await open(t);
  const result = await page.evaluate(async () => {
    const { mountResultsCopy } = await import("/render.js");
    const root = document.createElement("section");
    root.innerHTML =
      "<button data-fallback>Results</button><div data-copy-results-actions hidden><button data-copy-results>Copy results</button><span data-copy-results-status></span></div><div data-content>result &amp; diagnostic</div>";
    document.body.append(root);
    const writes = [];
    const fallback = root.querySelector("[data-fallback]");
    const button = root.querySelector("[data-copy-results]");
    const update = mountResultsCopy(
      root,
      root.querySelector("[data-content]"),
      fallback,
      {
        clipboard: { writeText: async (text) => writes.push(text) },
      },
    );
    button.click();
    const actions = root.querySelector("[data-copy-results-actions]");
    const availability = [
      null,
      {},
      { cases: [] },
      { setupError: "Failed" },
      { cases: [{ pass: true }] },
    ].map((summary) => {
      update(summary);
      return !actions.hidden;
    });
    button.focus();
    button.click();
    await Promise.resolve();
    await Promise.resolve();
    const feedback = root.querySelector("[data-copy-results-status]");
    update({ cases: [{ pass: true }] });
    const status = feedback.textContent;
    root.querySelector("[data-content]").textContent = "different result";
    update({ cases: [{ pass: false }] });
    const changedStatus = feedback.textContent;
    update(null);
    return {
      availability,
      changedStatus,
      writes,
      status,
      focused: document.activeElement === fallback,
    };
  });
  assert.deepEqual(result, {
    availability: [false, false, false, true, true],
    changedStatus: "",
    writes: ["result & diagnostic"],
    status: "Copied!",
    focused: true,
  });
});

it("Copy code starts in the click even if Copy results never settles", async (t) => {
  const page = await open(t);
  page.on("dialog", (dialog) => dialog.accept());
  const write = await page.evaluateHandle(() => (text) => {
    if (globalThis.copiedResults.length === 1) return new Promise(() => {});
    globalThis.committed = text;
  });
  await stubClipboard(page, write);
  const code = "function matchDisputedCharge(nums, target) { return []; }";
  await run(page, code);
  const original = (await visibleText(page)).trim();
  await page.locator("[data-copy-results]").click();
  await page.locator("#end").click();
  const button = page.locator("[data-copy-code]");
  await button.waitFor({ state: "visible" });
  await button.evaluate((node) => {
    node.addEventListener(
      "click",
      () => {
        globalThis.writesDuringClick = [...globalThis.copiedResults];
      },
      { once: true },
    );
  });
  await button.click();
  const writes = await page.evaluate(() => globalThis.writesDuringClick);
  assert.deepEqual(writes, [original, code]);
  assert.equal(await page.evaluate(() => globalThis.committed), code);
  assert.equal(
    await page.locator("[data-copy-code-status]").textContent(),
    "Copied!",
  );
  assert.equal(
    await page.locator("[data-copy-results-status]").textContent(),
    "",
  );
});
