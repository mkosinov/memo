"""FastAPI router for the cashboxes directory (GH #850 Task 2).

Surface (#850 spec «API и безопасность»):

* ``GET /api/v1/cashboxes`` — the ADMIN paginated directory: name,
  commission rule, status, ledger balance, operations count; the
  ``ArchiveStatusParams.status`` filter and the standard
  ``PaginationParams`` brick (``per_page`` > 100 → 422); fixed order
  ``name ASC, id ASC``. Master and client are refused.
* ``GET /api/v1/cashboxes/active`` — admin AND master: the payment-form
  choice list, id/name of ACTIVE cashboxes only. A separate route (not
  a param of the admin list) is the boundary itself: the master's
  payload carries no balances and no commission rules.
* ``GET /api/v1/cashboxes/{id}/operations`` — admin only (#850 Task
  3): the paginated immutable ledger, issued ``posted_at DESC, id
  DESC``, each row carrying the server-computed running balance over
  the FULL chronological set and the originating-payment link (hidden
  once the payment is hard-deleted).
* ``POST`` / ``PATCH /{id}`` / ``POST /{id}/archive`` / ``POST
  /{id}/restore`` — admin only; PATCH accepts only the name and the
  commission rule (kind + the matching single rate field); status and
  balance change only through their own routes/operations.

Guards — the named-mirror idiom of the payments/specialties routers:
admin-only routes carry ``cashboxes:read``/``cashboxes:write`` (the
master role holds neither token → 403) + ``verify_fetch_metadata`` on
mutations; ``/active`` gates on ``payments:read`` — the token the
payment-form audience actually holds (master passes, and the
permission is the honest contract: the route feeds payment creation).

Archive/restore follow the shared dictionary pair (the services
router): 200 with the re-fetched body, idempotent (re-archive of an
archived / re-restore of an active row → 200 unchanged), unknown id →
404 ``CASHBOX_NOT_FOUND``.

The 409 rules (name conflict, rate lock) raise
``CashboxNameTakenError`` / ``CashboxRateLockedError`` in the service —
no router mapping is needed: the global ``CashboxDomainError`` handler
(``src/main.py``) converts each subclass to its contract 409 +
``ErrorDetail`` envelope.
"""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query

from src.auth.permissions import require_permission, verify_fetch_metadata
from src.db import SessionDep
from src.errors import ErrorCode, ErrorDetail
from src.schemas.cashbox import (
    CashboxActiveItem,
    CashboxCreate,
    CashboxListParams,
    CashboxOperationView,
    CashboxPatch,
    CashboxView,
)
from src.schemas.common import PaginatedResponse
from src.schemas.pagination import PaginationParams
from src.services.cashbox import CashboxService, get_cashbox_service

router = APIRouter(tags=["cashboxes"])


@lru_cache
def _get_cashbox_service() -> CashboxService:
    """Dependency factory returning a singleton CashboxService."""
    return get_cashbox_service()


_ServiceDep = Annotated[CashboxService, Depends(_get_cashbox_service)]

# GH #247 idiom: mutating routes carry the entity write token + the CSRF
# fetch-metadata secondary line; the admin list carries the read token.
_WRITE_GUARD = [
    Depends(require_permission("cashboxes:write")),
    Depends(verify_fetch_metadata),
]
_READ_GUARD = [Depends(require_permission("cashboxes:read"))]

# /active is NOT admin-only: masters pick a cashbox on the payment form,
# so the guard is the token they already hold for payments (admin passes
# via "*"). The payload boundary (id/name, no balance/commission) is the
# separate route itself — the admin list keeps its cashboxes:read gate.
_ACTIVE_GUARD = [Depends(require_permission("payments:read"))]


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail=ErrorDetail(
            code=ErrorCode.CASHBOX_NOT_FOUND,
            message="Касса не найдена",  # noqa: RUF001 — domain string, the errors.py idiom
        ).model_dump(),
    )


async def _refetch_or_404(service: CashboxService, session: SessionDep, cashbox_id: str) -> CashboxView:
    """Re-fetch WITH ledger aggregates after a successful write.

    The generic write paths validate the bare ORM row (aggregate fields
    would fall back to the view defaults) — the response body must carry
    the real balance/operations count (the services router's
    ``_refetch_or_404`` idiom over the stats read).
    """
    cashbox = await service.get_with_stats(db_session=session, id=cashbox_id)
    if cashbox is None:
        raise _not_found()
    return cashbox


