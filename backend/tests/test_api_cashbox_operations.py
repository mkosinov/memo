"""Tests for the cashbox operations API (GH #850 Task 3).

Covers BOTH halves of the Task-3 scope.

The GET half — the admin-only paginated ledger
``GET /api/v1/cashboxes/{id}/operations``:

* issued order ``posted_at DESC, id DESC`` (newest first, the UI keeps
  the API order) and the standard ``PaginationParams`` brick (multi-page
  sweep, ``per_page`` > 100 → 422, the ``?id=`` narrowing, #232);
* the running balance — computed over the FULL ledger in the
  chronological order ``posted_at ASC, id ASC``, so ANY page boundary
  stays exact. The spec's adversarial pair lives here: two operations
  whose ``posted_at`` and id lexical order DISAGREE — an id-only window
  would swap the balances, time must win;
* the row payload — signed ``amount_kopecks``, snapshots (service id/
  name, cashbox name), ``reason``, ``actor_id`` (NULL = «Система
  (миграция)» on the screen);
* the originating-payment link — exposed ONLY while the payment still
  exists (join by ``payment_source_id``; the hard-deleted payment hides
  the link, the row survives);
* guards — 404 ``CASHBOX_NOT_FOUND`` for an unknown cashbox, master 403
  (no ``cashboxes:read`` token), a client-audience jar refused earlier
  (401, the #584 cookie-separation canon); an ARCHIVED cashbox keeps
  its history readable.

The POST half — manual operations ``POST /{id}/operations`` (admin
only, the second dispatch line): the discriminated union on ``kind``
(withdrawal / adjustment), the spec sequence 500 → 590 → 500 → 450 ₽,
every 422 branch (non-UUID id, fractional kopecks, negative target,
blank reason, zero difference), the 409 pair (``CASHBOX_STALE``,
``CASHBOX_OPERATION_CONFLICT``), idempotent replays, the
below-zero/already-negative balance rules, archived-cashbox closeout,
master 403, the immutable-ledger 405 and the same-transaction audit
row (``entity=cashbox_operations``).

Ledger rows are seeded by DIRECT parameterized INSERT
(``query_db_params`` — no posting engine yet, Task 4 builds it): the
``cashbox_operations`` table carries BEFORE UPDATE/DELETE triggers,
plain INSERTs are legal. The balance assertions ride SUM (order-
independent) and the POST response's own ``balance_after_kopecks``
(the fresh row is chronologically last — the inserts are dated into
the past), so the direct-seed dates never distort the sequence.
"""

import json
import sqlite3
import uuid as _uuid

import pytest
from sqlalchemy.exc import OperationalError

from src.auth.passwords import hash_password
from src.errors import ERROR_MESSAGES, ErrorCode
from src.services.cashbox import CashboxService
from tests.conftest import ADMIN_PHONE, insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

CASHBOXES_URL = "/api/v1/cashboxes"
MASTER_PASSWORD = "master-pass-1"


# ─── helpers ───────────────────────────────────────────────────────────────────


def _make_cashbox(client, name: str) -> dict:
    """Create a cashbox through the API (the suite's default factory)."""
    resp = client.post(CASHBOXES_URL, json={"name": name, "commission_kind": "percent"})
    assert resp.status_code == 201, f"create cashbox failed: {resp.text}"
    return resp.json()


def _operations_url(cashbox_id: str) -> str:
    return f"{CASHBOXES_URL}/{cashbox_id}/operations"


def _insert_operation(
    cashbox_id: str,
    amount_kopecks: int,
    *,
    op_id: str | None = None,
    operation_type: str = "payment",
    slot: str = "receipt",
    posted_at: str = "2024-06-01 12:00:00",
    payment_source_id: str | None = None,
    service_id: str | None = None,
    service_name: str | None = None,
    cashbox_name: str | None = None,
    reason: str | None = None,
    actor_id: str | None = None,
) -> str:
    """Seed one ledger row directly (the posting engine is Task 4).

    Full-control variant over the directory suite's minimal seeder:
    id, ``posted_at`` and every snapshot/reason/actor column are
    explicit — the order/balance/payload tests need them. Manual-style
    defaults (``payment_source_id``/``posting_revision`` NULL) satisfy
    the posting-uniqueness index (SQLite NULLs are distinct).
    """
    op_id = op_id or str(_uuid.uuid4())
    query_db_params(
        "INSERT INTO cashbox_operations "
        "(id, cashbox_id, amount_kopecks, operation_type, slot, payment_source_id, "
        " service_id, service_name, cashbox_name, reason, actor_id, "
        " payment_at, posted_at, created_at, updated_at) "
        "VALUES (:id, :cashbox_id, :amount, :operation_type, :slot, :payment_source_id, "
        " :service_id, :service_name, :cashbox_name, :reason, :actor_id, "
        " :posted_at, :posted_at, datetime('now'), datetime('now'))",
        {
            "id": op_id,
            "cashbox_id": cashbox_id,
            "amount": amount_kopecks,
            "operation_type": operation_type,
            "slot": slot,
            "payment_source_id": payment_source_id,
            "service_id": service_id,
            "service_name": service_name,
            "cashbox_name": cashbox_name,
            "reason": reason,
            "actor_id": actor_id,
            "posted_at": posted_at,
        },
    )
    return op_id


