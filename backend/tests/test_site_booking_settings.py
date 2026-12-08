"""GH #761 — the site booking settings: defaults and startup validation."""

from datetime import time

import pytest
from pydantic import ValidationError

from src.core.config import Settings

pytestmark = pytest.mark.pure_unit


def _settings(**overrides) -> Settings:
    return Settings(_env_file=None, **overrides)


class TestSiteBookingSettings:
    def test_defaults(self) -> None:
        s = _settings()
        assert time(10, 30) == s.SITE_BOOKING_WORK_START
        assert time(21, 0) == s.SITE_BOOKING_WORK_END
        assert s.SITE_BOOKING_LEAD_MINUTES == 120

    def test_env_hhmm_is_parsed_into_a_time_value(self) -> None:
        s = _settings(SITE_BOOKING_WORK_END="20:30")
        assert time(20, 30) == s.SITE_BOOKING_WORK_END

    def test_empty_window_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="SITE_BOOKING_WORK_START"):
            _settings(SITE_BOOKING_WORK_START="21:00")

    def test_negative_lead_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="SITE_BOOKING_LEAD_MINUTES"):
            _settings(SITE_BOOKING_LEAD_MINUTES=-1)

    def test_start_off_the_grid_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="slot step"):
            _settings(SITE_BOOKING_WORK_START="10:15")

    def test_malformed_time_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _settings(SITE_BOOKING_WORK_END="evening")
