#!/usr/bin/env node
// Generates the cross-implementation wire fixtures in tests/fixtures/.
//
// Every data-channel topic has two implementations: a producer in web/lib.js
// and a consumer in src/agent.rs. Each was tested only against itself, which is
// exactly the shape that let the integrity hash diverge and silently empty the
// evidence section of every camera interview while the gate stayed green. A
// fixture is the only thing that feeds one side's real output to the other.
//
// Fixtures are generated, not hand-written, so they cannot drift from the
// producer; and `--check` runs in scripts/test.sh, so a producer change that
// leaves them stale fails the gate rather than waiting for someone to notice.
// Everything here is deterministic: timestamps are fixed values rather than
// clock reads, because a fixture that changes on every run cannot be checked.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "tests", "fixtures");

const { reportRecoveryLimits } = await import(
  join(ROOT, "web", "report-recovery.js")
);
const lib = await import(join(ROOT, "web", "lib.js"));
const { switchDetail } = await import(join(ROOT, "web", "mic-switch.js"));
const { ALL_LANGUAGES } = await import(
  join(ROOT, "web", "compiler-explorer.js")
);

const CODE = "def match_pair(amounts, total):\n    return []\n";
const EDITED =
  "def match_pair(amounts, total):\n    seen = {}\n    return []\n";

// Fixed rather than Date.now(). testPayload stamps itself from the clock, so
// the generator freezes it for the same reason it hardcodes the ISO strings
// below: a fixture nobody can regenerate identically cannot be checked.
const AT_MS = 1_770_000_000_000;

function codeUpdateCases(languages) {
  return [
    // Published on connect. It matches the agent default, so it must not be
    // heard as a language choice; confirming a pick nobody made is worse than
    // staying quiet.
    { name: "opening sync", payload: lib.codeUpdatePayload(CODE, "python") },
    {
      name: "keystroke",
      payload: lib.codeUpdatePayload(EDITED, "python", AT_MS),
    },
    // Every tab the browser actually offers. If src/agent.rs stops recognizing
    // one, the click changes nothing and Jim never acknowledges it.
    ...languages.map((language) => ({
      name: `language tab ${language}`,
      payload: lib.codeUpdatePayload(CODE, language),
    })),
    // A cleared editor is a real thing a candidate does. It is not the same as
    // a packet with no code at all, which must leave the buffer alone.
    { name: "cleared editor", payload: lib.codeUpdatePayload("", "python") },
  ];
}

function controlCases() {
  return [
    { name: "drawing activity", payload: lib.drawingActivityPayload() },
    { name: "startup sync", payload: lib.startupSyncPayload() },
    { name: "retry report", payload: lib.retryReportPayload() },
    { name: "skip report", payload: lib.skipReportPayload() },
    { name: "thinking start", payload: lib.thinkingPayload(true) },
    { name: "thinking end", payload: lib.thinkingPayload(false) },
    { name: "yield turn", payload: lib.yieldTurnPayload() },
    { name: "drawing turn", payload: lib.drawingTurnPayload() },
    { name: "time warning five minutes", payload: lib.timeWarningPayload(300) },
    { name: "time warning one minute", payload: lib.timeWarningPayload(60) },
    {
      name: "end interview",
      payload: lib.endInterviewPayload("candidate_ended", EDITED, "cpp"),
    },
    {
      name: "end interview out of time",
      payload: lib.endInterviewPayload("time_expired", EDITED, "python"),
    },
  ];
}

