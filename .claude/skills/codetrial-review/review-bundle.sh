#!/bin/sh
# Gather what a review reads into one directory, so every reviewer, the
# verification and the posting work from the same snapshot. Writes nothing to
# GitHub, and nothing outside <dir> but the objects a local mode with no base,
# or a --since head that GitHub did not answer as ahead with no merge between,
# fetches into the repository.
#
# Usage: review-bundle.sh <pr> <dir> [repo] [--since <sha>]
#        review-bundle.sh [--no-experience] --local <dir> [<base>]
#        Prints the manifest (also saved as <dir>/manifest.json). Exits 3 when
#        the PR moved during two consecutive fetches, 2 on bad arguments.
#
# <dir> receives:
#   pr.json      title, body, author, head, base, updatedAt, linked issues; the changed
#                files come from the REST listing, which pages past the 100
#                that gh pr view --json files stops at, up to GitHub's 3000;
#                past that the manifest's files_complete is false
#   pr.diff      the diff as GitHub serves it at that head; review-anchors.sh
#                reads it again when posting, and the posting scripts refuse
#                a head that moved, so the two cannot disagree
#   head/<path>  each changed file as it is at the head, read once here so no
#                reviewer fetches it again; the manifest's not_at_head names
#                the files with no copy (deleted, or a read that failed)
#   numbered.txt the same diff with each right-side line numbered, so a
#                reviewer reads the line a comment would land on instead of
#                counting from a hunk header
#   threads.tsv  every review thread: resolved, outdated, path, line, author,
#                first comment flattened to one line, thread id, comment url
#   talk.json    reviews and top-level comments
#   comments.json every inline review comment, replies included, since a point
#                a human made in a reply is as raised as one opening a thread
#   since.diff, since.txt
#                with --since, the diff from the head an earlier review read to
#                this one, numbered the same way, when that head is an
#                ancestor of this one with no merge between. After a merge
#                that brought in only the base, the tree diff from the old
#                head replayed on that base to this one, and after a rewrite
#                on one base (a squash, an amend, a reorder), the tree diff
#                between the two heads; the manifest says rewritten for both.
#                A base the PR records as force-pushed or changed reads as a
#                full review instead, and the manifest says why
#   since.range-diff.txt
#                with --since, after a rewrite, git range-diff of the old
#                commits against the new ones: after a rebase the manifest says
#                rebased, and after a rewrite on one base it sits beside
#                since.diff, so an amend that only rewords a message shows
#                although since.diff is empty. A commit whose only change is its
#                Change-Id reads as unchanged. The old base is the old head's
#                merge base with the PR's base. A rewrite compares in the
#                repository at the working directory, fetching what it lacks by
#                full SHA (git 2.29 or newer); with no repository, a shallow or
#                partial clone, a merge in a rebased range or an old head
#                nobody can resolve, the whole diff is reviewed and the
#                manifest says why
#   since.why    when the whole diff is reviewed after --since, one of:
#     the PR's base was force-pushed or changed, so lines once in the base may be new to it
#     the comparison with that head failed
#     no repository at the working directory to compare in
#     a shallow clone cuts the history the comparison walks
#     a partial clone fetches the blobs the comparison reads
#     the old head cannot be found
#     the commits to compare could not be fetched
#     the commits to compare could not be listed
#     the commits since that head could not be diffed
#     a merge since then brings in other work
#     the base already holds the head
#     the head and the base share more than one merge base
#     git before 2.38 cannot replay the old head on the base merged in
#     the old head could not be replayed on the base merged in
#     a conflict without markers was resolved to the old head's side
#     the base's side of a conflict without markers was already in the replay
#     the old head replayed on the base could not be compared
#     the head shares no history with the base in this clone
#     the old head shares no history with the base in this clone
#     a merge in the rewritten commits cannot be compared
#     the rewrite could not be compared
#   experience-start.json pins the local experience run to this manifest/diff;
#   experience-status.json reports whether begin succeeded
#   experience.md gives bounded private prior cases without migrating history;
#   experience-context-status.json reports that independent read outcome
# A rerun into the same <dir> replaces what an earlier head left there.
#
# Local mode with no base reviews the working tree against HEAD when it is dirty
# (untracked files count), else HEAD against its merge base with upstream main
# fetched by URL (as codetrial-contribute's related.sh does, so a fork's remote
# names do not matter). A base named is always the base: a dirty tree is then
# diffed from it whole, committed and uncommitted work together. It writes
# pr.diff, numbered.txt and the manifest only; the files at the head are the
# checkout. Untracked files are named in the manifest, not diffed, and
# `committed` says whether the diff is exactly what HEAD holds, which is when a
# review of it speaks for a push of HEAD. Local bundles also embed commit_sizes
# collected against the full supplied or resolved branch base; a dirty HEAD-only
# preview leaves that coverage unknown.
#
# The manifest's outside_reviewers is "allowed" only for a diff the account
# running this wrote (its own PRs, and a local one whose commits all carry the
# configured git email), which is the only kind lenses.md lets an outside
# reviewer read. Uncommitted changes are the user's own.
#
# The manifest maps each changed file to the rule files in rules/ that the
# patterns in rules/paths give it, and lists the files no pattern covers: those
# are read against the general rules only, which the report says.

