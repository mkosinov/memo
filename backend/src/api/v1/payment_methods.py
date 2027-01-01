"""FastAPI router for the payment-methods directory (#913 Task 3).

Surface (#913 spec «API и безопасность»):

* ``GET /api/v1/payment-methods`` — the ADMIN paginated directory: name,
  the account link (id + live name), the location set (``location_ids``
  list + the ``all_locations`` flag — empty = «все локации»), the
  CURRENT-TODAY commission period (kind + value fields + effective_from,
  ``None`` when no period is in force), client visibility + description,
  status; the ``ArchiveStatus`` filter and the standard
  ``PaginationParams`` brick (``per_page`` > 100 → 422); fixed order
  ``name ASC, id ASC``. Master and client are refused.
* ``GET /api/v1/payment-methods/{id}`` — admin only: the edit-form
  source — the directory row PLUS every commission period (newest
  first). Unknown id → 404 ``PAYMENT_METHOD_NOT_FOUND``.
* ``GET /api/v1/payment-methods/active`` — admin AND master: the
  payment-form choice list, ``id/name/account_id`` of ACTIVE methods
  only, optional ``?location_id=`` narrowing (empty link set = every
  location). Declared BEFORE ``/{id}`` so the literal path wins; a
  separate route (not a param of the admin list) is the payload
  boundary itself: no commission, no visibility fields.
* ``POST`` / ``PATCH /{id}`` / ``POST /{id}/archive`` / ``POST
  /{id}/restore`` — admin only; the writable set is ``name``,
  ``account_id``, ``location_ids`` (FULL replacement of the links,
  empty = all locations), ``show_to_client``, ``client_description``.
  Name conflict → 409 ``PAYMENT_METHOD_NAME_CONFLICT``, unknown
  account → 404 ``ACCOUNT_NOT_FOUND``, ARCHIVED account → 422
  ``ACCOUNT_UNAVAILABLE`` (step 3 — on create and on re-accounting
  alike); every write response is
  refetched WITH the location set / account / commission (the bare
  revalidate would show stale aggregates). Status moves only through
  archive/restore; ``legacy_code`` is never writable.
* Commission periods (step 2, spec «API и безопасность») — admin only:

  - ``GET /{id}/commissions`` — every period, ``effective_from DESC,
    id DESC`` (the detail view's order);
  - ``POST /{id}/commissions`` — a new period; start date
    today-or-later (422 ``COMMISSION_PERIOD_DATE_PAST``), duplicate
    start date → 409 ``COMMISSION_PERIOD_CONFLICT``;
  - ``PATCH /{id}/commissions/{commission_id}`` — an UNUSED period
    only (409 ``COMMISSION_PERIOD_LOCKED`` when a payment was posted
    under it); validation like POST;
  - ``DELETE /{id}/commissions/{commission_id}`` — 204; the same
    lock, and the LAST remaining period never deletes (the same 409).

  POST of a method carries the MANDATORY first ``commission`` block
  (missing → 422 before any DB round-trip, a failed create leaves no
  method row); a period starting strictly in the future ALSO seeds a
  today/0 % percent period so the method is usable immediately. The
  global ``PaymentMethodDomainError`` handler (``src/main.py``)
  converts the period domain errors to their contract envelopes — no
  per-route mapping.

Guards — the named-mirror idiom of the accounts/payments routers:
admin-only routes carry ``payment_methods:read``/``payment_methods:write``
(the master role holds neither token → 403) + ``verify_fetch_metadata``
on mutations; ``/active`` gates on ``payments:read`` — the token the
payment-form audience already holds (master passes, admin via ``*``),
the old cashbox ``/active`` idiom carried over verbatim.

Archive/restore follow the shared dictionary pair (the accounts
router): 200 with the re-fetched body, idempotent (re-archive of an
archived / re-restore of an active row → 200 unchanged), unknown id →
404. Restoring a method whose ACCOUNT is archived is allowed (the
account is not touched).

The 409 name conflict and the 404 unknown-account raise the domain
errors in the service — no router mapping is needed: the global
``PaymentMethodDomainError`` handler (``src/main.py``) converts each
subclass to its contract status + ``ErrorDetail`` envelope.
"""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from src.auth.permissions import require_permission, verify_fetch_metadata
from src.db import SessionDep
from src.errors import ErrorCode, ErrorDetail
from src.schemas.common import PaginatedResponse
from src.schemas.payment_method import (
    ActiveLocationParams,
    PaymentMethodActiveItem,
    PaymentMethodCommissionCreate,
    PaymentMethodCommissionPatch,
    PaymentMethodCommissionView,
    PaymentMethodCreate,
    PaymentMethodDetailView,
    PaymentMethodListParams,
    PaymentMethodPatch,
    PaymentMethodView,
)
from src.services.payment_method import PaymentMethodService, get_payment_method_service

