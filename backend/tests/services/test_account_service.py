"""Tests for the account service — the manual operations ledger and the
history read (GH #913 Task 2 step 3; the #850 ledger rules carried
over unchanged).

Service-level port of the #850 manual-operation suite: the spec
sequence 500 → 590 → 500 → 450 ₽ («Начальный остаток» to 500 ₽, a 100 ₽
payment with a 10 ₽ commission seeded directly — the posting engine is
Task 4 —, a 90 ₽ withdrawal and a reconcile to 450 ₽), the balance rules
(a manual row never lands below zero; at an already-negative balance
only positive adjustments pass), the ``operation_id`` idempotency (same
body → the original row, another payload/author →
``ACCOUNT_OPERATION_CONFLICT``), the stale-expected 409 and the
no-change 422 — the SAME numbers as the #850 suite, through
:class:`AccountService` calls instead of HTTP (the API half of the
#850 file — 403/401 guards, the pagination ``422`` brick, the 503
mapping — lives in ``tests/test_api_accounts.py`` and the global
error handlers).

NEW in #913 — every manual row asserts the snapshot contract: the
``account_name`` snapshot at posting time, ``payment_method_id`` /
``payment_method_name`` / ``commission_rate`` NULL.

Scenario-level DB: a per-test file-based SQLite with the FULL
``create_all`` schema (the ``tests/services`` scratch-DB idiom) — no app
fixtures, so the suite runs without the HTTP stack; the audit machinery
runs through the real ``@transactional`` wrapper with the actor set via
``set_actor`` (the request guard's service-level stand-in).
"""

from __future__ import annotations

import uuid as _uuid
from contextlib import contextmanager
from datetime import datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import event, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from src.db.base import Base
from src.events import audit
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.repositories.account import get_account_repository
from src.schemas.account import (
    AccountAdjustmentCreate,
    AccountView,
    AccountWithdrawalCreate,
)
from src.services.account import AccountService

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator
    from pathlib import Path

    from sqlalchemy.ext.asyncio import AsyncSession

ADMIN_ID = "44444444-4444-4444-8444-444444444444"
OTHER_ADMIN_ID = "55555555-5555-5555-8555-555555555555"


@pytest.fixture
async def maker(tmp_path: Path) -> AsyncIterator[async_sessionmaker]:
    """A file-based SQLite with the FULL create_all schema.

    The ``tests/services`` scratch-DB idiom (the #850 posting suite's
    fixture): FK pragma ON, one engine per test, the whole metadata —
    no conftest app DB, no HTTP stack.
    """
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'account.db'}")

    @event.listens_for(engine.sync_engine, "connect")
    def _foreign_keys(dbapi_conn: Any, _record: Any) -> None:
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


def _service() -> AccountService:
    """The factory wiring (a fresh instance per call is harmless)."""
    return AccountService(get_account_repository(), Account, AccountView)


@contextmanager
def _acting_as(user_id: str, role: str = "admin") -> Iterator[None]:
    """The audit actor context — the request guard's service stand-in."""
    token = audit.set_actor(user_id=user_id, roles=[role])
    try:
        yield
    finally:
        audit.reset_actor(token)


async def _make_account(maker: async_sessionmaker[AsyncSession], name: str = "Счёт А") -> Account:
    """One account row seeded directly (directory CRUD is the API suite's
    scope) + the two actor user rows: the journal's ``user_id`` FK needs
    REAL users rows for the audit marks the service writes."""
    from src.models.user import User

    async with maker() as session:
        for user_id in (ADMIN_ID, OTHER_ADMIN_ID):
            session.add(
                User(id=user_id, phone=f"+7999{user_id[:7]}", role="admin")
            )
        account = Account(name=name)
        session.add(account)
        await session.commit()
        return account


def _withdrawal(
    amount_kopecks: int = 9000,
    reason: str = "Снятие наличных",
    op_id: str | None = None,
) -> AccountWithdrawalCreate:
    """A withdrawal with a fresh client UUID (unless pinned)."""
    return AccountWithdrawalCreate(
        kind="withdrawal",
        operation_id=op_id or str(_uuid.uuid4()),
        amount_kopecks=amount_kopecks,
        reason=reason,
    )


