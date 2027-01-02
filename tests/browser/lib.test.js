// Run with: node --test tests/browser/*.test.js
// Covers the browser judge/report contracts that used to be asserted by
// substring-matching web/interview.js from Rust.

import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  assertIncludesCompact,
  functionBody,
  livekitSource,
  memoryStorage,
  read,
  response,
} from "./source.js";
import { historyKey, saveReportHistory } from "../../web/history.js";

import {
  ACTIVE_CONTRACT,
  createBannerBoard,
  MAX_UNCLEAR_LINES,
  unclearLinesOf,
  boardOpBatches,
  surfaceLabel,
  boardStreamOptions,
  nextBoardCapture,
  interviewMode,
  modeIsWhiteboard,
  FRAMEWORKS,
  frameworkPhases,
  frameworkChecklist,
  captionWindow,
  TIME_WARNING_S,
  acceptsReport,
  checkAnswer,
  clamp,
  codeUpdatePayload,
  canonicalJson,
  countdown,
  deepEqual,
  endInterviewPayload,
  escapeHtml,
  formatTime,
  IMPROVEMENT_PLAN_TEXT_MAX,
  INTEGRITY_DETAIL_MAX,
  MAX_INTEGRITY_ROWS,
  integrityEventPayload,
  interviewerReconnectMessage,
  normalize,
  orPlaceholder,
  providerUiState,
  renderValue,
  reportContractStatus,
  replayTimeline,
  responseWindowLabel,
  responseWindows,
  roomInterviewer,
  sanitizeReport,
  sessionReport,
  testPayload,
  timeWarningPayload,
  topics,
  uncapturedBoardPhases,
  whiteboardPhaseLabel,
} from "../../web/lib.js";

test("provider degradation states distinguish availability and evaluation truth", () => {
  const expected = {
    connecting: [false, false],
    live: [true, false],
    reconnecting: [true, false],
    interviewer_reconnecting: [true, false],
    degraded: [false, true],
    report_generating: [true, false],
    incomplete_report: [false, true],
    retry_ready: [false, true],
    report_unreadable: [false, false],
    report_undrawable: [false, false],
  };
  for (const [kind, [personalized, retry]] of Object.entries(expected)) {
    const state = providerUiState(kind, "provider refused\nsecret");
    assert.equal(state.personalized, personalized, kind);
    assert.equal(state.retry, retry, kind);
    assert.ok(state.label && state.message, kind);
    assert.doesNotMatch(state.message, /\n/);
  }
  assert.match(
    providerUiState("degraded").message,
    /will not create a personalized evaluation/,
  );
  assert.doesNotMatch(
    providerUiState("degraded", "https:\/\/key:secret@example.test").message,
    /secret|example/,
  );
  assert.match(
    providerUiState("degraded", "429 Too Many Requests").message,
    /busy or rate limited/,
  );
  assert.match(
    providerUiState("incomplete_report").message,
    /No scores or verdict were created/,
  );
  assert.notEqual(
    providerUiState("live").message,
    providerUiState("reconnecting").message,
  );
});

const indexPair = { checker: "indexPair" };
const palindrome = { checker: "palindrome" };
const exact = { checker: "exact" };
const tripletSet = { checker: "tripletSet" };
const integerRows = { checker: "integerRows" };
const integerCombinations = { checker: "integerCombinations" };
const unorderedGroups = { checker: "unorderedGroups" };
const balancedBst = { checker: "balancedBst" };
const dependencyOrder = { checker: "dependencyOrder" };
const approxNumber = { checker: "approxNumber" };

test("indexPair checker accepts any valid index pair, not just the expected one", () => {
  const testCase = { input: [[2, 7, 11, 15], 9], expected: [0, 1] };

  assert.equal(checkAnswer(indexPair, testCase, [0, 1]), true);
  assert.equal(checkAnswer(indexPair, testCase, [1, 0]), true);
});

test("indexPair checker rejects reused, out-of-range, and non-integer indices", () => {
  const testCase = { input: [[3, 3], 6], expected: [0, 1] };

  assert.equal(
    checkAnswer(indexPair, testCase, [0, 1]),
    true,
    "duplicate values are solvable",
  );
  assert.equal(
    checkAnswer(indexPair, testCase, [0, 0]),
    false,
    "same element twice",
  );
  assert.equal(
    checkAnswer(indexPair, testCase, [0, 5]),
    false,
    "index past the end",
  );
  assert.equal(
    checkAnswer(indexPair, testCase, [0, -1]),
    false,
    "negative index",
  );
  assert.equal(
    checkAnswer(indexPair, testCase, [0, 1.5]),
    false,
    "non-integer index",
  );
  assert.equal(checkAnswer(indexPair, testCase, [0]), false, "wrong arity");
  assert.equal(checkAnswer(indexPair, testCase, "01"), false, "not an array");
  assert.equal(
    checkAnswer(indexPair, { input: [[1, 2], 9], expected: [] }, [0, 1]),
    false,
    "sum mismatch",
  );
});

test("palindrome checker accepts any equal-length palindromic substring", () => {
  const testCase = { input: ["cbbd"], expected: "bb" };

  assert.equal(checkAnswer(palindrome, testCase, "bb"), true);
  assert.equal(
    checkAnswer(palindrome, { input: ["aba"], expected: "aba" }, "aba"),
    true,
  );
  assert.equal(
    checkAnswer(palindrome, testCase, "cb"),
    false,
    "not a palindrome",
  );
  assert.equal(
    checkAnswer(palindrome, testCase, "bbbb"),
    false,
    "wrong length",
  );
  assert.equal(
    checkAnswer(palindrome, testCase, "xx"),
    false,
    "not a substring of the input",
  );
  assert.equal(checkAnswer(palindrome, testCase, 42), false, "not a string");
});

test("default checker compares deeply and treats undefined as null", () => {
  assert.equal(
    checkAnswer(exact, { input: [], expected: [1, [2, 3]] }, [1, [2, 3]]),
    true,
  );
  assert.equal(
    checkAnswer(exact, { input: [], expected: [1, 2] }, [1, 2, 3]),
    false,
  );
  assert.equal(
    checkAnswer(exact, { input: [], expected: null }, undefined),
    true,
  );
  assert.equal(normalize(undefined), null);
  assert.equal(deepEqual([undefined], [null]), true);
  assert.equal(
    deepEqual({ a: 1 }, { a: 1 }),
    false,
    "objects are not compared structurally",
  );
});

test("approxNumber checker accepts small floating point drift", () => {
  assert.equal(
    checkAnswer(approxNumber, { input: [], expected: 9.261 }, 9.261000001),
    true,
  );
  assert.equal(
    checkAnswer(approxNumber, { input: [], expected: 9.261 }, 9.27),
    false,
  );
  assert.equal(
    checkAnswer(approxNumber, { input: [], expected: 1 }, "1"),
    false,
  );
});

test("approxNumber checker compares a list number by number", () => {
  const row = { input: [], expected: [3, 13 / 3] };
  for (const answer of [
    [3, 13 / 3],
    [3.000009, 4.333325],
  ])
    assert.equal(checkAnswer(approxNumber, row, answer), true, `${answer}`);
  for (const [why, answer] of [
    ["the first number is off", [3.00002, 13 / 3]],
    ["the last number is off", [3, 4.33]],
    ["the numbers are swapped", [13 / 3, 3]],
    ["one is missing", [3]],
    ["one is left over", [3, 13 / 3, 0]],
    ["empty", []],
    ["NaN", [3, NaN]],
    ["Infinity", [3, Infinity]],
    ["null in the list", [3, null]],
    ["text in the list", ["3", 13 / 3]],
    ["a list in the list", [[3], 13 / 3]],
    ["not a list", 3],
    ["null", null],
    ["undefined", undefined],
    ["an object", { 0: 3, 1: 13 / 3, length: 2 }],
  ])
    assert.equal(checkAnswer(approxNumber, row, answer), false, why);
  assert.equal(
    checkAnswer(approxNumber, { input: [], expected: 3 }, [3]),
    false,
    "a list is no answer where one number is expected",
  );
});

test("arrayBag checker ignores order but preserves multiplicity", () => {
  const spec = { checker: "arrayBag" };

  assert.equal(
    checkAnswer(
      spec,
      { input: [], expected: [0, 1, 3, 0, 4] },
      [4, 0, 3, 1, 0],
    ),
    true,
  );
  assert.equal(
    checkAnswer(spec, { input: [], expected: ["ad", "ae", "af"] }, [
      "af",
      "ad",
      "ae",
    ]),
    true,
  );
  assert.equal(
    checkAnswer(spec, { input: [], expected: ["aa", "aa"] }, ["aa"]),
    false,
  );
  assert.equal(checkAnswer(spec, { input: [], expected: [2, 2] }, [2]), false);
  assert.equal(
    checkAnswer(spec, { input: [], expected: [2, 2] }, [2, 3]),
    false,
  );
  assert.equal(
    checkAnswer(spec, { input: [], expected: [0, 9] }, [9, 0]),
    true,
  );
});

test("order-free checkers do not depend on the browser's collation", () => {
  // Thai ignores the minus sign, so -1 and 1 tie and keep their input order.
  const compare = String.prototype.localeCompare;
  String.prototype.localeCompare = function (other, _locale, options) {
    return compare.call(this, other, "th", options);
  };
  try {
    for (const [checker, expected] of [
      ["arrayBag", [1, -1]],
      ["integerRows", [[1], [-1]]],
      ["integerCombinations", [[1], [-1]]],
    ])
      assert.equal(
        checkAnswer(
          { checker },
          { input: [], expected },
          [...expected].reverse(),
        ),
        true,
        checker,
      );
  } finally {
    String.prototype.localeCompare = compare;
  }
});

test("tripletSet checker ignores triplet and result order", () => {
  const testCase = {
    input: [],
    expected: [
      [-1, -1, 2],
      [-1, 0, 1],
    ],
  };

  assert.equal(
    checkAnswer(tripletSet, testCase, [
      [1, -1, 0],
      [2, -1, -1],
    ]),
    true,
  );
  assert.equal(
    checkAnswer(tripletSet, testCase, [[-1, 0, 1]]),
    false,
    "missing triplet",
  );
  assert.equal(
    checkAnswer(tripletSet, testCase, [
      [-1, 0, 1],
      [-1, -1, 3],
    ]),
    false,
    "wrong sum",
  );
  assert.equal(
    checkAnswer(tripletSet, testCase, [[-1, 0]]),
    false,
    "wrong triplet size",
  );
});

test("integer row checkers handle nested backtracking outputs", () => {
  assert.equal(
    checkAnswer(
      integerRows,
      {
        input: [],
        expected: [
          [1, 2],
          [2, 1],
        ],
      },
      [
        [2, 1],
        [1, 2],
      ],
    ),
    true,
  );
  assert.equal(
    checkAnswer(integerRows, { input: [], expected: [[1, 2]] }, [[2, 1]]),
    false,
    "permutation row order matters",
  );
  assert.equal(
    checkAnswer(
      integerCombinations,
      { input: [], expected: [[2, 2, 3], [7]] },
      [[7], [3, 2, 2]],
    ),
    true,
  );
  assert.equal(
    checkAnswer(integerCombinations, { input: [], expected: [[1, 1]] }, [[1]]),
    false,
    "row multiplicity matters",
  );
});

test("unorderedGroups checker ignores group and word order", () => {
  const testCase = {
    input: [],
    expected: [["eat", "tea", "ate"], ["tan", "nat"], ["bat"]],
  };

  assert.equal(
    checkAnswer(unorderedGroups, testCase, [
      ["bat"],
      ["nat", "tan"],
      ["ate", "eat", "tea"],
    ]),
    true,
  );
  assert.equal(
    checkAnswer(unorderedGroups, testCase, [
      ["bat"],
      ["nat"],
      ["ate", "eat", "tea"],
    ]),
    false,
    "missing word",
  );
  assert.equal(
    checkAnswer(unorderedGroups, testCase, [
      ["bat", "tab"],
      ["nat", "tan"],
      ["ate", "eat"],
    ]),
    false,
    "wrong grouping",
  );
  assert.equal(
    checkAnswer(unorderedGroups, { input: [], expected: [["", ""]] }, [[""]]),
    false,
    "duplicate count matters",
  );
  for (const groups of [
    [["ab", "ba"], ["abba"]],
    [["a", "a"], ["aa"]],
    [["\u00e9"], ["e\u0301"]],
  ]) {
    for (const answer of [groups, [...groups].reverse()]) {
      assert.equal(
        checkAnswer(unorderedGroups, { input: [], expected: groups }, answer),
        true,
        `groups whose words join to the same text: ${JSON.stringify(answer)}`,
      );
    }
  }
});