function testResultsCases() {
  const realNow = Date.now;
  Date.now = () => AT_MS;
  try {
    return [
      {
        name: "all passed",
        payload: lib.testPayload({
          passed: 5,
          total: 5,
          language: "python",
          code: EDITED,
          setupError: null,
          cases: [
            {
              label: "example 1",
              pass: true,
              expected: "[0,1]",
              got: "[0,1]",
              timeMs: 3,
            },
            {
              label: "example 2",
              pass: true,
              expected: "[1,2]",
              got: "[1,2]",
              timeMs: 2,
            },
          ],
        }),
      },
      {
        name: "some failed",
        payload: lib.testPayload({
          passed: 3,
          total: 5,
          language: "python",
          code: EDITED,
          setupError: null,
          cases: [
            {
              label: "example 1",
              pass: true,
              expected: "[0,1]",
              got: "[0,1]",
              timeMs: 3,
            },
            {
              label: "example 2",
              pass: false,
              input: "[[3,2,4],6]",
              expected: "[1,2]",
              got: "[]",
              timeMs: 2,
            },
            {
              label: "example 3",
              pass: false,
              input: "[null,0]",
              expected: "[2,3]",
              got: "",
              error: "TypeError: nums is not iterable",
              timeMs: 1,
            },
          ],
        }),
      },
      {
        // Five failures against a cap of four, and five sourceEventIds of
        // thirteen digits against caps of four and twelve. A cap no fixture
        // input reaches is a cap `--check` cannot see change.
        name: "more failures than the payload carries",
        payload: lib.testPayload({
          passed: 0,
          total: 5,
          language: "python",
          code: EDITED,
          setupError: null,
          cases: [1, 2, 3, 4, 5].map((index) => ({
            label: `example ${index}`,
            pass: false,
            input: `[[${index}],${index}]`,
            expected: `[${index}]`,
            got: "[]",
            timeMs: index,
          })),
        }),
      },
      {
        // Six candidate cases against a cap of five, for the reason the
        // failures above give: an empty `candidateCases` in the fixture let
        // `CANDIDATE_CASE_LIMIT` move without `--check` seeing it, and the
        // Rust copy of the same number is pinned separately in tests/agent/runtime.rs.
        name: "more candidate cases than the payload carries",
        payload: lib.testPayload({
          passed: 1,
          total: 1,
          language: "python",
          code: EDITED,
          setupError: null,
          cases: [
            {
              label: "example 1",
              pass: true,
              expected: "[0,1]",
              got: "[0,1]",
              timeMs: 1,
            },
            ...Array.from(
              { length: lib.CANDIDATE_CASE_LIMIT + 1 },
              (_, offset) => offset + 1,
            ).map((index) => ({
              label: `Your case ${index}`,
              candidate: true,
              input: `[${index}]`,
              pass: null,
              got: `[${index}]`,
              timeMs: index,
            })),
          ],
        }),
      },
      {
        // Each value is the producer's own renderValue output, cut where a
        // character outside the basic plane straddles its bound, in both lists
        // that carry values: a failure and a case the candidate added. A lone
        // half left there reaches the agent as an escape its parser refuses,
        // and it drops the whole packet rather than the one field.
        name: "values cut beside a character outside the basic plane",
        payload: lib.testPayload({
          passed: 0,
          total: 1,
          language: "python",
          code: EDITED,
          setupError: null,
          cases: [
            {
              label: "example 1",
              pass: false,
              input: lib.renderValue(["\u{1F600}".repeat(80)]),
              expected: lib.renderValue(`a${"\u{1F600}".repeat(80)}`),
              got: lib.renderValue(`b${"\u{1F600}".repeat(80)}`),
              timeMs: 1,
            },
            {
              label: "Your case 1",
              candidate: true,
              pass: false,
              input: lib.renderValue(["\u{10000}".repeat(80)]),
              expected: lib.renderValue(`a${"\u{10FFFD}".repeat(80)}`),
              got: lib.renderValue(`b${"\u{10000}".repeat(80)}`),
              timeMs: 1,
            },
          ],
        }),
      },
      {
        name: "setup error",
        payload: lib.testPayload({
          passed: 0,
          total: 0,
          language: "cpp",
          code: EDITED,
          setupError: "Compilation failed: expected expression",
          cases: [],
        }),
      },
      {
        // The judge never loaded, which no edit of the candidate's can fix.
        // The agent lets a hand trace stand for Test only on this flag.
        name: "runner unavailable",
        payload: lib.testPayload({
          passed: 0,
          total: 0,
          language: "python",
          code: EDITED,
          runnerUnavailable: true,
          setupError:
            "The test cases could not be loaded. Check your connection and run again.",
          cases: [],
        }),
      },
      // One case per category a runner can name, taken from the producer's own
      // map rather than a copy of it: the category is a word the agent checks
      // against a closed list, and a copy here would agree with itself while
      // the runners sent something else. A category added to the map gets its
      // case, and its check on the agent side, without anyone writing either.
      ...Object.values(lib.DIAGNOSTIC).map((diagnostic) => ({
        name: `diagnostic ${diagnostic.category}`,
        payload: lib.testPayload({
          passed: 0,
          total: 0,
          language: "python",
          setupError: `The run stopped with a ${diagnostic.category} diagnostic.`,
          diagnostic,
          cases: [],
        }),
      })),
    ];
  } finally {
    Date.now = realNow;
  }
}

