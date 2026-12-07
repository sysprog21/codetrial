"""Exercise the reviewer output validator through its command line."""

import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / ".claude/skills/codetrial-review/findings-check.py"
FIXTURE = ROOT / "tests/fixtures/review-findings/scope.json"

SPEC = importlib.util.spec_from_file_location(
    "support", Path(__file__).with_name("support.py")
)
support = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(support)


class FindingsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bundle = Path(temp.name)
        (self.bundle / "manifest.json").write_text(
            json.dumps(
                {
                    "pr": 1,
                    "not_at_head": ["gone"],
                    "files": [{"path": "gone", "status": "removed"}],
                }
            )
        )
        head = self.bundle / "head"
        head.mkdir()
        (head / "a.py").write_text("def sum():\n    return 0\n")
        self.data = json.loads(FIXTURE.read_text())
        self.finding = self.data["findings"][0]

    def check(self, diagnostics, items, *, error=False):
        path = self.bundle / "scope.json"
        path.write_text(json.dumps(self.data))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, int(error), proc.stderr)
        self.assertEqual(proc.stdout.splitlines(), diagnostics)
        self.assertEqual(
            json.loads((self.bundle / "candidates.json").read_text()), {"items": items}
        )

    def expected(self, **changes):
        item = dict(
            self.finding,
            side="RIGHT",
            preexisting=False,
            id="C1",
            kind="finding",
            source="scope.json#1",
            status="valid",
            reason="",
        )
        item.update(changes)
        return item

    def test_unreadable_lens_is_in_coverage(self):
        self.data = []
        self.check(
            ["scope.json#0: file: type: expected an object"],
            [
                dict(
                    id="Q1",
                    kind="question",
                    source="scope.json#0",
                    lens="scope",
                    status="dropped",
                    reason="file: expected an object",
                )
            ],
            error=True,
        )

    def test_valid(self):
        self.check([], [self.expected()])

    def test_normalized_metadata_has_its_declared_source(self):
        self.finding.update(reason={"unexpected": "field"}, lens="trust")
        dismissal = dict(
            path="a.py",
            line=2,
            side="RIGHT",
            claim="suspicion",
            reason="caller checks",
            evidence=[dict(path="a.py", line=2, quote="return 0")],
        )
        question = dict(text="Can this path run?", settle="Trace the caller.")
        self.data.update(
            dismissed=[dict(dismissal, lens=False)],
            questions=[dict(question, lens=[], reason=3)],
        )
        self.check(
            [],
            [
                self.expected(),
                dict(
                    dismissal,
                    id="D1",
                    kind="dismissal",
                    lens="scope",
                    status="valid",
                    source="scope.json#2",
                ),
                dict(
                    question,
                    id="Q1",
                    kind="question",
                    lens="scope",
                    status="valid",
                    reason="",
                    source="scope.json#3",
                ),
            ],
        )

    def test_absent_quote(self):
        self.finding["quote"] = "return 9"
        message = "anchor absent near line 2"
        self.check(
            ["scope.json#1: quote: absent: " + message],
            [
                self.expected(
                    kind="question",
                    id="Q1",
                    status="converted",
                    text="wrong result",
                    settle="Locate the quoted code on the stated side.",
                    reason="quote: " + message,
                )
            ],
            error=True,
        )

    def test_moved_two(self):
        self.finding["evidence"][0]["line"] = 4
        self.check(
            ["scope.json#1: evidence[0].line: moved: quote at line 2"],
            [
                self.expected(
                    evidence=[{"path": "a.py", "line": 2, "quote": "return 0"}]
                )
            ],
        )

    def test_moved_five(self):
        self.finding["evidence"][0]["line"] = 7
        message = "anchor absent near line 7"
        self.check(
            ["scope.json#1: evidence[0].quote: absent: " + message],
            [
                self.expected(
                    kind="question",
                    id="Q1",
                    status="converted",
                    text="wrong result",
                    settle="Resolve the reported finding errors.",
                    reason="evidence[0].quote: " + message,
                )
            ],
            error=True,
        )

    def test_unavailable(self):
        self.finding["path"] = "missing"
        self.check(
            ["scope.json#1: path: unavailable: source unavailable"], [self.expected()]
        )

    def test_missing_bundle_copy_does_not_establish_deletion(self):
        self.finding["path"] = "missing"
        manifest = {
            "pr": 1,
            "not_at_head": ["missing"],
            "files": [{"path": "missing", "status": "modified"}],
        }
        (self.bundle / "manifest.json").write_text(json.dumps(manifest))
        self.check(
            ["scope.json#1: path: unavailable: source unavailable"], [self.expected()]
        )
        del manifest["files"]
        (self.bundle / "manifest.json").write_text(json.dumps(manifest))
        self.check(
            ["scope.json#1: path: absent: legacy bundle lists path as missing at head"],
            [
                self.expected(
                    kind="question",
                    id="Q1",
                    status="converted",
                    text="wrong result",
                    settle="Locate the quoted code on the stated side.",
                    reason="path: legacy bundle lists path as missing at head",
                )
            ],
            error=True,
        )

    def test_deleted(self):
        self.finding["path"] = "gone"
        self.check(
            ["scope.json#1: path: absent: deleted at head"],
            [
                self.expected(
                    kind="question",
                    id="Q1",
                    status="converted",
                    text="wrong result",
                    settle="Locate the quoted code on the stated side.",
                    reason="path: deleted at head",
                )
            ],
            error=True,
        )

    def test_unsupported_level_and_path(self):
        self.finding.update(level="bad", path="../a")
        self.check(
            [
                "scope.json#1: level: enum: expected P0 through P3",
                "scope.json#1: path: path: expected a repository-relative path",
            ],
            [
                self.expected(
                    kind="question",
                    id="Q1",
                    status="converted",
                    text="wrong result",
                    settle="Locate the quoted code on the stated side.",
                    reason="level: expected P0 through P3; path: expected a repository-relative path",
                )
            ],
            error=True,
        )

    def test_question_path_refuses_what_an_anchor_refuses(self):
        question = dict(text="Can this run?", settle="Trace it.", path="a\0b")
        self.data.update(findings=[], questions=[question])
        self.check(
            ["scope.json#1: path: path: expected a repository-relative path"],
            [
                dict(
                    question,
                    id="Q1",
                    kind="question",
                    lens="scope",
                    status="dropped",
                    reason="path: expected a repository-relative path",
                    source="scope.json#1",
                )
            ],
            error=True,
        )

    def test_dismissal_without_evidence(self):
        item = dict(
            path="a.py",
            line=2,
            side="RIGHT",
            claim="bad",
            reason="caller checks",
            evidence=[],
        )
        self.data.update(findings=[], dismissed=[item])
        self.check(
            ["scope.json#1: evidence: missing: expected evidence entries"],
            [
                dict(
                    item,
                    reason="caller checks; evidence: expected evidence entries",
                    status="proof-missing",
                    id="D1",
                    kind="dismissal",
                    source="scope.json#1",
                    lens="scope",
                )
            ],
            error=True,
        )

    def test_line_number_alone_does_not_prove_a_dismissal(self):
        item = dict(
            path="a.py",
            line=2,
            claim="wrong result",
            reason="caller checks",
            evidence=["a.py:2"],
        )
        self.data.update(findings=[], dismissed=[item])
        detail = "quote the code that disproves the claim"
        self.check(
            ["scope.json#1: evidence: missing: " + detail],
            [
                dict(
                    item,
                    evidence=[dict(path="a.py", line=2, quote="")],
                    side="RIGHT",
                    id="D1",
                    kind="dismissal",
                    lens="scope",
                    source="scope.json#1",
                    status="proof-missing",
                    reason="caller checks; evidence: " + detail,
                )
            ],
            error=True,
        )

    def test_cap(self):
        self.data["findings"] *= 9
        items = [
            self.expected(id="C" + str(i), source="scope.json#" + str(i))
            for i in range(1, 10)
        ]
        items[-1].update(
            kind="question",
            id="Q1",
            status="converted",
            text="wrong result",
            settle="Resolve the reported finding errors.",
            reason="findings: limit is 8",
        )
        self.check(["scope.json#9: findings: cap: limit is 8"], items, error=True)

    def test_stable_per_kind_across_two_files(self):
        files = []
        for lens in ("trust", "scope"):
            path = self.bundle / (lens + ".json")
            path.write_text(json.dumps(self.data))
            files.append(str(path))
        for order in (files, files[::-1]):
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), str(self.bundle), *order],
                capture_output=True,
            )
            self.assertEqual((proc.returncode, proc.stdout), (0, b""), proc.stderr)
            self.assertEqual(
                json.loads((self.bundle / "candidates.json").read_text()),
                {
                    "items": [
                        self.expected(),
                        self.expected(id="C2", source="trust.json#1"),
                    ]
                },
            )

    def test_left_removed_line_without_base(self):
        for path, git_path in (("gone", "a/gone"), ("caf\u00e9", r'"a/caf\303\251"')):
            with self.subTest(path=path):
                self.finding.update(
                    side="LEFT",
                    path=path,
                    quote="old()",
                    line=19,
                    evidence=[path + ":19"],
                )
                (self.bundle / "pr.diff").write_text(
                    "diff --git {} {}\n--- {}\n+++ /dev/null\n@@ -19 +0,0 @@\n-old()\n".format(
                        git_path, git_path.replace("a/", "b/"), git_path
                    )
                )
                self.check(
                    [],
                    [
                        self.expected(
                            side="LEFT", evidence=[dict(path=path, line=19, quote="")]
                        )
                    ],
                )

    def test_partial_left_diff_keeps_unseen_lines_unavailable(self):
        self.finding.update(
            side="LEFT", path="no-head.py", line=10, quote="unseen()", evidence=[]
        )
        (self.bundle / "pr.diff").write_text(
            "diff --git a/no-head.py b/no-head.py\n--- a/no-head.py\n+++ b/no-head.py\n@@ -1 +1 @@\n-old()\n+new()\n"
        )
        self.finding["evidence"] = ["no-head.py:1"]
        # The cited line can be visible while its three-line search window
        # extends beyond the old-side hunk.
        for line in (1, 10):
            self.finding["line"] = line
            self.check(
                ["scope.json#1: path: unavailable: source unavailable"],
                [
                    self.expected(
                        side="LEFT",
                        evidence=[dict(path="no-head.py", line=1, quote="")],
                    )
                ],
            )

    def test_partial_left_diff_with_proven_end_of_file(self):
        self.finding.update(
            side="LEFT", path="src", line=2, quote="missing", evidence=["src:1"]
        )
        for metadata, change in (
            (
                "deleted file mode 100644\n",
                "+++ /dev/null\n@@ -1,2 +0,0 @@\n-first\n-last\n",
            ),
            ("", "+++ b/src\n@@ -1,2 +1,2 @@\n first\x0c\rdata\n-last\n+new\n"),
        ):
            if not metadata:
                (self.bundle / "head/src").write_bytes(b"first\x0c\rdata\nnew\n")
            (self.bundle / "pr.diff").write_text(
                "diff --git a/src b/src\n" + metadata + "--- a/src\n" + change
            )
            self.check(
                ["scope.json#1: quote: absent: anchor absent near line 2"],
                [
                    self.expected(
                        kind="question",
                        id="Q1",
                        side="LEFT",
                        status="converted",
                        text="wrong result",
                        settle="Locate the quoted code on the stated side.",
                        reason="quote: anchor absent near line 2",
                        evidence=[dict(path="src", line=1, quote="")],
                    )
                ],
                error=True,
            )

    def test_right_local_worktree_and_pr_object(self):
        checkout = self.bundle / "checkout"
        checkout.mkdir()

        def git(*args):
            return support.git(checkout, *args)

        git("init", "-q")
        (checkout / "src").write_text("original\n")
        git("add", "src")
        git(
            "commit",
            "-qm",
            "base",
        )
        head = git("rev-parse", "HEAD")
        (checkout / "src").write_text("new head\n")
        git(
            "commit",
            "-qam",
            "advance checkout",
        )
        (checkout / "src").write_text("worktree\n")
        for pr, side, against, quote in (
            (1, "RIGHT", "", "original"),
            (1, "LEFT", "", "original"),
            (1, "LEFT", "missing-pr-head", "original"),
            (None, "RIGHT", "HEAD", "worktree"),
            (None, "LEFT", "HEAD", "original"),
            (None, "LEFT", "HEAD...HEAD", "original"),
        ):
            self.finding.update(
                path="src", side=side, line=1, quote=quote, evidence=["src:1"]
            )
            (self.bundle / "manifest.json").write_text(
                json.dumps(
                    dict(
                        pr=pr,
                        head="f" * 40 if against == "missing-pr-head" else head,
                        base=git("rev-parse", "HEAD"),
                        against=against,
                        not_at_head=["src"] if pr else [],
                    )
                )
            )
            if against == "missing-pr-head":
                (self.bundle / "pr.diff").write_text(
                    "diff --git a/src b/src\n--- a/src\n+++ b/src\n@@ -1 +1,2 @@\n original\n+added\n"
                )
            path = self.bundle / "scope.json"
            path.write_text(json.dumps(self.data))
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
                cwd=checkout,
                capture_output=True,
            )
            self.assertEqual((proc.returncode, proc.stdout), (0, b""), proc.stderr)
            self.assertEqual(
                json.loads((self.bundle / "candidates.json").read_text()),
                {
                    "items": [
                        self.expected(
                            side=side, evidence=[dict(path="src", line=1, quote="")]
                        )
                    ]
                },
            )

    def triage(self, groups, errors):
        (self.bundle / "triage.json").write_text(json.dumps({"groups": groups}))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--triage", str(self.bundle)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, int(bool(errors)), proc.stderr)
        self.assertEqual(proc.stdout.splitlines(), errors)

    def test_conflicting_leads_stay_open(self):
        dismissal = dict(
            path="a.py",
            line=2,
            side="RIGHT",
            claim="wrong result",
            reason="input is zero",
            evidence=["a.py:2"],
        )
        (self.bundle / "failure.json").write_text(
            json.dumps(dict(findings=[], dismissed=[dismissal], questions=[]))
        )
        (self.bundle / "scope.json").write_text(json.dumps(self.data))
        proc = subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                str(self.bundle),
                str(self.bundle / "scope.json"),
                str(self.bundle / "failure.json"),
            ],
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 1, proc.stderr)
        candidates = json.loads((self.bundle / "candidates.json").read_text())["items"]
        self.assertEqual(
            [(c["id"], c["status"]) for c in candidates],
            [("D1", "proof-missing"), ("C1", "valid")],
        )
        group = dict(
            group="G1",
            title="result for positive input",
            source_ids=["C1", "D1"],
            bucket="dismissal",
        )
        self.triage(
            [group],
            [
                "G1: C1 cannot enter dismissal",
                "G1: D1 needs an open group",
                "C1 and D1 compete and must stay open",
            ],
        )
        group.update(
            bucket="open",
            signal_reason="mixed_signals",
            estimated_level="P2",
            question="Can input be positive?",
            **{"for": "sum loses input", "against": "caller may pass zero"},
        )
        self.triage([group], [])
        del group["estimated_level"]
        self.triage([group], ["G1: expected estimated_level P0 through P3"])

    def test_competing_quotes_allow_distinct_open_questions(self):
        finding = self.expected()
        dismissal = dict(
            id="D1",
            kind="dismissal",
            status="valid",
            path="other.py",
            side="RIGHT",
            line=12,
            evidence=[dict(quote="return    0")],
        )
        (self.bundle / "candidates.json").write_text(
            json.dumps(dict(items=[finding, dismissal]))
        )
        question = dict(
            title="Check this caller",
            bucket="open",
            estimated_level="P2",
            signal_reason="mixed_signals",
            question="Which caller?",
            **{"for": "positive input", "against": "caller guards input"},
        )
        groups = [
            dict(question, group="G1", source_ids=["C1"]),
            dict(question, group="G2", source_ids=["D1"]),
        ]
        self.triage(groups, [])
        groups[0]["bucket"] = "finding"
        self.triage(groups, ["C1 and D1 compete and must stay open"])

    def test_triage_accounts_for_each_id(self):
        self.data["findings"] *= 2
        self.data["dismissed"] = [
            dict(
                path="a.py",
                line=2,
                claim="suspected",
                reason="guarded",
                evidence=[dict(path="a.py", line=2, quote="return 0")],
            )
        ]
        path = self.bundle / "scope.json"
        path.write_text(json.dumps(self.data))
        subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)], check=True
        )
        self.triage(
            [
                dict(
                    group="G1",
                    title="result",
                    source_ids=["C2", "D1", "D1", "Q9"],
                    bucket="dismissal",
                )
            ],
            [
                "G1: C2 cannot enter dismissal",
                "G1: duplicate D1",
                "G1: foreign ID Q9",
                "missing C1",
                "C1 and D1 compete and must stay open",
                "C2 and D1 compete and must stay open",
            ],
        )

    def test_confirmed_verdict_requires_level_reason(self):
        (self.bundle / "triage.json").write_text(
            json.dumps({"groups": [{"group": "G1", "bucket": "finding"}]})
        )
        entry = dict(
            group="G1",
            verdict="confirmed",
            evidence=[dict(path="a.py", line=2, quote="return 0")],
            level="P2",
            revised=None,
        )
        self.plan([{"group": "G1", "bucket": "finding"}])
        path = self.bundle / "verify-0.json"
        entry["level_reason"] = "Every positive input silently loses its value, P2."

        def check_entries(entries, errors):
            path.write_text(json.dumps({"verdicts": entries, "plan": self.plan_id()}))
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
                text=True,
                capture_output=True,
            )
            self.assertEqual(result.returncode, int(bool(errors)), result.stderr)
            self.assertEqual(result.stdout.splitlines(), errors)

        check_entries([dict(entry, revised=dict(self.finding, rule=None))], [])
        for verdict in ("refuted", "unproven"):
            check_entries(
                [dict(entry, verdict=verdict)],
                [
                    "verify-0.json#1: level: type: expected null",
                    "verify-0.json#1: level_reason: type: expected null",
                ],
            )
        check_entries(
            [dict(entry, revised=dict(self.finding, level="P1"))],
            [
                "verify-0.json#1: revised.level: enum: must match the confirmed verdict level"
            ],
        )
        check_entries([], ["verdicts#0: group: missing: G1"])
        check_entries([entry, entry], ["verify-0.json#2: group: enum: duplicate G1"])
        check_entries(
            [entry, dict(entry, group="G2")],
            ["verify-0.json#2: group: enum: foreign G2"],
        )

        for reason, expected in (
            (None, 1),
            ("", 1),
            ("Every positive input silently loses its value, P2.", 0),
        ):
            entry["level_reason"] = reason
            path.write_text(json.dumps({"verdicts": [entry], "plan": self.plan_id()}))
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, expected, proc.stderr)
            self.assertEqual(
                proc.stdout.strip(),
                "verify-0.json#1: level_reason: type: expected str" if expected else "",
            )

    def test_verifier_batches(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location("findings_check", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for count, sizes in (
            (3, [1] * 3),
            (10, [1] * 10),
            (12, [1] * 8 + [2] * 2),
            (20, [2] * 10),
            (25, [2] * 5 + [3] * 5),
        ):
            levels = {"G" + str(i): "P2" for i in range(1, count + 1)}
            levels["G" + str(count)] = "P0"
            batches = module.plan_verifiers(levels)
            self.assertEqual([len(batch) for batch in batches], sizes)
            self.assertEqual(
                [g for batch in batches for g in batch],
                ["G" + str(i) for i in [count] + list(range(1, count))],
            )

    def plan(self, groups, lines=0, sweep=False):
        (self.bundle / "triage.json").write_text(json.dumps({"groups": groups}))
        (self.bundle / "manifest.json").write_text(
            json.dumps({"pr": 1, "size": {"additions": lines, "deletions": 0}})
        )
        cmd = [sys.executable, str(SCRIPT), "--plan-verifiers", str(self.bundle)]
        if sweep:
            cmd.append("--sweep")
        subprocess.run(cmd, check=True, capture_output=True)
        return json.loads((self.bundle / "verifier-plan.json").read_text())["batches"]

    def plan_id(self):
        return json.loads((self.bundle / "verifier-plan.json").read_text())["inputs"]

    def test_fanout_threshold_and_sweep(self):
        groups = [
            dict(group="G1", bucket="finding"),
            dict(group="G2", bucket="open", estimated_level="P1"),
        ]
        self.assertEqual(self.plan(groups, 500), [["G1", "G2"]])
        self.assertEqual(self.plan(groups, 501), [["G1"], ["G2"]])
        standalone = self.plan_id()
        self.assertEqual(self.plan(groups, 501, sweep=True), [["G1", "G2"]])
        self.assertNotEqual(self.plan_id(), standalone)
        self.assertEqual(self.plan(groups[:1], 501), [["G1"]])
        groups += [
            dict(group="G" + str(n), bucket="open", estimated_level="P2")
            for n in (3, 4, 5)
        ]
        self.assertEqual(self.plan(groups, 2), [["G1"], ["G2"], ["G3"], ["G4"], ["G5"]])

    def test_verifier_plan_invalidates_only_stale_worker_results(self):
        group = dict(group="G1", bucket="finding", title="first claim")
        self.plan([group])
        verdict = self.bundle / "verify-0.json"
        verdict.write_text('{"verdicts":[]}')
        note = self.bundle / "verify-notes.json"
        note.write_text("local note")
        self.plan([group])
        self.assertTrue(verdict.exists())
        self.plan([dict(group, title="different claim")])
        self.assertFalse(verdict.exists())
        self.assertEqual(note.read_text(), "local note")

    def test_a_prior_citation_needs_the_commenter_s_own_words(self):
        said = "Returning zero here drops every positive input sum."
        (self.bundle / "comments.json").write_text(
            json.dumps(
                [
                    {"author": "maintainer", "body": "> quoted earlier\n\n" + said},
                    {
                        "author": "other",
                        "body": "> "
                        + "Quoted only: a stale lock on reconnect.\nAgreed.",
                    },
                ]
            )
        )
        (self.bundle / "talk.json").write_text(
            json.dumps({"reviews": [], "comments": []})
        )

        def cite(quote):
            self.finding["prior"] = {"author": "maintainer", "quote": quote}
            path = self.bundle / "scope.json"
            path.write_text(json.dumps(self.data))
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
                text=True,
                capture_output=True,
            )
            item = json.loads((self.bundle / "candidates.json").read_text())["items"][0]
            return proc, item

        proc, item = cite("drops  every positive input sum")
        self.assertEqual((proc.returncode, proc.stdout), (0, ""))
        self.assertEqual(item["prior"]["quote"], "drops  every positive input sum")
        self.finding["prior"] = {"author": "other", "quote": said}
        path = self.bundle / "scope.json"
        path.write_text(json.dumps(self.data))
        wrong_author = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
            text=True,
            capture_output=True,
        )
        self.assertIn("prior: uncited: no comment by other", wrong_author.stdout)
        for quote, why in (
            ("quoted earlier Returning zero here drops", "spans a quote"),
            ("a stale lock on reconnect", "only quoted"),
            ("Returning zero here drops every negative input", "not said"),
            ("drops every", "too short"),
        ):
            proc, item = cite(quote)
            self.assertEqual(proc.returncode, 0, why)
            self.assertIn("prior: uncited:", proc.stdout, why)
            self.assertNotIn("prior", item, why)
            self.assertEqual(item["status"], "valid", why)

    def cite_with(self, comments, talk, quote, author="maintainer"):
        (self.bundle / "comments.json").write_text(json.dumps(comments))
        (self.bundle / "talk.json").write_text(json.dumps(talk))
        self.finding["prior"] = {"author": author, "quote": quote}
        path = self.bundle / "scope.json"
        path.write_text(json.dumps(self.data))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
            text=True,
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return proc.stdout

    def test_a_malformed_talk_file_is_no_discussion(self):
        said = "Returning zero here drops every positive input sum."
        comments = [{"author": "maintainer", "body": said}]
        for talk in (
            {"reviews": None, "comments": []},
            {"reviews": [], "comments": {"body": said}},
            {"reviews": "text", "comments": None},
        ):
            self.assertEqual(self.cite_with(comments, talk, said), "", talk)

    def test_an_unparseable_discussion_says_so(self):
        said = "Returning zero here drops every positive input sum."
        # An empty file is no more a discussion than a broken one.
        for name, text in (
            ("talk.json", "{not json"),
            ("talk.json", ""),
            ("comments.json", ""),
        ):
            with self.subTest(name=name, text=text):
                self.cite_with([], [], said)
                (self.bundle / name).write_text(text)
                self.finding["prior"] = {"author": "maintainer", "quote": said}
                path = self.bundle / "scope.json"
                path.write_text(json.dumps(self.data))
                proc = subprocess.run(
                    [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
                    text=True,
                    capture_output=True,
                )
                self.assertEqual(
                    (proc.returncode, proc.stdout),
                    (
                        0,
                        "scope.json#1: prior: uncited: unreadable discussion: "
                        + name
                        + "\n",
                    ),
                )

    def test_lazy_and_html_blockquotes_are_not_the_author_s_words(self):
        lazy = "a lazy continuation of the quoted reviewer text"
        html = "an HTML blockquote of the reviewer's earlier text"
        own = "Returning zero here drops every positive input sum."
        body = (
            "> The reviewer said:\n"
            + lazy
            + "\n\n"
            + own
            + "\n<blockquote>\n"
            + html
            + "\n</blockquote>\nAfter the quote, my own closing words."
        )
        comments = [{"author": "maintainer", "body": body}]
        for quote in (lazy, html, "The reviewer said: " + lazy):
            self.assertIn("prior: uncited:", self.cite_with(comments, [], quote), quote)
        for quote in (own, "After the quote, my own closing words."):
            self.assertEqual(self.cite_with(comments, [], quote), "", quote)

    def test_committed_review_reports_an_undecodable_blob_unavailable(self):
        checkout, head = self.commit_checkout({"src": "original\n"})
        (checkout / "image.png").write_bytes(b"\x89PNG\r\n\xff\xfe\n")
        _, head = self.commit_checkout({})
        for manifest in (
            dict(pr=None, head=head, against=head + "...HEAD", committed=True),
            dict(pr=1, head=head, base=head),
        ):
            (self.bundle / "manifest.json").write_text(json.dumps(manifest))
            self.finding.update(
                path="image.png", line=1, quote="PNG", evidence=["image.png:1"]
            )
            code, out, _ = self.run_in(checkout)
            self.assertEqual(
                out[0], "scope.json#1: path: unavailable: source unavailable", manifest
            )
            self.assertEqual(code, 0, out)

    def test_verdicts_fail_while_a_valid_candidate_has_no_group(self):
        # A plan derived from triage that was never checked leaves C2 with
        # no group, so no verifier ever rules on it.
        (self.bundle / "candidates.json").write_text(
            json.dumps(
                {
                    "items": [
                        dict(self.finding, id=cid, kind="finding", status=status)
                        for cid, status in (
                            ("C1", "valid"),
                            ("C2", "proof-missing"),
                            ("C3", "invalid"),
                        )
                    ]
                }
            )
        )
        self.plan([dict(group="G1", bucket="finding", source_ids=["C1"])])
        entry = dict(
            group="G1",
            verdict="refuted",
            evidence=[dict(path="a.py", line=2, quote="return 0")],
            level=None,
            level_reason=None,
            revised=None,
        )
        code, out = self.verdicts([entry])
        self.assertEqual((code, out), (1, ["verdicts#0: candidate: missing: C2"]))

    def test_a_revised_finding_with_an_uncited_prior_fails_its_verdict(self):
        (self.bundle / "candidates.json").write_text(
            json.dumps(
                {"items": [dict(self.finding, id="C1", kind="finding", status="valid")]}
            )
        )
        self.plan([dict(group="G1", bucket="finding", source_ids=["C1"])])
        revised = dict(self.finding, prior={"author": "nobody", "quote": "x" * 30})
        code, out = self.verdicts(
            [
                dict(
                    group="G1",
                    verdict="confirmed",
                    evidence=[dict(path="a.py", line=2, quote="return 0")],
                    level=self.finding["level"],
                    level_reason="Every positive input returns zero.",
                    revised=revised,
                )
            ]
        )
        self.assertEqual(code, 1, out)
        self.assertTrue(
            any(
                "prior: invalid:" in line and "revised finding" in line for line in out
            ),
            out,
        )
        saved = json.loads((self.bundle / "verify-0.json").read_text())
        self.assertEqual(saved["verdicts"][0]["revised"]["prior"]["author"], "nobody")

    def test_a_merged_group_with_distinct_triggers_needs_a_revised_finding(self):
        def candidate(cid, trigger):
            return dict(
                self.finding, id=cid, kind="finding", status="valid", trigger=trigger
            )

        def verdicts(triggers, revised):
            (self.bundle / "candidates.json").write_text(
                json.dumps(
                    {
                        "items": [
                            candidate("C%d" % n, t) for n, t in enumerate(triggers, 1)
                        ]
                    }
                )
            )
            ids = ["C%d" % n for n in range(1, len(triggers) + 1)]
            self.plan([dict(group="G1", bucket="finding", source_ids=ids)])
            (self.bundle / "verify-0.json").write_text(
                json.dumps(
                    dict(
                        plan=self.plan_id(),
                        verdicts=[
                            dict(
                                group="G1",
                                verdict="confirmed",
                                evidence=[dict(path="a.py", line=2, quote="return 0")],
                                level="P2",
                                level_reason="Every positive input returns zero, P2.",
                                revised=revised,
                            )
                        ],
                    )
                )
            )
            return subprocess.run(
                [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
                capture_output=True,
                text=True,
            )

        warned = verdicts(["on mremap", "on munmap"], None)
        self.assertEqual(warned.returncode, 0, warned.stderr)
        self.assertEqual(
            warned.stdout.splitlines(),
            [
                "verify-0.json#1: revised: merged: 2 distinct triggers"
                " (C1, C2); name each in a revised finding or refute one"
            ],
        )
        same = verdicts(["on  mremap", "on mremap"], None)
        self.assertEqual(same.stdout, "")
        cased = verdicts(['mode == "READ"', 'mode == "read"'], None)
        self.assertIn("revised: merged: 2 distinct triggers", cased.stdout)
        named = verdicts(["on mremap", "on munmap"], self.finding)
        self.assertEqual(named.stdout, "")

    def test_verdict_accounting_and_worker_failure(self):
        self.plan(
            [
                dict(group="G1", bucket="finding"),
                dict(group="G2", bucket="open", estimated_level="P2"),
            ],
            501,
        )

        def run(errors):
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, int(bool(errors)), proc.stderr)
            self.assertEqual(proc.stdout.splitlines(), errors)

        def write(n, entries, returned=True):
            (self.bundle / ("verify-%d.json" % n)).write_text(
                json.dumps(
                    dict(verdicts=entries, returned=returned, plan=self.plan_id())
                )
            )

        own = dict(
            group="G1",
            verdict="confirmed",
            evidence=[dict(path="a.py", line=2, quote="return 0")],
            level="P2",
            level_reason="Every positive input returns zero, P2.",
            revised=self.finding,
        )
        write(0, [own])
        run(["verdicts#0: group: missing: G2"])
        worker = dict(
            group="G2",
            verdict="unproven",
            evidence=[],
            level=None,
            level_reason=None,
            revised=None,
        )
        write(1, [worker], False)
        run([])
        write(1, [dict(own, group="G2")], False)
        run(
            [
                "verify-1.json#1: verdict: enum: failed verifier leaves the group unproven"
            ]
        )
        write(1, [dict(worker, group="G1"), dict(worker, group="G3")])
        run(
            [
                "verify-1.json#1: group: enum: G1 belongs to verify-0.json",
                "verify-1.json#1: group: enum: duplicate G1",
                "verify-1.json#2: group: enum: foreign G3",
                "verdicts#0: group: missing: G2",
            ]
        )
        write(1, [worker])
        self.finding["quote"] = "missing"
        write(0, [own])
        run(["verify-0.json#1: quote: absent: anchor absent near line 2"])

    def commit_checkout(self, files):
        checkout = self.bundle / "checkout"
        checkout.mkdir(exist_ok=True)

        def git(*args):
            return support.git(checkout, *args)

        if not (checkout / ".git").exists():
            git("init", "-q")
        for name, text in files.items():
            (checkout / name).parent.mkdir(parents=True, exist_ok=True)
            (checkout / name).write_text(text)
        git("add", "-A")
        git(
            "commit",
            "-qm",
            "commit",
        )
        return checkout, git("rev-parse", "HEAD")

    def run_in(self, checkout):
        path = self.bundle / "scope.json"
        path.write_text(json.dumps(self.data))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
            cwd=checkout,
            capture_output=True,
            text=True,
        )
        items = json.loads((self.bundle / "candidates.json").read_text())["items"]
        return proc.returncode, proc.stdout.splitlines(), items

    def test_missing_path_at_readable_source_is_absent(self):
        checkout, head = self.commit_checkout({"src": "original\n", "tools/x": "x\n"})
        for manifest in (
            dict(pr=1, head=head, base=head),
            dict(pr=None, head=head, against="HEAD"),
            dict(pr=None, head=head, against=head + "...HEAD", committed=True),
        ):
            (self.bundle / "manifest.json").write_text(json.dumps(manifest))
            for path, line, quote in (("missing", 1, "x"), ("tools", 3, "x")):
                self.finding.update(path=path, line=line, quote=quote)
                code, out, items = self.run_in(checkout)
                self.assertEqual(code, 1, (manifest, path, out))
                self.assertEqual(
                    out[0], "scope.json#1: path: absent: not at head", manifest
                )
                self.assertEqual(
                    (items[0]["kind"], items[0]["status"]), ("question", "converted")
                )

    def test_an_undecodable_file_in_a_dirty_checkout_is_unavailable(self):
        checkout, head = self.commit_checkout({"src": "original\n"})
        (checkout / "image.png").write_bytes(b"\x89PNG\r\n\xff\xfe\n")
        (self.bundle / "manifest.json").write_text(
            json.dumps(dict(pr=None, head=head, against="HEAD"))
        )
        self.finding.update(
            path="image.png", line=1, quote="x", evidence=["image.png:1"]
        )
        code, out, _ = self.run_in(checkout)
        self.assertEqual(out[0], "scope.json#1: path: unavailable: source unavailable")
        self.assertEqual(code, 0, out)

    def test_committed_local_review_reads_recorded_head(self):
        checkout, head = self.commit_checkout({"src": "original\n"})
        self.commit_checkout({"src": "moved on\n"})
        (checkout / "src").write_text("worktree\n")
        (self.bundle / "manifest.json").write_text(
            json.dumps(
                dict(pr=None, head=head, against=head + "...HEAD", committed=True)
            )
        )
        self.finding.update(path="src", line=1, quote="original", evidence=["src:1"])
        self.assertEqual(self.run_in(checkout)[:2], (0, []))

    def test_lens_specific_arrays_are_required(self):
        del self.data["checklist"]
        self.check(
            ["scope.json#0: checklist: missing: required field"],
            [self.expected()],
            error=True,
        )
        path = self.bundle / "failure.json"
        path.write_text(json.dumps(dict(findings=[], dismissed=[], questions=[])))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.bundle), str(path)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(
            (proc.returncode, proc.stdout),
            (1, "failure.json#0: boundaries: missing: required field\n"),
        )

    def verdicts(self, entries, plan=None):
        if plan is None:
            plan = self.plan_id()
        (self.bundle / "verify-0.json").write_text(
            json.dumps(dict(verdicts=entries, plan=plan))
        )
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
            capture_output=True,
            text=True,
        )
        return proc.returncode, proc.stdout.splitlines()

    def test_verdict_needs_checkable_evidence(self):
        self.plan([{"group": "G1", "bucket": "finding"}])
        entry = dict(
            group="G1",
            verdict="refuted",
            evidence=[dict(path="missing", line=1, quote="x")],
            level=None,
            level_reason=None,
            revised=None,
        )
        unavailable = (
            "verify-0.json#1: evidence[0].path: unavailable: source unavailable"
        )
        self.assertEqual(
            self.verdicts([entry]),
            (
                1,
                [
                    unavailable,
                    "verify-0.json#1: evidence: unchecked: "
                    "no cited evidence can be checked; leave the group unproven",
                ],
            ),
        )
        self.assertEqual(
            self.verdicts([dict(entry, verdict="unproven")]), (0, [unavailable])
        )
        entry["evidence"].append(dict(path="a.py", line=2, quote="return 0"))
        self.assertEqual(self.verdicts([entry]), (0, [unavailable]))

    def test_verdict_requires_quotes_at_the_recorded_lines(self):
        self.plan([{"group": "G1", "bucket": "finding"}])
        evidence = dict(path="a.py", line=2, quote="return 0")
        misplaced = dict(evidence, line=1)
        entry = dict(
            group="G1",
            verdict="confirmed",
            evidence=[evidence],
            level="P2",
            level_reason="Wrong result from the changed helper",
            revised=dict(
                self.finding,
                **evidence,
                level="P2",
                evidence=[evidence],
            ),
        )
        for changes, field in (
            (dict(evidence=[misplaced]), "evidence[0].line"),
            (dict(revised=dict(entry["revised"], line=1)), "line"),
            (
                dict(revised=dict(entry["revised"], evidence=[misplaced])),
                "evidence[0].line",
            ),
        ):
            with self.subTest(changes=changes):
                self.assertEqual(
                    self.verdicts([dict(entry, **changes)]),
                    (1, [f"verify-0.json#1: {field}: misplaced: quote at line 2"]),
                )
        self.assertEqual(self.verdicts([entry]), (0, []))

    def test_revised_verdict_evidence_requires_a_quote(self):
        self.plan([{"group": "G1", "bucket": "finding"}])
        entry = dict(
            group="G1",
            verdict="confirmed",
            evidence=self.finding["evidence"],
            level="P2",
            level_reason="Wrong result from the changed helper",
        )
        for bare in ("a.py:2", ["a.py:2"]):
            with self.subTest(bare=bare):
                revised = dict(self.finding, evidence=bare)
                self.assertEqual(self.verdicts([dict(entry, revised=revised)])[0], 1)
        self.assertEqual(self.verdicts([dict(entry, revised=self.finding)]), (0, []))

    def test_verdicts_belong_to_the_plan_that_dispatched_them(self):
        group = dict(group="G1", bucket="finding", title="first claim")
        self.plan([group])
        stale = self.plan_id()
        self.plan([dict(group, title="replanned claim")])
        entry = dict(
            group="G1",
            verdict="unproven",
            evidence=[],
            level=None,
            level_reason=None,
            revised=None,
        )
        self.assertEqual(self.verdicts([entry]), (0, []))
        self.assertEqual(
            self.verdicts([entry], stale),
            (1, ["verify-0.json#0: plan: enum: returned for another verifier plan"]),
        )
        (self.bundle / "verify-0.json").write_text(json.dumps(dict(verdicts=[entry])))
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--verdicts", str(self.bundle)],
            capture_output=True,
            text=True,
        )
        self.assertEqual(
            proc.stdout.splitlines(), ["verify-0.json#0: plan: missing: required field"]
        )

    def test_sources_run_git_only_when_a_committed_source_is_read(self):
        spec = importlib.util.spec_from_file_location("findings_check", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        calls = []

        def git(*args, strict=False):
            calls.append(args[0])
            return {"merge-base": "b\n", "cat-file": None}.get(args[0])

        module.git = git
        (self.bundle / "manifest.json").write_text(
            json.dumps({"pr": 1, "head": "h", "base": "b"})
        )
        sources = module.Sources(self.bundle)
        # A Validator that never reads a committed source pays for no git.
        self.assertEqual(calls, [])
        sources.lines("a.py", "RIGHT")
        self.assertEqual(calls, [])
        sources.lines("x.py", "LEFT")
        sources.lines("y.py", "LEFT")
        # Each side resolves its revision and readability once.
        self.assertEqual(calls.count("merge-base"), 1)
        self.assertEqual(calls.count("rev-parse"), 0)

        # Reading RIGHT from git resolves RIGHT alone: LEFT's merge-base
        # waits until a LEFT source is read.
        calls.clear()
        sources = module.Sources(self.bundle)
        sources.lines("z.py", "RIGHT")
        sources.lines("w.py", "RIGHT")
        self.assertEqual(calls.count("merge-base"), 0)
