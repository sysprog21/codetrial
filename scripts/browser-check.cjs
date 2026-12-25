// `domcontentloaded`, not `networkidle`, on every navigation below.
//
// The interview page fetches Pyodide, a VRM avatar and the MediaPipe face
// models, tens of megabytes that most of these flows never touch, and
// `networkidle` waits for all of it before the first assertion runs. Every
// `goto` here is already followed by `clearMediaGate`, which blocks on the gate
// becoming visible and then hidden, or by a `waitFor` on the heading the flow
// cares about. Those wait for the thing being tested; `networkidle` waited for
// the whole page and cost the offline flow about fifty seconds of it.
// Validation only, ahead of Playwright, which this entry point must not need to
// refuse a configuration. scripts/browser-check.sh stops at the same checks.
if (process.env.BROWSER_CHECK_VALIDATE_ENV_ONLY) {
  require("./long-interview-plan.cjs").validateOnly(process.env);
  process.exit(0);
}
const { chromium } = require(process.env.PLAYWRIGHT_PATH);
const assert = require("node:assert/strict");
const fs = require("fs");
const {
  installMediaProbeOnPage,
  assertJimAudio,
} = require("./media-probe.cjs");
const { installBargeReplay } = require("./barge-replay.cjs");
const { loadFixture } = require("./replay-fixture.cjs");
const {
  installNamedReplay,
  namedReplayFlow,
  requireNamedReplayInputs,
} = require("./named-replay.cjs");
const {
  captureDiagnosticStream,
  drainDiagnosticStreams,
  assertInterruptedOverlap,
  readFloorRecords,
} = require("./floor-capture.cjs");
const { cleanupBrowserCheck } = require("./browser-check-cleanup.cjs");
const http = require("http");
const { spawn } = require("child_process");
const {
  isGone,
  listRoomParticipants,
  removeParticipant,
} = require("./livekit-room-service.cjs");
const {
  BudgetDenied,
  loadRunBudget,
  watchLauncher,
} = require("./run-budget-guard.cjs");
const {
  DriverRefused,
  finalizeLongRun,
  prepareLongRun,
  runLongInterview,
  writeArtifacts,
} = require("./long-interview-driver.cjs");
const {
  installMicrophone,
  pageController,
  silenceGateTone,
} = require("./long-interview-page.cjs");
const { problemPages, judgeCases } = require("./judge-case-counts.cjs");
const {
  bootstrapMinutes,
  deadlineMinutes,
  judgeObservation,
  pageDurationMin,
  parseCountdown,
  planFromEnv,
  validateEnvironment,
} = require("./long-interview-plan.cjs");
const {
  judgeSettledSwapAudio,
  startSwapMarker,
} = require("./swap-audio-owner.cjs");
const { createLogTail } = require("./log-tail.cjs");
const {
  clockEvidenceLines,
  completeLines,
  episodeEvidenceLines,
  isRotation,
  judgeEpisodeReplies,
  judgeSoak,
  latchHandovers,
  parseClock,
  parseEpisodes,
  parseObligations,
  parseVerdictMode,
  replacementsWithoutEpisode,
  soakExposure,
  soakResult,
} = require("./soak-judge.cjs");

const floorLogPath = process.env.BROWSER_CHECK_FLOOR_LOG || null;
const latencyLogPath = process.env.BROWSER_CHECK_LATENCY_LOG || null;

// Written before the run can fail, so an aborted run still points at its
// retained floor log.
function writeIncompleteCapture(fields) {
  fs.writeFileSync(
    process.env.BROWSER_CHECK_CAPTURE,
    JSON.stringify(
      {
        mode: process.env.BROWSER_CHECK_AGENT,
        flow: process.env.BROWSER_CHECK_FLOW,
        status: "incomplete",
        floorLogPath,
        latencyLogPath,
        ...(soakSummary ? { soak: soakSummary } : {}),
        ...fields,
      },
      null,
      2,
    ),
  );
}

// What the soak made of itself, kept for the capture so a run that fails later
// still names the verdict it had reached.
let soakSummary = null;

// The long interview's capture holds its report. The generic failure path
// below must not replace it with an incomplete one.
let longCaptureWritten = false;

if (process.env.BROWSER_CHECK_CAPTURE && floorLogPath) writeIncompleteCapture();

const PROBLEM_IDS = {
  twoSum: "two-sum",
  coinChange: "coin-change",
  validParentheses: "valid-parentheses",
  minStack: "min-stack",
  treeIterator: "binary-search-tree-iterator",
  mergeSortedArray: "merge-sorted-array",
  limitDuplicates: "remove-duplicates-from-sorted-array-ii",
  mergeLists: "merge-two-sorted-lists",
  copyRandomList: "copy-list-with-random-pointer",
  rotateList: "rotate-list",
  invertTree: "invert-binary-tree",
  flattenTree: "flatten-binary-tree-to-linked-list",
  buildTree: "construct-binary-tree-from-preorder-and-inorder-traversal",
  connectTreeLevels: "populating-next-right-pointers-in-each-node-ii",
  lowestCommonAncestor: "lowest-common-ancestor-of-a-binary-tree",
  zigzagTraversal: "binary-tree-zigzag-level-order-traversal",
  validateSearchTree: "validate-binary-search-tree",
  cloneGraph: "clone-graph",
  courseOrder: "course-schedule-ii",
  trie: "implement-trie-prefix-tree",
  wordDictionary: "design-add-and-search-words-data-structure",
  combinationSum: "combination-sum",
  permutations: "permutations",
  generateParentheses: "generate-parentheses",
  nQueens: "n-queens-ii",
  wordSearch: "word-search",
  sortedArrayToTree: "convert-sorted-array-to-binary-search-tree",
};

// Resolve every flow's judge before launching the browser or starting an interview.
const scenarios = new Map(
  Object.values(PROBLEM_IDS).map((problemId) => {
    const cases = judgeCases(problemId);
    return [
      problemId,
      { ...problemPages[problemId], cases, caseCount: cases.length },
    ];
  }),
);

// The browser loads scenario names, while the checks stay keyed by the stable
// bank ids that identify their judges and candidate programs. Reading the
// generated map makes that boundary explicit instead of letting a removed
// problem file decide which scenario each flow happens to exercise.
function scenario(problemId) {
  const entry = scenarios.get(problemId);
  if (!entry) throw new Error(`no scenario page for ${problemId}`);
  return entry;
}

function scenarioTitle(problemId) {
  return scenario(problemId).title;
}

async function selectLanguage(page, language) {
  const values = {
    "Python 3": "python",
    Python: "python",
    JavaScript: "javascript",
    C: "c",
    "C++": "cpp",
    Java: "java",
  };
  await page
    .locator("#language-select")
    .selectOption(values[language] ?? language);
}

function interviewUrl(problemId, mode) {
  const surface = mode ? `&mode=${mode}` : "";
  return `${process.env.BASE_URL}/interview?problem=${scenario(problemId).page}&duration=${pageDurationMin(process.env)}${surface}`;
}

async function checkEditorNewlines(page) {
  const editor = page.getByLabel("Code editor");
  await page.evaluate(async () => {
    const { prepareLanguage } = await import("/syntax-parser.js");
    await Promise.all(
      ["c", "cpp", "java", "javascript", "python"].map((language) =>
        prepareLanguage(language),
      ),
    );
  });
  const cases = [
    {
      name: "existing indentation",
      language: "JavaScript",
      value: "\t  call();",
      expected: "\t  call();\n\t  ",
    },
    {
      name: "matching delimiters",
      language: "JavaScript",
      value: "    {}",
      start: 5,
      expected: "    {\n        \n    }",
      caret: 14,
    },
    {
      name: "selection replacement",
      language: "JavaScript",
      value: "    beforeREMOVEafter",
      start: 10,
      end: 16,
      expected: "    before\n    after",
      caret: 15,
    },
    {
      name: "Python block",
      language: "Python 3",
      value: "    if ready:",
      expected: "    if ready:\n        ",
    },
    {
      name: "Python comment",
      language: "Python 3",
      value: "    # Steps:",
      expected: "    # Steps:\n    ",
    },
    {
      name: "non-Python colon",
      language: "JavaScript",
      value: "    case 1:",
      expected: "    case 1:\n    ",
    },
    {
      name: "line comment",
      language: "JavaScript",
      value: "    // setup {",
      expected: "    // setup {\n    ",
    },
    {
      name: "block comment",
      language: "C++",
      value: "    /* setup {",
      expected: "    /* setup {\n    ",
    },
    {
      name: "cross-line block comment",
      language: "C++",
      value: "/*\n * setup {\n */",
      start: 13,
      expected: "/*\n * setup {\n \n */",
      caret: 15,
    },
    {
      name: "closing cross-line comment",
      language: "C++",
      value: "/*\n    */ if (ready) {}",
      start: 22,
      expected: "/*\n    */ if (ready) {\n        \n    }",
      caret: 31,
    },
    {
      name: "closed comment before line comment",
      language: "C++",
      value: "/*\n    */ // {",
      expected: "/*\n    */ // {\n    ",
    },
    {
      name: "JavaScript multiline template contains block opener",
      language: "JavaScript",
      value: "const text = `\n/*\n`;\n    if (ready) {",
      expected: "const text = `\n/*\n`;\n    if (ready) {\n        ",
    },
    {
      name: "unfinished JavaScript template",
      language: "JavaScript",
      value: "const text = `\n/*\n  {",
      expected: "const text = `\n/*\n  {\n  ",
    },
    {
      name: "unfinished Python triple-quoted string",
      language: "Python 3",
      value: 'text = """\n#:\n  if ready:',
      expected: 'text = """\n#:\n  if ready:\n  ',
    },
    {
      name: "JavaScript regex contains block opener",
      language: "JavaScript",
      value: String.raw`const re = /\/*/;` + "\n    if (ready) {",
      expected: String.raw`const re = /\/*/;` + "\n    if (ready) {\n        ",
    },
    {
      name: "regexp after function declaration",
      language: "JavaScript",
      value:
        String.raw`function f() {} /\/*/.test(value);` + "\n    if (ready) {",
      expected:
        String.raw`function f() {} /\/*/.test(value);` +
        "\n    if (ready) {\n        ",
    },
    {
      name: "division after private property",
      language: "JavaScript",
      value:
        "class A { #return = 4; f() { return this.#return / 2; } }\n    if (ready) {",
      expected:
        "class A { #return = 4; f() { return this.#return / 2; } }\n    if (ready) {\n        ",
    },
    {
      name: "C++ raw string contains block opener",
      language: "C++",
      value: 'auto text = R"tag(\n/*\n)tag";\n    if (ready) {',
      expected: 'auto text = R"tag(\n/*\n)tag";\n    if (ready) {\n        ',
    },
    {
      name: "unfinished C++ raw string",
      language: "C++",
      value: 'auto text = R"tag(\n/*\n  {',
      expected: 'auto text = R"tag(\n/*\n  {\n  ',
    },
    {
      name: "Java text block contains block opener",
      language: "Java",
      value: 'String text = """\n/*\n""";\n    if (ready) {',
      expected: 'String text = """\n/*\n""";\n    if (ready) {\n        ',
    },
    {
      name: "unfinished Java text block",
      language: "Java",
      value: 'String text = """\n/*\n  {',
      expected: 'String text = """\n/*\n  {\n  ',
    },
    {
      name: "Python ignores block comment syntax",
      language: "Python 3",
      value: "/*\n    if ready:",
      expected: "/*\n    if ready:\n        ",
    },
    {
      name: "preprocessor directive",
      language: "C++",
      value: "    #define BLOCK {",
      expected: "    #define BLOCK {\n        ",
    },
    {
      name: "trailing line comment",
      language: "JavaScript",
      value: "    work(); // {",
      expected: "    work(); // {\n    ",
    },
    {
      name: "trailing Python comment",
      language: "Python 3",
      value: "    value = 1 # note:",
      expected: "    value = 1 # note:\n    ",
    },
    {
      name: "Python opener before comment",
      language: "Python 3",
      value: "    if ready: # note",
      expected: "    if ready: # note\n        ",
    },
    {
      name: "brace before comment",
      language: "JavaScript",
      value: "    if (ready) { // note",
      expected: "    if (ready) { // note\n        ",
    },
    {
      name: "code after block comment",
      language: "C++",
      value: "    /* seed */ if (ready) {",
      expected: "    /* seed */ if (ready) {\n        ",
    },
    {
      name: "trailing block comment",
      language: "C++",
      value: "    if (ready) { /* note */",
      expected: "    if (ready) { /* note */\n        ",
    },
    {
      name: "quoted comment marker",
      language: "JavaScript",
      value: '    if (url === "https://example.com") { // note',
      expected: '    if (url === "https://example.com") { // note\n        ',
    },
    {
      name: "quoted Python comment marker",
      language: "Python 3",
      value: "    if tag == '#': # note",
      expected: "    if tag == '#': # note\n        ",
    },
    {
      name: "escaped quote before comment marker",
      language: "Python 3",
      value: String.raw`    if tag == 'can\'t #': # note`,
      expected: String.raw`    if tag == 'can\'t #': # note` + "\n        ",
    },
    {
      name: "delimiters in trailing comment",
      language: "JavaScript",
      value: "    work(); // {}",
      start: 16,
      expected: "    work(); // {\n    }",
      caret: 21,
    },
  ];
  for (const {
    name,
    language,
    value,
    start = value.length,
    end = start,
    expected,
    caret = expected.length,
  } of cases) {
    await selectLanguage(page, language);
    await editor.fill(value);
    await editor.evaluate(
      (node, range) => node.setSelectionRange(...range),
      [start, end],
    );
    await editor.press("Enter");
    assert.deepEqual(
      await editor.evaluate((node) => ({
        value: node.value,
        start: node.selectionStart,
        end: node.selectionEnd,
      })),
      { value: expected, start: caret, end: caret },
      name,
    );
    // Input paints on the next animation frame, so read the overlay only
    // after it reflects the edit. This still times out if rendering breaks.
    await page.waitForFunction(
      (text) =>
        document.querySelector("#editor-highlight code").textContent === text,
      expected,
    );
    assert.equal(
      await page.locator("#editor-highlight code").textContent(),
      expected,
      `${name}: highlight`,
    );
    assert.equal(
      await page.locator("#editor-lines").textContent(),
      expected
        .split("\n")
        .map((_, index) => index + 1)
        .join("\n"),
      `${name}: line numbers`,
    );

    await editor.press("ControlOrMeta+z");
    assert.equal(await editor.inputValue(), value, `${name}: undo`);
    await editor.press("ControlOrMeta+Shift+z");
    assert.equal(await editor.inputValue(), expected, `${name}: redo`);

    const otherLanguage = language === "Python 3" ? "JavaScript" : "Python 3";
    await selectLanguage(page, otherLanguage);
    await selectLanguage(page, language);
    assert.equal(
      await editor.inputValue(),
      expected,
      `${name}: retained after switching languages`,
    );
  }
  console.log(
    `editor: ${cases.length} Enter cases passed, including undo, redo and language switching`,
  );
}