def _adjustment(
    expected: int,
    target: int,
    reason: str = "Начальный остаток",
    op_id: str | None = None,
) -> AccountAdjustmentCreate:
    """An adjustment with a fresh client UUID (unless pinned)."""
    return AccountAdjustmentCreate(
        kind="adjustment",
        operation_id=op_id or str(_uuid.uuid4()),
        expected_balance_kopecks=expected,
        target_balance_kopecks=target,
        reason=reason,
    )


async def _seed_operation(
    maker: async_sessionmaker[AsyncSession],
    account_id: str,
    amount_kopecks: int,
    *,
    op_id: str | None = None,
    operation_type: str = "payment",
    slot: str = "receipt",
    posted_at: datetime | None = None,
    reason: str | None = None,
    actor_id: str | None = None,
) -> str:
    """Seed one ledger row directly (the #850 direct-INSERT idiom — the
    posting engine is Task 4). Manual-style NULLs for
    ``payment_source_id``/``posting_revision`` satisfy the posting
    uniqueness index (SQLite NULLs are distinct)."""
    row_id = op_id or str(_uuid.uuid4())
    posted_at = posted_at or datetime(2024, 6, 1, 12, 0, 0)
    async with maker() as session:
        session.add(
            AccountOperation(
                id=row_id,
                account_id=account_id,
                amount_kopecks=amount_kopecks,
                operation_type=operation_type,
                slot=slot,
                payment_source_id=None,
                posting_revision=None,
                reason=reason,
                actor_id=actor_id,
                payment_at=posted_at,
                posted_at=posted_at,
            )
        )
        await session.commit()
    return row_id


async def _balance(maker: async_sessionmaker[AsyncSession], account_id: str) -> int:
    """The directory's balance aggregate (the #850 helper's service twin)."""
    async with maker() as session:
        view = await _service().get_with_stats(session, account_id)
        assert view is not None, f"account {account_id} vanished"
        return view.balance_kopecks


async def _history(
    maker: async_sessionmaker[AsyncSession],
    account_id: str,
    **params: Any,
) -> list[Any]:
    """The full ledger page (default per_page 20 suffices here)."""
    async with maker() as session:
        page = await _service().list_operations(session, account_id, **params)
        assert page is not None, f"account {account_id} vanished"
        return list(page.items)


async def _operation_audit_rows(maker: async_sessionmaker[AsyncSession]) -> list[Any]:
    """All manual-operation journal rows (the append-only read)."""
    from src.models.audit_log import AuditLog

    async with maker() as session:
        rows = (
            await session.execute(
                select(AuditLog)
                .where(AuditLog.entity == "account_operations")
                .order_by(AuditLog.created_at, AuditLog.id)
            )
        ).scalars().all()
        return list(rows)


# ─── the manual POST half: the spec sequence ───────────────────────────────────


