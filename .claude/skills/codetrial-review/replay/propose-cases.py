#!/usr/bin/env python3
"""Trace old-side hunks to merged PRs and propose candidates for a curator."""

import argparse
import datetime
import functools
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", "--literal-pathspecs", *args])


def paths(commit):
    raw = git("diff", "--name-only", "--no-renames", "-z", commit + "^1", commit)
    return [os.fsdecode(name) for name in raw.split(b"\0") if name]


def origins(commit, changed):
    parent = commit + "^1"
    blamed = set()
    for path in changed:
        patch = git(
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            parent,
            commit,
            "--",
            path,
        )
        for start, count in re.findall(rb"^@@ -(\d+)(?:,(\d+))? \+", patch, re.M):
            length = int(count or 1)
            if not length:
                continue
            lines = "{},+{}".format(int(start), length)
            data = git("blame", "--porcelain", "-L", lines, parent, "--", path)
            blamed.update(
                match.decode()
                for match in re.findall(rb"^([a-f0-9]{40}) \d+ \d+", data, re.M)
            )
    return blamed


def instant(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))


def propose(db_path, repo, main):
    with sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        rows = {
            r["number"]: r
            for r in db.execute(
                "select * from threads where kind='pr' and merged is not null and deleted is null"
            )
        }
        if not rows:
            raise ValueError("no merged PRs in memory")
        first_pr = db.execute(
            "select min(number) from threads where kind='pr'"
        ).fetchone()[0]
    candidates = {
        n for n, r in rows.items() if re.search(r"\bfix(?:es|ed)?\b", r["title"], re.I)
    }
    memory = Path(__file__).resolve().parents[1] / "memory.py"
    text = subprocess.check_output(
        [
            sys.executable,
            memory,
            "--db",
            db_path,
            "--repo",
            repo,
            "fixes",
            "--text",
            "fix regression bug defect",
            "--limit",
            str(len(rows)),
        ],
        text=True,
    )
    candidates.update(int(n) for n in re.findall(r"^#(\d+) merged ", text, re.M))
    by_sha = {r["merge_sha"]: n for n, r in rows.items() if r["merge_sha"]}
    mainline = set(git("rev-list", "--first-parent", main).decode().splitlines())

    merges = {n: (r["merge_sha"], r["merged"]) for n, r in rows.items()}

    @functools.lru_cache(maxsize=None)
    def prs(sha):
        if sha in by_sha:
            return {by_sha[sha]}
        if sha not in mainline:
            # A line usually blames the side-branch commit that wrote it.
            # The first mainline descendant is the merge that introduced it.
            descendants = (
                git(
                    "rev-list",
                    "--topo-order",
                    "--reverse",
                    "--ancestry-path",
                    "{}..{}".format(sha, main),
                )
                .decode()
                .splitlines()
            )
            merge = next((commit for commit in descendants if commit in mainline), None)
            if merge in by_sha:
                return {by_sha[merge]}
        raw = subprocess.check_output(
            [
                "gh",
                "api",
                "--paginate",
                "repos/{}/commits/{}/pulls".format(repo, sha),
                "--jq",
                ".[] | select(.merged_at) | [.number,.merge_commit_sha,.merged_at] | @tsv",
            ],
            text=True,
        )
        numbers = set()
        for line in raw.splitlines():
            number, merge_sha, merged = line.split("\t")
            number = int(number)
            numbers.add(number)
            merges[number] = (merge_sha, merged)
        return numbers

    output = []
    touched = set()
    areas = set()
    for n in sorted(candidates):
        fix = rows[n]
        sha = fix["merge_sha"]
        row = {"fix_pr": n, "fix_commit": sha}
        output.append(row)
        if sha not in mainline:
            row["excluded"] = "fix-off-main"
            continue
        changed = paths(sha)
        origins_here = origins(sha, changed)
        mapped = [prs(origin) for origin in origins_here]
        ids = set().union(*mapped)
        touched.update(ids)
        if not origins_here:
            row["excluded"] = "added-only"
        elif any(not matches for matches in mapped):
            row["excluded"] = "unmapped-blame"
        elif len(ids) != 1:
            row["excluded"] = "ambiguous-blame"
        else:
            intro = next(iter(ids))
            if intro < first_pr:
                row["excluded"] = "predates-memory"
            elif intro == n:
                row["excluded"] = "self-blame"
            elif merges[intro][0] not in mainline:
                row["excluded"] = "introducer-unavailable"
            elif not (
                git("rev-list", "--parents", "-n", "1", merges[intro][0])
                .strip()
                .count(b" ")
            ):
                row["excluded"] = "introducer-without-parent"
            elif (
                instant(fix["merged"]) - instant(merges[intro][1])
            ).total_seconds() <= 86400:
                row["excluded"] = "within-one-day"
            else:
                head = merges[intro][0]
                # The files under review: those the introducer changed and the
                # fix corrects, not a test or refactor the fix alone touched.
                introduced = set(paths(head))
                row.update(
                    type="detect",
                    case_id="detect-{}".format(n),
                    introduced_pr=intro,
                    introduced_commit=head,
                    base_commit=git("rev-parse", head + "^1").decode().strip(),
                    files=[path for path in changed if path in introduced],
                    problem_description=fix["title"],
                )
                areas.update(Path(path).parent for path in row["files"])
    now = datetime.datetime.now(datetime.timezone.utc)
    for n, r in sorted(rows.items()):
        sha = r["merge_sha"]
        if (
            n in candidates
            or n in touched
            or sha not in mainline
            or (now - instant(r["merged"])).days < 90
        ):
            continue
        if not git("rev-list", "--parents", "-n", "1", sha).strip().count(b" "):
            continue
        changed = paths(sha)
        if areas.intersection(Path(path).parent for path in changed):
            output.append(
                dict(
                    type="control",
                    case_id="control-{}".format(n),
                    introduced_pr=n,
                    introduced_commit=sha,
                    base_commit=git("rev-parse", sha + "^1").decode().strip(),
                    files=changed,
                )
            )
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--repo", default="sysprog21/codetrial")
    parser.add_argument("--main", default="main")
    args = parser.parse_args()
    print(json.dumps(propose(args.db, args.repo, args.main), indent=2))


if __name__ == "__main__":
    main()
