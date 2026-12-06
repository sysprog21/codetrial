#!/usr/bin/env python3
"""Validate review leads against the bundle and write stable candidate IDs."""

import argparse
from collections import Counter
from functools import cached_property, lru_cache
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess

LEVELS = ("P0", "P1", "P2", "P3")


@lru_cache(maxsize=None)
def load_sibling(name):
    """A module that sits beside this file, loaded by path and kept."""
    path = Path(__file__).with_name(f"{name}.py")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(*args, strict=False):
    """git's output, or None when it fails. `strict` also returns None for
    output that is not UTF-8, such as a source blob holding an image."""
    proc = subprocess.run(
        ["git", *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if proc.returncode != 0:
        return None
    try:
        return proc.stdout.decode("utf-8", errors="strict" if strict else "replace")
    except UnicodeDecodeError:
        return None


def read_under(root, path):
    target = root / path
    try:
        target.resolve().relative_to(root.resolve())
        return target.read_bytes().decode("utf-8")
    except (ValueError, OSError, RuntimeError):
        return None


def repo_relative(path):
    return not path.startswith("/") and ".." not in path.split("/") and "\0" not in path


def git_lines(text):
    lines = text.split("\n")
    if not lines[-1]:
        lines.pop()
    return lines


def diff_files(diff):
    if not diff:
        return {}
    files, problems = load_sibling("diffmodel").parse(diff)
    return {
        file["old_path"]: (file, not problems) for file in files if file["old_path"]
    }


class Sources:
    def __init__(self, bundle):
        self.bundle = bundle
        self.manifest = json.loads((bundle / "manifest.json").read_text())
        self.local = self.manifest.get("pr") is None
        statuses = {
            file["path"]: file["status"]
            for file in self.manifest.get("files", [])
            if file.get("status")
        }
        self.deleted = {
            path for path, status in statuses.items() if status == "removed"
        }
        self.legacy_missing = (
            set(self.manifest.get("not_at_head", [])) - statuses.keys()
        )
        self.diff_files = diff_files(read_under(bundle, "pr.diff") or "")
        self.partial_left = set()
        self.old_end = {}
        # Paths a readable source does not hold, so absent rather than unavailable.
        self.missing = set()

    # Lazy, so a Validator that reads no source runs no git for them; cached,
    # so the checkout and each side are resolved once, and only for a side
    # that is read: reading RIGHT runs no merge-base for LEFT.
    @cached_property
    def checkout(self):
        """The top of the caller's checkout, or None."""
        top = git("rev-parse", "--show-toplevel")
        return Path(top.rstrip("\n")) if top else None

    @lru_cache(maxsize=2)
    def readable(self, side):
        """Whether a side's commit is in the repository to read from."""
        rev = self.revision(side)
        return rev is not None and git("cat-file", "-e", rev + "^{commit}") is not None

    @lru_cache(maxsize=2)
    def revision(self, side):
        """The commit a side's committed source is read from, or None."""
        rev = self.manifest.get("head" if side == "RIGHT" else "base")
        if side == "LEFT" and self.local:
            against, separator, _ = self.manifest.get("against", "").partition("...")
            head = self.manifest.get("head")
            rev = self.manifest.get("kit_base_ref") or (
                head if against == "HEAD" else against
            )
            if separator and rev and head:
                base = git("merge-base", "--", rev, head)
                rev = base.strip() if base else None
        elif side == "LEFT":
            head = self.manifest.get("head")
            base = git("merge-base", "--", rev, head) if rev and head else None
            rev = base.strip() if base else None
        return rev if rev and not rev.startswith("-") else None

    @lru_cache(maxsize=256)
    def lines(self, path, side):
        readable = False
        if side == "RIGHT" and self.local and not self.manifest.get("committed"):
            checkout = self.checkout
            content = read_under(checkout, path) if checkout else None
            # A file that is there but not UTF-8 is unavailable, not absent.
            readable = checkout is not None and not (checkout / path).is_file()
        else:
            content = (
                read_under(self.bundle / "head", path) if side == "RIGHT" else None
            )
            rev = self.revision(side) if content is None else None
            if rev:
                readable = self.readable(side)
                # cat-file blob refuses a tree, which git show would list.
                content = git("cat-file", "blob", rev + ":" + path, strict=True)
                # A blob that is there but not UTF-8 is unavailable, not absent.
                if (
                    content is None
                    and git("cat-file", "-t", rev + ":" + path) == "blob\n"
                ):
                    readable = False
        if content is None:
            if side != "LEFT" or path not in self.diff_files:
                if readable:
                    self.missing.add((path, side))
                return None
            file, complete = self.diff_files[path]
            rows = [
                row
                for hunk in file["hunks"]
                for row in hunk["lines"]
                if row["o"] is not None
            ]
            self.partial_left.add(path)
            if complete and not file["binary"]:
                if file["status"] == "deleted" or path in self.deleted:
                    self.old_end[path] = file["deletions"]
                elif rows and rows[-1].get("eol") is False:
                    self.old_end[path] = rows[-1]["o"]
                else:
                    head = read_under(self.bundle / "head", file["path"])
                    if head is not None:
                        self.old_end[path] = (
                            len(git_lines(head)) - file["additions"] + file["deletions"]
                        )
            return {row["o"]: row["t"] for row in rows}
        return dict(enumerate(git_lines(content), 1))


class Validator:
    def __init__(self, bundle, *, exact_anchors=False):
        self.sources = Sources(bundle)
        self.exact_anchors = exact_anchors
        self.counts = Counter()
        self.failed = False
        self.items = []
        self.problems = []

    def cited(self, prior):
        """Whether `prior` quotes its author's own words on this PR.

        A thread that raised a similar mistake elsewhere, someone else's
        words, or a line the author only quoted does not settle this finding;
        when the quote is not found the finding stands uncited and is raised.
        """
        quote = prior.get("quote") if isinstance(prior, dict) else None
        author = prior.get("author") if isinstance(prior, dict) else None
        wanted = " ".join(quote.split()) if isinstance(quote, str) else ""
        if len(wanted) < 24:
            self.diagnostic("prior", "uncited", "quote at least 24 characters")
            return False
        if not isinstance(author, str) or not author.strip():
            self.diagnostic("prior", "uncited", "name the comment's author")
            return False
        blocks, unreadable = self.discussion
        if any(who == author and wanted in block for who, block in blocks):
            return True
        if unreadable:
            self.diagnostic(
                "prior", "uncited", "unreadable discussion: " + ", ".join(unreadable)
            )
            return False
        self.diagnostic(
            "prior",
            "uncited",
            "no comment by {} says it in its own words".format(author),
        )
        return False

    @cached_property
    def discussion(self):
        """(author, block) for each run of a comment's own, unquoted lines,
        and the names of the discussion files that could not be read.

        Splitting at quoted lines keeps a match from spanning the author's
        words and someone else's.
        """
        blocks = []
        unreadable = []
        bundle = self.sources.bundle
        for name in ("comments.json", "talk.json"):
            text = read_under(bundle, name)
            try:
                # An empty file fails to parse: it is no discussion either.
                data = json.loads(text) if text is not None else []
                readable = text is not None or not (bundle / name).exists()
            except ValueError:
                data, readable = [], False
            # A file that is there but cannot be read is no evidence that
            # nobody said it.
            if not readable:
                unreadable.append(name)
            if isinstance(data, dict):
                # Any other shape is no discussion.
                data = [
                    entry
                    for key in ("reviews", "comments")
                    if isinstance(data.get(key), list)
                    for entry in data[key]
                ]
            for entry in data if isinstance(data, list) else []:
                if not isinstance(entry, dict) or not isinstance(
                    entry.get("body"), str
                ):
                    continue
                author = entry.get("author")
                if isinstance(author, dict):
                    author = author.get("login")
                # An HTML blockquote is someone else's words, as is a lazy
                # continuation: an unprefixed line that follows a quoted one
                # before a blank line.
                body = re.sub(
                    r"<blockquote\b.*?</blockquote\s*>",
                    "\n>\n",
                    entry["body"],
                    flags=re.I | re.S,
                )
                run, quoting = [], False
                for line in body.splitlines() + [">"]:
                    if line.lstrip().startswith(">") or quoting and line.strip():
                        if run:
                            blocks.append((author, " ".join(" ".join(run).split())))
                        run, quoting = [], True
                    else:
                        run.append(line)
                        quoting = False
        return tuple(blocks), unreadable

    def diagnostic(self, field, code, detail):
        print("{}: {}: {}: {}".format(self.source, field, code, detail))
        if code not in ("unavailable", "moved", "merged", "uncited"):
            self.failed = True
            self.problems.append(field + ": " + detail)

    def field(self, obj, key, typ, prefix=""):
        if key not in obj:
            self.diagnostic(prefix + key, "missing", "required field")
        elif type(obj[key]) is not typ or (typ is str and not obj[key].strip()):
            self.diagnostic(prefix + key, "type", "expected " + typ.__name__)
        else:
            return True
        return False

    def anchor(self, obj, side, prefix="", legacy=False):
        path_ok = self.field(obj, "path", str, prefix)
        line_ok = self.field(obj, "line", int, prefix)
        quote_ok = legacy or self.field(obj, "quote", str, prefix)
        if line_ok and obj["line"] < 1:
            self.diagnostic(prefix + "line", "type", "expected a positive line number")
            line_ok = False
        if not path_ok:
            return False
        path = obj["path"]
        if not repo_relative(path):
            self.diagnostic(
                prefix + "path", "path", "expected a repository-relative path"
            )
            return False
        if side == "RIGHT":
            if path in self.sources.deleted:
                self.diagnostic(prefix + "path", "absent", "deleted at head")
                return False
            if (
                path in self.sources.legacy_missing
                and self.sources.lines(path, side) is None
            ):
                self.diagnostic(
                    prefix + "path",
                    "absent",
                    "legacy bundle lists path as missing at head",
                )
                return False
        if not (line_ok and quote_ok and side in ("LEFT", "RIGHT")):
            return False
        lines = self.sources.lines(path, side)
        if lines is None:
            if (path, side) in self.sources.missing:
                self.diagnostic(
                    prefix + "path",
                    "absent",
                    "not at head" if side == "RIGHT" else "not at base",
                )
                return False
            self.diagnostic(prefix + "path", "unavailable", "source unavailable")
            return None
        line = obj["line"]
        if legacy and line in lines:
            return True
        quote = [" ".join(s.split()) for s in git_lines(obj["quote"])]
        for n in (line, line - 1, line + 1, line - 2, line + 2, line - 3, line + 3):
            if quote and all(
                n + i in lines and " ".join(lines[n + i].split()) == s
                for i, s in enumerate(quote)
            ):
                if n != line:
                    # Candidates are rewritten below. Verdict files stay as
                    # returned, so their recorded lines must already match.
                    if self.exact_anchors:
                        self.diagnostic(
                            prefix + "line", "misplaced", "quote at line {}".format(n)
                        )
                        return False
                    self.diagnostic(
                        prefix + "line", "moved", "quote at line {}".format(n)
                    )
                    obj["line"] = n
                return True
        if (
            side == "LEFT"
            and path in self.sources.partial_left
            and any(
                n not in lines and n <= self.sources.old_end.get(path, n)
                for n in range(max(1, line - 3), line + 3 + max(1, len(quote)))
            )
        ):
            self.diagnostic(prefix + "path", "unavailable", "source unavailable")
            return None
        self.diagnostic(
            prefix + "quote", "absent", "anchor absent near line {}".format(line)
        )
        return False

    def evidence(self, item):
        evidence = item.get("evidence")
        allow_legacy = not self.exact_anchors
        if allow_legacy and isinstance(evidence, str):
            evidence = [evidence]
        if not isinstance(evidence, list) or not evidence:
            self.diagnostic(
                "evidence",
                "missing" if not evidence else "type",
                "expected evidence entries",
            )
            return False
        normalized = []
        resolved = True
        for i, entry in enumerate(evidence):
            prefix = "evidence[{}].".format(i)
            match = (
                re.fullmatch(r"(.+):(\d+)", entry)
                if allow_legacy and isinstance(entry, str)
                else None
            )
            if match:
                entry = {"path": match[1], "line": int(match[2]), "quote": ""}
            if not isinstance(entry, dict):
                self.diagnostic(
                    prefix[:-1],
                    "type",
                    "expected an evidence object"
                    + (" or path:line" if allow_legacy else " with a quote"),
                )
                resolved = False
                continue
            normalized.append(entry)
            if not self.anchor(entry, item["side"], prefix, bool(match)):
                resolved = False
        item["evidence"] = normalized
        return resolved

    def entry(self, raw, kind, lens, over_cap, revised=False):
        self.problems = []
        item = dict(raw) if isinstance(raw, dict) else {}
        if kind != "finding":
            item["lens"] = lens
        if kind != "dismissal":
            item.pop("reason", None)
        if not isinstance(raw, dict):
            self.diagnostic("entry", "type", "expected an object")
        if "id" in item:
            self.diagnostic("id", "type", "assigned by validator")
        if over_cap:
            self.diagnostic("findings", "cap", "limit is 8")
        status = "valid"
        if kind == "question":
            for key in ("text", "settle"):
                self.field(item, key, str)
            if "path" in item and self.field(item, "path", str):
                if not repo_relative(item["path"]):
                    self.diagnostic(
                        "path", "path", "expected a repository-relative path"
                    )
        else:
            self.field(item, "claim", str)
            side = item.setdefault("side", "RIGHT")
            if side not in ("LEFT", "RIGHT"):
                self.diagnostic("side", "enum", "expected RIGHT or LEFT")
            if kind == "finding":
                for key in ("lens", "trigger", "fix"):
                    self.field(item, key, str)
                if self.field(item, "level", str) and item["level"] not in LEVELS:
                    self.diagnostic("level", "enum", "expected P0 through P3")
                if "rule" not in item or item["rule"] is not None:
                    self.field(item, "rule", str)
                item.setdefault("preexisting", False)
                self.field(item, "preexisting", bool)
                anchored = self.anchor(item, side)
                self.evidence(item)
                if "prior" in item and not self.cited(item["prior"]):
                    if revised:
                        # The verdict file is not rewritten, so a dropped
                        # prior would survive there: fail the verdict instead.
                        self.diagnostic(
                            "prior",
                            "invalid",
                            "return a corrected revised finding: cite the "
                            "commenter's own words or remove prior",
                        )
                    else:
                        del item["prior"]
                if (
                    self.problems
                    and isinstance(item.get("claim"), str)
                    and item["claim"].strip()
                ):
                    status, kind = "converted", "question"
                    item.update(
                        text=item["claim"],
                        settle=(
                            "Locate the quoted code on the stated side."
                            if anchored is False
                            else "Resolve the reported finding errors."
                        ),
                    )
            else:
                self.field(item, "reason", str)
                # The dismissal anchor names a line without quoting it.
                anchor = self.anchor(dict(item, quote=""), side, legacy=True)
                proof = self.evidence(item)
                if proof and not any(e["quote"] for e in item["evidence"]):
                    self.diagnostic(
                        "evidence", "missing", "quote the code that disproves the claim"
                    )
                    proof = False
                if not anchor or not proof:
                    status = "proof-missing"
        if self.problems and (
            status == "valid"
            or not isinstance(raw, dict)
            or kind != "question"
            and not str(item.get("claim") or "").strip()
        ):
            status = "dropped"
        self.counts[kind] += 1
        prefix = {"finding": "C", "dismissal": "D", "question": "Q"}[kind]
        reason = "; ".join(self.problems) or item.get("reason", "")
        if status == "proof-missing":
            explanation = item.get("reason")
            detail = "; ".join(self.problems) or "proof unavailable"
            reason = (
                explanation + "; " + detail if isinstance(explanation, str) else detail
            )
        item.update(
            id=prefix + str(self.counts[kind]),
            kind=kind,
            source=self.source,
            status=status,
            reason=reason,
        )
        if not isinstance(item.get("lens"), str) or not item["lens"].strip():
            item["lens"] = lens
        self.items.append(item)

    def file(self, path):
        self.source = path.name + "#0"
        try:
            data = json.loads(path.read_text())
            if not isinstance(data, dict):
                raise ValueError("expected an object")
        except (OSError, ValueError) as err:
            self.diagnostic("file", "type", str(err))
            self.counts["question"] += 1
            self.items.append(
                dict(
                    id="Q" + str(self.counts["question"]),
                    kind="question",
                    source=self.source,
                    lens=path.stem,
                    status="dropped",
                    reason="file: " + str(err),
                )
            )
            return
        for key, lens in (("checklist", "scope"), ("boundaries", "failure")):
            if key in data or path.stem == lens:
                self.field(data, key, list)
        index = 0
        for key, kind in (
            ("findings", "finding"),
            ("dismissed", "dismissal"),
            ("questions", "question"),
        ):
            self.source = path.name + "#0"
            if self.field(data, key, list):
                for n, raw in enumerate(data[key]):
                    index += 1
                    self.source = "{}#{}".format(path.name, index)
                    self.entry(raw, kind, path.stem, kind == "finding" and n >= 8)


def competes(finding, dismissal):
    if (finding["path"], finding["side"]) == (
        dismissal.get("path"),
        dismissal.get("side"),
    ) and type(dismissal.get("line")) is int:
        if abs(finding["line"] - dismissal["line"]) <= 3:
            return True
    quote = " ".join(finding["quote"].split())
    evidence = dismissal.get("evidence")
    return isinstance(evidence, list) and any(
        quote and quote == " ".join(entry.get("quote", "").split())
        for entry in evidence
        if isinstance(entry, dict) and isinstance(entry.get("quote"), str)
    )


def eligible_candidates(items):
    """The candidates triage must place: valid findings and dismissals."""
    return {
        item["id"]: item
        for item in items
        if item["kind"] in ("finding", "dismissal")
        and item["status"] in ("valid", "proof-missing")
    }


def check_triage(bundle):
    with (bundle / "candidates.json").open() as source:
        items = json.load(source)["items"]
    with (bundle / "triage.json").open() as source:
        groups = json.load(source)["groups"]
    if not isinstance(groups, list):
        raise ValueError("groups must be an array")
    eligible = eligible_candidates(items)
    placements = {}
    names = set()
    errors = []
    for n, group in enumerate(groups, 1):
        if not isinstance(group, dict):
            errors.append("group {}: expected an object".format(n))
            continue
        name = group.get("group")
        if not isinstance(name, str) or not re.fullmatch(r"G[1-9][0-9]*", name):
            name = "group {}".format(n)
            errors.append(name + ": expected group ID")
        if name in names:
            errors.append(name + ": duplicate group ID")
        names.add(name)
        if not isinstance(group.get("title"), str) or not group["title"].strip():
            errors.append(name + ": expected title")
        bucket = group.get("bucket")
        if bucket not in ("finding", "dismissal", "open"):
            errors.append(name + ": expected finding, dismissal or open")
        if bucket == "open":
            if group.get("estimated_level") not in LEVELS:
                errors.append(name + ": expected estimated_level P0 through P3")
            if group.get("signal_reason") not in (
                "mixed_signals",
                "speculative_finding",
                "speculative_dismissal",
                "insufficient_evidence",
                "other",
            ):
                errors.append(name + ": expected signal_reason")
            for field in ("for", "against", "question"):
                if not isinstance(group.get(field), str) or not group[field].strip():
                    errors.append(name + ": expected " + field)
        ids = group.get("source_ids")
        if not isinstance(ids, list) or not ids:
            errors.append(name + ": expected nonempty source_ids")
            continue
        for item_id in ids:
            if not isinstance(item_id, str) or item_id not in eligible:
                errors.append("{}: foreign ID {}".format(name, item_id))
                continue
            if item_id in placements:
                errors.append(name + ": duplicate " + item_id)
                continue
            placements[item_id] = bucket
            item = eligible[item_id]
            if bucket != "open" and bucket != item["kind"]:
                errors.append("{}: {} cannot enter {}".format(name, item_id, bucket))
            if bucket != "open" and item["status"] == "proof-missing":
                errors.append("{}: {} needs an open group".format(name, item_id))
    for item_id in eligible:
        if item_id not in placements:
            errors.append("missing " + item_id)
    for c, finding in eligible.items():
        if finding["kind"] == "finding":
            for d, dismissal in eligible.items():
                if dismissal["kind"] == "dismissal" and competes(finding, dismissal):
                    if placements.get(c) != "open" or placements.get(d) != "open":
                        errors.append(
                            "{} and {} compete and must stay open".format(c, d)
                        )
    for error in errors:
        print(error)
    return int(bool(errors))


def plan_verifiers(levels):
    """Divide open groups evenly, giving the shortest batches the worst levels."""
    ordered = sorted(levels, key=lambda group: (levels[group], int(group[1:])))
    workers = min(10, len(ordered))
    if not workers:
        return []
    small, larger = divmod(len(ordered), workers)
    batches = []
    start = 0
    for size in [small] * (workers - larger) + [small + 1] * larger:
        batches.append(ordered[start : start + size])
        start += size
    return batches


def plan_inputs(bundle, manifest=None):
    """The manifest, the triage groups and the candidates (None when there
    are none) that a verifier plan derives from."""
    if manifest is None:
        manifest = json.loads((bundle / "manifest.json").read_text())
    groups = json.loads((bundle / "triage.json").read_text())["groups"]
    candidates = bundle / "candidates.json"
    return (
        manifest,
        groups,
        json.loads(candidates.read_text()) if candidates.exists() else None,
    )


def make_plan(manifest, groups, candidates, sweep):
    inputs = [manifest, groups, candidates, sweep]
    digest = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    size = manifest.get("size", {})
    lines = size.get("additions", 0) + size.get("deletions", 0)
    levels = {g["group"]: g["estimated_level"] for g in groups if g["bucket"] == "open"}
    parallel = not sweep and (len(levels) > 3 or lines > 500 and levels)
    workers = plan_verifiers(levels) if parallel else []
    own = [
        g["group"]
        for g in groups
        if g["bucket"] == "finding" or g["bucket"] == "open" and not workers
    ]
    return {"sweep": sweep, "batches": [own] + workers, "inputs": digest}


def verdict_files(bundle):
    return sorted(
        p
        for p in bundle.glob("verify-*.json")
        if re.fullmatch(r"verify-[0-9]+\.json", p.name)
    )


def write_plan(bundle, sweep):
    plan = make_plan(*plan_inputs(bundle), sweep)
    path = bundle / "verifier-plan.json"
    try:
        if json.loads(path.read_text()) == plan:
            return
    except (FileNotFoundError, ValueError):
        pass
    for verdict in verdict_files(bundle):
        verdict.unlink()
    path.write_text(json.dumps(plan, indent=2) + "\n")


def merged_triggers(groups, candidates):
    """Per group, one finding ID for each distinct trigger its findings name.

    A merge that keeps one wording can drop a second path a reviewer traced,
    such as a teardown beside a setup; the verdict then confirms half of it.
    """
    if candidates is None:
        return {}
    items = {
        item.get("id"): item
        for item in candidates.get("items", [])
        if isinstance(item, dict) and item.get("kind") == "finding"
    }
    result = {}
    for group in groups:
        firsts = {}
        for source in group.get("source_ids") or []:
            trigger = items.get(source, {}).get("trigger")
            if isinstance(trigger, str) and trigger.strip():
                firsts.setdefault(" ".join(trigger.split()), source)
        result[group.get("group")] = sorted(firsts.values())
    return result


def check_verdict(validator, item, path, returned, assigned, seen, triggers):
    """Check one verifier verdict entry, adding its group to `seen`."""
    if not isinstance(item, dict):
        validator.diagnostic("entry", "type", "expected an object")
        return
    if validator.field(item, "group", str):
        group = item["group"]
        if group not in assigned:
            validator.diagnostic("group", "enum", "foreign " + group)
        elif assigned[group] != path.name:
            validator.diagnostic(
                "group", "enum", group + " belongs to " + assigned[group]
            )
        if group in seen:
            validator.diagnostic("group", "enum", "duplicate " + group)
        seen.add(group)
    verdict = item.get("verdict")
    if returned is False and verdict != "unproven":
        validator.diagnostic(
            "verdict", "enum", "failed verifier leaves the group unproven"
        )
    if verdict not in ("confirmed", "refuted", "unproven"):
        validator.diagnostic(
            "verdict", "enum", "expected confirmed, refuted or unproven"
        )
    for key in ("level", "level_reason"):
        if verdict == "confirmed":
            if (
                validator.field(item, key, str)
                and key == "level"
                and item[key] not in LEVELS
            ):
                validator.diagnostic(key, "enum", "expected P0 through P3")
        elif key not in item or item[key] is not None:
            validator.diagnostic(key, "type", "expected null")
    if validator.field(item, "evidence", list):
        if not item["evidence"] and verdict != "unproven":
            validator.diagnostic("evidence", "missing", "expected evidence entries")
        checked = []
        for i, evidence in enumerate(item["evidence"]):
            prefix = "evidence[{}]".format(i)
            if isinstance(evidence, dict):
                checked.append(validator.anchor(evidence, "RIGHT", prefix + "."))
            else:
                validator.diagnostic(prefix, "type", "expected an evidence object")
        if (
            checked
            and verdict != "unproven"
            and all(result is None for result in checked)
        ):
            validator.diagnostic(
                "evidence",
                "unchecked",
                "no cited evidence can be checked; leave the group unproven",
            )
    if "revised" not in item:
        validator.diagnostic("revised", "missing", "expected finding or null")
    elif item["revised"] is None:
        distinct = triggers.get(item.get("group"), [])
        if verdict == "confirmed" and len(distinct) > 1:
            validator.diagnostic(
                "revised",
                "merged",
                "{} distinct triggers ({}); name each in a revised finding"
                " or refute one".format(len(distinct), ", ".join(distinct)),
            )
    else:
        revised = item["revised"]
        validator.entry(revised, "finding", "verifier", False, revised=True)
        if (
            verdict == "confirmed"
            and isinstance(revised, dict)
            and revised.get("level") != item.get("level")
        ):
            validator.diagnostic(
                "revised.level",
                "enum",
                "must match the confirmed verdict level",
            )


def check_verdicts(bundle):
    validator = Validator(bundle, exact_anchors=True)
    plan = json.loads((bundle / "verifier-plan.json").read_text())
    manifest, groups, candidates = plan_inputs(bundle, validator.sources.manifest)
    if type(plan.get("sweep")) is not bool or plan != make_plan(
        manifest, groups, candidates, plan["sweep"]
    ):
        raise ValueError("verifier plan does not match triage and manifest")
    assigned = {
        g: "verify-{}.json".format(n)
        for n, batch in enumerate(plan["batches"])
        for g in batch
    }
    verifiers = {"verify-{}.json".format(i) for i in range(len(plan["batches"]))}
    triggers = merged_triggers(groups, candidates)
    seen = set()
    for path in verdict_files(bundle):
        validator.source = path.name + "#0"
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError) as err:
            validator.diagnostic("file", "type", str(err))
            continue
        if not isinstance(data, dict) or not validator.field(data, "verdicts", list):
            if not isinstance(data, dict):
                validator.diagnostic("file", "type", "expected an object")
            continue
        if validator.field(data, "plan", str) and data["plan"] != plan["inputs"]:
            validator.diagnostic("plan", "enum", "returned for another verifier plan")
        returned = data.get("returned", True)
        if type(returned) is not bool:
            validator.diagnostic("returned", "type", "expected bool")
        if path.name not in verifiers:
            validator.diagnostic("file", "enum", "unassigned verifier")
        for index, item in enumerate(data["verdicts"], 1):
            validator.source = "{}#{}".format(path.name, index)
            check_verdict(validator, item, path, returned, assigned, seen, triggers)
    validator.source = "verdicts#0"
    for group in sorted(assigned.keys() - seen):
        validator.diagnostic("group", "missing", group)
    # The plan follows triage as written, checked or not: a candidate no
    # group holds would leave the verdicts complete without a ruling on it.
    if candidates is not None:
        placed = {
            item_id for group in groups for item_id in group.get("source_ids") or []
        }
        for item_id in sorted(eligible_candidates(candidates["items"]).keys() - placed):
            validator.diagnostic("candidate", "missing", item_id)
    return int(validator.failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument(
        "--plan-verifiers", action="store_true", help="write verifier assignments"
    )
    parser.add_argument(
        "--sweep", action="store_true", help="plan serial verification in a sweep"
    )
    modes.add_argument(
        "--verdicts", action="store_true", help="validate group verdicts"
    )
    modes.add_argument(
        "--triage", action="store_true", help="validate the bundle triage groups"
    )
    parser.add_argument("bundle", type=Path)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    if args.sweep and not args.plan_verifiers:
        parser.error("--sweep requires --plan-verifiers")
    if args.triage or args.verdicts or args.plan_verifiers:
        if args.files:
            parser.error("this mode takes only the bundle directory")
        try:
            if args.plan_verifiers:
                write_plan(args.bundle, args.sweep)
                return 0
            return (
                check_verdicts(args.bundle)
                if args.verdicts
                else check_triage(args.bundle)
            )
        except (OSError, KeyError, ValueError, TypeError) as err:
            print("invalid bundle: " + str(err))
            return 1
    if not args.files:
        parser.error("provide the returned lens files")
    validator = Validator(args.bundle)
    for path in sorted(args.files, key=lambda p: p.name):
        validator.file(path)
    (args.bundle / "candidates.json").write_text(
        json.dumps({"items": validator.items}, indent=2) + "\n"
    )
    return int(validator.failed)


if __name__ == "__main__":
    raise SystemExit(main())
