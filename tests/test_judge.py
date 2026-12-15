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


PNG_1x1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


def test_images_are_recognised_by_content_not_just_extension():
    from etam_predictor.judge import image_mime
    assert image_mime("resume.png", PNG_1x1) == "image/png"
    assert image_mime("screenshot", PNG_1x1) == "image/png"  # pasted images may have no extension
    assert image_mime("resume.png", b"not an image") is None
    assert image_mime("notes.txt", b"hello") is None


def test_omp_backend_attaches_images_as_files(tmp_path):
    # A stand-in omp binary that reports which @attachments it received and whether they exist.
    import json as _json
    import stat
    from etam_predictor.judge import OmpCliBackend
    fake = tmp_path / "omp"
    fake.write_text(
        "#!/usr/bin/env python3\n"
        "import sys, os, json\n"
        "atts = [a[1:] for a in sys.argv[1:] if a.startswith('@')]\n"
        "sys.stdin.read()\n"
        "print(json.dumps({'overall': 50, 'atts': atts, 'exist': [os.path.exists(a) for a in atts],\n"
        "                  'no_tools': '--no-tools' in sys.argv}))\n")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    out = _json.loads(OmpCliBackend(str(fake), None).complete("prompt", [("shot.png", PNG_1x1, "image/png")]))
    assert out["no_tools"] is True
    assert len(out["atts"]) == 1 and out["atts"][0].endswith(".png") and out["exist"] == [True]
