// The view layer, kept free of module-scope DOM lookups so `node --test` can
// exercise it with a stub document instead of a real browser. Markup builders
// return strings; the transcript view takes the document and panel it renders
// into. interview.js owns the wiring, this owns the output.

import {
  COMMUNICATION_SCORE_LABEL,
  FRAMEWORKS,
  escapeHtml,
  formatTime,
  frameworkChecklist,
  hintLabel,
  loopLabel,
  modeIsWhiteboard,
  modeLabel,
  orPlaceholder,
  PRINTED_OUTPUT_LIMIT,
  surfaceLabel,
  languageLabel,
  verdictLabel,
  workLabel,
  scoreText,
  isStageDirectionLeak,
  STAGE_DIRECTION_HIDDEN,
} from "./lib.js";
import { atScrollEnd, scrolledByCandidate } from "./scroll-follow.js";
import { mountCopyButton } from "./copy.js";

export const FINAL_CODE_NOT_SAVED = "(final code was not saved)";
export const FINAL_CODE_NOT_LOADED = "(final code could not be loaded)";
export const FINAL_CODE_DELETED = "(final code was deleted with the recording)";

/// The six coding steps as a whiteboard candidate was shown them, in REACTO
/// order, so index `i` here is index `i` of `FRAMEWORKS.coding.steps`.
const BOARD_STEPS = frameworkChecklist("coding", [], "whiteboard").steps;

const ROUND_BUDGETS_LABEL = "Round budgets";
const TOUCH_DRAG_PX = 4;
const WHEEL_LINE_PX = 16;

/// Whether a report is of a whiteboard interview.
///
/// The report's own field where it recorded one. A board handed in by the page
/// says so too, because the offline summary is built on that page before any
/// report exists to carry a mode.
function heldAtBoard(report, board) {
  return modeIsWhiteboard(report.interviewMode) || board !== undefined;
}

/// What a canonical phase is called on the candidate-facing surface.
///
/// Reports keep the REACTO vocabulary because grading, plans, and evidence use
/// it. A whiteboard shows different names for some coding steps, so reports and
/// the lobby map that canonical phase only when displaying it.
export function phaseName(phase, atBoard) {
  if (!atBoard) return phase;
  const index = FRAMEWORKS.coding.steps.findIndex(
    (step) => step.id === String(phase).toLowerCase(),
  );
  return index < 0 ? phase : BOARD_STEPS[index].label;
}

/// A follow-up nobody judged, from before they were judged or from a report
/// that never came, carries no label rather than one claiming either answer.
function followUpLabel(followUp) {
  if (followUp.raised === true) return "Raised";
  if (followUp.raised === false) return "Not reached";
  return "";
}

/// A board image this card may put in a `src`.
///
/// The images come from the page's own canvas rather than from anything a
/// server sent, and they are checked all the same: this shape is the only
/// thing that may go in one.
function boardImage(value) {
  return (
    typeof value === "string" &&
    /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(value)
  );
}

export function runnerStatusMarkup(status) {
  const text = {
    booting: "Starting the Python runtime...",
    compiling: "Compiling with Compiler Explorer...",
    running: "Running test cases...",
    done: "Run finished.",
  }[status];
  return text
    ? `<p class="muted small" data-runner-status="${escapeHtml(status)}">${escapeHtml(text)}</p>`
    : "";
}

export function finalRunnerStatus(summary, currentStatus) {
  return summary.setupError ? currentStatus : "done";
}

const COMPILER_LOCATION =
  /^([ \t]*(?:(?:In file included from |from )[ \t]*)?)(<source>:(\d+)(?::(\d+))?)(?=:)/;

/// Escaped compiler output with only editor-relative source locations made
/// operable. The runner supplies the output line and already-remapped editor
/// line for each verified location; this layer only checks those facts against
/// the escaped output and code snapshot that produced them.
export function compilerDiagnosticMarkup(text, context) {
  const diagnostic = String(text);
  if (
    !Number.isSafeInteger(context?.lineCount) ||
    context.lineCount < 1 ||
    !Array.isArray(context.locations)
  )
    return escapeHtml(diagnostic);
  const locations = new Map(
    context.locations
      .filter(
        ({ outputLine, editorLine }) =>
          Number.isSafeInteger(outputLine) &&
          outputLine >= 0 &&
          Number.isSafeInteger(editorLine) &&
          editorLine >= 1 &&
          editorLine <= context.lineCount,
      )
      .map(({ outputLine, editorLine }) => [outputLine, editorLine]),
  );
  return diagnostic
    .split("\n")
    .map((line, outputLine) => {
      const editorLine = locations.get(outputLine);
      const match = line.match(COMPILER_LOCATION);
      if (!editorLine || !match || Number(match[3]) !== editorLine)
        return escapeHtml(line);
      const label = `${match[2]}, go to editor line ${editorLine}`;
      return (
        escapeHtml(match[1]) +
        `<button type="button" class="diagnostic-location" data-diagnostic-line="${editorLine}" aria-label="${escapeHtml(label)}">${escapeHtml(match[2])}</button>` +
        escapeHtml(line.slice(match[0].length))
      );
    })
    .join("\n");
}

export function resultsMarkup(
  summary,
  status = null,
  hidePassed = false,
  diagnosticContext = null,
) {
  const statusMarkup = runnerStatusMarkup(status);
  if (summary.setupError) {
    return {
      label: "Test results",
      body: `${statusMarkup}<p class="critical small"><strong>Couldn't run your code</strong></p><pre>${compilerDiagnosticMarkup(summary.setupError, diagnosticContext)}</pre>${diagnosticContext === null ? "" : '<p class="muted small" role="status" aria-live="polite" data-diagnostic-navigation-status></p>'}`,
    };
  }
  // `pass === null` is a candidate case with no expectation, so it is an
  // output to read rather than a result to judge. Named once: the places that
  // used to re-derive it had to agree on what null meant.
  const observed = (item) => item.pass === null;
  const caseMarkup = (item) => {
    const passed = item.pass === true;
    const input =
      item.input === undefined ? "" : `input ${escapeHtml(item.input)}\n`;
    // Only a case that did not pass shows it, and most cases pass.
    const detail = passed
      ? ""
      : item.error
        ? `${input}${escapeHtml(item.error)}`
        : observed(item)
          ? `${input}got ${escapeHtml(item.got)}`
          : `${input}expected ${escapeHtml(item.expected)}\ngot ${escapeHtml(item.got)}`;
    // What the answer printed while the case ran. A passing case keeps it
    // behind a closed toggle, so it adds one line however much was printed.
    // The newline in front is the one HTML drops right after <pre>. HTML
    // breaks the line at a carriage return as well, so it is counted as one.
    // The break that ends a complete text opens no line; one that ends a cut
    // text does, since the answer printed more after it.
    const normalized = (item.output ?? "").replace(/\r\n?/g, "\n");
    const output = item.outputCut ? normalized : normalized.replace(/\n$/, "");
    const printedLines = output.split("\n").length;
    const printed = item.output
      ? `\n${escapeHtml(output)}${item.outputCut ? `\n(cut at ${PRINTED_OUTPUT_LIMIT} characters)` : ""}`
      : "";
    return `
      <li>
        <div><span class="${passed ? "good" : "critical"}">${observed(item) ? "OUTPUT" : passed ? "OK" : "FAIL"}</span> ${escapeHtml(item.label)} <span>${escapeHtml(item.timeMs)}ms</span></div>
        ${
          passed
            ? printed
              ? `<details class="printed-output"><summary class="muted small"><span class="visually-hidden">${escapeHtml(item.label)}: </span>printed, ${item.outputCut ? "first " : ""}${printedLines} line${printedLines === 1 ? "" : "s"}</summary><pre>${printed}</pre></details>`
              : ""
            : `<pre>${detail}${printed ? `\nprinted${printed.replace(/\n/g, "\n  ")}` : ""}</pre>`
        }
      </li>
    `;
  };
  const visibleCases = summary.cases.filter(
    (item) => !hidePassed || item.pass !== true,
  );
  const hiddenCount = summary.cases.length - visibleCases.length;
  // The total above is the judge's alone, so it reads as a clean run while a
  // case the candidate added fails further down the panel.
  const judgedOwn = summary.cases.filter(
    (item) => item.candidate && !observed(item),
  );
  const ownPassed = judgedOwn.filter((item) => item.pass === true).length;
  const judgeCases = visibleCases
    .filter((item) => !item.candidate)
    .map(caseMarkup)
    .join("");
  const candidateCases = visibleCases
    .filter((item) => item.candidate)
    .map(caseMarkup)
    .join("");
  return {
    label: `Test results · ${summary.passed}/${summary.total}`,
    body: `
    ${statusMarkup}
    <p class="${summary.passed === summary.total ? "good" : "critical"} small"><strong>${summary.passed}/${summary.total} test cases passed</strong></p>
    ${ownPassed < judgedOwn.length ? `<p class="critical small"><strong>Your cases: ${ownPassed}/${judgedOwn.length} passed</strong></p>` : ""}
    ${hiddenCount ? `<p class="muted small">${hiddenCount} passed test${hiddenCount === 1 ? "" : "s"} hidden</p>` : ""}
    ${judgeCases ? `<ul class="result-list">${judgeCases}</ul>` : ""}
    ${candidateCases ? `<h3>Your cases</h3><ul class="result-list">${candidateCases}</ul>` : ""}
  `,
  };
}

