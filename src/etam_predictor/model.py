"""ETAM placement model.

Automatic entry is rule-based (published policy). Holistic review is modelled as a latent score
S = w_gpa * z_gpa + w_app * z_app + noise over the pool of non-auto applicants. Each major admits
the share of that pool its published outcomes imply, so major m's 1st-choice threshold is
t_m = Phi^-1(1 - holistic_first_rate_m). Lower choices use a separate, much tighter rate derived
from how many 2nd/3rd+ choice students each major actually placed.

Cohort growth g scales applicants (and automatic entries, at the reference auto rate) while each
major's seats stay fixed, so auto-entry students absorb seats before holistic review sees them.
"""

import json
import random
from dataclasses import dataclass, field, replace
from functools import cache
from importlib.resources import files
from math import log, sqrt
from statistics import NormalDist

from .judge import Judgment
from .rules import AutoEntry, Course, Eligibility, check_auto_entry, check_eligibility, listed_gpa

N = NormalDist()
GPA_MISMATCH = 0.15
GPA_MISMATCH_MIN_HOURS = 12
CHEM_HEAVY = {"BMEN", "CHEN", "MSEN"}
LOW_DATA_APPLICANTS = 15
GPA_STEPS = (0.1, 0.25)
AUTO_ENTRY_REACH = 0.35  # show the 3.75 lever only when it is this close
STRONG_APPLICATION = 70  # overall score of a top-quarter application
APPLICATION_BOOST = 15
MIN_LEVER_GAIN = 0.01  # an extra choice must add at least 1 point to the chance of any listed offer


@cache
def load_data() -> dict:
    return json.loads(files("etam_predictor").joinpath("data/etam_outcomes.json").read_text())


@dataclass(frozen=True)
class Rates:
    first: float  # P(placed | non-auto applicant listing this major 1st)
    lower: float  # P(placed | listing this major 2nd or lower, after earlier choices fail)
    applicants: float  # weighted non-auto 1st-choice applicants behind the estimate
    low_data: bool


def _clamp(x: float, low: float, high: float) -> float:
    return max(low, min(high, x))


def cohort_growth_default(cycle: str) -> float:
    return load_data()["cycles"][cycle]["cohort_growth"]


def _probit(rate: float, clip: float = 0.005) -> float:
    return N.inv_cdf(_clamp(rate, clip, 1 - clip))


def _counts(cycle_code: str) -> dict[str, tuple[int, int]]:
    """Per major: (non-auto 1st-choice applicants, holistic 1st-choice placements)."""
    return {m: (elig - auto, h1) for m, (elig, auto, h1, _, _) in load_data()["outcomes"][cycle_code].items()}


def stability_weights(history: list[str], scale: float, shrinkage: float) -> dict[str, float]:
    """Per major, how much of the last cycle's rate to keep: scale^2 / (scale^2 + J^2), where J^2 is the
    major's mean squared year-to-year probit jump in `history`, blended with `shrinkage` pseudo-jumps of
    the all-majors size. Steady majors keep most of their last rate; volatile ones lean on the pool."""
    min_n = load_data()["model_assumptions"]["cutoff_shift"]["min_applicants"]
    jumps: dict[str, list[float]] = {}
    for before, after in zip(history, history[1:]):
        a, b = _counts(before), _counts(after)
        for m, (n, h) in b.items():
            if min(n, a[m][0]) >= min_n:
                jumps.setdefault(m, []).append(_probit(h / n) - _probit(a[m][1] / a[m][0]))
    every = [j for v in jumps.values() for j in v]
    pooled_sq = sum(j * j for j in every) / len(every) if every else 0.5
    out = {}
    for m in _counts(history[-1]):
        js = jumps.get(m, [])
        out[m] = scale ** 2 / (scale ** 2 + (shrinkage * pooled_sq + sum(j * j for j in js)) / (shrinkage + len(js)))
    return out


def forecast_first(history: list[str], scale: float, shrinkage: float) -> dict[str, float]:
    """Next cycle's holistic 1st-choice rate per major: z = w * z(last cycle) + (1 - w) * z(all-majors rate),
    with w from stability_weights. Settings were chosen by replaying 2023-2026 (see replay_log_loss)."""
    last = _counts(history[-1])
    pooled = sum(h for _, h in last.values()) / max(1, sum(n for n, _ in last.values()))
    w = stability_weights(history, scale, shrinkage)
    return {m: N.cdf(w[m] * _probit(h / n if n else pooled) + (1 - w[m]) * _probit(pooled))
            for m, (n, h) in last.items()}


