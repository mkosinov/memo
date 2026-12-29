"""GH #499 (spec §5) — client booking: POST /api/v1/my/client/records contract.

Path moved from ``/api/v1/my/records`` to the client branch
``/api/v1/my/client/*`` by ADR-015 (#584); the contract itself is
unchanged.

The session-based branch of the record-creation scenario: the owner comes
ONLY from the client session (``require_client_session`` → the account's
``client_id``), visit prices are computed SERVER-side from the service's
tariffs (one query), and the wire carries no privileged fields
(``MyRecordCreate`` is ``extra="forbid"`` — no ``client_id``/``visitor_id``/
``price``/``custom_price``/``notify``/``status``).

Covered (spec §6 US-1/US-2/US-3/US-6):
- happy path: owner from session, prices from tariffs, anonymous visits,
  response ``{id, activity_id, start, comment, visits[{name, age,
  tariff_id, price}]}`` — no service fields;
- tariff-free service: price 0, no ``tariff_id`` needed (US-2);
- refusals: 401 (no/foreign session), 403 (Sec-Fetch-Site / Origin lines),
  404 (activity), 409 (capacity), 422 (PHONE_INVALID / TARIFF_REQUIRED /
  TARIFF_NOT_FOUND / extra fields / visits 1..20), 429 (anti-spam);
- anti-spam counters: 20 records / 40 visits per account per 15 min,
  registered only on success, isolated per account.

Spec: docs/specs/2026-10-20-web-client-auth-booking-design.md §5
Domain rules: docs/domain-rules/records.md («Business Logic → Backend»,
session-based branch), docs/domain-rules/auth.md («Клиентская
аутентификация (#499)», «CSRF Posture»)
"""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta

import pytest

from src.core.config import settings
from src.errors import ERROR_MESSAGES, ErrorCode
from src.util.utc import utc_now
from tests.conftest import (
    ADMIN_PASSWORD,
    ADMIN_PHONE,
    FROZEN_BUSINESS_NOW,
    insert_user,
    query_db,
    query_db_params,
)

pytestmark = pytest.mark.api

CLIENT_PHONE = "+79995557701"
MY_RECORDS_URL = "/api/v1/my/client/records"
PUBLIC_ACTIVITIES_URL = "/api/v1/public/activities"
#: Explicit date window covering the frozen day (the public route's
#: default ``date_from`` — real «today» — has nothing to do with the
#: frozen 2030 clock; the Task 1 suite's ``_WINDOW`` pattern).
_PUBLIC_WINDOW = {"date_from": "2030-06-15", "date_to": "2030-06-15"}


# ─── helpers (conftest direct-SQL pattern, test_client_session_api) ────────────


def _insert_tariff(service_id: str, title: str, price: int) -> str:
    """Direct-SQL tariff row → id (no tariff API exists; sample_tariff pattern)."""
    tariff_id = f"tariff-{secrets.token_hex(8)}"
    query_db_params(
        "INSERT INTO tariffs (id, service_id, title, price, is_active, "
        "created_at, updated_at) "
        "VALUES (:id, :svc, :title, :price, 1, datetime('now'), datetime('now'))",
        {"id": tariff_id, "svc": service_id, "title": title, "price": price},
    )
    return tariff_id


