// Run with: node --test tests/browser/interview-layout.test.js
//
// Where the interview page puts its controls, and one layout rule of the
// replay page. Each case is a placement a redesign could quietly undo while
// every behavior test stays green: Start scrolled out of the setup check, the
// setup check no longer modal, End interview pushed out of a short sidebar,
// Run tests wrapped onto a second toolbar row, the dock a screen below the
// problem on a phone, the report letting focus fall back into the workspace
// behind it, the replay headline running under the column beside it.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import {
  closeSetupCheck,
  DEFAULT_RUNTIME_CONFIG,
  launchChromium,
  pauseClock,
  read,
  startStaticServer,
} from "./source.js";

let browser = null;
let server = null;
let base = "";

before(async () => {
  browser = await launchChromium();
  if (!browser) return;
  ({ server, base } = await startStaticServer({
    runtimeConfig: DEFAULT_RUNTIME_CONFIG,
  }));
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

async function openInterview(
  width,
  height,
  query = "",
  drawing = false,
  page = null,
) {
  let unlocked;
  if (drawing) {
    const source = read("web/interview.js");
    unlocked = source.replace(
      /locked: \(\) =>\s*!board\.ready \|\|\s*state\.phase !== "live" \|\|\s*frameworkRound !== "coding"/,
      "locked: () => false",
    );
    assert.notEqual(
      unlocked,
      source,
      "the example board's lock moved; update openInterview's pattern",
    );
  }
  page ??= await browser.newPage({ viewport: { width, height } });
  if (drawing)
    await page.route("**/interview.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: unlocked,
      }),
    );
  await page.goto(
    `${base}/interview.html?problem=chargeback-pair-match${query}`,
    { waitUntil: "domcontentloaded" },
  );
  await interviewReady(page);
  return page;
}

/// The problem has loaded and the page's handlers are bound.
const interviewReady = (page) =>
  page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
  );

// Two frames: the drawer repaints from observers a frame or two after a
// change, and a wheel scrolls on a later frame.
const settled = (page, frame) =>
  page.evaluate(
    (next = requestAnimationFrame) =>
      new Promise((done) => next(() => next(done))),
    frame,
  );

/// What holdWorkspaceBehindDialogs in web/interview.js makes inert.
const WORKSPACE = [
  "#interview-sidebar",
  "#sidebar-resizer",
  ".editor-panel",
  "#board-panel",
  "#jim-stage",
];

const workspaceInert = (page) =>
  page.evaluate(
    (selectors) =>
      selectors.map((selector) => document.querySelector(selector).inert),
    WORKSPACE,
  );

test("Start interview is on screen in the setup check without scrolling", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 720);
  try {
    const layout = await page.evaluate(() => {
      const start = document
        .querySelector("#audio-check-join")
        .getBoundingClientRect();
      const back = document
        .querySelector("#audio-check-leave")
        .getBoundingClientRect();
      return {
        start: { top: start.top, bottom: start.bottom },
        back: { top: back.top, bottom: back.bottom },
        overlayScrolled: document.querySelector("#audio-check").scrollTop,
        viewport: innerHeight,
      };
    });
    assert.equal(layout.overlayScrolled, 0);
    for (const [name, box] of Object.entries({
      start: layout.start,
      back: layout.back,
    })) {
      assert.ok(
        box.top >= 0 && box.bottom <= layout.viewport,
        `${name} sits at ${box.top}-${box.bottom}, outside a ${layout.viewport}px window`,
      );
    }
  } finally {
    await page.close();
  }
});

test("the setup check is a modal dialog over an inert workspace", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800);
  try {
    const open = await page.evaluate(() => {
      const dialog = document.querySelector("#audio-check");
      return {
        role: dialog.getAttribute("role"),
        modal: dialog.getAttribute("aria-modal"),
        name: document.getElementById(dialog.getAttribute("aria-labelledby"))
          ?.textContent,
        focused: document.activeElement.id,
      };
    });
    assert.equal(open.role, "dialog");
    assert.equal(open.modal, "true");
    assert.equal(open.name, "Check your setup");
    assert.equal(open.focused, "audio-check-title");
    assert.deepEqual(await workspaceInert(page), [
      true,
      true,
      true,
      true,
      true,
    ]);

    // Tab from the title stays in the dialog: the workspace behind it offers
    // nothing to land on.
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() =>
        document.querySelector("#audio-check").contains(document.activeElement),
      ),
      true,
    );

    await closeSetupCheck(page);
    assert.deepEqual(await workspaceInert(page), [
      false,
      false,
      false,
      false,
      false,
    ]);
  } finally {
    await page.close();
  }
});

test("the dock fits in the sidebar with the Meet notes open on a short screen", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 720);
  try {
    await closeSetupCheck(page);
    await page.locator("#meet-mode-summary").click();
    await page.waitForFunction(() => document.querySelector("#meet-mode").open);
    const layout = await page.evaluate(() => {
      const box = (selector) => {
        const { top, bottom } = document
          .querySelector(selector)
          .getBoundingClientRect();
        return { top, bottom };
      };
      return {
        dock: box(".session-dock"),
        end: box("#end"),
        turn: box("#yield-turn"),
        sidebar: box("#interview-sidebar"),
      };
    });
    // The whole dock, Meet notes included: the sidebar clips what overflows
    // it, so a dock taller than its room loses its bottom (the Meet output
    // picker) with no way to scroll to it.
    for (const name of ["dock", "end", "turn"])
      assert.ok(
        layout[name].top >= layout.sidebar.top &&
          layout[name].bottom <= layout.sidebar.bottom,
        `the ${name} is cut off by the sidebar with the Meet notes open`,
      );
    // Apart from the action used most, below it rather than beside it.
    assert.ok(layout.end.top >= layout.turn.bottom);
  } finally {
    await page.close();
  }
});

test("Run tests shares one toolbar row with the languages on a laptop", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800);
  try {
    await closeSetupCheck(page);
    const rows = await page.evaluate(() => {
      const middle = (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return box.top + box.height / 2;
      };
      return {
        language: middle("#language-select"),
        run: middle("#run-tests"),
        theme: middle("#editor-theme-toggle"),
      };
    });
    assert.ok(
      Math.abs(rows.run - rows.language) < 4,
      `Run tests centres at ${rows.run}, the languages at ${rows.language}`,
    );
    assert.ok(Math.abs(rows.theme - rows.language) < 4);
  } finally {
    await page.close();
  }
});

test("on a phone the turn button is on the first screen, under the problem", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(390, 844);
  try {
    await closeSetupCheck(page);
    const layout = await page.evaluate(() => ({
      turn: document.querySelector("#yield-turn").getBoundingClientRect()
        .bottom,
      problem: document.querySelector("#problem-panel").getBoundingClientRect()
        .top,
      viewport: innerHeight,
    }));
    assert.ok(
      layout.turn <= layout.viewport,
      `Your turn is done ends at ${layout.turn}, past a ${layout.viewport}px screen`,
    );
    assert.ok(layout.turn > layout.problem);
  } finally {
    await page.close();
  }
});

// The wait for the report is not the report: Jim is still in the room and
// the recording still running. The harness has no agent, so ending goes
// straight to the report; the wait is opened here the way endInterview does.
test("the wait keeps Jim heard and the recording withdrawable", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 900);
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.querySelector("#ending-overlay").hidden = false;
    });
    const wait = await page.evaluate(() => {
      const stage = document.querySelector("#jim-stage");
      const overlay = document.querySelector("#ending-overlay");
      const stop = document.querySelector("#ending-withdraw-consent");
      return {
        stageInert: stage.inert,
        stageAbove:
          Number(getComputedStyle(stage).zIndex) >
          Number(getComputedStyle(overlay).zIndex),
        workspaceInert: document.querySelector(".editor-panel").inert,
        stopInWait: overlay.contains(stop),
        stopHidden: stop.hidden,
      };
    });
    assert.equal(wait.stageInert, false, "Jim's captions are announced");
    assert.equal(wait.stageAbove, true, "and drawn over the wait");
    assert.equal(wait.workspaceInert, true);
    assert.equal(wait.stopInWait, true, "the wait has its own Stop recording");
    assert.equal(wait.stopHidden, true, "hidden where nothing is recorded");

    // Revealed as the page reveals it once a recording starts: on screen, and
    // nothing around it holds it out of reach. What it does is the same
    // withdrawal as the sidebar's; recording-state.test.js holds both.
    await page.evaluate(() => {
      document.querySelector("#ending-withdraw-consent").hidden = false;
    });
    const stop = await page.evaluate(() => {
      const button = document.querySelector("#ending-withdraw-consent");
      return {
        visible: button.checkVisibility(),
        reachable: !button.closest("[inert]"),
      };
    });
    assert.deepEqual(stop, { visible: true, reachable: true });
  } finally {
    await page.close();
  }
});

