// Run with: node --test tests/browser/*.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  clearReportHistory,
  deleteReport,
  historyKey,
  readDeviceHistory,
  readLocalHistory,
  readReviewHistory,
  renameLocalHistory,
  reportIsPersisted,
  resolveHistoryProblemIds,
  reviewHistoryKey,
  saveReportHistory,
  withLocalCode,
} from "../../web/history.js";
import { compareCategoryAttempt } from "../../web/practice-insights.js";
import { needsPageMap, normalizeProgressEntries } from "../../web/progress.js";
import {
  categoryComparisonMarkup,
  reportMarkdown,
  reportSaveStatus,
} from "../../web/render.js";
import {
  assertIncludesCompact,
  functionBody,
  memoryStorage,
  response,
  root,
} from "./source.js";
import { reportsDeadline, within } from "../../web/request.js";

const web = join(root, "web");
const read = (name) => readFileSync(join(web, name), "utf8");
// Written out, not imported from `web/history.js`: the tests pin the limits
// rather than follow them, so changing either one has to fail here.
const REVIEW_HISTORY_CAP = 500;
const REVIEW_HISTORY_BYTES = 164 * 1024;

test("lobby exposes signed in and signed out account hooks", () => {
  const page = read("index.html");
  const script = read("app.js");

  for (const id of [
    "account-status",
    "github-login",
    "login-link",
    "logout",
    "history-header",
    "history",
    "delete-reports",
    "report-delete-status",
  ]) {
    assert.match(page, new RegExp(`id="${id}"`), `index.html must keep #${id}`);
  }
  assert.match(script, /fetch\("\/api\/login", \{/);
  assert.ok(
    script.includes('replace(/^@+/, "")'),
    "GitHub username entry accepts a leading @ handle",
  );
  assert.doesNotMatch(script, /window\.location\.href = "\/api\/login"/);
  assert.match(script, /fetchJson\("\/api\/session"\)/);
  assert.match(script, /fetchJson\("\/api\/reports"\)/);
  assert.match(script, /readDeviceHistory\(\)/);
  assert.match(
    script,
    /clearReportHistory\(\{\s*account: accountHistory,\s*login: progressLogin,/,
  );
  assert.match(
    script,
    /setStartGate\(true\)/,
    "GitHub username must gate interview start when required",
  );
});

test("interview history routes through the shared persistence helper", () => {
  const script = read("interview.js");
  const saveHistory = functionBody(script, "saveHistory");

  // Named, not the whole import list: interview.js also takes the id generator
  // from this module, and pinning the exact list made adding that a test
  // failure about wiring the test does not care about.
  assert.match(
    script,
    /import \{[^}]*\bsaveReportHistory\b[^}]*\} from "\.\/history\.js"/,
  );
  assert.match(
    saveHistory,
    /await saveReportHistory\(entry,\s*\{\s*persistAccount:\s*!state\.isGuest,\s*\}\)/,
  );
  assert.match(saveHistory, /reportIsPersisted\(result\)/);
  assert.match(saveHistory, /state\.reportPersisted = true/);
  for (const name of ["receiveReport", "showReport"]) {
    const body = functionBody(script, name);
    assert.match(body, /renderReport\(\)/);
    // An agent report also waits on its receipt before Done may navigate.
    const awaited = body.search(/await (saving|Promise\.all\(\[saving\b)/);
    assert.ok(awaited !== -1, `${name} awaits the history save`);
    assert.match(
      body,
      /renderReportSaveStatus\(await saving\)|await Promise\.all\(\[saving, flushed\]\)[\s\S]*renderReportSaveStatus\(/,
    );
    assert.ok(body.indexOf("renderReport()") < awaited);
  }
  assert.match(functionBody(script, "renderReport"), /saveResult: null/);
  assert.match(
    functionBody(script, "renderReportSaveStatus"),
    /querySelector\("#done"\)\.disabled = state\.downloadingReport/,
  );
  assert.match(
    functionBody(script, "renderReport"),
    /nodes\.ending\.hidden = true/,
  );
});

test("only a report copy available to Past attempts counts as persisted", () => {
  assert.equal(reportIsPersisted({ local: "saved", account: "failed" }), true);
  assert.equal(reportIsPersisted({ local: "failed", account: "saved" }), true);
  assert.equal(
    reportIsPersisted({ local: "failed", account: "skipped" }),
    false,
  );
  assert.equal(
    reportIsPersisted({ local: "failed", account: "failed" }),
    false,
  );
  assert.equal(reportIsPersisted(null), false);
});

test("Past attempts reuse the shared report renderers", () => {
  const app = read("app.js");

  assert.match(functionBody(app, "renderAttemptHistory"), /reportMarkup\(/);
  assert.match(functionBody(app, "downloadSavedReport"), /reportMarkdown\(/);
});

test("a completed test run keeps the round lock", () => {
  const interview = read("interview.js");

  // A finished test run hands the runner back through the same guard
  // everything else does, so it cannot give the editor and the runner back
  // during the behavioral round that has retired them.
  assert.match(
    functionBody(interview, "runTests"),
    /updateRunAvailability\(\)/,
  );
  // Asserted as two facts rather than one spelling: the guard is `codingClosed`
  // itself now, not a DOM attribute that happens to track it.
  const updateRunAvailability = functionBody(
    interview,
    "updateRunAvailability",
  );
  assert.match(updateRunAvailability, /codingClosed\(\)/);
  assert.match(
    updateRunAvailability,
    /!languages\.includes\(state\.language\)/,
  );
  assert.match(
    functionBody(interview, "codingClosed"),
    /frameworkRound === "behavioral" \|\| state\.phase !== "live"/,
  );
});

test("the lobby offers an editor or a whiteboard and carries the choice into the room", () => {
  const lobby = read("index.html");
  const app = read("app.js");
  const page = read("interview.html");
  const interview = read("interview.js");

  // The mode the lobby offers is which surface the interview is held on, and
  // that is the only thing it may be. The practice/scored split this replaced
  // was a choice on screen about how hard the interview counted, and a stray
  // button is exactly how it would come back, so the values are asserted
  // rather than the attribute's absence.
  assert.deepEqual(
    [...lobby.matchAll(/data-mode="([^"]*)"/g)].map((match) => match[1]),
    ["coding", "whiteboard"],
  );
  // Both ends of the link, since the payload line below holds whatever `mode`
  // is: dropping either one leaves every whiteboard interview running as a
  // coding interview with this test still green.
  assert.match(app, /destination\.searchParams\.set\("mode", mode\)/);
  assert.match(interview, /modeIsWhiteboard\(params\.get\("mode"\)\)/);
  // Selection policy is separate from the coding/whiteboard surface. Neither
  // selection mode offers the old scored/coached assessment switch.
  assert.doesNotMatch(app + lobby + interview, /"scored"/);
  assert.match(interview, /interviewMode: mode/);
  // The two coaching controls went with the mode that gated them.
  assert.doesNotMatch(interview, /retryPractice/);
  // Nothing moves the deadline once it is set.
  assert.doesNotMatch(interview + read("lib.js"), /resumeDeadline/);
  assert.doesNotMatch(interview, /practiceGuide/);
  // One framework on screen at a time, ticked from what the interviewer banks,
  // and an offer that leaves on its own while the candidate is waiting on Jim.
  assert.match(page, /id="framework-progress"/);
  assert.match(page, /id="framework-hint"/);
  // Centred over the page, and inert on the way past: it can appear while the
  // candidate is typing, so it must not take focus or swallow a click.
  const css = read("styles.css");
  // Centred by the same rule the ending overlay uses, differing only where it
  // means to. Asserted as composition rather than as a second copy of the
  // positioning, because a duplicate block is what painted a border around the
  // whole viewport: only the properties the later rule named were overridden.
  assert.match(page, /class="overlay framework-hint"/);
  assert.match(css, /\.overlay \{[^}]*position: fixed;/s);
  assert.equal(
    css.match(/^\.framework-hint \{/gm).length,
    1,
    "a second rule block overrides only part of the first",
  );
  // It must paint nothing: the page behind it is what the candidate is being
  // asked about, and the card is bounded so it cannot fill the screen.
  assert.match(
    css,
    /\.framework-hint \{[^}]*background: none;[^}]*pointer-events: none;/s,
  );
  assert.match(css, /\.framework-hint-card \{[^}]*max-height: 70dvh;/s);
  assert.match(css, /\.framework-hint-card \{[^}]*max-width: min\(/s);
  assert.doesNotMatch(interview, /showModal\(\)/);
  assert.match(interview, /frameworkHintBody\.innerHTML/);
  assert.match(interview, /<caption>\$\{escapeHtml\(framework\.name\)\}/);
  assert.doesNotMatch(interview, /frameworkBriefing/);
  assert.doesNotMatch(interview, /Two shapes fit this interview/);
  assert.doesNotMatch(page, /REACTO: Repeat/);
  assertIncludesCompact(
    interview,
    'message.type === "framework_state" && Array.isArray(message.phases)',
  );
  assert.match(interview, /frameworkRound = "behavioral"/);
  assert.match(
    interview,
    /globalThis\.setTimeout\(\(\) => \{\s*nodes\.frameworkHint\.hidden = true;/,
  );
  assertIncludesCompact(
    interview,
    "...(namedDuration ? { durationMin } : {}), interviewId, interviewLoop, interviewMode: mode, ...(!whiteboard ? { language: state.language } : {}), interviewProfile, ...(interviewGrounding",
  );
  assertIncludesCompact(
    interview,
    "durationMin, interviewLoop, interviewMode: mode, report, ...(marks.length > 0 && { unclearLines: marks }),",
  );
});

test("interview loop is explicit, budgeted, gated, and carried into artifacts", () => {
  const lobby = read("index.html");
  const app = read("app.js");
  const page = read("interview.html");
  const interview = read("interview.js");
  assert.match(lobby, /data-loop="coding_only"/);
  assert.match(
    lobby,
    /data-loop="coding_behavioral"[^>]*class="[^"]*selected|class="[^"]*selected"[^>]*data-loop="coding_behavioral"/,
  );
  assert.match(app, /let interviewLoop = "coding_behavioral"/);
  assert.match(app, /destination\.searchParams\.set\("loop", interviewLoop\)/);
  assert.match(page, /id="round-plan-summary"/);
  assertIncludesCompact(
    interview,
    'behavioralMinutes = interviewLoop === "coding_behavioral" ? Math.min(8, durationMin) : 0',
  );
  assertIncludesCompact(
    interview,
    'type: "round_transition", round: "behavioral"',
  );
  assertIncludesCompact(
    interview,
    'recordReplay("lifecycle", { state: "round_reserve_started"',
  );
  assert.match(interview, /message\.type === "round_state"/);
  assert.match(interview, /nodes\.editor\.disabled = true/);
  assert.match(interview, /state: "rounds_final"/);
});

test("optional interview profile is accessible, bounded, and omitted when blank", () => {
  const lobby = read("index.html");
  const app = read("app.js");
  const interview = read("interview.js");
  assert.match(lobby, /<summary>Optional interview context<\/summary>/);
  assert.match(
    lobby,
    /<fieldset>[\s\S]*<legend>Tailor the behavioral question<\/legend>/,
  );
  for (const id of [
    "profile-role",
    "profile-seniority",
    "profile-company",
    "practice-focus-share",
    "practice-focus-share-input",
  ]) {
    assert.match(lobby, new RegExp(`id="${id}"`));
  }
  assert.match(lobby, /id="profile-role"[^>]*maxlength="80"/);
  assert.match(lobby, /id="profile-company"[^>]*maxlength="80"/);
  for (const value of [
    "intern",
    "junior",
    "mid",
    "senior",
    "staff",
    "manager",
  ]) {
    assert.match(lobby, new RegExp(`<option value="${value}">`));
  }
  assert.match(
    app,
    /if \(profile\.role\) destination\.searchParams\.set\("role", profile\.role\)/,
  );
  assertIncludesCompact(
    app,
    'if (profile.seniority) destination.searchParams.set("seniority", profile.seniority)',
  );
  assertIncludesCompact(
    app,
    'if (profile.targetCompany) destination.searchParams.set("company", profile.targetCompany)',
  );
  assert.match(interview, /const interviewProfile = \{/);
  // The focus travels in session storage, never the address bar.
  assert.match(
    app,
    /const tabStorage = storageArea\("sessionStorage"\)[\s\S]*storeSharedFocus\(tabStorage, focus\?\.weakness \?\? null\)/,
  );
  assert.doesNotMatch(app, /searchParams\.set\("focus"/);
  assert.match(interview, /practiceFocus: consumeSharedFocus\(tabStorage\)/);
});

test("document grounding is explicit, clearable, ephemeral, and absent from saved artifacts", () => {
  const lobby = read("index.html");
  const app = read("app.js");
  const panel = read("grounding-panel.js");
  const interview = read("interview.js");
  for (const id of [
    "grounding-jd",
    "grounding-resume",
    "grounding-choices",
    "grounding-consent",
    "grounding-clear",
    "grounding-error",
  ]) {
    assert.match(lobby, new RegExp(`id="${id}"`));
  }
  // A pasted JD that the browser restored on returning to the page would show
  // text with no snippets read from it, and outlive the tab it was given in.
  assert.match(lobby, /id="grounding-jd"[^>]*autocomplete="off"/);
  // A browser's enhanced spell check sends what it checks to a server.
  assert.match(lobby, /id="grounding-jd"[^>]*spellcheck="false"/);
  assert.match(
    lobby,
    /Send\s+only\s+my\s+selected\s+snippets\s+to\s+the\s+AI\s+interviewer\./,
  );
  assert.match(
    panel,
    /nodes\.groundingClear\.addEventListener\("click", clearGrounding\)/,
  );
  assert.match(
    app,
    /const tabStorage = storageArea\("sessionStorage"\)[\s\S]*storeGroundingPacket\(tabStorage, packet\)/,
  );
  assert.match(interview, /consumeGroundingPacket\(tabStorage\)/);
  const savedArtifacts = [
    read("history.js"),
    read("replay-feed.js"),
    functionBody(interview, "saveHistory"),
  ];
  for (const source of savedArtifacts) {
    assert.doesNotMatch(source, /interviewGrounding/);
    assert.doesNotMatch(source, /practiceFocus/);
  }
});

test("report history writes local storage before account sync", async () => {
  const storage = memoryStorage();
  const entry = {
    id: "r1",
    problemId: "two-sum",
    report: { decision: "HIRE" },
  };
  let releaseSession;
  const session = new Promise((resolve) => {
    releaseSession = () => resolve(response({ signedIn: true }));
  });
  const posts = [];
  const saved = saveReportHistory(entry, {
    storage,
    fetcher: async (url, options) => {
      if (url === "/api/session") return session;
      posts.push({ url, options });
      return response({ id: "r1" });
    },
  });

  assert.equal(JSON.parse(storage.getItem(historyKey))[0].id, "r1");
  assert.deepEqual(posts, []);

  releaseSession();
  assert.deepEqual(await saved, { local: "saved", account: "saved" });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "/api/reports");
  assert.equal(posts[0].options.method, "POST");
});

test("a report saved again under its id replaces the earlier copy", async () => {
  const storage = memoryStorage();
  const fetcher = async () => response({ signedIn: false });
  await saveReportHistory(
    { id: "older", problemId: "two-sum", report: { decision: "HIRE" } },
    { storage, fetcher },
  );
  for (const summary of ["provisional failure", "regenerated"]) {
    await saveReportHistory(
      {
        id: "interview-report",
        problemId: "two-sum",
        report: { incomplete: summary !== "regenerated", summary },
      },
      { storage, fetcher },
    );
  }
  for (const rows of [readLocalHistory(storage), readReviewHistory(storage)]) {
    assert.deepEqual(
      rows.map((row) => row.id),
      ["interview-report", "older"],
    );
    assert.equal(rows[0].report.summary, "regenerated");
  }
});

test("account saves of one report id land in the order they were made", async () => {
  const posted = [];
  let releaseFirst;
  const firstSession = new Promise((resolve) => {
    releaseFirst = () => resolve(response({ signedIn: true }));
  });
  let sessions = 0;
  const fetcher = async (url, options) => {
    if (url === "/api/session")
      return ++sessions === 1 ? firstSession : response({ signedIn: true });
    posted.push(JSON.parse(options.body).report.summary);
    return response({ id: "same" });
  };
  const entry = (summary) => ({
    id: "same",
    problemId: "two-sum",
    report: { incomplete: true, summary },
  });
  const provisional = saveReportHistory(entry("provisional"), {
    storage: memoryStorage(),
    fetcher,
  });
  const final = saveReportHistory(entry("final"), {
    storage: memoryStorage(),
    fetcher,
  });
  // The second save's own session check would answer at once; it still waits.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(posted, []);
  releaseFirst();
  assert.deepEqual(await provisional, { local: "saved", account: "saved" });
  assert.deepEqual(await final, { local: "saved", account: "saved" });
  assert.deepEqual(posted, ["provisional", "final"]);
});

test("review inputs survive the full-report cap", async () => {
  const storage = memoryStorage();
  for (let index = 0; index < 21; index += 1) {
    await saveReportHistory(
      {
        problemId: `problem-${index}`,
        date: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        report: {
          decision: index === 0 ? "NO_HIRE" : "HIRE",
          incomplete: false,
          improvementPlan: [],
        },
      },
      { storage, fetcher: async () => response({ signedIn: false }) },
    );
  }
  assert.equal(readLocalHistory(storage).length, 20);
  const reviews = readReviewHistory(storage);
  assert.equal(reviews.length, 21);
  assert.equal(reviews.at(-1).problemId, "problem-0");
  const { id, ...oldest } = reviews.at(-1);
  assert.equal(typeof id, "string");
  assert.deepEqual(oldest, {
    problemId: "problem-0",
    date: "2026-01-01T00:00:00Z",
    report: { decision: "NO_HIRE", incomplete: false, improvementPlan: [] },
  });
});

test("final code stays in the short history and out of reviews and the account", async () => {
  // Ten kilobytes each, so twenty-one of them would not fit the review budget:
  // a review store that kept the code would also hold fewer attempts.
  const code = (index) => `// attempt ${index}\n${"x".repeat(10_000)}`;
  const run = async (withCode) => {
    const storage = memoryStorage();
    const posted = [];
    const fetcher = async (url, options) => {
      if (url === "/api/session") return response({ signedIn: true });
      posted.push(JSON.parse(options.body));
      return response({ id: "saved" });
    };
    for (let index = 0; index < 21; index += 1) {
      const entry = {
        id: `attempt-${index}`,
        problemId: "two-sum",
        date: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        report: { decision: "HIRE" },
      };
      if (withCode) entry.code = code(index);
      await saveReportHistory(entry, { storage, fetcher });
    }
    return { storage, posted };
  };
  const kept = await run(true);
  const plain = await run(false);

  const history = readLocalHistory(kept.storage);
  assert.equal(history.length, 20);
  assert.deepEqual(
    history.map((row) => row.code),
    Array.from({ length: 20 }, (_, index) => code(20 - index)),
  );
  assert.equal(
    kept.storage.getItem(reviewHistoryKey),
    plain.storage.getItem(reviewHistoryKey),
  );
  assert.equal(readReviewHistory(kept.storage).length, 21);
  assert.equal(kept.posted.length, 21);
  assert.deepEqual(kept.posted, plain.posted);
});

test("leaving the code out keeps every other stored field, __proto__ included", async () => {
  const storage = memoryStorage();
  const posted = [];
  const fetcher = async (url, options) => {
    if (url === "/api/session") return response({ signedIn: true });
    posted.push(options.body);
    return response({ id: "saved" });
  };
  // Parsed, as a stored row is, so `__proto__` is an own field of it.
  const entry = JSON.parse(
    '{"id":"odd","problemId":"two-sum","__proto__":{"kept":true},"code":"x","report":{"decision":"HIRE"}}',
  );
  await saveReportHistory(entry, { storage, fetcher });
  const expected =
    '{"id":"odd","problemId":"two-sum","__proto__":{"kept":true},"report":{"decision":"HIRE"}}';
  assert.equal(storage.getItem(reviewHistoryKey), `[${expected}]`);
  assert.deepEqual(posted, [expected]);
});

test("a rebuilt review history keeps the local-storage budget", () => {
  const storage = memoryStorage();
  storage.setItem(
    historyKey,
    JSON.stringify(
      Array.from({ length: 20 }, (_, index) => ({
        problemId: `problem-${index}`,
        report: { summary: "x".repeat(20_000) },
      })),
    ),
  );
  const reviews = readReviewHistory(storage);
  assert.ok(
    reviews.length < 20,
    "oversized full reports cannot bypass the review budget",
  );
  assert.ok(
    new TextEncoder().encode(storage.getItem(reviewHistoryKey)).length <=
      REVIEW_HISTORY_BYTES,
  );
});

test("a rebuilt review history remains readable when storage is read-only", () => {
  const entries = [{ id: "readable", problemId: "two-sum" }];
  const storage = {
    getItem: (key) => (key === historyKey ? JSON.stringify(entries) : null),
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.deepEqual(readReviewHistory(storage), entries);
});

test("device history is empty when local storage access is forbidden", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      throw new Error("forbidden");
    },
  });
  try {
    assert.deepEqual(readDeviceHistory(), []);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});

function refusedOnce(memory, refusedKey) {
  let failed = false;
  return {
    getItem(key) {
      if (key === refusedKey && !failed) {
        failed = true;
        throw new Error("temporary read failure");
      }
      return memory.getItem(key);
    },
    setItem: (key, value) => memory.setItem(key, value),
  };
}

test("a failed review read still omits code and oversized reports", () => {
  const memory = memoryStorage();
  const rows = [
    { id: "large", report: { summary: "x".repeat(200_000) } },
    { id: "recent", code: "return 1;" },
  ];
  memory.setItem(historyKey, JSON.stringify(rows));
  const storage = refusedOnce(memory, reviewHistoryKey);
  assert.deepEqual(readReviewHistory(storage), [{ id: "recent" }]);
  assert.equal(memory.getItem(reviewHistoryKey), null);
  assert.deepEqual(readLocalHistory(memory), rows);
});

test("a failed review read leaves older attempts available on retry", () => {
  for (const length of [21, 100]) {
    const entries = Array.from({ length }, (_, id) => ({ id }));
    const memory = memoryStorage();
    memory.setItem(historyKey, JSON.stringify(entries.slice(0, 20)));
    memory.setItem(reviewHistoryKey, JSON.stringify(entries));
    const storage = refusedOnce(memory, reviewHistoryKey);
    assert.deepEqual(readDeviceHistory(storage), entries.slice(0, 20));
    assert.deepEqual(readDeviceHistory(storage), entries);
  }
});

test("a failed review read during a save defers the merge", async () => {
  const entries = Array.from({ length: 21 }, (_, id) => ({ id }));
  const memory = memoryStorage();
  memory.setItem(historyKey, JSON.stringify(entries.slice(0, 20)));
  memory.setItem(reviewHistoryKey, JSON.stringify(entries));
  const storage = refusedOnce(memory, reviewHistoryKey);
  const options = {
    storage,
    fetcher: async () => response({ signedIn: false }),
  };
  const saved = await saveReportHistory({ id: 21 }, options);
  assert.equal(saved.local, "saved");
  assert.deepEqual(readReviewHistory(storage), entries);
  assert.deepEqual(readDeviceHistory(storage), [{ id: 21 }, ...entries]);
  await saveReportHistory({ id: 22 }, options);
  assert.deepEqual(readReviewHistory(storage), [
    { id: 22 },
    { id: 21 },
    ...entries,
  ]);
});

test("a failed review read on a quota retry restores saved code", async () => {
  const memory = memoryStorage();
  const earlier = { id: "earlier", code: "return 1;" };
  const latest = { id: "latest", code: "return 2;" };
  memory.setItem(historyKey, JSON.stringify([earlier]));
  memory.setItem(reviewHistoryKey, JSON.stringify([earlier]));
  const retry = refusedOnce(memory, reviewHistoryKey);
  let writes = 0;
  const storage = {
    getItem: (key) => (writes ? retry : memory).getItem(key),
    setItem(key, value) {
      if (key === reviewHistoryKey) {
        writes += 1;
        if (writes === 1) throw new Error("quota");
      }
      memory.setItem(key, value);
    },
  };
  const saved = await saveReportHistory(latest, {
    storage,
    fetcher: async () => response({ signedIn: false }),
  });
  assert.equal(saved.local, "saved");
  assert.equal(writes, 1);
  assert.deepEqual(readLocalHistory(memory), [latest, earlier]);
  assert.deepEqual(readReviewHistory(memory), [earlier]);
});

test("rebuilt reviews can take the space needed to restore code", async () => {
  const latest = { id: "latest", code: "x" };
  const previous = Array.from({ length: 20 }, (_, id) => ({ id }));
  previous[0].code = "y";
  const report = [
    { id: latest.id },
    ...previous.slice(0, 19).map(({ id }) => ({ id })),
  ];
  // Dropping older code lets the rebuilt list fit, but adding the rolled
  // attempt still exceeds the quota. The next read fails without any code.
  const quota = JSON.stringify([latest, ...report.slice(1)]).length;
  const { memory, storage } = quotaStorage(
    quota + JSON.stringify(report).length,
  );
  memory.setItem(historyKey, JSON.stringify(previous));
  const retry = refusedOnce(storage, reviewHistoryKey);
  const saved = await saveReportHistory(latest, {
    storage: {
      ...storage,
      getItem(key) {
        const rebuilt = memory.getItem(reviewHistoryKey);
        return (rebuilt ? retry : storage).getItem(key);
      },
    },
    fetcher: async () => response({ signedIn: false }),
  });
  assert.deepEqual(readLocalHistory(memory), report);
  assert.deepEqual(JSON.parse(memory.getItem(reviewHistoryKey)), report);
  assert.equal(saved.local, "partial");
  assert.ok(reportIsPersisted(saved));
  assert.match(reportSaveStatus(saved).message, /code could not be restored/);
  assert.match(
    reportSaveStatus({ ...saved, account: "saved" }).message,
    /your account.*code could not be restored/,
  );
});

test("the lobby still shows reviews when the short history read fails", () => {
  const memory = memoryStorage();
  const entries = [{ id: "review" }];
  memory.setItem(reviewHistoryKey, JSON.stringify(entries));
  assert.deepEqual(readDeviceHistory(refusedOnce(memory, historyKey)), entries);
});

test("a refused short read leaves the legacy review id for its twin", () => {
  const memory = memoryStorage();
  const review = { problemId: "old", score: 7, at: 123 };
  const attempt = { ...review, id: "X" };
  memory.setItem(historyKey, JSON.stringify([attempt]));
  memory.setItem(reviewHistoryKey, JSON.stringify([review]));
  const storage = refusedOnce(memory, historyKey);
  assert.deepEqual(readDeviceHistory(storage), [review]);
  assert.deepEqual(readReviewHistory(memory), [review]);
  assert.deepEqual(readDeviceHistory(storage), [attempt]);
  assert.deepEqual(readReviewHistory(memory), [attempt]);
});

test("a save merges the short list it wrote when reviews are missing", async () => {
  const memory = memoryStorage();
  const rows = Array.from({ length: 20 }, (_, id) => ({ id }));
  memory.setItem(historyKey, JSON.stringify(rows));
  const storage = {
    ...memory,
    getItem(key) {
      if (key === historyKey && memory.getItem(reviewHistoryKey) != null)
        throw new Error("read refused after rebuilding reviews");
      return memory.getItem(key);
    },
  };
  await saveReportHistory(
    { id: 20 },
    { storage, fetcher: async () => response({ signedIn: false }) },
  );
  assert.deepEqual(readReviewHistory(memory), [{ id: 20 }, ...rows]);
});

test("a refused short history read defers rebuilding missing reviews", () => {
  const memory = memoryStorage();
  const entries = [{ id: "old" }];
  memory.setItem(historyKey, JSON.stringify(entries));
  const storage = refusedOnce(memory, historyKey);
  assert.deepEqual(readDeviceHistory(storage), entries);
  assert.equal(memory.getItem(reviewHistoryKey), null);
  assert.deepEqual(readReviewHistory(storage), entries);
});

test("a refused short history read preserves the previous deferred save", async () => {
  const memory = memoryStorage();
  const fetcher = async () => response({ signedIn: false });
  const earlier = { id: "earlier", code: "return 1;" };
  const deferred = { id: "deferred", code: "return 2;" };
  memory.setItem(historyKey, JSON.stringify([earlier]));
  const first = await saveReportHistory(deferred, {
    storage: refusedOnce(memory, reviewHistoryKey),
    fetcher,
  });
  assert.equal(first.local, "saved");
  const next = await saveReportHistory(
    { id: "next" },
    {
      storage: refusedOnce(memory, historyKey),
      fetcher,
    },
  );
  assert.equal(next.local, "failed");
  assert.deepEqual(readLocalHistory(memory), [deferred, earlier]);
});

test("a deferred review merge keeps the attempt displaced at rollover", async () => {
  const memory = memoryStorage();
  memory.setItem(reviewHistoryKey, "[]");
  const storage = {
    getItem(key) {
      if (key === reviewHistoryKey) throw new Error("read failed");
      return memory.getItem(key);
    },
    setItem: (key, value) => memory.setItem(key, value),
  };
  const fetcher = async () => response({ signedIn: false });
  for (let id = 1; id <= 20; id++) {
    await saveReportHistory({ id }, { storage, fetcher });
  }
  assert.deepEqual(readReviewHistory(memory), []);
  await saveReportHistory({ id: 21 }, { storage: memory, fetcher });
  assert.deepEqual(
    readReviewHistory(memory),
    Array.from({ length: 21 }, (_, index) => ({ id: 21 - index })),
  );
});

test("malformed review JSON is rebuilt from the short history", () => {
  const storage = memoryStorage();
  const entries = [{ id: "recent" }];
  storage.setItem(historyKey, JSON.stringify(entries));
  storage.setItem(reviewHistoryKey, "{");
  assert.deepEqual(readDeviceHistory(storage), entries);
  assert.deepEqual(JSON.parse(storage.getItem(reviewHistoryKey)), entries);
});

test("the device history keeps what the review budget dropped, once", () => {
  const storage = memoryStorage();
  const entries = Array.from({ length: 20 }, (_, index) => ({
    id: `attempt-${index}`,
    problemId: `problem-${index}`,
    report: { summary: "x".repeat(20_000) },
  }));
  storage.setItem(historyKey, JSON.stringify(entries));
  assert.ok(
    readReviewHistory(storage).length < 20,
    "the budget has to drop some of these",
  );
  assert.deepEqual(readDeviceHistory(storage), entries);
});

test("legacy attempts receive distinct stable ids across both stores", () => {
  const storage = memoryStorage();
  const date = "2026-01-01T00:00:00Z";
  const history = [
    { problemId: "renamed-a", date, report: { decision: "HIRE" } },
  ];
  const reviews = [
    { problemId: "published-a", date, report: { decision: "HIRE" } },
    { problemId: "problem-b", date, report: { decision: "HIRE" } },
  ];
  storage.setItem(historyKey, JSON.stringify(history));
  storage.setItem(reviewHistoryKey, JSON.stringify(reviews));

  const merged = readDeviceHistory(storage);
  const savedHistory = readLocalHistory(storage);
  const savedReviews = readReviewHistory(storage);
  assert.equal(merged.length, 2);
  assert.notEqual(
    merged[0].id,
    merged[1].id,
    "same-date attempts share no identity",
  );
  assert.equal(
    savedHistory[0].id,
    savedReviews[0].id,
    "a partially renamed copy keeps one identity",
  );
  assert.notEqual(savedReviews[0].id, savedReviews[1].id);
  assert.deepEqual(
    readDeviceHistory(storage),
    merged,
    "the assigned ids survive another read",
  );
});

test("legacy id migration leaves a full review store intact", () => {
  const reviews = Array.from({ length: 30 }, (_, index) => ({
    problemId: `problem-${index}`,
    report: { summary: "" },
  }));
  const encoder = new TextEncoder();
  const serialized = () => JSON.stringify(reviews);
  reviews[0].report.summary = "x".repeat(
    REVIEW_HISTORY_BYTES - encoder.encode(serialized()).length - 1,
  );

  const memory = memoryStorage();
  memory.setItem(historyKey, "[]");
  const stored = serialized();
  memory.setItem(reviewHistoryKey, stored);
  let writes = 0;
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      if (key === reviewHistoryKey) writes += 1;
      memory.setItem(key, value);
    },
  };

  const migrated = readDeviceHistory(storage);
  assert.equal(migrated.length, reviews.length);
  assert.ok(migrated.every((entry) => typeof entry.id === "string"));
  assert.equal(writes, 0, "migration does not rewrite an over-budget store");
  assert.equal(memory.getItem(reviewHistoryKey), stored);
});

test("device history survives an origin without crypto.randomUUID", () => {
  // `crypto.randomUUID` exists only in a secure context, so on an http:// origin
  // it is undefined. Assigning ids to pre-id rows must not depend on it: the
  // throw used to reach readDeviceHistory's catch, which answered with no
  // history, and the next save then rebuilt the review store from nothing.
  const storage = memoryStorage();
  const rows = [
    {
      problemId: "two-sum",
      date: "2026-01-01T00:00:00Z",
      report: { decision: "HIRE" },
    },
  ];
  storage.setItem(historyKey, JSON.stringify(rows));
  storage.setItem(reviewHistoryKey, JSON.stringify(rows));

  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {},
  });
  try {
    const merged = readDeviceHistory(storage);
    assert.equal(merged.length, 1, "the attempt is still reachable");
    assert.equal(
      typeof merged[0].id,
      "string",
      "and it was given an id anyway",
    );
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else delete globalThis.crypto;
  }
});

test("a report the review store refuses is still saved on this device", async () => {
  const memory = memoryStorage();
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      if (key === reviewHistoryKey) throw new Error("quota");
      memory.setItem(key, value);
    },
  };
  // Code on every save: a refusal the code did not cause must not take it,
  // from this report or from the one saved before it.
  for (const id of ["earlier", "only-local"]) {
    const saved = await saveReportHistory(
      {
        id,
        problemId: "two-sum",
        code: `return "${id}";`,
        report: { decision: "HIRE" },
      },
      {
        storage,
        fetcher: async () => response({ signedIn: false }),
      },
    );
    assert.equal(saved.local, "saved");
  }
  assert.deepEqual(
    readLocalHistory(memory).map((entry) => [entry.id, entry.code]),
    [
      ["only-local", 'return "only-local";'],
      ["earlier", 'return "earlier";'],
    ],
  );
});

test("the first review write that lands keeps the attempt the history drops", async () => {
  const memory = memoryStorage();
  let refusing = true;
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      if (refusing && key === reviewHistoryKey) throw new Error("quota");
      memory.setItem(key, value);
    },
  };
  for (let index = 0; index <= 20; index += 1) {
    refusing = index < 20;
    await saveReportHistory(
      { id: `attempt-${index}`, report: { decision: "HIRE" } },
      { storage, fetcher: async () => response({ signedIn: false }) },
    );
  }
  assert.equal(readLocalHistory(memory).length, 20);
  assert.deepEqual(
    readDeviceHistory(memory).map((entry) => entry.id),
    Array.from({ length: 21 }, (_, back) => `attempt-${20 - back}`),
  );
});

