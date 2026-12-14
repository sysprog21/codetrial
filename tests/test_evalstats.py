"""scripts/evalstats.py against published values where a source gives one.

A value with a source named beside it is that source's; the rest are
regression pins computed here, checked against a closed form where one
exists, so a change that breaks a method fails here rather than in a
report."""

import itertools
import math
import random
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import evalstats as E  # noqa: E402


def rounded(pair, places=4):
    return tuple(round(value, places) for value in pair)


class ProportionTests(unittest.TestCase):
    def test_wilson_and_clopper_pearson_match_their_closed_forms(self):
        self.assertEqual(rounded(E.prop_ci(81, 263)["interval"]), (0.2553, 0.3662))
        self.assertEqual(
            rounded(E.prop_ci(81, 263, "clopper_pearson")["interval"]), (0.2527, 0.3676)
        )
        self.assertEqual(
            rounded(E.prop_ci(3, 13, "clopper_pearson")["interval"]), (0.0504, 0.5381)
        )
        self.assertEqual(rounded(E.prop_ci(3, 13)["interval"]), (0.0818, 0.5026))

    def test_zero_successes_keep_a_width(self):
        # A normal-approximation interval collapses to zero width here
        # (Bowyer et al., ICML 2025); neither of these may. Clopper-Pearson
        # at zero is the closed form 1 - (alpha / 2)^(1 / n).
        self.assertEqual(
            rounded(E.prop_ci(0, 10, "clopper_pearson")["interval"]), (0.0, 0.3085)
        )
        self.assertAlmostEqual(
            E.prop_ci(0, 10, "clopper_pearson")["interval"][1], 1 - 0.025**0.1, 6
        )
        self.assertEqual(rounded(E.prop_ci(0, 10)["interval"]), (0.0, 0.2775))

    def test_the_one_sided_upper_bound_at_zero_is_near_three_over_n(self):
        # Closed form 1 - alpha^(1 / n); the rule of three approximates it.
        self.assertAlmostEqual(E.upper_bound(0, 10), 1 - 0.05**0.1, 6)
        self.assertAlmostEqual(E.upper_bound(0, 100), 3 / 100, 3)
        self.assertEqual(E.upper_bound(5, 5), 1.0)
        self.assertGreater(E.upper_bound(1, 10), E.upper_bound(0, 10))

    def test_the_exact_binomial_test(self):
        # R's binom.test documentation: Mendel's peas, 682 of 925 against
        # 3/4, p-value 0.3825.
        self.assertEqual(round(E.binom_test(682, 925, 0.75), 4), 0.3825)
        self.assertAlmostEqual(E.binom_test(3, 10, 0.5), 0.34375, places=12)
        self.assertAlmostEqual(E.binom_test(0, 5, 0.5, "less"), 1 / 32)

    def test_a_small_arm_says_so(self):
        self.assertTrue(E.prop_ci(1, 4)["warnings"])
        self.assertFalse(E.prop_ci(10, 40)["warnings"])


