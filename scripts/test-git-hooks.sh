#!/bin/sh

# Exercise the git hooks against a scratch repository.
#
# The hooks are the one part of this tree with no other gate behind them: they
# run on a contributor's machine, in a directory this repository's tests never
# look at, and a hook that stops rejecting is indistinguishable from a hook that
# passes. Every case below is one that was checked by hand while the hooks were
# written, which is exactly the set that would otherwise be checked by hand
# again on the next edit and eventually not at all.
#
# Scratch repository rather than this one: a test that stages files has to stage
# them somewhere, and it must not be here.

set -u

# The commit-msg hook judges by whether git will open an editor, which git says
# with GIT_EDITOR=:. Pre-commit runs this suite inside a commit, often a -m one,
# so the setting is cleared here and given only to the cases about it.
unset GIT_EDITOR

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
failures=0
cases=0

work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

fail()
{
    echo "  FAIL  $1" >&2
    failures=$((failures + 1))
}

# `expected` is an exit status, `label` says what the case is about. The command
# runs with its output captured, and the output is printed only when the case
# fails: a passing run says nothing, a failing one says everything. It is also
# left in $work/last.out for `contains` to read.
expect()
{
    expected=$1
    label=$2
    shift 2
    cases=$((cases + 1))
    output=$("$@" 2>&1)
    status=$?
    printf '%s\n' "$output" > "$work/last.out"
    [ "$status" -eq "$expected" ] && return 0
    fail "$label (exit $status, expected $expected)"
    printf '%s\n' "$output" | sed 's/^/        /' >&2
}

contains()
{
    label=$1
    file=$2
    pattern=$3
    cases=$((cases + 1))
    grep -q "$pattern" "$file" && return 0
    fail "$label (no /$pattern/ in $file)"
}

absent()
{
    label=$1
    file=$2
    pattern=$3
    cases=$((cases + 1))
    grep -q "$pattern" "$file" || return 0
    fail "$label (unexpected /$pattern/ in $file)"
}

# Through the installed hook rather than the script it wraps, so a wrapper that
# resolves the wrong path fails these cases instead of passing them.
#
# Invoked through `expect`, which shellcheck cannot follow. 0.9.0 calls that
# SC2317 and newer versions SC2329, and CI runs the older one.
# shellcheck disable=SC2317,SC2329
message()
{
    printf '%s\n' "$1" | "$hooks/commit-msg" -
}

# The scratch repository carries copies of the scripts, so the installer links
# what a real clone would link and the hooks resolve their own paths the way
# they will in the field.
mkdir -p "$work/repo/scripts" || exit 1
cp "$ROOT"/scripts/git-*.sh "$ROOT/scripts/git-commit-msg.awk" \
    "$ROOT/scripts/check-commit-log.sh" "$ROOT/scripts/check-secrets.py" \
    "$ROOT/scripts/check-cjk.py" "$ROOT/scripts/check-added-lines.py" \
    "$ROOT/scripts/check-interactive-review.py" "$ROOT/scripts/hashchain.py" "$ROOT/scripts/gate-note.py" \
    "$ROOT/scripts/check-gate-evidence.py" "$ROOT/scripts/env-check.sh" \
    "$ROOT/scripts/install-git-hooks.sh" "$ROOT/scripts/indent.sh" \
    "$work/repo/scripts/" || exit 1
for config in .editorconfig .shellcheckrc rust-toolchain.toml; do
    [ -e "$ROOT/$config" ] && cp "$ROOT/$config" "$work/repo/$config"
done
cd "$work/repo" || exit 1

# The contributor's own git configuration stays out: a global core.hooksPath
# would send every case below to a directory the installer refuses by design.
GIT_CONFIG_GLOBAL=/dev/null
GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM
git init -q . || exit 1
git config user.email hooks@test
git config user.name "Hook Test"
git config commit.gpgsign false

# Nested commits exercise hooks without launching this suite again. A setting of
# this scratch repository, so nothing exported by a user can switch it.
git config codetrial.hookSuite true