def replay_log_loss(history: list[str], scale: float, shrinkage: float) -> float:
    """Applicant-weighted log loss of predicting each cycle in `history` from the cycles before it."""
    ceiling = load_data()["model_assumptions"]["rate_ceiling"]
    loss = total = 0.0
    for i in range(1, len(history)):
        f = forecast_first(history[:i], scale, shrinkage)
        for m, (n, h) in _counts(history[i]).items():
            if n <= 0:
                continue
            p = _clamp(f[m], 0.001, ceiling)
            loss -= h * log(p) + (n - h) * log(1 - p)
            total += n
    return loss / total


@cache
def holistic_rates(cycle: str, growth: float | None = None) -> dict[str, Rates]:
    data = load_data()
    cfg = data["cycles"][cycle]
    g = cfg["cohort_growth"] if growth is None else growth
    k = cfg["lower_smoothing"]
    listing = data["model_assumptions"]["lower_choice_listing_factor"]
    ceiling = data["model_assumptions"]["rate_ceiling"]
    fc = cfg["forecast"]
    base = forecast_first(fc["history"], fc["stability_scale"], fc["jump_shrinkage"])

    agg = {m: [0.0, 0.0, 0.0, 0.0, 0.0] for m in data["majors"]}  # eligible, auto, non-auto, h1, lower
    for ref, weight in cfg["references"].items():
        for m, (elig, auto, h1, h2, h3) in data["outcomes"][ref].items():
            a = agg[m]
            a[0] += weight * elig
            a[1] += weight * auto
            a[2] += weight * (elig - auto)
            a[3] += weight * h1
            a[4] += weight * (h2 + h3)

    def totals(i: int) -> float:
        return sum(a[i] for a in agg.values())

    total_elig, total_holistic, total_h1, total_lower = totals(0), totals(2), totals(3), totals(4)
    not_placed_first = total_holistic - total_h1
    pooled_lower = total_lower / (not_placed_first * listing * (1 + g))

    rates = {}
    for m, (elig, auto, holistic, h1, lower) in agg.items():
        # Fixed seats: the forecast fills rate * applicants seats; growth adds g * auto automatic entries
        # into those seats and g * applicants more competitors.
        first = (max(0.0, base[m] * holistic - g * auto) / (holistic * (1 + g))) if holistic > 0 else base[m]
        # Demand for a major as a lower choice is approximated by its share of 1st-choice demand.
        demand = not_placed_first * (elig / total_elig) * listing * (1 + g)
        rates[m] = Rates(
            first=_clamp(first, 0.001, ceiling),
            lower=_clamp((lower + k * pooled_lower) / (demand + k), 0.005, ceiling),
            applicants=holistic * (1 + g),
            low_data=holistic < LOW_DATA_APPLICANTS,
        )
    return rates


@dataclass
class Applicant:
    cum_gpa: float
    term_gpa: float
    courses: list[Course]
    choices: list[str]
    semester: int
    start_math: str
    national_merit: bool = False
    full_time: bool = True
    honor_violation: bool = False
    incomplete: bool = False
    campus: str = "College Station"
    judgment: Judgment | None = None
    courses_unknown: bool = False  # classes not chosen yet: assume ETAM courses, use GPA guess only


@dataclass
class ChoiceResult:
    rank: int
    code: str
    name: str
    campus: str
    probability: float
    holistic_rate: float
    lower_choice_rate: float
    low_data: bool
    effective_gpa: float
    cutoff_volatility: float


@dataclass
class Prediction:
    cycle: str
    cycle_label: str
    eligibility: Eligibility
    auto_entry: AutoEntry
    choices: list[ChoiceResult]
    unresolved: float
    first_choice_range: tuple[float, float] | None
    application_assumed_average: bool
    cohort_growth: float
    listed_gpa: float | None
    listed_hours: float
    warnings: list[str] = field(default_factory=list)
    assumptions: list[str] = field(default_factory=list)


def _validate(applicant: Applicant, majors: dict) -> None:
    choices = applicant.choices
    if not 3 <= len(choices) <= 5:
        raise ValueError("ETAM requires ranking 3 to 5 majors.")
    if len(set(choices)) != len(choices):
        raise ValueError("A major cannot be listed twice.")
    unknown = [c for c in choices if c not in majors]
    if unknown:
        raise ValueError(f"Unknown major code(s): {', '.join(unknown)}")
    if applicant.semester not in (2, 3, 4):
        raise ValueError("ETAM applications are only possible in semesters 2-4.")