router = APIRouter(tags=["payment-methods"])


@lru_cache
def _get_payment_method_service() -> PaymentMethodService:
    """Dependency factory returning a singleton PaymentMethodService."""
    return get_payment_method_service()


_ServiceDep = Annotated[PaymentMethodService, Depends(_get_payment_method_service)]

# GH #247 idiom: mutating routes carry the entity write token + the CSRF
# fetch-metadata secondary line; the admin list carries the read token.
_WRITE_GUARD = [
    Depends(require_permission("payment_methods:write")),
    Depends(verify_fetch_metadata),
]
_READ_GUARD = [Depends(require_permission("payment_methods:read"))]

# /active is NOT admin-only: masters pick a method on the payment form,
# so the guard is the token they already hold for payments (admin passes
# via "*"). The payload boundary (id/name/account_id, no commission, no
# visibility) is the separate route itself — the admin list keeps its
# payment_methods:read gate. The old cashbox /active idiom.
_ACTIVE_GUARD = [Depends(require_permission("payments:read"))]


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail=ErrorDetail(
            code=ErrorCode.PAYMENT_METHOD_NOT_FOUND,
            message="Метод оплаты не найден",  # domain string, the errors.py idiom
        ).model_dump(),
    )


async def _refetch_or_404(
    service: PaymentMethodService, session: SessionDep, method_id: str
) -> PaymentMethodView:
    """Re-fetch WITH the location set / account / commission after a
    successful archive/restore (the services router's
    ``_refetch_or_404`` idiom — the bare ORM revalidate would blank the
    aggregates to the view defaults)."""
    method = await service.get_detail(db_session=session, id=method_id)
    if method is None:
        raise _not_found()
    return PaymentMethodView(**method.model_dump())


@router.get(
    "",
    response_model=PaginatedResponse[PaymentMethodView],
    dependencies=_READ_GUARD,
)
async def list_payment_methods(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — no scalar query siblings.
    # The brick carries page/per_page (per_page > 100 → 422 via the
    # shared MAX_LIST_IDS ceiling), the ?id= set filter (#232) and the
    # archive-status filter (ACTIVE default).
    params: Annotated[PaymentMethodListParams, Query()],
) -> PaginatedResponse[PaymentMethodView]:
    """Paginated directory — ``name ASC, id ASC`` (fixed order), each row
    carrying its account, location set and current-today commission."""
    return await service.list_directory(
        db_session=session,
        page=params.page,
        per_page=params.per_page,
        status=params.status,
        ids=params.id,
    )


@router.get(
    "/active",
    response_model=list[PaymentMethodActiveItem],
    dependencies=_ACTIVE_GUARD,
)
async def list_active_payment_methods(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — the optional location
    # narrowing of the payment-form choice list; no pagination (the
    # bare payload is the boundary, the old cashbox /active shape).
    params: Annotated[ActiveLocationParams, Query()],
) -> list[PaymentMethodActiveItem]:
    """ACTIVE methods for the payment form — admin AND master (403
    client); ``id/name/account_id`` only, narrowed to ``?location_id=``
    when given (empty location list = every location)."""
    return await service.list_active(
        db_session=session, location_id=params.location_id
    )


