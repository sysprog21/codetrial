#!/usr/bin/env python3
"""Select lenses and reviewers from the durable bundle manifest."""

import argparse
from fnmatch import fnmatchcase
import json
from pathlib import Path

GROUPS = (
    ("scope", "contracts"),
    ("trust", "failure", "latency"),
    ("tests", "register"),
    ("ui",),
)
SUBJECTS = (
    "durable state",
    "recovery",
    "admission",
    "redaction",
    "serialization",
    "concurrency",
    "compatibility",
)
LATENCY = (
    "src/livekit*",
    "src/gemini*",
    "src/agent/turn_taking.rs",
    "src/peer_audio/*",
    "src/recording/*",
    "src/runtime.rs",
    "web/interview*.js",
    "web/peer-interview.js",
    "web/lib.js",
)
UI = ("web/*.html", "web/*.css", "web/*.js")
# Both sides of the data-channel wire (codetrial-web): one area however the
# rule files split them.
WIRE = ("src/protocol.rs", "src/runtime.rs", "web/lib.js")


def outside(manifest, mode, lines, cross_check, subjects):
    complete = manifest.get("files_complete") is not False
    if mode == "sweep":
        return False, "sweep keeps review within the per-PR agent"
    if manifest.get("outside_reviewers") != "allowed":
        return False, "bundle does not allow outside reviewers"
    if cross_check:
        return True, "user requested a cross-check"
    if subjects:
        return True, "protected subjects: " + ", ".join(subjects)
    if not complete:
        return True, "file listing is incomplete"
    if lines > 150:
        return True, "large diff"
    return False, "small diff with no protected subject or cross-check"


def plan(manifest, args):
    files = manifest["files"]
    wire = {r for f in files if f["path"] in WIRE for r in f["rules"]}
    rules = {
        tuple(sorted(wire if f["path"] in WIRE else set(f["rules"])))
        for f in files
        if f["rules"]
    }
    dirs = {
        f["path"].partition("/")[0] if "/" in f["path"] else "."
        for f in files
        if not f["rules"]
    }
    areas = [{"rules": list(r)} for r in sorted(rules)] + [
        {"directory": d} for d in sorted(dirs)
    ]
    size = manifest["size"]
    lines = size["additions"] + size["deletions"]
    # A partial listing counts only the listed files' lines: size it as large.
    complete = manifest.get("files_complete") is not False
    reasons = {
        "scope": "compare accepted scope and behavior",
        "contracts": "check the owners of changed areas",
        "trust": "trace trust boundaries",
        "failure": "check failure paths and recovery",
        "tests": "check regression coverage",
        "register": "read changed text, code and commit messages",
    }
    for lens, patterns in (("ui", UI), ("latency", LATENCY)):
        matching = next(
            (
                f["path"]
                for f in files
                if any(fnmatchcase(f["path"], p) for p in patterns)
            ),
            None,
        )
        if matching:
            reasons[lens] = matching
        elif not complete:
            reasons[lens] = "file listing is incomplete"
    if args.lenses is not None:
        selected = [s.strip() for s in args.lenses.split(",")]
        if any(s not in {name for group in GROUPS for name in group} for s in selected):
            raise ValueError("unknown lens in override")
        reasons = {s: "explicit lens override" for s in selected}
    groups = [[name for name in group if name in reasons] for group in GROUPS]
    groups = [group for group in groups if group]
    names = [name for group in groups for name in group]
    if args.mode == "sweep" or complete and lines < 150 and len(areas) == 1:
        groups = [names]
    eligible, reason = outside(
        manifest, args.mode, lines, args.cross_check, args.subject
    )
    return dict(
        changed_lines=lines,
        areas=areas,
        lenses=[dict(name=n, reason=reasons[n]) for n in names],
        reviewers=len(groups),
        groups=groups,
        extra_round=lines > 500 or not complete,
        outside_reviewers=dict(eligible=eligible, reason=reason),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--mode", required=True, choices=("local", "pr", "sweep"))
    parser.add_argument("--cross-check", action="store_true")
    parser.add_argument("--subject", choices=SUBJECTS, action="append", default=[])
    parser.add_argument("--lenses", help="comma-separated lens override")
    args = parser.parse_args()
    try:
        manifest = json.loads((args.bundle / "manifest.json").read_text())
        result = plan(manifest, args)
        (args.bundle / "plan.json").write_text(json.dumps(result, indent=2) + "\n")
    except (OSError, KeyError, TypeError, ValueError) as err:
        parser.error(str(err))


if __name__ == "__main__":
    main()
