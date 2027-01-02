import importlib.util
import io
import json
import re
import tempfile
import unittest
from contextlib import contextmanager, redirect_stderr
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "gen_problems", ROOT / "scripts/gen-problems.py"
)
GEN = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(GEN)

from problem_bank.bank import validated_problem_data  # noqa: E402
from problem_bank.references import case_arguments  # noqa: E402
from problem_bank.rules import (  # noqa: E402
    bound_placements,
    has_boundary_case,
    unread_bounds,
)

CARDS_SPEC = importlib.util.spec_from_file_location(
    "gen_problem_cards", ROOT / "scripts/gen-problem-cards.py"
)
CARDS = importlib.util.module_from_spec(CARDS_SPEC)
assert CARDS_SPEC.loader
CARDS_SPEC.loader.exec_module(CARDS)


def original_problem(problem_id, difficulty, **extra):
    return {
        "id": problem_id,
        "origin": "original",
        "difficulty": difficulty,
        "topics": ["Array"],
        "summary": "Summary.",
        "optimal": "Optimal.",
        "pitfalls": "Pitfalls.",
        **extra,
    }


class ProblemMetadataGeneratorTests(unittest.TestCase):
    def test_invalid_origin_types_are_reported(self):
        self.assertEqual(GEN.invalid_origins([{"id": "bad", "origin": []}]), ["bad"])

    def test_an_original_problem_outside_the_plan_is_accepted(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(
                json.dumps(
                    [{"id": "imported"}, {"id": "original", "origin": "original"}]
                )
            )
            GEN.check_plan_slugs(["imported"], path)

    def test_an_unmarked_problem_outside_the_plan_is_refused(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([{"id": "imported"}, {"id": "extra"}]))
            with self.assertRaisesRegex(RuntimeError, "plan drops"):
                GEN.check_plan_slugs(["imported"], path)

    def test_an_original_problem_has_no_published_fields(self):
        original = {
            "id": "ring-buffer",
            "origin": "original",
            "difficulty": "Medium",
            "topics": ["Design"],
            "summary": "Store bounded values.",
            "optimal": "Use a circular array.",
            "pitfalls": "Do not overwrite the wrong end.",
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([original]))
            self.assertEqual(GEN.validated_problems(path), [original])
            path.write_text(json.dumps([{**original, "title": "Ring Buffer"}]))
            with self.assertRaisesRegex(RuntimeError, "no published title"):
                GEN.validated_problems(path)

    def test_an_original_problem_omits_candidate_source(self):
        entry = {
            "problem": {"origin": "original", "difficulty": "Easy", "starterCode": {}},
            "variant": {"title": "Ring Desk", "brief": []},
            "examples": [],
        }
        self.assertNotIn("source", GEN.candidate_problem(entry))

    def test_rejects_duplicate_ids_and_invalid_topic_lists(self):
        valid = {"id": "one", "difficulty": "Easy", "topics": ["Array"]}
        for problems in (
            [valid, valid],
            [{**valid, "topics": []}],
            [{**valid, "topics": ["Array", "Array"]}],
            [{**valid, "difficulty": "Extreme"}],
        ):
            # Handed in by path: the gate runs these cases on a thread pool.
            with tempfile.TemporaryDirectory() as temporary:
                path = Path(temporary) / "problems.json"
                path.write_text(json.dumps(problems))
                with self.assertRaises(RuntimeError):
                    GEN.validated_problems(path)

    def test_catalog_rejects_duplicate_problem_numbers(self):
        problems = json.loads(GEN.SOURCE.read_text())[:2]
        for problem in problems:
            problem.pop("sequel", None)
            problem.pop("sibling", None)
        problems[1]["number"] = problems[0]["number"]
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps(problems))
            with self.assertRaisesRegex(RuntimeError, "duplicate number"):
                GEN.validated_problems(path)

    def test_imported_catalog_problem_requires_a_number(self):
        problem = dict(
            next(
                row
                for row in json.loads(GEN.SOURCE.read_text())
                if GEN.is_imported(row)
            )
        )
        problem.pop("number")
        problem.pop("sequel", None)
        problem.pop("sibling", None)
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([problem]))
            with self.assertRaisesRegex(
                RuntimeError, "an imported problem needs its LeetCode number"
            ):
                GEN.validated_problems(path)

    def test_original_problem_rejects_a_number(self):
        problem = {
            "id": "original-number",
            "origin": "original",
            "number": 20,
            "difficulty": "Easy",
            "topics": ["Array"],
            "summary": "Practice a custom exercise.",
            "optimal": "Scan the input.",
            "pitfalls": "Handle empty input.",
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([problem]))
            with self.assertRaisesRegex(
                RuntimeError, "original exercises cannot have a number"
            ):
                GEN.validated_problems(path)

    def test_a_sequel_names_a_problem_exactly_one_level_harder(self):
        easy = original_problem("easy", "Easy", sequel="medium")
        medium = original_problem("medium", "Medium", sequel="hard")
        hard = original_problem("hard", "Hard")
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([easy, medium, hard]))
            self.assertEqual(GEN.validated_problems(path), [easy, medium, hard])
            for problems in (
                [{**easy, "sequel": "missing"}, medium, hard],
                [{**easy, "sequel": "hard"}, medium, hard],
                [{**medium, "sequel": "easy"}, easy, hard],
                [{**hard, "sequel": "easy"}, easy, medium],
                [{**easy, "sequel": "easy"}, medium, hard],
                # Not a name at all: refused the same way, not by a TypeError.
                [{**easy, "sequel": ["medium"]}, medium, hard],
                [{**easy, "sequel": {"id": "medium"}}, medium, hard],
                [{**easy, "sequel": None}, medium, hard],
            ):
                path.write_text(json.dumps(problems))
                with self.assertRaisesRegex(RuntimeError, "one level harder"):
                    GEN.validated_problems(path)

    def test_a_sibling_names_another_problem_at_the_same_level(self):
        first = original_problem("first", "Easy", sibling="second")
        second = original_problem("second", "Easy", sibling="first")
        harder = original_problem("harder", "Medium")
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "problems.json"
            path.write_text(json.dumps([first, second, harder]))
            self.assertEqual(GEN.validated_problems(path), [first, second, harder])
            for problems in (
                [{**first, "sibling": "missing"}, second, harder],
                [{**first, "sibling": "harder"}, second, harder],
                [{**first, "sibling": "first"}, second, harder],
                # Not a name at all: refused the same way, not by a TypeError.
                [{**first, "sibling": ["second"]}, second, harder],
                [{**first, "sibling": None}, second, harder],
            ):
                path.write_text(json.dumps(problems))
                with self.assertRaisesRegex(RuntimeError, "at the same level"):
                    GEN.validated_problems(path)
            # A one-way link: `first` names `third`, which names nothing back.
            third = original_problem("third", "Easy")
            # Only that link is broken, so the refusal has to come from it.
            path.write_text(json.dumps([{**first, "sibling": "third"}, third]))
            with self.assertRaisesRegex(
                RuntimeError, "^first: sibling must name this problem back"
            ):
                GEN.validated_problems(path)

    def test_legacy_imported_task_keeps_its_bare_source_title(self):
        fixture = json.loads(
            (ROOT / "tests/fixtures/task-mode/uncustomized.json").read_text()
        )
        problem = fixture["problem"]
        problem.pop("number")
        problems = validated_problem_data([problem], lobby_links=False)
        self.assertEqual(problems, [problem])
        public = GEN.candidate_problem(
            {
                "problem": problems[0],
                "variant": fixture["variant"],
                "examples": [],
            }
        )
        self.assertEqual(public["source"], problem["title"])

    def test_a_card_names_its_sequel_by_page_and_not_by_id(self):
        problems = [
            {"id": "two-sum", "difficulty": "Easy", "sequel": "two-sum-ii"},
            {"id": "two-sum-ii", "difficulty": "Medium"},
        ]
        pages = {
            "two-sum": {"page": "pair-match", "title": "Pair Match"},
            "two-sum-ii": {"page": "bundle-pair", "title": "Bundle Pair"},
        }
        block = CARDS.generated(problems, pages)
        self.assertIn(
            'data-problem="pair-match" data-difficulty="Easy" data-sequel="bundle-pair">',
            block,
        )
        self.assertIn('data-problem="bundle-pair" data-difficulty="Medium">', block)
        self.assertNotIn("two-sum", block)

    def test_a_card_names_its_sibling_by_page_and_not_by_id(self):
        problems = [
            {"id": "two-sum", "difficulty": "Easy", "sibling": "ransom-note"},
            {"id": "ransom-note", "difficulty": "Easy", "sibling": "two-sum"},
        ]
        pages = {
            "two-sum": {"page": "pair-match", "title": "Pair Match"},
            "ransom-note": {"page": "letter-tiles", "title": "Letter Tiles"},
        }
        block = CARDS.generated(problems, pages)
        self.assertIn(
            'data-problem="pair-match" data-difficulty="Easy" data-sibling="letter-tiles">',
            block,
        )
        self.assertIn(
            'data-problem="letter-tiles" data-difficulty="Easy" data-sibling="pair-match">',
            block,
        )
        self.assertNotIn("two-sum", block)
        self.assertNotIn("ransom-note", block)

    def test_rejects_invalid_numbers(self):
        truly_valid = {
            "id": "one",
            "title": "One Title",
            "examples": [],
            "summary": "sum",
            "optimal": "opt",
            "pitfalls": "pit",
            "difficulty": "Easy",
            "topics": ["Array"],
        }
        for bad_problem in (
            {**truly_valid, "number": -1},
            {**truly_valid, "number": 0},
            {**truly_valid, "number": True},
            {**truly_valid, "number": "20"},
        ):
            with tempfile.TemporaryDirectory() as temporary:
                path = Path(temporary) / "problems.json"
                path.write_text(json.dumps([bad_problem]))
                with self.assertRaisesRegex(RuntimeError, "positive integer"):
                    GEN.validated_problems(path)

    def test_public_projection_has_a_closed_schema_and_ordered_stages(self):
        problem = {
            "id": "one",
            "difficulty": "Medium",
            "topics": ["Dynamic Programming"],
        }
        metadata = GEN.public_metadata(problem)
        self.assertEqual(set(metadata), GEN.PUBLIC_METADATA_KEYS)
        self.assertNotIn("Dynamic Programming", json.dumps(metadata))
        self.assertEqual(metadata["reactoStages"], list(GEN.REACTO_STAGES))
        self.assertEqual(
            [item["stage"] for item in metadata["followUpDirections"]],
            list(GEN.REACTO_STAGES),
        )
        serialized = json.dumps(metadata).lower()
        for forbidden in ("optimal", "pitfall", "hintladder", "expecteddiscussion"):
            self.assertNotIn(forbidden, serialized)

    def test_generated_categories_maps_study_plan_and_original_fallbacks(self):
        problems = [
            {
                "id": "climbing-stairs",
                "difficulty": "Easy",
                "topics": ["Math", "Dynamic Programming"],
            },
            {
                "id": "fixed-capacity-ring-buffer",
                "origin": "original",
                "difficulty": "Medium",
                "topics": ["Array", "Design"],
            },
        ]
        pages = {
            "climbing-stairs": {"page": "step-ways", "title": "Step Ways"},
            "fixed-capacity-ring-buffer": {
                "page": "bounded-event-queue",
                "title": "Bounded Event Queue",
            },
        }
        manifest = {
            "sections": [{"topic": "1D DP", "slugs": ["climbing-stairs"]}],
        }
        self.assertEqual(
            json.loads(CARDS.generated_categories(problems, pages, manifest)),
            {
                "step-ways": "1D DP",
                "bounded-event-queue": "Design",
            },
        )
        self.assertEqual(CARDS.main(["--check"]), 0)
        with tempfile.TemporaryDirectory() as temporary:
            stale = Path(temporary) / "problem-categories.json"
            stale.write_text("{}\n", encoding="utf-8")
            stderr = io.StringIO()
            self.assertEqual(
                CARDS.main(["--check"], category_map=stale, stderr=stderr), 1
            )
            self.assertIn("web/problem-categories.json", stderr.getvalue())

    def test_only_an_unreadable_file_is_reported_without_a_traceback(self):
        judges = json.loads(GEN.JUDGE_SOURCE.read_text())
        judges["linked-list-cycle"]["cyclePosParam"] = 9
        argv = patch("sys.argv", ["gen-problems.py", "--check"])
        with tempfile.TemporaryDirectory() as temporary, argv:
            bank = Path(temporary) / "bank.json"
            bank.write_text('{"expected": NaN}')
            for source in ("emit.JUDGE_SOURCE", "fetch.MANIFEST"):
                stderr = io.StringIO()
                with patch(f"problem_bank.{source}", bank), redirect_stderr(stderr):
                    self.assertEqual(GEN.main(), 1)
                line = f"{bank}: NaN is not a finite number\n"
                self.assertEqual(stderr.getvalue(), line)
            # A rule's own ValueError names no file.
            bank.write_text(json.dumps(judges))
            with patch("problem_bank.emit.JUDGE_SOURCE", bank):
                with self.assertRaisesRegex(ValueError, "^invalid judge parameter"):
                    GEN.main()

    def test_scaffold_preserves_problem_number(self):
        detail = {
            "questionFrontendId": "20",
            "metaData": json.dumps(
                {"name": "solve", "params": [], "return": {"type": "integer"}}
            ),
            "codeSnippets": [],
            "difficulty": "Easy",
            "exampleTestcases": "",
        }
        problem, _ = GEN.scaffold_entries(
            "valid-parentheses", "Valid Parentheses", detail
        )
        self.assertEqual(problem["number"], 20)
        self.assertIs(type(problem["number"]), int)

    def test_scaffold_rejects_missing_or_invalid_problem_number(self):
        detail = {
            "metaData": json.dumps(
                {"name": "solve", "params": [], "return": {"type": "integer"}}
            ),
            "codeSnippets": [],
            "difficulty": "Easy",
            "exampleTestcases": "",
        }
        for extra in (
            {},
            {"questionFrontendId": None},
            {"questionFrontendId": "invalid"},
            {"questionFrontendId": "0"},
            {"questionFrontendId": "-1"},
        ):
            with self.subTest(extra=extra):
                with self.assertRaisesRegex(
                    RuntimeError, "valid-parentheses:.*questionFrontendId"
                ):
                    GEN.scaffold_entries(
                        "valid-parentheses",
                        "Valid Parentheses",
                        {**detail, **extra},
                    )


