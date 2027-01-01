import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "add-two-numbers";
// A chain holds its digits least significant first.
const value = (chain) => BigInt([...chain].reverse().join(""));
const chain = (n) => [...n.toString()].reverse().map((digit) => Number(digit));

// One carry-driven loop; `more` says whether a digit position is still left to
// read. `digitByDigit` reads both chains, `carryDriven` only the first, and
// `stopsAtZero` stops at the first position where both digits are 0.
const addWhile =
  (more, carryOf = (sum) => Math.floor(sum / 10)) =>
  (l1, l2) => {
    const out = [];
    let carry = 0;
    for (let i = 0; more(i, l1, l2) || carry; i += 1) {
      const sum = (l1[i] ?? 0) + (l2[i] ?? 0) + carry;
      out.push(sum % 10);
      carry = carryOf(sum);
    }
    return out;
  };
const digitByDigit = addWhile((i, l1, l2) => i < l1.length || i < l2.length);
const viaBigInt = (l1, l2) => chain(value(l1) + value(l2));

// Both chains read through the length of the first one, so a longer second
// chain loses its tail: `digitByDigit` run on the part of the second chain
// the first one covers.
const firstChainDriven = (l1, l2) => digitByDigit(l1, l2.slice(0, l1.length));

// The same loop kept alive by a carry: it reads the whole second chain only
// while the carry lasts, and loses what follows once the carry stops.
const carryDriven = addWhile((i, l1) => i < l1.length);

// The loop checks the digit instead of the position: it stops at the first
// position where both digits are 0 and no carry is left, and loses what
// follows, so a 0 in the middle of the second chain cuts it short.
const stopsAtZero = (l1, l2) => {
  const out = addWhile((i, a, b) => (a[i] ?? 0) !== 0 || (b[i] ?? 0) !== 0)(
    l1,
    l2,
  );
  return out.length ? out : [0];
};

// A 0 at the head is taken for the number 0, so the other chain is returned
// as the sum: right for 0 itself, wrong for a chain that only starts with 0.
const zeroHeadAsZero = (l1, l2) =>
  l1[0] === 0 ? l2 : l2[0] === 0 ? l1 : digitByDigit(l1, l2);

// The shared loop takes the carry from the two digits alone, so a carry into
// a position whose digits add to 9 is lost there.
const carryFromDigits = (l1, l2) => {
  const out = [];
  let carry = 0;
  let i = 0;
  for (; i < l1.length && i < l2.length; i += 1) {
    out.push((l1[i] + l2[i] + carry) % 10);
    carry = Math.floor((l1[i] + l2[i]) / 10);
  }
  const rest = i < l1.length ? l1 : l2;
  for (; i < rest.length; i += 1) {
    const sum = rest[i] + carry;
    out.push(sum % 10);
    carry = Math.floor(sum / 10);
  }
  if (carry) out.push(carry);
  return out;
};

// The carry test is off by one: a column that adds to exactly 9 writes the
// right digit and then carries a 1 it should not.
const carriesAtNine = addWhile(
  (i, l1, l2) => i < l1.length || i < l2.length,
  (sum) => Number(sum >= 9),
);

// The shared loop carries only above 9, but the leftover-chain loop carries
// at 9, so a tail column that adds to exactly 9 writes the right digit and
// then carries a 1 it should not.
const carriesAtNineInTail = (l1, l2) => {
  const out = [];
  let carry = 0;
  let i = 0;
  for (; i < l1.length && i < l2.length; i += 1) {
    const sum = l1[i] + l2[i] + carry;
    out.push(sum % 10);
    carry = Math.floor(sum / 10);
  }
  const rest = i < l1.length ? l1 : l2;
  for (; i < rest.length; i += 1) {
    const sum = rest[i] + carry;
    out.push(sum % 10);
    carry = sum >= 9 ? 1 : 0;
  }
  if (carry) out.push(carry);
  return out;
};

// Shared digits, then the tail `rest` still has to decide. `step` writes the
// digit and the carry onto `state`.
const afterShared = (rest) => (l1, l2) => {
  const state = {
    out: [],
    carry: 0,
    i: 0,
    step(sum) {
      this.out.push(sum % 10);
      this.carry = Math.floor(sum / 10);
    },
  };
  for (; state.i < l1.length && state.i < l2.length; state.i += 1)
    state.step(l1[state.i] + l2[state.i] + state.carry);
  return rest(state, l1, l2);
};

// The first chain's tail keeps the carry; the second chain's tail clears it
// after every digit, so a carry reaches one tail digit and stops. The digit
// is either still reduced modulo 10 or pushed as it is.
const tailLoop = ({ reduce }) =>
  afterShared((state, l1, l2) => {
    for (let k = state.i; k < l1.length; k += 1)
      state.step(l1[k] + state.carry);
    for (let k = state.i; k < l2.length; k += 1) {
      const sum = l2[k] + state.carry;
      state.out.push(reduce ? sum % 10 : sum);
      state.carry = 0;
    }
    if (state.carry) state.out.push(state.carry);
    return state.out;
  });

// The first chain's tail adds the carry but never recomputes it, so a carry
// that reaches the tail is added to every later digit and written again at the
// end. A tail of nines hides it, since the carry would stay 1 there anyway.
const staleCarryInFirstTail = afterShared((state, l1, l2) => {
  for (; state.i < l1.length; state.i += 1)
    state.out.push((l1[state.i] + state.carry) % 10);
  for (; state.i < l2.length; state.i += 1)
    state.step(l2[state.i] + state.carry);
  if (state.carry) state.out.push(state.carry);
  return state.out;
});

