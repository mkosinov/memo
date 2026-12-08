"""Auth router — login / logout / change-password / password-setup.

login / logout are PUBLIC_ROUTES (spec §2.7): the API is default-deny
but these admit anonymous calls by design. The former session probe
``GET /me`` was REMOVED (#584 ADR-015, spec §4.5) — «кто я» lives at
``GET /api/v1/my`` (whoami: any session cookie, account data + roles,
401 on an empty role list) and the staff profile on the
``/my/master|admin`` branches; both reuse the ``_build_me_response``
account half. ``change-password`` (#262 §4) is session-guarded and NOT
public (it mutates credentials).

The public password-setup pair (#348 spec §5/§7) — ``POST
/password-setup/validate`` (screen chooser) and ``POST
/password-setup`` (consume + set) — is ALSO public: the authority is
the one-time token itself (256-bit, spec §7). Invalid-token attempts on
either route feed the shared §3.4 per-IP failure counter (the login
counter — same 15-min window; a tripped IP is pre-gated to 429 before
any work, even for a valid token). The login null-guard (NULL
``password_hash`` → ordinary 401, ladder untouched) lives in
AuthService.login (#348 spec §4).

Cookie (spec §2.2): ``memo_staff_session`` (renamed from
``memo_session``, #584 ADR-015 spec §2.6) carries only the opaque token —
``HttpOnly``, ``SameSite=Lax``, ``Secure`` iff production, ``Path=/``,
``Max-Age`` = ABSOLUTE_CAP seconds (the row governs actual validity; a
stale cookie is simply not resolved). Login rotates: any token presented
in the request is deleted before the new session row is created (OWASP
session-id rotation — handled by AuthService.login via ``presented_token``).

Response shape: ``{user, permissions, master?}`` — ``user`` includes the
``users.id`` UUID string (feeds user-settings) and ``email``; ``master`` is
the linked card snapshot (``{first_name, last_name, avatar_url?}``) when a
``master_id`` is set, else ``null`` (spec §3.6; #262 added ``avatar_url``
and made the snapshot archive-independent).

Spec: docs/specs/2026-09-08-auth-design.md §2.2, §3.6, §5;
docs/specs/2026-09-27-user-accounts-348-design.md §4, §5, §7
Domain rules: docs/domain-rules/auth.md (Sessions, Public Access,
«Одноразовая ссылка установки пароля»)
"""

from __future__ import annotations

from typing import TYPE_CHECKING, cast

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select

