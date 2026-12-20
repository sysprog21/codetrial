#!/usr/bin/env python3
"""Statistics for small, clustered evaluations of the interviewer.

The played runs, the incident replay and the report-grader evals produce a
handful of sessions per build, turns nested in sessions, and repeated
generations on fixed cases. Methods built for hundreds of independent items
(normal-approximation intervals, pooled turn counts) mislead there, so this
module implements the ones the evaluation literature recommends at small n,
with only the standard library so the gate can run it:

- a proportion: Wilson by default, or Clopper-Pearson when guaranteed
  coverage is wanted (Brown, Cai and DasGupta 2001; Bowyer et al., ICML
  2025), the exact binomial test, and a one-sided upper bound for a "no
  regression" check, which at zero events is close to the rule of three;
- two independent arms of sessions: Fisher, one-sided (exact and mid-p) and
  two-sided, and the Newcombe hybrid-score interval for the risk difference
  (Newcombe 1998); a permutation test for per-session rates that are not
  0/1, since on 0/1 sessions it is Fisher; and the two-sided Mann-Whitney
  test on per-session values such as medians, exact over relabellings of the
  observed values so ties are included, and sampled with a fixed seed past a
  fixed table size (about 60 values a side when the samples are equal);
- paired cases (the same replay case before and after a change): McNemar
  exact, mid-p and asymptotic, the Newcombe paired interval (method 10), and
  for repeated generations a case-level sign-flip test (exact with equal
  repeats per arm, enumerated below 20 cases) with the paired
  standard error and variance components (Miller 2024, "Adding error bars
  to evals");
- clustering: the ANOVA intraclass correlation, design effect and effective
  n, with warnings at few clusters (Cameron and Miller 2015);
- agreement: Cohen's kappa and Krippendorff's alpha (nominal, ordinal,
  interval; missing values allowed), for when a second labeller exists;
- detectors: precision with its interval;
- multiplicity: Holm adjusted p-values, valid on exact p-values (not on
  mid-p, which gives up the familywise guarantee);
- power: exact enumeration for a one-sided Fisher test on sessions.

`claudedocs/` holds the literature review these choices come from when it
exists locally; the methods and their sources are named above so this file
stands alone. Every function returns plain numbers or dicts; `warnings` lists
the conditions a result should be read with.
"""

from __future__ import annotations

import argparse
import collections
import itertools
import json
import math
import operator
import random
import statistics
import sys
from fractions import Fraction
from statistics import NormalDist

# Exact enumeration up to this many arrangements; Monte Carlo beyond.
MAX_ENUMERATION = 1_000_000
# Monte Carlo draws this many random relabellings.
SAMPLED_RELABELLINGS = 100_000
SAMPLED_METHOD = f"monte carlo, {SAMPLED_RELABELLINGS} relabellings"
EXACT_METHOD = "exact, relabelling the observed values"
# Mann-Whitney: exact rank-sum counts up to this many table updates (on one
# machine, 0.87 s at 59 values a side, 1.12 s at 20 against 325, 0.28 s at 1
# against 4998); sampled relabellings beyond, whose cost grows with the smaller
# sample: 0.46 s at 60 a side, 4.85 s at 550.
MAX_RANK_WORK = 100_000_000