class TestManualOperationSequence:
    """The spec's «Ручные операции» sequence: «Начальный остаток» to
    500 ₽, then a 100 ₽ payment with a 10 ₽ commission (direct seed —
    the posting engine is Task 4), a 90 ₽ withdrawal and a reconcile to
    450 ₽ → 500/590/500/450 ₽."""

    async def test_spec_sequence_balances(self, maker) -> None:
        account = await _make_account(maker, "Счёт А")
        service = _service()

        # Step 1 — «Начальный остаток»: a fresh account reconciles to
        # 500 ₽ (50000 kopecks) with expected 0.
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, created = await service.create_operation(
                    session, account.id, _adjustment(0, 50000)
                )
        assert created is True
        assert view.operation_type == "adjustment"
        assert view.amount_kopecks == 50000
        assert view.balance_after_kopecks == 50000
        assert view.reason == "Начальный остаток"
        assert view.account_name == "Счёт А"  # the posting-time snapshot
        assert view.actor_id == ADMIN_ID
        assert view.service_id is None and view.service_name is None
        assert view.payment is None  # a manual row has no payment link
        # NEW #913 snapshot contract on a manual row:
        assert view.payment_method_id is None
        assert view.payment_method_name is None
        assert view.commission_rate is None

        # Step 2 — a 100 ₽ payment lands as receipt + commission rows
        # (direct seed; the posting engine is Task 4): balance 59000.
        await _seed_operation(
            maker, account.id, 10000, posted_at=datetime(2024, 6, 1, 12, 0, 0)
        )
        await _seed_operation(
            maker,
            account.id,
            -1000,
            operation_type="commission",
            slot="commission",
            posted_at=datetime(2024, 6, 1, 12, 0, 1),
        )
        assert await _balance(maker, account.id) == 59000

        # Step 3 — withdrawal 90 ₽: a NEGATIVE ledger row → 500 ₽.
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, created = await service.create_operation(
                    session, account.id, _withdrawal(9000)
                )
        assert created is True
        assert view.operation_type == "withdrawal"
        assert view.amount_kopecks == -9000  # the server negates
        assert view.balance_after_kopecks == 50000
        withdrawal_id = view.id

        # Step 4 — reconcile to 450 ₽: the nonzero signed difference.
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, created = await service.create_operation(
                    session,
                    account.id,
                    _adjustment(50000, 45000, reason="Сверка остатка"),
                )
        assert created is True
        assert view.amount_kopecks == -5000
        assert view.balance_after_kopecks == 45000
        assert await _balance(maker, account.id) == 45000

        # The full ledger: 5 rows, newest first; the running balances
        # accumulate chronologically (the payment rows are dated into
        # the past — each row shows the balance after ITS position).
        items = await _history(maker, account.id)
        assert [row.operation_type for row in items] == [
            "adjustment", "withdrawal", "adjustment", "commission", "payment",
        ]
        assert [row.amount_kopecks for row in items] == [
            -5000, -9000, 50000, -1000, 10000,
        ]
        assert [row.balance_after_kopecks for row in items] == [
            45000, 50000, 59000, 9000, 10000,
        ]
        # Manual rows carry the reason + the admin author; the payment
        # rows (direct seed without snapshots) do not.
        by_type: dict[str, list[Any]] = {}
        for row in items:
            by_type.setdefault(row.operation_type, []).append(row)
        assert by_type["withdrawal"][0].reason == "Снятие наличных"
        assert by_type["withdrawal"][0].id == withdrawal_id
        assert by_type["adjustment"][0].reason == "Сверка остатка"
        assert by_type["adjustment"][1].reason == "Начальный остаток"
        assert by_type["payment"][0].reason is None
        # NEW #913 snapshot contract across the whole page: every MANUAL
        # row carries the account-name snapshot and no method/rate
        # fields; the seeded payment rows (no snapshots) show them NULL.
        for row in items:
            if row.operation_type in {"withdrawal", "adjustment"}:
                assert row.account_name == "Счёт А"
                assert row.actor_id == ADMIN_ID
            assert row.payment_method_id is None
            assert row.payment_method_name is None
            assert row.commission_rate is None


# ─── the history read (#850 GET half, service level) ───────────────────────────