from src.auth.callcheck import hash_ip
from src.auth.callcheck_provider import (
    CallcheckPhoneRejectedError,
    CallcheckProviderError,
    DevCallcheckProvider,
    get_callcheck_transport,
)
from src.auth.callcheck_store import get_callcheck_store
from src.auth.otp_transport import dev_code_enabled, get_otp_transport
from src.auth.passwords import PasswordPolicyError
from src.auth.permissions import (
    CLIENT_SESSION_COOKIE,
    SESSION_COOKIE,
    AuthedUser,
    require_session,
    verify_fetch_metadata,
    verify_origin,
)
from src.auth.scope import mask_phone
from src.auth.service import (
    get_auth_service,
    ip_failure_gate,
    register_ip_failure,
)
from src.auth.session import ABSOLUTE_CAP
from src.core.config import settings
from src.db import SessionDep
from src.domain.client_names import self_reported_name
from src.domain.errors import PhoneInvalidError
from src.domain.phones import pretty_phone, validate_canonical_phone, validate_phone
from src.error_tracking import capture_callcheck_unavailable
from src.errors import ErrorCode, ErrorDetail
from src.models.client import Client
from src.models.staff import Staff
from src.models.user import User
from src.schemas.auth import (
    AuthCallDevDoneRequest,
    AuthCallInfo,
    AuthCallInitiateRequest,
    AuthCallInitiateResponse,
    AuthCallStatusRequest,
    AuthCallStatusResponse,
    AuthMeResponse,
    AuthMethodResponse,
    AuthUser,
    ChangePasswordRequest,
    LoginRequest,
    MasterSnapshot,
    OtpRequestRequest,
    OtpRequestResponse,
    OtpVerifyRequest,
    PasswordSetupRequest,
    PasswordSetupValidateRequest,
    PasswordSetupValidateResponse,
)
from src.schemas.my import MyClientResponse
from src.usecases.callcheck_login import (
    CallcheckUnavailableError,
    initiate_auth_call,
    poll_auth_call_status,
)
from src.usecases.client_login import set_client_session_cookie
from src.usecases.otp_login import (
    InvalidOtpError,
    OtpTransportUnavailableError,
    request_otp_code,
    verify_otp_login,
)
from src.usecases.password_setup import (
    PasswordLinkInvalidError,
    set_password_by_link,
    validate_password_link,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(tags=["auth"])


async def _build_me_response(
    db_session: AsyncSession, authed: AuthedUser
) -> AuthMeResponse:
    """Assemble ``{user, permissions, master?}`` for the principal.

    ``AuthedUser`` (the guard principal) deliberately carries no email and
    no master profile — those are display concerns of this router, fetched
    with one user ⟕ staff query. A linked card yields its name/avatar
    snapshot **regardless of the card's archive flag** (GH #262 Display
    rule, spec §4 — one's own name never blanks); no card at all resolves
    to ``master=None``: the sidebar then falls back to the phone (§4.5).
    """
    row = (
        await db_session.execute(
            select(User.email, Staff.first_name, Staff.last_name, Staff.avatar_url)
            # #611: the identity link lives on the card (staff.user_id,
            # unique) — users.staff_id is gone; same card, same snapshot.
            .outerjoin(Staff, Staff.user_id == User.id)
            .where(User.id == authed.id)
        )
    ).one_or_none()

    email = row.email if row is not None else None
    # GH #262 Display rule (spec §4): the snapshot reads the linked card's
    # name/avatar **regardless of its archive flag** — one's own name never
    # blanks (archived people keep the sidebar identity until the card
    # itself is deleted).
    master = (
        MasterSnapshot(
            first_name=row.first_name,
            last_name=row.last_name,
            avatar_url=row.avatar_url,
        )
        if row is not None and row.first_name is not None
        else None
    )

    return AuthMeResponse(
        user=AuthUser(
            id=authed.id,
            phone=authed.phone,
            role=authed.role,
            master_id=authed.staff_id,
            email=email,
        ),
        permissions=sorted(authed.permissions),
        master=master,
    )


@router.post("/login", response_model=AuthMeResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db_session: SessionDep,
) -> AuthMeResponse:
    """Verify phone + password; create a session and set the cookie."""
    client_ip = request.client.host if request.client else "unknown"
    presented_token = request.cookies.get(SESSION_COOKIE)

    auth_service = get_auth_service()
    authed, token = await auth_service.login(
        db_session,
        phone=payload.phone,
        password=payload.password,
        client_ip=client_ip,
        presented_token=presented_token,
    )

    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=int(ABSOLUTE_CAP.total_seconds()),
        httponly=True,
        samesite="lax",
        secure=settings.ENV == "production",
        path="/",
    )
    return await _build_me_response(db_session, authed)


@router.post("/logout", status_code=204)
async def logout(request: Request, db_session: SessionDep) -> Response:
    """Delete the presented session row(s) and clear the cookie. Idempotent.

    #499 (spec §4.2): the ONE logout for both session kinds — whichever
    cookie is presented, that session is revoked (both cookies → both
    rows die); a client-only logout never touches the staff session.
    Both cookies are always cleared client-side: a browser holding one
    kind has nothing left to keep, and clearing a cookie that was never
    set is a no-op. No cookie at all → still 204 (spec §3.6).
    """
    auth_service = get_auth_service()
    for cookie_name in (CLIENT_SESSION_COOKIE, SESSION_COOKIE):
        token = request.cookies.get(cookie_name)
        if token is not None:
            await auth_service.logout(db_session, token)

    resp = Response(status_code=204)
    resp.delete_cookie(key=CLIENT_SESSION_COOKIE, path="/")
    resp.delete_cookie(key=SESSION_COOKIE, path="/")
    return resp


