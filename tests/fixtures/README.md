# Cross-implementation fixtures

Every data-channel topic has two implementations: a producer in `web/lib.js`
and a consumer in `src/agent.rs`. Each was only ever tested against itself,
which is how the integrity hash diverged. Both sides passed their own tests,
the agent refused every event the browser sent, the gate stayed green, and
every camera interview shipped a report whose evidence section read
"(none captured)".

These files are real producer output fed to the real consumer. They are the
only thing in the repo that crosses that boundary.

| File | Producer | Consumer |
|---|---|---|
| `code-update.json` | `codeUpdatePayload` | `apply_code_update` |
| `report-recovery.json` | `reportRecoveryLimits` in `web/report-recovery.js` | `recovery_metadata`, `recovery_notice`, `REPORT_TIMEOUT` |
| `control.json` | `drawingActivityPayload`, `thinkingPayload`, `yieldTurnPayload`, `timeWarningPayload`, `endInterviewPayload`, `retryReportPayload`, `skipReportPayload`, `startupSyncPayload` | `apply_control`, `recovery_request`, `skip_request`, `handle_candidate_packet` in `src/livekit/startup/readiness.rs` |
| `startup-receipt.json` | `startupReceipt` in `web/lib.js` | `is_startup_receipt` in `src/livekit/startup/readiness.rs` |
| `test-results.json` | `testPayload` | `apply_test_results` |
| `integrity-chain.json` | `integrityEventPayload` | `apply_integrity` |
| `task-action.json`, `task-edit.json`, `task-revision.json`, `task-run.json`, `task-start.json`, `task-end.json`, `task-connected.json`, `task-thinking.json` | `taskActionPayload`, `taskEditPayload`, `taskRevisionPayload`, `taskRunPayload`, `taskStartPayload`, `taskEndPayload`, `taskConnectedPayload`, `taskThinkingPayload` in `web/lib.js` | the typed messages `TaskSession::receive` parses, checked in `tests/unit/tasks/session.rs` |
| `task-state.json`, `task-error.json`, `task-review.json` | written by the generator; the Rust side that must agree is `TaskSession::snapshot` (state), `ErrorMessage` (error) and `tasks::report` (review) | `web/task.js`, driven from these files by `tests/browser/task-workspace.test.js` and `task-controller.test.js`; Rust reads them in `tests/unit/tasks/session.rs` and `report.rs` |
| `acquisition-report.json` | `Arming::report` in `src/livekit/probe/acquisition.rs`, written by `acquisition_report_is_the_wire_fixture_the_consumer_reads` (regenerate with `CODETRIAL_UPDATE_FIXTURES=1 cargo test --lib acquisition_report_is_the_wire`) | `scripts/long-interview-evidence.cjs`, read by `tests/browser/long-interview-evidence.test.js` |
| `interview-ending.json` | `interview_ending_message` in `src/livekit/startup/packets.rs`, written by `the_interview_ending_message_is_the_shape_the_page_parses` (regenerate with `CODETRIAL_UPDATE_FIXTURES=1 cargo test --lib the_interview_ending_message_is_the_shape_the_page_parses`) | `receiveControl` in `web/interview.js`, read by `tests/browser/turn-taking.test.js` |

`close-dates.json` is not wire data either: close-date strings with the verdict both `parse_close` (`tests/unit/tasks/package.rs`) and `valid_close` (`tests/test_task_package.py`) must give, so the server and the packaging tool refuse and accept the same dates.

`tests/fixtures/task-mode/` is not wire data: it is the packaged task set, its
encrypted package and the patches both the server and the packaging tool must
refuse, shared by the Rust and Python tests.

`tests/fixtures/candidates/` is not wire data either: it is the code a
candidate would type, which the browser tests hand to a compiled harness or to
the Python driver, one folder per test file and read through
`candidateSource` in `tests/browser/source.js`. Correct answers are named by
judge id (`two-sum.c`), and an answer a test expects the harness to refuse
adds what is wrong with it (`copy-list-with-random-pointer.shallow-loop.c`).
They are not reference solutions for a judge's expected values, and Ruff skips
them, since the Python ones lean on names the driver defines.

## Regenerating

Both startup payloads travel from the browser to the agent on `control`.
`startup_sync` asks the agent to resend its existing readiness state; it does
not request another opening generation. `startup_received` acknowledges the
exact startup failure bytes using their SHA-256 digest as `deliveryId`. The
agent accepts that receipt only from the interview's original candidate.

```sh
node scripts/gen-wire-fixtures.mjs
```

Do not hand-edit them. A hand-edited fixture is a second implementation of the
producer, which is the problem these exist to catch.

The generator is deterministic: timestamps are fixed values rather than clock
reads, so `--check` can tell a stale fixture from a fresh one.
`scripts/test.sh` runs `--check`, so changing a producer without regenerating
fails the gate instead of waiting for someone to notice.

Regenerating on its own proves nothing. After a producer change, run
`cargo test --test agent`, which is where a real divergence shows up as a
failure naming what the two sides now disagree about.

## What the fixtures have to keep covering

- One integrity `detail` at the 80-character bound. That is the case that
  broke: the browser truncated to 160 and the agent normalized to 80 before
  recomputing the hash, so anything longer was unverifiable by construction.
- One case per language tab in `web/interview.js`. A tab the agent's allowlist
  does not know changes the editor and nothing else, and the interviewer never
  acknowledges the click.
- A test run that passed, one that failed, and one that could not start. The
  agent picks its reaction from `passed`, `total`, and `setupError`; a renamed
  field congratulates a candidate whose tests failed.
- A test run whose values were cut beside a character outside the Basic
  Multilingual Plane, in a failure and in a case the candidate added, the two
  lists that carry values. `renderValue` cuts at 117 UTF-16 units, and a cut
  between the two halves of a pair leaves a lone surrogate, which the agent's
  parser refuses along with the whole packet.

## Other fixtures here

`visual-shift.css` is not a wire fixture. It is a deliberate layout break used
by `scripts/visual-parity-check.sh` to prove the visual check can fail.

`framework-evaluation-cases.json` is a versioned product-policy corpus rather
than producer output. Each closed-shape scenario names its coverage, production
reaction path, required and forbidden policy phrases, trusted framework evidence,
hint count, round-gate result, and assessable phases. Add a scenario only when its
reaction assertions would fail for the wrong interviewer behavior and its evidence
assertions pass through `record_framework_evidence` and `final_report`; never paste
model-generated scores into this fixture. Run `cargo test --test agent
framework_evaluation_scenarios` to review it locally.

`interviewer-incidents/cases.json` is a hand-written corpus of interviewer
incidents and controls, not producer output; `docs/interviewer-quality.md`
says what it holds and how `cargo test --test interviewer_incidents` checks
it. Write a new case in the bank's scenario wording, never from a learner's
own note, and label only interviewer turns.

`answer-checks.json` is hand-written too: one case per practice checker in
`checkAnswer` (`web/lib.js`), with an answer it must accept and one it must
reject, taken from the bank's own judges. `tests/browser/lib.test.js` runs
it, and fails when `src/tasks/validation.rs` allows a checker it has no case
for; the server's port of the indexPair checker (tests/unit/agent/problems.rs)
runs that checker's case.

`played-run-labels.json` holds the turns the offline turn checkers flagged in
four paid played-candidate runs (the Gemini text stand-in, two-sum), each
labelled by hand as real, a misread, or one request in two clauses.
`cargo test --test played_run_labels` keeps a real fault caught and lists each
misread with why; a fixed checker deletes its rows from that list.
