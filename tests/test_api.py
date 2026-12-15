import pytest
from fastapi.testclient import TestClient

from etam_predictor import app as app_module

client = TestClient(app_module.app)

COURSES = [
    {"code": "ENGR 102", "grade": "A"}, {"code": "ENGR 216", "grade": "A"},
    {"code": "CHEM 119", "grade": "A"}, {"code": "PHYS 206", "grade": "A"},
    {"code": "MATH 151", "grade": "A"}, {"code": "MATH 152", "grade": "B"},
]


def body(**overrides):
    b = dict(cycle="spring-2027", cum_gpa=3.3, term_gpa=3.3, semester=2, start_math="151+",
             courses=COURSES, choices=["CPSC-CS", "CPEN", "ELEN"])
    b.update(overrides)
    return b


def test_meta_lists_majors_and_cycles():
    meta = client.get("/api/meta").json()
    assert "CPSC-CS" in meta["majors"]
    assert meta["default_cycle"] in meta["cycles"]


def test_predict_returns_ranked_choice_odds():
    res = client.post("/api/predict", json=body())
    assert res.status_code == 200
    data = res.json()
    assert [c["code"] for c in data["choices"]] == ["CPSC-CS", "CPEN", "ELEN"]
    assert data["eligibility"]["status"] == "eligible"


def test_predict_rejects_too_few_choices():
    assert client.post("/api/predict", json=body(choices=["CPEN", "ELEN"])).status_code == 422


def test_predict_rejects_out_of_range_gpa():
    assert client.post("/api/predict", json=body(cum_gpa=4.5)).status_code == 422


def test_judge_without_configured_backend_is_unavailable(monkeypatch):
    monkeypatch.setattr(app_module, "select_backend", lambda: None)
    res = client.post("/api/judge", data={"majors": "MEEN,AERO,INEN"},
                      files=[("files", ("resume.txt", b"Robotics club captain", "text/plain"))])
    assert res.status_code == 503


def test_judge_rejects_oversized_upload(monkeypatch):
    monkeypatch.setattr(app_module, "select_backend", lambda: object())
    big = b"x" * (app_module.MAX_FILE_BYTES + 1)
    res = client.post("/api/judge", data={"majors": "MEEN,AERO,INEN"},
                      files=[("files", ("resume.txt", big, "text/plain"))])
    assert res.status_code == 413


def test_predict_reports_the_cohort_growth_it_used():
    res = client.post("/api/predict", json=body(cohort_growth=0.15)).json()
    assert res["cohort_growth"] == 0.15


def test_course_hours_are_accepted_and_bounded():
    ok = body(courses=COURSES + [{"code": "HIST 105", "grade": "A", "hours": 3}])
    assert client.post("/api/predict", json=ok).status_code == 200
    bad = body(courses=COURSES + [{"code": "HIST 105", "grade": "A", "hours": 12}])
    assert client.post("/api/predict", json=bad).status_code == 422


def test_project_gpa_endpoint_from_expected_grades():
    res = client.post("/api/project-gpa", json={
        "current_gpa": 3.6, "current_hours": 15,
        "planned": [{"code": "MATH 152", "expected": "B"}, {"code": "PHYS 206", "expected": "A"}],
    }).json()
    assert res["term_hours"] == 7
    assert res["term_gpa"] == pytest.approx(24 / 7)
    assert res["cum_gpa"] == pytest.approx((3.6 * 15 + 24) / 22)


def test_project_gpa_endpoint_from_guessed_term_gpa():
    res = client.post("/api/project-gpa", json={"current_gpa": 3.5, "current_hours": 15,
                                                "term_gpa": 3.0, "term_hours": 15}).json()
    assert res["cum_gpa"] == pytest.approx(3.25)


class _RecordingBackend:
    name = "fake"

    def __init__(self):
        self.prompts = []

    def complete(self, prompt, images=()):
        self.prompts.append(prompt)
        return '{"overall": 60, "major_fit": {}}'


def test_judge_accepts_typed_text_without_a_file(monkeypatch):
    backend = _RecordingBackend()
    monkeypatch.setattr(app_module, "select_backend", lambda: backend)
    res = client.post("/api/judge", data={"majors": "MEEN,AERO,INEN",
                                          "text": "Captain of the Aggie Robotics drivetrain subteam"})
    assert res.status_code == 200
    assert "Aggie Robotics drivetrain" in backend.prompts[0]


def test_judge_needs_a_file_or_typed_text(monkeypatch):
    monkeypatch.setattr(app_module, "select_backend", lambda: _RecordingBackend())
    assert client.post("/api/judge", data={"majors": "MEEN,AERO,INEN", "text": "   "}).status_code == 422


def test_project_gpa_endpoint_rejects_prior_gpa_without_hours():
    res = client.post("/api/project-gpa", json={"current_gpa": 2.583, "term_gpa": 4.0, "term_hours": 15})
    assert res.status_code == 422
    assert "hours" in res.json()["detail"]
    ok = client.post("/api/project-gpa", json={"current_gpa": 2.583, "current_hours": 15, "term_gpa": 4.0, "term_hours": 15})
    assert ok.json()["cum_gpa"] == pytest.approx((2.583 * 15 + 60) / 30)


PNG_1x1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


class _ImageRecordingBackend:
    name = "fake"

    def __init__(self):
        self.calls = []

    def complete(self, prompt, images=()):
        self.calls.append((prompt, list(images)))
        return '{"overall": 55, "major_fit": {}}'


def test_judge_accepts_a_pasted_image_alone(monkeypatch):
    backend = _ImageRecordingBackend()
    monkeypatch.setattr(app_module, "select_backend", lambda: backend)
    res = client.post("/api/judge", data={"majors": "MEEN,AERO,INEN"},
                      files=[("files", ("pasted-image", PNG_1x1, "image/png"))])
    assert res.status_code == 200
    prompt, images = backend.calls[0]
    assert len(images) == 1 and images[0][2] == "image/png"
    assert "image" in prompt.lower()


def test_eligibility_endpoint_counts_groups_for_live_counters():
    res = client.post("/api/eligibility", json={"courses": [
        {"code": "MATH 151", "grade": "A"}, {"code": "MATH 152", "grade": "IP"},
        {"code": "CHEM 107", "grade": "B"},  # without CHEM 117 the lab pair is incomplete
        {"code": "ENGR 102", "grade": "D"},  # below C does not count
    ]}).json()
    assert res["math"] == {"done": 1, "pending": 1, "needed": 2, "met": False}
    assert res["science"]["done"] == 0
    assert res["engineering"]["done"] == 0
