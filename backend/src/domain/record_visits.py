"""Cascade operations for the Record aggregate.

These are stateless DB operations that recompute denormalized fields on
the parent Record (seats, status) after changes to child entities (Visits).
Lives in the domain layer (not service layer) because cascade is an
aggregate invariant — the Record is the aggregate root and must maintain
its own consistency. Both VisitService and RecordService call these
functions; neither knows about the other.
"""

from fastapi import HTTPException
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.domain.visit_status import (
    ACTIVE_RECORD_STATUSES,
    VisitItem,
    VisitStatus,
    compute_record_status,
)
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.models.activity import Activity
from src.models.location import Location
from src.models.record import Record
from src.models.visit import Visit
from src.util.utc import utc_now


async def recompute_record_seats(
    db_session: AsyncSession, record_id: str,
) -> Record | None:
    """Recompute record.seats = len(visits).

    Single source of truth since #257: anonymous guests are visits with
    ``visitor_id = NULL``, so every seat is a visit row.
    Used by VisitService.create/delete (which change len(visits))
    and by RecordService.patch (when visits array is replaced).
    Replaces inlined logic at lines 127, 208, 268, 272 of services/record.py.
    """
    record = await db_session.get(Record, record_id)
    if not record:
        return None
    result = await db_session.execute(
        select(func.count()).select_from(Visit).where(
            Visit.record_id == record_id,
        )
    )
    visit_count = result.scalar() or 0
    record.seats = visit_count
    record.updated_at = utc_now()
    await db_session.flush()
    return record


async def recompute_record_status(
    db_session: AsyncSession, record_id: str,
) -> Record | None:
    """Recompute record.status from active visits.

    Wraps the pure compute_record_status domain function with the DB
    query and update. Used by VisitService.* and RecordService.patch.
    Replaces inlined logic at lines 123, 225, 277, 283 of services/record.py.
    """
    record = await db_session.get(Record, record_id)
    if not record:
        return None
    result = await db_session.execute(
        select(Visit).where(
            Visit.record_id == record_id,
        )
    )
    active_visits = list(result.scalars().all())
    record.status = compute_record_status([
        # VisitStatus(...) = the same by-value coercion pydantic itself
        # applies to VisitItem.status (Visit.status is the raw string column).
        VisitItem(id=v.id, status=VisitStatus(v.status))
        for v in active_visits
    ]).value
    record.updated_at = utc_now()
    await db_session.flush()
    return record


def active_record_filter(activity_id: str) -> tuple[ColumnElement[bool], ColumnElement[bool]]:
    """WHERE conditions for records that occupy a seat in an activity's capacity.

    Active = status IN (waiting, visited). Records are hard-deleted, so any
    record that exists is by definition active.
    Shared by check_activity_capacity (booking guard) and
    ActivityService.sum_active_seats (view) so both agree.
    """
    return (
        Record.activity_id == activity_id,
        Record.status.in_(ACTIVE_RECORD_STATUSES),
    )


async def check_activity_capacity(
    db_session: AsyncSession, activity_id: str, seats: int = 1,
) -> None:
    """Check if the activity has enough capacity for the new seats.

    Raises HTTPException 409 with code: ACTIVITY_AT_CAPACITY if exceeded.
    Extracted from RecordService._check_capacity (line 294) for symmetry
    with the other cascade functions. Both services use this directly.
    """
    result = await db_session.execute(
        select(Activity, Location.kind).join(Location, Location.id == Activity.location_id)
        .where(Activity.id == activity_id)
    )
    row = result.one_or_none()
    if not row:
        return  # activity not found — let caller handle
    activity, location_kind = row

    if location_kind == "art_point":
        return

    occupied_result = await db_session.execute(
        select(func.coalesce(func.sum(Record.seats), 0)).where(
            *active_record_filter(activity_id)
        )
    )
    occupied = occupied_result.scalar() or 0

    if occupied + seats > activity.capacity:
        # GH #551 follow-up: the registry canon, not a raw f-string — the
        # web shows the structured server message verbatim, so the guard's
        # text is user-facing (ERROR_MESSAGES[ACTIVITY_AT_CAPACITY] =
        # «Недостаточно мест»); the 409 status and the code stay as-is.
        raise HTTPException(
            status_code=409,
            detail=ErrorDetail(
                code=ErrorCode.ACTIVITY_AT_CAPACITY,
                message=ERROR_MESSAGES[ErrorCode.ACTIVITY_AT_CAPACITY],
            ).model_dump(),
        )