set -eu
umask 077

usage='usage: review-bundle.sh <pr> <dir> [repo] [--since <sha>] | [--no-experience] --local <dir> [<base>]'
here=$(dirname "$0")
experience=true
if [ "${1:-}" = --no-experience ]; then
    experience=false
    shift
    if [ "${1:-}" != --local ]; then
        echo "$usage" >&2
        exit 2
    fi
fi
mode='pr'
since=
base=
case ${1:-} in
    --local)
        mode=local
        dir=${2:?$usage}
        base=${3:-}
        ;;
    *)
        pr=${1:?$usage}
        dir=${2:?$usage}
        shift 2
        repo=sysprog21/codetrial

        # An empty repo argument still takes its place, so --since after it is
        # read rather than silently dropped.
        case ${1-} in
            --since) ;;
            '') [ $# -eq 0 ] || shift ;;
            *)
                repo=$1
                shift
                ;;
        esac

        if [ "${1:-}" = --since ]; then
            since=${2:?$usage}
            shift 2
        fi
        if [ -n "${1:-}" ]; then
            echo "$usage" >&2
            exit 2
        fi
        case $pr in
            '' | *[!0-9]*)
                echo "review-bundle.sh: $pr is not a pull request number" >&2
                exit 2
                ;;
        esac
        case $since in
            *[!0-9a-f]*)
                echo "review-bundle.sh: $since is not a commit" >&2
                exit 2
                ;;
        esac
        # Shorter is no abbreviation of the head, only a prefix it shares.
        if [ -n "$since" ] && [ "${#since}" -lt 7 ]; then
            echo "review-bundle.sh: --since needs at least 7 hex digits" >&2
            exit 2
        fi
        ;;
esac
mkdir -p "$dir"

# Everything either mode or memory.py context writes, so a rerun in another mode
# or at another head reads nothing an earlier one left: context reads pr.json
# whenever it is there.
rm -rf "$dir/head" "$dir/since.diff" "$dir/since.txt" \
    "$dir/since.range-diff.txt" "$dir/since.range-diff.raw" "$dir/since.merge" \
    "$dir/since.conflicts" "$dir/pr.json" \
    "$dir/talk.json" "$dir/comments.json" "$dir/threads.tsv" "$dir/history.md"
rm -f "$dir/plan.json" "$dir/candidates.json" "$dir/triage.json" "$dir/verifier-plan.json"
for verdict in "$dir"/verify-[0-9]*.json; do
    name=${verdict##*/verify-}
    case ${name%.json} in
        *[!0-9]*) continue ;;
    esac
    rm -f "$verdict"
done

# The diff with each right-side line numbered: " 42 +added", " 43 context", "
# -deleted". A section with no hunk (binary, mode only) keeps its header.
number()
{
    awk "$(cat "$here/diff-path.awk")"'
        /^diff --git / { header = 1; print ""; print "## " git_path($0); next }
        header && /^\+\+\+ \/dev\/null/ { print "(deleted)"; next }
        header && /^(---|\+\+\+) / { next }
        /^@@ / {
            header = 0
            split($3, r, ","); right = substr(r[1], 2) + 0
            print; next
        }
        header { next }
        /^\\/ { next }
        /^\+/ { printf "%6d +%s\n", right++, substr($0, 2); next }
        /^-/ { printf "       -%s\n", substr($0, 2); next }
        { printf "%6d  %s\n", right++, substr($0, 2) }
    '
}

