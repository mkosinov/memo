"""Tests for the cashbox operations-history API (GH #850 Task 3).

Covers the GET half of the Task-3 scope (the manual POST half is the
same task's second dispatch line): the admin-only paginated ledger
``GET /api/v1/cashboxes/{id}/operations`` —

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

Ledger rows are seeded by DIRECT parameterized INSERT
(``query_db_params`` — no posting engine yet, Task 4 builds it): the
``cashbox_operations`` table carries BEFORE UPDATE/DELETE triggers,
plain INSERTs are legal.
"""

import uuid as _uuid

import pytest

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import insert_user, query_db, query_db_params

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