def _client_card(phone: str) -> str:
    """Active client card with this phone → id."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, 1, datetime('now'), datetime('now'))",
        {"id": card_id, "name": "Анна Клиент", "phone": phone},
    )
    return card_id


def _owner(api_client, phone: str = CLIENT_PHONE) -> dict:
    """Client account + linked card + live client session on the jar."""
    card_id = _client_card(phone)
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


def _record_rows(record_id: str) -> list[dict]:
    return query_db(f"SELECT * FROM records WHERE id = '{record_id}'")


def _visit_rows(record_id: str) -> list[dict]:
    return query_db(
        f"SELECT * FROM visits WHERE record_id = '{record_id}' "
        f"ORDER BY created_at, id"
    )


# ─── fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_my_booking_counters():
    """Isolate the module-level in-memory counter store between tests."""
    from src.auth import service as service_module

    service_module._FAILURE_COUNTERS.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()


@pytest.fixture
def pinned_origins(monkeypatch):
    """A concrete CORS list (tests must not depend on the env file's list)."""
    from src.core.config import settings

    monkeypatch.setattr(settings, "CORS_ORIGINS", ["http://localhost:3000"])


@pytest.fixture
def tariff_activity(create_activity) -> dict:
    """Activity whose service carries two tariffs."""
    activity = create_activity()
    activity["tariff_adult"] = _insert_tariff(activity["service_id"], "Взрослый", 3500)
    activity["tariff_kid"] = _insert_tariff(activity["service_id"], "Детский", 2500)
    return activity


@pytest.fixture
def free_activity(create_activity) -> dict:
    """Activity whose service has NO tariffs («Стоимость уточняется»)."""
    return create_activity()


def _booking_payload(activity: dict, **overrides) -> dict:
    payload = {
        "activity_id": activity["id"],
        "phone": CLIENT_PHONE,
        "comment": "Хочу на мастер-класс",
        "visits": [
            {"name": "Анна", "age": 30, "tariff_id": activity["tariff_adult"]},
            {"tariff_id": activity["tariff_kid"]},
        ],
        **overrides,
    }
    return payload


# ─── US-1: happy path — owner from session, prices from tariffs ────────────────


class TestHappyPath:
    def test_full_contract(self, api_client, tariff_activity) -> None:
        owner = _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))
        assert resp.status_code == 201, resp.text
        body = resp.json()

        # Response shape: exactly the spec §5 fields, nothing service-level.
        assert set(body) == {"id", "activity_id", "start", "comment", "visits"}
        assert body["activity_id"] == tariff_activity["id"]
        assert body["comment"] == "Хочу на мастер-класс"
        for visit in body["visits"]:
            assert set(visit) == {"name", "age", "tariff_id", "price"}

        # `start` — the activity's date, identical to the created activity's
        # start. The staff GET /activities/{id} is guarded since GH #600 (a
        # client-session jar gets 401), so the factory response — the same
        # API serialization — is the reference value.
        assert body["start"] == tariff_activity["start"]

        # Named + anonymous visits, prices from the tariffs.
        by_tariff = {v["tariff_id"]: v for v in body["visits"]}
        adult = by_tariff[tariff_activity["tariff_adult"]]
        kid = by_tariff[tariff_activity["tariff_kid"]]
        assert adult == {"name": "Анна", "age": 30,
                         "tariff_id": tariff_activity["tariff_adult"], "price": 3500}
        assert kid == {"name": None, "age": None,
                       "tariff_id": tariff_activity["tariff_kid"], "price": 2500}

        # DB: the owner is the session's card; seats/status derived.
        rows = _record_rows(body["id"])
        assert len(rows) == 1
        assert rows[0]["client_id"] == owner["card_id"]
        assert rows[0]["seats"] == 2
        assert rows[0]["status"] == "waiting"
        assert rows[0]["notify"] == 0, "client branch never opts into mailings"

        visits = _visit_rows(body["id"])
        assert len(visits) == 2
        prices = {v["tariff_id"]: v["price"] for v in visits}
        assert prices == {
            tariff_activity["tariff_adult"]: 3500,
            tariff_activity["tariff_kid"]: 2500,
        }

        # Visitor resolution: named → find-or-create under the OWNER card;
        # anonymous → visitor_id NULL (existing semantics).
        visitors = query_db(
            f"SELECT * FROM visitors WHERE client_id = '{owner['card_id']}'"
        )
        assert len(visitors) == 1
        assert visitors[0]["name"] == "Анна"
        assert visitors[0]["age"] == 30
        assert any(v["visitor_id"] is None for v in visits)

    def test_record_source_is_site(self, api_client, tariff_activity) -> None:
        """GH #761: a client-branch record carries ``source = "site"``."""
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))
        assert resp.status_code == 201, resp.text

        rows = _record_rows(resp.json()["id"])
        assert rows[0]["source"] == "site"

    def test_comment_optional_defaults_null(self, api_client, tariff_activity) -> None:
        _owner(api_client)
        payload = _booking_payload(tariff_activity)
        del payload["comment"]

        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 201, resp.text
        assert resp.json()["comment"] is None

    def test_single_anonymous_visit_allowed(
        self, api_client, tariff_activity,
    ) -> None:
        """US-1 minimal shape: one anonymous seat on a tariff counter."""
        _owner(api_client)
        payload = _booking_payload(
            tariff_activity,
            visits=[{"tariff_id": tariff_activity["tariff_adult"]}],
        )
        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 201, resp.text
        assert resp.json()["visits"] == [{
            "name": None, "age": None,
            "tariff_id": tariff_activity["tariff_adult"], "price": 3500,
        }]


