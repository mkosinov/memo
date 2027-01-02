"""Tests for the accounts directory API (#913 — the renamed #850 cashbox).

Covers the Task-2 (step 1) scope of the plan: the paginated admin
directory (order ``name ASC, id ASC``, ledger balance + operations count
per row, archive-status filter, the ``PaginationParams`` brick incl. the
``per_page`` > 100 → 422 ceiling), create/patch with the NAME-ONLY
contract (#913: the commission rule moved to the payment method — any
``commission_*`` payload is an unknown-field 422, the 409
the #850 rate-lock path is gone with the rate lock), and the
idempotent archive/restore pair (200 no-op re-runs, 404
``ACCOUNT_NOT_FOUND`` for unknown ids) — plus the directory business
rule and the #850 coverage carried over:

* active-name uniqueness — case- and edge-space-insensitive 409
  ``ACCOUNT_NAME_CONFLICT`` on create/rename, an ARCHIVED name never
  blocks, a restore colliding with a live name → 409 with the state
  unchanged (and the rename-frees-name way out);
* the NEW #913 operations-history snapshots — ``GET /{id}/operations``
  returns ``payment_method_id`` / ``payment_method_name`` /
  ``commission_rate`` from the ledger columns, NULL on non-commission /
  manual rows;
* the audit pairs — ``entity=accounts`` rows for
  create/update/archive/restore with the admin author (create snapshot
  carries the name, update diffs old/new name; archive/restore are
  action-only per the generic idiom).

NO ``/active`` tests — the endpoint is REMOVED (#913): payment-method
selection moved to the payment-methods vertical.

Ledger rows are seeded by DIRECT sqlite INSERT (no posting engine yet —
Task 4 builds it): the ``account_operations`` table carries BEFORE
UPDATE/DELETE triggers, plain INSERTs are legal.

Guard convention notes:

* master sessions (the ``master_client`` fixture) hold NO
  ``accounts:*`` token → 403 on every admin route;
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

ACCOUNTS_URL = "/api/v1/accounts"
MASTER_PASSWORD = "master-pass-1"


# ─── helpers ───────────────────────────────────────────────────────────────────


def _make_account(
    client,
    name: str,
) -> dict:
    """Create an account through the API (the suite's default factory)."""
    resp = client.post(ACCOUNTS_URL, json={"name": name})
    assert resp.status_code == 201, f"create account failed: {resp.text}"
    return resp.json()


def _insert_operation(
    account_id: str,
    amount_kopecks: int,
    *,
    operation_type: str = "payment",
    slot: str = "receipt",
    payment_method_id: str | None = None,
    payment_method_name: str | None = None,
    commission_rate: str | None = None,
    posted_at: str = "2027-01-01 10:00:00",
) -> None:
    """Seed one ledger row directly (the posting engine is Task 4).

    Manual-style row: ``payment_source_id``/``posting_revision`` NULL —
    the posting-uniqueness index treats NULLs as distinct, so any number
    of these coexists. The #913 snapshots ride their plain columns.
    ``posted_at`` pins the ledger position explicitly (the issued order
    is ``posted_at DESC, id DESC`` — random row ids make same-second
    inserts nondeterministic, so multi-row tests pass distinct times).
    """
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(
            "INSERT INTO account_operations "
            "(id, account_id, amount_kopecks, operation_type, slot, "
            " payment_method_id, payment_method_name, commission_rate, "
            " payment_at, posted_at, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, "
            ":posted_at, :posted_at, "
            "datetime('now'), datetime('now'))",
            (
                str(_uuid.uuid4()),
                account_id,
                amount_kopecks,
                operation_type,
                slot,
                payment_method_id,
                payment_method_name,
                commission_rate,
                posted_at,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def _archive(client, account_id: str) -> dict:
    resp = client.post(f"{ACCOUNTS_URL}/{account_id}/archive")
    assert resp.status_code == 200, f"archive failed: {resp.text}"
    return resp.json()


@pytest.fixture
def master_client(api_client, login_as):
    """A client logged in as a master-role user (fresh row per test).

    The master role carries no ``accounts:*`` tokens (the directory is
    admin-only, #913 spec «API и безопасность»).
    """
    phone = f"+7999{_uuid.uuid4().hex[:7]}"
    insert_user(phone, hash_password(MASTER_PASSWORD), role="master")
    client = login_as(phone, MASTER_PASSWORD)
    yield client
    client.cookies.clear()


# ─── GET /api/v1/accounts — the admin directory ───────────────────────────────


class TestDirectoryList:
    def test_order_payload_and_stats(self, api_client) -> None:
        """Fixed ``name ASC, id ASC`` order; every row carries the status and
        the REAL ledger aggregates (signed balance, count)."""
        first = _make_account(api_client, "Счёт А")
        second = _make_account(api_client, "Счёт Б")
        # Ledger history: +500 руб, -20 руб manual withdrawal on А.
        _insert_operation(first["id"], 50000)
        _insert_operation(
            first["id"], -2000, operation_type="withdrawal", slot="manual"
        )
        _insert_operation(second["id"], 30000)

        resp = api_client.get(ACCOUNTS_URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 2
        assert [row["name"] for row in body["items"]] == ["Счёт А", "Счёт Б"]

        row = body["items"][0]
        assert row["id"] == first["id"]
        assert row["is_active"] is True
        assert row["balance_kopecks"] == 48000  # 50000 - 2000, signed sum
        assert row["operations_count"] == 2

        row = body["items"][1]
        assert row["balance_kopecks"] == 30000
        assert row["operations_count"] == 1

    def test_no_commission_fields_in_response(self, api_client) -> None:
        """The commission rule moved to the payment method (#913): the
        directory row carries no ``commission_*`` fields at all."""
        _make_account(api_client, "Счёт А")
        row = api_client.get(ACCOUNTS_URL).json()["items"][0]
        assert "commission_kind" not in row
        assert "commission_basis_points" not in row
        assert "commission_fixed_kopecks" not in row

    def test_archived_excluded_by_default(self, api_client) -> None:
        live = _make_account(api_client, "Счёт А")
        gone = _make_account(api_client, "Счёт Б")
        _archive(api_client, gone["id"])

        resp = api_client.get(ACCOUNTS_URL)
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [live["id"]]

    def test_status_filter_archived_and_all(self, api_client) -> None:
        live = _make_account(api_client, "Счёт А")
        archived = _make_account(api_client, "Счёт Б")
        _archive(api_client, archived["id"])

        resp = api_client.get(ACCOUNTS_URL, params={"status": "archived"})
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [archived["id"]]
        assert resp.json()["items"][0]["is_active"] is False

        resp = api_client.get(ACCOUNTS_URL, params={"status": "all"})
        assert resp.status_code == 200
        assert {row["id"] for row in resp.json()["items"]} == {live["id"], archived["id"]}

    def test_unknown_status_value_422(self, api_client) -> None:
        resp = api_client.get(ACCOUNTS_URL, params={"status": "nope"})
        assert resp.status_code == 422, resp.text

    def test_pagination_pages(self, api_client) -> None:
        for name in ("Счёт 1", "Счёт 2", "Счёт 3"):
            _make_account(api_client, name)

        resp = api_client.get(ACCOUNTS_URL, params={"page": 1, "per_page": 2})
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 3
        assert body["page"] == 1
        assert body["per_page"] == 2
        assert [row["name"] for row in body["items"]] == ["Счёт 1", "Счёт 2"]

        resp = api_client.get(ACCOUNTS_URL, params={"page": 2, "per_page": 2})
        assert resp.status_code == 200
        body = resp.json()
        assert [row["name"] for row in body["items"]] == ["Счёт 3"]

        resp = api_client.get(ACCOUNTS_URL, params={"page": 99, "per_page": 2})
        assert resp.status_code == 200
        assert resp.json()["items"] == []

    def test_per_page_over_100_is_422(self, api_client) -> None:
        resp = api_client.get(ACCOUNTS_URL, params={"per_page": 101})
        assert resp.status_code == 422, resp.text

    def test_per_page_100_boundary_ok(self, api_client) -> None:
        resp = api_client.get(ACCOUNTS_URL, params={"per_page": 100})
        assert resp.status_code == 200, resp.text

    def test_id_narrowing(self, api_client) -> None:
        """``?id=`` repeated keys narrow to the UUID set (#232 brick)."""
        first = _make_account(api_client, "Счёт А")
        second = _make_account(api_client, "Счёт Б")
        _make_account(api_client, "Счёт В")

        resp = api_client.get(ACCOUNTS_URL, params={"id": [first["id"], second["id"]]})
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 2
        assert [row["name"] for row in body["items"]] == ["Счёт А", "Счёт Б"]

    def test_master_403_on_list(self, master_client) -> None:
        resp = master_client.get(ACCOUNTS_URL)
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

        resp = api_client.get(ACCOUNTS_URL)
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── POST /api/v1/accounts — create ───────────────────────────────────────────


class TestCreate:
    def test_name_normalization_and_defaults(self, api_client) -> None:
        resp = api_client.post(ACCOUNTS_URL, json={"name": "  Счёт   Новый  "})
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["name"] == "Счёт Новый"  # normalized (trim + collapse)
        assert body["is_active"] is True
        assert body["balance_kopecks"] == 0
        assert body["operations_count"] == 0

    def test_commission_field_is_unknown_422(self, api_client) -> None:
        """#913: the commission rule lives on the payment method — a
        stale ``commission_*`` payload is an unknown field (422)."""
        for extra in (
            {"commission_kind": "percent"},
            {"commission_basis_points": 250},
            {"commission_fixed_kopecks": 3000},
        ):
            resp = api_client.post(ACCOUNTS_URL, json={"name": "Счёт", **extra})
            assert resp.status_code == 422, f"{extra} must 422: {resp.text}"

    def test_unknown_field_rejected(self, api_client) -> None:
        resp = api_client.post(ACCOUNTS_URL, json={"name": "Счёт", "legacy_code": "cash"})
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("name", ["", "   ", "А" * 101])
    def test_bad_name_422(self, api_client, name: str) -> None:
        resp = api_client.post(ACCOUNTS_URL, json={"name": name})
        assert resp.status_code == 422, resp.text

    def test_master_403_on_create(self, master_client) -> None:
        resp = master_client.post(ACCOUNTS_URL, json={"name": "Счёт"})
        assert resp.status_code == 403, resp.text


# ─── PATCH /api/v1/accounts/{id} — name only ──────────────────────────────────


class TestPatch:
    def test_rename_with_history_keeps_stats(self, api_client) -> None:
        """The response carries REAL aggregates — the refetch-with-stats
        idiom (a bare ORM revalidate would blank them to the defaults)."""
        account = _make_account(api_client, "Счёт А")
        _insert_operation(account["id"], 10000)
        _insert_operation(account["id"], 5000)

        resp = api_client.patch(
            f"{ACCOUNTS_URL}/{account['id']}", json={"name": "  Счёт   Б "}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["name"] == "Счёт Б"
        assert body["balance_kopecks"] == 15000
        assert body["operations_count"] == 2

    @pytest.mark.parametrize(
        "payload",
        [
            pytest.param({"commission_kind": "percent"}, id="commission-kind"),
            pytest.param({"commission_basis_points": 250}, id="basis-points"),
            pytest.param({"commission_fixed_kopecks": 3000}, id="fixed-amount"),
            pytest.param({"commission_kind": None}, id="explicit-null-kind"),
            pytest.param({"is_active": False}, id="status-field-banned"),
            pytest.param({"balance_kopecks": 100}, id="balance-field-banned"),
            pytest.param({"legacy_code": "cash"}, id="unknown-field"),
        ],
    )
    def test_patch_name_only_others_422(self, api_client, payload: dict) -> None:
        """#913: PATCH accepts ONLY ``name`` — the commission rule moved
        to the payment method, status/balance stay untouchable via PATCH
        (they move only through archive/restore and the ledger)."""
        account = _make_account(api_client, "Счёт А")
        resp = api_client.patch(f"{ACCOUNTS_URL}/{account['id']}", json=payload)
        assert resp.status_code == 422, f"{payload} must 422: {resp.text}"

    def test_patch_bad_name_422(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        for name in ("", "   ", "А" * 101):
            resp = api_client.patch(f"{ACCOUNTS_URL}/{account['id']}", json={"name": name})
            assert resp.status_code == 422, f"{name!r} must 422: {resp.text}"

    def test_unknown_id_404(self, api_client) -> None:
        resp = api_client.patch(
            f"{ACCOUNTS_URL}/{_uuid.uuid4()}", json={"name": "Счёт"}
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value

    def test_master_403_on_patch(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        resp = master_client.patch(
            f"{ACCOUNTS_URL}/{account['id']}", json={"name": "Счёт Б"}
        )
        assert resp.status_code == 403, resp.text


# ─── archive / restore — the idempotent dictionary pair ───────────────────────


class TestArchiveRestore:
    def test_archive_then_restore_roundtrip(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        _insert_operation(account["id"], 25000)

        archived = _archive(api_client, account["id"])
        assert archived["is_active"] is False
        assert archived["balance_kopecks"] == 25000  # history survives

        # Hidden from the default directory, visible archived.
        listed = api_client.get(ACCOUNTS_URL).json()
        assert [row["id"] for row in listed["items"]] == []

        resp = api_client.post(f"{ACCOUNTS_URL}/{account['id']}/restore")
        assert resp.status_code == 200, resp.text
        restored = resp.json()
        assert restored["is_active"] is True
        assert restored["balance_kopecks"] == 25000

        listed = api_client.get(ACCOUNTS_URL).json()
        assert [row["id"] for row in listed["items"]] == [account["id"]]

    def test_re_archive_is_idempotent_200(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        _insert_operation(account["id"], 10000)
        assert _archive(api_client, account["id"])["is_active"] is False

        again = _archive(api_client, account["id"])
        assert again["is_active"] is False
        assert again["balance_kopecks"] == 10000
        assert again["operations_count"] == 1

    def test_re_restore_is_idempotent_200(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")

        resp = api_client.post(f"{ACCOUNTS_URL}/{account['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True  # was already active — no-op

    def test_active_endpoint_is_gone(self, api_client) -> None:
        """/active is REMOVED (#913): payment-method selection moved to
        the payment-methods vertical. No GET route exists on the
        ``/{account_id}`` path template (the directory has no single-row
        GET), so Starlette classifies ``GET /accounts/active`` against
        the PATCH route that DOES own the template → 405 «Method Not
        Allowed» — the honest «don't retry with GET», not a 404."""
        _make_account(api_client, "Счёт А")
        resp = api_client.get(f"{ACCOUNTS_URL}/active")
        assert resp.status_code == 405, resp.text

    def test_archive_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{ACCOUNTS_URL}/{_uuid.uuid4()}/archive")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value

    def test_restore_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{ACCOUNTS_URL}/{_uuid.uuid4()}/restore")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value

    def test_master_403_on_archive_and_restore(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")

        resp = master_client.post(f"{ACCOUNTS_URL}/{account['id']}/archive")
        assert resp.status_code == 403, resp.text

        resp = master_client.post(f"{ACCOUNTS_URL}/{account['id']}/restore")
        assert resp.status_code == 403, resp.text


# ─── active-name uniqueness — 409 ACCOUNT_NAME_CONFLICT ───────────────────────


class TestNameUniqueness:
    """Uniqueness among ACTIVE accounts, case- and edge-space-insensitive
    (the partial index keys on ``lower(trim(name))`` WHERE is_active = 1)."""

    def test_duplicate_active_name_409(self, api_client) -> None:
        _make_account(api_client, "Выручка")
        resp = api_client.post(ACCOUNTS_URL, json={"name": "Выручка"})
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NAME_CONFLICT.value

    def test_case_insensitive_conflict_409(self, api_client) -> None:
        _make_account(api_client, "Счёт А")
        resp = api_client.post(ACCOUNTS_URL, json={"name": "счёт а"})
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NAME_CONFLICT.value

    def test_edge_spaces_conflict_409(self, api_client) -> None:
        """Surrounding spaces normalize away at the schema, so the payload
        collides with the stored trimmed name exactly like the index does."""
        _make_account(api_client, "Счёт А")
        resp = api_client.post(ACCOUNTS_URL, json={"name": "  Счёт А  "})
        assert resp.status_code == 409, resp.text

    def test_create_conflict_leaves_state_unchanged(self, api_client) -> None:
        """A 409 create writes nothing: the directory keeps exactly the
        pre-conflict rows (the «состояние не меняется» contract)."""
        _make_account(api_client, "Счёт А")
        resp = api_client.post(ACCOUNTS_URL, json={"name": "Счёт А"})
        assert resp.status_code == 409, resp.text
        listed = api_client.get(ACCOUNTS_URL).json()
        assert listed["total"] == 1
        assert [row["name"] for row in listed["items"]] == ["Счёт А"]

    def test_archived_name_does_not_block_create(self, api_client) -> None:
        """An ARCHIVED account frees its name — the partial index covers
        active rows only, a new account reuses the name."""
        archived = _make_account(api_client, "Старый")
        _archive(api_client, archived["id"])

        resp = api_client.post(ACCOUNTS_URL, json={"name": "Старый"})
        assert resp.status_code == 201, resp.text
        assert resp.json()["id"] != archived["id"]

    def test_rename_to_taken_name_409(self, api_client) -> None:
        first = _make_account(api_client, "Счёт А")
        _make_account(api_client, "Счёт Б")

        resp = api_client.patch(f"{ACCOUNTS_URL}/{first['id']}", json={"name": "Счёт Б"})
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NAME_CONFLICT.value
        # The failed rename changed nothing.
        assert api_client.get(ACCOUNTS_URL).json()["items"][0]["name"] == "Счёт А"

    def test_rename_to_own_case_variant_ok(self, api_client) -> None:
        """A rename to the row's OWN case-variant never conflicts (the
        precheck excludes the renamed row itself, the specialty idiom)."""
        account = _make_account(api_client, "Счёт А")
        resp = api_client.patch(f"{ACCOUNTS_URL}/{account['id']}", json={"name": "счёт а"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "счёт а"

    def test_restore_conflict_409_state_unchanged(self, api_client) -> None:
        """Restoring into a name now held by an ACTIVE account → 409 with
        the restoring row still archived (no partial state change)."""
        first = _make_account(api_client, "Общий")
        _archive(api_client, first["id"])
        second = _make_account(api_client, "Общий")  # legal — first is archived

        resp = api_client.post(f"{ACCOUNTS_URL}/{first['id']}/restore")
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NAME_CONFLICT.value

        listed = api_client.get(ACCOUNTS_URL, params={"status": "archived"}).json()
        assert [row["id"] for row in listed["items"]] == [first["id"]]
        live = api_client.get(ACCOUNTS_URL).json()
        assert [row["id"] for row in live["items"]] == [second["id"]]

    def test_rename_frees_name_then_restore_ok(self, api_client) -> None:
        """The spec's way out of a restore conflict: rename the other
        account first, the restore then succeeds."""
        first = _make_account(api_client, "Общий")
        _archive(api_client, first["id"])
        second = _make_account(api_client, "Общий")

        freed = api_client.patch(f"{ACCOUNTS_URL}/{second['id']}", json={"name": "Общий 2"})
        assert freed.status_code == 200, freed.text

        resp = api_client.post(f"{ACCOUNTS_URL}/{first['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True


# ─── operations history — the ledger read + #913 snapshots ────────────────────


class TestOperationsHistory:
    def test_snapshots_and_nulls(self, api_client) -> None:
        """GET /{id}/operations carries the NEW #913 snapshot fields:
        populated on rows that carry them (commission-style), NULL on
        manual rows; newest-first order with the running balance."""
        account = _make_account(api_client, "Счёт А")
        _insert_operation(
            account["id"],
            -2000,
            operation_type="commission",
            slot="commission",
            payment_method_id="pm-uuid-1",
            payment_method_name="Карта",
            commission_rate="2,50 %",
            posted_at="2027-01-01 10:00:00",
        )
        _insert_operation(
            account["id"],
            -3000,
            operation_type="withdrawal",
            slot="manual",
            posted_at="2027-01-01 10:01:00",
        )

        resp = api_client.get(f"{ACCOUNTS_URL}/{account['id']}/operations")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 2
        items = body["items"]
        # Issued order: newest first.
        assert [row["operation_type"] for row in items] == ["withdrawal", "commission"]

        manual = items[0]
        assert manual["amount_kopecks"] == -3000
        assert manual["balance_after_kopecks"] == -5000  # full-chronology window
        assert manual["payment_method_id"] is None
        assert manual["payment_method_name"] is None
        assert manual["commission_rate"] is None

        commission = items[1]
        assert commission["amount_kopecks"] == -2000
        assert commission["balance_after_kopecks"] == -2000
        assert commission["payment_method_id"] == "pm-uuid-1"
        assert commission["payment_method_name"] == "Карта"
        assert commission["commission_rate"] == "2,50 %"

    def test_unknown_id_404(self, api_client) -> None:
        resp = api_client.get(f"{ACCOUNTS_URL}/{_uuid.uuid4()}/operations")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value

    def test_master_403_on_history(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        resp = master_client.get(f"{ACCOUNTS_URL}/{account['id']}/operations")
        assert resp.status_code == 403, resp.text


# ─── audit pairs — entity=accounts ────────────────────────────────────────────


def _admin_id() -> str:
    """The fixture admin's users.id — the journal author of API calls."""
    return query_db(f"SELECT id FROM users WHERE phone='{ADMIN_PHONE}'")[0]["id"]


def _account_audit_rows() -> list[dict]:
    """All account journal rows in commit order (the append-only read)."""
    return query_db(
        "SELECT user_id, user_role, action, entity, entity_id, entity_label, changes "
        "FROM audit_logs WHERE entity='accounts' ORDER BY rowid"
    )


class TestAudit:
    """create/update journal rows are auto-collected (the create snapshot
    carries the name; update diffs old/new); archive/restore are the
    inherited explicit action-only marks."""

    def test_create_journals_name_snapshot(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")

        rows = _account_audit_rows()
        assert len(rows) == 1, f"exactly one journal row expected: {rows}"
        row = rows[0]
        assert row["action"] == "create"
        assert row["entity"] == "accounts"
        assert row["entity_id"] == account["id"]
        assert row["user_id"] == _admin_id()
        assert row["user_role"] == "admin"
        assert row["entity_label"] == "Счёт А"
        changes = json.loads(row["changes"])
        assert changes == {"name": [None, "Счёт А"]}

    def test_rename_journals_name_pair(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        resp = api_client.patch(f"{ACCOUNTS_URL}/{account['id']}", json={"name": "Счёт Б"})
        assert resp.status_code == 200, resp.text

        rows = [r for r in _account_audit_rows() if r["action"] == "update"]
        assert len(rows) == 1, f"one update row expected: {rows}"
        assert json.loads(rows[0]["changes"]) == {"name": ["Счёт А", "Счёт Б"]}

    def test_noop_patch_journals_nothing(self, api_client) -> None:
        """An update-less PATCH (empty payload) changes nothing — no
        journal row at all (the repository diff drops no-op payloads)."""
        account = _make_account(api_client, "Счёт А")
        api_client.patch(f"{ACCOUNTS_URL}/{account['id']}", json={})
        assert [r["action"] for r in _account_audit_rows()] == ["create"]

    def test_archive_restore_explicit_actions(self, api_client) -> None:
        """Archive/restore journal their EXPLICIT action rows (the
        generic §4.6 idiom: action-only, changes stored as null)."""
        account = _make_account(api_client, "Счёт А")
        _archive(api_client, account["id"])
        resp = api_client.post(f"{ACCOUNTS_URL}/{account['id']}/restore")
        assert resp.status_code == 200, resp.text

        actions = [r["action"] for r in _account_audit_rows()]
        assert actions == ["create", "archive", "restore"]
        for row in _account_audit_rows()[1:]:
            assert json.loads(row["changes"]) is None, row
            assert row["entity_id"] == account["id"]
            assert row["user_id"] == _admin_id()

    def test_failed_conflict_journals_nothing(self, api_client) -> None:
        """A 409 (name conflict) rolls back — no journal row for the
        failed mutation (log and mutation share one transaction); the
        earlier successful create keeps its (only) row."""
        first = _make_account(api_client, "Счёт А")
        resp = api_client.post(ACCOUNTS_URL, json={"name": "Счёт А"})
        assert resp.status_code == 409, resp.text
        rows = _account_audit_rows()
        assert len(rows) == 1, f"only the successful create is journaled: {rows}"
        assert rows[0]["entity_id"] == first["id"]