// The `at` values are fixed strings, not clock reads, so the hash chain is
// reproducible. Keep one detail at the 80-character bound: that is the case
// that broke, and a fixture without it cannot catch the regression.
const INTEGRITY_INPUTS = [
  {
    type: "SESSION_START",
    source: "media",
    severity: "info",
    at: "2026-08-18T06:36:26.727Z",
  },
  {
    type: "MEDIA_PREFLIGHT_PASSED",
    source: "preflight",
    severity: "info",
    at: "2026-08-18T06:36:26.734Z",
  },
  {
    type: "INTEGRITY_HEARTBEAT",
    source: "media",
    severity: "info",
    at: "2026-08-18T06:36:56.812Z",
    detail:
      "analyzer=source=camera;analysis=face_detect,tracking;frames=3;transport=ImageBitmap",
  },
  {
    type: "FACE_MISSING",
    source: "camera",
    severity: "warning",
    durationMs: 2000,
    at: "2026-08-18T06:37:14.005Z",
    detail: "faces=0",
  },
  {
    type: "CAMERA_RELEASED_TO_PRESENTER",
    source: "media",
    severity: "info",
    at: "2026-08-18T06:37:41.330Z",
    detail: "analyzer=camera_released",
  },
  {
    type: "CAMERA_NOT_USED",
    source: "camera",
    severity: "info",
    at: "2026-08-18T06:37:42.330Z",
    detail: "declined",
  },
  {
    type: "INTEGRITY_HEARTBEAT",
    source: "media",
    severity: "info",
    at: "2026-08-18T06:38:26.901Z",
    detail:
      "analyzer=source=camera;analysis=tracking;frames=1;transport=ImageBitmap",
  },
  // A real detector failure, which is the one event whose detail is an
  // arbitrary runtime error string: `web/face-worker.js` fills it from
  // `error.message`. Parentheses and quotes are ordinary there, and an agent
  // that drops a detail carrying them hashes different bytes from the producer.
  {
    type: "FACE_DETECTOR_UNAVAILABLE",
    source: "media",
    severity: "warning",
    at: "2026-08-18T06:39:02.114Z",
    detail:
      "face detection unavailable: Cannot read properties of undefined (reading 'a')",
  },
  // The mirror case: characters both sides keep, so a browser that starts
  // stripping something the agent would have accepted fails here too. One
  // fixture cannot catch a divergence in a direction it never exercises.
  {
    type: "INTEGRITY_HEARTBEAT",
    source: "media",
    severity: "info",
    at: "2026-08-18T06:39:44.702Z",
    detail: "az AZ 09 _-=/;:,.",
  },
  // A camera label, which is the candidate's to name and is printed in the
  // interviewer's report. Localized text stays, because stripping it would leave
  // the evidence unreadable for the people most likely to need it. The
  // right-to-left override and the zero-width space do not: they reorder or hide
  // what is printed around them, and this fixture is what proves the browser and
  // the agent remove the identical set. If either side keeps one, the hashes
  // disagree here rather than in somebody's interview.
  {
    type: "MEDIA_PREFLIGHT_PASSED",
    source: "preflight",
    severity: "info",
    at: "2026-08-18T06:39:52.400Z",
    detail: `camera=FaceTime HD \u039A\u03AC\u03BC\u03B5\u03C1\u03B1 \u0645\u06CC\u200C\u0631 \u202Egnitautis\u200B (05AC:8514)`,
  },
  // The only input carrying sourceEventIds, so the conditional key in
  // `integrityEventPayload` (`if (event.sourceEventIds.length)`) and its mirror
  // in `sanitize_integrity_event` are exercised at all. A key that is present on
  // one side and absent on the other is a canonical-JSON shape difference, which
  // is the most divergence-prone construct in the whole hash. Five ids of
  // thirteen digits, against caps of four and twelve.
  {
    type: "MULTIPLE_FACES",
    source: "camera",
    severity: "critical",
    durationMs: 4000,
    at: "2026-08-18T06:40:11.006Z",
    detail: "faces=2",
    sourceEventIds: [
      "1111111111111",
      "2222222222222",
      "3333333333333",
      "4444444444444",
      "5555555555555",
    ],
  },
  // Last, so the rows above keep their hashes. A type the agent's allowlist
  // lacks is refused and stops the chain, which is how a switch the browser
  // records would otherwise vanish from every report. The detail comes from the
  // producer the page uses, with a label carrying the separators it is placed
  // last to survive.
  {
    type: "MICROPHONE_SWITCHED",
    source: "microphone",
    severity: "info",
    at: "2026-08-18T06:40:30.512Z",
    detail: switchDetail("chosen", {
      label: "USB Audio; Rear=Mic (0d8c:0014)",
    }),
  },
];

