"""The problem bank: where it lives, what it holds, and reading it back."""

from __future__ import annotations

import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


SOURCE = ROOT / "problem-bank" / "problems.json"


JUDGE_SOURCE = ROOT / "problem-bank" / "judges.json"


# The exercise a candidate is actually given. A candidate shown the practice
# problem as published recognises it and recites an answer, which is not what an
# interview measures, so the page carries a scenario written around the same
# contract and the source title, wording and constraints stay on the server.
VARIANT_SOURCE = ROOT / "problem-bank" / "variants.json"


# Solution notes for the report reviewer, with the license they came under.
GUIDE_SOURCE = ROOT / "problem-bank" / "guides.json"


# One file per problem, fetched on demand, rather than one module holding all
# 150. Two reasons, and the second is the important one:
#
#   - A candidate downloaded 288 KB of statements and 215 KB of judges to work
#     on one problem, parsed as JavaScript source rather than as JSON.
#   - The judge holds the expected output of every test case. Shipping all of
#     them handed a candidate the answers to the other 149 problems along with
#     their own. Their own is still there, because the runner is in the browser;
#     this bounds the exposure rather than closing it. See the note on
#     `apply_test_results` in src/agent.rs for where that boundary is drawn.
OUTPUT_DIR = ROOT / "web" / "problems"


JUDGE_OUTPUT_DIR = ROOT / "web" / "judges"


PAGE_MAP_OUTPUT = ROOT / "web" / "problem-pages.json"


# The exercise a link naming nothing the bank has opens, `DEFAULT_PROBLEM_ID` in
# src/agent/problems.rs. Marked in the page map rather than written into the
# loader, which every page serves: the loader would otherwise carry a published
# id on every load.
DEFAULT_PROBLEM_ID = "two-sum"


DIRS = (OUTPUT_DIR, JUDGE_OUTPUT_DIR)


RUST_TOPICS = ROOT / "src" / "agent" / "problem_topics.rs"


RUST_VARIANTS = ROOT / "src" / "agent" / "problem_variants.rs"


RUST_GUIDES = ROOT / "src" / "agent" / "problem_guides.rs"

RUST_RUBRICS = ROOT / "src" / "agent" / "problem_rubrics.rs"

RUST_PROBES = ROOT / "src" / "agent" / "problem_probes.rs"

RUST_CASES = ROOT / "src" / "agent" / "problem_cases.rs"


REACTO_STAGES = ("repeat", "example", "algorithm", "coding", "test", "optimizations")


NEUTRAL_DIRECTIONS = {
    "repeat": "Ask the candidate to restate the inputs, outputs, constraints, and ambiguities.",
    "example": "Ask the candidate to choose and trace an ordinary example and a boundary case.",
    "algorithm": "Ask for the candidate's approach, correctness argument, and complexity.",
    "coding": "Ask the candidate to implement their stated approach and explain major decisions.",
    "test": "Ask the candidate to predict useful cases and expected results before running them.",
    "optimizations": "Ask for complexity, an uncovered edge case, and a justified optimization or cleanup.",
}


# No competencies: they are the topic tags, and "Dynamic Programming" beside
# the problem names the technique before the candidate has said a word.
PUBLIC_METADATA_KEYS = {
    "difficulty",
    "reactoStages",
    "followUpDirections",
}


VARIANT_KEYS = {
    "title",
    "brief",
    "contract",
    "examples",
    "clarifications",
    "followUps",
    "hints",
}


MANIFEST = ROOT / "scripts" / "top-interview-150.json"


CACHE = ROOT / "problem-bank" / "leetcode"


ENDPOINT = "https://leetcode.com/graphql"


LIST_ENDPOINT = "https://leetcode.com/api/problems/all/"


STUDY_PLAN_QUERY = """
query studyPlanV2Detail($planSlug: String!) {
  studyPlanV2Detail(planSlug: $planSlug) {
    planSubGroups {
      name
      questions {
        titleSlug
      }
    }
  }
}"""


DETAIL_QUERY = """
query questionData($titleSlug: String!) {
  question(titleSlug: $titleSlug) {
    questionFrontendId
    difficulty
    isPaidOnly
    codeSnippets {
      langSlug
      code
    }
    exampleTestcases
    metaData
  }
}"""


def named(value: object) -> bool:
    """True when a GraphQL field arrived as a usable, non-blank string."""
    return isinstance(value, str) and bool(value.strip())