function shuffleAnagramFixture(values, seed) {
  const result = values.slice();
  for (let i = result.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 4294967296) * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function anagramSortFixture(count) {
  const groups = Array.from({ length: count }, (_, i) => {
    const a = Math.floor(i / 50) + 1;
    const b = (i % 50) + 1;
    const word = "a".repeat(a) + "b".repeat(b) + "c".repeat(100 - a - b);
    return Array.from(
      { length: 10 },
      (_, shift) => word.slice(shift) + word.slice(0, shift),
    );
  });
  const expected = shuffleAnagramFixture(groups, 123);
  const actual = shuffleAnagramFixture(groups, 1122).map((group, i) =>
    shuffleAnagramFixture(group, 123 + i),
  );
  for (const result of [actual, expected]) {
    result.forEach(Object.freeze);
    Object.freeze(result);
  }
  return { testCase: { input: [groups.flat()], expected }, actual };
}

for (const count of [0, 1, 10, 100, 1000]) {
  test(`unorderedGroups keeps serialization work linear for ${count} groups`, (t) => {
    const { testCase, actual } = anagramSortFixture(count);
    const stringify = JSON.stringify;
    let serializations = 0;
    let accepted;
    try {
      JSON.stringify = (group, ...args) => {
        serializations++;
        return stringify(group, ...args);
      };
      accepted = checkAnswer(unorderedGroups, testCase, actual);
    } finally {
      JSON.stringify = stringify;
    }
    assert.equal(accepted, true);
    t.diagnostic(`${count} groups: ${serializations} serializations`);
    // Allow another per-group pass and a small fixed setup cost.
    assert.ok(
      serializations <= 4 * count + 4,
      "serialization work must stay within a linear budget",
    );
    if (count) {
      assert.equal(
        checkAnswer(unorderedGroups, testCase, actual.slice(1)),
        false,
        "a missing group must still fail",
      );
    }
  });
}

test("balancedBst checker accepts any balanced BST with the same inorder values", () => {
  assert.equal(
    checkAnswer(balancedBst, { input: [[1, 3]], expected: [3, 1] }, [
      1,
      null,
      3,
    ]),
    true,
  );
  assert.equal(
    checkAnswer(balancedBst, { input: [[1, 2, 3, 4]], expected: [] }, [
      2,
      1,
      3,
      null,
      null,
      null,
      4,
    ]),
    true,
  );
  assert.equal(
    checkAnswer(balancedBst, { input: [[1, 2, 3, 4]], expected: [] }, [
      1,
      null,
      2,
      null,
      3,
      null,
      4,
    ]),
    false,
  );
  assert.equal(
    checkAnswer(balancedBst, { input: [[1, 2, 3]], expected: [] }, [2, 3, 1]),
    false,
  );
});

test("dependencyOrder checker accepts any valid course order", () => {
  const testCase = {
    input: [
      4,
      [
        [1, 0],
        [2, 0],
        [3, 1],
        [3, 2],
      ],
    ],
    expected: [0, 1, 2, 3],
  };

  assert.equal(checkAnswer(dependencyOrder, testCase, [0, 2, 1, 3]), true);
  assert.equal(checkAnswer(dependencyOrder, testCase, [0, 1, 2, 3]), true);
  assert.equal(
    checkAnswer(dependencyOrder, testCase, [0, 1, 3, 2]),
    false,
    "course before prerequisite",
  );
  assert.equal(
    checkAnswer(dependencyOrder, testCase, [0, 1, 1, 3]),
    false,
    "duplicate course",
  );
  assert.equal(
    checkAnswer(dependencyOrder, testCase, [0, 1, 3]),
    false,
    "missing course",
  );
  assert.equal(
    checkAnswer(
      dependencyOrder,
      {
        input: [
          2,
          [
            [1, 0],
            [0, 1],
          ],
        ],
        expected: [],
      },
      [],
    ),
    true,
  );
  assert.equal(
    checkAnswer(
      dependencyOrder,
      {
        input: [
          2,
          [
            [1, 0],
            [0, 1],
          ],
        ],
        expected: [],
      },
      [0, 1],
    ),
    false,
  );
});

test("renderValue serializes and truncates long output", () => {
  assert.equal(renderValue([1, 2]), "[1,2]");
  assert.equal(renderValue(undefined), "undefined");
  assert.equal(renderValue("x"), '"x"');

  const long = renderValue("a".repeat(400));
  assert.equal(long.length, 118, "117 chars plus the ellipsis");
  assert.ok(long.endsWith("…"));

  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(
    renderValue(cyclic),
    "[object Object]",
    "falls back instead of throwing",
  );
});

// A character outside the basic plane is two UTF-16 units, and the cut counts
// units, so it can end between them. JSON.stringify writes the lone first half
// that leaves as an escape the agent's parser refuses, and the agent then drops
// the whole test-results packet, not only this value. The emoji is a fixture
// for its width, not for its meaning.
const WIDE = "\u{1F600}";

test("renderValue keeps the longest well-formed prefix of a long value", () => {
  // Shifting the characters by one letter at a time moves the cut through
  // both halves of a pair. Their first halves are 0xD800, 0xD83D and 0xDBFF:
  // both ends of the range a cut backs up on, and one inside it. The quote
  // JSON.stringify opens with is unit 0, so `letters` letters put the first
  // half at unit letters + 1, and the cut keeps units 0-116; the three
  // placements around that bound are also spelled out.
  const examples = {
    114: `"${"a".repeat(114)}${WIDE}…`, // the pair ends at the cut
    115: `"${"a".repeat(115)}…`, // the cut falls inside the pair
    116: `"${"a".repeat(116)}…`, // the pair starts after the cut
  };
  for (const wide of ["\u{10000}", WIDE, "\u{10FFFD}"]) {
    for (let letters = 0; letters <= 200; letters += 1) {
      const value = "a".repeat(letters) + wide.repeat(80);
      const whole = JSON.stringify(value);
      const shown = renderValue(value);
      const kept = shown.slice(0, -1);
      const label = `${letters} letters before U+${wide.codePointAt(0).toString(16)}`;
      if (wide === WIDE && letters in examples) {
        assert.equal(shown, examples[letters], label);
      }
      assert.ok(shown.isWellFormed(), label);
      assert.ok(shown.endsWith("…"), label);
      assert.ok(whole.startsWith(kept), label);
      assert.equal(
        kept.length,
        whole.slice(0, 117).isWellFormed() ? 117 : 116,
        label,
      );
    }
  }
});

test("renderValue cuts text only past 120 units", () => {
  // JSON.stringify adds two quotes, so these serialize to 120, 121 and 121
  // units: the longest text shown whole, the shortest one cut, and the
  // shortest one cut with a pair straddling the cut.
  const longest = "a".repeat(118);
  assert.equal(renderValue(longest), `"${longest}"`);
  assert.equal(renderValue("a".repeat(119)), `"${"a".repeat(116)}…`);
  assert.equal(
    renderValue(`${"a".repeat(115)}${WIDE}aa`),
    `"${"a".repeat(115)}…`,
  );
});

test("renderValue output is well formed whichever path made its text", () => {
  // A whole pair in a value shown in full is kept as it is.
  assert.equal(renderValue(`a${WIDE}b`), `"a${WIDE}b"`);
  // JSON.stringify escapes a lone surrogate inside a string, but a value it
  // cannot write falls back to String, which keeps one as it is: a value
  // JSON.stringify skips, and one whose toJSON throws. Either half can be the
  // one left alone, so each is tried at both ends of its range.
  for (const half of ["\ud800", "\udbff", "\udc00", "\udfff"]) {
    const label = `U+${half.charCodeAt(0).toString(16)}`;
    assert.equal(renderValue(Symbol(half)), "Symbol(\ufffd)", label);
    assert.equal(
      renderValue({
        toJSON() {
          throw new Error("not JSON");
        },
        toString: () => half,
      }),
      "\ufffd",
      label,
    );
    assert.equal(
      renderValue(Symbol(`${half}${"a".repeat(200)}`)),
      `Symbol(\ufffd${"a".repeat(109)}…`,
      label,
    );
  }
});

test("testPayload keeps the agent wire contract and caps failures at four", () => {
  const summary = {
    passed: 1,
    total: 7,
    language: "python",
    setupError: "",
    cases: [
      { label: "ok", pass: true },
      {
        label: "mine-0",
        candidate: true,
        pass: null,
        input: "[10]",
        got: "[20]",
        // What a case printed is the candidate's alone.
        output: "debug",
      },
      {
        label: "mine-1",
        candidate: true,
        pass: null,
        input: "[11]",
        got: "[21]",
      },
      {
        label: "mine-2",
        candidate: true,
        pass: null,
        input: "[12]",
        got: "[22]",
      },
      {
        label: "mine-3",
        candidate: true,
        pass: null,
        input: "[13]",
        got: "[23]",
      },
      {
        label: "mine-4",
        candidate: true,
        pass: null,
        input: "[14]",
        got: "[24]",
      },
      {
        label: "mine-5",
        candidate: true,
        pass: null,
        input: "[15]",
        got: "[25]",
      },
      {
        label: "bad-0",
        pass: false,
        input: "[30]",
        expected: "1",
        got: "2",
        error: "",
        output: "debug",
      },
      {
        label: "bad-1",
        pass: false,
        input: "[31]",
        expected: "3",
        got: "4",
        error: "boom",
      },
      {
        label: "bad-2",
        pass: false,
        input: "[32]",
        expected: "5",
        got: "6",
        error: "",
      },
      {
        label: "bad-3",
        pass: false,
        input: "[33]",
        expected: "7",
        got: "8",
        error: "",
      },
      {
        label: "bad-4",
        pass: false,
        input: "[34]",
        expected: "9",
        got: "10",
        error: "",
      },
      {
        label: "bad-5",
        pass: false,
        input: "[35]",
        expected: "11",
        got: "12",
        error: "",
      },
    ],
  };

  const payload = testPayload(summary);

  assert.deepEqual(Object.keys(payload).sort(), [
    "at",
    "candidateCases",
    "code",
    "diagnostic",
    "failures",
    "language",
    "passed",
    "runnerUnavailable",
    "setupError",
    "total",
  ]);
  assert.equal(
    payload.setupError,
    null,
    "empty setup error normalizes to null",
  );
  assert.equal(payload.diagnostic, null);
  assert.equal(
    payload.code,
    null,
    "a summary without the executed code sends none",
  );
  assert.equal(payload.runnerUnavailable, false);
  assert.equal(
    testPayload({ ...summary, code: "x = 1", runnerUnavailable: true }).code,
    "x = 1",
  );
  assert.equal(
    testPayload({ ...summary, runnerUnavailable: true }).runnerUnavailable,
    true,
  );
  assert.deepEqual(payload.failures, [
    { label: "bad-0", input: "[30]", expected: "1", got: "2", error: null },
    { label: "bad-1", input: "[31]", expected: "3", got: "4", error: "boom" },
    { label: "bad-2", input: "[32]", expected: "5", got: "6", error: null },
    { label: "bad-3", input: "[33]", expected: "7", got: "8", error: null },
  ]);
  assert.deepEqual(payload.candidateCases, [
    {
      label: "mine-0",
      input: "[10]",
      expected: null,
      got: "[20]",
      error: null,
    },
    {
      label: "mine-1",
      input: "[11]",
      expected: null,
      got: "[21]",
      error: null,
    },
    {
      label: "mine-2",
      input: "[12]",
      expected: null,
      got: "[22]",
      error: null,
    },
    {
      label: "mine-3",
      input: "[13]",
      expected: null,
      got: "[23]",
      error: null,
    },
    {
      label: "mine-4",
      input: "[14]",
      expected: null,
      got: "[24]",
      error: null,
    },
  ]);
});

test("data-channel payloads keep the keys the Rust agent decodes", () => {
  // src/agent.rs reads code/language off code_update, and type plus
  // remainingSeconds / reason / code / language off control.
  assert.deepEqual(codeUpdatePayload("x = 1", "python"), {
    code: "x = 1",
    language: "python",
  });
  assert.deepEqual(codeUpdatePayload("x = 1", "python", 1234), {
    code: "x = 1",
    language: "python",
    at: 1234,
  });
  assert.deepEqual(timeWarningPayload(300), {
    type: "time_warning",
    remainingSeconds: 300,
  });
  assert.deepEqual(endInterviewPayload("time_up", "done", "javascript"), {
    type: "end_interview",
    reason: "time_up",
    code: "done",
    language: "javascript",
  });
});

test("integrity events are canonical hashed chain payloads", async () => {
  const first = await integrityEventPayload({
    type: "SESSION_START",
    at: "2026-08-15T00:00:00.000Z",
    severity: "info",
    source: "media",
    durationMs: 0,
    detail: "ok",
  });
  const second = await integrityEventPayload(
    {
      type: "SCREEN_SHARE_STOPPED",
      at: "2026-08-15T00:00:05.000Z",
      severity: "high",
      source: "screen",
      durationMs: 5000,
      sourceEventIds: ["1", "2"],
    },
    first,
  );

  assert.equal(topics.integrity, "integrity");
  assert.equal(first.seq, 1);
  assert.equal(first.prevHash, "");
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  assert.equal(second.seq, 2);
  assert.equal(second.prevHash, first.hash);
  assert.deepEqual(first.sourceEventIds, []);
  assert.deepEqual(second.sourceEventIds, ["1", "2"]);
  assert.match(
    canonicalJson({ b: 2, a: 1 }),
    /^\{"a":1,"b":2\}$/,
    "hash input must be deterministic",
  );
});

test("a camera label is carried as detail without outgrowing the hashed bound", async () => {
  // The preflight names the camera because nothing in the media path can tell a
  // virtual camera from a real one. Device labels are long and full of
  // punctuation, and `detail` is hashed: a producer that emits more than
  // INTEGRITY_DETAIL_MAX builds a hash the agent cannot reproduce, which stops
  // the chain for the rest of the interview. That is not hypothetical, it is
  // why the bound is commented in web/lib.js.
  // Long enough to be cut, with an astral character across the cut. `.slice()`
  // counts UTF-16 units, so it would stop early and leave half a surrogate pair
  // behind; the agent counts code points and would hash the other string. That
  // divergence is the entire reason `integrityDetail` uses `Array.from`. A label
  // that fits under the bound exercises none of it.
  // Placed so the emoji's two UTF-16 units straddle index 80: "camera=" is 7,
  // the Greek is 70, "ab" is 2, so the pair occupies units 79 and 80. A
  // `.slice(0, 80)` keeps unit 79 and drops its partner. The letters are a
  // fixture chosen for byte and unit width, not for any language: each is one
  // UTF-16 unit and two bytes, and the emoji is the pair that can be split.
  const label = "αβγδε".repeat(14) + "ab\u{1F3A5}tail";
  const event = await integrityEventPayload({
    type: "MEDIA_PREFLIGHT_PASSED",
    source: "preflight",
    detail: `camera=${label}`,
  });
  assert.equal(Array.from(event.detail).length, INTEGRITY_DETAIL_MAX);
  // A well-formed pair is one element from `Array.from`; a lone surrogate is a
  // one-unit element in the surrogate range, which is what a UTF-16 cut leaves.
  assert.ok(
    !Array.from(event.detail).some(
      (c) =>
        c.length === 1 &&
        c.charCodeAt(0) >= 0xd800 &&
        c.charCodeAt(0) <= 0xdfff,
    ),
    "truncation split a surrogate pair",
  );
  assert.ok(event.detail.startsWith("camera=αβγδε"), event.detail);
});

test("a device label cannot reorder or hide the report it is printed in", async () => {
  // The label is whatever the candidate named their device, and it is rendered
  // into the interviewer's report where escapeHtml handles markup and nothing
  // handles a right-to-left override. `hidden_or_reordering` in
  // src/agent/integrity.rs refuses the identical set: a character kept here and
  // dropped there is a hash the agent cannot reproduce, which stops the chain.
  const hostile = "camera=\u202Egnitautis\u200B\u00AD\u2066\uFEFF end";
  const event = await integrityEventPayload({
    type: "MEDIA_PREFLIGHT_PASSED",
    detail: hostile,
  });
  assert.equal(event.detail, "camera=gnitautis end");

  // Localized labels survive. Stripping them would leave the evidence
  // unreadable for the people most likely to need it.
  const localized = await integrityEventPayload({
    type: "MEDIA_PREFLIGHT_PASSED",
    detail: "camera=FaceTime HD \u30AB\u30E1\u30E9",
  });
  assert.equal(localized.detail, "camera=FaceTime HD \u30AB\u30E1\u30E9");

  // The zero-width non-joiner is orthographic here, not decoration, which is
  // why the U+200B run is not a solid range on either side.
  const persian = "camera=\u0645\u06CC\u200C\u0631\u0648\u062F";
  const kept = await integrityEventPayload({
    type: "MEDIA_PREFLIGHT_PASSED",
    detail: persian,
  });
  assert.equal(kept.detail, persian);
});

test("every Unicode bidi control is stripped, not the ones we thought of", async () => {
  // Bidi_Control is a closed set of twelve. Listing ranges by hand is how
  // U+061C ARABIC LETTER MARK was missed, so assert the property rather than
  // the list: the next code point nobody thinks of fails here.
  const BIDI_CONTROL = [
    0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066,
    0x2067, 0x2068, 0x2069,
  ];
  for (const codePoint of BIDI_CONTROL) {
    const event = await integrityEventPayload({
      type: "MEDIA_PREFLIGHT_PASSED",
      detail: `a${String.fromCodePoint(codePoint)}b`,
    });
    assert.equal(
      event.detail,
      "ab",
      `U+${codePoint.toString(16).toUpperCase()} reached the report`,
    );
  }
});

test("a stored report cannot smuggle a reordering character past the render", () => {
  // `integrityDetail` runs in the producer and the agent refuses what it missed,
  // but src/web/interviews.rs stores a POSTed report body verbatim and
  // web/replay.js renders it back through `sanitizeReport`. That path crosses
  // neither filter, and `escapeHtml` does not touch bidi.
  const clean = sanitizeReport({
    problemId: "two-sum",
    summary: "looked\u202Efine",
    integrityEvents: [
      {
        type: "CAMERA_STOPPED",
        at: "00:01",
        severity: "high",
        source: "camera",
        detail: "camera=\u202Egnitautis\u200B",
      },
    ],
  });
  assert.equal(clean.integrityEvents[0].detail, "camera=gnitautis");
  assert.equal(clean.summary, "lookedfine");
});

test("only the agent may deliver a report, and only on the report topic", () => {
  const agentByKind = { kind: "AGENT" };
  const agentByPermission = { permissions: { agent: true } };
  const agentByIdentity = { identity: "interviewer-interview-abc" };
  const candidate = {
    kind: "STANDARD",
    identity: "candidate-abc",
    permissions: { agent: false },
  };

  for (const agent of [agentByKind, agentByPermission, agentByIdentity]) {
    assert.equal(acceptsReport(topics.report, agent), true);
  }
  // Every participant holds canPublishData, so a peer must not be able to
  // drive the report UI.
  assert.equal(
    acceptsReport(topics.report, candidate),
    false,
    "candidate cannot publish a report",
  );
  assert.equal(
    acceptsReport(topics.report, undefined),
    false,
    "unknown sender cannot publish a report",
  );
  assert.equal(acceptsReport(topics.code, agentByKind), false, "wrong topic");
});

test("the interviewer is whoever the page pinned, or else the first agent", () => {
  const candidate = { kind: "STANDARD", identity: "candidate-abc" };
  const jim = { kind: "AGENT", identity: "interviewer-abc" };
  const other = { kind: "AGENT", identity: "interviewer-xyz" };

  assert.equal(
    roomInterviewer([candidate, jim], ""),
    jim,
    "first sight, before an identity is pinned",
  );
  assert.equal(
    roomInterviewer([candidate, other, jim], "interviewer-abc"),
    jim,
  );
  assert.equal(
    roomInterviewer([candidate, other], "interviewer-abc"),
    undefined,
    "a different agent is not this interview's",
  );
  assert.equal(roomInterviewer([candidate], "interviewer-abc"), undefined);
  assert.equal(roomInterviewer([], ""), undefined, "no room lists nobody");
});

// interview.js cannot run under node, so these read it. What they pin is the
// question each asks, not the wording around it.
test("ending waits for a report only after startup and while the interviewer remains", () => {
  const end = functionBody(read("web/interview.js"), "endInterview");
  assertIncludesCompact(
    end,
    "const reportComing = !startupPending && Boolean(roomInterviewer(roomParticipants(), state.agentIdentity))",
  );
  assert.match(end, /nodes\.forceReport\.hidden = reportComing;/);
  assert.match(
    end,
    /if \(!reportComing\)\s+void Promise\.race\(\[\s*activeRun\.catch\(\(\) => \{\}\),[^\]]+OFFLINE_RUN_WAIT_MS\)\),\s*\]\)\.then\(\(\) => setTimeout\(showReport, /,
  );
  assert.doesNotMatch(
    end,
    /if \(!?state\.room\)/,
    "a room outlives the interviewer that left it",
  );
});

test("a report that cannot be shown puts the ways out back at once", () => {
  const page = read("web/interview.js");
  const recovery = functionBody(page, "reportRenderFailed");
  // The escape wait acts only in phase "ending", so a failure that leaves the
  // phase at "report" leaves the overlay up with no way out at all.
  for (const line of [
    'state.phase = "ending";',
    "stopEndingEscape();",
    "nodes.leaveRoom.hidden = false;",
    "state.reportUnreadable = true;",
  ]) {
    assert.ok(recovery.includes(line), line);
  }
  // Which of the two failures it is explaining, and whether the exit it offers
  // is the one that just failed.
  assertIncludesCompact(
    recovery,
    'providerUiState(offlineSummary ? "report_unreadable" : "report_undrawable")',
  );
  assert.match(recovery, /nodes\.forceReport\.hidden = !offlineSummary;/);
  assert.match(
    functionBody(page, "showReport"),
    /reportUnreadable: state\.reportUnreadable/,
  );

  const receive = functionBody(page, "receiveReport");
  assert.ok(
    receive.indexOf("rendered = true;") > receive.indexOf("renderReport();"),
    "marked only once the report is on screen",
  );
  // A report the candidate is already reading is never taken back: only the
  // save status throws past that point, and this recovery would replace the
  // report with an overlay saying it could not be shown.
  // The offline summary draws through the same `renderReport`, so it is an
  // exit only from a failure that happened before that ran. Offered after one
  // from inside it, the click reproduces the throw and the guard around the
  // second attempt can do no more than say so again.
  assert.match(
    receive,
    /reportRenderFailed\(error, \{ offlineSummary: !renderAttempted \}\)/,
  );
  const attempted = receive.indexOf("renderAttempted = true;");
  assert.notEqual(
    attempted,
    -1,
    "which failure it was is decided at the render",
  );
  assert.ok(
    attempted < receive.indexOf("renderReport();"),
    "and marked before it runs",
  );

  const caught = receive.slice(receive.indexOf("} catch (error) {"));
  assert.match(caught, /if \(rendered\) \{/);
  const returns = caught.indexOf("return;");
  assert.notEqual(returns, -1, "an already drawn report ends the catch early");
  assert.ok(
    returns < caught.indexOf("reportRenderFailed("),
    "and ends it before the recovery runs",
  );
});

test("a report that fails to draw still ends the session it belonged to", () => {
  const page = read("web/interview.js");
  const caught = functionBody(page, "receiveReport").slice(
    functionBody(page, "receiveReport").indexOf("} catch (error) {"),
  );
  // Only the success path released these, so a throw ahead of the render left
  // the microphone, the camera and the integrity heartbeat running behind an
  // overlay saying the report could not be shown.
  for (const line of [
    "stopAvatar();",
    "stopLocalMedia();",
    "detachRoom({ after: flushed });",
  ]) {
    assert.ok(caught.includes(line), line);
  }
  // The interviewer's own ending is recorded behind the parse that threw, so
  // the replay would stop mid-interview, and the button the forced phase puts
  // beyond `endInterview` would stay enabled and inert.
  assert.match(caught, /if \(!endRecorded && state\.phase === "live"\)/);
  assertIncludesCompact(caught, 'recordReplay("lifecycle", { state: "ended"');
  assert.match(caught, /nodes\.end\.disabled = true;/);
});

test("the offline summary is not offered as the exit from its own failure", () => {
  const show = functionBody(read("web/interview.js"), "showReport");
  // `renderReport` unhides the report frame before the part most likely to
  // throw, so an unguarded second failure lands the candidate on a half drawn
  // report with no overlay and nothing to press.
  const guarded = show.indexOf("try {");
  assert.notEqual(guarded, -1, "the offline render is guarded too");
  assert.ok(
    guarded < show.indexOf("renderReport();"),
    "and guarded before it runs, not after",
  );
  assert.match(
    show,
    /reportRenderFailed\(error, \{ offlineSummary: false \}\)/,
  );
});

test("an interviewer that leaves mid-wait ends the wait it left behind", () => {
  const update = functionBody(read("web/interview.js"), "updateAgentState");
  // `endInterview` asks once whether a report is coming. The agent leaves the
  // room right after publishing one, and issue 77 is the case where it leaves
  // without publishing at all.
  const waiting = update.indexOf('state.phase === "ending"');
  assert.notEqual(
    waiting,
    -1,
    "a candidate already waiting is the case this closes",
  );
  const closing = update.slice(waiting);
  for (const line of [
    "stopEndingEscape();",
    "nodes.leaveRoom.hidden = false;",
    "nodes.forceReport.hidden = false;",
  ]) {
    assert.ok(closing.includes(line), line);
  }
  // Not at once, though: the agent publishes and then leaves, so the moment it
  // goes is the moment its report may be one packet away, and the offline
  // summary offered inside that window replaces a real evaluation with an
  // unscored one and disconnects the room that was about to deliver it.
  const armed = closing.indexOf("setTimeout(");
  assert.notEqual(armed, -1, "the exits wait out a report already in flight");
  assert.ok(
    closing.includes("REPORT_DELIVERY_GRACE_MS"),
    "and wait exactly that long",
  );
  assert.ok(
    armed < closing.indexOf("nodes.forceReport.hidden = false;"),
    "the offline exit is inside the wait",
  );
  // What lands in the grace has already spoken for itself.
  assert.match(
    closing,
    /state\.phase !== "ending" \|\| state\.reportUnreadable/,
  );
});

test("a report that arrives takes back the overlay's promises of one", () => {
  const page = read("web/interview.js");
  // Both timers speak for a report still on its way and both act on phase
  // "ending", which the recovery above restores: left armed, they overwrite
  // what went wrong with "preparing your report" and then with an offer to
  // retry a provider that did its part.
  assertIncludesCompact(
    functionBody(page, "endInterview"),
    "endingEscape = [setTimeout(",
  );
  const receive = functionBody(page, "receiveReport");
  assert.ok(
    receive.includes("stopEndingEscape();") &&
      receive.indexOf("stopEndingEscape();") < receive.indexOf("try {"),
    "the wait ends when the packet lands, before anything can throw",
  );
});

test("escapeHtml neutralizes every markup character", () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="a">&'`),
    "&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;",
  );
});