test("an attempt from before ids is archived as it rolls off the history", async () => {
  const storage = memoryStorage();
  const saved = Array.from({ length: 20 }, (_, index) => ({
    problemId: `p-${index}`,
    date: "2026-01-01",
    report: { decision: "HIRE", index },
  }));
  storage.setItem(historyKey, JSON.stringify(saved));
  for (const id of ["new", "newer"])
    await saveReportHistory(
      { id, report: { decision: "HIRE" } },
      { storage, fetcher: async () => response({ signedIn: false }) },
    );
  assert.deepEqual(
    readDeviceHistory(storage).map((entry) => entry.problemId ?? entry.id),
    ["newer", "new", ...saved.map((row) => row.problemId)],
  );
});

test("a rolled attempt from before ids pairs with its archived copy without code", async () => {
  const storage = memoryStorage();
  const old = { problemId: "old", report: { decision: "HIRE" } };
  const newer = Array.from({ length: 19 }, (_, index) => ({
    id: `kept-${index}`,
    report: { decision: "HIRE" },
  }));
  storage.setItem(
    historyKey,
    JSON.stringify([...newer, { ...old, code: "return 1;" }]),
  );
  storage.setItem(reviewHistoryKey, JSON.stringify([...newer, old]));
  await saveReportHistory(
    { id: "new", report: { decision: "HIRE" } },
    { storage, fetcher: async () => response({ signedIn: false }) },
  );
  assert.deepEqual(
    readDeviceHistory(storage).map((entry) => entry.problemId ?? entry.id),
    ["new", ...newer.map((entry) => entry.id), "old"],
  );
});

