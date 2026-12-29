#!/usr/bin/env bash

# Keep one GitHub issue in step with a scheduled check: audit.yml and
# structure.yml each track what they find this way.
#
#   scripts/track-issue.sh TITLE BODY_FILE CLEAN      # CLEAN is true or false
#
# The issue is the one the workflow bot opened under TITLE. A run that is not
# clean opens it, or refreshes it and reopens a closed one, and comments only
# when the `Findings fingerprint:` line of BODY_FILE changed, so subscribers
# hear of a change and not of every run. A clean run closes it. Needs GH_TOKEN
# and GH_REPO.
#
# Bash, unlike the scripts beside it, for pipefail: a failed `gh api` must stop
# the script, not reach jq as an empty list that reads as "no issue yet".
set -euo pipefail

case $#:${3:-} in
    3:true | 3:false) ;;
    *)
        echo "usage: ${0##*/} TITLE BODY_FILE CLEAN, where CLEAN is true or false" >&2
        exit 2
        ;;
esac
title=$1
body=$2
clean=$3

fingerprint()
{
    sed -n '/^Findings fingerprint:/p'
}

# gh refuses --slurp with --jq, so filter the slurped pages with jq. Closed
# issues count too: reopening keeps existing subscribers.
found=$(gh api --paginate --slurp --method GET "repos/$GH_REPO/issues" \
    -f state=all -f 'creator=github-actions[bot]' -f per_page=100 \
    | jq -r --arg title "$title" '[.[][] | select(.pull_request == null and .user.login == "github-actions[bot]" and .title == $title)][0] // empty | "\(.number) \(.state) \(.closed_at // "")"')

# Not a here-string: the gate parses every script with dash, which refuses one.
read -r issue state closed << EOF
$found
EOF

if [ "$clean" = true ]; then

    # The clean body replaces the old fingerprint (the structure step's drops
    # it), so findings that return later count as a change and notify again.
    if [ "$state" = open ]; then
        gh issue edit "$issue" --body-file "$body"
        gh issue close "$issue" --reason completed
    fi
    exit 0
fi

if [ -z "$issue" ]; then
    gh issue create --title "$title" --body-file "$body"
    exit 0
fi

current=$(fingerprint < "$body")
previous=$(gh issue view "$issue" --json body --jq .body | fingerprint)

# Keep the old fingerprint until notification succeeds so a failure retries, but
# skip the comment if a failed edit left it posted. Only comments since a close
# count, so recurring findings notify again.
if [ "$previous" != "$current" ]; then
    notified=$(gh api --paginate --slurp "repos/$GH_REPO/issues/$issue/comments" \
        | jq -r --arg since "$closed" '[.[][] | select(.user.login == "github-actions[bot]" and .created_at > $since)] | last | .body // ""' \
        | fingerprint)
    if [ "$notified" != "$current" ]; then
        gh issue comment "$issue" --body-file "$body"
    fi
fi
gh issue edit "$issue" --body-file "$body"
if [ "$state" = closed ]; then
    gh issue reopen "$issue"
fi
