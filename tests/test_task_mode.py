"""Task sidecar acceptance and refusal at the instructor boundary."""

import ast
import copy
import json
import sys
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from problem_bank.bank import validated_problem_data  # noqa: E402
from problem_bank.rules import posed, validated_variant  # noqa: E402
from problem_bank.tasks import (  # noqa: E402
    DEFAULT_CHECKS,
    DEFAULTS,
    OMITTED,
    validated_sidecar,
    validated_sidecars,
)


def fixture(name="customized"):
    return json.loads((ROOT / "tests/fixtures/task-mode" / f"{name}.json").read_text())


def validate(data):
    return validated_sidecar(
        data["problem"], data["judge"], data["variant"], data.get("sidecar", OMITTED)
    )


class TaskSidecarTests(unittest.TestCase):
    def test_customized_and_uncustomized_records_load(self):
        custom = validate(fixture())
        self.assertEqual(custom["completionTargets"][0]["id"], "closer-branch")
        default = validate(fixture("uncustomized"))
        self.assertEqual(default["understandingChecks"], DEFAULT_CHECKS)
        self.assertEqual(default["completionTargets"], [])
        self.assertEqual(default["maxHintRungs"], 3)

    def test_custom_starter_remains_partial_and_valid_after_variant_renames(self):
        data = fixture()
        shipped, graded = posed(data["problem"], data["judge"], data["variant"])
        code = shipped["starterCode"]["python"]
        self.assertEqual(code.count("TASK_COMPLETE_CLOSER"), 1)
        ast.parse(code)
        namespace = {}
        exec(code, namespace)
        run = getattr(namespace["Solution"](), graded["entry"])
        results = [run(*case["input"]) == case["expected"] for case in graded["cases"]]
        self.assertEqual(len(results), 7)
        self.assertTrue(any(results))
        self.assertFalse(all(results))

    def test_fixtures_pass_existing_bank_structure_checks(self):
        for name in ("customized", "uncustomized"):
            data = fixture(name)
            self.assertEqual(
                len(validated_problem_data([data["problem"]], lobby_links=False)), 1
            )
            validated_variant(data["problem"], data["judge"], data["variant"])
        data = fixture("uncustomized")
        bank = json.loads((ROOT / "problem-bank/problems.json").read_text())
        # The sequel and sibling are the lobby's, and a task carries neither.
        row = next(row for row in bank if row["id"] == "two-sum")
        self.assertEqual(
            data["problem"],
            {key: row[key] for key in row if key not in {"sequel", "sibling"}},
        )
        # A task leaves the interviewer's private probes, reference
        # complexity and limit marks behind, since a task package has a schema
        # of its own.
        private = {"probes", "referenceComplexity", "limitClarifications"}
        for name in ("judges", "variants"):
            source = json.loads((ROOT / "problem-bank" / f"{name}.json").read_text())
            entry = {
                key: value
                for key, value in source["two-sum"].items()
                if key not in private
            }
            self.assertEqual(data["judge" if name == "judges" else "variant"], entry)

    def test_distinct_targets_cannot_share_or_overlap_a_marker(self):
        for marker in ("TASK_COMPLETE_CLOSER", "TASK"):
            data = fixture()
            other = copy.deepcopy(data["sidecar"]["completionTargets"][0])
            other.update(id="another-branch", marker=marker)
            data["sidecar"]["completionTargets"].append(other)
            with (
                self.subTest(marker=marker),
                self.assertRaisesRegex(ValueError, "marker"),
            ):
                validate(data)

    def test_marker_is_checked_after_variant_renames(self):
        data = fixture()
        data["sidecar"]["completionTargets"][0]["marker"] = "TASK"
        data["problem"]["starterCode"]["python"] = "# TASK"
        data["variant"]["terms"] = {"TASK": "OTHER"}
        with self.assertRaisesRegex(ValueError, "marker"):
            validate(data)

    def test_literal_braces_beside_variables_are_valid(self):
        data = fixture()
        data["sidecar"]["interactionPrompt"] = "{ {{title}} {"
        self.assertEqual(validate(data)["interactionPrompt"], "{ {{title}} {")
        data["sidecar"]["interactionPrompt"] = "{" + "{{title}}" + "{"
        validate(data)

    def test_hint_ceiling_is_independent_of_ladder_length(self):
        data = fixture()
        data["variant"]["hints"] = ["one"] * 5
        data["sidecar"]["maxHintRungs"] = 4
        with self.assertRaisesRegex(ValueError, "maxHintRungs"):
            validate(data)

    def test_default_artifact_shape_and_duration_bounds(self):
        numeric = {
            "durationMin",
            "maxHintRungs",
            "extraChecks",
            "wrapUpSeconds",
            "wrapUpChecks",
            "nudgeIdleSeconds",
            "nudgeIntervalSeconds",
            "codeReviewNudges",
            "pinDigits",
            "taskBytes",
            "setBytes",
            "revisionSnapshots",
            "publicRunSummaries",
            "evidenceRevisions",
            "pendingAdmissionSeconds",
            "promptBytes",
            "fetchSeconds",
            "coreChecks",
            "runCaptureSeconds",
            "wrapUpAnswerSeconds",
            "reviewBytes",
            "reviewRetentionSeconds",
            "reviewDeliverySeconds",
            "lookAwaySeconds",
            "fullscreenGraceSeconds",
            "fullscreenReturns",
            "kdfIterations",
            "codeBytes",
        }
        self.assertEqual(
            set(DEFAULTS),
            numeric | {"language", "understandingChecks", "interactionPrompt"},
        )
        self.assertTrue(
            all(type(DEFAULTS[key]) is int and DEFAULTS[key] > 0 for key in numeric)
        )
        self.assertEqual(len(DEFAULT_CHECKS), DEFAULTS["coreChecks"])
        config = (ROOT / "src/config.rs").read_text()
        bounds = [
            int(re.search(rf"pub const {name}: u32 = ([0-9]+);", config).group(1))
            for name in ("MIN_DURATION_MIN", "MAX_DURATION_MIN")
        ]
        from problem_bank.task_package import DURATION_BOUNDS

        self.assertEqual(list(DURATION_BOUNDS), bounds)
        package_rs = (ROOT / "src/tasks/package.rs").read_text()
        grace_top = re.search(
            r"pub const MAX_FULLSCREEN_GRACE_SECONDS: u64 = ([0-9]+);", package_rs
        )
        from problem_bank.task_package import FULLSCREEN_GRACE_BOUNDS

        self.assertEqual(FULLSCREEN_GRACE_BOUNDS, (0, int(grace_top.group(1))))
        self.assertLessEqual(
            DEFAULTS["fullscreenGraceSeconds"], FULLSCREEN_GRACE_BOUNDS[1]
        )
        self.assertLessEqual(bounds[0], DEFAULTS["durationMin"])
        self.assertLessEqual(DEFAULTS["durationMin"], bounds[1])

    def test_rejects_unknown_fields_at_every_sidecar_level(self):
        for field in (None, "completionTargets", "understandingChecks"):
            data = fixture()
            target = data["sidecar"] if field is None else data["sidecar"][field][0]
            target["unknown"] = True
            with (
                self.subTest(field=field),
                self.assertRaisesRegex(ValueError, "exactly"),
            ):
                validate(data)

    def test_rejects_unknown_and_boolean_versions(self):
        for version in (0, 2, True, 1.0, "1", None):
            data = fixture()
            data["sidecar"]["promptVersion"] = version
            with (
                self.subTest(version=version),
                self.assertRaisesRegex(ValueError, "promptVersion"),
            ):
                validate(data)

    def test_rejects_missing_and_duplicate_markers(self):
        for replacement in ("", "TASK_COMPLETE_CLOSER TASK_COMPLETE_CLOSER"):
            data = fixture()
            data["problem"]["starterCode"]["python"] = replacement
            with (
                self.subTest(replacement=replacement),
                self.assertRaisesRegex(ValueError, "marker"),
            ):
                validate(data)

    def test_rejects_ambiguous_unresolved_and_duplicate_cases(self):
        for mode in ("ambiguous", "unresolved", "duplicate"):
            data = fixture()
            if mode == "ambiguous":
                data["judge"]["cases"].append(copy.deepcopy(data["judge"]["cases"][4]))
            elif mode == "unresolved":
                data["sidecar"]["requiredCases"] = ["nested"]
            else:
                data["sidecar"]["requiredCases"] *= 2
            with (
                self.subTest(mode=mode),
                self.assertRaisesRegex(ValueError, "required case"),
            ):
                validate(data)

    def test_rejects_unknown_and_malformed_variables(self):
        for prompt in (
            "Ask {{optimal}}",
            "Ask {{title",
            "Ask title}}",
            "Ask {{ title }}",
        ):
            data = fixture()
            data["sidecar"]["interactionPrompt"] = prompt
            with (
                self.subTest(prompt=prompt),
                self.assertRaisesRegex(ValueError, "variable"),
            ):
                validate(data)

    def test_rejects_oversize_utf8_prompt(self):
        data = fixture()
        # Byte width, rather than character count, sets the prompt budget.
        data["sidecar"]["interactionPrompt"] = "\u00e9" * 2049
        with self.assertRaisesRegex(ValueError, "4096 bytes"):
            validate(data)

    def test_rejects_hints_above_ladder(self):
        for limit in (4, -1, True, "3", 3.0):
            data = fixture()
            data["sidecar"]["maxHintRungs"] = limit
            with (
                self.subTest(limit=limit),
                self.assertRaisesRegex(ValueError, "maxHintRungs"),
            ):
                validate(data)

    def test_refuses_duplicate_ids_invalid_languages_and_rubrics(self):
        for mode in ("target", "check", "language", "rubric", "marker"):
            data = fixture()
            sidecar = data["sidecar"]
            if mode == "target":
                sidecar["completionTargets"].append(
                    copy.deepcopy(sidecar["completionTargets"][0])
                )
            elif mode == "check":
                sidecar["understandingChecks"][1]["id"] = "trace"
            elif mode == "language":
                sidecar["completionTargets"][0]["language"] = "javascript"
            elif mode == "marker":
                sidecar["completionTargets"][0]["marker"] = "bad marker"
            else:
                sidecar["rubricProfile"] = "hiring"
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                validate(data)

    def test_a_task_may_lower_the_compiler_optimization_and_never_raise_it(self):
        data = fixture()
        self.assertNotIn("optimization", validate(data))
        data["sidecar"]["languages"] = ["python", "c"]
        for level in ("O0", "O1"):
            data["sidecar"]["optimization"] = level
            self.assertEqual(validate(data)["optimization"], level)
        for bad in ("O2", "O3", "o1", "-O1", 1, None):
            data["sidecar"]["optimization"] = bad
            with (
                self.subTest(bad=bad),
                self.assertRaisesRegex(ValueError, "optimization is O0 or O1"),
            ):
                validate(data)
        # Nothing to apply it to: no C or C++ is offered.
        data["sidecar"]["optimization"] = "O1"
        for languages in (["python"], ["python", "javascript", "java"]):
            data["sidecar"]["languages"] = languages
            with (
                self.subTest(languages=languages),
                self.assertRaisesRegex(ValueError, "needs C or C"),
            ):
                validate(data)

    def test_a_task_may_name_the_explainers_the_page_builds_in(self):
        data = fixture()
        self.assertNotIn("explainers", validate(data))
        data["sidecar"]["explainers"] = ["cube"]
        self.assertEqual(validate(data)["explainers"], ["cube"])
        # A package names one and cannot supply its own, or name one twice.
        for bad in ([], ["cube", "cube"], ["maze"], ["Cube"], "cube", None, [1]):
            data["sidecar"]["explainers"] = bad
            with (
                self.subTest(bad=bad),
                self.assertRaisesRegex(ValueError, "explainers are a list"),
            ):
                validate(data)

    def test_a_compiled_language_needs_the_types_its_harness_is_built_from(self):
        data = fixture()
        data["sidecar"]["languages"] = ["python", "cpp"]
        self.assertEqual(validate(data)["languages"], ["python", "cpp"])
        for name, damage in (
            ("no parameter types", lambda judge: judge.pop("paramTypes")),
            ("no return type", lambda judge: judge.pop("returnType")),
            ("short parameter types", lambda judge: judge.update(paramTypes=[])),
            ("output past the parameters", lambda judge: judge.update(outputParam=1)),
        ):
            broken = copy.deepcopy(data)
            damage(broken["judge"])
            with (
                self.subTest(name),
                self.assertRaisesRegex(
                    ValueError, "compiled languages need parameter and return types"
                ),
            ):
                validate(broken)
            # The browser languages build no typed harness.
            broken["sidecar"]["languages"] = ["python", "javascript"]
            validate(broken)

    def test_rejects_missing_fields_and_wrong_types(self):
        for key in fixture()["sidecar"]:
            data = fixture()
            del data["sidecar"][key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate(data)
        for key in ("completionTargets", "understandingChecks", "requiredCases"):
            data = fixture()
            data["sidecar"][key] = {}
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate(data)

    def test_explicit_null_is_not_an_omitted_sidecar(self):
        data = fixture()
        data["sidecar"] = None
        with self.assertRaises(ValueError):
            validate(data)

    def test_bank_refuses_orphan_sidecars(self):
        data = fixture()
        with self.assertRaisesRegex(ValueError, "unknown task id"):
            validated_sidecars([data["problem"]], {}, {}, {"unknown": data["sidecar"]})

    def test_returned_sidecar_does_not_alias_input_or_defaults(self):
        data = fixture()
        validated = validate(data)
        validated["completionTargets"][0]["goal"] = "changed"
        self.assertNotEqual(data["sidecar"]["completionTargets"][0]["goal"], "changed")
        default = validate(fixture("uncustomized"))
        default["understandingChecks"][0]["question"] = "changed"
        self.assertNotEqual(DEFAULT_CHECKS[0]["question"], "changed")

    def test_judge_indexes_stay_within_what_codetrial_reads(self):
        from problem_bank.task_structure import judge_options

        judge_options({"kind": "function", "outputParam": 2**64 - 1})
        for value in (-1, 2**64, True):
            with self.subTest(value=value), self.assertRaises(ValueError):
                judge_options({"kind": "function", "outputParam": value})

    def test_prefix_and_cycle_indexes_must_name_a_parameter(self):
        from problem_bank.task_structure import judge_options

        # The loader refuses an index past the parameters, so packaging does.
        for key in ("outputPrefixParam", "cyclePosParam"):
            judge = {"kind": "function", "paramNames": ["a", "b"]}
            judge_options({**judge, key: 1})
            with self.subTest(key=key), self.assertRaises(ValueError):
                judge_options({**judge, key: 2})

    def test_every_parameter_type_needs_a_name(self):
        from problem_bank.task_structure import judge_options

        judge_options({"paramNames": ["a", "b"], "paramTypes": ["integer"]})
        with self.assertRaises(ValueError):
            judge_options({"paramNames": ["a"], "paramTypes": ["integer"] * 2})

    def test_approx_number_cases_expect_a_number_or_a_flat_list(self):
        from problem_bank.task_structure import judge_options

        def judge(expected):
            cases = [{"label": "row", "input": [], "expected": expected}]
            return {"kind": "function", "checker": "approxNumber", "cases": cases}

        for expected in (2, 2.5, [], [1, 2.5]):
            with self.subTest(expected=expected):
                judge_options(judge(expected))
        nested = [[1, 2.5], [2, 0.5]]
        for expected in (nested, [1, [2]], [1, None], None, True, "2.5"):
            with (
                self.subTest(expected=expected),
                self.assertRaisesRegex(ValueError, "'row' expects neither"),
            ):
                judge_options(judge(expected))
        # The other checkers compare nested values.
        judge_options({**judge(nested), "checker": "exact"})

    def test_approx_number_cannot_judge_a_class(self):
        from problem_bank.task_structure import judge_options

        case = {"label": "row", "input": [["Mean"], [[]]], "expected": [1]}
        judge = {"kind": "class", "className": "Mean", "cases": [case]}
        judge_options({**judge, "checker": "exact"})
        with self.assertRaisesRegex(ValueError, "cannot judge a class"):
            judge_options({**judge, "checker": "approxNumber"})


if __name__ == "__main__":
    unittest.main()