class VariantValidationTests(unittest.TestCase):
    """What stands between the published problem and the candidate's page."""

    problem = {
        "id": "coin-change",
        "title": "Coin Change",
        "number": 322,
        "difficulty": "Medium",
        "topics": ["Dynamic Programming"],
        "statement": ["Given coins and an amount, return the fewest coins."],
        "summary": "Return the fewest coins summing to amount, or -1.",
        "examples": [{"input": "coins = [1,2,5], amount = 11", "output": "3"}],
        "constraints": ["0 <= amount <= 10^4"],
        "optimal": "Bottom-up dynamic programming over coins and amount.",
        "pitfalls": "Forgetting that coins may overshoot the amount.",
        "starterCode": {
            "python": "class Solution:\n    def coinChange(self, coins, amount):\n        pass\n",
            "javascript": "function coinChange(coins, amount) {\n}\n",
            "c": "int coinChange(int* coins, int coinsSize, int amount) {\n}\n",
        },
    }
    judge = {
        "kind": "function",
        "entry": "coinChange",
        "checker": "exact",
        "paramNames": ["coins", "amount"],
        "cases": [
            {"label": "makes amount", "input": [[1, 2, 5], 11], "expected": 3},
            {"label": "coins overshoot", "input": [[5, 7], 1], "expected": -1},
        ],
    }
    variant = {
        "title": "Kiosk Token Payout",
        "entry": "fewestTokens",
        "parameters": {"coins": "tokens"},
        "brief": ["Implement fewestTokens(tokens, amount) for the kiosk."],
        "contract": "fewestTokens(tokens, amount) returns the fewest tokens summing to amount, or -1.",
        "examples": [{"case": 1}],
        "clarifications": [
            {"question": "Unlimited supply?", "answer": "Yes."},
            {"question": "Impossible amount?", "answer": "Return -1."},
            {"question": "How large?", "answer": "Up to 10^4."},
        ],
        "followUps": ["Limited counts?", "Return the tokens?"],
        "hints": ["Try 6 with 1, 3, 4.", "Smaller amounts first?", "What is zero?"],
    }

    def rejects(self, message, judge=None, **changes):
        variant = {**self.variant, **changes}
        with self.assertRaisesRegex(RuntimeError, message):
            GEN.validated_variant(self.problem, judge or self.judge, variant)

    def test_the_declared_names_replace_the_published_ones_everywhere_they_ship(self):
        posed = GEN.validated_variant(self.problem, self.judge, self.variant)
        self.assertEqual(posed["judge"]["entry"], "fewestTokens")
        self.assertEqual(posed["judge"]["paramNames"], ["tokens", "amount"])
        for code in posed["problem"]["starterCode"].values():
            self.assertIn("fewestTokens(", code)
            self.assertNotIn("coin", code.lower())
        # A label is read on every run, and only the declared words move in it.
        self.assertEqual(
            [case["label"] for case in posed["judge"]["cases"]],
            ["makes amount", "tokens overshoot"],
        )
        # The bank keeps what LeetCode publishes; only the posed copies move.
        self.assertEqual(self.judge["entry"], "coinChange")
        self.assertEqual(
            posed["examples"], [{"input": "tokens = [5,7], amount = 1", "output": "-1"}]
        )

    def test_a_judge_needs_five_cases_and_a_boundary_case(self):
        with self.assertRaisesRegex(RuntimeError, "at least five cases"):
            GEN.check_judge_case_coverage("coin-change", self.judge)

        cases = [
            {
                "label": f"case {number}",
                "input": [[number, number + 1], number],
                # The amount is the smaller coin, so one coin pays it. These
                # fixtures only feed the case-count and boundary checks, but a
                # wrong answer here reads as the rule for whoever copies them.
                "expected": 1,
            }
            for number in range(1, 5)
        ]
        accepted = {
            **self.judge,
            "paramTypes": ["integer[]", "integer"],
            "cases": [
                *cases,
                {"label": "zero amount", "input": [[1], 0], "expected": 0},
            ],
        }
        GEN.check_judge_case_coverage("coin-change", accepted)

        zero_in_numeric_array = {
            **accepted,
            "cases": cases
            + [
                {
                    "label": "zero denomination",
                    "input": [[0, 5], 3],
                    "expected": -1,
                }
            ],
        }
        GEN.check_judge_case_coverage("coin-change", zero_in_numeric_array)

        one_in_positive_scalar = {
            **accepted,
            "cases": cases
            + [
                {
                    "label": "one amount",
                    "input": [[2, 3], 1],
                    "expected": -1,
                }
            ],
        }
        GEN.check_judge_case_coverage("coin-change", one_in_positive_scalar)

        non_boundary_cases = [
            {
                "label": f"larger case {number}",
                "input": [[number, number + 1], number + 1],
                "expected": 1,
            }
            for number in range(2, 6)
        ]
        without_boundary = {
            **accepted,
            "cases": non_boundary_cases
            + [{"label": "another", "input": [[2, 3], 2], "expected": 1}],
        }
        with self.assertRaisesRegex(RuntimeError, "boundary case"):
            GEN.check_judge_case_coverage("coin-change", without_boundary)

    def test_every_tree_and_list_type_can_carry_the_boundary_case(self):
        for kind, small, large in (
            ("binaryTree", [1], [1, 2, 3]),
            ("nextTree", [1], [1, 2, 3]),
            ("TreeNode", [], [1, 2, 3]),
            ("linkedList", [1], [1, 2, 3]),
            ("ListNode", [], [1, 2, 3]),
            ("randomList", [[7, None]], [[7, None], [8, 0], [9, 1]]),
            ("Node", [[]], [[2], [1, 3], [2]]),
        ):
            for value, reaches in ((small, True), (large, False)):
                with self.subTest(kind=kind, value=value):
                    judge = {
                        "kind": "function",
                        "paramTypes": [kind],
                        "cases": [{"input": [value]}],
                    }
                    self.assertIs(has_boundary_case(judge), reaches)

    def test_c_starter_returning_through_return_size_needs_the_malloc_note(self):
        starter = {
            "starterCode": {
                "c": "int* fewestTokens(int* values, int* returnSize) { return 0; }"
            },
        }
        with self.assertRaisesRegex(RuntimeError, "coin-change"):
            GEN.check_c_return_size_ownership("coin-change", starter)
        starter["starterCode"]["c"] = (
            'const char* note = "malloced; caller calls free";\n'
            "int* fewestTokens(int* values, int* returnSize) { return 0; }"
        )
        with self.assertRaisesRegex(RuntimeError, "coin-change"):
            GEN.check_c_return_size_ownership("coin-change", starter)
        starter["starterCode"]["c"] = (
            "/* Returned array must be malloced; caller calls free(). */\n"
            "int* fewestTokens(int* values, int* returnSize) { return 0; }"
        )
        GEN.check_c_return_size_ownership("coin-change", starter)

    def test_case_gap_list_rejects_new_and_stale_exceptions(self):
        with tempfile.TemporaryDirectory() as temporary:
            gaps = Path(temporary) / "judge-case-gaps.txt"
            gaps.write_text("# GAPS: 0\n")
            with patch.dict(
                GEN.check_judge_case_gaps.__globals__, {"JUDGE_CASE_GAPS_SOURCE": gaps}
            ):
                with self.assertRaisesRegex(RuntimeError, "at least five cases"):
                    GEN.check_judge_case_gaps({"coin-change": self.judge})

            gaps.write_text("# GAPS: 1\ncoin-change\n")
            accepted = {
                **self.judge,
                "paramTypes": ["integer[]", "integer"],
                "cases": [
                    {
                        "label": f"case {number}",
                        "input": [[number, number + 1], number],
                        "expected": number,
                    }
                    for number in range(1, 5)
                ]
                + [{"label": "zero amount", "input": [[1], 0], "expected": 0}],
            }
            with patch.dict(
                GEN.check_judge_case_gaps.__globals__, {"JUDGE_CASE_GAPS_SOURCE": gaps}
            ):
                with self.assertRaisesRegex(RuntimeError, "now passes"):
                    GEN.check_judge_case_gaps({"coin-change": accepted})

    def check_bound(self, constraint, fields, arguments):
        """Check one case against one constraint.

        `arguments` are a function's, or a class's constructor's.
        """
        judge = {"kind": "function", **fields}
        given = arguments
        if judge["kind"] == "class":
            given = [["Judged", "next"], [arguments, []]]
        judge["cases"] = [{"label": "given", "input": given}]
        GEN.check_judge_case_bounds({"id": "p", "constraints": [constraint]}, judge)

    def test_a_case_below_a_stated_lower_bound_is_refused(self):
        number = {"paramNames": ["x"], "paramTypes": ["integer"]}
        text = {"paramNames": ["s"], "paramTypes": ["string"]}
        texts = {"paramNames": ["s", "t"], "paramTypes": ["string", "string"]}
        tree = {"paramNames": ["root"], "paramTypes": ["TreeNode"]}
        trees = {"paramNames": ["p", "q"], "paramTypes": ["TreeNode", "TreeNode"]}
        mixed = {
            "paramNames": ["nums", "root"],
            "paramTypes": ["integer[]", "TreeNode"],
        }
        node_list = {"paramNames": ["head"], "paramTypes": ["ListNode"]}
        lists = {"paramNames": ["a", "b"], "argTypes": ["linkedList", "linkedList"]}
        random_list = {"paramTypes": ["Node"], "argTypes": ["randomList"]}
        graph = {"paramTypes": ["Node"], "argTypes": ["graphNode"]}
        iterator = {"kind": "class", "constructorArgTypes": ["binaryTree"]}
        # (constraint, judge fields, accepted arguments, refused arguments)
        for constraint, fields, accepted, refused in (
            # A Python task package may leave a defaulted argument out; a null
            # count is below any bound.
            ("1 <= x <= 8", number, [[1], []], [[0], [None]]),
            ("1 <= x", number, [[1]], [[0]]),
            # A judge may name a parameter without typing it.
            ("1 <= x", {"paramNames": ["x"]}, [[1]], [[0]]),
            ("-200 <= x <= 200", number, [[-200]], [[-201]]),
            ("-10^9 <= x <= 10^9", number, [[-(10**9)]], [[-(10**9) - 1]]),
            ("-2^31 <= x", number, [[-(2**31)]], [[-(2**31) - 1]]),
            ("-3 * 10^4 <= x <= 3 * 10^4", number, [[-30000]], [[-30001]]),
            ("0 <= x <= 2^31 - 1", number, [[0]], [[-1]]),
            # A long chain that does not match is given up on at once.
            ("1 <= " + " <= ".join(["x, y"] * 40) + " !", number, [[0]], []),
            # Text past the bounds may allow a value below the minimum.
            ("1 <= x <= 8 or x == 0", number, [[0]], []),
            ("1 <= s.length <= 9", text, [["a"]], [[""], [None]]),
            # Every name in a chain is at least the minimum, not only the first.
            (
                "1 <= x <= s.length <= 9",
                {"paramNames": ["x", "s"], "paramTypes": ["integer", "string"]},
                [[1, "a"]],
                [[1, ""], [0, "a"]],
            ),
            # Each `<` in it puts the names after it one higher; `<=` does not.
            (
                "1 <= x < s.length <= 9",
                {"paramNames": ["x", "s"], "paramTypes": ["integer", "string"]},
                [[1, "ab"]],
                [[1, "a"], [0, "ab"]],
            ),
            (
                "0 <= x < y <= z < n",
                {"paramNames": ["x", "y", "z", "n"], "paramTypes": ["integer"] * 4},
                [[0, 1, 1, 2]],
                [[0, 0, 1, 2], [0, 1, 0, 2], [0, 1, 1, 1]],
            ),
            # Only a name known to be whole is one higher: reals may be less
            # than one apart, and a package may type them freely or not at all.
            (
                "0 <= x < y",
                {"paramNames": ["x", "y"], "paramTypes": ["float", "float"]},
                [[0, 0.5]],
                [[0, -0.5]],
            ),
            ("0 <= x < y", {"paramNames": ["x", "y"]}, [[0.25, 0.5]], [[0, -0.5]]),
            # A real beside the chain, or within it, leaves the whole names.
            (
                "1 <= k < nums.length",
                {
                    "paramNames": ["k", "nums", "rate"],
                    "paramTypes": ["integer", "integer[]", "double"],
                },
                [[1, [7, 8], 0.5]],
                [[1, [7], 0.5]],
            ),
            (
                "0 <= x < n, y <= m",
                {
                    "paramNames": ["x", "n", "y", "m"],
                    "paramTypes": ["double", "integer", "double", "integer"],
                },
                [[0, 1, 0.5, 1]],
                [[0, 0, 0.5, 1], [0, 1, 0.5, 0]],
            ),
            (
                "1 <= x <= number of nodes <= 9",
                {"paramNames": ["root", "x"], "paramTypes": ["TreeNode", "integer"]},
                [[[1], 1]],
                [[[], 1], [[1], 0]],
            ),
            (
                "1 <= s.length, t.length <= 9",
                texts,
                [["a", "b"]],
                [["", "b"], ["a", ""]],
            ),
            ("1 <= s1.length", {"paramNames": ["s1"]}, [["a"]], [[""]]),
            (
                "1 <= word1.length, word2.length, x <= 9",
                {
                    "paramNames": ["word1", "word2", "x"],
                    "paramTypes": ["string", "string", "integer"],
                },
                [["a", "b", 1]],
                [["", "b", 1], ["a", "", 1], ["a", "b", 0]],
            ),
            # An element is not read, and an empty array has none to raise what
            # follows; the name beside it is held to the bound.
            (
                "-10 <= nums[i], nums[j], x <= 10",
                {"paramNames": ["nums", "x"], "paramTypes": ["integer[]", "integer"]},
                [[[-11], -10], [[], -10]],
                [[[], -11]],
            ),
            (
                "0 <= x, rows[i][0], rows[i][1] <= 9",
                {"paramNames": ["rows", "x"], "paramTypes": ["integer[][]", "integer"]},
                [[[[-1, -1]], 0]],
                [[[], -1]],
            ),
            (
                "0 <= x < nums[i].length, y <= z",
                {
                    "paramNames": ["nums", "x", "y", "z"],
                    "paramTypes": ["string[]", "integer", "double", "integer"],
                },
                [[[], 0, 0.5, 0]],
                [[[], 0, 0.5, -1]],
            ),
            (
                "0 <= nums[i] < n",
                {"paramNames": ["nums", "n"], "paramTypes": ["integer[]", "integer"]},
                [[[], 0]],
                [],
            ),
            (
                "1 <= x < number of nodes",
                {"paramNames": ["root", "x"], "paramTypes": ["TreeNode", "integer"]},
                [[[1, 2], 1]],
                [[[1], 1]],
            ),
            (
                "1 <= x < list length",
                {"paramNames": ["head", "x"], "paramTypes": ["ListNode", "integer"]},
                [[[1, 2], 1]],
                [[[1], 1]],
            ),
            # Only what the runners build counts: nothing under a null parent.
            ("1 <= number of nodes <= 9", tree, [[[1]]], [[[]], [[None]], [[None, 1]]]),
            (
                "2 <= number of nodes",
                mixed,
                [[[], [1, None, 2]]],
                [[[1, 2], [1, None, None, 2]]],
            ),
            # A null array or tree is empty, which a minimum of zero allows.
            ("0 <= number of nodes", tree, [[None]], []),
            ("0 <= s.length", text, [[None]], []),
            # 2 has no children, so 4 and 5 are both under 3: five nodes.
            ("5 <= number of nodes", tree, [[[1, 2, 3, None, None, 4, 5]]], []),
            ("6 <= number of nodes", tree, [], [[[1, 2, 3, None, None, 4, 5]]]),
            # Over two trees the count could be either one's, or their sum.
            ("1 <= number of nodes", trees, [[[1], []]], []),
            # `paramTypes` may be absent, and a codec wins over it.
            ("1 <= number of nodes", {"argTypes": ["binaryTree"]}, [[[1]]], [[[]]]),
            (
                "2 <= number of nodes",
                {
                    **mixed,
                    "argTypes": [None, "nextTree"],
                    "paramTypes": ["integer[]", "integer[]"],
                },
                [[[], [1, 2]]],
                [[[], [1, None, None, 2]]],
            ),
            ("1 <= number of nodes", node_list, [[[1]]], [[[]]]),
            ("1 <= number of nodes", random_list, [[[[7, None]]]], [[[]]]),
            ("1 <= number of nodes", graph, [[[[]]]], [[[]], [None]]),
            ("1 <= list length <= 9", lists, [[[1], [2]]], [[[], [2]], [[1], []]]),
            # A tree or a graph is no list.
            ("1 <= list length <= 9", tree, [[[]]], []),
            ("1 <= list length <= 9", graph, [[[]]], []),
            # A class's values are its constructor's; `paramNames` and
            # `paramTypes` describe a method.
            (
                "1 <= number of nodes",
                {**iterator, "paramTypes": ["integer"]},
                [[[1]]],
                [[[]]],
            ),
            (
                "1 <= number of nodes",
                {"kind": "class", "paramTypes": ["TreeNode"]},
                [[[]]],
                [],
            ),
            ("10 <= key <= 100", {"kind": "class", "paramNames": ["key"]}, [[1]], []),
        ):
            for arguments in accepted:
                with self.subTest(constraint, accepted=arguments, fields=fields):
                    self.check_bound(constraint, fields, arguments)
            for arguments in refused:
                with (
                    self.subTest(constraint, refused=arguments, fields=fields),
                    self.assertRaisesRegex(
                        RuntimeError,
                        re.escape(f"p: case 'given' is below {constraint!r}"),
                    ),
                ):
                    self.check_bound(constraint, fields, arguments)
        # A value of the wrong shape is refused by name, not by a bare
        # TypeError, and not measured by a length that means something else.
        nums = {"paramNames": ["nums"], "paramTypes": ["integer[]"]}
        for constraint, fields, arguments in (
            ("1 <= x <= 8", number, ["3"]),
            ("1 <= x <= 8", number, [True]),
            ("0 <= nums.length", {"paramNames": ["nums"]}, [0]),
            ("1 <= nums.length", {"paramNames": ["nums"]}, [{"a": 1}]),
            ("1 <= nums.length", nums, ["123"]),
            (
                "1 <= words.length",
                {"paramNames": ["words"], "paramTypes": ["list<string>"]},
                ["abc"],
            ),
            ("1 <= s.length", text, [["a"]]),
            ("0 <= number of nodes", tree, [{}]),
            ("1 <= number of nodes", tree, ["abc"]),
            ("1 <= number of nodes", node_list, [{"val": 1, "next": None}]),
        ):
            with (
                self.subTest(constraint, refused=arguments),
                self.assertRaisesRegex(
                    RuntimeError,
                    re.escape(f"p: case 'given' cannot be held to {constraint!r}: "),
                ),
            ):
                self.check_bound(constraint, fields, arguments)

    def test_every_case_is_held_to_the_bound_not_only_the_last(self):
        problem = {"id": "p", "constraints": ["1 <= x"]}
        cases = [{"label": str(x), "input": [x]} for x in (1, 2, 3)]
        judge = {"kind": "function", "paramNames": ["x"], "cases": cases}
        GEN.check_judge_case_bounds(problem, judge)
        for index in range(3):
            below = [*cases]
            below[index] = {"label": "below", "input": [0]}
            with self.subTest(index), self.assertRaisesRegex(RuntimeError, "'below'"):
                GEN.check_judge_case_bounds(problem, {**judge, "cases": below})

    def test_a_length_a_name_stands_for_is_held_to_the_bound(self):
        matrix = {"paramNames": ["matrix"], "paramTypes": ["integer[][]"]}
        pair = {"paramNames": ["a", "b"], "paramTypes": ["integer[]", "integer[]"]}
        merge = {
            "paramNames": ["nums1", "m", "nums2", "n"],
            "paramTypes": ["integer[]", "integer", "integer[]", "integer"],
        }
        # (constraints, judge fields, accepted arguments, refused arguments)
        for constraints, fields, accepted, refused in (
            # A name defined as a length: no row, or a row with no value.
            (
                ["m == matrix.length", "n == matrix[i].length", "1 <= m, n <= 10"],
                matrix,
                [[[[1]]], [[[1, 2], [3, 4]]]],
                [[[]], [[[]]], [[[1, 2], []]], [None]],
            ),
            # One name defined as both, and the definition written the other way.
            (
                ["n == matrix.length == matrix[i].length", "1 <= n"],
                matrix,
                [[[[1]]]],
                [[[]], [[[]]]],
            ),
            (
                ["matrix.length == n", "matrix[i].length == n", "2 <= n <= 20"],
                matrix,
                [[[[1, 2], [3, 4]]]],
                [[[[1]]], [[[1, 2]]], [[[1], [2]]]],
            ),
            # Both definitions in one constraint.
            (
                ["m == matrix.length, n == matrix[i].length", "1 <= m, n"],
                matrix,
                [[[[1]]]],
                [[[]], [[[]]]],
            ),
            # Where zero rows are allowed, an empty matrix has no row that is
            # too short.
            (
                ["m == matrix.length", "n == matrix[i].length", "0 <= m", "1 <= n"],
                matrix,
                [[[]], [None], [[[1]]]],
                [[[[]]], [[None]]],
            ),
            # A parameter `n` keeps its own value even when `a.length == n`.
            (
                ["a.length == n", "2 <= n"],
                {"paramNames": ["a", "n"], "paramTypes": ["integer[]", "integer"]},
                [[[1, 2], 2]],
                [[[1, 2], 1]],
            ),
            # A definition with another clause may allow a different value.
            (["n == a.length, or n == 1", "1 <= n <= 10"], pair, [[[], []]], []),
            # A strict bound on an alias is one more, as on any length.
            (
                ["m == matrix.length", "n == matrix[i].length", "1 <= m < n"],
                matrix,
                [[[[1, 2]]]],
                [[[[1]]], [[]]],
            ),
            # A sum of lengths, and a sum of two integers.
            (["1 <= a.length + b.length"], pair, [[[1], []], [[], [1]]], [[[], []]]),
            (
                ["1 <= m + n <= 200"],
                merge,
                [[[1], 1, [], 0], [[1], 0, [1], 1]],
                [[[], 0, [], 0]],
            ),
            # A strict bound on a sum: the minimum is 2, which neither part
            # reaches alone.
            (
                ["1 <= k < a.length + b.length"],
                {
                    "paramNames": ["k", "a", "b"],
                    "paramTypes": ["integer", "integer[]", "integer[]"],
                },
                [[1, [1], [1]]],
                [[1, [1], []]],
            ),
            # A sum over names defined as lengths, also where there are no rows.
            (
                ["m == matrix.length", "n == matrix[i].length", "1 <= m + n"],
                matrix,
                [[[[]]]],
                [[[]]],
            ),
            (
                ["m == a.length", "1 <= m + n"],
                {"paramNames": ["a", "n"], "paramTypes": ["integer[]", "integer"]},
                [[[1], 0], [[], 1]],
                [[[], 0]],
            ),
            # An equality in a chain bounds each name in it, even when the
            # other names no argument.
            (
                ["1 <= a.length == b.length <= 9"],
                pair,
                [[[1], [2]]],
                [[[], []], [[], [1]], [[1], []]],
            ),
            (["1 <= a.length == missing.length"], pair, [[[1], []]], [[[], []]]),
        ):
            problem = {"id": "p", "constraints": constraints}
            for arguments in accepted:
                with self.subTest(constraints, accepted=arguments):
                    judge = {"kind": "function", **fields}
                    judge["cases"] = [{"label": "given", "input": arguments}]
                    GEN.check_judge_case_bounds(problem, judge)
            for arguments in refused:
                with (
                    self.subTest(constraints, refused=arguments),
                    self.assertRaisesRegex(RuntimeError, "p: case 'given' is below"),
                ):
                    judge = {"kind": "function", **fields}
                    judge["cases"] = [{"label": "given", "input": arguments}]
                    GEN.check_judge_case_bounds(problem, judge)
        problem = {"id": "p", "constraints": ["n == matrix[i].length", "1 <= n"]}
        for rows in ([[1], 0], [False], [{}], "abc"):
            with (
                self.subTest(rows=rows),
                self.assertRaisesRegex(RuntimeError, "cannot be held to '1 <= n'"),
            ):
                GEN.check_judge_case_bounds(
                    problem,
                    {
                        "kind": "function",
                        **matrix,
                        "cases": [{"label": "given", "input": [rows]}],
                    },
                )

    def test_the_forms_the_checker_reads_are_placed_on_arguments(self):
        bank = {
            problem["id"]: problem
            for problem in json.loads((ROOT / "problem-bank/problems.json").read_text())
        }
        judges = json.loads((ROOT / "problem-bank/judges.json").read_text())
        # How many bounds each places: two per matrix, one per sum, two per
        # equality, beside the bounds on plain names. A bound the reader drops
        # without listing it lowers the count.
        placed = {
            "spiral-matrix": 2,
            "set-matrix-zeroes": 2,
            "game-of-life": 2,
            "number-of-islands": 2,
            "surrounded-regions": 2,
            "word-search": 3,
            "word-search-ii": 3,
            "rotate-image": 2,
            "construct-quad-tree": 2,
            "snakes-and-ladders": 2,
            "median-of-two-sorted-arrays": 3,
            "merge-sorted-array": 3,
            "ipo": 4,
        }
        for problem_id, count in placed.items():
            with self.subTest(problem_id):
                bounds = bound_placements(bank[problem_id], judges[problem_id])
                self.assertEqual(
                    sum(positions is not None for *_, positions in bounds), count
                )

    def test_the_bounds_the_bank_leaves_unread_are_known(self):
        judges = json.loads((ROOT / "problem-bank/judges.json").read_text())
        unread = {
            problem["id"]: unread_bounds(problem, judges[problem["id"]])
            for problem in json.loads((ROOT / "problem-bank/problems.json").read_text())
        }
        # A new entry fails here until the reader learns its form or it is
        # added on purpose.
        self.maxDiff = None
        self.assertEqual(
            {problem_id: found for problem_id, found in unread.items() if found},
            {
                "construct-binary-tree-from-inorder-and-postorder-traversal": [
                    "-3000 <= value <= 3000"
                ],
                "construct-binary-tree-from-preorder-and-inorder-traversal": [
                    "-3000 <= value <= 3000"
                ],
                "course-schedule": ["0 <= course, prerequisite < numCourses"],
                "course-schedule-ii": ["0 <= course, prerequisite < numCourses"],
                "design-add-and-search-words-data-structure": [
                    "1 <= word.length <= 25"
                ],
                "find-median-from-data-stream": ["-10^5 <= num <= 10^5"],
                "fixed-capacity-ring-buffer": [
                    "-10^9 <= value <= 10^9 and value != -1",
                    "1 <= capacity <= 10^5",
                ],
                "group-anagrams": ["0 <= strs[i].length <= 100"],
                "implement-trie-prefix-tree": [
                    "1 <= word.length, prefix.length <= 2000"
                ],
                "insert-delete-getrandom-o1": ["-2^31 <= val <= 2^31 - 1"],
                "insert-interval": ["0 <= start_i <= end_i <= 10^5"],
                "longest-common-prefix": ["0 <= strs[i].length <= 200"],
                "lru-cache": [
                    "0 <= key <= 10^4",
                    "0 <= value <= 10^5",
                    "1 <= capacity <= 3000",
                ],
                "maximal-square": ["1 <= m, n <= 300"],
                "merge-intervals": ["0 <= start_i <= end_i <= 10^4"],
                "merge-k-sorted-lists": ["0 <= total number of nodes <= 10^4"],
                "min-stack": ["-2^31 <= value <= 2^31 - 1"],
                "minimum-number-of-arrows-to-burst-balloons": [
                    "-2^31 <= x_start < x_end <= 2^31 - 1"
                ],
                "minimum-path-sum": ["1 <= m, n <= 200"],
                "powx-n": ["-100.0 < x < 100.0"],
                "reverse-bits": [
                    "0 <= n <= 2^31 - 1 for this runner-safe problem bank entry."
                ],
                "same-tree": ["0 <= number of nodes <= 100"],
                "search-a-2d-matrix": ["1 <= m, n <= 100"],
                "substring-with-concatenation-of-all-words": [
                    "1 <= words[i].length <= 30"
                ],
                "text-justification": ["1 <= words[i].length <= 20"],
                "unique-paths-ii": ["1 <= m, n <= 100"],
                "word-break": ["1 <= wordDict[i].length <= 20"],
                "word-search-ii": ["1 <= words[i].length <= 10"],
            },
        )

    def test_a_bound_the_reader_cannot_place_or_read_is_listed(self):
        constraints = [
            "m == grid.length",
            "1 <= rows <= 10",
            "1 <= grid.length",
            "1 <= grid.length == missing.length",
            "1 <= m * 2 <= 100",
            "0 < m",
            "-9 <= grid[i][j] <= 9",
            "-9 <= Node.val <= 9",
        ]
        self.assertEqual(
            unread_bounds(
                {"id": "p", "constraints": constraints},
                {"kind": "function", "paramNames": ["grid"], "cases": []},
            ),
            [
                "0 < m",
                "1 <= grid.length == missing.length",
                "1 <= m * 2 <= 100",
                "1 <= rows <= 10",
            ],
        )

    def test_the_bank_check_refuses_a_case_below_a_bound(self):
        # `--check` refuses such a case, while the variant check alone, which
        # also opens a built set, does not.
        bounded = {
            **self.problem,
            "constraints": ["1 <= coins.length <= 12", "1 <= amount <= 10^4"],
        }
        zero_amount = {"label": "zero amount", "input": [[1], 0], "expected": 0}
        below = {**self.judge, "cases": [*self.judge["cases"], zero_amount]}
        GEN.validated_variant(bounded, below, self.variant)
        with tempfile.TemporaryDirectory() as temporary:
            gaps = Path(temporary) / "judge-case-gaps.txt"
            gaps.write_text("# GAPS: 1\ncoin-change\n")
            with patch.dict(
                GEN.check_judge_case_gaps.__globals__, {"JUDGE_CASE_GAPS_SOURCE": gaps}
            ):
                GEN.validated_variants(
                    [bounded],
                    {"coin-change": self.judge},
                    {"coin-change": self.variant},
                )
                with self.assertRaisesRegex(
                    RuntimeError, "case 'zero amount' is below '1 <= amount"
                ):
                    GEN.validated_variants(
                        [bounded], {"coin-change": below}, {"coin-change": self.variant}
                    )

    def test_the_source_title_and_site_stay_out_of_what_the_candidate_reads(self):
        self.rejects("names the source title", title="Coin Change Kiosk")
        self.rejects(
            "names the source title",
            brief=["A coin change problem: implement fewestTokens(tokens, amount)."],
        )
        self.rejects("source site", hints=["As on LeetCode.", "b", "c"])
        # What the interviewer may say aloud counts as much as the page.
        self.rejects(
            "hints\\[0\\] names the source title",
            hints=["Think about coin change.", "b", "c"],
        )
        self.rejects(
            "followUps\\[1\\] names the source title",
            followUps=["Limited counts?", "Is this just coin change?"],
        )
        self.rejects(
            "clarifications\\[0\\].question names the source title",
            clarifications=[
                {"question": "Is it coin change?", "answer": "No."},
                *self.variant["clarifications"][1:],
            ],
        )
        self.rejects(
            "contract names the source title", contract="Coin change, renamed."
        )

    def test_the_reference_notes_are_posed_like_the_rest_of_the_prose(self):
        """`optimal` and `pitfalls` reach the candidate, so they are renamed.

        Both are interpolated into the live prompt, where the interviewer may
        read either aloud, and stamped into the debrief the candidate keeps.
        They were the last candidate-visible prose still written in published
        names, and the server filtered them at the boundary instead.
        """
        posed = GEN.validated_variant(self.problem, self.judge, self.variant)
        self.assertIn("tokens", posed["problem"]["optimal"])
        self.assertNotIn("coins", posed["problem"]["optimal"])
        self.assertNotIn("coins", posed["problem"]["pitfalls"])
        # The entry point stays, because in a sentence it is a verb rather than
        # a name: substituting it turns "take one jump" into "take one
        # fewestFlights". `check_labels` declines it in labels for the same
        # reason. `summary` stays published: only `report_brief` reads it, and
        # that prompt is handed the published problem deliberately.
        self.assertNotIn("fewestTokens", posed["problem"]["optimal"])
        self.assertEqual(posed["problem"]["summary"], self.problem["summary"])

    def test_the_reference_notes_may_not_name_the_source(self):
        for field in ("optimal", "pitfalls"):
            with self.assertRaisesRegex(
                RuntimeError, f"{field} names the source title"
            ):
                GEN.validated_variant(
                    {**self.problem, field: "Coin Change, the classic exercise."},
                    self.judge,
                    self.variant,
                )
            with self.assertRaisesRegex(RuntimeError, "source site"):
                GEN.validated_variant(
                    {**self.problem, field: "As posed on LeetCode."},
                    self.judge,
                    self.variant,
                )

    def test_a_function_problem_takes_a_new_entry_point(self):
        self.rejects("not a new name", entry="coinChange")
        self.rejects("not a new name", entry="COIN_change")
        variant = {key: value for key, value in self.variant.items() if key != "entry"}
        with self.assertRaisesRegex(RuntimeError, "declares a new entry"):
            GEN.validated_variant(self.problem, self.judge, variant)
        self.rejects("declares a new entry", className="KioskPayout")
        self.rejects("renames only judge parameters", parameters={"money": "cash"})
        self.rejects("is the published name", parameters={"coins": "coinChange"})
        self.rejects("is the published name", terms={"Coin": "CoinChange"})

    def test_a_class_problem_takes_a_new_class_name_everywhere_it_is_called(self):
        problem = {
            **self.problem,
            "id": "lru-cache",
            "title": "LRU Cache",
            "optimal": "Scan once and keep a running total.",
            "pitfalls": "Forgetting the empty input.",
            "starterCode": {
                "python": "class LRUCache:\n    def get(self, key): pass\n",
                "c": "LRUCache* lRUCacheCreate(int capacity) {}\nint lRUCacheGet(LRUCache* obj, int key) {}\n",
                "cpp": "class LRUCache {\npublic:\n    int get(int key) {}\n};\n",
            },
            # Published as calls; the judge case holds the same arguments.
            "examples": [{"input": "LRUCache(2), get(1)", "output": "[null,-1]"}],
        }
        judge = {
            "kind": "class",
            "entry": "lru",
            "className": "LRUCache",
            "checker": "exact",
            "cases": [
                {
                    "label": "fill",
                    "input": [["LRUCache", "get"], [[2], [1]]],
                    "expected": [None, -1],
                },
                {
                    "label": "evict",
                    "input": [["LRUCache", "get"], [[1], [3]]],
                    "expected": [None, -1],
                },
            ],
        }
        variant = {
            **{
                key: value
                for key, value in self.variant.items()
                if key not in ("entry", "parameters")
            },
            "className": "ThumbnailStore",
            "brief": ["Implement ThumbnailStore(capacity) with get(key)."],
            "contract": "ThumbnailStore keeps the most recent entries.",
            "examples": [{"case": 1}],
        }
        # The published call-style example is case 0, argument for argument.
        with self.assertRaisesRegex(RuntimeError, "show published case 0"):
            GEN.validated_variant(
                problem, judge, {**variant, "examples": [{"case": 0}]}
            )
        posed = GEN.validated_variant(problem, judge, variant)
        # C spells the class as a prefix on every function.
        self.assertIn("thumbnailStoreGet(", posed["problem"]["starterCode"]["c"])
        self.assertEqual(posed["judge"]["className"], "ThumbnailStore")
        self.assertNotIn(
            "entry", posed["judge"], "the published camel-case name ships nowhere"
        )
        self.assertEqual(
            posed["judge"]["cases"][0]["input"][0], ["ThumbnailStore", "get"]
        )
        self.assertIn(
            "class ThumbnailStore:", posed["problem"]["starterCode"]["python"]
        )
        # Everything that ships; the posed bank entry keeps its published examples
        # on the server.
        shipped = [posed["judge"], posed["problem"]["starterCode"], posed["examples"]]
        self.assertNotIn("LRUCache", json.dumps(shipped))
        self.assertNotIn("lRUCache", json.dumps(shipped))
        with self.assertRaisesRegex(RuntimeError, "declares a new className"):
            GEN.validated_variant(
                problem, judge, {k: v for k, v in variant.items() if k != "className"}
            )
        with self.assertRaisesRegex(RuntimeError, "not a new name"):
            GEN.validated_variant(problem, judge, {**variant, "className": "LruCache"})
        # `get` returns an int, so cases that expect only null from it must not
        # publish it as void, even behind a class that declares a void get.
        self.assertEqual(posed["judge"]["methodReturnTypes"], {"get": "value"})
        only_null = {
            **judge,
            "cases": [{**c, "expected": [None, None]} for c in judge["cases"]],
        }
        for ahead in (
            "",
            "class CacheView {\npublic:\n    void get(int& out) {}\n};\n",
        ):
            cpp = ahead + problem["starterCode"]["cpp"]
            starters = {
                **problem,
                "starterCode": {**problem["starterCode"], "cpp": cpp},
            }
            with (
                self.subTest(cpp=cpp),
                self.assertRaisesRegex(
                    RuntimeError,
                    "lru-cache: the cases make get void, but the cpp starter",
                ),
            ):
                GEN.validated_variant(starters, only_null, variant)

    def test_the_title_counts_however_it_is_spaced_but_not_as_a_near_miss(self):
        self.assertTrue(GEN.names_source("LRU Cache", "Implement LRUCache now."))
        self.assertTrue(GEN.names_source("LRUCache", "Implement LRUCache now."))
        self.assertTrue(GEN.names_source("Min Stack", "MinStack* minStackCreate() {"))
        self.assertTrue(GEN.names_source("3Sum", "This is basically 3 Sum."))
        self.assertFalse(GEN.names_source("3Sum", "Those 3 sums cancel."))
        self.assertFalse(
            GEN.names_source("Candy", "Hand out candy."), "one ordinary word"
        )
        # A parameter named like a title word does not excuse naming the title.
        self.assertTrue(GEN.names_source("Merge Intervals", "Classic merge intervals."))

    def test_the_generator_answers_the_way_the_server_does(self):
        # The same table is asserted against `names_published_problem` in
        # `the_server_answers_the_way_the_generator_does`. The accented rows
        # are the ones that caught a real split: `str.isalnum` is true for an
        # accented letter, and lowercasing a dotted capital I yields an ASCII
        # letter the server never sees.
        for title, text, expected in [
            ("İ", "i", False),
            ("İstanbul", "istanbul", False),
            ("Café", "we modelled it as a café", True),
            ("LRUCache", "this is the classic LRU cache", True),
            ("Triangle", "walk the triangle row by row", False),
            ("3Sum", "Those 3 sums cancel.", False),
            ("3Sum", "This is basically 3 Sum.", True),
            ("MinStack", "a min stack keeps its minimum beside each push", True),
            ("LRU Cache", "Implement LRUCache now.", True),
            # Pins `ascii_only` inside `spelled_words`: without it the
            # generator splits this as lrui, cache and the server as lru,
            # cache, so the generator ships a variant the server refuses.
            ("LRU Cache", "the LRU\u0130Cache field", True),
        ]:
            self.assertEqual(GEN.names_source(title, text), expected, (title, text))

    def test_published_sample_text_is_refused_wherever_the_browser_gets_it(self):
        sentence = {"label": "sentence", "input": [[1], 2], "expected": "coin change"}
        judge = {**self.judge, "cases": [*self.judge["cases"], sentence]}
        self.rejects("judge case 'sentence' names the source title", judge=judge)
        problem = {
            **self.problem,
            "optimal": "Scan once and keep a running total.",
            "pitfalls": "Forgetting the empty input.",
            "starterCode": {"python": "# Coin Change\ndef fewestTokens(): pass\n"},
        }
        with self.assertRaisesRegex(
            RuntimeError, "python starter names the source title"
        ):
            GEN.validated_variant(problem, self.judge, self.variant)

    def test_the_brief_names_the_function_the_judge_calls(self):
        self.rejects("never names fewestTokens", brief=["Pay out the amount."])

    def test_examples_are_judge_cases_and_not_only_the_published_ones(self):
        self.rejects("names one judge case", examples=[{"case": 2}])
        self.rejects("names one judge case", examples=[{"input": "coins = [5,7]"}])
        self.rejects("show published case 0", examples=[{"case": 0}])
        # Nor when every case is a published one: the judge needs one of its own.
        problem = {
            **self.problem,
            "examples": [
                *self.problem["examples"],
                {"input": "coins = [5,7], amount = 1", "output": "-1"},
            ],
        }
        with self.assertRaisesRegex(RuntimeError, "show published case 1"):
            GEN.validated_variant(problem, self.judge, self.variant)
        # Not even beside one of the judge's own: "pwwkew" names its problem
        # however many other examples keep it company.
        self.rejects("show published case 0", examples=[{"case": 1}, {"case": 0}])
        # The same input spelled another way is still the published one.
        problem = {
            **self.problem,
            "examples": [{"input": "coins = [1, 2, 5], amount = 11.00", "output": "3"}],
        }
        with self.assertRaisesRegex(RuntimeError, "show published case 0"):
            GEN.validated_variant(
                problem, self.judge, {**self.variant, "examples": [{"case": 0}]}
            )
        # A tree with its gaps is not the same tree without them.
        self.assertNotEqual(
            GEN.input_values("root = [1,2,null,3]"), GEN.input_values("root = [1,2,3]")
        )

    def test_prose_may_not_walk_through_a_published_example(self):
        # The published example here is coins 1, 2, 5 and amount 11.
        self.rejects(
            "repeats a published example",
            hints=["Try 1, 2, 5 and 11 by hand.", "b", "c"],
        )
        self.rejects(
            "repeats a published example",
            followUps=["What about 11 with 5, 2 and 1?", "b"],
        )
        GEN.validated_variant(
            self.problem,
            self.judge,
            {**self.variant, "hints": ["Try 1, 2, 4 and 11 by hand.", "b", "c"]},
        )
        self.assertTrue(
            GEN.quotes_example(("paper", "title"), "Line up paper and title.")
        )
        self.assertFalse(
            GEN.quotes_example(("paper", "title"), "A newspaper headline.")
        )
        # A small board of 0s and 1s is not quoted by an output of 0s and 1s, but
        # a longer run of few values in the published order is.
        board = (1.0, 1.0, 1.0, 0.0)
        self.assertFalse(
            GEN.quotes_example(board, "board becomes [[0,0,0],[1,1,1],[0,0,0]]")
        )
        self.assertTrue(
            GEN.quotes_example((3.0, 2.0, 2.0, 3.0, 3.0), "Take 3, 2, 2, 3 with 3.")
        )
        # An example's own output text is read like any other prose.
        self.rejects(
            "repeats a published example",
            examples=[{"case": 1, "output": "-1, unlike 1, 2, 5 and 11"}],
        )

    def test_a_published_argument_is_published_whatever_comes_with_it(self):
        self.assertEqual(
            GEN.example_arguments("head = [1,2,3,4,5], k = 2"),
            [(1.0, 2.0, 3.0, 4.0, 5.0)],
        )
        self.assertEqual(
            GEN.example_arguments('s = "a, b, c: done", n = 3'), [("a, b, c: done",)]
        )
        # An escaped backslash does not escape the quote after it.
        self.assertEqual(
            GEN.example_arguments(r's = "ab\\", t = "hello, world"'),
            [("hello, world",)],
        )
        # The published coins with a different amount are still the published coins.
        problem = {
            **self.problem,
            "examples": [{"input": "coins = [1,2,5,7], amount = 11", "output": "2"}],
        }
        judge = {
            **self.judge,
            "cases": [
                *self.judge["cases"],
                {"label": "same coins", "input": [[1, 2, 5, 7], 3], "expected": 2},
            ],
        }
        with self.assertRaisesRegex(RuntimeError, "show published case 2"):
            GEN.validated_variant(
                problem, judge, {**self.variant, "examples": [{"case": 2}]}
            )

    def test_an_example_may_say_its_output_the_way_a_reader_needs_it(self):
        posed = GEN.validated_variant(
            self.problem,
            self.judge,
            {**self.variant, "examples": [{"case": 1, "output": "-1, nothing fits"}]},
        )
        self.assertEqual(posed["examples"][0]["output"], "-1, nothing fits")

    def test_hints_are_three_spoken_rungs(self):
        self.rejects("hints must hold 3..3", hints=["only", "two"])
        self.rejects("no backticks", hints=["Use `dp`.", "b", "c"])
        self.rejects("printable ASCII", hints=["Try \u2264 6.", "b", "c"])

    def test_a_case_label_may_not_name_its_source_or_the_trick(self):
        for label in (
            "leetcode sample",
            "example board",
            "coinchange overflow",
            "greedy fails",
            "min heap order",
        ):
            judge = {
                **self.judge,
                "cases": [{"label": label, "input": [[1], 1], "expected": 1}],
            }
            with self.assertRaisesRegex(RuntimeError, "gives it away"):
                GEN.check_labels("coin-change", judge)
        GEN.check_labels("coin-change", self.judge)
        twice = {**self.judge, "cases": [self.judge["cases"][0]] * 2}
        with self.assertRaisesRegex(RuntimeError, "labels repeat"):
            GEN.check_labels("coin-change", twice)
        # Distinct in the bank, the same once a parameter rename reaches them.
        judge = {
            **self.judge,
            "cases": [
                {**self.judge["cases"][0], "label": "tokens run out"},
                {**self.judge["cases"][1], "label": "coins run out"},
            ],
        }
        self.rejects("labels repeat", judge=judge)
        # A rename is checked as it ships, not as the bank spelled it.
        self.rejects("gives it away", parameters={"coins": "heap"})
        # A published name counts however it is spaced.
        spaced = {
            **self.judge,
            "cases": [{"label": "coin change edge", "input": [[1], 1], "expected": 1}],
        }
        with self.assertRaisesRegex(RuntimeError, "gives it away"):
            GEN.check_labels("coin-change", spaced)

    def test_the_page_carries_the_scenario_and_only_the_source_title(self):
        posed = GEN.validated_variant(self.problem, self.judge, self.variant)
        page = GEN.candidate_problem({**posed, "variant": self.variant})
        self.assertEqual(page["page"], "kiosk-token-payout")
        self.assertEqual(
            set(page),
            {
                "page",
                "title",
                "source",
                "difficulty",
                "brief",
                "examples",
                "starterCode",
                "interviewMetadata",
            },
        )
        # Named once, in the field the page shows small, and nowhere else.
        self.assertEqual(page.pop("source"), "322. Coin Change")
        self.assertNotIn("Coin Change", json.dumps(page))

    def test_rust_literals_survive_quotes_backslashes_and_non_ascii(self):
        self.assertEqual(GEN.rust_str('say "hi" \\ go'), '"say \\"hi\\" \\\\ go"')
        self.assertEqual(GEN.rust_str("10\u2264n"), '"10\\u{2264}n"')
        self.assertEqual(GEN.rust_str("a\rb\tc\x07"), '"a\\u{d}b\\u{9}c\\u{7}"')