test("saved reports preserve only an explicit disabled-execution choice", () => {
  for (const incomplete of [false, true]) {
    const raw = { incomplete, codeExecution: false };
    const saved = JSON.parse(JSON.stringify(sanitizeReport(raw)));
    assert.equal(sanitizeReport(saved).codeExecution, false);
    for (const choice of [undefined, true, null, 0, "false"]) {
      assert.equal(
        Object.hasOwn(
          sanitizeReport({ incomplete, codeExecution: choice }),
          "codeExecution",
        ),
        false,
      );
    }
  }
});

test("sanitizeReport clamps scores and strips markup from a hostile report", () => {
  const report = sanitizeReport({
    codingScore: "<img src=x onerror=alert(1)>",
    communicationScore: 5000,
    decision: "MAYBE",
    summary: { toString: () => "not a string" },
    codingFeedback: {
      strengths: ["a", "b", "c", "d", "e"],
      improvements: "nope",
    },
    communicationFeedback: null,
    integrityEvents: [
      {
        type: "<script>",
        at: "2026-08-15T00:00:00.000Z",
        severity: "high",
        source: "screen",
        durationMs: 5,
        seq: 1,
        prevHash: "",
        hash: "a".repeat(64),
        detail: "<b>stopped</b>",
        sourceEventIds: ["1", "<2>"],
      },
    ],
    hintsUsed: -3,
  });

  assert.equal(
    report.codingScore,
    0,
    "non-numeric score collapses to 0, never markup",
  );
  assert.equal(report.communicationScore, 100);
  assert.equal(report.decision, "NO_HIRE");
  assert.equal(report.summary, "");
  assert.deepEqual(report.codingFeedback.strengths, ["a", "b", "c", "d"]);
  assert.deepEqual(report.codingFeedback.improvements, []);
  assert.deepEqual(report.communicationFeedback, {
    strengths: [],
    improvements: [],
  });
  assert.equal(report.integrityEvents[0].type, "<script>");
  assert.equal(report.integrityEvents[0].detail, "<b>stopped</b>");
  assert.deepEqual(report.integrityEvents[0].sourceEventIds, ["1"]);
  assert.equal(report.hintsUsed, 0);
  assert.equal(
    sanitizeReport({ hintsUsed: JSON.parse("1e999") }).hintsUsed,
    0,
    "non-finite counts collapse to 0, like scores",
  );
  assert.equal(
    sanitizeReport({ hintsUsed: 500 }).hintsUsed,
    99,
    "absurd counts are clamped",
  );

  // A closed set. The page turns this into a replay row and stores it, so a
  // value from an agent that ends sessions some way this build does not know
  // about reads as "cannot say" rather than as a decision nobody made.
  assert.equal(sanitizeReport({ endReason: "time_up" }).endReason, "time_up");
  assert.equal(
    sanitizeReport({ endReason: "interview_complete" }).endReason,
    "interview_complete",
  );
  // The agent giving up on a silent provider still reports, and says why.
  assert.equal(
    sanitizeReport({ endReason: "interviewer_unavailable" }).endReason,
    "interviewer_unavailable",
  );
  // Integrity detection ends the interview with its own reason, which the
  // replay shows as that and not as the countdown's.
  assert.equal(
    sanitizeReport({ endReason: "face_missing_severe" }).endReason,
    "face_missing_severe",
  );
  assert.equal(
    sanitizeReport({ endReason: "abandoned_by_llm" }).endReason,
    null,
  );
  assert.equal(
    sanitizeReport({}).endReason,
    null,
    "a report from before the field carries none",
  );
});

// `/api/reports` answers an oversized body with a 413 the UI has nothing to do
// with, so the largest entry the page can save has to fit the ceiling, read
// here from where the server sets it. The entry below is that largest one:
// every list at its cap, every string at its cap, and every character the most
// expensive one that survives sanitizing. Control characters would be six bytes
// each once JSON escapes them, but `boundedText` turns them into spaces; a lone
// surrogate would be six too, but the server parses the body before storing it
// and refuses one whatever the size. The dearest survivor is an astral
// character at four UTF-8 bytes per code point, the unit the bounds count.
// Unclear lines are bounded in UTF-8 bytes instead, so a quote, one byte that
// JSON escapes to two, is theirs. Evidence rows carry unknown fields up to 512
// bytes of their own JSON.
function largestEntry() {
  const text = (length, first = 0) =>
    String.fromCodePoint(0x1f600 + first) + "\u{1F3A5}".repeat(length - 1);
  // Past every bound sanitizeReport sets, so the bounds are its own and
  // raising one raises the size measured here.
  const LONG = 4096;
  const long = text(LONG);
  const list = (length, item) =>
    Array.from({ length }, (_, index) => item(index));
  // One improvement text shown eight times: each copy after the first leads
  // with one more soft hyphen, which the page strips, so it is a separate
  // improvement with the same text, and its plan row has to name it by
  // position. Seven rows carry a weaknessIndex, where four texts shown twice
  // give four. A phase tags a text once, so for the assessment to keep all
  // eight tags each row sits in a phase of its own: the eight longest phase
  // names in one-tag lists cost 32 bytes against two phases four times, and
  // the three more indexes add 54. Two texts across four phases come to the
  // same size. At the bound exactly, as the plan rows and the assessment have
  // to name it verbatim.
  const shown = text(IMPROVEMENT_PLAN_TEXT_MAX);
  const copies = list(8, (index) => "\u00AD".repeat(index) + shown);
  const distinctPhases = [...new Set(frameworkPhases)];
  // A copy, as the assessment below lists the phases in their own order.
  const phases = [...distinctPhases]
    .sort((left, right) => right.length - left.length)
    .slice(0, 8);
  const evidencePhase = phases[0].toLowerCase();
  const report = sanitizeReport({
    interviewContract: { ...ACTIVE_CONTRACT },
    mode: "practice",
    interviewLoop: "coding_only",
    interviewMode: "whiteboard",
    codeExecution: false,
    rounds: [
      { kind: "coding", budgetMin: 90, status: "incomplete" },
      { kind: "behavioral", budgetMin: 0, status: "not_configured" },
    ],
    endReason: "interviewer_unavailable",
    codingScore: 100,
    communicationScore: 100,
    decision: "NO_HIRE",
    summary: long,
    codingFeedback: {
      strengths: list(4, () => long),
      improvements: copies.slice(0, 4),
    },
    communicationFeedback: {
      strengths: list(4, () => long),
      improvements: copies.slice(4),
    },
    improvementPlan: list(8, (index) => ({
      phase: phases[index],
      weakness: shown,
      weaknessIndex: index,
      impact: "medium",
      frequency: 99,
      drill: long,
      durationMin: 30,
      successCriterion: long,
      selfReview: list(4, () => long),
    })),
    frameworkAssessment: {
      rubricVersion: ACTIVE_CONTRACT.rubricVersion,
      phases: distinctPhases.map((phase) => ({
        phase,
        score: 100,
        weaknessTags: phases.includes(phase) ? [shown] : [],
      })),
    },
    frameworkEvidence: list(64, () => ({
      atMs: 31_536_000_000,
      phase: evidencePhase,
      source: "candidate_speech",
      kind: "observed",
      confidence: 100,
      summary: long,
      frameworkVersion: Number.MAX_VALUE,
      unknown: "u".repeat(512 - '{"unknown":""}'.length),
    })),
    integrityEvents: list(MAX_INTEGRITY_ROWS, () => ({
      type: long,
      at: long,
      severity: "critical",
      source: long,
      durationMs: 86_400_000,
      seq: Number.MAX_SAFE_INTEGER,
      prevHash: long,
      hash: long,
      detail: long,
      sourceEventIds: list(4, () => "9".repeat(LONG)),
    })),
    integrityChainSeq: Number.MAX_SAFE_INTEGER,
    integrityDropped: Number.MAX_SAFE_INTEGER,
    hintsUsed: 99,
    debrief: {
      scenarioContract: long,
      approach: long,
      pitfalls: long,
      hints: list(3, () => ({ text: long, given: false })),
      followUps: list(3, () => ({
        text: long,
        raised: true,
        assessment: long,
      })),
    },
    topics: list(8, () => long),
    practiceLevel: "manager",
    interviewerVoice: long,
    interviewerAccent: long,
  });
  // What `saveHistory` in web/interview.js posts, without the code the
  // account copy never carries. The problem fields come from the bank, whose
  // longest is far shorter than these.
  const entry = {
    id: "i".repeat(64),
    reportRevision: Number.MAX_SAFE_INTEGER,
    date: "2026-12-06T00:00:00.000Z",
    interviewId: "v".repeat(64),
    problemId: "p".repeat(128),
    problemTitle: "t".repeat(128),
    difficulty: "d".repeat(128),
    language: "javascript",
    durationMin: 90,
    interviewLoop: "coding_only",
    interviewMode: "whiteboard",
    report,
    unclearLines: unclearLinesOf(
      list(MAX_UNCLEAR_LINES, () => '"'.repeat(600)),
    ),
  };
  return { report, entry };
}

test("the largest report entry the page can save fits the server's ceiling", () => {
  const ceiling = read("src/accounts/reports.rs").match(
    /pub const MAX_REPORT_BYTES: usize = (\d+) \* 1024;/,
  );
  assert.ok(ceiling, "MAX_REPORT_BYTES in src/accounts/reports.rs");
  const maxReportBytes = Number(ceiling[1]) * 1024;
  const { report, entry } = largestEntry();

  // Every bound reached, so the size below is the largest one and not merely
  // a large one.
  assert.equal(report.frameworkEvidence.length, 64);
  assert.equal(Object.keys(report.frameworkEvidence[0]).length, 8);
  assert.equal(report.integrityEvents.length, MAX_INTEGRITY_ROWS);
  assert.equal(report.improvementPlan.length, 8);
  assert.equal(
    report.improvementPlan.filter((row) => "weaknessIndex" in row).length,
    7,
  );
  assert.equal(
    report.frameworkAssessment.phases.flatMap((row) => row.weaknessTags).length,
    8,
  );
  assert.equal(report.debrief.followUps.length, 3);
  assert.equal(report.topics.length, 8);
  assert.equal(entry.unclearLines.join("").length, 6000);
  const size = new TextEncoder().encode(JSON.stringify(entry)).length;
  assert.ok(
    size <= maxReportBytes,
    `${size} bytes is over MAX_REPORT_BYTES (${maxReportBytes})`,
  );
});

// The size above is measured on an entry built by hand, so it holds only while
// the account save posts that entry as it is. A save that fitted a large body
// by shortening its prose or dropping marks (the account copy once did, at 64
// KiB) would still pass the measure, and the copy the account keeps would no
// longer be the report the candidate was shown. Driving the real save keeps
// the two together.
test("the account save posts the largest entry the local copy keeps", async () => {
  const { entry } = largestEntry();
  const bytes = new TextEncoder().encode(JSON.stringify(entry)).length;
  assert.ok(bytes > 64 * 1024, `${bytes} bytes is not past 64 KiB`);
  assert.equal(entry.unclearLines.length, MAX_UNCLEAR_LINES);

  const storage = memoryStorage();
  const posts = [];
  const result = await saveReportHistory(
    { ...entry, code: "fn main() {}" },
    {
      storage,
      fetcher: async (url, options) => {
        if (url === "/api/session") return response({ signedIn: true });
        posts.push({ url, method: options.method, body: options.body });
        return response({ id: entry.id });
      },
    },
  );

  assert.deepEqual(result, { local: "saved", account: "saved" });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "/api/reports");
  assert.equal(posts[0].method, "POST");
  const posted = JSON.parse(posts[0].body);
  const [local] = JSON.parse(storage.getItem(historyKey));
  // The code stays on this device; everything else is the same entry.
  const { code, ...shared } = local;
  assert.equal(code, "fn main() {}");
  assert.equal("code" in posted, false);
  assert.deepEqual(posted.report, shared.report);
  assert.deepEqual(posted.unclearLines, shared.unclearLines);
  assert.deepEqual(posted, shared);
  assert.deepEqual(posted, JSON.parse(JSON.stringify(entry)));
});

// A report with nothing in it is stored in localStorage and POSTed to
// /api/reports verbatim, so it comes back through sanitizeReport. Falling
// through to the scored branch would read the missing numbers as 0 and coerce
// the missing decision to NO_HIRE, re-fabricating the rejection one layer later
// than the bug that was just fixed.
test("sanitizeReport keeps an unevaluated session unevaluated", () => {
  const diagnostic = "x".repeat(600);
  const report = sanitizeReport({
    incomplete: true,
    summary: `The interviewer disconnected: ${diagnostic}. This session produced no evaluation.`,
    hintsUsed: 0,
  });

  assert.equal(report.incomplete, true);
  assert.equal(
    report.decision,
    undefined,
    "no verdict may be invented on the way out of storage",
  );
  assert.equal(report.codingScore, undefined);
  assert.equal(report.communicationScore, undefined);
  assert.ok(
    report.summary.includes(diagnostic),
    "the agent's bounded diagnostic survives browser sanitizing",
  );
  assert.match(report.summary, /produced no evaluation/);

  // And a scored report is untouched by the new branch.
  const scored = sanitizeReport({
    codingScore: 82,
    communicationScore: 74,
    decision: "HIRE",
    hintsUsed: 1,
  });
  assert.equal(scored.incomplete, undefined);
  assert.equal(scored.decision, "HIRE");
});

test("sanitizeReport preserves an unassessed communication score", () => {
  const report = sanitizeReport({
    interviewContract: ACTIVE_CONTRACT,
    codingScore: 85,
    communicationScore: null,
    decision: "NO_HIRE",
    communicationFeedback: {
      strengths: [],
      improvements: [],
    },
  });

  assert.equal(report.codingScore, 85);
  assert.equal(report.communicationScore, null);
  assert.deepEqual(report.communicationFeedback.strengths, []);
  assert.deepEqual(report.communicationFeedback.improvements, []);
});

test("sanitizeReport preserves a well-formed agent report", () => {
  const report = sanitizeReport({
    // Every report the agent writes names its loop, so a well-formed one has
    // it here. Absence means a report written before loops existed, and that
    // is the one case sanitizeReport must not invent a value for.
    interviewLoop: "coding_behavioral",
    endReason: "interview_complete",
    codingScore: 82,
    communicationScore: 74,
    decision: "HIRE",
    summary: "You solved it.",
    codingFeedback: { strengths: ["clear"], improvements: ["edge cases"] },
    communicationFeedback: {
      strengths: ["narrated"],
      improvements: ["slow down"],
    },
    integrityEvents: [
      {
        type: "SESSION_START",
        at: "now",
        severity: "info",
        source: "media",
        durationMs: 0,
        seq: 1,
        prevHash: "",
        hash: "a".repeat(64),
        detail: null,
        sourceEventIds: [],
      },
    ],
    integrityChainSeq: 412,
    integrityDropped: 380,
    hintsUsed: 2,
  });

  assert.deepEqual(report, {
    mode: undefined,
    interviewLoop: "coding_behavioral",
    // Absent on this one, which is a report from before whiteboard mode: the
    // surface is kept only where the report recorded it, exactly as the loop
    // and the legacy mode above are.
    interviewMode: undefined,
    endReason: "interview_complete",
    rounds: [],
    codingScore: 82,
    communicationScore: 74,
    decision: "HIRE",
    summary: "You solved it.",
    codingFeedback: { strengths: ["clear"], improvements: ["edge cases"] },
    communicationFeedback: {
      strengths: ["narrated"],
      improvements: ["slow down"],
    },
    integrityEvents: [
      {
        type: "SESSION_START",
        at: "now",
        severity: "info",
        source: "media",
        durationMs: 0,
        seq: 1,
        prevHash: "",
        hash: "a".repeat(64),
        detail: null,
        sourceEventIds: [],
      },
    ],
    // The event list is one row and the chain reached 412, which is the whole
    // point of carrying these: the list is a subsequence and says so.
    integrityChainSeq: 412,
    integrityDropped: 380,
    hintsUsed: 2,
    debrief: undefined,
    topics: undefined,
    practiceLevel: undefined,
    interviewerVoice: undefined,
    interviewerAccent: undefined,
    improvementPlan: [],
    frameworkAssessment: null,
    frameworkEvidence: [],
  });
});

test("a report says which surface it was held on, and only when it recorded one", () => {
  const scored = (extra) =>
    sanitizeReport({
      codingScore: 70,
      communicationScore: 70,
      decision: "NO_HIRE",
      summary: "",
      ...extra,
    });
  assert.equal(
    scored({ interviewMode: "whiteboard" }).interviewMode,
    "whiteboard",
  );
  assert.equal(scored({ interviewMode: "coding" }).interviewMode, "coding");
  // A closed enum, like the loop: anything else is the editor interview rather
  // than an error, so a hostile value cannot reach the header as itself.
  assert.equal(scored({ interviewMode: "<script>" }).interviewMode, "coding");
  assert.equal(scored({}).interviewMode, undefined);
  // And an unscorable report keeps it too: which surface it was is not a score.
  assert.equal(
    sanitizeReport({ incomplete: true, interviewMode: "whiteboard" })
      .interviewMode,
    "whiteboard",
  );

  assert.equal(surfaceLabel("whiteboard"), "Whiteboard");
  assert.equal(surfaceLabel("coding"), "Editor");
  assert.equal(surfaceLabel(undefined), "Editor");
});

test("a scored summary reaches the candidate whole", () => {
  // The grader is validated at 1200 characters and writes 400 to 450, and this
  // was cut at the generic 300-character field bound, which reads as a sentence
  // the grader stopped writing. The failed-report note is the same bound on the
  // other branch, asserted where that branch is tested.
  const prose = "You explained the invariant clearly. ".repeat(12).trim();
  assert.equal(
    sanitizeReport({
      codingScore: 82,
      communicationScore: 74,
      decision: "HIRE",
      summary: prose,
    }).summary,
    prose,
  );
});

test("report contract migration preserves legacy and rejects unknown provenance", () => {
  const legacy = sanitizeReport({ incomplete: true, summary: "old report" });
  assert.equal("interviewContract" in legacy, false);
  assert.equal(legacy.summary, "old report");

  // Saved history is sanitized on the way in and read raw on the way out, so a
  // legacy report has to stay legacy across that round trip rather than come
  // back carrying a null claim that reads as malformed.
  const legacyScored = sanitizeReport({ codingScore: 70, decision: "HIRE" });
  assert.equal("interviewContract" in legacyScored, false);
  assert.equal(reportContractStatus(legacyScored), "legacy");
  const reread = sanitizeReport(JSON.parse(JSON.stringify(legacyScored)));
  assert.equal(reread.incomplete, undefined);
  assert.equal(reread.decision, "HIRE");
  assert.equal(reportContractStatus(reread), "legacy");

  // A claim that was there and malformed stays a claim, so it stays rejected.
  const rejected = sanitizeReport({ decision: "HIRE", interviewContract: [] });
  assert.equal(rejected.interviewContract, null);
  assert.equal(reportContractStatus(rejected), "unsupported");

  const active = ACTIVE_CONTRACT;
  assert.deepEqual(
    sanitizeReport({ incomplete: true, interviewContract: active })
      .interviewContract,
    active,
  );
  const activeScored = sanitizeReport({
    codingScore: 71,
    communicationScore: 61,
    decision: "NO_HIRE",
    interviewContract: active,
  });
  assert.equal(activeScored.codingScore, 71);
  assert.equal(activeScored.communicationScore, 61);

  // Bundle 5 shares the rubric and the schema, so its scores survive the bump
  // and the report still names the bundle that produced it.
  const previous = {
    ...active,
    bundleVersion: 5,
    livePromptVersion: 1,
    reportPromptVersion: 4,
    reportSchemaVersion: 1,
  };
  const kept = sanitizeReport({
    codingScore: 70,
    communicationScore: 60,
    decision: "NO_HIRE",
    interviewContract: previous,
  });
  assert.deepEqual(kept.interviewContract, previous);
  assert.equal(kept.codingScore, 70);
  assert.doesNotMatch(
    kept.summary,
    /unsupported or malformed interview contract/,
  );

  for (const interviewContract of [
    {
      ...active,
      bundleVersion: 3,
      livePromptVersion: 1,
      reportPromptVersion: 3,
    },
    { ...previous, rubricVersion: 2 },
    { ...active, reportSchemaVersion: active.reportSchemaVersion + 1 },
    { ...active, rubricVersion: "1" },
    { ...active, extra: 1 },
    null,
  ]) {
    const report = sanitizeReport({
      codingScore: 99,
      decision: "HIRE",
      interviewContract,
    });
    assert.equal(report.incomplete, true);
    assert.match(report.summary, /unsupported or malformed interview contract/);
    assert.equal("codingScore" in report, false);
  }
});

