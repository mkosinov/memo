"""Tests for the cashboxes directory API (GH #850 Task 2).

Covers the Task-2 scope of the plan: the paginated admin directory
(order ``name ASC, id ASC``, ledger balance + operations count per row,
archive-status filter, the ``PaginationParams`` brick incl. the
``per_page`` > 100 → 422 ceiling), the ``/active`` choice list
(admin + master, id/name ONLY — no balances, no commission rules),
create/patch with the schema-level rate-field exclusivity 422s, and the
idempotent archive/restore pair (200 no-op re-runs, 404
``CASHBOX_NOT_FOUND`` for unknown ids) — plus the directory business
rules (the second Task-2 dispatch line):

* active-name uniqueness — case- and edge-space-insensitive 409
  ``CASHBOX_NAME_CONFLICT`` on create/rename, an ARCHIVED name never
  blocks, a restore colliding with a live name → 409 with the state
  unchanged (and the rename-frees-name way out);
* the rate lock — after ANY ``payment`` ledger row (a reversed payment
  still locks — the row persists) a rule-changing PATCH → 409
  ``CASHBOX_RATE_LOCKED``; manual-only history does not lock, renames
  and no-op rate patches stay allowed;
* the audit pairs — ``entity=cashboxes`` rows for
  create/update/archive/restore with the admin author and the
  old/new commission rule in ``changes`` (create snapshot, update
  diff; archive/restore are action-only per the generic idiom).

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

import json
import sqlite3
import uuid as _uuid

import pytest

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import ADMIN_PHONE, _db_file, insert_user, query_db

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


# ─── active-name uniqueness — 409 CASHBOX_NAME_CONFLICT ───────────────────────


class TestNameUniqueness:
    """Uniqueness among ACTIVE cashboxes, case- and edge-space-insensitive
    (the partial index keys on ``lower(trim(name))`` WHERE is_active = 1)."""

    def test_duplicate_active_name_409(self, api_client) -> None:
        _make_cashbox(api_client, "Выручка")
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "Выручка", "commission_kind": "percent"}
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NAME_CONFLICT.value

    def test_case_insensitive_conflict_409(self, api_client) -> None:
        _make_cashbox(api_client, "Касса А")
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "касса а", "commission_kind": "percent"}
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NAME_CONFLICT.value

    def test_edge_spaces_conflict_409(self, api_client) -> None:
        """Surrounding spaces normalize away at the schema, so the payload
        collides with the stored trimmed name exactly like the index does."""
        _make_cashbox(api_client, "Касса А")
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "  Касса А  ", "commission_kind": "percent"}
        )
        assert resp.status_code == 409, resp.text

    def test_create_conflict_leaves_state_unchanged(self, api_client) -> None:
        """A 409 create writes nothing: the directory keeps exactly the
        pre-conflict rows (the «состояние не меняется» contract)."""
        _make_cashbox(api_client, "Касса А")
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "Касса А", "commission_kind": "percent"}
        )
        assert resp.status_code == 409, resp.text
        listed = api_client.get(CASHBOXES_URL).json()
        assert listed["total"] == 1
        assert [row["name"] for row in listed["items"]] == ["Касса А"]

    def test_archived_name_does_not_block_create(self, api_client) -> None:
        """An ARCHIVED cashbox frees its name — the partial index covers
        active rows only, a new cashbox reuses the name."""
        archived = _make_cashbox(api_client, "Старая")
        _archive(api_client, archived["id"])

        resp = api_client.post(
            CASHBOXES_URL, json={"name": "Старая", "commission_kind": "percent"}
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["id"] != archived["id"]

    def test_rename_to_taken_name_409(self, api_client) -> None:
        first = _make_cashbox(api_client, "Касса А")
        _make_cashbox(api_client, "Касса Б")

        resp = api_client.patch(f"{CASHBOXES_URL}/{first['id']}", json={"name": "Касса Б"})
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NAME_CONFLICT.value
        # The failed rename changed nothing.
        assert api_client.get(CASHBOXES_URL).json()["items"][0]["name"] == "Касса А"

    def test_rename_to_own_case_variant_ok(self, api_client) -> None:
        """A rename to the row's OWN case-variant never conflicts (the
        precheck excludes the renamed row itself, the specialty idiom)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.patch(f"{CASHBOXES_URL}/{cashbox['id']}", json={"name": "касса а"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "касса а"

    def test_restore_conflict_409_state_unchanged(self, api_client) -> None:
        """Restoring into a name now held by an ACTIVE cashbox → 409 with
        the restoring row still archived (no partial state change)."""
        first = _make_cashbox(api_client, "Общая")
        _archive(api_client, first["id"])
        second = _make_cashbox(api_client, "Общая")  # legal — first is archived

        resp = api_client.post(f"{CASHBOXES_URL}/{first['id']}/restore")
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NAME_CONFLICT.value

        listed = api_client.get(CASHBOXES_URL, params={"status": "archived"}).json()
        assert [row["id"] for row in listed["items"]] == [first["id"]]
        live = api_client.get(CASHBOXES_URL).json()
        assert [row["id"] for row in live["items"]] == [second["id"]]

    def test_rename_frees_name_then_restore_ok(self, api_client) -> None:
        """The spec's way out of a restore conflict: rename the other
        cashbox first, the restore then succeeds."""
        first = _make_cashbox(api_client, "Общая")
        _archive(api_client, first["id"])
        second = _make_cashbox(api_client, "Общая")

        freed = api_client.patch(f"{CASHBOXES_URL}/{second['id']}", json={"name": "Общая 2"})
        assert freed.status_code == 200, freed.text

        resp = api_client.post(f"{CASHBOXES_URL}/{first['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True


# ─── rate lock — 409 CASHBOX_RATE_LOCKED ──────────────────────────────────────


class TestRateLock:
    """A rule-changing PATCH is refused once ANY ``payment`` ledger row
    exists — even a reversed one (the immutable row persists); manual
    ``withdrawal``/``adjustment`` history does not lock."""

    def test_kind_change_locked_after_payment_409(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        _insert_operation(cashbox["id"], 50000)  # payment/receipt row

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}",
            json={"commission_kind": "fixed", "commission_fixed_kopecks": 1000},
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_RATE_LOCKED.value

    def test_percent_value_change_locked_409(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        _insert_operation(cashbox["id"], 50000)

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 500}
        )
        assert resp.status_code == 409, resp.text

    def test_fixed_value_change_locked_409(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", kind="fixed", fixed=1000)
        _insert_operation(cashbox["id"], 50000)

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_fixed_kopecks": 3000}
        )
        assert resp.status_code == 409, resp.text

    def test_locked_even_after_reversal_rows(self, api_client) -> None:
        """A later-cancelled payment still locks: the reversal ADDED
        rows, the original ``payment`` row persists in the ledger."""
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        _insert_operation(cashbox["id"], 50000)
        _insert_operation(
            cashbox["id"], -50000, operation_type="reversal", slot="reversal_receipt"
        )

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 100}
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_RATE_LOCKED.value

    def test_manual_history_does_not_lock(self, api_client) -> None:
        """Withdrawal/adjustment rows never freeze the rule — only real
        ``payment`` postings do (spec: ручные операции не блокируют)."""
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        _insert_operation(
            cashbox["id"], -2000, operation_type="withdrawal", slot="manual"
        )
        _insert_operation(
            cashbox["id"], 1000, operation_type="adjustment", slot="manual"
        )

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 500}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["commission_basis_points"] == 500

    def test_rename_allowed_when_locked(self, api_client) -> None:
        """The lock guards the RULE only — the name stays editable (the
        spec's rename-frees-name restore path depends on it)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 50000)

        resp = api_client.patch(f"{CASHBOXES_URL}/{cashbox['id']}", json={"name": "Касса Б"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Касса Б"
        # The rule is untouched by the rename.
        assert resp.json()["commission_basis_points"] == 0

    def test_noop_rate_allowed_when_locked(self, api_client) -> None:
        """Re-sending the CURRENT rate value is not a rule change — the
        PATCH passes and journals nothing."""
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        _insert_operation(cashbox["id"], 50000)

        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 250}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["commission_basis_points"] == 250


# ─── audit pairs — entity=cashboxes ───────────────────────────────────────────


def _admin_id() -> str:
    """The fixture admin's users.id — the journal author of API calls."""
    return query_db(f"SELECT id FROM users WHERE phone='{ADMIN_PHONE}'")[0]["id"]


