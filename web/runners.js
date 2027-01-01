// The three ways candidate code gets executed, kept out of the page controller
// because none of them touch the DOM: a Worker for JavaScript, a Worker holding
// Pyodide for Python, and Compiler Explorer over the network for C, C++ and Java.
// Each returns the same summary shape, and each is interruptible: candidate code
// that never returns costs one test run, not the interview.

import { loadJudge } from "./problem-data.js";
import {
  compilerExplorerBaseUrl,
  generateHarness,
  harnessGap,
  harnessLineOffset,
  mapCompilerResponse,
  MAX_QUAD_TREE_NODES,
  ORIGINAL_TREE_NODE_ERROR,
  requiresOriginalTreeNode,
} from "./compiler-explorer.js";
import {
  DIAGNOSTIC,
  PRINTED_OUTPUT_LIMIT,
  checkAnswer,
  cutText,
  renderValue,
} from "./lib.js";

/// How long candidate code may run locally, in either Worker. This bounds
/// execution, so it is the one number an infinite loop is measured against.
const testTimeoutMs = 5000;
/// How much of an error reaches the Tests panel, the line it names included:
/// counted in UTF-16 units in JavaScript and in code points in the Python
/// driver, which has always cut its errors by code point.
export const ERROR_LENGTH = 400;
/// How much of a name an error may spend before it is shortened, in the
/// JavaScript worker, its top-level path and the Python driver, each in the
/// units it cuts by, so a long type or function name cannot crowd the message
/// out of ERROR_LENGTH.
export const ERROR_NAME_WIDTH = 60;
/// What an error with no text at all reads as, in the worker and at the top
/// level alike, so a failure always says why.
export const EMPTY_ERROR = "The code threw an empty value.";
/// The text of an error the runner itself reports, within ERROR_LENGTH. The
/// Pyodide worker gets this as source too.
export const errorText = (error) =>
  cutText(String(error?.message || error), ERROR_LENGTH);
/// Shortens a name longer than width to its first width - 3 units and "...",
/// as the Python driver's _clip does. The worker gets this as source too.
export const clipName = (name, width) =>
  name.length > width ? cutText(name, width - 3) + "..." : name;
/// Where the engine ends a line. The editor never holds U+2028, U+2029 or a
/// bare CR, but code can reach the runner with them, and every count of the
/// code's lines uses this one rule.
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;
/// How much printed text, in UTF-16 units, settles what the page shows: twice
/// PRINTED_OUTPUT_LIMIT, a line break of up to two units and one unit past it,
/// which tells a text that ends at the limit from one that goes on. The page
/// and the JavaScript capture both stop here.
const PRINTED_OUTPUT_UNITS = 2 * PRINTED_OUTPUT_LIMIT + 3;
/// A remote compile is not a local execution and needs its own, much larger
/// number: Compiler Explorer takes about six seconds to compile a harness it has
/// not seen (a few hundred milliseconds once it caches it), so sharing the 5s
/// execution budget failed the first compiled run of every interview and told
/// the candidate to try again later.
const compilerExplorerTimeoutMs = 20_000;
/// How many requests one compiled run may make when Compiler Explorer gives no
/// answer at all.
const compilerExplorerAttempts = 2;
/// Starting Pyodide is not a test run, so it gets its own, much longer budget.
/// It exists only so a stalled or truncated download eventually gives up.
const pythonBootTimeoutMs = 60_000;
const compilerExplorer = {
  c: { compiler: "cclang1910", userArguments: "-O2 -std=c17" },
  cpp: { compiler: "g162", userArguments: "-O2 -std=c++20" },
  java: { compiler: "java2501", userArguments: "" },
};
/// The arguments a compiled run is built with. A task's judge may ask for less
/// optimization than the default, `O0` or `O1`, so the run is the build its
/// author measured; it can never ask for more, and the candidate's source has
/// no way to raise it.
export function compilerArguments(language, spec) {
  const { userArguments } = compilerExplorer[language];
  const level = spec?.optimization;
  return /^O[01]$/.test(level ?? "") && userArguments.includes("-O2")
    ? userArguments.replace("-O2", `-${level}`)
    : userArguments;
}
// Served from this origin, not a CDN. All five files are pinned by SHA-256 in
// web/vendor/pyodide/SHA256SUMS and fetched by scripts/fetch-vendor.sh, which
// refuses a hash it does not recognise. Pinning the loader in the browser and
// letting it pull the wasm from a CDN unchecked, which is what this used to do,
// verified the one file that does not execute candidate code.
//
// Absolute, not "/vendor/pyodide/". `loadPyodide` runs inside a Worker built
// from a blob, whose base URL is the blob: URL rather than the page, so a
// root-relative path there has no origin to resolve against. Resolved lazily
// because the browser tests import this module under node, where there is no
// `location`.
const pyodideBaseUrl = () =>
  new URL("/vendor/pyodide/", globalThis.location?.href ?? "http://localhost/")
    .href;
let pythonWorkerPromise = null;

export function parseCandidateCase(spec, input) {
  let args;
  try {
    args = JSON.parse(input);
  } catch {
    throw new Error("Input must be a JSON argument array.");
  }
  if (!Array.isArray(args))
    throw new Error("Input must be a JSON argument array.");
  if (spec.kind === "class") return parseClassCandidateCase(spec, args);
  const types = spec.paramTypes || [];
  const names = spec.paramNames || [];
  if (args.length !== types.length)
    throw new Error(
      `Expected ${types.length} arguments, received ${args.length}.`,
    );
  for (const [index, type] of types.entries()) {
    // `argTypes` is the node shape the judge builds, `paramTypes` the language
    // signature. Name whichever one was checked: "must match Node" tells a
    // candidate nothing when the requirement is a random-pointer list.
    const required = spec.argTypes?.[index] ?? type;
    const name = names[index] ? ` (${names[index]})` : "";
    if (!candidateTypeMatches(args[index], required)) {
      if (candidateTypeMatches(args[index], required, Number.isInteger))
        throw new Error(`Parameter ${index + 1}${name} holds ${OUT_OF_INT32}.`);
      throw new Error(`Parameter ${index + 1}${name} must match ${required}.`);
    }
    const refused = refusedCharacter(args[index], required);
    if (refused) {
      throw new Error(`Parameter ${index + 1}${name} holds ${refused}.`);
    }
  }
  // A node reference is checked against the argument the runner will resolve it
  // against, not against a fixed position: the cycle goes to whichever argument
  // is the linked list, and a tree value to `nodeRefRootParam`. A reference the
  // runner cannot resolve is a different failure in each of the five languages,
  // from a thrown TypeError to a null node, so it is refused once here rather
  // than five ways later. No list to point into means the worker applies no
  // cycle either, so that case is skipped rather than refused.
  const cycle = spec.cyclePosParam;
  const list = args[spec.argTypes?.indexOf("linkedList")];
  if (Number.isInteger(cycle) && Array.isArray(list)) {
    if (args[cycle] < -1 || args[cycle] >= list.length) {
      throw new Error(
        `Parameter ${cycle + 1} must name a list position or -1.`,
      );
    }
  }
  const tree = reachableTreeValues(args[spec.nodeRefRootParam ?? 0]);
  for (const [index, type] of (spec.argTypes || []).entries()) {
    if (type === "treeNodeValue" && !tree.includes(args[index])) {
      throw new Error(`Parameter ${index + 1} must name a value in the tree.`);
    }
  }
  return args;
}

/// A saved case comes back from tab storage without passing the form, and the
/// build that saved it may have taken a string this one refuses, which C and
/// C++ would run cut short or fail to compile. The form refuses such a string
/// whatever its parameter type, so no judge is needed: this names the first
/// refused character in a saved input, or answers undefined.
export function refusedSavedCharacter(input) {
  return [input]
    .flat(Infinity)
    .filter((value) => typeof value === "string")
    .map(refusedStringCharacter)
    .find(Boolean);
}

/// The values a level-order array actually builds a node for, which is not the
/// same as the values it contains: the worker only queues non-null nodes, so
/// `[1, null, null, 5]` builds one node and never reaches the 5. Membership in
/// the array would accept that reference and the runner would then fail to
/// resolve it, differently in each language.
function reachableTreeValues(values) {
  if (!Array.isArray(values) || values[0] === null || values[0] === undefined)
    return [];
  const reachable = [values[0]];
  let index = 1;
  for (let parent = 0; parent < reachable.length; parent++) {
    for (let side = 0; side < 2; side++, index++) {
      if (index < values.length && values[index] !== null)
        reachable.push(values[index]);
    }
  }
  return reachable;
}

/// The C, C++ and Java harnesses write every `integer` into an `int`: past
/// this range C wraps it, C++ wraps it or refuses to compile, and javac
/// refuses the whole run.
const OUT_OF_INT32 = "an integer outside -2147483648 to 2147483647";

/// A `character` reaches C and C++ as one `char` and Java as one `char`
/// literal. Outside ASCII, gcc reads the UTF-8 bytes between the quotes as a
/// multi-character constant, clang refuses them, and javac refuses anything
/// past one UTF-16 code unit. Every judge with a `character` parameter takes
/// ASCII, so the case is refused when it is added rather than encoded.
const NON_ASCII_CHARACTER =
  "which is outside ASCII and cannot be passed as one char";

/// C and C++ hand the solution a string that ends at NUL, so a case holding
/// one would run on less than was typed, and C prints a NUL cell of an output
/// `character[][]` as "". Java would carry it, but a case runs in every
/// language, so it is refused for all of them.
const NUL_CHARACTER = "which C and C++ read as the end of a string";

/// JSON writes a surrogate with no partner as `\ud800`, a universal character
/// name clang and gcc refuse, so the whole C or C++ run stops compiling.
const LONE_SURROGATE =
  "which is half of a surrogate pair and does not compile in C or C++";

/// The first character in `value` that a compiled harness cannot pass on as
/// typed, described with the reason, or undefined. Called only after the shape
/// matched, so every `character` position already holds one code point, and
/// containers are unwrapped by `elementType`, as the shape check unwraps them.
function refusedCharacter(value, type) {
  if (type === "character") {
    if (value.codePointAt(0) > 0x7f)
      return `${describeCharacter(value)}, ${NON_ASCII_CHARACTER}`;
    return value === "\0"
      ? `${describeCharacter(value)}, ${NUL_CHARACTER}`
      : undefined;
  }
  if (type === "string") return refusedStringCharacter(value);
  const item = elementType(type);
  if (item === undefined || !Array.isArray(value)) return undefined;
  for (const entry of value) {
    const found = refusedCharacter(entry, item);
    if (found !== undefined) return found;
  }
  return undefined;
}

/// With the `u` flag a whole surrogate pair is one code point, so `\p{Cs}`
/// matches only a half that has no partner.
function refusedStringCharacter(text) {
  const found = /[\0\p{Cs}]/u.exec(text)?.[0];
  if (found === undefined) return undefined;
  const reason = found === "\0" ? NUL_CHARACTER : LONE_SURROGATE;
  return `${describeCharacter(found)}, ${reason}`;
}

