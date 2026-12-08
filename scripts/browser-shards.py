#!/usr/bin/env python3

"""Print the browser suites that one CI shard runs.

    browser-shards.py INDEX/TOTAL RECORD FILE...

RECORD is a JSON object from suite file name to seconds. It names only the slow
suites, and may be missing. The same files and record always give the same
slices, so the shard jobs agree without talking to each other.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

# What scripts/test.sh passes to node as --test-concurrency.
WIDTH = 2

# The record leaves out suites too quick to matter; this is about what one takes.
UNRECORDED = 1.0


def weights(files: list[Path], record: Path) -> dict[Path, float]:
    """The expected seconds of each file."""
    seconds = json.loads(record.read_text()) if record.exists() else {}
    return {path: seconds.get(path.name, UNRECORDED) for path in files}


def duration(files: list[Path], weight: dict[Path, float]) -> float:
    """How long node takes: it starts files in name order, WIDTH at a time."""
    slots = [0.0] * WIDTH
    for path in sorted(files):
        slots[slots.index(min(slots))] += weight[path]
    return max(slots)


def cost(times: list[float]) -> tuple[float, float]:
    # The slowest slice is what CI waits for. The squares break the ties, so a
    # move that only shortens another slice still counts as progress.
    return max(times), sum(time * time for time in times)


def partition(weight: dict[Path, float], total: int) -> list[list[Path]]:
    """Even out the totals, then move single files while the cost drops."""
    slices: list[list[Path]] = [[] for _ in range(total)]
    loads = [0.0] * total
    for path in sorted(weight, key=lambda p: (-weight[p], p)):
        lightest = loads.index(min(loads))
        slices[lightest].append(path)
        loads[lightest] += weight[path]

    times = [duration(part, weight) for part in slices]
    while True:
        best = None
        best_cost = cost(times)
        for source in range(total):
            # An empty slice fails the browser lane.
            if len(slices[source]) < 2:
                continue
            for path in sorted(slices[source]):
                rest = [other for other in slices[source] if other != path]
                for target in range(total):
                    if target == source:
                        continue
                    grown = [*slices[target], path]
                    moved = list(times)
                    moved[source] = duration(rest, weight)
                    moved[target] = duration(grown, weight)
                    if cost(moved) < best_cost:
                        best_cost = cost(moved)
                        best = (source, target, rest, grown, moved)
        if best is None:
            return slices
        source, target, rest, grown, times = best
        slices[source], slices[target] = rest, grown


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    index, total = (int(part) for part in argv[0].split("/"))
    files = [Path(name) for name in argv[2:]]
    for path in sorted(partition(weights(files, Path(argv[1])), total)[index - 1]):
        print(path)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
