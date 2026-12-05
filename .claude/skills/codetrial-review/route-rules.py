#!/usr/bin/env python3
"""Attach review rules and the changed paths or identifiers that selected them."""

import fnmatch
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import diffmodel


def changed_identifiers(diff):
    found = defaultdict(set)
    files, problems = diffmodel.parse(
        diff.read_text(encoding="utf-8", errors="replace")
    )
    # A hunk read only in part hides the identifiers on its unread lines, and
    # with them the rules they select.
    if problems:
        raise SystemExit("\n".join(f"{diff}: {problem}" for problem in problems))
    for file in files:
        names = found[file["path"]]
        # A removed line is read in the language of the path it came from,
        # which a rename can change.
        added = identifier_pattern(file["path"])
        removed = identifier_pattern(file.get("old_path") or file["path"])
        for hunk in file["hunks"]:
            for line in hunk["lines"]:
                if line["k"] == "a":
                    names.update(added.findall(line["t"]))
                elif line["k"] == "d":
                    names.update(removed.findall(line["t"]))
    return found


def identifier_pattern(path):
    # `$` is an identifier character in JavaScript; in Rust it opens a
    # macro metavariable, so there it stays a boundary.
    extra = "$" if path.endswith((".js", ".mjs", ".cjs")) else ""
    return re.compile(rf"(?<![A-Za-z0-9_{extra}])[A-Za-z_{extra}][A-Za-z0-9_{extra}]*")


def route(files, diff, table):
    identifiers = changed_identifiers(diff)
    routes = []
    for number, row in enumerate(table.read_text().splitlines(), start=1):
        if not row.strip() or row.lstrip().startswith("#"):
            continue
        fields = row.split()
        if len(fields) != 2:
            raise SystemExit(f"{table}:{number}: expected a pattern and rule")
        routes.append(fields)
    for file in files:
        reasons = []
        for pattern, rule in routes:
            if pattern.startswith("symbol:"):
                symbol = pattern[len("symbol:") :]
                for name in sorted(identifiers[file["path"]]):
                    if fnmatch.fnmatchcase(name, symbol):
                        reasons.append(
                            dict(rule=rule, via="symbol", pattern=symbol, matched=name)
                        )
            elif fnmatch.fnmatchcase(file["path"], pattern):
                reasons.append(dict(rule=rule, via="path", pattern=pattern))
        file["rules"] = list(dict.fromkeys(reason["rule"] for reason in reasons))
        file["rule_reasons"] = reasons
    return files


if __name__ == "__main__":
    if len(sys.argv) != 4:
        print("usage: route-rules.py FILES_JSON DIFF RULE_TABLE", file=sys.stderr)
        sys.exit(2)
    files_path, diff_path, table_path = map(Path, sys.argv[1:])
    print(json.dumps(route(json.loads(files_path.read_bytes()), diff_path, table_path)))