class TwoArmTests(unittest.TestCase):
    def test_fisher_on_the_tea_tasting_table(self):
        # R's fisher.test documentation, Fisher's tea-tasting table: 3 of 4
        # cups called right against 1 of 4, one-sided p 0.2429, two-sided
        # 0.4857.
        self.assertEqual(round(E.fisher_greater(3, 4, 1, 4), 4), 0.2429)
        self.assertEqual(round(E.fisher_two_sided(3, 4, 1, 4), 4), 0.4857)
        self.assertEqual(E.fisher_two_sided(0, 5, 0, 5), 1.0)

    def test_fisher_one_sided_and_its_mid_p(self):
        self.assertEqual(round(E.fisher_greater(7, 10, 1, 10), 5), 0.00988)
        # The mid-p counts half the observed table, so it is smaller.
        self.assertLess(
            E.fisher_greater(7, 10, 1, 10, mid=True), E.fisher_greater(7, 10, 1, 10)
        )
        self.assertEqual(E.fisher_greater(0, 5, 3, 5), 1.0)

    def test_a_permutation_on_binary_sessions_is_fisher(self):
        before = [1.0] * 6 + [0.0]
        after = [0.0]
        permutation = E.permutation_sessions(before, after)
        self.assertEqual(permutation["method"], "exact")
        self.assertAlmostEqual(
            permutation["p"], E.fisher_greater(6, 7, 0, 1), places=12
        )

    def test_a_sampled_permutation_p_is_never_zero(self):
        # comb(60, 30) relabellings is past the enumeration limit, and no
        # sampled one reaches the observed split; counting the observed
        # labelling keeps the p at 1 / (draws + 1).
        result = E.permutation_sessions([1.0] * 30, [0.0] * 30)
        self.assertTrue(result["method"].startswith("monte carlo"))
        self.assertEqual(result["p"], 1 / 100_001)

    def test_newcombe_independent_difference_matches_the_score_interval(self):
        result = E.newcombe_difference(2, 11, 0, 4)
        lo, hi = result["interval"]
        self.assertAlmostEqual(lo, -0.47698056)
        self.assertAlmostEqual(hi, 0.32514371)

    def test_four_sessions_an_arm_can_show_an_effect(self):
        # 4 of 4 against 0 of 4: one-sided Fisher 1 / 70, so a small arm is
        # not by itself a reason no test can show anything.
        result = E.compare_arms(4, 4, 0, 4)
        self.assertAlmostEqual(result["fisher_before_greater"], 1 / 70)
        self.assertLess(result["after_minus_before"]["difference"], 0)
        self.assertGreater(result["fisher_two_sided"], result["fisher_before_greater"])


def mann_whitney_by_listing(x, y):
    """The two-sided p over every relabelling, listed one by one."""
    pooled, m, n = x + y, len(x), len(y)

    def u(chosen):
        rest = [pooled[i] for i in range(len(pooled)) if i not in chosen]
        return sum(
            (a > b) + (a == b) / 2 for a in (pooled[i] for i in chosen) for b in rest
        )

    us = [u(c) for c in itertools.combinations(range(m + n), m)]
    observed = abs(u(range(m)) - m * n / 2)
    return sum(abs(v - m * n / 2) >= observed for v in us) / len(us)


def mann_whitney_by_no_ties_table(x, y):
    """The p read from the no-ties null distribution of U, as a pilot did."""
    m, n = len(x), len(y)
    table = {(0, j): [1] for j in range(n + 1)} | {(i, 0): [1] for i in range(m + 1)}
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            out = [0] * (i * j + 1)
            for k, c in enumerate(table[i - 1, j]):
                out[k + j] += c
            for k, c in enumerate(table[i, j - 1]):
                out[k] += c
            table[i, j] = out
    counts = table[m, n]
    k = round(sum((a > b) + (a == b) / 2 for a in x for b in y))
    return min(1.0, 2 * min(sum(counts[: k + 1]), sum(counts[k:])) / sum(counts))


