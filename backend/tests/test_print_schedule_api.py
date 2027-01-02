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
    assert "28 дек" in text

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
        assert master.get(f"{PATH}/labels").status_code == 403
        assert master.get(f"{PATH}/labels/defaults").status_code == 403
        assert master.put(f"{PATH}/labels", json={}).status_code == 403
        template = f"/api/v1/locations/{studio['id']}/print-template"
        assert master.put(template, json={}).status_code == 403
        assert master.post(f"{template}/preview", json={}).status_code == 403
        assert master.delete(template).status_code == 403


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


def test_custom_layout_uses_media_background_and_exports_when_overflowing(
    api_client, create_location, create_activity, create_service, monkeypatch, tmp_path,
):
    from uuid import uuid4

    from src.models.photo_library import ROOT_IDS

    monkeypatch.setattr(settings, "FILES_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "PHOTO_LIBRARY_UPLOADS_ENABLED", True)
    fonts = Path(__file__).with_name("fixtures") / "print_fonts"
    pdfmetrics.registerFont(TTFont("ScheduleRegular", str(fonts / "LiberationSans-Regular.ttf")))
    pdfmetrics.registerFont(TTFont("ScheduleItalic", str(fonts / "LiberationSans-Italic.ttf")))
    monkeypatch.setattr(print_schedule_render, "_load_fonts", lambda: None)

    image_data = BytesIO()
    with Image.new("RGB", (1414, 2000), "white") as image:
        # A horizontal logo marking 10% of the page width and 2% of its height.
        image.paste((225, 0, 0), (141, 200, 283, 240))
        image.save(image_data, "PNG")
    upload = api_client.post(
        "/api/v1/photo-library/upload",
        data={"purpose": "general", "folder_id": ROOT_IDS["general"], "operation_id": str(uuid4())},
        files={"file": ("layout.png", image_data.getvalue(), "image/png")},
    )
    assert upload.status_code == 201, upload.text
    studio = create_location()
    other = create_location()
    service = create_service(title="Акрил", min_age=0, max_age=None)
    for start in (datetime(2026, 12, 28, 12), datetime(2026, 12, 28, 14), datetime(2026, 12, 30, 12)):
        create_activity(location_id=studio["id"], service_id=service["id"], start=start)
    location_path = f"/api/v1/locations/{studio['id']}"
    path = f"{location_path}/print-template"
    image_id = upload.json()["id"]
    layout = {"font_size": 24, "line_height": 26, "time_x": 47, "title_x": 61}
    selection = {"image_id": image_id, "layout": layout}
    location_update = {field: studio[field] for field in ("title", "capacity", "short_title")}
    response = api_client.put(location_path, json=location_update | {"print_template": selection})
    assert response.status_code == 200, response.text
    assert response.json()["print_template_image_id"] == image_id
    assert api_client.get(f"/api/v1/locations/{other['id']}").json()["print_template_image_id"] is None

    invalid = selection | {"image_id": str(uuid4())}
    response = api_client.put(
        location_path, json=location_update | {"title": "Rejected", "print_template": invalid},
    )
    assert response.status_code == 404
    assert api_client.get(location_path).json()["title"] == studio["title"]
    response = api_client.put(location_path, json=location_update | {"address": "New address"})
    assert response.status_code == 200, response.text
    assert response.json()["print_template_image_id"] == image_id

    preview = api_client.post(f"{path}/preview", json=selection)
    assert preview.status_code == 200, preview.text

    pdf_response = api_client.get(PATH, params=_params(studio, include_date="true"))
    assert pdf_response.status_code == 200, pdf_response.text
    with pypdfium2.PdfDocument(pdf_response.content) as pdf:
        page = pdf[0]
        assert page.get_size() == pytest.approx((595.28, 841.89), abs=0.01)
        text = page.get_textpage()
        assert "28 дек" in text.get_text_range()
        weekday_box = text.get_charbox(text.search("ПН").get_next()[0])
        date_box = text.get_charbox(text.search("28 дек").get_next()[0])
        assert weekday_box[1] - date_box[1] == pytest.approx(26, abs=1)
        noon = text.search("12:00")
        first = text.get_charbox(noon.get_next()[0])[1]
        same_day = text.get_charbox(text.search("14:00").get_next()[0])[1]
        next_day = text.get_charbox(noon.get_next()[0])[1]
        assert first - same_day == pytest.approx(26, abs=0.1)
        assert same_day - next_day == pytest.approx(52, abs=0.1)
    jpg_response = api_client.get(PATH, params=_params(studio, format="jpg"))
    assert jpg_response.status_code == 200, jpg_response.text
    for response in [preview, jpg_response]:
        with Image.open(BytesIO(response.content)) as image:
            def green_at(x: float, y: float) -> int:
                return image.getpixel((round(image.width * x), round(image.height * y)))[1]

            assert green_at(0.15, 0.11) < 60
            assert green_at(0.22, 0.11) > 225
            assert green_at(0.15, 0.13) > 225

    selection["layout"] = layout | {"bottom": 40.1}
    assert api_client.put(path, json=selection).status_code == 204
    overflow = api_client.get(PATH, params=_params(studio))
    assert overflow.status_code == 200
    assert overflow.headers["X-Print-Schedule-Overflow"] == "true"

    (tmp_path / "photo-library" / "images" / image_id / "large.webp").unlink()
    unavailable = api_client.get(PATH, params=_params(studio))
    assert unavailable.status_code == 503
    assert api_client.get(location_path).json()["print_template_image_id"] == image_id
    cleared = api_client.put(location_path, json=location_update | {"print_template": None})
    assert cleared.status_code == 200
    assert cleared.json()["print_template_image_id"] is None


def test_print_age_labels_follow_service_ages_and_allow_an_override(
    api_client, create_location, create_service, create_activity, monkeypatch,
):
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", "https://example.test")
    fonts = Path(__file__).with_name("fixtures") / "print_fonts"
    pdfmetrics.registerFont(TTFont("ScheduleRegular", str(fonts / "LiberationSans-Regular.ttf")))
    pdfmetrics.registerFont(TTFont("ScheduleItalic", str(fonts / "LiberationSans-Italic.ttf")))
    monkeypatch.setattr(print_schedule_render, "_load_fonts", lambda: None)

    studio = create_location()
    oil = create_service(title="Картина маслом (от 12 лет)", min_age=12, max_age=None)
    watercolor = create_service(title="Картина акварелью", min_age=6, max_age=12)
    for hour, service in [(12, oil), (15, watercolor)]:
        create_activity(
            location_id=studio["id"], service_id=service["id"], start=datetime(2026, 12, 28, hour),
        )

    def schedule_text() -> str:
        response = api_client.get(PATH, params=_params(studio))
        assert response.status_code == 200, response.text
        with pypdfium2.PdfDocument(response.content) as pdf:
            return " ".join(pdf[0].get_textpage().get_text_range().split())

    content = schedule_text()
    assert "Картина маслом (взрослые и дети от 12 лет)" in content
    assert "Картина акварелью (дети от 6 до 12 лет)" in content

    path = f"/api/v1/services/{oil['id']}"
    updated = api_client.patch(path, json={"print_age_label": "  (от 12 лет с взрослым)  "})
    assert updated.status_code == 200, updated.text
    assert updated.json()["min_age"] == 12
    assert updated.json()["max_age"] is None
    content = schedule_text()
    assert "Картина маслом (от 12 лет с взрослым)" in content
    assert "взрослые и дети от 12 лет" not in content

    labels_path = f"{PATH}/labels"
    defaults = api_client.get(f"{labels_path}/defaults").json()
    assert defaults["months"] == ["янв", "фев", "март", "апр", "май", "июнь", "июль", "авг", "сен", "окт", "ноя", "дек"]
    changed = defaults | {"mixed": "вся семья", "from_age": "{audience} с {min} {unit}"}
    changed["months"] = [*defaults["months"][:-1], "декабрь"]
    assert api_client.put(labels_path, json=changed).status_code == 200
    assert api_client.get(labels_path).json() == changed
    invalid = changed | {"from_age": "{audience.__class__}"}
    assert api_client.put(labels_path, json=invalid).status_code == 422
    assert "28 декабрь" in schedule_text()

    cleared = api_client.patch(path, json={"print_age_label": " "})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["print_age_label"] is None
    assert "Картина маслом (вся семья с 12 лет)" in schedule_text()