// The same refusals as the shell entry point, for a run that reaches this
// script without it. A long interview's plan is what the flow below runs.
const environmentErrors = validateEnvironment(process.env);
if (environmentErrors.length) {
  throw new Error(environmentErrors.join("; "));
}
const longPlan =
  process.env.BROWSER_CHECK_FLOW === "long-interview"
    ? planFromEnv(process.env).plan
    : null;

const soakSeconds = Number(process.env.BROWSER_CHECK_SOAK_SECONDS || "0");
const requireModel = process.env.BROWSER_CHECK_REQUIRE_MODEL === "1";
// strict is the qualification, with the one-watchdog cap; pilot leaves the cap
// out of its verdict and says it did not evaluate qualification.
const soakVerdictMode = parseVerdictMode(
  process.env.BROWSER_CHECK_SOAK_VERDICT_MODE,
);
if (!Number.isSafeInteger(soakSeconds) || soakSeconds < 0) {
  throw new Error(
    "BROWSER_CHECK_SOAK_SECONDS must be a whole number of seconds",
  );
}

/// The Live API closes a socket at about ten minutes. A soak shorter than that
/// proves the room stays up; only one that crosses the cap can prove the
/// replacement kept the conversation.
const CONNECTION_CAP_SECONDS = 600;

/// How long a replacement may take to say something once it has resumed,
/// past the soak's own deadline. The handover itself can take the rest of a
/// `GoAway`'s notice plus a stalled reply's twenty seconds.
const RESUME_GRACE_MS = 45_000;

// What the shared settle needs from this process: the grace the page is given
// and where its per-episode lines go.
const SETTLE = { graceMs: RESUME_GRACE_MS, log: console.log };

function redact(text) {
  let output = String(text);
  // GOOGLE_API_KEYS is the pooled spelling and holds a comma-separated list,
  // so the list as a whole never appears in a message; its members do.
  for (const key of [
    "LIVEKIT_API_KEY",
    "LIVEKIT_API_SECRET",
    "GOOGLE_API_KEY",
    "GOOGLE_API_KEYS",
  ]) {
    for (const value of String(process.env[key] ?? "").split(",")) {
      if (value.trim()) output = output.split(value.trim()).join("[redacted]");
    }
  }
  // A password inside a URL is a credential that no name in the list above
  // can find, because what is exported is the whole URL and what reaches a log
  // is some substring of it. `validate_livekit_url` accepts userinfo, and a
  // `fetch` refusal quotes the URL it refused.
  //
  // The authority ends at `/`, `?` or `#`, and userinfo is everything before
  // the last `@` inside it: the same reading `livekitHttpBase` in
  // livekit-room-service.cjs takes with `lastIndexOf("@")`, so a password
  // containing an `@` is masked whole here rather than left half in the log.
  output = output.replace(
    /([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]+@/gi,
    "$1[redacted]@",
  );
  return output.replace(
    /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,
    "[jwt]",
  );
}

function stopProcessGroup(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill();
  }
}

/// Stops a detached child's process group and waits for it to close, for at
/// most `graceMs`. With `escalate`, a group still running after that gets
/// SIGKILL. A child that already exited is left alone: its group id may belong
/// to something else by now.
async function stopAgentGroup(child, graceMs, escalate) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => child.once("close", resolve));
  stopProcessGroup(child);
  const exited = await Promise.race([
    closed.then(() => true),
    sleep(graceMs).then(() => false),
  ]);
  if (exited || !escalate) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group can exit between the grace period and the kill.
  }
}

/// The whiteboard interview, as far as a run with no credentials can take it.
///
/// The media gate is the assertion, and it is a stronger one than it looks.
/// `init()` builds the board and only then starts the preflight, so anything
/// that throws on the way up stops the page where it stood: the gate sits at
/// "Starting camera and microphone..." for ever and the browser never asks for
/// either device. That is what a `const` still inside its temporal dead zone
/// did here, and every check that reads source text stayed green through it,
/// because the source was right and the order it ran in was not.
async function checkWhiteboardInterview(page, pageErrors) {
  const before = pageErrors.length;
  await page.goto(interviewUrl(PROBLEM_IDS.twoSum, "whiteboard"), {
    waitUntil: "domcontentloaded",
  });

  // The board first, and the order is the point. `init()` builds it and then
  // starts the preflight, so a page that threw on the way up leaves the gate
  // disabled for ever and Playwright reports that as a two-minute click
  // timeout on a button nobody can place. The pens are built in the same
  // function, one line before the preflight, so asking for them first turns
  // that into a sentence naming what stopped.
  try {
    await page.locator("#board-pens button").nth(3).waitFor({ timeout: 15000 });
  } catch {
    const status = await page.locator("#audio-check-status").textContent();
    throw new Error(
      `the board never finished building, so init() stopped before the media preflight it runs next: the gate says ${JSON.stringify(status)}`,
    );
  }
  await page.locator("#board").waitFor({ state: "visible" });
  const pens = await page.locator("#board-pens button").count();
  if (pens !== 4)
    throw new Error(`the board offered ${pens} pens rather than 4`);
  await clearMediaGate(page);
  const clear = page.getByRole("button", { name: "Clear board" });
  if (!(await clear.isDisabled()))
    throw new Error("an empty board offered to clear itself");
  const bounds = await page.locator("#board").boundingBox();
  if (!bounds) throw new Error("the visible board had no drawing bounds");
  await page.mouse.move(bounds.x + 40, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 90, bounds.y + 90);
  await page.mouse.up();
  if (await clear.isDisabled())
    throw new Error("the board could not be cleared after drawing");
  await clear.click();
  if (!(await clear.isDisabled()))
    throw new Error("clearing the board left it non-empty");
  // Clicked rather than only seen enabled: an enabled button over a broken
  // handler is the failure this has to catch.
  const undo = page.getByRole("button", { name: "Undo" });
  if (await undo.isDisabled())
    throw new Error("a cleared board could not be restored with Undo");
  await undo.click();
  if (await clear.isDisabled())
    throw new Error("Undo did not restore the cleared board");
  const redo = page.getByRole("button", { name: "Redo" });
  if (await redo.isDisabled())
    throw new Error("an undone clear could not be redone");
  await redo.click();
  if (!(await clear.isDisabled()))
    throw new Error("Redo did not clear the restored board again");
  // The editor is removed rather than hidden, so its absence is what says the
  // page understood which interview it is holding.
  if (await page.locator(".editor-panel").count()) {
    throw new Error("the editor panel survived into a whiteboard interview");
  }
  const raised = pageErrors.slice(before);
  if (raised.length) {
    throw new Error(`the whiteboard interview raised:\n${raised.join("\n")}`);
  }
  console.log(
    "whiteboard: the board drew, cleared, undid and redid the clear, and opened the media gate behind it",
  );
}

/// The interview page gates the room join on local media, with no bypass, so
/// every run clears it the way a candidate would. Fake browser devices drive
/// the level meter.
async function clearMediaGate(page, guard = (dispatch) => dispatch()) {
  const gate = page.locator("#audio-check");
  await gate.waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: "Play test tone" }).click();
  await page.getByRole("button", { name: "I heard it" }).click();
  if ((await page.locator("#audio-output-state").innerText()) !== "Confirmed") {
    throw new Error("output confirmation did not render immediately");
  }
  const join = page.getByRole("button", { name: "Start interview" });
  await join.waitFor();
  for (let i = 0; i < 60 && (await join.isDisabled()); i++) {
    await page.waitForTimeout(500);
  }
  if (await join.isDisabled()) {
    throw new Error(
      `media gate never opened: ${await page.locator("#audio-check-status").textContent()}`,
    );
  }
  // The long interview's join is its first budgeted action.
  await guard(() => join.click());
  await gate.waitFor({ state: "hidden" });
}

function isAgentParticipant(participant) {
  return (
    participant.permission?.agent === true ||
    String(participant.kind) === "AGENT"
  );
}

