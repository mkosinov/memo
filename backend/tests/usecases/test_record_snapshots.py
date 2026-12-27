"""#482 Task 5 (spec §3.2, family #476 §4.1): the ``new_record`` snapshot.

MOVED to ``tests/usecases/`` (#580 Task 2): the builder is a PRODUCER
duty (family §4.1) and now lives at ``src/usecases/record_snapshots.py``
— the producer no longer imports the notification package. Asserts are unchanged by the
move.

The snapshot builder runs BEFORE the scenario's commit (local reads in
the same transaction) and is the single owner of the §4.1 JSON shape:
every top-level key ALWAYS present, values may be null. Covered:

- full snapshot: every field populated (client, tariffs with titles,
  map url, master name «Фамилия Имя»), plus the GH #854 additions:
  root ``seats``, ``activity.date_line`` (past date → no prefix),
  ``service.tariffs`` (ACTIVE price list), ``location.payment``;
- minimal snapshot: no client, no tariff, no map — null tolerance,
  new keys present with empty/None values;
- ``service.tariffs``: active-only, ``(created_at, id)`` order,
  not tied to the record's visits, format-matched to the ACTIVITY
  (GH #889: group tariffs for an ordinary lesson, individual for a
  private one);
- tariff element shape: ``{title, price, description}`` on BOTH lists
  (``description`` null when the tariff is gone or unset).
- ``activity.date_line``: СЕГОДНЯ/ЗАВТРА prefixes and plain dates —
  the business clock (``business_now``) is monkeypatched for
  determinism;
- ``record_total_price`` — Python parity with the SQL list total
  (``_total_price_sq``) on identical data, custom_price excluded.

The ``PREVIEW_SNAPSHOT`` parity asserts that lived here are GONE
(GH #854 breaks the frozen sample on purpose): the preview sample is
rebuilt dynamically per spec решение 9 and its contract is asserted in
the assembly tests, not here.
"""

import json
import re
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from src.models.record import Record
from src.models.visit import Visit
from src.services.record import _total_price_sq, record_total_price
from src.usecases import record_snapshots
from src.usecases.record_snapshots import build_new_record_snapshot
from tests.conftest import query_db_params

# Family #476 §4.1 — the exact top-level key set (always ALL present).
SNAPSHOT_KEYS = {
    "event",
    "client",
    "activity",
    "service",
    "tariffs",
    "total_price",
    "seats",
    "location",
    "master",
}

# naive UTC serialized as ISO 8601 WITH the ``Z`` suffix (spec §3.2)
_UTC_ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$")


def _insert_tariff(
    service_id: str,
    title: str,
    price: int,
    *,
    tariff_id: str | None = None,
    is_active: int = 1,
    tariff_type: str = "group",
    created_at: str = "datetime('now')",
) -> str:
    """Insert a tariff row directly (no tariff write API) — FK-safe.

    ``created_at`` is a SQL literal expression (``datetime('now')`` or a
    quoted ISO string) — explicit stamps make the ``(created_at, id)``
    snapshot order deterministic. ``tariff_type`` is the booking FORMAT
    (``group`` server default; ``individual`` for the private-lesson
    price, GH #889 fixtures).
    """
    tid = tariff_id if tariff_id is not None else f"tariff-{uuid.uuid4().hex[:8]}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, is_active, "
        f"tariff_type, created_at, updated_at) VALUES (:id, :sid, :title, :price, :ia, :tt, "
        f"{created_at}, {created_at})",
        {
            "id": tid,
            "sid": service_id,
            "title": title,
            "price": price,
            "ia": is_active,
            "tt": tariff_type,
        },
    )
    return tid


def _post_activity(
    api_client,
    master: dict,
    service: dict,
    location: dict,
    start: datetime,
) -> dict:
    resp = api_client.post(
        "/api/v1/activities",
        json={
            "master_id": master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": start.isoformat(),
            "duration": 90,
            "capacity": 10,
            "is_private": False,
        },
    )
    assert resp.status_code == 201, f"activity create failed: {resp.text}"
    return resp.json()


async def _load_record(db_session, record_id: str) -> Record:
    db_session.expire_all()
    record = await db_session.get(Record, record_id)
    assert record is not None
    return record


def _post_record(api_client, activity: dict, client: dict, price: int = 1000) -> dict:
    """One visit, no tariff — the smallest legal record on an activity."""
    resp = api_client.post(
        "/api/v1/records",
        json={
            "activity_id": activity["id"],
            "client_id": client["id"],
            "visits": [{"name": "Гость", "price": price}],
        },
    )
    assert resp.status_code == 201, f"record create failed: {resp.text}"
    return resp.json()


