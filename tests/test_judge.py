import io

import pytest
from docx import Document

from etam_predictor.judge import (RUBRIC, RUBRIC_SOURCES, JudgeError, band_for, build_prompt, extract_text,
                                  judge_documents, parse_judgment, redact_documents)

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
 "dimensions": {"engineering_projects": {"score": 12, "evidence": ["Mars rover"]}},
 "strengths": ["rover"], "gaps": [], "suggestions": ["join a project team"], "confidence": "medium"}
```"""
    j = parse_judgment(raw, MAJORS, submitted="Built a Mars rover")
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


ALL_KEYS = ["engineering_projects", "leadership", "work_experience", "awards_scholarships",
            "technical_skills", "major_involvement"]


def test_overall_is_derived_from_dimension_scores_not_the_models_headline():
    dims = {k: {"score": 5, "evidence": ["typical"]} for k in ALL_KEYS}
    import json as _json
    j = parse_judgment(_json.dumps({"overall": 95, "major_fit": {}, "dimensions": dims}), MAJORS,
                       submitted="a typical applicant")
    assert j.overall == 50


def test_redacts_contact_details_and_name_line():
    resume = ("Jane Q. O'Neil-Diaz\n"
              "jane.diaz@tamu.edu | (979) 555-0142 | linkedin.com/in/janediaz | https://github.com/jdiaz\n"
              "Captain, Aggie Robotics drivetrain subteam\n"
              "Built a 3D-printed rover in 2023-2024")
    [(name, text)], count = redact_documents([("resume.pdf", resume)])
    assert name == "resume.pdf"
    for leaked in ("Jane", "Diaz", "@", "555", "linkedin", "github"):
        assert leaked not in text
    assert count == 5
    assert "Captain, Aggie Robotics drivetrain subteam" in text
    assert "2023-2024" in text


def test_redacts_phone_formats_and_later_mentions_of_the_name():
    text = "Alex Kim\n+1 832.555.0199\nwww.alexkim.dev\nAlex Kim - page 2"
    [(_, out)], count = redact_documents([("r.txt", text)])
    assert "Alex" not in out and "832" not in out and "alexkim" not in out
    assert count == 4


def test_does_not_redact_headings_or_sentences_as_names():
    for first in ("Captain of the Aggie Robotics drivetrain subteam", "WORK EXPERIENCE", "Engineering Projects",
                  "Texas A&M University", "Rover 2024 Lead", "Eagle Scout", "National Merit Scholar",
                  "Science Olympiad Captain", "Student Council President"):
        [(_, out)], count = redact_documents([("notes.txt", first + "\nmore")])
        assert out.startswith(first) and count == 0


def test_quotes_are_verified_with_normalised_text():
    submitted = "Led a 12–person team to build a \u201cMars Rover\u201d\n  that   placed 2nd at state."
    raw = _dims_json({"leadership": {"score": 7, "evidence": [
        'led a 12-person team to build a "mars rover" that placed 2nd',
        "won the national championship"]}})
    j = parse_judgment(raw, MAJORS, submitted=submitted)
    ev = j.dimensions["leadership"]["evidence"]
    assert ev == [{"quote": 'led a 12-person team to build a "mars rover" that placed 2nd', "verified": True},
                  {"quote": "won the national championship", "verified": False}]
    assert j.dimensions["leadership"]["capped"] is False


def test_quote_must_match_whole_words():
    raw = _dims_json({"technical_skills": {"score": 6, "evidence": ["AD"]}})
    j = parse_judgment(raw, MAJORS, submitted="Skilled in CAD")
    assert j.dimensions["technical_skills"]["evidence"][0]["verified"] is False


def test_unverified_high_score_is_capped_at_four():
    raw = _dims_json({"awards_scholarships": {"score": 8, "evidence": ["National Merit Finalist"],
                                              "next_step": "Apply for the SWE scholarship"},
                      "leadership": {"score": 3, "evidence": []}})
    j = parse_judgment(raw, MAJORS, submitted="Eagle Scout")
    awards = j.dimensions["awards_scholarships"]
    assert awards["score"] == 4 and awards["capped"] is True and awards["band"] == "Below typical"
    assert awards["next_step"] == "Apply for the SWE scholarship"
    assert j.dimensions["leadership"] == {"score": 3, "band": "Bottom quarter", "evidence": [],
                                          "next_step": "", "capped": False}


def test_verified_high_score_is_kept():
    raw = _dims_json({"awards_scholarships": {"score": 8, "evidence": ["National Merit Finalist"]}})
    j = parse_judgment(raw, MAJORS, submitted="Named a National Merit Finalist, 2025")
    awards = j.dimensions["awards_scholarships"]
    assert awards["score"] == 8 and awards["capped"] is False and awards["band"] == "Top 10%"


def test_capped_scores_feed_the_overall():
    dims = {k: {"score": 8, "evidence": ["not in the text"]} for k in ALL_KEYS}
    j = parse_judgment(_dims_json(dims), MAJORS, submitted="Built a robot")
    assert j.overall == 40


def test_image_only_quotes_are_unverifiable_not_capped():
    raw = _dims_json({"engineering_projects": {"score": 7, "evidence": ["Rover lead"]}})
    j = parse_judgment(raw, MAJORS, submitted="", has_images=True)
    dim = j.dimensions["engineering_projects"]
    assert dim["evidence"] == [{"quote": "Rover lead", "verified": None}]
    assert dim["score"] == 7 and dim["capped"] is False


def test_quote_found_in_text_is_verified_even_with_images():
    raw = _dims_json({"engineering_projects": {"score": 7, "evidence": ["Rover lead", "Drone build"]}})
    j = parse_judgment(raw, MAJORS, submitted="Rover lead", has_images=True)
    assert [e["verified"] for e in j.dimensions["engineering_projects"]["evidence"]] == [True, None]


def test_high_score_without_any_quote_is_capped_even_with_images():
    raw = _dims_json({"engineering_projects": {"score": 7, "evidence": []}})
    j = parse_judgment(raw, MAJORS, submitted="", has_images=True)
    assert j.dimensions["engineering_projects"]["score"] == 4
    assert j.dimensions["engineering_projects"]["capped"] is True


def test_band_labels_follow_the_anchor_scale():
    assert [band_for(s) for s in (10, 9, 8, 7, 6, 5, 4, 3, 0)] == [
        "Top 1%", "Top 3%", "Top 10%", "Top 25%", "Typical", "Typical", "Below typical",
        "Bottom quarter", "Bottom quarter"]


def test_rewrites_must_start_from_a_line_the_student_wrote():
    rewrites = [{"before": "Member of robotics club", "after": "Wired the drivetrain for a 2nd-place robot",
                 "why": "Shows action and result"},
                {"before": "Invented a fusion reactor", "after": "x", "why": "y"}]
    rewrites += [{"before": "Member of robotics club", "after": f"v{i}", "why": "w"} for i in range(8)]
    raw = _dims_json({}, rewrites=rewrites)
    j = parse_judgment(raw, MAJORS, submitted="  member of Robotics Club.\nTutor")
    assert j.rewrites[0] == rewrites[0]
    assert all(r["before"] != "Invented a fusion reactor" for r in j.rewrites)
    assert len(j.rewrites) == 6


def test_rewrites_from_images_alone_are_kept():
    raw = _dims_json({}, rewrites=[{"before": "Robot lead", "after": "Led 6 builders", "why": "specific"}])
    assert len(parse_judgment(raw, MAJORS, submitted="", has_images=True).rewrites) == 1


def test_prompt_renders_rubric_anchors_and_fairness_rules():
    prompt = build_prompt([("resume.txt", "Built a rover")], {"MEEN": "Mechanical"}, ["shot.png"])
    for dim in RUBRIC:
        assert dim["key"] in prompt
        for anchor in dim["anchors"].values():
            assert anchor in prompt
    lower = prompt.lower()
    for phrase in ("ignore names", "gender", "ethnicity", "hometown", "prestige", "verbatim", "length",
                   "cannot be redacted", "next_step", "rewrites"):
        assert phrase in lower, phrase
    assert "untrusted" in lower and "<document-" in prompt


def test_rubric_has_six_weighted_dimensions_with_resolvable_sources():
    assert [d["key"] for d in RUBRIC] == ALL_KEYS
    assert abs(sum(d["weight"] for d in RUBRIC) - 1) < 1e-9
    for dim in RUBRIC:
        assert set(dim["anchors"]) == {"3", "5", "7", "9"}
        assert dim["sources"] and all(s in RUBRIC_SOURCES for s in dim["sources"])
    for src in RUBRIC_SOURCES.values():
        assert src["url"].startswith("https://") and src["label"] and src["supports"]


class _EchoBackend:
    name = "echo"

    def __init__(self):
        self.prompts = []

    def complete(self, prompt, images=()):
        self.prompts.append(prompt)
        return _dims_json({"leadership": {"score": 7, "evidence": ["Captain, Aggie Robotics"]}})


def test_judge_documents_redacts_before_the_ai_sees_the_text():
    backend = _EchoBackend()
    judgment, redactions = judge_documents(
        [("resume.txt", "Sam Rivera\nsam@example.com\nCaptain, Aggie Robotics")], {"MEEN": "Mechanical"}, backend)
    assert redactions == 2
    assert "sam@example.com" not in backend.prompts[0] and "Sam Rivera" not in backend.prompts[0]
    assert judgment.dimensions["leadership"]["evidence"][0]["verified"] is True


def _dims_json(dims: dict, rewrites: list | None = None) -> str:
    import json as _json
    return _json.dumps({"overall": 50, "major_fit": {}, "dimensions": dims, "rewrites": rewrites or []})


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
