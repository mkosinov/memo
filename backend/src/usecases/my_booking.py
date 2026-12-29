"""Client booking scenario — ``POST /api/v1/my/client/records`` (#499 §5,
Task 5; the route moved under the client branch by ADR-015/#584).

The session-based branch of the record-creation scenario (Corridor 2
neighbor of ``usecases/records.create_record``). Two deliberate deltas
from the public ``POST /api/v1/records`` flow (spec §5):

1. the client is FIXED by the session — the owner is the account's
   client card, resolved by the inverse link ``clients.user_id`` (#611;
   the principal carries the audience, not the card id), never a
   phone-flow lookup or a wire-supplied ``client_id``;
2. the visit prices are computed SERVER-side: all tariffs of the
   activity's service load in ONE query; a service WITH tariffs requires
   ``tariff_id`` on every visit (422 ``TARIFF_REQUIRED`` — a zero price
   of a paid service is unreachable), a foreign tariff is 422
   ``TARIFF_NOT_FOUND``; a service WITHOUT tariffs books at price 0
   («Стоимость уточняется», US-2).

Everything else is INHERITED by reusing the existing ``create_record``
scenario (same transactional record + visits write): the capacity check
(409), the derived seats/status, the anonymous-visit semantics, the
audit row, and the ``new_record`` domain event. The soft anti-spam
(20 records / 40 visits per account per 15 min — the auth counter
store) gates BEFORE any DB work and registers ONLY on success.

NOT ``@transactional`` itself: the reused scenario owns the single
transaction + event batch; this module only pre-checks (reads) and
post-registers (in-memory counters).

The module's second scenario is the individual booking (GH #761);
its transaction is owned by the inner step ``_book_individual``.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from fastapi import HTTPException
from sqlalchemy import func, select

from src.auth.service import (
    booking_spam_gate,
    individual_booking_gate,
    register_booking,
    register_individual_booking,
)
from src.core.config import settings
from src.domain.client_names import self_reported_name
from src.domain.record_visits import active_record_filter
from src.domain.site_booking import (
    SITE_BOOKING_SLOT_MINUTES,
    SITE_INDIVIDUAL_BOOKING_PRICE,
    fits_working_hours,
    is_on_grid,
    lead_window_phrase,
    meets_lead_time,
    overlaps,
)
from src.domain.visit_status import ACTIVE_RECORD_STATUSES
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.client import Client
from src.models.enums import RecordSource, TariffAudience
from src.models.location import Location
from src.models.master import Master
from src.models.record import Record
from src.models.service import Service
from src.models.staff import Staff
from src.models.tariff import Tariff
from src.schemas.activity import ActivityCreate
from src.schemas.my import (
    MyIndividualBookingCreate,
    MyIndividualBookingResponse,
    MyRecordCreate,
    MyRecordResponse,
    MyVisitResponse,
)
from src.schemas.record import RecordCreate, VisitItem
from src.services.activity import check_master_active
from src.services.decorators import transactional
from src.services.my_reads import session_client_id
from src.services.service import (
    cheapest_group_tariff,
    get_individual_bookable_service,
    individual_booking_adult_tariff,
)
from src.usecases.records import add_record
from src.usecases.records import create_record as create_record_scenario
from src.util.business_time import business_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.auth.permissions import AuthedUser


def _tariff_error(code: ErrorCode, message: str) -> HTTPException:
    """422 — the server-side price contract (#499 §5)."""
    return HTTPException(
        status_code=422,
        detail=ErrorDetail(code=code, message=message).model_dump(),
    )


async def create_my_record(
    db_session: AsyncSession,
    data: MyRecordCreate,
    owner: AuthedUser,
) -> MyRecordResponse:
    """Book from the web form under a client session (spec §5).

    Step order: anti-spam gate → activity probe (404; also yields the
    service key + ``start``) → GH #765 time refusals (a started session
    is 422 ``BOOKING_TIME_INVALID`` even with records; an EMPTY session
    inside the lead window is 422 ``BOOKING_TOO_LATE`` with the dynamic
    lead text; a session WITH an active record books up to and including
    its start moment) → ONE tariff query for the service →
    server-side price validation/computation → the reused
    ``create_record`` scenario (capacity 409, visitors, seats/status,
    audit, domain event — one transaction) → register the counters on
    success. The response echoes the wire's ``name``/``age`` in order,
    paired with the persisted ``tariff_id``/``price``.

    The owner card is resolved ONCE here — ``clients.user_id`` (#611) —
    and handed to the ``RecordCreate`` builder.
    """
    gate = booking_spam_gate(owner.id, len(data.visits))
    if gate is not None:
        raise gate

    owner_client_id = await session_client_id(db_session, owner.id)

    # ── Activity probe: 404 + the service key + the response `start` ──
    # GH #600: ``is_private IS NOT TRUE`` rides the SAME query, before any
    # tariff validation — a private id is indistinguishable from a missing
    # one (404 either way, no 422-vs-404 side channel).
    # GH #601 §2.5: the location-visibility terms join the same probe —
    # an activity of an archived OR hidden (``is_public = false``)
    # location is 404 exactly like a missing id (direct-id booking
    # guard; the 1:1 PK join can't duplicate the row).
    # GH #606 §3.6: the service-visibility terms mirror #601 — an
    # activity of an archived OR hidden service is 404 with body parity
    # (same 1:1 PK join shape, no duplicates, nothing written).
    activity = (
        await db_session.execute(
            select(Activity)
            .join(Location, Activity.location_id == Location.id)
            .join(Service, Activity.service_id == Service.id)
            .where(
                Activity.id == data.activity_id,
                Activity.is_private.is_not(True),
                Location.is_active.is_(True),
                Location.is_public.is_(True),
                Service.is_active.is_(True),
                Service.is_public.is_(True),
            )
        )
    ).scalar_one_or_none()
    if activity is None:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.ACTIVITY_NOT_FOUND,
                message="Activity not found",
            ).model_dump(),
        )

    location_kind = (await db_session.execute(
        select(Location.kind).where(Location.id == activity.location_id)
    )).scalar_one()
    if location_kind == "art_point":
        raise _booking_error(422, ErrorCode.ART_POINT_ONLINE_BOOKING_DISABLED)

    # ── GH #765: the time refusals — after the 404 probe, before the ──
    # tariffs and capacity. ONE clock read per request (the list side
    # reads it once too). A started session (``start < now``) is never
    # bookable by the client — the common ``BOOKING_TIME_INVALID`` text
    # (GH #761); an EMPTY session inside the lead window is closed for
    # online booking — 422 ``BOOKING_TOO_LATE`` with the dynamic lead
    # text; a session WITH an active record takes place and books up to
    # and including its start moment (``meets_lead_time`` boundary is
    # inclusive). The emptiness criterion is the shared
    # ``active_record_filter`` — NOT the list predicate (the booking
    # check must not inherit it: a window refusal would degrade to 404).
    now = business_now()
    if activity.start < now:
        raise _booking_error(422, ErrorCode.BOOKING_TIME_INVALID)
    # Inside the window (``start < now + lead``): an EMPTY session is
    # closed for online booking; a session WITH an active record falls
    # through to the tariffs/capacity checks.
    in_lead_window = not meets_lead_time(
        activity.start, now, settings.SITE_BOOKING_LEAD_MINUTES
    )
    if in_lead_window and not await _has_active_record(db_session, str(activity.id)):
        raise _too_late_error(settings.SITE_BOOKING_LEAD_MINUTES)

    # ── ONE tariff query for the activity's service (active rows) ─────
    tariffs: dict[str, Tariff] = {
        t.id: t
        for t in (
            await db_session.execute(
                select(Tariff).where(
                    Tariff.service_id == activity.service_id,
                    Tariff.is_active,
                )
            )
        ).scalars()
    }

    # ── Server-side price: tariff → price; no tariffs → 0 (US-2) ──────
    prices: list[int] = []
    for visit in data.visits:
        if not tariffs:
            if visit.tariff_id is not None:
                # Any tariff is foreign to a tariff-free service.
                raise _tariff_error(
                    ErrorCode.TARIFF_NOT_FOUND, "Тариф не найден"
                )
            prices.append(0)
            continue
        if visit.tariff_id is None:
            # Paid service: a zero price is unreachable by contract.
            raise _tariff_error(
                ErrorCode.TARIFF_REQUIRED, "Выберите тариф для каждого места"
            )
        tariff = tariffs.get(visit.tariff_id)
        if tariff is None or not tariff.show_in_web:
            raise _tariff_error(
                ErrorCode.TARIFF_NOT_FOUND, "Тариф не найден"
            )
        prices.append(tariff.price)

    # ── The existing creation scenario — checks inherited explicitly ──
    # phone=None: no find-or-create — the owner is fixed by the session.
    # notify=False: this branch never opts into mailings (§5); the
    # session DOES stage an audit actor, so the flag must be forced off.
    record: Record = await create_record_scenario(
        db_session=db_session,
        data=_to_record_create(data, owner_client_id, prices),
        source=RecordSource.SITE,
    )

    register_booking(owner.id, len(data.visits))

    return MyRecordResponse(
        id=record.id,
        activity_id=record.activity_id,
        start=activity.start,
        comment=record.comment,
        visits=[
            MyVisitResponse(
                name=visit.name,
                age=visit.age,
                tariff_id=visit.tariff_id,
                price=price,
            )
            for visit, price in zip(data.visits, prices, strict=True)
        ],
    )