# ─── US-2: tariff-free service — price 0, no tariff_id needed ──────────────────


class TestTariffFreeService:
    def test_no_tariffs_price_zero(self, api_client, free_activity) -> None:
        _owner(api_client)
        payload = {
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}, {"name": "Борис", "age": 8}],
        }

        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert {v["price"] for v in body["visits"]} == {0}
        assert all(v["tariff_id"] is None for v in body["visits"])

        rows = _visit_rows(body["id"])
        assert {v["price"] for v in rows} == {0}

    def test_paid_service_requires_tariff(
        self, api_client, tariff_activity,
    ) -> None:
        """A service WITH tariffs: a visit without tariff_id → 422
        TARIFF_REQUIRED (zero price of a paid service is unreachable)."""
        _owner(api_client)
        payload = _booking_payload(
            tariff_activity,
            visits=[{"name": "Анна"}, {"tariff_id": tariff_activity["tariff_kid"]}],
        )

        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.TARIFF_REQUIRED.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_foreign_tariff_rejected(
        self, api_client, tariff_activity, create_activity,
    ) -> None:
        """A tariff of ANOTHER service → 422 TARIFF_NOT_FOUND."""
        # The other activity must be built BEFORE _owner wipes the admin
        # jar (create_activity rides the staff session).
        other = create_activity()
        _owner(api_client)
        foreign = _insert_tariff(other["service_id"], "Чужой", 999)

        payload = _booking_payload(tariff_activity, visits=[{"tariff_id": foreign}])
        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.TARIFF_NOT_FOUND.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_tariff_on_tariff_free_service_rejected(
        self, api_client, tariff_activity, free_activity,
    ) -> None:
        """A tariff-free service + a tariff_id (any tariff is foreign to it)
        → 422 TARIFF_NOT_FOUND — price 0 is the only reachable price."""
        _owner(api_client)
        payload = {
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{"tariff_id": tariff_activity["tariff_adult"]}],
        }
        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.TARIFF_NOT_FOUND.value


# ─── guards: session, Sec-Fetch-Site, Origin (CSRF Posture) ────────────────────


class TestGuards:
    @pytest.mark.parametrize("with_tariff", [True, False])
    def test_all_hidden_tariffs_block_public_booking(
        self, api_client, tariff_activity, with_tariff,
    ) -> None:
        _owner(api_client)
        query_db_params(
            "UPDATE tariffs SET show_in_web = 0 WHERE service_id = :service",
            {"service": tariff_activity["service_id"]},
        )
        visit = {"tariff_id": tariff_activity["tariff_adult"]} if with_tariff else {}
        resp = api_client.post(
            MY_RECORDS_URL, json=_booking_payload(tariff_activity, visits=[visit]),
        )
        assert resp.status_code == 422, resp.text
        code = ErrorCode.TARIFF_NOT_FOUND if with_tariff else ErrorCode.TARIFF_REQUIRED
        assert resp.json()["detail"]["code"] == code.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_no_cookie_401(self, api_client, tariff_activity) -> None:
        api_client.cookies.clear()
        resp = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_staff_session_not_accepted_401(
        self, api_client, tariff_activity,
    ) -> None:
        """The jar holds a LIVE staff ``memo_staff_session`` — the client
        resolver reads only ``memo_client_session`` → 401."""
        resp = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_cross_site_sec_fetch_403(self, api_client, tariff_activity) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL,
            json=_booking_payload(tariff_activity),
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_same_site_sec_fetch_passes(
        self, api_client, tariff_activity,
    ) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL,
            json=_booking_payload(tariff_activity),
            headers={"Sec-Fetch-Site": "same-origin"},
        )
        assert resp.status_code == 201, resp.text

    def test_foreign_origin_403(
        self, api_client, tariff_activity, pinned_origins,
    ) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL,
            json=_booking_payload(tariff_activity),
            headers={"Origin": "https://evil.example"},
        )
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_listed_origin_accepted(
        self, api_client, tariff_activity, pinned_origins,
    ) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL,
            json=_booking_payload(tariff_activity),
            headers={"Origin": "http://localhost:3000"},
        )
        assert resp.status_code == 201, resp.text


# ─── US-6: schema strictness — extra fields, bounds, phone ─────────────────────