class OneQuestionTests(unittest.TestCase):
    """The interviewer says a hint or follow-up as one turn, and a turn asks one
    thing: two questions in one is what candidates heard as a barrage."""

    variant = VariantValidationTests.variant

    def rejects(self, **changes):
        with self.assertRaisesRegex(RuntimeError, "must ask one question"):
            GEN.check_one_question("coin-change", {**self.variant, **changes})

    def accepts(self, **changes):
        GEN.check_one_question("coin-change", {**self.variant, **changes})

    def test_a_hint_or_follow_up_with_two_questions_is_refused(self):
        hints = self.variant["hints"]
        self.rejects(hints=["Try 6 with 1, 3, 4. What then? Why?", *hints[1:]])
        self.rejects(hints=["Is it empty? what about one coin.", *hints[1:]])
        self.rejects(hints=["Is it empty? When would that change.", *hints[1:]])
        self.rejects(hints=["Is it empty? Does order matter.", *hints[1:]])
        self.rejects(
            followUps=[
                "Limited counts? How would that change it?",
                "Return the tokens?",
            ]
        )

    def test_two_asks_joined_by_a_comma_and_a_question_word_are_refused(self):
        rest = self.variant["hints"][1:]
        self.rejects(hints=["Which coin goes first, and what is left over?", *rest])
        self.rejects(hints=["Is the amount reachable, or does it stay unpaid?", *rest])
        self.rejects(hints=["How many coins, and Which Ones?", *rest])
        # One ask that lists things, or joins clauses without a second
        # question word, is still one ask.
        self.accepts(hints=["Which coins, 1, 3 and 4, add up to 6?", *rest])
        self.accepts(hints=["Try 6, and tell me which coin goes first?", *rest])
        self.accepts(hints=['Say "which coin, and what is left?" aloud.', *rest])

    def test_one_question_with_statements_around_it_is_fine(self):
        rest = self.variant["hints"][1:]
        self.accepts(hints=["Try 6 with 1, 3, 4. Which smaller amount helps?", *rest])
        self.accepts(hints=['What does the token "?" match?', *rest])
        self.accepts(
            hints=["What does the token '?' match, if you don't skip it?", *rest]
        )
        self.accepts(
            hints=["What does your code return for \u201cwhy?\u201d as input?", *rest]
        )
        self.accepts(hints=["Is it sorted? What matters here is order.", *rest])

    def test_the_catalog_holds_it_and_a_task_package_does_not(self):
        two = ["Is it empty? Why not?", *self.variant["hints"][1:]]
        variant = {**self.variant, "hints": two}
        # A package already handed out still opens with the lines it was
        # built with.
        GEN.validated_variant(
            VariantValidationTests.problem, VariantValidationTests.judge, variant
        )
        import problem_bank.rules as rules

        with (
            patch.object(rules, "check_judge_case_gaps"),
            self.assertRaisesRegex(RuntimeError, "must ask one question"),
        ):
            GEN.validated_variants(
                [VariantValidationTests.problem],
                {"coin-change": VariantValidationTests.judge},
                {"coin-change": variant},
            )


