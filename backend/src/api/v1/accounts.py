"""FastAPI router for the accounts directory (#913 — the renamed #850
cashbox).

Surface (#913 spec «API и безопасность», the #850 contract carried over
with ONE delta — PATCH accepts only ``name``):

* ``GET /api/v1/accounts`` — the ADMIN paginated directory: name,
  status, ledger balance, operations count; the
  ``ArchiveStatusParams.status`` filter and the standard
  ``PaginationParams`` brick (``per_page`` > 100 → 422); fixed order
  ``name ASC, id ASC``. Master and client are refused.
* ``GET /api/v1/accounts/{id}/operations`` — admin only: the paginated
  immutable ledger, issued ``posted_at DESC, id DESC``, each row
  carrying the server-computed running balance over the FULL
  chronological set, the originating-payment link (hidden once the
  payment is hard-deleted) and the NEW #913 snapshots
  ``payment_method_id`` / ``payment_method_name`` / ``commission_rate``
  (NULL where not applicable).
* ``POST /api/v1/accounts/{id}/operations`` — admin only: the manual
  ledger posting — a ``withdrawal`` (positive amount → the NEGATIVE
  row) or an ``adjustment`` (reconcile to a non-negative target through
  the nonzero signed difference, after the in-transaction re-check
  ``expected == actual``). The client-supplied UUID ``operation_id``
  is the row's primary key and the idempotency key: same body → the
  original row (200), another payload/author → 409
  ``ACCOUNT_OPERATION_CONFLICT``. Manual rows: ``slot='manual'``, no
  payment link/revision, ``actor_id`` = the current admin; audit
  ``entity=account_operations`` rides the same transaction. The
  ledger is immutable (DB triggers) — no PATCH/DELETE exists here.
* ``POST`` / ``PATCH /{id}`` / ``POST /{id}/archive`` / ``POST
  /{id}/restore`` — admin only; PATCH accepts ONLY the ``name``
  (#913: the commission rule moved to the payment method, the #850
  rate-lock path is gone with it); status and balance
  change only through their own routes/operations.
* NO ``/active`` — the payment-form choice list moved to the
  payment-methods vertical (#913); an account carries no selector of
  its own.

Guards — the named-mirror idiom of the payments/specialties routers:
admin-only routes carry ``accounts:read``/``accounts:write`` (the
master role holds neither token → 403) + ``verify_fetch_metadata`` on
mutations.

Archive/restore follow the shared dictionary pair (the services
router): 200 with the re-fetched body, idempotent (re-archive of an
archived / re-restore of an active row → 200 unchanged), unknown id →
404 ``ACCOUNT_NOT_FOUND`` (the #850 code renamed by #913).

The 409 name conflict raises ``AccountNameTakenError`` in the service —
no router mapping is needed: the global ``AccountDomainError`` handler
(``src/main.py``) converts each subclass to its contract 409 +
``ErrorDetail`` envelope.
"""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from src.auth.permissions import require_permission, verify_fetch_metadata
from src.db import SessionDep
from src.errors import ErrorCode, ErrorDetail
from src.schemas.account import (
    AccountCreate,
    AccountListParams,
    AccountOperationCreate,
    AccountOperationView,
    AccountPatch,
    AccountView,
)
from src.schemas.common import PaginatedResponse
from src.schemas.pagination import PaginationParams
from src.services.account import AccountService, get_account_service

router = APIRouter(tags=["accounts"])


@lru_cache
def _get_account_service() -> AccountService:
    """Dependency factory returning a singleton AccountService."""
    return get_account_service()


_ServiceDep = Annotated[AccountService, Depends(_get_account_service)]

# GH #247 idiom: mutating routes carry the entity write token + the CSRF
# fetch-metadata secondary line; the admin list carries the read token.
_WRITE_GUARD = [
    Depends(require_permission("accounts:write")),
    Depends(verify_fetch_metadata),
]
_READ_GUARD = [Depends(require_permission("accounts:read"))]


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail=ErrorDetail(
            code=ErrorCode.ACCOUNT_NOT_FOUND,
            message="Счёт не найден",  # domain string, the errors.py idiom
        ).model_dump(),
    )


async def _refetch_or_404(service: AccountService, session: SessionDep, account_id: str) -> AccountView:
    """Re-fetch WITH ledger aggregates after a successful write.

    The generic write paths validate the bare ORM row (aggregate fields
    would fall back to the view defaults) — the response body must carry
    the real balance/operations count (the services router's
    ``_refetch_or_404`` idiom over the stats read).
    """
    account = await service.get_with_stats(db_session=session, id=account_id)
    if account is None:
        raise _not_found()
    return account


@router.get(
    "",
    response_model=PaginatedResponse[AccountView],
    dependencies=_READ_GUARD,
)
async def list_accounts(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — no scalar query siblings.
    # The brick carries page/per_page (per_page > 100 → 422 via the
    # shared MAX_LIST_IDS ceiling), the ?id= set filter (#232) and the
    # archive-status filter (ACTIVE default).
    params: Annotated[AccountListParams, Query()],
) -> PaginatedResponse[AccountView]:
    """Paginated directory — ``name ASC, id ASC`` (fixed order), each row
    carrying its ledger balance and operations count."""
    return await service.list_with_stats(
        db_session=session,
        page=params.page,
        per_page=params.per_page,
        status=params.status,
        ids=params.id,
    )


