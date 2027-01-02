"""FastAPI router for visit CRUD + status endpoints."""

from datetime import datetime
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from src.api.v1._delete_family import (
    DryRunParam,
    dependencies_response,
    form_rejection,
)
from src.auth.permissions import (
    AuthedUser,
    require_permission,
    require_session,
    verify_fetch_metadata,
)
from src.auth.scope import ScopeContext, get_scope
from src.db import SessionDep
from src.domain.deletion import collect_dependencies
from src.errors import ErrorCode, ErrorDetail
from src.models.tariff import Tariff
from src.models.visit import Visit
from src.schemas.common import DeleteBody, PaginatedResponse
from src.schemas.visit import (
    VisitCreate,
    VisitListParams,
    VisitPatch,
    VisitPatchRequest,
    VisitResponse,
    VisitStatusUpdate,
    VisitUpdate,
)
from src.services.visit import VisitService, get_visit_service

router = APIRouter(
    tags=["visits"],
    # GH #247 spec §3.7: wholly-private router — read guard at router level.
    dependencies=[Depends(require_permission("visits:read"))],
)


@lru_cache
def _get_visit_service() -> VisitService:
    """Dependency factory returning a singleton VisitService."""
    return get_visit_service()


_ServiceDep = Annotated[VisitService, Depends(_get_visit_service)]

# GH #247 (spec §3.7): every mutating route carries visits:write plus the
# CSRF fetch-metadata secondary line (verify_fetch_metadata).
_WRITE_GUARD = [
    Depends(require_permission("visits:write")),
    Depends(verify_fetch_metadata),
]


def _map_visit(visit: Visit) -> VisitResponse:
    """Map a Visit ORM object to VisitResponse."""

    def _dt_to_str(dt: datetime | None) -> str:
        if dt is None:
            return ""
        return dt.isoformat()

    return VisitResponse(
        id=visit.id,
        record_id=visit.record_id,
        visitor_id=visit.visitor_id,
        tariff_id=visit.tariff_id,
        price=visit.price,
        custom_price=visit.custom_price,
        status=visit.status,
        created_at=_dt_to_str(visit.created_at),
        updated_at=_dt_to_str(visit.updated_at),
    )


async def _visit_scoped_or_404(
    service: VisitService,
    session: AsyncSession,
    visit_id: str,
    scope: ScopeContext,
) -> Visit:
    """GH #263 T2 — shared point-op owner gate for visit mutations.

    ONE scope-aware query (visit → record → activity); a scoped master
    whose visit is foreign gets the same 404 as a missing visit
    (404-fast-path). Admin (``master_key=None``) passes untouched.

    #324 §4.2: returns the probed row (the delete-family contract probes
    existence through this helper — first line of both DELETE branches).
    """
    visit = await service.get_scoped(
        db_session=session, visit_id=visit_id, master_key=scope.master_key
    )
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return visit


# ─── CRUD handlers ─────────────────────────────────────────────────────────


@router.get("", response_model=PaginatedResponse[VisitResponse])
async def list_visits(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — no scalar query siblings
    # (fastapi PR #12481). The brick carries page/per_page + the ``id``
    # set filter (#232 — ``?id=`` starts working here, §4.3 gap 2);
    # the former ``record_id`` filter rides along 1:1 (str, not UUID —
    # the pre-conversion annotation kept).
    params: Annotated[VisitListParams, Query()],
    # GH #263 T2: scope via visit → record → activity («всё через записи»);
    # conjunctive with the record_id param. Admin → no filter.
    scope: ScopeContext = Depends(get_scope),
) -> PaginatedResponse[VisitResponse]:
    """List active visits, optionally filtered by record_id.

    ``id`` (GH #232/#371): repeated ``?id=`` keys narrow the list to the
    given UUID set — conjunctive with the record_id filter and the
    master scope (narrowing never expands visibility: a foreign id
    stays absent), ≤100 distinct after dedup, garbage → 422.
    """
    return await service.list(
        db_session=session, page=params.page, per_page=params.per_page,
        record_id=params.record_id, ids=params.id, master_key=scope.master_key,
    )