class MannWhitneyTests(unittest.TestCase):
    def test_the_p_equals_listing_every_relabelling(self):
        rng = random.Random(5)
        for m, n in ((3, 4), (4, 4), (5, 3), (6, 6)):
            for name, draw in (
                ("no ties", lambda: rng.random()),
                ("ties", lambda: rng.randrange(4)),
            ):
                x = [draw() for _ in range(m)]
                y = [draw() for _ in range(n)]
                with self.subTest(m=m, n=n, data=name):
                    self.assertAlmostEqual(
                        E.mann_whitney(x, y)["p"], mann_whitney_by_listing(x, y), 12
                    )

    def test_ties_are_not_read_from_a_no_ties_table(self):
        # Pooled 5 6 7 7 7 7 8 9: the observed split is the most extreme,
        # and 6 of the C(4, 2) ways to place the tied 7s give it at each
        # end, so p = 12 / 70. A no-ties table gives 8 / 70, too small.
        x, y = [7, 7, 8, 9], [5, 6, 7, 7]
        result = E.mann_whitney(x, y)
        self.assertAlmostEqual(result["p"], 12 / 70)
        self.assertAlmostEqual(result["min_p"], 12 / 70)
        self.assertEqual(result["u"], 14)
        self.assertEqual(result["x_larger"], 14 / 16)
        self.assertAlmostEqual(mann_whitney_by_no_ties_table(x, y), 8 / 70)
        # Without ties the table is right, so only the tied case tells them apart.
        x, y = [7, 7.5, 8, 9], [5, 6, 6.5, 7.25]
        self.assertAlmostEqual(
            E.mann_whitney(x, y)["p"], mann_whitney_by_no_ties_table(x, y)
        )

    def test_the_smallest_p_depends_on_the_sessions(self):
        # Three a side: 2 / C(6, 3) = 0.1, so no data can reach 0.05.
        self.assertAlmostEqual(E.mann_whitney([1, 2, 3], [4, 5, 6])["p"], 0.1)
        self.assertAlmostEqual(E.mann_whitney([1, 2, 3], [4, 5, 6])["min_p"], 0.1)
        rng = random.Random(9)
        x = [rng.random() for _ in range(12)]
        y = [rng.random() + 1 for _ in range(12)]
        result = E.mann_whitney(x, y)
        self.assertEqual(result["min_p"], 2 / math.comb(24, 12))
        self.assertEqual(result["p"], result["min_p"])
        self.assertEqual(result["x_larger"], 0.0)

    def test_identical_values_give_no_evidence(self):
        result = E.mann_whitney([5, 5], [5, 5, 5])
        self.assertEqual(
            (result["p"], result["min_p"], result["x_larger"]), (1, 1, 0.5)
        )
        with self.assertRaises(ValueError):
            E.mann_whitney([], [1])

    def test_ties_can_lower_the_smallest_p_when_samples_are_unequal(self):
        # One value against four: untied, the extreme split is one of two of
        # five, 0.4. With the 1s tied, a lone 2 on one side is the only split
        # that far from the centre: one of five, 0.2.
        x, y = [1], [1, 1, 1, 2]
        pooled = x + y
        listed = min(
            mann_whitney_by_listing(
                [pooled[i] for i in chosen],
                [pooled[i] for i in range(5) if i not in chosen],
            )
            for chosen in itertools.combinations(range(5), 1)
        )
        result = E.mann_whitney(x, y)
        self.assertAlmostEqual(result["min_p"], listed)
        self.assertAlmostEqual(result["min_p"], 0.2)
        self.assertAlmostEqual(result["p"], mann_whitney_by_listing(x, y))
        self.assertAlmostEqual(E.mann_whitney([1], [2, 3, 4, 5])["min_p"], 0.4)

    def test_either_sample_first_gives_the_same_p(self):
        rng = random.Random(11)
        x = [rng.randrange(5) for _ in range(9)]
        y = [rng.randrange(5) for _ in range(4)]
        forward, backward = E.mann_whitney(x, y), E.mann_whitney(y, x)
        self.assertAlmostEqual(forward["p"], backward["p"], 12)
        self.assertAlmostEqual(forward["min_p"], backward["min_p"], 12)
        self.assertEqual(forward["u"] + backward["u"], 36)
        self.assertAlmostEqual(forward["p"], mann_whitney_by_listing(x, y), 12)

    def test_random_tied_samples_match_listing_every_relabelling(self):
        # Few distinct values put tied groups at both ends, where the closed
        # form for min_p could go wrong; sizes run both ways round.
        rng = random.Random(97)
        for m, n in [(1, 4), (4, 1), (2, 5), (5, 2), (3, 6), (6, 3), (4, 4)]:
            for _ in range(15):
                x = [rng.randrange(3) for _ in range(m)]
                y = [rng.randrange(3) for _ in range(n)]
                pooled = x + y
                spreads = [
                    abs(
                        sum(
                            (pooled[i] > pooled[j]) + (pooled[i] == pooled[j]) / 2
                            for i in chosen
                            for j in range(m + n)
                            if j not in chosen
                        )
                        - m * n / 2
                    )
                    for chosen in itertools.combinations(range(m + n), m)
                ]
                widest = max(spreads)
                listed_min_p = sum(s >= widest for s in spreads) / len(spreads)
                result = E.mann_whitney(x, y)
                self.assertAlmostEqual(
                    result["p"], mann_whitney_by_listing(x, y), 12, (x, y)
                )
                self.assertAlmostEqual(result["min_p"], listed_min_p, 12, (x, y))

    def test_large_samples_are_sampled_with_a_fixed_seed(self):
        # 200 a side would fill a table of tens of millions of big integers
        # once per value; past the bound the relabellings are sampled.
        # Swapping 199 and 200 puts the split one step in from an extreme, so
        # the shortcut does not apply and the relabellings are sampled.
        x = [float(i) for i in range(199)] + [200.0]
        y = [199.0] + [float(i) for i in range(201, 400)]
        result = E.mann_whitney(x, y)
        self.assertTrue(result["method"].startswith("sampled"), result["method"])
        # Only 4 of C(400, 200) splits lie this far, so no sampled split does;
        # the observed one is counted.
        self.assertEqual(result["p"], 1 / 100_001)
        self.assertEqual(E.mann_whitney(x, y)["p"], result["p"])
        self.assertEqual(result["min_p"], 2 / math.comb(400, 200))
        self.assertEqual(result["x_larger"], 1 / 40_000)
        self.assertTrue(E.mann_whitney([1, 2], [3, 4])["method"].startswith("exact"))

    def test_an_extreme_split_past_the_bound_is_min_p_without_sampling(self):
        # Only the extremes lie this far, so p is min_p; 200 a side is past
        # MAX_RANK_WORK, so without the shortcut this would sample.
        x = [float(i) for i in range(200)]
        y = [float(i) for i in range(200, 400)]
        result = E.mann_whitney(x, y)
        self.assertTrue(result["method"].startswith("exact"), result["method"])
        self.assertEqual(result["p"], 2 / math.comb(400, 200))
        self.assertEqual(result["p"], result["min_p"])
        self.assertEqual(result["x_larger"], 0.0)

    def test_the_table_is_built_over_the_smaller_sample(self):
        # Over the 1000 values the table would pass the bound; over the one
        # value it is small, so a lone session against many stays exact.
        result = E.mann_whitney([float(i) for i in range(1000)], [0.5])
        self.assertTrue(result["method"].startswith("exact"), result["method"])
        # 0.5 ranks second of 1001; ranks 1, 2, 1000 and 1001 are as extreme.
        self.assertAlmostEqual(result["p"], 4 / 1001, 15)

    def test_a_sampled_p_does_not_fall_below_min_p(self):
        # The tied 0s and 3s are the extremes, so min_p is 60/1000; the lone 1
        # sits one value in, exact p 61/1000. Sampled, the estimate lands
        # either side of it, under 0.06 at seed 3.
        x, y = [1.0], [0.0] * 30 + [2.0] * 939 + [3.0] * 30
        self.assertAlmostEqual(E.mann_whitney(x, y)["p"], 0.061, 15)
        with mock.patch.object(E, "MAX_RANK_WORK", 0):
            for seed in range(5):
                result = E.mann_whitney(x, y, seed=seed)
                self.assertTrue(result["method"].startswith("sampled"))
                self.assertAlmostEqual(result["min_p"], 0.06, 15)
                self.assertGreaterEqual(result["p"], result["min_p"], seed)

    def test_a_split_on_the_centre_is_p_1_without_sampling(self):
        # Every relabelling lies at least as far as the centre. 100 a side is
        # past MAX_RANK_WORK, so without the shortcut this would sample.
        values = [1.0] * 100 + [2.0] * 100
        result = E.mann_whitney(values, values)
        self.assertEqual(result["p"], 1.0)
        self.assertTrue(result["method"].startswith("exact"), result["method"])

    def test_a_sampled_p_agrees_with_the_exact_p_and_repeats_with_its_seed(self):
        # Eight a side with ties and an exact p near 0.07, where a one-sided
        # or wrongly centred count would land far from it.
        x, y = [4, 2, 5, 2, 5, 5, 5, 4], [1, 4, 2, 6, 1, 2, 1, 3]
        exact = E.mann_whitney(x, y)
        self.assertTrue(exact["method"].startswith("exact"), exact["method"])
        with mock.patch.object(E, "MAX_RANK_WORK", 0):
            sampled = E.mann_whitney(x, y)
            again = E.mann_whitney(x, y)
            other = E.mann_whitney(x, y, seed=1)
        self.assertTrue(sampled["method"].startswith("sampled"), sampled["method"])
        # Five standard errors of a share near 0.07 over 100000 draws, about
        # 0.004: the seed is fixed, so this only has to hold for it.
        p = exact["p"]
        tolerance = 5 * math.sqrt(p * (1 - p) / 100_000)
        self.assertLess(abs(sampled["p"] - p), tolerance, (sampled["p"], p))
        self.assertEqual(sampled["p"], again["p"])
        self.assertNotEqual(sampled["p"], other["p"])


