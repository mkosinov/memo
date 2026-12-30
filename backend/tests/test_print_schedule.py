"""Contract checks for the printable studio interval and booking link."""

import pytest
from pydantic import ValidationError

from src.core.config import settings
from src.services.print_schedule import PrintScheduleParams, studio_booking_link

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    "overrides",
    [
        {"start": "2026-12-29"},
        {"start": "2026-02-29"},
        {"start": "1798416000"},
        {"start": "9999-12-31", "mode": "period", "days": "1"},
        {"mode": "period", "days": "0"},
        {"mode": "period", "days": "31.0"},
        {"mode": "period", "days": "32"},
        {"mode": "period"},
        {"mode": "unknown"},
        {"format": "png"},
    ],
)
def test_invalid_print_intervals(overrides):
    params = {"location_id": "studio", "mode": "week", "start": "2026-12-28", "format": "pdf"}
    with pytest.raises(ValidationError):
        PrintScheduleParams.model_validate(params | overrides)


def test_period_across_year_end():
    params = PrintScheduleParams.model_validate(
        {
            "location_id": "studio",
            "mode": "period",
            "start": "2026-12-30",
            "days": "10",
            "format": "jpg",
        }
    )
    assert params.duration == 10


@pytest.mark.parametrize(
    "origin",
    [
        "",
        "http://example.test",
        "https://u@example.test",
        "https://example.test/",
        "https://example.test?",
        "https://example.test/#",
        "https://example.test:bad",
    ],
)
def test_booking_link_requires_https_origin(monkeypatch, origin):
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", origin)
    with pytest.raises(ValueError):
        studio_booking_link("grand")


def test_booking_link_for_selected_studio(monkeypatch):
    monkeypatch.setattr(settings, "PUBLIC_WEB_BASE_URL", "https://example.test")
    assert studio_booking_link("grand") == "https://example.test/?locations=grand"
    assert studio_booking_link("alpine") == "https://example.test/?locations=alpine"