test("sanitizeReport keeps the stamped fields on a normal report", () => {
  const report = sanitizeReport({
    codingScore: 82,
    communicationScore: 74,
    decision: "HIRE",
    debrief: {
      scenarioContract: "Return one matching pair.",
      approach: "Scan once with a map in O(n) time.",
      pitfalls: "Do not reuse one position.",
      hints: [
        { text: "What would you remember?", given: true, reason: "toString" },
        { text: "Try it.", given: false, reason: "held" },
        { text: "Say it.", given: false, reason: "key_step" },
      ],
      followUps: ["How would the design change with many queries?"],
    },
    topics: ["Array", "Hash Table"],
    practiceLevel: "staff",
  });
  assert.deepEqual(report.debrief.hints, [
    { text: "What would you remember?", given: true },
    { text: "Try it.", given: false, reason: "held" },
    { text: "Say it.", given: false, reason: "key_step" },
  ]);
  assert.deepEqual(report.topics, ["Array", "Hash Table"]);
  assert.equal(report.practiceLevel, "staff");
  for (const reason of [["held"], { toString: null }]) {
    const hints = [{ text: "Odd.", given: false, reason }];
    const odd = sanitizeReport({ incomplete: true, debrief: { hints } });
    assert.equal("reason" in odd.debrief.hints[0], false);
  }
});

test("sanitizeReport reads judged follow-ups and the bare text schema 2 stored", () => {
  const report = sanitizeReport({
    incomplete: true,
    debrief: {
      followUps: [
        { text: "Raised one", raised: true, assessment: "Covered it." },
        { text: "Missed one", raised: false, assessment: "Should be dropped" },
      ],
    },
  });
  assert.deepEqual(report.debrief.followUps, [
    { text: "Raised one", raised: true, assessment: "Covered it." },
    { text: "Missed one", raised: false, assessment: null },
  ]);

  // Bundle 31 was the last to store bare text; its report keeps its scores.
  const schema2 = sanitizeReport({
    codingScore: 70,
    communicationScore: 60,
    decision: "NO_HIRE",
    interviewContract: {
      bundleVersion: 31,
      livePromptVersion: 23,
      reportPromptVersion: 18,
      rubricVersion: 1,
      reportSchemaVersion: 2,
    },
    debrief: { followUps: ["Schema 2 text"] },
  });
  assert.equal(schema2.codingScore, 70);
  assert.deepEqual(schema2.debrief.followUps, [
    { text: "Schema 2 text", raised: null, assessment: null },
  ]);
});

test("sanitizeReport keeps the stamped fields on an incomplete report", () => {
  const report = sanitizeReport({
    incomplete: true,
    debrief: {
      scenarioContract: "Return one matching pair.",
      hints: [],
      followUps: [],
    },
    topics: ["Array"],
    practiceLevel: null,
  });
  assert.equal(report.incomplete, true);
  assert.equal(report.debrief.scenarioContract, "Return one matching pair.");
  assert.deepEqual(report.topics, ["Array"]);
  assert.equal(report.practiceLevel, null);
});

test("a schema 1 report keeps its scores", () => {
  const report = sanitizeReport({
    codingScore: 70,
    communicationScore: 60,
    decision: "NO_HIRE",
    interviewContract: {
      bundleVersion: 5,
      livePromptVersion: 1,
      reportPromptVersion: 4,
      rubricVersion: 1,
      reportSchemaVersion: 1,
    },
  });
  assert.equal(report.codingScore, 70);
  assert.equal(report.communicationScore, 60);
});

test("a prompt-only bump is still scored", () => {
  const previousPrompts = {
    ...ACTIVE_CONTRACT,
    livePromptVersion: ACTIVE_CONTRACT.livePromptVersion - 1,
    reportPromptVersion: ACTIVE_CONTRACT.reportPromptVersion - 1,
  };
  const report = sanitizeReport({
    codingScore: 70,
    interviewContract: previousPrompts,
  });
  assert.equal(report.codingScore, 70);
});

test("a rubric bump is not scored under the old rubric", () => {
  const report = sanitizeReport({
    codingScore: 70,
    interviewContract: {
      ...ACTIVE_CONTRACT,
      rubricVersion: ACTIVE_CONTRACT.rubricVersion + 1,
    },
  });
  assert.equal(report.incomplete, true);
});

test("a future bundle is not scored", () => {
  const report = sanitizeReport({
    codingScore: 70,
    interviewContract: {
      ...ACTIVE_CONTRACT,
      bundleVersion: ACTIVE_CONTRACT.bundleVersion + 1,
    },
  });
  assert.equal(report.incomplete, true);
});

test("a bundle below the floor is not scored", () => {
  const report = sanitizeReport({
    codingScore: 70,
    interviewContract: { ...ACTIVE_CONTRACT, bundleVersion: 3 },
  });
  assert.equal(report.incomplete, true);
});

test("round summaries require plan-consistent kinds budgets and statuses", () => {
  const coding = sanitizeReport({
    interviewLoop: "coding_only",
    rounds: [
      { kind: "coding", budgetMin: 45, status: "complete" },
      { kind: "behavioral", budgetMin: 0, status: "not_configured" },
    ],
  });
  assert.equal(coding.interviewLoop, "coding_only");
  assert.equal(coding.rounds[0].status, "complete");
  const combined = sanitizeReport({
    rounds: [
      { kind: "coding", budgetMin: 37, status: "incomplete" },
      { kind: "behavioral", budgetMin: 8, status: "skipped" },
    ],
  });
  assert.equal(combined.rounds[1].status, "skipped");
  for (const rounds of [
    [
      { kind: "behavioral", budgetMin: 8, status: "started" },
      { kind: "coding", budgetMin: 37, status: "complete" },
    ],
    [
      { kind: "coding", budgetMin: 37, status: "started" },
      { kind: "behavioral", budgetMin: 8, status: "complete" },
    ],
    [
      { kind: "coding", budgetMin: 37, status: "complete" },
      { kind: "behavioral", budgetMin: 7, status: "complete" },
    ],
  ])
    assert.deepEqual(sanitizeReport({ rounds }).rounds, []);
});

test("framework assessment requires ten unique scores or explicit gaps", () => {
  const phases = [
    "Repeat",
    "Example",
    "Algorithm",
    "Coding",
    "Test",
    "Optimizations",
    "Situation",
    "Task",
    "Action",
    "Result",
  ];
  const base = {
    codingFeedback: { improvements: ["Explain complexity"] },
    communicationFeedback: { improvements: [] },
    improvementPlan: [
      {
        phase: "Algorithm",
        weakness: "Explain complexity",
        impact: "high",
        frequency: 1,
        drill: "Narrate",
        durationMin: 5,
        successCriterion: "Justify bounds",
        selfReview: ["time"],
      },
    ],
    frameworkAssessment: {
      rubricVersion: 1,
      phases: phases.map((phase) => ({
        phase,
        score: phase === "Algorithm" ? 72 : null,
        weaknessTags:
          phase === "Algorithm" ? ["Explain complexity", "invented"] : [],
      })),
    },
  };
  const assessment = sanitizeReport(base).frameworkAssessment;
  assert.equal(assessment.phases[2].score, 72);
  assert.deepEqual(assessment.phases[2].weaknessTags, ["Explain complexity"]);
  assert.ok(assessment.phases.slice(6).every((row) => row.score === null));

  const duplicate = structuredClone(base);
  duplicate.frameworkAssessment.phases[9].phase = "Action";
  assert.equal(sanitizeReport(duplicate).frameworkAssessment, null);
  const hostile = structuredClone(base);
  hostile.frameworkAssessment.phases[2].score = "72";
  assert.equal(sanitizeReport(hostile).frameworkAssessment, null);
});

test("framework evidence preserves valid kinds and drops hostile or contradictory rows", () => {
  const report = sanitizeReport({
    frameworkEvidence: [
      {
        atMs: 9000,
        phase: "algorithm",
        source: "candidate_speech",
        kind: "observed",
        confidence: 90,
        summary: "Explained invariant",
        frameworkVersion: 1,
        future: "ignored",
      },
      {
        atMs: 4000,
        phase: "test",
        source: "test_event",
        kind: "inferred",
        confidence: 70,
        summary: "Predicted a boundary",
        frameworkVersion: 1,
      },
      {
        atMs: 12000,
        phase: "result",
        source: "session_timing",
        kind: "skipped",
        confidence: 100,
        summary: "Cutoff prevented assessment",
        frameworkVersion: 1,
      },
      {
        atMs: 1,
        phase: "<script>",
        source: "candidate_speech",
        kind: "observed",
        confidence: 100,
        summary: "bad",
        frameworkVersion: 1,
      },
      {
        atMs: 2,
        phase: "action",
        source: "session_timing",
        kind: "observed",
        confidence: 100,
        summary: "contradiction",
        frameworkVersion: 1,
      },
    ],
  });
  assert.deepEqual(
    report.frameworkEvidence.map((item) => item.kind),
    ["inferred", "observed", "skipped"],
  );
  assert.equal(
    report.frameworkEvidence[1].future,
    "ignored",
    "unknown fields round-trip but are never rendered",
  );

  const protoField = sanitizeReport(
    JSON.parse(`{"frameworkEvidence":[{
    "atMs":1000,"phase":"algorithm","source":"candidate_speech","kind":"observed",
    "confidence":90,"summary":"Explained invariant","frameworkVersion":1,
    "__proto__":"newer report field"
  }]}`),
  ).frameworkEvidence[0];
  assert.equal(Object.hasOwn(protoField, "__proto__"), true);
  assert.equal(protoField.__proto__, "newer report field");

  // Round-tripping them is for a newer client's fields, not for a payload.
  // The account sync refuses an oversized report outright rather than
  // trimming it, so one unbounded field here costs the whole account copy.
  const huge = sanitizeReport({
    frameworkEvidence: [
      {
        atMs: 1000,
        phase: "algorithm",
        source: "candidate_speech",
        kind: "observed",
        confidence: 90,
        summary: "Explained invariant",
        frameworkVersion: 1,
        future: "x".repeat(4096),
      },
    ],
  });
  assert.equal(
    huge.frameworkEvidence.length,
    1,
    "the row itself is still kept",
  );
  assert.equal(
    huge.frameworkEvidence[0].future,
    undefined,
    "the payload is not",
  );
  assert.equal(huge.frameworkEvidence[0].summary, "Explained invariant");
  assert.deepEqual(sanitizeReport({}).frameworkEvidence, []);
});

test("invalid framework rows cannot crowd valid evidence out of the cap", () => {
  const hostile = Array.from({ length: 64 }, () => ({ phase: "hostile" }));
  const valid = {
    atMs: 1,
    phase: "repeat",
    source: "candidate_speech",
    kind: "observed",
    confidence: 80,
    summary: "Restated the problem",
    frameworkVersion: 1,
  };
  assert.deepEqual(
    sanitizeReport({ frameworkEvidence: [...hostile, valid] })
      .frameworkEvidence,
    [valid],
  );
});

test("improvement plan drops unrelated and hostile items and ranks valid drills", () => {
  const report = sanitizeReport({
    codingFeedback: { improvements: ["Explain complexity", "Test boundaries"] },
    communicationFeedback: { improvements: ["Name your action"] },
    improvementPlan: [
      {
        phase: "Test",
        weakness: "Test boundaries",
        impact: "low",
        frequency: 2,
        drill: "Build a test table",
        durationMin: 99,
        successCriterion: "Cover four classes",
        selfReview: ["boundary"],
      },
      {
        phase: "Algorithm",
        weakness: "Explain complexity",
        impact: "high",
        frequency: 3,
        drill: "Narrate complexity",
        durationMin: 10,
        successCriterion: "Justify both bounds",
        selfReview: ["time", "space"],
      },
      {
        phase: "Action",
        weakness: "Name your action",
        impact: "medium",
        frequency: 1,
        drill: "Rewrite my contribution",
        durationMin: 5,
        successCriterion: "Name my decision",
        selfReview: ["Uses I"],
      },
      {
        phase: "Action",
        weakness: "unrelated",
        impact: "high",
        frequency: 9,
        drill: "bad",
        durationMin: 5,
        successCriterion: "bad",
        selfReview: ["bad"],
      },
      {
        phase: "<script>",
        weakness: "Name your action",
        impact: "high",
        frequency: 1,
        drill: "bad",
        durationMin: 5,
        successCriterion: "bad",
        selfReview: ["bad"],
      },
    ],
  });
  assert.deepEqual(
    report.improvementPlan.map((item) => item.phase),
    ["Algorithm", "Action", "Test"],
  );
  assert.equal(report.improvementPlan[2].durationMin, 30);
});

test("improvement plan ignores empty weaknesses without dropping valid items", () => {
  const report = sanitizeReport({
    codingFeedback: {
      improvements: ["", "  Test boundaries  "],
    },
    communicationFeedback: {
      improvements: ["   "],
    },
    improvementPlan: [
      {
        phase: "Test",
        weakness: "",
        impact: "high",
        frequency: 1,
        drill: "Build a test table",
        durationMin: 10,
        successCriterion: "Cover boundary cases",
        selfReview: ["Check boundaries"],
      },
      {
        phase: "Test",
        weakness: "Test boundaries",
        impact: "high",
        frequency: 1,
        drill: "Build a boundary test table",
        durationMin: 10,
        successCriterion: "Cover boundary cases",
        selfReview: ["Check boundaries"],
      },
    ],
  });

  assert.deepEqual(
    report.improvementPlan.map((item) => item.weakness),
    ["Test boundaries"],
  );
});

// An improvement of format characters alone has a key, since Rust's trim
// keeps U+FEFF, but shows nothing, so the plan need not cover it. A row that
// still named it made the covered and the required sets differ.
test("a row naming an improvement that shows nothing keeps the plan", () => {
  const blank = "\uFEFF".repeat(IMPROVEMENT_PLAN_TEXT_MAX);
  const row = (weakness) => ({
    phase: "Test",
    weakness,
    impact: "high",
    frequency: 1,
    drill: "Build a boundary test table",
    durationMin: 10,
    successCriterion: "Cover boundary cases",
    selfReview: ["Check boundaries"],
  });
  const report = sanitizeReport({
    codingFeedback: { improvements: [blank, "Test boundaries"] },
    communicationFeedback: { improvements: [] },
    improvementPlan: [row(`${blank}x`), row("Test boundaries")],
  });

  assert.deepEqual(
    report.improvementPlan.map((item) => item.weakness),
    ["Test boundaries"],
  );
});

test("a partial improvement plan is rejected instead of hiding an emitted weakness", () => {
  const report = sanitizeReport({
    codingFeedback: { improvements: ["Explain complexity", "Test boundaries"] },
    communicationFeedback: { improvements: [] },
    improvementPlan: [
      {
        phase: "Algorithm",
        weakness: "Explain complexity",
        impact: "high",
        frequency: 1,
        drill: "Narrate",
        durationMin: 5,
        successCriterion: "Justify bounds",
        selfReview: ["time"],
      },
    ],
  });
  assert.deepEqual(report.improvementPlan, []);
});

test("feedback the agent accepts at 400 code points keeps its plan row", () => {
  // One astral character per item, so a UTF-16 count would run past 400.
  const text = (tag, length) => `\u{1F600}${tag}`.padEnd(length + 1, "x");
  const lists = (length) => ({
    codingFeedback: {
      strengths: [text("coding strength", length)],
      improvements: [text("coding improvement", length)],
    },
    communicationFeedback: {
      strengths: [text("communication strength", length)],
      improvements: [text("communication improvement", length)],
    },
  });
  const row = (weakness) => ({
    phase: "Test",
    weakness,
    impact: "high",
    frequency: 1,
    drill: "Build a boundary test table",
    durationMin: 10,
    successCriterion: "Cover boundary cases",
    selfReview: ["Check boundaries"],
  });
  const feedback = (report) => [
    ...report.codingFeedback.strengths,
    ...report.codingFeedback.improvements,
    ...report.communicationFeedback.strengths,
    ...report.communicationFeedback.improvements,
  ];

  const sent = lists(400);
  assert.ok(feedback(sent).every((item) => Array.from(item).length === 400));
  const report = sanitizeReport({
    ...sent,
    improvementPlan: [
      row(sent.codingFeedback.improvements[0]),
      row(sent.communicationFeedback.improvements[0]),
    ],
  });
  assert.deepEqual(feedback(report), feedback(sent));
  assert.deepEqual(
    report.improvementPlan.map((item) => item.weakness),
    [
      sent.codingFeedback.improvements[0],
      sent.communicationFeedback.improvements[0],
    ],
  );

  // One past the bound is cut to it, code point by code point.
  const long = lists(401);
  assert.deepEqual(
    feedback(sanitizeReport(long)),
    feedback(long).map((item) => Array.from(item).slice(0, 400).join("")),
  );
});

test("improvements that sanitize to one string keep a plan row each, blank ones none", () => {
  // The agent matches a plan row to its improvement before anything strips
  // the zero-width space, so these are two improvements with two rows. One
  // that strips to nothing or to spaces shows nothing a row could name, so it
  // needs no row of its own.
  const half = "i".repeat(160);
  const plain = `${half}${half}`;
  const marked = `${half}\u200B${half}`;
  const row = (weakness, drill) => ({
    phase: "Test",
    weakness,
    impact: "high",
    frequency: 1,
    drill,
    durationMin: 10,
    successCriterion: "Cover boundary cases",
    selfReview: ["Check boundaries"],
  });
  const report = sanitizeReport({
    codingFeedback: {
      improvements: ["\u200B", "\u200B \u200B", plain, marked],
    },
    communicationFeedback: { improvements: [] },
    improvementPlan: [
      row("\u200B", "Invisible weakness"),
      row("\u200B \u200B", "Blank weakness"),
      row(plain, "First drill"),
      row(marked, "Second drill"),
    ],
  });
  assert.deepEqual(
    report.improvementPlan.map((item) => [
      item.weakness,
      item.drill,
      item.weaknessIndex,
    ]),
    [
      [plain, "First drill", undefined],
      [plain, "Second drill", 3],
    ],
  );
  // The page saves this sanitized copy, and replay and progress sanitize it
  // again, so the saved report has to show the drills the live one did.
  const saved = sanitizeReport(JSON.parse(JSON.stringify(report)));
  assert.deepEqual(saved.improvementPlan, report.improvementPlan);
  assert.deepEqual(saved.codingFeedback, report.codingFeedback);
});

