"""FastAPI router for location CRUD endpoints."""

import logging
from datetime import datetime
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import asc, select, update

from src.auth.permissions import (
    AuthedUser,
    require_admin,
    require_permission,
    require_session,
    verify_fetch_metadata,
)
from src.auth.scope import ScopeContext, get_scope
from src.db import SessionDep
from src.domain.deletion import (
    DependencyNode,
    ResolutionError,
    collect_dependencies,
    collect_dependency_ids,
    stale_expected_entities,
)
from src.domain.errors import (
    BareListLimitExceededError,
    LocationShortTitleRequiredError,
    LocationShortTitleTakenError,
)
from src.domain.sorting import SortExpr, SortKeyMap, SortKeySpec, apply_sort
from src.errors import ErrorCode, ErrorDetail
from src.models.location import Location
from src.schemas.common import ArchiveStatusParams, PaginatedResponse
from src.schemas.location import (
    LocationCreate,
    LocationDeleteBody,
    LocationListParams,
    LocationPatch,
    LocationResponse,
    LocationUpdate,
    ReorderRequest,
)
from src.schemas.print_schedule_labels import PrintScheduleLabels
from src.services import photo_library
from src.services.location import LocationService, get_location_service
from src.services.print_logos import (
    MAX_LOGO_BYTES,
    InvalidPrintLogoError,
    LogoKind,
    PrintLogoTooLargeError,
    delete_print_logo,
    logo_path,
    save_library_print_logo,
    save_print_logo,
)
from src.services.print_schedule import (
    PrintEvent,
    PrintScheduleParams,
    get_printable_events,
    get_printable_studio,
    studio_booking_link,
)
from src.services.print_schedule_labels import (
    default_print_labels,
    get_print_labels,
    save_print_labels,
)
from src.services.print_schedule_render import (
    PrintFontsUnavailableError,
    PrintLogoUnavailableError,
    PrintScheduleOverflowError,
    render_print_schedule,
)
from src.services.print_template import TemplateLayout, TemplateSelection, valid_template

logger = logging.getLogger(__name__)

router = APIRouter(tags=["locations"])


@lru_cache
def _get_location_service() -> LocationService:
    """Dependency factory returning a singleton LocationService."""
    return get_location_service()


_ServiceDep = Annotated[LocationService, Depends(_get_location_service)]

# GH #247 (spec §3.7): every mutating route carries locations:write plus the
# CSRF fetch-metadata secondary line (verify_fetch_metadata).
_WRITE_GUARD = [
    Depends(require_permission("locations:write")),
    Depends(verify_fetch_metadata),
]
# GH #601 Task 2 (#600 activities / #493 photos precedents): bare location
# GETs are staff-only (locations:read) — the anonymous dictionary lives at
# GET /api/v1/public/locations (ADR-015). /all already carried the guard.
_READ_GUARD = [Depends(require_permission("locations:read"))]

# Sort whitelist map: UI key → spec (#205 Task 3, spec §4.5; #172:
# ``name`` → ``title``; GH #367 Task 5: SortKeyMap + shared resolver).
# ``archived`` → is_active (asc = is_active ASC = archived-first).
# All keys are canonical (asc → nullsfirst / desc → nullslast); the
# ``sort_by=None`` fallback stays in the route (spec §4.3).
_LOCATION_SORT_KEYS: SortKeyMap = {
    "title": SortKeySpec([Location.title]),
    "short_title": SortKeySpec([Location.short_title]),
    "capacity": SortKeySpec([Location.capacity]),
    "address": SortKeySpec([Location.address]),
    "location_hint": SortKeySpec([Location.location_hint]),
    "description": SortKeySpec([Location.description]),
    "archived": SortKeySpec([Location.is_active]),
    "yandex_map_url": SortKeySpec([Location.yandex_map_url]),
    "created_at": SortKeySpec([Location.created_at]),
}


