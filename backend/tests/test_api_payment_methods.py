"""Tests for the payment-methods directory API (#913 Task 3, step 1).

Covers the step-1 scope of the plan: the paginated admin directory
(order ``name ASC, id ASC``, the account link, the location set with the
«all locations» flag, the CURRENT-TODAY commission period, client
visibility, archive-status filter, the ``PaginationParams`` brick incl.
the ``per_page`` > 100 → 422 ceiling), the edit-form detail read (the
row + ALL periods), the bare ``/active`` choice list (admin AND master,
``id/name/account_id`` only, the ``?location_id=`` narrowing), create /
patch with the FULL location replacement, and the idempotent
archive/restore pair — plus the directory business rule:

* active-name uniqueness — case- and edge-space-insensitive 409
  ``PAYMENT_METHOD_NAME_CONFLICT`` on create/rename, an ARCHIVED name
  never blocks, a restore colliding with a live name → 409 with the
  state unchanged (and the rename-frees-name way out).

Commission periods are seeded by DIRECT sqlite INSERT where a test
needs a specific date layout (the period CRUD routes exist since step 2
— the service suite carries their rules; these reads pin the DIRECTORY
contract). POST of a method REQUIRES the first commission block since
step 2, so ``_make_method`` carries a default today/0 % period, and
period-focused tests pass an explicit far-future one to keep the today
slot free for their inserts.

Guard convention notes (the accounts suite mirrors):

* master sessions (the ``master_client`` fixture) hold NO
  ``payment_methods:*`` token → 403 on every admin route, but pass
  ``/active`` via ``payments:read``;
* the spec's «клиент получает 403» manifests in THIS codebase as 401:
  client personas ride the client-audience cookie that staff guards
  never read (the #584 cookie-name separation canon).

Audit notes: the create/update rows and the explicit archive/restore
marks journal under ``entity=payment_methods``. The signature entry in
``ENTITY_SIGNATURES`` is Task 4's registry rename (it owns
``src/events/audit.py``; the accounts vertical deferred its entry the
same way), so the assertions pin the registry-independent mechanics —
action/entity/author/changes-pair composition — and the NAME pairs the
name-bearing signature will carry.

The pytest APP BUILD is broken until Task 4 (the payment-side modules
the events walk still references are renamed there), so this suite runs
green together with the accounts suite after Task 4; the assertions
keep the post-Task-4 contract.
"""

import json
import sqlite3
import uuid as _uuid
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from src.auth.passwords import hash_password
from src.core.config import settings
from src.errors import ErrorCode
from tests.conftest import ADMIN_PHONE, _db_file, insert_user, query_db

pytestmark = pytest.mark.api

METHODS_URL = "/api/v1/payment-methods"
ACCOUNTS_URL = "/api/v1/accounts"
LOCATIONS_URL = "/api/v1/locations"
MASTER_PASSWORD = "master-pass-1"


# ─── helpers ───────────────────────────────────────────────────────────────────


def _business_today() -> str:
    """The business-timezone date the directory computes the current
    commission against (the test contour pins TZ via settings)."""
    return datetime.now(ZoneInfo(settings.BUSINESS_TIMEZONE)).strftime("%Y-%m-%d")


def _make_account(client, name: str) -> dict:
    resp = client.post(ACCOUNTS_URL, json={"name": name})
    assert resp.status_code == 201, f"create account failed: {resp.text}"
    return resp.json()


def _make_location(client, title: str) -> dict:
    """Create a location through the API. A UNIQUE ``short_title`` rides
    along: locations default to ``is_public=true`` and a public studio
    requires the site link key (the location service rule), latin/digits/
    hyphen only."""
    resp = client.post(
        LOCATIONS_URL,
        json={
            "title": title,
            "capacity": 10,
            "short_title": f"loc-{_uuid.uuid4().hex[:12]}",
        },
    )
    assert resp.status_code == 201, f"create location failed: {resp.text}"
    return resp.json()


def _post_payload(name: str, account_id: str, **extra) -> dict:
    """A POST payload with the MANDATORY first-commission block filled —
    the today/0 % percent period (the step-2 mandatory-block rule: a
    commission-less POST is a schema 422 before any DB round-trip; the
    block rules themselves are the service suite's scope)."""
    return {
        "name": name,
        "account_id": account_id,
        "commission": {
            "commission_kind": "percent",
            "commission_basis_points": 0,
            "effective_from": _business_today(),
        },
        **extra,
    }


_TODAY_ZERO = object()
"""Sentinel: ``_make_method`` posts the DEFAULT first commission block —
a today/0 % percent period (the step-2 mandatory-first-period rule; a
method is never commission-less)."""


