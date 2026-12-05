#!/usr/bin/env python3
"""Count a frozen replay using the blind scorer's explicit judgments."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re


def read(path):
    return json.loads(path.read_text())


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_case(case):
    schema = read(Path(__file__).with_name("cases.schema.json"))
    for arm in schema["oneOf"]:
        fields = arm["properties"]
        if case.get("type") != fields["type"]["const"]:
            continue
        require(set(case) == set(arm["required"]), "missing or unknown case fields")
        for key, spec in fields.items():
            value = case[key]
            if spec.get("type") == "string":
                require(isinstance(value, str) and value.strip(), "empty " + key)
                require(
                    not spec.get("pattern") or re.fullmatch(spec["pattern"], value),
                    "invalid " + key,
                )
            elif spec.get("type") == "integer":
                require(type(value) is int and value > 0, "invalid " + key)
            elif spec.get("type") == "array":
                require(
                    isinstance(value, list)
                    and value
                    and all(isinstance(p, str) and p.strip() for p in value)
                    and len(set(value)) == len(value),
                    "invalid " + key,
                )
        return
    raise ValueError("unknown case type")


def score(cases, reviews, judgments):
    require(
        isinstance(judgments.get("scorer"), str) and judgments["scorer"].strip(),
        "missing scorer identity",
    )
    detect = Counter(DETECTED=0, PARTIAL=0, MISSED=0)
    controls = Counter(valid=0, false=0, unresolved=0)
    suppress = Counter(SUPPRESSED=0, FALSE_POSITIVE=0, empty=0)
    excluded, reasons = Counter(), Counter()
    seen = set()
    failed = unresolved = accepted = detects = 0
    results = []
    ratings = judgments["cases"]
    for case in cases:
        if "excluded" in case:
            require(
                isinstance(case["excluded"], str) and case["excluded"].strip(),
                "missing exclusion reason",
            )
            excluded[case["excluded"]] += 1
            continue
        check_case(case)
        key = case["case_id"]
        require(key not in seen, "duplicate case " + key)
        seen.add(key)
        accepted += 1
        detects += int(case["type"] == "detect")
        review = reviews.get(key)
        # Only a missing review or a failed field is a failed run; anything
        # else has to be a whole review.
        if review is None or (isinstance(review, dict) and review.get("failed")):
            failed += 1
            results.append({"case_id": key, "outcome": "failed"})
            continue
        require(isinstance(review, dict), "invalid review")
        require(
            isinstance(review.get("model"), str) and review["model"].strip(),
            "missing review model",
        )
        require(
            review.get("mode") in ("historical", "comparison"), "missing replay mode"
        )
        require(
            isinstance(review.get("kit_fingerprint"), str)
            and re.fullmatch(r"[a-f0-9]{16}", review["kit_fingerprint"]),
            "missing kit fingerprint",
        )
        provenance = {
            field: review[field] for field in ("model", "mode", "kit_fingerprint")
        }
        labels = {}
        for name, prefix in (("findings", "F"), ("dismissed", "D")):
            require(isinstance(review.get(name), list), "missing numbered " + name)
            labels[prefix] = {prefix + str(i + 1) for i in range(len(review[name]))}
        # With no findings, a control or a suppress case has nothing to
        # adjudicate.
        empty = case["type"] in ("control", "suppress") and not labels["F"]
        rating = ratings.get(key, {} if empty else None)
        if rating is None:
            unresolved += 1
            results.append({"case_id": key, "outcome": "unresolved", **provenance})
            continue
        if case["type"] == "suppress":
            # The scorer lists the findings that repeat the refuted claim.
            raised = rating.get("raised", [] if empty else None)
            if raised is None:
                unresolved += 1
                results.append({"case_id": key, "outcome": "unresolved", **provenance})
                continue
            require(
                isinstance(raised, list) and set(raised) <= labels["F"],
                "suppress needs the findings that repeat the refuted claim",
            )
            suppress["FALSE_POSITIVE" if raised else "SUPPRESSED"] += 1
            suppress["empty"] += int(not labels["F"])
        elif case["type"] == "control":
            require(
                set(rating) == labels["F"]
                and all(v in controls for v in rating.values()),
                "control needs one judgment per finding",
            )
            controls.update(rating.values())
            unresolved += int("unresolved" in rating.values())
        else:
            # A judgment with no verdict yet was never adjudicated.
            verdict = rating.get("verdict")
            if verdict is None:
                unresolved += 1
                results.append({"case_id": key, "outcome": "unresolved", **provenance})
                continue
            require(verdict in detect, "invalid detect verdict")
            items = rating.get("items", [])
            require(
                isinstance(items, list)
                and all(i in labels["F"] | labels["D"] for i in items),
                "unknown numbered item",
            )
            if verdict == "MISSED":
                reason = rating.get("miss_reason")
                require(
                    reason
                    in ("not_raised", "wrongly_dismissed", "preexisting_filtered"),
                    "missing miss reason",
                )
                require(
                    reason != "wrongly_dismissed" or labels["D"].intersection(items),
                    "missing dismissal",
                )
                require(
                    reason != "not_raised" or not items,
                    "a not_raised miss names no item",
                )
                reasons[reason] += 1
            else:
                require(labels["F"].intersection(items), "detection needs a finding")
            detect[verdict] += 1
        results.append({"case_id": key, "judgment": rating, **provenance})
    require(
        set(ratings) <= seen and set(reviews) <= seen,
        "unknown case ID in reviews or judgments",
    )
    return dict(
        label="small replay run" if detects < 20 else "replay run",
        scorer=judgments["scorer"],
        accepted=accepted,
        excluded=dict(excluded),
        failed=failed,
        unresolved=unresolved,
        detect=detect,
        controls=controls,
        suppress=suppress,
        miss_reasons=reasons,
        cases=results,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("cases", "reviews", "human"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--second-rater", type=Path)
    args = parser.parse_args()
    cases, reviews = read(args.cases), read(args.reviews)
    result = score(cases, reviews, read(args.human))
    if args.second_rater:
        result["second_rater"] = score(cases, reviews, read(args.second_rater))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