class ProbeAndComplexityTests(unittest.TestCase):
    """The interviewer's private probes and reference complexity: optional,
    validated, and never shipped to the candidate."""

    problem = VariantValidationTests.problem
    judge = VariantValidationTests.judge
    probes = [
        {
            "id": "subproblem",
            "criterion": "States what the answer for a smaller amount means.",
        },
        {"id": "order", "criterion": "Says why smaller amounts are filled in first."},
    ]
    complexity = {
        "time": "O(n * a)",
        "space": "O(n + a)",
        "variables": {"n": "the number of token kinds", "a": "the amount"},
    }

    def variant(self, **changes):
        return {
            **VariantValidationTests.variant,
            "probes": self.probes,
            "referenceComplexity": self.complexity,
            **changes,
        }

    def rejects(self, message, **changes):
        with self.assertRaisesRegex(RuntimeError, message):
            GEN.validated_variant(self.problem, self.judge, self.variant(**changes))

    def test_probes_and_complexity_are_accepted_and_never_shipped(self):
        posed = GEN.validated_variant(self.problem, self.judge, self.variant())
        shipped = json.dumps([posed["problem"], posed["judge"], posed["examples"]])
        for private in ("probes", "referenceComplexity", "subproblem", "O(n * a)"):
            self.assertNotIn(private, shipped)

    def test_both_fields_are_optional(self):
        GEN.validated_variant(self.problem, self.judge, VariantValidationTests.variant)

    def test_no_browser_file_changes_when_a_bank_problem_carries_them(self):
        import problem_bank.emit as emit

        real = emit.read_json

        def annotated(path):
            data = real(path)
            if path == emit.VARIANT_SOURCE:
                data["coin-change"] = {
                    **data["coin-change"],
                    "probes": [
                        {"id": "sentinel-a", "criterion": "PRIVATE SENTINEL ONE."},
                        {"id": "sentinel-b", "criterion": "PRIVATE SENTINEL TWO."},
                    ],
                    "referenceComplexity": {
                        "time": "O(n * a)",
                        "space": "O(a)",
                        "variables": {"n": "PRIVATE KINDS", "a": "PRIVATE AMOUNT"},
                    },
                }
            return data

        browser = (emit.OUTPUT_DIR, emit.JUDGE_OUTPUT_DIR)

        def shipped(files):
            return {
                path: text
                for path, text in files.items()
                if path == emit.PAGE_MAP_OUTPUT or path.parent in browser
            }

        plain = shipped(emit.generated())
        with patch.object(emit, "read_json", annotated):
            files = emit.generated()
        private = shipped(files)
        self.assertTrue(plain)
        self.assertEqual(private, plain)
        self.assertNotIn("PRIVATE", "".join(private.values()))
        # The probes reach the server's table of their own, the phase judge's
        # only reader, and no other generated file.
        self.assertIn("PRIVATE SENTINEL ONE", files[emit.RUST_PROBES])
        self.assertIn(
            '("coin-change", &[Probe { id: "sentinel-a"', files[emit.RUST_PROBES]
        )
        elsewhere = "".join(
            text for path, text in files.items() if path != emit.RUST_PROBES
        )
        self.assertNotIn("PRIVATE SENTINEL", elsewhere)

    def test_a_task_made_from_a_catalog_problem_leaves_them_behind(self):
        variant = self.variant()
        self.assertEqual(GEN.task_variant(variant), VariantValidationTests.variant)
        from problem_bank import task_authoring

        with patch.object(
            task_authoring,
            "_catalog",
            return_value=(
                {"coin-change": self.problem},
                {"coin-change": self.judge},
                {"coin-change": variant},
            ),
        ):
            made = task_authoring.reference("coin-change")
        self.assertEqual(made["variant"], VariantValidationTests.variant)

    def test_probes_on_a_checker_no_claim_reader_reads_fail_the_run(self):
        import problem_bank.emit as emit

        real = emit.read_json
        unread = next(
            pid
            for pid, judge in real(emit.JUDGE_SOURCE).items()
            if judge.get("checker", "exact") not in emit.CLAIM_CHECKERS
        )

        def annotated(path):
            data = real(path)
            if path == emit.VARIANT_SOURCE:
                data[unread] = {
                    **data[unread],
                    "probes": [
                        {"id": "sentinel-a", "criterion": "Names the first point."},
                        {"id": "sentinel-b", "criterion": "Names the second point."},
                    ],
                }
            return data

        with patch.object(emit, "read_json", annotated):
            with self.assertRaises(SystemExit) as raised:
                emit.generated()
        self.assertIn(f"{unread}: probes on checker", str(raised.exception))
        self.assertIn("which no claim reader reads", str(raised.exception))

    def test_limit_clarifications_are_positions_in_order_and_never_shipped(self):
        posed = GEN.validated_variant(
            self.problem, self.judge, self.variant(limitClarifications=[0, 2])
        )
        shipped = json.dumps([posed["problem"], posed["judge"], posed["examples"]])
        self.assertNotIn("limitClarifications", shipped)
        self.assertNotIn(
            "limitClarifications",
            GEN.task_variant(self.variant(limitClarifications=[0])),
        )
        count = len(self.variant()["clarifications"])
        for bad in ([], [count], [-1], [1, 0], [0, 0], ["0"], [True], 0):
            self.rejects("limitClarifications", limitClarifications=bad)

    def test_two_to_four_probes_each_with_a_unique_id(self):
        self.rejects("probes", probes=self.probes[:1])
        five = [{"id": f"p{at}", "criterion": "States it."} for at in range(5)]
        GEN.validated_variant(self.problem, self.judge, self.variant(probes=five[:4]))
        self.rejects("probes", probes=five)
        infinite = {"id": float("inf"), "criterion": "States it."}
        self.rejects("probe id", probes=[infinite, self.probes[1]])
        self.rejects(
            "probe id", probes=[self.probes[0], {**self.probes[1], "id": "subproblem"}]
        )
        self.rejects("probes\\[0\\]", probes=[{"id": "x"}, self.probes[1]])
        self.rejects(
            "probe id", probes=[{**self.probes[0], "id": "Bad Id"}, self.probes[1]]
        )
        self.rejects(
            "printable ASCII",
            probes=[{**self.probes[0], "criterion": "Uses `dp`."}, self.probes[1]],
        )

    def test_an_explicit_null_is_refused_not_skipped(self):
        self.rejects("probes", probes=None)
        self.rejects("referenceComplexity", referenceComplexity=None)

    def test_private_prose_names_no_published_identifier(self):
        named = {"id": "a", "criterion": "States the invariant coinChange keeps."}
        self.rejects("private prose names coinChange", probes=[named, self.probes[1]])
        variables = {"n": "the length coinChange reads", "a": "the amount"}
        self.rejects(
            "private prose names coinChange",
            referenceComplexity={**self.complexity, "variables": variables},
        )
        # The default probes and variables name nothing published.
        GEN.validated_variant(self.problem, self.judge, self.variant())
        # A starter word the variant renames is a published name too.
        named_term = {"id": "a", "criterion": "Says what each Wallet holds."}
        with self.assertRaisesRegex(RuntimeError, "private prose names Wallet"):
            GEN.check_private_names(
                "coin-change",
                self.judge,
                {
                    **self.variant(),
                    "terms": {"Wallet": "Purse"},
                    "probes": [named_term, self.probes[1]],
                },
            )

    def test_a_logarithm_over_two_variables_needs_both_declared(self):
        log = {
            "time": "O(k log n)",
            "space": "O(1)",
            "variables": {"k": "the number of lists", "n": "the total length"},
        }
        GEN.validated_variant(
            self.problem, self.judge, self.variant(referenceComplexity=log)
        )
        for dropped in ("k", "n"):
            with self.subTest(dropped=dropped):
                kept = {
                    name: text
                    for name, text in log["variables"].items()
                    if name != dropped
                }
                self.rejects(
                    "undeclared", referenceComplexity={**log, "variables": kept}
                )

    def test_probe_prose_is_held_to_the_rules_other_prose_is(self):
        # The interviewer reads it and may say it aloud, so it names no source
        # and quotes no published example.
        named = {"id": "a", "criterion": "Identifies Coin Change."}
        self.rejects("names the source title", probes=[named, self.probes[1]])
        quoting = {"n": "coins = [1,2,5], amount = 11", "a": "the amount"}
        self.rejects(
            "repeats a published example",
            referenceComplexity={**self.complexity, "variables": quoting},
        )

    def test_the_complexity_is_a_closed_form_over_declared_variables(self):
        for form in (
            "O(1)",
            "O(log n)",
            "O(n)",
            "O(n log n)",
            "O(n^2)",
            "O(n + a)",
            "O(n * a)",
            "O(2^n)",
        ):
            with self.subTest(form=form):
                GEN.validated_variant(
                    self.problem,
                    self.judge,
                    self.variant(referenceComplexity={**self.complexity, "time": form}),
                )
        self.rejects(
            "complexity form", referenceComplexity={**self.complexity, "time": "O(n!)"}
        )
        self.rejects(
            "complexity form", referenceComplexity={**self.complexity, "time": "linear"}
        )
        for twice in ("O(n * n)", "O(n + n)"):
            with self.subTest(twice=twice):
                self.rejects(
                    "complexity form",
                    referenceComplexity={**self.complexity, "time": twice},
                )
        self.rejects(
            "undeclared", referenceComplexity={**self.complexity, "space": "O(m)"}
        )
        self.rejects(
            "never used",
            referenceComplexity={
                **self.complexity,
                "variables": {**self.complexity["variables"], "k": "unused"},
            },
        )
        self.rejects("referenceComplexity", referenceComplexity={"time": "O(n)"})
        self.rejects(
            "variable",
            referenceComplexity={
                **self.complexity,
                "variables": {"N": "upper", "a": "the amount"},
            },
        )
        # Constant time and space need no variable at all.
        constant = {"time": "O(1)", "space": "O(1)", "variables": {}}
        GEN.validated_variant(
            self.problem, self.judge, self.variant(referenceComplexity=constant)
        )


