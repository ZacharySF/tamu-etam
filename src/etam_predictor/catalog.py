"""Texas A&M undergraduate course catalog: code, title, and credit-hour range for every course."""

import json
from functools import cache
from importlib.resources import files
from typing import Any


@cache
def load_courses() -> dict[str, Any]:
    """{"retrieved", "source", "courses": [[code, title, hours_min, hours_max], ...]} sorted by code."""
    return json.loads(files("etam_predictor").joinpath("data/courses.json").read_text(encoding="utf-8"))


@cache
def courses_payload() -> bytes:
    """Compact JSON encoding of load_courses(), built once for the /api/courses response."""
    return json.dumps(load_courses(), ensure_ascii=False, separators=(",", ":")).encode()
