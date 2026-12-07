#!/bin/sh
# Make a fresh repository with only the introducing revision and its ancestors.
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
mode=historical
if [ "${1:-}" = --kit ] && [ "$#" -ge 2 ]; then
    kit=$(CDPATH= cd -- "$2" && pwd -P)
    if [ ! -f "$kit/SKILL.md" ] || [ ! -d "$kit/rules" ]; then
        echo 'invalid comparison kit' >&2
        exit 2
    fi
    mode=comparison
    shift 2
fi
[ "$#" = 2 ] || {
    echo 'usage: prepare.sh [--kit DIR] CASE OUTDIR' >&2
    exit 2
}
python3 -I - "$here/replay" "$1" << 'PYTHON'
import json
import sys
from pathlib import Path

sys.path.insert(0, sys.argv[1])
from score import check_case

check_case(json.loads(Path(sys.argv[2]).read_text()))
PYTHON
head=$(jq -er '.introduced_commit | select(test("^[a-f0-9]{40}$"))' "$1")
base=$(jq -er '.base_commit | select(test("^[a-f0-9]{40}$"))' "$1")
[ "$(git rev-parse "$head^1")" = "$base" ] || {
    echo 'base is not first parent' >&2
    exit 1
}
source=$(git rev-parse --show-toplevel)
mkdir "$2"
out=$(CDPATH= cd -- "$2" && pwd -P)
cd "$out"
git init -q worktree
cd worktree
# The replay reads only the head and its first parent, the base.
git fetch -q --depth=2 --no-tags --no-write-fetch-head "$source" "$head"
git -c advice.detachedHead=false checkout -q --detach "$head"

# Resolve links before opening historical files or copying a comparison kit. An
# escaping link would expose files outside the blind input set.
python3 -I - "$PWD" "${kit:-$PWD}" << 'PYTHON'
import os
import sys
from pathlib import Path

worktree = Path(sys.argv[1]).resolve()
for root in {Path(arg).resolve() for arg in sys.argv[1:]}:
    for directory, directories, files in os.walk(root):
        if Path(directory) == worktree and ".git" in directories:
            directories.remove(".git")
        for name in directories + files:
            path = Path(directory) / name
            if name == ".git":
                raise SystemExit("unexpected Git metadata in replay inputs")
            if path.is_symlink():
                if Path(os.readlink(path)).is_absolute():
                    raise SystemExit("absolute link in replay inputs")
                try:
                    path.resolve(strict=True).relative_to(root)
                except (OSError, RuntimeError, ValueError):
                    raise SystemExit("replay input contains an unresolved or external link")
PYTHON
rel=.claude/skills/codetrial-review
# A kit review-bundle.sh cannot route with is no kit.
if [ ! -f "$rel/SKILL.md" ] || [ ! -f "$rel/rules/paths" ]; then
    printf '%s\n' '{"excluded":"no-kit"}' > "$out/inputs.json"
    exit 0
fi

# Keep current bundling tools out of the reviewer inputs. Route files using the
# chosen kit's rules and its own router where it has one, including bundles
# prepared for a historical kit which predates the no-experience flag.
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT
cp "$here"/commit-sizes.py "$here"/review-lifecycle.py "$here"/memory.py "$here"/review-bundle.sh "$here"/diff-path.awk "$tools/"
chosen=${kit:-$PWD/$rel}
cp -RL "$chosen/rules" "$tools/"
for file in SKILL.md lenses.md comments.md verification.md \
    review-plan.py findings-check.py test-without-fix.py; do
    [ ! -f "$chosen/$file" ] || cp "$chosen/$file" "$tools/"
done
router=$chosen
if [ ! -f "$router/route-rules.py" ]; then
    router=$here
fi
cp "$router/route-rules.py" "$tools/"
if [ -f "$router/diffmodel.py" ]; then
    cp "$router/diffmodel.py" "$tools/"
elif grep -q '^import diffmodel' "$router/route-rules.py"; then
    # Another parser would route by rules this router never saw.
    echo "kit route-rules.py needs its diffmodel.py: $router" >&2
    exit 2
fi
sh "$tools/review-bundle.sh" --no-experience --local "$out/bundle" "$base" > /dev/null
if [ "$mode" = comparison ]; then
    # Swap after bundling so the kit comparison cannot become part of the diff.
    rm -rf "$rel"
    mkdir -p "$rel"
    cp -R "$kit/." "$rel/"
fi
printf '%s\n' 'Project history unavailable; review source and current code directly. See memory-status.json and refresh diagnostics.' > "$out/bundle/history.md"
printf '%s\n' '{"outcome":"skipped","reason":"replay cutoff"}' > "$out/bundle/memory-status.json"
provenance=$(python3 "$here/review-lifecycle.py" kit "$head" --checkout "$PWD")
fingerprint=$(printf '%s\n' "$provenance" | jq -er '.kit_worktree_fingerprint | select(test("^[a-f0-9]{16}$"))')
jq -n --arg mode "$mode" --arg head "$head" --arg base "$base" --arg kit "$fingerprint" \
    '{mode:$mode, head:$head, base:$base, kit_fingerprint:$kit,
      command:["env","GH_TOKEN=none","codex","exec","--sandbox","read-only","Review ../bundle using the local review brief. Return JSON findings, dismissed and model."]}' > "$out/inputs.json"