// #579's own case: a 13.6-inch MacBook Air window with the divider at its
// maximum, where the editor panel overflows by a few pixels. The expanded
// board must not scroll with it and show what it covers.
test("the expanded Example drawing stays at the panel's top when the panel could scroll, and the scroll comes back on shrink", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1250, 630, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.locator(".drawer-resizer").focus();
    await page.keyboard.press("End");
    const offset = () =>
      page.evaluate(() => {
        const panel = document.querySelector(".editor-panel");
        const pane = document.querySelector(".example-pane");
        return Math.round(
          pane.getBoundingClientRect().top - panel.getBoundingClientRect().top,
        );
      });
    // Scrolled before expanding, and wheeled over the board after.
    const scrolled = await page
      .locator(".editor-panel")
      .evaluate(
        (panel) => (panel.scrollTop = panel.scrollHeight) && panel.scrollTop,
      );
    assert.ok(scrolled > 0, "the panel can scroll at this size");
    await page.getByRole("button", { name: "Expand drawing" }).click();
    assert.ok(
      Math.abs(await offset()) <= 1,
      "the pane starts at the panel's top",
    );
    const pane = await page.locator(".example-pane").boundingBox();
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.mouse.wheel(0, 300);
    // The wheel scrolls on a later frame.
    await settled(page);
    assert.ok(Math.abs(await offset()) <= 1, "and stays there under the wheel");
    // Shrinking puts the panel back where the candidate had scrolled it.
    const restored = await page
      .getByRole("button", { name: "Shrink drawing" })
      .evaluate((button) => {
        button.click();
        return document.querySelector(".editor-panel").scrollTop;
      });
    assert.equal(
      restored,
      scrolled,
      "the panel's scroll is restored before the handler returns",
    );
  } finally {
    await page.close();
  }
});

// The drawer sizes the docked drawing from its own layout, which an expanded
// board is not in: a resize while expanded must neither measure it from the
// floating box nor leave a wrong height for the docked board to come back to.
test("a resize while expanded leaves the docked height alone until shrinking sizes it for the new window", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    const surface = () =>
      page
        .locator(".example-surface")
        .evaluate((node) => node.getBoundingClientRect().height);
    const reserved = () =>
      page.locator(".example-surface").evaluate((node) => node.style.height);
    // The divider at its maximum, which the shorter window then lowers, so
    // the docked drawing must come back shorter than it left.
    await page.locator(".drawer-resizer").focus();
    await page.keyboard.press("End");
    await settled(page);
    const docked = await reserved();
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page.setViewportSize({ width: 1280, height: 600 });
    await settled(page);
    // The resize repaints the drawer, which leaves the expanded board's docked
    // height alone rather than measuring it from the box the board floats in.
    assert.equal(await reserved(), docked, "while expanded");
    await page.getByRole("button", { name: "Shrink drawing" }).click();
    await settled(page);
    const back = await surface();
    // What the drawer gives the drawing at this size when it paints afresh.
    await page
      .locator("#results-body")
      .evaluate((node) => (node.hidden = !node.hidden));
    await settled(page);
    await page
      .locator("#results-body")
      .evaluate((node) => (node.hidden = !node.hidden));
    await settled(page);
    assert.ok(Math.abs(back - (await surface())) <= 1, `${back}px`);
  } finally {
    await page.close();
  }
});

// A resize while expanded changes the docked strip's height, which the drawer
// measures again only after the board shrinks; the strip's scroll waits for
// that, or it is clamped against the old height and lands short.
async function checkDockedScrollOnShrink(t, action) {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 900, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.locator(".drawer-resizer").focus();
    await page.keyboard.press("End");
    await settled(page);
    const strip = page.locator(".example-surface");
    const scrolled = await strip.evaluate(
      (node) => (node.scrollTop = node.scrollHeight) && node.scrollTop,
    );
    assert.ok(scrolled > 0, "the strip can scroll at this size");
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page.setViewportSize({ width: 1280, height: 700 });
    await settled(page);
    const back = await page
      .getByRole("button", { name: "Shrink drawing" })
      .evaluate((button, action) => {
        if (action === "click") button.click();
        else
          button.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
        const node = document.querySelector(".example-surface");
        return {
          top: node.scrollTop,
          max: node.scrollHeight - node.clientHeight,
        };
      }, action);
    assert.ok(back.max >= scrolled, "the new strip can hold the old scroll");
    assert.equal(back.top, scrolled);
  } finally {
    await page.close();
  }
}

for (const action of ["click", "Escape"]) {
  test(`a resize while expanded keeps the docked strip's scroll on shrink by ${action}`, (t) =>
    checkDockedScrollOnShrink(t, action));
}
// Each of the page's own overlays over an expanded board, on the real page:
// the pane sits under them, so whichever one opens is what the candidate sees.
test("an expanded Example drawing stays under the setup check, the ending wait and the report", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.getByRole("button", { name: "Expand drawing" }).click();
    for (const overlay of [
      "#audio-check",
      "#ending-overlay",
      "#report-modal",
    ]) {
      const covered = await page.evaluate((overlay) => {
        const node = document.querySelector(overlay);
        node.hidden = false;
        const pane = document
          .querySelector(".example-pane")
          .getBoundingClientRect();
        const hit = document.elementFromPoint(
          pane.x + pane.width / 2,
          pane.y + pane.height / 2,
        );
        node.hidden = true;
        return node.contains(hit);
      }, overlay);
      assert.ok(covered, overlay);
    }
  } finally {
    await page.close();
  }
});

// On the real page, wide and narrow: expanding makes Jim's stage the compact
// card a narrow window already has, so the captions stay reachable while the
// avatar and Hide avatar go, docked under the drawing in the narrow window and
// floating above the ending wait but behind the report. Shrinking gives the
// wide window its full stage back.
test("an expanded Example drawing turns Jim's stage into the compact card", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const [width, height, docked] of [
    [1440, 900, false],
    [900, 800, true],
  ]) {
    const size = `${width}x${height}`;
    const page = await openInterview(width, height, "&exampleDrawing=1");
    try {
      await closeSetupCheck(page);
      await page
        .locator("#example-board")
        .evaluate((node) => (node.open = true));
      const compact = () =>
        page
          .locator("#jim-stage")
          .evaluate((node) => node.classList.contains("compact"));
      // Whether the element at the centre of `selector` is inside it, once
      // the docked card has been scrolled to.
      const onTop = (selector) =>
        page.evaluate((selector) => {
          const node = document.querySelector(selector);
          node.scrollIntoView({ block: "nearest" });
          const box = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }, selector);
      assert.equal(await compact(), docked, size);
      // The avatar's mount has no width, which is what stops its drawing, and
      // Hide avatar goes with it; a wide window has both before expanding.
      const avatar = () =>
        page.evaluate(() => [
          document.querySelector("#jim-avatar").clientWidth > 0,
          getComputedStyle(document.querySelector("#jim-stage .hide-avatar"))
            .display !== "none",
        ]);
      assert.deepEqual(await avatar(), [!docked, !docked], size);
      assert.equal(
        await page
          .getByRole("button", { name: "Expand drawing" })
          .evaluate((button) => {
            button.click();
            return document
              .querySelector("#jim-stage")
              .classList.contains("compact");
          }),
        true,
        "the stage becomes compact before the expand handler returns",
      );
      assert.ok(await onTop("#captions-bar"), size);
      assert.deepEqual(await avatar(), [false, false], size);
      // The card's volume slider, under Audio controls, keeps Escape for itself.
      await page
        .locator("#jim-stage .jim-volume-controls")
        .evaluate((node) => (node.open = true));
      await page.locator("#jim-volume").focus();
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "jim-volume",
        size,
      );
      await page.keyboard.press("Escape");
      assert.equal(
        await page
          .locator("#example-board")
          .evaluate((node) => node.hasAttribute("data-expanded")),
        true,
        size,
      );
      // Blocked audio puts Resume audio in the card, on top as well.
      await page.evaluate(
        () => (document.querySelector("#audio-playback-notice").hidden = false),
      );
      assert.ok(await onTop("#resume-audio"), size);
      await page.evaluate(
        () => (document.querySelector("#audio-playback-notice").hidden = true),
      );
      const placement = () =>
        page
          .locator("#jim-stage")
          .evaluate((node) => [
            getComputedStyle(node).position,
            node.inert,
            node.parentElement.classList.contains("drawing-captions-below"),
          ]);
      // The card floats over the ending wait and stays out of the report's
      // way, which makes it inert; either one gone, it docks again.
      for (const [overlay, inert] of [
        ["#ending-overlay", false],
        ["#report-modal", true],
      ]) {
        for (const hidden of [false, true]) {
          await page
            .locator(overlay)
            .evaluate((node, hidden) => (node.hidden = hidden), hidden);
          await settled(page);
          assert.deepEqual(
            await placement(),
            hidden
              ? [docked ? "static" : "fixed", false, docked]
              : ["fixed", inert, false],
            `${size} ${overlay}`,
          );
        }
      }
      assert.equal(
        await page
          .getByRole("button", { name: "Shrink drawing" })
          .evaluate((button) => {
            button.click();
            return document
              .querySelector("#jim-stage")
              .classList.contains("compact");
          }),
        docked,
        "the stage is restored before the shrink handler returns",
      );
    } finally {
      await page.close();
    }
  }
});

