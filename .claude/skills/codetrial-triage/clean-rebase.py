#!/usr/bin/env python3
"""Check a rebased PR against its recorded review and live discussion coverage."""

import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import functools
import importlib.util
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

HERE = Path(__file__).resolve().parent
# The variable notices about similar work and unanswered feedback have no
# fixed template. A new one must therefore trigger another review. These are
# copies of the requests hygiene.sh posts; a test fails when one drifts.
HYGIENE = (
    "This pull request is opened from the `main` branch of your fork, so every later commit you push there joins it. Open a new pull request from a topic branch and close this one; see `CONTRIBUTING.md`.",
    "Do not merge `main` into this branch with `git merge`. Drop the merge commits, put your own commits on top of the latest `main`, and force-push.",
    "Improve git commit messages per https://cbea.ms/git-commit/ and `CONTRIBUTING.md`; CI applies the same rules. Hint: run `make hooks` once per clone, so the hooks check every message before you push.",
    'Remove AI agent markers (`Co-authored-by` an agent, "Generated with") from Git commit messages, as this attribution does not improve collaboration.',
    "Rebase the current branch onto the upstream default branch and rework the series into functionally minimal commits, folding similar ones and enforcing the project's commit message rules.",
    "CI fails on the `indent` gate. Run `make indent`, then amend and force-push.",
    "Add screenshots to the pull request description to illustrate your work, as @ColtenOuO suggests. Example: #349",
)
# What review-finish.sh appends to refine.md: the threads it lists and the head.
REFINE_TAIL = (
    r"(?:\n\n(?:Not addressed at the current head:|Addressed at the current head; "
    r"reply with what changed and resolve:)(?:\n- \S+ \(`[^`\n]+`\))+)+"
    r"\n\nChecked at [0-9a-f]{7,40}\."
)


# gh pr view can truncate either nested connection. GitHub's REST PR
# counts inline review comments (including replies) separately.
QUERY = """query($owner:String!, $name:String!, $pr:Int!) {
    viewer { login } repository(owner:$owner,name:$name) { pullRequest(number:$pr) {
      headRefOid baseRefOid updatedAt lastEditedAt
      closingIssuesReferences(first:50) { totalCount nodes { lastEditedAt
        comments(last:100) { totalCount nodes { createdAt lastEditedAt } }
        timelineItems(last:100, itemTypes:[COMMENT_DELETED_EVENT, RENAMED_TITLE_EVENT]) {
          filteredCount nodes { ... on CommentDeletedEvent { createdAt }
                                ... on RenamedTitleEvent { createdAt } } } } }
      timelineItems(last:100, itemTypes:[CONNECTED_EVENT, DISCONNECTED_EVENT,
                                         RENAMED_TITLE_EVENT, COMMENT_DELETED_EVENT]) {
        filteredCount nodes { ... on ConnectedEvent { createdAt }
                              ... on DisconnectedEvent { createdAt }
                              ... on RenamedTitleEvent { createdAt }
                              ... on CommentDeletedEvent { createdAt } } }
      comments(last:100) { totalCount nodes { lastEditedAt author { login } body } }
      reviews(last:100) { totalCount nodes { lastEditedAt author { login } body
        comments(last:100) { totalCount nodes {
          lastEditedAt author { login } body } } } } } } }"""