@router.get("/{visit_id}", response_model=VisitResponse)
async def get_visit(
    visit_id: str,
    service: _ServiceDep,
    session: SessionDep,
    # GH #263 T2: чужой визит → 404 (single scope-aware query).
    scope: ScopeContext = Depends(get_scope),
) -> VisitResponse:
    """Return a single visit by ID."""
    visit = await service.get_scoped(
        db_session=session, visit_id=visit_id, master_key=scope.master_key
    )
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return _map_visit(visit)


@router.post("", response_model=VisitResponse, status_code=201,
             dependencies=_WRITE_GUARD)
async def create_visit(
    data: VisitCreate,
    service: _ServiceDep,
    session: SessionDep,
    # GH #263 T2: a master may add visits only to his own records — the
    # parent record's activity must be his (чужая → 404, same code as
    # «родитель не найден»).
    scope: ScopeContext = Depends(get_scope),
) -> VisitResponse:
    """Create a new visit, cascade status + seats to parent record."""
    if scope.master_key is not None:
        parent = await service.get_record_scoped(
            db_session=session, record_id=data.record_id, master_key=scope.master_key
        )
        if not parent:
            raise HTTPException(
                status_code=404,
                detail=ErrorDetail(
                    code=ErrorCode.RECORD_NOT_FOUND,
                    message="Parent record not found",
                ).model_dump(),
            )
    visit = await service.create(db_session=session, data=data)
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.RECORD_NOT_FOUND,
                message="Parent record not found",
            ).model_dump(),
        )
    return _map_visit(visit)


@router.put("/{visit_id}", response_model=VisitResponse, dependencies=_WRITE_GUARD)
async def update_visit(
    visit_id: str,
    data: VisitUpdate,
    service: _ServiceDep,
    session: SessionDep,
    scope: ScopeContext = Depends(get_scope),
    actor: AuthedUser = Depends(require_session),
) -> VisitResponse:
    """Full-replace update of a visit, cascade status to parent record."""
    current = await _visit_scoped_or_404(service, session, visit_id, scope)
    if data.tariff_id != current.tariff_id and data.tariff_id:
        tariff = await session.get(Tariff, data.tariff_id)
        if not tariff or not tariff.is_active:
            raise HTTPException(422, detail="Тариф недоступен")
        data = data.model_copy(update={"price": tariff.price})
    elif data.price != current.price and actor.role != "admin":
        raise HTTPException(403, detail="Изменение стоимости доступно администратору")
    # GH #263 T2-quality: PUT re-parents the visit — the NEW record_id must
    # be inside the master's scope (VisitPatch carries no record_id, so
    # PATCH cannot re-parent and needs no gate).
    if scope.master_key is not None and data.record_id:
        parent = await service.get_record_scoped(
            db_session=session, record_id=data.record_id, master_key=scope.master_key
        )
        if not parent:
            raise HTTPException(
                status_code=404,
                detail=ErrorDetail(
                    code=ErrorCode.RECORD_NOT_FOUND,
                    message="Parent record not found",
                ).model_dump(),
            )
    visit = await service.update(db_session=session, visit_id=visit_id, data=data)
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return _map_visit(visit)


