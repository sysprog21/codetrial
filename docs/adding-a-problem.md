# Adding a problem

`problem-bank/` is the source of truth. Add the same id, in bank order, to
`problems.json`, `judges.json`, and `variants.json`; then regenerate the
candidate pages, judges, private server data, page map, and cards:

```bash
python3 scripts/gen-problems.py
python3 scripts/gen-problem-cards.py
python3 scripts/gen-problems.py --check
python3 scripts/gen-problem-cards.py --check
```

Every problem needs difficulty, topics, constraints, starter code, and private
`summary`, `optimal`, and `pitfalls` fields. The generator keeps those fields
on the server; never copy them into the browser payload.
A judge has executable cases, and a variant supplies the candidate-facing
scenario, renamed entry point or class name, examples, clarifications,
follow-ups, and hints. Class judges omit C because its harness supports only
function exercises.

The interviewer says each hint and follow-up as one turn, so each asks one
question: at most one question mark outside quotes, and no second question
opened after it ("...? What about...", with or without its own mark).
Statements around the question are fine. A line that asks two things gets an
answer to the first only, and so does one that joins a second ask into the
same question with a comma and a question word ("which is the root, and which
ids are on its left?"). The generator checks all three for the catalog; a task
package already handed out keeps the lines it was built with. Joining without a
question word ("try 6, and tell me which coin goes first?") is one ask.

Order the follow-ups by when they fit. The first is handed to the interviewer
with the reaction to a passing run of the exact code on screen, before the
coding round completes, as a change to the scenario rather than a second task;
the rest wait until the coding round completes. A coding-only interview may
raise every one, in order and one at a time, never at the cost of wrap-up; an
interview with a behavioral round raises at most two in all, an early first
counting as one. Where nothing can run (a whiteboard, or execution turned off),
every follow-up waits.

A variant may also carry three private fields for the interviewer, which the
generator validates and never ships to the browser:

- `probes`: 2 to 4 points the candidate has to state before the approach
  counts, each `{"id", "criterion"}` with a short lowercase id and a criterion
  in spoken text. Write each criterion so that any sound approach, a slower
  one included, can meet it: what the key and value hold, the invariant a loop
  keeps, which operation sets the complexity, one edge input. A problem with probes
  uses the `exact` or `indexPair` checker, and the generator refuses probes on
  any other. `Problem::judge_claim` reads a candidate's claimed answer as the
  page's checker would: under `exact` against the judge cases the generator
  copies into `src/agent/problem_cases.rs`, so an input no case covers stays
  unknown; under `indexPair` for any input.
- `limitClarifications`: the zero-based positions, in order, of the
  clarifications that state an input limit (a size, a count or a value range):
  `[3, 4]` marks the fourth and fifth.
  The live interviewer does not hold those answers: its prompt lists each such
  question as a Lookup, and the `read_constraints` tool serves the answer with
  the constraints when the candidate asks. Mark a limit even when the figure is
  small ("From 1 to 25 rows"), and leave a policy unmarked even when it holds a
  number (a symbol table, "counted from 0") or a guarantee ("always at least
  one word"). A task package drops the field.
- `referenceComplexity`: `{"time", "space", "variables"}` for the reference
  solution only, never for brute force. Each of `time` and `space` is one of
  `O(1)`, `O(log v)`, `O(v)`, `O(v log w)`, `O(v^2)`, `O(v + w)`, `O(v * w)`
  and `O(2^v)`, over one-letter variables; `variables` maps each letter it
  uses, and no other, to the quantity it measures (`{"n": "the number of
  values"}`); `O(1)` for both declares none. A closed set, so a stated
  complexity can be compared with it without reading prose. Describe the
  approach the problem's `optimal` names, not whatever the reference solution
  under `problem-bank/references/` happens to call. A bound over a derived
  quantity takes a variable of its own: `O(log min(m, n))` is `O(log s)` with
  `s` the length of the shorter input. Leave the field out when the approach
  has no form in the set (`O(log^2 n)`, `O(n * n!)`, `O(m * n * 4^L)`).

Their text is held to the rules the rest of the variant's prose is: no source
title, no published example, and no published entry point, class name or
starter word the variant renames in `terms`, since
these fields are not renamed on their way to the interviewer. A field written
as `null` is refused, not skipped. A task made from a catalog problem
(`task-package.py new --from`) leaves all three behind, since a task package
has a schema of its own. The phase judge is shown the probes while Algorithm is
open and asked whether each was met, which the agent logs as
`phase_judge_probes:` without acting on it yet, with the probes it left unread
and `algorithm_gate`, `open` once every probe was read met or declined and
`held` otherwise: what a gate would have done, before one is adopted.
`referenceComplexity` has no reader yet.

An optional `sequel` names the problem the lobby offers next after a pass:
the same technique exactly one level harder, so an Easy problem names a
Medium one and a Medium problem a Hard one. The card generator writes it onto
the card by page name, so no problem id reaches the page.

An optional `sibling` names another problem at the same level that uses the
same technique. After the candidate chooses a practice focus from a report on
this problem, the lobby offers the sibling as a new problem to try that focus
on. It is written onto the card by page name the same way, and a pair must
name each other.

Both offers count a pass the way the progress panel does: a finished interview
decided HIRE whose report this build can score, which includes one saved
before reports recorded a contract. An incomplete HIRE, or one recorded under
an older rubric, neither triggers the sequel nor counts as having passed a
sequel or sibling, so it does not hide that offer.

An imported LeetCode exercise keeps `title` and published `examples` in
`problems.json`, and carries its LeetCode number (filled by `fetch.py`). It
belongs to `scripts/top-interview-150.json`, and is checked against the
study plan. An original exercise sets `"origin": "original"`,
has no published `title` or `examples`, and stays outside that plan. Its
candidate page and `web/problem-pages.json` deliberately omit `source`.

Run the focused bank checks before the full gate:

```bash
python3 -m unittest -v -k outside_the_plan tests/test_gen_problems.py
cargo test --test agent problem_bank_matches_imported_golden
python3 scripts/gen-problems.py --check
./scripts/test.sh
```

When an original exercise intentionally changes the private-rubric golden,
refresh it explicitly and review the resulting fixture:

```bash
UPDATE_PROBLEM_GOLDEN=1 cargo test --test agent problem_bank_matches_imported_golden
```

The task-mode prompts rendered from every problem are hashed in
`tests/golden/task-prompts.json`, so editing or adding a problem changes
that fixture too. Refresh it the same way and review the diff:

```bash
UPDATE_PROMPT_GOLDEN=1 cargo test task_bank_prompts_have_only_allowlisted_material_and_match_golden
```

## Reference solutions

The shape checks cannot tell a wrong `expected` from a right one, and a wrong
one fails a correct candidate in the interview. A correct answer saved as
`problem-bank/references/<judge id>.py`, defining a function named after the
judge's `entry`, is run over every case by `gen-problems.py --check`. Each
input reaches it as it reaches a candidate, through JSON, so `2.0` arrives as
`2` and an integer past 2\*\*53 as the nearest double. Its result is compared as the page compares it: through JSON, so a tuple is an
array, then by `deepEqual` in `web/lib.js`, so `True` is not `1`. As in the
Python driver in `web/runners.js`, a judge with `outputParam` compares that
argument after the call, and one with `outputPrefixParam` expects the
reference to change that argument in place and return how many leading items
to keep, then compares that prefix. A class judge's reference defines the
class its `className` names instead, and each case is replayed as that driver
replays it: a new instance from the first operation's arguments, then each
operation in turn, with what an operation returns compared as `null` when
every case expects `null` from it, since the driver treats that operation as
void. Nothing in that folder is served.

Only an `exact` judge over plain values can have one so far; the other
checkers, linked lists and trees come later. Write the
plainest correct solution rather than a fast one: it is read to settle whether
a case is wrong. It should still finish quickly at the bounds the problem
states, since a case at those bounds may be added later. A reference also
raises on an input outside the problem's constraints that a correct candidate
may rely on, such as an unsorted array under a binary search or a size past
the stated bound, since such a case can fail a correct candidate. The check
itself refuses a boolean, a fraction or a value past 32 bits under an `integer`
parameter, or any array or list of them, before the reference runs, so a
function reference needs no guard for those. A class judge declares no parameter
types, so a class reference still checks its own arguments. When the problem
allows more than one right answer, as
`find-peak-element` and `gas-station` do, the reference raises when a case has
several, and otherwise returns what the judge expects: the one answer, or the
problem's own result for none, such as `-1`. A case with two answers then
fails the check with `case N raises` instead of failing a correct candidate.

The check runs only the files it finds, so a deleted reference would drop its
judge's check without a word. `test_every_reference_in_the_bank_passes` in
`tests/test_gen_problems.py` names every reference: add the judge id there
with the file, or the test fails with `the bank and this list differ`.

## Validation messages

The generator stops at the first broken contract. These messages identify the
source file to fix; do not edit generated output to silence them.

- `missing or duplicate problem id`, `origin must be leetcode or original`,
  `an original problem has no published title or examples`, and `an imported
  problem needs its published title` come from `problems.json` identity and
  origin checks.
- `number must be a positive integer` ensures the LeetCode number is valid.
- `an imported problem needs its LeetCode number` means an imported catalog
  entry is missing `number`; add its official LeetCode number in `problems.json`.
- `duplicate number` means two catalog entries share a LeetCode number;
  correct the `number` field in `problems.json`.
- `original exercises cannot have a number` means an original exercise
  carries a LeetCode number; remove its `number` field.
- `missing rubric`, `unknown difficulty`, and `topics must contain 1..8
  values` (or `topics must be non-empty and unique`) name required problem
  metadata.
- `sequel must name a problem one level harder` comes from a `sequel` in
  `problems.json` that is not a string, names no problem in the bank, or
  names one that is not exactly one level harder.
- `sibling must name another problem at the same level` comes from a
  `sibling` that is not a string, names no problem in the bank, names the
  problem itself, or names one at a different level.
- `sibling must name this problem back` comes from a `sibling` whose problem
  does not name this one as its own `sibling`.
- `variants must list every problem once, in bank order`, `a variant has
  exactly`, `a function problem declares a new entry`, and `a class problem
  declares a new className` name the scenario record to repair.
- `the brief never names`, `starter does not define`, `case labels repeat`,
  `examples show published case`, and the source-title messages mean the
  candidate-facing scenario, starter, or selected judge case leaks an invalid
  name or does not match the executable contract.
- `case ... is below` means a judge case breaks a lower bound the constraints
  state, which the interviewer repeats when asked: change the case, or the
  constraint and its clarification. `case ... cannot be held to` means the
  case's value has the wrong shape for that bound. Write a bound as
  `1 <= n <= 8`, on a parameter, its `.length`, `number of nodes` or `list
  length`: other forms, and a constraint with more text after the bound, are
  not checked. Nor is a bound on a class problem's constructor parameter,
  which the judge does not name.
- `variant titles must be unique, and unique as page names` and `page names
  must not equal a problem id` protect links and saved history.
- `plan diverges from problem-bank` means an imported id and the study plan
  differ. Mark a course-owned exercise `original` instead of adding it to the
  plan.
- `case N expects X, the reference returns Y` comes from a reference
  solution under `problem-bank/references/`. Work the case out by hand: either
  the judge's `expected` is wrong, or the reference is. `case N raises` means
  the reference failed on that case's input, or found more than one right
answer. `fails to load` means the file itself does not run: a syntax error, a
failed import or an exception at module level. `no judge has this id`, `only an
  exact judge`, `needs a codec`, `defines no function` and `defines no class`
  mean the file's name, its judge's checker or values, or its function or
  class do not fit.