class TestHistoryRead:
    """Issued order ``posted_at DESC, id DESC``; the running balance is
    computed over the FULL ledger chronologically, so ANY page boundary
    stays exact."""

    async def test_newest_first_order_and_row_payload(self, maker) -> None:
        """Every payload field rides through: signed amount, snapshots,
        reason, actor, posted_at; issued newest first."""
        account = await _make_account(maker, "Счёт А")
        await _seed_operation(
            maker, account.id, 50000, posted_at=datetime(2024, 1, 1, 10, 0, 0)
        )
        await _seed_operation(
            maker,
            account.id,
            -2000,
            operation_type="withdrawal",
            slot="manual",
            posted_at=datetime(2024, 1, 2, 11, 30, 0),
            reason="Снятие в банк",
            actor_id="actor-1",
        )
        await _seed_operation(
            maker, account.id, 35000, posted_at=datetime(2024, 1, 3, 9, 15, 0)
        )

        items = await _history(maker, account.id)
        assert len(items) == 3
        # Newest first — the API contract order (the UI keeps it).
        assert [row.posted_at for row in items] == [
            datetime(2024, 1, 3, 9, 15, 0),
            datetime(2024, 1, 2, 11, 30, 0),
            datetime(2024, 1, 1, 10, 0, 0),
        ]
        first = items[0]
        assert first.operation_type == "payment"
        assert first.amount_kopecks == 35000  # signed
        assert first.service_id is None
        assert first.service_name is None
        assert first.account_name is None  # the seed carries no snapshot
        assert first.reason is None
        assert first.actor_id is None
        assert first.payment is None  # manual-free posting seed

        second = items[1]
        assert second.operation_type == "withdrawal"
        assert second.amount_kopecks == -2000
        assert second.reason == "Снятие в банк"
        assert second.actor_id == "actor-1"

    async def test_same_posted_at_tie_breaks_by_id_desc(self, maker) -> None:
        """Equal ``posted_at`` → the id DESC tie-break (the contract's
        second sort key, deterministic across pages)."""
        account = await _make_account(maker, "Счёт А")
        await _seed_operation(
            maker, account.id, 1000, op_id="t-aaa", posted_at=datetime(2024, 1, 1, 10, 0, 0)
        )
        await _seed_operation(
            maker, account.id, 2000, op_id="t-zzz", posted_at=datetime(2024, 1, 1, 10, 0, 0)
        )

        items = await _history(maker, account.id)
        assert [row.id for row in items] == ["t-zzz", "t-aaa"]
        # Balances accumulate chronologically (ASC id): aaa → 1000, zzz → 3000.
        assert [row.balance_after_kopecks for row in items] == [3000, 1000]

    async def test_pagination_over_multi_page_ledger(self, maker) -> None:
        """25 rows, per_page=10: three exact pages + the empty tail; the
        running balances prove the FULL-set window (op N holds the sum
        100·N·(N+1)/2 regardless of which page it lands on)."""
        account = await _make_account(maker, "Счёт А")
        for i in range(1, 26):
            await _seed_operation(
                maker,
                account.id,
                i * 100,
                op_id=f"op-{i:03d}",
                posted_at=datetime(2024, 1, 1, 0, i, 0),
            )

        async def _page(n: int) -> Any:
            async with maker() as session:
                page = await _service().list_operations(
                    session, account.id, page=n, per_page=10
                )
                assert page is not None
                return page

        first = await _page(1)
        assert first.total == 25
        assert [row.id for row in first.items] == [f"op-{i:03d}" for i in range(25, 15, -1)]
        assert first.items[0].balance_after_kopecks == 32500  # 100·(1+…+25)
        assert first.items[-1].balance_after_kopecks == 13600  # 100·(1+…+16)

        second = await _page(2)
        assert [row.id for row in second.items] == [f"op-{i:03d}" for i in range(15, 5, -1)]
        # Page boundary: the first row of page 2 accounts for ALL earlier
        # operations (op-15 = 100·(1+…+15)) — not just the page's own rows.
        assert second.items[0].balance_after_kopecks == 12000
        assert second.items[-1].balance_after_kopecks == 2100

        third = await _page(3)
        assert [row.id for row in third.items] == [f"op-{i:03d}" for i in range(5, 0, -1)]
        assert third.items[0].balance_after_kopecks == 1500
        assert third.items[-1].balance_after_kopecks == 100

        assert (await _page(99)).items == []

    async def test_id_narrowing_keeps_full_ledger_balances(self, maker) -> None:
        """The ``?id=`` brick narrows the page AND the total; the balance
        window stays full-ledger (narrowing never rewrites history)."""
        account = await _make_account(maker, "Счёт А")
        first_id = str(_uuid.uuid4())
        await _seed_operation(
            maker, account.id, 10000, op_id=first_id, posted_at=datetime(2024, 1, 1, 10, 0, 0)
        )
        second_id = str(_uuid.uuid4())
        await _seed_operation(
            maker, account.id, 5000, op_id=second_id, posted_at=datetime(2024, 1, 2, 10, 0, 0)
        )

        async with maker() as session:
            page = await _service().list_operations(
                session, account.id, ids=[UUID(second_id)]
            )
            assert page is not None
        assert page.total == 1
        assert [row.id for row in page.items] == [second_id]
        # The narrowed row still reports its true chronological balance —
        # the earlier (un-narrowed) operation is accounted for.
        assert page.items[0].balance_after_kopecks == 15000

    async def test_time_wins_over_id_order_across_page_boundary(self, maker) -> None:
        """The spec's adversarial pair: ``posted_at`` and id lexical order
        in OPPOSITE directions. An id-only window would put «aa» first
        (balances 5000/15000); the chronological contract must put «zz»
        first (10000 → then 15000) — time wins on EVERY page."""
        account = await _make_account(maker, "Счёт А")
        # Lexically LAST id, chronologically FIRST.
        await _seed_operation(
            maker,
            account.id,
            10000,
            op_id="zz-op-early",
            posted_at=datetime(2024, 1, 1, 10, 0, 0),
        )
        # Lexically FIRST id, chronologically LAST.
        await _seed_operation(
            maker,
            account.id,
            5000,
            op_id="aa-op-late",
            posted_at=datetime(2024, 1, 2, 10, 0, 0),
        )

        async with maker() as session:
            page1 = await _service().list_operations(session, account.id, per_page=1)
            assert page1 is not None
        assert page1.total == 2
        assert page1.items[0].id == "aa-op-late"
        assert page1.items[0].balance_after_kopecks == 15000

        async with maker() as session:
            page2 = await _service().list_operations(
                session, account.id, page=2, per_page=1
            )
            assert page2 is not None
        assert page2.items[0].id == "zz-op-early"
        assert page2.items[0].balance_after_kopecks == 10000

    async def test_negative_rows_accumulate_signed(self, maker) -> None:
        """Reversals/withdrawals carry their sign into the running sum —
        the balance after the last row equals SUM(all amounts)."""
        account = await _make_account(maker, "Счёт А")
        await _seed_operation(maker, account.id, 50000, posted_at=datetime(2024, 1, 1, 10, 0, 0))
        await _seed_operation(
            maker,
            account.id,
            -50000,
            operation_type="reversal",
            slot="reversal_receipt",
            posted_at=datetime(2024, 1, 2, 10, 0, 0),
        )
        await _seed_operation(
            maker,
            account.id,
            -2000,
            operation_type="withdrawal",
            slot="manual",
            posted_at=datetime(2024, 1, 3, 10, 0, 0),
        )

        items = await _history(maker, account.id)
        # Chronological: +50000 → −50000 → −2000; issued newest first.
        assert [row.balance_after_kopecks for row in items] == [-2000, 0, 50000]

    async def test_empty_history_is_valid(self, maker) -> None:
        account = await _make_account(maker, "Счёт А")
        items = await _history(maker, account.id)
        assert items == []

    async def test_archived_account_keeps_history_readable(self, maker) -> None:
        """Archive hides the account from new payments, not its ledger
        (spec: «Архивирование … сохраняет историю»)."""
        account = await _make_account(maker, "Счёт А")
        await _seed_operation(maker, account.id, 25000)
        async with maker() as session:
            assert await _service().archive(session, account.id) is True

        items = await _history(maker, account.id)
        assert len(items) == 1
        assert items[0].balance_after_kopecks == 25000

    async def test_actor_null_reads_as_system_migration(self, maker) -> None:
        """``actor_id = NULL`` is the migration backfill's system author —
        the read passes the null through, the UI renders
        «Система (миграция)»; a real actor id rides unchanged."""
        account = await _make_account(maker, "Счёт А")
        await _seed_operation(
            maker, account.id, 10000, actor_id=None, posted_at=datetime(2024, 1, 1, 10, 0, 0)
        )
        await _seed_operation(
            maker, account.id, 1000, actor_id="admin-uuid", posted_at=datetime(2024, 1, 2, 10, 0, 0)
        )

        items = await _history(maker, account.id)
        assert items[1].actor_id is None  # «Система (миграция)» on the screen
        assert items[0].actor_id == "admin-uuid"


