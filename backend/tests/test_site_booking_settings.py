"""GH #761 — the site booking settings: defaults and startup validation.

GH #765 adds the lead-0 semantics: 0 is a VALID configuration (an honest
off-switch for the booking lead window) that logs one startup warning;
only a NEGATIVE lead is rejected.
"""

import logging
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


class TestLeadZeroWarning:
    """GH #765 — a lead of 0 is an honest off-switch for the booking
    lead window: VALID configuration (only <0 is rejected), but the
    startup must say so — exactly ONE warning line at Settings
    construction; a positive lead stays silent."""

    def test_zero_lead_is_valid_and_logs_one_warning(self, caplog) -> None:
        with caplog.at_level(logging.WARNING, logger="memo.core.config"):
            s = _settings(SITE_BOOKING_LEAD_MINUTES=0)

        assert s.SITE_BOOKING_LEAD_MINUTES == 0
        warnings = [
            r
            for r in caplog.records
            if r.name == "memo.core.config" and r.levelno == logging.WARNING
        ]
        assert len(warnings) == 1, f"expected exactly one warning, got: {caplog.text!r}"
        message = warnings[0].getMessage()
        assert "SITE_BOOKING_LEAD_MINUTES" in message
        assert "disabled" in message

    def test_positive_lead_logs_no_warning(self, caplog) -> None:
        with caplog.at_level(logging.WARNING, logger="memo.core.config"):
            _settings(SITE_BOOKING_LEAD_MINUTES=45)

        mine = [r for r in caplog.records if r.name == "memo.core.config"]
        assert mine == [], f"positive lead must stay silent, got: {caplog.text!r}"