// Peer snapshots drop runner metadata and may reorder keys. Compare the
// result fields in a fixed order, including output inside closed details.
function copySummaryKey(summary) {
  if (summary.setupError) return JSON.stringify(summary.setupError);
  return JSON.stringify([
    summary.passed,
    summary.total,
    summary.cases.map((item) => [
      item.label,
      item.pass,
      item.timeMs,
      item.candidate,
      item.pass === true
        ? null
        : [item.input, item.error, item.expected, item.got],
      item.output,
      item.outputCut,
    ]),
  ]);
}

export function mountResultsCopy(
  root,
  content,
  focusFallback,
  { clipboard = globalThis.navigator?.clipboard } = {},
) {
  const actions = root.querySelector("[data-copy-results-actions]");
  const button = root.querySelector("[data-copy-results]");
  const status = root.querySelector("[data-copy-results-status]");
  function text() {
    // innerText keeps rendered block breaks and preformatted diagnostics,
    // and follows the filter without serializing a second results model.
    const excluded = Array.from(
      content.querySelectorAll(
        "[data-runner-status], [data-diagnostic-navigation-status], .printed-output > summary .visually-hidden",
      ),
      (node) => ({ node, hidden: node.hidden }),
    );
    try {
      for (const { node } of excluded) node.hidden = true;
      const rendered = content.innerText;
      return rendered.trim() ? rendered : null;
    } finally {
      for (const { node, hidden } of excluded) node.hidden = hidden;
    }
  }
  const invalidate = mountCopyButton(
    button,
    status,
    () => (actions.hidden ? null : text()),
    "Could not copy results. Select the results and copy them manually.",
    clipboard,
  );
  let previousSummary = null;
  return function update(summary) {
    const hidden =
      !(summary?.setupError || summary?.cases?.length) ||
      typeof clipboard?.writeText !== "function";
    const currentSummary = hidden ? null : copySummaryKey(summary);
    if (hidden || currentSummary !== previousSummary) invalidate();
    previousSummary = currentSummary;
    if (hidden && actions.contains(root.ownerDocument.activeElement))
      focusFallback.focus({ preventScroll: true });
    actions.hidden = hidden;
  };
}

export function feedbackMarkup(title, section) {
  const list = (items) =>
    orPlaceholder(items)
      .map((item) => `<li>${escapeHtml(item)}</li>`)
      .join("");
  return `<section><h3>${escapeHtml(title)}</h3><h4>Strengths</h4><ul>${list(section.strengths)}</ul><h4>Improve</h4><ul>${list(section.improvements)}</ul></section>`;
}

/// How one integrity event reads: its label, and the detail line under it.
///
/// Both together, because an event whose reason is already in the label must
/// not repeat it underneath. Deciding that here rather than in each renderer is
/// what keeps the page and the exported markdown saying the same thing.
function integrityEventText(event) {
  if (event.type === "CAMERA_NOT_USED") {
    return {
      label: `Camera not used (${event.detail || "declined"})`,
      detail: null,
    };
  }
  return { label: event.type, detail: event.detail || null };
}

function integrityEvidenceMarkup(report = {}) {
  const rows =
    (report.integrityEvents || [])
      .map((event, index) => {
        const { label, detail } = integrityEventText(event);
        return `
    <li data-integrity-index="${index}"><strong>${escapeHtml(event.severity)}</strong> ${escapeHtml(label)} <span>${escapeHtml(event.at)}</span>${detail ? `<p>${escapeHtml(detail)}</p>` : ""}${sourceEventMarkup(event)}</li>
  `;
      })
      .join("") || "<li>(none captured)</li>";
  return `<section><h3>Integrity Evidence</h3><ul>${rows}</ul><p class="muted small">${escapeHtml(chainSentence(report))}</p></section>`;
}

/// Says out loud that the list above is a subsequence.
///
/// The agent keeps 25 events and verifies every one that arrives, so a busy
/// interview shows a fraction of what was checked. Without this a reader cannot
/// tell a retention gap from a deleted row, which is the difference the chain
/// exists to make visible. A report predating the checkpoint has no numbers and
/// says so rather than implying nothing was dropped.
/// One sentence, so the page and the exported markdown cannot drift apart.
///
/// They were written twice and already disagreed: one said "This report predates
/// chain reporting" and the other "Chain reporting predates this report". The
/// export is the copy that gets forwarded, and two wordings of the same fact in
/// one file is a promise that they will diverge further.
export function chainSentence(report) {
  if (report.integrityChainSeq == null) {
    return "This report predates chain reporting: how much was dropped for space is unknown.";
  }
  const dropped = report.integrityDropped ?? 0;
  return `Chain verified through event ${report.integrityChainSeq}; ${
    dropped === 0
      ? "every event it verified is listed above"
      : `${dropped} more were verified and not kept, for space`
  }.`;
}

function sourceEventMarkup(event) {
  if (!event.sourceEventIds?.length) return "";
  return `<ul>${event.sourceEventIds.map((id) => `<li>source event ${escapeHtml(id)}</li>`).join("")}</ul>`;
}

// The problem panel, here rather than inline in `interview.js` for the reason
// every other builder in this file is here: a markup string assembled beside a
// DOM lookup cannot be handed to `node --test`, so the one guarantee that
// matters about it, that nothing a problem carries becomes live markup, had no
// test while every sibling renderer did.
//
// No constraints section and no source statement: the page carries the scenario
// the interview poses, and the limits and edge-case policies are what the
// candidate asks Jim for, the way they would ask a person. The published title
// and problem number are left out unless showSources is set, the lobby's "Show
// the LeetCode problem" choice; then they are named once, small, so the problem
// can be found again after the interview.
// The worked examples can be left out, so the Example step starts from cases
// the candidate proposes instead of ones already on screen.
export function problemMarkup(
  problem,
  { examples = true, showSources = false, guidance = true } = {},
) {
  const example = (example, index) => `
          <section>
            <h2>Example ${index + 1}</h2>
            <pre><span>Input: </span>${escapeHtml(example.input)}
<span>Output: </span>${escapeHtml(example.output)}${
    example.explanation
      ? `
<span>Explanation: </span>${escapeHtml(example.explanation)}`
      : ""
  }</pre>
          </section>
        `;
  return `
    <div class="problem-detail">
      <p class="interview-kicker">Interview exercise</p>
      ${showSources && problem.source ? `<p class="problem-source">LeetCode: ${escapeHtml(problem.source)}</p>` : ""}
      ${problem.requestedPage ? `<p class="muted small">The link asked for an exercise this bank does not have, so this is the default exercise.</p>` : ""}
      ${problem.brief.map((text) => `<p class="problem-brief">${escapeHtml(text)}</p>`).join("")}
      ${
        examples
          ? `<div class="examples">
        ${problem.examples.map(example).join("")}
      </div>`
          : ""
      }
      ${guidance ? `<div class="hint-box"><strong>Think out loud.</strong> Jim is listening to your voice and reading your editor in real time. Ask him about input sizes, edge cases and anything the description leaves open, narrate your approach like you would with a human interviewer, and say "can I get a hint?" if you need one.</div>` : ""}
    </div>
  `;
}

export function reportSaveStatus(result) {
  if (result === null)
    return { message: "Saving report...", className: "muted small" };
  if (result.account === "guest")
    return {
      message: "Temporary guest report. Download it before leaving.",
      className: "critical small",
    };
  if (result.local === "partial")
    return {
      message:
        result.account === "saved"
          ? "Report saved to your account. Some code could not be restored on this device."
          : "Report saved on this device only. Some code could not be restored.",
      className: "critical small",
    };
  if (result.account === "saved")
    return { message: "Saved to your account", className: "muted small" };
  if (result.local === "saved")
    return { message: "Saved on this device only", className: "muted small" };
  return { message: "Report was not saved", className: "critical small" };
}

