#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP" || true' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "${REPORT_PARITY_CHECK_VALIDATE_FIXTURES_ONLY:-}" ]; then
    PY_CAPTURE="$ROOT/tests/golden/report-python.json" CASE_COUNTS_MODULE="$ROOT/scripts/judge-case-counts.cjs" node << 'NODE'
const fs = require("fs");
const { reportCaseCounts } = require(process.env.CASE_COUNTS_MODULE);
const capture = JSON.parse(fs.readFileSync(process.env.PY_CAPTURE, "utf8"));
function assert(condition, message) {
  if (!condition) {
    console.error(message);
    process.exit(1);
  }
}
assert(capture.problemTitle === "Two Sum", "report reference problem mismatch");
assert(reportCaseCounts(capture.testResultText).passed === 0, "report reference should have zero passing cases");
assert(Array.isArray(capture.reportKeys), "report reference missing keys");
for (const key of ["codingScore", "communicationScore", "decision", "summary", "codingFeedback", "communicationFeedback", "hintsUsed"]) {
  assert(capture.reportKeys.includes(key), `report reference missing ${key}`);
}
NODE
    exit 0
fi

run_capture()
{
    output=$1
    attempt=1
    while [ "$attempt" -le 2 ]; do
        status=0
        BROWSER_CHECK_AGENT=rust BROWSER_CHECK_FLOW=report BROWSER_CHECK_CAPTURE="$output" "$ROOT/scripts/browser-check.sh" || status=$?

        # A check stopped by a signal is not one to pay for again.
        [ "$status" -le 128 ] || exit "$status"

        # The `${...}` inside the single quotes is a JavaScript template literal
        # that node expands, not a shell expansion this script wants back.
        # shellcheck disable=SC2016
        if [ "$status" = 0 ] \
            && CAPTURE="$output" node -e 'const c=JSON.parse(require("fs").readFileSync(process.env.CAPTURE,"utf8")); if (c.report?.error === true) { console.error(`rust report fallback: ${String(c.report.summary || "").slice(0, 240)}`); process.exit(1); }'; then
            return 0
        fi
        attempt=$((attempt + 1))
    done
    return 1
}

run_capture "$TMP/rust.json"

PY_CAPTURE="$ROOT/tests/golden/report-python.json" RUST_CAPTURE="$TMP/rust.json" WEB_ROOT="$ROOT/web" CASE_COUNTS_MODULE="$ROOT/scripts/judge-case-counts.cjs" node << 'NODE'
const fs = require("fs");
const { reportCaseCounts, validateReportCaseCount } = require(process.env.CASE_COUNTS_MODULE);
const python = JSON.parse(fs.readFileSync(process.env.PY_CAPTURE, "utf8"));
const rust = JSON.parse(fs.readFileSync(process.env.RUST_CAPTURE, "utf8"));
// The Python reference was captured when the heading was the published title.
// The Rust interview now shows the scenario it poses for the same problem, read
// off the generated map rather than copied here.
const scenario = JSON.parse(fs.readFileSync(`${process.env.WEB_ROOT}/problem-pages.json`, "utf8"))["two-sum"].title;

function assert(condition, message) {
  if (!condition) {
    console.error(message);
    process.exit(1);
  }
}

function shape(report, mode) {
  assert(report && typeof report === "object", `${mode}: missing report`);
  assert(report.error !== true, `${mode}: fallback report`);
  assert(Number.isInteger(report.codingScore) && report.codingScore >= 0 && report.codingScore <= 100, `${mode}: bad coding score`);
  assert(
    report.communicationScore === null ||
      (Number.isInteger(report.communicationScore) && report.communicationScore >= 0 && report.communicationScore <= 100),
    `${mode}: bad communication score`,
  );
  assert(["HIRE", "NO_HIRE"].includes(report.decision), `${mode}: bad decision`);
  assert(typeof report.summary === "string", `${mode}: bad summary`);
  assert(Array.isArray(report.codingFeedback?.strengths), `${mode}: bad coding strengths`);
  assert(Array.isArray(report.codingFeedback?.improvements), `${mode}: bad coding improvements`);
  assert(Array.isArray(report.communicationFeedback?.strengths), `${mode}: bad communication strengths`);
  assert(Array.isArray(report.communicationFeedback?.improvements), `${mode}: bad communication improvements`);
  if (report.communicationScore === null) {
    assert(report.communicationFeedback.strengths.length === 0, `${mode}: silent report has communication strengths`);
    assert(report.communicationFeedback.improvements.length === 0, `${mode}: silent report has communication improvements`);
  }
  assert(Number.isInteger(report.hintsUsed) && report.hintsUsed >= 0, `${mode}: bad hints`);
  return Object.keys(report).sort().join(",");
}

assert(python.problemTitle === "Two Sum", "python problem mismatch");
assert(rust.problemTitle === scenario, "rust problem mismatch");
// The title above and the heading it matched are read from the same map, so
// they agree even when the map has the published title in it.
assert(rust.problemTitle !== python.problemTitle, "rust interview shows the published title");
// The saved total is historical; only the live total follows the current judge.
const referenceResults = reportCaseCounts(python.testResultText);
const liveResults = validateReportCaseCount(rust.testResultText, "two-sum");
assert(referenceResults.passed === liveResults.passed, "passing test count mismatch");
assert(Array.isArray(python.reportKeys), "python reference missing report keys");
assert(python.reportKeys.join(",") === shape(rust.report, "rust"), "report key mismatch");
console.log(`report parity comparison passed: problem=${python.problemTitle} tests=${rust.testResultText} rustDecision=${rust.report.decision} rustScores=${rust.report.codingScore}/${rust.report.communicationScore}`);
NODE
