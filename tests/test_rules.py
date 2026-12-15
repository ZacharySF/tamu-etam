import pytest

from etam_predictor.rules import Course, check_auto_entry, check_eligibility, listed_gpa

FULL_SET = [
    Course("ENGR 102", "A"),
    Course("ENGR 216", "B"),
    Course("CHEM 107", "A"),
    Course("CHEM 117", "A"),
    Course("PHYS 206", "B"),
    Course("MATH 151", "A"),
    Course("MATH 152", "C"),
]


def auto(elig, **overrides):
    args = dict(
        cum_gpa=3.8, national_merit=False, full_time=True, honor_violation=False,
        incomplete=False, semester=2, start_math="151+",
    )
    args.update(overrides)
    return check_auto_entry(elig, **args)


def test_complete_coursework_with_c_or_better_is_eligible():
    assert check_eligibility(FULL_SET, 3.2, 3.0).status == "eligible"


def test_d_grade_does_not_count_toward_a_group():
    courses = [c if c.code != "MATH 152" else Course("MATH 152", "D") for c in FULL_SET]
    elig = check_eligibility(courses, 3.2, 3.0)
    assert elig.status == "ineligible"
    assert not elig.groups["math"].met


def test_ap_or_dual_credit_courses_do_not_count():
    courses = [c if c.code != "PHYS 206" else Course("PHYS 206", "A", at_tamu=False) for c in FULL_SET]
    assert check_eligibility(courses, 3.2, 3.0).status == "ineligible"


def test_chem_107_without_117_lab_is_not_a_science_course():
    courses = [c for c in FULL_SET if c.code != "CHEM 117"]
    assert not check_eligibility(courses, 3.2, 3.0).groups["science"].met


def test_paired_options_count_once():
    # MATH 251 and MATH 253 are one list item, so they cannot satisfy both math slots.
    courses = [c for c in FULL_SET if not c.code.startswith("MATH")]
    courses += [Course("MATH 251", "A"), Course("MATH 253", "A")]
    assert not check_eligibility(courses, 3.2, 3.0).groups["math"].met


def test_engr_216_and_phys_216_are_the_same_course():
    courses = [c for c in FULL_SET if c.code != "ENGR 102"] + [Course("PHYS 216", "A")]
    assert not check_eligibility(courses, 3.2, 3.0).groups["engineering"].met


def test_in_progress_courses_make_eligibility_pending():
    courses = [c if c.code != "MATH 152" else Course("MATH 152", "IP") for c in FULL_SET]
    assert check_eligibility(courses, 3.2, 3.0).status == "pending"


def test_gpa_below_two_is_ineligible():
    assert check_eligibility(FULL_SET, 1.95, 3.0).status == "ineligible"
    assert check_eligibility(FULL_SET, 3.0, 1.9).status == "ineligible"


def test_auto_entry_at_exactly_3_75():
    elig = check_eligibility(FULL_SET, 3.75, 3.6)
    assert auto(elig, cum_gpa=3.75).status == "qualifies"
    assert auto(elig, cum_gpa=3.74).status == "no"


def test_national_merit_scholar_gets_auto_entry_below_3_75():
    elig = check_eligibility(FULL_SET, 3.1, 3.0)
    assert auto(elig, cum_gpa=3.1, national_merit=True).status == "qualifies"


def test_math_151_starters_only_auto_in_second_semester():
    elig = check_eligibility(FULL_SET, 3.9, 3.9)
    assert auto(elig, semester=2, start_math="151+").status == "qualifies"
    assert auto(elig, semester=3, start_math="151+").status == "no"


def test_math_150_starters_only_auto_in_third_semester():
    elig = check_eligibility(FULL_SET, 3.9, 3.9)
    assert auto(elig, semester=2, start_math="150").status == "no"
    assert auto(elig, semester=3, start_math="150").status == "qualifies"


def test_part_time_honor_or_incomplete_forfeits_auto_entry():
    elig = check_eligibility(FULL_SET, 3.9, 3.9)
    assert auto(elig, full_time=False).status == "no"
    assert auto(elig, honor_violation=True).status == "no"
    assert auto(elig, incomplete=True).status == "no"


def test_auto_entry_is_pending_while_eligibility_is_pending():
    courses = [c if c.code != "MATH 152" else Course("MATH 152", "IP") for c in FULL_SET]
    elig = check_eligibility(courses, 3.9, 3.9)
    assert auto(elig).status == "pending"


def test_course_hours_default_from_catalog_and_can_be_overridden():
    assert Course("MATH 151", "A").hours == 4
    assert Course("chem117", "A").hours == 1
    assert Course("ENGR 102", "A").hours == 2
    assert Course("HIST 105", "A").hours is None
    assert Course("HIST 105", "A", hours=3).hours == 3


def test_listed_gpa_is_hours_weighted_over_graded_tamu_courses():
    courses = [Course("MATH 151", "A"), Course("CHEM 117", "C"), Course("PHYS 206", "IP"),
               Course("MATH 152", "A", at_tamu=False), Course("ENGR 102", "S")]
    gpa, hours = listed_gpa(courses)
    assert gpa == pytest.approx((4 * 4 + 2 * 1) / 5)
    assert hours == 5


def test_listed_gpa_counts_unknown_hours_as_three():
    gpa, hours = listed_gpa([Course("HIST 105", "A"), Course("CHEM 117", "C")])
    assert hours == 4 and gpa == pytest.approx((12 + 2) / 4)


def test_listed_gpa_is_none_without_graded_courses():
    assert listed_gpa([Course("MATH 151", "IP")]) == (None, 0)


def test_assumed_coursework_makes_eligibility_pending_not_ineligible():
    elig = check_eligibility([], 3.3, 3.2, assume_coursework=True)
    assert elig.status == "pending"
    assert check_eligibility([], 1.9, 3.2, assume_coursework=True).status == "ineligible"


def test_projected_gpa_combines_current_record_with_this_semester():
    from etam_predictor.rules import project_gpa
    assert project_gpa(3.5, 15, 3.2, 15) == pytest.approx(3.35)
    assert project_gpa(3.8, 30, 2.0, 10) == pytest.approx((3.8 * 30 + 20) / 40)
    assert project_gpa(None, 0, 3.1, 14) == pytest.approx(3.1)  # first semester: no record yet


def test_planned_term_gpa_uses_expected_grades_and_catalog_hours():
    from etam_predictor.rules import planned_term_gpa
    gpa, hours = planned_term_gpa([("MATH 152", "B", None), ("PHYS 206", "A", None), ("HIST 106", "A", 3)])
    assert hours == 10
    assert gpa == pytest.approx((12 + 12 + 12) / 10)


def test_projected_gpa_refuses_a_prior_gpa_without_its_hours():
    # A GPA so far with zero hours used to be silently ignored, replacing the record with the term guess.
    from etam_predictor.rules import project_gpa
    with pytest.raises(ValueError, match="hours"):
        project_gpa(2.583, 0, 4.0, 15)