# ─── schema gates — the #850 422 numbers, before any DB round-trip ─────────────


class TestSchemaGates:
    """The input contract the service receives: integer kopecks, a
    positive withdrawal, a non-negative target, a non-blank reason, the
    strict ``kind`` discrimination. Each rejection is a construction-time
    ``ValidationError`` — no ledger row, ever."""

    async def test_no_rows(self, maker) -> None:
        account = await _make_account(maker, "Счёт А")
        assert await _balance(maker, account.id) == 0
        items = await _history(maker, account.id)
        assert items == []

    def test_non_uuid_operation_id_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _withdrawal(op_id="not-a-uuid")

    def test_fractional_kopecks_rejected(self) -> None:
        """The schema pins integer kopecks — a float amount (9000.5) is
        a validation rejection, never a silent rounding."""
        with pytest.raises(ValidationError):
            _withdrawal(9000.5)  # type: ignore[arg-type]
        with pytest.raises(ValidationError):
            _adjustment(0, 500.5)  # type: ignore[arg-type]

    def test_non_positive_withdrawal_amount_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _withdrawal(0)
        with pytest.raises(ValidationError):
            _withdrawal(-5000)

    def test_negative_target_balance_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _adjustment(0, -1)

    def test_blank_and_whitespace_reason_rejected(self) -> None:
        with pytest.raises(ValidationError):
            _withdrawal(reason="")
        with pytest.raises(ValidationError):
            _withdrawal(reason="   \n\t ")

    def test_unknown_kind_rejected(self) -> None:
        with pytest.raises(ValidationError):
            AccountWithdrawalCreate(
                kind="payment",  # type: ignore[arg-type]
                operation_id=str(_uuid.uuid4()),
                amount_kopecks=9000,
                reason="Снятие наличных",
            )
        with pytest.raises(ValidationError):
            AccountWithdrawalCreate(
                operation_id=str(_uuid.uuid4()),
                amount_kopecks=9000,
                reason="Снятие наличных",
            )

    def test_shape_crossing_field_rejected(self) -> None:
        """The union is strict: a withdrawal carrying an adjustment
        field is a validation error, not a silently ignored field."""
        with pytest.raises(ValidationError):
            AccountWithdrawalCreate(
                kind="withdrawal",
                operation_id=str(_uuid.uuid4()),
                amount_kopecks=9000,
                reason="Снятие наличных",
                expected_balance_kopecks=0,
            )