@router.get("/methods", response_model=list[AuthMethodResponse])
async def auth_methods() -> list[AuthMethodResponse]:
    """The client-auth method registry — honest availability (#593 §Реестр).

    PUBLIC_ROUTE (read-only, no credentials — nothing to forge). The
    single source the frontend picker builds from: ``available`` = the
    method's transport RESOLVER returned an object, never «the env var
    is non-empty» — an off, environment-gated (``dev`` outside
    development) or misconfigured (unknown selector) transport is
    honestly unavailable, so the picker never offers a method whose
    endpoints would 503. ``sms_otp`` — the #499/#586 OTP seam; ``call``
    — the #593 callcheck seam. Future methods (Telegram/Max) join this
    list with their own resolvers.
    """
    return [
        AuthMethodResponse(id="sms_otp", available=get_otp_transport() is not None),
        AuthMethodResponse(id="call", available=get_callcheck_transport() is not None),
    ]


@router.post(
    "/change-password",
    status_code=204,
    dependencies=[Depends(require_session), Depends(verify_fetch_metadata)],
)
async def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    db_session: SessionDep,
    authed: AuthedUser = Depends(require_session),
) -> Response:
    """Verify the current password; set the new one; revoke other sessions.

    Session-guarded (NOT a PUBLIC_ROUTE — #262 §4). 401
    ``AUTH_INVALID_CREDENTIALS`` on a wrong current password (timing
    parity via the login DUMMY_HASH pattern), 422 ``PASSWORD_POLICY``
    when the new one breaches the shared policy; 204 keeps the CURRENT
    session and deletes every other row of the user (D6).
    """
    try:
        await get_auth_service().change_password(
            db_session,
            user=authed,
            current_password=payload.current_password,
            new_password=payload.new_password,
            current_token=request.cookies.get(SESSION_COOKIE, ""),
        )
    except PasswordPolicyError as exc:
        raise HTTPException(
            status_code=422,
            detail=ErrorDetail(
                code=ErrorCode.PASSWORD_POLICY,
                message=str(exc),
            ).model_dump(),
        ) from exc
    return Response(status_code=204)


# ─── public password setup (#348, spec §4/§5/§7) ──────────────────────────────


def _client_ip(request: Request) -> str:
    """The §3.4 per-IP counter identity for the anonymous setup routes."""
    return request.client.host if request.client else "unknown"


def _link_invalid() -> HTTPException:
    """422 — the ONE answer for unknown / expired / used / inactive."""
    return HTTPException(
        status_code=422,
        detail=ErrorDetail(
            code=ErrorCode.PASSWORD_LINK_INVALID,
            message="Ссылка недействительна или истекла",
        ).model_dump(),
    )


@router.post(
    "/password-setup/validate",
    response_model=PasswordSetupValidateResponse,
)
async def password_setup_validate(
    payload: PasswordSetupValidateRequest,
    request: Request,
    db_session: SessionDep,
) -> PasswordSetupValidateResponse:
    """Probe a setup link anonymously — 200 ``{"ok": true}`` / 422.

    The frontend's screen chooser (spec §6): ``ok=true`` → the password
    form, 422 → «Ссылка недействительна или истекла». One answer for
    unknown / expired / used / inactive-account tokens — the endpoint
    must not let anyone enumerate link states. Invalid-token attempts
    feed the shared per-IP failure counter (§3.4 extension, same
    15-min window as login).
    """
    lock = ip_failure_gate(_client_ip(request))
    if lock is not None:
        raise lock

    if not await validate_password_link(db_session, raw_token=payload.token):
        raise register_ip_failure(_client_ip(request)) or _link_invalid()
    return PasswordSetupValidateResponse(ok=True)