def field(value: object, key: str) -> object:
    """One level into a GraphQL object, or None when the shape is wrong.

    A plain `.get` assumes every level really is an object. When one is not,
    the caller gets an AttributeError from deep inside a comprehension instead
    of the RuntimeError its guards were written to raise.
    """
    return value.get(key) if isinstance(value, dict) else None


def listed(value: object, key: str) -> list:
    """A list-valued GraphQL field, or empty when it is anything else.

    `field` alone is not enough for the two keys that get iterated: a scalar
    there means `for x in 5`, which is a TypeError raised from inside a
    comprehension rather than the guard the caller documented. Empty is the
    same answer null already gave, so a wrong-typed field fails the slug checks
    below rather than inventing a third behaviour.
    """
    found = field(value, key)
    return found if isinstance(found, list) else []


def refuse_constant(name: str) -> None:
    raise ValueError(f"{name} is not a finite number")


# The largest integer CodeTrial's reader accepts, just under the largest double:
# serde_json scales the first 20 digits by a power of ten, and one more here
# overflows. tests/unit/tasks/package.rs fails if a new release moves it.
LARGEST_INTEGER = 17976931348623156225 * 10**289 - 1


def refusing_past_double(convert, largest):
    """`convert`, refusing a number past `largest`. Python would read it as
    infinity or keep it whole; CodeTrial's reader refuses the file."""

    def read(digits: str) -> int | float:
        try:
            value = convert(digits)
        except ValueError:  # int() refuses a literal past 4300 digits
            value = float("inf")
        if abs(value) > largest:
            shown = digits if len(digits) <= 24 else f"{digits[:20]}..."
            raise ValueError(f"{shown} is too large for a number")
        return value

    return read


def parse_json(text: str | bytes) -> object:
    return json.loads(
        text,
        parse_constant=refuse_constant,
        parse_float=refusing_past_double(float, sys.float_info.max),
        parse_int=refusing_past_double(int, LARGEST_INTEGER),
    )


class UnreadableJson(ValueError):
    """A file `read_json` refused; the message names it."""


def read_json(path: Path) -> object:
    try:
        return parse_json(path.read_text())
    except ValueError as error:
        raise UnreadableJson(f"{path}: {error}") from None


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{json.dumps(value, indent=2)}\n")


def repeated(items: list) -> list:
    return sorted({item for item in items if items.count(item) > 1})


# An entry that declares no origin was imported, and the default is applied
# here alone: spelling it at each reader is how two of them came to disagree
# about an entry missing the key.
DEFAULT_ORIGIN = "leetcode"


ORIGINS = (DEFAULT_ORIGIN, "original")


def origin_of(problem: dict) -> str:
    return problem.get("origin", DEFAULT_ORIGIN)


def is_imported(problem: dict) -> bool:
    return origin_of(problem) == DEFAULT_ORIGIN


def invalid_origins(problems: object) -> list[str]:
    """Problem ids whose origin is neither imported nor authored here."""
    if not isinstance(problems, list):
        return []
    invalid = []
    for problem in problems:
        if not isinstance(problem, dict):
            invalid.append("?")
        elif origin_of(problem) not in ORIGINS:
            # Stringified because a malformed bank can carry a non-string id,
            # and sorting those against the others raises rather than reporting
            # the invalid origins this exists to name.
            invalid.append(str(problem.get("id", "?")))
    return sorted(invalid)


def require_valid_origins(problems: object) -> None:
    """The guard every reader of the bank owes before it trusts an origin."""
    invalid = invalid_origins(problems)
    if invalid:
        raise RuntimeError(f"problem bank has invalid origins: {invalid}")


def imported_ids(problems: list[dict]) -> set[str]:
    """Ids of the entries that came from the published set."""
    return {problem["id"] for problem in problems if is_imported(problem)}


# Which judge argType a LeetCode metaData type needs, derived from the entries
# already in judges.json. `Node` is deliberately absent: the same name covers
# graph nodes, next-pointer trees, random-pointer lists and quad trees, and only
# the statement says which, so a scaffold that guessed would be worse than one
# that says it does not know.
ARG_TYPES = {
    "ListNode": "linkedList",
    "ListNode[]": "linkedListArray",
    "TreeNode": "binaryTree",
}


# LeetCode's language slug for each language this repo ships a starter for.
STARTER_LANGS = {
    "python": "python3",
    "javascript": "javascript",
    "c": "c",
    "cpp": "cpp",
    "java": "java",
}


