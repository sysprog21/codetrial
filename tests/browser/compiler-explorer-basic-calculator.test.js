import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_EXPRESSION_LENGTH,
  evaluate as calculate,
} from "../../web/calculator.js";
import { judges } from "./compiler-explorer-fixture.js";

test("basic-calculator cases reject parsers without a unary minus", () => {
  // One parser for the wrong ones, which differ only in when a "-" that starts
  // a term is read as a sign, and in what that sign negates. `sign` sees the
  // character right after the minus, a space included. Two of them instead put
  // a 0 before each minus they take for a sign, and read every minus as binary.
  // web/calculator.js has no such switch, so it only checks the values below.
  const digit = (c) => c >= "0" && c <= "9";
  const evaluate = (
    text,
    { sign = () => false, rest = () => false, one = false } = {},
  ) => {
    let at = 0;
    const skip = () => {
      while (text[at] === " ") at += 1;
    };
    const term = () => {
      skip();
      if (text[at] === "-" && sign(text[at + 1])) {
        at += 1;
        if (one && digit(text[at])) return -Number(text[at++]);
        return rest(text[at]) ? -expression() : -term();
      }
      if (text[at] === "(") {
        at += 1;
        const value = expression();
        skip();
        if (text[at] !== ")") throw new Error(`no ")" at ${at}`);
        at += 1;
        return value;
      }
      const start = at;
      while (digit(text[at])) at += 1;
      if (at === start) throw new Error(`no number at ${start}`);
      return Number(text.slice(start, at));
    };
    const expression = () => {
      let value = term();
      skip();
      while (text[at] === "+" || text[at] === "-") {
        const op = text[at];
        at += 1;
        value = op === "+" ? value + term() : value - term();
        skip();
      }
      return value;
    };
    const value = expression();
    if (at !== text.length) throw new Error(`unread input at ${at}`);
    return value;
  };
  const byLabel = Object.fromEntries(
    judges["basic-calculator"].cases.map(({ label, input: [s], expected }) => [
      label,
      { s, expected },
    ]),
  );
  const run = (parse, s) => {
    try {
      return parse(s);
    } catch (error) {
      return error.message;
    }
  };
  // Each wrong parser must fail the cases in its first list and still read
  // those in its second, so setting its options any other way that changes
  // which built-in cases it gets right fails the test, and it stays the parser
  // its name says. Values compare with ===, so -0 and 0 are the same integer.
  for (const [name, parse, fails, reads] of [
    [
      "the binary-minus-only parser",
      (s) => evaluate(s),
      [
        "minus before a group",
        "minus inside a group",
        "space after a leading minus",
        "space before a minus inside a group",
      ],
      ["nested subtraction"],
    ],
    [
      "the parser that prepends 0 for a leading minus",
      (s) => evaluate(s.trim().startsWith("-") ? `0${s.trim()}` : s),
      ["minus inside a group", "space before a minus inside a group"],
      ["minus on the first number only"],
    ],
    [
      "the parser that reads a minus as a sign from the character before it",
      (s) => evaluate(s.replace(/(?<=^|\()-/g, "0-")),
      ["space before a minus inside a group"],
      ["minus inside a group", "minus on the first number only"],
    ],
    [
      "the parser whose minus negates the rest of the expression",
      (s) => evaluate(s, { sign: () => true, rest: () => true }),
      ["minus on the first number only", "number added after a negated group"],
      [
        "minus before a group",
        "space after a leading minus",
        "minus before a two-digit number",
      ],
    ],
    [
      "the parser whose minus before a group negates the rest",
      (s) => evaluate(s, { sign: () => true, rest: (c) => c === "(" }),
      ["number added after a negated group"],
      [
        "minus before a group",
        "minus on the first number only",
        "space after a leading minus",
        "minus before a two-digit number",
      ],
    ],
    [
      "the parser whose unary minus only precedes a number",
      (s) => evaluate(s, { sign: digit }),
      ["minus before a group", "space after a leading minus"],
      ["minus on the first number only", "minus before a two-digit number"],
    ],
    [
      "the parser whose unary minus must touch its operand",
      (s) => evaluate(s, { sign: (c) => c === "(" || digit(c) }),
      ["space after a leading minus"],
      [
        "minus on the first number only",
        "minus before a two-digit number",
        "number added after a negated group",
      ],
    ],
    [
      "the parser whose unary minus reads one digit",
      (s) => evaluate(s, { sign: () => true, one: true }),
      ["minus before a two-digit number"],
      [
        "minus on the first number only",
        "space after a leading minus",
        "number added after a negated group",
      ],
    ],
  ]) {
    for (const label of [...fails, ...reads])
      assert.ok(
        byLabel[label],
        `the built-in cases must keep "${label}" for ${name}`,
      );
    for (const label of fails)
      assert.ok(
        run(parse, byLabel[label].s) !== byLabel[label].expected,
        `"${label}" must reject ${name}`,
      );
    for (const label of reads) {
      const { s, expected } = byLabel[label];
      const read = run(parse, s);
      assert.ok(
        read === expected,
        `${name} must still read "${label}" as ${expected}, not ${read}`,
      );
    }
  }
  // The task workspace's calculator checks every expected value within its
  // MAX_EXPRESSION_LENGTH characters, and refuses an unclosed group or input
  // left unread. It also reads `*`, functions and a plus sign of its own,
  // which the contract leaves out, so each input is held to the contract's
  // characters first. The shared parser, with its minus always a sign, checks
  // every value too, so breaking it cannot reject every wrong one.
  // The calculator gives -0 for -(1-1), so values compare with ===.
  for (const { input, expected, label } of judges["basic-calculator"].cases) {
    assert.match(input[0], /^[\d ()+-]+$/, label);
    assert.doesNotMatch(input[0], /(^|[(+-]) *\+/, label);
    if (input[0].length <= MAX_EXPRESSION_LENGTH)
      assert.ok(calculate(input[0]) === expected, label);
    assert.ok(evaluate(input[0], { sign: () => true }) === expected, label);
  }
});
