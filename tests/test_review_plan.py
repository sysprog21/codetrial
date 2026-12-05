"""The sweep and standalone review use the same manifest-based planner."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / ".claude/skills/codetrial-review/review-plan.py"
)


class ReviewPlanTest(unittest.TestCase):
    def plan(self, mode, lines, files, *flags, outside="allowed", complete=True):
        with tempfile.TemporaryDirectory() as scratch:
            bundle = Path(scratch)
            manifest = dict(
                size=dict(additions=lines - 1, deletions=1),
                files=[
                    dict(
                        path=path,
                        rules=rules,
                        additions=(lines - 1 if i == 0 else 0),
                        deletions=(1 if i == 0 else 0),
                    )
                    for i, (path, rules) in enumerate(files)
                ],
                outside_reviewers=outside,
                files_complete=complete,
            )
            (bundle / "manifest.json").write_text(json.dumps(manifest))
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), str(bundle), "--mode", mode, *flags],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return json.loads((bundle / "plan.json").read_text())

    def test_thresholds_and_areas(self):
        for mode in ("local", "sweep", "pr"):
            for lines in (149, 150, 151, 500, 501):
                with self.subTest(mode=mode, lines=lines):
                    plan = self.plan(
                        mode,
                        lines,
                        [
                            ("src/lib.rs", ["rust", "tests"]),
                            ("src/h.rs", ["tests", "rust"]),
                        ],
                    )
                    self.assertEqual(plan["areas"], [{"rules": ["rust", "tests"]}])
                    self.assertEqual(plan["changed_lines"], lines)
                    self.assertEqual(
                        plan["reviewers"], 1 if lines < 150 or mode == "sweep" else 3
                    )
                    self.assertEqual(plan["extra_round"], lines > 500)
                    self.assertEqual(
                        plan["outside_reviewers"]["eligible"],
                        mode != "sweep" and lines > 150,
                    )
            split = self.plan(mode, 10, [("src/lib.rs", []), ("docs/x", [])])
            self.assertEqual(
                split["areas"], [{"directory": "docs"}, {"directory": "src"}]
            )
            self.assertEqual(split["reviewers"], 1 if mode == "sweep" else 3)

    def test_both_sides_of_a_wire_change_are_one_area(self):
        plan = self.plan(
            "local",
            4,
            [
                ("src/protocol.rs", ["agent.md", "server.md"]),
                ("web/lib.js", ["agent.md", "server.md", "browser.md"]),
            ],
        )
        self.assertEqual(
            plan["areas"], [{"rules": ["agent.md", "browser.md", "server.md"]}]
        )
        self.assertEqual(plan["reviewers"], 1)

    def test_lenses_and_outside_precedence(self):
        for mode in ("local", "sweep"):
            for path, ui, latency in (
                ("web/colors.css", True, False),
                (".github/job.yml", False, False),
                ("src/livekit/room.rs", False, True),
                ("web/lib.js", True, True),
            ):
                plan = self.plan(mode, 20, [(path, [])], "--cross-check")
                lenses = {lens["name"]: lens["reason"] for lens in plan["lenses"]}
                self.assertEqual("ui" in lenses, ui)
                self.assertEqual("latency" in lenses, latency)
                self.assertTrue(lenses["register"])
                self.assertEqual(plan["outside_reviewers"]["eligible"], mode != "sweep")
            for allowed in ("allowed", "refused"):
                plan = self.plan(
                    mode,
                    20,
                    [("src/state.rs", [])],
                    "--subject",
                    "admission",
                    outside=allowed,
                )
                self.assertEqual(
                    plan["outside_reviewers"]["eligible"],
                    allowed == "allowed" and mode != "sweep",
                )
            plan = self.plan(
                mode,
                501,
                [("web/lib.js", [])],
                "--lenses",
                "trust,ui",
                outside="refused",
            )
            self.assertEqual([lens["name"] for lens in plan["lenses"]], ["trust", "ui"])
            self.assertFalse(plan["outside_reviewers"]["eligible"])

    def test_an_incomplete_listing_keeps_the_path_lenses(self):
        # The unlisted files may be the UI or latency ones.
        plan = self.plan("local", 20, [("docs/x.md", [])], complete=False)
        lenses = {lens["name"]: lens["reason"] for lens in plan["lenses"]}
        self.assertEqual(lenses["ui"], "file listing is incomplete")
        self.assertEqual(lenses["latency"], "file listing is incomplete")
        plan = self.plan("local", 20, [("docs/x.md", [])])
        self.assertNotIn("ui", {lens["name"] for lens in plan["lenses"]})

    def test_an_incomplete_listing_is_sized_as_large(self):
        # Its line count covers only the listed files.
        plan = self.plan(
            "local", 10, [("src/lib.rs", ["rust"])], outside="allowed", complete=False
        )
        self.assertEqual(plan["reviewers"], 4)
        self.assertTrue(plan["extra_round"])
        self.assertEqual(
            plan["outside_reviewers"],
            dict(eligible=True, reason="file listing is incomplete"),
        )
