"""Composite «Мои данные» profile service (GH #262 Task 1, spec §4).

One ``@transactional`` ``update`` call writes BOTH halves of the flat
profile in a single transaction:

* the staff-card half (``first_name``/``last_name``/``avatar_url``) —
  applied only while the card exists AND is not archived (``has_staff``;
  otherwise name writes are ignored, D7);
* the private half — the lazily created :class:`UserProfile` row (row
  materializes on the first PUT that carries a private field; omitted
  key = keep, explicit ``null`` = clear).

On commit the decorator publishes the EXISTING ``staff`` SSE entity
(``entity_name = "staff"`` — other tabs' staff tables refresh; no new
SSE entity, no new invalidation family, spec §4/D10). The ``me`` query
is invalidated locally by the calling client.

``role``/``has_staff``/``has_master`` are read-only view fields of the
session user, never written here. ``specialties`` is never written here
(the admin owns the master section, #266 D5).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, cast

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from src.domain.errors import ProfileNoStaffCardError, ProfileOwnerNotFoundError
from src.models.master import Master
from src.models.staff import Staff
from src.models.user import User
from src.models.user_profile import UserProfile
from src.schemas.my import (
    MyMasterSection,
    MyProfileResponse,
    MyProfileUpdate,
)
from src.services.decorators import transactional

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

#: PUT keys that write the staff card (card-only semantics, D7).
_CARD_FIELDS = ("first_name", "last_name", "avatar_url")

#: PUT keys that write the (lazily created) user_profiles row.
_PROFILE_FIELDS = (
    "patronymic",
    "birth_date",
    "residence_address",
    "birth_place",
    "passport_series_number",
    "passport_issued_date",
    "passport_issued_by",
    "registration_address",
)


def _normalize_series_number(value: str) -> str:
    """Trim + collapse inner whitespace runs (spec §3.1)."""
    return " ".join(value.split())


class ProfileService:
    """Composite staff-card + private-profile service for the staff
    branches ``/api/v1/my/{master|admin}`` (#584 §4.3)."""

    # GH #262 spec §4/D10: the transactional emit reuses the EXISTING
    # ``staff`` entity (the card changed) — deliberately NOT a new
    # ``user_profiles`` entity, so the canonical SSE vocabulary and both
    # drift mirrors stay untouched.
    entity_name: str = "staff"

    async def _context(
        self, db_session: AsyncSession, user_id: str
    ) -> tuple[User, Staff | None, Master | None, UserProfile | None]:
        """Fetch user + linked card + master section + profile row.

        ``staff``/``master`` resolve to ``None`` when absent OR archived —
        for ``/my`` an archived card is ``has_staff=false`` (editing gate;
        the own-name display rule for the user block lives in the login
        response builder ``_build_me_response``, spec §4 Display rule).
        """
        user = await self._get_user(db_session, user_id)

        staff: Staff | None = None
        # #611: the card link lives ON the card — ``staff.user_id``
        # (unique, indexed), never the removed ``User.staff_id``. An
        # active card only (archived → ``has_staff=false``, the /my
        # editing gate).
        staff_row = await db_session.execute(
            select(Staff).where(
                Staff.user_id == user_id, Staff.is_active == True  # noqa: E712
            )
        )
        staff = staff_row.scalar_one_or_none()

        master: Master | None = None
        if staff is not None:
            master_row = await db_session.execute(
                select(Master).where(
                    Master.staff_id == staff.id,
                    Master.is_active == True,  # noqa: E712
                )
            )
            master = master_row.scalar_one_or_none()

        profile = await self._get_profile(db_session, user_id)
        return user, staff, master, profile

    async def _get_user(
        self, db_session: AsyncSession, user_id: str
    ) -> User:
        """Resolve the /my owner row.

        A session can outlive its user (row deleted server-side) — raise
        the domain error the router maps to 401 ``AUTH_UNAUTHORIZED``
        (explicit check: a runtime ``assert`` would vanish under
        ``python -O``).
        """
        user = await db_session.get(User, user_id)
        if user is None:
            raise ProfileOwnerNotFoundError(user_id)
        return user

    async def _get_profile(
        self, db_session: AsyncSession, user_id: str
    ) -> UserProfile | None:
        """The lazily created private row, or ``None`` before the first
        meaningful PUT (lazy-create seam — see ``_upsert_profile``)."""
        row = await db_session.execute(
            select(UserProfile).where(UserProfile.user_id == user_id)
        )
        return row.scalar_one_or_none()

    async def _upsert_profile(
        self,
        db_session: AsyncSession,
        user_id: str,
        profile: UserProfile | None,
        profile_payload: dict[str, object],
    ) -> UserProfile:
        """Stage *profile_payload* on the owner's row, creating it lazily
        (the caller's flush detects the lost-insert race).

        The new row is only added to the session here — no flush: the
        single flush in ``_apply_update`` surfaces the UNIQUE violation
        to ``update``'s rollback-retry recovery (see its docstring).
        """
        if profile is None:
            profile = UserProfile(user_id=user_id)
            db_session.add(profile)
        for field, value in profile_payload.items():
            if field == "passport_series_number" and value is not None:
                value = _normalize_series_number(cast("str", value))
            setattr(profile, field, value)
        return profile

    async def _specialty_titles(
        self, db_session: AsyncSession, staff_id: str
    ) -> list[str]:
        """The card's linked direction titles, alphabetical (GH #599 §4.6).

        ONE query over ``staff_specialties`` ⨝ ``specialties`` ordered by
        ``title`` — the same codepoint sort that builds the master-section
        display string (spec §4.4; SQLite BINARY ordering). The response
        FORM is unchanged from the CSV era: ``list[str] | None``, the
        titles of the CURRENT links (a dictionary rename changes what a
        later GET shows — the /my view is live, unlike audit snapshots).
        """
        from src.models.specialty import Specialty, staff_specialties

        rows = await db_session.execute(
            select(Specialty.title)
            .join(staff_specialties, Specialty.id == staff_specialties.c.specialty_id)
            .where(staff_specialties.c.staff_id == staff_id)
            .order_by(Specialty.title)
        )
        return list(rows.scalars().all())

    async def _card(self, db_session: AsyncSession, user_id: str) -> Staff | None:
        """The owner's staff card for DISPLAY (#845), archived included.

        One-to-one link: ``staff.user_id`` is unique (#611), so the match
        is unambiguous. No ``is_active`` filter on purpose — the card's
        name, avatar and positions show even when the card is archived;
        the edit gate (``has_staff``) is decided separately in ``_snapshot``.
        """
        row = await db_session.execute(select(Staff).where(Staff.user_id == user_id))
        return row.scalar_one_or_none()

    async def _position_titles(
        self, db_session: AsyncSession, staff_id: str
    ) -> list[str]:
        """The card's position titles, read-only (#845).

        ``staff_positions`` ⨝ ``positions`` ordered by ``title`` then ``id``
        (the codepoint sort of ``_specialty_titles``; ``id`` breaks ties
        between equal titles deterministically). The existing
        ``services/staff.py`` helper orders by ``position_id`` and is not
        reused for the profile view.
        """
        from src.models.position import Position, staff_positions

        rows = await db_session.execute(
            select(Position.title)
            .join(staff_positions, Position.id == staff_positions.c.position_id)
            .where(staff_positions.c.staff_id == staff_id)
            .order_by(Position.title, Position.id)
        )
        return list(rows.scalars().all())

    async def _snapshot(
        self,
        db_session: AsyncSession,
        user_id: str,
        user: User,
        active_staff: Staff | None,
        master: Master | None,
        profile: UserProfile | None,
    ) -> MyProfileResponse:
        """Assemble the read model (#845 composition).

        Identity, ``has_staff`` and ``positions`` come from the card read
        with no archive filter (``_card``); the master section and the
        write-side staff row come from ``_context`` (active card only).
        ``has_staff`` is "card is active" and gates editing only.
        """
        card = await self._card(db_session, user_id)
        positions = (
            await self._position_titles(db_session, card.id)
            if card is not None
            else None
        )
        specialties = (
            await self._specialty_titles(db_session, active_staff.id)
            if master is not None and active_staff is not None
            else None
        )
        return self._to_response(
            user, card, master, profile, specialties, positions
        )

    async def get(
        self, db_session: AsyncSession, user_id: str
    ) -> MyProfileResponse:
        """Assemble the flat read model (never writes — no lazy create)."""
        user, staff, master, profile = await self._context(
            db_session, user_id
        )
        return await self._snapshot(
            db_session, user_id, user, staff, master, profile
        )

    async def get_master_section(
        self, db_session: AsyncSession, user_id: str
    ) -> MyMasterSection | None:
        """The ACTIVE master-section projection for the master branch (#584
        spec §4.3).

        Same ``_context`` semantics as the flat profile (an archived card
        or an archived section → ``None`` — display parity with
        ``has_master``); the router composes it into
        ``MyStaffProfileResponse`` only on the master branch.
        """
        _user, staff, master, _profile = await self._context(
            db_session, user_id
        )
        if master is None or staff is None:
            return None
        return MyMasterSection(
            # GH #599: the section's directions are the staff_specialties
            # links (same read as ``get()`` — the CSV column is gone, and
            # ``master.specialty`` is a non-mapped audit-glue attr, ``None``
            # on fresh loads).
            specialties=await self._specialty_titles(db_session, staff.id),
            color=master.color,
        )

    async def _apply_update(
        self, db_session: AsyncSession, user_id: str, payload: dict[str, object]
    ) -> tuple[User, Staff | None, Master | None, UserProfile | None, dict[str, object] | None]:
        """Apply the sent payload to both halves; flush (no commit).

        Raises IntegrityError to the caller when the lazy-create INSERT
        loses the concurrent-writer race (``user_profiles.user_id``
        UNIQUE) — ``update`` handles the recovery.

        GH #344 (§4.3): returns the card half's audit DIFF (or ``None``
        when no card field changed) instead of staging it — the caller
        stages ONE mark after the recovery settles, so the retry never
        double-marks (the accumulator is not session-scoped and would
        survive the rollback).
        """
        user, staff, master, profile = await self._context(
            db_session, user_id
        )

        card_diff: dict[str, object] | None = None
        # 1. Card half — only while has_staff; ignored otherwise (D7).
        if staff is not None:
            # §4.2 invariant: "before" fixed before the first mutation.
            old = {f: getattr(staff, f) for f in _CARD_FIELDS}
            for field in _CARD_FIELDS:
                if field in payload:
                    setattr(staff, field, payload[field])
            # GH #344: shared diff builder (src/events/audit.py).
            from src.events.audit import diff_pairs

            card_diff = diff_pairs(_CARD_FIELDS, old, staff) or None

        # 2. Private half — lazy row create on first meaningful write.
        profile_payload = {
            field: payload[field] for field in _PROFILE_FIELDS
            if field in payload
        }
        if profile_payload:
            profile = await self._upsert_profile(
                db_session, user_id, profile, profile_payload
            )

        # ``specialties`` is accepted-but-ignored (read-only, #266 D5);
        # role/has_staff/has_master are view fields, never written.
        await db_session.flush()
        return user, staff, master, profile, card_diff

    def _mark_card_audit(self, staff_id: str, diff: dict[str, object]) -> None:
        """One ``update``/``staff`` journal row for the card half (§4.3).

        LAZY audit import — cycle discipline (src/events/entities.py
        WARNING).
        """
        from src.events.audit import mark_audit

        mark_audit(
            entity="staff",
            action="update",
            entity_id=staff_id,
            changes=diff,
        )

    @transactional
    async def update(
        self, db_session: AsyncSession, user_id: str, data: MyProfileUpdate
    ) -> MyProfileResponse:
        """Apply the sent subset — card half + private half, ONE commit.

        Lazy-create race (review finding): two concurrent PUT /my can both
        SELECT-miss then INSERT; the loser's flush violates the
        ``user_profiles.user_id`` UNIQUE constraint. Recovery: roll the
        whole transaction back (discarding the doomed INSERT), re-run the
        update — the fresh SELECT now sees the winner's row and the write
        lands on it (field-level last-write-wins, exactly one row per
        user). Everything stays inside this one @transactional method, so
        the commit/emit contract is preserved on both paths.
        """
        payload = data.model_dump(exclude_unset=True)
        try:
            user, staff, master, profile, card_diff = await self._apply_update(
                db_session, user_id, payload
            )
        except IntegrityError:
            await db_session.rollback()
            user, staff, master, profile, card_diff = await self._apply_update(
                db_session, user_id, payload
            )

        # GH #344 (§4.3): ONE explicit ``update``/``staff`` row — staged
        # after the recovery settles so the retry never double-marks.
        # ``staff`` is non-None whenever card_diff is (the diff is built
        # only inside the ``staff is not None`` branch of _apply_update).
        if card_diff is not None:
            assert staff is not None
            self._mark_card_audit(staff.id, card_diff)

        # Re-read the freshly written halves for the response (the ORM
        # objects are in the identity map — plain attribute reads suffice).
        return await self._snapshot(
            db_session, user_id, user, staff, master, profile
        )

    @transactional
    async def set_avatar(
        self, db_session: AsyncSession, user_id: str, avatar_url: str
    ) -> str | None:
        """Write ``avatar_url`` onto the session user's staff card (T2).

        Returns the card's PREVIOUS ``avatar_url`` so the router can
        delete the replaced served file AFTER the commit (the DB write
        and the disk cleanup never interleave mid-transaction). Raises
        :class:`ProfileNoStaffCardError` (→ 422) when the user has no
        live card — the portrait is card-bound, there is nothing to
        attach it to. The decorator emits the existing ``staff`` SSE
        entity on commit, exactly like ``update``.
        """
        _user, staff, _master, _profile = await self._context(
            db_session, user_id
        )
        if staff is None:
            raise ProfileNoStaffCardError(user_id)
        old_url = staff.avatar_url
        staff.avatar_url = avatar_url
        await db_session.flush()
        # GH #344 (§4.3): explicit ``update``/``staff`` row (avatar swap
        # on the card half); no-op re-set of the same URL writes nothing.
        if old_url != avatar_url:
            self._mark_card_audit(
                staff.id, {"avatar_url": [old_url, avatar_url]}
            )
        return old_url

    def _to_response(
        self,
        user: User,
        card: Staff | None,
        master: Master | None,
        profile: UserProfile | None,
        specialties: list[str] | None,
        positions: list[str] | None,
    ) -> MyProfileResponse:
        """Assemble the flat §4 shape from the source rows (#845).

        ``card`` is the owner's card whatever its archive flag: identity
        and ``positions`` come from it, while ``has_staff`` is the edit
        gate ("card is active"). ``specialties`` arrives pre-fetched from
        the active card's links (alphabetical titles, GH #599). The write
        side stays one-way — ``MyProfileUpdate.specialties`` is
        accepted-but-ignored (D5: pinned by ``test_specialties_ignored_on_write``).
        """
        return MyProfileResponse(
            role=user.role,
            has_staff=card is not None and card.is_active,
            has_master=master is not None,
            first_name=card.first_name if card is not None else None,
            last_name=card.last_name if card is not None else None,
            avatar_url=card.avatar_url if card is not None else None,
            specialties=specialties if master is not None else None,
            positions=positions,
            patronymic=profile.patronymic if profile is not None else None,
            birth_date=profile.birth_date if profile is not None else None,
            residence_address=(
                profile.residence_address if profile is not None else None
            ),
            birth_place=(
                profile.birth_place if profile is not None else None
            ),
            passport_series_number=(
                profile.passport_series_number
                if profile is not None
                else None
            ),
            passport_issued_date=(
                profile.passport_issued_date
                if profile is not None
                else None
            ),
            passport_issued_by=(
                profile.passport_issued_by if profile is not None else None
            ),
            registration_address=(
                profile.registration_address
                if profile is not None
                else None
            ),
        )


def get_profile_service() -> ProfileService:
    """Factory for ProfileService (dependency-free constructor)."""
    return ProfileService()