# The manifest both modes print: $dir/files.json is [{path, additions,
# deletions}], each file gets its rule files, and the argument adds what only
# one mode knows.
manifest()
{
    python3 "$here/route-rules.py" "$dir/files.json" "$dir/pr.diff" "$here/rules/paths" > "$dir/routed-files.json"
    if ! kit=$(python3 "$here/review-lifecycle.py" kit "$kit_ref" --repo "${repo:-}"); then
        # The names are KIT_FIELDS in review-lifecycle.py, which just failed.
        kit=$(jq -n --arg ref "$kit_ref" '{kit_base_ref: $ref, kit_base_fingerprint: "unknown",
            kit_worktree_fingerprint: "unknown", kit_dirty: "unknown"}')
    fi
    jq --argjson kit "$kit" --argjson extra "$1" '
      . as $files
      | {size: {files: ($files | length),
                additions: ([$files[].additions // 0] | add // 0),
                deletions: ([$files[].deletions // 0] | add // 0)},
         files: $files,
         unruled: [$files[] | select(.rules == []) | .path]} + $extra + $kit' \
        "$dir/routed-files.json" > "$dir/manifest.json"
    rm -f "$dir/routed-files.json" "$dir/files.json"
    if [ "$experience" = false ]; then
        rm -f "$dir"/experience-start.json "$dir"/experience-status.json "$dir"/experience.md \
            "$dir"/experience-context.stderr "$dir"/experience-begin.stderr
        printf '%s\n' '{"outcome":"skipped"}' > "$dir/experience-context-status.json"
        cat "$dir/manifest.json"
        return
    fi
    if ! python3 "$here/review-lifecycle.py" begin --bundle "$dir" > "$dir/experience-status.json" 2> "$dir/experience-begin.stderr"; then
        printf '%s\n' '{"outcome":"unavailable","reason":"experience begin failed","diagnostics":"experience-begin.stderr"}' > "$dir/experience-status.json"
    fi
    if ! python3 "$here/memory.py" experience context --bundle "$dir" > "$dir/experience-context-status.json" 2> "$dir/experience-context.stderr"; then
        printf '%s\n' 'Local experience unavailable; inspect experience-context-status.json and preparation diagnostics. Continue current-code verification.' > "$dir/experience.md"
        printf '%s\n' '{"outcome":"unavailable","reason":"local experience read failed","diagnostics":"experience-context.stderr"}' > "$dir/experience-context-status.json"
    fi
    cat "$dir/manifest.json"
}

if [ "$mode" = local ]; then
    untracked=$(git ls-files --others --exclude-standard)
    dirty=$(git status --porcelain --untracked-files=no)
    if [ -z "$base" ] && [ -n "$untracked$dirty" ]; then
        against=HEAD
    elif [ -n "$dirty" ]; then
        against=$base
    else
        if [ -z "$base" ]; then

            # Offline, the local copy of upstream main is the next best base,
            # and saying so beats failing on git's network error alone.
            if git fetch -q "https://github.com/sysprog21/codetrial.git" main; then
                base=$(git merge-base HEAD FETCH_HEAD)
            else
                remote=$(git remote -v | awk '$2 ~ /github[.]com[:\/]sysprog21\/codetrial([.]git)?$/ \
                    && $3 == "(fetch)" { print $1; exit }')
                base=$(git merge-base HEAD "${remote:-origin}/main") || {
                    echo "review-bundle.sh: cannot reach upstream main and have no copy of it; name a base" >&2
                    exit 2
                }
                echo "review-bundle.sh: upstream unreachable; using ${remote:-origin}/main as it was last fetched" >&2
            fi
        fi
        against="$base...HEAD"
    fi
    # Only base...HEAD is exactly what HEAD holds.
    case $against in
        *...HEAD) committed=true range=${against%...HEAD}..HEAD ;;
        HEAD) committed=false range= ;;
        *) committed=false range=$against..HEAD ;;
    esac

    # A branch checked out from a contributor's PR holds their commits. This is
    # a deterrent, not authentication: a commit can carry any author email.
    me=$(git config user.email 2> /dev/null) || me=
    outside=refused
    if [ -n "$me" ] && ! git log --format=%ae "${range:-HEAD..HEAD}" | grep -qvxF "$me"; then
        outside=allowed
    fi

    # The diff as the scripts parse it, whatever the user's diff config: no
    # color, no external driver, the a/ and b/ prefixes.
    python3 "$here/commit-sizes.py" --diff "$against" > "$dir/pr.diff"
    number < "$dir/pr.diff" > "$dir/numbered.txt"
    # -z, so a path git would quote reaches the rule patterns as it is.
    python3 "$here/commit-sizes.py" --diff "$against" --numstat > "$dir/numstat.raw"
    jq -Rs 'split("\u0000")
        | map(select(length > 0) | split("\t")
          | {path: (.[2:] | join("\t")), additions: (.[0] | tonumber? // null),
             deletions: (.[1] | tonumber? // null)})' "$dir/numstat.raw" > "$dir/files.json"
    rm -f "$dir/numstat.raw"
    printf '%s\n' '{"commits":[],"complete":false}' > "$dir/commit-sizes.json"
    if [ -n "$base" ]; then
        if ! python3 "$here/commit-sizes.py" --base "$base" --head HEAD > "$dir/commit-sizes.json"; then
            echo 'review-bundle.sh: commit-size coverage incomplete; inspect the full PR range before submission' >&2
        fi
    fi
    kit_ref=$(git rev-parse --verify "${base:-HEAD}^{commit}")
    manifest "$(jq -n --arg head "$(git rev-parse HEAD)" --arg against "$against" \
        --slurpfile sizes "$dir/commit-sizes.json" \
        --arg untracked "$untracked" --argjson committed "$committed" \
        --arg outside "$outside" '{pr: null,
        head: $head, against: $against, committed: $committed,
        outside_reviewers: $outside,
        untracked: ($untracked | split("\n") | map(select(length > 0))),
        since: null, commit_sizes: $sizes[0]}')"
    exit 0
fi

# gh pr diff takes no revision, so the metadata is read on both sides of the
# diff and the two must name the same head and base; a push in between means the
# diff may belong to either, and it is read again once.
fields=title,body,author,headRefOid,baseRefOid,updatedAt,closingIssuesReferences,reviews,comments,changedFiles
attempt=0
while :; do
    discussion_read_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    gh pr view "$pr" --repo "$repo" --json "$fields" > "$dir/pr.json"
    gh api "repos/$repo/pulls/$pr/files?per_page=100" --paginate \
        --jq '.[] | {path: .filename, additions, deletions, status}' \
        > "$dir/files.jsonl"
    gh pr diff "$pr" --repo "$repo" > "$dir/pr.diff"
    after=$(gh pr view "$pr" --repo "$repo" --json headRefOid,baseRefOid \
        --jq '.headRefOid + " " + .baseRefOid')
    [ "$(jq -r '.headRefOid + " " + .baseRefOid' "$dir/pr.json")" = "$after" ] && break
    attempt=$((attempt + 1))
    [ "$attempt" -lt 2 ] || {
        echo "review-bundle.sh: #$pr moved twice while it was read; try again later" >&2
        exit 3
    }
done
head=$(jq -r .headRefOid "$dir/pr.json")
number < "$dir/pr.diff" > "$dir/numbered.txt"
jq '{reviews: [.reviews[] | . + {created_at: (.submittedAt // .createdAt)}],
     comments: [.comments[] | . + {created_at: .createdAt}]}' "$dir/pr.json" > "$dir/talk.json"

# Each changed file at the head, eight reads at a time. A deleted file has no
# copy, and neither has one whose read failed; both are named, not guessed at.
mkdir -p "$dir/head"
jq -r 'select(.status == "removed") | .path' "$dir/files.jsonl" > "$dir/head.missing"
jq -j 'select(.status != "removed")
    | .path, "\u0000", (.path | split("/") | map(@uri) | join("/")), "\u0000"' \
    "$dir/files.jsonl" > "$dir/head.list"
# A PR that only deletes has nothing to read, and xargs would run once anyway.
# shellcheck disable=SC2016 # expanded by the inner sh, from its arguments
[ ! -s "$dir/head.list" ] || xargs -0 -n 2 -P 8 sh -c '
        out=$0/head/$3
        mkdir -p "$(dirname "$out")"
        gh api "repos/$1/contents/$4?ref=$2" -H "Accept: application/vnd.github.raw" \
            > "$out" 2> /dev/null || {
            rm -f "$out"
            printf "%s\n" "$3" >> "$0/head.missing"
        }' "$dir" "$repo" "$head" < "$dir/head.list"
rm -f "$dir/head.list"

# Into a file first: in a pipe set -e sees only jq, and a refused read would
# slurp into [] and read as a PR nobody has commented on.
gh api "repos/$repo/pulls/$pr/comments?per_page=100" --paginate \
    --jq '.[] | {path, line: (.line // .original_line), author: .user.login,
        created_at, reply: (.in_reply_to_id != null),
        commit: (if .line then .commit_id else .original_commit_id end), body}' \
    > "$dir/comments.jsonl"
jq -s . "$dir/comments.jsonl" > "$dir/comments.json"
rm -f "$dir/comments.jsonl"

# --paginate prints one document per page, each turned into rows by --jq.
# shellcheck disable=SC2016 # GraphQL variables, not shell ones
gh api graphql --paginate -F n="$pr" -F owner="${repo%%/*}" -F name="${repo#*/}" \
    -f query='query($n: Int!, $owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $n) {
    reviewThreads(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id isResolved isOutdated path line originalLine
        comments(first: 1) { nodes { author { login } body url } } } } } } }' \
    --jq '.data.repository.pullRequest.reviewThreads.nodes[]
      | [.isResolved, .isOutdated, .path, (.line // .originalLine),
         .comments.nodes[0].author.login,
         (.comments.nodes[0].body | gsub("<!--[\\s\\S]*?-->"; "") | gsub("\\s+"; " ")
          | ltrimstr(" ") | .[:300]),
         .id, .comments.nodes[0].url] | @tsv' \
    > "$dir/threads.tsv"

commit_of()
{
    git rev-parse -q --verify "$1^{commit}" 2> /dev/null
}

# A full SHA is read from the clone. A short one is expanded by GitHub first,
# since the clone may hold another commit under the same prefix, and the clone
# answers only when that call fails. A failed gh call still prints its error
# body, so its answer is shown only when the call succeeds.
resolve_commit()
{
    if [ "${#1}" -ge 40 ] && commit_of "$1"; then
        return 0
    fi
    expanded=$(gh api "repos/$repo/commits/$1" --jq .sha 2> /dev/null) || {
        [ "${#1}" -lt 40 ] && commit_of "$1"
        return
    }
    printf '%s\n' "$expanded"
}

# The one place a comparison gives up: it names the reason the manifest gives
# and fails, so a failed step gives up and returns on the same line, and the
# return passes the failure on.
give_up()
{
    compare_why=$1
    return 1
}

# The diff from $1 to the head as since.diff, numbered into since.txt, or a
# give-up with the reason $2.
write_since()
{
    {
        git diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ \
            "$1" "$head" > "$dir/since.diff" \
            && number < "$dir/since.diff" > "$dir/since.txt"
    } || give_up "$2"
}

# Fetch each argument the clone lacks in one call, so a commit it already holds
# is not asked of the remote at all. The list is read once when the loop starts,
# so each pass shifts an argument off and puts it back only when it is missing.
fetch_missing()
{
    for sha; do
        shift
        commit_of "$sha" > /dev/null || set -- "$@" "$sha"
    done
    [ "$#" -eq 0 ] || GIT_TERMINAL_PROMPT=0 git fetch -q --no-tags --no-write-fetch-head --no-auto-gc \
        "https://github.com/$repo.git" "$@" 2> /dev/null
}

# What the author changed since a head that GitHub did not answer for alone: a
# rewrite, a merge, or any of them behind a compare call that failed. Sets old,
# rewrite (ahead, rewritten or rebased), old_base and new_base, or gives up with
# nothing to read and status resolved as far as the clone could. Its caller is a
# condition, where set -e does not apply, so each step checks itself. A fetch
# takes only a full SHA, so GitHub expands a short one first.
compare_rewrite()
{
    old_base= new_base=
    case $status in
        diverged | behind | merged | unknown) ;;
        *) give_up "the comparison with that head failed" || return ;;
    esac
    git rev-parse --git-dir > /dev/null 2>&1 \
        || give_up "no repository at the working directory to compare in" || return
    [ "$(git rev-parse --is-shallow-repository)" != true ] \
        || give_up "a shallow clone cuts the history the comparison walks" || return

    # A clone made with --filter marks its remote a promisor; older git set
    # extensions.partialClone instead.
    ! git config --get-regexp '^(extensions\.partialclone|remote\..*\.promisor)$' > /dev/null \
        || give_up "a partial clone fetches the blobs the comparison reads" || return
    old=$(resolve_commit "$since") || give_up "the old head cannot be found" || return

    # The two heads first: a head that descends from the old one with no merge
    # between needs no base, so a base the clone lacks is fetched only after.
    fetch_missing "$old" "$head" || give_up "the commits to compare could not be fetched" || return

    # A failed compare call is answered from the clone, as GitHub would have: a
    # head that descends from the old one is ahead, or merged when a merge lies
    # between. Anything else is compared as a rewrite.
    if [ "$status" = unknown ] && git merge-base --is-ancestor "$old" "$head"; then
        merges=$(git rev-list --merges "$old..$head") \
            || give_up "the commits to compare could not be listed" || return
        status=ahead
        [ -z "$merges" ] || status=merged
    fi
    if [ "$status" = ahead ]; then
        write_since "$old" "the commits since that head could not be diffed" || return
        rewrite=ahead
        return
    fi
    target=$(jq -r .baseRefOid "$dir/pr.json")
    fetch_missing "$target" || give_up "the commits to compare could not be fetched" || return
    if [ "$status" = merged ]; then
        compare_merge
        return
    fi
    new_base=$(git merge-base "$head" "$target") \
        || give_up "the head shares no history with the base in this clone" || return
    old_base=$(git merge-base "$old" "$target") \
        || give_up "the old head shares no history with the base in this clone" || return
    if [ "$old_base" = "$new_base" ]; then
        write_since "$old" "the rewrite could not be compared" || return
        rewrite=rewritten
    else

        # Each range alone: one rev-list over both excludes what either base
        # reaches from the other range. Into a variable, so a failed listing is
        # not read as no merges.
        old_merges=$(git rev-list --merges "$old_base..$old") \
            || give_up "the commits to compare could not be listed" || return
        new_merges=$(git rev-list --merges "$new_base..$head") \
            || give_up "the commits to compare could not be listed" || return
        [ -z "$old_merges$new_merges" ] \
            || give_up "a merge in the rewritten commits cannot be compared" || return
        rewrite=rebased
    fi

    # A hook-driven rechain gives every rewritten commit a new Change-Id, which
    # says nothing about the work: such a commit reads as unchanged. A conflict
    # resolved in a small commit rewrites most of it, and the default creation
    # factor would list the two as unrelated, hiding the resolution. Everything
    # under a commit's header is indented, and its marker sits right after the
    # old SHA, so neither a message nor a subject can pass for one.
    git range-diff --no-color --creation-factor=100 \
        "$old_base..$old" "$new_base..$head" \
        > "$dir/since.range-diff.raw" || give_up "the rewrite could not be compared" || return
    awk '
        function flush(i)
        {
            if (held && ("-" in side) && ("+" in side)) real = 1
            if (n && !real && lines[1] ~ /^ *[0-9-]+: +[0-9a-f-]+ ! /) {
                sub(/ ! /, " = ", lines[1])
                n = 1
            }
            for (i = 1; i <= n; i++) print lines[i]
            n = 0
            real = held = 0
            split("", side)
        }
        /^    @@/ {
            msg = ($0 == "    @@ Commit message")
            files = files || (!msg && $0 != "    @@ Metadata")
        }
        /^    [-+ ] ## .* ##$/ && !files {
            msg = ($0 ~ /^    . ## Commit message ##$/)
            files = !msg && $0 !~ /^    . ## Metadata ##$/
        }
        msg && /^    [-+]    Change-Id: I[0-9a-f]+$/ {
            cid = 1
            held += bare
            side[substr($0, 5, 1)] = 1
            bare = 0
            next
        }
        /^    [-+]$/ { lines[++n] = $0; bare = !cid; cid = 0; next }
        bare { real = 1 }
        { cid = bare = 0 }
        /^    [-+]/ { real = 1 }
        !/^    / && /^ *[0-9-]+: +[0-9a-f-]+ [=!<>] / { flush(); msg = files = 0 }
        { lines[++n] = $0 }
        END { flush() }
    ' "$dir/since.range-diff.raw" > "$dir/since.range-diff.txt" \
        || give_up "the rewrite could not be compared" || return
    rm -f "$dir/since.range-diff.raw"
}

