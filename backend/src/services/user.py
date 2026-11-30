"""UserService — the ``users`` writing owner (GH #326 Task 1).

Standalone service (``entity_name = "users"``, the ``VisitService`` /
``UserSettingsService`` precedent): every method is a SCENARIO BUILDING
BLOCK — no ``@transactional`` (canon docs/domain-rules/service-layer.md
rule 3), the session arrives as an argument, only ``flush()``; the
usecases layer (``create_user``, ``create_staff`` …) owns the
transaction boundary. ``mark_changed`` fires by fact of change:
unconditionally on a created row, on rowcount for the set-based updates.

Password policy stays inside the CLI-facing operation's scenario
(``usecases/user.py::create_user`` — the dev surface keeps direct
password entry, #348 spec §7); the staff-card account block creates
rows PASSWORDLESS (``password_hash`` NULL — the owner sets it via the
one-time link, #348 spec §4).

The role selection (position template D10, GH #263) moved here from
``StaffService`` as the pure function :func:`resolve_account_role`.
#611: the card→account link lives ON THE CARD (``staff.user_id``, unique
nullable FK — one account per card), so the «by card» operations resolve
the account through that column; the link WRITE itself belongs to the
composing scenario (the users row owner writes no foreign tables —
canon rule 1). Staff is READ here for the #611 holder probe: a phone
held by a foreign staff card never re-links.

GH #319 integration (main): the low-level row ops ``get_by_phone`` /
``create_row`` of the former main-only ``UserService`` are merged into
this single owner class — pure row operations, kept verbatim (NO
``mark_changed`` inside: their publication is owned by the calling
scenario's own accumulator, e.g. ``usecases/user.py::create_user``).
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import select, update

from src.domain.phones import PhoneTakenError, validate_phone
from src.events.emitter import mark_changed
from src.models.enums import UserRole
from src.models.staff import Staff
from src.models.user import User
from src.repositories.generic import BaseRepository, get_base_repository

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.ext.asyncio import AsyncSession

# GH #263 D10 — role template anchored on the FIXED system position ids
# (never on title, D4 #266: titles are freely editable). Seniority:
# admin > master — several anchored positions collapse to the senior one.
_POSITION_ROLE_TEMPLATE: dict[str, UserRole] = {
    "admin": UserRole.ADMIN,
    "master": UserRole.MASTER,
}


def _template_role(position_ids: Sequence[str]) -> UserRole | None:
    """Highest template role among *position_ids* (admin > master).

    ``None`` = none of the anchored positions present — «прочие должности
    роль не трогают». Deliberate edge (D10): a set that LOSES master/admin
    also yields ``None`` → the linked account keeps its current role
    (removal is not a downgrade; roles are manual outside the template).
    """
    roles = [
        _POSITION_ROLE_TEMPLATE[pid]
        for pid in dict.fromkeys(position_ids)
        if pid in _POSITION_ROLE_TEMPLATE
    ]
    if UserRole.ADMIN in roles:
        return UserRole.ADMIN
    if roles:
        return UserRole.MASTER
    return None


def resolve_account_role(
    explicit_role: UserRole | None,
    position_ids: Sequence[str],
    has_master_section: bool,
) -> UserRole:
    """Account role for a staff card — explicit → template → fallback.

    Priority (GH #263 D10, moved verbatim from ``StaffService.create``):

    1. explicit role from the request body (ручная правка) always wins;
    2. otherwise the position template — the highest anchored system
       position (``admin`` > ``master``); custom positions (SMM) never
       influence the role;
    3. no anchored position → the legacy #247 fallback: a master section
       on the card means ``master``, otherwise ``admin``.
    """
    if explicit_role is not None:
        return explicit_role
    template = _template_role(position_ids)
    if template is not None:
        return template
    return UserRole.MASTER if has_master_section else UserRole.ADMIN


class UserService:
    """``users`` owner — scenario building blocks, never commits."""

    # Standalone service (no GenericService ``_model``) — canonical entity
    # name declared explicitly (spec §3.3/§3.4).
    entity_name: str = "users"

    def __init__(self, repository: BaseRepository) -> None:
        """Hold the shared ``BaseRepository`` (stateless, any model)."""
        self._repository: BaseRepository = repository

    # ─── low-level row ops (GH #319, main) ─────────────────────────────
    # Pure row operations — NO mark_changed: publication belongs to the
    # calling scenario's accumulator (``usecases/user.py::create_user``).

    async def get_by_phone(
        self, session: AsyncSession, phone: str
    ) -> User | None:
        """Find a user by phone (ORM row or None)."""
        stmt = select(User).where(User.phone == phone)
        result = await session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_id(
        self, session: AsyncSession, user_id: str
    ) -> User | None:
        """Fetch a users row by PK (ORM row or None).

        Pure row read — NO mark_changed (publication belongs to the
        calling scenario's accumulator). #348 read block for the
        password-link scenarios (existence + is_active probe).
        """
        return await session.get(User, user_id)

    async def get_staff_card_id(
        self, session: AsyncSession, user_id: str
    ) -> str | None:
        """#611: the id of THE staff card linked to the account, or None.

        The response projection ``UserAccountResponse.staff_id`` — the
        identity link lives ON THE CARD (``staff.user_id``, unique
        indexed FK ⇒ at most one row), so the projection is a single
        scalar SELECT by that column; callers project one account per
        request (PATCH /users/{id}) — no per-row query is possible.
        """
        result = await session.execute(
            select(Staff.id).where(Staff.user_id == user_id)
        )
        return result.scalar_one_or_none()

    async def apply_password_reset(
        self,
        db_session: AsyncSession,
        user: User,
        password_hash: str,
    ) -> None:
        """#348 set-by-link block: new hash + the WHOLE ladder reset.

        Writes the pre-hashed password (the scenario hashed BEFORE the
        transaction — Argon2 is slow, the write tx must be short) and
        resets the entire login lockout ladder
        (``failed_login_attempts = 0``, ``lock_level = 0``,
        ``locked_until = NULL``) — including the hard level-3 lock that
        previously only sqladmin could clear (spec §4, canon auth.md).
        Row written = fact of change → ``mark_changed("users")``. Flush,
        no commit — the calling scenario owns the transaction.
        """
        user.password_hash = password_hash
        user.failed_login_attempts = 0
        user.lock_level = 0
        user.locked_until = None
        await db_session.flush()
        mark_changed("users")

    async def create_row(
        self,
        session: AsyncSession,
        *,
        phone: str,
        role: str,
        password_hash: str,
    ) -> User:
        """INSERT a ``users`` row and flush (materializes ``user.id``)."""
        user = User(
            phone=phone,
            role=role,
            password_hash=password_hash,
        )
        session.add(user)
        await session.flush()
        return user

    # ─── staff-account blocks (GH #326 Task 1) ─────────────────────────

    async def create_staff_account(
        self,
        db_session: AsyncSession,
        staff_id: str,
        phone: str,
        role: UserRole,
    ) -> User:
        """Insert OR REUSE the login account behind the staff card.

        #348 (spec §4): a fresh account lands PASSWORDLESS —
        ``password_hash`` NULL, the owner sets it later via the one-time
        setup link. #611 («одна учётка, две персоны»): a User with the
        same exact unique phone is REUSED, not duplicated —

        * a client-only user (``role`` NULL — the Task 3 client-login
          shape) gains the staff role in place; ``password_hash``,
          ``is_active`` and the settings row are untouched;
        * an existing staff role survives (the request's role never
          overwrites it);
        * a phone held by a FOREIGN staff card (``staff.user_id`` →
          another card) raises :class:`PhoneTakenError` BEFORE any
          write — the DB stays untouched (no second user, no link
          move);
        * the card→user link itself is NOT written here — it lives on
          the card (``staff.user_id``) and is set by the composing
          ``create_staff`` scenario (canon rule 1); re-saving the SAME
          link is idempotent.

        The phone runs through the SHARED domain validator
        (:func:`src.domain.phones.validate_phone`). Flush, no commit;
        a written row (insert or role assignment) is a fact →
        ``mark_changed("users")``; a pure reuse (role kept) publishes
        nothing. ONLY the ``users`` row is written (canon rule 1 — the
        row owner never writes foreign tables; Staff is only READ for
        the holder probe). The GH #319 UserSettings guarantee is
        composed by the ``create_staff`` scenario right after this
        block (``insert_defaults`` — a no-op when the reused user
        already has its row).
        """
        phone = validate_phone(phone)
        user = await self.get_by_phone(db_session, phone)
        if user is None:
            user = User(
                phone=phone,
                password_hash=None,
                role=role.value,
            )
            db_session.add(user)
            await db_session.flush()
            mark_changed("users")
            return user

        # #611 reuse branch — the phone is taken by an existing account.
        holder_id = (
            await db_session.execute(
                select(Staff.id).where(Staff.user_id == user.id)
            )
        ).scalar_one_or_none()
        if holder_id is not None and holder_id != staff_id:
            raise PhoneTakenError(phone)
        if user.role is None:
            user.role = role.value
            await db_session.flush()
            mark_changed("users")
        return user

    async def set_role_by_staff(
        self, db_session: AsyncSession, staff_id: str, role: UserRole
    ) -> int:
        """Set the linked account's role (by card, active-flag ignored —
        same semantics as the former ``_apply_role_template``).

        #611: the account resolves through the CARD link
        (``staff.user_id``). Returns the rowcount; marks ``"users"`` only
        when a row changed.
        """
        result = await db_session.execute(
            update(User)
            .where(
                User.id.in_(select(Staff.user_id).where(Staff.id == staff_id)),
            )
            .values(role=role.value)
        )
        rowcount = int(cast("Any", result).rowcount)
        if rowcount:
            mark_changed("users")
        return rowcount

    async def deactivate_active_by_staff(
        self, db_session: AsyncSession, staff_id: str
    ) -> int:
        """Deactivate the linked account — ONLY if currently active.

        The D6 dismissal checkbox semantics: an already-archived account
        is untouched (an archive call never silently restores anything).
        #611: the account resolves through the CARD link
        (``staff.user_id``). Returns the rowcount; marks ``"users"`` only
        when a row changed.

        #611 spec §3.4: the ``archive_staff`` scenario pairs this
        deactivation with the whole-account session sweep
        (``domain.deletion.revoke_sessions_for_staff_archive`` — every
        session, both audiences). The sweep's write stays OUT of this
        owner (sessions belong to the auth service — canon rule 1); this
        method remains the pure ``users``-row flip.
        """
        result = await db_session.execute(
            update(User)
            .where(
                User.id.in_(select(Staff.user_id).where(Staff.id == staff_id)),
                User.is_active,
            )
            .values(is_active=False)
        )
        rowcount = int(cast("Any", result).rowcount)
        if rowcount:
            mark_changed("users")
        return rowcount


    async def clear_role(self, db_session: AsyncSession, user_id: str) -> int:
        """Strip the staff role from the account (#611 spec §3.4).

        The Staff-card hard delete of a COMBINED account: the departing
        employee's role must not survive on the account that keeps its
        client persona (spec: deleting the Staff card removes its staff
        role from the remaining User) — ``role`` becomes NULL (the
        client persona is the absence of a staff role; Task 5). A no-op
        when the role is already NULL. Only when the LAST card dies is
        this not needed — the whole account goes with it.

        Returns the rowcount; marks ``"users"`` only when a row changed.
        """
        result = await db_session.execute(
            update(User)
            .where(User.id == user_id, User.role.is_not(None))
            .values(role=None)
        )
        rowcount = int(cast("Any", result).rowcount)
        if rowcount:
            mark_changed("users")
        return rowcount


@lru_cache
def get_user_service() -> UserService:
    """Returns a singleton UserService over the shared BaseRepository."""
    return UserService(get_base_repository())