def _z(level: float) -> float:
    return NormalDist().inv_cdf(1 - (1 - level) / 2)


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for the incomplete beta function (modified Lentz)."""
    tiny = 1e-300
    qab, qap, qam = a + b, a + 1, a - 1
    c, d = 1.0, 1 - qab * x / qap
    d = 1 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 400):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1 + aa * d
        d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c if abs(1 + aa / c) > tiny else tiny
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1 + aa * d
        d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c if abs(1 + aa / c) > tiny else tiny
        delta = d * c
        h *= delta
        if abs(delta - 1) < 1e-15:
            break
    return h


def beta_cdf(x: float, a: float, b: float) -> float:
    """The regularized incomplete beta function I_x(a, b)."""
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    front = math.exp(
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    if x < (a + 1) / (a + b + 2):
        return front * _betacf(a, b, x) / a
    return 1 - front * _betacf(b, a, 1 - x) / b


def beta_ppf(q: float, a: float, b: float) -> float:
    """The q-quantile of Beta(a, b), by bisection on `beta_cdf`."""
    lo, hi = 0.0, 1.0
    for _ in range(200):
        mid = (lo + hi) / 2
        if beta_cdf(mid, a, b) < q:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def prop_ci(x: int, n: int, method: str = "wilson", level: float = 0.95) -> dict:
    """An interval for x successes in n trials.

    `wilson` is the default; `clopper_pearson` guarantees coverage and is
    wider.
    """
    if not 0 <= x <= n or n <= 0:
        raise ValueError("need 0 <= x <= n and n > 0")
    alpha = 1 - level
    warnings = []
    if method == "wilson":
        z = _z(level)
        centre = (x + z * z / 2) / (n + z * z)
        half = z * math.sqrt(x * (n - x) / n + z * z / 4) / (n + z * z)
        lo, hi = max(0.0, centre - half), min(1.0, centre + half)
        if x == 0:
            lo = 0.0
        if x == n:
            hi = 1.0
    elif method == "clopper_pearson":
        lo = 0.0 if x == 0 else beta_ppf(alpha / 2, x, n - x + 1)
        hi = 1.0 if x == n else beta_ppf(1 - alpha / 2, x + 1, n - x)
    else:
        raise ValueError(f"unknown method {method!r}")
    if n < 10:
        warnings.append(f"n = {n}: the interval is wide; read the counts, not the rate")
    return {
        "estimate": x / n,
        "interval": (lo, hi),
        "method": method,
        "x": x,
        "n": n,
        "warnings": warnings,
    }


def upper_bound(x: int, n: int, level: float = 0.95) -> float:
    """The one-sided Clopper-Pearson upper bound on a rate after x events in
    n trials: the gate for "no regression", which is a claim about how high
    the rate could be. At x = 0 it is 1 - (1 - level)^(1/n), close to 3/n
    at 95% (the rule of three)."""
    if not 0 <= x <= n or n <= 0:
        raise ValueError("need 0 <= x <= n and n > 0")
    return 1.0 if x == n else beta_ppf(level, x + 1, n - x)


def _binom_pmf(k: int, n: int, p: float) -> float:
    """In log space, so a tiny mass stays representable rather than
    underflowing in p**k."""
    if p in (0.0, 1.0):
        return float(k == (n if p == 1.0 else 0))
    return math.exp(
        math.log(math.comb(n, k)) + k * math.log(p) + (n - k) * math.log1p(-p)
    )


def _two_sided(pmfs: list[float], observed: int) -> float:
    """The two-sided p that sums every outcome no likelier than the observed
    one, with a relative tolerance as R's tests use."""
    cut = pmfs[observed] * (1 + 1e-7)
    return min(1.0, sum(p for p in pmfs if p <= cut))


def binom_test(x: int, n: int, p: float, alternative: str = "two-sided") -> float:
    """The exact binomial test of x events in n trials against rate `p`:
    `two-sided` sums outcomes no likelier than x, `greater` and `less` are
    the tails."""
    pmfs = [_binom_pmf(k, n, p) for k in range(n + 1)]
    if alternative == "greater":
        return min(1.0, sum(pmfs[x:]))
    if alternative == "less":
        return min(1.0, sum(pmfs[: x + 1]))
    if alternative == "two-sided":
        return _two_sided(pmfs, x)
    raise ValueError(f"unknown alternative {alternative!r}")


def _hypergeom_pmf(k: int, row1: int, col1: int, total: int) -> float:
    return (
        math.comb(col1, k) * math.comb(total - col1, row1 - k) / math.comb(total, row1)
    )


def _log_hypergeom(k: int, n: int, faults: int) -> float:
    """The probability of `k` of `faults` falling in one arm of `n` when two
    arms of `n` share them, through log-gamma: math.comb on the large
    integers a power search reaches costs far more than this precision."""
    if not max(0, faults - n) <= k <= min(n, faults):
        return 0.0

    def log_comb(a: int, b: int) -> float:
        return math.lgamma(a + 1) - math.lgamma(b + 1) - math.lgamma(a - b + 1)

    return math.exp(
        log_comb(faults, k) + log_comb(2 * n - faults, n - k) - log_comb(2 * n, n)
    )


