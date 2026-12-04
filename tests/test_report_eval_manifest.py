"""The report-evaluation manifest's semantic variants change what the code does.

Each semantic variant is the positive sensitivity control of its item: the
report should move because the candidate's code got better or worse. A patch
that swaps one failing program for another failing program changes nothing a
grader could see, and the control silently tests nothing. The fixture code is
authored here, two-sum in Python, so this runs it on the same cases each time.
"""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "tests/fixtures/report-eval/manifest.json"

# Two-sum cases: one pair of positions answers each.
CASES = [
    (([2, 7, 11, 15], 9), {0, 1}),
    (([3, 2, 4], 6), {1, 2}),
    (([3, 3], 6), {0, 1}),
]


def passes(code):
    """How many of CASES the authored `two_sum` gets right."""
    namespace = {}
    exec(code, namespace)  # the manifest's own authored fixture code
    passed = 0
    for (nums, target), want in CASES:
        # A fixture that raises is a broken fixture, so it fails loudly.
        got = namespace["two_sum"](list(nums), target)
        passed += isinstance(got, (list, tuple)) and set(got) == want and len(got) == 2
    return passed


class SemanticVariantTests(unittest.TestCase):
    def test_every_semantic_variant_changes_how_many_cases_pass(self):
        manifest = json.loads(MANIFEST.read_text())
        for item in manifest["items"]:
            base = item["input"]["final_code"]
            for variant in item["variants"]:
                if variant["family"] != "semantic":
                    continue
                patched = variant["patch"].get("final_code", base)
                with self.subTest(item=item["id"]):
                    self.assertNotEqual(passes(base), passes(patched))

    def test_the_counter_tells_working_code_from_failing_code(self):
        working = (
            "def two_sum(nums, target):\n"
            "    seen = {}\n"
            "    for i, n in enumerate(nums):\n"
            "        if target - n in seen:\n"
            "            return [seen[target - n], i]\n"
            "        seen[n] = i\n"
            "    return []"
        )
        self.assertEqual(passes(working), 3)
        self.assertEqual(passes("def two_sum(nums, target): return []"), 0)
        self.assertEqual(passes("def two_sum(nums, target): return [0, 0]"), 0)


if __name__ == "__main__":
    unittest.main()
