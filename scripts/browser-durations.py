#!/usr/bin/env python3

"""Rebuild or check tests/browser/durations.json from `browser-time` lines.

    scripts/refresh-browser-durations.sh        # rebuild from CI logs
    browser-durations.py < LOG > durations.json # the step it runs
    browser-durations.py --check LOG            # warn about a slower suite

The refresh script fetches the logs of the last successful push runs of
check.yml on main, so run it from the repository root, on runs from after the
timing reporter landed. Each log is fetched into a file first, so a run whose
log cannot be fetched stops the refresh instead of leaving a median over fewer
runs.

Each suite gets the median of the times the logs report for it. Suites quicker
than FLOOR seconds are left out, so the record changes less often. A recorded
suite the logs say nothing about keeps its time, since a cancelled job or a
skipped run does not make it quick.

With --check, one log is compared with the record and each suite that got
slower is printed as a `::warning::` line for GitHub Actions: a suite that took
more than DRIFT times its recorded seconds, where a suite the record leaves out
counts as FLOOR seconds. A run a little over FLOOR is noise, so it takes twice
that to call a left-out suite slow. A suite that got quicker is not reported.
It exits 0 for any log with timings, so a stale record is reported and never
fails a job.
"""

from __future__ import annotations

import json
import re
import statistics
import sys
from pathlib import Path

SUITES = Path(__file__).resolve().parents[1] / "tests/browser"
FLOOR = 5.0
# How many times its recorded seconds a suite may take before --check says so.
# A suite the record leaves out is taken to need FLOOR seconds.
DRIFT = 2.0
RECORD = SUITES / "durations.json"
LINE = re.compile(r"browser-time (\d+\.\d+) (\S+\.test\.js)\s*$")


def read_times(lines) -> dict[str, list[float]]:
    """The seconds each existing suite took, one entry per line that names it."""
    times: dict[str, list[float]] = {}
    for line in lines:
        found = LINE.search(line)
        if found and (SUITES / found[2]).is_file():
            times.setdefault(found[2], []).append(float(found[1]))
    return times


def read_record() -> dict[str, float]:
    """The recorded seconds per suite; empty when there is no record yet."""
    return json.loads(RECORD.read_text()) if RECORD.exists() else {}


def suite_medians(times: dict[str, list[float]]) -> dict[str, float]:
    """The median seconds per suite, so both modes treat repeated lines alike."""
    return {name: statistics.median(seen) for name, seen in sorted(times.items())}


def check(log: Path) -> int:
    """Warn about every suite that now takes much longer than the record says."""
    if not log.is_file():
        print(f"{log} does not exist; the gates write it", file=sys.stderr)
        return 1
    with log.open() as lines:
        times = read_times(lines)
    if not times:
        print(f"no browser-time lines in {log}", file=sys.stderr)
        return 1
    old = read_record()
    for name, took in suite_medians(times).items():
        recorded = old.get(name)
        if took <= DRIFT * (FLOOR if recorded is None else recorded):
            continue
        says = "does not name it" if recorded is None else f"records {recorded}s"
        where = RECORD.relative_to(SUITES.parents[1])
        print(f"::warning::{name} took {took:.2f}s but {where} {says}")
    return 0


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "--check":
        return check(Path(argv[1]))
    if argv:
        print(__doc__, file=sys.stderr)
        return 2
    times = read_times(sys.stdin)
    if not times:
        print("no browser-time lines on standard input", file=sys.stderr)
        return 1
    medians = suite_medians(times)
    slow = {name: round(s, 1) for name, s in medians.items() if s >= FLOOR}
    for name, seconds in read_record().items():
        if name not in medians and (SUITES / name).is_file():
            print(f"no time for {name}, keeping {seconds}", file=sys.stderr)
            slow[name] = seconds
    print(json.dumps(dict(sorted(slow.items())), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