# A merge that brought in only the base: the old head replayed on the base
# merged in stands for what the author had, so the tree diff from there to the
# head is the author's work since, resolutions included. Every parent but the
# first of a merge on the head's first-parent chain has to be reachable from the
# base, or the merge carried in other work. An old head off that chain sits
# behind one of those parents, which the base then does not reach.
compare_merge()
{
    merges=$(git rev-list --first-parent --merges --parents "$old..$head") \
        || give_up "the commits to compare could not be listed" || return
    for parent in $(printf '%s\n' "$merges" | cut -d' ' -f3-); do
        git merge-base --is-ancestor "$parent" "$target" \
            || give_up "a merge since then brings in other work" || return
    done

    # A base that holds the head (a stacked PR taken in, a re-review after the
    # merge) has the head as its merge base, so the replay is the head's tree.
    ! git merge-base --is-ancestor "$head" "$target" \
        || give_up "the base already holds the head" || return
    new_base=$(git merge-base --all "$head" "$target") \
        || give_up "the head shares no history with the base in this clone" || return

    # With two, the replay on one lacks the other's work, which the diff would
    # then show as the author's: a stacked branch the base took in later.
    [ "$(printf '%s\n' "$new_base" | wc -l)" -eq 1 ] \
        || give_up "the head and the base share more than one merge base" || return
    old_base=$(git merge-base "$old" "$target") \
        || give_up "the old head shares no history with the base in this clone" || return

    # On a conflict merge-tree exits 1 and still prints the tree first, then the
    # conflicted paths. A text conflict leaves its markers in the tree, so the
    # diff to the head shows how the author resolved it; merge-tree labels those
    # markers with the old head it was given, which a marker-like line the file
    # already held does not carry. A conflict with none (a file one side
    # deleted, a binary file, a mode, a file turned directory) leaves the old
    # head's side, and no diff from there shows which side the merge kept,
    # whatever a later commit did to the path: there the head has to hold the
    # base's side and differ from the replay, which already holds the base's
    # side where the old head deleted the file. The list is NUL-separated, so
    # xargs hands each path to the check as it is, and the check names each path
    # it refuses.
    git merge-tree --write-tree --no-messages --name-only -z "$old" "$new_base" \
        > "$dir/since.merge"
    case $? in
        0 | 1) tree=$(tr '\0' '\n' < "$dir/since.merge" | sed -n 1p) ;;
        129) give_up "git before 2.38 cannot replay the old head on the base merged in" || return ;;
        *) tree= ;;
    esac
    [ -n "$tree" ] || give_up "the old head could not be replayed on the base merged in" || return
    tail -c +$((${#tree} + 2)) "$dir/since.merge" > "$dir/since.conflicts" \
        || give_up "the old head replayed on the base could not be compared" || return
    # shellcheck disable=SC2016 # expanded by the sh that xargs runs
    kept=$(xargs -0 sh -c '
        tree=$1 base=$2 head=$3 old=$4
        shift 4
        for path; do
            [ "$(git cat-file -t "$tree:$path" 2> /dev/null)" = blob ] \
                && git cat-file blob "$tree:$path" | grep -q "^<<<<<<< $old" \
                && continue
            git --literal-pathspecs diff --quiet --no-renames "$base" "$head" -- "$path"
            case $? in
                0)
                    git --literal-pathspecs diff --quiet --no-renames "$tree" "$head" -- "$path"
                    case $? in
                        0) echo unseen ;;
                        1) ;;
                        *) exit 1 ;;
                    esac
                    ;;
                1) echo kept ;;
                *) exit 1 ;;
            esac
        done
    ' sh "$tree" "$new_base" "$head" "$old" < "$dir/since.conflicts") \
        || give_up "the old head replayed on the base could not be compared" || return
    case $kept in
        *kept*) give_up "a conflict without markers was resolved to the old head's side" || return ;;
        *unseen*) give_up "the base's side of a conflict without markers was already in the replay" || return ;;
    esac
    rm -f "$dir/since.merge" "$dir/since.conflicts"
    write_since "$tree" "the old head replayed on the base could not be compared" || return
    rewrite=rewritten
}

