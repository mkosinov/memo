"""Repository for the cashboxes directory (GH #850 Task 2).

Extends :class:`ArchiveRepository` (soft-delete rows: the status filter,
archive/restore via the inherited ``patch``) with the ONE directory-specific
read: the admin list carries the LEDGER aggregates per cashbox —
``balance_kopecks = SUM(cashbox_operations.amount_kopecks)`` and the
operation count (#850 spec «API и безопасность»).

The aggregates ride a grouped subquery LEFT JOINed to the entity select —
NOT a direct join: a per-row JOIN to the ledger would multiply cashbox
rows by their operations and corrupt pagination (the count and the LIMIT
would see the exploded set). One grouped subquery keeps one row per
cashbox; cashboxes without operations surface through the OUTER join
with coalesced zeros (a fresh cashbox is a valid row, balance 0).
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING

from sqlalchemy import Select, asc, desc, func, not_, select

from src.models.cashbox import Cashbox
from src.models.cashbox_operation import CashboxOperation
from src.models.enums import ArchiveStatus
from src.models.payment import Payment
from src.repositories.generic import ArchiveRepository
from src.repositories.search import ids_in_predicate

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from sqlalchemy import ColumnElement, Subquery
    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


class CashboxRepository(ArchiveRepository):
    """Archive repository + the ledger-aggregate directory reads (#850)."""

    @staticmethod
    def _stats_subquery() -> Subquery:
        """One row per cashbox: the signed balance and the operation count.

        Grouped over the whole ledger (no status filter — archived
        cashboxes keep their full history, and the balance of an ACTIVE
        cashbox includes every posted row, reversals included — the
        ledger is the single source of the balance, #850 spec «Данные
        и инварианты»).
        """
        return (
            select(
                CashboxOperation.cashbox_id,
                func.coalesce(func.sum(CashboxOperation.amount_kopecks), 0).label(
                    "balance_kopecks"
                ),
                func.count(CashboxOperation.id).label("operations_count"),
            )
            .group_by(CashboxOperation.cashbox_id)
            .subquery()
        )

    @staticmethod
    def _stats_stmt(
        status: ArchiveStatus,
        ids: Sequence[UUID] | None,
    ) -> Select[tuple[Cashbox, int, int]]:
        """The entity select with the aggregates joined and filters applied.

        Same predicate set as ``ArchiveRepository.list`` (status + the
        typed ``?id=`` narrowing) so both read paths see identical rows.
        """
        stats = CashboxRepository._stats_subquery()
        stmt = select(
            Cashbox,
            func.coalesce(stats.c.balance_kopecks, 0).label("balance_kopecks"),
            func.coalesce(stats.c.operations_count, 0).label("operations_count"),
        ).outerjoin(stats, stats.c.cashbox_id == Cashbox.id)
        if status == ArchiveStatus.ACTIVE:
            stmt = stmt.where(Cashbox.is_active)
        elif status == ArchiveStatus.ARCHIVED:
            stmt = stmt.where(not_(Cashbox.is_active))
        id_pred = ids_in_predicate(Cashbox.id, ids)
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        return stmt

    async def list_with_stats(
        self,
        session: AsyncSession,
        *,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        ids: Sequence[UUID] | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> tuple[list[Row[tuple[Cashbox, int, int]]], int]:
        """Paginated directory page with ledger aggregates, ``name ASC, id ASC``.

        Delegates count + slice to ``list_custom`` (the caller-built
        statement must carry no order/limit — the core owns them; the
        count runs on the unordered statement, so the joined aggregate
        subquery never skews pagination).
        """
        stmt = self._stats_stmt(status, ids)
        return await self.list_custom(
            session,
            stmt,
            order_by=[asc(Cashbox.name), asc(Cashbox.id)],
            limit=limit,
            offset=offset,
        )

    async def get_with_stats(
        self, session: AsyncSession, id: str
    ) -> Row[tuple[Cashbox, int, int]] | None:
        """One directory row with aggregates, or ``None`` if unknown."""
        stmt = self._stats_stmt(ArchiveStatus.ALL, None).where(Cashbox.id == id)
        row = (await session.execute(stmt)).first()
        return row

    # ─── The operations ledger (#850 Task 3) ──────────────────────────

    @staticmethod
    def _operations_stmt(cashbox_id: str) -> Select[tuple[CashboxOperation, int, str | None, str | None, str | None]]:
        """Ledger rows of ONE cashbox + running balance + the payment link.

        The balance window runs over the FULL ledger in the chronological
        contract order ``posted_at ASC, id ASC`` — ``balance_after_kopecks``
        accumulates every earlier row, so the ISSUED page (newest first)
        stays correct on ANY boundary: the first row of page 2 accounts
        for all earlier operations (#850 spec «API и безопасность»).
        Same shape as ``_stats_subquery``: the aggregate rides a joined
        subquery, NOT a direct join — here the reason is scope, not
        row multiplication (an ``?id=`` narrowing on the outer select
        must never shrink the window's chronological scope).
        The payment link joins by ``payment_source_id`` — the ledger
        column is a plain string (no FK) so a hard-deleted payment simply
        NULLs the LEFT JOIN while the row itself survives (#850 spec:
        «UI показывает ссылку на платёж только если он ещё существует»).
        """
        balance = (
            select(
                CashboxOperation.id.label("operation_id"),
                func.sum(CashboxOperation.amount_kopecks)
                .over(order_by=[asc(CashboxOperation.posted_at), asc(CashboxOperation.id)])
                .label("balance_after_kopecks"),
            )
            .where(CashboxOperation.cashbox_id == cashbox_id)
            .subquery()
        )
        return (
            select(
                CashboxOperation,
                balance.c.balance_after_kopecks,
                Payment.id,
                Payment.record_id,
                Payment.sale_id,
            )
            .outerjoin(Payment, Payment.id == CashboxOperation.payment_source_id)
            .outerjoin(balance, balance.c.operation_id == CashboxOperation.id)
            .where(CashboxOperation.cashbox_id == cashbox_id)
        )

    async def list_operations(
        self,
        session: AsyncSession,
        cashbox_id: str,
        *,
        ids: Sequence[UUID] | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> tuple[list[Row[tuple[CashboxOperation, int, str | None, str | None, str | None]]], int]:
        """One page of the ledger, issued order ``posted_at DESC, id DESC``.

        The issued order is the API contract (#850 spec «API и
        безопасность»); the chronological order lives ONLY inside the
        balance window. ``total`` counts the same predicate set (the
        ``?id=`` narrowing included — the #232 brick semantics); the
        balance window itself ignores ``ids`` — it is computed over the
        whole cashbox ledger in the joined subquery, so a narrowed fetch
        still reports truthful per-row balances.
        """
        predicates: list[ColumnElement[bool]] = [CashboxOperation.cashbox_id == cashbox_id]
        id_pred = ids_in_predicate(CashboxOperation.id, ids)
        if id_pred is not None:
            predicates.append(id_pred)
        total = (
            await session.execute(
                select(func.count())
                .select_from(CashboxOperation)
                .where(*predicates)
            )
        ).scalar_one()
        stmt = self._operations_stmt(cashbox_id).order_by(
            desc(CashboxOperation.posted_at), desc(CashboxOperation.id)
        )
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        if limit is not None:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        rows = (await session.execute(stmt)).all()
        return list(rows), total

    async def balance(self, session: AsyncSession, cashbox_id: str) -> int:
        """The cashbox's ACTUAL balance — signed SUM over the FULL ledger.

        The single source of the balance (#850 spec «Данные и
        инварианты»): re-read INSIDE the posting transaction, so the
        manual-operation gates (stale-expected, below-zero) decide on
        the same state the INSERT lands in — the conditional re-check
        + the row's unique PK keep the journal safe under concurrency
        (the ``@transactional`` Unit of Work).
        """
        stmt = (
            select(func.coalesce(func.sum(CashboxOperation.amount_kopecks), 0))
            .where(CashboxOperation.cashbox_id == cashbox_id)
        )
        return (await session.execute(stmt)).scalar_one()

    async def get_operation(
        self,
        session: AsyncSession,
        cashbox_id: str,
        operation_id: str,
    ) -> Row[tuple[CashboxOperation, int, str | None, str | None, str | None]] | None:
        """ONE ledger row with its running balance, or ``None`` if absent.

        Same row shape as ``list_operations`` (the
        ``(CashboxOperation, balance, payment_id, record_id)`` tuple):
        the running balance is computed by the window subquery over the
        FULL cashbox ledger, and the ``id`` narrowing rides the OUTER
        select — narrowing never shrinks the chronological window (the
        contract mirrored from the history read). Serves both the
        idempotency probe and the response build of the POST route.
        """
        stmt = self._operations_stmt(cashbox_id).where(
            CashboxOperation.id == operation_id
        )
        return (await session.execute(stmt)).first()


@lru_cache
def get_cashbox_repository() -> CashboxRepository:
    """Return a singleton CashboxRepository (archive + ledger aggregates)."""
    return CashboxRepository()
