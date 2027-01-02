#!/bin/sh

# Validate the messages and authors of the commits whose object IDs arrive on
# standard input.
#
# The shared body of the pre-push hook and of the pull-request commit-log step
# in .github/workflows/check.yml, so the rules live in scripts/git-commit-msg.sh
# alone and cannot drift into a second list that agrees with the first only by
# accident.

set -u

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
message_hook="$script_dir/git-commit-msg.sh"
failed=0

# Dependabot writes its own subjects and unwrapped link bodies, and nothing it
# offers makes either fit. Its commits are skipped by author, so anything a
# person adds to the same branch is still read. Who counts as Dependabot is
# decided in scripts/hashchain.py alone.
commits=$(cat)

# --bot-only asks a narrower question of the same address: whether every commit
# on standard input is Dependabot's, with at least one to judge. The indent gate
# asks it before letting a pull request's formatting drift through as a report.
if [ "${1:-}" = --bot-only ]; then
    printf '%s\n' "$commits" | python3 "$script_dir/hashchain.py" bots --all
    exit
fi

nl='
'
bots=$(printf '%s\n' "$commits" | python3 "$script_dir/hashchain.py" bots) || exit 1

person=""
while read -r commit; do
    [ -n "$commit" ] || continue
    case "$nl$bots$nl" in *"$nl$commit$nl"*) continue ;; esac
    shown=$(git show -s --format='%an <%ae>%n%B' "$commit") || exit 1
    author=${shown%%"$nl"*}
    message=${shown#"$author"}
    message=${message#"$nl"}
    refused=0
    printf '%s\n' "$message" | "$message_hook" --stored - || refused=1

    # A branch is mostly one person's, who is judged once.
    if [ "$author" != "$person" ]; then
        if printf '%s\n' "$author" | "$message_hook" --author -; then
            person=$author
        else
            echo "Then take the commit over: git commit --amend --reset-author for HEAD; for an older one, mark it edit in git rebase -i and amend it there" >&2
            refused=1
        fi
    fi
    [ "$refused" -eq 1 ] || continue

    # Through cat -v: a subject is text on its way to a terminal or a CI log,
    # and an escape sequence in one can rewrite what the reader sees around it.
    printf 'Invalid commit: %s\n' \
        "$(git show -s --format='%h %s' "$commit" | cat -v)" >&2
    failed=1

    # A loop that cannot read its input (a heredoc that cannot be created) ran
    # nothing, and that is not a pass.
done << EOF || exit 1
$commits
EOF

exit "$failed"