@cache
def gpa_pool(cycle: str) -> dict:
    """GPA distribution of eligible applicants, pinned to the published automatic-entry share."""
    data = load_data()
    cfg = data["cycles"][cycle]
    source = data["cycles"][cfg.get("gpa_pool_from", cycle)]
    totals = data["published_totals"]
    auto = sum(w * totals[ref][1] for ref, w in source["references"].items())
    elig = sum(w * totals[ref][0] for ref, w in source["references"].items())
    share = auto / elig
    p = data["model_assumptions"]["holistic_gpa_pool"]
    sd, low, cut = p["sd"], p["min"], p["auto_gpa"]

    def above_cut(mean: float) -> float:
        d = NormalDist(mean, sd)
        return (1 - d.cdf(cut)) / (1 - d.cdf(low))

    lo_m, hi_m = 1.0, 5.0  # above_cut rises with the mean
    for _ in range(60):
        mid = (lo_m + hi_m) / 2
        lo_m, hi_m = (mid, hi_m) if above_cut(mid) < share else (lo_m, mid)
    return {"mean": (lo_m + hi_m) / 2, "sd": sd, "min": low, "max": cfg.get("gpa_pool_max", cut), "auto_share": share}


def _gpa_z(gpa: float, pool: dict) -> float:
    dist = NormalDist(pool["mean"], pool["sd"])
    lo, hi = dist.cdf(pool["min"]), dist.cdf(pool["max"])
    pct = (dist.cdf(gpa) - lo) / (hi - lo)
    return N.inv_cdf(_clamp(pct, 0.001, 0.999))


def _noise_sd(a: dict) -> float:
    return sqrt(1 - a["weight_gpa"] ** 2 - a["weight_application"] ** 2)


@cache
def cutoff_volatility(cycle: str) -> dict[str, float]:
    """Per-major SD of the forecast's own misses (probit units), from replaying the cycle's history."""
    data = load_data()
    cfg = data["model_assumptions"]["cutoff_shift"]
    fc = data["cycles"][cycle]["forecast"]
    history = fc["history"]
    misses: dict[str, list[tuple[float, int]]] = {}
    for i in range(1, len(history)):
        f = forecast_first(history[:i], fc["stability_scale"], fc["jump_shrinkage"])
        before, now = _counts(history[i - 1]), _counts(history[i])
        for m, (n, h) in now.items():
            if min(n, before[m][0]) >= cfg["min_applicants"]:
                misses.setdefault(m, []).append((_probit(h / n, cfg["rate_clip"]) - _probit(f[m], cfg["rate_clip"]), n))
    every = [x for v in misses.values() for x in v]
    pooled_sq = sum(n * r * r for r, n in every) / sum(n for _, n in every)
    k = cfg["shrinkage"]
    return {m: sqrt((k * pooled_sq + sum(r * r for r, _ in misses[m])) / (k + len(misses[m]))) if m in misses
            else sqrt(pooled_sq) for m in data["majors"]}


def _threshold(rate: float, cutoff_sd: float) -> float:
    # Pool scores have variance 1 + cutoff_sd^2, so scale the cutoff to keep the
    # pool-average placement rate equal to the published rate.
    return sqrt(1 + cutoff_sd ** 2) * N.inv_cdf(1 - rate)


def holistic_first_probability(z_gpa: float, z_app: float, rate: float, cutoff_sd: float) -> float:
    a = load_data()["model_assumptions"]
    mean = a["weight_gpa"] * z_gpa + a["weight_application"] * z_app
    return N.cdf((mean - _threshold(rate, cutoff_sd)) / sqrt(_noise_sd(a) ** 2 + cutoff_sd ** 2))


def _effective_gpa(applicant: Applicant, family: str, assumptions: dict) -> float:
    if applicant.courses_unknown:
        return applicant.cum_gpa
    relevant = set(assumptions["relevant_courses"][family])
    key_gpa, _ = listed_gpa([c for c in applicant.courses if c.code in relevant])
    if key_gpa is None:
        return applicant.cum_gpa
    blend = assumptions["relevant_course_blend"]
    return (1 - blend) * applicant.cum_gpa + blend * key_gpa


def _has_chem_8_hours(courses: list[Course]) -> bool:
    ok = {c.code for c in courses if c.grade in ("A", "B", "C", "IP")}
    first_course = "CHEM 119" in ok or {"CHEM 107", "CHEM 117"} <= ok
    return first_course and "CHEM 120" in ok


