"""GH #809 — the master data contract: ``/api/v1/my/master/activities``,
``/records`` and ``/records/{id}`` (the master view's own-schedule /
own-records read surface).

Pins the #809 spec (rev.3, 2026-12-18):

* **admission** — role master ONLY (the branch guard's master-section
  probe is deliberately NOT reused): a scoped master reads, a pure admin
  AND an admin holding a master section get 403, anonymous 401;
* **the 403/404 pair** (owner decision, the temporary exception in
  ``docs/domain-rules/auth.md``): a foreign EXISTING record → 403
  ``AUTH_FORBIDDEN``, a missing id → 404 ``RECORD_NOT_FOUND`` — ONE case
  proves the contract distinguishes «no right» from «no object»;
* **selection semantics on discriminating data** — an own activity
  outside the requested range is absent; ``?activity_id`` of another own
  activity and of a FOREIGN activity both yield EMPTY pages (the #263
  AND-rule: narrowing never expands visibility); the by-id response
  carries the visits and payments composition;
* **empty scope** — a master WITHOUT a masters row reads empty pages
  (never «the whole studio») and any existing record by id is foreign
  (403);
* **masking** — the client phone exists in the master serialization ONLY
  in the ``mask_phone`` shape (the serialization's new field);
* **pagination** — the shared page/per_page brick.

Spec: docs/specs/2026-12-18-master-view-809-design.md
Domain rules: docs/domain-rules/auth.md (временное исключение #809)
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import insert_user

pytestmark = pytest.mark.api


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_payment_methods):
    """#850: payments here ride the legacy ``method`` bridge (or a
    built-in ``cashbox_id``) — the per-test truncate wipes the migration
    seed, so this module seeds the three built-ins itself."""
    return create_builtin_payment_methods()


ACTIVITIES_URL = "/api/v1/my/master/activities"
RECORDS_URL = "/api/v1/my/master/records"

#: The seeded client phone — its FULL number must never appear in any
#: master response (only the ``mask_phone`` shape does).
CLIENT_PHONE = "+79995550011"
#: ``mask_phone`` keeps the LAST 4 digits visible (the shared D3
#: implementation); the stored number carries no separators, so the
#: masked shape is the ``+`` prefix + bullet digits + the tail.
MASKED_TAIL = "0011"


def _day(shift: int) -> str:
    """A UTC business day shifted by ``shift`` days (ISO date)."""
    return (datetime.now(UTC) + timedelta(days=shift)).date().isoformat()


def _start(shift: int) -> str:
    """An activity start shifted by ``shift`` days (ISO datetime)."""
    return (datetime.now(UTC) + timedelta(days=shift)).isoformat()


def _admin_with_master_section(app, phone: str | None = None) -> TestClient:
    """A logged-in admin whose staff card carries a masters extension.

    The #809 admission row: ``require_master_branch`` admits this account
    to the profile branch (role OR section), while ``require_master_data``
    must REFUSE it — the scope layer maps admin to «the whole studio».
    Built directly (no user-creation API): staff card + masters row +
    the admin user linked via ``staff.user_id`` (the #611 card link).
    """
    from tests.conftest import query_db_params

    phone = phone or f"+7999{uuid.uuid4().hex[:7]}"
    staff_id = f"staff-{uuid.uuid4().hex[:8]}"
    query_db_params(
        "INSERT OR IGNORE INTO staff (id, first_name, last_name, "
        "sort_order, is_active, created_at, updated_at) "
        "VALUES (:id, 'Админ', 'Секций', 0, 1, datetime('now'), datetime('now'))",
        {"id": staff_id},
    )
    query_db_params(
        "INSERT OR IGNORE INTO masters (staff_id, color, is_active, "
        "created_at, updated_at) VALUES (:id, '#5B8C7A', 1, "
        "datetime('now'), datetime('now'))",
        {"id": staff_id},
    )
    insert_user(phone, hash_password("admin-section-1"), role="admin", master_id=staff_id)
    client = TestClient(app)
    resp = client.post(
        "/api/v1/auth/login", json={"phone": phone, "password": "admin-section-1"}
    )
    assert resp.status_code == 200, resp.text
    return client


@pytest.fixture
def master_world(api_client, make_master, create_service, create_location):
    """Master A's world: 3 own activities (2 near, 1 far), a record with
    two named visits (one custom price) + a payment, plus master B's
    FOREIGN activity/record for the refusal cases.

    Returns a dict with the master client, the entity ids and the range
    that covers the near activities but not the far one.
    """
    svc = create_service(min_age=6, max_age=99)
    loc = create_location()
    master = make_master()
    foreign = make_master()

    def _activity(master_id: str, shift: int) -> dict:
        resp = api_client.post("/api/v1/activities", json={
            "master_id": master_id,
            "service_id": svc["id"],
            "location_id": loc["id"],
            "start": _start(shift),
            "duration": 90,
            "capacity": 10,
            "is_private": False,
        })
        assert resp.status_code == 201, resp.text
        return resp.json()

    own_near_1 = _activity(master["staff_id"], 1)
    own_near_2 = _activity(master["staff_id"], 2)
    own_far = _activity(master["staff_id"], 30)
    foreign_activity = _activity(foreign["staff_id"], 3)

    rec = api_client.post("/api/v1/records", json={
        "activity_id": own_near_1["id"],
        "phone": CLIENT_PHONE,
        "visits": [
            {"name": "Гость А", "price": 1500},
            {"name": "Гость Б", "price": 500, "custom_price": 700},
        ],
    })
    assert rec.status_code == 201, rec.text
    record = rec.json()
    pay = api_client.post("/api/v1/payments", json={
        "record_id": record["id"], "amount": 1000, "method": "cash",
    })
    assert pay.status_code == 201, pay.text

    foreign_rec = api_client.post("/api/v1/records", json={
        "activity_id": foreign_activity["id"],
        "phone": "+79995559999",
        "visits": [{"name": "Чужой гость", "price": 900}],
    })
    assert foreign_rec.status_code == 201, foreign_rec.text

    return {
        "master": master,
        "own_near_1": own_near_1,
        "own_near_2": own_near_2,
        "own_far": own_far,
        "foreign_activity": foreign_activity,
        "record": record,
        "payment": pay.json(),
        "foreign_record": foreign_rec.json(),
        "range_from": _day(0),
        "range_to": _day(7),
        "service": svc,
        "location": loc,
    }


class TestAdmission:
    """Допуск на данные-роуты — только роль master (spec, слой бэкенда)."""

    def test_scoped_master_reads_own_pages(self, master_world) -> None:
        mc = master_world["master"]["client"]
        acts = mc.get(ACTIVITIES_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        })
        assert acts.status_code == 200, acts.text
        recs = mc.get(RECORDS_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        })
        assert recs.status_code == 200, recs.text

    def test_pure_admin_gets_forbidden(self, api_client, master_world) -> None:
        for url in (
            ACTIVITIES_URL,
            RECORDS_URL,
            f"{RECORDS_URL}/{master_world['record']['id']}",
        ):
            resp = api_client.get(url, params={
                "date_from": master_world["range_from"],
                "date_to": master_world["range_to"],
            })
            assert resp.status_code == 403, f"{url}: {resp.text}"
            assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_admin_with_master_section_gets_forbidden(
        self, app, master_world,
    ) -> None:
        """The section holder passes the PROFILE branch guard but not the
        data guard (#809: its surface is the admin interface)."""
        client = _admin_with_master_section(app)
        resp = client.get(ACTIVITIES_URL)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value
        client.cookies.clear()

    def test_anonymous_gets_unauthorized(self, app, master_world) -> None:
        anon = TestClient(app)
        resp = anon.get(ACTIVITIES_URL)
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


class TestForeignVsMissing:
    """The 403/404 pair — ONE case proves both (owner decision 6).

    The OLD admin surfaces fold both into 404 (404-fast-path, pinned by
    test_master_scope_contract); the NEW contract splits them.
    """

    def test_foreign_existing_403_missing_404(self, master_world) -> None:
        mc = master_world["master"]["client"]
        foreign = mc.get(f"{RECORDS_URL}/{master_world['foreign_record']['id']}")
        assert foreign.status_code == 403, foreign.text
        assert foreign.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value
        missing = mc.get(f"{RECORDS_URL}/00000000-0000-0000-0000-000000000000")
        assert missing.status_code == 404, missing.text
        assert missing.json()["detail"]["code"] == ErrorCode.RECORD_NOT_FOUND.value


class TestSelectSemantics:
    """Выборка на различающих данных: диапазон, activity_id, состав по id."""

    def test_own_activity_outside_range_absent(self, master_world) -> None:
        mc = master_world["master"]["client"]
        near = mc.get(ACTIVITIES_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        }).json()
        ids = {a["id"] for a in near["items"]}
        assert {master_world["own_near_1"]["id"], master_world["own_near_2"]["id"]} <= ids
        assert master_world["own_far"]["id"] not in ids
        assert master_world["foreign_activity"]["id"] not in ids

    def test_activity_id_of_own_other_activity_yields_empty(self, master_world) -> None:
        mc = master_world["master"]["client"]
        resp = mc.get(RECORDS_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
            "activity_id": master_world["own_near_2"]["id"],
        })
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"] == []
        assert resp.json()["total"] == 0

    def test_foreign_activity_id_yields_empty(self, master_world) -> None:
        """Чужой id занятия НЕ расширяет видимость (AND-rule, #263)."""
        mc = master_world["master"]["client"]
        resp = mc.get(RECORDS_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
            "activity_id": master_world["foreign_activity"]["id"],
        })
        assert resp.status_code == 200, resp.text
        assert resp.json()["items"] == []

    def test_detail_carries_visits_and_payments(self, master_world) -> None:
        mc = master_world["master"]["client"]
        resp = mc.get(f"{RECORDS_URL}/{master_world['record']['id']}")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        names = {v["visitor_name"] for v in body["visits"]}
        assert names == {"Гость А", "Гость Б"}
        # total = Σ(custom_price ?? price): 1500 + 700
        assert body["total"] == 2200
        assert body["paid"] == 1000
        assert [p["amount"] for p in body["payments"]] == [1000]
        assert body["payments"][0]["method"] == "cash"

    def test_detail_payment_carries_method_label_pair(self, master_world) -> None:
        """#913: the master's payment rows show the REAL payment-method
        name — the ``method`` bridge resolved the built-in «Наличные»
        method on POST, so the detail row reads its id + CURRENT name.
        The row is the label-only pair: no ACCOUNT name, no commission
        and no balance field ever leaves the directory through the master
        contract (the master keeps the payment RIGHTS, not the
        directory's money fields)."""
        mc = master_world["master"]["client"]
        resp = mc.get(f"{RECORDS_URL}/{master_world['record']['id']}")
        assert resp.status_code == 200, resp.text
        payment = resp.json()["payments"][0]
        assert payment["payment_method_id"] == master_world["payment"]["payment_method_id"]
        assert payment["payment_method_name"] == "Наличные"
        assert set(payment) == {
            "id", "amount", "payment_method_id", "payment_method_name",
            "method", "created_at",
        }

    def test_detail_legacy_payment_reads_null_method_pair(
        self, master_world,
    ) -> None:
        """A legacy payment (method unassigned by direct SQL — the
        migration's backfill shape) carries BOTH label fields as null;
        the fallback label is a frontend concern."""
        from tests.conftest import query_db_params

        mc = master_world["master"]["client"]
        query_db_params(
            "UPDATE payments SET payment_method_id = NULL WHERE id = :id",
            {"id": master_world["payment"]["id"]},
        )
        resp = mc.get(f"{RECORDS_URL}/{master_world['record']['id']}")
        assert resp.status_code == 200, resp.text
        payment = resp.json()["payments"][0]
        assert payment["payment_method_id"] is None
        assert payment["payment_method_name"] is None
        assert payment["method"] is None

    def test_records_date_range_is_required(self, master_world) -> None:
        mc = master_world["master"]["client"]
        resp = mc.get(RECORDS_URL)
        assert resp.status_code == 422, resp.text