def validated_problems(source: Path = SOURCE) -> list[dict]:
    problems = validated_problem_data(read_json(source))
    # Catalog entries have distinct source numbers; instructor task copies do not.
    seen_numbers: set[int] = set()
    for problem in problems:
        if "number" not in problem:
            if is_imported(problem):
                raise RuntimeError(
                    f"{problem['id']}: an imported problem needs its LeetCode number"
                )
            continue
        number = problem["number"]
        if number in seen_numbers:
            raise RuntimeError(f"{problem['id']}: duplicate number {number}")
        seen_numbers.add(number)
    return problems


def validated_problem_data(problems: object, lobby_links: bool = True) -> list[dict]:
    if not isinstance(problems, list):
        raise RuntimeError("problem bank must be a JSON array")
    require_valid_origins(problems)
    seen: set[str] = set()
    for problem in problems:
        problem_id = problem.get("id") if isinstance(problem, dict) else None
        if not named(problem_id) or problem_id in seen:
            raise RuntimeError(f"missing or duplicate problem id: {problem_id!r}")
        seen.add(problem_id)
        origin = origin_of(problem)
        if "number" in problem:
            if origin == "original":
                raise RuntimeError(
                    f"{problem_id}: original exercises cannot have a number"
                )
            num = problem["number"]
            if type(num) is not int or num <= 0:
                raise RuntimeError(f"{problem_id}: number must be a positive integer")
        if origin == "original" and ("title" in problem or "examples" in problem):
            raise RuntimeError(
                f"{problem_id}: an original problem has no published title or examples"
            )
        if origin == "leetcode" and not named(problem.get("title")):
            raise RuntimeError(
                f"{problem_id}: an imported problem needs its published title"
            )
        # Checked here rather than left to `published_cases`, which indexes
        # `examples` directly: a missing one arrived as a KeyError from inside
        # generation instead of as the bank error this function exists to give.
        if origin == "leetcode" and not isinstance(problem.get("examples"), list):
            raise RuntimeError(
                f"{problem_id}: an imported problem needs its published examples"
            )
        for field_name in ("summary", "optimal", "pitfalls"):
            if not named(problem.get(field_name)):
                raise RuntimeError(f"{problem_id}: missing rubric {field_name}")
        if problem.get("difficulty") not in {"Easy", "Medium", "Hard"}:
            raise RuntimeError(f"{problem_id}: unknown difficulty")
        topics = problem.get("topics")
        if not isinstance(topics, list) or not 1 <= len(topics) <= 8:
            raise RuntimeError(f"{problem_id}: topics must contain 1..8 values")
        cleaned = [topic.strip() for topic in topics if named(topic)]
        if len(cleaned) != len(topics) or len(set(cleaned)) != len(cleaned):
            raise RuntimeError(f"{problem_id}: topics must be non-empty and unique")
    if not lobby_links:
        return problems
    # Exactly one level up, so the lobby can offer a sequel as the next step
    # without ever skipping Medium on the way from Easy to Hard.
    levels = {"Easy": 0, "Medium": 1, "Hard": 2}
    by_id = {problem["id"]: problem for problem in problems}
    for problem in problems:
        # A list or object here would raise TypeError from the lookup instead
        # of the refusal below, which is the one that names the problem.
        named_sequel = problem.get("sequel")
        sequel = by_id.get(named_sequel) if isinstance(named_sequel, str) else None
        if "sequel" in problem and (
            sequel is None
            or levels[sequel["difficulty"]] != levels[problem["difficulty"]] + 1
        ):
            raise RuntimeError(
                f"{problem['id']}: sequel must name a problem one level harder"
            )
        # The same level, so the lobby can offer a sibling after a report
        # without turning a second try at one idea into a harder problem.
        named_sibling = problem.get("sibling")
        sibling = by_id.get(named_sibling) if isinstance(named_sibling, str) else None
        if "sibling" in problem and (
            sibling is None
            or sibling is problem
            or sibling["difficulty"] != problem["difficulty"]
        ):
            raise RuntimeError(
                f"{problem['id']}: sibling must name another problem at the same level"
            )
        # Both ways, so the lobby offers each of a pair from the other and an
        # edit to one side cannot leave the other offering nothing.
        if sibling is not None and sibling.get("sibling") != problem["id"]:
            raise RuntimeError(f"{problem['id']}: sibling must name this problem back")
    return problems


def public_metadata(problem: dict) -> dict:
    return {
        "difficulty": problem["difficulty"],
        "reactoStages": list(REACTO_STAGES),
        "followUpDirections": [
            {"stage": stage, "direction": NEUTRAL_DIRECTIONS[stage]}
            for stage in REACTO_STAGES
        ],
    }


def compact(value: object) -> str:
    return json.dumps(value, separators=(",", ":"))