def _insert_payment(record_id: str, amount: int = 3500) -> str:
    """Seed one payment row directly (payment creation is Task-4 flux)."""
    payment_id = str(_uuid.uuid4())
    query_db_params(
        "INSERT INTO payments (id, record_id, amount, created_at, updated_at) "
        "VALUES (:id, :record_id, :amount, datetime('now'), datetime('now'))",
        {"id": payment_id, "record_id": record_id, "amount": amount},
    )
    return payment_id


def _record_service(record_id: str) -> tuple[str, str]:
    """The (service_id, service_name) a real posting would snapshot."""
    rows = query_db(
        "SELECT s.id AS service_id, s.title AS service_name "
        "FROM records r "
        "JOIN activities a ON a.id = r.activity_id "
        "JOIN services s ON s.id = a.service_id "
        f"WHERE r.id = '{record_id}'"
    )
    assert rows, f"record chain not found: {record_id}"
    return rows[0]["service_id"], rows[0]["service_name"]


@pytest.fixture
def master_client(api_client, login_as):
    """A client logged in as a master-role user (fresh row per test).

    The master role carries no ``cashboxes:*`` tokens — the ledger is
    admin-only (the spec: «Мастер и клиент получают 403»).
    """
    phone = f"+7999{_uuid.uuid4().hex[:7]}"
    insert_user(phone, hash_password(MASTER_PASSWORD), role="master")
    client = login_as(phone, MASTER_PASSWORD)
    yield client
    client.cookies.clear()


# ─── issued order, payload, pagination ─────────────────────────────────────────


