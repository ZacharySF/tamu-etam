from dataclasses import asdict
from importlib.resources import files
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .catalog import courses_payload
from .judge import (FAIRNESS, RUBRIC, RUBRIC_SOURCES, Judgment, JudgeBackendError, JudgeError, extract_text,
                    image_mime, judge_documents, select_backend)
from .model import Applicant, Prediction, levers, load_data, predict
from .rules import CREDIT_HOURS, MIN_GPA, Course, check_eligibility, planned_term_gpa, project_gpa

MAX_FILES = 4
MAX_FILE_BYTES = 8 * 1024 * 1024

app = FastAPI(title="ETAM Placement Predictor")


class CourseIn(BaseModel):
    code: str = Field(max_length=12)
    grade: Literal["A", "B", "C", "D", "F", "S", "U", "I", "Q", "W", "IP"]
    at_tamu: bool = True
    hours: float | None = Field(default=None, ge=0.5, le=6)


class JudgmentIn(BaseModel):
    overall: int = Field(ge=0, le=100)
    major_fit: dict[str, int] = {}


class PredictIn(BaseModel):
    cycle: str | None = None
    cum_gpa: float = Field(ge=0, le=4)
    term_gpa: float = Field(ge=0, le=4)
    semester: int = Field(ge=2, le=4)
    start_math: Literal["151+", "150", "other"]
    national_merit: bool = False
    full_time: bool = True
    honor_violation: bool = False
    incomplete: bool = False
    campus: Literal["College Station", "Galveston", "McAllen"] = "College Station"
    courses: list[CourseIn] = Field(max_length=40)
    choices: list[str]
    judgment: JudgmentIn | None = None
    cohort_growth: float | None = None
    courses_unknown: bool = False


def _serialize(pred: Prediction) -> dict:
    out = asdict(pred)
    out["eligibility"]["groups"] = {
        name: {"done": g.done, "pending": g.pending, "needed": g.needed, "met": g.met}
        for name, g in pred.eligibility.groups.items()
    }
    return out


@app.get("/api/meta")
def meta() -> dict:
    data = load_data()
    return {
        "majors": data["majors"],
        "cycles": {k: {"label": v["label"], "classes": v["classes"], "cohort_growth": v["cohort_growth"],
                       "cohort_growth_basis": v["cohort_growth_basis"], "rules_url": v["rules_url"]}
                   for k, v in data["cycles"].items()},
        "cohort_growth_limits": data["cohort_growth_limits"],
        "pool_history": data["pool_history"],
        "default_cycle": data["default_cycle"],
        "sources": data["sources"],
        "retrieved": data["retrieved"],
        "judge_available": select_backend() is not None,
        "credit_hours": CREDIT_HOURS,
        "rubric": RUBRIC,
        "rubric_sources": RUBRIC_SOURCES,
        "fairness": FAIRNESS,
    }


@app.get("/api/courses")
def courses() -> Response:
    return Response(courses_payload(), media_type="application/json",
                    headers={"Cache-Control": "public, max-age=86400"})


def _applicant(body: PredictIn) -> tuple[Applicant, str]:
    data = load_data()
    cycle = body.cycle or data["default_cycle"]
    if cycle not in data["cycles"]:
        raise HTTPException(422, f"Unknown cycle {cycle!r}")
    courses = [Course(c.code, c.grade, c.at_tamu, c.hours) for c in body.courses]
    judgment = Judgment(body.judgment.overall, body.judgment.major_fit) if body.judgment else None
    return Applicant(
        cum_gpa=body.cum_gpa, term_gpa=body.term_gpa, courses=courses, choices=body.choices,
        semester=body.semester, start_math=body.start_math, national_merit=body.national_merit,
        full_time=body.full_time, honor_violation=body.honor_violation, incomplete=body.incomplete,
        campus=body.campus, judgment=judgment, courses_unknown=body.courses_unknown,
    ), cycle


@app.post("/api/predict")
def predict_endpoint(body: PredictIn) -> dict:
    try:
        applicant, cycle = _applicant(body)
        return _serialize(predict(applicant, cycle, body.cohort_growth))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/levers")