@router.get(
    "",
    response_model=PaginatedResponse[CashboxView],
    dependencies=_READ_GUARD,
)
async def list_cashboxes(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — no scalar query siblings.
    # The brick carries page/per_page (per_page > 100 → 422 via the
    # shared MAX_LIST_IDS ceiling), the ?id= set filter (#232) and the
    # archive-status filter (ACTIVE default).
    params: Annotated[CashboxListParams, Query()],
) -> PaginatedResponse[CashboxView]:
    """Paginated directory — ``name ASC, id ASC`` (fixed order), each row
    carrying its ledger balance and operations count."""
    return await service.list_with_stats(
        db_session=session,
        page=params.page,
        per_page=params.per_page,
        status=params.status,
        ids=params.id,
    )


@router.get("/active", response_model=list[CashboxActiveItem], dependencies=_ACTIVE_GUARD)
async def list_active_cashboxes(
    service: _ServiceDep,
    session: SessionDep,
) -> list[CashboxActiveItem]:
    """Active cashboxes as id/name — the payment-form choice list.

    Admin AND master (see ``_ACTIVE_GUARD``); same ``name ASC, id ASC``
    order as the admin list. An empty list is a valid body (#850 US-7).
    """
    return await service.list_active(db_session=session)


@router.get(
    "/{cashbox_id}/operations",
    response_model=PaginatedResponse[CashboxOperationView],
    dependencies=_READ_GUARD,
)
async def list_cashbox_operations(
    cashbox_id: str,
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — the PaginationParams brick
    # as-is (page/per_page, per_page > 100 → 422; the ?id= narrowing,
    # #232). No sort_by / status fields: the ledger's order is fixed by
    # contract and the history outlives the directory status.
    params: Annotated[PaginationParams, Query()],
) -> PaginatedResponse[CashboxOperationView]:
    """Paginated ledger history of one cashbox — admin only (403 master).

    Issued ``posted_at DESC, id DESC`` (newest first, the UI keeps the
    API order); every row carries the server-computed running balance
    over the FULL chronological set (``posted_at ASC, id ASC``), so a
    page boundary never loses an earlier operation. Archived cashboxes
    keep their history readable; unknown id → 404
    ``CASHBOX_NOT_FOUND``.
    """
    operations = await service.list_operations(
        db_session=session,
        cashbox_id=cashbox_id,
        page=params.page,
        per_page=params.per_page,
        ids=params.id,
    )
    if operations is None:
        raise _not_found()
    return operations


@router.post("", response_model=CashboxView, status_code=201, dependencies=_WRITE_GUARD)
async def create_cashbox(
    data: CashboxCreate,
    service: _ServiceDep,
    session: SessionDep,
) -> CashboxView:
    """Create a cashbox (kind/field pairing validated at the schema — 422)."""
    # A fresh cashbox has no ledger yet: the generic create's
    # model_validate carries the correct zero aggregates.
    return await service.create(db_session=session, data=data)


@router.patch("/{cashbox_id}", response_model=CashboxView, dependencies=_WRITE_GUARD)
async def patch_cashbox(
    cashbox_id: str,
    data: CashboxPatch,
    service: _ServiceDep,
    session: SessionDep,
) -> CashboxView:
    """Patch name and/or the commission rule (the matching rate field only).

    Rate-field exclusivity → 422 at the schema; unknown id → 404
    ``CASHBOX_NOT_FOUND``. The response re-fetches with the ledger
    aggregates (the row may already carry history).
    """
    patched = await service.patch(db_session=session, id=cashbox_id, data=data)
    if patched is None:
        raise _not_found()
    return await _refetch_or_404(service, session, cashbox_id)


@router.post(
    "/{cashbox_id}/archive", response_model=CashboxView, dependencies=_WRITE_GUARD
)
async def archive_cashbox(
    cashbox_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> CashboxView:
    """Archive a cashbox — hides it from new-payment choice, keeps history.

    Idempotent: re-archiving an archived cashbox → 200 with the current
    row, no history change (the shared ArchiveService no-op guard);
    unknown id → 404.
    """
    ok = await service.archive(db_session=session, id=cashbox_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, cashbox_id)


@router.post(
    "/{cashbox_id}/restore", response_model=CashboxView, dependencies=_WRITE_GUARD
)
async def restore_cashbox(
    cashbox_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> CashboxView:
    """Restore an archived cashbox (active again for new payments).

    Idempotent: re-restoring an active cashbox → 200 with the current
    row; unknown id → 404. (The restore-time name-conflict 409 arrives
    with the next #850 dispatch.)
    """
    ok = await service.restore(db_session=session, id=cashbox_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, cashbox_id)