def predict(applicant: Applicant, cycle: str, cohort_growth: float | None = None) -> Prediction:
    data = load_data()
    majors = data["majors"]
    cfg = data["cycles"][cycle]
    _validate(applicant, majors)
    growth = cfg["cohort_growth"] if cohort_growth is None else cohort_growth
    g_min, g_max = data["cohort_growth_limits"]
    if not g_min <= growth <= g_max:
        raise ValueError(f"Cohort growth must be between {g_min:+.0%} and {g_max:+.0%}.")
    a = data["model_assumptions"]
    rates = holistic_rates(cycle, growth)

    elig = check_eligibility(applicant.courses, applicant.cum_gpa, applicant.term_gpa,
                             assume_coursework=applicant.courses_unknown)
    auto = check_auto_entry(
        elig, cum_gpa=applicant.cum_gpa, national_merit=applicant.national_merit,
        full_time=applicant.full_time, honor_violation=applicant.honor_violation,
        incomplete=applicant.incomplete, semester=applicant.semester, start_math=applicant.start_math,
    )

    warnings: list[str] = []
    gpa_from_list, list_hours = listed_gpa(applicant.courses)
    if (gpa_from_list is not None and list_hours >= GPA_MISMATCH_MIN_HOURS
            and abs(gpa_from_list - applicant.cum_gpa) > GPA_MISMATCH):
        warnings.append(f"Your listed classes give a {gpa_from_list:.2f} GPA over {list_hours:g} h; you entered {applicant.cum_gpa:.2f}.")
    if elig.status == "pending":
        warnings.append("Assumes you finish the ETAM courses with a C or better." if applicant.courses_unknown
                        else "Assumes in-progress classes end with a C or better.")
    for code in applicant.choices:
        major = majors[code]
        if code in CHEM_HEAVY and applicant.courses_unknown:
            warnings.append(f"{code} needs CHEM 119 (or 107/117) + CHEM 120: plan them.")
        elif code in CHEM_HEAVY and not _has_chem_8_hours(applicant.courses):
            warnings.append(f"{code} needs 8 h of chemistry (CHEM 119 or 107/117, + CHEM 120); your list does not show it.")
        if major["campus"] != applicant.campus:
            warnings.append(f"{code} is in {major['campus']}; offers are binding.")
        if rates[code].low_data:
            warnings.append(f"{code}: few recent applicants, rough estimate.")
    if applicant.cum_gpa >= 3.75 and auto.status == "no":
        warnings.append("3.75+ but no automatic entry: " + " ".join(auto.reasons))

    sd_noise = _noise_sd(a)
    pool = gpa_pool(cycle)
    eff = {code: _effective_gpa(applicant, majors[code]["family"], a) for code in applicant.choices}

    def mu(code: str, z_app: float) -> float:
        return a["weight_gpa"] * _gpa_z(eff[code], pool) + a["weight_application"] * z_app

    def z_app(code: str) -> float:
        j = applicant.judgment
        if j is None:
            return 0.0
        share = a["application_fit_share"]
        score = (1 - share) * j.overall + share * j.major_fit.get(code, j.overall)
        return _clamp((score - 50) / a["application_score_sd"], -2.0, 2.0)

    probs = [0.0] * len(applicant.choices)
    first_range: tuple[float, float] | None = None
    if elig.status == "ineligible":
        unresolved = 1.0
    elif auto.status in ("qualifies", "pending"):
        probs[0], unresolved = 1.0, 0.0
    else:
        vol = cutoff_volatility(cycle)
        thresholds = [_threshold(rates[c].first if i == 0 else rates[c].lower, vol[c])
                      for i, c in enumerate(applicant.choices)]
        means = [mu(c, z_app(c)) for c in applicant.choices]
        rng = random.Random(a["seed"])
        shared_sd = sd_noise * sqrt(a["shared_noise_fraction"])
        # Each major's cutoff also moves between cycles, independently and by its own measured amount.
        own_sds = [sqrt(sd_noise ** 2 * (1 - a["shared_noise_fraction"]) + vol[c] ** 2) for c in applicant.choices]
        sims = a["simulations"]
        counts = [0] * len(applicant.choices)
        for _ in range(sims):
            shared = rng.gauss(0, shared_sd)
            for i in range(len(applicant.choices)):
                if means[i] + shared + rng.gauss(0, own_sds[i]) > thresholds[i]:
                    counts[i] += 1
                    break
        probs = [c / sims for c in counts]
        unresolved = 1 - sum(probs)
        if applicant.judgment is None:
            top = applicant.choices[0]
            z_gpa = _gpa_z(eff[top], pool)
            low, high = (holistic_first_probability(z_gpa, z, rates[top].first, vol[top]) for z in (-1.0, 1.0))
            first_range = (low, high)

    results = [
        ChoiceResult(i + 1, code, majors[code]["name"], majors[code]["campus"], probs[i],
                     rates[code].first, rates[code].lower, rates[code].low_data, round(eff[code], 3),
                     round(cutoff_volatility(cycle)[code], 3))
        for i, code in enumerate(applicant.choices)
    ]
    fc = cfg["forecast"]
    assumptions = [
        "Automatic entry and eligibility follow the published Class of 2029/2030 rules exactly.",
        f"Holistic odds forecast each major's rate from official ETAM outcomes {fc['history'][0]}-{fc['history'][-1]}: "
        "last cycle's rate, pulled toward the all-majors rate more for majors whose rates have swung (settings chosen by "
        f"replaying past cycles), with each major's seats fixed and the pool {growth:+.0%}.",
        f"GPA counts most, then application strength. Applicant GPAs ~ Normal(mean {pool['mean']:.2f}, sd {pool['sd']}), "
        f"pinned so {pool['auto_share']:.0%} reach 3.75 as in the published automatic-entry share.",
        "Each major's uncertainty is the size of the forecast's own past misses for that major.",
        "The real application includes three essays this tool does not read; the resume score stands in for them.",
        "Unplaced applicants have historically still received an offer, sometimes in a major they did not list.",
    ]
    return Prediction(cycle, cfg["label"], elig, auto, results, max(0.0, unresolved), first_range,
                      applicant.judgment is None, growth, gpa_from_list, list_hours, warnings, assumptions)


