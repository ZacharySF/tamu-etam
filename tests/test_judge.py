import io

import pytest
from docx import Document

from etam_predictor.judge import JudgeError, extract_text, parse_judgment

MAJORS = ["MEEN", "AERO", "INEN"]


def minimal_pdf(text: str) -> bytes:
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>stream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = io.BytesIO(), []
    out.write(b"%PDF-1.4\n")
    for i, body in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + body + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (len(objs) + 1, xref))
    return out.getvalue()


def test_extracts_text_from_pdf_docx_and_txt():
    assert "Rover team lead" in extract_text("resume.pdf", minimal_pdf("Rover team lead"))
    doc = Document()
    doc.add_paragraph("SolidWorks CSWA certified")
    buf = io.BytesIO()
    doc.save(buf)
    assert "CSWA" in extract_text("resume.docx", buf.getvalue())
    assert "Arduino" in extract_text("notes.txt", "Built an Arduino drone".encode())


def test_rejects_unsupported_file_types():
    with pytest.raises(JudgeError):
        extract_text("portfolio.exe", b"MZ")


def test_parses_fenced_json_and_clamps_scores():
    raw = """Here you go:
```json
{"overall": 140, "major_fit": {"MEEN": 80, "AERO": -5, "INEN": 55},
 "dimensions": {"engineering_projects": {"score": 12, "evidence": "rover"}},
 "strengths": ["rover"], "gaps": [], "suggestions": ["join a project team"], "confidence": "medium"}
```"""
    j = parse_judgment(raw, MAJORS)
    assert j.overall == 100
    assert j.major_fit == {"MEEN": 80, "AERO": 0, "INEN": 55}
    assert j.dimensions["engineering_projects"]["score"] == 10


def test_missing_major_fit_falls_back_to_overall():
    j = parse_judgment('{"overall": 62, "major_fit": {"MEEN": 70}}', MAJORS)
    assert j.major_fit["AERO"] == 62 and j.major_fit["INEN"] == 62


def test_non_json_response_is_an_error():
    with pytest.raises(JudgeError):
        parse_judgment("I cannot evaluate this document.", MAJORS)
    with pytest.raises(JudgeError):
        parse_judgment('{"major_fit": {}}', MAJORS)


def test_auto_backend_prefers_api_key_then_omp_then_claude(monkeypatch):
    from etam_predictor import judge
    monkeypatch.delenv("ETAM_JUDGE_BACKEND", raising=False)
    monkeypatch.delenv("ETAM_JUDGE_MODEL", raising=False)
    monkeypatch.setattr(judge.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert judge.select_backend().name == "omp"
    monkeypatch.setattr(judge.shutil, "which", lambda name: "/bin/claude" if name == "claude" else None)
    assert judge.select_backend().name == "claude-cli"
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    assert judge.select_backend().name == "anthropic"
    monkeypatch.setenv("ETAM_JUDGE_BACKEND", "claude-cli")
    assert judge.select_backend().name == "claude-cli"


def test_overall_is_derived_from_dimension_scores_not_the_models_headline():
    dims = {k: {"score": 5, "evidence": "typical"} for k in
            ["engineering_projects", "leadership", "work_experience", "awards_scholarships",
             "technical_skills", "major_involvement"]}
    import json as _json
    j = parse_judgment(_json.dumps({"overall": 95, "major_fit": {}, "dimensions": dims}), MAJORS)
    assert j.overall == 50
