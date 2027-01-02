"""Exercise audits with real base commits and a deterministic cargo boundary."""

import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import support


CARGO = support.stub("audit/cargo-audit.py")

GH = support.stub("audit/gh.py")

# On PATH for the structure step, so it hashes its findings on a host without
# sha256sum, such as macOS, and every host hashes them alike.
SHA256SUM = support.stub("audit/sha256sum.py")

# Stands in for scripts/track-issue.sh when a test runs a step that calls it.
TRACK = support.stub("audit/track-issue.py")

TRACKER = support.ROOT / "scripts/track-issue.sh"
AUDIT_TITLES = ("Dependency security audit", "Avatar asset availability audit")
STRUCTURE_TITLE = "Structure check fails on main"

A = ["RUSTSEC-2026-0385", "ctutils", "0.4.3"]
B = ["RUSTSEC-2026-9999", "other", "1.0.0"]
ISSUE = {
    "number": 42,
    "title": "Dependency security audit",
    "state": "open",
    "user": {"login": "github-actions[bot]"},
}


class AuditTests(unittest.TestCase):
    def test_empty_base_cannot_fall_back_to_a_full_scan(self):
        result = subprocess.run(
            [sys.executable, str(support.ROOT / "scripts/audit.py"), "--base", ""],
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("--base must name", result.stderr)

    def run_tracking(
        self,
        pages,
        *,
        clean=False,
        old="",
        body="",
        fail="",
        comments=(),
        title=AUDIT_TITLES[0],
    ):
        """Run scripts/track-issue.sh against the `gh` stub, as a step does."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / "report.md"
            report.write_text(body)
            support.write_executable(root / "gh", GH)
            result = subprocess.run(
                [str(TRACKER), title, str(report), "true" if clean else "false"],
                env={
                    **os.environ,
                    "PATH": str(root) + os.pathsep + os.environ["PATH"],
                    "GH_CALLS": str(root / "calls"),
                    "ISSUE_PAGES": json.dumps(pages),
                    "COMMENT_PAGES": json.dumps([list(comments)]),
                    "OLD_BODY": old,
                    "FAIL_ACTION": fail,
                    "GH_REPO": "sysprog21/codetrial",
                },
                capture_output=True,
                text=True,
                timeout=60,
            )
            calls = [
                json.loads(line) for line in (root / "calls").read_text().splitlines()
            ]
            self.assertIn("creator=github-actions[bot]", calls[0])
            self.assertIn("state=all", calls[0])
            # With -f, gh sends a POST unless told to GET.
            self.assertIn("GET", calls[0])
            for call in calls:
                if call[0] == "api":
                    self.assertIn("--paginate", call)
                    self.assertIn("--slurp", call)
            for call in calls[1:]:
                # Every write and lookup acts on the tracking issue, 42; a new
                # issue has no number yet, and the next run finds it by title.
                if call[0] == "api":
                    self.assertEqual(
                        call[-1], "repos/sysprog21/codetrial/issues/42/comments"
                    )
                elif call[1] == "create":
                    self.assertEqual(call[call.index("--title") + 1], title)
                else:
                    self.assertEqual(call[2], "42")
                if call[1] == "view":
                    self.assertEqual(call[3:], ["--json", "body", "--jq", ".body"])
                if call[1] in ("create", "edit", "comment"):
                    self.assertEqual(call[call.index("--body-file") + 1], str(report))
            return result, calls

    def run_caller(self, workflow, job, name, inputs, status=0):
        """Run a workflow step that calls scripts/track-issue.sh.

        `inputs` maps each variable the step reads to the expression the
        workflow must set it from and the value it has in this run. The script
        is a stub that exits `status`. Returns the step's result,
        the arguments of each call, with the runner's temporary directory cut
        from the body file's path, and the text of each body file.
        """
        text = (support.ROOT / ".github/workflows" / workflow).read_text()
        step = support.step(support.job(job, text), name)
        # What scripts/track-issue.sh needs from the step besides its arguments.
        self.assertIn("GH_TOKEN: ${{ github.token }}", step)
        self.assertIn("GH_REPO: ${{ github.repository }}", step)
        # And what the step reads itself. A lost FINDINGS reads as clean and
        # would close a live issue.
        for variable, (expression, _) in inputs.items():
            self.assertIn(f"          {variable}: {expression}\n", step)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            temp = root / "temp"
            for path in ("scripts", "bin", "temp"):
                (root / path).mkdir()
            support.write_executable(root / "scripts/track-issue.sh", TRACK)
            support.write_executable(root / "bin/sha256sum", SHA256SUM)
            (temp / "audit.md").write_text("Report\n")
            result = subprocess.run(
                [*support.actions_shell(step), "-c", support.run_block(step)],
                cwd=root,
                env={
                    **os.environ,
                    "PATH": str(root / "bin") + os.pathsep + os.environ["PATH"],
                    "RUNNER_TEMP": str(temp),
                    "TRACK_CALLS": str(root / "calls"),
                    "TRACK_STATUS": str(status),
                    **{name: value for name, (_, value) in inputs.items()},
                },
                capture_output=True,
                text=True,
                timeout=30,
            )
            calls = [
                json.loads(line) for line in (root / "calls").read_text().splitlines()
            ]
        args = [
            [arg.removeprefix(f"{temp}/") for arg in call["args"]] for call in calls
        ]
        return result, args, [call["body"] for call in calls]

    def run_structure_caller(self, lint_status, status=0):
        return self.run_caller(
            "structure.yml",
            "structure",
            "Track the failure in an issue",
            {
                "TESTS": ("${{ steps.tests.outcome }}", "success"),
                "STATUS": ("${{ steps.lints.outputs.status }}", lint_status),
                "RUN_URL": (
                    "${{ github.server_url }}/${{ github.repository }}"
                    "/actions/runs/${{ github.run_id }}",
                    "https://example.org/run",
                ),
            },
            status,
        )

    def test_daily_audits_dispatch_independently(self):
        workflow = (support.ROOT / ".github/workflows/audit.yml").read_text()
        job = support.job("audit", workflow)
        self.assertIn("fail-fast: false", job)
        self.assertRegex(
            job, "- kind: dependency\n +title: Dependency security audit\n"
        )
        self.assertRegex(
            job, "- kind: avatar\n +title: Avatar asset availability audit\n"
        )
        installation = support.step(job, "Install cargo-audit")
        self.assertIn("if: matrix.kind == 'dependency'", installation)
        audit = support.step(job, "Audit main")
        command = support.run_block(audit)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stub = '#!/bin/sh\nprintf "%s\\n" "$0 $*" >> "$AUDIT_CALLS"\nexit "$AUDIT_EXIT"\n'
            for tool in ("node", "python3"):
                support.write_executable(root / tool, stub)
            for kind, tool, script in (
                ("avatar", "node", "scripts/audit-avatar.mjs"),
                ("dependency", "python3", "scripts/audit.py"),
            ):
                for status in (0, 1):
                    with self.subTest(kind=kind, status=status):
                        calls = root / f"calls-{kind}-{status}"
                        result = subprocess.run(
                            [*support.actions_shell(audit), "-c", command],
                            env={
                                **os.environ,
                                "PATH": str(root) + os.pathsep + os.environ["PATH"],
                                "AUDIT_KIND": kind,
                                "AUDIT_CALLS": str(calls),
                                "AUDIT_EXIT": str(status),
                                "RUNNER_TEMP": str(root),
                            },
                            capture_output=True,
                            text=True,
                            timeout=30,
                        )
                        self.assertEqual(result.returncode, status, result.stderr)
                        self.assertEqual(
                            calls.read_text().splitlines(),
                            [f"{root / tool} {script} --report {root / 'audit.md'}"],
                        )

    def test_only_trusted_main_runs_with_issue_write_access(self):
        workflow = (support.ROOT / ".github/workflows/audit.yml").read_text()
        job = support.job("audit", workflow)
        tracking = support.step(job, "Track remediation")
        self.assertIn("steps.audit.outputs.findings != ''", tracking)
        self.assertIn("if: github.ref == 'refs/heads/main'", job)
        self.assertIn(
            "    permissions:\n      contents: read\n      issues: write\n", job
        )
        self.assertIn("\npermissions:\n  contents: read\n\n", workflow)
        triggers = support.section(
            workflow, "\non:\n", "\npermissions:", "audit triggers"
        )
        self.assertNotIn("pull_request", triggers)

    @unittest.skipUnless(shutil.which("jq"), "jq is not installed")
    def test_tracking_filters_real_json_including_other_authors_prs_and_pages(self):
        bot = {key: value for key, value in ISSUE.items() if key != "number"}
        decoys = [
            {**bot, "number": 1, "user": {"login": "outsider"}},
            {**bot, "number": 2, "pull_request": {}},
            {**bot, "number": 3, "title": "Other issue"},
        ]
        for pages, expected in (
            ([[]], None),
            ([decoys], None),
            ([decoys, [{**bot, "number": 42}, {**bot, "number": 43}]], "42"),
        ):
            with self.subTest(pages=pages):
                result, calls = self.run_tracking(pages, clean=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    [call[:3] for call in calls[1:]],
                    [["issue", "edit", expected], ["issue", "close", expected]]
                    if expected
                    else [],
                )

    def tracking_cases(self, title, now):
        """The situations the script handles, with the calls expected.

        Each case is (pages, failing, old body, failed call, comments, calls).
        `now` is the fingerprint line of the body a failing run passes; the old
        body and comments carry it or another one.
        """
        issue = {**ISSUE, "title": title}
        closed = {**issue, "state": "closed", "closed_at": "2026-01-03T00:00:00Z"}
        # Another caller's issue, which the script may not touch.
        foreign = {
            **ISSUE,
            "number": 7,
            "title": next(t for t in (*AUDIT_TITLES, STRUCTURE_TITLE) if t != title),
        }
        other = "Findings fingerprint: `other`\n"
        bot = {"login": "github-actions[bot]"}
        before = "2026-01-02T00:00:00Z"
        after = "2026-01-04T00:00:00Z"
        posted = [{"user": bot, "created_at": before, "body": "Report\n" + now}]
        reposted = [{**posted[0], "created_at": after}]
        stale = [
            {"user": bot, "created_at": before, "body": "Report\n" + now},
            {"user": bot, "created_at": before, "body": "Report\n" + other},
            {"user": {"login": "outsider"}, "created_at": after, "body": now},
        ]
        notify = ["view", "comments", "comment", "edit"]
        return (
            ([[]], True, "", "", (), ["create"]),
            ([[foreign]], True, "", "", (), ["create"]),
            # The same findings in a reworded report only refresh it.
            ([[issue]], True, "Earlier report\n" + now, "", (), ["view", "edit"]),
            ([[issue]], True, other, "", (), notify),
            ([[issue]], True, "Legacy report", "", (), notify),
            ([[issue]], True, other, "", stale, notify),
            # A comment whose follow-up edit failed is not posted twice.
            ([[issue]], True, other, "", posted, ["view", "comments", "edit"]),
            # Recurring findings reopen the issue its subscribers follow.
            ([[closed]], True, now, "", (), ["view", "edit", "reopen"]),
            # Findings that return after a clean close notify again, even when
            # they match the comment from before the close.
            ([[closed]], True, "Clean report", "", posted, notify + ["reopen"]),
            # A comment posted after the close, whose edit then failed, is not
            # posted again.
            (
                [[closed]],
                True,
                "Clean report",
                "",
                reposted,
                ["view", "comments", "edit", "reopen"],
            ),
            ([[issue]], False, other, "", (), ["edit", "close"]),
            ([[closed]], False, other, "", (), []),
            ([[]], False, "", "", (), []),
            ([[foreign]], False, "", "", (), []),
            # A failed query stops the script before it acts: it neither creates
            # a duplicate nor leaves an open issue it could not find, and a
            # failed fingerprint or comment lookup does not notify again.
            ([[issue]], True, other, "api", (), []),
            ([[issue]], False, other, "api", (), []),
            ([[issue]], True, other, "view", (), notify[:1]),
            ([[issue]], True, other, "comments", (), notify[:2]),
            ([[issue]], True, other, "comment", (), notify[:3]),
            ([[issue]], True, other, "edit", (), notify),
            ([[]], True, "", "create", (), ["create"]),
            ([[issue]], False, other, "edit", (), ["edit"]),
            ([[issue]], False, other, "close", (), ["edit", "close"]),
            ([[closed]], True, now, "edit", (), ["view", "edit"]),
            ([[closed]], True, now, "reopen", (), ["view", "edit", "reopen"]),
        )

    @unittest.skipUnless(shutil.which("jq"), "jq is not installed")
    def test_tracking_notifies_only_when_findings_change_and_preserves_retry(self):
        # The bodies the structure step writes; the audit's come from its report.
        failed = self.run_structure_caller("2")[2][0]
        passed = self.run_structure_caller("0")[2][0]
        now = re.search(r"^Findings fingerprint: [0-9a-f]{16}\n", failed, re.M)[0]
        self.assertNotRegex(passed, "Findings fingerprint")
        audit = "Findings fingerprint: `new`\n"
        callers = [
            (title, audit, "Report\n" + audit, "Clean report\n")
            for title in AUDIT_TITLES
        ]
        for title, line, report, clean in [
            *callers,
            (STRUCTURE_TITLE, now, failed, passed),
        ]:
            for pages, failing, old, fail, comments, actions in self.tracking_cases(
                title, line
            ):
                with self.subTest(
                    title=title, pages=pages, failing=failing, old=old, fail=fail
                ):
                    result, calls = self.run_tracking(
                        pages,
                        clean=not failing,
                        old=old,
                        body=report if failing else clean,
                        fail=fail,
                        comments=comments,
                        title=title,
                    )
                    self.assertEqual(result.returncode, int(bool(fail)), result.stderr)
                    names = [
                        "comments" if call[0] == "api" else call[1]
                        for call in calls[1:]
                    ]
                    self.assertEqual(names, actions)

    def test_the_audit_step_tracks_its_own_title_and_report(self):
        for title in AUDIT_TITLES:
            for findings, clean in (("true", "false"), ("false", "true")):
                for status in (0, 1):
                    with self.subTest(title=title, findings=findings, status=status):
                        result, args, _ = self.run_caller(
                            "audit.yml",
                            "audit",
                            "Track remediation",
                            {
                                "AUDIT_TITLE": ("${{ matrix.title }}", title),
                                "FINDINGS": (
                                    "${{ steps.audit.outputs.findings }}",
                                    findings,
                                ),
                            },
                            status,
                        )
                        self.assertEqual(args, [[title, "audit.md", clean]])
                        self.assertEqual(result.returncode, status, result.stderr)

    def test_the_structure_step_tracks_its_own_title_and_body(self):
        for lint_status, clean, said in (
            ("2", "false", "The daily structure check failed on main: "),
            ("0", "true", "The daily structure check passes on main again."),
        ):
            for status in (0, 1):
                with self.subTest(lint_status=lint_status, status=status):
                    result, args, bodies = self.run_structure_caller(
                        lint_status, status
                    )
                    self.assertEqual(args, [[STRUCTURE_TITLE, "issue.md", clean]])
                    self.assertTrue(bodies[0].startswith(said), bodies[0])
                    self.assertEqual(result.returncode, status, result.stderr)

    def test_track_issue_refuses_arguments_it_does_not_know(self):
        for args in (
            (),
            ("Title", "body.md"),
            ("Title", "body.md", "yes"),
            ("Title", "body.md", ""),
            ("Title", "body.md", "true", "extra"),
        ):
            with self.subTest(args=args):
                result = subprocess.run(
                    [str(TRACKER), *args],
                    env={"PATH": os.environ["PATH"]},
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(
                    "usage: track-issue.sh TITLE BODY_FILE CLEAN", result.stderr
                )

    def test_gh_stub_refuses_a_call_it_does_not_model(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            support.write_executable(root / "gh", GH)
            result = subprocess.run(
                [str(root / "gh"), "issue", "list"],
                env={**os.environ, "GH_CALLS": str(root / "calls"), "FAIL_ACTION": ""},
                capture_output=True,
                text=True,
                timeout=30,
            )
        self.assertEqual(result.returncode, 3)
        self.assertIn("unexpected call", result.stderr)

    def test_no_workflow_sets_a_default_shell(self):
        # actions_shell reads only the step, so a job or workflow `defaults:`
        # could run a step under a shell the tests never use. Whoever adds
        # the first one decides whether actions_shell must read it.
        for workflow in sorted((support.ROOT / ".github/workflows").glob("*.yml")):
            with self.subTest(workflow=workflow.name):
                self.assertNotRegex(
                    workflow.read_text(), r"""(?m)^\s*["']?defaults["']?\s*:"""
                )

    def test_actions_shell_reads_only_the_steps_own_shell_key(self):
        script = "        run: |\n          echo one\n          shell: sh\n"
        errexit = "bash -e".split()
        pipefail = "bash --noprofile --norc -eo pipefail".split()
        for step, expected in (
            (script, errexit),
            ("        shell: bash\n" + script, pipefail),
            ("        shell:  bash  # pipefail\n" + script, pipefail),
            (script + "        shell: bash\n", pipefail),
            ("        shell: bash -e {0}\n" + script, KeyError),
            ("        shell: sh\n" + script, "sh -e".split()),
            ("        shell: bash#custom\n" + script, KeyError),
            ("      - shell: bash\n" + script, pipefail),
            ("        # shell: bash\n" + script, errexit),
            ("        shell:\n" + script, KeyError),
            ("        shell: 'bash' # c\n" + script, pipefail),
            (
                "        env:\n          run: x\n        shell: bash\n" + script,
                pipefail,
            ),
        ):
            with self.subTest(step=step):
                if expected is KeyError:
                    with self.assertRaises(KeyError):
                        support.actions_shell(step)
                else:
                    self.assertEqual(support.actions_shell(step), expected)

    def test_action_step_keeps_the_first_key_and_skips_other_steps(self):
        # Without its first key, a `- shell: bash` step reads as bash -e.
        for action, first in (
            ("install-mutants", "    - shell: bash\n"),
            ("apt-install", "    - id: install\n"),
        ):
            with self.subTest(action=action):
                self.assertTrue(support.action_step(action).startswith(first))

    def test_no_test_writes_a_steps_shell_options_by_hand(self):
        # Options that differ from the ones Actions uses let a step that fails
        # there pass here, so a step's test takes them from actions_shell.
        # Only the snippet from a skill document, which no workflow runs,
        # names its own.
        found = [
            (path.name, ast.unparse(node))
            for path in sorted((support.ROOT / "tests").glob("*.py"))
            if path.name != "support.py"
            for node in ast.walk(ast.parse(path.read_text()))
            if isinstance(node, ast.List)
            and re.match(r"\['(ba)?sh', '-(?!c')", ast.unparse(node))
        ]
        self.assertEqual(
            found,
            [
                (
                    "test_skill_scripts.py",
                    "['bash', '-e', '-u', '-o', 'pipefail', '-c', snippet]",
                )
            ],
        )

    def run_audit(
        self,
        base,
        head,
        *,
        full=False,
        invalid_base=False,
        desktop_base=None,
        desktop_head=None,
    ):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").mkdir()
            script = root / "scripts/audit.py"
            script.write_bytes((support.ROOT / "scripts/audit.py").read_bytes())
            support.write_executable(root / "cargo-audit", CARGO)

            def git(*args):
                return subprocess.check_output(["git", "-C", str(root), *args])

            git("init", "--quiet")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.org")
            git("config", "core.hooksPath", "/dev/null")
            lockfile = root / "Cargo.lock"
            lockfile.write_text(json.dumps(base))
            git("add", "Cargo.lock")
            desktop = root / "desktop/Cargo.lock"
            if desktop_base is not None:
                desktop.parent.mkdir()
                desktop.write_text(json.dumps(desktop_base))
                git("add", "desktop/Cargo.lock")
            git("commit", "--quiet", "-m", "base")
            sha = git("rev-parse", "HEAD").decode().strip()
            lockfile.write_text(json.dumps(head))
            if desktop_head is not None:
                desktop.parent.mkdir(exist_ok=True)
                desktop.write_text(json.dumps(desktop_head))
            command = [sys.executable, str(script), "--report", str(root / "report.md")]
            if not full:
                command += ["--base", "missing" if invalid_base else sha]
            env = {
                **os.environ,
                "PATH": str(root) + os.pathsep + os.environ["PATH"],
                "AUDIT_CALLS": str(root / "calls"),
                "GITHUB_OUTPUT": str(root / "outputs"),
                "GITHUB_STEP_SUMMARY": str(root / "summary"),
            }
            result = subprocess.run(
                command, env=env, capture_output=True, text=True, timeout=30
            )
            report = (root / "report.md").read_text()
            summary = (root / "summary").read_text()
            if len(summary) <= 60000:
                self.assertEqual(report, summary)
            else:
                self.assertTrue(report.startswith(summary[:60000]))
                self.assertIn("Report truncated", report)
            outputs = (
                (root / "outputs").read_text() if (root / "outputs").exists() else ""
            )
            calls = (
                [json.loads(line) for line in (root / "calls").read_text().splitlines()]
                if (root / "calls").exists()
                else []
            )
            return result, report, outputs, calls

    def assert_fetches_then_one_snapshot(self, calls, *, fetches, scans):
        """Every fetch comes before any scan whose findings count."""
        self.assertEqual(
            ["--no-fetch" in call for call in calls],
            [False] * fetches + [True] * scans,
        )
        databases = {call[call.index("--db") + 1] for call in calls}
        self.assertEqual(len(databases), 1)

    def test_unchanged_lockfile_reports_inherited_findings_with_one_scan(self):
        result, report, outputs, calls = self.run_audit(
            {"findings": [A]}, {"findings": [A]}
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("ctutils 0.4.3` (inherited)", report)
        self.assertIn("blocking: 0", report)
        self.assertNotIn("::error::", result.stderr)
        self.assertEqual(outputs, "findings=true\n")
        self.assert_fetches_then_one_snapshot(calls, fetches=1, scans=1)

    def test_changed_lockfile_uses_one_snapshot_and_allows_inherited_findings(self):
        result, report, _, calls = self.run_audit(
            {"findings": [A]}, {"findings": [A], "change": True}
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("(inherited)", report)
        self.assert_fetches_then_one_snapshot(calls, fetches=1, scans=2)

    def test_equal_counts_do_not_hide_replacement_or_version_changes(self):
        for finding in (B, [*A[:2], "0.4.2"]):
            with self.subTest(finding=finding):
                result, report, _, _ = self.run_audit(
                    {"findings": [A]}, {"findings": [finding]}
                )
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("blocking: 1", report)

    def test_fixed_current_base_blocks_a_vulnerability_from_an_old_branch(self):
        result, report, _, _ = self.run_audit({"findings": []}, {"findings": [A]})
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("(blocking)", report)
        self.assertIn("::error::RUSTSEC-2026-0385 ctutils 0.4.3", result.stderr)

    def test_annotations_escape_workflow_command_control_characters(self):
        finding = [A[0], "crate%\r\n::warning::injected", "1.0.0"]
        result, _, _, _ = self.run_audit(
            {"findings": []}, {"findings": [finding]}, full=True
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn(
            "::error::RUSTSEC-2026-0385 crate%25%0D%0A::warning::injected 1.0.0",
            result.stderr,
        )
        self.assertNotIn("\n::warning::", result.stderr)

    def test_fingerprint_tracks_findings_not_order_or_database_and_warning_changes(
        self,
    ):
        fingerprints = []
        for findings, warnings in (
            ([A, B], {}),
            ([B, A], {"unmaintained": ["example"]}),
            ([A], {}),
        ):
            result, report, _, _ = self.run_audit(
                {"findings": []},
                {"findings": findings, "warnings": warnings},
                full=True,
            )
            self.assertEqual(result.returncode, 1, result.stderr)
            match = re.search(r"^Findings fingerprint: `([0-9a-f]{64})`$", report, re.M)
            self.assertIsNotNone(match)
            fingerprints.append(match[1])
        self.assertEqual(fingerprints[0], fingerprints[1])
        self.assertNotEqual(fingerprints[0], fingerprints[2])

    def test_full_scan_blocks_findings_but_accepts_a_patch(self):
        for findings, status in (([A], 1), ([], 0)):
            with self.subTest(findings=findings):
                result, _, outputs, calls = self.run_audit(
                    {"findings": []}, {"findings": findings}, full=True
                )
                self.assertEqual(result.returncode, status, result.stderr)
                self.assertEqual(outputs, f"findings={str(bool(findings)).lower()}\n")
                self.assert_fetches_then_one_snapshot(calls, fetches=1, scans=1)

    def test_incomplete_scans_never_claim_a_clean_result(self):
        # Every malformed report fails the same schema check, so one per mode
        # suffices beyond the diff mode that tries them all.
        cases = [
            {"raw": "not JSON"},
            {"raw": "{}"},
            {
                "raw": json.dumps(
                    {"vulnerabilities": {"found": False, "count": 0, "list": {}}}
                ),
                "exit": 0,
            },
            {"findings": [], "warnings": []},
            {"findings": [], "exit": 2},
            {"findings": [A], "exit": 0},
        ]
        runs = [(broken, "diff") for broken in cases]
        runs += [(cases[0], "full"), (cases[-1], "informational")]
        for broken, mode in runs:
            with self.subTest(broken=broken, mode=mode):
                result, report, outputs, _ = self.run_audit(
                    broken if mode == "informational" else {"findings": []},
                    broken,
                    full=mode == "full",
                )
                self.assertEqual(result.returncode, 0 if mode == "informational" else 2)
                self.assertIn("Scan incomplete", report)
                self.assertEqual(outputs, "")

    def test_base_scan_errors_and_missing_bases_block(self):
        for base, invalid in (({"raw": "broken"}, False), ({"findings": []}, True)):
            with self.subTest(base=base, invalid=invalid):
                result, report, outputs, _ = self.run_audit(
                    base, {"findings": []}, invalid_base=invalid
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("Scan incomplete", report)
                self.assertEqual(outputs, "")

    def test_the_desktop_lockfile_blocks_what_it_adds_on_one_snapshot(self):
        result, report, _, calls = self.run_audit(
            {"findings": []},
            {"findings": []},
            desktop_base={"findings": [A]},
            desktop_head={"findings": [A, B]},
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("ctutils 0.4.3` (inherited)", report)
        self.assertIn("other 1.0.0` (blocking)", report)
        # Both heads fetch, or the desktop's crates are missing from the index
        # and never checked for a yank. Then the root once, unchanged, and the
        # desktop head and its base.
        self.assert_fetches_then_one_snapshot(calls, fetches=2, scans=3)

    def test_a_desktop_lockfile_the_merge_adds_inherits_nothing(self):
        result, report, _, _ = self.run_audit(
            {"findings": []}, {"findings": []}, desktop_head={"findings": [A]}
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("ctutils 0.4.3` (blocking)", report)

    def test_the_root_having_a_finding_does_not_excuse_a_new_lockfile(self):
        result, report, _, _ = self.run_audit(
            {"findings": [A]},
            {"findings": [A]},
            desktop_head={"findings": [A]},
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("ctutils 0.4.3` (blocking)", report)

    def test_an_unchanged_desktop_lockfile_is_informational(self):
        result, report, _, calls = self.run_audit(
            {"findings": []},
            {"findings": []},
            desktop_base={"findings": [A]},
            desktop_head={"findings": [A]},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("(inherited)", report)
        self.assert_fetches_then_one_snapshot(calls, fetches=2, scans=2)

    def test_warnings_remain_visible_without_blocking(self):
        result, report, _, _ = self.run_audit(
            {"findings": []},
            {"findings": [], "warnings": {"unmaintained": ["example"]}},
            full=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("unmaintained", report)

    def test_large_issue_reports_are_bounded_without_losing_the_full_summary(self):
        findings = [
            ["RUSTSEC-2026-9999", f"crate-{index}-" + "x" * 200, "1.0.0"]
            for index in range(300)
        ]
        result, report, outputs, _ = self.run_audit(
            {"findings": []}, {"findings": findings}, full=True
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertLess(len(report), 65536)
        self.assertIn("Report truncated", report)
        self.assertEqual(outputs, "findings=true\n")


if __name__ == "__main__":
    unittest.main()
