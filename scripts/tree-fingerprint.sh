#!/bin/sh
# Name the working tree for gate receipts using HEAD, the tracked diff against
# it, and each untracked, non-ignored path with its type and contents.

set -eu
cd "${1:-$(dirname "$0")/..}"
head=$(git rev-parse --verify --quiet HEAD) || exit 1
cd "$(git rev-parse --show-toplevel)"
root=$(pwd -P)
tmp=${TMPDIR:-/tmp}
case $tmp in
    /*) ;;
    *) tmp=/tmp ;;
esac
tmp=$(cd "$tmp" 2> /dev/null && pwd -P) || tmp=$(cd /tmp && pwd -P)
# Scratch files must be invisible to this scan and any concurrent scan.
case "$tmp/" in
    "${root%/}/"*) tmp=$(git rev-parse --absolute-git-dir) ;;
esac
scratch=$(mktemp -d "$tmp/codetrial-fingerprint.XXXXXX")
trap 'rm -f "$scratch"/paths "$scratch"/regular "$scratch"/tree; rmdir "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

git ls-files -o --exclude-standard -z > "$scratch/paths"
git diff HEAD --binary --no-ext-diff --no-textconv --no-color > "$scratch/tree"
tracked=$(git hash-object --stdin < "$scratch/tree")
: > "$scratch/regular"
{
    printf 'codetrial worktree v2\0%s\0%s\0' "$head" "$tracked"

    # Keep NUL-delimited paths and link targets intact, even with newlines. Git
    # lists an embedded repository as a directory, without its contents.
    # shellcheck disable=SC2016 # expanded by the inner sh, from its arguments
    xargs -0 sh -eu -c '
        regular=$1
        shift
        for path; do
            printf "%s\0" "$path"
            if [ -L "$path" ]; then
                printf "link\0"
                readlink -- "$path"
                printf "\0"
            elif [ -f "$path" ] && [ -r "$path" ]; then
                # Staged, the execute bit is the mode of the file.
                if [ -x "$path" ]; then
                    printf "executable\0"
                else
                    printf "file\0"
                fi
                printf "%s\0" "$path" >> "$regular"
            elif [ -f "$path" ]; then
                # Named without its contents, which cannot be read.
                printf "unreadable\0"
            elif [ -d "$path" ]; then
                printf "directory\0"
            else
                # Gone since the listing, or not a kind git keeps.
                printf "other\0"
            fi
        done' sh "$scratch/regular" < "$scratch/paths"

    # An empty path ends the typed path records. Each file record has exactly
    # one hash in that same order, batched to avoid a process per file.
    printf '\0'
    if [ -s "$scratch/regular" ]; then
        xargs -0 git hash-object --no-filters -- < "$scratch/regular"
    fi
} > "$scratch/tree"
git hash-object --stdin < "$scratch/tree"