class TestSchemaRejections:
    @pytest.mark.parametrize("field", [
        "client_id", "custom_price", "notify", "status", "price",
    ])
    def test_forbidden_top_level_fields(
        self, api_client, tariff_activity, field: str,
    ) -> None:
        """The wire never carries privileged record fields — extra=forbid."""
        _owner(api_client)
        payload = _booking_payload(tariff_activity)
        payload[field] = "whatever" if field != "notify" else True

        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.VALIDATION_ERROR.value

    @pytest.mark.parametrize("field", [
        "visitor_id", "price", "custom_price", "status",
    ])
    def test_forbidden_visit_fields(
        self, api_client, tariff_activity, field: str,
    ) -> None:
        _owner(api_client)
        payload = _booking_payload(tariff_activity)
        payload["visits"][0][field] = "x"

        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.VALIDATION_ERROR.value

    def test_empty_visits_422(self, api_client, tariff_activity) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL, json=_booking_payload(tariff_activity, visits=[]),
        )
        assert resp.status_code == 422

    def test_over_20_visits_422(self, api_client, tariff_activity) -> None:
        _owner(api_client)
        visits = [{"tariff_id": tariff_activity["tariff_kid"]}] * 21
        resp = api_client.post(
            MY_RECORDS_URL, json=_booking_payload(tariff_activity, visits=visits),
        )
        assert resp.status_code == 422

    def test_phone_missing_422(self, api_client, tariff_activity) -> None:
        _owner(api_client)
        payload = _booking_payload(tariff_activity)
        del payload["phone"]
        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 422

    @pytest.mark.parametrize("phone", ["   ", "9" * 21])
    def test_phone_invalid_domain_code(
        self, api_client, tariff_activity, phone: str,
    ) -> None:
        _owner(api_client)
        resp = api_client.post(
            MY_RECORDS_URL, json=_booking_payload(tariff_activity, phone=phone),
        )
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.PHONE_INVALID.value

    def test_activity_id_missing_422(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.post(MY_RECORDS_URL, json={"phone": CLIENT_PHONE, "visits": [{}]})
        assert resp.status_code == 422


# ─── inherited scenario checks: 404 activity, 409 capacity ─────────────────────


class TestScenarioChecks:
    def test_missing_activity_404(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": "00000000-0000-0000-0000-000000000000",
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 404
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_NOT_FOUND.value

    def test_capacity_exceeded_409(
        self, api_client, create_activity,
    ) -> None:
        activity = create_activity(capacity=1)
        activity["tariff_adult"] = _insert_tariff(activity["service_id"], "Взрослый", 3500)
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [
                {"tariff_id": activity["tariff_adult"]},
                {"tariff_id": activity["tariff_adult"]},
            ],
        })
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_AT_CAPACITY.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0


# ─── GH #765: отказ групповой записи в окне запаса (сторона записи) ────────────

#: Default ``SITE_BOOKING_LEAD_MINUTES`` (settings; .env.test doesn't
#: override it) — the window every case below is measured against.
LEAD_MINUTES = 120


