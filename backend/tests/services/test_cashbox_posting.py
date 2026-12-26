"""Tests for the cashbox posting engine (GH #850 Task 4).

Pure integer-commission math, ledger row builders and revision
counting — no floats anywhere (spec «Данные и инварианты») — plus ONE
DB-level test proving the posting uniqueness index
``uq_cashbox_operations_posting`` rejects a duplicate
(payment_source_id, posting_revision, slot) on a create_all SQLite.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from src.db.base import Base
from src.models.cashbox import Cashbox
from src.models.cashbox_operation import CashboxOperation
from src.services.cashbox_posting import (
    PostingPlan,
    PostingRefusal,
    build_commission_row,
    build_payment_posting,
    build_receipt_row,
    build_reversal_row,
    build_reversal_rows,
    compute_commission_kopecks,
    compute_net_receipt_kopecks,
    next_posting_revision,
)
from src.util.utc import utc_now

if TYPE_CHECKING:
    from pathlib import Path

    from sqlalchemy.ext.asyncio import AsyncEngine

# Shared posting context — a payment of 100 rub for «Стрижка» in «Наличные».
POSTING_KW: dict[str, Any] = {
    "payment_source_id": "11111111-1111-4111-8111-111111111111",
    "cashbox_id": "22222222-2222-4222-8222-222222222222",
    "cashbox_name": "Наличные",
    "service_id": "33333333-3333-4333-8333-333333333333",
    "service_name": "Стрижка",
    "payment_at": utc_now(),
    "actor_id": "44444444-4444-4444-8444-444444444444",
}


def _post(
    amount_rub: int,
    *,
    posting_revision: int = 1,
    commission_kind: str = "percent",
    commission_basis_points: int = 0,
    commission_fixed_kopecks: int | None = None,
) -> PostingPlan | PostingRefusal:
    """One payment posting through the engine with the shared context."""
    return build_payment_posting(
        amount_rub=amount_rub,
        posting_revision=posting_revision,
        commission_kind=commission_kind,
        commission_basis_points=commission_basis_points,
        commission_fixed_kopecks=commission_fixed_kopecks,
        **POSTING_KW,
    )


def _row_amounts(plan: PostingPlan) -> list[int]:
    return [row["amount_kopecks"] for row in plan.rows]


class TestCommissionMath:
    """compute_commission_kopecks — integer-only, single ROUND_HALF_UP."""

    def test_1001_rub_at_2_50_percent(self) -> None:
        assert compute_commission_kopecks(1001, commission_kind="percent", commission_basis_points=250) == 2503

    def test_half_kopeck_rounds_up(self) -> None:
        # 1 rub at 0.50% = 0.5 kopeck exactly — ROUND_HALF_UP rounds it UP.
        assert compute_commission_kopecks(1, commission_kind="percent", commission_basis_points=50) == 1

    def test_fixed_passes_through(self) -> None:
        assert compute_commission_kopecks(100, commission_kind="fixed", commission_fixed_kopecks=3000) == 3000

    def test_zero_percent_is_no_commission(self) -> None:
        assert compute_commission_kopecks(5000, commission_kind="percent", commission_basis_points=0) == 0

    def test_net_receipt_is_amount_minus_commission(self) -> None:
        assert compute_net_receipt_kopecks(1001, 2503) == 97597
        assert compute_net_receipt_kopecks(100, 3000) == 7000

    def test_negative_amount_refused(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            compute_commission_kopecks(-1, commission_kind="percent", commission_basis_points=250)


class TestPaymentPostingRows:
    """build_payment_posting — the receipt/commission row contract."""

    def test_1001_rub_at_2_50_percent_rows(self) -> None:
        plan = _post(1001, commission_basis_points=250)
        assert isinstance(plan, PostingPlan)
        # receipt +100100, commission −2503, net 97597 kopecks.
        assert _row_amounts(plan) == [100100, -2503]
        assert plan.receipt_kopecks == 100100
        assert plan.commission_kopecks == 2503
        assert plan.net_receipt_kopecks == 97597
        receipt, commission = plan.rows
        assert receipt["operation_type"] == "payment"
        assert receipt["slot"] == "receipt"
        assert commission["operation_type"] == "commission"
        assert commission["slot"] == "commission"

    def test_every_row_carries_the_posting_contract(self) -> None:
        plan = _post(1001, commission_basis_points=250)
        assert isinstance(plan, PostingPlan)
        for row in plan.rows:
            assert row["payment_source_id"] == POSTING_KW["payment_source_id"]
            assert row["posting_revision"] == 1
            assert row["service_id"] == POSTING_KW["service_id"]
            assert row["service_name"] == POSTING_KW["service_name"]
            assert row["cashbox_name"] == POSTING_KW["cashbox_name"]
            assert row["cashbox_id"] == POSTING_KW["cashbox_id"]
            assert row["payment_at"] is POSTING_KW["payment_at"]
            assert row["posted_at"] is not None
            assert row["actor_id"] == POSTING_KW["actor_id"]
            assert row["reason"] is None

    def test_fixed_30_on_100_rub(self) -> None:
        plan = _post(100, commission_kind="fixed", commission_fixed_kopecks=3000)
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [10000, -3000]
        assert plan.net_receipt_kopecks == 7000

    def test_zero_commission_produces_no_commission_row(self) -> None:
        percent_free = _post(500, commission_basis_points=0)
        assert isinstance(percent_free, PostingPlan)
        assert len(percent_free.rows) == 1
        assert percent_free.rows[0]["slot"] == "receipt"
        fixed_zero = _post(500, commission_kind="fixed", commission_fixed_kopecks=0)
        assert isinstance(fixed_zero, PostingPlan)
        assert len(fixed_zero.rows) == 1

    def test_fixed_equal_to_amount_is_allowed(self) -> None:
        # ≤ the payment amount — legal; the whole receipt goes to commission.
        plan = _post(100, commission_kind="fixed", commission_fixed_kopecks=10000)
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [10000, -10000]
        assert plan.net_receipt_kopecks == 0

    def test_builders_standalone(self) -> None:
        posted_at = utc_now()
        receipt = build_receipt_row(amount_rub=250, posting_revision=3, posted_at=posted_at, **POSTING_KW)
        assert receipt["amount_kopecks"] == 25000
        assert receipt["posted_at"] is posted_at
        commission = build_commission_row(commission_kopecks=625, posting_revision=3, posted_at=posted_at, **POSTING_KW)
        assert commission["amount_kopecks"] == -625


class TestFixedCommissionRefusal:
    """The fixed guard re-checks EVERY revision — refusal has NO rows."""

    def test_fixed_above_amount_refused_with_no_rows(self) -> None:
        # Fixed 10100 kopecks vs a 10000 kopeck (100 rub) payment.
        refusal = _post(100, commission_kind="fixed", commission_fixed_kopecks=10100)
        assert isinstance(refusal, PostingRefusal)
        assert refusal.reason == "fixed_commission_exceeds_amount"
        assert refusal.amount_kopecks == 10000
        assert refusal.fixed_commission_kopecks == 10100
        assert not refusal.rows

    def test_refusal_on_every_revision(self) -> None:
        for revision in (1, 2, 5):
            refusal = _post(
                100,
                posting_revision=revision,
                commission_kind="fixed",
                commission_fixed_kopecks=10100,
            )
            assert isinstance(refusal, PostingRefusal)


class TestReversalRows:
    """Reversals are EXACT negations of the rows they undo."""

    def _original_plan(self) -> PostingPlan:
        plan = _post(1001, commission_basis_points=250)
        assert isinstance(plan, PostingPlan)
        return plan

    def test_pair_negates_the_original_rows(self) -> None:
        original = self._original_plan()
        posted_at = utc_now()
        reversals = build_reversal_rows(
            original.rows,
            posting_revision=2,
            actor_id="99999999-9999-4999-8999-999999999999",
            posted_at=posted_at,
        )
        assert [row["amount_kopecks"] for row in reversals] == [-100100, 2503]
        first, second = reversals
        assert first["slot"] == "reversal_receipt"
        assert first["operation_type"] == "reversal"
        assert second["slot"] == "reversal_commission"
        assert second["operation_type"] == "reversal"
        for original_row, reversal in zip(original.rows, reversals, strict=True):
            # Snapshots and dates repeat verbatim — history undoes itself.
            assert reversal["payment_source_id"] == original_row["payment_source_id"]
            assert reversal["service_id"] == original_row["service_id"]
            assert reversal["service_name"] == original_row["service_name"]
            assert reversal["cashbox_name"] == original_row["cashbox_name"]
            assert reversal["payment_at"] == original_row["payment_at"]
            assert reversal["cashbox_id"] == original_row["cashbox_id"]
            # The NEW revision, fresh posted_at, the acting actor.
            assert reversal["posting_revision"] == 2
            assert reversal["posted_at"] is posted_at
            assert reversal["actor_id"] == "99999999-9999-4999-8999-999999999999"

    def test_single_reversal_row_builder(self) -> None:
        original = self._original_plan()
        reversal = build_reversal_row(original.rows[0], posting_revision=2)
        assert reversal["amount_kopecks"] == -original.rows[0]["amount_kopecks"]
        assert reversal["slot"] == "reversal_receipt"

    def test_manual_row_is_not_reversible(self) -> None:
        manual = {"slot": "manual", "amount_kopecks": -5000}
        with pytest.raises(ValueError, match="reversible"):
            build_reversal_row(manual, posting_revision=2)


class TestRevisionCounter:
    """posting_revision = max existing revision for the payment + 1."""

    def test_first_posting_is_revision_1(self) -> None:
        assert next_posting_revision(None) == 1

    def test_next_after_prior_rows(self) -> None:
        # Prior posting (revision 1) exists for the payment_source_id.
        prior = _post(1000, commission_basis_points=0)
        assert isinstance(prior, PostingPlan)
        max_existing = max(row["posting_revision"] for row in prior.rows)
        assert next_posting_revision(max_existing) == 2
        # The builders stamp the fresh rows with the NEXT revision.
        corrected = _post(
            1200,
            posting_revision=next_posting_revision(max_existing),
            commission_basis_points=250,
        )
        assert isinstance(corrected, PostingPlan)
        assert {row["posting_revision"] for row in corrected.rows} == {2}

    def test_skips_to_the_max_plus_one(self) -> None:
        assert next_posting_revision(4) == 5


class TestPostingUniquenessDb:
    """DB-level: create_all SQLite enforces uq_cashbox_operations_posting."""

    @pytest.fixture
    async def ledger_engine(self, tmp_path: Path) -> AsyncEngine:
        """A file-based SQLite with the FULL create_all schema."""
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'ledger.db'}")

        @event.listens_for(engine.sync_engine, "connect")
        def _foreign_keys(dbapi_conn: Any, _record: Any) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield engine
        await engine.dispose()

    async def test_duplicate_revision_slot_raises_integrity_error(self, ledger_engine: AsyncEngine) -> None:
        maker = async_sessionmaker(ledger_engine, expire_on_commit=False)
        async with maker() as session:
            cashbox = Cashbox(name="Наличные", commission_kind="percent", commission_basis_points=0)
            session.add(cashbox)
            await session.flush()
            row = build_receipt_row(
                amount_rub=100,
                payment_source_id=POSTING_KW["payment_source_id"],
                cashbox_id=cashbox.id,
                cashbox_name=cashbox.name,
                posting_revision=1,
                service_id=POSTING_KW["service_id"],
                service_name=POSTING_KW["service_name"],
                payment_at=utc_now(),
                actor_id=POSTING_KW["actor_id"],
            )
            session.add(CashboxOperation(**row))
            await session.flush()
            # Same (payment_source_id, posting_revision, slot) — the
            # unique index must refuse the second row.
            session.add(CashboxOperation(**dict(row)))
            with pytest.raises(IntegrityError):
                await session.flush()
            await session.rollback()
