"""Anonymous showcase routes — the ``/api/v1/public`` namespace (ADR-015).

Audience: anonymous callers. The prefix alone exposes nothing: every route
here also carries an explicit ``PUBLIC_ROUTES`` allowlist entry (the
default-deny walk, ``src/auth/public.py``). Schemas are minimal
per-audience variants — never the admin contract (``MyPhotoItem``
precedent, ``schemas/my.py``).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import RedirectResponse

from src.auth.permissions import verify_origin
from src.db import SessionDep
from src.domain.errors import BareListLimitExceededError
from src.schemas.activity import (
    ActivityPublicResponse,
    PublicActivityListParams,
)
from src.schemas.common import PaginatedResponse
from src.schemas.location import LocationPublicResponse, validate_payment_redirect_url
from src.schemas.master import MasterPublicResponse
from src.schemas.photo import PhotoPublicResponse, PublicPhotoListParams
from src.schemas.service import (
    IndividualBookingOptionsResponse,
    ServicePublicResponse,
)
from src.schemas.shop import ShopCheckout, ShopOfferView, ShopOrderView
from src.schemas.shop_catalog import PaintingView
from src.services.activity import list_public_activities_view
from src.services.location import get_location_payment_url, list_public_locations_view
from src.services.master import list_public_masters_view
from src.services.photo import (
    get_public_photo_for_file,
    list_public_photos_view,
    photo_file_response,
)
from src.services.photo_library import media_variant_response
from src.services.service import (
    list_individual_booking_options_view,
    list_public_services_view,
)
from src.services.shop import CheckoutBusyError, CheckoutConflictError, checkout, list_shop_offers
from src.services.shop_catalog import list_paintings, published_painting_photo

router = APIRouter(tags=["public"])
_SHOP_HEADERS = {"Cache-Control": "no-store"}


@router.get("/shop/offers")
async def shop_offers(session: SessionDep, response: Response) -> list[ShopOfferView]:
    response.headers.update(_SHOP_HEADERS)
    return await list_shop_offers(session)


@router.get("/shop/paintings")
async def shop_paintings(
    session: SessionDep, response: Response,
    page: Annotated[int, Query(ge=1)] = 1,
    per_page: Annotated[int, Query(ge=1, le=100)] = 24,
    materials: Annotated[str, Query(max_length=1000)] = "",
) -> PaginatedResponse[PaintingView]:
    response.headers.update(_SHOP_HEADERS)
    return await list_paintings(session, page, per_page, materials)


@router.get("/shop/paintings/{offer_id}/photos/{photo_id}/file/{variant}")
async def shop_painting_file(session: SessionDep, offer_id: str, photo_id: str, variant: str) -> Response:
    return media_variant_response(await published_painting_photo(session, offer_id, photo_id), variant)


@router.post("/shop/orders", dependencies=[Depends(verify_origin)], status_code=201)
async def shop_order(
    payload: ShopCheckout, session: SessionDep, response: Response
) -> ShopOrderView:
    try:
        order, created = await checkout(session, payload)
    except CheckoutConflictError as error:
        detail: dict[str, str | int] = {"code": error.code, "message": error.code}
        if error.item_index is not None:
            detail["item_index"] = error.item_index
        raise HTTPException(409, detail=detail, headers=_SHOP_HEADERS) from None
    except CheckoutBusyError:
        raise HTTPException(
            503, detail={"code": "shop_busy", "message": "shop_busy"}, headers=_SHOP_HEADERS
        ) from None
    response.headers.update(_SHOP_HEADERS)
    response.status_code = 201 if created else 200
    return order


@router.get("/pay", response_class=RedirectResponse, status_code=302)
@router.head("/pay", response_class=RedirectResponse, status_code=302, include_in_schema=False)
async def redirect_to_location_payment(
    session: SessionDep,
    location: Annotated[str, Query(pattern=r"^[A-Za-z0-9-]{1,50}$")],
) -> RedirectResponse:
    headers = {"Cache-Control": "no-store"}
    target = await get_location_payment_url(session, location)
    try:
        url = validate_payment_redirect_url(target)
    except ValueError:
        url = None
    if url is not None:
        return RedirectResponse(url, status_code=302, headers=headers)
    raise HTTPException(status_code=404, detail="Payment link not found", headers=headers)


@router.get("/photos", response_model=PaginatedResponse[PhotoPublicResponse])
async def list_public_photos(
    session: SessionDep,
    params: Annotated[PublicPhotoListParams, Query()],
) -> PaginatedResponse[PhotoPublicResponse]:
    """Public gallery list: forced ``is_public=True``, minimal schema
    (tags — title strings). ``service_id`` (#576): union semantics
    (variant A) — direct photos of the service OR public photos of its
    activities; the answer is two-group ordered (direct service photos
    first, then activity photos; pinned ``created_at desc`` + ``id
    asc`` within each group). Without the filter the pinned order
    (``created_at desc`` + ``id asc``) covers the whole public feed.
    Other owner filters stay unwired; unknown query params are ignored
    (repo convention: silent result, not 4xx)."""
    items, total = await list_public_photos_view(session, params)
    return PaginatedResponse(items=items, total=total, page=params.page, per_page=params.per_page)


@router.get("/photos/{photo_id}/file/{variant}")
async def read_public_photo_file(session: SessionDep, photo_id: str, variant: str) -> Response:
    photo = await get_public_photo_for_file(session, photo_id)
    return await photo_file_response(session, photo, variant)


@router.get("/activities", response_model=PaginatedResponse[ActivityPublicResponse])
async def list_public_activities(
    session: SessionDep,
    params: Annotated[PublicActivityListParams, Query()],
) -> PaginatedResponse[ActivityPublicResponse]:
    """Public schedule list (GH #600): minimal ``ActivityPublicResponse``
    schema (exactly what the web schedule consumes), private rows
    excluded server-side (NULL-safe ``is_private IS NOT TRUE`` — a
    private lesson is invisible to clients), pinned order ``start`` +
    ``id``. ``date_from``/``date_to`` bound the window as whole days;
    without ``date_from`` the window starts TODAY (the web schedule
    never shows the past). ``?id=`` narrowing ANDs with the predicate —
    a private id yields an empty page, never a leak. Other admin
    filters (``q``/``service_id``) stay unwired; unknown query params
    are ignored (repo convention: silent result, not 4xx)."""
    items, total = await list_public_activities_view(session, params)
    return PaginatedResponse(items=items, total=total, page=params.page, per_page=params.per_page)


@router.get("/locations", response_model=list[LocationPublicResponse])
async def list_public_locations(
    session: SessionDep,
) -> list[LocationPublicResponse]:
    """Public location dictionary (GH #601, ADR-015): a bare JSON
    array — no parameters at all (the ``/all`` canon, spec §2.2). Forced
    server-side visibility: only rows that are both not archived and
    ``is_public = true`` (a hidden location is a site-only concern —
    inside the admin it stays fully working). Minimal 5-field
    ``LocationPublicResponse`` schema (GH #708 — ``short_title``, the
    site link key); pinned order ``sort_order, title,
    id``; capped by ``BARE_LIST_MAX_ROWS`` like every bare list."""
    try:
        return await list_public_locations_view(session)
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/masters", response_model=list[MasterPublicResponse])
async def list_public_masters(
    session: SessionDep,
) -> list[MasterPublicResponse]:
    """Public masters dictionary (GH #606, ADR-015): a bare JSON array —
    no parameters at all (the ``/all`` canon, spec §3.1). Forced
    server-side visibility: only ACTING masters — the exact
    ``masters.is_active`` filter of the staff list (a master has no
    ``is_public`` flag; an archived master never reaches the
    showcase). Minimal 5-field ``MasterPublicResponse`` schema («имя,
    специальность, фото»); pinned order ``sort_order, first_name, id``
    (the staff-list order); capped by ``BARE_LIST_MAX_ROWS`` like
    every bare list."""
    try:
        return await list_public_masters_view(session)
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/services", response_model=list[ServicePublicResponse])
async def list_public_services(
    session: SessionDep,
) -> list[ServicePublicResponse]:
    """Public services dictionary (GH #606, ADR-015): a bare JSON array —
    no parameters at all (the ``/all`` canon, spec §3.2). Forced
    server-side visibility: only rows that are BOTH active and shown
    on the site (``is_active`` AND ``is_public`` — the #601 visibility
    mirror, spec §3.6); an archived or hidden service never reaches
    the showcase (inside the admin a hidden service stays fully
    working). Minimal 10-field ``ServicePublicResponse`` schema (form
    + transport details + ``specialty``); nested rows eagerly loaded
    (``selectinload`` — the staff-list precedent), materials ordered
    ``title ASC, id ASC`` (the staff-contract order), tags as
    server-sorted title strings (#493 precedent); pinned order
    ``title, id``; capped by ``BARE_LIST_MAX_ROWS`` like every bare
    list."""
    try:
        return await list_public_services_view(session)
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get(
    "/individual-booking-options",
    response_model=IndividualBookingOptionsResponse,
)
async def list_individual_booking_options(
    session: SessionDep,
) -> IndividualBookingOptionsResponse:
    """Options of the site individual booking form (GH #761 §2): the
    services a client may book individually — public, active, holding an
    active ``individual`` tariff, with a duration that fits the working
    day — each with its cheapest individual tariff, plus the schedule
    rules. Anonymous (ADR-015 allowlist), no parameters, public data
    only. The ``/public/services`` dictionary is NOT widened."""
    try:
        return await list_individual_booking_options_view(session)
    except BareListLimitExceededError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