@dataclass(frozen=True)
class Lever:
    kind: str  # now | gpa | auto_entry | application | add_choice
    label: str
    first: float  # P(1st choice)
    listed: float  # P(any listed choice)


def levers(applicant: Applicant, cycle: str, cohort_growth: float | None = None) -> tuple[Lever, list[Lever]]:
    """What-if changes the applicant controls, each re-run through predict(): (baseline, levers)."""
    def run(kind: str, label: str, a: Applicant) -> tuple[Lever, Prediction]:
        p = predict(a, cycle, cohort_growth)
        return Lever(kind, label, p.choices[0].probability, sum(c.probability for c in p.choices)), p

    base, pred = run("now", "Now", applicant)
    if base.first >= 0.999 or pred.eligibility.status == "ineligible":
        return base, []
    found: list[Lever] = []
    cum = applicant.cum_gpa
    for step in GPA_STEPS:
        gpa = min(4.0, round(cum + step, 2))
        if gpa > cum:
            found.append(run("gpa", f"GPA {gpa:.2f} (+{step:g})",
                             replace(applicant, cum_gpa=gpa, term_gpa=min(4.0, applicant.term_gpa + step)))[0])
    if 3.75 - AUTO_ENTRY_REACH <= cum < 3.75:
        lever, p = run("auto_entry", "GPA 3.75: automatic entry",
                       replace(applicant, cum_gpa=3.75, term_gpa=max(3.75, applicant.term_gpa)))
        if p.auto_entry.status in ("qualifies", "pending"):
            found.append(lever)
    j = applicant.judgment
    stronger = (Judgment(STRONG_APPLICATION, {}) if j is None else
                Judgment(min(100, j.overall + APPLICATION_BOOST),
                         {k: min(100, v + APPLICATION_BOOST) for k, v in j.major_fit.items()}))
    found.append(run("application", "Top-quarter application" if j is None else f"Application +{APPLICATION_BOOST} points",
                     replace(applicant, judgment=stronger))[0])
    if len(applicant.choices) < 5:
        majors = load_data()["majors"]
        rates = holistic_rates(cycle, cohort_growth)
        options = [m for m in majors if m not in applicant.choices and majors[m]["campus"] == applicant.campus]
        if options:
            code = max(options, key=lambda m: rates[m].lower)
            lever = run("add_choice", f"Add {code} as choice {len(applicant.choices) + 1}",
                        replace(applicant, choices=[*applicant.choices, code]))[0]
            if lever.listed - base.listed >= MIN_LEVER_GAIN:
                found.append(lever)
    return base, found
