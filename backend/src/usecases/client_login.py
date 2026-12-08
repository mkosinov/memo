"""The shared client-login finalizer (#593 Task 4, spec §Финализация).

Extracted verbatim-in-behavior from the OTP verify flow (before #593 the
cookie-time account flow lived inline in :mod:`src.usecases.otp_login`):
one helper, two (and later more) confirmation methods — ``otp/verify``
(#499/#586) and ``call/status`` (#593) both end here.

The finalizer contract (spec §Финализация):

- **find-or-create the client account by phone** — reuse the ACTIVE
  account for the exact unique phone, whatever its role (#611: a staff
  holder re-enters as the client persona — only ``phone_is_confirmed``
  is stamped), or create ``user(role=NULL, phone)`` + the client card
  (active-only exact-phone find-or-create, first active on duplicates,
  linked via ``clients.user_id`` — a card held by another user is never
  stolen) + the ``UserSettings`` defaults row (GH #319 — same
  transaction), and stamp ``phone_is_confirmed = true`` (idempotent);
- **the session row** joins the CALLER's transaction — for ``call/status``
  that is what makes the consume atomic with the finalization;
- **NO rotation** (owner decision 2026-11-11): previously issued client
  sessions are NEVER revoked here — parallel sessions live, gashing is
  only the explicit logout. Contrast: staff ``auth/login`` rotates.
  #771 carves the ONE exception: a client session PRESENTED by this
  device (the ``memo_client_session`` cookie) dies when the login
  confirms a DIFFERENT account (``presented_token``) — the device's own
  handover, atomic with the new session's insert; the old account's
  other devices keep their sessions;
- **no commit** — the caller owns the transaction boundary
  (``verify_otp_login`` / the callcheck consume commit when their atomic
  unit completes); the router sets the cookie only AFTER that commit
  (:func:`set_client_session_cookie` — the ONE ``memo_client_session``
  recipe, the #499 attributes).

The concurrent same-phone insert (a rare cross-method race: an OTP verify
and a call confirm in the same instant) loses the unique-``users.phone``
race — or the SQLite WAL write-lock upgrade («database is locked») —
inside a SAVEPOINT: the loser drops the conflict (full transaction
rollback in the locked shape — the snapshot is unsalvageable), re-reads
the winner's account, resolves the card own-first (same card), and mints
its own session. The outer transaction (the caller's atomic
consume/absorb) survives untouched in the unique-conflict shape, and the
in-process per-phone lock (``_PHONE_LOGIN_LOCKS`` — single-process
deployment) keeps the two confirms from racing in the first place: both
methods end with their own session, exactly one account row, one bound
card. (The pre-#593 code rolled the WHOLE session back and then
resurrected the OTP-code delete; the savepoint reaches the same end
state — the code stays consumed, one account — without caller-specific
surgery.)

Spec: docs/specs/2026-11-11-auth-callcheck-design.md §Финализация
Domain rules: docs/domain-rules/auth.md («Клиентская аутентификация (#499)»,
«Методы авторизации клиента (#593)» — сессии без ротации)
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, OperationalError

from src.auth.permissions import CLIENT_SESSION_COOKIE
from src.auth.session import ABSOLUTE_CAP, Session, SessionAudience, new_session
from src.core.config import settings
from src.domain.client_names import CLIENT_STUB_NAME
from src.events.emitter import mark_changed
from src.models.client import Client
from src.models.user import User
from src.services.client import get_client_service
from src.services.user_settings import UserSettingsService
from src.util.utc import utc_now

if TYPE_CHECKING:
    from fastapi import Response
    from sqlalchemy.ext.asyncio import AsyncSession

__all__ = [
    "finalize_client_login",
    "find_or_create_client_user",
    "set_client_session_cookie",
]

# #611 Task 3: in-process per-phone serialization of the find-or-create
# section. The deployment is ONE uvicorn process on ONE SQLite file, so
# two parallel confirmations of the same phone serialize HERE instead of
# colliding at the ``users.phone`` unique index. The DB constraints stay
# the hard guard (multi-process would defeat the lock) and the insert-
# conflict corridor below still exists for the residual cross-connection
# interleaving (the lock is released before the caller's commit). One
# lock object per phone ever seen — a few hundred bytes each; phones are
# finite in practice.
_PHONE_LOGIN_LOCKS: dict[str, asyncio.Lock] = {}


def _phone_login_lock(phone: str) -> asyncio.Lock:
    """The per-phone lock instance — created on first use, never removed
    (removal would let two tasks hold different locks for one phone)."""
    lock = _PHONE_LOGIN_LOCKS.get(phone)
    if lock is None:
        lock = _PHONE_LOGIN_LOCKS.setdefault(phone, asyncio.Lock())
    return lock


async def _reuse_client_user(
    db_session: AsyncSession,
    phone: str,
) -> User | None:
    """The ACTIVE account for this exact phone — ANY role (#611).

    Phone is UNIQUE, so the hit is at most one row. The lookup is
    deliberately role-agnostic: an active staff account (admin/master)
    re-enters onto its OWN row as the client persona and a client-only
    (role NULL) account re-enters the same way. On a hit ONLY
    ``phone_is_confirmed`` is stamped (#499 §3, idempotent) — the role,
    ``password_hash``, settings rows and any live staff session are
    untouched. An inactive (archived) row is invisible: the request-side
    predicate never issues its phone a code in the first place.
    """
    user = (
        await db_session.execute(
            select(User).where(
                User.phone == phone,
                User.is_active == True,  # noqa: E712
            )
        )
    ).scalar_one_or_none()
    if user is not None:
        user.phone_is_confirmed = True
    return user


async def _link_card_without_stealing(
    db_session: AsyncSession,
    user: User,
    phone: str,
    card: Client,
) -> None:
    """Link ``card`` to ``user`` — or fall back to a fresh card (#611).

    The one link column is ``clients.user_id``. A card already held by
    ANOTHER user keeps its link — this user gets a fresh card instead
    (the phone lookup cannot serve two owners; the UNIQUE index would
    reject the steal anyway).
    """
    if card.user_id is not None and card.user_id != user.id:
        card = Client(phone=phone, name=CLIENT_STUB_NAME, channel="whatsapp")
        db_session.add(card)
        await db_session.flush()
        mark_changed("clients")
    card.user_id = user.id


async def _bind_client_card(
    db_session: AsyncSession,
    user: User,
    phone: str,
) -> None:
    """Own-card priority for the reused account (#611).

    A user that ALREADY owns a card (``clients.user_id == user.id``)
    keeps it — no phone lookup, no new card, no writes beyond the
    re-confirmed flag. Only a card-less user picks the phone's active
    card up (find-or-create) and gets it linked.
    """
    own = (
        await db_session.execute(
            select(Client).where(Client.user_id == user.id).limit(1)
        )
    ).scalar_one_or_none()
    if own is not None:
        return
    card = await get_client_service().get_or_create_active_by_phone(db_session, phone)
    await _link_card_without_stealing(db_session, user, phone, card)


async def _create_client_user(
    db_session: AsyncSession,
    phone: str,
) -> User:
    """#499 §3: card + passwordless client account + settings, atomically.

    The card comes from the active-only exact-phone find-or-create
    (duplicates → first active under the stable sort) and is linked via
    ``card.user_id`` — a card already held by another user is never
    stolen (a fresh card is created instead). The account is client-only
    ``role=NULL`` (#611 — the client persona is the absence of a staff
    role), ``password_hash=NULL`` (the invariant — client accounts never
    hold a password), confirmed. The whole create runs inside a
    SAVEPOINT: a concurrent confirm of the same new phone wins the
    unique ``users.phone`` — the savepoint rolls back ONLY this insert
    block (the caller's transaction — an OTP-code absorption or a
    callcheck consume — stays intact), the winner's account is re-read
    and returned (the idempotent-login rule); the loser then proceeds to
    issue its own client session on the winner's account.
    """
    try:
        async with db_session.begin_nested():
            card = await get_client_service().get_or_create_active_by_phone(db_session, phone)
            user = User(
                phone=phone,
                role=None,
                phone_is_confirmed=True,
            )
            db_session.add(user)
            await db_session.flush()  # materializes user.id (the create_row pattern)

            await _link_card_without_stealing(db_session, user, phone, card)

            # GH #319: the guaranteed child row in the SAME transaction —
            # after the user flush, so the FK target exists (the
            # create_user order).
            await UserSettingsService.insert_defaults(db_session, user.id)
    except IntegrityError:
        pass  # the loser corridor below (savepoint rolled back by the CM)
    except OperationalError as exc:
        # #611: the WAL write-lock shape — the loser's read snapshot
        # predates the winner's commit, so the INSERT upgrade fails with
        # SQLITE_BUSY[_SNAPSHOT] («database is locked»), which
        # ``busy_timeout`` does not retry. SQLite prescribes a FULL
        # rollback for it (the transaction's snapshot is unsalvageable —
        # a savepoint-only rollback would keep hiding the winner), so
        # the outer transaction is dropped here before the re-read. The
        # production callers cannot carry their own writes into this
        # branch: SQLite has a single writer, so a caller that already
        # absorbed/consumed (OTP verify, call confirm) holds the write
        # lock — its competitor never gets this far.
        if "database is locked" not in str(exc).lower():
            raise
        await db_session.rollback()
    else:
        return user
    # ── the loser corridor (both failure shapes) ──
    # Re-read the winner's account and resolve the card the way the
    # winner did — own card first, else bind per the #611 rule — so
    # ``finalize_client_login`` issues the client session on the SAME
    # card. The unique constraints guarantee the row is there.
    winner = (
        await db_session.execute(
            select(User).where(
                User.phone == phone,
                User.is_active == True,  # noqa: E712
            )
        )
    ).scalar_one()
    await _bind_client_card(db_session, winner, phone)
    return winner


async def find_or_create_client_user(
    db_session: AsyncSession,
    phone: str,
) -> User:
    """The §3 account flow alone: reuse-or-create, confirmed.

    Shared by every confirmation method; safe to call repeatedly
    (idempotent at the account level). The reuse branch honors the
    own-card priority (#611): an existing account without a card picks
    the phone's active card up and links it; a card-owner keeps its own.

    The whole section is serialized per phone (#611 — see
    ``_PHONE_LOGIN_LOCKS``): on the single-process deployment two
    parallel confirmations of the same phone take the find-or-create
    turn by turn; the DB constraints and the insert-conflict corridor in
    ``_create_client_user`` remain the hard guards.
    """
    async with _phone_login_lock(phone):
        user = await _reuse_client_user(db_session, phone)
        if user is not None:
            await _bind_client_card(db_session, user, phone)
            return user
        return await _create_client_user(db_session, phone)


async def _revoke_presented_foreign_session(
    db_session: AsyncSession,
    presented_token: str | None,
    user_id: str,
) -> None:
    """#771: a login onto ANOTHER account kills THIS device's old session.

    The ``memo_client_session`` cookie the request presented IS the
    device's current session. When its row resolves to a LIVE
    CLIENT-audience session of a DIFFERENT user than the one just
    confirmed, that row is deleted — INSIDE the caller's transaction,
    so the handover (old session gone + new session created) is one
    commit. The owner decision 08.12 (issue #771): «при успешной новой
    авторизации предыдущая сессия logout», the fork: ONLY the session
    on the device where the new number was confirmed — the old
    account's other devices keep theirs. No cookie, garbage, an
    already-expired row (dead for the guards anyway — «истекла» behaves
    as before) or the SAME user's session (the no-rotation rule) →
    untouched. A STAFF-audience row never matches the audience filter —
    a client-cookie re-login never touches a staff device.
    """
    if not presented_token:
        return
    row = (
        await db_session.execute(
            select(Session).where(
                Session.token == presented_token,
                Session.audience == SessionAudience.CLIENT,
            )
        )
    ).scalar_one_or_none()
    if row is None or row.user_id == user_id:
        return
    now = utc_now()
    if now >= row.idle_deadline or now >= row.absolute_deadline:
        return
    await db_session.delete(row)


async def finalize_client_login(
    db_session: AsyncSession,
    *,
    phone: str,
    presented_token: str | None = None,
) -> tuple[User, str]:
    """The §Финализация finalizer: account flow + the session row.

    Runs INSIDE the caller's transaction and does NOT commit: the caller's
    atomic unit (code absorption / handle consume) and the finalization
    are one commit. Does NOT rotate previously issued client sessions of
    the user (the owner's no-rotation decision) — EXCEPT the #771 device
    handover: a presented foreign session dies in this same transaction
    (:func:`_revoke_presented_foreign_session`).
    Returns ``(user, token)``; set the cookie with
    :func:`set_client_session_cookie` AFTER the caller's commit.
    """
    user = await find_or_create_client_user(db_session, phone)
    await _revoke_presented_foreign_session(db_session, presented_token, user.id)
    # #611: the client-login finalizer issues a CLIENT-audience session
    # (OTP verify and call confirm converge here — the single issuance
    # site for the client persona).
    session = new_session(user.id, SessionAudience.CLIENT)
    db_session.add(session)
    return user, session.token


def set_client_session_cookie(response: Response, token: str) -> None:
    """Set ``memo_client_session`` — the ONE cookie recipe (the #499 login
    attributes: HttpOnly, SameSite=Lax, Path=/, Max-Age = the absolute
    cap; ``Secure`` iff production). Both login methods end here, so the
    two cookies are byte-identical in shape."""
    response.set_cookie(
        key=CLIENT_SESSION_COOKIE,
        value=token,
        max_age=int(ABSOLUTE_CAP.total_seconds()),
        httponly=True,
        samesite="lax",
        secure=settings.ENV == "production",
        path="/",
    )
