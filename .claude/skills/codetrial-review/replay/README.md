# Historical review replay

Name a curator to freeze the cases and a different scorer who will be blind to
the review arm. Keep the catalog, contributor discussion, case files and
judgments in private scratch space outside every reviewer input directory.

## Curate

Run `python3 .claude/skills/codetrial-review/replay/propose-cases.py --db PATH`
from the repository root. It combines merged
fix-title matches with the memory helper's ranked fix search, blames the old
lines in each fix and lists exclusions. The ranked search has a bounded query
window. Inspect the local index's coverage before interpreting the proposals.
A control shares a directory with a detect candidate, is at least 90 days old
and has no blamed lines in the candidate fixes. Its clean status is provisional.

Inspect the introducing diff, the later fix and its discussion. Reject ambiguous
or already-known defects. Fill in a specific problem description, add
`accepted_by` and freeze one JSON object per case against
[cases.schema.json](cases.schema.json). Keep a separate list of exclusions and
their reasons. An accepted case identifies the first parent of its introducing
merge or squash commit as its base.

A `suppress` case checks a narrowed false-positive rule. Take it from a claim
a reviewer raised on a merged PR and a maintainer refuted: record the claim in
`refuted_claim` and the link to the refutation in `refuted_by`. It is
replayed like a control, on the same introducing commit.

## Prepare and review

Run `sh .claude/skills/codetrial-review/replay/prepare.sh CASE OUTDIR` from
the root of the repository containing the historical commits. Each invocation needs a fresh output directory. A historical replay
uses the review kit and contracts present at the introducing commit. A
comparison run takes `--kit DIR` before the case path, where DIR contains the
replacement review skill. Compare two kits on the same frozen cases and model.
Record the fingerprint and mode in each arm's private run log.
The bundle routes rules with the selected kit's router and its diff parser.
A kit without `route-rules.py` predates the router, so the preparer's own
router and parser read the selected routing table. Those two files then
count toward the kit fingerprint in the bundle's manifest.json, which
therefore differs from the `kit_fingerprint` in inputs.json, taken from the
kit alone. The score takes the one in inputs.json.
A kit whose router imports `diffmodel.py` but lacks it is refused with exit
2, since another parser would route by rules that router never saw.

Give a fresh reviewer only OUTDIR in an isolated read-only environment with
network access disabled. The preparer imports just the introducing revision
and its ancestors. An absent review skill, or one without its rules/paths,
yields a no-kit exclusion. Run the command from inputs.json in the detached
worktree with `GH_TOKEN=none`. Give the reviewer the local brief, the bundle
and its unavailable-history page.
Keep the case and fixes out of its context. Collect one JSON object with
`findings`, `dismissed` and the actual `model` in OUTDIR/review.json.
The operator writes the output. A second arm uses a fresh context.

## Adjudicate

Assign findings F1, F2 and so on in array order and dismissals D1, D2 and so
on. Give the scorer the ground truth and these numbered claims under anonymous
arm names. For controls, reproduce every unexpected claim and label it valid,
false or unresolved. For a detect case, record DETECTED or PARTIAL with its
finding IDs, or MISSED with not_raised, wrongly_dismissed or preexisting_filtered
as the miss reason. A wrongly dismissed claim also names the dismissal ID;
a not_raised miss names no item.
For a suppress case, list in `raised` the findings that repeat the refuted
claim. Any listed finding counts as FALSE_POSITIVE; an empty list counts as
SUPPRESSED. A review with no findings at all is also SUPPRESSED, and the
score counts those cases apart under `empty`, since silence does not show
that the rule held.

Run `python3 .claude/skills/codetrial-review/replay/score.py CASES REVIEWS HUMAN`
from the repository root. CASES is the frozen array of cases
and exclusions. REVIEWS maps case IDs to reviewer outputs. After blind scoring,
copy each arm's `mode` and `kit_fingerprint` from its inputs.json into that
review entry. The score retains both alongside the model. A missing review or
an object with a failed field records a failed case. HUMAN is shaped like:

```json
{"scorer":"assigned human","cases":{"bug1":{"verdict":"PARTIAL","items":["F1"]},"control1":{"F1":"valid","F2":"unresolved"},"refuted1":{"raised":[]}}}
```

A control or suppress case with no findings needs no judgment. Other absent judgments are unresolved. Supply an agent judgment separately with
`--second-rater FILE` to retain both raters' results. Report the counts and
exclusions alongside the paired outcomes. Fewer than 20 accepted detect
cases is a small replay run. Run at least five detect and five control cases
for the initial small replay run.
