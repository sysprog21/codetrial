// Shared helpers for the browser tests: reading source, and launching one.
//
// These tests read `web/*.js` and assert on text, because nothing here can
// execute `web/interview.js`. That makes them tripwires rather than proofs, and
// a tripwire that fails OPEN is worse than none: every copy of the
// function-body slicer used to terminate on `"\nfunction "`, so a body whose
// next sibling was an `async function` ran on to the end of the file and the
// assertions against it passed against unrelated code. `web/interview.js`
// declares fifteen `async function`s, so that was one edit away from happening.

import assert from "node:assert/strict";
import { REQUEST_TIMEOUT_MS } from "../../web/request.js";
import { createServer } from "node:http";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { execFile, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, sep } from "node:path";
import {
  generateHarness,
  parseCompilerResults,
  MAX_QUAD_TREE_NODES,
} from "../../web/compiler-explorer.js";
import { cutText } from "../../web/lib.js";
import {
  EMPTY_ERROR,
  ERROR_LENGTH,
  ERROR_NAME_WIDTH,
  clipName,
  errorText,
  pythonDriver,
  runnerSpec,
  withOutputCapture,
} from "../../web/runners.js";

export { runnerSpec };

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/// A Python function Ruff rewrites in spacing, indentation and quotes, and what
/// it writes at four spaces, shared so the formatter's tests and the editor's
/// agree on one pair.
export const PYTHON_MESSY =
  "def f( a,b ):\n  if a:\n      return b\n  return 'x'\n";
export const PYTHON_TIDY =
  'def f(a, b):\n    if a:\n        return b\n    return "x"\n';

/// Asserts that `snippet` occurs in `source` once both have their whitespace
/// removed and a comma before a closing bracket dropped, so an assertion on
/// formatted source reads the same whether or not the formatter wrapped a call
/// and gave it a trailing comma. Whitespace inside a string literal goes too,
/// so a snippet whose meaning rests on a space in a string needs its own check.
/// The failure names the snippet, which a bare boolean in assert.ok would not.
export function assertIncludesCompact(source, snippet, message) {
  const compact = (text) =>
    text.replace(/\s+/g, "").replace(/,(?=[)\]}])/g, "");
  assert.ok(
    compact(source).includes(compact(snippet)),
    `${message ?? "source text is missing"}: ${snippet}`,
  );
}

export function read(name) {
  return readFileSync(join(root, name), "utf8");
}

/// leaveRoom and the helpers it calls in web/interview.js, helpers first.
export const LEAVE_ROOM = [
  "warnBeforeUnload",
  "updateBeforeUnloadGuard",
  "restoreRoomDeparture",
  "leaveRoom",
];

/// The source of LEAVE_ROOM, ready to evaluate in a scope of stubs.
export function leaveRoomSource(script) {
  return LEAVE_ROOM.map((name) => `${functionBody(script, name)}\n}`).join(
    "\n",
  );
}

export async function waitInViewport(page, selector) {
  await page.waitForFunction((selector) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect();
    return (
      rect?.width > 0 &&
      rect.height > 0 &&
      rect.left >= 0 &&
      rect.right <= innerWidth &&
      rect.top >= 0 &&
      rect.bottom <= innerHeight
    );
  }, selector);
}

/// A candidate's code that a test hands to a harness or a driver, kept under
/// `tests/fixtures/candidates/<test>/` so it reads as its own language rather
/// than as a string with its backslashes doubled.
export function candidateSource(name) {
  return read(`tests/fixtures/candidates/${name}`);
}