// Safari and Firefox on macOS leave focus where it was on a click, so it can
// still be on Hide avatar when the card hides that button; it moves to the
// stage, as when an automatic turn-off hides it.
// Docking moves the captions to the top of the card and floating moves them
// back; either move takes them out of the page for a moment, which would drop
// the focus on Unclear and the place the captions were scrolled to.
test("resizing across the dock keeps focus on Unclear and the captions' scroll", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.querySelector("#captions-bar").hidden = false;
      document.querySelector("#caption-unclear").hidden = false;
      document.querySelector("#captions-text").textContent = "Jim: ".repeat(
        400,
      );
      document.querySelector("#example-board").open = true;
    });
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await settled(page);
    await page.locator("#caption-unclear").focus();
    const scrollTop = await page
      .locator("#captions-bar")
      .evaluate((node) => (node.scrollTop = 24));
    for (const [width, docked] of [
      [900, true],
      [1440, false],
      [900, true],
    ]) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      assert.deepEqual(
        await page.evaluate(() => [
          document
            .querySelector(".interview-shell")
            .classList.contains("drawing-captions-below"),
          document.activeElement?.id,
          document.querySelector("#captions-bar").scrollTop,
        ]),
        [docked, "caption-unclear", scrollTop],
        `${width}px`,
      );
    }
  } finally {
    await page.close();
  }
});

async function longCaption(t, height, final) {
  const page = await openInterview(900, height, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  // Let the browser paint while the caption's idle timer stands still.
  const frame = await page.evaluateHandle(() =>
    requestAnimationFrame.bind(window),
  );
  await page.clock.install();
  await pauseClock(page);
  let shown = 0;
  const reveal = async (words, done) => {
    await page.evaluate(
      async ({ words, done }) => {
        const { updateCaptions } = await import("./captions.js");
        updateCaptions("interviewer", "Jim: ".repeat(words), "turn", {
          final: done,
        });
      },
      { words, done },
    );
    // Eight characters per 300ms tick. Stop before the interim idle timeout.
    await page.clock.runFor(Math.ceil(((words - shown) * 5) / 8) * 300);
    shown = words;
  };
  await page.evaluate(() => {
    document.querySelector("#example-board").open = true;
    document.querySelector("#self-view").hidden = false;
  });
  await reveal(400, final);
  const bar = page.locator("#captions-bar");
  const measure = async () => {
    await settled(page, frame);
    return bar.evaluate((node) => ({
      height: node.clientHeight,
      top: node.scrollTop,
      end: node.scrollHeight - node.clientHeight,
    }));
  };
  return { page, bar, measure, reveal };
}

test("a finished caption stays at its end when the drawing docks it", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const { page, measure } = await longCaption(t, 1100, true);
  const atEnd = async () => {
    const { height, top, end } = await measure();
    assert.ok(
      top > 0 && Math.abs(top - end) <= 2,
      `caption at ${top} of ${end}`,
    );
    return height;
  };
  const before = await atEnd();
  await page.getByRole("button", { name: "Expand drawing" }).click();
  const docked = await atEnd();
  assert.ok(docked < before);
  await page.setViewportSize({ width: 900, height: 800 });
  assert.ok((await atEnd()) < docked);
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 800 });
    await atEnd();
  }
  await page.getByRole("button", { name: "Shrink drawing" }).click();
  await atEnd();
});

test("docking again keeps a paused caption paused after a clamp", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const { page, bar, measure, reveal } = await longCaption(t, 800, false);
  const expand = page.getByRole("button", { name: "Expand drawing" });
  await expand.click();
  const docked = await measure();
  assert.ok(docked.top > 100);
  await bar.evaluate((node) => (node.scrollTop -= 100));
  const paused = await measure();
  assert.ok(paused.top < paused.end);
  await page.getByRole("button", { name: "Shrink drawing" }).click();
  const clamped = await measure();
  assert.ok(clamped.top < paused.top);
  assert.equal(clamped.top, clamped.end);
  await expand.click();
  const again = await measure();
  assert.equal(again.top, clamped.top);
  await reveal(448, true);
  const final = await measure();
  assert.ok(final.end > again.end);
  assert.equal(final.top, clamped.top);
});

test("expanding with focus on Hide avatar moves it to Jim's stage", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 900, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.locator("#hide-avatar").focus();
    // A resize that leaves the window wide keeps the button, and its focus.
    await page.setViewportSize({ width: 1400, height: 900 });
    await settled(page);
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "hide-avatar",
    );
    // A scripted click moves no focus, as those browsers' clicks do not.
    await page
      .locator("#example-board [data-action=expand]")
      .evaluate((node) => node.click());
    await page.waitForFunction(() =>
      document.querySelector("#jim-stage").classList.contains("compact"),
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "jim-stage",
    );
  } finally {
    await page.close();
  }
});

// The wait for the report over an expanded board: its own rule lifts Jim's card
// over the dialog so his closing lines are seen, and the board behind the
// dialog is inert, so Escape from the card leaves it expanded.
test("over an expanded Example drawing the ending wait lifts Jim's card and keeps Escape from the board", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 900, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page
      .locator("#ending-overlay")
      .evaluate((node) => (node.hidden = false));
    // The page makes the workspace inert on the observer's microtask.
    await page.waitForFunction(
      () => document.querySelector(".editor-panel").inert,
    );
    const captions = await page.evaluate(() => {
      const bar = document.querySelector("#captions-bar");
      const box = bar.getBoundingClientRect();
      return bar.contains(
        document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        ),
      );
    });
    assert.ok(captions, "the card's captions are over the wait");
    await page.locator("#jim-stage").focus();
    await page.keyboard.press("Escape");
    assert.equal(
      await page
        .locator("#example-board")
        .evaluate((node) => node.hasAttribute("data-expanded")),
      true,
    );
  } finally {
    await page.close();
  }
});

// The whiteboard page has no Example drawing to expand, so only the window and
// its panel decide: a wide one keeps Jim's full stage, resize after resize.
test("the whiteboard page keeps Jim's full stage in a wide window", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.goto(
      `${base}/interview.html?problem=chargeback-pair-match&mode=whiteboard`,
      { waitUntil: "domcontentloaded" },
    );
    await page.waitForFunction(
      () => document.querySelector(".editor-panel") === null,
    );
    const compact = async () => {
      await settled(page);
      return page.evaluate(() =>
        document.querySelector("#jim-stage").classList.contains("compact"),
      );
    };
    assert.equal(await compact(), false);
    for (const width of [1400, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await compact(), false, `${width}`);
    }
  } finally {
    await page.close();
  }
});

// On a phone the compact stage runs along the bottom edge above the wait, so a
// long closing line must not grow it over the wait's own buttons.
test("on a phone Jim's closing lines leave the wait's buttons reachable", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(390, 600);
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.querySelector("#ending-overlay").hidden = false;
      document.querySelector("#ending-withdraw-consent").hidden = false;
      document.querySelector("#captions-text").textContent =
        "Thanks for walking me through that. ".repeat(30);
    });
    const covered = await page.evaluate(() =>
      [...document.querySelectorAll("#ending-overlay button")]
        .filter((button) => button.offsetParent)
        .filter((button) => {
          const box = button.getBoundingClientRect();
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          return !button.contains(top);
        })
        .map((button) => button.id),
    );
    assert.equal(
      await page
        .locator("#jim-stage")
        .evaluate((s) => s.classList.contains("compact")),
      true,
    );
    assert.deepEqual(covered, []);
  } finally {
    await page.close();
  }
});

// The camera stays live through the wait, so a recording candidate's self view
// would add its height to the compact card, which lets taps through but is
// drawn over the wait's buttons.
test("on a phone the self view does not grow the card over the wait", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(390, 480);
  try {
    await closeSetupCheck(page);
    const selfView = page.locator("#self-view");
    await selfView.evaluate((video) => (video.hidden = false));
    assert.equal(await selfView.isVisible(), true);
    await page.evaluate(() => {
      document.querySelector("#ending-overlay").hidden = false;
      document.querySelector("#ending-withdraw-consent").hidden = false;
      document.querySelector("#captions-text").textContent =
        "Thanks for walking me through that. ".repeat(30);
    });
    await page.waitForFunction(
      () =>
        parseFloat(
          getComputedStyle(document.querySelector("#ending-overlay"))
            .paddingBottom,
        ) >=
        document.querySelector("#jim-stage").getBoundingClientRect().height +
          47,
    );
    const under = await page.evaluate(() => {
      const card = document.querySelector("#jim-stage").getBoundingClientRect();
      return [...document.querySelectorAll("#ending-overlay button")]
        .filter((button) => button.offsetParent)
        .filter((button) => {
          const box = button.getBoundingClientRect();
          return box.bottom > card.top && box.top < card.bottom;
        })
        .map((button) => button.id);
    });
    assert.deepEqual(under, []);
  } finally {
    await page.close();
  }
});

