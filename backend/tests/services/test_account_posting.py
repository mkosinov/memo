"""Tests for the account posting engine (#913 Task 4; ported from the
#850 cashbox posting tests per spec «Переименование в коде»).

Pure integer-commission math, the shared period selection (the rate =
the period effective on the PAYMENT's business date, not today), the
ledger row builders, the «2,50 %» / «30,00 ₽» rate snapshot format and
revision counting — no floats anywhere (spec «Данные и инварианты») —
plus ONE DB-level test proving the posting uniqueness index
``uq_account_operations_posting`` rejects a duplicate
(payment_source_id, posting_revision, slot) on a create_all SQLite.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from src.core.config import settings
from src.db.base import Base
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.payment_method_commission import PaymentMethodCommission
from src.services.account_posting import (
    PostingPlan,
    PostingRefusal,
    build_commission_row,
    build_payment_posting,
    build_receipt_row,
    build_reversal_row,
    build_reversal_rows,
    compute_commission_kopecks,
    compute_net_receipt_kopecks,
    format_commission_rate,
    next_posting_revision,
)
from src.util.utc import utc_now

if TYPE_CHECKING:
    from pathlib import Path

    from sqlalchemy.ext.asyncio import AsyncEngine

# The spec Tests numbers: periods 01.01 (2.00 %) and 15.01 (1.50 %),
# deterministic (no dependency on today's date).
JAN1 = date(2027, 1, 1)
JAN15 = date(2027, 1, 15)
TWO_PERIODS_ASC = [
    PaymentMethodCommission(
        payment_method_id="22222222-2222-4222-8222-222222222222",
        effective_from=JAN1,
        commission_kind="percent",
        commission_basis_points=200,
        commission_fixed_kopecks=None,
    ),
    PaymentMethodCommission(
        payment_method_id="22222222-2222-4222-8222-222222222222",
        effective_from=JAN15,
        commission_kind="percent",
        commission_basis_points=150,
        commission_fixed_kopecks=None,
    ),
]


def _business_moment(day: date, wall: time) -> datetime:
    """The naive-UTC instant of a business-zone wall clock — the exact
    inverse of ``PaymentMethodService.payment_business_date`` (the
    commissions tests use the same helper idiom)."""
    tz = ZoneInfo(settings.BUSINESS_TIMEZONE)
    return datetime.combine(day, wall, tzinfo=tz).astimezone(UTC).replace(tzinfo=None)


# Shared posting context — a payment of the «Карта» method posting onto
# its own account for «Стрижка», business date Jan 20 (after BOTH spec
# periods, so single-period ports select that period from any zone).
POSTING_KW: dict[str, Any] = {
    "payment_source_id": "11111111-1111-4111-8111-111111111111",
    "payment_method_id": "22222222-2222-4222-8222-222222222222",
    "payment_method_name": "Карта",
    "account_id": "33333333-3333-4333-8333-333333333333",
    "account_name": "Карта",
    "service_id": "44444444-4444-4444-8444-444444444444",
    "service_name": "Стрижка",
    "payment_at": _business_moment(date(2027, 1, 20), time(12, 0)),
    "actor_id": "55555555-5555-4555-8555-555555555555",
}


def _period(
    effective_from: date,
    *,
    kind: str = "percent",
    basis_points: int = 0,
    fixed_kopecks: int | None = None,
) -> PaymentMethodCommission:
    """One commission period of the shared method (no DB — the engine
    reads plain attributes only)."""
    return PaymentMethodCommission(
        payment_method_id=POSTING_KW["payment_method_id"],
        effective_from=effective_from,
        commission_kind=kind,
        commission_basis_points=basis_points,
        commission_fixed_kopecks=fixed_kopecks,
    )


def _one_period(
    *, kind: str = "percent", basis_points: int = 0, fixed_kopecks: int | None = None
) -> list[PaymentMethodCommission]:
    """The #850 single-rule shape: ONE period from Jan 1 — the renamed
    cashbox's frozen commission became the method's first period."""
    return [_period(JAN1, kind=kind, basis_points=basis_points, fixed_kopecks=fixed_kopecks)]


def _post(
    amount_rub: int,
    *,
    posting_revision: int = 1,
    periods_asc: list[PaymentMethodCommission],
    payment_at: datetime | None = None,
) -> PostingPlan | PostingRefusal:
    """One payment posting through the engine with the shared context."""
    context = dict(POSTING_KW)
    if payment_at is not None:
        context["payment_at"] = payment_at
    return build_payment_posting(
        amount_rub=amount_rub,
        posting_revision=posting_revision,
        periods_asc=periods_asc,
        **context,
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


class TestRateSnapshotFormat:
    """format_commission_rate — the ledger's textual snapshot, the
    migration's byte-identical format (decimal comma, two digits)."""

    def test_percent_variants(self) -> None:
        assert format_commission_rate(commission_kind="percent", commission_basis_points=250) == "2,50 %"
        assert format_commission_rate(commission_kind="percent", commission_basis_points=200) == "2,00 %"
        assert format_commission_rate(commission_kind="percent", commission_basis_points=150) == "1,50 %"
        assert format_commission_rate(commission_kind="percent", commission_basis_points=50) == "0,50 %"
        assert format_commission_rate(commission_kind="percent", commission_basis_points=10000) == "100,00 %"

    def test_fixed_variants(self) -> None:
        assert format_commission_rate(commission_kind="fixed", commission_fixed_kopecks=3000) == "30,00 ₽"
        assert format_commission_rate(commission_kind="fixed", commission_fixed_kopecks=0) == "0,00 ₽"
        assert format_commission_rate(commission_kind="fixed", commission_fixed_kopecks=150) == "1,50 ₽"


