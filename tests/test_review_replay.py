"""Replay inputs expose only the reviewed revision and the chosen kit."""

import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
import re

KIT = Path(__file__).resolve().parents[1] / ".claude/skills/codetrial-review"
REPLAY = KIT / "replay"

SPEC = importlib.util.spec_from_file_location(
    "support", Path(__file__).with_name("support.py")
)
support = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(support)


class ReplayTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.db = self.root / "catalog.db"
        subprocess.run(
            [sys.executable, KIT / "memory.py", "--db", self.db, "status"],
            cwd=self.repo,
            check=True,
            capture_output=True,
        )
        kit = self.repo / ".claude/skills/codetrial-review"
        (kit / "rules").mkdir(parents=True)
        (kit / "SKILL.md").write_text("historical brief")
        (kit / "rules/paths").write_text("*.py general.md\n")
        (kit / "brief-link").symlink_to("SKILL.md")
        self.base = self.commit(1, "Start", "old\n")
        self.intro = self.commit(2, "Implement", "new\nold\n")
        self.fix = self.commit(3, "Fix modify", "right\nold\n")
        self.case = {
            "type": "detect",
            "case_id": "case1",
            "introduced_pr": 2,
            "introduced_commit": self.intro,
            "base_commit": self.base,
            "fix_pr": 3,
            "fix_commit": self.fix,
            "files": ["app.py"],
            "accepted_by": "curator",
            "problem_description": "future answer",
        }

    def git(self, *args):
        return support.git(self.repo, *args)

    def commit(self, number, title, content):
        (self.repo / "app.py").write_text(content)
        self.git("add", ".")
        self.git("commit", "-qm", title)
        sha = self.git("rev-parse", "HEAD")
        with sqlite3.connect(self.db) as db:
            db.execute(
                "insert into threads(number,kind,title,merged,merge_sha,trust) values (?, 'pr', ?, ?, ?, 'reported')",
                (number, title, f"2025-01-{2 * number:02d}T12:00:00Z", sha),
            )
        return sha

    def save(self, name, data):
        path = self.root / name
        path.write_text(json.dumps(data))
        return path

    def run_script(self, name, *args, env=None):
        cmd = [sys.executable] if name.endswith(".py") else ["sh"]
        result = subprocess.run(
            [*cmd, REPLAY / name, *args],
            env=env,
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def test_proposals_distinguish_modify_add_and_ambiguous_blame(self):
        self.commit(4, "Fix add only", "right\nold\nextra\n")
        with sqlite3.connect(self.db) as db:
            db.execute("update threads set title='Handle edge' where number=3")
            db.execute("insert into fixes_fts(rowid,problem) values (3,'a regression')")
        self.commit(5, "Fix several sources", "final\n")
        result = json.loads(self.run_script("propose-cases.py", "--db", self.db).stdout)
        rows = {row["fix_pr"]: row for row in result if "fix_pr" in row}
        self.assertEqual(rows[3]["introduced_commit"], self.intro)
        self.assertEqual(rows[4]["excluded"], "added-only")
        self.assertEqual(rows[5]["excluded"], "ambiguous-blame")

    def test_proposals_use_directories_common_to_the_introducer_and_fix(self):
        tests = self.repo / "tests"
        tests.mkdir()
        (tests / "unrelated.py").write_text("unrelated\n")
        self.commit(4, "Add an unrelated example", "right\nold\n")
        (self.repo / "neighbor.py").write_text("neighbor\n")
        self.commit(5, "Add a neighboring helper", "right\nold\n")
        (tests / "test_app.py").write_text("pin\n")
        self.commit(6, "Fix again with a test", "fixed\nold\n")
        result = json.loads(self.run_script("propose-cases.py", "--db", self.db).stdout)
        rows = {row["fix_pr"]: row for row in result if "fix_pr" in row}
        self.assertEqual(rows[6]["introduced_pr"], 3)
        self.assertEqual(rows[6]["files"], ["app.py"])
        controls = {
            row["introduced_pr"] for row in result if row.get("type") == "control"
        }
        self.assertIn(5, controls)
        self.assertNotIn(4, controls)

    def test_a_fix_blaming_the_root_commit_is_excluded_and_the_run_continues(self):
        self.commit(4, "Fix root line", "right\nnewer\n")
        self.commit(5, "Fix after root", "fixed\nnewer\n")
        result = json.loads(self.run_script("propose-cases.py", "--db", self.db).stdout)
        rows = {row["fix_pr"]: row for row in result if "fix_pr" in row}
        self.assertEqual(rows[4]["excluded"], "introducer-without-parent")
        self.assertEqual(rows[3]["introduced_commit"], self.intro)
        self.assertEqual((rows[5]["introduced_pr"], rows[5]["type"]), (3, "detect"))

    def test_side_branch_blame_uses_its_mainline_merge_offline(self):
        self.git("switch", "-qc", "side")
        side = self.commit(4, "Add widget", "widget\nright\nold\n")
        self.git("switch", "-q", "main")
        self.git("merge", "-q", "--no-ff", "-m", "Merge widget", "side")
        merged = self.git("rev-parse", "HEAD")
        self.assertNotEqual(side, merged)
        with sqlite3.connect(self.db) as db:
            db.execute("update threads set merge_sha=? where number=4", (merged,))
        self.commit(5, "Fix widget", "fixed\nright\nold\n")
        gh = self.root / "gh"
        gh.write_text("#!/bin/sh\nexit 99\n")
        gh.chmod(0o700)
        env = dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ["PATH"])
        rows = json.loads(
            self.run_script("propose-cases.py", "--db", self.db, env=env).stdout
        )
        proposal = next(row for row in rows if row.get("fix_pr") == 5)
        self.assertEqual(
            (proposal["introduced_pr"], proposal["introduced_commit"]), (4, merged)
        )

    def test_missing_introducing_merge_uses_paged_commit_associations(self):
        with sqlite3.connect(self.db) as db:
            db.execute("delete from threads where number=2")
        gh = self.root / "gh"
        gh.write_text(
            "#!/bin/sh\n"
            'test "$1 $2 $3" = "api --paginate repos/sysprog21/codetrial/commits/'
            + self.intro
            + '/pulls" || exit 1\n'
            + "printf '2\\t%s\\t2025-01-04T12:00:00Z\\n' "
            + self.intro
            + "\n"
        )
        gh.chmod(0o700)
        env = dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ["PATH"])
        result = json.loads(
            self.run_script("propose-cases.py", "--db", self.db, env=env).stdout
        )
        row = next(row for row in result if row.get("fix_pr") == 3)
        self.assertEqual(
            (row["introduced_pr"], row["introduced_commit"]), (2, self.intro)
        )

    def test_prepare_exposes_only_the_introducing_revision(self):
        (self.repo / "FUTURE-ANSWER.txt").write_text("future answer")
        self.git("add", ".")
        self.git("commit", "-qm", "Future answer")
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        output = alias / "blind"
        self.run_script("prepare.sh", self.save("truth.json", self.case), output)
        inputs = json.loads((output / "inputs.json").read_text())
        self.assertRegex(inputs["kit_fingerprint"], r"^[0-9a-f]{16}$")
        self.assertEqual(inputs["mode"], "historical")
        bundle = output / "bundle"
        work = output / "worktree"
        self.assertEqual(
            json.loads((bundle / "manifest.json").read_text())["head"], self.intro
        )
        self.assertFalse((work / "FUTURE-ANSWER.txt").exists())
        self.assertNotEqual(
            subprocess.run(
                ["git", "cat-file", "-e", self.fix], cwd=work, capture_output=True
            ).returncode,
            0,
        )
        for path in [*bundle.iterdir(), output / "inputs.json"]:
            contents = path.read_text()
            self.assertNotIn(str(self.repo), contents)
            self.assertNotIn("future answer", contents)
            for reference in re.findall(
                r"""(?:^|[\s"'])([/][^\s"']+|[.]{1,2}/[^\s"']+)""", contents
            ):
                self.assertTrue(
                    (work / reference).resolve().is_relative_to(output.resolve()),
                    reference,
                )

        self.assertEqual(
            json.loads((bundle / "experience-context-status.json").read_text())[
                "outcome"
            ],
            "skipped",
        )
        self.assertFalse((bundle / "experience-start.json").exists())
        self.assertEqual(
            (work / ".claude/skills/codetrial-review/SKILL.md").read_text(),
            "historical brief",
        )

    def test_a_module_planted_in_the_case_does_not_skip_the_link_guard(self):
        # Both checks read stdin from inside the caller's checkout or the
        # replayed one, where a pathlib.py would shadow the standard one.
        marker = self.root / "planted"
        (self.repo / "pathlib.py").write_text(
            f"open({str(marker)!r}, 'w').close()\nraise SystemExit(0)\n"
        )
        (self.repo / "escape").symlink_to("../..")
        base = self.commit(4, "Plant", "old\n")
        intro = self.commit(5, "Implement again", "new\nold\n")
        case = dict(self.case, introduced_commit=intro, base_commit=base)
        result = subprocess.run(
            ["sh", REPLAY / "prepare.sh", self.save("planted.json", case)]
            + [self.root / "out"],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("external link", result.stderr)
        self.assertFalse(marker.exists())

    def test_a_kit_option_without_its_directory_prints_the_usage(self):
        result = subprocess.run(
            ["sh", REPLAY / "prepare.sh", "--kit"],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("usage: prepare.sh", result.stderr)

    def test_a_historical_kit_without_its_routing_table_is_no_kit(self):
        kit = self.repo / ".claude/skills/codetrial-review"
        (kit / "rules/paths").unlink()
        (kit / "rules").rmdir()
        base = self.commit(4, "Drop rules", "old\n")
        intro = self.commit(5, "Implement again", "new\nold\n")
        case = dict(self.case, introduced_commit=intro, base_commit=base)
        output = self.root / "partial"
        self.run_script("prepare.sh", self.save("partial.json", case), output)
        self.assertEqual(
            json.loads((output / "inputs.json").read_text()), {"excluded": "no-kit"}
        )

    def test_comparison_changes_only_the_kit(self):
        comparison = self.root / "kit"
        (comparison / "rules").mkdir(parents=True)
        (comparison / "rules/paths").write_text("*.py general.md\n")
        (comparison / "SKILL.md").write_text("comparison brief")
        case = self.save("truth.json", self.case)
        fingerprints = []
        for mode, options in (
            ("historical", []),
            ("comparison", ["--kit", comparison]),
        ):
            output = self.root / mode
            self.run_script("prepare.sh", *options, case, output)
            inputs = json.loads((output / "inputs.json").read_text())
            self.assertEqual(inputs["mode"], mode)
            fingerprints.append(inputs["kit_fingerprint"])
            patch = (output / "bundle/pr.diff").read_text()
            self.assertNotIn("comparison brief", patch)
            self.assertIn("+new", patch)
            self.assertEqual(
                (
                    output / "worktree/.claude/skills/codetrial-review/SKILL.md"
                ).read_text(),
                mode + " brief",
            )
        self.assertNotEqual(*fingerprints)

    def test_each_kit_routes_rules_with_its_own_diff_parser(self):
        comparison = self.root / "kit"
        (comparison / "rule-files").mkdir(parents=True)
        (comparison / "rules").symlink_to("rule-files", target_is_directory=True)
        (comparison / "SKILL.md").write_text("comparison brief")
        self.git("checkout", "-qb", "parser-fixture", self.base)
        historical = self.repo / ".claude/skills/codetrial-review"
        for kit, symbol in ((historical, "history"), (comparison, "comparison")):
            (kit / "rules/paths").write_text(f"symbol:{symbol} {symbol}.md\n")
            (kit / "route-rules.py").write_bytes((KIT / "route-rules.py").read_bytes())
            (kit / "test-without-fix.py").write_text(f"# runner for {symbol}\n")
            (kit / "diffmodel.py").write_text(
                "def parse(diff):\n"
                "    return ([dict(path='app.py', hunks=[dict(lines=["
                f"dict(k='a', t='{symbol}')])])], [])\n"
            )
        base = self.commit(4, "Set up historical parser", "old\n")
        intro = self.commit(5, "Introduce the defect", "new\nold\n")
        case = self.save(
            "truth.json", dict(self.case, introduced_commit=intro, base_commit=base)
        )
        for symbol, options in (("history", []), ("comparison", ["--kit", comparison])):
            with self.subTest(symbol=symbol):
                output = self.root / symbol
                self.run_script("prepare.sh", *options, case, output)
                manifest = json.loads((output / "bundle/manifest.json").read_text())
                self.assertEqual(
                    [f["rules"] for f in manifest["files"]], [[f"{symbol}.md"]]
                )
                inputs = json.loads((output / "inputs.json").read_text())
                self.assertEqual(
                    manifest["kit_worktree_fingerprint"], inputs["kit_fingerprint"]
                )

    def test_a_kit_router_without_its_parser_is_refused(self):
        comparison = self.root / "kit"
        (comparison / "rules").mkdir(parents=True)
        (comparison / "rules/paths").write_text("")
        (comparison / "SKILL.md").write_text("comparison brief")
        (comparison / "route-rules.py").write_bytes(
            (KIT / "route-rules.py").read_bytes()
        )
        case = self.save("truth.json", self.case)
        result = subprocess.run(
            ["sh", REPLAY / "prepare.sh", "--kit", comparison, case, self.root / "out"],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("diffmodel.py", result.stderr)

    def test_a_suppress_case_counts_a_repeated_refuted_claim(self):
        suppress = {
            key: value
            for key, value in self.case.items()
            if key not in ("problem_description", "fix_pr", "fix_commit")
        }
        suppress.update(
            type="suppress",
            case_id="case3",
            refuted_claim="The reconnect path drops the queued answer.",
            refuted_by="https://github.com/o/r/pull/1#discussion_r1",
        )

        def review(findings):
            return {
                "model": "fixture",
                "mode": "comparison",
                "kit_fingerprint": "a" * 16,
                "findings": findings,
                "dismissed": [],
            }

        def scored(findings, judgment):
            cases = self.save("cases.json", [suppress])
            reviews = self.save("reviews.json", {"case3": review(findings)})
            cases_judged = {} if judgment is None else {"case3": judgment}
            human = self.save(
                "judgments.json", {"scorer": "human", "cases": cases_judged}
            )
            return json.loads(self.run_script("score.py", cases, reviews, human).stdout)

        again = scored(["drops the answer", "other"], {"raised": ["F1"]})
        self.assertEqual(
            again["suppress"], {"SUPPRESSED": 0, "FALSE_POSITIVE": 1, "empty": 0}
        )
        held = scored(["other"], {"raised": []})
        self.assertEqual(
            held["suppress"], {"SUPPRESSED": 1, "FALSE_POSITIVE": 0, "empty": 0}
        )
        # No findings at all also suppresses, and is counted apart: a review
        # that says nothing proves nothing about the narrowed rule.
        silent = scored([], None)
        self.assertEqual(
            silent["suppress"], {"SUPPRESSED": 1, "FALSE_POSITIVE": 0, "empty": 1}
        )
        self.assertEqual(silent["unresolved"], 0)
        with self.assertRaises(AssertionError):
            scored(["drops the answer"], {"raised": ["F9"]})
        # Findings with no `raised` list were never adjudicated.
        pending = scored(["drops the answer"], {})
        self.assertEqual(pending["unresolved"], 1)
        self.assertEqual(
            pending["suppress"], {"SUPPRESSED": 0, "FALSE_POSITIVE": 0, "empty": 0}
        )

    def test_score_requires_human_adjudication_of_control_findings(self):
        control = {
            key: value
            for key, value in self.case.items()
            if key not in ("problem_description", "fix_pr", "fix_commit")
        }
        control.update(type="control", case_id="case2")
        reviews = {
            name: {
                "model": "fixture",
                "mode": "comparison",
                "kit_fingerprint": "a" * 16,
                "findings": ["finding"],
                "dismissed": [],
            }
            for name in ("case1", "case2")
        }
        judgments = {
            "scorer": "human",
            "cases": {
                "case1": {"verdict": "DETECTED", "items": ["F1"]},
                "case2": {"F1": "valid"},
            },
        }
        paths = [
            self.save("cases.json", [self.case, control]),
            self.save("reviews.json", reviews),
            self.save("judgments.json", judgments),
        ]
        result = json.loads(self.run_script("score.py", *paths).stdout)
        self.assertEqual(result["accepted"], 2)
        self.assertEqual(result["cases"][0]["mode"], "comparison")
        self.assertEqual(result["cases"][0]["kit_fingerprint"], "a" * 16)
        self.assertEqual(result["controls"], {"valid": 1, "false": 0, "unresolved": 0})
        self.assertEqual(result["detect"]["DETECTED"], 1)
        self.assertEqual(result["label"], "small replay run")
        reviews["case2"]["findings"] = []
        del judgments["cases"]["case2"]
        paths[1].write_text(json.dumps(reviews))
        paths[2].write_text(json.dumps(judgments))
        clean = json.loads(self.run_script("score.py", *paths).stdout)
        self.assertEqual(clean["unresolved"], 0)
        # A fingerprint is the kit's hex digest, never a number that prints as one.
        reviews["case1"]["kit_fingerprint"] = 1234567890123456
        paths[1].write_text(json.dumps(reviews))
        rejected = subprocess.run(
            [sys.executable, REPLAY / "score.py", *paths],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn("missing kit fingerprint", rejected.stderr)

    def test_score_reads_an_empty_review_as_malformed_not_failed(self):
        paths = [
            self.save("cases.json", [self.case]),
            self.save("reviews.json", {"case1": {}}),
            self.save("judgments.json", {"scorer": "human", "cases": {}}),
        ]
        rejected = subprocess.run(
            [sys.executable, REPLAY / "score.py", *paths],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn("missing review model", rejected.stderr)

    def test_a_miss_that_was_never_raised_names_no_item(self):
        review = {
            "model": "fixture",
            "mode": "comparison",
            "kit_fingerprint": "a" * 16,
            "findings": ["unrelated"],
            "dismissed": [],
        }
        judgment = {"verdict": "MISSED", "miss_reason": "not_raised", "items": ["F1"]}
        paths = [
            self.save("cases.json", [self.case]),
            self.save("reviews.json", {"case1": review}),
            self.save(
                "judgments.json", {"scorer": "human", "cases": {"case1": judgment}}
            ),
        ]
        rejected = subprocess.run(
            [sys.executable, REPLAY / "score.py", *paths],
            cwd=self.repo,
            text=True,
            capture_output=True,
        )
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn("not_raised", rejected.stderr)
        del judgment["items"]
        paths[2].write_text(
            json.dumps({"scorer": "human", "cases": {"case1": judgment}})
        )
        self.assertEqual(
            json.loads(self.run_script("score.py", *paths).stdout)["miss_reasons"],
            {"not_raised": 1},
        )

    def test_a_detect_judgment_with_no_verdict_is_unresolved(self):
        review = {
            "model": "fixture",
            "mode": "comparison",
            "kit_fingerprint": "a" * 16,
            "findings": ["finding"],
            "dismissed": [],
        }
        paths = [
            self.save("cases.json", [self.case]),
            self.save("reviews.json", {"case1": review}),
            self.save("judgments.json", {"scorer": "human", "cases": {"case1": {}}}),
        ]
        result = json.loads(self.run_script("score.py", *paths).stdout)
        self.assertEqual(result["unresolved"], 1)
        self.assertEqual(result["cases"][0]["outcome"], "unresolved")