class PairedTests(unittest.TestCase):
    def test_mcnemar_on_the_agresti_presidential_approval_table(self):
        # R's mcnemar.test documentation example prints 16.8178 with its
        # default correction; correct = FALSE gives 17.3559.
        asymptotic = E.mcnemar(150, 86, "asymptotic")
        self.assertEqual(round(asymptotic["chi2"], 4), 17.3559)
        self.assertEqual(round(asymptotic["chi2_corrected"], 4), 16.8178)
        self.assertAlmostEqual(E.mcnemar(150, 86, "exact")["p"], 3.716e-05, places=7)

    def test_mcnemar_mid_p_against_exact(self):
        # Fagerland, Lydersen and Laake (2013), mid-p = 2 * (P(X <= k) - P(X = k) / 2).
        self.assertEqual(E.mcnemar(1, 7, "exact")["p"], 0.0703125)
        self.assertEqual(E.mcnemar(1, 7, "midp")["p"], 0.0390625)
        self.assertEqual(E.mcnemar(0, 0)["p"], 1.0)

    def test_the_continuity_correction_never_goes_negative(self):
        # |b - c| = 0 would give (0 - 1)^2 / n without the clamp.
        self.assertEqual(E.mcnemar(1, 1, "asymptotic")["chi2_corrected"], 0.0)

    def test_newcombe_paired_matches_his_table_three(self):
        # Newcombe (1998), Statistics in Medicine 17:2635, Table III, method 10.
        self.assertEqual(
            rounded(E.newcombe_paired(36, 12, 2, 0)["interval"]), (0.0569, 0.3404)
        )
        self.assertEqual(
            rounded(E.newcombe_paired(36, 14, 0, 0)["interval"]), (0.1528, 0.4167)
        )

    def test_paired_cases_flip_signs_over_cases_not_generations(self):
        before = {"a": [1, 1, 1, 1, 1], "b": [1, 1, 1, 1, 0], "c": [0, 0, 0, 0, 0]}
        after = {"a": [0, 0, 0, 0, 0], "b": [0, 0, 0, 0, 0], "c": [0, 0, 0, 0, 0]}
        result = E.paired_cases(before, after)
        self.assertEqual(result["cases"], 3)
        self.assertAlmostEqual(result["mean_difference"], -0.6)
        # 2^3 sign patterns over the three cases. The third case's
        # difference is zero, so its sign changes nothing: the four patterns
        # that give the first two cases the same sign reach |-0.6|.
        self.assertEqual(result["p"], 4 / 8)
        self.assertEqual(result["method"], "exact sign flip")
        self.assertTrue(result["warnings"])
        self.assertEqual(result["before"]["repeats"], [5, 5, 5])

    def test_unequal_repeats_make_the_sign_flip_approximate(self):
        # One generation before and ten after at the same rate: the
        # difference is not symmetric about zero, so the p is only a guide.
        result = E.paired_cases({"a": [1], "b": [0]}, {"a": [0] * 10, "b": [1] * 10})
        self.assertEqual(result["method"], "sign flip, approximate")
        self.assertTrue(any("unequal repeats" in w for w in result["warnings"]))

    def test_constant_outcomes_give_no_design_effect(self):
        summary = E.cluster_summary([[0, 0], [0, 0]])
        self.assertTrue(math.isnan(summary["design_effect"]))

    def test_a_case_with_no_outcome_in_an_arm_is_unmatched(self):
        result = E.paired_cases({"a": [1, 0], "b": []}, {"a": [0, 0], "b": [1]})
        self.assertEqual(result["cases"], 1)
        self.assertEqual(result["unmatched"], ["b"])

    def test_the_asymptotic_mcnemar_tail_does_not_round_to_zero(self):
        p = E.mcnemar(72, 0, "asymptotic")["p"]
        self.assertGreater(p, 0)
        self.assertAlmostEqual(p / 2.152e-17, 1, places=2)

    def test_an_impossible_icc_gives_no_design_effect(self):
        # Two half-positive sessions of sizes 2 and 8: the ANOVA ICC is
        # below what those sizes allow, which would make the effect negative.
        summary = E.cluster_summary([[0, 1], [0, 1, 0, 1, 0, 1, 0, 1]])
        self.assertTrue(math.isnan(summary["design_effect"]))
        self.assertTrue(any("no design effect" in w for w in summary["warnings"]))

    def test_kappa_is_undefined_when_both_raters_use_one_category(self):
        self.assertTrue(math.isnan(E.cohen_kappa(["x"] * 6, ["x"] * 6)))

    def test_power_at_the_rejection_line_is_exact(self):
        # One session each, all before and none after, at alpha 0.5: the p is
        # exactly 0.5, which rejects, so the power is 1.
        self.assertEqual(E.power_sessions(1, 1, 0, alpha=0.5), 1.0)

    def test_a_near_tie_permutation_keeps_its_tolerance(self):
        result = E.permutation_sessions([1.0], [1.0 - 1.5e-12])
        self.assertEqual(result["p"], 0.5)

    def test_tiny_masses_do_not_underflow_to_zero(self):
        # 100 of 150 at rate 0.0004: the tail is about 3.17e-300, which a
        # float holds, though 0.0004**100 alone does not.
        self.assertAlmostEqual(
            E.binom_test(100, 150, 0.0004, "greater") / 3.17e-300, 1, places=2
        )
        self.assertGreater(E.power_sessions(8, 0.0001), 0)

    def test_the_paired_error_uses_the_sample_variance(self):
        # Differences 0 and 1: sample SD 0.707 over root 2 cases is 0.5.
        result = E.paired_cases({"a": [0, 0], "b": [0, 0]}, {"a": [0, 0], "b": [1, 1]})
        self.assertAlmostEqual(result["paired_se"], 0.5)

    def test_cases_in_one_arm_are_named_and_singletons_have_no_noise_term(self):
        result = E.paired_cases({"a": [1], "b": [0]}, {"a": [0], "c": [1]})
        self.assertEqual(result["unmatched"], ["b", "c"])
        self.assertIsNone(result["before"]["generation_noise"])
        self.assertTrue(any("one arm only" in w for w in result["warnings"]))


