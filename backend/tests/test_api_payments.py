"""Tests for the Payments CRUD API endpoints."""

import pytest

from tests.conftest import ADMIN_PHONE, query_db, query_db_params

pytestmark = pytest.mark.api

# #850 — the built-in cashboxes (migration c8a4e2f6b0d9 fixed uuids):
# every payment POST here resolves a cashbox (explicit id or the legacy
# ``method`` bridge), so the module seeds them once per test.
BUILTIN_CASH_ID = "b86e9bfe-1e0b-580b-a7d4-286a2e47f625"  # «Наличные»
BUILTIN_CARD_ID = "fee1289b-d6b8-5e88-8761-68a098e0d315"  # «Карта»
BUILTIN_TRANSFER_ID = "e061c273-a91e-50ad-8145-d6a7724ad3b1"  # «Перевод»


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_cashboxes):
    """Seed the built-in cashboxes for every test in this module."""
    return create_builtin_cashboxes()


# --- Prerequisite payloads ---
MASTER_PAYLOAD = {
    "first_name": "Anna",
    "last_name": "Ivanova",
    "master": {"specialty": "oil", "color": "#5B8C7A"},
}

SERVICE_PAYLOAD = {
    "title": "Oil Painting",
    "description": "Learn oil painting",
    "image_url": "https://example.com/oil.jpg",
    # GH #599: specialty_id injected per test by ``_service_payload_specialty``.
    "min_age": 12,
    "max_age": 99,
    "duration": 90,
    "record_info": "Bring apron",
}


@pytest.fixture(autouse=True)
def _service_payload_specialty(request):
    """GH #599: give the shared service payload a valid direction
    reference (one «Живопись» dictionary row per test)."""
    if "pure_unit" in request.keywords:
        # pure_unit tests skip reset_db (no truncate) — pulling api_client
        # in here would leak the admin row into the NEXT pure test's
        # skipped truncate (users.phone UNIQUE). Pure tests never touch
        # the payload.
        return
    api_client = request.getfixturevalue("api_client")
    resp = api_client.post("/api/v1/specialties", json={"title": "Живопись"})
    assert resp.status_code == 201, resp.text
    SERVICE_PAYLOAD["specialty_id"] = resp.json()["id"]

LOCATION_PAYLOAD = {
    "title": "Studio 1",
    "address": "123 Main St",
    "capacity": 20,
    # GH #708: a public studio needs a free latin link key.
    "short_title": "loc-payments",
}

CLIENT_PAYLOAD = {
    "name": "Jane Doe",
    "phone": "+79991112233",
    "email": "jane@example.com",
    "channel": "telegram",
}

VISITOR_PAYLOAD = {"name": "Alice", "age": 28}

PAYMENT_PAYLOAD = {
    "record_id": "",  # filled in _create_record
    "amount": 3000,
    "method": "card",
}


def _create_record(api_client, master_id: str | None = None) -> str:
    """Create all prerequisites and return a record_id.

    ``master_id`` re-points the activity at a GIVEN master (the #850
    master-posting test composes a scoped master's own record).
    """
    import uuid
    from datetime import UTC, datetime, timedelta

    master = api_client.post("/api/v1/staff", json=MASTER_PAYLOAD).json()
    service = api_client.post("/api/v1/services", json=SERVICE_PAYLOAD).json()
    # GH #708: a public studio needs a free latin link key — unique per call
    # (some tests create TWO records, each seeding its own location).
    location = api_client.post("/api/v1/locations", json={
        **LOCATION_PAYLOAD,
        "short_title": f"loc-payments-{uuid.uuid4().hex[:6]}",
    }).json()
    created_client = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD).json()

    visitor_data = {**VISITOR_PAYLOAD, "client_id": created_client["id"]}
    visitor1 = api_client.post("/api/v1/visitors", json=visitor_data).json()

    start = datetime.now(UTC) + timedelta(days=1)
    activity = api_client.post(
        "/api/v1/activities",
        json={
            "master_id": master_id or master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": start.isoformat(),
            "duration": 90,
            "capacity": 10,
            "is_private": False,
        },
    ).json()

    record_payload = {
        "activity_id": activity["id"],
        "client_id": created_client["id"],
        "comment": "Test record",
        "visits": [
            {"visitor_id": visitor1["id"], "price": 1500, "status": "waiting"},
        ],
    }
    record_resp = api_client.post("/api/v1/records", json=record_payload)
    return record_resp.json()["id"]