class RuleStepTests(unittest.TestCase):
    """The named steps of validated_variant, each on its own inputs."""

    problem = VariantValidationTests.problem
    judge = VariantValidationTests.judge
    variant = VariantValidationTests.variant

    def posed(self):
        return GEN.posed(self.problem, self.judge, self.variant)

    def test_checked_text_returns_the_spoken_fields_and_refuses_extra_keys(self):
        text = GEN.checked_text("coin-change", self.variant)
        self.assertEqual(text["title"], "Kiosk Token Payout")
        self.assertEqual(text["hints"], self.variant["hints"])
        self.assertEqual(
            set(text), {"title", "brief", "contract", "follow_ups", "hints"}
        )
        with self.assertRaisesRegex(RuntimeError, "a variant has exactly"):
            GEN.checked_text("coin-change", {**self.variant, "extra": 1})
        with self.assertRaisesRegex(RuntimeError, "a variant has exactly"):
            GEN.checked_text("coin-change", ["not", "a", "dict"])

    def test_check_new_names_passes_new_names_and_refuses_the_wrong_kind(self):
        GEN.check_new_names(self.problem, self.judge, self.variant)
        with self.assertRaisesRegex(RuntimeError, "declares a new entry"):
            GEN.check_new_names(
                self.problem, self.judge, {**self.variant, "className": "KioskPayout"}
            )
        with self.assertRaisesRegex(RuntimeError, "is not a new name"):
            GEN.check_new_names(
                self.problem, self.judge, {**self.variant, "entry": "coin_change"}
            )

    def test_check_entry_named_needs_the_brief_and_every_starter(self):
        shipped, graded = self.posed()
        GEN.check_entry_named("coin-change", self.variant["brief"], shipped, graded)
        with self.assertRaisesRegex(RuntimeError, "brief never names fewestTokens"):
            GEN.check_entry_named("coin-change", ["Pay it out."], shipped, graded)
        broken = {**shipped, "starterCode": {**shipped["starterCode"], "c": "int f();"}}
        with self.assertRaisesRegex(RuntimeError, "c starter does not define"):
            GEN.check_entry_named("coin-change", self.variant["brief"], broken, graded)

    def test_check_method_return_types_reads_the_declaration_in_the_cpp_starter(self):
        def check(cpp, kind):
            self.check_kind(kind, cpp=cpp)

        ledger = "class BidLedger {{\n{}\n}};\n".format
        int_top = ledger("    int top() { return 0; }")
        check(int_top + "/**\n * int param_2 = obj->top();\n */\n", "value")
        check(ledger("    int/**/top() { return 0; }"), "value")
        check(ledger("    [[nodiscard]] int top() { return 0; }"), "value")
        check(ledger("    void top() {}"), "void")
        check(None, "value")
        check(
            ledger("    auto top() const -> int {\n        return 0;\n    }"), "value"
        )
        check(ledger("    auto top() const -> int override {}"), "value")
        # A brace in a line comment or a literal is not one.
        check(
            ledger("    // }\n    char open() { return '{'; }\n    int top();"), "value"
        )
        one_line = ledger("    void top() {} int top(int x) { return x; }")
        for cpp, kind, error in (
            (int_top, "void", "make top void, but the cpp starter returns int"),
            (ledger("    void top() {}"), "value", "make top value, but .* void"),
            # A declaration inside a block comment is not one.
            (ledger("/*\n    int top();\n*/"), "value", "does not declare top"),
            # A pointer to void is a value.
            (ledger("    void* top() {}"), "void", r"returns void\*"),
            (
                "class StackView {\n    int top();\n};\n",
                "value",
                "not define BidLedger",
            ),
            # Only the class's own members count: not another class declared
            # first, and not a nested type.
            (
                "class StackView {\n    void top(int& out) {}\n};\n" + int_top,
                "void",
                "int",
            ),
            (
                ledger(
                    "    struct Node {\n        void top(int& out) {}\n    };\n"
                    "    int top() { return 0; }"
                ),
                "void",
                "returns int",
            ),
            (
                ledger("    void top(int& out) { out = top(); }\n    int top();"),
                "void",
                "overloads top as both void and int",
            ),
            # Two declarations on one line are both read.
            (one_line, "void", "overloads top as both void and int"),
            # A trailing return type states the kind; auto alone states none.
            (ledger("    auto top() -> void {}"), "value", "returns void"),
            (ledger("    auto top() -> void override;"), "value", "returns void"),
            (ledger("    virtual auto top() -> void = 0;"), "value", "returns void"),
            (ledger("    auto top() { return 0; }"), "value", "without a trailing"),
        ):
            with self.subTest(cpp=cpp), self.assertRaisesRegex(RuntimeError, error):
                check(cpp, kind)

    def check_kind(self, kind, **starters):
        graded = {
            "kind": "class",
            "className": "BidLedger",
            "methodReturnTypes": {"top": kind},
        }
        GEN.check_method_return_types("min-stack", {"starterCode": starters}, graded)

    def test_check_method_return_types_reads_python_annotations(self):
        ledger = "class BidLedger:\n{}\n".format
        # A starter ships its method bodies empty.
        int_def = "    def top(self) -> int:\n        "
        int_top = ledger(int_def)
        none_top = ledger("    def top(self) -> None:\n        ")
        self.check_kind("value", python=int_top)
        self.check_kind("void", python=none_top)
        # No annotation keeps either kind; a quoted None gives void.
        bare = ledger("    def top(self):\n        pass")
        self.check_kind("void", python=bare)
        self.check_kind("value", python=bare)
        self.check_kind(
            "void", python=ledger("    def top(self) -> 'None':\n        pass")
        )
        self.check_kind(
            "void", python=ledger("    def top(self) -> ' None':\n        pass")
        )
        for python, kind, error in (
            (int_top, "void", "make top void, but the python starter returns int"),
            (none_top, "value", "make top value, but the python starter returns None"),
            # Only the last class's own last def counts: not another class, a
            # nested def, a def inside a docstring or one later replaced.
            ("class StackView:\n    def top(self) -> None:\n" + int_top, "void", "int"),
            (ledger(int_def + "def top() -> None:\n"), "void", "returns int"),
            (int_top + "class Other:\n    def top(self) -> None:\n", "void", "int"),
            (
                ledger(int_def + '"""\n    def top(self) -> None:\n    """'),
                "void",
                "returns int",
            ),
            (
                ledger("    def top(self) -> None:\n        pass\n" + int_def),
                "void",
                "returns int",
            ),
            (none_top + int_top, "void", "returns int"),
            # A signature or class header spans lines, with a `)` at column zero.
            (
                ledger("    def top(\n        self, at: int = (0)\n) -> int:"),
                "void",
                "returns int",
            ),
            ("class BidLedger(\n    object\n):\n" + int_def, "void", "returns int"),
            (ledger('    def top(self, end: str = ")") -> int:'), "void", "int"),
            # CRLF or CR line ends and a quoted annotation read alike; async is refused.
            (int_top.replace("\n", "\r\n"), "void", "returns int"),
            (("class Node:\n" + int_top).replace("\n", "\r"), "void", "returns int"),
            (ledger("    def top(self) -> 'int':\n        pass"), "void", "int"),
            (ledger('    def top(self) -> "None":\n        pass'), "value", "None"),
            (ledger("    async def top(self) -> int:\n        "), "void", "top async"),
            ('"""Overview\u2028Details"""\n' + int_top, "void", "returns int"),
            # A class or an operation the starter lacks cannot skip the check.
            (ledger("    def push(self) -> None:\n        "), "value", "declare top"),
            ("class Ledger:\n" + int_def, "void", "python starter does not define"),
            # Nor can a namesake nested in another class, which the judge
            # cannot instantiate by name.
            (
                "class Outer:\n    class BidLedger:\n        def top(self) -> int:\n",
                "void",
                "python starter does not define",
            ),
            # Only an empty def or class body is filled in; any other missing
            # block is a syntax error, not a valid starter.
            (ledger(int_def) + "if flag:\n" + int_top, "void", "does not parse"),
            (ledger(int_def) + "    async for x in y:\n", "void", "does not parse"),
            (ledger("    def top(self) -> None: x:\n"), "void", "does not parse"),
            (ledger("    def top(self) -> 'no type!':\n        "), "void", "returns"),
            # A parenthesized None is still None.
            (ledger("    def top(self) -> (None):\n        pass"), "value", "None"),
            # A signature left open hides every def after it, so it must fail.
            (ledger("    def push(self, x=(\n" + int_def), "void", "does not parse"),
        ):
            with (
                self.subTest(python=python),
                self.assertRaisesRegex(RuntimeError, error),
            ):
                self.check_kind(kind, python=python)
        # A python starter is held to the cases beside a cpp one too.
        cpp = "class BidLedger {\npublic:\n    int top() {}\n};\n"
        self.check_kind("value", python=int_top, cpp=cpp)
        with self.assertRaisesRegex(RuntimeError, "python starter returns None"):
            self.check_kind("value", python=none_top, cpp=cpp)

    def test_published_cases_finds_the_published_case_and_what_prose_may_not_quote(
        self,
    ):
        quotable, published = GEN.published_cases(self.problem, self.judge)
        self.assertEqual(published, {0}, "only [1,2,5] with 11 is published")
        self.assertIn((1.0, 2.0, 5.0, 11.0), quotable)

    def test_rendered_examples_show_the_judge_case_in_the_posed_names(self):
        _, graded = self.posed()
        examples, shown = GEN.rendered_examples(self.problem, self.variant, graded)
        self.assertEqual(shown, {1})
        self.assertEqual(
            examples, [{"input": "tokens = [5,7], amount = 1", "output": "-1"}]
        )
        with self.assertRaisesRegex(
            RuntimeError, r"examples\[0\] names one judge case"
        ):
            GEN.rendered_examples(
                self.problem, {**self.variant, "examples": [{"case": 9}]}, graded
            )

    def test_validated_variants_needs_every_problem_once_in_bank_order(self):
        problems = [self.problem]
        judges = {"coin-change": self.judge}
        with patch.dict(
            GEN.validated_variants.__globals__,
            {"check_judge_case_gaps": lambda unused: None},
        ):
            validated = GEN.validated_variants(
                problems, judges, {"coin-change": self.variant}
            )
            self.assertEqual(list(validated), ["coin-change"])
            self.assertIs(validated["coin-change"]["variant"], self.variant)
            with self.assertRaisesRegex(
                RuntimeError, "every problem once, in bank order"
            ):
                GEN.validated_variants(problems, judges, {})
            with self.assertRaisesRegex(RuntimeError, "keyed by problem id"):
                GEN.validated_variants(problems, judges, [self.variant])

    def test_rust_variants_writes_every_field_the_server_reads(self):
        entry = GEN.validated_variant(self.problem, self.judge, self.variant)
        table = GEN.rust_variants(
            [self.problem], {"coin-change": {**entry, "variant": self.variant}}
        )
        for field in (
            'title: "Kiosk Token Payout"',
            'page: "kiosk-token-payout"',
            'examples: &[("tokens = [5,7], amount = 1", "-1", None)]',
            "clarifications: &[(",
            "follow_ups: &[",
            "hints: &[",
            'starters: &[("python", "class Solution:',
        ):
            self.assertIn(field, table)
        self.assertNotIn("coinChange", table, "the table carries the posed names")