def fisher_greater(kb: int, nb: int, ka: int, na: int, mid: bool = False) -> float:
    """One-sided Fisher p for the hypothesis that the `before` rate (kb/nb)
    exceeds the `after` rate (ka/na). `mid` gives the mid-p, which counts
    half the probability of the observed table and is less conservative."""
    total, faults = nb + na, kb + ka
    hi = min(nb, faults)
    p = sum(_hypergeom_pmf(k, nb, faults, total) for k in range(kb, hi + 1))
    if mid:
        p -= _hypergeom_pmf(kb, nb, faults, total) / 2
    return min(1.0, p)


def fisher_two_sided(kb: int, nb: int, ka: int, na: int) -> float:
    """Two-sided Fisher p for the 2x2 table of kb of nb against ka of na,
    summing every table no likelier than the observed one."""
    total, faults = nb + na, kb + ka
    lo, hi = max(0, nb - (total - faults)), min(nb, faults)
    pmfs = [_hypergeom_pmf(k, nb, faults, total) for k in range(lo, hi + 1)]
    return _two_sided(pmfs, kb - lo)


def _sampled_share(hit, seed: int) -> float:
    """The share of `SAMPLED_RELABELLINGS` random relabellings that `hit`
    accepts, each drawn by `hit` from one generator with a fixed seed,
    counting the observed labelling so the share is never zero."""
    rng = random.Random(seed)
    hits = sum(hit(rng) for _ in range(SAMPLED_RELABELLINGS))
    return (hits + 1) / (SAMPLED_RELABELLINGS + 1)


def _table_work(m: int, n: int) -> int:
    """A bound on the table updates an exact Mann-Whitney count over m and n
    values makes: each value updates fewer than k + 1 rows, none wider than
    2 (m + n) k + 1 doubled rank sums, k the smaller size."""
    k = min(m, n)
    return (m + n) * (k + 1) * (2 * (m + n) * k + 1)


def _log10(ratio: Fraction) -> float:
    """The base-10 logarithm of a positive ratio, from its integer terms, so
    it holds where the ratio itself is below the float range."""
    return math.log10(ratio.numerator) - math.log10(ratio.denominator)


def permutation_sessions(
    before: list[float], after: list[float], seed: int = 0
) -> dict:
    """Exact one-sided permutation test that sessions before the change
    score higher than sessions after it, on per-session values (a rate or a
    0/1 endpoint): the share of relabellings whose before-minus-after mean
    difference is at least the observed one. On 0/1 sessions it equals the
    one-sided Fisher test, so use it for rates. Monte Carlo past
    `MAX_ENUMERATION` arrangements, counting the observed labelling so the p
    is never zero."""
    pooled = before + after
    nb = len(before)
    observed = statistics.fmean(before) - statistics.fmean(after)
    count = math.comb(len(pooled), nb)
    # With the pooled sum fixed, the mean difference rises with the sum of the
    # sessions labelled before alone, so a relabelling is read by that sum.
    # The difference of means is the before sum times (nb + na) / (nb * na)
    # less a constant, so a tolerance on it scales to the sum by the inverse.
    threshold = sum(before) - 1e-12 * nb * len(after) / len(pooled)
    if count <= MAX_ENUMERATION:
        hits = sum(
            sum(chosen) >= threshold for chosen in itertools.combinations(pooled, nb)
        )
        p, method = hits / count, "exact"
    else:
        p = _sampled_share(lambda rng: sum(rng.sample(pooled, nb)) >= threshold, seed)
        method = SAMPLED_METHOD
    return {"difference": observed, "p": p, "method": method}