@router.post("/password-setup", status_code=204)
async def password_setup(
    payload: PasswordSetupRequest,
    request: Request,
    db_session: SessionDep,
) -> Response:
    """Consume a one-time link and set the account password → 204.

    The authority is the token itself (spec §7 — 256-bit, brute force
    is unrealistic; no other public surface appears). Delegates to the
    Task 2 scenario (policy BEFORE the transaction — the Argon2 hash
    is the fixed cost every path pays, timing parity; conditional
    consume, full ladder reset, session revocation — S8). Error
    contract: a policy failure answers 422 ``PASSWORD_POLICY`` (the
    answer is token-independent — it never reveals or touches the
    link, and does not feed the IP counter); an invalid token answers
    the single 422 ``PASSWORD_LINK_INVALID`` and counts on the shared
    per-IP failure counter (§3.4 extension — the only answer that
    reveals «token invalid» is also the counted one).
    """
    lock = ip_failure_gate(_client_ip(request))
    if lock is not None:
        raise lock

    try:
        await set_password_by_link(
            db_session=db_session,
            raw_token=payload.token,
            password=payload.password,
        )
    except PasswordPolicyError as exc:
        raise HTTPException(
            status_code=422,
            detail=ErrorDetail(
                code=ErrorCode.PASSWORD_POLICY,
                message=str(exc),
            ).model_dump(),
        ) from exc
    except PasswordLinkInvalidError as exc:
        raise register_ip_failure(_client_ip(request)) or _link_invalid() from exc
    return Response(status_code=204)


# ─── client OTP pair (#499, spec §4.2) ────────────────────────────────────────


def _phone_invalid(message: str) -> HTTPException:
    """422 ``PHONE_INVALID`` — the shared account-phone domain rule."""
    return HTTPException(
        status_code=422,
        detail=ErrorDetail(
            code=ErrorCode.PHONE_INVALID,
            message=message,
        ).model_dump(),
    )


def _transport_unavailable() -> HTTPException:
    """503 — no OTP transport configured (fail-closed, §4.2)."""
    return HTTPException(
        status_code=503,
        detail=ErrorDetail(
            code=ErrorCode.NOTIFICATION_TRANSPORT_UNAVAILABLE,
            message="Вход временно недоступен",
        ).model_dump(),
    )


def _invalid_otp() -> HTTPException:
    """401 — the ONE answer for wrong/expired/unknown/replayed codes."""
    return HTTPException(
        status_code=401,
        detail=ErrorDetail(
            code=ErrorCode.AUTH_INVALID_CREDENTIALS,
            message=InvalidOtpError.MESSAGE,
        ).model_dump(),
    )


@router.post(
    "/otp/request",
    status_code=202,
    response_model=OtpRequestResponse,
    response_model_exclude_none=True,
    dependencies=[Depends(verify_origin)],
)
async def otp_request(
    payload: OtpRequestRequest,
    request: Request,
    db_session: SessionDep,
) -> OtpRequestResponse:
    """Request a phone-verification code — ALWAYS 202 on a valid number.

    PUBLIC_ROUTE + Origin-vs-CORS line (#499 §4.2). Domain phone
    validation (422 ``PHONE_INVALID``); without a configured transport
    the endpoint is fail-closed 503 ``NOTIFICATION_TRANSPORT_UNAVAILABLE`` in
    EVERY environment (the code is neither written nor counted); an
    INACTIVE account's phone is silently skipped (#611: the only silent
    class — active staff and client-only phones receive a code, the
    shared-account client persona). The 202 is byte-identical for skip
    and send — no enumeration oracle. ``dev_code`` appears only when the
    dev transport handled the send (exact ``ENV=development``).
    """
    try:
        phone = validate_phone(payload.phone)
    except PhoneInvalidError as exc:
        raise _phone_invalid(str(exc)) from exc

    try:
        code = await request_otp_code(
            db_session,
            phone=phone,
            client_ip=_client_ip(request),
        )
    except OtpTransportUnavailableError as exc:
        raise _transport_unavailable() from exc

    if code is None:  # the silent inactive-account skip — indistinguishable 202
        return OtpRequestResponse()
    # #611: the code is surfaced ONLY under the dev transport — a working
    # production channel must never leak the raw code through the API.
    return OtpRequestResponse(dev_code=code if dev_code_enabled() else None)