# ─── the сверка gates: stale + no change ───────────────────────────────────────


class TestStaleAndNoChange:
    async def test_stale_expected_gives_409_without_operation(self, maker) -> None:
        """``expected_balance_kopecks`` ≠ the actual balance →
        ``AccountStaleError`` (409), no operation written."""
        from src.domain.errors import AccountStaleError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        with pytest.raises(AccountStaleError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(
                        session,
                        account.id,
                        _adjustment(40000, 45000, reason="Сверка"),
                    )
        items = await _history(maker, account.id)
        assert len(items) == 1  # the stale reconcile posted nothing
        assert await _balance(maker, account.id) == 50000

    async def test_zero_difference_adjustment_is_no_change(self, maker) -> None:
        """Target == actual → ``AccountNoChangeError`` (422) — the server
        posts nonzero differences only; no row is written."""
        from src.domain.errors import AccountNoChangeError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        with pytest.raises(AccountNoChangeError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(
                        session, account.id, _adjustment(50000, 50000)
                    )
        items = await _history(maker, account.id)
        assert len(items) == 1


# ─── the «Сбои и восстановление» contract: idempotency by operation_id ─────────


class TestIdempotency:
    """The client UUID is the idempotency key — same body → the original
    row (``created=False``), another payload/author →
    ``AccountOperationConflictError`` (409)."""

    async def test_idempotent_adjustment_replay_beats_the_stale_gate(
        self, maker
    ) -> None:
        """A repeat of an ALREADY-POSTED adjustment returns the original
        (``created=False``) even though its ``expected`` no longer
        matches the balance — idempotency is checked BEFORE the gates,
        and no second row (nor a second journal mark) appears."""
        account = await _make_account(maker, "Счёт А")
        service = _service()
        payload = _adjustment(0, 50000)
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                first, created = await service.create_operation(session, account.id, payload)
        assert created is True

        async with maker() as session:
            with _acting_as(ADMIN_ID):
                second, created = await service.create_operation(session, account.id, payload)
        assert created is False
        assert second.id == first.id
        assert second.amount_kopecks == 50000
        assert second.balance_after_kopecks == 50000

        items = await _history(maker, account.id)
        assert len(items) == 1
        assert len(await _operation_audit_rows(maker)) == 1  # one posting — one mark

    async def test_idempotent_withdrawal_replay_returns_original(self, maker) -> None:
        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        payload = _withdrawal(9000)
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                first, created = await service.create_operation(session, account.id, payload)
        assert created is True

        async with maker() as session:
            with _acting_as(ADMIN_ID):
                second, created = await service.create_operation(session, account.id, payload)
        assert created is False
        assert second.id == first.id
        # The recomputed running balance of the ORIGINAL row — the
        # money moved once (50000 − 9000), the replay added nothing.
        assert second.balance_after_kopecks == 41000
        assert await _balance(maker, account.id) == 41000
        items = await _history(maker, account.id)
        assert len(items) == 2

    async def test_conflicting_repeat_different_payload_is_409(self, maker) -> None:
        from src.domain.errors import AccountOperationConflictError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        op_id = str(_uuid.uuid4())
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(
                    session, account.id, _withdrawal(9000, op_id=op_id)
                )

        # Same UUID, another amount — the journal must refuse.
        with pytest.raises(AccountOperationConflictError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(
                        session, account.id, _withdrawal(1000, op_id=op_id)
                    )
        items = await _history(maker, account.id)
        assert len(items) == 2  # the setup pair only — the conflict added nothing

    async def test_conflicting_repeat_by_another_author_is_409(self, maker) -> None:
        """Same UUID + same body from a DIFFERENT admin → 409: the
        author is part of the idempotency identity (spec: «другой
        payload/автор … получает 409»)."""
        from src.domain.errors import AccountOperationConflictError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        payload = _withdrawal(9000)
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, payload)

        with pytest.raises(AccountOperationConflictError):
            async with maker() as session:
                with _acting_as(OTHER_ADMIN_ID, role="admin"):
                    await service.create_operation(session, account.id, payload)

    async def test_conflicting_repeat_of_adjustment_with_shifted_target_is_409(
        self, maker
    ) -> None:
        """For an adjustment the payload fingerprint is the
        ``target − expected`` difference AND the reason: a shifted
        target with the same UUID → 409, no second row."""
        from src.domain.errors import AccountOperationConflictError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        op_id = str(_uuid.uuid4())
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(
                    session, account.id, _adjustment(0, 50000, op_id=op_id)
                )

        with pytest.raises(AccountOperationConflictError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(
                        session, account.id, _adjustment(0, 40000, op_id=op_id)
                    )
        items = await _history(maker, account.id)
        assert len(items) == 1


# ─── balance rules («отрицательный остаток») ───────────────────────────────────


class TestBalanceRules:
    """«Ручная отрицательная операция допустима только если её
    результат неотрицателен; при уже отрицательном остатке разрешены
    только положительные корректировки» — manual rows only (a payment
    cancellation going negative is Task 4's legitimate flow)."""

    async def _seed_negative_balance(self, maker, account_id: str) -> None:
        await _seed_operation(
            maker, account_id, 50000, posted_at=datetime(2024, 6, 1, 12, 0, 0)
        )
        # A payment cancellation drove the balance negative — legitimate.
        await _seed_operation(
            maker,
            account_id,
            -100000,
            operation_type="reversal",
            slot="reversal_receipt",
            posted_at=datetime(2024, 6, 2, 12, 0, 0),
        )

    async def test_withdrawal_below_zero_rejected(self, maker) -> None:
        from src.domain.errors import AccountBalanceNegativeError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 10000))
        with pytest.raises(AccountBalanceNegativeError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(session, account.id, _withdrawal(20000))
        items = await _history(maker, account.id)
        assert len(items) == 1
        assert await _balance(maker, account.id) == 10000

    async def test_withdrawal_to_exact_zero_allowed(self, maker) -> None:
        """«Результат неотрицателен» — landing exactly at 0 is legal."""
        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 10000))
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, _created = await service.create_operation(
                    session, account.id, _withdrawal(10000)
                )
        assert view.balance_after_kopecks == 0
        assert await _balance(maker, account.id) == 0

    async def test_negative_balance_positive_adjustment_passes(self, maker) -> None:
        account = await _make_account(maker, "Счёт А")
        service = _service()
        await self._seed_negative_balance(maker, account.id)
        assert await _balance(maker, account.id) == -50000

        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, _created = await service.create_operation(
                    session,
                    account.id,
                    _adjustment(-50000, 0, reason="Сверка: закрытие расхождения"),
                )
        assert view.amount_kopecks == 50000
        assert view.balance_after_kopecks == 0
        assert await _balance(maker, account.id) == 0

    async def test_negative_balance_withdrawal_rejected(self, maker) -> None:
        from src.domain.errors import AccountBalanceNegativeError

        account = await _make_account(maker, "Счёт А")
        service = _service()
        await self._seed_negative_balance(maker, account.id)
        with pytest.raises(AccountBalanceNegativeError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(session, account.id, _withdrawal(1000))
        items = await _history(maker, account.id)
        assert len(items) == 2  # only the seeded pair exists


# ─── guards and edge states ────────────────────────────────────────────────────


class TestGuards:
    async def test_unknown_account_post_raises_not_found(self, maker) -> None:
        from src.domain.errors import AccountNotFoundError

        service = _service()
        with pytest.raises(AccountNotFoundError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(
                        session, str(_uuid.uuid4()), _withdrawal(1000)
                    )

    async def test_unknown_account_history_is_none(self, maker) -> None:
        async with maker() as session:
            assert await _service().list_operations(session, str(_uuid.uuid4())) is None

    async def test_archived_account_accepts_manual_operations(self, maker) -> None:
        """Archive blocks new PAYMENTS, not the closeout: withdrawal and
        adjustment stay legal on an archived account."""
        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 30000))
        async with maker() as session:
            assert await service.archive(session, account.id) is True

        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, _created = await service.create_operation(
                    session, account.id, _withdrawal(10000)
                )
        assert view.balance_after_kopecks == 20000
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, _created = await service.create_operation(
                    session,
                    account.id,
                    _adjustment(20000, 0, reason="Закрытие счёта"),
                )
        assert view.balance_after_kopecks == 0
        assert await _balance(maker, account.id) == 0