def stamp(text):
    result = datetime.fromisoformat(text.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("timestamp lacks a timezone")
    return result


def read_json(path):
    return json.loads(path.read_text())


def gh(*args):
    return json.loads(
        subprocess.check_output(
            ["gh", "api", *args], timeout=30, stderr=subprocess.DEVNULL
        )
    )


@functools.lru_cache(maxsize=None)
def review_script(name):
    """A script of codetrial-review, loaded as a module and kept."""
    spec = importlib.util.spec_from_file_location(
        name.replace("-", "_"), HERE.parent / "codetrial-review" / (name + ".py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def full_lenses(manifest):
    """The lenses a sweep review of this bundle runs, with no override."""
    module = review_script("review-plan")
    args = argparse.Namespace(mode="sweep", lenses=None, cross_check=False, subject=[])
    return {lens["name"] for lens in module.plan(manifest, args)["lenses"]}


def routine(body, texts, refine):
    """Whether a post is wholly routine text, with nothing of its own added."""
    body = body.replace("\r\n", "\n").strip()
    if re.fullmatch(re.escape(refine) + REFINE_TAIL, body):
        return True
    parts = [part.strip() for part in re.split(r"\n\s*\n", body)]
    return bool(body) and all(part in texts for part in parts)


def clean_record(manifest, model, repo, path):
    now = datetime.now(timezone.utc)
    lenses = full_lenses(manifest)
    # A read never initializes a store, so it needs none of memory.py's API.
    db = review_script("review-experience").open_store(
        path, repo.lower(), None, writing=False
    )
    if db is None:
        return None
    with closing(db):
        # A related case is a pre-existing defect the report keeps out of
        # its findings, so only a confirmed finding of the PR vetoes a run.
        rows = db.execute(
            """SELECT r.created, r.outcome, r.report,
                      EXISTS (SELECT 1 FROM local_review_cases c
                              WHERE c.run_id=r.run_id AND c.verdict='confirmed'
                              AND NOT EXISTS (
                                SELECT 1 FROM json_each(r.report, '$.cases') j
                                WHERE json_extract(j.value, '$.case_key')=c.case_key
                                AND json_extract(j.value, '$.related')))
               FROM local_review_runs r
               WHERE r.skill='codetrial-review' AND r.head=?
               ORDER BY r.created DESC, 4 DESC""",
            (manifest["since"].get("old", manifest["since"]["from"]),),
        )
        for created, outcome, raw, confirmed in rows:
            report = json.loads(raw)["report"]
            if report.get("pr") not in (None, manifest["pr"]):
                continue
            # The newest review of the head decides: an older clean run does
            # not outweigh a defect a later one confirmed, whatever its model,
            # and a confirmed run recorded in the same second sorts first.
            if confirmed:
                return None
            reviewed = stamp(created)
            if outcome != "complete" or not (
                timedelta(0) <= now - reviewed <= timedelta(days=90)
            ):
                continue
            ran = report.get("lenses")
            if (
                report.get("pr") == manifest["pr"]
                and isinstance(ran, list)
                and lenses <= set(ran)
                and report.get("kit_base_fingerprint")
                == manifest["kit_base_fingerprint"]
                and report.get("models", {}).get("orchestrator") == model
            ):
                if (
                    report.get("kit_dirty") is True or manifest.get("kit_dirty") is True
                ) and (
                    not re.fullmatch(
                        r"[0-9a-f]{16}", manifest.get("kit_worktree_fingerprint", "")
                    )
                    or manifest["kit_worktree_fingerprint"]
                    != report.get("kit_worktree_fingerprint")
                ):
                    continue
                captured = report.get("discussion_read_at")
                if isinstance(captured, str) and stamp(captured) <= reviewed:
                    return stamp(captured)
    return None


def unchanged(bundle, model, database):
    m = read_json(bundle / "manifest.json")
    since = m.get("since")
    if (
        not isinstance(since, dict)
        or since.get("status") not in ("rebased", "rewritten")
        or since.get("unchanged") is not True
        or since.get("base_touch") != []
    ):
        return False, "review inputs changed or are unavailable"
    if (
        m.get("files_complete") is not True
        or not re.fullmatch(r"[0-9a-f]{16}", m.get("kit_base_fingerprint", ""))
        or not model.strip()
        or model == "unknown"
    ):
        return False, "review coverage or provenance is unavailable"
    repo = m["repo"]
    pr = m["pr"]
    reviewed = clean_record(m, model, repo, database)
    if reviewed is None:
        return False, "no matching recent clean review"
    talk = read_json(bundle / "talk.json")
    inline = read_json(bundle / "comments.json")
    owner, name = repo.split("/")
    live = gh(
        "graphql",
        "-f",
        "query=" + QUERY,
        "-F",
        "pr=" + str(pr),
        "-f",
        "owner=" + owner,
        "-f",
        "name=" + name,
    )["data"]
    view = live["repository"]["pullRequest"]
    rest = gh("repos/{}/pulls/{}".format(repo, pr))
    if (
        view["headRefOid"] != m["head"]
        or rest["head"]["sha"] != m["head"]
        or view["baseRefOid"] != m["base"]
        or rest["base"]["sha"] != m["base"]
        or view["updatedAt"] != m["updatedAt"]
        or rest["updated_at"] != m["updatedAt"]
        or view["reviews"]["totalCount"] != len(talk["reviews"])
        or view["comments"]["totalCount"] != len(talk["comments"])
        or rest["review_comments"] != len(inline)
    ):
        return False, "PR moved or discussion coverage is incomplete"
    # An edit after the cutoff is new discussion however old the post, and an
    # edit of the title, the body or a linked issue, a comment made or
    # deleted on either, or a link made or removed, changes the specification
    # the review read. The bundle keeps no edit times, and a deleted comment
    # leaves only the timeline event that removed it.
    reviews = view["reviews"]["nodes"]
    issues = view["closingIssuesReferences"]["nodes"]
    lists = (
        [
            (
                view["closingIssuesReferences"]["totalCount"],
                view["closingIssuesReferences"]["nodes"],
            ),
            (view["timelineItems"]["filteredCount"], view["timelineItems"]["nodes"]),
            (view["comments"]["totalCount"], view["comments"]["nodes"]),
            (view["reviews"]["totalCount"], reviews),
        ]
        + [
            (r["comments"]["totalCount"], r["comments"]["nodes"])
            for r in reviews + issues
        ]
        + [
            (i["timelineItems"]["filteredCount"], i["timelineItems"]["nodes"])
            for i in issues
        ]
    )
    if any(total != len(nodes) for total, nodes in lists):
        return False, "discussion coverage is incomplete"
    viewer = live["viewer"]["login"]
    refine = (HERE / "refine.md").read_text().strip()
    texts = HYGIENE + (
        (HERE / "rebase.md").read_text().strip(),
        refine,
        "Thank @{} for contributing!".format(m["author"]),
    )

    def own_routine(post):
        author = post.get("author")
        if isinstance(author, dict):
            author = author.get("login")
        return (
            bool(viewer) and author == viewer and routine(post["body"], texts, refine)
        )

    def after(*times):
        return any(at is not None and stamp(at) >= reviewed for at in times)

    if after(view["lastEditedAt"]) or any(
        after(node.get("lastEditedAt"), node.get("createdAt"))
        and not ("body" in node and own_routine(node))
        for _, nodes in lists
        for node in nodes
    ):
        return False, "discussion or specification edited since the review"
    for post in inline + talk["comments"] + talk["reviews"]:
        if stamp(post["created_at"]) >= reviewed and not own_routine(post):
            return False, "discussion changed since the review"
    return True, "unchanged since the clean review at " + since.get(
        "old", since["from"]
    )


if __name__ == "__main__":
    if len(sys.argv) != 4:
        print("usage: clean-rebase.py BUNDLE MODEL DATABASE", file=sys.stderr)
        sys.exit(2)
    try:
        skip, reason = unchanged(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        sqlite3.Error,
        subprocess.SubprocessError,
    ):
        skip, reason = False, "clean review or discussion coverage is unavailable"
    print(json.dumps({"skip": skip, "reason": reason}))