// A leftover first chain is reused when no carry reaches it. Otherwise it is
// walked only while the carry lasts, and the digits after that are dropped.
// The same slip on a leftover second chain is already rejected by
// `second chain longer`.
const dropsRestAfterCarry = afterShared((state, l1, l2) => {
  if (state.i < l2.length) {
    for (; state.i < l2.length; state.i += 1)
      state.step(l2[state.i] + state.carry);
    if (state.carry) state.out.push(state.carry);
    return state.out;
  }
  if (!state.carry) return [...state.out, ...l1.slice(state.i)];
  for (; state.i < l1.length && state.carry; state.i += 1)
    state.step(l1[state.i] + state.carry);
  if (state.carry) state.out.push(state.carry);
  return state.out;
});

// The leftover chain keeps the carry. The two rows differ in whether a
// leftover second chain writes the final carry. Without it the carry is
// written only after the first chain, so a longer second chain drops that
// carry. With it, a carry out of the last shared digit is dropped when both
// chains end together and no chain is left over.
const flushesCarry = ({ afterSecond }) =>
  afterShared((state, l1, l2) => {
    const rest = state.i < l1.length ? l1 : l2;
    const flush = rest === l1 || (afterSecond && state.i < l2.length);
    for (; state.i < rest.length; state.i += 1)
      state.step(rest[state.i] + state.carry);
    if (flush && state.carry) state.out.push(state.carry);
    return state.out;
  });

// Once no carry is left the rest is spliced on, but it is the first chain's
// rest, not whichever chain is left, so a second chain that runs on after the
// carry stops is lost. While a carry is left, both chains are read to the end.
const splicesFirstChain = afterShared((state, l1, l2) => {
  if (!state.carry) return [...state.out, ...l1.slice(state.i)];
  return digitByDigit(l1, l2);
});

// Each chain becomes a native number, which holds no more than the width
// below, and the sum is turned back into a chain. A sum that wraps to a
// negative value is reported by its magnitude: that is what lets the signed
// variants produce a digit chain at all, where a real signed overflow would
// print a minus sign.
const throughNumber = (convert) => (l1, l2) => {
  const sum = convert(value(l1)) + convert(value(l2));
  const wrapped = convert(sum);
  return chain(wrapped < 0n ? -wrapped : wrapped);
};
const wrongSolutions = [
  [
    "JavaScript number",
    (l1, l2) => chain(BigInt(Number(value(l1)) + Number(value(l2)))),
  ],
  [
    "JavaScript number printed in full",
    (l1, l2) =>
      chain(
        BigInt(
          (Number(value(l1)) + Number(value(l2))).toLocaleString("en-US", {
            useGrouping: false,
          }),
        ),
      ),
  ],
  ...[64, 128, 256].flatMap((bits) => [
    [
      `signed ${bits}-bit integer`,
      throughNumber((n) => BigInt.asIntN(bits, n)),
    ],
    [
      `unsigned ${bits}-bit integer`,
      throughNumber((n) => BigInt.asUintN(bits, n)),
    ],
  ]),
];

test("add-two-numbers cases pin each wrong solution to its cases", () => {
  const longer = "second chain longer";
  const carriesOut = "second chain carries out";
  const equalOut = "equal length carries out";
  const firstStops = "carry stops in the first chain";
  const zeroStart = "both chains start with 0";
  for (const [name, solve, labels] of [
    // The first loses the second chain's tail whether or not a carry reaches
    // it; the second keeps it only while a carry reaches it.
    ["first chain only", firstChainDriven, [longer, carriesOut, zeroStart]],
    ["first chain or carry", carryDriven, [longer, zeroStart]],
    ["tail clears the carry", tailLoop({ reduce: true }), [longer, carriesOut]],
    ["tail without modulo", tailLoop({ reduce: false }), [longer, carriesOut]],
    ["first tail keeps a stale carry", staleCarryInFirstTail, [firstStops]],
    ["drops the rest after the carry", dropsRestAfterCarry, [firstStops]],
    ["stops at a zero digit", stopsAtZero, [longer, zeroStart]],
    ["head 0 taken as zero", zeroHeadAsZero, [zeroStart]],
    ["carry from the digits alone", carryFromDigits, [equalOut]],
    ["carries at 9", carriesAtNine, [firstStops, zeroStart]],
    ["carries at 9 only in the tail", carriesAtNineInTail, [firstStops]],
    ["splices the first chain", splicesFirstChain, [zeroStart]],
    [
      "flushes the carry only after the first chain",
      flushesCarry({ afterSecond: false }),
      [carriesOut, equalOut],
    ],
    [
      "flushes the carry only in a leftover branch",
      flushesCarry({ afterSecond: true }),
      [equalOut],
    ],
    ...wrongSolutions.map(([name, solve]) => [
      name,
      solve,
      ["sum past a native integer"],
    ]),
  ]) {
    assert.deepEqual(
      rejectingLabels(problem, solve),
      labels,
      `${name}: only ${labels.map((label) => `"${label}"`).join(" and ")} separate it from a correct one`,
    );
  }
});

test("add-two-numbers cases keep both correct solutions passing", () => {
  for (const [name, solve] of [
    ["digit by digit", digitByDigit],
    ["BigInt", viaBigInt],
  ]) {
    assertSolves(problem, solve, (label) => `${name} must pass "${label}"`);
  }
});