@router.post(
    "/otp/verify",
    response_model=MyClientResponse,
    dependencies=[Depends(verify_origin)],
)
async def otp_verify(
    payload: OtpVerifyRequest,
    request: Request,
    response: Response,
    db_session: SessionDep,
) -> MyClientResponse:
    """Verify the code → find-or-create the client account → client session.

    PUBLIC_ROUTE + Origin-vs-CORS line (#499 §4.2). The Task 2 verify
    (HMAC + TTL + attempt gates) absorbs the code ATOMICALLY with the
    §3 account flow (card find-or-create by exact phone — active cards,
    first active on duplicates; ``UserSettings`` in the same
    transaction; ``phone_is_confirmed=true``; concurrent verify on one
    new phone is idempotent) and the session row — one commit. The
    presented ``memo_client_session`` cookie rides along (#771): a
    login onto a DIFFERENT account revokes that device's old session
    in the same commit. Success sets the ``memo_client_session``
    cookie (the login attributes, the #499 name) and answers
    ``{phone, name}``; any code refusal is the single 401 (429 when a
    gate tripped).
    """
    try:
        phone = validate_phone(payload.phone)
    except PhoneInvalidError as exc:
        raise _phone_invalid(str(exc)) from exc

    try:
        user, token = await verify_otp_login(
            db_session,
            phone=phone,
            code=payload.code,
            client_ip=_client_ip(request),
            presented_token=request.cookies.get(CLIENT_SESSION_COOKIE),
        )
    except InvalidOtpError as exc:
        raise _invalid_otp() from exc

    set_client_session_cookie(response, token)

    # The name comes from the account's OWN card regardless of its
    # archive flag (the /my/client rule — the owner is the account, the
    # card is data). #611: the link lives on the card
    # (``clients.user_id``) for BOTH flow branches — a reused account
    # keeps its own card, a fresh account got one bound — and an
    # account without a card answers ``name=None``. #759 §2: the «Гость»
    # stub reads as null here too — the fresh-card verify no longer
    # calls its owner a system word (the rule lives in
    # ``self_reported_name``, applied by every MyClientResponse producer).
    name: str | None = (
        await db_session.execute(
            select(Client.name).where(Client.user_id == user.id)
        )
    ).scalar_one_or_none()
    return MyClientResponse(phone=user.phone, name=self_reported_name(name))


@router.post(
    "/call/initiate",
    status_code=202,
    response_model=AuthCallInitiateResponse,
    response_model_exclude_none=True,
    dependencies=[Depends(verify_origin)],
)
async def call_initiate(
    payload: AuthCallInitiateRequest,
    request: Request,
    db_session: SessionDep,
) -> AuthCallInitiateResponse:
    """Start a verification-by-call check — ALWAYS 202 on a valid number.

    PUBLIC_ROUTE + Origin-vs-CORS line (#593 §Эндпоинты, the OTP-route
    posture). The phone must be the STRICT canonical E.164 of a valid
    number of one of the 9 dictionary countries (#649 — the mirror of
    ``countries.ts``; RU and KZ share the ``+7`` calling code, so the
    ISO region is derived from the number itself) — anything else
    answers 422 ``PHONE_INVALID`` BEFORE the gates and the provider (a
    typo must not hide behind a 503). The SAME 422 ``PHONE_INVALID``
    answers a PROVIDER refusal on a concrete number (the sms.ru ``add``
    202 «номер указан неверно», #649): the number passed validation,
    the round-trip was paid — the usecase charges the per-IP budget
    for it like a failed attempt, and the client sees the existing
    initiate error screen. A staff phone is silently skipped
    (the shared ``otp/request`` predicate — the 202 body is the empty
    object, no check exists, no enumeration oracle). Without a
    configured transport — or on ANY other provider failure — the
    endpoint is fail-closed 503 ``NOTIFICATION_TRANSPORT_UNAVAILABLE``:
    nothing is written, no budget is spent. Success answers the RAW
    one-time ``handle`` (only its digest is persisted) and the ``call``
    block whose ``phone`` is the SERVICE number, strictly ``+7…`` (some
    operators reject the plus-less form, especially from abroad; the
    service number never goes multi-country — only the client's own
    phone did, #649).
    """
    try:
        phone = validate_canonical_phone(payload.phone)
    except PhoneInvalidError as exc:
        raise _phone_invalid(str(exc)) from exc

    client_ip = _client_ip(request)
    try:
        initiation = await initiate_auth_call(
            db_session,
            phone=phone,
            client_ip=client_ip,
        )
    except CallcheckPhoneRejectedError as exc:
        # #649: the provider refused THIS number («номер указан
        # неверно») after it passed validation — the SAME client error
        # screen as the validation 422 (the refusal was already charged
        # to the per-IP budget by the usecase).
        raise _phone_invalid("Номер указан неверно") from exc
    except (CallcheckUnavailableError, CallcheckProviderError) as exc:
        # GH #650 §5.3: the «availability» capture at the mapping point —
        # the same event class for both causes (no transport / provider
        # failure). Impersonal arguments only; no gate tag here (the
        # router cannot know whether a gate tripped — the gates capture
        # their own refusals).
        capture_callcheck_unavailable(cast("str", mask_phone(phone)), hash_ip(client_ip))
        raise _transport_unavailable() from exc

    if initiation is None:  # the silent staff skip — indistinguishable 202
        return AuthCallInitiateResponse()
    return AuthCallInitiateResponse(
        handle=initiation.handle,
        call=AuthCallInfo(
            phone=initiation.call_phone,
            pretty=pretty_phone(initiation.call_phone),
            expires_at=initiation.expires_at,
        ),
    )


