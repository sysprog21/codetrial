#!/usr/bin/env python3
"""Validate review leads against the bundle and write stable candidate IDs."""

import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import re
import runpy
import subprocess


def git(*args):
    proc = subprocess.run(
        ["git", *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return (
        proc.stdout.decode("utf-8", errors="replace") if proc.returncode == 0 else None
    )


def read_under(root, path):
    target = root / path
    try:
        target.resolve().relative_to(root.resolve())
        return target.read_bytes().decode("utf-8")
    except (ValueError, OSError, RuntimeError):
        return None


def git_lines(text):
    lines = text.split("\n")
    if not lines[-1]:
        lines.pop()
    return lines


def diff_files(diff):
    if not diff:
        return {}
    parse = runpy.run_path(str(Path(__file__).with_name("diffmodel.py")))["parse"]
    files, problems = parse(diff)
    return {
        file["old_path"]: (file, not problems) for file in files if file["old_path"]
    }


class Sources:
    def __init__(self, bundle):
        self.bundle = bundle
        self.manifest = json.loads((bundle / "manifest.json").read_text())
        self.local = self.manifest.get("pr") is None
        self.checkout = git("rev-parse", "--show-toplevel")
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

    @lru_cache(maxsize=256)
    def lines(self, path, side):
        if side == "RIGHT" and self.local:
            content = (
                read_under(Path(self.checkout.rstrip("\n")), path)
                if self.checkout
                else None
            )
        else:
            content = (
                read_under(self.bundle / "head", path) if side == "RIGHT" else None
            )
            rev = self.manifest.get("head" if side == "RIGHT" else "base")
            if side == "LEFT" and self.local:
                against, separator, _ = self.manifest.get("against", "").partition(
                    "..."
                )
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
            if content is None and rev and not rev.startswith("-"):
                content = git("show", "--no-ext-diff", rev + ":" + path)
        if content is None:
            if side != "LEFT" or path not in self.diff_files:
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
    def __init__(self, bundle):
        self.sources = Sources(bundle)
        self.counts = Counter()
        self.failed = False
        self.items = []
        self.problems = []

    def diagnostic(self, field, code, detail):
        print("{}: {}: {}: {}".format(self.source, field, code, detail))
        if code not in ("unavailable", "moved"):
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
        if path.startswith("/") or ".." in path.split("/") or "\0" in path:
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
        if isinstance(evidence, str):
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
                re.fullmatch(r"(.+):(\d+)", entry) if isinstance(entry, str) else None
            )
            if match:
                entry = {"path": match[1], "line": int(match[2]), "quote": ""}
            if not isinstance(entry, dict):
                self.diagnostic(
                    prefix[:-1], "type", "expected an evidence object or path:line"
                )
                resolved = False
                continue
            normalized.append(entry)
            if not self.anchor(entry, item["side"], prefix, bool(match)):
                resolved = False
        item["evidence"] = normalized
        return resolved

    def entry(self, raw, kind, lens, over_cap):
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
                if item["path"].startswith("/") or ".." in item["path"].split("/"):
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
                if self.field(item, "level", str) and item["level"] not in (
                    "P0",
                    "P1",
                    "P2",
                    "P3",
                ):
                    self.diagnostic("level", "enum", "expected P0 through P3")
                if "rule" not in item or item["rule"] is not None:
                    self.field(item, "rule", str)
                item.setdefault("preexisting", False)
                self.field(item, "preexisting", bool)
                anchored = self.anchor(item, side)
                self.evidence(item)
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
        for key in ("checklist", "boundaries"):
            if key in data:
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


def check_triage(bundle):
    with (bundle / "candidates.json").open() as source:
        items = json.load(source)["items"]
    with (bundle / "triage.json").open() as source:
        groups = json.load(source)["groups"]
    if not isinstance(groups, list):
        raise ValueError("groups must be an array")
    eligible = {
        item["id"]: item
        for item in items
        if item["kind"] in ("finding", "dismissal")
        and item["status"] in ("valid", "proof-missing")
    }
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
            if group.get("estimated_level") not in ("P0", "P1", "P2", "P3"):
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--triage", action="store_true", help="validate the bundle triage groups"
    )
    parser.add_argument("bundle", type=Path)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    if args.triage:
        if args.files:
            parser.error("--triage takes only the bundle directory")
        try:
            return check_triage(args.bundle)
        except (OSError, KeyError, ValueError, TypeError) as err:
            print("triage: " + str(err))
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