test("a refused archive write is not repeated with the same bytes", async () => {
  const memory = memoryStorage();
  const rows = Array.from({ length: 20 }, (_, index) => ({
    id: `kept-${index}`,
    report: { decision: "HIRE" },
  }));
  memory.setItem(historyKey, JSON.stringify(rows));
  memory.setItem(reviewHistoryKey, JSON.stringify(rows));
  const refused = [];
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      if (key === reviewHistoryKey) {
        refused.push(value);
        throw new Error("quota");
      }
      memory.setItem(key, value);
    },
  };
  const saved = await saveReportHistory(
    { id: "new", report: { decision: "HIRE" } },
    { storage, fetcher: async () => response({ signedIn: false }) },
  );
  assert.equal(saved.local, "saved");
  assert.equal(refused.length, 1);
});

test("a rolled attempt too large for the quota does not cost the archive", async () => {
  const memory = memoryStorage();
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      if (key === reviewHistoryKey && value.length > 60_000)
        throw new Error("quota");
      memory.setItem(key, value);
    },
  };
  const row = (id, bytes) => ({ id, report: { note: "x".repeat(bytes) } });
  memory.setItem(reviewHistoryKey, "[]");
  memory.setItem(
    historyKey,
    JSON.stringify([
      ...Array.from({ length: 19 }, (_, index) => row(`kept-${index}`, 1000)),
      row("huge", 100_000),
    ]),
  );
  await saveReportHistory(row("new", 1000), {
    storage,
    fetcher: async () => response({ signedIn: false }),
  });
  assert.deepEqual(
    JSON.parse(memory.getItem(reviewHistoryKey)).map((entry) => entry.id),
    ["new", ...Array.from({ length: 19 }, (_, index) => `kept-${index}`)],
  );
});