def mann_whitney(
    x: list[float], y: list[float], seed: int = 0, max_work: int = MAX_RANK_WORK
) -> dict:
    """Two-sided Mann-Whitney test on two independent samples, such as
    per-session medians. `u` counts the pairs where x is larger, a tie as
    half, and `x_larger` is u / (m * n): the chance that a random x exceeds a
    random y, ties counting half. The p is the share of relabellings of the
    observed values whose U lies at least as far from m * n / 2 as the
    observed one, so ties are handled exactly rather than read from a no-ties
    table. A U on the centre has p = 1 and one at an extreme has p = `min_p`,
    both without counting or sampling. Otherwise it counts relabellings by
    the sum of mid-ranks, never listing them, and past `max_work` table
    updates (`MAX_RANK_WORK` by default) samples `SAMPLED_RELABELLINGS` of
    them with a fixed seed, counting the observed one so the p is never zero,
    and never below `min_p`; `method` says which. `min_p` is the smallest p
    any relabelling of these values could give: when it is above a test's
    level, these values cannot show a difference there, however they are
    split. `untied_min_p` is that bound for the same sample sizes without
    ties, 2 / C(m + n, m); ties depend on the observed values and can put
    `min_p` either side of it. These three are floats, which lose precision
    below about 2.2e-308 and round to 0 below about 2.5e-324 (from 515 and
    541 values a side when the samples are equal and untied), so `log10`
    gives each one's base-10 logarithm from its exact ratio."""
    m, n = len(x), len(y)
    if not m or not n:
        raise ValueError("need at least one value in each sample")
    # NaN alone is unequal to itself; math.isnan would overflow on a huge int.
    if any(value != value for sample in (x, y) for value in sample):
        raise ValueError("need no NaN in either sample")
    # Twice the mid-rank keeps every rank sum an integer: `count` copies after
    # `offset` smaller values hold ranks offset + 1 to offset + count.
    rank2, ranks, offset = {}, [], 0
    for value, count in sorted(collections.Counter(x + y).items()):
        rank2[value] = 2 * offset + count + 1
        ranks += [rank2[value]] * count
        offset += count
    total = math.comb(m + n, m)
    # The two-sided p is the same read from either sample, so count subsets of
    # the smaller one: its doubled rank sum's distance from its centre.
    k = min(m, n)
    centre = k * (m + n + 1)
    rank_sum_x = sum(rank2[v] for v in x)
    rank_sum = rank_sum_x if k == m else (m + n) * (m + n + 1) - rank_sum_x
    observed = abs(rank_sum - centre)
    u = (rank_sum_x - m * (m + 1)) / 2
    # The extreme sums take the k lowest or highest ranks; a tied group at the
    # boundary can fill its share of the k in C(group, share) ways.
    ends = collections.Counter()
    for chosen, boundary in ((ranks[:k], ranks[k - 1]), (ranks[-k:], ranks[-k])):
        d = abs(sum(chosen) - centre)
        ends[d] += math.comb(ranks.count(boundary), chosen.count(boundary))
    widest = max(ends)
    min_p = Fraction(1) if ranks[0] == ranks[-1] else Fraction(ends[widest], total)
    method = EXACT_METHOD
    if observed in (0, widest):
        # Every relabelling lies at least this far, or only the extremes do.
        p = Fraction(1) if observed == 0 else min_p
    # A whole table per value bounds the cost.
    elif _table_work(m, n) <= max_work:
        # ways[j][s]: subsets of j values whose doubled rank sum is s.
        top = 2 * (m + n) * k
        ways = [[0] * (top + 1) for _ in range(k + 1)]
        ways[0][0] = 1
        for seen, w in enumerate(ranks, 1):
            for j in range(min(k, seen), 0, -1):
                ways[j][w:] = map(operator.add, ways[j][w:], ways[j - 1])
        hits = sum(c for s, c in enumerate(ways[k]) if abs(s - centre) >= observed)
        p = Fraction(hits, total)
    else:
        share = _sampled_share(
            lambda rng: abs(sum(rng.sample(ranks, k)) - centre) >= observed, seed
        )
        # The exact p is never below min_p, so sampling error must not be either.
        p, method = max(min_p, Fraction(share)), SAMPLED_METHOD
    bounds = {"p": p, "min_p": min_p, "untied_min_p": Fraction(2, total)}
    return {
        "u": u,
        "x_larger": u / (m * n),
        **{name: float(ratio) for name, ratio in bounds.items()},
        "log10": {name: _log10(ratio) for name, ratio in bounds.items()},
        "method": method,
    }