def _make_method(
    client,
    name: str,
    account_id: str,
    *,
    location_ids: list[str] | None = None,
    show_to_client: bool = True,
    client_description: str | None = None,
    commission: dict | None = _TODAY_ZERO,
) -> dict:
    payload: dict = {"name": name, "account_id": account_id}
    if location_ids is not None:
        payload["location_ids"] = location_ids
    if show_to_client is not True:
        payload["show_to_client"] = show_to_client
    if client_description is not None:
        payload["client_description"] = client_description
    if commission is _TODAY_ZERO:
        payload["commission"] = {
            "commission_kind": "percent",
            "commission_basis_points": 0,
            "effective_from": _business_today(),
        }
    elif commission is not None:
        payload["commission"] = commission
    resp = client.post(METHODS_URL, json=payload)
    assert resp.status_code == 201, f"create method failed: {resp.text}"
    return resp.json()


def _insert_commission(
    method_id: str,
    effective_from: str,
    *,
    kind: str = "percent",
    basis_points: int = 0,
    fixed_kopecks: int | None = None,
) -> None:
    """Seed one commission period directly — these reads pin the
    directory contract with specific date layouts; the period CRUD
    itself is the service suite's scope (step 2)."""
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(
            "INSERT INTO payment_method_commissions "
            "(id, payment_method_id, effective_from, commission_kind, "
            " commission_basis_points, commission_fixed_kopecks, "
            " created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))",
            (
                str(_uuid.uuid4()),
                method_id,
                effective_from,
                kind,
                basis_points,
                fixed_kopecks,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def _delete_period(method_id: str, effective_from: str) -> None:
    """Remove ONE period row by its start date — the layout tool for
    tests that pin a specific date set (the soaker the future-dated
    POST seeds lands on «today», whose id the view never exposes; the
    same direct-sql idiom as ``_insert_commission``)."""
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(
            "DELETE FROM payment_method_commissions "
            "WHERE payment_method_id = ? AND effective_from = ?",
            (method_id, effective_from),
        )
        conn.commit()
    finally:
        conn.close()


def _archive(client, method_id: str) -> dict:
    resp = client.post(f"{METHODS_URL}/{method_id}/archive")
    assert resp.status_code == 200, f"archive failed: {resp.text}"
    return resp.json()


@pytest.fixture
def master_client(api_client, login_as):
    """A client logged in as a master-role user (fresh row per test).

    The master role carries no ``payment_methods:*`` tokens (the
    directory is admin-only, #913 spec «API и безопасность») but passes
    ``/active`` via ``payments:read``.
    """
    phone = f"+7999{_uuid.uuid4().hex[:7]}"
    insert_user(phone, hash_password(MASTER_PASSWORD), role="master")
    client = login_as(phone, MASTER_PASSWORD)
    yield client
    client.cookies.clear()


# ─── GET /api/v1/payment-methods — the admin directory ────────────────────────


class TestDirectoryList:
    def test_order_and_payload(self, api_client) -> None:
        """Fixed ``name ASC, id ASC`` order; every row carries the
        account link (id + name), the location flag pair, visibility
        fields and the status."""
        account = _make_account(api_client, "Счёт А")
        first = _make_method(api_client, "Карта", account["id"])
        second = _make_method(
            api_client,
            "Наличные",
            account["id"],
            client_description="Наличные в студии",
        )

        resp = api_client.get(METHODS_URL)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 2
        assert [row["name"] for row in body["items"]] == ["Карта", "Наличные"]

        row = body["items"][0]
        assert row["id"] == first["id"]
        assert row["account"] == {"id": account["id"], "name": "Счёт А"}
        assert row["location_ids"] == []
        assert row["all_locations"] is True
        assert row["show_to_client"] is True
        assert row["client_description"] is None
        assert row["is_active"] is True
        # the mandatory first period: today/0 % percent is in force
        assert row["commission"]["commission_basis_points"] == 0
        assert row["commission"]["effective_from"] == _business_today()

        row = body["items"][1]
        assert row["id"] == second["id"]
        assert row["client_description"] == "Наличные в студии"

    def test_location_ids_and_all_locations_flag(self, api_client) -> None:
        """A method with links carries the SORTED id list and
        ``all_locations=False``; an empty list reads as «все»."""
        account = _make_account(api_client, "Счёт А")
        loc_b = _make_location(api_client, "Точка Б")
        loc_a = _make_location(api_client, "Точка А")
        everywhere = _make_method(api_client, "Карта", account["id"])
        restricted = _make_method(
            api_client, "Перевод", account["id"], location_ids=[loc_b["id"], loc_a["id"]]
        )

        rows = {
            row["id"]: row
            for row in api_client.get(METHODS_URL).json()["items"]
        }
        assert rows[everywhere["id"]]["all_locations"] is True
        assert rows[restricted["id"]]["all_locations"] is False
        # Sorted — the join table is a set, the payload order is the
        # sorted id list (stable regardless of link insertion order).
        assert rows[restricted["id"]]["location_ids"] == sorted(
            [loc_a["id"], loc_b["id"]]
        )

    def test_current_today_commission(self, api_client) -> None:
        """The list embeds the period in force on the BUSINESS date —
        the latest ``effective_from`` not later than today; a period
        starting tomorrow does NOT win (the all-future ``null`` case
        lives in the fixed-commission test below)."""
        account = _make_account(api_client, "Счёт А")
        method = _make_method(
            api_client,
            "Карта",
            account["id"],
            # the POSTed first period starts far in the future — the
            # server ALSO seeds a today/0 % soaker (the usable-now rule);
            # it is deleted below to keep the today slot free for the
            # 250 bp insert
            commission={
                "commission_kind": "percent",
                "commission_basis_points": 0,
                "effective_from": "2500-01-01",
            },
        )
        _delete_period(method["id"], _business_today())
        _insert_commission(method["id"], "2020-01-01", basis_points=500)
        _insert_commission(method["id"], _business_today(), basis_points=250)
        _insert_commission(method["id"], "2999-01-01", basis_points=999)

        row = api_client.get(METHODS_URL).json()["items"][0]
        assert row["commission"] == {
            "commission_kind": "percent",
            "commission_basis_points": 250,
            "commission_fixed_kopecks": None,
            "effective_from": _business_today(),
        }

    def test_fixed_commission_and_none_before_first_period(self, api_client) -> None:
        far_future = {
            "commission_kind": "percent",
            "commission_basis_points": 0,
            "effective_from": "2500-01-01",
        }
        account = _make_account(api_client, "Счёт А")
        # Fixed starts TODAY → the POST seeds no soaker (only a strictly
        # future first period does) — the fixed period is in force now.
        fixed = _make_method(
            api_client,
            "Перевод",
            account["id"],
            commission={
                "commission_kind": "fixed",
                "commission_fixed_kopecks": 3000,
                "effective_from": _business_today(),
            },
        )
        # Future-only method: the POST seeds the today/0 % soaker (the
        # usable-now rule); the test deletes it (an unused period) →
        # NO period in force on the business date.
        fresh = _make_method(
            api_client, "Карта", account["id"], commission=far_future
        )
        _delete_period(fresh["id"], _business_today())

        rows = {
            row["id"]: row
            for row in api_client.get(METHODS_URL).json()["items"]
        }
        assert rows[fixed["id"]]["commission"]["commission_kind"] == "fixed"
        assert rows[fixed["id"]]["commission"]["commission_fixed_kopecks"] == 3000
        assert rows[fresh["id"]]["commission"] is None

    def test_archived_excluded_by_default(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        live = _make_method(api_client, "Карта", account["id"])
        gone = _make_method(api_client, "Наличные", account["id"])
        _archive(api_client, gone["id"])

        resp = api_client.get(METHODS_URL)
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [live["id"]]

    def test_status_filter_archived_and_all(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        live = _make_method(api_client, "Карта", account["id"])
        archived = _make_method(api_client, "Наличные", account["id"])
        _archive(api_client, archived["id"])

        resp = api_client.get(METHODS_URL, params={"status": "archived"})
        assert resp.status_code == 200
        assert [row["id"] for row in resp.json()["items"]] == [archived["id"]]
        assert resp.json()["items"][0]["is_active"] is False

        resp = api_client.get(METHODS_URL, params={"status": "all"})
        assert resp.status_code == 200
        assert {row["id"] for row in resp.json()["items"]} == {live["id"], archived["id"]}

    def test_unknown_status_value_422(self, api_client) -> None:
        resp = api_client.get(METHODS_URL, params={"status": "nope"})
        assert resp.status_code == 422, resp.text

    def test_pagination_and_order(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        for name in ("Метод 1", "Метод 2", "Метод 3"):
            _make_method(api_client, name, account["id"])

        resp = api_client.get(METHODS_URL, params={"page": 1, "per_page": 2})
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == 3
        assert body["page"] == 1
        assert body["per_page"] == 2
        assert [row["name"] for row in body["items"]] == ["Метод 1", "Метод 2"]

        resp = api_client.get(METHODS_URL, params={"page": 2, "per_page": 2})
        assert [row["name"] for row in resp.json()["items"]] == ["Метод 3"]

        resp = api_client.get(METHODS_URL, params={"page": 99, "per_page": 2})
        assert resp.json()["items"] == []

    def test_per_page_over_100_is_422(self, api_client) -> None:
        resp = api_client.get(METHODS_URL, params={"per_page": 101})
        assert resp.status_code == 422, resp.text

    def test_per_page_100_boundary_ok(self, api_client) -> None:
        resp = api_client.get(METHODS_URL, params={"per_page": 100})
        assert resp.status_code == 200, resp.text

    def test_master_403_on_list(self, master_client) -> None:
        resp = master_client.get(METHODS_URL)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_client_jar_not_read_on_list(self, api_client) -> None:
        """A CLIENT persona never reaches the admin directory: a valid
        staff token presented under the client cookie name is 401 (the
        #584 cookie separation — the accounts suite pin)."""
        staff_token = api_client.cookies.get("memo_staff_session")
        assert staff_token, "api_client fixture must arrive logged in"
        api_client.cookies.clear()
        api_client.cookies.set("memo_client_session", staff_token)

        resp = api_client.get(METHODS_URL)
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── GET /api/v1/payment-methods/{id} — the edit-form detail ──────────────────


class TestDetail:
    def test_row_plus_all_periods(self, api_client) -> None:
        """The detail carries the directory row AND every period —
        newest first, past and future alike (the edit-form source)."""
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")
        method = _make_method(
            api_client,
            "Карта",
            account["id"],
            location_ids=[loc["id"]],
            show_to_client=False,
            client_description="Оплата по QR-коду",
            # the future-dated POST block seeds a today/0 % soaker; it is
            # deleted below so the pure 2020/2500/2999-06 layout holds
            commission={
                "commission_kind": "percent",
                "commission_basis_points": 0,
                "effective_from": "2500-01-01",
            },
        )
        _delete_period(method["id"], _business_today())
        _insert_commission(method["id"], "2020-01-01", basis_points=500)
        _insert_commission(method["id"], "2999-06-01", basis_points=250)

        resp = api_client.get(f"{METHODS_URL}/{method['id']}")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["id"] == method["id"]
        assert body["account"] == {"id": account["id"], "name": "Счёт А"}
        assert body["location_ids"] == [loc["id"]]
        assert body["all_locations"] is False
        assert body["show_to_client"] is False
        assert body["client_description"] == "Оплата по QR-коду"
        # Newest first; the future period is NOT the current commission.
        assert [p["effective_from"] for p in body["commissions"]] == [
            "2999-06-01",
            "2500-01-01",
            "2020-01-01",
        ]
        assert body["commission"]["effective_from"] == "2020-01-01"

    def test_unknown_id_404(self, api_client) -> None:
        resp = api_client.get(f"{METHODS_URL}/{_uuid.uuid4()}")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PAYMENT_METHOD_NOT_FOUND.value

    def test_master_403_on_detail(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = master_client.get(f"{METHODS_URL}/{method['id']}")
        assert resp.status_code == 403, resp.text


# ─── GET /api/v1/payment-methods/active — the payment-form list ───────────────


class TestActive:
    def test_trimmed_contract_and_order(self, api_client) -> None:
        """``id/name/account_id`` ONLY — no commission, no visibility,
        no status fields; ACTIVE methods, ``name ASC, id ASC``."""
        account = _make_account(api_client, "Счёт А")
        method = _make_method(
            api_client,
            "Карта",
            account["id"],
            client_description="внутреннее описание",
        )
        _insert_commission(method["id"], "2020-01-01", basis_points=250)
        other = _make_account(api_client, "Счёт Б")
        _make_method(api_client, "Наличные", other["id"])

        resp = api_client.get(f"{METHODS_URL}/active")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert [row["name"] for row in body] == ["Карта", "Наличные"]
        row = body[0]
        assert row == {
            "id": method["id"],
            "name": "Карта",
            "account_id": account["id"],
        }

    def test_archived_excluded(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        live = _make_method(api_client, "Карта", account["id"])
        gone = _make_method(api_client, "Наличные", account["id"])
        _archive(api_client, gone["id"])

        body = api_client.get(f"{METHODS_URL}/active").json()
        assert [row["id"] for row in body] == [live["id"]]

    def test_location_narrowing(self, api_client) -> None:
        """``?location_id=`` keeps the «everywhere» methods and the
        methods explicitly linked to THAT location; a method linked
        elsewhere drops out."""
        account = _make_account(api_client, "Счёт А")
        loc_a = _make_location(api_client, "Точка А")
        loc_b = _make_location(api_client, "Точка Б")

        everywhere = _make_method(api_client, "А Все локации", account["id"])
        only_a = _make_method(
            api_client, "Б Только А", account["id"], location_ids=[loc_a["id"]]
        )
        _make_method(
            api_client, "В Только Б", account["id"], location_ids=[loc_b["id"]]
        )

        resp = api_client.get(f"{METHODS_URL}/active", params={"location_id": loc_a["id"]})
        assert resp.status_code == 200, resp.text
        assert [row["id"] for row in resp.json()] == [everywhere["id"], only_a["id"]]

        resp = api_client.get(f"{METHODS_URL}/active", params={"location_id": loc_b["id"]})
        names = [row["id"] for row in resp.json()]
        assert everywhere["id"] in names
        assert only_a["id"] not in names

        resp = api_client.get(f"{METHODS_URL}/active")  # no filter — all three
        assert len(resp.json()) == 3

    def test_master_200_on_active(self, master_client, api_client) -> None:
        """The ONE route a master may read (``payments:read``): the
        trimmed payload boundary — the whole point of the separate
        route."""
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        resp = master_client.get(f"{METHODS_URL}/active")
        assert resp.status_code == 200, resp.text
        assert resp.json() == [
            {"id": method["id"], "name": "Карта", "account_id": account["id"]}
        ]

    def test_client_cookie_401_on_active(self, api_client) -> None:
        staff_token = api_client.cookies.get("memo_staff_session")
        api_client.cookies.clear()
        api_client.cookies.set("memo_client_session", staff_token)
        resp = api_client.get(f"{METHODS_URL}/active")
        assert resp.status_code == 401, resp.text


# ─── POST /api/v1/payment-methods — create ────────────────────────────────────


class TestCreate:
    def test_defaults_and_links(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")

        resp = api_client.post(
            METHODS_URL,
            json={
                "name": "  Карта   Терминал ",
                "account_id": account["id"],
                "location_ids": [loc["id"]],
                "commission": {
                    "commission_kind": "percent",
                    "commission_basis_points": 0,
                    "effective_from": _business_today(),
                },
            },
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["name"] == "Карта Терминал"  # normalized (trim + collapse)
        assert body["account"] == {"id": account["id"], "name": "Счёт А"}
        assert body["location_ids"] == [loc["id"]]
        assert body["all_locations"] is False
        assert body["show_to_client"] is True
        assert body["client_description"] is None
        assert body["is_active"] is True
        # the mandatory first period is in force from today (0 %):
        assert body["commission"]["effective_from"] == _business_today()

    def test_empty_location_list_means_all(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        body = _make_method(api_client, "Карта", account["id"], location_ids=[])
        assert body["location_ids"] == []
        assert body["all_locations"] is True

    def test_duplicate_locations_deduped(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")
        body = _make_method(
            api_client, "Карта", account["id"], location_ids=[loc["id"], loc["id"]]
        )
        assert body["location_ids"] == [loc["id"]]

    def test_unknown_account_404(self, api_client) -> None:
        resp = api_client.post(
            METHODS_URL, json=_post_payload("Карта", str(_uuid.uuid4()))
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value

    def test_unknown_location_422_state_unchanged(self, api_client) -> None:
        """An unknown id inside ``location_ids`` dies on the join-table
        FK → the generic 422 ``INTEGRITY_VIOLATION`` envelope; nothing
        is created."""
        account = _make_account(api_client, "Счёт А")
        resp = api_client.post(
            METHODS_URL,
            json=_post_payload(
                "Карта", account["id"], location_ids=[str(_uuid.uuid4())]
            ),
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.INTEGRITY_VIOLATION.value
        assert api_client.get(METHODS_URL).json()["total"] == 0

    def test_legacy_code_is_unknown_field_422(self, api_client) -> None:
        """``legacy_code`` is the built-in bridge column — never a
        writable field (#913: only the migration sets it)."""
        account = _make_account(api_client, "Счёт А")
        resp = api_client.post(
            METHODS_URL,
            json={"name": "Карта", "account_id": account["id"], "legacy_code": "cash"},
        )
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("name", ["", "   ", "А" * 101])
    def test_bad_name_422(self, api_client, name: str) -> None:
        account = _make_account(api_client, "Счёт А")
        resp = api_client.post(
            METHODS_URL, json=_post_payload(name, account["id"])
        )
        assert resp.status_code == 422, resp.text

    def test_master_403_on_create(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        resp = master_client.post(
            METHODS_URL, json=_post_payload("Карта", account["id"])
        )
        assert resp.status_code == 403, resp.text


# ─── PATCH /api/v1/payment-methods/{id} — writable fields ─────────────────────


class TestPatch:
    def test_full_location_replacement(self, api_client) -> None:
        """``location_ids`` present in the payload REPLACES the whole
        link set — add, switch, then empty (all locations)."""
        account = _make_account(api_client, "Счёт А")
        loc_a = _make_location(api_client, "Точка А")
        loc_b = _make_location(api_client, "Точка Б")
        method = _make_method(
            api_client, "Карта", account["id"], location_ids=[loc_a["id"]]
        )

        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"location_ids": [loc_b["id"]]}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["location_ids"] == [loc_b["id"]]
        assert resp.json()["all_locations"] is False

        # Empty list = «все локации».
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"location_ids": []}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["location_ids"] == []
        assert resp.json()["all_locations"] is True

    def test_absent_location_ids_keep_links(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")
        method = _make_method(
            api_client, "Карта", account["id"], location_ids=[loc["id"]]
        )

        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"name": "Карта 2"}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["location_ids"] == [loc["id"]]

    def test_move_between_accounts(self, api_client) -> None:
        first = _make_account(api_client, "Счёт А")
        second = _make_account(api_client, "Счёт Б")
        method = _make_method(api_client, "Карта", first["id"])

        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"account_id": second["id"]}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["account"] == {"id": second["id"], "name": "Счёт Б"}

    def test_patch_account_unknown_404(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"account_id": str(_uuid.uuid4())}
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.ACCOUNT_NOT_FOUND.value
        assert (
            api_client.get(f"{METHODS_URL}/{method['id']}").json()["account"]["id"]
            == account["id"]
        )

    def test_visibility_and_description(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}",
            json={"show_to_client": False, "client_description": "Оплата по QR-коду"},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["show_to_client"] is False
        assert body["client_description"] == "Оплата по QR-коду"

        # An explicit null clears the nullable description.
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"client_description": None}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["client_description"] is None

    @pytest.mark.parametrize(
        "payload",
        [
            pytest.param({"legacy_code": "cash"}, id="legacy-code-banned"),
            pytest.param({"is_active": False}, id="status-field-banned"),
            pytest.param(
                {"commission_kind": "percent"}, id="period-field-not-writable"
            ),  # period values move only through /{id}/commissions (step 2)
        ],
    )
    def test_non_writable_fields_422(self, api_client, payload: dict) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = api_client.patch(f"{METHODS_URL}/{method['id']}", json=payload)
        assert resp.status_code == 422, f"{payload} must 422: {resp.text}"

    def test_unknown_id_404(self, api_client) -> None:
        resp = api_client.patch(
            f"{METHODS_URL}/{_uuid.uuid4()}", json={"name": "Карта"}
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PAYMENT_METHOD_NOT_FOUND.value

    def test_master_403_on_patch(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = master_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"name": "Наличные"}
        )
        assert resp.status_code == 403, resp.text


# ─── archive / restore — the idempotent dictionary pair ───────────────────────


class TestArchiveRestore:
    def test_archive_then_restore_roundtrip(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")
        method = _make_method(
            api_client, "Карта", account["id"], location_ids=[loc["id"]]
        )

        archived = _archive(api_client, method["id"])
        assert archived["is_active"] is False
        assert archived["location_ids"] == [loc["id"]]  # links survive

        listed = api_client.get(METHODS_URL).json()
        assert [row["id"] for row in listed["items"]] == []

        resp = api_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True

        listed = api_client.get(METHODS_URL).json()
        assert [row["id"] for row in listed["items"]] == [method["id"]]

    def test_re_archive_and_re_restore_idempotent_200(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        assert _archive(api_client, method["id"])["is_active"] is False
        assert _archive(api_client, method["id"])["is_active"] is False

        resp = api_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 200 and resp.json()["is_active"] is True
        resp = api_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 200 and resp.json()["is_active"] is True

    def test_restore_with_archived_account_allowed(self, api_client) -> None:
        """The spec rule: the method restores even when its ACCOUNT is
        archived (the account is not touched; availability is the
        payment side's check)."""
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        resp = api_client.post(f"{ACCOUNTS_URL}/{account['id']}/archive")
        assert resp.status_code == 200, resp.text

        assert _archive(api_client, method["id"])["is_active"] is False
        resp = api_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True

    def test_archive_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{METHODS_URL}/{_uuid.uuid4()}/archive")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PAYMENT_METHOD_NOT_FOUND.value

    def test_restore_unknown_id_404(self, api_client) -> None:
        resp = api_client.post(f"{METHODS_URL}/{_uuid.uuid4()}/restore")
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PAYMENT_METHOD_NOT_FOUND.value

    def test_master_403_on_archive_and_restore(self, master_client, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        resp = master_client.post(f"{METHODS_URL}/{method['id']}/archive")
        assert resp.status_code == 403, resp.text

        resp = master_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 403, resp.text


# ─── active-name uniqueness — 409 PAYMENT_METHOD_NAME_CONFLICT ────────────────


class TestNameUniqueness:
    """Uniqueness among ACTIVE methods, case- and edge-space-insensitive
    (the partial index keys on ``lower(trim(name))`` WHERE is_active = 1;
    GLOBAL — not per-account)."""

    def test_duplicate_active_name_409(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        _make_method(api_client, "Карта", account["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("Карта", account["id"])
        )
        assert resp.status_code == 409, resp.text
        assert (
            resp.json()["detail"]["code"]
            == ErrorCode.PAYMENT_METHOD_NAME_CONFLICT.value
        )

    def test_case_insensitive_conflict_409(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        _make_method(api_client, "Карта", account["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("карта", account["id"])
        )
        assert resp.status_code == 409, resp.text

    def test_edge_spaces_conflict_409(self, api_client) -> None:
        """Surrounding spaces normalize away at the schema, so the
        payload collides with the stored trimmed name exactly like the
        index does."""
        account = _make_account(api_client, "Счёт А")
        _make_method(api_client, "Карта", account["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("  Карта  ", account["id"])
        )
        assert resp.status_code == 409, resp.text

    def test_same_name_on_another_account_still_conflicts(self, api_client) -> None:
        """Global uniqueness — a second account does NOT free the name."""
        first = _make_account(api_client, "Счёт А")
        second = _make_account(api_client, "Счёт Б")
        _make_method(api_client, "Карта", first["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("Карта", second["id"])
        )
        assert resp.status_code == 409, resp.text

    def test_create_conflict_leaves_state_unchanged(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        _make_method(api_client, "Карта", account["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("Карта", account["id"])
        )
        assert resp.status_code == 409, resp.text
        listed = api_client.get(METHODS_URL).json()
        assert listed["total"] == 1
        assert [row["name"] for row in listed["items"]] == ["Карта"]

    def test_archived_name_does_not_block_create(self, api_client) -> None:
        """An ARCHIVED method frees its name — the partial index covers
        active rows only."""
        account = _make_account(api_client, "Счёт А")
        archived = _make_method(api_client, "Старый", account["id"])
        _archive(api_client, archived["id"])

        resp = api_client.post(
            METHODS_URL, json=_post_payload("Старый", account["id"])
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["id"] != archived["id"]

    def test_rename_to_taken_name_409(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        first = _make_method(api_client, "Карта", account["id"])
        _make_method(api_client, "Наличные", account["id"])

        resp = api_client.patch(
            f"{METHODS_URL}/{first['id']}", json={"name": "Наличные"}
        )
        assert resp.status_code == 409, resp.text
        assert (
            resp.json()["detail"]["code"]
            == ErrorCode.PAYMENT_METHOD_NAME_CONFLICT.value
        )
        assert api_client.get(METHODS_URL).json()["items"][0]["name"] == "Карта"

    def test_rename_to_own_case_variant_ok(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"name": "карта"}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "карта"

    def test_restore_conflict_409_state_unchanged(self, api_client) -> None:
        """Restoring into a name now held by an ACTIVE method → 409 with
        the restoring row still archived."""
        account = _make_account(api_client, "Счёт А")
        first = _make_method(api_client, "Общий", account["id"])
        _archive(api_client, first["id"])
        second = _make_method(api_client, "Общий", account["id"])  # legal — archived

        resp = api_client.post(f"{METHODS_URL}/{first['id']}/restore")
        assert resp.status_code == 409, resp.text
        assert (
            resp.json()["detail"]["code"]
            == ErrorCode.PAYMENT_METHOD_NAME_CONFLICT.value
        )

        listed = api_client.get(METHODS_URL, params={"status": "archived"}).json()
        assert [row["id"] for row in listed["items"]] == [first["id"]]
        live = api_client.get(METHODS_URL).json()
        assert [row["id"] for row in live["items"]] == [second["id"]]

    def test_rename_frees_name_then_restore_ok(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        first = _make_method(api_client, "Общий", account["id"])
        _archive(api_client, first["id"])
        second = _make_method(api_client, "Общий", account["id"])

        freed = api_client.patch(
            f"{METHODS_URL}/{second['id']}", json={"name": "Общий 2"}
        )
        assert freed.status_code == 200, freed.text

        resp = api_client.post(f"{METHODS_URL}/{first['id']}/restore")
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is True


# ─── audit pairs — entity=payment_methods ─────────────────────────────────────


def _admin_id() -> str:
    """The fixture admin's users.id — the journal author of API calls."""
    return query_db(f"SELECT id FROM users WHERE phone='{ADMIN_PHONE}'")[0]["id"]


def _method_audit_rows() -> list[dict]:
    """All payment-method journal rows in commit order."""
    return query_db(
        "SELECT user_id, user_role, action, entity, entity_id, entity_label, changes "
        "FROM audit_logs WHERE entity='payment_methods' ORDER BY rowid"
    )


class TestAudit:
    """create/update journal rows are auto-collected (the create
    snapshot carries the name; update diffs old/new); archive/restore
    are the inherited explicit action-only marks.

    The ``payment_methods`` SIGNATURE entry lands with Task 4's registry
    rename (it owns ``src/events/audit.py``; the accounts vertical
    deferred its entry the same way), so these pins hold the SAME
    deferred-green window as the accounts suite: the name/visibility
    ``changes`` pairs below match the name-bearing signature shape the
    accounts tests already pin (``{"name": [None, …]}``), while the
    action/entity/author/failed-mutation pins are registry-independent
    and true today."""

    def test_create_journals_row(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])

        rows = _method_audit_rows()
        assert len(rows) == 1, f"exactly one journal row expected: {rows}"
        row = rows[0]
        assert row["action"] == "create"
        assert row["entity"] == "payment_methods"
        assert row["entity_id"] == method["id"]
        assert row["user_id"] == _admin_id()
        assert row["user_role"] == "admin"
        changes = json.loads(row["changes"])
        assert changes["name"] == [None, "Карта"]

    def test_rename_journals_name_pair(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"name": "Наличные"}
        )
        assert resp.status_code == 200, resp.text

        rows = [r for r in _method_audit_rows() if r["action"] == "update"]
        assert len(rows) == 1, f"one update row expected: {rows}"
        changes = json.loads(rows[0]["changes"])
        assert changes["name"] == ["Карта", "Наличные"]

    def test_visibility_flip_journals_pair(self, api_client) -> None:
        """A non-name scalar flip diffs the SAME way (the repository's
        field diff) — the method directory's writable-set contract."""
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"show_to_client": False}
        )
        assert resp.status_code == 200, resp.text

        changes = json.loads(
            next(
                r for r in _method_audit_rows() if r["action"] == "update"
            )["changes"]
        )
        assert changes["show_to_client"] == [True, False]

    def test_location_replacement_journals_the_row_fields_only(
        self, api_client
    ) -> None:
        """The link write is a JOIN-TABLE write — deliberately
        non-canonical (GH #266): the PATCH with only ``location_ids``
        changes no method COLUMN → no journal row at all (no-op diff)."""
        account = _make_account(api_client, "Счёт А")
        loc = _make_location(api_client, "Точка А")
        method = _make_method(api_client, "Карта", account["id"])

        resp = api_client.patch(
            f"{METHODS_URL}/{method['id']}", json={"location_ids": [loc["id"]]}
        )
        assert resp.status_code == 200, resp.text
        assert [r["action"] for r in _method_audit_rows()] == ["create"]

    def test_archive_restore_explicit_actions(self, api_client) -> None:
        account = _make_account(api_client, "Счёт А")
        method = _make_method(api_client, "Карта", account["id"])
        _archive(api_client, method["id"])
        resp = api_client.post(f"{METHODS_URL}/{method['id']}/restore")
        assert resp.status_code == 200, resp.text

        actions = [r["action"] for r in _method_audit_rows()]
        assert actions == ["create", "archive", "restore"]
        for row in _method_audit_rows()[1:]:
            assert json.loads(row["changes"]) is None, row
            assert row["entity_id"] == method["id"]
            assert row["user_id"] == _admin_id()

    def test_failed_conflict_journals_nothing(self, api_client) -> None:
        """A 409 rolls back — no journal row for the failed mutation
        (log and mutation share one transaction)."""
        account = _make_account(api_client, "Счёт А")
        first = _make_method(api_client, "Карта", account["id"])
        resp = api_client.post(
            METHODS_URL, json=_post_payload("Карта", account["id"])
        )
        assert resp.status_code == 409, resp.text
        rows = _method_audit_rows()
        assert len(rows) == 1, f"only the successful create is journaled: {rows}"
        assert rows[0]["entity_id"] == first["id"]