test("account rows take the final code this device kept, by report id", () => {
  const storage = memoryStorage();
  storage.setItem(
    historyKey,
    JSON.stringify([
      { id: "kept", code: "return 1;" },
      { id: "row-id", code: "return 2;" },
      { id: "no-code", code: null },
      { code: "no id" },
    ]),
  );
  const rows = [
    { id: "kept", payload: { id: "kept", report: {} } },
    // An account row whose payload predates ids is paired by the row's own.
    { id: "row-id", payload: { report: {} } },
    { id: "no-code", payload: { id: "no-code", report: {} } },
    { id: "elsewhere", payload: { id: "elsewhere", report: {} } },
    { id: "unwrapped" },
  ];
  const filled = withLocalCode(rows, storage);
  assert.deepEqual(
    filled.map((row) => row.payload?.code),
    ["return 1;", "return 2;", undefined, undefined, undefined],
  );
  assert.equal(filled[2], rows[2]);
  // Filled into copies: the rows the server sent are left as they came.
  assert.equal(rows[0].payload.code, undefined);

  const unreadable = {
    getItem: () => {
      throw new Error("SecurityError");
    },
  };
  assert.equal(withLocalCode(rows, unreadable), rows);
});

/// A quota on everything stored, as a browser counts it: a write that would
/// take the total past it is refused and leaves the store as it was. `memory`
/// is the store behind it, for reading back without a quota in the way.
function quotaStorage(quota) {
  const memory = memoryStorage();
  const storage = {
    getItem: (key) => memory.getItem(key),
    setItem: (key, value) => {
      const others = [historyKey, reviewHistoryKey]
        .filter((other) => other !== key)
        .reduce(
          (total, other) => total + (memory.getItem(other) ?? "").length,
          0,
        );
      if (others + value.length > quota) throw new Error("QuotaExceededError");
      memory.setItem(key, value);
    },
  };
  return { memory, storage };
}