# The typed ``?id=`` contract (UUID-only, MAX_LIST_IDS ceiling, dedup of
# repeats BEFORE the cap) rides inheritance from ``PaginationParams``
# (#232 contract, #371 §4.1 shape: one model-as-query entry).


def _short_title_taken() -> HTTPException:
    """409 — another location (archived included) holds the link key
    (GH #708; the ``SpecialtyTitleTakenError`` builder precedent)."""
    return HTTPException(
        status_code=409,
        detail=ErrorDetail(
            code=ErrorCode.LOCATION_SHORT_TITLE_TAKEN,
            message="Студия с таким коротким названием уже есть",  # noqa: RUF001
        ).model_dump(),
    )


def _short_title_required(exc: LocationShortTitleRequiredError) -> HTTPException:
    """422 — a location shown on the site has no link key (GH #708,
    checked on the FINAL row state; generic validation envelope)."""
    return HTTPException(
        status_code=422,
        detail=ErrorDetail(
            code=ErrorCode.VALIDATION_ERROR,
            message=str(exc),
        ).model_dump(),
    )


@router.get("", response_model=PaginatedResponse[LocationResponse],
            dependencies=_READ_GUARD)
async def list_locations(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.1: one model-as-query entry — no scalar query siblings
    # (fastapi PR #12481). The bricks carry page/per_page + the ``id``
    # set filter (#232), sort (#367) and the former filters 1:1; service
    # deps stay Depends() — legal.
    params: Annotated[LocationListParams, Query()],
) -> PaginatedResponse[LocationResponse]:
    """Return locations filtered by archive status (default: active),
    sorted by sort_order, then title.

    ``status`` accepts ``active`` (default), ``archived``, or ``all`` — see
    ``ArchiveStatus``. Invalid values are rejected with 422 by FastAPI's
    enum validation.

    ``sort_by`` selects a whitelisted sort key (spec §4.5); ``sort_order``
    is ``asc`` (default) or ``desc``. Unknown ``sort_by`` → 422 via Literal
    validation. ``sort_by=None`` → spec §4.4 default order with ``id ASC``
    tiebreak.

    ``q`` (GH #212): case-insensitive substring on ``title``/``short_title``/
    ``address``/``description`` OR exact equality on ``id`` (full UUID) or
    the URL fields (``yandex_map_url``/``review_url``/``image_url`` — full
    string only, partial URLs never match); ``total`` reflects the filtered
    count. len<2 / len>100 → 422 VALIDATION_ERROR.

    ``id`` (GH #232/#371): repeated ``?id=`` keys narrow the list to the
    given UUID set — conjunctive with every other filter (an archived id
    under the default ACTIVE status stays empty), ≤100 distinct after
    dedup, garbage → 422. Inherited by ``LocationListParams`` from
    ``PaginationParams`` — same contract as the former ``#232`` sibling.

    The list is STAFF-ONLY since #601 Task 2 (locations:read guard
    above) — the anonymous dictionary lives at
    /api/v1/public/locations (ADR-015).
    """
    # Annotated for the SortExpr union: the mixed asc() fallback joins to
    # ``list[object]`` otherwise, and ``ArchiveService.list`` takes
    # ``Sequence[SortExpr] | None``.
    order_by: list[SortExpr] | None
    if params.sort_by is None:
        # Spec §4.3/§4.4: entity fallback, never passed to the resolver;
        # ``sort_order`` is IGNORED without an explicit sort_by.
        order_by = [asc(Location.sort_order), asc(Location.title), asc(Location.id)]
    else:
        order_by = apply_sort(
            _LOCATION_SORT_KEYS, params.sort_by, params.sort_order, Location.id
        )
    return await service.list(
        db_session=session,
        page=params.page,
        per_page=params.per_page,
        status=params.status,
        order_by=order_by,
        q=params.q,
        ids=params.id,
    )