class ThresholdBoundaryTests(unittest.TestCase):
    """Each tuned threshold on both sides of its boundary."""

    def test_an_argument_is_recognisable_from_four_values_or_five_characters(self):
        self.assertEqual(GEN.RECOGNISABLE_VALUES, 4)
        self.assertEqual(GEN.RECOGNISABLE_CHARS, 5)
        self.assertEqual(GEN.example_arguments("nums = [1,2,3], k = 2"), [])
        self.assertEqual(
            GEN.example_arguments("nums = [1,2,3,4], k = 2"), [(1.0, 2.0, 3.0, 4.0)]
        )
        self.assertEqual(GEN.example_arguments('s = "abcd"'), [])
        self.assertEqual(GEN.example_arguments('s = "abcde"'), [("abcde",)])

    def test_prose_quotes_from_the_same_boundaries(self):
        # Three numbers are an illustration, four are a quote.
        self.assertFalse(GEN.quotes_example((7.0, 8.0, 9.0), "Try 7, 8, 9."))
        self.assertTrue(GEN.quotes_example((6.0, 7.0, 8.0, 9.0), "Try 6, 7, 8, 9."))
        # Reordered only with three distinct values.
        self.assertTrue(GEN.quotes_example((6.0, 7.0, 8.0, 6.0), "Try 8, 6, 7, 6."))
        self.assertFalse(GEN.quotes_example((6.0, 7.0, 7.0, 6.0), "Try 7, 6, 6, 7."))
        # With two distinct values, in order only from five.
        self.assertFalse(GEN.quotes_example((6.0, 7.0, 7.0, 6.0), "Try 6, 7, 7, 6."))
        self.assertTrue(
            GEN.quotes_example((6.0, 7.0, 7.0, 6.0, 6.0), "Try 6, 7, 7, 6, 6.")
        )
        # Strings from five characters, as whole words.
        self.assertFalse(GEN.quotes_example(("abcd",), "Line up abcd."))
        self.assertTrue(GEN.quotes_example(("abcde",), "Line up abcde."))
        self.assertFalse(GEN.quotes_example(("abcde",), "Line up xabcde."))