async function integrityChain() {
  const events = [];
  let previous = { seq: 0, hash: "" };
  for (const input of INTEGRITY_INPUTS) {
    const event = await lib.integrityEventPayload(input, previous);
    events.push(event);
    previous = { seq: event.seq, hash: event.hash };
  }
  return events;
}

// The board's stream header, which is the one message the browser sends that
// is not a data packet: LiveKit chunks the JPEG itself, and what the two sides
// have to agree on is the topic it arrives under and the attributes the agent
// reads off it. The sizes are the ones a real board produces.
function boardCases() {
  return [
    {
      name: "first board",
      options: lib.boardStreamOptions(1, { strokes: 3 }, 21_504),
    },
    {
      name: "an approach checkpoint",
      options: lib.boardStreamOptions(
        17,
        { strokes: 214 },
        96_318,
        "algorithm",
      ),
    },
    // A board that was cleared: no strokes, and still a board, because the
    // interviewer has to see that what they were asked about is gone.
    {
      name: "cleared board",
      options: lib.boardStreamOptions(18, { strokes: 0 }, 4_096),
    },
    // A blank second page on screen while another whiteboard page holds the
    // work: the interviewer is told the board is not empty.
    {
      name: "a blank page beside drawn pages",
      options: lib.boardStreamOptions(
        19,
        { strokes: 0, other: 37, page: 1 },
        4_096,
      ),
    },
    // Repeat recorded while the candidate is on a blank second page and the
    // first holds the restatement: a checkpoint taken while another page holds
    // ink shows every page with ink, so the agent keeps it for the report
    // alone, and the page on screen reaches the interviewer as the ordinary
    // board the browser sends beside it.
    {
      name: "a checkpoint of every page with ink",
      options: lib.boardStreamOptions(
        20,
        {
          strokes: 0,
          other: 37,
          page: 1,
          captured: 1_790_000_000_500,
        },
        30_720,
        "repeat",
        1,
      ),
    },
    // A board of the second page after an edit: `edited` is when the
    // candidate last edited, which a page switch leaves as it was, and the
    // agent counts the board as new work by it.
    {
      name: "a board of the second page after an edit",
      options: lib.boardStreamOptions(
        23,
        {
          strokes: 4,
          page: 1,
          captured: 1_790_000_003_000,
          edited: 1_790_000_002_900,
        },
        8_192,
      ),
    },
    // Repeat taken first and Example second, in the order they arrive when
    // Repeat's upload failed twice: Example goes out first, and the held
    // Repeat after it, each with the order it was taken in, when it was
    // captured, which a retry keeps. The page's own uploads are checked
    // against these two in tests/browser/board-checkpoint-order.test.js.
    {
      name: "an example checkpoint ahead of a held repeat",
      options: lib.boardStreamOptions(
        21,
        { strokes: 12, captured: 1_790_000_002_000 },
        30_720,
        "example",
        2,
      ),
    },
    {
      name: "the held repeat checkpoint, sent last",
      options: lib.boardStreamOptions(
        22,
        { strokes: 9, captured: 1_790_000_001_000 },
        28_672,
        "repeat",
        1,
      ),
    },
  ];
}

