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
from dataclasses import dataclass, field
from functools import cache
from importlib.resources import files
from math import sqrt
from statistics import NormalDist

from .judge import Judgment
from .rules import AutoEntry, Course, Eligibility, check_auto_entry, check_eligibility, listed_gpa

N = NormalDist()
GPA_MISMATCH = 0.15
GPA_MISMATCH_MIN_HOURS = 12
CHEM_HEAVY = {"BMEN", "CHEN", "MSEN"}
LOW_DATA_APPLICANTS = 15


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


@cache
def holistic_rates(cycle: str, growth: float | None = None) -> dict[str, Rates]:
    data = load_data()
    cfg = data["cycles"][cycle]
    g = cfg["cohort_growth"] if growth is None else growth
    k = cfg["smoothing"]
    listing = data["model_assumptions"]["lower_choice_listing_factor"]
    ceiling = data["model_assumptions"]["rate_ceiling"]
    prior = holistic_rates(cfg["prior_cycle"], g) if "prior_cycle" in cfg else None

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

    total_elig, total_auto, total_holistic, total_h1, total_lower = (totals(i) for i in range(5))
    not_placed_first = total_holistic - total_h1
    # Fixed seats: auto + h1 + lower is a major's capacity, so growth moves g * auto out of h1.
    pooled_first = max(0.0, total_h1 - g * total_auto) / (total_holistic * (1 + g))
    pooled_lower = total_lower / (not_placed_first * listing * (1 + g))

    rates = {}
    for m, (elig, auto, holistic, h1, lower) in agg.items():
        p_first = prior[m].first if prior else pooled_first
        p_lower = prior[m].lower if prior else pooled_lower
        # Demand for a major as a lower choice is approximated by its share of 1st-choice demand.
        demand = not_placed_first * (elig / total_elig) * listing * (1 + g)
        first_seats = max(0.0, h1 - g * auto)
        rates[m] = Rates(
            first=_clamp((first_seats + k * p_first) / (holistic * (1 + g) + k), 0.001, ceiling),
            lower=_clamp((lower + k * p_lower) / (demand + k), 0.005, ceiling),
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
def cutoff_volatility() -> dict[str, float]:
    """Per-major SD of year-to-year cutoff movement, measured from published outcomes."""
    data = load_data()
    cfg = data["model_assumptions"]["cutoff_shift"]
    clip = cfg["rate_clip"]

    def z(rate: float) -> float:
        return N.inv_cdf(1 - _clamp(rate, clip, 1 - clip))

    jumps: dict[str, tuple[float, float]] = {}  # major -> (jump, weight)
    for m, (e1, a1, h1, _, _) in data["outcomes"][cfg["from"]].items():
        e2, a2, h2, _, _ = data["outcomes"][cfg["to"]][m]
        n1, n2 = e1 - a1, e2 - a2
        if min(n1, n2) >= cfg["min_applicants"]:
            jumps[m] = (z(h2 / n2) - z(h1 / n1), min(n1, n2))
    pooled_sq = sum(w * j ** 2 for j, w in jumps.values()) / sum(w for _, w in jumps.values())
    k = cfg["shrinkage"]
    return {m: sqrt((k * pooled_sq + jumps[m][0] ** 2) / (k + 1)) if m in jumps else sqrt(pooled_sq)
            for m in data["majors"]}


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
        warnings.append(f"Your listed classes compute to a {gpa_from_list:.2f} GPA over {list_hours:g} hours, but you entered "
                        f"{applicant.cum_gpa:.2f}. The prediction uses the GPA you entered; fix whichever is wrong.")
    if elig.status == "pending":
        warnings.append("Odds assume you finish the ETAM courses with a C or better and your GPA ends where you entered it."
                        if applicant.courses_unknown else
                        "Odds assume every in-progress course finishes with a C or better and your GPA ends where you entered it.")
    for code in applicant.choices:
        major = majors[code]
        if code in CHEM_HEAVY and applicant.courses_unknown:
            warnings.append(f"{code} requires CHEM 119 (or CHEM 107/117) plus CHEM 120: plan them into your schedule.")
        elif code in CHEM_HEAVY and not _has_chem_8_hours(applicant.courses):
            warnings.append(f"{code} requires 8 hours of fundamentals of chemistry (CHEM 119 or CHEM 107/117, plus CHEM 120); "
                            "your course list does not show it. Confirm with your advisor.")
        if major["campus"] != applicant.campus:
            warnings.append(f"{code} is on the {major['campus']} campus. Offers are binding: list it only if you will relocate "
                            "and finish your degree there.")
        if rates[code].low_data:
            warnings.append(f"{code} has very few recent applicants; its estimate leans on college-wide averages.")
    if applicant.cum_gpa >= 3.75 and auto.status == "no":
        warnings.append("Your GPA clears 3.75 but automatic entry does not apply: " + " ".join(auto.reasons))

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
        vol = cutoff_volatility()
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
                     round(cutoff_volatility()[code], 3))
        for i, code in enumerate(applicant.choices)
    ]
    assumptions = [
        "Automatic entry and eligibility follow the published Class of 2029/2030 rules exactly.",
        f"Holistic odds are calibrated to official ETAM outcomes ({', '.join(cfg['references'])}), adjusted for an "
        f"applicant pool {growth:+.0%} vs those cycles with each major's seats held fixed. Default basis: "
        f"{cfg['cohort_growth_basis']}",
        "Recent trend: the spring ETAM pool is flat (3,037 to 3,130, 2023-2026) but the automatic-entry share fell "
        "from 39% to 30%, so more applicants compete in holistic review. Majors that placed nearly everyone may "
        "have spare seats, so growth may overstate their tightening.",
        "TAMU does not publish holistic-review weights. GPA is weighted most, then application strength. Applicant GPAs "
        f"are modelled as Normal(mean {pool['mean']:.2f}, sd {pool['sd']}), pinned so {pool['auto_share']:.0%} reach 3.75, "
        "matching the published automatic-entry share.",
        f"Major-weighted GPA = {1 - a['relevant_course_blend']:.0%} cumulative GPA + {a['relevant_course_blend']:.0%} your "
        "hours-weighted average grade in that major's key courses (e.g. PHYS 206 and MATH for MEEN), using catalog credit hours.",
        "Cutoffs move between cycles, and each major's uncertainty is measured from its own SP25-to-SP26 jump "
        "(blended with the college-wide typical jump): ELEN (92% to 42%) and CPEN (70% to 92%) get wide bands, "
        f"MEEN, AERO, CHEN and CVEN narrow ones. No major's rate is taken above {a['rate_ceiling']:.0%}.",
        "The real application includes three essays this tool does not read; the resume/portfolio score stands in for them.",
        "Historically 100% of eligible applicants received some offer, so 'not placed in a listed choice' usually "
        "means placement in whichever listed major still has room.",
    ]
    return Prediction(cycle, cfg["label"], elig, auto, results, max(0.0, unresolved), first_range,
                      applicant.judgment is None, growth, gpa_from_list, list_hours, warnings, assumptions)
