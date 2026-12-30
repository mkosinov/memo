"""Contract coverage for the admin-only print endpoint."""

from datetime import datetime
from io import BytesIO
from pathlib import Path

import pypdfium2  # type: ignore[import-untyped]
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from reportlab.pdfbase import pdfmetrics  # type: ignore[import-untyped]
from reportlab.pdfbase.ttfonts import TTFont  # type: ignore[import-untyped]

from src.core.config import settings
from src.services import print_schedule_render

pytestmark = pytest.mark.api
PATH = "/api/v1/locations/print-schedule"


def _params(studio, **overrides):
    return {
        "location_id": studio["id"],
        "mode": "week",
        "start": "2026-12-28",
        "format": "pdf",
        **overrides,
    }


def test_download_both_formats(api_client, create_location, create_activity, monkeypatch):
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", "https://example.test")
    # CI verifies layout and Cyrillic with redistributable fixtures. The deployment
    # paths are covered separately and production accepts the original faces only.
    fonts = Path(__file__).with_name("fixtures") / "print_fonts"
    pdfmetrics.registerFont(TTFont("ScheduleRegular", str(fonts / "LiberationSans-Regular.ttf")))
    pdfmetrics.registerFont(TTFont("ScheduleItalic", str(fonts / "LiberationSans-Italic.ttf")))
    monkeypatch.setattr(print_schedule_render, "_load_fonts", lambda: None)
    studio = create_location(title="Поляна 1389")
    create_activity(location_id=studio["id"], start=datetime(2026, 12, 28, 0), capacity=1)
    create_activity(location_id=studio["id"], start=datetime(2027, 1, 3, 23, 59))
    create_activity(location_id=studio["id"], start=datetime(2027, 1, 4, 0))
    create_activity(location_id=studio["id"], start=datetime(2026, 12, 30, 12), is_private=True)
    response = api_client.get(PATH, params=_params(studio))
    assert response.status_code == 200, response.text
    assert response.headers["content-disposition"] == (
        'attachment; filename="schedule-test-studio-1-2026-12-28.pdf"'
    )
    with pypdfium2.PdfDocument(response.content) as pdf:
        assert len(pdf) == 1
        assert pdf[0].get_size() == pytest.approx((595.28, 841.89), abs=0.01)
        text = pdf[0].get_textpage().get_text_range()
    assert "Поляна 1389" in text
    assert "00:00" in text and "23:59" in text and "12:00" not in text
    assert text.count("00:00") == 1
    assert "28 дек." not in text

    response = api_client.get(
        PATH,
        params=_params(studio, mode="period", days=10, format="jpg"),
    )
    assert response.status_code == 200, response.text
    with Image.open(BytesIO(response.content)) as jpg:
        assert jpg.size == (2480, 3508)
        assert jpg.info["dpi"] == (300, 300)


def test_requires_admin(app, create_location, login_as):
    from src.auth.passwords import hash_password
    from tests.conftest import insert_user

    studio = create_location()
    with TestClient(app) as guest:
        assert guest.get(PATH, params=_params(studio)).status_code == 401
    user = insert_user("+79991115522", hash_password("schedule-test"), role="master")
    with login_as(user["phone"], "schedule-test") as master:
        assert master.get(PATH, params=_params(studio)).status_code == 403


def test_unavailable_studio_origin_and_wrong_date(api_client, create_location, monkeypatch):
    studio = create_location()
    hidden = create_location(is_public=False)
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", "")
    assert api_client.get(PATH, params=_params(hidden)).status_code == 404
    assert api_client.get(PATH, params=_params(studio, start="2026-12-29")).status_code == 422
    response = api_client.get(PATH, params=_params(studio))
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "PRINT_SCHEDULE_UNAVAILABLE"



def test_reports_unprovisioned_design_fonts(api_client, create_location, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "FILES_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", "https://example.test")
    result = api_client.get(PATH, params=_params(create_location()))
    assert result.status_code == 503
    assert result.json()["detail"]["code"] == "PRINT_SCHEDULE_UNAVAILABLE"
