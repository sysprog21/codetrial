// The lobby's behaviour is a state machine over four things a candidate can
// touch and two the server answers late, and none of it is visible to a test
// that reads app.js as text. Every bug this file pins was found by driving a
// real browser and none of them by reading: a recommendation that rerolled when
// the report fetch landed, a card click that wiped the difficulty filter and
// the duration with it, a start button that shipped `?problem=undefined`, an
// interview length derived from a checkbox nobody had checked.
//
// The server here is a stub rather than the built binary. Nothing under test
// needs Rust: app.js reads two JSON endpoints and the static files, so a stub
// keeps this hermetic and fast enough to sit in the default gate.
//
// Skipped, not failed, when Playwright's Chromium is not installed, the same
// contract tests/browser/face-detector.test.js works under. CI installs it
// before scripts/test.sh, so a skip there means the install did nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  functionBody,
  launchChromium,
  reaches,
  read,
  settled,
  waitInViewport,
} from "./source.js";
import {
  base,
  browser,
  browserSuite,
  it,
  restorePage,
  waitForEnabled,
  waitForWords,
  waitForText,
} from "./suite.js";
import { ACTIVE_CONTRACT, frameworkPhases } from "../../web/lib.js";
import { PRACTICE_LIST_KEY } from "../../web/practice-list.js";

/// What the stub answers with. Set per test before the page loads, because the
/// whole point of most of these is what the lobby does once these arrive.
let session = { signedIn: true, user: { login: "candidate" } };
let reports = [];
/// Endpoint paths the stub answers with a 500 instead of a body, so the tests
/// about a server that cannot answer are about an actual failure rather than a
/// success carrying an odd payload.
let failing = new Set();
/// When set, `/api/reports` waits for this before answering. Tests about what
/// the lobby does before its history arrives hold the page in that state and
/// release it deliberately, rather than racing a stopwatch that a loaded CI
/// worker wins.
let holdReports = null;
/// Hold the initial account check separately from the reports it may load.
let holdSession = null;
/// The same gate for `/api/login`, so a test about what the candidate can touch
/// while a start is mid-flight holds that request open rather than guessing a
/// latency long enough to win the race.
let holdLogin = null;
let deleteRequests = 0;
/// Ids `DELETE /api/reports/{id}` was asked for, in order.
let deletedIds = [];

browserSuite({
  // Answered at once. A blanket delay here was about five of this file's
  // eleven seconds, paid twice per page load, and the two tests that need to
  // act while a request is in flight hold that request open instead, which is
  // a state rather than a race they hope to win.
  handle: async (request, response, url) => {
    const json = (body) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body));
      return true;
    };

    if (request.method === "DELETE" && url.pathname === "/api/reports") {
      deleteRequests += 1;
    }

    if (failing.has(url.pathname)) {
      response.statusCode = 500;
      response.end("nope");
      return true;
    }
    if (url.pathname === "/api/session") {
      if (holdSession) await holdSession;
      return json(session);
    }
    if (
      request.method === "DELETE" &&
      url.pathname.startsWith("/api/reports/")
    ) {
      const id = decodeURIComponent(url.pathname.slice("/api/reports/".length));
      deletedIds.push(id);
      const before = reports.length;
      reports = reports.filter((report) => report.id !== id);
      return json({ deleted: before - reports.length });
    }
    if (url.pathname === "/api/reports") {
      if (request.method === "DELETE") {
        const deleted = reports.length;
        reports = [];
        return json({ deleted });
      }
      if (holdReports) await holdReports;
      return json({ reports });
    }
    if (url.pathname === "/api/login") {
      session = { signedIn: true, user: { login: "candidate" } };
      if (holdLogin) await holdLogin;
      return json({ ok: true });
    }
    // Only somewhere for the start button to land, so the query string it
    // built can be read back off the URL.
    if (url.pathname === "/interview") {
      response.setHeader("content-type", "text/html");
      response.end("<h1>interview</h1>");
      return true;
    }
    return false;
  },
});

/// Reset here rather than at the top of each test. The per-test assignments
/// only ran when the test before them reached its last line, so one failure
/// leaked a stub mode into everything after it and turned a single red test
/// into a run nobody could read.
beforeEach(() => {
  session = { signedIn: true, user: { login: "candidate" } };
  reports = [];
  failing = new Set();
  holdReports = null;
  holdSession = null;
  holdLogin = null;
  deleteRequests = 0;
  deletedIds = [];
});

/// Hold `/api/reports` open and hand back the release. Everything between the
/// two is the pre-history state, for as long as the assertions need.
function holdHistory() {
  let release;
  holdReports = new Promise((resolve) => (release = resolve));
  return release;
}

/// Everything a candidate can see about what pressing start would do.
const snapshot = (page) =>
  page.evaluate(() => {
    const one = (selector) => document.querySelector(selector);
    return {
      note: one("#recommendation").textContent,
      focus: one("#practice-focus").hidden
        ? ""
        : one("#practice-focus").textContent,
      card: one(".problem-card.selected")?.dataset.problem ?? null,
      pressed:
        one('.problem-card[aria-pressed="true"]')?.dataset.problem ?? null,
      duration: one(".duration-button.selected")?.dataset.duration ?? null,
      durationsOff: [...document.querySelectorAll(".duration-button")]
        .filter((button) => button.disabled)
        .map((button) => button.dataset.duration),
      durationNote: one("#duration-note").hidden
        ? ""
        : one("#duration-note").textContent,
      levels: [...document.querySelectorAll('[name="difficulty"]:checked')].map(
        (i) => i.value,
      ),
      visibleCards: [...document.querySelectorAll(".problem-card")].filter(
        (c) => !c.hidden,
      ).length,
      startDisabled: one("#start").disabled,
      startText: one("#start").textContent,
      account: one("#account-status").textContent,
      history: one("#history").hidden ? "" : one("#history").textContent,
    };
  });

/// Toggling through the DOM rather than `page.check`, because a card the filter
/// has hidden is not clickable and half these cases are about hidden cards.
const setLevel = (page, level, on) =>
  page.evaluate(
    ([level, on]) => {
      const input = document.querySelector(
        `[name="difficulty"][value="${level}"]`,
      );
      if (input.checked === on) return;
      input.checked = on;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    [level, on],
  );

/// A page whose first recommendation has landed.
async function lobby(page) {
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelector("#recommendation").textContent !== "",
  );
  return snapshot(page);
}

/// The length index.html preselects, which tests/web.rs pins to the server's
/// DEFAULT_DURATION_MIN. Read from the markup rather than from app.js's
/// `let duration`, which the module-scope setup overwrites before anything
/// reads it: a chain running through a value nothing observes is not a chain.
const markupDuration = () =>
  read("web/index.html").match(
    /duration-button selected"[^>]*data-duration="(\d+)"/,
  )[1];

/// The page name a card ships in the URL, from the map the generator writes.
const pageOf = (problemId) =>
  JSON.parse(read("web/problem-pages.json"))[problemId].page;
const TOPICS_BY_PAGE = JSON.parse(read("web/problem-topics.json"));

const assessed =
  (decision) =>
  (problemId, { createdAt, topics } = {}) => ({
    problemId,
    ...(createdAt !== undefined && { createdAt }),
    payload: { report: { decision, ...(topics && { topics }) } },
  });
const hired = assessed("HIRE");
const missed = assessed("NO_HIRE");
const isFocused = (locator) =>
  locator.evaluate((node) => node === document.activeElement);

async function tabPastDate(page, input) {
  // Native date segments can take several Tabs before focus leaves the field.
  await input.focus();
  for (let stop = 0; stop < 6 && (await isFocused(input)); stop += 1)
    await page.keyboard.press("Tab");
  assert.equal(await isFocused(input), false);
}

// These keyboard tests use en-US native date segment order.
const dateSegments = ["month", "day", "year"];

async function firstDateSegment(input) {
  await input.focus();
  for (let segment = 0; segment < dateSegments.length; segment += 1)
    await input.press("ArrowLeft");
}

async function focusDateSegment(input, segment) {
  await firstDateSegment(input);
  for (let step = 0; step < dateSegments.indexOf(segment); step += 1)
    await input.press("ArrowRight");
}

const savedAttempt = (problemId) => ({
  problemId,
  payload: {
    problemId,
    date: "2026-01-01T00:00:00Z",
    report: { decision: "HIRE" },
  },
});

/// A graded report whose plan files `weaknesses`, most important first, under
/// one `phase`. `assessed` adds the phase scores, whose weakness tags are what
/// the progress panel reads; without it the report is one no rubric scored.
const focusedAttempt = (
  problemId,
  { phase = "Test", weaknesses = ["Test boundaries"], assessed = false } = {},
) => ({
  problemId,
  payload: {
    problemId,
    date: "2026-01-01T00:00:00Z",
    report: {
      codingScore: 60,
      communicationScore: 60,
      decision: "NO_HIRE",
      summary: "Grounded assessment.",
      codingFeedback: { strengths: [], improvements: weaknesses },
      communicationFeedback: { strengths: [], improvements: [] },
      improvementPlan: weaknesses.map((weakness) => ({
        phase,
        weakness,
        impact: "high",
        frequency: 1,
        drill: "Build a test table",
        durationMin: 10,
        successCriterion: "Predict each output",
        selfReview: ["Name a boundary"],
      })),
      ...(assessed && {
        frameworkAssessment: {
          rubricVersion: 1,
          phases: frameworkPhases.map((row) => ({
            phase: row,
            score: row === phase ? 50 : null,
            weaknessTags: row === phase ? weaknesses : [],
          })),
        },
      }),
    },
  },
});

/// Ids from the real bank, so these break if the bank stops carrying them
/// rather than testing against problems that do not exist.
// Cards and new history are keyed by page name; `legacy` history below still
// carries the published ids an earlier build saved.
const EASY = ["two-sum", "valid-parentheses"].map(pageOf);
const MEDIUM = ["jump-game", "gas-station"].map(pageOf);
const HARD = ["candy", "trapping-rain-water"].map(pageOf);
// A title that overflowed even at 375px; the layout tests budget for it.
const LONG_TITLE = pageOf(
  "find-first-and-last-position-of-element-in-sorted-array",
);

/// Runs in the page: each history request waits in `pendingHistory` until the
/// test calls it with the reports to answer.
function queueHistory() {
  const fetch = window.fetch.bind(window);
  window.pendingHistory = [];
  window.fetch = (url, ...args) =>
    url === "/api/reports"
      ? new Promise((resolve) =>
          window.pendingHistory.push((reports) =>
            resolve(new Response(JSON.stringify({ reports }))),
          ),
        )
      : fetch(url, ...args);
}

/// Opens the grounding panel and ticks the one requirement of a job
/// description, up to the consent.
async function tickRustRequirement(page) {
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
  await page.fill("#grounding-jd", "Must know Rust");
  await page
    .locator('#grounding-choices input[data-group="requirements"]')
    .first()
    .check();
}

/// The coding round alone, on the whiteboard, is what the lobby shows chosen.
async function assertWhiteboardCoding(page) {
  for (const button of [
    '[data-loop="coding_only"]',
    '[data-mode="whiteboard"]',
  ])
    assert.equal(
      await page.locator(button).getAttribute("aria-pressed"),
      "true",
      button,
    );
}

/// A saved report titled by its id, in `language`, from that day of January.
const namedAttempt = (id, language, day) => ({
  id,
  problemId: EASY[0],
  payload: {
    id,
    problemId: EASY[0],
    problemTitle: `Attempt ${id}`,
    language,
    date: `2026-01-0${day}T00:00:00Z`,
    report: { decision: "HIRE" },
  },
});

/// Confirms the deletion of every saved report and waits for its outcome.
async function deleteReports(page) {
  page.once("dialog", (dialog) => dialog.accept());
  await page.click("#delete-reports");
  await reaches(
    page,
    () => document.querySelector("#report-delete-status").textContent !== "",
  );
}

/// Holds the sign-in answer until the returned function is called.
function heldLogin() {
  let done;
  holdLogin = new Promise((resolve) => (done = resolve));
  return done;
}

/// A test with a page of its own, closed even when an assertion throws. The
/// bare `await page.close()` each of these used to end on was skipped by any
/// failure, leaving a Chromium page and its 150-card DOM alive for the rest of
/// the run.
function lobbyTest(name, body, options) {
  it(name, async (t) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    try {
      await body(page, t);
    } finally {
      await context.close();
    }
  });
}

// Saves the current choices from an open setups dialog and waits for the result.
async function saveSetup(page, name, status = `Saved ${name}.`) {
  await page.click("#save-session-preset");
  await page.fill("#session-preset-name", name);
  await page
    .locator("#session-preset-form")
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await page.locator("#session-preset-status").getByText(status).waitFor();
}

// Observe the request without replacing native scrolling. Capture state at the
// call so a scroll issued before the picker collapses cannot pass a check.
const recordSelectionScrolls = (recommendation) =>
  recommendation.evaluate((node) => {
    node.selectionScrolls = [];
    const scroll = node.scrollIntoView;
    node.scrollIntoView = function (options) {
      this.selectionScrolls.push({
        options,
        open: document.querySelector("details.problem-picker").open,
        note: this.textContent,
        summaryFocused:
          document.activeElement ===
          document.querySelector("details.problem-picker summary"),
      });
      return scroll.call(this, options);
    };
  });

const storedSetups = (page) =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("codetrial.sessionPresets")),
  );

function paginationControls(page) {
  return {
    size: page.getByLabel("Attempts per page", { exact: true }),
    previous: page.getByRole("button", {
      name: "Previous page",
      exact: true,
    }),
    next: page.getByRole("button", { name: "Next page", exact: true }),
    status: page.locator("#attempt-page-status"),
  };
}

const pagedEntries = (prefix, count, fields = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    problemId: EASY[0],
    problemTitle: `${prefix[0].toUpperCase()}${prefix.slice(1)} attempt ${index}`,
    date: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    language: "python",
    ...fields(index),
  }));

async function seedHistory(page, storage, entries) {
  if (storage === "account") {
    reports = entries.map((payload) => ({ id: payload.id, payload }));
    return;
  }
  session = { signedIn: false };
  await page.addInitScript((saved) => {
    localStorage.setItem("codetrial_review_history", JSON.stringify(saved));
  }, entries);
}

// Restore values without events, as browser form restoration does.
for (const source of ["device", "account"]) {
  for (const restoration of [
    { name: "before initialization", initial: true },
    { name: "before normal pageshow", persisted: false },
    { name: "after normal pageshow", persisted: false, after: true },
    { name: "before cached pageshow", persisted: true },
    { name: "after cached pageshow", persisted: true, after: true },
  ]) {
    lobbyTest(
      `date filters restored ${restoration.name} apply to ${source} history`,
      async (page) => {
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.addInitScript(() => {
          window.dateChanges = 0;
          document.addEventListener("change", (event) => {
            if (["progress-from", "progress-to"].includes(event.target.id))
              window.dateChanges++;
          });
        });
        await seedHistory(
          page,
          source,
          pagedEntries("restored", 24, () => ({
            report: { decision: "HIRE" },
          })),
        );
        if (restoration.initial) {
          await page.route("**/app.js", (route) =>
            route.fulfill({
              contentType: "text/javascript",
              body: `
document.querySelector("#progress-from").value = "2026-01-10";
document.querySelector("#progress-to").value = "2026-01-12";
${read("web/app.js")}
window.initialDateFilters = readProgressDates();
`,
            }),
          );
        }
        await lobby(page);
        if (restoration.initial) {
          // Read before pageshow can hide missing initialization or a callback
          // that tried to render before the caller's reader was assigned.
          assert.deepEqual(
            await page.evaluate(() => window.initialDateFilters),
            {
              from: Date.parse("2026-01-09T16:00:00Z"),
              to: Date.parse("2026-01-12T16:00:00Z"),
            },
          );
        } else {
          await page.waitForFunction(() =>
            document
              .querySelector("#progress-summary")
              .textContent.startsWith("24 of 24"),
          );
          const controls = paginationControls(page);
          await controls.next.click();
          assert.equal(await controls.status.textContent(), "Page 2 of 3");
          await page.evaluate(({ persisted, after }) => {
            const restore = () => {
              document.querySelector("#progress-from").value = "2026-01-10";
              document.querySelector("#progress-to").value = "2026-01-12";
            };
            if (!after) restore();
            window.dispatchEvent(
              new PageTransitionEvent("pageshow", { persisted }),
            );
            if (after) restore();
          }, restoration);
        }
        await page.waitForFunction(() =>
          document
            .querySelector("#progress-summary")
            .textContent.startsWith("3 of 24"),
        );
        const from = page.getByLabel("From", { exact: true });
        const to = page.getByLabel("To", { exact: true });
        const rows = page.locator("#attempt-history > li");
        const controls = paginationControls(page);
        assert.equal(await from.inputValue(), "2026-01-10");
        assert.equal(await to.inputValue(), "2026-01-12");
        assert.equal(await from.getAttribute("max"), "2026-01-12");
        assert.equal(await to.getAttribute("min"), "2026-01-10");
        assert.equal(await rows.count(), 3);
        assert.match(await rows.first().textContent(), /Restored attempt 11/);
        assert.match(await rows.last().textContent(), /Restored attempt 9/);
        assert.equal(await controls.status.textContent(), "Page 1 of 1");
        assert.match(
          await page.locator("#attempt-download-selected").textContent(),
          /3/,
        );
        assert.equal(await page.evaluate(() => window.dateChanges), 0);
        assert.deepEqual(errors, []);
      },
      { timezoneId: "Asia/Taipei", locale: "en-US" },
    );
  }
}

for (const change of ["manual edit", "pageshow"]) {
  lobbyTest(
    `date filters preserve account history errors after ${change}`,
    async (page) => {
      await seedHistory(
        page,
        "account",
        pagedEntries("recovered", 24, () => ({ report: { decision: "HIRE" } })),
      );
      failing.add("/api/reports");
      await lobby(page);
      const history = page.locator("#history");
      const summary = page.locator("#progress-summary");
      const from = page.getByLabel("From", { exact: true });
      const to = page.getByLabel("To", { exact: true });
      await page
        .getByText("Could not load saved account progress.", { exact: true })
        .waitFor();
      if (change === "manual edit") {
        await from.fill("2026-01-10");
        assert.equal(await history.isVisible(), true);
        assert.equal(
          await summary.textContent(),
          "Could not load saved account progress.",
        );
        await to.fill("2026-01-12");
      } else {
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              window.dispatchEvent(new PageTransitionEvent("pageshow"));
              document.querySelector("#progress-from").value = "2026-01-10";
              document.querySelector("#progress-to").value = "2026-01-12";
              setTimeout(resolve, 0);
            }),
        );
      }
      assert.equal(await from.getAttribute("max"), "2026-01-12");
      assert.equal(await to.getAttribute("min"), "2026-01-10");
      assert.equal(await history.isVisible(), true);
      assert.equal(
        await summary.textContent(),
        "Could not load saved account progress.",
      );
      assert.equal(await page.locator("#attempt-history > li").count(), 0);

      failing.delete("/api/reports");
      await restorePage(page);
      await page.waitForFunction(() =>
        document
          .querySelector("#progress-summary")
          .textContent.startsWith("3 of 24"),
      );
      assert.equal(await from.inputValue(), "2026-01-10");
      assert.equal(await to.inputValue(), "2026-01-12");
      const rows = page.locator("#attempt-history > li");
      assert.equal(await rows.count(), 3);
      assert.match(await rows.first().textContent(), /Recovered attempt 11/);
      assert.match(await rows.last().textContent(), /Recovered attempt 9/);
      assert.equal(
        await paginationControls(page).status.textContent(),
        "Page 1 of 1",
      );
    },
    { timezoneId: "Asia/Taipei", locale: "en-US" },
  );
}

lobbyTest(
  "date errors retain their text node across unchanged blur and pageshow",
  async (page) => {
    await seedHistory(
      page,
      "device",
      pagedEntries("announcements", 24, () => ({
        report: { decision: "HIRE" },
      })),
    );
    await lobby(page);
    const from = page.getByLabel("From", { exact: true });
    const to = page.getByLabel("To", { exact: true });
    const error = page.locator("#progress-date-error");
    await from.fill("2026-01-10");
    await to.fill("2026-01-09");
    assert.match(await error.textContent(), /To must be on or after From/);
    const message = await error.evaluateHandle((node) => node.firstChild);
    for (const input of [from, to, from, to]) {
      await tabPastDate(page, input);
      assert.equal(
        await message.evaluate(
          (node) =>
            node === document.querySelector("#progress-date-error").firstChild,
        ),
        true,
        "unchanged errors must not replace the live-region text node",
      );
    }
    await normalPageshow(page);
    assert.equal(
      await message.evaluate(
        (node) =>
          node === document.querySelector("#progress-date-error").firstChild,
      ),
      true,
    );
    await from.fill("2026-01-11");
    assert.match(await error.textContent(), /From must be on or before To/);
    await to.fill("2026-01-12");
    assert.equal(await error.textContent(), "");
    assert.equal(await from.getAttribute("aria-invalid"), "false");
    assert.equal(await to.getAttribute("aria-invalid"), "false");
  },
  { timezoneId: "Asia/Taipei", locale: "en-US" },
);

lobbyTest(
  "date pickers constrain each other and release bounds when cleared",
  async (page) => {
    await seedHistory(
      page,
      "device",
      pagedEntries("bounds", 24, () => ({ report: { decision: "HIRE" } })),
    );
    await lobby(page);
    const from = page.getByLabel("From", { exact: true });
    const to = page.getByLabel("To", { exact: true });
    const error = page.locator("#progress-date-error");
    assert.equal(await from.getAttribute("max"), null);
    assert.equal(await to.getAttribute("min"), null);
    assert.equal(await from.getAttribute("aria-describedby"), null);
    assert.equal(await to.getAttribute("aria-describedby"), null);
    await from.fill("2026-01-10");
    assert.equal(await to.getAttribute("min"), "2026-01-10");
    await to.fill("2026-01-12");
    assert.equal(await from.getAttribute("max"), "2026-01-12");
    const before = await page
      .locator("#attempt-history > li")
      .allTextContents();
    await from.fill("2026-01-13");
    assert.equal(
      await from.evaluate((node) => node.validity.rangeOverflow),
      true,
    );
    assert.equal(await from.getAttribute("aria-invalid"), "true");
    assert.match(await error.textContent(), /From must be on or before To/);
    await tabPastDate(page, to);
    assert.equal(await from.getAttribute("aria-invalid"), "true");
    assert.equal(await to.getAttribute("aria-invalid"), "false");
    assert.equal(
      await from.getAttribute("aria-describedby"),
      "progress-date-error",
    );
    assert.equal(await to.getAttribute("aria-describedby"), null);
    assert.match(await error.textContent(), /From must be on or before To/);
    assert.equal(await to.inputValue(), "2026-01-12");
    assert.deepEqual(
      await page.locator("#attempt-history > li").allTextContents(),
      before,
    );
    await from.fill("2026-01-12");
    assert.equal(await from.evaluate((node) => node.validity.valid), true);
    assert.equal(await to.evaluate((node) => node.validity.valid), true);
    assert.equal(await error.textContent(), "");
    assert.equal(await page.locator("#attempt-history > li").count(), 1);
    await to.fill("");
    assert.equal(await from.getAttribute("max"), null);
    assert.equal(await to.getAttribute("min"), "2026-01-12");
    await from.fill("");
    assert.equal(await to.getAttribute("min"), null);
    await to.fill("2026-01-10");
    assert.equal(await from.getAttribute("max"), "2026-01-10");
    await to.fill("");
    assert.equal(await from.getAttribute("max"), null);
    assert.equal(await to.getAttribute("min"), null);
  },
  { timezoneId: "Asia/Taipei" },
);

for (const source of ["device", "account"]) {
  lobbyTest(
    `date filters keep ${source} history, summaries and downloads in sync`,
    async (page) => {
      const entries = pagedEntries("dated", 24, (index) => ({
        date: new Date(Date.UTC(2026, 10, index + 1, 4)).toISOString(),
        language: index % 2 ? "python" : "javascript",
        difficulty: "Easy",
        durationMin: 45,
        report: { decision: "HIRE", topics: ["arrays"] },
      }));
      await seedHistory(page, source, entries);
      await lobby(page);
      const from = page.getByLabel("From", { exact: true });
      const to = page.getByLabel("To", { exact: true });
      const rows = page.locator("#attempt-history > li");
      const summary = page.locator("#progress-summary");
      const error = page.locator("#progress-date-error");
      const controls = paginationControls(page);
      await page.waitForFunction(() =>
        document
          .querySelector("#progress-summary")
          .textContent.startsWith("24 of 24"),
      );
      await controls.next.click();
      assert.equal(await controls.status.textContent(), "Page 2 of 3");
      await to.fill("2026-10-31");
      await from.fill("2026-11-01");
      assert.match(await error.textContent(), /From must be on or before To/);
      await to.fill("");
      await controls.next.click();
      assert.equal(await controls.status.textContent(), "Page 2 of 3");
      await to.fill("2026-10-31");
      assert.equal(await controls.status.textContent(), "Page 2 of 3");
      await to.fill("");
      assert.equal(await controls.status.textContent(), "Page 2 of 3");
      // Two remaining pages keep clamping from hiding a missing filter reset.
      await from.fill("2026-11-10");
      assert.match(await summary.textContent(), /^15 of 24/);
      assert.equal(await controls.status.textContent(), "Page 1 of 2");
      assert.equal(await rows.count(), 10);
      assert.match(await rows.first().textContent(), /Dated attempt 23/);
      await controls.next.click();
      assert.equal(await controls.status.textContent(), "Page 2 of 2");
      await to.fill("2026-11-23");
      assert.match(await summary.textContent(), /^14 of 24/);
      assert.equal(await controls.status.textContent(), "Page 1 of 2");
      assert.equal(await rows.count(), 10);
      assert.match(await rows.first().textContent(), /Dated attempt 22/);
      await to.fill("2026-11-12");
      await page.waitForFunction(() =>
        document
          .querySelector("#progress-summary")
          .textContent.startsWith("3 of 24"),
      );
      assert.equal(await rows.count(), 3);
      assert.match(await rows.first().textContent(), /Dated attempt 11/);
      assert.match(await rows.last().textContent(), /Dated attempt 9/);
      assert.match(await page.locator("#progress-topics").textContent(), /3/);
      assert.match(
        await page.locator("#attempt-download-selected").textContent(),
        /3/,
      );
      assert.equal(await controls.status.textContent(), "Page 1 of 1");

      const before = await rows.allTextContents();
      await to.fill("2026-11-09");
      assert.match(await error.textContent(), /To must be on or after From/);
      assert.match(await error.textContent(), /last valid date range/);
      await tabPastDate(page, from);
      assert.equal(await from.getAttribute("aria-invalid"), "false");
      assert.equal(await from.getAttribute("aria-describedby"), null);
      assert.match(await error.textContent(), /To must be on or after From/);
      assert.equal(await to.getAttribute("aria-invalid"), "true");
      assert.match(
        await to.getAttribute("aria-describedby"),
        /progress-date-error/,
      );
      assert.deepEqual(await rows.allTextContents(), before);
      assert.match(await summary.textContent(), /^3 of 24/);

      await to.fill("2026-11-12");
      assert.equal(await error.textContent(), "");
      assert.equal(await to.getAttribute("aria-invalid"), "false");
      assert.equal(await to.getAttribute("aria-describedby"), null);
      await page.selectOption("#progress-language", "python");
      assert.equal(await rows.count(), 2);
      assert.match(await summary.textContent(), /^2 of 24/);
      assert.match(
        await page.locator("#attempt-download-selected").textContent(),
        /2/,
      );
      await from.fill("");
      await to.fill("");
      assert.match(await summary.textContent(), /^12 of 24/);
      assert.equal(
        await page.locator("#progress-language").inputValue(),
        "python",
      );

      await from.fill("2026-11-10");
      await to.fill("2026-11-10");
      assert.equal(await rows.count(), 1);
      await page.selectOption("#progress-language", "javascript");
      assert.equal(await rows.count(), 0);
      assert.match(await summary.textContent(), /^No saved attempts match/);
      assert.equal(await error.textContent(), "");
      await from.fill("");
      assert.equal(await rows.count(), 5);
      await to.fill("");
      assert.match(await summary.textContent(), /^12 of 24/);
    },
    { timezoneId: "Asia/Taipei", locale: "en-US" },
  );
}

lobbyTest(
  "date fields mark both incomplete inputs and retain the applied range",
  async (page) => {
    await seedHistory(
      page,
      "device",
      pagedEntries("partial", 24, () => ({ report: { decision: "HIRE" } })),
    );
    await lobby(page);
    const from = page.getByLabel("From", { exact: true });
    const to = page.getByLabel("To", { exact: true });
    const error = page.locator("#progress-date-error");
    await from.fill("2026-01-01");
    await to.fill("2026-01-24");
    const controls = paginationControls(page);
    await controls.next.click();
    assert.equal(await controls.status.textContent(), "Page 2 of 3");
    const rows = page.locator("#attempt-history > li");
    const before = await rows.allTextContents();
    for (const input of [from, to]) {
      const id = await input.getAttribute("id");
      // Native bounds can make month/day segments uneditable.
      await focusDateSegment(input, "year");
      await input.press("Backspace");
      assert.deepEqual(
        await input.evaluate((node) => ({
          value: node.value,
          badInput: node.validity.badInput,
        })),
        { value: "", badInput: true },
        `${id}: clearing the year must create an incomplete native date`,
      );
      await tabPastDate(page, input);
      assert.deepEqual(
        await input.evaluate((node) => ({
          value: node.value,
          badInput: node.validity.badInput,
        })),
        { value: "", badInput: true },
        `${id}: leaving the field must retain the incomplete native date`,
      );
      assert.equal(await from.getAttribute("max"), "2026-01-24");
      assert.equal(await to.getAttribute("min"), "2026-01-01");
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      assert.equal(
        await input.getAttribute("aria-describedby"),
        "progress-date-error",
      );
    }
    for (const input of [from, to]) {
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      assert.equal(
        await input.getAttribute("aria-describedby"),
        "progress-date-error",
      );
    }
    assert.match(await error.textContent(), /Enter a complete date/);
    assert.match(await error.textContent(), /last valid date range/);
    assert.equal(await controls.status.textContent(), "Page 2 of 3");
    assert.deepEqual(await rows.allTextContents(), before);
    await from.fill("2026-01-01");
    assert.equal(await from.getAttribute("aria-invalid"), "false");
    assert.equal(await from.getAttribute("aria-describedby"), null);
    assert.equal(await to.getAttribute("aria-invalid"), "true");
    assert.equal(
      await to.getAttribute("aria-describedby"),
      "progress-date-error",
    );
    await to.fill("2026-01-24");
    assert.equal(await to.getAttribute("aria-invalid"), "false");
    assert.equal(await to.getAttribute("aria-describedby"), null);
    assert.equal(await error.textContent(), "");
    assert.equal(await controls.status.textContent(), "Page 2 of 3");
    assert.deepEqual(await rows.allTextContents(), before);
  },
  { timezoneId: "Asia/Taipei", locale: "en-US" },
);

lobbyTest(
  "empty date errors leave no grid gap and retain their live region",
  async (page) => {
    await seedHistory(
      page,
      "device",
      pagedEntries("spacing", 2, () => ({ report: { decision: "HIRE" } })),
    );
    await lobby(page);
    const from = page.getByLabel("From", { exact: true });
    const to = page.getByLabel("To", { exact: true });
    const error = page.locator("#progress-date-error");
    const liveRegion = await error.elementHandle();
    const checkEmpty = async () => {
      const layout = await error.evaluate((node) => {
        const grid = node.closest(".progress-filters");
        const height = grid.getBoundingClientRect().height;
        const position = node.style.position;
        node.style.position = "absolute";
        const withoutEmptyRow = grid.getBoundingClientRect().height;
        node.style.position = position;
        const style = getComputedStyle(node);
        return {
          height,
          withoutEmptyRow,
          text: node.textContent,
          live: node.getAttribute("aria-live"),
          display: style.display,
          visibility: style.visibility,
          hidden: node.hidden || node.getAttribute("aria-hidden") === "true",
        };
      });
      assert.ok(Math.abs(layout.height - layout.withoutEmptyRow) < 1);
      assert.equal(layout.text, "");
      assert.equal(layout.live, "polite");
      assert.notEqual(layout.display, "none");
      assert.equal(layout.visibility, "visible");
      assert.equal(layout.hidden, false);
    };
    await checkEmpty();
    await from.fill("2026-01-02");
    await to.fill("2026-01-01");
    assert.equal(await error.isVisible(), true);
    assert.match(await error.textContent(), /To must be on or after From/);
    assert.equal(await to.getAttribute("aria-invalid"), "true");
    assert.equal(
      await to.getAttribute("aria-describedby"),
      "progress-date-error",
    );
    assert.notEqual(
      await error.evaluate((node) => getComputedStyle(node).position),
      "absolute",
    );
    await to.fill("");
    await from.fill("");
    await checkEmpty();
    assert.equal(
      await liveRegion.evaluate(
        (node) => node === document.querySelector("#progress-date-error"),
      ),
      true,
    );
  },
  {
    viewport: { width: 320, height: 800 },
    timezoneId: "Asia/Taipei",
    locale: "en-US",
  },
);

lobbyTest(
  "date fields preserve focus and fit a narrow lobby",
  async (page) => {
    await seedHistory(
      page,
      "device",
      pagedEntries("keyboard", 4, () => ({ report: { decision: "HIRE" } })),
    );
    await lobby(page);
    const from = page.getByLabel("From", { exact: true });
    const to = page.getByLabel("To", { exact: true });
    await from.focus();
    assert.equal(await isFocused(from), true);
    await tabPastDate(page, from);
    assert.equal(
      await page.evaluate(
        () => document.activeElement?.closest("#history") !== null,
      ),
      true,
    );
    await to.focus();
    assert.equal(await isFocused(to), true);
    const rows = page.locator("#attempt-history > li");
    const laterReport = rows.filter({ hasText: "Keyboard attempt 3" });
    await to.fill("2026-01-02");
    assert.equal(await rows.count(), 2);
    assert.equal(await laterReport.count(), 0);
    await focusDateSegment(to, "day");
    await to.press("ArrowUp");
    await tabPastDate(page, to);
    assert.equal(await to.inputValue(), "2026-01-03");
    assert.equal(await rows.count(), 3);
    assert.equal(await laterReport.count(), 0);
    await to.focus();
    await to.press("Backspace");
    await tabPastDate(page, to);
    assert.match(
      await page.locator("#progress-date-error").textContent(),
      /complete date/,
    );
    await firstDateSegment(to);
    for (let segment = 0; segment < dateSegments.length; segment += 1) {
      await to.press("Delete");
      if (segment < dateSegments.length - 1) await to.press("ArrowRight");
    }
    assert.equal(await to.evaluate((node) => node.validity.badInput), false);
    await tabPastDate(page, to);
    assert.equal(await to.inputValue(), "");
    assert.equal(await page.locator("#progress-date-error").textContent(), "");
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /^4 of 4/,
    );
    assert.equal(await rows.count(), 4);
    assert.equal(await laterReport.count(), 1);
    const layout = await page.evaluate(() => {
      const fields = [
        ...document.querySelectorAll('.progress-filters input[type="date"]'),
      ];
      return fields.map((field) => {
        const box = field.getBoundingClientRect();
        return {
          labeled: field.labels.length === 1,
          fits: box.left >= 0 && box.right <= innerWidth,
          height: box.height,
        };
      });
    });
    for (const field of layout) {
      assert.equal(field.labeled, true);
      assert.equal(field.fits, true);
      assert.ok(field.height >= 44);
    }
  },
  {
    viewport: { width: 320, height: 800 },
    timezoneId: "Asia/Taipei",
    locale: "en-US",
  },
);

// Wait for the synchronization task, not a guessed network delay.
const normalPageshow = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        window.dispatchEvent(new PageTransitionEvent("pageshow"));
        setTimeout(resolve, 0);
      }),
  );

lobbyTest(
  "restored Strict waits for the initial session and reports despite deferred synchronization",
  async (page) => {
    let releaseSession;
    holdSession = new Promise((resolve) => (releaseSession = resolve));
    const releaseReports = holdHistory();
    await page.route("**/app.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `document.querySelector("#selection-mode").value = "strict";
${read("web/app.js")}`,
      }),
    );
    try {
      const sessionRequest = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/session",
      );
      await page.goto(`${base}/`, { waitUntil: "load" });
      await sessionRequest;

      for (const pending of ["session", "reports"]) {
        await normalPageshow(page);
        assert.equal(
          await page.isDisabled("#start"),
          true,
          `Strict was enabled while the initial ${pending} request was pending`,
        );
        // Dispatch directly to cover the entry guard as well as the disabled
        // button: DOM dispatch does not enforce a button's disabled attribute.
        const afterClick = await page.evaluate(() => {
          document
            .querySelector("#start")
            .dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return {
            startDisabled: document.querySelector("#start").disabled,
            selectionDisabled:
              document.querySelector("#selection-mode").disabled,
          };
        });
        assert.deepEqual(afterClick, {
          startDisabled: true,
          selectionDisabled: false,
        });
        if (pending === "session") {
          const reportsRequest = page.waitForRequest(
            (request) => new URL(request.url()).pathname === "/api/reports",
          );
          releaseSession();
          await reportsRequest;
        }
      }

      releaseReports();
      await awaitReady(page);
      assert.equal(await page.isDisabled("#start"), false);
      await page.click("#start");
      await page.waitForURL(/\/interview/);
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("selection"), "strict");
      assert.deepEqual(params.getAll("difficulty"), ["Medium"]);
      assert.equal(params.has("problem"), false);
    } finally {
      releaseSession();
      releaseReports();
    }
  },
);

// Restore the DOM value directly: browser form restoration emits no change.
for (const restoration of [
  { name: "before initialization", initial: true },
  { name: "before normal pageshow", persisted: false },
  { name: "after normal pageshow", persisted: false, after: true },
  { name: "before cached pageshow", persisted: true },
  { name: "after cached pageshow", persisted: true, after: true },
]) {
  lobbyTest(
    `a Strict selection restored ${restoration.name} keeps its view and Start URL`,
    async (page) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        window.selectionChanges = 0;
        document.addEventListener("change", (event) => {
          if (event.target.id === "selection-mode") window.selectionChanges++;
        });
      });
      if (restoration.initial) {
        await page.route("**/app.js", (route) =>
          route.fulfill({
            contentType: "text/javascript",
            // Set the restored value before the module runs, then observe its
            // view before pageshow can mask a missing initialization call.
            body: `
document.querySelector("#selection-mode").value = "strict";
${read("web/app.js")}
window.initialSelectionView = [
  document.querySelector(".random-picker").hidden,
  document.querySelector(".problem-picker").hidden,
  document.querySelector("#selection-note").hidden,
];
`,
          }),
        );
      }
      await lobby(page);
      if (restoration.initial) {
        assert.deepEqual(
          await page.evaluate(() => window.initialSelectionView),
          [true, true, false],
        );
      } else {
        await page.evaluate(({ persisted, after }) => {
          const select = document.querySelector("#selection-mode");
          if (!after) select.value = "strict";
          window.dispatchEvent(
            new PageTransitionEvent("pageshow", { persisted }),
          );
          if (after) select.value = "strict";
        }, restoration);
      }
      await page.waitForFunction(
        () => document.querySelector(".problem-picker").hidden,
      );
      assert.equal(
        await page.locator("#selection-mode").inputValue(),
        "strict",
      );
      assert.equal(await page.locator(".random-picker").isVisible(), false);
      assert.equal(await page.locator(".problem-picker").isVisible(), false);
      assert.equal(await page.locator("#selection-note").isVisible(), true);
      assert.equal(await page.locator(".difficulty-row").isVisible(), true);
      assert.equal(await page.evaluate(() => window.selectionChanges), 0);
      await awaitReady(page);
      await page.locator("#start").click();
      await page.waitForURL(/\/interview/);
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("selection"), "strict");
      assert.deepEqual(params.getAll("difficulty"), ["Medium"]);
      assert.equal(params.has("problem"), false);
      assert.deepEqual(errors, []);
    },
  );
}

lobbyTest(
  "Start reads a silently restored Strict selection before building its URL",
  async (page) => {
    await lobby(page);
    // Restoring and clicking in one task also covers a pageshow sync that
    // has been scheduled but has not run yet.
    const view = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow"));
      document.querySelector("#selection-mode").value = "strict";
      document.querySelector("#start").click();
      return [
        document.querySelector(".random-picker").hidden,
        document.querySelector(".problem-picker").hidden,
        document.querySelector("#selection-note").hidden,
      ];
    });
    assert.deepEqual(view, [true, true, false]);
    await page.waitForURL(/\/interview/);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("selection"), "strict");
    assert.deepEqual(params.getAll("difficulty"), ["Medium"]);
    assert.equal(params.has("problem"), false);
  },
);

for (const guestModeAvailable of [false, true]) {
  lobbyTest(
    `Strict requires lobby sign-in when guest admission is ${guestModeAvailable ? "enabled" : "disabled"}`,
    async (page) => {
      session = { signedIn: false, loginRequired: true, guestModeAvailable };
      let logins = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/login") logins++;
      });
      await lobby(page);
      // Restore the form silently, as Firefox may do after initialization.
      await page.evaluate(() => {
        document.querySelector("#selection-mode").value = "strict";
      });
      await normalPageshow(page);
      assert.equal(await page.isDisabled("#start"), true);
      assert.match(
        await page.locator("#selection-note").textContent(),
        /Sign in/,
      );
      assert.equal(await page.locator("#github-login").isVisible(), true);
      assert.equal(await page.locator("#login-link").isVisible(), true);
      await page.evaluate(() => {
        document.querySelector("#start").dispatchEvent(new MouseEvent("click"));
      });
      await normalPageshow(page);
      assert.equal(new URL(page.url()).pathname, "/");
      assert.equal(logins, 0);
      assert.equal(await page.isDisabled("#selection-mode"), false);

      await page.fill("#github-login", "candidate");
      await page.click("#login-link");
      await awaitReady(page);
      assert.match((await snapshot(page)).account, /Signed in as candidate/);
      assert.equal(logins, 1);
      await page.click("#start");
      await page.waitForURL("**/interview?**");
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("selection"), "strict");
      assert.equal(params.has("problem"), false);
      assert.equal(params.has("language"), false);
    },
  );
}

lobbyTest(
  "Guest Practice still starts without signing in after visiting Strict",
  async (page) => {
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: true,
    };
    let logins = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/login") logins++;
    });
    await lobby(page);
    const picked = (await snapshot(page)).card;
    await page.selectOption("#selection-mode", "strict");
    assert.equal(await page.isDisabled("#start"), true);
    await page.selectOption("#selection-mode", "practice");
    assert.equal(await page.isDisabled("#start"), false);
    await page.click("#start");
    await page.waitForURL("**/interview?**");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("problem"), picked);
    assert.equal(params.has("selection"), false);
    assert.equal(logins, 0);
  },
);

// Where site data is blocked, reading the `sessionStorage` global throws. Start
// named the global in the arguments of its storage helpers, so the throw came
// before any helper could answer it, and the candidate was left on the lobby.
const blockSessionStorage = (page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });

lobbyTest("Practice starts when session storage is blocked", async (page) => {
  await blockSessionStorage(page);
  const picked = (await lobby(page)).card;
  await page.click("#start");
  await page.waitForURL("**/interview?**");
  assert.equal(new URL(page.url()).searchParams.get("problem"), picked);
});

// Unlike grounding, a ticked focus does not stop Start: `storeSharedFocus` holds
// an unshared focus to be the safe outcome, and a refusal would land in the
// collapsed section, leaving a Start that looks dead. The address bar must not
// become the way round, since anyone can craft a link carrying that text.
lobbyTest(
  "Practice starts without a shared focus when session storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    reports = [focusedAttempt(EASY[0])];
    const state = await lobby(page);
    assert.match(state.focus, /Test boundaries/);
    await page.locator("#carry-forward > summary").click();
    await page.check("#practice-focus-share-input");
    await page.click("#start");
    await page.waitForURL("**/interview?**");
    assert.equal(new URL(page.url()).searchParams.get("problem"), state.card);
    assert.doesNotMatch(
      decodeURIComponent(page.url()).replaceAll("+", " "),
      /Test boundaries/,
    );
  },
);

// The packet can only reach the interview page through the tab's storage, so
// starting without it would drop what the candidate chose. Clearing is the way
// out the message offers, and it has to work with storage still blocked.
lobbyTest(
  "Practice with grounding offers clearing it when session storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    await lobby(page);
    await tickRustRequirement(page);
    await page.check("#grounding-consent");
    await page.locator(".advanced-settings > summary").click();
    await page.click("#start");
    await page.waitForFunction(
      () => document.querySelector("#grounding-error").textContent !== "",
    );
    assert.match(
      await page.locator("#grounding-error").textContent(),
      /Clear grounding to start normally/,
    );
    assert.equal(await page.locator("#grounding-error").isVisible(), true);
    assert.equal(await isFocused(page.locator("#grounding-error")), true);
    assert.equal(new URL(page.url()).pathname, "/");
    await page.click("#grounding-clear");
    await page.click("#start");
    await page.waitForURL("**/interview?**");
  },
);

// Where the block also refuses the session cookie, a recorded username would
// reach the interview signed out and come straight back with its choices reset.
// Phone-sized so account recovery must remain visible on a narrow viewport.
lobbyTest(
  "Start asks for site data before signing in when session storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    let logins = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/login") logins++;
    });
    await lobby(page);
    await page.fill("#github-login", "candidate");
    await tickRustRequirement(page);
    await page.click("#start");
    assert.match(
      await page.locator("#grounding-error").textContent(),
      /Agree to send/,
    );
    await page.check("#grounding-consent");
    await page.click("#start");
    await reaches(page, () =>
      document
        .querySelector("#account-status")
        .textContent.includes("Signing in needs site data"),
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /Signing in needs site data/,
    );
    // Focus moves to the field, so a screen reader announces the field rather
    // than the polite status update: the reason has to be its description.
    assert.match(
      await page.evaluate(() => {
        const ids = document.activeElement.getAttribute("aria-describedby");
        return `${document.activeElement.id}: ${(ids ?? "")
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ")}`;
      }),
      /^github-login: Signing in needs site data/,
    );
    // The refusal the candidate just answered does not stay beside the reason.
    assert.equal(await page.locator("#grounding-error").textContent(), "");
    await waitInViewport(page, "#account-status");
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(logins, 0);
    assert.equal(await page.isDisabled("#start"), false);
  },
  { viewport: { width: 375, height: 700 } },
);

// The reason belongs on the lobby as soon as the session asks for sign-in, not
// after a press: asking for a username and then refusing it reads as a broken
// form. Enter in the field still signs in exactly as Use GitHub does, for a
// block on storage alone, where the cookie still holds.
lobbyTest(
  "the lobby says sign-in needs site data before Start when storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    let logins = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/login") logins++;
    });
    await lobby(page);
    await reaches(page, () =>
      document
        .querySelector("#account-status")
        .textContent.startsWith("Signing in needs site data"),
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /^Signing in needs site data/,
    );
    assert.equal(await page.isVisible("#github-login"), true);
    assert.equal(await page.isVisible("#login-link"), true);

    // Held, so the login Enter starts is still open at the checks below: the
    // Use GitHub handler disables its button before its first await, within the
    // keypress itself, and it stays disabled while the POST waits. The request
    // wait is armed before the press, so it cannot miss an early request, and
    // settles into a value, so a failed check reports itself rather than this
    // wait's rejection when the page closes.
    let releaseLogin;
    holdLogin = new Promise((resolve) => (releaseLogin = resolve));
    const login = page
      .waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/login",
      )
      .catch((error) => error);
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    assert.equal(await page.isDisabled("#login-link"), true);
    const request = await login;
    assert.ok(!(request instanceof Error), String(request));
    assert.equal(request.method(), "POST");
    assert.equal(logins, 1);
    holdLogin = null;
    releaseLogin();

    await reaches(page, () =>
      document
        .querySelector("#account-status")
        .textContent.startsWith("Signed in as candidate"),
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /^Signed in as candidate/,
    );
    assert.equal(logins, 1);
  },
);

// Until the session answers, the guard above cannot tell a server that requires
// sign-in from one that admits guests, so Start waits rather than guessing.
lobbyTest(
  "Start waits for the session when session storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    let releaseSession;
    holdSession = new Promise((resolve) => (releaseSession = resolve));
    try {
      const sessionRequest = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/session",
      );
      await page.goto(`${base}/`, { waitUntil: "load" });
      await sessionRequest;
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${MEDIUM[0]}"]`);
      assert.equal(await page.isDisabled("#start"), true);
      await page.evaluate(() => {
        document.querySelector("#start").dispatchEvent(new MouseEvent("click"));
      });
      await normalPageshow(page);
      assert.equal(new URL(page.url()).pathname, "/");
    } finally {
      releaseSession();
    }
    await awaitReady(page);
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(
      (await page.locator("#start").textContent()).trim(),
      "Use GitHub to start",
    );
    assert.equal(await page.isDisabled("#start"), false);
  },
);

// A failed check cannot be waved through here as it is where storage works: a
// server that requires sign-in would send the candidate straight back.
lobbyTest(
  "Start offers the account retry when the check fails and storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    failing.add("/api/session");
    await lobby(page);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Could not check your account. Retry the account check.",
    );
    // Nobody signed in, so there is nothing to sign out of.
    assert.equal(await page.locator("#logout").isHidden(), true);
    assert.equal(await page.isDisabled("#start"), true);
    await page.evaluate(() => {
      document.querySelector("#start").dispatchEvent(new MouseEvent("click"));
    });
    await normalPageshow(page);
    assert.equal(new URL(page.url()).pathname, "/");

    failing.delete("/api/session");
    await page.click("#login-link");
    await awaitReady(page);
    assert.equal(
      (await page.locator("#start").textContent()).trim(),
      "Use GitHub to start",
    );
    assert.equal(await page.isDisabled("#start"), false);
  },
);

// No login lies behind this retry, so its answer must not read as a failed one.
lobbyTest(
  "a retry on a guest server does not ask for a sign-in that never happened",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: true,
    };
    let logins = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/login") logins++;
    });
    failing.add("/api/session");
    await lobby(page);
    failing.delete("/api/session");
    await page.click("#login-link");
    await awaitReady(page);
    assert.doesNotMatch(
      await page.locator("#account-status").textContent(),
      /Try signing in again/,
    );
    assert.equal(logins, 0);
    assert.equal(await page.isDisabled("#start"), false);
  },
);

// The answer that matters most: a retry that finds the candidate signed in has
// to clear the failed check, or Start and every delete stay down for good.
lobbyTest(
  "a signed-in answer to the retry releases Start when storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    failing.add("/api/session");
    await lobby(page);
    assert.equal(await page.isDisabled("#start"), true);
    failing.delete("/api/session");
    await page.click("#login-link");
    await awaitReady(page);
    assert.equal(await page.isDisabled("#start"), false);
    assert.match(
      await page.locator("#account-status").textContent(),
      /Signed in as candidate/,
    );
  },
);

// Coming back from a Start that left: the retry state must not keep showing the
// label of a start that is no longer on its way.
lobbyTest(
  "a restored lobby drops Starting when the check fails and storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = { signedIn: false, loginRequired: false };
    await lobby(page);
    // Put there rather than pressed: a navigation held open stalls every later
    // step of the test, and only what the restore does with the label is at stake.
    await page.evaluate(() => {
      document.querySelector("#start").textContent = "Starting...";
    });
    failing.add("/api/session");
    await restore(page);
    assert.equal(
      await reaches(page, () =>
        document
          .querySelector("#account-status")
          .textContent.includes("Could not check your account"),
      ),
      true,
    );
    assert.equal(
      (await page.locator("#start").textContent()).trim(),
      "Start interview",
    );
  },
);

// A login the server accepted stays known as recorded: only the account check
// after it failed, and the candidate should not be told the sign-in is in doubt.
lobbyTest(
  "a recorded login stays recorded when the check fails and storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    await page.route("**/api/login", (route) => {
      failing.add("/api/session");
      return route.fulfill({ json: { ok: true } });
    });
    await lobby(page);
    await page.fill("#github-login", "candidate");
    await page.click("#login-link");
    await reaches(page, () =>
      document
        .querySelector("#account-status")
        .textContent.includes("account could not be refreshed"),
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /GitHub username recorded, but the account could not be refreshed/,
    );
  },
);

// The hold is for blocked storage alone: elsewhere Practice may still start on
// a manual pick before the account answers.
lobbyTest(
  "Start does not wait for the session when storage works",
  async (page) => {
    session = {
      signedIn: false,
      loginRequired: true,
      guestModeAvailable: false,
    };
    let releaseSession;
    holdSession = new Promise((resolve) => (releaseSession = resolve));
    try {
      const sessionRequest = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/session",
      );
      await page.goto(`${base}/`, { waitUntil: "load" });
      await sessionRequest;
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${MEDIUM[0]}"]`);
      assert.equal(await page.isDisabled("#start"), false);
    } finally {
      releaseSession();
    }
  },
);

// A signed-out answer is an answer: where guests are admitted, blocked storage
// is no reason to offer a retry, and Start goes on to the interview.
lobbyTest(
  "a guest starts when the session answers and storage is blocked",
  async (page) => {
    await blockSessionStorage(page);
    session = { signedIn: false, loginRequired: false };
    await lobby(page);
    assert.equal(await page.isDisabled("#start"), false);
    await page.click("#start");
    await page.waitForURL("**/interview?**");
  },
);

lobbyTest(
  "coding only clears snippets that could not be stored",
  async (page) => {
    await blockSessionStorage(page);
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.fill("#grounding-jd", "Must know Rust");
    await page.locator("#grounding-choices input").check();
    await page.check("#grounding-consent");
    await page.click("#start");
    const error = page.locator("#grounding-error");
    await error.filter({ hasText: "could not be stored" }).waitFor();
    await page.click('[data-loop="coding_only"]');
    assert.equal(await error.textContent(), "");
    await page.click("#start");
    await page.waitForURL("**/interview?**");
  },
);

// Strict cannot run without the tab's storage, so it stays on the lobby. What is
// pinned is that the reason is the one selection.js wrote for the candidate, not
// the browser's own exception text.
lobbyTest("Strict names session storage when it is blocked", async (page) => {
  await blockSessionStorage(page);
  await lobby(page);
  await page.selectOption("#selection-mode", "strict");
  await page.click("#start");
  await page.waitForFunction(
    () => document.querySelector("#grounding-error").textContent !== "",
  );
  const error = page.locator("#grounding-error");
  assert.match(
    await error.textContent(),
    /Strict Interview needs session storage/,
  );
  // Coding only clears a refused snippet, and this is not one.
  await page.click('[data-loop="coding_only"]');
  assert.match(
    await error.textContent(),
    /Strict Interview needs session storage/,
  );
  assert.equal(new URL(page.url()).pathname, "/");
  assert.equal(await page.isDisabled("#start"), false);
});

lobbyTest(
  "editor options default to all five features enabled",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    const group = page.getByRole("group", { name: "Editor options" });
    assert.equal(await group.getByRole("checkbox").count(), 5);
    for (const label of [
      "Syntax highlighting",
      "Code execution",
      "Auto indentation",
      "Bracket auto-close",
      "Monospace font",
    ])
      assert.equal(
        await group
          .getByRole("checkbox", { name: label, exact: true })
          .isChecked(),
        true,
        label,
      );
    const difficulty = await page
      .getByRole("group", { name: "Difficulty", exact: true })
      .boundingBox();
    const options = await group.boundingBox();
    assert.ok(options.y >= difficulty.y + difficulty.height);
    await page.setViewportSize({ width: 375, height: 800 });
    for (const label of await group.locator("label").all()) {
      const bounds = await label.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
    }
  },
);

lobbyTest(
  "whiteboard disables editor options without losing editor preferences",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    const group = page.getByRole("group", { name: "Editor options" });
    const highlight = group.getByRole("checkbox", {
      name: "Syntax highlighting",
      exact: true,
    });
    await highlight.uncheck();
    await page.locator('[data-mode="whiteboard"]').click();
    for (const input of await group.getByRole("checkbox").all())
      assert.equal(await input.isDisabled(), true);
    assert.equal(await highlight.isChecked(), false);
    await page.locator('[data-mode="coding"]').click();
    for (const input of await group.getByRole("checkbox").all())
      assert.equal(await input.isDisabled(), false);
    assert.equal(await highlight.isChecked(), false);
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    assert.equal(await highlight.isChecked(), false);
    assert.equal(await highlight.isDisabled(), false);
  },
);

lobbyTest(
  "editor options survive reloads and travel with the selected problem",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page
      .getByRole("checkbox", { name: "Syntax highlighting", exact: true })
      .uncheck();
    await page
      .getByRole("checkbox", { name: "Bracket auto-close", exact: true })
      .uncheck();
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    assert.equal(
      await page
        .getByRole("checkbox", { name: "Syntax highlighting", exact: true })
        .isChecked(),
      false,
    );
    assert.equal(
      await page
        .getByRole("checkbox", { name: "Bracket auto-close", exact: true })
        .isChecked(),
      false,
    );
    assert.equal(
      await page
        .getByRole("checkbox", { name: "Code execution", exact: true })
        .isChecked(),
      true,
    );
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("editorHighlight"), "0");
    assert.equal(params.get("editorAutoClose"), "0");
    for (const name of [
      "editorExecution",
      "editorAutoIndent",
      "editorMonospace",
    ])
      assert.equal(params.get(name), null, name);
    assert.ok(params.get("problem"));
  },
);

lobbyTest(
  "the indentation choice survives reloads and travels with the problem",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    const indent = page.getByRole("combobox", { name: "Indentation" });
    assert.equal(await indent.inputValue(), "4");
    await indent.selectOption("2");
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    assert.equal(await indent.inputValue(), "2");
    await page.locator('[data-mode="whiteboard"]').click();
    assert.equal(await indent.isDisabled(), true);
    await page.locator('[data-mode="coding"]').click();
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("editorIndent"), "2");
  },
);

lobbyTest(
  "editor options are captured before the start waits for login",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page
      .getByRole("checkbox", { name: "Code execution", exact: true })
      .uncheck();
    let finishLogin;
    holdLogin = new Promise((resolve) => (finishLogin = resolve));
    try {
      await page.fill("#github-login", "candidate");
      const request = page.waitForRequest(
        (request) => new URL(request.url()).pathname === "/api/login",
      );
      await page.click("#start");
      await request;
      await page
        .getByRole("checkbox", { name: "Code execution", exact: true })
        .check();
      await page
        .getByRole("checkbox", { name: "Monospace font", exact: true })
        .uncheck();
      finishLogin();
      await page.waitForURL(/\/interview/);
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("editorExecution"), "0");
      assert.equal(params.get("editorMonospace"), null);
    } finally {
      finishLogin();
    }
  },
);

/// A lobby whose two fetches are still in flight, and the release that lets
/// them land. Everything between is the pre-history state.
async function heldLobby(page) {
  const release = holdHistory();
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await reaches(
    page,
    () =>
      document.querySelector("#account-status").textContent !==
      "Checking account...",
  );
  return release;
}

/// The lobby has chosen: `settle` is what enables the button, so this is the
/// one condition that means every derived thing on the page is in place.
const awaitReady = (page) =>
  reaches(page, () => !document.querySelector("#start").disabled);

const restore = (page) => restorePage(page);

async function checkPendingSessionRestore(page, check) {
  let release;
  holdSession = new Promise((resolve) => (release = resolve));
  try {
    await Promise.all([
      page.waitForRequest(`${base}/api/session`),
      restore(page),
    ]);
    await check();
  } finally {
    release();
    holdSession = null;
  }
}

const problemPickerDialog = (page) =>
  page.getByRole("dialog", { name: "Choose a specific problem" });

async function toggleProblemPicker(page) {
  const dialog = problemPickerDialog(page);
  if (await dialog.isVisible()) {
    await page.mouse.click(2, 2);
    await dialog.waitFor({ state: "hidden" });
  } else {
    await page.click("details.problem-picker summary");
  }
}

async function openTopicFilter(page) {
  await toggleProblemPicker(page);
  await waitForEnabled(page, "#problem-topic");
}

const practiceInput = (page, id) =>
  page.locator(`[data-practice-problem="${id}"]`);

lobbyTest(
  "practice checkboxes preserve the current problem and remove the last saved item",
  async (page) => {
    await lobby(page);
    await openTopicFilter(page);
    const before = await snapshot(page);
    assert.equal(
      await problemPickerDialog(page).locator("#practice-list-count").count(),
      1,
    );
    const pick = page.getByRole("button", {
      name: "Pick from my list",
      exact: true,
      includeHidden: true,
    });
    assert.equal(await pick.isDisabled(), true);
    assert.equal(
      await page.locator("#practice-list-count").getAttribute("aria-live"),
      "polite",
    );
    assert.equal(
      await pick.evaluate((button) => getComputedStyle(button).cursor),
      "not-allowed",
    );
    assert.match(
      await page.locator("#practice-list-status").textContent(),
      /Check problems in the problem picker to add them\./,
    );
    const problemTitle = await page
      .locator(`[data-problem="${MEDIUM[0]}"] .problem-title`)
      .textContent();
    const checkbox = page.getByRole("checkbox", {
      name: `In my list: ${problemTitle}`,
      exact: true,
    });
    assert.equal(await checkbox.count(), 1);
    assert.equal(await checkbox.locator("xpath=ancestor::button").count(), 0);
    await checkbox.check();
    assert.deepEqual(await snapshot(page), before);
    assert.equal(await pick.isEnabled(), true);
    assert.equal(
      await pick.evaluate((button) => getComputedStyle(button).cursor),
      "pointer",
    );
    assert.equal(
      await page.locator("#practice-list-count").textContent(),
      "1 problem",
    );
    assert.match(
      await page.locator("#practice-list-status").textContent(),
      /^Draws use all checked problems, regardless of filters\./,
    );
    await checkbox.focus();
    await page.keyboard.press("Space");
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(
      await page.locator("#practice-list-count").textContent(),
      "0 problems",
    );
    assert.equal(
      await checkbox.evaluate((input) => document.activeElement === input),
      true,
    );
    assert.deepEqual(await snapshot(page), before);
    assert.equal(await pick.isDisabled(), true);
    assert.deepEqual(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)),
        PRACTICE_LIST_KEY,
      ),
      [],
    );
  },
);

lobbyTest(
  "practice list additions and removals survive a lobby reload",
  async (page) => {
    await lobby(page);
    await openTopicFilter(page);
    await practiceInput(page, MEDIUM[0]).check();
    await practiceInput(page, MEDIUM[1]).check();
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForEnabled(page, "#random-problem");
    assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), true);
    assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
    await openTopicFilter(page);
    await practiceInput(page, MEDIUM[0]).uncheck();
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForEnabled(page, "#random-problem");
    assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
    assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
    assert.deepEqual(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)),
        PRACTICE_LIST_KEY,
      ),
      [MEDIUM[1]],
    );
  },
);

lobbyTest(
  "a saved practice list can be drawn with the problem picker closed",
  async (page) => {
    await page.addInitScript(
      ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
      [PRACTICE_LIST_KEY, MEDIUM[0]],
    );
    await lobby(page);
    assert.equal(
      await page
        .locator("details.problem-picker")
        .evaluate((picker) => picker.open),
      false,
    );
    assert.equal(await page.locator("#practice-list-pick").isVisible(), true);
    assert.equal(await page.locator("#practice-list-status").isVisible(), true);
    await page.click("#practice-list-pick");
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await awaitReady(page);
    assert.equal(
      await page
        .locator("details.problem-picker")
        .evaluate((picker) => picker.open),
      false,
    );
    assert.equal(await page.locator("#practice-list-pick").isVisible(), true);
    for (const width of [320, 375, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(await page.locator("#practice-list-pick").isVisible(), true);
      assert.deepEqual(
        await page.evaluate(() => [
          document.documentElement.scrollWidth,
          document.documentElement.clientWidth,
        ]),
        [width, width],
      );
    }
  },
);

lobbyTest(
  "emptying a practice list in another tab preserves keyboard focus",
  async (page) => {
    const other = await page.context().newPage();
    try {
      await lobby(page);
      await openTopicFilter(page);
      await practiceInput(page, MEDIUM[0]).check();
      await toggleProblemPicker(page);
      await lobby(other);
      await openTopicFilter(other);
      await page.locator("#practice-list-pick").focus();
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "practice-list-pick",
      );
      await practiceInput(other, MEDIUM[0]).uncheck();
      await reaches(
        page,
        () => document.querySelector("#practice-list-pick").disabled,
      );
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "practice-list-status",
      );
      assert.equal(
        await page.locator("#practice-list-status").isVisible(),
        true,
      );
      assert.equal(
        await page.locator("#practice-list-count").textContent(),
        "0 problems",
      );
      assert.match(
        await page.locator("#practice-list-status").textContent(),
        /^Check problems in the problem picker to add them\./,
      );
      await page.keyboard.press("Tab");
      assert.equal(
        await page.evaluate(() => document.activeElement.tagName),
        "SUMMARY",
      );
    } finally {
      await other.close();
    }
  },
);

for (const filter of ["difficulty", "topic"]) {
  lobbyTest(
    `a practice draw follows explicit ${filter} changes without changing the saved list`,
    async (page) => {
      const id = filter === "difficulty" ? EASY[1] : MEDIUM[0];
      await page.addInitScript(
        ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
        [PRACTICE_LIST_KEY, id],
      );
      await lobby(page);
      await page.click('[data-duration="60"]');
      await page.click("#practice-list-pick");
      assert.equal((await snapshot(page)).card, id);
      await openTopicFilter(page);
      if (filter === "difficulty") await setLevel(page, "Easy", true);
      else await page.selectOption("#problem-topic", "Array");
      assert.equal((await snapshot(page)).card, id);
      if (filter === "difficulty") await setLevel(page, "Easy", false);
      else await page.selectOption("#problem-topic", "Stack");
      const filtered = await snapshot(page);
      assert.notEqual(filtered.card, id);
      assert.equal((await cardInfo(page, filtered.card)).level, "Medium");
      if (filter === "topic")
        assert.equal(TOPICS_BY_PAGE[filtered.card].includes("Stack"), true);
      assert.equal(await practiceInput(page, id).isHidden(), true);
      assert.equal(await practiceInput(page, id).isChecked(), true);
      assert.equal(filtered.duration, "60");
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        [id],
      );
      await toggleProblemPicker(page);
      await page.click("#practice-list-pick");
      const drawn = await snapshot(page);
      assert.equal(drawn.card, id);
      assert.deepEqual(drawn.levels, filtered.levels);
      assert.equal(drawn.duration, "60");
      assert.equal(
        await page.locator("#problem-topic").inputValue(),
        filter === "topic" ? "Stack" : "",
      );
    },
  );
}

lobbyTest("practice lists stay in sync across lobby tabs", async (page) => {
  const other = await page.context().newPage();
  try {
    await lobby(page);
    await lobby(other);
    await openTopicFilter(page);
    await openTopicFilter(other);
    const before = await snapshot(other);
    await practiceInput(page, MEDIUM[0]).check();
    await reaches(
      other,
      () =>
        document.querySelector("#practice-list-count").textContent ===
        "1 problem",
    );
    assert.equal(await practiceInput(other, MEDIUM[0]).isChecked(), true);
    assert.deepEqual(await snapshot(other), before);
    assert.equal(await other.locator("#practice-list-pick").isEnabled(), true);
    await practiceInput(other, MEDIUM[1]).check();
    await reaches(
      page,
      () =>
        document.querySelector("#practice-list-count").textContent ===
        "2 problems",
    );
    assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
    assert.deepEqual(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)),
        PRACTICE_LIST_KEY,
      ),
      MEDIUM,
    );
    await practiceInput(page, MEDIUM[0]).uncheck();
    await reaches(
      other,
      () =>
        document.querySelector("#practice-list-count").textContent ===
        "1 problem",
    );
    assert.equal(await practiceInput(other, MEDIUM[0]).isChecked(), false);
    await toggleProblemPicker(other);
    await other.click("#practice-list-pick");
    await openTopicFilter(other);
    assert.equal((await snapshot(other)).card, MEDIUM[1]);
    for (const clearAll of [false, true]) {
      await page.evaluate(
        ([key, clearAll]) => {
          if (clearAll) localStorage.clear();
          else localStorage.removeItem(key);
        },
        [PRACTICE_LIST_KEY, clearAll],
      );
      await reaches(
        other,
        () => document.querySelector("#practice-list-pick").disabled,
      );
      assert.equal(
        await other.locator("[data-practice-problem]:checked").count(),
        0,
      );
      if (!clearAll) await practiceInput(other, MEDIUM[1]).check();
    }
  } finally {
    await other.close();
  }
});

lobbyTest(
  "a practice edit merges stored changes before their notification arrives",
  async (page) => {
    await page.addInitScript(() => {
      window.addEventListener(
        "storage",
        (event) => event.stopImmediatePropagation(),
        true,
      );
    });
    const other = await page.context().newPage();
    try {
      await lobby(page);
      await lobby(other);
      await openTopicFilter(page);
      await openTopicFilter(other);
      await practiceInput(other, MEDIUM[0]).check();
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
      await practiceInput(page, MEDIUM[1]).check();
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), true);
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        MEDIUM,
      );
      await practiceInput(other, MEDIUM[0]).uncheck();
      await practiceInput(page, MEDIUM[1]).uncheck();
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        [],
      );
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
      await practiceInput(page, MEDIUM[0]).check();
      await other.evaluate(
        (key) => localStorage.removeItem(key),
        PRACTICE_LIST_KEY,
      );
      await practiceInput(page, MEDIUM[1]).check();
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        [MEDIUM[1]],
      );
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
    } finally {
      await other.close();
    }
  },
);

for (const change of ["replace", "empty", "remove", "clear"]) {
  lobbyTest(
    `a practice draw refreshes before a delayed storage notification (${change})`,
    async (page) => {
      await page.addInitScript(() => {
        window.addEventListener(
          "storage",
          (event) => event.stopImmediatePropagation(),
          true,
        );
      });
      const other = await page.context().newPage();
      try {
        await lobby(page);
        await openTopicFilter(page);
        await practiceInput(page, MEDIUM[0]).check();
        const before = await snapshot(page);
        await lobby(other);
        await other.evaluate(
          ([key, id, change]) => {
            if (change === "clear") localStorage.clear();
            else if (change === "remove") localStorage.removeItem(key);
            else
              localStorage.setItem(
                key,
                JSON.stringify(change === "replace" ? [id] : []),
              );
          },
          [PRACTICE_LIST_KEY, MEDIUM[1], change],
        );
        // The write is visible in storage, while this tab has no notification.
        assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), true);
        assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), false);
        assert.equal(
          await page.locator("#practice-list-pick").isEnabled(),
          true,
        );
        await toggleProblemPicker(page);
        await page.click("#practice-list-pick");
        if (change === "replace") {
          assert.equal((await snapshot(page)).card, MEDIUM[1]);
          assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
          assert.equal(
            await page.locator("#practice-list-count").textContent(),
            "1 problem",
          );
          assert.match(
            await page.locator("#practice-list-status").textContent(),
            /^Draws use all checked problems, regardless of filters\./,
          );
        } else {
          assert.deepEqual(await snapshot(page), before);
          assert.equal(
            await page.locator("#practice-list-pick").isDisabled(),
            true,
          );
          assert.equal(
            await page.locator("[data-practice-problem]:checked").count(),
            0,
          );
          assert.equal(
            await page.locator("#practice-list-count").textContent(),
            "0 problems",
          );
          assert.match(
            await page.locator("#practice-list-status").textContent(),
            /^Check problems in the problem picker to add them\./,
          );
          assert.equal(
            await page.evaluate(() => document.activeElement.id),
            "practice-list-status",
          );
        }
        assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
      } finally {
        await other.close();
      }
    },
  );
}

lobbyTest(
  "practice draws reveal only the selected exception without rewriting filters or duration",
  async (page) => {
    await page.addInitScript(
      ([key, ids]) => localStorage.setItem(key, JSON.stringify(ids)),
      [PRACTICE_LIST_KEY, [EASY[1], HARD[0]]],
    );
    await lobby(page);
    await page.click('[data-duration="60"]');
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");
    const before = await snapshot(page);
    await page.evaluate(() => {
      Math.random = () => 0;
    });
    await toggleProblemPicker(page);
    await page.click("#practice-list-pick");
    await openTopicFilter(page);
    const first = await snapshot(page);
    assert.equal(first.card, EASY[1]);
    assert.equal(first.pressed, EASY[1]);
    assert.deepEqual(first.levels, before.levels);
    assert.equal(first.duration, "60");
    assert.equal(await page.locator("#problem-topic").inputValue(), "Array");
    assert.match(first.note, /From my list:.*\(Easy\)/);
    assert.equal(await practiceInput(page, EASY[1]).isVisible(), true);
    assert.equal(await practiceInput(page, HARD[0]).isVisible(), false);
    await toggleProblemPicker(page);
    await page.click("#practice-list-pick");
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, HARD[0]);
    assert.equal(await practiceInput(page, EASY[1]).isVisible(), false);
    assert.equal(await practiceInput(page, HARD[0]).isVisible(), true);
    await restore(page);
    await waitForEnabled(page, "#practice-list-pick");
    assert.equal((await snapshot(page)).card, HARD[0]);
    assert.equal(await practiceInput(page, HARD[0]).isVisible(), true);
    await page.click(`[data-problem="${MEDIUM[0]}"]`);
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    await page.click("#random-problem");
    const general = await snapshot(page);
    assert.equal([EASY[1], HARD[0]].includes(general.card), false);
    assert.deepEqual(general.levels, before.levels);
    assert.equal(general.duration, "60");
  },
);

lobbyTest(
  "a sole saved problem can be redrawn and supplies its suggested duration",
  async (page) => {
    await page.addInitScript(
      ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
      [PRACTICE_LIST_KEY, EASY[0]],
    );
    await lobby(page);
    for (let draw = 0; draw < 2; draw++) {
      await page.click("#practice-list-pick");
      const picked = await snapshot(page);
      assert.equal(picked.card, EASY[0]);
      assert.equal(picked.duration, "30");
      assert.deepEqual(picked.levels, ["Medium"]);
    }
    await page.click("#start");
    await page.waitForURL("**/interview?*");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("problem"), EASY[0]);
    assert.equal(params.get("duration"), "30");
    assert.equal(
      [...params.keys()].some((key) => /practice|list/i.test(key)),
      false,
    );
  },
);

lobbyTest(
  "practice draws wait for history and account refreshes",
  async (page) => {
    await page.addInitScript(
      ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
      [PRACTICE_LIST_KEY, MEDIUM[0]],
    );
    let release = holdHistory();
    try {
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() =>
        document.querySelector("[data-problem]").hasAttribute("aria-pressed"),
      );
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      release();
      await waitForEnabled(page, "#practice-list-pick");
      release = holdHistory();
      await restore(page);
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      release();
      await waitForEnabled(page, "#practice-list-pick");
    } finally {
      release();
    }
  },
);

lobbyTest(
  "malformed and retired saved IDs do not enable a practice draw",
  async (page) => {
    for (const stored of ["{", "{}", '["retired",null,42]']) {
      await page.addInitScript(
        ([key, stored]) => localStorage.setItem(key, stored),
        [PRACTICE_LIST_KEY, stored],
      );
      await lobby(page);
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      assert.equal(
        await page.locator("[data-practice-problem]:checked").count(),
        0,
      );
    }
  },
);

for (const failure of ["throw", "ignore"]) {
  lobbyTest(
    `a practice list warns when writes ${failure} on its last removal before reload`,
    async (page) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        ([key, failure]) => {
          const setItem = Storage.prototype.setItem;
          window.failPracticeWrites = false;
          Storage.prototype.setItem = function (storedKey, value) {
            if (storedKey === key && window.failPracticeWrites) {
              if (failure === "throw") throw new Error("quota exceeded");
              return;
            }
            return setItem.call(this, storedKey, value);
          };
        },
        [PRACTICE_LIST_KEY, failure],
      );
      await lobby(page);
      await openTopicFilter(page);
      await practiceInput(page, MEDIUM[0]).check();
      await page.evaluate(() => {
        window.failPracticeWrites = true;
      });
      await practiceInput(page, MEDIUM[0]).uncheck();
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        [MEDIUM[0]],
      );
      assert.equal(
        await page.locator("#practice-list-count").textContent(),
        "0 problems",
      );
      assert.match(
        await page.locator("#practice-list-status").textContent(),
        /^Check problems in the problem picker to add them\..*Kept for this visit only/,
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      await awaitReady(page);
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), true);
      assert.equal(await page.locator("#practice-list-pick").isEnabled(), true);
      assert.equal(
        await page.locator("#practice-list-count").textContent(),
        "1 problem",
      );
      assert.match(
        await page.locator("#practice-list-status").textContent(),
        /^Draws use all checked problems, regardless of filters\..*Saved in this browser only/,
      );
      assert.deepEqual(errors, []);
    },
  );

  lobbyTest(
    `a practice list preserves unsaved changes when writes ${failure} but reads work`,
    async (page) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        ([key, id, failure]) => {
          localStorage.setItem(key, JSON.stringify([id]));
          const setItem = Storage.prototype.setItem;
          window.allowPracticeWrites = false;
          Storage.prototype.setItem = function (storedKey, value) {
            if (storedKey === key && !window.allowPracticeWrites) {
              if (failure === "throw") throw new Error("quota exceeded");
              return;
            }
            return setItem.call(this, storedKey, value);
          };
        },
        [PRACTICE_LIST_KEY, MEDIUM[0], failure],
      );
      await lobby(page);
      await openTopicFilter(page);
      await practiceInput(page, MEDIUM[1]).check();
      await practiceInput(page, MEDIUM[0]).uncheck();
      assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
      assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
      assert.equal(
        await page.locator("#practice-list-count").textContent(),
        "1 problem",
      );
      assert.match(
        await page.locator("#practice-list-status").textContent(),
        /^Draws use all checked problems, regardless of filters\..*Kept for this visit only/,
      );
      assert.deepEqual(
        await page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)),
          PRACTICE_LIST_KEY,
        ),
        [MEDIUM[0]],
      );
      await toggleProblemPicker(page);
      await page.click("#practice-list-pick");
      await openTopicFilter(page);
      assert.equal((await snapshot(page)).card, MEDIUM[1]);
      const other = await page.context().newPage();
      try {
        await lobby(other);
        await page.evaluate((key) => {
          window.practiceStorageChanged = false;
          window.addEventListener("storage", (event) => {
            if (event.key === key) window.practiceStorageChanged = true;
          });
        }, PRACTICE_LIST_KEY);
        await other.evaluate(
          (key) => localStorage.setItem(key, "[]"),
          PRACTICE_LIST_KEY,
        );
        await reaches(page, () => window.practiceStorageChanged);
        assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
        assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), false);
        assert.equal(
          await page.locator("#practice-list-pick").isEnabled(),
          true,
        );
        assert.match(
          await page.locator("#practice-list-status").textContent(),
          /Kept for this visit only/,
        );
        await page.evaluate(() => {
          window.allowPracticeWrites = true;
        });
        await practiceInput(page, MEDIUM[0]).check();
        assert.deepEqual(
          await page.evaluate(
            (key) => JSON.parse(localStorage.getItem(key)),
            PRACTICE_LIST_KEY,
          ),
          [MEDIUM[1], MEDIUM[0]],
        );
        assert.match(
          await page.locator("#practice-list-status").textContent(),
          /Saved in this browser only/,
        );
        await other.evaluate(
          (key) => localStorage.setItem(key, "[]"),
          PRACTICE_LIST_KEY,
        );
        await reaches(
          page,
          () => document.querySelector("#practice-list-pick").disabled,
        );
        assert.equal(
          await page.locator("[data-practice-problem]:checked").count(),
          0,
        );
        assert.deepEqual(errors, []);
      } finally {
        await other.close();
      }
    },
  );
}

for (const failure of ["access", "read"]) {
  lobbyTest(
    `a practice list reports unavailable storage on load after a failed ${failure}`,
    async (page) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        ([key, failure]) => {
          if (failure === "access") {
            Object.defineProperty(window, "localStorage", {
              get() {
                throw new Error("blocked");
              },
            });
          } else {
            const getItem = Storage.prototype.getItem;
            Storage.prototype.getItem = function (storedKey) {
              if (storedKey === key) throw new Error("blocked");
              return getItem.call(this, storedKey);
            };
          }
        },
        [PRACTICE_LIST_KEY, failure],
      );
      await lobby(page);
      assert.equal(
        await page.locator("#practice-list-count").textContent(),
        "0 problems",
      );
      assert.match(
        await page.locator("#practice-list-status").textContent(),
        /^Check problems in the problem picker to add them\..*Kept for this visit only/,
      );
      assert.equal(
        await page.locator("#practice-list-pick").isDisabled(),
        true,
      );
      assert.deepEqual(errors, []);
    },
  );
}

lobbyTest(
  "a practice list stays usable in memory when browser storage is blocked",
  async (page) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() =>
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("blocked");
        },
      }),
    );
    await lobby(page);
    await openTopicFilter(page);
    await practiceInput(page, MEDIUM[0]).check();
    await practiceInput(page, MEDIUM[1]).check();
    assert.equal(await practiceInput(page, MEDIUM[0]).isChecked(), true);
    assert.equal(await practiceInput(page, MEDIUM[1]).isChecked(), true);
    await practiceInput(page, MEDIUM[1]).uncheck();
    await toggleProblemPicker(page);
    await page.click("#practice-list-pick");
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    assert.match(
      await page.locator("#practice-list-status").textContent(),
      /Kept for this visit only/,
    );
    assert.deepEqual(errors, []);
  },
);

/// What the difficulty filter did to one card.
const cardInfo = (page, id) =>
  page.evaluate((problem) => {
    const card = document.querySelector(`[data-problem="${problem}"]`);
    return { level: card.dataset.difficulty, hidden: card.hidden };
  }, id);

/// Every font fits the viewport the test runs at, with each named node on it.
async function assertFitsOneScreen(page, shown) {
  // Exercise taller system-font metrics even on a developer's shorter font.
  // Only text with `line-height: normal` grows; load() rejects if no source
  // font is installed, so a runner without them fails instead of passing.
  await page.evaluate(async () => {
    const font = new FontFace(
      "TallMetrics",
      'local("Arial"), local("Liberation Sans"), local("DejaVu Sans")',
      {
        ascentOverride: "110%",
        descentOverride: "25%",
        lineGapOverride: "0%",
      },
    );
    document.fonts.add(await font.load());
  });
  await toggleProblemPicker(page);
  // A very long title, the same worst case the next test uses.
  await page.click(`[data-problem="${LONG_TITLE}"]`);
  assert.equal(
    await page.locator("details.problem-picker").evaluate((node) => node.open),
    false,
  );

  // Measured against the viewport this test actually runs at, not a number
  // beside it. The option was dropped once already when this became a
  // `lobbyTest`, leaving an 800 written here and a 720 on screen.
  const { width, height } = page.viewportSize();
  // The whole reason the picker collapsed. 150 cards made this about 7500.
  for (const font of ["", "Arial, sans-serif", "TallMetrics"]) {
    await page.evaluate((font) => {
      document.body.style.fontFamily = font;
    }, font);
    const layout = await page.evaluate((shown) => {
      const bounds = (selector) => {
        const { bottom, height } = document
          .querySelector(selector)
          .getBoundingClientRect();
        return { bottom, height };
      };
      return {
        height: document.body.scrollHeight,
        width: document.scrollingElement.scrollWidth,
        bounds: Object.fromEntries(
          Object.entries(shown).map(([name, at]) => [name, bounds(at)]),
        ),
      };
    }, shown);
    const diagnostic = `${font || "the system font"}: ${JSON.stringify(layout)}`;
    assert.ok(
      layout.height <= height,
      `the lobby is past one ${height}px screen; ${diagnostic}`,
    );
    assert.ok(
      layout.width <= width,
      `the lobby scrolls sideways; ${diagnostic}`,
    );
    for (const [name, bounds] of Object.entries(layout.bounds)) {
      assert.ok(
        bounds.height > 0 && bounds.bottom <= height,
        `${name} must remain on screen; ${diagnostic}`,
      );
    }

    // And the wall is still reachable, just not in the way.
    await toggleProblemPicker(page);
    await page.locator(".problem-grid").waitFor({ state: "visible" });
    const dialog = problemPickerDialog(page);
    assert.equal(await dialog.isVisible(), true);
    assert.ok(
      await dialog.evaluate((node) => node.scrollHeight > node.clientHeight),
    );
    await toggleProblemPicker(page);
    await page.locator(".problem-grid").waitFor({ state: "hidden" });
  }
}

lobbyTest(
  "the lobby fits on one screen instead of a wall of problems",
  async (page) => {
    await lobby(page);
    await assertFitsOneScreen(page, {
      start: "#start",
      footer: ".site-credits",
    });
  },
  { viewport: { width: 1280, height: 800 } },
);

// Closed, the setup cards end together; opening one leaves the others their
// own height.
lobbyTest(
  "the setup cards end together, and keep their height when one opens",
  async (page) => {
    await lobby(page);
    const cards = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".setup-panel")].map((card) => {
          const { bottom, height } = card.getBoundingClientRect();
          return { bottom: Math.round(bottom), height: Math.round(height) };
        }),
      );
    const closed = await cards();
    assert.equal(closed.length, 2, "the lobby has two setup cards");
    assert.equal(
      new Set(closed.map((card) => card.bottom)).size,
      1,
      `closed cards end on one line: ${JSON.stringify(closed)}`,
    );
    const sessionLengthHeading = await page.evaluate(() => {
      const bounds = (selector) => {
        const { left, right, top, bottom } = document
          .querySelector(selector)
          .getBoundingClientRect();
        return { left, right, top, bottom };
      };
      return {
        label: bounds("#length-label"),
        trigger: bounds("#open-session-presets"),
      };
    });
    assert.ok(
      sessionLengthHeading.label.right <= sessionLengthHeading.trigger.left &&
        sessionLengthHeading.label.top < sessionLengthHeading.trigger.bottom &&
        sessionLengthHeading.trigger.top < sessionLengthHeading.label.bottom,
      `saved setups sits beside session length: ${JSON.stringify(sessionLengthHeading)}`,
    );

    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const open = await cards();
    assert.ok(
      open[1].height > open[0].height + 100,
      `the context form is the tall card: ${JSON.stringify(open)}`,
    );
    for (const index of [0]) {
      assert.ok(
        open[index].height <= closed[index].height,
        `card ${index + 1} stretched to the open one: ${JSON.stringify({ closed, open })}`,
      );
    }
  },
  { viewport: { width: 1280, height: 800 } },
);

// The row the test above budgets for, at both ends of it. A fixed column beside
// the button shrank below one word of a title on a phone and pushed the page
// wider than the window; this title overflowed even at 375px.
lobbyTest(
  "the selected problem stays below the button at every width",
  async (page) => {
    await lobby(page);
    await toggleProblemPicker(page);
    await page.click(`[data-problem="${LONG_TITLE}"]`);
    assert.equal(
      await page
        .locator("details.problem-picker")
        .evaluate((node) => node.open),
      false,
    );

    for (const [width, beside] of [
      [320, false],
      [375, false],
      [1280, false],
    ]) {
      await page.setViewportSize({ width, height: 800 });
      const layout = await page.evaluate(() => {
        const button = document
          .querySelector("#random-problem")
          .getBoundingClientRect();
        const line = document
          .querySelector("#recommendation")
          .getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          beside: line.top < button.bottom,
        };
      });
      assert.equal(
        layout.scrollWidth,
        layout.clientWidth,
        `the lobby scrolls sideways at ${width}px`,
      );
      assert.equal(
        layout.beside,
        beside,
        `at ${width}px the line should sit ${beside ? "beside" : "below"} the button`,
      );
    }
  },
);

lobbyTest(
  "topic and difficulty filters narrow the problem cards together",
  async (page) => {
    const requests = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    await lobby(page);
    assert.equal(
      requests.includes("/problem-topics.json"),
      false,
      "the initial lobby disclosed the topic map",
    );
    assert.equal(
      await page.locator("[data-topics]").count(),
      0,
      "a problem card disclosed its topics in the HTML",
    );
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "",
      "the untouched live region announced a count",
    );
    await openTopicFilter(page);
    assert.equal(requests.includes("/problem-topics.json"), true);

    await page.selectOption("#problem-topic", "Array");
    const filtered = await page
      .locator("[data-problem]:visible")
      .evaluateAll((cards) =>
        cards.map((card) => ({
          id: card.dataset.problem,
          difficulty: card.dataset.difficulty,
        })),
      );
    assert.ok(filtered.length > 0, "the topic filter hid every problem");
    assert.ok(
      filtered.every(
        (card) =>
          card.difficulty === "Medium" &&
          TOPICS_BY_PAGE[card.id].includes("Array"),
      ),
      "a visible card did not match both filters",
    );

    await page.click("#problem-filters-reset");
    assert.ok(
      (await page.locator("[data-problem]:visible").count()) > filtered.length,
      "reset did not restore the other Medium problems",
    );
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "",
    );
  },
);

lobbyTest(
  "title search only narrows visible cards and combines with topic filtering",
  async (page) => {
    await lobby(page);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");

    const available = await page
      .locator(".problem-card:visible")
      .evaluateAll((cards) =>
        cards.map((card) => ({
          id: card.dataset.problem,
          title: card.querySelector(".problem-title").textContent.trim(),
        })),
      );
    assert.ok(available.length > 0);
    const original = await snapshot(page);
    const target = available[0];

    await page.fill("#problem-search", target.title.toUpperCase());
    const found = await page
      .locator(".problem-card:visible")
      .evaluateAll((cards) => cards.map((card) => card.dataset.problem));
    assert.deepEqual(found, [target.id]);
    assert.equal((await snapshot(page)).card, original.card);
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /tagged Array and matching/,
    );

    await page.fill("#problem-search", "title_that_does_not_exist_12409");
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /0 Medium problems tagged Array/,
    );

    await page.click("#problem-filters-reset");
    assert.equal(await page.locator("#problem-search").inputValue(), "");
    assert.equal(await page.locator("#problem-topic").inputValue(), "");
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "",
    );
  },
);

lobbyTest(
  "switching search modes looks up published titles without changing recommendations",
  async (page) => {
    await lobby(page);
    await toggleProblemPicker(page);
    await setLevel(page, "Easy", true);
    const chosen = pageOf("two-sum");
    const originalRecommendation = (await snapshot(page)).card;
    const sourceCheckbox = page.locator("#show-sources");
    assert.equal(await sourceCheckbox.isChecked(), false);

    await page.fill("#problem-search", "Two Sum");
    assert.equal(
      await page.locator(`[data-problem="${chosen}"]`).isVisible(),
      false,
    );

    await page
      .locator('[name="problem-search-mode"][value="leetcode"]')
      .check();
    await waitForWords(
      page,
      "#problem-filter-summary",
      "matching LeetCode number or title",
    );
    assert.equal(
      await page.locator(`[data-problem="${chosen}"]`).isVisible(),
      true,
    );
    assert.equal(await sourceCheckbox.isChecked(), false);
    assert.equal((await snapshot(page)).card, originalRecommendation);

    await page.fill("#problem-search", "20");
    await waitForWords(
      page,
      "#problem-filter-summary",
      "matching LeetCode number or title",
    );
    assert.equal(
      await page.locator(`[data-problem="${EASY[1]}"]`).isVisible(),
      true,
      "Valid Parentheses (ID 20) should be visible when searching for 20",
    );
    assert.equal(
      await page.locator(`[data-problem="${chosen}"]`).isVisible(),
      false,
      "Two Sum (ID 1) should be hidden when searching for 20",
    );

    await page
      .locator('[name="problem-search-mode"][value="scenario"]')
      .check();
    assert.equal(
      await page.locator(`[data-problem="${chosen}"]`).isVisible(),
      false,
    );
    await page.click("#problem-filters-reset");
    assert.equal(
      await page
        .locator('[name="problem-search-mode"][value="scenario"]')
        .isChecked(),
      true,
    );
    assert.equal(await page.locator("#problem-search").inputValue(), "");
  },
);

lobbyTest(
  "search field stays above Topic and leaves room for the focus ring",
  async (page) => {
    await lobby(page);
    await toggleProblemPicker(page);
    for (const width of [320, 375, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await page.locator("#problem-search").focus();
      const boxes = await page.evaluate(() => {
        const rect = (selector) =>
          document.querySelector(selector).getBoundingClientRect();
        return {
          headingBottom: rect(".practice-filters legend").bottom,
          inputTop: rect("#problem-search").top,
          inputBottom: rect("#problem-search").bottom,
          topicTop: rect('label[for="problem-topic"]').top,
          scroll: document.documentElement.scrollWidth,
          viewport: document.documentElement.clientWidth,
        };
      });
      assert.ok(
        boxes.inputTop - boxes.headingBottom >= 5,
        `search focus ring overlaps heading at ${width}px`,
      );
      assert.ok(
        boxes.topicTop - boxes.inputBottom >= 5,
        `Topic sits beside or overlaps search at ${width}px`,
      );
      assert.equal(
        boxes.scroll,
        boxes.viewport,
        `horizontal overflow at ${width}px`,
      );
    }
  },
);

lobbyTest(
  "account refresh cannot expose a manual pick hidden by title search",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await openTopicFilter(page);
    const chosen = MEDIUM[0];
    await page.click(`[data-problem="${chosen}"]`);
    await toggleProblemPicker(page);
    await page.fill("#problem-search", "no-title-has-this-unique-phrase-404");
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.equal((await snapshot(page)).card, chosen);

    await toggleProblemPicker(page);
    await page.fill("#github-login", "candidate");
    await page.click("#login-link");
    await reaches(
      page,
      () =>
        document.querySelector("#account-status").textContent ===
          "Signed in as candidate" &&
        !document.querySelector("#start").disabled,
    );

    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, chosen);
    assert.equal(
      await page.locator(".problem-card:visible").count(),
      0,
      "account refresh must not override active title search",
    );
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /0 Medium problems matching scenario title/,
    );
  },
);

lobbyTest(
  "title search cannot invalidate a manual pick through difficulty or topic filters",
  async (page) => {
    const easyArray = Object.entries(TOPICS_BY_PAGE).find(
      ([pageName, topics]) =>
        topics.includes("Array") &&
        !topics.includes("Tree") &&
        read("web/index.html").includes(
          `data-problem="${pageName}" data-difficulty="Easy"`,
        ),
    )?.[0];
    assert.ok(easyArray, "the problem bank has no Easy Array example");

    await lobby(page);
    await awaitReady(page);
    await openTopicFilter(page);
    await setLevel(page, "Easy", true);
    await page.click(`[data-problem="${easyArray}"]`);
    assert.equal((await snapshot(page)).card, easyArray);

    await toggleProblemPicker(page);
    await page.fill("#problem-search", "no_such_scenario_title_404");
    assert.equal(
      await page.locator(`[data-problem="${easyArray}"]`).isVisible(),
      false,
    );
    assert.equal((await snapshot(page)).card, easyArray);

    await setLevel(page, "Hard", true);
    assert.equal(
      (await snapshot(page)).card,
      easyArray,
      "a difficulty change discarded a pick hidden only by title search",
    );
    await page.selectOption("#problem-topic", "Array");
    assert.equal(
      (await snapshot(page)).card,
      easyArray,
      "a matching topic change discarded a pick hidden only by title search",
    );

    // A genuinely incompatible topic still has to discard the manual pick.
    assert.equal(TOPICS_BY_PAGE[easyArray].includes("Tree"), false);
    await page.selectOption("#problem-topic", "Tree");
    assert.notEqual((await snapshot(page)).card, easyArray);
  },
);

lobbyTest(
  "changing the topic while LeetCode titles load cannot keep an ineligible pick",
  async (page) => {
    let releaseMap;
    const heldMap = new Promise((resolve) => (releaseMap = resolve));
    await page.route("**/problem-pages.json", async (route) => {
      await heldMap;
      await route.continue();
    });

    try {
      const easyArray = Object.entries(TOPICS_BY_PAGE).find(
        ([pageName, topics]) =>
          topics.includes("Array") &&
          !topics.includes("Tree") &&
          read("web/index.html").includes(
            `data-problem="${pageName}" data-difficulty="Easy"`,
          ),
      )?.[0];
      assert.ok(easyArray, "the bank has no Easy Array-only example");

      await lobby(page);
      await awaitReady(page);
      await openTopicFilter(page);
      await setLevel(page, "Easy", true);
      await page.click(`[data-problem="${easyArray}"]`);
      const scenarioTitle = (
        await page
          .locator(`[data-problem="${easyArray}"] .problem-title`)
          .textContent()
      ).trim();
      await toggleProblemPicker(page);
      await page.fill("#problem-search", scenarioTitle);
      assert.equal(
        await page.locator(`[data-problem="${easyArray}"]`).isVisible(),
        true,
      );

      await page
        .locator('[name="problem-search-mode"][value="leetcode"]')
        .check();
      await waitForText(
        page,
        "#problem-filter-summary",
        "Loading LeetCode titles and numbers...",
      );

      // The grid is hidden, and its card.hidden flags have not been refreshed.
      // A filter change must check topic eligibility, not those stale flags.
      await page.selectOption("#problem-topic", "Tree");
      assert.notEqual(
        (await snapshot(page)).card,
        easyArray,
        "an old Array selection survived a Tree filter during map loading",
      );

      releaseMap();
      await waitForWords(
        page,
        "#problem-filter-summary",
        "matching LeetCode number or title",
      );
      const state = await snapshot(page);
      assert.notEqual(state.card, easyArray);
      assert.ok(state.card, "the Tree filter found no replacement problem");
      assert.equal(TOPICS_BY_PAGE[state.card].includes("Tree"), true);
      await toggleProblemPicker(page);
      await page.click("#start");
      await page.waitForURL(/\/interview/);
      assert.equal(new URL(page.url()).searchParams.get("problem"), state.card);
    } finally {
      releaseMap();
    }
  },
);

lobbyTest(
  "published-title search hides stale scenario cards while the map loads",
  async (page) => {
    let releaseMap;
    const heldMap = new Promise((resolve) => (releaseMap = resolve));
    await page.route("**/problem-pages.json", async (route) => {
      await heldMap;
      await route.continue();
    });
    try {
      await lobby(page);
      await toggleProblemPicker(page);
      const originalRecommendation = (await snapshot(page)).card;
      const scenarioTitle = (
        await page
          .locator(".problem-card:visible .problem-title")
          .first()
          .textContent()
      ).trim();
      await page.fill("#problem-search", scenarioTitle);
      assert.equal(await page.locator(".problem-card:visible").count(), 1);

      await page
        .locator('[name="problem-search-mode"][value="leetcode"]')
        .check();
      await waitForText(
        page,
        "#problem-filter-summary",
        "Loading LeetCode titles and numbers...",
      );
      assert.equal(
        await page.locator(".problem-card:visible").count(),
        0,
        "scenario matches remain visible while LeetCode titles load",
      );
      assert.equal((await snapshot(page)).card, originalRecommendation);

      releaseMap();
      await waitForWords(
        page,
        "#problem-filter-summary",
        "matching LeetCode number or title",
      );
      assert.equal(
        await page.locator(".problem-grid").evaluate((grid) => !grid.hidden),
        true,
        "successful title lookup did not restore the picker",
      );
      assert.equal((await snapshot(page)).card, originalRecommendation);
    } finally {
      releaseMap();
    }
  },
);

lobbyTest(
  "published-title search failure hides stale cards and leaves scenario search usable",
  async (page) => {
    await page.route("**/problem-pages.json", (route) =>
      route.fulfill({ status: 503, body: "unavailable" }),
    );
    await lobby(page);
    await toggleProblemPicker(page);
    const originalRecommendation = (await snapshot(page)).card;
    const scenarioTitle = (
      await page
        .locator(".problem-card:visible .problem-title")
        .first()
        .textContent()
    ).trim();
    await page.fill("#problem-search", scenarioTitle);
    assert.equal(await page.locator(".problem-card:visible").count(), 1);

    await page
      .locator('[name="problem-search-mode"][value="leetcode"]')
      .check();
    await waitForWords(page, "#problem-filter-summary", "could not be loaded");
    assert.equal(
      await page.locator(".problem-card:visible").count(),
      0,
      "failed LeetCode lookup still shows scenario search results",
    );
    assert.equal((await snapshot(page)).card, originalRecommendation);

    await page
      .locator('[name="problem-search-mode"][value="scenario"]')
      .check();
    assert.equal(await page.locator(".problem-card:visible").count(), 1);
    assert.equal((await snapshot(page)).card, originalRecommendation);
  },
);

lobbyTest(
  "returning to LeetCode search during a pending lookup hides stale scenario cards",
  async (page) => {
    let releaseMap;
    const heldMap = new Promise((resolve) => (releaseMap = resolve));
    await page.route("**/problem-pages.json", async (route) => {
      await heldMap;
      await route.continue();
    });
    try {
      await lobby(page);
      await toggleProblemPicker(page);
      const scenarioTitle = (
        await page
          .locator(".problem-card:visible .problem-title")
          .first()
          .textContent()
      ).trim();
      await page.fill("#problem-search", scenarioTitle);
      assert.equal(await page.locator(".problem-card:visible").count(), 1);

      const leetcode = page.locator(
        '[name="problem-search-mode"][value="leetcode"]',
      );
      const scenario = page.locator(
        '[name="problem-search-mode"][value="scenario"]',
      );
      await leetcode.check();
      await waitForText(
        page,
        "#problem-filter-summary",
        "Loading LeetCode titles and numbers...",
      );
      assert.equal(await page.locator(".problem-card:visible").count(), 0);

      await scenario.check();
      assert.equal(await page.locator(".problem-card:visible").count(), 1);
      await leetcode.check();
      assert.equal(
        await page.locator(".problem-card:visible").count(),
        0,
        "a pending lookup left old scenario search results visible",
      );
      assert.equal(
        await page.locator(".problem-grid").isVisible(),
        false,
        "a pending title lookup must hide the entire problem grid",
      );
      releaseMap();
      await waitForWords(
        page,
        "#problem-filter-summary",
        "matching LeetCode number or title",
      );
    } finally {
      releaseMap();
    }
  },
);

lobbyTest(
  "a missing published-title map is reported as unavailable rather than zero matches",
  async (page) => {
    await page.route("**/problem-pages.json", (route) =>
      route.fulfill({ status: 404, body: "not found" }),
    );
    await lobby(page);
    await toggleProblemPicker(page);
    await page.fill("#problem-search", "1. Two Sum");
    await page
      .locator('[name="problem-search-mode"][value="leetcode"]')
      .check();
    await page.waitForFunction(() => {
      const status = document.querySelector(
        "#problem-filter-summary",
      ).textContent;
      return (
        status.includes("matching LeetCode number or title") ||
        status.includes("could not be loaded")
      );
    });
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /could not be loaded/,
      "a missing title map should not be presented as a valid empty result",
    );
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
  },
);

lobbyTest(
  "a failed topic lookup is retried when the picker reopens",
  async (page) => {
    let requests = 0;
    await page.route("**/problem-topics.json", async (route) => {
      requests += 1;
      // The data loader already retries one dropped request. Fail both of its
      // bounded attempts so reopening the picker has to start a new load.
      if (requests <= 2) {
        await route.fulfill({ status: 500, body: "nope" });
        return;
      }
      await route.continue();
    });
    await lobby(page);

    await toggleProblemPicker(page);
    await waitForWords(page, "#problem-filter-summary", "could not be loaded");
    assert.equal(await page.locator("#problem-topic").isDisabled(), true);

    await toggleProblemPicker(page);
    await openTopicFilter(page);
    assert.equal(requests, 3);
    assert.ok((await page.locator("#problem-topic option").count()) > 1);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "",
    );
  },
);

lobbyTest("a topic choice does not survive a lobby restore", async (page) => {
  await lobby(page);
  await openTopicFilter(page);
  await page.selectOption("#problem-topic", "Array");
  await page.fill("#problem-search", "Array");
  assert.match(
    await page.locator("#problem-filter-summary").textContent(),
    /tagged Array/,
  );

  await restore(page);
  await awaitReady(page);
  assert.equal(await page.locator("#problem-topic").inputValue(), "");
  assert.equal(await page.locator("#problem-search").inputValue(), "");
  assert.equal(await page.locator("#problem-filter-summary").textContent(), "");
});

lobbyTest(
  "a hidden manual pick does not survive the combined filters",
  async (page) => {
    const hardArray = Object.entries(TOPICS_BY_PAGE).find(
      ([pageName, topics]) =>
        topics.includes("Array") &&
        read("web/index.html").includes(
          `data-problem="${pageName}" data-difficulty="Hard"`,
        ),
    )[0];
    await lobby(page);
    await openTopicFilter(page);
    await page.evaluate((id) => {
      const card = document.querySelector(`[data-problem="${id}"]`);
      card.hidden = false;
      card.click();
    }, hardArray);

    await toggleProblemPicker(page);
    await page.selectOption("#problem-topic", "Array");
    const state = await snapshot(page);
    assert.notEqual(state.card, hardArray);
    assert.equal((await cardInfo(page, hardArray)).hidden, true);
    assert.equal((await cardInfo(page, state.card)).hidden, false);
  },
);

lobbyTest(
  "a due review does not appear in zero title-search results after a topic change",
  async (page) => {
    const manual = pageOf("two-sum");
    const due = pageOf("valid-parentheses");
    assert.equal(TOPICS_BY_PAGE[manual].includes("Array"), true);
    assert.equal(TOPICS_BY_PAGE[manual].includes("Binary Tree"), false);
    assert.equal(TOPICS_BY_PAGE[due].includes("Binary Tree"), false);

    reports = [savedAttempt(due)];
    await lobby(page);
    await awaitReady(page);
    await openTopicFilter(page);
    await setLevel(page, "Easy", true);
    await page.click(`[data-problem="${manual}"]`);
    assert.equal((await snapshot(page)).card, manual);

    await toggleProblemPicker(page);
    await page.fill("#problem-search", "zzzzzz-no-match");
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    await page.selectOption("#problem-topic", "Array");
    assert.equal(
      (await snapshot(page)).card,
      manual,
      "a matching topic change discarded the hand-picked problem",
    );

    // Exclude the manual pick: the due-review recommendation is allowed to
    // take priority, but its card cannot bypass the active title query.
    await page.selectOption("#problem-topic", "Binary Tree");
    assert.equal((await snapshot(page)).card, due);
    assert.match((await snapshot(page)).note, /Review due after/);
    assert.equal(
      await page.locator(".problem-card:visible").count(),
      0,
      "a due review escaped a title search with zero results",
    );
    assert.equal(
      await page.locator(`[data-problem="${due}"]`).isVisible(),
      false,
    );
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /0 Easy or Medium problems tagged Binary Tree and matching scenario title/,
    );
  },
);

lobbyTest(
  "clicking an already selected problem card releases manual selection",
  async (page) => {
    const easyCard = EASY[0];
    await page.addInitScript(
      ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
      [PRACTICE_LIST_KEY, easyCard],
    );

    await lobby(page);
    await awaitReady(page);

    const initial = await snapshot(page);

    // Draw out-of-filter Easy card from saved practice list
    await page.click("#practice-list-pick");
    assert.equal((await snapshot(page)).card, easyCard);

    // Opening the picker starts the topic load, which reapplies every filter
    // when it lands. Wait for it, so the keypress below cannot arrive in the
    // middle of that pass.
    await openTopicFilter(page);
    const cardButton = page.locator(`[data-problem="${easyCard}"]`);
    assert.equal(
      await cardButton.isVisible(),
      true,
      "selected card must be visible as an exception",
    );

    // Activate the card button via keyboard while it holds focus
    await cardButton.focus();
    assert.equal(
      await page.evaluate(() => document.activeElement?.dataset.problem),
      easyCard,
      "the card button must hold focus before Enter",
    );
    await page.keyboard.press("Enter");
    await reaches(
      page,
      (id) =>
        document.querySelector(".problem-card.selected")?.dataset.problem !==
        id,
      easyCard,
    );

    const after = await snapshot(page);
    assert.notEqual(after.card, easyCard);
    assert.match(after.note, /^Selected problem:/);
    assert.equal(
      await page.locator(`[data-problem="${after.card}"]`).isVisible(),
      true,
      "the redrawn card must be shown in the grid",
    );
    assert.equal(
      after.duration,
      initial.duration,
      "releasing manual override must restore duration",
    );
    assert.equal(
      await cardButton.isVisible(),
      false,
      "out-of-filter card must be hidden after deselection",
    );

    // Focus stays in the dialog when the deselected card disappears.
    assert.equal(
      await page.evaluate(
        () =>
          document.activeElement === document.querySelector("#problem-search"),
      ),
      true,
      "focus must move to search when the deselected card hides",
    );
  },
);

for (const [activation, viewport, reducedMotion] of [
  ["click", { width: 1280, height: 800 }, "no-preference"],
  ["Enter", { width: 375, height: 667 }, "no-preference"],
  ["Space", { width: 1280, height: 800 }, "no-preference"],
  ["Enter", { width: 375, height: 667 }, "reduce"],
]) {
  lobbyTest(
    `manual selection feedback survives reopening and release with ${activation} (${reducedMotion})`,
    async (page) => {
      await lobby(page);
      await awaitReady(page);
      const initial = await snapshot(page);
      const picker = page.locator("details.problem-picker");
      const summary = picker.locator("summary");
      const recommendation = page.locator("#recommendation");
      const activate = async (button) => {
        if (activation === "click") await button.click();
        else {
          await button.focus();
          await page.keyboard.press(activation);
        }
      };

      await recordSelectionScrolls(recommendation);

      const other = MEDIUM.find((id) => id !== initial.card);
      const first = MEDIUM.find((id) => id !== other);
      for (const [index, id] of [first, other].entries()) {
        await activate(summary);
        assert.equal(await picker.evaluate((node) => node.open), true);
        const card = page.locator(`[data-problem="${id}"]`);
        const title = (
          await card.locator(".problem-title").textContent()
        ).trim();
        await activate(card);

        assert.equal(await picker.evaluate((node) => node.open), false);
        assert.equal(await card.isVisible(), false);
        assert.equal(await summary.isVisible(), true);
        assert.equal(await isFocused(summary), true);
        const selected = await snapshot(page);
        assert.equal(selected.card, id);
        assert.equal(selected.pressed, id);
        assert.equal(selected.note, `Selected problem: ${title}.`);
        assert.equal(selected.startDisabled, false);
        await page.waitForFunction(
          (count) =>
            document.querySelector("#recommendation").selectionScrolls
              .length === count,
          index + 1,
        );
        assert.deepEqual(
          await recommendation.evaluate((node) => node.selectionScrolls.at(-1)),
          {
            options: {
              behavior: reducedMotion === "reduce" ? "auto" : "smooth",
              block: "center",
            },
            open: false,
            note: selected.note,
            summaryFocused: true,
          },
        );
        await waitInViewport(page, "#recommendation");
      }

      await activate(summary);
      const selectedCard = page.locator(`[data-problem="${other}"]`);
      await activate(selectedCard);
      // Drain animation callbacks before proving deselection schedules no scroll.
      await settled(page);
      assert.equal(await picker.evaluate((node) => node.open), true);
      assert.equal(await selectedCard.isVisible(), true);
      assert.equal(await isFocused(selectedCard), true);
      const released = await snapshot(page);
      assert.equal(released.card, initial.card);
      assert.equal(released.pressed, initial.pressed);
      assert.equal(released.note, initial.note);
      assert.equal(released.duration, initial.duration);
      assert.equal(released.startDisabled, false);
      assert.equal(
        await recommendation.evaluate((node) => node.selectionScrolls.length),
        2,
      );
    },
    { viewport, reducedMotion },
  );
}

lobbyTest(
  "deselecting a recommended problem card preserves the card but restores the recommendation note",
  async (page) => {
    const dueProblem = EASY[0];
    reports = [savedAttempt(dueProblem)];

    await lobby(page);
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    await awaitReady(page);

    const initial = await snapshot(page);
    assert.equal(initial.card, dueProblem);
    assert.match(initial.note, /Review due after/);

    // Open picker and manually select the recommended card
    await toggleProblemPicker(page);
    await page.click(`[data-problem="${dueProblem}"]`);

    const selected = await snapshot(page);
    assert.equal(selected.card, dueProblem);
    assert.match(selected.note, /Selected problem:/);

    await toggleProblemPicker(page);
    // Click it again to deselect
    await page.click(`[data-problem="${dueProblem}"]`);

    const after = await snapshot(page);
    assert.equal(
      after.card,
      dueProblem,
      "card is unchanged when recommendation lands on the same problem",
    );
    assert.match(
      after.note,
      /Review due after/,
      "note restores to review due explanation",
    );
  },
);

lobbyTest(
  "releasing an in-filter card keeps focus on its button",
  async (page) => {
    await lobby(page);
    await awaitReady(page);

    const initial = await snapshot(page);

    // Pick an in-filter card that differs from the default recommendation
    const otherCard = MEDIUM.find((id) => id !== initial.card) ?? MEDIUM[1];
    const cardButton = page.locator(`[data-problem="${otherCard}"]`);

    await toggleProblemPicker(page);
    await cardButton.click();

    const manualPick = await snapshot(page);
    assert.equal(manualPick.card, otherCard);

    await toggleProblemPicker(page);
    // Focus the button and release via keyboard
    await cardButton.focus();
    await page.keyboard.press("Enter");

    // 1. Focus assertion
    assert.equal(
      await page.evaluate(
        (id) =>
          document.activeElement ===
          document.querySelector(`[data-problem="${id}"]`),
        otherCard,
      ),
      true,
      "focus must remain on button when the released card stays visible",
    );

    // 2. Deselection assertion: state reverts to the recommendation
    const released = await snapshot(page);
    assert.equal(
      released.card,
      initial.card,
      "selected card must revert to initial recommendation",
    );
    assert.equal(
      released.note,
      initial.note,
      "recommendation note must revert to initial recommendation",
    );
  },
);

lobbyTest(
  "releasing a manual pick before history loads clears selection and disables start",
  async (page) => {
    const release = await heldLobby(page);
    try {
      await toggleProblemPicker(page);
      const card = MEDIUM[0];
      const cardButton = page.locator(`[data-problem="${card}"]`);

      // Manually select a problem before history completes
      await cardButton.click();

      const selected = await snapshot(page);
      assert.equal(selected.card, card);
      assert.equal(selected.startDisabled, false);

      await toggleProblemPicker(page);
      // Deselect the card while history is still held
      await cardButton.click();

      const released = await snapshot(page);
      assert.equal(released.note, "", "recommendation note must be empty");
      assert.equal(
        released.startDisabled,
        true,
        "Start button must be disabled",
      );
      assert.equal(
        await page.locator('[data-problem][aria-pressed="true"]').count(),
        0,
        "no problem card should be pressed after releasing before history loads",
      );
    } finally {
      release();
    }
  },
);

lobbyTest(
  "releasing a card after held history resolves applies the suggested level",
  async (page) => {
    reports = [missed(MEDIUM[0]), missed(MEDIUM[1])];
    const release = await heldLobby(page);
    try {
      await toggleProblemPicker(page);
      const card = MEDIUM[0];
      const cardButton = page.locator(`[data-problem="${card}"]`);

      // Manually pick a card before history finishes loading
      await cardButton.click();
      assert.equal((await snapshot(page)).card, card);

      // Let history resolve while the card is manually selected
      release();
      await reaches(
        page,
        () => !document.querySelector("#random-problem").disabled,
      );
      await toggleProblemPicker(page);
      // Deselect the card after held history has settled
      await cardButton.click();

      const released = await snapshot(page);
      assert.deepEqual(
        released.levels,
        ["Easy"],
        "Suggested difficulty level from resolved history must be applied",
      );
      assert.equal(
        released.startDisabled,
        false,
        "Start button must be enabled once recommendation settles",
      );
    } finally {
      release();
    }
  },
);

lobbyTest(
  "releasing a card before history loads moves focus to search if card gets hidden",
  async (page) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    reports = [missed(MEDIUM[0]), missed(MEDIUM[1])];
    const release = await heldLobby(page);
    try {
      await toggleProblemPicker(page);
      const cardButton = page.locator(`[data-problem="${MEDIUM[0]}"]`);

      await cardButton.click();
      await toggleProblemPicker(page);
      await cardButton.click();
      assert.equal(
        await isFocused(cardButton),
        true,
        "focus should still be on the released card before history loads",
      );

      release();
      await awaitReady(page);

      assert.deepEqual((await snapshot(page)).levels, ["Easy"]);
      assert.equal(await cardButton.isHidden(), true);
      assert.equal(
        await isFocused(page.locator("#problem-search")),
        true,
        "focus must move to search when the focused card is hidden",
      );
      assert.deepEqual(errors, []);
    } finally {
      release();
    }
  },
);

lobbyTest(
  "opening the picker preserves a due review outside the selected difficulty",
  async (page) => {
    const due = pageOf("valid-parentheses");
    reports = [savedAttempt(due)];
    await lobby(page);
    await awaitReady(page);
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    assert.deepEqual((await snapshot(page)).levels, ["Hard"]);
    assert.equal((await snapshot(page)).card, due);
    assert.match((await snapshot(page)).note, /Review due after/);
    assert.equal((await cardInfo(page, due)).level, "Easy");
    assert.equal((await cardInfo(page, due)).hidden, false);

    // Finishing the topic-map load must not hide the active review exception.
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, due);
    assert.equal((await cardInfo(page, due)).hidden, false);
  },
);

lobbyTest(
  "opening the picker preserves a history retry outside the selected difficulty",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await awaitReady(page);
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    assert.deepEqual((await snapshot(page)).levels, ["Hard"]);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.equal((await cardInfo(page, EASY[0])).hidden, false);

    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.equal((await cardInfo(page, EASY[0])).hidden, false);
  },
);

lobbyTest(
  "clearing title search restores an out-of-filter due-review card",
  async (page) => {
    const due = pageOf("valid-parentheses");
    assert.equal(TOPICS_BY_PAGE[due].includes("Array"), false);
    reports = [savedAttempt(due)];
    await lobby(page);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");
    assert.equal((await snapshot(page)).card, due);
    assert.equal((await cardInfo(page, due)).hidden, false);

    await page.fill("#problem-search", "no-title-matches-this-query-404");
    assert.equal((await cardInfo(page, due)).hidden, true);
    await page.fill("#problem-search", "");
    assert.equal((await snapshot(page)).card, due);
    assert.equal(
      (await cardInfo(page, due)).hidden,
      false,
      "clearing title search left the due-review card hidden",
    );
    // Clicking the visible review card also must not lose its exception.
    await page.locator(`[data-problem="${due}"]`).click();
    await toggleProblemPicker(page);
    await page.fill("#problem-search", "no-title-matches-this-query-404");
    await page.fill("#problem-search", "");
    assert.equal((await cardInfo(page, due)).hidden, false);
  },
);

lobbyTest(
  "clearing title search restores a retried card outside difficulty",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.equal((await cardInfo(page, EASY[0])).hidden, false);

    await page.fill("#problem-search", "no-title-matches-this-query-404");
    assert.equal((await cardInfo(page, EASY[0])).hidden, true);
    await page.fill("#problem-search", "");
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.equal(
      (await cardInfo(page, EASY[0])).hidden,
      false,
      "clearing title search left the retried card hidden",
    );
  },
);

lobbyTest(
  "a due review outside the selected topic remains the first priority",
  async (page) => {
    const due = pageOf("valid-parentheses");
    assert.equal(TOPICS_BY_PAGE[due].includes("Array"), false);
    reports = [savedAttempt(due)];
    await lobby(page);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");

    const state = await snapshot(page);
    assert.equal(state.card, due);
    assert.match(state.note, /Review due after/);
    assert.equal((await cardInfo(page, due)).hidden, false);
  },
);

lobbyTest(
  "a difficulty change keeps an out-of-filter due review visible",
  async (page) => {
    const due = pageOf("valid-parentheses");
    assert.equal(TOPICS_BY_PAGE[due].includes("Array"), false);
    reports = [savedAttempt(due)];
    await lobby(page);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");

    await setLevel(page, "Easy", true);
    const state = await snapshot(page);
    assert.equal(state.card, due);
    assert.match(state.note, /Review due after/);
    assert.equal((await cardInfo(page, due)).hidden, false);

    await toggleProblemPicker(page);
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("problem"), due);
  },
);

lobbyTest(
  "a topic change redraws a kept problem that the topic hides",
  async (page) => {
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await lobby(page);
    const drawn = await snapshot(page);

    await setLevel(page, "Easy", true);
    assert.equal((await snapshot(page)).card, drawn.card);
    await openTopicFilter(page);
    const topic = Object.entries(TOPICS_BY_PAGE)
      .filter(([pageName]) => pageName !== drawn.card)
      .flatMap(([, topics]) => topics)
      .find(
        (candidate, index, topics) =>
          topics.indexOf(candidate) === index &&
          !TOPICS_BY_PAGE[drawn.card].includes(candidate) &&
          Object.entries(TOPICS_BY_PAGE).some(
            ([pageName, cardTopics]) =>
              cardTopics.includes(candidate) &&
              ["Easy", "Medium"].includes(
                read("web/index.html").match(
                  new RegExp(
                    `data-problem="${pageName}" data-difficulty="([^"]+)"`,
                  ),
                )?.[1],
              ),
          ),
      );
    assert.ok(topic, "the bank has no topic that excludes the drawn problem");

    await page.selectOption("#problem-topic", topic);
    const redrawn = await snapshot(page);
    assert.notEqual(redrawn.card, drawn.card);
    assert.equal(TOPICS_BY_PAGE[redrawn.card].includes(topic), true);
    assert.equal((await cardInfo(page, redrawn.card)).hidden, false);

    await toggleProblemPicker(page);
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("problem"), redrawn.card);
  },
);

lobbyTest(
  "a completed topic and level are described without overstating progress",
  async (page) => {
    const markup = read("web/index.html");
    const mediumArray = Object.entries(TOPICS_BY_PAGE)
      .filter(
        ([pageName, topics]) =>
          topics.includes("Array") &&
          markup.includes(
            `data-problem="${pageName}" data-difficulty="Medium"`,
          ),
      )
      .map(([pageName]) => pageName);
    reports = mediumArray.map(hired);
    await lobby(page);
    await setLevel(page, "Medium", true);
    await setLevel(page, "Easy", false);
    await setLevel(page, "Hard", false);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");

    assert.match(
      (await snapshot(page)).note,
      /You have passed every problem matching this topic and level\./,
    );
  },
);

lobbyTest(
  "recent assessed reports produce a practice snapshot",
  async (page) => {
    reports = [
      {
        problemId: HARD[0],
        createdAt: 40,
        payload: { report: { incomplete: true, decision: "HIRE" } },
      },
      {
        problemId: EASY[0],
        createdAt: 30,
        payload: { report: { decision: "NO_HIRE" } },
      },
      {
        problemId: EASY[1],
        createdAt: 20,
        payload: { report: { decision: "HIRE" } },
      },
      {
        problemId: MEDIUM[0],
        createdAt: 10,
        payload: { report: { decision: "NO_HIRE" } },
      },
    ];
    await lobby(page);

    assert.equal(
      await page.locator("#recent-performance-summary").textContent(),
      "Last 3 assessed interviews: 1 passed, 2 missed (33%). 3 of these interviews predate versioned scoring.",
    );
    assert.equal(await page.locator("#recent-performance").isHidden(), false);
  },
);

lobbyTest(
  "weak topics show counts, latest dates and sparse evidence before topic opt-in",
  async (page) => {
    reports = [
      missed(EASY[0], {
        createdAt: Date.UTC(2026, 9, 20) / 1000,
        topics: ["Hash Table", "Unknown topic"],
      }),
      missed(EASY[0], {
        createdAt: Date.UTC(2026, 9, 19) / 1000,
        topics: ["Hash Table"],
      }),
      hired(EASY[1], {
        createdAt: Date.UTC(2026, 9, 18) / 1000,
        topics: ["Array"],
      }),
    ];
    const requests = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    await lobby(page);
    const topics = page.locator("#recent-weak-topics");
    const date = await page.evaluate(() =>
      new Date(Date.UTC(2026, 9, 20)).toLocaleDateString(undefined, {
        dateStyle: "medium",
      }),
    );
    assert.match(await topics.textContent(), /Hash Table — missed 2 of 2;/);
    assert.ok((await topics.textContent()).includes(`latest ${date}.`));
    assert.equal(await topics.locator(".weak-topic").count(), 2);
    assert.equal(await topics.locator("button").count(), 0);
    assert.equal(requests.includes("/problem-topics.json"), false);
    for (const item of await topics.locator(".weak-topic").all())
      assert.match(
        await item.textContent(),
        /Reminder from few interviews, not a skill measurement/,
      );
    await openTopicFilter(page);
    await page.waitForFunction(() =>
      document.querySelector("#recent-weak-topics button"),
    );
    await toggleProblemPicker(page);
    assert.equal(
      await topics
        .getByRole("button", {
          name: "Filter problems by Hash Table",
          exact: true,
        })
        .count(),
      1,
    );
    assert.equal(
      await topics.getByRole("button", { name: /Unknown topic/ }).count(),
      0,
    );
    assert.match(await topics.textContent(), /Unknown topic — missed 1 of 1;/);
  },
);

lobbyTest(
  "three topic attempts remove the sparse caveat and keyboard activation filters the grid",
  async (page) => {
    const hashTable = { topics: ["Hash Table"] };
    reports = [
      missed(EASY[0], { ...hashTable, createdAt: 30 }),
      missed(EASY[0], { ...hashTable, createdAt: 20 }),
      hired(EASY[0], { ...hashTable, createdAt: 10 }),
    ];
    await lobby(page);
    const topics = page.locator("#recent-weak-topics");
    assert.match(await topics.textContent(), /missed 2 of 3/);
    assert.doesNotMatch(await topics.textContent(), /few interviews/);
    await openTopicFilter(page);
    const { levels } = await snapshot(page);
    await toggleProblemPicker(page);
    const button = topics.getByRole("button", {
      name: "Filter problems by Hash Table",
      exact: true,
    });
    await page.evaluate(() => {
      window.topicChanges = 0;
      document
        .querySelector("#problem-topic")
        .addEventListener("change", () => {
          window.topicChanges += 1;
        });
    });
    for (const key of ["Enter", "Space"]) {
      const before = await snapshot(page);
      const alreadySelected =
        (await page.locator("#problem-topic").inputValue()) === "Hash Table";
      await button.focus();
      await page.keyboard.press(key);
      await page.waitForFunction(
        () => document.querySelector("#problem-topic").value === "Hash Table",
      );
      assert.ok(await isFocused(page.locator("#problem-topic")));
      assert.equal(await page.evaluate(() => window.topicChanges), 1);
      const after = await snapshot(page);
      if (alreadySelected) assert.equal(after.card, before.card);
      assert.deepEqual(after.levels, levels);
      assert.equal(
        await page.locator("details.problem-picker").getAttribute("open"),
        "",
      );
      const visible = await page
        .locator("[data-problem]:visible")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.problem));
      assert.ok(visible.length > 0);
      for (const id of visible)
        assert.ok(TOPICS_BY_PAGE[id].includes("Hash Table"));
      await toggleProblemPicker(page);
    }
  },
);

lobbyTest(
  "refreshing history preserves weak topic focus or moves it to the picker when removed",
  async (page) => {
    reports = [
      missed(EASY[0], { createdAt: 20, topics: ["Hash Table"] }),
      missed(EASY[1], { createdAt: 10, topics: ["Stack"] }),
    ];
    await lobby(page);
    await openTopicFilter(page);
    await toggleProblemPicker(page);
    const button = page.getByRole("button", {
      name: "Filter problems by Hash Table",
      exact: true,
    });
    await button.focus();
    reports.push({ ...reports[0], createdAt: 30 });
    await restore(page);
    await page.waitForFunction(
      () =>
        document.activeElement?.dataset.topic === "Hash Table" &&
        document
          .querySelector("#recent-weak-topics")
          .textContent.includes("missed 2 of 2"),
    );
    assert.ok(await isFocused(button));
    reports.push(
      hired(EASY[0], { createdAt: 40, topics: ["Hash Table"] }),
      hired(EASY[0], { createdAt: 50, topics: ["Hash Table"] }),
    );
    await restore(page);
    await page.waitForFunction(
      () =>
        !document
          .querySelector("#recent-weak-topics")
          .textContent.includes("Hash Table"),
    );
    assert.equal(await page.locator("#recent-performance").isHidden(), false);
    assert.ok(await isFocused(page.locator("details.problem-picker summary")));
    await page
      .getByRole("button", { name: "Filter problems by Stack", exact: true })
      .focus();
    reports = [];
    await restore(page);
    await page.waitForFunction(
      () => document.querySelector("#recent-performance").hidden,
    );
    assert.ok(await isFocused(page.locator("details.problem-picker summary")));
  },
);

lobbyTest(
  "weak topic controls appear only after a failed topic lookup is retried successfully",
  async (page) => {
    reports = [missed(EASY[0], { createdAt: 20, topics: ["Hash Table"] })];
    failing.add("/problem-topics.json");
    await lobby(page);
    const weakTopics = page.locator("#recent-weak-topics");
    assert.match(
      await weakTopics.textContent(),
      /Topic filters load when the specific-problem picker opens\.$/,
    );
    await toggleProblemPicker(page);
    await waitForText(
      page,
      "#problem-filter-summary",
      "Topic filters could not be loaded.",
    );
    assert.match(
      await weakTopics.textContent(),
      /close and reopen the specific-problem picker to retry\.$/,
    );
    assert.equal(await page.locator("#recent-weak-topics button").count(), 0);
    failing.delete("/problem-topics.json");
    await toggleProblemPicker(page);
    await openTopicFilter(page);
    await page.waitForFunction(() =>
      document.querySelector("#recent-weak-topics button"),
    );
    assert.equal(await page.locator("#recent-weak-topics button").count(), 1);
    assert.doesNotMatch(await weakTopics.textContent(), /Topic filters/);
  },
);

lobbyTest(
  "recent snapshot excludes unsupported contracts and labels only counted legacy reports",
  async (page) => {
    const saved = (createdAt, decision, interviewContract) => ({
      problemId: EASY[0],
      createdAt,
      payload: { report: { decision, interviewContract } },
    });
    reports = [
      saved(40, "HIRE", {
        ...ACTIVE_CONTRACT,
        bundleVersion: ACTIVE_CONTRACT.bundleVersion + 1,
      }),
      saved(30, "HIRE", { ...ACTIVE_CONTRACT, extra: 1 }),
      saved(20, "NO_HIRE", ACTIVE_CONTRACT),
    ];
    await lobby(page);
    assert.equal(
      await page.locator("#recent-performance-summary").textContent(),
      "Last 1 assessed interview: 0 passed, 1 missed (0%).",
    );
    reports.push(saved(10, "HIRE", undefined));
    await lobby(page);
    assert.equal(
      await page.locator("#recent-performance-summary").textContent(),
      "Last 2 assessed interviews: 1 passed, 1 missed (50%). 1 of these interviews predates versioned scoring.",
    );
  },
);

lobbyTest(
  "recent snapshot reports a streak and the legacy note together",
  async (page) => {
    const saved = (problemId, createdAt, decision, interviewContract) => ({
      problemId,
      createdAt,
      payload: { report: { decision, interviewContract } },
    });
    reports = [
      saved(EASY[0], 30, "HIRE", ACTIVE_CONTRACT),
      saved(EASY[1], 20, "HIRE", undefined),
      saved(MEDIUM[0], 10, "NO_HIRE", undefined),
    ];
    await lobby(page);
    assert.equal(
      await page.locator("#recent-performance-summary").textContent(),
      "Last 3 assessed interviews: 2 passed, 1 missed (67%). Current pass streak: 2. 2 of these interviews predate versioned scoring.",
    );
  },
);

lobbyTest(
  "a failed report load hides the recent practice snapshot",
  async (page) => {
    failing = new Set(["/api/reports"]);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await reaches(
      page,
      () =>
        document.querySelector("#progress-summary").textContent ===
        "Could not load saved account progress.",
    );

    assert.equal(await page.locator("#recent-performance").isHidden(), true);
    assert.equal(
      await page.locator("#recent-performance-summary").textContent(),
      "",
    );
  },
);

lobbyTest(
  "an untouched lobby keeps the built-in length when the answer names none",
  async (page) => {
    const state = await lobby(page);

    // Compared against the markup rather than written here. tests/web.rs pins the
    // preselected button to the server's DEFAULT_DURATION_MIN, so asserting the
    // rendered page agrees with it ties what a candidate actually gets to the
    // server constant, without either file restating the difficulty mapping the
    // other half owns.
    assert.equal(
      state.duration,
      markupDuration(),
      "the lobby renders a different length than the markup preselects",
    );
    assert.deepEqual(state.levels, ["Medium"]);
    assert.equal(state.startDisabled, false);
  },
);

for (const [configured, medium, easy] of [
  // The operator's own length replaces the built-in forty-five.
  [30, "30", "30"],
  [60, "60", "30"],
  // Not a button: the nearest one is selected rather than none.
  [20, "30", "30"],
  [75, "60", "30"],
  // Between two buttons the nearer one wins, not the next one up.
  [35, "30", "30"],
  [50, "45", "30"],
]) {
  lobbyTest(
    `an operator default of ${configured} minutes preselects ${medium}, or ${easy} for Easy`,
    async (page) => {
      session.defaultDurationMin = configured;
      const state = await lobby(page);
      assert.equal(state.duration, medium);

      await setLevel(page, "Easy", true);
      await setLevel(page, "Medium", false);
      assert.equal((await snapshot(page)).duration, easy);
    },
  );
}

lobbyTest(
  "a restored lobby suggests again after a level was ticked by hand",
  async (page) => {
    session.defaultDurationMin = 40;
    session.maxDurationMin = 40;
    await lobby(page);
    // Ticking a level by hand skips the history-based suggestion on restore,
    // so only the session can move the length now.
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    assert.equal((await snapshot(page)).duration, "30");

    session.maxDurationMin = 60;
    await restorePage(page);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-duration].selected")?.dataset.duration ===
        "45",
    );
  },
);

lobbyTest(
  "a restored lobby leaves a length the candidate chose when the ceiling moves",
  async (page) => {
    session.maxDurationMin = 45;
    await lobby(page);
    await page.click('[data-duration="30"]');

    session.maxDurationMin = 90;
    await restorePage(page);
    // The 60 button comes back only once the restored lobby has read the new
    // ceiling, so the length below is checked after the session answered.
    await waitForEnabled(page, '[data-duration="60"]');
    assert.equal((await snapshot(page)).duration, "30");
  },
);

/// The session answers after the candidate has already acted, which is where
/// "left alone" has to hold: the latch is set before the default arrives.
const heldSession = async (page) => {
  let release;
  holdSession = new Promise((resolve) => (release = resolve));
  const requested = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/session",
  );
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await requested;
  return async () => {
    release();
    await page.waitForFunction(
      () => document.querySelector("#recommendation").textContent !== "",
    );
  };
};

lobbyTest(
  "an operator default does not overwrite a length chosen before the session answers",
  async (page) => {
    session.defaultDurationMin = 30;
    const answer = await heldSession(page);
    await page.click('[data-duration="60"]');
    await answer();
    assert.equal((await snapshot(page)).duration, "60");
  },
);

lobbyTest(
  "an operator default does not replace a remembered length",
  async (page) => {
    session.defaultDurationMin = 60;
    await page.addInitScript(
      ([key, value]) => localStorage.setItem(key, value),
      ["codetrial.interviewSettings", JSON.stringify({ durationMin: 45 })],
    );
    assert.equal((await lobby(page)).duration, "45");
  },
);

lobbyTest(
  "an operator default above the recording cap is moved down to the cap",
  async (page) => {
    // The server never sends this pair, since it holds the default to the cap
    // itself; this is the lobby's own guard.
    session.defaultDurationMin = 60;
    session.maxDurationMin = 45;
    assert.equal((await lobby(page)).duration, "45");
  },
);

lobbyTest(
  "an operator default does not overrule a problem picked before the session answers",
  async (page) => {
    session.defaultDurationMin = 60;
    const answer = await heldSession(page);
    // Programmatic, because the picker is closed and the card is hidden.
    await page.evaluate(() =>
      document.querySelector('[data-problem][data-difficulty="Easy"]').click(),
    );
    await answer();
    assert.equal(
      (await snapshot(page)).duration,
      "30",
      "the checkboxes still say Medium, which would suggest the operator's 60",
    );
  },
);

lobbyTest(
  "a start pressed before the session answers sends the length on screen",
  async (page) => {
    session.defaultDurationMin = 60;
    let release;
    holdSession = new Promise((resolve) => (release = resolve));
    // The navigation is held so the lobby that pressed Start can still be
    // watched when the late answer lands; the page reports through console.
    let leave;
    const leaving = new Promise((resolve) => (leave = resolve));
    await page.route(
      (url) => url.pathname === "/interview",
      async (route) => {
        await leaving;
        await route.continue();
      },
    );
    const rows = [];
    let applied;
    const answered = new Promise((resolve) => (applied = resolve));
    page.on("console", (message) => {
      const [kind, value] = message.text().split(" ");
      if (kind === "row") rows.push(value);
      if (kind === "status") applied();
    });
    const requested = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/session",
    );
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await requested;
    // Programmatic, because the picker is closed and the card is hidden.
    await page.evaluate(() =>
      document
        .querySelector('[data-problem][data-difficulty="Medium"]')
        .click(),
    );
    await page.evaluate(() => {
      const one = (selector) => document.querySelector(selector);
      new MutationObserver(() =>
        console.log(
          `row ${one(".duration-button.selected")?.dataset.duration}`,
        ),
      ).observe(document.body, {
        attributes: true,
        subtree: true,
        attributeFilter: ["class"],
      });
      // The account status is written by the answer, after the length.
      new MutationObserver(() => console.log("status")).observe(
        one("#account-status"),
        { childList: true, characterData: true, subtree: true },
      );
      one("#start").click();
    });
    release();
    await answered;
    leave();

    await page.waitForURL(/\/interview/);
    assert.deepEqual(
      rows.filter((row) => row !== "45"),
      [],
      "the late answer moved the row under a start already on its way",
    );
    assert.equal(new URL(page.url()).searchParams.get("duration"), "45");
  },
);

lobbyTest(
  "a start pressed before the session answers sends a length the lobby changed",
  async (page) => {
    session.defaultDurationMin = 60;
    let release;
    holdSession = new Promise((resolve) => (release = resolve));
    const requested = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/session",
    );
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await requested;
    // An Easy problem makes the row say 30, which the candidate saw, so the
    // server must grant 30 and not the 60 it would pick for a request that
    // names nothing.
    await page.evaluate(() =>
      document.querySelector('[data-problem][data-difficulty="Easy"]').click(),
    );
    await page.click("#start");
    release();

    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("duration"), "30");
  },
);

lobbyTest(
  "a start pressed before the session answers sends a length the candidate clicked",
  async (page) => {
    session.defaultDurationMin = 60;
    let release;
    holdSession = new Promise((resolve) => (release = resolve));
    const requested = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/session",
    );
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await requested;
    // Programmatic, because the picker is closed and the card is hidden.
    await page.evaluate(() =>
      document
        .querySelector('[data-problem][data-difficulty="Medium"]')
        .click(),
    );
    await page.click('[data-duration="60"]');
    await page.click("#start");
    release();

    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("duration"), "60");
  },
);

for (const [sent, clicked, duration] of [
  ["the length on screen", null, "45"],
  ["a length the candidate clicked", '[data-duration="60"]', "60"],
]) {
  lobbyTest(`a start after the session failed sends ${sent}`, async (page) => {
    session = null;
    failing = new Set(["/api/session"]);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);
    await page.evaluate(() =>
      document
        .querySelector('[data-problem][data-difficulty="Medium"]')
        .click(),
    );
    if (clicked) await page.click(clicked);
    await page.click("#start");

    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("duration"), duration);
  });
}

lobbyTest(
  "the recommendation does not move once it is on screen",
  async (page) => {
    reports = [hired("two-sum")];
    // Every write to the line, not a sample of it every thirty milliseconds. A
    // sampler misses a value that appears and is replaced inside one gap, which
    // is the shape of the bug this test is here for: recommending at load and
    // again when the fetch landed used to show two problems on most runs.
    await page.addInitScript(() => {
      window.__recommendations = [];
      // Attached to the one node, not to the document: a subtree observer on the
      // root fires across the parse of all 150 cards and costs more than the poll
      // it replaced. This runs before the document exists, so it waits for the
      // node and records whatever is already there when it arrives.
      const attach = () => {
        const line = document.querySelector("#recommendation");
        if (!line) return requestAnimationFrame(attach);
        const record = () => {
          const text = line.textContent;
          if (text && window.__recommendations.at(-1) !== text)
            window.__recommendations.push(text);
        };
        record();
        new MutationObserver(record).observe(line, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      };
      attach();
    });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    const seen = await page.evaluate(() => window.__recommendations);
    assert.equal(
      seen.length,
      1,
      `the recommendation changed under the reader: ${seen.join(" -> ")}`,
    );
  },
);

lobbyTest(
  "the lobby carries an assessed drill into the next practice session",
  async (page) => {
    reports = [focusedAttempt(EASY[0])];
    const state = await lobby(page);

    assert.equal(
      state.focus,
      "Carry forward: Test boundaries. Drill: Build a test table. Success: Predict each output.",
    );
  },
);

lobbyTest(
  "Practice this selects the exact focus without changing lobby settings",
  async (page) => {
    const selectedAttempt = focusedAttempt(EASY[0], {
      phase: "Coding",
      weaknesses: ["Automatic recurring focus", "Trace the algorithm clearly"],
    });
    selectedAttempt.payload.date = "2026-01-02T00:00:00Z";
    selectedAttempt.payload.report.improvementPlan[1].drill =
      "Trace one example";
    selectedAttempt.payload.report.improvementPlan[1].successCriterion =
      "Explain every step";

    const recurringAttempt = focusedAttempt(EASY[1], {
      weaknesses: ["Automatic recurring focus"],
    });
    recurringAttempt.payload.date = "2026-01-01T00:00:00Z";

    reports = [selectedAttempt, recurringAttempt];

    const initial = await lobby(page);
    await page.locator(".advanced-settings > summary").click();

    assert.match(
      initial.focus,
      /^Carry forward \(2 reports\): Automatic recurring focus\./,
    );

    const before = await snapshot(page);

    const editorOptions = page
      .getByRole("group", { name: "Editor options" })
      .getByRole("checkbox");

    assert.equal(await editorOptions.count(), 5);
    const beforeEditorOptions = await editorOptions.evaluateAll((inputs) =>
      inputs.map((input) => ({
        checked: input.checked,
        disabled: input.disabled,
      })),
    );

    const beforeIndent = await page.locator("#editor-indent").inputValue();

    const history = page.locator("#attempt-history");

    await history.getByRole("button", { name: "Open report" }).first().click();

    await history
      .getByRole("button", {
        name: "Practice this: Trace one example",
        exact: true,
      })
      .click();
    assert.equal(
      await history
        .getByRole("button", {
          name: "Practice this: Trace one example",
          exact: true,
        })
        .locator("xpath=..")
        .locator("[data-practice-focus-status]")
        .textContent(),
      "Set as your practice focus.",
    );
    let state = await snapshot(page);

    assert.equal(
      state.focus,
      "Selected practice focus · Coding: Trace the algorithm clearly. Drill: Trace one example. Success: Explain every step.",
    );

    assert.equal(
      await page.locator("#practice-focus-share-input").isChecked(),
      false,
      "selecting a focus must not opt the candidate into sharing it",
    );
    // Selecting another item clears the previous item's confirmation.
    const firstButton = history.getByRole("button", {
      name: "Practice this: Trace one example",
      exact: true,
    });
    const firstStatus = firstButton
      .locator("xpath=..")
      .locator("[data-practice-focus-status]");

    const secondButton = history.getByRole("button", {
      name: "Practice this: Build a test table",
      exact: true,
    });
    const secondStatus = secondButton
      .locator("xpath=..")
      .locator("[data-practice-focus-status]");

    await secondButton.click();

    assert.equal(await firstStatus.textContent(), "");
    assert.equal(
      await secondStatus.textContent(),
      "Set as your practice focus.",
    );

    await firstButton.click();

    assert.equal(await secondStatus.textContent(), "");
    assert.equal(
      await firstStatus.textContent(),
      "Set as your practice focus.",
    );

    // Choosing a focus must not change the interview configuration.
    assert.equal(state.card, before.card);
    assert.equal(state.duration, before.duration);
    assert.deepEqual(state.levels, before.levels);
    assert.equal(
      await page.getAttribute('[data-mode="coding"]', "aria-pressed"),
      "true",
    );

    assert.deepEqual(
      await editorOptions.evaluateAll((inputs) =>
        inputs.map((input) => ({
          checked: input.checked,
          disabled: input.disabled,
        })),
      ),
      beforeEditorOptions,
      "selecting a practice focus must not change editor settings",
    );

    assert.equal(
      await page.locator("#editor-indent").inputValue(),
      beforeIndent,
      "selecting a practice focus must not change indentation",
    );

    // The stored phase stays canonical, but its candidate-facing label follows
    // the surface the next interview will use.
    await page.locator('[data-mode="whiteboard"]').click();
    state = await snapshot(page);
    assert.match(state.focus, /^Selected practice focus · Trace:/);

    await page.locator('[data-mode="coding"]').click();
    state = await snapshot(page);
    assert.match(state.focus, /^Selected practice focus · Coding:/);

    // Sharing remains a separate explicit opt-in and uses the selected focus.
    await page.locator("#carry-forward > summary").click();
    await page.locator("#practice-focus-share-input").check();
    await page.click("#start");
    await page.waitForURL(/\/interview/);

    assert.equal(
      await page.evaluate(() =>
        sessionStorage.getItem("codetrial.sharedPracticeFocus"),
      ),
      "Trace the algorithm clearly",
    );
  },
);

lobbyTest(
  "a report selection reaches the lobby once and overrides Carry forward",
  async (page) => {
    reports = [focusedAttempt(EASY[0])];
    await lobby(page);
    await page.evaluate(() => {
      sessionStorage.setItem(
        "codetrial.selectedPracticeFocus",
        JSON.stringify({
          phase: "Coding",
          weakness: "Trace the algorithm",
          drill: "Trace one example",
          successCriterion: "Explain every step",
        }),
      );
    });
    const selected = await lobby(page);
    assert.equal(
      selected.focus,
      "Selected practice focus · Coding: Trace the algorithm. Drill: Trace one example. Success: Explain every step.",
    );
    assert.equal(
      await page.locator("#practice-focus-share-input").isChecked(),
      false,
    );
    assert.equal(
      await page.evaluate(() =>
        sessionStorage.getItem("codetrial.selectedPracticeFocus"),
      ),
      null,
    );
    const restored = await lobby(page);
    assert.match(restored.focus, /^Carry forward: Test boundaries/);
  },
);

lobbyTest(
  "a candidate explicitly chooses whether to share the practice focus",
  async (page) => {
    reports = [focusedAttempt(EASY[0])];
    await lobby(page);
    assert.equal(await page.locator("#practice-focus-share").isHidden(), true);
    assert.equal(await page.locator("#carry-forward").isVisible(), true);

    await page.locator("#carry-forward > summary").click();
    await page.click("#practice-focus-share-input");
    await page.click("#start");
    await page.waitForURL(/\/interview/);

    // Handed over in session storage, never the address bar, where a crafted
    // link could put its own text into the interviewer's instructions.
    assert.equal(new URL(page.url()).searchParams.get("focus"), null);
    assert.equal(
      await page.evaluate(() =>
        sessionStorage.getItem("codetrial.sharedPracticeFocus"),
      ),
      "Test boundaries",
    );
  },
);

lobbyTest(
  "loading a resume keeps the JD requirements already checked",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.fill("#grounding-jd", "Must know Rust\nMust know SQL");
    const jd = page.locator(
      '#grounding-choices input[data-group="requirements"]',
    );
    await jd.first().waitFor();
    await jd.nth(1).check();

    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("resume.pdf", "Skills: Rust, Go\nProjects\nBuilt a parser"),
    );
    await page
      .locator('#grounding-choices input[data-group="skills"]')
      .first()
      .waitFor();

    assert.deepEqual(
      await jd.evaluateAll((boxes) => boxes.map((box) => box.checked)),
      [false, true],
    );
  },
);

lobbyTest("coding only leaves the document snippets out", async (page) => {
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
  const note = page.locator("#grounding-unused");
  assert.equal(await note.isVisible(), false);

  await page.click('[data-loop="coding_only"]');
  assert.equal(await note.isVisible(), true);

  // The choice is remembered, so the next visit starts with the note.
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
  assert.equal(await note.isVisible(), true);

  await page.click('[data-loop="coding_behavioral"]');
  assert.equal(await note.isVisible(), false);

  // The same checked snippet needs consent for one loop and not the other.
  await page.fill("#grounding-jd", "Must know Rust");
  const snippet = page.locator("#grounding-choices input");
  await snippet.check();
  await page.click("#start");
  assert.match(
    await page.locator("#grounding-error").textContent(),
    /Agree to send/,
  );
  await page.click('[data-loop="coding_only"]');
  assert.equal(await page.locator("#grounding-error").textContent(), "");
  assert.equal(await snippet.isChecked(), true);
  await page.click("#start");
  await page.waitForURL("**/interview?**");
  assert.equal(
    await page.evaluate(() =>
      sessionStorage.getItem("codetrial.interview-grounding.v1"),
    ),
    null,
  );
});

/// A PDF built here rather than committed: one page per entry of `pages`, each
/// line a text-showing operator in the standard Helvetica. What matters is
/// that its text is only reachable through pdf.js, so a pass means the
/// vendored parser loaded, ran its worker and found the lines.
function pdfOf(pages, imageSize = 0) {
  // Written out as latin1 below, which keeps only the low byte of anything
  // wider: a test that used other text would get a different PDF than it wrote.
  const wide = pages
    .flat()
    .find((line) =>
      /[^\u0000-\u00ff]/.test(typeof line === "string" ? line : line.text),
    );
  if (wide) throw new Error(`pdfOf writes Latin-1 only: ${wide}`);
  const escape = (line) => line.replace(/[\\()]/g, (char) => `\\${char}`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  for (const [index, lines] of pages.entries()) {
    let content = lines
      .map((line, offset) => {
        const {
          x,
          y,
          size = 12,
          text,
        } = typeof line === "string"
          ? { x: 72, y: 720 - 16 * offset, text: line }
          : line;
        return `BT /F1 ${size} Tf ${x} ${y} Td (${escape(text)}) Tj ET`;
      })
      .join(" ");
    if (imageSize && index === 0) {
      content += ` q ${imageSize} 0 0 ${imageSize} 500 680 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID ff0000ff0000ff0000ff0000> EI Q`;
    }
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

lobbyTest(
  "a resume reads out of a PDF with the vendored pdf.js beside a pasted JD",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const asPdf = (name, pages) => ({
      name,
      mimeType: "application/pdf",
      buffer: pdfOf(pages),
    });

    await page.setInputFiles(
      "#grounding-resume",
      asPdf("resume.pdf", [
        [
          "Skills: Rust, C, Python",
          "Projects",
          "Led the (key-update) rollback fix",
          "Built a parser",
        ],
      ]),
    );
    await page
      .locator('#grounding-choices input[data-group="anchors"]')
      .nth(1)
      .waitFor();
    await page.fill("#grounding-jd", "Must know Rust\nShould know C");
    await page
      .locator('#grounding-choices input[data-group="requirements"]')
      .first()
      .waitFor();

    assert.deepEqual(await groundingText(page), [
      "Must know Rust",
      "Should know C",
      "Rust",
      "C",
      "Python",
      "Led the (key-update) rollback fix",
      "Built a parser",
    ]);
    assert.match(
      await page.locator("#grounding-resume-status").textContent(),
      /^Parsed locally/,
    );
  },
);

lobbyTest(
  "a German two-column resume offers local snippets without Skills:",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.setInputFiles("#grounding-resume", {
      name: "lebenslauf.pdf",
      mimeType: "application/pdf",
      buffer: pdfOf([
        [
          { x: 44, y: 740, text: "Alex Beispiel", size: 20 },
          { x: 44, y: 700, text: "Ausbildung", size: 14 },
          { x: 230, y: 700, text: "Berufserfahrung", size: 14 },
          { x: 44, y: 682, text: "FH Musterstadt" },
          { x: 230, y: 682, text: "Ingenieur | Beispiel GmbH" },
          { x: 465, y: 682, text: "2023 - 2025" },
          { x: 230, y: 665, text: "- Laufzeit um 50% verk\u00fcrzt" },
          { x: 240, y: 651, text: "bei gleicher Qualit\u00e4t." },
          { x: 44, y: 652, text: "Kenntnisse", size: 14 },
          { x: 44, y: 634, text: "Rust, Go" },
        ],
      ]),
    });
    await page
      .locator('#grounding-choices input[data-group="anchors"]')
      .waitFor({ timeout: 5000 });
    assert.deepEqual(await groundingText(page), [
      "Rust",
      "Go",
      "Laufzeit um 50% verk\u00fcrzt bei gleicher Qualit\u00e4t.",
    ]);
    assert.equal(
      await page.locator("#grounding-choices input:checked").count(),
      0,
    );
  },
);

lobbyTest("an indented pasted JD line continues its bullet", async (page) => {
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
  await page.fill(
    "#grounding-jd",
    [
      "Qualifications",
      "- Rust and Go",
      "  in production",
      "  with current standards",
      "  and supported versions",
      "- SQL",
    ].join("\n"),
  );
  await page
    .locator('#grounding-choices input[data-group="requirements"]')
    .first()
    .waitFor();
  assert.deepEqual(await groundingText(page), [
    "Rust and Go in production with current standards and supported versions",
    "SQL",
  ]);
});

lobbyTest(
  "resume doctor compares local findings and distinguishes an icon from a portrait",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const attempted = [];
    await page.route("**/api/documents/**", (route) => {
      attempted.push(route.request().url());
      return route.abort();
    });
    const text = [
      "Alex Example",
      "Summary",
      "Engineer focused on compilers.",
      "Education",
      "Example University",
      "Work Experience",
      "Engineer | Example Lab | Jan 2022 - Jan 2025",
      "- Improved mysql queries by 40%.",
    ];
    const panel = page.locator("#resume-doctor");
    const summary = panel.locator("#resume-doctor-summary");
    for (const [size, suggestions] of [
      [12, 0],
      [72, 1],
    ]) {
      await page.setInputFiles("#grounding-resume", {
        name: `resume-${size}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfOf([text], size),
      });
      await summary
        .filter({ hasText: `1 error, ${suggestions} suggestion` })
        .waitFor({ timeout: 5000 });
      assert.match(await summary.textContent(), /Section order not assessed/);
      assert.equal(await panel.locator("mark").textContent(), "mysql");
      assert.deepEqual(
        await panel
          .locator("#resume-doctor-findings li")
          .evaluateAll((rows) =>
            rows.map((row) => [
              row.dataset.tier,
              row.querySelector(".finding-tier").textContent,
            ]),
          ),
        [
          ["error", "Error"],
          ...Array(suggestions).fill(["suggestion", "Suggestion"]),
        ],
      );
    }
    await panel.locator("select").selectOption("experienced");
    await summary.filter({ hasText: "2 errors" }).waitFor();
    assert.doesNotMatch(await summary.textContent(), /not assessed/);
    assert.deepEqual(attempted, []);
    await page.click("#grounding-clear");
    await panel.waitFor({ state: "hidden" });
  },
);

lobbyTest(
  "resume doctor names the entry when it has no bullet to quote",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.setInputFiles("#grounding-resume", {
      name: "resume.pdf",
      mimeType: "application/pdf",
      buffer: pdfOf([
        [
          "Summary",
          "Engineer focused on compilers.",
          "Experience",
          "Research Assistant | Example University | Sep 2022 - May 2023",
          "Teaching Assistant | Example Institute | Jan 2022 - Aug 2022",
          "- Graded homework.",
          "Jan 2021 - Jun 2021",
          "Education",
          "M.S. Computing | Example University | Aug 2025 - Sep 2023",
        ],
      ]),
    });
    await page
      .locator("#resume-doctor-summary")
      .filter({ hasText: "3 errors, 1 suggestion" })
      .waitFor({ timeout: 5000 });
    assert.deepEqual(
      await page
        .locator("#resume-doctor-findings li")
        .evaluateAll((rows) =>
          rows.map((row) => [
            row.children[1].textContent,
            [...row.querySelectorAll("q")].map((quote) => quote.textContent),
          ]),
        ),
      [
        ["Add a quantified result to this entry.", ["Research Assistant"]],
        // A bullet still stands for its entry.
        ["Add a quantified result to this entry.", ["Graded homework."]],
        // Dates are all this entry has.
        ["Add a quantified result to this entry.", ["Jan 2021 - Jun 2021"]],
        ["Check the start and end dates for this entry.", ["M.S. Computing"]],
      ],
    );
  },
);

async function documentModelLobby(page) {
  await page.route("**/runtime-config.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'globalThis.CODETRIAL_DOCUMENT_RECIPIENTS = "anthropic,openai,google";',
    }),
  );
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
}

lobbyTest(
  "a checked snippet the model offered is checked again when an edit brings it back",
  async (page) => {
    await page.route("**/api/documents/jd_snippets", (route) => {
      const items = route.request().postDataJSON();
      const last = items.find(({ text }) => text.includes("number 12"));
      return route.fulfill({ json: { ids: [last.id] } });
    });
    await documentModelLobby(page);
    const jd = page.locator("#grounding-jd");
    const model = page.locator("#document-model-jd_snippets");
    // Eight requirements are offered locally; the model sees all twelve.
    const posting = (first) =>
      [
        "Requirements",
        `- ${first} in production`,
        ...Array.from(
          { length: 11 },
          (_, index) => `- Skill number ${index + 2} in production`,
        ),
      ].join("\n");
    const ranked = page
      .locator("#grounding-choices label", { hasText: "number 12" })
      .locator("input");
    const rank = async () => {
      await model.locator("button").click();
      await model
        .locator('[role="status"]')
        .filter({ hasText: "Model review complete" })
        .waitFor();
    };

    await jd.fill(posting("Rust"));
    await model.waitFor({ timeout: 5000 });
    await rank();
    await ranked.check();

    await jd.fill(posting("Go"));
    await page
      .locator("#grounding-jd-status")
      .filter({ hasText: /^Parsed locally/ })
      .waitFor();
    assert.equal(await ranked.count(), 0);
    await rank();
    assert.equal(await ranked.isChecked(), true);
  },
);

lobbyTest(
  "a snippet group that was cut says how many were found",
  async (page) => {
    await page.route("**/api/documents/jd_snippets", (route) => {
      const ids = route
        .request()
        .postDataJSON()
        .map(({ id }) => id);
      return route.fulfill({ json: { ids: ids.slice(-3) } });
    });
    await documentModelLobby(page);
    const legends = page.locator("#grounding-choices legend");
    const requirements = (count) =>
      Array.from({ length: count }, (_, index) => `- Must know tool ${index}`);
    await page.fill(
      "#grounding-jd",
      ["Requirements", ...requirements(10), "- Must know tool 0"].join("\n"),
    );
    await page.setInputFiles(
      "#grounding-resume",
      resumePdf(
        "resume.pdf",
        [
          "Skills: Rust, JS, SQL, Go, C, Java, Ruby, Swift, Kotlin",
          "Projects",
          ...Array.from({ length: 7 }, (_, index) => `- Built parser ${index}`),
        ].join("\n"),
      ),
    );
    await legends.nth(2).waitFor({ timeout: 5000 });
    // The repeated requirement is one snippet.
    assert.deepEqual(await legends.allTextContents(), [
      "JD requirements (showing 8 of 10)",
      "Resume skills (showing 8 of 9)",
      "Resume experience/project anchors (showing 6 of 7)",
    ]);

    // A model review replaces the list, so the count follows it.
    const model = page.locator("#document-model-jd_snippets");
    await model.locator("button").click();
    await model
      .locator('[role="status"]')
      .filter({ hasText: "Model review complete" })
      .waitFor();
    assert.equal(
      await legends.first().textContent(),
      "JD requirements (showing 3 of 10)",
    );

    await page.fill("#grounding-jd", requirements(8).join("\n"));
    await legends
      .filter({ hasText: /^JD requirements$/ })
      .waitFor({ timeout: 5000 });
  },
);

lobbyTest(
  "document models ask for consent per document and render only local text",
  async (page) => {
    const calls = [];
    await page.route("**/api/documents/**", (route) => {
      const request = route.request();
      const items = request.postDataJSON();
      const operation = request.url().split("/").at(-1);
      calls.push({
        operation,
        items,
        recipients: request.headers()["x-codetrial-document-recipients"],
      });
      if (operation === "doctor") {
        const item = items.find(({ text }) => text.includes("<fixture>"));
        return route.fulfill({
          json: {
            quantifiedIds: [],
            classifications: [
              {
                id: items.find(({ kind }) => kind === "unknown").id,
                kind: "publications",
              },
            ],
            findings: [
              {
                rule: "wording",
                tier: "error",
                itemIds: [item.id],
                wordIndex: 1,
                reason: "no_object",
              },
            ],
          },
        });
      }
      return route.fulfill({ json: { ids: [items.at(-1).id] } });
    });
    await documentModelLobby(page);
    await page.setInputFiles(
      "#grounding-resume",
      resumePdf(
        "resume.pdf",
        "Alex Sample\nalex@example.invalid\nSummary\nStorage engineer.\nTechnical Skills\nRust, MySQL\nProjects\n- Released <fixture> 3x faster.\n- Cut lookup latency by 40%.\nWRITING\n- A storage case study.",
      ),
    );
    await page.fill(
      "#grounding-jd",
      "Requirements\n- Rust in production\n- Go in production\nBenefits\n- Lunch",
    );
    const doctor = page.locator("#document-model-doctor");
    const snippets = page.locator("#document-model-resume_snippets");
    const jd = page.locator("#document-model-jd_snippets");
    await snippets.waitFor({ timeout: 5000 });
    await jd.waitFor({ timeout: 5000 });
    assert.deepEqual(calls, []);
    for (const control of [doctor, snippets, jd]) {
      assert.match(
        await control.locator(".document-model-notice").textContent(),
        /CodeTrial server.*Anthropic \(Claude\).*OpenAI \(Codex\).*Google \(Gemini\)/,
      );
    }
    const jdChoices = page.locator(
      '#grounding-choices input[data-group="requirements"]',
    );
    await jdChoices.first().check();
    await jd.locator("button").click();
    await jd
      .locator('[role="status"]')
      .filter({ hasText: "Model review complete" })
      .waitFor();
    assert.equal(await jdChoices.count(), 2);
    assert.equal(await jdChoices.first().isChecked(), true);
    await snippets.locator("button").click();
    await snippets
      .locator('[role="status"]')
      .filter({ hasText: "Model review complete" })
      .waitFor();
    assert.equal(
      await page
        .locator('#grounding-choices input[data-group="anchors"]')
        .count(),
      1,
    );
    assert.equal(
      await page
        .locator('#grounding-choices input[data-group="anchors"]')
        .isChecked(),
      false,
    );
    const summary = page.locator("#resume-doctor-summary");
    const experience = page.locator("#resume-doctor-group");
    await experience.selectOption("experienced");
    assert.match(await summary.textContent(), /Section order not assessed/);
    await doctor.locator("button").click();
    await doctor
      .locator('[role="status"]')
      .filter({ hasText: "Model review complete" })
      .waitFor();
    assert.doesNotMatch(await summary.textContent(), /not assessed/);
    assert.equal(
      await page.locator("#resume-doctor-findings mark").textContent(),
      "fixture",
    );
    assert.equal(
      await page.locator("#resume-doctor-findings fixture").count(),
      0,
    );
    assert.match(
      await page.locator("#resume-doctor-findings q").textContent(),
      /<fixture>/,
    );

    // An emptied JD takes its model button with it, so the old requirements
    // cannot be sent for a review of text that is gone.
    await page.fill("#grounding-jd", "");
    await jd.waitFor({ state: "hidden" });

    await page.setInputFiles(
      "#grounding-resume",
      resumePdf(
        "replacement.pdf",
        "Summary\nEngineer focused on tooling.\nProjects\n- Indexed 8 GB of logs.",
      ),
    );
    await summary.filter({ hasText: "0 errors" }).waitFor();
    assert.equal(await page.locator("#resume-doctor-findings mark").count(), 0);
    assert.equal(await experience.inputValue(), "early");

    assert.deepEqual(
      calls.map(({ operation }) => operation),
      ["jd_snippets", "resume_snippets", "doctor"],
    );
    assert.deepEqual(
      calls[0].items.map(({ text }) => text),
      ["Rust in production", "Go in production"],
    );
    assert.deepEqual(
      calls[1].items.map(({ text }) => text),
      ["Released <fixture> 3x faster.", "Cut lookup latency by 40%."],
    );
    for (const { items, recipients } of calls) {
      assert.equal(recipients, "anthropic,openai,google");
      assert.ok(
        items.every((item) => Object.keys(item).join(",") === "id,kind,text"),
      );
      assert.doesNotMatch(
        JSON.stringify(items),
        /Alex Sample|example\.invalid|MySQL|Lunch/,
      );
    }
  },
);

lobbyTest(
  "a document-model failure keeps the local grounding choices",
  async (page) => {
    await page.route("**/api/documents/jd_snippets", (route) =>
      route.fulfill({ status: 502, json: { code: "reader_unavailable" } }),
    );
    await documentModelLobby(page);
    await page.fill("#grounding-jd", "Requirements\n- Must know Go");
    const panel = page.locator("#document-model-jd_snippets");
    await panel.locator("button").click();
    await panel
      .locator('[role="status"]')
      .filter({ hasText: "could not finish" })
      .waitFor();
    assert.deepEqual(await groundingText(page), ["Must know Go"]);
    assert.equal(await panel.locator("button").isEnabled(), true);
  },
);

lobbyTest("a two-page resume is refused as a CV", async (page) => {
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.click("details.interview-context summary");
  await page.setInputFiles("#grounding-resume", {
    name: "cv.pdf",
    mimeType: "application/pdf",
    buffer: pdfOf([["Led a migration"], ["Built a parser"]]),
  });
  const status = page.locator("#grounding-resume-status");
  await status.filter({ hasText: /2 pages.*CV/ }).waitFor();
  assert.deepEqual(await groundingText(page), []);
});

lobbyTest(
  "a PDF the platform types as something else is still read",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.setInputFiles("#grounding-resume", {
      name: "resume.pdf",
      mimeType: "application/octet-stream",
      buffer: pdfOf([["Skills: Rust"]]),
    });
    await page
      .locator('#grounding-choices input[data-group="skills"]')
      .first()
      .waitFor();
    assert.deepEqual(await groundingText(page), ["Rust"]);
  },
);

lobbyTest(
  "a missing PDF reader is reported as the reader, not the file",
  async (page) => {
    failing.add("/vendor/pdfjs/pdf.min.mjs");
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("resume.pdf", "Skills: Rust"),
    );
    await reaches(page, () =>
      /reader did not load/.test(
        document.querySelector("#grounding-resume-status").textContent,
      ),
    );
    assert.match(
      await page.locator("#grounding-resume-status").textContent(),
      /reader did not load/,
    );
  },
);

lobbyTest(
  "a PDF with no text layer says so instead of offering nothing",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.setInputFiles("#grounding-resume", {
      name: "scan.pdf",
      mimeType: "application/pdf",
      buffer: pdfOf([[]]),
    });
    await reaches(page, () =>
      /selectable text/.test(
        document.querySelector("#grounding-resume-status").textContent,
      ),
    );
    assert.match(
      await page.locator("#grounding-resume-status").textContent(),
      /selectable text/,
    );
    assert.deepEqual(await groundingText(page), []);
  },
);

// pdf.js as the page imports it, wrapped to count the parses it opens and
// closes, so a test can wait until an obsolete read has had every chance to
// reach the screen.
const countedPdfjs = `
import * as pdfjs from "/vendor/pdfjs/pdf.min.mjs?uncounted";
export * from "/vendor/pdfjs/pdf.min.mjs?uncounted";
export function getDocument(source) {
  const task = pdfjs.getDocument(source);
  globalThis.pdfReadsOpened++;
  const destroy = task.destroy.bind(task);
  task.destroy = () =>
    destroy().finally(() => {
      globalThis.pdfReadsClosed++;
    });
  return task;
}`;

/// Holds the read of a file named slow.pdf until the returned function is
/// called, which resolves only once that file's parse has finished and the
/// lobby has had a turn to act on it.
async function holdSlowRead(page) {
  await page.route("**/vendor/pdfjs/pdf.min.mjs*", (route) =>
    route.request().url().endsWith("?uncounted")
      ? route.continue()
      : route.fulfill({ contentType: "text/javascript", body: countedPdfjs }),
  );
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    let done = null;
    Blob.prototype.arrayBuffer = async function () {
      if (this.name === "slow.pdf") {
        await gate;
        done = read.call(this);
        return done;
      }
      return read.call(this);
    };
    // A pdf.js already imported is the uncounted one, which never settles.
    if (
      performance
        .getEntriesByType("resource")
        .some(({ name }) => name.includes("/vendor/pdfjs/pdf.min.mjs"))
    )
      throw new Error("holdSlowRead must run before the first PDF is read");
    globalThis.pdfReadsOpened = 0;
    globalThis.pdfReadsClosed = 0;
    window.releaseSlowRead = async () => {
      const opened = globalThis.pdfReadsOpened;
      open();
      for (let wait = 0; !done && wait < 1000; wait++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      if (!done) throw new Error("the gated read never started");
      await done;
      return opened;
    };
  });
  return async () => {
    const opened = await page.evaluate(() => window.releaseSlowRead());
    assert.ok(
      await reaches(
        page,
        (before) =>
          globalThis.pdfReadsOpened > before &&
          globalThis.pdfReadsOpened === globalThis.pdfReadsClosed,
        opened,
      ),
      "the held parse never finished",
    );
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  };
}

/// A one-page resume PDF, one line of `text` per line of the page.
const resumePdf = (name, text) => ({
  name,
  mimeType: "application/pdf",
  buffer: pdfOf([text.split("\n")]),
});
const groundingText = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#grounding-choices label")].map((row) =>
      row.textContent.trim(),
    ),
  );

lobbyTest(
  "a check is forgotten once a document without its text was on screen",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const status = page.locator("#grounding-resume-status");
    const read = async (name, text) => {
      await page.setInputFiles("#grounding-resume", resumePdf(name, text));
      await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    };

    await read("a.pdf", "Skills: Python");
    await page.locator('#grounding-choices input[data-group="skills"]').check();
    await read("b.pdf", "Skills: SQL");
    await read("c.pdf", "Skills: Python");
    assert.equal(
      await page.locator("#grounding-choices input:checked").count(),
      0,
    );
  },
);

lobbyTest(
  "a JD read with no requirements forgets the checks of the one before",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const jd = page.locator("#grounding-jd");
    const status = page.locator("#grounding-jd-status");

    await jd.fill("Must know Rust");
    await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    await page
      .locator('#grounding-choices input[data-group="requirements"]')
      .check();
    await jd.fill("Benefits\n- Lunch");
    await status.filter({ hasText: /No interview snippets/ }).waitFor();
    await jd.fill("Must know Rust");
    await status.filter({ hasText: /Select only snippets/ }).waitFor();
    assert.equal(
      await page.locator("#grounding-choices input:checked").count(),
      0,
    );
  },
);

lobbyTest(
  "a slower read of an earlier resume does not replace the one picked after it",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const release = await holdSlowRead(page);

    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("slow.pdf", "Skills: Rust"),
    );
    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("resume.pdf", "Skills: SQL"),
    );
    await reaches(
      page,
      () => document.querySelector("#grounding-choices label") !== null,
    );
    await release();

    assert.deepEqual(await groundingText(page), ["SQL"]);
    assert.match(
      await page.locator("#grounding-resume-status").textContent(),
      /^Parsed locally/,
    );
  },
);

lobbyTest(
  "a resume being replaced offers none of its snippets while the next one reads",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const release = await holdSlowRead(page);
    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("resume.pdf", "Skills: Rust"),
    );
    await page.locator('#grounding-choices input[data-group="skills"]').check();

    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("slow.pdf", "Skills: SQL"),
    );
    assert.deepEqual(await groundingText(page), []);
    assert.equal(
      await page.locator("#grounding-resume-status").textContent(),
      "Reading locally...",
    );
    await release();
    await page
      .locator("#grounding-resume-status")
      .filter({ hasText: /^Parsed locally/ })
      .waitFor();
    assert.deepEqual(await groundingText(page), ["SQL"]);
  },
);

lobbyTest(
  "a pasted JD is read when typing pauses, and emptying it removes its snippets",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const jd = page.locator("#grounding-jd");
    const status = page.locator("#grounding-jd-status");

    await jd.pressSequentially("Must know Rust");
    await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    assert.deepEqual(await groundingText(page), ["Must know Rust"]);

    await jd.fill(" \n ");
    await reaches(
      page,
      () => document.querySelector("#grounding-choices label") === null,
    );
    assert.equal(await status.textContent(), "");

    await jd.fill(`Must know Rust\n${"x".repeat(64 * 1024)}`);
    await status.filter({ hasText: /64 KiB/ }).waitFor();
    assert.deepEqual(await groundingText(page), []);

    await jd.fill("Must know Go");
    await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    await page
      .locator('#grounding-choices input[data-group="requirements"]')
      .check();

    // Gone as the text changes, not when the pause ends: a Start pressed in
    // between would otherwise send a requirement the JD no longer holds.
    await jd.fill("Must know SQL");
    const offered = await groundingText(page);
    assert.ok(!offered.includes("Must know Go"), offered.join(", "));
    assert.equal(
      await page.locator("#grounding-choices input:checked").count(),
      0,
    );
    await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    assert.deepEqual(await groundingText(page), ["Must know SQL"]);
    await page.click("#grounding-clear");
    assert.equal(await jd.inputValue(), "");
    assert.deepEqual(await groundingText(page), []);
  },
);

lobbyTest(
  "an edited JD keeps the checks of the requirements it still holds",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const jd = page.locator("#grounding-jd");
    const status = page.locator("#grounding-jd-status");
    const requirement = (text) =>
      page
        .locator("#grounding-choices label", { hasText: text })
        .locator("input");
    const read = async (text) => {
      await jd.fill(text);
      await status.filter({ hasText: /^Parsed locally/ }).waitFor();
    };

    await read("Must know Rust\nMust know Go");
    await requirement("Must know Go").check();
    await read("Must know Rust\nMust know Go\nMust know SQL");
    assert.equal(await requirement("Must know Go").isChecked(), true);
    assert.equal(await requirement("Must know Rust").isChecked(), false);
    assert.equal(await requirement("Must know SQL").isChecked(), false);

    // Unchecked stays unchecked, and Clear forgets every check.
    await requirement("Must know Go").uncheck();
    await read("Must know Go");
    assert.equal(await requirement("Must know Go").isChecked(), false);
    await requirement("Must know Go").check();
    await page.click("#grounding-clear");
    await read("Must know Go");
    assert.equal(await requirement("Must know Go").isChecked(), false);
  },
);

lobbyTest(
  "a resume still reading when grounding is cleared stays cleared",
  async (page) => {
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    const release = await holdSlowRead(page);

    await page.setInputFiles(
      "#grounding-resume",
      resumePdf("slow.pdf", "Skills: Rust, Go\nProjects\nBuilt a parser"),
    );
    await page.click("#grounding-clear");
    await release();

    assert.deepEqual(await groundingText(page), []);
    assert.equal(
      await page.locator("#grounding-resume-status").textContent(),
      "",
    );
  },
);

lobbyTest(
  "a manually selected problem still receives the arriving practice focus",
  async (page) => {
    reports = [focusedAttempt(EASY[0])];
    const release = await heldLobby(page);
    await page.evaluate((problemId) => {
      document.querySelector(`[data-problem="${problemId}"]`).click();
    }, MEDIUM[0]);
    release();
    await reaches(
      page,
      () => !document.querySelector("#practice-focus").hidden,
    );

    const state = await snapshot(page);
    assert.equal(
      state.card,
      MEDIUM[0],
      "the history must not replace the candidate's selection",
    );
    assert.match(state.focus, /Carry forward: Test boundaries/);
  },
);

lobbyTest(
  "start cannot fire before there is a problem to start",
  async (page) => {
    // Held open, so this is the pre-history state however slow the machine is,
    // rather than a snapshot hoping to beat a timer.
    const release = await heldLobby(page);

    const early = await snapshot(page);
    assert.equal(
      early.card,
      null,
      "a problem was chosen before the reports arrived",
    );
    assert.equal(
      early.startDisabled,
      true,
      "start was live with no problem behind it",
    );

    release();
    await awaitReady(page);
    const settled = await snapshot(page);
    assert.equal(settled.startDisabled, false);
    assert.ok(settled.card, "nothing was recommended");
  },
);

lobbyTest(
  "the start button ships the problem and length that are on screen",
  async (page) => {
    const state = await lobby(page);
    await page.click("#start");
    await page.waitForURL(/\/interview/);

    const query = new URL(page.url()).searchParams;
    // The page name, which is what the address bar shows, and not the id.
    assert.equal(query.get("problem"), state.card);
    assert.notEqual(query.get("problem"), "two-sum");
    assert.equal(query.get("duration"), state.duration);
    assert.equal(query.get("focus"), null);
    assert.equal(
      await page.evaluate(() =>
        sessionStorage.getItem("codetrial.sharedPracticeFocus"),
      ),
      null,
      "a focus is shared only after an explicit choice",
    );
  },
);

lobbyTest(
  "published problem names stay hidden until the candidate asks, and the choice is kept",
  async (page) => {
    await lobby(page);
    const visibleSources = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll(".problem-source")].filter(
            (source) => !source.hidden,
          ).length,
      );
    assert.equal(
      await visibleSources(),
      0,
      "a published name is on screen by default",
    );
    const sourceCount = await page.evaluate(
      () => document.querySelectorAll(".problem-source").length,
    );
    assert.equal(
      sourceCount,
      await page.evaluate(
        () => document.querySelectorAll(".problem-card").length,
      ),
      "every picker card has one source slot",
    );
    const namedSourceCount = Object.values(
      JSON.parse(read("web/problem-pages.json")),
    ).filter((entry) => entry.source).length;

    await page.evaluate(() => {
      document.querySelector(".problem-picker").open = true;
    });
    await page.check("#show-sources");
    // The names arrive with the map, fetched on the first request for them.
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll(".problem-source")].filter(
          (source) => !source.hidden,
        ).length === count,
      namedSourceCount,
    );
    assert.match(
      await page
        .locator(`[data-problem="${pageOf("two-sum")}"] .problem-source`)
        .textContent(),
      /LeetCode: 1\. Two Sum/,
    );
    // The recommendation still names the scenario only.
    assert.doesNotMatch(
      await page.locator("#recommendation").textContent(),
      /LeetCode:/,
    );

    await lobby(page);
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll(".problem-source")].filter(
          (source) => !source.hidden,
        ).length === count,
      namedSourceCount,
    );
  },
);

lobbyTest(
  "the lobby never suggests a length past its own default",
  async (page) => {
    // Half of the recording-safety property, and the half a browser can actually
    // see. The other half is a `const` assertion in src/config.rs holding
    // DEFAULT_DURATION_MIN at or below DEFAULT_RECORDING_MAX_MINUTES, so a
    // suggestion inside the default is inside what a default deployment records. Naming the default length "the cap"
    // here would be wrong: the two are separate environment variables and equal
    // only by their defaults. The sixty minute button stays reachable either way;
    // it just has to be a click rather than something the lobby chooses.
    const ceiling = Number(markupDuration());
    await lobby(page);

    for (const level of ["Easy", "Medium", "Hard"]) {
      for (const other of ["Easy", "Medium", "Hard"]) {
        await setLevel(page, other, other === level);
      }
      const suggested = Number((await snapshot(page)).duration);
      assert.ok(
        suggested <= ceiling,
        `${level} suggests ${suggested} minutes, past the ${ceiling} the lobby defaults to`,
      );
    }
  },
);

lobbyTest(
  "the picker shows the levels that are checked and no others",
  async (page) => {
    await lobby(page);

    const medium = (await snapshot(page)).visibleCards;
    await setLevel(page, "Hard", true);
    const both = (await snapshot(page)).visibleCards;
    await setLevel(page, "Medium", false);
    const hard = (await snapshot(page)).visibleCards;

    assert.ok(hard > 0, "checking Hard hid every problem");
    assert.ok(medium > hard, "Medium is not a different set from Hard");
    assert.equal(
      both,
      medium + hard,
      "checking both levels is not the union of them",
    );

    // The check that matters: no card from an unchecked level is on screen.
    const shown = await page.evaluate(() =>
      [...document.querySelectorAll(".problem-card")]
        .filter((card) => !card.hidden)
        .map((card) => card.dataset.difficulty),
    );
    assert.deepEqual([...new Set(shown)], ["Hard"]);
  },
);

lobbyTest(
  "choosing a problem by hand keeps the filter and the length the candidate set",
  async (page) => {
    await lobby(page);

    await setLevel(page, "Hard", true);
    await page.click('[data-duration="60"]');
    const before = await snapshot(page);
    assert.deepEqual(before.levels, ["Medium", "Hard"]);
    assert.equal(before.duration, "60");

    await toggleProblemPicker(page);
    await page.click(`[data-problem="${pageOf("candy")}"]`);
    const after = await snapshot(page);

    assert.equal(after.card, pageOf("candy"));
    assert.equal(
      after.pressed,
      pageOf("candy"),
      "the selection is a border colour and nothing else",
    );
    // And every other card says it is not pressed, rather than saying nothing:
    // one pressed button among 149 plain ones does not read as a choice.
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelectorAll(".problem-card:not([aria-pressed])").length,
      ),
      0,
      "cards nobody selected carry no pressed state at all",
    );
    assert.deepEqual(
      after.levels,
      ["Medium", "Hard"],
      "picking a card rewrote the difficulty filter",
    );
    assert.equal(
      after.duration,
      "60",
      "picking a card discarded the length the candidate chose",
    );
  },
);

lobbyTest(
  "Random problem restores automatic selection and can draw again",
  async (page) => {
    await lobby(page);
    await setLevel(page, "Hard", true);
    await page.click('[data-duration="60"]');
    await toggleProblemPicker(page);
    const eligible = await page
      .locator(".problem-card:not([hidden])")
      .evaluateAll((cards) => cards.map((card) => card.dataset.problem));
    await page.click(`[data-problem="${eligible[0]}"]`);
    await page.evaluate(() => {
      Math.random = () => 0;
    });
    await page.click("#random-problem");
    const first = await snapshot(page);
    const title = await page
      .locator(`[data-problem="${first.card}"] .problem-title`)
      .textContent();
    assert.equal(
      first.note,
      `Selected problem: ${title} (${(await cardInfo(page, first.card)).level}).`,
    );
    assert.equal(first.card, eligible[1]);
    assert.deepEqual(first.levels, ["Medium", "Hard"]);
    assert.equal(first.duration, "60");
    await restore(page);
    await awaitReady(page);
    assert.equal((await snapshot(page)).card, first.card);
    // Selection scrolls the page; compare document positions, not the viewport.
    const bounds = (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y: y + window.scrollY, width, height };
    };
    const button = await page.locator("#random-problem").evaluate(bounds);
    const recommendation = await page
      .locator("#recommendation")
      .evaluate(bounds);
    assert.ok(
      recommendation.y >= button.y + button.height,
      JSON.stringify({ button, recommendation }),
    );

    await page.click("#random-problem");
    const second = await snapshot(page);
    assert.equal(second.card, eligible[0]);
    assert.deepEqual(
      await page.locator("#random-problem").evaluate(bounds),
      button,
    );
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("problem"), second.card);
  },
);

lobbyTest(
  "a drawn problem survives a difficulty change that still includes it",
  async (page) => {
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await lobby(page);
    await page.click("#random-problem");
    const drawn = await snapshot(page);
    const level = (await cardInfo(page, drawn.card)).level;

    const others = ["Easy", "Medium", "Hard"].filter((name) => name !== level);
    for (const other of others) {
      await setLevel(page, other, true);
      assert.equal(
        (await snapshot(page)).card,
        drawn.card,
        `checking ${other} redrew a problem it did not hide`,
      );
    }
    // Returning from the media preflight re-runs the recommendation, and the
    // roll that drew this problem names a different one under the new filter.
    await restore(page);
    await awaitReady(page);
    assert.equal(
      (await snapshot(page)).card,
      drawn.card,
      "a kept problem moved when the page was restored",
    );
    await setLevel(page, others[0], false);
    assert.equal(
      (await snapshot(page)).card,
      drawn.card,
      `unchecking ${others[0]} redrew a problem it did not hide`,
    );

    await setLevel(page, level, false);
    const redrawn = await snapshot(page);
    assert.notEqual(redrawn.card, drawn.card, "a hidden problem stayed picked");
    const info = await cardInfo(page, redrawn.card);
    assert.equal(info.level, others[1]);
    assert.equal(info.hidden, false);
  },
);

// Widening the filter keeps the card on screen, but it was drawn from the
// reports in hand, so refreshed ones that pass it decide again. The usual order
// widens before leaving for the interview; the other widens inside the reload,
// while the reports in hand still belong to the page before the candidate left.
for (const [when, widenFirst] of [
  ["before the interview", true],
  ["while the history reloads", false],
]) {
  lobbyTest(
    `a drawn problem kept ${when} is redrawn from the history it comes back to`,
    async (page) => {
      const shown = (await lobby(page)).card;
      const widen = async () => {
        await setLevel(page, "Hard", true);
        assert.equal((await snapshot(page)).card, shown);
      };

      if (widenFirst) await widen();
      const release = holdHistory();
      reports = [hired(shown)];
      await restore(page);
      if (!widenFirst) await widen();

      release();
      await awaitReady(page);
      assert.notEqual(
        (await snapshot(page)).card,
        shown,
        "a problem the refreshed history passed stayed recommended",
      );
    },
  );
}

lobbyTest(
  "Random problem waits for history on load and browser restore",
  async (page) => {
    const random = page.locator("#random-problem");
    const release = await heldLobby(page);
    try {
      assert.equal(await random.isDisabled(), true);
      assert.equal(
        await random.evaluate((button) => getComputedStyle(button).cursor),
        "not-allowed",
      );
    } finally {
      release();
    }
    await awaitReady(page);
    assert.equal(await random.isEnabled(), true);
    assert.equal(
      await random.evaluate((button) => getComputedStyle(button).cursor),
      "pointer",
    );

    const releaseRestore = holdHistory();
    try {
      await restore(page);
      assert.equal(await random.isDisabled(), true);
      assert.equal(
        await random.evaluate((button) => getComputedStyle(button).cursor),
        "not-allowed",
      );
    } finally {
      releaseRestore();
    }
    await awaitReady(page);
    assert.equal(await random.isEnabled(), true);
    assert.equal(
      await random.evaluate((button) => getComputedStyle(button).cursor),
      "pointer",
    );
  },
);

lobbyTest(
  "a random draw hides an out-of-filter legacy retry and updates its suggested duration",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    reports[0].payload.date = new Date().toISOString();
    await lobby(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const before = await snapshot(page);
    assert.equal(before.duration, "30");
    assert.equal((await cardInfo(page, EASY[0])).hidden, false);
    await page.click("#random-problem");
    const after = await snapshot(page);
    assert.equal((await cardInfo(page, EASY[0])).hidden, true);
    assert.equal((await cardInfo(page, after.card)).level, "Medium");
    assert.deepEqual(after.levels, before.levels);
    assert.equal(after.duration, "45");
  },
);

for (const first of [0, 1]) {
  lobbyTest(
    `overlapping history loads ignore the old response when load ${first} finishes first`,
    async (page) => {
      await page.addInitScript(queueHistory);
      await page.goto(`${base}/`);
      await page.waitForFunction(() => window.pendingHistory.length === 1);
      await restore(page);
      await page.waitForFunction(() => window.pendingHistory.length === 2);
      let latestDone = false;
      for (const index of [first, 1 - first]) {
        await page.evaluate(
          async ([index, reports]) => {
            window.pendingHistory[index](reports);
            await new Promise(requestAnimationFrame);
          },
          [index, [savedAttempt(index === 0 ? EASY[0] : MEDIUM[0])]],
        );
        latestDone ||= index === 1;
        assert.equal(await page.isDisabled("#random-problem"), !latestDone);
        assert.equal(
          (await snapshot(page)).card,
          latestDone ? MEDIUM[0] : null,
        );
      }
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${MEDIUM[1]}"]`);
      assert.equal((await snapshot(page)).card, MEDIUM[1]);
      await page.click("#random-problem");
      const drawn = await snapshot(page);
      assert.notEqual(drawn.card, MEDIUM[1]);
      assert.equal((await cardInfo(page, drawn.card)).level, "Medium");
      assert.doesNotMatch(drawn.note, /Review due/);
      await page.click("#random-problem");
      assert.notEqual((await snapshot(page)).card, drawn.card);
    },
  );
}

lobbyTest(
  "an explicit length survives everything that would otherwise suggest one",
  async (page) => {
    await lobby(page);

    await page.click('[data-duration="60"]');
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    assert.equal(
      (await snapshot(page)).duration,
      "60",
      "a suggestion overrode an explicit choice",
    );
  },
);

lobbyTest(
  "the last difficulty cannot be unchecked into an empty lobby",
  async (page) => {
    const before = await lobby(page);

    await setLevel(page, "Medium", false);
    const state = await snapshot(page);
    assert.deepEqual(
      state.levels,
      ["Medium"],
      "the lobby was left filtering on nothing",
    );
    // The box goes back, so nothing about what is on offer moved and the
    // recommendation must not move either. Rerolling on the way through swapped
    // it for a different problem at the same level, which reads as the lobby
    // changing its mind on its own.
    assert.equal(
      state.card,
      before.card,
      "a rejected uncheck rerolled the recommendation",
    );
    assert.equal(state.note, before.note);
    assert.ok(state.card, "unchecking the last level left no problem to start");
    assert.ok(state.visibleCards > 0, "the picker was left with nothing in it");
    assert.equal(state.startDisabled, false);
    assert.equal(
      (await cardInfo(page, state.card)).hidden,
      false,
      "the surviving selection is a card nobody can see",
    );
  },
);

lobbyTest(
  "history saved on this device under published ids still counts as passed",
  async (page) => {
    // An earlier build saved the published id. The lobby renames it through the
    // page map, fetched because such an entry is there; unrenamed, the ids match
    // no card, so the streak has no level and the lobby stays put. Account
    // history arrives renamed by the server, so this is the device's own copy.
    session = { signedIn: false };
    await page.addInitScript(
      (entries) => {
        if (!localStorage.getItem("codetrial_history")) {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }
      },
      ["jump-game", "gas-station"].map((problemId, index) => ({
        problemId,
        date: `2026-01-0${index + 1}T00:00:00Z`,
        report: { decision: "HIRE" },
      })),
    );
    const state = await lobby(page);
    assert.match(state.note, /passed your last two Medium problems/);
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("codetrial_history")),
    );
    assert.deepEqual(
      saved.map((entry) => entry.problemId).sort(),
      MEDIUM.slice().sort(),
      "renamed in place",
    );
    assert.deepEqual(state.levels, ["Hard"]);
  },
);

lobbyTest(
  "short local history remains visible when full reports exceed the review budget",
  async (page) => {
    session = { signedIn: false };
    await page.addInitScript((problemId) => {
      const entries = Array.from({ length: 20 }, (_, index) => ({
        ...(index < 10 ? { id: `attempt-${index}` } : {}),
        problemId,
        problemTitle: "Two Sum",
        date: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        report: { decision: "HIRE", summary: "x".repeat(20_000) },
      }));
      localStorage.setItem("codetrial_history", JSON.stringify(entries));
    }, EASY[0]);

    await lobby(page);
    await page
      .getByLabel("Attempts per page", { exact: true })
      .selectOption("20");
    assert.equal(
      await page.getByRole("button", { name: "Open report" }).count(),
      20,
    );
  },
);

lobbyTest(
  "a lobby with no old history never fetches the published names",
  async (page) => {
    const fetched = [];
    page.on("request", (request) =>
      fetched.push(new URL(request.url()).pathname),
    );
    reports = [hired(EASY[0])];
    await lobby(page);
    assert.ok(
      !fetched.includes("/problem-pages.json"),
      "the map was fetched without a reason",
    );
    const index = await page.content();
    assert.doesNotMatch(index, /data-problem="two-sum"|LeetCode: 1\. Two Sum/);
  },
);

lobbyTest(
  "opening a saved report fetches and shows its original problem",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    const fetched = [];
    page.on("request", (request) =>
      fetched.push(new URL(request.url()).pathname),
    );
    await lobby(page);
    assert.ok(!fetched.includes("/problem-pages.json"));

    const history = page.locator("#attempt-history");
    assert.equal(
      await history.locator(".report-original-problem").textContent(),
      "",
    );
    await history.getByRole("button", { name: "Open report" }).click();
    const link = history.getByRole("link", {
      name: "1. Two Sum",
      exact: true,
    });
    await link.waitFor();
    assert.equal(
      await link.getAttribute("href"),
      "https://leetcode.com/problems/two-sum/",
    );
    assert.equal(
      fetched.filter((path) => path === "/problem-pages.json").length,
      1,
    );
  },
);

lobbyTest(
  "a problem already passed is not what gets recommended",
  async (page) => {
    // Passed one Hard and missed another, so the streak has no opinion and the
    // only thing under test is the exclusion.
    reports = [hired(HARD[0]), missed(HARD[1])];
    await lobby(page);
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);

    const state = await snapshot(page);
    // Assert there is a real, visible Hard pick before asserting which one it is
    // not: "not the passed problem" is also true of no problem at all.
    assert.ok(state.card, "nothing was recommended");
    assert.equal(state.startDisabled, false);
    const picked = await cardInfo(page, state.card);
    assert.equal(picked.level, "Hard");
    assert.equal(
      picked.hidden,
      false,
      "the recommendation is a card the filter hides",
    );
    assert.notEqual(
      state.card,
      HARD[0],
      "a problem the candidate passed came back",
    );
  },
);

lobbyTest(
  "a completed problem returns with a due-review explanation",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);

    const state = await snapshot(page);
    assert.equal(state.card, EASY[0]);
    assert.match(state.note, /Review due after 1 day/);
  },
);

lobbyTest(
  "a saved report reopens and collapses from the lobby",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    reports[0].payload.report.debrief = {
      approach: "Use a map to find the complement in linear time.",
    };
    await lobby(page);
    const history = page.locator("#attempt-history");
    const report = history.locator(".report-card");
    const toggle = history.getByRole("button", {
      name: /^(Open|Collapse) report$/,
    });
    assert.equal(await toggle.textContent(), "Open report");
    assert.equal(await report.isVisible(), false);

    await toggle.click();
    assert.equal(await toggle.textContent(), "Collapse report");
    assert.equal(await report.isVisible(), true);
    const finalCode = report
      .locator("details")
      .filter({ hasText: "Your final code" });
    assert.equal(await finalCode.evaluate((node) => node.open), false);
    await finalCode.locator("summary").click();
    assert.equal(await finalCode.evaluate((node) => node.open), true);
    const debrief = report
      .locator("details")
      .filter({ hasText: "What the interviewer held back" });
    assert.equal(await debrief.evaluate((node) => node.open), false);
    await debrief.locator("summary").click();
    assert.equal(await debrief.evaluate((node) => node.open), true);

    await toggle.click();
    assert.equal(await toggle.textContent(), "Open report");
    assert.equal(await report.isVisible(), false);

    await toggle.click();
    assert.equal(await toggle.textContent(), "Collapse report");
    assert.equal(await report.count(), 1);
    assert.equal(await report.isVisible(), true);
    assert.equal(await finalCode.evaluate((node) => node.open), true);
    assert.equal(await debrief.evaluate((node) => node.open), true);
    assert.equal(
      await history.locator(".report-actions, #download-report, #done").count(),
      0,
    );
  },
);

for (const storage of ["account", "device"]) {
  lobbyTest(
    `saved ${storage} attempt labels distinguish local times on the same day`,
    async (page) => {
      const entries = ["2026-01-01T16:15:00Z", "2026-01-02T10:30:00Z"].map(
        (date, index) => ({
          id: `attempt-${index}`,
          problemId: EASY[0],
          problemTitle: "Same problem",
          language: "python",
          date,
          report: { decision: "HIRE" },
        }),
      );
      if (storage === "account") {
        reports = entries.map((payload) => ({ id: payload.id, payload }));
      } else {
        session = { signedIn: false };
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, entries);
      }
      await lobby(page);
      const times = ["Jan 2, 2026, 6:30 PM", "Jan 2, 2026, 12:15 AM"];
      const rows = page.locator("#attempt-history > li");
      assert.deepEqual(
        await rows.locator(":scope > p").allTextContents(),
        times.map(
          (when) =>
            `${when} · Same problem · Difficulty not recorded · Python · HIRE`,
        ),
      );
      for (const [index, when] of times.entries()) {
        const row = rows.nth(index);
        for (const name of [
          `Download report (.md) for Same problem, ${when}`,
          `Delete the ${when} report for Same problem`,
        ]) {
          assert.equal(
            await row.getByRole("button", { name, exact: true }).count(),
            1,
          );
        }
      }
    },
    { timezoneId: "Asia/Taipei", locale: "en-US" },
  );
}

for (const storage of ["account", "device"]) {
  lobbyTest(
    `saved ${storage} reports download their own markdown with local timestamps`,
    async (page) => {
      const cases = [
        {
          report: { decision: "HIRE", codingScore: 81 },
          language: "python",
          verdict: "HIRE",
          heading: "Python",
        },
        {
          report: { decision: "NO_HIRE", codingScore: 42 },
          language: "javascript",
          verdict: "NO HIRE",
          heading: "JavaScript",
        },
        {
          report: {},
          language: "unknown-language",
          verdict: null,
          heading: "not recorded",
        },
        {
          report: { incomplete: true, decision: "HIRE" },
          verdict: null,
          heading: "not recorded",
        },
      ];
      const entries = cases.map((item, index) => ({
        problemId: EASY[0],
        problemTitle: "Saved report",
        date: `2026-01-01T${17 + index}:30:00Z`,
        language: item.language,
        report: { ...item.report, summary: `Stored summary ${index}` },
      }));
      if (storage === "account") {
        reports = entries.map((payload) => ({ payload }));
      } else {
        session = { signedIn: false };
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, entries);
      }
      await lobby(page);
      const history = page.locator("#attempt-history");
      assert.equal(await history.locator("[data-copy-code]").count(), 0);
      assert.equal(
        await history.getByRole("button", { name: /^Download report/ }).count(),
        cases.length,
      );
      for (const [index, item] of cases.entries()) {
        const when = `1/2/2026, ${index + 1}:30:00 AM`;
        const button = history.getByRole("button", {
          name: `Download report (.md) for Saved report, Jan 2, 2026, ${index + 1}:30 AM`,
          exact: true,
        });
        const downloading = page.waitForEvent("download");
        await button.click();
        const download = await downloading;
        assert.equal(await download.failure(), null);
        assert.equal(
          download.suggestedFilename(),
          `interview-report-${EASY[0]}-2026-01-02-0${index + 1}3000.md`,
        );
        const chunks = [];
        for await (const chunk of await download.createReadStream())
          chunks.push(chunk);
        const markdown = Buffer.concat(chunks).toString("utf8");
        assert.ok(
          markdown.startsWith(`# Interview Report - Saved report\n_${when}_`),
        );
        assert.ok(
          markdown.includes(
            String.raw`Original problem: [1\. Two Sum](https://leetcode.com/problems/two-sum/)`,
          ),
        );
        assert.ok(markdown.includes(`Stored summary ${index}`));
        assert.ok(
          markdown.includes(
            `## Final code (${item.heading})\n(final code was not saved)`,
          ),
        );
        assert.match(
          markdown,
          /## Conversation transcript\n\(transcript was not saved\)/,
        );
        assert.doesNotMatch(
          markdown,
          /```|no speech captured|editor was empty/,
        );
        if (item.verdict) {
          assert.ok(markdown.includes(`## Verdict: ${item.verdict}\n`));
          assert.ok(
            markdown.includes(`| Coding | ${item.report.codingScore} / 100 |`),
          );
        } else {
          assert.match(markdown, /## No evaluation/);
          assert.doesNotMatch(
            markdown,
            /## Verdict:|Judged against|\/ 100|Hints used/,
          );
        }
      }
    },
    { timezoneId: "Asia/Taipei", locale: "en-US", acceptDownloads: true },
  );
}

/// Names every report the page asks the browser to save, at the moment it
/// asks, so a test can say exactly which files one click produced rather than
/// waiting for download events that may still be on their way.
const recordDownloadNames = (page) =>
  page.addInitScript(() => {
    window.downloadNames = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) window.downloadNames.push(this.download);
      return click.call(this);
    };
  });
const takeDownloadNames = async (page, count = 0) => {
  await waitForEnabled(page, "#attempt-download-selected");
  // Report exports may still be waiting for the optional problem map.
  if (count)
    await page.waitForFunction(
      (count) => window.downloadNames.length >= count,
      count,
    );
  return page.evaluate(() => window.downloadNames.splice(0).sort());
};

for (const storage of ["account", "device"]) {
  lobbyTest(
    `saved ${storage} reports download the ticked ones as their own markdown`,
    async (page) => {
      const reportsSaved = [
        { decision: "HIRE", codingScore: 81 },
        { decision: "NO_HIRE", codingScore: 42 },
        { incomplete: true, decision: "HIRE" },
      ];
      const entries = reportsSaved.map((report, index) => ({
        problemId: EASY[0],
        problemTitle: "Saved report",
        date: `2026-01-01T${17 + index}:30:00Z`,
        language: "python",
        report: { ...report, summary: `Stored summary ${index}` },
      }));
      if (storage === "account") {
        reports = entries.map((payload) => ({ payload }));
      } else {
        session = { signedIn: false };
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, entries);
      }
      await recordDownloadNames(page);
      await lobby(page);
      const history = page.locator("#attempt-history");
      const boxes = history.getByRole("checkbox");
      const toggle = page.locator("#attempt-select-all");
      const downloadSelected = page.locator("#attempt-download-selected");
      const note = page.locator("#attempt-download-note");
      const when = (index) => `Jan 2, 2026, ${index + 1}:30 AM`;
      const box = (index) =>
        history.getByRole("checkbox", { name: `${when(index)} · ` });
      const filename = (index) =>
        `interview-report-${EASY[0]}-2026-01-02-0${index + 1}3000.md`;
      const text = async (download) => {
        const chunks = [];
        for await (const chunk of await download.createReadStream())
          chunks.push(chunk);
        return Buffer.concat(chunks).toString("utf8");
      };

      assert.equal(await boxes.count(), reportsSaved.length);
      for (const box of await boxes.all()) assert.ok(await box.isChecked());
      assert.equal(await toggle.textContent(), "Deselect all");
      assert.equal(
        await downloadSelected.textContent(),
        "Download selected (3)",
      );

      // The description is the checkbox's label, so clicking the text toggles.
      await history.locator("label", { hasText: when(1) }).click();
      assert.equal(await box(1).isChecked(), false);
      assert.equal(await toggle.textContent(), "Select all");
      assert.equal(
        await downloadSelected.textContent(),
        "Download selected (2)",
      );

      const batch = new Map();
      let onDownload;
      let timer;
      const arrived = new Promise((resolve, reject) => {
        onDownload = (download) => {
          batch.set(download.suggestedFilename(), download);
          if (batch.size === 2) resolve();
        };
        // node:test has no default timeout, so a download that never starts
        // fails here with what did arrive instead of hanging the suite.
        timer = setTimeout(() => {
          const names = [...batch.keys()].join(", ") || "none";
          reject(new Error(`only these downloads arrived: ${names}`));
        }, 10_000);
      });
      page.on("download", onDownload);
      try {
        await downloadSelected.click();
        assert.deepEqual(await takeDownloadNames(page, 2), [
          filename(0),
          filename(2),
        ]);
        assert.equal(
          await note.textContent(),
          "Your browser may ask to allow multiple downloads from this page. If only the first file arrived, allow automatic downloads for this site in the browser's site settings and try again.",
        );
        await arrived;
      } finally {
        clearTimeout(timer);
        page.off("download", onDownload);
      }

      // The batch reuses the row's own download, so each file it writes is the
      // one that row's button writes, an incomplete report included.
      for (const index of [0, 2]) {
        const downloading = page.waitForEvent("download");
        await history
          .getByRole("button", {
            name: `Download report (.md) for Saved report, ${when(index)}`,
            exact: true,
          })
          .click();
        const single = await downloading;
        assert.equal(single.suggestedFilename(), filename(index));
        const markdown = await text(single);
        assert.ok(markdown.includes(`Stored summary ${index}`));
        assert.equal(await text(batch.get(filename(index))), markdown);
      }
      await takeDownloadNames(page);

      await toggle.click();
      for (const box of await boxes.all()) assert.ok(await box.isChecked());
      assert.equal(await toggle.textContent(), "Deselect all");
      assert.equal(
        await downloadSelected.textContent(),
        "Download selected (3)",
      );

      await toggle.click();
      for (const box of await boxes.all())
        assert.equal(await box.isChecked(), false);
      assert.equal(await toggle.textContent(), "Select all");
      assert.equal(
        await downloadSelected.textContent(),
        "Download selected (0)",
      );
      assert.equal(await downloadSelected.isDisabled(), true);
    },
    { timezoneId: "Asia/Taipei", locale: "en-US", acceptDownloads: true },
  );
}

lobbyTest(
  "a filtered attempt list keeps its ticks and downloads only what it shows",
  async (page) => {
    reports = [
      namedAttempt("a", "python", 1),
      namedAttempt("b", "cpp", 2),
      namedAttempt("c", "python", 3),
    ];
    await recordDownloadNames(page);
    await lobby(page);
    const box = (id) =>
      page.getByRole("checkbox", { name: ` · Attempt ${id} · ` });
    const toggle = page.locator("#attempt-select-all");
    const downloadSelected = page.locator("#attempt-download-selected");
    const note = page.locator("#attempt-download-note");
    const filename = (day) =>
      `interview-report-${EASY[0]}-2026-01-0${day}-080000.md`;

    await box("a").uncheck();
    await page.selectOption("#progress-language", "python");
    assert.equal(await box("a").isChecked(), false);
    assert.equal(await box("c").isChecked(), true);
    assert.equal(await toggle.textContent(), "Select all");
    assert.equal(await downloadSelected.textContent(), "Download selected (1)");
    await downloadSelected.click();
    assert.deepEqual(await takeDownloadNames(page, 1), [filename(3)]);
    // One file is one download, which no browser asks about.
    assert.equal(await note.textContent(), "");

    await page.selectOption("#progress-language", "cpp");
    assert.equal(await box("b").isChecked(), true);
    assert.equal(await toggle.textContent(), "Deselect all");
    await downloadSelected.click();
    assert.deepEqual(await takeDownloadNames(page, 1), [filename(2)]);
    await toggle.click();
    assert.equal(await box("b").isChecked(), false);
    assert.equal(await downloadSelected.isDisabled(), true);

    await page.selectOption("#progress-language", "all");
    assert.equal(await box("a").isChecked(), false);
    assert.equal(await box("b").isChecked(), false);
    assert.equal(await box("c").isChecked(), true);
    assert.equal(await toggle.textContent(), "Select all");
    assert.equal(await downloadSelected.textContent(), "Download selected (1)");
    // Some ticked is not all ticked, so the toggle ticks the rest.
    await toggle.click();
    for (const id of ["a", "b", "c"])
      assert.equal(await box(id).isChecked(), true);
    assert.equal(await downloadSelected.textContent(), "Download selected (3)");
  },
  { timezoneId: "Asia/Taipei", locale: "en-US" },
);

lobbyTest(
  "more than five shown and ticked reports ask before downloading",
  async (page) => {
    reports = [
      namedAttempt("a", "python", 1),
      namedAttempt("b", "python", 2),
      namedAttempt("c", "python", 3),
      namedAttempt("d", "python", 4),
      namedAttempt("e", "python", 5),
      namedAttempt("f", "python", 6),
      namedAttempt("g", "cpp", 7),
    ];
    await recordDownloadNames(page);
    const asked = [];
    let accept = false;
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await lobby(page);
    const box = (id) =>
      page.getByRole("checkbox", { name: ` · Attempt ${id} · ` });
    const downloadSelected = page.locator("#attempt-download-selected");
    const filename = (day) =>
      `interview-report-${EASY[0]}-2026-01-0${day}-080000.md`;

    // Six ticked in all, but the hidden C++ one is not part of this click.
    await page.selectOption("#progress-language", "python");
    await box("a").uncheck();
    await downloadSelected.click();
    assert.deepEqual(asked, []);
    assert.deepEqual(
      await takeDownloadNames(page, 5),
      [2, 3, 4, 5, 6].map(filename),
    );

    await box("a").check();
    await downloadSelected.click();
    assert.deepEqual(asked, [
      "Download 6 reports? Each one is saved as its own Markdown file.",
    ]);
    assert.deepEqual(await takeDownloadNames(page), []);

    accept = true;
    await downloadSelected.click();
    assert.equal(asked.length, 2);
    assert.deepEqual(
      await takeDownloadNames(page, 6),
      [1, 2, 3, 4, 5, 6].map(filename),
    );
  },
  { timezoneId: "Asia/Taipei", locale: "en-US" },
);

lobbyTest("deleting one report keeps another unticked", async (page) => {
  const attempt = (id, day) => ({
    id,
    problemId: EASY[0],
    payload: {
      id,
      problemId: EASY[0],
      problemTitle: `Attempt ${id}`,
      language: "python",
      date: `2026-01-0${day}T00:00:00Z`,
      report: { decision: "HIRE" },
    },
  });
  reports = [attempt("a", 1), attempt("b", 2), attempt("c", 3)];
  await lobby(page);
  const box = (id) =>
    page.getByRole("checkbox", { name: ` · Attempt ${id} · ` });
  await box("a").uncheck();

  // The delete reloads the history, which builds every row afresh.
  const deleteB = page.getByRole("button", {
    name: /^Delete the .* report for Attempt b$/,
  });
  page.once("dialog", (dialog) => dialog.accept());
  await deleteB.click();
  await reaches(
    page,
    () => document.querySelector("#report-delete-status").textContent !== "",
  );
  assert.deepEqual(deletedIds, ["b"]);
  assert.equal(await box("b").count(), 0);
  assert.equal(await box("a").isChecked(), false);
  assert.equal(await box("c").isChecked(), true);
  assert.equal(
    await page.locator("#attempt-download-selected").textContent(),
    "Download selected (1)",
  );
});

lobbyTest(
  "signing in does not carry device attempt state onto the account copy",
  async (page) => {
    const entry = {
      id: "shared",
      problemId: "retired-problem",
      problemTitle: "Shared attempt",
      language: "python",
      date: "2026-01-01T00:00:00Z",
      report: { decision: "HIRE" },
    };
    session = { signedIn: false, loginRequired: true };
    reports = [{ id: entry.id, problemId: entry.problemId, payload: entry }];
    await page.route("**/problem-pages.json", (route) =>
      route.fulfill({ status: 503 }),
    );
    await page.addInitScript((entry) => {
      localStorage.setItem("codetrial_history", JSON.stringify([entry]));
    }, entry);
    await lobby(page);
    const summary = page.locator("#progress-summary");
    const row = page.locator("#attempt-history > li");
    const availability = row.locator(".attempt-unavailable");
    const box = page.getByRole("checkbox", { name: " · Shared attempt · " });
    assert.match(await summary.textContent(), /saved on this device/);
    await availability.waitFor();
    assert.match(
      await availability.textContent(),
      /^Could not check problem availability\./,
    );
    await box.uncheck();

    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await summary.filter({ hasText: "saved to your account" }).waitFor();
    // The account copy shares the device row's id, so only the change of
    // source keeps the untick made on the device off it.
    assert.equal(await box.isChecked(), true);
    assert.equal(
      await availability.textContent(),
      "Problem no longer available",
    );
    assert.equal(
      await row.getByRole("button", { name: "Try again" }).count(),
      0,
    );
    await row.getByRole("button", { name: "Open report" }).click();
    assert.equal(await row.locator(".report-card").isVisible(), true);
  },
);

lobbyTest(
  "try again selects a problem without escaping an active title search",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await openTopicFilter(page);
    await page.fill("#problem-search", "zzzzzz-no-match");
    assert.equal(await page.locator(".problem-card:visible").count(), 0);

    await toggleProblemPicker(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.equal(
      await page.locator(".problem-card:visible").count(),
      0,
      "try again made a card visible despite a zero-result title search",
    );
    assert.equal(
      await page.locator(`[data-problem="${EASY[0]}"]`).isVisible(),
      false,
    );
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /0 Medium problems matching scenario title/,
    );
  },
);

for (const storage of ["device", "account"]) {
  lobbyTest(
    `${storage} attempts reopen and download with the code this device kept`,
    async (page) => {
      const code = "def solve():\n    return 42";
      const entries = [
        { title: "Kept code", code },
        { title: "No code kept", code: undefined },
      ].map((item, index) => ({
        id: `attempt-${index}`,
        problemId: EASY[0],
        problemTitle: item.title,
        date: `2026-01-0${2 - index}T00:00:00Z`,
        language: "python",
        code: item.code,
        report: { decision: "HIRE", codingScore: 81 },
      }));
      if (storage === "account") {
        // The account copy never carries the code; only this device does.
        reports = entries.map((entry) => ({
          id: entry.id,
          payload: { ...entry, code: undefined },
        }));
      } else {
        session = { signedIn: false };
      }
      await page.addInitScript((entries) => {
        localStorage.setItem("codetrial_history", JSON.stringify(entries));
      }, entries);
      await lobby(page);
      const history = page.locator("#attempt-history");
      assert.match(
        await page.locator("#progress-summary").textContent(),
        storage === "account"
          ? /saved to your account/
          : /saved on this device/,
      );
      for (const [title, shown, exported] of [
        ["Kept code", code, "```python\n" + code + "\n```"],
        [
          "No code kept",
          "(final code was not saved)",
          "## Final code (Python)\n(final code was not saved)\n",
        ],
      ]) {
        const row = history
          .locator("> li")
          .filter({ has: page.locator("> p", { hasText: title }) });
        await row.getByRole("button", { name: "Open report" }).click();
        const finalCode = row
          .locator(".report-card details")
          .filter({ hasText: "Your final code" });
        assert.equal(await finalCode.locator("pre").textContent(), shown);

        const copy = row.getByRole("button", {
          name: "Copy code",
          exact: true,
        });
        if (title === "Kept code") {
          await page.evaluate(() => {
            Object.defineProperty(navigator.clipboard, "writeText", {
              configurable: true,
              value: async (text) => {
                window.copiedCode = text;
              },
            });
          });
          await copy.click();
          await waitForText(page, "[data-copy-code-status]", "Copied!");
          assert.equal(await page.evaluate(() => window.copiedCode), code);
        } else {
          assert.equal(await copy.count(), 0);
        }

        const downloading = page.waitForEvent("download");
        await row.getByRole("button", { name: /^Download report/ }).click();
        const chunks = [];
        for await (const chunk of await (await downloading).createReadStream())
          chunks.push(chunk);
        assert.ok(
          Buffer.concat(chunks).toString("utf8").includes(exported),
          title,
        );
      }
    },
    { acceptDownloads: true },
  );
}

lobbyTest(
  "a stalled problem map allows only one pending saved report download",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await page.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.mapRequested = false;
      window.mapDeadline = null;
      window.fetch = (path, options) => {
        if (path !== "/problem-pages.json") return fetch(path, options);
        window.mapRequested = true;
        return new Promise(() => {});
      };
      const setTimeout = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 10_000) return setTimeout(callback, delay, ...args);
        window.mapDeadline = () => callback(...args);
        return 0;
      };
    });
    await lobby(page);
    assert.equal(await page.evaluate(() => window.mapRequested), false);

    const downloading = page.waitForEvent("download");
    const button = page.getByRole("button", { name: /^Download report/ });
    await button.click();
    await page.waitForFunction(() => window.mapRequested && window.mapDeadline);
    assert.equal(await button.isDisabled(), true);
    await button.dispatchEvent("click");
    await button.dispatchEvent("click");
    await page.evaluate(() => window.mapDeadline());
    const download = await downloading;
    assert.equal(await download.failure(), null);
    const chunks = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk);
    const markdown = Buffer.concat(chunks).toString("utf8");
    assert.match(markdown, /^# Interview Report/);
    assert.doesNotMatch(markdown, /Original problem:/);
    assert.equal(await button.isEnabled(), true);
    const retrying = page.waitForEvent("download");
    await button.click();
    assert.equal(await button.isDisabled(), true);
    await page.evaluate(() => window.mapDeadline());
    assert.equal(await (await retrying).failure(), null);
    assert.equal(await button.isEnabled(), true);
  },
  { acceptDownloads: true },
);

for (const failure of ["network failure", "invalid JSON"]) {
  lobbyTest(
    `a problem map with ${failure} still exports one saved report`,
    async (page) => {
      reports = [savedAttempt(EASY[0])];
      let mapRequests = 0;
      await page.route("**/problem-pages.json", (route) => {
        mapRequests += 1;
        return failure === "network failure"
          ? route.abort("failed")
          : route.fulfill({
              contentType: "application/json",
              body: "{invalid",
            });
      });
      await recordDownloadNames(page);
      await lobby(page);
      assert.equal(mapRequests, 0);

      const button = page.getByRole("button", { name: /^Download report/ });
      const downloading = page.waitForEvent("download");
      await button.click();
      const download = await downloading;
      const chunks = [];
      for await (const chunk of await download.createReadStream())
        chunks.push(chunk);
      const markdown = Buffer.concat(chunks).toString("utf8");
      assert.equal(await download.failure(), null);
      assert.match(markdown, /^# Interview Report/);
      assert.doesNotMatch(markdown, /Original problem:/);
      assert.equal((await takeDownloadNames(page, 1)).length, 1);
      assert.equal(await button.isEnabled(), true);
      assert.equal(mapRequests, failure === "network failure" ? 2 : 1);
    },
    { acceptDownloads: true },
  );
}

lobbyTest(
  "past attempts explain when a problem cannot be retried",
  async (page) => {
    session = { signedIn: false, guestModeAvailable: true };
    const date = new Date().toISOString();
    await page.addInitScript(
      (attempts) => {
        localStorage.setItem("codetrial_history", JSON.stringify(attempts));
      },
      [
        { ...savedAttempt(EASY[0]).payload, date },
        {
          ...savedAttempt("retired-problem").payload,
          date,
          problemTitle: "Retired problem",
        },
      ],
    );
    await lobby(page);

    const rows = page.locator("#attempt-history > li");
    const retired = rows.filter({ hasText: "Retired problem" });
    const availability = retired.locator(".attempt-unavailable");
    await availability.waitFor();
    const retry = { name: "Try again", exact: true };
    assert.equal(await retired.getByRole("button", retry).count(), 0);
    assert.equal(
      await availability.textContent(),
      "Problem no longer available",
    );
    const downloading = page.waitForEvent("download");
    await retired.getByRole("button", { name: /^Download report/ }).click();
    const chunks = [];
    for await (const chunk of await (await downloading).createReadStream())
      chunks.push(chunk);
    assert.match(Buffer.concat(chunks).toString("utf8"), /Retired problem/);
    await retired.getByRole("button", { name: "Open report" }).click();
    assert.equal(await retired.locator(".report-card").isVisible(), true);
    assert.equal(
      await retired
        .getByRole("button", { name: "Collapse report" })
        .isVisible(),
      true,
    );

    const current = rows.filter({ hasNotText: "Retired problem" });
    assert.equal(await current.locator(".attempt-unavailable").count(), 0);
    assert.notEqual((await snapshot(page)).card, EASY[0]);
    await current.getByRole("button", retry).click();
    assert.equal((await snapshot(page)).card, EASY[0]);
    assert.match(
      await page.locator("#recommendation").textContent(),
      /Selected problem:/,
    );
  },
  { acceptDownloads: true },
);

const malformedAttempts = (date) =>
  [
    ["missing-id", "Missing ID"],
    ["numeric-id", "Numeric ID", 42],
    ["blank-id", "Blank ID", "  "],
    ["array-id", "Array ID", [EASY[0]]],
    ["object-id", "Object ID", { toString: 0 }],
  ].map(([id, problemTitle, problemId]) => ({
    id,
    date,
    problemTitle,
    problemId,
    report: {},
  }));

const checkedRetiredAttempt = (date) => ({
  ...savedAttempt("retired-problem").payload,
  id: "retired-checked",
  date,
  pageMapChecked: true,
  problemTitle: "Checked retired attempt",
  report: { decision: "HIRE", summary: "Checked retired report" },
});

const pageMapRoute = "**/problem-pages.json";
const retryName = { name: "Try again", exact: true };

async function failPageMap(page) {
  let requests = 0;
  await page.route(pageMapRoute, (route) => {
    requests += 1;
    return route.fulfill({ status: 503, body: "unavailable" });
  });
  return () => requests;
}

lobbyTest(
  "past attempts recover retry after the legacy problem lookup fails",
  async (page) => {
    session = { signedIn: false, guestModeAvailable: true };
    const date = new Date().toISOString();
    const malformed = malformedAttempts(date);
    await page.addInitScript(
      (attempts) => {
        if (!localStorage.getItem("codetrial_history")) {
          localStorage.setItem("codetrial_history", JSON.stringify(attempts));
        }
      },
      [
        checkedRetiredAttempt(date),
        {
          ...savedAttempt("retired-problem").payload,
          id: "retired-unchecked",
          date,
          problemTitle: "Unverified retired attempt",
          report: { decision: "NO_HIRE", summary: "Unverified retired report" },
        },
        {
          ...savedAttempt("two-sum").payload,
          id: "legacy-available",
          date,
          problemTitle: "Legacy attempt",
        },
        ...malformed,
      ],
    );
    const pageMapRequests = await failPageMap(page);
    await lobby(page);

    const rows = page.locator("#attempt-history > li");
    const row = rows.filter({ hasText: "Legacy attempt" });
    const checked = rows.filter({ hasText: "Checked retired attempt" });
    const unchecked = rows.filter({ hasText: "Unverified retired attempt" });
    const availability = row.locator(".attempt-unavailable");
    const checkedAvailability = checked.locator(".attempt-unavailable");
    const retry = row.getByRole("button", retryName);
    const assertRetired = async (entry) => {
      assert.equal(
        await entry.locator(".attempt-unavailable").textContent(),
        "Problem no longer available",
      );
      assert.equal(await entry.getByRole("button", retryName).count(), 0);
    };
    const reloadPrompt =
      "Could not check problem availability. Reload the lobby to try again.";
    for (const entry of [row, unchecked]) {
      const message = entry.locator(".attempt-unavailable");
      await message.waitFor();
      assert.equal(await message.textContent(), reloadPrompt);
      assert.equal(await entry.getByRole("button", retryName).count(), 0);
    }
    // One shared lookup per history load, with fetchJson's single 503 retry.
    assert.equal(pageMapRequests(), 2);
    assert.equal(await checkedAvailability.isVisible(), true);
    await assertRetired(checked);
    for (const { problemTitle } of malformed)
      await assertRetired(rows.filter({ hasText: problemTitle }));

    for (const [entry, text] of [
      [checked, "Checked retired report"],
      [unchecked, "Unverified retired report"],
    ]) {
      await entry
        .getByRole("button", { name: "Open report", exact: true })
        .click();
      assert.equal(await entry.getByText(text).isVisible(), true);
    }

    await page.unroute(pageMapRoute);
    await lobby(page);
    await retry.waitFor();
    for (const entry of [checked, unchecked]) await assertRetired(entry);
    assert.notEqual((await snapshot(page)).card, EASY[0]);
    await retry.click();
    assert.equal(await availability.count(), 0);
    assert.equal((await snapshot(page)).card, EASY[0]);
  },
);

lobbyTest(
  "past attempts skip the page map for checked or malformed problem IDs",
  async (page) => {
    session = { signedIn: false, guestModeAvailable: true };
    const pageMapRequests = await failPageMap(page);
    const date = new Date().toISOString();
    const attempts = [...malformedAttempts(date), checkedRetiredAttempt(date)];
    await page.addInitScript(
      (rows) => localStorage.setItem("codetrial_history", JSON.stringify(rows)),
      attempts,
    );
    await lobby(page);
    const history = page.locator("#attempt-history");
    assert.deepEqual(
      await history.locator(".attempt-unavailable").allTextContents(),
      Array(attempts.length).fill("Problem no longer available"),
    );
    assert.equal(await history.getByRole("button", retryName).count(), 0);
    assert.equal(pageMapRequests(), 0);
  },
);

lobbyTest(
  "past attempts can retry a legacy problem when the history write is refused",
  async (page) => {
    session = { signedIn: false, guestModeAvailable: true };
    await page.addInitScript(
      (attempt) => {
        const key = "codetrial_history";
        localStorage.setItem(key, JSON.stringify([attempt]));
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (this === localStorage && name === key)
            throw new DOMException(
              "History write refused",
              "QuotaExceededError",
            );
          return setItem.call(this, name, value);
        };
      },
      {
        ...savedAttempt("two-sum").payload,
        date: new Date().toISOString(),
        id: "legacy-attempt",
        problemTitle: "Legacy attempt",
      },
    );
    await lobby(page);

    const row = page.locator("#attempt-history > li").filter({
      hasText: "Legacy attempt",
    });
    await row.waitFor();
    assert.equal(await row.locator(".attempt-unavailable").count(), 0);
    assert.notEqual((await snapshot(page)).card, EASY[0]);
    await row.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal((await snapshot(page)).card, EASY[0]);
    const storedId = await page.evaluate(
      () => JSON.parse(localStorage.getItem("codetrial_history"))[0].problemId,
    );
    assert.equal(storedId, "two-sum");
  },
);

for (const [activation, viewport, reducedMotion] of [
  ["click", { width: 1280, height: 800 }, "no-preference"],
  ["Enter", { width: 820, height: 1180 }, "reduce"],
  ["Space", { width: 375, height: 667 }, "no-preference"],
]) {
  lobbyTest(
    `try again brings the selected problem into view with ${activation} at ${viewport.width}px (${reducedMotion})`,
    async (page) => {
      // One full page, newest first, so the oldest attempt has the last button.
      const now = Date.now();
      reports = Array.from({ length: 10 }, (_, index) => {
        const report = savedAttempt(EASY[index === 9 ? 1 : 0]);
        report.id = report.payload.id = `attempt-${index}`;
        report.payload.date = new Date(now - index * 60_000).toISOString();
        return report;
      });
      await lobby(page);
      await awaitReady(page);
      const recommendation = page.locator("#recommendation");
      const retry = page
        .locator("#attempt-history")
        .getByRole("button", retryName)
        .last();
      await recordSelectionScrolls(recommendation);
      const inView = () => {
        const rect = document
          .querySelector("#recommendation")
          .getBoundingClientRect();
        return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      };

      await retry.focus();
      assert.equal(await page.evaluate(inView), false);
      // Focusing the note must leave the movement to the scroll recorded below.
      await recommendation.evaluate((node) => {
        const focus = node.focus;
        node.focus = function (options) {
          const before = scrollY;
          focus.call(this, options);
          this.focusScrolledBy = scrollY - before;
        };
      });
      if (activation === "click") await retry.click();
      else await page.keyboard.press(activation);

      await page.waitForFunction(inView);
      assert.equal(await isFocused(recommendation), true);
      assert.equal(
        await recommendation.evaluate((node) => node.focusScrolledBy),
        0,
      );
      const selected = await snapshot(page);
      const title = await page
        .locator(`[data-problem="${EASY[1]}"] .problem-title`)
        .textContent();
      assert.equal(selected.card, EASY[1]);
      assert.equal(selected.note, `Selected problem: ${title}.`);
      await page.waitForFunction(
        () => document.querySelector("#recommendation").selectionScrolls.length,
      );
      assert.deepEqual(
        await recommendation.evaluate((node) => node.selectionScrolls),
        [
          {
            options: {
              behavior: reducedMotion === "reduce" ? "auto" : "smooth",
              block: "center",
            },
            open: false,
            note: selected.note,
            summaryFocused: false,
          },
        ],
      );

      // A repeated key press must not open the picker over the selection.
      await page.keyboard.press("Enter");
      assert.equal(
        await page.locator("details.problem-picker").evaluate((n) => n.open),
        false,
      );

      // Focus reads the note, so its live region is quiet until focus leaves.
      assert.equal(await recommendation.getAttribute("aria-live"), "off");
      await page.keyboard.press("Tab");
      assert.equal(await isFocused(recommendation), false);
      assert.equal(await recommendation.getAttribute("aria-live"), "polite");
    },
    { viewport, reducedMotion },
  );
}

for (const filter of ["difficulty", "topic"]) {
  lobbyTest(
    `try again reveals the card and practice checkbox hidden by ${filter}`,
    async (page) => {
      reports = [savedAttempt(EASY[0])];
      reports[0].payload.date = new Date().toISOString();
      await lobby(page);
      await openTopicFilter(page);
      if (filter === "topic") {
        await setLevel(page, "Easy", true);
        await page.selectOption("#problem-topic", "Stack");
      }
      const card = page.locator(`[data-problem="${EASY[0]}"]`);
      const entry = page.locator(`#problem-entry-${EASY[0]}`);
      const checkbox = practiceInput(page, EASY[0]);
      const before = await snapshot(page);
      const topic = await page.locator("#problem-topic").inputValue();
      assert.equal(await entry.isHidden(), true);
      assert.equal(await card.isHidden(), true);
      assert.equal(await checkbox.isHidden(), true);
      await toggleProblemPicker(page);
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      await openTopicFilter(page);
      const retried = await snapshot(page);
      assert.equal(retried.card, EASY[0]);
      assert.equal(retried.pressed, EASY[0]);
      assert.deepEqual(retried.levels, before.levels);
      assert.equal(await page.locator("#problem-topic").inputValue(), topic);
      assert.equal(await entry.isVisible(), true);
      assert.equal(await card.isVisible(), true);
      assert.equal(await checkbox.isVisible(), true);
      await checkbox.check();
      assert.equal((await snapshot(page)).card, EASY[0]);
      await restore(page);
      await awaitReady(page);
      assert.equal(await card.isVisible(), true);
      assert.equal(await checkbox.isVisible(), true);
      assert.equal(await checkbox.isChecked(), true);
      await toggleProblemPicker(page);
      await page.click("#start");
      await page.waitForURL("**/interview?**");
      assert.equal(new URL(page.url()).searchParams.get("problem"), EASY[0]);
    },
  );
}

lobbyTest("try again restores the saved language", async (page) => {
  reports = [
    {
      payload: {
        ...savedAttempt(EASY[0]).payload,
        language: "javascript",
      },
    },
  ];
  await lobby(page);
  await page.getByRole("button", { name: "Try again" }).click();
  await page.click("#start");
  await page.waitForURL("**/interview?**");
  assert.equal(new URL(page.url()).searchParams.get("language"), "javascript");
});

for (const account of [false, true]) {
  lobbyTest(
    `Try again from Strict selects Practice and restores retry settings from ${account ? "account" : "device"} history`,
    async (page) => {
      const attempt = {
        ...savedAttempt(EASY[0]).payload,
        selectionMode: "strict",
        language: "javascript",
        durationMin: 60,
        interviewLoop: "coding_only",
        interviewMode: "coding",
      };
      if (account) reports = [{ payload: attempt }];
      else {
        session = {
          signedIn: false,
          loginRequired: true,
          guestModeAvailable: true,
        };
        await page.addInitScript((entry) => {
          localStorage.setItem("codetrial_history", JSON.stringify([entry]));
        }, attempt);
      }
      await lobby(page);
      await setLevel(page, "Hard", true);
      const levels = (await snapshot(page)).levels;
      await page.selectOption("#selection-mode", "strict");
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      assert.equal(
        await page.locator("#selection-mode").inputValue(),
        "practice",
      );
      assert.equal(await page.locator(".problem-picker").isHidden(), false);
      assert.equal((await snapshot(page)).card, EASY[0]);
      assert.deepEqual((await snapshot(page)).levels, levels);
      await page.click("#start");
      await page.waitForURL("**/interview?**");
      const params = new URL(page.url()).searchParams;
      assert.equal(params.has("selection"), false);
      assert.equal(params.get("problem"), EASY[0]);
      assert.equal(params.get("language"), "javascript");
      assert.equal(params.get("duration"), "60");
      assert.equal(params.get("loop"), "coding_only");
      assert.equal(params.get("mode"), "coding");
    },
  );
}

for (const transition of ["change", "pageshow", "Start", "back to Practice"]) {
  lobbyTest(
    `Strict clears Try again language through ${transition}`,
    async (page) => {
      reports = [
        {
          payload: {
            ...savedAttempt(EASY[0]).payload,
            language: "javascript",
            durationMin: 60,
            interviewLoop: "coding_only",
            interviewMode: "coding",
          },
        },
      ];
      await lobby(page);
      await setLevel(page, "Hard", true);
      const levels = (await snapshot(page)).levels;
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      if (transition === "change" || transition === "back to Practice") {
        await page.selectOption("#selection-mode", "strict");
      } else {
        await page.evaluate(() => {
          document.querySelector("#selection-mode").value = "strict";
        });
        if (transition === "pageshow") await normalPageshow(page);
      }
      if (transition === "back to Practice")
        await page.selectOption("#selection-mode", "practice");
      await page.click("#start");
      await page.waitForURL("**/interview?**");
      const params = new URL(page.url()).searchParams;
      assert.equal(params.has("language"), false);
      if (transition === "back to Practice") {
        assert.equal(params.has("selection"), false);
        assert.equal(params.get("problem"), EASY[0]);
      } else {
        assert.equal(params.get("selection"), "strict");
        assert.equal(params.has("problem"), false);
        assert.deepEqual(params.getAll("difficulty"), levels);
      }
      assert.equal(params.get("duration"), "60");
      assert.equal(params.get("loop"), "coding_only");
      assert.equal(params.get("mode"), "coding");
    },
  );
}

lobbyTest(
  "an unmappable history entry fetches the page map at most once",
  async (page) => {
    session = { signedIn: false };
    const requests = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    await page.addInitScript(() => {
      if (!localStorage.getItem("codetrial_history"))
        localStorage.setItem(
          "codetrial_history",
          JSON.stringify([
            {
              problemId: "retired-problem",
              date: "2026-01-01T00:00:00Z",
              report: { decision: "HIRE" },
            },
          ]),
        );
    });
    await lobby(page);
    await lobby(page);
    assert.equal(
      requests.filter((path) => path === "/problem-pages.json").length,
      1,
    );
  },
);

lobbyTest(
  "a due review below the suggested level is shown and recommended",
  async (page) => {
    reports = [savedAttempt(EASY[0]), hired(EASY[1])];
    const state = await lobby(page);

    assert.deepEqual(state.levels, ["Medium"]);
    assert.equal(state.card, EASY[0]);
    assert.match(state.note, /Review due after 1 day \(Easy\)/);
    assert.equal((await cardInfo(page, EASY[0])).hidden, false);
  },
);

lobbyTest(
  "two passes move the candidate up a level, and the lobby says why",
  async (page) => {
    reports = [hired(EASY[0]), hired(EASY[1])];
    const state = await lobby(page);

    assert.deepEqual(
      state.levels,
      ["Medium"],
      "passing twice at Easy did not move the candidate",
    );
    assert.match(state.note, /passed your last two Easy problems/);
    assert.equal(
      (await cardInfo(page, state.card)).level,
      "Medium",
      "the level moved but the problem did not follow it",
    );
  },
);

lobbyTest(
  "two misses move the candidate down a level, and the lobby says why",
  async (page) => {
    reports = [missed(MEDIUM[0]), missed(MEDIUM[1])];
    const state = await lobby(page);

    assert.deepEqual(state.levels, ["Easy"]);
    assert.match(state.note, /last two Medium problems did not land/);
    // Easy carries the shorter slot with it.
    assert.equal(state.duration, "30");
  },
);

lobbyTest(
  "a candidate who picks a level first is not overruled by their history",
  async (page) => {
    // Two passed Easy problems, which would otherwise check Medium and say so.
    reports = [hired(EASY[0]), hired(EASY[1])];
    const release = await heldLobby(page);

    // Checked while the reports are held, so the suggestion arrives strictly
    // after the candidate has already said what they want.
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    release();
    await awaitReady(page);

    const state = await snapshot(page);
    assert.deepEqual(
      state.levels,
      ["Hard"],
      "the history overrode a level the candidate chose",
    );
    assert.equal(
      state.note.includes("passed your last two"),
      false,
      "the lobby explained a level the candidate had chosen for themselves",
    );
  },
);

lobbyTest(
  "a gated candidate signs in and reaches the interview",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    reports = [];
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await lobby(page);
    assert.equal((await snapshot(page)).startText, "Use GitHub to start");

    await page.fill("#github-login", "candidate");
    await page.click("#start");
    // The regression this pins: the handler kept using the event's target across
    // an await, where the browser has already cleared it. It threw on the line
    // after the login succeeded, so the name was recorded and the interview never
    // started, leaving the button disabled on "Recording GitHub..." for good.
    await page.waitForURL(/\/interview/);
    assert.deepEqual(
      errors,
      [],
      "the start handler threw on the way to the interview",
    );
  },
);

lobbyTest(
  "a lobby restored from cache rechecks the session instead of replaying it",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    reports = [];
    await lobby(page);
    assert.equal((await snapshot(page)).startText, "Use GitHub to start");

    // The login lands while this page is not the one in front: on the way out to
    // the interview, or in another tab. The cached page knows none of it, so what
    // it holds about the session is now wrong in every part.
    session = { signedIn: true, user: { login: "candidate" } };
    await restore(page);
    await reaches(
      page,
      () =>
        document
          .querySelector("#account-status")
          .textContent.startsWith("Signed in") &&
        !document.querySelector("#start").disabled,
    );

    const restored = await snapshot(page);
    assert.equal(
      restored.startText,
      "Start interview",
      "a signed-in candidate was told to sign in",
    );
    assert.equal(
      restored.startDisabled,
      false,
      "the restored button never came back",
    );
    assert.match(restored.account, /Signed in as candidate/);
  },
);

lobbyTest(
  "a restored lobby re-reads the history, not just the session",
  async (page) => {
    reports = [hired(MEDIUM[0]), hired(MEDIUM[1])];
    const before = await lobby(page);
    assert.deepEqual(before.levels, ["Hard"]);
    assert.match(before.note, /passed your last two Medium problems/);

    // An interview finished in between, in the tab this page was cached behind.
    // The restore refetches the reports, so everything the old ones decided has
    // to be decided again: re-enabling the button while the checked level and the
    // sentence under it still describe the replaced history is the bug here.
    reports = [missed(MEDIUM[0]), missed(MEDIUM[1])];
    await restore(page);
    await reaches(
      page,
      () =>
        !document.querySelector("#start").disabled &&
        document
          .querySelector("#recommendation")
          .textContent.includes("did not land"),
    );

    const after = await snapshot(page);
    assert.deepEqual(
      after.levels,
      ["Easy"],
      "the restored lobby kept the level the old reports set",
    );
    assert.match(after.note, /last two Medium problems did not land/);
    assert.equal(
      after.duration,
      "30",
      "the level moved but the length it implies did not",
    );
  },
);

lobbyTest(
  "dropping the level of a hand-picked problem does not leave it startable",
  async (page) => {
    const release = await heldLobby(page);

    // All of this while the history is held open, where there is nothing to
    // choose a replacement with.
    await toggleProblemPicker(page);
    await page.click(`[data-problem="${pageOf("jump-game")}"]`);
    assert.equal((await snapshot(page)).card, pageOf("jump-game"));

    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    const dropped = await snapshot(page);
    // The card is hidden by the filter now, so a start button still carrying it
    // would begin an interview on a level the candidate had just cleared.
    assert.equal(
      dropped.card,
      null,
      "a problem the filter hides stayed selected",
    );
    assert.equal(
      dropped.startDisabled,
      true,
      "start still carried the filtered-out problem",
    );

    release();
    await awaitReady(page);
    const settled = await snapshot(page);
    assert.deepEqual(settled.levels, ["Hard"]);

    // Assert on what start actually ships, not on which card wears a class: the
    // class is cleared either way, so it cannot tell a cleared pick from a stale
    // one still sitting in the query string.
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    const shipped = new URL(page.url()).searchParams.get("problem");
    assert.equal(shipped, settled.card);
    assert.notEqual(
      shipped,
      pageOf("jump-game"),
      "start shipped the problem the filter dropped",
    );
  },
);

lobbyTest(
  "widening the filter keeps a problem the candidate picked by hand",
  async (page) => {
    const release = await heldLobby(page);

    await toggleProblemPicker(page);
    await page.click(`[data-problem="${pageOf("jump-game")}"]`);

    // Adding a level does not hide their card, so it is not a reason to discard
    // a choice they made on purpose.
    await setLevel(page, "Hard", true);
    const widened = await snapshot(page);
    assert.equal(
      widened.card,
      pageOf("jump-game"),
      "adding a difficulty threw away an explicit pick",
    );
    assert.deepEqual(widened.levels, ["Medium", "Hard"]);
    assert.equal(widened.startDisabled, false);
    await normalPageshow(page);
    assert.equal(
      await page.isDisabled("#start"),
      false,
      "Practice must keep a manual pick startable during the initial history load",
    );

    // And the arriving history does not overrule it either.
    release();
    await awaitReady(page);
    assert.equal(
      (await snapshot(page)).card,
      pageOf("jump-game"),
      "the history overruled an explicit pick",
    );
  },
);

lobbyTest(
  "a restore in flight is not a history a difficulty change may read",
  async (page) => {
    reports = [savedAttempt(MEDIUM[0])];
    await lobby(page);

    // Restored from cache, so the reports in hand are the ones from before the
    // candidate left. Held open, the page is back in the same state a first load
    // starts in, and a difficulty change during it must wait the same way.
    const release = holdHistory();
    reports = [hired(HARD[0]), hired(HARD[1])];
    await restore(page);
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);

    const midflight = await snapshot(page);
    assert.equal(
      midflight.card,
      null,
      "a problem was chosen from the history being replaced",
    );
    assert.equal(
      midflight.startDisabled,
      true,
      "start went live on a history already known stale",
    );
    assert.equal(await page.locator("#delete-reports").isDisabled(), true);

    release();
    await awaitReady(page);
    const settled = await snapshot(page);
    assert.ok(
      settled.card,
      "nothing was recommended once the refreshed reports arrived",
    );
    assert.ok(
      ![HARD[0], HARD[1]].includes(settled.card),
      "the refreshed history was not applied to the pick",
    );
  },
);

// One value, not the shape matrix: what only a browser can show is the DOM
// outcome, and "a stored history that is not a list reads as no history" in
// account.test.js already pins the shapes for free.
lobbyTest(
  "local history that is not a list does not take the lobby out",
  async (page) => {
    session = { signedIn: false };
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() =>
      localStorage.setItem("codetrial_history", '{"a":1}'),
    );
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    const state = await snapshot(page);
    assert.equal(
      state.startDisabled,
      false,
      "the lobby was left with no way to start",
    );
    assert.ok(state.card, "nothing was recommended");
    assert.deepEqual(errors, [], `it threw: ${errors[0]}`);
    assert.equal(state.history, "", "it was counted as past reports");
  },
);

lobbyTest(
  "a server that cannot answer at all still leaves a usable lobby",
  async (page) => {
    // Both endpoints 500, which is what a half-deployed or failing server looks
    // like from here. Nothing is recommended until the history settles, so a
    // history that never arrives has to settle as "none" rather than as a wait
    // with no end and a button that never comes back.
    session = null;
    reports = null;
    failing = new Set(["/api/session", "/api/reports"]);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    const state = await snapshot(page);
    assert.ok(
      state.card,
      "a lobby whose history never arrived recommended nothing at all",
    );
    assert.equal(
      state.startDisabled,
      false,
      "the lobby waited forever on a fetch that failed",
    );
  },
);

lobbyTest(
  "a signed-in candidate whose reports fail still gets a problem",
  async (page) => {
    // The half that is easy to miss: the session answers, so the account row is
    // right, and only the history is missing. Without a recommendation on this
    // path the candidate is signed in and cannot start.
    failing = new Set(["/api/reports"]);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    const state = await snapshot(page);
    assert.match(state.account, /Signed in as candidate/);
    assert.ok(state.card, "a failed report fetch left nothing to start");
    assert.equal(state.startDisabled, false);
  },
);

lobbyTest(
  "changing the level before the reports land waits for them",
  async (page) => {
    // Both Hard problems in the bank that this test can reach are passed, so a
    // recommendation made from an empty history would offer one of them back.
    reports = [hired(HARD[0]), hired(HARD[1])];
    const release = await heldLobby(page);

    // Checked while the reports are still in flight.
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    const early = await snapshot(page);
    assert.equal(
      early.card,
      null,
      "a problem was chosen from a history that had not arrived",
    );
    assert.equal(
      early.startDisabled,
      true,
      "start went live before the reports did",
    );

    release();
    await awaitReady(page);
    const settled = await snapshot(page);
    assert.deepEqual(
      settled.levels,
      ["Hard"],
      "the level the candidate chose did not survive",
    );
    assert.ok(settled.card, "nothing was recommended once the reports arrived");
    assert.ok(
      ![HARD[0], HARD[1]].includes(settled.card),
      "a problem the candidate already passed was recommended",
    );
  },
);

lobbyTest(
  "Practice this cannot change the shared focus while Start is pending",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await page.addInitScript(
      (entry) =>
        localStorage.setItem("codetrial_history", JSON.stringify([entry])),
      focusedAttempt(EASY[0], {
        weaknesses: ["First focus", "Second focus"],
      }).payload,
    );
    await lobby(page);
    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    const choices = history.getByRole("button", {
      name: "Practice this: Build a test table",
    });
    await choices.first().click();
    await page.locator("#carry-forward > summary").click();
    await page.check("#practice-focus-share-input");
    let releaseLogin;
    holdLogin = new Promise((resolve) => (releaseLogin = resolve));
    try {
      await page.fill("#github-login", "candidate");
      await page.click("#start");

      await reaches(
        page,
        () =>
          document.querySelector("#start").textContent ===
          "Recording GitHub...",
      );
      await choices.nth(1).click();
      assert.match(
        await page.locator("#practice-focus").textContent(),
        /First focus/,
      );
      releaseLogin();
      await page.waitForURL(/\/interview/);
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("codetrial.sharedPracticeFocus"),
        ),
        "First focus",
      );
    } finally {
      holdLogin = null;
      releaseLogin();
    }
  },
);

lobbyTest(
  "a start ships the length that was on screen when it was pressed",
  async (page) => {
    // The duration row stays live while the sign-in round trip is in flight, so
    // the handler has to have taken the length with it. Reading the global after
    // the await shipped whatever the candidate landed on in the meantime.
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    const pressed = (await snapshot(page)).duration;

    const finishLogin = heldLogin();
    await page.fill("#github-login", "candidate");
    await page.click("#start");
    await page.click('[data-duration="60"]');
    finishLogin();

    await page.waitForURL(/\/interview/);
    assert.equal(
      new URL(page.url()).searchParams.get("duration"),
      pressed,
      "start shipped a different length than the one showing when it was pressed",
    );
  },
);

lobbyTest(
  "a start ships the grounding snippets that were checked when it was pressed",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await tickRustRequirement(page);
    await page.check("#grounding-consent");

    const finishLogin = heldLogin();
    await page.fill("#github-login", "candidate");
    await page.click("#start");
    await page.click("#grounding-clear");
    await page.fill("#grounding-jd", "Must know SQL");
    await reaches(page, () =>
      document
        .querySelector("#grounding-choices label")
        ?.textContent.includes("SQL"),
    );
    await page
      .locator('#grounding-choices input[data-group="requirements"]')
      .first()
      .check();
    await page.check("#grounding-consent");
    finishLogin();

    await page.waitForURL(/\/interview/);
    const stored = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("codetrial.interview-grounding.v1")),
    );
    assert.deepEqual(stored?.requirements, ["Must know Rust"]);
  },
);

lobbyTest(
  "consent withdrawn during the sign-in wait stores no grounding",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await tickRustRequirement(page);
    await page.check("#grounding-consent");

    const finishLogin = heldLogin();
    await page.fill("#github-login", "candidate");
    await page.click("#start");
    await page.uncheck("#grounding-consent");
    finishLogin();

    await page.waitForURL(/\/interview/);
    const stored = await page.evaluate(() =>
      sessionStorage.getItem("codetrial.interview-grounding.v1"),
    );
    assert.equal(stored, null);
  },
);

lobbyTest(
  "a start the grounding packet refuses does not sign in first",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await tickRustRequirement(page);

    await page.fill("#github-login", "candidate");
    await page.click("#start");
    await reaches(page, () =>
      document.querySelector("#grounding-error").textContent.includes("Agree"),
    );
    assert.equal(
      session.signedIn,
      false,
      "no /api/login for a start that was never going to go",
    );
    assert.equal(await page.isDisabled("#start"), false);
  },
);

lobbyTest(
  "a start already on its way out is not undone by a later choice",
  async (page) => {
    // The sign-in round trip is the one window where the start handler is
    // suspended with the page still live under it, and everything the candidate
    // can touch during it writes the two things that handler is holding: which
    // problem is chosen, and whether the button is armed.
    session = { signedIn: false, loginRequired: true };
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const release = await heldLobby(page);

    await toggleProblemPicker(page);
    await page.click(`[data-problem="${pageOf("jump-game")}"]`);
    await page.fill("#github-login", "candidate");

    // Held rather than slowed: everything below lands while /api/login is in
    // flight because the stub is waiting on this, not because 400ms was long
    // enough to win a race.
    const finishLogin = heldLogin();
    await page.click("#start");

    // A normal pageshow may finish after Start was pressed. Its selection
    // sync must leave the pending start locked, without rechecking the account.
    await normalPageshow(page);
    assert.equal(await page.isDisabled("#start"), true);
    assert.equal(await page.isDisabled("#selection-mode"), true);

    // A second card while the button reads "Recording GitHub...": re-arming it
    // here buys the candidate a second navigation out of one start.
    await toggleProblemPicker(page);
    await page.click(`[data-problem="${pageOf("gas-station")}"]`);
    assert.equal(
      (await snapshot(page)).startDisabled,
      true,
      "a card click re-armed a start button that was already leaving",
    );

    // And a filter that drops the pick clears it, so a handler that read the
    // problem after its await rather than before had nothing left to read an id
    // off: it threw, and the button stayed down on "Recording GitHub..." for good.
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);

    // The surface too: the destination was built before the await, so a
    // button lit now would name a mode the interview is not opened in.
    await page.click('[data-mode="whiteboard"]');
    assert.equal(
      await page.getAttribute('[data-mode="coding"]', "aria-pressed"),
      "true",
      "a mode click took effect on a start that had already read its mode",
    );

    finishLogin();
    await page.waitForURL(/\/interview/);
    assert.equal(new URL(page.url()).searchParams.get("mode"), "coding");
    assert.deepEqual(
      errors,
      [],
      "the start handler threw after the login came back",
    );
    assert.equal(
      new URL(page.url()).searchParams.get("problem"),
      pageOf("jump-game"),
      "start shipped something other than the problem that was on screen when it was pressed",
    );
    release();
  },
);

lobbyTest(
  "a length this deployment cannot record is disabled, and says why",
  async (page) => {
    // The cap the server reports, which is `DEFAULT_RECORDING_MAX_MINUTES` on a
    // default deployment. Sixty is the length the row offers past it, and
    // `stale_after` reaps that recording ten minutes before the interview ends.
    session = {
      signedIn: true,
      user: { login: "candidate" },
      maxDurationMin: 45,
    };

    const state = await lobby(page);

    assert.deepEqual(
      state.durationsOff,
      ["60"],
      "a length past the recording cap was still on offer",
    );
    assert.match(
      state.durationNote,
      /at most 45 minutes/,
      "the disabled button gave no reason",
    );
    assert.equal(
      state.duration,
      "45",
      "the cap moved a length that was already under it",
    );
  },
);

lobbyTest(
  "the recording cap outranks the length the markup preselected",
  async (page) => {
    // Nothing else here overrules a length that is already set. This does,
    // because it is not a second opinion about what suits the candidate: it is
    // what this server is able to record.
    session = {
      signedIn: true,
      user: { login: "candidate" },
      maxDurationMin: 30,
    };

    const state = await lobby(page);

    assert.equal(
      state.duration,
      "30",
      "the lobby kept a length longer than the recording",
    );
    assert.deepEqual(state.durationsOff, ["45", "60"]);
  },
);

lobbyTest(
  "a server that can record every length on offer disables nothing",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      maxDurationMin: 90,
    };

    const state = await lobby(page);

    assert.deepEqual(state.durationsOff, []);
    assert.equal(
      state.durationNote,
      "",
      "a lobby with nothing capped explained a cap anyway",
    );
    assert.equal(state.duration, markupDuration());
  },
);

lobbyTest(
  "saved reports require confirmation and clear the progress panel",
  async (page) => {
    reports = [savedAttempt(EASY[0]), savedAttempt(EASY[1])];
    await lobby(page);
    assert.match(
      await page.locator("#recommendation").textContent(),
      /passed your last two Easy problems/,
    );

    page.once("dialog", (dialog) => dialog.dismiss());
    await page.click("#delete-reports");
    assert.equal(deleteRequests, 0);
    assert.equal(await page.locator("#history").isHidden(), false);

    page.once("dialog", (dialog) => {
      assert.match(dialog.message(), /reports and progress/);
      assert.match(
        dialog.message(),
        /Recording files follow their separate retention policy/,
      );
      return dialog.accept();
    });
    await page.click("#delete-reports");
    await reaches(page, () => document.querySelector("#history").hidden);
    assert.equal(deleteRequests, 1);
    assert.deepEqual(reports, []);
    assert.equal(await page.locator("#history").isHidden(), true);
    assert.equal(await page.locator("#delete-reports").isHidden(), true);
    assert.doesNotMatch(
      await page.locator("#recommendation").textContent(),
      /passed your last two/,
    );
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Saved reports and progress were deleted.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "report-delete-status",
    );
  },
);

async function assertRecordingClickStaysInLobby(page, link) {
  await link.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await link.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  assert.equal(page.url(), `${base}/`);
}

lobbyTest(
  "recording history and sign-out wait for account and device report deletion",
  async (page) => {
    session.recordingAvailable = true;
    const report = savedAttempt(EASY[0]);
    reports = [report];
    await lobby(page);

    const keys = ["codetrial_history", "codetrial_review_history"];
    await page.evaluate(
      ({ keys, entry }) => {
        for (const key of keys)
          localStorage.setItem(key, JSON.stringify([entry]));
      },
      { keys, entry: report.payload },
    );
    const deviceCopies = () =>
      page.evaluate(
        (keys) =>
          keys.map((key) => JSON.parse(localStorage.getItem(key)) ?? []),
        keys,
      );
    const deleteTimeoutMs = 5_000;
    let accountDeleted, accountDeleteFailed;
    const deleted = new Promise((resolve, reject) => {
      accountDeleted = resolve;
      accountDeleteFailed = reject;
    });
    let releaseDelete;
    const held = new Promise((resolve) => (releaseDelete = resolve));
    await page.route("**/api/reports", async (route) => {
      if (route.request().method() !== "DELETE") return route.continue();
      let response;
      try {
        response = await route.fetch({ timeout: deleteTimeoutMs });
      } catch (error) {
        accountDeleteFailed(error);
        await route.abort().catch(() => {});
        return;
      }
      accountDeleted(response.status());
      await held;
      await route.fulfill({ response });
    });

    const link = page.locator("#recording-history");
    const opacity = () =>
      link.evaluate((node) => Number(getComputedStyle(node).opacity));
    const enabledOpacity = await opacity();
    page.once("dialog", (dialog) => dialog.accept());
    const deleteDeadline = setTimeout(
      () =>
        accountDeleteFailed(new Error("Timed out waiting for report DELETE")),
      deleteTimeoutMs,
    );
    try {
      const [deleteStatus] = await Promise.all([
        deleted,
        page.click("#delete-reports", { timeout: deleteTimeoutMs }),
      ]);
      assert.equal(deleteStatus, 200);
      assert.deepEqual(reports, []);
      assert.deepEqual(await deviceCopies(), [
        [report.payload],
        [report.payload],
      ]);

      assert.equal(await link.getAttribute("inert"), "");
      assert.equal(await page.locator("#logout").isDisabled(), true);
      assert.ok(
        (await opacity()) < enabledOpacity,
        "the pending link is visibly dimmed",
      );
      await assertRecordingClickStaysInLobby(page, link);
      await page.locator(".advanced-settings > summary").focus();
      await page.keyboard.press("Tab");
      assert.equal(await isFocused(page.locator("#progress-problem")), true);
      assert.equal(page.url(), `${base}/`);
      assert.deepEqual(await deviceCopies(), [
        [report.payload],
        [report.payload],
      ]);
    } finally {
      clearTimeout(deleteDeadline);
      releaseDelete();
    }

    const status = page.locator("#report-delete-status");
    await status
      .getByText("Saved reports and progress were deleted.")
      .waitFor();
    assert.deepEqual(await deviceCopies(), [[], []]);
    assert.equal(await page.locator("#logout").isEnabled(), true);
    assert.equal(await isFocused(status), true);
    await page.getByRole("link", { name: "Your recordings" }).click();
    await page.waitForURL(`${base}/replay.html`);
  },
);

for (const account of [true, false]) {
  lobbyTest(
    `the problem filter keeps ${account ? "account" : "device"} history and charts in sync`,
    async (page) => {
      session = { signedIn: account, user: { login: "candidate" } };
      const saved = [55, 85, 70, 90, 80].map((score, index) => {
        const selected = index % 2 === 0;
        const problemId = selected ? EASY[0] : "retired-problem";
        const { payload } = focusedAttempt(problemId, {
          phase: "Algorithm",
          assessed: true,
          weaknesses: [selected ? "Explain complexity" : "Trace an example"],
        });
        Object.assign(payload, {
          id: `attempt-${index}`,
          date: `2026-01-0${index + 1}T00:00:00Z`,
          problemTitle: selected ? "Chargeback Pair Match" : "Retired problem",
          difficulty: "Easy",
          language: index === 3 ? "java" : "python",
          durationMin: 45,
        });
        payload.report.topics = [selected ? "arrays" : "stacks"];
        payload.report.frameworkAssessment.phases.find(
          (row) => row.phase === "Algorithm",
        ).score = score;
        return payload;
      });
      if (account) {
        reports = saved.map((payload) => ({ id: payload.id, payload }));
      } else {
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, saved);
      }
      await lobby(page);
      const problem = page.getByRole("combobox", {
        name: "Problem",
        exact: true,
      });
      const rows = page.locator("#attempt-history > li");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 5,
      );
      assert.deepEqual(await problem.locator("option").allTextContents(), [
        "All problems",
        "Chargeback Pair Match",
        "Retired problem",
      ]);
      const recent = await page
        .locator("#recent-performance-summary")
        .textContent();
      const selectedCard = await page
        .locator(".problem-card.selected")
        .getAttribute("data-problem");
      await problem.selectOption(EASY[0]);
      assert.equal(await problem.inputValue(), EASY[0]);

      await problem.focus();
      await page.keyboard.press("Tab");

      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "progress-difficulty",
      );
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 3,
      );
      assert.match(
        await page.locator("#progress-summary").textContent(),
        /3 of 5 attempts match these filters/,
      );
      assert.ok(
        (await rows.allTextContents()).every((text) =>
          text.includes("Chargeback Pair Match"),
        ),
      );
      await page
        .locator("#progress-trends")
        .getByRole("button", { name: "Algorithm", exact: true })
        .click();
      assert.equal(
        await page
          .locator("#progress-chart-description-reacto-algorithm")
          .textContent(),
        "Attempt 1: 55, Rubric v1. Attempt 2: 70, Rubric v1. Attempt 3: 80, Rubric v1.",
      );
      assert.match(
        await page.locator("#progress-topics").textContent(),
        /arrays: 3 attempts/,
      );
      assert.doesNotMatch(
        await page.locator("#progress-topics").textContent(),
        /stacks/,
      );
      assert.match(
        await page.locator("#progress-weaknesses").textContent(),
        /flagged in 3 of 3 assessed attempts/,
      );
      assert.doesNotMatch(
        await page.locator("#progress-weaknesses").textContent(),
        /Trace an example/,
      );
      assert.equal(
        await page.locator("#recent-performance-summary").textContent(),
        recent,
      );
      assert.equal(
        await page
          .locator(".problem-card.selected")
          .getAttribute("data-problem"),
        selectedCard,
      );

      await page.selectOption("#progress-language", "java");
      await reaches(page, () =>
        document
          .querySelector("#progress-summary")
          .textContent.startsWith("No saved attempts match"),
      );
      assert.equal(await rows.count(), 0);
      assert.equal(await page.locator("#progress-trends > *").count(), 0);
      assert.equal(await problem.inputValue(), EASY[0]);
      await problem.selectOption("all");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 1,
      );
      assert.match(await rows.textContent(), /Retired problem/);
      assert.equal(
        await page.locator("#progress-language").inputValue(),
        "java",
      );
      await page.selectOption("#progress-language", "all");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 5,
      );
      await problem.selectOption(EASY[0]);

      for (const remaining of [2, 1, 0]) {
        page.once("dialog", (dialog) => dialog.accept());
        await rows.first().locator("[data-delete-report]").click();
        await reaches(
          page,
          (expected) =>
            document.querySelectorAll("#attempt-history > li").length ===
            expected,
          remaining || 2,
        );
        assert.equal(await problem.inputValue(), remaining ? EASY[0] : "all");
      }
      assert.deepEqual(await problem.locator("option").allTextContents(), [
        "All problems",
        "Retired problem",
      ]);
      assert.equal(
        await page
          .locator("#progress-chart-description-reacto-algorithm")
          .textContent(),
        "Attempt 1: 85, Rubric v1. Attempt 2: 90, Rubric v1.",
      );
      if (account)
        assert.deepEqual(deletedIds, ["attempt-4", "attempt-2", "attempt-0"]);
      else
        assert.equal(
          await page.evaluate(
            () => JSON.parse(localStorage.getItem("codetrial_history")).length,
          ),
          2,
        );
      const bounds = await problem.boundingBox();
      assert.ok(
        bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width,
      );
      if (!account) {
        const filters = await page.locator(".progress-filters").boundingBox();
        assert.ok(Math.abs(bounds.width - filters.width) < 1);
      }
    },
    {
      viewport: account
        ? { width: 1280, height: 900 }
        : { width: 390, height: 844 },
    },
  );
}

for (const account of [true, false]) {
  lobbyTest(
    `the workspace filter keeps ${account ? "account" : "device"} history and charts in sync`,
    async (page) => {
      session = { signedIn: account, user: { login: "candidate" } };
      const saved = [55, 70, 90].map((score, index) => {
        const whiteboard = index === 1;
        const { payload } = focusedAttempt(EASY[0], {
          phase: "Algorithm",
          assessed: true,
          weaknesses: [whiteboard ? "Trace an example" : "Explain complexity"],
        });
        Object.assign(payload, {
          id: `attempt-${index}`,
          date: `2026-01-0${index + 1}T00:00:00Z`,
          difficulty: "Easy",
          language: "python",
          durationMin: 45,
          interviewMode: whiteboard ? "whiteboard" : "coding",
        });
        payload.report.topics = [whiteboard ? "boards" : "arrays"];
        payload.report.frameworkAssessment.phases.find(
          (row) => row.phase === "Algorithm",
        ).score = score;
        return payload;
      });
      if (account) {
        reports = saved.map((payload) => ({ id: payload.id, payload }));
      } else {
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, saved);
      }
      await lobby(page);
      const mode = page.getByRole("combobox", {
        name: "Workspace",
        exact: true,
      });
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 3,
      );
      assert.deepEqual(await mode.locator("option").allTextContents(), [
        "All workspaces",
        "Editor",
        "Whiteboard",
      ]);

      await mode.selectOption("whiteboard");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 1,
      );
      assert.match(
        await page.locator("#progress-summary").textContent(),
        /1 of 3 attempts match these filters/,
      );
      assert.match(
        await page.locator("#progress-topics").textContent(),
        /boards: 1 attempt/,
      );
      assert.doesNotMatch(
        await page.locator("#progress-topics").textContent(),
        /arrays/,
      );
      assert.match(
        await page.locator("#progress-weaknesses").textContent(),
        /flagged in 1 of 1 assessed attempt/,
      );
      assert.doesNotMatch(
        await page.locator("#progress-weaknesses").textContent(),
        /Explain complexity/,
      );

      await mode.selectOption("coding");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 2,
      );
      await page
        .locator("#progress-trends")
        .getByRole("button", { name: "Algorithm", exact: true })
        .click();
      assert.equal(
        await page
          .locator("#progress-chart-description-reacto-algorithm")
          .textContent(),
        "Attempt 1: 55, Rubric v1. Attempt 2: 90, Rubric v1.",
      );

      await mode.selectOption("all");
      await reaches(
        page,
        () => document.querySelectorAll("#attempt-history > li").length === 3,
      );
    },
  );
}

for (const account of [true, false]) {
  lobbyTest(
    `past attempt rows show recorded scores in ${account ? "account" : "device"} history`,
    async (page) => {
      session = { signedIn: account, user: { login: "candidate" } };
      const cases = [
        [
          {
            decision: "HIRE",
            codingScore: 82,
            communicationScore: 74,
            interviewMode: "whiteboard",
          },
          "HIRE · Coding 82/100 · Communication 74/100",
        ],
        [
          {
            decision: "NO_HIRE",
            codingScore: 55,
            communicationScore: 68,
          },
          "NO HIRE · Board work 55/100 · Communication 68/100",
        ],
        [
          { decision: "HIRE", codingScore: 82, communicationScore: null },
          "HIRE · Coding 82/100 · Communication not assessed",
        ],
        [
          {
            decision: "NO_HIRE",
            codingScore: 0,
            communicationScore: 45,
            hintsUsed: 0,
          },
          "NO HIRE · Coding 0/100 · Communication 45/100",
        ],
        [
          {
            decision: "HIRE",
            incomplete: true,
            codingScore: 82,
            communicationScore: 74,
          },
          "INCOMPLETE",
        ],
        [{ codingScore: 82, communicationScore: 74 }, "UNSCORED"],
        [
          { decision: "UNKNOWN", codingScore: 82, communicationScore: 74 },
          "UNSCORED",
        ],
        [
          { decision: "HIRE", communicationScore: 74 },
          "HIRE · Communication 74/100",
        ],
        [
          { decision: "HIRE", codingScore: null, communicationScore: 74 },
          "HIRE · Communication 74/100",
        ],
        [
          { decision: "HIRE", codingScore: "82", communicationScore: 74 },
          "HIRE · Communication 74/100",
        ],
        [{ decision: "HIRE", codingScore: 82 }, "HIRE · Coding 82/100"],
        [
          { decision: "HIRE", codingScore: 82, communicationScore: "74" },
          "HIRE · Coding 82/100",
        ],
        [{ decision: "HIRE" }, "HIRE"],
        [
          { decision: "HIRE", communicationScore: 0 },
          "HIRE · Communication 0/100",
        ],
        [
          {
            decision: "HIRE",
            codingScore: 82,
            communicationScore: 74,
            interviewContract: { ...ACTIVE_CONTRACT, reportSchemaVersion: 999 },
          },
          "INCOMPLETE",
        ],
        [
          {
            decision: "HIRE",
            codingScore: -5,
            communicationScore: 120,
            hintsUsed: 150,
          },
          "HIRE",
        ],
        [{ decision: "HIRE", codingScore: 82.5 }, "HIRE"],
      ];
      const saved = cases.map(([report], index) => ({
        id: `scores-${index}`,
        problemId: EASY[0],
        problemTitle: `${index === 1 ? "Whiteboard interview " : ""}Score example ${index}`,
        difficulty: "Easy",
        ...(index === 0 && { interviewMode: "editor" }),
        ...(index === 1
          ? { interviewMode: "whiteboard" }
          : { language: "python" }),
        date: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        report,
      }));
      if (account)
        reports = saved.map((payload) => ({ id: payload.id, payload }));
      else
        await page.addInitScript((entries) => {
          localStorage.setItem("codetrial_history", JSON.stringify(entries));
        }, saved);
      await lobby(page);
      await page
        .getByLabel("Attempts per page", { exact: true })
        .selectOption("20");
      const rows = page.locator("#attempt-history > li");
      await reaches(
        page,
        (count) =>
          document.querySelectorAll("#attempt-history > li").length === count,
        cases.length,
      );
      for (const [index, [, summary]] of cases.entries()) {
        const row = rows.filter({ hasText: `Score example ${index} ·` });
        const line = row.locator(":scope > p");
        const text = (await line.innerText()).replaceAll("\u00a0", " ");
        assert.ok(await line.isVisible());
        assert.equal(
          text.slice(text.indexOf(" · Easy · ")),
          ` · Easy · ${index === 1 ? "Language not recorded" : "Python"} · ${summary}`,
        );
        for (const score of await row
          .locator(".attempt-score")
          .allTextContents())
          assert.ok(score.startsWith("·\u00a0"), JSON.stringify(score));
        assert.ok(await row.locator(":scope > div").isHidden());
      }
      const board = rows.filter({ hasText: "Score example 1 ·" });
      const incomplete = rows.filter({ hasText: "Score example 4 ·" });
      await incomplete.getByRole("button", { name: "Open report" }).click();
      const incompleteCard = incomplete.locator(":scope > div");
      assert.ok(
        await incompleteCard
          .getByText("INCOMPLETE", { exact: true })
          .isVisible(),
      );
      assert.equal(
        await incompleteCard.getByText("UNSCORED", { exact: true }).count(),
        0,
      );
      await incomplete.getByRole("button", { name: "Collapse report" }).click();
      const unscored = rows.filter({ hasText: "Score example 5 ·" });
      await unscored.getByRole("button", { name: "Open report" }).click();
      assert.ok(
        await unscored
          .getByRole("heading", { name: "No evaluation" })
          .isVisible(),
      );
      assert.equal(await unscored.locator(".score-grid").count(), 0);
      assert.ok(
        await unscored.getByText("UNSCORED", { exact: true }).isVisible(),
      );
      await unscored.getByRole("button", { name: "Collapse report" }).click();
      for (const [index, expected] of [
        [0, ["82 / 100", "74 / 100"]],
        [1, ["55 / 100", "68 / 100"]],
        [2, ["82 / 100", "Not assessed"]],
        [3, ["0 / 100", "45 / 100"]],
        [9, ["Not recorded", "74 / 100"]],
        [11, ["82 / 100", "Not recorded"]],
        [12, ["Not recorded", "Not recorded"]],
        [15, ["Not recorded", "Not recorded"]],
        [16, ["Not recorded", "Not recorded"]],
      ]) {
        const row = rows.filter({ hasText: `Score example ${index} ·` });
        await row.getByRole("button", { name: "Open report" }).click();
        assert.deepEqual(
          await row.locator(".score-grid strong").allTextContents(),
          expected,
        );
        if (index === 1) {
          assert.ok(
            await row
              .locator(".score-grid")
              .getByText("Board work")
              .isVisible(),
          );
          assert.equal(await row.locator(".final-code").count(), 0);
        }
        if (index === 0) {
          assert.ok(
            await row
              .locator(".score-grid")
              .getByText("Coding", { exact: true })
              .isVisible(),
          );
          assert.equal(await row.locator(".final-code").count(), 1);
        }
        if (index === 12 || index === 15)
          assert.ok(
            await row
              .getByText("Hints used during the session: Not recorded")
              .isVisible(),
          );
        if (index === 3)
          assert.ok(
            await row.getByText("0 hints used during the session").isVisible(),
          );
        await row.getByRole("button", { name: "Collapse report" }).click();
      }
      assert.deepEqual(
        await board.locator(".attempt-score").allTextContents(),
        ["·\u00a0Board work 55/100", "·\u00a0Communication 68/100"],
      );
      for (const width of [320, 360, 390, 640]) {
        await page.setViewportSize({ width, height: 844 });
        for (const score of await rows.locator(".attempt-score").all()) {
          const bounds = await score.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const rects = [...range.getClientRects()].map(({ x, right }) => ({
              x,
              right,
            }));
            const text = element.firstChild;
            range.setStart(text, 0);
            range.setEnd(text, text.data.indexOf(" "));
            return { rects, prefixLines: range.getClientRects().length };
          });
          assert.equal(bounds.prefixLines, 1);
          assert.ok(bounds.rects.length > 0);
          assert.ok(
            bounds.rects.every(({ x, right }) => x >= 0 && right <= width),
            `Score ${await score.textContent()} exceeds ${width}px: ${JSON.stringify(bounds.rects)}`,
          );
        }
        const pageWidth = await page.evaluate(
          () => document.documentElement.scrollWidth,
        );
        assert.ok(
          pageWidth <= width,
          `Page width ${pageWidth} exceeds ${width}px`,
        );
      }
    },
  );
}

lobbyTest(
  "a filtered attempt list deletes the report the row shows",
  async (page) => {
    reports = [
      namedAttempt("a", "python", 1),
      namedAttempt("b", "cpp", 2),
      namedAttempt("c", "python", 3),
    ];
    await lobby(page);
    await page.selectOption("#progress-language", "python");
    const rows = () =>
      page.locator("#attempt-history > li > p").allTextContents();
    assert.equal((await rows()).length, 2);
    // Newest first, so the first row shown is the third report stored and the
    // first report stored is not on screen at all.
    const first = page
      .locator("#attempt-history > li")
      .first()
      .getByRole("button", { name: /^Delete the / });

    page.once("dialog", (dialog) => dialog.dismiss());
    await first.click();
    assert.deepEqual(deletedIds, []);

    page.once("dialog", (dialog) => {
      assert.match(dialog.message(), /report for Attempt c\?/);
      return dialog.accept();
    });
    await first.click();
    await reaches(
      page,
      () => document.querySelector("#report-delete-status").textContent !== "",
    );
    assert.deepEqual(deletedIds, ["c"]);
    assert.deepEqual(
      reports.map((report) => report.id),
      ["a", "b"],
    );
    assert.equal(
      await page.locator("#progress-language").inputValue(),
      "python",
      "the filter outlived the reload",
    );
    const left = await rows();
    assert.equal(left.length, 1);
    assert.match(left[0], /Attempt a/);
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "The report was deleted.",
    );
    assert.equal(
      deleteRequests,
      0,
      "one report deleted was every report deleted",
    );
  },
);

lobbyTest(
  "two attempts on one day have Delete buttons that name different reports",
  async (page) => {
    const attempt = (id, time) => ({
      id,
      problemId: EASY[0],
      payload: {
        id,
        problemId: EASY[0],
        problemTitle: "Same problem",
        language: "python",
        date: `2026-01-01T${time}:00Z`,
        report: { decision: "HIRE" },
      },
    });
    reports = [attempt("morning", "09:00"), attempt("evening", "18:30")];
    await lobby(page);
    const names = await page
      .locator("#attempt-history [data-delete-report]")
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      );
    assert.equal(names.length, 2);
    assert.notEqual(names[0], names[1]);
  },
);

lobbyTest(
  "deleting a row leaves focus in the list and announces the result",
  async (page) => {
    const attempt = (id, day) => ({
      id,
      problemId: EASY[0],
      payload: {
        id,
        problemId: EASY[0],
        problemTitle: `Attempt ${id}`,
        language: "python",
        date: `2026-01-0${day}T00:00:00Z`,
        report: { decision: "HIRE" },
      },
    });
    reports = [attempt("a", 1), attempt("b", 2), attempt("c", 3)];
    await lobby(page);
    page.once("dialog", (dialog) => dialog.accept());
    // Newest first, so the second row shown is "b" and "a" takes its place.
    await page.locator("#attempt-history [data-delete-report]").nth(1).click();
    await reaches(
      page,
      () => document.querySelector("#report-delete-status").textContent !== "",
    );
    assert.deepEqual(deletedIds, ["b"]);
    assert.equal(
      await page.locator("#report-delete-status").getAttribute("role"),
      "status",
    );
    assert.match(
      await page.evaluate(() =>
        document.activeElement.getAttribute("aria-label"),
      ),
      /report for Attempt a$/,
    );
  },
);

lobbyTest(
  "a device row still deletes after the first session check failed",
  async (page) => {
    session = { signedIn: false };
    await page.addInitScript(
      (entry) => {
        if (!localStorage.getItem("codetrial_history")) {
          localStorage.setItem("codetrial_history", JSON.stringify([entry]));
        }
      },
      {
        id: "local",
        problemId: EASY[0],
        date: "2026-01-04T00:00:00Z",
        report: { decision: "HIRE" },
      },
    );
    failing.add("/api/session");
    await lobby(page);
    // One flaky call at load, answered on the recheck: the list drawn was this
    // device's, and that is the copy there is to delete.
    failing.delete("/api/session");
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#attempt-history [data-delete-report]").click();
    await reaches(
      page,
      () => document.querySelector("#report-delete-status").textContent !== "",
    );
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "The report was deleted.",
    );
    assert.deepEqual(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("codetrial_history")),
      ),
      [],
    );
  },
);

lobbyTest(
  "a back/forward restore holds the row deletes down until the lobby reloads",
  async (page) => {
    reports = [
      {
        ...savedAttempt(EASY[0]),
        id: "kept",
        payload: { ...savedAttempt(EASY[0]).payload, id: "kept" },
      },
    ];
    await lobby(page);
    const remove = page.locator("#attempt-history [data-delete-report]");
    assert.equal(await remove.isDisabled(), false);
    const release = holdHistory();
    await restore(page);
    assert.equal(await remove.isDisabled(), true);
    release();
    await awaitReady(page);
    assert.equal(await remove.isDisabled(), false);
  },
);

lobbyTest(
  "an account delete this device could not follow shows the copy it kept",
  async (page) => {
    const entry = {
      id: "both",
      problemId: EASY[0],
      date: "2026-01-03T00:00:00Z",
      report: { decision: "HIRE" },
    };
    reports = [{ id: "both", problemId: EASY[0], payload: entry }];
    await page.addInitScript((saved) => {
      localStorage.setItem("codetrial_history", JSON.stringify([saved]));
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function writeHistory(key, value) {
        if (key === "codetrial_history") throw new Error("blocked");
        return setItem.call(this, key, value);
      };
    }, entry);
    await lobby(page);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#attempt-history [data-delete-report]").click();
    await reaches(
      page,
      () => document.querySelector("#report-delete-status").textContent !== "",
    );
    assert.deepEqual(reports, []);
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "The report was deleted from your account, but its copy on this device could not be deleted.",
    );
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /saved on this device/,
    );
    assert.equal(await page.locator("#attempt-history > li").count(), 1);
  },
);

lobbyTest("a row without an id offers no delete", async (page) => {
  reports = [savedAttempt(EASY[0])];
  await lobby(page);
  assert.equal(
    await page
      .locator("#attempt-history")
      .getByRole("button", { name: /^Delete/ })
      .count(),
    0,
  );
});

lobbyTest(
  "a phase row lists three weaknesses and folds the rest where they can still be read",
  async (page) => {
    const ranked = [
      "Explain the algorithm before coding",
      "Justify time complexity",
      "Justify space complexity",
      "Name an alternative",
    ];
    reports = [
      focusedAttempt(EASY[0], {
        phase: "Algorithm",
        weaknesses: ranked,
        assessed: true,
      }),
    ];
    await lobby(page);
    await reaches(page, () =>
      document.querySelector("#progress-weaknesses > li"),
    );

    const row = await page.evaluate(() => {
      const item = document.querySelector("#progress-weaknesses > li");
      const list = document.querySelector("#progress-weaknesses");
      return {
        note: document
          .getElementById(list.getAttribute("aria-describedby"))
          ?.textContent.trim()
          .slice(0, 16),
        heading: item.querySelector(":scope > p").textContent,
        shown: [...item.querySelectorAll(":scope > ul > li")].map(
          (node) => node.textContent,
        ),
        summary: item.querySelector(":scope > details > summary")?.textContent,
        folded: [...item.querySelectorAll(":scope > details > ul > li")].map(
          (node) => node.textContent,
        ),
      };
    });
    assert.deepEqual(
      row,
      {
        note: "Each row counts ",
        heading: "REACTO · Algorithm · flagged in 1 of 1 assessed attempt",
        shown: ranked.slice(0, 3),
        summary: "1 more weakness",
        folded: ranked.slice(3),
      },
      "the report's highest-ranked weakness is shown, and the notice is not one more list item",
    );
  },
);

lobbyTest(
  "deleting saved reports clears the selected practice focus",
  async (page) => {
    reports = [focusedAttempt(EASY[0])];
    await lobby(page);
    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: /^Practice this:/ })
      .first()
      .click();
    await page.locator("#carry-forward > summary").click();
    await page.check("#practice-focus-share-input");
    page.once("dialog", (dialog) => dialog.accept());
    await page.click("#delete-reports");
    await reaches(
      page,
      () =>
        document.querySelector("#report-delete-status").textContent ===
        "Saved reports and progress were deleted.",
    );
    assert.equal(await page.locator("#practice-focus").isHidden(), true);
    assert.equal(
      await page.locator("#practice-focus-share-input").isChecked(),
      false,
    );
  },
);

lobbyTest(
  "a failed report deletion retains the current progress",
  async (page) => {
    session.recordingAvailable = true;
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    failing.add("/api/reports");
    await deleteReports(page);

    assert.equal(deleteRequests, 1);
    assert.equal(await page.locator("#history").isHidden(), false);
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /1 of 1 attempts match these filters/,
    );
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Could not delete saved reports. Your reports may not have been removed.",
    );
    const link = page.getByRole("link", { name: "Your recordings" });
    assert.equal(await link.getAttribute("inert"), null);
    await link.click();
    await page.waitForURL(`${base}/replay.html`);
  },
);

lobbyTest(
  "a signed-in account can erase reports saved only on this device",
  async (page) => {
    await page.addInitScript(
      (entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
      },
      {
        problemId: EASY[0],
        date: "2026-01-03T00:00:00Z",
        report: { decision: "HIRE" },
      },
    );
    await lobby(page);
    assert.equal(await page.locator("#history").isHidden(), true);
    assert.equal(await page.locator("#delete-reports").isVisible(), true);
    await deleteReports(page);

    assert.equal(
      await page.evaluate(() => localStorage.getItem("codetrial_history")),
      null,
    );
    assert.equal(await page.locator("#delete-reports").isHidden(), true);
  },
);

lobbyTest(
  "an unavailable account check retains visible local reports",
  async (page) => {
    await page.addInitScript(
      (entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
      },
      {
        problemId: EASY[0],
        date: "2026-01-04T00:00:00Z",
        report: { decision: "HIRE" },
      },
    );
    failing.add("/api/session");
    await lobby(page);
    await deleteReports(page);

    assert.notEqual(
      await page.evaluate(() => localStorage.getItem("codetrial_history")),
      null,
    );
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Could not delete saved reports. Your reports may not have been removed.",
    );
  },
);

lobbyTest(
  "a partial clear stays visible when local storage cannot be read",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await page.addInitScript(() => {
      const getItem = Storage.prototype.getItem;
      const removeItem = Storage.prototype.removeItem;
      Storage.prototype.getItem = function readHistory(key) {
        if (key === "codetrial_history") throw new Error("blocked");
        return getItem.call(this, key);
      };
      Storage.prototype.removeItem = function removeHistory(key) {
        if (key === "codetrial_history") throw new Error("blocked");
        return removeItem.call(this, key);
      };
    });
    await lobby(page);
    await deleteReports(page);

    assert.equal(await page.locator("#history").isHidden(), true);
    assert.equal(await page.locator("#report-delete-status").isVisible(), true);
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Account reports were deleted, but reports saved on this device could not be deleted.",
    );
  },
);

lobbyTest(
  "blocked local storage does not prevent account deletion",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    });
    await lobby(page);
    await deleteReports(page);

    assert.equal(deleteRequests, 1);
    assert.deepEqual(reports, []);
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Account reports were deleted, but reports saved on this device could not be deleted.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "report-delete-status",
    );
  },
);

lobbyTest(
  "a partial clear reloads local reports and states what remains",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await page.addInitScript(
      (entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
        const removeItem = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function removeHistory(key) {
          if (key === "codetrial_history") throw new Error("blocked");
          return removeItem.call(this, key);
        };
      },
      {
        problemId: EASY[1],
        date: "2026-01-02T00:00:00Z",
        report: { decision: "HIRE" },
      },
    );
    await lobby(page);
    await deleteReports(page);

    assert.equal(deleteRequests, 1);
    assert.deepEqual(reports, []);
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /saved on this device/,
    );
    assert.equal(
      await page.locator("#report-delete-status").textContent(),
      "Account reports were deleted, but reports saved on this device could not be deleted.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "report-delete-status",
    );
  },
);

lobbyTest(
  "a partial clear saves the device list's page without the account login",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await page.addInitScript(
      (entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
        const removeItem = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function removeHistory(key) {
          if (key === "codetrial_history") throw new Error("blocked");
          return removeItem.call(this, key);
        };
      },
      {
        problemId: EASY[1],
        date: "2026-01-02T00:00:00Z",
        report: { decision: "HIRE" },
      },
    );
    await page.goto(`${base}/#attempt-history-title`);
    await page.locator("#attempt-history > li").first().waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.click("#delete-reports");
    await reaches(
      page,
      () => document.querySelector("#report-delete-status").textContent !== "",
    );
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /saved on this device/,
    );
    const saved = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      return window.history.state?.attemptScroll;
    });
    assert.equal(saved.hash, "#attempt-history-title");
    assert.equal(saved.login, null);
  },
);

lobbyTest(
  "a cap under every length keeps the row usable and explains the effective limit",
  async (page) => {
    // Keep the page usable even when the server limit fits no duration button.
    session = {
      signedIn: true,
      user: { login: "candidate" },
      maxDurationMin: 15,
    };

    const state = await lobby(page);

    assert.deepEqual(state.durationsOff, []);
    assert.equal(state.duration, null);
    assert.match(state.durationNote, /limited to 15 minutes/);
  },
);

test("a failed history load leaves no other account's attempts behind", () => {
  // reports and progressNormalized outlive the panel: recommendations and
  // every filter change read them again. Clearing only the DOM left the lobby
  // answering from whichever history it had last loaded successfully, which
  // after a sign-out is a different person's.
  const shown = functionBody(read("web/app.js"), "showProgressError");
  assert.match(shown, /reports = \[\]/);
  assert.match(shown, /progressNormalized = \[\]/);
});

lobbyTest(
  "Enter in the GitHub field submits the account choice",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.fill("#github-login", "@candidate");
    const login = page.waitForRequest((request) =>
      request.url().endsWith("/api/login"),
    );
    await page.press("#github-login", "Enter");
    assert.deepEqual((await login).postDataJSON(), { login: "candidate" });
    await waitForText(page, "#account-status", "Signed in as candidate");
  },
);

for (const [label, events] of [
  ["composition", [["keydown", { key: "Enter", isComposing: true }]]],
  [
    "composition-end",
    [
      ["compositionend", { data: "composing" }],
      ["keydown", { key: "Enter", keyCode: 229, isComposing: false }],
    ],
  ],
]) {
  lobbyTest(
    `${label} Enter does not submit a GitHub username`,
    async (page) => {
      session = { signedIn: false, loginRequired: true };
      let release;
      holdLogin = new Promise((resolve) => (release = resolve));
      try {
        await lobby(page);
        await page.fill("#github-login", "composing");
        const login = page.waitForRequest((request) =>
          request.url().endsWith("/api/login"),
        );
        await page.evaluate((events) => {
          for (const [type, init] of events) {
            const Kind = type === "keydown" ? KeyboardEvent : CompositionEvent;
            document
              .querySelector("#github-login")
              .dispatchEvent(new Kind(type, { ...init, bubbles: true }));
          }
        }, events);
        // Hold the response so an early submit fails on its payload rather than
        // hiding the field while the test is still entering the committed name.
        await page.fill("#github-login", "candidate");
        await page.press("#github-login", "Enter");
        assert.deepEqual((await login).postDataJSON(), { login: "candidate" });
        release();
        await waitForText(page, "#account-status", "Signed in as candidate");
      } finally {
        release();
      }
    },
  );
}

lobbyTest(
  "Enter does not submit again while the GitHub choice is pending",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    let release;
    holdLogin = new Promise((resolve) => (release = resolve));
    const submitted = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/login")) submitted.push(request);
    });
    try {
      await lobby(page);
      await page.fill("#github-login", "candidate");
      const login = page.waitForRequest((request) =>
        request.url().endsWith("/api/login"),
      );
      await page.press("#github-login", "Enter");
      await login;
      assert.equal(await page.locator("#login-link").isDisabled(), true);
      await page.press("#github-login", "Enter");
      await page.press("#github-login", "Enter");
      release();
      await waitForText(page, "#account-status", "Signed in as candidate");
      assert.equal(submitted.length, 1);
    } finally {
      release();
    }
  },
);

lobbyTest(
  "a pending start owns the GitHub login until the interview opens",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    let release;
    holdLogin = new Promise((resolve) => (release = resolve));
    const submitted = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/login")) submitted.push(request);
    });
    try {
      const selected = await lobby(page);
      await page.evaluate(() => {
        const fetch = window.fetch;
        window.loginRequests = 0;
        window.fetch = (...args) => {
          if (args[0] === "/api/login") window.loginRequests += 1;
          return fetch(...args);
        };
      });
      await page.fill("#github-login", "candidate");
      const login = page.waitForRequest((request) =>
        request.url().endsWith("/api/login"),
      );
      await page.click("#start");
      await login;
      await page.press("#github-login", "Enter");
      // Both keyboard and mouse use the same header login handler.
      await page.evaluate(() => document.querySelector("#login-link").click());
      assert.equal(
        await page.evaluate(() => window.loginRequests),
        1,
        "the header sent another login while Start was pending",
      );
      release();
      await page.waitForURL(/\/interview/);
      assert.equal(
        submitted.length,
        1,
        "the header sent another login while Start was pending",
      );
      assert.equal(
        new URL(page.url()).searchParams.get("problem"),
        selected.card,
      );
    } finally {
      release();
    }
  },
);

lobbyTest(
  "a pending GitHub login prevents Start from sending another login",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    let release;
    holdLogin = new Promise((resolve) => (release = resolve));
    const submitted = [];
    const interviews = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/login")) submitted.push(request);
      if (new URL(request.url()).pathname === "/interview")
        interviews.push(request);
    });
    try {
      await lobby(page);
      await page.evaluate(() => {
        const fetch = window.fetch;
        window.loginRequests = 0;
        window.fetch = (...args) => {
          if (args[0] === "/api/login") window.loginRequests += 1;
          return fetch(...args);
        };
      });
      await page.fill("#github-login", "candidate");
      const login = page.waitForRequest((request) =>
        request.url().endsWith("/api/login"),
      );
      await page.press("#github-login", "Enter");
      await login;
      await page.evaluate(() => document.querySelector("#start").click());
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${pageOf("gas-station")}"]`);
      await page.evaluate(() => document.querySelector("#start").click());
      assert.equal(
        await page.evaluate(() => window.loginRequests),
        1,
        "Start sent another login while the header login was pending",
      );
      release();
      await waitForText(page, "#account-status", "Signed in as candidate");
      assert.equal(
        submitted.length,
        1,
        "Start sent another login while the header login was pending",
      );
      assert.equal(
        interviews.length,
        0,
        "Start raced the header login with an interview navigation",
      );
    } finally {
      release();
    }
  },
);

lobbyTest(
  "a successful GitHub login stays busy through the account and history refresh",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.evaluate(() => {
      const fetch = window.fetch;
      window.loginRequests = 0;
      window.fetch = (...args) => {
        if (args[0] === "/api/login") window.loginRequests += 1;
        return fetch(...args);
      };
    });
    const submitted = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/login")) submitted.push(request);
    });
    let releaseAccount;
    const holdAccount = new Promise((resolve) => (releaseAccount = resolve));
    const releaseReports = holdHistory();
    await page.route(`${base}/api/session`, async (route) => {
      await holdAccount;
      await route.continue();
    });
    const assertBusy = async () => {
      for (const selector of [
        "#start",
        "#random-problem",
        "#delete-reports",
        "#login-link",
      ]) {
        assert.equal(
          await page.locator(selector).isDisabled(),
          true,
          `${selector} was live during the account refresh`,
        );
      }
      await page.evaluate(() => {
        document.querySelector("#login-link").click();
        document.querySelector("#start").click();
      });
    };
    try {
      await page.fill("#github-login", "candidate");
      const account = page.waitForRequest((request) =>
        request.url().endsWith("/api/session"),
      );
      await page.press("#github-login", "Enter");
      await account;
      await assertBusy();
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${pageOf("gas-station")}"]`);
      assert.equal(
        await page.locator("#start").isDisabled(),
        true,
        "a card click re-armed Start during the account refresh",
      );
      const history = page.waitForRequest((request) =>
        request.url().endsWith("/api/reports"),
      );
      releaseAccount();
      await history;
      await assertBusy();
      releaseReports();
      await awaitReady(page);
      assert.equal(await page.locator("#start").isDisabled(), false);
      assert.equal(await page.locator("#random-problem").isDisabled(), false);
      assert.equal(await page.locator("#login-link").isHidden(), true);
      const loginRequests = await page.evaluate(() => {
        document
          .querySelector("#github-login")
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
        document.querySelector("#login-link").click();
        return window.loginRequests;
      });
      assert.equal(
        loginRequests,
        1,
        "a queued input submitted the hidden login button again",
      );
      assert.equal(
        submitted.length,
        1,
        "another login was sent during the account refresh",
      );
      assert.equal(new URL(page.url()).pathname, "/");
    } finally {
      releaseAccount();
      releaseReports();
    }
  },
);

lobbyTest("a failed GitHub login can be retried with Enter", async (page) => {
  session = { signedIn: false, loginRequired: true };
  failing.add("/api/login");
  await lobby(page);
  await page.fill("#github-login", "candidate");
  const failure = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/login") && response.status() === 500,
  );
  await page.press("#github-login", "Enter");
  await failure;
  await reaches(
    page,
    () =>
      document.querySelector("#account-status").textContent ===
      "Could not record GitHub username.",
  );
  assert.equal(
    await page.locator("#login-link").isDisabled(),
    false,
    "a failed login left the button disabled",
  );
  failing.delete("/api/login");
  const retry = page.waitForRequest((request) =>
    request.url().endsWith("/api/login"),
  );
  await page.press("#github-login", "Enter");
  assert.deepEqual((await retry).postDataJSON(), { login: "candidate" });
  await waitForText(page, "#account-status", "Signed in as candidate");
});

for (const trigger of ["Enter", "button"]) {
  lobbyTest(
    `${trigger} login refreshes the account without losing interview choices`,
    async (page) => {
      session = { signedIn: false, loginRequired: true };
      await page.addInitScript((entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
      }, focusedAttempt(EASY[0]).payload);
      await lobby(page);
      await page.locator("#carry-forward > summary").click();
      await page.check("#practice-focus-share-input");
      await toggleProblemPicker(page);
      await setLevel(page, "Hard", true);
      await page.click(`[data-problem="${MEDIUM[1]}"]`);
      await page.click('[data-duration="60"]');
      await page.click('[data-loop="coding_only"]');
      await page.locator(".advanced-settings > summary").click();
      await page.click("details.interview-context summary");
      await page.fill("#profile-role", "Backend engineer");
      await page.selectOption("#profile-seniority", "senior");
      await page.fill("#profile-company", "Example");
      await page.fill("#grounding-jd", "Must know Rust\nMust know SQL");
      await page
        .locator('#grounding-choices input[data-group="requirements"]')
        .nth(1)
        .check();
      await page.setInputFiles(
        "#grounding-resume",
        resumePdf("resume.pdf", "Skills: Rust, Go\nProjects\nBuilt a parser"),
      );
      await page
        .locator('#grounding-choices input[data-group="skills"]')
        .first()
        .check();
      await page
        .locator('#grounding-choices input[data-group="anchors"]')
        .first()
        .check();
      await page.check("#grounding-consent");
      const choices = await page
        .locator("#grounding-choices input")
        .evaluateAll((inputs) => inputs.map((input) => input.checked));
      const selected = await snapshot(page);
      await page.evaluate(() => {
        window.loginPageMarker = "same document";
      });
      const updated = focusedAttempt(MEDIUM[0]);
      updated.payload.report.improvementPlan[0].weakness = "Explain invariants";
      reports = [updated];
      await page.fill("#github-login", "candidate");
      if (trigger === "Enter") await page.press("#github-login", "Enter");
      else await page.click("#login-link");
      await reaches(
        page,
        () =>
          !document.querySelector("#start").disabled &&
          document.querySelector("#account-status").textContent ===
            "Signed in as candidate",
      );
      assert.equal(
        await page.evaluate(() => window.loginPageMarker),
        "same document",
        "login replaced the document",
      );
      const signedIn = await snapshot(page);
      assert.equal(signedIn.account, "Signed in as candidate");
      assert.equal(signedIn.card, selected.card);
      assert.equal(signedIn.duration, selected.duration);
      assert.deepEqual(signedIn.levels, selected.levels);
      assert.match(signedIn.history, /saved to your account/);
      assert.match(signedIn.focus, /Explain invariants/);
      assert.equal(
        await page.locator("#practice-focus-share-input").isChecked(),
        false,
        "a new practice focus inherited consent to the old text",
      );
      assert.equal(await page.locator("#grounding-consent").isChecked(), true);
      assert.deepEqual(
        await page
          .locator("#grounding-choices input")
          .evaluateAll((inputs) => inputs.map((input) => input.checked)),
        choices,
      );
      assert.deepEqual(await groundingText(page), [
        "Must know Rust",
        "Must know SQL",
        "Rust",
        "Go",
        "Built a parser",
      ]);
      await page.click("#start");
      await page.waitForURL(/\/interview/);
      const query = new URL(page.url()).searchParams;
      assert.equal(query.get("problem"), MEDIUM[1]);
      assert.equal(query.get("duration"), "60");
      assert.equal(query.get("loop"), "coding_only");
      assert.equal(query.get("role"), "Backend engineer");
      assert.equal(query.get("seniority"), "senior");
      assert.equal(query.get("company"), "Example");
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("codetrial.interview-grounding.v1"),
        ),
        null,
        "a coding-only start stored snippets",
      );
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("codetrial.sharedPracticeFocus"),
        ),
        null,
      );
    },
  );
}

lobbyTest(
  "an account check can be retried without recording the GitHub username again",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    failing.add("/api/session");
    const submitted = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/login")) submitted.push(request);
    });
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await reaches(
      page,
      () =>
        document.querySelector("#login-link").textContent ===
        "Retry account check",
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /account could not be refreshed/,
    );
    assert.equal(await page.locator("#github-login").isHidden(), true);
    assert.equal(await page.locator("#login-link").isVisible(), true);
    assert.equal(await page.locator("#login-link").isDisabled(), false);
    assert.equal(await page.locator("#start").isDisabled(), true);
    await toggleProblemPicker(page);
    await page.click(`[data-problem="${MEDIUM[1]}"]`);
    assert.equal(
      await page.locator("#start").isDisabled(),
      true,
      "a card click bypassed the unfinished account check",
    );
    failing.delete("/api/session");
    reports = [savedAttempt(EASY[0])];
    const account = page.waitForRequest((request) =>
      request.url().endsWith("/api/session"),
    );
    await page.click("#login-link");
    await account;
    await awaitReady(page);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
    assert.equal(await page.locator("#start").isDisabled(), false);
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /1 of 1 attempts match these filters/,
    );
    assert.equal(
      submitted.length,
      1,
      "retry recorded the same GitHub username again",
    );
    // A later failed account read uses the normal sign-in path again. Its
    // button must not retain the earlier GET-only retry label.
    failing.add("/api/session");
    await restore(page);
    await reaches(
      page,
      () =>
        document.querySelector("#account-status").textContent === "Signed out",
    );
    assert.equal(await page.locator("#login-link").textContent(), "Use GitHub");
  },
);

lobbyTest(
  "a login without a signed-in session returns to the GitHub choice",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.route(
      `${base}/api/session`,
      (route) =>
        route.fulfill({
          json: { signedIn: false, loginRequired: true },
        }),
      { times: 1 },
    );
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await reaches(page, () =>
      document
        .querySelector("#account-status")
        .textContent.includes("no signed-in session"),
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /no signed-in session/,
    );
    assert.equal(await page.locator("#github-login").isVisible(), true);
    assert.equal(await page.locator("#login-link").textContent(), "Use GitHub");
    assert.equal(await page.locator("#login-link").isDisabled(), false);
    assert.equal(
      await page.locator("#start").textContent(),
      "Use GitHub to start",
    );
    const retry = page.waitForRequest((request) =>
      request.url().endsWith("/api/login"),
    );
    await page.click("#login-link");
    await retry;
    await reaches(
      page,
      () =>
        document.querySelector("#account-status").textContent ===
        "Signed in as candidate",
    );
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
  },
);

lobbyTest(
  "failed account history after login clears stale local progress and focus",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await page.addInitScript((entry) => {
      localStorage.setItem("codetrial_history", JSON.stringify([entry]));
    }, focusedAttempt(EASY[0]).payload);
    await lobby(page);
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /1 of 1 attempts match these filters/,
    );
    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: /^Practice this:/ })
      .first()
      .click();
    assert.match(
      await page.locator("#practice-focus").textContent(),
      /^Selected practice focus/,
    );
    const problem = page.getByRole("combobox", {
      name: "Problem",
      exact: true,
    });
    await problem.selectOption(EASY[0]);
    assert.equal(await problem.locator("option").count(), 2);
    const workspace = page.getByRole("combobox", {
      name: "Workspace",
      exact: true,
    });
    await workspace.selectOption("coding");
    await page.locator("#carry-forward > summary").click();
    await page.check("#practice-focus-share-input");
    failing.add("/api/reports");
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await reaches(
      page,
      () =>
        !document.querySelector("#start").disabled &&
        document
          .querySelector("#history")
          .textContent.includes("Could not load saved account progress."),
    );
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
    assert.equal(await page.locator("#start").isDisabled(), false);
    assert.match(
      await page.locator("#history").textContent(),
      /Could not load saved account progress/,
    );
    assert.deepEqual(await problem.locator("option").allTextContents(), [
      "All problems",
    ]);
    assert.equal(await problem.inputValue(), "all");
    assert.deepEqual(await workspace.locator("option").allTextContents(), [
      "All workspaces",
    ]);
    assert.equal(await workspace.inputValue(), "all");
    assert.equal(await page.locator("#attempt-history").textContent(), "");
    assert.equal(await page.locator("#practice-focus").isHidden(), true);
    assert.equal(
      await page.locator("#practice-focus-share-input").isChecked(),
      false,
    );
    await page.click("#random-problem");
    assert.equal(
      await page.locator("#practice-focus").isHidden(),
      true,
      "a redraw revived stale local history",
    );
  },
);

lobbyTest(
  "an account refresh clamps a manual duration to the server recording cap",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.route(
      `${base}/api/session`,
      (route) =>
        route.fulfill({
          json: {
            signedIn: true,
            user: { login: "candidate" },
            maxDurationMin: 30,
          },
        }),
      { times: 1 },
    );
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await awaitReady(page);
    const state = await snapshot(page);
    assert.equal(state.duration, "30");
    assert.deepEqual(state.durationsOff, ["45", "60"]);
    assert.match(state.durationNote, /at most 30 minutes/);
  },
);

lobbyTest(
  "an older login refresh cannot re-arm controls while the restored history is pending",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.evaluate(queueHistory);
    try {
      await page.fill("#github-login", "candidate");
      await page.press("#github-login", "Enter");
      await page.waitForFunction(() => window.pendingHistory.length === 1);
      await restore(page);
      await page.waitForFunction(() => window.pendingHistory.length === 2);
      await page.evaluate(
        async (reports) => {
          window.pendingHistory[0](reports);
          await new Promise(requestAnimationFrame);
        },
        [focusedAttempt(EASY[0])],
      );
      for (const selector of [
        "#start",
        "#login-link",
        "#random-problem",
        "#delete-reports",
      ]) {
        assert.equal(
          await page.locator(selector).isDisabled(),
          true,
          `${selector} was re-armed by the older refresh`,
        );
      }
      await page.evaluate(
        async (reports) => {
          window.pendingHistory[1](reports);
          await new Promise(requestAnimationFrame);
        },
        [savedAttempt(MEDIUM[0])],
      );
      assert.equal(await page.locator("#start").isDisabled(), false);
      assert.equal(await page.locator("#random-problem").isDisabled(), false);
      assert.equal(
        await page.locator("#account-status").textContent(),
        "Signed in as candidate",
      );
      assert.match(
        await page.locator("#progress-summary").textContent(),
        /1 of 1 attempts match these filters/,
      );
      assert.equal((await snapshot(page)).card, MEDIUM[0]);
      assert.equal(
        await page.locator("#practice-focus").isHidden(),
        true,
        "the older history replaced the current reports",
      );
    } finally {
      await page.evaluate(() =>
        window.pendingHistory.forEach((release) => release([])),
      );
    }
  },
);

/// The request stays pending until the application's own timeout signal aborts.
/// Keeping headers and body stalls separate catches a timeout that stops as
/// soon as fetch resolves, before response.json has consumed the response.
async function stallTimedRequest(
  page,
  { url, after = 0, body = false, status = 200 },
) {
  await page.addInitScript(
    ({ url, after, body, status }) => {
      const timers = new WeakMap();
      AbortSignal.timeout = (delay) => {
        const controller = new AbortController();
        timers.set(controller.signal, { controller, delay });
        return controller.signal;
      };
      const fetch = window.fetch.bind(window);
      let matched = 0;
      window.lobbyRequests = [];
      window.fetch = (path, options = {}) => {
        window.lobbyRequests.push({ path, method: options.method ?? "GET" });
        if (path !== url || matched++ !== after) return fetch(path, options);
        const signal = options.signal;
        const timer = timers.get(signal);
        window.stalledRequest = {
          hasSignal: signal instanceof AbortSignal,
          delay: timer?.delay,
          aborted: false,
          expire: () =>
            timer?.controller.abort(
              new DOMException("Request timed out", "TimeoutError"),
            ),
        };
        const onAbort = (reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              window.stalledRequest.aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        };
        if (body) {
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  onAbort((error) => controller.error(error));
                },
              }),
              { status, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return new Promise((resolve, reject) => {
          window.stalledRequest.respond = (data) =>
            resolve(Response.json(data, { status }));
          onAbort(reject);
        });
      };
    },
    { url, after, body, status },
  );
}

async function expireStalledRequest(page) {
  await page.waitForFunction(() => window.stalledRequest !== undefined);
  assert.equal(
    await page.evaluate(() => window.stalledRequest.hasSignal),
    true,
    "the pending fetch did not receive an abort signal",
  );
  assert.equal(
    await page.evaluate(() => window.stalledRequest.delay),
    10_000,
    "the request did not use the ten-second deadline",
  );
  await page.evaluate(() => window.stalledRequest.expire());
  assert.equal(
    await page.evaluate(() => window.stalledRequest.aborted),
    true,
    "the pending request did not observe the timeout",
  );
}

// Wait for the matching request and hold its response until release().
async function holdRoute(page, pattern, response) {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(pattern, async (route) => {
    await held;
    await route.fulfill(response);
  });
  const requested = page.waitForRequest(pattern);
  // Teardown can close the page before the caller reaches its await.
  requested.catch(() => {});
  return { requested, release };
}

lobbyTest(
  "starting an interview blocks sign-out until the lobby is restored",
  async (page) => {
    await lobby(page);
    await awaitReady(page);
    let logoutPosts = 0;
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/logout" &&
        request.method() === "POST"
      )
        logoutPosts++;
    });
    const navigation = await holdRoute(page, "**/interview?**", {
      status: 204,
    });
    try {
      const disabled = await page.evaluate(() => {
        document.querySelector("#start").click();
        const logout = document.querySelector("#logout");
        logout.click();
        return logout.disabled;
      });
      await navigation.requested;
      assert.equal(disabled, true);
    } finally {
      navigation.release();
    }
    await restore(page);
    await awaitReady(page);
    assert.equal(await page.locator("#logout").isEnabled(), true);
    assert.equal(logoutPosts, 0);
  },
);

lobbyTest(
  "confirmed sign-out leaves Start available if the next session check fails",
  async (page) => {
    await lobby(page);
    await awaitReady(page);
    await page.route("**/api/logout", (route) => {
      failing.add("/api/session");
      return route.fulfill({ status: 200 });
    });
    const reloaded = page.waitForEvent("domcontentloaded");
    await page.click("#logout");
    await reloaded;
    await page
      .locator("#account-status")
      .getByText("Signed out", { exact: true })
      .waitFor();
    await awaitReady(page);
  },
);

async function signOutByKeyboard(page, { blur = false } = {}) {
  const logout = page.locator("#logout");
  await logout.focus();
  await page.keyboard.press("Enter");
  if (blur) {
    // Chromium can retain focus on a disabled button until it blurs.
    await logout.blur();
    assert.equal(
      await page.evaluate(() => document.activeElement === document.body),
      true,
    );
  }
}

for (const failure of ["timeout", 502, 503, 504, "connection loss"]) {
  const stalled = failure === "timeout";
  const scenario = Number.isInteger(failure) ? `HTTP ${failure}` : failure;
  lobbyTest(
    `sign-out holds account actions after ${scenario}`,
    async (page) => {
      Object.assign(session, {
        recordingAvailable: true,
        peerEnabled: true,
        identityVerified: true,
      });
      if (stalled) await stallTimedRequest(page, { url: "/api/logout" });
      let logoutPosts = 0;
      await page.route("**/api/logout", async (route) => {
        assert.equal(route.request().method(), "POST");
        logoutPosts += 1;
        if (!stalled && logoutPosts === 1) {
          if (failure === "connection loss")
            await route.abort("connectionreset");
          else await route.fulfill({ status: failure });
          return;
        }
        if (failure === 502 && logoutPosts === 2) {
          await route.fulfill({ status: 403 });
          return;
        }
        session = { signedIn: false };
        await route.fulfill({ json: { ok: true } });
      });
      reports = [savedAttempt(EASY[0])];
      await lobby(page);
      const release = holdHistory();
      try {
        await restore(page);
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await page.locator("#logout").isEnabled(), true);
      } finally {
        release();
      }
      await awaitReady(page);
      const controls = ["#logout", "#start", "#delete-reports"];
      for (const selector of controls)
        assert.equal(await page.locator(selector).isEnabled(), true, selector);

      const peer = page.locator("#peer-practice");
      assert.equal(await peer.isVisible(), true);
      const recordings = page.locator("#recording-history");
      reports = [savedAttempt(EASY[0]), savedAttempt(EASY[1])];
      const releaseRecoveryReports = holdHistory();
      try {
        await signOutByKeyboard(page, { blur: stalled });
        if (stalled) {
          assert.equal(
            await page.locator("#account-status").textContent(),
            "Signing out...",
          );
          for (const selector of controls)
            assert.equal(
              await page.locator(selector).isDisabled(),
              true,
              selector,
            );
          assert.equal(await recordings.isVisible(), true);
          assert.equal(await recordings.evaluate((link) => link.inert), true);
          assert.equal(await peer.evaluate((link) => link.inert), true);
          await expireStalledRequest(page);
        }
        await waitForWords(
          page,
          "#account-status",
          "Could not confirm sign-out",
        );
        assert.equal(await page.locator("#logout").isEnabled(), true);
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await page.locator("#delete-reports").isDisabled(), true);
      } finally {
        releaseRecoveryReports();
      }
      await page
        .locator("#progress-summary")
        .filter({ hasText: "2 of 2 attempts" })
        .waitFor();
      for (const selector of ["#start", "#delete-reports"])
        assert.equal(await page.locator(selector).isDisabled(), true, selector);
      const picks = [
        page.locator(`[data-problem="${EASY[0]}"]`),
        page
          .getByRole("button", { name: "Try again", includeHidden: true })
          .first(),
      ];
      const selected = (await snapshot(page)).card;
      for (const pick of picks) {
        assert.equal(await pick.isDisabled(), true);
        await pick.dispatchEvent("click");
        assert.equal((await snapshot(page)).card, selected);
      }
      if (stalled) {
        assert.equal(await recordings.isVisible(), true);
        assert.equal(await recordings.evaluate((link) => link.inert), false);
        assert.equal(await peer.isVisible(), true);
        assert.equal(await peer.evaluate((link) => link.inert), true);
        assert.equal(
          await page.evaluate(() => document.activeElement.id),
          "logout",
        );
      }

      if (stalled) {
        const signedIn = session;
        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .getByText(/Interviews are paused until sign-out is confirmed/)
          .waitFor();
        await page
          .locator("#progress-summary")
          .filter({ hasText: "2 of 2 attempts" })
          .waitFor();
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await page.locator("#delete-reports").isDisabled(), true);
        assert.equal(await peer.isVisible(), true);
        assert.equal(await peer.evaluate((link) => link.inert), true);
        assert.equal(await page.locator("#logout").isEnabled(), true);
        session = { signedIn: false, loginRequired: true };
        await restore(page);
        await page.getByText("Enter your GitHub username to start.").waitFor();
        assert.equal(await page.locator("#logout").isHidden(), true);
        assert.equal(
          await page.locator("#start").textContent(),
          "Use GitHub to start",
        );
        session = signedIn;
        await page.reload({ waitUntil: "domcontentloaded" });
        await awaitReady(page);
        assert.equal(await peer.evaluate((link) => link.inert), false);
        return;
      }

      if (failure === 502) {
        await page.click("#logout");
        await page.getByText(/Sign out again to continue/).waitFor();
        assert.equal(logoutPosts, 2);
        for (const selector of ["#start", "#delete-reports"])
          assert.equal(
            await page.locator(selector).isDisabled(),
            true,
            selector,
          );
        assert.equal(await peer.isVisible(), true);
        assert.equal(await peer.evaluate((link) => link.inert), true);
        assert.equal(await page.locator("#logout").isEnabled(), true);
      }

      const reloaded = page.waitForEvent("domcontentloaded");
      await page.click("#logout");
      await reloaded;
      await awaitReady(page);
      assert.equal(
        await page.locator("#account-status").textContent(),
        "Signed out",
      );
      assert.equal(await page.locator("#logout").isHidden(), true);
    },
  );
}

for (const status of [401, 403, 404, 405, 429, 500]) {
  lobbyTest(
    `sign-out rejection with HTTP ${status} restores account actions`,
    async (page) => {
      Object.assign(session, { peerEnabled: true, identityVerified: true });
      reports = [savedAttempt(EASY[0])];
      await page.route("**/api/logout", (route) => route.fulfill({ status }));
      await lobby(page);
      await awaitReady(page);
      await signOutByKeyboard(page);
      await page
        .getByText("Sign-out failed. Try again.", { exact: true })
        .waitFor();
      const checkActions = async () => {
        await awaitReady(page);
        assert.equal(await page.locator("#delete-reports").isEnabled(), true);
        const peer = page.locator("#peer-practice");
        assert.equal(await peer.isVisible(), true);
        assert.equal(await peer.evaluate((link) => link.inert), false);
        assert.equal(await page.locator("#logout").isEnabled(), true);
      };
      await checkActions();
      await page.reload({ waitUntil: "domcontentloaded" });
      await checkActions();
    },
  );
}

lobbyTest(
  "late reports after sign-out recovery leave focus alone",
  async (page) => {
    await stallTimedRequest(page, { url: "/api/reports", after: 1 });
    await page.route("**/api/logout", (route) =>
      route.fulfill({ status: 502 }),
    );
    await lobby(page);
    await awaitReady(page);
    await signOutByKeyboard(page);
    await page.waitForFunction(
      () =>
        document.activeElement?.id === "logout" &&
        !document.activeElement.disabled,
    );
    await page.locator("#logout").blur();
    await expireStalledRequest(page);
    await page.getByText("Could not load saved account progress.").waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement === document.body),
      true,
    );
  },
);

lobbyTest(
  "a signed-in recheck releases sign-out before saved reports arrive",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await stallTimedRequest(page, { url: "/api/reports", after: 1 });
    await page.route("**/api/logout", (route) =>
      route.fulfill({ status: 503 }),
    );
    await lobby(page);
    await awaitReady(page);
    assert.equal(await page.locator("#delete-reports").isEnabled(), true);
    const logout = page.locator("#logout");
    const status = page.locator("#account-status");
    const retryMessage =
      "Could not confirm sign-out. Interviews are paused until sign-out is confirmed. Sign out again to continue.";
    await logout.click();
    await page.waitForFunction(() => window.stalledRequest !== undefined);
    await status.getByText(retryMessage, { exact: true }).waitFor();
    assert.equal(await logout.isEnabled(), true);
    assert.equal(await page.locator("#start").isDisabled(), true);
    assert.equal(await page.locator("#delete-reports").isDisabled(), true);

    const retry = await holdRoute(page, "**/api/logout", { status: 503 });
    try {
      await logout.click();
      await retry.requested;
      const sessionReads = () =>
        page.evaluate(
          () =>
            window.lobbyRequests.filter(({ path }) => path === "/api/session")
              .length,
        );
      const beforeRestore = await sessionReads();
      await restore(page);
      assert.equal(await sessionReads(), beforeRestore);
      await expireStalledRequest(page);
      assert.equal(await status.textContent(), "Signing out...");
      assert.equal(await logout.isDisabled(), true);
    } finally {
      retry.release();
    }
    await status.getByText(retryMessage, { exact: true }).waitFor();
    assert.equal(await page.locator("#start").isDisabled(), true);
  },
);

lobbyTest(
  "a persisted sign-out rechecks the session after unauthorized reports",
  async (page) => {
    const key = "codetrial:logoutUnconfirmed";
    await page.addInitScript((key) => sessionStorage.setItem(key, "1"), key);
    let sessionReads = 0;
    await page.route("**/api/session", (route) => {
      sessionReads += 1;
      return route.fulfill({
        json:
          sessionReads === 1
            ? session
            : { signedIn: false, loginRequired: true },
      });
    });
    await page.route("**/api/reports", (route) =>
      route.fulfill({ status: 401 }),
    );
    await lobby(page);
    await page.getByText("Enter your GitHub username to start.").waitFor();
    assert.equal(sessionReads, 2);
    assert.equal(await page.locator("#logout").isHidden(), true);
    assert.equal(
      await page.evaluate((key) => sessionStorage.getItem(key), key),
      null,
    );
  },
);

lobbyTest(
  "account retry restores focus after a sign-out recheck fails",
  async (page) => {
    await page.addInitScript(() =>
      sessionStorage.setItem("codetrial:logoutUnconfirmed", "1"),
    );
    let sessionReads = 0;
    await page.route("**/api/session", (route) => {
      sessionReads += 1;
      return route.fulfill(
        sessionReads === 2 ? { json: session } : { status: 503 },
      );
    });
    await lobby(page);
    const retry = page.getByRole("button", { name: "Retry account check" });
    const reports = await holdRoute(page, "**/api/reports", { status: 401 });
    try {
      await retry.click();
      await reports.requested;
      const logout = page.locator("#logout");
      await logout.focus();
      assert.equal(await isFocused(logout), true);
    } finally {
      reports.release();
    }
    await retry.waitFor();
    await waitForEnabled(page, "#login-link");
    assert.equal(sessionReads, 3);
    assert.equal(await isFocused(retry), true);
  },
);

lobbyTest(
  "a failed recorded account retry keeps keyboard focus on Retry",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.locator("#github-login").fill("candidate");
    failing.add("/api/session");
    await page.click("#login-link");
    const retry = page.getByRole("button", { name: "Retry account check" });
    await retry.waitFor();
    const read = await holdRoute(page, "**/api/session", { status: 503 });
    try {
      await retry.press("Enter");
      await read.requested;
    } finally {
      read.release();
    }
    await waitForEnabled(page, "#login-link");
    assert.equal(await page.locator("#logout").isVisible(), true);
    assert.equal(await isFocused(retry), true);
  },
);

for (const outcome of [
  "timeout during session read",
  "success",
  "timeout during reports",
  "HTTP refusal",
]) {
  lobbyTest(
    `superseded login leaves sign-out recovery in control (${outcome})`,
    async (page) => {
      const signedIn = session;
      session = { signedIn: false, loginRequired: true };
      await stallTimedRequest(page, {
        url: "/api/login",
        status: outcome === "HTTP refusal" ? 403 : 200,
      });
      await lobby(page);
      await page.fill("#github-login", "candidate");
      await page.click("#login-link");
      await page.waitForFunction(() => window.stalledRequest !== undefined);
      session = signedIn;
      await restore(page);
      await page.locator("#logout").waitFor();
      await page.route("**/api/logout", (route) =>
        route.fulfill({ status: 503 }),
      );
      const duringReports =
        outcome === "timeout during reports" || outcome === "HTTP refusal";
      const recovery = await holdRoute(
        page,
        duringReports ? "**/api/reports" : "**/api/session",
        duringReports
          ? { json: { reports: [] } }
          : outcome === "success"
            ? { status: 503 }
            : { json: signedIn },
      );
      try {
        await page.click("#logout");
        await recovery.requested;
        if (outcome.startsWith("timeout")) await expireStalledRequest(page);
        else
          await page.evaluate(() =>
            window.stalledRequest.respond({ error: "old login refused" }),
          );
        if (duringReports) {
          assert.match(
            await page.locator("#account-status").textContent(),
            /Sign out again to continue/,
          );
        } else {
          assert.equal(
            await page.locator("#account-status").textContent(),
            "Signing out...",
          );
        }
      } finally {
        recovery.release();
      }
      if (outcome === "success") {
        await page
          .getByRole("button", { name: "Retry account check" })
          .waitFor();
        assert.equal(await page.locator("#logout").isHidden(), true);
      } else {
        await page.getByText(/Sign out again to continue/).waitFor();
        assert.equal(await page.locator("#logout").isEnabled(), true);
      }
    },
  );
}

lobbyTest(
  "restoring a cached lobby reads the tab's current sign-out marker",
  async (page) => {
    Object.assign(session, { peerEnabled: true, identityVerified: true });
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await awaitReady(page);
    await page.evaluate(() =>
      sessionStorage.setItem("codetrial:logoutUnconfirmed", "1"),
    );
    await restore(page);
    await page.getByText(/Sign out again to continue/).waitFor();
    for (const selector of ["#start", "#delete-reports"])
      assert.equal(await page.locator(selector).isDisabled(), true);
    assert.equal(
      await page.locator("#peer-practice").evaluate((link) => link.inert),
      true,
    );
    await page.evaluate(() =>
      sessionStorage.removeItem("codetrial:logoutUnconfirmed"),
    );
    await restore(page);
    await awaitReady(page);
    assert.equal(await page.locator("#delete-reports").isEnabled(), true);
    assert.equal(
      await page.locator("#peer-practice").evaluate((link) => link.inert),
      false,
    );
  },
);

lobbyTest("a successful account retry focuses Sign out", async (page) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("codetrial:logoutUnconfirmed", "1"),
  );
  failing.add("/api/session");
  await lobby(page);
  const retry = page.getByRole("button", { name: "Retry account check" });
  await retry.focus();
  failing.delete("/api/session");
  await retry.press("Enter");
  await page.getByText(/Sign out again to continue/).waitFor();
  await page.waitForFunction(
    () => document.activeElement === document.querySelector("#logout"),
  );
});

for (const outcome of ["signed out", "still signed in", "read failed"]) {
  const staysSignedIn = outcome === "still signed in";
  lobbyTest(
    `unauthorized reports after sign-out trigger one session recheck (${outcome})`,
    async (page) => {
      Object.assign(session, {
        peerEnabled: true,
        identityVerified: true,
        recordingAvailable: true,
      });
      await lobby(page);
      await awaitReady(page);
      const recordings = page.locator("#recording-history");
      const peer = page.locator("#peer-practice");
      assert.equal(await recordings.isVisible(), true);
      assert.equal(await peer.isVisible(), true);

      await page.route("**/api/logout", (route) =>
        route.fulfill({ status: 503 }),
      );
      let sessionReads = 0;
      await page.route("**/api/session", (route) => {
        sessionReads += 1;
        if (sessionReads === 2 && outcome === "read failed")
          return route.fulfill({ status: 503 });
        return route.fulfill({
          json:
            sessionReads === 1 || staysSignedIn
              ? session
              : { signedIn: false, loginRequired: true },
        });
      });
      let reportReads = 0;
      await page.route("**/api/reports", (route) => {
        reportReads += 1;
        return route.fulfill({ status: 401 });
      });
      await signOutByKeyboard(page);
      if (outcome === "read failed") {
        await page.waitForFunction(() => {
          const retry = document.querySelector("#login-link");
          return !retry.hidden && !retry.disabled;
        });
        assert.equal(
          await page.locator("#login-link").textContent(),
          "Retry account check",
        );
        assert.equal(await isFocused(page.locator("#login-link")), true);
        assert.equal(await page.locator("#github-login").isHidden(), true);
        assert.equal(await page.locator("#start").isDisabled(), true);
      } else {
        if (staysSignedIn) {
          await page
            .getByText("Could not load saved account progress.")
            .waitFor();
          assert.equal(await page.locator("#start").isDisabled(), true);
        } else {
          await awaitReady(page);
        }
        if (!staysSignedIn)
          assert.equal(await isFocused(page.locator("#github-login")), true);
      }
      assert.equal(sessionReads, 2);
      assert.equal(reportReads, staysSignedIn ? 2 : 1);
      assert.equal(await recordings.isVisible(), staysSignedIn);
      assert.equal(await peer.isVisible(), staysSignedIn);
      assert.equal(await page.locator("#logout").isVisible(), staysSignedIn);
      if (outcome !== "read failed")
        assert.equal(
          await page.locator("#start").textContent(),
          staysSignedIn ? "Start interview" : "Use GitHub to start",
        );
      if (staysSignedIn)
        assert.match(
          await page.locator("#history").textContent(),
          /Could not load saved account progress/,
        );
    },
  );
}

lobbyTest(
  "sign-out recovery preserves focus moved during the request",
  async (page) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route("**/api/logout", async (route) => {
      await held;
      await route.fulfill({ status: 502 });
    });
    await lobby(page);
    await awaitReady(page);
    const difficulty = page.locator('[name="difficulty"]').first();
    try {
      await signOutByKeyboard(page);
      await difficulty.focus();
    } finally {
      release();
    }
    await page
      .getByText(
        "Could not confirm sign-out. Interviews are paused until sign-out is confirmed. Sign out again to continue.",
        {
          exact: true,
        },
      )
      .waitFor();
    assert.equal(await page.locator("#start").isDisabled(), true);
    assert.equal(await isFocused(difficulty), true);
  },
);

lobbyTest(
  "sign-out supersedes a recorded sign-in awaiting an account check",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await page.route("**/api/login", (route) => {
      failing.add("/api/session");
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/logout", (route) =>
      route.fulfill({ status: 503 }),
    );
    await lobby(page);
    await page.fill("#github-login", "candidate");
    await page.click("#login-link");
    await page
      .getByText(
        "GitHub username recorded, but the account could not be refreshed.",
        { exact: true },
      )
      .waitFor();
    await page.click("#logout");
    await page
      .getByText("Could not check your account. Retry the account check.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.locator("#logout").isHidden(), true);
    assert.equal(
      await page.locator("#login-link").textContent(),
      "Retry account check",
    );
  },
);

lobbyTest(
  "failed sign-out focuses account retry while sign-in reports are pending",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    const releaseReports = holdHistory();
    await page.route("**/api/logout", (route) => {
      failing.add("/api/session");
      return route.fulfill({ status: 503 });
    });

    await lobby(page);
    await page.fill("#github-login", "candidate");
    const requested = page.waitForRequest("**/api/reports");
    await page.click("#login-link");
    try {
      await requested;
      await signOutByKeyboard(page);
      const retry = page.getByRole("button", { name: "Retry account check" });
      await retry.waitFor();
      assert.equal(await retry.isEnabled(), true);
      assert.equal(await isFocused(retry), true);
    } finally {
      releaseReports();
    }
  },
);

for (const { freshSessionFails, storageBlocked } of [
  { freshSessionFails: false, storageBlocked: false },
  { freshSessionFails: true, storageBlocked: false },
  { freshSessionFails: true, storageBlocked: true },
]) {
  lobbyTest(
    freshSessionFails
      ? `a failed session recheck after sign-out offers account retry with storage ${storageBlocked ? "blocked" : "available"}`
      : "a session recheck after sign-out restores the required login controls",
    async (page) => {
      if (storageBlocked) await blockSessionStorage(page);
      Object.assign(session, { peerEnabled: true, identityVerified: true });
      await stallTimedRequest(page, { url: "/api/session", after: 1 });
      await page.addInitScript((entry) => {
        localStorage.setItem("codetrial_history", JSON.stringify([entry]));
      }, savedAttempt(EASY[0]).payload);
      await lobby(page);
      await awaitReady(page);
      const peer = page.locator("#peer-practice");
      assert.equal(await peer.isVisible(), true);

      const heldLogout = await holdRoute(page, "**/api/logout", {
        status: 503,
      });
      const signedOut = {
        signedIn: false,
        loginRequired: true,
        guestModeAvailable: false,
      };
      let releaseSession;
      const sessionResponse = new Promise(
        (resolve) => (releaseSession = resolve),
      );
      await page.route("**/api/session", async (route) => {
        await sessionResponse;
        await route.fulfill(
          freshSessionFails ? { status: 503 } : { json: signedOut },
        );
      });

      await restore(page);
      await page.waitForFunction(() => window.stalledRequest !== undefined);
      try {
        await signOutByKeyboard(page, { blur: true });
        await heldLogout.requested;
        if (freshSessionFails) await expireStalledRequest(page);
        else
          await page.evaluate((session) => {
            window.stalledRequest.respond(session);
          }, signedOut);
        assert.equal(await page.locator("#login-link").isHidden(), true);
        assert.equal(
          await page.locator("#account-status").textContent(),
          "Signing out...",
        );
        assert.equal(
          await page.locator("#start").textContent(),
          "Start interview",
        );
        assert.doesNotMatch(
          await page.locator("#history").textContent(),
          /saved on this device/,
        );
        const freshRead = page.waitForRequest("**/api/session");
        heldLogout.release();
        await freshRead;
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await page.locator("#logout").isDisabled(), true);
        assert.equal(
          await page.locator("#account-status").textContent(),
          "Signing out...",
        );
      } finally {
        heldLogout.release();
        releaseSession();
      }

      const logout = page.locator("#logout");
      const login = page.locator("#login-link");
      await login.waitFor();
      assert.equal(await logout.isHidden(), true);
      assert.equal(await peer.isHidden(), true);
      if (freshSessionFails) {
        assert.equal(await isFocused(login), true);
        assert.equal(await login.textContent(), "Retry account check");
        assert.equal(await page.locator("#github-login").isHidden(), true);
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await page.locator("#delete-reports").isDisabled(), true);
        await page.unroute("**/api/session");
        await login.click();
        await logout.waitFor();
        assert.equal(await page.locator("#start").isDisabled(), true);
        assert.equal(await peer.isVisible(), true);
      } else {
        await awaitReady(page);
        assert.equal(await isFocused(page.locator("#github-login")), true);
        assert.equal(await login.textContent(), "Use GitHub");
        assert.equal(await page.locator("#github-login").isVisible(), true);
        assert.equal(
          await page.locator("#start").textContent(),
          "Use GitHub to start",
        );
        assert.equal(
          await page.locator("#account-status").textContent(),
          "Enter your GitHub username to start.",
        );
        assert.match(
          await page.locator("#history").textContent(),
          /saved on this device/,
        );
      }
    },
  );
}

lobbyTest(
  "an initial account timeout falls back to usable local progress",
  async (page) => {
    await stallTimedRequest(page, { url: "/api/session" });
    await page.addInitScript((entry) => {
      localStorage.setItem("codetrial_history", JSON.stringify([entry]));
    }, savedAttempt(EASY[0]).payload);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("#start").isDisabled(), true);
    await expireStalledRequest(page);
    await awaitReady(page);
    assert.equal(await page.locator("#start").isDisabled(), false);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed out",
    );
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /1 of 1 attempts match these filters/,
    );
    assert.match(
      await page.locator("#history").textContent(),
      /saved on this device/,
    );
  },
);

lobbyTest(
  "an account response body timeout offers a GET-only account retry",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await stallTimedRequest(page, {
      url: "/api/session",
      after: 1,
      body: true,
    });
    await lobby(page);
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await expireStalledRequest(page);
    await reaches(
      page,
      () =>
        document.querySelector("#login-link").textContent ===
        "Retry account check",
    );
    assert.match(
      await page.locator("#account-status").textContent(),
      /account could not be refreshed/,
    );
    assert.equal(await page.locator("#start").isDisabled(), true);
    assert.equal(await page.locator("#github-login").isHidden(), true);
    assert.equal(await page.locator("#login-link").isDisabled(), false);
    await page.click("#login-link");
    await awaitReady(page);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.lobbyRequests
          .filter(({ path }) => path === "/api/login")
          .map(({ method }) => method),
      ),
      ["POST"],
    );
  },
);

lobbyTest(
  "an account history body timeout clears stale progress and releases Start",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await stallTimedRequest(page, { url: "/api/reports", body: true });
    await page.addInitScript((entry) => {
      localStorage.setItem("codetrial_history", JSON.stringify([entry]));
    }, focusedAttempt(EASY[0]).payload);
    await lobby(page);
    await page.locator("#carry-forward > summary").click();
    await page.check("#practice-focus-share-input");
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await expireStalledRequest(page);
    await awaitReady(page);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
    assert.equal(await page.locator("#start").isDisabled(), false);
    assert.equal(await page.locator("#random-problem").isDisabled(), false);
    assert.match(
      await page.locator("#history").textContent(),
      /Could not load saved account progress/,
    );
    assert.equal(await page.locator("#attempt-history").textContent(), "");
    assert.equal(await page.locator("#practice-focus").isHidden(), true);
    assert.equal(
      await page.locator("#practice-focus-share-input").isChecked(),
      false,
    );
  },
);

for (const trigger of ["header", "Start"]) {
  lobbyTest(
    `a ${trigger} login timeout checks the account before allowing another POST`,
    async (page) => {
      session = { signedIn: false, loginRequired: true };
      await stallTimedRequest(page, { url: "/api/login" });
      await lobby(page);
      await toggleProblemPicker(page);
      await page.click(`[data-problem="${MEDIUM[1]}"]`);
      await page.click('[data-duration="60"]');
      await page.fill("#github-login", "candidate");
      if (trigger === "header") await page.press("#github-login", "Enter");
      else await page.click("#start");
      await expireStalledRequest(page);
      await reaches(
        page,
        () =>
          document.querySelector("#login-link").textContent ===
          "Retry account check",
      );
      assert.equal(
        await page.locator("#account-status").textContent(),
        "Could not confirm the sign-in result. Retry the account check.",
      );
      assert.equal(await page.locator("#github-login").isHidden(), true);
      assert.equal(await page.locator("#login-link").isDisabled(), false);
      assert.equal(await page.locator("#start").isDisabled(), true);
      assert.equal(
        new URL(page.url()).pathname,
        "/",
        "a login timeout navigated into the interview",
      );
      const selected = await snapshot(page);
      assert.equal(selected.card, MEDIUM[1]);
      assert.equal(selected.duration, "60");
      await page.evaluate(() => document.querySelector("#start").click());
      if (trigger === "header") {
        // A malformed account response cannot establish that the POST failed.
        await page.route(
          `${base}/api/session`,
          (route) => route.fulfill({ json: {} }),
          { times: 1 },
        );
        await page.click("#login-link");
        await reaches(
          page,
          () => !document.querySelector("#login-link").disabled,
        );
        assert.equal(
          await page.locator("#login-link").textContent(),
          "Retry account check",
        );
        assert.equal(await page.locator("#start").isDisabled(), true);
        session = { signedIn: true, user: { login: "candidate" } };
      }
      await page.click("#login-link");
      await awaitReady(page);
      assert.deepEqual(
        await page.evaluate(() =>
          window.lobbyRequests
            .filter(({ path }) => path === "/api/login")
            .map(({ method }) => method),
        ),
        ["POST"],
      );
      if (trigger === "header") {
        assert.equal(
          await page.locator("#account-status").textContent(),
          "Signed in as candidate",
        );
        assert.equal(await page.locator("#login-link").isHidden(), true);
      } else {
        assert.match(
          await page.locator("#account-status").textContent(),
          /no signed-in session/i,
        );
        assert.equal(
          await page.locator("#login-link").textContent(),
          "Use GitHub",
        );
        assert.equal(await page.locator("#github-login").isVisible(), true);
        await page.click("#login-link");
        await awaitReady(page);
        assert.equal(
          await page.locator("#account-status").textContent(),
          "Signed in as candidate",
        );
        assert.equal(
          await page.evaluate(
            () =>
              window.lobbyRequests.filter(({ path }) => path === "/api/login")
                .length,
          ),
          2,
        );
      }
      assert.equal(
        new URL(page.url()).pathname,
        "/",
        "an account retry navigated without another Start",
      );
      const recovered = await snapshot(page);
      assert.equal(recovered.card, selected.card);
      assert.equal(recovered.duration, selected.duration);
      assert.equal(recovered.startDisabled, false);
    },
  );
}

lobbyTest(
  "a rejected login whose error body times out remains safe to resubmit",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await stallTimedRequest(page, {
      url: "/api/login",
      body: true,
      status: 500,
    });
    await lobby(page);
    await page.fill("#github-login", "candidate");
    await page.press("#github-login", "Enter");
    await expireStalledRequest(page);
    await reaches(page, () => !document.querySelector("#login-link").disabled);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Could not record GitHub username.",
    );
    assert.equal(await page.locator("#github-login").isVisible(), true);
    assert.equal(await page.locator("#login-link").textContent(), "Use GitHub");
    await page.press("#github-login", "Enter");
    await awaitReady(page);
    assert.equal(
      await page.locator("#account-status").textContent(),
      "Signed in as candidate",
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.lobbyRequests.filter(({ path }) => path === "/api/login")
            .length,
      ),
      2,
    );
  },
);

lobbyTest(
  "a legacy page map timeout leaves local history usable",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await page.addInitScript(() => {
      localStorage.setItem(
        "codetrial_history",
        JSON.stringify([
          {
            problemId: "two-sum",
            date: "2026-01-01T00:00:00Z",
            report: { decision: "HIRE" },
          },
        ]),
      );
      const fetch = window.fetch.bind(window);
      window.fetch = (path, options) => {
        if (path !== "/problem-pages.json") return fetch(path, options);
        window.mapRequested = true;
        return new Promise(() => {});
      };
      const setTimeout = window.setTimeout.bind(window);
      window.mapDeadlines = [];
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 10_000) return setTimeout(callback, delay, ...args);
        window.mapDeadlines.push({ delay, expire: () => callback(...args) });
        return 0;
      };
    });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.mapRequested);
    assert.deepEqual(
      await page.evaluate(() => window.mapDeadlines.map(({ delay }) => delay)),
      [10_000],
    );
    assert.equal(await page.locator("#start").isDisabled(), true);
    await page.evaluate(() => window.mapDeadlines[0].expire());
    await awaitReady(page);
    assert.equal(await page.locator("#start").isDisabled(), false);
    assert.match(
      await page.locator("#history").textContent(),
      /saved on this device/,
    );
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /1 of 1 attempts match these filters/,
    );
    assert.equal(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("codetrial_history"))[0].problemId,
      ),
      "two-sum",
    );
  },
);

lobbyTest(
  "a late account check cannot erase an uncertain login result",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await lobby(page);
    await page.evaluate(() => {
      const fetch = window.fetch.bind(window);
      window.loginAttempts = 0;
      window.fetch = (path, options) => {
        if (path === "/api/login") {
          window.loginAttempts += 1;
          return new Promise((resolve, reject) => {
            window.rejectLogin = () => reject(new TypeError("Connection lost"));
          });
        }
        if (path === "/api/session") {
          return new Promise((resolve) => {
            window.releaseAccount = () =>
              resolve(
                new Response(
                  JSON.stringify({ signedIn: false, loginRequired: true }),
                ),
              );
          });
        }
        return fetch(path, options);
      };
    });
    try {
      await page.fill("#github-login", "candidate");
      await page.press("#github-login", "Enter");
      await page.waitForFunction(
        () => typeof window.rejectLogin === "function",
      );
      // A restored page checks the account while the earlier POST is unresolved.
      await restore(page);
      await page.waitForFunction(
        () => typeof window.releaseAccount === "function",
      );
      await page.evaluate(() => window.rejectLogin());
      await reaches(
        page,
        () =>
          document.querySelector("#login-link").textContent ===
          "Retry account check",
      );
      assert.equal(
        await page.locator("#login-link").textContent(),
        "Retry account check",
      );
      await page.evaluate(async () => {
        window.releaseAccount();
        await new Promise(requestAnimationFrame);
      });
      assert.equal(
        await page.locator("#account-status").textContent(),
        "Could not confirm the sign-in result. Retry the account check.",
      );
      assert.equal(
        await page.locator("#login-link").textContent(),
        "Retry account check",
      );
      assert.equal(await page.locator("#github-login").isHidden(), true);
      assert.equal(await page.locator("#start").isDisabled(), true);
      assert.equal(await page.evaluate(() => window.loginAttempts), 1);
    } finally {
      await page.evaluate(() => {
        window.rejectLogin?.();
        window.releaseAccount?.();
      });
    }
  },
);

lobbyTest(
  "a difficulty change from a fresh lobby retains review priority",
  async (page) => {
    reports = [savedAttempt(EASY[0]), savedAttempt(EASY[1])];
    const initial = await lobby(page);
    assert.deepEqual(initial.levels, ["Medium"]);
    assert.equal((await cardInfo(page, initial.card)).level, "Easy");
    assert.match(initial.note, /Review due/);
    await page.evaluate(() => {
      Math.random = () => 0;
    });
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    const changed = await snapshot(page);
    assert.deepEqual(changed.levels, ["Hard"]);
    assert.ok(EASY.includes(changed.card));
    assert.match(changed.note, /Review due/);
    assert.equal((await cardInfo(page, changed.card)).hidden, false);
  },
);

lobbyTest(
  "a topic change after a random draw restores review priority",
  async (page) => {
    const due = pageOf("valid-parentheses");
    reports = [savedAttempt(due)];
    await lobby(page);
    await page.click("#random-problem");
    assert.doesNotMatch((await snapshot(page)).note, /Review due/);
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");
    const changed = await snapshot(page);
    assert.equal(changed.card, due);
    assert.match(changed.note, /Review due/);
    assert.equal((await cardInfo(page, due)).hidden, false);
  },
);

lobbyTest(
  "an explicit random draw escapes overdue reviews at the selected level",
  async (page) => {
    reports = [savedAttempt(EASY[0]), savedAttempt(EASY[1])];
    const initial = await lobby(page);
    assert.match(initial.note, /Review due/);
    await page.evaluate(() => {
      Math.random = () => 0;
    });
    await page.click("#random-problem");
    const drawn = await snapshot(page);
    assert.equal((await cardInfo(page, drawn.card)).level, "Medium");
    assert.doesNotMatch(drawn.note, /Review due/);
  },
);

for (const account of [false, true]) {
  for (const interviewMode of ["coding", "whiteboard"]) {
    lobbyTest(
      `retry restores ${interviewMode} settings from ${account ? "account" : "device"} history`,
      async (page) => {
        const attempt = {
          ...savedAttempt(EASY[0]).payload,
          durationMin: 60,
          interviewLoop: "coding_only",
          interviewMode,
        };
        if (account) reports = [{ payload: attempt }];
        else {
          session = { signedIn: false };
          await page.addInitScript(
            (saved) =>
              localStorage.setItem(
                "codetrial_history",
                JSON.stringify([saved]),
              ),
            attempt,
          );
        }
        await lobby(page);
        await page.click('[data-duration="30"]');
        await page
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        assert.equal((await snapshot(page)).duration, "60");
        assert.equal(
          await page
            .locator('[data-loop="coding_only"]')
            .getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(
          await page
            .locator(`[data-mode="${interviewMode}"]`)
            .getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(
          await page.locator("#mode-note").isVisible(),
          interviewMode === "whiteboard",
        );
        assert.equal(
          await page
            .locator(".editor-options-row")
            .evaluate((fieldset) => fieldset.disabled),
          interviewMode === "whiteboard",
        );
        await page.click("#start");
        await page.waitForURL("**/interview?**");
        const query = new URL(page.url()).searchParams;
        assert.equal(query.get("problem"), EASY[0]);
        assert.equal(query.get("duration"), "60");
        assert.equal(query.get("loop"), "coding_only");
        assert.equal(query.get("mode"), interviewMode);
      },
    );
  }
}

lobbyTest(
  "saved session setups restore session controls without touching the problem or context",
  async (page) => {
    reports = [focusedAttempt(EASY[0], { phase: "Coding" })];
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click("details.interview-context summary");
    await page.fill("#profile-role", "Platform engineer");
    await page.click('[data-duration="30"]');
    await page.click('[data-loop="coding_only"]');
    await page.locator("#enable-example-drawing").check();
    await page.locator("#enable-candidate-led").check();
    await page.locator('[name="editor-option"][value="highlight"]').uncheck();
    await page.locator('[name="editor-option"][value="autoClose"]').uncheck();
    await page.selectOption("#editor-indent", "2");
    await page.click('[data-mode="whiteboard"]');

    await page.click("#open-session-presets");
    await saveSetup(page, "Quick whiteboard");
    assert.deepEqual(await storedSetups(page), [
      {
        name: "Quick whiteboard",
        settings: {
          durationMin: 30,
          interviewLoop: "coding_only",
          interviewMode: "whiteboard",
          exampleDrawing: true,
          candidateLed: true,
          indent: "2",
          editorOptions: {
            highlight: false,
            execution: true,
            autoIndent: true,
            autoClose: false,
            monospace: true,
          },
        },
      },
    ]);
    await page.evaluate(() => {
      const presets = JSON.parse(
        localStorage.getItem("codetrial.sessionPresets"),
      );
      delete presets[0].settings.exampleDrawing;
      delete presets[0].settings.candidateLed;
      delete presets[0].settings.editorOptions.execution;
      localStorage.setItem("codetrial.sessionPresets", JSON.stringify(presets));
    });
    await page.click("#close-session-presets");

    await page.click('[data-duration="60"]');
    await page.click('[data-loop="coding_behavioral"]');
    await page.click('[data-mode="coding"]');
    await page.locator("#enable-example-drawing").uncheck();
    await page.locator("#enable-candidate-led").uncheck();
    await page.locator('[name="editor-option"][value="highlight"]').check();
    await page.locator('[name="editor-option"][value="execution"]').check();
    await page.locator('[name="editor-option"][value="autoClose"]').check();
    await page.selectOption("#editor-indent", "tab");
    await page.reload({ waitUntil: "domcontentloaded" });
    await awaitReady(page);
    await page.locator(".advanced-settings > summary").click();
    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: /^Practice this:/ })
      .first()
      .click();
    await page.locator("#enable-example-drawing").check();
    await page.locator("#enable-candidate-led").check();
    await openTopicFilter(page);
    await page.selectOption("#problem-topic", "Array");
    await page
      .locator("details.problem-picker")
      .getByRole("button", { name: "Done", exact: true })
      .click();
    const beforeSwitch = await snapshot(page);
    await page.click("details.interview-context summary");
    await page.fill("#profile-role", "Platform engineer");
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Quick whiteboard");
    await page.click("#apply-session-preset");

    const afterSwitch = await snapshot(page);
    assert.equal(afterSwitch.card, beforeSwitch.card);
    assert.deepEqual(afterSwitch.levels, beforeSwitch.levels);
    assert.match(afterSwitch.focus, /^Selected practice focus · Trace:/);
    assert.equal(await page.locator("#problem-topic").inputValue(), "Array");
    assert.equal(afterSwitch.duration, "30");
    assert.equal(await page.inputValue("#profile-role"), "Platform engineer");
    await assertWhiteboardCoding(page);
    assert.equal(await page.isChecked("#enable-example-drawing"), true);
    assert.equal(await page.isChecked("#enable-candidate-led"), true);
    assert.equal(
      await page.isChecked('[name="editor-option"][value="highlight"]'),
      false,
    );
    assert.equal(
      await page.isChecked('[name="editor-option"][value="execution"]'),
      true,
    );
    assert.equal(
      await page.isChecked('[name="editor-option"][value="autoClose"]'),
      false,
    );
    assert.equal(await page.inputValue("#editor-indent"), "2");
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "Applied Quick whiteboard.",
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    await awaitReady(page);
    await assertWhiteboardCoding(page);
    assert.equal(await page.inputValue("#editor-indent"), "2");
    assert.equal(
      await page.isChecked('[name="editor-option"][value="highlight"]'),
      false,
    );
  },
);

lobbyTest(
  "a prefilled setup name is replaced by typing, and an overwrite says so",
  async (page) => {
    await lobby(page);
    await page.click("#open-session-presets");
    await saveSetup(page, "Quick whiteboard");

    await page.click("#save-session-preset");
    assert.equal(
      await page.inputValue("#session-preset-name"),
      "Quick whiteboard",
    );
    await page.keyboard.type("Long coding");
    assert.equal(await page.inputValue("#session-preset-name"), "Long coding");
    await page
      .locator("#session-preset-form")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await page
      .locator("#session-preset-status")
      .getByText("Saved Long coding.")
      .waitFor();

    await page.selectOption("#session-preset", "Quick whiteboard");
    await saveSetup(
      page,
      "quick WHITEBOARD",
      "Updated Quick whiteboard and renamed it quick WHITEBOARD.",
    );
    assert.deepEqual(
      await page.locator("#session-preset option").allTextContents(),
      ["Choose a saved setup", "quick WHITEBOARD", "Long coding"],
    );
  },
);

lobbyTest(
  "saved setups ignore unavailable fields without duplicating the record",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: false,
    };
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          null,
          { name: "", settings: {} },
          {
            name: "Legacy setup",
            revision: 2,
            settings: {
              durationMin: [30],
              interviewLoop: "coding_only",
              interviewMode: ["whiteboard"],
              exampleDrawing: true,
              candidateLed: true,
              futureControl: "keep me",
              editorOptions: { highlight: false, futureOption: true },
            },
          },
        ]),
      ),
    );
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.click("#open-session-presets");
    assert.equal(await page.locator("#session-preset option").count(), 2);
    await page.selectOption("#session-preset", "Legacy setup");
    assert.equal(await page.isChecked("#enable-candidate-led"), false);
    await page.click("#apply-session-preset");
    assert.equal(
      await page.locator('[data-duration="60"]').getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page
        .locator('[data-loop="coding_only"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page.locator('[data-mode="coding"]').getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page.isChecked('[name="editor-option"][value="highlight"]'),
      false,
    );
    assert.equal(await page.isChecked("#enable-example-drawing"), true);
    assert.equal(await page.isChecked("#enable-candidate-led"), true);
    assert.match(
      await page.locator("#cost-note").textContent(),
      /your drawing whenever Jim reads it/,
    );

    await page.click("#save-session-preset");
    assert.equal(await page.inputValue("#session-preset-name"), "Legacy setup");
    await page
      .locator("#session-preset-form")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await page
      .locator("#session-preset-status")
      .getByText("Updated Legacy setup.")
      .waitFor();
    const stored = await storedSetups(page);
    assert.equal(stored.length, 3);
    assert.equal(stored[0], null);
    assert.deepEqual(stored[1], { name: "", settings: {} });
    assert.equal(stored[2].name, "Legacy setup");
    assert.equal(stored[2].revision, 2);
    assert.equal(stored[2].settings.durationMin, 60);
    assert.equal(stored[2].settings.interviewMode, "coding");
    assert.equal(stored[2].settings.futureControl, "keep me");
    assert.equal(stored[2].settings.editorOptions.futureOption, true);
  },
);

lobbyTest(
  "a saved setup ignores choices the lobby does not offer",
  async (page) => {
    session.maxDurationMin = 90;
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          {
            name: "Unavailable choices",
            settings: {
              durationMin: 90,
              interviewLoop: "behavioral_only",
              interviewMode: "pairing",
              indent: "8",
            },
          },
        ]),
      ),
    );
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.click('[data-loop="coding_only"]');
    await page.locator(".advanced-settings > summary").click();
    await page.selectOption("#editor-indent", "2");
    await page.click('[data-mode="whiteboard"]');

    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Unavailable choices");
    await page.click("#apply-session-preset");
    for (const selector of [
      '[data-duration="60"]',
      '[data-loop="coding_only"]',
      '[data-mode="whiteboard"]',
    ]) {
      assert.equal(
        await page.locator(selector).getAttribute("aria-pressed"),
        "true",
      );
    }
    assert.equal(await page.inputValue("#editor-indent"), "2");
  },
);

lobbyTest("a saved setup restores false example drawing", async (page) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "codetrial.sessionPresets",
      JSON.stringify([
        { name: "No drawing", settings: { exampleDrawing: false } },
      ]),
    ),
  );
  await lobby(page);
  await page.locator(".advanced-settings > summary").click();
  await page.locator("#enable-example-drawing").check();
  await page.click("#open-session-presets");
  await page.selectOption("#session-preset", "No drawing");
  await page.click("#apply-session-preset");
  assert.equal(await page.isChecked("#enable-example-drawing"), false);
});

lobbyTest("a long saved setup name fits the dialog", async (page) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await lobby(page);
  await page.click("#open-session-presets");
  const name = "W".repeat(40);
  await saveSetup(page, name);
  const dialog = page.locator("#session-presets-dialog");
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 800 });
    const { clientWidth, scrollWidth } = await dialog.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    assert.equal(scrollWidth, clientWidth, `dialog fits at ${width}px`);
  }
});

lobbyTest(
  "a pending setup save refuses duplicate form submissions",
  async (page) => {
    await page.addInitScript(() => {
      let releaseLock;
      const lock = new Promise((resolve) => {
        releaseLock = resolve;
      });
      globalThis.presetLockCalls = 0;
      globalThis.releasePresetLock = releaseLock;
      Object.defineProperty(Navigator.prototype, "locks", {
        configurable: true,
        get: () => ({
          request: async (_name, callback) => {
            globalThis.presetLockCalls += 1;
            await lock;
            return callback();
          },
        }),
      });
    });
    await lobby(page);
    await page.click("#open-session-presets");
    await page.click("#save-session-preset");
    await page.fill("#session-preset-name", "One save");
    const form = page.locator("#session-preset-form");
    const submit = form.locator('button[type="submit"]');
    await submit.click();
    assert.equal(await submit.isDisabled(), true);
    await form.evaluate((node) => node.requestSubmit());
    assert.equal(await page.evaluate(() => globalThis.presetLockCalls), 1);
    await page.keyboard.press("Escape");
    assert.equal(
      await page
        .locator("#session-presets-dialog")
        .evaluate((node) => node.open),
      false,
    );
    await page.waitForFunction(() => {
      const form = document.querySelector("#session-preset-form");
      const name = document.querySelector("#session-preset-name");
      const status = document.querySelector("#session-preset-status");
      return form.hidden && name.value === "" && status.textContent === "";
    });
    await page.evaluate(() => globalThis.releasePresetLock());
    await waitForText(page, "#session-preset-status", "Saved One save.");
    assert.equal(await submit.isDisabled(), false);
    await page.click("#open-session-presets");
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "",
    );
    assert.equal(await form.isHidden(), true);
    assert.equal(await page.inputValue("#session-preset-name"), "");
  },
);

lobbyTest(
  "a failed pending setup save restores focus after the dialog reopens",
  async (page) => {
    await page.addInitScript(() => {
      let release;
      const pending = new Promise((resolve) => {
        release = resolve;
      });
      globalThis.releasePresetLock = release;
      Object.defineProperty(Navigator.prototype, "locks", {
        configurable: true,
        get: () => ({
          request: async () => {
            await pending;
            throw new DOMException("blocked", "SecurityError");
          },
        }),
      });
    });
    await lobby(page);
    await page.click("#open-session-presets");
    await page.click("#save-session-preset");
    await page.fill("#session-preset-name", "Pending setup");
    await page.locator('#session-preset-form button[type="submit"]').click();
    await page.keyboard.press("Escape");
    await page.click("#open-session-presets");
    assert.equal(await page.locator("#session-preset-form").isHidden(), true);
    await page.evaluate(() => globalThis.releasePresetLock());
    await page
      .locator("#session-preset-status")
      .getByText("This browser could not save the setup.")
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "save-session-preset",
    );
  },
);

lobbyTest(
  "an invalid setup candidate is not written to browser storage",
  async (page) => {
    await lobby(page);
    await page.click("#open-session-presets");
    await page.click("#save-session-preset");
    await page
      .locator("#session-preset-name")
      .evaluate((input) => input.removeAttribute("maxlength"));
    await page.fill("#session-preset-name", "x".repeat(41));
    await page
      .locator("#session-preset-form")
      .getByRole("button", { name: "Save", exact: true })
      .click();

    await page
      .locator("#session-preset-status")
      .getByText("This browser could not save the setup.")
      .waitFor();
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("codetrial.sessionPresets"),
      ),
      null,
    );
  },
);

lobbyTest(
  "a saved setup can be selected again after the lobby settings change",
  async (page) => {
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.click("#open-session-presets");
    await saveSetup(page, "Quick coding");
    await page.click("#close-session-presets");
    await page.click('[data-duration="30"]');

    await page.click("#open-session-presets");
    assert.equal(await page.inputValue("#session-preset"), "");
    assert.equal(
      await page.locator("#delete-session-preset").isDisabled(),
      true,
    );
    assert.equal(
      await page
        .locator("#delete-session-preset")
        .evaluate((button) => getComputedStyle(button).opacity),
      "0.6",
    );
    await page.selectOption("#session-preset", "Quick coding");
    assert.equal(
      await page.locator('[data-duration="30"]').getAttribute("aria-pressed"),
      "true",
    );
    await page.click("#apply-session-preset");

    assert.equal(
      await page.locator('[data-duration="60"]').getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "Applied Quick coding.",
    );
  },
);

lobbyTest(
  "deleting a setup leaves lobby controls unchanged and removes case variants",
  async (page) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          {
            name: "Mock",
            settings: {
              durationMin: 45,
              interviewLoop: "coding_behavioral",
              interviewMode: "coding",
              indent: "4",
              editorOptions: {},
            },
          },
          {
            name: "mock",
            settings: {
              durationMin: 60,
              interviewLoop: "coding_only",
              interviewMode: "whiteboard",
              indent: "tab",
              editorOptions: {},
            },
          },
        ]),
      ),
    );
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.click('[data-duration="30"]');
    await page.selectOption("#editor-indent", "2");
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Mock");

    assert.equal((await snapshot(page)).duration, "30");
    assert.equal(await page.inputValue("#editor-indent"), "2");
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("Deleted Mock.")
      .waitFor();

    assert.equal((await snapshot(page)).duration, "30");
    assert.equal(await page.inputValue("#editor-indent"), "2");
    assert.deepEqual(await storedSetups(page), []);
    await page.click("#save-session-preset");
    assert.equal(await page.inputValue("#session-preset-name"), "");
  },
);

lobbyTest(
  "saved session setups merge changes from another tab",
  async (page) => {
    const second = await page.context().newPage();
    await lobby(page);
    await lobby(second);

    const save = async (target, name) => {
      await target.click("#open-session-presets");
      await saveSetup(target, name);
      await target.click("#close-session-presets");
    };

    await save(page, "First tab");
    await save(second, "Second tab");
    assert.deepEqual(
      (await storedSetups(page)).map(({ name }) => name),
      ["First tab", "Second tab"],
    );
    await second.click("#open-session-presets");
    await second.selectOption("#session-preset", "First tab");
    const secondDelete = second.locator("#delete-session-preset");
    await secondDelete.focus();
    assert.equal(await isFocused(secondDelete), true);
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "First tab");
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("Deleted First tab.")
      .waitFor();
    await second.waitForFunction(
      () => document.querySelectorAll("#session-preset option").length === 2,
    );
    assert.deepEqual(
      (await storedSetups(second)).map(({ name }) => name),
      ["Second tab"],
    );
    assert.equal(await second.locator("#session-preset").isVisible(), true);
    assert.equal(await secondDelete.isDisabled(), true);
    assert.equal(await isFocused(second.locator("#save-session-preset")), true);
    await second.selectOption("#session-preset", "Second tab");
    await second.locator("#session-preset").focus();
    await page.selectOption("#session-preset", "Second tab");
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("Deleted Second tab.")
      .waitFor();
    await second.locator("#session-preset").waitFor({ state: "hidden" });
    assert.equal(
      await second.evaluate(
        () => document.activeElement?.id === "save-session-preset",
      ),
      true,
    );
    await second.click("#save-session-preset");
    assert.equal(await second.inputValue("#session-preset-name"), "");
  },
);

lobbyTest(
  "simultaneous session setup saves do not overwrite another tab",
  async (page) => {
    const second = await page.context().newPage();
    await lobby(page);
    await lobby(second);

    for (const [target, name] of [
      [page, "First tab"],
      [second, "Second tab"],
    ]) {
      await target.click("#open-session-presets");
      await target.click("#save-session-preset");
      await target.fill("#session-preset-name", name);
    }
    const arm = (target, own, other) =>
      target.evaluate(
        ({ own, other }) => {
          const originalGet = Storage.prototype.getItem;
          const originalSet = Storage.prototype.setItem;
          let armed = true;
          Storage.prototype.getItem = function (key) {
            if (key !== "codetrial.sessionPresets" || !armed)
              return originalGet.call(this, key);
            armed = false;
            const snapshot = originalGet.call(this, key);
            originalSet.call(this, `preset-read-${own}`, "ready");
            const deadline = performance.now() + 5_000;
            while (
              originalGet.call(this, `preset-read-${other}`) !== "ready" &&
              performance.now() < deadline
            );
            return snapshot;
          };
        },
        { own, other },
      );
    await Promise.all([
      arm(page, "first", "second"),
      arm(second, "second", "first"),
    ]);

    const submit = (target) =>
      target
        .locator("#session-preset-form")
        .getByRole("button", { name: "Save", exact: true })
        .click();
    await Promise.all([submit(page), submit(second)]);
    await second
      .locator("#session-preset-status")
      .getByText("Saved Second tab.")
      .waitFor();

    assert.deepEqual(
      (await storedSetups(second)).map(({ name }) => name).sort(),
      ["First tab", "Second tab"],
    );
  },
);

lobbyTest("a setup saves without Web Locks", async (page) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "locks", {
      configurable: true,
      get: () => undefined,
    });
  });
  await lobby(page);
  await page.click("#open-session-presets");
  await saveSetup(page, "Unlocked setup");
});

lobbyTest(
  "overwriting a setup without a chosen length clears its old length",
  async (page) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          {
            name: "Old length",
            settings: {
              durationMin: 60,
              futureControl: "keep me",
              editorOptions: { futureOption: true },
            },
          },
        ]),
      ),
    );
    await lobby(page);
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Old length");
    await saveSetup(page, "Old length", "Updated Old length.");
    const settings = (await storedSetups(page))[0].settings;
    assert.equal(Object.hasOwn(settings, "durationMin"), false);
    assert.equal(settings.futureControl, "keep me");
    assert.equal(settings.editorOptions.futureOption, true);

    await page.click("#apply-session-preset");
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    await setLevel(page, "Hard", false);
    assert.equal((await snapshot(page)).duration, "30");
  },
);

lobbyTest(
  "a setup saved before choosing a length keeps difficulty suggestions active",
  async (page) => {
    await lobby(page);
    await page.click("#open-session-presets");
    await saveSetup(page, "Suggested length");
    const settings = (await storedSetups(page))[0].settings;
    assert.equal(Object.hasOwn(settings, "durationMin"), false);

    await page.click("#close-session-presets");
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    await setLevel(page, "Hard", false);
    assert.equal((await snapshot(page)).duration, "30");

    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Suggested length");
    await page.click("#apply-session-preset");
    assert.equal((await snapshot(page)).duration, "30");
    await setLevel(page, "Medium", true);
    assert.equal((await snapshot(page)).duration, "45");
  },
);

lobbyTest(
  "a server limit below the offered lengths does not corrupt a saved setup",
  async (page) => {
    session.maxDurationMin = 10;
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.click("#open-session-presets");
    await saveSetup(page, "Limited setup");
    assert.equal((await storedSetups(page))[0].settings.durationMin, 60);

    await page.reload({ waitUntil: "domcontentloaded" });
    await awaitReady(page);
    await page.click("#open-session-presets");
    assert.deepEqual(await page.locator("#session-preset").inputValue(), "");
    assert.deepEqual(
      await page.locator("#session-preset option").allTextContents(),
      ["Choose a saved setup", "Limited setup"],
    );
    await page.selectOption("#session-preset", "Limited setup");
    await page.click("#apply-session-preset");
    assert.equal((await snapshot(page)).duration, null);
    assert.match(
      await page.locator("#duration-note").textContent(),
      /10 minutes/,
    );
  },
);

lobbyTest(
  "malformed saved setup storage stays unchanged when saving fails",
  async (page) => {
    await lobby(page);
    for (const value of ["{", JSON.stringify({ presets: [] })]) {
      await page.evaluate(
        ([key, stored]) => localStorage.setItem(key, stored),
        ["codetrial.sessionPresets", value],
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      await awaitReady(page);
      await page.click("#open-session-presets");
      assert.equal(await page.locator("#session-preset").isHidden(), true);
      assert.equal(
        await page.locator("#save-session-preset").isEnabled(),
        true,
      );
      await saveSetup(
        page,
        "Do not overwrite",
        "Saved setups in this browser could not be read, so nothing was changed.",
      );
      assert.equal(
        await page.evaluate(() =>
          localStorage.getItem("codetrial.sessionPresets"),
        ),
        value,
      );
      await page.click("#close-session-presets");
    }
  },
);

lobbyTest(
  "deleting with unreadable setup storage keeps its contents",
  async (page) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([{ name: "Kept setup", settings: {} }]),
      ),
    );
    await lobby(page);
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Kept setup");
    await page.evaluate(() =>
      localStorage.setItem("codetrial.sessionPresets", "{"),
    );
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText(
        "Saved setups in this browser could not be read, so nothing was changed.",
      )
      .waitFor();
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("codetrial.sessionPresets"),
      ),
      "{",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "delete-session-preset",
    );
  },
);

lobbyTest("last-used settings reject non-scalar choices", async (page) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "codetrial.interviewSettings",
      JSON.stringify({
        durationMin: "30",
        interviewLoop: ["coding_only"],
        interviewMode: ["whiteboard"],
      }),
    ),
  );
  await lobby(page);
  assert.equal(
    await page.locator('[data-duration="45"]').getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page
      .locator('[data-loop="coding_behavioral"]')
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page.locator('[data-mode="coding"]').getAttribute("aria-pressed"),
    "true",
  );
});

lobbyTest(
  "saved session setups survive unavailable browser storage",
  async (page) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          {
            name: "Kept setup",
            settings: {
              durationMin: 45,
              interviewLoop: "coding_behavioral",
              interviewMode: "coding",
              exampleDrawing: false,
              candidateLed: false,
              editorOptions: {},
            },
          },
        ]),
      ),
    );
    await lobby(page);
    await page.click("#open-session-presets");
    await page.evaluate(() => {
      window.presetOriginalGetItem = Storage.prototype.getItem;
      window.presetOriginalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "codetrial.sessionPresets")
          throw new DOMException("blocked", "QuotaExceededError");
        return window.presetOriginalSetItem.call(this, key, value);
      };
    });
    await saveSetup(
      page,
      "Blocked save",
      "This browser could not save the setup.",
    );
    assert.deepEqual(
      await page.locator("#session-preset option").allTextContents(),
      ["Choose a saved setup", "Kept setup"],
    );
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "This browser could not save the setup.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "session-preset-name",
    );

    await page.evaluate(() => {
      Storage.prototype.getItem = window.presetOriginalGetItem;
      Storage.prototype.setItem = window.presetOriginalSetItem;
    });
    await page.selectOption("#session-preset", "Kept setup");
    await page.evaluate(() => {
      Storage.prototype.setItem = function (key, value) {
        if (key === "codetrial.sessionPresets")
          throw new DOMException("blocked", "QuotaExceededError");
        return window.presetOriginalSetItem.call(this, key, value);
      };
    });
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("This browser could not delete the setup.")
      .waitFor();
    assert.deepEqual(
      await page.locator("#session-preset option").allTextContents(),
      ["Choose a saved setup", "Kept setup"],
    );
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "This browser could not delete the setup.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "delete-session-preset",
    );
  },
);

lobbyTest(
  "a rejected Web Lock reports failed setup saves and deletes",
  async (page) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([
          {
            name: "Kept setup",
            settings: {
              durationMin: 45,
              interviewLoop: "coding_behavioral",
              interviewMode: "coding",
              editorOptions: {},
            },
          },
        ]),
      );
      Object.defineProperty(Navigator.prototype, "locks", {
        configurable: true,
        get: () => ({
          request: () =>
            Promise.reject(new DOMException("blocked", "SecurityError")),
        }),
      });
    });
    await lobby(page);
    await page.click("#open-session-presets");
    await saveSetup(
      page,
      "Blocked save",
      "This browser could not save the setup.",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "session-preset-name",
    );

    await page.selectOption("#session-preset", "Kept setup");
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("This browser could not delete the setup.")
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "delete-session-preset",
    );
    assert.deepEqual(
      await page.locator("#session-preset option").allTextContents(),
      ["Choose a saved setup", "Kept setup"],
    );
  },
);

lobbyTest(
  "deleting an already removed setup succeeds and focuses Save current",
  async (page) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.sessionPresets",
        JSON.stringify([{ name: "Removed setup", settings: {} }]),
      ),
    );
    await lobby(page);
    await page.click("#open-session-presets");
    await page.selectOption("#session-preset", "Removed setup");
    // Model a write from another tab before its storage event is delivered.
    await page.evaluate(() =>
      localStorage.removeItem("codetrial.sessionPresets"),
    );
    await page.click("#delete-session-preset");
    await page
      .locator("#session-preset-status")
      .getByText("Deleted Removed setup.")
      .waitFor();
    assert.equal(
      await page.locator("#delete-session-preset").isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "save-session-preset",
    );
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("codetrial.sessionPresets"),
      ),
      null,
    );
    await page.click("#save-session-preset");
    assert.equal(await page.inputValue("#session-preset-name"), "");
  },
);

lobbyTest(
  "saved session setup dialog reports invalid names and preserves keyboard focus",
  async (page) => {
    await lobby(page);
    assert.notEqual(
      await page
        .locator("#session-preset-status")
        .evaluate((node) => getComputedStyle(node).display),
      "none",
    );
    await page.locator("#open-session-presets").press("Enter");
    assert.equal(await isFocused(page.locator("#save-session-preset")), true);
    await page.locator("#save-session-preset").press("Enter");
    assert.equal(await isFocused(page.locator("#session-preset-name")), true);
    await page.fill("#session-preset-name", "   ");
    await page.locator("#session-preset-name").press("Enter");
    assert.equal(
      await page
        .locator("#session-preset-name")
        .evaluate((input) => input.validationMessage),
      "Enter a setup name.",
    );
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "Enter a setup name.",
    );
    await page.fill("#session-preset-name", "Half entered");
    await page.keyboard.press("Escape");
    await page.locator("#session-preset-form").waitFor({ state: "hidden" });
    assert.equal(await isFocused(page.locator("#open-session-presets")), true);
    await page.locator("#open-session-presets").press("Enter");
    assert.equal(await page.locator("#session-preset-form").isHidden(), true);
    assert.equal(await page.inputValue("#session-preset-name"), "");
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "",
    );
    await page.locator("#save-session-preset").press("Enter");
    await page.fill("#session-preset-name", "Keyboard setup");
    assert.equal(
      await page.locator("#session-preset-status").textContent(),
      "",
    );
    await page.locator("#session-preset-name").press("Enter");
    await page
      .locator("#session-preset-status")
      .getByText("Saved Keyboard setup.")
      .waitFor();
    assert.equal(await isFocused(page.locator("#session-preset")), true);
    await page.locator("#save-session-preset").press("Enter");
    assert.equal(await isFocused(page.locator("#session-preset-name")), true);
    await page.locator("#cancel-session-preset").press("Enter");
    assert.equal(await isFocused(page.locator("#save-session-preset")), true);
    await page.locator("#close-session-presets").press("Enter");
    await page.locator("#open-session-presets").press("Enter");
    assert.equal(await isFocused(page.locator("#session-preset")), true);
    await page.locator("#session-preset").press("ArrowDown");
    await page.locator("#delete-session-preset").press("Enter");
    await page
      .locator("#session-preset-status")
      .getByText("Deleted Keyboard setup.")
      .waitFor();
    assert.equal(await isFocused(page.locator("#save-session-preset")), true);
    await page.locator("#close-session-presets").press("Enter");
    assert.equal(await isFocused(page.locator("#open-session-presets")), true);
  },
);

lobbyTest(
  "retry restores the saved loop over the current choice and explains a capped duration",
  async (page) => {
    session.maxDurationMin = 45;
    reports = [
      {
        payload: {
          ...savedAttempt(EASY[0]).payload,
          durationMin: 60,
          interviewLoop: "coding_behavioral",
          interviewMode: "coding",
        },
      },
    ];
    await lobby(page);
    await page.click('[data-loop="coding_only"]');
    await page.click('[data-mode="whiteboard"]');
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const state = await snapshot(page);
    assert.equal(state.duration, "45");
    assert.match(state.note, /60 minutes; adjusted to 45 minutes/);
    assert.equal(
      await page
        .locator('[data-loop="coding_behavioral"]')
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page.locator('[data-mode="coding"]').getAttribute("aria-pressed"),
      "true",
    );
  },
);

lobbyTest(
  "lobby settings survive reload and a later recording cap",
  async (page) => {
    await lobby(page);
    await page.click('[data-duration="60"]');
    await page.click('[data-loop="coding_only"]');
    await page.click('[data-mode="whiteboard"]');
    await lobby(page);
    assert.equal((await snapshot(page)).duration, "60");
    await assertWhiteboardCoding(page);
    session.maxDurationMin = 45;
    await lobby(page);
    const state = await snapshot(page);
    assert.equal(state.duration, "45");
    assert.match(state.durationNote, /at most 45 minutes/);
    await assertWhiteboardCoding(page);
  },
);

for (const stored of [
  '{"durationMin":-1,"interviewLoop":"invalid","interviewMode":"invalid"}',
  "not json",
]) {
  lobbyTest(
    `invalid preferences do not stop the lobby: ${stored}`,
    async (page) => {
      await page.addInitScript(
        (value) => localStorage.setItem("codetrial.interviewSettings", value),
        stored,
      );
      const state = await lobby(page);
      assert.equal(state.startDisabled, false);
      assert.equal(
        await page
          .locator('[data-loop="coding_behavioral"]')
          .getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(
        await page.locator('[data-mode="coding"]').getAttribute("aria-pressed"),
        "true",
      );
    },
  );
}

lobbyTest(
  "blocked preference storage still allows settings to be changed and retried",
  async (page) => {
    reports = [
      {
        payload: {
          ...savedAttempt(EASY[0]).payload,
          durationMin: 60,
          interviewLoop: "coding_only",
          interviewMode: "whiteboard",
        },
      },
    ];
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      const set = Storage.prototype.setItem;
      Storage.prototype.getItem = function (key) {
        if (key === "codetrial.interviewSettings") throw new Error("blocked");
        return get.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === "codetrial.interviewSettings") throw new Error("blocked");
        return set.call(this, key, value);
      };
    });
    await lobby(page);
    await page.click('[data-duration="30"]');
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal((await snapshot(page)).duration, "60");
    assert.equal(
      await page
        .locator('[data-mode="whiteboard"]')
        .getAttribute("aria-pressed"),
      "true",
    );
  },
);

for (const selector of [
  '[data-loop="coding_only"]',
  '[data-mode="whiteboard"]',
]) {
  lobbyTest(
    `changing ${selector} does not persist a suggested duration`,
    async (page) => {
      await lobby(page);
      await page.evaluate(
        (id) => document.querySelector(`[data-problem="${id}"]`).click(),
        EASY[0],
      );
      assert.equal((await snapshot(page)).duration, "30");
      await page.click(selector);
      const settings = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("codetrial.interviewSettings")),
      );
      assert.equal(Object.hasOwn(settings, "durationMin"), false);
      await lobby(page);
      await page.evaluate(
        (id) => document.querySelector(`[data-problem="${id}"]`).click(),
        MEDIUM[0],
      );
      assert.equal((await snapshot(page)).duration, "45");
      assert.equal(
        await page.locator(selector).getAttribute("aria-pressed"),
        "true",
      );
    },
  );
}

lobbyTest(
  "retrying a legacy attempt preserves an earlier explicit duration",
  async (page) => {
    reports = [
      {
        payload: {
          ...savedAttempt(MEDIUM[0]).payload,
          date: "2026-01-02T00:00:00Z",
          durationMin: 60,
        },
      },
      savedAttempt(EASY[0]),
    ];
    await lobby(page);
    const retries = page.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    await retries.nth(0).click();
    assert.equal((await snapshot(page)).duration, "60");
    await retries.nth(1).click();
    assert.equal((await snapshot(page)).duration, "60");
    assert.equal(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("codetrial.interviewSettings"))
            .durationMin,
      ),
      60,
    );
  },
);

lobbyTest(
  "retry, loop, and duration clicks cannot change settings while a start is pending",
  async (page) => {
    session = { signedIn: false, loginRequired: true };
    await page.addInitScript(
      (attempt) =>
        localStorage.setItem("codetrial_history", JSON.stringify([attempt])),
      {
        ...savedAttempt(EASY[0]).payload,
        durationMin: 60,
        interviewLoop: "coding_only",
        interviewMode: "whiteboard",
      },
    );
    let release;
    holdLogin = new Promise((resolve) => (release = resolve));
    try {
      await lobby(page);
      await page.fill("#github-login", "candidate");
      const pending = page.waitForRequest((request) =>
        request.url().endsWith("/api/login"),
      );
      const before = await snapshot(page);
      const settings = await page.evaluate(() =>
        localStorage.getItem("codetrial.interviewSettings"),
      );
      await page.click("#start");
      await pending;
      const startingState = await snapshot(page);
      await page.click('[data-loop="coding_only"]');
      await page.click('[data-duration="60"]');
      await page
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      assert.deepEqual(await snapshot(page), startingState);
      assert.equal(
        await page.locator('[data-mode="coding"]').getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(
        await page
          .locator('[data-loop="coding_behavioral"]')
          .getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(
        await page.evaluate(() =>
          localStorage.getItem("codetrial.interviewSettings"),
        ),
        settings,
      );
      release();
      await page.waitForURL("**/interview?**");
      const query = new URL(page.url()).searchParams;
      assert.equal(query.get("problem"), before.card);
      assert.equal(query.get("mode"), "coding");
      assert.equal(query.get("loop"), "coding_behavioral");
      assert.equal(query.get("duration"), before.duration);
    } finally {
      release();
    }
  },
);

lobbyTest(
  "retry uses the server limit when no offered duration fits",
  async (page) => {
    session.maxDurationMin = 10;
    reports = [
      { payload: { ...savedAttempt(EASY[0]).payload, durationMin: 15 } },
    ];
    await lobby(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const state = await snapshot(page);
    assert.equal(state.duration, null);
    assert.match(state.durationNote, /limited to 10 minutes/);
    assert.match(state.note, /15 minutes; adjusted to 10 minutes/);
    await page.click("#start");
    await page.waitForURL("**/interview?**");
    assert.equal(new URL(page.url()).searchParams.get("duration"), "10");
  },
);

for (const selector of [
  '[data-loop="coding_only"]',
  '[data-mode="whiteboard"]',
]) {
  lobbyTest(
    `changing ${selector} under a cap preserves the chosen duration`,
    async (page) => {
      await lobby(page);
      await page.click('[data-duration="60"]');
      session.maxDurationMin = 45;
      await restore(page);
      await awaitReady(page);
      assert.equal((await snapshot(page)).duration, "45");
      await page.click(selector);
      assert.equal(
        await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("codetrial.interviewSettings"))
              .durationMin,
        ),
        60,
      );
      await lobby(page);
      assert.equal((await snapshot(page)).duration, "45");
      await page.click(selector);
      session.maxDurationMin = 90;
      await restore(page);
      await awaitReady(page);
      assert.equal((await snapshot(page)).duration, "60");
      await lobby(page);
      assert.equal((await snapshot(page)).duration, "60");
    },
  );
}

lobbyTest(
  "a legacy retry leaves its duration suggested across reloads",
  async (page) => {
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal((await snapshot(page)).duration, "30");
    const settings = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("codetrial.interviewSettings")),
    );
    assert.equal(Object.hasOwn(settings, "durationMin"), false);
    await page.evaluate(
      (id) => document.querySelector(`[data-problem="${id}"]`).click(),
      MEDIUM[0],
    );
    assert.equal((await snapshot(page)).duration, "45");
    await lobby(page);
    await page.evaluate(
      (id) => document.querySelector(`[data-problem="${id}"]`).click(),
      MEDIUM[0],
    );
    assert.equal((await snapshot(page)).duration, "45");
  },
);

for (const { setting, label, name, inWhiteboard } of [
  {
    setting: "exampleDrawing",
    label: "example drawing",
    name: "Enable Example drawing",
    inWhiteboard: false,
  },
  {
    setting: "candidateLed",
    label: "candidate led",
    name: "Candidate-led coding",
    inWhiteboard: true,
  },
]) {
  const openSetting = async (page) => {
    await page.locator(".advanced-settings > summary").click();
    return page.getByRole("checkbox", { name, exact: true });
  };
  const reload = async (page) => {
    await page.reload();
    await awaitReady(page);
    return openSetting(page);
  };
  const startedWith = async (page) => {
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    return new URL(page.url()).searchParams.get(setting);
  };

  lobbyTest(
    `${label} is opt-in and stays ${inWhiteboard ? "on" : "off"} in Whiteboard`,
    async (page) => {
      for (const enabled of [false, true]) {
        await lobby(page);
        const toggle = await openSetting(page);
        assert.equal(await toggle.isChecked(), false);
        if (enabled) await toggle.check();
        assert.equal(await startedWith(page), enabled ? "1" : null);
      }
      await lobby(page);
      const toggle = await openSetting(page);
      await toggle.check();
      await page.click('[data-mode="whiteboard"]');
      assert.equal(await toggle.isDisabled(), !inWhiteboard);
      assert.equal(await startedWith(page), inWhiteboard ? "1" : null);
    },
  );

  lobbyTest(
    `${label} choice survives reload and can be turned off`,
    async (page) => {
      await lobby(page);
      let toggle = await openSetting(page);
      assert.equal(await toggle.isChecked(), false);
      await toggle.check();
      assert.equal(
        await page.evaluate(
          (setting) =>
            JSON.parse(localStorage.getItem("codetrial.interviewSettings"))?.[
              setting
            ],
          setting,
        ),
        true,
      );
      toggle = await reload(page);
      assert.equal(await toggle.isChecked(), true);
      await page.click('[data-mode="whiteboard"]');
      toggle = await reload(page);
      assert.equal(await toggle.isDisabled(), !inWhiteboard);
      assert.equal(await toggle.isChecked(), true);
      if (!inWhiteboard) await page.click('[data-mode="coding"]');
      await toggle.uncheck();
      toggle = await reload(page);
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await toggle.isDisabled(), false);
    },
  );

  for (const settings of [{}, { [setting]: "true" }, { [setting]: false }]) {
    lobbyTest(
      `${label} stays off without a stored true choice: ${JSON.stringify(settings)}`,
      async (page) => {
        await page.addInitScript(
          (value) =>
            localStorage.setItem(
              "codetrial.interviewSettings",
              JSON.stringify(value),
            ),
          settings,
        );
        await lobby(page);
        assert.equal(await (await openSetting(page)).isChecked(), false);
      },
    );
  }
}

for (const storage of ["account", "device"]) {
  lobbyTest(`saved ${storage} attempt labels show difficulty`, async (page) => {
    const difficulties = ["Easy", "Medium", "Hard", null, "Unknown"];
    const entries = difficulties.map((difficulty, index) => ({
      id: `difficulty-${index}`,
      problemId: EASY[0],
      problemTitle: `Difficulty example ${index}`,
      language: "python",
      date: `2026-01-01T0${index}:00:00Z`,
      ...(difficulty === null ? {} : { difficulty }),
      report: { decision: "HIRE" },
    }));

    if (storage === "account") {
      reports = entries.map((payload) => ({
        id: payload.id,
        payload,
      }));
    } else {
      session = { signedIn: false };
      await page.addInitScript((entries) => {
        localStorage.setItem("codetrial_history", JSON.stringify(entries));
      }, entries);
    }

    await lobby(page);

    const labels = await page
      .locator("#attempt-history > li > p")
      .allTextContents();

    assert.equal(labels.length, entries.length);
    for (const [index, difficulty] of difficulties.entries()) {
      const expected =
        difficulty === null || difficulty === "Unknown"
          ? "Difficulty not recorded"
          : difficulty;
      assert.ok(
        labels[entries.length - 1 - index].endsWith(
          ` · Difficulty example ${index} · ${expected} · Python · HIRE`,
        ),
      );
    }
  });
}

for (const entry of ["weak topic", "offscreen picker"]) {
  lobbyTest(
    `closing the ${entry} preserves the lobby scroll position`,
    async (page) => {
      await page.setViewportSize({ width: 390, height: 600 });
      reports = [20, 10].map((createdAt) =>
        missed(EASY[0], { createdAt, topics: ["Hash Table"] }),
      );
      await lobby(page);
      await openTopicFilter(page);
      await page.keyboard.press("Escape");
      const dialog = problemPickerDialog(page);
      await dialog.waitFor({ state: "hidden" });
      const button = page.getByRole("button", {
        name: "Filter problems by Hash Table",
        exact: true,
      });
      await button.evaluate((node) => node.scrollIntoView({ block: "center" }));
      const before = (await button.boundingBox()).y;
      assert.ok((await page.evaluate(() => scrollY)) > 600);
      if (entry === "weak topic") await button.click();
      else
        await page.locator("details.problem-picker").evaluate((node) => {
          node.open = true;
        });
      await dialog.waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      if (entry === "weak topic") assert.ok(await isFocused(button));
      await page.waitForFunction(
        (top) =>
          Math.abs(
            document
              .querySelector("#recent-weak-topics button")
              .getBoundingClientRect().y - top,
          ) < 2,
        before,
        { timeout: 3000 },
      );
      await waitInViewport(page, "#recent-weak-topics button");
    },
  );
}

for (const state of ["available", "hidden", "removed", "selected"]) {
  lobbyTest(`picker restores focus with a ${state} outcome`, async (page) => {
    await page.setViewportSize({ width: 390, height: 600 });
    reports = [20, 10].map((createdAt) =>
      missed(EASY[0], { createdAt, topics: ["Hash Table"] }),
    );
    await lobby(page);
    await openTopicFilter(page);
    await page.keyboard.press("Escape");
    const dialog = problemPickerDialog(page);
    await dialog.waitFor({ state: "hidden" });
    const summary = page.locator("details.problem-picker > summary");
    const button = page.getByRole("button", {
      name: "Filter problems by Hash Table",
      exact: true,
    });
    await button.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "visible" });
    if (state === "hidden" || state === "removed") {
      await button.evaluate((node, state) => {
        if (state === "removed") node.remove();
        else node.hidden = true;
      }, state);
    }
    if (state === "selected")
      await dialog.locator(".problem-card:visible").first().click();
    else
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await isFocused(state === "available" ? button : summary));
    await summary.click();
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await isFocused(summary));
  });
}

lobbyTest(
  "inline weak topic entry brings the focused filter into view",
  async (page) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await page.addInitScript(() => {
      window.HTMLDialogElement = undefined;
    });
    reports = [20, 10].map((createdAt) =>
      missed(EASY[0], { createdAt, topics: ["Hash Table"] }),
    );
    await lobby(page);
    await openTopicFilter(page);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    const button = page.getByRole("button", {
      name: "Filter problems by Hash Table",
      exact: true,
    });
    await button.click();
    const topic = page.locator("#problem-topic");
    assert.ok(await isFocused(topic));
    assert.ok(
      await topic.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return (
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ) === node
        );
      }),
    );
  },
);

for (const [width, height, fontSize] of [
  [320, 220, 16],
  [390, 480, 32],
]) {
  lobbyTest(
    `normal picker entry keeps search visible at ${width}x${height} with ${fontSize}px text`,
    async (page) => {
      await page.setViewportSize({ width, height });
      await lobby(page);
      await page.addStyleTag({ content: `html { font-size: ${fontSize}px; }` });
      const dialog = problemPickerDialog(page);
      const search = page.locator("#problem-search");
      for (const query of ["", "Pipeline"]) {
        await page.locator("details.problem-picker > summary").click();
        await dialog.waitFor({ state: "visible" });
        assert.ok(await isFocused(search));
        assert.equal(await search.inputValue(), query);
        assert.ok(
          await search.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            return (
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ) === node
            );
          }),
        );
        await search.fill("Pipeline");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
    },
  );
}

for (const [height, fontSize] of [
  [300, 16],
  [600, 32],
]) {
  lobbyTest(
    `weak topic focus stays visible at 390x${height} with ${fontSize}px text`,
    async (page) => {
      await page.setViewportSize({ width: 390, height });
      reports = [20, 10].map((createdAt) =>
        missed(EASY[0], { createdAt, topics: ["Hash Table"] }),
      );
      await lobby(page);
      await page.addStyleTag({ content: `html { font-size: ${fontSize}px; }` });
      await openTopicFilter(page);
      await page.keyboard.press("Escape");
      const dialog = problemPickerDialog(page);
      await dialog.waitFor({ state: "hidden" });
      await page
        .getByRole("button", {
          name: "Filter problems by Hash Table",
          exact: true,
        })
        .click();
      await dialog.waitFor({ state: "visible" });
      assert.ok(await isFocused(page.locator("#problem-topic")));
      assert.ok(
        await page.locator("#problem-topic").evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return (
            document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            ) === node
          );
        }),
      );
    },
  );
}

lobbyTest(
  "practice list write failures remain accessible inside the picker",
  async (page) => {
    await page.addInitScript((key) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException("Full", "QuotaExceededError");
        return setItem.call(this, name, value);
      };
    }, PRACTICE_LIST_KEY);
    await lobby(page);
    await openTopicFilter(page);
    await practiceInput(page, MEDIUM[0]).check();
    const dialog = problemPickerDialog(page);
    assert.match(
      await dialog.ariaSnapshot(),
      /Kept for this visit only; browser storage is unavailable/,
    );
    const status = page.locator("#practice-list-status");
    await status.scrollIntoViewIfNeeded();
    assert.ok(await status.isVisible());
    assert.equal(await status.getAttribute("aria-live"), "polite");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.locator(".practice-list-picker #practice-list-status").count(),
      1,
    );
    assert.equal(
      await page.locator(".practice-list-picker #practice-list-count").count(),
      1,
    );
    assert.equal(
      await page
        .locator("#practice-list-pick")
        .getAttribute("aria-describedby"),
      "practice-list-count practice-list-status",
    );
    await page.click("#practice-list-pick");
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    await openTopicFilter(page);
    await practiceInput(page, MEDIUM[0]).uncheck();
    assert.match(
      await dialog.ariaSnapshot(),
      /Check problems in the problem picker to add them\..*Kept for this visit only/,
    );
  },
);

for (const modal of [true, false]) {
  lobbyTest(
    `Done closes the ${modal ? "modal" : "inline"} picker without losing choices`,
    async (page) => {
      if (!modal) {
        await page.addInitScript(() => {
          window.HTMLDialogElement = undefined;
        });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await lobby(page);
      const before = await snapshot(page);
      await openTopicFilter(page);
      const picker = page.locator("details.problem-picker");
      const done = picker.getByRole("button", { name: "Done", exact: true });
      assert.ok(await done.isVisible());
      await page.fill("#problem-search", "Pipeline");
      const saved = practiceInput(page, "pipeline-stage-gains");
      await saved.check();
      await done.click();
      await page.waitForFunction(
        () => !document.querySelector("details.problem-picker").open,
      );
      if (modal) {
        await page.getByRole("dialog").waitFor({ state: "hidden" });
      }
      assert.ok(await isFocused(picker.locator("summary")));
      assert.equal((await snapshot(page)).card, before.card);
      await openTopicFilter(page);
      assert.equal(
        await page.locator("#problem-search").inputValue(),
        "Pipeline",
      );
      assert.ok(await saved.isChecked());
      await page.locator("#problem-search").focus();
      await page.keyboard.press("Shift+Tab");
      assert.ok(await isFocused(done));
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => !document.querySelector("details.problem-picker").open,
      );
      assert.ok(await isFocused(picker.locator("summary")));
    },
  );
}

for (const width of [1440, 800, 390]) {
  lobbyTest(
    `problem picker opens a modal and returns without losing state at ${width}px`,
    async (page) => {
      await page.setViewportSize({ width, height: 900 });
      await lobby(page);
      await page.click('[data-duration="60"]');
      const before = await snapshot(page);
      await openTopicFilter(page);
      const picker = page.locator("details.problem-picker");
      const summary = picker.locator("summary");
      const dialog = problemPickerDialog(page);
      assert.equal(await dialog.isVisible(), true);
      assert.equal(
        await dialog.evaluate((node) => node.matches(":modal")),
        true,
      );
      assert.equal(await page.locator(".session-panel").isVisible(), true);
      assert.equal(await summary.isVisible(), false);
      const panel = await dialog.boundingBox();
      assert.ok(panel.x > 0 && panel.width < width);
      await page.locator("#start").evaluate((node) => node.focus());
      assert.equal(
        await dialog.evaluate((node) => node.contains(document.activeElement)),
        true,
      );
      await page.mouse.click(panel.x + 4, panel.y + 4);
      assert.equal(await dialog.isVisible(), true);
      await page.mouse.move(panel.x + 4, panel.y + 4);
      await page.mouse.down();
      await page.mouse.move(2, 2);
      await page.mouse.up();
      assert.equal(await dialog.isVisible(), true);
      await page.fill("#problem-search", "Pipeline");
      assert.equal(
        await page.locator('[data-problem="pipeline-stage-gains"]').isVisible(),
        true,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 3000 });
      assert.equal(await dialog.isVisible(), false);
      assert.equal(await page.locator(".session-panel").isVisible(), true);
      assert.equal((await snapshot(page)).duration, before.duration);
      assert.equal((await snapshot(page)).card, before.card);
      assert.ok(
        await summary.evaluate((node) => node === document.activeElement),
      );
      await summary.click();
      assert.equal(
        await page.locator("#problem-search").inputValue(),
        "Pipeline",
      );
      await page.mouse.click(2, 2);
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await dialog.isVisible(), false);
      assert.equal(await summary.getAttribute("aria-haspopup"), "dialog");
      assert.equal(
        await summary.evaluate((node) => getComputedStyle(node).listStyleType),
        "none",
      );
      await summary.click();
      await page.click('[data-problem="pipeline-stage-gains"]');
      assert.equal(await picker.evaluate((node) => node.open), false);
      assert.equal(await page.locator(".hero-start").isVisible(), true);
      assert.equal((await snapshot(page)).card, "pipeline-stage-gains");
    },
  );
}

lobbyTest("session choices contain enlarged text", async (page) => {
  await lobby(page);
  await page.addStyleTag({ content: "html { font-size: 24px; }" });
  for (const width of [800, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const buttons = page.locator(".session-choice-group .duration-button");
    assert.equal(await buttons.count(), 4);
    for (const button of await buttons.all()) {
      const bounds = await button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        return {
          label: node.textContent.trim(),
          contained: Array.from(range.getClientRects()).every(
            (rect) =>
              rect.left >= box.left &&
              rect.right <= box.right &&
              rect.top >= box.top &&
              rect.bottom <= box.bottom,
          ),
        };
      });
      assert.equal(
        bounds.contained,
        true,
        JSON.stringify({ width, ...bounds }),
      );
    }
  }
});

it("the picker keeps the page's classic scrollbar", async (t) => {
  const visibleScrollbars = await launchChromium({
    ignoreDefaultArgs: ["--hide-scrollbars"],
  });
  assert.ok(visibleScrollbars);
  t.after(() => visibleScrollbars.close());
  const page = await visibleScrollbars.newPage({
    viewport: { width: 1110, height: 700 },
  });
  await lobby(page);
  const width = () => page.evaluate(() => document.documentElement.clientWidth);
  const before = await width();
  assert.ok(before < 1110, "the page must have a classic scrollbar");
  await openTopicFilter(page);
  assert.equal(await width(), before);
  await page.keyboard.press("Escape");
  await page.locator(".problem-picker-dialog").waitFor({ state: "hidden" });
  assert.equal(await width(), before);
});

for (const interruption of ["touch cancellation", "Escape while pressed"]) {
  lobbyTest(
    `the picker forgets a backdrop press after ${interruption}`,
    async (page) => {
      await lobby(page);
      await openTopicFilter(page);
      const dialog = page.locator(".problem-picker-dialog");
      if (interruption === "touch cancellation") {
        await dialog.evaluate((node) => {
          node.addEventListener(
            "pointercancel",
            () => (node.dataset.cancelled = "true"),
            { once: true },
          );
        });
        const input = await page.context().newCDPSession(page);
        await input.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: 2, y: 100 }],
        });
        await input.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: 2, y: 250 }],
        });
        await input.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await page.waitForFunction(
          () =>
            document.querySelector(".problem-picker-dialog").dataset.cancelled,
        );
      } else {
        await page.mouse.move(2, 2);
        await page.mouse.down();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.mouse.up();
        await page.keyboard.press("Enter");
        await dialog.waitFor({ state: "visible" });
      }
      const checkbox = page.locator("#show-sources");
      const before = await checkbox.isChecked();
      await checkbox.focus();
      await page.keyboard.press("Space");
      assert.equal(await checkbox.isChecked(), !before);
      assert.equal(await dialog.isVisible(), true);
    },
    { hasTouch: true },
  );
}

lobbyTest(
  "a keyboard click cannot finish a held backdrop press",
  async (page) => {
    await lobby(page);
    await openTopicFilter(page);
    await page.mouse.move(2, 2);
    await page.mouse.down();
    const checkbox = page.locator("#show-sources");
    const before = await checkbox.isChecked();
    await checkbox.focus();
    await page.keyboard.press("Space");
    assert.equal(await checkbox.isChecked(), !before);
    assert.equal(
      await page.locator(".problem-picker-dialog").isVisible(),
      true,
    );
    await page.mouse.up();
  },
);

for (const colorScheme of ["light", "dark"]) {
  lobbyTest(
    `the picker uses the shared backdrop role in ${colorScheme} mode`,
    async (page) => {
      await page.emulateMedia({ colorScheme });
      await lobby(page);
      await openTopicFilter(page);
      const dialog = page.locator(".problem-picker-dialog");
      const backdrop = () =>
        dialog.evaluate(
          (node) => getComputedStyle(node, "::backdrop").backgroundColor,
        );
      assert.equal(
        await backdrop(),
        colorScheme === "light" ? "rgba(0, 0, 0, 0.35)" : "rgba(0, 0, 0, 0.65)",
      );
      await page.addStyleTag({
        content: ".practice-page { --backdrop: rgb(10 20 30 / 45%); }",
      });
      assert.equal(await backdrop(), "rgba(10, 20, 30, 0.45)");
    },
  );
}

for (const width of [1440, 800]) {
  lobbyTest(
    `opening the picker keeps setup cards stretched at ${width}px`,
    async (page) => {
      await page.setViewportSize({ width, height: 900 });
      await lobby(page);
      const panels = page.locator(".setup-grid > .setup-panel");
      const assertStretched = async () => {
        const heights = await panels.evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().height),
        );
        assert.equal(heights.length, 2);
        assert.ok(heights.every((height) => height > 0));
        assert.equal(heights[0], heights[1]);
      };
      await assertStretched();
      await openTopicFilter(page);
      await assertStretched();
      await page.keyboard.press("Escape");
      await page.locator(".problem-picker-dialog").waitFor({ state: "hidden" });
      await assertStretched();

      await page.locator(".advanced-settings > summary").click();
      await page.locator(".interview-context > summary").click();
      assert.equal(
        await page
          .locator(".setup-grid")
          .evaluate((node) => getComputedStyle(node).alignItems),
        "start",
      );
    },
  );
}

for (const [control, selector] of [
  ["checkbox", "#show-sources"],
  ["problem card", '[data-problem="pipeline-stage-gains"]'],
]) {
  lobbyTest(
    `Escape from a ${control} closes the picker without losing state`,
    async (page) => {
      await lobby(page);
      await page.click('[data-duration="60"]');
      await openTopicFilter(page);
      await page.fill("#problem-search", "Pipeline");
      await page.locator("#show-sources").check();
      const before = await snapshot(page);
      const picker = page.locator("details.problem-picker");
      const summary = picker.locator("summary");
      const dialog = problemPickerDialog(page);
      await page.locator(selector).focus();
      assert.ok(await isFocused(page.locator(selector)));

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 3000 });
      assert.equal(await picker.evaluate((node) => node.open), false);
      assert.ok(await isFocused(summary));
      assert.equal((await snapshot(page)).card, before.card);
      assert.equal((await snapshot(page)).duration, before.duration);

      await summary.click();
      await dialog.waitFor({ state: "visible", timeout: 3000 });
      assert.equal(
        await dialog.evaluate((node) => node.matches(":modal")),
        true,
      );
      assert.equal(
        await page.locator("#problem-search").inputValue(),
        "Pipeline",
      );
      assert.equal(await page.locator("#show-sources").isChecked(), true);
      assert.equal(
        await page.locator('[data-problem="pipeline-stage-gains"]').isVisible(),
        true,
      );
    },
  );
}

lobbyTest(
  "picker follows visual tab order and keeps cards accessible across viewport changes",
  async (page) => {
    await lobby(page);
    await openTopicFilter(page);
    const grid = page.locator(".problem-grid");
    const first = grid.locator(".problem-card:visible").first();
    await page.locator("#problem-search").focus();
    for (const selector of [
      '[name="problem-search-mode"]:checked',
      "#problem-only-list",
      "#problem-topic",
      "#problem-filters-reset",
      "#show-sources",
    ]) {
      await page.keyboard.press("Tab");
      assert.ok(await isFocused(page.locator(selector)), selector);
    }
    await page.keyboard.press("Tab");
    assert.ok(await isFocused(first));
    await page.keyboard.press("Shift+Tab");
    assert.ok(await isFocused(page.locator("#show-sources")));
    const reset = await page.locator("#problem-filters-reset").boundingBox();
    const source = await page.locator("#show-sources").boundingBox();
    const card = await first.boundingBox();
    assert.ok(reset.y + reset.height <= source.y);
    assert.ok(source.y + source.height <= card.y);
    await first.click();
    await toggleProblemPicker(page);
    await first.focus();
    for (const width of [1100, 760, 320, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await first.isVisible(), true);
      assert.equal(await isFocused(first), true);
      assert.equal(await first.getAttribute("aria-pressed"), "true");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
  },
  { viewport: { width: 1440, height: 1000 } },
);

lobbyTest(
  "picker preserves compact spacing and mobile field sizing",
  async (page) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await lobby(page);
    for (const width of [639, 640, 760, 761, 1023, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(
        await page
          .locator(".problem-picker")
          .evaluate((node) => getComputedStyle(node).marginTop),
        width >= 1024 ? "8px" : width >= 640 ? "16px" : "36px",
      );
    }
    await page.setViewportSize({ width: 1280, height: 851 });
    assert.equal(
      await page
        .locator(".problem-picker")
        .evaluate((node) => getComputedStyle(node).marginTop),
      "36px",
    );
    await openTopicFilter(page);
    await page.locator(".problem-grid").waitFor({ state: "visible" });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.waitForFunction(() =>
      document.querySelector("details.problem-picker .problem-grid"),
    );
    assert.equal(
      await page
        .locator("#problem-topic")
        .evaluate((node) => getComputedStyle(node).fontSize),
      "16px",
    );
    assert.deepEqual(errors, []);
  },
);

lobbyTest(
  "fragment navigation reveals a collapsed problem card",
  async (page) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await lobby(page);
    // Remove the native until-found skip so the application must hide contents.
    await page.addStyleTag({
      content:
        ':where([hidden="until-found"]) { content-visibility: visible; }',
    });
    const picker = page.locator("details.problem-picker");
    const grid = page.locator(".problem-grid");
    assert.equal(await picker.evaluate((node) => node.open), false);
    assert.equal(await grid.getAttribute("hidden"), "until-found");
    assert.equal(
      await grid.evaluate((node) => getComputedStyle(node).contentVisibility),
      "hidden",
    );
    assert.equal(
      await page.evaluate(() => {
        const selected = document.querySelector("#recommendation").textContent;
        const title = [
          ...document.querySelectorAll(
            ".problem-card:not([hidden]) .problem-title",
          ),
        ].find((node) => !selected.includes(node.textContent)).textContent;
        const found = window.find(title);
        window.getSelection().removeAllRanges();
        return found;
      }),
      true,
    );
    await picker.locator("summary").focus();
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(
        () => !!document.activeElement.closest(".session-panel"),
      ),
      true,
    );
    await page.evaluate(() => {
      const card = document.querySelector(".problem-card:not([hidden])");
      card.id = "find-problem-card";
      const link = document.createElement("a");
      link.href = "#find-problem-card";
      link.textContent = "Find collapsed problem";
      document.querySelector(".lobby").prepend(link);
    });
    await page.getByRole("link", { name: "Find collapsed problem" }).click();
    await page.waitForFunction(
      () => document.querySelector("details.problem-picker").open,
    );
    assert.equal(await grid.getAttribute("hidden"), null);
    assert.equal(await page.locator("#find-problem-card").isVisible(), true);
    await toggleProblemPicker(page);
    await page.waitForFunction(
      () => document.querySelector(".problem-grid").hidden === "until-found",
    );
    await page.setViewportSize({ width: 375, height: 800 });
    assert.equal(await grid.getAttribute("hidden"), "until-found");
    await page.getByRole("link", { name: "Find collapsed problem" }).click();
    await page.waitForFunction(
      () => document.querySelector("details.problem-picker").open,
    );
    assert.equal(await page.locator("#find-problem-card").isVisible(), true);
  },
);

lobbyTest("picker remains usable after a late topic error", async (page) => {
  let releaseTopics;
  const topicsHeld = new Promise((resolve) => {
    releaseTopics = resolve;
  });
  await page.route("**/problem-topics.json", async (route) => {
    await topicsHeld;
    await route.fulfill({ status: 500, body: "nope" });
  });
  try {
    await lobby(page);
    await page.locator('[data-mode="whiteboard"]').click();
    await toggleProblemPicker(page);
    releaseTopics();
    await waitForWords(page, "#problem-filter-summary", "could not be loaded");
    assert.equal(
      await page.locator("#problem-filter-summary").isVisible(),
      true,
    );
    assert.equal(await page.locator(".problem-grid").isVisible(), true);
    await toggleProblemPicker(page);
    assert.equal(await page.locator("#mode-note").isVisible(), true);
    await page.locator('[data-mode="coding"]').click();
    assert.equal(await page.locator("#mode-note").isVisible(), false);
  } finally {
    releaseTopics();
  }
});

for (const storage of ["account", "device"]) {
  lobbyTest(
    `problem attempt summaries use full ${storage} history without changing card controls`,
    async (page) => {
      const entries = [
        {
          id: "first",
          problemId: EASY[0],
          date: "2026-01-01T10:00:00Z",
          language: "python",
          difficulty: "Easy",
          durationMin: 30,
          report: { decision: "HIRE" },
        },
        {
          id: "second",
          problemId: EASY[0],
          date: "2026-01-03T23:30:00Z",
          language: "cpp",
          difficulty: "Hard",
          durationMin: 45,
          report: { decision: "NO_HIRE" },
        },
        {
          id: "third",
          problemId: EASY[0],
          date: "2026-01-03T23:30:00Z",
          language: "python",
          difficulty: "Easy",
          durationMin: 30,
          interviewMode: "whiteboard",
          report: { incomplete: true },
        },
        {
          id: "other",
          problemId: EASY[1],
          date: "2026-01-02T10:00:00Z",
          report: {},
        },
        { problemId: EASY[0], date: "invalid", report: {} },
        { problemId: EASY[0], report: {} },
        {
          problemId: "unknown-problem",
          problemTitle: "Chargeback Pair Match",
          date: "2026-01-04",
          report: {},
        },
      ];
      if (storage === "account")
        reports = entries.map((payload) => ({ payload }));
      else {
        session = { signedIn: false };
        await page.addInitScript(
          (entries) =>
            localStorage.setItem("codetrial_history", JSON.stringify(entries)),
          entries,
        );
      }
      await lobby(page);
      await awaitReady(page);
      const summary = page.locator(
        `#problem-entry-${EASY[0]} .problem-attempt-summary`,
      );
      const other = page.locator(
        `#problem-entry-${EASY[1]} .problem-attempt-summary`,
      );
      assert.equal(
        await summary.textContent(),
        "Previously attempted · 3 attempts · Last attempted 1/4/2026",
      );
      assert.equal(
        await other.textContent(),
        "Previously attempted · 1 attempt · Last attempted 1/2/2026",
      );
      assert.equal(
        await page.locator(".problem-attempt-summary:not([hidden])").count(),
        2,
      );
      const original = await snapshot(page);
      for (const [selector, value] of [
        ["#progress-language", "python"],
        ["#progress-difficulty", "Easy"],
        ["#progress-duration", "30"],
      ]) {
        await page.locator(selector).selectOption(value);
        assert.equal(
          await summary.textContent(),
          "Previously attempted · 3 attempts · Last attempted 1/4/2026",
        );
      }
      assert.equal((await snapshot(page)).card, original.card);
      await toggleProblemPicker(page);
      const card = page.locator(`[data-problem="${EASY[0]}"]`);
      assert.equal(
        await card.getAttribute("aria-describedby"),
        await summary.getAttribute("id"),
      );
      const cdp = await page.context().newCDPSession(page);
      try {
        const { root } = await cdp.send("DOM.getDocument");
        const { nodeId } = await cdp.send("DOM.querySelector", {
          nodeId: root.nodeId,
          selector: `[data-problem="${EASY[0]}"]`,
        });
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
          nodeId,
        });
        assert.equal(
          nodes.find((node) => node.role?.value === "button")?.description
            ?.value,
          await summary.textContent(),
        );
      } finally {
        await cdp.detach();
      }
      assert.doesNotMatch(
        (await card.getAttribute("aria-label")) ?? (await card.innerText()),
        /Previously attempted/,
      );
      await card.click();
      assert.equal(await card.getAttribute("aria-pressed"), "true");
      assert.equal(
        await page
          .locator(`#problem-entry-${EASY[0]} button .problem-attempt-summary`)
          .count(),
        0,
      );
      await toggleProblemPicker(page);
      await page.locator(`[data-practice-problem="${EASY[0]}"]`).check();
      assert.equal(
        await summary.textContent(),
        "Previously attempted · 3 attempts · Last attempted 1/4/2026",
      );
      await page.locator("#problem-search").fill("no-matching-problem-451");
      assert.equal(await summary.isVisible(), false);
      await page.locator("#problem-search").fill("");
      await summary.waitFor({ state: "visible" });
      assert.equal(await card.getAttribute("aria-pressed"), "true");
    },
    { locale: "en-US", timezoneId: "Asia/Taipei" },
  );
}

lobbyTest(
  "problem attempt summaries reuse the device merge and legacy problem mapping",
  async (page) => {
    session = { signedIn: false };
    await page.addInitScript(
      ({ pageId }) => {
        const copy = {
          id: "one-copy",
          problemId: pageId,
          date: "2026-01-01",
          report: {},
        };
        const legacy = {
          problemId: "two-sum",
          date: "2026-01-02",
          report: { incomplete: true },
        };
        localStorage.setItem(
          "codetrial_history",
          JSON.stringify([copy, legacy, { ...legacy }]),
        );
        localStorage.setItem(
          "codetrial_review_history",
          JSON.stringify([copy, legacy, { ...legacy }]),
        );
      },
      { pageId: EASY[0] },
    );
    await lobby(page);
    await awaitReady(page);
    const summary = page.locator(
      `#problem-entry-${EASY[0]} .problem-attempt-summary`,
    );
    assert.equal(
      await summary.textContent(),
      "Previously attempted · 3 attempts · Last attempted 1/2/2026",
    );
    await page.reload();
    await awaitReady(page);
    assert.equal(
      await summary.textContent(),
      "Previously attempted · 3 attempts · Last attempted 1/2/2026",
    );
  },
  { locale: "en-US", timezoneId: "UTC" },
);

lobbyTest(
  "problem attempt summaries clear during refresh, replacement, failure and deletion",
  async (page) => {
    reports = [{ ...savedAttempt(EASY[0]), id: "initial" }];
    await lobby(page);
    await awaitReady(page);
    const summary = (id) =>
      page.locator(`#problem-entry-${id} .problem-attempt-summary`);
    assert.equal(await summary(EASY[0]).getAttribute("hidden"), null);
    const release = holdHistory();
    try {
      await restore(page);
      assert.equal(
        await page.locator(".problem-attempt-summary:not([hidden])").count(),
        0,
      );
      reports = [{ ...savedAttempt(EASY[1]), id: "replacement" }];
    } finally {
      release();
      holdReports = null;
    }
    await awaitReady(page);
    assert.equal(await summary(EASY[0]).textContent(), "");
    assert.equal(await summary(EASY[1]).getAttribute("hidden"), null);
    page.on("dialog", (dialog) => dialog.accept());
    const releaseDeleteReload = holdHistory();
    try {
      const reloading = page.waitForRequest(`${base}/api/reports`);
      await page.locator("[data-delete-report]").click();
      await reloading;
      assert.deepEqual(deletedIds, ["replacement"]);
      assert.equal(await summary(EASY[1]).textContent(), "");
      assert.equal(
        await page.locator(".problem-attempt-summary:not([hidden])").count(),
        0,
      );
    } finally {
      releaseDeleteReload();
      holdReports = null;
    }
    await awaitReady(page);
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".problem-attempt-summary:not([hidden])")
          .length === 0,
    );
    assert.deepEqual(deletedIds, ["replacement"]);
    reports = [{ ...savedAttempt(EASY[0]), id: "restored" }];
    await restore(page);
    await awaitReady(page);
    assert.equal(await summary(EASY[0]).getAttribute("hidden"), null);
    failing.add("/api/reports");
    await restore(page);
    await waitForWords(page, "#progress-summary", "Could not load");
    assert.equal(
      await page.locator(".problem-attempt-summary:not([hidden])").count(),
      0,
    );
  },
);

lobbyTest(
  "problem attempt summaries ignore a stale account response",
  async (page) => {
    await lobby(page);
    await awaitReady(page);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let requests = 0;
    await page.route(`${base}/api/reports`, async (route) => {
      const first = ++requests === 1;
      if (first) await gate;
      await route.fulfill({
        json: { reports: [savedAttempt(first ? EASY[0] : EASY[1])] },
      });
    });
    const pending = page.waitForRequest(`${base}/api/reports`);
    await restore(page);
    await pending;
    await restore(page);
    await awaitReady(page);
    const newest = page.locator(
      `#problem-entry-${EASY[1]} .problem-attempt-summary`,
    );
    assert.equal(await newest.getAttribute("hidden"), null);
    const stale = page.waitForResponse(`${base}/api/reports`);
    release();
    const response = await stale;
    await response.finished();
    await settled(page);
    assert.equal(await newest.getAttribute("hidden"), null);
    assert.equal(
      await page
        .locator(`#problem-entry-${EASY[0]} .problem-attempt-summary`)
        .textContent(),
      "",
    );
  },
);

lobbyTest(
  "problem attempt summaries remain readable in both themes and narrow layouts",
  async (page) => {
    reports = Array.from({ length: 23 }, (_, i) => ({
      ...savedAttempt(EASY[0]),
      id: `attempt-${i}`,
    }));
    await lobby(page);
    await awaitReady(page);
    await toggleProblemPicker(page);
    const summary = page.locator(
      `#problem-entry-${EASY[0]} .problem-attempt-summary`,
    );
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      for (const width of [375, 1100]) {
        await page.setViewportSize({ width, height: 900 });
        await summary.scrollIntoViewIfNeeded();
        const layout = await summary.evaluate((node) => {
          const style = getComputedStyle(node);
          return {
            width: node.clientWidth,
            content: node.scrollWidth,
            color: style.color,
            focusable: node.tabIndex,
            parent: node.parentElement.className,
            text: node.textContent,
          };
        });
        assert.ok(layout.width > 0 && layout.content <= layout.width);
        assert.equal(layout.focusable, -1);
        assert.equal(layout.parent, "problem-entry");
        assert.match(layout.text, /Previously attempted · 23 attempts/);
        assert.notEqual(layout.color, "rgba(0, 0, 0, 0)");
      }
    }
  },
);

lobbyTest(
  "saved reports in the same category render and export category progress",
  async (page) => {
    const firstPage = pageOf("climbing-stairs");
    const secondPage = pageOf("house-robber");
    const requests = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    reports = [
      {
        id: "dp-1",
        problemId: firstPage,
        payload: {
          id: "dp-1",
          problemId: firstPage,
          problemTitle: "Step Ways",
          date: "2026-01-01T10:00:00Z",
          language: "python",
          report: {
            codingScore: 60,
            communicationScore: 120,
            decision: "NO_HIRE",
            hintsUsed: 2,
            summary: "First 1D DP attempt.",
          },
        },
      },
      {
        id: "dp-2",
        problemId: secondPage,
        payload: {
          id: "dp-2",
          problemId: secondPage,
          problemTitle: "Vault Sweep",
          date: "2026-01-02T10:00:00Z",
          language: "python",
          report: {
            codingScore: 120,
            communicationScore: 80,
            decision: "HIRE",
            hintsUsed: 0,
            summary: "Second 1D DP attempt.",
          },
        },
      },
    ];
    await lobby(page);
    assert.equal(
      requests.includes("/problem-categories.json"),
      false,
      "the lobby must not fetch problem-categories.json before a report is opened or exported",
    );
    const rows = page.locator("#attempt-history > li");
    const newest = rows.nth(0);
    await newest.getByRole("button", { name: "Open report" }).click();
    assert.ok(
      await newest.locator(".score-grid").getByText("Not recorded").isVisible(),
    );
    assert.match(
      await newest.locator(".category-comparison").textContent(),
      /Category progress · 1D DP[\s\S]*Compared with Step Ways · 2026-01-01 · NO HIRE/,
    );
    assert.match(
      await newest.locator(".category-comparison").textContent(),
      /Coding:\s*60[^\d]*n\/a\s*\(n\/a\)/,
    );
    assert.match(
      await newest.locator(".category-comparison").textContent(),
      /Communication:\s*n\/a[^\d]*80\s*\(n\/a\)/,
    );
    assert.equal(requests.includes("/problem-categories.json"), true);

    const downloading = page.waitForEvent("download");
    await newest.getByRole("button", { name: /^Download report/ }).click();
    const chunks = [];
    for await (const chunk of await (await downloading).createReadStream())
      chunks.push(chunk);
    assert.match(
      Buffer.concat(chunks).toString("utf8"),
      /## Category progress · 1D DP[\s\S]*Compared with Step Ways · 2026-01-01 · NO HIRE[\s\S]*Coding:\*\* 60 -> n\/a \(n\/a\)/,
    );

    const oldest = rows.nth(1);
    await oldest.getByRole("button", { name: "Open report" }).click();
    assert.doesNotMatch(
      await oldest.locator(".report-card").textContent(),
      /Category progress/,
    );
  },
  { acceptDownloads: true },
);

/// Three 1D DP attempts whose two newest rows each have an earlier attempt to
/// compare against, so a batch export of both waits on the category lookup.
const categoryProgressAttempts = () =>
  [
    ["climbing-stairs", "Step Ways", "2026-01-01T10:00:00Z", "dp-1"],
    ["house-robber", "Vault Sweep", "2026-01-02T10:00:00Z", "dp-2"],
    ["coin-change", "Coin Ledger", "2026-01-03T10:00:00Z", "dp-3"],
  ].map(([problemId, problemTitle, date, id]) => {
    const page = pageOf(problemId);
    return {
      id,
      problemId: page,
      payload: {
        id,
        problemId: page,
        problemTitle,
        date,
        language: "python",
        report: {
          codingScore: 60,
          communicationScore: 80,
          decision: "HIRE",
          hintsUsed: 1,
          summary: `${problemTitle} attempt.`,
        },
      },
    };
  });

const pagedCategoryProgressAttempts = () => [
  ...categoryProgressAttempts(),
  ...[1, 2, 3].map((day) => ({
    id: `older-${day}`,
    payload: {
      ...savedAttempt(EASY[0]).payload,
      id: `older-${day}`,
      date: `2025-12-0${day}T10:00:00Z`,
    },
  })),
];

/// Holds the category lookup a download waits on. `requested` resolves once the
/// page has asked for it.
async function holdCategories(page) {
  const requested = Promise.withResolvers();
  const held = Promise.withResolvers();
  await page.route("**/problem-categories.json", async (route) => {
    requested.resolve();
    await held.promise;
    await route.continue();
  });
  return { requested: requested.promise, release: held.resolve };
}

lobbyTest(
  "a pending row download stays disabled after paging away and back",
  async (page) => {
    reports = pagedCategoryProgressAttempts();
    const { requested, release: releaseCategories } =
      await holdCategories(page);
    await recordDownloadNames(page);
    await lobby(page);
    const { size, previous, next } = paginationControls(page);
    await size.selectOption("5");
    const report = page.getByRole("button", {
      name: /^Download report \(\.md\) for Coin Ledger/,
    });
    assert.equal(await report.count(), 1);

    try {
      await report.click();
      await requested;
      assert.equal(await report.isDisabled(), true);
      await next.click();
      assert.equal(await report.count(), 0);
      await previous.click();
      assert.equal(await report.isDisabled(), true);
    } finally {
      releaseCategories();
    }

    await page.waitForFunction(() => window.downloadNames.length === 1);
    assert.equal(await report.isEnabled(), true);
  },
  { acceptDownloads: true },
);

lobbyTest(
  "a batch export refuses an overlapping row download while the category lookup is pending",
  async (page) => {
    reports = pagedCategoryProgressAttempts();
    const { requested, release: releaseCategories } =
      await holdCategories(page);
    await recordDownloadNames(page);
    await lobby(page);
    const { size, previous, next } = paginationControls(page);
    await size.selectOption("5");
    const rows = page.locator("#attempt-history > li");
    assert.equal(await rows.count(), 5);
    // Keep just the two newest comparable reports selected across all pages.
    await page.locator("#attempt-select-all").click();
    await rows.nth(0).getByRole("checkbox").check();
    await rows.nth(1).getByRole("checkbox").check();
    const downloadSelected = page.locator("#attempt-download-selected");
    assert.equal(
      await downloadSelected.textContent(),
      "Download selected (2, all pages)",
    );
    const download = rows.nth(0).getByRole("button", {
      name: /^Download report/,
    });

    try {
      await downloadSelected.click();
      await requested;
      await next.click();
      await previous.click();
      // The batch has claimed this report, but rebuilding its row must not
      // disable its button. The shared pending guard still refuses the click.
      await download.click();
      assert.equal(await download.isEnabled(), true);
    } finally {
      releaseCategories();
    }

    const names = await takeDownloadNames(page, 2);
    assert.equal(names.length, 2);
    assert.equal(new Set(names).size, 2);
  },
  { acceptDownloads: true },
);

lobbyTest(
  "a finishing batch cannot unlock downloads during an account switch",
  async (page) => {
    reports = categoryProgressAttempts();
    const { requested, release: releaseCategories } =
      await holdCategories(page);
    await recordDownloadNames(page);
    await lobby(page);
    const rows = page.locator("#attempt-history > li");
    await rows.nth(2).getByRole("checkbox").uncheck();
    const downloadSelected = page.locator("#attempt-download-selected");
    assert.equal(await downloadSelected.textContent(), "Download selected (2)");

    const releaseAccountHistory = holdHistory();
    try {
      await downloadSelected.click();
      await requested;
      session = { signedIn: true, user: { login: "another-candidate" } };
      reports = categoryProgressAttempts().map(({ id, payload }) => ({
        id,
        payload: { ...payload, problemTitle: `New ${payload.problemTitle}` },
      }));
      const pendingAccountHistory = page.waitForRequest(`${base}/api/reports`);
      await restore(page);
      await pendingAccountHistory;
      assert.equal(await downloadSelected.isDisabled(), true);

      releaseCategories();
      await page.waitForFunction(() => window.downloadNames.length === 2);
      await waitForWords(
        page,
        "#attempt-download-note",
        "allow multiple downloads",
      );
      assert.equal(await downloadSelected.isDisabled(), true);
    } finally {
      releaseCategories();
      releaseAccountHistory();
    }
    await awaitReady(page);
    assert.equal(await downloadSelected.textContent(), "Download selected (3)");
    assert.equal(await downloadSelected.isDisabled(), false);
  },
  { acceptDownloads: true },
);

lobbyTest(
  "a failed batch category lookup is retried by a later row download",
  async (page) => {
    reports = categoryProgressAttempts();
    let categoryRequests = 0;
    let failCategories = true;
    await page.route("**/problem-categories.json", (route) => {
      categoryRequests += 1;
      return failCategories ? route.abort("failed") : route.continue();
    });
    await recordDownloadNames(page);
    await lobby(page);
    const rows = page.locator("#attempt-history > li");
    assert.equal(await rows.count(), 3);
    await rows.nth(2).getByRole("checkbox").click();
    const downloadSelected = page.locator("#attempt-download-selected");
    assert.equal(await downloadSelected.textContent(), "Download selected (2)");

    await downloadSelected.click();
    assert.equal((await takeDownloadNames(page, 2)).length, 2);
    const failedLookupRequests = categoryRequests;
    assert.ok(failedLookupRequests > 0);

    // A null lookup result must stay retryable: the later row download asks
    // again and this time the category comparison reaches the report.
    failCategories = false;
    const downloading = page.waitForEvent("download");
    await rows
      .nth(0)
      .getByRole("button", { name: /^Download report/ })
      .click();
    const chunks = [];
    for await (const chunk of await (await downloading).createReadStream())
      chunks.push(chunk);
    assert.match(
      Buffer.concat(chunks).toString("utf8"),
      /## Category progress · 1D DP/,
    );
    assert.ok(categoryRequests > failedLookupRequests);
  },
  { acceptDownloads: true },
);

/// Loads the lobby and waits until `/api/session` has been applied. The
/// status starts as "Checking account..." in the markup, so only the text the
/// answer writes says the notice has been decided; any non-empty text would
/// pass before the response arrived.
async function lobbyAfterSession(page, status) {
  const answered = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/session",
  );
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await answered;
  await page.waitForFunction(
    (expected) =>
      document.querySelector("#account-status").textContent === expected,
    status,
  );
}

const BILLED_TO_SERVER =
  "Each turn is billed on the whole context it runs in, to the Google AI project of each key used.";

lobbyTest(
  "the billing notice names voice and any camera video for a coding interview with candidate video",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: true,
    };
    await lobbyAfterSession(page, "Signed in as candidate");
    const note = page.locator("#cost-note");
    assert.equal(await note.isVisible(), true);
    assert.equal(
      await note.textContent(),
      `Sends your voice and any camera video to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
    );
    assert.equal(
      await page.getAttribute("#start", "aria-describedby"),
      "cost-note",
    );
  },
);

lobbyTest(
  "the billing notice names voice alone for a coding interview without candidate video",
  async (page) => {
    session = { signedIn: false, candidateVideo: false };
    await lobbyAfterSession(page, "Signed out");
    const note = page.locator("#cost-note");
    assert.equal(await note.isVisible(), true);
    assert.equal(
      await note.textContent(),
      `Sends your voice to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
    );
  },
);

for (const candidateVideo of [true, false]) {
  lobbyTest(
    `the billing notice names board images at a whiteboard (candidate video ${candidateVideo})`,
    async (page) => {
      session = {
        signedIn: true,
        user: { login: "candidate" },
        candidateVideo,
      };
      await lobbyAfterSession(page, "Signed in as candidate");
      const note = page.locator("#cost-note");
      const coding = `Sends ${
        candidateVideo ? "your voice and any camera video" : "your voice"
      } to Gemini Live with the interview text. ${BILLED_TO_SERVER}`;
      assert.equal(await note.textContent(), coding);

      await page.locator('[data-mode="whiteboard"]').click();
      assert.equal(await note.isVisible(), true);
      assert.equal(
        await note.textContent(),
        `Sends your voice and board images to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
      );

      await page.locator('[data-mode="coding"]').click();
      assert.equal(await note.textContent(), coding);
    },
  );
}

// A web-only server answers null, an older one leaves the field out, and a
// failed request leaves the page unable to tell: none of them can say who is
// billed, even though an interview started from any of them may still be.
for (const [name, setup, status] of [
  [
    "is null",
    () => (session = { signedIn: false, candidateVideo: null }),
    "Signed out",
  ],
  [
    "is missing",
    () => (session = { signedIn: true, user: { login: "candidate" } }),
    "Signed in as candidate",
  ],
  ["request fails", () => failing.add("/api/session"), "Signed out"],
]) {
  lobbyTest(
    `the billing notice stays hidden when candidateVideo ${name}`,
    async (page) => {
      setup();
      await lobbyAfterSession(page, status);
      assert.equal(await page.locator("#cost-note").isVisible(), false);
      await page.locator('[data-mode="whiteboard"]').click();
      assert.equal(await page.locator("#cost-note").isVisible(), false);
    },
  );
}

lobbyTest(
  "a failed account refresh takes down the billing notice",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: true,
    };
    await lobbyAfterSession(page, "Signed in as candidate");
    assert.equal(await page.locator("#cost-note").isVisible(), true);

    failing.add("/api/session");
    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/session",
    );
    await restore(page);
    await answered;
    await waitForText(page, "#account-status", "Signed out");
    assert.equal(await page.locator("#cost-note").isVisible(), false);
  },
);

lobbyTest(
  "a failed account check a newer answer superseded leaves the billing notice up",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: true,
    };
    // The stale failure changes nothing on the page when it is handled
    // correctly, so the test waits on the request's own promise, which the
    // lobby's catch is chained to, and then a task, rather than on a delay.
    await page.addInitScript(() => {
      const original = window.fetch;
      window.sessionFetches = [];
      window.fetch = (...args) => {
        const pending = original(...args);
        const path = new URL(String(args[0]), location.href).pathname;
        if (path === "/api/session") window.sessionFetches.push(pending);
        return pending;
      };
    });
    await lobbyAfterSession(page, "Signed in as candidate");

    let releaseStale;
    const stale = new Promise((resolve) => (releaseStale = resolve));
    let calls = 0;
    await page.route("**/api/session", async (route) => {
      calls += 1;
      if (calls > 1) return route.continue();
      await stale;
      return route.abort();
    });
    const held = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/session",
    );
    await restore(page);
    await held;
    await restore(page);
    await awaitReady(page);
    assert.equal(await page.locator("#cost-note").isVisible(), true);

    releaseStale();
    await page.evaluate(() =>
      window.sessionFetches[1]
        .catch(() => {})
        .then(() => new Promise((resolve) => setTimeout(resolve, 0))),
    );
    assert.equal(await page.locator("#cost-note").isVisible(), true);
  },
);

for (const candidateVideo of [true, false]) {
  lobbyTest(
    `the billing notice names the coding drawing while example drawing is on (candidate video ${candidateVideo})`,
    async (page) => {
      session = {
        signedIn: true,
        user: { login: "candidate" },
        candidateVideo,
      };
      await lobbyAfterSession(page, "Signed in as candidate");
      const note = page.locator("#cost-note");
      const voice = candidateVideo
        ? "your voice and any camera video"
        : "your voice";
      const plain = `Sends ${voice} to Gemini Live with the interview text. ${BILLED_TO_SERVER}`;
      const drawing = `Sends ${voice}, and your drawing whenever Jim reads it, to Gemini Live with the interview text. ${BILLED_TO_SERVER}`;
      assert.equal(await note.textContent(), plain);

      await page.locator(".advanced-settings > summary").click();
      await page.locator("#enable-example-drawing").check();
      assert.equal(await note.textContent(), drawing);

      // The whiteboard's own wording wins while the checkbox is disabled, and
      // the drawing comes back with coding because the box stayed checked.
      await page.locator('[data-mode="whiteboard"]').click();
      assert.equal(
        await note.textContent(),
        `Sends your voice and board images to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
      );
      await page.locator('[data-mode="coding"]').click();
      assert.equal(await note.textContent(), drawing);

      await page.locator("#enable-example-drawing").uncheck();
      assert.equal(await note.textContent(), plain);
    },
  );
}

lobbyTest(
  "a restored example drawing setting is named in the billing notice",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: false,
    };
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.interviewSettings",
        JSON.stringify({ exampleDrawing: true }),
      ),
    );
    await lobbyAfterSession(page, "Signed in as candidate");
    assert.equal(await page.isChecked("#enable-example-drawing"), true);
    assert.equal(
      await page.locator("#cost-note").textContent(),
      `Sends your voice, and your drawing whenever Jim reads it, to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
    );
  },
);

// The longest notice (video on, example drawing checked) is the one most likely
// to push Start and the footer off a 1280x800 screen, since the Start column is
// narrow. Measured under the same fonts and long title as the one-screen test
// above, which runs with the notice hidden.
lobbyTest(
  "the longest billing notice keeps the lobby on one 1280x800 screen",
  async (page) => {
    session = {
      signedIn: true,
      user: { login: "candidate" },
      candidateVideo: true,
    };
    await page.addInitScript(() =>
      localStorage.setItem(
        "codetrial.interviewSettings",
        JSON.stringify({ exampleDrawing: true }),
      ),
    );
    await lobbyAfterSession(page, "Signed in as candidate");
    assert.equal(
      await page.locator("#cost-note").textContent(),
      `Sends your voice and any camera video, and your drawing whenever Jim reads it, to Gemini Live with the interview text. ${BILLED_TO_SERVER}`,
    );
    await assertFitsOneScreen(page, {
      note: "#cost-note",
      start: "#start",
      footer: ".site-credits",
    });
  },
  { viewport: { width: 1280, height: 800 } },
);

lobbyTest(
  "a pass offers its sequel beside the selection, and taking it selects the sequel",
  async (page) => {
    const [passed, sequel] = [
      "two-sum",
      "two-sum-ii-input-array-is-sorted",
    ].map(pageOf);
    reports = [hired(passed, { createdAt: 50 })];
    // A fixed draw, so the selection the offer sits beside is never the sequel.
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    const offer = page.locator("#sequel-suggestion");
    const selected = () =>
      page.$eval(
        '[data-problem][aria-pressed="true"]',
        (card) => card.dataset.problem,
      );
    assert.equal(await offer.isVisible(), true);
    assert.equal(
      await page.textContent("#sequel-suggestion-text"),
      "You passed Chargeback Pair Match. Next in this series: Gift Card Bundle Pair (Medium).",
    );
    const before = await selected();
    assert.notEqual(before, sequel, "the offer selects nothing on its own");

    await page.click("#sequel-suggestion-pick");
    assert.equal(await selected(), sequel);
    assert.equal(
      await page.textContent("#recommendation"),
      "Selected problem: Gift Card Bundle Pair (Medium).",
    );
    assert.equal(await offer.isVisible(), false);
  },
);

lobbyTest("a fail offers no sequel", async (page) => {
  reports = [missed(pageOf("two-sum"), { createdAt: 50 })];
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
  await awaitReady(page);
  assert.equal(await page.locator("#sequel-suggestion").isVisible(), false);
});

lobbyTest(
  "taking the sequel offer from the keyboard leaves focus on a visible control",
  async (page) => {
    reports = [hired(pageOf("two-sum"), { createdAt: 50 })];
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);

    await page.focus("#sequel-suggestion-pick");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#sequel-suggestion").isVisible(), false);
    // The offer hid its own button; the next Tab must not restart at the top.
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "random-problem",
    );
  },
);

lobbyTest(
  "the sequel offer is disabled while an account refresh is pending",
  async (page) => {
    await page.addInitScript(queueHistory);
    const passed = [hired(pageOf("two-sum"), { createdAt: 50 })];
    const answer = (index) =>
      page.evaluate(
        async ([index, reports]) => {
          window.pendingHistory[index](reports);
          await new Promise(requestAnimationFrame);
        },
        [index, passed],
      );
    await page.goto(`${base}/`);
    await page.waitForFunction(() => window.pendingHistory.length === 1);
    await answer(0);
    await page.waitForFunction(
      () => !document.querySelector("#sequel-suggestion").hidden,
    );
    assert.equal(await page.isDisabled("#sequel-suggestion-pick"), false);

    await restore(page);
    await page.waitForFunction(() => window.pendingHistory.length === 2);
    assert.equal(await page.isDisabled("#sequel-suggestion-pick"), true);
    await answer(1);
    assert.equal(await page.isDisabled("#sequel-suggestion-pick"), false);
  },
);

lobbyTest(
  "the sibling offer is disabled while an account refresh is pending",
  async (page) => {
    await page.addInitScript(queueHistory);
    const focused = [focusedAttempt(pageOf("two-sum"))];
    const answer = (index) =>
      page.evaluate(
        async ([index, reports]) => {
          window.pendingHistory[index](reports);
          await new Promise(requestAnimationFrame);
        },
        [index, focused],
      );
    await page.goto(`${base}/`);
    await page.waitForFunction(() => window.pendingHistory.length === 1);
    await answer(0);
    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: "Practice this: Build a test table" })
      .click();
    await page.waitForFunction(
      () => !document.querySelector("#sibling-suggestion").hidden,
    );
    assert.equal(await page.isDisabled("#sibling-suggestion-pick"), false);

    await restore(page);
    await page.waitForFunction(() => window.pendingHistory.length === 2);
    assert.equal(await page.isVisible("#sibling-suggestion"), true);
    assert.equal(await page.isDisabled("#sibling-suggestion-pick"), true);
    await answer(1);
    assert.equal(await page.isDisabled("#sibling-suggestion-pick"), false);
  },
);

lobbyTest(
  "taking a Hard sequel shows its card while only Medium is checked",
  async (page) => {
    const [passed, sequel] = [
      "container-with-most-water",
      "trapping-rain-water",
    ].map(pageOf);
    reports = [hired(passed, { createdAt: 50 })];
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);
    const checked = () =>
      page.$$eval("input[name=difficulty]:checked", (boxes) =>
        boxes.map((box) => box.value),
      );
    const levels = await checked();
    assert.ok(!levels.includes("Hard"), `Hard is not checked: ${levels}`);
    // The level filter hides the sequel until the offer is taken.
    assert.equal((await cardInfo(page, sequel)).hidden, true);

    await page.click("#sequel-suggestion-pick");
    assert.equal((await cardInfo(page, sequel)).hidden, false);
    assert.equal(
      await page.getAttribute(`[data-problem="${sequel}"]`, "aria-pressed"),
      "true",
    );
    assert.deepEqual(
      await checked(),
      levels,
      "taking the offer checks no level",
    );
  },
);

lobbyTest(
  "Strict Interview hides the sequel offer with the other pickers",
  async (page) => {
    reports = [hired(pageOf("two-sum"), { createdAt: 50 })];
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await awaitReady(page);
    const offer = page.locator("#sequel-suggestion");
    assert.equal(await offer.isVisible(), true);

    // Strict assigns the problem, so nothing may offer one to choose.
    await page.selectOption("#selection-mode", "strict");
    assert.equal(await offer.isVisible(), false);
    assert.equal(
      await page.locator("#sequel-suggestion-pick").isVisible(),
      false,
    );

    await page.selectOption("#selection-mode", "practice");
    assert.equal(await offer.isVisible(), true);
  },
);

lobbyTest(
  "Practice this on a past report offers that problem's sibling, and taking it selects the sibling",
  async (page) => {
    const [reported, sibling] = ["two-sum", "contains-duplicate-ii"].map(
      pageOf,
    );
    reports = [focusedAttempt(reported)];
    // A fixed draw, so the selection the offer sits beside is never the sibling.
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await lobby(page);
    await awaitReady(page);

    const offer = page.locator("#sibling-suggestion");
    const selected = () =>
      page.$eval(
        '[data-problem][aria-pressed="true"]',
        (card) => card.dataset.problem,
      );
    // The carry-forward focus was chosen by no one report, so it offers none.
    assert.equal(await offer.isVisible(), false);
    const before = await selected();
    assert.notEqual(before, sibling);

    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: "Practice this: Build a test table" })
      .click();
    assert.equal(await offer.isVisible(), true);
    assert.equal(
      await page.textContent("#sibling-suggestion-text"),
      "Try your practice focus on a new problem: Recent Card Repeat Alert (Easy).",
    );
    assert.equal(
      await selected(),
      before,
      "the offer selects nothing until it is pressed",
    );

    await page.click("#sibling-suggestion-pick");
    assert.equal(await selected(), sibling);
    assert.equal(
      await page.textContent("#recommendation"),
      "Selected problem: Recent Card Repeat Alert (Easy).",
    );
    assert.equal(await offer.isVisible(), false);
    // The offer hid its own button; focus stays on a visible control.
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "random-problem",
    );
  },
);

lobbyTest(
  "the sequel and sibling offers shown together name the problem each selects",
  async (page) => {
    // A pass on two-sum, which has both a sequel and a sibling.
    const passed = focusedAttempt(pageOf("two-sum"));
    passed.payload.report.decision = "HIRE";
    reports = [passed];
    await lobby(page);
    await awaitReady(page);

    const history = page.locator("#attempt-history");
    await history.getByRole("button", { name: "Open report" }).first().click();
    await history
      .getByRole("button", { name: "Practice this: Build a test table" })
      .click();
    assert.equal(await page.locator("#sequel-suggestion").isVisible(), true);
    assert.equal(await page.locator("#sibling-suggestion").isVisible(), true);
    // The visible words stay "Practice it"; the accessible names differ.
    for (const id of ["#sequel-suggestion-pick", "#sibling-suggestion-pick"])
      assert.equal(await page.innerText(id), "Practice it");
    // Each button by its own id, so a swap of the two names fails.
    assert.equal(
      await page.getAttribute("#sequel-suggestion-pick", "aria-label"),
      "Practice it: Gift Card Bundle Pair",
    );
    assert.equal(
      await page.getAttribute("#sibling-suggestion-pick", "aria-label"),
      "Practice it: Recent Card Repeat Alert",
    );

    // Taking the sibling hides its offer, and its name goes with it.
    await page.click("#sibling-suggestion-pick");
    assert.equal(
      await page.getAttribute("#sibling-suggestion-pick", "aria-label"),
      null,
    );
  },
);

lobbyTest(
  "a focus chosen on the report page offers its sibling once it reaches the lobby",
  async (page) => {
    await lobby(page);
    await page.evaluate((problemId) => {
      sessionStorage.setItem(
        "codetrial.selectedPracticeFocus",
        JSON.stringify({
          phase: "Test",
          weakness: "Test boundaries",
          drill: "Build a test table",
          successCriterion: "Predict each output",
          problemId,
        }),
      );
    }, pageOf("valid-anagram"));
    await lobby(page);
    await awaitReady(page);
    assert.equal(
      await page.textContent("#sibling-suggestion-text"),
      "Try your practice focus on a new problem: Marquee Letter Tiles (Easy).",
    );

    // Strict assigns the problem, so nothing may offer one to choose.
    await page.selectOption("#selection-mode", "strict");
    assert.equal(await page.locator("#sibling-suggestion").isVisible(), false);
    await page.selectOption("#selection-mode", "practice");
    assert.equal(await page.locator("#sibling-suggestion").isVisible(), true);
  },
);

lobbyTest("a sibling already passed is not offered", async (page) => {
  reports = [
    focusedAttempt(pageOf("two-sum")),
    hired(pageOf("contains-duplicate-ii"), { createdAt: 50 }),
  ];
  await lobby(page);
  await awaitReady(page);
  // The newest row is the report that carries the plan.
  const history = page.locator("#attempt-history");
  await history.getByRole("button", { name: "Open report" }).first().click();
  await history
    .getByRole("button", { name: "Practice this: Build a test table" })
    .click();
  assert.match(
    await page.textContent("#practice-focus"),
    /^Selected practice focus/,
  );
  assert.equal(await page.locator("#sibling-suggestion").isVisible(), false);
});

lobbyTest(
  "the lobby offers change keys only when its server can save them",
  async (page) => {
    await lobby(page);
    assert.equal(await page.locator("#change-keys").isVisible(), false);

    await page.route("**/runtime-config.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "globalThis.CODETRIAL_SETUP_ENABLED = true;\n",
      }),
    );
    await lobby(page);
    const link = page.locator("#change-keys");
    assert.equal(await link.isVisible(), true);
    assert.equal(await link.getAttribute("href"), "/setup");
  },
);

lobbyTest(
  "the peer practice link shows only for a signed-in, verified member on a server that enables it",
  async (page) => {
    const user = { login: "candidate" };
    const cases = [
      [{ peerEnabled: true, identityVerified: true }, true],
      [{ peerEnabled: false, identityVerified: true }, false],
      [{ identityVerified: true }, false],
      [{ peerEnabled: true, identityVerified: false }, false],
      [{ peerEnabled: true }, false],
      [{ signedIn: false, peerEnabled: true, identityVerified: true }, false],
    ];
    for (const [extra, shown] of cases) {
      session = { signedIn: true, user, ...extra };
      await lobby(page);
      await reaches(page, () =>
        document.querySelector("#account-status").textContent.trim(),
      );
      assert.equal(
        await page.locator("#peer-practice").isVisible(),
        shown,
        JSON.stringify(extra),
      );
    }
  },
);

async function mockRecordingConfig(page, flag) {
  await page.route("**/runtime-config.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `globalThis.CODETRIAL_RECORDING_ENABLED = ${JSON.stringify(flag)};
`,
    }),
  );
}

async function mockEmptyRecordings(page) {
  let reads = 0;
  await page.route(
    (url) => url.pathname === "/api/recordings",
    (route) => {
      reads++;
      return route.fulfill({ json: { recordings: [], nextCursor: null } });
    },
  );
  return () => reads;
}

lobbyTest(
  "recording history opens while saved reports are still loading",
  async (page) => {
    session.recordingAvailable = true;
    reports = pagedEntries("recorded", 1);
    await mockEmptyRecordings(page);
    const progress = page.locator("#history-header");
    const link = progress.getByRole("link", { name: "Your recordings" });
    const deleteReports = page.locator("#delete-reports");
    const release = holdHistory();
    try {
      const requested = page.waitForRequest(`${base}/api/reports`);
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      await requested;
      assert.equal(
        await link.isVisible(),
        true,
        "recordings should be reachable before reports finish loading",
      );
      assert.equal(await deleteReports.isHidden(), true);

      await link.click();
      await page.waitForURL(`${base}/replay.html`);
      await page.getByText("No recordings yet.", { exact: true }).waitFor();

      const requestedAgain = page.waitForRequest(`${base}/api/reports`);
      await page.getByRole("link", { name: "Back to lobby" }).click();
      await requestedAgain;
    } finally {
      release();
    }

    await page.locator("#attempt-history > li").first().waitFor();
    assert.equal(await link.isVisible(), true);
    assert.equal(await deleteReports.isVisible(), true);

    failing.add("/api/reports");
    await lobby(page);
    await awaitReady(page);
    assert.equal(
      await page.locator("#progress-summary").textContent(),
      "Could not load saved account progress.",
    );
    assert.equal(await link.isVisible(), true);
    assert.equal(await deleteReports.isVisible(), true);
  },
);

lobbyTest(
  "recording history is keyboard reachable even with no recordings",
  async (page) => {
    session.recordingAvailable = true;
    const recordingReads = await mockEmptyRecordings(page);

    await lobby(page);
    assert.equal(
      recordingReads(),
      0,
      "the lobby must not read recording history",
    );
    const progress = page.locator("#history-header");
    const link = progress.getByRole("link", { name: "Your recordings" });
    assert.ok(
      await link.isVisible(),
      "recordings should be next to Interview progress",
    );
    assert.equal(
      await progress
        .getByRole("heading", { name: "Interview progress" })
        .isVisible(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Delete saved reports" })
        .isVisible(),
      false,
    );
    // The collapsed settings summary is the last control before progress.
    await page.locator(".advanced-settings > summary").focus();
    await page.keyboard.press("Tab");
    assert.equal(await isFocused(link), true);
    await page.keyboard.press("Enter");

    await page.waitForURL(`${base}/replay.html`);
    await page.getByRole("heading", { name: "Your recordings" }).waitFor();
    await page.getByText("No recordings yet.", { exact: true }).waitFor();
    assert.equal(recordingReads(), 1);

    reports = pagedEntries("recorded", 11);
    await page.getByRole("link", { name: "Back to lobby" }).click();
    await page.waitForURL(`${base}/index.html`);
    await page.locator("#attempt-history > li").first().waitFor();
    const controls = paginationControls(page);
    const firstPageCount = await page.locator("#attempt-history > li").count();
    assert.ok(firstPageCount < reports.length);
    await controls.next.click();
    await waitForWords(page, "#attempt-page-status", "Page 2");
    await link.click();
    await page.waitForURL(`${base}/replay.html`);
    await page.getByText("No recordings yet.", { exact: true }).waitFor();
    assert.equal(recordingReads(), 2);
  },
);

lobbyTest(
  "recording history and report deletion fit and follow tab order at 320px",
  async (page) => {
    session.recordingAvailable = true;
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    await awaitReady(page);

    const progress = page.locator("#history-header");
    const link = progress.getByRole("link", { name: "Your recordings" });
    const deleteReports = progress.getByRole("button", {
      name: "Delete saved reports",
    });
    assert.equal(await link.isVisible(), true);
    assert.equal(await deleteReports.isVisible(), true);

    await progress.scrollIntoViewIfNeeded();
    const { width, height } = page.viewportSize();
    const boxes = [];
    for (const control of [link, deleteReports]) {
      const box = await control.boundingBox();
      boxes.push(box);
      assert.ok(
        await control.evaluate(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
        "action text fits",
      );
      assert.ok(
        box &&
          box.x >= 0 &&
          box.x + box.width <= width &&
          box.y >= 0 &&
          box.y + box.height <= height,
        `${(await control.textContent()).trim()} should fit in the viewport`,
      );
    }
    const [first, last] = boxes;
    assert.ok(
      first.x + first.width <= last.x || first.y + first.height <= last.y,
      "wrapped actions do not overlap",
    );
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
      "the lobby should not scroll horizontally",
    );

    await page.locator(".advanced-settings > summary").focus();
    await page.keyboard.press("Tab");
    assert.equal(await isFocused(link), true);
    await page.keyboard.press("Tab");
    assert.equal(await isFocused(deleteReports), true);
  },
  { viewport: { width: 320, height: 800 } },
);

lobbyTest(
  "desktop history actions stay together at the right edge",
  async (page) => {
    const header = page.locator("#history-header");
    const link = header.locator("#recording-history");
    const remove = header.locator("#delete-reports");
    for (const [available, hasReports] of [
      [true, true],
      [true, false],
      [false, true],
    ]) {
      session.recordingAvailable = available;
      reports = hasReports ? [savedAttempt(EASY[0])] : [];
      await lobby(page);
      assert.equal(await link.isVisible(), available);
      assert.equal(await remove.isVisible(), hasReports);
      const row = await header.boundingBox();
      const last = await (hasReports ? remove : link).boundingBox();
      assert.ok(
        Math.abs(last.x + last.width - row.x - row.width) <= 1,
        "last action aligns with the right edge",
      );
      if (available && hasReports) {
        const first = await link.boundingBox();
        const gap = await header.evaluate((node) =>
          parseFloat(getComputedStyle(node).columnGap),
        );
        assert.ok(
          first.y < last.y + last.height && last.y < first.y + first.height,
          "both actions share a row",
        );
        assert.ok(
          Math.abs(last.x - first.x - first.width - gap) <= 1,
          "only the flex gap separates the actions",
        );
      }
    }
  },
  { viewport: { width: 1365, height: 900 } },
);

lobbyTest(
  "replay can return to the lobby by click or keyboard after a direct visit",
  async (page) => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      recordingId: `recording-${20 - index}`,
      createdAt: 1770000020 - index,
      state: "ready",
    }));
    const cursor = "1770000001.recording-1";
    const older = {
      recordingId: "recording-0",
      createdAt: 1770000000,
      state: "ready",
    };
    const cursors = [];
    await page.route("**/api/recordings**", (route) => {
      const before = new URL(route.request().url()).searchParams.get("before");
      cursors.push(before);
      return route.fulfill({
        json:
          before === cursor
            ? { recordings: [older], nextCursor: null }
            : { recordings: firstPage, nextCursor: cursor },
      });
    });

    await page.goto(`${base}/replay.html`);
    const back = page.getByRole("link", { name: "Back to lobby" });
    const rows = page.locator("#replay-list").getByRole("button");
    const more = page.getByRole("button", { name: "Older" });
    await back.waitFor();
    assert.equal(await back.getAttribute("href"), "/index.html");
    await more.waitFor();
    assert.equal(await rows.count(), 20);
    await more.click();
    await rows.nth(20).waitFor();
    assert.equal(await rows.count(), 21);
    assert.equal(
      await rows.first().getAttribute("data-recording"),
      "recording-20",
    );
    assert.equal(
      await rows.last().getAttribute("data-recording"),
      "recording-0",
    );
    assert.deepEqual(cursors, [null, cursor]);
    assert.equal(await more.isHidden(), true);
    await back.click();
    await page.waitForURL(`${base}/index.html`);
    await page.locator("main.lobby").waitFor();

    await page.goto(`${base}/replay.html`);
    await back.waitFor();
    await page.keyboard.press("Tab");
    assert.equal(await isFocused(back), true);
    await page.keyboard.press("Enter");
    await page.waitForURL(`${base}/index.html`);
    await page.locator("main.lobby").waitFor();
  },
);

lobbyTest(
  "recording history requires session availability even when deployment recording is enabled",
  async (page) => {
    const link = page.locator("#recording-history");
    await mockRecordingConfig(page, true);
    await lobby(page);
    assert.equal(await link.isHidden(), true, "the field is absent");
    session.recordingAvailable = false;
    await lobby(page);
    assert.equal(await link.isHidden(), true, "the service is unavailable");
    session.recordingAvailable = "false";
    await lobby(page);
    assert.equal(
      await link.isHidden(),
      true,
      "a string cannot enable the link",
    );

    session = { signedIn: false, recordingAvailable: true };
    await page.route("**/api/login", (route) => {
      session = {
        signedIn: true,
        user: { login: "candidate" },
        recordingAvailable: true,
      };
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/logout", (route) => {
      assert.equal(route.request().method(), "POST");
      session = { signedIn: false };
      return route.fulfill({ status: 204 });
    });
    await lobby(page);
    assert.equal(await link.isHidden(), true);

    await page
      .getByRole("textbox", { name: "GitHub username" })
      .fill("candidate");
    await page.getByRole("button", { name: "Use GitHub" }).click();
    await link.waitFor({ state: "visible" });

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Use GitHub" }).waitFor();
    assert.equal(await link.isHidden(), true);
    assert.equal(await page.locator("#history-header").isHidden(), true);
  },
);

for (const outcome of ["success", "failure"]) {
  lobbyTest(
    `recording history follows lobby recovery after sign-out ${outcome}`,
    async (page) => {
      session.recordingAvailable = true;
      reports = pagedEntries("recorded", 1);
      await lobby(page);
      const controls = [
        "#logout",
        "#start",
        "#delete-reports",
        "[data-delete-report]",
      ].map((selector) => page.locator(selector));
      for (const control of controls) {
        assert.equal(await control.isVisible(), true);
        assert.equal(await control.isEnabled(), true);
      }
      const writes = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/api/") && request.method() !== "GET")
          writes.push([request.method(), path]);
      });

      let releaseLogout;
      const logoutHeld = new Promise((resolve) => (releaseLogout = resolve));
      let releaseSession;
      const sessionHeld = new Promise((resolve) => (releaseSession = resolve));
      await page.route("**/api/logout", async (route) => {
        await logoutHeld;
        if (outcome === "failure") return route.abort();
        session = { signedIn: false };
        return route.fulfill({ json: { ok: true } });
      });

      const link = page.locator("#recording-history");
      const sessionHeading = page.locator("#session-heading");
      try {
        const requested = page.waitForRequest("**/api/logout");
        await link.focus();
        // Keep focus on the link until the sign-out handler disables it.
        await page.locator("#logout").evaluate((button) => button.click());
        assert.equal((await requested).method(), "POST");
        assert.equal(await link.getAttribute("inert"), "");
        for (const control of controls)
          assert.equal(
            await control.isDisabled(),
            true,
            await control.textContent(),
          );
        await page.locator("#logout").dispatchEvent("click");
        assert.equal(await isFocused(sessionHeading), true);

        await assertRecordingClickStaysInLobby(page, link);
        await page.locator(".advanced-settings > summary").focus();
        await page.keyboard.press("Tab");
        assert.equal(await isFocused(page.locator("#progress-problem")), true);

        // A restore must wait for the in-flight sign-out to settle.
        if (outcome === "success") session = { signedIn: false };
        await restore(page);
        assert.equal(await link.isVisible(), true);
        assert.equal(await link.getAttribute("inert"), "");
        assert.equal(await page.locator("#delete-reports").isVisible(), true);
        if (outcome === "success") {
          assert.equal(await page.locator("#login-link").isHidden(), true);
          assert.equal(
            await page.locator("#account-status").textContent(),
            "Signing out...",
          );
          holdSession = sessionHeld;
          const reloaded = page.waitForEvent("domcontentloaded");
          releaseLogout();
          await reloaded;
          assert.equal(await link.isHidden(), true);
        } else {
          await link.waitFor();
          assert.equal(await link.getAttribute("inert"), "");
          releaseLogout();
          await waitForWords(
            page,
            "#account-status",
            "Could not confirm sign-out",
          );
        }
      } finally {
        releaseLogout();
        releaseSession();
      }

      assert.deepEqual(writes, [["POST", "/api/logout"]]);
      if (outcome === "success") {
        const login = page.getByRole("button", { name: "Use GitHub" });
        await login.waitFor();
        assert.equal(await login.isEnabled(), true);
        assert.equal(await link.isHidden(), true);
      } else {
        assert.equal(await controls[0].isEnabled(), true);
        for (const control of controls.slice(1))
          assert.equal(await control.isDisabled(), true);
        await link.waitFor();
        assert.equal(await link.getAttribute("inert"), null);
        await page.getByRole("link", { name: "Your recordings" }).click();
        await page.waitForURL(`${base}/replay.html`);
      }
    },
  );
}

for (const outcome of ["signed out", "failed"]) {
  lobbyTest(
    `restoring the lobby moves focus when the peer practice link is hidden (${outcome})`,
    async (page) => {
      Object.assign(session, { peerEnabled: true, identityVerified: true });
      await lobby(page);
      await awaitReady(page);
      const peer = page.locator("#peer-practice");
      await peer.focus();
      assert.equal(await isFocused(peer), true);

      if (outcome === "failed") failing.add("/api/session");
      else session = { signedIn: false };
      await restore(page);
      await peer.waitFor({ state: "hidden" });
      assert.equal(await isFocused(page.locator("#session-heading")), true);
    },
  );
}

lobbyTest(
  "restoring the lobby keeps recording history focused while it remains available",
  async (page) => {
    session.recordingAvailable = true;
    reports = [savedAttempt(EASY[0])];
    await lobby(page);
    const link = page.getByRole("link", { name: "Your recordings" });
    const sessionHeading = page.getByRole("heading", {
      name: "Set up your session",
    });
    await link.focus();
    assert.equal(await isFocused(link), true);

    const scrollPosition = () => page.evaluate(() => window.scrollY);
    const beforeRestore = await scrollPosition();
    assert.ok(
      beforeRestore > 0,
      "the focused recording link is below the fold",
    );

    const header = page.locator("#history-header");
    await checkPendingSessionRestore(page, async () => {
      assert.equal(await isFocused(link), true);
      assert.equal(await scrollPosition(), beforeRestore);
      assert.equal(await header.isVisible(), true);
    });
    await awaitReady(page);
    assert.equal(await isFocused(link), true);
    assert.equal(await scrollPosition(), beforeRestore);

    session.recordingAvailable = false;
    await restore(page);
    await awaitReady(page);
    assert.equal(await isFocused(sessionHeading), true);
    assert.equal(await link.isHidden(), true);
    assert.equal(await header.isVisible(), true);
    assert.equal(await header.locator("#delete-reports").isVisible(), true);
  },
);

lobbyTest(
  "successful session rechecks update recording history for the same account",
  async (page) => {
    const login = session.user.login;
    const link = page.locator("#recording-history");

    for (const [index, available] of [true, false, true].entries()) {
      session.recordingAvailable = available;
      const [response] = await Promise.all([
        page.waitForResponse(`${base}/api/session`),
        index === 0 ? lobby(page) : restore(page),
      ]);
      assert.equal(response.status(), 200);
      const { signedIn, user, recordingAvailable } = await response.json();
      assert.equal(signedIn, true);
      assert.equal(user.login, login);
      assert.equal(recordingAvailable, available);
      await awaitReady(page);
      assert.equal(await link.isVisible(), available);
    }
  },
);

lobbyTest(
  "stale session replies cannot show recording history after a failed recheck",
  async (page) => {
    session.recordingAvailable = true;
    await lobby(page);
    const link = page.locator("#recording-history");
    assert.equal(await link.isVisible(), true);

    const visibility = await page.evaluate(async () => {
      const original = window.fetch;
      const pending = [];
      window.fetch = (path, ...options) =>
        path === "/api/session"
          ? new Promise((resolve) => pending.push(resolve))
          : original(path, ...options);
      const recheck = () =>
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
      const hidden = () => document.querySelector("#recording-history").hidden;

      try {
        recheck();
        const whileChecking = hidden();
        recheck();
        pending[1]({ ok: false, status: 500 });
        // Let the fetch wrapper and loadAccount settle before the older answer.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const afterFailure = hidden();
        pending[0]({
          ok: true,
          json: async () => ({
            signedIn: true,
            user: { login: "stale" },
            recordingAvailable: true,
          }),
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return [whileChecking, afterFailure, hidden()];
      } finally {
        window.fetch = original;
      }
    });
    assert.deepEqual(visibility, [false, true, true]);
    assert.equal(await link.isHidden(), true);
    assert.equal(await page.locator("#history-header").isHidden(), true);
  },
);

function seedSavedAttempts(page, count, storage = "account") {
  const entries = pagedEntries("saved", count);
  return seedHistory(page, storage, entries);
}

for (const width of [320, 375]) {
  for (const colorScheme of ["light", "dark"]) {
    lobbyTest(
      `Past attempts supports keyboard navigation at ${width}px in ${colorScheme}`,
      async (page) => {
        await seedSavedAttempts(page, 2);
        await lobby(page);
        const link = page.getByRole("link", { name: "Past attempts" });
        const heading = page.getByRole("heading", { name: "Past attempts" });
        const hasFocusRing = (control) =>
          control.evaluate((node) => {
            const { outlineStyle, outlineWidth } = getComputedStyle(node);
            return (
              node.matches(":focus-visible") &&
              outlineStyle !== "none" &&
              parseFloat(outlineWidth) > 0
            );
          });
        await link.waitFor();
        await page.keyboard.press("Tab");
        const target = await link.boundingBox();
        assert.ok(target.width >= 24 && target.height >= 44);
        assert.ok(await hasFocusRing(link));
        await page.keyboard.press("Enter");
        await page.waitForURL(`${base}/#attempt-history-title`);
        assert.ok(await hasFocusRing(heading));
        await waitInViewport(page, "#attempt-history-title");
        const actions = page.locator("#attempt-history > li").first();
        await actions.getByRole("button", { name: "Open report" }).click();
        const collapse = actions.getByRole("button", {
          name: "Collapse report",
        });
        assert.ok(await collapse.isVisible());
        for (const name of [/Download report/, "Try again", /Delete the/]) {
          assert.ok(await actions.getByRole("button", { name }).isEnabled());
        }
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      },
      { viewport: { width, height: 736 }, colorScheme },
    );
  }
}

lobbyTest(
  "an empty attempt fragment does not save a history position",
  async (page) => {
    await seedSavedAttempts(page, 11);
    await page.goto(`${base}/#attempt=`);
    const { status } = paginationControls(page);
    await status.getByText("Page 1 of 2").waitFor();
    const saved = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      return window.history.state?.attemptScroll;
    });
    assert.equal(saved, undefined);
  },
);

lobbyTest(
  "same-document history navigation updates the device note without changing pages",
  async (page) => {
    await seedSavedAttempts(page, 11);
    await page.addInitScript(
      (saved) => {
        localStorage.setItem("codetrial_review_history", JSON.stringify(saved));
      },
      pagedEntries("device", 1, () => ({ reportRevision: 2 })),
    );
    const linkedReport = `${base}/#attempt=device-0&revision=2`;
    await page.goto(linkedReport);
    const note = page.locator("#device-report-note");
    await note.waitFor();
    assert.equal(await isFocused(note), true);
    const { next, status } = paginationControls(page);
    await next.click();
    assert.equal(await status.textContent(), "Page 2 of 2");

    const titleLink = `${base}/#attempt-history-title`;
    await page.getByRole("link", { name: "Past attempts" }).click();
    await page.waitForURL(titleLink);
    await note.waitFor({ state: "hidden", timeout: 3000 });
    assert.equal(await isFocused(page.locator("#attempt-history-title")), true);
    assert.equal(await status.textContent(), "Page 2 of 2");

    await page.goBack();
    await page.waitForURL(linkedReport);
    await note.waitFor({ timeout: 3000 });
    assert.equal(await isFocused(note), false);
    assert.equal(await status.textContent(), "Page 2 of 2");
    await page.goForward();
    await page.waitForURL(titleLink);
    await note.waitFor({ state: "hidden", timeout: 3000 });
    await page.goBack();
    await note.waitFor({ timeout: 3000 });

    await page.evaluate(() => {
      location.hash = "attempt=device-0&revision=3";
    });
    await note.waitFor({ state: "hidden", timeout: 3000 });
    assert.equal(await status.textContent(), "Page 2 of 2");

    failing.add("/api/reports");
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page
      .getByText("Could not load saved account progress.", { exact: true })
      .waitFor();
    await page.evaluate(() => {
      window.addEventListener(
        "hashchange",
        () =>
          (document.documentElement.dataset.historyFragmentChanged = "true"),
        { once: true },
      );
    });
    await page.goBack();
    await page.waitForURL(linkedReport);
    await page.waitForFunction(
      () => document.documentElement.dataset.historyFragmentChanged === "true",
      undefined,
      { timeout: 3000 },
    );
    assert.ok(await note.isHidden());
  },
);

lobbyTest(
  "Past attempts waits for history on reload and uses native Back",
  async (page) => {
    await seedSavedAttempts(page, 2);
    await lobby(page);
    await page.getByRole("link", { name: "Past attempts" }).click();
    const heading = page.locator("#attempt-history-title");
    await page.waitForURL(`${base}/#attempt-history-title`);
    await page.goBack();
    await page.waitForURL(`${base}/`);
    await page.waitForFunction(() => scrollY === 0);
    await page.goForward();
    await page.evaluate(() => scrollTo(0, 200));
    const release = holdHistory();
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      assert.equal(await heading.isVisible(), false);
      release();
      await heading.waitFor();
      assert.equal(await isFocused(heading), true);
      await waitInViewport(page, "#attempt-history-title");
    } finally {
      release();
    }
  },
);

for (const [width, height] of [
  [320, 568],
  [375, 667],
  [414, 896],
  [1053, 600],
]) {
  for (const [fragment, target] of [
    ["attempt-history-title", "#attempt-history-title"],
    [
      "attempt=saved-0",
      "#attempt-history > li:first-child > button:first-of-type",
    ],
  ]) {
    lobbyTest(
      `Reload reaches #${fragment} at ${width}x${height}`,
      async (page) => {
        await seedSavedAttempts(page, 11);
        const destination = page.locator(target);
        await page.goto(`${base}/#${fragment}`);
        await destination.waitFor();
        assert.equal(await isFocused(destination), true);
        await waitInViewport(page, target);

        await page.addInitScript(() => {
          window.addEventListener(
            "scroll",
            () => {
              document.documentElement.dataset.reloadScrolled = "true";
            },
            { once: true },
          );
        });
        const release = holdHistory();
        try {
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForFunction(
            () => document.documentElement.dataset.reloadScrolled === "true",
          );
          assert.equal(await destination.isVisible(), false);
          release();
          await destination.waitFor();
          assert.equal(await isFocused(destination), true);
          await waitInViewport(page, target);
        } finally {
          release();
        }
      },
      { viewport: { width, height } },
    );
  }
}

lobbyTest(
  "delayed history still reaches #attempt-history-title after a nested list scrolls",
  async (page) => {
    await seedSavedAttempts(page, 11);
    const target = "#attempt-history-title";
    const release = holdHistory();
    try {
      await page.goto(`${base}/#attempt-history-title`);
      await page.evaluate(
        () =>
          new Promise((scrolled) => {
            const list = document.createElement("div");
            list.style.cssText = "height: 40px; overflow: auto";
            list.innerHTML = '<div style="height: 400px"></div>';
            document.body.prepend(list);
            list.addEventListener("scroll", () => scrolled(), { once: true });
            list.scrollTop = 120;
          }),
      );
      assert.equal(await page.evaluate(() => scrollY), 0);
      release();
      const destination = page.locator(target);
      await destination.waitFor();
      assert.equal(await isFocused(destination), true);
      await waitInViewport(page, target);
    } finally {
      release();
    }
  },
  { viewport: { width: 1053, height: 600 } },
);

lobbyTest(
  "delayed history keeps the page where a scroll with no input left it",
  async (page) => {
    await seedSavedAttempts(page, 11);
    const release = holdHistory();
    try {
      await page.goto(`${base}/#attempt-history-title`);
      await page.evaluate(
        () =>
          new Promise((scrolled) => {
            window.addEventListener("scroll", () => scrolled(), { once: true });
            scrollTo(0, 120);
          }),
      );
      release();
      await page.locator("#attempt-history-title").waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement === document.body),
        true,
      );
      assert.ok(await page.evaluate(() => scrollY > 0));
    } finally {
      release();
    }
  },
  { viewport: { width: 1053, height: 600 } },
);

async function scrollLobby(page) {
  await page.mouse.move(64, 150);
  await page.mouse.wheel(0, 48);
  await page.waitForFunction(() => scrollY > 0);
}

for (const [fragment, count, expectedPage] of [
  ["attempt-history-title", 1, "Page 1 of 1"],
  ["attempt=saved-0", 11, "Page 2 of 2"],
]) {
  for (const [activity, interact, focus = "body"] of [
    [
      "focusing Selection",
      (page) => page.locator("#selection-mode").focus(),
      "selection-mode",
    ],
    ["scrolling", scrollLobby],
    [
      "scrolling away and back",
      async (page) => {
        await scrollLobby(page);
        await page.mouse.wheel(0, -96);
        await page.waitForFunction(() => scrollY === 0);
      },
    ],
    ["clicking text", (page) => page.locator("#challenge-heading").click()],
    ["pressing a key", (page) => page.keyboard.press("Escape")],
  ]) {
    lobbyTest(
      `delayed history keeps focus and viewport after ${activity} on #${fragment}`,
      async (page) => {
        await seedSavedAttempts(page, count);
        const release = holdHistory();
        try {
          await page.goto(`${base}/#${fragment}`);
          assert.ok(await page.locator("#past-attempts-link").isHidden());
          await interact(page);
          const lobbyPosition = () =>
            page.locator("#selection-mode").evaluate((selection) => ({
              focus:
                document.activeElement === document.body
                  ? "body"
                  : document.activeElement.id,
              atTop: scrollY === 0,
              selectionTop:
                scrollY === 0 ? null : selection.getBoundingClientRect().top,
            }));
          const before = await lobbyPosition();
          assert.equal(before.focus, focus);
          assert.equal(before.atTop, activity !== "scrolling");

          release();
          await page.locator("#attempt-history > li").first().waitFor();
          assert.deepEqual(await lobbyPosition(), before);
          assert.equal(
            await page.locator("#attempt-page-status").textContent(),
            expectedPage,
          );
        } finally {
          release();
        }
      },
      { viewport: { width: 1053, height: 600 } },
    );
  }
}

for (const {
  fragment,
  count,
  expectedPage,
  description = "",
  userScroll = false,
  previousPage = false,
  smallerPage = false,
} of [
  { fragment: "attempt-history-title", count: 1, expectedPage: "Page 1 of 1" },
  { fragment: "attempt=saved-0", count: 11, expectedPage: "Page 2 of 2" },
  {
    fragment: "attempt=saved-0",
    count: 11,
    expectedPage: "Page 2 of 2",
    description: " unless the user scrolls",
    userScroll: true,
  },
  {
    fragment: "attempt=saved-0",
    count: 11,
    expectedPage: "Page 1 of 2",
    description: " after choosing the previous page",
    previousPage: true,
  },
  {
    fragment: "attempt=saved-0",
    count: 11,
    expectedPage: "Page 2 of 3",
    description: " after changing the page size",
    smallerPage: true,
  },
]) {
  lobbyTest(
    `Back restores scroll on a fresh load of #${fragment}${description}`,
    async (page) => {
      await seedSavedAttempts(page, count);
      const target = `${base}/#${fragment}`;
      await page.goto(target);
      const rows = page.locator("#attempt-history > li");
      const saved = rows.filter({ hasText: "Saved attempt 0" });
      await saved.waitFor();
      if (previousPage) await page.locator("#attempt-page-previous").click();
      if (smallerPage) {
        await page.locator("#attempt-page-size").selectOption("5");
        await page.locator("#attempt-page-next").click();
      }
      const visibleRow =
        previousPage || smallerPage
          ? rows.filter({ hasText: /Saved attempt 1 \u00b7/ })
          : saved;
      const offset = await visibleRow.evaluate((row) => {
        row.scrollIntoView({ block: "start" });
        return scrollY;
      });
      assert.ok(offset > 0);
      await page.goto(`${base}/interview`);

      const release = holdHistory();
      try {
        await page.goBack({ waitUntil: "domcontentloaded" });
        await page.waitForURL(target);
        assert.equal(
          await page.evaluate(
            () => performance.getEntriesByType("navigation")[0].type,
          ),
          "back_forward",
        );
        assert.ok(await page.locator("#past-attempts-link").isHidden());
        if (userScroll) {
          await page.evaluate(() => {
            window.addEventListener(
              "wheel",
              () => {
                document.body.dataset.wheelReceived = "true";
              },
              { once: true },
            );
          });
          await page.mouse.wheel(0, -1500);
          await page.waitForFunction(
            () =>
              document.body.dataset.wheelReceived === "true" && scrollY === 0,
            undefined,
            { timeout: 5000 },
          );
        }
        const expectedOffset = userScroll
          ? await page.evaluate(() => scrollY)
          : offset;
        release();
        await rows.first().waitFor();
        assert.equal(
          await page.locator("#attempt-page-status").textContent(),
          expectedPage,
        );
        if (smallerPage)
          assert.equal(
            await page.locator("#attempt-page-size").inputValue(),
            "5",
          );
        assert.equal(await page.evaluate(() => scrollY), expectedOffset);
        assert.ok(await visibleRow.isVisible());
        const heading = page.locator("#attempt-history-title");
        const open = visibleRow.getByRole("button", { name: "Open report" });
        assert.equal(await isFocused(heading), false);
        assert.equal(await isFocused(open), false);
      } finally {
        release();
      }
    },
  );
}

// Long code makes each report taller than the window.
async function openLongSavedReport(page) {
  await seedHistory(
    page,
    "account",
    pagedEntries("saved", 22, () => ({ code: "x = 1\n".repeat(200) })),
  );
  const target = `${base}/#attempt=saved-5`;
  await page.goto(target);
  const rows = page.locator("#attempt-history > li");
  const row = rows.filter({ hasText: /Saved attempt 5 \u00b7/ });
  await row.waitFor();
  await row.getByRole("button", { name: "Open report" }).click();
  await row.getByRole("button", { name: "Collapse report" }).waitFor();
  return { target, rows, row };
}

async function leaveAndGoBack(page, target, rows) {
  await page.goto(`${base}/interview`);
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForURL(target);
  await rows.first().waitFor();
}

/// Back to `target` with history held past the load event, so its rows
/// arrive too late for the browser's own scroll restoration.
async function goBackPastScrollRestore(page, target) {
  const release = holdHistory();
  try {
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL(target);
    await page.waitForLoadState("load");
    await page.waitForTimeout(500);
  } finally {
    release();
  }
}

lobbyTest(
  "Back keeps an attempt in view after leaving from inside its expanded report",
  async (page) => {
    const { target, rows, row } = await openLongSavedReport(page);
    const rowTop = await row.evaluate((item) => {
      const report = item.lastElementChild;
      window.scrollTo({
        top: scrollY + report.getBoundingClientRect().bottom - 200,
        behavior: "instant",
      });
      return item.getBoundingClientRect().top;
    });
    assert.ok(rowTop < 0, "the reader is inside the report, below its row");
    await leaveAndGoBack(page, target, rows);
    await page.waitForFunction(
      () => {
        const row = [
          ...document.querySelectorAll("#attempt-history > li"),
        ].find((item) => /Saved attempt 5 \u00b7/.test(item.textContent));
        if (!row) return false;
        const { top, bottom } = row.getBoundingClientRect();
        return top < innerHeight && bottom > 0;
      },
      undefined,
      { timeout: 5000 },
    );
    assert.ok(
      await row.getByRole("button", { name: "Open report" }).isVisible(),
    );
  },
  { viewport: { width: 1053, height: 736 } },
);

for (const { newReport, label } of [
  { newReport: false, label: "" },
  { newReport: true, label: " and a new report" },
]) {
  lobbyTest(
    `Back returns the page below the list after leaving with a report open${label}`,
    async (page) => {
      const { target, rows } = await openLongSavedReport(page);
      // Scroll on past the list, so no row is left on screen.
      const before = await page.evaluate(() => {
        const list = document.querySelector("#attempt-history");
        window.scrollTo({
          top: scrollY + list.getBoundingClientRect().bottom + 40,
          behavior: "instant",
        });
        return {
          listBottom: list.getBoundingClientRect().bottom,
          trends: document
            .querySelector("#progress-trends")
            .getBoundingClientRect().top,
        };
      });
      assert.ok(before.listBottom < 0, "no row is left on screen");
      if (newReport) {
        await page.goto(`${base}/interview`);
        // A report saved while this page was away changes the first row, so
        // the saved page is refused, but the list's bottom edge still counts.
        await seedHistory(
          page,
          "account",
          pagedEntries("saved", 23, () => ({ code: "x = 1\n".repeat(200) })),
        );
        await goBackPastScrollRestore(page, target);
        await rows.first().waitFor();
      } else await leaveAndGoBack(page, target, rows);
      await page.waitForFunction(
        (expected) =>
          Math.abs(
            document.querySelector("#progress-trends").getBoundingClientRect()
              .top - expected,
          ) < 1,
        before.trends,
        { timeout: 5000 },
      );
    },
    { viewport: { width: 1053, height: 736 } },
  );
}

for (const viewport of [
  { width: 1053, height: 736 },
  { width: 375, height: 667 },
]) {
  lobbyTest(
    `Back keeps a row in place after leaving with Advanced settings open at ${viewport.width}px`,
    async (page) => {
      await seedSavedAttempts(page, 22);
      const target = `${base}/#attempt=saved-5`;
      await page.goto(target);
      const rows = page.locator("#attempt-history > li");
      const row = rows.filter({ hasText: /Saved attempt 5 \u00b7/ });
      await row.waitFor();
      await page.locator("summary", { hasText: "Advanced settings" }).click();
      const top = await row.evaluate((item) => {
        window.scrollTo({
          top: scrollY + item.getBoundingClientRect().top - 100,
          behavior: "instant",
        });
        return item.getBoundingClientRect().top;
      });
      assert.ok(Math.abs(top - 100) < 1);
      await leaveAndGoBack(page, target, rows);
      await page.waitForFunction(
        (expected) => {
          const item = [
            ...document.querySelectorAll("#attempt-history > li"),
          ].find((li) => /Saved attempt 5 \u00b7/.test(li.textContent));
          return (
            item && Math.abs(item.getBoundingClientRect().top - expected) < 1
          );
        },
        top,
        { timeout: 5000 },
      );
    },
    { viewport },
  );
}

lobbyTest(
  "Back does not restore the previous account's history page",
  async (page) => {
    await page.route(/\/api\/(session|reports)$/, (route) =>
      route.fulfill({
        headers: { "cache-control": "no-store" },
        json: route.request().url().endsWith("/session")
          ? session
          : { reports },
      }),
    );
    await seedSavedAttempts(page, 11);
    await page.goto(`${base}/#attempt-history-title`);
    const status = page.locator("#attempt-page-status");
    await status.getByText("Page 1 of 2").waitFor();
    await page.locator("#attempt-page-next").click();
    await status.getByText("Page 2 of 2").waitFor();
    await page.goto(`${base}/interview`);

    // The same ids under another login: only the history source tells the
    // saved page apart from this account's.
    session = { signedIn: true, user: { login: "another" } };
    await seedHistory(page, "account", pagedEntries("saved", 11));
    await page.goBack({ waitUntil: "domcontentloaded" });
    const first = page.locator("#attempt-history > li").first();
    await first.waitFor();
    assert.equal(await status.textContent(), "Page 1 of 2");
    assert.match(await first.textContent(), /Saved attempt 10/);
  },
);

lobbyTest(
  "a linked revision the account already holds leaves device history unread",
  async (page) => {
    await seedHistory(
      page,
      "account",
      pagedEntries("saved", 1, () => ({ reportRevision: 3 })),
    );
    await page.goto(`${base}/#attempt=saved-0&revision=2`);
    await page.waitForFunction(
      () => document.activeElement?.textContent === "Open report",
    );
    const reads = await page.evaluate(async () => {
      let count = 0;
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "codetrial_history") count += 1;
        return getItem.call(this, key);
      };
      const readsAfter = (hash) =>
        new Promise((done) => {
          count = 0;
          window.addEventListener(
            "hashchange",
            () => setTimeout(() => done(count)),
            { once: true },
          );
          location.hash = hash;
        });
      return {
        held: await readsAfter("#attempt=saved-0&revision=3"),
        // A revision newer than the account copy does read the device history,
        // so the zero above comes from the early return, not from the listener.
        newer: await readsAfter("#attempt=saved-0&revision=4"),
      };
    });
    assert.equal(reads.held, 0);
    assert.ok(
      reads.newer >= 1,
      `expected a device history read, got ${reads.newer}`,
    );
  },
);

// The link asks for revision 2. The sign-out note is only for an account copy
// that is missing or older than that, whatever the device holds.
for (const { account, device, noteShown } of [
  { account: 3, device: null, noteShown: false },
  { account: 2, device: 3, noteShown: false },
  { account: 1, device: 3, noteShown: true },
]) {
  lobbyTest(
    `a linked revision 2 with account ${account} and device ${device} ${noteShown ? "focuses the sign-out note" : "focuses Open report"}`,
    async (page) => {
      await seedHistory(
        page,
        "account",
        pagedEntries("saved", 1, () => ({ reportRevision: account })),
      );
      if (device !== null)
        await page.addInitScript(
          (saved) => {
            localStorage.setItem(
              "codetrial_review_history",
              JSON.stringify(saved),
            );
          },
          pagedEntries("saved", 1, () => ({ reportRevision: device })),
        );
      await page.goto(`${base}/#attempt=saved-0&revision=2`);
      const note = page.locator("#device-report-note");
      const open = page.locator(
        '#attempt-history button:text-is("Open report")',
      );
      await open.waitFor();
      if (noteShown) {
        await page.waitForFunction(
          () => document.activeElement?.id === "device-report-note",
        );
        assert.ok(await note.isVisible());
        return;
      }
      await page.waitForFunction(
        () => document.activeElement?.textContent === "Open report",
      );
      assert.equal(await isFocused(open), true);
      assert.ok(await note.isHidden());
    },
  );
}

// A sign-out that gets no answer recovers in this document. The device list
// it draws starts on page 1, so the link still has to pick its attempt's page.
lobbyTest(
  "a sign-out recovered without an answer keeps the linked attempt's page",
  async (page) => {
    await seedHistory(
      page,
      "account",
      pagedEntries("saved", 1, () => ({ reportRevision: 1 })),
    );
    await page.addInitScript(
      (saved) => {
        localStorage.setItem("codetrial_review_history", JSON.stringify(saved));
      },
      pagedEntries("saved", 12, (index) => ({
        reportRevision: index === 0 ? 3 : 1,
      })),
    );
    await page.route("**/api/logout", async (route) => {
      session = { signedIn: false };
      await route.abort("connectionreset");
    });
    await page.goto(`${base}/#attempt=saved-0&revision=2`);
    await page.waitForFunction(
      () => document.activeElement?.id === "device-report-note",
    );
    await page.click("#logout");
    await page
      .locator("#progress-summary")
      .filter({ hasText: "saved on this device" })
      .waitFor();
    assert.equal(
      await paginationControls(page).status.textContent(),
      "Page 2 of 2",
    );
    const rows = page.locator("#attempt-history > li");
    assert.equal(
      await rows.filter({ hasText: /Saved attempt 0 \u00b7/ }).count(),
      1,
    );
    assert.ok(await page.locator("#device-report-note").isHidden());
  },
);

// A device row keeps whatever id it was saved with: a number, or one only
// under its payload. The note still has to find it.
for (const { shape, device } of [
  {
    shape: "a numeric id",
    device: (entry) => ({ ...entry, id: 7, reportRevision: 3 }),
  },
  {
    shape: "an id only under its payload",
    device: (entry) => ({ payload: { ...entry, id: "7", reportRevision: 3 } }),
  },
]) {
  lobbyTest(
    `a device copy with ${shape} still shows the sign-out note`,
    async (page) => {
      await seedHistory(
        page,
        "account",
        pagedEntries("saved", 1, () => ({ id: "7", reportRevision: 1 })),
      );
      await page.addInitScript((saved) => {
        localStorage.setItem("codetrial_review_history", JSON.stringify(saved));
      }, pagedEntries("saved", 1).map(device));
      await page.goto(`${base}/#attempt=7&revision=2`);
      await page.waitForFunction(
        () => document.activeElement?.id === "device-report-note",
      );
      assert.ok(await page.locator("#device-report-note").isVisible());
    },
  );
}

lobbyTest(
  "Back uses the linked attempt when the saved history page no longer exists",
  async (page) => {
    await seedSavedAttempts(page, 21);
    await page.goto(`${base}/#attempt=saved-20`);
    const { next, status } = paginationControls(page);
    const rows = page.locator("#attempt-history > li");
    const linked = rows.filter({ hasText: "Saved attempt 20" });
    await linked.waitFor();
    await next.click();
    await next.click();
    assert.equal(await status.textContent(), "Page 3 of 3");
    await page.goto(`${base}/interview`);

    reports = reports.filter(({ id }) => id !== "saved-0");
    await page.goBack({ waitUntil: "domcontentloaded" });
    await rows.first().waitFor();
    assert.equal(await status.textContent(), "Page 1 of 2");
    assert.ok(await linked.isVisible());
  },
);

lobbyTest(
  "Back uses the linked attempt when a new report shifts it to another page",
  async (page) => {
    await seedSavedAttempts(page, 10);
    const target = `${base}/#attempt=saved-0`;
    await page.goto(target);
    const { status } = paginationControls(page);
    const rows = page.locator("#attempt-history > li");
    const linked = rows.filter({ hasText: /Saved attempt 0 \u00b7/ });
    await linked.waitFor();
    assert.equal(await status.textContent(), "Page 1 of 1");
    await page.goto(`${base}/interview`);

    // The next history read includes a report saved while this page was away.
    await seedSavedAttempts(page, 11);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL(target);
    await rows.first().waitFor();
    assert.equal(await status.textContent(), "Page 2 of 2");
    await waitInViewport(
      page,
      '#attempt-history > li[data-attempt-id="saved-0"]',
    );
    const open = linked.getByRole("button", { name: "Open report" });
    assert.equal(await isFocused(open), false);
  },
);

for (const viewport of [
  { width: 1053, height: 736 },
  { width: 375, height: 667 },
]) {
  // The Past attempts link names no attempt, so the row the reader left at
  // the top of the window picks the page instead.
  for (const { entry, id, pageStatus, label } of [
    { entry: "attempt", id: 15, pageStatus: "Page 1 of 3", label: "" },
    {
      entry: "heading",
      id: 15,
      pageStatus: "Page 1 of 3",
      label: " after the Past attempts link",
    },
    {
      entry: "heading",
      id: 5,
      pageStatus: "Page 2 of 3",
      label: " on page 2 after the Past attempts link",
    },
  ]) {
    lobbyTest(
      `Back keeps the linked attempt in view when a new report moves its row${label} at ${viewport.width}px`,
      async (page) => {
        await seedSavedAttempts(page, 22);
        const { next, status } = paginationControls(page);
        const rows = page.locator("#attempt-history > li");
        const linked = rows.filter({
          hasText: new RegExp(`Saved attempt ${id} \u00b7`),
        });
        let target;
        if (entry === "attempt") {
          target = `${base}/#attempt=saved-${id}`;
          await page.goto(target);
        } else {
          target = `${base}/#attempt-history-title`;
          await page.goto(`${base}/`);
          await page.getByRole("link", { name: "Past attempts" }).click();
          await page.waitForURL(target);
          if (pageStatus.startsWith("Page 2")) await next.click();
        }
        await linked.waitFor();
        assert.equal(await status.textContent(), pageStatus);
        await linked.evaluate((row) => {
          scrollBy(0, row.getBoundingClientRect().top - 100);
        });
        await page.goto(`${base}/interview`);

        // A report saved while this page was away changes the first row.
        await seedSavedAttempts(page, 23);
        await goBackPastScrollRestore(page, target);
        await rows.first().waitFor();
        assert.equal(await status.textContent(), pageStatus);
        await waitInViewport(
          page,
          `#attempt-history > li[data-attempt-id="saved-${id}"]`,
        );
        const open = linked.getByRole("button", { name: "Open report" });
        assert.equal(await isFocused(open), false);
      },
      { viewport },
    );
  }
}

for (const viewport of [
  { width: 1053, height: 736 },
  { width: 375, height: 667 },
]) {
  for (const { filter, label } of [
    { filter: null, label: "when a new report moves the linked row" },
    { filter: "problem", label: "after filtering progress by problem" },
    { filter: "nothing", label: "after filtering progress to no attempts" },
    { filter: "early", label: "after leaving before the history loads" },
  ]) {
    lobbyTest(
      `Back leaves the top of the lobby alone ${label} at ${viewport.width}px`,
      async (page) => {
        // One attempt in another language on another problem gives the
        // filters a pair that matches nothing.
        await seedHistory(
          page,
          "account",
          pagedEntries("saved", 22, (index) =>
            index === 0 ? { problemId: EASY[1], language: "javascript" } : {},
          ),
        );
        const target = `${base}/#attempt=saved-15`;
        const rows = page.locator("#attempt-history > li");
        if (filter === "early") {
          // History stays hidden until its first load ends.
          const loading = holdHistory();
          await page.goto(target, { waitUntil: "domcontentloaded" });
          assert.ok(await page.locator("#history").isHidden());
          await page.goto(`${base}/interview`);
          loading();
        } else {
          await page.goto(target);
          await rows.filter({ hasText: /Saved attempt 15 \u00b7/ }).waitFor();
        }
        // A filtered list has no page to restore, but the visitor is still
        // not reading it.
        if (filter && filter !== "early")
          await page.locator("#progress-problem").selectOption(EASY[0]);
        if (filter === "nothing") {
          await page.locator("#progress-language").selectOption("javascript");
          await page.waitForFunction(
            () =>
              !document.querySelector("#attempt-history > li[data-attempt-id]"),
          );
        }
        if (filter !== "early") {
          // The candidate scrolls up to Start before the next interview.
          await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
          await page.goto(`${base}/interview`);
        }

        if (!filter)
          await seedHistory(
            page,
            "account",
            pagedEntries("saved", 23, (index) =>
              index === 0 ? { problemId: EASY[1], language: "javascript" } : {},
            ),
          );
        await goBackPastScrollRestore(page, target);
        await page.locator("#attempt-history > li").first().waitFor();
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => scrollY), 0);
      },
      { viewport },
    );
  }
}

lobbyTest(
  "Back uses the linked attempt after leaving filtered history",
  async (page) => {
    const selected = pagedEntries("selected", 11);
    const other = pagedEntries("other", 11, (index) => ({
      problemId: EASY[1],
      date: new Date(Date.UTC(2026, 1, index + 1)).toISOString(),
    }));
    await seedHistory(page, "account", [...selected, ...other]);
    await page.goto(`${base}/#attempt=selected-0`);
    const status = page.locator("#attempt-page-status");
    const linked = page
      .locator("#attempt-history > li")
      .filter({ hasText: "Selected attempt 0" });
    await linked.waitFor();
    assert.equal(await status.textContent(), "Page 3 of 3");

    // Keep an earlier unfiltered snapshot on the same history entry.
    await page.locator("#attempt-page-previous").click();
    await page.goto(`${base}/interview`);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await status.getByText("Page 2 of 3").waitFor();

    const filter = page.locator("#progress-problem");
    await filter.selectOption(EASY[0]);
    await page.locator("#attempt-page-next").click();
    await linked.waitFor();
    assert.equal(await status.textContent(), "Page 2 of 2");
    await page.goto(`${base}/interview`);

    const release = holdHistory();
    try {
      await page.goBack({ waitUntil: "domcontentloaded" });
      assert.equal(
        await page.evaluate(
          () => performance.getEntriesByType("navigation")[0].type,
        ),
        "back_forward",
      );
      release();
      await page.locator("#attempt-history > li").first().waitFor();
      assert.equal(await filter.inputValue(), "all");
      assert.equal(await status.textContent(), "Page 3 of 3");
      assert.equal(await linked.isVisible(), true);
    } finally {
      release();
    }
  },
);

lobbyTest(
  "Back uses the linked attempt after leaving date-filtered history",
  async (page) => {
    const january = pagedEntries("january", 11);
    const february = pagedEntries("february", 11, (index) => ({
      date: new Date(Date.UTC(2026, 1, index + 1)).toISOString(),
    }));
    await seedHistory(page, "account", [...january, ...february]);
    await page.goto(`${base}/#attempt=january-0`);
    const { status, next } = paginationControls(page);
    const rows = page.locator("#attempt-history > li");
    const linked = rows.filter({ hasText: "January attempt 0" });
    await linked.waitFor();
    assert.equal(await status.textContent(), "Page 3 of 3");

    const to = page.getByLabel("To", { exact: true });
    await to.fill("2026-01-11");
    await next.click();
    await linked.waitFor();
    assert.equal(await status.textContent(), "Page 2 of 2");
    await page.goto(`${base}/interview`);

    const release = holdHistory();
    try {
      await page.goBack({ waitUntil: "load" });
      // A reload can return with no restored date values.
      await to.evaluate((input) => {
        input.value = "";
        input.dispatchEvent(new Event("change"));
      });
      release();
      await rows.first().waitFor();
      assert.equal(await status.textContent(), "Page 3 of 3");
      assert.equal(await linked.isVisible(), true);
    } finally {
      release();
    }
  },
);

lobbyTest(
  "Back selects the linked attempt after the browser restores a date filter",
  async (page) => {
    const entries = pagedEntries("dated-back", 22);
    await seedHistory(page, "account", entries);
    await page.goto(`${base}/#attempt=dated-back-0`);
    const rows = page.locator("#attempt-history > li");
    const linked = rows.filter({ hasText: "Dated-back attempt 0" });
    await linked.waitFor();
    await page.goto(`${base}/interview`);

    // Return history immediately while the browser restores form values after
    // pageshow without firing change.
    await page.addInitScript((saved) => {
      const fetch = window.fetch.bind(window);
      const immediate = (data) => ({ ok: true, json: async () => data });
      window.fetch = async (url, ...args) => {
        if (url === "/api/session")
          return immediate({ signedIn: true, user: { login: "candidate" } });
        if (url === "/api/reports")
          return immediate({
            reports: saved.map((payload) => ({ id: payload.id, payload })),
          });
        return fetch(url, ...args);
      };
      window.addEventListener("pageshow", () => {
        setTimeout(() => {
          document.querySelector("#progress-to").value = "2026-01-11";
        }, 0);
      });
    }, entries);

    await page.goBack({ waitUntil: "load" });
    await page
      .locator("#progress-summary")
      .getByText(/^11 of 22/)
      .waitFor();
    assert.equal(
      await paginationControls(page).status.textContent(),
      "Page 2 of 2",
    );
    assert.equal(await linked.isVisible(), true);
  },
  { timezoneId: "UTC" },
);

lobbyTest(
  "Back uses the linked attempt after history recovers from a load failure",
  async (page) => {
    await seedSavedAttempts(page, 11);
    failing.add("/api/reports");
    await page.goto(`${base}/#attempt=saved-0`);
    await page
      .locator("#progress-summary")
      .getByText("Could not load", { exact: false })
      .waitFor();
    await page.goto(`${base}/interview`);

    failing.delete("/api/reports");
    await page.goBack({ waitUntil: "domcontentloaded" });
    const rows = page.locator("#attempt-history > li");
    await rows.first().waitFor();
    assert.equal(
      await page.locator("#attempt-page-status").textContent(),
      "Page 2 of 2",
    );
    assert.ok(await rows.filter({ hasText: "Saved attempt 0" }).isVisible());
  },
);

lobbyTest(
  "retrying history in the same document does not reopen the initial attempt",
  async (page) => {
    await seedSavedAttempts(page, 11);
    failing.add("/api/reports");
    await page.goto(`${base}/#attempt=saved-0`);
    await page
      .locator("#progress-summary")
      .getByText("Could not load saved account progress.")
      .waitFor();

    failing.delete("/api/reports");
    await restore(page);
    const rows = page.locator("#attempt-history > li");
    await rows.first().waitFor();
    assert.equal(
      await paginationControls(page).status.textContent(),
      "Page 1 of 2",
    );
    assert.equal(await rows.filter({ hasText: "Saved attempt 0" }).count(), 0);
    assert.equal(new URL(page.url()).hash, "#attempt=saved-0");
  },
);

for (const {
  width,
  height,
  colorScheme,
  fragment = "attempt=saved-0",
  expectedFocus = '#attempt-history button:text-is("Open report")',
  focusManually = false,
  count = 1,
  deviceCopy = false,
} of [
  { width: 320, height: 390, colorScheme: "light" },
  { width: 320, height: 390, colorScheme: "dark" },
  { width: 320, height: 520, colorScheme: "light" },
  { width: 320, height: 520, colorScheme: "dark" },
  { width: 375, height: 390, colorScheme: "light" },
  { width: 375, height: 390, colorScheme: "dark" },
  {
    width: 320,
    height: 390,
    colorScheme: "light",
    fragment: "attempt=missing",
    expectedFocus: "#attempt-history-title",
  },
  {
    width: 320,
    height: 390,
    colorScheme: "light",
    fragment: "attempt=missing",
    expectedFocus: "#attempt-page-next",
    focusManually: true,
    count: 11,
  },
  {
    width: 320,
    height: 390,
    colorScheme: "light",
    fragment: "attempt=device-0&revision=2",
    expectedFocus: "#device-report-note",
    deviceCopy: true,
  },
]) {
  lobbyTest(
    `Late update notice keeps ${expectedFocus} visible for #${fragment} at ${width}x${height} in ${colorScheme}`,
    async (page) => {
      await seedSavedAttempts(page, count);
      if (deviceCopy)
        await page.addInitScript(
          (saved) => {
            localStorage.setItem(
              "codetrial_review_history",
              JSON.stringify(saved),
            );
          },
          pagedEntries("device", 1, () => ({ reportRevision: 2 })),
        );
      const update = Promise.withResolvers();
      await page.route("**/api/update", async (route) => {
        await update.promise;
        await route.fulfill({
          json: {
            enabled: true,
            available: true,
            current: "abc1234",
            latest: "def5678",
            url: "https://github.com/sysprog21/codetrial/releases/tag/test",
          },
        });
      });
      try {
        await page.goto(`${base}/#${fragment}`);
        const focused = page.locator(expectedFocus);
        await focused.waitFor();
        if (focusManually) await focused.focus();
        const focusedAndVisible = () =>
          focused.evaluate((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            const points = [
              [x + width / 2, y + height / 2],
              [x + width / 4, y + height - 2],
              [x + (3 * width) / 4, y + height - 2],
            ];
            return (
              document.activeElement === button &&
              points.every(([px, py]) =>
                button.contains(document.elementFromPoint(px, py)),
              )
            );
          });
        assert.ok(await focusedAndVisible());
        update.resolve();
        await page
          .locator("#update-notice-text")
          .getByText(/def5678/)
          .waitFor();
        assert.ok(await focusedAndVisible());
      } finally {
        update.resolve();
      }
    },
    { viewport: { width, height }, colorScheme },
  );
}

for (const state of ["history", "empty", "failed"]) {
  lobbyTest(
    `a missing saved attempt with ${state} leaves the proper destination`,
    async (page) => {
      if (state === "history") await seedSavedAttempts(page, 1, "device");
      if (state === "empty") {
        await page.addInitScript(() => {
          localStorage.setItem(
            "codetrial_review_history",
            '[{"id":"missing"}]',
          );
        });
      }
      if (state === "failed") failing.add("/api/reports");
      await page.goto(`${base}/#attempt=missing`);
      await page.waitForFunction(
        () => document.querySelector("#recommendation").textContent !== "",
      );
      const link = page.locator("#past-attempts-link");
      const heading = page.locator("#attempt-history-title");
      assert.ok(await page.locator("#device-report-note").isHidden());
      assert.equal(await link.isVisible(), state === "history");
      assert.equal(await isFocused(heading), state === "history");
      if (state === "failed")
        assert.match(
          await page.locator("#progress-summary").textContent(),
          /Could not load/,
        );
      if (state === "empty") assert.equal(await heading.isVisible(), false);
    },
  );
}

for (const state of ["empty", "failed"]) {
  lobbyTest(
    `the lobby heading is focused after ${state} history hides Past attempts`,
    async (page) => {
      await seedSavedAttempts(page, 1);
      await lobby(page);
      const link = page.getByRole("link", { name: "Past attempts" });
      await link.focus();
      assert.equal(await isFocused(link), true);
      reports = [];
      if (state === "failed") failing.add("/api/reports");
      await restore(page);
      await link.waitFor({ state: "hidden" });
      assert.equal(await isFocused(page.locator("#practice-title")), true);
    },
  );
}

async function openSavedList(page, ids) {
  await page.addInitScript(
    ([key, ids]) => localStorage.setItem(key, JSON.stringify(ids)),
    [PRACTICE_LIST_KEY, ids],
  );
  await lobby(page);
  await openTopicFilter(page);
  return snapshot(page);
}

lobbyTest(
  "saved-list filter combines with search, topic and difficulty",
  async (page) => {
    const before = await openSavedList(page, [...EASY, ...MEDIUM]);
    const only = page.getByLabel("Only my list", { exact: true });
    await only.check();
    const visible = () =>
      page
        .locator(".problem-card:not([hidden])")
        .evaluateAll((items) => items.map((item) => item.dataset.problem));
    assert.deepEqual((await visible()).sort(), [...MEDIUM].sort());
    assert.equal((await snapshot(page)).card, before.card);
    await page
      .locator('[name="problem-search-mode"][value="leetcode"]')
      .check();
    await page.locator("#problem-search").fill("Jump Game");
    await waitForText(
      page,
      "#problem-filter-summary",
      '1 Medium problem in your list and matching LeetCode number or title "Jump Game" shown.',
    );
    assert.deepEqual(await visible(), [MEDIUM[0]]);
    const excludedTopic = Object.values(TOPICS_BY_PAGE)
      .flat()
      .find((value) => !TOPICS_BY_PAGE[MEDIUM[0]].includes(value));
    assert.ok(excludedTopic);
    await page.selectOption("#problem-topic", excludedTopic);
    assert.equal((await visible()).length, 0);
    const topic = TOPICS_BY_PAGE[MEDIUM[0]][0];
    await page.selectOption("#problem-topic", topic);
    assert.deepEqual(await visible(), [MEDIUM[0]]);
    await page.locator("#problem-search").fill("no-such-title");
    assert.equal((await visible()).length, 0);
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /No saved Medium problems match/,
    );
    await page.click("#problem-filters-reset");
    assert.equal(await only.isChecked(), false);
    assert.equal(await page.locator("#problem-topic").inputValue(), "");
    assert.equal(await page.locator("#problem-search").inputValue(), "");
    assert.deepEqual((await snapshot(page)).levels, before.levels);
    assert.deepEqual(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)),
        PRACTICE_LIST_KEY,
      ),
      [...EASY, ...MEDIUM],
    );
    await only.check();
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    assert.deepEqual((await visible()).sort(), [...EASY].sort());
  },
);

lobbyTest(
  "saved-list filter handles removal, empty state and keyboard focus",
  async (page) => {
    await openSavedList(page, [MEDIUM[0]]);
    const only = page.getByLabel("Only my list", { exact: true });
    await only.check();
    await page.locator(`[data-problem="${MEDIUM[0]}"]`).click();
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    await toggleProblemPicker(page);
    await practiceInput(page, MEDIUM[0]).focus();
    await page.keyboard.press("Space");
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    assert.equal(await page.locator(".problem-card:not([hidden])").count(), 0);
    assert.equal(await isFocused(only), true);
    assert.match(
      await page.locator("#problem-filter-summary").textContent(),
      /Your list is empty/,
    );
    await only.uncheck();
    assert.ok((await page.locator(".problem-card:not([hidden])").count()) > 0);
  },
);

lobbyTest(
  "saved-list filter follows other tabs without changing the selection",
  async (page) => {
    await openSavedList(page, MEDIUM);
    await page.getByLabel("Only my list", { exact: true }).check();
    const before = await snapshot(page);
    const other = await page.context().newPage();
    await other.goto(base);
    await practiceInput(page, MEDIUM[0]).focus();
    await other.evaluate(
      ([key, id]) => localStorage.setItem(key, JSON.stringify([id])),
      [PRACTICE_LIST_KEY, MEDIUM[1]],
    );
    await page.waitForFunction(
      (id) => document.querySelector(`[data-problem="${id}"]`).hidden,
      MEDIUM[0],
    );
    assert.equal(await page.locator(".problem-card:not([hidden])").count(), 1);
    assert.equal((await snapshot(page)).card, before.card);
    assert.equal(await isFocused(page.locator("#problem-only-list")), true);
    await other.evaluate(
      (key) => localStorage.removeItem(key),
      PRACTICE_LIST_KEY,
    );
    await waitForWords(page, "#problem-filter-summary", "Your list is empty");
  },
);

lobbyTest(
  "saved-list filter keeps list draws outside selected levels hidden",
  async (page) => {
    await openSavedList(page, [EASY[0]]);
    await page.getByLabel("Only my list", { exact: true }).check();
    assert.equal(await page.locator(".problem-card:not([hidden])").count(), 0);
    await toggleProblemPicker(page);
    await page.click("#practice-list-pick");
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, EASY[0]);
    await page.locator("#problem-search").fill("missing");
    assert.equal(await page.locator(".problem-card:not([hidden])").count(), 0);
    await page.locator("#problem-search").fill("");
    assert.equal(await page.locator(".problem-card:not([hidden])").count(), 0);
  },
);

lobbyTest(
  "cached restore clears saved-only browsing with the other filters",
  async (page) => {
    await openSavedList(page, MEDIUM);
    const cards = page.locator(".problem-card:not([hidden])");
    const before = await cards.count();
    assert.ok(before > MEDIUM.length);
    await page.getByLabel("Only my list", { exact: true }).check();
    await page.locator("#problem-search").fill("missing");
    await page.selectOption("#problem-topic", TOPICS_BY_PAGE[MEDIUM[0]][0]);
    const restored = await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
      return document.querySelectorAll(".problem-card:not([hidden])").length;
    });
    assert.equal(restored, before);
    assert.equal(await page.locator("#problem-only-list").isChecked(), false);
    assert.equal(await page.locator("#problem-search").inputValue(), "");
    assert.equal(await page.locator("#problem-topic").inputValue(), "");
    assert.equal(await cards.count(), before);
  },
);

lobbyTest(
  "saved-list filter keeps an unsaved history retry selected but hidden",
  async (page) => {
    reports = [savedAttempt(MEDIUM[0])];
    await openSavedList(page, [MEDIUM[1]]);
    await page.getByLabel("Only my list", { exact: true }).check();
    await toggleProblemPicker(page);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    assert.equal((await cardInfo(page, MEDIUM[0])).hidden, true);
    await page.locator("#problem-search").fill("missing");
    await page.locator("#problem-search").fill("");
    assert.equal((await cardInfo(page, MEDIUM[0])).hidden, true);
    await page.getByLabel("Only my list", { exact: true }).uncheck();
    assert.equal((await cardInfo(page, MEDIUM[0])).hidden, false);
  },
);

lobbyTest(
  "saved-list filter keeps an out-of-filter due review selected but hidden",
  async (page) => {
    reports = [savedAttempt(MEDIUM[0])];
    await openSavedList(page, [MEDIUM[1]]);
    await page.getByLabel("Only my list", { exact: true }).check();
    await setLevel(page, "Hard", true);
    await setLevel(page, "Medium", false);
    assert.match((await snapshot(page)).note, /Review due after/);
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    assert.equal((await cardInfo(page, MEDIUM[0])).hidden, true);
  },
);

lobbyTest(
  "saved-list filter keeps an unsaved sequel selected but hidden",
  async (page) => {
    reports = [hired(pageOf("two-sum"), { createdAt: 50 })];
    const sequel = pageOf("two-sum-ii-input-array-is-sorted");
    await openSavedList(page, [MEDIUM[1]]);
    await page.getByLabel("Only my list", { exact: true }).check();
    await toggleProblemPicker(page);
    await page.click("#sequel-suggestion-pick");
    assert.equal((await snapshot(page)).card, sequel);
    assert.equal((await cardInfo(page, sequel)).hidden, true);
  },
);

lobbyTest(
  "saved-list filter keeps a manual choice hidden after account refresh",
  async (page) => {
    session = { signedIn: false, guestModeAvailable: true };
    await openSavedList(page, [MEDIUM[1]]);
    await page.locator(`[data-problem="${MEDIUM[0]}"]`).click();
    await toggleProblemPicker(page);
    await page.getByLabel("Only my list", { exact: true }).check();
    await toggleProblemPicker(page);
    await page.fill("#github-login", "candidate");
    await page.click("#login-link");
    await waitForText(page, "#account-status", "Signed in as candidate");
    await awaitReady(page);
    await openTopicFilter(page);
    assert.equal((await snapshot(page)).card, MEDIUM[0]);
    assert.equal((await cardInfo(page, MEDIUM[0])).hidden, true);
  },
);

for (const storage of ["account", "device"]) {
  lobbyTest(
    `pagination preserves ${storage} history and cross-page selection`,
    async (page) => {
      const entries = pagedEntries("paged", 21, (index) => ({
        language: index % 2 ? "javascript" : "python",
        difficulty: "Easy",
        report: {
          ...focusedAttempt(EASY[0], { assessed: true }).payload.report,
          topics: ["arrays"],
        },
      }));
      await seedHistory(page, storage, entries);
      await lobby(page);
      const rows = page.locator("#attempt-history > li");
      const { size, previous, next, status } = paginationControls(page);
      assert.equal(await size.inputValue(), "10");
      assert.equal(await rows.count(), 10);
      assert.equal(await previous.isDisabled(), true);
      assert.equal(await status.textContent(), "Page 1 of 3");
      const summary = await page.locator("#progress-summary").textContent();
      assert.match(summary, /21 of 21 attempts match these filters/);
      assert.doesNotMatch(summary, /attempts shown/);
      const aggregates = page.locator(
        "#progress-trends, #progress-topics, #progress-weaknesses",
      );
      assert.match(
        await page.locator("#progress-topics").textContent(),
        /arrays: 21 attempts, 0 passes/,
      );
      assert.match(
        await page.locator("#progress-weaknesses").textContent(),
        /flagged in 21 of 21 assessed attempts/,
      );
      const chart = page.getByRole("img", {
        name: "Test assessed score trend by attempt",
        exact: true,
      });
      assert.equal(await chart.locator(".progress-chart-point").count(), 21);
      const aggregateText = await aggregates.allTextContents();
      await next.focus();
      await page.keyboard.press("Enter");
      assert.match(await status.textContent(), /^Page 2 of 3/);
      await page.keyboard.press("Shift+Tab");
      assert.equal(await isFocused(previous), true);
      await page.keyboard.press("Enter");
      assert.equal(await isFocused(next), true);
      const seen = [];
      for (let index = 0; index < 3; index += 1) {
        assert.equal(
          await page.locator("#attempt-history").evaluate((node) => node.start),
          index * 10 + 1,
          "ordered-list numbering starts at the correct position on each page",
        );
        seen.push(...(await rows.locator(":scope > p").allTextContents()));
        if (index < 2) await next.click();
      }
      assert.equal(await rows.count(), 1);
      assert.equal(await next.isDisabled(), true);
      assert.equal(await isFocused(previous), true);
      assert.equal(new Set(seen).size, 21);
      assert.deepEqual(
        seen.map((label) => Number(label.match(/Paged attempt (\d+)/)[1])),
        Array.from({ length: 21 }, (_, index) => 20 - index),
      );
      assert.equal(
        await page.locator("#progress-summary").textContent(),
        summary,
      );
      assert.deepEqual(await aggregates.allTextContents(), aggregateText);
      await rows.locator("[data-attempt-select]").uncheck();
      assert.equal(
        await page.locator("#attempt-select-all").textContent(),
        "Select all pages",
      );
      assert.equal(
        await page.locator("#attempt-download-selected").textContent(),
        "Download selected (20, all pages)",
      );
      await previous.click();
      await next.click();
      assert.equal(
        await rows.locator("[data-attempt-select]").isChecked(),
        false,
      );
      await size.selectOption("5");
      assert.equal(await rows.count(), 5);
      assert.match(await status.textContent(), /^Page 1 of 5/);
      await next.click();
      await page.selectOption("#progress-language", "python");
      assert.match(await status.textContent(), /^Page 1 of 3$/);
      await page.selectOption("#progress-language", "all");
      await size.selectOption("20");
      assert.equal(await rows.count(), 20);
      await next.focus();
      await page.keyboard.press("Enter");
      assert.equal(await next.isDisabled(), true);
      assert.equal(await isFocused(previous), true);
      await page.keyboard.press("Enter");
      assert.equal(await previous.isDisabled(), true);
      assert.equal(await isFocused(next), true);
      await page.keyboard.press("Enter");
      assert.equal(await isFocused(previous), true);
      await rows
        .getByRole("button", { name: "Open report", exact: true })
        .click();
      assert.equal(await rows.locator(".report-card").isVisible(), true);
      await rows
        .getByRole("button", { name: "Collapse report", exact: true })
        .click();
      page.once("dialog", (dialog) => dialog.accept());
      await rows.locator("[data-delete-report]").click();
      await waitForText(page, "#attempt-page-status", "Page 1 of 1");
      assert.equal(await rows.count(), 20);
      assert.equal(await previous.isDisabled(), true);
      assert.equal(await next.isDisabled(), true);
      assert.equal(await size.isDisabled(), false);
      assert.equal(
        await page.locator("#attempt-select-all").textContent(),
        "Deselect all",
      );
      assert.equal(
        await page.locator("#attempt-download-selected").textContent(),
        "Download selected (20)",
      );
      assert.match(await rows.last().textContent(), /Paged attempt 1\b/);
      assert.equal(
        await isFocused(rows.last().locator("[data-delete-report]")),
        true,
      );
      await page.locator("#attempt-select-all").click();
      assert.equal(
        await page.locator("#attempt-download-selected").isDisabled(),
        true,
      );
      await rows.first().locator("[data-attempt-select]").check();
      await size.selectOption("5");
      await next.click();
      await rows.first().locator("[data-attempt-select]").check();
      const downloads = [];
      const completed = page.waitForEvent("download", {
        predicate: (download) => {
          downloads.push(download);
          return downloads.length === 2;
        },
      });
      await page.locator("#attempt-download-selected").click();
      await completed;
      assert.equal(downloads.length, 2);
      assert.notEqual(
        downloads[0].suggestedFilename(),
        downloads[1].suggestedFilename(),
      );
      const bodies = await Promise.all(
        downloads.map(async (download) => {
          const path = await download.path();
          assert.ok(path, "the downloaded report has a local path");
          return readFile(path, "utf8");
        }),
      );
      assert.deepEqual(
        bodies.map((body) => body.match(/Paged attempt \d+/)?.[0]).sort(),
        ["Paged attempt 15", "Paged attempt 20"].sort(),
        "downloads contain exactly the two selected attempts",
      );
      assert.equal(
        await page.locator("#attempt-download-selected").textContent(),
        "Download selected (2, all pages)",
      );
      const downloadNote = page.locator("#attempt-download-note");
      const noteText = await downloadNote.textContent();
      assert.match(noteText, /allow multiple downloads/);
      await next.click();
      assert.equal(await downloadNote.textContent(), noteText);
      page.once("dialog", (dialog) => dialog.accept());
      await page.locator("#delete-reports").click();
      await page.waitForFunction(
        () => document.querySelectorAll("#attempt-history > li").length === 0,
      );
      assert.equal(
        await page.locator("#attempt-pagination").isVisible(),
        false,
      );
      assert.equal(await status.textContent(), "");
    },
  );
}

lobbyTest(
  "a same-account reload keeps focus when retained filters hide selection",
  async (page) => {
    const entry = (id, problemId, difficulty, language) => ({
      id,
      payload: {
        id,
        problemId,
        problemTitle: `Focus attempt ${id}`,
        date: "2026-01-01T00:00:00Z",
        difficulty,
        language,
        report: { decision: "HIRE" },
      },
    });
    reports = [
      entry("matching", EASY[0], "Easy", "python"),
      entry("python-medium", MEDIUM[0], "Medium", "python"),
      entry("java-easy", EASY[0], "Easy", "java"),
    ];
    await lobby(page);
    await page.selectOption("#progress-difficulty", "Easy");
    await page.selectOption("#progress-language", "python");
    const selectAll = page.locator("#attempt-select-all");
    await selectAll.focus();
    assert.equal(await isFocused(selectAll), true);

    reports[0] = entry("replacement", MEDIUM[0], "Medium", "java");
    await restore(page);
    await page.waitForFunction(
      () => document.querySelector("#attempt-selection").hidden,
    );
    assert.equal(await page.locator("#history").isVisible(), true);
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /No saved attempts match these filters\. 3 remain/,
    );
    assert.equal(await isFocused(page.locator("#attempt-history-title")), true);
  },
);

lobbyTest(
  "pagination preserves pages on reload and resets when history source changes",
  async (page) => {
    const entries = pagedEntries("reload", 21, () => ({
      report: { decision: "HIRE" },
    }));
    const accountRows = entries.map((payload) => ({ id: payload.id, payload }));
    reports = accountRows;
    await lobby(page);
    const controls = page.locator("#attempt-pagination");
    const heading = page.locator("#attempt-history-title");
    const pageTitle = page.locator("#practice-title");
    const download = page.locator("#attempt-download-selected");
    const { size, previous, next, status } = paginationControls(page);
    const announcement = page.locator("#attempt-page-announcement");
    assert.equal(await announcement.textContent(), "");
    assert.equal(
      await announcement.evaluate((node) =>
        document.querySelector("#attempt-selection").contains(node),
      ),
      false,
    );
    await next.click();
    assert.equal(await announcement.textContent(), "Page 2 of 3");
    await restore(page);
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 2 of 3");
    assert.equal(await announcement.textContent(), "");
    await next.click();
    const rows = page.locator("#attempt-history > li");
    const firstCheckbox = rows.first().locator("[data-attempt-select]");
    await firstCheckbox.uncheck();
    await restore(page);
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 3 of 3");
    assert.equal(
      await rows.first().locator("[data-attempt-select]").isChecked(),
      false,
    );
    await previous.click();
    assert.equal(await status.textContent(), "Page 2 of 3");
    await firstCheckbox.focus();
    assert.equal(await isFocused(firstCheckbox), true);

    session = { signedIn: true, user: { login: "another-candidate" } };
    reports = accountRows.map(({ id, payload }) => ({
      id,
      payload: {
        ...payload,
        problemTitle: `Other account ${payload.problemTitle}`,
      },
    }));
    const releaseAccountHistory = holdHistory();
    try {
      const pendingAccountHistory = page.waitForRequest(`${base}/api/reports`);
      await restore(page);
      await pendingAccountHistory;
      for (const control of [size, previous, next])
        assert.equal(await control.isDisabled(), true);
      assert.equal(await download.isDisabled(), true);
      assert.equal(
        await page.locator("#attempt-select-all").isDisabled(),
        true,
      );
      assert.equal(await firstCheckbox.isDisabled(), true);
      assert.equal(await isFocused(heading), true);
      assert.equal(await firstCheckbox.isChecked(), true);
      assert.equal(
        await page.locator("#attempt-download-selected").textContent(),
        "Download selected (20, all pages)",
      );
      // A filter redraw must keep the old account's selection locked too.
      await page.locator("#progress-language").dispatchEvent("change");
      assert.equal(
        await page.locator("#attempt-select-all").isDisabled(),
        true,
      );
      assert.equal(await firstCheckbox.isDisabled(), true);
      assert.equal(await download.isDisabled(), true);
    } finally {
      releaseAccountHistory();
    }
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 1 of 3");
    assert.equal(await next.isDisabled(), false);
    assert.equal(await download.isDisabled(), false);
    assert.equal(await page.locator("#attempt-select-all").isDisabled(), false);
    assert.equal(await firstCheckbox.isDisabled(), false);
    assert.match(
      await rows.first().textContent(),
      /Other account Reload attempt 20/,
    );
    assert.match(
      await rows.nth(1).textContent(),
      /Other account Reload attempt 19/,
    );
    assert.equal(
      await rows.nth(1).locator("[data-attempt-select]").isChecked(),
      true,
    );
    assert.equal(
      await page.locator("#attempt-download-selected").textContent(),
      "Download selected (21, all pages)",
    );
    await next.focus();
    session = { signedIn: true, user: { login: "third-candidate" } };
    reports = accountRows.map(({ id, payload }) => ({
      id,
      payload: {
        ...payload,
        problemTitle: `Third account ${payload.problemTitle}`,
      },
    }));
    await restore(page);
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 1 of 3");
    assert.match(
      await rows.first().textContent(),
      /Third account Reload attempt 20/,
    );
    assert.equal(await isFocused(heading), true);
    await download.focus();
    assert.equal(await isFocused(download), true);
    session = { signedIn: true, user: { login: "candidate" } };
    reports = accountRows;
    await restore(page);
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 1 of 3");
    assert.equal(await isFocused(heading), true);
    await next.click();
    for (const control of [previous, next]) {
      await control.focus();
      reports = accountRows.slice(0, 6);
      await restore(page);
      await waitForText(page, "#attempt-page-status", "Page 1 of 1");
      assert.equal(await controls.isVisible(), true);
      assert.equal(await isFocused(size), true);

      reports = accountRows;
      await restore(page);
      await waitForText(page, "#attempt-page-status", "Page 1 of 3");
    }
    await next.focus();
    reports = accountRows.slice(0, 5);
    await restore(page);
    await page.waitForFunction(
      () => document.querySelector("#attempt-pagination").hidden,
    );
    assert.equal(await announcement.textContent(), "");
    assert.equal(await isFocused(heading), true);
    reports = accountRows;
    await restore(page);
    await waitForText(page, "#attempt-page-status", "Page 1 of 3");
    await next.focus();
    reports = [];
    await restore(page);
    await page.waitForFunction(() => document.querySelector("#history").hidden);
    assert.equal(await status.textContent(), "");
    assert.equal(await announcement.textContent(), "");
    assert.equal(await isFocused(pageTitle), true);
    reports = accountRows;
    await restore(page);
    await waitForText(page, "#attempt-page-status", "Page 1 of 3");
    await next.click();
    await page
      .locator("#attempt-history [data-attempt-select]")
      .first()
      .uncheck();
    await page.evaluate(
      (entries) =>
        localStorage.setItem(
          "codetrial_review_history",
          JSON.stringify(entries),
        ),
      entries,
    );
    session = { signedIn: false };
    await restore(page);
    await waitForWords(page, "#progress-summary", "saved on this device");
    assert.equal(await status.textContent(), "Page 1 of 3");
    assert.equal(
      await page.locator("#attempt-download-selected").textContent(),
      "Download selected (21, all pages)",
    );
    await next.click();
    session = { signedIn: true, user: { login: "candidate" } };
    reports = accountRows;
    await restore(page);
    await awaitReady(page);
    assert.equal(await status.textContent(), "Page 1 of 3");
    assert.match(
      await page.locator("#progress-summary").textContent(),
      /saved to your account/,
    );
    await next.focus();
    failing.add("/api/reports");
    await restore(page);
    await waitForWords(page, "#progress-summary", "Could not load");
    assert.equal(await page.locator("#attempt-pagination").isVisible(), false);
    assert.equal(await status.textContent(), "");
    assert.equal(await isFocused(heading), true);
  },
);

lobbyTest(
  "a failed account switch resets the old page before reports are retried",
  async (page) => {
    const entries = pagedEntries("switch-retry", 21, () => ({
      report: { decision: "HIRE" },
    }));
    reports = entries.map((payload) => ({ id: payload.id, payload }));
    await lobby(page);
    const { next, status } = paginationControls(page);
    await next.click();
    await next.click();
    assert.equal(await status.textContent(), "Page 3 of 3");
    await page.locator("#attempt-history [data-attempt-select]").uncheck();

    session = { signedIn: true, user: { login: "another-candidate" } };
    failing.add("/api/reports");
    await restore(page);
    await waitForWords(
      page,
      "#progress-summary",
      "Could not load saved account progress",
    );
    failing.delete("/api/reports");
    await restore(page);
    await awaitReady(page);

    assert.equal(await status.textContent(), "Page 1 of 3");
    const rows = page.locator("#attempt-history > li");
    assert.equal(await rows.count(), 10);
    for (const box of await rows.locator("[data-attempt-select]").all())
      assert.equal(await box.isChecked(), true);
    assert.equal(
      await page.locator("#attempt-download-selected").textContent(),
      "Download selected (21, all pages)",
    );
  },
);

lobbyTest("page size returns to its markup default on reload", async (page) => {
  reports = pagedEntries("size-reload", 21, () => ({
    report: { decision: "HIRE" },
  })).map((payload) => ({ id: payload.id, payload }));
  await lobby(page);
  const { size } = paginationControls(page);
  await size.selectOption("20");
  await page.reload();
  await awaitReady(page);
  assert.equal(await size.inputValue(), "10");
});

for (const storage of ["account", "device"]) {
  lobbyTest(
    `pagination retains all 30 ${storage} attempts with 20 per page`,
    async (page) => {
      const entries = pagedEntries("thirty", 30, () => ({
        difficulty: "Easy",
        report: focusedAttempt(EASY[0], { assessed: true }).payload.report,
      }));
      await seedHistory(page, storage, entries);
      await lobby(page);
      const rows = page.locator("#attempt-history > li");
      const { size, next, status } = paginationControls(page);
      assert.equal(
        await page.locator("#attempt-selection #attempt-pagination").count(),
        1,
      );
      assert.equal(
        await size.evaluate((select) => select.nextElementSibling.textContent),
        "per page",
      );
      assert.equal(
        await next.evaluate((button) =>
          Boolean(
            button.compareDocumentPosition(
              document.querySelector("#attempt-page-size"),
            ) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        ),
        true,
      );
      assert.equal(
        await page.locator("#attempt-select-all").textContent(),
        "Deselect all pages",
      );
      assert.equal(
        await page.locator("#attempt-download-selected").textContent(),
        "Download selected (30, all pages)",
      );
      await size.selectOption("20");
      assert.equal(await rows.count(), 20);
      assert.equal(await status.textContent(), "Page 1 of 2");
      assert.equal(await next.isDisabled(), false);
      const seen = await rows.locator(":scope > p").allTextContents();
      await next.click();
      assert.equal(await rows.count(), 10);
      assert.equal(await status.textContent(), "Page 2 of 2");
      seen.push(...(await rows.locator(":scope > p").allTextContents()));
      assert.equal(new Set(seen).size, 30);
      assert.deepEqual(
        seen.map((label) => Number(label.match(/Thirty attempt (\d+)/)[1])),
        Array.from({ length: 30 }, (_, index) => 29 - index),
      );
    },
  );
}

lobbyTest(
  "pagination resets to the first page for every history filter",
  async (page) => {
    reports = pagedEntries("filter", 21, (index) => ({
      problemId: index % 2 ? MEDIUM[0] : EASY[0],
      problemTitle: `Filtered attempt ${index}`,
      difficulty: index % 2 ? "Medium" : "Easy",
      language: index % 2 ? "" : "python",
      durationMin: index % 2 ? 45 : 30,
      interviewMode: index % 2 ? "whiteboard" : "coding",
      report: { decision: "HIRE" },
    })).map((payload) => ({ id: payload.id, payload }));
    await lobby(page);
    const { next, status } = paginationControls(page);
    const rows = page.locator("#attempt-history > li");
    for (const [selector, value] of [
      ["#progress-problem", EASY[0]],
      ["#progress-difficulty", "Easy"],
      ["#progress-language", "python"],
      ["#progress-duration", "30"],
      ["#progress-mode", "coding"],
    ]) {
      await next.click();
      assert.equal(await status.textContent(), "Page 2 of 3");
      await page.selectOption(selector, value);
      assert.equal(await status.textContent(), "Page 1 of 2");
      assert.equal(await rows.count(), 10);
      await page.selectOption(selector, "all");
    }
  },
);

for (const outcome of ["success", "failure"]) {
  lobbyTest(
    `pagination unlocks after a pending deletion ${outcome}`,
    async (page) => {
      session.recordingAvailable = true;
      reports = pagedEntries("locked", 21, () => ({
        report: { decision: "HIRE" },
      })).map((payload) => ({ id: payload.id, payload }));
      await lobby(page);
      const { size, previous, next, status } = paginationControls(page);
      const recordings = page.locator("#recording-history");
      await size.selectOption("5");
      await next.click();
      for (const control of [previous, next, size])
        assert.equal(await control.isDisabled(), false);
      let releaseDelete;
      const held = new Promise((resolve) => (releaseDelete = resolve));
      await page.route("**/api/reports/*", async (route) => {
        await held;
        if (outcome === "failure")
          await route.fulfill({ status: 500, body: "nope" });
        else await route.continue();
      });
      const requested = page.waitForRequest(
        (request) => request.method() === "DELETE",
      );
      page.once("dialog", (dialog) => dialog.accept());
      await page
        .locator("#attempt-history [data-delete-report]")
        .first()
        .click();
      await requested;
      try {
        for (const control of [previous, next, size])
          assert.equal(await control.isDisabled(), true);
        assert.equal(await recordings.getAttribute("inert"), "");
        assert.equal(await status.textContent(), "Page 2 of 5");
      } finally {
        releaseDelete();
      }
      await waitForEnabled(page, "#attempt-page-size");
      for (const control of [previous, next, size])
        assert.equal(await control.isDisabled(), false);
      assert.equal(await recordings.getAttribute("inert"), null);
      assert.equal(
        await status.textContent(),
        outcome === "success" ? "Page 2 of 4" : "Page 2 of 5",
      );
      assert.match(
        await page.locator("#report-delete-status").textContent(),
        outcome === "success"
          ? /report was deleted/
          : /Could not delete the report/,
      );
      await next.click();
      assert.equal(
        await status.textContent(),
        outcome === "success" ? "Page 3 of 4" : "Page 3 of 5",
      );
    },
  );
}

lobbyTest(
  "problem filter summary shows active difficulty when results are zero",
  async (page) => {
    const targetId = MEDIUM[0];
    await openSavedList(page, [targetId]);

    // Keep only Easy checked while the saved problem is Medium
    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    await setLevel(page, "Hard", false);

    // Only my list names the active difficulty when it hides saved problems
    await page.check("#problem-only-list");
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "No saved Easy problems match the current filters.",
    );

    // Re-enable Medium: the saved problem becomes visible again
    await setLevel(page, "Medium", true);
    assert.equal(
      await page.locator(`[data-problem="${targetId}"]`).isVisible(),
      true,
    );
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      "1 Easy or Medium problem in your list shown.",
    );
  },
);

lobbyTest(
  "problem filter summary includes restricted difficulty even when zero problems match",
  async (page) => {
    await lobby(page);
    await awaitReady(page);
    await openTopicFilter(page);

    const targetTitle = await page
      .locator(`[data-problem="${MEDIUM[0]}"] .problem-title`)
      .textContent();
    await page.fill("#problem-search", targetTitle);

    await setLevel(page, "Easy", true);
    await setLevel(page, "Medium", false);
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      `0 Easy problems matching scenario title "${targetTitle}" shown.`,
    );

    await setLevel(page, "Medium", true);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      `1 Easy or Medium problem matching scenario title "${targetTitle}" shown.`,
    );

    const noMatchTitle = "no-title-has-this-unique-phrase-404";
    await page.fill("#problem-search", noMatchTitle);
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      `0 Easy or Medium problems matching scenario title "${noMatchTitle}" shown.`,
    );

    await setLevel(page, "Hard", true);
    assert.equal(await page.locator(".problem-card:visible").count(), 0);
    assert.equal(
      await page.locator("#problem-filter-summary").textContent(),
      `0 problems matching scenario title "${noMatchTitle}" shown.`,
    );
  },
);

lobbyTest(
  "advanced settings collapse without resetting choices",
  async (page) => {
    await page.goto(base);
    await page.locator("#start:not([disabled])").waitFor();
    const advanced = page.locator("details.advanced-settings");
    assert.equal(await advanced.getAttribute("open"), null);
    await advanced.locator(":scope > summary").click();
    await page.locator("#enable-candidate-led").check();
    await page.locator("#editor-indent").selectOption("2");
    await advanced.locator(":scope > summary").click();
    await advanced.locator(":scope > summary").click();
    assert.equal(await page.locator("#enable-candidate-led").isChecked(), true);
    assert.equal(await page.locator("#editor-indent").inputValue(), "2");
    assert.equal(await page.locator(".setup-grid > .setup-panel").count(), 2);
    assert.equal(await page.locator(".practice-hero #start").count(), 1);
  },
);

lobbyTest("carry forward retains sharing while collapsed", async (page) => {
  reports = [focusedAttempt(EASY[0])];
  await lobby(page);
  const carry = page.locator("#carry-forward");
  assert.equal(await carry.getAttribute("open"), null);
  await carry.locator("summary").click();
  await page.locator("#practice-focus-share-input").check();
  await carry.locator("summary").click();
  assert.equal(await page.locator("#carry-forward-sharing").isVisible(), true);
  assert.equal(
    await page.locator("#practice-focus-share-input").isChecked(),
    true,
  );
  await page.click("#start");
  await page.waitForURL(/\/interview/);
  assert.equal(
    await page.evaluate(() =>
      sessionStorage.getItem("codetrial.sharedPracticeFocus"),
    ),
    "Test boundaries",
  );
});

lobbyTest(
  "setup disclosures remain usable at desktop and narrow widths",
  async (page) => {
    await lobby(page);
    assert.equal(await page.locator("#carry-forward").isVisible(), false);
    for (const width of [1448, 1024, 761, 760, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const advanced = page.locator(".advanced-settings");
      await advanced.locator(":scope > summary").click();
      assert.equal(await page.locator("#editor-indent").isVisible(), true);
      assert.equal(await page.locator("#start").isEnabled(), true);
      assert.deepEqual(
        await page.evaluate(() => [
          document.documentElement.scrollWidth,
          innerWidth,
        ]),
        [width, width],
      );
      const bounds = await page.locator(".setup-grid").evaluate((node) => ({
        columns: getComputedStyle(node).gridTemplateColumns.split(" ").length,
      }));
      assert.equal(bounds.columns, width > 760 ? 2 : 1);
      await advanced.locator(":scope > summary").click();
    }
  },
);

lobbyTest(
  "collapsed advanced settings preserve document selection and reveal missing consent",
  async (page) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await lobby(page);
    await page.locator(".advanced-settings > summary").click();
    await page.locator(".interview-context > summary").click();
    await page.fill("#profile-role", "Backend engineer");
    await page.fill("#grounding-jd", "Must know Rust");
    await page
      .locator('#grounding-choices input[data-group="requirements"]')
      .first()
      .check();
    await page.locator(".advanced-settings > summary").click();
    await page.click("#start");
    const error = page.locator("#grounding-error");
    await page.waitForFunction(
      () => document.activeElement.id === "grounding-error",
    );
    assert.match(await error.textContent(), /Agree/);
    const box = await error.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 812);
    await page.check("#grounding-consent");
    await page.locator(".advanced-settings > summary").click();
    await page.click("#start");
    await page.waitForURL(/\/interview/);
    assert.equal(
      new URL(page.url()).searchParams.get("role"),
      "Backend engineer",
    );
    assert.match(
      await page.evaluate(() =>
        sessionStorage.getItem("codetrial.interview-grounding.v1"),
      ),
      /Must know Rust/,
    );
  },
);

lobbyTest("hero text stays clear of Start with enlarged text", async (page) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await lobby(page);
  for (const fontSize of [24, 32]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}px`;
    }, fontSize);
    const bounds = await page.locator(".practice-intro").boundingBox();
    assert.ok(bounds && bounds.width > 0, JSON.stringify(bounds));
    const stackedAction = await page.locator(".hero-start").boundingBox();
    assert.ok(
      stackedAction && stackedAction.y >= bounds.y + bounds.height,
      JSON.stringify({ fontSize, bounds, stackedAction }),
    );
    const result = await page.locator(".practice-lead").evaluate((lead) => {
      const nodes = document.createTreeWalker(lead, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let measured = 0;
      let covered = 0;
      while (nodes.nextNode()) {
        const text = nodes.currentNode;
        for (let index = 0; index < text.length; index++) {
          if (!text.textContent[index].trim()) continue;
          range.setStart(text, index);
          range.setEnd(text, index + 1);
          for (const rect of range.getClientRects()) {
            const x = (rect.left + rect.right) / 2;
            const y = (rect.top + rect.bottom) / 2;
            if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) continue;
            measured++;
            if (document.elementFromPoint(x, y)?.closest("#start")) covered++;
          }
        }
      }
      return { measured, covered };
    });
    assert.ok(result.measured > 0);
    assert.equal(result.covered, 0, JSON.stringify(result));
  }
  await page.setViewportSize({ width: 1448, height: 1000 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "16px";
  });
  for (const width of [1280, 1448]) {
    await page.setViewportSize({ width, height: 1000 });
    const hero = await page.locator(".practice-hero").boundingBox();
    const intro = await page.locator(".practice-intro").boundingBox();
    const action = await page.locator(".hero-start").boundingBox();
    const start = await page.locator("#start").boundingBox();
    assert.ok(hero && intro && action && start);
    assert.equal(action.width, 320, JSON.stringify({ width, action }));
    assert.equal(start.width, 320);
    const badge = await page.locator(".practice-badge").boundingBox();
    assert.ok(badge && badge.width < hero.width / 2);
    assert.ok(
      Math.abs(hero.x + hero.width - action.x - action.width) < 1,
      JSON.stringify({ width, hero, action }),
    );
    assert.ok(
      Math.abs(intro.width - (hero.width - 320 - 32)) < 1,
      JSON.stringify({ width, hero, intro }),
    );
  }
});
