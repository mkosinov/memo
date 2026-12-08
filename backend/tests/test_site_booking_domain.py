"""GH #761 — pure time rules of the site individual booking (spec §1)."""

from datetime import datetime, time, timedelta

import pytest

from src.domain.site_booking import (
    SITE_BOOKING_SLOT_MINUTES,
    fits_working_hours,
    is_on_grid,
    meets_lead_time,
    overlaps,
    slot_times,
)

pytestmark = pytest.mark.pure_unit

WORK_START = time(10, 30)
WORK_END = time(21, 0)


def _dt(hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(2026, 12, 11, hour, minute, second)


class TestSlotTimes:
    def test_last_start_follows_the_duration(self) -> None:
        # (duration, last start, number of options) in the 10:30–21:00 day.
        for duration, last, count in ((60, "20:00", 20), (90, "19:30", 19), (180, "18:00", 16)):
            options = slot_times(WORK_START, WORK_END, duration, SITE_BOOKING_SLOT_MINUTES)
            assert options[0] == WORK_START, duration
            assert options[-1] == time.fromisoformat(last), duration
            assert len(options) == count, duration

    def test_service_longer_than_the_working_day_gives_nothing(self) -> None:
        # 10:30 → 21:00 is 630 minutes.
        assert slot_times(WORK_START, WORK_END, 630, SITE_BOOKING_SLOT_MINUTES) == [WORK_START]
        assert slot_times(WORK_START, WORK_END, 660, SITE_BOOKING_SLOT_MINUTES) == []

    def test_step_covers_the_whole_grid(self) -> None:
        options = slot_times(WORK_START, WORK_END, 60, SITE_BOOKING_SLOT_MINUTES)
        assert options[1:3] == [time(11, 0), time(11, 30)]


class TestGrid:
    def test_on_grid(self) -> None:
        assert is_on_grid(_dt(10, 30), SITE_BOOKING_SLOT_MINUTES)
        assert is_on_grid(_dt(12, 0), SITE_BOOKING_SLOT_MINUTES)

    def test_off_grid(self) -> None:
        assert not is_on_grid(_dt(12, 10), SITE_BOOKING_SLOT_MINUTES)
        assert not is_on_grid(_dt(12, 0, 30), SITE_BOOKING_SLOT_MINUTES)


class TestWorkingHours:
    def test_before_the_opening_time_is_rejected(self) -> None:
        assert not fits_working_hours(_dt(10, 0), 60, WORK_START, WORK_END)

    def test_ending_after_the_closing_time_is_rejected(self) -> None:
        assert not fits_working_hours(_dt(20, 30), 90, WORK_START, WORK_END)

    def test_touching_both_bounds_is_accepted(self) -> None:
        assert fits_working_hours(_dt(10, 30), 60, WORK_START, WORK_END)
        assert fits_working_hours(_dt(20, 0), 60, WORK_START, WORK_END)

    def test_crossing_midnight_is_rejected(self) -> None:
        # 23:00 + 120 min ends at 01:00 — the clock time alone would pass.
        assert not fits_working_hours(_dt(23, 0), 120, time(10, 0), time(23, 30))


class TestLeadTime:
    def test_exactly_the_lead_is_enough(self) -> None:
        now = _dt(12, 0)
        assert meets_lead_time(now + timedelta(minutes=120), now, 120)

    def test_one_minute_less_is_not(self) -> None:
        now = _dt(12, 0)
        assert not meets_lead_time(now + timedelta(minutes=119), now, 120)


class TestOverlaps:
    def test_disjoint_and_touching_do_not_overlap(self) -> None:
        assert not overlaps(_dt(10, 0), 60, _dt(12, 0), 60)
        assert not overlaps(_dt(10, 0), 120, _dt(12, 0), 60)
        assert not overlaps(_dt(12, 0), 60, _dt(10, 0), 120)

    def test_partial_and_nested_do_overlap(self) -> None:
        assert overlaps(_dt(10, 0), 120, _dt(11, 0), 120)
        assert overlaps(_dt(10, 0), 300, _dt(11, 0), 60)
