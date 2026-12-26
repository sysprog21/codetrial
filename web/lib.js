// Pure helpers shared by the interview page. Kept free of DOM and LiveKit
// access so `web/tests/lib.test.js` can exercise them under `node --test`.

const HTML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const SHOW_SOURCES_KEY = "codetrial.showProblemSources";
/// The language the candidate last started an interview in, which the next
/// interview preselects.
export const LANGUAGE_KEY = "codetrial.language";

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

export function languageLabel(value) {
  const labels = {
    cpp: "C++",
    c: "C",
    java: "Java",
    javascript: "JavaScript",
    python: "Python",
  };
  return Object.hasOwn(labels, value) ? labels[value] : value;
}

/// Which owner the one presence banner shows, and for how long. Each owner
/// keeps its own slot, so a text raised behind a higher-ranked one is deferred
/// rather than thrown away. `notice` names the one owner whose text is news and
/// not a fault: the banner is an alert region, so left in its slot that text
/// would come back, and be announced again, each time a higher owner cleared.
/// It is shown once instead. The clock starts when it is first on show, not
/// when it is raised, because a timer started behind a higher owner would run
/// out unseen; covered by another owner after that, it has been delivered and
/// is dropped. `paint` is told the owner on show and its text after every call.
/// The timers are parameters only so a test can drive them.
export function createBannerBoard({
  ranks,
  notice,
  noticeMs,
  paint,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const slots = Object.fromEntries(Object.keys(ranks).map((key) => [key, ""]));
  let noticeTimer = null;
  const set = (source, text) => {
    slots[source] = text || "";
    const top = Object.keys(slots)
      .filter((key) => slots[key])
      .sort((left, right) => ranks[right] - ranks[left])[0];
    if (top === notice && noticeTimer === null) {
      noticeTimer = setTimer(() => {
        noticeTimer = null;
        set(notice, "");
      }, noticeMs);
    } else if (top !== notice && noticeTimer !== null) {
      clearTimer(noticeTimer);
      noticeTimer = null;
      slots[notice] = "";
    }
    paint(top, top ? slots[top] : "");
  };
  return { set };
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function orPlaceholder(items) {
  return items.length ? items : ["(none captured)"];
}

export function normalize(value) {
  return value === undefined ? null : value;
}

export function deepEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length &&
      left.every((value, index) =>
        deepEqual(normalize(value), normalize(right[index])),
      )
    );
  return false;
}

function closeNumber(left, right) {
  return (
    typeof left === "number" &&
    typeof right === "number" &&
    Math.abs(left - right) <= 1e-5
  );
}

function sortedValues(value) {
  return Array.isArray(value)
    ? [...value].sort((left, right) =>
        String(left).localeCompare(String(right), undefined, { numeric: true }),
      )
    : value;
}

function sortedTriplets(value) {
  if (!Array.isArray(value)) return null;
  const triplets = [];
  for (const item of value) {
    if (
      !Array.isArray(item) ||
      item.length !== 3 ||
      !item.every(Number.isInteger)
    )
      return null;
    triplets.push([...item].sort((left, right) => left - right));
  }
  return triplets.sort(
    (left, right) =>
      left[0] - right[0] || left[1] - right[1] || left[2] - right[2],
  );
}

function sortedIntegerRows(value, sortInner) {
  if (!Array.isArray(value)) return null;
  const rows = [];
  for (const item of value) {
    if (!Array.isArray(item) || !item.every(Number.isInteger)) return null;
    rows.push(
      sortInner ? [...item].sort((left, right) => left - right) : [...item],
    );
  }
  return rows.sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right), undefined, {
      numeric: true,
    }),
  );
}

function sortedAnagramGroups(value) {
  if (!Array.isArray(value)) return null;
  const groups = [];
  for (const item of value) {
    if (!Array.isArray(item) || !item.every((word) => typeof word === "string"))
      return null;
    groups.push([...item].sort());
  }
  // Collation ignores some characters, so two distinct groups could compare
  // equal and keep their input order; code-unit order of the JSON cannot tie.
  return groups
    .map((group) => ({ group, key: JSON.stringify(group) }))
    .sort((left, right) =>
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
    )
    .map(({ group }) => group);
}

function treeFromLevelOrder(values) {
  if (!Array.isArray(values) || !values.length || values[0] === null)
    return null;
  const root = { val: values[0], left: null, right: null };
  const queue = [root];
  let index = 1;
  for (const node of queue) {
    if (index < values.length && values[index] !== null) {
      node.left = { val: values[index], left: null, right: null };
      queue.push(node.left);
    }
    index++;
    if (index < values.length && values[index] !== null) {
      node.right = { val: values[index], left: null, right: null };
      queue.push(node.right);
    }
    index++;
  }
  return root;
}

function isBalancedBst(testCase, actual) {
  const expected = testCase.input[0];
  const root = treeFromLevelOrder(actual);
  const values = [];
  function height(node) {
    if (!node) return 0;
    const left = height(node.left);
    const right = height(node.right);
    if (left < 0 || right < 0 || Math.abs(left - right) > 1) return -1;
    return Math.max(left, right) + 1;
  }
  function inorder(node) {
    if (!node) return;
    inorder(node.left);
    values.push(node.val);
    inorder(node.right);
  }
  if (height(root) < 0) return false;
  inorder(root);
  return deepEqual(values, expected);
}

function isTopologicalOrder(testCase, actual) {
  const [numCourses, prerequisites] = testCase.input;
  if (!Array.isArray(actual)) return false;
  if (testCase.expected.length === 0) return actual.length === 0;
  if (actual.length !== numCourses) return false;
  const positions = new Map();
  for (let index = 0; index < actual.length; index++) {
    const course = actual[index];
    if (
      !Number.isInteger(course) ||
      course < 0 ||
      course >= numCourses ||
      positions.has(course)
    )
      return false;
    positions.set(course, index);
  }
  return prerequisites.every(
    ([course, prerequisite]) =>
      positions.get(prerequisite) < positions.get(course),
  );
}

export function checkAnswer(spec, testCase, actual) {
  if (spec.checker === "indexPair") {
    const [nums, target] = testCase.input;
    if (!Array.isArray(actual) || actual.length !== 2) return false;
    const [i, j] = actual;
    return (
      Number.isInteger(i) &&
      Number.isInteger(j) &&
      i !== j &&
      i >= 0 &&
      j >= 0 &&
      i < nums.length &&
      j < nums.length &&
      nums[i] + nums[j] === target
    );
  }
  if (spec.checker === "palindrome") {
    const [text] = testCase.input;
    const expected = testCase.expected;
    return (
      typeof actual === "string" &&
      actual.length === expected.length &&
      text.includes(actual) &&
      actual === actual.split("").reverse().join("")
    );
  }
  if (spec.checker === "arrayBag") {
    return deepEqual(sortedValues(actual), sortedValues(testCase.expected));
  }
  if (spec.checker === "tripletSet") {
    return deepEqual(sortedTriplets(actual), sortedTriplets(testCase.expected));
  }
  if (spec.checker === "integerRows") {
    return deepEqual(
      sortedIntegerRows(actual, false),
      sortedIntegerRows(testCase.expected, false),
    );
  }
  if (spec.checker === "integerCombinations") {
    return deepEqual(
      sortedIntegerRows(actual, true),
      sortedIntegerRows(testCase.expected, true),
    );
  }
  if (spec.checker === "unorderedGroups") {
    return deepEqual(
      sortedAnagramGroups(actual),
      sortedAnagramGroups(testCase.expected),
    );
  }
  if (spec.checker === "balancedBst") {
    return isBalancedBst(testCase, actual);
  }
  if (spec.checker === "dependencyOrder") {
    return isTopologicalOrder(testCase, actual);
  }
  if (spec.checker === "approxNumber") {
    return closeNumber(actual, testCase.expected);
  }
  return deepEqual(normalize(actual), normalize(testCase.expected));
}

/// Cuts text at end, one unit short when end would split a surrogate pair. A
/// lone surrogate makes the agent drop the whole test-results packet, so one
/// already in the text becomes U+FFFD first and the cut never makes another.
/// The JavaScript and Pyodide workers get this same function as source, so its
/// body may use only its parameters and builtins, nothing else from this module.
export const cutText = (text, end) => {
  const whole = text.toWellFormed();
  const unit = whole.charCodeAt(end - 1);
  return whole.slice(0, unit >= 0xd800 && unit <= 0xdbff ? end - 1 : end);
};

/// A value as the Tests panel shows it and the test-results packet carries it,
/// so it is always well formed: cut, it ends in an ellipsis after at most 117
/// units.
export function renderValue(value) {
  let text;
  try {
    text =
      value === undefined
        ? "undefined"
        : JSON.stringify(value) || String(value);
  } catch {
    text = String(value);
  }
  return text.length > 120 ? `${cutText(text, 117)}…` : text.toWellFormed();
}

/// LiveKit data-channel topics. Must match the TOPIC_* constants in
/// src/runtime.rs.
export const topics = {
  board: "board_image",
  code: "code_update",
  control: "control",
  integrity: "integrity",
  report: "report",
  tests: "test_results",
  transcript: "lk.transcription",
};

export function isAgent(participant) {
  return (
    Boolean(participant) &&
    (participant.kind === "AGENT" ||
      participant.permissions?.agent ||
      participant.identity?.startsWith("interviewer-"))
  );
}

/// The interviewer among a room's remote participants, or undefined.
///
/// Once the page has pinned an identity, only that participant counts: a second
/// agent joining the room is not the one this interview was talking to, and it
/// holds none of the session a report is written from.
///
/// Two readers, and they have to agree. The agent pill asks it to say who is
/// here, and ending the interview asks it whether anyone is left to send a
/// report. The second used to ask whether the page still had a room, which
/// stays true after the agent leaves, so the page waited for a report no one
/// was going to send.
export function roomInterviewer(participants, agentIdentity) {
  return (
    participants.find(
      (participant) => participant.identity === agentIdentity,
    ) || (!agentIdentity ? participants.find(isAgent) : undefined)
  );
}

// Only the interviewer agent may end the session. Every other participant holds
// `canPublishData`, so an unchecked report topic would let a peer drive the
// candidate's report UI.
export function acceptsReport(topic, participant) {
  return topic === topics.report && isAgent(participant);
}

/// Claims a report copy, synchronously, so the caller can decide before its
/// first await whether this copy is the one that renders. Keyed on the bytes
/// rather than the digest, so a copy whose digest failed and one whose digest
/// worked are still the same delivery.
export function claimReport(payload, received) {
  const key = new TextDecoder().decode(payload);
  const first = !received.has(key);
  received.add(key);
  return first;
}

/// Receipts name the exact packet bytes, leaving the report schema unchanged.
/// Null where Web Crypto is unavailable; display does not depend on it.
export async function reportReceipt(payload) {
  try {
    return reportReceiptPayload(await sha256Hex(payload));
  } catch {
    return null;
  }
}

/// Renders a first copy without waiting on its receipt, not even on hashing
/// it. `receive` is handed a promise that settles once the receipt has had its
/// chance to leave, which is the earliest the page may disconnect or navigate;
/// a retransmitted copy only needs its receipt.
export async function receiveReportDelivery(
  payload,
  first,
  publishReceipt,
  receive,
) {
  const flushed = sendReceipt(reportReceipt(payload), publishReceipt);
  if (first) await receive(payload, flushed);
  await flushed;
}