class ScaffoldTests(unittest.TestCase):
    def test_a_scaffold_names_the_judge_fields_it_cannot_infer(self):
        judge = {"argTypes": ["linkedList"], "paramTypes": ["ListNode"]}
        self.assertEqual(GEN.scaffold_gaps({**judge, "returnType": "integer"}), [])
        self.assertEqual(
            GEN.scaffold_gaps({**judge, "returnType": "void"}),
            ["outputParam or outputPrefixParam naming the argument it changes"],
        )
        self.assertEqual(
            GEN.scaffold_gaps({**judge, "returnType": "Node"}),
            ["outputType for the Node it returns"],
        )
        self.assertEqual(
            GEN.scaffold_gaps(
                {"argTypes": [None], "paramTypes": ["Node"], "returnType": "Node"}
            ),
            ["argTypes for Node", "outputType for the Node it returns"],
        )


class GuideValidationTests(unittest.TestCase):
    """The reviewer's notes, held to the rules the import used to be trusted with."""

    problems = [{"id": "two-sum"}, {"id": "3sum"}]
    license = [
        "MIT License",
        "Copyright (c) 2024 Someone",
        "Permission is hereby granted, free of charge",
    ]

    def guides(self, **changes):
        # Handed in rather than patched onto the module: the gate runs these
        # cases on a thread pool, and a patched global is every case's global.
        document = {
            "source": "https://example.test",
            "note": "n",
            "license": self.license,
            "notes": {"3sum": "Pin one value.", "two-sum": "Remember what went by."},
        }
        document.update(changes)
        return document

    def test_notes_come_back_in_bank_order_and_become_a_rust_table(self):
        guides = GEN.validated_guides(self.problems, self.guides())
        self.assertEqual(list(guides), ["two-sum", "3sum"])
        table = GEN.rust_guides(guides)
        self.assertIn('("3sum", "Pin one value."),', table)
        self.assertIn("problem-bank/guides.json", table)

    def test_notes_without_their_license_or_for_unknown_problems_are_refused(self):
        with self.assertRaisesRegex(RuntimeError, "license"):
            GEN.validated_guides(self.problems, self.guides(license=["MIT License"]))
        with self.assertRaisesRegex(RuntimeError, "does not have"):
            GEN.validated_guides(self.problems, self.guides(notes={"lru-cache": "x"}))

    def test_page_furniture_left_by_the_import_is_refused(self):
        for furniture in GEN.GUIDE_FURNITURE:
            notes = {"3sum": f"Sort. {furniture} here."}
            with self.assertRaisesRegex(RuntimeError, "still carries"):
                GEN.validated_guides(self.problems, self.guides(notes=notes))


class PageNameTests(unittest.TestCase):
    def test_a_page_named_like_another_problems_id_is_refused(self):
        ids = ["rotate-array", "rotate-list"]
        GEN.check_page_names(["Carousel Slot Shift", "Playlist Tail"], ids)
        with self.assertRaisesRegex(RuntimeError, "must not equal a problem id"):
            GEN.check_page_names(["Rotate List", "Playlist Tail"], ids)
        with self.assertRaisesRegex(RuntimeError, "unique as page names"):
            GEN.check_page_names(["Playlist Tail!", "playlist tail"], ids)

    def test_a_page_is_named_for_its_scenario(self):
        self.assertEqual(GEN.page_slug("Kiosk Token Payout"), "kiosk-token-payout")
        self.assertEqual(GEN.page_slug("  H/W: 2-Way  Sync! "), "h-w-2-way-sync")

    def test_no_checker_is_named_after_a_problem(self):
        # Checkers ship in every judge and are this project's own names, so
        # they are named for what they compare rather than for a problem.
        titles = {
            # The bank by path: the gate runs these cases on a thread pool.
            GEN.camel_words(problem["title"])
            for problem in GEN.read_json(ROOT / "problem-bank" / "problems.json")
            if GEN.is_imported(problem)
        }
        checkers = {
            judge["checker"] for judge in GEN.read_json(GEN.JUDGE_SOURCE).values()
        }
        self.assertIn("indexPair", checkers)
        self.assertEqual({c for c in checkers if GEN.camel_words(c) in titles}, set())


