"""ETAM eligibility and automatic-entry rules for General Engineering, Classes of 2029 and 2030.

Source: engineering.tamu.edu/academics/undergraduate/entry-to-a-major/class-of-2029.html and
class-of-2030.html (identical requirements, retrieved 2026-12-15).
"""

import re
from dataclasses import dataclass, field

PASSING = {"A", "B", "C"}
IN_PROGRESS = "IP"
AUTO_ENTRY_GPA = 3.75
MIN_GPA = 2.0
GRADE_POINTS = {"A": 4, "B": 3, "C": 2, "D": 1, "F": 0}
UNKNOWN_HOURS = 3

# Credit hours from catalog.tamu.edu course descriptions (retrieved 2026-12-15).
# MATH 253 is absent from the current catalog, so its hours must be entered.
CREDIT_HOURS: dict[str, float] = {
    "ENGR 102": 2, "ENGR 216": 2, "PHYS 216": 2, "ENGR 217": 2, "PHYS 217": 2,
    "PHYS 206": 3, "PHYS 207": 3, "CHEM 107": 3, "CHEM 117": 1, "CHEM 119": 4, "CHEM 120": 4,
    "MATH 150": 4, "MATH 151": 4, "MATH 152": 4, "MATH 251": 3, "MATH 304": 3, "MATH 308": 3,
    "CSCE 120": 3, "CSCE 121": 4, "CSCE 222": 3, "STAT 211": 3,
}

# Each group lists options; each option lists alternatives; each alternative is a set of
# courses that must all be completed. Two options per group are required.
GROUPS: dict[str, list[list[tuple[str, ...]]]] = {
    "engineering": [
        [("ENGR 102",)],
        [("ENGR 216",), ("PHYS 216",)],
    ],
    "science": [
        [("CHEM 119",), ("CHEM 107", "CHEM 117")],
        [("PHYS 206",)],
        [("PHYS 207",)],
        [("CHEM 120+",)],
    ],
    "math": [
        [("MATH 151",)],
        [("MATH 152",)],
        [("MATH 251",), ("MATH 253",)],
        [("MATH 308",)],
        [("MATH 304",), ("CSCE 222",)],
    ],
}
REQUIRED_PER_GROUP = 2


def normalize_code(raw: str) -> str:
    m = re.fullmatch(r"\s*([A-Za-z]{4})\s*-?\s*(\d{3})\s*", raw)
    if not m:
        raise ValueError(f"Course code must look like 'MATH 151', got {raw!r}")
    return f"{m.group(1).upper()} {m.group(2)}"


@dataclass(frozen=True)
class Course:
    code: str
    grade: str
    at_tamu: bool = True
    hours: float | None = None  # None: catalog value when known

    def __post_init__(self):
        object.__setattr__(self, "code", normalize_code(self.code))
        object.__setattr__(self, "grade", self.grade.strip().upper())
        if self.hours is None:
            object.__setattr__(self, "hours", CREDIT_HOURS.get(self.code))

    @property
    def gpa_hours(self) -> float:
        return self.hours if self.hours is not None else UNKNOWN_HOURS


def listed_gpa(courses: list[Course]) -> tuple[float | None, float]:
    """Hours-weighted GPA over letter-graded TAMU courses (no AP/transfer, IP, or S/U)."""
    graded = [c for c in courses if c.at_tamu and c.grade in GRADE_POINTS]
    hours = sum(c.gpa_hours for c in graded)
    if not hours:
        return None, 0
    return sum(GRADE_POINTS[c.grade] * c.gpa_hours for c in graded) / hours, hours


def planned_term_gpa(planned: list[tuple[str, str, float | None]]) -> tuple[float | None, float]:
    """(code, expected letter grade, hours or None for catalog/3) -> expected term GPA and hours."""
    return listed_gpa([Course(code, grade, True, hours) for code, grade, hours in planned])


def project_gpa(current_gpa: float | None, current_hours: float, term_gpa: float, term_hours: float) -> float:
    """Cumulative GPA after this semester; TAMU GPA is grade points over graded hours."""
    if current_gpa is None:
        return term_gpa  # first semester: no record yet
    if not current_hours:
        raise ValueError("Enter your graded hours so far; a GPA without its hours can't be combined.")
    return (current_gpa * current_hours + term_gpa * term_hours) / (current_hours + term_hours)