@router.get(
    "/{method_id}",
    response_model=PaymentMethodDetailView,
    dependencies=_READ_GUARD,
)
async def get_payment_method(
    method_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodDetailView:
    """The edit-form source: the directory row + EVERY commission period
    (admin only; 403 master; unknown id → 404)."""
    method = await service.get_detail(db_session=session, id=method_id)
    if method is None:
        raise _not_found()
    return method


@router.post(
    "",
    response_model=PaymentMethodView,
    status_code=201,
    dependencies=_WRITE_GUARD,
)
async def create_payment_method(
    data: PaymentMethodCreate,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodView:
    """Create a method with its location links and the FIRST commission
    period (admin only; the mandatory ``commission`` block is a 422
    when absent — a method is never commission-less).

    The response is refetched INSIDE the service transaction — it
    carries the persisted links, the account link and the in-force
    (today) period: the passed one when it starts today, the seeded
    today/0 % period when the passed one starts strictly in the
    future. 409 on an active-name conflict, 404 on an unknown account,
    422 on a past period start or an unknown location id — all leave
    the state unchanged."""
    return await service.create(db_session=session, data=data)


@router.patch(
    "/{method_id}",
    response_model=PaymentMethodView,
    dependencies=_WRITE_GUARD,
)
async def patch_payment_method(
    method_id: str,
    data: PaymentMethodPatch,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodView:
    """Patch the writable fields (admin only).

    ``location_ids`` present in the payload REPLACES the whole link set
    (empty = all locations); every other field is optional (absent or
    ``null`` = keep). Unknown id → 404 ``PAYMENT_METHOD_NOT_FOUND``;
    the response re-fetches with the real aggregates."""
    patched = await service.patch(db_session=session, id=method_id, data=data)
    if patched is None:
        raise _not_found()
    return patched


@router.post(
    "/{method_id}/archive",
    response_model=PaymentMethodView,
    dependencies=_WRITE_GUARD,
)
async def archive_payment_method(
    method_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodView:
    """Archive a method — hides it from new-payment choice, keeps
    history.

    Idempotent: re-archiving an archived method → 200 with the current
    row, no history change (the shared ArchiveService no-op guard);
    unknown id → 404. A method selected for ONLINE-shop orders
    (``certificate_settings.online_payment_method_id``) refuses with
    409 ``PAYMENT_METHOD_IN_USE`` — the setting is cleared or replaced
    first, the settings row untouched (step-3 rule)."""
    ok = await service.archive(db_session=session, id=method_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, method_id)


@router.post(
    "/{method_id}/restore",
    response_model=PaymentMethodView,
    dependencies=_WRITE_GUARD,
)
async def restore_payment_method(
    method_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodView:
    """Restore an archived method (active again for new payments).

    Idempotent: re-restoring an active method → 200 with the current
    row; unknown id → 404. A restore into a name now held by an ACTIVE
    method → 409 ``PAYMENT_METHOD_NAME_CONFLICT`` (state unchanged). A
    method whose ACCOUNT is archived restores FINE — the account is not
    touched, the method just stays unavailable for payments until the
    account is restored (the payment side's check)."""
    ok = await service.restore(db_session=session, id=method_id)
    if not ok:
        raise _not_found()
    return await _refetch_or_404(service, session, method_id)


# ─── Commission periods (step 2) ──────────────────────────────────────────────


@router.get(
    "/{method_id}/commissions",
    response_model=list[PaymentMethodCommissionView],
    dependencies=_READ_GUARD,
)
async def list_commission_periods(
    method_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> list[PaymentMethodCommissionView]:
    """ALL commission periods of the method (admin only), newest first
    — ``effective_from DESC, id DESC``, the same order the detail view
    embeds. Unknown method → 404."""
    periods = await service.list_commissions(db_session=session, method_id=method_id)
    if periods is None:
        raise _not_found()
    return periods


@router.post(
    "/{method_id}/commissions",
    response_model=PaymentMethodCommissionView,
    status_code=201,
    dependencies=_WRITE_GUARD,
)
async def create_commission_period(
    method_id: str,
    data: PaymentMethodCommissionCreate,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodCommissionView:
    """Add ONE commission period (admin only).

    Start date today-or-later (422 ``COMMISSION_PERIOD_DATE_PAST`` —
    history is written by payments, not by backdating periods);
    duplicate start date → 409 ``COMMISSION_PERIOD_CONFLICT``. Unknown
    method → 404. The current rate keeps working until the new period's
    date."""
    created = await service.create_commission(
        db_session=session, method_id=method_id, data=data
    )
    if created is None:
        raise _not_found()
    return created


@router.patch(
    "/{method_id}/commissions/{commission_id}",
    response_model=PaymentMethodCommissionView,
    dependencies=_WRITE_GUARD,
)
async def patch_commission_period(
    method_id: str,
    commission_id: str,
    data: PaymentMethodCommissionPatch,
    service: _ServiceDep,
    session: SessionDep,
) -> PaymentMethodCommissionView:
    """Edit an UNUSED commission period (admin only).

    A period with at least one payment posted under it is locked → 409
    ``COMMISSION_PERIOD_LOCKED`` (usage, not calendar — a future-dated
    period locks the same way once used). Validation like POST: the
    kind/value pair (422), the moved start date today-or-later (422
    ``COMMISSION_PERIOD_DATE_PAST``) and not a duplicate (409
    ``COMMISSION_PERIOD_CONFLICT``). Unknown method or period → 404."""
    patched = await service.patch_commission(
        db_session=session,
        method_id=method_id,
        commission_id=commission_id,
        data=data,
    )
    if patched is None:
        raise _not_found()
    return patched


@router.delete(
    "/{method_id}/commissions/{commission_id}",
    status_code=204,
    dependencies=_WRITE_GUARD,
)
async def delete_commission_period(
    method_id: str,
    commission_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> Response:
    """Delete an UNUSED commission period (admin only; 204).

    Locked → 409 ``COMMISSION_PERIOD_LOCKED``: a period with a posted
    payment, or the LAST remaining period (a method is never
    commission-less). Unknown method or period → 404."""
    deleted = await service.delete_commission(
        db_session=session, method_id=method_id, commission_id=commission_id
    )
    if deleted is None:
        raise _not_found()
    return Response(status_code=204)