def _to_record_create(
    data: MyRecordCreate,
    owner_client_id: str | None,
    prices: list[int],
) -> RecordCreate:
    """``MyRecordCreate`` → the strict ``RecordCreate`` the reused scenario takes.

    Only server-owned values: the session's card as the client
    (``clients.user_id`` lookup, #611), computed prices, the waiting
    status default. No wire field passes through beyond
    activity/comment/name/age/tariff_id.
    """
    return RecordCreate(
        activity_id=data.activity_id,
        phone=None,
        client_id=owner_client_id,
        comment=data.comment,
        custom_price=None,
        notify=False,
        visits=[
            VisitItem(
                name=visit.name,
                age=visit.age,
                visitor_id=None,
                tariff_id=visit.tariff_id,
                price=price,
            )
            for visit, price in zip(data.visits, prices, strict=True)
        ],
    )


def _booking_error(status_code: int, code: ErrorCode) -> HTTPException:
    """A refusal of the site individual booking with its Russian text (GH #761)."""
    return HTTPException(
        status_code=status_code,
        detail=ErrorDetail(code=code, message=ERROR_MESSAGES[code]).model_dump(),
    )


def _too_late_error(lead_minutes: int) -> HTTPException:
    """422 — an EMPTY group session inside the booking lead window (GH #765).

    The text is built DYNAMICALLY from the configured lead (the static
    ``ERROR_MESSAGES`` entry is a non-authoritative stub): «До начала
    занятия осталось менее 2 часов» at the default 120. Direct
    ``ErrorDetail(code, message)`` assembly — the ``_tariff_error``
    pattern; ``_booking_error`` is pinned to the static dictionary.
    """
    return HTTPException(
        status_code=422,
        detail=ErrorDetail(
            code=ErrorCode.BOOKING_TOO_LATE,
            message=(
                "До начала занятия осталось менее "
                f"{lead_window_phrase(lead_minutes)}"
            ),
        ).model_dump(),
    )


