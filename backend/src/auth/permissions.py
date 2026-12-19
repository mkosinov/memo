"""Role → permission matrix and pure permission helpers — GH #247 §3.5.

Roles & permissions live in code (no DB-driven RBAC): one matrix keyed by
``UserRole`` values, permissions are ``<entity>:read`` / ``<entity>:write``.
Admin holds the single literal ``"*"``. The matcher is exactly
``"*" in perms or perm in perms`` — no ``entity:*`` wildcard tier, no
server-side expansion (G1b simplification).

``require_session`` / ``require_permission`` — the FastAPI dependencies T7
staples onto every guarded router (spec §3.5): the former resolves the
``memo_staff_session`` cookie via ``AuthService`` and yields the
``AuthedUser``,
the latter layers the permission matcher on top. ``get_auth_service`` is
imported lazily inside ``require_session`` — ``service.py`` imports this
module, so a module-level import would be circular.

Spec: docs/specs/2026-09-08-auth-design.md §3.5
Domain rules: docs/domain-rules/auth.md (Roles & Permissions)
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from fastapi import Depends, HTTPException
from sqlalchemy import select

# ``Request`` MUST stay a runtime import (not TYPE_CHECKING): FastAPI
# resolves dependency signatures via get_type_hints at registration time.
from starlette.requests import Request  # noqa: TC002 — runtime FastAPI DI hints

from src.auth.session import SessionAudience
from src.core.config import settings
from src.db import db_manager
from src.errors import ErrorCode, ErrorDetail
from src.models.enums import UserRole
from src.models.master import Master
from src.models.user import User

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

# Canonical token list (spec §3.5 + GH #263 T1 delta). The #263 master
# gains payments:write / photos:write / clients:write — the per-master
# SCOPE (src/auth/scope.py, D5/D6/D7) cuts these down to «own»/create-only
# at the router layer; clients:write is create-only by router guards.
# No materials, no management writes. Admin = everything.
ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    UserRole.ADMIN.value: frozenset({"*"}),
    UserRole.MASTER.value: frozenset({
        "records:read", "records:write",
        "visits:read", "visits:write",
        "visitors:read", "visitors:write",
        "masters:read", "locations:read", "services:read", "tags:read",
        "activities:read", "photos:read", "photos:write",
        "clients:read", "clients:write",
        "payments:read", "payments:write",
    }),
}


def has_permission(perms: frozenset[str] | set[str], perm: str) -> bool:
    """The whole matcher: ``"*"`` grants everything; otherwise exact membership.

    No ``entity:*`` wildcard tier — a token like ``records:*`` matches nothing
    (only the literal ``"*"`` is special).
    """
    return "*" in perms or perm in perms


@dataclass(frozen=True)
class AuthedUser:
    """Authenticated principal injected by the session guards (T5).

    ``permissions`` is the stored role set as-is (admin gets ``{"*"}``; the
    frontend ``can()`` handles the wildcard — spec §3.5).
    """

    id: str
    phone: str
    # #611: ``None`` = a client-only persona (the shared-account model —
    # the client persona is the ABSENCE of a staff role). Carried as-is;
    # an empty string must never leak into audit actors or scope.
    role: str | None
    # GH #266 D10: internal principal renamed master_id → staff_id (the
    # card FK); the login response shape is UNCHANGED (wire keeps
    # master_id until the frontend migrates).
    staff_id: str | None
    permissions: frozenset[str]
    # #611 Task 5.2: the temporary ``client_id`` compat field is GONE —
    # the principal carries the AUDIENCE; the client card is looked up
    # by the inverse link ``Client.user_id == principal.id`` (the single
    # canonical lookup: ``services.my_reads.session_client_id``), reusing
    # the Task-2 guard/resolver contract — no parallel mechanism.
    # #611: the persona the session was opened as ('staff' / 'client') —
    # what the issuer stamped on the row, carried on the principal so
    # the audience guards branch on it. Defaults STAFF so existing
    # staff-principal constructions (tests, callers) stay unchanged.
    audience: SessionAudience = SessionAudience.STAFF


async def verify_fetch_metadata(request: Request) -> None:
    """CSRF secondary line (spec §2.14): reject cross-site browser fetches.

    A browser always sets ``Sec-Fetch-Site`` on requests from fetch/XHR/forms;
    ``cross-site`` means the request originates from another site's page.
    A missing header passes — legacy clients, tools, and tests (the primary
    CSRF line is JSON-only + CORS-with-credentials; this is the second line).
    """

    site = request.headers.get("sec-fetch-site")
    if site == "cross-site":
        raise HTTPException(
            status_code=403,
            detail=ErrorDetail(
                code=ErrorCode.AUTH_FORBIDDEN,
                message="Cross-site request rejected",
            ).model_dump(),
        )


async def verify_origin(request: Request) -> None:
    """Login-CSRF line for the anonymous session-ISSUING routes (#499 §4.2).

    When the browser sends ``Origin`` (cross-origin fetches and all
    modern form posts), it must be in the CORS list — the same list the
    CORS middleware allows credentials for. A mismatch means a foreign
    page is driving the request: 403 before any code work (issuing a
    session must not be available to someone else's page). A missing
    header passes — non-browser clients and same-origin navigations
    (the JSON-only + CORS posture remains the primary line; anonymous
    routes are exempt from ``Sec-Fetch-Site``).
    """
    origin = request.headers.get("origin")
    if origin is None:
        return
    allowed = settings.CORS_ORIGINS
    if "*" not in allowed and origin not in allowed:
        raise HTTPException(
            status_code=403,
            detail=ErrorDetail(
                code=ErrorCode.AUTH_FORBIDDEN,
                message="Cross-origin request rejected",
            ).model_dump(),
        )


# ─── Session dependencies (T5) ─────────────────────────────────────────────────

#: Cookie name carrying the opaque session token (spec §2.2). RENAMED
#: ``memo_session`` → ``memo_staff_session`` (#584 ADR-015, spec §2.6):
#: the cookie pair mirrors the audiences; no prod → no transition.
SESSION_COOKIE = "memo_staff_session"

#: #499 (spec §4.3): client sessions ride the SAME session rows but a
#: SEPARATE cookie name — a client and a staff session coexist in one
#: browser without clobbering each other (site and admin share the API
#: origin). Same attributes as ``memo_staff_session``; only the name
#: differs.
CLIENT_SESSION_COOKIE = "memo_client_session"


def _unauthorized() -> HTTPException:
    """401 — no/expired session on a guarded route (spec §5)."""
    return HTTPException(
        status_code=401,
        detail=ErrorDetail(
            code=ErrorCode.AUTH_UNAUTHORIZED,
            message="Требуется вход в систему",
        ).model_dump(),
    )


def _forbidden() -> HTTPException:
    """403 — authenticated but lacking the required permission (spec §5)."""
    return HTTPException(
        status_code=403,
        detail=ErrorDetail(
            code=ErrorCode.AUTH_FORBIDDEN,
            message="Недостаточно прав",
        ).model_dump(),
    )


async def resolve_authed_pure(
    token: str | None, expected_audience: SessionAudience,
) -> AuthedUser | None:
    """Resolve a session token into an ``AuthedUser`` — no side effects.

    #584 §6: the single resolution core (sliding window, lazy expiry,
    archived-account refusal) — session-cookie lookup only, NO audit
    staging. Resolve and journaling are separate seams: the staging
    wrapper below and the combined whoami guard both build on this
    core, so there is exactly one resolution shape and no drift
    between the consumers.

    #611: the caller states the EXPECTED audience (the guards derive
    it from their cookie name) — a token of the other audience is the
    plain ``None`` (401 AUTH_UNAUTHORIZED) with zero DB writes; the
    check runs inside :meth:`AuthService.resolve` BEFORE the
    expired-row delete and the idle extension.
    """
    if token is None:
        return None
    # Lazy import: src.auth.service imports this module (AuthedUser +
    # ROLE_PERMISSIONS) — a module-level import would be circular.
    from src.auth.service import get_auth_service

    async with db_manager.async_session() as db_session:
        return await get_auth_service().resolve(
            db_session, token, expected_audience
        )


async def resolve_authed(
    token: str | None, expected_audience: SessionAudience
) -> AuthedUser | None:
    """Resolve a session token into an ``AuthedUser`` AND stage the actor.

    The shared resolution for ``require_session`` (strict: raises 401 on
    miss) and, through it, ``get_optional_scope`` (#600: the scope seam
    rides the same ``require_session`` dependency via FastAPI's
    per-request cache — one resolve pair per request, the N+1 guard on
    the activities list keeps it honest). The resolve itself is
    :func:`resolve_authed_pure` above — this wrapper only adds the
    journal seam, so the two can never drift apart. The ``expected_audience``
    passes through untouched: a mismatching token is ``None`` (no staging,
    no writes — the audience check precedes everything).

    GH #344 (spec §4.1): a successful resolve ALSO stages the request's
    audit actor (``user_id`` + ``roles`` contextvar; #584 widened the
    actor record to the role LIST — this classic single-role path stages
    a 1-tuple) — both guard paths flow through here, so the journal
    author is set on every guarded route with zero extra DB hits. The
    author comes only from the server-side session, never from request
    data. No author → the ``@transactional`` audit insertion is skipped
    (seeds/CLI/anonymous are not journaled, spec §12).
    """
    authed = await resolve_authed_pure(token, expected_audience)
    if authed is not None:
        # LAZY import — cycle hazard: a top-level import would form
        # audit → scope → permissions → audit (see the WARNING in
        # src/events/audit.py).
        from src.events.audit import set_actor

        set_actor(user_id=authed.id, roles=[authed.role] if authed.role else [])
    return authed


async def require_session(request: Request) -> AuthedUser:
    """Resolve the ``memo_staff_session`` cookie into an ``AuthedUser``.

    401 ``AUTH_UNAUTHORIZED`` for a missing cookie, unknown token, or an
    expired/archived session — the frontend treats all three as "no
    session" and redirects to login (spec §5).

    #499 (spec §3): deliberately reads only ``memo_staff_session``; #611
    resolves it with the STAFF audience — a client-audience token under
    this cookie is ``None`` (401) before any write.
    """
    authed = await resolve_authed(
        request.cookies.get(SESSION_COOKIE), SessionAudience.STAFF
    )
    if authed is None:
        raise _unauthorized()
    return authed


async def require_client_session(request: Request) -> AuthedUser:
    """Resolve the ``memo_client_session`` cookie into a client principal.

    #499 (spec §3/§4.3): same session rows, same resolve core (sliding
    window, lazy expiry, archived-account refusal) — but ONLY the client
    cookie name is read AND (#611) the expected audience is CLIENT, so a
    staff-audience token copied into the client cookie name does not
    even resolve.

    #611 subtask 3: the ``User.role == client`` barrier is GONE — the
    guard's requirements are exactly what the CLIENT-audience resolve
    enforces: audience=client + an active user + a Client-card link
    (``clients.user_id``, checked inside :meth:`AuthService.resolve`
    before ANY write). A combined account's staff role (admin/master)
    does not block its client persona; a client-only user has
    ``role=None`` and qualifies through its card. Any failure — no
    cookie, unknown/expired row, audience mismatch, no card, archived
    user — is the SAME 401 ``AUTH_UNAUTHORIZED`` as no session at all.
    The staff guards keep their admin/master contract unchanged.
    """
    authed = await resolve_authed(
        request.cookies.get(CLIENT_SESSION_COOKIE), SessionAudience.CLIENT
    )
    if authed is None:
        raise _unauthorized()
    return authed


# ─── #584 (spec §4.1/§6) — combined whoami guard ───────────────────────────────


async def _resolved_staff_roles(staff: AuthedUser) -> tuple[str, ...]:
    """The staff-side role composition for a RESOLVED staff principal (§4.1).

    * ``admin`` — the account role is admin;
    * ``master`` — the account role is master OR the account has a
      master section (``masters.staff_id`` via ``users.staff_id``); both
      entries may appear (an admin with a master section).

    The audience filter is upstream: only a resolved STAFF cookie
    reaches here. A client account under the staff cookie contributes
    nothing — its role matches no staff entry and it carries no staff
    card, hence no master section.
    """
    roles: list[str] = []
    if staff.role == UserRole.ADMIN.value:
        roles.append(UserRole.ADMIN.value)
    if staff.role == UserRole.MASTER.value or await _has_master_section(staff):
        roles.append(UserRole.MASTER.value)
    return tuple(roles)


async def _has_master_section(staff: AuthedUser) -> bool:
    """Does the account's staff card carry a ``masters`` extension row?"""
    if staff.staff_id is None:
        return False
    async with db_manager.async_session() as db_session:
        section = (
            await db_session.execute(
                select(Master.staff_id).where(Master.staff_id == staff.staff_id)
            )
        ).scalar_one_or_none()
    return section is not None


async def _account_email(user_id: str) -> str | None:
    """The primary account's ``email`` column (client accounts carry none)."""
    async with db_manager.async_session() as db_session:
        email = (
            await db_session.execute(
                select(User.email).where(User.id == user_id)
            )
        ).scalar_one_or_none()
    return email


@dataclass(frozen=True)
class WhoamiIdentities:
    """What the combined whoami guard resolved (#584, spec §4.1).

    ``roles`` is the full audience-filtered list, staff-side entries
    first (the staff-first order is the actor's primary-role invariant);
    ``primary`` is the staff account when its cookie resolved, else the
    client account — the single audit-actor and response identity.
    """

    staff: AuthedUser | None
    client: AuthedUser | None
    primary: AuthedUser
    roles: tuple[str, ...]
    email: str | None


async def require_any_session(request: Request) -> WhoamiIdentities:
    """The combined «кто я» guard (#584, spec §4.1/§6) — whoami ONLY.

    Two PURE resolves (``resolve_authed_pure`` — no actor staging inside
    the resolve), each reading only its own cookie name and expecting its
    own audience (#611: staff cookie → STAFF, client cookie → CLIENT —
    a cross-presented token of the other audience is ``None``, not a
    resolve that «contributes nothing»); the role list is composed with
    symmetric audience filters. Empty list → the shared 401.

    Then exactly ONE actor record (decision 2026-11-13): the primary
    account — the staff one when its cookie resolved, else the client
    one — carrying the FULL resolved role list. The losing probe never
    creates its own record.
    """
    staff = await resolve_authed_pure(
        request.cookies.get(SESSION_COOKIE), SessionAudience.STAFF
    )
    client = await resolve_authed_pure(
        request.cookies.get(CLIENT_SESSION_COOKIE), SessionAudience.CLIENT
    )

    staff_side = await _resolved_staff_roles(staff) if staff is not None else ()
    # #611 (spec §3.2): every RESOLVED client principal contributes
    # ``"client"`` — the audience filter is upstream (the resolve already
    # verified audience=client, the active user AND the Client-card link),
    # so ``User.role`` is irrelevant here: a combined account's staff role
    # and a client-only account's NULL role both qualify through their
    # client session.
    client_side = ("client",) if client is not None else ()
    roles = staff_side + client_side
    if not roles:
        raise _unauthorized()

    # Primary account: staff-first (spec §4.1 — the staff account when
    # its cookie resolved, else the client one).
    primary = staff if staff is not None else client
    assert primary is not None  # a non-empty role list implies a resolve

    # LAZY import — same cycle hazard as in resolve_authed above.
    from src.events.audit import set_actor

    set_actor(user_id=primary.id, roles=roles)
    return WhoamiIdentities(
        staff=staff,
        client=client,
        primary=primary,
        roles=roles,
        email=await _account_email(primary.id),
    )


# ─── #584 (spec §4.3) — staff branch guards /my/master + /my/admin ─────────────


async def _require_staff_session(request: Request) -> AuthedUser:
    """Staff-branch session core: resolve the STAFF cookie into a staff
    principal.

    Mirrors :func:`require_client_session` (the twin barrier on the other
    audience): only ``SESSION_COOKIE`` is read, resolved with the STAFF
    audience (#611), AND the resolved role must be a staff role — a
    client token cross-presented under the staff cookie name fails the
    audience match with the SAME 401 ``AUTH_UNAUTHORIZED`` as no cookie
    at all (spec §4.3: «нет валидной куки сотрудника → 401 единым
    конвертом»).
    """
    authed = await resolve_authed(
        request.cookies.get(SESSION_COOKIE), SessionAudience.STAFF
    )
    if authed is None or authed.role not in (
        UserRole.ADMIN.value,
        UserRole.MASTER.value,
    ):
        raise _unauthorized()
    return authed


async def require_admin_branch(
    authed: AuthedUser = Depends(_require_staff_session),
) -> AuthedUser:
    """/my/admin admission: role ``admin`` — exactly the whoami list.

    Spec §4.3: branch admission is IN EXACTLY the whoami composition
    («допуск ветки — в точности состав списка „кто я"») — ``"admin"`` is
    in the staff-side list iff the account role is admin (the audience
    filter already passed in the core above), so the direct role check
    IS the list membership. Valid staff cookie, wrong branch → 403.
    """
    if authed.role != UserRole.ADMIN.value:
        raise _forbidden()
    return authed


async def require_master_branch(
    authed: AuthedUser = Depends(_require_staff_session),
) -> AuthedUser:
    """/my/master admission: role ``master`` OR a master section.

    The whoami composition via the SAME :func:`_has_master_section`
    probe (existence, regardless of ``is_active`` — a distribution-off
    section still qualifies): ``"master"`` enters the whoami list iff
    the role is master or the section exists. The section-less
    role-master keeps the branch; a non-master without a section gets
    403 — including a pure admin («роль master, секции нет» and
    «админ без мастер-секции» both pinned by spec §9).
    """
    if authed.role != UserRole.MASTER.value and not await _has_master_section(
        authed
    ):
        raise _forbidden()
    return authed


async def require_master_data(
    authed: AuthedUser = Depends(_require_staff_session),
) -> AuthedUser:
    """#809 — admission to the master DATA routes (``/my/master/activities``,
    ``/my/master/records``): role ``master`` EXACTLY.

    Deliberately NOT :func:`require_master_branch`: that one (correctly
    for the profile branch) also admits an admin with a master section —
    but the scope layer maps admin to ``master_key=None``, «the whole
    studio», which is exactly what the «only mine» data contract must
    never return. The admin's surface here is the admin interface; an
    admin holding a master section gets 403 ``AUTH_FORBIDDEN`` on the
    data routes (spec 2026-12-18: «допуск на данные-роуты — только роль
    master»). A section-less master still passes the role check — his
    narrowing to the empty scope is the scope layer's job, not the
    guard's.
    """
    if authed.role != UserRole.MASTER.value:
        raise _forbidden()
    return authed


def require_permission(perm: str) -> Callable[..., Awaitable[AuthedUser]]:
    """Dependency factory: ``require_session`` + the permission matcher.

    ``Depends(require_permission("payments:write"))`` — anonymous → 401
    (from the session guard), authenticated-but-unauthorized → 403
    ``AUTH_FORBIDDEN`` (here).
    """
    async def _guard(
        authed: AuthedUser = Depends(require_session),
    ) -> AuthedUser:
        if not has_permission(authed.permissions, perm):
            raise _forbidden()
        return authed

    return _guard


async def require_admin(
    authed: AuthedUser = Depends(require_session),
) -> AuthedUser:
    """Role check beyond the token matrix — admin ONLY.

    Needed where a token master now holds must still not grant a route:
    GH #263 D7 gives master ``clients:write`` as CREATE-ONLY, so the
    client mutation routes (PUT/PATCH/DELETE/archive/restore) are pinned
    to admin here instead of the token (they keep ``clients:write`` too —
    admin passes both).
    """
    if authed.role != UserRole.ADMIN.value:
        raise _forbidden()
    return authed