@router.get("/all", response_model=list[LocationResponse], dependencies=_READ_GUARD)
async def list_all_locations(
    service: _ServiceDep,
    session: SessionDep,
    # GH #371 §4.2: one model-as-query entry — no scalar query siblings
    # (fastapi PR #12481); the ACTIVE default lives in the model.
    params: Annotated[ArchiveStatusParams, Query()],
) -> list[LocationResponse]:
    """Return all locations as a bare JSON array (GH #205).

    Unpaginated, capped by ``BARE_LIST_MAX_ROWS`` (1000). Sorted by
    ``sort_order ASC, title ASC, id ASC`` (spec §4.4). ``status``
    mirrors the paginated list endpoint (active default / archived / all).
    """
    try:
        return await service.list_all(
            db_session=session,
            status=params.status,
            order_by=[asc(Location.sort_order), asc(Location.title), asc(Location.id)],
        )
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.put("/reorder", response_model=list[LocationResponse],
            dependencies=_WRITE_GUARD)
async def reorder_locations(
    data: ReorderRequest,
    service: _ServiceDep,
    session: SessionDep,
) -> list[LocationResponse]:
    """Reorder locations by assigning sort_order from the provided ID list."""
    return await service.reorder(db_session=session, ids=data.ids)


@router.get("/print-schedule/labels", dependencies=[Depends(require_admin)])
async def read_print_schedule_labels(session: SessionDep) -> PrintScheduleLabels:
    return await get_print_labels(session)


@router.get("/print-schedule/labels/defaults", dependencies=[Depends(require_admin)])
async def read_default_print_schedule_labels() -> PrintScheduleLabels:
    return default_print_labels()


@router.put(
    "/print-schedule/labels", dependencies=[Depends(require_admin), Depends(verify_fetch_metadata)],
)
async def update_print_schedule_labels(labels: PrintScheduleLabels, session: SessionDep) -> PrintScheduleLabels:
    await save_print_labels(session, labels)
    return labels


@router.get("/print-schedule", dependencies=[Depends(require_admin)])
async def export_print_schedule(
    params: Annotated[PrintScheduleParams, Query()], session: SessionDep,
) -> Response:
    location = await get_printable_studio(session, params.location_id)
    if location is None:
        raise _print_error(404, ErrorCode.LOCATION_NOT_FOUND, "Студия не найдена")
    short_title = (location.short_title or "").strip()
    template = None
    template_layout = None
    booking_url = ""
    if location.print_template_image_id:
        try:
            template = await run_in_threadpool(photo_library.read_large_image, location.print_template_image_id)
            template_layout = TemplateLayout.model_validate(location.print_template_layout)
        except (OSError, ValueError) as exc:
            raise _print_error(
                503, ErrorCode.PRINT_SCHEDULE_UNAVAILABLE, "Макет недоступен. Выберите его заново.",  # noqa: RUF001
            ) from exc
    else:
        if location.kind != "studio":
            raise _print_error(409, ErrorCode.PRINT_SCHEDULE_UNAVAILABLE, "Выберите макет для локации")
        if not short_title:
            raise _print_error(409, ErrorCode.PRINT_STUDIO_LINK_MISSING, "Укажите короткое название студии")
        try:
            booking_url = studio_booking_link(short_title)
        except ValueError as exc:
            raise _print_error(
                503, ErrorCode.PRINT_SCHEDULE_UNAVAILABLE, "Публичный адрес сайта не настроен",
            ) from exc
    events = await get_printable_events(session, params)
    jpeg = params.format == "jpg"
    try:
        content, overflow = await run_in_threadpool(
            render_print_schedule,
            title=location.title,
            hint=location.location_hint,
            hotel_logo=location.print_hotel_logo_key,
            booking_url=booking_url,
            events=events,
            labels=await get_print_labels(session),
            jpeg=jpeg,
            template=template,
            template_layout=template_layout,
            include_date=params.include_date,
        )
    except PrintScheduleOverflowError as exc:
        raise _print_error(
            422, ErrorCode.PRINT_SCHEDULE_OVERFLOW, "Текст не помещается на афише",
        ) from exc
    except PrintFontsUnavailableError as exc:
        raise _print_error(
            503, ErrorCode.PRINT_SCHEDULE_UNAVAILABLE, "Шрифты печатного макета не установлены",
        ) from exc
    except PrintLogoUnavailableError as exc:
        raise _print_error(
            503, ErrorCode.PRINT_LOGO_UNAVAILABLE, "Логотип недоступен. Загрузите его заново.",  # noqa: RUF001
        ) from exc
    except Exception as exc:
        logger.exception("Could not render print schedule for location %s", location.id)
        raise _print_error(500, ErrorCode.PRINT_RENDER_FAILED, "Не удалось создать афишу") from exc  # noqa: RUF001
    filename = f"schedule-{short_title or location.id}-{params.start.isoformat()}.{params.format}"
    return Response(
        content,
        media_type="image/jpeg" if jpeg else "application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Print-Schedule-Overflow": "true" if overflow else "false",
        },
    )