def newcombe_difference(
    kb: int, nb: int, ka: int, na: int, level: float = 0.95
) -> dict:
    """Newcombe's hybrid-score interval (1998, method 10) for the independent
    risk difference after minus before."""
    pb, pa = kb / nb, ka / na
    lb, ub = prop_ci(kb, nb, "wilson", level)["interval"]
    la, ua = prop_ci(ka, na, "wilson", level)["interval"]
    d = pa - pb
    lo = d - math.sqrt((pa - la) ** 2 + (ub - pb) ** 2)
    hi = d + math.sqrt((ua - pa) ** 2 + (pb - lb) ** 2)
    return {"difference": d, "interval": (lo, hi), "method": "newcombe hybrid score"}


def compare_arms(kb: int, nb: int, ka: int, na: int) -> dict:
    """What the evaluation reports for two independent arms of sessions with
    a 0/1 endpoint: each arm's interval, the one-sided Fisher p that the
    before rate exceeds the after rate (exact and mid-p), the two-sided p,
    and the Newcombe interval for after minus before, so a fall is
    negative."""
    return {
        "before": prop_ci(kb, nb),
        "after": prop_ci(ka, na),
        "fisher_before_greater": fisher_greater(kb, nb, ka, na),
        "fisher_before_greater_mid_p": fisher_greater(kb, nb, ka, na, mid=True),
        "fisher_two_sided": fisher_two_sided(kb, nb, ka, na),
        "after_minus_before": newcombe_difference(kb, nb, ka, na),
    }


def mcnemar(b: int, c: int, method: str = "midp") -> dict:
    """McNemar's test on the discordant counts of paired binary outcomes:
    `b` changed one way, `c` the other. `midp` is the default (Fagerland,
    Lydersen and Laake 2013); `exact` is the conditional binomial test;
    `asymptotic` gives the chi-squared statistic with and without the
    continuity correction."""
    n = b + c
    if method == "asymptotic":
        if n == 0:
            return {"chi2": 0.0, "chi2_corrected": 0.0, "p": 1.0, "method": method}
        chi2 = (b - c) ** 2 / n
        corrected = max(abs(b - c) - 1, 0) ** 2 / n
        p = math.erfc(math.sqrt(chi2 / 2))
        return {"chi2": chi2, "chi2_corrected": corrected, "p": p, "method": method}
    if n == 0:
        return {"p": 1.0, "method": method}
    k = min(b, c)
    cdf = sum(math.comb(n, i) for i in range(k + 1)) / 2**n
    pmf = math.comb(n, k) / 2**n
    if method == "exact":
        p = min(1.0, 2 * cdf)
    elif method == "midp":
        p = min(1.0, 2 * (cdf - pmf / 2))
    else:
        raise ValueError(f"unknown method {method!r}")
    return {"p": p, "method": method, "discordant": n}


def newcombe_paired(e: int, f: int, g: int, h: int, level: float = 0.95) -> dict:
    """Newcombe's interval (1998, method 10) for a paired difference of
    proportions: `e` both yes, `f` yes then no, `g` no then yes, `h` both no.
    The difference is (f - g) / n, the first rate minus the second."""
    n = e + f + g + h
    p1, p2 = (e + f) / n, (e + g) / n
    l1, u1 = prop_ci(e + f, n, "wilson", level)["interval"]
    l2, u2 = prop_ci(e + g, n, "wilson", level)["interval"]
    margins = (e + f) * (g + h) * (e + g) * (f + h)
    # The correlation term, with Newcombe's continuity correction applied to
    # a positive cross product only, and zero when a margin is empty.
    cross = e * h - f * g
    if cross > 0:
        cross = max(cross - n / 2, 0.0)
    phi = cross / math.sqrt(margins) if margins else 0.0
    d = p1 - p2
    delta = math.sqrt(
        max(0.0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2)
    )
    eps = math.sqrt(
        max(0.0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2)
    )
    return {
        "difference": d,
        "interval": (d - delta, d + eps),
        "method": "newcombe paired 10",
    }