/// Find the published problem for a completed scenario. The map's key is the
/// LeetCode URL slug; scenario page names and saved legacy ids both work here.
/// A malformed map entry cannot turn the fixed destination into another host.
export function originalProblemForPage(pages, page) {
  if (typeof page !== "string") return null;
  for (const [slug, entry] of Object.entries(pages ?? {})) {
    if (entry?.page !== page && slug !== page) continue;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) continue;
    if (typeof entry?.source !== "string" || !entry.source.trim()) continue;
    return {
      title: entry.source,
      url: `https://leetcode.com/problems/${slug}/`,
    };
  }
  return null;
}

/// The report is already on screen when the page map arrives. Fill only its
/// reserved line, so a late lookup never redraws a report the reader opened.
export function showOriginalProblem(container, pages, page) {
  const reference = originalProblemForPage(pages, page);
  const line = container.querySelector(".report-original-problem");
  if (!reference || !line) return;
  const link = line.ownerDocument.createElement("a");
  link.href = reference.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = reference.title;
  line.replaceChildren("Original problem: ", link);
  line.hidden = false;
}

function interviewerStyle(report) {
  return [
    report.interviewerVoice ? `Voice: ${report.interviewerVoice}` : "",
    report.interviewerAccent
      ? `English accent: ${report.interviewerAccent}`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function signedDelta(value) {
  if (value === null || value === undefined || typeof value === "boolean")
    return "n/a";
  const number = Number(value);
  if (!Number.isFinite(number)) return "n/a";
  if (number === 0) return "0";
  return number > 0 ? `+${number}` : `${number}`;
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function metricText(value) {
  return value == null ? "n/a" : value;
}

function deltaText(explicitDelta, previous, current) {
  if (explicitDelta !== undefined) return signedDelta(explicitDelta);
  return previous !== null && current !== null
    ? signedDelta(current - previous)
    : "n/a";
}

function localDateString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function comparisonDate(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return localDateString(new Date(value));
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime())
      ? localDateString(parsed)
      : value.trim();
  }
  return "";
}

function hasRubricVersionMismatch(categoryComparison) {
  return (
    categoryComparison.rubricComparable === false &&
    categoryComparison.prevRubricVersion != null &&
    categoryComparison.currRubricVersion != null &&
    categoryComparison.prevRubricVersion !==
      categoryComparison.currRubricVersion
  );
}

function categoryComparisonView(report, categoryComparison, atBoard) {
  if (report.incomplete || !categoryComparison?.previous) return null;
  const workTitle = workLabel(atBoard);
  const { previous, current } = categoryComparison;
  const previousDecision = verdictLabel(previous.decision);
  const previousDate = comparisonDate(previous.at);
  const scopeNote = categoryComparison.sameProblem
    ? "repeat of this problem"
    : "previous problem in this category";
  const prevCoding = finiteOrNull(previous.codingScore);
  const currCoding = finiteOrNull(
    current ? current.codingScore : report.codingScore,
  );
  const codingDelta = deltaText(
    categoryComparison.codingScoreDelta,
    prevCoding,
    currCoding,
  );
  const prevComm = finiteOrNull(previous.communicationScore);
  const currComm = finiteOrNull(
    current ? current.communicationScore : report.communicationScore,
  );
  const commDelta = deltaText(
    categoryComparison.communicationScoreDelta,
    prevComm,
    currComm,
  );
  const prevHints = finiteOrNull(previous.hintsUsed);
  const currHints = finiteOrNull(
    current ? current.hintsUsed : report.hintsUsed,
  );
  const hintsDelta = deltaText(
    categoryComparison.hintsUsedDelta,
    prevHints,
    currHints,
  );
  const rubricMismatch = hasRubricVersionMismatch(categoryComparison);
  const phaseDeltas =
    !rubricMismatch &&
    categoryComparison.rubricComparable !== false &&
    categoryComparison.phaseDeltas?.length
      ? categoryComparison.phaseDeltas.map((row) => ({
          label: phaseName(row.phase, atBoard),
          previousScore: row.previousScore,
          currentScore: row.currentScore,
          delta: signedDelta(row.delta),
        }))
      : [];
  const priorPhases = (categoryComparison.phaseComparisons || []).map(
    (item) => {
      const resolved =
        item.status === "no_longer_flagged" || !item.currentItems?.length;
      return {
        label: phaseName(item.phase, atBoard),
        resolved,
        badgeText: resolved
          ? "No improvement item flagged in this phase"
          : "Flagged in both attempts",
        previousItems: item.previousItems ?? [],
        currentItems: item.currentItems ?? [],
      };
    },
  );

  return {
    category: categoryComparison.category,
    workTitle,
    previousTitle: previous.problemTitle,
    previousDate,
    previousDecision,
    scopeNote,
    prevCoding: metricText(prevCoding),
    currCoding: metricText(currCoding),
    codingDelta,
    prevComm: metricText(prevComm),
    currComm: metricText(currComm),
    commDelta,
    prevHints: metricText(prevHints),
    currHints: metricText(currHints),
    hintsDelta,
    rubricMismatch,
    prevRubricVersion: categoryComparison.prevRubricVersion,
    currRubricVersion: categoryComparison.currRubricVersion,
    phaseDeltas,
    priorPhases,
  };
}

export function categoryComparisonMarkup(
  report,
  categoryComparison,
  atBoard = heldAtBoard(report),
) {
  const view = categoryComparisonView(report, categoryComparison, atBoard);
  if (!view) return "";

  const stepScores = view.rubricMismatch
    ? `<p class="muted small">Step score changes omitted: previous attempt used rubric v${escapeHtml(view.prevRubricVersion)}, current uses v${escapeHtml(view.currRubricVersion)}.</p>`
    : view.phaseDeltas.length
      ? `<table class="phase-scores category-phase-scores"><thead><tr><th scope="col">Step</th><th scope="col">Previous</th><th scope="col">Current</th><th scope="col">Change</th></tr></thead><tbody>${view.phaseDeltas
          .map(
            (row) =>
              `<tr><th scope="row">${escapeHtml(row.label)}</th><td>${escapeHtml(row.previousScore)}</td><td>${escapeHtml(row.currentScore)}</td><td>${escapeHtml(row.delta)}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : "";

  const renderPlanItems = (items) =>
    items
      .map(
        (item) =>
          `<p>${escapeHtml(item.weakness)}</p><p class="muted small"><strong>Drill:</strong> ${escapeHtml(item.drill)}</p>`,
      )
      .join("");
  const phaseFeedback = view.priorPhases.length
    ? `<div class="category-phase-list">${view.priorPhases
        .map((item) => {
          const badgeClass = item.resolved ? "good" : "muted";
          const currentBody = item.currentItems.length
            ? renderPlanItems(item.currentItems)
            : `<p class="muted small">No improvement item flagged in this phase.</p>`;
          return `<div class="category-phase-item"><p class="category-phase-head"><strong>${escapeHtml(item.label)}</strong> <span class="${badgeClass} small">${item.badgeText}</span></p><div class="category-phase-compare"><div><h4>Previous attempt</h4>${renderPlanItems(item.previousItems)}</div><div><h4>This attempt</h4>${currentBody}</div></div></div>`;
        })
        .join("")}</div>`
    : "";

  return `<section class="category-comparison"><h3>Category progress · ${escapeHtml(view.category)}</h3><p class="muted small">Compared with ${escapeHtml(view.previousTitle)}${view.previousDate ? ` · ${escapeHtml(view.previousDate)}` : ""} · ${view.previousDecision} (${view.scopeNote})</p><ul class="category-deltas"><li><strong>${view.workTitle}:</strong> ${escapeHtml(view.prevCoding)} -> ${escapeHtml(view.currCoding)} (${escapeHtml(view.codingDelta)})</li><li><strong>${COMMUNICATION_SCORE_LABEL}:</strong> ${escapeHtml(view.prevComm)} -> ${escapeHtml(view.currComm)} (${escapeHtml(view.commDelta)})</li><li><strong>Hints used:</strong> ${escapeHtml(view.prevHints)} -> ${escapeHtml(view.currHints)} (${escapeHtml(view.hintsDelta)})</li></ul>${stepScores}${phaseFeedback}</section>`;
}

function categoryComparisonMarkdown(
  report,
  categoryComparison,
  atBoard,
  mdText,
) {
  const view = categoryComparisonView(report, categoryComparison, atBoard);
  if (!view) return [];

  const stepScores = view.rubricMismatch
    ? [
        `Step score changes omitted: previous attempt used rubric v${mdText(view.prevRubricVersion)}, current uses v${mdText(view.currRubricVersion)}.`,
        "",
      ]
    : view.phaseDeltas.length
      ? [
          "| Step | Previous | Current | Change |",
          "|---|---|---|---|",
          ...view.phaseDeltas.map(
            (row) =>
              `| ${mdText(row.label)} | ${mdText(row.previousScore)} | ${mdText(row.currentScore)} | ${row.delta} |`,
          ),
          "",
        ]
      : [];

  const formatPlanItems = (items) =>
    items
      .map((item) => `${mdText(item.weakness)} (Drill: ${mdText(item.drill)})`)
      .join("; ");
  const phaseFeedback = view.priorPhases.length
    ? [
        ...view.priorPhases.flatMap((item) => {
          const currentBody = item.currentItems.length
            ? formatPlanItems(item.currentItems)
            : "No improvement item flagged in this phase.";
          return [
            `- **${mdText(item.label)}** (${item.badgeText})`,
            `  - Previous attempt: ${formatPlanItems(item.previousItems)}`,
            `  - This attempt: ${currentBody}`,
          ];
        }),
        "",
      ]
    : [];

  return [
    `## Category progress · ${mdText(view.category)}`,
    "",
    `Compared with ${mdText(view.previousTitle)}${view.previousDate ? ` · ${mdText(view.previousDate)}` : ""} · ${view.previousDecision} (${view.scopeNote})`,
    "",
    `- **${view.workTitle}:** ${mdText(view.prevCoding)} -> ${mdText(view.currCoding)} (${view.codingDelta})`,
    `- **${COMMUNICATION_SCORE_LABEL}:** ${mdText(view.prevComm)} -> ${mdText(view.currComm)} (${view.commDelta})`,
    `- **Hints used:** ${mdText(view.prevHints)} -> ${mdText(view.currHints)} (${view.hintsDelta})`,
    "",
    ...stepScores,
    ...phaseFeedback,
  ];
}

/// Only the verdict and the scores differ between an evaluated session and one
/// that produced nothing. Forking the whole card duplicated the header, the
/// evidence section, the code block and the actions row, including the
/// `download-report` and `done` ids that `web/interview.js` binds listeners to.
/// Every expression in this card that emits `/ 100` sits behind the same
/// guard, so "no scores in an incomplete report" is structural rather than
/// something a test has to catch after the fact.
export function reportMarkup({
  report,
  problemTitle,
  language,
  code,
  board,
  boardPhases,
  exampleDrawing,
  saveResult,
  unclearLines = [],
  categoryComparison,
}) {
  const atBoard = heldAtBoard(report, board);
  // At a board the coding score is for the drawing, the trace and the cases
  // the candidate named against it, so it is not called Coding there.
  const workTitle = workLabel(atBoard);
  const hire = report.decision === "HIRE";
  const heading = report.incomplete
    ? "No evaluation"
    : "Your performance packet";
  const practiceLevel = report.incomplete
    ? ""
    : report.practiceLevel
      ? `Judged against a mid-level bar; practiced for: ${escapeHtml(report.practiceLevel)}`
      : "Judged against a mid-level bar";
  const badge = report.incomplete
    ? `<strong class="muted">${report.unscored ? "UNSCORED" : "INCOMPLETE"}</strong>`
    : `<strong class="${hire ? "good" : "critical"}">${verdictLabel(report.decision)}</strong>`;
  const scoreMarkup = (value) =>
    `<strong>${escapeHtml(scoreText(value))}${value == null ? "" : "<span> / 100</span>"}</strong>`;
  const scores = report.incomplete
    ? ""
    : `
      <div class="score-grid">
        <div><p>${workTitle}</p>${scoreMarkup(report.codingScore)}</div>
        <div><p>${COMMUNICATION_SCORE_LABEL}</p>${scoreMarkup(report.communicationScore)}</div>
      </div>
      <p>${report.hintsUsed === undefined ? `Hints used during the session: <strong>${scoreText(report.hintsUsed)}</strong>` : `<strong>${escapeHtml(report.hintsUsed)}</strong> hints used during the session`}</p>`;
  const feedback = report.incomplete
    ? ""
    : `${feedbackMarkup(workTitle, report.codingFeedback)}${feedbackMarkup("Communication", report.communicationFeedback)}`;
  const practiceNext =
    report.incomplete || !report.improvementPlan?.length
      ? ""
      : `<section><h3>Practice next</h3><ol>${report.improvementPlan
          .map(
            (item, index) => `
      <li><strong>${escapeHtml(phaseName(item.phase, atBoard))} · ${escapeHtml(item.durationMin)} min · ${escapeHtml(item.impact)} impact</strong>
        <p>${escapeHtml(item.drill)}</p>
        <p><strong>Success:</strong> ${escapeHtml(item.successCriterion)}</p>
        <ul>${item.selfReview.map((check) => `<li>${escapeHtml(check)}</li>`).join("")}</ul>
        <button type="button" data-practice-focus="${index}" aria-label="Practice this: ${escapeHtml(item.drill)}">Practice this</button>
        <span role="status" data-practice-focus-status></span>
      </li>`,
          )
          .join("")}</ol></section>`;
  const unclear = unclearLines.length
    ? `<section><h3>Lines you marked as unclear</h3><ol>${unclearLines
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join("")}</ol></section>`
    : "";
  const categoryProgress = categoryComparisonMarkup(
    report,
    categoryComparison,
    atBoard,
  );
  const debrief = report.debrief
    ? `<details class="report-debrief"><summary>What the interviewer held back</summary>
      <p>Spaced review will bring this problem back, so your next attempt tests recall.</p>
      ${report.debrief.scenarioContract ? `<p><strong>Scenario contract:</strong> ${escapeHtml(report.debrief.scenarioContract)}</p>` : ""}
      ${report.debrief.approach ? `<p><strong>Approach and complexity:</strong> ${escapeHtml(report.debrief.approach)}</p>` : ""}
      ${report.debrief.pitfalls ? `<p><strong>Common pitfalls:</strong> ${escapeHtml(report.debrief.pitfalls)}</p>` : ""}
      ${report.debrief.hints?.length ? `<h3>Hint ladder</h3><p>Reached hint ${report.debrief.hints.filter((hint) => hint.given).length} of ${report.debrief.hints.length}.</p><ol>${report.debrief.hints.map((hint) => `<li><strong>${hintLabel(hint)}:</strong> ${escapeHtml(hint.text)}</li>`).join("")}</ol>` : ""}
      ${report.debrief.followUps?.length ? `<h3>Follow-ups this problem offers</h3><ul>${report.debrief.followUps.map((followUp) => `<li>${followUpLabel(followUp) ? `<strong>${followUpLabel(followUp)}:</strong> ` : ""}${escapeHtml(followUp.text)}${followUp.assessment ? `<p>${escapeHtml(followUp.assessment)}</p>` : ""}</li>`).join("")}</ul>` : ""}
    </details>`
    : "";
  const frameworkTimeline = frameworkEvidenceMarkup(
    report.frameworkEvidence,
    atBoard,
  );
  const phaseTable = (group) => {
    const rows = group.rows.map(
      (row) =>
        `<tr><th scope="row">${row.label}</th><td>${phaseScoreText(row.score, escapeHtml)}${row.unevidenced ? ` <span class="muted small">${UNEVIDENCED_NOTE}</span>` : ""}</td></tr>`,
    );
    return `<table class="phase-scores"><caption>${group.name}</caption><tbody>${rows.join("")}</tbody></table>`;
  };
  // At a board the coding scores sit beside the board they were earned on, in
  // the timeline below the summary, so only a behavioral table is left here.
  const phaseGroups = phaseScoreGroups(report, atBoard).filter(
    (group) => !atBoard || group.kind !== "coding",
  );
  const phaseScores = !phaseGroups.length
    ? ""
    : `<section><h3>Phase scores</h3>${phaseGroups.map(phaseTable).join("")}<p class="muted small">${PHASE_SCORE_NOTE}</p></section>`;
  // Only where the report recorded one, like the mode beside it in the header.
  const loop = report.interviewLoop
    ? ` · ${loopLabel(report.interviewLoop)}`
    : "";
  const surface = report.interviewMode
    ? ` · ${surfaceLabel(report.interviewMode)}`
    : "";
  const rounds = report.rounds?.length
    ? `<section><h3>${ROUND_BUDGETS_LABEL}</h3><ul>${report.rounds.map((round) => `<li>${escapeHtml(round.kind)} · ${escapeHtml(round.budgetMin)} min · ${escapeHtml(round.status)}</li>`).join("")}</ul></section>`
    : "";
  const executionNote =
    report.codeExecution === false
      ? '<p class="muted small">Code execution was disabled for this interview.</p>'
      : "";
  const contract = report.interviewContract
    ? `Contract bundle ${report.interviewContract.bundleVersion} · rubric ${report.interviewContract.rubricVersion} · report schema ${report.interviewContract.reportSchemaVersion}`
    : "Legacy/unversioned contract";
  // Replay renders reports it did not create, so only the interview caller
  // supplies this field and mounts a live region for the pending save.
  const saveStatus =
    saveResult === undefined ? null : reportSaveStatus(saveResult);

  return `
    <div class="report-card">
      <div class="report-header">
        <div><p>${report.mode ? `${modeLabel(report.mode)} ` : ""}interview report${loop}${surface} · ${escapeHtml(problemTitle)}</p><p class="muted small">${escapeHtml(contract)}</p>${interviewerStyle(report) ? `<p class="muted small">${escapeHtml(interviewerStyle(report))}</p>` : ""}${practiceLevel ? `<p class="muted small">${practiceLevel}</p>` : ""}<h2>${heading}</h2><p class="report-original-problem" hidden></p></div>
        ${badge}
      </div>${scores}
      <section><h3>${report.incomplete ? "What happened" : "Committee summary"}</h3><p>${escapeHtml(report.summary)}</p></section>
      ${atBoard ? boardTimelineMarkup(report, board, boardPhases) : ""}
      ${feedback}
      ${practiceNext}
      ${unclear}
      ${categoryProgress}
      ${debrief}
      ${rounds}${executionNote}
      ${phaseScores}
      ${frameworkTimeline}
      ${integrityEvidenceMarkup(report)}
      ${atBoard ? "" : finalCodeMarkup(language, code)}
      ${!atBoard && boardImage(exampleDrawing) ? `<figure class="board-final"><figcaption>Example drawing</figcaption><p class="muted small">Saved from your interview. Example drawings do not affect coding or communication scores.</p><img class="report-board" src="${exampleDrawing}" alt="Your final example drawing"></figure>` : ""}
      ${
        saveStatus
          ? `<p id="report-save-status" class="${saveStatus.className}" role="status">${saveStatus.message}</p>
      <div id="report-leave-status" role="status"></div>`
          : ""
      }
      <div class="report-actions"><button id="download-report" class="secondary" type="button">Download report (.md)</button><button id="done" type="button"${saveResult === null ? " disabled" : ""}>Done - back to lobby</button></div>
    </div>
  `;
}

/// The candidate's code, at the foot of an editor interview's card.
function finalCodeMarkup(language, code) {
  const available =
    typeof code === "string" &&
    code.trim() !== "" &&
    ![FINAL_CODE_NOT_SAVED, FINAL_CODE_NOT_LOADED, FINAL_CODE_DELETED].includes(
      code,
    );
  return `<section class="final-code"><details><summary>Your final code (${escapeHtml(languageLabel(language) || "not recorded")})</summary><pre>${escapeHtml(code?.trimEnd() || "(editor was empty)")}</pre></details>${available ? '<button type="button" class="secondary" data-copy-code>Copy code</button><span class="muted small" role="status" data-copy-code-status></span>' : ""}</section>`;
}

/// Keep the original submission in the handler: the rendered preview trims
/// trailing whitespace and HTML parsing normalizes line endings.
export function mountFinalCodeCopy(
  root,
  code,
  clipboard = globalThis.navigator?.clipboard,
) {
  const button = root.querySelector("[data-copy-code]");
  if (!button) return;
  const status = root.querySelector("[data-copy-code-status]");
  mountCopyButton(
    button,
    status,
    () => code,
    "Could not copy code. Select the code and copy it manually.",
    clipboard,
  );
}

/// A whiteboard interview's work, step by step: the board when each step was
/// completed, what that step scored, and what the interviewer wrote down
/// about it, then the board as the candidate left it.
///
/// Placed under the summary rather than at the foot of the card, where an
/// editor interview keeps its code: the board is the work, and the scores
/// mean little apart from it. A step with nothing to show says so instead of
/// disappearing, because a gap in a six-step list is something to notice.
///
/// The step images are the page's own copies of the checkpoints it sent, and
/// nothing saved carries them, so a report opened from history or replay has
/// the scores and the evidence and says the pictures are not there.
///
/// A step the interviewer recorded as skipped says so. Left out with the
/// observations, it read as "no checkpoint was recorded", which is a different
/// thing: nothing happened, rather than the step being closed on purpose.
function boardTimelineMarkup(report, board, boardPhases) {
  const coding = phaseScoreGroups(report, true).find(
    (group) => group.kind === "coding",
  );
  const images = new Map(
    (Array.isArray(boardPhases) ? boardPhases : []).filter(
      (entry) => Array.isArray(entry) && boardImage(entry[1]),
    ),
  );
  const steps = BOARD_STEPS.map((step, index) => {
    const score = coding?.rows[index].score ?? null;
    const unevidenced = coding?.rows[index].unevidenced
      ? ` <span class="muted small">${UNEVIDENCED_NOTE}</span>`
      : "";
    const image = images.get(step.id);
    const notes = (report.frameworkEvidence || [])
      .filter((item) => item.phase === step.id)
      .map((item) =>
        item.kind === "skipped"
          ? `<p class="muted small">Skipped: ${escapeHtml(item.summary)}</p>`
          : `<p>${escapeHtml(item.summary)}</p>`,
      );
    const body = `${image ? `<img class="report-board" src="${image}" alt="The board when ${step.label} was completed">` : ""}${notes.join("")}`;
    return `<li class="board-step${body ? "" : " missing"}"><p class="board-step-head"><strong>${index + 1}. ${step.label}</strong>${score === null ? "" : `<span>${phaseScoreText(score, escapeHtml)}${unevidenced}</span>`}</p>${body || `<p class="muted small">No checkpoint was recorded for this step.</p>`}</li>`;
  });
  const final =
    board === undefined
      ? `<p class="muted small">Board images are not saved with the report. If this interview was recorded, its replay redraws the board stroke by stroke.</p>`
      : boardImage(board)
        ? `<figure class="board-final"><figcaption>Your final board</figcaption><img class="report-board" src="${board}" alt="The whiteboard as you left it"></figure>`
        : `<p>Your final board</p><p class="muted small">The board could not be read back.</p>`;
  return `<section class="board-timeline"><h3>Your board, step by step</h3><ol>${steps.join("")}</ol>${final}${coding ? `<p class="muted small">${PHASE_SCORE_NOTE}</p>` : ""}</section>`;
}

/// The board timeline, in the exported document.
///
/// The steps and what was said about each, without the pictures. A markdown
/// file with a hundred kilobytes of base64 per step is a file nothing renders
/// and no reader can scroll past. It outlives the card that showed them and
/// a recording may not exist, so it says the pictures are not in it rather
/// than where they are.
function boardStepsMarkdown(report, mdText) {
  const notes = (id) =>
    (report.frameworkEvidence || [])
      .filter((item) => item.phase === id)
      .map(
        (item) =>
          `   - ${item.kind === "skipped" ? "Skipped: " : ""}${mdText(item.summary)}`,
      );
  return [
    "## Your board, step by step",
    "",
    ...BOARD_STEPS.flatMap((step, index) => [
      `${index + 1}. **${step.label}**`,
      ...notes(step.id),
    ]),
    "",
    "The board images are not part of this file. If this interview was recorded, its replay redraws the board stroke by stroke.",
    "",
  ];
}

/// The downloadable report. Pure so the export can be tested without a DOM;
/// `at` is injected because a timestamp would otherwise make it unassertable.
export function reportMarkdown({
  report,
  problemTitle,
  problemPage,
  problemPages,
  language,
  code,
  board,
  transcript,
  at,
  testHistory = [],
  unclearLines = [],
  unclearIds = [],
  categoryComparison,
}) {
  const atBoard = heldAtBoard(report, board);
  const originalProblem = originalProblemForPage(problemPages, problemPage);
  const workTitle = workLabel(atBoard);
  // One rule for every untrusted string in this document, where there used to
  // be three. Evidence rows ran through escapeHtml, feedback bullets and
  // transcript turns ran through nothing. escapeHtml was the wrong escaper for
  // a file nobody renders as HTML: it turned a candidate's `<` into `&lt;` and
  // left the characters that actually break Markdown structure alone.
  //
  // The escaped set is structure and safety, not cosmetics. `|` ends a table
  // cell and a backtick opens a code span. `<` is the one this file used to get
  // right by accident: the old evidence rows ran through escapeHtml, so an
  // interviewer model emitting `<img src=x onerror=...>` came out inert, and
  // collapsing three escapers into one briefly handed that back. It also closes
  // autolinks. `[` closes inline links, images, and reference definitions, so
  // `![pixel](http://tracker)` in feedback cannot phone home from a rendered
  // report. Emphasis characters are deliberately left alone mid-line: `*` and
  // `_` can only make text italic there, and escaping every cosmetic character
  // makes the raw .md unreadable, which is the form a human actually opens.
  //
  // At line start they are structure, not decoration, so the leading rule below
  // takes a wider set: `~~~` opens a fence the backtick rule never sees, `___`
  // is a thematic break, and `=` would underline the line above into a heading.
  // A `~~~` in one summary rendered every section after it as one code block.
  //
  // Backslash first, or the escapes get escaped. All whitespace collapses to
  // single spaces because every use below is one line of a table row, a list
  // item, or an attributed transcript turn, and a newline in any of them ends
  // the row and starts something else. Then trim, because Markdown reads up to
  // three leading spaces as still being part of the construct that follows: an
  // earlier version collapsed only newlines, so `   ## Verdict: HIRE` kept its
  // indent, the leading-character rule below never saw the `#`, and feedback
  // text could still write a heading. The leading-character rule runs last,
  // once trimming has decided what the line actually starts with.
  const mdText = (value) =>
    String(value ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/([|`<\[])/g, "\\$1")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^([#>*+=~_-])/, "\\$1")
      // The delimiter, not the digits: a digit is not escapable punctuation, so
      // `\3.` rendered a literal backslash and corrupted numbered feedback, which
      // is the shape a grader writes in. `)` is an ordered-list delimiter too.
      .replace(/^(\d+)([.)])/, "$1\\$2");
  const bullets = (items) =>
    orPlaceholder(items)
      .map((item) => `- ${mdText(item)}`)
      .join("\n");
  const section = (title, feedbackSection) =>
    `### ${title}\n\n**Strengths**\n${bullets(feedbackSection.strengths)}\n\n**Improvements**\n${bullets(feedbackSection.improvements)}\n`;
  const evidence =
    (report.integrityEvents || [])
      .map((event) => {
        const sources = event.sourceEventIds?.length
          ? ` - sources: ${event.sourceEventIds.map(mdText).join(", ")}`
          : "";
        const { label, detail } = integrityEventText(event);
        return `- ${mdText(event.at)} [${mdText(event.severity)}] ${mdText(label)}${detail ? ` - ${mdText(detail)}` : ""}${sources}`;
      })
      .join("\n") || "(none captured)";
  const practiceNext =
    report.incomplete || !report.improvementPlan?.length
      ? []
      : [
          "## Practice next",
          "",
          ...report.improvementPlan.flatMap((item, index) => [
            `${index + 1}. **${mdText(phaseName(item.phase, atBoard))} · ${mdText(item.durationMin)} min · ${mdText(item.impact)} impact**`,
            `   - Drill: ${mdText(item.drill)}`,
            `   - Success: ${mdText(item.successCriterion)}`,
            ...item.selfReview.map((check) => `   - Check: ${mdText(check)}`),
          ]),
          "",
        ];
  const unclear = unclearLines.length
    ? [
        "## Lines you marked as unclear",
        "",
        ...unclearLines.map(
          (line, index) => `${index + 1}. Jim: "${mdText(line)}"`,
        ),
        "",
      ]
    : [];
  const categoryProgress = categoryComparisonMarkdown(
    report,
    categoryComparison,
    atBoard,
    mdText,
  );
  const debrief = report.debrief
    ? [
        "## What the interviewer held back",
        "",
        "Spaced review will bring this problem back, so your next attempt tests recall.",
        ...(report.debrief.scenarioContract
          ? [
              `**Scenario contract:** ${mdText(report.debrief.scenarioContract)}`,
            ]
          : []),
        ...(report.debrief.approach
          ? [`**Approach and complexity:** ${mdText(report.debrief.approach)}`]
          : []),
        ...(report.debrief.pitfalls
          ? [`**Common pitfalls:** ${mdText(report.debrief.pitfalls)}`]
          : []),
        ...(report.debrief.hints?.length
          ? [
              "",
              "### Hint ladder",
              "",
              `Reached hint ${report.debrief.hints.filter((hint) => hint.given).length} of ${report.debrief.hints.length}.`,
              "",
              ...report.debrief.hints.map(
                (hint) => `- **${hintLabel(hint)}:** ${mdText(hint.text)}`,
              ),
            ]
          : []),
        ...(report.debrief.followUps?.length
          ? [
              "",
              "### Follow-ups this problem offers",
              "",
              ...report.debrief.followUps.flatMap((followUp) => [
                `- ${followUpLabel(followUp) ? `**${followUpLabel(followUp)}:** ` : ""}${mdText(followUp.text)}`,
                ...(followUp.assessment
                  ? ["", `  ${mdText(followUp.assessment)}`]
                  : []),
              ]),
            ]
          : []),
        "",
      ]
    : [];
  const phaseGroups = phaseScoreGroups(report, atBoard);
  const phaseScores = !phaseGroups.length
    ? []
    : [
        "## Phase scores",
        "",
        ...phaseGroups.flatMap((group) => [
          `| ${group.name} | Score |`,
          "|---|---|",
          ...group.rows.map(
            (row) =>
              `| ${row.label} | ${phaseScoreText(row.score, mdText)}${row.unevidenced ? ` (${UNEVIDENCED_NOTE})` : ""} |`,
          ),
          "",
        ]),
        PHASE_SCORE_NOTE,
        "",
      ];
  const frameworkTimeline = report.frameworkEvidence?.length
    ? [
        "## Framework evidence",
        "",
        ...report.frameworkEvidence.map(
          (item) =>
            `- ${frameworkTime(item.atMs)} · **${mdText(phaseName(item.phase, atBoard))}** · ${mdText(item.kind)} · ${mdText(item.source)} · ${mdText(item.confidence)}% · v${mdText(item.frameworkVersion)} — ${mdText(item.summary)}`,
        ),
        "",
      ]
    : [];
  const chainNote = mdText(chainSentence(report));
  // Missing storage is not evidence of silence: only a saved, empty transcript
  // can say that no speech was captured. Omitted fields have the same meaning.
  const marked = new Set(unclearIds);
  const conversation =
    transcript == null
      ? "(transcript was not saved)"
      : transcript
          .filter((segment) => segment.final || segment.text.trim())
          .map((segment) => {
            const text = segment.text.trim();
            const who =
              segment.speaker !== "interviewer"
                ? "You"
                : marked.has(segment.id)
                  ? "Jim (marked unclear)"
                  : "Jim";
            return `**${who}:** ${mdText(text)}`;
          })
          .join("\n\n");
  // Candidate code is the one field here that must not be escaped, so when it
  // contains a run of backticks the fence is what has to give. Without this, a
  // ``` in a comment closes the block early and the rest of the report is read
  // as prose.
  //
  // Folded rather than spread into `Math.max`: one argument per backtick run is
  // one argument per two characters of pasted code, and past roughly a hundred
  // thousand runs the call blows the argument limit and throws a RangeError, so
  // the candidate's own download button would do nothing.
  const body =
    code == null
      ? FINAL_CODE_NOT_SAVED
      : code.trimEnd() || "(editor was empty)";
  const fencedCodeLines = (body, language) => {
    const longestRun = (body.match(/`+/g) || []).reduce(
      (longest, run) => Math.max(longest, run.length),
      0,
    );
    const fence = "`".repeat(Math.max(2, longestRun) + 1);
    // The info string is the one place this document emits a value unescaped, so
    // it takes the only characters a language tag can be. Today `language` comes
    // from the tabs and is allowlisted on both sides, but a newline here would
    // end the fence line and start emitting the candidate's code as prose.
    const info = String(language ?? "").replace(/[^a-zA-Z0-9_+-]/g, "");
    // The exported copy is the one that outlives the tab and can be forwarded, so
    // it must not carry a verdict the session never earned either. Only the head
    // differs: the tail used to be duplicated per branch and had already drifted
    // four ways, including an untagged code fence and two different names for the
    // same section.
    return [fence + info, body, fence];
  };
  const head = report.incomplete
    ? ["## No evaluation", "", mdText(report.summary) || "(none)"]
    : [
        `## Verdict: ${verdictLabel(report.decision)}`,
        "",
        report.practiceLevel
          ? `Judged against a mid-level bar; practiced for: ${mdText(report.practiceLevel)}`
          : "Judged against a mid-level bar",
        "",
        "| Metric | Score |",
        "|---|---|",
        `| ${workTitle} | ${mdText(scoreText(report.codingScore, " / 100"))} |`,
        `| ${COMMUNICATION_SCORE_LABEL} | ${mdText(scoreText(report.communicationScore, " / 100"))} |`,
        `| Hints used | ${mdText(scoreText(report.hintsUsed))} |`,
        "",
        "## Committee summary",
        mdText(report.summary) || "(none)",
        "",
        section(`${workTitle} feedback`, report.codingFeedback),
        section(
          "Communication feedback",
          report.communicationFeedback,
        ).trimEnd(),
      ];

  // Test history is omitted entirely when no tests were run.
  const testHistoryMarkdown = testHistory.length
    ? [
        "## Test Run History",
        "",
        ...testHistory.flatMap((run) => {
          const code = String(run.code ?? "(empty code)");

          return [
            `### Run ${mdText(run.runNumber)} — ${mdText(run.timestamp)}`,
            "",
            `- Language: ${mdText(run.language)}`,
            `- Result: ${mdText(run.passed)}/${mdText(run.total)} tests passed`,
            "",
            "#### Code snapshot",
            "",
            ...fencedCodeLines(code, run.language),
            "",
            "#### Errors and test cases",
            "",
            ...(run.setupError
              ? [`**Setup error:** ${mdText(run.setupError)}`, ""]
              : []),
            ...(run.cases?.length
              ? run.cases.flatMap((item) => [
                  `**${mdText(item.label || "Test case")}** — ${
                    item.pass === true
                      ? "PASS"
                      : item.pass === false
                        ? "FAIL"
                        : "UNKNOWN"
                  }`,
                  `- Input: ${mdText(item.input ?? "(not available)")}`,
                  `- Expected: ${mdText(item.expected ?? "(not available)")}`,
                  `- Actual: ${mdText(item.got ?? "(not available)")}`,
                  ...(item.error ? [`- Error: ${mdText(item.error)}`] : []),
                  "",
                ])
              : ["No individual test results available.", ""]),
            "---",
            "",
          ];
        }),
      ]
    : [];

  return [
    `# Interview Report - ${mdText(problemTitle)}`,
    `_${at}_`,
    ...(originalProblem
      ? [
          `Original problem: [${mdText(originalProblem.title).replace(/\]/g, "\\]")}](${originalProblem.url})`,
        ]
      : []),
    ...(report.mode ? [`Mode: ${modeLabel(report.mode)}`] : []),
    ...(report.interviewLoop
      ? [`Loop: ${loopLabel(report.interviewLoop)}`]
      : []),
    ...(report.interviewMode
      ? [`Held at: ${surfaceLabel(report.interviewMode)}`]
      : []),
    ...(report.codeExecution === false
      ? ["Code execution was disabled for this interview."]
      : []),
    report.interviewContract
      ? `Contract: bundle ${report.interviewContract.bundleVersion}; live prompt ${report.interviewContract.livePromptVersion}; report prompt ${report.interviewContract.reportPromptVersion}; rubric ${report.interviewContract.rubricVersion}; report schema ${report.interviewContract.reportSchemaVersion}`
      : "Contract: legacy/unversioned",
    ...(interviewerStyle(report) ? [mdText(interviewerStyle(report))] : []),
    ...(report.rounds?.length
      ? [
          `${ROUND_BUDGETS_LABEL}: ` +
            report.rounds
              .map(
                (round) =>
                  `${round.kind} (${round.budgetMin} min, ${round.status})`,
              )
              .join("; "),
        ]
      : []),
    "",
    ...head,
    "",
    ...phaseScores,
    ...practiceNext,
    ...unclear,
    ...categoryProgress,
    ...debrief,
    ...frameworkTimeline,
    // A session with no evaluation can still be one that ended because the
    // camera saw something. Refusing to score it is not a reason to drop the
    // evidence, which `sanitizeReport` deliberately keeps.
    "## Integrity Evidence",
    evidence,
    "",
    chainNote,
    "",
    ...(atBoard
      ? boardStepsMarkdown(report, mdText)
      : [
          `## Final code (${mdText(languageLabel(language) || "not recorded")})`,
          ...(code == null ? [body] : fencedCodeLines(body, language)),
          "",
        ]),
    ...testHistoryMarkdown,
    "## Conversation transcript",
    conversation || "(no speech captured)",
    "",
  ].join("\n");
}

function frameworkTime(atMs) {
  return formatTime(Math.max(0, Math.floor(Number(atMs) / 1000)));
}

const PHASE_SCORE_NOTE =
  "REACTO/STAR phase scores are formative coaching signals, not calibrated hiring evidence. They are not weighted parts of the Coding or Communication score.";

const phaseScoreText = (score, escape) =>
  score === null ? "Not assessed" : `${escape(score)} / 100`;

/// The per-phase scores the grader already returns, grouped by framework. An
/// all-null framework is shown only when its round ran: STAR is otherwise all
/// null in a session that asked no behavioral question. A round that did not
/// run is one `reportRounds` calls skipped or not configured; naming those two
/// rather than the ones that ran keeps a status added there from hiding scores.
/// Labels come from FRAMEWORKS, not the report, so only the score is untrusted;
/// at a board they are the names the candidate was shown for the same steps.
/// Empty for an incomplete report, and when no framework qualifies, so a caller
/// emits no heading over nothing.
///
/// `unevidenced` marks a scored step the interview recorded no evidence for, so
/// a learner can see which scores rest on nothing the session kept. A report
/// with no evidence rows at all is an older one, or one whose recorder never
/// ran, and marks nothing.
function phaseScoreGroups(report, atBoard = false) {
  if (report.incomplete || !report.frameworkAssessment) return [];
  const scores = new Map(
    report.frameworkAssessment.phases.map((item) => [item.phase, item.score]),
  );
  const rows = Array.isArray(report.frameworkEvidence)
    ? report.frameworkEvidence
    : [];
  const evidenced = new Set(
    rows.filter((item) => item.kind !== "skipped").map((item) => item.phase),
  );
  const ran = new Set(
    (report.rounds || [])
      .filter((round) => !["skipped", "not_configured"].includes(round.status))
      .map((round) => round.kind),
  );
  return Object.entries(FRAMEWORKS)
    .map(([kind, framework]) => {
      const shown = frameworkChecklist(
        kind,
        [],
        atBoard ? "whiteboard" : "coding",
      );
      return {
        kind,
        ran: ran.has(kind),
        name: shown.name,
        rows: framework.steps.map((step, index) => {
          const score = scores.get(step.label) ?? null;
          return {
            label: shown.steps[index].label,
            score,
            unevidenced:
              rows.length > 0 && score !== null && !evidenced.has(step.id),
          };
        }),
      };
    })
    .filter(
      (group) => group.ran || group.rows.some((row) => row.score !== null),
    );
}

/// Beside a score whose step the interview recorded no evidence for.
const UNEVIDENCED_NOTE = "no evidence recorded";

function frameworkEvidenceMarkup(items, atBoard) {
  if (!items?.length) return "";
  return `<section aria-labelledby="framework-evidence-title">
    <h3 id="framework-evidence-title">Framework evidence</h3>
    <ol class="framework-timeline">${items
      .map(
        (item) => `<li>
      <strong>${escapeHtml(phaseName(item.phase, atBoard))}</strong>
      <span>${frameworkTime(item.atMs)} · ${escapeHtml(item.kind)} · ${escapeHtml(item.source)} · ${escapeHtml(item.confidence)}% confidence · v${escapeHtml(item.frameworkVersion)}</span>
      <p>${escapeHtml(item.summary)}</p>
    </li>`,
      )
      .join("")}</ol>
  </section>`;
}

/// Owns transcript segments and their rows together, because the two were
/// previously separate structures keyed by the same id.
///
/// One id is one turn. The agent accumulates the fragments Gemini emits and
/// republishes the whole turn under a stable `lk.segment_id`, so this only has
/// to patch a row in place. It used to reassemble sentences here by guessing
/// from timestamps, which could not see turn boundaries and never reached the
/// copy of the transcript that feeds the report prompt.
///
/// The panel follows the newest turn the way the caption bar follows Jim's,
/// with the same checks from `scroll-follow.js`: only the candidate scrolling
/// away from the end stops it, and scrolling back resumes it. A hidden panel
/// has no range, so nothing done to it while the Problem tab is open changes
/// the follow; `reveal` shows the end when the tab opens again, if following.
export function createTranscriptView(document, panel, jumpToLatest = null) {
  const rows = [];
  const rowOf = new Map();
  let following = false;
  let jumpFrame = null;
  let jumpTouch = null;
  let suppressJumpClick = false;
  // Where the panel was last seen resting, so a move since then that its
  // geometry cannot explain is the candidate's.
  let seenTop = 0;

  // The class turns the browser's scroll anchoring off (styles.css) only
  // while following: an anchor moving the panel when rows rewrap would read
  // as the candidate scrolling, but paused it is what keeps their line.
  function setFollowing(value) {
    following = value;
    panel.classList.toggle("following", value);
  }
  setFollowing(true);

  function updateJump() {
    if (!jumpToLatest) return;
    const hidden = panel.hidden || !rows.length || atScrollEnd(panel);
    // A keyboard activation hides its own control. Keep focus in the panel
    // before hiding it, without scrolling the page to that focus target.
    if (hidden && document.activeElement === jumpToLatest)
      panel.focus({ preventScroll: true });
    jumpToLatest.hidden = hidden;
  }

  function trackCandidateScroll() {
    if (jumpFrame !== null) {
      seenTop = panel.scrollTop;
      updateJump();
      return;
    }
    if (scrolledByCandidate(panel, seenTop)) {
      setFollowing(atScrollEnd(panel));
    }
    seenTop = panel.scrollTop;
    updateJump();
  }
  panel.addEventListener("scroll", trackCandidateScroll);
  panel.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && event.deltaY !== 0) interruptJump();
    },
    { passive: true },
  );
  panel.addEventListener("pointerdown", interruptJump);
  panel.addEventListener("keydown", (event) => {
    if (
      [
        "ArrowUp",
        "ArrowDown",
        "PageUp",
        "PageDown",
        "Home",
        "End",
        " ",
      ].includes(event.key)
    )
      interruptJump();
  });
  if (jumpToLatest) {
    jumpToLatest.addEventListener("click", () => {
      if (suppressJumpClick) {
        suppressJumpClick = false;
        return;
      }
      stopJump();
      setFollowing(true);
      if (document.activeElement === jumpToLatest)
        panel.focus({ preventScroll: true });
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        follow();
        return;
      }
      const from = panel.scrollTop;
      // A scroll queued before activation belongs to the previous position.
      seenTop = from;
      let started = null;
      // Bound the return regardless of transcript length. Programmatic steps
      // record their own position, just as follow() does, so a real scroll
      // can still interrupt the animation instead of being pulled back.
      function step(now) {
        started ??= now;
        const progress = Math.min((now - started) / 200, 1);
        const bottom = panel.scrollHeight - panel.clientHeight;
        const next = from + (bottom - from) * (1 - (1 - progress) ** 3);
        panel.scrollTop = Math.max(panel.scrollTop, next);
        seenTop = panel.scrollTop;
        updateJump();
        if (progress < 1) jumpFrame = requestAnimationFrame(step);
        else {
          jumpFrame = null;
          follow();
        }
      }
      jumpFrame = requestAnimationFrame(step);
    });

    function scrollPanelBy(deltaY) {
      const from = panel.scrollTop;
      const bottom = panel.scrollHeight - panel.clientHeight;
      const next = Math.min(Math.max(from + deltaY, 0), bottom);
      if (next === from) return false;
      if (jumpFrame !== null) interruptJump();
      panel.scrollTop = next;
      seenTop = panel.scrollTop;
      setFollowing(atScrollEnd(panel));
      updateJump();
      return true;
    }

    jumpToLatest.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey || event.deltaY === 0) return;
        const scale =
          event.deltaMode === 1
            ? WHEEL_LINE_PX
            : event.deltaMode === 2
              ? panel.clientHeight
              : 1;
        if (!scrollPanelBy(event.deltaY * scale)) return;
        event.preventDefault();
      },
      { passive: false },
    );
    jumpToLatest.addEventListener("touchstart", (event) => {
      if (event.touches.length !== 1) {
        jumpTouch = null;
        return;
      }
      const touch = event.touches[0];
      jumpTouch = {
        id: touch.identifier,
        originY: touch.clientY,
        previousY: touch.clientY,
        moved: false,
      };
    });
    jumpToLatest.addEventListener(
      "touchmove",
      (event) => {
        if (!jumpTouch) return;
        const touch = Array.from(event.changedTouches).find(
          ({ identifier }) => identifier === jumpTouch.id,
        );
        if (!touch) return;
        const distance = jumpTouch.originY - touch.clientY;
        if (!jumpTouch.moved && Math.abs(distance) < TOUCH_DRAG_PX) return;
        const deltaY = jumpTouch.previousY - touch.clientY;
        jumpTouch.moved = true;
        jumpTouch.previousY = touch.clientY;
        // A gesture the page already scrolls stays with the page. One this
        // handler claimed stays with the transcript, even past its edge.
        if (event.cancelable && scrollPanelBy(deltaY)) event.preventDefault();
      },
      { passive: false },
    );
    const finishTouch = (event) => {
      if (
        !jumpTouch ||
        !Array.from(event.changedTouches).some(
          ({ identifier }) => identifier === jumpTouch.id,
        )
      )
        return;
      const { moved } = jumpTouch;
      jumpTouch = null;
      if (!moved) return;
      // A completed touch drag can synthesize a compatibility click after
      // touchend. Ignore it without taking the next deliberate tap.
      suppressJumpClick = true;
      setTimeout(() => {
        suppressJumpClick = false;
      });
    };
    jumpToLatest.addEventListener("touchend", finishTouch);
    jumpToLatest.addEventListener("touchcancel", finishTouch);
    updateJump();
  }
  // A resize moves the end without a scroll event; Node has no observer.
  if (globalThis.ResizeObserver)
    new ResizeObserver(() => {
      trackCandidateScroll();
      if (rows.length) follow();
    }).observe(panel);

  function follow() {
    // panel.scrollTop, not scrollIntoView: below the 1024px breakpoint the
    // page scrolls too, and the candidate's place in it is not ours to move.
    if (following && jumpFrame === null) panel.scrollTop = panel.scrollHeight;
    // The follow and the clamp from new text both queue an event that is not
    // the candidate's.
    seenTop = panel.scrollTop;
    updateJump();
  }

  function stopJump() {
    if (jumpFrame !== null) cancelAnimationFrame(jumpFrame);
    jumpFrame = null;
  }

  function interruptJump() {
    if (jumpFrame === null) return;
    stopJump();
    setFollowing(atScrollEnd(panel));
    seenTop = panel.scrollTop;
    updateJump();
  }

  function render(row) {
    // A scroll the candidate made can still be queued, and this follow would
    // write over it; the panel has already moved, though.
    trackCandidateScroll();
    if (!row.body) {
      // The panel ships with an empty-state placeholder; the first real row
      // replaces it.
      if (rows.length === 1) {
        panel.replaceChildren();
        // Scrolling the empty state was not rereading a turn.
        setFollowing(true);
      }
      const element = document.createElement("div");
      element.className = `transcript-row ${row.speaker === "interviewer" ? "alex" : "you"}`;
      const inner = document.createElement("div");
      const who = document.createElement("p");
      who.textContent = row.speaker === "interviewer" ? "Jim" : "You";
      row.body = document.createElement("p");
      inner.append(who, row.body);
      element.append(inner);
      panel.append(element);
    }
    // textContent, not innerHTML: transcript text is remote input. A stage
    // direction read aloud is kept in the row, which history and the report
    // read, and only kept off the panel.
    // Once hidden, always hidden: a shorter republish of the same turn may
    // lack the label and must not bring the line back.
    row.hidden ||=
      row.speaker === "interviewer" && isStageDirectionLeak(row.text);
    if (row.hidden) row.body.textContent = STAGE_DIRECTION_HIDDEN;
    else row.body.textContent = row.final ? row.text : `${row.text}...`;
    follow();
  }

  return {
    /// Called when the Transcript tab opens: the observer saw the hidden
    /// panel at 0, and would take the place it reopens at for a scroll by
    /// the candidate. Before the first turn the empty state stays put.
    reveal() {
      if (rows.length) follow();
      else updateJump();
    },
    conceal() {
      stopJump();
      updateJump();
    },
    upsert(id, speaker, text, final, at = Date.now()) {
      let row = rowOf.get(id);
      if (!row) {
        row = { id, speaker, text: "", final, at, body: null };
        rows.push(row);
        rowOf.set(id, row);
      }
      // A late republish of an earlier state must not shorten the row or
      // reopen a turn the agent already closed. Timestamps come from the
      // browser clock and two updates can land in the same millisecond, so
      // a closed turn is also final against anything still calling itself
      // in progress.
      if (at < row.at || (row.final && !final)) return;
      Object.assign(row, { text: text.trim(), final, at });
      render(row);
    },
    get size() {
      return rows.length;
    },
    values() {
      return [...rows];
    },
  };
}