class TestRateSelection:
    """THE rate = the period effective on the payment's business date
    (spec «Комиссия с даты», Tests numbers 01.01 2,00 % / 15.01 1,50 %)."""

    def test_payment_on_the_14th_pays_the_old_rate(self) -> None:
        # 10 000 ₽ on Jan 14 → the 01.01 period (2.00 %) → 200 ₽.
        plan = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2027, 1, 14), time(12, 0)))
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [1000000, -20000]
        assert plan.commission_kopecks == 20000
        assert plan.rows[1]["commission_rate"] == "2,00 %"

    def test_payment_on_the_period_start_pays_the_new_rate(self) -> None:
        # 10 000 ₽ on Jan 15 → the 15.01 period (1.50 %) → 150 ₽.
        plan = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2027, 1, 15), time(12, 0)))
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [1000000, -15000]
        assert plan.commission_kopecks == 15000
        assert plan.rows[1]["commission_rate"] == "1,50 %"

    def test_payment_older_than_every_period_is_free(self) -> None:
        # A payment predating the earliest period selects NO period —
        # commission 0, the receipt row alone, no rate snapshot anywhere
        # (#850 zero-rate case mirrored: no zero-amount row).
        plan = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2026, 12, 20), time(12, 0)))
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [1000000]
        assert plan.commission_kopecks == 0
        assert plan.rows[0]["slot"] == "receipt"
        assert plan.rows[0]["commission_rate"] is None

    def test_backdated_revision_recalculates_at_the_payment_date_rate(self) -> None:
        # A revision of the Jan 14 payment AFTER the Jan 15 period
        # exists still recalculates at 2.00 % — the rate follows the
        # PAYMENT's date, not the calendar (spec: «исправление платежа
        # 14.01 после смены периода пересчитывает по 2,00 %»).
        revision_1 = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2027, 1, 14), time(12, 0)))
        assert isinstance(revision_1, PostingPlan)
        revision_2 = _post(
            10000,
            posting_revision=next_posting_revision(revision_1.posting_revision),
            periods_asc=TWO_PERIODS_ASC,
            payment_at=_business_moment(date(2027, 1, 14), time(12, 0)),
        )
        assert isinstance(revision_2, PostingPlan)
        assert revision_2.posting_revision == 2
        assert _row_amounts(revision_2) == [1000000, -20000]
        assert revision_2.commission_kopecks == 20000  # 2.00 %, NOT the 1.50 % period
        assert revision_2.rows[1]["commission_rate"] == "2,00 %"

    def test_day_boundary_straddles_the_rate_change(self) -> None:
        # 23:30 business time on Jan 14 vs 00:30 on Jan 15 — the pair
        # lands on the old and the new rate across the midnight change.
        late = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2027, 1, 14), time(23, 30)))
        early = _post(10000, periods_asc=TWO_PERIODS_ASC, payment_at=_business_moment(date(2027, 1, 15), time(0, 30)))
        assert isinstance(late, PostingPlan) and isinstance(early, PostingPlan)
        assert late.commission_kopecks == 20000  # Jan 14 → 2.00 %
        assert late.rows[1]["commission_rate"] == "2,00 %"
        assert early.commission_kopecks == 15000  # Jan 15 → 1.50 %
        assert early.rows[1]["commission_rate"] == "1,50 %"


