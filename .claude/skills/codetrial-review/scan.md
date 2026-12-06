# Scan code no diff touched

A diff review sees a defect only when a hunk lands near it. A scan reads
chosen subsystems whole and reports the serious defects already there. It
reuses the review's lens output, validator, verification and level table, and
differs in three places: the units are chunks of whole items rather than
hunks, a contract map is drawn before anyone looks for defects, and only P0
and P1 survive.

## Choose the scope and cut the chunks

Do not scan everything at once. A scan costs about one agent per thousand
lines (see Cost below), and a scan too large to finish is worth less than a
small one that does. Start with the protected subjects (the `SUBJECTS` in
`review-plan.py`, the ones [SKILL.md](SKILL.md#4-verify) keeps as questions
when unproven), riskiest first, in the order of this table:

| Subject | Where |
| --- | --- |
| admission | `src/web/token.rs`, `src/token.rs`, `src/web/auth.rs`, `src/web/owner.rs`, `src/web/consent.rs`, `src/web/limits.rs`, `src/tasks/access.rs` |
| durable state | `src/accounts.rs`, `src/accounts/`, `src/recording/`, `src/peer_audio/`, `src/delivery.rs` |
| recovery | `src/livekit/session/recovery.rs`, `src/agent/prompts/recovery.rs`, `src/recording/queue.rs`, `src/recording/sweeper.rs`, `src/gemini/lifecycle.rs` |
| redaction | `src/gemini.rs`, `src/gemini/credentials.rs`, `src/recording/replay.rs`, `src/agent/prompts/material.rs` |
| serialization | `src/protocol.rs`, `src/runtime.rs`, `web/lib.js` |
| concurrency | `src/livekit/`, `src/dispatch.rs`, `src/web/pool.rs`, `src/child.rs` |
| compatibility | `src/accounts/schema.rs`, `src/agent.rs` (the contract version), `src/recording/contract.rs`, `src/protocol.rs` |

Then widen to the rest of `src/` and `web/`, then `tools/` and `scripts/`.
Each scan's `$bundle/coverage.md` lists what it scanned, so a later scan
starts from what is left. Name the paths and the revision, then:

```sh
bundle=$SCRATCH/scan-<name>; mkdir -p "$bundle"
rev=$(git rev-parse HEAD)
python3 "$SK/scan-chunks.py" --rev "$rev" <path>... > "$bundle/chunks.json"
jq -n --arg head "$rev" \
  '{pr: null, head: $head, against: $head, committed: true, files: []}' \
  > "$bundle/manifest.json"
```

The revision is read once, so the chunks and the manifest name the same
commit even if HEAD moves between the two commands. The manifest marks the
scan as committed at that head, so `findings-check.py` quotes every anchor
against the recorded revision, not a checkout that moves while the scan runs.
A scan has no base, so `against` names that revision too and a LEFT anchor
reads the same code.
Reviewers read the code at that revision too (`git show "$rev":<path>`, with
`$rev` passed into each brief), never the checkout, whose files can differ
from the chunks' line numbers. `scan-chunks.py` cuts Rust, JavaScript
(`.js`, `.cjs`, `.mjs`), Python and shell into chunks of about 400 lines of
whole top-level items; `--lines N` (at least 50) changes the size. Group the
chunks into areas of about 3000 lines that share callers (one Rust module and
its children, one browser page and its helpers, one script and the modules it
imports, one skill's scripts). Record the areas, and later every chunk as
done, failed or skipped, in `$bundle/coverage.md`. A scan with a failed or
skipped chunk is incomplete and says so.

### Cost

Before launching, print the size and the estimate, and show it to the user:

```sh
jq -r '{files: (.files|length), lines: ([.files[].lines]|add),
  chunks: ([.files[].chunks|length]|add)} | .areas = ((.lines / 3000)|ceil)
  | "\(.files) files, \(.lines) lines, \(.chunks) chunks: about \(.areas) areas, \(.areas * 3) agents before verifiers"' \
  "$bundle/chunks.json"
```

As a rule of thumb, there is one area per about 3000 lines, and each area
takes three agents (the contract map and the two passes), plus one verifier
for each finding group still open: roughly one agent per 1000 lines. Above
about 20,000 lines, ask before launching, and offer a smaller scope.

This repository's two scans measured the following; another scan can differ.
The scan of the `src/` remainder covered 95 files, 41,814 lines and 159
chunks in 14 areas. It took about 48 agent runs (14 contract maps, 28 blind
passes, 6 verifiers) and about 1.2 million output tokens; the longest single
agent ran about 13 minutes, with the passes run in parallel per area. An
earlier scan of the risky areas covered 104 files, 52,561 lines and 198
chunks, in about 56 agent runs.

## Map the contracts first

For each area, one reviewer reads the whole files, their callers
(`git grep <pattern> "$rev" -- src web`, adding `scripts .claude tools` when
the area is there or is called from there) and the contracts in `docs/` that
own them, and writes `$bundle/contracts/<area>.md`. It looks for no defects. A
reader hunting bugs explains away what it finds, so this pass only records
what the code promises:

- lifecycles: what creates, owns and tears down each object, task, timer,
  socket or file, and which state is optional;
- ordering: what each lock or flag protects, where an `.await` or callback
  releases it, and what must happen before what;
- domains: which values can be empty, absent, zero or a sentinel, and the
  limits in the representation that is consumed;
- trust: where untrusted text, files, tokens and browser messages enter, and
  what checks them before use;
- callers: what each public function assumes of its callers and promises to
  them, as the call sites use it.

Each entry cites the line that states or enforces it.

## Two blind passes

Run both passes on every area in parallel. Neither sees the other's output.

The **lens pass** reads the code with no contract map: the
[failure and trust lenses](lenses.md#the-lenses), and the latency lens where
its paths match, using the area's rule files and the reviewer brief
in [lenses.md](lenses.md#the-brief) with these changes: the unit is
the area's chunks instead of a diff, every finding is pre-existing, so leave
`preexisting` at false, and report only what reaches a P0 or P1 consequence
by the table in [SKILL.md](SKILL.md#5-report).

The **contract pass** gets only the area's contract map and its code, and
checks every function against every entry: a teardown that skips optional
state, a write outside the lock the map names, a sentinel a caller does not
handle, an input that reaches a sink before the check the map promises. A
contract the code never meets is a finding; one the map got wrong is a
question that names the line.

Each area is its own bundle, `$bundle/<area>/`, holding a copy of the
manifest, so its candidates, triage and verdicts stay apart from the other
areas'. Each pass writes its JSON to `$bundle/<area>/lens.json` and
`$bundle/<area>/contract.json`. Each pass checks its own file with
`python3 "$SK/findings-check.py" "$bundle/<area>" <file>` and corrects what
it reports. Once both are back, run it again on the area with both files in
one call, since each run rewrites the candidates file:
`python3 "$SK/findings-check.py" "$bundle/<area>" "$bundle/<area>/lens.json"
"$bundle/<area>/contract.json"`.

The area's rule files come from the same router a review uses. A scan has no
diff, so it routes a diff from the empty tree to `$rev`, where every line of
the area is added: the path rules select, and so does a rule keyed to an
identifier the area's code names:

```sh
jq -n '$ARGS.positional | map({path: .})' --args <file>... > "$bundle/<area>/files.json"
git diff --no-color --no-ext-diff --no-textconv --no-relative --src-prefix=a/ --dst-prefix=b/ \
  "$(git hash-object -t tree /dev/null)" "$rev" -- <file>... > "$bundle/<area>/whole.diff"
python3 "$SK/route-rules.py" "$bundle/<area>/files.json" "$bundle/<area>/whole.diff" "$SK/rules/paths" \
  > "$bundle/<area>/routed-files.json"
```

The diff flags are the ones review-bundle.sh reads a diff with, so the
user's diff configuration cannot change what the router parses. Each brief
takes the rule files listed under `rules` in
`$bundle/<area>/routed-files.json`.

## Verify and keep the serious ones

Triage and verify every valid finding exactly as in
[verification.md](verification.md), with the area's bundle, so every valid
finding is grouped and every group gets a verdict. Two differences: the
report keeps only confirmed P0 and P1 and lists the rest in coverage by title,
and a confirmed finding also
names the commit that introduced it (`git log -L <start>,<end>:<path> "$rev"`
or `git blame "$rev" -- <path>` on the quoted lines), since a scan finding has no PR of its own.

Before reporting a confirmed finding, search for an issue that already has
it: `python3 "$SK/memory.py" search --file <path> --state open --strict
--limit 20 <words>`, then `show KEY` on each hit. Cite a duplicate instead of
raising it again.

## Report

List each confirmed P0 and P1 with its path and line, trigger, consequence,
quoted evidence, level reason and introducing commit, then the questions that
stayed unproven on a protected subject, then the coverage. Nothing is posted
or filed from a scan. Offer an issue draft for each finding through
[codetrial-contribute](../codetrial-contribute/SKILL.md), and send a
security finding through the private handoff in [comments.md](comments.md).
File only after the user confirms.