@router.post(
    "/call/status",
    response_model=AuthCallStatusResponse,
    dependencies=[Depends(verify_origin)],
)
async def call_status(
    payload: AuthCallStatusRequest,
    request: Request,
    response: Response,
    db_session: SessionDep,
) -> AuthCallStatusResponse:
    """Poll the check by its one-time handle → waiting / confirmed / expired.

    PUBLIC_ROUTE + Origin-vs-CORS line (#593 §Эндпоинты, the OTP-route
    posture). An invalid, replaced or CONSUMED handle answers the
    indistinguishable 404 — the endpoint never discloses which checks
    exist. The provider is asked FIRST (debounced 3 s per phone; any
    provider failure is a soft ``waiting`` — no state change, no
    journal row), the local window closes a check only when the
    provider did not confirm it: a late call is confirmed until the
    purge margin. ``confirmed`` is the atomic consume + the SHARED
    client-login finalizer (find-or-create, ``phone_is_confirmed``,
    NO rotation — save the #771 device handover: a presented foreign
    session dies in the same commit) in ONE transaction — parallel
    polls of one handle yield exactly one session, the losers see 404;
    the cookie is set AFTER the commit, only on this answer. No
    numeric gate: the volume is bounded by the window and the debounce.
    """
    poll = await poll_auth_call_status(
        db_session,
        handle=payload.handle,
        client_ip=_client_ip(request),
        presented_token=request.cookies.get(CLIENT_SESSION_COOKIE),
    )
    if poll is None:
        raise HTTPException(status_code=404)

    if poll.token is not None:
        set_client_session_cookie(response, poll.token)
    return AuthCallStatusResponse(status=poll.status.value)


@router.post(
    "/call/dev-done",
    status_code=204,
    dependencies=[Depends(verify_origin)],
)
async def call_dev_done(
    payload: AuthCallDevDoneRequest,
    request: Request,
    db_session: SessionDep,
) -> Response:
    """The dev imitation of the client's call (the ``dev_code`` analog).

    PUBLIC_ROUTE + Origin-vs-CORS line. The route is gated by the
    RESOLVER — the double gate of ``dev_code`` evaluated per request
    (settings resolve at call time): unless
    ``get_callcheck_transport()`` returns the DEV transport
    (``CALLCHECK_TRANSPORT=dev`` AND the exact ``ENV == "development"``
    — the ENV default IS development, so one ENV gate is not enough),
    the answer is the indistinguishable 404. On the dev transport the
    check resolved by the handle is flipped to confirmed ON the
    resolved singleton — the imitation lives in the transport, never
    behind a separate flag; the next status poll confirms and
    finalizes through the ordinary flow.
    """
    transport = get_callcheck_transport()
    if not isinstance(transport, DevCallcheckProvider):
        raise HTTPException(status_code=404)

    row = await get_callcheck_store().find_by_handle(db_session, payload.handle)
    if row is None:
        raise HTTPException(status_code=404)

    transport.dev_done(row.provider_check_id)
    return Response(status_code=204)
