#!/bin/sh
# Rebuild tests/browser/durations.json from the logs of the last successful push
# runs of check.yml on main. Needs `gh`, signed in. Run it from the repository
# root, on runs from after the timing reporter landed.
#
#   scripts/refresh-browser-durations.sh [RUNS]     # RUNS defaults to 5
#
# Each log goes to a file first, so a run whose log cannot be fetched stops the
# refresh instead of leaving a median over fewer runs. The logs go in a
# temporary directory and the new record in a file beside the old one, both
# removed on exit or on a signal. The record is replaced by a rename inside its
# own directory, which cannot leave half a file, and only once the new one is
# complete, so a failed step leaves the tree as it was.
set -eu

runs=${1:-5}
case $runs in
    [1-9] | [1-9][0-9]) ;;
    *)
        echo "RUNS must be 1..99" >&2
        exit 2
        ;;
esac

record=tests/browser/durations.json
work=$(mktemp -d "${TMPDIR:-/tmp}/browser-durations.XXXXXX")
new=

# Cleanup stays on EXIT, and each signal exits so that it runs in dash, bash and
# the like, and the script stops instead of resuming after the handler.
trap 'rm -rf "$work"; [ -z "$new" ] || rm -f "$new"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

ids=$(gh run list --workflow check.yml --branch main --event push \
    --status success --limit "$runs" --json databaseId -q '.[].databaseId')
for id in $ids; do
    gh run view "$id" --log > "$work/$id.log"
done

# Joined before the rebuild, so a log that cannot be read stops the refresh
# instead of leaving a median over what was read.
cat "$work"/*.log > "$work/all"
new=$(mktemp "$record.XXXXXX")
python3 scripts/browser-durations.py < "$work/all" > "$new"
chmod 644 "$new"
mv "$new" "$record"