/// The character in quotes, then its code point, such as `(U+00E9)`: the
/// glyph alone can be invisible or look like an ASCII letter.
function describeCharacter(character) {
  const code = character.codePointAt(0).toString(16).toUpperCase();
  return `${JSON.stringify(character)} (U+${code.padStart(4, "0")})`;
}

function isInt32(value) {
  return Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31;
}

/// The element type of a container spelling, `T[]` or `list<T>`, or
/// undefined for any other type. The one place this file unwraps a container,
/// so the shape check and the character check agree on what a container is.
function elementType(type) {
  return type.endsWith("[]")
    ? type.slice(0, -2)
    : /^list<(.*)>$/.exec(type)?.[1];
}

/// A caller that refuses a case asks again with `Number.isInteger` as
/// `isInteger`: a value that passes then is wrong only by its range, and the
/// refusal says so rather than naming a type the value already has.
function candidateTypeMatches(value, type, isInteger = isInt32) {
  // Refuse rather than admit: a judge whose type is not a name is a judge this
  // cannot speak for, and `type.endsWith` below would throw on it anyway.
  if (typeof type !== "string") return false;
  if (type === "array" || type === "Node") return Array.isArray(value);
  if (type === "null") return value === null;
  if (type === "object")
    return value !== null && typeof value === "object" && !Array.isArray(value);
  const element = elementType(type);
  if (element !== undefined)
    return (
      Array.isArray(value) &&
      value.every((item) => candidateTypeMatches(item, element, isInteger))
    );
  if (type === "integer") return isInteger(value);
  if (type === "double" || type === "number") return Number.isFinite(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "character")
    return typeof value === "string" && [...value].length === 1;
  if (["linkedList", "ListNode"].includes(type))
    return Array.isArray(value) && value.every(isInteger);
  if (["binaryTree", "nextTree", "TreeNode"].includes(type)) {
    return (
      Array.isArray(value) &&
      value.every((item) => item === null || isInteger(item))
    );
  }
  if (type === "linkedListArray")
    return (
      Array.isArray(value) &&
      value.every((item) => candidateTypeMatches(item, "linkedList", isInteger))
    );
  if (type === "randomList") {
    return (
      Array.isArray(value) &&
      value.every(
        (item) =>
          Array.isArray(item) &&
          item.length === 2 &&
          isInteger(item[0]) &&
          (item[1] === null ||
            (Number.isInteger(item[1]) &&
              item[1] >= 0 &&
              item[1] < value.length)),
      )
    );
  }
  if (type === "graphNode")
    return (
      Array.isArray(value) &&
      value.every(
        (item) =>
          Array.isArray(item) &&
          item.every(
            (neighbor) =>
              Number.isInteger(neighbor) &&
              neighbor >= 1 &&
              neighbor <= value.length,
          ),
      )
    );
  if (["cyclePos", "treeNodeValue"].includes(type))
    return Number.isInteger(value);
  return false;
}

function inferredCandidateType(value) {
  if (Array.isArray(value)) {
    const itemTypes = new Set(value.map(inferredCandidateType));
    return itemTypes.size === 1
      ? `${itemTypes.values().next().value}[]`
      : "array";
  }
  if (value === null) return "null";
  if (Number.isInteger(value)) return "integer";
  if (typeof value === "number") return "double";
  return typeof value;
}

function parseClassCandidateCase(spec, input) {
  if (
    input.length !== 2 ||
    !Array.isArray(input[0]) ||
    !Array.isArray(input[1]) ||
    input[0].length !== input[1].length
  ) {
    throw new Error(
      "A class case needs matching operation and argument arrays.",
    );
  }
  if (
    !input[0].every((operation) => typeof operation === "string") ||
    !input[1].every(Array.isArray)
  ) {
    throw new Error(
      "Class operations must be strings with JSON argument arrays.",
    );
  }
  if (input[0][0] !== spec.className)
    throw new Error(`The first operation must be ${spec.className}.`);
  const signatures = new Map();
  for (const testCase of spec.cases) {
    const [operations, argumentsList] = testCase.input || [];
    if (!Array.isArray(operations) || !Array.isArray(argumentsList)) continue;
    for (const [index, operation] of operations.entries()) {
      const args = argumentsList[index];
      if (!Array.isArray(args)) continue;
      const allowed = signatures.get(operation) || [];
      allowed.push(
        operation === spec.className && spec.constructorArgTypes
          ? spec.constructorArgTypes
          : args.map(inferredCandidateType),
      );
      signatures.set(operation, allowed);
    }
  }
  for (const [index, operation] of input[0].entries()) {
    if (index > 0 && operation === spec.className) {
      throw new Error(`Only the first operation may be ${spec.className}.`);
    }
    const allowed = signatures.get(operation);
    if (!allowed)
      throw new Error(
        "Class case names an operation this exercise does not provide.",
      );
    const args = input[1][index];
    const sameArity = allowed.filter((types) => types.length === args.length);
    if (!sameArity.length) {
      throw new Error(
        `Operation ${operation} does not accept ${args.length} arguments.`,
      );
    }
    const matches = (isInteger) =>
      sameArity.some((types) =>
        types.every((type, argument) =>
          candidateTypeMatches(args[argument], type, isInteger),
        ),
      );
    if (!matches(isInt32)) {
      if (matches(Number.isInteger))
        throw new Error(
          `Arguments for operation ${operation} hold ${OUT_OF_INT32}.`,
        );
      throw new Error(
        `Arguments for operation ${operation} do not match its parameter types.`,
      );
    }
    // `inferredCandidateType` types each string as a `string`, never as a
    // `character`, so every string an operation takes is checked as one.
    const refused = refusedSavedCharacter(args);
    if (refused)
      throw new Error(`Arguments for operation ${operation} hold ${refused}.`);
  }
  return input;
}

/// A run the platform could not start: no edit of the candidate's can fix it,
/// so the agent may take a hand trace for Test while it lasts.
function outage(setupError) {
  return { runnerUnavailable: true, setupError };
}

/// The contract and case labels every runner receives, without mutating judge data.
export function runnerSpec(spec, candidateCases = []) {
  const candidates = candidateCases.map((testCase, index) => ({
    ...testCase,
    label: testCase.label || `Your case ${index + 1}`,
  }));
  return {
    ...spec,
    cases: [...spec.cases, ...candidates],
    originalTreeNodeError: requiresOriginalTreeNode(spec)
      ? ORIGINAL_TREE_NODE_ERROR
      : null,
  };
}

export async function runBrowserTests(
  problemId,
  code,
  language,
  {
    onStatus = null,
    candidateCases = [],
    taskJudge = null,
    onJudgeLoaded = null,
  } = {},
) {
  // `code` is what this run executed. The agent credits Test to it rather than
  // to the editor when the results land, which may have moved on since.
  const empty = {
    problemId,
    language,
    code,
    passed: 0,
    total: 0,
    cases: [],
    at: Date.now(),
  };
  // A judge that cannot be fetched is not a problem without tests. Reporting
  // both the same way told a candidate on a flaky connection that their problem
  // had no test cases, which is the one reading that makes them stop trying.
  let spec;
  try {
    spec = taskJudge ?? (await loadJudge(problemId));
  } catch {
    return {
      ...empty,
      ...outage(
        "The test cases could not be loaded. Check your connection and run again.",
      ),
    };
  }
  // Neither of these is the candidate's doing, and no edit can make a run pass
  // them, so the agent is told the runner itself is missing.
  if (!spec)
    return {
      ...empty,
      ...outage("No test cases are defined for this problem."),
    };
  onJudgeLoaded?.(spec);
  const runnable = runnerSpec(spec, candidateCases);
  const base = { ...empty, total: spec.cases.length };
  // Task mode alone reads a harness gap or a runner that threw as an outage.
  // The interview contract counts a harness the case cannot be built into as
  // a setup error the candidate can fix, and withdraws Test credit for it.
  const gap = harnessGap(language, spec);
  if (gap)
    return { ...base, ...(taskJudge ? outage(gap) : { setupError: gap }) };
  const reportStatus = (status) => onStatus?.(status);
  try {
    const raw =
      language === "python"
        ? await runPython(code, runnable, reportStatus)
        : compilerExplorer[language]
          ? await runCompilerExplorer(language, code, runnable, reportStatus)
          : (reportStatus("running"), await runWorker(code, runnable));
    if (raw.setupError || !raw.results)
      return {
        ...base,
        runnerUnavailable: raw.runnerUnavailable,
        setupError: raw.setupError || "The run produced no results.",
        ...editorLine("setupErrorLine", raw.setupErrorLine),
        diagnostic: raw.diagnostic || null,
      };
    const cases = runnable.cases.map((testCase, index) => {
      const candidate = index >= spec.cases.length;
      const observed = candidate && !Object.hasOwn(testCase, "expected");
      const result = raw.results[index];
      if (!result || result.error) {
        return {
          label: testCase.label,
          pass: false,
          got: "-",
          expected: observed ? undefined : renderValue(testCase.expected),
          input: renderValue(testCase.input),
          error: result?.error || "No result produced.",
          ...editorLine("errorLine", result?.errorLine),
          ...printedOutput(result?.output),
          timeMs: Math.round(result?.timeMs || 0),
          candidate,
        };
      }
      let pass = null;
      let error = null;
      if (!observed) {
        try {
          pass = checkAnswer(spec, testCase, result.actual);
        } catch (caught) {
          pass = false;
          error = String(caught.message || caught);
        }
      }
      return {
        label: testCase.label,
        pass,
        got: renderValue(result.actual),
        expected: observed ? undefined : renderValue(testCase.expected),
        ...(candidate || pass !== true
          ? { input: renderValue(testCase.input) }
          : {}),
        ...(error ? { error } : {}),
        ...printedOutput(result.output),
        timeMs: Math.round(result.timeMs),
        candidate,
      };
    });
    return {
      ...base,
      cases,
      passed: cases.filter((item) => !item.candidate && item.pass === true)
        .length,
    };
  } catch (error) {
    return {
      ...base,
      ...(taskJudge
        ? { runnerUnavailable: error?.runnerUnavailable !== false }
        : {}),
      setupError: errorText(error),
      ...editorLine("setupErrorLine", error?.editorLine),
      diagnostic: error?.name === "TimeoutError" ? DIAGNOSTIC.timeout : null,
    };
  }
}

/// What the answer printed during one case, cut at PRINTED_OUTPUT_LIMIT code
/// points so the cut never splits a surrogate pair. That many code points fit
/// in twice as many UTF-16 units, so a long text is not walked in full. A lone
/// surrogate becomes U+FFFD, since a peer interview's server refuses a snapshot
/// that holds one.
function printedOutput(text) {
  // A compiled answer can print a results line of its own, output and all.
  if (typeof text !== "string" || !text) return {};
  const head = Array.from(text.slice(0, PRINTED_OUTPUT_UNITS).toWellFormed());
  // The line break that ends the last line, as resultsMarkup reads one, is no
  // more text to show.
  return /^(?:\r\n?|\n)?$/.test(head.slice(PRINTED_OUTPUT_LIMIT).join(""))
    ? { output: head.join("") }
    : { output: head.slice(0, PRINTED_OUTPUT_LIMIT).join(""), outputCut: true };
}