class ReferenceTests(unittest.TestCase):
    """A reference solution is run over its judge's cases by --check."""

    def judge(self, cases, **extra):
        return {
            "kind": "function",
            "entry": "solve",
            "checker": "exact",
            "paramNames": ["nums"],
            "paramTypes": ["int[]"],
            "returnType": "int",
            "cases": [{"input": i, "expected": e} for i, e in cases],
            **extra,
        }

    def check(self, judges, references):
        with tempfile.TemporaryDirectory() as directory:
            for name, source in references.items():
                (Path(directory) / f"{name}.py").write_text(source)
            GEN.check_references(judges, Path(directory))

    def test_a_reference_that_matches_every_case_passes(self):
        judges = {"sum": self.judge([[[[1, 2]], 3], [[[]], 0]])}
        self.check(judges, {"sum": "def solve(nums):\n    return sum(nums)\n"})

    def test_a_wrong_expected_value_names_the_judge_and_case(self):
        judges = {"sum": self.judge([[[[1, 2]], 3], [[[2, 2]], 5]])}
        with self.assertRaisesRegex(
            RuntimeError, r"sum: case 2 expects 5, the reference returns 4"
        ):
            self.check(judges, {"sum": "def solve(nums):\n    return sum(nums)\n"})

    def test_values_compare_as_the_browser_compares_them(self):
        # JSON carries both to the page, where Object.is decides: true is not
        # 1, while 2.0 and 2 are the same number.
        judges = {"sum": self.judge([[[[1]], 1]])}
        with self.assertRaisesRegex(
            RuntimeError, "expects 1, the reference returns true"
        ):
            self.check(judges, {"sum": "def solve(nums):\n    return True\n"})
        self.check(judges, {"sum": "def solve(nums):\n    return 1.0\n"})
        judges = {"sum": self.judge([[[[1]], [1, 2]]])}
        self.check(judges, {"sum": "def solve(nums):\n    return (1, 2)\n"})
        # JSON.parse reads every number as a double, so integers past 2**53
        # that round to the same one are equal there, and one too large for
        # a double is Infinity.
        judges = {"sum": self.judge([[[[1]], 2**53 + 1], [[[2]], 10**400]])}
        self.check(
            judges,
            {"sum": "def solve(nums):\n    return 2**53 if nums == [1] else 10**401\n"},
        )

    def test_a_reference_reads_its_input_as_the_page_hands_it_over(self):
        # The page passes each input through JSON.parse and JSON.stringify:
        # 2.0 arrives as 2, 2**53 + 1 as 2**53, 1e400 as null, and 2**60 in
        # the shortest digits of its double, 1152921504606847000.
        judges = {
            "seen": self.judge(
                [[[[2.0, 2**53 + 1, 1e400, 2**60]], ["int", 2**53, "NoneType", 0]]]
            )
        }
        self.check(
            judges,
            {
                "seen": "def solve(nums):\n"
                "    return [\n"
                "        type(nums[0]).__name__, nums[1], type(nums[2]).__name__, nums[3] % 1000\n"
                "    ]\n"
            },
        )

    def test_a_reference_runs_as_a_module(self):
        # A dataclass looks its module up while it is built, which fails when
        # the module has already left sys.modules.
        judges = {"sum": self.judge([[[[1]], 1]])}
        self.check(
            judges,
            {
                "sum": "from __future__ import annotations\n"
                "from dataclasses import dataclass\n\n\n"
                "def solve(nums):\n"
                "    @dataclass\n"
                "    class Box:\n"
                "        value: int\n\n"
                "    return Box(nums[0]).value\n"
            },
        )

    def test_an_output_parameter_is_read_after_the_call(self):
        judges = {
            "fill": self.judge([[[[1, 2]], [0, 0]]], outputParam=0),
            "keep": self.judge([[[[1, 0, 2]], [1, 2]]], outputPrefixParam=0),
        }
        self.check(
            judges,
            {
                "fill": "def solve(nums):\n    nums[:] = [0] * len(nums)\n",
                "keep": "def solve(nums):\n"
                "    nums[:] = [n for n in nums if n] + [0]\n"
                "    return 2\n",
            },
        )

    def test_a_case_the_reference_changes_does_not_reach_the_judge(self):
        judges = {"fill": self.judge([[[[1]], [0]], [[[1]], [0]]], outputParam=0)}
        self.check(judges, {"fill": "def solve(nums):\n    nums[0] = 0\n"})
        self.assertEqual(judges["fill"]["cases"][0]["input"], [[1]])
        self.assertEqual(judges["fill"]["cases"][1]["input"], [[1]])

    def test_a_reference_that_raises_names_the_case(self):
        judges = {"sum": self.judge([[[[1]], 1]])}
        with self.assertRaisesRegex(
            RuntimeError, "sum: case 1 raises ZeroDivisionError"
        ):
            self.check(judges, {"sum": "def solve(nums):\n    return 1 // 0\n"})

    def test_a_reference_that_fails_to_load_names_the_judge(self):
        judges = {"candy": self.judge([[[[1]], 1]], entry="candy")}
        with self.assertRaisesRegex(RuntimeError, "candy: fails to load: SyntaxError"):
            self.check(judges, {"candy": "def candy(r): return 1 +\n"})

    def test_a_reference_needs_a_judge_it_can_check(self):
        with self.assertRaisesRegex(RuntimeError, "ghost: no judge has this id"):
            self.check({}, {"ghost": "def solve(nums):\n    return 0\n"})
        judges = {"bag": self.judge([[[[1]], [1]]], checker="arrayBag")}
        with self.assertRaisesRegex(RuntimeError, "bag: only an exact judge"):
            self.check(judges, {"bag": "def solve(nums):\n    return nums\n"})
        for extra, message in [
            ({"argTypes": ["linkedList"]}, "a linked or tree value needs a codec"),
            ({"outputType": "binaryTree"}, "a linked or tree value needs a codec"),
            ({"kind": "design"}, "only an exact judge"),
            (
                {"kind": "class", "constructorArgTypes": ["binaryTree"]},
                "a linked or tree value needs a codec",
            ),
        ]:
            judges = {"odd": self.judge([[[[1]], 1]], **extra)}
            with self.assertRaisesRegex(RuntimeError, f"odd: {message}"):
                self.check(judges, {"odd": "def solve(nums):\n    return 1\n"})
        with self.assertRaisesRegex(RuntimeError, "sum: defines no function solve"):
            self.check(
                {"sum": self.judge([[[[1]], 1]])},
                {"sum": "def other(nums):\n    return 1\n"},
            )

    @contextmanager
    def _reference_checker(self, source, judge_id):
        directory = GEN.ROOT / "problem-bank" / "references"

        with tempfile.TemporaryDirectory() as temporary:
            only = Path(temporary)
            (only / f"{judge_id}.py").write_text(
                (directory / f"{judge_id}.py").read_text()
            )

            def check(args, expected):
                judges = {
                    **source,
                    judge_id: {
                        **source[judge_id],
                        "cases": [{"input": args, "expected": expected}],
                    },
                }
                GEN.check_references(judges, only)

            yield check

    def _reference_refusal(self, check, judge_id, args):
        try:
            check(args, None)
        except RuntimeError as error:
            prefix = f"{judge_id}: case 1 "
            message = str(error)
            cause = error.__cause__
            if message.startswith(prefix + "raises ") and cause is not None:
                if isinstance(cause, ValueError):
                    return "ValueError"
                return f"raises {type(cause).__name__}"
            if message.startswith(prefix + "expects ") and cause is None:
                return "accepted"
            raise
        return "accepted"

    def test_references_refuse_out_of_contract_inputs(self):
        source = GEN.read_json(GEN.JUDGE_SOURCE)
        refused = [
            ("h-index", [[]]),
            ("house-robber", [123]),
            ("house-robber", [None]),
            ("house-robber", ["123"]),
            ("interleaving-string", [["a"], "b", "ab"]),
            ("interleaving-string", ["A", "", "A"]),
            ("ipo", [1, 0, [1, 2], [0]]),
            ("is-subsequence", [["a"], "ab"]),
            ("isomorphic-strings", [["a"], ["b"]]),
            ("isomorphic-strings", ["ab", "abc"]),
            ("isomorphic-strings", ["é", "a"]),
            ("isomorphic-strings", ["a\x00a", "x\x00y"]),
            ("isomorphic-strings", ["a\x00a", "xyz"]),
            ("isomorphic-strings", ["abc", "x\x00y"]),
            ("jump-game-ii", [[0, 1]]),
            ("length-of-last-word", [["a"]]),
            ("length-of-last-word", ["   "]),
            ("length-of-last-word", ["1"]),
            ("longest-substring-without-repeating-characters", [["a"]]),
            ("longest-substring-without-repeating-characters", ["a\nb"]),
            ("longest-substring-without-repeating-characters", ["a\tb"]),
            ("longest-substring-without-repeating-characters", ["é"]),
            ("majority-element", [[1, 2]]),
            ("max-points-on-a-line", [[[0, 0], [0, 0]]]),
            ("maximal-square", [["11", "11"]]),
            ("maximal-square", [[]]),
            ("maximal-square", [[[]]]),
            ("maximal-square", [[[1]]]),
            ("maximal-square", [[["1", "1"], ["1"]]]),
            ("merge-intervals", [[[1]]]),
            ("merge-intervals", [[[3, 1]]]),
        ]
        for judge_id, args in refused:
            with self.subTest(judge_id=judge_id, args=args):
                with self._reference_checker(source, judge_id) as check:
                    self.assertEqual(
                        self._reference_refusal(check, judge_id, args),
                        "ValueError",
                    )

    @staticmethod
    def _integer_variants(args):
        def variants(value):
            if type(value) is int:
                yield (), "boolean", bool(value)
                yield (), "fractional", value + 0.5
                yield (), "above 32 bits", 2**31
                yield (), "below 32 bits", -(2**31) - 1
            elif type(value) is list:
                for index, item in enumerate(value):
                    for position, kind, replacement in variants(item):
                        mutated = value.copy()
                        mutated[index] = replacement
                        yield (index, *position), kind, mutated

        yield from variants(case_arguments(args))

    def test_integer_mutations_use_runner_conversion(self):
        expected = [
            ((0,), "boolean", [True]),
            ((0,), "fractional", [5.5]),
            ((0,), "above 32 bits", [2**31]),
            ((0,), "below 32 bits", [-(2**31) - 1]),
        ]

        for value in (5, 5.0):
            with self.subTest(value=value):
                self.assertEqual(
                    json.dumps(list(self._integer_variants([value]))),
                    json.dumps(expected),
                )

        nested = list(self._integer_variants([[5, 5]]))
        self.assertEqual(len(nested), 8)

        self.assertEqual(
            json.dumps(list(self._integer_variants([[5.0, 5.0]]))),
            json.dumps(nested),
        )

    def test_references_refuse_non_integer_and_out_of_range_values(self):
        source = GEN.read_json(GEN.JUDGE_SOURCE)

        # Older references awaiting stricter validation in #1020.
        legacy_integer_judges = {
            "best-time-to-buy-and-sell-stock",
            "best-time-to-buy-and-sell-stock-ii",
            "best-time-to-buy-and-sell-stock-iv",
            "bitwise-and-of-numbers-range",
            "candy",
            "climbing-stairs",
            "coin-change",
            "container-with-most-water",
            "contains-duplicate-ii",
            "course-schedule",
            "factorial-trailing-zeroes",
            "find-first-and-last-position-of-element-in-sorted-array",
            "find-minimum-in-rotated-sorted-array",
            "find-peak-element",
            "game-of-life",
            "gas-station",
            "happy-number",
            "merge-sorted-array",
            "minimum-number-of-arrows-to-burst-balloons",
            "minimum-path-sum",
            "minimum-size-subarray-sum",
            "n-queens-ii",
            "number-of-1-bits",
            "palindrome-number",
            "product-of-array-except-self",
            "remove-duplicates-from-sorted-array",
            "remove-duplicates-from-sorted-array-ii",
            "reverse-bits",
            "rotate-array",
            "rotate-image",
            "search-a-2d-matrix",
            "search-in-rotated-sorted-array",
            "search-insert-position",
            "set-matrix-zeroes",
            "single-number",
            "single-number-ii",
            "snakes-and-ladders",
            "sqrtx",
            "summary-ranges",
            "text-justification",
            "trapping-rain-water",
            "triangle",
            "two-sum-ii-input-array-is-sorted",
            "unique-paths-ii",
            "zigzag-conversion",
        }

        directory = GEN.ROOT / "problem-bank" / "references"
        integer_judges = {
            path.stem
            for path in directory.glob("*.py")
            if any(
                "integer" in param_type
                for param_type in source[path.stem].get("paramTypes", [])
            )
        }
        self.assertLessEqual(
            legacy_integer_judges,
            integer_judges,
            "legacy exemptions must name existing integer references",
        )

        def mutations(judge_id):
            for number, case in enumerate(source[judge_id]["cases"], start=1):
                for position, kind, args in self._integer_variants(case["input"]):
                    yield number, position, kind, args

        for judge_id in sorted(integer_judges - legacy_integer_judges):
            with self._reference_checker(source, judge_id) as check:
                for number, position, kind, args in mutations(judge_id):
                    with self.subTest(
                        judge_id=judge_id,
                        case=number,
                        position=position,
                        variant=kind,
                    ):
                        self.assertEqual(
                            self._reference_refusal(check, judge_id, args),
                            "ValueError",
                        )

        for judge_id in sorted(legacy_integer_judges):
            with self.subTest(judge_id=judge_id):
                with self._reference_checker(source, judge_id) as check:
                    self.assertFalse(
                        all(
                            self._reference_refusal(check, judge_id, args)
                            == "ValueError"
                            for _, _, _, args in mutations(judge_id)
                        ),
                        f"{judge_id}: remove the unnecessary legacy exemption",
                    )

    def counter(self, cases, **extra):
        return {
            "kind": "class",
            "className": "Counter",
            "checker": "exact",
            "cases": [{"input": i, "expected": e} for i, e in cases],
            **extra,
        }

    COUNTER = (
        "class Counter:\n"
        "    def __init__(self, start):\n"
        "        self.n = start\n"
        "    def add(self, k):\n"
        "        self.n += k\n"
        "        return 'ignored'\n"
        "    def read(self):\n"
        "        return self.n\n"
    )

    def test_a_class_reference_replays_each_case(self):
        # add expects null in every case, so the driver treats it as void and
        # drops what it returns; read returns a value and is compared.
        judges = {
            "count": self.counter(
                [
                    [[["Counter", "add", "read"], [[1], [2], []]], [None, None, 3]],
                    [[["Counter", "read"], [[5], []]], [None, 5]],
                ]
            )
        }
        self.check(judges, {"count": self.COUNTER})
        judges["count"]["cases"][1]["expected"] = [None, 6]
        with self.assertRaisesRegex(
            RuntimeError,
            r"count: case 2 expects \[null, 6\], the reference returns \[null, 5\]",
        ):
            self.check(judges, {"count": self.COUNTER})

    def test_a_class_reference_starts_fresh_for_each_case(self):
        judges = {
            "count": self.counter(
                [[[["Counter", "add", "read"], [[0], [1], []]], [None, None, 1]]] * 2
            )
        }
        self.check(judges, {"count": self.COUNTER})

    def test_a_class_reference_needs_its_class(self):
        judges = {"count": self.counter([[[["Counter"], [[0]]], [None]]])}
        with self.assertRaisesRegex(RuntimeError, "count: defines no class Counter"):
            self.check(judges, {"count": "def Counter(start):\n    return None\n"})
        judges = {"count": self.counter([[[["Counter", "pop"], [[0], []]], [None, 1]]])}
        with self.assertRaisesRegex(
            RuntimeError, "count: case 1 raises AttributeError"
        ):
            self.check(judges, {"count": self.COUNTER})

    def test_every_reference_in_the_bank_passes(self):
        # check_references visits only the files it finds, so a reference
        # deleted, or the whole folder, would drop its judge's check silently.
        directory = GEN.ROOT / "problem-bank" / "references"
        found = {path.stem for path in directory.glob("*.py")}
        expected = {
            "add-binary",
            "best-time-to-buy-and-sell-stock",
            "best-time-to-buy-and-sell-stock-ii",
            "best-time-to-buy-and-sell-stock-iv",
            "bitwise-and-of-numbers-range",
            "candy",
            "climbing-stairs",
            "coin-change",
            "container-with-most-water",
            "contains-duplicate-ii",
            "course-schedule",
            "design-add-and-search-words-data-structure",
            "edit-distance",
            "evaluate-division",
            "evaluate-reverse-polish-notation",
            "factorial-trailing-zeroes",
            "find-first-and-last-position-of-element-in-sorted-array",
            "find-median-from-data-stream",
            "find-minimum-in-rotated-sorted-array",
            "find-peak-element",
            "find-the-index-of-the-first-occurrence-in-a-string",
            "fixed-capacity-ring-buffer",
            "game-of-life",
            "gas-station",
            "h-index",
            "happy-number",
            "house-robber",
            "implement-trie-prefix-tree",
            "insert-delete-getrandom-o1",
            "integer-to-roman",
            "interleaving-string",
            "ipo",
            "is-subsequence",
            "isomorphic-strings",
            "jump-game",
            "jump-game-ii",
            "kth-largest-element-in-an-array",
            "length-of-last-word",
            "longest-consecutive-sequence",
            "longest-increasing-subsequence",
            "longest-substring-without-repeating-characters",
            "lru-cache",
            "majority-element",
            "max-points-on-a-line",
            "maximal-square",
            "maximum-subarray",
            "maximum-sum-circular-subarray",
            "merge-intervals",
            "merge-sorted-array",
            "min-stack",
            "minimum-genetic-mutation",
            "minimum-number-of-arrows-to-burst-balloons",
            "minimum-path-sum",
            "minimum-size-subarray-sum",
            "minimum-window-substring",
            "n-queens-ii",
            "number-of-1-bits",
            "number-of-islands",
            "palindrome-number",
            "plus-one",
            "product-of-array-except-self",
            "ransom-note",
            "remove-duplicates-from-sorted-array",
            "remove-duplicates-from-sorted-array-ii",
            "reverse-bits",
            "roman-to-integer",
            "rotate-array",
            "rotate-image",
            "search-a-2d-matrix",
            "search-in-rotated-sorted-array",
            "search-insert-position",
            "set-matrix-zeroes",
            "simplify-path",
            "single-number",
            "single-number-ii",
            "snakes-and-ladders",
            "sqrtx",
            "summary-ranges",
            "surrounded-regions",
            "text-justification",
            "trapping-rain-water",
            "triangle",
            "two-sum-ii-input-array-is-sorted",
            "unique-paths-ii",
            "valid-palindrome",
            "valid-parentheses",
            "valid-sudoku",
            "word-break",
            "word-ladder",
            "word-search",
            "zigzag-conversion",
        }
        # A reference this list does not name would lose its check the same
        # way once deleted, so a new one has to be added here too.
        self.assertEqual(
            expected,
            found,
            "the bank and this list differ: pin a new reference's id here",
        )
        GEN.check_references(GEN.read_json(GEN.JUDGE_SOURCE), directory)


if __name__ == "__main__":
    unittest.main()