# Asked of git, not spelled `.git/hooks`: a contributor with a global
# core.hooksPath sends the installer somewhere else, and assertions against the
# default path would then test a directory nothing writes to. Joined by hand, as
# the installer does, for git before 2.31.
hooks=$(git rev-parse --git-path hooks) || exit 1
case "$hooks" in /*) ;; *) hooks=$PWD/$hooks ;; esac

echo "  HOOKS   installer"
expect 0 "installer installs the hooks" ./scripts/install-git-hooks.sh
for hook in commit-msg pre-commit pre-push prepare-commit-msg; do
    expect 0 "installer installs an executable $hook" test -x "$hooks/$hook"
done
expect 2 "installer rejects an unknown flag" ./scripts/install-git-hooks.sh --bogus

expect 0 "the check agrees with the install" ./scripts/install-git-hooks.sh --check
expect 0 "a second install changes nothing" ./scripts/install-git-hooks.sh
absent "a second install writes no hook" "$work/last.out" "HOOK \|UPDATE"

# Git skips a hook without the executable bit and says nothing, so the check has
# to look at the bit as well as the bytes, and the installer has to restore it.
chmod -x "$hooks/pre-commit"
expect 1 "the check refuses a hook git would skip" \
    ./scripts/install-git-hooks.sh --check
expect 0 "the installer restores the bit" ./scripts/install-git-hooks.sh
rm -f "$hooks/pre-commit"
expect 1 "the check refuses a missing hook" ./scripts/install-git-hooks.sh --check
./scripts/install-git-hooks.sh > /dev/null 2>&1

# A wrapper an older installer wrote is still ours: it is reported as stale and
# rewritten, not kept as a hook somebody else owns. Single quotes on purpose:
# the wrapper is what expands them.
# shellcheck disable=SC2016
printf '#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/scripts/git-pre-commit.sh" "$@"\n' \
    > "$hooks/pre-commit"
expect 1 "the check refuses an older wrapper" ./scripts/install-git-hooks.sh --check
expect 0 "the installer upgrades an older wrapper" ./scripts/install-git-hooks.sh
contains "the upgrade is reported" "$work/last.out" "UPDATE  pre-commit"

# An installer that overwrites is an installer that deletes somebody's work, so
# a name it wants but does not own is kept, and the install fails: that hook is
# not in effect, and a zero exit would say it was.
rm -f "$hooks/pre-push"
printf '#!/bin/sh\ncat > "%s"\nexit 0\n' "$work/local.in" > "$hooks/pre-push"
chmod +x "$hooks/pre-push"
expect 1 "installer fails over a hook it did not write" \
    ./scripts/install-git-hooks.sh
contains "installer reports a hook it did not write" "$work/last.out" "FOREIGN.*left in place"
contains "installer says how to keep both" "$work/last.out" "pre-push.local"
contains "installer names that hook as not in effect" "$work/last.out" "FOREIGN"
contains "installer left the user's hook as it was" "$hooks/pre-push" 'exit 0'
expect 1 "the check refuses a hook it did not write" \
    ./scripts/install-git-hooks.sh --check

# The integration the message asks for: the user's hook moved beside ours runs
# after it, with the refs ours read on stdin.
mv "$hooks/pre-push" "$hooks/pre-push.local"
expect 0 "a hook moved to .local is installed behind ours" \
    ./scripts/install-git-hooks.sh
contains "the check names the hook behind ours" "$work/last.out" "then pre-push.local"
expect 0 "uninstalling puts the user's hook back" \
    ./scripts/install-git-hooks.sh --uninstall
contains "the user's hook is restored" "$hooks/pre-push" 'exit 0'
mv "$hooks/pre-push" "$hooks/pre-push.local"
./scripts/install-git-hooks.sh > /dev/null 2>&1

# The release-tag refspec is the installer's to add and to take back, and it
# must leave the remote's own fetch setting alone.
git remote add origin "$work/refspec.git"
expect 0 "the installer adds the release refspec" ./scripts/install-git-hooks.sh
expect 0 "the release refspec is configured" \
    sh -c 'git config --get-all remote.origin.fetch | grep -qxF "+refs/tags/*latest:refs/tags/*latest"'
git config --add remote.origin.fetch '+refs/tags/latest:refs/tags/latest'
git config --add remote.origin.fetch '+refs/tags/desktop-latest:refs/tags/desktop-latest'
expect 0 "reinstalling migrates the earlier exact mappings" ./scripts/install-git-hooks.sh
expect 1 "the exact mappings are removed" sh -c \
    'git config --get-all remote.origin.fetch | grep -qE "^[+]refs/tags/(desktop-)?latest:"'
git config --add remote.origin.fetch '+refs/tags/latest:refs/tags/latest'
expect 0 "uninstalling removes only the release refspec" sh -c \
    './scripts/install-git-hooks.sh --uninstall > /dev/null \
    && ! git config --get-all remote.origin.fetch | grep -qF latest \
    && git config --get-all remote.origin.fetch | grep -qxF "+refs/heads/*:refs/remotes/origin/*"'
git remote remove origin
mv "$hooks/pre-push" "$hooks/pre-push.local"
./scripts/install-git-hooks.sh > /dev/null 2>&1

# A foreign hook beside a .local already there: moving it would overwrite one of
# the user's two hooks, so the advice must not be to move it.
printf '#!/bin/sh\nexit 0\n' > "$hooks/commit-msg.local"
chmod +x "$hooks/commit-msg.local"
mv "$hooks/commit-msg" "$work/commit-msg.ours"
printf '#!/bin/sh\nexit 0\n' > "$hooks/commit-msg"
expect 1 "installer fails over a hook with a .local beside it" \
    ./scripts/install-git-hooks.sh
absent "installer does not advise overwriting the .local" "$work/last.out" "mv "
contains "installer says the two need merging" "$work/last.out" "merge the two"
mv "$work/commit-msg.ours" "$hooks/commit-msg"

# What reaches the hook behind ours: the same arguments, stdin byte for byte,
# including trailing blank lines and a missing final newline, and its exit
# status. Ours refusing stops it from running at all.
printf '#!/bin/sh\nprintf "%%s\\n" "$@" > "%s"\ncat > "%s"\nexit 3\n' \
    "$work/local.args" "$work/local.in" > "$hooks/commit-msg.local"
printf 'Add the scratch repository\n\nOne paragraph saying why this exists, wrapped\ninside the limit.\n' \
    > "$work/good.msg"
printf 'refs\n\n\nno final newline' > "$work/stdin"
# The sh -c body expands its own arguments.
# shellcheck disable=SC2016
expect 3 "the hook behind ours decides the status" \
    sh -c '"$1/commit-msg" "$2" < "$3"' sh "$hooks" "$work/good.msg" "$work/stdin"
contains "the hook behind ours gets the arguments" "$work/local.args" "good.msg"
expect 0 "the hook behind ours gets stdin unaltered" \
    cmp -s "$work/stdin" "$work/local.in"
rm -f "$work/local.in"
printf 'bad subject\n' > "$work/bad.msg"
# The sh -c body expands its own arguments.
# shellcheck disable=SC2016
expect 1 "ours refusing stops the hook behind it" \
    sh -c '"$1/commit-msg" "$2" < /dev/null' sh "$hooks" "$work/bad.msg"
expect 1 "the hook behind ours does not run after ours refused" \
    test -e "$work/local.in"
rm -f "$hooks/commit-msg.local"

# A core.hooksPath outside the repository is usually a global one, shared by
# every repository on the machine, and writing wrappers there would break the
# ones that have no scripts/ to run.
git config core.hooksPath "$work/shared"
expect 1 "installer refuses a shared hooks directory" \
    ./scripts/install-git-hooks.sh
contains "installer says the directory is shared" "$work/last.out" "SHARED"
expect 1 "installer writes nothing into a shared hooks directory" \
    test -e "$work/shared"

# The same directory reached through a symlink inside the repository.
mkdir "$work/shared"
ln -s "$work/shared" linked-hooks
git config core.hooksPath linked-hooks
expect 1 "installer refuses a shared directory behind a symlink" \
    ./scripts/install-git-hooks.sh
expect 0 "installer writes nothing through a symlink to a shared directory" \
    test -z "$(ls "$work/shared")"
rm -f linked-hooks
git config --unset core.hooksPath

# A branch from before the hook scripts existed has nothing to run; refusing
# every commit there for a missing file would only teach --no-verify.
empty=$(git hash-object -t tree /dev/null)
git worktree add -q --detach "$work/old" "$(git commit-tree "$empty" -m old)" || exit 1
# shellcheck disable=SC2016
expect 0 "a checkout without the scripts commits" \
    sh -c 'cd "$1" && "$2/pre-commit"' sh "$work/old" "$hooks"
git worktree remove --force "$work/old"

# Nothing to resolve a checkout from is a hook that cannot run, not one with
# nothing to do, and must not pass as if it had checked something.
expect 1 "a hook that cannot find its checkout" \
    env GIT_DIR="$work/nowhere" "$hooks/pre-commit"

# A merge being concluded runs no script of ours: the tree is already the
# incoming one. A message the rules refuse shows the script did not run.
merge_head=$(git rev-parse --git-path MERGE_HEAD)
: > "$merge_head"
printf 'bad subject\n' > "$work/merge.msg"
expect 0 "a merge runs no script of ours" "$hooks/commit-msg" "$work/merge.msg"
rm -f "$merge_head"

echo "  HOOKS   commit-msg"
expect 0 "a message that follows the rules" \
    message "Add the scratch repository

One paragraph saying why this exists, wrapped inside the
limit the hook enforces."
expect 0 "the rules can be printed" sh "$ROOT/scripts/git-commit-msg.sh" --rules
# Each with a body, so the marker is the only thing the rules can refuse.
body="

One paragraph saying why this exists."
for marker in fixup squash amend; do
    expect 1 "a $marker! subject" message "$marker! Add the scratch repository$body"
    contains "the $marker! refusal names the fold" "$work/last.out" "git commit --amend"
done
for verb in Wiring Wires Lets Wrote Builds; do
    expect 1 "the non-imperative $verb" message "$verb the scratch repository$body"
done
for verb in Seed Alias Bring; do
    expect 0 "the imperative $verb" message "$verb the scratch repository$body"
done
expect 0 "a merge subject is left alone" message "Merge branch 'topic' into main"
expect 1 "a lowercase subject" message "add the scratch repository"
expect 1 "a past-tense subject" message "Added the scratch repository"
expect 1 "a subject ending in a period" message "Add the scratch repository."
# Single quotes on purpose: the backtick is the subject of the case.
# shellcheck disable=SC2016
expect 1 "a subject with a backtick" message 'Add the `scratch` repository'
expect 1 "a conventional-commit prefix" message "feat: add the scratch repository"
expect 1 "a one-word subject" message "Scratch"

# The same classifying as a type prefix, in the other shapes CONTRIBUTING.md
# names; a bracket inside the subject is text.
for subject in "web: Recheck setup" "src/web.rs: Bound the frame" \
    "[Bug] Recheck setup" "[WIP] Recheck setup"; do
    expect 1 "the prefixed subject $subject" message "$subject$body"
done
expect 0 "a bracket that is part of the text" message "Read argv[0] once$body"

# Rule 3 and 4 in full: a subject opens with a capital and ends in a word.
for subject in "1st pass at the scratch repository" '"Add" the scratch repository' \
    "Add the scratch repository!" "Add the scratch repository?" \
    "Add the scratch repository:"; do
    expect 1 "the subject $subject" message "$subject$body"
done

# Rule 5 past the named list: the word without its punctuation, the regular
# inflections by suffix, and words that are not a verb at all.
for subject in "Ensured the scratch repository" "Supports a second runner" \
    "Added, the scratch repository" "Initializing the scratch repository" \
    "Now refuse a stale token" "Also add the scratch repository" \
    "The scratch repository for tests" "Deploys the scratch repository"; do
    expect 1 "the non-imperative $subject" message "$subject$body"
done
for subject in "Focus the lobby" "Address the race" "Embed the font" \
    "Shed the stale cache" "Pass the token on" "Feed the queue" \
    "Spring the trap" "Need a token only once" "Reembed the font"; do
    expect 0 "the imperative $subject" message "$subject$body"
done

# Rule 7, in the shapes a changelog body takes. Each case has words enough, so
# the shape is the only thing to refuse, and each names the complaint it must
# draw: a status alone would pass if the case tripped some other rule.
why="The lobby refused the invite because the stored token had expired."
refused_for()
{
    expect 1 "the body $2" message "$3

$2"
    contains "the body $2 is refused as it should be" "$work/last.out" "$1"
}
subject="Add the scratch repository"
refused_for "says too little" "Fixes it." "$subject"
refused_for "repeats the subject" "Keep the invite when the token expires." \
    "Keep the invite when the token expires"
refused_for "repeats the subject" "Keep the invite when the token expires!" \
    "Keep the invite when the token expires"
refused_for "not the commit" "This commit adds a cache so the lobby keeps its invite." "$subject"
refused_for "not the commit" "The lobby lost the invite. This PR keeps the token." "$subject"
refused_for "changelog line" "Added a cache to the runner. Updated main.rs as well." "$subject"
refused_for "changelog line" "The lobby lost it. Bumped the version so the cache stays warm." "$subject"
refused_for "changelog line" "$why
- Updated web/app.js to recheck setup" "$subject"
refused_for "say it in prose" "Summary:

$why" "$subject"
refused_for "say it in prose" "**Changes**

$why" "$subject"
for text in \
    "This change prevents a silent loss of data in the lobby." \
    "Renamed files are no longer compared by count in the walk." \
    "A body of \"Added a cache. Updated main.rs.\" passed as a reason." \
    "A body of \`Added a cache. Updated main.rs.\` passed as a reason." \
    "$why
Validation: 206 Rust tests passed on the branch." \
    "$why

It now reads:

    lobby: invite kept" \
    "$why
An agent wrote this one.

    Added the cache to main.rs." \
    "$why
An agent wrote this one.

\`\`\`
This commit adds a cache.
\`\`\`"; do
    expect 0 "the body $text" message "$subject

$text"
done

# Rule 6: a trailer runs past 72 only where git reads trailers.
long_prose=$(printf 'word %.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15)
expect 1 "a long trailer-shaped line in the middle of the body" message "$subject

Follow-up: $long_prose

$why"

# The same verdict from every awk the hook may meet: mawk once read a plain
# "Refs #364" on the last line as prose. An awk this machine lacks is named, so
# a run on fewer of them says so.
run_awk()
{
    case $candidate in
        busybox) busybox awk "$@" ;;
        gawk) gawk --posix "$@" ;;
        *) "$candidate" "$@" ;;
    esac
}
for candidate in mawk busybox gawk; do
    if ! command -v "$candidate" > /dev/null 2>&1; then
        echo "  NOTE  $candidate is not installed; its verdicts were not compared"
        continue
    fi
    for last in "Refs #364" "Refs #1, #2 and #3" "Refs: owner/repo#5"; do
        cases=$((cases + 1))
        printf '%s\n\n%s\n\n%s\n' "$subject" "$why" "$last" \
            | LC_ALL=C run_awk -f "$ROOT/scripts/git-commit-msg.awk" > /dev/null
        [ $? -eq 17 ] || fail "$candidate reads \"$last\" on the last line as prose"
    done
done

# With no editor (-m, -F) git stores "#" lines as written, so the hook judges
# them; in an editor it strips them, and so does the hook. Invoked through
# `expect`, as message() is above.
# shellcheck disable=SC2317,SC2329
noeditor()
{
    printf '%s\n' "$1" | GIT_EDITOR=: "$hooks/commit-msg" -
}
heading="$subject

$why

## How it works"
expect 1 "a Markdown heading git will store, with no editor" noeditor "$heading"
expect 0 "the same heading in an editor, where git strips it" message "$heading"

# A caller's own GIT_EDITOR=: still gets an editor for --amend or a rebase that
# stops, and git strips the help and status block it wrote, tab and all. That
# block, naming the comment character in its text, is what says so.
amend="$subject

$why

# Please enter the commit message for your changes. Lines starting
# with '#' will be ignored, and an empty message aborts the commit.
#
# On branch topic
#	modified:   web/app.js"
expect 0 "an editor git opened despite an exported GIT_EDITOR=:" noeditor "$amend"

# Git cuts only at its own scissors line, and only in an editor (-v): a line
# merely shaped like one is stored with everything below it.
loose_cut="$subject

$why

-------- >8 --------
Co-authored-by: Claude <noreply@anthropic.com>"
expect 2 "a credit below a line shaped like scissors, in an editor" message "$loose_cut"
expect 2 "the same, with no editor" noeditor "$loose_cut"

# -v leaves its diff right below git's line, and git cuts there in any mode; the
# same line typed without one is a comment git strips, and what follows it is
# stored.
cut_line="# ------------------------ >8 ------------------------"
verbose_cut="$subject

$why

$cut_line
# Do not modify or remove the line above.
# Everything below it will be ignored.
diff --git a/web/app.js b/web/app.js
+Co-authored-by: Claude <noreply@anthropic.com>"
expect 0 "the diff -v writes below git's scissors line, in an editor" message "$verbose_cut"
git config commit.cleanup verbatim
expect 0 "the same under verbatim, which -v still cuts" message "$verbose_cut"
git config --unset commit.cleanup
typed_cut="$subject

$why

$cut_line
Co-authored-by: Claude <noreply@anthropic.com>"
expect 2 "git's scissors line typed with no diff below, which git keeps after" \
    message "$typed_cut"
git config commit.cleanup scissors
expect 0 "the same line under the scissors mode, which cuts there" message "$typed_cut"
git config --unset commit.cleanup

# Under core.commentChar=auto git writes its block with the character it chose,
# here ";", and its scissors line with it too; a line of the block that git
# strips would otherwise be judged too long, and the diff's credit with it.
auto_cut="$subject

$why

;
; Please enter the commit message for your changes. Lines starting with ';' will be ignored.
;
; ------------------------ >8 ------------------------
; Do not modify or remove the line above.
; Everything below it will be ignored.
diff --git a/web/app.js b/web/app.js
+Co-authored-by: Claude <noreply@anthropic.com>"
git config core.commentChar auto
expect 0 "the chosen character's block is stripped and its scissors cut, under auto" \
    message "$auto_cut"
expect 0 "and a message with no block of git's keeps the default, under auto" \
    message "$subject

$why"
git config --unset core.commentChar

# A comment line naming the comment character again is a message's own text
# under -m, not git's editor block, so git stores it and it is judged.
expect 1 "a -m comment line that repeats the comment character" noeditor "$subject

$why

# see #12, α"

# The cleanup modes a configuration can name, against what git stores.
git config commit.cleanup strip
expect 0 "strip drops a comment git would drop, with no editor" noeditor "$subject

$why

# α"
git config commit.cleanup whitespace
expect 1 "whitespace keeps a comment git would keep, in an editor" message "$subject

$why

# α"
git config --unset commit.cleanup

# A subject that would fit any commit names none.
for subject in "Fix bug" "Update the code" "Minor changes" "Fix tests again" \
    "Fix : bug"; do
    expect 1 "the vague subject $subject" message "$subject$body"
    contains "the refusal says why" "$work/last.out" "would fit any commit"
done
expect 0 "a short subject that names its change" message "Fix a typo$body"

# A pull request title: the subject rules alone, with no body to require.
# Invoked through `expect`, as message() is above.
# shellcheck disable=SC2317,SC2329
title()
{
    printf '%s\n' "$1" | sh "$ROOT/scripts/git-commit-msg.sh" --subject -
}
expect 0 "a title that follows the subject rules" title "Recheck setup after the picker closes"
expect 1 "a title with a bracketed tag" title "[Bug] Lobby broken"
expect 1 "a title past 50 characters" \
    title "Explain site data when the peer lobby cannot store an invite"
expect 1 "a title shaped like git's merge subject is still the author's" \
    title "Merge branch 'topic' into main."
expect 0 "only the first line of a title is judged" title "Recheck setup
Co-authored-by: Claude <noreply@anthropic.com>"

# The refused text is still in the file, and the refusal says how to reuse it;
# from standard input there is no file to point at.
printf 'Added the scratch repository\n\nOne paragraph saying why.\n' > "$work/refused.msg"
expect 1 "a refused message file" "$hooks/commit-msg" "$work/refused.msg"
contains "the refusal says the message is kept" "$work/last.out" "git commit -v -e -F"
contains "the refusal names the rewrap" "$work/last.out" "scripts/commit-reflow.py"
expect 1 "a refused message on standard input" message "Added the scratch repository$body"
absent "no file to point at on standard input" "$work/last.out" "git commit -v -e -F"

# A subject that only names a file says where, not what, and the refusal says
# so.
for subject in \
    "Update web/interview.js" \
    "Update web/interview.js and web/app.js" \
    "Fix app.js" \
    "Modify README.md" \
    "Update README" \
    "Tweak the scripts/test.sh" \
    "Update docs/" \
    "Update .gitignore" \
    "Update src/web/ and web/app.js"; do
    expect 1 "the file-only subject $subject" message "$subject$body"
    contains "the refusal says why" "$work/last.out" "where the change is, not what it does"
done
for subject in \
    "Update web/interview.js to recheck setup" \
    "Fix the app.js crash on empty input" \
    "Update the lobby" \
    "Update CI/CD" \
    "Fix input/output" \
    "Correct Math.floor" \
    "Fix Promise.all" \
    "Remove web/old.js" \
    "Rename a.js to b.js" \
    "Move scripts/a.sh scripts/b.sh" \
    "Add scripts/wait-for-server.sh"; do
    expect 0 "the subject $subject" message "$subject$body"
done
expect 1 "a subject past 50 characters" \
    message "Add the scratch repository the hook tests run inside of"
expect 1 "a body with no blank line above it" message "Add the repository
Body on the second line."
expect 1 "a subject with no body" message "Add the scratch repository"
expect 1 "a body of whitespace only" message "Add the scratch repository

   "
expect 1 "a body of comments only" message "Add the scratch repository

# Please enter the commit message for your changes."
expect 1 "a body line past 72 characters" message "Add the repository

This line exists to run past the seventy-two column limit that the hook is
supposed to enforce, and it does."

# A Greek letter rather than the punctuation an editor actually substitutes,
# because the byte width is the point and a fixture should look like one.
expect 1 "a non-ASCII message" message "Add the repository

The rejected character is a Greek alpha, α, standing in for whatever an
editor autocorrected."

# The wrap limit gives way for exactly the tokens a wrap would have to break.
url="https://github.com/sysprog21/codetrial/blob/main/docs/provider-cost-and-degradation.md"
expect 0 "a link alone on a line past 72 characters" message "Add the repository

See $url
for the reasoning."
expect 0 "a file name longer than a line, in a sentence" message "Add the repository

The change is in scripts/some-directory/another-directory/yet-another-directory/a-rather-long-file-name.sh today."
expect 0 "a long path with a line number" message "Add the repository

See scripts/some-directory/another-directory/yet-another-directory/a-rather-long-file-name.sh:123 for it."
expect 1 "a link that fits on a line of its own, beside prose" message "Add the repository

See https://github.com/sysprog21/codetrial/pull/123 for the discussion that led here."
expect 0 "a long human co-author trailer" message "Add the repository

One paragraph saying why this exists.

Co-authored-by: Ada Lovelace <1234567+ada-the-countess@users.noreply.github.com>"
expect 1 "a sentence with a colon is not a trailer" message "Add the repository

Note: this sentence is long enough on its own to run past the limit that the hook enforces."
expect 1 "short file names do not stretch the limit" message "Add the repository

This sentence uses foo.rs and bar.rs and baz.rs and qux.rs and needs wrapping."
expect 1 "prose past 72 characters beside a link" message "Add the repository

This sentence is long enough on its own to run past the limit, and it also names $url
so only the sentence is at fault."
expect 1 "a body line past 72 characters with no link" message "Add the repository

This line exists to run past the seventy-two column limit that the hook is
supposed to enforce, and it does."

# A message whose last line is the case: the one place a credit or a closing
# reference does its work.
with_last()
{
    with_status=$1
    with_label=$2
    expect "$with_status" "$with_label" message "Add the scratch repository

One paragraph saying why this exists.

$3"
}

# An attribution names a tool, not a collaborator. A person who shares a tool's
# name, or works where it is made, is still credited.
for credit in \
    "Co-Authored-By: Claude <noreply@anthropic.com>" \
    "Co-authored-by: Agent <codex@openai.com>" \
    "Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>" \
    "Co-authored-by: Copilot <198982749+copilot[bot]@users.noreply.github.com>" \
    "Generated with [Claude Code](https://claude.com/claude-code)" \
    "Assisted-by: Claude:claude-opus-5" \
    "Assisted-by: Claude Code" \
    "Co-authored-by: Claude <claude@anthropic.com>" \
    "Co-authored-by: Claude Opus 4.5 (1M context) <noreply@anthropic.com>" \
    "Co-authored-by: ChatGPT <noreply@openai.com>" \
    "Co-authored-by: aider (gpt-5) <noreply@aider.chat>" \
    "Co-authored-by: Amp <amp@ampcode.com>" \
    "Co-authored-by: Jules <161369871+google-labs-jules[bot]@users.noreply.github.com>" \
    "Co-authored-by: Bot <161369871+google-labs-jules[bot]@users.noreply.github.com>" \
    "Signed-off-by: Bot <noreply@anthropic.com>" \
    "AI-Assisted-By: Claude" \
    "Generated-by: Aider" \
    "Assisted-by: Bot <codex@openai.com>" \
    "Session: https://claude.ai/code/session_01abc" \
    "Generated by Codex." \
    "Assisted-by: Claude <claude@anthropic.com>" \
    "Generated-by: ChatGPT <ai@example.com>" \
    "Generated with Amp" \
    "Generated with Jules" \
    "Created with Cursor" \
    "Co-authored-by: Grok <noreply@x.ai>" \
    "Made by an AI"; do
    with_last 2 "the AI attribution $credit" "$credit"
    contains "the refusal names the attribution" "$work/last.out" "AI attribution"
done
for credit in \
    "Co-authored-by: Claude Shannon <claude@example.com>" \
    "Reported-by: jules-92" \
    "Co-authored-by: Ada Lovelace <ada@anthropic.com>" \
    "Assisted-by: Ada Lovelace <ada@example.com>" \
    "Assisted-by: Claude Shannon <claude@example.com>" \
    "Co-authored-by: Aider Smith <aider@example.com>" \
    "Co-authored-by: Amp Nguyen <amp@example.com>" \
    "Co-authored-by: Devin <devin@example.com>" \
    "Co-authored-by: Jules <jules@example.org>" \
    "Created with cursor (0, 0) to cover empty input." \
    "Created with an AI-generated fixture for the parser." \
    "Made with cursor positions saved in the file." \
    "Written by Claude Shannon in 1948." \
    "Written by Claude Builder in 1948." \
    "Skip files generated by codex in the walk."; do
    with_last 0 "the credit $credit" "$credit"
done
expect 2 "an attribution on a merge, which the style rules leave alone" \
    message "Merge branch 'topic' into main

Generated by Codex"
expect 3 "an autosquash subject that also credits a tool" \
    message "fixup! Add the scratch repository

Generated by Codex"
expect 4 "a directory where a message should be" \
    sh "$ROOT/scripts/git-commit-msg.sh" "$work"

# The status is documented in scripts/git-commit-msg.sh: 3 is a broken rule and
# a credit together, and 4 is a message or a rules file that cannot be used.
expect 4 "a message file that is not there" \
    sh "$ROOT/scripts/git-commit-msg.sh" "$work/no-such.msg"
mv scripts/git-commit-msg.awk "$work/git-commit-msg.awk"
expect 4 "a rules file that is not there" message "Add the scratch repository

One paragraph saying why this exists."
printf 'this is { not awk\n' > scripts/git-commit-msg.awk
expect 4 "a rules file awk cannot parse, whose status 2 is not a credit" message "Add the scratch repository

One paragraph saying why this exists."
mv "$work/git-commit-msg.awk" scripts/git-commit-msg.awk
expect 3 "a broken rule and a credit in one message" \
    message "add the scratch repository

One paragraph saying why this exists.

Co-Authored-By: Claude <noreply@anthropic.com>"

# A message a commit already holds had no scissors cut and no comments stripped
# by git, so a line that looks like either hides nothing. In the editor git cuts
# only at its own scissors line, which the cases above cover; a line shaped like
# one is stored.
# shellcheck disable=SC2317,SC2329
stored()
{
    printf '%s\n' "$1" | sh "$ROOT/scripts/git-commit-msg.sh" --stored -
}
under_scissors="Add the scratch repository

One paragraph saying why this exists.

-------- >8 --------
Co-authored-by: Claude <noreply@anthropic.com>"
expect 2 "a credit under a scissors-looking line, in a stored message" \
    stored "$under_scissors"
expect 2 "the same text in the editor, which git stores as written" \
    message "$under_scissors"
under_comment="Add the scratch repository

One paragraph saying why this exists.

# Generated with Claude Code"
expect 2 "a credit on a comment-looking line, in a stored message" \
    stored "$under_comment"
expect 0 "the same text in the editor, where git strips it" \
    message "$under_comment"
# A Greek letter, as in the ASCII case above: the byte width is the point.
expect 1 "a non-ASCII comment-looking line, in a stored message" \
    stored "Add the scratch repository

One paragraph saying why this exists.

# α"

# A commit made in GitHub's web editor holds CRLF. It is judged on its text, so
# the one thing wrong with this one is the subject, and the refusal says so.
crlf=$(printf 'Update web/interview.js\r\n\r\nRecheck setup before joining.\r\n')
expect 1 "a CRLF message from the web editor, refused for its subject alone" \
    stored "$crlf"
contains "the refusal is about the subject" "$work/last.out" "only names a file"
absent "no complaint about the line endings" "$work/last.out" "printable ASCII"
expect 0 "a CRLF message with a subject that says what changed" \
    stored "$(printf 'Recheck setup after the picker closes\r\n\r\nDevices can change while it is open.\r\n')"
expect 4 "no message given" sh "$ROOT/scripts/git-commit-msg.sh"
git config commit.cleanup verbatim
expect 0 "a comment kept as written under verbatim cleanup" \
    message "Add the scratch repository

# Please enter the commit message for your changes."
git config --unset commit.cleanup
expect 0 "three paragraphs are a note and not a failure" message "Add the scratch repository

First paragraph saying why.

Second paragraph saying more.

Third paragraph saying still more."
contains "the note says how many" "$work/last.out" "3 paragraphs"

# Close finishes an issue and goes last; Closes is accepted. A Refs is context
# in the description.
with_last 1 "a Refs line last" "Refs #12"
contains "the Refs refusal names the alternative" "$work/last.out" "Close #N"
with_last 1 "a Refs with a repository last" "Refs: sysprog21/codetrial#12"
with_last 1 "a References line last, trailing blanks and all" "References #12

"
with_last 1 "several references on the last line" "Refs #11, #12 and sysprog21/codetrial#13."
with_last 1 "an Oxford-comma list of references last" "Refs #11, #12, and #13"
with_last 1 "an issue URL last" "Refs https://github.com/sysprog21/codetrial/issues/12"
with_last 1 "a pull request URL with a fragment last" \
    "Refs https://github.com/sysprog21/codetrial/pull/12#issuecomment-5"
with_last 1 "references separated by a semicolon last" "Refs: #12; #13"
with_last 0 "a sentence that starts with a reference, last" \
    "Refs #12 explains why the old behavior was retained."
with_last 0 "a Close line last" "Close #12"
with_last 0 "a Closes line last, which is accepted too" "Closes #12"
expect 0 "a Refs in the description with a Close last" message "Add the scratch repository

One paragraph saying why this exists. Refs #11 is the first half.
Refs #10 explains the cap.

Close #12"
expect 0 "a Refs in the middle of a paragraph" message "Add the scratch repository

One paragraph saying why this exists, as Refs #12 describes it,
and nothing more."

echo "  HOOKS   prepare-commit-msg"
printf '' > "$work/empty.msg"
expect 0 "an empty message gets the rules" \
    sh ./scripts/git-prepare-commit-msg.sh "$work/empty.msg"
contains "the rules are rendered" "$work/empty.msg" "Commit rules"
contains "the enforced list is what is shown" "$work/empty.msg" "imperative mood"

cp "$work/empty.msg" "$work/once.msg"
expect 0 "reopening the editor preserves the existing guidance" \
    sh ./scripts/git-prepare-commit-msg.sh "$work/empty.msg"
expect 0 "guidance is not duplicated" cmp -s "$work/empty.msg" "$work/once.msg"
contains "guidance includes a change summary" "$work/empty.msg" "Change summary"
contains "guidance names the drafter, which only a person starts" \
    "$work/empty.msg" "scripts/commit-draft.py"

printf '\n# ------------------------ >8 ------------------------\n+Commit rules, enforced by scripts/git-commit-msg.sh:\n' \
    > "$work/quoted.msg"
expect 0 "a diff quoting the guidance heading is not the guidance" \
    sh ./scripts/git-prepare-commit-msg.sh "$work/quoted.msg"
contains "guidance is added above a diff that quotes it" "$work/quoted.msg" "# Commit rules"

# `git commit -v` puts the diff below a scissors line and drops everything after
# it, so the block has to land above the scissors or the author never sees it.
printf '\n# hint\n# ------------------------ >8 ------------------------\ndiff --git a/x b/x\n' \
    > "$work/scissors.msg"
expect 0 "a commit -v message gets the rules" \
    sh ./scripts/git-prepare-commit-msg.sh "$work/scissors.msg"
cases=$((cases + 1))
rules_line=$(grep -n "Commit rules" "$work/scissors.msg" | cut -d: -f1)
cut_line=$(grep -n ">8" "$work/scissors.msg" | cut -d: -f1)
if [ -z "$rules_line" ] || [ -z "$cut_line" ] || [ "$rules_line" -ge "$cut_line" ]; then
    fail "the rules landed below the scissors line"
fi
contains "the diff survives" "$work/scissors.msg" "^diff --git"

printf 'Already written\n' > "$work/written.msg"
expect 0 "a message that already has prose" \
    sh ./scripts/git-prepare-commit-msg.sh "$work/written.msg"
absent "prose is left alone" "$work/written.msg" "Commit rules"

echo "  HOOKS   pre-commit"

# Plain text, because the cases below have to hold on a machine without the
# optional linters or the formatters: a case that needs a tool turns a laptop
# without it red. `git diff --check` is always there.
printf 'tidy\n' > notes.txt
git add notes.txt
expect 0 "a staged file the checkers accept" sh ./scripts/git-pre-commit.sh

# The whole reason the hook checks out the index: an edit nobody staged must
# neither fail this commit nor ride along in it.
printf 'untidy \n' > notes.txt
expect 0 "an unstaged file is not judged" sh ./scripts/git-pre-commit.sh
git add notes.txt
expect 1 "the same file once staged" sh ./scripts/git-pre-commit.sh
printf 'tidy\n' > notes.txt
git add notes.txt

# The scratch repository has no node_modules, so this is JavaScript with no
# Prettier, which must not pass as checked.
printf 'export const x = 1;\n' > staged.js
git add staged.js
expect 1 "a staged file whose formatter is missing" sh ./scripts/git-pre-commit.sh
contains "the missing formatter is named" "$work/last.out" "prettier: run npm ci"

# A commit of nothing but web files gives the chain no file at all, which is not
# the same as a file it could not read. A stand-in Prettier that finds nothing
# to change lets the case run without node.
mkdir -p node_modules/.bin
printf '#!/bin/sh\nexit 0\n' > node_modules/.bin/prettier
chmod +x node_modules/.bin/prettier
expect 0 "a commit of web files alone" sh ./scripts/git-pre-commit.sh
rm -rf node_modules

# A setting changes how files nobody staged are formatted, so a commit carrying
# only the setting is checked against every file it governs.
git commit -q --no-verify -m "Add a script the hook did not read" \
    -m "The setting staged below has to reach this file."
printf '{}\n' > .prettierrc.json
git add .prettierrc.json
expect 1 "a formatter setting alone widens the check" sh ./scripts/git-pre-commit.sh
contains "the widened check reaches the unstaged file" "$work/last.out" "prettier"
git rm -q --cached .prettierrc.json
rm -f .prettierrc.json

# The edges of what is staged, after the cases pre-commit's own stash dance
# guards against: a file staged in part, `commit -a` and its temporary index, a
# rename, a name past ASCII, one git still quotes, and an intent-to-add.
part=$(printf '#!/bin/sh\nif true; then\n' | git hash-object -w --stdin)
printf '#!/bin/sh\necho fixed\n' > part.sh
git update-index --add --cacheinfo "100644,$part,part.sh"
expect 1 "the staged half of a file is what is judged" sh ./scripts/git-pre-commit.sh
git rm -q -f --cached part.sh
rm -f part.sh

printf 'untidy \n' > notes.txt
expect 1 "commit -a judges what -a stages" git commit -q -a \
    -m "Change the notes" -m "Trailing space the hook has to see through -a."
git checkout -q -- notes.txt

git mv staged.js renamed.js
expect 1 "a renamed file is judged under its new name" sh ./scripts/git-pre-commit.sh
contains "the renamed file reaches its formatter" "$work/last.out" "prettier"
git mv renamed.js staged.js

accented=$(printf 'caf\303\251.js')
printf 'export const x = 1;\n' > "$accented"
git add "$accented"
expect 1 "a name past ASCII is judged" sh ./scripts/git-pre-commit.sh
contains "that name reaches its formatter" "$work/last.out" "prettier"
git rm -q --cached "$accented"
rm -f "$accented"

printf 'x\n' > 'say"hi.txt'
git add 'say"hi.txt'
expect 1 "a name git quotes is refused by name" sh ./scripts/git-pre-commit.sh
contains "the refusal says why" "$work/last.out" "cannot be checked"
git rm -q --cached 'say"hi.txt'
rm -f 'say"hi.txt'

printf 'export const later = 1;\n' > later.js
git add -N later.js
expect 0 "an intent-to-add file carries nothing to judge" sh ./scripts/git-pre-commit.sh
git rm -q --cached later.js
rm -f later.js

printf 'ghp_%036d\n' 1 > credential.txt
git add credential.txt
expect 1 "the pre-commit hook refuses a staged credential" sh ./scripts/git-pre-commit.sh
contains "the pre-commit refusal is redacted" "$work/last.out" "GitHub token (redacted)"
git rm -q --cached credential.txt
rm credential.txt

# Octal escapes, so this file stays ASCII: a comment that reads "U+4E2D", once
# as prose and once as quoted test data.
printf '# \344\270\255\n' > prose.py
git add prose.py
expect 1 "the pre-commit hook refuses CJK prose" sh ./scripts/git-pre-commit.sh
contains "the pre-commit refusal names the line" "$work/last.out" "prose.py:1:"
printf 'x = "\344\270\255"\n' > prose.py
git add prose.py
expect 0 "the pre-commit hook allows quoted CJK" sh ./scripts/git-pre-commit.sh
git rm -q --cached prose.py
rm prose.py

# Only what the index adds is judged: the narration on disk below the staged
# line rides along in no commit and refuses none.
printf 'x = 1  # now we retry twice\n' > narrated.py
git add narrated.py
expect 1 "the pre-commit hook refuses an added narration" sh ./scripts/git-pre-commit.sh
contains "the narration refusal names the line" "$work/last.out" "narrated.py:1: narration:"
printf 'x = 1  # A second try covers a slow disk.\n' > narrated.py
git add narrated.py
printf 'y = 2  # now we retry\n' >> narrated.py
expect 0 "the pre-commit hook ignores an unstaged narration" sh ./scripts/git-pre-commit.sh
git rm -fq -- narrated.py || exit 1

echo "  HOOKS   path-triggered checks"
printf '#!/bin/sh\necho hook-suite-fixture\nexit 1\n' > scripts/test-git-hooks.sh
git add scripts/test-git-hooks.sh
expect 1 "a changed hook suite runs and refuses failures" \
    env GIT_CONFIG_PARAMETERS="'codetrial.hookSuite=false'" sh ./scripts/git-pre-commit.sh
contains "the hook suite was invoked" "$work/last.out" "hook-suite-fixture"
printf '#!/bin/sh\necho hook-suite-fixture\nexit 0\n' > scripts/test-git-hooks.sh
expect 1 "an unstaged suite fix does not pass the staged suite" \
    env GIT_CONFIG_PARAMETERS="'codetrial.hookSuite=false'" sh ./scripts/git-pre-commit.sh
git add scripts/test-git-hooks.sh
expect 0 "a passing staged hook suite permits the commit" \
    env GIT_CONFIG_PARAMETERS="'codetrial.hookSuite=false'" sh ./scripts/git-pre-commit.sh
git rm -q --cached scripts/test-git-hooks.sh
rm scripts/test-git-hooks.sh

mkdir -p .claude/skills/codetrial-verify
printf '# Fixture skill\n' > .claude/skills/codetrial-verify/SKILL.md
printf 'print("skill-refs-fixture")\nraise SystemExit(1)\n' > scripts/check-skill-refs.py
git add .claude/skills/codetrial-verify/SKILL.md scripts/check-skill-refs.py
expect 1 "skill changes run the reference checker" sh ./scripts/git-pre-commit.sh
contains "the reference checker was invoked" "$work/last.out" "skill-refs-fixture"
printf 'print("skill-refs-fixture")\n' > scripts/check-skill-refs.py
expect 1 "an unstaged reference fix does not pass staged content" sh ./scripts/git-pre-commit.sh
git add scripts/check-skill-refs.py
expect 0 "passing staged skill references permit the commit" sh ./scripts/git-pre-commit.sh
git rm -q --cached .claude/skills/codetrial-verify/SKILL.md scripts/check-skill-refs.py
rm -rf .claude/skills/codetrial-verify
rm scripts/check-skill-refs.py

echo "  HOOKS   pre-push"
git commit -q --allow-empty -m "Add the scratch repository" \
    -m "The push tests need a commit that the rules accept." > /dev/null 2>&1 \
    || fail "the hooks refused a commit that follows the rules"
git init -q --bare "$work/remote.git"
git remote add origin "$work/remote.git"
./scripts/install-git-hooks.sh > /dev/null
git tag latest
git tag desktop-latest
git -c core.hooksPath=/dev/null push -q origin refs/tags/latest refs/tags/desktop-latest
expect 0 "a branch whose messages pass" git push -q origin HEAD:refs/heads/main
contains "the hook behind ours read the same refs" "$work/local.in" "refs/heads/main"
for tag in latest desktop-latest; do
    git update-ref "refs/tags/$tag" HEAD~1
done
expect 0 "push refreshes moving release tags" git push -q origin HEAD:refs/heads/main
for tag in latest desktop-latest; do
    expect 0 "push updated $tag" test "$(git rev-parse "$tag")" = "$(git rev-parse HEAD)"
    git update-ref "refs/tags/$tag" HEAD~1
done
# A minimal PATH models stock macOS without either GNU timeout command.
mkdir "$work/deadline-bin"
for tool in git cat awk mktemp rm sh; do
    ln -s "$(command -v "$tool")" "$work/deadline-bin/$tool"
done
git update-ref refs/tags/latest HEAD~1
expect 0 "missing timeout tools do not refuse the push" \
    env PATH="$work/deadline-bin" "$hooks/pre-push" origin "$work/remote.git" < /dev/null
contains "missing timeout tools say the sync was skipped" "$work/last.out" "release tags not synchronized"
expect 0 "missing timeout tools leave release tags unchanged" \
    test "$(git rev-parse latest)" = "$(git rev-parse HEAD~1)"
expect 0 "another remote does not require timeout tools" \
    env PATH="$work/deadline-bin" "$hooks/pre-push" backup "$work/backup.git" < /dev/null
for tool in grep sed; do
    ln -s "$(command -v "$tool")" "$work/deadline-bin/$tool"
done
# The generated tool reads its own arguments.
# shellcheck disable=SC2016
printf '#!/bin/sh\n[ "$1 $2 $3" = "-k 5 55" ] || exit 2\nshift 3\nexec "$@"\n' > "$work/deadline-bin/gtimeout"
chmod +x "$work/deadline-bin/gtimeout"
expect 0 "gtimeout receives the one-minute bound and refreshes tags" \
    env PATH="$work/deadline-bin" "$hooks/pre-push" origin "$work/remote.git" < /dev/null
expect 0 "gtimeout path refreshed the moving tag" test "$(git rev-parse latest)" = "$(git rev-parse HEAD)"
for tag in latest desktop-latest; do
    git update-ref "refs/tags/$tag" HEAD~1
done
git --git-dir="$work/remote.git" update-ref refs/tags/v1-latest "$(git rev-parse HEAD)"
git update-ref refs/tags/v1-latest HEAD~1
expect 0 "push synchronization succeeds with an unrelated latest-suffixed tag" \
    git push -q origin HEAD:refs/heads/main
expect 0 "push synchronization preserves unrelated local tags" \
    test "$(git rev-parse v1-latest)" = "$(git rev-parse HEAD~1)"
expect 0 "plain fetch takes a latest-suffixed tag from origin" git fetch origin
expect 0 "the glob refspec updates a latest-suffixed tag" \
    test "$(git rev-parse v1-latest)" = "$(git rev-parse HEAD)"
git branch --set-upstream-to=origin/main > /dev/null
expect 0 "an up-to-date pull refreshes release tags" git pull --ff-only
for tag in latest desktop-latest; do
    expect 0 "pull updated $tag" test "$(git rev-parse "$tag")" = "$(git rev-parse HEAD)"
done
git --git-dir="$work/remote.git" update-ref -d refs/tags/desktop-latest
expect 0 "a missing release tag does not refuse the push" git push -q origin HEAD:refs/heads/main
expect 0 "a missing release tag does not fail a plain fetch" git fetch origin
git --git-dir="$work/remote.git" update-ref refs/tags/desktop-latest "$(git rev-parse HEAD)"
git remote set-url origin "$work/unreachable.git"
expect 1 "an unreachable origin refuses a push to origin" "$hooks/pre-push" origin "$work/remote.git" < /dev/null
contains "unreachable origin names connectivity" "$work/last.out" "Check origin connectivity"
expect 0 "an unreachable origin does not block another remote" "$hooks/pre-push" backup "$work/backup.git" < /dev/null
git remote set-url origin "$work/remote.git"
git init -q --bare "$work/tagless-fork.git"
git remote set-url origin "$work/tagless-fork.git"
expect 0 "a fork without release tags accepts the push" "$hooks/pre-push" origin "$work/tagless-fork.git" < /dev/null
expect 0 "a fork without release tags accepts a plain fetch" git fetch origin
git remote set-url origin "$work/remote.git"
git update-ref refs/tags/latest HEAD~1
printf '%s %s %s %s\n' refs/tags/latest "$(git rev-parse HEAD~1)" refs/tags/latest "$(git rev-parse HEAD)" \
    | "$hooks/pre-push" origin "$work/remote.git" > /dev/null 2>&1
expect 0 "a push of a release tag keeps the local value" test "$(git rev-parse latest)" = "$(git rev-parse HEAD~1)"
for tag in latest desktop-latest; do
    git update-ref "refs/tags/$tag" HEAD~1
done
expect 0 "an explicit branch pull succeeds" git pull --ff-only origin main
for tag in latest desktop-latest; do
    expect 0 "explicit pull leaves $tag unchanged" test "$(git rev-parse "$tag")" = "$(git rev-parse HEAD~1)"
done
expect 0 "publication restored allows synchronization" git push -q origin HEAD:refs/heads/main
printf 'ghp_%036d\n' 2 > credential.txt
git add credential.txt
git -c core.hooksPath=/dev/null commit -q -m "Add a credential fixture" \
    -m "The hook must inspect outgoing commits made without local checks."
expect 1 "the pre-push hook refuses credentials in outgoing commits" \
    git push -q origin HEAD:refs/heads/main
contains "the pre-push refusal names the secret check" "$work/last.out" "outgoing history failed the secret check"
git -c core.hooksPath=/dev/null push -q origin HEAD:refs/heads/leak
git init -q --bare "$work/backup.git"
expect 0 "a new remote does not rescan history another remote holds" \
    git push -q "$work/backup.git" HEAD:refs/heads/main
git push -q origin :refs/heads/leak
git update-ref -d refs/remotes/origin/leak
git reset -q --hard HEAD~1
printf '# \344\270\255\n' > prose.py
git add prose.py
git -c core.hooksPath=/dev/null commit -q -m "Add a comment in Chinese" \
    -m "The hook must inspect outgoing commits made without local checks."
expect 1 "the pre-push hook refuses CJK prose in outgoing commits" \
    git push -q origin HEAD:refs/heads/main
contains "the pre-push refusal names the CJK check" "$work/last.out" "failed the CJK check"
git reset -q --hard HEAD~1
printf 'x = 1  # now we retry twice\n' > narrated.py
git add narrated.py
git -c core.hooksPath=/dev/null commit -q -m "Add a narrated retry" \
    -m "The hook must replay the added-lines check on outgoing commits."
expect 1 "the pre-push hook refuses an outgoing commit's narration" \
    git push -q origin HEAD:refs/heads/main
contains "the pre-push refusal names the added-lines check" "$work/last.out" \
    "failed the added-lines check"
contains "the pre-push refusal names the commit's line" "$work/last.out" \
    "narrated.py:1: narration:"

# Once a remote holds the commit, a first push to another one does not replay
# it: that is a fork fetched long ago being handed main's own history. The fork
# has refs of its own, from before the narrated commit, so the push is judged
# against more than the fork's view of what is published.
git init -q --bare "$work/stale.git"
git remote add stale "$work/stale.git"
git -c core.hooksPath=/dev/null push -q stale HEAD~1:refs/heads/main
git -c core.hooksPath=/dev/null push -q origin HEAD:refs/heads/held
printf 'y = 2\n' > clean.py
git add clean.py
git -c core.hooksPath=/dev/null commit -q -m "Add a clean value" \
    -m "Pushed on top of a commit another remote already holds."
expect 0 "a first push to a stale fork replays only what no remote holds" \
    git push -q stale HEAD:refs/heads/clean
git remote remove stale
rm -rf "$work/stale.git"
git push -q origin :refs/heads/held
git update-ref -d refs/remotes/origin/held
git reset -q --hard HEAD~2

# A merge is replayed on the lines neither parent has: a clean one adds none,
# and one that writes a narrated line while resolving is refused for it.
before_merge=$(git rev-parse HEAD)
git checkout -q -b side
printf 'z = 3\n' > side.py
git add side.py
git -c core.hooksPath=/dev/null commit -q -m "Add a side value" \
    -m "The merge below brings it in."
git checkout -q -
git -c core.hooksPath=/dev/null merge -q --no-ff side -m "Merge a clean side"
expect 0 "the pre-push hook passes a clean merge" \
    git push -q origin HEAD:refs/heads/merged
git push -q origin :refs/heads/merged
git update-ref -d refs/remotes/origin/merged
git reset -q --hard "$before_merge"
git -c core.hooksPath=/dev/null merge -q --no-ff --no-commit side
printf 'w = 4  # now we merge\n' > resolved.py
git add resolved.py
git -c core.hooksPath=/dev/null commit -q -m "Merge a side with a line of its own"
expect 1 "the pre-push hook refuses a merge's narrated resolution" \
    git push -q origin HEAD:refs/heads/merged
contains "the merge refusal names the resolution's line" "$work/last.out" \
    "resolved.py:1: narration:"
git reset -q --hard "$before_merge"
git branch -q -D side

git commit -q --allow-empty --no-verify -m "wip: skipped the hook"
expect 1 "a commit that skipped the hook" git push -q origin HEAD:refs/heads/main

# The same message is skipped only when Dependabot wrote it, and only by the
# author address, so a person's commit on its branch is still read.
bump="Bump a-crate-with-a-long-name from 1.0.0 to 1.0.1 in the rust group"
git commit -q --allow-empty --no-verify -m "$bump" \
    --author "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>"
expect 0 "a Dependabot commit is not held to the rules" \
    sh -c 'git rev-parse HEAD | ./scripts/check-commit-log.sh'
git commit -q --allow-empty --no-verify -m "$bump"
expect 1 "the same message from anyone else is" \
    sh -c 'git rev-parse HEAD | ./scripts/check-commit-log.sh'

# The author is who answers for a commit, so a tool is refused there as it is in
# a trailer, by the same names and addresses: at the commit, and again for one
# that never met the hook, which is what a push and CI replay. The identities
# are judged one by one first, without a commit each. A name that is only a
# tool's counts beside any address; one that is a first name too needs a product
# word or the tool's own address.
# shellcheck disable=SC2317,SC2329
author()
{
    printf '%s\n' "$1" | sh "$ROOT/scripts/git-commit-msg.sh" --author -
}
for author in \
    "Claude <noreply@anthropic.com>" \
    "Claude <claude@anthropic.com>" \
    "Claude Opus 4.5 <claude@anthropic.com>" \
    "Codex <codex@example.com>" \
    "Codex <codex@openai.com>" \
    "Cursor Agent <cursoragent@cursor.com>" \
    "copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>" \
    "OpenAI Codex <noreply@openai.com>" \
    "codex-cli <dev@example.com>" \
    "gpt-5-codex <dev@example.com>" \
    "chatgpt-codex-connector[bot] <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>" \
    "Grok <noreply@x.ai>" \
    "Grok 4.7 <grok@x.ai>" \
    "Grok Build <grok@example.com>" \
    "Grok (xAI) <dev@example.com>" \
    "agy <agy@localhost>" \
    "Antigravity <antigravity@google.com>" \
    "Google Antigravity <noreply@antigravity.google>" \
    "Gemini 3.8 Flash (High) <noreply@antigravity.google.com>" \
    "gemini-cli <dev@example.com>" \
    "Gemini Code Assist <dev@example.com>" \
    "GitHub Copilot Coding Agent <dev@example.com>" \
    "opencode <dev@example.com>" \
    "Qwen-Coder <dev@example.com>" \
    "Cline Bot <dev@example.com>" \
    "Claude Code <dev@example.com>" \
    "Claude Fable 5.2 <dev@example.com>" \
    "Claude 4.5 <dev@example.com>" \
    "claude-4-sonnet <dev@example.com>" \
    "Anthropic Claude <dev@example.com>" \
    "Grok AI <dev@example.com>" \
    "GPT 5 <dev@example.com>" \
    "Ada Lovelace <noreply@x.ai>" \
    "AI Agent <dev@example.com>" \
    "some-new-agent[bot] <1+some-new-agent[bot]@users.noreply.github.com>"; do
    expect 2 "the tool $author as an author" author "$author"
done
for author in \
    "Claude Shannon <claude@example.com>" \
    "Claude <claude@example.com>" \
    "Claude <claude@google.com>" \
    "Ai <ai@github.com>" \
    "Ada Lovelace <ada@anthropic.com>" \
    "Ada Lovelace <1234567+ada@users.noreply.github.com>" \
    "Ada Lovelace <ada@x.ai>" \
    "Ada Lovelace <ada@google.com>" \
    "Ada Grok <ada@example.com>" \
    "Agyeman Mensah <agyeman@example.com>" \
    "Cline <cline@example.com>" \
    "Ai <ai@example.com>" \
    "Ai Nguyen <nguyen@example.com>" \
    "Gemini Rivera <gemini@example.com>" \
    "Devin <devin@example.com>" \
    "jules-92 <jules@example.com>" \
    "Devin 3rd <devin@example.com>" \
    "Jules <jules@example.org>"; do
    expect 0 "the person $author as an author" author "$author"
done
# One of each through the hook and the replay, which ask the same question.
written="Keep the scratch repository small"
reason="A tool answers for nothing, so a person is named."
tool="Claude <noreply@anthropic.com>"
printf 'q = 1\n' > authored.py
git add authored.py
expect 1 "a tool named as the author by the environment, with a file staged" \
    env GIT_AUTHOR_NAME=Claude GIT_AUTHOR_EMAIL=noreply@anthropic.com \
    git commit -q -m "$written" -m "$reason"
git reset -q --hard HEAD
expect 1 "a commit written as a tool" \
    git commit -q --allow-empty -m "$written" -m "$reason" --author "$tool"
contains "the refusal names the author rule" "$work/last.out" "a tool is its author"
contains "the refusal says to commit as oneself" "$work/last.out" "Set user.name and user.email"
absent "a commit that was never made is not amended" "$work/last.out" "amend"
git commit -q --allow-empty --no-verify -m "$written" -m "$reason" --author "$tool"
expect 1 "the same commit replayed" \
    sh -c 'git rev-parse HEAD | ./scripts/check-commit-log.sh'
contains "the replay names the commit" "$work/last.out" "Invalid commit: .*$written"
contains "the replay names the author rule" "$work/last.out" "a tool is its author"
contains "the replay says how to take the commit over" "$work/last.out" "reset-author"
expect 1 "an amend that keeps a tool as the author" \
    git commit -q --amend --allow-empty --no-edit
expect 0 "an amend that takes the commit over" \
    git commit -q --amend --allow-empty --no-edit --reset-author
expect 0 "the commit taken over, replayed" \
    sh -c 'git rev-parse HEAD | ./scripts/check-commit-log.sh'
git commit -q --allow-empty --no-verify -m "$written" -m "$reason" --author "$tool"
git commit -q --allow-empty -m "$written" -m "$reason"
expect 1 "a tool's commit between two of a person's, replayed" \
    sh -c 'git rev-list HEAD~3..HEAD | ./scripts/check-commit-log.sh'
contains "the replay says how to reach a commit below HEAD" "$work/last.out" "git rebase -i"
git reset -q --hard HEAD~3

# The same address decides whether a pull request's formatting drift is a bot's
# to report: only when every commit is Dependabot's, and there is one.
expect 0 "Dependabot's commits alone are a bot's" \
    sh -c 'git rev-parse HEAD~1 | ./scripts/check-commit-log.sh --bot-only'
expect 1 "a person's commit beside them is not" \
    sh -c 'git rev-list HEAD~2..HEAD | ./scripts/check-commit-log.sh --bot-only'
expect 1 "no commit at all is not" \
    sh -c ': | ./scripts/check-commit-log.sh --bot-only'

# The pushes above went to main of a remote that is not upstream and passed,
# because until now this clone had no upstream remote to compare against. It
# gets one here, never fetched: its tracking ref is written by hand, so no case
# touches the network. An orphan branch keeps the commits above, whose messages
# fail on purpose, out of these pushes.
previous=$(git symbolic-ref --short HEAD)
git switch -q --orphan pushed-from-main
git commit -q --allow-empty -m "Start the fork" \
    -m "Upstream has this commit, so a fork may sync it."
git remote add upstream https://github.com/sysprog21/codetrial
git update-ref refs/remotes/upstream/main HEAD
git init -q --bare "$work/fork.git"
git remote add fork "$work/fork.git"
expect 0 "a fork's main synced with upstream" git push -q fork HEAD:refs/heads/main
git commit -q --allow-empty -m "Change something upstream lacks" \
    -m "The pull request for this belongs on a topic branch."
expect 1 "new work on a fork's main" git push -q fork HEAD:refs/heads/main
expect 0 "the same work on a topic branch" git push -q fork HEAD:refs/heads/topic

# Upstream's own main takes new work, which is how it gets merged. Through the
# hook with the arguments git would pass, because the push itself would leave
# this machine.
#
# Invoked through `expect`, for the same reason `message` carries the directive.
# shellcheck disable=SC2317,SC2329
push_main()
{
    printf 'refs/heads/main %s refs/heads/main %040d\n' "$(git rev-parse HEAD)" 0 \
        | "$hooks/pre-push" "$1" "$2"
}

# The receipt scripts/test.sh keeps for a run on the tree a commit would get:
# the lane, whether it passed, and the tree. The fields are the ones the hook
# reads; the tree defaults to the current head's.
plant_receipt()
{
    tree=${3:-$(git rev-parse 'HEAD^{tree}')}
    dir=$(git rev-parse --git-common-dir)/codetrial-review/gate-receipts/by-tree/$tree
    mkdir -p "$dir" || return 1
    printf '{"lane":"%s","passed":%s,"failed":"","skipped":0,"tree":"t","worktree_tree":"%s","rustc":"rustc 1.0.0","cargo":"cargo 1.0.0","env":null,"time":"2026-11-16T00:00:00Z"}\n' \
        "$1" "$2" "$tree" > "$dir/$1.json"
}

# A small topic head without a recorded review is pushed with a note; one it
# recorded is pushed without. A checkout without the skill or an upstream review
# policy, as every push above, gets no note at all.
absent "no note without the review skill" "$work/last.out" "no review on record"
mkdir -p .claude/skills/codetrial-review "$(git rev-parse --git-common-dir)/codetrial-review"
: > .claude/skills/codetrial-review/SKILL.md
cp "$ROOT/.claude/skills/codetrial-review/commit-sizes.py" .claude/skills/codetrial-review/
git commit -q --allow-empty -m "Change the topic further" \
    -m "A head nobody has reviewed yet, pushed to the same topic branch."
expect 0 "an unreviewed topic head is pushed" git push -q fork HEAD:refs/heads/topic
contains "the push says the head has no review" "$work/last.out" "no review on record"
git commit -q --allow-empty -m "Change the topic once more" \
    -m "A head the review skill recorded before it was pushed."
git rev-parse HEAD >> "$(git rev-parse --git-common-dir)/codetrial-review/reviewed"
expect 0 "a reviewed topic head is pushed" git push -q fork HEAD:refs/heads/topic
absent "a reviewed head gets no note" "$work/last.out" "no review on record"

# A change to src/ with nothing under tests/ is pushed with a note, and a test
# added to the same branch clears it. The fixture commits a Rust file through
# the pre-commit hook, which needs the formatters; without them the case is
# skipped rather than judged on a push of the old head.
mkdir -p src tests
printf '// a change with no test beside it\n' > src/untested.rs
git add src/untested.rs
if git commit -q -m "Change a source file with no test" \
    -m "The branch touches src/ and nothing under tests/ yet." > /dev/null 2>&1; then
    git rev-parse HEAD >> "$(git rev-parse --git-common-dir)/codetrial-review/reviewed"
    plant_receipt rust true
    expect 0 "a src change without a test is pushed" git push -q fork HEAD:refs/heads/topic
    contains "the push notes the missing test" "$work/last.out" "nothing under tests/"
    printf 'a test for it\n' > tests/untested.txt
    git add tests/untested.txt
    git commit -q -m "Add the test for that change" \
        -m "The same branch now carries a file under tests/."
    git rev-parse HEAD >> "$(git rev-parse --git-common-dir)/codetrial-review/reviewed"
    plant_receipt rust true
    expect 0 "the same branch with its test is pushed" git push -q fork HEAD:refs/heads/topic
    absent "a branch with a test gets no test note" "$work/last.out" "nothing under tests/"
else
    git reset -q --hard HEAD
    echo "  SKIP    src note: the pre-commit formatters are not installed"
fi
git commit -q --allow-empty -m "Change the topic for the note cases" \
    -m "An unreviewed head for the pushes that must not get a note."

expect 0 "an unreviewed head pushed to upstream's main" \
    push_main upstream https://github.com/sysprog21/codetrial
absent "main gets no note" "$work/last.out" "no review on record"
git tag -a -m "A tag of an unreviewed head" unreviewed-tag
expect 0 "an unreviewed head pushed as a tag" \
    git push -q fork refs/tags/unreviewed-tag
absent "a tag gets no note" "$work/last.out" "no review on record"
expect 0 "two unreviewed topic heads in one push" \
    git push -q fork HEAD:refs/heads/topic HEAD:refs/heads/second
contains "the push names the missing review" "$work/last.out" "no review on record"
if [ "$(grep -c "no review on record" "$work/last.out")" -ne 1 ]; then
    fail "one push says it once"
fi
cases=$((cases + 1))
git commit -q --allow-empty --no-verify -m "wip: skipped the hook again"
expect 1 "a refused topic push" git push -q fork HEAD:refs/heads/topic
absent "a refused push gets no note" "$work/last.out" "no review on record"

# One refused ref among several: the unreviewed head beside it is not advised on
# either, since the push as a whole is not going anywhere.
expect 1 "a refused topic push beside an unreviewed one" \
    git push -q fork HEAD:refs/heads/topic HEAD~1:refs/heads/third
absent "a push with a refused ref gets no note" "$work/last.out" "no review on record"
git reset -q --hard HEAD~1
rm -rf .claude

# A commit that never saw the pre-commit hook, as a rebase leaves it, with the
# Change-Id chain repaired the way a contributor would.
commit_unhooked()
{
    git -c core.hooksPath=/dev/null commit -q -m "$1" -m "$2" \
        && python3 scripts/hashchain.py rechain > /dev/null 2>&1
}

# A commit that never saw the pre-commit hook, as a rebase leaves it, still has
# a valid Change-Id once rechained. The push is where its formatting is judged.
if command -v ruff > /dev/null 2>&1; then
    plant_receipt rust true
    git push -q fork HEAD:refs/heads/fmt
    printf 'x = [1,\n  2]\n' > tests/unformatted.py
    git add tests/unformatted.py
    commit_unhooked "Add an unformatted script" "Made without the pre-commit hook, so nothing formatted it."
    expect 1 "a push of an unformatted file is refused" git push -q fork HEAD:refs/heads/fmt
    contains "the refusal names the file" "$work/last.out" "tests/unformatted.py"
    ruff format -q tests/unformatted.py
    git add tests/unformatted.py
    git -c core.hooksPath=/dev/null commit -q --amend --no-edit
    python3 scripts/hashchain.py rechain > /dev/null 2>&1
    plant_receipt rust true
    expect 0 "the same file formatted is pushed" git push -q -f fork HEAD:refs/heads/fmt
    git reset -q --hard HEAD~1
    printf 'line-length = 120\n' > ruff.toml
    printf 'value = ["first item with a long name", "second item with a long name", "third item with a long name"]\n' > tests/config_delete.py
    git add ruff.toml tests/config_delete.py
    commit_unhooked "Add formatter configuration" "Establish the branch base for the deletion test."
    plant_receipt rust true
    git push -q fork HEAD:refs/heads/config-delete
    git rm -q ruff.toml
    commit_unhooked "Remove formatter configuration" "The remaining files must be checked against the default settings."
    expect 1 "deleting formatter configuration checks remaining files" \
        git push -q fork HEAD:refs/heads/config-delete
    git reset -q --hard HEAD~1
    git mv ruff.toml old-config.txt
    commit_unhooked "Rename formatter configuration" "The old name no longer configures the formatter."
    expect 1 "renaming formatter configuration checks remaining files" \
        git push -q fork HEAD:refs/heads/config-delete
    git reset -q --hard HEAD~2
else
    echo "  SKIP    format push: ruff is not installed"
fi

# A branch rebased onto a main that moved is judged by its own files. The old
# tip is no ancestor of the new head, so a diff against it would take in
# everything main gained, a changed formatter setting included, and check the
# whole tree, an unformatted file main already holds along with it.
if command -v ruff > /dev/null 2>&1; then
    git init -q --bare "$work/rb.git"
    git remote add rb "$work/rb.git"
    start=$(git rev-parse HEAD)
    git checkout -q -b rb-topic
    printf 'x = 1\n' > tests/rb_one.py
    git add tests/rb_one.py
    git commit -q -m "Add a formatted script" -m "The branch's only change, made through the hooks."
    plant_receipt rust true
    expect 0 "the branch is pushed before main moves" git push -q rb HEAD:refs/heads/rb-topic
    git checkout -q -b rb-main "$start"
    printf 'y = [1,\n  2]\n' > tests/rb_legacy.py
    printf 'line-length = 88\n' > ruff.toml
    git add tests/rb_legacy.py ruff.toml
    commit_unhooked "Move main along" "Main gains a formatter setting and a file nobody formatted."
    # What a fetch of upstream would leave: its main is where main moved to.
    policy=$(git rev-parse -q --verify refs/remotes/upstream/main || :)
    git update-ref refs/remotes/upstream/main HEAD
    git checkout -q rb-topic
    git -c core.hooksPath=/dev/null rebase -q rb-main
    python3 scripts/hashchain.py rechain > /dev/null 2>&1
    plant_receipt rust true
    expect 0 "a rebased branch is judged by its own files" \
        git push -q -f rb HEAD:refs/heads/rb-topic

    # A push of nothing but a merge is judged too, for what its resolution
    # holds.
    git checkout -q -b rb-side "$start"
    printf 'z = 1\n' > tests/rb_side.py
    git add tests/rb_side.py
    git commit -q -m "Add a side script" -m "Pushed on its own, so the merge below is all that is left to send."
    expect 0 "the side branch is pushed first" git push -q rb HEAD:refs/heads/rb-side
    git checkout -q rb-topic
    git merge -q --no-ff --no-commit rb-side
    printf 'w = [1,\n  2]\n' > tests/rb_merge.py
    git add tests/rb_merge.py
    commit_unhooked "Merge the side script" "The resolution carries a file nobody formatted."
    expect 1 "a merge-only push is judged for formatting" \
        git push -q rb HEAD:refs/heads/rb-topic
    contains "the merge refusal names the file" "$work/last.out" "tests/rb_merge.py"

    # A head another remote already holds is still judged, which is the case for
    # a remote that has no branches yet.
    git -c core.hooksPath=/dev/null push -q rb HEAD:refs/heads/rb-elsewhere
    git init -q --bare "$work/fresh.git"
    git remote add fresh "$work/fresh.git"
    expect 1 "a head held by another remote is judged for formatting" \
        git push -q fresh HEAD:refs/heads/rb-topic
    contains "the refusal on a fresh remote names the file" "$work/last.out" "tests/rb_merge.py"
    git checkout -q "$start" 2> /dev/null || git checkout -q -
    if [ -n "$policy" ]; then
        git update-ref refs/remotes/upstream/main "$policy"
    else
        git update-ref -d refs/remotes/upstream/main
    fi
else
    echo "  SKIP    rebased push: ruff is not installed"
fi

expect 0 "new work pushed to upstream's main" \
    push_main upstream https://github.com/sysprog21/codetrial

# The URL is matched at the host, so a look-alike is not upstream, and GitHub's
# SSH fallback on port 443 still is, as a push target and as the remote the
# fork's main is compared against.
expect 1 "new work on main of a look-alike host" \
    push_main impostor https://notgithub.com/sysprog21/codetrial
ssh443=ssh://git@ssh.github.com:443/sysprog21/codetrial
expect 0 "new work pushed to upstream's main over port 443" \
    push_main upstream "$ssh443"
git remote set-url upstream "$ssh443"
expect 1 "new work on a fork's main, upstream over port 443" \
    git push -q fork HEAD:refs/heads/main

# A push that changes what the Rust gate covers carries the receipt of a gate
# run on that content, as a note on the head. The base is a commit of its own
# that stands in for upstream's main, and the remote is a bare repository with
# no notes yet.
echo "  HOOKS   gate evidence"
gate_policy=$(git rev-parse -q --verify refs/remotes/upstream/main || :)
gate_notes=refs/notes/codetrial-gate
git init -q --bare "$work/gate.git"
git remote add gate "$work/gate.git"
git switch -q --orphan gate-base
printf 'base\n' > gate-readme.txt
git add gate-readme.txt
git commit -q -m "Start the gate cases" -m "A base the topic branches below are measured against."
git update-ref refs/remotes/upstream/main HEAD

# The note the remote holds for a commit.
#
# Invoked through `expect`, which shellcheck cannot follow.
# shellcheck disable=SC2317,SC2329
gate_note_of()
{
    git --git-dir="$work/gate.git" notes --ref="$gate_notes" show "$1"
}

# A push of the notes ref itself, as the hook's own push of a note makes it.
# shellcheck disable=SC2317,SC2329
push_gate_notes()
{
    printf '%s %s %s %040d\n' "$gate_notes" "$(git rev-parse "$gate_notes")" "$gate_notes" 0 \
        | "$hooks/pre-push" gate "$work/gate.git"
}

git switch -q -c gate-docs
mkdir -p docs
printf 'text\n' > docs/gate.txt
git add docs/gate.txt
git commit -q -m "Describe the gate" -m "A change nothing in the Rust lane reads."
expect 0 "a docs-only topic is pushed with no receipt" git push -q gate HEAD:refs/heads/gate-docs
expect 1 "a docs-only push sends no note" \
    git --git-dir="$work/gate.git" rev-parse -q --verify "$gate_notes"

git switch -q -c gate-rust gate-base
mkdir -p problem-bank
printf 'one\n' > problem-bank/gate.txt
git add problem-bank/gate.txt
git commit -q -m "Change the problem bank" -m "Rust embeds this file, so the Rust lane reads it."
expect 1 "an in-scope push with no receipt is refused" git push -q gate HEAD:refs/heads/gate-rust
contains "the refusal names the environment check" "$work/last.out" "./scripts/env-check.sh"
contains "the refusal names the gate" "$work/last.out" "./scripts/test.sh"
contains "the refusal says a partial commit needs a rerun" "$work/last.out" "partial commit"
contains "the refusal says what binds" "$work/last.out" "CI and the maintainer"
expect 1 "a refused push sends no branch" \
    git --git-dir="$work/gate.git" rev-parse -q --verify refs/heads/gate-rust
plant_receipt portable true
expect 1 "a portable receipt is not evidence for an in-scope push" \
    git push -q gate HEAD:refs/heads/gate-rust
plant_receipt rust false
expect 1 "a failed rust receipt is not evidence" git push -q gate HEAD:refs/heads/gate-rust
plant_receipt rust true "$(git hash-object -t tree /dev/null)"
expect 1 "a receipt for another tree is not evidence" git push -q gate HEAD:refs/heads/gate-rust
plant_receipt rust true
gate_head=$(git rev-parse HEAD)
expect 0 "a rust receipt for the pushed tree is accepted" git push -q gate HEAD:refs/heads/gate-rust
expect 0 "the note is on the remote" gate_note_of "$gate_head"
contains "the note has schema version 1" "$work/last.out" '"version":1'
contains "the note names the tree" "$work/last.out" "\"worktree_tree\":\"$(git rev-parse 'HEAD^{tree}')\""
contains "the note carries the receipt" "$work/last.out" '"lane":"rust"'

# An amend that only rewords keeps the tree, so the receipt still matches, and
# the note goes to the commit that is pushed.
git commit -q --amend -m "Change the problem bank text" -m "Reworded only; the content is unchanged."
gate_head=$(git rev-parse HEAD)
expect 0 "a reworded commit with the same tree is accepted" \
    git push -q -f gate HEAD:refs/heads/gate-rust
expect 0 "the note is on the new head" gate_note_of "$gate_head"

# A rebase onto a base that moved changes the tree, so the old receipt says
# nothing about what would be pushed.
git switch -q gate-base
printf 'moved\n' > gate-moved.txt
git add gate-moved.txt
git commit -q -m "Move the base along" -m "The branch below is rebased over this."
git update-ref refs/remotes/upstream/main HEAD
git switch -q gate-rust
git -c core.hooksPath=/dev/null rebase -q gate-base
python3 scripts/hashchain.py rechain > /dev/null 2>&1
expect 1 "a rebase to another tree is refused" git push -q -f gate HEAD:refs/heads/gate-rust
plant_receipt rust true
expect 0 "the rebased tree is accepted once the gate ran on it" \
    git push -q -f gate HEAD:refs/heads/gate-rust

# The gate ran on a dirty tree that was then committed unchanged: the receipt
# names the tree the commit gets, though it was written before the commit. The
# scratch repository tracks only part of what it holds, so the scratch index
# stages the one folder the commit stages.
printf 'two\n' > problem-bank/gate2.txt
dirty_tree=$(GIT_INDEX_FILE="$work/gate-index" sh -c 'git read-tree HEAD && git add problem-bank && git write-tree')
rm -f "$work/gate-index"
plant_receipt rust true "$dirty_tree"
git add problem-bank
git commit -q -m "Add a second problem" -m "Committed exactly as the gate saw it."
expect 0 "a dirty tree committed unchanged is accepted" git push -q gate HEAD:refs/heads/gate-rust

# The record the hook sends is not judged as a branch, which would loop.
expect 0 "a push of the notes ref does not re-enter the checks" push_gate_notes

# A note the remote already holds is not written or sent again, and a note for
# another head, or for a new head of the same tree, still goes. The remote logs
# each ref update it receives.
gate_log=$work/gate-received.log
: > "$gate_log"
cat > "$work/gate.git/hooks/post-receive" << HOOK
#!/bin/sh
while read -r old new ref; do
    printf '%s\n' "\$ref" >> "$gate_log"
done
HOOK
chmod +x "$work/gate.git/hooks/post-receive"

# shellcheck disable=SC2317,SC2329
gate_remote_notes()
{
    git --git-dir="$work/gate.git" rev-parse "$gate_notes"
}

# How many times the remote had its notes ref updated.
# shellcheck disable=SC2317,SC2329
gate_note_uploads()
{
    grep -c "^$gate_notes\$" "$gate_log"
}

gate_head=$(git rev-parse HEAD)
gate_remote_before=$(gate_remote_notes)
gate_local_before=$(git rev-parse "$gate_notes")
expect 0 "the same head goes to a second ref" git push -q gate HEAD:refs/heads/gate-rust-twice
absent "the unchanged note is not overwritten" "$work/last.out" "Overwriting"
expect 0 "the local notes ref is not rewritten" \
    test "$(git rev-parse "$gate_notes")" = "$gate_local_before"
expect 0 "the remote notes ref is not rewritten" \
    test "$(gate_remote_notes)" = "$gate_remote_before"
expect 0 "nothing is uploaded for the notes ref" test "$(gate_note_uploads)" = 0

# The note is on the remote while this clone has lost its own copy: the hook
# builds the same blob again and still sends nothing.
git update-ref -d "$gate_notes"
expect 0 "a head whose note is only on the remote is pushed" \
    git push -q gate HEAD:refs/heads/gate-rust-thrice
expect 0 "the remote notes ref is still the same" \
    test "$(gate_remote_notes)" = "$gate_remote_before"
expect 0 "and still nothing is uploaded" test "$(gate_note_uploads)" = 0

# An amend that keeps the tree is a new head and gets its own note, and the note
# for the old head stays.
old_gate_head=$gate_head
git commit -q --amend -m "Add a second problem text" -m "Reworded only; the content is unchanged."
gate_head=$(git rev-parse HEAD)
expect 0 "an amended head is pushed" git push -q -f gate HEAD:refs/heads/gate-rust
expect 0 "the amended head has a note" gate_note_of "$gate_head"
expect 0 "the old head keeps its note" gate_note_of "$old_gate_head"
expect 0 "the new note was uploaded once" test "$(gate_note_uploads)" = 1

# A note another clone made for another head survives a push from here.
git --git-dir="$work/gate.git" -c user.name=Other -c user.email=other@example.com notes --ref="$gate_notes" add -m "from elsewhere" "$(git rev-parse gate-base)"
printf 'four\n' > problem-bank/gate4.txt
git add problem-bank/gate4.txt
git commit -q -m "Add a fourth problem" -m "Pushed beside a note made elsewhere."
plant_receipt rust true
gate_head=$(git rev-parse HEAD)
expect 0 "a new head is pushed beside a foreign note" git push -q gate HEAD:refs/heads/gate-rust
expect 0 "the foreign note is kept" gate_note_of "$(git rev-parse gate-base)"
expect 0 "the new head has its note" gate_note_of "$gate_head"

# A remote that refuses the note stops the push, because in-scope work would
# otherwise arrive without its evidence.
git init -q --bare "$work/gate-reject.git"
mkdir -p "$work/gate-reject.git/hooks"
cat > "$work/gate-reject.git/hooks/pre-receive" << 'HOOK'
#!/bin/sh
while read -r old new ref; do
    [ "$ref" != refs/notes/codetrial-gate ] || exit 1
done
HOOK
chmod +x "$work/gate-reject.git/hooks/pre-receive"
git remote add gate-reject "$work/gate-reject.git"
git switch -q -c gate-reject-branch gate-base
mkdir -p problem-bank
printf 'reject\n' > problem-bank/reject.txt
git add problem-bank/reject.txt
git commit -q -m "Change the problem bank again" -m "Pushed to a remote that refuses the note."
plant_receipt rust true
expect 1 "a remote that refuses the note stops the push" \
    git push -q gate-reject HEAD:refs/heads/gate-reject-branch
contains "the push says the evidence could not be sent" "$work/last.out" \
    "cannot send the gate evidence"
expect 1 "and the branch is not sent without it" \
    git --git-dir="$work/gate-reject.git" rev-parse -q --verify refs/heads/gate-reject-branch
git switch -q gate-rust

# A head with nothing behind it, for the pushes that are not judged: a tag, a
# deletion, and a branch that is.
printf 'three\n' > problem-bank/gate3.txt
git add problem-bank/gate3.txt
git commit -q -m "Add a third problem" -m "No gate run on this one."
git tag -a -m "A tag of a head with no receipt" gate-tag
expect 0 "a tag is not judged for a receipt" git push -q gate refs/tags/gate-tag
expect 0 "a deletion is not judged for a receipt" git push -q gate :refs/heads/gate-docs
expect 1 "the branch of that head is" git push -q gate HEAD:refs/heads/gate-bare

# Without a toolchain the refusal carries the environment check's own words.
mkdir "$work/gate-bin"
for tool in git sh python3 awk sed grep mktemp rm cat uname od date mkdir dirname tr head tail sort cut wc expr touch find ls env; do
    found=$(command -v "$tool") || continue
    case $found in /*) ln -s "$found" "$work/gate-bin/$tool" ;; esac
done

# shellcheck disable=SC2317,SC2329
push_without_cargo()
{
    printf 'refs/heads/gate-bare %s refs/heads/gate-bare %040d\n' "$(git rev-parse HEAD)" 0 \
        | env PATH="$work/gate-bin" "$hooks/pre-push" gate "$work/gate.git"
}
expect 1 "a push with no receipt and no cargo is refused" push_without_cargo
contains "the refusal carries the environment check's report" "$work/last.out" "fail: cargo"

# A clone with no main of its own to measure from, as a fork under another name
# is before its first fetch, is not turned away: the hook says it cannot tell
# and sends the evidence when there is some. With any of the other mains it
# measures from the first that resolves.
gate_origin=$(git rev-parse -q --verify refs/remotes/origin/main || :)
gate_upstream=$(git rev-parse -q --verify refs/remotes/upstream/main || :)
git update-ref -d refs/remotes/origin/main
git update-ref -d refs/remotes/upstream/main

# A commit on a fresh branch from the base, changing one file.
gate_branch()
{
    git switch -q -c "$1" gate-base \
        && mkdir -p "$(dirname "$2")" \
        && printf '%s\n' "$1" > "$2" \
        && git add "$2" \
        && git commit -q -m "Add a file for a base case" -m "Pushed to see how the hook measures a branch with no main."
}

gate_branch gate-nobase-docs docs/nobase.txt
expect 0 "a docs-only push with no base to measure from is accepted" \
    git push -q gate HEAD:refs/heads/gate-nobase-docs
contains "the push says it could not tell" "$work/last.out" \
    "could not tell whether this push changes Rust sources"
gate_branch gate-nobase-rust problem-bank/nobase.txt
expect 0 "an in-scope push with no base and no receipt is accepted" \
    git push -q gate HEAD:refs/heads/gate-nobase-rust
expect 1 "and sends no note" gate_note_of "$(git rev-parse HEAD)"
gate_branch gate-nobase-receipt problem-bank/nobase2.txt
plant_receipt rust true
expect 0 "an in-scope push with no base and a receipt is accepted" \
    git push -q gate HEAD:refs/heads/gate-nobase-receipt
expect 0 "and sends its note" gate_note_of "$(git rev-parse HEAD)"

# origin's main stands in when the push remote has none.
git update-ref refs/remotes/origin/main "$(git rev-parse gate-base)"
gate_branch gate-fallback problem-bank/fallback.txt
expect 1 "an in-scope push measured from origin's main is refused with no receipt" \
    git push -q gate HEAD:refs/heads/gate-fallback
contains "the refusal is the evidence's" "$work/last.out" "no passing gate run is on record"
absent "a measured push does not say it could not tell" "$work/last.out" "could not tell"

# The first main that resolves wins: upstream's here, which does not hold the
# change, so the branch is in scope; origin's, which holds it, would say it is
# not.
git update-ref refs/remotes/upstream/main "$(git rev-parse gate-base)"
git update-ref refs/remotes/origin/main "$(git rev-parse gate-fallback)"
expect 1 "upstream's main is measured from before origin's" \
    git push -q gate gate-fallback:refs/heads/gate-first

# Then origin's before the remote's default branch.
git update-ref -d refs/remotes/upstream/main
git update-ref refs/remotes/origin/main "$(git rev-parse gate-base)"
git update-ref refs/remotes/gate/HEAD "$(git rev-parse gate-fallback)"
expect 1 "origin's main is measured from before the remote's default branch" \
    git push -q gate gate-fallback:refs/heads/gate-first

# And the remote's default branch when nothing else resolves.
git update-ref -d refs/remotes/origin/main
git switch -q gate-fallback
mkdir -p docs
printf 'more\n' > docs/fallback.txt
git add docs/fallback.txt
git commit -q -m "Describe the fallback" -m "A change nothing in the Rust lane reads."
expect 0 "the remote's default branch is the last base tried" \
    git push -q gate HEAD:refs/heads/gate-last
absent "a push measured from it does not say it could not tell" "$work/last.out" "could not tell"
git update-ref -d refs/remotes/gate/HEAD
[ -z "$gate_origin" ] || git update-ref refs/remotes/origin/main "$gate_origin"
[ -z "$gate_upstream" ] || git update-ref refs/remotes/upstream/main "$gate_upstream"

if [ -n "$gate_policy" ]; then
    git update-ref refs/remotes/upstream/main "$gate_policy"
else
    git update-ref -d refs/remotes/upstream/main
fi
git switch -q "$previous"

# Linked worktrees share .git/hooks. The installed wrapper must therefore find
# the worktree that runs it, rather than remain a link into this checkout.
git worktree add -q -b linked "$work/linked" || exit 1
cp -R scripts "$work/linked/" || exit 1
rm -f "$hooks/pre-commit"
(cd "$work/linked" && ./scripts/install-git-hooks.sh > "$work/linked.out") || exit 1
contains "linked installer installs its hook" "$work/linked.out" "HOOK    pre-commit"
cases=$((cases + 1))
printf '#!/bin/sh\nexit 1\n' > scripts/git-pre-commit.sh
(cd "$work/linked" \
    && printf 'linked\n' > linked.txt \
    && git add linked.txt \
    && git commit -q -m "Add the linked worktree" \
        -m "The hook must resolve to this worktree's scripts." > /dev/null) \
    || fail "a linked worktree runs its own hook"

# A commit that finds no hook passes too, so the case above cannot tell its own
# hook from none. A linked worktree is where git answers --git-path with an
# absolute path, and Git for Windows spells it with a drive letter, which the
# installer and the hook both once took for relative: the installer wrote into a
# directory under the worktree, and the hook could not copy the index.
expect 0 "the linked installer writes the shared hook" test -f "$hooks/pre-commit"
printf 'tidy\n' > "$work/linked/tidy.txt"
git -C "$work/linked" add tidy.txt
expect 0 "a linked worktree judges what it staged" \
    git -C "$work/linked" commit -q -m "Add a tidy file" \
    -m "The shared hook must judge what this worktree staged."
printf 'untidy \n' > "$work/linked/tidy.txt"
git -C "$work/linked" add tidy.txt
expect 1 "a linked worktree refuses what it staged" \
    git -C "$work/linked" commit -q -m "Leave a trailing space" \
    -m "The shared hook must refuse what this worktree staged."
contains "the refusal is the staged content's" "$work/last.out" "trailing whitespace"

if [ "$failures" -eq 0 ]; then
    printf '  HOOKS   %d checks passed\n' "$cases"
    exit 0
fi

printf '  HOOKS   %d of %d checks failed\n' "$failures" "$cases" >&2
exit 1
