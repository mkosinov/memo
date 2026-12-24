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

from sqlalchemy import Select, asc, func, not_, select

from src.models.cashbox import Cashbox
from src.models.cashbox_operation import CashboxOperation
from src.models.enums import ArchiveStatus
from src.repositories.generic import ArchiveRepository
from src.repositories.search import ids_in_predicate

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


class CashboxRepository(ArchiveRepository):
    """Archive repository + the ledger-aggregate directory reads (#850)."""

    @staticmethod
    def _stats_subquery() -> Select:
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


@lru_cache
def get_cashbox_repository() -> CashboxRepository:
    """Return a singleton CashboxRepository (archive + ledger aggregates)."""
    return CashboxRepository()