class TestFullSnapshot:
    """All §4.1 fields populated on a fully-linked record."""

    async def test_full_snapshot_all_fields_populated(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
    ) -> None:
        master = create_master(first_name="Ольга", last_name="Петрова")
        service = create_service(title="Картина маслом")
        location = create_location(
            title="Студия Альпика",
            address="ул. Тестовая, 1",
            yandex_map_url="https://map.yandex.example/alpha",
        )
        query_db_params(
            "UPDATE locations SET payment = :p WHERE id = :id",
            {"p": "Оплата на месте или картой онлайн.", "id": location["id"]},
        )
        # naive local business time — carried into the snapshot AS IS
        start = datetime(2026, 11, 1, 18, 0)
        activity = _post_activity(api_client, master, service, location, start)

        client = create_client(name="Анна", phone="+79990001122")
        # explicit stamps → deterministic (created_at, id) price-list order
        t_adult = _insert_tariff(
            service["id"], "Взрослый", 3500, created_at="'2026-06-01 10:00:00'"
        )
        t_kid = _insert_tariff(
            service["id"], "Детский", 2500, created_at="'2026-06-02 10:00:00'"
        )

        resp = api_client.post(
            "/api/v1/records",
            json={
                "activity_id": activity["id"],
                "client_id": client["id"],
                "visits": [
                    {"name": "Гость А", "price": 3500},
                    {"name": "Гость Б", "price": 2500},
                ],
            },
        )
        assert resp.status_code == 201, f"record create failed: {resp.text}"
        body = resp.json()
        # attach tariffs post-hoc (wiring of payload tariff_id is not this task)
        query_db_params(
            "UPDATE visits SET tariff_id = :tid WHERE id = :vid",
            {"tid": t_adult, "vid": body["visits"][0]["id"]},
        )
        query_db_params(
            "UPDATE visits SET tariff_id = :tid WHERE id = :vid",
            {"tid": t_kid, "vid": body["visits"][1]["id"]},
        )

        record = await _load_record(db_session, body["id"])
        snapshot = await build_new_record_snapshot(db_session, record)

        # exact §4.1 top-level key set — always ALL keys; the frozen visit
        # tariff entry keeps exactly {title, price, description}
        assert set(snapshot) == SNAPSHOT_KEYS
        assert all(set(t) == {"title", "price", "description"} for t in snapshot["tariffs"])

        # event block
        event = snapshot["event"]
        assert event["type"] == "new_record"
        assert event["record_id"] == body["id"]
        assert _UTC_ISO_Z.match(event["occurred_at"]), event["occurred_at"]
        parsed = datetime.fromisoformat(event["occurred_at"].replace("Z", "+00:00"))
        assert parsed.tzinfo is not None
        assert abs((parsed - datetime.now(UTC)).total_seconds()) < 300

        # client block
        assert snapshot["client"] == {
            "id": client["id"],
            "name": "Анна",
            "phone": "+79990001122",
        }

        # activity: stored naive start AS IS (no conversion, no Z);
        # date_line — past date (real clock), no prefix
        assert snapshot["activity"] == {
            "start": "2026-11-01T18:00:00",
            "duration": 90,
            "date_line": "Воскресенье, 1 ноября",
        }

        # service: title + the ACTIVE price list (created_at order)
        assert snapshot["service"] == {
            "title": "Картина маслом",
            "tariffs": [
                {"title": "Взрослый", "price": 3500, "description": None},
                {"title": "Детский", "price": 2500, "description": None},
            ],
        }

        # visit tariffs: one element per visit — tariff title + VISIT price
        assert sorted(snapshot["tariffs"], key=lambda t: t["price"]) == [
            {"title": "Детский", "price": 2500, "description": None},
            {"title": "Взрослый", "price": 3500, "description": None},
        ]

        assert snapshot["total_price"] == 6000
        # guests count from the record (2 visits)
        assert snapshot["seats"] == 2

        assert snapshot["location"] == {
            "title": "Студия Альпика",
            "address": "ул. Тестовая, 1",
            "payment": "Оплата на месте или картой онлайн.",
            "map_url": "https://map.yandex.example/alpha",
        }

        # master name — «Фамилия Имя» (display composite parity)
        assert snapshot["master"] == {"name": "Петрова Ольга"}

        # JSON-able (the snapshot lands in a JSON column)
        json.dumps(snapshot)