/// The worker runWorker builds around `code`: the console capture, the code,
/// then the runner. Unlike runWorker it binds no entry, so `code` sets
/// `self.__codetrialEntry` itself, or a test with no code sets it on `self`.
export function jsWorkerSource(code = "") {
  const runners = read("web/runners.js");
  const start = runners.indexOf("const JS_RUNNER_SOURCE = `");
  assert.notEqual(start, -1, "JS_RUNNER_SOURCE is gone from web/runners.js");
  const stop = runners.indexOf("\n  `;\n", start);
  assert.notEqual(stop, -1, "JS_RUNNER_SOURCE has no closing delimiter");
  const source = runners.slice(start, stop + "\n  `;".length);
  // The names runners.js splices into the worker, given the same values here.
  const spliced = {
    MAX_QUAD_TREE_NODES,
    ERROR_LENGTH,
    ERROR_NAME_WIDTH,
    EMPTY_ERROR,
    clipName,
    cutText,
    errorText,
  };
  const known = Object.keys(spliced).reduce(
    (text, name) =>
      text
        .replaceAll(`\${${name}}`, "")
        .replaceAll(`\${JSON.stringify(${name})}`, ""),
    source,
  );
  assert.doesNotMatch(
    known,
    /\$\{/,
    "an interpolation here would read from a scope it no longer has",
  );
  return (
    withOutputCapture(code).code +
    "\n" +
    runInNewContext(source + "\nJS_RUNNER_SOURCE;", spliced)
  );
}

export function runJsWorker(code, spec) {
  let response;
  const self = { postMessage: (message) => (response = message) };
  runInNewContext(jsWorkerSource(code), { self, performance });
  self.onmessage({ data: { spec: runnerSpec(spec), name: spec.entry } });
  return JSON.parse(JSON.stringify(response)).results;
}

const toolProbes = new Map();
function probeTool(command, versionArg) {
  const key = JSON.stringify([command, versionArg]);
  if (!toolProbes.has(key)) {
    const probe = spawnSync(command, [versionArg], {
      encoding: "utf8",
      timeout: 10000,
    });
    const skip =
      probe.error?.code === "ENOENT" ? `${command} is not installed` : false;
    const failure = skip
      ? undefined
      : probe.error
        ? `${command} did not start: ${probe.error.message}`
        : probe.status !== 0
          ? `${command} ${versionArg} exited with ${probe.status ?? probe.signal}: ${probe.stderr.trim()}`
          : undefined;
    toolProbes.set(key, { skip, failure });
  }
  return toolProbes.get(key);
}

const toolchains = {
  c: { compiler: "cc", flags: ["-std=c17"], file: "candidate.c" },
  cpp: { compiler: "g++", flags: ["-std=c++20"], file: "candidate.cpp" },
  java: { compiler: "javac", flags: [], file: "Main.java" },
};

function compiledProbes(language) {
  const { compiler } = toolchains[language];
  return [
    probeTool(compiler, language === "java" ? "-version" : "--version"),
    ...(language === "java" ? [probeTool("java", "-version")] : []),
  ];
}

export function compiledSkip(language) {
  const probe = compiledProbes(language).find((p) => p.skip || p.failure);
  return probe ? probe.skip || probe.failure : false;
}

const runProcess = promisify(execFile);

/// The parsed results, and the raw stdout for what the answer printed around them.
export async function runCompiledOutput(
  language,
  spec,
  code,
  { flags = [], transformHarness = (source) => source, env = {} } = {},
) {
  for (const probe of compiledProbes(language)) {
    assert.equal(probe.skip, false, probe.skip);
    assert.equal(probe.failure, undefined, probe.failure);
  }
  const dir = mkdtempSync(join(tmpdir(), "codetrial-harness-"));
  try {
    const config = toolchains[language];
    const source = join(dir, config.file);
    const binary = join(
      dir,
      process.platform === "win32" ? "candidate.exe" : "candidate",
    );
    writeFileSync(
      source,
      transformHarness(generateHarness(language, runnerSpec(spec), code)),
    );
    await runProcess(
      config.compiler,
      language === "java"
        ? [source]
        : [...config.flags, ...flags, source, "-o", binary],
      { timeout: 60000 },
    );
    // The harness never frees what a case built, so the leak report
    // AddressSanitizer prints at exit would fail every sanitized run. Every
    // run keeps the caller's environment, with any variable a test sets.
    const options = {
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 1 << 24,
      env: flags.some((flag) => flag.startsWith("-fsanitize"))
        ? { ...process.env, ...env, ASAN_OPTIONS: "detect_leaks=0" }
        : { ...process.env, ...env },
    };
    const { stdout } = await runProcess(
      language === "java" ? "java" : binary,
      language === "java" ? ["-cp", dir, "Main"] : [],
      options,
    );
    const parsed = parseCompilerResults(stdout);
    assert.equal(parsed.setupError, undefined, parsed.setupError);
    return { results: parsed.results, stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const runCompiled = async (...args) =>
  (await runCompiledOutput(...args)).results;

const pythonCommand = () => process.env.PYTHON || "python3";
export const pythonSkip = () => probeTool(pythonCommand(), "--version").skip;

// Pyodide returns the driver's last expression; CPython's exec does not.
const pythonHost = `
import ast, contextlib, json, sys
request = json.load(sys.stdin)
module = ast.parse(request["driver"])
last = module.body.pop()
scope = {"_CODETRIAL_CODE": request["code"], "_CODETRIAL_SPEC": request["spec"]}
with contextlib.redirect_stdout(sys.stderr):
    exec(compile(module, "<driver>", "exec"), scope)
    try:
        reply = eval(compile(ast.Expression(last.value), "<driver>", "eval"), scope)
    finally:
        # Pyodide keeps one interpreter for every run, so a stdout the driver
        # left replaced, even by an exception it passed on, would take what
        # the next run prints outside a case.
        if sys.stdout is not sys.stderr:
            raise SystemExit("the driver left sys.stdout replaced")
print(reply)
`;

/// The driver run once per code, in one interpreter and one set of globals,
/// as the Pyodide worker keeps both across the runs of an interview.
const pythonHostRuns = `
import ast, contextlib, json, sys
request = json.load(sys.stdin)
module = ast.parse(request["driver"])
last = module.body.pop()
scope = {"_CODETRIAL_SPEC": request["spec"]}
replies = []
with contextlib.redirect_stdout(sys.stderr):
    for code in request["codes"]:
        scope["_CODETRIAL_CODE"] = code
        exec(compile(module, "<driver>", "exec"), scope)
        replies.append(eval(compile(ast.Expression(last.value), "<driver>", "eval"), scope))
print("\\n".join(replies))
`;

export function runPythonDriverRuns(codes, spec) {
  const command = pythonCommand();
  const result = spawnSync(
    command,
    ["-I", "-X", "utf8", "-c", pythonHostRuns],
    {
      input: JSON.stringify({
        driver: pythonDriver,
        codes,
        spec: JSON.stringify(runnerSpec(spec)),
      }),
      encoding: "utf8",
      timeout: 10000,
    },
  );
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  // One reply a line: the host joins the driver's own JSON rather than parse
  // it, since json reads the builtins a run may have rebound.
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

export function runPythonDriver(code, spec) {
  const command = pythonCommand();
  const probe = probeTool(command, "--version");
  assert.equal(probe.skip, false, probe.skip);
  assert.equal(
    probe.failure,
    undefined,
    `${probe.failure}\nSelect a working interpreter with PYTHON=python or PYTHON=py (or its full path).`,
  );
  const result = spawnSync(command, ["-I", "-X", "utf8", "-c", pythonHost], {
    input: JSON.stringify({
      driver: pythonDriver,
      code,
      spec: JSON.stringify(runnerSpec(spec)),
    }),
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

/// `web/interview.js` and the modules it hands its bindings to.
///
/// One list, in one place, because every assertion that reads it is a
/// whole-path one. "setSinkId targets Jim and nothing else" and "the avatar
/// never reads the candidate's microphone" are properties of the interview
/// path, not of a filename, and a per-test subset of that path quietly stops
/// covering whatever moves outside it. Five copies of this list would mean a
/// seventh module is covered by none of them until all five are edited, which
/// is the fail-open this file exists to warn about.
///
/// `interview_path_is_read_whole` in dom-contract.test.js keeps it honest: it
/// derives the same set from the source and fails when the two disagree.
export const INTERVIEW_SOURCES = [
  "web/interview.js",
  "web/workspace.js",
  "web/audio-output.js",
  "web/captions.js",
  "web/integrity.js",
  "web/recording-state.js",
  "web/local-recorder.js",
  "web/replay-feed.js",
  "web/avatar/stage.js",
];

/// The interview path as one text.
///
/// The whole-file checks that read this are the kind a split defeats:
/// `doesNotMatch` over one file says nothing about the sibling the code moved
/// into, and an allowlist counted per file stops counting the call sites that
/// left. Read together, the property the assertion was written for survives the
/// move, because it was a property of the path and not of a filename.
export function interviewSource() {
  return INTERVIEW_SOURCES.map(read).join("\n");
}

/// Loads named functions out of web/interview.js against `scope`, which stands
/// in for the module around them. Names not in `scope` fall through to the
/// real globals, which is how `JSON` and `TextDecoder` reach them. With
/// `stubMissing` every other name outside `scope`, globals such as `JSON`
/// included, resolves to a stub that takes any call, property or spread, so a
/// test names only the bindings whose effect it asserts.
export function loadInterview(names, scope, { stubMissing = false } = {}) {
  const source = read("web/interview.js");
  const bodies = names.map((name) => `${functionBody(source, name)}\n}`);
  const exports = `{ ${names.join(", ")} }`;
  const stub = new Proxy(function () {}, {
    get: (_, key) => (key === Symbol.iterator ? function* () {} : stub),
    apply: () => stub,
  });
  // Values rather than bindings: stubbed, `x === undefined` would quietly take
  // the wrong branch.
  const values = new Set(["undefined", "NaN", "Infinity"]);
  const has = (target, key) =>
    key in target || (stubMissing && !values.has(key));
  const get = (target, key) =>
    key in target || !stubMissing || key === Symbol.unscopables
      ? target[key]
      : stub;
  return new Function(
    "scope",
    `with (scope) { ${bodies.join("\n")}\n return ${exports}; }`,
  )(new Proxy(scope, { has, get }));
}

/// Shared default scope for loading `endInterview` out of `web/interview.js`.
/// Callers spread only the bindings their test observes.
export function endInterviewScope(overrides = {}) {
  const scope = {
    state: {
      phase: "live",
      reportReceiving: false,
      endsAt: 1,
      language: "javascript",
      agentIdentity: "agent",
      runningTests: false,
    },
    endPublished: false,
    exampleBoard: null,
    strict: false,
    nodes: {
      mutedSpeechReminder: { hidden: false },
      ending: { hidden: true },
      frameworkHint: { hidden: false },
      end: { disabled: false },
      forceReport: { hidden: true },
      skipReport: { hidden: true },
      endingDetail: { textContent: "" },
      endingElapsed: { textContent: "" },
      leaveRoom: { hidden: true },
    },
    editorFind: { syncLock() {} },
    mutedSpeech: { stop() {} },
    clearCaptions() {},
    localRecording: { finish() {} },
    frameworkHintTimer: null,
    resultsWaiting: false,
    codePublishTimer: null,
    pendingLanguagePublish: null,
    flushPendingCodePublish() {},
    recordReplay() {},
    currentCode: () => "",
    whiteboard: false,
    flushReplay: () => Promise.resolve(),
    clearCandidateCases() {},
    roomInterviewer: () => null,
    roomParticipants: () => [],
    startEndingClock() {},
    REPORT_ESCAPE_WAIT_MS: 60_000,
    endingEscape: [],
    publish: () => true,
    topics: { control: "control" },
    endInterviewPayload: () => ({}),
    activeRun: Promise.resolve(),
    resultsSent: Promise.resolve(),
    RESULTS_BEFORE_END_MS: 2000,
    boardUploadsSettled: () => Promise.resolve(),
    setTimeout: () => 0,
    showReport() {},
    ...overrides,
  };
  return scope;
}

/// The modules `interview.js` initialises, read back out of the source rather
/// than listed a second time. A cluster split out of the page script announces
/// itself with an `init*` export and an `init*(...)` call, so this finds the
/// ones a hand-written list would have missed.
export function initialisedModules() {
  const page = read("web/interview.js");
  const called = new Set(
    captures(page, /^(?:const \w+ = )?(init[A-Z]\w*)\(/gm),
  );
  if (/\bmountWorkspace\(/.test(page)) called.add("mountWorkspace");
  return firstPartyScripts()
    .map((name) => `web/${name}`)
    .filter((path) => {
      const exported = captures(
        read(path),
        /^export function (init[A-Z]\w*|mountWorkspace)\(/gm,
      );
      return exported.some((name) => called.has(name));
    });
}

/// Every file under the repository directory `dir` with this extension, as a
/// path relative to `dir` with forward slashes. Recursive.
export function filesUnder(dir, extension) {
  return readdirSync(join(root, dir), { recursive: true })
    .map((name) => String(name).replace(/\\/g, "/"))
    .filter((name) => name.endsWith(extension));
}

/// Every first-party browser file with this extension, `web/vendor/` excluded
/// by path. Recursive, so a bridge added under `web/avatar/` or
/// `web/recording/` is covered too.
export function firstPartyFiles(extension) {
  return filesUnder("web", extension).filter(
    (name) => !name.startsWith("vendor/"),
  );
}

export function firstPartyScripts() {
  return firstPartyFiles(".js");
}

/// Drops CSS comments, keeping their line breaks so a line number read from
/// the result is still the line in the file.
export function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, ""),
  );
}

/// The agent runtime as one text: `src/livekit.rs` and the modules under
/// `src/livekit/`.
///
/// The same reason [`interviewSource`] exists, in the other language. The
/// agent-state pin counted `set_agent_state` call sites in the root file, and
/// when the Gemini event half moved into `src/livekit/events.rs` it took the
/// only `AGENT_STATE_SPEAKING` publish with it: one state published where two
/// are declared, from a move that changed no behaviour. Read together, the
/// property survives the move, because it was a property of the runtime and
/// not of a filename.
///
/// Globbed rather than listed, so the next split needs no edit here to stay
/// honest. Recursive for the same reason [`firstPartyScripts`] is: a split that
/// puts the next module a directory down is still a split, and a one-level read
/// would drop it from the source these pins are computed over -- which is the
/// fail-open this function exists to close, arriving one directory later.
export function livekitSource() {
  return [
    read("src/livekit.rs"),
    ...filesUnder("src/livekit", ".rs").map((name) =>
      read(join("src/livekit", name)),
    ),
  ].join("\n");
}

/// One function body, terminated by the closing brace at column zero rather
/// than by whatever declaration happens to come next. Throws on a name it
/// cannot find, so a renamed function fails the test that pins it instead of
/// silently asserting against an empty string.
export function functionBody(source, name) {
  const start = source.search(
    new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"),
  );
  if (start === -1) throw new Error(`no function named ${name}`);
  const end = source.indexOf("\n}\n", start);
  return source.slice(start, end === -1 ? source.length : end);
}

/// Installs a `globalThis.fetch` stub and returns its undo. Shared rather than
/// re-written per file: two copies had already appeared, and a restore that one
/// of them forgets leaks a stub into every test that runs after it.
export function failFetchWith(handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previous;
  };
}

/// A fetch that is accepted and never answered: it settles only when its
/// deadline does. `expire` passes every deadline the page asked for.
export function stallFetch(t) {
  const deadlines = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  const untilAborted = (signal) =>
    new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  return {
    untilAborted,
    expire() {
      const late = new DOMException("The operation timed out", "TimeoutError");
      for (const controller of deadlines.splice(0)) controller.abort(late);
    },
  };
}

/// Wraps the fetch swap around one call, so a failing assertion cannot leak a
/// stub into the next test.
export async function withFetch(handler, body) {
  const restore = failFetchWith(handler);
  try {
    return await body();
  } finally {
    restore();
  }
}

export function deadline(t, expected = REQUEST_TIMEOUT_MS) {
  let controller;
  const timeout = t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, expected);
    controller = new AbortController();
    return controller.signal;
  });
  return {
    timeout,
    expire(signal) {
      assert.equal(signal, controller.signal);
      controller.abort(new DOMException("Deadline reached", "TimeoutError"));
      signal.throwIfAborted();
    },
  };
}

/// What a stubbed fetch answers: a response that is `ok` or not and whose
/// `json()` resolves to `body`. Shared by the account save tests in two files.
export function response(body, ok = true) {
  return {
    ok,
    json: async () => body,
  };
}

/// Replaces a global for the length of one test, restored even when an
/// assertion fails. Shared for the fetch stub's reason: the save-and-restore
/// had been written out by hand in half a dozen files, and a restore one of
/// them forgets leaks a fake into every test that runs after it.
export function stubGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

/// A `localStorage` stand-in backed by a Map. Shared for the same reason as the
/// fetch stub above: two copies had appeared and they had drifted apart. One of
/// them read a stored empty string back as `null` and did not stringify what it
/// was given, so a test could pass against a stub that behaves as the real
/// storage does not.
/// `getItem` answers `null` only for a key that is absent, and `setItem`
/// stringifies, because that is what the browser does.
export function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    removeItem: (key) => data.delete(key),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

/// A LiveKit room that connects to nothing and records what the page
/// publishes. Shared by browser flows that must prove an editor action does or
/// does not send a code_update packet; one fake keeps those publication tests
/// on the same room contract. Readiness is opt-in for flows that need a started
/// interview rather than only an available publication transport.
export function fakeLiveKit({ startupReady = false } = {}) {
  return `
window.LivekitClient = {
  RoomEvent: new Proxy({}, { get: (_, name) => String(name) }),
  Track: { Source: { Microphone: "microphone", Camera: "camera" } },
  Room: class {
    constructor() {
      const agent = ${startupReady ? JSON.stringify({ identity: "agent-fake-room", kind: "AGENT", attributes: {} }) : "null"};
      this.remoteParticipants = new Map(agent ? [[agent.identity, agent]] : []);
      this.name = "fake-room";
      this.localParticipant = {
        identity: "candidate",
        publishTrack: async () => {},
        publishData: async (bytes, options) => {
          // Every send the page started, refused and held ones included.
          (window.__attempted ||= []).push(options.topic);
          // A test that sets this holds a send until the promise it returns
          // settles, as a slow link does.
          await window.__holdPublish?.(options.topic);
          // A test that sets this refuses the topics it names, as a data
          // channel refuses a packet past its limit.
          if (window.__refusePublish?.(options.topic)) {
            throw new Error("refused by the test");
          }
          (window.__published ||= []).push({
            topic: options.topic,
            payload: JSON.parse(new TextDecoder().decode(bytes)),
          });
          if (agent && options.topic === "integrity" && !this.ready) {
            this.ready = true;
            window.__handlers.DataReceived(
              new TextEncoder().encode(JSON.stringify({
                type: "interviewer_state", reconnecting: false, startup: "ready",
              })),
              agent, undefined, "control",
            );
          }
        },
        streamBytes: async () => ({ write: async () => {}, close: async () => {} }),
      };
    }
    on(name, handler) {
      (window.__handlers ||= {})[name] = handler;
      return this;
    }
    off() {
      return this;
    }
    registerTextStreamHandler() {}
    async connect() {}
    async disconnect() {}
  },
};`;
}

export const FAKE_LIVEKIT = fakeLiveKit();

// Speech as the fake microphone, not Chromium's built-in beep: under a local
// sound server the beep is too short for the microphone check that enables
// Join, so a test passes on a runner without one and fails on a desktop.
export const FAKE_SPEECH_CAPTURE = `--use-file-for-fake-audio-capture=${join(root, "web", "audio", "test-voice.wav")}`;

/// The browser, or null when there is no browser to be had. Shared so that
/// every file launching one agrees on what a missing Playwright or an
/// undownloaded Chromium means. `make check` installs neither, so a null here
/// reads as "unverified", not "fine".
///
/// Which is why CI gets a throw instead. A skipped suite reports its tests, no
/// failures, and exit 0, so if the workflow's Chromium install ever stops
/// working the browser tests go on passing while running nothing and a green
/// build is the only evidence. `.github/workflows/check.yml` installs it before
/// the gate, so there is no legitimate skip there.
export async function launchChromium(options = {}) {
  try {
    const { chromium } = await import("playwright");
    return await chromium.launch(options);
  } catch (error) {
    // `cause` rather than the message alone: when CI does break, the frame that
    // names what went wrong is the launcher's, not this one's.
    if (process.env.CI) {
      throw new Error(
        "CI has no usable Chromium, so the browser suite would test nothing",
        {
          cause: error,
        },
      );
    }
    return null;
  }
}

/// What `/runtime-config.js` answers with when a caller passes none of its
/// own. Stands in for `runtime_config_handler` in `src/web/assets.rs`, which
/// `tests/web.rs` pins against the real server; the interview page fetches
/// this before `bindEvents` runs, so a caller that loads it with no value at
/// all is a fetch racing a 404 rather than a stub.
export const DEFAULT_RUNTIME_CONFIG = `globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED = false;
globalThis.CODETRIAL_COMPILER_EXPLORER_BASE_URL = "";
globalThis.CODETRIAL_RECORDING_ENABLED = false;
globalThis.CODETRIAL_CONSENT_VERSION = "";
globalThis.CODETRIAL_REPLAY_VERSION = 1;
`;

const STATIC_CONTENT_TYPES = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
};

/// A static file server over `web/`, the way the browser sees it once
/// `tests/browser/dom.js`'s stub is out of reach for a page. Shared rather
/// than re-written per file: this same handful of lines had already been
/// copied into two browser test files -- lobby.test.js for its own static
/// fallback, candidate-cases.test.js whole -- before a third arrived needing
/// it too, and the `/runtime-config.js` stub in particular is a copy of
/// `runtime_config_handler` that nothing keeps in step with the original
/// when it changes.
///
/// `handle`, when given, runs first and may answer the request itself --
/// returning a truthy value once it has called something on `response` -- for
/// routes static serving cannot, such as an API a page under test fetches.
/// Anything it declines falls through to `web/` on disk. `runtimeConfig`
/// answers `/runtime-config.js`; omitted, that file is a 404 and every flag in
/// it is unset, which leaves the lobby without Change keys.
export async function startStaticServer({ handle, runtimeConfig } = {}) {
  const web = join(root, "web");
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://browser-test.invalid");
    if (handle && (await handle(request, response, url))) return;
    if (runtimeConfig !== undefined && url.pathname === "/runtime-config.js") {
      response.setHeader("content-type", "text/javascript");
      response.end(runtimeConfig);
      return;
    }
    const file = join(web, url.pathname === "/" ? "index.html" : url.pathname);
    if (
      !file.startsWith(web + sep) ||
      !existsSync(file) ||
      statSync(file).isDirectory()
    ) {
      response.statusCode = 404;
      response.end("not found");
      return;
    }
    response.setHeader(
      "content-type",
      STATIC_CONTENT_TYPES[extname(file)] ?? "application/json",
    );
    response.end(readFileSync(file));
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

/// The interview's setup check closed the way a passing check closes it, for a
/// test about what lies behind it. It is a modal dialog over an inert
/// workspace, so this waits for the workspace to come back rather than for a
/// fixed time: until then nothing behind it can take focus.
export async function closeSetupCheck(page) {
  await page.evaluate(() => {
    document.querySelector("#audio-check").hidden = true;
  });
  await page.waitForFunction(
    () => !document.querySelector(".editor-panel").inert,
  );
}

/// Let scroll handlers and layout observers run. With a paused clock, pass
/// the native frame callback saved before installing the clock.
export function settled(page, frame) {
  return page.evaluate(
    (next = requestAnimationFrame) =>
      new Promise((done) => next(() => next(done))),
    frame,
  );
}

export function dividerCaptured(handle) {
  return handle.evaluate((node) => node.hasPointerCapture(1));
}

/// Releasing capture alone can leave a stale drag blocking the next press.
export async function checkDividerRecaptures(page, selector) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  await holdDivider(page, selector);
  await page.mouse.up();
}

export async function holdDivider(page, selector) {
  const handle = page.locator(selector);
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.ok(await dividerCaptured(handle), selector);
  return { x, y };
}

export function hasFocus(node) {
  return node === document.activeElement;
}

function probeCenter(node) {
  const box = node.getBoundingClientRect();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return {
    x,
    y,
    buttonWidth: box.width,
    buttonHeight: box.height,
    hit: node.contains(document.elementFromPoint(x, y)),
  };
}

export async function hitsCenter(locator) {
  return (await locator.evaluate(probeCenter)).hit;
}

/// Probe without scrolling the button into view. Keep the geometry on a miss
/// for the measurements, and click only a hit at the point we tested.
export async function actionCenter(page, action, frame) {
  await settled(page, frame);
  return page
    .getByRole("button", { name: action, exact: true })
    .evaluate(probeCenter);
}

const EXAMPLE_UNDO = "#example-board [data-action=undo]";

export function canUndo(page) {
  return page.locator(EXAMPLE_UNDO).isEnabled();
}

/// Start each click with an empty board. Otherwise one successful Confirm
/// leaves Undo enabled even if the next label is lost.
export async function clickTextAction(page, action, { x, y }, context) {
  assert.equal(await canUndo(page), false, `${context}: Undo before ${action}`);
  await page.mouse.click(x, y);
  await page
    .locator("#example-board .board-text-draft")
    .waitFor({ state: "hidden" });
  const confirm = action === "Confirm";
  assert.equal(
    await canUndo(page),
    confirm,
    `${context}: ${action} ${confirm ? "keeps" : "discards"} the label`,
  );
  // A locator click would scroll the toolbar into view between positions.
  if (confirm)
    await page.locator(EXAMPLE_UNDO).evaluate((button) => button.click());
}

export async function checkTextActions(page, context = "drawing") {
  const targets = {};
  for (const action of ["Confirm", "Cancel"]) {
    const target = await actionCenter(page, action);
    assert.ok(
      target.hit,
      `${context}: ${action} must receive a click at its centre`,
    );
    targets[action] = target;
  }
  return targets;
}

/// Stops a page's installed fake clock about where it stands. Playwright pauses
/// only at a named time, and the clock keeps moving between reading the time
/// and pausing at it: a loaded machine has spent more than 100ms there, past
/// the target, and `pauseAt` refuses to go back. The refused call has already
/// stopped the clock, so a target read again lands ahead of it.
export async function pauseClock(page) {
  for (let attempt = 1; ; attempt++) {
    const at = await page.evaluate(() => Date.now() + 100);
    try {
      return await page.clock.pauseAt(at);
    } catch (error) {
      if (attempt === 5 || !/fast-forward to the past/.test(error.message))
        throw error;
    }
  }
}

/// Waits for the page to reach a state and says whether it did, so the
/// assertion after it fails in one line naming what was wrong instead of as a
/// timeout naming a predicate. The wait removes the race; it is not the check.
/// No shorter cap than Playwright's default: on a loaded runner the wait alone
/// can take seconds before it first reads the page. Only a timeout means "not
/// reached"; a predicate that throws or a page that closed is reported as is.
export function reaches(page, predicate, arg) {
  return page.waitForFunction(predicate, arg).then(
    () => true,
    (error) => {
      if (error.name === "TimeoutError") return false;
      throw error;
    },
  );
}

export function captures(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

export const SENTINEL = "returned";

// The class judges the page serves, plus tentative-bid-ledger with
// methodReturnTypes removed, which pins what a judge generated without that
// field records: every return. runners.test.js runs them through the
// JavaScript runner and python-driver.test.js through the Python driver.
function voidTable() {
  const judges = readdirSync(join(root, "web/judges"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => [file, JSON.parse(read(`web/judges/${file}`))])
    .filter(([, spec]) => spec.kind === "class");
  // expectedFor reads the same field the runners do, so a missing or misspelled
  // entry would make both agree on the wrong value.
  for (const [file, spec] of judges) {
    const kinds = spec.methodReturnTypes ?? {};
    assert.deepEqual(
      Object.keys(kinds).sort(),
      operationsOf(spec).sort(),
      file,
    );
    assert.ok(
      Object.values(kinds).every((kind) => kind === "void" || kind === "value"),
      file,
    );
  }
  assert.ok(
    judges.some(([, spec]) =>
      Object.values(spec.methodReturnTypes ?? {}).includes("void"),
    ),
    "no served class judge has a void operation left to check",
  );
  const untyped = JSON.parse(read("web/judges/tentative-bid-ledger.json"));
  delete untyped.methodReturnTypes;
  return [
    ...judges,
    ["tentative-bid-ledger.json without methodReturnTypes", untyped],
  ];
}

export const operationsOf = (spec) => [
  ...new Set(spec.cases.flatMap((testCase) => testCase.input[0].slice(1))),
];

// Each candidate operation returns the sentinel with its call number on the
// instance, so a runner that records null for a void operation without calling
// it shifts every value after it. The constructor's slot is null either way.
const expectedFor = (spec, testCase) => [
  null,
  ...testCase.input[0]
    .slice(1)
    .map((method, call) =>
      spec.methodReturnTypes?.[method] === "void"
        ? null
        : `${SENTINEL} ${call + 1}`,
    ),
];

// A void call that is the last operation has no later return to shift, so only
// an error it raises shows that the runner made the call.
export const finalVoidJudge = {
  kind: "class",
  className: "Counter",
  methodReturnTypes: { finish: "void" },
  cases: [
    {
      input: [
        ["Counter", "finish"],
        [[], []],
      ],
    },
  ],
};

// One definition of what a void row must look like, for every runner: run maps
// a judge to the runner's results for its cases.
export function assertVoidTable(run) {
  for (const [file, spec] of voidTable()) {
    const results = run(spec);
    assert.equal(results.length, spec.cases.length, file);
    spec.cases.forEach((testCase, index) => {
      const where = `${file}: ${testCase.label}`;
      assert.equal(results[index].error, undefined, where);
      // Copied into this realm: the JavaScript worker's arrays come from a vm context.
      assert.deepEqual(
        [...results[index].actual],
        expectedFor(spec, testCase),
        where,
      );
    });
  }
}