class TestPaymentsCrud:
    """Payment-create created_at handling (CRUD covered by contract)."""

    def test_create_payment_with_created_at_persists_it(self, api_client) -> None:
        """POST /api/v1/payments with created_at uses the client-supplied timestamp."""
        record_id = _create_record(api_client)
        payload = {
            "record_id": record_id,
            "amount": 500,
            "method": "card",
            "created_at": "2026-06-01T12:00:00",
        }

        response = api_client.post("/api/v1/payments", json=payload)
        assert response.status_code == 201, f"Create failed: {response.text}"
        body = response.json()
        # Compare date/time components (allow for serialization format variations)
        from datetime import datetime
        created = datetime.fromisoformat(body["created_at"])
        assert created.year == 2026
        assert created.month == 6
        assert created.day == 1
        assert created.hour == 12
        assert created.minute == 0

        # Confirm persistence via GET
        get_resp = api_client.get(f"/api/v1/payments/{body['id']}")
        assert get_resp.status_code == 200
        get_created = datetime.fromisoformat(get_resp.json()["created_at"])
        assert get_created.year == 2026
        assert get_created.month == 6
        assert get_created.day == 1

    def test_create_payment_without_created_at_defaults_now(self, api_client) -> None:
        """POST /api/v1/payments without created_at uses server default (now)."""
        from datetime import datetime, timedelta

        from src.util.utc import utc_now

        record_id = _create_record(api_client)
        payload = {
            "record_id": record_id,
            "amount": 500,
            "method": "card",
        }

        before = utc_now()
        response = api_client.post("/api/v1/payments", json=payload)
        after = utc_now()

        assert response.status_code == 201, f"Create failed: {response.text}"
        body = response.json()
        created = datetime.fromisoformat(body["created_at"])
        # created_at should be within the test window (with 1-minute margin)
        assert created >= before - timedelta(minutes=1)
        assert created <= after + timedelta(minutes=1)


class TestPaymentTotals:
    """GET /api/v1/payments/totals — batch aggregate endpoint."""

    def _create_payment(self, api_client, record_id: str, amount: int) -> None:
        response = api_client.post(
            "/api/v1/payments",
            json={**PAYMENT_PAYLOAD, "record_id": record_id, "amount": amount},
        )
        assert response.status_code == 201

    def test_totals_multiple_records(self, api_client) -> None:
        r1, r2 = _create_record(api_client), _create_record(api_client)
        self._create_payment(api_client, r1, 3000)
        self._create_payment(api_client, r1, 1500)
        self._create_payment(api_client, r2, 2000)
        response = api_client.get(
            "/api/v1/payments/totals",
            params=[("record_ids", r1), ("record_ids", r2)],
        )
        assert response.status_code == 200
        assert response.json() == {"totals": {r1: 4500, r2: 2000}}

    def test_totals_record_without_payments_absent(self, api_client) -> None:
        r1, r2 = _create_record(api_client), _create_record(api_client)
        self._create_payment(api_client, r1, 3000)
        response = api_client.get(
            "/api/v1/payments/totals",
            params=[("record_ids", r1), ("record_ids", r2)],
        )
        assert response.status_code == 200
        assert response.json() == {"totals": {r1: 3000}}

    def test_totals_empty_record_ids_returns_empty(self, api_client) -> None:
        response = api_client.get("/api/v1/payments/totals")
        assert response.status_code == 200
        assert response.json() == {"totals": {}}

    def test_totals_over_cap_returns_422(self, api_client) -> None:
        params = [("record_ids", f"rec-{i}") for i in range(201)]
        response = api_client.get("/api/v1/payments/totals", params=params)
        assert response.status_code == 422

    def test_totals_excludes_deleted_payments(self, api_client) -> None:
        r1 = _create_record(api_client)
        self._create_payment(api_client, r1, 3000)
        list_resp = api_client.get("/api/v1/payments", params={"record_id": r1})
        payment_id = list_resp.json()["items"][0]["id"]
        del_resp = api_client.request(
            "DELETE", f"/api/v1/payments/{payment_id}", json={"expected": {}}
        )
        assert del_resp.status_code == 204
        response = api_client.get(
            "/api/v1/payments/totals",
            params=[("record_ids", r1)],
        )
        assert response.status_code == 200
        assert response.json() == {"totals": {}}

    def test_totals_not_limited_by_list_pagination(self, api_client) -> None:
        """Regression #186: aggregate must include payments beyond the per_page<=100 list cap."""
        r1 = _create_record(api_client)
        for _ in range(105):
            self._create_payment(api_client, r1, 100)
        response = api_client.get(
            "/api/v1/payments/totals",
            params=[("record_ids", r1)],
        )
        assert response.status_code == 200
        assert response.json() == {"totals": {r1: 10500}}


# ─── GH #324 Task 5: the leaf SHORT set (spec §4/§10) ─────────────────────────