@router.get("/{location_id}", response_model=LocationResponse,
            dependencies=_READ_GUARD)
async def get_location(
    location_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> LocationResponse:
    """Return a single location by ID.

    STAFF-ONLY since #601 Task 2 (locations:read guard above) — the
    anonymous dictionary lives at /api/v1/public/locations (ADR-015).
    """
    location = await service.get(db_session=session, id=location_id)
    if not location:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return location


@router.post("", response_model=LocationResponse, status_code=201,
             dependencies=_WRITE_GUARD)
async def create_location(
    data: LocationCreate,
    service: _ServiceDep,
    session: SessionDep,
) -> LocationResponse:
    """Create a new location (GH #708: a public studio requires the link
    key → 422 ``VALIDATION_ERROR``; a taken key → 409
    ``LOCATION_SHORT_TITLE_TAKEN``)."""
    try:
        return await service.create(db_session=session, data=data)
    except LocationShortTitleTakenError as exc:
        raise _short_title_taken() from exc
    except LocationShortTitleRequiredError as exc:
        raise _short_title_required(exc) from exc


@router.put("/{location_id}", response_model=LocationResponse, dependencies=_WRITE_GUARD)
async def update_location(
    location_id: str,
    data: LocationUpdate,
    service: _ServiceDep,
    session: SessionDep,
    authed: Annotated[AuthedUser, Depends(require_session)],
    scope: Annotated[ScopeContext, Depends(get_scope)],
) -> LocationResponse:
    """Full-update a location by ID (PUT, not PATCH) — the link-key rules
    are judged on the final state the payload describes (GH #708)."""
    if data.print_template is not None:
        await require_permission("photos:read")(authed)
        await _read_selected_template(location_id, data.print_template.image_id, session, scope)
    try:
        location = await service.update(db_session=session, id=location_id, data=data)
    except LocationShortTitleTakenError as exc:
        raise _short_title_taken() from exc
    except LocationShortTitleRequiredError as exc:
        raise _short_title_required(exc) from exc
    if not location:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return location


@router.patch("/{location_id}", response_model=LocationResponse, dependencies=_WRITE_GUARD)
async def patch_location(
    location_id: str,
    data: LocationPatch,
    service: _ServiceDep,
    session: SessionDep,
) -> LocationResponse:
    """Partial-update a location by ID (PATCH) — the link-key rules are
    judged on the MERGED final state (stored + sent), so flipping
    visibility on a keyless studio or clearing its key → 422 (GH #708)."""
    try:
        location = await service.patch(db_session=session, id=location_id, data=data)
    except LocationShortTitleTakenError as exc:
        raise _short_title_taken() from exc
    except LocationShortTitleRequiredError as exc:
        raise _short_title_required(exc) from exc
    if not location:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return location


@router.delete("/{location_id}", status_code=204, dependencies=_WRITE_GUARD)
async def delete_location(
    location_id: str,
    service: _ServiceDep,
    session: SessionDep,
    body: Annotated[LocationDeleteBody | None, Body()] = None,
    dry_run: Annotated[
        bool | None,
        Query(
            description=(
                "Non-destructive preview: returns 204 without deleting "
                "(no deps) or 409 with the dependency tree; never "
                "modifies rows"
            )
        ),
    ] = None,
) -> Response:
    """Unified delete contract — dry-run preview flag / commit body
    (GH #345 §4.1, one-to-one mirror of the tags route / #318 D2).

    The legacy no-body DELETE (execute-if-clean / silent dry-run) is
    REMOVED. Location deps per the FK matrix: ``activities`` (blocked,
    NON-auto — the race gate: its id-set joins the expected check even
    though the node is never confirmed), plus 2 AUTO deps
    (location_tags cascade, photos nullify — resolved automatically,
    exempt from the check).

    * ``?dry_run=true`` — PURE preview (never touches rows, no SSE):
      existence probe → missing → 404; present → ``collect_dependencies``
      → empty → 204 WITHOUT deleting; non-empty → 409 + dependency tree.
      Combined with a ``resolutions`` body → 422
      ``dry_run_with_resolutions_forbidden`` (checked before the
      existence probe); an expected-only body is silently ignored.
    * No body, no flag → 422 ``{"detail": "expected_state_required"}``:
      every real deletion must declare its state; rejected before any
      DB access — the form check precedes the probe, so an unknown id
      still gets 422, not 404. Same for a body whose ``expected`` is
      absent (``{"resolutions": {...}}`` alone — the rejected legacy
      shape).
    * Body ``{resolutions?, expected}`` — the deferred-delete commit:
      existence probe → ``collect_dependencies`` → expected id-set
      verification (subset semantics for the non-auto dep activities —
      a dep that disappeared in the undo window does not block, one
      that APPEARED does) → mismatch → 409 ``stale_dependencies`` +
      current tree. Only on a match → ``resolve_delete`` (validates
      resolutions — blocked activities → 422 "archive instead",
      ``ResolutionError`` → 422 — then cascades location_tags,
      nullifies photos and hard-deletes the location) → 204; missing
      id → 404 ``LOCATION_NOT_FOUND``.

    Per the §4.4 matrix a successful commit with ``resolutions`` is
    unreachable for Location (activities is blocked, the rest are
    auto) — the branch is still honored in full: it is the contract
    for API consumers and mid-window races.
    """
    resolutions = body.resolutions if body is not None else None
    expected = body.expected if body is not None else None

    # Rev7 (#285) mirror: bare DELETE without the flag is a contract
    # violation — reject the request shape before any DB access. Literal
    # string detail (same flat shape as the 409 preview) → JSONResponse,
    # not raised: the global HTTPException handler wraps string details
    # into {code, message} — not the pinned contract.
    if not dry_run and expected is None:
        return JSONResponse(
            status_code=422,
            content={"detail": "expected_state_required"},
        )
    # Pure preview never carries resolutions — forbidden combination.
    # (An expected-only body IS allowed: silently ignored below.)
    if dry_run and resolutions is not None:
        return JSONResponse(
            status_code=422,
            content={"detail": "dry_run_with_resolutions_forbidden"},
        )

    # Existence probe. The dry-run branch MUST 404 on a missing id
    # instead of previewing an empty tree.
    loc = await service.get(db_session=session, id=location_id)
    if not loc:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )

    if dry_run:
        deps = await collect_dependencies(session, Location, location_id)
        if deps:
            return _dependencies_response(deps, detail="has_dependencies")
        return Response(status_code=204)  # preview only: no resolve_delete, no SSE marks.

    # Body branch: the commit of the deferred delete. Expected id-set
    # verification FIRST (fail-closed) — a stale commit must 409 BEFORE
    # the resolutions validation inside resolve_delete could turn it
    # into a 422, and before any row is touched. Reads and the
    # @transactional executor share the request session — one
    # transaction (SQLite single-writer; #318 D2).
    deps = await collect_dependencies(session, Location, location_id)
    now_ids = await collect_dependency_ids(session, Location, location_id)
    if stale_expected_entities(Location, now_ids, expected or {}):
        return _dependencies_response(deps, detail="stale_dependencies")

    # Match → execution by the generic executor: re-collects deps,
    # validates resolutions (blocked activities → 422,
    # ResolutionError → 422), cascades location_tags, nullifies
    # photos, hard-deletes the location row.
    try:
        ok = await service.resolve_delete(
            db_session=session, id=location_id, resolutions=resolutions or {},
        )
    except ResolutionError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return Response(status_code=204)  # the deferred-delete commit succeeded.


