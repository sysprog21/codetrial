# Verify the leads

Write triage.json in the bundle. Read candidates.json, compare the mechanisms
in the code, and group related leads under one title. Repetition adds no
proof. Include every valid finding, every valid dismissal, and every
proof-missing dismissal exactly once. Send questions and converted leads
directly to the report's questions. Record dropped leads in coverage.

```json
{"groups":[{"group":"G1","title":"Can a delayed reply replace a newer answer?",
 "source_ids":["C1","D1"],"bucket":"open","estimated_level":"P2",
 "signal_reason":"mixed_signals","for":"Two answers can be in flight.",
 "against":"The receiver checks a sequence number.",
 "question":"Does the check also cover a reply after reconnection?"}]}
```

A finding group contains only findings supported by the surrounding code.
Read past the hunk edge. A dismissal group contains only valid dismissals
with evidence that rules out the suspected failure across all callers and
error paths. A single caller, a successful run or an assertion that a side
effect is harmless cannot settle the question. A finding stays in a finding
or open group even when several reviewers dismiss it.

Keep competing findings and dismissals in open groups. Group by defect so
each distinct claim receives its own verdict. Setup or registration paths and
teardown or cleanup paths stay in separate groups even when they share a
function. Signals compete when
their anchors share a path and side within three lines, or the finding's quote
matches a dismissal evidence quote after whitespace normalization. A mixed
group or a dismissal missing proof always stays open. Give each open group a
preliminary P0 through P3 estimate, its strongest argument on each side, and
one question that settles it. Choose the reason from mixed_signals,
speculative_finding, speculative_dismissal, insufficient_evidence and other.

Run `python3 "$SK/findings-check.py" --triage "$bundle"`. Correct every
diagnostic before verifying the finding and open groups under section 4 of
[SKILL.md](SKILL.md#4-verify).

## Technical verdict and level

Before confirming, name the function and file, the concrete trigger, and the
observable consequence. Quote the code that defeats the strongest reason it
could be safe. Recheck that the trigger still exists at the reviewed head.
Refute a stale trigger. If any other answer is missing, keep the group as an
unproven question. For an incomplete-fix claim, first show the twin fails
at the head: the trigger the fix handles reaches it and nothing on its own
path already stops it. Refute it only with the quoted code that stops the
trigger on the twin's path; when that path cannot be traced, it stays
unproven.

For each cited rule, read its wording on main, locate the mechanism it names
at the head and show how the change breaks that mechanism. Remove the rule
citation if any check fails by setting the revised finding's rule to null. The code and the trigger decide the verdict.

Decide the technical verdict before assigning a level. For a confirmed
defect, write the affected population or assets and the likelihood of the
trigger first, then name the level from the report table. Browser input
alone says nothing about either. Preserve this level_reason on the finding
in the experience report.

## Assign the verifiers

After checking triage, run `python3 "$SK/findings-check.py" --plan-verifiers
"$bundle"` on one line. Inside a sweep add `--sweep`. Read verifier-plan.json.
Batch zero belongs to the orchestrator. Batches one and above each go to a
fresh verifier in parallel with [the verifier brief](lenses.md#the-verifier-brief).
The planner puts the worst estimated levels first and uses up to ten workers.
A small batch receives the more serious groups. Replanning with changed
candidates, triage, manifest, sweep mode or assignments clears prior numbered verdicts.
A retry with identical inputs preserves returned work.

Write only batch zero's decisions to verify-0.json, one entry per assigned
group. The object has a plan string, verifier-plan.json's inputs digest,
which ties it to the plan that dispatched it, and a verdicts array. Each
entry names the group, verdict (confirmed, refuted or unproven), evidence (path, line and quote at
the head), level, level_reason and revised. A confirmation needs a level and
its reason. Use null for both on other verdicts. Use a full finding for a
corrected claim and null for an unchanged one. A confirmation or refutation
whose evidence the validator cannot read at all fails; leave it unproven.
Evidence requires quotes, including within a revised finding. Quotes must
match at their recorded lines.

Save each returned verdicts object in verify-N.json for its numbered batch,
as returned: a result echoing an earlier plan's digest fails, so a late
worker cannot answer a group that was replanned.
If a worker fails or times out, record returned=false and the current plan
digest in its file and write an unproven verdict for each assigned group, with empty evidence, null level,
null level_reason and null revised. Report the missing coverage. Run
`python3 "$SK/findings-check.py" --verdicts "$bundle"` over all batches. It
also fails while a valid candidate sits in no triage group. Its
`merged` warning marks a confirmed group whose findings name more than one
trigger while `revised` is null: write a revised finding that names each one,
or refute the one that fails. For every result, the orchestrator re-reads
the quoted evidence and traces the trigger before accepting it. An unproven
protected subject stays a question.

## Related pre-existing defects

For every confirmed preexisting finding, compare reachability on base and head.
Keep P0/P1 leads with a quoted changed hunk showing SameCode (the same
function) or SamePattern (the same mistake in the change). Search local
memory with `python3 "$SK/memory.py" search --file <path> --state open
--strict --limit 20 <words>` on one line. Read each hit with
`python3 "$SK/memory.py" show KEY`. Drop a duplicate only after checking
that an open issue describes the same mechanism, and cite that issue.
If history is degraded or unavailable, retain the lead and disclose that
the duplicate check could not run.

Order the remaining leads by level, then SameCode before SamePattern, then
path. Count additions plus deletions in the manifest. Keep one through 30
changed lines and two above 30. Record the selected entries in the related
array of the experience report with path, line, claim, level, level_reason, relation,
anchor (the changed path and line), and evidence including the hunk quote.
Carry over the same impact and likelihood reasoning as for any confirmed finding.
Send security-sensitive findings through the private handoff in
[comments.md](comments.md). For the others, offer an issue draft through
[codetrial-contribute](../codetrial-contribute/SKILL.md). Obtain the user's
confirmation before filing.