@router.get(
    "/{account_id}/operations",
    response_model=PaginatedResponse[AccountOperationView],
    dependencies=_READ_GUARD,
)
async def list_account_operations(
    account_id: str,
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — the PaginationParams brick
    # as-is (page/per_page, per_page > 100 → 422; the ?id= narrowing,
    # #232). No sort_by / status fields: the ledger's order is fixed by
    # contract and the history outlives the directory status.
    params: Annotated[PaginationParams, Query()],
) -> PaginatedResponse[AccountOperationView]:
    """Paginated ledger history of one account — admin only (403 master).

    Issued ``posted_at DESC, id DESC`` (newest first, the UI keeps the
    API order); every row carries the server-computed running balance
    over the FULL chronological set (``posted_at ASC, id ASC``), so a
    page boundary never loses an earlier operation. Archived accounts
    keep their history readable; unknown id → 404
    ``ACCOUNT_NOT_FOUND``.
    """
    operations = await service.list_operations(
        db_session=session,
        account_id=account_id,
        page=params.page,
        per_page=params.per_page,
        ids=params.id,
    )
    if operations is None:
        raise _not_found()
    return operations


@router.post(
    "/{account_id}/operations",
    response_model=AccountOperationView,
    status_code=201,
    dependencies=_WRITE_GUARD,
)
async def create_account_operation(
    account_id: str,
    data: AccountOperationCreate,
    service: _ServiceDep,
    session: SessionDep,
    response: Response,
) -> AccountOperationView:
    """Post a manual ledger operation — withdrawal or adjustment (admin only).

    The request is the discriminated union on ``kind`` (422 on a
    missing/unknown kind or a shape-crossing field; blank reason,
    non-positive amount, negative target, non-UUID/fractional values —
    all schema-level 422). The service gates the rest inside the
    ``@transactional`` Unit of Work: unknown account → 404, replay
    with another payload/author → 409 ``ACCOUNT_OPERATION_CONFLICT``,
    stale ``expected_balance_kopecks`` → 409 ``ACCOUNT_STALE``, a
    manual posting below zero → 422 ``ACCOUNT_BALANCE_NEGATIVE``, a
    zero-difference adjustment → 422 ``ACCOUNT_NO_CHANGE``.

    Status: 201 when this call posted the row, 200 for an idempotent
    replay (same ``operation_id`` + same body + same author — the
    original row returns, no second posting). An archived account
    still accepts both kinds (closing out the balance). The journal
    has NO PATCH/DELETE: the ledger is immutable — attempts on this
    path fall out of the router as 405.
    """
    operation, created = await service.create_operation(
        db_session=session, account_id=account_id, data=data
    )
    if not created:
        response.status_code = 200
    return operation


@router.post("", response_model=AccountView, status_code=201, dependencies=_WRITE_GUARD)
async def create_account(
    data: AccountCreate,
    service: _ServiceDep,
    session: SessionDep,
) -> AccountView:
    """Create an account (name-normalized; the ONLY payload field)."""
    # A fresh account has no ledger yet: the generic create's
    # model_validate carries the correct zero aggregates.
    return await service.create(db_session=session, data=data)


@router.patch("/{account_id}", response_model=AccountView, dependencies=_WRITE_GUARD)
async def patch_account(
    account_id: str,
    data: AccountPatch,
    service: _ServiceDep,
    session: SessionDep,
) -> AccountView:
    """Patch the name — the ONLY writable field (#913).

    Any other field → 422 at the schema (``extra="forbid"``); unknown
    id → 404 ``ACCOUNT_NOT_FOUND``. The response re-fetches with the
    ledger aggregates (the row may already carry history).
    """
    patched = await service.patch(db_session=session, id=account_id, data=data)
    if patched is None:
        raise _not_found()
    return await _refetch_or_404(service, session, account_id)


@router.post(
    "/{account_id}/archive", response_model=AccountView, dependencies=_WRITE_GUARD
)
async def archive_account(
    account_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> AccountView:
    """Archive an account — hides it from new payment methods, keeps
    history.

    Idempotent: re-archiving an archived account → 200 with the current
    row, no history change (the shared ArchiveService no-op guard);
    unknown id → 404.
    """
    ok = await service.archive(db_session=session, id=account_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, account_id)


@router.post(
    "/{account_id}/restore", response_model=AccountView, dependencies=_WRITE_GUARD
)
async def restore_account(
    account_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> AccountView:
    """Restore an archived account (active again for new payment methods).

    Idempotent: re-restoring an active account → 200 with the current
    row; unknown id → 404. A restore into a name now held by an ACTIVE
    account → 409 ``ACCOUNT_NAME_CONFLICT`` (state unchanged).
    """
    ok = await service.restore(db_session=session, id=account_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, account_id)