# ─── the same-transaction journal mark ─────────────────────────────────────────


class TestAudit:
    async def test_manual_operation_journaled_with_amount_type_reason(
        self, maker
    ) -> None:
        """The journal row rides the SAME transaction: entity
        ``account_operations``, action create, ``changes`` carries the
        amount/type/reason, the author is the acting admin."""
        account = await _make_account(maker, "Счёт А")
        service = _service()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(session, account.id, _adjustment(0, 50000))
        op_id = str(_uuid.uuid4())
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                await service.create_operation(
                    session, account.id, _withdrawal(9000, op_id=op_id)
                )

        rows = [row for row in await _operation_audit_rows(maker) if row.entity_id == op_id]
        assert len(rows) == 1, f"exactly one journal row expected: {rows}"
        row = rows[0]
        assert row.action == "create"
        assert row.user_id == ADMIN_ID
        assert row.user_role == "admin"
        # The titled prefix («Операция по счёту») arrives with the
        # audit-signature rename; the type + signed amount are the
        # carried-over contract.
        assert "withdrawal, -9000" in row.entity_label
        assert row.changes["operation_type"] == [None, "withdrawal"]
        assert row.changes["amount_kopecks"] == [None, -9000]
        assert row.changes["reason"] == [None, "Снятие наличных"]


