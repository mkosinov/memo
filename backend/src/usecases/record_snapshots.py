"""GH #482 — ``new_record`` event snapshot builder (spec §3.2, family #476 §4.1).

MOVED from ``src/notify/snapshots.py`` (#580 Task 2): snapshot assembly
is a PRODUCER duty (family §4.1) — the producer module must not import
the notification package.

The builder runs BEFORE the scenario's commit, reading ONLY local rows
in the same transaction (``session.get`` / one visits select): the
snapshot must be self-sufficient — the consumer never re-reads the DB
for the text.

Contract (family §4.1, fixed here): every top-level key is ALWAYS
present; values may be null (client not linked, tariff deleted, no map
url). ``tariffs`` carries ONE element per visit — the visit's tariff
title and description (null when the tariff is gone) + the VISIT's
price; repeats are allowed (aggregation belongs to the template).
``service.tariffs`` is a DIFFERENT list — the service's ACTIVE price
list (``{title, price, description}`` per tariff, ``(created_at, id)``
order), not tied to the record's visits (GH #854), filtered to the
ACTIVITY'S FORMAT: group tariffs for an ordinary lesson, individual
for a private one (GH #889 — the same ``tariff_type`` selection the
web schedule and the individual booking already make).

Time interpretation (spec §3.2 — single interpretation pinned there):
- ``activity.start`` is stored naive local business time and is carried
  into the snapshot AS IS (``isoformat()``, no conversion, no ``Z``);
- ``event.occurred_at`` is naive UTC per the repository timestamp
  convention, serialized as ISO 8601 WITH the ``Z`` suffix.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from src.models.activity import Activity
from src.models.client import Client
from src.models.enums import TariffType
from src.models.location import Location
from src.models.master import Master
from src.models.service import Service
from src.models.staff import Staff
from src.models.tariff import Tariff
from src.models.visit import Visit
from src.services.record import record_total_price
from src.util.business_time import business_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.models.record import Record


def _utc_now_iso_z() -> str:
    """UTC now → ISO 8601 with the ``Z`` suffix (spec §3.2)."""
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


# Russian human date (GH #854, spec решение 2): weekday capitalized, month in
# the genitive, no year. Hardcoded arrays — no system locales (the pattern of
# both frontends).
_WEEKDAYS_RU = (
    "Понедельник",
    "Вторник",
    "Среда",
    "Четверг",
    "Пятница",
    "Суббота",
    "Воскресенье",
)
_MONTHS_GENITIVE_RU = (
    "января",
    "февраля",
    "марта",
    "апреля",
    "мая",
    "июня",
    "июля",
    "августа",
    "сентября",
    "октября",
    "ноября",
    "декабря",
)


def _human_date_line(start: datetime | None, now: datetime) -> str | None:
    """``activity.start`` → human date vs the business ``now`` (решение 2).

    Comparison is by CALENDAR date (time of day ignored): today →
    «СЕГОДНЯ, Четверг, 19 ноября», tomorrow → «ЗАВТРА, Пятница, 20 ноября»,
    every other date (past included) without a prefix. Absent ``start``
    → ``None``. The ``now`` is the business wall clock read once at
    snapshot build time (``business_now()`` — the past/future predicate's
    source); monkeypatching it in tests keeps the strings deterministic.
    """  # noqa: RUF002 -- tomorrow example is the spec'd Russian domain output
    if start is None:
        return None
    start_date = start.date()
    today = now.date()
    prefix = ""
    if start_date == today:
        prefix = "СЕГОДНЯ, "
    elif start_date == today + timedelta(days=1):
        prefix = "ЗАВТРА, "  # noqa: RUF001 — Russian domain output (errors.py precedent)
    weekday = _WEEKDAYS_RU[start_date.weekday()]
    return f"{prefix}{weekday}, {start_date.day} {_MONTHS_GENITIVE_RU[start_date.month - 1]}"


async def build_new_record_snapshot(
    session: AsyncSession,
    record: Record,
) -> dict[str, Any]:
    """Build the §4.1 ``new_record`` snapshot — local reads, pre-commit.

    ``session`` is the scenario's own transaction (the caller passes the
    same ``db_session`` that holds ``record``); every related row is
    fetched by primary key in that transaction. The result is a plain
    JSON-able dict (it lands in ``domain_events.snapshot``).
    """
    activity = await session.get(Activity, record.activity_id)
    service = await session.get(Service, activity.service_id) if activity else None
    location = await session.get(Location, activity.location_id) if activity else None
    # names live on the staff card; the master row is the schedule
    # extension keyed by staff_id (GH #266)
    master_ext = await session.get(Master, activity.master_id) if activity else None
    staff = await session.get(Staff, master_ext.staff_id) if master_ext else None
    client = await session.get(Client, record.client_id) if record.client_id else None
    visits = (
        (
            await session.execute(
                select(Visit)
                .where(Visit.record_id == record.id)
                .options(selectinload(Visit.tariff))
                .order_by(Visit.created_at, Visit.id)
            )
        )
        .scalars()
        .all()
    )
    # GH #854: the service's ACTIVE price list — one read, stable creation
    # order; NOT tied to the record's visits (visit-level ``tariffs`` below
    # keep the frozen §4.1 shape). GH #889: the price list matches the
    # ACTIVITY'S FORMAT — ``service`` only loads behind an activity, so the
    # format filter rides the same WHERE clause.
    service_tariffs: list[Tariff] = []
    if service is not None and activity is not None:
        format_type = TariffType.INDIVIDUAL if activity.is_private else TariffType.GROUP
        service_tariffs = list(
            (
                await session.execute(
                    select(Tariff)
                    .where(
                        Tariff.service_id == service.id,
                        Tariff.is_active.is_(True),
                        Tariff.tariff_type == format_type,
                    )
                    .order_by(Tariff.created_at, Tariff.id)
                )
            )
            .scalars()
            .all()
        )
    # one business-clock read per build (GH #765 precedent)
    now = business_now()

    return {
        "event": {
            "type": "new_record",
            "occurred_at": _utc_now_iso_z(),
            "record_id": record.id,
        },
        "client": (
            {"id": client.id, "name": client.name, "phone": client.phone} if client else None
        ),
        # stored naive local business time — AS IS (spec §3.2)
        "activity": {
            "start": activity.start.isoformat() if activity else None,
            "duration": activity.duration if activity else None,
            "date_line": _human_date_line(activity.start, now) if activity else None,
        },
        "service": (
            {
                "title": service.title,
                "tariffs": [
                    {"title": t.title, "price": t.price, "description": t.description}
                    for t in service_tariffs
                ],
            }
            if service
            else None
        ),
        # one element per visit; deleted tariff → title/description null,
        # price stays
        "tariffs": [
            {
                "title": v.tariff.title if v.tariff else None,
                "price": v.price,
                "description": v.tariff.description if v.tariff else None,
            }
            for v in visits
        ],
        "total_price": record_total_price(visits),
        # guests count of the record (spec решение 1)
        "seats": record.seats,
        "location": (
            {
                "title": location.title,
                "address": location.address,
                "payment": location.payment,
                "map_url": location.yandex_map_url,
            }
            if location
            else None
        ),
        # «Фамилия Имя» — display composite parity (list_records_view)
        "master": ({"name": f"{staff.last_name} {staff.first_name}"} if staff else None),
    }
