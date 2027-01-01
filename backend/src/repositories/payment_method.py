"""Repository for the payment-methods directory (#913 Task 3).

Extends :class:`ArchiveRepository` (soft-delete rows: the status filter,
archive/restore via the inherited ``patch``) with the directory's own
reads and the ONE link-table write:

* the admin list/detail carry the per-method aggregates the same way the
  accounts directory carries its ledger stats — each aggregate rides a
  JOINed SUBQUERY, never a direct join, so pagination stays exact:

  - ``location_ids`` — ``GROUP_CONCAT`` over ``payment_method_locations``
    grouped by the method (one row per method; ``NULL`` = no links =
    «все локации»);
  - ``commission`` — the current-today period, the greatest
    ``effective_from`` not later than the business-timezone date (the
    payment-rate rule, spec «Данные и инварианты»). The latest-date
    lookup is a grouped subquery; the period itself joins on the
    ``(payment_method_id, effective_from)`` UNIQUE pair — at most one
    row per method. A method with no period in force yet (none at all,
    or all in the future) surfaces through the OUTER joins with
    ``NULL`` → the view's ``commission=None``.

* ``/active`` — the payment-form choice list: ACTIVE methods on ACTIVE
  accounts only (step 3), the availability predicate «no location rows
  = everywhere, else a row for THIS location» built from two ``EXISTS``
  subqueries; fixed order ``name ASC, id ASC``.

* ``replace_locations`` — the FULL-replacement write of the link set
  (#913 spec «API и безопасность»): delete every row of the method,
  insert the new list. A composite-PK conflict (duplicate or unknown
  location id) surfaces as ``IntegrityError`` → the global 422
  ``INTEGRITY_VIOLATION`` envelope; the caller (the service, inside the
  same ``@transactional``) never partially replaces — delete+insert is
  one transaction's body.

* the commission-period reads (step 2): ``list_commissions`` (every
  period of one method, ``effective_from DESC, id DESC`` — the detail
  view and the GET ``/{id}/commissions`` payload), ``get_commission``
  (ONE method-scoped period — patch/delete source, a foreign id is a
  404) and ``list_payment_created_at`` (the raw ``created_at`` instants
  of the method's payments — the input of the service's used-period
  detection; period WRITES go through the generic
  create/patch/delete with the resolved persist shape, so the audit
  staging rides the shared machinery).
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy import Select, and_, asc, func, not_, or_, select

from src.models.account import Account
from src.models.enums import ArchiveStatus
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.payment_method_location import payment_method_locations
from src.repositories.generic import ArchiveRepository
from src.repositories.search import ids_in_predicate
from src.util.business_time import business_now

if TYPE_CHECKING:
    from collections.abc import Sequence
    from datetime import date, datetime
    from uuid import UUID

    from sqlalchemy import Subquery
    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


def business_today() -> date:
    """The business-timezone DATE — the «today» the current commission
    period is computed against (the payment-rate rule's clock, spec
    «Данные и инварианты»); read at call time so a frozen test clock
    (``business_now``) moves it too."""

    return business_now().date()


class PaymentMethodRepository(ArchiveRepository):
    """Archive repository + the directory aggregates + the link write
    (#913 Task 3)."""

    @staticmethod
    def _locations_subquery() -> Subquery:
        """One row per method: the comma-joined location ids (or NULL).

        UUID strings carry no commas, so the separator is unambiguous;
        the service splits + sorts for the view (a stable order — the
        join table itself is a set, insertion order is meaningless).
        """
        return (
            select(
                payment_method_locations.c.payment_method_id,
                func.group_concat(
                    payment_method_locations.c.location_id, ","
                ).label("location_ids"),
            )
            .group_by(payment_method_locations.c.payment_method_id)
            .subquery()
        )

    @staticmethod
    def _latest_period_subquery(today: date) -> Subquery:
        """One row per method: the latest start date not later than
        ``today`` — the period in force on the business date (methods
        with no such period are absent here and surface as NULL through
        the outer join)."""
        return (
            select(
                PaymentMethodCommission.payment_method_id,
                func.max(PaymentMethodCommission.effective_from).label(
                    "effective_from"
                ),
            )
            .where(PaymentMethodCommission.effective_from <= today)
            .group_by(PaymentMethodCommission.payment_method_id)
            .subquery()
        )

    @classmethod
    def _directory_stmt(
        cls,
        status: ArchiveStatus,
        ids: Sequence[UUID] | None,
        today: date,
    ) -> Select[tuple[PaymentMethod, Account, str | None, PaymentMethodCommission | None]]:
        """The entity select with every aggregate joined and filters applied.

        Same predicate set as ``ArchiveRepository.list`` (status + the
        typed ``?id=`` narrowing). Row multiplicity check: the account
        is many-to-one (exactly one per method), both subqueries are
        grouped to one row per method, and the period join rides the
        UNIQUE ``(payment_method_id, effective_from)`` pair — one row
        per method, pagination-safe for ``list_custom``'s count.
        """
        locations = cls._locations_subquery()
        latest = cls._latest_period_subquery(today)
        stmt = (
            select(
                PaymentMethod,
                Account,
                locations.c.location_ids,
                PaymentMethodCommission,
            )
            .outerjoin(Account, Account.id == PaymentMethod.account_id)
            .outerjoin(locations, locations.c.payment_method_id == PaymentMethod.id)
            .outerjoin(latest, latest.c.payment_method_id == PaymentMethod.id)
            .outerjoin(
                PaymentMethodCommission,
                and_(
                    PaymentMethodCommission.payment_method_id == PaymentMethod.id,
                    PaymentMethodCommission.effective_from == latest.c.effective_from,
                ),
            )
        )
        if status == ArchiveStatus.ACTIVE:
            stmt = stmt.where(PaymentMethod.is_active)
        elif status == ArchiveStatus.ARCHIVED:
            stmt = stmt.where(not_(PaymentMethod.is_active))
        id_pred = ids_in_predicate(PaymentMethod.id, ids)
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        return stmt

    async def list_directory(
        self,
        session: AsyncSession,
        *,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        ids: Sequence[UUID] | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> tuple[list[Row[tuple[PaymentMethod, Account, str | None, PaymentMethodCommission | None]]], int]:
        """Paginated directory page, ``name ASC, id ASC``.

        Delegates count + slice to ``list_custom`` (the caller-built
        statement carries no order/limit — the core owns them; the
        count runs on the unordered statement, so the joined aggregate
        subqueries never skew pagination).
        """
        stmt = self._directory_stmt(status, ids, business_today())
        return await self.list_custom(
            session,
            stmt,
            order_by=[asc(PaymentMethod.name), asc(PaymentMethod.id)],
            limit=limit,
            offset=offset,
        )

    async def get_with_detail(
        self, session: AsyncSession, id: str
    ) -> Row[tuple[PaymentMethod, Account, str | None, PaymentMethodCommission | None]] | None:
        """One directory row with aggregates (any status), or ``None``.

        The refetch source of every write route (the response body must
        carry the REAL location set, account and current commission —
        the bare ORM revalidate would blank them to view defaults, the
        accounts ``get_with_stats`` idiom).
        """
        stmt = self._directory_stmt(
            ArchiveStatus.ALL, None, business_today()
        ).where(PaymentMethod.id == id)
        return (await session.execute(stmt)).first()

    async def list_commissions(
        self, session: AsyncSession, payment_method_id: str
    ) -> list[PaymentMethodCommission]:
        """ALL periods of ONE method, newest first (``effective_from
        DESC, id DESC``) — the edit-form «Комиссии» table source and the
        GET ``/{id}/commissions`` payload; also the window source of the
        used-period detection (the service pairs every period with its
        successor's start date)."""
        stmt = (
            select(PaymentMethodCommission)
            .where(PaymentMethodCommission.payment_method_id == payment_method_id)
            .order_by(
                sa.desc(PaymentMethodCommission.effective_from),
                sa.desc(PaymentMethodCommission.id),
            )
        )
        return list((await session.execute(stmt)).scalars().all())

    async def get_commission(
        self, session: AsyncSession, payment_method_id: str, commission_id: str
    ) -> PaymentMethodCommission | None:
        """ONE period of ONE method (``None`` when the id is unknown OR
        belongs to another method — the patch/delete sources stay
        method-scoped, a foreign commission id is just a 404)."""
        stmt = select(PaymentMethodCommission).where(
            PaymentMethodCommission.id == commission_id,
            PaymentMethodCommission.payment_method_id == payment_method_id,
        )
        return (await session.execute(stmt)).scalar_one_or_none()

    async def list_payment_created_at(
        self, session: AsyncSession, payment_method_id: str
    ) -> list[datetime]:
        """``created_at`` (naive UTC instants) of EVERY payment of the
        method — the raw input of the used-period detection (the
        business-date conversion runs in Python: per-row timezone math
        is not portable SQL; the payments of one method are a modest
        set). The legacy NULL-method rows never match the WHERE."""
        stmt = select(Payment.created_at).where(
            Payment.payment_method_id == payment_method_id
        )
        return [row for row in (await session.execute(stmt)).scalars()]

    async def list_active(
        self,
        session: AsyncSession,
        *,
        location_id: UUID | None = None,
    ) -> list[PaymentMethod]:
        """ACTIVE methods for the payment-form choice list (``/active``).

        A method whose ACCOUNT is archived is EXCLUDED too (step-3 rule,
        #913 spec «Данные и инварианты»: an archived account makes its
        methods unavailable for new payments — they must not surface in
        the payment form; the same predicate the Task-4 payment-side
        availability check applies at assignment time). The join is an
        INNER one on purpose: ``account_id`` is a NOT NULL FK, so the
        join drops nothing real and filters the archived side.

        ``location_id`` narrows to the methods available in THAT
        location: an EMPTY link set is «available everywhere» (matches
        every location), a populated set matches only when it contains
        the location (#913 spec «Локации»). Unknown/archived locations
        are NOT special-cased here — the predicate is purely mechanical
        over the links. Fixed order ``name ASC, id ASC``; no pagination
        (the choice list is a bare payload, the old cashbox ``/active``
        shape).
        """
        stmt = (
            select(PaymentMethod)
            .join(Account, Account.id == PaymentMethod.account_id)
            .where(PaymentMethod.is_active, Account.is_active)
        )
        if location_id is not None:
            has_any = select(
                payment_method_locations.c.payment_method_id
            ).where(
                payment_method_locations.c.payment_method_id == PaymentMethod.id
            )
            has_this = has_any.where(
                payment_method_locations.c.location_id == str(location_id)
            )
            stmt = stmt.where(or_(not_(has_any.exists()), has_this.exists()))
        stmt = stmt.order_by(asc(PaymentMethod.name), asc(PaymentMethod.id))
        return list((await session.execute(stmt)).scalars().all())

    async def replace_locations(
        self,
        session: AsyncSession,
        payment_method_id: str,
        location_ids: Sequence[str],
    ) -> None:
        """FULL replacement of the link set (#913 spec «API и
        безопасность»): every existing row of the method dies, the new
        list is inserted. An EMPTY list = all locations (no rows).
        Duplicate ids are the CALLER's concern (the service dedups);
        an unknown location id dies on the composite-PK FK with an
        ``IntegrityError`` (→ the global 422 ``INTEGRITY_VIOLATION``),
        rolling the whole transaction back with it.
        """
        await session.execute(
            sa.delete(payment_method_locations).where(
                payment_method_locations.c.payment_method_id == payment_method_id
            )
        )
        if location_ids:
            await session.execute(
                sa.insert(payment_method_locations).values(
                    [
                        {
                            "payment_method_id": payment_method_id,
                            "location_id": location_id,
                        }
                        for location_id in location_ids
                    ]
                )
            )


@lru_cache
def get_payment_method_repository() -> PaymentMethodRepository:
    """Return a singleton PaymentMethodRepository (archive + directory
    aggregates + the link write)."""
    return PaymentMethodRepository()
