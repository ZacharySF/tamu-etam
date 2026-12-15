"""ETAM placement model.

Automatic entry is rule-based (published policy). Holistic review is modelled as a latent score
S = w_gpa * z_gpa + w_app * z_app + noise over the pool of non-auto applicants. Each major admits
the share of that pool its published outcomes imply, so major m's 1st-choice threshold is
t_m = Phi^-1(1 - holistic_first_rate_m). Lower choices use a separate, much tighter rate derived
from how many 2nd/3rd+ choice students each major actually placed.
"""

import json
import random
from dataclasses import dataclass, field
from functools import cache
from importlib.resources import files
from math import sqrt
from statistics import NormalDist

from .judge import Judgment
from .rules import AutoEntry, Course, Eligibility, check_auto_entry, check_eligibility

N = NormalDist()
GRADE_POINTS = {"A": 4, "B": 3, "C": 2, "D": 1, "F": 0}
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


@cache
def holistic_rates(cycle: str) -> dict[str, Rates]:
    data = load_data()
    cfg = data["cycles"][cycle]
    k = cfg["smoothing"]
    listing = data["model_assumptions"]["lower_choice_listing_factor"]
    ceiling = data["model_assumptions"]["rate_ceiling"]
    prior = holistic_rates(cfg["prior_cycle"]) if "prior_cycle" in cfg else None

    agg = {m: [0.0, 0.0, 0.0, 0.0] for m in data["majors"]}  # eligible, non-auto, h1, lower
    for ref, weight in cfg["references"].items():
        for m, (elig, auto, h1, h2, h3) in data["outcomes"][ref].items():
            a = agg[m]
            a[0] += weight * elig
            a[1] += weight * (elig - auto)
            a[2] += weight * h1
            a[3] += weight * (h2 + h3)

    total_elig = sum(a[0] for a in agg.values())
    total_holistic = sum(a[1] for a in agg.values())
    total_h1 = sum(a[2] for a in agg.values())
    total_lower = sum(a[3] for a in agg.values())
    not_placed_first = total_holistic - total_h1
    pooled_first = total_h1 / total_holistic
    pooled_lower = total_lower / (not_placed_first * listing)

    rates = {}
    for m, (elig, holistic, h1, lower) in agg.items():
        p_first = prior[m].first if prior else pooled_first
        p_lower = prior[m].lower if prior else pooled_lower
        # Demand for a major as a lower choice is approximated by its share of 1st-choice demand.
        demand = not_placed_first * (elig / total_elig) * listing
        rates[m] = Rates(
            first=_clamp((h1 + k * p_first) / (holistic + k), 0.001, ceiling),
            lower=_clamp((lower + k * p_lower) / (demand + k), 0.005, ceiling),
            applicants=holistic,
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


def _gpa_z(gpa: float, pool: dict) -> float:
    dist = NormalDist(pool["mean"], pool["sd"])
    lo, hi = dist.cdf(pool["min"]), dist.cdf(pool["max"])
    pct = (dist.cdf(gpa) - lo) / (hi - lo)
    return N.inv_cdf(_clamp(pct, 0.001, 0.999))


def _effective_gpa(applicant: Applicant, family: str, assumptions: dict) -> float:
    relevant = set(assumptions["relevant_courses"][family])
    points = [GRADE_POINTS[c.grade] for c in applicant.courses
              if c.at_tamu and c.code in relevant and c.grade in GRADE_POINTS]
    if not points:
        return applicant.cum_gpa
    blend = assumptions["relevant_course_blend"]
    return (1 - blend) * applicant.cum_gpa + blend * (sum(points) / len(points))


def _has_chem_8_hours(courses: list[Course]) -> bool:
    ok = {c.code for c in courses if c.grade in ("A", "B", "C", "IP")}
    first_course = "CHEM 119" in ok or {"CHEM 107", "CHEM 117"} <= ok
    return first_course and "CHEM 120" in ok


def predict(applicant: Applicant, cycle: str) -> Prediction:
    data = load_data()
    majors = data["majors"]
    cfg = data["cycles"][cycle]
    _validate(applicant, majors)
    a = data["model_assumptions"]
    rates = holistic_rates(cycle)

    elig = check_eligibility(applicant.courses, applicant.cum_gpa, applicant.term_gpa)
    auto = check_auto_entry(
        elig, cum_gpa=applicant.cum_gpa, national_merit=applicant.national_merit,
        full_time=applicant.full_time, honor_violation=applicant.honor_violation,
        incomplete=applicant.incomplete, semester=applicant.semester, start_math=applicant.start_math,
    )

    warnings: list[str] = []
    if elig.status == "pending":
        warnings.append("Odds assume every in-progress course finishes with a C or better and your GPA ends where you entered it.")
    for code in applicant.choices:
        major = majors[code]
        if code in CHEM_HEAVY and not _has_chem_8_hours(applicant.courses):
            warnings.append(f"{code} requires 8 hours of fundamentals of chemistry (CHEM 119 or CHEM 107/117, plus CHEM 120); "
                            "your course list does not show it. Confirm with your advisor.")
        if major["campus"] != applicant.campus:
            warnings.append(f"{code} is on the {major['campus']} campus. Offers are binding: list it only if you will relocate "
                            "and finish your degree there.")
        if rates[code].low_data:
            warnings.append(f"{code} has very few recent applicants; its estimate leans on college-wide averages.")
    if applicant.cum_gpa >= 3.75 and auto.status == "no":
        warnings.append("Your GPA clears 3.75 but automatic entry does not apply: " + " ".join(auto.reasons))

    sd_noise = sqrt(1 - a["weight_gpa"] ** 2 - a["weight_application"] ** 2)
    eff = {code: _effective_gpa(applicant, majors[code]["family"], a) for code in applicant.choices}

    def mu(code: str, z_app: float) -> float:
        return a["weight_gpa"] * _gpa_z(eff[code], a["holistic_gpa_pool"]) + a["weight_application"] * z_app

    def z_app(code: str) -> float:
        j = applicant.judgment
        if j is None:
            return 0.0
        score = 0.5 * j.overall + 0.5 * j.major_fit.get(code, j.overall)
        return _clamp((score - 50) / a["application_score_sd"], -2.5, 2.5)

    probs = [0.0] * len(applicant.choices)
    first_range: tuple[float, float] | None = None
    if elig.status == "ineligible":
        unresolved = 1.0
    elif auto.status in ("qualifies", "pending"):
        probs[0], unresolved = 1.0, 0.0
    else:
        thresholds = [N.inv_cdf(1 - (rates[c].first if i == 0 else rates[c].lower))
                      for i, c in enumerate(applicant.choices)]
        means = [mu(c, z_app(c)) for c in applicant.choices]
        rng = random.Random(a["seed"])
        shared_sd = sd_noise * sqrt(a["shared_noise_fraction"])
        # Each major's cutoff also moves between cycles; that shift is independent per major.
        cutoff_sd = a["cutoff_shift_sd"]
        own_sd = sqrt(sd_noise ** 2 * (1 - a["shared_noise_fraction"]) + cutoff_sd ** 2)
        sims = a["simulations"]
        counts = [0] * len(applicant.choices)
        for _ in range(sims):
            shared = rng.gauss(0, shared_sd)
            for i in range(len(applicant.choices)):
                if means[i] + shared + rng.gauss(0, own_sd) > thresholds[i]:
                    counts[i] += 1
                    break
        probs = [c / sims for c in counts]
        unresolved = 1 - sum(probs)
        if applicant.judgment is None:
            top = applicant.choices[0]
            total_sd = sqrt(sd_noise ** 2 + cutoff_sd ** 2)
            low, high = (N.cdf((mu(top, z) - thresholds[0]) / total_sd) for z in (-1.0, 1.0))
            first_range = (low, high)

    results = [
        ChoiceResult(i + 1, code, majors[code]["name"], majors[code]["campus"], probs[i],
                     rates[code].first, rates[code].lower, rates[code].low_data, round(eff[code], 3))
        for i, code in enumerate(applicant.choices)
    ]
    assumptions = [
        "Automatic entry and eligibility follow the published Class of 2029/2030 rules exactly.",
        f"Holistic odds are calibrated to official ETAM outcomes ({', '.join(cfg['references'])}); "
        "this cycle's capacities are not published yet and may differ.",
        "TAMU does not publish holistic-review weights. GPA is weighted most, then application strength; "
        "the GPA spread of non-auto applicants is an assumption.",
        f"Major-weighted GPA = {1 - a['relevant_course_blend']:.0%} cumulative GPA + {a['relevant_course_blend']:.0%} your "
        "average grade in that major's key courses (e.g. PHYS 206 and MATH for MEEN), unweighted by credit hours.",
        f"Outside automatic entry nothing is treated as certain: cutoffs move between cycles (ELEN's placement rate fell "
        f"from 92% to 42% in one year), and no major's rate is taken above {a['rate_ceiling']:.0%}.",
        "The real application includes three essays this tool does not read; the resume/portfolio score stands in for them.",
        "Historically 100% of eligible applicants received some offer, so 'not placed in a listed choice' usually "
        "means placement in whichever listed major still has room.",
    ]
    return Prediction(cycle, cfg["label"], elig, auto, results, max(0.0, unresolved), first_range,
                      applicant.judgment is None, warnings, assumptions)