test("a history the quota refuses drops older code before the new report's", async () => {
  const quota = 120_000;
  const { memory, storage } = quotaStorage(quota);
  const fetcher = async () => response({ signedIn: false });
  const save = (id, code) =>
    saveReportHistory(
      { id, problemId: "two-sum", code, report: { decision: "HIRE" } },
      { storage, fetcher },
    );
  const code = "x".repeat(10_000);
  const outcomes = [];
  // Whether each save, the one a refusal is about, reopens with its own code.
  const ownCode = [];
  for (let index = 0; index < 16; index += 1) {
    outcomes.push((await save(`attempt-${index}`, code)).local);
    ownCode.push(readLocalHistory(memory)[0].code === code);
  }
  // Each of these fits on its own; only the code of all of them together does
  // not, and the saves after the first refusal meet that same history.
  assert.deepEqual(outcomes, Array(16).fill("saved"));
  assert.deepEqual(ownCode, Array(16).fill(true));
  const history = readLocalHistory(memory);
  assert.deepEqual(
    history.map((row) => row.id),
    Array.from({ length: 16 }, (_, index) => `attempt-${15 - index}`),
  );
  // The code that went is the oldest, and every row without code is older
  // than every row with it.
  const kept = history.map((row) => row.code === code);
  assert.ok(kept.includes(false));
  assert.deepEqual(
    kept,
    [...kept].sort((a, b) => b - a),
  );
  assert.equal(readReviewHistory(memory).length, 16);

  // A report whose code does not fit even alone is still saved, without it.
  assert.equal((await save("too-large", "y".repeat(quota))).local, "saved");
  const after = readLocalHistory(memory);
  assert.equal(after[0].id, "too-large");
  assert.equal(after[0].code, undefined);
});

test("code gives way when the review store would not fit beside it", async () => {
  // The history fits with its code each time, but grows into the room the
  // review store needs. Each review is large enough that the store, holding
  // every attempt, cannot fit beside a history full of code.
  const { memory, storage } = quotaStorage(150_000);
  const fetcher = async () => response({ signedIn: false });
  const code = "x".repeat(4_000);
  const summary = "s".repeat(2_000);
  for (let index = 0; index < 30; index += 1) {
    const id = `attempt-${index}`;
    const saved = await saveReportHistory(
      { id, problemId: "two-sum", code, report: { summary } },
      { storage, fetcher },
    );
    assert.equal(saved.local, "saved", id);
    assert.equal(readLocalHistory(memory)[0].code, code, id);
    // Read as stored, not through `readReviewHistory`, which would rebuild a
    // missing store from the history and hide an attempt it had dropped.
    const reviews = JSON.parse(memory.getItem(reviewHistoryKey));
    assert.deepEqual(
      reviews.map((row) => row.id),
      Array.from({ length: index + 1 }, (_, back) => `attempt-${index - back}`),
      id,
    );
  }
  assert.ok(readLocalHistory(memory).some((row) => row.code === undefined));
});

test("an oversized newest review does not erase older review history", async () => {
  const storage = memoryStorage();
  storage.setItem(
    reviewHistoryKey,
    JSON.stringify([{ problemId: "kept", report: { decision: "HIRE" } }]),
  );
  await saveReportHistory(
    {
      problemId: "too-large",
      report: { summary: "x".repeat(REVIEW_HISTORY_BYTES + 1) },
    },
    { storage, fetcher: async () => response({ signedIn: false }) },
  );
  assert.deepEqual(
    readReviewHistory(storage).map((entry) => entry.problemId),
    ["kept"],
  );
});

test("review history fills retained slots after byte-budget rejections", async () => {
  const storage = memoryStorage();
  const older = Array.from({ length: REVIEW_HISTORY_CAP }, (_, index) => ({
    id: `old-${index}`,
    problemId: "two-sum",
    report: { decision: "HIRE", summary: "small" },
  }));
  storage.setItem(reviewHistoryKey, JSON.stringify(older));
  storage.setItem(historyKey, JSON.stringify(older.slice(0, 20)));
  const newest = [];
  for (let index = 0; index < 3; index += 1) {
    const entry = {
      id: `new-${index}`,
      problemId: "two-sum",
      report: { summary: "x".repeat(Math.floor(REVIEW_HISTORY_BYTES / 3)) },
    };
    newest.unshift(entry);
    assert.deepEqual(
      await saveReportHistory(entry, {
        storage,
        fetcher: async () => response({ signedIn: false }),
      }),
      { local: "saved", account: "skipped" },
    );
    const serialized = storage.getItem(reviewHistoryKey);
    const reviews = JSON.parse(serialized);
    assert.ok(
      new TextEncoder().encode(serialized).length <= REVIEW_HISTORY_BYTES,
    );
    assert.deepEqual(
      reviews,
      [...newest.slice(0, 2), ...older].slice(0, REVIEW_HISTORY_CAP),
    );
    assert.deepEqual(
      readLocalHistory(storage),
      [...newest, ...older].slice(0, 20),
    );
  }
});

test("rebuilt review history caps retained reports after multiple oversized candidates", () => {
  for (const count of [
    0,
    19,
    REVIEW_HISTORY_CAP - 1,
    REVIEW_HISTORY_CAP,
    REVIEW_HISTORY_CAP + 1,
  ]) {
    const storage = memoryStorage();
    const eligible = Array.from({ length: count }, (_, index) => ({
      id: `old-${index}`,
      report: { summary: "small" },
    }));
    const candidates = [
      {
        id: "large-0",
        report: { summary: "x".repeat(REVIEW_HISTORY_BYTES + 1) },
      },
      {
        id: "large-1",
        report: { summary: "x".repeat(REVIEW_HISTORY_BYTES + 1) },
      },
      ...eligible,
    ];
    storage.setItem(historyKey, JSON.stringify(candidates));
    const expected = eligible.slice(0, REVIEW_HISTORY_CAP);
    assert.deepEqual(readReviewHistory(storage), expected, `count ${count}`);
    assert.equal(storage.getItem(reviewHistoryKey), JSON.stringify(expected));
    assert.deepEqual(readLocalHistory(storage), candidates);
  }
});

