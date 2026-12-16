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


def test_forecast_shrinks_last_spring_toward_the_all_majors_rate():
    # Past cycles regress toward the all-majors rate (CS: 8% -> 61% -> 97% -> 100% of holistic applicants),
    # so each forecast sits between the major's last rate and the pooled rate.
    rates = holistic_rates("spring-2027", 0.0)
    sp26 = load_data()["outcomes"]["SP26"]
    pooled = sum(r[2] for r in sp26.values()) / sum(r[0] - r[1] for r in sp26.values())
    for major in ("MEEN", "ELEN", "AERO", "CHEN", "INEN"):
        elig, auto, h1, _, _ = sp26[major]
        last = h1 / (elig - auto)
        assert min(last, pooled) < rates[major].first < max(last, pooled), major
    assert rates["MEEN"].lower < 0.02  # MEEN placed 1 lower-choice student in each spring
    assert rates["IDIS-CS"].lower > 0.9


def test_backtested_forecast_beats_carrying_last_cycle_forward():
    from etam_predictor.model import replay_log_loss
    for cycle in ("spring-2027", "fall-2026"):
        fc = load_data()["cycles"][cycle]["forecast"]
        chosen = replay_log_loss(fc["history"], fc["stability_scale"], fc["jump_shrinkage"])
        carry = replay_log_loss(fc["history"], 1e9, fc["jump_shrinkage"])  # weight 1 on the last cycle
        assert chosen < carry - 0.02, cycle


def test_steady_majors_keep_more_of_their_last_rate_than_volatile_ones():
    # MEEN placed 41%, 30%, 29%, 28% of holistic applicants (2023-2026); CS placed 8%, 61%, 97%, 100%.
    from etam_predictor.model import stability_weights
    fc = load_data()["cycles"]["spring-2027"]["forecast"]
    w = stability_weights(fc["history"], fc["stability_scale"], fc["jump_shrinkage"])
    assert w["CPSC-CS"] < w["ELEN"] < w["MEEN"] < 1
    assert 0 < w["CPSC-CS"]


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
    # MEEN key courses graded: PHYS 216 A (2 h), MATH 151 C (4 h), CHEM 119 B (4 h) -> 28/10, not the unweighted 3.0.
    assert pred.choices[0].effective_gpa == pytest.approx(0.75 * 3.4 + 0.25 * 28 / 10, abs=1e-3)


def test_warns_when_entered_gpa_disagrees_with_listed_classes():
    many = COURSES + [Course("CHEM 120", "A"), Course("HIST 105", "A"), Course("ENGL 104", "A")]
    pred = predict(applicant(cum_gpa=2.5, courses=many), "spring-2027")
    assert any("listed classes" in w for w in pred.warnings)
    assert pred.listed_gpa == pytest.approx(103 / 29)  # 19 h listed core + CHEM 120 (4) + HIST/ENGL (3 h each, default)
    assert not any("listed classes" in w for w in predict(applicant(cum_gpa=3.5, courses=many), "spring-2027").warnings)


def test_unknown_classes_predict_from_gpa_alone():
    pred = predict(applicant(courses=[], courses_unknown=True), "spring-2027")
    assert pred.eligibility.status == "pending"
    assert 0 < first(pred) < 1
    assert pred.choices[0].effective_gpa == 3.4
    warnings = predict(applicant(courses=[], courses_unknown=True, choices=["CHEN", "MEEN", "INEN"]), "spring-2027").warnings
    assert not any("does not show" in w for w in warnings)
    assert any("CHEN" in w and "CHEM 120" in w for w in warnings)