@router.patch("/{visit_id}", response_model=VisitResponse, dependencies=_WRITE_GUARD)
async def patch_visit(
    visit_id: str,
    data: VisitPatchRequest,
    service: _ServiceDep,
    session: SessionDep,
    scope: ScopeContext = Depends(get_scope),
    actor: AuthedUser = Depends(require_session),
) -> VisitResponse:
    """Partial update of a visit, cascade status to parent record."""
    current = await _visit_scoped_or_404(service, session, visit_id, scope)
    values = data.model_dump(exclude_unset=True)
    reset = values.pop("reset_price_to_tariff", False)
    tariff_changed = "tariff_id" in values and values["tariff_id"] != current.tariff_id
    override = "price" in values and values["price"] != current.price and (
        not tariff_changed or not values.get("tariff_id")
    )
    if (reset or override or (tariff_changed and values["tariff_id"] is None)) and actor.role != "admin":
        raise HTTPException(403, detail="Изменение стоимости доступно администратору")
    if reset or tariff_changed:
        tariff_id = values.get("tariff_id", current.tariff_id)
        if tariff_id:
            tariff = await session.get(Tariff, tariff_id)
            if not tariff or not tariff.is_active:
                raise HTTPException(422, detail="Тариф недоступен")
            values["price"] = tariff.price
        elif reset:
            raise HTTPException(422, detail="Выберите тариф")
        # Individual client price is independent from payroll base / tariff.
    patch_data = VisitPatch(**values)
    visit = await service.patch(db_session=session, visit_id=visit_id, data=patch_data)
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return _map_visit(visit)


@router.delete("/{visit_id}", status_code=204, dependencies=_WRITE_GUARD)
async def delete_visit(
    visit_id: str,
    service: _ServiceDep,
    session: SessionDep,
    body: Annotated[DeleteBody | None, Body()] = None,
    dry_run: DryRunParam = None,
    scope: ScopeContext = Depends(get_scope),
) -> Response:
    """Unified delete contract — dry-run flag / commit body (#324 §4,
    leaf subject — mirror of the records/tags routes #285/#318).

    * ``?dry_run=true`` — PURE preview: a visit is a LEAF (empty
      FK_MATRIX row) → always 204 WITHOUT deleting; never modifies rows.
    * No body, no flag → 422 ``expected_state_required`` — the bare
      hard delete is abolished; rejected before any DB access (same for
      a resolutions-only body).
    * Body ``{expected}`` (leaf: ``{}``) — the deferred-delete commit:
      scope probe → ``VisitService.delete`` (NOT the generic
      ``resolve_delete`` — the single-visit path keeps its
      parent-record status/seats recompute, spec §4) → 204; last seat →
      409 ``RECORD_LAST_VISIT``; missing or
      foreign id → 404 (the probe runs FIRST in both branches).

    Check order (security pin, §4.1-4.2): form → probe → fork.
    """
    rejection = form_rejection(body, dry_run)
    if rejection is not None:
        return rejection

    # Scope-existence probe — first line of BOTH branches (§4.2): a
    # foreign visit gets the same 404 as a missing one, before any
    # dependency work.
    await _visit_scoped_or_404(service, session, visit_id, scope)

    if dry_run:
        # Leaf: the matrix row is empty — collect_dependencies([]) is
        # always empty → preview 204 without deleting, no SSE marks.
        deps = await collect_dependencies(session, Visit, visit_id)
        if deps:  # defensive — a leaf has no counters wired
            return dependencies_response(deps, detail="has_dependencies")
        return Response(status_code=204)  # preview only.

    # Body branch: the deferred-delete commit. Expected verification is
    # a no-op for a leaf (no id-collectors) — the body contract still
    # demands ``{expected: {}}`` (the form check above).
    deleted = await service.delete(db_session=session, visit_id=visit_id)
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return Response(status_code=204)  # the deferred-delete commit succeeded.


@router.put("/{visit_id}/status", response_model=VisitResponse, dependencies=_WRITE_GUARD)
async def update_visit_status(
    visit_id: str,
    data: VisitStatusUpdate,
    service: _ServiceDep,
    session: SessionDep,
    scope: ScopeContext = Depends(get_scope),
) -> VisitResponse:
    """Update a visit's status only."""
    await _visit_scoped_or_404(service, session, visit_id, scope)
    visit = await service.update_status(db_session=session, visit_id=visit_id, status=data.status)
    if not visit:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.VISIT_NOT_FOUND,
                message="Visit not found",
            ).model_dump(),
        )
    return _map_visit(visit)