class TestMinimalSnapshot:
    """Null tolerance: no client, no tariff, no map url."""

    async def test_minimal_snapshot_null_tolerant(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location(address=None, yandex_map_url=None)
        activity = _post_activity(
            api_client,
            master,
            service,
            location,
            datetime(2026, 11, 1, 12, 0),
        )

        # Client-less record: legal at the model level (client_id nullable)
        # but unreachable via POST /records — the name-based visit flow
        # find-or-creates a Visitor, and visitors.client_id is NOT NULL.
        # Direct SQL constructs the state (create_audit_log precedent).
        record_id = str(uuid.uuid4())
        query_db_params(
            "INSERT INTO records (id, activity_id, client_id, status, seats, "
            "notify, created_at, updated_at) VALUES (:id, :aid, NULL, "
            "'pending', 1, 0, datetime('now'), datetime('now'))",
            {"id": record_id, "aid": activity["id"]},
        )
        query_db_params(
            "INSERT INTO visits (id, record_id, visitor_id, tariff_id, price, "
            "custom_price, status, created_at, updated_at) VALUES (:id, :rid, "
            "NULL, NULL, 1500, NULL, 'waiting', datetime('now'), datetime('now'))",
            {"id": str(uuid.uuid4()), "rid": record_id},
        )

        record = await _load_record(db_session, record_id)
        snapshot = await build_new_record_snapshot(db_session, record)

        assert set(snapshot) == SNAPSHOT_KEYS
        assert snapshot["client"] is None
        # deleted/unattached tariff → title/description null, price = the visit's price
        assert snapshot["tariffs"] == [{"title": None, "price": 1500, "description": None}]
        assert snapshot["total_price"] == 1500
        # GH #854: new keys present on the incomplete-data shape too
        assert snapshot["seats"] == 1
        assert snapshot["service"] == {"title": service["title"], "tariffs": []}
        assert snapshot["location"]["payment"] is None
        assert snapshot["activity"]["date_line"] == "Воскресенье, 1 ноября"
        assert snapshot["location"]["map_url"] is None
        assert snapshot["location"]["address"] is None
        assert snapshot["location"]["title"] == location["title"]
        assert snapshot["activity"]["duration"] == 90
        assert snapshot["master"]["name"] == f"{master['last_name']} {master['first_name']}"
        assert snapshot["event"]["record_id"] == record_id
        json.dumps(snapshot)


class TestServiceTariffs:
    """GH #854: ``service.tariffs`` — the ACTIVE price list, (created_at, id)
    order, NOT tied to the record's visits (frozen visit ``tariffs``)."""

    async def test_active_only_in_creation_order(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location()
        activity = _post_activity(
            api_client, master, service, location, datetime(2026, 11, 19, 18, 0)
        )

        # insertion order deliberately SCRAMBLED vs created_at stamps:
        # the snapshot order must follow (created_at, id), not insert order
        _insert_tariff(service["id"], "Март", 3000, created_at="'2026-01-04 10:00:00'")
        _insert_tariff(service["id"], "Январь", 1000, created_at="'2026-01-02 10:00:00'")
        _insert_tariff(
            service["id"],
            "Неактивный",
            999,
            is_active=0,
            created_at="'2026-01-01 10:00:00'",
        )
        _insert_tariff(service["id"], "Февраль", 2000, created_at="'2026-01-03 10:00:00'")
        # same created_at → the id tie-break decides (explicit ids)
        _insert_tariff(
            service["id"],
            "Б-пара",
            200,
            tariff_id="tariff-bbb0000",
            created_at="'2026-01-05 10:00:00'",
        )
        _insert_tariff(
            service["id"],
            "А-пара",
            100,
            tariff_id="tariff-aaa0000",
            created_at="'2026-01-05 10:00:00'",
        )

        client = create_client()
        body = _post_record(api_client, activity, client, price=3500)
        record = await _load_record(db_session, body["id"])
        snapshot = await build_new_record_snapshot(db_session, record)

        # the oldest tariff is INACTIVE — excluded; the rest in stamp order,
        # the same-stamp pair by id (А before Б)
        assert snapshot["service"]["tariffs"] == [
            {"title": "Январь", "price": 1000, "description": None},
            {"title": "Февраль", "price": 2000, "description": None},
            {"title": "Март", "price": 3000, "description": None},
            {"title": "А-пара", "price": 100, "description": None},
            {"title": "Б-пара", "price": 200, "description": None},
        ]
        # NOT tied to visits: the visit has no tariff (frozen shape keeps
        # title None) while the price list is full
        assert snapshot["tariffs"] == [{"title": None, "price": 3500, "description": None}]
        json.dumps(snapshot)


class TestServiceTariffsFormat:
    """GH #889: ``service.tariffs`` matches the ACTIVITY'S FORMAT —
    group tariffs for an ordinary lesson (``is_private`` false), individual
    for a private one. A service with mixed tariffs must not leak the other
    format's prices into the confirmation's price block; an empty result
    after the filter keeps the key with ``[]`` (the template guard skips
    the block)."""

    async def test_group_activity_lists_only_group_tariffs(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location()
        activity = _post_activity(
            api_client, master, service, location, datetime(2026, 11, 19, 18, 0)
        )
        _insert_tariff(service["id"], "Взрослый", 3000, created_at="'2026-01-02 10:00:00'")
        _insert_tariff(service["id"], "Детский", 2500, created_at="'2026-01-03 10:00:00'")
        _insert_tariff(
            service["id"],
            "Индивидуальное",
            5000,
            tariff_type="individual",
            created_at="'2026-01-04 10:00:00'",
        )

        client = create_client()
        body = _post_record(api_client, activity, client, price=3000)
        record = await _load_record(db_session, body["id"])
        snapshot = await build_new_record_snapshot(db_session, record)

        assert snapshot["service"]["tariffs"] == [
            {"title": "Взрослый", "price": 3000, "description": None},
            {"title": "Детский", "price": 2500, "description": None},
        ]
        json.dumps(snapshot)

    async def test_private_activity_lists_only_individual_tariffs(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location()
        activity = _post_activity(
            api_client, master, service, location, datetime(2026, 11, 19, 18, 0)
        )
        _insert_tariff(service["id"], "Взрослый", 3000, created_at="'2026-01-02 10:00:00'")
        _insert_tariff(
            service["id"],
            "Индивидуальное",
            5000,
            tariff_type="individual",
            created_at="'2026-01-03 10:00:00'",
        )

        # book the record first (booking rules see the ordinary activity),
        # then flip the format via SQL — the _stage_event precedent for
        # shaping snapshot inputs after the booking
        client = create_client()
        body = _post_record(api_client, activity, client, price=5000)
        query_db_params(
            "UPDATE activities SET is_private = 1 WHERE id = :aid",
            {"aid": activity["id"]},
        )
        record = await _load_record(db_session, body["id"])
        snapshot = await build_new_record_snapshot(db_session, record)

        assert snapshot["service"]["tariffs"] == [
            {"title": "Индивидуальное", "price": 5000, "description": None},
        ]
        json.dumps(snapshot)

    async def test_no_format_match_leaves_empty_price_list(
        self,
        api_client,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location()
        activity = _post_activity(
            api_client, master, service, location, datetime(2026, 11, 19, 18, 0)
        )
        _insert_tariff(
            service["id"],
            "Индивидуальное",
            5000,
            tariff_type="individual",
            created_at="'2026-01-02 10:00:00'",
        )

        client = create_client()
        body = _post_record(api_client, activity, client, price=5000)
        record = await _load_record(db_session, body["id"])
        snapshot = await build_new_record_snapshot(db_session, record)

        # the filter leaves nothing — the key stays with [], the template's
        # {% if service.tariffs %} guard skips the price block
        assert snapshot["service"]["title"] == service["title"]
        assert snapshot["service"]["tariffs"] == []
        json.dumps(snapshot)


class TestDateLine:
    """GH #854 решение 2: human date vs the BUSINESS clock, calendar-date
    comparison. ``business_now`` is monkeypatched → deterministic."""

    @pytest.mark.parametrize(
        ("start", "now", "expected"),
        [
            # today: «СЕГОДНЯ» prefix regardless of time of day
            (
                datetime(2026, 11, 19, 18, 0),
                datetime(2026, 11, 19, 10, 0),
                "СЕГОДНЯ, Четверг, 19 ноября",
            ),
            # tomorrow by CALENDAR date: 31 real minutes ahead is still ЗАВТРА
            (
                datetime(2026, 11, 19, 0, 30),
                datetime(2026, 11, 18, 23, 59),
                "ЗАВТРА, Четверг, 19 ноября",
            ),
            # yesterday — past dates get NO prefix (no «ВЧЕРА»)
            (
                datetime(2026, 11, 19, 18, 0),
                datetime(2026, 11, 20, 9, 0),
                "Четверг, 19 ноября",
            ),
            # far future — no prefix
            (
                datetime(2026, 11, 19, 18, 0),
                datetime(2026, 11, 1, 12, 0),
                "Четверг, 19 ноября",
            ),
            # far past — no prefix
            (
                datetime(2026, 11, 19, 18, 0),
                datetime(2026, 12, 25, 9, 0),
                "Четверг, 19 ноября",
            ),
            # month name in the genitive
            (
                datetime(2026, 12, 24, 15, 0),
                datetime(2026, 11, 19, 10, 0),
                "Четверг, 24 декабря",
            ),
        ],
    )
    async def test_date_line_variants(
        self,
        api_client,
        db_session,
        monkeypatch,
        create_master,
        create_service,
        create_location,
        create_client,
        start,
        now,
        expected,
    ) -> None:
        master = create_master()
        service = create_service()
        location = create_location()
        activity = _post_activity(api_client, master, service, location, start)
        client = create_client()
        body = _post_record(api_client, activity, client)
        record = await _load_record(db_session, body["id"])

        monkeypatch.setattr(record_snapshots, "business_now", lambda: now)
        snapshot = await build_new_record_snapshot(db_session, record)

        assert snapshot["activity"]["date_line"] == expected

    def test_date_line_none_when_start_missing(self) -> None:
        """``activity.start`` absent → ``date_line`` is None (решение 2в)."""
        assert record_snapshots._human_date_line(None, datetime(2026, 11, 19, 10, 0)) is None

    async def test_no_activity_keys_present_values_none(
        self,
        db_session,
    ) -> None:
        """Missing activity row: new keys stay present, values None (§4.1)."""
        # transient record pointing at a non-existing activity — session.get
        # returns None, the builder must keep the full key shape
        record = Record(activity_id="no-such-activity", client_id=None, seats=3)
        snapshot = await build_new_record_snapshot(db_session, record)

        assert set(snapshot) == SNAPSHOT_KEYS
        assert snapshot["activity"] == {"start": None, "duration": None, "date_line": None}
        assert snapshot["service"] is None
        assert snapshot["location"] is None
        assert snapshot["seats"] == 3
        assert snapshot["tariffs"] == []
        assert snapshot["total_price"] == 0
        json.dumps(snapshot)


class TestRecordTotalPrice:
    """DoD: Python helper == SQL ``_total_price_sq`` on identical data."""

    async def test_equals_sql_total_price_sq(
        self,
        api_client,
        db_session,
        create_record,
    ) -> None:
        record = create_record(
            visits=[
                {"name": "А", "price": 3500, "status": "waiting"},
                {"name": "Б", "price": 2500, "status": "waiting"},
                {"name": "В", "price": 0, "status": "waiting"},
            ]
        )

        db_session.expire_all()
        visits = (
            (await db_session.execute(select(Visit).where(Visit.record_id == record["id"])))
            .scalars()
            .all()
        )
        assert len(visits) == 3

        py_total = record_total_price(visits)
        sql_total = (
            await db_session.execute(
                select(_total_price_sq().label("total")).where(Record.id == record["id"])
            )
        ).scalar_one()

        assert py_total == sql_total == 6000

    async def test_custom_price_excluded_from_total(
        self,
        api_client,
        db_session,
        create_record,
    ) -> None:
        """``custom_price`` never enters the total (parity with lists)."""
        record = create_record(
            visits=[
                {"name": "А", "price": 1000, "status": "waiting"},
            ]
        )
        visit_id = record["visits"][0]["id"]
        query_db_params(
            "UPDATE visits SET custom_price = 999 WHERE id = :vid",
            {"vid": visit_id},
        )

        db_session.expire_all()
        visits = (
            (await db_session.execute(select(Visit).where(Visit.record_id == record["id"])))
            .scalars()
            .all()
        )
        sql_total = (
            await db_session.execute(
                select(_total_price_sq().label("total")).where(Record.id == record["id"])
            )
        ).scalar_one()

        assert record_total_price(visits) == sql_total == 1000

    def test_empty_visits_zero(self) -> None:
        """COALESCE(SUM(...), 0) parity: no visits → 0, not None."""
        assert record_total_price([]) == 0