class TestLeadWindowRefusal:
    """GH #765: пустое групповое занятие внутри окна запаса закрыто для
    онлайн-записи; начавшееся не записывается никогда (даже с записями);
    занятие с активной записью записывается вплоть до момента старта.

    «Сейчас» сценария заморожено общей фикстурой задачи 1 — целевой
    модуль ``src.usecases.my_booking`` (туда ``business_now``
    импортирован). Порядок проверок сценария: 404-проба → временные
    отказы → тарифы → вместимость. Все start'ы — наивные времена ТОГО ЖЕ
    циферблата, что и замороженное «сейчас» (канон ``activity.start``).
    """

    @pytest.fixture
    def frozen(self, freeze_business_now) -> datetime:
        """Замороженное «сейчас» сценария записи (один вызов на запрос)."""
        return freeze_business_now("src.usecases.my_booking", FROZEN_BUSINESS_NOW)

    @staticmethod
    def _at(minutes: int) -> datetime:
        """Наивный start через ``minutes`` от замороженного «сейчас»."""
        return FROZEN_BUSINESS_NOW + timedelta(minutes=minutes)

    @staticmethod
    def _book(api_client, activity: dict):
        """Минимальная запись на тарифно-свободное занятие (visits [{}])."""
        return api_client.post(MY_RECORDS_URL, json={
            "activity_id": activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })

    def test_empty_in_window_422_dynamic_body(
        self, api_client, create_activity, frozen,
    ) -> None:
        """Пустое занятие в окне → 422 BOOKING_TOO_LATE. Тело отказа —
        фактический контракт (из него выводится e2e-мок задачи 5):
        конверт ``detail`` {code, message}, код BOOKING_TOO_LATE,
        динамический текст из настроенного запаса («...менее 2 часов»
        при запасе 120) — не статичная заглушка словаря."""
        soon_empty = create_activity(start=self._at(90))
        _owner(api_client)

        resp = self._book(api_client, soon_empty)

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == {
            "code": ErrorCode.BOOKING_TOO_LATE.value,
            "message": "До начала занятия осталось менее 2 часов",
        }
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_started_422_booking_time_invalid_even_with_records(
        self, api_client, create_activity, create_record, frozen,
    ) -> None:
        """Начавшееся (start < сейчас) не записывается даже с активной
        записью («навсегда после начала»): 422 BOOKING_TIME_INVALID с
        общим статичным текстом — не динамической фразой окна."""
        past_booked = create_activity(start=self._at(-5))
        create_record(activity_id=past_booked["id"])
        _owner(api_client)
        before = query_db("SELECT COUNT(*) AS n FROM records")[0]["n"]

        resp = self._book(api_client, past_booked)

        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == ErrorCode.BOOKING_TIME_INVALID.value
        assert detail["message"] == ERROR_MESSAGES[ErrorCode.BOOKING_TIME_INVALID]
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == before

    def test_start_moment_empty_422_booking_too_late(
        self, api_client, create_activity, frozen,
    ) -> None:
        """Момент старта (start == сейчас) пустого занятия — ещё не
        началось, но окно: 422 BOOKING_TOO_LATE."""
        at_start = create_activity(start=self._at(0))
        _owner(api_client)

        resp = self._book(api_client, at_start)

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.BOOKING_TOO_LATE.value

    def test_start_moment_with_active_record_201(
        self, api_client, create_activity, create_record, frozen,
    ) -> None:
        """Момент старта занятия С активной записью — записывается
        («можно записывать вплоть до начала» включительно)."""
        at_start = create_activity(start=self._at(0))
        create_record(activity_id=at_start["id"])
        _owner(api_client)

        resp = self._book(api_client, at_start)

        assert resp.status_code == 201, resp.text

    def test_in_window_with_active_record_201(
        self, api_client, create_activity, create_record, frozen,
    ) -> None:
        """Занятие с активной записью в окне записывается — оно
        состоится."""
        soon = create_activity(start=self._at(90))
        create_record(activity_id=soon["id"])
        _owner(api_client)

        resp = self._book(api_client, soon)

        assert resp.status_code == 201, resp.text

    def test_in_window_with_active_record_at_capacity_409(
        self, api_client, create_activity, create_record, frozen,
    ) -> None:
        """Занятие с активной записью в окне при заполненной
        вместимости → прежний отказ вместимости 409 (без изменений)."""
        soon = create_activity(start=self._at(90), capacity=1)
        create_record(activity_id=soon["id"])  # единственное место занято
        _owner(api_client)

        resp = self._book(api_client, soon)

        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_AT_CAPACITY.value

    def test_boundary_start_now_plus_lead_201(
        self, api_client, create_activity, frozen,
    ) -> None:
        """Каноническая граница стороны записи: start == сейчас + запас
        (120-я минута) — записывается (граница включена, как в #761)."""
        boundary = create_activity(start=self._at(LEAD_MINUTES))
        _owner(api_client)

        resp = self._book(api_client, boundary)

        assert resp.status_code == 201, resp.text

    def test_us6_revival_cycle_booking_side(
        self, api_client, create_activity, frozen, login_as,
    ) -> None:
        """US-6, сторона записи: пустое в окне → 422 → запись админа
        возрождает занятие → 201 → все записи отменены → снова 422."""
        soon = create_activity(start=self._at(90))
        _owner(api_client)

        first = self._book(api_client, soon)
        assert first.status_code == 422, first.text
        assert first.json()["detail"]["code"] == ErrorCode.BOOKING_TOO_LATE.value

        # запись админа (админский путь вне правила #765) возрождает
        admin = login_as(ADMIN_PHONE, ADMIN_PASSWORD)
        revived = admin.post("/api/v1/records", json={
            "activity_id": soon["id"],
            "phone": "+79990001199",
            "visits": [{"name": "Гость", "price": 3500, "status": "waiting"}],
        })
        assert revived.status_code == 201, revived.text
        record_id = revived.json()["id"]

        second = self._book(api_client, soon)
        assert second.status_code == 201, second.text
        client_record_id = second.json()["id"]

        # ВСЕ записи отменены — и админская, и собственная запись
        # клиента из шага 201 → активных не осталось → пустое → отказ
        for rid in (record_id, client_record_id):
            cancelled = admin.patch(
                f"/api/v1/records/{rid}",
                json={"visits": [{"name": "Гость", "price": 3500, "status": "cancelled"}]},
            )
            assert cancelled.status_code == 200, cancelled.text

        third = self._book(api_client, soon)
        assert third.status_code == 422, third.text
        assert third.json()["detail"]["code"] == ErrorCode.BOOKING_TOO_LATE.value

    def test_cross_side_single_emptiness_criterion(
        self, api_client, create_activity, create_record,
        freeze_business_now, frozen,
    ) -> None:
        """Согласованность сторон (именованный тест): ОДИН критерий
        пустоты. Занятие, скрытое списком (пустое в окне), отвергается
        записью с BOOKING_TOO_LATE; видимое (с активной записью в окне)
        — записывается 201. Обе стороны — через публичный API."""
        freeze_business_now("src.services.activity", FROZEN_BUSINESS_NOW)
        hidden = create_activity(start=self._at(90))
        visible = create_activity(start=self._at(90))
        create_record(activity_id=visible["id"])
        _owner(api_client)

        listed_hidden = api_client.get(PUBLIC_ACTIVITIES_URL, params={
            **_PUBLIC_WINDOW, "id": hidden["id"],
        })
        assert listed_hidden.status_code == 200, listed_hidden.text
        assert listed_hidden.json()["items"] == [], "empty in-window must be hidden"

        refused = self._book(api_client, hidden)
        assert refused.status_code == 422, refused.text
        assert refused.json()["detail"]["code"] == ErrorCode.BOOKING_TOO_LATE.value

        listed_visible = api_client.get(PUBLIC_ACTIVITIES_URL, params={
            **_PUBLIC_WINDOW, "id": visible["id"],
        })
        assert [a["id"] for a in listed_visible.json()["items"]] == [visible["id"]]

        booked = self._book(api_client, visible)
        assert booked.status_code == 201, booked.text


