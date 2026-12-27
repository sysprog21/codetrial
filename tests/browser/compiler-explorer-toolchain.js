import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { generateHarness } from "../../web/compiler-explorer.js";
import { runCompiledOutput, compiledSkip, pythonSkip } from "./source.js";
import { judges } from "./compiler-explorer-fixture.js";

export const run = promisify(execFile);

export const noCc = compiledSkip("c");

export const noGpp = compiledSkip("cpp");

export const noJava = compiledSkip("java");

export const noPython = pythonSkip();

/// Whether cc builds and runs a program under AddressSanitizer. A write one
/// slot past a global array lands on whatever the linker put next to it, so
/// without the sanitizer such a write can go unseen on one platform and crash
/// on another; under it the write itself fails the run.
function sanitizes() {
  const dir = mkdtempSync(join(tmpdir(), "codetrial-asan-"));
  try {
    const source = join(dir, "probe.c");
    const binary = join(dir, "probe");
    writeFileSync(source, "int main(void) { return 0; }\n");
    execFileSync("cc", ["-fsanitize=address", source, "-o", binary], {
      stdio: "ignore",
    });
    execFileSync(binary, [], {
      stdio: "ignore",
      env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
    });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const noAsan =
  noCc || (sanitizes() ? false : "cc cannot build with AddressSanitizer");

// Fixtures select a bank judge and may override only its cases.
export function runJudgeOutput(
  language,
  id,
  candidate,
  cases = judges[id].cases,
  flags = [],
) {
  return runCompiledOutput(language, { ...judges[id], cases }, candidate, {
    flags,
  });
}

export const runJudge = async (...args) =>
  (await runJudgeOutput(...args)).results;

export const noDevFull = existsSync("/dev/full") ? false : "needs /dev/full";

/// The exit status of the C++ harness for judge `id` run with stdout on
/// /dev/full, where writes fail with ENOSPC once the stream flushes.
export async function cppStatusOnFullStdout(id, candidate) {
  const dir = mkdtempSync(join(tmpdir(), "codetrial-cpp-full-"));
  const full = openSync("/dev/full", "w");
  try {
    const source = join(dir, "solution.cpp");
    const binary = join(dir, "solution");
    writeFileSync(source, generateHarness("cpp", judges[id], candidate));
    await run("g++", ["-std=c++20", source, "-o", binary]);
    return spawnSync(binary, {
      stdio: ["ignore", full, "ignore"],
      timeout: 10000,
    }).status;
  } finally {
    closeSync(full);
    rmSync(dir, { recursive: true, force: true });
  }
}