# ─── busy database — the service half of the 503 contract ──────────────────────


class TestDbBusy:
    """«Сбои и восстановление» (#850 carried over): a locked SQLite
    (SQLITE_BUSY, «database is locked») inside an account mutation does
    NOT commit — the whole ``@transactional`` Unit of Work stays rolled
    back, and the identical retried mutation posts exactly once. The
    HTTP half (503 ``DB_BUSY`` mapping) lives with the global error
    handlers; its catalogue contract is pinned by
    ``tests/test_account_error_codes.py``."""

    async def test_locked_db_leaves_state_untouched_retry_succeeds(
        self, maker, monkeypatch
    ) -> None:
        import sqlite3

        account = await _make_account(maker, "Счёт Busy")
        service = _service()
        payload = _adjustment(0, 50000)

        def _raise_busy(*args: Any, **kwargs: Any) -> None:
            raise OperationalError(
                "INSERT INTO account_operations",
                {},
                sqlite3.OperationalError("database is locked"),
            )

        # The mark fires AFTER the row's flush — the failure hits with
        # the INSERT already staged, exactly the mid-transaction lock.
        monkeypatch.setattr(audit, "mark_audit", _raise_busy)
        with pytest.raises(OperationalError):
            async with maker() as session:
                with _acting_as(ADMIN_ID):
                    await service.create_operation(session, account.id, payload)
        # The rolled-back mutation leaves no trace: closing the session
        # discards the staged (uncommitted) INSERT — the get_db_session
        # teardown's job in production.
        assert await _balance(maker, account.id) == 0
        assert await _history(maker, account.id) == []

        # Retry safety: the identical mutation (same operation_id) now
        # succeeds and posts exactly one ledger row.
        monkeypatch.undo()
        async with maker() as session:
            with _acting_as(ADMIN_ID):
                view, created = await service.create_operation(session, account.id, payload)
        assert created is True
        assert view.balance_after_kopecks == 50000
        assert await _balance(maker, account.id) == 50000
        assert len(await _history(maker, account.id)) == 1
