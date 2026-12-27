"""GH #761 — ``POST /api/v1/my/client/individual-bookings`` (spec §3).

Clock and settings are pinned for every test: «now» is the frozen
``business_now`` of the scenario module; the working day is 10:30–21:00
with a 2-hour lead. The DB is truncated before each test, so the pinned
date needs no relation to the real one.
"""
from __future__ import annotations

import secrets
from datetime import datetime, time, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from src.auth import service as service_module
from src.core.config import settings
from src.errors import ERROR_MESSAGES, ErrorCode
from src.schemas.activity import ActivityCreate
from src.util.utc import utc_now
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

URL = "/api/v1/my/client/individual-bookings"
CLIENT_PHONE = "+79995557702"
#: «Now» of the studio clock in every test — a winter noon.
NOW = datetime(2026, 12, 10, 12, 0)
#: A valid start: the next day, 14:00 — on the grid, inside the working day.
START = datetime(2026, 12, 11, 14, 0)
RESPONSE_FIELDS = {
    "record_id", "activity_id", "service_id", "location_id",
    "start", "duration_minutes", "price", "comment",
}


# ─── helpers (conftest direct-SQL pattern, test_my_records_api) ──────────────


def _tariff(service_id: str, price: int) -> str:
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, tariff_type,"
        " is_active, created_at, updated_at) VALUES"
        " (:id, :svc, 'Индивидуальный', :price, 'individual', 1,"
        " datetime('now'), datetime('now'))",
        {"id": tariff_id, "svc": service_id, "price": price},
    )
    return tariff_id