def paired_cases(before: dict, after: dict, seed: int = 0) -> dict:
    """Replay cases scored before and after a change, each a list of 0/1
    outcomes over repeated generations. The case is the unit: each case
    contributes the difference of its rates (after minus before). Returns
    the mean difference, the paired standard error from the sample variance
    of the differences (Miller 2024, Eq. 7), an exact two-sided sign-flip p
    over cases, the cases scored in one arm only, and per arm the spread of
    case rates beside the generation noise in them (the mean of s_i^2 / K_i,
    unavailable when a case has one generation), which says whether more
    repeats would help. The sign flip assumes each case's difference is
    symmetric about zero when nothing changed, which holds when a case has
    as many generations in each arm; with unequal repeats the p is marked
    approximate. It enumerates every sign pattern up to 19 cases and samples
    them from 20."""
    # A case with no outcome in an arm is unscored there, like one absent.
    before = {c: v for c, v in before.items() if v}
    after = {c: v for c, v in after.items() if v}
    cases = sorted(set(before) & set(after))
    if not cases:
        raise ValueError("no case is scored in both arms")
    unmatched = sorted(set(before) ^ set(after))
    diffs = [statistics.fmean(after[c]) - statistics.fmean(before[c]) for c in cases]
    n = len(diffs)
    mean = statistics.fmean(diffs)
    se = math.sqrt(statistics.variance(diffs) / n) if n > 1 else float("nan")
    flips = 2**n
    if flips <= MAX_ENUMERATION:
        extreme = sum(
            abs(sum(s * d for s, d in zip(signs, diffs)) / n) >= abs(mean) - 1e-12
            for signs in itertools.product((1, -1), repeat=n)
        )
        p, method = extreme / flips, "exact sign flip"
    else:
        p = _sampled_share(
            lambda rng: (
                abs(sum(rng.choice((1, -1)) * d for d in diffs) / n)
                >= abs(mean) - 1e-12
            ),
            seed,
        )
        method = "monte carlo sign flip"

    def components(arm: dict) -> dict:
        means = [statistics.fmean(arm[c]) for c in cases]
        noise = [
            statistics.variance(arm[c]) / len(arm[c]) if len(arm[c]) > 1 else None
            for c in cases
        ]
        return {
            "spread_of_case_rates": statistics.variance(means) if n > 1 else None,
            "generation_noise": None if None in noise else statistics.fmean(noise),
            "repeats": [len(arm[c]) for c in cases],
        }

    uneven = [c for c in cases if len(before[c]) != len(after[c])]
    warnings = []
    if uneven:
        method = method.replace("exact ", "") + ", approximate"
        warnings.append(
            f"{len(uneven)} cases have unequal repeats in the two arms: a"
            " difference need not be symmetric when nothing changed, so the"
            " sign-flip p is approximate"
        )
    if unmatched:
        warnings.append(f"{len(unmatched)} cases scored in one arm only are left out")
    if n < 20:
        warnings.append(
            f"{n} cases: a bootstrap over cases would undercover; use the sign-flip p"
        )
    return {
        "cases": n,
        "mean_difference": mean,
        "paired_se": se,
        "p": p,
        "method": method,
        "unmatched": unmatched,
        "before": components(before),
        "after": components(after),
        "warnings": warnings,
    }


