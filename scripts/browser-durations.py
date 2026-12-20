#!/usr/bin/env python3

"""Rebuild tests/browser/durations.json from CI logs on standard input.

    scripts/refresh-browser-durations.sh        # rebuild from CI logs
    browser-durations.py < LOG > durations.json # the step it runs

The refresh script fetches the logs of the last successful push runs of
check.yml on main, so run it from the repository root, on runs from after the
timing reporter landed. Each log is fetched into a file first, so a run whose
log cannot be fetched stops the refresh instead of leaving a median over fewer
runs.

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
