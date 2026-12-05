#!/usr/bin/env python3
"""Compare two PR ranges using the normalized range-diff from the bundle."""

import functools
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys


@functools.lru_cache(maxsize=None)
def lifecycle():
    """review-lifecycle.py beside this file, loaded by path and kept. Its
    load_sibling loads the other siblings this script reads."""
    path = Path(__file__).with_name("review-lifecycle.py")
    spec = importlib.util.spec_from_file_location("review-lifecycle", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def diff(base, head, *options):
    return subprocess.check_output(
        [
            "git",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            *options,
            base,
            head,
            "--",
        ]
    )


def paths(base, head):
    return [
        os.fsdecode(p) for p in diff(base, head, "--name-only", "-z").split(b"\0") if p
    ]


def patch(base, head):
    """The diff without what a rebase alone changes. Two equal results have
    equal git patch-ids too, which ignore more (whitespace among it)."""
    content = diff(base, head, "--binary", "--full-index")
    # Ignore only Git metadata. A source line always carries a hunk prefix.
    normalized = re.sub(
        rb"(?m)^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]+)?\n", b"", content
    )
    return re.sub(rb"(?m)^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@", b"@@", normalized)


def same_series(range_diff, *ranges):
    lines = Path(range_diff).read_bytes().splitlines()
    for position, line in enumerate(lines, 1):
        paired = re.match(
            rb" *([0-9]+): +[0-9a-f]+ = +([0-9]+): +[0-9a-f]+(?: |$)", line
        )
        expected = str(position).encode()
        if paired is None or paired.groups() != (expected, expected):
            return False

    # Git range-diff omits merges, whose presence matters to the register lens
    # even when their trees match and every non-merge commit pairs up.
    return bool(lines) and all(
        int(subprocess.check_output(["git", "rev-list", "--count", span])) == len(lines)
        for span in ranges
    )


def tools(head):
    """The names of the directories under tools/ at `head`."""
    listed = subprocess.check_output(
        ["git", "ls-tree", "--name-only", "-z", head, "tools/"]
    )
    return {os.fsdecode(p).split("/")[1] for p in listed.split(b"\0") if p}


def tree(path, tool_names=()):
    """The code tree a change to `path` can reach callers across: src/ with
    tests/ and the crate's manifest, web/, or one tools/<name>/ with
    tests/<name>/, whose tests that tool builds; else None."""
    parts = path.split("/")
    if parts[0] == "tests" and len(parts) > 2 and parts[1] in tool_names:
        return "tools/" + parts[1]
    if parts[0] in ("src", "tests") or path in ("Cargo.toml", "Cargo.lock", "build.rs"):
        return "src"
    if parts[0] == "web":
        return "web"
    if parts[0] == "tools" and len(parts) > 2:
        return "tools/" + parts[1]
    return None


def compare(old_base, old_head, new_base, new_head, range_diff):
    # Ask the fingerprint producer which review files are kit inputs.
    kit = lifecycle()
    prefix = kit.KIT_PREFIX
    changed = paths(new_base, new_head)
    directories = {os.path.dirname(p) for p in changed}
    # A caller or callee need not share the PR's directory (src/web/token.rs
    # calls src/token.rs), so a base change anywhere in its tree counts.
    names = tools(new_head)
    trees = {tree(p, names) for p in changed} - {None}
    # Both sides of the data-channel wire are one area, as the plan treats
    # them: a base change to either can make an unchanged side disagree.
    wire = kit.load_sibling("review-plan").WIRE
    on_wire = any(p in wire for p in changed)
    touches = [
        p
        for p in paths(old_base, new_base)
        if os.path.dirname(p) in directories
        or tree(p, names) in trees
        or (on_wire and p in wire)
        or p.startswith("docs/")
        or (p.startswith(prefix) and kit.kit_file(p[len(prefix) :]))
    ]
    return {
        # The series check reads a file and counts commits; the diffs can be
        # large, so they come second.
        "unchanged": same_series(
            range_diff, f"{old_base}..{old_head}", f"{new_base}..{new_head}"
        )
        and patch(old_base, old_head) == patch(new_base, new_head),
        "base_touch": touches,
    }


if __name__ == "__main__":
    if len(sys.argv) != 6:
        print(
            "usage: compare-inputs.py OLD_BASE OLD_HEAD NEW_BASE NEW_HEAD RANGE_DIFF",
            file=sys.stderr,
        )
        sys.exit(2)
    print(json.dumps(compare(*sys.argv[1:])))