def cluster_summary(clusters: list[list[int]]) -> dict:
    """Turns (0/1) nested in sessions: per-session rates, the ANOVA
    intraclass correlation, the design effect 1 + (m - 1) * rho, with m the
    size-weighted mean session size sum(m_i^2) / sum(m_i) so unequal
    sessions are not understated, and the effective number of turns. These explain why pooled turn counts mislead;
    they are not themselves the test (Cameron and Miller 2015)."""
    groups = [g for g in clusters if g]
    g_count = len(groups)
    total = sum(len(g) for g in groups)
    warnings = []
    if g_count < 20:
        warnings.append(
            f"{g_count} clusters: cluster-robust or GEE inference needs a small-sample correction"
        )
    if g_count < 10:
        warnings.append(
            "fewer than 10 clusters: test at the cluster level or enumerate"
        )
    if g_count < 2 or total <= g_count:
        return {
            "clusters": g_count,
            "turns": total,
            "icc": float("nan"),
            "design_effect": float("nan"),
            "effective_n": float("nan"),
            "warnings": warnings,
        }
    p = sum(sum(g) for g in groups) / total
    msb = sum(len(g) * (statistics.fmean(g) - p) ** 2 for g in groups) / (g_count - 1)
    msw = sum(sum(g) - sum(g) ** 2 / len(g) for g in groups) / (total - g_count)
    m = sum(len(g) ** 2 for g in groups) / total
    n0 = (total - m) / (g_count - 1)
    denominator = msb + (n0 - 1) * msw
    rho = (msb - msw) / denominator if denominator > 0 else float("nan")
    # Sessions that all match the overall rate reach the lowest ICC their
    # sizes allow, where the effect is zero; below that it cannot be.
    deff = 1 + (m - 1) * rho
    if math.isnan(rho):
        warnings.append("no variance in the outcome, so no ICC or design effect")
    elif deff < -1e-9:
        warnings.append(
            f"the ICC estimate {rho:.2f} is below what sessions of these sizes"
            " allow, so there is no design effect"
        )
        deff = float("nan")
    else:
        deff = max(0.0, deff)
    return {
        "clusters": g_count,
        "turns": total,
        "rate": p,
        "icc": rho,
        "design_effect": deff,
        "effective_n": total / deff if deff > 0 else float("nan"),
        "session_rates": [statistics.fmean(g) for g in groups],
        "warnings": warnings,
    }


def cohen_kappa(a: list, b: list) -> float:
    """Cohen's kappa for two raters on the same items."""
    if len(a) != len(b) or not a:
        raise ValueError("two equal, non-empty label lists")
    n = len(a)
    # Counts, not shares, so all agreement on one category is seen exactly
    # as an expected agreement of one rather than lost to rounding.
    rows, cols = collections.Counter(a), collections.Counter(b)
    agree = sum(x == y for x, y in zip(a, b))
    expected = sum(rows[c] * cols[c] for c in rows)
    if expected == n * n:
        return float("nan")
    return (agree * n - expected) / (n * n - expected)


def krippendorff_alpha(units: list[list], level: str = "nominal") -> float:
    """Krippendorff's alpha over `units`, each the list of values its coders
    gave (`None` for a missing value). `level` is `nominal`, `ordinal` or
    `interval`. Units with fewer than two values are not pairable and
    count for nothing (Hayes and Krippendorff 2007)."""
    pairable = [[v for v in u if v is not None] for u in units]
    pairable = [u for u in pairable if len(u) >= 2]
    values = sorted({v for u in pairable for v in u})
    index = {v: i for i, v in enumerate(values)}
    k = len(values)
    coincidence = [[0.0] * k for _ in range(k)]
    for u in pairable:
        m = len(u)
        for i, x in enumerate(u):
            for j, y in enumerate(u):
                if i != j:
                    coincidence[index[x]][index[y]] += 1 / (m - 1)
    marginals = [sum(row) for row in coincidence]
    total = sum(marginals)
    if total <= 1:
        return float("nan")

    def distance(c: int, d: int) -> float:
        if level == "nominal":
            return 0.0 if c == d else 1.0
        if level == "interval":
            return (values[c] - values[d]) ** 2
        if level == "ordinal":
            lo, hi = min(c, d), max(c, d)
            return (
                sum(marginals[lo : hi + 1]) - (marginals[c] + marginals[d]) / 2
            ) ** 2
        raise ValueError(f"unknown level {level!r}")

    observed = sum(
        coincidence[c][d] * distance(c, d) for c in range(k) for d in range(k)
    )
    expected = sum(
        marginals[c] * marginals[d] * distance(c, d) for c in range(k) for d in range(k)
    ) / (total - 1)
    return 1 - observed / expected if expected else float("nan")


def precision(correct: int, flagged: int, level: float = 0.95) -> dict:
    """A detector's precision (positive predictive value) on hand-labelled
    flags. Without labels on unflagged items its recall is unknown, so a
    flag count times precision estimates the faults caught, never all of
    them, and is not a bound: the precision is itself a sample estimate."""
    result = prop_ci(correct, flagged, "wilson", level)
    result["warnings"] = result["warnings"] + [
        "precision alone: recall is unknown, so a corrected count estimates"
        " only the faults caught"
    ]
    return result