def _owner(api_client, phone: str = CLIENT_PHONE, name: str = "Анна Клиент") -> dict:
    """Client account + linked card + live client session on the jar."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, 1, datetime('now'), datetime('now'))",
        {"id": card_id, "name": name, "phone": phone},
    )
    user = insert_user(phone, None, role=None, client_id=card_id)
    token = secrets.token_urlsafe(32)
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, "
        "last_extended_at, idle_deadline, absolute_deadline) VALUES "
        "(:t, :u, 'client', datetime('now'), datetime('now'), "
        "datetime('now', '+6 days'), datetime('now', '+29 days'))",
        {"t": token, "u": user["id"]},
    )
    api_client.cookies.clear()
    api_client.cookies.set("memo_client_session", token)
    user["card_id"] = card_id
    return user


def _payload(ids: dict, **overrides) -> dict:
    return {
        "service_id": ids["service_id"],
        "location_id": ids["location_id"],
        "start": START.isoformat(),
        "comment": "  Хочу керамику  ",
        **overrides,
    }


def _count(table: str) -> int:
    return query_db(f"SELECT COUNT(*) AS n FROM {table}")[0]["n"]


def _refusal(api_client, bookable: dict, **overrides) -> tuple[int, str]:
    """One refused request → (status, code); nothing NEW was written."""
    before = (_count("activities"), _count("records"))
    resp = api_client.post(URL, json=_payload(bookable, **overrides))
    detail = resp.json()["detail"]
    assert set(detail) == {"code", "message"}, resp.text
    assert detail["message"], "the refusal carries a Russian text"
    assert (_count("activities"), _count("records")) == before
    return resp.status_code, detail["code"]


# ─── fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_counters():
    """Isolate the module-level in-memory counter store between tests."""
    service_module._FAILURE_COUNTERS.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()


@pytest.fixture(autouse=True)
def _pinned_world(monkeypatch):
    """The frozen studio clock and the settings every test relies on."""
    import src.usecases.my_booking as my_booking

    monkeypatch.setattr(my_booking, "business_now", lambda: NOW)
    for name, value in (
        ("SITE_BOOKING_WORK_START", time(10, 30)),
        ("SITE_BOOKING_WORK_END", time(21, 0)),
        ("SITE_BOOKING_LEAD_MINUTES", 120),
        ("CORS_ORIGINS", ["http://localhost:3000"]),
    ):
        monkeypatch.setattr(settings, name, value)


@pytest.fixture
def bookable(create_service, create_location, create_master) -> dict:
    """A public service with an active individual tariff + a public studio."""
    service = create_service(title="Керамика на колесе", duration=120)
    master = create_master()
    # The fixture master is SETUP for check 6, not a competitor: tests that
    # stage their own masters keep winning directory order (sort_order ASC).
    query_db_params(
        "UPDATE staff SET sort_order = 100 WHERE id = :id", {"id": master["id"]}
    )
    return {
        "service_id": service["id"],
        "location_id": create_location()["id"],
        "tariff_id": _tariff(service["id"], 4500),
        "price": 8200,
    }


@pytest.fixture
def owner(api_client) -> dict:
    """Depends on nothing that needs the staff cookie: list it LAST."""
    return _owner(api_client)


# ─── US-1: the booking — every row, one transaction ───────────────────────────


class TestHappyPath:
    def test_activity_record_visit_journal_and_response(
        self, api_client, bookable, create_master
    ) -> None:
        # Staff rows are built BEFORE the client session replaces the admin
        # cookie (the factories ride the staff jar, test_my_records_api).
        first = create_master(first_name="А_first")
        second = create_master(first_name="Б_second")
        # sort_order wins over the name: the second master goes first.
        query_db_params(
            "UPDATE staff SET sort_order = 5 WHERE id = :id", {"id": first["id"]}
        )
        query_db_params(
            "UPDATE staff SET sort_order = 1 WHERE id = :id", {"id": second["id"]}
        )
        owner = _owner(api_client)

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert set(body) == RESPONSE_FIELDS
        assert body["service_id"] == bookable["service_id"]
        assert body["location_id"] == bookable["location_id"]
        assert body["start"] == "2026-12-11T14:00:00"
        assert body["duration_minutes"] == 120
        assert body["price"] == 8200
        assert body["comment"] == "Хочу керамику"

        activity = query_db(f"SELECT * FROM activities WHERE id = '{body['activity_id']}'")[0]
        assert (
            activity["is_private"], activity["capacity"], activity["duration"]
        ) == (1, 1, 120)
        assert activity["master_id"] == second["id"]
        assert activity["comment"] is None and activity["record_info"] is None

        record = query_db(f"SELECT * FROM records WHERE id = '{body['record_id']}'")[0]
        assert (
            record["client_id"], record["seats"], record["notify"], record["source"]
        ) == (owner["card_id"], 1, 0, "site")
        assert record["comment"] == "Хочу керамику"
        assert record["custom_price"] is None

        visits = query_db(f"SELECT * FROM visits WHERE record_id = '{body['record_id']}'")
        assert len(visits) == 1
        assert (
            visits[0]["tariff_id"], visits[0]["price"], visits[0]["status"]
        ) == (bookable["tariff_id"], 8200, "waiting")
        visitor = query_db(
            "SELECT v.name, v.client_id FROM visitors v"
            f" JOIN visits vs ON vs.visitor_id = v.id WHERE vs.record_id = '{body['record_id']}'"
        )
        assert [(row["name"], row["client_id"]) for row in visitor] == [
            ("Анна Клиент", owner["card_id"])
        ]

        journal = query_db(
            "SELECT entity, action, entity_id, user_id, user_role FROM audit_logs"
            f" WHERE entity_id IN ('{body['activity_id']}', '{body['record_id']}')"
            " ORDER BY rowid"
        )
        assert [tuple(row.values()) for row in journal] == [
            ("activities", "create", body["activity_id"], owner["id"], None),
            ("records", "create", body["record_id"], owner["id"], None),
        ]

    def test_stub_card_name_leaves_the_visit_without_a_name(
        self, api_client, bookable, owner
    ) -> None:
        query_db_params(
            "UPDATE clients SET name = 'Гость' WHERE id = :id", {"id": owner["card_id"]}
        )

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text
        record_id = resp.json()["record_id"]
        visits = query_db(f"SELECT visitor_id FROM visits WHERE record_id = '{record_id}'")
        assert [row["visitor_id"] for row in visits] == [None]

    def test_comment_is_optional(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json={k: v for k, v in _payload(bookable).items() if k != "comment"})

        assert resp.status_code == 201, resp.text
        assert resp.json()["comment"] is None

    def test_lead_boundary_exactly_two_hours_passes(self, api_client, bookable, owner) -> None:
        boundary = (NOW + timedelta(minutes=120)).isoformat()

        resp = api_client.post(URL, json=_payload(bookable, start=boundary))

        assert resp.status_code == 201, resp.text

    def test_publishes_the_schedule_signal(self, api_client, bookable, owner, monkeypatch) -> None:
        from src.events.hub import hub

        published: list[set[str]] = []
        monkeypatch.setattr(
            hub, "publish", lambda entities, origin=None: published.append(set(entities))
        )

        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        marks = set().union(*published)
        assert {"activities", "records", "visits"} <= marks


# ─── US-2: refusals — one answer per rule ─────────────────────────────────────


class TestRefusals:
    def test_unknown_service(self, api_client, bookable, owner) -> None:
        assert _refusal(api_client, bookable, service_id=str(uuid4())) == (
            422, ErrorCode.SERVICE_NOT_BOOKABLE.value,
        )

    def test_hidden_service(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE services SET is_public = 0 WHERE id = :id",
            {"id": bookable["service_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_archived_service(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE services SET is_active = 0 WHERE id = :id",
            {"id": bookable["service_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_service_without_an_individual_tariff(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE tariffs SET tariff_type = 'group' WHERE id = :id",
            {"id": bookable["tariff_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.SERVICE_NOT_BOOKABLE.value)

    def test_hidden_location(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE locations SET is_public = 0 WHERE id = :id",
            {"id": bookable["location_id"]},
        )
        assert _refusal(api_client, bookable) == (422, ErrorCode.LOCATION_NOT_BOOKABLE.value)

    def test_art_point_location_is_not_bookable(self, api_client, bookable, owner) -> None:
        query_db_params(
            "UPDATE locations SET kind='art_point' WHERE id=:id",
            {"id": bookable["location_id"]},
        )
        before_records = _count("records")
        resp = api_client.post(URL, json=_payload(bookable))
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.LOCATION_NOT_BOOKABLE.value
        assert _count("records") == before_records

    def test_unknown_location(self, api_client, bookable, owner) -> None:
        assert _refusal(api_client, bookable, location_id=str(uuid4())) == (
            422, ErrorCode.LOCATION_NOT_BOOKABLE.value,
        )

    def test_start_off_the_grid(self, api_client, bookable, owner) -> None:
        start = START.replace(minute=10).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_with_seconds(self, api_client, bookable, owner) -> None:
        start = START.replace(second=30).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_before_the_working_day(self, api_client, bookable, owner) -> None:
        start = START.replace(hour=10).isoformat()
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_end_after_the_working_day(self, api_client, bookable, owner) -> None:
        start = START.replace(hour=20).isoformat()  # 20:00 + 120 min = 22:00
        assert _refusal(api_client, bookable, start=start) == (
            422, ErrorCode.BOOKING_TIME_INVALID.value,
        )

    def test_start_inside_the_lead(self, api_client, bookable, owner) -> None:
        start = (NOW + timedelta(minutes=90)).isoformat()  # 13:30 — on the grid
        resp = api_client.post(URL, json=_payload(bookable, start=start))
        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == ErrorCode.BOOKING_TIME_INVALID.value
        # GH #765 regression pin: the individual branch keeps the COMMON
        # static text — the #765 dynamic lead-window phrase must not leak
        # into the #761 refusal.
        assert detail["message"] == ERROR_MESSAGES[ErrorCode.BOOKING_TIME_INVALID]

    def test_no_active_master(self, api_client, bookable, owner) -> None:
        query_db_params("UPDATE masters SET is_active = 0")
        assert _refusal(api_client, bookable) == (422, ErrorCode.MASTER_UNAVAILABLE.value)


# ─── US-3: repeat and busy studio ─────────────────────────────────────────────


class TestRepeatAndBusy:
    def test_second_identical_request_is_a_duplicate(
        self, api_client, bookable, owner
    ) -> None:
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value
        assert _count("activities") == 1

    def test_repeat_is_checked_before_the_busy_rule(self, api_client, bookable, create_location) -> None:
        """The repeat overlaps its own first activity — the answer names the
        repeat, not the busy studio; and the repeat counts in any studio."""
        # The second studio is staff data: built BEFORE _owner wipes the jar.
        other = create_location()
        _owner(api_client)

        assert api_client.post(URL, json=_payload(bookable)).status_code == 201

        same_studio = api_client.post(URL, json=_payload(bookable))
        other_studio = api_client.post(URL, json=_payload(bookable, location_id=other["id"]))

        assert same_studio.status_code == 409
        assert same_studio.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value
        assert other_studio.status_code == 409
        assert other_studio.json()["detail"]["code"] == ErrorCode.BOOKING_DUPLICATE.value

    def test_another_client_gets_the_busy_studio(
        self, api_client, bookable
    ) -> None:
        owner = _owner(api_client)
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201
        second = _owner(api_client, phone="+79995557703")

        resp = api_client.post(URL, json=_payload(bookable))

        assert second["card_id"] != owner["card_id"]
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == ErrorCode.BOOKING_LOCATION_BUSY.value

    def test_cancelled_first_record_frees_the_repeat_rule(
        self, api_client, bookable, create_location
    ) -> None:
        # The second studio is staff data: built BEFORE _owner wipes the jar.
        other = create_location()
        _owner(api_client)

        first = api_client.post(URL, json=_payload(bookable))
        assert first.status_code == 201
        query_db_params(
            "UPDATE records SET status = 'cancelled' WHERE id = :id",
            {"id": first.json()["record_id"]},
        )

        # The first private activity still occupies its studio…
        same = api_client.post(URL, json=_payload(bookable))
        assert same.status_code == 409
        assert same.json()["detail"]["code"] == ErrorCode.BOOKING_LOCATION_BUSY.value
        # …while in another studio the repeat rule no longer blocks.
        assert api_client.post(
            URL, json=_payload(bookable, location_id=other["id"])
        ).status_code == 201

    def test_group_activity_without_records_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"], start=START, duration=90, capacity=8
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_private_activity_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"], start=START.replace(minute=30),
            duration=60, capacity=1, is_private=True,
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_activity_from_the_previous_day_makes_the_studio_busy(
        self, api_client, bookable, create_activity
    ) -> None:
        """Overnight: 23:00 + 16 h ends at 15:00 of the booking day."""
        late = START.replace(day=10, hour=23)
        create_activity(
            location_id=bookable["location_id"], start=late, duration=16 * 60, capacity=8
        )
        _owner(api_client)
        assert _refusal(api_client, bookable) == (409, ErrorCode.BOOKING_LOCATION_BUSY.value)

    def test_touching_activities_do_not_block(
        self, api_client, bookable, create_activity
    ) -> None:
        create_activity(
            location_id=bookable["location_id"],
            start=START - timedelta(minutes=120), duration=120, capacity=8,
        )
        create_activity(
            location_id=bookable["location_id"],
            start=START + timedelta(minutes=120), duration=90, capacity=8,
        )
        _owner(api_client)

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 201, resp.text


# ─── US-4: one transaction, guards, wire ──────────────────────────────────────


class TestAtomicity:
    def test_failure_after_the_activity_leaves_no_rows(
        self, app, api_client, bookable, owner, monkeypatch
    ) -> None:
        import src.usecases.my_booking as my_booking

        async def _boom(*args, **kwargs):
            raise RuntimeError("the record step failed")

        monkeypatch.setattr(my_booking, "add_record", _boom)

        # The catch-all handler's 500 JSON is visible only to a client that
        # does not re-raise server exceptions (test_error_handlers idiom).
        raw = TestClient(app, raise_server_exceptions=False)
        raw.cookies.update(api_client.cookies)

        audit_before = _count("audit_logs")
        resp = raw.post(URL, json=_payload(bookable))

        assert resp.status_code == 500
        assert resp.json()["detail"]["code"] == ErrorCode.INTERNAL_ERROR.value
        assert _count("activities") == 0 and _count("records") == 0
        assert _count("audit_logs") == audit_before
        key = f"mybook:individual:{owner['id']}"
        assert key not in service_module._FAILURE_COUNTERS

    def test_activity_goes_through_the_staff_schema(
        self, app, api_client, bookable, owner, monkeypatch
    ) -> None:
        """The same required fields and checks as the staff route: the wire
        schema stands on the path — its failure leaves no rows."""
        import src.usecases.my_booking as my_booking

        class _Rejecting(ActivityCreate):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                raise ValueError("the schema said no")

        monkeypatch.setattr(my_booking, "ActivityCreate", _Rejecting)

        # Same idiom: the 500 response, not the re-raised exception.
        raw = TestClient(app, raise_server_exceptions=False)
        raw.cookies.update(api_client.cookies)

        resp = raw.post(URL, json=_payload(bookable))

        assert resp.status_code == 500
        assert _count("activities") == 0 and _count("records") == 0


class TestGuards:
    def test_no_session_401(self, api_client, bookable) -> None:
        api_client.cookies.clear()
        assert api_client.post(URL, json=_payload(bookable)).status_code == 401

    def test_staff_session_is_not_accepted_401(self, api_client, bookable) -> None:
        # api_client carries the admin session only.
        assert api_client.post(URL, json=_payload(bookable)).status_code == 401

    def test_cross_site_sec_fetch_403(self, api_client, bookable, owner) -> None:
        resp = api_client.post(
            URL, json=_payload(bookable), headers={"Sec-Fetch-Site": "cross-site"}
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_foreign_origin_403(self, api_client, bookable, owner) -> None:
        resp = api_client.post(
            URL, json=_payload(bookable), headers={"Origin": "https://evil.example"}
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value


class TestWire:
    def test_extra_field_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, master_id="m1"))
        assert resp.status_code == 422

    def test_start_with_a_zone_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, start="2026-12-11T14:00:00+03:00"))
        assert resp.status_code == 422

    def test_malformed_id_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, service_id="not-a-uuid"))
        assert resp.status_code == 422

    def test_11th_success_is_429_and_counters_stay_separate(
        self, api_client, bookable, owner
    ) -> None:
        key = f"mybook:individual:{owner['id']}"
        service_module._FAILURE_COUNTERS[key] = (10, utc_now())

        resp = api_client.post(URL, json=_payload(bookable))

        assert resp.status_code == 429
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert "retry-after" in {h.lower() for h in resp.headers}
        assert _count("activities") == 0

        service_module._FAILURE_COUNTERS.clear()
        assert api_client.post(URL, json=_payload(bookable)).status_code == 201
        assert service_module._FAILURE_COUNTERS[key][0] == 1
        neighbours = [k for k in service_module._FAILURE_COUNTERS if not k.startswith("mybook:individual:")]
        assert neighbours == []


# ─── GH #832: the additional guests ───────────────────────────────────────────


def _group_tariff(service_id: str, price: int, audience: str) -> str:
    """An active group tariff of the service («Взрослый»/«Детский»)."""
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, tariff_type, audience,"
        " is_active, created_at, updated_at) VALUES"
        " (:id, :svc, :title, :price, 'group', :aud, 1,"
        " datetime('now'), datetime('now'))",
        {
            "id": tariff_id,
            "svc": service_id,
            "title": "Взрослый" if audience == "adult" else "Детский",
            "price": price,
            "aud": audience,
        },
    )
    return tariff_id


class TestAdditionalGuests:
    def test_extras_ride_the_group_tariffs(self, api_client, bookable, owner) -> None:
        adult = _group_tariff(bookable["service_id"], 3500, "adult")
        kid = _group_tariff(bookable["service_id"], 2500, "kid")

        resp = api_client.post(
            URL, json=_payload(bookable, additional_adults=2, additional_kids=1)
        )

        assert resp.status_code == 201, resp.text
        body = resp.json()
        # 8200 (individual) + 2×3500 (adults) + 1×2500 (kid)
        assert body["price"] == 17700
        activity = query_db(
            f"SELECT capacity FROM activities WHERE id = '{body['activity_id']}'"
        )[0]
        assert activity["capacity"] == 4
        record = query_db(
            f"SELECT seats FROM records WHERE id = '{body['record_id']}'"
        )[0]
        assert record["seats"] == 4
        visit_rows = query_db(
            f"SELECT tariff_id, price FROM visits WHERE record_id = '{body['record_id']}'"
        )
        assert sorted(row["price"] for row in visit_rows) == [2500, 3500, 3500, 8200]
        assert {row["tariff_id"] for row in visit_rows} == {
            bookable["tariff_id"],
            adult,
            kid,
        }

    def test_shared_group_tariff_covers_adult_extras(self, api_client, bookable, owner) -> None:
        shared = _group_tariff(bookable["service_id"], 3500, "all")
        options = api_client.get("/api/v1/public/individual-booking-options")
        assert options.status_code == 200
        service = next(
            item for item in options.json()["services"] if item["service_id"] == bookable["service_id"]
        )
        assert service["adult_tariff"] == {"id": shared, "price": 3500}
        assert service["kid_tariff"] is None

        response = api_client.post(URL, json=_payload(bookable, additional_adults=1))
        assert response.status_code == 201, response.text
        assert response.json()["price"] == 8200 + 3500

    def test_capacity_is_the_ceiling_and_boundary_passes(
        self, api_client, bookable, owner
    ) -> None:
        _group_tariff(bookable["service_id"], 3500, "adult")
        _group_tariff(bookable["service_id"], 2500, "kid")
        # The fixture studio holds 20: 1 + 19 extras = 20 passes.
        resp = api_client.post(
            URL, json=_payload(bookable, additional_adults=19)
        )
        assert resp.status_code == 201, resp.text
        assert query_db(
            f"SELECT capacity FROM activities WHERE id = '{resp.json()['activity_id']}'"
        )[0]["capacity"] == 20
        # One more guest over the ceiling — the plain refusal, nothing written.
        status, code = _refusal(api_client, bookable, additional_adults=99)
        assert (status, code) == (422, ErrorCode.BOOKING_TOO_MANY_GUESTS)

    def test_a_guest_kind_without_a_group_tariff_is_refused(
        self, api_client, bookable, owner
    ) -> None:
        # No group tariffs at all — the kids' extras cannot be hosted.
        status, code = _refusal(api_client, bookable, additional_kids=1)
        assert (status, code) == (422, ErrorCode.SERVICE_NOT_BOOKABLE)

    def test_negative_counts_are_a_plain_422(self, api_client, bookable, owner) -> None:
        resp = api_client.post(URL, json=_payload(bookable, additional_adults=-1))
        assert resp.status_code == 422