class TestLeadZeroOffSwitchBooking:
    """GH #765: запас 0 — сторона записи. Окно пусто, ветка отказа
    BOOKING_TOO_LATE недостижима: пустое будущее занятие записывается
    (и через 30 минут, и в сам момент старта), начавшееся отвергается
    прежним BOOKING_TIME_INVALID. Спец-обработка логики не требует."""

    @pytest.fixture
    def lead_zero_frozen(self, freeze_business_now, monkeypatch) -> datetime:
        """Запас = 0 (патч синглтона ``settings`` — юзкейс читает его
        на каждый запрос) + замороженное «сейчас» сценария записи."""
        monkeypatch.setattr(settings, "SITE_BOOKING_LEAD_MINUTES", 0)
        return freeze_business_now("src.usecases.my_booking", FROZEN_BUSINESS_NOW)

    @staticmethod
    def _at(minutes: int) -> datetime:
        """Наивный start через ``minutes`` от замороженного «сейчас»."""
        return FROZEN_BUSINESS_NOW + timedelta(minutes=minutes)

    @staticmethod
    def _book(api_client, activity: dict):
        """Минимальная запись на тарифно-свободное занятие (visits [{}])."""
        return api_client.post(MY_RECORDS_URL, json={
            "activity_id": activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })

    def test_empty_near_future_201_at_lead_zero(
        self, api_client, create_activity, lead_zero_frozen
    ) -> None:
        """Пустое занятие через 30 минут (при запасе 120 — 422 TOO_LATE)
        при запасе 0 записывается: 201, строка записи в БД."""
        soon_empty = create_activity(start=self._at(30))
        _owner(api_client)

        resp = self._book(api_client, soon_empty)

        assert resp.status_code == 201, resp.text
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 1

    def test_started_still_422_booking_time_invalid_at_lead_zero(
        self, api_client, create_activity, lead_zero_frozen
    ) -> None:
        """Начавшееся (start < сейчас) не записывается и при запасе 0:
        422 BOOKING_TIME_INVALID («навсегда после начала» — вне окна)."""
        past_empty = create_activity(start=self._at(-5))
        _owner(api_client)

        resp = self._book(api_client, past_empty)

        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == ErrorCode.BOOKING_TIME_INVALID.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_start_moment_empty_201_at_lead_zero(
        self, api_client, create_activity, lead_zero_frozen
    ) -> None:
        """Сам момент старта (start == сейчас) пустого занятия
        записывается: 201 («вплоть до начала включительно»; при запасе
        0 ограничений окна нет вовсе)."""
        at_start = create_activity(start=self._at(0))
        _owner(api_client)

        resp = self._book(api_client, at_start)

        assert resp.status_code == 201, resp.text