test("a narrow window and a narrow panel both make the stage compact", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1440, 900);
  try {
    await closeSetupCheck(page);
    const compact = () =>
      page.evaluate(() =>
        document.querySelector("#jim-stage").classList.contains("compact"),
      );
    assert.equal(await compact(), false, "a wide window keeps the avatar");
    // Under 1024px the sidebar stacks above the editor, so the panel is wide
    // again and only the window says compact.
    await page.setViewportSize({ width: 1000, height: 900 });
    const panelMinRem = Number(
      read("web/interview.js").match(/JIM_AVATAR_PANEL_MIN_REM = (\d+);/)[1],
    );
    assert.ok(
      await page.evaluate(
        (minRem) =>
          document.querySelector(".editor-panel").getBoundingClientRect()
            .width >
          minRem *
            Number.parseFloat(
              getComputedStyle(document.documentElement).fontSize,
            ),
        panelMinRem,
      ),
      "the panel alone would not make it compact here",
    );
    await page.waitForFunction(() =>
      document.querySelector("#jim-stage").classList.contains("compact"),
    );
    const card = await page.evaluate(() => ({
      avatar: getComputedStyle(document.querySelector(".jim-avatar")).display,
      background: getComputedStyle(document.querySelector("#jim-stage"))
        .backgroundColor,
    }));
    assert.equal(card.avatar, "none", "the avatar goes, the captions stay");
    assert.notEqual(card.background, "rgba(0, 0, 0, 0)", "as one card");
  } finally {
    await page.close();
  }
});

/// Says where the last character of the buffer is painted, where the stage and
/// the editor stack are, and how far each editor layer has scrolled.
const measure = (page) =>
  page.evaluate(() => {
    const [editor, layer, lines, stage] = [
      "#editor",
      "#editor-highlight",
      "#editor-lines",
      "#jim-stage",
    ].map((selector) => document.querySelector(selector));
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (node.data.trim()) last = node;
    const end = last.data.trimEnd().length;
    const glyph = document.createRange();
    glyph.setStart(last, end - 1);
    glyph.setEnd(last, end);
    return {
      glyph: glyph.getBoundingClientRect().toJSON(),
      stage: stage.getBoundingClientRect().toJSON(),
      editor: editor.parentElement.getBoundingClientRect().toJSON(),
      compact: stage.classList.contains("compact"),
      text: editor.clientWidth,
      drift: [
        layer.scrollLeft - editor.scrollLeft,
        layer.scrollTop - editor.scrollTop,
        lines.scrollTop - editor.scrollTop,
      ],
    };
  });

/// Types `text` over the buffer, so the caret ends after it, and measures.
async function typeToEnd(page, text) {
  await page
    .locator("#editor")
    .evaluate((node) => node.setSelectionRange(0, node.value.length));
  await page.locator("#editor").focus();
  await page.keyboard.insertText(text);
  await settled(page);
  return measure(page);
}

// So tall a window that the bottom would be the cheaper side, were it taken.
test("on a phone the card across the editor reserves neither its width nor its bottom", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(481, 1400);
  try {
    await closeSetupCheck(page);
    const rows = Array.from({ length: 80 }, (_, row) => `# row ${row}`);
    const seen = await typeToEnd(
      page,
      [...rows, `# ${"0123456789".repeat(30)}`].join("\n"),
    );
    assert.ok(
      seen.stage.right - seen.stage.left > seen.editor.width / 2,
      "the card spans most of the editor",
    );
    assert.ok(seen.text > seen.editor.width / 2, "the editor keeps its width");
    assert.ok(
      seen.glyph.bottom > seen.editor.bottom - 40,
      `the last row ends at y ${seen.glyph.bottom}, above the editor's end at y ${seen.editor.bottom}`,
    );
  } finally {
    await page.close();
  }
});

// The self-view alone makes the card taller than the room the page had below
// the editor, so typing on the last row left the caret under it.
test("on a phone the caret typing on the last row scrolls the page clear of the card", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(390, 844);
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.querySelector("#self-view").hidden = false;
    });
    const rows = Array.from({ length: 60 }, (_, row) => `x${row} = ${row}`);
    await typeToEnd(page, rows.join("\n"));
    await page.evaluate(() => {
      scrollTo(0, 0);
      document.querySelector("#editor").scrollTop = 0;
    });
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\nlast = 1");
    await settled(page);
    const { glyph, stage, editor } = await measure(page);
    assert.ok(
      stage.right - stage.left > editor.width / 2,
      "the card spans most of the editor",
    );
    assert.ok(
      glyph.bottom + 3 <= stage.top,
      `the caret's row ends at y ${glyph.bottom}, not 3 px clear of the card from y ${stage.top}`,
    );
  } finally {
    await page.close();
  }
});

// Under the toolbar the stage covers no end of the page, so the page's length
// must not follow where the stage happened to be in the window.
test("a stage that scrolls with the page adds no room below it, wherever the page is", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(481, 400);
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.querySelector("#self-view").hidden = false;
      document.querySelector("#captions-text").textContent = "Jim. ".repeat(
        800,
      );
      document.querySelector("#captions-bar").hidden = false;
    });
    await settled(page);
    const before = await page.evaluate(() => ({
      scrollable: document
        .querySelector("#jim-stage")
        .classList.contains("scrollable"),
      length: document.documentElement.scrollHeight,
    }));
    assert.ok(before.scrollable, "the stage does not fit in the window");
    await page.evaluate(() => {
      const stage = document.querySelector("#jim-stage");
      scrollTo(
        0,
        stage.getBoundingClientRect().top + scrollY - innerHeight / 2,
      );
      dispatchEvent(new Event("resize"));
    });
    await settled(page);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollHeight),
      before.length,
    );
  } finally {
    await page.close();
  }
});

test("the report is a modal dialog with one primary action", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800);
  page.on("dialog", (dialog) => dialog.accept());
  try {
    await closeSetupCheck(page);
    await page.locator("#end").click();
    // With no interviewer in the room, ending shows the offline report by
    // itself 300ms later and hides the ending overlay. Clicking "Show offline
    // summary" raced that, and a click that landed late waited out its timeout
    // on a button that was gone.
    await page.locator("#report-modal #done").waitFor();
    const state = await page.evaluate(() => {
      const report = document.querySelector("#report-modal");
      const fill = (selector) =>
        getComputedStyle(report.querySelector(selector)).backgroundColor;
      return {
        role: report.getAttribute("role"),
        modal: report.getAttribute("aria-modal"),
        focused: document.activeElement === report,
        workspaceInert: document.querySelector(".editor-panel").inert,
        stageInert: document.querySelector("#jim-stage").inert,
        download: fill("#download-report"),
        done: fill("#done"),
      };
    });
    assert.equal(state.role, "dialog");
    assert.equal(state.modal, "true");
    assert.equal(state.focused, true);
    assert.equal(state.workspaceInert, true);
    assert.equal(
      state.stageInert,
      true,
      "Hide avatar is reachable behind the report",
    );
    // Done is filled; the download is outlined, not a second equal button.
    assert.equal(state.download, "rgba(0, 0, 0, 0)");
    assert.notEqual(state.done, "rgba(0, 0, 0, 0)");
  } finally {
    await page.close();
  }
});

// The replay page, from the same server: its headline sits in a 300px list
// column, and replay-render.test.js reads it through a stub document that
// applies no stylesheet, so only a real browser sees it run under the column
// beside it.
test("the replay headline stays inside the list column", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.goto(`${base}/replay.html`, { waitUntil: "domcontentloaded" });
    const layout = await page.evaluate(() => {
      const heading = document.querySelector(".replay-sidebar h1");
      // The text's own extent, not the block's: a block is as wide as its
      // column whatever the words inside it do.
      const range = document.createRange();
      range.selectNodeContents(heading);
      return {
        text: range.getBoundingClientRect().right,
        column: document
          .querySelector(".replay-sidebar")
          .getBoundingClientRect().right,
        detail: document.querySelector(".replay-detail").getBoundingClientRect()
          .left,
      };
    });
    assert.ok(
      layout.text <= layout.column && layout.text <= layout.detail,
      `the headline ends at ${layout.text}, past its column at ${layout.column}`,
    );
  } finally {
    await page.close();
  }
});