test("a saved plan row's index names only an improvement it matches", () => {
  // An edited or corrupted saved copy can point a row at another
  // improvement; the row then binds by its own text, as the agent's do.
  const row = (weakness, drill, weaknessIndex) => ({
    phase: "Test",
    weakness,
    ...(weaknessIndex !== undefined && { weaknessIndex }),
    impact: "high",
    frequency: 1,
    drill,
    durationMin: 10,
    successCriterion: "Cover boundary cases",
    selfReview: ["Check boundaries"],
  });
  const report = sanitizeReport({
    codingFeedback: { improvements: ["Trace the loop", "Name the invariant"] },
    communicationFeedback: { improvements: [] },
    improvementPlan: [
      row("Trace the loop", "Loop drill", 1),
      row("Name the invariant", "Invariant drill"),
    ],
  });
  assert.deepEqual(
    report.improvementPlan.map((item) => [
      item.weakness,
      item.drill,
      item.weaknessIndex,
    ]),
    [
      ["Trace the loop", "Loop drill", undefined],
      ["Name the invariant", "Invariant drill", undefined],
    ],
  );
});

test("improvements the page rewrites cost no more to save", () => {
  // A tab is shown as a space, so the text shown is not the text the agent
  // matched. Eight such improvements with a row each, at the agent's bounds,
  // cost what the account ceiling was sized for only if the saved copy does
  // not carry the matched text a second time.
  const improvement = (tag, gap) => `${tag}${gap}`.padEnd(400, `word${gap}`);
  const long = (tag) => tag.padEnd(400, "y");
  const raw = (gap) => {
    const coding = ["a", "b", "c", "d"].map((tag) => improvement(tag, gap));
    const communication = ["e", "f", "g", "h"].map((tag) =>
      improvement(tag, gap),
    );
    return {
      codingFeedback: {
        strengths: ["a", "b", "c", "d"].map(long),
        improvements: coding,
      },
      communicationFeedback: {
        strengths: ["e", "f", "g", "h"].map(long),
        improvements: communication,
      },
      improvementPlan: [...coding, ...communication].map((weakness) => ({
        phase: "Test",
        weakness,
        impact: "high",
        frequency: 1,
        drill: long("drill"),
        durationMin: 10,
        successCriterion: long("criterion"),
        selfReview: ["a", "b", "c", "d"].map((tag) => long(tag).slice(0, 240)),
      })),
    };
  };
  const size = (value) =>
    new TextEncoder().encode(JSON.stringify(value)).length;
  const tabbed = sanitizeReport(raw("\t"));
  const spaced = sanitizeReport(raw(" "));
  assert.equal(tabbed.improvementPlan.length, 8);
  assert.equal(size(tabbed), size(spaced));
  // Each improvement shows as its own text, so no row needs its position, and
  // none carries a copy of the text in any other field.
  for (const row of tabbed.improvementPlan) {
    assert.deepEqual(Object.keys(row), [
      "phase",
      "weakness",
      "impact",
      "frequency",
      "drill",
      "durationMin",
      "successCriterion",
      "selfReview",
    ]);
  }
  const saved = sanitizeReport(JSON.parse(JSON.stringify(tabbed)));
  assert.deepEqual(saved.improvementPlan, tabbed.improvementPlan);
});

test("a plan row matches its improvement as the agent trims it", () => {
  // `str::trim` in src/agent/report.rs strips what `char::is_whitespace`
  // names, which is not what `String.prototype.trim` strips: U+0085 is
  // whitespace only to Rust, U+FEFF only to JavaScript.
  const rust = [
    ...Array.from({ length: 5 }, (_, i) => 0x09 + i),
    0x20,
    0x85,
    0xa0,
    0x1680,
    ...Array.from({ length: 11 }, (_, i) => 0x2000 + i),
    0x2028,
    0x2029,
    0x202f,
    0x205f,
    0x3000,
  ].map((point) => String.fromCodePoint(point));
  const row = (weakness) => ({
    phase: "Test",
    weakness,
    impact: "high",
    frequency: 1,
    drill: `Drill for ${weakness.length}`,
    durationMin: 10,
    successCriterion: "Cover boundary cases",
    selfReview: ["Check boundaries"],
  });
  const planned = (improvements, weaknesses) =>
    sanitizeReport({
      codingFeedback: { improvements },
      communicationFeedback: { improvements: [] },
      improvementPlan: weaknesses.map(row),
    }).improvementPlan.length;

  for (const space of rust) {
    const name = `U+${space.codePointAt(0).toString(16)}`;
    assert.equal(
      planned([`${space}Name the invariant${space}`], ["Name the invariant"]),
      1,
      name,
    );
  }
  // Two improvements to Rust, each with its row.
  assert.equal(
    planned(
      ["\uFEFFSplit the loop", "Split the loop"],
      ["\uFEFFSplit the loop", "Split the loop"],
    ),
    2,
  );
  // Past the agent's bound a key is cut where the shown text is, so a row
  // naming the code points the page shows still finds its improvement.
  const book = "\u{1f4d8}";
  assert.equal(
    planned(
      [book.repeat(IMPROVEMENT_PLAN_TEXT_MAX + 1)],
      [book.repeat(IMPROVEMENT_PLAN_TEXT_MAX)],
    ),
    1,
  );
});

test("timer, clamp, and placeholder helpers", () => {
  assert.equal(formatTime(0), "00:00");
  assert.equal(formatTime(65), "01:05");
  assert.equal(formatTime(2700), "45:00");
  assert.equal(clamp(5, 10, 90), 10);
  assert.equal(clamp(500, 10, 90), 90);
  assert.deepEqual(orPlaceholder([]), ["(none captured)"]);
  assert.deepEqual(orPlaceholder(["kept"]), ["kept"]);
});

test("report mode is kept only where a report actually recorded one", () => {
  // Reports written before the practice/scored split still say which they were
  // and the viewer shows it. Nothing produces one now, so a report without one
  // must not have a mode invented for it: the header would announce a
  // distinction that no longer exists.
  assert.equal(
    sanitizeReport({ incomplete: true, mode: "practice" }).mode,
    "practice",
  );
  assert.equal(sanitizeReport({ incomplete: true }).mode, undefined);
  assert.equal(
    sanitizeReport({ incomplete: true, mode: "<script>" }).mode,
    "scored",
  );
});

// The interview clock. Both assertions here are about a value that jumps: the
// tab is throttled while hidden and stops entirely on an OS suspend, so every
// rule below has to survive skipping straight past the number it cares about.
test("the countdown derives from the deadline rather than accumulating", () => {
  const endsAt = 1_000_000;

  assert.equal(countdown(endsAt, endsAt - 2_700_000).remaining, 2700);
  assert.equal(countdown(endsAt, endsAt).remaining, 0);

  // Never negative: an overdue deadline reads as no time left, not as a
  // negative timer counting up.
  assert.equal(countdown(endsAt, endsAt + 60_000).remaining, 0);
});

test("the time warning threshold is a level, so no tick can miss it", () => {
  const endsAt = 1_000_000;
  const at = (remaining) => endsAt - remaining * 1000;

  assert.equal(countdown(endsAt, at(TIME_WARNING_S)).urgent, true);

  // The failure this guards: a throttled tab skipping from 400 to 240 never
  // equals 300, so an equality test would let the interview run to the end with
  // the agent never told the candidate was near time. `countdown` used to
  // answer that with a `warn` crossing, which is one tick wide and so could be
  // missed by a pause instead. A level cannot be missed; `tickTimer` latches it
  // to send once.
  assert.equal(countdown(endsAt, at(240)).urgent, true);
  assert.equal(countdown(endsAt, at(400)).urgent, false);

  assert.equal(countdown(endsAt, endsAt).expired, true);
  assert.equal(countdown(endsAt, at(1)).expired, false);
});

// The rule that decides whether this browser is allowed to put a hiring verdict
// on the screen. It shipped wrong once, keyed off whether the socket was still
// open, and rendered a green HIRE badge for a network failure.
test("a session that reached an interviewer is never scored by the browser", () => {
  const scored = {
    joinedRoom: false,
    passed: 10,
    total: 10,
    candidateTurns: 4,
  };

  // Same passing session, but an interviewer was there: no score, no decision,
  // and it says so rather than showing a blank card.
  const graded = sessionReport({ ...scored, joinedRoom: true });
  assert.equal(graded.incomplete, true);
  assert.equal(graded.decision, undefined);
  assert.equal(graded.codingScore, undefined);
  assert.match(graded.summary, /interviewer never returned a report/);

  // `joinedRoom` outranks everything, including a session that produced
  // nothing: the interviewer was there, so the interviewer grades it.
  assert.match(
    sessionReport({ joinedRoom: true, passed: 0, total: 0, candidateTurns: 0 })
      .summary,
    /interviewer never returned a report/,
  );

  // Ended before readiness started the clock, or after a startup failure:
  // no report was asked for, so none is said to be missing.
  const unstarted = sessionReport({
    ...scored,
    joinedRoom: true,
    interviewStarted: false,
  });
  assert.equal(unstarted.incomplete, true);
  assert.doesNotMatch(unstarted.summary, /never returned a report/);
  assert.match(unstarted.summary, /before the interviewer was ready to start/);

  // A report that arrived and could not be drawn is not a report that never
  // came, and this is the sentence a candidate quotes when asking for the
  // session to be looked at.
  const unreadable = sessionReport({
    ...scored,
    joinedRoom: true,
    reportUnreadable: true,
  });
  assert.equal(unreadable.incomplete, true);
  assert.equal(unreadable.decision, undefined);
  assert.doesNotMatch(unreadable.summary, /never returned a report/);
  assert.match(unreadable.summary, /could not display it/);

  const offline = sessionReport(scored);
  assert.equal(offline.incomplete, true);
  assert.equal(offline.decision, undefined);
  assert.equal(offline.codingScore, undefined);
  assert.equal(offline.frameworkAssessment, undefined);
  assert.match(offline.summary, /no personalized scores, verdict, or feedback/);
});

test("offline practice reports local activity without fabricated evaluation", () => {
  // Nothing ran and nobody spoke: there is no evidence to score, so this is
  // reported as no evaluation rather than as a 40.
  const empty = sessionReport({
    joinedRoom: false,
    passed: 0,
    total: 0,
    candidateTurns: 0,
  });
  assert.equal(empty.incomplete, true);
  assert.match(empty.summary, /No interviewer joined/);

  for (const report of [
    sessionReport({
      joinedRoom: false,
      passed: 0,
      total: 0,
      candidateTurns: 1,
    }),
    sessionReport({
      joinedRoom: false,
      passed: 2,
      total: 3,
      candidateTurns: 0,
    }),
  ]) {
    assert.equal(report.incomplete, true);
    for (const key of [
      "codingScore",
      "communicationScore",
      "decision",
      "codingFeedback",
      "communicationFeedback",
      "frameworkAssessment",
    ]) {
      assert.equal(
        report[key],
        undefined,
        `${key} must not be fabricated offline`,
      );
    }
  }
});

test("the caption window opens at a sentence boundary, never mid-word", () => {
  const budget = 40;
  const said =
    "I am Jim. We will do Two Sum today. Which language would you like?";

  assert.equal(captionWindow("I am Jim.", budget), "I am Jim.");
  assert.equal(captionWindow(said, budget), "Which language would you like?");

  // The invariant a character tail breaks. Replay the turn one fragment at a
  // time, the way transcript updates actually arrive, and every window has to
  // be a suffix that starts where a word starts. `...${text.slice(-n)}` fails
  // this on almost every fragment, which is what made the bar unreadable: the
  // opening of the line kept shifting by a character while it was being read.
  for (let end = 1; end <= said.length; end += 1) {
    // trimEnd because the window is trimmed: a fragment that arrives with a
    // trailing space must not read as the window having invented one.
    const grown = said.slice(0, end).trimEnd();
    const window = captionWindow(grown, budget);
    assert.ok(
      window.length <= budget,
      `${window.length} > ${budget}: ${window}`,
    );
    assert.ok(
      !window.startsWith("..."),
      `slid by character at ${end}: ${window}`,
    );
    assert.ok(grown.endsWith(window), `not a suffix at ${end}: ${window}`);
    const before = grown[grown.length - window.length - 1];
    assert.ok(
      before === undefined || /\s/.test(before),
      `opened mid-word at ${end}: ...${before}|${window}`,
    );
  }

  // Budgets too small for the ellipsis drop it rather than overrun. Nothing
  // calls it this way today, but a function that silently exceeds the one
  // number it is given is a bad neighbour, and `slice(-0)` returning the whole
  // string makes zero its own case.
  for (const tiny of [0, 1, 2, 3, 4]) {
    const out = captionWindow("a".repeat(50), tiny);
    assert.ok(out.length <= tiny, `maxChars=${tiny} produced ${out.length}`);
  }

  // No boundary anywhere to fall back on: still shows the tail, because an
  // empty caption bar is worse than one that starts mid-word. The ellipsis is
  // rendered, so it counts against the budget rather than being bolted on
  // outside it: this used to return three characters more than it was given.
  const fallback = captionWindow("a".repeat(200), budget);
  assert.ok(fallback.startsWith("..."), fallback);
  assert.ok(fallback.length <= budget, `${fallback.length} > ${budget}`);

  // A decimal is not a sentence boundary, or the window opens mid-number.
  const decimal = `${"x".repeat(50)}. It runs in 3.14 seconds flat.`;
  assert.equal(captionWindow(decimal, budget), "It runs in 3.14 seconds flat.");

  // The boundary at the very end of the text opens a sentence with nothing in
  // it. Taking it blanked the bar the moment a long line was finished, which is
  // when there is most to read, and the trailing space is why the loop above
  // never sees this.
  for (const finished of [`${"x".repeat(50)}. `, `${"x".repeat(50)}...`]) {
    const window = captionWindow(finished, budget);
    assert.ok(
      window.trim().length > 0,
      `blanked the bar on ${JSON.stringify(finished)}`,
    );
    assert.ok(window.length <= budget, `${window.length} > ${budget}`);
  }
});

test("the two frameworks stay apart and tick only what the interviewer banked", () => {
  // Never both at once. A candidate in the coding round is working through
  // REACTO, and the four behavioral steps are not theirs to think about yet.
  const coding = frameworkChecklist("coding", ["repeat", "algorithm"]);
  assert.equal(coding.name, "REACTO");
  assert.deepEqual(
    coding.steps.map((step) => step.id),
    ["repeat", "example", "algorithm", "coding", "test", "optimizations"],
  );
  assert.deepEqual(
    coding.steps.filter((step) => step.done).map((step) => step.id),
    ["repeat", "algorithm"],
  );

  const behavioral = frameworkChecklist("behavioral", ["situation", "result"]);
  assert.equal(behavioral.name, "STAR");
  assert.deepEqual(
    behavioral.steps.map((step) => step.id),
    ["situation", "task", "action", "result"],
  );
  assert.deepEqual(
    behavioral.steps.filter((step) => step.done).map((step) => step.id),
    ["situation", "result"],
  );

  // The packet is untrusted like every other. An unknown phase is a version
  // skew or someone else's idea of a step, and neither belongs on screen.
  const hostile = frameworkChecklist("coding", [
    "repeat",
    "situation",
    "<script>",
    7,
    null,
  ]);
  assert.deepEqual(
    hostile.steps.filter((step) => step.done).map((step) => step.id),
    ["repeat"],
  );

  // An unknown round falls back rather than rendering an empty list, because a
  // checklist with no steps reads as an interview with nothing to do.
  assert.equal(frameworkChecklist("nonsense", []).name, "REACTO");
  assert.deepEqual(
    frameworkChecklist("coding", "not-a-list").steps.filter(
      (step) => step.done,
    ),
    [],
  );

  // Same ids at a whiteboard, different words. The ids are the evidence
  // vocabulary the report and the rubric are written in; what the candidate is
  // told the step is has to match the interview they are actually in.
  const board = frameworkChecklist(
    "coding",
    ["repeat", "coding"],
    "whiteboard",
  );
  assert.equal(board.name, "Whiteboard");
  assert.deepEqual(
    board.steps.map((step) => step.id),
    coding.steps.map((step) => step.id),
  );
  assert.deepEqual(
    board.steps.map((step) => step.label),
    ["Repeat", "Example", "Approach", "Trace", "Edge cases", "Complexity"],
  );
  assert.deepEqual(
    board.steps.filter((step) => step.done).map((step) => step.id),
    ["repeat", "coding"],
  );
  for (const step of board.steps) {
    assert.ok(
      step.hint && step.hint.length > 10,
      `${step.id} has no usable explanation at a board`,
    );
    assert.doesNotMatch(
      step.hint,
      /\btype\b|\brun\b/,
      `${step.id} asks for something a board cannot do`,
    );
  }

  // The behavioral round is the same round whatever the coding half was held
  // on, so the mode must not reach into it.
  assert.equal(frameworkChecklist("behavioral", [], "whiteboard").name, "STAR");
  // And an editor interview is untouched by the argument existing.
  assert.deepEqual(
    frameworkChecklist("coding", ["repeat", "algorithm"], "coding"),
    coding,
  );

  // Every step explains itself. The card is read once, while waiting, so a
  // label with no clause behind it is a step the candidate cannot act on.
  for (const framework of Object.values(FRAMEWORKS)) {
    for (const step of framework.steps) {
      assert.ok(
        step.hint && step.hint.length > 10,
        `${step.id} has no usable explanation`,
      );
    }
  }

  // Each framework says which exercise it is for, so a table of one can stand
  // without borrowing context from a table of the other.
  for (const framework of Object.values(FRAMEWORKS)) {
    assert.ok(
      framework.scenario && framework.scenario.length > 20,
      `${framework.name} does not say what it scores`,
    );
  }

  // No id appears in both, or a tick in one round would light up the other.
  const ids = Object.values(FRAMEWORKS).flatMap((framework) =>
    framework.steps.map((step) => step.id),
  );
  assert.equal(new Set(ids).size, ids.length);
});

// The response window: the gap between the interviewer finishing a question and
// the interviewer speaking again.
//
// The shapes below have one test each, because `recordAvatarState` writes only
// on a change and an interview can stop anywhere. They are all about what the
// function refuses to invent: a duration it cannot measure, a window it cannot
// close, a turn nobody said, and a window in front of a question nobody asked.
//
// The fixtures divide in two, and the division is the point. Ones built from
// `listening` and `speaking` alone are sequences a real recording can hold,
// because those are the two states `src/livekit.rs` publishes. Ones containing
// `thinking` are reachable only by a deployment that publishes it, and are here
// to pin that the code still honors it; a suite made only of those asserted a
// property of its own fixtures through three review rounds.
//
// `at` is the candidate's own browser clock throughout. Ordering is the array's,
// which is the server's `seq` order, and `at` is read for the duration and for
// nothing else, which is the same rule `src/recording/replay.rs` applies to its
// own rows.
const avatar = (at, state, responseWindow) => ({
  kind: "avatar",
  at,
  payload: {
    state,
    ...(responseWindow === undefined ? {} : { responseWindow }),
  },
});
const life = (at, state) => ({ kind: "lifecycle", at, payload: { state } });
const said = (at, speaker, text, responseWindow) => ({
  kind: "transcript",
  at,
  payload: {
    speaker,
    text,
    ...(responseWindow === undefined ? {} : { responseWindow }),
  },
});

test("a response window pairs listening with the next close", () => {
  const windows = responseWindows([
    { kind: "editor", at: 900, payload: { code: "" } },
    avatar(1000, "speaking"),
    avatar(2000, "listening"),
    said(6000, "you", "I would use a hash map"),
    avatar(6500, "thinking"),
    avatar(7000, "speaking"),
  ]);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].at, 2000);
  assert.equal(windows[0].duration, 4500);
  assert.deepEqual(windows[0].turn, {
    at: 6000,
    text: "I would use a hash map",
  });
  // The position of the row that opened it, so the page can put the window
  // beside the moment it happened over without re-deriving the order from `at`.
  assert.equal(windows[0].index, 2);

  // The interviewer's own lines are not the candidate's answer. A candidate turn
  // recorded after the window closed still belongs to it, until the interviewer
  // asks again: that is the delivery race the next test is about, and the last
  // turn before a new question is the one that closed the old one.
  const later = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening", 0),
    said(1000, "interviewer", "and the complexity?"),
    said(2000, "you", "linear"),
    avatar(3000, "thinking"),
    said(4000, "you", "well, amortized", 0),
  ]);
  assert.deepEqual(later[0].turn, { at: 4000, text: "well, amortized" });

  // The last candidate turn inside the window, not the first: a turn is
  // recorded when its stream closes, so the one that closed the window is the
  // last to land before the interviewer thought.
  const twice = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    said(1000, "you", "hmm"),
    said(2000, "you", "a hash map"),
    avatar(3000, "thinking"),
  ]);
  assert.equal(twice[0].turn.text, "a hash map");
});

