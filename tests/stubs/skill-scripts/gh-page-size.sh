#!/bin/sh
# A gh whose GraphQL answers only issue pages of FAKE_MAX_PAGE (default 4) or
# fewer, as GitHub's does for the issue sweep's query: it fails with the same
# unexplained error above that size, whatever the repository holds.
case "$*" in
    "api user --jq .login") echo viewer ;;
    "api graphql --paginate"*)
        size=$(printf '%s' "$*" | sed -n 's/.*issues(states: OPEN, first: \([0-9][0-9]*\),.*/\1/p')
        if [ -z "$size" ]; then
            echo "gh-page-size.sh: the query names no issue page size" >&2
            exit 2
        fi
        if [ "$size" -gt "${FAKE_MAX_PAGE:-4}" ]; then
            echo "gh: Something went wrong while executing your query." >&2
            exit 1
        fi
        cat "$FAKE_PAGE"
        ;;
    *collaborators*) printf 'maint\nviewer\n' ;;
    *)
        echo "unexpected gh call: $*" >&2
        exit 1
        ;;
esac