# ─── GH #600: a private activity id books exactly like a missing one ───────────


class TestPrivateActivityHidden404:
    """A private ``activity_id`` is indistinguishable from a nonexistent one.

    The ``is_private IS NOT TRUE`` predicate sits in the existence probe's
    WHERE — the same single query, BEFORE any tariff validation — so a
    private id can't be told apart from a missing one via error-code
    differences (the 422-vs-404 side channel stays closed), and no rows
    are ever written.
    """

    def test_private_activity_404_body_identical_to_missing(
        self, api_client, create_activity,
    ) -> None:
        # Built BEFORE _owner wipes the staff jar (create_activity rides it).
        private = create_activity(is_private=True)
        _owner(api_client)

        resp_private = api_client.post(MY_RECORDS_URL, json={
            "activity_id": private["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        resp_missing = api_client.post(MY_RECORDS_URL, json={
            "activity_id": "00000000-0000-0000-0000-000000000000",
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })

        assert resp_private.status_code == 404, resp_private.text
        assert resp_missing.status_code == 404, resp_missing.text
        assert resp_private.content == resp_missing.content, (
            "a private activity id must be byte-identical to a missing one"
        )
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_private_404_before_tariff_validation(
        self, api_client, create_activity,
    ) -> None:
        """The predicate fires BEFORE the tariff checks: a paid service's
        private activity with a tariff-less visit → 404, never 422
        TARIFF_REQUIRED."""
        private = create_activity(is_private=True)
        _insert_tariff(private["service_id"], "Взрослый", 3500)
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": private["id"],
            "phone": CLIENT_PHONE,
            "visits": [{"name": "Анна"}],  # no tariff_id — would be 422
        })
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_NOT_FOUND.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_public_activity_still_books(self, api_client, free_activity) -> None:
        """The predicate does not over-match: a normal activity still
        books per the contract."""
        _owner(api_client)
        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 201, resp.text


# ─── GH #601: a hidden/archived-location activity id books exactly like ────────
# ─── a missing one (spec §2.5 — direct-id booking guard) ──────────────────────