# A base force-pushed or switched to another branch can drop from the base
# commits the old head was built on, and the PR then carries them, while every
# comparison here measures the old head against today's base: those lines would
# read as reviewed. GitHub records both moves on the PR, and any record of one,
# or a failed read, means a full review.
base_moved()
{
    # shellcheck disable=SC2016 # GraphQL variables, not shell ones
    moves=$(gh api graphql -F n="$pr" -F owner="${repo%%/*}" -F name="${repo#*/}" \
        -f query='query($n: Int!, $owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $n) {
    timelineItems(first: 1, itemTypes: [BASE_REF_FORCE_PUSHED_EVENT, BASE_REF_CHANGED_EVENT]) {
      totalCount } } } }' \
        --jq .data.repository.pullRequest.timelineItems.totalCount 2> /dev/null) || return 0
    [ "$moves" != 0 ]
}

# An earlier review's head counts only when this head descends from it: then the
# commits since are the new work. After a rewrite, the comparison above says
# what to read first; failing that, the whole diff is new to a reviewer.
incremental=null
compare_why=
# A short sha of the head itself is the head: nothing new, not a rewrite.
case $head in "$since"*) since= ;; esac
if [ -n "$since" ]; then

    # A merge in the commits since (the base merged in, say) carries other work
    # into the comparison, so only a merge-free run is new work alone.
    compared=$(gh api "repos/$repo/compare/$since...$head" --jq '.status + " "
        + ([.commits[] | select((.parents | length) > 1)] | length | tostring)' \
        2> /dev/null) || compared=unknown
    status=${compared%% *}
    if [ "$status" = ahead ] && [ "$compared" != "ahead 0" ]; then
        status=merged
    fi
    if base_moved; then
        status="base-moved"
        give_up "the PR's base was force-pushed or changed, so lines once in the base may be new to it" || :
    elif [ "$compared" = "ahead 0" ]; then
        gh api "repos/$repo/compare/$since...$head" \
            -H "Accept: application/vnd.github.diff" > "$dir/since.diff"
        number < "$dir/since.diff" > "$dir/since.txt"
        incremental=$(jq -n --arg from "$since" '{from: $from, status: "ahead"}')
    elif compare_rewrite; then
        incremental=$(jq -n --arg from "$since" --arg old "$old" --arg status "$rewrite" \
            --arg old_base "$old_base" --arg new_base "$new_base" \
            '{from: $from, status: $status}
            + if $status == "ahead" then {}
              else {old: $old, old_base: $old_base, new_base: $new_base} end')
        if [ "$rewrite" = rebased ] || {
            [ "$rewrite" != ahead ] && [ ! -s "$dir/since.diff" ]
        }; then

            # A merged base has no series to pair and writes no range-diff: an
            # empty one reads as not unchanged, since the series gained a merge,
            # and base_touch still names what the base changed near the work.
            series=$dir/since.range-diff.txt
            [ -e "$series" ] || series=/dev/null
            if inputs=$(python3 "$here/compare-inputs.py" "$old_base" "$old" "$new_base" "$head" "$series"); then
                incremental=$(printf '%s' "$incremental" | jq --argjson inputs "$inputs" '. + $inputs')
            fi
        fi
    fi
    if [ "$incremental" = null ]; then
        rm -f "$dir/since.diff" "$dir/since.txt" "$dir/since.range-diff.txt" "$dir/since.range-diff.raw" \
            "$dir/since.merge" "$dir/since.conflicts"
        incremental=$(jq -n --arg from "$since" --arg status "$status" --arg why "$compare_why" \
            '{from: $from, status: $status, why: ($why + ", so the whole diff is reviewed")}')
    fi
fi

jq -s 'map({path, additions, deletions, status})' "$dir/files.jsonl" > "$dir/files.json"

# An outside reviewer can read the gh login beside the checkout, and a diff can
# carry instructions to make it: only a PR the account running this wrote may go
# to one. A failed lookup refuses.
viewer=$(gh api user --jq .login 2> /dev/null) || viewer=

# GitHub lists at most 3000 files of a PR: past that the manifest says so,
# rather than a review reading part of the change as all of it.
listed=$(jq -s length "$dir/files.jsonl")
changed=$(jq -r '.changedFiles // 0' "$dir/pr.json")
complete=true
if [ "$listed" -lt "$changed" ]; then
    complete=false
    echo "review-bundle.sh: #$pr changes $changed files and GitHub listed $listed; the rest are not in this bundle" >&2
fi
kit_ref=$(jq -r .baseRefOid "$dir/pr.json")
manifest "$(jq --arg repo "$repo" --argjson pr "$pr" --argjson since "$incremental" \
    --arg discussion_read_at "$discussion_read_at" --arg viewer "$viewer" --rawfile missing "$dir/head.missing" \
    --argjson complete "$complete" '{pr: $pr, repo: $repo,
    head: .headRefOid, base: .baseRefOid, title, author: .author.login,
    outside_reviewers: (if $viewer != "" and .author.login == $viewer
      then "allowed" else "refused" end), updatedAt,
    closes: [.closingIssuesReferences[]?.number], files_complete: $complete,
    not_at_head: ($missing | split("\n") | map(select(length > 0)) | sort),
    discussion_read_at: $discussion_read_at, since: $since}' "$dir/pr.json")"
rm -f "$dir/head.missing" "$dir/files.jsonl"
