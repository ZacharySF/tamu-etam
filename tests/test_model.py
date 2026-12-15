import pytest

from etam_predictor.judge import Judgment
from etam_predictor.model import Applicant, holistic_rates, load_data, predict
from etam_predictor.rules import Course

COURSES = [
    Course("ENGR 102", "A"), Course("ENGR 216", "B"), Course("CHEM 119", "B"),
    Course("PHYS 206", "B"), Course("MATH 151", "A"), Course("MATH 152", "B"),
]


def applicant(**overrides):
    args = dict(
        cum_gpa=3.4, term_gpa=3.4, courses=COURSES,
        choices=["MEEN", "AERO", "INEN"], semester=2, start_math="151+",
    )
    args.update(overrides)
    return Applicant(**args)


def first(pred):
    return pred.choices[0].probability


def test_transcribed_outcomes_match_published_totals():
    data = load_data()
    for cycle, totals in data["published_totals"].items():
        rows = data["outcomes"][cycle].values()
        assert [sum(col) for col in zip(*rows)] == totals, cycle


def test_spring_rates_reflect_recent_competitiveness():
    rates = holistic_rates("spring-2027")
    assert rates["CPSC-CS"].first > 0.9  # every non-auto CS 1st-choice applicant placed in SP26
    assert rates["MEEN"].first < 0.35
    assert 0.4 < rates["ELEN"].first < 0.6  # ELEN tightened sharply from SP25 to SP26
    assert rates["MEEN"].lower < 0.02  # MEEN placed 1 lower-choice student in each spring
    assert rates["IDIS-CS"].lower > 0.9


def test_fall_cycle_uses_fall_data():
    assert holistic_rates("fall-2026")["MEEN"].first < holistic_rates("spring-2027")["MEEN"].first


def test_unknown_cycle_is_rejected():
    with pytest.raises(KeyError):
        holistic_rates("spring-1999")


def test_auto_entry_guarantees_first_choice():
    pred = predict(applicant(cum_gpa=3.8, term_gpa=3.8), "spring-2027")
    assert pred.auto_entry.status == "qualifies"
    assert first(pred) == 1.0
    assert pred.unresolved == 0.0


def test_higher_gpa_raises_first_choice_odds():
    odds = [first(predict(applicant(cum_gpa=g), "spring-2027")) for g in (2.6, 3.0, 3.4, 3.7)]
    assert odds == sorted(odds) and odds[0] < odds[-1]


def test_stronger_application_raises_first_choice_odds():
    def with_score(score):
        j = Judgment(overall=score, major_fit={"MEEN": score, "AERO": score, "INEN": score})
        return first(predict(applicant(judgment=j), "spring-2027"))
    assert with_score(25) < with_score(50) < with_score(85)


def test_unknown_application_reports_a_range_around_the_estimate():
    pred = predict(applicant(), "spring-2027")
    low, high = pred.first_choice_range
    assert low < first(pred) < high


def test_closed_majors_rarely_take_lower_choice_applicants():
    pred = predict(applicant(choices=["AERO", "MEEN", "IDIS-CS"]), "spring-2027")
    assert pred.choices[1].probability < 0.02
    assert pred.choices[2].probability > pred.choices[1].probability


def test_choice_probabilities_and_unresolved_sum_to_one():
    pred = predict(applicant(cum_gpa=2.5, choices=["MEEN", "ELEN", "AERO"]), "spring-2027")
    total = sum(c.probability for c in pred.choices) + pred.unresolved
    assert total == pytest.approx(1.0)
    assert pred.unresolved > 0.3


def test_ineligible_applicant_gets_no_placement_odds():
    pred = predict(applicant(courses=COURSES[:3]), "spring-2027")
    assert pred.eligibility.status == "ineligible"
    assert all(c.probability == 0 for c in pred.choices)


def test_choices_must_be_three_to_five_unique_known_majors():
    for bad in (["MEEN", "AERO"], ["MEEN", "MEEN", "AERO"], ["MEEN", "AERO", "XXXX"],
                ["MEEN", "AERO", "INEN", "CVEN", "ELEN", "CPEN"]):
        with pytest.raises(ValueError):
            predict(applicant(choices=bad), "spring-2027")


def test_chemistry_heavy_majors_warn_without_8_hours_of_chemistry():
    courses = [c for c in COURSES if c.code != "CHEM 119"] + [Course("PHYS 207", "A")]
    pred = predict(applicant(courses=courses, choices=["CHEN", "MEEN", "INEN"]), "spring-2027")
    assert any("CHEN" in w and "chemistry" in w for w in pred.warnings)


def test_other_campus_choice_warns_about_relocation():
    pred = predict(applicant(choices=["MEEN", "AERO", "OCEN-GV"]), "spring-2027")
    assert any("OCEN-GV" in w and "Galveston" in w for w in pred.warnings)


def test_bigger_applicant_pool_with_fixed_seats_lowers_holistic_rates():
    base = holistic_rates("spring-2027", 0.0)
    boom = holistic_rates("spring-2027", 0.2)
    assert boom["MEEN"].first < base["MEEN"].first
    assert boom["INEN"].lower <= base["INEN"].lower


def test_cohort_growth_hurts_holistic_odds_but_not_automatic_entry():
    hol = applicant(cum_gpa=3.5)
    assert first(predict(hol, "spring-2027", cohort_growth=0.25)) < first(predict(hol, "spring-2027", cohort_growth=0.0))
    assert first(predict(applicant(cum_gpa=3.8, term_gpa=3.8), "spring-2027", cohort_growth=0.25)) == 1.0


def test_cohort_growth_outside_plausible_range_is_rejected():
    with pytest.raises(ValueError):
        predict(applicant(), "spring-2027", cohort_growth=0.9)


def test_major_weighted_gpa_weights_key_courses_by_credit_hours():
    courses = COURSES + [Course("PHYS 216", "A")]
    courses = [c for c in courses if c.code not in ("ENGR 216", "PHYS 206", "MATH 152")]
    courses = [Course("MATH 151", "C") if c.code == "MATH 151" else c for c in courses]
    pred = predict(applicant(courses=courses + [Course("ENGR 216", "IP"), Course("PHYS 206", "IP"), Course("MATH 152", "IP")]),
                   "spring-2027")
    # MEEN key courses graded: PHYS 216 A (2 h), MATH 151 C (4 h) -> 16/6, not the unweighted 3.0.
    assert pred.choices[0].effective_gpa == pytest.approx(0.75 * 3.4 + 0.25 * 16 / 6, abs=1e-3)


def test_warns_when_entered_gpa_disagrees_with_listed_classes():
    many = COURSES + [Course("CHEM 120", "A"), Course("HIST 105", "A"), Course("ENGL 104", "A")]
    pred = predict(applicant(cum_gpa=2.5, courses=many), "spring-2027")
    assert any("listed classes" in w for w in pred.warnings)
    assert pred.listed_gpa == pytest.approx(103 / 29)  # 19 h listed core + CHEM 120 (4) + HIST/ENGL (3 h each, default)
    assert not any("listed classes" in w for w in predict(applicant(cum_gpa=3.5, courses=many), "spring-2027").warnings)