// The list marks the open recording the way the timeline marks its moment.
// `select` writes `aria-current`, so the stylesheet has to key on that and not
// on a class nothing sets.
test("the replay list marks the open recording", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.route(/\/api\/recordings$/, (route) =>
    route.fulfill({
      json: {
        recordings: [
          { recordingId: "first", createdAt: 1700000000, state: "ready" },
          { recordingId: "second", createdAt: 1700000600, state: "ready" },
        ],
      },
    }),
  );
  await page.route(/\/api\/recordings\/.+/, (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  try {
    await page.goto(`${base}/replay.html`, { waitUntil: "domcontentloaded" });
    await page.locator('.replay-item[data-recording="second"]').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.replay-item[data-recording="second"]')
          .getAttribute("aria-current") === "true",
    );
    const borders = await page.evaluate(() => {
      const accent = document.createElement("div");
      accent.style.color = "var(--accent)";
      document.body.append(accent);
      const border = (id) =>
        getComputedStyle(
          document.querySelector(`.replay-item[data-recording="${id}"]`),
        ).borderTopColor;
      return {
        accent: getComputedStyle(accent).color,
        chosen: border("second"),
        other: border("first"),
      };
    });
    assert.equal(borders.chosen, borders.accent);
    assert.notEqual(borders.other, borders.accent);
  } finally {
    await page.close();
  }
});

test("local recording controls preserve the original problem reading space", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const [width, height, fontFamily] of [
    [1280, 720, null],
    [1280, 720, "Verdana, sans-serif"],
    [390, 844, null],
    [390, 844, "Verdana, sans-serif"],
  ]) {
    const page = await openInterview(width, height);
    try {
      await closeSetupCheck(page);
      await page.evaluate((fontFamily) => {
        document.body.style.fontFamily = fontFamily || "";
      }, fontFamily);
      const sizes = await page.evaluate(() => {
        const panel = document.querySelector("#local-recording");
        const height = () =>
          document.querySelector("#problem-panel").getBoundingClientRect()
            .height;
        const idle = height();
        panel.hidden = true;
        const original = height();
        panel.hidden = false;
        panel.querySelector("[data-local-start]").hidden = true;
        const stop = panel.querySelector("[data-local-stop]");
        stop.hidden = false;
        stop.textContent = "End recording 00:05";
        return { original, idle, recording: height() };
      });
      assert.ok(
        sizes.original > 0,
        JSON.stringify({ width, fontFamily, ...sizes }),
      );
      assert.equal(
        sizes.idle,
        sizes.original,
        JSON.stringify({ width, fontFamily, ...sizes }),
      );
      assert.equal(
        sizes.recording,
        sizes.original,
        JSON.stringify({ width, fontFamily, ...sizes }),
      );
    } finally {
      await page.close();
    }
  }
});

function actionCenter(page, action) {
  return page
    .getByRole("button", { name: action, exact: true })
    .evaluate((button) => {
      const box = button.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    });
}

test("a wide label in a short drawing loses as little text as possible to the controls", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(900, 500, "&exampleDrawing=1", true);
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.locator("#example-board").evaluate((node) => (node.open = true));
  await page.getByRole("button", { name: "Expand drawing" }).click();
  await settled(page);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  const canvas = page.locator("#example-board canvas");
  await canvas.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const box = await canvas.boundingBox();
  const surface = await page.locator(".example-surface").boundingBox();
  const input = page.getByRole("textbox", { name: "Label text" });
  // Leave room for the controls but not the usual gap, then too little
  // even without the gap. Neither side has room for the card.
  for (const [above, below] of [
    [59, 58],
    [40, 56],
    [36, 24],
    [25, 38],
    // The top or bottom drag edge crosses the buttons.
    [24, 20],
    [10, 27],
  ]) {
    await page.mouse.move(box.x + 12, surface.y + above);
    await page.mouse.down();
    await page.mouse.move(
      box.x + box.width - 12,
      surface.y + surface.height - below,
    );
    await page.mouse.up();
    const label = await input.boundingBox();
    const card = await page
      .locator(".example-surface .board-text-controls")
      .boundingBox();
    const bottom = surface.y + surface.height;
    const space = Math.max(
      label.y - surface.y,
      bottom - label.y - label.height,
    );
    const overlap =
      Math.min(card.y + card.height, label.y + label.height) -
      Math.max(card.y, label.y);
    assert.ok(card.y >= surface.y - 1 && card.y + card.height <= bottom + 1);
    assert.ok(
      overlap <= Math.max(0, card.height - space) + 1,
      `with ${above}px above and ${below}px below, controls cover ${overlap}px`,
    );
    for (const action of ["Confirm", "Cancel"])
      assert.ok(
        await actionCenter(page, action),
        `${action} with ${above}px above and ${below}px below`,
      );
    await input.press("Escape");
  }
});

test("shrinking a drawing restores the drawer height chosen before captions docked", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(900, 800, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.locator("#example-board").evaluate((node) => (node.open = true));
  const handle = page.locator(".drawer-resizer");
  await handle.press("End");
  await settled(page);
  const height = () =>
    page.locator(".test-drawer").evaluate((node) => node.offsetHeight);
  const before = await height();
  await page.getByRole("button", { name: "Expand drawing" }).click();
  await settled(page);
  assert.ok((await height()) < before);
  await page.getByRole("button", { name: "Shrink drawing" }).click();
  await settled(page);
  assert.equal(await height(), before);
  assert.equal(await handle.getAttribute("aria-valuenow"), String(before));
});

test("the drawer tracks the panel until the divider is moved", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(900, 800, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.locator("#example-board").evaluate((node) => (node.open = true));
  const handle = page.locator(".drawer-resizer");
  const drawer = page.locator(".test-drawer");
  const height = () => drawer.evaluate((node) => node.offsetHeight);
  const auto = () =>
    page
      .locator(".editor-panel")
      .evaluate((node) => Math.round(node.clientHeight * 0.45));
  await settled(page);
  assert.equal(await height(), await auto());
  await page.setViewportSize({ width: 900, height: 1000 });
  await settled(page);
  assert.equal(await height(), await auto());
  // A click without movement is not a choice of height.
  await handle.click();
  await page.setViewportSize({ width: 900, height: 800 });
  await settled(page);
  assert.equal(await height(), await auto());
  await handle.press("ArrowDown");
  const chosen = await height();
  assert.equal(chosen, (await auto()) - 24);
  await page.setViewportSize({ width: 900, height: 1000 });
  await settled(page);
  assert.equal(await height(), chosen);
});

test("expanding by keyboard ends a divider drag before the drawer is hidden", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(900, 800, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.locator("#example-board").evaluate((node) => (node.open = true));
  const handle = page.locator(".drawer-resizer");
  const height = () =>
    page.locator(".test-drawer").evaluate((node) => node.offsetHeight);
  await handle.press("End");
  await settled(page);
  const before = await height();
  await page.getByRole("button", { name: "Expand drawing" }).focus();
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.press("Enter");
  await settled(page);
  assert.equal(await handle.isVisible(), false);
  assert.ok((await height()) < before);
  await page.mouse.move(x, y + 20);
  await page.mouse.up();
  await page.getByRole("button", { name: "Shrink drawing" }).click();
  await settled(page);
  assert.equal(await height(), before);
  assert.equal(await handle.getAttribute("aria-valuenow"), String(before));
});

test("a phone's docked card fills its row on either stage side", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const left of [false, true]) {
    const page = await openInterview(900, 844, "&exampleDrawing=1");
    t.after(() => page.close());
    await closeSetupCheck(page);
    const move = page.getByRole("button", { name: "Move stage" });
    if (left) await move.click();
    await page.setViewportSize({ width: 390, height: 844 });
    await settled(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await settled(page);
    const stage = page.locator(".drawing-captions-below #jim-stage");
    assert.equal(
      await stage.evaluate((node) => node.classList.contains("on-left")),
      left,
    );
    const card = await stage.boundingBox();
    const panel = await page.locator(".editor-panel").boundingBox();
    assert.equal(await move.isVisible(), false);
    assert.equal(card.width, panel.width);
    assert.equal(card.x, panel.x);
  }
});