test("review history accepts the exact UTF-8 byte budget and skips one byte over", () => {
  const encoder = new TextEncoder();
  for (const extra of [0, 1]) {
    const storage = memoryStorage();
    const lead = {
      id: "lead",
      report: { summary: "x".repeat(REVIEW_HISTORY_BYTES - 8 * 1024) },
    };
    // Accented Latin makes the byte width differ from the string length.
    const entry = { id: "limit", report: { summary: "é".repeat(1_000) } };
    const first = { id: "newest" };
    const bytes = encoder.encode(JSON.stringify([lead, first, entry])).length;
    entry.report.summary += "x".repeat(REVIEW_HISTORY_BYTES - bytes + extra);
    const older = { id: "older" };
    const candidates = [
      lead,
      ...Array.from({ length: REVIEW_HISTORY_CAP + 1 }, (_, index) => ({
        id: `oversized-${index}`,
        report: { summary: "x".repeat(16 * 1024) },
      })),
      first,
      entry,
      older,
    ];
    storage.setItem(historyKey, JSON.stringify(candidates));
    const expected = extra ? [lead, first, older] : [lead, first, entry];
    assert.deepEqual(readReviewHistory(storage), expected);
    const serialized = storage.getItem(reviewHistoryKey);
    assert.equal(serialized, JSON.stringify(expected));
    assert.ok(encoder.encode(serialized).length <= REVIEW_HISTORY_BYTES);
    if (!extra)
      assert.equal(encoder.encode(serialized).length, REVIEW_HISTORY_BYTES);
    assert.deepEqual(readLocalHistory(storage), candidates);
  }
});

test("report history keeps anonymous and failed account saves local", async () => {
  const anonymous = memoryStorage();
  assert.deepEqual(
    await saveReportHistory(
      { id: "anon", problemId: "two-sum" },
      {
        storage: anonymous,
        fetcher: async () => response({ signedIn: false }),
      },
    ),
    { local: "saved", account: "skipped" },
  );
  assert.equal(JSON.parse(anonymous.getItem(historyKey))[0].id, "anon");

  const failed = memoryStorage();
  const calls = [];
  assert.deepEqual(
    await saveReportHistory(
      { id: "fail", problemId: "two-sum" },
      {
        storage: failed,
        fetcher: async (url) => {
          calls.push(url);
          return url === "/api/session"
            ? response({ signedIn: true })
            : response({}, false);
        },
      },
    ),
    { local: "saved", account: "failed" },
  );
  assert.deepEqual(calls, ["/api/session", "/api/reports"]);
  assert.equal(JSON.parse(failed.getItem(historyKey))[0].id, "fail");
});

test("report history exposes every local and account failure", async () => {
  const brokenStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.deepEqual(
    await saveReportHistory(
      { id: "local-fail" },
      {
        storage: brokenStorage,
        fetcher: async () => response({ signedIn: false }),
      },
    ),
    { local: "failed", account: "skipped" },
  );

  const accountFailure = async (fetcher) =>
    saveReportHistory(
      { id: "account-fail" },
      {
        storage: memoryStorage(),
        fetcher,
      },
    );
  assert.deepEqual(
    await accountFailure(async () => {
      throw new Error("offline");
    }),
    { local: "saved", account: "failed" },
  );
  assert.deepEqual(await accountFailure(async () => response(null)), {
    local: "saved",
    account: "failed",
  });
  assert.deepEqual(
    await accountFailure(async () => ({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    })),
    { local: "saved", account: "failed" },
  );

  for (const session of [
    response({}, false),
    response({ loginRequired: true }),
  ]) {
    let calls = 0;
    assert.deepEqual(
      await accountFailure(async () => {
        calls += 1;
        return session;
      }),
      { local: "saved", account: "failed" },
    );
    assert.equal(
      calls,
      1,
      "a failed or malformed session must not POST a report",
    );
  }
});

test("report history rechecks signed-out and signed-in storage before clearing", async () => {
  const signedOut = memoryStorage();
  signedOut.setItem(historyKey, "local");
  signedOut.setItem(
    reviewHistoryKey,
    JSON.stringify([{ deviceLogin: "other" }]),
  );
  const signedOutCalls = [];
  assert.equal(
    await clearReportHistory({
      storage: signedOut,
      fetcher: async (url) => {
        signedOutCalls.push(url);
        return response({ signedIn: false });
      },
    }),
    "cleared",
  );
  assert.equal(signedOut.getItem(historyKey), null);
  assert.deepEqual(readReviewHistory(signedOut), [{ deviceLogin: "other" }]);
  assert.deepEqual(signedOutCalls, ["/api/session"]);

  const signedIn = memoryStorage();
  const other = { deviceLogin: "other" };
  for (const key of [historyKey, reviewHistoryKey])
    signedIn.setItem(key, JSON.stringify([other, { deviceLogin: "me" }, {}]));
  const calls = [];
  const clear = (login = "me") =>
    clearReportHistory({
      login,
      storage: signedIn,
      fetcher: async (url, options) => {
        calls.push({ url, options });
        return url === "/api/session"
          ? response({ signedIn: true, user: { login: "me" } })
          : response({ deleted: 1 });
      },
    });
  assert.equal(await clear(), "cleared");
  for (const key of [historyKey, reviewHistoryKey])
    assert.deepEqual(JSON.parse(signedIn.getItem(key)), [other]);
  signedIn.setItem(historyKey, "local-again");
  assert.equal(await clear(null), "cleared");
  assert.equal(signedIn.getItem(historyKey), null);
  assert.deepEqual(
    calls.map(({ url }) => url),
    ["/api/session", "/api/reports", "/api/session", "/api/reports"],
  );
  assert.equal(calls[1].options.method, "DELETE");
  assert.equal(await clear("other"), "failed");
  assert.equal(calls.at(-1).url, "/api/session");
});

test("report history retains local data on account failure and reports a partial clear", async () => {
  const retained = memoryStorage();
  retained.setItem(historyKey, "keep");
  for (const fetcher of [
    async () => {
      throw new Error("offline");
    },
    async () => response({}, false),
  ]) {
    assert.equal(
      await clearReportHistory({ storage: retained, fetcher }),
      "failed",
    );
    assert.equal(retained.getItem(historyKey), "keep");
  }

  const brokenStorage = {
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(
    await clearReportHistory({
      storage: brokenStorage,
      fetcher: async (url) =>
        url === "/api/session"
          ? response({ signedIn: true })
          : response({ deleted: 1 }),
    }),
    "account-cleared-local-failed",
  );
  assert.equal(
    await clearReportHistory({
      storage: brokenStorage,
      fetcher: async () => response({}),
    }),
    "failed",
  );
});

test("a cross-tab sign-out keeps the account copy rather than claiming a clear", async () => {
  const storage = memoryStorage();
  storage.setItem(historyKey, "keep");
  const calls = [];
  // The lobby loaded account history, then the session went away in another
  // tab. This browser can no longer authenticate the delete, so the account
  // copy is still there and saying it was erased would be a lie.
  assert.equal(
    await clearReportHistory({
      account: true,
      storage,
      fetcher: async (url) => {
        calls.push(url);
        return response({ signedIn: false });
      },
    }),
    "failed",
  );
  assert.equal(storage.getItem(historyKey), "keep");
  assert.deepEqual(calls, ["/api/session"]);
});

test("deleting one report removes every copy of it and nothing else", async () => {
  const storage = memoryStorage();
  // The review store holds the same attempt under its own order, plus an older
  // one the short history has rolled past, so a position means a different
  // report in each store.
  // Dated apart, because an id-less row is paired with its review copy by what
  // else it holds, and rows holding nothing else would all pair.
  const row = (id, day) => ({
    ...(id ? { id } : {}),
    problemId: "p",
    date: `2026-01-0${day}`,
  });
  storage.setItem(
    historyKey,
    JSON.stringify([row("c", 4), row("b", 3), row(null, 2)]),
  );
  storage.setItem(
    reviewHistoryKey,
    JSON.stringify([row("b", 3), row("c", 4), row("a", 1)]),
  );
  const calls = [];
  assert.equal(
    await deleteReport("b", {
      storage,
      fetcher: async (url) => {
        calls.push(url);
        return response({ signedIn: false });
      },
    }),
    "deleted",
  );
  assert.deepEqual(
    calls,
    ["/api/session"],
    "a signed-out browser has no account copy to ask about",
  );
  assert.deepEqual(JSON.parse(storage.getItem(historyKey)), [
    row("c", 4),
    row(null, 2),
  ]);
  assert.deepEqual(
    readReviewHistory(storage).map((entry) => entry.id),
    ["c", "a"],
  );
  assert.deepEqual(
    readDeviceHistory(storage).map((entry) => entry.date),
    ["2026-01-04", "2026-01-02", "2026-01-01"],
  );
});

test("deleting one report asks the account for that id alone", async () => {
  const storage = memoryStorage();
  storage.setItem(
    historyKey,
    JSON.stringify([{ id: "one/off try" }, { id: "kept" }]),
  );
  const calls = [];
  assert.equal(
    await deleteReport("one/off try", {
      account: true,
      storage,
      fetcher: async (url, options) => {
        calls.push({
          url,
          method: options?.method,
          deadline: options?.signal instanceof AbortSignal,
        });
        return url === "/api/session"
          ? response({ signedIn: true })
          : response({ deleted: 1 });
      },
    }),
    "deleted",
  );
  assert.deepEqual(calls, [
    { url: "/api/session", method: undefined, deadline: true },
    { url: "/api/reports/one%2Foff%20try", method: "DELETE", deadline: true },
  ]);
  assert.deepEqual(JSON.parse(storage.getItem(historyKey)), [{ id: "kept" }]);
});

test("a report the account kept stays on this device too", async () => {
  const kept = JSON.stringify([{ id: "keep" }]);
  for (const fetcher of [
    async () => {
      throw new Error("offline");
    },
    async (url) =>
      url === "/api/session"
        ? response({ signedIn: true })
        : response({}, false),
    // Signed out in another tab: the account copy cannot be reached, so
    // deleting the local one would claim a deletion that did not happen.
    async () => response({ signedIn: false }),
  ]) {
    const storage = memoryStorage();
    storage.setItem(historyKey, kept);
    assert.equal(
      await deleteReport("keep", { account: true, storage, fetcher }),
      "failed",
    );
    assert.equal(storage.getItem(historyKey), kept);
  }
  assert.equal(
    await deleteReport("", {
      fetcher: async () => assert.fail("no request for no id"),
    }),
    "failed",
  );

  const brokenStorage = {
    getItem: () => JSON.stringify([{ id: "keep" }]),
    setItem: () => {
      throw new Error("blocked");
    },
  };
  const signedIn = async (url) =>
    url === "/api/session"
      ? response({ signedIn: true })
      : response({ deleted: 1 });
  assert.equal(
    await deleteReport("keep", { storage: brokenStorage, fetcher: signedIn }),
    "account-deleted-local-failed",
  );
  assert.equal(
    await deleteReport("keep", {
      storage: brokenStorage,
      fetcher: async () => response({ signedIn: false }),
    }),
    "failed",
  );
});

test("a refused review read leaves a deferred report on the device", async () => {
  const memory = memoryStorage();
  memory.setItem(historyKey, JSON.stringify([{ id: "keep" }]));
  memory.setItem(reviewHistoryKey, "[]");
  const storage = refusedOnce(memory, reviewHistoryKey);
  const fetcher = async () => response({ signedIn: false });
  assert.equal(await deleteReport("keep", { storage, fetcher }), "failed");
  assert.deepEqual(readLocalHistory(memory), [{ id: "keep" }]);
  assert.deepEqual(readReviewHistory(memory), []);
});

// A device copy that cannot be reached is a failed delete, not a missing report.
test("deleting a report says so when local storage cannot be reached", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("blocked", "SecurityError");
    },
  });
  try {
    assert.equal(
      await deleteReport("keep", {
        fetcher: async () => response({ signedIn: false }),
      }),
      "failed",
    );
    assert.equal(
      await deleteReport("keep", {
        fetcher: async (url) =>
          url === "/api/session"
            ? response({ signedIn: true })
            : response({ deleted: 1 }),
      }),
      "account-deleted-local-failed",
    );
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});