class TestHiddenLocationActivity404:
    """An activity whose location is archived OR hidden (``is_public =
    false``) is indistinguishable from a nonexistent one (#601 §2.5).

    The location-visibility terms ride the SAME existence probe as the
    #600 private predicate — one query, BEFORE any tariff validation —
    so the id can't be told apart from a missing one (byte-identical
    404, no side channel), and no rows are ever written. The positive
    control is ``TestPrivateActivityHidden404.test_public_activity_still_books``
    (a visible default location still books).
    """

    def test_hidden_location_activity_404_body_identical_to_missing(
        self, api_client, create_location, create_activity,
    ) -> None:
        # Built BEFORE _owner wipes the staff jar (factories ride it).
        hidden_loc = create_location(is_public=False)
        hidden = create_activity(location_id=hidden_loc["id"])
        _owner(api_client)

        resp_hidden = api_client.post(MY_RECORDS_URL, json={
            "activity_id": hidden["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        resp_missing = api_client.post(MY_RECORDS_URL, json={
            "activity_id": "00000000-0000-0000-0000-000000000000",
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })

        assert resp_hidden.status_code == 404, resp_hidden.text
        assert resp_missing.status_code == 404, resp_missing.text
        assert resp_hidden.content == resp_missing.content, (
            "a hidden-location activity id must be byte-identical to a missing one"
        )
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_archived_location_activity_404_nothing_written(
        self, api_client, create_location, create_activity,
    ) -> None:
        """The archived half of the §2.5 predicate: same 404, no record."""
        archived_loc = create_location()
        resp_archive = api_client.post(
            f"/api/v1/locations/{archived_loc['id']}/archive"
        )
        assert resp_archive.status_code == 200, resp_archive.text
        archived = create_activity(location_id=archived_loc["id"])
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": archived["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_NOT_FOUND.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0


# ─── GH #606: a hidden/archived-SERVICE activity id books exactly like ──────────
# ─── a missing one (spec §3.6 — the service mirror of the #601 terms) ──────────


class TestHiddenServiceActivity404:
    """An activity whose service is archived OR hidden (``is_public =
    false``) is indistinguishable from a nonexistent one (#606 §3.6).

    The service-visibility terms ride the SAME existence probe as the
    #600 private and #601 location terms — one query, BEFORE any
    tariff validation — so the id can't be told apart from a missing
    one (byte-identical 404, no side channel), and no rows are ever
    written (scenario 9: the client with a direct link gets a plain
    404, the record is not created).
    """

    def test_hidden_service_activity_404_body_identical_to_missing(
        self, api_client, create_service, create_activity,
    ) -> None:
        # Built BEFORE _owner wipes the staff jar (factories ride it).
        hidden_svc = create_service(is_public=False)
        hidden = create_activity(service_id=hidden_svc["id"])
        _owner(api_client)

        resp_hidden = api_client.post(MY_RECORDS_URL, json={
            "activity_id": hidden["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        resp_missing = api_client.post(MY_RECORDS_URL, json={
            "activity_id": "00000000-0000-0000-0000-000000000000",
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })

        assert resp_hidden.status_code == 404, resp_hidden.text
        assert resp_missing.status_code == 404, resp_missing.text
        assert resp_hidden.content == resp_missing.content, (
            "a hidden-service activity id must be byte-identical to a missing one"
        )
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_archived_service_activity_404_nothing_written(
        self, api_client, create_service, create_activity,
    ) -> None:
        """The archived half of the §3.6 predicate: same 404, no record."""
        archived_svc = create_service()
        resp_archive = api_client.post(
            f"/api/v1/services/{archived_svc['id']}/archive"
        )
        assert resp_archive.status_code == 200, resp_archive.text
        archived = create_activity(service_id=archived_svc["id"])
        _owner(api_client)

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": archived["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACTIVITY_NOT_FOUND.value
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_visible_service_activity_still_books(
        self, api_client, free_activity,
    ) -> None:
        """The predicate does not over-match: an activity of a default
        (active + public) service still books per the contract."""
        _owner(api_client)
        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 201, resp.text


# ─── anti-spam: 20 records / 40 visits per account per 15 minutes ──────────────


class TestAntiSpam:
    def _store(self) -> dict:
        from src.auth import service as service_module

        return service_module._FAILURE_COUNTERS

    def test_21st_record_429(self, api_client, free_activity) -> None:
        owner = _owner(api_client)
        self._store()[f"mybook:records:{owner['id']}"] = (20, utc_now())

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 429
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert "retry-after" in {h.lower() for h in resp.headers}
        assert query_db("SELECT COUNT(*) AS n FROM records")[0]["n"] == 0

    def test_visits_projection_429(self, api_client, free_activity) -> None:
        """A request that would push the account OVER 40 total visits is
        rejected whole (39 done + 2 new = 41 → 429), one visit still fits."""
        owner = _owner(api_client)
        self._store()[f"mybook:visits:{owner['id']}"] = (39, utc_now())

        payload = {
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}, {}],
        }
        assert api_client.post(MY_RECORDS_URL, json=payload).status_code == 429

        payload["visits"] = [{}]
        resp = api_client.post(MY_RECORDS_URL, json=payload)
        assert resp.status_code == 201, resp.text

    def test_successful_booking_registers_counters(
        self, api_client, tariff_activity,
    ) -> None:
        owner = _owner(api_client)
        first = api_client.post(MY_RECORDS_URL, json=_booking_payload(tariff_activity))
        assert first.status_code == 201, first.text

        store = self._store()
        assert store[f"mybook:records:{owner['id']}"][0] == 1
        assert store[f"mybook:visits:{owner['id']}"][0] == 2

    def test_counters_isolated_per_account(
        self, api_client, free_activity,
    ) -> None:
        """Another account's tripped wires never block this one."""
        _owner(api_client)
        self._store()["mybook:records:someone-else"] = (20, utc_now())
        self._store()["mybook:visits:someone-else"] = (40, utc_now())

        resp = api_client.post(MY_RECORDS_URL, json={
            "activity_id": free_activity["id"],
            "phone": CLIENT_PHONE,
            "visits": [{}],
        })
        assert resp.status_code == 201, resp.text
