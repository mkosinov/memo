"""Tests for the cashboxes directory API (GH #850 Task 2, skeleton dispatch).

Covers the Task-2 scope of the plan: the paginated admin directory
(order ``name ASC, id ASC``, ledger balance + operations count per row,
archive-status filter, the ``PaginationParams`` brick incl. the
``per_page`` > 100 → 422 ceiling), the ``/active`` choice list
(admin + master, id/name ONLY — no balances, no commission rules),
create/patch with the schema-level rate-field exclusivity 422s, and the
idempotent archive/restore pair (200 no-op re-runs, 404
``CASHBOX_NOT_FOUND`` for unknown ids).

NOT in this dispatch (the next #850 line): the 409 name-uniqueness and
rate-lock rules, and the audit pair rows — the tests here pin the
skeleton CRUD only.

Ledger rows are seeded by DIRECT sqlite INSERT (no posting engine yet —
Task 4 builds it): the ``cashbox_operations`` table carries BEFORE
UPDATE/DELETE triggers, plain INSERTs are legal.

Guard convention notes:

* master sessions (the ``master_client`` fixture) hold NO
  ``cashboxes:*`` token → 403 on every admin route;
* the spec's «клиент получает 403» manifests in THIS codebase as 401:
  client personas ride the client-audience cookie that staff guards
  never read (the #584 cookie-name separation canon,
  ``test_my_client_name_api`` idiom) — pinned here with a valid staff
  token presented under the client cookie name.
"""

import sqlite3
import uuid as _uuid

import pytest

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import _db_file, insert_user

pytestmark = pytest.mark.api

CASHBOXES_URL = "/api/v1/cashboxes"
MASTER_PASSWORD = "master-pass-1"


# ─── helpers ───────────────────────────────────────────────────────────────────


def _make_cashbox(
    client,
    name: str,
    *,
    kind: str = "percent",
    bp: int | None = None,
    fixed: int | None = None,
) -> dict:
    """Create a cashbox through the API (the suite's default factory)."""
    payload: dict = {"name": name, "commission_kind": kind}
    if bp is not None:
        payload["commission_basis_points"] = bp
    if fixed is not None:
        payload["commission_fixed_kopecks"] = fixed
    resp = client.post(CASHBOXES_URL, json=payload)
    assert resp.status_code == 201, f"create cashbox failed: {resp.text}"
    return resp.json()


