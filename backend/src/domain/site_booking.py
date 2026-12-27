"""Pure time rules for booking from the site (GH #761).

Every value is a naive "floating" studio wall-clock time — the
``activities.start`` canon (no tzinfo, minutes resolution). The module
never touches the database. The public options endpoint, the booking
scenario and their tests share these functions, so the site list, the
server check and the tests cannot drift apart. Values live in
``src.core.config`` (``SITE_BOOKING_*``).
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta

#: The site/server grid step, minutes. Part of the wire contract between the
#: site form and the server — not a studio setting.
SITE_BOOKING_SLOT_MINUTES = 30

#: Fixed price of the first guest in an individual website booking (#878).
SITE_INDIVIDUAL_BOOKING_PRICE = 8_200


def slot_times(
    work_start: time, work_end: time, duration_minutes: int, slot_minutes: int
) -> list[time]:
    """Start options of one day (GH #761 §1): from ``work_start`` with the
    ``slot_minutes`` step while the whole event fits before ``work_end``."""
    if duration_minutes <= 0 or slot_minutes <= 0:
        return []
    options: list[time] = []
    cursor = datetime.combine(date.min, work_start)
    limit = datetime.combine(date.min, work_end)
    while cursor + timedelta(minutes=duration_minutes) <= limit:
        options.append(cursor.time())
        cursor += timedelta(minutes=slot_minutes)
    return options


def is_on_grid(start: datetime, slot_minutes: int) -> bool:
    """Zero seconds and minutes divisible by the step (GH #761 §1)."""
    return (
        start.second == 0
        and start.microsecond == 0
        and start.minute % slot_minutes == 0
    )


def fits_working_hours(
    start: datetime, duration_minutes: int, work_start: time, work_end: time
) -> bool:
    """Starts not before ``work_start``, ends not after ``work_end`` of the
    same day (GH #761 §1)."""
    if start.time() < work_start:
        return False
    end = start + timedelta(minutes=duration_minutes)
    return end.date() == start.date() and end.time() <= work_end


def meets_lead_time(start: datetime, now: datetime, lead_minutes: int) -> bool:
    """``start`` is at least ``lead_minutes`` after ``now``; the boundary
    counts (GH #761 §1)."""
    return start >= now + timedelta(minutes=lead_minutes)


def lead_window_phrase(minutes: int) -> str:
    """Russian number phrase of the group-booking lead window (GH #765).

    Returns the bare «N часа/часов» or «N минуты/минут» — the caller
    composes the sentence frame («До начала занятия осталось менее
    {phrase}»). Whole hours (``minutes % 60 == 0``) are spoken in hours,
    everything else in minutes; teens (…11) take the plural form.

    Assumption: только генитивная форма „менее N“ — nominative forms
    («2 часа», «90 минут») are out of scope, as are non-integer leads.
    """
    assert isinstance(minutes, int) and not isinstance(minutes, bool), (
        "lead minutes must be an integer, not bool/float"
    )
    if minutes % 60 == 0:
        number, singular, plural = minutes // 60, "часа", "часов"
    else:
        number, singular, plural = minutes, "минуты", "минут"
    genitive_singular = number % 10 == 1 and number % 100 != 11
    return f"{number} {singular if genitive_singular else plural}"


def overlaps(
    start_a: datetime, duration_a: int, start_b: datetime, duration_b: int
) -> bool:
    """Strict interval overlap (GH #761 §1) — touching ends are not one."""
    return (
        start_a < start_b + timedelta(minutes=duration_b)
        and start_b < start_a + timedelta(minutes=duration_a)
    )