/// Hashing and publication share one bound, so neither can hold the page.
async function sendReceipt(receipt, publishReceipt) {
  let timer;
  let queued;
  try {
    queued = await Promise.race([
      receipt
        .then(async (receipt) => {
          if (!receipt) return false;
          await publishReceipt(receipt);
          return true;
        })
        .catch(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  // Publication queues the receipt; let it leave before the page disconnects.
  if (queued) await new Promise((resolve) => setTimeout(resolve, 250));
}

export function reportReceiptPayload(deliveryId) {
  return { type: "report_received", deliveryId };
}

export async function startupReceipt(payload) {
  try {
    return { type: "startup_received", deliveryId: await sha256Hex(payload) };
  } catch {
    return null;
  }
}

export function sendStartupReceipt(payload, publishReceipt) {
  return sendReceipt(startupReceipt(payload), publishReceipt);
}

// Data-channel payload builders. The agent decodes these by key, so they are
// a wire contract; web/tests/lib.test.js pins the exact shapes.

export function codeUpdatePayload(code, language, at) {
  return at === undefined ? { code, language } : { code, language, at };
}

export function timeWarningPayload(remainingSeconds) {
  return { type: "time_warning", remainingSeconds };
}

export function endInterviewPayload(reason, code, language) {
  return { type: "end_interview", reason, code, language };
}

/// The interview page bounds what a candidate may add and this bounds what
/// reaches the agent, so the two read the same number. `MAX_CANDIDATE_CASES`
/// in src/agent.rs is a third copy that nothing on the wire ties to this one,
/// so both are pinned by feeding six cases in and counting what comes out: the
/// wire fixture for this side, since a cap no fixture input reaches is a cap
/// `--check` cannot see move, and `test_summary_lists_the_candidates_cases`
/// for the Rust side, rendering a run the sanitizer never saw so the prompt is
/// held to its own copy rather than inheriting the sanitizer's.
export const CANDIDATE_CASE_LIMIT = 5;

/// How many characters of what an answer printed during one case the Tests
/// panel shows, as Exercism's test runners cut it, so one chatty case cannot
/// bury the others.
export const PRINTED_OUTPUT_LIMIT = 500;

/// Every diagnostic a runner attaches, one per category it can name. The
/// category is a word the agent checks against a closed list
/// (`DiagnosticCategory::from_wire` in src/agent/evidence.rs), so each is spelled
/// once here rather than at every place a run can fail, and the wire fixtures
/// emit one case per entry so that list and this one are held together. Frozen,
/// because every result of a kind shares its entry.
export const DIAGNOSTIC = Object.freeze({
  timeout: Object.freeze({ category: "timeout" }),
  other: Object.freeze({ category: "other" }),
  runtimeSignal: Object.freeze({ category: "runtime_signal" }),
});

export function testPayload(summary) {
  return {
    passed: summary.passed,
    total: summary.total,
    language: summary.language,
    setupError: summary.setupError || null,
    diagnostic: summary.diagnostic || null,
    runnerUnavailable: Boolean(summary.runnerUnavailable),
    // The code this run executed, which the agent credits Test to. The whole
    // buffer plus the results, so a little larger than the code update before
    // it; a run too large to send is reported to the candidate by `runTests`.
    code: summary.code ?? null,
    failures: summary.cases
      .filter((item) => !item.candidate && item.pass !== true)
      .slice(0, 4)
      .map((item) => ({
        label: item.label,
        input: item.input,
        expected: item.expected,
        got: item.got,
        error: item.error || null,
      })),
    candidateCases: summary.cases
      .filter((item) => item.candidate)
      .slice(0, CANDIDATE_CASE_LIMIT)
      .map((item) => ({
        label: item.label,
        input: item.input,
        expected: item.expected ?? null,
        got: item.got,
        error: item.error || null,
      })),
    at: Date.now(),
  };
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/// Must equal `MAX_INTEGRITY_TEXT` in `src/agent.rs`. The agent normalizes this
/// field before recomputing the hash, so any value the producer emits above
/// this bound is unverifiable by construction, and the rejection is silent.
export const INTEGRITY_DETAIL_MAX = 80;

/// The characters neither side keeps: control characters, plus the format
/// characters that reorder or hide the text around them.
///
/// Must strip exactly what `hidden_or_reordering` in `src/agent/integrity.rs`
/// refuses. That filter is all-or-nothing: a `detail` carrying one of these
/// becomes null there, so the agent hashes `"detail":null` while the browser
/// hashed the text, the hashes differ, the event is refused, and because
/// sequence continuity is required every later event is refused too. It is the
/// 160-versus-80 length bound again, with a character set instead of a length.
///
/// Written as explicit code points rather than `\p{Cf}`, because Rust's std has
/// no general-category lookup: a category on this side and a hand-written list
/// on that one would drift.
///
/// U+200C and U+200D are deliberately absent from the U+200B run. The
/// zero-width non-joiner is orthographic in Persian and Urdu and the zero-width
/// joiner builds Indic conjuncts, so stripping them corrupts exactly the
/// localized labels this filter was widened to keep. Neither reorders anything:
/// they change how the glyphs beside them connect.
const INTEGRITY_DETAIL_STRIPPED =
  /[\p{Cc}\u00AD\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;

/// A control character is a separator, so prose keeps a space where one stood.
/// Only the render path wants that; `integrityDetail` feeds a hash and has to
/// match the agent, which substitutes nothing.
const CONTROL_SEPARATOR = /\p{Cc}/gu;

/// What Rust's `str::trim` strips from either end: the Unicode White_Space
/// property.
const RUST_TRIM = /^\p{White_Space}+|\p{White_Space}+$/gu;

/// Code points, not UTF-16 units, matching Rust's `chars().take()`. Slicing a
/// string directly stops early on any astral character and can leave half a
/// surrogate pair behind, which is a different string from the one the agent
/// hashes.
function codePoints(text, max) {
  return Array.from(text).slice(0, max).join("");
}

function integrityDetail(value) {
  return codePoints(
    String(value).replace(INTEGRITY_DETAIL_STRIPPED, ""),
    INTEGRITY_DETAIL_MAX,
  );
}

export async function integrityEventPayload(
  input,
  previous = { seq: 0, hash: "" },
) {
  const sourceEventIds = Array.isArray(input.sourceEventIds)
    ? input.sourceEventIds
        .map(String)
        .filter((value) => /^\d+$/.test(value))
        .slice(0, 4)
        .map((value) => value.slice(0, 12))
    : [];
  const event = {
    seq: previous.seq + 1,
    prevHash: previous.hash,
    type: String(input.type || ""),
    at: input.at || new Date().toISOString(),
    severity: input.severity || "info",
    source: input.source || "media",
    durationMs: Math.max(0, Math.trunc(Number(input.durationMs) || 0)),
    // 80, matching MAX_INTEGRITY_TEXT in src/agent.rs, and that is not a
    // coincidence to be maintained by memory. The agent truncates `detail` to
    // 80 BEFORE recomputing the hash, so emitting anything longer produced a
    // hash the verifier could not reproduce. The event was rejected, the
    // expected sequence never advanced, and every later event was rejected too,
    // silently: a normal camera heartbeat detail is 83 characters, so every
    // camera interview shipped a report containing two integrity events and
    // rendered the rest as "(none captured)".
    detail: input.detail === undefined ? null : integrityDetail(input.detail),
    sourceEventIds,
  };
  const body = {
    seq: event.seq,
    prevHash: event.prevHash,
    type: event.type,
    at: event.at,
    severity: event.severity,
    source: event.source,
    durationMs: event.durationMs,
    detail: event.detail,
  };
  if (event.sourceEventIds.length) body.sourceEventIds = event.sourceEventIds;
  event.hash = await sha256Hex(new TextEncoder().encode(canonicalJson(body)));
  return event;
}

/// Lowercase hex, the spelling `sha256_hex` produces on the agent side.
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/// The two frameworks, kept apart on purpose.
///
/// A candidate in the coding round is working through REACTO and has no use for
/// the four behavioral steps; showing all ten at once was the confusion this
/// replaced. Ids match the `phase` spelling the interviewer records evidence
/// under, so a tick is a lookup rather than a translation.
export const FRAMEWORKS = {
  coding: {
    name: "REACTO",
    scenario:
      "Working a problem: what was asked for at each step of the coding round",
    // One clause each, written for someone reading it once while waiting for
    // the interviewer to speak. Long enough to act on, short enough that the
    // whole flow is legible before the card goes away.
    steps: [
      {
        id: "repeat",
        label: "Repeat",
        hint: "say the problem back in your own words",
      },
      {
        id: "example",
        label: "Example",
        hint: "walk one ordinary case and one edge case",
      },
      {
        id: "algorithm",
        label: "Algorithm",
        hint: "explain the approach and its cost before you type",
      },
      { id: "coding", label: "Coding", hint: "write what you just described" },
      {
        id: "test",
        label: "Test",
        hint: "predict what should happen, then run it",
      },
      {
        id: "optimizations",
        label: "Optimizations",
        hint: "confirm the complexity and name one improvement",
      },
    ],
  },
  behavioral: {
    name: "STAR",
    scenario: "Recounting past work: what a behavioral answer is listened for",
    steps: [
      {
        id: "situation",
        label: "Situation",
        hint: "where you were and what was going on",
      },
      { id: "task", label: "Task", hint: "what you were responsible for" },
      {
        id: "action",
        label: "Action",
        hint: "what you personally did, not the team",
      },
      {
        id: "result",
        label: "Result",
        hint: "how it turned out, and what you took from it",
      },
    ],
  },
};

// The report arrives over a LiveKit data channel, so treat every field as
// untrusted: scores are rendered into innerHTML and must not carry markup.
/// The ten REACTO and STAR phases, in the order src/agent.rs IMPROVEMENT_PHASES
/// and validate_framework_assessment require. Written once: it was three
/// literals here and in progress.js, and a phase added to one of them would have
/// been silently unassessed by the others.
export const frameworkPhases = Object.values(FRAMEWORKS).flatMap((framework) =>
  framework.steps.map((step) => step.label),
);

/// Maximum code points for improvement-plan text. The same bound is used when
/// sanitizing reports and when carrying one selected item back to the lobby.
export const IMPROVEMENT_PLAN_TEXT_MAX = 400;

/// The steps of one round, each marked done or not.
///
/// Anything the interviewer sends that is not a known id is dropped rather than
/// rendered: the packet is untrusted like every other, and an unknown phase is
/// either a version skew or someone else's idea of a step.
export function frameworkChecklist(round, phases, mode) {
  const framework = FRAMEWORKS[round] || FRAMEWORKS.coding;
  const done = new Set(
    Array.isArray(phases)
      ? phases.filter((phase) => typeof phase === "string")
      : [],
  );
  const board = round === "coding" && modeIsWhiteboard(mode);
  return {
    name: board ? "Whiteboard" : framework.name,
    scenario: board ? WHITEBOARD_SCENARIO : framework.scenario,
    steps: framework.steps.map((step) => ({
      ...step,
      ...(board ? WHITEBOARD_STEPS[step.id] : null),
      done: done.has(step.id),
    })),
  };
}

/// The candidate-facing name of a whiteboard checkpoint.
///
/// Checkpoints carry the phase id rather than this label because the id is the
/// stable evidence vocabulary. Replay derives the words with the same mapping
/// as the live checklist, so a renamed step cannot leave old and new labels on
/// the same page.
export function whiteboardPhaseLabel(value) {
  return (
    frameworkChecklist("coding", [], "whiteboard").steps.find(
      (step) => step.id === value,
    )?.label || ""
  );
}

/// Newly completed whiteboard phases, in REACTO order.
///
/// `phases` is a control packet, while `captured` is deliberately any iterable
/// so the live page can hand over its Set. Returning ids from the closed
/// framework list is what keeps an unknown string out of replay metadata and
/// byte-stream attributes.
export function uncapturedBoardPhases(phases, captured = []) {
  const completed = new Set(Array.isArray(phases) ? phases : []);
  const seen = new Set(captured);
  return FRAMEWORKS.coding.steps
    .map((step) => step.id)
    .filter((phase) => completed.has(phase) && !seen.has(phase));
}

/// The line the hint card puts under the flow's name at a whiteboard.
const WHITEBOARD_SCENARIO =
  "Working a problem at the board: what was asked for at each step of the coding round";

/// What the six coding steps are at a whiteboard.
///
/// The ids are untouched, and that is the whole design: a phase id is the
/// evidence vocabulary, the report's phase names and the rubric's anchors, so
/// a second set of ids would be a second rubric to calibrate and a second
/// report shape to migrate. What differs is what the candidate is told the
/// step is, because step four at a board is a trace of a drawing rather than
/// an implementation. The report prompt hands its reviewer the same mapping in
/// words, so the two readings of "Coding" cannot come apart.
///
/// Repeat is absent because it is the same step either way.
const WHITEBOARD_STEPS = {
  example: {
    label: "Example",
    hint: "draw one ordinary case and one edge case",
  },
  algorithm: {
    label: "Approach",
    hint: "draw the approach and its cost before you trace it",
  },
  coding: {
    label: "Trace",
    hint: "walk one of your examples through the drawing",
  },
  test: {
    label: "Edge cases",
    hint: "name what would break it, and what it does on each",
  },
  optimizations: {
    label: "Complexity",
    hint: "confirm the time and space cost, and name one optimization",
  },
};

function legacyReportMode(value) {
  return value === "practice" ? "practice" : "scored";
}

/// The two closed enums the server owns (InterviewMode::parse and
/// InterviewLoop::parse in src/agent.rs). Anything else is the default, which is
/// what makes a legacy or hostile value safe rather than an error. Stated once
/// here because seven modules were each restating the same ternary.
///
/// For the mode, the default is the editor interview, which is also what every
/// report written before whiteboard mode existed was.
export function interviewMode(value) {
  return value === "whiteboard" ? "whiteboard" : "coding";
}

export function modeIsWhiteboard(value) {
  return interviewMode(value) === "whiteboard";
}

/// The drawing, cut into replay events that fit.
///
/// One settle can carry a lot of drawing, and one replay event may not exceed
/// what `MAX_REPLAY_EVENT_BYTES` in `src/recording/replay.rs` allows, so the
/// operations are split rather than sent as one payload the server would
/// refuse whole. The budget here is well under that ceiling because the
/// envelope, the batch separators and the key names are counted there and not
/// here.
///
/// An operation larger than the budget travels alone rather than being dropped
/// or cut: a stroke is bounded by `MAX_POINTS` at the point it is drawn, so
/// the only way to reach this is a board from somewhere else, and half a
/// stroke is a line the candidate never drew.
export function boardOpBatches(ops, budget = 24 * 1024) {
  const batches = [];
  let batch = [];
  let bytes = 0;
  for (const op of Array.isArray(ops) ? ops : []) {
    const size = textEncoder.encode(JSON.stringify(op)).length;
    if (batch.length && bytes + size > budget) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(op);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/// The capture number of the next board after one numbered `last`: the clock
/// in milliseconds, kept above `last` so two captures in one millisecond still
/// differ. From the clock rather than a count, so a page reloaded mid-interview
/// does not start again below the boards it sent before.
export function nextBoardCapture(last, now = Date.now()) {
  return Math.max(now, last + 1);
}

/// This page load, which every board names beside `captured`: a capture
/// number is this load's clock, which can run behind the load before it, after
/// a reload once the clock stepped back or on a second device, so the agent
/// compares capture numbers within one load alone. Random rather than counted,
/// since a second device knows nothing of the first's count.
export const BOARD_LOAD =
  globalThis.crypto.getRandomValues(new Uint32Array(1))[0] + 1;

/// The header a board's byte stream opens with.
///
/// A board is tens of kilobytes, which is several times what `publishData`
/// carries in one packet, so it travels as a stream that LiveKit chunks over
/// the same data channel. The agent reads `strokes` and the optional validated
/// phase checkpoint off these attributes, so this shape is a wire contract
/// with `src/livekit/turn/board.rs`; `tests/fixtures/board-stream.json` pins it.
/// A checkpoint also carries `taken`, the order the page took it in, which
/// the agent sorts checkpoints by: a checkpoint held after a failed upload
/// arrives after one taken later, and `sequence` counts uploads.
/// `other_strokes` is the ink on the whiteboard pages not on screen, sent only
/// when there is some: a blank page is not an empty board when another page
/// holds the work, and the agent says so beside the image it shows. A
/// checkpoint that carries it shows every page with ink rather than the page
/// on screen, so the agent keeps it for the report alone. `page` is
/// the zero-based page the image shows, sent only past the first, so the agent
/// can tell a switch from a change to the page it holds. `captured` is when
/// the image was captured, from `nextBoardCapture`, sent unchanged on a retry:
/// a retry opens a new stream, so only this tells the agent that a checkpoint
/// held after a failed upload is older than a board of its page that arrived
/// first. `load` is the page load that captured it, `BOARD_LOAD`, so that the
/// agent compares `captured` only with the captures of the same load. `ink`
/// carries the five as `{ strokes, other, page, captured, load }`; a board with
/// a single page has only `strokes`, `captured` and `load`.
export function boardStreamOptions(
  sequence,
  ink,
  size,
  checkpoint = "",
  taken = 0,
) {
  const { strokes, other = 0, page = 0, captured = 0, load = 0 } = ink;
  const attributes = { strokes: String(strokes) };
  if (Number.isSafeInteger(other) && other > 0)
    attributes.other_strokes = String(other);
  if (Number.isSafeInteger(page) && page > 0) attributes.page = String(page);
  if (Number.isSafeInteger(captured) && captured > 0)
    attributes.captured = String(captured);
  if (Number.isSafeInteger(load) && load > 0) attributes.load = String(load);
  if (whiteboardPhaseLabel(checkpoint)) {
    attributes.checkpoint = checkpoint;
    if (Number.isSafeInteger(taken) && taken > 0)
      attributes.taken = String(taken);
  }
  return {
    topic: topics.board,
    name: `board-${sequence}.jpg`,
    mimeType: "image/jpeg",
    totalSize: size,
    attributes,
  };
}

export function codingLoop(value) {
  return value === "coding_only" ? "coding_only" : "coding_behavioral";
}

/// Reports written before the practice/scored split was removed still carry a
/// mode, and the viewer shows what they say. Nothing produces one any more.
export function modeLabel(value) {
  return legacyReportMode(value) === "practice" ? "Practice" : "Scored";
}

/// What a report calls the surface it was held on.
export function surfaceLabel(value) {
  return modeIsWhiteboard(value) ? "Whiteboard" : "Editor";
}

export const COMMUNICATION_SCORE_LABEL = "Communication";

export function verdictLabel(decision) {
  return decision === "HIRE" ? "HIRE" : "NO HIRE";
}

export function workLabel(atBoard) {
  return atBoard ? "Board work" : "Coding";
}

export function scoreText(value, suffix = "") {
  if (value === null) return "Not assessed";
  if (value === undefined) return "Not recorded";
  return `${value}${suffix}`;
}

export function loopLabel(value) {
  return codingLoop(value) === "coding_only"
    ? "Coding only"
    : "Coding + behavioral";
}

const textEncoder = new TextEncoder();

/// The five versions this build produces. See `SCORABLE_SCHEMAS` for which
/// report shapes it can score.
///
/// Here rather than inside `sanitizeReport` so a test can read it. While it was
/// function-local, moving it left the whole suite green with the supported-card
/// branch no longer rendering, which is the defect a local constant invites.
export const ACTIVE_CONTRACT = {
  bundleVersion: 53,
  livePromptVersion: 40,
  reportPromptVersion: 30,
  reportSchemaVersion: 4,
  rubricVersion: 1,
};

/// Report schemas this build can compare with the active rubric. Prompt-only
/// bundle bumps retain the same score meaning, so compatibility is a predicate
/// over provenance rather than a list that every prompt edit can forget.
export const SCORABLE_SCHEMAS = [1, 2, 3, 4];

/// The report's contract bundle, and whether this build can score against it.
///
/// Two answers rather than one, because they are not the same question. The
/// bundle is what the report claims and is kept whenever it is well formed, so
/// a reader is told which rubric produced it. Supported is whether the
/// provenance is compatible with this rubric and schema, and only that decides
/// whether the scores below are shown.
/// A report with no bundle at all predates the contract and is neither.
function reportContract(raw) {
  const keys = Object.keys(ACTIVE_CONTRACT);
  const claimed = raw?.interviewContract;
  const wellFormed =
    claimed &&
    typeof claimed === "object" &&
    !Array.isArray(claimed) &&
    Object.keys(claimed).sort().join(",") === [...keys].sort().join(",") &&
    keys.every(
      (key) =>
        Number.isSafeInteger(claimed[key]) &&
        claimed[key] >= 1 &&
        claimed[key] <= 999,
    );
  const interviewContract =
    claimed === undefined
      ? null
      : wellFormed
        ? Object.fromEntries(keys.map((key) => [key, claimed[key]]))
        : null;
  const supported =
    interviewContract !== null &&
    interviewContract.rubricVersion === ACTIVE_CONTRACT.rubricVersion &&
    SCORABLE_SCHEMAS.includes(interviewContract.reportSchemaVersion) &&
    interviewContract.bundleVersion >= 4 &&
    interviewContract.bundleVersion <= ACTIVE_CONTRACT.bundleVersion &&
    interviewContract.livePromptVersion <= ACTIVE_CONTRACT.livePromptVersion &&
    interviewContract.reportPromptVersion <=
      ACTIVE_CONTRACT.reportPromptVersion;
  const unsupported = claimed !== undefined && !supported;
  return { interviewContract, unsupported };
}

/// Classify saved provenance without sanitizing the report or assigning a rubric
/// to legacy entries; unsupported claims match the sanitizer's incomplete path.
export function reportContractStatus(raw) {
  const { interviewContract, unsupported } = reportContract(raw);
  return unsupported
    ? "unsupported"
    : interviewContract
      ? "supported"
      : "legacy";
}

/// The framework evidence rows, bounded and ordered.
///
/// Its own function because it is the one part of a report that carries fields
/// this build has never heard of. Everything else here is a closed shape read
/// key by key; this one round-trips the unknown, and the rules that make that
/// safe, a byte ceiling and a null prototype, are easier to hold in one place
/// than in the middle of the rest.
function reportEvidence(raw) {
  const knownEvidenceFields = new Set([
    "atMs",
    "phase",
    "source",
    "kind",
    "confidence",
    "summary",
    "frameworkVersion",
  ]);
  const evidencePhases = new Set(
    frameworkPhases.map((phase) => phase.toLowerCase()),
  );
  const frameworkSources = new Set([
    "candidate_speech",
    "editor_snapshot",
    "board_snapshot",
    "test_event",
    "session_timing",
  ]);
  const frameworkKinds = new Set(["observed", "inferred", "skipped"]);
  return (Array.isArray(raw?.frameworkEvidence) ? raw.frameworkEvidence : [])
    .map((item) => {
      const phase = typeof item?.phase === "string" ? item.phase : "";
      const source = typeof item?.source === "string" ? item.source : "";
      const kind = typeof item?.kind === "string" ? item.kind : "";
      const atMs = Math.trunc(Number(item?.atMs));
      const confidence = Math.trunc(Number(item?.confidence));
      const frameworkVersion = Math.trunc(Number(item?.frameworkVersion));
      const summary =
        typeof item?.summary === "string"
          ? boundedText(item.summary, 240).trim()
          : "";
      if (
        !evidencePhases.has(phase) ||
        !frameworkSources.has(source) ||
        !frameworkKinds.has(kind) ||
        (source === "session_timing") !== (kind === "skipped") ||
        !Number.isFinite(atMs) ||
        atMs < 0 ||
        !Number.isFinite(confidence) ||
        confidence < 0 ||
        confidence > 100 ||
        !Number.isFinite(frameworkVersion) ||
        frameworkVersion < 1 ||
        !summary
      )
        return null;
      // Unknown fields round-trip, so a newer report re-saved by an older
      // client does not quietly lose what that client could not name. They
      // are also the only part of an evidence row with no size of its own,
      // and the whole report has to fit what the account sync accepts, which
      // refuses the request rather than trimming it: over that, the candidate
      // keeps the local copy and the account copy simply never arrives. So
      // they are carried while they are a field rather than a payload.
      // The common row has nothing unknown on it and this runs over whatever
      // length arrived from storage or the wire, before the cap below trims it,
      // so that row allocates nothing and is never serialized to be measured.
      // Null prototype, not `{}`: assigning a key named `__proto__` to a plain
      // object runs the inherited setter, which ignores a string and drops the
      // field. A newer client's field is not ours to name, so it cannot be ours
      // to lose either.
      let extras = null;
      for (const key of Object.keys(item)) {
        if (!knownEvidenceFields.has(key))
          (extras ??= Object.create(null))[key] = item[key];
      }
      // Spreading null spreads nothing, which is what both the common row and
      // an over-budget one want.
      const carried =
        extras && textEncoder.encode(JSON.stringify(extras)).length <= 512
          ? extras
          : null;
      return {
        ...carried,
        // A year, which no interview approaches: this is a sanity bound on a
        // timestamp that arrives as untrusted JSON, not a statement about how
        // long a session runs.
        atMs: clamp(atMs, 0, 31_536_000_000),
        phase,
        source,
        kind,
        confidence,
        summary,
        frameworkVersion,
      };
    })
    .filter(Boolean)
    .slice(0, 64)
    .sort((left, right) => left.atMs - right.atMs);
}

/// The two rounds an interview is made of, or nothing.
///
/// All or nothing on purpose: the pair is one statement about how the time was
/// divided, and half of it is not a shorter version of that statement, it is a
/// different and unsupported one. So a round that fails any of its own rules,
/// or a pair whose budgets do not add up to a length this product offers, or a
/// behavioral round that disagrees with the loop the report recorded, returns
/// the empty list rather than the half that parsed.
function reportRounds(raw, interviewLoop) {
  const kinds = ["coding", "behavioral"];
  const codingStatuses = new Set(["complete", "incomplete"]);
  const behavioralStatuses = new Set([
    "complete",
    "started",
    "skipped",
    "not_configured",
  ]);
  const rounds =
    Array.isArray(raw?.rounds) && raw.rounds.length === 2
      ? raw.rounds.map((round, index) =>
          round?.kind === kinds[index] &&
          Number.isInteger(round.budgetMin) &&
          round.budgetMin >= 0 &&
          round.budgetMin <= 90 &&
          (index === 0 ? codingStatuses : behavioralStatuses).has(round.status)
            ? {
                kind: round.kind,
                budgetMin: round.budgetMin,
                status: round.status,
              }
            : null,
        )
      : [];
  // `[].every(Boolean)` is true, so the pair has to be proved present before
  // anything reads into it. Writing the length test second cost an exception on
  // every report with no rounds at all, which is most of them.
  if (rounds.length !== 2 || !rounds.every(Boolean)) return [];
  const total = rounds[0].budgetMin + rounds[1].budgetMin;
  const behavioralFits =
    interviewLoop === "coding_only"
      ? rounds[1].budgetMin === 0 && rounds[1].status === "not_configured"
      : rounds[1].budgetMin === 8 && rounds[1].status !== "not_configured";
  return total >= 10 && total <= 90 && behavioralFits ? rounds : [];
}

/// Why the interview ended, as the agent recorded it, or null.
///
/// A closed set, because the page turns this into a replay row and stores it.
/// An unrecognized value is a report from an agent that ends sessions some way
/// this build does not know about, and null says so; guessing is what reading
/// the browser's own countdown was doing before this field existed.
/// `interviewer_unavailable` is the agent giving up on a Gemini socket that
/// stopped answering, and reporting on the session instead of leaving silently.
/// `face_missing_severe` is integrity detection ending the interview.
const END_REASONS = [
  "time_up",
  "candidate_ended",
  "interview_complete",
  "interviewer_unavailable",
  "face_missing_severe",
];

export function endReason(raw) {
  return END_REASONS.includes(raw) ? raw : null;
}

/// Why a rung was not given; only these keys survive the sanitizer.
const HINT_HELD_BACK = {
  held: "Held back, asked before trying the previous hint",
  key_step: "Held back, asked before an approach of your own (said or coded)",
};

/// The label beside one debrief hint, shared by the page and the export.
export function hintLabel(hint) {
  if (hint.given) return "Given";
  return Object.hasOwn(HINT_HELD_BACK, hint.reason)
    ? HINT_HELD_BACK[hint.reason]
    : "Held back";
}

function reportDebrief(raw) {
  if (raw?.debrief === undefined) return undefined;
  const debrief = raw?.debrief;
  if (!debrief || typeof debrief !== "object" || Array.isArray(debrief))
    return null;
  const text = (value) =>
    typeof value === "string" ? boundedText(value, MAX_SUMMARY_TEXT) : null;
  return {
    scenarioContract: text(debrief.scenarioContract),
    approach: text(debrief.approach),
    pitfalls: text(debrief.pitfalls),
    hints: Array.isArray(debrief.hints)
      ? debrief.hints
          .slice(0, 3)
          .map((hint) => ({
            text:
              typeof hint?.text === "string" ? boundedText(hint.text, 400) : "",
            given: hint?.given === true,
            ...(typeof hint?.reason === "string" &&
              Object.hasOwn(HINT_HELD_BACK, hint.reason) && {
                reason: hint.reason,
              }),
          }))
          .filter((hint) => hint.text)
      : [],
    followUps: Array.isArray(debrief.followUps)
      ? debrief.followUps
          .slice(0, 3)
          .map(reportFollowUp)
          .filter((item) => item.text)
      : [],
  };
}

/// One follow-up and what the reviewer made of it. Schema 2 reports stored the
/// bare text, which is a follow-up nobody judged, so it reads as one with
/// `raised` null rather than as one the interviewer never reached.
function reportFollowUp(item) {
  if (typeof item === "string")
    return { text: boundedText(item, 400), raised: null, assessment: null };
  const raised = typeof item?.raised === "boolean" ? item.raised : null;
  return {
    text: typeof item?.text === "string" ? boundedText(item.text, 400) : "",
    raised,
    assessment:
      raised === true && typeof item?.assessment === "string"
        ? boundedText(item.assessment, 600).trim() || null
        : null,
  };
}

export function reportTopics(raw) {
  if (raw?.topics === undefined) return undefined;
  return Array.isArray(raw?.topics)
    ? raw.topics
        .slice(0, 8)
        .filter((topic) => typeof topic === "string")
        .map((topic) => boundedText(topic, 80))
        .filter(Boolean)
    : [];
}

function reportPracticeLevel(raw) {
  if (raw?.practiceLevel === undefined) return undefined;
  return ["intern", "junior", "mid", "senior", "staff", "manager"].includes(
    raw?.practiceLevel,
  )
    ? raw.practiceLevel
    : null;
}

function reportInterviewerStyle(value) {
  const text =
    typeof value === "string" ? boundedText(value.trim(), 128).trim() : "";
  return text && text !== "Random" ? text : undefined;
}

export const MAX_UNCLEAR_LINES = 10;
// UTF-8 bytes, the unit the history budget is measured in. Above the longest
// interviewer turn measured (548 bytes), so a typical turn is kept whole; a
// longer one is cut with an ellipsis that says so, in any script.
const MAX_UNCLEAR_LINE_BYTES = 600;
const UNCLEAR_LINE_ELLIPSIS = "\u2026";

/// Saved history is input an older build, devtools or the server can return,
/// so marks are kept only as the array of strings the interview page saves,
/// bounded like the report text beside them.
export function unclearLinesOf(value) {
  return Array.isArray(value) && value.every((line) => typeof line === "string")
    ? value.slice(0, MAX_UNCLEAR_LINES).map(clipUnclearLine)
    : [];
}

function clipUnclearLine(line) {
  const text = boundedText(line, Infinity);
  if (textEncoder.encode(text).length <= MAX_UNCLEAR_LINE_BYTES) return text;
  const budget =
    MAX_UNCLEAR_LINE_BYTES - textEncoder.encode(UNCLEAR_LINE_ELLIPSIS).length;
  let kept = "";
  let size = 0;
  for (const char of text) {
    size += textEncoder.encode(char).length;
    if (size > budget) break;
    kept += char;
  }
  return `${kept}${UNCLEAR_LINE_ELLIPSIS}`;
}

export function sanitizeReport(raw) {
  const { interviewContract, unsupported: unsupportedContract } =
    reportContract(raw);
  // Absent stays absent. A stored null reads back as a malformed claim, so
  // writing one for a report that never had a contract would turn a legacy
  // report into an unsupported one on its next read.
  const contractField =
    raw?.interviewContract === undefined ? {} : { interviewContract };
  // Only what the report actually recorded. Defaulting this to "scored" put a
  // mode on every new report and made the header announce a distinction that no
  // longer exists; a report written before the split still says what it was.
  const mode = raw?.mode === undefined ? undefined : legacyReportMode(raw.mode);
  // Defaulted for the round arithmetic below, which has always assumed the
  // two-round shape, but reported only where the report recorded it. Naming a
  // loop on a report written before loops existed describes a session that
  // never ran, the same way defaulting the mode did.
  const interviewLoop = codingLoop(raw?.interviewLoop);
  const recordedLoop =
    raw?.interviewLoop === undefined ? undefined : interviewLoop;
  // Only where the report recorded one, for the reason the loop beside it is:
  // every report written before whiteboard mode existed was an editor
  // interview, and saying so on one is a label its own session never carried.
  const recordedMode =
    raw?.interviewMode === undefined
      ? undefined
      : interviewMode(raw.interviewMode);
  const roundSummary = reportRounds(raw, interviewLoop);
  const bounded = (value, max) => {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? clamp(number, 0, max) : 0;
  };
  const score = (value) => bounded(value, 100);
  // The chain checkpoint. The event list is a subsequence, so these are what
  // say how far the agent verified and how much it dropped on purpose; a report
  // from before they existed has none of them, and `null` reads as "this report
  // cannot tell you", which is the truth rather than a zero.
  //
  // `typeof value === "number"` rather than `Number.isFinite(Number(value))`,
  // because `Number(null)` is 0 and the agent sends null for a chain that never
  // advanced. That read an absent checkpoint as "verified through event 0, and
  // every event is listed above", which is a completeness claim about a report
  // that has no idea, and the exact thing the absent branch exists to refuse.
  const count = (value) =>
    typeof value === "number" && Number.isFinite(value)
      ? bounded(value, Number.MAX_SAFE_INTEGER)
      : null;
  const checkpoint = (raw) => ({
    integrityChainSeq: count(raw?.integrityChainSeq),
    integrityDropped: count(raw?.integrityDropped),
  });
  // A plan row's weakness has to equal an improvement verbatim, and the agent
  // compares the strings it validated, trimmed and nothing else. Matching the
  // display copies instead merged two improvements that differ only by a
  // character boundedText strips, and dropped the second one's row.
  // Trimmed as `str::trim` trims, which is the Unicode White_Space property
  // `char::is_whitespace` reads: JavaScript's trim keeps U+0085 and strips
  // U+FEFF, so it parted keys the agent had matched and merged ones it had not.
  // Cut at the agent's own bound, which no key it accepted runs past.
  const matchKey = (value) =>
    typeof value === "string"
      ? codePoints(value.replace(RUST_TRIM, ""), IMPROVEMENT_PLAN_TEXT_MAX)
      : "";
  const improvementsOf = (section) =>
    Array.isArray(section?.improvements)
      ? section.improvements.slice(0, 4).map((item) => {
          const text = boundedText(item, IMPROVEMENT_PLAN_TEXT_MAX);
          return { key: matchKey(item), text, shownKey: matchKey(text) };
        })
      : [];
  const codingImprovements = improvementsOf(raw?.codingFeedback);
  const communicationImprovements = improvementsOf(raw?.communicationFeedback);
  const improvements = [...codingImprovements, ...communicationImprovements];
  // validate_feedback in src/agent/report.rs accepts 400 code points for both.
  const feedback = (section, improvements) => ({
    strengths: stringList(section?.strengths, IMPROVEMENT_PLAN_TEXT_MAX),
    improvements: improvements.map(({ text }) => text),
  });
  const codingFeedback = feedback(raw?.codingFeedback, codingImprovements);
  const communicationFeedback = feedback(
    raw?.communicationFeedback,
    communicationImprovements,
  );
  // One predicate for the improvements a plan must cover and the ones a row
  // may name: a row naming one outside that set made the two sets differ and
  // dropped the whole plan.
  const planned = (improvement) =>
    Boolean(improvement?.key && improvement.text.trim());
  const weaknesses = new Set(
    improvements
      .filter((improvement) => planned(improvement))
      .map(({ key }) => key),
  );
  // The copy this returns is the one the page saves, and replay and progress
  // sanitize it again, matching the text shown. Where that text would name
  // another improvement than the agent's did, the row keeps the position of
  // its own: a number, because the saved report has a byte bound and a second
  // copy of the matched text spent it twice. The agent's rows have exact keys
  // (validate_improvement_plan), so only a saved copy carries one, and that
  // copy is the user's own record. An edited one can point a row elsewhere, so
  // the position stands only where its improvement shows the row's text.
  // An index past the list shows "", as matchKey reads a missing text.
  const shows = (index, key) => (improvements[index]?.shownKey ?? "") === key;
  const shownIndex = (weakness) => {
    const key = matchKey(weakness);
    return improvements.findIndex(({ shownKey }) => shownKey === key);
  };
  const improvementIndex = (item) => {
    const weakness = matchKey(item?.weakness);
    return Number.isSafeInteger(item?.weaknessIndex) &&
      shows(item.weaknessIndex, weakness)
      ? item.weaknessIndex
      : improvements.findIndex(({ key }) => key === weakness);
  };
  const phases = new Set(frameworkPhases);
  const plannedIndices = new Set();
  const plannedWeaknesses = new Set();
  const impactRank = { high: 3, medium: 2, low: 1 };
  const candidatePlan = (
    Array.isArray(raw?.improvementPlan) ? raw.improvementPlan : []
  )
    .slice(0, 16)
    .map((item) => {
      const phase = typeof item?.phase === "string" ? item.phase : "";
      const index = improvementIndex(item);
      // Trimmed as matchKey trims, so the saved text names the same
      // improvement when replay sanitizes it again.
      const weakness =
        typeof item?.weakness === "string"
          ? boundedText(item.weakness, IMPROVEMENT_PLAN_TEXT_MAX).replace(
              RUST_TRIM,
              "",
            )
          : "";
      const impact = typeof item?.impact === "string" ? item.impact : "";
      const drill =
        typeof item?.drill === "string"
          ? boundedText(item.drill, IMPROVEMENT_PLAN_TEXT_MAX).trim()
          : "";
      const successCriterion =
        typeof item?.successCriterion === "string"
          ? boundedText(item.successCriterion, IMPROVEMENT_PLAN_TEXT_MAX).trim()
          : "";
      const frequency = Math.trunc(Number(item?.frequency));
      const durationMin = Math.trunc(Number(item?.durationMin));
      const selfReview = Array.isArray(item?.selfReview)
        ? item.selfReview
            .slice(0, 4)
            .map((check) => boundedText(check, 240).trim())
            .filter(Boolean)
        : [];
      if (
        !phases.has(phase) ||
        !planned(improvements[index]) ||
        plannedIndices.has(index) ||
        !impactRank[impact] ||
        !Number.isFinite(frequency) ||
        frequency < 1 ||
        !Number.isFinite(durationMin) ||
        durationMin < 1 ||
        !weakness ||
        !drill ||
        !successCriterion ||
        selfReview.length === 0
      )
        return null;
      plannedIndices.add(index);
      plannedWeaknesses.add(improvements[index].key);
      return {
        phase,
        weakness,
        ...(shownIndex(weakness) !== index && { weaknessIndex: index }),
        impact,
        frequency: clamp(frequency, 1, 99),
        drill,
        durationMin: clamp(durationMin, 1, 30),
        successCriterion,
        selfReview,
      };
    })
    .filter(Boolean)
    .sort(
      (left, right) =>
        impactRank[right.impact] - impactRank[left.impact] ||
        right.frequency - left.frequency,
    )
    .slice(0, 8);
  const improvementPlan =
    plannedWeaknesses.size === weaknesses.size &&
    [...weaknesses].every((weakness) => plannedWeaknesses.has(weakness))
      ? candidatePlan
      : [];
  const assessmentPhases = [...phases];
  const candidateAssessment = raw?.frameworkAssessment;
  const assessmentRows = Array.isArray(candidateAssessment?.phases)
    ? candidateAssessment.phases
    : [];
  const seenAssessmentPhases = new Set();
  const normalizedAssessment = new Map();
  const assessmentVersion = candidateAssessment?.rubricVersion;
  let assessmentValid =
    Number.isSafeInteger(assessmentVersion) &&
    assessmentVersion >= 1 &&
    assessmentRows.length === assessmentPhases.length &&
    (!interviewContract ||
      assessmentVersion === interviewContract.rubricVersion);
  for (const item of assessmentRows) {
    const phase = typeof item?.phase === "string" ? item.phase : "";
    const score = item?.score;
    const scoreValid =
      score === null ||
      (typeof score === "number" &&
        Number.isInteger(score) &&
        score >= 0 &&
        score <= 100);
    if (
      !phases.has(phase) ||
      seenAssessmentPhases.has(phase) ||
      !scoreValid ||
      !Array.isArray(item?.weaknessTags)
    ) {
      assessmentValid = false;
      continue;
    }
    seenAssessmentPhases.add(phase);
    const allowedTags = new Set(
      improvementPlan
        .filter((entry) => entry.phase === phase)
        .map((entry) => entry.weakness),
    );
    const weaknessTags = [
      ...new Set(
        item.weaknessTags
          .filter((tag) => typeof tag === "string")
          .map((tag) => boundedText(tag, 400).trim())
          .filter((tag) => tag && allowedTags.has(tag)),
      ),
    ].slice(0, 4);
    normalizedAssessment.set(phase, { phase, score, weaknessTags });
  }
  const frameworkAssessment =
    assessmentValid && seenAssessmentPhases.size === assessmentPhases.length
      ? {
          rubricVersion: assessmentVersion,
          phases: assessmentPhases.map((phase) =>
            normalizedAssessment.get(phase),
          ),
        }
      : null;
  const frameworkEvidence = reportEvidence(raw);
  const debrief = reportDebrief(raw);
  const topics = reportTopics(raw);
  const practiceLevel = reportPracticeLevel(raw);
  const interviewerVoice = reportInterviewerStyle(raw?.interviewerVoice);
  const interviewerAccent = reportInterviewerStyle(raw?.interviewerAccent);

  // A report with nothing in it must survive normalization as a report with
  // nothing in it. Falling through to the fields below would score the missing
  // numbers as 0 and coerce the missing decision to NO_HIRE, which is how a
  // candidate who never spoke got a rejection in the first place; doing it
  // again on the way out of storage would just move the fabrication later.
  if (raw?.incomplete || unsupportedContract) {
    return {
      ...contractField,
      mode,
      interviewLoop: recordedLoop,
      interviewMode: recordedMode,
      ...(raw?.codeExecution === false ? { codeExecution: false } : {}),
      rounds: roundSummary,
      endReason: endReason(raw?.endReason),
      incomplete: true,
      summary: unsupportedContract
        ? "This report uses an unsupported or malformed interview contract and cannot be scored by this version of CodeTrial."
        : typeof raw?.summary === "string"
          ? boundedText(raw.summary, MAX_SUMMARY_TEXT)
          : "",
      integrityEvents: integrityEvents(raw?.integrityEvents),
      ...checkpoint(raw),
      hintsUsed: bounded(raw?.hintsUsed, 99),
      debrief,
      topics,
      practiceLevel,
      interviewerVoice,
      interviewerAccent,
      improvementPlan: [],
      frameworkAssessment: null,
      frameworkEvidence,
    };
  }
  return {
    ...contractField,
    mode,
    interviewLoop: recordedLoop,
    interviewMode: recordedMode,
    ...(raw?.codeExecution === false ? { codeExecution: false } : {}),
    rounds: roundSummary,
    endReason: endReason(raw?.endReason),
    codingScore: score(raw?.codingScore),
    communicationScore:
      raw?.communicationScore === null ? null : score(raw?.communicationScore),
    decision: raw?.decision === "HIRE" ? "HIRE" : "NO_HIRE",
    summary:
      typeof raw?.summary === "string"
        ? boundedText(raw.summary, MAX_SUMMARY_TEXT)
        : "",
    codingFeedback,
    communicationFeedback,
    improvementPlan,
    frameworkAssessment,
    frameworkEvidence,
    integrityEvents: integrityEvents(raw?.integrityEvents),
    ...checkpoint(raw),
    // Bounded like the scores: `JSON.parse` turns 1e999 into Infinity, which
    // would otherwise render as "Infinity hints used" and land in history.
    hintsUsed: bounded(raw?.hintsUsed, 99),
    debrief,
    topics,
    practiceLevel,
    interviewerVoice,
    interviewerAccent,
  };
}

/// The evidence cap in src/agent.rs plus the two heartbeats that
/// `report_with_integrity_events` merges in beside it. Slicing at the evidence
/// cap alone would drop the closing device-state sample, which is the half of
/// the pair that says how the interview ended.
///
/// Exported so `tests/agent.rs` can hold it against `MAX_INTEGRITY_EVENTS`, the
/// way `INTEGRITY_DETAIL_MAX` is already held against `MAX_INTEGRITY_TEXT`. A
/// cap raised on one side and not the other truncates the report in silence.
export const MAX_INTEGRITY_ROWS = 27;

function integrityEvents(events) {
  if (!Array.isArray(events)) return [];
  return events.slice(0, MAX_INTEGRITY_ROWS).map((event) => ({
    type: typeof event?.type === "string" ? boundedText(event.type, 40) : "",
    at: typeof event?.at === "string" ? boundedText(event.at, 40) : "",
    severity: ["info", "warning", "high", "critical"].includes(event?.severity)
      ? event.severity
      : "info",
    source:
      typeof event?.source === "string" ? boundedText(event.source, 20) : "",
    durationMs: clamp(
      Math.trunc(Number(event?.durationMs) || 0),
      0,
      86_400_000,
    ),
    seq: clamp(Math.trunc(Number(event?.seq) || 0), 0, Number.MAX_SAFE_INTEGER),
    prevHash:
      typeof event?.prevHash === "string"
        ? boundedText(event.prevHash, 64)
        : "",
    hash: typeof event?.hash === "string" ? boundedText(event.hash, 64) : "",
    detail:
      typeof event?.detail === "string" ? boundedText(event.detail, 80) : null,
    sourceEventIds: stringList(event?.sourceEventIds)
      .filter((value) => /^\d+$/.test(value))
      .map((value) => boundedText(value, 12)),
  }));
}

// Counts alone do not bound the payload: `/api/reports` rejects an oversized
// body with a 413 the candidate can do nothing about, so long grader text or an
// event flood would silently cost someone their history.
const MAX_REPORT_TEXT = 300;
/// The summary is the one field written to be read as prose, and the agent
/// validates it at 1200 characters, so anything shorter here is the renderer
/// quietly editing the grader: real summaries run 400 to 450 characters and
/// were arriving cut mid-sentence at 300. The same bound covers the note a
/// failed report carries, which is the interview's only diagnosis and is
/// framed by a further 212 characters of explanation before it gets here.
const MAX_SUMMARY_TEXT = 1200;

// Code points, not UTF-16 units, because `detail` now carries whatever the
// candidate named their camera. `slice` cut an 80-code-point label down to 44
// and left a lone surrogate on the end, which renders as a replacement glyph in
// the evidence a reviewer reads. Matches the bound `integrityDetail` enforces.
/// The last boundary before render, which is why the strip happens here and not
/// only in `integrityDetail`.
///
/// That one runs in the producer and `hidden_or_reordering` runs in the agent,
/// and one path crosses neither: `save_report_handler` in
/// src/web/interviews.rs stores a POSTed report body verbatim, and
/// web/replay.js reads it back through `sanitizeReport` into `reportMarkup`. A
/// client posting its own report could otherwise put a right-to-left override
/// straight into the rendered evidence, because `escapeHtml` handles markup and
/// nothing handles reordering. On the agent-delivered path this is a no-op.
///
/// Every rendered free-text field in `sanitizeReport` comes through here.
function boundedText(value, max = MAX_REPORT_TEXT) {
  return codePoints(
    String(value)
      .replace(CONTROL_SEPARATOR, " ")
      .replace(INTEGRITY_DETAIL_STRIPPED, ""),
    max,
  );
}

function stringList(value, max = MAX_REPORT_TEXT) {
  return Array.isArray(value)
    ? value.slice(0, 4).map((item) => boundedText(item, max))
    : [];
}

/// When the interview starts reading as nearly over, both to the candidate and
/// to the interviewer.
export const TIME_WARNING_S = 300;

/// How much time is left, and what crossing that number means.
///
/// Split from the tick that paints it because the decision here is about a
/// clock that jumps: a throttled or suspended tab skips whole minutes. That is
/// why `urgent` is a threshold and not an equality: `remaining ===
/// TIME_WARNING_S` never fires when the value goes from 400 to 240 in one tick.
///
/// This used to also report the crossing, which needed the caller's previous
/// value. A crossing is one tick wide, and this tick is missable -- a throttled
/// tab skips it -- so the caller latches the threshold
/// instead and everything here derives from `endsAt`. `now` is a parameter so
/// this is assertable without waiting out an interview.
export function countdown(endsAt, now) {
  const remaining = Math.max(0, Math.round((endsAt - now) / 1000));
  return {
    remaining,
    urgent: remaining <= TIME_WARNING_S,
    expired: remaining === 0,
  };
}

/// The browser never scores anybody; this decides which honest incomplete
/// summary describes the provider state and locally observed activity.
///
/// A session that reached a real interviewer is graded by that interviewer or
/// not at all. Asking whether the socket is open right now is the wrong
/// question, and was asked here for one round: a dropped connection nulls the
/// room, which routed a candidate who had passed their tests straight into a
/// local scorer and rendered a green HIRE badge for a network failure, saved
/// it to localStorage and POSTed it to `/api/reports`. Whether an interviewer
/// was ever present is a different fact from whether the connection survived,
/// and only the first one decides this.
export function sessionReport({
  joinedRoom,
  interviewStarted = true,
  passed,
  total,
  candidateTurns,
  reportUnreadable = false,
}) {
  // Ahead of `joinedRoom`, which this case also satisfies while contradicting
  // it: the interviewer did return a report, and only this page's failure to
  // show it stands between the candidate and their evaluation. Told as "the
  // interviewer never returned a report", the one sentence the candidate can
  // quote when asking for the session to be looked at names the wrong side.
  if (reportUnreadable) {
    return {
      incomplete: true,
      summary:
        "The interviewer returned a report and this page could not display it. What follows is only what this page recorded, so the interviewer's scores and verdict are not part of it.",
      hintsUsed: 0,
    };
  }

  // An interview that ended before its clock started never asked for a
  // report, so its absence is not the interviewer's to answer for.
  if (joinedRoom && !interviewStarted) {
    return {
      incomplete: true,
      summary:
        "This interview did not produce an evaluation: it ended before the interviewer was ready to start. Nothing you did was assessed, and no result was recorded.",
      hintsUsed: 0,
    };
  }

  if (joinedRoom) {
    return {
      incomplete: true,
      summary:
        "This interview did not produce an evaluation: the interviewer never returned a report. Nothing you did was assessed, and no result was recorded.",
      hintsUsed: 0,
    };
  }

  return {
    incomplete: true,
    summary:
      total || candidateTurns
        ? `Offline mode recorded local activity${total ? ` and ${passed}/${total} browser test cases passed` : ""}. No live interviewer assessed it, so no personalized scores, verdict, or feedback were created.`
        : "No interviewer joined and this session produced no evaluation. Nothing you did was assessed, and no result was recorded.",
    hintsUsed: 0,
  };
}

/// Where each sentence begins. A terminator only ends a sentence when
/// whitespace follows it, so "3.14" and "e.g." stay in one piece. Written as a
/// scan rather than a regex because the regex that expresses this needs
/// lookbehind, which is exactly the kind of thing Safari has been late to.
function sentenceStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length - 1; i += 1) {
    if (!".!?".includes(text[i])) continue;
    // "?!" and "..." are one boundary, not two or three.
    let end = i;
    while (end + 1 < text.length && ".!?".includes(text[end + 1])) end += 1;
    if (/\s/.test(text[end + 1] ?? " ")) starts.push(end + 1);
    i = end;
  }
  return starts;
}

/// Whether an interviewer line carries a platform stage direction: the
/// `[SYSTEM EVENT]` label, or the `TIMER: about N minutes remain` sentence that
/// ends every event (`timer_line` in `src/agent.rs`), in any capitalization.
/// The live prompt forbids reading either aloud, and a line that does is kept
/// off the live captions and transcript panel. A case named `TIMER:` in code,
/// or "about 12 minutes remain" said when asked the time, is not one.
export function isStageDirectionLeak(text) {
  return (
    /\[\s*system[\s_-]+event\s*\]/i.test(text) ||
    /\btimer:\s*about\s+(?:\d+|[a-z]+(?:[\s-][a-z]+)?)\s+minutes?\s+remain/i.test(
      text,
    )
  );
}

/// What the transcript panel shows in place of such a line. It claims nothing
/// about whether the line was heard: its audio may have been cut.
export const STAGE_DIRECTION_HIDDEN = "(A platform note is hidden here.)";

/// The caption bar holds one line, so a long turn has to be trimmed. Trimming
/// to the last N characters is what made it unreadable: the window slid by a
/// character on every transcript fragment, so the start of the sentence being
/// read walked off the left edge while it was being read. Measured against the
/// audio the caption was within 50ms, so the complaint was never about sync.
///
/// Sentences instead. The window holds the most recent whole sentences that
/// fit, so it stays still while a sentence is being spoken and jumps once when
/// the next one starts. A single sentence longer than the budget falls back to
/// a character tail, because an empty caption bar is worse than one that opens
/// mid-word. The ellipsis comes out of the budget rather than being added on
/// top of it: this is the one line the bar has.
export function captionWindow(text, maxChars) {
  if (text.length <= maxChars) return text;
  // Ascending, so the first start that fits is also the one keeping the most
  // sentences.
  for (const start of sentenceStarts(text)) {
    const rest = text.slice(start).trim();
    // A terminator at the very end of the text opens a sentence that has no
    // words in it yet, and every later start is emptier still. Returning that
    // one blanked the bar the moment a long sentence finished, which is exactly
    // when there is most to read.
    if (!rest) break;
    if (rest.length <= maxChars) return rest;
  }
  // Below four characters the ellipsis cannot fit beside anything, so it is
  // dropped rather than pushing the line over the budget it was given. Zero is
  // its own case because `slice(-0)` is `slice(0)`, which returns everything.
  if (maxChars < 4) return maxChars > 0 ? text.slice(-maxChars) : "";
  return `...${text.slice(-(maxChars - 3))}`;
}

// Seconds read fine up to two minutes; past that the count is noise.
function reconnectWaitText(seconds) {
  if (seconds < 120) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  return `${Math.ceil(seconds / 60)} minutes`;
}

// The agent's machine reasons. Anything else keeps the generic notice, so no
// provider text reaches the candidate.
const RECONNECT_CAUSES = {
  quota: "is rate limited",
  retrying: "could not be reached",
};

export function interviewerReconnectMessage(message, { strict = false } = {}) {
  if (message.startup === "failed") {
    const causes = {
      delivery:
        "The interviewer answered, but the startup confirmation could not be delivered. Check the interview connection before starting again.",
      quota:
        "Gemini reported a quota or rate limit. Check the project's limits before starting again.",
      billing:
        "Gemini reported a billing or credit problem. Check the project's billing before starting again.",
      credentials:
        "Gemini rejected the API credentials. Check the configured key before starting again.",
      refused:
        "Gemini refused this Live request. Check the project's access before starting again.",
    };
    const cause = Object.hasOwn(causes, message.reason)
      ? causes[message.reason]
      : "The interviewer did not become ready, and no cause was reported. Try starting again later.";
    const next = strict
      ? "Return to the lobby or retry media preflight."
      : "You can still work the problem offline.";
    return `${cause} The interview timer has not started. ${next}`;
  }
  if (!Object.hasOwn(RECONNECT_CAUSES, message.reason)) {
    return providerUiState("interviewer_reconnecting").message;
  }
  const cause = RECONNECT_CAUSES[message.reason];
  const wait = message.waitSeconds;
  const estimate =
    Number.isSafeInteger(wait) && wait > 0
      ? ` Retrying in about ${reconnectWaitText(wait)}.`
      : "";
  return `The interviewer ${cause} and cannot hear you right now.${estimate} Keep working; nothing is lost.`;
}

/// Installed before joining: a fast agent may publish readiness before the
/// caller finishes publishing media or starts recording. Replacement notices
/// never settle this one-shot gate, and a missing notice has a finite wait,
/// counted from `arm()` once the room is joined: the agent's own startup
/// budget starts there too, so consent and the token request do not eat it.
export function createInterviewerReadiness({
  timeoutMs = 180_000,
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let finish;
  let settled = false;
  const wait = new Promise((resolve) => {
    finish = resolve;
  });
  let timer;
  const receive = (message, flushed) => {
    if (
      settled ||
      message.type !== "interviewer_state" ||
      !["ready", "failed"].includes(message.startup)
    )
      return;
    settled = true;
    cancel(timer);
    finish(
      message.startup === "ready"
        ? {
            startup: "ready",
            startedAt:
              now() -
              (Number.isSafeInteger(message.elapsedMs) && message.elapsedMs >= 0
                ? message.elapsedMs
                : 0),
          }
        : {
            startup: "failed",
            reason: message.reason,
            ...(flushed ? { flushed } : {}),
          },
    );
  };
  const fail = () => receive({ type: "interviewer_state", startup: "failed" });
  return {
    wait,
    receive,
    fail,
    arm() {
      if (!settled && timer === undefined) timer = schedule(fail, timeoutMs);
    },
    get pending() {
      return !settled;
    },
  };
}

export function startupSyncPayload() {
  return { type: "startup_sync" };
}

export function providerUiState(kind, detail = "", timeoutReason) {
  const detailText = String(detail).toLowerCase();
  const reason = /429|rate limit|too many|busy|capacity/.test(detailText)
    ? "The live interview service is busy or rate limited."
    : /quota|connection minutes/.test(detailText)
      ? "The live interview provider has no available session capacity."
      : /microphone|publish/.test(detailText)
        ? "The microphone could not be connected to the live interview."
        : "The live interview provider could not be reached.";
  const states = {
    connecting: {
      label: "Connecting",
      message: "Connecting to the live interviewer.",
      personalized: false,
      retry: false,
    },
    live: {
      label: "Live",
      message: "The live interviewer is connected.",
      personalized: true,
      retry: false,
    },
    reconnecting: {
      label: "Reconnecting",
      message:
        "Reconnecting to the interviewer. Keep working; your code is safe.",
      personalized: true,
      retry: false,
    },
    // A different outage from the one above, and the one the candidate can act
    // on: the room is fine and the interviewer is still in it, but its own
    // session dropped and it cannot hear anything said until it is back.
    interviewer_reconnecting: {
      label: "Reconnecting",
      message:
        "The interviewer is reconnecting and cannot hear you for a moment. Keep working; nothing is lost.",
      personalized: true,
      retry: false,
    },
    degraded: {
      label: "Offline",
      message: `${timeoutReason ?? reason} You can still work the problem, but it will not create a personalized evaluation.`,
      personalized: false,
      retry: true,
    },
    report_generating: {
      label: "Preparing report",
      message:
        "Preparing your personalized report. A slow grader can take a couple of minutes.",
      personalized: true,
      retry: false,
    },
    report_unreadable: {
      label: "Report unavailable",
      message:
        "The interviewer sent a report, but this page could not display it, and reloading will not bring it back. The offline summary shows what this page recorded, and leaving the room is safe.",
      personalized: false,
      retry: false,
    },
    // The offline summary is the other half of `report_unreadable`, so where
    // that is what failed there is nothing left to offer but the door.
    report_undrawable: {
      label: "Report unavailable",
      message:
        "This page could not display the report or the offline summary of what it recorded. Nothing further is coming, and leaving the room is safe.",
      personalized: false,
      retry: false,
    },
    incomplete_report: {
      label: "Incomplete report",
      message:
        "The provider could not produce a valid personalized evaluation. No scores or verdict were created.",
      personalized: false,
      retry: true,
    },
    retry_ready: {
      label: "Retry available",
      message:
        "The report is still unavailable. Leave safely, then retry the interview when the provider recovers.",
      personalized: false,
      retry: true,
    },
  };
  return states[kind] || states.degraded;
}

/// The candidate's own words in one transcript event, or nothing.
///
/// Two questions, and both have to be answered before a window may say a turn
/// closed it. Whose line it is: `consumeTranscript` in `web/interview.js` writes
/// `"you"` for the local participant and `"interviewer"` for the agent, and
/// `web/replay.js` reads a missing speaker as the candidate, so anything that is
/// not the interviewer is the candidate. And whether there is a line at all: a
/// payload with no text, a non-string text, or whitespace is not a turn, and
/// counting it as one would take the "no transcript in this window" note off a
/// window that has none. Our own producer cannot emit that shape, which is
/// exactly why nothing downstream would notice if some later one did.
function candidateTurnText(event) {
  if ((event.payload?.speaker || "candidate") === "interviewer") return "";
  const text = event.payload?.text;
  return typeof text === "string" ? text.trim() : "";
}

/// How long a window lasted, or nothing when the clock will not say.
///
/// `at` is the candidate's own browser clock and it can jump: a `thinking`
/// stamped before the `listening` it closes is not a negative duration, it is a
/// clock that moved. Null rather than a number, because a reader can be told
/// "not measurable" and cannot be told what a negative second means.
function windowSpan(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const duration = end - start;
  return duration >= 0 ? duration : null;
}

/// The gap between Jim finishing a question and Jim starting on the answer.
///
/// Screen evidence and gaze evidence are both designed around by the shipped
/// interview assistants; what none of them removes is time, because each still
/// needs the question to finish, a turn to close, a model round trip, and the
/// candidate to read. That lands in this window, so this is what the replay page
/// renders.
///
/// What it can show is bounded by the interviewer, and the bound is the first
/// thing to know about the number. `timing_decision` in `src/agent.rs` nudges a
/// candidate who has been silent for `SILENCE_THRESHOLD_S`, and the nudge makes
/// Jim speak, which closes the window. Neither talking nor typing counts as
/// silence, so a window runs long only while the candidate is working, and a
/// candidate who is silently reading is interrupted at twenty-five seconds and
/// gets a run of short windows instead of one long one. A long window therefore
/// means the candidate was busy, which is the innocent reading; the shape that
/// is not innocent is several windows in a row holding no transcript at all.
///
/// It is a duration and not a finding, and two things make it softer than it
/// looks. `at` is the candidate's own browser clock, which
/// `src/recording/replay.rs` documents as never trusted for ordering. And
/// `web/interview.js` falls back to `listening` when the agent publishes no
/// `lk.agent.state`, so some `listening` rows mean "attribute absent" rather
/// than "Jim stopped". Both belong beside any number this produces.
///
/// Ordering is the array's, which is `seq` order from the server. `at` is read
/// for the duration and for nothing else, which is the same rule
/// `src/recording/replay.rs` applies to its own rows.
///
/// A window opens on a `listening` row whose previous `avatar` row was
/// `speaking`, and closes on the next `speaking` or `thinking`. Both halves of
/// that are about what the server actually publishes rather than about what the
/// state names suggest.
///
/// `src/livekit.rs` writes `thinking` only when a reply it owes has gone four
/// seconds without starting, timed from the candidate's latest transcript
/// fragment, or when a reply that started has produced nothing for four seconds
/// after its audio ran out. A real interview therefore records mostly
/// `listening, speaking, listening, speaking, ...`, and a window that closed
/// only on `thinking` would miss nearly every question: one row per interview
/// reading "duration not recorded", however many were asked. `thinking` closes
/// a window too, which cuts a slow reply's wait off the end of that one window.
/// Only the first case can: the second follows a `speaking` row, when no window
/// is open. So on a slow provider a candidate who pauses four seconds
/// mid-answer closes the window there, short of the answer's end; the page says
/// so beside the number.
///
/// Closing on `speaking` puts CodeTrial's own model round trip inside the
/// number, because the interviewer starts speaking after it rather than after
/// the candidate stops. `src/livekit.rs` already measures that round trip on the
/// server's own clock and logs it; joining the two is a server change and is
/// written up as a candidate improvement, not done here.
///
/// Opening on the previous row rather than on a latch is what keeps three
/// non-questions from opening a window. The first `avatar` row of almost every
/// interview is a `listening` written on first sight of the agent participant,
/// before a question exists. A `listening` that follows a `thinking` is the
/// interviewer having thought and said nothing, or the candidate speaking again
/// before a late reply started, which `on_input_transcript` in
/// `src/livekit/session.rs` publishes. Neither is a question. And a
/// `listening` with no
/// earlier row at all is a replay that starts mid-interview. A latch would admit
/// the second of those, because "has spoken at some point" stays true.
///
/// What it does not exclude is an interviewer that stopped speaking for a
/// reason other than finishing a question, and the commonest one is the
/// interviewer itself. A silence nudge, a proactive review, a reaction to a
/// test run, the time warning, the round transition and the wrap-up all end in
/// a `speaking` row followed by a `listening` row, and none of them is a
/// question. The candidate interrupting, the agent dropping out and coming
/// back, and a Gemini socket restart write the same pair. There is no row that tells
/// those from a question ending, so the page says so beside the number rather
/// than guessing.
///
/// The pause is the exception, because there is a row: a `lifecycle` `paused`,
/// which the interview page wrote while it still had a Pause button, so that a
/// break was visible rather than passing as thinking time. Nothing writes it
/// now, but a saved recording keeps its rows, so it is still read here.
/// A window overlapping one carries `paused`, and the page says so on that
/// window rather than only in the paragraph above the list. Marked rather than
/// hidden or subtracted: how long the break was is in the rows, and a duration
/// this function silently shortened would be a number nothing on the page
/// explains.
///
/// Six shapes, because `recordAvatarState` writes only on a change and an
/// interview can stop anywhere:
///
/// - A `listening` with no later close is a window that never closed. It is
///   returned with a null duration rather than dropped, because an interview
///   that ended mid-answer is still a window a reviewer may want to open.
/// - A closed window holding no candidate turn returns a null turn rather than
///   being dropped. The interviewer asking twice with nothing said in between is
///   exactly the shape worth seeing, and it is two windows rather than one:
///   the re-prompt closes the first and opens the second, so the unanswered ask
///   is visible on its own instead of being folded into the answered one.
/// - A `listening` the interviewer was not speaking before starts no window.
/// - A close whose `at` precedes its `listening` returns a null duration rather
///   than a negative one.
/// - A window the interview was paused during carries `paused`, whichever of
///   the two rows arrived first.
/// - Nothing after a `lifecycle` `ended` row is read, because the interview is
///   over and the goodbye is not a question.
export function responseWindows(events) {
  const windows = [];
  const windowsById = new Map();
  let open = null;
  /// The previous `avatar` state, which is what decides whether a `listening`
  /// row is the end of a question or something else. `null` until the first one,
  /// so a replay that opens on a `listening` starts no window.
  let previous = null;
  /// Whether the interview is paused, or held for thinking time, right now,
  /// from the `lifecycle` rows. Carried across the whole scan rather than read
  /// per window, because the `paused` row and the `listening` row a pause
  /// causes are written by two different sides and either can land first.
  let paused = false;
  let thinking = false;
  for (const [index, event] of replayRows(events).entries()) {
    if (event?.kind === "lifecycle") {
      const state = event.payload?.state;
      if (state === "paused" || state === "resumed")
        paused = state === "paused";
      if (state === "thinking_started" || state === "thinking_ended")
        thinking = state === "thinking_started";
      // A window already open when the break started keeps the mark, which is
      // the ordinary case: the candidate pauses during their own turn and no
      // `avatar` row is written at all.
      if ((paused || thinking) && open) open.paused = true;
      // The interview is over. `send_wrap_up_and_wait` in `src/livekit.rs` ends
      // by setting `listening` again, and the browser keeps recording past
      // `ended` to write `rounds_final`, so without this every timed-out
      // interview finishes with a window opened by the goodbye and closed by
      // nothing. That row is not an interview that stopped mid-answer, which is
      // what an unclosed window otherwise means.
      if (state === "ended") break;
      continue;
    }
    if (event?.kind === "transcript") {
      const text = candidateTurnText(event);
      // The stream can finish after the next question opens. Its window index
      // is captured before that await; sequence position is not.
      //
      // A row without one is a recording made before the producer stamped them,
      // or one whose stream started before the first window opened. There is
      // exactly one shape those can be placed in without guessing: a single
      // window that is still open is the only window the turn could belong to.
      // Past that the answer is unknowable, and `matched` below is what stops
      // the page reading the silence as a claim.
      const responseWindow = event.payload?.responseWindow;
      const target = Number.isInteger(responseWindow)
        ? windowsById.get(responseWindow)
        : windows.length === 1 && open === windows[0]
          ? open
          : null;
      if (target && text) target.turn = { at: event.at, text };
      continue;
    }
    if (event?.kind !== "avatar") continue;
    const state = event.payload?.state;
    // Read before either branch and written after both, so "the previous row"
    // means the previous `avatar` row and not the previous row of any kind.
    const before = previous;
    previous = state;

    // Speech proves the interview is neither paused nor holding for thinking
    // time, bounding a lost `resumed` or `thinking_ended` row to the windows
    // before it. `watch_prompt` in `src/livekit/turn.rs` returns nothing while
    // the floor is held, and `handle_gemini_event` in `src/livekit/session.rs`
    // drops every audio event then, so there is no path from a paused or held
    // interview to a `speaking` row. Without this one dropped batch painted
    // every remaining window as paused, and that mark is the panel's only
    // affirmative claim.
    if (state === "speaking") {
      paused = false;
      thinking = false;
    }

    // Closed first. A `speaking` row both ends the window before it and, on the
    // next `listening`, opens the one after; taking them in the other order
    // would let one row close a window it had just opened.
    if ((state === "speaking" || state === "thinking") && open) {
      open.duration = windowSpan(open.at, event.at);
      open = null;
    }
    if (state === "listening" && !open && before === "speaking") {
      // `paused` is read here as well, for the other order: pausing mid-turn
      // made the server publish `listening`, so the window this opens is the
      // break itself.
      // `matched` is whether a turn could have been attributed to this window
      // at all, which is not the same question as whether one was. A window
      // whose opening row carries an index can be named by a transcript row, so
      // an empty one means nothing was said. A window with no index can only be
      // reached by the single-window fallback above, so an empty one means the
      // recording cannot say, and the page owes the reader that difference:
      // "nothing recorded" is a claim about the candidate and this is the one
      // place the panel could make a false one.
      const responseWindow = event.payload?.responseWindow;
      const matched = Number.isInteger(responseWindow);
      open = {
        index,
        at: event.at,
        duration: null,
        turn: null,
        paused: paused || thinking,
        matched,
      };
      windows.push(open);
      if (matched) windowsById.set(responseWindow, open);
    }
  }
  return windows;
}

/// What one response window says, as the pieces it is joined from.
///
/// Pure and given its words, so that a test can hand it a table of sentinels and
/// assert that nothing came out which the table did not put in. That is the only
/// form of "the panel does not accuse" that is actually observable: reading the
/// renderer's source for labels catches a literal and misses a helper, a
/// computed lookup, and a second table declared beside the first, all three of
/// which were written and shown to pass a source-reading version of this check.
///
/// The clock is not here. It is the caller's, because formatting a wall-clock
/// time is `toLocaleTimeString` and that is the browser's job, not this one's.
export function responseWindowLabel(span, words) {
  const parts = [
    words.label,
    span.duration === null
      ? words.unmeasured
      : `${(span.duration / 1000).toFixed(1)}${words.seconds}`,
  ];
  if (span.paused) parts.push(words.paused);
  if (!span.turn) parts.push(span.matched ? words.noTurn : words.unmatchedTurn);
  return parts;
}

/// Whatever arrived where a list of events was expected, as a list of events.
///
/// The server sends an array and the page reads `body.events || []` off a parsed
/// JSON body, which is one bad deploy or one proxy away from a string or an
/// object. `.entries()` on either throws, and a throw here paints a blank panel
/// where the page had a sentence ready to explain itself. An empty replay is the
/// honest answer to a body that is not one.
export function replayRows(events) {
  return Array.isArray(events) ? events : [];
}

/// The replay page's timeline, assembled without a DOM.
///
/// Two lists and the order they interleave in, which is every decision the page
/// makes about the timeline and none of the drawing. Here rather than in
/// `web/replay.js` for the reason `web/devices.js` and `web/face-check.js` are
/// here: that file reads `document.querySelector` at module scope, so importing
/// it costs a stub document and a module hook, and a helper that needs neither
/// belongs where neither is needed.
///
/// The windows are their own list and do not join `moments`. `data-moment`
/// indexes that array and the page rebuilds the code and the test result by
/// scanning its prefix, so a third kind mixed in would shift every index and
/// then be scanned over as neither an editor nor a test snapshot.
export function replayTimeline(events) {
  const rows = replayRows(events);
  const moments = [];
  const windows = responseWindows(rows);
  // Keyed by the position of the `avatar` row that opened each window, which is
  // the only ordering `responseWindows` trusts. One window per position, so no
  // two entries can collide.
  const opened = new Map(windows.map((span, index) => [span.index, index]));
  const timeline = [];
  for (const [index, event] of rows.entries()) {
    if (
      event?.kind === "editor" ||
      event?.kind === "tests" ||
      event?.kind === "board"
    ) {
      moments.push(event);
      timeline.push({ moment: moments.length - 1 });
      continue;
    }
    const opening = opened.get(index);
    if (opening !== undefined) timeline.push({ window: opening });
  }
  return { moments, windows, timeline };
}

export function thinkingPayload(thinking) {
  return { type: "thinking", thinking: Boolean(thinking) };
}

export function drawingActivityPayload() {
  return { type: "drawing_activity" };
}

export function yieldTurnPayload() {
  return { type: "yield_turn" };
}

export function drawingTurnPayload() {
  return { type: "yield_turn", surface: "example" };
}

/// The agent attribute carrying Gemini's silence window, in milliseconds;
/// `TURN_WINDOW_ATTRIBUTE` in `src/livekit/session.rs` publishes it.
export const TURN_WINDOW_ATTRIBUTE = "codetrial.silence_ms";

/// A microphone peak at or above this is the candidate speaking. Well above
/// `MIC_SILENT_PEAK`, which only proves a live device, so room noise does not
/// hold the ring at empty.
export const TURN_SPEECH_PEAK = 0.06;

/// How long a full ring stays up waiting for Jim before it is taken down. Jim
/// usually starts within a second of the window; after this the ring is only
/// claiming a turn change nobody is making.
export const TURN_RING_LINGER_MS = 2000;

/// The window the agent published, or null when it published none. No
/// fallback: a ring drawn against a guessed window would count down to a
/// moment that is not coming.
export function turnWindowMs(attributes) {
  const value = Number(attributes?.[TURN_WINDOW_ATTRIBUTE]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/// Where the candidate is in the silence Gemini waits through before taking
/// the turn. `progress` runs from 0, still talking, to 1, Jim is due; null is
/// nothing to count down. `spokeAt` is the state to pass back next frame.
///
/// Measured from this page's microphone, not from Gemini's own detector, so it
/// is an estimate of the moment rather than the moment itself. Speech resets it
/// and anything that means Jim is not waiting on the candidate clears it.
export function turnCountdown(spokeAt, { peak, at, silenceMs, blocked }) {
  if (blocked || !silenceMs) return { spokeAt: null, progress: null };
  if (peak >= TURN_SPEECH_PEAK) return { spokeAt: at, progress: 0 };
  if (spokeAt === null) return { spokeAt: null, progress: null };
  const elapsed = at - spokeAt;
  if (elapsed > silenceMs + TURN_RING_LINGER_MS)
    return { spokeAt: null, progress: null };
  return { spokeAt, progress: Math.min(1, elapsed / silenceMs) };
}

/// Alt+Enter hands the turn over from anywhere on the page except a text
/// field that is not the code editor, where the key belongs to the field. The
/// editor is included on purpose: it is where the candidate is while they talk
/// through their code, and it binds nothing to Alt+Enter.
export function isYieldShortcut(event, editor) {
  if (
    !event.altKey ||
    event.key !== "Enter" ||
    event.repeat ||
    event.isComposing ||
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return false;
  const target = event.target;
  if (target === editor) return true;
  const tag = target?.tagName;
  return !(
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target?.isContentEditable
  );
}

export function retryReportPayload() {
  return { type: "retry_report" };
}

/// Tells the agent to stop writing the report: the candidate chose to leave
/// without one. The agent drops whatever it generated and publishes nothing.
export function skipReportPayload() {
  return { type: "skip_report" };
}

export const TASK_TOPICS = Object.freeze({
  connected: "task_connected",
  start: "task_start",
  end: "task_end",
  thinking: "task_thinking",
  error: "task_error",
  transcript: "task_transcript",
  action: "task_action",
  revision: "task_revision",
  run: "task_run",
  state: "task_state",
  review: "task_review",
});

/// The most UTF-8 bytes of code the server accepts in one revision; its
/// `codeBytes` in problem-bank/task-defaults.json; a Rust test holds this,
/// and `MAX_CODE_BYTES` in src/tasks/session.rs, to it.
export const TASK_MAX_CODE_BYTES = 32000;

export function taskCodeTooLarge(code) {
  // A UTF-16 unit is one to three UTF-8 bytes, so most buffers are decided by
  // their length alone and only the ones in between are encoded.
  if (code.length > TASK_MAX_CODE_BYTES) return true;
  if (code.length * 3 <= TASK_MAX_CODE_BYTES) return false;
  return textEncoder.encode(code).length > TASK_MAX_CODE_BYTES;
}

export function taskEditPayload(revisionId, code, language) {
  return { ...codeUpdatePayload(code, language), revisionId };
}

export function taskConnectedPayload() {
  return { version: 1 };
}
export function taskThinkingPayload(thinking) {
  return { version: 1, thinking };
}

export function taskActionPayload(
  requestId,
  action,
  revisionId = null,
  targetId = null,
) {
  return { version: 1, requestId, action, revisionId, targetId };
}

export function taskStartPayload() {
  return { version: 1 };
}

/// The page ending an attempt: `invalid` for a rule it watches
/// (`fullscreen`, `visibility`, `look_away`), `interrupted` for a failure that
/// stopped it watching (`camera`, `detector`, `reload`).
export function taskEndPayload(requestId, outcome, cause, durationMs) {
  return {
    version: 1,
    requestId,
    outcome,
    cause,
    durationMs: Math.max(0, Math.round(durationMs)),
  };
}

export function taskRevisionPayload(requestId, revisionId, code, trigger) {
  return { version: 1, requestId, revisionId, code, trigger };
}

export function taskRunPayload(
  requestId,
  runId,
  revisionId,
  passed,
  total,
  diagnostics,
) {
  return {
    version: 1,
    requestId,
    runId,
    revisionId,
    passed,
    total,
    diagnostics,
  };
}