class ClusterTests(unittest.TestCase):
    def test_independent_turns_give_no_design_effect(self):
        # Every session the same rate: no variance between sessions.
        sessions = [[1, 0, 0, 0]] * 12
        summary = E.cluster_summary(sessions)
        self.assertLess(summary["icc"], 0)
        self.assertLess(summary["design_effect"], 1)

    def test_sessions_that_differ_inflate_the_design_effect(self):
        sessions = [[1, 1, 1, 1]] * 6 + [[0, 0, 0, 0]] * 6
        summary = E.cluster_summary(sessions)
        self.assertAlmostEqual(summary["icc"], 1.0)
        self.assertAlmostEqual(summary["design_effect"], 4.0)
        self.assertAlmostEqual(summary["effective_n"], 12.0)
        self.assertTrue(any("cluster-robust" in w for w in summary["warnings"]))

    def test_unequal_sessions_weight_the_design_effect_by_size(self):
        # Sizes 1 and 4 with ICC 1: m = (1 + 16) / 5 = 3.4, so the design
        # effect is 3.4, not the 2.5 a plain mean size gives.
        sessions = [[1], [1, 1, 1, 1], [0], [0, 0, 0, 0]]
        self.assertAlmostEqual(E.cluster_summary(sessions)["design_effect"], 3.4)


