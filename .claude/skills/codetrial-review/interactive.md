# Work through a review interactively

The report in [SKILL.md](SKILL.md#5-report) is read once. An interactive
review is worked through across turns, pushes and a moving head. One plain
Markdown file, the ledger, carries it and is the only state.

The ledger is a working doc in `$SCRATCH`
([where that is](../codetrial-conventions/SKILL.md#working-docs-at-the-repo-root)):
`$SCRATCH/review-$pr.md` for a PR, `$SCRATCH/review-local.md` for a local diff.
What goes on GitHub is still the payload of step 6, in the text of
[comments.md](comments.md).

## Read in this order

A reviewer who opens on the code reads the most lines for the least signal.
Open on what the diff says the change does, then on what could contradict it:

1. **The tests the diff touches, first**, removed, skipped or loosened ones
   before added ones ([tests lens](lenses.md)). A weakened test is a P2, or a
   P1 when what it pinned is a contract or an interview flow, until the
   description explains it.
2. **The behavior each remaining test pins.** Name it as a sentence. A changed
   behavior with no test that would fail without the change is the first
   candidate for the tests lens.
3. **The changed code no test reaches.** Grep the tests for the changed
   function and wire names in one alternation (`grep -rnwE 'a|b|c' tests web`);
   no lane emits coverage, so the grep is the check. This is the short list
   where reading code still pays. Say "not executed by any test" only after it.
4. **Then the rest**, by the area grouping of step 1.

## The ledger

```markdown
# Pending
- [P1] src/web/token.rs on line 42-44: a refused admission still mints a token - "if !allowed {" (at 3f2a9c1)
- [P2] tests/runtime.rs on line 17: the assertion reads the value the function computed - "assert_eq!(got, got_again);" (at 3f2a9c1)

# Completed
- [P2] web/lib.js on line 88: the handler is added twice - "addEventListener('topic'," (at 3f2a9c1) - fixed in 9d41e20, `./scripts/test.sh` fails without it

# Questions
- Does the room close when the last candidate leaves? Needs a live interview (`src/livekit.rs`).

# Notes
- `src/dispatch.rs` is the only caller of the management API.
```

- **Pending** holds confirmed findings only, the ones that survived step 4,
  most severe first. A bullet is the level, the path, `on line N` or `N-M`,
  one sentence of the defect, the quote, and `(at <short head>)`: the head the
  line numbers count in. The quote is everything after the first ` - "`,
  copied verbatim from the first line of the range, and the whole of that
  line, indentation aside: `review-anchors.sh` places a posted comment by a
  quote that equals a whole line within the diff's hunks, while the ledger
  accepts any substring of a line anywhere in the file, so a partial quote
  is placed here and then fails to post. It is code, so never a credential:
  quote a neighbouring line, or none, when the line holds one. A finding about
  a whole file or directory leaves out `on line` and the quote.
- **Completed** is what was fixed, or accepted by a ruling with its link. It
  keeps the commit and the command or test that shows it, so "addressed" is
  never the whole entry.
- **Questions** are the unproven findings step 4 keeps for the user, each with
  what would settle it. **Notes** are observations that are not tasks: what a
  module is for, what to watch for, a decision made while reviewing. Neither
  is posted.

`# Understanding` appears only in a [guided review](#guided-review). Anything
else in the file, prose or a heading of the user's own, stays as it is
when the ledger is rewritten, in the order it was read.

## When the head moves

Before using a ledger from an earlier turn, place every Pending line at the
new head. When every `(at ...)` already names the head there is nothing to do.

```sh
ledger=$SCRATCH/review-$pr.md
short_head=$(jq -r '.head[:7]' "$bundle/manifest.json")
.claude/skills/codetrial-review/review-ledger.py "$ledger" "$bundle/head" --write --head "$short_head"
```

Without `--write` it only reports; `--json` prints the report as a JSON
array of objects (`path`, `state`, `from`, `to`, and `line` for an unparsed
one): one per Pending list item outside a code fence, and for a fence never
closed one more for the fence and one per Pending list item after it. A
dirty-tree ledger has no commit that holds its lines: run it against the
checkout and leave `--head` out. The script's header defines the states and
what `--write` touches; what it cannot do is yours:

- **moved**: a quote found on several lines goes to the nearest, the lower
  number on a tie. Check a duplicate against `git diff -U0 <at> <head> -- <path>`
  before trusting it.
- **unchecked**: it names a line but no quote, so nothing was looked for. Read
  the line and add the quote.
- **unparsed**: a Pending item the script could not read (no `[P0]`..`[P3]`
  level, a space in the path, indented or numbered, or inside a code fence
  that is never closed, which is reported too). It was not placed. Rewrite it in the bullet form
  above, or move it to Notes if it is prose.
- **stale**: read the head around where the line was. If the defect went with
  the code, put "gone at <head>, fixed in <sha>" and the verifying command
  in backticks on the Completed line. If the code only changed shape, write
  a new finding and quote the new line. Read the code before closing it: a
  file move can also remove the old line.

Say in the report how many findings were exact, moved, stale, unchecked and
unparsed.
A finding the author declined with a reason is read again at the head with that
reason in hand. If the code or a maintainer's ruling shows the reason holds, it
moves to Completed as accepted with that evidence; otherwise it is raised once
more with the new evidence and then stays an open Question for the maintainer.
A ruling is recorded by its link. Code evidence takes the word `accepted`, then
a head `path:line` that exists outside backticks and the command that shows it
in backticks, on one line:

```text
- [P2] scripts/test.sh on line 3: declined by author; accepted - the guard at scripts/test.sh:3 rejects the input (`sed -n 3p scripts/test.sh`)
```

Placement establishes only where the quote is: verify every finding at the current head
under [step 4](SKILL.md#4-verify), guards and callers included, even when it
is exact, and keep an unproven one as a Question.

After placement, append `# Audit <short head>`. Write one line for each
Pending bullet, including those whose anchor still matches. Use its first
line number (omit the line for a whole-file finding):

```text
- src/web/token.rs on line 42: still-present - caller reaches the unchecked branch
```

Choose `still-present`, `fixed`, `disproven` or `question`. Cite the head
line that disproves a finding or the evidence needed to settle a question.
An author's reply alone cannot establish the disposition. Record a maintainer
ruling alongside the technical result, for example
`still-present, accepted by <link> - <evidence>`. Code beats authority:
if following earlier advice introduces a defect, report it.

Run `review-ledger.py LEDGER ROOT --check` against the checkout at the
audited head before moving entries. This checks that the full Pending list has
one entry per finding. Keep each Completed entry on one line, including `fixed in <sha>`
and the command in backticks. An accepted entry gives its head `path:line`
and command instead, as shown above. A ruling can
instead link the GitHub review or issue comment. Move questions to Questions
and retain the audit as the record of the earlier Pending list. Move a bullet
whole and set its `(at ...)` to the audit head, adding one if it has none,
even when it is stale. The check counts a moved entry toward the newest audit
when its stamp matches that audit's head. It also accepts older whole-file
entries without a stamp. Run the same
check again after the moves; it refuses an audit entry whose finding was
deleted rather than moved. Both checks validate every Completed entry.
For an older entry or a rebased fix, verify the fix at an available commit
and record its SHA and command. If the evidence is unavailable, preserve
the old reference in Questions until the fix can be verified.

## Presets

Each is a request the user can make at any point; what the agent does is fixed
so that two sessions answer the same way.

- **Review into the ledger.** Steps 1 to 5 end with the findings written to
  Pending instead of only the report. Questions and Notes fill the same way.
- **Address one finding.** Fix only it, per
  [codetrial-improve](../codetrial-improve/SKILL.md) and the narrowest lane of
  [codetrial-verify](../codetrial-verify/SKILL.md). Move it to Completed with
  the commit and the command that shows it, or report it as partly fixed or
  unverified. If the fix outgrows the finding, stop and ask.
- **Address every pending finding.** The same, in ledger order, running the
  targeted test after each and the full lane once at the end. A finding that
  does not hold goes to Questions with the counter-evidence, not silently to
  Completed.
- **Guide me through it.** The [guided review](#guided-review), only when the
  user asks to be walked through, quizzed on or taught the change.
- **Ask about these lines.** Answer from the head and the contracts. An answer
  is not a finding: it goes in the reply, and into Notes only when the user
  wants it kept.
- **Post.** Only the Pending findings the user names, through step 6. The
  payload is built from the ledger's quotes, so a moved finding is placed by
  its quote and a stale one cannot be posted.

The ledger never grants a permission; the harness asks, and the user answers.

## Guided review

The presets above hand the user findings; this one makes the user find them,
with the review's verified material as the syllabus. It starts only on an
explicit request ("walk me through this PR", "quiz me on this change"). The
rules for every question, and what a session never becomes, are in
[socratic.md](socratic.md). It is not the
[large-change explanation](../../../docs/large-change-explanation.md) and cannot
stand in for it.

**Syllabus.** Questions come from the behaviors the tests pin and the changed
code no test reaches ([reading order](#read-in-this-order)), the Pending
findings and the contracts the diff touches. When Pending is empty, verify a
finding at the head under [step 4](SKILL.md#4-verify) before it is asked about
or handed over, not the whole diff up front. An area is one group of the step 1
grouping the diff touches. Past 5, take the five the change most depends on and
say what is left.

**Diagnostic.** Before teaching or showing any finding, ask one question per
area, easy to hard: what the change does in their words, what a given input
does, which test fails if a named line is removed, what happens on the failure
path. An area not asked about starts as unassessed (`-`); a diagnostic answer
gives a provisional level of at most 2, and only the loop earns more. Then show
the map and propose where to start; the user may override.

**The map.** Levels per area, in the ledger under `# Understanding`, which
`review-ledger.py` leaves as read. `Head` is the commit the questions were asked
at, so a moved head can be answered under spaced review. An area holds its
level and what was missed, never the text of a finding that is still unsaid:

```markdown
# Understanding
Head: 3f2a9c1, asked: 7, target: 4
- admission (src/web/token.rs): 3, last checked at question 6 on 3f2a9c1 - missed: the order of the checks
- topic wiring (web/lib.js): -
```

    - unassessed . 0 unaware . 1 can name it . 2 can follow the diff
    3 predicts correctly after one narrowing question
    4 predicts, failure path included, unaided
    5 finds the defect or an edge case and explains it to another reviewer

Show this block when a level changes and when the user asks for progress. The
default target is 4, or 5 when the user asked for the most thorough pass.

**Loop.** Questions follow [socratic.md](socratic.md#what-a-question-is) and
its [follow-ups](socratic.md#what-follows-an-answer). `Asked` counts every
question, follow-ups and spaced re-asks included. Where a test or a command can
run, run the narrowest lane of [codetrial-verify](../codetrial-verify/SKILL.md)
once per head and reuse its output, then ask for the prediction and compare it
with the output, not with a description of it. A finding that does not hold goes
to Questions with the counter-evidence, as in "Address every pending finding";
a defect the user states goes to Pending once verified, or to Questions when
unproven, and the session stops asking about it either way.

**Earning a level.** Raise one only on 2 or more independent checks, at least
one of them not asked right after the user was told the answer. A missed
question lowers it by one and sends the area back to the loop.

**Spaced review.** `last checked` is the `Asked` count and the head when the area
was last questioned, the diagnostic's included. After the diagnostic, unannounced, on
every fourth question re-ask the area with the oldest `last checked` among
those at level 1 or above, from a new angle; a
change with one area re-asks an earlier idea in it. Break a tie by the lower
level. When the head moves, place the ledger ([above](#when-the-head-moves))
and re-ask each area whose paths changed, from `git diff -U0 <checked> <head>` over each
area's paths, `<checked>` being the head on that area's map line. For each Completed finding that
was fixed, ask what the test or command its entry names pins, and check the
answer by reading that test at the head; a finding closed by a ruling or "gone
at" has nothing to re-ask.

**Final assessment.** When every area is at target, or the user asks for it,
ask one question per area and one that crosses the areas, or for a one-area
change the area and a contract in `docs/` ("which check refuses this?", then
in its own turn "what runs if that check is bypassed?"), its answer read from
the head first. An
area that missed, or needed a narrowing question, drops a level and returns to
the loop; a miss on the crossing question drops each area it names. When none did, show the final
map and the weakest areas, and keep them in Notes. Stopping early is the user's
call and leaves the map in the ledger; resuming reads it.