// Imported rather than restated: a hardcoded list here would be a third place
// to disagree with. The constant, not `languagesFor`, because which tabs a
// given judge offers is a UX choice and this is the whole set src/agent.rs has
// to recognize.
const languages = ALL_LANGUAGES;
// A task-mode state snapshot as the server publishes it. The Rust tests build
// the same session and compare, so a renamed field fails on both sides.
function taskState(overrides = {}) {
  return {
    version: 1,
    seq: 0,
    phase: "ready",
    serverNow: "1970-01-01T00:01:40Z",
    deadlineAt: null,
    interviewer: "available",
    outcome: null,
    checks: ["contract", "revision", "trace"].map((id) => ({
      id,
      state: "open",
      support: "none",
    })),
    hintRungsUsed: 0,
    hintRungsMax: 3,
    finalRevisionId: null,
    acknowledgedCaptureRequestId: null,
    captureOverflow: false,
    activeTargetId: null,
    ...overrides,
  };
}

// What the server stamps on every task result, for the session the Rust
// report tests build: account 1 signed in as `learner`, calibrated, first
// attempt at the customized fixture task.
function taskStamps(overrides = {}) {
  return {
    setId: "classroom",
    setVersion: 7,
    taskId: "delimiter-closer",
    sessionId: "room-1",
    sessionOrdinal: 1,
    rubricProfile: "task-engagement-v1",
    githubLogin: "learner",
    githubId: 42,
    language: "python",
    rulesAcknowledgedAt: "2026-10-07T00:00:00Z",
    rules: {
      durationMin: 15,
      maxHintRungs: 3,
      lookAwaySeconds: 8,
      fullscreenGraceSeconds: 8,
      closesAt: null,
      rulesNote: null,
    },
    calibration: {
      ok: true,
      metric: "keypoints",
      baseline: 0.5,
      keyboard: 0.7,
      limit: 0.75,
    },
    outcome: null,
    captureOverflow: false,
    finalRevisionId: null,
    finalCode: null,
    ...overrides,
  };
}

// The customized fixture task's starter after its variant renames.
const DELIMITER_STARTER =
  'class Solution:\n    def delimitersNestCleanly(self, s: str) -> bool:\n        stack = []\n        pairs = {")": "(", "]": "[", "}": "{"}\n        for char in s:\n            if char in pairs:\n                # TASK_COMPLETE_CLOSER\n                pass\n            else:\n                stack.append(char)\n        return not stack\n';

function unratedDimension() {
  return {
    rating: null,
    reason: "No reliable opportunity was captured.",
    insufficientReason: "missing_turns",
    support: "none",
    evidence: [],
  };
}