class AgreementTests(unittest.TestCase):
    # Krippendorff (2011), "Computing Krippendorff's alpha-reliability": four
    # observers, twelve units, missing values.
    UNITS = [
        [1, 1, None, 1],
        [2, 2, 3, 2],
        [3, 3, 3, 3],
        [3, 3, 3, 3],
        [2, 2, 2, 2],
        [1, 2, 3, 4],
        [4, 4, 4, 4],
        [1, 1, 2, 1],
        [2, 2, 2, 2],
        [None, 5, 5, 5],
        [None, None, 1, 1],
        [None, 3, None, None],
    ]

    def test_krippendorff_alpha_matches_the_worked_example(self):
        self.assertEqual(round(E.krippendorff_alpha(self.UNITS, "nominal"), 3), 0.743)
        self.assertEqual(round(E.krippendorff_alpha(self.UNITS, "interval"), 3), 0.849)

    def test_perfect_agreement_is_one_and_kappa_agrees(self):
        labels = [0, 1, 1, 0, 2]
        self.assertEqual(E.cohen_kappa(labels, labels), 1.0)
        self.assertEqual(E.krippendorff_alpha([[x, x] for x in labels]), 1.0)

    def test_kappa_reads_rare_flags_with_disagreement_as_chance(self):
        # 18 agreed negatives, one disagreement each way: 90% raw agreement
        # at prevalence 0.05 is below chance for kappa.
        a = [0] * 18 + [1, 0]
        b = [0] * 18 + [0, 1]
        self.assertLess(E.cohen_kappa(a, b), 0)