class TestEmptyScope:
    """Мастер без мастер-секции: пустые списки, чужое по id — 403."""

    @pytest.fixture
    def bare_master(self, make_master):
        return make_master(with_masters_row=False)

    def test_empty_lists(self, bare_master, master_world) -> None:
        mc = bare_master["client"]
        acts = mc.get(ACTIVITIES_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        })
        assert acts.status_code == 200, acts.text
        assert acts.json()["items"] == []
        recs = mc.get(RECORDS_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        })
        assert recs.status_code == 200, recs.text
        assert recs.json()["items"] == []

    def test_existing_record_is_foreign(self, bare_master, master_world) -> None:
        resp = bare_master["client"].get(
            f"{RECORDS_URL}/{master_world['record']['id']}"
        )
        assert resp.status_code == 403, resp.text


class TestMasking:
    """Телефон клиента в ответах мастера — только маска (D3)."""

    def test_phone_masked_in_list_and_detail(self, master_world) -> None:
        mc = master_world["master"]["client"]
        listed = mc.get(RECORDS_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
        }).json()
        assert listed["items"], "the seeded record must be in the page"
        for item in listed["items"]:
            assert item["client_phone"] is not None
            assert CLIENT_PHONE not in item["client_phone"]
            assert item["client_phone"].endswith(MASKED_TAIL)
        detail = mc.get(f"{RECORDS_URL}/{master_world['record']['id']}").json()
        assert detail["client_phone"].endswith(MASKED_TAIL)
        assert CLIENT_PHONE not in detail["client_phone"]


class TestPagination:
    """Пагинация по канону репозитория (page/per_page)."""

    def test_activities_pages(self, master_world) -> None:
        mc = master_world["master"]["client"]
        page1 = mc.get(ACTIVITIES_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
            "per_page": 2,
        }).json()
        assert page1["total"] == 2  # the far activity is outside the range
        assert len(page1["items"]) == 2
        assert page1["page"] == 1
        page2 = mc.get(ACTIVITIES_URL, params={
            "date_from": master_world["range_from"],
            "date_to": master_world["range_to"],
            "per_page": 2,
            "page": 2,
        }).json()
        assert page2["items"] == []