const files = {
  "report-recovery.json": reportRecoveryLimits,
  "code-update.json": {
    topic: lib.topics.code,
    cases: codeUpdateCases(languages),
  },
  "task-edit.json": {
    topic: lib.topics.code,
    cases: [
      {
        name: "task draft",
        payload: lib.taskEditPayload("revision-1", CODE, "python"),
      },
    ],
  },
  "task-error.json": {
    topic: lib.TASK_TOPICS.error,
    cases: [
      {
        name: "capture rejection",
        payload: {
          version: 1,
          code: "action_rejected",
          requestId: "capture-1",
          retryable: true,
          message: "Wait for the acknowledged task state before retrying.",
        },
      },
      {
        name: "uncorrelated rejection",
        payload: {
          version: 1,
          code: "action_rejected",
          requestId: null,
          retryable: true,
          message: "Wait for the acknowledged task state before retrying.",
        },
      },
    ],
  },
  "task-transcript.json": {
    topic: lib.TASK_TOPICS.transcript,
    cases: [
      {
        name: "a learner turn",
        payload: {
          version: 1,
          role: "learner",
          turnId: "turn-3",
          at: 1795465000,
          text: "The flush clears the younger instruction in decode.",
        },
      },
      {
        name: "the interviewer's reply",
        payload: {
          version: 1,
          role: "jim",
          turnId: null,
          at: 1795465012,
          text: "Which signal carries that flush, and in which cycle?",
        },
      },
    ],
  },
  "task-review.json": {
    topic: lib.TASK_TOPICS.review,
    cases: [
      {
        name: "unavailable stamped review",
        payload: {
          assessmentMode: "task",
          taskContract: {
            package: 1,
            prompt: 1,
            wire: 1,
            reportSchema: 1,
            rubric: 1,
          },
          taskAssessment: taskStamps({
            finalRevisionId: "initial",
            finalCode: DELIMITER_STARTER,
          }),
          feedbackUnavailable: true,
        },
      },
      {
        name: "validated review",
        payload: {
          assessmentMode: "task",
          taskContract: {
            package: 1,
            prompt: 1,
            wire: 1,
            reportSchema: 1,
            rubric: 1,
          },
          taskAssessment: {
            dimensions: {
              reasoningParticipation: {
                rating: 3,
                reason: "The learner traced the loop state before any hint.",
                insufficientReason: null,
                support: "none",
                evidence: [{ kind: "turn", id: "turn-1" }],
              },
              implementationOwnership: unratedDimension(),
              testingAndDiagnosis: unratedDimension(),
              revisionAndImprovement: unratedDimension(),
            },
            gaps: ["No practice run was captured."],
            nextActions: [
              "Run the public cases and predict each result first.",
            ],
            ...taskStamps(),
          },
        },
      },
      {
        name: "invalid attempt",
        payload: {
          assessmentMode: "task",
          taskContract: {
            package: 1,
            prompt: 1,
            wire: 1,
            reportSchema: 1,
            rubric: 1,
          },
          taskAssessment: taskStamps({
            outcome: {
              outcome: "invalid",
              cause: "visibility",
              at: 120,
              durationMs: 0,
            },
            finalRevisionId: "draft",
            finalCode: "print('so far')",
          }),
        },
      },
    ],
  },
  "task-state.json": {
    topic: lib.TASK_TOPICS.state,
    cases: [
      { name: "fresh session", payload: taskState() },
      {
        name: "attempt ended under a rule",
        payload: taskState({
          seq: 2,
          phase: "feedback",
          serverNow: "1970-01-01T00:04:52Z",
          deadlineAt: "1970-01-01T00:16:40Z",
          finalRevisionId: "initial",
          outcome: {
            outcome: "invalid",
            cause: "visibility",
            at: 192,
            durationMs: 8000,
          },
        }),
      },
    ],
  },
  "task-action.json": {
    topic: lib.TASK_TOPICS.action,
    cases: [
      { name: "hint", payload: lib.taskActionPayload("hint-1", "hint") },
      {
        name: "finish",
        payload: lib.taskActionPayload("finish-1", "finish", "revision-1"),
      },
      {
        name: "hint about one target",
        payload: lib.taskActionPayload("hint-2", "hint", null, "closer-branch"),
      },
      {
        name: "discuss",
        payload: lib.taskActionPayload("discuss-1", "discuss", "revision-1"),
      },
    ],
  },
  "task-start.json": {
    topic: lib.TASK_TOPICS.start,
    cases: [{ name: "start", payload: lib.taskStartPayload() }],
  },
  "task-end.json": {
    topic: lib.TASK_TOPICS.end,
    cases: [
      {
        name: "look-away rule",
        payload: lib.taskEndPayload("end-1", "invalid", "look_away", 8000),
      },
      {
        name: "detector stopped",
        payload: lib.taskEndPayload("end-2", "interrupted", "detector", 0),
      },
    ],
  },
  "task-connected.json": {
    topic: lib.TASK_TOPICS.connected,
    cases: [{ name: "connected", payload: lib.taskConnectedPayload() }],
  },
  "task-thinking.json": {
    topic: lib.TASK_TOPICS.thinking,
    cases: [
      { name: "thinking", payload: lib.taskThinkingPayload(true) },
      { name: "ready to discuss", payload: lib.taskThinkingPayload(false) },
    ],
  },
  "task-revision.json": {
    topic: lib.TASK_TOPICS.revision,
    cases: [
      {
        name: "run snapshot",
        payload: lib.taskRevisionPayload(
          "capture-1",
          "revision-1",
          CODE,
          "run",
        ),
      },
    ],
  },
  "task-run.json": {
    topic: lib.TASK_TOPICS.run,
    cases: [
      {
        name: "practice result",
        payload: lib.taskRunPayload(
          "result-1",
          "run-1",
          "revision-1",
          1,
          2,
          "practice evidence",
        ),
      },
    ],
  },
  "control.json": { topic: lib.topics.control, cases: controlCases() },
  "report-receipt.json": {
    topic: lib.topics.control,
    cases: [
      {
        name: "received report",
        // The page's own digest, so the agent test that rehashes these
        // bytes checks the browser's hashing and not a copy of it.
        payload: await lib.reportReceipt(
          new TextEncoder().encode('{"codingScore":80}'),
        ),
      },
    ],
  },
  "startup-receipt.json": {
    topic: lib.topics.control,
    cases: [
      {
        name: "received startup failure",
        payload: await lib.startupReceipt(
          new TextEncoder().encode(
            '{"type":"interviewer_state","reconnecting":false,"startup":"failed","reason":"billing"}',
          ),
        ),
      },
    ],
  },
  "test-results.json": { topic: lib.topics.tests, cases: testResultsCases() },
  "integrity-chain.json": await integrityChain(),
  "board-stream.json": { topic: lib.topics.board, cases: boardCases() },
};

const check = process.argv.includes("--check");
let stale = [];

mkdirSync(FIXTURES, { recursive: true });
for (const [name, value] of Object.entries(files)) {
  const path = join(FIXTURES, name);
  const wanted = `${JSON.stringify(value, null, 2)}\n`;
  if (check) {
    let found;
    try {
      found = readFileSync(path, "utf8");
    } catch {
      found = null;
    }
    if (found !== wanted) stale.push(name);
  } else {
    writeFileSync(path, wanted);
  }
}

if (check && stale.length) {
  console.error(
    `wire fixtures are stale: ${stale.join(", ")}\n` +
      "A producer in web/lib.js changed and the fixture the Rust consumer is\n" +
      "tested against did not. Run scripts/gen-wire-fixtures.mjs and re-run\n" +
      "cargo test --test agent, which is where a real divergence will show.",
  );
  process.exit(1);
}
