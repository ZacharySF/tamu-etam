import re

import pytest

from etam_predictor.catalog import load_courses
from etam_predictor.rules import CREDIT_HOURS

ETAM_COURSES = ["MATH 151", "MATH 152", "PHYS 206", "PHYS 207", "CHEM 107", "CHEM 117",
                "CHEM 119", "CHEM 120", "ENGR 102", "ENGR 216", "CSCE 222"]


@pytest.fixture(scope="module")
def catalog():
    return load_courses()


@pytest.fixture(scope="module")
def by_code(catalog):
    return {c[0]: c for c in catalog["courses"]}


def test_catalog_records_provenance(catalog):
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", catalog["retrieved"])
    assert catalog["source"].startswith("https://catalog.tamu.edu/undergraduate/course-descriptions")


def test_catalog_covers_every_subject(catalog):
    assert len(catalog["courses"]) >= 4000
    assert len({c[0][:4] for c in catalog["courses"]}) >= 150


def test_courses_are_well_formed_sorted_and_unique(catalog):
    codes = [c[0] for c in catalog["courses"]]
    assert codes == sorted(set(codes))
    for code, title, lo, hi in catalog["courses"]:
        assert re.fullmatch(r"[A-Z]{4} \d{3}", code)
        assert int(code[5:]) < 600
        assert isinstance(title, str) and title
        assert isinstance(lo, int | float) and isinstance(hi, int | float)
        assert 0 <= lo <= hi


@pytest.mark.parametrize("code", ETAM_COURSES)
def test_etam_courses_present(by_code, code):
    assert code in by_code


@pytest.mark.parametrize("code", sorted(set(ETAM_COURSES) | set(CREDIT_HOURS)))
def test_etam_hours_match_rules(by_code, code):
    assert code in by_code
    _, _, lo, hi = by_code[code]
    assert lo == hi == CREDIT_HOURS[code]


def test_variable_hours_parsed_as_range(by_code):
    # MATH 491 Research: "Credits 0 to 3." in the catalog.
    assert by_code["MATH 491"][2] < by_code["MATH 491"][3]


def test_load_courses_is_cached():
    assert load_courses() is load_courses()
