#!/usr/bin/env python3

"""Rebuild tests/browser/durations.json from CI logs on standard input.

    for run in RUN...; do gh run view "$run" --log; done |
        python3 scripts/browser-durations.py > durations.new
    mv durations.new tests/browser/durations.json

Each suite gets the median of the times the logs report for it. Suites quicker
than FLOOR seconds are left out, so the record changes less often.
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
    print(json.dumps(slow, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