class TestIssuedOrderAndPayload:
    def test_newest_first_order_and_row_payload(self, api_client) -> None:
        """Issued ``posted_at DESC, id DESC``; every payload field rides
        through: signed amount, snapshots, reason, actor, posted_at."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 50000, posted_at="2024-01-01 10:00:00")
        _insert_operation(
            cashbox["id"],
            -2000,
            operation_type="withdrawal",
            slot="manual",
            posted_at="2024-01-02 11:30:00",
            cashbox_name="Касса А",
            reason="Снятие в кассу банка",
            actor_id="actor-1",
        )
        _insert_operation(
            cashbox["id"],
            35000,
            posted_at="2024-01-03 09:15:00",
            service_id="svc-1",
            service_name="Живопись",
            cashbox_name="Касса А",
        )

        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 3
        assert body["page"] == 1
        assert body["per_page"] == 20

        items = body["items"]
        # Newest first — the API contract order (the UI keeps it).
        assert [row["posted_at"] for row in items] == [
            "2024-01-03T09:15:00",
            "2024-01-02T11:30:00",
            "2024-01-01T10:00:00",
        ]
        first = items[0]
        assert first["operation_type"] == "payment"
        assert first["amount_kopecks"] == 35000  # signed
        assert first["service_id"] == "svc-1"
        assert first["service_name"] == "Живопись"
        assert first["cashbox_name"] == "Касса А"
        assert first["reason"] is None
        assert first["actor_id"] is None
        assert first["payment"] is None  # manual-free posting seed

        second = items[1]
        assert second["operation_type"] == "withdrawal"
        assert second["amount_kopecks"] == -2000
        assert second["reason"] == "Снятие в кассу банка"
        assert second["actor_id"] == "actor-1"

    def test_same_posted_at_tie_breaks_by_id_desc(self, api_client) -> None:
        """Equal ``posted_at`` → the id DESC tie-break (the contract's
        second sort key, deterministic across pages)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(
            cashbox["id"], 1000, op_id="t-aaa", posted_at="2024-01-01 10:00:00"
        )
        _insert_operation(
            cashbox["id"], 2000, op_id="t-zzz", posted_at="2024-01-01 10:00:00"
        )

        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200
        items = resp.json()["items"]
        assert [row["id"] for row in items] == ["t-zzz", "t-aaa"]
        # Balances accumulate chronologically (ASC id): aaa → 1000, zzz → 3000.
        assert [row["balance_after_kopecks"] for row in items] == [3000, 1000]

    def test_pagination_over_multi_page_ledger(self, api_client) -> None:
        """25 rows, per_page=10: three exact pages + the empty tail; the
        running balances prove the FULL-set window (op N holds the sum
        100·N·(N+1)/2 regardless of which page it lands on)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        for i in range(1, 26):
            _insert_operation(
                cashbox["id"],
                i * 100,
                op_id=f"op-{i:03d}",
                posted_at=f"2024-01-01 00:{i:02d}:00",
            )

        def _page(n: int) -> dict:
            resp = api_client.get(
                _operations_url(cashbox["id"]), params={"page": n, "per_page": 10}
            )
            assert resp.status_code == 200, resp.text
            return resp.json()

        first = _page(1)
        assert first["total"] == 25
        assert [row["id"] for row in first["items"]] == [f"op-{i:03d}" for i in range(25, 15, -1)]
        assert first["items"][0]["balance_after_kopecks"] == 32500  # 100·(1+…+25)
        assert first["items"][-1]["balance_after_kopecks"] == 13600  # 100·(1+…+16)

        second = _page(2)
        assert [row["id"] for row in second["items"]] == [f"op-{i:03d}" for i in range(15, 5, -1)]
        # Page boundary: the first row of page 2 accounts for ALL earlier
        # operations (op-15 = 100·(1+…+15)) — not just the page's own rows.
        assert second["items"][0]["balance_after_kopecks"] == 12000
        assert second["items"][-1]["balance_after_kopecks"] == 2100

        third = _page(3)
        assert [row["id"] for row in third["items"]] == [f"op-{i:03d}" for i in range(5, 0, -1)]
        assert third["items"][0]["balance_after_kopecks"] == 1500
        assert third["items"][-1]["balance_after_kopecks"] == 100

        assert _page(99)["items"] == []

    def test_per_page_over_100_is_422(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.get(
            _operations_url(cashbox["id"]), params={"per_page": 101}
        )
        assert resp.status_code == 422, resp.text

    def test_id_narrowing_keeps_full_ledger_balances(self, api_client) -> None:
        """The ``?id=`` brick narrows the page AND the total; the balance
        window stays full-ledger (narrowing never rewrites history)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(
            cashbox["id"], 10000, op_id=str(_uuid.uuid4()), posted_at="2024-01-01 10:00:00"
        )
        second_id = _insert_operation(
            cashbox["id"], 5000, op_id=str(_uuid.uuid4()), posted_at="2024-01-02 10:00:00"
        )

        resp = api_client.get(
            _operations_url(cashbox["id"]), params={"id": [second_id]}
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 1
        assert [row["id"] for row in body["items"]] == [second_id]
        # The narrowed row still reports its true chronological balance —
        # the earlier (un-narrowed) operation is accounted for.
        assert body["items"][0]["balance_after_kopecks"] == 15000


class TestRunningBalance:
    def test_time_wins_over_id_order_across_page_boundary(self, api_client) -> None:
        """The spec's adversarial pair: ``posted_at`` and id lexical order
        in OPPOSITE directions. An id-only window would put «aa» first
        (balances 5000/15000); the chronological contract must put «zz»
        first (10000 → then 15000) — time wins on EVERY page."""
        cashbox = _make_cashbox(api_client, "Касса А")
        # Lexically LAST id, chronologically FIRST.
        _insert_operation(
            cashbox["id"],
            10000,
            op_id="zz-op-early",
            posted_at="2024-01-01 10:00:00",
        )
        # Lexically FIRST id, chronologically LAST.
        _insert_operation(
            cashbox["id"],
            5000,
            op_id="aa-op-late",
            posted_at="2024-01-02 10:00:00",
        )

        resp1 = api_client.get(_operations_url(cashbox["id"]), params={"per_page": 1})
        assert resp1.status_code == 200, resp1.text
        page1 = resp1.json()
        assert page1["total"] == 2
        assert page1["items"][0]["id"] == "aa-op-late"
        assert page1["items"][0]["balance_after_kopecks"] == 15000

        resp2 = api_client.get(
            _operations_url(cashbox["id"]), params={"page": 2, "per_page": 1}
        )
        assert resp2.status_code == 200, resp2.text
        page2 = resp2.json()
        assert page2["items"][0]["id"] == "zz-op-early"
        assert page2["items"][0]["balance_after_kopecks"] == 10000

    def test_negative_rows_accumulate_signed(self, api_client) -> None:
        """Reversals/withdrawals carry their sign into the running sum —
        the balance after the last row equals SUM(all amounts)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 50000, posted_at="2024-01-01 10:00:00")
        _insert_operation(
            cashbox["id"], -50000, operation_type="reversal", slot="reversal_receipt",
            posted_at="2024-01-02 10:00:00",
        )
        _insert_operation(
            cashbox["id"], -2000, operation_type="withdrawal", slot="manual",
            posted_at="2024-01-03 10:00:00",
        )

        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200
        items = resp.json()["items"]
        # Chronological: +50000 → −50000 → −2000; issued newest first.
        assert [row["balance_after_kopecks"] for row in items] == [-2000, 0, 50000]


# ─── the originating-payment link ───────────────────────────────────────────────


class TestPaymentLink:
    def test_link_shown_then_hidden_after_payment_deletion(
        self, api_client, create_record
    ) -> None:
        """The link rides the ``payment_source_id`` → payments join: shown
        with the payment's record id while the payment EXISTS, hidden
        after its hard delete — the row itself always survives."""
        cashbox = _make_cashbox(api_client, "Касса А")
        record = create_record()
        record_id = record["id"]
        service_id, service_name = _record_service(record_id)
        payment_id = _insert_payment(record_id, 3500)

        posted = _insert_operation(
            cashbox["id"],
            350000,
            posted_at="2024-02-01 10:00:00",
            payment_source_id=payment_id,
            service_id=service_id,
            service_name=service_name,
            cashbox_name="Касса А",
        )
        # A manual neighbour without a payment — the link stays None.
        _insert_operation(
            cashbox["id"],
            -2000,
            operation_type="withdrawal",
            slot="manual",
            posted_at="2024-02-02 10:00:00",
            reason="Снятие",
        )

        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200, resp.text
        by_id = {row["id"]: row for row in resp.json()["items"]}
        assert by_id[posted]["payment"] == {"id": payment_id, "record_id": record_id}
        assert by_id[posted]["service_id"] == service_id
        assert by_id[posted]["service_name"] == service_name

        manual = next(row for row in by_id.values() if row["id"] != posted)
        assert manual["payment"] is None

        # Hard-delete the payment (the ledger column is a plain string,
        # no FK) — the link hides, the row stays with its snapshots.
        query_db_params("DELETE FROM payments WHERE id = :id", {"id": payment_id})
        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 2
        by_id = {row["id"]: row for row in body["items"]}
        assert by_id[posted]["payment"] is None
        assert by_id[posted]["service_id"] == service_id
        assert by_id[posted]["amount_kopecks"] == 350000


# ─── guards and edge states ─────────────────────────────────────────────────────


class TestGuardsAndEdges:
    def test_empty_history_is_valid(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 0
        assert body["items"] == []

    def test_archived_cashbox_keeps_history_readable(self, api_client) -> None:
        """Archive hides the cashbox from new payments, not its ledger
        (spec: «Архивирование … сохраняет историю»)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 25000)
        resp = api_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/archive")
        assert resp.status_code == 200, resp.text

        resp = api_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == 1
        assert body["items"][0]["balance_after_kopecks"] == 25000

    def test_actor_null_reads_as_system_migration(self, api_client) -> None:
        """``actor_id = NULL`` is the migration backfill's system author —
        the API passes the null through, the UI renders
        «Система (миграция)»; a real actor id rides unchanged."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(
            cashbox["id"], 10000, actor_id=None, posted_at="2024-01-01 10:00:00"
        )
        _insert_operation(
            cashbox["id"], 1000, actor_id="admin-uuid", posted_at="2024-01-02 10:00:00"
        )

        items = api_client.get(_operations_url(cashbox["id"])).json()["items"]
        assert items[1]["actor_id"] is None  # «Система (миграция)» on the screen
        assert items[0]["actor_id"] == "admin-uuid"

    def test_unknown_cashbox_404(self, api_client) -> None:
        resp = api_client.get(_operations_url(str(_uuid.uuid4())))
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NOT_FOUND.value

    def test_master_403_on_history(self, master_client, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _insert_operation(cashbox["id"], 10000)

        resp = master_client.get(_operations_url(cashbox["id"]))
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_client_jar_not_read_on_history(self, api_client) -> None:
        """The spec's «клиент получает 403» lives at the permission layer
        for staff sessions; a client-audience session is refused EARLIER
        — staff guards read only ``memo_staff_session`` (#584 cookie
        separation, the directory suite's canon pin)."""
        staff_token = api_client.cookies.get("memo_staff_session")
        assert staff_token, "api_client fixture must arrive logged in"
        api_client.cookies.clear()
        api_client.cookies.set("memo_client_session", staff_token)

        cashbox_id = str(_uuid.uuid4())
        resp = api_client.get(_operations_url(cashbox_id))
        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── the manual POST half (#850 Task 3, dispatch line 2) ───────────────────────


def _withdrawal(
    amount_kopecks: int = 9000,
    reason: str = "Снятие наличных",
    op_id: str | None = None,
) -> dict:
    """A withdrawal payload with a fresh client UUID (unless pinned)."""
    return {
        "kind": "withdrawal",
        "operation_id": op_id or str(_uuid.uuid4()),
        "amount_kopecks": amount_kopecks,
        "reason": reason,
    }


def _adjustment(
    expected: int,
    target: int,
    reason: str = "Начальный остаток",
    op_id: str | None = None,
) -> dict:
    """An adjustment payload with a fresh client UUID (unless pinned)."""
    return {
        "kind": "adjustment",
        "operation_id": op_id or str(_uuid.uuid4()),
        "expected_balance_kopecks": expected,
        "target_balance_kopecks": target,
        "reason": reason,
    }


def _post_operation(client, cashbox_id: str, payload: dict):
    return client.post(_operations_url(cashbox_id), json=payload)


def _balance(client, cashbox_id: str) -> int:
    """The cashbox's ledger balance through the admin directory list.

    There is no single-GET route on the directory (the spec's route
    table): the balance rides the list's ``?id=`` narrowing with
    ``status=all`` (archived cashboxes stay readable too).
    """
    resp = client.get(CASHBOXES_URL, params={"status": "all", "id": cashbox_id})
    assert resp.status_code == 200, resp.text
    items = resp.json()["items"]
    assert len(items) == 1, f"expected the one narrowed cashbox: {items}"
    return items[0]["balance_kopecks"]


def _history(client, cashbox_id: str) -> list[dict]:
    """The full ledger page (default per_page 20 suffices here)."""
    resp = client.get(_operations_url(cashbox_id))
    assert resp.status_code == 200, resp.text
    return resp.json()["items"]


def _admin_id() -> str:
    """The fixture admin's users.id — the author of every api_client call."""
    return query_db(f"SELECT id FROM users WHERE phone='{ADMIN_PHONE}'")[0]["id"]


def _operation_audit_rows() -> list[dict]:
    """All manual-operation journal rows in commit order (append-only)."""
    return query_db(
        "SELECT user_id, user_role, action, entity, entity_id, entity_label, changes "
        "FROM audit_logs WHERE entity='cashbox_operations' ORDER BY rowid"
    )


class TestManualOperationSequence:
    """The spec's «Ручные операции» sequence: «Начальный остаток» to
    500 ₽, then a 100 ₽ payment with a 10 ₽ commission (direct-seed —
    the posting engine is Task 4), a 90 ₽ withdrawal and a reconcile to
    450 ₽ → 500/590/500/450 ₽."""

    def test_spec_sequence_balances(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")

        # Step 1 — «Начальный остаток»: a fresh cashbox reconciles to
        # 500 ₽ (50000 kopecks) with expected 0.
        resp = _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["operation_type"] == "adjustment"
        assert body["amount_kopecks"] == 50000
        assert body["balance_after_kopecks"] == 50000
        assert body["reason"] == "Начальный остаток"
        assert body["cashbox_name"] == "Касса А"  # the posting-time snapshot
        assert body["actor_id"] == _admin_id()
        assert body["service_id"] is None and body["service_name"] is None
        assert body["payment"] is None  # a manual row has no payment link

        # Step 2 — a 100 ₽ payment lands as receipt + commission rows
        # (DIRECT seed; the posting engine is Task 4): balance 59000.
        _insert_operation(
            cashbox["id"], 10000,
            operation_type="payment", slot="receipt",
            posted_at="2024-06-01 12:00:00",
        )
        _insert_operation(
            cashbox["id"], -1000,
            operation_type="commission", slot="commission",
            posted_at="2024-06-01 12:00:01",
        )
        assert _balance(api_client, cashbox["id"]) == 59000

        # Step 3 — withdrawal 90 ₽: a NEGATIVE ledger row → 500 ₽.
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(9000))
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["operation_type"] == "withdrawal"
        assert body["amount_kopecks"] == -9000  # the server negates
        assert body["balance_after_kopecks"] == 50000
        withdrawal_id = body["id"]

        # Step 4 — reconcile to 450 ₽: the nonzero signed difference.
        resp = _post_operation(
            api_client, cashbox["id"], _adjustment(50000, 45000, reason="Сверка остатка")
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["amount_kopecks"] == -5000
        assert body["balance_after_kopecks"] == 45000
        assert _balance(api_client, cashbox["id"]) == 45000

        # The full ledger: 5 rows, newest first; the running balances
        # accumulate chronologically (the payment rows are dated into
        # the past — each row shows the balance after ITS position).
        items = _history(api_client, cashbox["id"])
        assert [row["operation_type"] for row in items] == [
            "adjustment", "withdrawal", "adjustment", "commission", "payment",
        ]
        assert [row["amount_kopecks"] for row in items] == [
            -5000, -9000, 50000, -1000, 10000,
        ]
        assert [row["balance_after_kopecks"] for row in items] == [
            45000, 50000, 59000, 9000, 10000,
        ]
        # Manual rows carry the reason + the admin author; the payment
        # rows (direct seed without snapshots) do not.
        by_type: dict[str, list[dict]] = {}
        for row in items:
            by_type.setdefault(row["operation_type"], []).append(row)
        assert by_type["withdrawal"][0]["reason"] == "Снятие наличных"
        assert by_type["withdrawal"][0]["id"] == withdrawal_id
        assert by_type["adjustment"][0]["reason"] == "Сверка остатка"
        assert by_type["adjustment"][1]["reason"] == "Начальный остаток"
        assert by_type["payment"][0]["reason"] is None


class TestPostValidation422:
    """Schema-level rejections — no DB round-trip, no ledger row."""

    def _assert_no_rows(self, cashbox_id: str, expected: int) -> None:
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox_id}'"
        )
        assert rows[0]["n"] == expected

    def test_non_uuid_operation_id_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        payload = _withdrawal()
        payload["operation_id"] = "not-a-uuid"
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_fractional_kopecks_rejected(self, api_client) -> None:
        """The schema pins integer kopecks — a float amount (9000.5) is
        a 422 ``int_from_float`` rejection, never a silent rounding."""
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(9000.5))
        assert resp.status_code == 422, resp.text
        payload = _adjustment(0, 500)
        payload["target_balance_kopecks"] = 500.5
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_non_positive_withdrawal_amount_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(0))
        assert resp.status_code == 422, resp.text
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(-5000))
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_negative_target_balance_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = _post_operation(api_client, cashbox["id"], _adjustment(0, -1))
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_blank_and_whitespace_reason_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(reason=""))
        assert resp.status_code == 422, resp.text
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(reason="   \n\t "))
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_unknown_kind_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        payload = _withdrawal()
        payload["kind"] = "payment"
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 422, resp.text
        del payload["kind"]
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_shape_crossing_field_rejected(self, api_client) -> None:
        """The union is strict: a withdrawal carrying an adjustment
        field is a validation error, not a silently ignored field."""
        cashbox = _make_cashbox(api_client, "Касса А")
        payload = _withdrawal()
        payload["expected_balance_kopecks"] = 0
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 422, resp.text
        self._assert_no_rows(cashbox["id"], 0)

    def test_zero_difference_adjustment_is_no_change(self, api_client) -> None:
        """Target == actual → 422 ``CASHBOX_NO_CHANGE`` — the server
        posts nonzero differences only; no row is written."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        resp = _post_operation(api_client, cashbox["id"], _adjustment(50000, 50000))
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NO_CHANGE.value
        self._assert_no_rows(cashbox["id"], 1)


class TestPostConflictsAndIdempotency:
    """The «Сбои и восстановление» contract: the client UUID is the
    idempotency key — same body → the original row (200), another
    payload/author → 409 ``CASHBOX_OPERATION_CONFLICT``."""

    def test_stale_expected_gives_409_without_operation(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        resp = _post_operation(
            api_client, cashbox["id"], _adjustment(40000, 45000, reason="Сверка")
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_STALE.value
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 1  # the stale reconcile posted nothing
        assert _balance(api_client, cashbox["id"]) == 50000

    def test_idempotent_adjustment_replay_beats_the_stale_gate(
        self, api_client
    ) -> None:
        """A repeat of an ALREADY-POSTED adjustment returns the original
        (200) even though its ``expected`` no longer matches the
        balance — idempotency is checked BEFORE the gates, and no
        second row (nor a second journal mark) appears."""
        cashbox = _make_cashbox(api_client, "Касса А")
        payload = _adjustment(0, 50000)
        first = _post_operation(api_client, cashbox["id"], payload)
        assert first.status_code == 201, first.text

        second = _post_operation(api_client, cashbox["id"], payload)
        assert second.status_code == 200, second.text
        assert second.json()["id"] == first.json()["id"]
        assert second.json()["amount_kopecks"] == 50000
        assert second.json()["balance_after_kopecks"] == 50000

        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 1
        assert len(_operation_audit_rows()) == 1  # one posting — one mark

    def test_idempotent_withdrawal_replay_returns_original(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        payload = _withdrawal(9000)
        first = _post_operation(api_client, cashbox["id"], payload)
        assert first.status_code == 201, first.text

        second = _post_operation(api_client, cashbox["id"], payload)
        assert second.status_code == 200, second.text
        assert second.json()["id"] == first.json()["id"]
        # The recomputed running balance of the ORIGINAL row — the
        # money moved once (50000 − 9000), the replay added nothing.
        assert second.json()["balance_after_kopecks"] == 41000
        assert _balance(api_client, cashbox["id"]) == 41000
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 2

    def test_conflicting_repeat_different_payload_is_409(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        op_id = str(_uuid.uuid4())
        first = _post_operation(
            api_client, cashbox["id"], _withdrawal(9000, op_id=op_id)
        )
        assert first.status_code == 201, first.text

        # Same UUID, another amount — the journal must refuse.
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(1000, op_id=op_id))
        assert resp.status_code == 409, resp.text
        assert (
            resp.json()["detail"]["code"] == ErrorCode.CASHBOX_OPERATION_CONFLICT.value
        )
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 2  # the setup pair only — the conflict added nothing

    def test_conflicting_repeat_by_another_author_is_409(
        self, api_client, login_as
    ) -> None:
        """Same UUID + same body from a DIFFERENT admin → 409: the
        author is part of the idempotency identity (spec: «другой
        payload/автор … получает 409»)."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        payload = _withdrawal(9000)
        first = _post_operation(api_client, cashbox["id"], payload)
        assert first.status_code == 201, first.text

        other = insert_user(
            f"+7999{_uuid.uuid4().hex[:7]}",
            hash_password("other-admin-pass"),
            role="admin",
        )
        other_client = login_as(other["phone"], "other-admin-pass")
        try:
            resp = _post_operation(other_client, cashbox["id"], payload)
            assert resp.status_code == 409, resp.text
            assert (
                resp.json()["detail"]["code"]
                == ErrorCode.CASHBOX_OPERATION_CONFLICT.value
            )
        finally:
            other_client.cookies.clear()

    def test_conflicting_repeat_of_adjustment_with_shifted_target_is_409(
        self, api_client
    ) -> None:
        """For an adjustment the payload fingerprint is the
        ``target − expected`` difference AND the reason: a shifted
        target with the same UUID → 409, no second row."""
        cashbox = _make_cashbox(api_client, "Касса А")
        op_id = str(_uuid.uuid4())
        first = _post_operation(
            api_client, cashbox["id"], _adjustment(0, 50000, op_id=op_id)
        )
        assert first.status_code == 201, first.text

        resp = _post_operation(
            api_client, cashbox["id"], _adjustment(0, 40000, op_id=op_id)
        )
        assert resp.status_code == 409, resp.text
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 1