// Room admission is outside this layout check; the real page and drawing
// handlers run with an editable board, without joining a provider.
test("expanded drawing text controls stay reachable beside long captions and self-view", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const [width, height, wideSidebar, fontSize = 16] of [
    [1280, 800],
    [1440, 900],
    [1920, 1080],
    [1250, 630],
    // Short and wide: the canvas fills the surface's height.
    [1920, 630],
    [1024, 768],
    [1024, 768, true],
    [1280, 800, true],
    // No strip beside the drawing: the card docks under it.
    [481, 800],
    [900, 800],
    [900, 500],
    [1023, 800],
    [1024, 800, false, 32],
    [1640, 800, false, 32],
    [900, 320, false, 32],
  ]) {
    const docked = width < 1024 || fontSize === 32;
    const page = await openInterview(width, height, "&exampleDrawing=1", true);
    try {
      await closeSetupCheck(page);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}px`;
      }, fontSize);
      await settled(page);
      if (wideSidebar) {
        await page.locator("#sidebar-resizer").focus();
        await page.keyboard.press("End");
      }
      await page
        .locator("#example-board")
        .evaluate((node) => (node.open = true));
      await page.locator(".drawer-resizer").focus();
      await page.keyboard.press("End");
      await page.getByRole("button", { name: "Expand drawing" }).click();
      await page.evaluate(() => {
        document.querySelector("#self-view").hidden = false;
        document.querySelector("#captions-bar").hidden = false;
        document.querySelector("#captions-text").textContent =
          "Explain the boundary cases and how your approach handles each one. ".repeat(
            30,
          );
      });
      await settled(page);
      const surface = await page.locator(".example-surface").boundingBox();
      assert.ok(
        surface.width >= 280,
        `${width}px: text controls fit at full width`,
      );
      const card = await page.locator("#jim-stage").boundingBox();
      assert.ok(
        docked
          ? surface.y + surface.height <= card.y
          : surface.x + surface.width <= card.x,
        `${width}x${height}: the caption card stays clear of the drawing`,
      );
      if (width === 1024 && fontSize === 32) {
        for (const selector of ["#example-board canvas", "#captions-bar"]) {
          const box = await page.locator(selector).boundingBox();
          assert.ok(
            box.y >= 0 && box.y + box.height <= height,
            `${selector} is visible after expansion without a test scroll: ${JSON.stringify(box)}`,
          );
        }
      }
      if (width === 1280 && !wideSidebar) {
        await page.evaluate(() =>
          document.documentElement.style.setProperty(
            "--jim-card-width",
            "320px",
          ),
        );
        await settled(page);
        const card = await page.locator("#jim-stage").boundingBox();
        const resized = await page.locator(".example-surface").boundingBox();
        assert.equal(card.width, 320);
        assert.ok(
          resized.x + resized.width <= card.x,
          "drawing clearance follows the card width",
        );
      }
      await page.getByRole("button", { name: "Text", exact: true }).click();
      const canvas = page.locator("#example-board canvas");
      for (const [x, y] of [
        [0.05, 0.05],
        [0.5, 0.5],
        [0.95, 0.95],
        [0.05, 0.95],
        [0.95, 0.05],
      ]) {
        for (const action of ["Confirm", "Cancel"]) {
          // The page scrolls once the card docks under the editor.
          await canvas.evaluate((node) => {
            node.parentElement.scrollTop = 0;
            node.scrollIntoView({ block: "center" });
          });
          const rect = await canvas.boundingBox();
          await page.mouse.click(
            rect.x + rect.width * x,
            rect.y + rect.height * y,
          );
          await page
            .getByRole("textbox", { name: "Label text" })
            .fill("boundary label");
          // Pressed where it is drawn, as a pointer would: a locator click
          // scrolls the surface first and reaches a control it clips.
          const reachable = await actionCenter(page, action);
          assert.ok(reachable, `${width}x${height} at ${x},${y}: ${action}`);
          await page.mouse.click(reachable.x, reachable.y);
          await page.locator(".board-text-draft").waitFor({ state: "hidden" });
        }
      }
      if (wideSidebar) {
        await page.getByRole("button", { name: "Shrink drawing" }).click();
        await settled(page);
        assert.equal(
          await page
            .locator("#jim-stage")
            .evaluate((node) => node.style.maxWidth),
          "",
          "shrinking restores the normal caption card width",
        );
      }
    } finally {
      await page.close();
    }
  }
});

test("a stacked expanded drawing keeps the panel's available width", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const width of [481, 900]) {
    const page = await openInterview(width, 800, "&exampleDrawing=1");
    try {
      await closeSetupCheck(page);
      await page
        .locator("#example-board")
        .evaluate((node) => (node.open = true));
      await page.getByRole("button", { name: "Expand drawing" }).click();
      await settled(page);
      const panel = await page.locator(".editor-panel").boundingBox();
      const surface = await page.locator(".example-surface").boundingBox();
      assert.ok(
        surface.width >= panel.width * 0.9,
        `${width}px: drawing uses the panel width`,
      );
    } finally {
      await page.close();
    }
  }
});

test("shrinking a docked drawing restores the editor scroll at a large font", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1024, 800, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px";
    document.querySelector("#example-board").open = true;
  });
  await settled(page);
  const panel = page.locator(".editor-panel");
  const saved = await panel.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  assert.ok(saved > 0);
  await page.getByRole("button", { name: "Expand drawing" }).click();
  await settled(page);
  assert.equal(await panel.evaluate((node) => node.scrollTop), 0);
  const restored = await page
    .getByRole("button", { name: "Shrink drawing" })
    .evaluate((button) => {
      button.click();
      return document.querySelector(".editor-panel").scrollTop;
    });
  assert.equal(restored, saved);
  await settled(page);
  assert.equal(await panel.evaluate((node) => node.scrollTop), saved);
});

test("a stacked drawing gives the editor its minimum when two columns fit again", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(2200, 800, "&exampleDrawing=1");
  t.after(() => page.close());
  await closeSetupCheck(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px";
    document.querySelector("#example-board").open = true;
  });
  await settled(page);
  const divider = page.locator("#sidebar-resizer");
  await divider.press("End");
  const shell = page.locator(".interview-shell");
  const stacked = () =>
    shell.evaluate((node) => node.classList.contains("drawing-stack"));
  const columns = async (sidebar, editor) => {
    await settled(page);
    assert.equal(await stacked(), false);
    assert.equal(
      (await page.locator("#interview-sidebar").boundingBox()).width,
      sidebar,
    );
    assert.equal(
      (await page.locator(".editor-panel").boundingBox()).width,
      editor,
    );
    assert.equal(await divider.getAttribute("aria-valuenow"), String(sidebar));
  };
  await columns(1100, 1004);
  // A 32px root leaves 644px beside the editor at 1700px. With a 31.5px
  // root, rounding the available 660.5px up would stack the columns again.
  for (const [font, sidebar, editor] of [
    [32, 644, 960],
    [31.5, 660, 945.5],
  ]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}px`;
    }, font);
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page.setViewportSize({ width: 1550, height: 800 });
    await settled(page);
    assert.equal(await stacked(), true);
    await page.setViewportSize({ width: 1700, height: 800 });
    await columns(sidebar, editor);
    await page.getByRole("button", { name: "Shrink drawing" }).click();
    await columns(sidebar, editor);
    // The temporary limit must not replace the width chosen with End.
    await page.setViewportSize({ width: 2200, height: 800 });
    await columns(1100, 2200 - 1100 - 3 * font);
  }
});

test("an expanded drawing docks the card under it at a larger root font", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  for (const width of [1024, 1640]) {
    const page = await openInterview(width, 800, "&exampleDrawing=1");
    try {
      await closeSetupCheck(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "32px";
      });
      await settled(page);
      const card = page.locator("#jim-stage");
      const original = await card.boundingBox();
      await page
        .locator("#example-board")
        .evaluate((node) => (node.open = true));
      await page.getByRole("button", { name: "Expand drawing" }).click();
      await settled(page);
      // No readable strip beside the drawing: the card docks under it.
      const surface = await page.locator(".example-surface").boundingBox();
      const expanded = await card.boundingBox();
      assert.ok(original.width > 0, `${width}px`);
      assert.ok(
        surface.y + surface.height <= expanded.y,
        `${width}px: the card docks under the drawing`,
      );
      assert.ok(
        expanded.x + expanded.width <= width,
        `${width}px: the docked card stays inside the window`,
      );
      // The short drawing's tools keep to one row rather than wrapping into
      // the canvas's room.
      assert.ok(
        await page.locator(".example-pane .board-toolbar").evaluate((node) => {
          const boxes = [...node.children]
            .filter((child) => child.getClientRects().length > 0)
            .map((child) => child.getBoundingClientRect());
          return boxes.every((box) => box.top < boxes[0].bottom);
        }),
        `${width}px: the drawing's tools keep to one row`,
      );
    } finally {
      await page.close();
    }
  }
});

test("a scrollbar's width stacks the drawing before it consumes the editor minimum", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1786, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
      document.querySelector("#example-board").open = true;
    });
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await settled(page);
    assert.equal(
      await page
        .locator(".interview-shell")
        .evaluate((node) => node.classList.contains("drawing-stack")),
      false,
    );
    await page.locator("#sidebar-resizer").focus();
    // Headless Chromium hides native scrollbars. Model their 17px gutter;
    // a real one resizes the panel and therefore invokes its ResizeObserver.
    await page.evaluate(() => {
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        get: () => innerWidth - 17,
      });
    });
    await page.setViewportSize({ width: 1785, height: 800 });
    await settled(page);
    assert.deepEqual(
      await page.evaluate(() => [
        document
          .querySelector(".interview-shell")
          .classList.contains("drawing-stack"),
        document.activeElement ===
          document.querySelector("#example-board [data-action=expand]"),
        document.querySelector(".editor-panel").getBoundingClientRect().width >=
          30 * 32,
      ]),
      [true, true, true],
    );
    await page.evaluate(() => scrollTo(0, 25));
    const readingPosition = await page.evaluate(() => scrollY);
    await page.setViewportSize({ width: 1784, height: 800 });
    await settled(page);
    assert.equal(await page.evaluate(() => scrollY), readingPosition);
  } finally {
    await page.close();
  }
});