@dataclass
class GroupStatus:
    done: list[str] = field(default_factory=list)
    pending: list[str] = field(default_factory=list)
    needed: int = REQUIRED_PER_GROUP

    @property
    def met(self) -> bool:
        return len(self.done) >= self.needed

    @property
    def reachable(self) -> bool:
        return len(self.done) + len(self.pending) >= self.needed


@dataclass
class Eligibility:
    status: str  # "eligible" | "pending" | "ineligible"
    groups: dict[str, GroupStatus]
    issues: list[str]


@dataclass
class AutoEntry:
    status: str  # "qualifies" | "pending" | "no"
    reasons: list[str]


def _matches(code: str, wanted: str) -> bool:
    if wanted == "CHEM 120+":
        subject, number = code.split()
        return subject == "CHEM" and int(number) >= 120
    return code == wanted


def _state(courses: list[Course], wanted: str) -> str | None:
    states = {("done" if c.grade in PASSING else "pending" if c.grade == IN_PROGRESS else None)
              for c in courses if c.at_tamu and _matches(c.code, wanted)}
    return "done" if "done" in states else "pending" if "pending" in states else None


def _option_state(courses: list[Course], option: list[tuple[str, ...]]) -> str | None:
    best = None
    for alternative in option:
        states = [_state(courses, wanted) for wanted in alternative]
        if all(s == "done" for s in states):
            return "done"
        if all(s in ("done", "pending") for s in states):
            best = "pending"
    return best


def _label(option: list[tuple[str, ...]]) -> str:
    return " or ".join("/".join(alt) for alt in option)


def check_eligibility(courses: list[Course], cum_gpa: float, term_gpa: float,
                      assume_coursework: bool = False) -> Eligibility:
    """assume_coursework: classes not chosen yet; missing ETAM courses count as planned."""
    groups: dict[str, GroupStatus] = {}
    issues: list[str] = []
    for name, options in GROUPS.items():
        status = GroupStatus()
        for option in options:
            state = _option_state(courses, option)
            if state == "done":
                status.done.append(_label(option))
            elif state == "pending":
                status.pending.append(_label(option))
        groups[name] = status
        if not status.reachable and not assume_coursework:
            issues.append(
                f"Need {REQUIRED_PER_GROUP} {name} courses taken at Texas A&M with a C or better "
                f"(have {len(status.done)}, in progress {len(status.pending)})."
            )
    if cum_gpa < MIN_GPA:
        issues.append(f"Cumulative Texas A&M GPA must be at least {MIN_GPA}.")
    if term_gpa < MIN_GPA:
        issues.append(f"Term GPA must be at least {MIN_GPA}.")

    if issues:
        status = "ineligible"
    elif all(g.met for g in groups.values()):
        status = "eligible"
    else:
        status = "pending"
        issues.append("Assumes you will finish two math, two science and two engineering ETAM courses at TAMU "
                      "with a C or better." if assume_coursework else
                      "Eligibility depends on finishing in-progress courses with a C or better.")
    return Eligibility(status, groups, issues)


def check_auto_entry(
    eligibility: Eligibility,
    *,
    cum_gpa: float,
    national_merit: bool,
    full_time: bool,
    honor_violation: bool,
    incomplete: bool,
    semester: int,
    start_math: str,
) -> AutoEntry:
    reasons: list[str] = []
    if eligibility.status == "ineligible":
        reasons.append("Not ETAM eligible.")
    if cum_gpa < AUTO_ENTRY_GPA and not national_merit:
        reasons.append(f"Cumulative GPA below {AUTO_ENTRY_GPA} and not a National Merit Scholar.")
    if not full_time:
        reasons.append("A semester below full-time status forfeits automatic entry.")
    if honor_violation:
        reasons.append("An honor code violation forfeits automatic entry.")
    if incomplete:
        reasons.append("A temporary grade of I (incomplete) forfeits automatic entry.")
    if start_math == "151+" and semester != 2:
        reasons.append("Students who started in MATH 151 or higher are auto-entry eligible only in their 2nd semester.")
    elif start_math == "150" and semester != 3:
        reasons.append("Students who started in MATH 150 are auto-entry eligible only in their 3rd semester.")
    elif start_math not in ("151+", "150"):
        reasons.append("Published rules only define auto-entry timing for MATH 150 and MATH 151+ starters; ask your advisor.")

    if reasons:
        return AutoEntry("no", reasons)
    if eligibility.status == "pending":
        return AutoEntry("pending", ["Qualifies once in-progress courses finish with a C or better and GPA stays at or above 3.75."])
    return AutoEntry("qualifies", ["Meets every published automatic-entry requirement: placed in 1st-choice major."])