/// The editor line a runner named beside an error's text, kept apart from the
/// text so the page can make it operable; a page-only field, which
/// `testPayload` does not send to the agent.
function editorLine(key, line) {
  return Number.isSafeInteger(line) && line >= 1 ? { [key]: line } : {};
}

async function runCompilerExplorer(
  language,
  code,
  spec,
  reportStatus = null,
  attempt = 1,
  stalledBefore = false,
) {
  reportStatus?.("compiling");
  // Built before the request: a harness that cannot be built is this run's
  // own setup error, which an edit can fix, not the service being down.
  let source;
  try {
    source = generateHarness(language, spec, code);
  } catch (error) {
    return { setupError: errorText(error) };
  }
  const config = compilerExplorer[language];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), compilerExplorerTimeoutMs);
  let answered = false;
  try {
    const response = await fetch(
      `${compilerExplorerBaseUrl()}/api/compiler/${config.compiler}/compile`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          source,
          options: {
            userArguments: compilerArguments(language, spec),
            compilerOptions: { executorRequest: true },
            filters: { execute: true },
            executeParameters: { args: [], stdin: "" },
          },
        }),
        signal: controller.signal,
      },
    );
    answered = true;
    // A 4xx is this run's request refused (an oversized or rejected source),
    // which an edit can fix. Only the service failing, or refusing for load,
    // is an outage.
    if (response.status >= 500 || response.status === 429) {
      return outage(
        `Compiler Explorer returned HTTP ${response.status}. Try again later.`,
      );
    }
    if (!response.ok) {
      return {
        setupError: `Compiler Explorer rejected this run with HTTP ${response.status}.`,
      };
    }
    return mapCompilerResponse(await response.json(), {
      offset: harnessLineOffset(language, spec),
      lineCount: code.split("\n").length,
    });
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    const stalled = stalledBefore || timedOut;
    // A request that got no answer, dropped or out of time before any reply,
    // is sent again: both usually clear by the next click, and until then the
    // candidate is shown an error no edit can fix. Anything that did answer is
    // final, even a body that then stalls, because a compile error arrives
    // inside a 200 and asking twice only doubles the wait for it. A service
    // that never answers is reported after one timer per attempt.
    if (!answered && attempt < compilerExplorerAttempts) {
      return runCompilerExplorer(
        language,
        code,
        spec,
        reportStatus,
        attempt + 1,
        stalled,
      );
    }
    // Every attempt went unanswered, each one dropped or out of time in any
    // order, so the wait ran from nothing to one timer per attempt. The message
    // counts requests rather than naming a duration it cannot know, and the
    // timeout diagnostic follows whether any attempt actually stalled.
    if (!answered) {
      return {
        ...outage(
          `Compiler Explorer did not respond to ${compilerExplorerAttempts} requests. Try again later.`,
        ),
        ...(stalled ? { diagnostic: DIAGNOSTIC.timeout } : {}),
      };
    }
    // An answer whose body then stalled was never retried, so it was one
    // request and one timer.
    if (timedOut) {
      return {
        ...outage(
          `Compiler Explorer did not finish its answer within ${compilerExplorerTimeoutMs / 1000} seconds. Try again later.`,
        ),
        diagnostic: DIAGNOSTIC.timeout,
      };
    }
    return outage(
      cutText(
        `Compiler Explorer run failed: ${String(error?.message || error)}`,
        ERROR_LENGTH,
      ),
    );
  } finally {
    clearTimeout(timer);
  }
}

// What the answer logs is kept for the case it ran in, which the Tests panel
// shows, rather than sent to a console the candidate never opens. This runs
// ahead of the answer's own statements, so a console method its top level
// keeps a reference to is already this one; an answer that assigns its own
// method or declares its own console replaces or shadows it. A block, so that
// none of its names meets one of the answer's, and console, self and the
// built-ins it uses are read from the script's this, since an answer's own
// top-level console, Map or even globalThis is not yet initialized, and this
// cannot be declared. A function the answer declares at its top level replaces
// the built-in of its name before anything runs; if that stops the capture,
// the answer's output is not shown, as before there was a capture. String,
// which every logged primitive goes through, comes from a string instead, so
// an answer's own String never runs while it logs.
//
// JSON drops undefined or shows it as null, refuses a BigInt and a cycle,
// which every doubly linked list has, and shows NaN, Infinity and a symbol as
// null, a Map, Set, Error or RegExp as {} and a typed array as an object. One
// log of a dense graph, whose nodes are written once per path, of an array with
// one huge index or of an object with a huge number of keys could outlast the
// time limit. So no more than the limit's worth of objects is opened in one
// value, and of each array, Map, Set or object no more than one element or
// key past the limit is read, an inherited key counted as one.
//
// Logging must not change what the answer computes, so no method or accessor
// of the answer's is called. The value is copied into plain data before JSON
// sees it, a function left out as JSON leaves it out, so no toJSON runs; a
// getter or setter is named as Node's console names it. An Error is shown by
// its name and message read as data, or by the built-in getters a DOMException
// keeps them behind, a RegExp and a function by the built-in methods, all
// taken before the answer runs, and so are a boxed string, number or
// boolean, a Date, a Map, a Set and a typed array; a boxed BigInt or symbol
// shows as {}. A boxed value, Date or typed array those methods refuse, made
// with Object.create, is shown as a plain object; such a Map, Set or RegExp as
// [object]. A RegExp's flags are read one by one, since the built-in flags
// getter reads the object's own global, sticky and so on. A copy has no
// prototype, so a key named __proto__ stays a key and JSON finds no toJSON the
// answer gave Array.prototype or Object.prototype. What still throws, a
// Proxy's trap, shows the value as [object]. A Proxy's traps and any other
// built-in the answer patched are the answer's own doing and do run.
// Each string, a key included, counts against what one logged value may
// write and is copied only as far as was left before it, and past that
// nothing more is written, so one long string an array holds many times is
// written out once, not each time, and never whole. A key counts only once its
// value is copied, so nested objects with long keys can write more, each key
// still cut to what one value may. A key cut to one already
// kept is left out rather than overwrite it. Any other value counts as one
// unit, the least it writes, and once nothing is left no more elements of an
// array, Map or Set are read, so a large table of numbers is not copied whole
// either; an object's keys past that are read but not kept.
// Past PRINTED_OUTPUT_UNITS the page cuts the text whatever follows, so an
// answer that logs in a hot loop stops paying for it. A line is made one
// argument at a time, each cut before it is added, until it is full, and added
// only once made, since converting a value may log as well.
//
// Written with no comment and every semicolon, since it is joined into one
// line: it shares a line of the answer's code (see withOutputCapture), so an
// error line is still the editor's.
const JS_CAPTURE_SOURCE = `{
  let printed = "";
  try {
    const { Array, ArrayBuffer, Boolean, DOMException, DataView, Date, Error, Function, Int8Array,
      JSON, Map, Number, Object, RegExp, Set, console, self } = this;
    const String = "".constructor;
    Object.defineProperty(self, "__codetrialPrinted", {
      value: () => {
        const text = printed;
        printed = "";
        return text;
      },
    });
    const functionSource = Function.prototype.toString;
    const stringValue = String.prototype.valueOf;
    const numberValue = Number.prototype.valueOf;
    const booleanValue = Boolean.prototype.valueOf;
    const { getTime, toISOString } = Date.prototype;
    const mapEntries = Map.prototype.entries;
    const setValues = Set.prototype.values;
    const typedValues = Object.getPrototypeOf(Int8Array.prototype).values;
    const domErrorText = Object.getOwnPropertyDescriptors(DOMException?.prototype ?? {});
    const regExpSource = Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get;
    const regExpFlags = Object.entries({ d: "hasIndices", g: "global", i: "ignoreCase", m: "multiline",
      s: "dotAll", u: "unicode", v: "unicodeSets", y: "sticky" })
      .map(([flag, name]) => [flag, Object.getOwnPropertyDescriptor(RegExp.prototype, name)?.get]);
    const shown = (value) => {
      const path = [];
      let opened = 0;
      let room = ${PRINTED_OUTPUT_UNITS};
      const read = (item, key) => {
        const own = Object.getOwnPropertyDescriptor(item, key);
        if (!own || "value" in own) return own && own.value;
        return own.get ? (own.set ? "[Getter/Setter]" : "[Getter]") : "[Setter]";
      };
      const inherited = (item, key) => {
        for (let at = item; at !== null; at = Object.getPrototypeOf(at)) {
          const own = Object.getOwnPropertyDescriptor(at, key);
          if (own) {
            const text = own.get && own.get === domErrorText[key]?.get ? own.get.call(item) : own.value;
            return typeof text === "string" ? text : undefined;
          }
        }
      };
      const named = (item) => {
        if (typeof item === "function") return functionSource.call(item);
        if (item instanceof RegExp) {
          let text = "/" + regExpSource.call(item) + "/";
          for (const [flag, isSet] of regExpFlags) if (isSet?.call(item)) text += flag;
          return text;
        }
        if (item instanceof Error) {
          const name = inherited(item, "name") ?? "Error";
          const message = inherited(item, "message") ?? "";
          return name && message ? name + ": " + message : name || message;
        }
        return typeof item === "bigint" ? String(item) + "n" : String(item);
      };
      const copy = (item) => {
        if (room <= 0) return undefined;
        const boxed = item instanceof String ? stringValue
          : item instanceof Number ? numberValue
          : item instanceof Boolean ? booleanValue
          : item instanceof Date ? getTime : null;
        if (boxed) {
          try {
            const inner = boxed.call(item);
            item = !(item instanceof Date) ? inner : Number.isNaN(inner) ? null : toISOString.call(item);
          } catch {}
        }
        if (item === undefined || typeof item === "bigint" || typeof item === "symbol"
          || item instanceof Error || item instanceof RegExp
          || (typeof item === "number" && !Number.isFinite(item))) item = named(item);
        if (typeof item === "string") {
          const fits = item.slice(0, room);
          room -= item.length;
          return fits;
        }
        if (typeof item === "function") return undefined;
        if (typeof item !== "object" || item === null) {
          room -= 1;
          return item;
        }
        if (path.includes(item)) return "[Circular]";
        if (++opened > ${PRINTED_OUTPUT_LIMIT}) return undefined;
        path.push(item);
        let kept;
        if (Array.isArray(item)) {
          kept = [];
          for (let index = 0; index < item.length && kept.length <= ${PRINTED_OUTPUT_LIMIT} && room > 0; index++)
            kept.push(copy(read(item, index)));
        } else if (item instanceof Map || item instanceof Set
          || (ArrayBuffer.isView(item) && !(item instanceof DataView))) {
          const elements = item instanceof Map ? mapEntries
            : item instanceof Set ? setValues : typedValues;
          kept = [];
          for (const element of elements.call(item)) if (room <= 0 || kept.push(copy(element)) > ${PRINTED_OUTPUT_LIMIT}) break;
        } else {
          kept = Object.create(null);
          let keys = 0;
          for (const key in item) {
            if (Object.hasOwn(item, key)) {
              const name = key.slice(0, room);
              const shownItem = copy(read(item, key));
              if (shownItem !== undefined && !(name in kept)) {
                kept[name] = shownItem;
                room -= key.length;
              }
            }
            if (++keys > ${PRINTED_OUTPUT_LIMIT}) break;
          }
        }
        path.pop();
        return Object.setPrototypeOf(kept, null);
      };
      try {
        if (typeof value !== "object" || value === null || value instanceof Error || value instanceof RegExp) return named(value);
        return JSON.stringify(copy(value));
      } catch {
        return "[object]";
      }
    };
    for (const level of ["debug", "error", "info", "log", "warn"])
      console[level] = (...args) => {
        const limit = ${PRINTED_OUTPUT_UNITS};
        if (printed.length >= limit) return;
        let line = "";
        for (let index = 0; index < args.length && printed.length + line.length < limit; index++)
          line += (index ? " " : "") + shown(args[index]).slice(0, limit);
        printed = (printed + line + "\\n").slice(0, limit);
      };
  } catch {}
}`.replace(/\n\s*/g, " ");

