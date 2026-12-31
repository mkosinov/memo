"""Client branch of the «my» tree — ``/api/v1/my/client/*`` (GH #584,
ADR-015 spec §4.2; contracts #499/#513).

The ONE router of the client branch, merged from the former
``my_client.py`` (writes) + ``my_reads.py`` (reads) when the cabinet
moved under the ``/my/client/*`` prefix. A SEPARATE router from the
staff ``src/api/v1/my.py``: that router binds ``require_session`` (the
staff ``memo_staff_session`` cookie) at the ROUTER level, which would 401
every client session. Every route here hangs behind
``require_client_session`` (cookie ``memo_client_session`` + role
``client`` — spec §3) instead, mounted under the same ``/api/v1/my``
prefix.

The read composition — owner filter by the session's client card
(resolved by the inverse link ``clients.user_id``, #611), fixed
sorting, snapshot visit prices — lives in ``services/my_reads.py``
(Corridor 3 free functions); the #499 booking scenario in
``usecases/my_booking.py``.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select

from src.auth.permissions import (
    AuthedUser,
    require_client_session,
    verify_fetch_metadata,
    verify_origin,
)
from src.auth.service import client_name_gate, register_client_name
from src.db import SessionDep
from src.domain.client_names import self_reported_name
from src.domain.errors import PhoneInvalidError
from src.domain.phones import validate_phone
from src.errors import ErrorCode, ErrorDetail
from src.models.client import Client
from src.models.photo import Photo
from src.schemas.client import ClientPatch
from src.schemas.common import PaginatedResponse
from src.schemas.my import (
    MyClientNameUpdate,
    MyClientResponse,
    MyIndividualBookingCreate,
    MyIndividualBookingResponse,
    MyPaymentItem,
    MyPhotoItem,
    MyRecordCreate,
    MyRecordItem,
    MyRecordResponse,
)
from src.schemas.pagination import PaginationParams
from src.services.client import get_client_service
from src.services.my_reads import (
    list_my_payments,
    list_my_photos,
    list_my_records,
    session_client_id,
)
from src.services.photo import photo_file_response
from src.usecases.my_booking import (
    create_my_individual_booking as create_individual_booking_scenario,
)
from src.usecases.my_booking import create_my_record as create_my_record_scenario

router = APIRouter(tags=["my"])

# Spec §4.3: the client cabinet is guarded by the FACT of a client
# session — no permission token (the client role holds none by design).
_ClientUser = Annotated[AuthedUser, Depends(require_client_session)]


@router.get("/client", response_model=MyClientResponse)
async def get_my_client(
    authed: _ClientUser,
    db_session: SessionDep,
) -> MyClientResponse:
    """``{phone, name}`` — the client's own phone + card name (#499 §4.3).

    The name comes from the client card linked via ``clients.user_id``
    (#611 — the principal no longer carries the card id), read REGARDLESS
    of the card's archive flag — the spec §3 invariant: archiving a card
    is not an account event (the link survives, the owner is the
    ACCOUNT), so the cabinet keeps its answer. No card, a nameless card
    or the «Гость» stub → ``name: null`` (#759 §2 — the read rule lives
    in ``self_reported_name``).
    """
    name: str | None = None
    client_id = await session_client_id(db_session, authed.id)
    if client_id is not None:
        name = (
            await db_session.execute(
                select(Client.name).where(Client.id == client_id)
            )
        ).scalar_one_or_none()
    # The stub word («Гость») reads as null on the client surface — the
    # client sees «not named yet», never the system word (#759 §2).
    return MyClientResponse(phone=authed.phone, name=self_reported_name(name))


@router.put(
    "/client",
    response_model=MyClientResponse,
    # CSRF posture = the booking wire (spec §1): an AUTHENTICATED
    # mutation — the Sec-Fetch-Site line + the Origin check against the
    # CORS list when the header is present.
    dependencies=[Depends(verify_fetch_metadata), Depends(verify_origin)],
)
async def update_my_client(
    payload: MyClientNameUpdate,
    authed: _ClientUser,
    db_session: SessionDep,
) -> MyClientResponse:
    """Rename the session's own client card (#759 §1).

    The owner is the SESSION's client card (never the wire — the strict
    ``MyClientNameUpdate`` carries the name only). The write goes through
    the inherited ``ClientService.patch`` — the same transactional path
    the admin uses — so the audit row, the ``clients`` update signal and
    ``updated_at`` come automatically. Overwrite is UNCONDITIONAL; a
    same-name request is a 200 with no journal row and no DB write (an
    unchanged value emits no UPDATE, so ``updated_at`` stays). Soft rate
    limit: 10 successful renames per account per 15 min → 429 (same
    answer as the booking anti-spam, a separate counter). Archived cards
    rename too — no archive check, like the cabinet read. The response
    name passes through ``self_reported_name``.
    """
    gate = client_name_gate(authed.id)
    if gate is not None:
        raise gate
    client_id = await session_client_id(db_session, authed.id)
    updated = None
    if client_id is not None:
        updated = await get_client_service().patch(
            db_session, client_id, ClientPatch(name=payload.name)
        )
    if updated is None:
        # Unreachable behind require_client_session (the guard has
        # verified the card exists before any route runs) — the explicit
        # 404 is the defense-in-depth branch, not a real surface.
        raise HTTPException(status_code=404)
    register_client_name(authed.id)
    return MyClientResponse(
        phone=authed.phone, name=self_reported_name(updated.name)
    )


@router.get("/client/records", response_model=PaginatedResponse[MyRecordItem])
async def get_my_records(
    authed: _ClientUser,
    db_session: SessionDep,
    params: Annotated[PaginationParams, Query()],
) -> PaginatedResponse[MyRecordItem]:
    """Own records with visits (spec §«Контракт API → GET /my/records»;
    route now GET /my/client/records, #584).

    The owner is the session's client card (``clients.user_id``, #611);
    the input is the bare ``PaginationParams`` brick (``page``/``per_page``
    + the machine ``?id=`` narrowing, which ANDs with the owner filter);
    sorting is fixed (activity start DESC, id ASC — no sort params);
    visit price is the creation-time snapshot, never the tariff (#357).
    """
    client_id = await session_client_id(db_session, authed.id)
    return await list_my_records(
        db_session=db_session, client_id=client_id, params=params
    )


@router.post(
    "/client/records",
    response_model=MyRecordResponse,
    status_code=201,
    # CSRF posture (spec §5): an AUTHENTICATED mutation — the staff
    # Sec-Fetch-Site line (same as the /my profile writes) + the Origin
    # check against the CORS list when the header is present (the OTP
    # endpoints' verify_origin).
    dependencies=[Depends(verify_fetch_metadata), Depends(verify_origin)],
)
async def create_my_record(
    payload: MyRecordCreate,
    authed: _ClientUser,
    db_session: SessionDep,
) -> MyRecordResponse:
    """Book from the web form under a client session (#499 §5).

    The owner is the SESSION's client card (never the wire), visit prices
    are computed server-side from the service's tariffs, and the wire is
    strict (``MyRecordCreate`` extra=forbid). ``phone`` is the record's
    contact phone — domain validation only (422 ``PHONE_INVALID``), it
    never resolves the client. Inherited from the reused creation
    scenario: 404 activity, 409 capacity. Soft anti-spam: 20 records /
    40 visits per account per 15 min → 429.
    """
    try:
        validate_phone(payload.phone)
    except PhoneInvalidError as exc:
        raise HTTPException(
            status_code=422,
            detail=ErrorDetail(
                code=ErrorCode.PHONE_INVALID,
                message=str(exc),
            ).model_dump(),
        ) from exc
    return await create_my_record_scenario(
        db_session=db_session, data=payload, owner=authed,
    )


@router.post(
    "/client/individual-bookings",
    response_model=MyIndividualBookingResponse,
    status_code=201,
    # CSRF posture — the pair of POST /client/records (GH #761 §3): an
    # AUTHENTICATED mutation under the client session.
    dependencies=[Depends(verify_fetch_metadata), Depends(verify_origin)],
)
async def create_my_individual_booking(
    payload: MyIndividualBookingCreate,
    authed: _ClientUser,
    db_session: SessionDep,
) -> MyIndividualBookingResponse:
    """Individual booking from the web form (GH #761 §3): a private
    activity and the client's record in one transaction. The owner comes
    only from the session; every check and the creation live in the
    scenario."""
    return await create_individual_booking_scenario(
        db_session=db_session, data=payload, owner=authed,
    )


@router.get("/client/photos", response_model=PaginatedResponse[MyPhotoItem])
async def get_my_photos(
    authed: _ClientUser,
    db_session: SessionDep,
    params: Annotated[PaginationParams, Query()],
) -> PaginatedResponse[MyPhotoItem]:
    """All the client's photos regardless of publicity (spec §«Контракт
    API → GET /my/photos»; route now GET /my/client/photos, #584).

    The owner is the session's client card (``clients.user_id``, #611);
    the input is the bare ``PaginationParams`` brick (``?id=`` narrowing
    ANDs with the owner filter); sorting is fixed (``created_at`` DESC,
    id ASC); tags resolve server-side to names (string[]).
    """
    client_id = await session_client_id(db_session, authed.id)
    return await list_my_photos(
        db_session=db_session, client_id=client_id, params=params
    )


@router.get("/client/photos/{photo_id}/file/{variant}")
async def read_client_photo_file(
    authed: _ClientUser, db_session: SessionDep, photo_id: str, variant: str,
) -> Response:
    client_id = await session_client_id(db_session, authed.id)
    photo = None
    if client_id is not None:
        stmt = select(Photo).where(Photo.id == photo_id, Photo.client_id == client_id)
        photo = (await db_session.execute(stmt)).scalar_one_or_none()
    return await photo_file_response(db_session, photo, variant)


@router.get("/client/payments", response_model=PaginatedResponse[MyPaymentItem])
async def get_my_payments(
    authed: _ClientUser,
    db_session: SessionDep,
    params: Annotated[PaginationParams, Query()],
) -> PaginatedResponse[MyPaymentItem]:
    """Payments of the client's records (spec §«Контракт API →
    GET /my/payments»; route now GET /my/client/payments, #584).

    Ownership is THROUGH the record (a payment is "mine" iff its record
    belongs to the session's client); each item carries the brief
    always-present record context ``{id, activity_date,
    service_title}``; sorting is fixed (``created_at`` DESC, id ASC);
    ``method`` is nullable (``null`` → «Способ не указан»).
    """
    client_id = await session_client_id(db_session, authed.id)
    return await list_my_payments(
        db_session=db_session, client_id=client_id, params=params
    )