def test_gpa_pool_reproduces_the_published_auto_entry_share():
    from statistics import NormalDist
    from etam_predictor.model import gpa_pool
    data = load_data()
    totals = data["published_totals"]
    refs = data["cycles"]["spring-2027"]["references"]
    share = sum(w * totals[c][1] for c, w in refs.items()) / sum(w * totals[c][0] for c, w in refs.items())
    pool = gpa_pool("spring-2027")
    dist = NormalDist(pool["mean"], pool["sd"])
    above = 1 - dist.cdf(3.75)
    eligible = 1 - dist.cdf(2.0)
    assert above / eligible == pytest.approx(share, abs=0.01)


def test_model_reproduces_published_holistic_rates_over_the_applicant_pool():
    # Averaged over the non-auto pool (GPA percentile and application strength ~ N(0,1)),
    # each major's 1st-choice probability must equal the rate it was calibrated to.
    from statistics import NormalDist
    from etam_predictor.model import cutoff_volatility, holistic_first_probability
    rates = holistic_rates("spring-2027")
    grid = [NormalDist().inv_cdf((i + 0.5) / 60) for i in range(60)]
    for major in ("MEEN", "AERO", "ELEN", "CHEN"):
        rate = rates[major].first
        vol = cutoff_volatility("spring-2027")[major]
        avg = sum(holistic_first_probability(zg, za, rate, vol) for zg in grid for za in grid) / len(grid) ** 2
        assert avg == pytest.approx(rate, abs=0.02), major


def test_majors_whose_rates_swung_get_wider_cutoff_uncertainty():
    # CS went 8% -> 100% of holistic applicants over 2023-2026; AERO, MEEN and CVEN stayed within a few points.
    from etam_predictor.model import cutoff_volatility
    vol = cutoff_volatility("spring-2027")
    for steady in ("AERO", "MEEN", "CVEN"):
        assert vol["CPSC-CS"] > vol[steady] + 0.3, steady


def _lever(levers, kind):
    return next(lv for lv in levers if lv.kind == kind)


def test_raising_gpa_raises_first_choice_odds():
    from etam_predictor.model import levers
    base, found = levers(applicant(), "spring-2027")
    gpa = [lv for lv in found if lv.kind == "gpa"]
    assert gpa and all(lv.first > base.first for lv in gpa)
    assert gpa == sorted(gpa, key=lambda lv: lv.first)  # bigger raise, bigger effect


def test_reaching_automatic_entry_gpa_guarantees_first_choice():
    from etam_predictor.model import levers
    _, found = levers(applicant(cum_gpa=3.6, term_gpa=3.6), "spring-2027")
    assert _lever(found, "auto_entry").first == 1.0


def test_no_automatic_entry_lever_when_semester_rules_forbid_it():
    from etam_predictor.model import levers
    _, found = levers(applicant(cum_gpa=3.6, term_gpa=3.6, semester=3), "spring-2027")  # MATH 151 starter, sem 3
    assert not [lv for lv in found if lv.kind == "auto_entry"]


def test_stronger_application_raises_odds_when_unscored():
    from etam_predictor.model import levers
    base, found = levers(applicant(), "spring-2027")
    assert _lever(found, "application").first > base.first


def test_adding_a_major_with_spare_seats_raises_odds_of_any_listed_offer():
    from etam_predictor.model import levers
    a = applicant(choices=["MEEN", "AERO", "ELEN"])
    base, found = levers(a, "spring-2027")
    add = _lever(found, "add_choice")
    assert add.listed > base.listed
    code = add.label.split()[1]
    assert code not in a.choices and load_data()["majors"][code]["campus"] == a.campus


def test_no_extra_choice_suggested_when_it_would_not_help():
    # MEEN/AERO/INEN already gives an offer in some listed major almost surely (INEN takes lower choices).
    from etam_predictor.model import levers
    base, found = levers(applicant(), "spring-2027")
    assert base.listed > 0.99
    assert not [lv for lv in found if lv.kind == "add_choice"]


def test_no_levers_once_first_choice_is_certain():
    from etam_predictor.model import levers
    base, found = levers(applicant(cum_gpa=3.9, term_gpa=3.9), "spring-2027")
    assert base.first == 1.0 and found == []