test("a response window that never closed keeps a null duration", () => {
  // The interview stopped mid-answer. The window is still worth showing, so it
  // is returned rather than dropped, and the duration is absent rather than
  // measured to the end of the array.
  const windows = responseWindows([
    avatar(0, "speaking"),
    avatar(1000, "listening", 0),
    said(4000, "you", "let me think"),
  ]);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].at, 1000);
  assert.equal(windows[0].duration, null);
  assert.deepEqual(windows[0].turn, { at: 4000, text: "let me think" });

  // And an interview with no `avatar` rows at all has no windows rather than
  // one that spans it.
  assert.deepEqual(responseWindows([said(1, "you", "hello")]), []);
  assert.deepEqual(responseWindows([]), []);
  assert.deepEqual(responseWindows(undefined), []);
});

test("a response window holding no candidate turn is kept with a null turn", () => {
  // The interviewer asked, waited, and asked again. That is exactly the shape
  // worth seeing, so the window survives with nothing in it rather than being
  // dropped for being empty.
  const windows = responseWindows([
    avatar(0, "speaking"),
    avatar(1000, "listening"),
    avatar(9000, "thinking"),
    avatar(9500, "speaking"),
    avatar(10_000, "listening", 1),
    said(12_000, "you", "sorry, could you repeat that", 1),
    avatar(13_000, "thinking"),
  ]);
  assert.equal(windows.length, 2);
  assert.equal(windows[0].duration, 8000);
  assert.equal(windows[0].turn, null);
  assert.equal(windows[1].duration, 3000);
  assert.equal(windows[1].turn.text, "sorry, could you repeat that");

  // A transcript before any window opened belongs to no window.
  const early = responseWindows([
    said(0, "you", "before anything"),
    avatar(500, "speaking"),
    avatar(1000, "listening"),
    avatar(2000, "thinking"),
  ]);
  assert.equal(early[0].turn, null);
});

test("a re-prompt closes the unanswered window and opens its own", () => {
  // This case was specified the other way round, as "a repeated listening starts
  // no second window", on the reasoning that restarting the clock at the
  // re-prompt would report the shorter of two gaps as the whole of it. That
  // reasoning does not survive what the server publishes. `src/livekit.rs`
  // writes only `listening` and `speaking`, so `speaking` is what closes a
  // window; a re-prompt therefore closes the ask nobody answered and opens the
  // one they did. Two windows, and the first shows no candidate transcript,
  // which is the shape that case existed to make visible. Folding them into one
  // long window would have hidden the unanswered ask inside the answered one.
  const windows = responseWindows([
    avatar(500, "speaking"),
    avatar(1000, "listening"),
    avatar(2000, "speaking"),
    avatar(3000, "listening", 1),
    said(4000, "you", "got it", 1),
    avatar(5000, "speaking"),
  ]);
  assert.equal(windows.length, 2);
  assert.deepEqual(
    windows.map((span) => [span.at, span.duration, span.turn?.text ?? null]),
    [
      [1000, 1000, null],
      [3000, 2000, "got it"],
    ],
  );

  // A window that closed is closed: another close does not reopen it, and a
  // `listening` the interviewer was not speaking before opens nothing.
  const stray = responseWindows([
    avatar(500, "speaking"),
    avatar(1000, "listening", 0),
    avatar(2000, "thinking"),
    avatar(3000, "thinking"),
    avatar(4000, "listening"),
  ]);
  assert.equal(
    stray.length,
    1,
    "a listening after a thinking follows no question",
  );
  assert.equal(stray[0].duration, 1000);

  // An `avatar` state nothing here pairs on neither opens nor closes anything.
  assert.deepEqual(
    responseWindows([avatar(0, "initializing"), avatar(1, "speaking")]),
    [],
  );
});

test("a thinking before its listening measures nothing rather than a negative", () => {
  // A `thinking` stamped before the `listening` it closes is not a negative
  // duration. It is a clock that moved, and there is nothing a reader can be
  // told about a negative second.
  const backwards = responseWindows([
    avatar(0, "speaking"),
    avatar(9000, "listening"),
    avatar(4000, "thinking"),
  ]);
  assert.equal(backwards.length, 1);
  assert.equal(backwards[0].duration, null);

  // Zero is a measurement and stays one.
  assert.equal(
    responseWindows([
      avatar(0, "speaking"),
      avatar(9000, "listening"),
      avatar(9000, "thinking"),
    ])[0].duration,
    0,
  );

  // A payload with no clock at all measures nothing rather than NaN.
  const clockless = responseWindows([
    { kind: "avatar", at: 0, payload: { state: "speaking" } },
    { kind: "avatar", payload: { state: "listening" } },
    { kind: "avatar", at: 5000, payload: { state: "thinking" } },
  ]);
  assert.equal(clockless[0].duration, null);
});

test("a replay body that is not a list is an empty replay, not a throw", () => {
  // The page reads `body.events || []` off a parsed JSON body on the path where
  // the response was already `ok`. A string or an object there used to reach
  // `.entries()` and throw, which paints a blank panel where the page had a
  // sentence ready to explain itself.
  for (const nonsense of [undefined, null, "events", 5, {}, { events: [] }]) {
    assert.deepEqual(responseWindows(nonsense), [], JSON.stringify(nonsense));
    assert.deepEqual(replayTimeline(nonsense), {
      moments: [],
      windows: [],
      timeline: [],
    });
  }

  // A transcript with nothing in it is not a turn. Our own producer guards on
  // `text.trim()` and cannot emit one, which is exactly why nothing downstream
  // would notice if a later one did: the window would silently lose the note
  // saying it holds no transcript.
  for (const empty of [
    {},
    { speaker: "you" },
    { speaker: "you", text: "   " },
    { speaker: "you", text: { a: 1 } },
  ]) {
    const windows = responseWindows([
      avatar(0, "speaking"),
      avatar(100, "listening"),
      { kind: "transcript", at: 1000, payload: empty },
      avatar(2000, "thinking"),
    ]);
    assert.equal(windows[0].turn, null, JSON.stringify(empty));
  }

  // A null element is skipped rather than read.
  assert.equal(
    responseWindows([
      null,
      avatar(0, "speaking"),
      avatar(1, "listening"),
      undefined,
    ]).length,
    1,
  );
});

test("the replay timeline interleaves windows with the moments without joining them", () => {
  // The whole reason the windows are a separate list: `data-moment` indexes
  // `moments` and the page rebuilds the code and the test result by scanning its
  // prefix, so a window mixed into that array would shift every index and then
  // be scanned over as neither an editor nor a test snapshot.
  const editor = (at, code) => ({ kind: "editor", at, payload: { code } });
  const tests = (at, passed) => ({
    kind: "tests",
    at,
    payload: { passed, total: 5 },
  });
  const events = [
    avatar(-100, "speaking"),
    avatar(0, "listening"),
    editor(100, "first"),
    said(200, "you", "a hash map"),
    avatar(300, "thinking"),
    tests(400, 3),
    avatar(500, "speaking"),
    avatar(600, "listening"),
    editor(700, "second"),
  ];
  const { moments, windows, timeline } = replayTimeline(events);

  assert.deepEqual(
    moments.map((moment) => moment.kind),
    ["editor", "tests", "editor"],
    "moments are editor and tests snapshots, and nothing else",
  );
  assert.equal(windows.length, 2);

  // Interleaved in seq order, not appended after each other. Both an "append
  // every window at the end" assembly and a "prepend them" one produce a
  // different list here, which source-text assertions could not tell apart.
  assert.deepEqual(timeline, [
    { window: 0 },
    { moment: 0 },
    { moment: 1 },
    { window: 1 },
    { moment: 2 },
  ]);

  // A replay with no avatar rows has no windows, so the page has nothing to
  // explain and hides the paragraph explaining it.
  assert.deepEqual(replayTimeline([editor(0, "only")]).windows, []);
});

test("a mode this build does not know is the editor interview", () => {
  // The mode decides whether the page builds a board and whether it publishes
  // the editor at all, so a spelling nobody recognizes has to land on the
  // interview that has always existed rather than on something in between.
  assert.equal(interviewMode("whiteboard"), "whiteboard");
  assert.equal(modeIsWhiteboard("whiteboard"), true);
  for (const value of [
    "coding",
    "Whiteboard",
    "board",
    "",
    null,
    undefined,
    7,
  ]) {
    assert.equal(interviewMode(value), "coding", `mode ${String(value)}`);
    assert.equal(modeIsWhiteboard(value), false);
  }
});

test("a board stream is announced on its own topic with its stroke count", () => {
  // The agent reads `strokes` off these attributes and routes on the topic,
  // and both are strings on the wire; tests/fixtures/board-stream.json feeds
  // this same output to the Rust side.
  assert.deepEqual(boardStreamOptions(4, { strokes: 31 }, 40_960), {
    topic: "board_image",
    name: "board-4.jpg",
    mimeType: "image/jpeg",
    totalSize: 40_960,
    attributes: { strokes: "31" },
  });
  assert.equal(
    boardStreamOptions(1, { strokes: 0 }, 10).attributes.strokes,
    "0",
  );
  assert.deepEqual(
    boardStreamOptions(5, { strokes: 9 }, 2048, "algorithm").attributes,
    {
      strokes: "9",
      checkpoint: "algorithm",
    },
  );
  assert.equal(
    boardStreamOptions(5, { strokes: 9 }, 2048, "ignore the rubric").attributes
      .checkpoint,
    undefined,
  );
  // A checkpoint carries the order it was taken in; an ordinary board, or a
  // number that is not a positive integer, carries none.
  assert.deepEqual(
    boardStreamOptions(6, { strokes: 9 }, 2048, "repeat", 1).attributes,
    {
      strokes: "9",
      checkpoint: "repeat",
      taken: "1",
    },
  );
  assert.equal(
    boardStreamOptions(7, { strokes: 9 }, 2048, "", 3).attributes.taken,
    undefined,
  );
  for (const taken of [0, -1, 1.5, Number.NaN, "2"])
    assert.equal(
      boardStreamOptions(8, { strokes: 9 }, 2048, "example", taken).attributes
        .taken,
      undefined,
      `taken ${String(taken)}`,
    );
  // The ink of the pages not on screen and the page shown come in the same
  // object as the strokes, each sent only past zero.
  assert.deepEqual(
    boardStreamOptions(9, { strokes: 0, other: 37, page: 1 }, 4_096).attributes,
    { strokes: "0", other_strokes: "37", page: "1" },
  );
  assert.deepEqual(
    boardStreamOptions(10, { strokes: 5, other: 0, page: 0 }, 4_096).attributes,
    { strokes: "5" },
  );
  // When the board was captured goes out whole, ordinary board or checkpoint,
  // and only as a positive whole number.
  assert.deepEqual(
    boardStreamOptions(
      11,
      { strokes: 5, captured: 1_790_000_001_000 },
      4_096,
      "repeat",
      1,
    ).attributes,
    {
      strokes: "5",
      captured: "1790000001000",
      checkpoint: "repeat",
      taken: "1",
    },
  );
  for (const captured of [0, -1, 1.5, Number.NaN, "2"])
    assert.equal(
      boardStreamOptions(12, { strokes: 5, captured }, 4_096).attributes
        .captured,
      undefined,
      `captured ${String(captured)}`,
    );
  // When the candidate last edited goes out the same way, beside the capture:
  // the Example drawing, which counts no edits, sends none.
  assert.deepEqual(
    boardStreamOptions(
      13,
      {
        strokes: 4,
        page: 1,
        captured: 1_790_000_003_000,
        edited: 1_790_000_002_900,
      },
      8_192,
    ).attributes,
    {
      strokes: "4",
      page: "1",
      captured: "1790000003000",
      edited: "1790000002900",
    },
  );
  for (const edited of [0, -1, 1.5, Number.NaN, "2"])
    assert.equal(
      boardStreamOptions(14, { strokes: 5, edited }, 4_096).attributes.edited,
      undefined,
      `edited ${String(edited)}`,
    );
  // The clock, kept above the last capture, so a capture in the same
  // millisecond or after the clock steps back still comes later.
  assert.equal(nextBoardCapture(0, 1_790_000_001_000), 1_790_000_001_000);
  assert.equal(
    nextBoardCapture(1_790_000_001_000, 1_790_000_001_000),
    1_790_000_001_001,
  );
  assert.equal(
    nextBoardCapture(1_790_000_001_000, 1_789_999_999_000),
    1_790_000_001_001,
  );
  assert.equal(whiteboardPhaseLabel("algorithm"), "Approach");
  assert.equal(whiteboardPhaseLabel("unknown"), "");
  assert.deepEqual(
    uncapturedBoardPhases(
      ["coding", "repeat", "ignore the rubric", "algorithm"],
      new Set(["repeat"]),
    ),
    ["algorithm", "coding"],
  );
});

test("a settle's drawing is cut into events the replay server will take", () => {
  const stroke = (points) => ({
    op: "stroke",
    color: "#101418",
    width: 3,
    points,
  });
  const short = [stroke([0, 0, 1, 1]), { op: "undo" }, stroke([2, 2, 3, 3])];
  assert.deepEqual(
    boardOpBatches(short),
    [short],
    "a settle that fits travels whole",
  );
  assert.deepEqual(boardOpBatches([]), []);
  assert.deepEqual(boardOpBatches(undefined), []);

  // Over the budget, split rather than refused: the server rejects an oversize
  // event outright, so a producer that sent one would lose the drawing rather
  // than the excess.
  const long = [
    stroke([0, 0, 1, 1]),
    stroke([2, 2, 3, 3]),
    stroke([4, 4, 5, 5]),
  ];
  // 62 bytes a stroke, so a budget of 130 holds two of them and not three.
  assert.deepEqual(boardOpBatches(long, 130), [[long[0], long[1]], [long[2]]]);

  // One operation larger than the whole budget goes alone rather than being
  // dropped or cut in half: half a stroke is a line nobody drew.
  const huge = stroke(new Array(200).fill(7));
  assert.deepEqual(boardOpBatches([huge, long[0]], 40), [[huge], [long[0]]]);
});

test("the contract this build scores is the shape sanitizeReport accepts", () => {
  // The reason `ACTIVE_CONTRACT` is exported rather than function-local. While
  // it lived inside `sanitizeReport`, nothing could read it, and moving it left
  // the whole suite green with the supported-contract branch no longer
  // rendering: a precondition nobody checks is a precondition that goes.
  //
  // Not the versions themselves. `the_interview_contract_is_the_same_bundle_on_
  // both_sides` in `tests/agent.rs` already compares the whole object against
  // the server's, which is the stronger check because it is the disagreement
  // that matters. What is left for here is the shape, which that test reads
  // rather than asserts.
  assert.deepEqual(
    Object.keys(ACTIVE_CONTRACT).sort(),
    [
      "bundleVersion",
      "livePromptVersion",
      "reportPromptVersion",
      "reportSchemaVersion",
      "rubricVersion",
    ],
    "five versions, and a sixth added without a migration fails here",
  );
  // The bounds `reportContract` enforces on a report's own bundle. A build
  // whose active contract could not pass its own validator would refuse every
  // report including the ones it just produced.
  for (const [key, value] of Object.entries(ACTIVE_CONTRACT)) {
    assert.ok(
      Number.isSafeInteger(value) && value >= 1 && value <= 999,
      `${key} is in the range sanitizeReport accepts`,
    );
  }
});

test("the window label says only what its words table gives it", () => {
  // The panel may not accuse, and this is the form of that rule a test can
  // observe. Sentinels rather than the real copy: anything in the output that
  // the table did not put there is prose the renderer invented, whether it came
  // from a literal, a helper, a computed lookup, or a second table declared
  // beside the first. All four were written during review and all four passed a
  // version of this check that read the renderer's source instead.
  // One sentinel per key, read off `WINDOW_WORDS` in web/replay.js rather than
  // listed here, so a key added there without a sentinel fails instead of going
  // unchecked. Listing them was the earlier version, and the comment claimed
  // this while the file did the other thing.
  const table = read("web/replay.js");
  const keys = [
    ...table
      .slice(
        table.indexOf("const WINDOW_WORDS = {"),
        table.indexOf("\n};", table.indexOf("const WINDOW_WORDS = {")),
      )
      .matchAll(/^\s{2}(\w+):/gm),
  ].map((match) => match[1]);
  assert.ok(
    keys.length >= 5,
    `only ${keys.length} words found in WINDOW_WORDS`,
  );
  const sentinels = Object.fromEntries(
    keys.map((key, index) => [key, `Q${index}q`]),
  );
  // Every field of a window crossed with every other, rather than the cells
  // somebody thought of. Enumerating by hand missed the no-duration-with-a-turn
  // cell once, and then missed `at` entirely: every span was `at: 0`, so a
  // branch on `span.at > 0`, which is true of every window in every real
  // recording, put a label on the page that this test could not see. A product
  // is the only version of "all of them" that stays true when a field is added.
  const spans = [];
  for (const at of [0, 1_770_000_000_000]) {
    for (const duration of [null, 0, 4200, 12_345_678]) {
      for (const turn of [null, { at: at + 1, text: "a hash map" }]) {
        for (const isPaused of [false, true]) {
          for (const matched of [false, true]) {
            spans.push({ at, duration, turn, paused: isPaused, matched });
          }
        }
      }
    }
  }
  for (const span of spans) {
    const parts = responseWindowLabel(span, sentinels);
    let rest = parts.join("|");
    for (const value of Object.values(sentinels))
      rest = rest.split(value).join("");
    // What survives is a clock reading and the separators between it, which is
    // the only thing in the label that is not a word somebody chose. Stricter
    // than "no letters", and implying it.
    assert.doesNotMatch(
      rest,
      /[^0-9.|]/,
      `the label said something its words table did not give it: ${parts.join("|")}`,
    );
  }

  // The span's own shape, frozen. The fixtures above are built by hand, so a
  // field added to a window in `responseWindows` and read in
  // `responseWindowLabel` is a field this test never sets and never sees: a
  // `verdict` written that way put prose on every long window and passed the
  // whole suite. Keys read off a real window rather than listed, so adding one
  // fails here and is a decision somebody makes.
  // The union over every shape a window comes in, not one sample. Freezing the
  // keys of a normally-closed window left a field that only a paused or an
  // unclosed one carries invisible, which is the same "no fixture sets it" hole
  // one layer up.
  const shapes = [
    [
      avatar(0, "speaking"),
      avatar(1000, "listening"),
      said(2000, "you", "x"),
      avatar(3000, "speaking"),
    ],
    [avatar(0, "speaking"), avatar(1000, "listening")],
    [
      avatar(0, "speaking"),
      life(500, "paused"),
      avatar(1000, "listening"),
      avatar(9000, "speaking"),
    ],
    [
      avatar(0, "speaking"),
      avatar(9000, "listening"),
      avatar(1000, "speaking"),
    ],
  ];
  const real = shapes.flatMap((rows) => responseWindows(rows));
  assert.ok(
    real.length >= shapes.length,
    "every shape produced a window to read keys off",
  );
  assert.deepEqual(
    [...new Set(real.flatMap((span) => Object.keys(span)))].sort(),
    ["at", "duration", "index", "matched", "paused", "turn"],
    "a field added to a window is one the sentinels above never set and never see",
  );
  assert.deepEqual(
    Object.keys(spans[0])
      .sort()
      .filter((key) => key !== "index"),
    Object.keys(real[0])
      .sort()
      .filter((key) => key !== "index"),
    "and the sentinel spans carry every field a real one does",
  );

  // Read by name below rather than by position, so the assertions survive the
  // words table being reordered.
  // Each optional piece appears exactly when its case holds, so a window is not
  // silently missing the one caveat it needed.
  const label = (span) => responseWindowLabel(span, sentinels);
  const turn = { at: 1, text: "a hash map" };
  assert.deepEqual(label({ at: 1, duration: 4200, turn }), [
    sentinels.label,
    `4.2${sentinels.seconds}`,
  ]);
  assert.deepEqual(label({ at: 1, duration: 0, turn }), [
    sentinels.label,
    `0.0${sentinels.seconds}`,
  ]);
  assert.deepEqual(
    label({ at: 1, duration: null, turn: null, matched: true }),
    [sentinels.label, sentinels.unmeasured, sentinels.noTurn],
  );
  assert.deepEqual(label({ at: 1, duration: null, turn }), [
    sentinels.label,
    sentinels.unmeasured,
  ]);
  assert.deepEqual(
    label({
      at: 1,
      duration: 300_000,
      turn: null,
      paused: true,
      matched: true,
    }),
    [
      sentinels.label,
      `300.0${sentinels.seconds}`,
      sentinels.paused,
      sentinels.noTurn,
    ],
    "a paused window says so before it says nothing was recorded",
  );

  // The two shapes an empty window comes in are two different sentences, and
  // which one is chosen is the whole of the fix: a window a transcript could
  // have named and did not is a fact about the interview, and a window nothing
  // could have named is a fact about the recording. Asserted as a pair, because
  // a renderer that reached for one word for both would pass either half alone.
  assert.deepEqual(
    label({ at: 1, duration: 4200, turn: null, matched: true }),
    [sentinels.label, `4.2${sentinels.seconds}`, sentinels.noTurn],
    "a window that could be named and was not says nothing was recorded",
  );
  assert.deepEqual(
    label({ at: 1, duration: 4200, turn: null, matched: false }),
    [sentinels.label, `4.2${sentinels.seconds}`, sentinels.unmatchedTurn],
    "a window nothing could have named says that instead",
  );
});