def _cashbox_audit_rows() -> list[dict]:
    """All cashbox journal rows in commit order (the append-only read)."""
    return query_db(
        "SELECT user_id, user_role, action, entity, entity_id, entity_label, changes "
        "FROM audit_logs WHERE entity='cashboxes' ORDER BY rowid"
    )


class TestAudit:
    """create/update journal rows are auto-collected (the create snapshot
    carries the commission rule; update diffs old/new); archive/restore
    are the inherited explicit action-only marks."""

    def test_create_journals_rule_snapshot(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)

        rows = _cashbox_audit_rows()
        assert len(rows) == 1, f"exactly one journal row expected: {rows}"
        row = rows[0]
        assert row["action"] == "create"
        assert row["entity_id"] == cashbox["id"]
        assert row["user_id"] == _admin_id()
        assert row["user_role"] == "admin"
        assert row["entity_label"] == "Касса А"
        changes = json.loads(row["changes"])
        assert changes["name"] == [None, "Касса А"]
        assert changes["commission_kind"] == [None, "percent"]
        assert changes["commission_basis_points"] == [None, 250]
        assert changes["commission_fixed_kopecks"] == [None, None]
        # is_active stays OUT of the create snapshot (#850 review: it is
        # always true at create; the signature snapshot budget is 4 fields,
        # archive/restore are explicit-action rows without a snapshot).

    def test_update_journals_old_new_rate(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        resp = api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 500}
        )
        assert resp.status_code == 200, resp.text

        rows = [r for r in _cashbox_audit_rows() if r["action"] == "update"]
        assert len(rows) == 1, f"one update row expected: {rows}"
        changes = json.loads(rows[0]["changes"])
        assert changes == {"commission_basis_points": [250, 500]}

    def test_rename_journals_name_pair_only(self, api_client) -> None:
        """A rename diff carries the name pair — the rule fields never
        enter (no-op fields never journal, §5.1)."""
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        resp = api_client.patch(f"{CASHBOXES_URL}/{cashbox['id']}", json={"name": "Касса Б"})
        assert resp.status_code == 200, resp.text

        rows = [r for r in _cashbox_audit_rows() if r["action"] == "update"]
        assert len(rows) == 1, f"one update row expected: {rows}"
        assert json.loads(rows[0]["changes"]) == {"name": ["Касса А", "Касса Б"]}

    def test_noop_patch_journals_nothing(self, api_client) -> None:
        """Re-sending the same rate value changes nothing — no journal
        row at all (the repository diff drops no-op payloads)."""
        cashbox = _make_cashbox(api_client, "Касса А", bp=250)
        api_client.patch(
            f"{CASHBOXES_URL}/{cashbox['id']}", json={"commission_basis_points": 250}
        )
        assert [r["action"] for r in _cashbox_audit_rows()] == ["create"]

    def test_archive_restore_explicit_actions(self, api_client) -> None:
        """Archive/restore journal their EXPLICIT action rows (the
        generic §4.6 idiom: action-only, changes stored as null)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _archive(api_client, cashbox["id"])
        resp = api_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/restore")
        assert resp.status_code == 200, resp.text

        actions = [r["action"] for r in _cashbox_audit_rows()]
        assert actions == ["create", "archive", "restore"]
        for row in _cashbox_audit_rows()[1:]:
            assert json.loads(row["changes"]) is None, row
            assert row["entity_id"] == cashbox["id"]
            assert row["user_id"] == _admin_id()

    def test_failed_conflict_journals_nothing(self, api_client) -> None:
        """A 409 (name conflict) rolls back — no journal row for the
        failed mutation (log and mutation share one transaction); the
        earlier successful create keeps its (only) row."""
        first = _make_cashbox(api_client, "Касса А")
        resp = api_client.post(
            CASHBOXES_URL, json={"name": "Касса А", "commission_kind": "percent"}
        )
        assert resp.status_code == 409, resp.text
        rows = _cashbox_audit_rows()
        assert len(rows) == 1, f"only the successful create is journaled: {rows}"
        assert rows[0]["entity_id"] == first["id"]
