#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP" || true' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

BROWSER_CHECK_AGENT=rust BROWSER_CHECK_CAPTURE="$TMP/rust.json" "$ROOT/scripts/browser-check.sh"

PY_CAPTURE="$ROOT/tests/golden/browser-python.json" RUST_CAPTURE="$TMP/rust.json" WEB_ROOT="$ROOT/web" node << 'NODE'
const fs = require("fs");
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

// The interviewer's display name deliberately differs from the Python
// reference, so parity is that the interviewer opens the conversation, not that
// both implementations label that speaker identically.
const openedWithInterviewer = (capture) =>
  typeof capture.firstTranscriptSpeaker === "string"
  && capture.firstTranscriptSpeaker !== ""
  && capture.firstTranscriptSpeaker !== "you";

assert(python.problemTitle === "Two Sum", `${python.mode}: wrong problem`);
assert(rust.problemTitle === scenario, `${rust.mode}: wrong problem`);
for (const capture of [python, rust]) {
  assert(["Listening", "Thinking", "Speaking"].includes(capture.agentState), `${capture.mode}: missing assistant state`);
  assert(capture.transcriptSegmentCount > 0, `${capture.mode}: missing transcript`);
  assert(openedWithInterviewer(capture), `${capture.mode}: missing interviewer transcript`);
}
assert(Array.isArray(rust.rustAgentParticipants) && rust.rustAgentParticipants.length === 1, "rust room was not isolated to one agent");
console.log(`browser parity comparison passed: problem=${python.problemTitle} as ${rust.problemTitle} rustState=${rust.agentState} firstSpeaker=${python.firstTranscriptSpeaker}/${rust.firstTranscriptSpeaker}`);
NODE