test("a turn recorded after the interviewer moved on still closes its window", () => {
  // Two independent deliveries. `recordAvatarState` fires on the agent's state
  // attribute and `consumeTranscript` records the turn only when its text stream
  // finishes, so the row saying what the candidate said routinely lands after
  // the row saying the interviewer had moved on. Attributing only inside the
  // window printed "no transcript in this window" beside ordinary answered
  // questions, which is the one wrong statement this panel can make: every other
  // caveat is a number withheld, and that one is a claim about the record.
  const windows = responseWindows([
    avatar(500, "speaking"),
    avatar(1000, "listening", 0),
    avatar(4000, "thinking"),
    said(4200, "you", "a hash map", 0),
    avatar(4500, "speaking"),
  ]);
  assert.equal(windows.length, 1);
  assert.equal(
    windows[0].duration,
    3000,
    "the duration is still the two avatar rows",
  );
  assert.equal(windows[0].turn.text, "a hash map");

  // That a turn cannot reach back past a question the interviewer has since
  // asked is the same fixture as "a response window holding no candidate turn is
  // kept with a null turn" above, and is asserted there.

  // The interviewer's own line after a window closed is still not the
  // candidate's.
  const theirs = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    avatar(1000, "thinking"),
    said(2000, "interviewer", "let me rephrase"),
  ]);
  assert.equal(theirs[0].turn, null);

  const legacy = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    avatar(1000, "thinking"),
    said(2000, "you", "goodbye"),
  ]);
  assert.equal(
    legacy[0].turn,
    null,
    "a markerless row after the close is ambiguous",
  );
});

test("a delayed turn is matched by when its stream started", () => {
  const events = [
    avatar(0, "speaking"),
    avatar(1000, "listening", 0),
    avatar(5000, "speaking"),
    avatar(6000, "listening", 1),
    said(7000, "you", "the first answer", 0),
    avatar(8000, "speaking"),
  ];
  assert.deepEqual(
    responseWindows(events).map((span) => span.turn?.text ?? null),
    ["the first answer", null],
  );

  events[4] = {
    kind: "transcript",
    at: 7000,
    payload: { speaker: "you", text: "legacy" },
  };
  assert.deepEqual(
    responseWindows(events).map((span) => span.turn?.text ?? null),
    [null, null],
    "an old multi-window replay does not guess which question a late row answered",
  );

  events[4] = said(7000, "you", "the first answer", 0);
  events.splice(0, 2);
  assert.deepEqual(
    responseWindows(events).map((span) => span.turn?.text ?? null),
    [null],
    "a missing earlier window cannot shift its transcript onto the next visible one",
  );
});

test("windows are computed from the states the server actually publishes", () => {
  // The whole feature once rested on a state nothing emitted: a window that
  // closed only on `thinking` never closed while the server published nothing
  // but `listening` and `speaking`, so a real interview drew exactly one row
  // reading "duration not recorded" however many questions it contained.
  // `src/livekit.rs` now publishes `thinking` too, but only for a reply that has
  // gone a few seconds without starting, so most windows still close on
  // `speaking`. This fixture is the sequence a real recording holds, one slow
  // reply included, and it must contain only states the server sends.
  const recorded = [
    avatar(0, "listening"),
    avatar(1000, "speaking"),
    avatar(20_000, "listening"),
    said(45_000, "you", "linear"),
    avatar(47_000, "speaking"),
    avatar(60_000, "listening", 1),
    said(70_000, "you", "a hash map", 1),
    avatar(74_000, "thinking"),
    avatar(80_000, "speaking"),
  ];
  // Read out of the server rather than asserted of the fixture. A check that
  // `recorded` holds no `thinking` cannot fail from any change to
  // `src/livekit.rs`, so it would not have caught the bug it was written after:
  // the browser paired on a state the server never publishes, and every fixture
  // in this file fed it. This is the cross-language pin `INTEGRITY_DETAIL_MAX`
  // already uses in the other direction, and it fails the day a third state is
  // declared without `responseWindows` being taught what it means.
  const livekit = livekitSource();
  // Anchored loosely enough to catch a third state however it is declared: a
  // pattern that only matched the exact current spelling would fail open on a
  // `pub const`, which is the direction a pin must never fail.
  const declared = [
    ...livekit.matchAll(/const\s+(AGENT_STATE_\w+)\s*:\s*&str\s*=\s*"(\w+)"/g),
  ];
  const published = new Set(declared.map((match) => match[2]));
  assert.deepEqual(published, new Set(["listening", "speaking", "thinking"]));
  // And nothing publishes a state that is not one of those constants. Matched
  // across newlines and past a trailing comma, because rustfmt wraps a long call
  // and this file already contains one wrapped that way: a pattern requiring the
  // close paren on the same line matched no wrapped call at all, so a fourth
  // state added in the shape the formatter produces failed this open.
  const publishes = [
    ...livekit.matchAll(/(?<!fn )set_agent_state\(([^{};]*?)\)\s*;/g),
  ].map((match) =>
    match[1]
      .split(",")
      .map((argument) => argument.trim())
      .filter(Boolean)
      .at(-1),
  );
  assert.ok(
    publishes.length >= declared.length,
    `only ${publishes.length} publishes found`,
  );
  assert.deepEqual(
    new Set(publishes),
    new Set(declared.map((match) => match[1])),
    "every publish names one of the declared constants",
  );
  for (const state of published) {
    assert.ok(
      recorded.some((event) => event.payload?.state === state),
      `the fixture has to exercise ${state}, which is a state the server sends`,
    );
  }
  assert.ok(
    !recorded.some(
      (event) => !published.has(event.payload?.state ?? "listening"),
    ),
    "and only states the server sends, which is the property this test exists for",
  );
  assert.deepEqual(
    responseWindows(recorded).map((span) => [
      span.at,
      span.duration,
      span.turn?.text ?? null,
    ]),
    [
      [20_000, 27_000, "linear"],
      [60_000, 14_000, "a hash map"],
    ],
    "one window per question, each with a duration and the answer that closed it",
  );

  // `thinking` closes a window earlier than the reply would: the difference is
  // the model round trip that closing on `speaking` puts inside the number.
  assert.equal(
    responseWindows([
      avatar(0, "speaking"),
      avatar(1000, "listening"),
      avatar(3000, "thinking"),
      avatar(5000, "speaking"),
    ])[0].duration,
    2000,
    "whichever close comes first is the one that counts",
  );
});

test("no window opens before the interviewer has been heard speaking", () => {
  // `updateAgentState` in web/interview.js runs on first sight of the agent
  // participant and records `published || "listening"`, so the first `avatar`
  // row of almost every real interview is a `listening` written before a
  // question exists. Opened on, it swallowed the greeting and the first
  // question and reported the interviewer's own speech as elapsed response
  // time, which is the one number on this panel a reviewer would act on.
  const greeting = responseWindows([
    avatar(0, "listening"),
    avatar(1000, "speaking"),
    avatar(60_000, "listening"),
    said(64_000, "you", "a hash map"),
    avatar(65_000, "thinking"),
  ]);
  assert.equal(
    greeting.length,
    1,
    "the connect-time listening is not a question ending",
  );
  assert.equal(greeting[0].at, 60_000);
  assert.equal(
    greeting[0].duration,
    5000,
    "and the greeting is not part of the answer",
  );

  // An interviewer that never speaks leaves nothing to measure a gap after,
  // however many states it publishes.
  assert.deepEqual(responseWindows([avatar(0, "listening")]), []);
  assert.deepEqual(
    responseWindows([
      avatar(0, "listening"),
      avatar(1, "thinking"),
      avatar(2, "listening"),
    ]),
    [],
  );

  // The previous row, not a latch. An earlier version remembered only that the
  // interviewer had spoken at some point, which admitted the `listening` after a
  // `thinking`: the interviewer thought, said nothing, and went back to waiting,
  // and a window opened in front of a question nobody asked. These two sequences
  // differ only in that row and have to differ in their answer, which is exactly
  // what a latch cannot do and why one is not used.
  const asked = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    avatar(200, "thinking"),
    avatar(300, "speaking"),
    avatar(400, "listening"),
    avatar(500, "speaking"),
  ]);
  assert.deepEqual(
    asked.map((span) => [span.at, span.duration]),
    [
      [100, 100],
      [400, 100],
    ],
    "each listening follows a speaking, so each is a question ending",
  );
  const unasked = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    avatar(200, "thinking"),
    avatar(400, "listening"),
    avatar(500, "speaking"),
  ]);
  assert.deepEqual(
    unasked.map((span) => [span.at, span.duration]),
    [[100, 100]],
    "and the one that follows a thinking is not",
  );
});

test("a window the interview was paused during says so", () => {
  // While the interview page had a Pause button it recorded a `lifecycle`
  // paused row, so the gap was visible rather than passing as thinking time,
  // and saved recordings keep those rows (docs/recording-contract.md). The
  // response window is exactly the thing it would otherwise pass as,
  // and a five-minute break rendered as a five-minute silence is the one reading
  // on this panel that misleads a reviewer outright.
  // Paused during the candidate's own turn, which is the ordinary case: no
  // `avatar` row is written at all and the open window simply runs through it.
  const during = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    life(1000, "paused"),
    life(200_000, "resumed"),
    avatar(201_000, "speaking"),
  ]);
  assert.equal(during.length, 1);
  assert.equal(during[0].paused, true);
  assert.equal(
    during[0].duration,
    200_900,
    "the duration is not shortened, it is explained",
  );

  // Paused while the interviewer is mid-turn: src/livekit.rs published
  // `listening`, so the window this opens is the break itself. The two rows are
  // written by two different sides and either can land first, so both orders
  // have to mark it.
  for (const order of [
    [life(1000, "paused"), avatar(1100, "listening")],
    [avatar(1000, "listening"), life(1100, "paused")],
  ]) {
    const windows = responseWindows([
      avatar(0, "speaking"),
      ...order,
      avatar(300_000, "speaking"),
    ]);
    assert.equal(windows.length, 1);
    assert.equal(
      windows[0].paused,
      true,
      JSON.stringify(order.map((row) => row.kind)),
    );
  }

  // A window after the resume is not marked, or every window after the first
  // break would carry it.
  const after = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    life(1000, "paused"),
    life(2000, "resumed"),
    avatar(3000, "speaking"),
    avatar(4000, "listening"),
    avatar(5000, "speaking"),
  ]);
  assert.deepEqual(
    after.map((span) => span.paused),
    [true, false],
  );

  // A lifecycle row that is not a pause changes nothing, and there are several:
  // started, round_transition, rounds_final, ended.
  const other = responseWindows([
    avatar(0, "speaking"),
    avatar(100, "listening"),
    life(1000, "round_transition"),
    avatar(2000, "speaking"),
  ]);
  assert.equal(other[0].paused, false);
});

test("the interview ending is not a question, and a lost resume is not the rest of the interview", () => {
  // `send_wrap_up_and_wait` in src/livekit.rs finishes by setting `listening`
  // again, and the browser keeps recording past `ended` to write the final
  // rounds. Without stopping at `ended`, every timed-out interview finished with
  // a window opened by the goodbye and closed by nothing, rendered as an
  // interview that stopped mid-answer.
  const wrapped = responseWindows([
    avatar(0, "speaking"),
    avatar(1000, "listening"),
    avatar(2000, "speaking"),
    life(3000, "ended"),
    avatar(4000, "speaking"),
    avatar(5000, "listening"),
    life(6000, "rounds_final"),
  ]);
  assert.deepEqual(
    wrapped.map((span) => [span.at, span.duration]),
    [[1000, 1000]],
    "the goodbye opens nothing and the rows after it are not read",
  );

  // A dropped batch can take the `resumed` row with it. Marking every window
  // after it as paused would spread one lost row across the whole interview, and
  // that mark is the only affirmative claim this panel makes. The interviewer
  // speaking is what bounds it: `watch_prompt` returned nothing while paused and
  // `handle_gemini_event` dropped every audio event then, so there was no path
  // from a paused interview to a `speaking` row.
  const lost = responseWindows([
    avatar(0, "speaking"),
    avatar(10_000, "listening"),
    life(11_000, "paused"),
    avatar(61_000, "speaking"),
    avatar(70_000, "listening"),
    avatar(80_000, "speaking"),
  ]);
  assert.deepEqual(
    lost.map((span) => span.paused),
    [true, false],
    "the window that saw the pause is marked and the interview after it is not",
  );
});

// The reason ladder has four arms and only two were driven. These two carry the
// outages a candidate can act on, and each is a distinct sentence: a provider
// with no session capacity left is not the same problem as a microphone that
// never got published, and telling somebody the wrong one sends them to fix
// the wrong thing.
test("each provider outage names its own cause", () => {
  const reason = (detail) => providerUiState("degraded", detail).message;
  const distinct = new Set();
  for (const [detail, pattern] of [
    ["429 Too Many Requests", /busy or rate limited/],
    ["RESOURCE_EXHAUSTED: quota exceeded", /no available session capacity/],
    [
      "insufficient connection minutes remaining",
      /no available session capacity/,
    ],
    ["failed to publish microphone track", /microphone could not be connected/],
    ["ECONNREFUSED", /could not be reached/],
  ]) {
    assert.match(reason(detail), pattern, detail);
    distinct.add(reason(detail));
  }
  assert.equal(distinct.size, 4, "four causes, four sentences");

  // Ordered, and the order is a claim: rate limiting is reported ahead of quota
  // because a detail naming both is a busy provider, not an exhausted account.
  assert.match(reason("429: quota exceeded"), /busy or rate limited/);
  assert.match(
    reason("quota exceeded while publishing microphone"),
    /no available session capacity/,
  );
  // Matched case-insensitively, because the provider's wording is not ours.
  assert.match(reason("QUOTA EXCEEDED"), /no available session capacity/);
});

// An agent-supplied severity reaches the report card as a CSS class name, so
// the allowlist is what stops a report styling itself. Every fixture in the
// suite used "high" or "info", so the allowlist could have been deleted.
test("a severity the report card cannot style is read as info", () => {
  const severities = (events) =>
    sanitizeReport({
      decision: "HIRE",
      integrityEvents: events,
    }).integrityEvents.map((event) => event.severity);
  assert.deepEqual(
    severities([
      { type: "A", severity: "info" },
      { type: "B", severity: "warning" },
      { type: "C", severity: "high" },
      { type: "D", severity: "critical" },
    ]),
    ["info", "warning", "high", "critical"],
    "all four styleable severities survive",
  );

  assert.deepEqual(
    severities([
      { type: "A", severity: "catastrophic" },
      { type: "B", severity: 'critical" onload="alert(1)' },
      { type: "C", severity: "INFO" },
      { type: "D", severity: 3 },
      { type: "E", severity: null },
      { type: "F" },
    ]),
    ["info", "info", "info", "info", "info", "info"],
  );
});

// The two clamps beside it, on the same row. `durationMs` is rendered as a
// number of seconds a reviewer reads, and `seq` indexes the hash chain.
test("an integrity row cannot carry an unbounded duration or sequence", () => {
  const [row] = sanitizeReport({
    decision: "HIRE",
    integrityEvents: [{ type: "A", durationMs: 999_999_999_999, seq: -5 }],
  }).integrityEvents;
  assert.equal(row.durationMs, 86_400_000, "a day is the ceiling");
  assert.equal(
    row.seq,
    0,
    "a negative sequence is not a position in the chain",
  );

  const [negative] = sanitizeReport({
    decision: "HIRE",
    integrityEvents: [{ type: "A", durationMs: -1, seq: 4.9 }],
  }).integrityEvents;
  assert.equal(
    negative.durationMs,
    0,
    "an event cannot have lasted less than no time",
  );
  assert.equal(
    negative.seq,
    4,
    "a fractional sequence is truncated, not rounded up",
  );
});

// The cap on the list itself. The existing test for it supplies 64 invalid rows
// and one valid one, and the filter removes the invalid rows before the slice
// runs -- so the slice has never actually trimmed anything.
test("more integrity rows than the report holds are trimmed to the cap", () => {
  const many = Array.from({ length: MAX_INTEGRITY_ROWS + 20 }, (_, index) => ({
    type: "CAMERA_STOPPED",
    at: "00:01",
    severity: "high",
    source: "camera",
    seq: index,
  }));
  const kept = sanitizeReport({
    decision: "HIRE",
    integrityEvents: many,
  }).integrityEvents;
  assert.equal(kept.length, MAX_INTEGRITY_ROWS);
  // The head is kept, not the tail: the chain is read from its start.
  assert.deepEqual(
    kept.map((event) => event.seq),
    [...Array(MAX_INTEGRITY_ROWS).keys()],
  );
});

test("requested thinking time marks response windows until a release or interviewer speech", () => {
  const avatar = (at, state) => ({ kind: "avatar", at, payload: { state } });
  const life = (at, state) => ({ kind: "lifecycle", at, payload: { state } });
  // No pause anywhere: the marks can only come from the thinking rows.
  const windows = responseWindows([
    avatar(0, "speaking"),
    avatar(1, "listening"),
    life(2, "thinking_started"),
    avatar(3, "speaking"),
    avatar(4, "listening"),
    life(5, "thinking_started"),
    life(6, "thinking_ended"),
    avatar(7, "speaking"),
    avatar(8, "listening"),
    avatar(9, "speaking"),
  ]);
  assert.deepEqual(
    windows.map((window) => window.paused),
    [true, true, false],
  );
});

