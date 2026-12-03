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
each distinct claim receives its own verdict. Signals compete when
their anchors share a path and side within three lines, or the finding's quote
matches a dismissal evidence quote after whitespace normalization. A mixed
group or a dismissal missing proof always stays open. Give each open group a
preliminary P0 through P3 estimate, its strongest argument on each side, and
one question that settles it. Choose the reason from mixed_signals,
speculative_finding, speculative_dismissal, insufficient_evidence and other.

Run `python3 "$SK/findings-check.py" --triage "$dir"`. Correct every
diagnostic before verifying the finding and open groups under section 4 of
[SKILL.md](SKILL.md#4-verify).