const TRIVIA = /(?:\s|\/\/.*|<!--.*|\/\*[\s\S]*?\*\/)*/y;
const STRING = /(["'])(?:\\(?:\r\n|[\s\S])|(?!\1)[^\\\r\n])*\1/y;
// What can follow a string on the next line and still be part of its
// expression, so that no semicolon is inserted there; ++ and -- cannot. The
// in or instanceof must end where an identifier would, by Unicode's rules and
// with escapes, so a name that starts with in, such as in\u0061, stays a name.
const CONTINUES =
  /(?!\+\+|--)(?:!=|[([.`,?:+\-*/%<>=&|^]|(?:in|instanceof)(?![\p{ID_Continue}$\u200c\u200d\\]))/uy;

/// The answer's code with the console capture spliced in after its directive
/// prologue, on the line it ends on, so a "use strict" keeps its effect and
/// every line keeps its number. A directive is a string that is a statement of
/// its own: one a semicolon ends, or a line break where the next token cannot
/// go on with it. A hashbang has to open the script, so the capture follows it.
/// Also returns where the capture sits, line and first and last column, so a
/// frame inside it is not taken for one of the answer's.
// shortcut: an HTML comment close (-->) that opens a line before or between the
// directives is not skipped as the comment it is, so a directive after it may
// lose its effect or the answer no longer parse; nothing an answer needs starts
// that way.
export function withOutputCapture(code) {
  const skip = (from) => {
    TRIVIA.lastIndex = from;
    return from + TRIVIA.exec(code)[0].length;
  };
  let splice = 0;
  if (code.startsWith("#!")) {
    const end = code.search(LINE_BREAK);
    if (end === -1)
      return { code: `${code}\n;${JS_CAPTURE_SOURCE}`, capture: null };
    splice = end + (code.startsWith("\r\n", end) ? 2 : 1);
  }
  for (let at = splice; ;) {
    at = skip(at);
    STRING.lastIndex = at;
    const string = STRING.exec(code);
    if (!string) break;
    const after = at + string[0].length;
    const next = skip(after);
    if (code[next] === ";") {
      splice = at = next + 1;
      continue;
    }
    CONTINUES.lastIndex = next;
    const ends =
      next === code.length ||
      (LINE_BREAK.test(code.slice(after, next)) && !CONTINUES.test(code));
    if (!ends) break;
    splice = after;
    at = next;
  }
  const before = code.slice(0, splice).split(LINE_BREAK);
  const from = before[before.length - 1].length + 1;
  const inserted = `;${JS_CAPTURE_SOURCE}`;
  return {
    code: code.slice(0, splice) + inserted + code.slice(splice),
    capture: [before.length, from, from + inserted.length - 1],
  };
}

// The JavaScript runner's worker, as source rather than a file: it becomes a
// blob URL below, which `script-src 'self' blob:` allows and which keeps the
// runner from being fetchable on its own. Hoisted to module scope; it
// interpolates only module-level limits and helpers, so no value from runWorker
// is needed to keep the budget enforced.
const JS_RUNNER_SOURCE = `
    self.onmessage = (event) => {
      // \`name\` is the one \`runWorker\` checked and bound in the prelude, sent
      // rather than re-derived so the message names what was looked up.
      const { spec, name, lines, showLine, capture } = event.data;
      // The candidate's code, with the console capture on one of its lines, opens
      // this worker's script, so any other frame in it at or above the code's
      // last line is the candidate's, and an editor line
      // unless showLine says the code holds a break the editor does not draw.
      // Frames come innermost first. The runner's own checks below that code
      // name no such frame and keep their bare message, so the type and the
      // line come together. A stack is recorded where the Error is built, not
      // where it is thrown, so an Error made in one place and thrown in another
      // names where it was made; JavaScript keeps no record of the throw. The
      // candidate controls the value thrown, and one whose \`toString\` or
      // \`stack\` throws, or that has no text at all, must still fail its own
      // case with a reason and not the whole run.
      const ERROR_LENGTH = ${ERROR_LENGTH};
      const cutText = ${cutText};
      const errorText = ${errorText};
      const clipName = ${clipName};
      // Gives the text, and the editor line it names as a field of its own,
      // since the message is the candidate's and can read like a location.
      const candidateError = (error) => {
        // The cut runs inside the try too: the code may have replaced a String
        // method it calls, and that must fail its case, not end the run.
        const message = () => {
          try {
            return errorText(error) || ${JSON.stringify(EMPTY_ERROR)};
          } catch {
            return "The code threw a value that cannot be shown.";
          }
        };
        // The name is the candidate's to choose, so a long one is clipped as the
        // Python driver clips it; a text that does not open with the name, from
        // a toString of the code's own, is kept as it is.
        const shown = (text) => {
          const name = String(error.name);
          if (text.startsWith(name)) text = clipName(name, ${ERROR_NAME_WIDTH}) + text.slice(name.length);
          return text || ${JSON.stringify(EMPTY_ERROR)};
        };
        // The code's stack settings, and each error's stack, stay as the code
        // would see them, since an answer may read them. V8 builds error.stack
        // the first time it is read, with the formatter set then, and keeps it.
        // With no formatter of the code's own the stack is V8's text, read as
        // the code would read it; with one, that formatter runs as it would,
        // and a wrapper set for this one read only notes the call sites it is
        // given. A stack the code read already keeps its form, call sites or
        // text, and both name a line. A stack limit of zero leaves no frame.
        const stackOf = () => {
          const own = Error.prepareStackTrace;
          if (typeof own !== "function") return error.stack;
          let sites;
          Error.prepareStackTrace = function (thrown, given) {
            sites = given;
            return own.call(this, thrown, given);
          };
          try {
            const stack = error.stack;
            return sites || stack;
          } finally {
            Error.prepareStackTrace = own;
          }
        };
        try {
          const here = self.location.href;
          // The console capture shares a line with the code, so a frame in its
          // columns, a log that ran out of stack say, is not the candidate's.
          const at = (line, column) =>
            capture && line === capture[0] && column >= capture[1] && column <= capture[2] ? NaN : line;
          const stack = stackOf();
          let frames;
          if (Array.isArray(stack)) {
            frames = stack.map((site) => (site.getFileName() === here ? at(site.getLineNumber(), site.getColumnNumber()) : NaN));
          } else {
            // V8's text opens with String(error), and the message in it can hold
            // lines that read as frames (another error's stack, say), so only
            // what follows that opening is read; a text that does not open with
            // it, made before the error changed, is read whole.
            const text = String(stack);
            const head = String(error);
            frames = (text.startsWith(head) ? text.slice(head.length) : text).split("\\n").map((frame) => {
              const found = frame.indexOf(here + ":");
              const place = found === -1 ? null : /^(\\d+)(?::(\\d+))?/.exec(frame.slice(found + here.length + 1));
              return place ? at(Number(place[1]), Number(place[2])) : NaN;
            });
          }
          for (const line of frames) {
            // A call site of the code's own may give any value for its line,
            // and one that is not a number would fail the whole run when the
            // results are posted to the page. Checked with operators alone,
            // since the code may have replaced Number's functions.
            if (typeof line === "number" && line % 1 === 0 && line >= 1 && line <= lines) {
              const suffix = showLine ? " (line " + line + ")" : "";
              // Only an Error reads well as text with its type; another value
              // with a stack, such as one given Error.captureStackTrace, keeps
              // its message. The tag is read from Object.prototype.toString, so
              // a replaced Error does not change it, though a Symbol.toStringTag
              // the code sets can, which changes only how its own error reads.
              const text =
                Object.prototype.toString.call(error) === "[object Error]"
                  ? shown(String(error))
                  : message();
              return {
                error: cutText(text, ERROR_LENGTH - suffix.length) + suffix,
                ...(showLine ? { errorLine: line } : {}),
              };
            }
          }
        } catch {
          // Falls back to the message alone.
        }
        return { error: message() };
      };
      const sanitize = (value) => {
        const normalized = value === undefined ? null : value;
        try { return JSON.parse(JSON.stringify(normalized)); } catch { return String(normalized); }
      };
      function ListNode(val, next) {
        this.val = val === undefined ? 0 : val;
        this.next = next === undefined ? null : next;
      }
      self.ListNode = ListNode;
      function TreeNode(val, left, right) {
        this.val = val === undefined ? 0 : val;
        this.left = left === undefined ? null : left;
        this.right = right === undefined ? null : right;
      }
      self.TreeNode = TreeNode;
      function RandomNode(val, next, random) {
        this.val = val === undefined ? 0 : val;
        this.next = next === undefined ? null : next;
        this.random = random === undefined ? null : random;
      }
      function NextNode(val, left, right, next) {
        this.val = val === undefined ? 0 : val;
        this.left = left === undefined ? null : left;
        this.right = right === undefined ? null : right;
        this.next = next === undefined ? null : next;
      }
      function GraphNode(val, neighbors) {
        this.val = val === undefined ? 0 : val;
        this.neighbors = neighbors === undefined ? [] : neighbors;
      }
      function QuadNode(val, isLeaf, topLeft, topRight, bottomLeft, bottomRight) {
        this.val = val === undefined ? false : val;
        this.isLeaf = isLeaf === undefined ? false : isLeaf;
        this.topLeft = topLeft === undefined ? null : topLeft;
        this.topRight = topRight === undefined ? null : topRight;
        this.bottomLeft = bottomLeft === undefined ? null : bottomLeft;
        this.bottomRight = bottomRight === undefined ? null : bottomRight;
      }
      const usesNextTree = spec.argTypes?.includes("nextTree") || spec.outputType === "nextTree";
      const usesGraph = spec.argTypes?.includes("graphNode") || spec.outputType === "graphNode";
      const usesQuadTree = spec.outputType === "quadTree";
      self._Node = usesQuadTree ? QuadNode : (usesGraph ? GraphNode : (usesNextTree ? NextNode : RandomNode));
      self.Node = self._Node;
      let originalRandomNodes = new Set();
      let originalGraphNodes = new Set();
      const listFromArray = (values, pos = -1) => {
        let head = null, tail = null, cycle = null;
        values.forEach((value, index) => {
          const node = new ListNode(value);
          if (!head) head = node;
          else tail.next = node;
          tail = node;
          if (index === pos) cycle = node;
        });
        if (tail && cycle) tail.next = cycle;
        return head;
      };
      const randomListFromArray = (items) => {
        const nodes = items.map(([value]) => new RandomNode(value));
        originalRandomNodes = new Set(nodes);
        nodes.forEach((node, index) => {
          node.next = nodes[index + 1] || null;
          const random = items[index][1];
          node.random = random === null ? null : nodes[random];
        });
        return nodes[0] || null;
      };
      const graphFromAdjacency = (adjacency) => {
        if (!adjacency.length) {
          originalGraphNodes = new Set();
          return null;
        }
        const nodes = adjacency.map((_, index) => new GraphNode(index + 1));
        originalGraphNodes = new Set(nodes);
        adjacency.forEach((neighbors, index) => {
          nodes[index].neighbors = neighbors.map((value) => nodes[value - 1]);
        });
        return nodes[0];
      };
      const listToArray = (node) => {
        const values = [], seen = new Set();
        while (node) {
          if (seen.has(node))
            throw new TypeError("Returned list must not reach a node twice.");
          seen.add(node);
          values.push(node.val);
          node = node.next;
        }
        return values;
      };
      // Level-order build, parameterised by node type: the plain tree and the
      // next-pointer tree differ only in what they allocate.
      const treeBuilder = (Node) => (values) => {
        if (!values.length || values[0] === null) return null;
        const root = new Node(values[0]);
        const queue = [root];
        let index = 1;
        for (const node of queue) {
          if (index < values.length && values[index] !== null) {
            node.left = new Node(values[index]);
            queue.push(node.left);
          }
          index++;
          if (index < values.length && values[index] !== null) {
            node.right = new Node(values[index]);
            queue.push(node.right);
          }
          index++;
        }
        return root;
      };
      const treeFromArray = treeBuilder(TreeNode);
      const nextTreeFromArray = treeBuilder(NextNode);
      // A node reached twice is a cycle or a shared subtree. The walk below
      // would follow a cycle until the worker timed out, blaming the
      // candidate's loop for the serializer's.
      const treeToArray = (root) => {
        const values = [], queue = [root], seen = new Set();
        while (queue.length) {
          const node = queue.shift();
          if (!node) {
            values.push(null);
            continue;
          }
          if (seen.has(node)) throw new TypeError("Returned tree must not reach a node twice.");
          seen.add(node);
          values.push(node.val);
          queue.push(node.left || null, node.right || null);
        }
        while (values.at(-1) === null) values.pop();
        return values;
      };
      const nextTreeToLevels = (root) => {
        const levels = [], queue = root ? [root] : [], seen = new Set();
        while (queue.length) {
          const levelNodes = queue.splice(0);
          for (const node of levelNodes) {
            if (seen.has(node)) throw new TypeError("Returned tree must not reach a node twice.");
            seen.add(node);
          }
          levels.push(levelNodes.map((node) => node.val));
          for (let i = 0; i < levelNodes.length; i++) {
            if (levelNodes[i].next !== (levelNodes[i + 1] || null)) throw new TypeError("next pointers do not match the tree level order.");
            if (levelNodes[i].left) queue.push(levelNodes[i].left);
            if (levelNodes[i].right) queue.push(levelNodes[i].right);
          }
        }
        return levels;
      };
      const quadTreeToPreorder = (root) => {
        const rows = [], ancestors = new Set();
        const visit = (node) => {
          if (!node) return;
          if (ancestors.has(node)) throw new TypeError("Returned tree must not contain a cycle.");
          if (rows.length >= ${MAX_QUAD_TREE_NODES}) throw new TypeError("Returned quad tree must not expand to more than ${MAX_QUAD_TREE_NODES} nodes.");
          ancestors.add(node);
          const isLeaf = Boolean(node.isLeaf);
          rows.push([isLeaf ? 1 : 0, isLeaf && node.val ? 1 : (isLeaf ? 0 : 1)]);
          if (!isLeaf) {
            visit(node.topLeft);
            visit(node.topRight);
            visit(node.bottomLeft);
            visit(node.bottomRight);
          }
          ancestors.delete(node);
        };
        visit(root);
        return rows;
      };
      const randomListToArray = (node) => {
        const nodes = [], seen = new Set();
        while (node) {
          if (seen.has(node))
            throw new TypeError("Returned list must not reach a node twice.");
          if (originalRandomNodes.has(node)) throw new TypeError("Returned list must be a deep copy.");
          seen.add(node);
          nodes.push(node);
          node = node.next;
        }
        return nodes.map((item) => {
          if (item.random != null && !seen.has(item.random)) throw new TypeError("Returned random pointer must stay inside the copied list.");
          return [item.val, item.random == null ? null : nodes.indexOf(item.random)];
        });
      };
      const graphToAdjacency = (node) => {
        if (!node) return [];
        const byValue = new Map(), queue = [node];
        for (const current of queue) {
          if (originalGraphNodes.has(current)) throw new TypeError("Returned graph must be a deep copy.");
          if (byValue.has(current.val)) {
            if (byValue.get(current.val) !== current) throw new TypeError("Returned graph must not contain distinct nodes with the same ID.");
            continue;
          }
          byValue.set(current.val, current);
          for (const neighbor of current.neighbors || []) {
            if (neighbor == null) throw new TypeError("Returned graph has a NULL neighbor.");
            queue.push(neighbor);
          }
        }
        // graphFromAdjacency always supplies node 1; sorting below loses the entry node.
        if (node.val !== 1) throw new TypeError("Returned graph must start at node 1.");
        return Array.from(byValue.keys()).sort((a, b) => a - b).map((value) =>
          (byValue.get(value).neighbors || []).map((neighbor) => neighbor.val).sort((a, b) => a - b)
        );
      };
      const prepareArgs = (testCase, argTypes = spec.argTypes) => {
        const raw = JSON.parse(JSON.stringify(testCase.input));
        const converted = [];
        const findTreeNode = (root, value) => {
          const queue = root ? [root] : [];
          for (const node of queue) {
            if (node.val === value) return node;
            if (node.left) queue.push(node.left);
            if (node.right) queue.push(node.right);
          }
          throw new TypeError("Could not find tree node value " + value + ".");
        };
        raw.forEach((value, index) => {
          const type = argTypes?.[index];
          if (type === "cyclePos") return;
          if (type === "linkedList") converted.push(listFromArray(value, raw[spec.cyclePosParam] ?? -1));
          else if (type === "linkedListArray") converted.push(value.map((items) => listFromArray(items)));
          else if (type === "randomList") converted.push(randomListFromArray(value));
          else if (type === "graphNode") converted.push(graphFromAdjacency(value));
          else if (type === "binaryTree") converted.push(treeFromArray(value));
          else if (type === "nextTree") converted.push(nextTreeFromArray(value));
          else if (type === "treeNodeValue") converted.push(findTreeNode(converted[spec.nodeRefRootParam ?? 0], value));
          else converted.push(value);
        });
        return converted;
      };
      // A void operation has nothing to compare, so whatever it hands back is
      // dropped, as the C++ and Java harnesses already do. A judge without
      // methodReturnTypes names no void operation and records every return.
      const returnsVoid = (method) => spec.methodReturnTypes?.[method] === "void";
      // Resolved by the prelude this worker was built with, not by evaluating
      // the candidate's code here. See runWorker below.
      const entry = self.__codetrialEntry;
      if (typeof entry !== "function") {
        self.postMessage({ setupError: "Could not find " + name + " in your code - keep the starter signature." });
        return;
      }
      // What the capture ahead of the answer's code kept; see JS_CAPTURE_SOURCE.
      // None, if a built-in the answer's function declaration replaced stopped it.
      const takePrinted = self.__codetrialPrinted ?? (() => "");
      const results = [];
      for (const testCase of spec.cases) {
        takePrinted();
        let started = performance.now();
        let elapsed;
        try {
          let actual;
          if (spec.kind === "class") {
            const [methods, argsList] = testCase.input;
            const instance = new entry(...prepareArgs({ input: argsList[0] }, spec.constructorArgTypes));
            actual = [null];
            for (let i = 1; i < methods.length; i++) {
              const returned = instance[methods[i]](...argsList[i]);
              actual.push(returnsVoid(methods[i]) ? null : (returned ?? null));
            }
          } else {
            const args = prepareArgs(testCase);
            const requiresOriginal = spec.originalTreeNodeError;
            const originalTreeNodes = [];
            if (requiresOriginal) {
              const root = args[spec.nodeRefRootParam ?? 0];
              if (root) originalTreeNodes[0] = root;
              for (let i = 0; i < originalTreeNodes.length; i++) {
                const node = originalTreeNodes[i];
                if (node.left) originalTreeNodes[originalTreeNodes.length] = node.left;
                if (node.right) originalTreeNodes[originalTreeNodes.length] = node.right;
              }
            }
            started = performance.now();
            let returned;
            try {
              returned = entry(...args);
            } finally {
              elapsed = performance.now() - started;
            }
            if (requiresOriginal && returned !== null && returned !== undefined) {
              let isOriginal = false;
              for (let i = 0; i < originalTreeNodes.length; i++) {
                if (returned === originalTreeNodes[i]) {
                  isOriginal = true;
                  break;
                }
              }
              if (!isOriginal) throw new TypeError(spec.originalTreeNodeError);
            }
            if (Number.isInteger(spec.outputPrefixParam)) {
              if (!Number.isInteger(returned) || returned < 0 || returned > args[spec.outputPrefixParam].length) {
                throw new TypeError("Return value must be an integer length for the kept prefix.");
              }
              actual = args[spec.outputPrefixParam].slice(0, returned);
            } else {
              actual = Number.isInteger(spec.outputParam) ? args[spec.outputParam] : returned;
              if (spec.outputType === "linkedList") actual = listToArray(actual);
              if (spec.outputType === "randomList") actual = randomListToArray(actual);
              if (spec.outputType === "graphNode") actual = graphToAdjacency(actual);
              if (spec.outputType === "binaryTree") actual = treeToArray(actual);
              if (spec.outputType === "nextTree") actual = nextTreeToLevels(actual);
              if (spec.outputType === "quadTree") actual = quadTreeToPreorder(actual);
            }
          }
          results.push({ actual: sanitize(actual), timeMs: elapsed ?? performance.now() - started });
        } catch (error) {
          results.push({ ...candidateError(error), timeMs: elapsed ?? performance.now() - started });
        }
        const printed = takePrinted();
        if (printed) results[results.length - 1].output = printed;
      }
      self.postMessage({ results });
    };
  `;

/// The candidate's JavaScript, run as statements of the worker's own script
/// rather than evaluated from a string inside it.
///
/// Both forms run the same code with the same reach. The difference is what
/// the page has to be allowed to do: evaluating a string needs
/// `script-src 'unsafe-eval'`, and a blob worker inherits the document's
/// policy, so that permission could not be confined to the worker. It applied
/// to every script on the interview page, which is the one place a candidate's
/// own text is already being rendered. A worker built from the code needs only
/// `blob:`, so the page keeps no eval at all.
///
/// The parts go into `Blob` as separate strings, so nothing has to be escaped:
/// code holding a backtick or `${` is data here, not source being spliced. The
/// entry name is the one thing interpolated, and it comes from the judge rather
/// than the candidate; it is checked against an identifier anyway, because a
/// name reaching this line is a name being written into a program.
function runWorker(code, spec) {
  return new Promise((resolve, reject) => {
    const name = spec.kind === "class" ? spec.className : spec.entry;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name ?? "")) {
      reject(
        new Error(
          "This exercise does not name a function the runner can call.",
        ),
      );
      return;
    }
    const { code: captured, capture } = withOutputCapture(code);
    const prelude = [
      captured,
      "\n;self.__codetrialEntry = (typeof ",
      name,
      " !== 'undefined' ? ",
      name,
      " : undefined);\n",
    ];
    const url = URL.createObjectURL(
      new Blob([...prelude, JS_RUNNER_SOURCE], {
        type: "application/javascript",
      }),
    );
    const worker = new Worker(url);
    const timer = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(url);
      const error = new Error(
        `Execution timed out after ${testTimeoutMs / 1000}s - check for an infinite loop.`,
      );
      // Named as a timeout rather than tagged with a diagnostic, so it reaches
      // the same branch the catch below takes for `AbortSignal.timeout`.
      error.name = "TimeoutError";
      error.runnerUnavailable = false;
      reject(error);
    }, testTimeoutMs);
    worker.onmessage = (event) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(event.data);
    };
    // What reaches onerror is what the script itself left uncaught: a syntax
    // error or a throw at the candidate's top level, since the runner below it
    // catches every case. Its line is an editor line while it falls inside the
    // code, and the browser's "Uncaught " says nothing the type does not. The
    // runner parses on its own, so a syntax error past the code is the code
    // running on into it: something it left open, named at its last line
    // rather than by a word of the runner's. The engine also breaks lines at
    // U+2028 and U+2029, which the editor does not, so the code's length is
    // counted the engine's way to tell its frames from the runner's, and code
    // holding one shows no line at all rather than one that is off.
    const lines = code.split(LINE_BREAK).length;
    const showLine = !/[\u2028\u2029]/.test(code);
    worker.onerror = (event) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      let message = event.message
        ? event.message.replace(/^Uncaught /, "") || EMPTY_ERROR
        : "Worker crashed while running your code.";
      // The name before the first ": " is the candidate's, clipped as
      // candidateError clips it inside a case. onerror gets text, not the
      // thrown value, so a name is told from a sentence by having no
      // whitespace, and text with no ": " has no name to clip.
      const colon = message.indexOf(": ");
      if (colon !== -1 && !/\s/.test(message.slice(0, colon)))
        message =
          clipName(message.slice(0, colon), ERROR_NAME_WIDTH) +
          message.slice(colon);
      // Only the script's own location is an editor line; an error from eval
      // or new Function reports a line of that source and no file.
      let lineno = event.filename === url ? event.lineno : 0;
      // The console capture shares a line with the code, so an error thrown
      // in its columns, a stack overflow under a log call say, names no line
      // of the code, as candidateError drops such a frame.
      if (
        capture &&
        lineno === capture[0] &&
        event.colno >= capture[1] &&
        event.colno <= capture[2]
      )
        lineno = 0;
      if (/^SyntaxError\b/.test(message) && lineno > lines) {
        message =
          "SyntaxError: the code ends before a block, string, comment or statement is finished";
        lineno = code.trimEnd().split(LINE_BREAK).length;
      }
      // An event with no line gives 0, and a throw from the runner's own top
      // level, past the code, names no editor line.
      const named = showLine && lineno >= 1 && lineno <= lines;
      const line = named ? ` (line ${lineno})` : "";
      const error = new Error(
        cutText(message, ERROR_LENGTH - line.length) + line,
      );
      error.runnerUnavailable = false;
      if (named) error.editorLine = lineno;
      reject(error);
    };
    worker.postMessage({ spec, name, lines, showLine, capture });
  });
}

/// Exported so tests/browser/python-driver.test.js can run it on CPython,
/// which needs no Pyodide download.
export const pythonDriver = `
import io, json, math, sys, time
from typing import List, Optional

class _HarnessCheck(Exception):
    pass

class ListNode:
    def __init__(self, val=0, next=None):
        self.val = val
        self.next = next

class TreeNode:
    def __init__(self, val=0, left=None, right=None):
        self.val = val
        self.left = left
        self.right = right

class Node:
    def __init__(self, x: int, next=None, random=None):
        self.val = int(x)
        self.next = next
        self.random = random

class NextNode:
    def __init__(self, val=0, left=None, right=None, next=None):
        self.val = val
        self.left = left
        self.right = right
        self.next = next

class GraphNode:
    def __init__(self, val=0, neighbors=None):
        self.val = val
        self.neighbors = [] if neighbors is None else neighbors

class QuadNode:
    def __init__(self, val=False, isLeaf=False, topLeft=None, topRight=None, bottomLeft=None, bottomRight=None):
        self.val = val
        self.isLeaf = isLeaf
        self.topLeft = topLeft
        self.topRight = topRight
        self.bottomLeft = bottomLeft
        self.bottomRight = bottomRight

def _list_from_array(values, pos=-1):
    head = tail = cycle = None
    for index, value in enumerate(values):
        node = ListNode(value)
        if head is None:
            head = node
        else:
            tail.next = node
        tail = node
        if index == pos:
            cycle = node
    if tail is not None and cycle is not None:
        tail.next = cycle
    return head

_original_random_nodes = set()

def _random_list_from_array(items):
    global _original_random_nodes
    nodes = [Node(value) for value, _ in items]
    _original_random_nodes = {id(node) for node in nodes}
    for index, node in enumerate(nodes):
        node.next = nodes[index + 1] if index + 1 < len(nodes) else None
        random = items[index][1]
        node.random = None if random is None else nodes[random]
    return nodes[0] if nodes else None

_original_graph_nodes = set()

def _graph_from_adjacency(adjacency):
    global _original_graph_nodes
    if not adjacency:
        _original_graph_nodes = set()
        return None
    nodes = [GraphNode(index + 1) for index, _ in enumerate(adjacency)]
    _original_graph_nodes = {id(node) for node in nodes}
    for index, neighbors in enumerate(adjacency):
        nodes[index].neighbors = [nodes[value - 1] for value in neighbors]
    return nodes[0]

def _list_to_array(node):
    values = []
    seen = set()
    while node is not None:
        if id(node) in seen:
            raise _HarnessCheck("Returned list must not reach a node twice.")
        seen.add(id(node))
        values.append(node.val)
        node = node.next
    return values

# Level-order build, parameterised by node type: the plain tree and the
# next-pointer tree differ only in what they allocate.
def _tree_from_array(values, node_type=TreeNode):
    if not values or values[0] is None:
        return None
    root = node_type(values[0])
    queue = [root]
    index = 1
    for node in queue:
        if index < len(values) and values[index] is not None:
            node.left = node_type(values[index])
            queue.append(node.left)
        index += 1
        if index < len(values) and values[index] is not None:
            node.right = node_type(values[index])
            queue.append(node.right)
        index += 1
    return root

def _tree_to_array(root):
    values = []
    queue = [root]
    seen = set()
    for node in queue:
        if node is None:
            values.append(None)
            continue
        if id(node) in seen:
            raise _HarnessCheck("Returned tree must not reach a node twice.")
        seen.add(id(node))
        values.append(node.val)
        queue.extend([node.left, node.right])
    while values and values[-1] is None:
        values.pop()
    return values

def _next_tree_to_levels(root):
    levels = []
    queue = [root] if root is not None else []
    seen = set()
    while queue:
        level_nodes = queue
        queue = []
        for node in level_nodes:
            if id(node) in seen:
                raise _HarnessCheck("Returned tree must not reach a node twice.")
            seen.add(id(node))
        levels.append([node.val for node in level_nodes])
        for index, node in enumerate(level_nodes):
            expected_next = level_nodes[index + 1] if index + 1 < len(level_nodes) else None
            if node.next is not expected_next:
                raise _HarnessCheck("next pointers do not match the tree level order.")
            if node.left is not None:
                queue.append(node.left)
            if node.right is not None:
                queue.append(node.right)
    return levels

def _quad_tree_to_preorder(root):
    rows = []
    ancestors = set()
    # Valid bank trees have bounded depth; very deep malformed chains raise RecursionError instead of the cycle or expansion error.
    def visit(node):
        if node is None:
            return
        if id(node) in ancestors:
            raise _HarnessCheck("Returned tree must not contain a cycle.")
        if len(rows) >= ${MAX_QUAD_TREE_NODES}:
            raise _HarnessCheck("Returned quad tree must not expand to more than ${MAX_QUAD_TREE_NODES} nodes.")
        ancestors.add(id(node))
        is_leaf = bool(getattr(node, "isLeaf", False))
        rows.append([1 if is_leaf else 0, 1 if (not is_leaf or getattr(node, "val", False)) else 0])
        if not is_leaf:
            visit(getattr(node, "topLeft", None))
            visit(getattr(node, "topRight", None))
            visit(getattr(node, "bottomLeft", None))
            visit(getattr(node, "bottomRight", None))
        ancestors.remove(id(node))
    visit(root)
    return rows

def _random_list_to_array(node):
    nodes = []
    seen = set()
    while node is not None:
        if id(node) in seen:
            raise _HarnessCheck("Returned list must not reach a node twice.")
        if id(node) in _original_random_nodes:
            raise _HarnessCheck("Returned list must be a deep copy.")
        seen.add(id(node))
        nodes.append(node)
        node = node.next
    rows = []
    for node in nodes:
        if node.random is not None and id(node.random) not in seen:
            raise _HarnessCheck("Returned random pointer must stay inside the copied list.")
        rows.append([node.val, None if node.random is None else nodes.index(node.random)])
    return rows

def _graph_neighbors(node):
    return getattr(node, "neighbors", None) or []

def _graph_to_adjacency(node):
    if node is None:
        return []
    by_value = {}
    queue = [node]
    for current in queue:
        if id(current) in _original_graph_nodes:
            raise _HarnessCheck("Returned graph must be a deep copy.")
        if current.val in by_value:
            if by_value[current.val] is not current:
                raise _HarnessCheck("Returned graph must not contain distinct nodes with the same ID.")
            continue
        by_value[current.val] = current
        for neighbor in _graph_neighbors(current):
            if neighbor is None:
                raise _HarnessCheck("Returned graph has a NULL neighbor.")
            queue.append(neighbor)
    if node.val != 1:
        raise _HarnessCheck("Returned graph must start at node 1.")
    return [sorted(neighbor.val for neighbor in _graph_neighbors(by_value[value])) for value in sorted(by_value)]

# The JavaScript runner turns a non-finite number into null, and so does the
# Java harness. Here json.dumps would write a bare Infinity or NaN, which is not
# JSON: the page's JSON.parse then refuses the whole reply and every case is
# lost with the one that returned it. A nested one goes the same way, and a
# tuple is a list to the page. A non-finite float key is left to json.dumps to
# spell, as the string Infinity or NaN, which the page accepts.
def _finite_or_none(value):
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (list, tuple)):
        return [_finite_or_none(item) for item in value]
    if isinstance(value, dict):
        return {
            json.dumps(key) if isinstance(key, float) and not math.isfinite(key) else key: _finite_or_none(item)
            for key, item in value.items()
        }
    return value

def _prepare_args(case, spec, arg_types=None):
    raw = json.loads(json.dumps(case["input"]))
    arg_types = arg_types if arg_types is not None else spec.get("argTypes")
    args = []
    def find_tree_node(root, value):
        queue = [root] if root is not None else []
        for node in queue:
            if node.val == value:
                return node
            if node.left is not None:
                queue.append(node.left)
            if node.right is not None:
                queue.append(node.right)
        raise _HarnessCheck(f"Could not find tree node value {value}.")
    for index, value in enumerate(raw):
        arg_type = (arg_types or [None] * len(raw))[index]
        if arg_type == "cyclePos":
            continue
        if arg_type == "linkedList":
            args.append(_list_from_array(value, raw[spec["cyclePosParam"]] if "cyclePosParam" in spec else -1))
        elif arg_type == "linkedListArray":
            args.append([_list_from_array(items) for items in value])
        elif arg_type == "randomList":
            args.append(_random_list_from_array(value))
        elif arg_type == "graphNode":
            args.append(_graph_from_adjacency(value))
        elif arg_type == "binaryTree":
            args.append(_tree_from_array(value))
        elif arg_type == "nextTree":
            args.append(_tree_from_array(value, NextNode))
        elif arg_type == "treeNodeValue":
            args.append(find_tree_node(args[spec.get("nodeRefRootParam", 0)], value))
        else:
            args.append(value)
    return args

# How an error reaches the Tests panel. The code is compiled as <candidate>, so its frames are the ones the editor shows; a check of this driver's own, a _HarnessCheck, raises with none and keeps its bare message.
# The frames are walked through tb_next rather than traceback.extract_tb, which honours a sys.tracebacklimit the code may have set, and a frame with no line to name, as code stripped of its line table has, gives way to its caller.
# A SyntaxError's own text names the file it parsed, so only its message is kept. Its line is named only when it came from parsing the candidate's code (parsed) and is a positive int within the code: one the code raises can claim any line, so it is named by the frame that raised it, as a frame's line, held to the code too, since a traceback the code builds can pair one of its frames with any line, names any other error; only a frame of a code object the driver compiled from this run's code counts.
# The candidate chooses the exception, its class and the function name, and formatting can fail (an int past the digit limit of str, a __str__ that raises, exits or interrupts): that fails only its case, never the run, so every BaseException is caught here.
# The type's name is read through type's own descriptor, and it and the message are each copied to a plain str before they are measured or formatted, so neither a metaclass nor a str subclass runs any code; a function name comes only from code the driver compiled, a plain str already; one with no text is named by its type, and a long name cannot crowd the message out of the page's bound.
# An exception object raised in one case and again in a later one keeps its old frames at the end of its traceback, so they are dropped once read and the later case names its own raise; one raised and caught earlier in the same case, or before the cases ran, still names that first raise.
# Its traceback is read and cleared through BaseException itself so an exception's own __setattr__ or __getattribute__ cannot refuse, a SyntaxError's lineno is read only from the parser's own error, since an audit hook the code added fires inside that compile and may raise one whose lineno runs code or claims any line, and a frame is matched by its code object's identity, so none of the candidate's methods runs while the line is found; an audit hook it added still does, on the frame reads, which is why that lookup is caught whole (a trace or profile function it set runs on the driver's calls too, which this does not cover).
# The candidate's code shares this interpreter and may rebind a builtin (builtins.str = ...), so the formatter reads its own copies, bound before that code runs.
# Bound once per interpreter: the Pyodide worker runs this driver again for every run, in the globals the last run left, after its code may have rebound a builtin; compile among them, since only the driver's own parse may name the line a SyntaxError holds, and exec, which runs the code.
if "_str" not in globals():
    _str, _type, _len, _int, _issubclass, _compile, _exec = str, type, len, int, issubclass, compile, exec
    _SyntaxError, _BaseException = SyntaxError, BaseException
    _IndentationError, _TabError = IndentationError, TabError
    _CodeType, _id = type((lambda: None).__code__), id
    _BytesIO, _TextIOWrapper = io.BytesIO, io.TextIOWrapper
    _bytes, _max, _memoryview, _getattr = bytes, max, memoryview, getattr

def _clip(text, width=${ERROR_NAME_WIDTH}):
    return text if _len(text) <= width else text[: width - 3] + "..."

def _line(value, lines):
    return value if _type(value) is _int and 0 < value <= lines else None

# The code objects compiled from this run's code, by identity: Pyodide keeps one interpreter, so a frame of an earlier run's code, from a hook it added, or of code the candidate compiled under the same file name, is no line of this run's editor. Code objects compare by content, so two runs of one source would match; id does not.
def _codetrial_codes(program):
    codes, pending = {}, [program]
    while pending:
        code = pending.pop()
        if _id(code) not in codes:
            codes[_id(code)] = code
            pending.extend(item for item in code.co_consts if _type(item) is _CodeType)
    return codes

def _codetrial_error(exc, lines, codes, parsed=False, limit=${ERROR_LENGTH}):
    is_syntax = _issubclass(_type(exc), _SyntaxError)
    kind = _clip(_str.__str__(_type.__dict__["__name__"].__get__(_type(exc))))
    try:
        message = _str.__str__(_str(exc.msg or exc) if is_syntax else _str(exc))
        text = message if _type(exc) is _HarnessCheck else f"{kind}: {message}" if message else kind
    except _BaseException:
        text = f"{kind}: <exception str() failed>"
    where = line = None
    # CPython audits reading a traceback's frame and a frame's code, so an audit hook the code added runs while the line is found; whatever it raises costs this error its line, never the run.
    try:
        raised, cls = _BaseException.__traceback__.__get__(exc), _type(exc)
        # Only the driver's own parse (parsed) of the candidate's code may name the line its error holds. The parser raises from C, so its error carries the driver's frame alone, in one of the classes it raises; one that an audit hook raised inside that compile carries the hook's frame too, and a builtin the code made its entry raises in a case, not the parse: both are the code's, named by a frame. Classes are compared by identity, which no metaclass of the code's can answer.
        if parsed and raised is not None and raised.tb_next is None and (cls is _SyntaxError or cls is _IndentationError or cls is _TabError):
            line = _line(exc.lineno, lines)
            if line:
                where = f"line {line}"
        if where is None:
            tb, last = raised, None
            while tb is not None:
                if _id(tb.tb_frame.f_code) in codes and _line(tb.tb_lineno, lines):
                    last = tb
                tb = tb.tb_next
            if last is not None:
                name = _clip(last.tb_frame.f_code.co_name)
                line = last.tb_lineno
                where = f"line {line}" if name == "<module>" else f"line {line}, in {name}"
    except _BaseException:
        where = line = None
    _BaseException.with_traceback(exc, None)
    suffix = f" ({where})" if where else ""
    # A lone surrogate, which the code can put in the message or a name, would reach the page as one through json and make the agent drop the packet; each becomes U+FFFD, as cutText makes it on the page.
    # Done by comparison alone, since a codec lookup reads the builtins the code may have rebound.
    text = "".join("\\ufffd" if "\\ud800" <= c <= "\\udfff" else c for c in text[: limit - _len(suffix)] + suffix)
    # The line goes beside the text as a field of its own: the message is the candidate's and can read like a location.
    return text, line

def _codetrial_failure(key, exc, lines, codes, parsed=False):
    text, line = _codetrial_error(exc, lines, codes, parsed)
    return {key: text, key + "Line": line} if line else {key: text}

# What an answer prints, as the bytes under the sys.stdout it gets, so what is
# written to sys.stdout.buffer or its raw is kept too. Closing it does nothing,
# since the code may close it, or a file it wrapped around it, and keeps what
# the case printed. What is written to the descriptor itself is not captured.
class _Printed(_BytesIO):
    name = "<stdout>"
    mode = "wb"

    def fileno(self):
        return 1

    def close(self):
        pass

    # 500 code points of up to four bytes, a line break of up to two and one
    # byte past it fit in 4 * (limit + 1), so the page still sees the cut. The
    # rest is dropped as it is written, so a print loop holds no more. Once full,
    # the bytes print writes return at once, which halves what such a loop costs.
    def write(self, data):
        room = 4 * (${PRINTED_OUTPUT_LIMIT} + 1) - self.tell()
        if room <= 0 and _type(data) is _bytes:
            return _len(data)
        data = _memoryview(data).cast("B")
        _BytesIO.write(self, data[: _max(0, room)])
        return data.nbytes

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    # A view of a copy, so one the answer keeps from sys.stdout.buffer.getbuffer()
    # does not stop the next case from clearing these bytes. A real
    # sys.stdout.buffer has no getbuffer.
    def getbuffer(self):
        return _memoryview(self.getvalue())

    # The interpreter gives its own stdout a mode, which fast I/O templates read.
    def as_stdout(self):
        self.raw = self
        stdout = _TextIOWrapper(self, "utf-8", "backslashreplace", newline="", write_through=True)
        stdout.mode = "w"
        return stdout

def _flush_stdout():
    try:
        sys.stdout.flush()
    except (Exception, SystemExit):
        pass  # The answer's own stdout may be detached or have no flush.

# In place before the code runs, so that a reference to sys.stdout the code
# takes at its top level writes here too.
def _codetrial_main(user_code, spec_json):
    # A handler the last run added would log each line once more, and keep
    # basicConfig from taking the answer's changed arguments. Handlers the
    # answer set to something else are left as they are, and so is a logging
    # it rebound so far that they cannot be reached.
    logging = sys.modules.get("logging")
    try:
        if logging:
            for logger in [logging.root, *logging.root.manager.loggerDict.values()]:
                handlers = getattr(logger, "handlers", None)
                if _type(handlers) is list:
                    handlers.clear()
    except _BaseException:
        pass
    real_stdout, printed = sys.stdout, _Printed()
    sys.stdout = own_stdout = printed.as_stdout()
    try:
        return _codetrial_run(user_code, spec_json, real_stdout, own_stdout, printed)
    finally:
        sys.stdout = real_stdout

def _codetrial_run(user_code, spec_json, real_stdout, own_stdout, printed):
    spec = json.loads(spec_json)
    node_class = QuadNode if spec.get("outputType") == "quadTree" else (GraphNode if "graphNode" in (spec.get("argTypes") or []) or spec.get("outputType") == "graphNode" else (NextNode if "nextTree" in (spec.get("argTypes") or []) or spec.get("outputType") == "nextTree" else Node))
    ns = {"ListNode": ListNode, "TreeNode": TreeNode, "Node": node_class, "List": List, "Optional": Optional}
    # Python ends a line at CRLF, CR or LF; a line past the last one is none the editor shows.
    lines = len(user_code.replace("\\r\\n", "\\n").replace("\\r", "\\n").split("\\n"))
    # SystemExit is not an Exception: catch it too, so an answer's sys.exit()
    # fails its own case, or the setup, instead of ending the whole run.
    # One try for both steps, so what the top level printed is flushed whichever failed; no program means the parse did.
    program, codes = None, {}
    try:
        program = _compile(user_code, "<candidate>", "exec")
        codes = _codetrial_codes(program)
        _exec(program, ns)
    except (Exception, SystemExit) as exc:
        return json.dumps(_codetrial_failure("setupError", exc, lines, codes, parsed=program is None))
    finally:
        # What the top level prints belongs to no case; it goes to the real
        # stdout, cut as a case's is.
        _flush_stdout()
        if printed.tell():
            real_stdout.write(printed.getvalue().decode("utf-8", "replace"))

    try:
        if spec["kind"] == "class":
            target = ns[spec["className"]]
        else:
            entry = spec["entry"]
            if "Solution" in ns and hasattr(ns["Solution"], entry):
                solution = ns["Solution"]
                # A new instance for every case, as the C++ and Java harnesses
                # build one: what an answer keeps on self must not reach the
                # next case, and an exception from __init__ fails the case it
                # was raised in instead of reading as a missing method.
                def target(*args):
                    return getattr(solution(), entry)(*args)
            elif entry in ns and callable(ns[entry]):
                target = ns[entry]
            else:
                raise KeyError(entry)
    except Exception:
        name = spec.get("className") or spec["entry"]
        return json.dumps({"setupError": f"Could not find {name} in your code - keep the starter signature."})

    results = []
    void_methods = {name for name, kind in (spec.get("methodReturnTypes") or {}).items() if kind == "void"}
    # The answer may have deleted sys.stdout; its cases then print nowhere.
    top_stdout = _getattr(sys, "stdout", None)
    for case in spec["cases"]:
        # What the answer prints is kept for the case it ran in, which the Tests
        # panel shows. A stdout the code set at the top level stays, since the
        # answer may read it back; one a case left behind, or detached, does not.
        sys.stdout = printed.as_stdout() if top_stdout is own_stdout else top_stdout
        printed.seek(0)
        printed.truncate()
        t0 = time.perf_counter()
        elapsed = None
        try:
            if spec["kind"] == "class":
                methods, args_list = case["input"]
                instance = target(*_prepare_args({"input": args_list[0]}, spec, spec.get("constructorArgTypes")))
                actual = [None]
                for method, args in zip(methods[1:], args_list[1:]):
                    returned = getattr(instance, method)(*args)
                    # A void operation has nothing to compare, as in the JavaScript runner.
                    actual.append(None if method in void_methods else returned)
            else:
                args = _prepare_args(case, spec)
                requires_original = spec.get("originalTreeNodeError")
                original_tree_nodes = []
                if requires_original:
                    root = args[spec.get("nodeRefRootParam", 0)]
                    if root is not None:
                        original_tree_nodes.append(root)
                    for node in original_tree_nodes:
                        if node.left is not None:
                            original_tree_nodes.append(node.left)
                        if node.right is not None:
                            original_tree_nodes.append(node.right)
                t0 = time.perf_counter()
                try:
                    returned = target(*args)
                finally:
                    elapsed = (time.perf_counter() - t0) * 1000
                if requires_original and returned is not None:
                    for node in original_tree_nodes:
                        if returned is node:
                            break
                    else:
                        raise _HarnessCheck(spec["originalTreeNodeError"])
                output_prefix_param = spec.get("outputPrefixParam")
                output_param = spec.get("outputParam")
                if isinstance(output_prefix_param, int):
                    if type(returned) is not int or returned < 0 or returned > len(args[output_prefix_param]):
                        raise _HarnessCheck("Return value must be an integer length for the kept prefix.")
                    actual = args[output_prefix_param][:returned]
                else:
                    actual = args[output_param] if isinstance(output_param, int) else returned
                    if spec.get("outputType") == "linkedList":
                        actual = _list_to_array(actual)
                    if spec.get("outputType") == "randomList":
                        actual = _random_list_to_array(actual)
                    if spec.get("outputType") == "graphNode":
                        actual = _graph_to_adjacency(actual)
                    if spec.get("outputType") == "binaryTree":
                        actual = _tree_to_array(actual)
                    if spec.get("outputType") == "nextTree":
                        actual = _next_tree_to_levels(actual)
                    if spec.get("outputType") == "quadTree":
                        actual = _quad_tree_to_preorder(actual)
            try:
                converted = _finite_or_none(actual)
                json.dumps(converted, allow_nan=False)
                actual = converted
            except (TypeError, ValueError, RecursionError):
                actual = repr(actual)
            results.append({"actual": actual, "timeMs": elapsed if elapsed is not None else (time.perf_counter() - t0) * 1000})
        except (Exception, SystemExit) as exc:
            results.append({**_codetrial_failure("error", exc, lines, codes), "timeMs": elapsed if elapsed is not None else (time.perf_counter() - t0) * 1000})
        _flush_stdout()
        output = printed.getvalue()
        if output:
            results[-1]["output"] = output.decode("utf-8", "replace")
    return json.dumps({"results": results})

_codetrial_main(_CODETRIAL_CODE, _CODETRIAL_SPEC)
`;

/// Python runs in a Worker for the same reason JavaScript does: `while True:
/// pass` on the main thread would freeze the timer, the transcript and the
/// interviewer's audio with no way back short of a reload. Reuse the worker
/// across runs to avoid loading the multi-megabyte runtime for each one.
async function runPython(code, spec, reportStatus = null) {
  reportStatus?.("booting");
  let worker;
  try {
    worker = await pythonWorkerOnce();
  } catch (error) {
    return outage(errorText(error));
  }
  reportStatus?.("running");
  return new Promise((resolve) => {
    let timer = null;
    // A timeout, a crash or the end of the runtime leaves the worker unusable.
    // A setupError alone (for instance, a syntax error) does not.
    const finish = (value, fatal = false) => {
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      if (fatal) {
        worker.terminate();
        pythonWorkerPromise = null;
      }
      resolve(value);
    };
    timer = setTimeout(() => {
      finish(
        {
          setupError: `Execution timed out after ${testTimeoutMs / 1000}s - check for an infinite loop.`,
          diagnostic: DIAGNOSTIC.timeout,
        },
        true,
      );
    }, testTimeoutMs);
    worker.onmessage = (event) => finish(event.data, event.data?.fatal);
    worker.onerror = (event) =>
      finish(
        { setupError: event.message || "The Python runtime crashed." },
        true,
      );
    worker.postMessage({ code, spec: JSON.stringify(spec) });
  });
}

function pythonWorkerOnce() {
  if (!pythonWorkerPromise) {
    pythonWorkerPromise = startPythonWorker();
    pythonWorkerPromise.catch(() => {
      pythonWorkerPromise = null;
    });
  }
  return pythonWorkerPromise;
}

/// Resolves only once the runtime is loaded, so the multi-megabyte first
/// download happens on this budget rather than eating a run's 5 seconds and
/// getting reported as an infinite loop.
async function startPythonWorker() {
  const indexURL = pyodideBaseUrl();
  const loader = await pyodideLoader(`${indexURL}pyodide.js`);
  const source = `${loader}
    const ERROR_LENGTH = ${ERROR_LENGTH};
    const cutText = ${cutText};
    const errorText = ${errorText};
    const ready = loadPyodide({ indexURL: ${JSON.stringify(indexURL)} });
    ready.then(
      () => self.postMessage({ ready: true }),
      (error) => self.postMessage({ setupError: errorText(error) }),
    );
    self.onmessage = async (event) => {
      try {
        const pyodide = await ready;
        pyodide.globals.set("_CODETRIAL_CODE", event.data.code);
        pyodide.globals.set("_CODETRIAL_SPEC", event.data.spec);
        self.postMessage(JSON.parse(pyodide.runPython(${JSON.stringify(pythonDriver)})));
      } catch (error) {
        // Pyodide marks the error that ends its runtime (os._exit, a stack
        // overflow in C) but not the ones it raises once the runtime is gone.
        const setupError = errorText(error);
        const fatal =
          Boolean(error?.pyodide_fatal_error) ||
          setupError.startsWith("Pyodide already ");
        self.postMessage({ setupError, fatal });
      }
    };
  `;
  const url = URL.createObjectURL(
    new Blob([source], { type: "application/javascript" }),
  );
  const worker = new Worker(url);
  const booted = await new Promise((resolve) => {
    const timer = setTimeout(
      () =>
        resolve({ setupError: "The Python runtime did not start in time." }),
      pythonBootTimeoutMs,
    );
    worker.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.onerror = (event) => {
      clearTimeout(timer);
      resolve({
        setupError:
          event.message || "The Python runtime crashed while starting.",
      });
    };
  });
  worker.onmessage = null;
  worker.onerror = null;
  // Revoked only once the worker has answered, so the script fetch cannot race
  // the revocation the way it can when this runs right after the constructor.
  URL.revokeObjectURL(url);
  if (!booted.ready) {
    worker.terminate();
    throw new Error(booted.setupError || "The Python runtime failed to start.");
  }
  return worker;
}

/// Read as text rather than `importScripts`d, because the Worker is built from
/// a blob and the loader has to sit in the same source as the driver below.
///
/// No hash check here any more. The bytes are ours, `fetch-vendor` verified
/// them against SHA256SUMS before they reached the disk, and `connect-src` no
/// longer permits an origin that could substitute anything else.
async function pyodideLoader(url) {
  // Without a deadline a stalled response leaves the Run button disabled
  // forever.
  const response = await fetch(url, {
    signal: AbortSignal.timeout(pythonBootTimeoutMs),
  });
  if (!response.ok) throw new Error("Could not load the Python runtime.");
  return response.text();
}