test("a text draft refits when a shorter window leaves the canvas size unchanged", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(900, 600, "&exampleDrawing=1", true);
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
      document.querySelector("#example-board").open = true;
    });
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page.getByRole("button", { name: "Text", exact: true }).click();
    const canvas = page.locator("#example-board canvas");
    await canvas.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const before = await canvas.boundingBox();
    await page.mouse.click(
      before.x + before.width / 2,
      before.y + before.height / 2,
    );
    await page
      .getByRole("textbox", { name: "Label text" })
      .fill("resized draft");
    await page.setViewportSize({ width: 900, height: 320 });
    await settled(page);
    const after = await canvas.boundingBox();
    assert.equal(after.height, before.height);
    const target = await actionCenter(page, "Confirm");
    assert.ok(target);
    await page.mouse.click(target.x, target.y);
    await page.locator(".board-text-draft").waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
});

test("ending and report overlays keep a cramped drawing's caption card readable", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1550, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
      document.querySelector("#example-board").open = true;
      document.querySelector("#self-view").hidden = false;
      document.querySelector("#captions-bar").hidden = false;
      document.querySelector("#captions-text").textContent =
        "A closing explanation. ".repeat(30);
    });
    await page.getByRole("button", { name: "Expand drawing" }).click();
    for (const overlay of ["#ending-overlay", "#report-modal"]) {
      await page.locator(overlay).evaluate((node) => {
        node.hidden = false;
      });
      await settled(page);
      const card = await page.locator("#jim-stage").boundingBox();
      assert.ok(card.width >= 260, `${overlay}: card width ${card.width}`);
      assert.equal(
        await page
          .locator("#jim-stage")
          .evaluate((node) => node.style.maxWidth),
        "",
      );
      await page.locator(overlay).evaluate((node) => {
        node.hidden = true;
      });
      await settled(page);
      assert.ok(
        await page
          .locator(".interview-shell")
          .evaluate((node) =>
            node.classList.contains("drawing-captions-below"),
          ),
      );
    }
  } finally {
    await page.close();
  }
});

test("a constrained caption card keeps the self view inside its padding at a smaller root font", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1024, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "14px";
      // Pin the panel at the sidebar resizer's 30rem neighbour floor.
      document.querySelector(".editor-panel").style.width = "30rem";
      document.querySelector("#self-view").hidden = false;
      document.querySelector("#example-board").open = true;
    });
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await settled(page);
    const layout = await page.evaluate(() => {
      const card = document.querySelector("#jim-stage");
      const style = getComputedStyle(card);
      return {
        viewRight: document.querySelector("#self-view").getBoundingClientRect()
          .right,
        contentRight:
          card.getBoundingClientRect().right -
          Number.parseFloat(style.paddingRight) -
          Number.parseFloat(style.borderRightWidth),
      };
    });
    assert.ok(layout.viewRight <= layout.contentRight, JSON.stringify(layout));
  } finally {
    await page.close();
  }
});

test("Move stage switches sides without moving the editor", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  // Verdana stands in for the wider system fonts (DejaVu Sans on Linux).
  for (const [width, height, wrap, fontFamily] of [
    [1024, 600, false, null],
    [1024, 600, true, null],
    [1024, 600, false, "Verdana, sans-serif"],
    [1366, 900, false, null],
    [1366, 900, true, null],
    [1366, 900, false, "Verdana, sans-serif"],
  ]) {
    const at = JSON.stringify({ width, height, wrap, fontFamily });
    const page = await browser.newPage({ viewport: { width, height } });
    // A model that is ready at once and draws nothing. The real one, under
    // software WebGL, could fail or be retired as too slow between the wait
    // for Hide avatar and the click on it, taking the button away; neither is
    // what this layout test is about. Ready rather than loading forever, so
    // the load timeout in web/avatar/avatar.js never runs against it.
    await page.route("**/avatar/model.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `export async function loadAvatarModel() {
          return { apply() {}, dispose() {} };
        }`,
      }),
    );
    await openInterview(width, height, "", false, page);
    try {
      await closeSetupCheck(page);
      await page.evaluate((fontFamily) => {
        document.body.style.fontFamily = fontFamily || "";
      }, fontFamily);
      await settled(page);
      const button = page.getByRole("button", { name: "Move stage" });
      const stage = page.locator("#jim-stage");
      const avatar = page.locator("#jim-avatar");
      assert.equal(await avatar.isVisible(), width > 1200, at);
      const hideAvatar = page.locator("#hide-avatar");
      const audio = page.getByText("Audio controls", { exact: true });
      const moveBox = await button.boundingBox();
      // The stage's content box: the controls row spans it edge to edge.
      const content = await stage.evaluate((card) => {
        const style = getComputedStyle(card);
        const box = card.getBoundingClientRect();
        const left =
          box.left +
          parseFloat(style.borderLeftWidth) +
          parseFloat(style.paddingLeft);
        const right =
          box.right -
          parseFloat(style.borderRightWidth) -
          parseFloat(style.paddingRight);
        return { left, right };
      });
      const near = (a, b) => Math.abs(a - b) <= 1;
      assert.ok(near(moveBox.x, content.left), `row start ${at}`);
      if (width > 1200) {
        // Move stage shares Hide avatar's row under the avatar, so the full
        // stage is no taller than before the button existed.
        await hideAvatar.waitFor({ state: "visible" });
        const avatarBox = await avatar.boundingBox();
        const hideBox = await hideAvatar.boundingBox();
        const audioBox = await audio.boundingBox();
        assert.ok(moveBox.y >= avatarBox.y + avatarBox.height, at);
        assert.equal(moveBox.y, hideBox.y, `one row ${at}`);
        assert.equal(moveBox.height, hideBox.height, at);
        assert.ok(hideBox.x >= moveBox.x + moveBox.width, `side by side ${at}`);
        assert.ok(
          near(hideBox.x + hideBox.width, content.right),
          `row end ${at}`,
        );
        assert.ok(audioBox.y >= hideBox.y + hideBox.height, at);
        // Show avatar is wider than Hide avatar and keeps the same row.
        await hideAvatar.click();
        await page
          .getByRole("button", { name: "Show avatar" })
          .waitFor({ state: "visible" });
        const showBox = await hideAvatar.boundingBox();
        assert.equal(
          showBox.y,
          (await button.boundingBox()).y,
          `one row ${at}`,
        );
        assert.ok(
          near(showBox.x + showBox.width, content.right),
          `row end ${at}`,
        );
        await hideAvatar.click();
        await page
          .getByRole("button", { name: "Hide avatar" })
          .waitFor({ state: "visible" });
      } else {
        assert.ok(
          near(moveBox.x + moveBox.width, content.right),
          `alone, Move stage fills the row ${at}`,
        );
        assert.equal(await hideAvatar.isVisible(), false, at);
        const camera = page.locator("#self-view");
        await camera.evaluate((video) => {
          video.hidden = false;
        });
        const cameraBox = await camera.boundingBox();
        const audioBox = await audio.boundingBox();
        const buttonWithCamera = await button.boundingBox();
        assert.ok(
          cameraBox.y >= buttonWithCamera.y + buttonWithCamera.height,
          at,
        );
        assert.ok(audioBox.y >= cameraBox.y + cameraBox.height, at);
        await camera.evaluate((video) => {
          video.hidden = true;
        });
      }
      assert.equal(
        await button.locator(".move-stage-left").isVisible(),
        true,
        at,
      );
      assert.equal(
        await button.getAttribute("aria-label"),
        "Move stage to the left edge",
        at,
      );
      const editor = page.locator("#editor");
      if (wrap) await page.getByRole("button", { name: "Auto wrap" }).click();
      await editor.evaluate((input) => {
        input.value = ("# " + "0123456789".repeat(25) + "\n").repeat(180);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus({ preventScroll: true });
        input.setSelectionRange(360, 365);
        input.scrollLeft = 40;
        input.scrollTop = 190;
      });
      const editorState = () =>
        editor.evaluate((input) => {
          const stack = input.closest(".editor-stack");
          const style = getComputedStyle(input);
          return {
            width: input.clientWidth,
            fullWidth:
              stack.clientWidth -
              document.querySelector("#editor-lines").offsetWidth,
            wrap: style.whiteSpace,
            bottomPadding: style.paddingBottom,
            pagePadding: getComputedStyle(document.documentElement)
              .paddingBottom,
            scroll: [input.scrollLeft, input.scrollTop],
            selection: [input.selectionStart, input.selectionEnd],
          };
        });
      await settled(page);
      const before = await editorState();
      assert.equal(before.width, before.fullWidth, at);
      assert.equal(before.wrap, wrap ? "pre-wrap" : "pre", at);
      assert.equal(
        before.bottomPadding,
        await editor.evaluate((input) => getComputedStyle(input).paddingTop),
        at,
      );
      // Only a phone's card across the editor adds room past the page's end.
      assert.equal(before.pagePadding, "0px", at);
      // Where the stage sits, not how tall it is.
      const place = async () => {
        const { x, y, width } = await stage.boundingBox();
        return { x, y, width };
      };
      const right = await place();
      await button.click();
      await settled(page);
      const left = await place();
      assert.ok(left.x < right.x, at);
      assert.equal(
        await button.locator(".move-stage-right").isVisible(),
        true,
        at,
      );
      assert.equal(
        await button.getAttribute("aria-label"),
        "Move stage to the right edge",
        at,
      );
      assert.equal(left.y, right.y, at);
      assert.equal(left.width, right.width, at);
      assert.deepEqual(await editorState(), before, at);
      assert.ok(
        await editor.evaluate((input) => input === document.activeElement),
        `a click keeps the editor's focus ${at}`,
      );
      await button.evaluate((el) => el.focus({ preventScroll: true }));
      for (const [key, expected] of [
        ["Enter", right],
        ["Space", left],
      ]) {
        await page.keyboard.press(key);
        await settled(page);
        assert.deepEqual(await place(), expected, `${key} ${at}`);
        assert.deepEqual(await editorState(), before, `${key} ${at}`);
        assert.ok(
          await button.evaluate((el) => el === document.activeElement),
          `${key} keeps focus on the button ${at}`,
        );
      }
    } finally {
      await page.close();
    }
  }
});