async def _has_active_record(db_session: AsyncSession, activity_id: str) -> bool:
    """An active record exists on the activity (GH #765).

    The booking-side emptiness probe: an EXISTS semi-join over the
    shared ``active_record_filter`` criterion (``ACTIVE_RECORD_STATUSES``,
    correlated to this activity's id) — the same definition as the
    capacity guard and the public-list EXISTS, so the three can never
    drift apart. A session WITH an active record takes place and books
    up to and including its start moment; a zero-visit record still
    counts (the criterion is the record row, not seats).
    """
    active_record_exists = (
        select(Record.id).where(*active_record_filter(activity_id)).exists()
    )
    return bool(
        (await db_session.execute(select(active_record_exists))).scalar()
    )


async def _location_is_busy(
    db_session: AsyncSession, *, location_id: str, start: datetime, duration: int
) -> bool:
    """Any activity of the studio overlapping ``[start, start + duration)``
    (GH #761 rule 8) — private or not, with or without records.

    Exact for any duration: a candidate must start inside
    ``[start - the studio's longest activity, start + duration)`` — an
    earlier start cannot reach ``start``. The strict-overlap rule itself
    is the one shared definition (``domain.site_booking.overlaps``).
    """
    end = start + timedelta(minutes=duration)
    longest = (
        await db_session.execute(
            select(func.max(Activity.duration)).where(
                Activity.location_id == location_id, Activity.start < end,
            )
        )
    ).scalar_one()
    candidates = (
        await db_session.execute(
            select(Activity.start, Activity.duration).where(
                Activity.location_id == location_id,
                Activity.start >= start - timedelta(minutes=longest or 0),
                Activity.start < end,
            )
        )
    ).all()
    return any(overlaps(start, duration, row.start, row.duration) for row in candidates)


