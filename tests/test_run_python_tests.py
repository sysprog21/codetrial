"""scripts/run-python-tests.py, run as the gate runs it, on scratch suites."""

import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "scripts/run-python-tests.py"

# Two cases that run at once and meet through files, with a bounded wait so
# neither can hang the suite: `first` sets a module global and waits for
# `second` to have looked, and `second` waits for it to be set and checks it
# is not. A thread shares the module and sees it; a process has its own.
SHARED_GLOBAL = """
import os, time, unittest
from pathlib import Path
DIRECTORY = Path(os.environ["MEET"])
PATCHED = False

def wait_for(name):
    deadline = time.monotonic() + 20
    while not (DIRECTORY / name).exists():
        if time.monotonic() > deadline:
            raise AssertionError(f"{name} never appeared")
        time.sleep(0.01)

class Cases(unittest.TestCase):
    def test_first(self):
        global PATCHED
        PATCHED = True
        (DIRECTORY / "set").touch()
        wait_for("looked")

    def test_second(self):
        wait_for("set")
        try:
            self.assertFalse(PATCHED, "saw the other case's global")
        finally:
            (DIRECTORY / "looked").touch()
"""

OUTCOMES = """
import unittest

class Cases(unittest.TestCase):
    def test_passes(self):
        pass

    def test_fails(self):
        self.assertEqual(1, 2)

    def test_skips(self):
        self.skipTest("tool missing")

    @unittest.expectedFailure
    def test_starts_passing(self):
        pass
"""

DIES = """
import os, unittest

class Cases(unittest.TestCase):
    def test_dies(self):
        os._exit(3)

    def test_passes(self):
        pass
"""


class ProcessIsolation(unittest.TestCase):
    def run_suite(self, source, *flags, env=None):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        suite = Path(directory.name) / "test_scratch.py"
        suite.write_text(textwrap.dedent(source))
        return subprocess.run(
            [sys.executable, str(RUNNER), *flags, str(suite)],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
            env={**(env or {}), "PATH": "/usr/bin:/bin"},
        )

    def meeting(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return {"MEET": directory.name}

    def test_threads_share_a_module_global_and_processes_do_not(self):
        threads = self.run_suite(SHARED_GLOBAL, "--jobs", "2", env=self.meeting())
        self.assertEqual(threads.returncode, 1, threads.stderr)
        self.assertIn("saw the other case's global", threads.stderr)
        processes = self.run_suite(
            SHARED_GLOBAL, "--jobs", "2", "--processes", env=self.meeting()
        )
        self.assertEqual(processes.returncode, 0, processes.stderr)
        self.assertIn("Ran 2 tests", processes.stdout)

    def test_every_outcome_is_reported_from_a_worker_process(self):
        for flags in ((), ("--processes",)):
            with self.subTest(flags=flags):
                result = self.run_suite(OUTCOMES, *flags)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("FAIL: test_fails", result.stderr)
                self.assertIn("AssertionError: 1 != 2", result.stderr)
                self.assertIn("UNEXPECTED SUCCESS: test_starts_passing", result.stderr)
                self.assertRegex(result.stderr, r"SKIP: test_skips .*: tool missing")
                self.assertIn("Ran 4 tests", result.stdout)
                self.assertIn("(1 skipped)", result.stdout)

    def test_process_pool_caps_workers_at_case_count(self):
        env = self.meeting()
        suite = """
            import multiprocessing, os, unittest
            from pathlib import Path

            def record_worker():
                (Path(os.environ["MEET"]) / str(os.getpid())).touch()

            if hasattr(os, "register_at_fork"):
                os.register_at_fork(after_in_child=record_worker)
            if multiprocessing.current_process().name != "MainProcess":
                record_worker()

            class Cases(unittest.TestCase):
                def test_first(self): pass
                def test_second(self): pass
        """
        result = self.run_suite(suite, "--jobs", "8", "--processes", env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        workers = list(Path(env["MEET"]).iterdir())
        self.assertGreaterEqual(len(workers), 1)
        self.assertLessEqual(len(workers), 2)

    def test_a_worker_that_dies_fails_the_run(self):
        result = self.run_suite(DIES, "--processes")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("worker process", result.stderr)


if __name__ == "__main__":
    unittest.main()