test("deleting an id no store holds says so instead of claiming a removal", async () => {
  // A pre-id row whose assigned id never reached storage: the rows are still
  // there, so answering "deleted" named a removal the next read undoes.
  const legacy = JSON.stringify([{ problemId: "p", date: "2026-01-01" }]);
  const signedOut = memoryStorage();
  signedOut.setItem(historyKey, legacy);
  assert.equal(
    await deleteReport("assigned", {
      storage: signedOut,
      fetcher: async () => response({ signedIn: false }),
    }),
    "missing",
  );
  assert.equal(signedOut.getItem(historyKey), legacy);

  const signedIn = (deleted) => async (url) =>
    url === "/api/session"
      ? response({ signedIn: true })
      : response({ deleted });
  const storage = memoryStorage();
  storage.setItem(historyKey, legacy);
  assert.equal(
    await deleteReport("assigned", {
      account: true,
      storage,
      fetcher: signedIn(0),
    }),
    "missing",
  );
  // The account held it though this device did not, which is still a removal.
  assert.equal(
    await deleteReport("assigned", {
      account: true,
      storage,
      fetcher: signedIn(1),
    }),
    "deleted",
  );
  // A count of 0 removed nothing, so a local write that then fails is a plain
  // failure rather than an account deletion.
  const brokenStorage = {
    getItem: () => JSON.stringify([{ id: "keep" }]),
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(
    await deleteReport("keep", {
      storage: brokenStorage,
      fetcher: signedIn(0),
    }),
    "failed",
  );
});

test("every history request carries a deadline", async () => {
  const deadlines = [];
  const fetcher = async (url, options) => {
    deadlines.push(options?.signal instanceof AbortSignal);
    return url === "/api/session"
      ? response({ signedIn: true })
      : response({ deleted: 1 });
  };
  const storage = memoryStorage();
  await saveReportHistory({ id: "deadline" }, { fetcher, storage });
  await clearReportHistory({ fetcher, storage });
  // Session probe and report POST for the save, then the same pair for the
  // clear. A request without one hangs whatever the candidate is waiting on.
  assert.deepEqual(deadlines, [true, true, true, true]);
});

// `event.currentTarget` is null once dispatch ends, so an async handler that
// keeps using it writes to null on every line after its first `await`. That
// shipped: a candidate on a sign-in-gated lobby recorded their name, the start
// handler threw, and the button stayed disabled on "Recording GitHub..." with
// no interview. The rule is cheaper to check than the symptom.
test("no handler in these files reaches for the event's current target", () => {
  for (const name of ["app.js", "interview.js", "history.js"]) {
    assert.doesNotMatch(
      read(name),
      /currentTarget/,
      `${name} uses event.currentTarget, which is null after an await`,
    );
  }
});

// The key lives in the origin's local storage, so what it holds is input: an
// older build, another tab, or anyone with devtools open can leave any JSON
// under it, and every reader downstream treats what comes back as a list.
// Old history carries published ids, and translating them costs the lobby a
// page-map fetch on each visit. Renamed in place once, the next visit has page
// names and fetches nothing.
test("history saved under published ids is renamed to page names once", () => {
  const storage = memoryStorage();
  const pages = { "two-sum": { page: "some-scenario" } };
  storage.setItem(
    historyKey,
    JSON.stringify([
      { problemId: "two-sum", date: "2026-01-01" },
      { problemId: "already-a-page" },
      { problemId: "__proto__" },
      "not an entry",
    ]),
  );
  const renamed = renameLocalHistory(pages, storage);
  assert.deepEqual(renamed[0], {
    problemId: "some-scenario",
    date: "2026-01-01",
  });
  assert.deepEqual(renamed.slice(1), [
    { problemId: "already-a-page" },
    { problemId: "__proto__" },
    "not an entry",
  ]);
  assert.deepEqual(
    readLocalHistory(storage),
    renamed,
    "the rename is written back",
  );

  const unchanged = memoryStorage();
  unchanged.setItem(historyKey, '[{"problemId":"already-a-page"}]');
  let writes = 0;
  const counting = {
    ...unchanged,
    getItem: (key) => unchanged.getItem(key),
    setItem: (...args) => {
      writes += 1;
      unchanged.setItem(...args);
    },
  };
  renameLocalHistory(pages, counting);
  assert.equal(writes, 0, "nothing to rename is nothing written");
});

// The review list is built from the history the first time it is read, so an
// interview saved before any lobby visit copies the published ids into it. The
// rename has to reach that copy too, or those reviews match no card.
test("a review list built before the rename is renamed with the history", async () => {
  const storage = memoryStorage();
  const pages = { "two-sum": { page: "some-scenario" } };
  storage.setItem(
    historyKey,
    JSON.stringify([{ problemId: "two-sum", date: "2026-01-01" }]),
  );
  const offline = async () => ({
    ok: false,
    status: 401,
    json: async () => ({}),
  });
  await saveReportHistory(
    { problemId: "some-scenario", date: "2026-02-01", report: {} },
    { fetcher: offline, storage },
  );
  assert.deepEqual(
    readReviewHistory(storage).map((entry) => entry.problemId),
    ["some-scenario", "two-sum"],
  );

  storage.setItem(
    reviewHistoryKey,
    JSON.stringify([...readReviewHistory(storage), { problemId: "retired" }]),
  );
  renameLocalHistory(pages, storage, true);
  assert.deepEqual(
    readReviewHistory(storage).map((entry) => [
      entry.problemId,
      entry.pageMapChecked ?? false,
    ]),
    [
      ["some-scenario", true],
      ["some-scenario", false],
      ["retired", true],
    ],
    "published ids renamed, and ids the map does not key are marked so the lobby stops asking",
  );
});

test("a stored history that is not a list reads as no history", () => {
  const stored = (value) => {
    const storage = memoryStorage();
    storage.setItem(historyKey, value);
    return readLocalHistory(storage);
  };

  assert.deepEqual(stored("[]"), []);
  assert.deepEqual(stored('[{"problemId":"two-sum"}]'), [
    { problemId: "two-sum" },
  ]);
  // Each of these parses, so only the shape check turns them away, and each
  // failed differently before it: an object was counted as "undefined past
  // reports", "five" as four of them, and a missing key parses to null.
  for (const value of ['{"a":1}', '"five"', "null"]) {
    assert.deepEqual(stored(value), [], `${value} was not read as no history`);
  }
  // And unparseable JSON keeps the answer it already had.
  assert.deepEqual(stored("{not json"), []);
});

test("post-interview and lobby reports wire same-category comparison into HTML and Markdown", () => {
  const interview = read("interview.js");
  const app = read("app.js");

  assert.match(
    functionBody(interview, "renderReport"),
    /state\.categoryComparisonReady = updateCategoryComparison\(state\.report\)/,
  );
  assert.match(
    functionBody(interview, "downloadReport"),
    /state\.downloadingReport/,
  );
  assert.match(
    functionBody(interview, "downloadReport"),
    /state\.categoryComparisonReady/,
  );
  assert.match(
    functionBody(interview, "loadReportHistory"),
    /signal:\s*reportsDeadline\(\)/,
  );
  assert.doesNotMatch(
    functionBody(interview, "loadReportHistory"),
    /renameLocalHistory/,
  );
  assert.match(
    functionBody(interview, "updateCategoryComparison"),
    /loadCategoryMap\(\)\.catch\(\(\) => null\)/,
  );
  assert.match(
    functionBody(interview, "updateCategoryComparison"),
    /at = Date\.now\(\)/,
  );
  assert.match(
    functionBody(interview, "updateCategoryComparison"),
    /compareCategoryAttempt\(/,
  );
  assert.match(
    functionBody(interview, "updateCategoryComparison"),
    /querySelector\("\.report-debrief"\)/,
  );
  assert.match(
    functionBody(interview, "buildMarkdown"),
    /categoryComparison: state\.categoryComparison/,
  );

  assert.doesNotMatch(
    functionBody(app, "renderServerHistory"),
    /loadCategoryMapWithin/,
  );
  assert.doesNotMatch(
    functionBody(app, "renderLocalHistory"),
    /loadCategoryMapWithin/,
  );
  assert.match(
    functionBody(app, "attemptCategoryComparison"),
    /const history = progressNormalized;/,
  );
  assert.match(
    functionBody(app, "attemptCategoryComparison"),
    /compareCategoryAttempt\(\s*history\.map\(withSavedMetrics\),\s*withSavedMetrics\(attempt\),\s*categories,?\s*\)/,
  );
  assert.match(
    functionBody(app, "renderAttemptHistory"),
    /openAttemptCategoryComparison\(report,\s*attempt\)/,
  );
  assert.match(
    functionBody(app, "exportSavedReport"),
    /button\.disabled = true/,
  );
  assert.match(
    functionBody(app, "exportSavedReport"),
    /attemptCategoryComparison\(attempt, categories\)/,
  );
  assert.match(
    functionBody(app, "syncAttemptSelection"),
    /downloadingSelectedAttempts \|\| paginationSourcePending \|\| selected === 0/,
  );
  assert.match(functionBody(app, "downloadSavedReport"), /categoryComparison/);
});

test("updateCategoryComparison renders category progress and degrades cleanly when categories fail", async () => {
  const interview = read("interview.js");
  const bodies = [
    "loadReportHistory",
    "updateCategoryComparison",
    "downloadReport",
    "syncPracticeFocusButtons",
    "buildMarkdown",
  ]
    .map((name) => `${functionBody(interview, name)}\n}`)
    .join("\n");
  const localPrior = {
    id: "prev-local",
    problemId: "step-ways",
    problemTitle: "Local Step Ways",
    date: "2026-01-01T00:00:00Z",
    report: {
      codingScore: 60,
      communicationScore: 70,
      decision: "NO_HIRE",
      hintsUsed: 2,
    },
  };
  const accountPrior = {
    id: "prev-account",
    problemId: "step-ways",
    createdAt: 1_767_312_000,
    payload: {
      id: "prev-account",
      problemId: "step-ways",
      problemTitle: "Account Step Ways",
      date: "2026-01-02T00:00:00Z",
      report: {
        codingScore: 72,
        communicationScore: 75,
        decision: "HIRE",
        hintsUsed: 1,
      },
    },
  };
  const currentReport = {
    codingScore: 85,
    communicationScore: 80,
    decision: "HIRE",
    hintsUsed: 0,
    summary: "Improved transition.",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
  };
  let categoryMapResult = {
    "step-ways": "1D DP",
    "vault-sweep": "1D DP",
  };
  let signedIn = true;
  let accountReportsOk = true;
  let deviceEntries = [localPrior];
  let pageMapLoads = 0;
  const inserted = [];
  const downloads = [];
  let removedExisting = 0;
  const downloadButton = { disabled: false };
  const debriefNode = {
    insertAdjacentHTML(position, html) {
      inserted.push({ target: "debrief", position, html });
    },
  };
  const actionsNode = {
    insertAdjacentHTML(position, html) {
      inserted.push({ target: "actions", position, html });
    },
  };
  const scope = {
    state: {
      phase: "report",
      reportId: "curr-dp",
      report: currentReport,
      recordedDecision: "HIRE",
      language: "python",
      categoryComparison: null,
      categoryComparisonReady: Promise.resolve(),
      downloadingReport: false,
      transcript: { values: () => [] },
      testHistory: [],
    },
    mode: "coding",
    whiteboard: false,
    REQUEST_TIMEOUT_MS: 10_000,
    reportsDeadline,
    within,
    problem: { page: "vault-sweep", title: "Vault Sweep" },
    nodes: {
      report: {
        innerHTML: "existing-report-dom",
        querySelectorAll: () => [],
        querySelector(selector) {
          if (selector === "#download-report") return downloadButton;
          if (selector === ".category-comparison") {
            return inserted.length
              ? {
                  remove() {
                    removedExisting += 1;
                  },
                }
              : null;
          }
          if (selector === ".report-debrief") return debriefNode;
          if (selector === ".report-actions") return actionsNode;
          return null;
        },
      },
    },
    get sessionPromise() {
      return Promise.resolve({ signedIn });
    },
    fetch: async (url, options) => {
      assert.equal(url, "/api/reports");
      assert.ok(options?.signal instanceof AbortSignal);
      if (!accountReportsOk) throw new Error("account reports unreachable");
      return {
        ok: true,
        json: async () => ({ reports: [accountPrior] }),
      };
    },
    readDeviceHistory: () => deviceEntries,
    normalizeProgressEntries,
    needsPageMap,
    resolveHistoryProblemIds,
    loadCategoryMap: async () => {
      if (!categoryMapResult) throw new Error("network down");
      return categoryMapResult;
    },
    loadPageMap: async () => {
      pageMapLoads += 1;
      return {
        "climbing-stairs": { page: "step-ways", title: "Step Ways" },
      };
    },
    loadPageMapWithin: async () => null,
    compareCategoryAttempt,
    categoryComparisonMarkup,
    reportMarkdown,
    downloadMarkdown: (markdown, filename) => {
      downloads.push({ markdown, filename });
    },
    reportFilename: (page) => `${page}.md`,
    currentCode: () => "pass",
    finalBoardImage: () => undefined,
    unclearLines: () => [],
    unclearLineIds: () => [],
  };
  const runner = new Function(
    "scope",
    `with (scope) { ${bodies}\nreturn { updateCategoryComparison, downloadReport, buildMarkdown }; }`,
  )(new Proxy(scope, { has: (target, key) => key in target }));

  // Signed-in sessions prefer account reports first and insert before .report-debrief
  // without replacing nodes.report.innerHTML, and downloadReport waits for completion
  // while guarding concurrent clicks.
  scope.state.categoryComparisonReady =
    runner.updateCategoryComparison(currentReport);
  const firstDownload = runner.downloadReport();
  assert.equal(downloadButton.disabled, true);
  await runner.downloadReport();
  await firstDownload;
  assert.equal(downloadButton.disabled, false);
  assert.equal(scope.state.categoryComparison.category, "1D DP");
  assert.equal(
    scope.state.categoryComparison.previous.problemTitle,
    "Account Step Ways",
  );
  assert.equal(scope.nodes.report.innerHTML, "existing-report-dom");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].target, "debrief");
  assert.equal(inserted[0].position, "beforebegin");
  assert.match(inserted[0].html, /Category progress · 1D DP/);
  assert.match(inserted[0].html, /Account Step Ways/);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0].markdown, /## Category progress · 1D DP/);

  // When a signed-in session's account reports request fails, it omits the
  // comparison rather than mixing in device history from another account.
  accountReportsOk = false;
  scope.state.categoryComparison = null;
  await runner.updateCategoryComparison(currentReport);
  assert.equal(scope.state.categoryComparison, null);
  assert.equal(inserted.length, 1);

  // Guest / signed-out sessions read device history.
  signedIn = false;
  scope.state.categoryComparison = null;
  await runner.updateCategoryComparison(currentReport);
  assert.equal(removedExisting, 1);
  assert.equal(inserted.length, 2);
  assert.equal(
    scope.state.categoryComparison.previous.problemTitle,
    "Local Step Ways",
  );

  // Legacy published ids in device history are resolved in memory via loadPageMap()
  // without mutating stored entries.
  const legacyEntry = {
    ...localPrior,
    problemId: "climbing-stairs",
    problemTitle: "Legacy Step Ways",
  };
  deviceEntries = [
    legacyEntry,
    {
      ...localPrior,
      id: "later-tab",
      date: "2026-01-10T00:00:00Z",
      problemId: "step-ways",
      problemTitle: "Finished In Another Tab After Render",
    },
  ];
  scope.state.categoryComparison = null;
  await runner.updateCategoryComparison(
    currentReport,
    new Date("2026-01-05T00:00:00Z").getTime(),
  );
  assert.equal(pageMapLoads, 1);
  assert.equal(legacyEntry.problemId, "climbing-stairs");
  assert.equal(
    scope.state.categoryComparison.previous.problemTitle,
    "Legacy Step Ways",
  );

  // Blank, non-string, and already-checked device ids skip loadPageMap().
  deviceEntries = [
    { ...localPrior, id: "blank-id", problemId: "  " },
    { ...localPrior, id: "array-id", problemId: ["climbing-stairs"] },
    {
      ...localPrior,
      id: "checked-retired",
      problemId: "retired-problem",
      pageMapChecked: true,
    },
  ];
  scope.state.categoryComparison = null;
  await runner.updateCategoryComparison(currentReport);
  assert.equal(pageMapLoads, 1);
  assert.equal(scope.state.categoryComparison, null);
  deviceEntries = [localPrior];

  // Unscored reports (recordedDecision: null) are never compared.
  scope.state.recordedDecision = null;
  scope.state.categoryComparison = null;
  await runner.updateCategoryComparison(currentReport);
  assert.equal(scope.state.categoryComparison, null);
  assert.equal(inserted.length, 3);

  // If /problem-categories.json fails, the report stays intact with null comparison.
  scope.state.recordedDecision = "HIRE";
  scope.state.categoryComparison = null;
  categoryMapResult = null;
  await runner.updateCategoryComparison(currentReport);
  assert.equal(scope.state.categoryComparison, null);
  assert.equal(inserted.length, 3);
});