def levers_endpoint(body: PredictIn) -> dict:
    """What-if changes (GPA, application, an extra choice) and their effect on the odds."""
    try:
        applicant, cycle = _applicant(body)
        base, found = levers(applicant, cycle, body.cohort_growth)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"baseline": asdict(base), "levers": [asdict(lv) for lv in found]}


class PlannedIn(BaseModel):
    code: str = Field(max_length=12)
    expected: Literal["A", "B", "C", "D", "F"]
    hours: float | None = Field(default=None, ge=0.5, le=6)


class ProjectIn(BaseModel):
    current_gpa: float | None = Field(default=None, ge=0, le=4)
    current_hours: float = Field(default=0, ge=0, le=200)
    planned: list[PlannedIn] = Field(default=[], max_length=12)
    term_gpa: float | None = Field(default=None, ge=0, le=4)
    term_hours: float | None = Field(default=None, gt=0, le=25)


@app.post("/api/project-gpa")
def project_gpa_endpoint(body: ProjectIn) -> dict:
    """Expected grades for this semester's classes, or a guessed term GPA, -> end-of-semester GPA."""
    try:
        if body.planned:
            term_gpa, term_hours = planned_term_gpa([(p.code, p.expected, p.hours) for p in body.planned])
        else:
            term_gpa, term_hours = body.term_gpa, body.term_hours
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if term_gpa is None or not term_hours:
        raise HTTPException(422, "Give expected grades for this semester's classes, or a term GPA and hours.")
    try:
        cum_gpa = project_gpa(body.current_gpa, body.current_hours, term_gpa, term_hours)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"term_gpa": term_gpa, "term_hours": term_hours, "cum_gpa": cum_gpa}


class CoursesIn(BaseModel):
    courses: list[CourseIn] = Field(max_length=40)


@app.post("/api/eligibility")
def eligibility_endpoint(body: CoursesIn) -> dict:
    """Per-group course counts for the Classes slide's live counters (GPA rules ignored)."""
    try:
        courses = [Course(c.code, c.grade, c.at_tamu, c.hours) for c in body.courses]
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    groups = check_eligibility(courses, MIN_GPA, MIN_GPA).groups
    return {name: {"done": len(g.done), "pending": len(g.pending), "needed": g.needed, "met": g.met}
            for name, g in groups.items()}


MAX_TYPED_CHARS = 20_000


@app.post("/api/judge")
def judge_endpoint(files_in: list[UploadFile] = File(default=[], alias="files"), majors: str = Form(),
                   text: str = Form(default="", max_length=MAX_TYPED_CHARS)) -> dict:
    known = load_data()["majors"]
    codes = [m.strip() for m in majors.split(",") if m.strip()]
    if not codes or any(c not in known for c in codes):
        raise HTTPException(422, "majors must be a comma-separated list of known major codes")
    if len(files_in) > MAX_FILES:
        raise HTTPException(422, f"Upload at most {MAX_FILES} files")
    if not files_in and not text.strip():
        raise HTTPException(422, "Upload a resume/portfolio or type your achievements")
    uploads = []
    for f in files_in:
        content = f.file.read(MAX_FILE_BYTES + 1)
        if len(content) > MAX_FILE_BYTES:
            raise HTTPException(413, f"{f.filename} is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
        uploads.append((f.filename or "upload", content))

    backend = select_backend()
    if backend is None:
        raise HTTPException(503, "No AI judge configured: set ANTHROPIC_API_KEY, or install omp or log in to the claude CLI.")
    try:
        documents: list[tuple[str, str]] = []
        images: list[tuple[str, bytes, str]] = []
        for name, content in uploads:
            if mime := image_mime(name, content):
                images.append((name, content, mime))
            else:
                documents.append((name, extract_text(name, content)))
        if text.strip():
            documents.append(("typed-by-student.txt", text.strip()))
        judgment, redactions = judge_documents(
            documents, {c: f"{known[c]['name']} ({known[c]['campus']})" for c in codes}, backend, images)
    except JudgeBackendError as exc:
        raise HTTPException(502, str(exc)) from exc
    except JudgeError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"judgment": asdict(judgment), "backend": backend.name,
            "characters_read": {name: len(body) for name, body in documents},
            "images_read": [name for name, _, _ in images], "redactions": redactions}


app.mount("/", StaticFiles(directory=str(files("etam_predictor").joinpath("static")), html=True), name="static")