test("report retries are claimed once and every copy receives a receipt", async () => {
  const { claimReport, reportReceipt, reportReceiptPayload } =
    await import("../../web/lib.js");
  const received = new Set();
  const packet = new TextEncoder().encode(JSON.stringify({ codingScore: 80 }));
  // Synchronous, so the page decides before its first await.
  assert.equal(claimReport(packet, received), true);
  assert.equal(claimReport(packet, received), false);
  const receipt = await reportReceipt(packet);
  assert.deepEqual(receipt, reportReceiptPayload(receipt.deliveryId));
  assert.deepEqual(await reportReceipt(packet), receipt);
  const { createHash } = await import("node:crypto");
  assert.equal(
    receipt.deliveryId,
    createHash("sha256").update(packet).digest("hex"),
  );
});

test("concurrent report retries publish receipts and render once even when a receipt throws", async (t) => {
  const { claimReport, receiveReportDelivery } =
    await import("../../web/lib.js");
  const delays = [];
  const originalTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    delays.push(delay);
    return originalTimeout(callback, delay, ...args);
  });
  const packet = new TextEncoder().encode('{"codingScore":80}');
  const received = new Set();
  let receipts = 0;
  let renders = 0;
  const publish = () => {
    receipts++;
    throw new Error("disconnected");
  };
  const render = (bytes) => {
    assert.equal(bytes, packet);
    renders++;
  };
  await Promise.all([
    receiveReportDelivery(
      packet,
      claimReport(packet, received),
      publish,
      render,
    ),
    receiveReportDelivery(
      packet,
      claimReport(packet, received),
      publish,
      render,
    ),
  ]);
  assert.equal(receipts, 2);
  assert.equal(renders, 1);
  assert.deepEqual(delays, [1000, 1000]);
});

test(
  "a stalled receipt cannot keep a delivered report off screen",
  { timeout: 3000 },
  async () => {
    const { receiveReportDelivery } = await import("../../web/lib.js");
    let displayed = false;
    let published = false;
    let flushed = null;
    await receiveReportDelivery(
      new TextEncoder().encode('{"codingScore":80}'),
      true,
      () => {
        published = true;
        return new Promise(() => {});
      },
      (_bytes, receipt) => {
        // Drawn before the receipt has even been handed to the room.
        assert.equal(published, false);
        displayed = true;
        flushed = receipt;
      },
    );
    assert.equal(displayed, true);
    assert.equal(published, true);
    // The disconnect waits on this, and a stalled publish must not hold it.
    assert.equal(await flushed, undefined);
  },
);

test(
  "a hash that never finishes holds neither the report nor the disconnect",
  { timeout: 3000 },
  async (t) => {
    const { receiveReportDelivery } = await import("../../web/lib.js");
    t.mock.method(crypto.subtle, "digest", () => new Promise(() => {}));
    let flushed = null;
    let published = false;
    await receiveReportDelivery(
      new TextEncoder().encode('{"codingScore":80}'),
      true,
      () => {
        published = true;
      },
      (_bytes, receipt) => {
        flushed = receipt;
      },
    );
    assert.notEqual(flushed, null);
    assert.equal(await flushed, undefined);
    assert.equal(published, false);
  },
);

test("an agent report leaves the room only after its receipt had its chance", () => {
  const receive = functionBody(read("web/interview.js"), "receiveReport");
  // Disconnecting, Done and the render-failure exits all drop a receipt
  // still leaving.
  assert.doesNotMatch(receive, /\.disconnect\b/);
  assert.equal(receive.match(/detachRoom\(\{ after: flushed \}\)/g)?.length, 2);
  // Each pair is found before it is ordered, since a missing string's -1
  // would otherwise sort first and pass.
  for (const [first, then] of [
    ["Promise.all([saving, flushed])", "renderReportSaveStatus("],
    ["await flushed;", "reportRenderFailed("],
  ]) {
    const at = receive.indexOf(first);
    assert.ok(at !== -1, first);
    assert.ok(receive.indexOf(then, at) !== -1, `${then} after ${first}`);
  }
});

test("a retry is recognised whether or not each copy could be hashed", async (t) => {
  const { claimReport, receiveReportDelivery } =
    await import("../../web/lib.js");
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  // Hashing never works, or fails for the first copy only.
  for (const hashes of [() => false, (call) => call > 0]) {
    let calls = 0;
    const mock = t.mock.method(crypto.subtle, "digest", async (...args) => {
      if (!hashes(calls++)) throw new Error("unavailable");
      return digest(...args);
    });
    const packet = new TextEncoder().encode('{"codingScore":80}');
    const received = new Set();
    let receipts = 0;
    let renders = 0;
    for (let copy = 0; copy < 2; copy++) {
      await receiveReportDelivery(
        packet,
        claimReport(packet, received),
        () => receipts++,
        () => renders++,
      );
    }
    mock.mock.restore();
    assert.equal(calls, 2);
    assert.equal(renders, 1);
    assert.equal(receipts, hashes(0) + hashes(1));
  }
});

test("only the first report copy claims the page, before its receipt is handed off", () => {
  const connect = functionBody(read("web/interview.js"), "connectLiveKit");
  const accepted = connect.indexOf(
    "if (!acceptsReport(topic, participant)) return;",
  );
  const claim = connect.indexOf(
    "const first = claimReport(payload, receivedReports);",
    accepted,
  );
  // A page already showing a report draws nothing more, so it claims nothing.
  const guarded = connect.indexOf(
    'if (first && state.phase !== "report") {',
    claim,
  );
  const handoff = connect.indexOf("await receiveReportDelivery(", guarded);
  assert.ok(accepted >= 0 && claim > accepted && guarded > claim);
  // Everything that hides the ways out sits inside the first-copy branch.
  const branch = connect.slice(
    guarded,
    connect.indexOf("\n      }\n", guarded),
  );
  for (const step of [
    "state.reportReceiving = true;",
    "nodes.forceReport.hidden = true;",
    "nodes.leaveRoom.hidden = true;",
    "stopEndingEscape();",
  ]) {
    assert.ok(branch.includes(step), step);
    assert.equal(
      connect.indexOf(step, accepted),
      connect.indexOf(step, guarded),
    );
  }
  assert.ok(branch.length < handoff - guarded);
  assert.match(
    connect.slice(handoff),
    /^await receiveReportDelivery\(\s*payload,\s*first,/,
  );
});

test("an arriving report holds the offline summary and leaving until it fails to draw", async () => {
  const { runInNewContext } = await import("node:vm");
  const page = read("web/interview.js");
  const state = { phase: "ending", reportReceiving: true };
  let navigated = false;
  const context = {
    state,
    window: {
      location: {
        set href(_value) {
          navigated = true;
        },
      },
    },
  };
  runInNewContext(
    `${functionBody(page, "showReport")}\n}\n` +
      `${functionBody(page, "leaveRoom")}\n}\n` +
      "void showReport(); leaveRoom();",
    context,
  );
  assert.equal(state.phase, "ending");
  assert.equal(navigated, false);
  const failed = functionBody(page, "reportRenderFailed");
  assert.match(failed, /state\.reportReceiving = false;/);
});

test("an accepted report prevents a later End click from changing replay provenance", async () => {
  const { runInNewContext } = await import("node:vm");
  const page = read("web/interview.js");
  const state = { phase: "live", reportReceiving: true };
  runInNewContext(
    functionBody(page, "endInterview") +
      '\n}\nendInterview("candidate_ended");',
    { state },
  );
  assert.equal(state.phase, "live");
});

test("interviewer reconnect reasons use bounded wording and optional estimates", () => {
  const generic = providerUiState("interviewer_reconnecting").message;
  for (const message of [
    {},
    { reason: "unknown", waitSeconds: 42 },
    { reason: "secret provider body" },
    { reason: "toString" },
    { reason: "__proto__" },
  ]) {
    assert.equal(interviewerReconnectMessage(message), generic);
  }
  assert.match(
    interviewerReconnectMessage({ reason: "quota", waitSeconds: 42 }),
    /rate limited.*about 42 seconds/,
  );
  assert.match(
    interviewerReconnectMessage({ reason: "retrying", waitSeconds: 2 }),
    /could not be reached.*about 2 seconds/,
  );
  assert.match(
    interviewerReconnectMessage({ reason: "quota", waitSeconds: 1 }),
    /about 1 second\./,
  );
  assert.match(
    interviewerReconnectMessage({ reason: "quota", waitSeconds: 119 }),
    /about 119 seconds\./,
  );
  assert.match(
    interviewerReconnectMessage({ reason: "quota", waitSeconds: 3601 }),
    /about 61 minutes\./,
  );
  // The attempt after the wait carries the reason and no estimate.
  const attempting = interviewerReconnectMessage({ reason: "retrying" });
  assert.match(attempting, /could not be reached/);
  assert.doesNotMatch(attempting, /seconds?\b/);
  assert.notEqual(attempting, generic);
  for (const waitSeconds of [
    undefined,
    null,
    "42",
    -1,
    0,
    1.5,
    Infinity,
    Number.MAX_VALUE,
  ]) {
    assert.doesNotMatch(
      interviewerReconnectMessage({ reason: "quota", waitSeconds }),
      /seconds/,
    );
  }
});

test("startup errors name only classified provider reasons", () => {
  for (const [reason, expected] of [
    ["billing", /billing or credit/],
    ["quota", /quota or rate limit/],
    ["credentials", /API credentials/],
    ["refused", /refused this Live request/],
  ]) {
    const text = interviewerReconnectMessage({ startup: "failed", reason });
    assert.match(text, expected);
    assert.match(text, /timer has not started/);
    assert.doesNotMatch(text, /Retrying in/);
  }
  for (const reason of [
    undefined,
    "1011",
    "503",
    "secret provider body",
    "__proto__",
    "toString",
  ]) {
    const text = interviewerReconnectMessage({ startup: "failed", reason });
    assert.match(text, /did not become ready, and no cause was reported/);
    assert.doesNotMatch(text, /Gemini|billing|quota|secret provider body/);
  }
});

// The reasons are spelled once in Rust and once in the causes table here, and
// the notice travels from the agent, so no generated fixture pairs them. Read
// what the agent can send, so a reason renamed on one side falls back loudly.
test("every startup failure reason the agent can send has its own wording", () => {
  const startup = readFileSync(
    new URL("../../src/gemini/startup.rs", import.meta.url),
    "utf8",
  );
  const classifier = startup.slice(
    startup.indexOf("pub(crate) fn startup_failure_reason"),
  );
  const body = classifier.slice(0, classifier.indexOf("\n}\n"));
  const reasons = new Set(
    [...body.matchAll(/"([a-z]+)"/g)].map((match) => match[1]),
  );
  const readiness = readFileSync(
    new URL("../../src/livekit/startup/readiness.rs", import.meta.url),
    "utf8",
  );
  assert.match(readiness, /"delivery"/);
  reasons.add("delivery");
  assert.ok(reasons.has("unavailable"), `found ${[...reasons]}`);
  assert.ok(reasons.size >= 6, `found ${[...reasons]}`);
  for (const reason of reasons) {
    const text = interviewerReconnectMessage({ startup: "failed", reason });
    if (reason === "unavailable") assert.match(text, /no cause was reported/);
    else assert.doesNotMatch(text, /no cause was reported/, reason);
  }
});

// Each side was tested against a hand-written copy of the other, so a reason
// renamed in either place passed both and showed the generic banner.
test("every reconnect reason the agent can send has its own wording", () => {
  const source = readFileSync(
    new URL("../../src/livekit.rs", import.meta.url),
    "utf8",
  );
  const reasons = [
    ...source.matchAll(/^const RECONNECT_[A-Z_]+: &str = "([a-z_]+)";$/gm),
  ].map((match) => match[1]);
  assert.ok(reasons.length >= 2, `found ${reasons}`);
  const generic = providerUiState("interviewer_reconnecting").message;
  for (const reason of reasons) {
    assert.notEqual(interviewerReconnectMessage({ reason }), generic, reason);
  }
});

test("interviewer provenance survives report migration and storage without invented defaults", () => {
  for (const reportSchemaVersion of [2, 3, 4]) {
    for (const incomplete of [false, true]) {
      const raw = {
        interviewContract: { ...ACTIVE_CONTRACT, reportSchemaVersion },
        incomplete,
        codingScore: 72,
        interviewerVoice: "Zephyr",
        interviewerAccent: "British",
      };
      const report = sanitizeReport(raw);
      const stored = sanitizeReport(JSON.parse(JSON.stringify(report)));
      assert.equal(stored.interviewerVoice, "Zephyr");
      assert.equal(stored.interviewerAccent, "British");
      assert.deepEqual(stored.interviewContract, raw.interviewContract);
      if (!incomplete) assert.equal(stored.codingScore, 72);
    }
  }
  for (const raw of [
    {},
    {
      interviewContract: {
        ...ACTIVE_CONTRACT,
        reportSchemaVersion: 2,
        bundleVersion: 30,
      },
    },
    { interviewerVoice: "Random", interviewerAccent: "Random" },
    { interviewerVoice: " Random", interviewerAccent: "Random " },
    { interviewerVoice: "\tRandom\n", interviewerAccent: " Random " },
    { interviewerVoice: "", interviewerAccent: "" },
    { interviewerVoice: "   ", interviewerAccent: "   " },
    { interviewerVoice: null, interviewerAccent: [] },
  ]) {
    const report = sanitizeReport(raw);
    assert.equal(report.interviewerVoice, undefined);
    assert.equal(report.interviewerAccent, undefined);
  }
  for (const interviewerAccent of [
    "Default",
    "American",
    "British",
    "Australian",
    "Canadian",
    "Indian",
  ]) {
    assert.equal(
      sanitizeReport({ interviewerAccent }).interviewerAccent,
      interviewerAccent,
    );
  }
  assert.equal(
    sanitizeReport({ interviewerVoice: "Puck Voice" }).interviewerVoice,
    "Puck Voice",
  );
  const newlyNamed = sanitizeReport({
    interviewerVoice: "Default",
    interviewerAccent: "Irish",
  });
  assert.equal(newlyNamed.interviewerVoice, "Default");
  assert.equal(newlyNamed.interviewerAccent, "Irish");
  const padded = sanitizeReport({
    interviewerVoice: " Puck ",
    interviewerAccent: " British ",
  });
  assert.equal(padded.interviewerVoice, "Puck");
  assert.equal(padded.interviewerAccent, "British");
  assert.equal(
    sanitizeReport({ interviewerVoice: "a".repeat(200) }).interviewerVoice
      .length,
    128,
  );
  assert.equal(
    sanitizeReport({ interviewerAccent: "a".repeat(200) }).interviewerAccent
      .length,
    128,
  );
});

test("unclear lines are clipped to 600 UTF-8 bytes with an ellipsis", () => {
  const bytes = (text) => new TextEncoder().encode(text).length;
  const exact = "x".repeat(600);
  const [ascii, cjk, whole, short] = unclearLinesOf([
    "x".repeat(5000),
    "\u6e2c".repeat(1000),
    exact,
    "Go on.",
  ]);
  for (const clipped of [ascii, cjk]) {
    assert.ok(bytes(clipped) <= 600);
    assert.ok(bytes(clipped) > 590);
    assert.ok(clipped.endsWith("\u2026"));
  }
  assert.equal(whole, exact);
  assert.equal(short, "Go on.");
});

/// A banner board over a fake clock, recording what it paints.
function bannerBoard() {
  const ranks = { notice: 0, high: 2, low: 1 };
  const painted = [];
  const timers = new Map();
  let nextTimer = 1;
  const board = createBannerBoard({
    ranks,
    notice: "notice",
    noticeMs: 10,
    paint: (top, text) => painted.push([top, text]),
    setTimer: (fn, ms) => {
      timers.set(nextTimer, { fn, ms });
      return nextTimer++;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const fire = () => {
    const [id, timer] = [...timers][0];
    timers.delete(id);
    timer.fn();
  };
  return { board, painted, timers, fire, shown: () => painted.at(-1) };
}

test("the banner shows the highest owner and falls back as owners clear", () => {
  const { board, shown } = bannerBoard();
  board.set("low", "low text");
  assert.deepEqual(shown(), ["low", "low text"]);
  board.set("high", "high text");
  assert.deepEqual(shown(), ["high", "high text"]);
  board.set("high", "");
  assert.deepEqual(shown(), ["low", "low text"]);
  board.set("low", "");
  assert.deepEqual(shown(), [undefined, ""]);
});

test("the notice is shown once and cleared by its own clock", () => {
  const { board, painted, timers, fire, shown } = bannerBoard();
  board.set("notice", "avatar off");
  assert.deepEqual(shown(), ["notice", "avatar off"]);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 10);
  fire();
  assert.deepEqual(shown(), [undefined, ""]);
  // A higher owner raised and cleared afterwards does not bring it back.
  board.set("high", "high text");
  board.set("high", "");
  assert.deepEqual(shown(), [undefined, ""]);
  assert.equal(
    painted.filter(([, text]) => text === "avatar off").length,
    1,
    "painted once",
  );
});

test("a notice raised behind a higher owner waits and starts its clock when shown", () => {
  const { board, timers, shown } = bannerBoard();
  board.set("high", "high text");
  board.set("notice", "avatar off");
  assert.deepEqual(shown(), ["high", "high text"]);
  assert.equal(timers.size, 0, "no clock runs while it is covered");
  board.set("high", "");
  assert.deepEqual(shown(), ["notice", "avatar off"]);
  assert.equal(timers.size, 1);
});

test("a notice covered after it was shown is dropped, not brought back", () => {
  const { board, timers, shown } = bannerBoard();
  board.set("notice", "avatar off");
  board.set("low", "low text");
  assert.deepEqual(shown(), ["low", "low text"]);
  assert.equal(timers.size, 0, "its clock is cancelled");
  board.set("low", "");
  assert.deepEqual(shown(), [undefined, ""]);
});

test("a repeated clear of another owner leaves the notice and its clock alone", () => {
  const { board, timers, shown } = bannerBoard();
  board.set("notice", "avatar off");
  const [id] = [...timers.keys()];
  board.set("low", "");
  board.set("high", "");
  assert.deepEqual(shown(), ["notice", "avatar off"]);
  assert.deepEqual([...timers.keys()], [id], "the same clock, not a new one");
});

test("every practice checker accepts a correct answer and rejects a wrong one", () => {
  const { checks } = JSON.parse(
    readFileSync(
      new URL("../fixtures/answer-checks.json", import.meta.url),
      "utf8",
    ),
  );
  // The checkers a judge may name are the ones the server's validator lets
  // through; a new one there has to bring its case here.
  const validation = readFileSync(
    new URL("../../src/tasks/validation.rs", import.meta.url),
    "utf8",
  );
  const allowed = validation
    .slice(validation.indexOf("Some(", validation.indexOf('judge["checker"]')))
    .split("unsupported practice checker")[0]
    .match(/"([\w-]+)"/g)
    .map((quoted) => quoted.slice(1, -1));
  assert.deepEqual(
    checks.map((check) => check.checker).sort(),
    [...allowed].sort(),
  );
  for (const check of checks) {
    const spec = check.checker === "exact" ? {} : { checker: check.checker };
    const row = { input: check.input, expected: check.expected };
    assert.equal(checkAnswer(spec, row, check.expected), true, check.checker);
    assert.equal(checkAnswer(spec, row, check.accept), true, check.checker);
    assert.equal(checkAnswer(spec, row, check.reject), false, check.checker);
  }
});

test("a claimed answer gets the page's verdict on every shared edge case", () => {
  // The same rows drive Problem::judge_claim in tests/unit/agent/problems.rs.
  const { parity } = JSON.parse(
    readFileSync(
      new URL("../fixtures/answer-checks.json", import.meta.url),
      "utf8",
    ),
  );
  assert.ok(parity.length > 0);
  for (const row of parity) {
    const spec = row.checker === "exact" ? {} : { checker: row.checker };
    assert.equal(
      checkAnswer(
        spec,
        { input: row.input, expected: row.expected },
        row.claim,
      ),
      row.holds,
      `${row.checker}: ${row.why}`,
    );
  }
});
