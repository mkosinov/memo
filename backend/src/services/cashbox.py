"""Business logic for the cashboxes directory (GH #850 Task 2).

Skeleton CRUD over :class:`ArchiveService` (the cashbox is a
soft-delete row: archive/restore pair + the archive-status list filter
are inherited — idempotent no-op re-archive/re-restore, explicit
journal marks, spec «API и безопасность» follow the services
dictionary pattern) plus the directory's own reads:

* ``list_with_stats`` — the admin page: paginated rows carrying the
  ledger aggregates (balance = ``SUM(amount_kopecks)``, operations
  count) from the repository's grouped-subquery read;
* ``list_active`` — the payment-form dropdown source: ALL active
  cashboxes as id/name only (the master must not see balances or
  commission rules, #850 spec «API и безопасность»).

The RATE-LOCK and NAME-UNIQUENESS rules (409 ``CASHBOX_RATE_LOCKED`` /
409 ``CASHBOX_NAME_CONFLICT`` + audit) are the NEXT dispatch — this
vertical ships the skeleton: schema-level 422s live in the schemas,
404 mapping lives in the router.

The factory is a zero-arg ``get_cashbox_service()`` — the
``src/events/entities.py`` import-walk picks it up and maps
``Cashbox → "cashboxes"`` (the audit/SSE entity name) automatically.
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING

from sqlalchemy import asc

from src.models.cashbox import Cashbox
from src.models.enums import ArchiveStatus
from src.repositories.cashbox import CashboxRepository, get_cashbox_repository
from src.schemas.cashbox import CashboxActiveItem, CashboxCreate, CashboxPatch, CashboxView
from src.schemas.common import PaginatedResponse
from src.services.generic import ArchiveService

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


class CashboxService(ArchiveService[CashboxCreate, CashboxPatch, CashboxView]):
    """Directory CRUD + ledger-aggregate reads (skeleton, #850 Task 2)."""

    # NOT NULL columns the generic patch must never blank: an explicit
    # ``null`` name/kind means "don't change" (the rate fields are
    # schema-rejected before the payload reaches here).
    NOT_NULL_FIELDS = {"name", "commission_kind"}  # noqa: RUF012

    # Narrowed contracts (annotation-only; the SpecialtyService idiom):
    # the factory below always injects ``Cashbox`` + the cashbox
    # repository — the typed column access in the stats reads needs it.
    _model: type[Cashbox]
    _repository: CashboxRepository

    @staticmethod
    def _row_to_view(row: Row[tuple[Cashbox, int, int]]) -> CashboxView:
        """Map a ``(Cashbox, balance, operations_count)`` row to the view.

        The ORM part validates through ``from_attributes`` (aggregate
        fields keep their schema defaults), then the aggregates overwrite
        the defaults via ``model_copy`` — the values are trusted ints
        straight from SQL, no second validation pass.
        """
        orm, balance, operations_count = row
        view = CashboxView.model_validate(orm)
        return view.model_copy(
            update={"balance_kopecks": balance, "operations_count": operations_count}
        )

    async def list_with_stats(
        self,
        db_session: AsyncSession,
        *,
        page: int = 1,
        per_page: int = 20,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        ids: Sequence[UUID] | None = None,
    ) -> PaginatedResponse[CashboxView]:
        """Paginated admin page with balance + operations count per row.

        Fixed contract order ``name ASC, id ASC`` (no ``sort_by``); the
        status filter and the ``?id=`` narrowing ride the repository's
        stats statement — ``total`` counts the filtered cashbox rows,
        never the exploded join (the grouped subquery is one row per
        cashbox by construction).
        """
        rows, total = await self._repository.list_with_stats(
            db_session,
            status=status,
            ids=ids,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [self._row_to_view(row) for row in rows]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def list_active(self, db_session: AsyncSession) -> list[CashboxActiveItem]:
        """ALL active cashboxes as id/name — the payment-form source.

        Unpaginated on purpose (a dropdown, the ``/all`` semantics);
        no bare-list ceiling: cashboxes are a hand-curated directory of
        a handful of rows, and the route exists to never 500 the
        payment form (#850 spec US-7 keeps even an EMPTY list valid).
        Order follows the directory contract ``name ASC, id ASC``.
        """
        rows, _total = await self._repository.list(
            db_session,
            self._model,
            status=ArchiveStatus.ACTIVE,
            order_by=[asc(Cashbox.name), asc(Cashbox.id)],
        )
        return [CashboxActiveItem.model_validate(orm) for orm in rows]

    async def get_with_stats(self, db_session: AsyncSession, id: str) -> CashboxView | None:
        """One directory row with real aggregates — the refetch source.

        Every write route that returns a cashbox WITH possible history
        (patch / archive / restore) re-fetches through here instead of
        the generic ``get`` — the view's aggregate defaults (0) would
        silently blank a real balance in the response body.
        """
        row = await self._repository.get_with_stats(db_session, id)
        if row is None:
            return None
        return self._row_to_view(row)


@lru_cache
def get_cashbox_service() -> CashboxService:
    return CashboxService(get_cashbox_repository(), Cashbox, CashboxView)
