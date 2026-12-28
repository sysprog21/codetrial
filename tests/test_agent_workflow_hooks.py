"""The failure-loop hook, the closeout check and the tree fingerprint."""

import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

import support

ROOT = Path(__file__).resolve().parents[1]


def load(name, filename):
    return support.load(ROOT / "scripts" / filename)


loop = load("agent_failure_loop", "agent-failure-loop.py")
closeout = load("agent_closeout_check", "agent-closeout-check.py")


class FailureLoopTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.state = Path(self.dir.name) / "state.json"

    def run_gate(self, output, failure=True):
        return loop.update(output, self.state, failure)

    def test_second_identical_failure_prompts_and_names_the_gates(self):
        self.assertIsNone(self.run_gate("failed gates: clippy fmt\n"))
        message = self.run_gate("failed gates: fmt clippy\n")
        self.assertIn("2 runs in a row", message)
        self.assertIn("clippy fmt", message)

    def test_a_pass_or_a_different_failure_resets_the_count(self):
        self.run_gate("failed gates: fmt\n")
        self.assertIsNone(self.run_gate("failed gates: clippy\n"))
        self.assertIsNone(self.run_gate("all fine\n", failure=False))
        self.assertIsNone(self.run_gate("failed gates: clippy\n"))

    def test_an_aborted_run_leaves_the_count_alone(self):
        self.run_gate("failed gates: fmt\n")
        self.assertIsNone(self.run_gate("usage: test.sh [all | rust]\n"))
        self.assertIsNotNone(self.run_gate("failed gates: fmt\n"))

    def test_a_timed_out_run_leaves_the_count_alone(self):
        self.run_gate("failed gates: fmt\n")
        self.assertIsNone(self.run_gate("Command timed out after 120000ms\n"))
        self.assertIsNotNone(self.run_gate("failed gates: fmt\n"))

    def test_only_gate_commands_are_watched(self):
        for command in (
            "./scripts/test.sh rust",
            "make check",
            "cd x && scripts/test.sh",
            "timeout 900 ./scripts/test.sh rust",
            "env CI=1 make check",
            "time scripts/test.sh",
        ):
            self.assertTrue(loop.GATE_RUN.search(command), command)
        for command in (
            "ls",
            "make hooks",
            "git status",
            "grep -n x scripts/test.sh",
            "sed -n 1,9p scripts/test.sh",
            "git commit -m 'edit scripts/test.sh'",
            "cat ./scripts/test.sh",
        ):
            self.assertIsNone(loop.GATE_RUN.search(command), command)


