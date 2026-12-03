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
    files, _ = diffmodel.parse(diff.read_text(encoding="utf-8", errors="replace"))
    for file in files:
        names = found[file["path"]]
        # `$` is an identifier character in JavaScript; in Rust it opens a
        # macro metavariable, so there it stays a boundary.
        extra = "$" if file["path"].endswith((".js", ".mjs", ".cjs")) else ""
        identifier = re.compile(
            rf"(?<![A-Za-z0-9_{extra}])[A-Za-z_{extra}][A-Za-z0-9_{extra}]*"
        )
        for hunk in file["hunks"]:
            for line in hunk["lines"]:
                if line["k"] in ("a", "d"):
                    names.update(identifier.findall(line["t"]))
    return found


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
    files_path, diff_path, table_path = map(Path, sys.argv[1:])
    print(json.dumps(route(json.loads(files_path.read_bytes()), diff_path, table_path)))