class TestPostBalanceRules:
    """«Ручная отрицательная операция допустима только если её
    результат неотрицателен; при уже отрицательном остатке разрешены
    только положительные корректировки» — manual rows only (a payment
    cancellation going negative is Task 4's legitimate flow)."""

    def _seed_negative_balance(self, cashbox_id: str) -> None:
        _insert_operation(
            cashbox_id, 50000,
            operation_type="payment", slot="receipt",
            posted_at="2024-06-01 12:00:00",
        )
        # A payment cancellation drove the balance negative — legitimate.
        _insert_operation(
            cashbox_id, -100000,
            operation_type="reversal", slot="reversal_receipt",
            posted_at="2024-06-02 12:00:00",
        )

    def test_withdrawal_below_zero_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 10000))
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(20000))
        assert resp.status_code == 422, resp.text
        assert (
            resp.json()["detail"]["code"] == ErrorCode.CASHBOX_BALANCE_NEGATIVE.value
        )
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 1
        assert _balance(api_client, cashbox["id"]) == 10000

    def test_withdrawal_to_exact_zero_allowed(self, api_client) -> None:
        """«Результат неотрицателен» — landing exactly at 0 is legal."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 10000))
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(10000))
        assert resp.status_code == 201, resp.text
        assert resp.json()["balance_after_kopecks"] == 0
        assert _balance(api_client, cashbox["id"]) == 0

    def test_negative_balance_positive_adjustment_passes(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        self._seed_negative_balance(cashbox["id"])
        assert _balance(api_client, cashbox["id"]) == -50000

        resp = _post_operation(
            api_client,
            cashbox["id"],
            _adjustment(-50000, 0, reason="Сверка: закрытие расхождения"),
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["amount_kopecks"] == 50000
        assert body["balance_after_kopecks"] == 0
        assert _balance(api_client, cashbox["id"]) == 0

    def test_negative_balance_withdrawal_rejected(self, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        self._seed_negative_balance(cashbox["id"])
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(1000))
        assert resp.status_code == 422, resp.text
        assert (
            resp.json()["detail"]["code"] == ErrorCode.CASHBOX_BALANCE_NEGATIVE.value
        )
        rows = query_db(
            "SELECT COUNT(*) AS n FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}'"
        )
        assert rows[0]["n"] == 2  # only the seeded pair exists


class TestPaymentDeletionNegativeBalance:
    """The spec scenario «Проверка отрицательного остатка» (#850 Task 5).

    A 0% cashbox takes 100 ₽ (a real posted payment), the admin
    withdraws 90 ₽ (balance 10 ₽), then the payment is deleted through
    the unified-delete contract — preview ``?dry_run=true`` stages
    nothing, the commit drives the balance to −90 ₽ («Расхождение», a
    legitimate ledger state that only a payment compensation can
    produce). Against the negative balance a manual withdrawal gets 422
    ``CASHBOX_BALANCE_NEGATIVE``; a downward adjustment cannot even be
    expressed — ``target_balance_kopecks`` is ``ge=0`` (schema 422, the
    same «manual rows never land below zero» invariant one layer
    earlier); the positive adjustment to 0 ₽ passes. The manual rows
    are payment-unattributed (``payment_source_id`` NULL)."""

    def test_payment_deletion_drives_negative_manual_rules_follow(
        self, api_client, create_record,
    ) -> None:
        cashbox = _make_cashbox(api_client, "Касса Н")  # percent 0 — без комиссии
        record = create_record()
        resp = api_client.post(
            "/api/v1/payments",
            json={"record_id": record["id"], "amount": 100, "cashbox_id": cashbox["id"]},
        )
        assert resp.status_code == 201, resp.text
        payment_id = resp.json()["id"]
        assert _balance(api_client, cashbox["id"]) == 10000

        # The admin withdraws 90 ₽ — balance 10 ₽.
        resp = _post_operation(
            api_client, cashbox["id"], _withdrawal(9000, reason="Снятие в банк"),
        )
        assert resp.status_code == 201, resp.text
        assert _balance(api_client, cashbox["id"]) == 1000

        # The payment is deleted: preview first (nothing moves), then commit.
        resp = api_client.request(
            "DELETE", f"/api/v1/payments/{payment_id}", params={"dry_run": "true"},
        )
        assert resp.status_code == 204, resp.text
        assert _balance(api_client, cashbox["id"]) == 1000  # preview stages NOTHING
        resp = api_client.request(
            "DELETE", f"/api/v1/payments/{payment_id}", json={"expected": {}},
        )
        assert resp.status_code == 204, resp.text
        assert _balance(api_client, cashbox["id"]) == -9000  # «Расхождение»

        # A manual withdrawal against the negative balance → 422.
        resp = _post_operation(api_client, cashbox["id"], _withdrawal(1000))
        assert resp.status_code == 422, resp.text
        assert (
            resp.json()["detail"]["code"] == ErrorCode.CASHBOX_BALANCE_NEGATIVE.value
        )

        # A downward adjustment is unexpressable at a negative balance:
        # the negative target dies on the schema's ``ge=0``.
        resp = _post_operation(
            api_client, cashbox["id"],
            _adjustment(-9000, -10000, reason="Сверка вниз"),
        )
        assert resp.status_code == 422, resp.text

        # The positive adjustment back to 0 ₽ passes.
        resp = _post_operation(
            api_client, cashbox["id"],
            _adjustment(-9000, 0, reason="Сверка: закрытие расхождения"),
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["amount_kopecks"] == 9000
        assert body["balance_after_kopecks"] == 0
        assert _balance(api_client, cashbox["id"]) == 0

        # Every manual row of the scenario is payment-unattributed: only
        # the SUCCESSFUL withdrawal and the closing adjustment wrote rows
        # (the two 422 attempts staged nothing).
        manual = query_db(
            "SELECT payment_source_id FROM cashbox_operations "
            f"WHERE cashbox_id='{cashbox['id']}' AND slot='manual'"
        )
        assert len(manual) == 2
        assert all(row["payment_source_id"] is None for row in manual)


class TestPostGuardsAndAudit:
    """Access, archived-cashbox closeout, the immutable-ledger 405 and
    the same-transaction journal row."""

    def test_master_403_on_post(self, master_client, api_client) -> None:
        cashbox = _make_cashbox(api_client, "Касса А")
        resp = _post_operation(master_client, cashbox["id"], _withdrawal(1000))
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_FORBIDDEN.value

    def test_unknown_cashbox_404_on_post(self, api_client) -> None:
        resp = _post_operation(api_client, str(_uuid.uuid4()), _withdrawal(1000))
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.CASHBOX_NOT_FOUND.value

    def test_archived_cashbox_accepts_manual_operations(self, api_client) -> None:
        """Archive blocks new PAYMENTS, not the closeout: withdrawal and
        adjustment stay legal on an archived cashbox."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 30000))
        resp = api_client.post(f"{CASHBOXES_URL}/{cashbox['id']}/archive")
        assert resp.status_code == 200, resp.text

        resp = _post_operation(api_client, cashbox["id"], _withdrawal(10000))
        assert resp.status_code == 201, resp.text
        resp = _post_operation(
            api_client, cashbox["id"], _adjustment(20000, 0, reason="Закрытие кассы")
        )
        assert resp.status_code == 201, resp.text
        assert _balance(api_client, cashbox["id"]) == 0

    def test_patch_delete_on_operations_path_405(self, api_client) -> None:
        """The ledger is immutable (DB triggers) and the journal has NO
        edit routes — PATCH/DELETE on the operations path (the same
        path GET/POST live on) fall out of the router as 405."""
        cashbox = _make_cashbox(api_client, "Касса А")
        for method in (api_client.patch, api_client.delete):
            resp = method(_operations_url(cashbox["id"]))
            assert resp.status_code == 405, resp.text

    def test_manual_operation_journaled_with_amount_type_reason(
        self, api_client
    ) -> None:
        """The audit row rides the SAME transaction: entity
        ``cashbox_operations``, action create, ``changes`` carries the
        amount/type/reason, the author is the acting admin."""
        cashbox = _make_cashbox(api_client, "Касса А")
        _post_operation(api_client, cashbox["id"], _adjustment(0, 50000))
        op_id = str(_uuid.uuid4())
        resp = _post_operation(
            api_client, cashbox["id"], _withdrawal(9000, op_id=op_id)
        )
        assert resp.status_code == 201, resp.text

        rows = [
            row for row in _operation_audit_rows() if row["entity_id"] == op_id
        ]
        assert len(rows) == 1, f"exactly one journal row expected: {rows}"
        row = rows[0]
        assert row["action"] == "create"
        assert row["user_id"] == _admin_id()
        assert row["user_role"] == "admin"
        assert row["entity_label"] == "Операция по кассе withdrawal, -9000"
        changes = json.loads(row["changes"])
        assert changes["operation_type"] == [None, "withdrawal"]
        assert changes["amount_kopecks"] == [None, -9000]
        assert changes["reason"] == [None, "Снятие наличных"]


class TestDbBusyHandler:
    """The global busy-database handler (#850 Task 3, dispatch line 3).

    A locked SQLite database (SQLITE_BUSY, «database is locked»)
    inside a cashbox mutation → 503 ``DB_BUSY`` with the canonical
    Russian message; the whole ``@transactional`` Unit of Work stays
    rolled back (the get_db_session teardown confirms the rollback
    BEFORE the exception middleware answers), so the identical
    retried mutation succeeds. Non-lock OperationalErrors keep their
    current behavior — never swallowed into a 503.
    """

    @staticmethod
    def _patch_busy(monkeypatch) -> None:
        """Make ``create_operation`` raise a lock-flavored OperationalError."""

        def _raise_busy(*args, **kwargs):
            raise OperationalError(
                "INSERT INTO cashbox_operations",
                {},
                sqlite3.OperationalError("database is locked"),
            )

        monkeypatch.setattr(CashboxService, "create_operation", _raise_busy)

    def test_locked_db_503_db_busy_state_untouched_retry_succeeds(
        self, api_client, monkeypatch
    ) -> None:
        """SQLITE_BUSY mid-mutation → 503 DB_BUSY, the ledger untouched,
        the identical retried mutation posts exactly once (the spec's
        «повтор после 503 безопасен» contract)."""
        cashbox = _make_cashbox(api_client, "Касса Busy")
        payload = _adjustment(0, 50000)
        original = CashboxService.create_operation

        self._patch_busy(monkeypatch)
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"] == {
            "code": ErrorCode.DB_BUSY.value,
            "message": ERROR_MESSAGES[ErrorCode.DB_BUSY],
        }

        # The rolled-back mutation left no trace: zero balance, no rows.
        assert _balance(api_client, cashbox["id"]) == 0
        assert _history(api_client, cashbox["id"]) == []

        # Retry safety: the identical mutation (same operation_id) now
        # succeeds and posts exactly one ledger row.
        monkeypatch.setattr(CashboxService, "create_operation", original)
        resp = _post_operation(api_client, cashbox["id"], payload)
        assert resp.status_code == 201, resp.text
        assert resp.json()["balance_after_kopecks"] == 50000
        assert _balance(api_client, cashbox["id"]) == 50000
        assert len(_history(api_client, cashbox["id"])) == 1

    def test_other_operational_error_keeps_catch_all_behavior(
        self, api_client, monkeypatch
    ) -> None:
        """A non-lock OperationalError («no such table») is re-raised by
        the handler — it keeps its current catch-all behavior (500
        INTERNAL_ERROR via ServerErrorMiddleware), never a 503. With the
        default ``raise_server_exceptions`` TestClient the re-raise
        surfaces to the caller instead of producing a response."""
        cashbox = _make_cashbox(api_client, "Касса Broken")

        def _raise_other(*args, **kwargs):
            raise OperationalError(
                "SELECT 1",
                {},
                sqlite3.OperationalError("no such table: ghosts"),
            )

        monkeypatch.setattr(CashboxService, "create_operation", _raise_other)
        with pytest.raises(OperationalError):
            _post_operation(api_client, cashbox["id"], _adjustment(0, 1000))
        assert _history(api_client, cashbox["id"]) == []