// A reload is also how the page recovers after a crash or a dropped
// connection, so the side the candidate moved the stage to is kept across a
// reload: the stage is back there before the setup check closes, and the
// button names the edge the next press goes to. Any other navigation, such as
// the lobby starting the next interview in the same tab, starts on the right.
// Each test records where the stage sits on each side and compares later loads
// against that, so the tests are about the side rather than the geometry.
async function stageSide(page) {
  await settled(page);
  return page.evaluate(() => ({
    onLeft: document.querySelector("#jim-stage").classList.contains("on-left"),
    left: document.querySelector("#jim-stage").getBoundingClientRect().left,
    name: document.querySelector("#move-stage").getAttribute("aria-label"),
  }));
}

/// Records the stage on the right, presses Move stage, and records it on the
/// left, checking each recording names the side it was taken on.
async function recordStageSides(page) {
  const right = await stageSide(page);
  assert.equal(right.onLeft, false, "starts on the right");
  assert.equal(right.name, "Move stage to the left edge");
  await page.getByRole("button", { name: "Move stage" }).click();
  const left = await stageSide(page);
  assert.equal(left.onLeft, true, "moved left");
  assert.equal(left.name, "Move stage to the right edge");
  assert.ok(left.left < right.left, "the stage moved toward the left edge");
  return { left, right };
}

/// Reloads, and checks the side both while the setup check still covers the
/// page and after it closes.
async function reloadInterview(page, expected, message) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await interviewReady(page);
  assert.deepEqual(
    await stageSide(page),
    expected,
    `${message}, before the setup check closes`,
  );
  await closeSetupCheck(page);
  assert.deepEqual(await stageSide(page), expected, message);
}

test("Move stage keeps its side across a reload in the same tab", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  // One context, so the second tab shares the first one's origin and cookies
  // but, as a new tab does, not its session storage.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  try {
    const page = await openInterview(
      1280,
      800,
      "",
      false,
      await context.newPage(),
    );
    await closeSetupCheck(page);
    const { left, right } = await recordStageSides(page);
    const button = page.getByRole("button", { name: "Move stage" });
    await reloadInterview(page, left, "still left after a reload");
    await button.click();
    await reloadInterview(page, right, "back right after a reload");
    await button.click();
    const other = await openInterview(
      1280,
      800,
      "",
      false,
      await context.newPage(),
    );
    await closeSetupCheck(other);
    assert.deepEqual(
      await stageSide(other),
      right,
      "a new tab starts on the right",
    );
    // The lobby starts the next interview in the same tab, by navigation.
    await page.goto(page.url(), { waitUntil: "domcontentloaded" });
    await interviewReady(page);
    await closeSetupCheck(page);
    assert.deepEqual(
      await stageSide(page),
      right,
      "a new interview in the same tab starts on the right",
    );
    await reloadInterview(
      page,
      right,
      "a reload after it does not bring the old side back",
    );
    // The next interview's problem fails to load, which stops the page before
    // init(); the reload it asks for must still start on the right. A 500, as
    // a 404 falls back to the default problem instead of failing.
    await button.click();
    const problemJson = /\/problems\/[^/]+\.json$/;
    await page.route(problemJson, (route) => route.fulfill({ status: 500 }));
    await page.goto(page.url(), { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() =>
      document
        .querySelector("#problem-title")
        ?.textContent.includes("could not load its problem"),
    );
    await page.unroute(problemJson);
    await reloadInterview(
      page,
      right,
      "a reload after a failed problem load starts on the right",
    );
  } finally {
    await context.close();
  }
});

test("Move stage still works where session storage cannot be reached", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    });
    await openInterview(1280, 800, "", false, page);
    await closeSetupCheck(page);
    const { right } = await recordStageSides(page);
    await reloadInterview(page, right, "nothing to restore");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// A phone's card spans the bottom edge on either side, so Move stage could
// only rename itself there: the row goes, and focus on it moves to the stage.
// The stage is moved left before the window narrows, so the card is checked
// to span the bottom edge from that side too.
test("a phone's card shows no stage controls and hands their focus to the stage", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1024, 600);
  try {
    await closeSetupCheck(page);
    const button = page.getByRole("button", { name: "Move stage" });
    await button.focus();
    await page.keyboard.press("Enter");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(
      () => document.activeElement === document.querySelector("#jim-stage"),
    );
    assert.equal(await button.isVisible(), false);
    assert.equal(await page.locator(".jim-stage-controls").isVisible(), false);
    // The page room follows the card through its observers, so wait for it.
    await page.waitForFunction(
      () => getComputedStyle(document.documentElement).paddingBottom !== "0px",
    );
    const card = await page.locator("#jim-stage").boundingBox();
    assert.equal(card.x, 16);
    assert.equal(card.width, 390 - 32);
  } finally {
    await page.close();
  }
});

// The expanded drawing keeps a strip free for the card on the right; moved
// left, the card covers the sidebar and the drawing takes that strip back.
test("an expanded Example drawing takes the card's strip while the card is on the left", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1280, 800, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.getByRole("button", { name: "Expand drawing" }).click();
    const surface = page.locator(
      ".example-board[data-expanded] .example-surface",
    );
    const pane = page.locator(".example-pane");
    const button = page.getByRole("button", { name: "Move stage" });
    const width = () => surface.evaluate((node) => node.offsetWidth);
    await settled(page);
    const reserved = await width();
    const full = await pane.evaluate((node) => node.clientWidth);
    assert.ok(
      reserved < full - 200,
      "the card's strip is kept free on the right",
    );
    await button.click();
    await settled(page);
    assert.ok(
      (await width()) > reserved + 200,
      "moved left, the drawing widens",
    );
    await button.click();
    await settled(page);
    assert.equal(await width(), reserved, "moved back, the strip returns");
  } finally {
    await page.close();
  }
});

// With a small root font and the narrowest sidebar, the card's width in px
// reaches past the sidebar's width in rem, so a card moved left keeps a strip
// free on that side instead.
test("an expanded Example drawing keeps clear of a card moved left past the sidebar", async (t) => {
  if (!browser) return t.skip("playwright chromium unavailable");
  const page = await openInterview(1024, 700, "&exampleDrawing=1");
  try {
    await closeSetupCheck(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "12px";
      document
        .querySelector(".interview-shell")
        .style.setProperty("--sidebar-width", "17.5rem");
    });
    await page.locator("#example-board").evaluate((node) => (node.open = true));
    await page.getByRole("button", { name: "Expand drawing" }).click();
    await page.getByRole("button", { name: "Move stage" }).click();
    await settled(page);
    const edges = () =>
      page.evaluate(() => ({
        card: document.querySelector("#jim-stage").getBoundingClientRect()
          .right,
        canvas: document
          .querySelector(
            ".example-board[data-expanded] .example-surface canvas",
          )
          .getBoundingClientRect().left,
      }));
    const left = await edges();
    assert.notEqual(
      await page
        .locator(".example-board[data-expanded] .example-surface")
        .evaluate((node) => getComputedStyle(node).marginLeft),
      "0px",
      "the card reaches past the sidebar, or this proves nothing",
    );
    assert.ok(left.card <= left.canvas, JSON.stringify(left));
    await page.getByRole("button", { name: "Move stage" }).click();
    await settled(page);
    assert.equal(
      await page
        .locator(".example-board[data-expanded] .example-surface")
        .evaluate((node) => getComputedStyle(node).marginLeft),
      "0px",
      "moved back, the left strip goes",
    );
  } finally {
    await page.close();
  }
});
