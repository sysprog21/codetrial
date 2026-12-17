#!/usr/bin/env python3
"""Contract tests for the scripts the agent skills under .claude/skills run.

The sweeps read GitHub through `gh`, so each case serves them one GraphQL page
from a fake `gh` and asserts on the lists they print. The reference checker runs
in a scratch repository whose Makefile, workflow and skills are written here, so
a case names exactly what resolves and what does not.
"""

import contextlib
import fnmatch
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path


SPEC = importlib.util.spec_from_file_location(
    "support", Path(__file__).with_name("support.py")
)
support = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(support)

ROOT = support.ROOT
SKILLS = ROOT / ".claude" / "skills"
ISSUE_SWEEP = SKILLS / "codetrial-triage" / "issue-sweep.sh"
PR_SWEEP = SKILLS / "codetrial-triage" / "pr-sweep.sh"
SKILL_REFS = ROOT / "scripts" / "check-skill-refs.py"
REVIEW_PICK = SKILLS / "codetrial-triage" / "review-pick.sh"
TRIAGE_RUN = SKILLS / "codetrial-triage" / "triage-run.sh"
REVIEW_FINISH = SKILLS / "codetrial-triage" / "review-finish.sh"
APPLY_ACTIONS = SKILLS / "codetrial-triage" / "apply-pr-actions.sh"
POST_SIMILAR = SKILLS / "codetrial-triage" / "post-similar.sh"
CI_CACHED = SKILLS / "codetrial-verify" / "ci-cached.sh"
EXPERIENCE_CLOSE = SKILLS / "codetrial-review" / "experience-close.sh"
FEEDBACK_BUNDLE = SKILLS / "codetrial-contribute" / "feedback-bundle.sh"
REVIEW_BRIEF = SKILLS / "codetrial-triage" / "review-brief.sh"

# A gh that fails every call, so only a script's own check can refuse first.
FAKE_GH_FAILS = "#!/bin/sh\nexit 1\n"

# The viewer and the one account with push access. The sweeps ask `gh` for
# both before the GraphQL page; the runs listing is empty, so no PR is held.
FAKE_GH = support.stub("skill-scripts/gh.sh")
FAKE_GH_PAGE_SIZE = support.stub("skill-scripts/gh-page-size.sh")

# Enough prose and a pasted --version line that no lint fires unless a case
# asks for it.
FILLER = (
    "\n\ncodetrial 0.1.0 (abc1234), and enough words that the body is not "
    "taken for an empty one."
)


def ago(days):
    moment = datetime.now(timezone.utc) - timedelta(days=days)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


REFINE_TEXT = (SKILLS / "codetrial-triage" / "refine.md").read_text()


def reminder(id, days=1):
    """A refine.md reminder from the viewer, as the sweep reads it."""
    return comment("viewer", days, REFINE_TEXT) | {"id": id}


def comment(login, days, body="Please post the `--version` line."):
    return {
        "author": {"__typename": "User", "login": login},
        "authorAssociation": "MEMBER" if login == "maint" else "NONE",
        "createdAt": ago(days),
        "body": body,
    }


def issue(number, body, **fields):
    node = {
        "number": number,
        "title": f"Interview stalls in case {number}",
        "body": body,
        "createdAt": ago(30),
        "authorAssociation": "NONE",
        "author": {"login": "reporter"},
        "issueType": {"name": "Bug"},
        "userContentEdits": {"totalCount": 0, "nodes": []},
        "assignees": {"totalCount": 0, "nodes": []},
        "assigned": {"totalCount": 0, "nodes": []},
        "comments": {"totalCount": 0, "nodes": []},
        "timelineItems": {"totalCount": 0, "nodes": []},
    }
    return node | fields


def listed(*nodes):
    return {"totalCount": len(nodes), "nodes": list(nodes)}


def checked(*runs):
    """A head pushed ten days ago whose check runs ended as (name, conclusion).

    A conclusion of None is a run still in progress.
    """
    return {
        "nodes": [
            {
                "commit": {
                    "committedDate": ago(10),
                    "checkSuites": {"nodes": [{"createdAt": ago(10)}]},
                    "statusCheckRollup": {
                        "contexts": {
                            "nodes": [
                                {
                                    "__typename": "CheckRun",
                                    "databaseId": index,
                                    "name": name,
                                    "status": "IN_PROGRESS"
                                    if conclusion is None
                                    else "COMPLETED",
                                    "conclusion": conclusion,
                                }
                                for index, (name, conclusion) in enumerate(runs)
                            ]
                        }
                    },
                }
            }
        ]
    }


def pull(number, **fields):
    node = {
        "number": number,
        "title": f"Fix case {number}",
        "isDraft": False,
        "authorAssociation": "CONTRIBUTOR",
        "headRefOid": f"head{number}",
        "mergeable": "MERGEABLE",
        "baseRefName": "main",
        "updatedAt": ago(1),
        "headRefName": "topic",
        "headRepository": {"nameWithOwner": "contributor/codetrial"},
        "author": {"login": "contributor"},
        "closingIssuesReferences": listed(),
        "files": listed(),
        # The head was pushed ten days ago, which dates every request.
        "commits": checked(),
        "reviews": listed(),
        "comments": listed(),
        "reviewThreads": listed(),
        "timelineItems": {"nodes": []},
    }
    return node | fields


def review(login, state, days, body="", oid="head1"):
    return {
        "id": f"R_{login}",
        "author": {"__typename": "User", "login": login},
        "authorAssociation": "MEMBER",
        "state": state,
        "submittedAt": ago(days),
        "isMinimized": False,
        "body": body,
        "commit": {"oid": oid},
        "comments": {"totalCount": 0},
    }


def request(node_id, days, body):
    return {
        "id": node_id,
        "author": {"__typename": "User", "login": "maint"},
        "authorAssociation": "MEMBER",
        "createdAt": ago(days),
        "isMinimized": False,
        "body": body,
    }


FIXED = (
    (pathlib.Path(__file__).parent.parent / ".claude/skills/codetrial-triage/rebase.md")
    .read_text(encoding="utf-8")
    .strip()
)


GREEN = checked(("check", "SUCCESS"), ("gates (rust)", "SUCCESS"))


def thread(kind="User", login="maint"):
    return {
        "id": f"T_{login}",
        "isResolved": False,
        "isOutdated": False,
        "path": "web/runners.js",
        "comments": {"nodes": [{"author": {"__typename": kind, "login": login}}]},
    }


def run_fake(script, args, fake_gh, files, cwd=None, env=(), path=None):
    """Run a skill script against a fake gh, with files it or the fake reads."""
    with tempfile.TemporaryDirectory() as scratch:
        scratch = Path(scratch)
        (scratch / "bin").mkdir()
        support.write_executable(scratch / "bin" / "gh", fake_gh)
        paths = {}
        for variable, content in files.items():
            paths[variable] = scratch / variable.lower()
            paths[variable].write_text(content)
        # An argument "$NAME" is the path of the file given as NAME.
        args = [str(paths[a[1:]]) if str(a).startswith("$") else str(a) for a in args]
        return subprocess.run(
            ["sh", str(script), *args],
            cwd=cwd,
            capture_output=True,
            text=True,
            env=os.environ
            | {
                "PATH": f"{scratch / 'bin'}:{path + ':' if path else ''}{os.environ['PATH']}"
            }
            | {k: str(v) for k, v in paths.items()}
            | dict(env),
        )


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class SweepCase(unittest.TestCase):
    def sweep(self, script, page, previous=None, runs=(), again=(), env=(), diffs=None):
        files = {
            "FAKE_PAGE": json.dumps({"data": page}),
            # gh applies --jq itself, so the fake prints one object per run.
            "FAKE_RUNS": "".join(json.dumps(run) + "\n" for run in runs),
            "FAKE_AGAIN": json.dumps(list(again)),
        }
        args = ["sysprog21/codetrial"]
        # ci-failure.sh as the PR sweep runs it: a PR in $STALE is a stale base.
        files["PR_SWEEP_CI"] = (
            'case " $STALE " in *" $1 "*) s=true ;; *) s=false ;; esac\n'
            'printf \'{"pr":%s,"head":"%s","stale_base":%s}\\n\' '
            '"$1" "${STALE_HEAD:-head$1}" "$s"\n'
        )
        if diffs is not None:
            files["FAKE_DIFFS"] = json.dumps(diffs)
        if previous is not None:
            files["PREVIOUS"] = json.dumps(previous)
            args += ["7", "$PREVIOUS"]
        result = run_fake(script, args, FAKE_GH, files, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)


class IssueSweepTests(SweepCase):
    def run_issues(self, *issues):
        page = {
            "repository": {
                "issues": {"pageInfo": {"hasNextPage": False}, "nodes": list(issues)}
            }
        }
        return self.sweep(ISSUE_SWEEP, page)

    def gaps(self, body):
        lint = self.run_issues(issue(1, body))["lint"]
        return lint[0]["gaps"] if lint else []

    def test_the_sweep_asks_for_pages_github_answers(self):
        page = {
            "repository": {
                "issues": {
                    "pageInfo": {"hasNextPage": False},
                    "nodes": [issue(1, "Body" + FILLER)],
                }
            }
        }
        result = run_fake(
            ISSUE_SWEEP,
            ["sysprog21/codetrial"],
            FAKE_GH_PAGE_SIZE,
            {"FAKE_PAGE": json.dumps({"data": page})},
            env={"FAKE_MAX_PAGE": "4"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["maintainers_known"], True)

    def test_heading_followed_by_a_higher_level_one_is_an_empty_section(self):
        self.assertIn(
            "empty_section", self.gaps("## Steps\n# Environment\nmacOS" + FILLER)
        )

    def test_heading_followed_by_its_own_subsection_is_not_empty(self):
        self.assertEqual(self.gaps("## Steps\n### First\nOpen the lobby." + FILLER), [])

    def test_comments_in_a_fenced_shell_session_are_not_headings(self):
        body = "## Steps\n```sh\n# start it\n# then\n```\nOpen the lobby."
        self.assertEqual(self.gaps(body + FILLER), [])

    def test_a_shorter_fence_inside_a_longer_one_does_not_close_it(self):
        body = "## Steps\n````md\n```\n# not a heading\n# nor this\n````\nOpen it."
        self.assertEqual(self.gaps(body + FILLER), [])

    def test_heading_on_the_last_line_is_an_empty_section(self):
        self.assertIn(
            "empty_section", self.gaps("## Steps\nOpen it." + FILLER + "\n## Logs")
        )

    def test_uppercase_hash_counts_as_a_revision(self):
        body = "Seen on build DEADBEEF1 after the reconnect, with enough prose here."
        self.assertNotIn("no_revision", self.gaps(body))

    def test_bug_without_a_revision_is_flagged(self):
        body = "The interview stalls after reconnecting, every time, on two machines."
        self.assertIn("no_revision", self.gaps(body))

    def test_unanswered_question_is_waiting(self):
        swept = self.run_issues(
            issue(1, "Body" + FILLER, comments=listed(comment("maint", 10)))
        )
        self.assertEqual([entry["issue"] for entry in swept["waiting"]], [1])

    def test_an_issue_handed_to_another_contributor_is_not_overdue_for_its_reporter(
        self,
    ):
        swept = self.run_issues(
            issue(
                1,
                "Body" + FILLER,
                assignees=listed({"login": "taker"}),
                comments=listed(comment("maint", 10, "You are assigned.")),
            ),
            issue(2, "Body" + FILLER, comments=listed(comment("maint", 10))),
            issue(
                3,
                "Body" + FILLER,
                assignees=listed({"login": "taker"}, {"login": "reporter"}),
                comments=listed(comment("maint", 10)),
            ),
        )
        entries = {e["issue"]: e for e in swept["waiting"]}
        self.assertTrue(entries[1]["handed_over"])
        self.assertFalse(entries[1]["overdue"])
        self.assertFalse(entries[2]["handed_over"])
        self.assertTrue(entries[2]["overdue"])
        self.assertFalse(entries[3]["handed_over"])
        self.assertTrue(entries[3]["overdue"])

    def test_reporter_edit_hidden_by_a_later_maintainer_edit_still_answers(self):
        edits = listed(
            {"editedAt": ago(2), "editor": {"login": "maint"}},
            {"editedAt": ago(5), "editor": {"login": "reporter"}},
        )
        swept = self.run_issues(
            issue(
                1,
                "Body" + FILLER,
                comments=listed(comment("maint", 10)),
                userContentEdits=edits,
            )
        )
        self.assertEqual(swept["waiting"], [])

    def test_idle_days_is_unknown_when_no_act_of_the_assignee_was_read(self):
        swept = self.run_issues(
            issue(
                1,
                "Body" + FILLER,
                assignees=listed({"login": "student"}),
                comments=listed(comment("maint", 10, "Assigned to you.")),
            )
        )
        [claim] = swept["claimed"]
        self.assertIsNone(claim["idle_days"])
        self.assertIsNone(claim["checked_at"])
        self.assertIsNone(claim["stale"])

    def test_an_open_pr_that_closes_the_issue_is_named_on_its_entry(self):
        here = {"nameWithOwner": "sysprog21/codetrial"}
        fork = {"nameWithOwner": "someone/codetrial"}
        closing = {
            "nodes": [
                {"number": 7, "repository": here},
                {"number": 9, "repository": fork},
            ]
        }
        swept = self.run_issues(
            issue(1, "Body" + FILLER, closedByPullRequestsReferences=closing),
            issue(2, "Body" + FILLER, comments=listed(comment("maint", 10))),
            issue(
                3,
                "Body" + FILLER,
                comments=listed(comment("maint", 10)),
                closedByPullRequestsReferences=closing,
            ),
        )
        self.assertEqual(
            {e["issue"]: e["closing_prs"] for e in swept["unanswered"]}, {1: [7]}
        )
        self.assertEqual(
            {e["issue"]: e["closing_prs"] for e in swept["waiting"]}, {2: [], 3: [7]}
        )

    def test_more_closing_prs_than_read_marks_the_issue_truncated(self):
        closing = {"totalCount": 11, "nodes": []}
        swept = self.run_issues(
            issue(1, "Body" + FILLER, closedByPullRequestsReferences=closing)
        )
        self.assertEqual(swept["truncated"], [1])

    def test_more_body_edits_than_read_marks_the_issue_truncated(self):
        edits = {"totalCount": 21, "nodes": []}
        swept = self.run_issues(issue(1, "Body" + FILLER, userContentEdits=edits))
        self.assertEqual(swept["truncated"], [1])


class PrSweepTests(SweepCase):
    def run_pulls(self, *pulls, **options):
        page = {
            "repository": {
                "defaultBranchRef": {"name": "main"},
                "pullRequests": {
                    "pageInfo": {"hasNextPage": False},
                    "nodes": list(pulls),
                },
            }
        }
        return self.sweep(PR_SWEEP, page, **options)

    def grades(self, *pulls):
        return {
            entry["pr"]: entry["grade"] for entry in self.run_pulls(*pulls)["status"]
        }

    def test_status_ranks_by_size_and_splits_out_tests(self):
        files = listed(
            {"path": "web/runners.js", "additions": 2, "deletions": 1},
            {"path": "tests/browser/runners.test.js", "additions": 40, "deletions": 0},
        )
        swept = self.run_pulls(
            pull(1, additions=90, deletions=10, commits=GREEN),
            pull(2, additions=42, deletions=1, files=files, commits=GREEN),
        )
        self.assertEqual([entry["pr"] for entry in swept["status"]], [2, 1])
        self.assertEqual(
            swept["status"][0]["size"], {"total": 43, "source": 3, "tests": 40}
        )

    def test_grade_follows_what_github_records(self):
        cases = {
            "high": pull(1, commits=GREEN),
            "low": pull(2, commits=checked(("gates (rust)", "FAILURE"))),
            "blocked": pull(
                3,
                commits=GREEN,
                mergeable="CONFLICTING",
                reviewThreads=listed(thread()),
            ),
            "medium": pull(4, commits=checked(("check", "SUCCESS"))),
            "medium-high": pull(5, commits=GREEN, reviewDecision="CHANGES_REQUESTED"),
        }
        grades = self.grades(*cases.values())
        for grade, node in cases.items():
            with self.subTest(grade=grade):
                self.assertEqual(grades[node["number"]], grade)

    def test_waits_on_names_whose_move_it_is_and_review_queues_the_maintainers(self):
        cases = {
            1: (pull(1, commits=GREEN), "maintainer"),
            2: (pull(2, commits=checked(("gates (rust)", "FAILURE"))), "author"),
            3: (pull(3, commits=checked(("gates (rust)", None))), "ci"),
            4: (
                pull(
                    4,
                    commits=checked(
                        ("gates (rust)", "SUCCESS"), ("check", "ACTION_REQUIRED")
                    ),
                ),
                "approval",
            ),
            # The author pushed past the changes request: a re-review is owed.
            5: (
                pull(5, commits=GREEN, reviewDecision="CHANGES_REQUESTED"),
                "maintainer",
            ),
            6: (pull(6, commits=GREEN, reviewThreads=listed(thread())), "author"),
            7: (pull(7, commits=GREEN, isDraft=True), "author"),
            8: (pull(8, commits=GREEN, mergeable="CONFLICTING"), "author"),
            9: (pull(9, commits=checked(("check", "SUCCESS"))), "author"),
            12: (pull(12, commits=GREEN, author={"login": "viewer"}), "maintainer"),
            10: (pull(10, commits=GREEN, mergeable="UNKNOWN"), "ci"),
            # A held run outranks the conflict: nothing runs until approved.
            11: (
                pull(
                    11,
                    mergeable="CONFLICTING",
                    commits=checked(("check", "ACTION_REQUIRED")),
                ),
                "approval",
            ),
        }
        swept = self.run_pulls(
            *(node for node, _ in cases.values()),
            env={"PR_SWEEP_RETRY_DELAY": "0"},
        )
        self.assertEqual(
            {entry["pr"]: entry["waits_on"] for entry in swept["status"]},
            {number: who for number, (_, who) in cases.items()},
        )
        # The viewer's own PR waits on nobody else's review.
        self.assertEqual(sorted(swept["review"]), [1, 5])

    def test_a_stale_base_is_asked_to_rebase_under_the_conflicting_limits(self):
        failing = checked(("gates (portable)", "FAILURE"), ("check", "FAILURE"))
        swept = self.run_pulls(
            pull(1, commits=failing),
            # ci-failure.sh says its failure is its own.
            pull(2, commits=failing),
            pull(
                3, commits=failing, comments=listed(request("C3", 1, "Rebase, please."))
            ),
            pull(4, commits=failing, baseRefName="feature"),
            pull(5, commits=failing, isDraft=True),
            pull(6, commits=failing, author={"login": "viewer"}),
            pull(7, commits=failing, comments={"totalCount": 101, "nodes": []}),
            # Already listed for its conflict, so asked once.
            pull(8, commits=failing, mergeable="CONFLICTING"),
            # Green: nothing to rebase for.
            pull(9, commits=GREEN),
            env={"STALE": "1 3 4 5 6 7 8 9"},
        )
        self.assertEqual(
            sorted((entry["pr"], entry["reason"]) for entry in swept["rebase"]),
            [(1, "stale_base"), (8, "conflicts")],
        )

    def test_a_job_main_also_fails_stays_the_authors_and_says_so(self):
        # The lane runs several gates, so a shared name is not a shared cause.
        swept = self.run_pulls(
            pull(1, commits=checked(("gates (rust)", "FAILURE"), ("check", "FAILURE"))),
            env={"FAKE_MAIN_FAILED": json.dumps(["gates (rust)", "check"])},
        )
        [entry] = swept["status"]
        self.assertEqual(entry["waits_on"], "author")
        self.assertIn(
            "failing: check, gates (rust); main also fails check, gates (rust)",
            entry["why"],
        )
        self.assertEqual(swept["review"], [])

    def test_a_failed_diagnosis_never_asks_for_a_rebase(self):
        failing = checked(("gates (portable)", "FAILURE"))
        cases = {
            # Says stale, then exits non-zero: not trusted.
            "exit": 'echo \'{"pr":1,"head":"head1","stale_base":true}\'; exit 1\n',
            # Answers for another PR.
            "other pr": 'echo \'{"pr":2,"head":"head1","stale_base":true}\'\n',
            # Diagnosed a head pushed after the sweep read this one.
            "other head": 'echo \'{"pr":1,"head":"later","stale_base":true}\'\n',
        }
        for name, stub in cases.items():
            with self.subTest(name):
                page = {
                    "repository": {
                        "defaultBranchRef": {"name": "main"},
                        "pullRequests": {
                            "pageInfo": {"hasNextPage": False},
                            "nodes": [pull(1, commits=failing)],
                        },
                    }
                }
                files = {
                    "FAKE_PAGE": json.dumps({"data": page}),
                    "FAKE_RUNS": "",
                    "FAKE_AGAIN": "[]",
                    "PR_SWEEP_CI": stub,
                }
                result = run_fake(PR_SWEEP, ["sysprog21/codetrial"], FAKE_GH, files)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["rebase"], [])

    def test_moved_names_a_change_of_whose_move_it_is(self):
        node = pull(1, commits=GREEN)
        first = self.run_pulls(node)
        earlier = first | {
            "status": [entry | {"waits_on": "author"} for entry in first["status"]]
        }
        swept = self.run_pulls(node, previous=earlier)
        self.assertEqual(
            swept["moved"],
            [{"pr": 1, "changed": {"waits_on": ["author", "maintainer"]}}],
        )

    def test_refs_only_lists_issues_the_merge_leaves_open(self):
        asker = request("C1", 1, "Make the last line `Closes #7`.")
        outsider = comment("student", 1, "Closes #8 would be better.") | {
            "id": "C2",
            "isMinimized": False,
        }
        swept = self.run_pulls(
            pull(1, commits=GREEN, body="Shows the camera.\n\nRefs #141"),
            # It closes #5, so its Refs #6 stands (CONTRIBUTING.md).
            pull(
                2,
                commits=GREEN,
                body="Refs #6",
                closingIssuesReferences=listed({"number": 5}),
            ),
            pull(3, commits=GREEN, body="Refs: #7", comments=listed(asker)),
            pull(4, commits=GREEN, body="Refs #8", comments=listed(outsider)),
            # Asked about #70, which is not #7.
            pull(
                5,
                commits=GREEN,
                body="Refs #7",
                comments=listed(request("C3", 1, "Closes #70")),
            ),
            pull(6, commits=GREEN, body=None),
            pull(
                7,
                commits=GREEN,
                body="Refs sysprog21/codetrial#9\n"
                "Refs https://github.com/sysprog21/codetrial/issues/10",
                comments=listed(
                    request(
                        "C4",
                        1,
                        "Fixes https://github.com/sysprog21/codetrial/issues/10",
                    )
                ),
            ),
            pull(8, commits=GREEN, body="Refs #11, #12 and #13"),
            # The form the log prefers counts as a request as much as Closes.
            pull(
                9,
                commits=GREEN,
                body="Refs #14",
                comments=listed(request("C5", 1, "Make the last line `Close #14`.")),
            ),
        )
        self.assertEqual(
            swept["refs_only"],
            [
                {"pr": 1, "issue": 141, "asked": False},
                {"pr": 3, "issue": 7, "asked": True},
                {"pr": 4, "issue": 8, "asked": False},
                {"pr": 5, "issue": 7, "asked": False},
                {"pr": 7, "issue": 9, "asked": False},
                {"pr": 7, "issue": 10, "asked": True},
                {"pr": 8, "issue": 11, "asked": False},
                {"pr": 8, "issue": 12, "asked": False},
                {"pr": 8, "issue": 13, "asked": False},
                {"pr": 9, "issue": 14, "asked": True},
            ],
        )

    def test_human_thread_lowers_the_grade_and_a_bot_thread_only_to_medium(self):
        grades = self.grades(
            pull(1, commits=GREEN, reviewThreads=listed(thread())),
            pull(2, commits=GREEN, reviewThreads=listed(thread("Bot", "cubic-dev-ai"))),
        )
        self.assertEqual(grades, {1: "low", 2: "medium"})

    def test_a_review_whose_threads_are_all_settled_is_hidden_as_resolved(self):
        def mine(rid, state="COMMENTED", kind="User", body="", count=1):
            return review("maint", state, 1, body) | {
                "id": rid,
                "author": {"__typename": kind, "login": "maint"},
                "comments": {"totalCount": count},
            }

        def thread_of(*rids, resolved=False, outdated=False, total=None):
            nodes = [
                {"author": {"login": "maint"}, "pullRequestReview": {"id": r}}
                for r in rids
            ]
            return {
                "id": "T_" + "_".join(rids),
                "isResolved": resolved,
                "isOutdated": outdated,
                "path": "a.js",
                "comments": {"totalCount": total or len(nodes), "nodes": nodes},
            }

        reviews = [
            mine("R_bot", kind="Bot", body="summary"),
            mine("R_out"),
            mine("R_text", body="please look"),
            mine("R_open"),
            mine("R_cr", state="CHANGES_REQUESTED"),
            mine("R_split", count=2),
            mine("R_none", count=0),
        ]
        threads = [
            thread_of("R_bot", resolved=True),
            thread_of("R_out", outdated=True),
            thread_of("R_text", resolved=True),
            thread_of("R_open"),
            thread_of("R_cr", resolved=True),
            thread_of("R_split", resolved=True),
            thread_of("R_split"),
        ]
        swept = self.run_pulls(
            pull(1, reviews=listed(*reviews), reviewThreads=listed(*threads)),
            pull(
                2,
                reviews=listed(mine("R_long")),
                reviewThreads=listed(thread_of("R_long", resolved=True, total=21)),
            ),
        )
        self.assertEqual(
            [(h["pr"], h["id"]) for h in swept["hide_resolved"]],
            [(1, "R_bot"), (1, "R_out")],
        )

    def test_a_refine_comment_is_stale_once_no_thread_is_open(self):
        text = (SKILLS / "codetrial-triage" / "refine.md").read_text()
        mine = comment("viewer", 1, text) | {"id": "IC_mine"}
        theirs = comment("maint", 1, text) | {"id": "IC_theirs"}
        other = comment("viewer", 1, "Thanks!") | {"id": "IC_other"}
        comments = listed(mine, theirs, other)
        settled = listed(thread() | {"isResolved": True})
        swept = self.run_pulls(
            pull(1, comments=comments, reviewThreads=settled),
            pull(2, comments=comments, reviewThreads=listed(thread())),
        )
        self.assertEqual(
            swept["refine_stale"], [{"pr": 1, "id": "IC_mine", "why": "settled"}]
        )

    def test_only_the_newest_refine_comment_stands_while_a_thread_is_open(self):
        first, second, third = reminder("IC_1"), reminder("IC_2"), reminder("IC_3")
        swept = self.run_pulls(
            pull(
                1,
                comments=listed(first, second, third),
                reviewThreads=listed(thread()),
            )
        )
        self.assertEqual(
            swept["refine_stale"],
            [
                {"pr": 1, "id": "IC_1", "why": "superseded"},
                {"pr": 1, "id": "IC_2", "why": "superseded"},
            ],
        )

    def test_the_newest_refine_comment_is_chosen_by_time_not_by_list_position(self):
        newest, oldest = reminder("IC_new", 1), reminder("IC_old", 5)
        swept = self.run_pulls(
            pull(
                1,
                comments=listed(newest, oldest),
                reviewThreads=listed(thread()),
            )
        )
        self.assertEqual(
            swept["refine_stale"], [{"pr": 1, "id": "IC_old", "why": "superseded"}]
        )

    def test_one_refine_comment_stands_while_a_thread_is_open(self):
        only = reminder("IC_1")
        swept = self.run_pulls(
            pull(1, comments=listed(only), reviewThreads=listed(thread()))
        )
        self.assertEqual(swept["refine_stale"], [])

    def test_every_refine_comment_goes_once_all_threads_are_resolved(self):
        one, two = reminder("IC_1"), reminder("IC_2")
        swept = self.run_pulls(
            pull(
                1,
                comments=listed(one, two),
                reviewThreads=listed(thread() | {"isResolved": True}),
            )
        )
        self.assertEqual(
            [(r["id"], r["why"]) for r in swept["refine_stale"]],
            [("IC_1", "settled"), ("IC_2", "settled")],
        )

    def test_a_thread_the_author_opened_is_not_a_reviewer_thread(self):
        grades = self.grades(
            pull(1, commits=GREEN, reviewThreads=listed(thread(login="contributor")))
        )
        self.assertEqual(grades, {1: "high"})

    def test_a_failure_rerun_green_is_not_failing(self):
        rerun = checked(
            ("gates (rust)", "FAILURE"),
            ("gates (rust)", "SUCCESS"),
            ("check", "SUCCESS"),
        )
        self.assertEqual(self.grades(pull(1, commits=rerun)), {1: "high"})

    def test_a_failing_status_is_not_hidden_by_a_check_run_of_its_name(self):
        commits = checked(("lint", "SUCCESS"), ("gates (rust)", "SUCCESS"))
        contexts = commits["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]
        contexts["nodes"].append(
            {"__typename": "StatusContext", "context": "lint", "state": "ERROR"}
        )
        swept = self.run_pulls(pull(1, commits=commits))
        entry = swept["status"][0]
        self.assertEqual(
            (entry["checks"]["failing"], entry["grade"]), (["lint"], "low")
        )

    def test_a_pr_past_100_reviews_is_not_graded_as_fully_read(self):
        swept = self.run_pulls(
            pull(1, commits=GREEN, reviews={"totalCount": 101, "nodes": []})
        )
        entry = swept["status"][0]
        self.assertEqual(entry["grade"], "medium")
        self.assertIn("more than 100 reviews or threads, not all read", entry["why"])

    def test_a_held_run_is_not_a_failure(self):
        grades = self.grades(
            pull(
                1,
                commits=checked(
                    ("gates (rust)", "SUCCESS"), ("check", "ACTION_REQUIRED")
                ),
            )
        )
        self.assertEqual(grades, {1: "medium"})

    def test_problem_files_named_with_test_inside_a_word_are_source(self):
        files = listed(
            {
                "path": "web/problems/tightest-channel-spacing.json",
                "additions": 30,
                "deletions": 0,
            },
            {"path": "tests/test_gen_problems.py", "additions": 5, "deletions": 0},
            {"path": "web/lib.test.js", "additions": 4, "deletions": 0},
        )
        swept = self.run_pulls(pull(1, additions=39, deletions=0, files=files))
        self.assertEqual(
            swept["status"][0]["size"], {"total": 39, "source": 30, "tests": 9}
        )

    def test_one_approval_does_not_hide_another_maintainers_request(self):
        reviews = listed(
            review("maint", "CHANGES_REQUESTED", 3, "Fix the null case."),
            review("viewer", "APPROVED", 1),
        )
        grades = self.grades(
            pull(1, commits=GREEN, reviews=reviews, reviewDecision="CHANGES_REQUESTED")
        )
        self.assertEqual(grades, {1: "blocked"})

    def test_only_a_request_that_opens_with_rebase_is_a_rebase(self):
        def asked(number, body):
            request = review("maint", "CHANGES_REQUESTED", 1, body, f"head{number}")
            return pull(
                number,
                commits=GREEN,
                reviewDecision="CHANGES_REQUESTED",
                reviews=listed(request),
            )

        grades = self.grades(
            asked(1, FIXED), asked(2, "Fix the null dereference; no rebase is needed.")
        )
        self.assertEqual(grades, {1: "medium", 2: "blocked"})

    def test_adding_a_failing_check_never_raises_a_blocked_grade(self):
        grades = self.grades(
            pull(
                1,
                commits=checked(("gates (rust)", "FAILURE")),
                mergeable="CONFLICTING",
                reviewThreads=listed(thread()),
            )
        )
        self.assertEqual(grades, {1: "blocked"})

    def test_a_run_waiting_for_approval_with_no_check_run_is_held(self):
        run = {
            "id": 1,
            "name": "check",
            "head_sha": "head1",
            "head_branch": "topic",
            "head_repo": "contributor/codetrial",
            "actor": "contributor",
        }
        swept = self.run_pulls(pull(1, commits=GREEN), runs=[run])
        entry = swept["status"][0]
        self.assertEqual(
            (entry["checks"]["held"], entry["grade"]), (["check"], "medium")
        )

    def test_previous_sweep_reports_only_what_moved_and_what_left(self):
        first = self.run_pulls(
            pull(1, commits=GREEN), pull(2, commits=GREEN), pull(9, commits=GREEN)
        )
        swept = self.run_pulls(
            pull(1, commits=GREEN),
            pull(2, commits=GREEN, mergeable="CONFLICTING"),
            previous=first,
        )
        self.assertEqual(
            swept["moved"],
            [
                {
                    "pr": 2,
                    "changed": {
                        "mergeable": ["MERGEABLE", "CONFLICTING"],
                        "grade": ["high", "medium"],
                        "waits_on": ["maintainer", "author"],
                    },
                }
            ],
        )
        self.assertEqual(swept["gone"], [{"pr": 9, "state": "MERGED", "merge": "m9"}])

    def test_a_failed_lookup_marks_one_departed_pr_and_keeps_the_sweep(self):
        first = self.run_pulls(pull(1), pull(9), pull(404))
        swept = self.run_pulls(pull(1), previous=first)
        self.assertEqual(
            swept["gone"],
            [
                {"pr": 9, "state": "MERGED", "merge": "m9"},
                {"pr": 404, "state": "UNKNOWN"},
            ],
        )

    def test_a_check_finishing_moves_a_pr_even_when_its_grade_holds(self):
        waiting = checked(("gates (rust)", "SUCCESS"), ("check", None))
        decided = {"reviewDecision": "CHANGES_REQUESTED"}
        first = self.run_pulls(pull(1, commits=waiting, **decided))
        swept = self.run_pulls(pull(1, commits=GREEN, **decided), previous=first)
        self.assertEqual([entry["pr"] for entry in swept["moved"]], [1])
        # The grade holds; the move passes from CI to a re-review.
        self.assertEqual(list(swept["moved"][0]["changed"]), ["waits_on", "checks"])
        self.assertEqual(swept["moved"][0]["changed"]["waits_on"], ["ci", "maintainer"])

    def test_unknown_mergeability_is_asked_again_for_those_prs_only(self):
        swept = self.run_pulls(
            pull(1, commits=GREEN, mergeable="UNKNOWN"),
            pull(2, commits=GREEN),
            again=[{"number": 1, "mergeable": "CONFLICTING"}],
            env={"PR_SWEEP_RETRY_DELAY": "0"},
        )
        self.assertEqual(swept["unknown"], [])
        self.assertEqual(
            {entry["pr"]: entry["mergeable"] for entry in swept["status"]},
            {1: "CONFLICTING", 2: "MERGEABLE"},
        )

    def test_runs_awaiting_approval_on_old_heads_are_only_counted(self):
        def run(sha):
            return {
                "id": sha,
                "name": "check",
                "head_sha": sha,
                "head_branch": "topic",
                "head_repo": "contributor/codetrial",
                "actor": "contributor",
            }

        swept = self.run_pulls(pull(1, commits=GREEN), runs=[run("head1"), run("old")])
        self.assertEqual(
            ([entry["run"] for entry in swept["approve"]], swept["superseded"]),
            (["head1"], 1),
        )

    def test_failed_gates_line_matches_what_the_test_gate_prints(self):
        # ci-failure.sh reads the gate names from the last line test.sh prints
        # on failure; a change to that line has to break this test too.
        self.assertIn(
            'echo "failed gates:$failed"', (ROOT / "scripts" / "test.sh").read_text()
        )
        self.assertIn(
            'startswith("failed gates:")', (VERIFY / "ci-failure.sh").read_text()
        )

    def test_workflow_facts_the_review_checklist_states_still_hold(self):
        # codetrial-review's workflow rules say check.yml runs on pull_request
        # with contents: read, and that within check.yml only release has
        # contents: write, running on a push to main.
        workflow = (ROOT / ".github" / "workflows" / "check.yml").read_text()
        self.assertNotIn("pull_request_target", workflow)
        self.assertNotIn("workflow_run", workflow)
        self.assertNotIn("issue_comment", workflow)
        self.assertIn("\npermissions:\n  contents: read\n", workflow)
        self.assertEqual(workflow.count("contents: write"), 1)
        release = workflow[workflow.index("\n  release:\n") :]
        release = release[: release.index("steps:")]
        self.assertIn("contents: write", release)
        self.assertIn(
            "${{ !cancelled() && github.event_name == 'push'"
            " && github.ref == 'refs/heads/main'",
            release,
        )

    def test_desktop_workflow_publishes_from_main_or_a_tag_only(self):
        # desktop.yml also runs on pull_request, and a job's permissions
        # apply to a pull request from a branch of this repository, so the two
        # jobs granted contents: write each carry the guard that keeps a pull
        # request from publishing.
        workflow = (ROOT / ".github" / "workflows" / "desktop.yml").read_text()
        self.assertNotIn("pull_request_target", workflow)
        self.assertNotIn("workflow_run", workflow)
        self.assertIn("\npermissions:\n  contents: read\n", workflow)
        self.assertEqual(workflow.count("contents: write"), 2)
        for job, guard in (
            (
                "rolling",
                "if: github.event_name == 'push' && github.ref == 'refs/heads/main'",
            ),
            ("release", "if: startsWith(github.ref, 'refs/tags/desktop-v')"),
        ):
            with self.subTest(job=job):
                body = workflow[workflow.index(f"\n  {job}:\n") :]
                body = body[: body.index("steps:")]
                self.assertIn("contents: write", body)
                self.assertIn(guard, body)

    def test_review_memory_publisher_keeps_privileges_off_collection_and_prs(self):
        workflow = (ROOT / ".github/workflows/review-memory.yml").read_text()
        for event in ("pull_request", "workflow_run", "issue_comment"):
            self.assertNotIn(event, workflow)
        self.assertIn("  schedule:\n", workflow)
        self.assertIn("  workflow_dispatch:\n", workflow)
        self.assertIn("permissions:\n  contents: read", workflow)
        self.assertIn(
            "github.repository == 'sysprog21/codetrial' && github.ref == 'refs/heads/main'",
            workflow,
        )
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertEqual(workflow.count("contents: write"), 2)
        prepare = workflow.split("\n  prepare:\n", 1)[1].split(
            "\n  review-memory-sign-checkpoint:", 1
        )[0]
        self.assertNotIn("id-token: write", prepare)
        self.assertNotIn("attestations: write", prepare)
        signer = workflow.split("\n  review-memory-sign-checkpoint:\n", 1)[1].split(
            "\n  publish:", 1
        )[0]
        self.assertNotIn("contents: write", signer)
        self.assertIn("id-token: write", signer)
        self.assertIn("publish-memory.py verify", signer)
        self.assertNotIn("publish-memory.py prepare", signer)
        self.assertNotIn("actions/cache", workflow)
        lines = workflow.splitlines()
        for number, line in enumerate(lines):
            if line.lstrip().startswith(("run:", "- run:")):
                indent = len(line) - len(line.lstrip())
                block = [line]
                for following in lines[number + 1 :]:
                    if following.strip() and (
                        len(following) - len(following.lstrip()) <= indent
                    ):
                        break
                    block.append(following)
                self.assertNotIn("${{", "\n".join(block), line)
        product = (ROOT / ".github/workflows/check.yml").read_text()
        self.assertIn(
            'gh api --paginate "repos/$GH_REPO/releases?per_page=100"', product
        )

    def test_hook_installer_prints_the_labels_conventions_explains(self):
        # codetrial-conventions tells an agent to read make hooks' output by
        # these labels, so renaming one has to move that text too.
        installer = (ROOT / "scripts" / "install-git-hooks.sh").read_text()
        for label in ("OK", "HOOK", "FOREIGN", "SHARED"):
            with self.subTest(label=label):
                self.assertIn(f"  {label} ", installer)

    def test_a_skipped_gates_lane_is_not_a_pass_and_a_skipped_shard_is_nothing(self):
        skipped = checked(("check", "SUCCESS"), ("gates (rust)", "SKIPPED"))
        shard = checked(
            ("check", "SUCCESS"),
            ("gates (rust)", "SUCCESS"),
            ("mutants (0)", "SKIPPED"),
        )
        swept = self.run_pulls(pull(1, commits=skipped), pull(2, commits=shard))
        status = {entry["pr"]: entry for entry in swept["status"]}
        self.assertEqual(status[1]["grade"], "medium")
        self.assertEqual(status[1]["checks"]["skipped"], ["gates (rust)"])
        self.assertEqual(
            status[1]["why"], ["no gates lane passed (skipped: gates (rust))"]
        )
        self.assertEqual((status[2]["grade"], status[2]["why"]), ("high", []))

    def test_an_approval_left_before_the_last_push_waits_on_a_re_review(self):
        old = review("maint", "APPROVED", 2, oid="older")
        here = review("maint", "APPROVED", 2, oid="head2")
        swept = self.run_pulls(
            pull(1, commits=GREEN, reviewDecision="APPROVED", reviews=listed(old)),
            pull(2, commits=GREEN, reviewDecision="APPROVED", reviews=listed(here)),
        )
        status = {entry["pr"]: entry for entry in swept["status"]}
        self.assertEqual(status[1]["grade"], "medium-high")
        self.assertEqual(status[1]["why"], ["approved before the last push"])
        self.assertEqual(status[1]["waits_on"], "maintainer")
        self.assertEqual((status[2]["grade"], status[2]["why"]), ("high", []))

    def test_waits_on_all_keeps_the_author_behind_a_pending_check(self):
        asked = review("maint", "CHANGES_REQUESTED", 1, "Handle the empty list.")
        node = pull(
            1,
            commits=checked(("gates (rust)", "SUCCESS"), ("check", None)),
            reviewDecision="CHANGES_REQUESTED",
            reviews=listed(asked),
        )
        entry = self.run_pulls(node)["status"][0]
        self.assertEqual(entry["waits_on"], "ci")
        self.assertEqual(entry["waits_on_all"], ["ci", "author"])
        # A gates lane still running is the CI's move, not the author's.
        running = self.run_pulls(
            pull(1, commits=checked(("check", "SUCCESS"), ("gates (rust)", None)))
        )["status"][0]
        self.assertEqual(running["waits_on_all"], ["ci"])
        self.assertEqual(running["grade"], "medium-high")
        self.assertEqual(
            self.run_pulls(pull(1, commits=GREEN))["status"][0]["waits_on_all"],
            ["maintainer"],
        )

    def test_the_viewer_and_a_maintainers_own_pr_are_named(self):
        swept = self.run_pulls(
            pull(1, author={"login": "maint"}), pull(2, author={"login": "contributor"})
        )
        self.assertEqual(swept["viewer"], "viewer")
        mine = {entry["pr"]: entry["author_is_maintainer"] for entry in swept["status"]}
        self.assertEqual(mine, {1: True, 2: False})

    def test_prerequisites_are_a_stacked_branch_or_a_stated_dependency(self):
        base = pull(
            1,
            headRefName="feature-a",
            headRepository={"nameWithOwner": "sysprog21/codetrial"},
        )
        stacked = pull(2, baseRefName="feature-a")
        stated = pull(3, body="Depends on #1 for the queue bound.")
        mention = pull(4, body="Unlike #1, this keeps the order, broken after #1.")
        swept = self.run_pulls(base, stacked, stated, mention)
        self.assertEqual(
            swept["prerequisites"],
            [
                {"pr": 2, "on": 1, "how": "stacked"},
                {"pr": 3, "on": 1, "how": "stated"},
            ],
        )

    def test_collide_pairs_prs_that_change_the_same_base_lines(self):
        def diff(old, new, start):
            return (
                "diff --git a/web/a.js b/web/a.js\n--- a/web/a.js\n+++ b/web/a.js\n"
                f"@@ -{start},3 +{start},3 @@ function walk(node) {{\n"
                f" keep\n-{old}\n+{new}\n keep\n"
            )

        shared = listed({"path": "web/a.js", "additions": 1, "deletions": 1})
        swept = self.run_pulls(
            pull(1, files=shared),
            pull(2, files=shared),
            pull(3, files=shared),
            pull(4, files=shared),
            diffs={
                "1": diff("a", "b", 10),
                "2": diff("a", "c", 10),
                "3": diff("x", "y", 40),
            },
        )
        self.assertEqual(
            swept["collide"],
            [
                {
                    "a": 1,
                    "b": 2,
                    "path": "web/a.js",
                    "lines": [[11, 11], [11, 11]],
                    "context": ["function walk(node) {"],
                }
            ],
        )
        self.assertEqual(swept["collide_unread"], [4])

    def test_a_binary_file_both_prs_change_collides_whole(self):
        # A name holding " b/" still splits right, since both halves match.
        binary = (
            "diff --git a/web/a b/logo.png b/web/a b/logo.png\n"
            "index 1..2 100644\nBinary files differ\n"
        )
        shared = listed({"path": "web/a b/logo.png", "additions": 0, "deletions": 0})
        swept = self.run_pulls(
            pull(1, files=shared),
            pull(2, files=shared),
            diffs={"1": binary, "2": binary},
        )
        self.assertEqual(
            [(c["a"], c["b"], c["path"]) for c in swept["collide"]],
            [(1, 2, "web/a b/logo.png")],
        )

    def test_a_rename_collides_under_its_new_name(self):
        # The diff --git line alone would split this name at its last " b/".
        rename = (
            "diff --git a/web/a b/old.js b/web/a b/new.js\nsimilarity index 100%\n"
            "rename from web/a b/old.js\nrename to web/a b/new.js\n"
        )
        shared = listed({"path": "web/a b/new.js", "additions": 0, "deletions": 0})
        swept = self.run_pulls(
            pull(1, files=shared),
            pull(2, files=shared),
            diffs={"1": rename, "2": rename},
        )
        self.assertEqual(
            [(c["a"], c["b"], c["path"]) for c in swept["collide"]],
            [(1, 2, "web/a b/new.js")],
        )

    def test_gates_prefix_matches_the_check_workflow_job_name(self):
        # The grade reads "no gates lane passed" from this prefix; renaming the
        # job in check.yml without the script would mark every PR as such.
        workflow = (ROOT / ".github" / "workflows" / "check.yml").read_text()
        self.assertIn("name: gates (", workflow)
        self.assertIn('startswith("gates (")', PR_SWEEP.read_text())

    def test_a_previous_file_that_is_not_one_sweep_is_refused(self):
        # An earlier sweep that failed while redirected leaves the file empty.
        for previous in (
            "",
            " \n\t",
            "null",
            "{}",
            "[]",
            "broken",
            "{}\n{}",
            '{"status": 1}',
            '{"status": {}}',
        ):
            with self.subTest(previous=previous):
                result = run_fake(
                    PR_SWEEP,
                    ["sysprog21/codetrial", "7", "$PREVIOUS"],
                    FAKE_GH_FAILS,
                    {"PREVIOUS": previous},
                )
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertIn("is not an earlier pr-sweep.sh output", result.stderr)

    def test_without_a_previous_sweep_moved_and_gone_are_null(self):
        swept = self.run_pulls(pull(1))
        self.assertIsNone(swept["moved"])
        self.assertIsNone(swept["gone"])

    def test_pr_with_no_commits_does_not_end_the_sweep(self):
        swept = self.run_pulls(pull(1, commits={"nodes": []}), pull(2))
        self.assertEqual([entry["number"] for entry in swept["prs"]], [1, 2])

    def test_conflicting_pr_without_a_request_is_asked_to_rebase(self):
        swept = self.run_pulls(pull(1, mergeable="CONFLICTING"))
        self.assertEqual(
            swept["rebase"],
            [{"pr": 1, "author": "contributor", "reason": "conflicts"}],
        )

    def test_a_later_rebase_review_does_not_withdraw_an_earlier_request(self):
        # The sweep posts the rebase request as the maintainer account, so it
        # lands after that account's own substantive request on the same head.
        work = review("maint", "CHANGES_REQUESTED", 5, "Handle the empty list.")
        rebase = review("maint", "CHANGES_REQUESTED", 1, FIXED) | {"id": "R_2"}
        node = pull(1, mergeable="CONFLICTING", reviews=listed(work, rebase))
        self.assertEqual(self.grades(node), {1: "blocked"})
        # An approval after both answers them.
        ok = review("maint", "APPROVED", 0) | {"id": "R_3"}
        node = pull(1, reviews=listed(work, rebase, ok))
        self.assertNotEqual(self.grades(node)[1], "blocked")

    def test_current_fixed_review_is_not_repeated_or_hidden(self):
        reviews = listed(review("maint", "CHANGES_REQUESTED", 5, FIXED))
        swept = self.run_pulls(pull(1, mergeable="CONFLICTING", reviews=reviews))
        self.assertEqual(swept["rebase"], [])
        self.assertEqual(swept["hide"], [])

    def test_current_fixed_comment_still_gets_the_review_and_is_hidden(self):
        swept = self.run_pulls(
            pull(1, mergeable="CONFLICTING", comments=listed(request("IC_1", 5, FIXED)))
        )
        self.assertEqual([entry["pr"] for entry in swept["rebase"]], [1])
        self.assertEqual([entry["id"] for entry in swept["hide"]], ["IC_1"])

    def test_a_request_the_author_pushed_past_is_outdated_once_the_branch_merges(self):
        onto = "Rebase onto latest `main` branch and resolve conflicts."
        old = review("maint", "CHANGES_REQUESTED", 20, FIXED, oid="old") | {
            "id": "R_old"
        }
        now = review("maint", "CHANGES_REQUESTED", 2, FIXED, oid="head2") | {
            "id": "R_now"
        }
        swept = self.run_pulls(
            # Pushed since: nothing is current, so every copy is outdated.
            pull(1, reviews=listed(old), comments=listed(request("IC_1", 15, onto))),
            # A request on the current head still stands.
            pull(2, reviews=listed(now)),
            # A conflict nobody can be asked about yet keeps its newest copy.
            pull(3, mergeable="CONFLICTING", isDraft=True, reviews=listed(old)),
        )
        hidden = {(h["pr"], h["id"]): h["why"] for h in swept["hide"]}
        self.assertEqual(hidden, {(1, "R_old"): "outdated", (1, "IC_1"): "outdated"})

    def test_a_dismissed_request_in_a_known_wording_is_hidden_as_outdated(self):
        dismissed = review("maint", "DISMISSED", 3, FIXED) | {"id": "R_dismissed"}
        inline = dismissed | {"id": "R_inline", "comments": {"totalCount": 1}}
        other = review("maint", "DISMISSED", 3, "Please also fix the docs") | {
            "id": "R_other"
        }
        swept = self.run_pulls(
            pull(1, reviews=listed(dismissed, inline, other)),
        )
        self.assertEqual(
            [(h["id"], h["kind"], h["why"]) for h in swept["hide"]],
            [("R_dismissed", "review", "outdated")],
        )

    def test_a_repeated_request_is_replaced_by_the_newest_and_says_it_is_repeated(self):
        copies = listed(request("IC_a", 8, FIXED), request("IC_b", 6, FIXED))
        swept = self.run_pulls(pull(1, mergeable="CONFLICTING", comments=copies))
        self.assertEqual(
            sorted((h["id"], h["kind"], h["why"], h["act"]) for h in swept["hide"]),
            [
                ("IC_a", "comment", "repeated", "hide"),
                ("IC_b", "comment", "repeated", "hide"),
            ],
        )
        # The viewer own repeated comment is the one a sweep may delete.
        mine = request("IC_mine", 8, FIXED) | {
            "author": {"__typename": "User", "login": "viewer"}
        }
        swept = self.run_pulls(
            pull(
                1,
                mergeable="CONFLICTING",
                comments=listed(mine, request("IC_b", 6, FIXED)),
            )
        )
        self.assertEqual(
            sorted((h["id"], h["act"]) for h in swept["hide"]),
            [("IC_b", "hide"), ("IC_mine", "delete")],
        )
        # On a merging branch the newest current copy stays and only older go.
        swept = self.run_pulls(
            pull(
                1,
                comments=listed(request("IC_a", 8, FIXED), request("IC_b", 6, FIXED)),
                commits=checked(),
            )
        )
        self.assertEqual(
            [(h["id"], h["why"]) for h in swept["hide"]],
            [("IC_a", "repeated")],
        )

    def test_earlier_copies_of_the_ci_wording_and_the_old_text_are_hidden(self):
        old = "Rebase latest `main` branch and resolve conflicts."
        ci = "Before asking someone to review, you MUST resolve any regressions flagged by GitHub Actions."
        reviews = listed(
            review("maint", "CHANGES_REQUESTED", 20, ci, oid="old") | {"id": "R_ci"}
        )
        comments = listed(request("IC_old", 10, old), request("IC_new", 1, FIXED))
        swept = self.run_pulls(pull(1, reviews=reviews, comments=comments))
        self.assertEqual(
            sorted(entry["id"] for entry in swept["hide"]), ["IC_old", "R_ci"]
        )

    def test_the_series_request_is_not_hidden_as_an_outdated_rebase(self):
        # A fixed rebase request is hidden once the author pushes, and hygiene.sh
        # would then ask again, one review per push (pulls.md).
        old = review("maint", "CHANGES_REQUESTED", 5, REWORK, oid="old")
        swept = self.run_pulls(pull(1, reviews=listed(old | {"id": "R_series"})))
        self.assertEqual((swept["hide"], swept["hide_ask"]), ([], []))

    def test_a_series_request_grades_like_a_changes_request_not_a_rebase(self):
        # It opens with the word Rebase, but the author has to rework the series,
        # so it is not the rebase-only request that grades medium.
        series = review("maint", "CHANGES_REQUESTED", 1, REWORK, oid="head1")
        plain = review("maint", "CHANGES_REQUESTED", 1, "Add a test.", oid="head2")
        swept = self.run_pulls(
            pull(1, reviews=listed(series)), pull(2, reviews=listed(plain))
        )
        got = {
            s["pr"]: (s["grade"], s["waits_on"], s["rework"]) for s in swept["status"]
        }
        self.assertEqual(got[1], ("blocked", "author", True))
        self.assertEqual(got[2], ("blocked", "author", False))

    def test_a_later_comment_never_hides_the_review_that_holds_the_request(self):
        reviews = listed(review("maint", "CHANGES_REQUESTED", 5, FIXED))
        comments = listed(request("IC_1", 1, FIXED))
        swept = self.run_pulls(
            pull(1, mergeable="CONFLICTING", reviews=reviews, comments=comments)
        )
        self.assertEqual(swept["rebase"], [])
        self.assertEqual([entry["id"] for entry in swept["hide"]], ["IC_1"])

    def test_current_hand_written_request_supersedes_an_older_fixed_one(self):
        comments = listed(
            request("IC_old", 20, FIXED),
            request("IC_new", 5, "Rebase latest `main` to pick up the zip fix."),
        )
        swept = self.run_pulls(pull(1, comments=comments))
        self.assertEqual([entry["id"] for entry in swept["hide"]], ["IC_old"])
        self.assertEqual(swept["hide_ask"], [])
        self.assertEqual(swept["rebase"], [])
        # Conflicting, it still gets the review, and the hand-written comment is
        # offered for hiding with its body rather than hidden.
        swept = self.run_pulls(pull(1, mergeable="CONFLICTING", comments=comments))
        self.assertEqual([entry["pr"] for entry in swept["rebase"]], [1])
        self.assertEqual([entry["id"] for entry in swept["hide"]], ["IC_old"])
        self.assertEqual([entry["id"] for entry in swept["hide_ask"]], ["IC_new"])


RELATED = SKILLS / "codetrial-contribute" / "related.sh"

# The viewer, one issue held by someone else, and the open PRs; gh applies
# --jq itself, so the issue view answers in the shape related.sh asks for.
FAKE_GH_RELATED = support.stub("skill-scripts/gh-related.sh")


def open_pr(number, author, branch, paths, closes=(), head=""):
    return {
        "number": number,
        "title": f"PR {number}",
        "author": {"login": author},
        "headRefName": branch,
        "headRefOid": head,
        "files": [{"path": path} for path in paths],
        "closingIssuesReferences": [{"number": n} for n in closes],
    }


@unittest.skipUnless(shutil.which("jq") and shutil.which("git"), "jq or git missing")
class RelatedTests(unittest.TestCase):
    def test_branch_meets_the_same_issue_shared_files_and_a_held_issue(self):
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            repo = scratch / "repo"
            git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t"]
            subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
            (repo / "web").mkdir()
            (repo / "web" / "runners.js").write_text("a\n")
            subprocess.run([*git, "add", "."], check=True)
            subprocess.run([*git, "commit", "-qm", "base"], check=True)
            subprocess.run([*git, "switch", "-qc", "topic"], check=True)
            (repo / "web" / "runners.js").write_text("b\n")
            # A qualified close counts, another repository's does not, and a
            # reference to an issue the branch also closes is a close.
            message = (
                "Fix it\n\nCloses #5\nFixes sysprog21/codetrial#12\n"
                "Fixes other/repo#9\nRefs #5\nRefs #8"
            )
            subprocess.run([*git, "commit", "-qam", message], check=True)
            head = subprocess.run(
                [*git, "rev-parse", "HEAD"], capture_output=True, text=True, check=True
            ).stdout.strip()
            prs = [
                open_pr(7, "other", "x", ["web/runners.js"], closes=[5]),
                open_pr(8, "other", "y", ["web/styles.css"]),
                # Pushed under another name, found by its head commit.
                open_pr(9, "viewer", "pushed-as", ["web/runners.js"], head=head),
            ]
            result = run_fake(
                RELATED,
                [],
                FAKE_GH_RELATED,
                {"FAKE_PRS": json.dumps(prs)},
                cwd=repo,
                env={"RELATED_BASE": "main"},
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        found = json.loads(result.stdout)
        self.assertEqual(found["files"], ["web/runners.js"])
        self.assertEqual((found["closes"], found["refs"]), ([5, 12], [8]))
        self.assertEqual(
            {entry["number"]: entry["others_hold"] for entry in found["issues"]},
            {5: True, 8: False, 12: False},
        )
        self.assertEqual(found["own_pr"], 9)
        self.assertEqual([entry["pr"] for entry in found["same_issue"]], [7])
        self.assertEqual(
            found["same_files"],
            [
                {
                    "pr": 7,
                    "title": "PR 7",
                    "author": "other",
                    "shared": ["web/runners.js"],
                }
            ],
        )


VERIFY = SKILLS / "codetrial-verify"
REVIEW = SKILLS / "codetrial-review"

# One PR at head "h1": a gates lane whose log names two gates, the aggregate job
# main also fails, and a check from an app outside GitHub Actions.
FAKE_GH_CI = support.stub("skill-scripts/gh-ci.sh")

# A step's first log line carries a byte order mark before its timestamp, in
# the message column, as the real log of run 39712346073 does.
BOM = "\ufeff"
CI_LOG = "".join(
    f"gates (portable)\trun\t{BOM if n == 0 else ''}2026-10-22T00:00:0{n}.0Z {line}\n"
    for n, line in enumerate(
        [
            "Ran 24 tests",
            "error: 3 vulnerabilities found!",
            "failed gates: cargo-audit indent",
            "##[error]Process completed with exit code 1.",
        ]
    )
)

# A modified file whose hunk deletes a line reading "-- x", and a deleted file.
DIFF = """\
diff --git a/web/a.js b/web/a.js
index 1..2 100644
--- a/web/a.js
+++ b/web/a.js
@@ -10,3 +10,3 @@ function f() {
 keep
--- x
+new
 tail
diff --git a/web/a b.txt b/web/a b.txt
index 1..2 100644
--- a/web/a b.txt\t
+++ b/web/a b.txt\t
@@ -1,1 +1,1 @@
-old
+new
diff --git a/web/old.js b/web/old.js
deleted file mode 100644
--- a/web/old.js
+++ /dev/null
@@ -1,1 +0,0 @@
-gone
"""


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class VerifyScriptTests(unittest.TestCase):
    def test_ci_failure_names_the_gates_and_what_main_shares(self):
        checks = [
            {
                "name": "gates (portable)",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/70",
            },
            {
                "name": "check",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/71",
            },
            # Cancelled at its time limit: no failed step, so only the whole
            # job log shows why (#300).
            {
                "name": "gates (browser)",
                "state": "CANCELLED",
                "bucket": "cancel",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/73",
            },
            # gh files a startup failure as pending; it never ran.
            {
                "name": "gates (mutants)",
                "state": "STARTUP_FAILURE",
                "bucket": "pending",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/74",
            },
            # Its log can no longer be read.
            {
                "name": "gates (wasm-old)",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/75",
            },
            {
                "name": "cubic",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://www.cubic.dev/pr/5",
            },
            {
                "name": "gates (rust)",
                "state": "PENDING",
                "bucket": "pending",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/72",
            },
            # gh files a held check under fail; it has no log to read.
            {
                "name": "gates (wasm)",
                "state": "ACTION_REQUIRED",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/8/job/80",
            },
        ]
        result = run_fake(
            VERIFY / "ci-failure.sh",
            [5],
            FAKE_GH_CI,
            {"FAKE_CHECKS": json.dumps(checks), "FAKE_LOG": CI_LOG},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        found = json.loads(result.stdout)
        self.assertEqual(found["pending"], ["gates (rust)"])
        self.assertEqual(found["held"], ["gates (wasm)"])
        lane, collector, cancelled, startup, unread, app = found["failing"]
        # Log order, not alphabetical, which would put "Process" first.
        self.assertEqual(
            lane["errors"],
            ["error: 3 vulnerabilities found!", "Process completed with exit code 1."],
        )
        self.assertEqual(
            (unread["gates"], unread["errors"], unread["excerpt"]), (None, None, None)
        )
        self.assertTrue(lane["excerpt"].startswith("Ran 24 tests"), lane["excerpt"])
        self.assertEqual(cancelled["errors"], ["SyntaxError: Unexpected token"])
        self.assertEqual((startup["name"], startup["errors"]), ("gates (mutants)", []))
        self.assertEqual(
            (lane["gates"], lane["current"], lane["on_main"]),
            (["cargo-audit", "indent"], True, False),
        )
        self.assertIn("error: 3 vulnerabilities found!", lane["errors"])
        self.assertEqual((collector["name"], collector["on_main"]), ("check", True))
        self.assertEqual(app, {"name": "cubic", "link": "https://www.cubic.dev/pr/5"})
        # indent failed beside cargo-audit, so a rebase would not clear it.
        self.assertIs(found["stale_base"], False)

    def test_ci_failure_reports_the_advisory_from_an_audit_annotation(self):
        checks = [
            {
                "name": "audit",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/70",
            }
        ]
        message = "RUSTSEC-2026-0385 ctutils 0.4.3"
        result = run_fake(
            VERIFY / "ci-failure.sh",
            [5],
            FAKE_GH_CI,
            {
                "FAKE_CHECKS": json.dumps(checks),
                "FAKE_LOG": f"audit\tscan\t2026-10-22T00:00:00.0Z ##[error]{message}\n",
            },
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        found = json.loads(result.stdout)
        self.assertEqual(found["failing"][0]["errors"], [message])
        self.assertFalse(found["stale_base"])

    def test_an_audit_failure_main_has_fixed_is_a_stale_base(self):
        checks = [
            {
                "name": name,
                "state": "FAILURE",
                "bucket": "fail",
                "link": f"https://github.com/sysprog21/codetrial/actions/runs/7/job/{job}",
            }
            for name, job in (("gates (portable)", 70), ("check", 71))
        ]

        def pr_with(*paths, changed=None):
            return json.dumps(
                {
                    "headRefOid": "h1",
                    "files": [{"path": path} for path in paths],
                    "changedFiles": len(paths) if changed is None else changed,
                }
            )

        cubic = {
            "name": "cubic",
            "state": "FAILURE",
            "bucket": "fail",
            "link": "https://www.cubic.dev/pr/5",
        }
        # main skipped the lane: absent from its failures, yet not a pass.
        skipped = json.dumps([{"name": "gates (portable)", "conclusion": "skipped"}])
        log = CI_LOG.replace("cargo-audit indent", "cargo-audit")
        cases = {
            "stale": (checks, {}, True),
            "touches Cargo": (checks, {"FAKE_PR": pr_with("Cargo.lock")}, False),
            "changes the gate": (
                checks,
                {"FAKE_PR": pr_with("scripts/test.sh")},
                False,
            ),
            "changes CI": (
                checks,
                {"FAKE_PR": pr_with(".github/workflows/check.yml")},
                False,
            ),
            # gh read 100 of 101 files, so the lockfile may be the one cut.
            "more files than read": (
                checks,
                {
                    "FAKE_PR": pr_with(
                        *(f"web/f{n}.js" for n in range(100)), changed=101
                    )
                },
                False,
            ),
            "main skipped the lane": (checks, {"FAKE_MAIN": skipped}, False),
            "a check outside Actions fails": (checks + [cubic], {}, False),
            # main last ran before the PR did, so a new advisory fails both.
            "main ran first": (
                checks,
                {"FAKE_MAIN_AT": "2026-10-21T00:00:00Z"},
                False,
            ),
            "a lane is still pending": (
                checks
                + [
                    {
                        "name": "gates (rust)",
                        "state": "IN_PROGRESS",
                        "bucket": "pending",
                        "link": "",
                    }
                ],
                {},
                False,
            ),
        }
        for name, (listed_checks, env, stale) in cases.items():
            with self.subTest(name):
                result = run_fake(
                    VERIFY / "ci-failure.sh",
                    [5],
                    FAKE_GH_CI,
                    {"FAKE_CHECKS": json.dumps(listed_checks), "FAKE_LOG": log},
                    env=env,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIs(json.loads(result.stdout)["stale_base"], stale)

    def test_a_failed_gate_the_change_cannot_reach_is_marked_untouched(self):
        # #785 changed only web/ and its browser tests, and the desktop gate
        # failed on "Text file busy" in a desktop/ test main had passed: a
        # flake no file the PR changed can reach.
        checks = [
            {
                "name": "gates (rust)",
                "state": "FAILURE",
                "bucket": "fail",
                "link": "https://github.com/sysprog21/codetrial/actions/runs/7/job/70",
            }
        ]

        def pr_with(*paths, changed=None, renamed=()):
            return json.dumps(
                {
                    "headRefOid": "h1",
                    "files": [
                        {"path": path, "changeType": "MODIFIED"} for path in paths
                    ]
                    + [{"path": path, "changeType": "RENAMED"} for path in renamed],
                    "changedFiles": len(paths) + len(renamed)
                    if changed is None
                    else changed,
                }
            )

        web = ("web/interview.js", "tests/browser/candidate-cases.test.js")
        cases = {
            "web only": ("desktop", pr_with(*web), True),
            "both desktop gates": ("desktop desktop-fmt", pr_with(*web), True),
            "changes desktop": ("desktop", pr_with(*web, "desktop/src/main.rs"), False),
            "changes the toolchain": (
                "desktop",
                pr_with("rust-toolchain.toml"),
                False,
            ),
            # The root workspace's exclude is what lets desktop/ build alone.
            "changes the root manifest": ("desktop", pr_with("Cargo.toml"), False),
            "changes the gate": ("desktop", pr_with("scripts/test.sh"), False),
            # rustfmt and clippy read the dot-prefixed config names too.
            "adds .rustfmt.toml": ("desktop-fmt", pr_with(".rustfmt.toml"), False),
            "adds .clippy.toml": ("desktop", pr_with(".clippy.toml"), False),
            # gh lists a rename under its new path only, so a file moved out
            # of desktop/ reads as web/ here.
            "renames a file": (
                "desktop",
                pr_with(*web, renamed=("web/moved.rs",)),
                False,
            ),
            # gh read 100 of 101 files, so a desktop file may be the one cut.
            "more files than read": (
                "desktop",
                pr_with(*(f"web/f{n}.js" for n in range(100)), changed=101),
                False,
            ),
            # clippy reads src/, so no file list rules the change out.
            "a gate with no scope": ("desktop clippy", pr_with(*web), False),
            "no gate named": ("", pr_with(*web), False),
        }
        for name, (gates, pr, untouched) in cases.items():
            with self.subTest(name):
                log = CI_LOG.replace("cargo-audit indent", gates)
                result = run_fake(
                    VERIFY / "ci-failure.sh",
                    [5],
                    FAKE_GH_CI,
                    {"FAKE_CHECKS": json.dumps(checks), "FAKE_LOG": log},
                    env={"FAKE_PR": pr},
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                lane = json.loads(result.stdout)["failing"][0]
                self.assertIs(lane["untouched"], untouched)

    def test_a_checks_lookup_that_fails_is_not_read_as_a_clean_pr(self):
        # gh can fail without JSON; whitespace must not count as a response.
        for checks in ("", " \n\t", "null", "{}", "broken", "[]\n[]"):
            with self.subTest(checks=checks):
                result = run_fake(
                    VERIFY / "ci-failure.sh",
                    [5],
                    FAKE_GH_CI,
                    {"FAKE_CHECKS": checks, "FAKE_LOG": ""},
                )
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("could not read the checks of #5", result.stderr)

    def test_a_successful_empty_checks_lookup_is_a_clean_pr(self):
        result = run_fake(
            VERIFY / "ci-failure.sh",
            [5],
            FAKE_GH_CI,
            {"FAKE_CHECKS": "[]", "FAKE_LOG": ""},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["failing"], [])

    def test_a_pr_that_is_not_a_number_is_refused_before_any_call(self):
        for script, args in (
            (VERIFY / "ci-failure.sh", ["abc"]),
            (REVIEW / "review-anchors.sh", ["abc", "payload.json"]),
            (
                REVIEW / "post-review.sh",
                ["abc", "payload.json", "2026-10-22T00:00:00Z"],
            ),
        ):
            with self.subTest(script=script.name):
                # The fake gh fails every call, so only the script's own
                # check can produce exit 2 and its message.
                result = run_fake(script, args, FAKE_GH_FAILS, {})
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("is not a pull request number", result.stderr)

    def test_review_anchors_keep_diff_lines_inline_and_move_the_rest(self):
        def note(path, line, side, text):
            return {"path": path, "line": line, "side": side, "body": text}

        payload = {
            "event": "COMMENT",
            "commit_id": "h1",
            "body": "Notes.",
            "comments": [
                note("web/a.js", 11, "RIGHT", "added line"),
                note("web/a.js", 11, "LEFT", "the deleted -- x line"),
                note("web/a.js", 12, "RIGHT", "context on the right"),
                # Left line 12 exists only if the "-- x" line was counted.
                note("web/a.js", 12, "LEFT", "context on the left"),
                note("web/old.js", 1, "LEFT", "deleted file"),
                # git appends a tab to a header path containing a space.
                note("web/a b.txt", 1, "RIGHT", "a name with a space"),
                note("web/a.js", 40, "RIGHT", "outside every hunk"),
                note("web/a.js", 11, "RIGHT", "starts outside") | {"start_line": 2},
            ],
        }
        result = run_fake(
            REVIEW / "review-anchors.sh",
            [5, "$FAKE_PAYLOAD"],
            FAKE_GH_CI,
            {"FAKE_DIFF": DIFF, "FAKE_PAYLOAD": json.dumps(payload)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        checked = json.loads(result.stdout)
        self.assertEqual(
            [c["body"] for c in checked["comments"]],
            [
                "added line",
                "the deleted -- x line",
                "context on the right",
                "context on the left",
                "deleted file",
                "a name with a space",
            ],
        )
        self.assertEqual(
            checked["body"],
            "Notes.\n\nweb/a.js:40: outside every hunk\n\nweb/a.js:11: starts outside",
        )

    def test_preexisting_comment_stays_out_of_public_payload(self):
        comment = {
            "path": "web/a.js",
            "line": 11,
            "side": "RIGHT",
            "body": "change defect",
        }
        payload = {
            "body": "Notes.",
            "comments": [
                comment,
                dict(comment, preexisting=True, body="existing defect"),
                dict(comment, preexisting="true", body="malformed flag"),
            ],
        }
        result = run_fake(
            REVIEW / "review-anchors.sh",
            [5, "$FAKE_PAYLOAD"],
            FAKE_GH_FAILS,
            {"REVIEW_DIFF": DIFF, "FAKE_PAYLOAD": json.dumps(payload)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        checked = json.loads(result.stdout)
        self.assertEqual(checked["comments"], [comment])
        self.assertEqual(checked["body"], "Notes.")
        self.assertEqual(
            checked["moved"],
            [
                dict(
                    comment,
                    preexisting=True,
                    body="existing defect",
                    reason="preexisting",
                ),
                dict(
                    comment,
                    preexisting=True,
                    body="malformed flag",
                    reason="preexisting",
                ),
            ],
        )

    def test_review_anchors_place_by_quote_and_never_by_a_guessed_line(self):
        # Two hunks of one file that each add the line "dup".
        diff = DIFF + (
            "diff --git a/web/b.js b/web/b.js\n--- a/web/b.js\n+++ b/web/b.js\n"
            "@@ -1,2 +1,3 @@\n one\n+dup\n two\n"
            "@@ -20,2 +21,3 @@\n three\n+dup\n four\n"
            "diff --git a/web/c.js b/web/c.js\n--- a/web/c.js\n+++ b/web/c.js\n"
            "@@ -1,3 +1,3 @@\n foo\n \n-old\n+baz\n"
        )

        def note(text, **fields):
            return {"path": fields.pop("path", "web/a.js"), "body": text} | fields

        payload = {
            "event": "COMMENT",
            "commit_id": "h1",
            "body": "Notes.",
            "comments": [
                # Blank lines and indentation do not count; two lines span.
                note("span", quote="  keep\n\n  new  "),
                note("blank span", path="web/c.js", quote="foo\n\n baz"),
                # A miscounted line inside the diff is corrected by the quote;
                # a line outside every hunk is about unchanged code, so the
                # quote cannot carry it into the diff.
                note("quote wins", quote="tail", line=10),
                # A start_line given with a quote that lands on one line is
                # not kept: the span the quote found is the span.
                note("stale start", quote="tail", line=10, start_line=3),
                note("unchanged code", quote="tail", line=40),
                # A deleted or context line on the left is matched on the left.
                note("left side", quote="tail", line=11, side="LEFT"),
                # The same text in two hunks: the line picks the second match,
                # and a line in neither cannot pick.
                note("picked", path="web/b.js", quote="dup", line=22),
                note("unpicked", path="web/b.js", quote="dup", line=5),
                # A quote found nowhere does not fall back to its line, which
                # sits in a hunk and would post on the wrong code.
                note("misquoted", quote="tail;", line=11),
                # A run across two hunks is not one place.
                note("across hunks", path="web/b.js", quote="two\nthree"),
                note("nowhere", quote="absent"),
            ],
        }
        result = run_fake(
            REVIEW / "review-anchors.sh",
            [5, "$FAKE_PAYLOAD"],
            FAKE_GH_CI,
            {"FAKE_DIFF": diff, "FAKE_PAYLOAD": json.dumps(payload)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        checked = json.loads(result.stdout)
        placed = {
            c["body"]: (c.get("start_line"), c["line"], c.get("side", "RIGHT"))
            for c in checked["comments"]
        }
        self.assertEqual(
            placed,
            {
                "span": (10, 11, "RIGHT"),
                "blank span": (1, 3, "RIGHT"),
                "quote wins": (None, 12, "RIGHT"),
                "stale start": (None, 12, "RIGHT"),
                "left side": (None, 12, "LEFT"),
                "picked": (None, 22, "RIGHT"),
            },
        )
        self.assertFalse(any("quote" in c for c in checked["comments"]))
        # The posting scripts act on moved; the body is how the user reads it.
        self.assertEqual(
            [c["body"] for c in checked["moved"]],
            ["unchanged code", "unpicked", "misquoted", "across hunks", "nowhere"],
        )
        self.assertTrue(all(c["line"] is None for c in checked["moved"]))
        self.assertEqual(
            checked["body"].split("\n\n"),
            [
                "Notes.",
                "web/a.js: unchanged code",
                "web/b.js: unpicked",
                "web/a.js: misquoted",
                "web/b.js: across hunks",
                "web/a.js: nowhere",
            ],
        )


# The PR as post-review.sh rereads it before posting, and the post itself.
FAKE_GH_POST = support.stub("skill-scripts/gh-post.sh")


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class PostReviewTests(unittest.TestCase):
    def post(self, line=11, env=(), **fields):
        payload = {
            "event": "COMMENT",
            "commit_id": "h1",
            "body": "Notes.",
            "comments": [
                {"path": "web/a.js", "line": line, "side": "RIGHT", "body": "x"}
            ],
        } | fields
        return run_fake(
            REVIEW / "post-review.sh",
            [5, "$FAKE_PAYLOAD", "T1"],
            FAKE_GH_POST,
            {"FAKE_DIFF": DIFF, "FAKE_PAYLOAD": json.dumps(payload)},
            env=env,
        )

    def test_preexisting_only_is_omitted_without_moving_text_into_body(self):
        with tempfile.TemporaryDirectory() as scratch:
            posted = Path(scratch, "posted.json")
            result = self.post(
                comments=[
                    dict(path="web/a.js", line=11, body="existing", preexisting=True)
                ],
                env={"FAKE_POSTED": str(posted)},
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            review = json.loads(posted.read_text())
        self.assertEqual((review["comments"], review["body"]), ([], "Notes."))

    def test_posts_when_the_pr_is_where_the_user_read_it(self):
        result = self.post()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("pullrequestreview-h1", result.stdout)

    def test_refuses_a_payload_without_a_commit_event_or_body(self):
        # Without an event GitHub would keep a pending review only its writer
        # sees; without a body it refuses the review.
        cases = {
            "commit_id": (None, "names no commit_id"),
            "event": (None, "names no event"),
            "body": ("", "has no body"),
        }
        for field, (value, said) in cases.items():
            with self.subTest(field):
                result = self.post(**{field: value})
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertIn(said, result.stderr)

    def test_refuses_a_payload_that_is_not_one_object(self):
        # The fake gh fails every call, so only the payload check can produce
        # exit 2 and its message.
        for payload in ("", " \n\t", "null", "[]", "broken", "{}\n{}"):
            with self.subTest(payload=payload):
                result = run_fake(
                    REVIEW / "post-review.sh",
                    [5, "$FAKE_PAYLOAD", "T1"],
                    FAKE_GH_FAILS,
                    {"FAKE_PAYLOAD": payload},
                )
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertIn("is not one JSON object", result.stderr)

    def test_refuses_without_posting_when_anything_moved(self):
        cases = {
            "head": ({"FAKE_HEAD": "h2"}, 11, "moved from h1 to h2"),
            # Also what a second run meets after a post: the post itself
            # moves updatedAt, so a rerun refuses instead of posting twice.
            "updated": ({"FAKE_UPDATED": "T2"}, 11, "was updated at T2"),
            "anchor": ({}, 40, "outside the diff"),
        }
        for name, (env, line, said) in cases.items():
            with self.subTest(name):
                result = self.post(line, env)
                # The fake answers a post with the URL, so empty stdout means
                # nothing was posted.
                self.assertEqual((result.returncode, result.stdout), (3, ""))
                self.assertIn(said, result.stderr)


POST_INLINE = REVIEW / "post-inline.sh"

# The PR's head, diff and review threads, and each posted comment echoed back
# as "posted path:line" in place of its URL.
FAKE_GH_INLINE = support.stub("skill-scripts/gh-inline.sh")
FAKE_GH_APPLY = support.stub("skill-scripts/gh-apply.sh")
FAKE_EVIDENCE = support.stub("gate-approve/evidence.sh")
HEAD_SHA = "a" * 40
FAKE_GH_SIMILAR = support.stub("skill-scripts/gh-similar.sh")
FAKE_GH_FEEDBACK = support.stub("skill-scripts/gh-feedback.sh")
FAKE_GH_CACHED = support.stub("skill-scripts/gh-cached.sh")
FAKE_GH_LIVE = support.stub("skill-scripts/gh-live.sh")
FAKE_INLINE_LOG = support.stub("skill-scripts/inline-log.sh")
FAKE_GH_REFINE = support.stub("skill-scripts/gh-refine.sh")
FAKE_CI_COUNT = support.stub("skill-scripts/ci-count.sh")


def review_comment(login, path, line, at="h1", body="x"):
    return {
        "user": {"login": login},
        "path": path,
        "line": line,
        "side": "RIGHT",
        "commit_id": at,
        "body": body,
    }


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class PostInlineTests(unittest.TestCase):
    def post(self, comments, threads=(), summary=None, env=()):
        draft = {"sha": "h1", "comments": comments, "summary": summary}
        return run_fake(
            POST_INLINE,
            [5, "$FAKE_DRAFT"],
            FAKE_GH_INLINE,
            {
                "FAKE_DIFF": DIFF,
                "FAKE_DRAFT": json.dumps(draft),
                "FAKE_THREADS": json.dumps(list(threads)),
            },
            env=env,
        )

    def test_preexisting_drop_reports_the_reason(self):
        result = self.post(
            [dict(path="web/a.js", line=11, body="existing", preexisting=True)]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("dropped web/a.js:11, preexisting", result.stderr)

    def test_a_hunk_cubic_commented_on_is_skipped_and_the_file_is_not(self):
        def note(path, line):
            return {"path": path, "line": line, "body": "x"}

        result = self.post(
            [note("web/a.js", 12), note("web/a b.txt", 1), note("web/a.js", 40)],
            [
                review_comment("cubic-dev-ai[bot]", "web/a.js", 11),
                # Outdated: GitHub keeps its old line, which must not count
                # against this head's hunk. A human's claims none either.
                review_comment("cubic-dev-ai[bot]", "web/a b.txt", 1, at="h0"),
                review_comment("maint", "web/a b.txt", 1),
            ],
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "posted web/a b.txt:1 at h1\n")
        self.assertIn("dropped web/a.js:12, in a hunk cubic", result.stderr)
        self.assertIn("dropped web/a.js:40, outside the diff", result.stderr)

    def test_a_rerun_posts_only_what_did_not_land(self):
        notes = [
            {"path": "web/a.js", "line": 11, "body": "landed"},
            {"path": "web/a.js", "line": 12, "body": "refused last time"},
        ]
        result = self.post(
            notes, [review_comment("viewer", "web/a.js", 11, body="landed")]
        )
        self.assertEqual(result.stdout, "posted web/a.js:12 at h1\n")
        self.assertIn("dropped web/a.js:11, already posted", result.stderr)

    def test_a_push_mid_way_stops_the_rest(self):
        notes = [
            {"path": "web/a.js", "line": 11, "body": "first"},
            {"path": "web/a.js", "line": 12, "body": "second"},
        ]
        # Only the fallback posts one at a time, so only it can be split.
        with tempfile.TemporaryDirectory() as scratch:
            result = self.post(
                notes,
                env={
                    "FAKE_PUSHED_AFTER": f"{scratch}/pushed",
                    "FAKE_REFUSE_REVIEW": "1",
                },
            )
        self.assertEqual(result.returncode, 3)
        self.assertEqual(result.stdout, "posted web/a.js:11 at h1\n")
        self.assertIn("moved from h1 to h2", result.stderr)

    def test_a_refused_comment_leaves_failure_status_and_posts_the_rest(self):
        result = self.post(
            [
                {"path": "web/a.js", "line": 11, "body": "refused"},
                {"path": "web/a.js", "line": 12, "body": "accepted"},
            ],
            env={"FAKE_REFUSE_LINE": "11"},
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "posted web/a.js:12 at h1\n")
        self.assertIn("refused web/a.js:11", result.stderr)

    def test_posts_the_summary_only_when_the_draft_has_one(self):
        note = {"path": "web/a.js", "line": 11, "body": "x"}
        self.assertNotIn("summary", self.post([note]).stdout)
        result = self.post([note], summary="This loses the report.")
        self.assertEqual(result.stdout, "posted web/a.js:11 at h1\nsummary posted\n")

    def test_the_summary_waits_until_a_finding_lands(self):
        outside = {"path": "web/a.js", "line": 40, "body": "x"}
        result = self.post([outside], summary="This loses the report.")
        self.assertEqual(result.stdout, "")
        self.assertIn("summary held back", result.stderr)
        refused = {"path": "web/a.js", "line": 11, "body": "x"}
        result = self.post(
            [refused], summary="This loses the report.", env={"FAKE_REFUSE_LINE": "11"}
        )
        self.assertNotIn("summary posted", result.stdout)
        # One finding landed, but the summary may name the one that did not.
        landed = {"path": "web/a.js", "line": 11, "body": "x"}
        result = self.post([landed, outside], summary="This loses the report.")
        self.assertEqual(result.stdout, "posted web/a.js:11 at h1\n")
        self.assertIn("summary held back", result.stderr)

    def test_findings_go_out_as_one_review(self):
        notes = [
            {"path": "web/a.js", "line": 11, "body": "first"},
            {"path": "web/a.js", "line": 12, "body": "second"},
        ]
        result = self.post(notes)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout, "posted web/a.js:11 at h1\nposted web/a.js:12 at h1\n"
        )
        self.assertNotIn("posting each finding", result.stderr)

    def test_a_review_whose_answer_was_lost_is_not_posted_again(self):
        notes = [{"path": "web/a.js", "line": 11, "body": "once"}]
        result = self.post(notes, env={"FAKE_LOSE_REVIEW": "1"})
        self.assertEqual((result.returncode, result.stdout), (0, ""))
        self.assertIn("posting each finding", result.stderr)

    def test_a_quote_places_the_finding_and_never_reaches_github(self):
        result = self.post(
            [
                # The reviewer miscounted; the quote names line 12.
                {"path": "web/a.js", "quote": "  tail", "line": 10, "body": "x"},
                {"path": "web/a.js", "quote": "not in the diff", "body": "y"},
            ]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "posted web/a.js:12 at h1\n")
        self.assertIn("dropped web/a.js:unplaced, outside the diff", result.stderr)
        self.assertNotIn("draft field posted", result.stderr)

    def test_a_moved_head_posts_nothing(self):
        result = self.post(
            [{"path": "web/a.js", "line": 11, "body": "x"}], env={"FAKE_HEAD": "h2"}
        )
        self.assertEqual((result.returncode, result.stdout), (3, ""))
        self.assertIn("moved from h1 to h2", result.stderr)


BUNDLE = REVIEW / "review-bundle.sh"

# The PR read on both sides of its diff, its files at the head, its threads,
# and the comparison with an earlier review's head. FAKE_AFTER is what the
# second read sees.
FAKE_GH_BUNDLE = support.stub("skill-scripts/gh-bundle.sh")

BUNDLE_PR = {
    "title": "Fix the thing",
    "author": {"login": "contributor"},
    "body": "Closes #9",
    "headRefOid": "h1",
    "baseRefOid": "b1",
    "updatedAt": "T1",
    "closingIssuesReferences": [{"number": 9}],
    "reviews": [],
    "comments": [],
}


# As the REST listing pages them; web/gone.js is changed but unreadable.
BUNDLE_FILES = [
    {"path": "web/a.js", "additions": 1, "deletions": 1, "status": "modified"},
    {"path": "web/a b.txt", "additions": 1, "deletions": 1, "status": "modified"},
    {"path": "web/old.js", "additions": 0, "deletions": 1, "status": "removed"},
    {"path": "web/gone.js", "additions": 1, "deletions": 0, "status": "added"},
]


class ScanChunksTests(unittest.TestCase):
    def scan(self, files, *args):
        """The scan-chunks report for a scratch repository holding `files`."""
        with tempfile.TemporaryDirectory() as repo:
            for path, text in files.items():
                Path(repo, path).parent.mkdir(parents=True, exist_ok=True)
                Path(repo, path).write_text(text)
            for command in (
                ["init", "-q", "-b", "main"],
                ["add", "."],
                ["commit", "-qm", "Start"],
            ):
                support.git(repo, *command)
            done = subprocess.run(
                [sys.executable, str(SKILLS / "codetrial-review" / "scan-chunks.py")]
                + list(args),
                cwd=repo,
                capture_output=True,
                text=True,
            )
            self.assertEqual(done.returncode, 0, done.stderr)
            return json.loads(done.stdout)

    @staticmethod
    def starts(report):
        """The first line of each item in the report's first file."""
        return [item["start"] for item in report["files"][0]["items"]]

    def test_template_literal_lines_are_not_items(self):
        js = (
            "const STUBS = {\n"
            "  cpp: `#include <vector>\n"
            "class Node { public: int val; };\n"
            "function inner() {}\n"
            "`,\n"
            "};\n"
            "\n"
            "// a ` in a comment\n"
            "const QUOTE = '`';\n"
            "function after() {\n}\n"
        )
        report = self.scan({"web/page.js": js}, "--lines", "50", "web")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(names, ["const STUBS", "const QUOTE", "function after"])

    def test_a_nested_template_keeps_its_lines_out_of_the_items(self):
        js = (
            "const PAGE = `\n"
            "${rows.map((row) => `\n"
            "function inNested() {}\n"
            "${row}`)}\n"
            "class InOuter {}\n"
            "${{ a: 1 }.a}\n"
            "const InOuterAgain = 1;\n"
            "`;\n"
            "function after() {}\n"
        )
        report = self.scan({"web/page.js": js}, "web")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(names, ["const PAGE", "function after"])

    def test_a_backtick_or_quote_in_a_regex_opens_nothing(self):
        # A / that follows an operator, an opening bracket or a keyword opens
        # a regex; after a name, a number, a ) or a ] it divides.
        js = (
            "const TICK = /`/;\n"
            "const QUOTE = /['\"]/g;\n"
            "const SLASH = /[/`]\\//;\n"
            'const LABEL = `${name.replace(/`/g, "\'")}`;\n'
            "function test(text) {\n"
            "  return /`/.test(text);\n"
            "}\n"
            "const RATIO = n / 2 + `/` + (m) / 3;\n"
            "if (enabled && check(text)) /`/.test(text);\n"
            "object.if(text) / 2 / 3;\n"
            "class Private {\n"
            "  #if() { return 10; }\n"
            "  ratio() { return this.#if() / `text / symbol`.length; }\n"
            "}\n"
            "function after() {}\n"
        )
        report = self.scan({"web/page.js": js}, "web")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(
            names,
            [
                "const TICK",
                "const QUOTE",
                "const SLASH",
                "const LABEL",
                "function test",
                "const RATIO",
                "class Private",
                "function after",
            ],
        )

    def test_what_a_control_header_slash_follows_decides_a_regex(self):
        # Each line hides the item after it in a template when a / that
        # divides is taken for a regex, or the reverse.
        for line in (
            # A property or private name called if is no control header.
            "object.if(t) / `x / y`.length;",
            # for await keeps the for header, so a regex follows it.
            "for await (const x of xs) /`/.test(x);",
            # A string, a template or a regex after a header ends it, so
            # the / after them divides.
            'if (x) "a" / `b / c`.length;',
            "if (x) `a` / `b / c`.length;",
            "if (x) /a/ / `b / c`.length;",
        ):
            with self.subTest(line=line):
                self.assertEqual(
                    self.names("web/a.js", line + "\nfunction after() {}\n"),
                    ["function after"],
                )

    def test_destructured_and_anonymous_default_declarations_are_items(self):
        js = (
            "const { Room, RoomEvent } = globalThis.LivekitClient;\n"
            "export const [first, second] = pair();\n"
            "export default function () {}\n"
            "export default class extends Base {}\n"
            "export default function* () {}\n"
            "const constant = 1;\n"
        )
        report = self.scan({"web/page.js": js}, "web")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(
            names,
            [
                "const { Room, RoomEvent }",
                "const [first, second]",
                "function",
                "class",
                "function*",
                "const constant",
            ],
        )

    def test_rust_string_and_comment_lines_are_not_items(self):
        rust = (
            'const HELP: &str = "usage:\n'
            "fn in_a_string() {}\n"
            '\\" still the string\n'
            '";\n'
            'const RAW: &str = r#"\n'
            "fn in_a_raw_string() {}\n"
            '"quoted" inside\n'
            '"#;\n'
            'const BYTES: &[u8] = br"\n'
            "struct InBytes;\n"
            '";\n'
            'const C_TEXT: &std::ffi::CStr = cr#"An interior quote: "\n'
            "fn inside_c_text() {}\n"
            '"#;\n'
            "/* a block\n"
            "fn in_a_comment() {}\n"
            "/* nested */\n"
            "fn still_in_it() {}\n"
            "*/\n"
            "const QUOTE: char = '\"';\n"
            '// a " in a line comment\n'
            "fn real<'a>(s: &'a str) -> &'a str {\n"
            "    s\n"
            "}\n"
            "fn after() {}\n"
        )
        report = self.scan({"src/a.rs": rust}, "src")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(
            names,
            [
                "const HELP",
                "const RAW",
                "const BYTES",
                "const C_TEXT",
                "const QUOTE",
                "fn real",
                "fn after",
            ],
        )

    def test_a_macro_rules_item_is_found_with_or_without_a_space(self):
        rust = (
            "macro_rules! spaced {\n"
            "    () => {};\n"
            "}\n"
            "macro_rules!tight {\n"
            "    () => {};\n"
            "}\n"
        )
        report = self.scan({"src/a.rs": rust}, "src")
        names = [item["name"] for item in report["files"][0]["items"]]
        self.assertEqual(names, ["macro_rules! spaced", "macro_rules! tight"])

    def test_multi_line_attribute_stays_with_its_item(self):
        rust = (
            "fn first() {}\n"
            "\n"
            "/// Signs in.\n"
            "#[expect(\n"
            "    clippy::result_large_err,\n"
            '    reason = "the error is the response"\n'
            ")]\n"
            "async fn sign_in() {}\n"
        )
        report = self.scan({"src/a.rs": rust}, "src")
        items = report["files"][0]["items"]
        self.assertEqual([i["name"] for i in items], ["fn first", "fn sign_in"])
        self.assertEqual(items[1]["start"], 3)
        self.assertEqual(items[0]["end"], 1)

    def test_a_bracket_in_a_multi_line_attribute_string_is_not_counted(self):
        rust = (
            "fn first() {}\n"
            "\n"
            "#[expect(\n"
            "    clippy::indexing_slicing,\n"
            '    reason = "a[0] is checked ["\n'
            ")]\n"
            "fn second() {}\n"
        )
        report = self.scan({"src/a.rs": rust}, "src")
        items = report["files"][0]["items"]
        self.assertEqual([i["name"] for i in items], ["fn first", "fn second"])
        self.assertEqual(items[1]["start"], 3)

    def test_a_line_comment_right_above_an_item_stays_with_it(self):
        for path, item in (
            ("src/a.rs", "fn second() {}"),
            ("web/a.js", "function second() {}"),
        ):
            text = (
                ("fn first() {}\n" if path.endswith(".rs") else "function first() {}\n")
                + "\n// Why the second one exists.\n"
                + item
                + "\n"
            )
            with self.subTest(path=path):
                report = self.scan({path: text}, path.split("/")[0])
                items = report["files"][0]["items"]
                self.assertEqual(items[1]["start"], 3)
                self.assertEqual(items[0]["end"], 1)

    def test_a_chunk_break_keeps_literal_and_comment_lines_with_their_item(self):
        for path, opening, closing, item in (
            ("src/a.rs", 'const TEXT: &str = "', '*text";', "fn next() {}"),
            ("web/a.js", "const TEXT = `", "*text`;", "function next() {}"),
        ):
            comment = "/** Why the next item exists.\nMore about it.\n*/\n"
            for lead in ("", comment):
                with self.subTest(path=path, lead=lead):
                    text = opening + "\n" * 49 + closing + "\n" + lead + item + "\n"
                    report = self.scan({path: text}, "--lines", "50", path)
                    file = report["files"][0]
                    self.assertEqual(self.starts(report), [1, 51])
                    self.assertEqual(
                        [chunk["end"] for chunk in file["chunks"]],
                        [50, 51 + lead.count("\n")],
                    )

    def test_python_docstring_lines_are_not_items(self):
        py = (
            "#!/usr/bin/env python3\n"
            '"""Module docs.\n'
            "\n"
            "def in_the_docstring():\n"
            '"""\n'
            "\n"
            "import os\n"
            "\n"
            "# Leads the first item.\n"
            "@decorator\n"
            "@another(\n"
            "    arg,\n"
            ")\n"
            "def first():\n"
            "    return r'''\n"
            "class InRaw:\n"
            "'''\n"
            "\n"
            "\n"
            'HELP = f"""usage\n'
            "def in_fstring(): '\n"
            '"""\n'
            'QUOTE = \'"""\'  # a """ in a comment\n'
            "\n"
            "\n"
            "async def second():\n"
            "    pass\n"
            "\n"
            "\n"
            "class Third(Base):\n"
            "    def method(self):\n"
            "        pass\n"
            "\n"
            "\n"
            'if __name__ == "__main__":\n'
            "    main()\n"
        )
        report = self.scan({"scripts/tool.py": py}, "scripts")
        items = report["files"][0]["items"]
        self.assertEqual(
            [i["name"] for i in items], ["def first", "def second", "class Third"]
        )
        # Comments and decorators belong to the item they precede, and the
        # module-level statements after an item stay with it.
        self.assertEqual(items[0]["start"], 9)
        self.assertEqual(items[0]["end"], 23)
        self.assertEqual(items[2]["end"], 36)

    def test_shell_heredoc_lines_are_not_items(self):
        sh = (
            "#!/bin/sh\n"
            "set -eu\n"
            "\n"
            "# Prints the usage.\n"
            "usage() {\n"
            "    cat <<EOF\n"
            "inside() {\n"
            "EOF\n"
            "}\n"
            "\n"
            "function second {\n"
            "\tcat <<-'END' >&2\n"
            "\tnot_this () {\n"
            "\tEND\n"
            "}\n"
            "\n"
            "function third() {\n"
            '    echo "<<NOT a heredoc" # don\'t <<EOF\n'
            "    printf '%s\\n' \"two\n"
            "lines() {\n"
            '"\n'
            "}\n"
            "\n"
            "fourth () {\n"
            '    cat <<"X"\n'
            "X () {\n"
            "X\n"
            "}\n"
            'usage "$@"\n'
        )
        report = self.scan({"scripts/tool.sh": sh}, "scripts")
        items = report["files"][0]["items"]
        self.assertEqual(
            [i["name"] for i in items],
            ["function usage", "function second", "function third", "function fourth"],
        )
        self.assertEqual(items[0]["start"], 4)
        self.assertEqual(items[3]["end"], 29)

    def test_shell_scripts_without_an_extension_and_js_modules_are_read(self):
        report = self.scan(
            {
                "scripts/hook": "#!/usr/bin/env bash\nrun() {\n  :\n}\n",
                "scripts/dash-hook": "#!/bin/dash\nrun() { :; }\n",
                "scripts/notes": "plain() {\n}\n",
                "scripts/other": "#!/usr/bin/env perl\nsub run {}\n",
                "scripts/b.bash": "run() {\n}\n",
                "scripts/c.cjs": "function run() {}\n",
                "scripts/d.mjs": "export const run = 1;\n",
            },
            "scripts",
        )
        names = {f["path"]: [i["name"] for i in f["items"]] for f in report["files"]}
        self.assertEqual(
            names,
            {
                "scripts/b.bash": ["function run"],
                "scripts/c.cjs": ["function run"],
                "scripts/d.mjs": ["const run"],
                "scripts/dash-hook": ["function run"],
                "scripts/hook": ["function run"],
            },
        )

    def names(self, path, text):
        """The item names scan-chunks finds in one file at `path`."""
        report = self.scan({path: text}, path.split("/")[0])
        return [i["name"] for i in report["files"][0]["items"]]

    def test_overlapping_paths_emit_each_file_once(self):
        report = self.scan(
            {"src/a.rs": "fn a() {}\n", "src/web/b.rs": "fn b() {}\n"},
            "src",
            "src/web",
        )
        self.assertEqual(
            [f["path"] for f in report["files"]], ["src/a.rs", "src/web/b.rs"]
        )

    def test_git_counts_only_lf_as_a_line_break(self):
        report = self.scan(
            {
                "src/a.rs": 'const SEP: &str = "\u2028";\r\nfn after() {}',
                "scripts/hook": "#!/bin/sh\nprintf '%s' '\r'\nrun() { :; }\n\n",
                "src/empty.rs": "",
            },
            "src",
            "scripts",
        )
        files = {entry["path"]: entry for entry in report["files"]}
        self.assertEqual(files["src/a.rs"]["lines"], 2)
        self.assertEqual(files["src/a.rs"]["items"][-1]["start"], 2)
        self.assertEqual(files["scripts/hook"]["lines"], 4)
        self.assertEqual(files["scripts/hook"]["items"][0]["start"], 3)
        self.assertEqual(files["scripts/hook"]["chunks"][-1]["end"], 4)
        self.assertEqual(files["src/empty.rs"]["lines"], 0)
        self.assertEqual(files["src/empty.rs"]["chunks"], [])

    def test_continued_strings_do_not_declare_items(self):
        files = {
            "src/a.py": 'text = "\\\ndef fake(): ...\\\n"\ndef real(): ...\n',
            "src/b.js": 'const text = "\\\nfunction fake() {}\\\n";\nfunction real() {}\n',
        }
        report = self.scan(files, "src")
        self.assertEqual(
            [[item["name"] for item in entry["items"]] for entry in report["files"]],
            [["def real"], ["const text", "function real"]],
        )
        py = 'X = "abc\\\ndef inside():\n"\n\n\ndef real():\n    pass\n'
        self.assertEqual(self.names("scripts/a.py", py), ["def real"])

    def test_a_language_comment_can_end_inside_a_git_line(self):
        files = {
            "src/a.js": "// note\u2028const text = `\nfunction fake() {}\n`;\nfunction real() {}\n",
            "src/a.py": '# note\rtext = """\ndef fake(): ...\n"""\ndef real(): ...\n',
        }
        report = self.scan(files, "src")
        self.assertEqual(
            [entry["items"] for entry in report["files"]],
            [
                [{"name": "function real", "start": 4, "end": 4}],
                [{"name": "def real", "start": 4, "end": 4}],
            ],
        )

    def test_a_shell_arithmetic_shift_opens_no_heredoc(self):
        report = self.scan(
            {
                "scripts/a.sh": "value=$((\n    (one << two)\n))\n"
                "run() { :; }\n((value <<= 1))\nlast() { :; }\n",
            },
            "scripts",
        )
        self.assertEqual(
            [item["name"] for item in report["files"][0]["items"]],
            ["function run", "function last"],
        )
        sh = (
            "first() {\n  echo $((x << 1))\n}\n"
            "second() {\n  (( y <<= 2 ))\n}\n"
            "third() {\n  :\n}\n"
        )
        self.assertEqual(
            self.names("scripts/a.sh", sh),
            ["function first", "function second", "function third"],
        )

    def test_an_item_inside_multi_line_shell_arithmetic_is_text(self):
        sh = "value=$((\n  1 +\nfake() { :; }\n))\nreal() { :; }\n"
        self.assertEqual(self.names("scripts/a.sh", sh), ["function real"])

    def test_a_backslash_in_a_javascript_block_comment_escapes_nothing(self):
        js = "/* a path C:\\*/\nfunction real() {}\n"
        self.assertEqual(self.names("web/a.js", js), ["function real"])

    def test_a_paren_in_a_decorator_string_keeps_the_decorator(self):
        py = 'X = 1\n\n\n@route(\n    "a)",\n)\ndef handler():\n    pass\n'
        report = self.scan({"scripts/a.py": py}, "scripts")
        self.assertEqual(report["files"][0]["items"][0]["start"], 4)

    def test_a_multiline_decorator_string_can_close_on_the_decorator_last_line(self):
        py = 'def first(): ...\n\n@route("""a\nb""")\ndef handler(): ...\n'
        report = self.scan({"scripts/a.py": py}, "scripts")
        self.assertEqual(self.starts(report), [1, 3])

    def test_a_decorator_line_inside_a_literal_is_not_the_items_lead(self):
        # The bracket closing above the item opens on a line that only looks
        # like a decorator: it starts inside the string.
        py = 'def first(): ...\n\nX = g("""\n@deco(""",\n)\ndef second(): ...\n'
        report = self.scan({"scripts/a.py": py}, "scripts")
        self.assertEqual(self.starts(report), [1, 6])

    def test_a_literal_line_that_looks_like_a_comment_is_not_a_lead(self):
        rs = 'const TEXT: &str = "\n// text";\nfn next() {}\n'
        report = self.scan({"src/a.rs": rs}, "src")
        self.assertEqual(self.starts(report), [1, 3])

    def test_a_leading_star_outside_a_comment_is_not_a_lead(self):
        js = "const x = a\n* b;\nfunction next() {}\n"
        report = self.scan({"web/a.js": js}, "web")
        self.assertEqual(self.starts(report), [1, 3])

    def test_a_heredoc_delimiter_is_its_whole_word(self):
        sh = (
            "first() {\n  cat <<END: >&2\ninside() {\nEND:\n}\n"
            "second() {\n  cat <<'A'B\" C\";\nA\nnot() {\nAB C\n}\n"
            "third() {\n  :\n}\n"
        )
        self.assertEqual(
            self.names("scripts/a.sh", sh),
            ["function first", "function second", "function third"],
        )

    def test_an_env_option_before_the_shell_names_a_shell_script(self):
        sh = "#!/usr/bin/env -S bash -eu\nrun() {\n  :\n}\n"
        self.assertEqual(self.names("scripts/hook", sh), ["function run"])

    def test_a_path_holding_a_newline_is_read(self):
        sh = "#!/bin/sh\nrun() {\n  :\n}\n"
        self.assertEqual(self.names("scripts/odd\nname", sh), ["function run"])

    def test_a_path_ending_in_a_carriage_return_reads_its_own_blob(self):
        # The batch would strip the CR and read scripts/hook instead.
        report = self.scan(
            {
                "scripts/hook": "#!/bin/sh\nplain() {\n  :\n}\n",
                "scripts/hook\r": "#!/bin/sh\nreal() {\n  :\n}\n",
            },
            "scripts",
        )
        names = {f["path"]: [i["name"] for i in f["items"]] for f in report["files"]}
        self.assertEqual(
            names,
            {"scripts/hook": ["function plain"], "scripts/hook\r": ["function real"]},
        )

    def read_blob(self, path, fake=None):
        """The finished process that reads `path` at HEAD through Blobs, in a
        repository holding scripts/hook, with `fake` as the shell body git
        cat-file --batch runs instead of git when given."""
        with tempfile.TemporaryDirectory() as scratch:
            repo = Path(scratch, "repo")
            repo.mkdir()
            Path(repo, "hook").write_text("#!/bin/sh\n")
            for command in (
                ["init", "-q", "-b", "main"],
                ["add", "."],
                ["commit", "-qm", "Start"],
            ):
                support.git(repo, *command)
            env = dict(os.environ)
            if fake is not None:
                bin_dir = Path(scratch, "bin")
                bin_dir.mkdir()
                wrapper = bin_dir / "git"
                wrapper.write_text(
                    "#!/bin/sh\n"
                    'if [ "$1 $2" = "cat-file --batch" ]; then\n'
                    "  read -r name\n"
                    + fake
                    + '\nfi\nexec {} "$@"\n'.format(shutil.which("git"))
                )
                wrapper.chmod(0o700)
                env["PATH"] = "{}:{}".format(bin_dir, env["PATH"])
            code = (
                "import importlib.util, sys\n"
                "spec = importlib.util.spec_from_file_location('m', sys.argv[1])\n"
                "m = importlib.util.module_from_spec(spec)\n"
                "spec.loader.exec_module(m)\n"
                "with m.Blobs() as blobs:\n"
                "    print(blobs.lines('HEAD', sys.argv[2]))\n"
            )
            return subprocess.run(
                [sys.executable, "-c", code]
                + [str(SKILLS / "codetrial-review" / "scan-chunks.py"), path],
                cwd=str(repo),
                env=env,
                capture_output=True,
                text=True,
                timeout=60,
            )

    def test_a_missing_blob_named_like_a_header_is_reported(self):
        # The reply "HEAD:x blob missing" has three fields, the second blob.
        done = self.read_blob("x blob")
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertIn("scan-chunks: not a blob: HEAD:x blob", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_a_short_or_failed_batch_reply_is_an_error(self):
        self.assertEqual(self.read_blob("hook").stdout, "['#!/bin/sh']\n")
        oid = "0" * 40
        for name, fake in (
            ("short", "printf '{} blob 100\\nshort'; exit 0".format(oid)),
            ("no delimiter", "printf '{} blob 5\\nshortX'; exit 0".format(oid)),
            ("failed", "printf '{} blob 5\\nshort\\n'; exit 3".format(oid)),
        ):
            with self.subTest(name):
                done = self.read_blob("hook", fake)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn("scan-chunks: ", done.stderr)
                self.assertNotIn("Traceback", done.stderr)

    def test_a_dotfile_with_a_shell_shebang_is_read(self):
        sh = "#!/bin/sh\nrun() {\n  :\n}\n"
        self.assertEqual(self.names("scripts/.profile", sh), ["function run"])

    def test_chunks_hold_whole_items_and_skip_vendored_code(self):
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            def write(path, text):
                Path(repo, path).parent.mkdir(parents=True, exist_ok=True)
                Path(repo, path).write_text(text)

            body = "".join("    let x{0} = {0};\n".format(i) for i in range(30))
            rust = "use std::fmt;\n\n"
            for name in ("one", "two", "three"):
                rust += "/// Doc for {0}.\n#[inline]\nfn {0}() {{\n{1}}}\n\n".format(
                    name, body
                )
            rust += "impl<T> fmt::Display for Wrapper<T> {\n}\n"
            write("src/a.rs", rust)
            write("web/page.js", "const A = 1;\n\nexport async function go() {\n}\n")
            write("web/vendor/lib.js", "function vendored() {}\n")
            write("src/notes.txt", "not source\n")
            git("init", "-q", "-b", "main")
            git("add", ".")
            git("commit", "-qm", "Start")
            script = SKILLS / "codetrial-review" / "scan-chunks.py"

            def chunks(*args):
                return subprocess.run(
                    [sys.executable, str(script), *args],
                    cwd=repo,
                    capture_output=True,
                    text=True,
                )

            done = chunks("--lines", "60", "src", "web")
            self.assertEqual(done.returncode, 0, done.stderr)
            report = json.loads(done.stdout)
            files = {f["path"]: f for f in report["files"]}
            self.assertEqual(sorted(files), ["src/a.rs", "web/page.js"])
            rs = files["src/a.rs"]
            names = [item["name"] for item in rs["items"]]
            self.assertEqual(names, ["fn one", "fn two", "fn three", "impl Wrapper"])
            # An item starts at its doc comment and attributes.
            lines = rust.splitlines()
            self.assertEqual(lines[rs["items"][0]["start"] - 1], "/// Doc for one.")
            # Each 34-line function fills a 60-line chunk alone; the chunks
            # tile the file with no gap and no item split between two.
            self.assertEqual(
                [c["items"] for c in rs["chunks"]],
                [["fn one"], ["fn two"], ["fn three", "impl Wrapper"]],
            )
            self.assertEqual(rs["chunks"][0]["start"], 1)
            for left, right in zip(rs["chunks"], rs["chunks"][1:]):
                self.assertEqual(left["end"] + 1, right["start"])
            self.assertEqual(rs["chunks"][-1]["end"], rs["lines"])
            self.assertEqual(rs["chunks"][1]["id"], "src/a.rs#2")
            js = [item["name"] for item in files["web/page.js"]["items"]]
            self.assertEqual(js, ["const A", "function go"])
            self.assertEqual(chunks("docs").returncode, 2)
            self.assertNotEqual(chunks("--lines", "10", "src").returncode, 0)
            self.assertNotEqual(chunks("../elsewhere").returncode, 0)


class TestWithoutFixTests(unittest.TestCase):
    def module(self):
        spec = importlib.util.spec_from_file_location(
            "test_without_fix", REVIEW / "test-without-fix.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def base_tree(self):
        """A base with the gate's test runner and a lib.txt the fix changes
        from old to new."""
        return {
            "scripts/run-python-tests.py": (
                ROOT / "scripts/run-python-tests.py"
            ).read_text(),
            "lib.txt": "old",
        }

    def outcomes(self, report):
        """Each result of `report` as its outcome and how it ran at the head."""
        return [(r["outcome"], r.get("at_head")) for r in report["results"]]

    def without_fix(
        self, base, fix, env=None, *options, status=0, subdir=".", driver=None
    ):
        """The report for a repository committed at `base`, then at `fix`,
        run from `subdir` of it, or the finished process when it should exit
        with `status`. A `driver` is Python code that runs the script, named
        with its arguments after it."""
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            # A path given None is deleted; a directory that turns into a
            # file is removed first.
            git("init", "-q", "-b", "main")
            commits = []
            for files in (base, fix):
                for path, text in files.items():
                    target = Path(repo, path)
                    if text is None:
                        target.unlink()
                    elif target.is_dir():
                        target.rmdir()
                written = {p: t for p, t in files.items() if t is not None}
                commits.append(support.commit_files(repo, written))
            result = subprocess.run(
                [
                    sys.executable,
                    *(["-c", driver] if driver else []),
                    str(REVIEW / "test-without-fix.py"),
                    "--base",
                    commits[0],
                    "--head",
                    commits[1],
                    *options,
                ],
                cwd=str(Path(repo, subdir)),
                capture_output=True,
                text=True,
                env=dict(env or os.environ, PYTHONDONTWRITEBYTECODE="1"),
            )
            self.assertEqual(result.returncode, status, result.stderr)
            # The scratch worktree is gone whatever the tests left in it.
            self.assertEqual(git("worktree", "list").count("\n"), 0)
            if status:
                return result
            return json.loads(result.stdout)

    def left_behind(self, body):
        """The report when the test the change adds runs `body`, lines of
        Python that can make a directory read-only so that what is under it
        outlives the tree's cleanup, then checks the fix is in."""
        test = (
            "import os\nimport unittest\nfrom pathlib import Path\n\n\n"
            "class T(unittest.TestCase):\n"
            "    def test(self):\n"
            + "".join("        " + line + "\n" for line in body)
            + "        self.assertEqual(Path('lib.txt').read_text(), 'new')\n"
        )
        return self.without_fix(
            self.base_tree(), {"lib.txt": "new", "tests/test_left.py": test}
        )

    def test_a_tree_the_tests_left_read_only_still_reports(self):
        # A test that leaves a read-only directory with a file in it makes
        # git worktree remove fail. The report still prints, and the head
        # phase still runs.
        report = self.left_behind(
            [
                "os.mkdir('ro')",
                "Path('ro/file').write_text('x')",
                "os.chmod('ro', 0o500)",
            ]
        )
        self.assertEqual(self.outcomes(report), [("fails-without-fix", "passes")])

    def test_a_tree_path_left_occupied_still_reports(self):
        # The unfixed tree cannot be removed, as when a child that started a
        # session of its own escapes the group kill and keeps writing there.
        # The head phase checks out at a path of its own.
        report = self.left_behind(
            [
                "if Path('lib.txt').read_text() == 'old':",
                "    os.chmod(Path.cwd().parent, 0o500)",
            ]
        )
        self.assertEqual(self.outcomes(report), [("fails-without-fix", "passes")])

    def test_a_head_phase_that_cannot_start_still_reports(self):
        # Nothing more can be made in the scratch directory (the parent of
        # the phase's TMPDIR's parent), so the head checkout fails; the base
        # results still print, and the entry says its head run is an error
        # rather than a verdict.
        report = self.left_behind(
            [
                "if Path('lib.txt').read_text() == 'old':",
                "    os.chmod(Path(os.environ['TMPDIR']).parents[1], 0o500)",
            ]
        )
        self.assertEqual(self.outcomes(report), [("fails-without-fix", "error")])

    def test_a_tree_replaced_by_a_link_leaves_its_target_alone(self):
        # A test can delete its own tree and put a link to a directory
        # outside the scratch one in its place. The cleanup removes the link
        # and stops there: the target keeps its read-only mode and its file,
        # and the report still prints.
        with tempfile.TemporaryDirectory() as temp:
            outside = Path(temp, "outside")
            outside.mkdir()
            (outside / "kept").write_text("x")
            outside.chmod(0o500)
            test = (
                "import shutil\nimport unittest\nfrom pathlib import Path\n\n\n"
                "class T(unittest.TestCase):\n"
                "    def test(self):\n"
                "        root = Path(__file__).resolve().parents[1]\n"
                "        text = (root / 'lib.txt').read_text()\n"
                "        if text == 'old':\n"
                "            shutil.rmtree(str(root))\n"
                "            root.symlink_to({!r})\n"
                "        self.assertEqual(text, 'new')\n"
            ).format(str(outside))
            try:
                report = self.without_fix(
                    self.base_tree(), {"lib.txt": "new", "tests/test_link.py": test}
                )
                self.assertEqual(stat.S_IMODE(outside.stat().st_mode), 0o500)
                self.assertEqual(sorted(p.name for p in outside.iterdir()), ["kept"])
            finally:
                outside.chmod(0o700)
        self.assertEqual(self.outcomes(report), [("fails-without-fix", "passes")])

    def test_a_scratch_directory_that_cannot_be_removed_still_reports(self):
        # Removing the scratch directory fails at its last step; the report
        # is printed all the same and the run exits 0. A child process, so
        # the patched os.rmdir reaches no other test.
        driver = (
            "import errno, os, runpy, sys\n"
            "rmdir = os.rmdir\n"
            "def refuse(path, *args, **kwargs):\n"
            "    if os.path.basename(os.fsdecode(path)).startswith('without-fix-'):\n"
            "        raise OSError(errno.ENOTEMPTY, 'Directory not empty', path)\n"
            "    return rmdir(path, *args, **kwargs)\n"
            "os.rmdir = refuse\n"
            "sys.argv = sys.argv[1:]\n"
            "runpy.run_path(sys.argv[0], run_name='__main__')\n"
        )
        test = (
            "import unittest\n\n\n"
            "class T(unittest.TestCase):\n"
            "    def test(self):\n"
            "        pass\n"
        )
        # The scratch directory goes under `temp`, which this test removes.
        with tempfile.TemporaryDirectory() as temp:
            report = self.without_fix(
                self.base_tree(),
                {"lib.txt": "new", "tests/test_x.py": test},
                dict(os.environ, TMPDIR=temp),
                driver=driver,
            )
        self.assertEqual(
            [r["outcome"] for r in report["results"]], ["passes-without-fix"]
        )

    def test_python_probes_use_the_gates_explicit_interpreter(self):
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory, "gate-python")
            python.symlink_to(sys.executable)
            report = self.without_fix(
                {
                    "scripts/run-python-tests.py": (
                        ROOT / "scripts/run-python-tests.py"
                    ).read_text(),
                    "lib.py": "value = 1\n",
                },
                {
                    "lib.py": "value = 2\n",
                    "tests/test_probe.py": (
                        "import unittest\n"
                        "class Probe(unittest.TestCase):\n"
                        "    def test_python(self):\n"
                        "        self.assertEqual(1, 1)\n"
                    ),
                },
                dict(os.environ, PYTHON=str(python)),
            )
            self.assertEqual(report["results"][0]["command"][0], str(python))
            self.assertEqual(report["results"][0]["outcome"], "passes-without-fix")

    @unittest.skipUnless(shutil.which("node"), "Node is needed to run the probe")
    def test_probe_restores_file_directory_transitions_in_both_directions(self):
        report = self.without_fix(
            {"flat": "old", "nested/item": "old"},
            {
                "flat": None,
                "flat/item": "new",
                "nested/item": None,
                "nested": "new",
                "tests/layout.test.mjs": (
                    "import { readFileSync } from 'node:fs';\n"
                    "import assert from 'node:assert/strict';\n"
                    "import { test } from 'node:test';\n"
                    "test('head layout', () => {\n"
                    "  assert.equal(readFileSync('flat/item', 'utf8'), 'new');\n"
                    "  assert.equal(readFileSync('nested', 'utf8'), 'new');\n"
                    "});\n"
                ),
            },
        )
        self.assertEqual(report["results"][0]["outcome"], "fails-without-fix")
        self.assertEqual(report["results"][0]["at_head"], "passes")

    @unittest.skipUnless(shutil.which("node"), "Node is needed to run the probe")
    def test_head_run_cannot_read_generated_state_from_the_unfixed_run(self):
        cached = (
            "import assert from 'node:assert/strict';\n"
            "import { existsSync, mkdirSync, writeFileSync } from 'node:fs';\n"
            "import { join } from 'node:path';\n"
            "import { test } from 'node:test';\n"
            "test('needs an existing cache', () => {\n"
            "  const dir = DIRECTORY;\n"
            "  const file = join(dir, 'generated.cache');\n"
            "  const existed = existsSync(file);\n"
            "  mkdirSync(dir, { recursive: true });\n"
            "  writeFileSync(file, 'cached');\n"
            "  assert.ok(existed);\n"
            "});\n"
        )
        tests = {
            f"tests/{name}.test.mjs": cached.replace("DIRECTORY", directory)
            for name, directory in {
                "tree": "'.'",
                "home": "process.env.XDG_CACHE_HOME",
                "target": "process.env.CARGO_TARGET_DIR",
                "temp": "process.env.TMPDIR",
            }.items()
        }
        with tempfile.TemporaryDirectory() as temp:
            report = self.without_fix(
                {".gitignore": "generated.cache\n", "lib.mjs": "export const n = 1;\n"},
                {**tests, "lib.mjs": "export const n = 2;\n"},
                dict(os.environ, TMPDIR=temp),
            )
        self.assertEqual(
            {result["entry"]: result["outcome"] for result in report["results"]},
            dict.fromkeys(tests, "fails-at-head"),
        )

    @unittest.skipUnless(shutil.which("node"), "Node is needed to run the probe")
    def test_node_file_wrappers_are_not_tests(self):
        report = self.without_fix(
            {"lib.mjs": "export const value = 1;\n"},
            {
                "lib.mjs": "export const value = 2;\n",
                "tests/empty.test.mjs": "export const helper = 1;\n",
                "tests/load.test.mjs": "throw new TypeError('cannot load');\n",
                "tests/named.test.mjs": (
                    "import { test } from 'node:test';\n"
                    "test('tests/named.test.mjs', () => {});\n"
                ),
            },
        )
        self.assertEqual(
            {result["entry"]: result["outcome"] for result in report["results"]},
            {
                "tests/empty.test.mjs": "no-tests-ran",
                "tests/load.test.mjs": "cannot-isolate",
                "tests/named.test.mjs": "passes-without-fix",
            },
        )

    def test_outcomes_name_their_cause_and_credit_only_a_passing_head(self):
        # The runner loads a file by path, so a test finds lib.py at the root.
        unit = (
            "import sys\nimport unittest\nfrom pathlib import Path\n\n"
            "sys.path.insert(0, str(Path(__file__).resolve().parents[1]))\n"
            "{imports}\n\n\nclass T(unittest.TestCase):\n"
            "    def test(self):\n        {check}\n"
        )
        base = {
            "lib.py": "def half(n):\n    return n / 2\n",
            "scripts/run-python-tests.py": (
                ROOT / "scripts/run-python-tests.py"
            ).read_text(),
            "scripts/test.sh": 'gate iso unittest_gate --processes "$ROOT/tests/test_isolated.py"\n',
        }
        fix = {
            "lib.py": "def half(n):\n    return n // 2\n",
            "extra.py": "def twice(n):\n    return 2 * n\n",
            "tests/test_catches.py": unit.format(
                imports="import lib", check="self.assertEqual(lib.half(3), 1)"
            ),
            "tests/test_always.py": unit.format(
                imports="import lib", check="self.assertEqual(lib.half(3), 99)"
            ),
            "tests/test_needs_api.py": unit.format(
                imports="import extra", check="self.assertEqual(extra.twice(2), 4)"
            ),
            "tests/test_empty.py": "import unittest\n",
            "tests/test_killed.py": unit.format(
                imports="import os\nimport signal",
                check="os.kill(os.getpid(), signal.SIGKILL)",
            ),
            "tests/test_isolated.py": unit.format(
                imports="import multiprocessing",
                check="self.assertIsNotNone(multiprocessing.parent_process())",
            ),
            # Only allowlisted names arrive, and a golden-update switch is not
            # one of them.
            "tests/test_env.py": unit.format(
                imports="import os",
                check="self.assertEqual([sorted(n for n in os.environ if n.startswith("
                "('MY_', 'DB_', 'LIVEKIT_', 'GH_', 'GITHUB_', 'GOOGLE_', 'UPDATE_'))), "
                "os.environ.get('TZ')], [[], 'UTC'])",
            ),
            # A scratch HOME and CARGO_HOME, with rustup still at the real one.
            "tests/test_home.py": unit.format(
                imports="import os",
                check="self.assertEqual([os.environ['HOME'] != '/nonexistent/home', "
                "os.path.isdir(os.environ['CARGO_HOME']), os.environ['CARGO_HOME'], "
                "os.environ['RUSTUP_HOME']], [True, True, "
                "os.path.join(os.environ['HOME'], '.cargo'), "
                "'/nonexistent/home/.rustup'])",
            ),
        }
        env = dict(
            os.environ,
            MY_API_KEY="k",
            MY_PLAIN="plain",
            TZ="UTC",
            UPDATE_PROMPT_GOLDEN="1",
            MY_SERVICE_JSON="{}",
            MY_ACCOUNT="a",
            MY_AUTH_HEADER="Bearer x",
            MY_COOKIE_JAR="c",
            MY_SESSION="s",
            MY_PEM="-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
            HOME="/nonexistent/home",
            DB_PASSWORD="p",
            LIVEKIT_URL="wss://x",
            GH_HOST="github.com",
            GITHUB_REPOSITORY="o/r",
            GOOGLE_APPLICATION_CREDENTIALS="/c.json",
        )
        for name in ("CARGO_HOME", "RUSTUP_HOME"):
            env.pop(name, None)
        report = self.without_fix(base, fix, env)
        results = {r["entry"]: r for r in report["results"]}
        self.assertEqual(
            {entry: r["outcome"] for entry, r in results.items()},
            {
                "tests/test_catches.py": "fails-without-fix",
                "tests/test_always.py": "fails-at-head",
                "tests/test_needs_api.py": "cannot-isolate",
                "tests/test_empty.py": "no-tests-ran",
                "tests/test_killed.py": "inconclusive",
                "tests/test_isolated.py": "passes-without-fix",
                "tests/test_env.py": "passes-without-fix",
                "tests/test_home.py": "passes-without-fix",
            },
        )
        self.assertEqual(results["tests/test_catches.py"]["at_head"], "passes")
        # The names left out are reported, sorted, and none of their values.
        dropped = report["env_dropped"]
        self.assertEqual(dropped, sorted(dropped))
        for name in ("MY_API_KEY", "MY_PLAIN", "MY_PEM", "UPDATE_PROMPT_GOLDEN"):
            self.assertIn(name, dropped)
        for name in ("PATH", "TZ", "HOME"):
            self.assertNotIn(name, dropped)
        text = json.dumps(dropped)
        for value in ("plain", "Bearer x", "PRIVATE KEY", "wss://x", "/c.json"):
            self.assertNotIn(value, text)
        self.assertIn("--processes", results["tests/test_isolated.py"]["command"])
        self.assertNotIn("--processes", results["tests/test_catches.py"]["command"])

    def test_a_python_test_that_needs_what_the_fix_adds_cannot_isolate(self):
        unit = (
            "import subprocess\nimport sys\nimport unittest\nfrom pathlib import Path\n\n"
            "ROOT = Path(__file__).resolve().parents[1]\n"
            "sys.path.insert(0, str(ROOT))\nimport lib\n\n\n"
            "class T(unittest.TestCase):\n{body}"
        )
        call = "    def test_call(self):\n        self.assertEqual(lib.third(3), 1)\n"
        script = (
            "    def test_script(self):\n"
            "        done = subprocess.run([sys.executable, str(ROOT / 'scripts/tool.py')],"
            " capture_output=True, text=True)\n"
            "        self.assertEqual(done.returncode, 0, done.stderr)\n"
        )
        catches = "    def test_half(self):\n        self.assertEqual(lib.half(3), 1)\n"
        report = self.without_fix(
            {
                "lib.py": "def half(n):\n    return n / 2\n",
                "scripts/run-python-tests.py": (
                    ROOT / "scripts/run-python-tests.py"
                ).read_text(),
            },
            {
                "lib.py": "def half(n):\n    return n // 2\n\n\n"
                "def third(n):\n    return n // 3\n",
                "scripts/tool.py": "print('ok')\n",
                "tests/test_api.py": unit.format(body=call + script),
                "tests/test_mixed.py": unit.format(body=call + catches),
            },
        )
        self.assertEqual(
            {r["entry"]: r["outcome"] for r in report["results"]},
            {
                "tests/test_api.py": "cannot-isolate",
                "tests/test_mixed.py": "fails-without-fix",
            },
        )

    @unittest.skipUnless(Path("/proc/self/stat").is_file(), "needs /proc")
    def test_a_timeout_kills_every_process_the_runner_started(self):
        # The pid file is named in the test's source: no variable outside the
        # allowlist reaches it.
        hangs = (
            "import subprocess\nimport sys\nimport time\n"
            "import unittest\n\n\nclass T(unittest.TestCase):\n"
            "    def test(self):\n"
            "        child = subprocess.Popen(\n"
            "            [sys.executable, '-c', 'import time; time.sleep(120)']\n"
            "        )\n"
            "        with open({pids!r}, 'w') as out:\n"
            "            out.write(str(child.pid))\n"
            "        time.sleep(120)\n"
        )
        with tempfile.TemporaryDirectory() as scratch:
            pids = Path(scratch, "pids")
            hangs = hangs.format(pids=str(pids))
            report = self.without_fix(
                {
                    "lib.py": "X = 1\n",
                    "scripts/run-python-tests.py": (
                        ROOT / "scripts/run-python-tests.py"
                    ).read_text(),
                },
                {"lib.py": "X = 2\n", "tests/test_hangs.py": hangs},
                None,
                "--timeout",
                "5",
            )
            self.assertEqual([r["outcome"] for r in report["results"]], ["timeout"])
            grandchild = int(pids.read_text())
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                try:
                    state = Path("/proc", str(grandchild), "stat").read_text()
                except OSError:
                    break
                if state.rsplit(")", 1)[1].split()[0] == "Z":
                    break
                time.sleep(0.1)
            else:
                os.kill(grandchild, 9)
                self.fail("the runner's child outlived the timeout")

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_a_node_failure_is_setup_only_when_the_file_did_not_load(self):
        check = (
            'const test = require("node:test");\n'
            'const { half } = require("../lib.js");\n'
            'test("half", () => {\n'
            '  if (half(3) !== 1) throw new Error("Cannot find module for " + half(3));\n'
            "});\n"
        )
        report = self.without_fix(
            {"lib.js": "exports.half = (n) => n / 2;\n"},
            {
                "lib.js": "exports.half = (n) => Math.floor(n / 2);\n",
                "extra.js": "exports.twice = (n) => 2 * n;\n",
                "web/half.test.js": check,
                "web/load.test.js": 'require("../extra.js");\n' + check,
            },
        )
        self.assertEqual(
            {r["entry"]: r["outcome"] for r in report["results"]},
            {
                "web/half.test.js": "fails-without-fix",
                "web/load.test.js": "cannot-isolate",
            },
        )

    def test_a_module_under_a_test_directory_runs_its_cargo_target(self):
        module = self.module()
        with tempfile.TemporaryDirectory() as root:
            # tests/unit/ holds unit test bodies a src/ module pulls in with
            # #[path]; it has no main.rs and is no test target of its own.
            files = {
                "src/web/peer/observer.rs": "#[cfg(test)]\n"
                '#[path = "../../../tests/unit/web/peer/observer.rs"]\n'
                "mod tests;\n",
                "tests/unit/web/peer/observer.rs": 'include!("observer/ticks.rs");\n',
                "tests/unit/web/peer/observer/ticks.rs": "",
                "tests/unit/web/peer/orphan.rs": "",
                "tests/agent.rs": "",
                "tests/common/mod.rs": "",
            }
            for path, text in files.items():
                Path(root, path).parent.mkdir(parents=True, exist_ok=True)
                Path(root, path).write_text(text)
            entry = module.entry_point
            self.assertEqual(
                entry("tests/unit/web/peer/observer.rs", Path(root)),
                ("cargo --lib", ["cargo", "test", "--locked", "--lib", "--bins"]),
            )
            self.assertEqual(
                module.compiled_in(Path(root).resolve()),
                {
                    "tests/unit/web/peer/observer.rs",
                    "tests/unit/web/peer/observer/ticks.rs",
                },
            )
            self.assertEqual(
                entry("tests/agent/turns.rs", Path(root))[0], "cargo --test agent"
            )
            self.assertEqual(
                entry("tests/agent.rs", Path(root))[0], "cargo --test agent"
            )
            self.assertIsNone(entry("tests/common/mod.rs", Path(root)))

    @unittest.skipUnless(shutil.which("cargo"), "cargo is not installed")
    def test_a_unit_test_body_runs_with_the_library_it_is_compiled_into(self):
        manifest = '[package]\nname = "clock"\nversion = "0.1.0"\nedition = "2021"\n'
        lock = (
            "# This file is automatically @generated by Cargo.\n"
            "# It is not intended for manual editing.\n"
            'version = 4\n\n[[package]]\nname = "clock"\nversion = "0.1.0"\n'
        )
        observer = (
            "pub fn tick(n: u32) -> u32 {{\n    {body}\n}}\n{extra}\n"
            "#[cfg(test)]\n"
            '#[path = "../../../tests/unit/web/peer/observer.rs"]\n'
            "mod tests;\n"
        )
        test = "use super::*;\n\n#[test]\nfn ticks() {{\n    {check}\n}}\n"
        base = {
            "Cargo.toml": manifest,
            "Cargo.lock": lock,
            "src/lib.rs": "pub mod web;\n",
            "src/web.rs": "pub mod peer;\n",
            "src/web/peer.rs": "pub mod observer;\n",
            "src/web/peer/observer.rs": observer.format(body="n", extra=""),
            "tests/unit/web/peer/observer.rs": test.format(
                check="assert_eq!(tick(0), 0);"
            ),
        }
        fixed = observer.format(
            body="n + 1",
            extra="pub fn tick_at(n: u32) -> u32 {\n    n + 2\n}\n",
        )
        # The workflow's RUSTFLAGS name a linker only its Rust lane installs;
        # this crate links with the default one wherever the gate runs.
        env = {k: v for k, v in os.environ.items() if k != "RUSTFLAGS"}
        # A new body the fix also wires in: without the fix nothing compiles it.
        caught = self.without_fix(
            base,
            {
                "src/web/peer/observer.rs": fixed,
                "src/web/peer.rs": "pub mod observer;\npub mod fresh;\n",
                "src/web/peer/fresh.rs": '#[cfg(test)]\n#[path = "../../../tests/unit/web/peer/fresh.rs"]\nmod tests;\n',
                "tests/unit/web/peer/fresh.rs": "#[test]\nfn fresh() {}\n",
                "tests/unit/web/peer/observer.rs": test.format(
                    check="assert_eq!(tick(1), 2);"
                ),
            },
            env,
        )
        self.assertEqual(
            {r["entry"]: r["outcome"] for r in caught["results"]},
            {
                "cargo --lib": "fails-without-fix",
                "tests/unit/web/peer/fresh.rs": "cannot-isolate",
            },
        )
        self.assertEqual(caught["unrunnable"], [])
        self.assertEqual(caught["results"][0]["at_head"], "passes")

    def test_a_body_that_needs_what_the_fix_adds_cannot_isolate(self):
        # What cargo prints for a body that calls what the fix adds: it does
        # not compile without the fix. Canned, so the gate builds no crate
        # for it; the round trip above is the real cargo run.
        module = self.module()
        output = (
            "   Compiling clock v0.1.0 (/tmp/clock)\n"
            "error[E0425]: cannot find function `tick_at` in this scope\n"
            " --> src/web/peer/../../../tests/unit/web/peer/observer.rs:5:16\n"
            "  |\n"
            "5 |     assert_eq!(tick_at(1), 3);\n"
            "  |                ^^^^^^^ not found in this scope\n\n"
            "error: could not compile `clock` (lib test) due to 1 previous error\n"
        )
        command = [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write(sys.argv[1]); sys.exit(101)",
            output,
        ]
        with tempfile.TemporaryDirectory() as tree:
            outcome, printed = module.run(command, tree, 30, dict(os.environ))
        self.assertEqual((outcome, printed), ("cannot-isolate", output))

    def test_a_timeout_returns_when_a_child_escapes_the_group(self):
        # A child in a session of its own is out of reach of the group kill,
        # and it inherits the runner's output.
        module = self.module()
        with tempfile.TemporaryDirectory() as tree:
            pid = Path(tree, "pid")
            script = (
                "import subprocess, sys, time\n"
                "child = subprocess.Popen([sys.executable, '-c',"
                " 'import time; time.sleep(20)'], start_new_session=True)\n"
                "open(sys.argv[1], 'w').write(str(child.pid))\n"
                "time.sleep(20)\n"
            )
            started = time.monotonic()
            try:
                outcome, _ = module.run(
                    [sys.executable, "-c", script, str(pid)],
                    tree,
                    1,
                    dict(os.environ),
                )
            finally:
                if pid.exists():
                    with contextlib.suppress(ProcessLookupError):
                        os.kill(int(pid.read_text()), signal.SIGKILL)
        self.assertEqual(outcome, "timeout")
        self.assertLess(time.monotonic() - started, 10)

    def test_cargo_home_reuses_the_caches_without_the_credentials(self):
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            real = Path(scratch, "real-cargo")
            (real / "registry" / "cache").mkdir(parents=True)
            (real / "git" / "db").mkdir(parents=True)
            (real / "bin").mkdir()
            # Sourced by shell startup files, or tracking installs: not a build's.
            for name in ("env", "env.fish", ".crates.toml", ".crates2.json"):
                (real / name).write_text("")
            for name in (".package-cache", ".package-cache-mutate", ".global-cache"):
                (real / name).write_text("")
            (real / "credentials.toml").write_text('[registry]\ntoken = "t"\n')
            (real / "credentials").write_text('[registry]\ntoken = "t"\n')
            (real / "config.toml").write_text(
                '[registries.x]\nindex = "https://x"\ntoken = "t"\n'
            )
            (real / "config").write_text("[net]\noffline = true\n")
            home = Path(scratch, "home")
            home.mkdir()
            env = module.test_env(
                {"HOME": scratch, "CARGO_HOME": str(real), "PATH": "/bin"}, home
            )
            cargo = Path(env["CARGO_HOME"])
            self.assertIn(home, cargo.parents)
            self.assertEqual(
                sorted(p.name for p in cargo.iterdir()),
                [
                    ".global-cache",
                    ".package-cache",
                    ".package-cache-mutate",
                    "config",
                    "git",
                    "registry",
                ],
            )
            self.assertEqual((cargo / "registry").resolve(), real / "registry")
            # A copy: a test that rewrites it leaves the real one alone.
            self.assertFalse((cargo / "config").is_symlink())
            self.assertEqual((cargo / "config").read_text(), "[net]\noffline = true\n")

    def test_cargo_home_copies_the_config_files_an_include_names(self):
        # Cargo aborts when a file its config includes is missing.
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            real = Path(scratch, "real-cargo")
            real.mkdir()
            (real / "config.toml").write_text('include = ["offline.toml"]\n')
            (real / "offline.toml").write_text("[net]\noffline = true\n")
            (real / "secret.toml").write_text('[registry]\ntoken = "t"\n')
            (real / "credentials.toml").write_text("[registry]\n")
            (real / ".crates.toml").write_text("")
            (real / "notes.txt").write_text("")
            (real / "dir.toml").mkdir()
            os.mkfifo(str(real / "pipe.toml"))
            (real / "zero.toml").symlink_to("/dev/zero")
            home = Path(scratch, "home")
            home.mkdir()
            cargo = module.cargo_home(real, home)
            self.assertEqual(
                sorted(p.name for p in cargo.iterdir()),
                ["config.toml", "offline.toml"],
            )
            self.assertEqual(
                (cargo / "offline.toml").read_text(), "[net]\noffline = true\n"
            )

    def kept_by_cargo_home(self, files):
        """The names cargo_home copies from a real CARGO_HOME holding `files`
        (name to text)."""
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            real = Path(scratch, "real-cargo")
            real.mkdir()
            for name, text in files.items():
                (real / name).write_text(text)
            home = Path(scratch, "home")
            home.mkdir()
            return sorted(p.name for p in module.cargo_home(real, home).iterdir())

    def test_cargo_home_drops_a_config_with_credentials_in_a_url(self):
        kept = self.kept_by_cargo_home(
            {
                "config.toml": '[http]\nproxy = "http://me:pw@proxy:3128"\n',
                "mirror.toml": (
                    '[source.m]\nregistry = "sparse+https://me@mirror/index/"\n'
                ),
                "plain.toml": '[http]\nproxy = "http://proxy:3128/a@b"\n',
            }
        )
        self.assertEqual(kept, ["plain.toml"])

    def test_cargo_home_drops_a_proxy_with_credentials_however_written(self):
        # Cargo reads an [http] proxy without a scheme as host:port, with a
        # user and password before an @ like a URL's. TOML reads a quoted
        # key, or a dotted one with spaces, as the bare proxy key, so each
        # spelling carries the same user.
        kept = self.kept_by_cargo_home(
            {
                "no-scheme.toml": '[http]\nproxy = "me:pw@proxy:3128"\n',
                "bare-dotted.toml": "http.proxy = 'me@proxy:3128'\n",
                "double.toml": '[http]\n"proxy" = "me:pw@proxy:3128"\n',
                "single.toml": "[http]\n'proxy' = 'me:pw@proxy:3128'\n",
                "dotted.toml": 'http."proxy" = "me:pw@proxy:3128"\n',
                "both.toml": '"http" . \'proxy\'="me@proxy:3128"\n',
                "inline.toml": 'http = { proxy = "me@proxy:3128" }\n',
                "multiline.toml": '[http]\nproxy = """me:pw@proxy:3128"""\n',
                "plain.toml": '[http]\nproxy = "proxy:3128"\n',
                "path.toml": '[http]\n"proxy" = "proxy:3128/a@b"\n',
            }
        )
        self.assertEqual(kept, ["path.toml", "plain.toml"])

    def test_git_config_overrides_do_not_reach_the_tests(self):
        # Each of these leads git back to the developer's config or helpers.
        module = self.module()
        overrides = {
            "GIT_CONFIG_GLOBAL": "/real/.gitconfig",
            "GIT_CONFIG_SYSTEM": "/real/system",
            "GIT_CONFIG": "/real/config",
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "credential.helper",
            "GIT_CONFIG_VALUE_0": "store",
            "GIT_CONFIG_PARAMETERS": "'credential.helper'='store'",
            "GIT_CONFIG_NOSYSTEM": "0",
            "GIT_ASKPASS": "/real/askpass",
            "SSH_ASKPASS": "/real/askpass",
            "GIT_SSH": "/real/ssh",
            "GIT_SSH_COMMAND": "ssh -i /real/key",
            "GCM_INTERACTIVE": "never",
        }
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch, "home")
            home.mkdir()
            env = module.test_env(
                {"HOME": scratch, "PATH": "/bin", "GIT_EDITOR": "true", **overrides},
                home,
            )
            left = sorted(set(overrides) & set(env) - {"GIT_CONFIG_NOSYSTEM"})
            self.assertEqual(left, [])
            self.assertEqual(env["GIT_CONFIG_NOSYSTEM"], "1")
            # No GIT_* name is on the allowlist, harmless ones included.
            self.assertNotIn("GIT_EDITOR", env)
            self.assertEqual(env["PATH"], "/bin")

    def test_a_relative_cargo_home_links_to_the_real_caches(self):
        # The tests run in another directory, so a relative CARGO_HOME is
        # resolved against the caller's.
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            real = Path(scratch, "real-cargo")
            (real / "registry").mkdir(parents=True)
            home = Path(scratch, "home")
            home.mkdir()
            cwd = os.getcwd()
            os.chdir(scratch)
            try:
                env = module.test_env(
                    {
                        "HOME": scratch,
                        "PATH": "/bin",
                        "CARGO_HOME": "real-cargo",
                        "RUSTUP_HOME": "rustup",
                    },
                    home,
                )
            finally:
                os.chdir(cwd)
            link = Path(env["CARGO_HOME"], "registry")
            self.assertTrue(link.is_dir())
            self.assertEqual(link.resolve(), real.resolve() / "registry")
            rustup = Path(env["RUSTUP_HOME"])
            self.assertTrue(rustup.is_absolute())
            self.assertEqual(rustup.resolve(), Path(scratch).resolve() / "rustup")

    def test_xdg_directories_follow_the_scratch_home(self):
        # gh and git read their config through XDG_CONFIG_HOME when it is set.
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch, "home")
            home.mkdir()
            names = ("CONFIG", "DATA", "STATE", "CACHE")
            real = {f"XDG_{name}_HOME": f"{scratch}/{name}" for name in names}
            env = module.test_env({"HOME": scratch, "PATH": "/bin", **real}, home)
            for key in real:
                self.assertIn(home, Path(env[key]).parents, key)
            self.assertEqual(env["PATH"], "/bin")

    def test_a_runner_the_run_removed_cannot_isolate(self):
        # The change adds the Python runner, so without the fix it is gone.
        module = self.module()
        with tempfile.TemporaryDirectory() as tree:
            command = [sys.executable, str(Path(tree, "scripts/run-python-tests.py"))]
            gone = {"scripts/run-python-tests.py"}
            outcome, _ = module.run(command, tree, 30, dict(os.environ), gone)
            self.assertEqual(outcome, "cannot-isolate")
            outcome, _ = module.run(command, tree, 30, dict(os.environ))
            self.assertEqual(outcome, "inconclusive")

    def test_an_unexpected_success_beside_missing_api_is_a_failure(self):
        # What scripts/run-python-tests.py prints when one test needs a file
        # the run put back and another, marked expectedFailure, passes.
        module = self.module()
        output = (
            "\n" + "=" * 70 + "\nFAIL: tests.test_a.T.test_new\n" + "-" * 70 + "\n"
            "Traceback (most recent call last):\n"
            "AttributeError: module 'extra' has no attribute 'twice'\n"
            "\n" + "=" * 70 + "\nUNEXPECTED SUCCESS: tests.test_a.T.test_old\n"
            "Ran 2 tests in 0.010s across 1 jobs\n"
            "FAILED (failures=1, unexpected successes=1)\n"
        )
        command = [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write(sys.argv[1]); sys.exit(1)",
            output,
        ]
        with tempfile.TemporaryDirectory() as tree:
            outcome, _ = module.run(
                command, tree, 30, dict(os.environ), gone=["extra.py"]
            )
        self.assertEqual(outcome, "fails-without-fix")

    def test_a_package_module_the_run_removed_cannot_isolate(self):
        # Python names a module in a package by its dotted path, not its file.
        module = self.module()
        output = (
            "\n" + "=" * 70 + "\nERROR: tests.test_a.T.test_new\n" + "-" * 70 + "\n"
            "Traceback (most recent call last):\n"
            "ModuleNotFoundError: No module named 'pkg.foo'\n"
            "Ran 1 test in 0.010s across 1 jobs\n"
            "FAILED (errors=1)\n"
        )
        command = [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write(sys.argv[1]); sys.exit(1)",
            output,
        ]
        for gone in (["pkg/foo.py"], ["pkg/foo/__init__.py"]):
            with tempfile.TemporaryDirectory() as tree:
                outcome, _ = module.run(command, tree, 30, dict(os.environ), gone=gone)
            self.assertEqual(outcome, "cannot-isolate", gone)

    def test_a_runtime_error_inside_a_restored_file_is_a_caught_defect(self):
        # The unfixed lib.py raises the AttributeError the fix removes; its
        # frame names lib.py, but the error names no missing API.
        module = self.module()
        output = (
            "\n" + "=" * 70 + "\nERROR: tests.test_a.T.test_half\n" + "-" * 70 + "\n"
            "Traceback (most recent call last):\n"
            '  File "/tmp/tree/tests/test_a.py", line 9, in test_half\n'
            "    lib.half(None)\n"
            '  File "/tmp/tree/lib.py", line 2, in half\n'
            "    return n.real / 2\n"
            "AttributeError: 'NoneType' object has no attribute 'real'\n"
            "Ran 1 test in 0.010s across 1 jobs\n"
            "FAILED (errors=1)\n"
        )
        command = [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write(sys.argv[1]); sys.exit(1)",
            output,
        ]
        with tempfile.TemporaryDirectory() as tree:
            outcome, _ = module.run(
                command, tree, 30, dict(os.environ), gone=["lib.py"]
            )
        self.assertEqual(outcome, "fails-without-fix")

    def test_changed_sources_with_unit_tests_are_not_isolated(self):
        # A name git would read as a glob is matched as itself.
        names = ("src/[x].rs", "src/a.rs", "src/b.rs")
        report = self.without_fix(
            {name: "fn f() {}\n" for name in names},
            {
                "src/[x].rs": "#[test]\nfn t() {}\n",
                "src/a.rs": "fn f() {}\n#[test]\nfn t() {}\n",
                "src/b.rs": "fn g() {}\n",
                "src/new.rs": "#[test]\nfn t() {}\n",
                "src/x.rs": "fn f() {}\n",
            },
        )
        self.assertEqual(
            report["not_isolated"], ["src/[x].rs", "src/a.rs", "src/new.rs"]
        )

    def test_unit_tests_are_found_when_run_from_a_subdirectory(self):
        # Changed paths are relative to the top, wherever the script starts.
        report = self.without_fix(
            {"src/a.rs": "fn f() {}\n", "docs/x": ""},
            {"src/a.rs": "fn f() {}\n#[test]\nfn t() {}\n"},
            subdir="docs",
        )
        self.assertEqual(report["not_isolated"], ["src/a.rs"])

    def test_interpreter_probes_run_isolated_from_the_checkout(self):
        # The task-tools probe imports cryptography: one planted in the
        # directory it is started from must not load, and it gets no secret.
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            checkout = Path(scratch, "checkout")
            checkout.mkdir()
            planted = Path(scratch, "planted")
            (checkout / "cryptography.py").write_text(
                "open({!r}, 'w').close()\n".format(str(planted))
            )
            seen = Path(scratch, "seen")
            probe = Path(scratch, "tools", "bin", "python")
            probe.parent.mkdir(parents=True)
            probe.write_text(
                "#!/bin/sh\n"
                "{{ pwd; echo \"$@\"; env; }} > '{}'\n"
                "exec '{}' \"$@\"\n".format(seen, sys.executable)
            )
            probe.chmod(0o700)
            home = Path(scratch, "home")
            home.mkdir()
            env = module.test_env(
                {
                    "HOME": scratch,
                    "PATH": os.environ["PATH"],
                    "CODETRIAL_TASK_TOOLS": str(probe.parents[1]),
                    "MY_API_KEY": "k",
                },
                home,
            )
            # Started from the checkout, as a reviewer would run it.
            code = (
                "import importlib.util, json, sys\n"
                "from pathlib import Path\n"
                "spec = importlib.util.spec_from_file_location('m', sys.argv[1])\n"
                "m = importlib.util.module_from_spec(spec)\n"
                "spec.loader.exec_module(m)\n"
                "m.gate_python(Path('.'), json.loads(sys.argv[2]))\n"
            )
            subprocess.run(
                [sys.executable, "-c", code, REVIEW / "test-without-fix.py"]
                + [json.dumps(env)],
                cwd=checkout,
                check=True,
            )
            self.assertFalse(planted.exists())
            where, args, *names = seen.read_text().splitlines()
            self.assertNotEqual(Path(where).resolve(), checkout.resolve())
            self.assertEqual(args.split()[0], "-I")
            self.assertFalse(any(n.startswith("MY_API_KEY=") for n in names))

    def test_compiled_in_reads_only_regular_sources_and_bounds_them(self):
        # A tracked link to /dev/zero, or a huge source, must not exhaust
        # memory; the run gets an address space too small for either. A FIFO
        # must not block it.
        with tempfile.TemporaryDirectory() as root:
            src = Path(root, "src")
            src.mkdir()
            (src / "zero.rs").symlink_to("/dev/zero")
            os.mkfifo(src / "pipe.rs")
            with open(src / "huge.rs", "wb") as huge:
                huge.truncate(3 << 30)
            (src / "lib.rs").write_text('#[path = "../tests/unit/a.rs"]\nmod a;\n')
            Path(root, "tests/unit").mkdir(parents=True)
            Path(root, "tests/unit/a.rs").write_text("")
            code = (
                "import importlib.util, resource, sys\n"
                "from pathlib import Path\n"
                "try:\n"
                "    resource.setrlimit(resource.RLIMIT_AS, (1 << 30, 1 << 30))\n"
                "except (ValueError, OSError):\n"
                "    sys.exit(77)\n"
                "spec = importlib.util.spec_from_file_location('m', sys.argv[1])\n"
                "m = importlib.util.module_from_spec(spec)\n"
                "spec.loader.exec_module(m)\n"
                "print(sorted(m.compiled_in(Path(sys.argv[2]).resolve())))\n"
            )
            result = subprocess.run(
                [sys.executable, "-c", code, REVIEW / "test-without-fix.py", root],
                capture_output=True,
                text=True,
                timeout=60,
            )
        # A sandbox or a hard limit already below 1 GiB refuses the cap, and
        # without it the bound is not what this test measures.
        if result.returncode == 77:
            self.skipTest("cannot set a 1 GiB RLIMIT_AS here")
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertEqual(result.stdout, "['tests/unit/a.rs']\n")

    def test_compiled_in_follows_links_to_regular_files_in_the_tree(self):
        # Cargo follows a linked source, so its #[path] chain counts; a link
        # out of the tree, or to a device, is not read.
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch, "root")
            src = root / "src"
            src.mkdir(parents=True)
            Path(root, "tests/unit").mkdir(parents=True)
            for name in ("a.rs", "b.rs"):
                Path(root, "tests/unit", name).write_text("")
            Path(root, "shared").mkdir()
            Path(root, "shared/real.rs").write_text(
                '#[path = "../tests/unit/a.rs"]\nmod a;\n'
            )
            (src / "linked.rs").symlink_to("../shared/real.rs")
            outside = Path(scratch, "outside.rs")
            outside.write_text('#[path = "../tests/unit/b.rs"]\nmod b;\n')
            (src / "out.rs").symlink_to(outside)
            (src / "zero.rs").symlink_to("/dev/zero")
            os.mkfifo(str(src / "pipe.rs"))
            # The scratch tree's own path can pass through a link.
            linked_root = Path(scratch, "linked-root")
            linked_root.symlink_to(root)
            for tree in (root.resolve(), linked_root):
                self.assertEqual(module.compiled_in(tree), {"tests/unit/a.rs"})

    def assert_env_filtered(self, dropped, kept):
        """test_env leaves every name in `dropped` out and passes every one in
        `kept` through unchanged."""
        module = self.module()
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch, "home")
            home.mkdir()
            env = module.test_env({"HOME": scratch, **dropped, **kept}, home)
        self.assertEqual(sorted(set(dropped) & set(env)), [])
        self.assertEqual({name: env.get(name) for name in kept}, kept)

    def test_paths_and_urls_that_reach_real_state_do_not_reach_the_tests(self):
        dropped = {
            "CODETRIAL_DB_PATH": "/real/codetrial.db",
            "CODETRIAL_CODEX_HOME": "/real/.codex",
            "CODETRIAL_REVIEW_DB": "/real/review.db",
            "CODETRIAL_PEER_AUDIO_DIR": "/real/audio",
            "CODETRIAL_MEMORY": "/real/memory.db",
            "CODETRIAL_PATH": "/real/codetrial",
            "CODETRIAL_DB": "/real/codetrial.db",
            "CODETRIAL_HOME": "/real/home",
            "CODETRIAL_DIR": "/real/dir",
            "XDG_RUNTIME_DIR": "/run/user/1000",
            "UPSTREAM": "https://user:pw@example.com/repo.git",
            "PROXY_URL": "http://me@proxy:3128",
            # Allowlisted names still go when their value holds a credential.
            "RUSTFLAGS": "-Lnative=https://user:pw@example.com/lib",
            "SSL_CERT_FILE": "-----BEGIN PRIVATE KEY-----\nabc\n",
        }
        kept = {
            "CODETRIAL_TASK_TOOLS": "/real/task-tools",
            "RUSTDOCFLAGS": "--html-in-header https://example.com/a@b",
            "PATH": "/bin",
        }
        self.assert_env_filtered(dropped, kept)

    def test_only_allowlisted_variables_reach_the_tests(self):
        # A name the runners do not need is left out whatever it says: one
        # that rewrites goldens, one that reaches a real service, one that
        # only changes a default.
        dropped = {
            "MY_SETTING": "x",
            "UPDATE_PROMPT_GOLDEN": "1",
            "UPDATE_EVIDENCE_GOLDEN": "1",
            "CODETRIAL_UPDATE_FIXTURES": "1",
            "CODETRIAL_DURATION_MIN": "30",
            "DATABASE_URL": "postgres://db/x",
            "AWS_PROFILE": "prod",
            "SSH_AUTH_SOCK": "/run/agent.sock",
            "PYTHONPATH": "/real/lib",
            "NODE_OPTIONS": "--require /real/hook.js",
            "LD_PRELOAD": "/real/hook.so",
            # Allowed by name, left out by its value.
            "http_proxy": "http://me:pw@proxy:3128",
        }
        kept = {
            # What scripts/test.sh and gate_python read to find the
            # interpreter, and the PATH every runner is looked up on.
            "PATH": "/usr/local/bin:/bin",
            "PYTHON": "/opt/python3.12",
            "TASK_PYTHON": "/opt/task/python",
            "CODETRIAL_TASK_TOOLS": "/real/task-tools",
            "LANG": "C.UTF-8",
            "LANGUAGE": "en",
            "LC_ALL": "C.UTF-8",
            "LC_CTYPE": "C.UTF-8",
            "TERM": "xterm",
            "TZ": "UTC",
            "USER": "u",
            "LOGNAME": "u",
            "SHELL": "/bin/sh",
            "CC": "clang",
            "CXX": "clang++",
            "AR": "ar",
            "PKG_CONFIG_PATH": "/usr/lib/pkgconfig",
            "SSL_CERT_FILE": "/etc/ssl/cert.pem",
            "SSL_CERT_DIR": "/etc/ssl/certs",
            "RUSTUP_TOOLCHAIN": "stable",
            "RUSTFLAGS": "-Cdebuginfo=0",
            "RUSTDOCFLAGS": "-Dwarnings",
            "RUST_BACKTRACE": "1",
            "RUST_MIN_STACK": "8388608",
            "CARGO_BUILD_JOBS": "4",
            "CARGO_TERM_COLOR": "never",
            "CARGO_INCREMENTAL": "0",
            "CARGO_NET_OFFLINE": "true",
            "FFMPEG": "/usr/bin/ffmpeg",
            "NO_COLOR": "1",
            "CI": "true",
            "HTTPS_PROXY": "http://proxy:3128",
            "no_proxy": "localhost",
        }
        self.assert_env_filtered(dropped, kept)

    def test_a_proxy_with_credentials_and_no_scheme_does_not_reach_the_tests(self):
        # curl and reqwest read a proxy without a scheme as http://, so a
        # user and password before its host are credentials all the same.
        # A proxy has no path worth keeping, so one with an @ only in a path
        # goes too.
        dropped = {
            "HTTPS_PROXY": "alice:s3cret@proxy:3128",
            "http_proxy": "alice@proxy:3128",
            "HTTP_PROXY": "http://proxy:3128/a@b",
            "https_proxy": "proxy:3128/a@b",
        }
        kept = {
            # A locale modifier is no credential.
            "LC_ALL": "de_DE@euro",
        }
        self.assert_env_filtered(dropped, kept)

    def test_a_gate_that_is_no_regular_file_is_reported_not_read(self):
        # A change can make scripts/test.sh a link to /dev/zero, which a
        # whole read never finishes, or a FIFO, whose open waits for a writer.
        module = self.module()
        for make in (
            lambda gate: gate.symlink_to("/dev/zero"),
            lambda gate: os.mkfifo(str(gate)),
        ):
            with tempfile.TemporaryDirectory() as root:
                gate = Path(root, "scripts", "test.sh")
                gate.parent.mkdir()
                make(gate)
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr):
                    isolated = module.isolated("tests/test_x.py", Path(root))
            self.assertFalse(isolated)
            self.assertIn("scripts/test.sh", stderr.getvalue())

    def test_an_entry_with_no_entry_point_at_the_head_is_an_error_there(self):
        # The head can lack what roots a test the unfixed tree ran; the
        # other entries and the report survive it.
        module = self.module()

        @contextlib.contextmanager
        def worktree(path, head):
            path.mkdir()
            yield path

        caught = [
            {"files": ["tests/gone.rs"], "outcome": "fails-without-fix"},
            {"files": ["tests/test_x.py"], "outcome": "fails-without-fix"},
        ]
        module.worktree = worktree
        module.entry_point = lambda path, root, python=None: (
            None if path == "tests/gone.rs" else (path, ["true"])
        )
        module.run = lambda command, cwd, timeout, env: ("passes-without-fix", "")
        with tempfile.TemporaryDirectory() as scratch:
            module.recheck(caught, Path(scratch, "head"), "HEAD", None, 60)
        self.assertEqual(caught[0]["at_head"], "error")
        self.assertEqual(caught[0]["outcome"], "fails-without-fix")
        self.assertIn("tests/gone.rs", caught[0]["head_tail"][0])
        self.assertEqual(caught[1]["at_head"], "passes")

    def test_an_unreadable_gate_is_reported_not_silently_unisolated(self):
        module = self.module()
        with tempfile.TemporaryDirectory() as root:
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                isolated = module.isolated("tests/test_x.py", Path(root))
        self.assertFalse(isolated)
        self.assertIn("scripts/test.sh", stderr.getvalue())
        self.assertIn("tests/test_x.py", stderr.getvalue())

    def test_fixed_paths_are_literal_pathspecs(self):
        # As a pathspec, a fix file named :tests names the tests/ directory,
        # so removing or restoring it as one would take the test with it.
        test = (
            "import sys\nimport unittest\nfrom pathlib import Path\n\n"
            "sys.path.insert(0, str(Path(__file__).resolve().parents[1]))\n"
            "import lib\n\n\nclass T(unittest.TestCase):\n"
            "    def test(self):\n        {}\n"
        )
        base = {
            "lib.py": "def half(n):\n    return n / 2\n",
            "scripts/run-python-tests.py": (
                ROOT / "scripts/run-python-tests.py"
            ).read_text(),
            "tests/test_t.py": test.format("pass"),
        }
        fix = {
            "lib.py": "def half(n):\n    return n // 2\n",
            "tests/test_t.py": test.format("self.assertEqual(lib.half(3), 1)"),
        }
        for name, before in (("added", {}), ("changed", {":tests": "old\n"})):
            with self.subTest(name):
                report = self.without_fix(
                    dict(base, **before), dict(fix, **{":tests": "new\n"})
                )
                self.assertEqual(
                    [r["outcome"] for r in report["results"]], ["fails-without-fix"]
                )

    def test_a_git_failure_in_the_scratch_tree_is_reported(self):
        with tempfile.TemporaryDirectory() as bin_dir:
            real = shutil.which("git")
            wrapper = Path(bin_dir, "git")
            wrapper.write_text(
                "#!/bin/sh\n"
                'for arg; do [ "$arg" = checkout ] && { echo refused >&2; exit 1; }; done\n'
                'exec "' + real + '" "$@"\n'
            )
            wrapper.chmod(0o700)
            env = dict(os.environ, PATH=bin_dir + os.pathsep + os.environ["PATH"])
            result = self.without_fix(
                {"lib.py": "X = 1\n"},
                {"lib.py": "X = 2\n", "tests/test_x.py": "import unittest\n"},
                env,
                status=1,
            )
        self.assertEqual(result.stderr, "test-without-fix: refused\n")

    def test_each_added_test_runs_against_the_unfixed_code(self):
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            def write(path, text):
                Path(repo, path).parent.mkdir(parents=True, exist_ok=True)
                Path(repo, path).write_text(text)

            git("init", "-q", "-b", "main")
            write("lib.py", "def half(n):\n    return n / 2\n")
            write("notes.py", "NOTE = 'kept for the base'\n" * 3)
            write(
                "scripts/run-python-tests.py",
                (ROOT / "scripts/run-python-tests.py").read_text(),
            )
            git("add", ".")
            git("commit", "-qm", "Start")
            base = git("rev-parse", "HEAD")
            # The fix: integer halving, plus a helper only the fix adds.
            write("lib.py", "def half(n):\n    return n // 2\n")
            write("extra.py", "def twice(n):\n    return 2 * n\n")
            # The runner loads a file by path, so a test finds lib.py at the root.
            test = (
                "import sys\nimport unittest\nfrom pathlib import Path\n\n"
                "sys.path.insert(0, str(Path(__file__).resolve().parents[1]))\n"
                "import {mod}\n\n\nclass T(unittest.TestCase):\n"
                "    def test(self):\n        {check}\n"
            )
            write(
                "tests/test_catches.py",
                test.format(mod="lib", check="self.assertEqual(lib.half(3), 1)"),
            )
            write(
                "tests/test_blind.py",
                test.format(mod="lib", check="self.assertEqual(lib.half(4), 2)"),
            )
            write(
                "tests/test_needs_api.py",
                test.format(mod="extra", check="self.assertEqual(extra.twice(2), 4)"),
            )
            write(
                "tests/test_skips.py",
                "import unittest\n\n\nclass T(unittest.TestCase):\n"
                "    @unittest.skip('later')\n    def test(self):\n        pass\n",
            )
            write("tests/data.txt", "fixture\n")
            # A helper moved into tests/: its old path is a fix to restore.
            git("mv", "notes.py", "tests/notes.py")
            git("add", ".")
            git("commit", "-qm", "Fix halving")
            result = subprocess.run(
                [
                    sys.executable,
                    str(REVIEW / "test-without-fix.py"),
                    "--base",
                    base,
                    "--head",
                    "HEAD",
                ],
                cwd=repo,
                capture_output=True,
                text=True,
                env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(
                {r["entry"]: r["outcome"] for r in report["results"]},
                {
                    "tests/test_catches.py": "fails-without-fix",
                    "tests/test_blind.py": "passes-without-fix",
                    "tests/test_needs_api.py": "cannot-isolate",
                    "tests/test_skips.py": "no-tests-ran",
                },
            )
            self.assertEqual(
                sorted(report["restored"]), ["extra.py", "lib.py", "notes.py"]
            )
            self.assertEqual(report["unrunnable"], ["tests/data.txt", "tests/notes.py"])
            # The scratch worktree is gone and the checkout is untouched.
            self.assertEqual(git("worktree", "list").count("\n"), 0)
            self.assertIn("//", Path(repo, "lib.py").read_text())


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class ReviewBundleTests(unittest.TestCase):
    def bundle(
        self,
        *args,
        env=(),
        files=BUNDLE_FILES,
        out=None,
        pr=BUNDLE_PR,
        cwd=None,
        path=None,
    ):
        with tempfile.TemporaryDirectory() as scratch:
            out = out or scratch
            result = run_fake(
                BUNDLE,
                [5, out, *args],
                FAKE_GH_BUNDLE,
                {
                    "FAKE_PR": json.dumps(pr),
                    "FAKE_DIFF": DIFF,
                    "FAKE_FILES": "".join(json.dumps(f) + "\n" for f in files),
                },
                cwd=cwd,
                env=env,
                path=path,
            )
            written = {
                str(p.relative_to(out)): p.read_text()
                for p in Path(out).rglob("*")
                if p.is_file()
            }
        return result, written

    def test_maps_files_to_rules_and_numbers_the_right_side(self):
        result, written = self.bundle()
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads(result.stdout)
        self.assertEqual(json.loads(written["manifest.json"]), manifest)
        self.assertEqual((manifest["head"], manifest["closes"]), ("h1", [9]))
        rules = {f["path"]: f["rules"] for f in manifest["files"]}
        self.assertEqual(rules["web/a.js"], ["browser.md"])
        # No pattern covers a .txt under web/, so it is named, not skipped.
        self.assertEqual(manifest["unruled"], ["web/a b.txt"])
        self.assertEqual(manifest["updatedAt"], "T1")
        # A contributor's diff never goes to an outside reviewer; the
        # account's own PR may.
        self.assertEqual(
            (manifest["author"], manifest["outside_reviewers"]),
            ("contributor", "refused"),
        )
        own, _ = self.bundle(env={"FAKE_VIEWER": "contributor"})
        self.assertEqual(json.loads(own.stdout)["outside_reviewers"], "allowed")
        self.assertTrue(manifest["files_complete"])
        self.assertEqual(
            json.loads(written["talk.json"]), {"reviews": [], "comments": []}
        )
        # Every changed file but the deleted one is read once, here.
        self.assertEqual(written["head/web/a.js"], "at head\n")
        self.assertEqual(written["head/web/a b.txt"], "spaced\n")
        self.assertEqual(manifest["not_at_head"], ["web/gone.js", "web/old.js"])
        statuses = {entry["path"]: entry["status"] for entry in manifest["files"]}
        self.assertEqual(
            (statuses["web/gone.js"], statuses["web/old.js"]), ("added", "removed")
        )
        self.assertNotIn("not read", result.stderr)
        self.assertEqual(len(written["threads.tsv"].splitlines()), 2)
        # The sweep's resolve and refine steps address a thread by id and url.
        self.assertEqual(
            [line.split("\t")[-2:] for line in written["threads.tsv"].splitlines()],
            [
                ["PRRT_1", "https://x/discussion_r1"],
                ["PRRT_2", "https://x/discussion_r2"],
            ],
        )
        # A point made in a reply counts as raised, so replies are kept.
        self.assertEqual(json.loads(written["comments.json"])[0]["reply"], True)
        self.assertIsNone(manifest["since"])
        numbered = written["numbered.txt"]
        self.assertIn("    10  keep\n       --- x\n    11 +new\n", numbered)
        self.assertIn("## web/old.js\n(deleted)\n", numbered)
        self.assertNotIn("since.diff", written)
        # Synthetic h1 is deliberately not a full SHA: optional private
        # experience preparation must report its limitation without failing
        # the otherwise valid review bundle.
        for status in ("experience-status.json", "experience-context-status.json"):
            self.assertEqual(json.loads(written[status])["outcome"], "unavailable")
        self.assertNotIn("experience-start.json", written)
        self.assertIn("full manifest head", written["experience-begin.stderr"])
        self.assertIn("Local experience unavailable", written["experience.md"])

    def test_since_needs_enough_of_a_sha_to_name_a_commit(self):
        # A 1-digit prefix of the head would read as the head and review all.
        result, _ = self.bundle("--since", "a")
        self.assertEqual(result.returncode, 2)
        self.assertIn("at least 7 hex digits", result.stderr)

    def test_a_pr_past_the_file_listing_limit_says_it_is_partial(self):
        result, _ = self.bundle(pr=dict(BUNDLE_PR, changedFiles=3001))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(json.loads(result.stdout)["files_complete"])
        self.assertIn("changes 3001 files and GitHub listed 4", result.stderr)

    def test_each_path_a_rule_applies_to_loads_that_rule(self):
        # A rule's "Applies to" line scopes it; rules/paths is what the bundle
        # routes by. A path named in the first and not routed by the second is
        # a rule no reviewer of that file ever reads.
        tracked = subprocess.run(
            ["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True
        ).stdout.split()
        routes = [
            line.split()
            for line in (REVIEW / "rules" / "paths").read_text().splitlines()
            if line.strip() and not line.startswith("#")
        ]
        for rule in sorted((REVIEW / "rules").glob("*.md")):
            if rule.name == "general.md":
                continue
            text = rule.read_text()
            for scope in re.findall(r"^Applies to: (.*?)\n\n", text, re.M | re.S):
                # Paths only: a constant named beside its file is not one.
                for named in re.findall(r"`([^`]*[/.][^`]*)`", scope):
                    files = [t for t in tracked if fnmatch.fnmatchcase(t, named)]
                    with self.subTest(rule=rule.name, path=named):
                        self.assertTrue(files, "names no tracked file")
                        for path in files:
                            self.assertIn(
                                rule.name,
                                {r for p, r in routes if fnmatch.fnmatchcase(path, p)},
                                path,
                            )

    def test_a_symbol_route_matches_whole_identifiers_of_the_file_language(self):
        # In JavaScript `$` is an identifier character, so `$NAME` is not NAME;
        # in Rust `$name` is a macro metavariable and still names `name`.
        diff = "".join(
            f"diff --git a/{p} b/{p}\n--- a/{p}\n+++ b/{p}\n@@ -1,0 +1,1 @@\n+{t}\n"
            for p, t in (
                ("web/a.js", "const $MEDIA_ERR_SRC_NOT_SUPPORTED = 4;"),
                ("web/b.js", "if (e.code === MEDIA_ERR_SRC_NOT_SUPPORTED) {}"),
                ("src/m.rs", "($MEDIA_ERR_SRC_NOT_SUPPORTED:expr) => {}"),
            )
        )
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "files.json").write_text(
                json.dumps([{"path": p} for p in ("web/a.js", "web/b.js", "src/m.rs")])
            )
            (scratch / "pr.diff").write_text(diff)
            (scratch / "paths").write_text(
                "symbol:MEDIA_ERR_SRC_NOT_SUPPORTED browser.md\n"
            )
            result = subprocess.run(
                [sys.executable, str(REVIEW / "route-rules.py")]
                + [str(scratch / n) for n in ("files.json", "pr.diff", "paths")],
                capture_output=True,
                text=True,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            {f["path"]: f["rules"] for f in json.loads(result.stdout)},
            {"web/a.js": [], "web/b.js": ["browser.md"], "src/m.rs": ["browser.md"]},
        )

    def test_a_renamed_file_reads_removed_lines_in_their_old_language(self):
        # A Rust file renamed to JavaScript: its removed `$name` is a macro
        # metavariable naming `name`, not a JavaScript `$name`.
        diff = (
            "diff --git a/src/m.rs b/web/m.js\nsimilarity index 50%\n"
            "rename from src/m.rs\nrename to web/m.js\n--- a/src/m.rs\n"
            "+++ b/web/m.js\n@@ -1,1 +1,1 @@\n"
            "-($MEDIA_ERR_SRC_NOT_SUPPORTED:expr) => {}\n+const a = 1;\n"
        )
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "files.json").write_text(json.dumps([{"path": "web/m.js"}]))
            (scratch / "pr.diff").write_text(diff)
            (scratch / "paths").write_text(
                "symbol:MEDIA_ERR_SRC_NOT_SUPPORTED browser.md\n"
            )
            result = subprocess.run(
                [sys.executable, str(REVIEW / "route-rules.py")]
                + [str(scratch / n) for n in ("files.json", "pr.diff", "paths")],
                capture_output=True,
                text=True,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)[0]["rules"], ["browser.md"])

    def test_a_malformed_hunk_fails_routing_instead_of_dropping_its_symbols(self):
        # The hunk promises two added lines and the diff ends after one, so
        # the symbol on a line the parser never read could select a rule.
        diff = "diff --git a/src/m.rs b/src/m.rs\n@@ -1,0 +1,2 @@\n+let a = 1;\n"
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "files.json").write_text(json.dumps([{"path": "src/m.rs"}]))
            (scratch / "pr.diff").write_text(diff)
            (scratch / "paths").write_text("symbol:MEDIA_* browser.md\n")
            result = subprocess.run(
                [sys.executable, str(REVIEW / "route-rules.py")]
                + [str(scratch / n) for n in ("files.json", "pr.diff", "paths")],
                capture_output=True,
                text=True,
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("src/m.rs: the diff ends inside a hunk", result.stderr)

    def test_positional_scripts_print_usage_on_a_wrong_argument_count(self):
        for script, count in (
            (REVIEW / "compare-inputs.py", 5),
            (REVIEW / "route-rules.py", 3),
            (SKILLS / "codetrial-triage" / "clean-rebase.py", 3),
        ):
            for argv in (["x"] * (count - 1), ["x"] * (count + 1)):
                with self.subTest(script=script.name, given=len(argv)):
                    result = subprocess.run(
                        [sys.executable, str(script), *argv],
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(
                        (result.returncode, result.stdout), (2, ""), result.stderr
                    )
                    self.assertTrue(
                        result.stderr.startswith("usage: " + script.name),
                        result.stderr,
                    )

    def test_an_earlier_head_gives_the_new_work_only_when_it_is_an_ancestor(self):
        result, written = self.bundle("--since", "c0ffee1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            json.loads(result.stdout)["since"], {"from": "c0ffee1", "status": "ahead"}
        )
        self.assertIn("since.txt", written)
        result, written = self.bundle(
            "--since", "c0ffee1", env={"FAKE_COMPARE": "diverged"}
        )
        since = json.loads(result.stdout)["since"]
        self.assertEqual(since["status"], "diverged")
        self.assertIn("whole diff", since["why"])
        self.assertNotIn("since.diff", written)

    def rewritten_bundle(
        self,
        repo,
        since,
        head,
        base,
        *args,
        compare="diverged",
        out=None,
        env=(),
        path=None,
    ):
        # Real commits in a real repository; only the PR metadata is fake. The
        # one listed file is removed, so nothing is read from the fake at head.
        return self.bundle(
            "--since",
            since,
            *args,
            files=[BUNDLE_FILES[2]],
            pr=dict(BUNDLE_PR, headRefOid=head, baseRefOid=base),
            cwd=repo,
            out=out,
            path=path,
            env={
                "FAKE_COMPARE": compare,
                "FAKE_AFTER": f"{head} {base}",
                "FAKE_SINCE": since,
                "FAKE_HEAD": head,
            }
            | dict(env),
        )

    def history(self, repo):
        """A branch at old on main0; main1 adds a file, main2 changes its line."""

        def git(*args):
            return support.git(repo, *args)

        def commit(text, subject, change_id=None, path="a.js", body="Why it changes."):
            Path(repo, path).write_text(text)
            git("add", ".")
            trailer = f"\n\nChange-Id: I{change_id * 40}" if change_id else ""
            git("commit", "-qm", f"{subject}\n\n{body}{trailer}")
            return git("rev-parse", "HEAD")

        git("init", "-q", "-b", "main")
        git("config", "core.autocrlf", "false")
        main0 = commit("one\ntwo\nthree\n", "Start")
        git("checkout", "-qb", "work")
        old = commit("one\nTWO\nthree\n", "Change two", "a")
        git("checkout", "-q", "main")
        main1 = commit("other\n", "Add another file", path="b.js")
        main2 = commit("one\n2\nthree\n", "Change the line too")
        return git, commit, {"main0": main0, "main1": main1, "main2": main2, "old": old}

    def test_a_rewrite_on_one_base_gives_the_tree_diff(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            for compare in ("diverged", "behind"):
                with self.subTest(compare=compare):
                    result, written = self.rewritten_bundle(
                        repo, at["old"], head, at["main0"], compare=compare
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    since = json.loads(result.stdout)["since"]
                    self.assertEqual(since["status"], "rewritten")
                    self.assertEqual(since["old_base"], at["main0"])
                    self.assertEqual(since["new_base"], at["main0"])
                    self.assertIn("+four", written["since.diff"])
                    self.assertNotIn("+TWO", written["since.diff"])
                    self.assertIn("+four", written["since.txt"])
                    self.assertIn("since.range-diff.txt", written)

    def test_a_base_that_moved_on_the_pr_gets_a_full_review(self):
        # The base rewinds past a commit the old head was built on, and the
        # contributor folds that commit into the PR with the same tree. Today's
        # base gives both heads one merge base, so the tree diff is empty
        # although the folded lines were never reviewed.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "dropped", at["main0"])
            commit("one\ntwo\nthree\n", "Add a file", path="c.js")
            old = commit("one\nTWO\nthree\n", "Change two", "a")
            git("checkout", "-qb", "new", at["main0"])
            git("checkout", "-q", old, "--", ".")
            head = commit("one\nTWO\nthree\n", "Change two", "b")
            for compare in ("diverged", "ahead 0"):
                with self.subTest(compare=compare):
                    result, written = self.rewritten_bundle(
                        repo,
                        old,
                        head,
                        at["main0"],
                        compare=compare,
                        env={"FAKE_BASE_MOVES": "1"},
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    since = json.loads(result.stdout)["since"]
                    self.assertEqual(since["status"], "base-moved")
                    self.assertIn("whole diff is reviewed", since["why"])
                    self.assertNotIn("since.diff", written)
            result, _ = self.rewritten_bundle(repo, old, head, at["main0"])
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rewritten")

    def test_a_conflict_free_rebase_shows_every_commit_unchanged(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main1"])
            # A hook-driven rechain gives the same commit a new Change-Id.
            head = commit("one\nTWO\nthree\n", "Change two", "b")
            result, written = self.rewritten_bundle(repo, at["old"], head, at["main1"])
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "rebased")
            self.assertEqual(since["old_base"], at["main0"])
            self.assertEqual(since["new_base"], at["main1"])
            self.assertTrue(since["unchanged"])
            self.assertEqual(since["base_touch"], ["b.js"])
            lines = written["since.range-diff.txt"].splitlines()
            self.assertEqual(len(lines), 1, lines)
            self.assertIn(" = ", lines[0])
            self.assertNotIn("since.diff", written)

    def test_a_test_directory_belongs_to_the_tool_that_builds_it(self):
        # tools/check-structure declares tests/check-structure/end_to_end.rs
        # as its own test; the root crate never compiles it.
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            git("init", "-q", "-b", "main")
            main0 = support.commit_files(
                repo,
                {
                    "tools/check-structure/Cargo.toml": "start\n",
                    "tools/check-structure/src/lib.rs": "start\n",
                    "tests/check-structure/end_to_end.rs": "start\n",
                    "src/main.rs": "start\n",
                },
            )
            pr = {"tests/check-structure/end_to_end.rs": "changed\n"}
            git("checkout", "-qb", "old")
            old = support.commit_files(repo, pr)
            git("checkout", "-q", "main")
            main1 = support.commit_files(
                repo,
                {
                    "tools/check-structure/src/lib.rs": "moved\n",
                    "src/main.rs": "moved\n",
                },
            )
            git("checkout", "-qb", "new")
            new = support.commit_files(repo, pr)
            result, _ = self.rewritten_bundle(repo, old, new, main1)
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["old_base"], main0)
            self.assertEqual(since["base_touch"], ["tools/check-structure/src/lib.rs"])

            git("checkout", "-qb", "base-without-tool", main0)
            git("rm", "-r", "-q", "tools/check-structure")
            git("commit", "-qm", "Remove tool")
            removed = git("rev-parse", "HEAD")
            git("checkout", "-qb", "tool-removed")
            new = support.commit_files(repo, pr)
            result, _ = self.rewritten_bundle(repo, old, new, removed)
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertTrue(since["unchanged"])
            self.assertEqual(
                since["base_touch"],
                [
                    "tools/check-structure/Cargo.toml",
                    "tools/check-structure/src/lib.rs",
                ],
            )

    def test_a_base_change_anywhere_in_the_prs_code_tree_blocks_reuse(self):
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            paths = [
                "Cargo.lock",
                "src/token.rs",
                "src/web/token.rs",
                "tests/web/token.rs",
                "web/page.js",
                "tools/x/src/lib.rs",
                "tools/x/Cargo.toml",
                "tools/y/src/lib.rs",
                "README.md",
            ]
            git("init", "-q", "-b", "main")
            main0 = support.commit_files(repo, {path: "start\n" for path in paths})
            pr = {"src/token.rs": "changed\n", "tools/x/src/lib.rs": "changed\n"}
            git("checkout", "-qb", "old")
            old = support.commit_files(repo, pr)
            git("checkout", "-q", "main")
            # A caller in another directory of src/, its test, and the rest.
            main1 = support.commit_files(
                repo, {path: "moved\n" for path in paths if path not in pr}
            )
            git("checkout", "-qb", "new")
            new = support.commit_files(repo, pr)
            result, _ = self.rewritten_bundle(repo, old, new, main1)
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["old_base"], main0)
            self.assertTrue(since["unchanged"])
            self.assertEqual(
                sorted(since["base_touch"]),
                [
                    "Cargo.lock",
                    "src/web/token.rs",
                    "tests/web/token.rs",
                    "tools/x/Cargo.toml",
                    "web/page.js",
                ],
            )

    def test_a_base_change_to_the_other_side_of_the_wire_blocks_reuse(self):
        # A report producer outside the topic declarations can change what
        # an unchanged browser parser sees.
        with tempfile.TemporaryDirectory() as repo:

            def git(*args):
                return support.git(repo, *args)

            paths = ["src/protocol.rs", "src/runtime.rs", "src/livekit/report.rs"]
            git("init", "-q", "-b", "main")
            main0 = support.commit_files(
                repo, {path: "start\n" for path in [*paths, "web/lib.js"]}
            )
            pr = {"web/lib.js": "changed\n"}
            git("checkout", "-qb", "old")
            old = support.commit_files(repo, pr)
            git("checkout", "-q", "main")
            main1 = support.commit_files(repo, {path: "moved\n" for path in paths})
            git("checkout", "-qb", "new")
            new = support.commit_files(repo, pr)
            result, _ = self.rewritten_bundle(repo, old, new, main1)
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["old_base"], main0)
            self.assertTrue(since["unchanged"])
            self.assertEqual(sorted(since["base_touch"]), sorted(paths))

    def test_every_routine_hygiene_text_is_one_hygiene_sh_posts(self):
        # clean-rebase.py keeps its own copy of the requests; one hygiene.sh
        # reworded would turn the routine post into new discussion.
        spec = importlib.util.spec_from_file_location(
            "clean_rebase", SKILLS / "codetrial-triage" / "clean-rebase.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        posted = (
            (SKILLS / "codetrial-triage" / "hygiene.sh")
            .read_text()
            .replace("'\\''", "'")
            .replace('\\"', '"')
        )
        for text in module.HYGIENE:
            with self.subTest(text=text):
                self.assertIn('"' + text + '"', posted)

    def test_rebase_skip_needs_current_evidence_and_complete_discussion(self):
        import sqlite3

        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as out,
        ):
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "unrelated", at["main0"])
            kit_dir = Path(repo, ".claude/skills/codetrial-review")
            kit_dir.mkdir(parents=True)
            base = commit(
                "base change",
                "unrelated helper",
                path=".claude/skills/codetrial-review/helper.py",
            )
            git("checkout", "-qb", "new", base)
            head = commit("one\nTWO\nthree\n", "Change two", "b")
            result, _ = self.rewritten_bundle(repo, at["old"][:9], head, base, out=out)
            self.assertEqual(result.returncode, 0, result.stderr)
            bundle = Path(out)
            manifest = json.loads((bundle / "manifest.json").read_text())
            self.assertEqual(
                (manifest["since"]["unchanged"], manifest["since"]["base_touch"]),
                (True, []),
            )
            manifest.update(files_complete=True)
            (bundle / "manifest.json").write_text(json.dumps(manifest))
            db_path = bundle / "review.db"
            report = dict(
                pr=5,
                kit_base_fingerprint=manifest["kit_base_fingerprint"],
                kit_worktree_fingerprint=manifest.get("kit_worktree_fingerprint"),
                models={"orchestrator": "model-a"},
                lenses=["scope", "contracts", "trust", "failure"]
                + ["latency", "tests", "register", "ui"],
            )
            now = datetime.now(timezone.utc).replace(microsecond=0)
            reviewed = (now - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
            report["discussion_read_at"] = (now - timedelta(days=2)).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            )
            later = now.strftime("%Y-%m-%dT%H:%M:%SZ")
            api = {
                "data": {
                    "viewer": {"login": "maint"},
                    "repository": {
                        "pullRequest": {
                            "headRefOid": head,
                            "baseRefOid": base,
                            "updatedAt": manifest["updatedAt"],
                            "lastEditedAt": None,
                            "closingIssuesReferences": {"totalCount": 0, "nodes": []},
                            "timelineItems": {"filteredCount": 0, "nodes": []},
                            "reviews": {"totalCount": 0, "nodes": []},
                            "comments": {"totalCount": 0, "nodes": []},
                        }
                    },
                }
            }
            rest = dict(
                head=dict(sha=head),
                base=dict(sha=base),
                updated_at=manifest["updatedAt"],
                review_comments=0,
            )
            (bundle / "comments.json").write_text("[]")
            (bundle / "talk.json").write_text('{"reviews":[],"comments":[]}')

            def decide():
                proc = run_fake(
                    REVIEW_PICK,
                    ["--unchanged", out, "model-a"],
                    '#!/bin/sh\nif [ "$2" = graphql ]; then printf %s "$4" > "$QUERY"; '
                    'cat "$GRAPH"; else cat "$REST"; fi\n',
                    {"GRAPH": json.dumps(api), "REST": json.dumps(rest)},
                    cwd=repo,
                    env={"CODETRIAL_MEMORY": str(db_path), "QUERY": str(bundle / "q")},
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.last_decision = json.loads(proc.stdout)
                return self.last_decision["skip"]

            self.assertFalse(decide())
            old_bundle = bundle / "old-review"
            old_bundle.mkdir()
            (old_bundle / "manifest.json").write_text(
                json.dumps(
                    dict(
                        manifest,
                        head=at["old"],
                        base=at["main0"],
                        discussion_read_at=report["discussion_read_at"],
                    )
                )
            )
            (old_bundle / "pr.diff").write_text(git("diff", at["main0"], at["old"]))
            (old_bundle / "report.json").write_text(
                json.dumps(
                    dict(
                        schema_version=1,
                        head=at["old"],
                        outcome="complete",
                        models={"orchestrator": "model-a"},
                        lenses=report["lenses"],
                        findings=[],
                    )
                )
            )
            lifecycle = [sys.executable, str(REVIEW / "review-lifecycle.py")]
            for args in (
                ["begin"],
                [
                    "finish",
                    "--report",
                    str(old_bundle / "report.json"),
                    "--db",
                    str(db_path),
                ],
            ):
                proc = subprocess.run(
                    [*lifecycle, *args, "--bundle", str(old_bundle)],
                    cwd=repo,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(decide(), self.last_decision)
            with sqlite3.connect(db_path) as db:
                run_id, raw = db.execute(
                    "SELECT run_id,report FROM local_review_runs"
                ).fetchone()
                payload = json.loads(raw)
                self.assertEqual(payload["report"]["pr"], 5)
                self.assertEqual(
                    payload["report"]["discussion_read_at"],
                    report["discussion_read_at"],
                )

                def record(data, at=reviewed):
                    db.execute(
                        "UPDATE local_review_runs SET created=?,report=?",
                        (at, json.dumps(dict(payload, report=data))),
                    )
                    db.commit()

                record(report)
                self.assertTrue(decide(), self.last_decision)
                for data in (
                    dict(report, pr=7),
                    dict(report, kit_base_fingerprint="b" * 16),
                    dict(report, models={"orchestrator": "other"}),
                    {"pr": 5},
                    # A review that ran fewer lenses than the sweep plan
                    # selects for this diff does not stand in for a full one.
                    dict(report, lenses=["scope"]),
                    {k: v for k, v in report.items() if k != "lenses"},
                ):
                    record(data)
                    self.assertFalse(decide())
                record(
                    report, (now - timedelta(days=91)).strftime("%Y-%m-%dT%H:%M:%SZ")
                )
                self.assertFalse(decide())
                record(report)
                db.execute(
                    "INSERT INTO local_review_cases(run_id,verdict) VALUES(?,'confirmed')",
                    (run_id,),
                )
                db.commit()
                self.assertFalse(decide())
                db.execute("DELETE FROM local_review_cases")
                # A related pre-existing defect is not this PR's: the report
                # keeps it out of the findings, so it does not veto the run.
                db.execute(
                    "INSERT INTO local_review_cases(run_id,case_key,verdict) "
                    "VALUES(?,'r','confirmed')",
                    (run_id,),
                )
                related = [{"case_key": "r", "related": True}]
                db.execute(
                    "UPDATE local_review_runs SET report=?",
                    (json.dumps(dict(payload, report=report, cases=related)),),
                )
                db.commit()
                self.assertTrue(decide(), self.last_decision)
                record(report)
                self.assertFalse(decide())
                db.execute("DELETE FROM local_review_cases")
                db.commit()
                # The newest review of the head decides: a later one that
                # confirmed a defect, under any model, outweighs the clean one.
                (old_head,) = db.execute(
                    "SELECT head FROM local_review_runs"
                ).fetchone()
                newer = (now - timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
                # A confirmed run recorded in the same second as the clean one
                # also vetoes it: a tie resolves toward review.
                for outcome, newer in (
                    ("complete", newer),
                    ("incomplete", newer),
                    ("complete", reviewed),
                ):
                    with self.subTest(newer_confirmed=outcome, created=newer):
                        db.execute(
                            "INSERT INTO local_review_runs(run_id,skill,head,outcome,"
                            "created,report) VALUES('newer','codetrial-review',?,?,?,?)",
                            (
                                old_head,
                                outcome,
                                newer,
                                json.dumps(
                                    dict(
                                        payload,
                                        report=dict(
                                            report, models={"orchestrator": "other"}
                                        ),
                                    )
                                ),
                            ),
                        )
                        db.execute(
                            "INSERT INTO local_review_cases(run_id,verdict) "
                            "VALUES('newer','confirmed')"
                        )
                        db.commit()
                        try:
                            self.assertFalse(decide(), self.last_decision)
                        finally:
                            db.execute("DELETE FROM local_review_cases")
                            db.execute(
                                "DELETE FROM local_review_runs WHERE run_id='newer'"
                            )
                            db.commit()
                self.assertTrue(decide(), self.last_decision)
                api["data"]["repository"]["pullRequest"]["reviews"]["totalCount"] = 1
                self.assertFalse(decide())
                api["data"]["repository"]["pullRequest"]["reviews"]["totalCount"] = 0
                rest["review_comments"] = 1
                (bundle / "comments.json").write_text(
                    json.dumps(
                        [dict(author="maint", body="incomplete", created_at=later)]
                    )
                )
                self.assertFalse(decide())
                during = (now - timedelta(hours=36)).strftime("%Y-%m-%dT%H:%M:%SZ")
                (bundle / "comments.json").write_text(
                    json.dumps(
                        [
                            dict(
                                author="contributor",
                                body="During review",
                                created_at=during,
                            )
                        ]
                    )
                )
                self.assertFalse(decide())
                script_text = (
                    (REVIEW_PICK.parent / "hygiene.sh")
                    .read_text()
                    .replace("'\\''", "'")
                    .replace('\\"', '"')
                )
                templates = [
                    line.split('"', 1)[1].rsplit('"', 1)[0]
                    for line in script_text.splitlines()
                    if line.strip().startswith(
                        (
                            '"This pull request is opened',
                            '"Do not merge',
                            '"Improve git commit',
                            '"Remove AI agent',
                            '"Rebase the current branch',
                            '"CI fails on',
                        )
                    )
                ]
                templates += [
                    line.split('text: "', 1)[1].split('"', 1)[0]
                    for line in script_text.splitlines()
                    if 'text: "Add screenshots' in line
                ]
                self.assertEqual(len(templates), 7)
                templates += [
                    (REVIEW_PICK.parent / (name + ".md")).read_text().strip()
                    for name in ("refine", "rebase")
                ]
                refine = templates[7]
                templates += ["Thank @contributor for contributing!\n"]
                # Only a body made wholly of routine texts is exempt: the
                # hygiene review joins its requests, and the refine reminder
                # lists the open threads and the head it checked.
                routine = templates + [
                    "\n\n".join(templates[:3]),
                    refine
                    + "\n\nNot addressed at the current head:\n"
                    + "- https://github.com/o/r/pull/5#discussion_r1 (`src/a.rs`)\n"
                    + "\nAddressed at the current head; reply with what changed "
                    + "and resolve:\n"
                    + "- https://github.com/o/r/pull/5#discussion_r2 (`web/b.js`)\n"
                    + "\nChecked at "
                    + "a" * 40
                    + ".\n",
                ]
                for body, skip in [(b, True) for b in routine] + [
                    (b + "\nPlease investigate the failure", False) for b in routine
                ]:
                    with self.subTest(body=body):
                        (bundle / "comments.json").write_text(
                            json.dumps(
                                [
                                    dict(
                                        author="maint",
                                        body=body,
                                        created_at=later,
                                    )
                                ]
                            )
                        )
                        self.assertEqual(decide(), skip, self.last_decision)
                (bundle / "comments.json").write_text(
                    json.dumps(
                        [
                            dict(
                                author="contributor",
                                body=templates[0],
                                created_at=later,
                            )
                        ]
                    )
                )
                self.assertFalse(decide())
                rest["review_comments"] = 0
                (bundle / "comments.json").write_text("[]")
                self.assertTrue(decide(), self.last_decision)
                graph = api["data"]["repository"]["pullRequest"]
                earlier = (now - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
                # An edit after the cutoff is new discussion, however old the
                # comment, the review or the inline comment it changed.
                (bundle / "talk.json").write_text(
                    json.dumps(
                        {
                            "reviews": [
                                dict(author="contributor", body="", created_at=earlier)
                            ],
                            "comments": [
                                dict(
                                    author="contributor", body="Ok", created_at=earlier
                                )
                            ],
                        }
                    )
                )
                (bundle / "comments.json").write_text(
                    json.dumps(
                        [dict(author="contributor", body="Hm", created_at=earlier)]
                    )
                )
                rest["review_comments"] = 1
                graph["comments"] = {"totalCount": 1, "nodes": [{"lastEditedAt": None}]}
                graph["reviews"] = {
                    "totalCount": 1,
                    "nodes": [
                        {
                            "lastEditedAt": None,
                            "comments": {
                                "totalCount": 1,
                                "nodes": [{"lastEditedAt": None}],
                            },
                        }
                    ],
                }
                self.assertTrue(decide(), self.last_decision)
                for edited in (
                    graph["comments"]["nodes"][0],
                    graph["reviews"]["nodes"][0],
                    graph["reviews"]["nodes"][0]["comments"]["nodes"][0],
                ):
                    with self.subTest(edited=edited):
                        edited["lastEditedAt"] = earlier
                        self.assertTrue(decide(), self.last_decision)
                        edited["lastEditedAt"] = later
                        self.assertFalse(decide(), self.last_decision)
                        # An edit of the viewer's own post to exactly a
                        # routine text is exempt, as a new one would be.
                        edited.update(author={"login": "maint"}, body=templates[0])
                        self.assertTrue(decide(), self.last_decision)
                        edited["body"] = templates[0] + "\n\nPlease also fix x"
                        self.assertFalse(decide(), self.last_decision)
                        edited.update(
                            author={"login": "contributor"}, body=templates[0]
                        )
                        self.assertFalse(decide(), self.last_decision)
                        edited["lastEditedAt"] = None

                def issue(
                    edited=None,
                    created=None,
                    comment_edited=None,
                    total=None,
                    deleted=None,
                    deletions=None,
                    renamed=None,
                ):
                    nodes = (
                        [{"createdAt": created, "lastEditedAt": comment_edited}]
                        if created
                        else []
                    )
                    events = [
                        {"createdAt": at} for at in (deleted, renamed) if at is not None
                    ]
                    return {
                        "lastEditedAt": edited,
                        "comments": {
                            "totalCount": len(nodes) if total is None else total,
                            "nodes": nodes,
                        },
                        "timelineItems": {
                            "filteredCount": (
                                len(events) if deletions is None else deletions
                            ),
                            "nodes": events,
                        },
                    }

                # A title renamed after the cutoff is one more timeline event,
                # which GitHub keeps out of the body's lastEditedAt.
                query = (bundle / "q").read_text()
                self.assertEqual(query.count("RENAMED_TITLE_EVENT"), 2)
                self.assertEqual(
                    query.count("... on RenamedTitleEvent { createdAt }"), 2
                )
                self.assertEqual(query.count("COMMENT_DELETED_EVENT"), 2)
                self.assertEqual(
                    query.count("... on CommentDeletedEvent { createdAt }"), 2
                )
                # A body edit, a linked issue edited, or an issue linked or
                # unlinked after the cutoff changes the specification read.
                for key, value in (
                    ("lastEditedAt", later),
                    (
                        "closingIssuesReferences",
                        {"totalCount": 1, "nodes": [issue(edited=later)]},
                    ),
                    (
                        "closingIssuesReferences",
                        {"totalCount": 1, "nodes": [issue(renamed=later)]},
                    ),
                    # A comment on a linked issue, new or edited, may clarify
                    # its scope; a truncated comment list hides one.
                    (
                        "closingIssuesReferences",
                        {"totalCount": 1, "nodes": [issue(created=later)]},
                    ),
                    (
                        "closingIssuesReferences",
                        {
                            "totalCount": 1,
                            "nodes": [issue(created=earlier, comment_edited=later)],
                        },
                    ),
                    (
                        "closingIssuesReferences",
                        {"totalCount": 1, "nodes": [issue(created=earlier, total=101)]},
                    ),
                    # A comment deleted from a linked issue leaves no comment
                    # behind to date, only the event that removed it.
                    (
                        "closingIssuesReferences",
                        {"totalCount": 1, "nodes": [issue(deleted=later)]},
                    ),
                    (
                        "closingIssuesReferences",
                        {
                            "totalCount": 1,
                            "nodes": [issue(deleted=earlier, deletions=101)],
                        },
                    ),
                    (
                        "timelineItems",
                        {"filteredCount": 1, "nodes": [{"createdAt": later}]},
                    ),
                    (
                        "timelineItems",
                        {"filteredCount": 101, "nodes": [{"createdAt": earlier}]},
                    ),
                ):
                    with self.subTest(changed=key):
                        kept = graph[key]
                        graph[key] = value
                        self.assertFalse(decide(), self.last_decision)
                        graph[key] = kept
                graph["lastEditedAt"] = earlier
                graph["closingIssuesReferences"] = {
                    "totalCount": 1,
                    "nodes": [
                        issue(
                            edited=earlier,
                            created=earlier,
                            deleted=earlier,
                            renamed=earlier,
                        )
                    ],
                }
                graph["timelineItems"] = {
                    "filteredCount": 1,
                    "nodes": [{"createdAt": earlier}],
                }
                self.assertTrue(decide(), self.last_decision)
                rest["review_comments"] = 0
                (bundle / "comments.json").write_text("[]")
                for changed in (
                    dict(manifest["since"], unchanged=False),
                    dict(manifest["since"], base_touch=["caller.rs"]),
                ):
                    (bundle / "manifest.json").write_text(
                        json.dumps(dict(manifest, since=changed))
                    )
                    self.assertFalse(decide())

            changed_head = commit("one\nTWo\nthree\n", "One character differs")
            changed, _ = self.rewritten_bundle(repo, at["old"], changed_head, base)
            self.assertEqual(changed.returncode, 0, changed.stderr)
            self.assertFalse(json.loads(changed.stdout)["since"]["unchanged"])

    def test_a_rebase_with_a_merge_in_either_range_is_not_compared(self):
        # range-diff skips merge commits, so a resolution made in one would
        # be left out, and a moved base leaves no tree diff to catch it.
        for where in ("new", "old"):
            with self.subTest(merge_in=where), tempfile.TemporaryDirectory() as repo:
                git, commit, at = self.history(repo)

                def with_merge(start, name, path):
                    git("checkout", "-qb", name, start)
                    commit("a\n", "Add a", path=path)
                    git("checkout", "-qb", name + "-side", start)
                    commit("s\n", "Add s", path="s" + path)
                    git("checkout", "-q", name)
                    git("merge", "-q", "--no-ff", "-m", "Merge side", name + "-side")
                    return git("rev-parse", "HEAD")

                if where == "new":
                    old = at["old"]
                    head = with_merge(at["main1"], "newm", "m.js")
                else:
                    old = with_merge(at["main0"], "oldm", "m.js")
                    git("checkout", "-qb", "plain", at["main1"])
                    head = commit("a\n", "Add a", "b", path="m.js")
                result, written = self.rewritten_bundle(repo, old, head, at["main1"])
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                self.assertEqual(since["status"], "diverged")
                self.assertEqual(
                    since["why"],
                    "a merge in the rewritten commits cannot be compared, "
                    "so the whole diff is reviewed",
                )
                self.assertFalse(
                    [name for name in written if name.startswith("since.")], written
                )

    def test_a_rebase_whose_merges_cannot_be_listed_is_not_compared(self):
        # A failed listing is not an empty one, whichever range fails.
        real = shutil.which("git")
        for failing in ("old", "new"):
            with (
                self.subTest(failing=failing),
                tempfile.TemporaryDirectory() as repo,
                tempfile.TemporaryDirectory() as wrapper,
            ):
                git, commit, at = self.history(repo)
                git("checkout", "-qb", "new", at["main1"])
                head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
                end = at["old"] if failing == "old" else head
                stub = Path(wrapper, "git")
                support.write_executable(
                    stub,
                    f'#!/bin/sh\ncase "$1 $*" in rev-list*"..{end}") exit 1 ;; esac\n'
                    f'exec {real} "$@"\n',
                )
                result, written = self.rewritten_bundle(
                    repo, at["old"], head, at["main1"], path=wrapper
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                self.assertEqual(since["status"], "diverged")
                self.assertEqual(
                    since["why"],
                    "the commits to compare could not be listed, "
                    "so the whole diff is reviewed",
                )
                self.assertFalse(
                    [name for name in written if name.startswith("since.")], written
                )

    def test_a_rebase_that_only_rewords_a_commit_still_shows_it_changed(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main1"])
            # The same code under a new Change-Id, and a body that says
            # something else: the most common answer to a review.
            head = commit(
                "one\nTWO\nthree\n", "Change two", "b", body="A reworded reason."
            )
            result, written = self.rewritten_bundle(repo, at["old"], head, at["main1"])
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "rebased")
            self.assertFalse(since["unchanged"])
            shown = written["since.range-diff.txt"]
            self.assertIn(" ! ", shown.splitlines()[0])
            self.assertIn("A reworded reason.", shown)

    def test_a_commit_that_only_gains_a_change_id_reads_as_unchanged(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            # A branch first pushed without the hooks, rechained once they are
            # installed: the same work, now with a Change-Id and its blank line.
            git("checkout", "-qb", "bare", at["main0"])
            old = commit("one\nTWO\nthree\n", "Change two", body="Why it changes.")
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\n", "Change two", "b")
            result, written = self.rewritten_bundle(repo, old, head, at["main0"])
            self.assertEqual(result.returncode, 0, result.stderr)
            lines = written["since.range-diff.txt"].splitlines()
            self.assertIn(" = ", lines[0], lines)
            self.assertNotIn(" ! ", lines[0], lines)

    def test_a_rebase_with_a_conflict_resolved_shows_that_change(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main2"])
            head = commit("one\nTWO and 2\nthree\n", "Change two", "b")
            result, written = self.rewritten_bundle(repo, at["old"], head, at["main2"])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rebased")
            shown = written["since.range-diff.txt"]
            self.assertEqual(shown.count("Change two"), 1, shown)
            self.assertIn(" ! ", shown.splitlines()[0])
            self.assertIn("TWO and 2", shown)
            self.assertNotIn("Change-Id", shown)

    def test_a_commit_message_cannot_read_as_an_unchanged_commit(self):
        forged = "1:  abc1234 = 2:  def5678 Forged"
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-q", "work")
            old = commit("real\n", "Change k", "a", "k.js", forged)
            git("checkout", "-qb", "new", at["main1"])
            commit("one\nTWO\nthree\n", "Change two", "b")
            commit("changed\n", "Change k", "b", "k.js", forged)
            head = commit("added\n", "Add this ! quietly", path="n.js")
            result, written = self.rewritten_bundle(repo, old, head, at["main1"])
            self.assertEqual(result.returncode, 0, result.stderr)
            shown = written["since.range-diff.txt"]
            headers = [
                line for line in shown.splitlines() if not line.startswith("    ")
            ]
            self.assertEqual(len(headers), 3, shown)
            self.assertIn(" = ", headers[0])
            self.assertIn(" ! ", headers[1])
            self.assertIn(" > ", headers[2])
            self.assertIn("Add this ! quietly", headers[2])
            self.assertIn("changed", shown)

    def test_an_old_head_nobody_can_resolve_reviews_the_whole_diff(self):
        for compare in ("diverged", "behind"):
            with self.subTest(compare=compare), tempfile.TemporaryDirectory() as repo:
                git, commit, at = self.history(repo)
                result, written = self.rewritten_bundle(
                    repo, "badbad1", at["old"], at["main1"], compare=compare
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                self.assertEqual(
                    since,
                    {
                        "from": "badbad1",
                        "status": compare,
                        "why": "the old head cannot be found, so the whole diff is reviewed",
                    },
                )
                self.assertFalse(
                    [name for name in written if name.startswith("since.")]
                )

    def test_a_plain_push_gives_the_ahead_diff_from_github(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-q", "work")
            head = commit("one\nTWO\nthree\nfour\n", "Add four", "c")
            ahead = Path(repo, "ahead.diff")
            ahead.write_text(
                "diff --git a/a.js b/a.js\n"
                "index 1111111..2222222 100644\n"
                "--- a/a.js\n"
                "+++ b/a.js\n"
                "@@ -1,3 +1,4 @@\n"
                " one\n"
                " TWO\n"
                " three\n"
                "+four\n"
            )
            result, written = self.rewritten_bundle(
                repo,
                at["old"],
                head,
                at["main0"],
                compare="ahead 0",
                env={"FAKE_COMPARE_DIFF": ahead},
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "ahead")
            self.assertIn("+four", written["since.diff"])
            self.assertNotIn("+TWO", written["since.diff"])
            self.assertNotIn("since.range-diff.txt", written)

    def test_a_short_old_head_is_expanded_by_github(self):
        # The short SHA is not in the clone, so it is read from GitHub.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            result, written = self.rewritten_bundle(
                repo,
                "abcdef1",
                at["main1"],
                at["main0"],
                env={"FAKE_EXPAND": f"abcdef1={at['old']}"},
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "rewritten")
            self.assertEqual(since["from"], "abcdef1")
            self.assertEqual(since["old"], at["old"])
            self.assertTrue(written["since.diff"])

    def test_a_short_sha_means_what_github_says_not_a_clone_prefix_match(self):
        # The clone holds main1 under this prefix, but GitHub says it is old.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            short = at["main1"][:7]
            result, written = self.rewritten_bundle(
                repo,
                short,
                head,
                at["main0"],
                env={"FAKE_EXPAND": f"{short}={at['old']}"},
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rewritten")
            self.assertIn("+four", written["since.diff"])
            self.assertNotIn("other", written["since.diff"])

    def test_a_short_sha_github_refuses_is_read_from_the_clone(self):
        # GitHub refuses with an error body on stdout, and the clone holds it.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            result, written = self.rewritten_bundle(
                repo, at["old"][:7], head, at["main0"]
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rewritten")
            self.assertIn("+four", written["since.diff"])

    def test_a_since_that_is_the_head_asks_for_no_comparison(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            result, written = self.rewritten_bundle(
                repo, at["old"], at["old"], at["main0"]
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIsNone(json.loads(result.stdout)["since"])
            self.assertFalse([name for name in written if name.startswith("since.")])

    def test_a_compare_that_fails_still_compares_the_commits_the_clone_holds(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            result, written = self.rewritten_bundle(
                repo, at["old"], head, at["main0"], compare="fail"
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rewritten")
            self.assertIn("+four", written["since.diff"])
            # Nothing to compare when the commits are not in the clone either.
            result, written = self.rewritten_bundle(
                repo, "badbad1", head, at["main0"], compare="fail"
            )
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "unknown")
            self.assertIn("old head cannot be found", since["why"])
            self.assertFalse([name for name in written if name.startswith("since.")])

    def moved_on(self, repo, shape):
        """The old head's branch moved on by shape, then gained a commit adding four.

        push: no merge. base merge: main1 merged in. other merge: a branch off
        main0 adding c.js merged in. base first: main1 checked out and the old
        head merged into it, so the old head is off the first-parent chain.
        evil merge: main1 merged in, the merge commit itself changing three.
        resolved conflict: main2 merged in, its conflicting line resolved by
        hand and the rest of the base kept. merge only: main1 merged in and
        nothing after, as Update branch pushes it, so no commit adds four.
        revert: a commit adding four and one taking it out again. stacked:
        main1 merged in, then a branch off main0 adding c.js that the base
        merges after, so main2 is moved to that merge and the head and the base
        share two merge bases. taken in: a base merge, then the base merges
        the head itself, so main2 is moved to a base that already holds it.
        """
        git, commit, at = self.history(repo)
        git("checkout", "-q", "work")
        two, three = "TWO", "three"
        if shape in ("base merge", "merge only", "taken in"):
            git("merge", "-q", "--no-edit", at["main1"])
            if shape == "merge only":
                return at, git("rev-parse", "HEAD")
        elif shape == "evil merge":
            git("merge", "-q", "--no-commit", at["main1"])
            three = "THREE"
            Path(repo, "a.js").write_text(f"one\n{two}\n{three}\n")
            git("commit", "-qam", "Merge main1 and change three")
        elif shape == "resolved conflict":
            git("merge", "-q", "--no-commit", "-s", "ours", at["main2"])
            git("checkout", at["main2"], "--", "b.js")
            two = "TWO-resolved"
            Path(repo, "a.js").write_text(f"one\n{two}\n{three}\n")
            git("commit", "-qam", "Merge main2 and resolve two")
        elif shape == "other merge":
            git("checkout", "-qb", "other", at["main0"])
            commit("elsewhere\n", "Add a third file", path="c.js")
            git("checkout", "-q", "work")
            git("merge", "-q", "--no-edit", "other")
        elif shape == "revert":
            commit(f"one\n{two}\n{three}\nfour\n", "Add four", "c")
            return at, commit(f"one\n{two}\n{three}\n", "Drop four", "d")
        elif shape == "stacked":
            git("checkout", "-qb", "stack", at["main0"])
            commit("stacked\n", "Add a stacked file", path="c.js")
            git("checkout", "-q", "work")
            git("merge", "-q", "--no-edit", at["main1"])
            git("merge", "-q", "--no-edit", "stack")
            git("checkout", "-q", "main")
            git("merge", "-q", "--no-edit", "stack")
            at["main2"] = git("rev-parse", "HEAD")
            git("checkout", "-q", "work")
        elif shape == "base first":
            git("checkout", "-qb", "flipped", at["main1"])
            git("merge", "-q", "--no-edit", "work")
        head = commit(f"one\n{two}\n{three}\nfour\n", "Add four", "c")
        if shape == "taken in":
            git("checkout", "-q", "main")
            git("merge", "-q", "--no-ff", "--no-edit", "-X", "theirs", head)
            at["main2"] = git("rev-parse", "HEAD")
            git("checkout", "-q", "work")
        return at, head

    def test_each_compare_answer_and_failing_step_gives_its_own_result(self):
        """One row per cell not covered elsewhere.

        ahead with no merge: test_a_plain_push_gives_the_ahead_diff_from_github.
        behind and diverged: test_a_rewrite_on_one_base_gives_the_tree_diff and
        the rebase tests; their fetch, merge-base and range-diff failures:
        test_a_fetch_that_fails_is_named_as_the_reason,
        test_a_rewrite_without_shared_history_names_the_side_that_lacks_it and
        test_a_comparison_that_fails_midway_leaves_no_pointer_file. unknown
        over a rewrite: test_a_compare_that_fails_still_compares_the_commits_
        the_clone_holds and test_a_range_diff_that_fails_under_an_unknown_
        status_says_so. Here: GitHub's merged (ahead with a merge) and unknown
        (the call failed) over each history shape, and each step failing where
        it runs. The range-diff rows fail it where it does not run, so a merged
        or ahead answer is shown not to need it; its own failure is the
        midway test's. The base is main2 throughout, past the main1 a merge
        brings in.
        """
        other = "a merge since then brings in other work"
        resolved = {"status": "rewritten", "old_base": "main0", "new_base": "main2"}
        fetched = "the commits to compare could not be fetched"
        unrelated = "the head shares no history with the base in this clone"
        replayed = "the old head could not be replayed on the base merged in"
        listed = "the commits to compare could not be listed"
        bases = "the head and the base share more than one merge base"
        old_git = "git before 2.38 cannot replay the old head on the base merged in"
        holds = "the base already holds the head"
        rewritten = {"status": "rewritten", "old_base": "main0", "new_base": "main1"}
        ahead = {"status": "ahead"}
        # Nothing of the author's changed, and the series gained a merge, so
        # it is not unchanged; the base still touched the PR's directory.
        merge_only = rewritten | {"unchanged": False, "base_touch": ["b.js"]}
        # (compare answer, history shape, failing step) -> manifest since
        # without from, with bases named by commit; or the reason.
        rows = [
            ("ahead 1", "base merge", None, rewritten),
            ("ahead 1", "other merge", None, ("merged", other)),
            ("ahead 1", "base first", None, ("merged", other)),
            ("ahead 1", "evil merge", None, rewritten),
            ("ahead 1", "resolved conflict", None, resolved),
            ("ahead 1", "merge only", None, merge_only),
            ("fail", "merge only", None, merge_only),
            ("fail", "push", None, ahead),
            ("fail", "revert", None, ahead),
            ("fail", "base merge", None, rewritten),
            ("fail", "other merge", None, ("merged", other)),
            ("fail", "resolved conflict", None, resolved),
            ("ahead 1", "stacked", None, ("merged", bases)),
            ("fail", "stacked", None, ("merged", bases)),
            ("ahead 1", "taken in", None, ("merged", holds)),
            ("fail", "taken in", None, ("merged", holds)),
            ("ahead 1", "base merge", "fetch", ("merged", fetched)),
            ("fail", "push", "fetch", ahead),
            ("fail", "base merge", "fetch", ("merged", fetched)),
            ("ahead 1", "base merge", "merge-base", ("merged", unrelated)),
            ("fail", "base merge", "merge-base", ("merged", unrelated)),
            ("ahead 1", "base merge", "range-diff", rewritten),
            ("fail", "push", "range-diff", ahead),
            ("fail", "base merge", "rev-list --merges", ("unknown", listed)),
            ("ahead 1", "other merge", "rev-list --first-parent", ("merged", listed)),
            ("ahead 1", "base merge", "merge-tree", ("merged", replayed)),
            ("ahead 1", "base merge", "merge-tree before 2.38", ("merged", old_git)),
            (
                "ahead 1",
                "resolved conflict",
                "conflict list",
                ("merged", "the old head replayed on the base could not be compared"),
            ),
            (
                "ahead 1",
                "resolved conflict",
                "conflicted paths",
                ("merged", "the old head replayed on the base could not be compared"),
            ),
            (
                "ahead 1",
                "base merge",
                "diff",
                ("merged", "the old head replayed on the base could not be compared"),
            ),
            (
                "fail",
                "push",
                "diff",
                ("ahead", "the commits since that head could not be diffed"),
            ),
        ]
        real = shutil.which("git")
        shows = {
            "evil merge": ["-three", "+THREE"],
            "resolved conflict": ["-=======", "-2", "+TWO-resolved"],
        }
        stubs = {
            "merge-base": '"merge-base --is-ancestor") ;; "merge-base "*) exit 1 ;;',
            "range-diff": '"range-diff "*) exit 1 ;;',
            "merge-tree": '"merge-tree "*) exit 2 ;;',
            # No --write-tree before git 2.38: usage, then 129.
            "merge-tree before 2.38": '"merge-tree "*) exit 129 ;;',
            "diff": '"diff "*) exit 1 ;;',
            # The marker check cannot read the tree, so each path is compared.
            "conflicted paths": (
                '"cat-file -t") exit 1 ;; "--literal-pathspecs diff") exit 128 ;;'
            ),
            "rev-list --merges": '"rev-list --merges") exit 1 ;;',
            "rev-list --first-parent": '"rev-list --first-parent") exit 1 ;;',
        }
        for compare, shape, failing, expected in rows:
            with (
                self.subTest(compare=compare, shape=shape, failing=failing),
                tempfile.TemporaryDirectory() as repo,
                tempfile.TemporaryDirectory() as wrapper,
            ):
                at, head = self.moved_on(repo, shape)
                base, env, path = at["main2"], {}, None
                if failing == "fetch":
                    # A base the clone lacks has to be fetched, from nowhere.
                    base = "cd" * 20
                    env = {
                        "GIT_CONFIG_COUNT": "1",
                        "GIT_CONFIG_KEY_0": f"url.{repo}/nowhere.insteadOf",
                        "GIT_CONFIG_VALUE_0": "https://github.com/sysprog21/codetrial.git",
                    }
                elif failing == "conflict list":
                    # tail cuts the conflicted paths off the replay's output.
                    stub = Path(wrapper, "tail")
                    stub.write_text(
                        f'#!/bin/sh\nexit 1\nexec {shutil.which("tail")} "$@"\n'
                    )
                    stub.chmod(0o755)
                    path = wrapper
                elif failing:
                    stub = Path(wrapper, "git")
                    stub.write_text(
                        f'#!/bin/sh\ncase "$1 $2" in {stubs[failing]} esac\n'
                        f'exec {real} "$@"\n'
                    )
                    stub.chmod(0o755)
                    path = wrapper
                result, written = self.rewritten_bundle(
                    repo, at["old"], head, base, compare=compare, env=env, path=path
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                # A helper that died still leaves a manifest; its traceback is
                # the sign.
                self.assertNotIn("Traceback", result.stderr)
                since = json.loads(result.stdout)["since"]
                made = sorted(name for name in written if name.startswith("since."))
                if isinstance(expected, tuple):
                    status, why = expected
                    self.assertEqual(
                        since,
                        {
                            "from": at["old"],
                            "status": status,
                            "why": f"{why}, so the whole diff is reviewed",
                        },
                    )
                    self.assertEqual(made, [])
                    continue
                named = {
                    k: at.get(v, v) if isinstance(v, str) else v
                    for k, v in expected.items()
                }
                if named["status"] != "ahead":
                    named["old"] = at["old"]
                self.assertEqual(since, {"from": at["old"]} | named)
                self.assertEqual(made, ["since.diff", "since.txt"])
                if shape in ("merge only", "revert"):
                    self.assertEqual(written["since.diff"], "")
                    continue
                self.assertIn("\n+four\n", written["since.diff"])
                # Only the author's line: neither the base's file nor its line.
                self.assertNotIn("b.js", written["since.diff"])
                self.assertNotIn("\n+TWO\n", written["since.diff"])
                self.assertIn("+four", written["since.txt"])
                # What the merge commit itself wrote, or how it resolved a
                # conflict, is the author's work too.
                for line in shows.get(shape, ()):
                    self.assertIn(f"\n{line}\n", written["since.diff"])

    def test_a_conflict_without_markers_counts_only_when_the_head_takes_the_base(
        self,
    ):
        """The base deletes gone.txt and changes img.bin, which the old head edited.

        Neither conflict leaves markers, so the replay holds the old head's side,
        and a merge that keeps it would show nothing in since.diff, or only a
        later edit of the kept file, which hides that the merge kept it.
        """

        def git(repo, *args):
            return (
                subprocess.run(
                    ["git", "-c", "user.name=t", "-c", "user.email=t@t", *args],
                    cwd=repo,
                    check=True,
                    capture_output=True,
                )
                .stdout.decode()
                .strip()
            )

        kept = "a conflict without markers was resolved to the old head's side"
        unseen = (
            "the base's side of a conflict without markers was already in the replay"
        )
        rows = [
            ("gone.txt", "keep", ("merged", kept)),
            ("img.bin", "keep", ("merged", kept)),
            ("gone.txt", "keep, edit again", ("merged", kept)),
            ("img.bin", "keep, edit again", ("merged", kept)),
            ("gone.txt", "keep, literal marker", ("merged", kept)),
            # The replay holds the base's rev.txt, so taking it shows nothing.
            ("rev.txt", "take", ("merged", unseen)),
            ("rev.txt", "keep", ("merged", kept)),
            ("gone.txt", "take", "deleted file mode"),
            ("img.bin", "take", "Binary files"),
        ]
        for path, side, expected in rows:
            with (
                self.subTest(path=path, side=side),
                tempfile.TemporaryDirectory() as repo,
            ):
                git(repo, "init", "-q", "-b", "main")
                Path(repo, "a.txt").write_text("a\n")
                Path(repo, "gone.txt").write_text("keep\n")
                Path(repo, "img.bin").write_bytes(b"\0\1start\n")
                Path(repo, "rev.txt").write_text("rev\n")
                git(repo, "add", ".")
                git(repo, "commit", "-qm", "Start")
                git(repo, "checkout", "-qb", "work")
                # A doc about conflicts can hold a marker line of its own.
                edited = "keep edited\n"
                if side == "keep, literal marker":
                    edited = "<<<<<<< ours\n" + edited
                Path(repo, "gone.txt").write_text(edited)
                Path(repo, "img.bin").write_bytes(b"\0\1author\n")
                if path == "rev.txt":
                    git(repo, "rm", "-q", "rev.txt")
                git(repo, "commit", "-qam", "Edit both")
                old = git(repo, "rev-parse", "HEAD")
                git(repo, "checkout", "-q", "main")
                git(repo, "rm", "-q", "gone.txt")
                Path(repo, "img.bin").write_bytes(b"\0\1base\n")
                if path == "rev.txt":
                    Path(repo, "rev.txt").write_text("rev edited\n")
                git(repo, "commit", "-qam", "Drop one, change the other")
                base = git(repo, "rev-parse", "HEAD")
                git(repo, "checkout", "-q", "work")
                # The merge keeps the old head's side of every conflict, then
                # takes the base's side of each file this row does not keep.
                git(repo, "merge", "-q", "--no-commit", "-s", "ours", base)
                for name in ("gone.txt", "img.bin", "rev.txt"):
                    if name == path and side.startswith("keep"):
                        continue
                    if name == "rev.txt":
                        if path == "rev.txt":
                            git(repo, "checkout", base, "--", name)
                    elif name == "gone.txt":
                        git(repo, "rm", "-q", name)
                    else:
                        git(repo, "checkout", base, "--", name)
                git(repo, "commit", "-qm", "Merge the base")
                Path(repo, "a.txt").write_text("a\nb\n")
                git(repo, "commit", "-qam", "Add b")
                if side == "keep, edit again":
                    Path(repo, path).write_bytes(b"\0\1edited again\n")
                    git(repo, "commit", "-qam", "Edit the kept file again")
                head = git(repo, "rev-parse", "HEAD")
                result, written = self.rewritten_bundle(
                    repo, old, head, base, compare="ahead 1"
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                made = sorted(n for n in written if n.startswith("since."))
                if isinstance(expected, tuple):
                    status, why = expected
                    self.assertEqual(
                        since,
                        {
                            "from": old,
                            "status": status,
                            "why": f"{why}, so the whole diff is reviewed",
                        },
                    )
                    self.assertEqual(made, [])
                    continue
                self.assertEqual(since["status"], "rewritten")
                self.assertIn(expected, written["since.diff"])
                self.assertIn("\n+b\n", written["since.diff"])

    def test_the_header_lists_exactly_the_reasons_a_comparison_gives(self):
        # Both ways: a reason the script gives and the list lacks, and a line
        # the script no longer gives, removed or reworded.
        script = BUNDLE.read_text()
        given = set(re.findall(r'(?:give_up|write_since "[^"]+") "([^"$]+)"', script))
        self.assertGreater(len(given), 10, given)
        block = re.search(r"^#   since\.why .+:\n((?:#     .+\n)+)", script, re.M)
        self.assertIsNotNone(block, "the header has no list of reasons")
        listed = set(re.findall(r"^#     (.+)$", block.group(1), re.M))
        self.assertEqual(listed, given)
        # The skill loads with every review, so it names the list, not its lines.
        skill = (REVIEW / "SKILL.md").read_text()
        self.assertFalse([r for r in given if r in skill], "SKILL.md repeats the list")

    def test_a_context_line_shaped_like_a_trailer_is_not_a_message_line(self):
        # Three spaces make the printed line match the message rule too, and a
        # file line that reads like the section header must not turn it back on.
        for lead in ("", "   ", "## Commit message ##\n   "):
            with self.subTest(lead=lead), tempfile.TemporaryDirectory() as repo:
                git, commit, at = self.history(repo)

                def body(letter, tail=""):
                    return f"a\n{lead}Change-Id: I{letter * 40}\nb\n{tail}"

                # The target holds both bases, so each head's merge base with
                # it is its own: the old head's is the first, the new one's the second.
                git("checkout", "-q", "-b", "oldx", at["main0"])
                old_base = commit(body("a"), "Add the file", path="ctx.txt")
                old = commit(body("a", "c\n"), "Append c", path="ctx.txt")
                git("checkout", "-q", "-b", "newx", old_base)
                new_base = commit(body("b"), "Change the ids", path="ctx.txt")
                head = commit(body("b", "c\n"), "Append c", path="ctx.txt")
                result, written = self.rewritten_bundle(repo, old, head, new_base)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    json.loads(result.stdout)["since"]["status"], "rebased"
                )
                shown = written["since.range-diff.txt"]
                # Only the patch's context line changed, and it is not the message.
                self.assertIn(" ! ", shown.splitlines()[0], shown)

    def test_a_blank_line_dropped_before_a_rechained_change_id_reads_changed(self):
        # With a Change-Id on both sides, a blank line that went with one of
        # them is no longer noise: the Change-Id is no longer a trailer.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "oldblank", at["main0"])
            old = commit("one\nTWO\nthree\n", "Change two", "a", body="Why.")
            git("checkout", "-qb", "newblank", at["main1"])
            head = commit(
                "one\nTWO\nthree\n",
                "Change two",
                body=f"Why.\nChange-Id: I{'b' * 40}",
            )
            result, written = self.rewritten_bundle(repo, old, head, at["main1"])
            self.assertEqual(result.returncode, 0, result.stderr)
            shown = written["since.range-diff.txt"]
            self.assertIn(" ! ", shown.splitlines()[0], shown)

    def test_a_rechained_commit_with_only_a_subject_reads_unchanged(self):
        # With no body, range-diff opens the hunk at Metadata, so only the
        # Commit message header line says the message section has started.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "oldsub", at["main0"])
            old = commit("one\nTWO\nthree\n", "Change two", "a", body="")
            git("checkout", "-qb", "newsub", at["main1"])
            head = commit("one\nTWO\nthree\n", "Change two", "b", body="")
            result, written = self.rewritten_bundle(repo, old, head, at["main1"])
            self.assertEqual(result.returncode, 0, result.stderr)
            lines = written["since.range-diff.txt"].splitlines()
            self.assertEqual(len(lines), 1, lines)
            self.assertIn(" = ", lines[0])

    def test_an_amend_that_only_rewords_a_commit_on_one_base_shows_the_reword(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            # The same code under a new Change-Id and a reworded body: the
            # tree diff of the two heads is empty.
            head = commit(
                "one\nTWO\nthree\n", "Change two", "b", body="A reworded reason."
            )
            result, written = self.rewritten_bundle(repo, at["old"], head, at["main0"])
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "rewritten")
            self.assertFalse(since["unchanged"])
            self.assertEqual(written["since.diff"], "")
            shown = written["since.range-diff.txt"]
            self.assertIn(" ! ", shown.splitlines()[0], shown)
            self.assertIn("A reworded reason.", shown)

    def test_a_same_tree_rewrite_still_compares_the_commit_structure(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "pair", at["old"])
            old = commit("new file\n", "Add a file", path="c.js")
            git("checkout", "-qb", "reordered", at["main0"])
            commit("new file\n", "Add a file", path="c.js")
            reordered = commit("one\nTWO\nthree\n", "Change two", "b")
            git("checkout", "-qb", "squashed", at["main0"])
            Path(repo, "c.js").write_text("new file\n")
            squashed = commit("one\nTWO\nthree\n", "Combine both changes")
            git("checkout", "-qb", "merged", at["old"])
            git("merge", "-q", "--no-ff", "-m", "Merge the same series", old)
            merged = git("rev-parse", "HEAD")
            for head in (reordered, squashed, merged):
                with self.subTest(head=head):
                    result, written = self.rewritten_bundle(
                        repo, old, head, at["main0"]
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(written["since.diff"], "")
                    since = json.loads(result.stdout)["since"]
                    self.assertEqual(since["status"], "rewritten")
                    self.assertFalse(since["unchanged"])

    def test_an_amend_that_only_joins_two_paragraphs_shows_the_reword(self):
        # A blank message line has no text of its own, but dropping one is a
        # change, unlike the blank line that goes with a Change-Id.
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "split", at["main0"])
            old = commit("one\nTWO\nthree\n", "Change two", "a", body="One.\n\nTwo.")
            git("checkout", "-qb", "joined", at["main0"])
            head = commit("one\nTWO\nthree\n", "Change two", "b", body="One.\nTwo.")
            result, written = self.rewritten_bundle(repo, old, head, at["main0"])
            self.assertEqual(result.returncode, 0, result.stderr)
            shown = written["since.range-diff.txt"]
            self.assertIn(" ! ", shown.splitlines()[0], shown)

    def test_a_bad_value_is_named_alone(self):
        result = run_fake(BUNDLE, [5, "out", "--since", "not-a-sha"], FAKE_GH_FAILS, {})
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("not-a-sha is not a commit", result.stderr)

    def test_a_fetch_that_fails_is_named_as_the_reason(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            result, written = self.rewritten_bundle(
                repo,
                at["old"],
                "ab" * 20,
                at["main0"],
                env={
                    "GIT_CONFIG_COUNT": "1",
                    "GIT_CONFIG_KEY_0": f"url.{repo}/nowhere.insteadOf",
                    "GIT_CONFIG_VALUE_0": "https://github.com/sysprog21/codetrial.git",
                },
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "diverged")
            self.assertEqual(
                since["why"],
                "the commits to compare could not be fetched, so the whole diff is reviewed",
            )
            self.assertFalse([name for name in written if name.startswith("since.")])

    def test_a_run_outside_a_repository_is_named_as_the_reason(self):
        with tempfile.TemporaryDirectory() as nowhere:
            result, written = self.rewritten_bundle(
                nowhere, "ab" * 20, "cd" * 20, "ef" * 20
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "diverged")
            self.assertEqual(
                since["why"],
                "no repository at the working directory to compare in, so the whole diff is reviewed",
            )
            self.assertFalse([name for name in written if name.startswith("since.")])

    def test_a_comparison_that_fails_midway_leaves_no_pointer_file(self):
        real = shutil.which("git")
        for command, base_name in (
            ("range-diff", "main0"),
            ("range-diff", "main1"),
            ("diff", "main0"),
        ):
            with (
                self.subTest(command=command, base=base_name),
                tempfile.TemporaryDirectory() as repo,
                tempfile.TemporaryDirectory() as wrapper,
            ):
                git, commit, at = self.history(repo)
                git("checkout", "-qb", "new", at[base_name])
                head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
                # git runs as before except for the one command that fails.
                stub = Path(wrapper, "git")
                support.write_executable(
                    stub,
                    f'#!/bin/sh\ncase "$1" in {command}) exit 1 ;; esac\nexec {real} "$@"\n',
                )
                result, written = self.rewritten_bundle(
                    repo, at["old"], head, at[base_name], path=wrapper
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                self.assertEqual(since["status"], "diverged")
                self.assertEqual(
                    since["why"],
                    "the rewrite could not be compared, so the whole diff is reviewed",
                )
                self.assertFalse(
                    [name for name in written if name.startswith("since.")], written
                )

    def test_a_range_diff_that_fails_under_an_unknown_status_says_so(self):
        # The compare call failed too, but the reason is the failed comparison
        # of the rewrite, not the call.
        real = shutil.which("git")
        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as wrapper,
        ):
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            stub = Path(wrapper, "git")
            support.write_executable(
                stub,
                f'#!/bin/sh\ncase "$1" in range-diff) exit 1 ;; esac\nexec {real} "$@"\n',
            )
            result, written = self.rewritten_bundle(
                repo, at["old"], head, at["main0"], compare="fail", path=wrapper
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "unknown")
            self.assertEqual(
                since["why"],
                "the rewrite could not be compared, so the whole diff is reviewed",
            )

    def test_a_shallow_clone_is_refused_with_its_own_reason(self):
        # The fetch stops at the shallow boundary, so a merge base would be
        # missing or wrong, and the manifest must not blame the pull request.
        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as clones,
        ):
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            shallow = str(Path(clones, "shallow"))
            git("clone", "-q", "--depth", "1", "--no-local", f"file://{repo}", shallow)
            result, written = self.rewritten_bundle(
                shallow, at["old"], head, at["main0"]
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            since = json.loads(result.stdout)["since"]
            self.assertEqual(since["status"], "diverged")
            self.assertEqual(
                since["why"],
                "a shallow clone cuts the history the comparison walks, "
                "so the whole diff is reviewed",
            )
            self.assertFalse(
                [name for name in written if name.startswith("since.")], written
            )

    def test_a_partial_clone_is_refused_with_its_own_reason(self):
        # git diff and git range-diff would fetch each blob they read from the
        # promisor remote, a second network write that can also stall on a
        # prompt, so the comparison is not attempted. Current git marks the
        # remote a promisor; older git set extensions.partialClone.
        for how in ("filter", "extension"):
            with (
                self.subTest(how=how),
                tempfile.TemporaryDirectory() as repo,
                tempfile.TemporaryDirectory() as clones,
            ):
                git, commit, at = self.history(repo)
                git("config", "uploadpack.allowFilter", "true")
                git("checkout", "-qb", "new", at["main0"])
                head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
                clone = str(Path(clones, "clone"))
                git("clone", "-q", "--no-local", f"file://{repo}", clone)
                if how == "filter":
                    shutil.rmtree(clone)
                    git(
                        "clone",
                        "-q",
                        "--no-local",
                        "--filter=blob:none",
                        f"file://{repo}",
                        clone,
                    )
                else:
                    subprocess.run(
                        ["git", "config", "extensions.partialClone", "origin"],
                        cwd=clone,
                        check=True,
                    )
                result, written = self.rewritten_bundle(
                    clone, at["old"], head, at["main0"]
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                since = json.loads(result.stdout)["since"]
                self.assertEqual(since["status"], "diverged")
                self.assertEqual(
                    since["why"],
                    "a partial clone fetches the blobs the comparison reads, "
                    "so the whole diff is reviewed",
                )
                self.assertFalse(
                    [name for name in written if name.startswith("since.")], written
                )

    def test_a_run_cut_short_leaves_nothing_for_the_next_one(self):
        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as out,
        ):
            git, commit, at = self.history(repo)
            git("checkout", "-qb", "new", at["main0"])
            head = commit("one\nTWO\nthree\nfour\n", "Change two", "b")
            Path(out, "since.range-diff.raw").write_text("left by an interrupted run\n")
            result, written = self.rewritten_bundle(
                repo, at["old"], head, at["main0"], out=out
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("since.diff", written)
            self.assertNotIn("since.range-diff.raw", written)

    def test_only_the_commits_the_clone_lacks_are_fetched(self):
        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as other,
        ):
            remote = Path(other, "remote.git")
            git, commit, at = self.history(repo)
            subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True)
            subprocess.run(
                [
                    "git",
                    "-C",
                    str(remote),
                    "config",
                    "uploadpack.allowAnySHA1InWant",
                    "true",
                ],
                check=True,
            )
            # The remote serves the new head and its base, and no longer serves
            # the old head, which the clone already holds.
            clone = str(Path(other, "clone"))
            subprocess.run(["git", "clone", "-q", repo, clone], check=True)

            def clone_git(*args):
                return subprocess.run(
                    [
                        "git",
                        "-c",
                        "user.name=t",
                        "-c",
                        "user.email=t@t",
                        "-C",
                        clone,
                        *args,
                    ],
                    check=True,
                    capture_output=True,
                    text=True,
                ).stdout.strip()

            clone_git("checkout", "-qb", "new", at["main0"])
            Path(clone, "a.js").write_text("one\nTWO\nthree\nfour\n")
            clone_git("commit", "-qam", "Change two\n\nWhy it changes.")
            head = clone_git("rev-parse", "HEAD")
            clone_git("push", "-q", str(remote), "new")
            result, written = self.rewritten_bundle(
                repo,
                at["old"],
                head,
                at["main0"],
                env={
                    "GIT_CONFIG_COUNT": "1",
                    "GIT_CONFIG_KEY_0": f"url.{remote}.insteadOf",
                    "GIT_CONFIG_VALUE_0": "https://github.com/sysprog21/codetrial.git",
                    "GIT_TRACE": str(Path(other, "trace.txt")),
                },
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["since"]["status"], "rewritten")
            # A fetch that may repack the reviewer's clone is not a read-only one.
            trace = Path(other, "trace.txt").read_text()
            self.assertIn("fetch", trace)
            self.assertNotIn("maintenance", trace)
            self.assertIn("+four", written["since.diff"])

    def test_a_rewrite_without_shared_history_names_the_side_that_lacks_it(self):
        with tempfile.TemporaryDirectory() as repo:
            git, commit, at = self.history(repo)
            git("checkout", "-q", "--orphan", "unrelated")
            orphan = commit("elsewhere\n", "Start over")
            for since, head, named in (
                (
                    at["old"],
                    orphan,
                    "the head shares no history with the base in this clone",
                ),
                (
                    orphan,
                    at["main1"],
                    "the old head shares no history with the base in this clone",
                ),
            ):
                with self.subTest(named=named):
                    result, written = self.rewritten_bundle(
                        repo, since, head, at["main1"]
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    found = json.loads(result.stdout)["since"]
                    self.assertEqual(found["status"], "diverged")
                    self.assertEqual(
                        found["why"], f"{named}, so the whole diff is reviewed"
                    )

    def test_a_refused_comment_read_fails_the_bundle(self):
        # An empty list would read as a PR nobody has commented on.
        result, written = self.bundle(env={"FAKE_NO_COMMENTS": "1"})
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("manifest.json", written)

    def test_an_empty_repo_argument_keeps_since(self):
        result, written = self.bundle("", "--since", "c0ffee1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["since"]["status"], "ahead")
        self.assertIn("since.txt", written)

    def test_a_rerun_into_one_directory_keeps_nothing_stale(self):
        with tempfile.TemporaryDirectory() as out:
            self.bundle("--since", "c0ffee1", out=out)
            generated = (
                "plan.json",
                "candidates.json",
                "triage.json",
                "verifier-plan.json",
                "verify-0.json",
                "verify-12.json",
            )
            personal = (
                "verify-notes.json",
                "verify-1-backup.json",
                "my-candidates.json",
            )
            for name in generated + personal:
                Path(out, name).write_text("prior review")
            # The next head deletes the only file the first one changed.
            only = [BUNDLE_FILES[2]]
            result, written = self.bundle(files=only, out=out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["not_at_head"], ["web/old.js"])
        self.assertFalse([name for name in written if name.startswith("head/")])
        self.assertNotIn("since.txt", written)
        for name in generated:
            self.assertNotIn(name, written)
        for name in personal:
            self.assertEqual(written[name], "prior review")
        with tempfile.TemporaryDirectory() as stale:
            Path(stale, "since.range-diff.txt").write_text("stale\n")
            Path(stale, "since.range-diff.raw").write_text("stale\n")
            _, kept = self.bundle(out=stale)
        self.assertNotIn("since.range-diff.txt", kept)
        self.assertNotIn("since.range-diff.raw", kept)
        # A PR that only deletes runs no read at all, and says nothing.
        self.assertEqual(result.stderr, "")

    def test_a_pr_that_keeps_moving_is_refused(self):
        result, _ = self.bundle(env={"FAKE_AFTER": "h2 b1"})
        self.assertEqual((result.returncode, result.stdout), (3, ""))
        self.assertIn("moved twice", result.stderr)

    def test_bad_arguments_are_refused_before_any_call(self):
        for args in (["abc", "out"], [5, "out", "--since", "not-a-sha"]):
            with self.subTest(args=args):
                result = run_fake(BUNDLE, args, FAKE_GH_FAILS, {})
                self.assertEqual(result.returncode, 2, result.stderr)

    def test_local_symbol_routing_reads_changed_lines(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            repo = root / "repo"
            repo.mkdir()
            skill = root / "skill"
            shutil.copytree(REVIEW, skill)
            (skill / "rules/paths").write_text(
                "both.c agent.md\nsymbol:TOPIC_* agent.md\nsymbol:xCAFE_BABE agent.md\n"
            )
            git = [
                "git",
                "-C",
                str(repo),
                "-c",
                "user.name=test",
                "-c",
                "user.email=t@t",
            ]
            subprocess.run([*git, "init", "-q"], check=True)
            for name in ("both.c", "added\t\u00e9.c", "context.c"):
                (repo / name).write_text(
                    "void TOPIC_FUNC() {\n" + "  // filler\n" * 8 + "}\n"
                )
            (repo / "removed.c").write_text("TOPIC_FOO();\n")
            context = repo / "context.c"
            context.write_text(
                context.read_text().replace("}\n", "  TOPIC_CONTEXT();\n}\n")
            )
            subprocess.run([*git, "add", "."], check=True)
            subprocess.run([*git, "commit", "-qm", "base"], check=True)
            (repo / "removed.c").unlink()
            for name in ("both.c", "added\t\u00e9.c", "context.c"):
                path = repo / name
                body = path.read_text().replace(
                    "}\n",
                    "  "
                    + (
                        "use_0(0xCAFE_BABE); other"
                        if name == "context.c"
                        else "TOPIC_FOO"
                    )
                    + "();\n}\n",
                )
                path.write_text(body)
            result = subprocess.run(
                [skill / "review-bundle.sh", "--local", root / "out"],
                cwd=repo,
                text=True,
                capture_output=True,
                check=True,
            )
            files = {f["path"]: f for f in json.loads(result.stdout)["files"]}
            symbol = {
                "rule": "agent.md",
                "via": "symbol",
                "pattern": "TOPIC_*",
                "matched": "TOPIC_FOO",
            }
            self.assertEqual(files["added\t\u00e9.c"]["rule_reasons"], [symbol])
            self.assertEqual(files["removed.c"]["rule_reasons"], [symbol])
            self.assertEqual(files["context.c"]["rules"], [])
            self.assertEqual(files["both.c"]["rules"], ["agent.md"])
            self.assertEqual(
                files["both.c"]["rule_reasons"],
                [{"rule": "agent.md", "via": "path", "pattern": "both.c"}, symbol],
            )

            (skill / "rules/paths").write_text("# rules\nwrong row shape\n")
            invalid = subprocess.run(
                [skill / "review-bundle.sh", "--local", root / "out"],
                cwd=repo,
                text=True,
                capture_output=True,
            )
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn("paths:2: expected a pattern and rule", invalid.stderr)

    def test_local_reviews_the_dirty_tree_or_the_branch(self):
        with (
            tempfile.TemporaryDirectory() as repo,
            tempfile.TemporaryDirectory() as out,
        ):

            def git(*args):
                return support.git(repo, *args)

            git("init", "-q")
            git("config", "user.email", "t@t")
            Path(repo, "web").mkdir()
            Path(repo, "web", "a.js").write_text("one\n")
            git("add", ".")
            git("commit", "-qm", "base")
            base = git("rev-parse", "HEAD")
            Path(repo, "web", "a.js").write_text("one\ntwo\n")
            git("commit", "-qam", "branch")

            def local(*args):
                # A gh that fails every call: local mode reads only git.
                result = run_fake(
                    BUNDLE, ["--local", out, *args], FAKE_GH_FAILS, {}, cwd=repo
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout)

            clean = local(base)
            start_path = Path(out, "experience-start.json")
            first_start = json.loads(start_path.read_text())
            self.assertRegex(first_start["run_id"], r"^[0-9a-f]{32}$")
            self.assertEqual(first_start["head"], clean["head"])
            self.assertEqual(
                first_start["diff_hash"],
                hashlib.sha256(Path(out, "pr.diff").read_bytes()).hexdigest(),
            )
            self.assertEqual(
                first_start["manifest_hash"],
                hashlib.sha256(Path(out, "manifest.json").read_bytes()).hexdigest(),
            )
            self.assertEqual(
                json.loads(Path(out, "experience-status.json").read_text()), first_start
            )
            context_status = json.loads(
                Path(out, "experience-context-status.json").read_text()
            )
            self.assertEqual(context_status["outcome"], "ready")
            self.assertEqual(context_status["cases"], 0)
            self.assertIn(
                "not evidence of absence", Path(out, "experience.md").read_text()
            )
            for name in (
                "experience-start.json",
                "experience-status.json",
                "experience.md",
            ):
                self.assertEqual(Path(out, name).stat().st_mode & 0o777, 0o600)
            self.assertEqual(local(base)["head"], clean["head"])
            self.assertEqual(json.loads(start_path.read_text()), first_start)
            # Every commit carries the configured email: the account's own.
            self.assertEqual(clean["outside_reviewers"], "allowed")
            self.assertEqual(clean["against"], f"{base}...HEAD")
            self.assertTrue(clean["committed"])
            self.assertTrue(clean["commit_sizes"]["complete"])
            self.assertEqual(clean["commit_sizes"]["head"], clean["head"])
            self.assertEqual(clean["commit_sizes"]["commits"][0]["known_lines"], 1)
            self.assertEqual(clean["files"][0]["rules"], ["browser.md"])
            self.assertIn("     2 +two", Path(out, "numbered.txt").read_text())

            Path(repo, "web", "b.js").write_text("other\n")
            git("add", ".")
            git("commit", "-qm", "theirs", "--author", "o <o@o>")
            # A branch holding someone else's commit goes to no outside reviewer.
            self.assertEqual(local(base)["outside_reviewers"], "refused")
            git("reset", "-q", "--hard", "HEAD~1")

            Path(repo, "notes.txt").write_text("x\n")
            untracked = local()
            self.assertEqual(untracked["against"], "HEAD")
            self.assertFalse(untracked["committed"])
            self.assertFalse(untracked["commit_sizes"]["complete"])
            self.assertEqual(untracked["files"], [])
            self.assertEqual(untracked["untracked"], ["notes.txt"])
            self.assertEqual(Path(out, "pr.diff").read_text(), "")
            # A base named is the base, untracked files or not.
            named = local(base)
            self.assertEqual(named["against"], f"{base}...HEAD")
            self.assertTrue(named["committed"])
            self.assertIn("     2 +two", Path(out, "numbered.txt").read_text())

            Path(repo, "web", "a.js").write_text("one\ntwo\nthree\n")
            Path(repo, "notes.txt").write_text("x\n")
            dirty = local()
            dirty_start = json.loads(start_path.read_text())
            Path(repo, "web", "a.js").write_text("one\ntwo\nfour\n")
            same_head_new_diff = local()
            new_start = json.loads(start_path.read_text())
            self.assertEqual(same_head_new_diff["head"], dirty["head"])
            self.assertNotEqual(new_start["diff_hash"], dirty_start["diff_hash"])
            self.assertNotEqual(new_start["run_id"], dirty_start["run_id"])
            Path(repo, "web", "a.js").write_text("one\ntwo\nthree\n")
            self.assertEqual(dirty["against"], "HEAD")
            self.assertEqual(dirty["size"]["additions"], 1)
            # With a base and uncommitted work, the base to the working tree:
            # both commits' lines, and nothing a push of HEAD would carry alone.
            whole = local(base)
            self.assertEqual(whole["against"], base)
            self.assertFalse(whole["committed"])
            self.assertEqual(whole["size"]["additions"], 2)
            self.assertEqual(dirty["untracked"], ["notes.txt"])
            self.assertEqual(dirty["unruled"], [])

            # A name git would quote reaches the rule patterns as it is.
            git("add", ".")
            Path(repo, "web", "\u00e9.js").write_text("x\n")
            git("add", ".")
            quoted = local()
            self.assertIn("web/\u00e9.js", [f["path"] for f in quoted["files"]])
            self.assertEqual(quoted["unruled"], ["notes.txt"])


ODDS = SKILLS / "codetrial-odds"


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class OddsTests(unittest.TestCase):
    def test_it_is_typed_only_and_named_for_its_directory(self):
        # Routing never offers it, so the plain-language ranking request
        # stays with codetrial-triage.
        front = (ODDS / "SKILL.md").read_text().split("---", 2)[1]
        self.assertIn("name: codetrial-odds\n", front)
        self.assertIn("disable-model-invocation: true\n", front)

    def test_only_a_whole_sweep_replaces_the_snapshot(self):
        # Records its arguments in the snapshot, or fails as FAKE_SWEEP says.
        sweep = (
            'case "${FAKE_SWEEP:-}" in\n'
            "  fail) echo '{\"status\": [' ; exit 1 ;;\n"
            "  junk) echo '{}' ;;\n"
            "  *) jq -n '{status: [], args: $ARGS.positional}' --args \"$@\" ;;\n"
            "esac\n"
        )
        snapshot = ".git/codetrial-triage/pr-sweep-sysprog21-codetrial.json"
        with tempfile.TemporaryDirectory() as scratch:
            repo = Path(scratch)
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            saved = repo / snapshot

            def run(mode=""):
                return run_fake(
                    ODDS / "snapshot.sh",
                    [],
                    FAKE_GH_FAILS,
                    {"ODDS_SWEEP": sweep},
                    cwd=repo,
                    env={"FAKE_SWEEP": mode},
                )

            first = run()
            self.assertEqual((first.returncode, first.stdout), (0, f"{snapshot}\n"))
            # An empty stale-days leaves the sweep its own default.
            self.assertEqual(
                json.loads(saved.read_text())["args"], ["sysprog21/codetrial", ""]
            )
            self.assertEqual(run().returncode, 0)
            self.assertEqual(
                json.loads(saved.read_text())["args"],
                ["sysprog21/codetrial", "", snapshot],
            )
            kept = saved.read_text()
            for mode in ("fail", "junk"):
                with self.subTest(mode=mode):
                    result = run(mode)
                    self.assertEqual((result.returncode, result.stdout), (1, ""))
                    self.assertIn("the last snapshot is kept", result.stderr)
                    self.assertEqual(saved.read_text(), kept)
                    self.assertEqual(
                        [p.name for p in saved.parent.iterdir()], [saved.name]
                    )


HYGIENE = SKILLS / "codetrial-triage" / "hygiene.sh"

# The PR and its commits; every other call fails, so ci-failure.sh yields no
# diagnosis and no CI item, which is also what a failed lookup must do.
FAKE_GH_HYGIENE = support.stub("skill-scripts/gh-hygiene.sh")

GOOD_MESSAGE = (
    "Add a lobby notice\n\nThe lobby needed it, and this says why in one line.\n"
)


def commit(message, parents=1, at="2026-10-20T00:00:00Z"):
    return {
        "sha": "h1",
        "author": {"login": "contributor"},
        "parents": [{}] * parents,
        "commit": {"message": message, "committer": {"date": at}},
    }


REWORK = (
    "Rebase the current branch onto the upstream default branch and rework the "
    "series into functionally minimal commits, folding similar ones and "
    "enforcing the project's commit message rules."
)


def series(count):
    return [commit(GOOD_MESSAGE) for _ in range(count)]


def size(lines):
    """The PR's changed-line totals, as `gh pr view` reports them."""
    return {"additions": lines, "deletions": 0}


# One commit for each commit rule: a bad message, an agent co-author, a merge.
EVERY_RULE = [
    commit("added a thing."),
    commit(GOOD_MESSAGE + "\nCo-authored-by: Claude <noreply@anthropic.com>\n"),
    commit("Merge branch 'main' into topic", parents=2),
]


def failing_job(gates, on_main=False, name="gates (portable)"):
    return {"name": name, "current": True, "gates": gates, "on_main": on_main}


def agent_marked(messages):
    """Whether the commit-msg hook credits an AI tool in each message: bit 2."""
    hook = ROOT / "scripts" / "git-commit-msg.sh"
    return [
        bool(
            subprocess.run(
                ["sh", str(hook), "--stored", "-"],
                input=message,
                capture_output=True,
                text=True,
            ).returncode
            & 2
        )
        for message in messages
    ]


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class HygieneTests(unittest.TestCase):
    def hygiene(self, commits, said=(), env=(), ci=None, **fields):
        pr = {
            "number": 5,
            "headRefOid": "h1",
            "headRefName": "topic",
            "isCrossRepository": True,
            "isDraft": False,
            "baseRefName": "main",
            "mergeable": "MERGEABLE",
            "author": {"login": "contributor"},
            "body": "Adds a thing.",
            "files": [{"path": "src/a.rs"}],
            "reviews": [],
            "comments": list(said),
        } | fields
        result = run_fake(
            HYGIENE,
            [5],
            FAKE_GH_HYGIENE,
            {"FAKE_PR": json.dumps(pr), "FAKE_COMMITS": json.dumps(commits)}
            | (
                {"FAKE_CI": json.dumps(ci), "HYGIENE_CI": 'cat "$FAKE_CI"\n'}
                if ci is not None
                else {}
            ),
            env=env,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        out = json.loads(result.stdout)
        self.assertEqual(out["body"], "\n\n".join(i["text"] for i in out["items"]))
        return out

    def keys(self, *args, **kwargs):
        out = self.hygiene(*args, **kwargs)
        return out["skip"], [item["key"] for item in out["items"]]

    def comment_keys(self, *args, **kwargs):
        return [c["key"] for c in self.hygiene(*args, **kwargs)["comments"]]

    def test_each_rule_fires_on_its_own_evidence(self):
        commits = EVERY_RULE
        skip, keys = self.keys(
            commits, headRefName="main", files=[{"path": "web/index.html"}]
        )
        self.assertIsNone(skip)
        self.assertEqual(
            keys, ["fork_main", "merge_commit", "commit_rules", "co_authored"]
        )
        # A clean PR is asked for nothing.
        self.assertEqual(self.keys([commit(GOOD_MESSAGE)]), (None, []))

    def test_a_page_change_without_a_screenshot_is_asked_in_a_plain_comment(self):
        good = [commit(GOOD_MESSAGE)]
        text = (
            "Add screenshots to the pull request description to illustrate your "
            "work, as @ColtenOuO suggests. Example: #349"
        )
        out = self.hygiene(good, files=[{"path": "web/index.html"}])
        self.assertEqual(out["comments"], [{"key": "screenshot", "text": text}])
        # It is a comment, so it does not turn the PR into a blocked review.
        self.assertEqual((out["items"], out["body"]), ([], ""))
        shown = "Before and after:\n\n![lobby](https://github.com/user-attachments/assets/x)"
        for name, fields in {
            "an image in the description": {
                "files": [{"path": "web/styles.css"}],
                "body": shown,
            },
            "no page file": {"files": [{"path": "web/problems/a.json"}]},
            "a vendored script": {"files": [{"path": "web/vendor/x.js"}]},
        }.items():
            with self.subTest(name):
                self.assertEqual(self.comment_keys(good, **fields), [])

    def test_a_script_counts_as_a_page_change_when_it_writes_to_the_dom(self):
        good = [commit(GOOD_MESSAGE)]
        files = [{"path": "web/app.js"}]

        def diff(line, path="web/app.js"):
            return f"diff --git a/{path} b/{path}\n+++ b/{path}\n+{line}"

        env = {"FAKE_DIFF": diff("el.textContent = label;")}
        self.assertEqual(self.comment_keys(good, files=files, env=env), ["screenshot"])
        for name, text in {
            "logic only": diff("const total = a + b;"),
            "a test file": diff("el.textContent = 1;", "web/app.test.js"),
            "vendored code": diff("el.innerHTML = 1;", "web/vendor/x.js"),
        }.items():
            with self.subTest(name):
                self.assertEqual(
                    self.comment_keys(good, files=files, env={"FAKE_DIFF": text}), []
                )
        # A diff GitHub will not serve leaves only HTML and CSS as evidence.
        self.assertEqual(self.comment_keys(good, files=files), [])

    def test_a_removed_dom_write_is_a_page_change_too(self):
        good = [commit(GOOD_MESSAGE)]
        gone = "diff --git a/web/app.js b/web/app.js\n+++ b/web/app.js\n-  el.textContent = label;"
        self.assertEqual(
            self.comment_keys(
                good, files=[{"path": "web/app.js"}], env={"FAKE_DIFF": gone}
            ),
            ["screenshot"],
        )

    def test_a_screenshot_already_asked_for_is_not_asked_again(self):
        good = [commit(GOOD_MESSAGE)]
        files = [{"path": "web/index.html"}]
        ask = {
            "author": {"login": "maint"},
            "createdAt": "2026-10-19T00:00:00Z",
            "body": "Add screenshots to the pull request description.",
        }
        # Before the last push or not: the description is what is missing.
        self.assertEqual(self.comment_keys(good, [ask], files=files), [])
        self.assertEqual(
            self.comment_keys(good, [ask | {"isMinimized": True}], files=files),
            ["screenshot"],
        )
        old = review("maint", "CHANGES_REQUESTED", 0, "Show a screenshot.", oid="h0")
        self.assertEqual(self.comment_keys(good, files=files, reviews=[old]), [])
        # A review hidden by hand asks nothing: gh pr view cannot say so.
        hidden = {"FAKE_MINIMIZED": json.dumps([old["id"]])}
        self.assertEqual(
            self.comment_keys(good, files=files, reviews=[old], env=hidden),
            ["screenshot"],
        )
        # Asked on a line of the diff rather than in a comment.
        inline = [
            {"user": {"login": "maint"}, "commit_id": "h0", "body": "A screenshot?"}
        ]
        self.assertEqual(
            self.comment_keys(
                good, files=files, env={"FAKE_INLINE": json.dumps(inline)}
            ),
            [],
        )

    def test_only_an_agent_address_is_an_attribution_marker(self):
        agents = (
            "Claude <noreply@anthropic.com>",
            "Claude Opus 5 (1M context) <noreply@anthropic.com>",
            "Agent <codex@openai.com>",
            "Agent <cursoragent@cursor.com>",
            "Agent <devin-ai-integration[bot]@users.noreply.github.com>",
            # GitHub's noreply form for an app or bot account: ID+login.
            "Agent <158243242+devin-ai-integration[bot]@users.noreply.github.com>",
            "Copilot <198982749+Copilot@users.noreply.github.com>",
            "Agent <copilot@github.com>",
        )
        people = (
            "Ada Lovelace <ada@example.com>",
            "Claude Shannon <claude@example.com>",
            "Ada Lovelace <ada@openai.com>",
            "Ada Lovelace <ada@anthropic.com>",
            "Ada Lovelace <ada@cursor.com>",
            "Ada Lovelace <ada@cursor.sh>",
            "Ada Lovelace <ada@devin.ai>",
            "Ada Lovelace <copilot-research@example.com>",
            # A person's own noreply address has the same ID+login shape,
            # and a bot that is not an agent is credited for other reasons.
            "Ada Lovelace <12345+ada@users.noreply.github.com>",
            "CI <1+github-actions[bot]@users.noreply.github.com>",
        )
        marked = agent_marked(
            [f"{GOOD_MESSAGE}\nCo-authored-by: {who}\n" for who in agents + people]
        )
        self.assertEqual(marked, [True] * len(agents) + [False] * len(people))
        # The footer an agent writes, against prose that names a tool.
        footer = f"{GOOD_MESSAGE}\n\U0001f916 Generated with [Claude Code](https://x)\n"
        prose = f"{GOOD_MESSAGE}\nFix the parser for files generated by codex.\n"
        self.assertEqual(agent_marked([footer, prose]), [True, False])

    def test_a_request_already_made_at_this_head_is_not_repeated(self):
        def said(at):
            return {
                "author": {"login": "maint"},
                "createdAt": at,
                "body": "Hint: run `make hooks`.",
            }

        bad = [commit("added a thing.")]
        self.assertEqual(self.keys(bad, [said("2026-10-21T00:00:00Z")]), (None, []))
        # Said before the last push: the new commits have not heard it.
        self.assertEqual(
            self.keys(bad, [said("2026-10-19T00:00:00Z")]), (None, ["commit_rules"])
        )
        # Dependabot writes its own messages, and CI skips its commits by
        # address, so the same address is never asked to reword one here.
        bot = commit("bump the thing.")
        bot["commit"]["author"] = {
            "email": "49699333+dependabot[bot]@users.noreply.github.com"
        }
        self.assertEqual(self.keys([bot]), (None, []))
        # Asked on a line of this head, rather than in a review body; a line
        # comment left on an older head has not been heard by this one.
        inline = [
            {"user": {"login": "maint"}, "commit_id": head, "body": "Run `make hooks`."}
            for head in ("h1",)
        ]
        self.assertEqual(
            self.keys(bad, env={"FAKE_INLINE": json.dumps(inline)}), (None, [])
        )
        inline[0]["commit_id"] = "h0"
        self.assertEqual(
            self.keys(bad, env={"FAKE_INLINE": json.dumps(inline)}),
            (None, ["commit_rules"]),
        )
        # The push is dated by GitHub's first check suite, not the commit: a
        # commit made before the request but pushed after it has not heard it.
        self.assertEqual(
            self.keys(
                bad,
                [said("2026-10-21T00:00:00Z")],
                env={"FAKE_PUSHED": "2026-10-22T00:00:00Z"},
            ),
            (None, ["commit_rules"]),
        )

    def test_a_broken_rule_and_an_attribution_in_one_message_are_both_asked_for(self):
        both = "added a thing.\n\nCo-authored-by: Claude <noreply@anthropic.com>\n"
        self.assertEqual(
            self.keys([commit(both)]), (None, ["commit_rules", "co_authored"])
        )

    def test_attribution_is_checked_in_merges_and_bot_commits(self):
        message = (
            "Merge branch 'main'\n\nCo-authored-by: Claude <noreply@anthropic.com>\n"
        )
        self.assertEqual(
            self.keys([commit(message, parents=2)]),
            (None, ["merge_commit", "co_authored"]),
        )
        bot = commit(
            GOOD_MESSAGE + "\nCo-authored-by: Claude <noreply@anthropic.com>\n"
        )
        bot["commit"]["author"] = {
            "email": "49699333+dependabot[bot]@users.noreply.github.com"
        }
        self.assertEqual(self.keys([bot]), (None, ["co_authored"]))

    def test_a_reference_on_the_last_line_breaks_a_commit_rule(self):
        refs = GOOD_MESSAGE + "\nRefs #12\n"
        closes = GOOD_MESSAGE + "\nCloses #12\n"
        self.assertEqual(self.keys([commit(refs)]), (None, ["commit_rules"]))
        self.assertEqual(self.keys([commit(closes)]), (None, []))

    def test_each_commit_rule_fires_on_its_own_evidence_alone(self):
        # One rule's evidence at a time, so a predicate that leaned on another
        # rule's evidence would fire on the wrong case or miss its own.
        agent = GOOD_MESSAGE + "\nCo-authored-by: Claude <noreply@anthropic.com>\n"
        cases = {
            "commit_rules": ([commit("added a thing.")], {}),
            "co_authored": ([commit(agent)], {}),
            "merge_commit": ([commit(GOOD_MESSAGE), commit("Merge it", parents=2)], {}),
            "fork_main": ([commit(GOOD_MESSAGE)], {"headRefName": "main"}),
        }
        for key, (commits, fields) in cases.items():
            with self.subTest(key):
                self.assertEqual(self.keys(commits, **fields), (None, [key]))

    def test_a_long_series_for_a_small_change_is_asked_to_be_reworked(self):
        # #624: ten commits for 257 changed lines.
        out = self.hygiene(series(10), **size(257))
        self.assertEqual([i["key"] for i in out["items"]], ["fragmented_series"])
        self.assertEqual(out["body"], REWORK)
        cases = {
            "six commits at thirty lines each": (series(6), size(180), True),
            "one line more per commit than that": (series(6), size(181), False),
            "five commits is a short series": (series(5), size(10), False),
            "no size known": (series(10), {}, False),
        }
        for name, (commits, fields, asked) in cases.items():
            with self.subTest(name):
                keys = self.keys(commits, **fields)[1]
                self.assertEqual("fragmented_series" in keys, asked)

    def test_a_long_series_is_left_to_rebase_when_that_request_covers_it(self):
        commits = series(10)
        # A conflict, or one still unknown, goes to rebase.md, which asks the
        # same rework.
        for mergeable in ("CONFLICTING", "UNKNOWN"):
            with self.subTest(mergeable):
                self.assertEqual(
                    self.keys(commits, mergeable=mergeable, **size(120))[1], []
                )
        # A maintainer's request in either wording stands at this head.
        for said in (
            "Rework the series into functionally minimal commits.",
            "Rework the series into minimal, logically coherent commits.",
        ):
            with self.subTest(said):
                comment = {
                    "author": {"login": "maint"},
                    "createdAt": "2026-10-22T00:00:00Z",
                    "body": said,
                }
                self.assertEqual(
                    self.keys(
                        commits,
                        [comment],
                        env={"FAKE_PUSHED": "2026-10-21T00:00:00Z"},
                        **size(120),
                    )[1],
                    [],
                )

    def test_a_series_request_stands_then_goes_stale_once_the_series_is_reworked(self):
        long, fields = series(10), size(120)
        old = review("maint", "CHANGES_REQUESTED", 3, REWORK, oid="h0") | {
            "id": "R_old"
        }
        other = self.hygiene([commit("added a thing.")])["body"]
        mixed = old | {"body": REWORK + "\n\n" + other}
        # The evidence is unknown (or a merge hides it): nothing is hidden, even
        # a copy that also carries a request that no longer holds, which cannot be
        # posted again.
        merged = long + [commit("Merge main", parents=2)]
        for name, commits, review_, extra in (
            ("still long", long, old, {}),
            ("a mixed copy", long, mixed, {"mergeable": "UNKNOWN"}),
            ("a merge", merged, old, {}),
        ):
            with self.subTest(name):
                out = self.hygiene(commits, reviews=[review_], **fields | extra)
                self.assertEqual(out["hide"], [])
                self.assertNotIn("fragmented_series", [i["key"] for i in out["items"]])
        # Reworked into a short series: the copy no longer describes the PR.
        out = self.hygiene([commit(GOOD_MESSAGE)], reviews=[old], **fields)
        self.assertEqual(out["items"], [])
        self.assertEqual(
            out["hide"], [{"id": "R_old", "key": "fragmented_series", "why": "stale"}]
        )
        # A CI regression arrives on the same long series: the regression request
        # (rebase.md) takes over, and the older copy is replaced.
        ci = {"head": "h1", "stale_base": False, "failing": [failing_job(["clippy"])]}
        out = self.hygiene(long, reviews=[old], ci=ci, **fields)
        self.assertEqual([i["key"] for i in out["items"]], ["ci_regression"])
        self.assertEqual([h["id"] for h in out["hide"]], ["R_old"])

    def test_ci_items_need_a_failure_the_branch_made_at_this_head(self):
        good = [commit(GOOD_MESSAGE)]
        job = failing_job

        def keys(*jobs, head="h1", **fields):
            ci = {"head": head, "stale_base": False, "failing": list(jobs)}
            return self.keys(good, ci=ci, **fields)[1]

        self.assertEqual(keys(job(["indent"])), ["indent"])
        self.assertEqual(keys(job(["clippy"])), ["ci_regression"])
        # A mutation job names no gate and still failed for this branch.
        self.assertEqual(keys(job([], name="mutants (0)")), ["ci_regression"])
        # main fails it too, the log could not be read, only the aggregate
        # check failed, the diagnosis read another head, or a rebase comes
        # first: none of these is the author's to fix here.
        self.assertEqual(keys(job(["indent"], on_main=True)), [])
        self.assertEqual(keys(job(None)), [])
        self.assertEqual(keys(job([], name="check")), [])
        self.assertEqual(keys(job(["clippy"]), head="h0"), [])
        self.assertEqual(keys(job(["clippy"]), mergeable="CONFLICTING"), [])
        self.assertEqual(keys(job(["clippy"]), mergeable="UNKNOWN"), [])
        # Only gates the change cannot reach failed (#785's desktop flake):
        # nothing in the branch made it, so nobody is asked to rework it.
        self.assertEqual(keys(job(["desktop"]) | {"untouched": True}), [])
        self.assertEqual(
            keys(job(["desktop"]) | {"untouched": True}, job(["clippy"])),
            ["ci_regression"],
        )

    def test_a_ci_regression_is_asked_in_the_fixed_rebase_text(self):
        ci = {"head": "h1", "stale_base": False, "failing": [failing_job(["clippy"])]}
        out = self.hygiene([commit(GOOD_MESSAGE)], ci=ci)
        self.assertEqual(out["body"], FIXED)

    def test_a_posted_review_holds_back_every_item_it_carried(self):
        # Each item's marker has to recognize its own text, or the next sweep
        # posts the same review again at the same head.
        commits = EVERY_RULE
        fields = {"headRefName": "main", "files": [{"path": "web/index.html"}]}
        ci = {
            "head": "h1",
            "failing": [
                failing_job(["indent"], name="lint"),
                failing_job(["rust"], name="unit"),
            ],
        }
        out = self.hygiene(commits, ci=ci, **fields)
        self.assertEqual(len(out["items"]), 6)
        posted = review("maint", "CHANGES_REQUESTED", 0, out["body"], oid="h1")
        self.assertEqual(
            self.keys(commits, ci=ci, reviews=[posted], **fields), (None, [])
        )

    def test_a_request_stands_across_pushes_while_its_evidence_holds(self):
        good = [commit(GOOD_MESSAGE)]
        ci = {"head": "h1", "failing": [failing_job(["indent"])]}
        text = self.hygiene(good, ci=ci)["body"]

        def copy(name, days, body=text, oid="h0"):
            return review("maint", "CHANGES_REQUESTED", days, body, oid=oid) | {
                "id": name
            }

        # The copy was left on an earlier head and the gate still fails: no
        # second review, and nothing to hide.
        out = self.hygiene(good, ci=ci, reviews=[copy("R_old", 3)])
        self.assertEqual((out["items"], out["hide"]), ([], []))
        # Hidden by hand, it no longer stands and the request goes out again.
        out = self.hygiene(
            good,
            ci=ci,
            reviews=[copy("R_old", 3)],
            env={"FAKE_MINIMIZED": '["R_old"]'},
        )
        self.assertEqual([i["key"] for i in out["items"]], ["indent"])
        # Two copies left by earlier sweeps: the newest stays.
        out = self.hygiene(good, ci=ci, reviews=[copy("R_a", 3), copy("R_b", 1)])
        self.assertEqual(
            out["hide"], [{"id": "R_a", "key": "indent", "why": "repeated"}]
        )
        self.assertEqual(out["items"], [])
        # A comment carries the request too, and is hidden the same way.
        said = {
            "id": "IC_x",
            "author": {"login": "maint"},
            "createdAt": ago(5),
            "isMinimized": False,
            "body": text,
        }
        out = self.hygiene(good, said=[said], ci=ci, reviews=[copy("R_b", 1)])
        self.assertEqual([h["id"] for h in out["hide"]], ["IC_x"])

    def test_a_request_whose_evidence_is_gone_is_hidden_and_not_repeated(self):
        good = [commit(GOOD_MESSAGE)]
        both = [commit("added a thing.")]
        ci = {"head": "h1", "failing": [failing_job(["indent"])]}
        text = self.hygiene(both, ci=ci)["body"]
        old = review("maint", "CHANGES_REQUESTED", 2, text, oid="h0") | {"id": "R_old"}
        # The gate passes now: the copy describes a PR that no longer exists.
        out = self.hygiene(good, ci={"head": "h1", "failing": []}, reviews=[old])
        self.assertEqual(out["items"], [])
        self.assertEqual(
            out["hide"], [{"id": "R_old", "key": "commit_rules,indent", "why": "stale"}]
        )
        # The commit messages are fixed and the gate still fails: the review
        # that carried both is replaced by one that carries what holds.
        out = self.hygiene(good, ci=ci, reviews=[old])
        self.assertEqual([i["key"] for i in out["items"]], ["indent"])
        self.assertEqual([h["id"] for h in out["hide"]], ["R_old"])
        # A head that moved while it was read hides nothing.
        out = self.hygiene([commit(GOOD_MESSAGE) | {"sha": "h2"}], reviews=[old])
        self.assertEqual(
            (out["skip"], out["hide"]), ("the head moved while it was read", [])
        )

    def test_no_ci_evidence_keeps_the_copy_that_rests_on_it(self):
        good = [commit(GOOD_MESSAGE)]
        failing = {"head": "h1", "failing": [failing_job(["indent"])]}
        text = self.hygiene(good, ci=failing)["body"]
        old = review("maint", "CHANGES_REQUESTED", 2, text, oid="h0") | {"id": "R_old"}
        # None of these says the gate passes: the diagnosis failed, it read
        # another head, a check is still running or held, or a log was unread.
        unknown = {
            "failed": {},
            "another head": {"head": "h0", "failing": []},
            "pending": {"head": "h1", "failing": [], "pending": ["gates"]},
            "held": {"head": "h1", "failing": [], "held": ["gates"]},
            "unread": {"head": "h1", "failing": [failing_job(None)]},
        }
        # A review that carried a request about the messages too, now fixed:
        # it still rests on CI, so it stays while CI is unknown.
        mixed_text = self.hygiene([commit("added a thing.")], ci=failing)["body"]
        mixed = review("maint", "CHANGES_REQUESTED", 2, mixed_text, oid="h0") | {
            "id": "R_mixed"
        }
        for name, ci in unknown.items():
            out = self.hygiene(good, ci=ci, reviews=[old])
            self.assertEqual((out["items"], out["hide"]), ([], []), name)
            out = self.hygiene(good, ci=ci, reviews=[mixed])
            self.assertEqual((out["items"], out["hide"]), ([], []), name)
        # A complete read with nothing failing is the evidence that it is gone.
        out = self.hygiene(good, ci={"head": "h1", "failing": []}, reviews=[old])
        self.assertEqual([h["why"] for h in out["hide"]], ["stale"])

    def test_a_review_with_feedback_of_its_own_is_never_hidden(self):
        good = [commit(GOOD_MESSAGE)]
        failing = {"head": "h1", "failing": [failing_job(["indent"])]}
        text = self.hygiene(good, ci=failing)["body"]
        mixed = review(
            "maint", "CHANGES_REQUESTED", 2, "The API in foo.rs is wrong.\n\n" + text
        ) | {"id": "R_human", "commit": {"oid": "h0"}}
        out = self.hygiene(good, ci={"head": "h1", "failing": []}, reviews=[mixed])
        self.assertEqual(out["hide"], [])

    def test_a_review_hidden_by_hand_is_not_what_was_said(self):
        good = [commit(GOOD_MESSAGE)]
        failing = {"head": "h1", "failing": [failing_job(["indent"])]}
        text = self.hygiene(good, ci=failing)["body"]
        here = review("maint", "CHANGES_REQUESTED", 0, text, oid="h1") | {
            "id": "R_here"
        }
        out = self.hygiene(good, ci=failing, reviews=[here])
        self.assertEqual(out["items"], [])
        out = self.hygiene(
            good, ci=failing, reviews=[here], env={"FAKE_MINIMIZED": '["R_here"]'}
        )
        self.assertEqual([i["key"] for i in out["items"]], ["indent"])

    def test_a_partial_review_listing_skips_the_pr(self):
        out = self.hygiene([commit(GOOD_MESSAGE)], env={"FAKE_MINIMIZED_MORE": "1"})
        self.assertEqual(out["skip"], "the review listing failed")

    def test_a_pr_nobody_should_be_asked_about_is_skipped(self):
        bad = [commit("added a thing.")]
        self.assertEqual(self.keys(bad, isDraft=True), ("draft", []))
        # gh names a bot app/<slug> and flags it, never <slug>[bot].
        bot = {"login": "app/dependabot", "is_bot": True}
        self.assertEqual(self.keys(bad, author=bot), ("a bot's pull request", []))
        self.assertEqual(
            self.keys(bad, author={"login": "maint"}),
            ("a maintainer's pull request", []),
        )
        # Nobody can be told apart as a maintainer, even with comments to read.
        said = [
            {
                "author": {"login": "maint"},
                "createdAt": "2026-10-21T00:00:00Z",
                "body": "x",
            }
        ]
        self.assertEqual(
            self.keys(bad, said, env={"FAKE_NO_PUSHERS": "1"}),
            ("the push listing failed", []),
        )
        # Nothing dates the push, so no request can be read as already asked.
        self.assertEqual(
            self.keys(bad, env={"FAKE_NO_SUITE": "1"}),
            ("no check suite dates the push", []),
        )
        # Commits listed after a push belong to another head.
        moved = [commit("added a thing.") | {"sha": "h2"}]
        self.assertEqual(self.keys(moved), ("the head moved while it was read", []))


GOOD_TARGET = """\
---
name: fixture
description: front matter is not a heading
---
# Foo, bar (baz)
## The `make indent` target/lane
## Repeat
## Repeat
## Closing hashes ##
   ## Indented heading
Setext heading
--------------
## See [the guide](guide.md)
## Émigré café
## a_b & c—d
## The `<id>` and `__init__` hooks
````md
```
# inside four-backtick fence
```
````
~~~
# inside tilde fence
~~~
"""

RESOLVING = """\
# Fixture

[a](target.md#foo-bar-baz) [b](target.md#the-make-indent-targetlane)
[c](target.md#repeat-1) [d](target.md#closing-hashes)
[e](target.md#indented-heading) [f](target.md#setext-heading)
[g](target.md#see-the-guide) [h](target.md#émigré-café) [i](target.md#a_b--cd)
[j](target.md "Title") [k](../../../src/main.rs#L10) [l](https://example.com/x)
[self](#fixture) `[in code](nowhere.md)` [r](target.md#the-id-and-__init__-hooks)
`src/main.rs:12` `src/main.rs#L5` `Cargo.toml` `TODO.md` `make fmt_all`
`make lint` `make -j4 V=1 lint` `scripts/test.sh --fixture` `gates (rust)`

```sh
./scripts/test.sh
cat src/main.rs; ls src/main.rs, src/
make hooks
[in a fence](nowhere.md)
```
"""

DANGLING = """\
# Fixture

[m](target.md#inside-four-backtick-fence) [n](target.md#inside-tilde-fence)
[o](target.md#repeat-2) [p](target.md#description-front-matter-is-not-a-heading)
[q](missing.md)

[ref]: missing-ref.md

`src/nope.rs:3` `Nope.toml` `make test2` `make indent-check`
`scripts/test.sh --fix` `gates (lane-2)` `make -k test3`

```sh
scripts/missing.sh
make no_such_target
```
"""

DANGLING_REPORT = {
    f".claude/skills/fixture/refs.md: {what}"
    for what in (
        "anchor target.md#inside-four-backtick-fence",
        "anchor target.md#inside-tilde-fence",
        "anchor target.md#repeat-2",
        "anchor target.md#description-front-matter-is-not-a-heading",
        "link missing.md",
        "link missing-ref.md",
        "path src/nope.rs",
        "path scripts/missing.sh",
        "file Nope.toml",
        "make test2",
        "make test3",
        "make indent-check",
        "make no_such_target",
        "flag scripts/test.sh --fix",
        "CI lane lane-2",
    )
}


def skill(name, description="Does a thing.", body="# Skill\n"):
    return f"---\nname: {name}\ndescription: {description}\n---\n\n{body}"


class SkillRefsTests(unittest.TestCase):
    def check(self, refs, extra=()):
        with tempfile.TemporaryDirectory() as repo:
            repo = Path(repo)
            files = {
                "Makefile": "hooks:\n\ttrue\nindent:\n\ttrue\nfmt_all:\n\ttrue\n"
                "test lint: hooks\n\ttrue\nindent-check:= yes\n",
                ".github/workflows/check.yml": "jobs:\n  gates:\n"
                "    strategy:\n      matrix:\n        include:\n"
                "          - lane: rust\n          - lane: portable\n",
                "scripts/test.sh": "#!/bin/sh\ncase $1 in --fixture) ;; esac\n"
                'gate skill-refs "$ROOT/scripts/check-skill-refs.py"\n',
                "src/main.rs": "fn main() {}\n",
                "Cargo.toml": "[package]\n",
                ".claude/skills/codetrial-verify/SKILL.md": skill("codetrial-verify"),
                ".claude/skills/fixture/guide.md": "# Guide\n",
                ".claude/skills/fixture/target.md": GOOD_TARGET,
                ".claude/skills/fixture/refs.md": refs,
            } | dict(extra)
            for name, text in files.items():
                (repo / name).parent.mkdir(parents=True, exist_ok=True)
                (repo / name).write_text(text)
            script = repo / "scripts/check-skill-refs.py"
            shutil.copy(SKILL_REFS, script)
            # A rules map is checked against what git tracks.
            subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
            subprocess.run(["git", "add", "."], cwd=repo, check=True)
            return subprocess.run(
                [sys.executable, str(script)], cwd=repo, capture_output=True, text=True
            )

    def test_rule_identifiers_resolve_in_tracked_source(self):
        result = self.check(
            RESOLVING,
            {
                ".claude/skills/fixture/rules/sample.md": (
                    "`docOnlyName` `testOnlyName` `noSuchFunctionAnywhere` "
                    "`realFunction` `realFunc` `PREFIX_*` `NO_SUCH_*` "
                    "`MediaError` `local_pkg::gone_fn` `external_pkg::gone_fn` "
                    "`std::mem::take` `Owner::member` `Owner::realFunction` "
                    "`EntirelyFictitiousOwner::member` `split_mod::inner_fn` "
                    "`dir_mod::dir_fn` `split_mod::absent_fn` "
                    "`nonexistent_outer::split_mod::inner_fn` "
                    "`dir_mod::nested_mod::nested_fn` "
                    "`crate::split_mod::inner_fn`\n"
                ),
                "Cargo.lock": '[[package]]\nname = "local-pkg"\n'
                '[[package]]\nname = "external-pkg"\nsource = "registry+test"\n',
                "src/notes.md": "docOnlyName",
                "src/tests/data.rs": "testOnlyName",
                "web/lib.js": "function realFunction() { return PREFIX_ONE; }",
                "src/owner.rs": "impl Owner { fn member() {} }",
                "src/lib.rs": "mod split_mod;\nmod dir_mod;\n",
                "src/split_mod.rs": "pub fn inner_fn() {}",
                "src/dir_mod/mod.rs": "pub fn dir_fn() {}",
                "src/dir_mod/nested_mod.rs": "pub fn nested_fn() {}",
            },
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(
            set(result.stdout.splitlines()),
            {
                f".claude/skills/fixture/rules/sample.md: identifier {name}"
                for name in (
                    "docOnlyName",
                    "testOnlyName",
                    "noSuchFunctionAnywhere",
                    "realFunc",
                    "NO_SUCH_*",
                    "MediaError",
                    "local_pkg::gone_fn",
                    "Owner::realFunction",
                    "EntirelyFictitiousOwner::member",
                    "split_mod::absent_fn",
                    "nonexistent_outer::split_mod::inner_fn",
                )
            },
        )

    def test_a_check_script_nothing_runs_or_names_is_reported(self):
        unrun = {
            "scripts/check-orphan.py": "",
            "scripts/orphan-check.sh": "",
            "scripts/check-in-ci.py": "",
            "scripts/check-in-hook.mjs": "",
            "scripts/check-by-hand.py": "",
            "scripts/checker-helper.py": "",
            "scripts/check-in-a-comment.py": "",
            "scripts/check-by-claude.py": "",
            ".claude/settings.json": '{"command": "python3 scripts/check-by-claude.py"}\n',
            ".github/workflows/ci.yml": "run: python3 scripts/check-in-ci.py\n"
            "# scripts/check-in-a-comment.py is only named here\n",
            "scripts/git-pre-commit.sh": 'node "$ROOT/scripts/check-in-hook.mjs"\n',
            ".claude/skills/codetrial-verify/SKILL.md": skill(
                "codetrial-verify",
                body="# Verify\n\nRun `scripts/check-by-hand.py` before a release.\n",
            ),
        }
        result = self.check(RESOLVING, unrun)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                "codetrial-verify/SKILL.md: does not name scripts/check-in-a-comment.py",
                "codetrial-verify/SKILL.md: does not name scripts/check-orphan.py",
                "codetrial-verify/SKILL.md: does not name scripts/orphan-check.sh",
            ],
        )

    def test_references_that_resolve_print_nothing(self):
        result = self.check(RESOLVING)
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)

    def test_each_dangling_reference_is_named_once(self):
        result = self.check(DANGLING)
        self.assertEqual(result.returncode, 1, result.stderr)
        lines = result.stdout.splitlines()
        self.assertEqual(set(lines), DANGLING_REPORT)
        self.assertEqual(len(lines), len(DANGLING_REPORT))

    def test_an_unquoted_description_may_not_hold_a_colon_or_a_comment(self):
        base = ".claude/skills/"
        result = self.check(
            RESOLVING,
            {
                base + "colon/SKILL.md": skill("colon", "Read rust.md: then edit."),
                base + "hash/SKILL.md": skill("hash", "Review PR #N and more."),
                base + "both/SKILL.md": skill("both", "Use it: see #N."),
                # The same hazards on a wrapped plain scalar's second line.
                base + "wrapped/SKILL.md": skill(
                    "wrapped", "Fine first line.\n  Then see #N."
                ),
                base + "wrapcolon/SKILL.md": skill("wrapcolon", "Fine.\n  Then: this."),
                base + "trail/SKILL.md": skill("trail", "Fine.\n  Use it for:"),
                # Spellings a loader reads whole: backticks, quotes, a block
                # scalar, and a colon or a hash with no space before it.
                base + "ticks/SKILL.md": skill("ticks", "Review PR `#N` and more."),
                base + "quoted/SKILL.md": skill("quoted", '"Use it: see #N."'),
                base + "single/SKILL.md": skill("single", "'Use it: see #N.'"),
                base + "folded/SKILL.md": skill("folded", ">\n  Use it: see #N."),
                base + "tight/SKILL.md": skill(
                    "tight", "A url http://x.y/a#b, key:value."
                ),
            },
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                f"{base}both/SKILL.md: description has a colon and a space; quote it or reword",
                f"{base}both/SKILL.md: description has a space before #, a YAML comment; use backticks",
                f"{base}colon/SKILL.md: description has a colon and a space; quote it or reword",
                f"{base}hash/SKILL.md: description has a space before #, a YAML comment; use backticks",
                f"{base}trail/SKILL.md: description ends with a colon; quote it or reword",
                f"{base}wrapcolon/SKILL.md: description has a colon and a space; quote it or reword",
                f"{base}wrapped/SKILL.md: description has a space before #, a YAML comment; use backticks",
            ],
        )

    def test_frontmatter_must_name_the_directory_and_describe_it(self):
        base = ".claude/skills/"
        result = self.check(
            RESOLVING,
            {
                base + "good/SKILL.md": skill("good", ">\n  Folded\n  text."),
                base + "renamed/SKILL.md": skill("other"),
                base + "Bad_Name/SKILL.md": skill("Bad_Name"),
                base + "mute/SKILL.md": skill("mute", ""),
                base + "bare/SKILL.md": "# No frontmatter\n",
                # Valid YAML spellings: a quoted name and a trailing comment
                # pass, and an empty quoted or comment-only description fails.
                base + "quoted/SKILL.md": skill('"quoted"', "Quoted name."),
                base + "noted/SKILL.md": skill("noted # routing name"),
                base + "dq/SKILL.md": skill("dq", '""'),
                base + "sq/SKILL.md": skill("sq", "''"),
                base + "todo/SKILL.md": skill("todo", "# TODO"),
            },
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                f"{base}Bad_Name/SKILL.md: name 'Bad_Name' is not lowercase-hyphen",
                f"{base}bare/SKILL.md: frontmatter missing",
                f"{base}dq/SKILL.md: description empty",
                f"{base}mute/SKILL.md: description empty",
                f"{base}renamed/SKILL.md: name other does not match its directory",
                f"{base}sq/SKILL.md: description empty",
                f"{base}todo/SKILL.md: description empty",
            ],
        )

    def test_a_rules_map_names_rules_that_exist_and_paths_that_do(self):
        rules = ".claude/skills/fixture/rules/"
        result = self.check(
            RESOLVING,
            {
                rules + "paths": "# comment\n  # indented\nsrc/* code.md\n"
                "src/* gone.md\nweb/*.mjs code.md\nsrc/* code.md extra.md\n"
                "symbol:TOPIC_* absent.md\nsymbol:abcde* code.md\nsymbol:config code.md\n",
                # Rule files sit a level down and are checked like any other.
                rules + "code.md": "# Code\n\n[gone](../missing.md)\n",
            },
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                f"{rules}code.md: link ../missing.md",
                f"{rules}paths: rule gone.md",
                f"{rules}paths: pattern web/*.mjs",
                f"{rules}paths: line src/* code.md extra.md",
                f"{rules}paths: rule absent.md",
                f"{rules}paths: symbol abcde*",
                f"{rules}paths: symbol config",
            ],
        )


ROUTING_SPEC = importlib.util.spec_from_file_location(
    "check_skill_routing", ROOT / "scripts" / "check-skill-routing.py"
)
routing = importlib.util.module_from_spec(ROUTING_SPEC)
ROUTING_SPEC.loader.exec_module(routing)


class SkillRoutingTests(unittest.TestCase):
    def test_a_skill_fires_by_invocation_or_by_reading_its_file(self):
        skills = ["codetrial-web", "codetrial-review"]

        def used(name, **args):
            content = [{"type": "tool_use", "name": name, "input": args}]
            return routing.first_skill(
                {"type": "assistant", "message": {"content": content}}, skills
            )

        self.assertEqual(used("Skill", skill="codetrial-web"), "codetrial-web")
        self.assertEqual(used("Skill", skill="proj:codetrial-web"), "codetrial-web")
        path = "/tmp/x/.claude/skills/codetrial-review/lenses.md"
        self.assertEqual(used("Read", file_path=path), "codetrial-review")
        # Another skill, another file, or a user message decides nothing.
        self.assertIsNone(used("Skill", skill="gh-review"))
        self.assertIsNone(used("Read", file_path="/tmp/x/docs/install.md"))
        self.assertIsNone(routing.first_skill({"type": "user"}, skills))

    def test_a_run_that_failed_is_an_error_not_a_near_miss(self):
        skill_use = {
            "type": "assistant",
            "message": {
                "content": [
                    {
                        "type": "tool_use",
                        "name": "Skill",
                        "input": {"skill": "codetrial-web"},
                    }
                ]
            },
        }
        cases = {
            "fired": (json.dumps(skill_use), 0, "codetrial-web"),
            "nothing fired": ('{"type": "result", "is_error": false}', 0, "none"),
            "error result": ('{"type": "result", "is_error": true}', 0, "error"),
            "crashed": ("", 1, "error"),
            "never finished": ('{"type": "system"}', 0, "error"),
        }
        for name, (line, code, want) in cases.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as bin_dir:
                support.write_executable(
                    Path(bin_dir) / "claude",
                    f"#!/bin/sh\nprintf '%s\\n' '{line}'\nexit {code}\n",
                )
                # The fake by path and the timeout as an argument: the gate
                # runs cases in one process at once, so a patched PATH or
                # module global would reach another case, or the real claude.
                fake = str(Path(bin_dir) / "claude")
                got = routing.run_query("q", bin_dir, ["codetrial-web"], 30, fake)
                self.assertEqual(got, want)

    def test_a_claude_that_cannot_start_is_an_error(self):
        self.assertEqual(
            routing.run_query("q", ".", [], 1, "/nonexistent/claude"), "error"
        )

    def test_zero_runs_is_refused_rather_than_passed(self):
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "check-skill-routing.py"),
                "--runs",
                "0",
            ],
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--runs must be at least 1", result.stderr)

    def test_a_run_past_the_timeout_is_an_error(self):
        with tempfile.TemporaryDirectory() as bin_dir:
            support.write_executable(
                Path(bin_dir) / "claude", "#!/bin/sh\nexec sleep 30\n"
            )
            fake = str(Path(bin_dir) / "claude")
            self.assertEqual(routing.run_query("q", bin_dir, [], 0.5, fake), "error")

    def test_the_fixture_carries_the_skills_and_nothing_ignored(self):
        names = routing.fixture_names()
        self.assertIn(".claude/skills/codetrial-verify/SKILL.md", names)
        # No project hook or setting, no build output, and of the env files only
        # the tracked template, never a per-person credential file.
        claude = {n for n in names if n.startswith(".claude/")}
        self.assertTrue(all(n.startswith(".claude/skills/") for n in claude))
        self.assertFalse(any(n.startswith("target/") for n in names))
        env = [n for n in names if n.startswith("config/") and ".env." in n]
        self.assertEqual(env, ["config/codetrial.env.example"])


class MemoryPreparationFlowTests(unittest.TestCase):
    def test_documented_review_flow_handles_empty_interrupted_and_degraded_results(
        self,
    ):
        text = (SKILLS / "codetrial-review/SKILL.md").read_text()
        snippet = next(
            block.split("```", 1)[0]
            for block in text.split("```sh\n")[1:]
            if block.startswith("bundle=")
        )
        triage_text = (SKILLS / "codetrial-triage/review-prs.md").read_text()
        triage_snippet = next(
            block.split("```", 1)[0]
            for block in triage_text.split("```sh\n")[1:]
            if block.lstrip().startswith("history_ok=")
        )
        flows = (("review", snippet), ("triage", triage_snippet))
        cases = [
            ("ready", 0, {"outcome": "ready", "code": "ready"}, True, False),
            ("partial", 2, {"outcome": "degraded", "code": "budget"}, True, False),
            ("busy", 1, {"outcome": "error", "code": "busy"}, True, False),
            ("storage", 1, {"outcome": "error", "code": "storage"}, False, False),
            ("invalid", 2, "invalid", False, False),
            ("interrupted", 130, "", False, False),
            ("multiple", 0, '{"outcome":"ready"} {"outcome":"ready"}', False, False),
            ("wrong-exit", 2, {"outcome": "ready", "code": "ready"}, False, False),
            ("context-failed", 0, {"outcome": "ready", "code": "ready"}, True, True),
        ]
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            (base / "bin").mkdir()
            (base / "review-7").mkdir()
            support.write_executable(
                base / "bin/python3",
                "#!"
                + sys.executable
                + "\n"
                + """import os,sys
from pathlib import Path
if 'ensure' in sys.argv:
    print(os.environ['CASE_JSON'])
    sys.exit(int(os.environ['CASE_EXIT']))
with open(os.environ['CALL_LOG'], 'a') as out:
    out.write(' '.join(sys.argv[1:]) + '\\n')
if os.environ['CONTEXT_FAIL'] == 'true':
    sys.exit(1)
Path(sys.argv[-1], 'history.md').write_text('fixture context')
""",
            )
            for flow, snippet in flows:
                for name, code, value, context_called, context_failed in cases:
                    with self.subTest(flow=flow, case=name):
                        log = base / "calls"
                        if log.exists():
                            log.unlink()
                        env = dict(
                            os.environ,
                            PATH=str(base / "bin") + ":" + os.environ["PATH"],
                            SCRATCH=str(base),
                            dir=str(base / "review-7"),
                            shared_memory_status=str(
                                base / "review-7/memory-status.json"
                            ),
                            shared_memory_exit=str(code),
                            pr="7",
                            CASE_EXIT=str(code),
                            CASE_JSON=json.dumps(value)
                            if isinstance(value, dict)
                            else value,
                            CALL_LOG=str(log),
                            CONTEXT_FAIL=str(context_failed).lower(),
                        )
                        (base / "review-7/memory-status.json").write_text(
                            env["CASE_JSON"]
                        )
                        result = subprocess.run(
                            ["bash", "-e", "-u", "-o", "pipefail", "-c", snippet],
                            env=env,
                            capture_output=True,
                            text=True,
                        )
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(log.exists(), context_called)
                        if context_called:
                            calls = log.read_text().split()
                            self.assertIn("context", calls)
                            self.assertIn("--no-migrate", calls)
                            self.assertNotIn("experience", calls)
                        history = (base / "review-7/history.md").read_text()
                        self.assertEqual(
                            "fixture context" in history,
                            context_called and not context_failed,
                        )


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class ReviewQueueTests(unittest.TestCase):
    """review-pick.sh and review-finish.sh share the ledger in the git dir."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.ledger = self.repo / ".git" / "codetrial-triage" / "reviewed"

    def pick(self, sweep):
        path = self.repo / "sweep.json"
        path.write_text(json.dumps(sweep))
        result = subprocess.run(
            ["sh", str(REVIEW_PICK), str(path)],
            cwd=self.repo,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def finish(self, draft, live, inline_rc=0, gh=None, **env):
        path = self.repo / "draft.json"
        path.write_text(json.dumps(draft))
        with tempfile.TemporaryDirectory() as scratch:
            support.write_executable(Path(scratch) / "gh", gh or FAKE_GH_LIVE)
            # The stand-in for post-inline.sh logs that it was asked to post.
            support.write_executable(Path(scratch) / "inline.sh", FAKE_INLINE_LOG)
            return subprocess.run(
                ["sh", str(REVIEW_FINISH), "7", str(path)],
                cwd=self.repo,
                capture_output=True,
                text=True,
                env=os.environ
                | {
                    "PATH": f"{scratch}:{os.environ['PATH']}",
                    "REVIEW_FINISH_INLINE": f"{scratch}/inline.sh",
                    "FAKE_LIVE": live,
                    "FAKE_INLINE_LOG": f"{self.repo}/inline.log",
                    "FAKE_INLINE_RC": str(inline_rc),
                }
                | env,
            )

    def posted(self):
        log = self.repo / "inline.log"
        return log.read_text() if log.exists() else ""

    def test_brief_reads_a_crashed_or_empty_status_as_unavailable(self):
        pick = {
            "pr": 1,
            "head": "abc",
            "title": "T",
            "why": [],
            "since": None,
            "outdated": [],
            "collide": [],
        }
        (self.repo / "pick.json").write_text(json.dumps(pick))
        for text in ("", "{}", "not json", '{"outcome": null}'):
            (self.repo / "status.json").write_text(text)
            result = subprocess.run(
                [
                    "sh",
                    str(REVIEW_BRIEF),
                    str(self.repo / "pick.json"),
                    "/s",
                    str(self.repo / "status.json"),
                    "1",
                ],
                capture_output=True,
                text=True,
            )
            self.assertIn("Outcome/reason/coverage: unavailable.", result.stdout, text)

    @staticmethod
    def status_entry(pr, grade="low", head="h", author="a", human=0, bot=0):
        return {
            "pr": pr,
            "grade": grade,
            "head": head,
            "author": author,
            "title": "t",
            "why": [],
            "threads": {"human": human, "bot": bot, "by": []},
        }

    def one_pr_sweep(self, human):
        return {
            "viewer": "maint",
            "outdated": [],
            "collide": [],
            "status": [self.status_entry(1, human=human)],
        }

    def test_pick_includes_a_draft_with_an_open_thread(self):
        entry = self.status_entry
        sweep = {
            "viewer": "maint",
            "outdated": [],
            "collide": [],
            "status": [
                entry(1, "draft", human=2),
                entry(2, "draft"),
                entry(3, "medium"),
                entry(4, "medium", bot=1),
                entry(5, "draft", author="maint", human=1),
            ],
        }
        self.assertEqual([p["pr"] for p in self.pick(sweep)], [1, 4])

    def test_pick_leaves_a_pr_waiting_on_a_series_rework_to_its_author(self):
        # The series is about to be rewritten, so a review of this head would be
        # read against commits that are gone. Open threads still bring it back.
        entry = self.status_entry
        sweep = {
            "viewer": "maint",
            "outdated": [],
            "collide": [],
            "status": [
                entry(1, "blocked") | {"rework": True},
                entry(2, "blocked", human=1) | {"rework": True},
                entry(3, "blocked"),
            ],
        }
        self.assertEqual([p["pr"] for p in self.pick(sweep)], [2, 3])

    def test_pick_skips_a_reviewed_head_whose_only_threads_are_the_viewers(self):
        # Nothing was pushed and every open thread is the viewer's own, so the
        # author is asked nothing and no diff is left to read.
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        self.ledger.write_text("1 h 0\n")

        def picked(by, bot=0, head="h"):
            sweep = self.one_pr_sweep(1)
            sweep["status"][0]["head"] = head
            sweep["status"][0]["threads"] = {"human": 1, "bot": bot, "by": by}
            return [p["pr"] for p in self.pick(sweep)]

        self.assertEqual(picked(["maint"]), [])
        self.assertEqual(picked(["maint", "other"]), [1])
        self.assertEqual(picked(["maint"], bot=1), [1])
        self.assertEqual(picked([]), [1])
        # A new head is read whoever opened its threads.
        self.assertEqual(picked(["maint"], head="h2"), [1])

    def test_pick_leaves_a_pr_held_in_the_sweep(self):
        hold = self.repo / ".git" / "codetrial-sweep" / "hold-prs"
        hold.parent.mkdir(parents=True)
        hold.write_text("1\n")
        self.assertEqual(self.pick(self.one_pr_sweep(1)), [])
        hold.write_text(" 1 \r\n")
        self.assertEqual(self.pick(self.one_pr_sweep(1)), [])
        hold.write_text("11\n")
        self.assertEqual(len(self.pick(self.one_pr_sweep(1))), 1)

    def test_pick_rereads_a_head_only_when_open_threads_grew(self):
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        self.ledger.write_text("1 h 2\n")
        self.assertEqual(self.pick(self.one_pr_sweep(2)), [])
        self.assertEqual(self.pick(self.one_pr_sweep(1)), [])
        self.assertEqual(len(self.pick(self.one_pr_sweep(3))), 1)
        self.ledger.write_text("1 h\n")
        self.assertEqual(self.pick(self.one_pr_sweep(3)), [])
        # Only the newest line for the head counts, so 2 -> 1 -> 2 is growth.
        self.ledger.write_text("1 h 2\n1 h 1\n")
        self.assertEqual(len(self.pick(self.one_pr_sweep(2))), 1)

    def test_finish_records_the_open_thread_count_from_the_sweep(self):
        scratch = self.repo / "scratch"
        scratch.mkdir()
        entry = self.status_entry
        sweep = {
            "status": [
                entry(7, head="old", human=9),
                entry(7, head="abc", human=3, bot=1),
            ]
        }
        (scratch / "sweep.json").write_text(json.dumps(sweep))
        draft = {"pr": 7, "sha": "abc", "comments": [], "similar": [], "resolve": []}
        self.assertEqual(self.finish(draft, "abc", SCRATCH=str(scratch)).returncode, 0)
        self.assertEqual(self.ledger.read_text(), "7 abc 4\n")

    def test_pick_hands_the_newest_reviewed_head_to_the_bundle(self):
        sweep = {
            "viewer": "maint",
            "outdated": [],
            "collide": [],
            "status": [
                {
                    "pr": 1,
                    "grade": "low",
                    "head": "h3",
                    "author": "a",
                    "title": "t",
                    "why": [],
                }
            ],
        }
        self.ledger.parent.mkdir(parents=True)
        self.ledger.write_text("1 h1\n1 h2\n")
        self.assertEqual(self.pick(sweep)[0]["since"], "h2")

    def test_brief_names_the_pr_its_history_and_its_collisions(self):
        pick = {
            "pr": 519,
            "head": "abc",
            "title": "T",
            "why": ["5 open thread(s)"],
            "since": "old",
            "outdated": [{"thread": "T1", "path": "a.js"}],
            "collide": [{"other": 110, "path": "web/x.js", "context": ["f"]}],
        }
        (self.repo / "pick.json").write_text(json.dumps(pick))
        (self.repo / "status.json").write_text(
            json.dumps({"outcome": "degraded", "reason": "busy"})
        )
        result = subprocess.run(
            [
                "sh",
                str(REVIEW_BRIEF),
                str(self.repo / "pick.json"),
                "/s",
                str(self.repo / "status.json"),
                "2",
            ],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        for want in (
            "PR #519",
            "head abc",
            "shared_memory_exit=2",
            "degraded (busy)",
            "collides with #110 at web/x.js (f)",
            "reviewed head: old",
            "T1 (a.js)",
        ):
            self.assertIn(want.lower(), result.stdout.lower())

    def test_both_briefs_allow_the_one_write_the_bundle_makes(self):
        # The bundle may fetch commits by SHA into the clone's object store, so a
        # brief that says only "write under <scratch>" contradicts the step.
        (self.repo / "pick.json").write_text(
            json.dumps({"pr": 1, "head": "abc", "title": "T", "why": []})
        )
        (self.repo / "status.json").write_text(json.dumps({"outcome": "ready"}))
        generated = subprocess.run(
            [
                "sh",
                str(REVIEW_BRIEF),
                str(self.repo / "pick.json"),
                "/s",
                str(self.repo / "status.json"),
                "0",
            ],
            capture_output=True,
            text=True,
        )
        self.assertEqual(generated.returncode, 0, generated.stderr)
        template = (SKILLS / "codetrial-triage/review-prs.md").read_text()
        for name, brief in (("generated", generated.stdout), ("template", template)):
            flat = " ".join(brief.split())
            with self.subTest(brief=name):
                self.assertIn("fetched by SHA into its object store", flat)
                self.assertIn("(no ref, no working tree)", flat)

    def test_pick_skips_graded_up_prs_the_viewers_and_reviewed_heads(self):
        def row(pr, grade, head, author="someone"):
            return {
                "pr": pr,
                "grade": grade,
                "head": head,
                "author": author,
                "title": f"t{pr}",
                "why": [],
            }

        sweep = {
            "viewer": "maint",
            "status": [
                row(1, "low", "h1"),
                row(2, "high", "h2"),
                row(3, "blocked", "h3", author="maint"),
                row(4, "blocked", "h4new"),
                row(5, "low", "h5"),
            ],
            "outdated": [{"pr": 1, "thread": "T1", "path": "a.js"}],
            "collide": [{"a": 1, "b": 5, "path": "web/x.js", "context": ["f"]}],
        }
        self.ledger.parent.mkdir(parents=True)
        self.ledger.write_text("4 h4old\n5 h5\n")
        picked = self.pick(sweep)
        self.assertEqual([p["pr"] for p in picked], [1, 4])
        self.assertIsNone(picked[0]["since"])
        self.assertEqual(picked[0]["outdated"], [{"thread": "T1", "path": "a.js"}])
        self.assertEqual(picked[0]["collide"][0]["other"], 5)
        self.assertEqual(picked[1]["since"], "h4old")

    def test_finish_records_the_head_only_when_nothing_is_left(self):
        draft = {"pr": 7, "sha": "abc", "comments": [], "similar": [], "resolve": []}
        self.assertEqual(self.finish(draft, "abc").returncode, 0)
        self.assertEqual(self.ledger.read_text(), "7 abc\n")

    def refine_draft(self, refine):
        return {
            "pr": 7,
            "sha": "abc",
            "comments": [],
            "similar": [],
            "resolve": [],
            "refine": refine,
        }

    def finish_refine(self, refine, **env):
        env = {"FAKE_HISTORY": "", "FAKE_LOG": f"{self.repo}/gh.log"} | env
        return self.finish(self.refine_draft(refine), "abc", gh=FAKE_GH_REFINE, **env)

    def test_finish_posts_the_refine_comment_with_every_listed_thread(self):
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        self.assertEqual(self.finish_refine(threads).returncode, 0)
        log = (self.repo / "gh.log").read_text()
        self.assertIn("refine the change", log)
        self.assertIn("pull/7#c1", log)
        self.assertIn("Checked at abc.", log)
        self.assertNotIn("DELETE", log)
        self.assertEqual(self.ledger.read_text(), "7 abc\n")

    def test_finish_deletes_the_stale_copies_once_the_new_reminder_is_posted(self):
        text = (SKILLS / "codetrial-triage" / "refine.md").read_text()
        history = json.dumps(
            [
                {"id": 11, "user": {"login": "viewer"}, "body": text + "\nOld list"},
                {"id": 12, "user": {"login": "someone"}, "body": text},
                {"id": 13, "user": {"login": "viewer"}, "body": "Thanks!"},
            ]
        )
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        self.assertEqual(
            self.finish_refine(threads, FAKE_HISTORY=history).returncode, 0
        )
        log = (self.repo / "gh.log").read_text()
        self.assertIn("issues/comments/11", log)
        self.assertNotIn("issues/comments/12", log)
        self.assertNotIn("issues/comments/13", log)
        self.assertLess(log.index("comment"), log.index("issues/comments/11"))

        # A reminder that did not post leaves the old one standing.
        (self.repo / "gh.log").unlink()
        failed = self.finish_refine(
            threads, FAKE_HISTORY=history, FAKE_COMMENT_FAIL="1"
        )
        self.assertEqual(failed.returncode, 4)
        self.assertFalse((self.repo / "gh.log").exists())

    def test_finish_retry_keeps_the_identical_reminder_and_clears_the_rest(self):
        text = (SKILLS / "codetrial-triage" / "refine.md").read_text()
        current = (
            text
            + "\nNot addressed at the current head:\n"
            + "- https://github.com/o/r/pull/7#c1 (`a.js`)\n"
            + "\nChecked at abc.\n"
        )
        history = json.dumps(
            [
                {"id": 20, "user": {"login": "viewer"}, "body": current},
                {"id": 21, "user": {"login": "viewer"}, "body": text + "\nOld"},
            ]
        )
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        self.assertEqual(
            self.finish_refine(threads, FAKE_HISTORY=history).returncode, 0
        )
        log = (self.repo / "gh.log").read_text()
        self.assertNotIn("comment\n", log)
        self.assertIn("issues/comments/21", log)
        self.assertNotIn("issues/comments/20", log)

    def test_finish_keeps_one_identical_reminder_and_deletes_a_second(self):
        text = (SKILLS / "codetrial-triage" / "refine.md").read_text()
        current = (
            text
            + "\nNot addressed at the current head:\n"
            + "- https://github.com/o/r/pull/7#c1 (`a.js`)\n"
            + "\nChecked at abc.\n"
        )
        history = json.dumps(
            [
                {"id": 30, "user": {"login": "viewer"}, "body": current},
                {"id": 31, "user": {"login": "viewer"}, "body": current},
            ]
        )
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        self.assertEqual(
            self.finish_refine(threads, FAKE_HISTORY=history).returncode, 0
        )
        log = (self.repo / "gh.log").read_text()
        self.assertIn("issues/comments/31", log)
        self.assertNotIn("issues/comments/30", log)
        self.assertNotIn("comment\n", log)

    def test_finish_keeps_the_head_out_when_a_stale_copy_cannot_be_deleted(self):
        text = (SKILLS / "codetrial-triage" / "refine.md").read_text()
        history = json.dumps(
            [{"id": 40, "user": {"login": "viewer"}, "body": text + "\nOld"}]
        )
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        result = self.finish_refine(threads, FAKE_HISTORY=history, FAKE_DELETE_FAIL="1")
        self.assertEqual(result.returncode, 4)
        self.assertFalse(self.ledger.exists() and self.ledger.read_text())

    def test_finish_asks_the_author_to_resolve_an_addressed_thread(self):
        threads = [
            {"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"},
            {
                "url": "https://github.com/o/r/pull/7#c2",
                "path": "b.js",
                "kind": "resolve",
            },
        ]
        self.assertEqual(self.finish_refine(threads).returncode, 0)
        log = (self.repo / "gh.log").read_text()
        self.assertIn("resolve", log.split("Not addressed")[0])
        self.assertLess(log.index("#c1"), log.index("reply with what changed"))
        self.assertLess(log.index("reply with what changed"), log.index("#c2"))

    def test_finish_keeps_the_head_out_when_the_refine_comment_fails(self):
        threads = [{"url": "https://github.com/o/r/pull/7#c1", "path": "a.js"}]
        for fail in ("FAKE_COMMENT_FAIL", "FAKE_API_FAIL"):
            result = self.finish_refine(threads, **{fail: "1"})
            self.assertEqual(result.returncode, 4, fail)
            self.assertFalse(self.ledger.exists() and self.ledger.read_text(), fail)

    def test_finish_refuses_a_malformed_refine_before_posting(self):
        for refine in (
            "x",
            [{}],
            [{"url": "u"}],
            [{"url": 1, "path": "p"}],
            [{"url": "u", "path": "p", "kind": "other"}],
        ):
            result = self.finish_refine(refine)
            self.assertEqual(result.returncode, 2, refine)
            self.assertFalse((self.repo / "gh.log").exists())

    def test_finish_refuses_a_moved_head_and_posts_nothing(self):
        draft = {
            "pr": 7,
            "sha": "abc",
            "comments": [{"path": "a"}],
            "similar": [],
            "resolve": [],
        }
        self.assertEqual(self.finish(draft, "def").returncode, 3)
        self.assertEqual(self.posted(), "")
        self.assertFalse(self.ledger.exists())

    def test_finish_posts_the_inline_comments_and_records_only_after_they_land(self):
        draft = {
            "pr": 7,
            "sha": "abc",
            "comments": [{"path": "a"}],
            "similar": [],
            "resolve": [],
        }
        self.assertEqual(self.finish(draft, "abc").returncode, 0)
        self.assertIn("7 ", self.posted())
        self.assertEqual(self.ledger.read_text(), "7 abc\n")
        self.ledger.unlink()
        result = self.finish(draft, "abc", inline_rc=1)
        self.assertEqual(result.returncode, 1)
        self.assertFalse(self.ledger.exists())

    def test_finish_refuses_a_sha_that_would_split_into_other_fields(self):
        draft = {
            "pr": 7,
            "sha": "abc 0 0",
            "comments": [{"path": "a"}],
            "similar": [],
            "resolve": [],
        }
        result = self.finish(draft, "abc 0 0")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.posted(), "")
        self.assertFalse(self.ledger.exists())

    def test_finish_leaves_a_thread_to_resolve_to_the_caller(self):
        draft = {
            "pr": 7,
            "sha": "abc",
            "comments": [],
            "similar": [],
            "resolve": [{"thread": "T1", "path": "a.js", "why": "fixed"}],
        }
        result = self.finish(draft, "abc")
        self.assertEqual(result.returncode, 4)
        self.assertIn("T1", result.stdout)
        self.assertFalse(self.ledger.exists())

    def test_finish_refuses_unpostable_notices_before_posting_anything(self):
        draft = {
            "pr": 7,
            "sha": "abc",
            "comments": [{"path": "a"}],
            "resolve": [],
            "similar": [
                {
                    "kind": "pr",
                    "number": 8,
                    "notice": "see #8",
                    "other_notice": "see #7",
                    "other_sha": "h8",
                }
            ],
        }
        # No SCRATCH for the pair ledger, then a notice that names no thread.
        for env, similar in (
            ({"SCRATCH": ""}, draft["similar"]),
            (
                {"SCRATCH": str(self.repo)},
                [draft["similar"][0] | {"notice": "no link"}],
            ),
        ):
            result = self.finish(draft | {"similar": similar}, "abc", **env)
            self.assertEqual(result.returncode, 2, env)
            self.assertEqual(self.posted(), "")
            self.assertFalse(self.ledger.exists())

    def test_finish_refuses_a_malformed_draft_before_recording_anything(self):
        good = {"pr": 7, "sha": "abc", "comments": [], "similar": [], "resolve": []}
        for field, value in (
            ("similar", True),
            ("comments", "x"),
            ("pr", 8),
            ("sha", None),
        ):
            result = self.finish(good | {field: value}, "abc")
            self.assertEqual(result.returncode, 2, field)
            self.assertFalse(self.ledger.exists(), field)


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class ApplyPrActionsTests(unittest.TestCase):
    """apply-pr-actions.sh against a gh that logs every write it is asked for."""

    FAKE = FAKE_GH_APPLY
    QUIET = {"approve": [], "rebase": [], "hide": []}

    def sweep(self, **fields):
        base = {
            "maintainers_known": True,
            "viewer": "viewer",
            "prs": [{"number": n, "head": f"h{n}"} for n in (1, 2, 3, 4)],
            "approve": [
                self.approval()["approve"][0],
                self.approval(pr=2, run=12, first_time=False)["approve"][0],
            ],
            "rebase": [{"pr": 3, "reason": "conflicts"}],
            "hide": [
                {"pr": 3, "id": "IC_3", "by": "maint"},
                {"pr": 4, "id": "IC_4", "by": "maint"},
            ],
            "hide_resolved": [],
            "refine_stale": [],
        }
        return json.dumps(base | fields)

    def run_actions(
        self,
        sweep,
        workflows=None,
        repo=None,
        hygiene=None,
        args=(),
        cwd=None,
        script=APPLY_ACTIONS,
        **env,
    ):
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "bin").mkdir()
            support.write_executable(scratch / "bin" / "gh", self.FAKE)
            (scratch / "sweep.json").write_text(sweep)
            (scratch / "log").write_text("")
            # The evidence check has its own suite (test_gate_approve.py).
            support.write_executable(scratch / "evidence.sh", FAKE_EVIDENCE)
            env.setdefault("APPLY_GATE_EVIDENCE", str(scratch / "evidence.sh"))
            # A workflow directory the guard reads; None leaves the real one.
            if workflows is not None:
                (scratch / "wf").mkdir()
                for name, text in workflows.items():
                    (scratch / "wf" / name).write_text(text)
                env["WORKFLOWS_DIR"] = str(scratch / "wf")
            # A hygiene.sh stand-in: $1 is the PR, and it prints that PR's result.
            if hygiene is not None:
                (scratch / "hygiene.sh").write_text(hygiene)
                env["APPLY_HYGIENE"] = str(scratch / "hygiene.sh")
            result = subprocess.run(
                ["sh", str(script), str(scratch / "sweep.json")]
                + ([repo] if repo else [])
                + (["--hygiene"] if hygiene is not None else [])
                + list(args),
                cwd=cwd,
                capture_output=True,
                text=True,
                env=os.environ
                | {
                    "PATH": f"{scratch / 'bin'}:{os.environ['PATH']}",
                    "FAKE_LOG": str(scratch / "log"),
                }
                | env,
            )
            log = (scratch / "log").read_text()
        receipts = [json.loads(line) for line in result.stdout.splitlines()]
        return result, {(r["action"], r["pr"]): r["result"] for r in receipts}, log

    def approval(self, **fields):
        entry = {
            "pr": 1,
            "run": 11,
            "head": HEAD_SHA,
            "first_time": True,
            "touches_workflows": False,
            "files_truncated": False,
        }
        return {"approve": [entry | fields]}

    def authored(self, **fields):
        return self.sweep(
            approve=[],
            rebase=[{"pr": 3, "reason": "conflicts", "author": "quiet-one"}],
            hide=[{"pr": 3, "id": "IC_3", "by": "maint"}],
            **fields,
        )

    def quiet(self, text):
        """run_actions options for a checkout whose quiet-authors holds `text`.

        The script is a copy inside that scratch checkout, run from a directory
        that is no repository: the list belongs to the script's own checkout.
        """
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "checkout"
        triage = root / ".claude" / "skills" / "codetrial-triage"
        shutil.copytree(APPLY_ACTIONS.parent, triage)
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        path = root / ".git" / "codetrial-triage" / "quiet-authors"
        path.parent.mkdir()
        path.write_text(text)
        elsewhere = Path(tmp.name) / "elsewhere"
        elsewhere.mkdir()
        return {"script": triage / APPLY_ACTIONS.name, "cwd": elsewhere}

    def test_a_quiet_author_is_not_asked_to_rebase(self):
        _, got, log = self.run_actions(
            self.authored(), **self.quiet("# never nudged\n  quiet-one  \n")
        )
        self.assertEqual(got[("rebase", 3)], "skipped")
        # The earlier request is the only one standing, so it stays visible.
        self.assertEqual(got[("hide", 3)], "skipped")
        self.assertNotIn("pulls/3/reviews", log)

    def test_an_author_not_listed_is_still_asked(self):
        _, got, _ = self.run_actions(self.authored(), **self.quiet("quiet\n"))
        self.assertEqual(got[("rebase", 3)], "applied")
        # A login is the same one in any case.
        _, got, _ = self.run_actions(self.authored(), **self.quiet("Quiet-One\n"))
        self.assertEqual(got[("rebase", 3)], "skipped")

    def test_no_rebase_leaves_requests_and_their_hides_to_their_owner(self):
        _, got, log = self.run_actions(self.authored(), args=["--no-rebase"])
        self.assertEqual(got, {})
        self.assertNotIn("pulls/3/reviews", log)
        self.assertNotIn("minimizeComment", log)

    def test_a_quiet_author_gets_no_ci_regression_from_hygiene(self):
        found = (
            'echo \'{"pr":\'"$1"\',"head":"h\'"$1"\'","items":'
            '[{"key":"ci_regression","text":"rebase"}],"body":"rebase"}\'\n'
        )
        prs = [{"number": 1, "head": "h1", "author": "quiet-one"}]
        _, got, log = self.run_actions(
            self.sweep(approve=[], rebase=[], hide=[], prs=prs),
            hygiene=found,
            **self.quiet("quiet-one\n"),
        )
        self.assertEqual(got[("hygiene_ci_regression", 1)], "skipped")
        self.assertNotIn(("hygiene", 1), got)
        self.assertNotIn("pulls/1/reviews", log)

    HYGIENE = (
        'case "$1" in\n'
        '  1) echo \'{"pr":1,"head":"h1","items":[{"key":"indent"}],"body":"fix"}\' ;;\n'
        '  2) echo \'{"pr":2,"head":"h2","items":[],"body":""}\' ;;\n'
        '  3) echo \'{"pr":3,"head":"h3","items":[{"key":"k"}],"body":"old"}\' ;;\n'
        "  *) exit 1 ;;\n"
        "esac\n"
    )

    def test_hygiene_reviews_post_only_a_body_read_at_the_live_head(self):
        quiet = self.QUIET
        result, got, log = self.run_actions(
            self.sweep(**quiet), hygiene=self.HYGIENE, FAKE_MOVED="3"
        )
        self.assertEqual(
            got,
            {
                ("hygiene", 1): "applied",
                ("hygiene", 3): "skipped",
                ("hygiene", 4): "failed",
            },
        )
        # The empty body of PR 2 posts nothing, and a failed read exits 1.
        self.assertEqual(result.returncode, 1)
        self.assertIn("pulls/1/reviews -f commit_id=h1", log)
        self.assertNotIn("pulls/2/reviews", log)
        self.assertNotIn("pulls/3/reviews", log)

    FLAKY_HYGIENE = (
        'case "$1" in\n'
        "  1)\n"
        '    if [ -e "$FAKE_LOG.tried" ]; then\n'
        '      echo \'{"pr":1,"head":"h1","items":[{"key":"indent"}],"body":"fix"}\'\n'
        "    else\n"
        '      : > "$FAKE_LOG.tried"\n'
        '      echo "HTTP 502: Bad Gateway" >&2\n'
        "      exit 1\n"
        "    fi ;;\n"
        '  *) echo "first read" >&2; echo "HTTP 502: Bad Gateway" >&2; exit 1 ;;\n'
        "esac\n"
    )

    def test_a_hygiene_read_that_fails_once_is_read_again(self):
        _, got, log = self.run_actions(
            self.sweep(**self.QUIET),
            hygiene=self.FLAKY_HYGIENE,
            RETRY_DELAY="0",
        )
        self.assertEqual(got[("hygiene", 1)], "applied")
        self.assertIn("pulls/1/reviews -f commit_id=h1", log)

    def test_a_hygiene_read_that_keeps_failing_says_what_it_printed(self):
        result, got, _ = self.run_actions(
            self.sweep(**self.QUIET),
            hygiene=self.FLAKY_HYGIENE,
            RETRY_DELAY="0",
        )
        self.assertEqual(got[("hygiene", 4)], "failed")
        receipts = [json.loads(line) for line in result.stdout.splitlines()]
        why = [r["why"] for r in receipts if (r["action"], r["pr"]) == ("hygiene", 4)]
        self.assertEqual(len(why), 1)
        self.assertIn("HTTP 502: Bad Gateway", why[0])
        self.assertNotIn("first read", why[0])

    def test_hygiene_hides_the_replaced_copies_after_the_new_review_is_up(self):
        old = '"hide":[{"id":"PRR_old","key":"indent","why":"stale"}]'
        hygiene = (
            'case "$1" in\n'
            f'  1) echo \'{{"pr":1,"head":"h1","items":[{{"key":"indent"}}],"body":"fix",{old}}}\' ;;\n'
            f'  2) echo \'{{"pr":2,"head":"h2","items":[],"body":"",{old}}}\' ;;\n'
            f'  3) echo \'{{"pr":3,"head":"h3","items":[],"body":"",{old}}}\' ;;\n'
            "  *) exit 1 ;;\n"
            "esac\n"
        )
        result, got, log = self.run_actions(
            self.sweep(**self.QUIET), hygiene=hygiene, FAKE_MOVED="3"
        )
        # PR 1 posts and then hides; PR 2 has nothing new and only hides; PR 3
        # moved after it was read and is left alone.
        self.assertEqual(got[("hygiene", 1)], "applied")
        self.assertEqual(got[("hygiene_hide", 1)], "applied")
        self.assertEqual(got[("hygiene_hide", 2)], "applied")
        self.assertNotIn(("hygiene_hide", 3), got)
        self.assertEqual(log.count("subjectId: $id"), 2)
        self.assertLess(log.index("pulls/1/reviews"), log.index("minimizeComment"))

    def test_hygiene_keeps_the_old_copy_when_the_new_review_is_not_posted(self):
        hygiene = (
            'case "$1" in\n'
            '  1) echo \'{"pr":1,"head":"h1","items":[{"key":"indent"}],"body":"fix",'
            '"hide":[{"id":"PRR_old","key":"indent","why":"stale"}]}\' ;;\n'
            "  *) exit 1 ;;\n"
            "esac\n"
        )
        result, got, log = self.run_actions(
            self.sweep(**self.QUIET), hygiene=hygiene, FAKE_MOVED="1"
        )
        self.assertEqual(got[("hygiene", 1)], "skipped")
        self.assertNotIn(("hygiene_hide", 1), got)
        self.assertNotIn("minimizeComment", log)

    def test_a_hygiene_comment_is_posted_as_a_comment_at_the_live_head(self):
        quiet = self.QUIET
        shot = (
            'echo \'{"pr":%s,"head":"h%s","items":[],"body":"",'
            '"comments":[{"key":"screenshot","text":"Add screenshots now."}]}\' ;;\n'
        )
        hygiene = 'case "$1" in\n  1) ' + shot % (1, 1) + "  3) " + shot % (3, 3)
        hygiene += "  *) exit 1 ;;\nesac\n"
        _, got, log = self.run_actions(
            self.sweep(**quiet), hygiene=hygiene, FAKE_MOVED="3"
        )
        self.assertEqual(got[("hygiene_screenshot", 1)], "applied")
        self.assertEqual(got[("hygiene_screenshot", 3)], "skipped")
        self.assertIn("pr comment 1 ", log)
        self.assertIn("Add screenshots now.", log)
        self.assertNotIn("pr comment 3 ", log)
        self.assertNotIn("pulls/1/reviews", log)

    def test_a_merged_pr_of_a_contributor_is_thanked_once(self):
        def merged(number, login, body=None, bot=False):
            return {
                "number": number,
                "author": {"login": login, "is_bot": bot},
                "comments": [{"author": {"login": "maint"}, "body": body}]
                if body
                else [],
            }

        quiet = self.QUIET
        listing = [
            merged(9, "newbie"),
            merged(10, "thanked", "Thanks @thanked, merged."),
            merged(13, "later", "Please thank @later when it lands."),
            merged(11, "maint"),
            merged(12, "app/dependabot", bot=True),
        ]
        _, got, log = self.run_actions(
            self.sweep(**quiet),
            hygiene=self.HYGIENE,
            FAKE_MERGED=json.dumps(listing),
        )
        thanks = {pr for (action, pr) in got if action == "thanks"}
        self.assertEqual(thanks, {9, 13})
        self.assertIn("Thank @newbie for contributing!", log)
        self.assertNotIn("pr comment 10 ", log)

    def test_resolved_reviews_are_hidden_and_a_stale_refine_comment_deleted(self):
        quiet = self.QUIET
        _, got, log = self.run_actions(
            self.sweep(
                **quiet,
                hide_resolved=[{"pr": 2, "id": "PRR_2", "by": "cubic-dev-ai"}],
                refine_stale=[{"pr": 2, "id": "IC_9"}],
            )
        )
        self.assertEqual(
            got, {("hide_resolved", 2): "applied", ("refine_stale", 2): "applied"}
        )
        self.assertIn("PRR_2", log)
        self.assertIn("classifier: RESOLVED", log)
        self.assertIn("deleteIssueComment", log)

    def reminders(self, *nodes, total=None):
        text = REFINE_TEXT
        return json.dumps(
            {
                "data": {
                    "repository": {
                        "pullRequest": {
                            "comments": {
                                "totalCount": total or len(nodes),
                                "nodes": [
                                    {
                                        "id": n,
                                        "createdAt": f"2026-11-0{day}T00:00:00Z",
                                        "author": {"login": by},
                                        "body": text if by == "viewer" else "hi",
                                    }
                                    for n, by, day in nodes
                                ],
                            }
                        }
                    }
                }
            }
        )

    def superseded(self, comments, **env):
        return self.run_actions(
            self.sweep(
                **self.QUIET,
                refine_stale=[{"pr": 2, "id": "IC_old", "why": "superseded"}],
            ),
            FAKE_COMMENTS=comments,
            **env,
        )

    def test_a_superseded_refine_comment_is_deleted_without_reading_threads(self):
        _, got, log = self.superseded(
            self.reminders(("IC_old", "viewer", 1), ("IC_new", "viewer", 2))
        )
        self.assertEqual(got, {("refine_stale", 2): "applied"})
        self.assertIn("deleteIssueComment", log)
        self.assertNotIn("isResolved", log)

    def test_a_superseded_refine_comment_that_became_the_newest_is_kept(self):
        _, got, log = self.superseded(self.reminders(("IC_old", "viewer", 1)))
        self.assertEqual(got, {("refine_stale", 2): "skipped"})
        self.assertNotIn("deleteIssueComment", log)

    def test_a_superseded_refine_comment_already_gone_is_not_a_failure(self):
        _, got, log = self.superseded(self.reminders(("IC_new", "viewer", 1)))
        self.assertEqual(got, {("refine_stale", 2): "already"})
        self.assertNotIn("deleteIssueComment", log)

    def test_another_authors_comment_never_counts_as_the_newer_reminder(self):
        _, got, log = self.superseded(
            self.reminders(("IC_old", "viewer", 1), ("IC_other", "someone", 1))
        )
        self.assertEqual(got, {("refine_stale", 2): "skipped"})
        self.assertNotIn("deleteIssueComment", log)

    def test_the_newest_reminder_is_chosen_by_time_not_by_list_position(self):
        # IC_old is listed last but is the older: it is deleted, not kept.
        _, got, log = self.superseded(
            self.reminders(("IC_new", "viewer", 2), ("IC_old", "viewer", 1))
        )
        self.assertEqual(got, {("refine_stale", 2): "applied"})
        self.assertIn("deleteIssueComment", log)

    def test_a_comment_past_the_last_hundred_is_not_reported_gone(self):
        _, got, log = self.superseded(
            self.reminders(("IC_new", "viewer", 1), total=101)
        )
        self.assertEqual(got, {("refine_stale", 2): "skipped"})
        self.assertNotIn("deleteIssueComment", log)

    def test_a_refine_entry_without_a_reason_is_checked_against_the_threads(self):
        _, got, log = self.run_actions(
            self.sweep(**self.QUIET, refine_stale=[{"pr": 2, "id": "IC_9"}])
        )
        self.assertEqual(got, {("refine_stale", 2): "applied"})
        self.assertIn("isResolved", log)

    def test_a_failed_superseded_delete_is_reported(self):
        _, got, _ = self.superseded(
            self.reminders(("IC_old", "viewer", 1), ("IC_new", "viewer", 2)),
            FAKE_REFUSED="1",
        )
        self.assertEqual(got, {("refine_stale", 2): "failed"})

    def test_a_write_that_timed_out_is_tried_again_before_it_is_reported(self):
        quiet = self.QUIET
        _, got, log = self.run_actions(
            self.sweep(**quiet, hide_resolved=[{"pr": 2, "id": "PRR_2"}]),
            FAKE_FLAKY="1",
            RETRY_DELAY="0",
        )
        self.assertEqual(got, {("hide_resolved", 2): "applied"})
        self.assertEqual(log.count("classifier: RESOLVED"), 2)

    def test_each_review_is_checked_again_after_a_previous_hide(self):
        def state(reopened):
            threads = [
                {
                    "isResolved": not (reopened and review == "PRR_3"),
                    "isOutdated": False,
                    "comments": {
                        "totalCount": 1,
                        "nodes": [{"pullRequestReview": {"id": review}}],
                    },
                }
                for review in ("PRR_2", "PRR_3")
            ]
            return json.dumps(
                {
                    "data": {
                        "repository": {
                            "pullRequest": {
                                "reviewThreads": {"totalCount": 2, "nodes": threads}
                            }
                        }
                    }
                }
            )

        result, _, log = self.run_actions(
            self.sweep(
                **self.QUIET,
                hide_resolved=[{"pr": 2, "id": "PRR_2"}, {"pr": 2, "id": "PRR_3"}],
            ),
            FAKE_THREADS=state(False),
            FAKE_THREADS_AFTER_WRITE=state(True),
        )
        receipts = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual([r["result"] for r in receipts], ["applied", "skipped"])
        self.assertEqual(log.count("classifier: RESOLVED"), 1)

    def test_an_entry_the_sweep_marks_delete_is_deleted_and_the_rest_hidden(self):
        def entry(pr, node, act):
            return {"pr": pr, "id": node, "by": "maint", "act": act}

        hide = [
            entry(1, "IC_mine", "delete"),
            entry(2, "IC_theirs", "hide"),
            entry(3, "R_mine", "hide"),
        ]
        _, got, log = self.run_actions(self.sweep(**(self.QUIET | {"hide": hide})))
        self.assertEqual(set(got.values()), {"applied"})
        self.assertEqual(log.count("deleteIssueComment"), 1)
        self.assertRegex(
            log, r"id=IC_mine -f query=\s+mutation\(\$id: ID!\) \{ deleteIssueComment"
        )
        self.assertEqual(log.count("classifier: OUTDATED"), 2)

    def test_a_node_gone_after_a_timed_out_attempt_counts_as_done(self):
        _, got, _ = self.run_actions(
            self.sweep(**self.QUIET, refine_stale=[{"pr": 2, "id": "IC_9"}]),
            FAKE_FLAKY="1",
            FAKE_GONE="1",
            RETRY_DELAY="0",
        )
        self.assertEqual(got, {("refine_stale", 2): "applied"})

    def test_a_refused_write_is_not_tried_again(self):
        _, got, log = self.run_actions(
            self.sweep(**self.QUIET, hide_resolved=[{"pr": 2, "id": "PRR_2"}]),
            FAKE_REFUSED="1",
            RETRY_DELAY="0",
        )
        self.assertEqual(got, {("hide_resolved", 2): "failed"})
        self.assertEqual(log.count("classifier: RESOLVED"), 1)

    def test_changed_or_incomplete_threads_prevent_mutations(self):
        quiet = self.QUIET
        thread = {
            "isResolved": False,
            "isOutdated": False,
            "comments": {
                "totalCount": 1,
                "nodes": [{"pullRequestReview": {"id": "PRR_2"}}],
            },
        }
        for total in (1, 2):
            state = {
                "data": {
                    "repository": {
                        "pullRequest": {
                            "reviewThreads": {"totalCount": total, "nodes": [thread]}
                        }
                    }
                }
            }
            _, got, log = self.run_actions(
                self.sweep(
                    **quiet,
                    hide_resolved=[{"pr": 2, "id": "PRR_2"}],
                    refine_stale=[{"pr": 2, "id": "IC_9"}],
                ),
                FAKE_THREADS=json.dumps(state),
            )
            self.assertEqual(
                got, {("hide_resolved", 2): "skipped", ("refine_stale", 2): "skipped"}
            )
            self.assertNotIn("classifier: RESOLVED", log)
            self.assertNotIn("deleteIssueComment", log)

    def test_hygiene_is_off_without_the_flag(self):
        quiet = self.QUIET
        _, got, log = self.run_actions(self.sweep(**quiet))
        self.assertEqual((got, "reviews" in log), ({}, False))

    def test_an_approval_needs_each_guard_to_hold(self):
        for field, value in (
            ("touches_workflows", True),
            ("files_truncated", True),
            ("first_time", False),
        ):
            _, got, log = self.run_actions(
                self.sweep(**self.approval(**{field: value}))
            )
            self.assertEqual(got[("approve", 1)], "confirm", field)
            self.assertNotIn("/approve", log, field)

    def test_a_workflow_on_a_base_token_trigger_confirms_every_approval(self):
        for trigger in ("pull_request_target", "workflow_run"):
            _, got, log = self.run_actions(
                self.sweep(**self.approval()), workflows={"w.yml": f"on: {trigger}\n"}
            )
            self.assertEqual(got[("approve", 1)], "confirm", trigger)
            self.assertNotIn("/approve", log, trigger)

    def test_the_reviewed_description_check_does_not_confirm_every_approval(self):
        # pr-description.yml runs on pull_request_target on purpose: the base
        # branch's copy, a read-only token, the pull request only as data.
        reviewed = {"pr-description.yml": "on:\n  pull_request_target:\n"}
        _, got, log = self.run_actions(
            self.sweep(**self.approval()), workflows=reviewed
        )
        self.assertEqual(got[("approve", 1)], "applied")
        # Any other workflow on that trigger still does, alongside it.
        _, got, log = self.run_actions(
            self.sweep(**self.approval()),
            workflows={**reviewed, "other.yml": "on: pull_request_target\n"},
        )
        self.assertEqual(got[("approve", 1)], "confirm")
        self.assertNotIn("/approve", log)
        # The review covered one trigger; the same name on another is no exception.
        _, got, _ = self.run_actions(
            self.sweep(**self.approval()),
            workflows={"pr-description.yml": "on: workflow_run\n"},
        )
        self.assertEqual(got[("approve", 1)], "confirm")

    def test_workflows_that_cannot_be_inspected_confirm_the_approval(self):
        _, got, _ = self.run_actions(self.sweep(**self.approval()), workflows={})
        self.assertEqual(got[("approve", 1)], "confirm")
        _, got, log = self.run_actions(
            self.sweep(**self.approval()),
            workflows={"w.yml": "on: push\n"},
            repo="other/repo",
        )
        self.assertEqual(got[("approve", 1)], "confirm")
        self.assertNotIn("/approve", log)

    @unittest.skipIf(os.geteuid() == 0, "root reads an unreadable file")
    def test_a_workflow_directory_grep_cannot_read_confirms_the_approval(self):
        # An unreadable file makes grep exit 2, which is no answer either way.
        with tempfile.TemporaryDirectory() as wf:
            unreadable = Path(wf) / "w.yml"
            unreadable.write_text("on: pull_request\n")
            unreadable.chmod(0)
            try:
                _, got, log = self.run_actions(
                    self.sweep(**self.approval()), WORKFLOWS_DIR=wf
                )
            finally:
                unreadable.chmod(0o644)
        self.assertEqual(got[("approve", 1)], "confirm")
        self.assertNotIn("/approve", log)

    def test_a_hide_with_no_author_evidence_is_left_to_confirm(self):
        _, got, log = self.run_actions(self.sweep(hide=[{"pr": 4, "id": "IC_4"}]))
        self.assertEqual(got[("hide", 4)], "confirm")
        self.assertNotIn("minimizeComment", log)

    def test_clean_workflows_leave_the_approval_to_the_sweep(self):
        _, got, _ = self.run_actions(
            self.sweep(**self.approval()), workflows={"w.yml": "on: pull_request\n"}
        )
        self.assertEqual(got[("approve", 1)], "applied")

    def test_a_sweep_of_the_wrong_shape_writes_nothing_and_exits_2(self):
        bad = (
            self.approval(first_time="false"),
            {"approve": [{"pr": 1, "run": 11, "first_time": True}]},
            self.approval(head="h1"),
            self.approval(head="A" * 40),
            self.approval(head=None),
            {"rebase": None},
            {"rebase": [{"pr": 3}]},
            {"rebase": [{"pr": 3, "reason": "confict"}]},
            {"hide": [{"pr": 3}]},
            {"maintainers_known": None},
        )
        for fields in bad:
            result, got, log = self.run_actions(self.sweep(**fields))
            self.assertEqual((result.returncode, got), (2, {}), fields)
            self.assertEqual(log, "", fields)

    def test_applies_what_a_sweep_may_and_leaves_the_rest_to_confirm(self):
        result, got, log = self.run_actions(self.sweep())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            got,
            {
                ("approve", 1): "applied",
                ("approve", 2): "confirm",
                ("rebase", 3): "applied",
                ("hide", 3): "applied",
                ("hide", 4): "applied",
            },
        )
        self.assertIn("actions/runs/11/approve", log)
        self.assertNotIn("actions/runs/12/approve", log)

    def test_a_moved_head_posts_nothing_and_keeps_the_old_request_visible(self):
        result, got, log = self.run_actions(self.sweep(), FAKE_VIEW="CONFLICTING h9")
        self.assertEqual(got[("rebase", 3)], "skipped")
        self.assertEqual(got[("hide", 3)], "skipped")
        self.assertEqual(got[("hide", 4)], "applied")
        self.assertNotIn("pulls/3/reviews", log)
        result, got, _ = self.run_actions(self.sweep(), FAKE_VIEW="MERGEABLE h3")
        self.assertEqual(got[("rebase", 3)], "skipped")

    def test_a_run_approved_meanwhile_is_not_a_failure(self):
        result, got, _ = self.run_actions(self.sweep(), FAKE_NOT_WAITING="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(got[("approve", 1)], "already")

    def test_unknown_maintainers_require_confirmation_before_hiding(self):
        result, got, log = self.run_actions(self.sweep(maintainers_known=False))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(got[("hide", 3)], "confirm")
        self.assertEqual(got[("hide", 4)], "confirm")
        self.assertNotIn("minimizeComment", log)

    def test_a_run_no_longer_waiting_needs_a_verified_running_status(self):
        for status in ("queued", "completed", "unread"):
            with self.subTest(status=status):
                result, got, log = self.run_actions(
                    self.sweep(), FAKE_NOT_WAITING="1", FAKE_RUN_STATUS=status
                )
                self.assertIn("run view 11", log)
                self.assertEqual(
                    got[("approve", 1)], "already" if status == "queued" else "failed"
                )
                self.assertEqual(result.returncode, 0 if status == "queued" else 1)


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class TriageRunTests(unittest.TestCase):
    """triage-run.sh: both sweeps at once, and one digest of what changed."""

    ISSUES = (
        'if [ -n "${FAKE_ISSUES_ONCE:-}" ] && [ ! -f "$FAKE_ISSUES_ONCE" ]; then\n'
        '    : > "$FAKE_ISSUES_ONCE"; exit 1\n'
        "fi\n"
        '[ "${FAKE_ISSUES:-}" != fail ] || exit 1\n'
        "printf '%s\\n' \"$FAKE_ISSUE_JSON\"\n"
    )
    # The first call fails when FAKE_ONCE names a flag file, as a 504 does.
    SWEEP = (
        'if [ -n "${FAKE_ONCE:-}" ] && [ ! -f "$FAKE_ONCE" ]; then\n'
        '    : > "$FAKE_ONCE"; exit 1\n'
        "fi\n"
        '[ "${FAKE_SWEEP:-}" != fail ] || exit 1\n'
        "printf '%s\\n' \"$FAKE_SWEEP_JSON\"\n"
    )

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        (self.repo / "issues.sh").write_text(self.ISSUES)
        (self.repo / "sweep.sh").write_text(self.SWEEP)

    def sweep(self):
        return {
            "viewer": "maint",
            "prs": [{"number": 1}, {"number": 2, "files_truncated": True}],
            "status": [ReviewQueueTests.status_entry(1, head="h2", human=1)],
            "moved": [
                {"pr": 1, "changed": {"grade": ["high", "low"], "checks": [[], []]}},
                {"pr": 2, "new": True},
            ],
            "gone": [],
            "unknown": [],
            "approve": [],
            "rebase": [{"pr": 2, "author": "a", "reason": "conflicts"}],
            "hide_ask": [{"pr": 1, "body": "long text"}],
            "outdated": [],
            "collide": [],
        }

    def run_it(self, waiting=(), sweep=(), **env):
        issues = {
            "unanswered": [],
            "waiting": [dict(w) for w in waiting],
            "linked": [],
            "claimed": [],
            "lint": [],
            "truncated": [],
        }
        return run_fake(
            TRIAGE_RUN,
            [self.repo / "scratch"],
            FAKE_GH_FAILS,
            {"TRIAGE_ISSUE_SWEEP": self.ISSUES, "ODDS_SWEEP": self.SWEEP},
            cwd=self.repo,
            env={
                "FAKE_ISSUE_JSON": json.dumps(issues),
                "FAKE_SWEEP_JSON": json.dumps(self.sweep() | dict(sweep)),
                "RETRY_DELAY": "0",
            }
            | env,
        )

    def test_the_digest_names_actions_picks_and_what_moved(self):
        result = self.run_it()
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = json.loads(result.stdout)
        self.assertEqual(digest["open_prs"], 2)
        self.assertEqual(digest["truncated_prs"], [2])
        # Empty lists are left out, and no comment body is repeated.
        self.assertEqual(digest["actions"], {"rebase": [2], "hide_ask": [1]})
        self.assertNotIn("long text", result.stdout)
        self.assertEqual(
            digest["moved"],
            [
                {"pr": 1, "grade": ["high", "low"], "also": ["checks"]},
                {"pr": 2, "new": True},
            ],
        )
        self.assertEqual([p["pr"] for p in digest["picks"]], [1])
        self.assertTrue(digest["picks"][0]["needs_agent"])
        self.assertIsNone(digest["issue_changes"])
        self.assertTrue(Path(digest["sweep"]).is_file())
        picks = self.repo / "scratch" / "picks.jsonl"
        self.assertEqual(json.loads(picks.read_text())["pr"], 1)

    def test_issue_changes_are_read_against_the_previous_run(self):
        old = [{"issue": 1, "idle_days": 1}, {"issue": 2, "overdue": False}]
        self.assertEqual(self.run_it(old).returncode, 0)
        new = [{"issue": 1, "idle_days": 9}, {"issue": 2, "overdue": True}]
        digest = json.loads(self.run_it(new + [{"issue": 3}]).stdout)
        # A day passing is not a change.
        self.assertEqual(
            digest["issue_changes"],
            {"waiting": {"added": [3], "removed": [], "changed": [2]}},
        )

    def test_a_title_edit_is_named_against_the_saved_sweep(self):
        for title, want in (("old", []), ("new", [1])):
            prs = {"prs": [{"number": 1, "title": title}]}
            digest = json.loads(self.run_it(sweep=prs).stdout)
            self.assertEqual(digest["retitled"], want, title)

    def test_either_half_that_fails_once_is_run_again(self):
        for name in ("FAKE_ONCE", "FAKE_ISSUES_ONCE"):
            flag = self.repo / name
            self.assertEqual(self.run_it(**{name: str(flag)}).returncode, 0, name)
            self.assertTrue(flag.exists(), name)

    def test_a_failed_half_prints_no_digest_and_keeps_the_baseline(self):
        self.assertEqual(self.run_it([{"issue": 1}]).returncode, 0)
        for env in ({"FAKE_SWEEP": "fail"}, {"FAKE_ISSUES": "fail"}):
            result = self.run_it([{"issue": 5}], **env)
            self.assertEqual((result.returncode, result.stdout), (1, ""), env)
        digest = json.loads(self.run_it([{"issue": 1}]).stdout)
        self.assertEqual(digest["issue_changes"], {})

    def test_a_failed_run_keeps_the_pull_request_baseline_too(self):
        # Otherwise the next run compares against a sweep nobody was shown.
        saved = self.repo / ".git/codetrial-triage/pr-sweep-sysprog21-codetrial.json"
        self.assertEqual(self.run_it().returncode, 0)
        before = saved.read_text()
        newer = {"prs": [{"number": 9}]}
        self.assertEqual(self.run_it(sweep=newer, FAKE_ISSUES="fail").returncode, 1)
        self.assertEqual(saved.read_text(), before)

    def test_a_failed_first_run_leaves_no_pull_request_baseline(self):
        saved = self.repo / ".git/codetrial-triage/pr-sweep-sysprog21-codetrial.json"
        self.assertEqual(self.run_it(FAKE_ISSUES="fail").returncode, 1)
        self.assertFalse(saved.exists())

    def test_an_overlap_is_named_by_both_its_pull_requests(self):
        overlap = {"overlap": [{"a": 1, "b": 2, "issues": [3]}]}
        digest = json.loads(self.run_it(sweep=overlap).stdout)
        self.assertEqual(digest["actions"]["overlap"], [1, 2])

    @unittest.skipUnless(Path("/dev/full").exists(), "no /dev/full here")
    def test_a_digest_that_cannot_be_written_keeps_both_baselines(self):
        state = self.repo / ".git" / "codetrial-triage"
        self.assertEqual(self.run_it([{"issue": 1}]).returncode, 0)
        before = {p.name: p.read_text() for p in state.glob("*-sweep-*.json")}
        self.assertEqual(len(before), 2)
        with open("/dev/full", "w") as full:
            result = subprocess.run(
                ["sh", str(TRIAGE_RUN), str(self.repo / "scratch")],
                cwd=self.repo,
                stdout=full,
                stderr=subprocess.PIPE,
                env=os.environ
                | {
                    "TRIAGE_ISSUE_SWEEP": str(self.repo / "issues.sh"),
                    "ODDS_SWEEP": str(self.repo / "sweep.sh"),
                    "FAKE_ISSUE_JSON": json.dumps(
                        {"waiting": [{"issue": 2}], "unanswered": []}
                    ),
                    "FAKE_SWEEP_JSON": json.dumps(self.sweep() | {"prs": []}),
                },
            )
        self.assertNotEqual(result.returncode, 0)
        after = {p.name: p.read_text() for p in state.glob("*-sweep-*.json")}
        self.assertEqual(after, before)

    def test_the_digest_says_when_the_issue_baseline_was_taken(self):
        self.assertIsNone(json.loads(self.run_it().stdout)["issues_since"])
        since = json.loads(self.run_it().stdout)["issues_since"]
        self.assertRegex(since, r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class PostSimilarTests(unittest.TestCase):
    """post-similar.sh: both threads read first, heads checked, pairs once."""

    FAKE = FAKE_GH_SIMILAR

    def run_similar(
        self,
        views,
        similar,
        preposted="",
        shell="sh",
        after=None,
        claimed=None,
        live=None,
    ):
        draft = {
            "pr": 7,
            "sha": "h7",
            "comments": [],
            "resolve": [],
            "similar": similar,
        }
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "bin").mkdir()
            support.write_executable(scratch / "bin" / "gh", self.FAKE)
            for number, view in views.items():
                view = {"body": "", "comments": []} | view
                (scratch / f"{number}.json").write_text(json.dumps(view))
            (scratch / "draft.json").write_text(json.dumps(draft))
            (scratch / "similar-posted").write_text(preposted)
            if claimed:
                (scratch / f"similar-posted.claim-{claimed}").mkdir()
            # A push to PR b that lands once a comment on PR a has posted.
            for (a, b), view in (after or {}).items():
                (scratch / f"after-{a}-{b}").write_text(json.dumps(view))
            # A head that moved after its view was read, though the view says h.
            for number, head in (live or {}).items():
                (scratch / f"{number}.live").write_text(head + "\n")
            result = subprocess.run(
                [shell, str(POST_SIMILAR), "7", str(scratch / "draft.json")],
                capture_output=True,
                text=True,
                env=os.environ
                | {
                    "PATH": f"{scratch / 'bin'}:{os.environ['PATH']}",
                    "FAKE_DIR": str(scratch),
                    "SCRATCH": str(scratch),
                },
            )
            posted = scratch / "posted"
            posted = posted.read_text().split() if posted.exists() else []
            pairs = (scratch / "similar-posted").read_text()
            # Claims the run left behind, which only a posted pair keeps.
            self.claims = [c.name for c in scratch.glob("similar-posted.claim-*")]
            calls = scratch / "calls"
            self.calls = calls.read_text().splitlines() if calls.exists() else []
        receipts = [json.loads(line)["result"] for line in result.stdout.splitlines()]
        return result.returncode, receipts, posted, pairs

    def entry(self, **fields):
        return {
            "kind": "pr",
            "number": 8,
            "notice": "Overlaps #8.",
            "other_notice": "Overlaps #7.",
            "other_sha": "h8",
        } | fields

    def test_each_thread_is_decided_on_its_own_and_the_pair_recorded(self):
        views = {
            7: {"headRefOid": "h7", "comments": [{"body": "see #8"}]},
            8: {"headRefOid": "h8"},
        }
        code, receipts, posted, pairs = self.run_similar(views, [self.entry()])
        # #7 already links #8, so only the mirror goes to #8.
        self.assertEqual((code, receipts, posted), (0, ["applied"], ["8"]))
        self.assertEqual(pairs, "7 8\n")

    def test_a_linked_pair_and_a_pair_already_posted_post_nothing(self):
        views = {
            7: {"headRefOid": "h7", "body": "#8"},
            8: {"headRefOid": "h8", "comments": [{"body": "x #7."}]},
        }
        code, receipts, posted, _ = self.run_similar(views, [self.entry()])
        self.assertEqual((code, receipts, posted), (0, ["linked"], []))
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, _ = self.run_similar(
            views, [self.entry()], preposted="7 8\n"
        )
        self.assertEqual((code, receipts, posted), (0, ["pair"], []))

    def test_a_number_inside_a_longer_one_is_not_a_link(self):
        views = {7: {"headRefOid": "h7", "body": "closes #80"}, 8: {"headRefOid": "h8"}}
        _, receipts, posted, _ = self.run_similar(views, [self.entry()])
        self.assertEqual((receipts, posted), (["applied"], ["7", "8"]))

    def test_a_moved_head_on_either_side_posts_nothing_and_exits_1(self):
        for moved in (7, 8):
            views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
            views[moved] = {"headRefOid": "new"}
            code, receipts, posted, pairs = self.run_similar(views, [self.entry()])
            self.assertEqual((code, receipts, posted, pairs), (1, ["moved"], [], ""))
            # A pair that leaves without a post gives its claim back.
            self.assertEqual(self.claims, [], moved)

    def test_an_issue_notice_goes_to_this_pr_only(self):
        views = {7: {"headRefOid": "h7"}}
        issue = {"kind": "issue", "number": 5, "notice": "Delivers #5."}
        code, receipts, posted, _ = self.run_similar(views, [issue])
        self.assertEqual((code, receipts, posted), (0, ["applied"], ["7"]))

    def test_missing_required_mirror_notice_keeps_the_pair_pending(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        for notice in (None, "", "   "):
            with self.subTest(notice=notice):
                code, receipts, posted, pairs = self.run_similar(
                    views, [self.entry(other_notice=notice)]
                )
                self.assertEqual((code, receipts, pairs), (1, ["failed"], ""))
                self.assertNotIn("8", posted)
                # A pair that leaves without a post gives its claim back.
                self.assertEqual(self.claims, [])

    def test_missing_mirror_text_is_allowed_when_other_thread_already_links(self):
        views = {
            7: {"headRefOid": "h7"},
            8: {"headRefOid": "h8", "body": "see #7"},
        }
        code, receipts, posted, pairs = self.run_similar(
            views, [self.entry(other_notice=None)]
        )
        self.assertEqual(
            (code, receipts, posted, pairs), (0, ["applied"], ["7"], "7 8\n")
        )

    @unittest.skipUnless(shutil.which("dash"), "dash is not installed")
    def test_the_pair_key_is_the_same_whichever_side_the_draft_is_for(self):
        # The ledger holds the pair as "3 9"; a draft for PR 9 must find it.
        views = {7: {"headRefOid": "h7"}, 3: {"headRefOid": "h3"}}
        entry = self.entry(number=3, notice="Overlaps #3.", other_sha="h3")
        code, receipts, posted, _ = self.run_similar(views, [entry], preposted="3 7\n")
        self.assertEqual((code, receipts, posted), (0, ["pair"], []))

    def test_a_draft_whose_notices_do_not_name_the_other_thread_is_refused(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        for fields in ({"notice": "no number"}, {"other_notice": "see #9"}):
            code, receipts, posted, pairs = self.run_similar(
                views, [self.entry(**fields)]
            )
            self.assertEqual((code, receipts, posted, pairs), (2, [], [], ""), fields)

    def test_a_mirror_owed_but_not_drafted_fails_before_the_first_post(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, pairs = self.run_similar(
            views, [self.entry(other_notice=None)]
        )
        self.assertEqual((code, receipts, posted, pairs), (1, ["failed"], [], ""))
        self.assertEqual(self.claims, [])

    def test_a_pair_another_finish_holds_is_not_posted_twice(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, _ = self.run_similar(
            views, [self.entry()], claimed="7-8"
        )
        # Held is not posted, so the finish stays pending instead of recording.
        self.assertEqual((code, receipts, posted), (1, ["held"], []))
        # The pair is owned before either thread is read: a read taken earlier
        # would be stale once its owner gave the claim back after a failed post.
        self.assertEqual(self.calls, [])

    def test_a_push_during_the_first_post_stops_the_mirror_and_frees_the_pair(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        moved = {"body": "", "comments": [], "headRefOid": "new"}
        for pushed in ((7, 8), (7, 7)):
            code, receipts, posted, pairs = self.run_similar(
                views, [self.entry()], after={pushed: moved}
            )
            self.assertEqual(
                (code, receipts, posted, pairs), (1, ["moved"], ["7"], ""), pushed
            )
            # Only a pair that posted stays claimed, so a rerun can try again.
            self.assertEqual(self.claims, [], pushed)

    def test_the_other_head_is_checked_before_the_first_notice_too(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, pairs = self.run_similar(
            views, [self.entry()], live={8: "new"}
        )
        self.assertEqual((code, receipts, posted, pairs), (1, ["moved"], [], ""))
        # Also when the other thread already links this PR and only this side
        # would be posted.
        views[8]["body"] = "see #7"
        code, receipts, posted, _ = self.run_similar(
            views, [self.entry(other_notice=None)], live={8: "new"}
        )
        self.assertEqual((code, receipts, posted), (1, ["moved"], []))

    def test_a_thread_read_without_its_comments_is_failed_not_unlinked(self):
        views = {7: {"headRefOid": "h7", "comments": None}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, _ = self.run_similar(views, [self.entry()])
        self.assertEqual((code, receipts, posted), (1, ["failed"], []))
        self.assertEqual(self.claims, [])

    def test_multiline_notices_preserve_json_escapes_under_dash(self):
        views = {7: {"headRefOid": "h7"}, 8: {"headRefOid": "h8"}}
        code, receipts, posted, pairs = self.run_similar(
            views,
            [
                self.entry(
                    notice="first #8\nsecond", other_notice="path \\notes #7\nmore"
                )
            ],
            shell="dash",
        )
        self.assertEqual(
            (code, receipts, posted, pairs), (0, ["applied"], ["7", "8"], "7 8\n")
        )


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class CiCachedTests(unittest.TestCase):
    """ci-cached.sh reads the job logs once per head, and never a live check."""

    SETTLED = {"pr": 7, "pending": [], "held": [], "failing": []}
    # A PR with a failed check, the only kind whose diagnosis is cached.
    RED = '[{"name":"lint","state":"FAILURE","bucket":"fail","link":"run/1"}]'

    def run_cached(
        self,
        heads,
        diagnosis=None,
        repos=("a/b", "a/b"),
        checks=None,
        reported=None,
        age=False,
        ci_fails=False,
    ):
        """Run ci-cached.sh once per head; return (outputs, runs, results)."""
        diagnosis = diagnosis or self.SETTLED
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "bin").mkdir()
            support.write_executable(scratch / "bin" / "gh", FAKE_GH_CACHED)
            # The stand-in for ci-failure.sh counts its runs.
            support.write_executable(scratch / "ci.sh", FAKE_CI_COUNT)
            env = os.environ | {
                "PATH": f"{scratch / 'bin'}:{os.environ['PATH']}",
                "FAKE_DIR": str(scratch),
                "CI_FAILURE_CACHE": str(scratch / "cache"),
                "CI_FAILURE_SCRIPT": str(scratch / "ci.sh"),
                "FAKE_CI_FAILS": "1" if ci_fails else "",
            }
            results = []
            for head, repo, listed in zip(heads, repos, checks or (self.RED,) * 9):
                (scratch / "head").write_text(head + "\n")
                (scratch / "checks").write_text(listed)
                out = diagnosis | {"head": reported or head}
                (scratch / "out").write_text(json.dumps(out))
                results.append(
                    subprocess.run(
                        ["sh", str(CI_CACHED), "7", repo],
                        capture_output=True,
                        text=True,
                        env=env,
                    )
                )
                # An hour is past the 15 minutes an entry is served for.
                for entry in (scratch / "cache").glob("*.json") if age else ():
                    hour_ago = time.time() - 3600
                    os.utime(entry, (hour_ago, hour_ago))
            runs = scratch / "runs"
            count = len(runs.read_text().split()) if runs.exists() else 0
            # No temp file is left behind, and every stored entry is whole.
            cache = scratch / "cache"
            left = [f.name for f in cache.glob("ci.*")] if cache.exists() else []
            stored = list(cache.glob("*.json")) if cache.exists() else []
            for entry in stored:
                json.loads(entry.read_text())
            self.assertEqual(left, [])
        return results, count, len(stored)

    def heads(self, results):
        return [json.loads(r.stdout)["head"] for r in results]

    def test_a_settled_diagnosis_is_served_again_only_for_the_same_head(self):
        results, runs, _ = self.run_cached(["a", "a"])
        self.assertEqual((self.heads(results), runs), (["a", "a"], 1))
        results, runs, _ = self.run_cached(["a", "b"])
        self.assertEqual((self.heads(results), runs), (["a", "b"], 2))

    def test_a_rerun_of_a_job_on_the_same_head_is_not_served_the_old_diagnosis(self):
        red = '[{"name":"lint","state":"FAILURE","bucket":"fail","link":"run/1"}]'
        green = '[{"name":"lint","state":"SUCCESS","bucket":"pass","link":"run/2"}]'
        _, runs, _ = self.run_cached(["a", "a"], checks=(red, green))
        self.assertEqual(runs, 2)

    def test_a_changed_failed_list_on_the_same_head_is_a_new_entry(self):
        one = '[{"name":"lint","state":"FAILURE","bucket":"fail","link":"run/1"}]'
        two = '[{"name":"lint","state":"FAILURE","bucket":"fail","link":"run/2"}]'
        _, runs, stored = self.run_cached(["a", "a"], checks=(one, two))
        self.assertEqual((runs, stored), (2, 2))

    def test_a_list_with_no_failed_check_or_none_readable_bypasses_the_cache(self):
        green = '[{"name":"lint","state":"SUCCESS","bucket":"pass","link":"run/1"}]'
        for listed in ("[]", green, "oops"):
            _, runs, stored = self.run_cached(["a", "a"], checks=(listed, listed))
            self.assertEqual((runs, stored), (2, 0), listed)

    def test_repositories_that_differ_by_one_character_do_not_share_entries(self):
        _, runs, _ = self.run_cached(["a", "a"], repos=("a-b/c", "a/b-c"))
        self.assertEqual(runs, 2)

    def test_a_diagnosis_with_a_running_or_held_check_is_never_stored(self):
        for field in ("pending", "held"):
            live = self.SETTLED | {field: ["gates (rust)"]}
            _, runs, stored = self.run_cached(["a", "a"], live)
            self.assertEqual((runs, stored), (2, 0), field)

    def test_a_diagnosis_of_another_head_is_served_but_never_stored(self):
        results, runs, stored = self.run_cached(["a", "a"], reported="b")
        self.assertEqual((self.heads(results), runs, stored), (["b", "b"], 2, 0))

    def test_an_entry_older_than_the_ttl_is_read_again(self):
        _, runs, _ = self.run_cached(["a", "a"], age=True)
        self.assertEqual(runs, 2)

    def test_a_head_that_is_not_a_commit_id_never_reaches_a_file_name(self):
        results, runs, stored = self.run_cached(["../x"], repos=("a/b",))
        self.assertEqual((results[0].returncode, runs, stored), (1, 0, 0))

    def test_a_failed_diagnosis_is_a_failure_not_an_empty_one(self):
        results, _, stored = self.run_cached(["a"], repos=("a/b",), ci_fails=True)
        self.assertNotEqual(results[0].returncode, 0)
        self.assertEqual((results[0].stdout, stored), ("", 0))


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class ExperienceCloseTests(unittest.TestCase):
    """experience-close.sh fills the fixed fields and refuses an unstated outcome."""

    HEAD = "a" * 40

    def close(self, fields, head=None, same_path=False):
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            output = scratch / "out"
            output.mkdir()
            source = (
                output / "experience.json" if same_path else scratch / "fields.json"
            )
            source.write_text(json.dumps(fields))
            # A record command that echoes the report it was handed.
            (scratch / "memory.py").write_text(
                "import sys\nprint(open(sys.argv[sys.argv.index('--report') + 1]).read())\n"
                "print([a[8:] for a in sys.argv if a.startswith('--skill=')][0], file=sys.stderr)\n"
            )
            result = subprocess.run(
                [
                    "sh",
                    str(EXPERIENCE_CLOSE),
                    str(source),
                    head or self.HEAD,
                ],
                capture_output=True,
                text=True,
                env=os.environ
                | {
                    "SCRATCH": str(output),
                    "EXPERIENCE_MEMORY": str(scratch / "memory.py"),
                },
            )
        return result

    def test_fills_the_fixed_fields_and_keeps_the_invocations_own(self):
        fields = {
            "outcome": "complete",
            "skills_used": ["codetrial-triage"],
            "coverage": "Swept 17 PRs.",
            "questions": [{"q": "x"}],
        }
        result = self.close(fields)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["head"], self.HEAD)
        self.assertEqual(report["schema_version"], 1)
        self.assertEqual(report["findings"], [])
        self.assertEqual(report["questions"], [{"q": "x"}])
        self.assertIn("codetrial-triage", result.stderr)

    def test_a_report_that_does_not_state_its_outcome_is_refused(self):
        base = {"outcome": "complete", "skills_used": ["s"], "coverage": "c"}
        for drop in ("outcome", "skills_used", "coverage"):
            result = self.close({k: v for k, v in base.items() if k != drop})
            self.assertEqual(result.returncode, 2, drop)
        self.assertEqual(self.close(base, head="abc123").returncode, 2)
        self.assertEqual(self.close(base | {"coverage": "  \n"}).returncode, 2)
        self.assertEqual(self.close(base, head="z" * 40).returncode, 2)
        self.assertEqual(self.close(base | {"outcome": "done"}).returncode, 2)

    def test_fixed_fields_cannot_override_the_examined_head_or_schema(self):
        result = self.close(
            {
                "outcome": "complete",
                "skills_used": ["codetrial-review"],
                "coverage": "local diff",
                "head": "b" * 40,
                "schema_version": 99,
            }
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["head"], self.HEAD)
        self.assertEqual(report["schema_version"], 1)

    def test_an_existing_report_can_be_used_as_the_fields_file(self):
        result = self.close(
            {"outcome": "complete", "skills_used": ["s"], "coverage": "kept"},
            same_path=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["coverage"], "kept")
        self.assertEqual(report["head"], self.HEAD)


@unittest.skipUnless(shutil.which("jq"), "jq is not installed")
class FeedbackBundleTests(unittest.TestCase):
    """feedback-bundle.sh refetches a cut thread and never reads a failure as empty."""

    FAKE = FAKE_GH_FEEDBACK

    def run_bundle(self, env=(), bulk=0):
        def node(author, body):
            return {"id": body, "author": {"login": author}, "body": body, "url": "u"}

        page = {
            "data": {
                "repository": {
                    "pullRequest": {
                        "reviewThreads": {
                            "nodes": [
                                {
                                    "id": "T1",
                                    "isResolved": False,
                                    "isOutdated": False,
                                    "path": "a.js",
                                    "line": 3,
                                    "originalLine": 3,
                                    "comments": {
                                        "pageInfo": {"hasNextPage": True},
                                        "nodes": [node("m", "first")],
                                    },
                                },
                                {
                                    "id": "T2",
                                    "isResolved": True,
                                    "isOutdated": True,
                                    "path": "b.js",
                                    "line": None,
                                    "originalLine": 9,
                                    "comments": {
                                        "pageInfo": {"hasNextPage": False},
                                        "nodes": [node("m", "done")],
                                    },
                                },
                            ]
                        }
                    }
                }
            }
        }
        rest = {
            "data": {
                "node": {
                    "comments": {
                        "nodes": [
                            node("m", "first"),
                            node("a", "reply" + "x" * bulk),
                            node("m", "last"),
                        ]
                    }
                }
            }
        }
        pr = {"number": 7, "url": "u", "headRefOid": "h", "comments": [], "reviews": []}
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / "bin").mkdir()
            support.write_executable(scratch / "bin" / "gh", self.FAKE)
            for name, value in (("pr", pr), ("threads", page), ("thread", rest)):
                (scratch / f"{name}.json").write_text(json.dumps(value))
            return subprocess.run(
                ["sh", str(FEEDBACK_BUNDLE), "7"],
                capture_output=True,
                text=True,
                env=os.environ
                | {
                    "PATH": f"{scratch / 'bin'}:{os.environ['PATH']}",
                    "FAKE_DIR": str(scratch),
                }
                | dict(env),
            )

    def test_a_cut_thread_is_refetched_whole_and_open_requests_are_listed(self):
        result = self.run_bundle()
        self.assertEqual(result.returncode, 0, result.stderr)
        out = json.loads(result.stdout)
        first = out["threads"][0]
        self.assertEqual(
            [c["body"] for c in first["comments"]], ["first", "reply", "last"]
        )
        self.assertTrue(out["complete"])
        self.assertEqual([t["id"] for t in out["open"]], ["T1"])

    def test_a_refetched_thread_past_the_argument_limit_still_makes_a_bundle(self):
        # Two megabytes is past what one argument can carry on every platform
        # this runs on, which a thread of many long replies can reach.
        result = self.run_bundle(bulk=2_000_000)
        self.assertEqual(result.returncode, 0, result.stderr[-200:])
        out = json.loads(result.stdout)
        self.assertEqual(len(out["threads"][0]["comments"][1]["body"]), 2_000_005)
        self.assertTrue(out["complete"])

    def test_a_thread_that_cannot_be_refetched_marks_the_bundle_incomplete(self):
        out = json.loads(self.run_bundle({"FAKE_NO_THREAD": "1"}).stdout)
        self.assertFalse(out["complete"])
        self.assertFalse(out["threads"][0]["complete"])

    def test_no_sign_in_is_an_error_not_an_empty_pull_request(self):
        result = self.run_bundle({"FAKE_NO_AUTH": "1"})
        self.assertEqual((result.returncode, result.stdout), (1, ""))


class BadArgumentTests(unittest.TestCase):
    """Every new script's header says a bad argument exits 2, not just fails."""

    def test_a_missing_or_malformed_argument_exits_2_before_any_call(self):
        scripts = (
            APPLY_ACTIONS,
            POST_SIMILAR,
            REVIEW_BRIEF,
            REVIEW_FINISH,
            REVIEW_PICK,
            EXPERIENCE_CLOSE,
            FEEDBACK_BUNDLE,
        )
        with tempfile.TemporaryDirectory() as scratch:
            support.write_executable(Path(scratch) / "gh", FAKE_GH_FAILS)
            env = os.environ | {
                "PATH": f"{scratch}:{os.environ['PATH']}",
                "SCRATCH": scratch,
            }
            for script in scripts:
                for args in ([], ["not-a-number"]):
                    for shell in ("sh", "bash"):
                        result = subprocess.run(
                            [shell, str(script), *args],
                            capture_output=True,
                            text=True,
                            env=env,
                            cwd=ROOT,
                        )
                        self.assertEqual(
                            result.returncode,
                            2,
                            (script.name, args, shell, result.stderr),
                        )


if __name__ == "__main__":
    unittest.main()