def holm(pvalues: list[float]) -> list[float]:
    """Holm's step-down adjusted p-values, in the input order."""
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    adjusted = [0.0] * m
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, (m - rank) * pvalues[i])
        adjusted[i] = min(1.0, running)
    return adjusted


def power_sessions(
    n: int,
    p_before: float,
    p_after: float = 0.0,
    alpha: float = 0.05,
    mid: bool = False,
) -> float:
    """Exact power of the one-sided Fisher test (`mid` for mid-p) with `n`
    sessions per arm, summed over every pair of outcomes. For each count
    before, the after counts that reject are those below a cut-off, since
    fewer faults after only strengthens the evidence; and more faults
    before does too, so the cut-off never falls as the count before rises
    and one scan finds them all."""
    weights_b = [_binom_pmf(k, n, p_before) for k in range(n + 1)]
    below = list(
        itertools.accumulate(
            (_binom_pmf(k, n, p_after) for k in range(n + 1)), initial=0.0
        )
    )
    # Each total's masses and their upper tails once per run, so a p-value
    # is a lookup rather than a sum rebuilt from binomial coefficients.
    tails: dict[int, tuple[list[float], list[float]]] = {}

    def p_value(kb: int, ka: int) -> float:
        faults = kb + ka
        if faults not in tails:
            row = [_log_hypergeom(k, n, faults) for k in range(min(n, faults) + 1)]
            tails[faults] = (row, list(itertools.accumulate(reversed(row)))[::-1])
        row, tail = tails[faults]
        p = tail[kb] - (row[kb] / 2 if mid else 0.0)
        # Near the line the rounding of log-gamma could decide; there the
        # exact integer sum does.
        if abs(p - alpha) <= 1e-9 * alpha:
            return fisher_greater(kb, n, ka, n, mid=mid)
        return min(1.0, p)

    power, cut = 0.0, 0
    for kb, wb in enumerate(weights_b):
        while cut <= n and p_value(kb, cut) <= alpha:
            cut += 1
        power += wb * below[cut]
    return power


def sessions_needed(
    p_before: float,
    p_after: float = 0.0,
    alpha: float = 0.05,
    target: float = 0.8,
    mid: bool = False,
    limit: int = 400,
) -> int | None:
    """The smallest sessions per arm reaching `target` power, or None."""
    for n in range(2, limit + 1):
        if power_sessions(n, p_before, p_after, alpha, mid) >= target:
            return n
    return None


def _json(value: object) -> str:
    return json.dumps(value, indent=2, default=float)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("prop", help="an interval for x of n")
    p.add_argument("x", type=int)
    p.add_argument("n", type=int)
    p.add_argument(
        "--method",
        default="wilson",
        choices=["wilson", "clopper_pearson"],
    )
    c = sub.add_parser("compare", help="two arms of sessions with a 0/1 endpoint")
    for name in ("kb", "nb", "ka", "na"):
        c.add_argument(name, type=int)
    m = sub.add_parser("mcnemar", help="paired discordant counts")
    m.add_argument("b", type=int)
    m.add_argument("c", type=int)
    w = sub.add_parser("power", help="sessions per arm for 80%% power")
    w.add_argument("p_before", type=float)
    w.add_argument("--p-after", type=float, default=0.0)
    w.add_argument("--alpha", type=float, default=0.05)
    args = parser.parse_args(argv)
    if args.command == "prop":
        print(_json(prop_ci(args.x, args.n, args.method)))
    elif args.command == "compare":
        print(_json(compare_arms(args.kb, args.nb, args.ka, args.na)))
    elif args.command == "mcnemar":
        print(
            _json(
                {
                    method: mcnemar(args.b, args.c, method)
                    for method in ("midp", "exact", "asymptotic")
                }
            )
        )
    elif args.command == "power":
        print(
            _json(
                {
                    "sessions_per_arm": sessions_needed(
                        args.p_before, args.p_after, args.alpha
                    )
                }
            )
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