def _dependencies_response(deps: list[DependencyNode], detail: str) -> JSONResponse:
    """The unified 409 preview payload: ``{detail, dependencies}``.

    Mirror of the tags/records/activities routes' builder (#285/#286/
    #318; same pinned shape). ``detail`` distinguishes the two 409s of
    the deferred-delete contract (GH #345 §4.1): ``has_dependencies``
    (dry-run preview) and ``stale_dependencies`` (commit-time expected
    mismatch). The ``dependencies`` array is ``DependencyNode`` dumps —
    optional-None node fields are OMITTED (``exclude_none``),
    non-optional fields always serialize (the Location tree shows
    counters for all deps; items stay absent — §4.3 fixed boundary).
    """
    return JSONResponse(
        status_code=409,
        content={
            "detail": detail,
            "dependencies": [d.model_dump(exclude_none=True) for d in deps],
        },
    )


@router.post("/{location_id}/archive", response_model=LocationResponse, dependencies=_WRITE_GUARD)
async def archive_location(
    location_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> LocationResponse:
    """Archive a location — flip ``is_active=False`` (spec §2/§14).

    Returns HTTP **200 with the re-fetched body** (``archived: true`` in the
    response schema) so the frontend updates the row without a refetch (spec
    §12 S5). Idempotent. Location has NO cross-entity cascade — only Master
    does (spec §4.2).
    """
    ok = await service.archive(db_session=session, id=location_id)
    if not ok:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return await _refetch_or_404(service, session, location_id)


@router.post("/{location_id}/restore", response_model=LocationResponse, dependencies=_WRITE_GUARD)
async def restore_location(
    location_id: str,
    service: _ServiceDep,
    session: SessionDep,
) -> LocationResponse:
    """Restore an archived location — flip ``is_active=True`` (spec §2/§14).

    Returns HTTP **200 with the re-fetched body** (``archived: false``). 404 if
    not found. Idempotent. No cross-entity cascade.
    """
    ok = await service.restore(db_session=session, id=location_id)
    if not ok:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return await _refetch_or_404(service, session, location_id)


async def _refetch_or_404(
    service: LocationService, session: SessionDep, location_id: str
) -> LocationResponse:
    """Re-fetch the location after a successful archive/restore (Task 11)."""
    location = await service.get(db_session=session, id=location_id)
    if location is None:
        raise HTTPException(
            status_code=404,
            detail=ErrorDetail(
                code=ErrorCode.LOCATION_NOT_FOUND,
                message="Location not found",
            ).model_dump(),
        )
    return location


_LOGO_COLUMNS = {
    "hotel": Location.print_hotel_logo_key,
    "studio": Location.print_studio_logo_key,
}


def _print_error(status: int, code: ErrorCode, message: str) -> HTTPException:
    return HTTPException(status, detail=ErrorDetail(code=code, message=message).model_dump())


async def _get_print_logo_key(session: SessionDep, location_id: str, kind: LogoKind) -> str | None:
    column = _LOGO_COLUMNS[kind]
    result = await session.execute(
        select(column).where(Location.id == location_id, Location.kind == "studio")
    )
    row = result.one_or_none()
    if row is None:
        raise _print_error(404, ErrorCode.LOCATION_NOT_FOUND, "Студия не найдена")
    (key,) = row._tuple()
    return key


async def _replace_print_logo(
    session: SessionDep, location_id: str, kind: LogoKind, old: str | None, new: str | None,
) -> None:
    column = _LOGO_COLUMNS[kind]
    statement = (
        update(Location)
        .where(Location.id == location_id, Location.kind == "studio", column == old)
        .values({column: new})
        .returning(Location.id)
    )
    try:
        if (await session.execute(statement)).scalar_one_or_none() is None:
            raise _print_error(409, ErrorCode.VALIDATION_ERROR, "Логотип изменился. Повторите операцию.")
        await session.commit()
    except Exception:
        await session.rollback()
        await run_in_threadpool(delete_print_logo, new)
        raise
    await run_in_threadpool(delete_print_logo, old)


@router.get("/{location_id}/print-logos/{kind}", dependencies=_READ_GUARD)
async def read_print_logo(location_id: str, kind: LogoKind, session: SessionDep) -> FileResponse:
    key = await _get_print_logo_key(session, location_id, kind)
    try:
        if key is not None:
            path = logo_path(key)
            if path.is_file():
                return FileResponse(path, headers={"Cache-Control": "no-store"})
    except OSError:
        pass
    raise HTTPException(404, "Логотип не найден")


@router.put("/{location_id}/print-logos/{kind}", status_code=204, dependencies=_WRITE_GUARD)
async def upload_print_logo(
    location_id: str, kind: LogoKind, file: UploadFile, session: SessionDep,
) -> Response:
    old = await _get_print_logo_key(session, location_id, kind)
    await session.rollback()
    try:
        raw = await file.read(MAX_LOGO_BYTES + 1)
        key = await run_in_threadpool(save_print_logo, raw, location_id, kind)
    except PrintLogoTooLargeError as exc:
        raise _print_error(413, ErrorCode.FILE_TOO_LARGE, "Размер логотипа превышает 1 МиБ") from exc
    except InvalidPrintLogoError as exc:
        raise _print_error(
            422, ErrorCode.FILE_INVALID_TYPE, "Загрузите PNG или JPEG размером до 800 × 800 пикселей",  # noqa: RUF001
        ) from exc
    await _replace_print_logo(session, location_id, kind, old, key)
    return Response(status_code=204)


@router.delete("/{location_id}/print-logos/{kind}", status_code=204, dependencies=_WRITE_GUARD)
async def remove_print_logo(location_id: str, kind: LogoKind, session: SessionDep) -> Response:
    old = await _get_print_logo_key(session, location_id, kind)
    await session.rollback()
    await _replace_print_logo(session, location_id, kind, old, None)
    return Response(status_code=204)


@router.put(
    "/{location_id}/print-logo-from-library/{image_id}", status_code=204,
    dependencies=[*_WRITE_GUARD, Depends(require_permission("photos:read"))],
)
async def set_location_logo_from_library(
    location_id: str, image_id: str, session: SessionDep,
    scope: Annotated[ScopeContext, Depends(get_scope)],
) -> Response:
    old = await _get_print_logo_key(session, location_id, "hotel")
    image = await photo_library.get_visible_image(
        session, image_id, "general", user_id=scope.user_id, master_key=scope.master_key,
    )
    if image is None:
        raise HTTPException(404, "Изображение не найдено")
    await session.rollback()
    try:
        raw = await run_in_threadpool(photo_library.read_large_image, image_id)
        key = await run_in_threadpool(save_library_print_logo, raw, location_id)
    except PrintLogoTooLargeError as exc:
        raise _print_error(413, ErrorCode.FILE_TOO_LARGE, "Логотип должен быть не больше 1 МиБ") from exc
    except InvalidPrintLogoError as exc:
        raise _print_error(
            422, ErrorCode.FILE_INVALID_TYPE, "Логотип должен быть не больше 800 × 800 пикселей",  # noqa: RUF001
        ) from exc
    except OSError as exc:
        raise HTTPException(404, "Изображение недоступно") from exc
    await _replace_print_logo(session, location_id, "hotel", old, key)
    return Response(status_code=204)


async def _read_selected_template(
    location_id: str, image_id: str, session: SessionDep, scope: ScopeContext,
) -> bytes:
    if await session.scalar(select(Location.id).where(Location.id == location_id)) is None:
        raise _print_error(404, ErrorCode.LOCATION_NOT_FOUND, "Локация не найдена")
    image = await photo_library.get_visible_image(
        session, image_id, "general", user_id=scope.user_id, master_key=scope.master_key,
    )
    if image is None:
        raise HTTPException(404, "Изображение не найдено")
    await session.rollback()
    try:
        raw = await run_in_threadpool(photo_library.read_large_image, image_id)
        if not await run_in_threadpool(valid_template, raw):
            raise _print_error(
                422, ErrorCode.FILE_INVALID_TYPE, "Нужен вертикальный макет с пропорциями A4",  # noqa: RUF001
            )
    except OSError as exc:
        raise HTTPException(404, "Изображение недоступно") from exc
    return raw


@router.put(
    "/{location_id}/print-template", status_code=204,
    dependencies=[*_WRITE_GUARD, Depends(require_permission("photos:read"))],
)
async def set_print_template(
    location_id: str, body: TemplateSelection, session: SessionDep,
    scope: Annotated[ScopeContext, Depends(get_scope)],
) -> Response:
    await _read_selected_template(location_id, body.image_id, session, scope)
    await session.execute(update(Location).where(Location.id == location_id).values(
        print_template_image_id=body.image_id, print_template_layout=body.layout.model_dump(exclude_none=True),
    ))
    await session.commit()
    return Response(status_code=204)


@router.delete("/{location_id}/print-template", status_code=204, dependencies=_WRITE_GUARD)
async def remove_print_template(location_id: str, session: SessionDep) -> Response:
    if await session.scalar(select(Location.id).where(Location.id == location_id)) is None:
        raise _print_error(404, ErrorCode.LOCATION_NOT_FOUND, "Локация не найдена")
    await session.execute(update(Location).where(Location.id == location_id).values(
        print_template_image_id=None, print_template_layout=None,
    ))
    await session.commit()
    return Response(status_code=204)


@router.post(
    "/{location_id}/print-template/preview",
    dependencies=[*_WRITE_GUARD, Depends(require_permission("photos:read"))],
)
async def preview_print_template(
    location_id: str, body: TemplateSelection, session: SessionDep,
    scope: Annotated[ScopeContext, Depends(get_scope)], include_date: bool = True,
) -> Response:
    template = await _read_selected_template(location_id, body.image_id, session, scope)
    events = [
        PrintEvent(datetime(2026, 12, 28, 12), "Живопись акрилом", 6, 12),
        PrintEvent(datetime(2026, 12, 28, 15, 30), "Зимний пейзаж в смешанной технике", 8, None),
        PrintEvent(datetime(2026, 12, 30, 11), "Роспись керамики", 5, None),
    ]
    try:
        content, overflow = await run_in_threadpool(
            render_print_schedule,
            title="", hint=None, hotel_logo=None, booking_url="", events=events,
            jpeg=True, template=template, template_layout=body.layout, labels=await get_print_labels(session),
            include_date=include_date, preview=True,
        )
    except PrintFontsUnavailableError as exc:
        raise _print_error(
            503, ErrorCode.PRINT_SCHEDULE_UNAVAILABLE, "Шрифты печатного макета не установлены",
        ) from exc
    return Response(
        content, media_type="image/jpeg",
        headers={"Cache-Control": "no-store", "X-Print-Schedule-Overflow": str(overflow).lower()},
    )
