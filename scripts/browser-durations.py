#!/usr/bin/env python3

r"""Rebuild tests/browser/durations.json from CI logs on standard input.

    logs=$(mktemp -d) &&
    runs=$(gh run list --workflow check.yml --branch main --event push \
            --status success --limit 5 --json databaseId -q '.[].databaseId') &&
    (printf '%s\n' "$runs" | while read -r run; do
        gh run view "$run" --log > "$logs/$run.log" || exit 1
    done) &&
        cat "$logs"/*.log | python3 scripts/browser-durations.py > durations.new &&
    mv durations.new tests/browser/durations.json

Run it from the repository root, on runs from after the timing reporter landed.
Each log goes to a file first, so a run whose log cannot be fetched stops the
refresh instead of leaving a median over fewer runs.

Each suite gets the median of the times the logs report for it. Suites quicker
than FLOOR seconds are left out, so the record changes less often. A recorded
suite the logs say nothing about keeps its time, since a cancelled job or a
skipped run does not make it quick.
"""

from __future__ import annotations

import json
import re
import statistics
import sys
from pathlib import Path

SUITES = Path(__file__).resolve().parents[1] / "tests/browser"
FLOOR = 5.0
LINE = re.compile(r"browser-time (\d+\.\d+) (\S+\.test\.js)\s*$")


def main() -> int:
    times: dict[str, list[float]] = {}
    for line in sys.stdin:
        found = LINE.search(line)
        if found and (SUITES / found[2]).is_file():
            times.setdefault(found[2], []).append(float(found[1]))
    if not times:
        print("no browser-time lines on standard input", file=sys.stderr)
        return 1
    medians = {name: statistics.median(seen) for name, seen in sorted(times.items())}
    slow = {name: round(s, 1) for name, s in medians.items() if s >= FLOOR}
    record = SUITES / "durations.json"
    old = json.loads(record.read_text()) if record.exists() else {}
    for name, seconds in old.items():
        if name not in medians and (SUITES / name).is_file():
            print(f"no time for {name}, keeping {seconds}", file=sys.stderr)
            slow[name] = seconds
    print(json.dumps(dict(sorted(slow.items())), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