class TestPaymentPostingRows:
    """build_payment_posting — the receipt/commission row contract."""

    def test_1001_rub_at_2_50_percent_rows(self) -> None:
        plan = _post(1001, periods_asc=_one_period(basis_points=250))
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
        plan = _post(1001, periods_asc=_one_period(basis_points=250))
        assert isinstance(plan, PostingPlan)
        for row in plan.rows:
            assert row["payment_source_id"] == POSTING_KW["payment_source_id"]
            assert row["posting_revision"] == 1
            assert row["service_id"] == POSTING_KW["service_id"]
            assert row["service_name"] == POSTING_KW["service_name"]
            assert row["account_id"] == POSTING_KW["account_id"]
            assert row["account_name"] == POSTING_KW["account_name"]
            assert row["payment_method_id"] == POSTING_KW["payment_method_id"]
            assert row["payment_method_name"] == POSTING_KW["payment_method_name"]
            assert row["payment_at"] is POSTING_KW["payment_at"]
            assert row["posted_at"] is not None
            assert row["actor_id"] == POSTING_KW["actor_id"]
            assert row["reason"] is None
        # The rate snapshot rides ONLY the commission row (#913).
        assert plan.rows[0]["commission_rate"] is None
        assert plan.rows[1]["commission_rate"] == "2,50 %"

    def test_fixed_30_on_100_rub(self) -> None:
        plan = _post(100, periods_asc=_one_period(kind="fixed", basis_points=0, fixed_kopecks=3000))
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [10000, -3000]
        assert plan.net_receipt_kopecks == 7000
        assert plan.rows[1]["commission_rate"] == "30,00 ₽"

    def test_zero_commission_produces_no_commission_row(self) -> None:
        percent_free = _post(500, periods_asc=_one_period(basis_points=0))
        assert isinstance(percent_free, PostingPlan)
        assert len(percent_free.rows) == 1
        assert percent_free.rows[0]["slot"] == "receipt"
        fixed_zero = _post(500, periods_asc=_one_period(kind="fixed", basis_points=0, fixed_kopecks=0))
        assert isinstance(fixed_zero, PostingPlan)
        assert len(fixed_zero.rows) == 1

    def test_fixed_equal_to_amount_is_allowed(self) -> None:
        # ≤ the payment amount — legal; the whole receipt goes to commission.
        plan = _post(100, periods_asc=_one_period(kind="fixed", basis_points=0, fixed_kopecks=10000))
        assert isinstance(plan, PostingPlan)
        assert _row_amounts(plan) == [10000, -10000]
        assert plan.net_receipt_kopecks == 0

    def test_builders_standalone(self) -> None:
        posted_at = utc_now()
        receipt = build_receipt_row(amount_rub=250, posting_revision=3, posted_at=posted_at, **POSTING_KW)
        assert receipt["amount_kopecks"] == 25000
        assert receipt["posted_at"] is posted_at
        assert receipt["commission_rate"] is None
        commission = build_commission_row(
            commission_kopecks=625,
            posting_revision=3,
            posted_at=posted_at,
            commission_rate="2,50 %",
            **POSTING_KW,
        )
        assert commission["amount_kopecks"] == -625
        assert commission["commission_rate"] == "2,50 %"


class TestFixedCommissionRefusal:
    """The fixed guard re-checks EVERY revision — refusal has NO rows."""

    def test_fixed_above_amount_refused_with_no_rows(self) -> None:
        # Fixed 10100 kopecks vs a 10000 kopeck (100 rub) payment.
        refusal = _post(100, periods_asc=_one_period(kind="fixed", basis_points=0, fixed_kopecks=10100))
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
                periods_asc=_one_period(kind="fixed", basis_points=0, fixed_kopecks=10100),
            )
            assert isinstance(refusal, PostingRefusal)


class TestReversalRows:
    """Reversals are EXACT negations of the rows they undo."""

    def _original_plan(self) -> PostingPlan:
        plan = _post(1001, periods_asc=_one_period(basis_points=250))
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
            assert reversal["account_id"] == original_row["account_id"]
            assert reversal["account_name"] == original_row["account_name"]
            assert reversal["payment_method_id"] == original_row["payment_method_id"]
            assert reversal["payment_method_name"] == original_row["payment_method_name"]
            assert reversal["payment_at"] == original_row["payment_at"]
            # The rate snapshot stays a commission-row-only column —
            # even the commission reversal keeps it NULL.
            assert reversal["commission_rate"] is None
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
        prior = _post(1000, periods_asc=_one_period(basis_points=0))
        assert isinstance(prior, PostingPlan)
        max_existing = max(row["posting_revision"] for row in prior.rows)
        assert next_posting_revision(max_existing) == 2
        # The builders stamp the fresh rows with the NEXT revision.
        corrected = _post(
            1200,
            posting_revision=next_posting_revision(max_existing),
            periods_asc=_one_period(basis_points=250),
        )
        assert isinstance(corrected, PostingPlan)
        assert {row["posting_revision"] for row in corrected.rows} == {2}

    def test_skips_to_the_max_plus_one(self) -> None:
        assert next_posting_revision(4) == 5


class TestPostingUniquenessDb:
    """DB-level: create_all SQLite enforces uq_account_operations_posting."""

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
            account = Account(name="Карта")
            session.add(account)
            await session.flush()
            row = build_receipt_row(
                amount_rub=100,
                payment_source_id=POSTING_KW["payment_source_id"],
                account_id=account.id,
                account_name=account.name,
                payment_method_id=POSTING_KW["payment_method_id"],
                payment_method_name=POSTING_KW["payment_method_name"],
                posting_revision=1,
                service_id=POSTING_KW["service_id"],
                service_name=POSTING_KW["service_name"],
                payment_at=utc_now(),
                actor_id=POSTING_KW["actor_id"],
            )
            session.add(AccountOperation(**row))
            await session.flush()
            # Same (payment_source_id, posting_revision, slot) — the
            # unique index must refuse the second row.
            session.add(AccountOperation(**dict(row)))
            with pytest.raises(IntegrityError):
                await session.flush()
            await session.rollback()