def _insert_operation(
    cashbox_id: str,
    amount_kopecks: int,
    *,
    operation_type: str = "payment",
    slot: str = "receipt",
) -> None:
    """Seed one ledger row directly (the posting engine is Task 4).

    Manual-style row: ``payment_source_id``/``posting_revision`` NULL —
    the posting-uniqueness index treats NULLs as distinct, so any number
    of these coexists.
    """
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(
            "INSERT INTO cashbox_operations "
            "(id, cashbox_id, amount_kopecks, operation_type, slot, "
            " payment_at, posted_at, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'), "
            "datetime('now'), datetime('now'))",
            (
                str(_uuid.uuid4()),
                cashbox_id,
                amount_kopecks,
                operation_type,
                slot,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def _archive(client, cashbox_id: str) -> dict:
    resp = client.post(f"{CASHBOXES_URL}/{cashbox_id}/archive")
    assert resp.status_code == 200, f"archive failed: {resp.text}"
    return resp.json()


@pytest.fixture
def master_client(api_client, login_as):
    """A client logged in as a master-role user (fresh row per test).

    The master role carries no ``cashboxes:*`` tokens (the directory is
    admin-only) but DOES carry ``payments:read`` — the /active token.
    """
    phone = f"+7999{_uuid.uuid4().hex[:7]}"
    insert_user(phone, hash_password(MASTER_PASSWORD), role="master")
    client = login_as(phone, MASTER_PASSWORD)
    yield client
    client.cookies.clear()


# ─── GET /api/v1/cashboxes — the admin directory ──────────────────────────────


class TestDirectoryList:
    def test_order_payload_and_stats(self, api_client) -> None:
        """Fixed ``name ASC, id ASC`` order; every row carries the commission
        rule, status and the REAL ledger aggregates (signed balance, count)."""
        percent = _make_cashbox(api_client, "Касса А", bp=250)
        fixed = _make_cashbox(api_client, "Касса Б", kind="fixed", fixed=3000)
        # Ledger history: +500 руб, -20 руб manual withdrawal on А.
        _insert_operation(percent["id"], 50000)
        _insert_operation(
            percent["id"], -2000, operation_type="withdrawal", slot="manual"
        )
        _insert_operation(fixed["id"], 30000)

        resp = api_client.get(CASHBOXES_URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 2
        assert [row["name"] for row in body["items"]] == ["Касса А", "Касса Б"]

        first = body["items"][0]
        assert first["id"] == percent["id"]
        assert first["commission_kind"] == "percent"
        assert first["commission_basis_points"] == 250
        assert first["commission_fixed_kopecks"] is None
        assert first["is_active"] is True
        assert first["balance_kopecks"] == 48000  # 50000 - 2000, signed sum
        assert first["operations_count"] == 2

        second = body["items"][1]
        assert second["commission_kind"] == "fixed"
        assert second["commission_fixed_kopecks"] == 3000
        assert second["balance_kopecks"] == 30000
        assert second["operations_count"] == 1

    def test_archived_excluded_by_default(self, api_client) -> None:
        live = _make_cashbox(api_client, "Касса А")
        gone = _make_cashbox(api_client, "Касса Б")
        _archive(api_client, gone["id"])

        resp = api_client.get(CASHBOXES_URL)
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [live["id"]]

    def test_status_filter_archived_and_all(self, api_client) -> None:
        live = _make_cashbox(api_client, "Касса А")
        archived = _make_cashbox(api_client, "Касса Б")
        _archive(api_client, archived["id"])

        resp = api_client.get(CASHBOXES_URL, params={"status": "archived"})
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [archived["id"]]
        assert resp.json()["items"][0]["is_active"] is False

        resp = api_client.get(CASHBOXES_URL, params={"status": "all"})
        assert resp.status_code == 200
        assert {row["id"] for row in resp.json()["items"]} == {live["id"], archived["id"]}

    def test_unknown_status_value_422(self, api_client) -> None:
        resp = api_client.get(CASHBOXES_URL, params={"status": "nope"})
        assert resp.status_code == 422, resp.text

    def test_pagination_pages(self, api_client) -> None:
        for name in ("Касса 1", "Касса 2", "Касса 3"):
            _make_cashbox(api_client, name)

        resp = api_client.get(CASHBOXES_URL, params={"page": 1, "per_page": 2})
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 3
        assert body["page"] == 1
        assert body["per_page"] == 2
        assert [row["name"] for row in body["items"]] == ["Касса 1", "Касса 2"]

        resp = api_client.get(CASHBOXES_URL, params={"page": 2, "per_page": 2})
        assert resp.status_code == 200
        body = resp.json()
        assert [row["name"] for row in body["items"]] == ["Касса 3"]

        resp = api_client.get(CASHBOXES_URL, params={"page": 99, "per_page": 2})
        assert resp.status_code == 200
        assert resp.json()["items"] == []

    def test_per_page_over_100_is_422(self, api_client) -> None:
        resp = api_client.get(CASHBOXES_URL, params={"per_page": 101})
        assert resp.status_code == 422, resp.text

    def test_per_page_100_boundary_ok(self, api_client) -> None:
        resp = api_client.get(CASHBOXES_URL, params={"per_page": 100})
        assert resp.status_code == 200, resp.text

    def test_id_narrowing(self, api_client) -> None:
        """``?id=`` repeated keys narrow to the UUID set (#232 brick)."""
        first = _make_cashbox(api_client, "Касса А")
        second = _make_cashbox(api_client, "Касса Б")
        _make_cashbox(api_client, "Касса В")

        resp = api_client.get(CASHBOXES_URL, params={"id": [first["id"], second["id"]]})
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 2
        assert [row["name"] for row in body["items"]] == ["Касса А", "Касса Б"]

    def test_master_403_on_list(self, master_client) -> None:
        resp = master_client.get(CASHBOXES_URL)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_client_jar_not_read_on_list(self, api_client) -> None:
        """A CLIENT persona never reaches the admin directory.

        The spec phrase «клиент получает 403» lives at the permission
        layer for staff sessions; a client-audience session is refused
        EARLIER — staff guards read only ``memo_staff_session``
        (#584 cookie separation), so even a VALID staff token presented
        under the client cookie name is 401 (the canon pin of
        ``test_my_client_name_api``).
        """
        staff_token = api_client.cookies.get("memo_staff_session")
        assert staff_token, "api_client fixture must arrive logged in"
        api_client.cookies.clear()
        api_client.cookies.set("memo_client_session", staff_token)

        resp = api_client.get(CASHBOXES_URL)
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── GET /api/v1/cashboxes/active — the payment-form choice list ──────────────


class TestActiveList:
    def test_master_sees_active_id_name_only(self, api_client, master_client) -> None:
        first = _make_cashbox(api_client, "Касса А", bp=250)
        second = _make_cashbox(api_client, "Касса Б", kind="fixed", fixed=3000)
        third = _make_cashbox(api_client, "Касса В")
        _archive(api_client, third["id"])
        _insert_operation(first["id"], 70000)

        resp = master_client.get(f"{CASHBOXES_URL}/active")
        assert resp.status_code == 200, resp.text
        items = resp.json()
        assert [row["name"] for row in items] == ["Касса А", "Касса Б"]
        assert {row["id"] for row in items} == {first["id"], second["id"]}
        # The payload boundary: id/name ONLY — no balances, no rules.
        for row in items:
            assert set(row.keys()) == {"id", "name"}

    def test_admin_sees_active_list_too(self, api_client) -> None:
        _make_cashbox(api_client, "Касса А")
        resp = api_client.get(f"{CASHBOXES_URL}/active")
        assert resp.status_code == 200, resp.text
        assert [row["name"] for row in resp.json()] == ["Касса А"]

    def test_empty_after_archiving_all(self, api_client, master_client) -> None:
        """#850 US-7: an ALL-archived directory is a valid EMPTY body."""
        for name in ("Касса А", "Касса Б"):
            cashbox = _make_cashbox(api_client, name)
            _archive(api_client, cashbox["id"])

        resp = master_client.get(f"{CASHBOXES_URL}/active")
        assert resp.status_code == 200, resp.text
        assert resp.json() == []

    def test_anonymous_401(self, app) -> None:
        from fastapi.testclient import TestClient

        resp = TestClient(app).get(f"{CASHBOXES_URL}/active")
        assert resp.status_code == 401, resp.text


# ─── POST /api/v1/cashboxes — create ──────────────────────────────────────────


class TestCreate:
    def test_percent_defaults_zero_commission(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "  Касса   Новая  ", "commission_kind": "percent"}
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["name"] == "Касса Новая"  # normalized (trim + collapse)
        assert body["commission_kind"] == "percent"
        assert body["commission_basis_points"] == 0
        assert body["commission_fixed_kopecks"] is None
        assert body["is_active"] is True
        assert body["balance_kopecks"] == 0
        assert body["operations_count"] == 0

    def test_percent_with_explicit_rate(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={"name": "Касса", "commission_kind": "percent", "commission_basis_points": 250},
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["commission_basis_points"] == 250

    def test_fixed_requires_amount(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={"name": "Касса", "commission_kind": "fixed", "commission_fixed_kopecks": 3000},
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["commission_kind"] == "fixed"
        assert body["commission_fixed_kopecks"] == 3000

    def test_fixed_without_amount_422(self, api_client) -> None:
        resp = api_client.post(CASHBOXES_URL, json={"name": "Касса", "commission_kind": "fixed"})
        assert resp.status_code == 422, resp.text

    def test_percent_rejects_fixed_field_422(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={
                "name": "Касса",
                "commission_kind": "percent",
                "commission_fixed_kopecks": 3000,
            },
        )
        assert resp.status_code == 422, resp.text

    def test_fixed_rejects_basis_points_422(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={
                "name": "Касса",
                "commission_kind": "fixed",
                "commission_fixed_kopecks": 3000,
                "commission_basis_points": 250,
            },
        )
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("bp", [-1, 10001])
    def test_basis_points_out_of_range_422(self, api_client, bp: int) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={"name": "Касса", "commission_kind": "percent", "commission_basis_points": bp},
        )
        assert resp.status_code == 422, resp.text

    def test_negative_fixed_amount_422(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={
                "name": "Касса",
                "commission_kind": "fixed",
                "commission_fixed_kopecks": -1,
            },
        )
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("name", ["", "   ", "А" * 101])
    def test_bad_name_422(self, api_client, name: str) -> None:
        resp = api_client.post(CASHBOXES_URL, json={"name": name, "commission_kind": "percent"})
        assert resp.status_code == 422, resp.text

    def test_unknown_field_rejected(self, api_client) -> None:
        resp = api_client.post(
            CASHBOXES_URL,
            json={"name": "Касса", "commission_kind": "percent", "legacy_code": "cash"},
        )
        assert resp.status_code == 422, resp.text

    def test_master_403_on_create(self, master_client) -> None:
        resp = master_client.post(
            CASHBOXES_URL, json={"name": "Касса", "commission_kind": "percent"}
        )
        assert resp.status_code == 403, resp.text


# ─── PATCH /api/v1/cashboxes/{id} — name + commission rule only ───────────────


class TestPatch:
    def test_rename_with_history_keeps_stats(self, api_client) -> None:
        """The response carries REAL aggregates — the refetch-with-stats
        idiom (a bare ORM revalidate would blank them to the defaults)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 10000)
        _insert_operation(cashbox["id"], 5000)

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"name": "  Касса   Б "}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["name"] == "Касса Б"
        assert body["balance_kopecks"] == 15000
        assert body["operations_count"] == 2
        assert body["commission_basis_points"] == 0  # untouched

    def test_patch_percent_rate(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 150}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["commission_basis_points"] == 150
        assert resp.json()["commission_kind"] == "percent"

    def test_patch_fixed_amount(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", kind="fixed", fixed=1000)
        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_fixed_kopecks": 3000}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["commission_fixed_kopecks"] == 3000

    def test_patch_kind_with_matching_rate(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}",
            json={"commission_kind": "percent", "commission_basis_points": 500},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["commission_kind"] == "percent"
        assert body["commission_basis_points"] == 500

    @pytest.mark.parametrize(
        "payload",
        [
            pytest.param({"commission_basis_points": None}, id="explicit-null-bp"),
            pytest.param({"commission_fixed_kopecks": None}, id="explicit-null-fixed"),
            pytest.param(
                {"commission_basis_points": 250, "commission_fixed_kopecks": 3000},
                id="both-rate-fields",
            ),
            pytest.param(
                {"commission_kind": "fixed", "commission_basis_points": 250},
                id="fixed-kind-with-bp",
            ),
            pytest.param(
                {"commission_kind": "percent", "commission_fixed_kopecks": 3000},
                id="percent-kind-with-fixed",
            ),
            pytest.param({"commission_basis_points": 10001}, id="bp-over-ceiling"),
            pytest.param({"commission_basis_points": -1}, id="bp-negative"),
            pytest.param({"commission_fixed_kopecks": -5}, id="fixed-negative"),
            pytest.param({"is_active": False}, id="status-field-banned"),
            pytest.param({"balance_kopecks": 100}, id="balance-field-banned"),
            pytest.param({"legacy_code": "cash"}, id="unknown-field"),
        ],
    )
    def test_patch_exclusivity_and_guards_422(self, api_client, payload: dict) -> None:
        """Field-exclusivity 422 matrix: ONE matching rate field max, no
        nulls, no out-of-range rates, status/balance untouchable via PATCH
        (they move only through archive/restore and the ledger)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.patch(f"{CASHBOXES_URL}/{cashbox['id']}", json=payload)
        assert resp.status_code == 422, f"{payload} must 422: {resp.text}"

    def test_unknown_id_404(self, api_client) -> None:
        resp = api_client.patch(
            f"{CASHBOXES_URL}/{_uuid.uuid4()}", json={"name": "Касса"}
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NOT_FOUND.value

    def test_master_403_on_patch(self, master_client, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = master_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"name": "Касса Б"}
        )
        assert resp.status_code == 403, resp.text


# ─── archive / restore — the idempotent dictionary pair ───────────────────────


class TestArchiveRestore:
    def test_archive_then_restore_roundtrip(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 25000)

        archived = _archive(api_client, cashbox["id"])
        assert archived["is_active"] is False
        assert archived["balance_kopecks"] == 25000  # history survives

        # Hidden from the default directory and /active, visible archived.
        listed = api_client.get(CASHBOXES_URL).json()
        assert [row["id"] for row in listed["items"]] == []
        active = api_client.get(f"{CASHBOXES_URL}/active").json()
        assert active == []

        resp = api_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/restore")
        assert resp.status_code == 200, resp.text
        restored = resp.json()
        assert restored["is_active"] is True
        assert restored["balance_kopecks"] == 25000

        listed = api_client.get(CASHBOXES_URL).json()
        assert [row["id"] for row in listed["items"]] == [cashbox["id"]]

    def test_re_archive_is_idempotent_200(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 10000)
        assert _archive(api_client, cashbox["id"])["is_active"] is False

        again = _archive(api_client, cashbox["id"])
        assert again["is_active"] is False
        assert again["balance_kopecks"] == 10000
        assert again["operations_count"] == 1

    def test_re_restore_is_idempotent_200(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")

        resp = api_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True  # was already active — no-op

    def test_archive_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{CASHBOXES_URL}/{_uuid.uuid4()}/archive")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NOT_FOUND.value

    def test_restore_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{CASHBOXES_URL}/{_uuid.uuid4()}/restore")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NOT_FOUND.value

    def test_master_403_on_archive_and_restore(self, master_client, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")

        resp = master_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/archive")
        assert resp.status_code == 403, resp.text

        resp = master_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/restore")
        assert resp.status_code == 403, resp.text
