#!/usr/bin/env python3

"""Run independent unittest cases concurrently and report failures by test id.

Cases must own their fixtures and use copied environments. Cases run on
threads by default, which share every module, so a suite whose cases patch a
shared one (subprocess, a module global) takes --processes: each case then
runs in a worker process of its own interpreter, isolated from the cases
running beside it as a serial run would be, and as fast as the threads.
Child processes release the GIL while they run, so threads can overlap them.
Executable stubs should use tests/support.py's write_executable to avoid an
inherited writable descriptor causing "Text file busy" in another test's fork.
"""

import argparse
import importlib.util
import multiprocessing
import os
import sys
import time
import unittest
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool


def load_cases(path):
    """Every TestCase in one test file, addressed the way the gate addresses it.

    By path rather than by module name: the gate names these files directly and
    `tests/` is not a package, so `unittest`'s own discovery refuses it.
    """
    # A suite imports support.py beside it. Appended, so nothing there can hide
    # a standard module.
    beside = os.path.dirname(os.path.abspath(path))
    if beside not in sys.path:
        sys.path.append(beside)
    name = os.path.splitext(os.path.basename(path))[0]
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    # Registered before execution so a suite that imports itself, or pickles a
    # case, finds the same module object rather than loading a second copy.
    sys.modules[name] = module
    spec.loader.exec_module(module)

    cases = []

    def flatten(suite):
        for item in suite:
            if isinstance(item, unittest.TestSuite):
                flatten(item)
            else:
                cases.append(item)

    flatten(unittest.TestLoader().loadTestsFromModule(module))
    return cases


def run_case(case):
    result = unittest.TestResult()
    case(result)
    return result


def outcome(case):
    """What running one case found, as plain strings, so it crosses from a
    worker process: its failures and errors with their traces, whether it
    passed though expected to fail, and its skips with their reasons."""
    result = run_case(case)
    return (
        [(str(c), trace) for c, trace in result.failures + result.errors],
        [str(c) for c in result.unexpectedSuccesses],
        [(str(c), reason) for c, reason in result.skipped],
    )


# The cases a worker process runs, by their index in the parent's list: a
# forked worker inherits the parent's, and a spawned one loads the same paths
# in the same order.
CASES = []


def load_worker(paths):
    if not CASES:
        for path in paths:
            CASES.extend(load_cases(path))


def outcome_at(index):
    return outcome(CASES[index])


def run_in_processes(paths, count, jobs):
    """The outcome of each case, run in worker processes. Fork is used where
    it is the platform's own, and spawn elsewhere (macOS, where fork is
    unsafe once a framework has started threads)."""
    method = "fork" if sys.platform.startswith("linux") else "spawn"
    with ProcessPoolExecutor(
        max_workers=jobs,
        mp_context=multiprocessing.get_context(method),
        initializer=load_worker,
        initargs=(paths,),
    ) as pool:
        return list(pool.map(outcome_at, range(count)))


def main():
    # The summary line only. `argparse` reflows what it is given and would
    # otherwise print the whole rationale above as one paragraph, which is
    # written for someone reading the file rather than a terminal.
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("paths", nargs="+", help="unittest files to run")
    parser.add_argument(
        "--jobs",
        type=int,
        # Capped rather than unbounded: past about this many the fake binaries
        # are contending for process slots rather than running, and the number
        # stops buying wall clock. Measured at 8, 16 and 32 on a 64-core box:
        # 7.4s, 5.0s, 3.8s against 56.3s serial.
        default=min(32, os.cpu_count() or 4),
        help="cases to run at once (default: min(32, cpus))",
    )
    parser.add_argument(
        "--processes",
        action="store_true",
        help="run each case in a worker process, for cases that patch shared modules",
    )
    arguments = parser.parse_args()
    # Rejected here rather than by the pool, which raises a bare ValueError and
    # gives the caller a traceback for what is a mistyped flag.
    if arguments.jobs < 1:
        parser.error("--jobs must be at least 1")

    load_worker(arguments.paths)
    cases = CASES

    # An empty run is not a pass. Nothing here can tell a file with no tests
    # from one whose tests stopped being collected, and the second is a lane
    # that has quietly stopped gating while still printing OK.
    if not cases:
        print(f"no tests found in {' '.join(arguments.paths)}", file=sys.stderr)
        return 1

    jobs = min(arguments.jobs, len(cases))
    started = time.monotonic()
    if arguments.processes:
        try:
            results = run_in_processes(arguments.paths, len(cases), jobs)
        except BrokenProcessPool:
            # A case that ends its process (os._exit, a crash) takes its worker
            # with it, and the pool cannot say which case it was running.
            print("a worker process died while running a case", file=sys.stderr)
            return 1
    else:
        with ThreadPoolExecutor(max_workers=jobs) as pool:
            results = list(pool.map(outcome, cases))
    elapsed = time.monotonic() - started

    failures = sorted(
        (entry for found, _, _ in results for entry in found),
        key=lambda entry: entry[0],
    )
    # Counted as a failure because `unittest.TestResult.wasSuccessful` counts it
    # as one, and this runner replaces that verdict. A case marked
    # `expectedFailure` that starts passing is a gate that has stopped gating,
    # which is the one result nobody goes looking for.
    unexpected = sorted(case for _, passed, _ in results for case in passed)
    skips = sorted(
        (entry for _, _, skipped in results for entry in skipped),
        key=lambda entry: entry[0],
    )

    for case, trace in failures:
        print(f"\n{'=' * 70}\nFAIL: {case}\n{'-' * 70}\n{trace}", file=sys.stderr)
    for case in unexpected:
        print(f"\n{'=' * 70}\nUNEXPECTED SUCCESS: {case}", file=sys.stderr)
    # scripts/test.sh reads these lines into its summary of what was not
    # checked, and fails CI on them.
    for case, reason in skips:
        print(f"SKIP: {case}: {reason}", file=sys.stderr)

    detail = f" ({len(skips)} skipped)" if skips else ""
    print(f"Ran {len(cases)} tests in {elapsed:.3f}s across {jobs} jobs{detail}")
    if failures or unexpected:
        counted = [f"failures={len(failures)}"] if failures else []
        if unexpected:
            counted.append(f"unexpected successes={len(unexpected)}")
        print(f"FAILED ({', '.join(counted)})", file=sys.stderr)
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