class TestPaymentDeleteFamilyShortSet:
    """DELETE /api/v1/payments/{id} — the leaf SHORT-form contract (GH
    #324 §10: bare 422, dry_run 204, commit ``{expected: {}}``, 404 of
    both kinds) + the payment leaf's entity extra: NO recompute (a
    payment is not part of the record status/seats, spec §4).

    The smoke level lives in ``test_api_delete_family_routes.py`` and
    the four FORM 422s in ``test_errors.py``; what this class adds:

    * the bare-DELETE 422 pins the row SURVIVES (leaf, busy-free — the
      silent hard-delete path is gone);
    * the commit branch's unknown-id 404 (with body) + the code shape;
    * BOTH 404 kinds in BOTH branches (scope-helper foreign AND
      nonexistent), not differing them;
    * no-recompute: after a commit the record's seats/status are
      untouched (the visit-side sibling recomputes — the payment side
      must not).
    """

    @staticmethod
    def _payment(api_client) -> dict:
        record_id = _create_record(api_client)
        resp = api_client.post(
            "/api/v1/payments",
            json={"record_id": record_id, "amount": 1500, "method": "card"},
        )
        assert resp.status_code == 201, resp.text
        return {"payment": resp.json(), "record_id": record_id}

    def test_bare_delete_returns_422_row_alive(self, api_client) -> None:
        """§4.1: no flag, no body → 422 expected_state_required; the row
        survives (the legacy bare hard delete is abolished)."""
        made = self._payment(api_client)

        resp = api_client.delete(f"/api/v1/payments/{made['payment']['id']}")

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == "expected_state_required"
        assert (
            api_client.get(f"/api/v1/payments/{made['payment']['id']}").status_code
            == 200
        )

    def test_dry_run_returns_204_row_alive(self, api_client) -> None:
        """§4.4: a leaf previews empty → 204 WITHOUT deleting."""
        made = self._payment(api_client)

        resp = api_client.request(
            "DELETE", f"/api/v1/payments/{made['payment']['id']}",
            params={"dry_run": "true"},
        )

        assert resp.status_code == 204, resp.text
        assert (
            api_client.get(f"/api/v1/payments/{made['payment']['id']}").status_code
            == 200
        )

    def test_commit_unknown_id_with_body_returns_404_code(self, api_client) -> None:
        """§4.2: cannot-exist id WITH body → 404 PAYMENT_NOT_FOUND."""
        resp = api_client.request(
            "DELETE", "/api/v1/payments/00000000-0000-0000-0000-000000000000",
            json={"expected": {}},
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == "PAYMENT_NOT_FOUND"

    def test_commit_expected_empty_204_row_gone(self, api_client) -> None:
        """§4.5: the leaf commit ``{expected: {}}`` → 204, row gone."""
        made = self._payment(api_client)

        resp = api_client.request(
            "DELETE", f"/api/v1/payments/{made['payment']['id']}",
            json={"expected": {}},
        )

        assert resp.status_code == 204, resp.text
        assert (
            api_client.get(f"/api/v1/payments/{made['payment']['id']}").status_code
            == 404
        )

    def test_scope_helper_foreign_id_404_both_branches(
        self, api_client, make_master,
    ) -> None:
        """§4.2: the probe runs through ``_payment_scoped_or_404`` — a
        scoped master's view of an admin-owned payment is the SAME 404
        as a nonexistent id, in BOTH branches; the row survives."""
        made = self._payment(api_client)
        master = make_master()
        url = f"/api/v1/payments/{made['payment']['id']}"

        for resp in (
            master["client"].request("DELETE", url, params={"dry_run": "true"}),
            master["client"].request("DELETE", url, json={"expected": {}}),
        ):
            assert resp.status_code == 404, resp.text
            assert resp.json()["detail"]["code"] == "PAYMENT_NOT_FOUND"
        assert api_client.get(url).status_code == 200

    def test_commit_triggers_no_record_recompute(self, api_client) -> None:
        """§4: the payment entity extra — NO recompute. Deleting the
        payment leaves the record's seats AND status untouched (unlike
        the visit sibling, a payment is not part of the record
        status/seats)."""
        made = self._payment(api_client)
        before = api_client.get(f"/api/v1/records/{made['record_id']}").json()

        resp = api_client.request(
            "DELETE", f"/api/v1/payments/{made['payment']['id']}",
            json={"expected": {}},
        )

        assert resp.status_code == 204, resp.text
        after = api_client.get(f"/api/v1/records/{made['record_id']}").json()
        assert after["seats"] == before["seats"]
        assert after["status"] == before["status"]


# ─── #850: the cashbox contract (schemas + resolution, no postings) ──────────


class TestPaymentCashboxContract:
    """POST/PUT/PATCH cashbox contract (#850, Task 4 line 2 — contract
    only, no ledger postings yet):

    * POST needs EXACTLY ONE of ``cashbox_id`` / ``method`` (neither →
      422 ``CASHBOX_REQUIRED``, both → 422);
    * ``method`` resolves to the built-in cashbox by ``legacy_code``;
      an unknown explicit id → 404 ``CASHBOX_NOT_FOUND``, an archived
      one → 422 ``CASHBOX_UNAVAILABLE``;
    * the response carries ``cashbox_id``/``cashbox_name`` and the
      ``method`` adapter (built-in code, else null);
    * PATCH/PUT without cashbox fields keep the current cashbox; both
      fields together → 422; an explicit ``cashbox_id: null`` on an
      assigned payment → 422 ``CASHBOX_REQUIRED``.
    """

    def _create_custom_cashbox(self, api_client, name: str) -> dict:
        resp = api_client.post(
            "/api/v1/cashboxes",
            json={"name": name, "commission_kind": "percent",
                  "commission_basis_points": 250},
        )
        assert resp.status_code == 201, resp.text
        return resp.json()

    def _post_payment(self, api_client, record_id: str, **fields) -> dict:
        return api_client.post(
            "/api/v1/payments", json={"record_id": record_id, **fields}
        )

    # ── POST: the exactly-one rule + resolution ──────────────────────

    def test_post_without_cashbox_choice_422_cashbox_required(
        self, api_client,
    ) -> None:
        record_id = _create_record(api_client)
        resp = self._post_payment(api_client, record_id, amount=100)
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == "CASHBOX_REQUIRED"

    def test_post_with_both_sources_422(self, api_client) -> None:
        record_id = _create_record(api_client)
        resp = self._post_payment(
            api_client, record_id, amount=100,
            cashbox_id=BUILTIN_CARD_ID, method="card",
        )
        assert resp.status_code == 422, resp.text

    def test_post_method_resolves_to_builtin_cashbox(self, api_client) -> None:
        record_id = _create_record(api_client)
        resp = self._post_payment(api_client, record_id, amount=100, method="cash")
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["cashbox_id"] == BUILTIN_CASH_ID
        assert body["cashbox_name"] == "Наличные"
        assert body["method"] == "cash"

    def test_post_explicit_cashbox_id_response_adapter(self, api_client) -> None:
        record_id = _create_record(api_client)
        resp = self._post_payment(
            api_client, record_id, amount=100, cashbox_id=BUILTIN_TRANSFER_ID,
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["cashbox_id"] == BUILTIN_TRANSFER_ID
        assert body["cashbox_name"] == "Перевод"
        assert body["method"] == "transfer"

    def test_post_unknown_cashbox_404(self, api_client) -> None:
        record_id = _create_record(api_client)
        resp = self._post_payment(
            api_client, record_id, amount=100,
            cashbox_id="00000000-0000-0000-0000-000000000000",
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == "CASHBOX_NOT_FOUND"

    def test_post_archived_cashbox_422_unavailable(self, api_client) -> None:
        record_id = _create_record(api_client)
        cashbox = self._create_custom_cashbox(api_client, "Архивная тест")
        arch = api_client.post(f"/api/v1/cashboxes/{cashbox['id']}/archive")
        assert arch.status_code == 200, arch.text
        resp = self._post_payment(
            api_client, record_id, amount=100, cashbox_id=cashbox["id"],
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == "CASHBOX_UNAVAILABLE"

    def test_post_custom_cashbox_method_is_null(self, api_client) -> None:
        record_id = _create_record(api_client)
        cashbox = self._create_custom_cashbox(api_client, "Своя касса тест")
        resp = self._post_payment(
            api_client, record_id, amount=100, cashbox_id=cashbox["id"],
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["cashbox_id"] == cashbox["id"]
        assert body["cashbox_name"] == "Своя касса тест"
        assert body["method"] is None

    # ── PATCH/PUT: absence keeps the cashbox ─────────────────────────

    def test_patch_without_cashbox_fields_keeps_it(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="card",
        ).json()
        resp = api_client.patch(
            f"/api/v1/payments/{made['id']}", json={"amount": 200},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["amount"] == 200
        assert body["cashbox_id"] == BUILTIN_CARD_ID
        assert body["method"] == "card"

    def test_patch_both_sources_422(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="card",
        ).json()
        resp = api_client.patch(
            f"/api/v1/payments/{made['id']}",
            json={"cashbox_id": BUILTIN_CASH_ID, "method": "cash"},
        )
        assert resp.status_code == 422, resp.text

    def test_patch_method_switches_cashbox(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="card",
        ).json()
        resp = api_client.patch(
            f"/api/v1/payments/{made['id']}", json={"method": "transfer"},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["cashbox_id"] == BUILTIN_TRANSFER_ID
        assert body["method"] == "transfer"

    def test_patch_explicit_null_on_assigned_422_cashbox_required(
        self, api_client,
    ) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="card",
        ).json()
        resp = api_client.patch(
            f"/api/v1/payments/{made['id']}", json={"cashbox_id": None},
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == "CASHBOX_REQUIRED"

    def test_patch_custom_cashbox_then_method_is_null(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="card",
        ).json()
        cashbox = self._create_custom_cashbox(api_client, "Патч-касса тест")
        resp = api_client.patch(
            f"/api/v1/payments/{made['id']}", json={"cashbox_id": cashbox["id"]},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["cashbox_id"] == cashbox["id"]
        assert body["method"] is None

    def test_put_without_cashbox_fields_keeps_it(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="cash",
        ).json()
        resp = api_client.put(
            f"/api/v1/payments/{made['id']}",
            json={"record_id": record_id, "amount": 300},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["amount"] == 300
        assert body["cashbox_id"] == BUILTIN_CASH_ID
        assert body["method"] == "cash"

    def test_put_both_sources_422(self, api_client) -> None:
        record_id = _create_record(api_client)
        made = self._post_payment(
            api_client, record_id, amount=100, method="cash",
        ).json()
        resp = api_client.put(
            f"/api/v1/payments/{made['id']}",
            json={
                "record_id": record_id, "amount": 300,
                "cashbox_id": BUILTIN_CARD_ID, "method": "card",
            },
        )
        assert resp.status_code == 422, resp.text


# ─── #850 Task 4: posting integration — the immutable operation ledger ────────


def _admin_id() -> str:
    """The acting admin's user id (the session principal of ``api_client``)."""
    return query_db(f"SELECT id FROM users WHERE phone='{ADMIN_PHONE}'")[0]["id"]


def _ledger_rows(payment_id: str) -> list[dict]:
    """All ledger rows of one payment, ordered (revision, applied order:
    reversals of the old state first, then the fresh rows)."""
    return query_db(
        "SELECT cashbox_id, amount_kopecks, operation_type, slot,"
        " posting_revision, payment_source_id, service_id, service_name,"
        " cashbox_name, actor_id, payment_at, posted_at"
        f" FROM cashbox_operations WHERE payment_source_id='{payment_id}'"
        " ORDER BY posting_revision ASC, CASE slot"
        " WHEN 'reversal_receipt' THEN 0 WHEN 'reversal_commission' THEN 1"
        " WHEN 'receipt' THEN 2 WHEN 'commission' THEN 3 END ASC"
    )


def _cashbox_balance(cashbox_id: str) -> int:
    """SUM(amount_kopecks) over the whole ledger of one cashbox."""
    return query_db(
        "SELECT COALESCE(SUM(amount_kopecks), 0) AS s FROM cashbox_operations"
        f" WHERE cashbox_id='{cashbox_id}'"
    )[0]["s"]


def _totals(api_client, *record_ids: str) -> dict:
    """GET /api/v1/payments/totals over the given records."""
    resp = api_client.get(
        "/api/v1/payments/totals",
        params=[("record_ids", rid) for rid in record_ids],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["totals"]


def _insert_legacy_payment(record_id: str, amount: int = 300) -> dict:
    """Insert a TRUE legacy payment row: no cashbox, no ledger rows —
    the migration's input shape (the API cannot create it)."""
    import uuid as _uuid

    payment_id = str(_uuid.uuid4())
    query_db_params(
        "INSERT INTO payments (id, record_id, amount, cashbox_id,"
        " created_at, updated_at) VALUES (:id, :rid, :amount, NULL,"
        " datetime('now'), datetime('now'))",
        {"id": payment_id, "rid": record_id, "amount": amount},
    )
    return {"id": payment_id, "record_id": record_id, "amount": amount}


class TestPaymentPostings:
    """Posting integration (#850 Task 4 line 3): every payment mutation
    that changes the posted state writes the immutable ledger INSIDE the
    payment's transaction; an identical PATCH/PUT is a no-op; a broken
    record → service link rejects the write with 409
    ``PAYMENT_SERVICE_UNAVAILABLE`` and nothing changed."""

    def _create_custom_cashbox(self, api_client, name: str, bp: int = 250) -> dict:
        resp = api_client.post(
            "/api/v1/cashboxes",
            json={"name": name, "commission_kind": "percent",
                  "commission_basis_points": bp},
        )
        assert resp.status_code == 201, resp.text
        return resp.json()

    def _post_payment(self, api_client, record_id: str, **fields) -> dict:
        resp = api_client.post(
            "/api/v1/payments", json={"record_id": record_id, **fields}
        )
        assert resp.status_code == 201, resp.text
        return resp.json()

    # ── create: one transaction, receipt + commission>0 ──────────────

    def test_create_with_commission_posts_two_rows(self, api_client) -> None:
        record_id = _create_record(api_client)
        cashbox = self._create_custom_cashbox(api_client, "Комиссионная")
        payment = self._post_payment(
            api_client, record_id, amount=1001, cashbox_id=cashbox["id"],
        )

        rows = _ledger_rows(payment["id"])
        assert len(rows) == 2
        receipt, commission = rows
        assert receipt["slot"] == "receipt"
        assert receipt["amount_kopecks"] == 100100  # 1001 ₽ × 100
        assert receipt["operation_type"] == "payment"
        assert receipt["posting_revision"] == 1
        assert commission["slot"] == "commission"
        assert commission["amount_kopecks"] == -2503  # 2.50% ROUND_HALF_UP
        assert commission["operation_type"] == "commission"
        assert commission["posting_revision"] == 1
        # One posting moment for both rows of the revision; snapshots freeze.
        assert receipt["posted_at"] == commission["posted_at"]
        for row in rows:
            assert row["cashbox_id"] == cashbox["id"]
            assert row["cashbox_name"] == "Комиссионная"
            assert row["service_name"] == "Oil Painting"
            assert row["payment_source_id"] == payment["id"]
            assert row["actor_id"] == _admin_id()
        # payment_at = the payment's business date (its created_at).
        assert row["payment_at"].startswith(payment["created_at"][:10])

    def test_create_zero_commission_posts_one_row(self, api_client) -> None:
        record_id = _create_record(api_client)
        payment = self._post_payment(api_client, record_id, amount=1001, method="card")

        rows = _ledger_rows(payment["id"])
        assert len(rows) == 1  # нулевая комиссия строки не создаёт
        assert rows[0]["slot"] == "receipt"
        assert rows[0]["amount_kopecks"] == 100100
        assert rows[0]["cashbox_name"] == "Карта"
        assert _cashbox_balance(BUILTIN_CARD_ID) == 100100

    def test_create_backdated_payment_at_keeps_utc_now_posted_at(
        self, api_client,
    ) -> None:
        record_id = _create_record(api_client)
        payment = self._post_payment(
            api_client, record_id, amount=300, method="card",
            created_at="2026-06-01T12:00:00",
        )
        rows = _ledger_rows(payment["id"])
        assert rows[0]["payment_at"].startswith("2026-06-01 12:00:00")
        # posted_at = фактическое время проведения (UTC now), не дата платежа.
        assert rows[0]["posted_at"] >= "2026-"
        assert rows[0]["posted_at"] != rows[0]["payment_at"]

    # ── spec matrix «Платёж и история»: ревизии и обратные строки ─────

    def test_matrix_amount_cashbox_record_revisions(self, api_client) -> None:
        """Amount change → cashbox change → PUT with another record: each
        step reverses the current revision and posts revision+1; both
        cashboxes' balances and /payments/totals agree after EVERY step."""
        r1 = _create_record(api_client)
        r2 = _create_record_with_service(api_client, "Sculpture")
        cash_a = self._create_custom_cashbox(api_client, "Касса А")
        self._create_custom_cashbox(api_client, "Касса Б")  # посторонняя — не меняется

        # Step 0: POST 1001 ₽ @ 2.50% → rev1: +100100, −2503.
        payment = self._post_payment(api_client, r1, amount=1001, cashbox_id=cash_a["id"])
        pid = payment["id"]
        rows = _ledger_rows(pid)
        assert [(r["slot"], r["amount_kopecks"], r["posting_revision"]) for r in rows] == [
            ("receipt", 100100, 1),
            ("commission", -2503, 1),
        ]
        assert _cashbox_balance(cash_a["id"]) == 97597
        assert _cashbox_balance(BUILTIN_CARD_ID) == 0
        assert _totals(api_client, r1, r2) == {r1: 1001}

        # Step 1: PATCH amount 500 → rev2: reversals of rev1 + fresh rows.
        resp = api_client.patch(f"/api/v1/payments/{pid}", json={"amount": 500})
        assert resp.status_code == 200, resp.text
        rows = _ledger_rows(pid)
        assert [(r["slot"], r["amount_kopecks"], r["posting_revision"]) for r in rows] == [
            ("receipt", 100100, 1),
            ("commission", -2503, 1),
            ("reversal_receipt", -100100, 2),
            ("reversal_commission", 2503, 2),
            ("receipt", 50000, 2),
            ("commission", -1250, 2),
        ]
        assert _cashbox_balance(cash_a["id"]) == 48750
        assert _cashbox_balance(BUILTIN_CARD_ID) == 0
        assert _totals(api_client, r1, r2) == {r1: 500}

        # Step 2: PATCH cashbox → card (0%): rev3 reverses rev2 on «Касса А»,
        # fresh receipt lands on «Карта», commission row vanishes (0%).
        resp = api_client.patch(
            f"/api/v1/payments/{pid}", json={"cashbox_id": BUILTIN_CARD_ID},
        )
        assert resp.status_code == 200, resp.text
        rows = _ledger_rows(pid)
        by_rev3 = [r for r in rows if r["posting_revision"] == 3]
        assert [(r["slot"], r["amount_kopecks"], r["cashbox_id"]) for r in by_rev3] == [
            ("reversal_receipt", -50000, cash_a["id"]),
            ("reversal_commission", 1250, cash_a["id"]),
            ("receipt", 50000, BUILTIN_CARD_ID),
        ]
        assert all(r["cashbox_name"] == "Карта" for r in by_rev3 if r["slot"] == "receipt")
        assert _cashbox_balance(cash_a["id"]) == 0  # «Касса А» полностью развёрнута
        assert _cashbox_balance(BUILTIN_CARD_ID) == 50000
        assert _totals(api_client, r1, r2) == {r1: 500}

        # Step 3: PUT with ANOTHER record → rev4 with the FRESH service
        # snapshot (Sculpture), cashbox kept (no cashbox fields).
        resp = api_client.put(
            f"/api/v1/payments/{pid}",
            json={"record_id": r2, "amount": 500},
        )
        assert resp.status_code == 200, resp.text
        rows = _ledger_rows(pid)
        rev4 = [r for r in rows if r["posting_revision"] == 4]
        assert [(r["slot"], r["amount_kopecks"]) for r in rev4] == [
            ("reversal_receipt", -50000),
            ("receipt", 50000),
        ]
        assert rev4[1]["service_id"] != rows[0]["service_id"]
        assert rev4[1]["service_name"] == "Sculpture"
        assert _cashbox_balance(cash_a["id"]) == 0
        assert _cashbox_balance(BUILTIN_CARD_ID) == 50000
        assert _totals(api_client, r1, r2) == {r2: 500}

        # The source link stays stable across ALL revisions.
        assert {r["payment_source_id"] for r in rows} == {pid}

    # ── fixed commission — re-checked fresh on EVERY revision ─────────

    def test_fixed_commission_above_amount_422_on_create(self, api_client) -> None:
        """Фиксированная комиссия больше суммы → 422, ничего не создано."""
        record_id = _create_record(api_client)
        resp = api_client.post(
            "/api/v1/cashboxes",
            json={"name": "Фикс-касса", "commission_kind": "fixed",
                  "commission_fixed_kopecks": 15000},
        )
        assert resp.status_code == 201, resp.text
        cashbox = resp.json()

        resp = api_client.post(
            "/api/v1/payments",
            json={"record_id": record_id, "amount": 100, "cashbox_id": cashbox["id"]},
        )
        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == "VALIDATION_ERROR"
        assert "комиссия" in detail["message"].lower()
        # Ни платежа, ни строк журнала — состояние не изменилось.
        listing = api_client.get(f"/api/v1/payments?record_id={record_id}")
        assert listing.json()["items"] == []
        assert _cashbox_balance(cashbox["id"]) == 0

    def test_fixed_commission_above_amount_422_on_patch_nothing_changed(
        self, api_client,
    ) -> None:
        """Уменьшение суммы ниже фиксированной комиссии на ревизии → 422
        без проводок; сумма платежа остаётся прежней."""
        record_id = _create_record(api_client)
        resp = api_client.post(
            "/api/v1/cashboxes",
            json={"name": "Фикс-ревизия", "commission_kind": "fixed",
                  "commission_fixed_kopecks": 15000},
        )
        assert resp.status_code == 201, resp.text
        cashbox = resp.json()
        payment = self._post_payment(
            api_client, record_id, amount=200, cashbox_id=cashbox["id"],
        )
        before = _ledger_rows(payment["id"])

        resp = api_client.patch(f"/api/v1/payments/{payment['id']}", json={"amount": 100})
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == "VALIDATION_ERROR"
        assert _ledger_rows(payment["id"]) == before
        body = api_client.get(f"/api/v1/payments/{payment['id']}").json()
        assert body["amount"] == 200

    # ── identical PATCH/PUT — no-op without rows ──────────────────────

    def test_noop_patch_and_put_post_no_rows(self, api_client) -> None:
        record_id = _create_record(api_client)
        payment = self._post_payment(api_client, record_id, amount=300, method="card")
        before = _ledger_rows(payment["id"])
        assert len(before) == 1

        resp = api_client.patch(f"/api/v1/payments/{payment['id']}", json={"amount": 300})
        assert resp.status_code == 200, resp.text
        resp = api_client.put(
            f"/api/v1/payments/{payment['id']}",
            json={"record_id": record_id, "amount": 300},
        )
        assert resp.status_code == 200, resp.text
        resp = api_client.patch(
            f"/api/v1/payments/{payment['id']}",
            json={"cashbox_id": BUILTIN_CARD_ID},  # re-sent same cashbox
        )
        assert resp.status_code == 200, resp.text

        assert _ledger_rows(payment["id"]) == before  # ни строк, ни ревизии

    # ── broken record → service link — 409, nothing changed ──────────

    def test_broken_service_link_409_on_create(self, api_client) -> None:
        record_id = _create_record(api_client)
        query_db_params(
            "DELETE FROM services WHERE title='Oil Painting'", {},
        )

        resp = api_client.post(
            "/api/v1/payments",
            json={"record_id": record_id, "amount": 300, "method": "card"},
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == "PAYMENT_SERVICE_UNAVAILABLE"
        # Платёж и журнал не изменились.
        listing = api_client.get(f"/api/v1/payments?record_id={record_id}")
        assert listing.json()["items"] == []
        assert _cashbox_balance(BUILTIN_CARD_ID) == 0

    def test_broken_service_link_409_on_patch_nothing_changed(self, api_client) -> None:
        record_id = _create_record(api_client)
        payment = self._post_payment(api_client, record_id, amount=300, method="card")
        before = _ledger_rows(payment["id"])
        query_db_params(
            "DELETE FROM services WHERE title='Oil Painting'", {},
        )

        resp = api_client.patch(f"/api/v1/payments/{payment['id']}", json={"amount": 999})
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == "PAYMENT_SERVICE_UNAVAILABLE"
        assert _ledger_rows(payment["id"]) == before
        body = api_client.get(f"/api/v1/payments/{payment['id']}").json()
        assert body["amount"] == 300

    # ── legacy payments without a cashbox ─────────────────────────────

    def test_legacy_amount_edit_no_rows_no_link_check(self, api_client) -> None:
        record_id = _create_record(api_client)
        legacy = _insert_legacy_payment(record_id, amount=300)
        # The chain is broken — a legacy amount edit must NOT need it.
        query_db_params(
            "DELETE FROM services WHERE title='Oil Painting'", {},
        )

        resp = api_client.patch(f"/api/v1/payments/{legacy['id']}", json={"amount": 500})
        assert resp.status_code == 200, resp.text
        assert resp.json()["amount"] == 500
        assert resp.json()["cashbox_id"] is None
        assert resp.json()["method"] is None
        assert _ledger_rows(legacy["id"]) == []  # по-прежнему без проводок

    def test_legacy_cashbox_assignment_posts_revision_one(self, api_client) -> None:
        record_id = _create_record(api_client)
        legacy = _insert_legacy_payment(record_id, amount=300)

        resp = api_client.patch(
            f"/api/v1/payments/{legacy['id']}", json={"cashbox_id": BUILTIN_CARD_ID},
        )
        assert resp.status_code == 200, resp.text
        rows = _ledger_rows(legacy["id"])
        assert len(rows) == 1
        row = rows[0]
        assert row["slot"] == "receipt"
        assert row["amount_kopecks"] == 30000
        assert row["posting_revision"] == 1
        assert row["cashbox_id"] == BUILTIN_CARD_ID
        # Текущая услуга и текущий автор (админ в этой сессии).
        assert row["service_name"] == "Oil Painting"
        assert row["actor_id"] == _admin_id()

    # ── payment_at is immutable after create ──────────────────────────

    def test_payment_at_immutable_across_revisions(self, api_client) -> None:
        record_id = _create_record(api_client)
        payment = self._post_payment(
            api_client, record_id, amount=300, method="card",
            created_at="2026-06-01T12:00:00",
        )
        rows = _ledger_rows(payment["id"])
        assert all(r["payment_at"].startswith("2026-06-01 12:00:00") for r in rows)

        resp = api_client.patch(f"/api/v1/payments/{payment['id']}", json={"amount": 700})
        assert resp.status_code == 200, resp.text
        body = api_client.get(f"/api/v1/payments/{payment['id']}").json()
        assert body["created_at"].startswith("2026-06-01T12:00")  # дата неизменна
        rows = _ledger_rows(payment["id"])
        assert all(r["payment_at"].startswith("2026-06-01 12:00:00") for r in rows)

    # ── snapshots survive record transfer / service rename / archive ──

    def test_snapshot_survives_record_transfer_service_rename_archive(
        self, api_client,
    ) -> None:
        r1 = _create_record(api_client)
        r2 = _create_record_with_service(api_client, "Sculpture")
        payment = self._post_payment(api_client, r1, amount=300, method="card")
        before = _ledger_rows(payment["id"])
        assert before[0]["service_name"] == "Oil Painting"

        # Перенос записи в другое занятие (другая услуга) — проводок нет.
        record = api_client.get(f"/api/v1/records/{r1}").json()
        visits = [
            {"visitor_id": v["visitor_id"], "price": v["price"], "status": v["status"]}
            for v in record["visits"]
        ]
        resp = api_client.put(
            f"/api/v1/records/{r1}",
            json={
                "activity_id": api_client.get(f"/api/v1/records/{r2}").json()["activity_id"],
                "client_id": record["client_id"],
                "comment": record["comment"],
                "visits": visits,
            },
        )
        assert resp.status_code == 200, resp.text
        assert _ledger_rows(payment["id"]) == before

        # Переименование услуги — снимок в журнале не переписывается.
        service_id = before[0]["service_id"]
        resp = api_client.patch(
            f"/api/v1/services/{service_id}", json={"title": "Новое имя"},
        )
        assert resp.status_code == 200, resp.text
        assert _ledger_rows(payment["id"]) == before

        # Архивация услуги — тоже.
        resp = api_client.post(f"/api/v1/services/{service_id}/archive")
        assert resp.status_code == 200, resp.text
        assert _ledger_rows(payment["id"]) == before

    # ── master scope: postings run with the master as author ──────────

    def test_master_payment_posts_with_master_as_author(
        self, api_client, make_master,
    ) -> None:
        master = make_master()
        record_id = _create_record(api_client, master_id=master["staff_id"])

        resp = master["client"].post(
            "/api/v1/payments",
            json={"record_id": record_id, "amount": 300, "method": "card"},
        )
        assert resp.status_code == 201, resp.text
        payment = resp.json()
        rows = _ledger_rows(payment["id"])
        assert len(rows) == 1
        assert rows[0]["actor_id"] == master["id"]  # автор — мастер-пользователь

        resp = master["client"].patch(
            f"/api/v1/payments/{payment['id']}", json={"amount": 500},
        )
        assert resp.status_code == 200, resp.text
        rows = _ledger_rows(payment["id"])
        # rev1 receipt, then rev2 (reversal + fresh receipt) — card is 0%.
        assert [r["posting_revision"] for r in rows] == [1, 2, 2]
        assert all(r["actor_id"] == master["id"] for r in rows)


def _create_record_with_service(api_client, title: str) -> str:
    """A record on a FRESH activity/service named ``title`` (matrix helper)."""
    import uuid
    from datetime import UTC, datetime, timedelta

    master = api_client.post("/api/v1/staff", json=MASTER_PAYLOAD).json()
    service = api_client.post(
        "/api/v1/services", json={**SERVICE_PAYLOAD, "title": title},
    ).json()
    location = api_client.post("/api/v1/locations", json={
        **LOCATION_PAYLOAD,
        "short_title": f"loc-matrix-{uuid.uuid4().hex[:6]}",
    }).json()
    created_client = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD).json()
    visitor_data = {**VISITOR_PAYLOAD, "client_id": created_client["id"]}
    visitor1 = api_client.post("/api/v1/visitors", json=visitor_data).json()
    start = datetime.now(UTC) + timedelta(days=2)
    activity = api_client.post(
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
    ).json()
    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity["id"],
        "client_id": created_client["id"],
        "comment": "Matrix record",
        "visits": [
            {"visitor_id": visitor1["id"], "price": 1500, "status": "waiting"},
        ],
    })
    return record_resp.json()["id"]