GIT_ENV = {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"}


def make_repo(test):
    tmp = tempfile.TemporaryDirectory()
    test.addCleanup(tmp.cleanup)
    for args in (
        ["init", "-q"],
        [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "x",
        ],
    ):
        subprocess.run(["git", *args], cwd=tmp.name, check=True, env=GIT_ENV)
    return Path(tmp.name)


def ran(lane, tree="T1", passed=True, **more):
    return {"lane": lane, "passed": passed, "skipped": 3, "tree": tree, **more}


class ReceiptTests(unittest.TestCase):
    def fingerprint(self, repo, **env):
        done = subprocess.run(
            ["sh", str(ROOT / "scripts" / "tree-fingerprint.sh"), str(repo)],
            capture_output=True,
            text=True,
            check=True,
            env={**os.environ, **env},
        )
        return done.stdout.strip()

    def test_fingerprint_follows_tracked_and_untracked_content(self):
        repo = make_repo(self)
        clean = self.fingerprint(repo)
        self.assertEqual(clean, self.fingerprint(repo))
        (repo / "a.txt").write_text("one")
        first = self.fingerprint(repo)
        (repo / "a.txt").write_text("two")
        second = self.fingerprint(repo)
        # A tracked file is part of the diff against HEAD, not of the untracked list.
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@t"]
        subprocess.run([*git, "add", "a.txt"], cwd=repo, check=True, env=GIT_ENV)
        subprocess.run([*git, "commit", "-qm", "a"], cwd=repo, check=True, env=GIT_ENV)
        committed = self.fingerprint(repo)
        (repo / "a.txt").write_text("three")
        edited = self.fingerprint(repo)
        self.assertEqual(len({clean, first, second, committed, edited}), 5)

    def test_a_directory_that_is_not_a_work_tree_has_no_fingerprint(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        done = subprocess.run(
            ["sh", str(ROOT / "scripts" / "tree-fingerprint.sh"), tmp.name],
            capture_output=True,
            text=True,
        )
        self.assertEqual((done.returncode, done.stdout), (1, ""))

    def test_untracked_fingerprint_binds_each_path_to_its_file_type(self):
        repo = make_repo(self)
        regular, link = repo / "a file", repo / "b file"
        regular.write_text("contents")
        link.symlink_to("missing-target")
        first = self.fingerprint(repo)
        regular.unlink()
        link.unlink()
        regular.symlink_to("missing-target")
        link.write_text("contents")
        self.assertNotEqual(first, self.fingerprint(repo))

    def test_untracked_fingerprint_binds_each_file_to_its_execute_bit(self):
        repo = make_repo(self)
        script = repo / "run.sh"
        script.write_text("echo hi\n")
        script.chmod(0o644)
        plain = self.fingerprint(repo)
        script.chmod(0o755)
        if not os.access(script, os.X_OK):
            self.skipTest("the filesystem keeps no execute bit")
        self.assertNotEqual(plain, self.fingerprint(repo))

    def test_an_unreadable_untracked_file_still_has_a_fingerprint(self):
        repo = make_repo(self)
        locked = repo / "locked"
        locked.write_text("secret")
        locked.chmod(0)
        if os.access(locked, os.R_OK):
            self.skipTest("this user reads every file")
        before = self.fingerprint(repo)
        locked.unlink()
        self.assertNotEqual(before, self.fingerprint(repo))

    def test_a_missing_temporary_directory_falls_back(self):
        repo = make_repo(self)
        self.assertEqual(
            self.fingerprint(repo),
            self.fingerprint(repo, TMPDIR=str(repo / "no such directory")),
        )

    def test_fingerprint_excludes_its_own_temporary_files(self):
        repo = make_repo(self)
        self.assertEqual(
            self.fingerprint(repo), self.fingerprint(repo, TMPDIR=str(repo))
        )

    def test_the_closeout_check_runs_the_fingerprint_through_sh(self):
        # Windows cannot execute a .sh file and a checkout may lack the
        # executable bit; both made the Stop hook raise instead of answering.
        repo = make_repo(self)
        (repo / "scripts").mkdir()
        script = repo / "scripts" / "tree-fingerprint.sh"
        script.write_bytes((ROOT / "scripts" / "tree-fingerprint.sh").read_bytes())
        script.chmod(0o644)
        # A private copy: the other cases patch the shared module's globals
        # while they run in parallel with this one.
        own = load("agent_closeout_check_sh", "agent-closeout-check.py")
        with mock.patch.object(own, "ROOT", repo):
            self.assertEqual(own.tree(), self.fingerprint(repo))

    def status(self, receipts):
        with (
            mock.patch.object(closeout, "tree", return_value="T1"),
            mock.patch.object(closeout, "receipts", return_value=receipts),
        ):
            return closeout.status()

    def test_status_requires_every_lane_on_this_exact_tree(self):
        covered, text = self.status([ran("all", tree="T0")])
        self.assertEqual(covered, False)
        self.assertIn("none matches", text)
        covered, text = self.status([ran("all", passed=False, failed="fmt")])
        self.assertEqual(covered, False)
        self.assertIn("failed (all: fmt)", text)
        self.assertNotIn("not yet run", text)
        # One lane is not the gate: the reminder must stay.
        covered, text = self.status([ran("rust")])
        self.assertEqual(covered, False)
        self.assertIn("not yet run here: browser, portable", text)
        self.assertTrue(self.status([ran("rust"), ran("portable"), ran("browser")])[0])
        covered, text = self.status([ran("all")])
        self.assertTrue(covered)
        self.assertIn("all (3 skipped)", text)
        # A receipt that names no lane says none ran, whatever its verdict.
        for passed in ({}, {"passed": True}, {"passed": False}):
            with self.subTest(passed=passed):
                covered, text = self.status([{"tree": ran("all")["tree"], **passed}])
                self.assertEqual(covered, False)
                self.assertIn("none matches", text)

    def test_receipts_with_the_tree_id_and_toolchain_fields_are_still_read(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        receipt = ran(
            "all",
            worktree_tree="a" * 40,
            rustc="rustc 1.0.0",
            cargo="cargo 1.0.0",
            env={"profile": "local-rust", "ok": True, "required": [], "skipped": []},
        )
        (folder / "all.json").write_text(json.dumps(receipt))
        # The per-tree copies sit beside the lane files and are not lane receipts.
        (folder / "by-tree" / ("a" * 40)).mkdir(parents=True)
        (folder / "by-tree" / ("a" * 40) / "all.json").write_text(json.dumps(receipt))
        # A private copy: the other cases patch the shared module's globals while
        # they run in parallel with this one.
        own = load("agent_closeout_check_files", "agent-closeout-check.py")
        with (
            mock.patch.object(own, "tree", return_value="T1"),
            mock.patch.object(own, "receipts_folder", return_value=folder),
        ):
            self.assertEqual(own.receipts(), [receipt])
            self.assertTrue(own.status()[0])

    def test_a_later_lane_failure_beats_an_earlier_all_pass(self):
        covered, text = self.status(
            [
                ran("all", time="2026-11-04T10:00:00Z"),
                ran(
                    "portable", passed=False, failed="fmt", time="2026-11-04T10:30:00Z"
                ),
            ]
        )
        self.assertFalse(covered)
        self.assertIn("failed (portable: fmt)", text)
        covered, _ = self.status(
            [
                ran("all", time="2026-11-04T11:00:00Z"),
                ran(
                    "portable", passed=False, failed="fmt", time="2026-11-04T10:30:00Z"
                ),
            ]
        )
        self.assertTrue(covered)

    def test_a_later_all_failure_beats_earlier_lane_passes(self):
        lanes = [
            ran(lane, time="2026-11-04T10:00:00Z")
            for lane in ("rust", "portable", "browser")
        ]
        for failed_at in ("2026-11-04T10:00:00Z", "2026-11-04T10:30:00Z"):
            failure = ran("all", passed=False, failed="fmt", time=failed_at)
            covered, text = self.status([failure, *lanes])
            self.assertFalse(covered, failed_at)
            self.assertIn("failed (all: fmt)", text)
        # Each lane run again since then covers what the failure left open.
        again = [{**lane, "time": "2026-11-04T11:00:00Z"} for lane in lanes]
        self.assertTrue(self.status([failure, *again])[0])
        self.assertFalse(self.status([failure, *lanes[:2], again[2]])[0])

    def test_the_lanes_a_receipt_needs_are_the_lanes_test_sh_accepts(self):
        accepted = re.search(
            r"^    all \| ([a-z |]+)\) ;;", (ROOT / "scripts/test.sh").read_text(), re.M
        )
        self.assertEqual(set(accepted[1].replace("|", " ").split()), closeout.ALL_LANES)

    def test_stop_hook_never_blocks_and_ignores_a_reentrant_stop(self):
        done = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "agent-closeout-check.py")],
            input=json.dumps({"stop_hook_active": True}),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual((done.returncode, done.stdout), (0, ""))


class StopReminderTests(unittest.TestCase):
    def test_an_uncovered_tree_is_reminded_once_and_again_after_an_edit(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        current = ["T1"]
        with mock.patch.multiple(
            closeout,
            git=lambda *args: " M file",
            tree=lambda: current[0],
            receipts=lambda: [],
            receipts_folder=lambda: Path(tmp.name) / "gate-receipts",
        ):

            def stop():
                out = io.StringIO()
                with (
                    mock.patch("sys.stdin", io.StringIO("{}")),
                    mock.patch("sys.stdout", out),
                ):
                    self.assertEqual(closeout.main([]), 0)
                return out.getvalue()

            self.assertIn("systemMessage", stop())
            self.assertEqual(stop(), "")
            current[0] = "T2"
            self.assertIn("systemMessage", stop())


if __name__ == "__main__":
    unittest.main()