async def create_my_individual_booking(
    db_session: AsyncSession,
    data: MyIndividualBookingCreate,
    owner: AuthedUser,
) -> MyIndividualBookingResponse:
    """Individual booking from the site (GH #761 §3).

    The gate and the success counter stay OUTSIDE the transaction (the
    ``create_my_record`` split): the counter registers only bookings that
    really committed. Everything between — the checks and the creation —
    is ``_book_individual``: one transaction.
    """
    gate = individual_booking_gate(owner.id)
    if gate is not None:
        raise gate
    result = await _book_individual(db_session=db_session, data=data, owner=owner)
    register_individual_booking(owner.id)
    return result


@transactional
async def _book_individual(
    db_session: AsyncSession,
    data: MyIndividualBookingCreate,
    owner: AuthedUser,
) -> MyIndividualBookingResponse:
    """Checks 3-8 of the spec's table, in order, then the rows — ONE
    transaction: either every row appears or none, journal rows included
    (this wrapper owns the audit and domain-event accumulators).

    The activity passes the staff route's own checks — the wire schema and
    the "master is schedulable" rule — and is then inserted directly into
    the session, the copy-week way: the staff creation method commits and
    would end this transaction early.
    """
    now = business_now()
    service_id = str(data.service_id)
    location_id = str(data.location_id)

    # ── 3. The service is bookable ──────────────────────────────────
    bookable = await get_individual_bookable_service(db_session, service_id)
    if bookable is None:
        raise _booking_error(422, ErrorCode.SERVICE_NOT_BOOKABLE)
    service, tariff = bookable

    # ── 4. The studio is bookable (+ its guest ceiling, GH #832) ────
    location = (
        await db_session.execute(
            select(Location.id, Location.capacity, Location.kind).where(
                Location.id == location_id,
                Location.is_active.is_(True),
                Location.is_public.is_(True),
            )
        )
    ).one_or_none()
    if location is None:
        raise _booking_error(422, ErrorCode.LOCATION_NOT_BOOKABLE)
    if location.kind == "art_point":
        raise _booking_error(422, ErrorCode.LOCATION_NOT_BOOKABLE)

    # ── 4b. The additional guests ride the group tariffs (GH #832) ──
    # The FIRST guest always pays the individual tariff; each extra one
    # pays the service's group tariff of its audience. The ceiling is the
    # studio's capacity. A guest kind with no active group tariff cannot
    # be booked at all — the form hides that counter, a stale tab that
    # still sends the counts gets the plain refusal.
    extra_adults = data.additional_adults
    extra_kids = data.additional_kids
    total_guests = 1 + extra_adults + extra_kids
    if total_guests > location.capacity:
        raise _booking_error(422, ErrorCode.BOOKING_TOO_MANY_GUESTS)
    adult_tariff = individual_booking_adult_tariff(service.tariffs) if extra_adults else None
    kid_tariff = (
        cheapest_group_tariff(service.tariffs, TariffAudience.KID) if extra_kids else None
    )
    if (extra_adults and adult_tariff is None) or (extra_kids and kid_tariff is None):
        raise _booking_error(422, ErrorCode.SERVICE_NOT_BOOKABLE)
    adults_price = adult_tariff.price if adult_tariff is not None else 0
    kids_price = kid_tariff.price if kid_tariff is not None else 0
    total_price = SITE_INDIVIDUAL_BOOKING_PRICE + extra_adults * adults_price + extra_kids * kids_price

    # ── 5. The time: grid, working hours, lead ──────────────────────
    if not (
        is_on_grid(data.start, SITE_BOOKING_SLOT_MINUTES)
        and fits_working_hours(
            data.start,
            service.duration,
            settings.SITE_BOOKING_WORK_START,
            settings.SITE_BOOKING_WORK_END,
        )
        and meets_lead_time(data.start, now, settings.SITE_BOOKING_LEAD_MINUTES)
    ):
        raise _booking_error(422, ErrorCode.BOOKING_TIME_INVALID)

    # ── 6. There is a master to assign ──────────────────────────────
    master_id = (
        await db_session.execute(
            select(Master.staff_id)
            .join(Staff, Master.staff_id == Staff.id)
            .where(Master.is_active.is_(True))
            .order_by(Staff.sort_order, Staff.first_name, Staff.id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if master_id is None:
        raise _booking_error(422, ErrorCode.MASTER_UNAVAILABLE)

    # The session owner's card — the record's client (the group-booking lookup).
    card = (
        await db_session.execute(
            select(Client.id, Client.name).where(Client.user_id == owner.id)
        )
    ).one_or_none()
    client_id = card.id if card is not None else None
    client_name = card.name if card is not None else None

    # ── 7. Not a repeat: same client, service and start ─────────────
    if client_id is not None:
        duplicate = (
            await db_session.execute(
                select(Record.id)
                .join(Activity, Record.activity_id == Activity.id)
                .where(
                    Record.client_id == client_id,
                    Record.status.in_(ACTIVE_RECORD_STATUSES),
                    Activity.is_private.is_(True),
                    Activity.service_id == service.id,
                    Activity.start == data.start,
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise _booking_error(409, ErrorCode.BOOKING_DUPLICATE)

    # ── 8. The studio is free ───────────────────────────────────────
    if await _location_is_busy(
        db_session, location_id=location_id, start=data.start, duration=service.duration
    ):
        raise _booking_error(409, ErrorCode.BOOKING_LOCATION_BUSY)

    # ── The activity: private, 1 + extras seats, the service's duration ──
    # The staff route's own checks, applied explicitly: the wire schema
    # (required fields and bounds) and the "master is schedulable" rule —
    # the latter is already guaranteed by the selection above. The row is
    # then inserted directly: the staff creation method commits, and this
    # transaction is owned here.
    activity_data = ActivityCreate(
        master_id=master_id,
        service_id=service.id,
        location_id=location_id,
        start=data.start,
        duration=service.duration,
        capacity=total_guests,
        is_private=True,
    )
    await check_master_active(db_session, master_id)
    activity = Activity(**activity_data.model_dump())
    db_session.add(activity)
    await db_session.flush()

    # The scenario wrapper has no entity of its own — the repository
    # auto-collection is off, so the activity's journal row is marked
    # explicitly (the delete_activity precedent). LAZY audit import —
    # cycle discipline.
    from src.events.audit import derive_row_label, mark_audit, snapshot_pairs_after

    mark_audit(
        entity="activities",
        action="create",
        entity_id=activity.id,
        entity_label=derive_row_label("activities", activity),
        changes=snapshot_pairs_after("activities", activity),
    )
    # The open admin schedule shows the new activity without a reload.
    mark_changed("activities")

    # ── The record with 1 + extras visits — the creation chain of any record ─
    record = await add_record(
        db_session,
        RecordCreate(
            activity_id=activity.id,
            phone=None,  # the owner is fixed by the session
            client_id=client_id,
            comment=data.comment.strip() if data.comment else None,
            custom_price=None,
            notify=False,
            visits=[
                VisitItem(
                    # The client's own name off the card; «Гость» → None.
                    name=self_reported_name(client_name),
                    age=None,
                    visitor_id=None,
                    tariff_id=tariff.id,
                    price=SITE_INDIVIDUAL_BOOKING_PRICE,
                ),
                # The extras have no names yet — the visitors table is
                # hidden until v1.2 (#698), so every extra seat is anonymous.
                *(
                    [
                        VisitItem(
                            name=None,
                            age=None,
                            visitor_id=None,
                            tariff_id=adult_tariff.id,
                            price=adult_tariff.price,
                        )
                        for _ in range(extra_adults)
                    ]
                    if adult_tariff is not None
                    else []
                ),
                *(
                    [
                        VisitItem(
                            name=None,
                            age=None,
                            visitor_id=None,
                            tariff_id=kid_tariff.id,
                            price=kid_tariff.price,
                        )
                        for _ in range(extra_kids)
                    ]
                    if kid_tariff is not None
                    else []
                ),
            ],
        ),
        source=RecordSource.SITE,
    )
    return MyIndividualBookingResponse(
        record_id=record.id,
        activity_id=activity.id,
        service_id=service.id,
        location_id=location_id,
        start=activity.start,
        duration_minutes=service.duration,
        price=total_price,
        comment=record.comment,
    )