function agentParticipantIdentities(participants) {
  return participants
    .filter(isAgentParticipant)
    .map((participant) => participant.identity)
    .sort();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/// The dispatched agent logs through the server, so this is where its runtime
/// lines land. Absent for the flows that run no server, and redacted here
/// rather than at each caller because both of them put it in front of a human.
function readServerLog() {
  if (!process.env.SERVER_LOG || !fs.existsSync(process.env.SERVER_LOG))
    return "";
  return redact(fs.readFileSync(process.env.SERVER_LOG, "utf8"));
}

/// The lines SERVER_LOG gained since the last call, complete ones only and
/// redacted, so a reader that polls it does not read the whole file each time.
function serverLogTail() {
  const file = process.env.SERVER_LOG;
  const tail = file ? createLogTail(file) : () => "";
  return () => redact(tail());
}

/// Prints each timing line a socket replacement of this room logged, once, as
/// the soak sees it. A pass otherwise leaves nothing to read them from, and the
/// agent's output is a rolling window, so they are taken on the way past. The
/// first audio line is not required: it is left out on purpose when the
/// briefing asked for no reply, or its wait is no longer the replacement's.
function reportRotationLines(log, room, reported) {
  for (const line of completeLines(log)) {
    if (!/^replacement( first audio)?: /.test(line) || reported.has(line))
      continue;
    if (!line.endsWith(` room=${room}`)) continue;
    reported.add(line);
    console.log(line);
  }
}

/// Raised to leave with a specific exit code rather than the plain failure's.
class LongInterviewExit extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/// Plays the long interview's schedule into one real session, holds it to the
/// plan's observation target, ends it deliberately and judges the run from its
/// evidence (scripts/long-interview-driver.cjs). The driver dispatches every
/// scripted action through the run budget; this function only lets it reach
/// the page and the logs.
async function longInterview(
  page,
  roomName,
  agentOutput,
  tokenDurations,
  failure,
  runStartMs,
  prepared,
  runBudget,
  tokenRequestsMs,
  joinGuarded,
  tokenExpiredNow,
  probing = false,
) {
  const plan = longPlan;
  const countdownStartS = parseCountdown(
    await page.locator("#timer").innerText(),
  );
  const readAtMs = Date.now();
  // The interview began when the page's own countdown began, so the target is
  // measured on that clock rather than from whenever this function was called.
  const interviewStartMs =
    readAtMs - (plan.durationMin * 60 - (countdownStartS ?? 0)) * 1000;

  // Latched as they go past: the agent's output is a rolling window, and a
  // 90 minute interview outlasts it many times over.
  const bootstrap = new Set();
  const deadline = new Set();
  const evidence = new Map();
  const episodeLines = new Map();
  const seen = { goAway: false, expired: false };
  const replacements = [];
  let ended = false;
  let browserDisconnected = false;
  page.once("close", () => {
    browserDisconnected = !ended;
  });
  // Only what the server's log gained since the last read. Everything below
  // accumulates, and reading and redacting the whole log on every tick costs
  // more the longer the interview has run, in the loop that times the stimuli.
  const newServerLines = serverLogTail();
  const refresh = () => {
    const log = `${agentOutput.join("")}\n${newServerLines()}`;
    for (const minutes of bootstrapMinutes(log, roomName))
      bootstrap.add(minutes);
    for (const minutes of deadlineMinutes(log, roomName)) deadline.add(minutes);
    for (const line of clockEvidenceLines(log, roomName))
      evidence.set(line, true);
    // The agent's output is a rolling window, so the rotation lines are kept
    // as they go past for the end-of-run classes.
    for (const line of episodeEvidenceLines(log, roomName))
      episodeLines.set(line, true);
    latchHandovers(log, roomName, seen, replacements);
  };
  let nextProgress = 0;
  const observe = async () => {
    refresh();
    const elapsedS = Math.floor((Date.now() - interviewStartMs) / 1000);
    if (elapsedS >= nextProgress) {
      console.log(
        `long-interview: ${elapsedS}s of ${plan.observationTargetS}s observed`,
      );
      nextProgress = elapsedS + 300;
    }
  };

  const pageSide = pageController(page, {
    selectLanguage,
    mode: prepared.mode,
  });
  const controller = {
    ...pageSide,
    // The server-deadline route sends nothing: it waits for the agent's own
    // deadline line, then for what the page shows after it.
    async awaitServerDeadline() {
      const until = Date.now() + 30000;
      while (!deadline.size && Date.now() < until) {
        refresh();
        await sleep(500);
      }
      return pageSide.awaitServerDeadline();
    },
  };
  const swapMarker = probing
    ? startSwapMarker({
        page,
        roomName,
        agentOutput,
        newLines: serverLogTail(),
      })
    : null;
  // The schedule's clock starts here: connected, greeted, the join already
  // dispatched through the budget by the media gate.
  let run;
  try {
    run = await runLongInterview({
      plan,
      schedule: prepared.schedule,
      playback: prepared.playback,
      clipSource: prepared.clipSource,
      budget: runBudget,
      controller,
      joinedAtMs: Date.now(),
      interviewStartMs,
      joinDispatched: joinGuarded,
      observe,
      failure: failure() ?? new Promise(() => {}),
    });
  } finally {
    await swapMarker?.halt();
  }
  ended = true;
  refresh();
  const clock = parseClock(`${[...evidence.keys()].join("\n")}\n`, roomName);
  const observation = judgeObservation(plan, {
    tokenDurationsMin: tokenDurations,
    bootstrapDurationsMin: [...bootstrap],
    deadlineDurationsMin: [...deadline],
    countdownStartS,
    countdownSlackS: (readAtMs - runStartMs) / 1000 + 5,
    clock,
    harnessStartMs: runStartMs,
    nowMs: Date.now(),
    observedS: Math.floor(
      ((run.observationEndMs ?? Date.now()) - interviewStartMs) / 1000,
    ),
    graceStimuli: 0,
  });
  const episodeText = `${[...episodeLines.keys()].join("\n")}\n`;
  const episodes = parseEpisodes(episodeText, roomName);
  // A probe that could not mark or settle leaves the signal not assessed
  // rather than failing the run.
  let audio = null;
  let replies = null;
  if (swapMarker) {
    try {
      await swapMarker.stop();
      replies = judgeEpisodeReplies(
        episodes,
        parseObligations(episodeText, roomName),
        true,
      );
      audio = await judgeSettledSwapAudio(
        page,
        replies,
        "long-interview",
        SETTLE,
      );
    } catch (error) {
      console.error(`long-interview: decoded audio not assessed: ${error}`);
    }
    await page
      .evaluate(() => globalThis.__finishJimAudioProbe(true))
      .catch(() => null);
  }
  const log = `${agentOutput.join("")}\n${readServerLog()}`;
  const serverLog = process.env.SERVER_LOG;
  const logsComplete =
    Boolean(serverLog) &&
    fs.existsSync(serverLog) &&
    fs.statSync(serverLog).size > 0 &&
    log.endsWith("\n");
  const finished = finalizeLongRun({
    plan,
    mode: prepared.mode,
    schedule: prepared.schedule,
    playback: prepared.playback,
    clipSource: prepared.clipSource,
    run,
    observation,
    clock,
    tokenRequestsMs,
    episodes: episodes.episodes,
    unmatchedEpisodes: episodes.unmatched,
    rotation: { replacements, ...seen },
    audio,
    replies,
    logs: { truncated: false, evicted: false, complete: logsComplete },
    browserDisconnected,
    tokenExpired: tokenExpiredNow(),
    launchMs: runStartMs,
    // The worker's own end. The process-level teardown and the check for what
    // was left active belong after it, so cleanup is reported unknown until a
    // reader that runs after teardown supplies it.
    teardownEndMs: Date.now(),
    cleanup: undefined,
  });
  const { report } = finished;
  console.log(
    `long-interview verdict=${finished.exitCode === 0 ? "pass" : "fail"} status=${report.status} run_kind=${plan.runKind} end_mode=${plan.endMode} duration_min=${plan.durationMin} observation_target_s=${plan.observationTargetS} clip_source=${report.clip_source} speech_run=${report.speech_run} full_interview=${report.full_interview} assessment_scope=${report.assessment_scope} qualification=${report.qualification}`,
  );
  if (report.validation_fixture) {
    console.log(
      "long-interview: TONE VALIDATION FIXTURE, no speech was played and no model answer was asked for; this is not a speech run",
    );
  }
  if (process.env.BROWSER_CHECK_CAPTURE) {
    longCaptureWritten = true;
    fs.writeFileSync(
      process.env.BROWSER_CHECK_CAPTURE,
      JSON.stringify(
        {
          mode: process.env.BROWSER_CHECK_AGENT,
          flow: "long-interview",
          plan,
          result: observation,
          report,
        },
        null,
        2,
      ),
    );
  }
  writeArtifacts(process.env, finished.resolved);
  if (finished.exitCode !== 0) {
    const reasons = finished.failures.concat(
      finished.resolved.artifacts.flatMap((a) => a.reasons),
    );
    throw new LongInterviewExit(
      `long interview ${report.status}: ${reasons.join("; ")}`,
      finished.exitCode,
    );
  }
}

/// Raised when a soak learned nothing about the handover, so a runner can tell
/// it from a failure: the process exits with SOAK_INCONCLUSIVE_EXIT, which
/// scripts/browser-check.sh passes on unchanged.
const SOAK_INCONCLUSIVE_EXIT = 77;
class InconclusiveSoak extends Error {}

/// Holds a real room open without making the browser a second interviewer, and
/// judges the handover onto a new socket. Only ever reached past the connection
/// cap, because a shorter soak is refused before the interview starts rather
/// than run to no purpose.
///
/// Presence is only the first thing that has to be true: the interviewer stays
/// in the room whether the transport was replaced early, replaced late, or
/// rebuilt without the conversation. What the runtime logs about each
/// replacement (soak-judge.cjs) says which it was, and the reply that
/// replacement owed, matched by obligation and episode ids, says whether the
/// interview went on. The transcript the page shows is not evidence of it: a
/// row from before the swap, or from another recovery, would satisfy any
/// count.
async function soakInterview(
  page,
  roomName,
  agentIdentity,
  agentOutput,
  probing,
) {
  const deadline = Date.now() + soakSeconds * 1000;

  // Latched on the way past rather than read at the end: agentOutput is a
  // rolling window, so whatever the agent logs over the rest of the soak can
  // evict the lines this is looking for.
  const seen = { goAway: false, expired: false };
  const replacements = [];
  const reported = new Set();
  // Every complete line of this room that the per-episode judge reads, kept
  // as it goes past for the same reason: the agent's output is a rolling
  // window.
  const evidence = new Map();

  // Only what the server's log gained since the last read: everything below
  // accumulates.
  const newServerLines = serverLogTail();
  const refresh = () => {
    const log = `${agentOutput.join("")}\n${newServerLines()}`;
    reportRotationLines(log, roomName, reported);
    for (const line of [
      ...episodeEvidenceLines(log, roomName),
      ...clockEvidenceLines(log, roomName),
    ]) {
      evidence.set(line, true);
    }
    latchHandovers(log, roomName, seen, replacements);
  };
  const evidenceText = () => `${[...evidence.keys()].join("\n")}\n`;
  const coverage = (final) =>
    judgeEpisodeReplies(
      parseEpisodes(evidenceText(), roomName),
      parseObligations(evidenceText(), roomName),
      final,
    );
  const failure = (reasons) =>
    new Error(`${reasons.join("; ")} during ${soakSeconds}s soak`);
  const judge = (final) =>
    judgeSoak({ replacements, ...seen, final, mode: soakVerdictMode });
  const exposureNow = () => soakExposure(parseClock(evidenceText(), roomName));
  const record = (soak, replies, audio) => {
    soakSummary = soakResult({
      soak,
      replies,
      audio,
      exposure: exposureNow(),
    });
    if (process.env.BROWSER_CHECK_SOAK_RESULT) {
      fs.writeFileSync(
        process.env.BROWSER_CHECK_SOAK_RESULT,
        `${JSON.stringify(soakSummary, null, 2)}\n`,
      );
    }
    return soakSummary;
  };

  const swapMarker = probing
    ? startSwapMarker({
        page,
        roomName,
        agentOutput,
        newLines: serverLogTail(),
      })
    : null;
  const stopMarking = async () => swapMarker?.stop();

  try {
    let nextRefresh = 0;
    let nextHealthCheck = 0;
    while (Date.now() < deadline) {
      await sleep(Math.min(1000, deadline - Date.now()));
      if (Date.now() < nextRefresh) continue;
      nextRefresh = Date.now() + 5_000;
      refresh();
      if (Date.now() < nextHealthCheck) continue;
      nextHealthCheck = Date.now() + 15_000;
      const participants = await listRoomParticipants(roomName);
      if (!agentParticipantIdentities(participants).includes(agentIdentity)) {
        throw new Error(`interviewer left during ${soakSeconds}s soak`);
      }

      // Reported where it happened rather than as a missing handover at the end.
      // Not yet final: a GoAway is seen up to its notice before the replacement
      // it asks for, and a soak that has seen no GoAway has not failed.
      const so_far = judge(false);
      if (so_far.verdict === "fail") {
        record(so_far, null, null);
        throw failure(so_far.reasons);
      }
    }

    // A GoAway read on the last tick has not had its notice to be acted on, so
    // its replacement gets a bounded window of its own before its absence counts.
    const handoverBy = Date.now() + RESUME_GRACE_MS;
    refresh();
    while (
      seen.goAway &&
      !replacements.some(isRotation) &&
      judge(false).verdict !== "fail" &&
      Date.now() < handoverBy
    ) {
      await sleep(1000);
      refresh();
    }
    const final = judge(true);
    if (final.verdict === "inconclusive") {
      record(final, null, null);
      throw new InconclusiveSoak(final.reasons.join("; "));
    }
    if (final.verdict === "fail") {
      record(final, null, null);
      throw failure(final.reasons);
    }
    if (final.watchdogRebuildsTotal > 0) {
      console.log(
        `soak: ${final.watchdogRebuildsTotal} rebuild(s) from local state after a reply timeout, ${final.strictCapEligibleTotal} counting toward the strict cap`,
      );
    }
    for (const note of final.diagnostics) console.log(`soak: ${note}`);

    // Each replacement is held to the reply it owed. The last one may have been
    // read on the final tick and its reply still be on the way, so it gets a
    // bounded window before a reply that has not finished counts against it.
    const replyBy = Date.now() + RESUME_GRACE_MS;
    while (coverage(false).verdict === "pending" && Date.now() < replyBy) {
      await sleep(1000);
      refresh();
    }
    refresh();
    await stopMarking();
    const replies = coverage(true);
    const parsedEpisodes = parseEpisodes(evidenceText(), roomName);
    const unaccounted = replacementsWithoutEpisode(
      replacements,
      parsedEpisodes.episodes,
    );
    if (parsedEpisodes.episodes.length === 0 || unaccounted.length > 0) {
      replies.verdict = "fail";
      replies.ok = false;
      replies.reasons.push(
        unaccounted.length > 0
          ? `${unaccounted.length} logged replacement(s) have no installed start/end episode: ${unaccounted.map((r) => r.episode).join(",")}`
          : "a rotation was logged but no replacement start/end lines were",
      );
    }
    for (const e of replies.episodes) {
      console.log(
        `soak episode ${e.episode} trigger=${e.trigger} result=${e.result}: ${e.status} (${e.class}) ${e.reasons.join("; ")}`,
      );
    }

    // The decoded audio each answered swap owes. The page is given the rest of
    // the grace for the first Speaking transition after the last swap, then
    // cancels what still waits, and an unsampled swap counts against the soak.
    let audio = null;
    if (probing) {
      audio = await judgeSettledSwapAudio(page, replies, "soak", SETTLE);
    }

    const result = record(final, replies, audio);
    const detail = [...replies.reasons, ...(audio?.reasons ?? [])];
    console.log(
      `soak verdict mode=${result.mode} verdict=${result.verdict} structural=${result.structural_verdict} strict=${result.strict_verdict} qualification=${result.qualification} watchdog_rebuilds_total=${result.watchdog_rebuilds_total} strict_cap_eligible_total=${result.strict_cap_eligible_total} exposure_s=${result.exposure_s ?? "unknown"}`,
    );
    if (result.mode === "pilot") {
      console.log(
        `soak pilot: structural ${result.structural_verdict}, strict ${result.strict_verdict}; qualification was not evaluated, so this run does not qualify the soak`,
      );
    }
    if (result.verdict !== "pass") {
      throw failure(detail.length > 0 ? detail : final.reasons);
    }
  } finally {
    await swapMarker?.halt();
  }
}

/// scripts/session-cookie.sh hands over a bare `name=value`, attributes already
/// stripped, so this only has to split on the first `=`.
function sessionCookieHeader(cookie) {
  const [name, ...value] = String(cookie || "").split("=");
  if (!name || value.length === 0) return null;
  return { name, value: value.join("=") };
}

async function isolateRustAgent(
  roomName,
  rustAgentIdentity,
  timeoutMs = 120000,
) {
  const started = Date.now();
  let lastAgentParticipants = [];
  while (Date.now() - started < timeoutMs) {
    let participants;
    try {
      participants = await listRoomParticipants(roomName);
    } catch (error) {
      if (isGone(error)) {
        await sleep(500);
        continue;
      }
      throw error;
    }
    let removed = false;
    for (const participant of participants) {
      if (
        isAgentParticipant(participant) &&
        participant.identity !== rustAgentIdentity
      ) {
        await removeParticipant(roomName, participant.identity);
        removed = true;
      }
    }
    if (removed) {
      await sleep(500);
      continue;
    }
    lastAgentParticipants = agentParticipantIdentities(participants);
    if (
      lastAgentParticipants.length === 1 &&
      lastAgentParticipants[0] === rustAgentIdentity
    ) {
      return lastAgentParticipants;
    }
    await sleep(500);
  }
  throw new Error(
    `room agents not isolated\n${JSON.stringify(lastAgentParticipants)}`,
  );
}

(async () => {
  let browser;
  let rustAgent;
  let compilerExplorerMock;
  let agentDone = false;
  const diagnosticStreams = [];

  // Before a browser or an agent exists: a run launched by
  // scripts/interview-run-budget.py joins its budget here, and a manifest the
  // launcher did not hash, or a launcher that cannot be reached, ends the check
  // while nothing has been spent. Scripted actions are dispatched through
  // `runBudget.guarded(id, ...)`: the long-interview flow below does that for
  // every action of its schedule, and any other flow only proves the run is
  // permitted to start.
  let runBudget = null;
  try {
    // Unbudgeted checks must not gain an await before the browser launches.
    if (
      Object.keys(process.env).some(
        (name) =>
          name.startsWith("BROWSER_CHECK_RUN_") ||
          name === "BROWSER_CHECK_BUDGET_SOCKET",
      )
    ) {
      runBudget = await loadRunBudget(process.env);
    }
  } catch (error) {
    if (!(error instanceof BudgetDenied)) throw error;
    console.error(`run budget refused the check: ${error.message}`);
    process.exit(2);
  }
  if (runBudget) {
    console.log(
      `run budget joined: ${runBudget.runId}, ${runBudget.actions.length} scripted actions`,
    );
    // The worker runs in its own session, so a killed launcher does not take
    // it down; between scheduled permits nothing else would notice.
    watchLauncher(runBudget, {
      onLost: async () => {
        console.error("run budget launcher is gone; stopping the check");
        // The agent is detached, so neither this exit nor the shell reaches
        // it, and the launcher that would have reaped it is the one that died.
        await stopAgentGroup(rustAgent, 1500, true).catch(() =>
          console.error("agent stop failed during launcher cleanup"),
        );
        await drainDiagnosticStreams(diagnosticStreams, 1500).catch(() => {});
        const closing = browser ? browser.close().catch(() => {}) : null;
        await Promise.race([closing, new Promise((r) => setTimeout(r, 2000))]);
        process.exit(4);
      },
    }).unref();
  }
  // The schedule, its clips and their pin in the budget are judged here, with
  // nothing spent and no browser open, so a run that has no recorded speech
  // stops before it joins a room.
  let longPrepared = null;
  if (longPlan) {
    try {
      longPrepared = prepareLongRun({
        env: process.env,
        plan: longPlan,
        budget: runBudget,
      });
    } catch (error) {
      if (!(error instanceof DriverRefused)) throw error;
      console.error(redact(error.message));
      process.exit(2);
    }
    console.log(
      `long-interview clips: ${longPrepared.clipSource.kind}, ${longPrepared.schedule.steps.length} scripted steps, ${longPrepared.schedule.actions.length} budgeted actions`,
    );
  }

  // The clip, the isolated config and the budget's replay action are judged
  // here, with nothing spent and no browser open, so a run that cannot replay
  // stops before it joins a room.
  let replayFixture = null;
  if (process.env.BROWSER_CHECK_FLOW === "named-replay") {
    try {
      replayFixture = loadFixture(
        process.env.BROWSER_CHECK_REPLAY_MANIFEST,
        "browser",
      );
      requireNamedReplayInputs({ env: process.env, runBudget });
    } catch (error) {
      console.error(redact(error.message));
      process.exit(2);
    }
  }

  try {
    browser = await chromium.launch({
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        // The long interview's injected microphone is an AudioContext, which
        // Chromium holds suspended until a gesture; the media gate would read
        // it as a microphone that carries no sound.
        ...(process.env.BROWSER_CHECK_FLOW === "long-interview"
          ? ["--autoplay-policy=no-user-gesture-required"]
          : []),
        ...(process.env.BROWSER_CHECK_BARGE_AUDIO_FILE &&
        process.env.BROWSER_CHECK_FLOW !== "barge"
          ? [
              `--use-file-for-fake-audio-capture=${process.env.BROWSER_CHECK_BARGE_AUDIO_FILE}`,
            ]
          : []),
      ],
    });
  } catch (error) {
    console.error(String(error && error.message ? error.message : error));
    console.error(
      "Set PLAYWRIGHT_PATH to an installed Playwright module path and install Chromium for that runner.",
    );
    process.exit(1);
  }

  let operationFailed = false;
  try {
    const page = await browser.newPage();
    let bargeReplay = null;
    let namedReplay = null;
    let jimAudio = null;
    let probingAudio = false;
    let probingSwapAudio = false;
    if (process.env.BROWSER_CHECK_FLOW === "barge") {
      await page.addInitScript(
        installBargeReplay,
        fs
          .readFileSync(process.env.BROWSER_CHECK_BARGE_AUDIO_FILE)
          .toString("base64"),
      );
    }
    if (replayFixture) {
      await page.addInitScript(
        installNamedReplay,
        replayFixture.bytes.toString("base64"),
      );
    }
    // Playwright defaults both of these to 30s, which is generous until the
    // machine is busy and then is not. `interview.js` is a module with a
    // top-level await, so DOMContentLoaded does not fire until the problem
    // fetch and the whole module graph have resolved; on a loaded runner that
    // navigation alone has been measured past thirty seconds, and the check
    // failed on the clock rather than on anything it was asserting.
    //
    // One number in one place rather than a timeout argument sprinkled down the
    // flows. It costs nothing when things are fast, because every wait returns
    // as soon as its condition holds. It costs two minutes only when something
    // is genuinely broken, which is a bill worth paying to stop a green gate
    // going red for being run at a busy moment.
    page.setDefaultTimeout(120000);
    page.setDefaultNavigationTimeout(120000);
    // Keep only registry URLs, so unrelated responses cannot satisfy delivery
    // or grow the set throughout a long interview.
    const { SUPPORTED_MODELS } = await import("../web/avatar/model.js");
    const { LOAD_TIMEOUT_MS, avatarPrepareTimeoutMs } =
      await import("../web/avatar/avatar.js");
    // An adopted preflight and its recovery each have preparation and rendering
    // budgets. This observation cap allows both builds to settle.
    const avatarObservationMs =
      2 * (avatarPrepareTimeoutMs() + LOAD_TIMEOUT_MS);
    const modelUrls = new Set(SUPPORTED_MODELS.map((model) => model.url));
    const deliveredModels = new Set();
    page.on("response", (response) => {
      const delivered = response.status() === 200 || response.status() === 304;
      if (modelUrls.has(response.url()) && delivered)
        deliveredModels.add(response.url());
    });
    // The avatar degrades to a neutral panel on every failure, by design, which
    // means a broken model and an absent one look identical from the DOM. The
    // console is the only place that says which, so a failure quotes it.
    const consoleErrors = [];
    page.on("console", (message) => {
      const text = message.text();
      // One prefix, not an allowlist of English sentences. The previous filter
      // named two diagnostics by their opening words and silently dropped the
      // other two, which is the swallowed-signal bug it exists to catch,
      // reproduced one layer out. Everything else at warning level here is GL
      // and fake-media noise.
      const ours = text.startsWith("codetrial ");
      if (
        message.type() === "error" ||
        (message.type() === "warning" && ours)
      ) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    // The same errors again, on a list of their own. They belong in
    // `consoleErrors` for the diagnostics that quote it, and a flow that wants
    // to assert nothing threw cannot ask that list: offline practice warns
    // there legitimately, and so does the avatar when its model is absent.
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    // "status of 500" with no URL is not a diagnosis, so pair every failing
    // response with the thing that was being fetched.
    page.on("response", (response) => {
      if (response.status() >= 400)
        consoleErrors.push(`HTTP ${response.status()} ${response.url()}`);
    });
    page.on("requestfailed", (request) =>
      consoleErrors.push(
        `request failed ${request.url()}: ${request.failure()?.errorText}`,
      ),
    );
    const sessionCookie = sessionCookieHeader(
      process.env.BROWSER_CHECK_SESSION_COOKIE,
    );
    if (sessionCookie) {
      await page.context().addCookies([
        {
          ...sessionCookie,
          url: process.env.BASE_URL,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    }
    let compilerExplorerBaseUrl =
      process.env.BROWSER_CHECK_COMPILER_EXPLORER_BASE_URL;
    if (compilerExplorerBaseUrl === "mock") {
      compilerExplorerMock = await startCompilerExplorerMock();
      compilerExplorerBaseUrl = compilerExplorerMock.url;
    }
    // Not in mock mode. An init script runs before `/runtime-config.js`, which
    // then assigns the same global, so a value injected here is overwritten
    // before `web/compiler-explorer.js` reads it; that ordering is fixed, and
    // it is why mock mode intercepts requests instead of injecting. Under
    // interception the page needs no injection at all: it computes the real
    // origin, exactly as in production, and the request is answered before it
    // leaves.
    if (compilerExplorerBaseUrl !== "__default__" && !compilerExplorerMock) {
      await page.addInitScript((baseUrl) => {
        globalThis.CODETRIAL_COMPILER_EXPLORER_BASE_URL = baseUrl;
      }, compilerExplorerBaseUrl);
    }
    if (compilerExplorerMock) {
      // Route interception, not the init script above.
      //
      // `/runtime-config.js` assigns the same global, and it loads after any
      // init script, so the page always ended up with the server's origin and
      // the mock server sat there receiving nothing. Counting its requests said
      // zero while the check passed, because the real service returns the same
      // answers the mock was built to fake: the flow was hitting godbolt.org
      // and calling itself hermetic.
      //
      // Intercepting by URL pattern does not care what the page computed. The
      // browser still believes it is talking to the real origin, so the CSP,
      // which is built from that same origin, is exercised rather than
      // sidestepped.
      await page.route("**/api/compiler/**", async (route) => {
        const request = route.request();
        const response = await fetch(
          `${compilerExplorerMock.url}${new URL(request.url()).pathname}`,
          {
            method: request.method(),
            headers: { "Content-Type": "application/json" },
            body: request.postData() ?? undefined,
          },
        );
        await route.fulfill({
          status: response.status,
          contentType: "application/json",
          body: await response.text(),
        });
      });
    }
    const mode = process.env.BROWSER_CHECK_AGENT;
    const flow = process.env.BROWSER_CHECK_FLOW;
    // Real LiveKit and Gemini credentials are in play, so a fallback to offline
    // practice is a failure rather than a graceful degradation. In `rust` this
    // script starts the agent; in `dispatch` the server does, which is the
    // whole point of that mode.
    const credentialed = mode === "rust" || mode === "dispatch";

    // A soak below the cap outlives no socket, so it would hold a real
    // interview open for minutes and prove only that the room stayed up.
    if (flow === "soak" && soakSeconds < CONNECTION_CAP_SECONDS) {
      throw new Error(
        `BROWSER_CHECK_SOAK_SECONDS=${soakSeconds} is under the ${CONNECTION_CAP_SECONDS}s connection cap, so no handover would happen`,
      );
    }
    let agentFailure;
    const agentOutput = [];
    let sawRustMetadataConfig = false;
    const never = new Promise(() => {});
    let roomName;
    let rustAgentIdentity;
    let rustAgentParticipants = [];
    function startRustAgent(room) {
      // The same `--config` the server was started with. `provider_dir` is
      // the config file's directory, so an agent left to find its own would
      // route against a different pool than the server it is answering for.
      //
      // A budgeted run starts the executable its manifest pinned. Building one
      // here would spend the paid window on a binary nobody hashed.
      const prebuilt = process.env.BROWSER_CHECK_PREBUILT_BIN;
      const agentArguments = [
        "run-livekit",
        room,
        "--config",
        process.env.BROWSER_CHECK_CONFIG_PATH,
      ];
      rustAgent = spawn(
        prebuilt || "cargo",
        prebuilt ? agentArguments : ["run", "--quiet", "--", ...agentArguments],
        {
          cwd: process.env.ROOT,
          detached: true,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      for (const stream of [rustAgent.stdout, rustAgent.stderr]) {
        diagnosticStreams.push(
          captureDiagnosticStream(stream, {
            floor: floorLogPath,
            latency: latencyLogPath,
          }),
        );
        stream.on("data", (chunk) => {
          const text = redact(chunk);
          if (
            text.includes(
              `problem=two-sum duration=${pageDurationMin(process.env)}min`,
            )
          )
            sawRustMetadataConfig = true;
          agentOutput.push(text);
          while (agentOutput.join("").length > 12000) agentOutput.shift();
        });
      }
      agentFailure = new Promise((_, reject) => {
        rustAgent.once("exit", (code, signal) => {
          if (!agentDone && (code !== 0 || signal)) {
            reject(
              new Error(
                `rust agent exited early: code=${code} signal=${signal}\n${agentOutput.join("")}`,
              ),
            );
          }
        });
      });
      // The agent can die before anything races this promise, and an
      // unobserved rejection takes the whole check down with a stack trace
      // instead of the agent output above.
      agentFailure.catch(() => {});
    }
    async function runAndExpectScore(problemId, passed, timeout = 30000) {
      const total = scenario(problemId).caseCount;
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page
        .getByRole("button", { name: "Run tests" })
        .waitFor({ timeout });
      try {
        await page
          .getByText(`Test results · ${passed}/${total}`)
          .waitFor({ timeout });
      } catch (error) {
        const label = await page
          .locator("#results-label")
          .innerText()
          .catch(() => "");
        const body = await page
          .locator("#results-body")
          .innerText()
          .catch(() => "");
        throw new Error(
          `expected ${passed}/${total} test results, got ${label}\n${body}`,
        );
      }
    }
    function runAndExpectPassing(problemId, timeout = 30000) {
      return runAndExpectScore(
        problemId,
        scenario(problemId).caseCount,
        timeout,
      );
    }
    // Unlike the node tests' injected loader, this checks the real renderer.
    async function checkAvatar(model) {
      // Explicit, because the avatar is hidden below a CSS breakpoint and
      // Playwright's default 1280x720 sits close enough to it that the check
      // would silently depend on a default nobody chose.
      // The browser launches with --use-fake-ui-for-media-stream, which is why
      // no other flow in this file grants permissions.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(interviewUrl(PROBLEM_IDS.twoSum), {
        waitUntil: "domcontentloaded",
      });
      await page.locator("#audio-check").waitFor({ state: "visible" });
      await page.locator("#interviewer-avatar").selectOption(model.id);
      await clearMediaGate(page);
      await page.locator("#jim-avatar").waitFor({ timeout: 30000 });
      // Replacement can briefly be stopped while the previous parse settles.
      await page
        .waitForFunction(
          () =>
            ["ready", "unavailable", "degraded"].includes(
              document.querySelector("#jim-avatar")?.dataset.avatarState,
            ),
          null,
          { timeout: avatarObservationMs },
        )
        .catch(() => {
          throw new Error("the avatar remained unsettled");
        });

      // One read of every fact the verdict depends on. Separate calls could
      // straddle an automatic turn-off and see a "ready" state beside a
      // released canvas, which is a race and not a broken avatar.
      const snapshot = () =>
        page.evaluate(() => {
          const mount = document.querySelector("#jim-avatar");
          const fallback = document.querySelector("#jim-avatar-fallback");
          return {
            state: mount?.dataset.avatarState ?? null,
            renderedModelId: mount?.dataset.avatarModel ?? null,
            canvases: mount?.querySelectorAll("canvas").length ?? 0,
            boxHidden: mount?.hidden ?? false,
            banner:
              document.querySelector("#presence-banner")?.innerText.trim() ??
              "",
            fallbackVisible:
              !!fallback &&
              fallback.getClientRects().length > 0 &&
              getComputedStyle(fallback).visibility !== "hidden",
            note:
              document.querySelector("#jim-avatar-note")?.innerText.trim() ??
              "",
          };
        });
      let view = await snapshot();

      if (view.state === "ready") {
        // Counts real render calls. The previous version sampled toDataURL
        // once, waited, and then compared that one sample against a length
        // threshold, so it had no "after" and passed on a cleared buffer.
        // Reading pixels back would need preserveDrawingBuffer; a counter the
        // renderer increments is cheaper and unambiguous.
        const first = await page.evaluate(
          () => window.__codetrialAvatarFrames?.() ?? null,
        );
        if (first === null)
          throw new Error("the page exposed no avatar frame counter");
        // Waits for the condition instead of sleeping past it: the next frame
        // lands in about 33 ms, so a fixed 500 ms sleep spent most of itself
        // waiting for something already true.
        await page
          .waitForFunction(
            (from) =>
              (window.__codetrialAvatarFrames?.() ?? 0) > from ||
              document.querySelector("#jim-avatar")?.dataset.avatarState ===
                "degraded",
            first,
            { timeout: 5000 },
          )
          .catch(() => {
            throw new Error(
              `the avatar render loop is not running: stuck at ${first} frames`,
            );
          });
        view = await snapshot();
      }
      const {
        state: avatarState,
        renderedModelId,
        canvases,
        boxHidden,
        banner,
        fallbackVisible,
        note,
      } = view;
      const modelDelivered = deliveredModels.has(model.url);
      if (requireModel && !modelDelivered)
        throw new Error("the pinned avatar model was never delivered");
      if (avatarState === "ready") {
        if (renderedModelId !== model.id)
          throw new Error(
            `expected rendered model ${model.id}, found ${renderedModelId}`,
          );
        if (canvases !== 1)
          throw new Error(
            `a rendered avatar needs exactly one canvas, found ${canvases}`,
          );
        if (fallbackVisible)
          throw new Error(
            "the neutral panel is still covering a rendered avatar",
          );
      } else if (avatarState === "degraded") {
        console.log("avatar: degraded under load");
        if (requireModel)
          throw new Error("the required avatar was retired under load");
        if (canvases !== 0)
          throw new Error("a degraded avatar must release its canvas");
        if (!boxHidden)
          throw new Error("a degraded avatar must give its box back");
        if (!banner.includes("keep the interview responsive"))
          throw new Error(
            `a degraded avatar must explain the performance fallback in the presence banner, got: ${banner}`,
          );
      } else if (avatarState === "unavailable") {
        if (canvases !== 0)
          throw new Error(
            "an unavailable avatar must not leave a canvas behind",
          );
        if (!fallbackVisible)
          throw new Error(
            "the neutral panel must be visible when the avatar is unavailable",
          );
        if (!/avatar is unavailable/.test(note))
          throw new Error(`the neutral panel must say why, got: ${note}`);
        if (modelDelivered) {
          // The model is fetched from a third-party host now, so an offline or
          // firewalled runner reaching the neutral panel is correct behavior
          // and not a failure. A 200 for the pinned URL removes that excuse:
          // the bytes arrived, and everything after that is this repo's, which
          // is a broken avatar wearing the same panel as an unreachable one.
          throw new Error(
            `the pinned model was delivered but did not render:\n${consoleErrors.join("\n") || "(no console errors captured)"}`,
          );
        }
        console.log(
          "avatar: the pinned model was never delivered, so the neutral panel is the correct result",
        );
      } else {
        throw new Error(`unexpected avatar state: ${avatarState}`);
      }
    }

    if (flow === "avatar") {
      for (const model of SUPPORTED_MODELS) {
        console.log(`avatar: checking ${model.id}`);
        try {
          await checkAvatar(model);
        } catch (error) {
          throw new Error(`avatar ${model.id}: ${error.message}`, {
            cause: error,
          });
        }
      }
      return;
    }

    if (mode === "home") {
      await page.goto(process.env.BASE_URL, { waitUntil: "domcontentloaded" });
      await page
        .getByRole("heading", {
          name: "Start Interview",
          level: 1,
          exact: true,
        })
        .waitFor();
      await page.getByRole("button", { name: "Start interview" }).waitFor();

      // The picker offers only checked difficulties and defaults to Medium.
      // Set Easy before opening the modal, while background controls can still
      // receive input. Cards use scenario titles; published titles stay hidden
      // unless the candidate asks for them.
      await page.getByRole("checkbox", { name: "Easy", exact: true }).check();
      await page.getByText("Choose a specific problem instead").click();
      await page
        .getByText(scenarioTitle(PROBLEM_IDS.validParentheses), { exact: true })
        .waitFor();
      return;
    }

    if (mode === "offline") {
      await checkWhiteboardInterview(page, pageErrors);
      await page.goto(interviewUrl(PROBLEM_IDS.twoSum), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.twoSum),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await checkEditorNewlines(page);
      // The `""` branch that used to be here is gone. It set the global from an
      // init script and expected "not wired up yet", which cannot work: the
      // page also loads /runtime-config.js, which assigns the same global, so
      // the injected value never survived and the assertion timed out. Nothing
      // ran it, so nobody found out.
      //
      // Both halves of that path are covered where they are cheap and correct.
      // tests/web.rs asserts the server emits the disabled runtime-config, and
      // tests/browser/dom-contract.test.js re-imports web/runners.js with the
      // global set to "" and asserts every compiled language reports itself not
      // wired up. Neither has a load order to lose.
      if (compilerExplorerMock) {
        await selectLanguage(page, "C");
        await page.getByLabel("Code editor").fill(`#include <stdlib.h>
int* matchDisputedCharge(int* nums, int numsSize, int target, int* returnSize) {
    int* out = malloc(sizeof(int) * 2);
    for (int i = 0; i < numsSize; i++) {
        for (int j = i + 1; j < numsSize; j++) {
            if (nums[i] + nums[j] == target) {
                out[0] = i;
                out[1] = j;
                *returnSize = 2;
                return out;
            }
        }
    }
    *returnSize = 0;
    return out;
}
`);
        await runAndExpectPassing(PROBLEM_IDS.twoSum, 120000);
        await page.goto(interviewUrl(PROBLEM_IDS.minStack), {
          waitUntil: "domcontentloaded",
        });
        await clearMediaGate(page);
        await page
          .getByRole("heading", {
            name: scenarioTitle(PROBLEM_IDS.minStack),
            level: 1,
          })
          .waitFor();
        await page.getByText("Offline", { exact: true }).waitFor();
        await selectLanguage(page, "C++");
        await page.getByLabel("Code editor").fill(`#include <vector>
using namespace std;
class BidLedger {
    vector<int> values;
    vector<int> minimums;
public:
    BidLedger() {}
    void push(int value) {
        values.push_back(value);
        minimums.push_back(minimums.empty() ? value : min(value, minimums.back()));
    }
    void pop() {
        values.pop_back();
        minimums.pop_back();
    }
    int top() { return values.back(); }
    int getMin() { return minimums.back(); }
};
`);
        await runAndExpectPassing(PROBLEM_IDS.minStack, 120000);
        await page.goto(interviewUrl(PROBLEM_IDS.treeIterator), {
          waitUntil: "domcontentloaded",
        });
        await clearMediaGate(page);
        await page
          .getByRole("heading", {
            name: scenarioTitle(PROBLEM_IDS.treeIterator),
            level: 1,
          })
          .waitFor();
        await page.getByText("Offline", { exact: true }).waitFor();
        await selectLanguage(page, "Java");
        await page.getByLabel("Code editor").fill(`class OrderedCursor {
    private final ArrayDeque<TreeNode> stack = new ArrayDeque<>();
    public OrderedCursor(TreeNode root) { pushLeft(root); }
    private void pushLeft(TreeNode node) {
        while (node != null) {
            stack.push(node);
            node = node.left;
        }
    }
    public int next() {
        TreeNode node = stack.pop();
        pushLeft(node.right);
        return node.val;
    }
    public boolean hasNext() { return !stack.isEmpty(); }
}
`);
        await runAndExpectPassing(PROBLEM_IDS.treeIterator, 120000);
        return;
      }
      if (compilerExplorerBaseUrl !== "__default__") {
        await selectLanguage(page, "C++");
        await page.getByLabel("Code editor").fill(`class Solution {
public:
    vector<int> matchDisputedCharge(vector<int>& nums, int target) {
        return {0, 1};
    }
};
`);
        await page.getByRole("button", { name: /Run tests/ }).click();
        await page
          .getByRole("button", { name: "Run tests" })
          .waitFor({ timeout: 120000 });
        await page
          .getByText("Couldn't run your code")
          .waitFor({ timeout: 120000 });
        await page
          .getByText(/Compiler Explorer (run failed|did not respond)/)
          .waitFor({ timeout: 120000 });
        return;
      }
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor").fill(`let i = 0;
function matchDisputedCharge() {
  return spec.cases[i++].expected;
}
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page.getByRole("button", { name: "Run tests" }).waitFor();
      await page
        .getByText(`Test results · 0/${scenario(PROBLEM_IDS.twoSum).caseCount}`)
        .waitFor();
      await page.getByLabel("Code editor")
        .fill(`function matchDisputedCharge(nums, target) {
  const seen = new Map();
  for (let i = 0; i < nums.length; i++) {
    const want = target - nums[i];
    if (seen.has(want)) return [seen.get(want), i];
    seen.set(nums[i], i);
  }
  return [];
}
`);
      await runAndExpectPassing(PROBLEM_IDS.twoSum);
      await selectLanguage(page, "C++");
      await page.getByLabel("Code editor").fill(`class Solution {
public:
    vector<int> matchDisputedCharge(vector<int>& nums, int target) {
        unordered_map<int, int> seen;
        for (int i = 0; i < (int)nums.size(); i++) {
            int want = target - nums[i];
            if (seen.count(want)) return {seen[want], i};
            seen[nums[i]] = i;
        }
        return {};
    }
};
`);
      await runAndExpectPassing(PROBLEM_IDS.twoSum, 120000);
      await page.getByLabel("Code editor").fill(`class Solution {
public:
    vector<int> matchDisputedCharge(vector<int>& nums, int target) {
        return {
    }
};
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page
        .getByRole("button", { name: "Run tests" })
        .waitFor({ timeout: 120000 });
      await page
        .getByText("Couldn't run your code")
        .waitFor({ timeout: 120000 });
      await page
        .locator("#results-body pre")
        .filter({ hasText: /Compilation failed|expected|error/i })
        .waitFor({ timeout: 120000 });
      await selectLanguage(page, "C");
      await page.getByLabel("Code editor").fill(`#include <stdlib.h>
int* matchDisputedCharge(int* nums, int numsSize, int target, int* returnSize) {
    int* out = malloc(sizeof(int) * 2);
    for (int i = 0; i < numsSize; i++) {
        for (int j = i + 1; j < numsSize; j++) {
            if (nums[i] + nums[j] == target) {
                out[0] = i;
                out[1] = j;
                *returnSize = 2;
                return out;
            }
        }
    }
    *returnSize = 0;
    return out;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.twoSum, 120000);
      await selectLanguage(page, "Python");
      await page.getByLabel("Code editor").fill(`class Solution:
    def matchDisputedCharge(self, nums, target):
        seen = {}
        for i, value in enumerate(nums):
            want = target - value
            if want in seen:
                return [seen[want], i]
            seen[value] = i
        return []
`);
      await runAndExpectPassing(PROBLEM_IDS.twoSum, 120000);
      await page.getByRole("button", { name: "Transcript" }).click();
      await page.locator("p").filter({ hasText: /^Jim$/ }).first().waitFor();
      await page.locator("p").filter({ hasText: /^You$/ }).first().waitFor();

      // A non-finite number is one wrong answer, not a lost run.
      await page.goto(interviewUrl(PROBLEM_IDS.coinChange), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.coinChange),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "Python");
      const fewestTokens = (returned) => `class Solution:
    def fewestTokens(self, tokens, amount):
        dp = [float("inf")] * (amount + 1)
        dp[0] = 0
        for a in range(1, amount + 1):
            for t in tokens:
                if t <= a:
                    dp[a] = min(dp[a], dp[a - t] + 1)
        return ${returned}
`;
      // A bare inf or nan fails only the impossible payouts, so those tables
      // score the number of cases that can be paid.
      const payable = scenario(PROBLEM_IDS.coinChange).cases.filter(
        ({ expected }) => expected !== -1,
      ).length;
      // The tuple puts the inf one level down, where only the list branch can
      // catch it. Every case fails either way, so the panel text is what tells
      // the branch apart: a converted value reads [null], the repr fallback
      // would read (inf,).
      for (const [returned, passed, shown] of [
        ["dp[amount]", payable],
        ['dp[amount] if dp[amount] != float("inf") else float("nan")', payable],
        ["(dp[amount],)", 0, "got [null]"],
      ]) {
        await page.getByLabel("Code editor").fill(fewestTokens(returned));
        await runAndExpectScore(PROBLEM_IDS.coinChange, passed, 120000);
        if (shown) {
          const body = await page.locator("#results-body").innerText();
          if (!body.includes(shown)) {
            throw new Error(`expected "${shown}" in the results, got\n${body}`);
          }
        }
      }

      await page.goto(interviewUrl(PROBLEM_IDS.mergeSortedArray), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.mergeSortedArray),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function spliceReadings(nums1, m, nums2, n) {
  let write = m + n - 1;
  let left = m - 1;
  let right = n - 1;
  while (right >= 0) {
    if (left >= 0 && nums1[left] > nums2[right]) {
      nums1[write--] = nums1[left--];
    } else {
      nums1[write--] = nums2[right--];
    }
  }
}
`);
      await runAndExpectPassing(PROBLEM_IDS.mergeSortedArray);

      await page.goto(interviewUrl(PROBLEM_IDS.limitDuplicates), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.limitDuplicates),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function capRepeatsAtTwo(nums) {
  let write = 0;
  for (const value of nums) {
    if (write < 2 || nums[write - 2] !== value) {
      nums[write++] = value;
    }
  }
  return "5";
}
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page.getByRole("button", { name: "Run tests" }).waitFor();
      await page
        .getByText(
          `Test results · 0/${scenario(PROBLEM_IDS.limitDuplicates).caseCount}`,
        )
        .waitFor();
      await page.getByLabel("Code editor")
        .fill(`function capRepeatsAtTwo(nums) {
  let write = 0;
  for (const value of nums) {
    if (write < 2 || nums[write - 2] !== value) {
      nums[write++] = value;
    }
  }
  return write;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.limitDuplicates);

      await page.goto(interviewUrl(PROBLEM_IDS.mergeLists), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.mergeLists),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function interleaveEvents(list1, list2) {
  const dummy = new ListNode();
  let tail = dummy;
  while (list1 && list2) {
    if (list1.val <= list2.val) {
      tail.next = list1;
      list1 = list1.next;
    } else {
      tail.next = list2;
      list2 = list2.next;
    }
    tail = tail.next;
  }
  tail.next = list1 || list2;
  return dummy.next;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.mergeLists);

      await page.goto(interviewUrl(PROBLEM_IDS.copyRandomList), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.copyRandomList),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function snapshotOutline(head) {
  if (!head) return null;
  const copies = new Map();
  for (let node = head; node; node = node.next) copies.set(node, new _Node(node.val));
  for (let node = head; node; node = node.next) {
    copies.get(node).next = node.next ? copies.get(node.next) : null;
    copies.get(node).random = node.random ? copies.get(node.random) : null;
  }
  return copies.get(head);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.copyRandomList);
      // A Map lookup of a null random leaves undefined, not null. That is
      // still no pointer, so the copy has to pass rather than show -1.
      await page.getByLabel("Code editor")
        .fill(`function snapshotOutline(head) {
  if (!head) return null;
  const copies = new Map();
  for (let node = head; node; node = node.next) copies.set(node, new _Node(node.val));
  for (let node = head; node; node = node.next) {
    copies.get(node).next = node.next ? copies.get(node.next) : null;
    copies.get(node).random = copies.get(node.random);
  }
  return copies.get(head);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.copyRandomList);
      // Copying random from the original node is the usual slip here. Both
      // browser runners have to name it, as the compiled harnesses do.
      const randomOutsideCopy = page.locator("#results-body").filter({
        hasText: "Returned random pointer must stay inside the copied list.",
      });
      await page.getByLabel("Code editor")
        .fill(`function snapshotOutline(head) {
  if (!head) return null;
  const copies = new Map();
  for (let node = head; node; node = node.next) copies.set(node, new _Node(node.val));
  for (let node = head; node; node = node.next) {
    copies.get(node).next = node.next ? copies.get(node.next) : null;
    copies.get(node).random = node.random;
  }
  return copies.get(head);
}
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page.getByRole("button", { name: "Run tests" }).waitFor();
      await randomOutsideCopy.waitFor();
      await selectLanguage(page, "Python");
      await page.getByLabel("Code editor").fill(`class Solution:
    def snapshotOutline(self, head):
        copies = {}
        node = head
        while node:
            copies[node] = Node(node.val)
            node = node.next
        node = head
        while node:
            copies[node].next = copies.get(node.next)
            copies[node].random = node.random
            node = node.next
        return copies.get(head)
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page
        .getByRole("button", { name: "Run tests" })
        .waitFor({ timeout: 120000 });
      await randomOutsideCopy.waitFor({ timeout: 120000 });

      await page.goto(interviewUrl(PROBLEM_IDS.rotateList), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.rotateList),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function wrapPlaylistTail(head, k) {
  if (!head || !head.next) return head;
  let tail = head;
  let length = 1;
  while (tail.next) {
    tail = tail.next;
    length++;
  }
  k %= length;
  if (k === 0) return head;
  tail.next = head;
  let steps = length - k;
  while (steps-- > 0) tail = tail.next;
  const next = tail.next;
  tail.next = null;
  return next;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.rotateList);

      await page.goto(interviewUrl(PROBLEM_IDS.invertTree), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.invertTree),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor").fill(`function mirrorLayout(root) {
  if (!root) return null;
  const left = mirrorLayout(root.left);
  root.left = mirrorLayout(root.right);
  root.right = left;
  return root;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.invertTree);

      // A flatten that leaves its last thread in place returns a chain that
      // links back to the root. Both browser runners used to walk it until the
      // worker timed out with "check for an infinite loop".
      await page.goto(interviewUrl(PROBLEM_IDS.flattenTree), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.flattenTree),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      const treeReachedTwice = page.locator("#results-body").filter({
        hasText: "Returned tree must not reach a node twice.",
      });
      // A child on both sides of the root is a second parent rather than a
      // cycle, so only a check keyed on the node refuses it. Two distinct
      // children holding the root's value must still print, so the check is
      // not keyed on val. The case rooted at 5 then prints [5,5,5].
      async function expectTwinChildren(shared, code, timeout) {
        await page.getByLabel("Code editor").fill(code);
        await page.getByRole("button", { name: /Run tests/ }).click();
        await page
          .getByRole("button", { name: "Run tests" })
          .waitFor({ timeout });
        if (shared) {
          await page
            .getByText(
              `Test results · 1/${scenario(PROBLEM_IDS.flattenTree).caseCount}`,
            )
            .waitFor({ timeout });
          await treeReachedTwice.waitFor({ timeout });
          return;
        }
        await page
          .locator("#results-body")
          .filter({ hasText: "got [5,5,5]" })
          .waitFor({ timeout });
        assert.equal(await treeReachedTwice.count(), 0);
      }
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor").fill(`function linearizeMenu(root) {
  let last = null;
  for (let cur = root; cur; cur = cur.right) {
    if (cur.left) {
      let pre = cur.left;
      while (pre.right) pre = pre.right;
      pre.right = cur.right;
      cur.right = cur.left;
      cur.left = null;
    }
    last = cur;
  }
  if (last && last !== root) last.right = root;
}
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page.getByRole("button", { name: "Run tests" }).waitFor();
      await treeReachedTwice.waitFor();
      await page
        .getByText(
          `Test results · 2/${scenario(PROBLEM_IDS.flattenTree).caseCount}`,
        )
        .waitFor();
      await expectTwinChildren(
        true,
        `function linearizeMenu(root) {
  if (!root) return;
  root.left = new TreeNode(root.val);
  root.right = root.left;
}
`,
      );
      await expectTwinChildren(
        false,
        `function linearizeMenu(root) {
  if (!root) return;
  root.left = new TreeNode(root.val);
  root.right = new TreeNode(root.val);
}
`,
      );
      await selectLanguage(page, "Python");
      await page.getByLabel("Code editor").fill(`class Solution:
    def linearizeMenu(self, root):
        cur, last = root, None
        while cur:
            if cur.left:
                pre = cur.left
                while pre.right:
                    pre = pre.right
                pre.right = cur.right
                cur.right = cur.left
                cur.left = None
            last, cur = cur, cur.right
        if last and last is not root:
            last.right = root
`);
      await page.getByRole("button", { name: /Run tests/ }).click();
      await page
        .getByRole("button", { name: "Run tests" })
        .waitFor({ timeout: 120000 });
      await treeReachedTwice.waitFor({ timeout: 120000 });
      await page
        .getByText(
          `Test results · 2/${scenario(PROBLEM_IDS.flattenTree).caseCount}`,
        )
        .waitFor({ timeout: 120000 });
      await expectTwinChildren(
        true,
        `class Solution:
    def linearizeMenu(self, root):
        if root:
            root.left = TreeNode(root.val)
            root.right = root.left
`,
        120000,
      );
      await expectTwinChildren(
        false,
        `class Solution:
    def linearizeMenu(self, root):
        if root:
            root.left = TreeNode(root.val)
            root.right = TreeNode(root.val)
`,
        120000,
      );

      await page.goto(interviewUrl(PROBLEM_IDS.buildTree), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.buildTree),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function rebuildFromDumps(preorder, inorder) {
  const positions = new Map(inorder.map((value, index) => [value, index]));
  let preIndex = 0;
  function build(left, right) {
    if (left > right) return null;
    const value = preorder[preIndex++];
    const root = new TreeNode(value);
    const mid = positions.get(value);
    root.left = build(left, mid - 1);
    root.right = build(mid + 1, right);
    return root;
  }
  return build(0, inorder.length - 1);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.buildTree);

      await page.goto(interviewUrl(PROBLEM_IDS.connectTreeLevels), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.connectTreeLevels),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function linkRowNeighbors(root) {
  let level = root;
  while (level) {
    const dummy = new _Node(0);
    let tail = dummy;
    for (let node = level; node; node = node.next) {
      if (node.left) tail = tail.next = node.left;
      if (node.right) tail = tail.next = node.right;
    }
    level = dummy.next;
  }
  return root;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.connectTreeLevels);

      await page.goto(interviewUrl(PROBLEM_IDS.treeIterator), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.treeIterator),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`var OrderedCursor = function(root) {
  this.stack = [];
  this.pushLeft(root);
};

OrderedCursor.prototype.pushLeft = function(node) {
  while (node) {
    this.stack.push(node);
    node = node.left;
  }
};

OrderedCursor.prototype.next = function() {
  const node = this.stack.pop();
  this.pushLeft(node.right);
  return node.val;
};

OrderedCursor.prototype.hasNext = function() {
  return this.stack.length > 0;
};
`);
      await runAndExpectPassing(PROBLEM_IDS.treeIterator);

      await page.goto(interviewUrl(PROBLEM_IDS.lowestCommonAncestor), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.lowestCommonAncestor),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function nearestSharedApprover(root, p, q) {
  if (!root || root === p || root === q) return root;
  const left = nearestSharedApprover(root.left, p, q);
  const right = nearestSharedApprover(root.right, p, q);
  if (left && right) return root;
  return left || right;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.lowestCommonAncestor);

      await page.goto(interviewUrl(PROBLEM_IDS.zigzagTraversal), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.zigzagTraversal),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function serpentineSweep(root) {
  if (!root) return [];
  const rows = [];
  let queue = [root];
  let leftToRight = true;
  while (queue.length) {
    const next = [];
    const row = [];
    for (const node of queue) {
      if (leftToRight) row.push(node.val);
      else row.unshift(node.val);
      if (node.left) next.push(node.left);
      if (node.right) next.push(node.right);
    }
    rows.push(row);
    queue = next;
    leftToRight = !leftToRight;
  }
  return rows;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.zigzagTraversal);

      await page.goto(interviewUrl(PROBLEM_IDS.validateSearchTree), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.validateSearchTree),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function indexOrderingHolds(root) {
  function valid(node, low, high) {
    if (!node) return true;
    if (node.val <= low || node.val >= high) return false;
    return valid(node.left, low, node.val) && valid(node.right, node.val, high);
  }
  return valid(root, -Infinity, Infinity);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.validateSearchTree);

      await page.goto(interviewUrl(PROBLEM_IDS.cloneGraph), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.cloneGraph),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function replicateTopology(node) {
  if (!node) return null;
  const copies = new Map();
  function clone(current) {
    if (copies.has(current)) return copies.get(current);
    const copy = new _Node(current.val);
    copies.set(current, copy);
    copy.neighbors = current.neighbors.map(clone).reverse();
    return copy;
  }
  return clone(node);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.cloneGraph);

      await page.goto(interviewUrl(PROBLEM_IDS.courseOrder), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.courseOrder),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function planMigrationOrder(migrationCount, dependencies) {
  const graph = Array.from({ length: migrationCount }, () => []);
  const indegree = Array(migrationCount).fill(0);
  for (const [migration, dependency] of dependencies) {
    graph[dependency].push(migration);
    indegree[migration]++;
  }
  const queue = [];
  for (let migration = migrationCount - 1; migration >= 0; migration--) {
    if (indegree[migration] === 0) queue.push(migration);
  }
  const order = [];
  while (queue.length) {
    const migration = queue.pop();
    order.push(migration);
    for (const next of graph[migration]) {
      if (--indegree[next] === 0) queue.push(next);
    }
  }
  return order.length === migrationCount ? order : [];
}
`);
      await runAndExpectPassing(PROBLEM_IDS.courseOrder);

      await page.goto(interviewUrl(PROBLEM_IDS.trie), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.trie),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor").fill(`var CommandIndex = function() {
  this.children = new Map();
  this.word = false;
};

CommandIndex.prototype.insert = function(word) {
  let node = this;
  for (const char of word) {
    if (!node.children.has(char)) node.children.set(char, new CommandIndex());
    node = node.children.get(char);
  }
  node.word = true;
};

CommandIndex.prototype.search = function(word) {
  const node = this.find(word);
  return Boolean(node && node.word);
};

CommandIndex.prototype.startsWith = function(prefix) {
  return Boolean(this.find(prefix));
};

CommandIndex.prototype.find = function(text) {
  let node = this;
  for (const char of text) {
    node = node.children.get(char);
    if (!node) return null;
  }
  return node;
};
`);
      await runAndExpectPassing(PROBLEM_IDS.trie);

      await page.goto(interviewUrl(PROBLEM_IDS.wordDictionary), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.wordDictionary),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`var PatternLexicon = function() {
  this.children = new Map();
  this.word = false;
};

PatternLexicon.prototype.addWord = function(word) {
  let node = this;
  for (const char of word) {
    if (!node.children.has(char)) node.children.set(char, new PatternLexicon());
    node = node.children.get(char);
  }
  node.word = true;
};

PatternLexicon.prototype.search = function(word) {
  const dfs = (node, index) => {
    if (index === word.length) return node.word;
    const char = word[index];
    if (char !== ".") {
      const next = node.children.get(char);
      return Boolean(next && dfs(next, index + 1));
    }
    for (const next of node.children.values()) {
      if (dfs(next, index + 1)) return true;
    }
    return false;
  };
  return dfs(this, 0);
};
`);
      await runAndExpectPassing(PROBLEM_IDS.wordDictionary);

      await page.goto(interviewUrl(PROBLEM_IDS.combinationSum), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.combinationSum),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function listPalletLoadouts(candidates, target) {
  candidates.sort((a, b) => a - b);
  const results = [];
  function dfs(start, remain, path) {
    if (remain === 0) {
      results.push([...path].reverse());
      return;
    }
    for (let i = start; i < candidates.length && candidates[i] <= remain; i++) {
      path.push(candidates[i]);
      dfs(i, remain - candidates[i], path);
      path.pop();
    }
  }
  dfs(0, target, []);
  return results;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.combinationSum);

      await page.goto(interviewUrl(PROBLEM_IDS.permutations), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.permutations),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function allStartupOrders(nums) {
  const results = [];
  function dfs(path, used) {
    if (path.length === nums.length) {
      results.unshift([...path]);
      return;
    }
    for (let i = nums.length - 1; i >= 0; i--) {
      if (used[i]) continue;
      used[i] = true;
      path.push(nums[i]);
      dfs(path, used);
      path.pop();
      used[i] = false;
    }
  }
  dfs([], Array(nums.length).fill(false));
  return results;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.permutations);

      await page.goto(interviewUrl(PROBLEM_IDS.generateParentheses), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.generateParentheses),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function wellNestedSequences(n) {
  const results = [];
  function dfs(open, close, path) {
    if (path.length === n * 2) {
      results.unshift(path);
      return;
    }
    if (open < n) dfs(open + 1, close, path + "(");
    if (close < open) dfs(open, close + 1, path + ")");
  }
  dfs(0, 0, "");
  return results;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.generateParentheses);

      await page.goto(interviewUrl(PROBLEM_IDS.nQueens), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.nQueens),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor").fill(`function countSafeLayouts(n) {
  let count = 0;
  const cols = new Set();
  const diagA = new Set();
  const diagB = new Set();
  function dfs(row) {
    if (row === n) {
      count++;
      return;
    }
    for (let col = 0; col < n; col++) {
      if (cols.has(col) || diagA.has(row + col) || diagB.has(row - col)) continue;
      cols.add(col);
      diagA.add(row + col);
      diagB.add(row - col);
      dfs(row + 1);
      cols.delete(col);
      diagA.delete(row + col);
      diagB.delete(row - col);
    }
  }
  dfs(0);
  return count;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.nQueens);

      await page.goto(interviewUrl(PROBLEM_IDS.wordSearch), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.wordSearch),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function canTraceWord(board, word) {
  function dfs(row, col, index) {
    if (index === word.length) return true;
    if (row < 0 || col < 0 || row === board.length || col === board[0].length) return false;
    if (board[row][col] !== word[index]) return false;
    const saved = board[row][col];
    board[row][col] = "#";
    const found = dfs(row + 1, col, index + 1)
      || dfs(row - 1, col, index + 1)
      || dfs(row, col + 1, index + 1)
      || dfs(row, col - 1, index + 1);
    board[row][col] = saved;
    return found;
  }
  for (let row = 0; row < board.length; row++) {
    for (let col = 0; col < board[0].length; col++) {
      if (dfs(row, col, 0)) return true;
    }
  }
  return false;
}
`);
      await runAndExpectPassing(PROBLEM_IDS.wordSearch);

      await page.goto(interviewUrl(PROBLEM_IDS.sortedArrayToTree), {
        waitUntil: "domcontentloaded",
      });
      await clearMediaGate(page);
      await page
        .getByRole("heading", {
          name: scenarioTitle(PROBLEM_IDS.sortedArrayToTree),
          level: 1,
        })
        .waitFor();
      await page.getByText("Offline", { exact: true }).waitFor();
      await selectLanguage(page, "JavaScript");
      await page.getByLabel("Code editor")
        .fill(`function buildBalancedIndex(nums) {
  function build(left, right) {
    if (left > right) return null;
    const mid = Math.floor((left + right) / 2);
    return new TreeNode(nums[mid], build(left, mid - 1), build(mid + 1, right));
  }
  return build(0, nums.length - 1);
}
`);
      await runAndExpectPassing(PROBLEM_IDS.sortedArrayToTree);

      await page.getByRole("button", { name: "End interview" }).click();
      await page
        .getByRole("heading", { name: "No evaluation" })
        .waitFor({ timeout: 30000 });
      const report = await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("codetrial_history") || "[]")[0]
            ?.report || null,
      );
      if (
        !report?.incomplete ||
        "codingScore" in report ||
        "decision" in report
      )
        throw new Error(
          "offline activity was presented as personalized evaluation",
        );
      return;
    }

    await page.context().grantPermissions(["microphone", "camera"], {
      origin: process.env.BASE_URL,
    });
    if (credentialed) {
      const fixedRoom = process.env.BROWSER_CHECK_FIXED_ROOM === "1";
      if (fixedRoom) {
        roomName = process.env.INTERVIEW_ROOM_NAME;
        rustAgentIdentity = `interviewer-${roomName}`;
        sawRustMetadataConfig = true;
      } else {
        await page.addInitScript(() => {
          const originalFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : (input && input.url) || "";
            const response = await originalFetch(input, init);
            if (url.endsWith("/api/token") && response.ok) {
              response
                .clone()
                .json()
                .then((body) => {
                  window.__BROWSER_CHECK_TOKEN_RESPONSE = body;
                })
                .catch(() => {});
            }
            return response;
          };
        });
      }
    }

    // What the server actually granted, which is the length the agent, the
    // countdown and the deadline all follow. A clamp shows up here.
    const tokenDurations = [];
    const tokenRequestsMs = [];
    const longRunStartMs = Date.now();
    if (flow === "long-interview") {
      await installMicrophone(page);
      page.on("request", (request) => {
        if (request.url().endsWith("/api/token")) {
          tokenRequestsMs.push(Date.now());
        }
      });
      page.on("response", (response) => {
        if (!response.url().endsWith("/api/token") || !response.ok()) return;
        response
          .json()
          .then((body) => tokenDurations.push(body?.durationMin))
          .catch(() => {});
      });
    }
    await page.goto(
      interviewUrl(
        PROBLEM_IDS.twoSum,
        longPrepared?.mode === "whiteboard" ? "whiteboard" : undefined,
      ),
    );
    probingAudio = credentialed && ["voice", "barge", "soak"].includes(flow);
    // The long interview judges the decoded audio of its own swaps inside
    // longInterview; the generic end-of-flow assertion on Jim's whole track
    // would fail a tone fixture that never makes Jim speak.
    probingSwapAudio = credentialed && flow === "long-interview";
    if (probingAudio || probingSwapAudio) {
      await installMediaProbeOnPage(page);
    }
    let joinGuarded = false;
    await clearMediaGate(
      page,
      flow === "long-interview"
        ? (dispatch) =>
            runBudget.guarded("candidate_join", async () => {
              await dispatch();
              await silenceGateTone(page);
              joinGuarded = true;
            })
        : flow === "named-replay"
          ? (dispatch) => runBudget.guarded("candidate_join", dispatch)
          : undefined,
    );
    if (credentialed && !rustAgentIdentity) {
      roomName = await page
        .waitForFunction(
          () => window.__BROWSER_CHECK_TOKEN_RESPONSE?.roomName,
          null,
          { timeout: 30000 },
        )
        .then((handle) => handle.jsonValue())
        .catch(() => null);
      if (!roomName)
        throw new Error("server /api/token did not return a room name");
      rustAgentIdentity = `interviewer-${roomName}`;
      // In dispatch mode the server starts the interviewer, and this script
      // must not: a second one in the room would be evicted by the first.
      if (mode === "rust") startRustAgent(roomName);
    }
    await Promise.race([
      (async () => {
        if (mode === "rust") {
          rustAgentParticipants = await isolateRustAgent(
            roomName,
            rustAgentIdentity,
          );
          const started = Date.now();
          while (!sawRustMetadataConfig && Date.now() - started < 120000) {
            await page.waitForTimeout(500);
          }
          if (!sawRustMetadataConfig) {
            throw new Error(
              `rust agent did not use candidate metadata\n${agentOutput.join("")}`,
            );
          }
        }
        // With real credentials the room join must actually succeed. Offline
        // practice mode is a legitimate fallback when there are no credentials
        // and a silent failure when there are: a `ReferenceError` thrown after
        // a successful connect once put every interview into it, and the page
        // looked fine because Jim still greeted through the room that stayed
        // open underneath. Nothing in the gate could see that, so it is checked
        // here, where credentials exist.
        if (credentialed) {
          const offline = consoleErrors.filter((line) =>
            /codetrial connect_failed/.test(line),
          );
          if (offline.length) {
            throw new Error(
              `the interview fell back to offline practice with real credentials:\n${offline.join("\n")}`,
            );
          }
          const pill = await page
            .locator("#agent-state")
            .innerText()
            .catch(() => "");
          if (/Offline/.test(pill))
            throw new Error(
              "the interview joined no room; the status pill reads Offline",
            );
        }
        const problemTitle = await page
          .getByRole("heading", {
            name: scenarioTitle(PROBLEM_IDS.twoSum),
            level: 1,
          })
          .innerText();
        // Scoped to the pill. The captions element also renders the literal
        // word "Listening" as its placeholder, so an unscoped text match hits
        // two elements; it only ever looked unambiguous because the pill was
        // stuck on "Waiting" while the connect bug was live.
        await page
          .locator("#agent-state")
          .filter({ hasText: /Listening|Thinking|Speaking/ })
          .waitFor({ timeout: 120000 });
        if (mode === "dispatch") {
          // Who actually staffed the room. The pill turning green only proves
          // that some agent arrived; this proves it was the one this server
          // dispatched, which is the difference between the fix working and a
          // stray worker registered on the LiveKit project covering for it.
          const staffing = await listRoomParticipants(roomName);
          rustAgentParticipants = agentParticipantIdentities(staffing);
          const identities = staffing.map(
            (participant) => participant.identity,
          );
          if (!identities.includes(rustAgentIdentity)) {
            throw new Error(
              `the server did not staff the room it minted; participants: ${JSON.stringify(identities)}`,
            );
          }
        }
        await page.getByRole("button", { name: "Transcript" }).click();
        await page
          .getByText("No conversation yet")
          .waitFor({ state: "detached", timeout: 120000 });
        if (flow === "soak") {
          await soakInterview(
            page,
            roomName,
            rustAgentIdentity,
            agentOutput,
            probingAudio,
          );
        }
        if (flow === "long-interview") {
          await longInterview(
            page,
            roomName,
            agentOutput,
            tokenDurations,
            () => agentFailure,
            longRunStartMs,
            longPrepared,
            runBudget,
            tokenRequestsMs,
            joinGuarded,
            () =>
              consoleErrors.some((line) =>
                /token.*(expired|invalid)|expired.*token/i.test(line),
              ),
            probingSwapAudio,
          );
        }
        let testResultText = null;
        let candidateSegmentCount = null;
        let agentAfterCandidate = false;
        if (flow === "report") {
          await page.getByRole("button", { name: /Run tests/ }).click();
          await page
            .getByText(/Test results · \d+\/\d+|Couldn't run your code/)
            .waitFor({ timeout: 180000 });
          testResultText = await page
            .locator("text=/Test results · \\d+\\/\\d+|Couldn't run your code/")
            .first()
            .innerText();
          if (mode === "rust") {
            rustAgentParticipants = await isolateRustAgent(
              roomName,
              rustAgentIdentity,
              10000,
            );
          }
          await page.getByRole("button", { name: "End interview" }).click();
          await page
            .getByRole("heading", { name: "Your performance packet" })
            .waitFor({ timeout: 240000 });
        } else if (flow === "named-replay") {
          // Observation only: the outcome is judged from the retained floor
          // records, so nothing here asserts an interruption.
          const replayed = await namedReplayFlow({
            page,
            fixture: replayFixture,
            runBudget,
            redact,
            keep: (record) => {
              namedReplay = record;
              if (process.env.BROWSER_CHECK_CAPTURE)
                writeIncompleteCapture({ namedReplay });
            },
            wait: (ms) => page.waitForTimeout(ms),
          });
          if (replayed.exitCode) process.exitCode = replayed.exitCode;
        } else if (flow === "barge") {
          await page
            .locator("#agent-state")
            .filter({ hasText: "Speaking" })
            .waitFor({ timeout: 120000 });
          try {
            bargeReplay = await page.evaluate(() => globalThis.replayBarge());
          } catch (error) {
            bargeReplay = await page
              .evaluate(
                () =>
                  globalThis.bargeReplayAttempt ?? { excluded: "unavailable" },
              )
              .catch(() => ({ excluded: "unavailable" }));
            throw error;
          }
          if (process.env.BROWSER_CHECK_CAPTURE)
            writeIncompleteCapture({ bargeReplay });
          const candidateLabels = page
            .locator("p")
            .filter({ hasText: /^You$/ });
          await candidateLabels.first().waitFor({ timeout: 180000 });
          candidateSegmentCount = await candidateLabels.count();
          const started = Date.now();
          while (!agentAfterCandidate && Date.now() - started < 180000) {
            agentAfterCandidate = await page.evaluate(() => {
              const paragraphs = [...document.querySelectorAll("p")].map(
                (node) => node.textContent?.trim() ?? "",
              );
              const firstYou = paragraphs.findIndex((text) => text === "You");
              if (firstYou === -1) return false;
              return paragraphs
                .slice(firstYou + 1)
                .some(
                  (text) =>
                    text === "Jim" ||
                    /\b(go ahead|listening|stopped|proceed|take the floor|sure)\b/i.test(
                      text,
                    ),
                );
            });
            if (!agentAfterCandidate) await page.waitForTimeout(500);
          }
          if (!agentAfterCandidate) {
            throw new Error(
              `agent did not respond after candidate barge-in\n${agentOutput.join("")}`,
            );
          }
        }
        if (probingAudio) {
          jimAudio = await page.evaluate(() =>
            globalThis.__finishJimAudioProbe(),
          );
          if (process.env.BROWSER_CHECK_CAPTURE)
            writeIncompleteCapture({ jimAudio, bargeReplay });
          assertJimAudio(jimAudio);
        }
        if (credentialed && flow === "barge") {
          if (!floorLogPath)
            throw new Error(
              "barge smoke requires BROWSER_CHECK_FLOOR_LOG from browser-check.sh",
            );
          const deadline = Date.now() + 10000;
          while (true) {
            try {
              assertInterruptedOverlap(floorLogPath, roomName);
              break;
            } catch (error) {
              if (Date.now() >= deadline) throw error;
              await sleep(50);
            }
          }
        }
        if (process.env.BROWSER_CHECK_CAPTURE && flow !== "long-interview") {
          if (mode === "rust" && flow !== "report") {
            rustAgentParticipants = await isolateRustAgent(
              roomName,
              rustAgentIdentity,
              10000,
            );
          }
          const speakerLabels = (
            await page
              .locator("p")
              .filter({ hasText: /^(Jim|You)$/ })
              .allInnerTexts()
          ).map((label) => label.trim().toLowerCase());
          const report =
            flow === "report"
              ? await page.evaluate(() => {
                  const history = JSON.parse(
                    localStorage.getItem("codetrial_history") ?? "[]",
                  );
                  return history[0]?.report ?? null;
                })
              : null;
          const agentState =
            flow === "report"
              ? null
              : (await page.locator("#agent-state").innerText()).replace(
                  /\u2026/g,
                  "",
                );
          fs.writeFileSync(
            process.env.BROWSER_CHECK_CAPTURE,
            JSON.stringify(
              {
                mode,
                flow,
                problemTitle,
                agentState,
                testResultText,
                transcriptSegmentCount: speakerLabels.length,
                firstTranscriptSpeaker: speakerLabels[0] ?? null,
                candidateSegmentCount,
                agentAfterCandidate,
                rustAgentParticipants,
                floorLogPath,
                latencyLogPath,
                floorRecords: floorLogPath
                  ? readFloorRecords(floorLogPath)
                  : [],
                bargeReplay,
                namedReplay,
                jimAudio,
                soak: soakSummary,
                latencyLog: (agentOutput.join("") + "\n" + readServerLog())
                  .split("\n")
                  .filter((line) => line.includes("codetrial latency "))
                  .join("\n"),
                report,
              },
              null,
              2,
            ),
          );
        }
      })(),
      agentFailure ?? never,
    ]).catch(async (error) => {
      if (probingAudio && !jimAudio) {
        jimAudio = await page
          .evaluate(() => globalThis.__finishJimAudioProbe(true))
          .catch(() => null);
      }
      if (probingSwapAudio) {
        // Stops the probe's sampling on any failure, whichever step threw.
        await page
          .evaluate(() => globalThis.__finishJimAudioProbe(true))
          .catch(() => null);
      }
      if (
        process.env.BROWSER_CHECK_CAPTURE &&
        (floorLogPath || probingAudio) &&
        !longCaptureWritten
      )
        writeIncompleteCapture({
          floorRecords: floorLogPath ? readFloorRecords(floorLogPath) : [],
          bargeReplay,
          namedReplay,
          jimAudio,
        });
      console.error(
        redact(
          await page
            .locator("body")
            .innerText()
            .catch(() => ""),
        ),
      );
      if (roomName) {
        const participants = await listRoomParticipants(roomName).catch(
          (apiError) => [`list failed: ${apiError.message}`],
        );
        console.error(redact(JSON.stringify(participants, null, 2)));
      }
      if (agentOutput.length > 0) {
        console.error(redact(agentOutput.join("")));
      }
      const serverLog = readServerLog();
      if (serverLog) console.error(serverLog);
      throw error;
    });
    agentDone = true;
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    agentDone = true;
    await cleanupBrowserCheck({
      stopAgent: () => stopAgentGroup(rustAgent, 5000, false),
      streams: diagnosticStreams,
      browser,
      compilerExplorerMock,
      operationFailed,
    });
  }
})().catch((error) => {
  // Redacted like every other error path in this file. This one is the last
  // resort, so it is also the one that prints a `fetch` failure verbatim, and
  // a LiveKit URL or a bearer token in a CI log outlives the run that wrote it.
  console.error(redact(error?.stack ?? error));
  // A long interview leaves with its failure class's code, and a permit
  // refused anywhere in a budgeted run, the join included, is the exhausted
  // budget class and not a plain failure. The soak's mapping is below, as it
  // was.
  if (error instanceof LongInterviewExit) process.exit(error.exitCode);
  if (error instanceof BudgetDenied) process.exit(4);
  process.exit(error instanceof InconclusiveSoak ? SOAK_INCONCLUSIVE_EXIT : 1);
});

function startCompilerExplorerMock() {
  const minStackStdout = JSON.stringify({
    results: scenario(PROBLEM_IDS.minStack).cases.map(({ expected }) => ({
      actual: expected,
      timeMs: 1,
    })),
  });
  const server = http.createServer((request, response) => {
    const headers = {
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers).end();
      return;
    }
    if (
      request.method !== "POST" ||
      !request.url.startsWith("/api/compiler/")
    ) {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const payload = JSON.parse(body || "{}");
      const source = payload.source || "";
      const executes =
        payload.options?.compilerOptions?.executorRequest === true &&
        payload.options?.filters?.execute === true;
      let stdout;
      if (
        executes &&
        payload.options?.userArguments === "-O2 -std=c17" &&
        request.url.includes("/api/compiler/cclang1910/") &&
        source.includes("int* matchDisputedCharge") &&
        source.includes("int main(void)")
      ) {
        stdout =
          '{"results":[{"actual":[0,1],"timeMs":1},{"actual":[1,2],"timeMs":1},{"actual":[0,1],"timeMs":1},{"actual":[0,2],"timeMs":1},{"actual":[1,2],"timeMs":1}]}';
      } else if (
        executes &&
        payload.options?.userArguments === "-O2 -std=c++20" &&
        request.url.includes("/api/compiler/g162/") &&
        [
          "class BidLedger",
          "jsonFragments(actual)",
          "BidLedger instance{}",
          "instance.push(-2)",
          "instance.pop();",
          "instance.getMin()",
          "instance.top()",
        ].every((pattern) => source.includes(pattern))
      ) {
        stdout = minStackStdout;
      } else if (
        executes &&
        payload.options?.userArguments === "" &&
        request.url.includes("/api/compiler/java2501/") &&
        [
          "class OrderedCursor",
          "new OrderedCursor(treeNode(new Integer[]{7, 3, 15, null, null, 9, 20}))",
          "actual.add(jsonAny(instance.next()))",
          "actual.add(jsonAny(instance.hasNext()))",
        ].every((pattern) => source.includes(pattern))
      ) {
        stdout =
          '{"results":[{"actual":[null,true,3,true,7,true,9,true,15,true,20,false],"timeMs":1},{"actual":[null,true,1,false],"timeMs":1},{"actual":[null,true,1,true,2,true,3,false],"timeMs":1},{"actual":[null,true,true,0,true,2,true,4,true,8,true,10,true,12,true,14,false],"timeMs":1},{"actual":[null,true,1,true,2,false],"timeMs":1}]}';
      } else {
        response.writeHead(400, headers);
        response.end(
          JSON.stringify({
            code: 1,
            stderr: "unexpected mock Compiler Explorer request",
          }),
        );
        return;
      }
      response.writeHead(200, headers);
      response.end(
        JSON.stringify({
          code: 0,
          didExecute: true,
          stdout,
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