class DetectorAndMultiplicityTests(unittest.TestCase):
    def test_precision_warns_that_recall_is_unknown(self):
        result = E.precision(5, 18)
        self.assertEqual(rounded(result["interval"], 3), (0.125, 0.509))
        self.assertTrue(any("recall" in w for w in result["warnings"]))

    def test_holm(self):
        p = [0.01, 0.04, 0.03, 0.005]
        self.assertEqual([round(x, 4) for x in E.holm(p)], [0.03, 0.06, 0.06, 0.02])


class PowerTests(unittest.TestCase):
    def test_power_grows_with_sessions_and_matches_the_enumeration(self):
        self.assertLess(E.power_sessions(4, 0.3), E.power_sessions(20, 0.3))
        self.assertEqual(E.sessions_needed(6 / 7), 5)
        self.assertEqual(E.sessions_needed(5 / 13), 13)
        self.assertEqual(E.sessions_needed(3 / 11), 24)

    def test_the_cut_off_scan_matches_the_full_enumeration(self):
        def full(n, before, after, mid=False):
            weights_b = [E._binom_pmf(k, n, before) for k in range(n + 1)]
            weights_a = [E._binom_pmf(k, n, after) for k in range(n + 1)]
            return sum(
                wb * wa
                for kb, wb in enumerate(weights_b)
                for ka, wa in enumerate(weights_a)
                if E.fisher_greater(kb, n, ka, n, mid=mid) <= 0.05
            )

        for n, before, after, mid in [(10, 0.5, 0.0, False), (15, 0.4, 0.1, True)]:
            self.assertAlmostEqual(
                E.power_sessions(n, before, after, mid=mid), full(n, before, after, mid)
            )

    def test_the_command_line_prints_json(self):
        import contextlib
        import io
        import json

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            E.main(["mcnemar", "1", "7"])
        self.assertEqual(json.loads(out.getvalue())["midp"]["p"], 0.0390625)


if __name__ == "__main__":
    unittest.main()
