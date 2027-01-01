"""Repository for the accounts directory (#913 — the renamed #850 cashbox).

Extends :class:`ArchiveRepository` (soft-delete rows: the status filter,
archive/restore via the inherited ``patch``) with the ONE directory-specific
read: the admin list carries the LEDGER aggregates per account —
``balance_kopecks = SUM(account_operations.amount_kopecks)`` and the
operation count (#913 spec «API и безопасность», the #850 rule carried
over verbatim).

The aggregates ride a grouped subquery LEFT JOINed to the entity select —
NOT a direct join: a per-row JOIN to the ledger would multiply account
rows by their operations and corrupt pagination (the count and the LIMIT
would see the exploded set). One grouped subquery keeps one row per
account; accounts without operations surface through the OUTER join
with coalesced zeros (a fresh account is a valid row, balance 0).
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING

from sqlalchemy import Select, asc, desc, func, not_, select

from src.models.account import Account
from src.models.account_operation import AccountOperation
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


class AccountRepository(ArchiveRepository):
    """Archive repository + the ledger-aggregate directory reads (#913)."""

    @staticmethod
    def _stats_subquery() -> Subquery:
        """One row per account: the signed balance and the operation count.

        Grouped over the whole ledger (no status filter — archived
        accounts keep their full history, and the balance of an ACTIVE
        account includes every posted row, reversals included — the
        ledger is the single source of the balance, #913 spec «Данные
        и инварианты»).
        """
        return (
            select(
                AccountOperation.account_id,
                func.coalesce(func.sum(AccountOperation.amount_kopecks), 0).label(
                    "balance_kopecks"
                ),
                func.count(AccountOperation.id).label("operations_count"),
            )
            .group_by(AccountOperation.account_id)
            .subquery()
        )

    @staticmethod
    def _stats_stmt(
        status: ArchiveStatus,
        ids: Sequence[UUID] | None,
    ) -> Select[tuple[Account, int, int]]:
        """The entity select with the aggregates joined and filters applied.

        Same predicate set as ``ArchiveRepository.list`` (status + the
        typed ``?id=`` narrowing) so both read paths see identical rows.
        """
        stats = AccountRepository._stats_subquery()
        stmt = select(
            Account,
            func.coalesce(stats.c.balance_kopecks, 0).label("balance_kopecks"),
            func.coalesce(stats.c.operations_count, 0).label("operations_count"),
        ).outerjoin(stats, stats.c.account_id == Account.id)
        if status == ArchiveStatus.ACTIVE:
            stmt = stmt.where(Account.is_active)
        elif status == ArchiveStatus.ARCHIVED:
            stmt = stmt.where(not_(Account.is_active))
        id_pred = ids_in_predicate(Account.id, ids)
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
    ) -> tuple[list[Row[tuple[Account, int, int]]], int]:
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
            order_by=[asc(Account.name), asc(Account.id)],
            limit=limit,
            offset=offset,
        )

    async def get_with_stats(
        self, session: AsyncSession, id: str
    ) -> Row[tuple[Account, int, int]] | None:
        """One directory row with aggregates, or ``None`` if unknown."""
        stmt = self._stats_stmt(ArchiveStatus.ALL, None).where(Account.id == id)
        row = (await session.execute(stmt)).first()
        return row

    # ─── The operations ledger (#850 Task 3 → #913) ───────────────────

    @staticmethod
    def _operations_stmt(account_id: str) -> Select[tuple[AccountOperation, int, str | None, str | None, str | None]]:
        """Ledger rows of ONE account + running balance + the payment link.

        The balance window runs over the FULL ledger in the chronological
        contract order ``posted_at ASC, id ASC`` — ``balance_after_kopecks``
        accumulates every earlier row, so the ISSUED page (newest first)
        stays correct on ANY boundary: the first row of page 2 accounts
        for all earlier operations (#850 spec «API и безопасность»,
        carried by #913 verbatim).
        Same shape as ``_stats_subquery``: the aggregate rides a joined
        subquery, NOT a direct join — here the reason is scope, not
        row multiplication (an ``?id=`` narrowing on the outer select
        must never shrink the window's chronological scope).
        The payment link joins by ``payment_source_id`` — the ledger
        column is a plain string (no FK) so a hard-deleted payment simply
        NULLs the LEFT JOIN while the row itself survives (#850 spec:
        «UI показывает ссылку на платёж только если он ещё существует»).
        The method/commission snapshots (``payment_method_id``,
        ``payment_method_name``, ``commission_rate``) are PLAIN columns
        on the ledger row — they ride the ORM part, no join (#913).
        """
        balance = (
            select(
                AccountOperation.id.label("operation_id"),
                func.sum(AccountOperation.amount_kopecks)
                .over(order_by=[asc(AccountOperation.posted_at), asc(AccountOperation.id)])
                .label("balance_after_kopecks"),
            )
            .where(AccountOperation.account_id == account_id)
            .subquery()
        )
        return (
            select(
                AccountOperation,
                balance.c.balance_after_kopecks,
                Payment.id,
                Payment.record_id,
                Payment.sale_id,
            )
            .outerjoin(Payment, Payment.id == AccountOperation.payment_source_id)
            .outerjoin(balance, balance.c.operation_id == AccountOperation.id)
            .where(AccountOperation.account_id == account_id)
        )

    async def list_operations(
        self,
        session: AsyncSession,
        account_id: str,
        *,
        ids: Sequence[UUID] | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> tuple[list[Row[tuple[AccountOperation, int, str | None, str | None, str | None]]], int]:
        """One page of the ledger, issued order ``posted_at DESC, id DESC``.

        The issued order is the API contract (#913 spec «API и
        безопасность»); the chronological order lives ONLY inside the
        balance window. ``total`` counts the same predicate set (the
        ``?id=`` narrowing included — the #232 brick semantics); the
        balance window itself ignores ``ids`` — it is computed over the
        whole account ledger in the joined subquery, so a narrowed fetch
        still reports truthful per-row balances.
        """
        predicates: list[ColumnElement[bool]] = [AccountOperation.account_id == account_id]
        id_pred = ids_in_predicate(AccountOperation.id, ids)
        if id_pred is not None:
            predicates.append(id_pred)
        total = (
            await session.execute(
                select(func.count())
                .select_from(AccountOperation)
                .where(*predicates)
            )
        ).scalar_one()
        stmt = self._operations_stmt(account_id).order_by(
            desc(AccountOperation.posted_at), desc(AccountOperation.id)
        )
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        if limit is not None:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        rows = (await session.execute(stmt)).all()
        return list(rows), total

    async def balance(self, session: AsyncSession, account_id: str) -> int:
        """The account's ACTUAL balance — signed SUM over the FULL ledger.

        The single source of the balance (#913 spec «Данные и
        инварианты»): re-read INSIDE the posting transaction, so the
        manual-operation gates (stale-expected, below-zero) decide on
        the same state the INSERT lands in — the conditional re-check
        + the row's unique PK keep the journal safe under concurrency
        (the ``@transactional`` Unit of Work).
        """
        stmt = (
            select(func.coalesce(func.sum(AccountOperation.amount_kopecks), 0))
            .where(AccountOperation.account_id == account_id)
        )
        return (await session.execute(stmt)).scalar_one()

    async def get_operation(
        self,
        session: AsyncSession,
        account_id: str,
        operation_id: str,
    ) -> Row[tuple[AccountOperation, int, str | None, str | None, str | None]] | None:
        """ONE ledger row with its running balance, or ``None`` if absent.

        Same row shape as ``list_operations`` (the
        ``(AccountOperation, balance, payment_id, record_id)`` tuple):
        the running balance is computed by the window subquery over the
        FULL account ledger, and the ``id`` narrowing rides the OUTER
        select — narrowing never shrinks the chronological window (the
        contract mirrored from the history read). Serves both the
        idempotency probe and the response build of the POST route.
        """
        stmt = self._operations_stmt(account_id).where(
            AccountOperation.id == operation_id
        )
        return (await session.execute(stmt)).first()


@lru_cache
def get_account_repository() -> AccountRepository:
    """Return a singleton AccountRepository (archive + ledger aggregates)."""
    return AccountRepository()
