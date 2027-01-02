"""Business logic for location CRUD operations.

GH #708: beyond CRUD the service enforces the two link-key rules on
every write (the mechanics mirror ``SpecialtyService``, GH #599):

* ``is_public = true`` REQUIRES a non-empty ``short_title`` — checked
  against the FINAL row state (a PATCH that flips visibility or clears
  the key is judged on the merged result, not on the sent payload).
* ``short_title`` is UNIQUE case- and edge-space-insensitively across
  the whole table (archived rows included) — the partial unique index
  ``ux_locations_lower_short_title`` on ``lower(trim(short_title))`` is
  the authoritative defense (``IntegrityError`` catch → domain error);
  the SELECT precheck is the UX-fast path.

Archive/restore flips no fields of these rules and is inherited
unchanged from ``ArchiveService``.
"""

from datetime import timedelta
from functools import lru_cache

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import asc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.domain.errors import (
    BareListLimitExceededError,
    LocationShortTitleRequiredError,
    LocationShortTitleTakenError,
)
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.models.activity import Activity
from src.models.location import Location
from src.repositories.generic import get_archive_repository
from src.repositories.search import SearchField
from src.schemas.location import (
    LocationCreate,
    LocationPublicResponse,
    LocationResponse,
    LocationUpdate,
)
from src.services.decorators import transactional
from src.services.generic import BARE_LIST_MAX_ROWS, ArchiveService
from src.util.business_time import business_now


class LocationService(ArchiveService[LocationCreate, LocationUpdate, LocationResponse]):
    """Location service with NOT NULL field protection on PATCH.

    GH #708: also the link-key guards — the ``create``/``update``/``patch``
    writers are overridden; everything else (list/``/all``/reorder/
    delete-family/archive/restore) is inherited from the generic services.
    """

    # GH #601: is_public is NOT NULL — a PATCH null means 'don't change'.
    NOT_NULL_FIELDS = {"title", "kind", "capacity", "sort_order", "is_public", "quick_record_cashbox_ids"}

    # Narrowed model contract (annotation-only; the SpecialtyService
    # idiom): the factory below always injects ``Location`` — the typed
    # column access in the uniqueness precheck needs it, the inherited
    # ``type[Base]`` root has no declared columns.
    _model: type[Location]

    # GH #212 search matrix (spec §5.2): substring on the 4 text fields;
    # id is exact-uuid (deep-link prerequisite #216); the 3 URL fields are
    # EXACT full-string equality only — a pasted full Yandex-map/review/
    # image URL finds the location, partial URLs never match (spec §5.2
    # note: no ilike on URL columns).
    search_fields = [
        SearchField(Location.title),
        SearchField(Location.short_title),
        SearchField(Location.address),
        SearchField(Location.description),
        SearchField(Location.id, kind="uuid"),
        SearchField(Location.yandex_map_url, kind="exact"),
        SearchField(Location.review_url, kind="exact"),
        SearchField(Location.image_url, kind="exact"),
    ]

    async def _ensure_short_title_present(
        self, *, is_public: bool, short_title: str | None
    ) -> None:
        """``is_public = true`` requires the link key (GH #708).

        Checked against the FINAL row state on every write: enabling
        visibility on a keyless studio (PATCH with ``is_public: true``
        alone, PUT omitting the key) raises right here. Archive/restore
        flips no fields and never reaches this check.
        """
        if is_public and not short_title:
            raise LocationShortTitleRequiredError()

    async def _ensure_short_title_free(
        self, db_session: AsyncSession, short_title: str, exclude_id: str | None = None
    ) -> None:
        """UX-fast SELECT precheck — NOT the only defense (the
        ``SpecialtyService`` mechanics, spec §4.2).

        The same expression as the unique index (``lower(trim(...))``);
        NULL and '' never match, so keyless rows never collide. A rename
        to the row's OWN key (case-variant included) passes via
        ``exclude_id``. A racing writer past this probe is still stopped
        by the index — the ``IntegrityError`` catch in the writers below.
        """
        stmt = (
            select(func.count())
            .select_from(Location)
            .where(func.lower(func.trim(Location.short_title)) == short_title.lower())
        )
        if exclude_id is not None:
            stmt = stmt.where(Location.id != exclude_id)
        if (await db_session.execute(stmt)).scalar_one():
            raise LocationShortTitleTakenError(short_title)

    async def _ensure_art_point_schedule_valid(
        self, db_session: AsyncSession, location_id: str
    ) -> None:
        rows = (await db_session.execute(
            select(Activity.start, Activity.duration).where(Activity.location_id == location_id)
        )).all()
        now = business_now()
        if any(start + timedelta(minutes=duration) > now and duration <= 120
               for start, duration in rows):
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.ART_POINT_SCHEDULE_INVALID,
                    message=ERROR_MESSAGES[ErrorCode.ART_POINT_SCHEDULE_INVALID],
                ).model_dump(),
            )

    @transactional
    async def create(
        self, db_session: AsyncSession, data: LocationCreate
    ) -> LocationResponse:
        """Create a location; the link-key rules run before the INSERT.

        Check order: required-ness → uniqueness precheck → the
        authoritative ``IntegrityError`` catch (index) — never a 500.
        """
        await self._ensure_short_title_present(
            is_public=data.is_public, short_title=data.short_title
        )
        if data.short_title:
            await self._ensure_short_title_free(db_session, data.short_title)
        try:
            orm = await self._repository.create(db_session, data, self._model)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(data.short_title)) from exc
        return self._response_schema.model_validate(orm)

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: LocationUpdate
    ) -> LocationResponse | None:
        """Full-update a location (PUT = the final state IS the payload).

        An omitted key rides the schema default (``None``) — a public
        studio PUT without the key is rejected on the final state.
        """
        current = await self._repository.get(db_session, self._model, id)
        if current is None:
            return None
        if current.kind == "studio" and data.kind == "art_point":
            await self._ensure_art_point_schedule_valid(db_session, id)
        await self._ensure_short_title_present(
            is_public=data.is_public, short_title=data.short_title
        )
        if data.short_title:
            await self._ensure_short_title_free(db_session, data.short_title, exclude_id=id)
        # Preserve these settings when older PUT clients omit them.
        if "quick_record_cashbox_ids" not in data.model_fields_set:
            data = data.model_copy(update={"quick_record_cashbox_ids": current.quick_record_cashbox_ids})
        if "payment_redirect_url" not in data.model_fields_set:
            data = data.model_copy(update={"payment_redirect_url": current.payment_redirect_url})
        if "print_template" in data.model_fields_set:
            template = data.print_template
            current.print_template_image_id = template.image_id if template else None
            current.print_template_layout = template.layout.model_dump(exclude_none=True) if template else None
        try:
            orm = await self._repository.update(db_session, self._model, id, data)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(data.short_title)) from exc
        if orm is None:
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> LocationResponse | None:
        """Partial-update a location — the rules are judged on the FINAL
        state (stored values merged with the sent payload).

        A sent key (``None`` included — an explicit ``null`` or ``""``
        clears it) wins over the stored one; an absent key leaves the
        stored value alone (``exclude_unset`` payload semantics).
        """
        payload = self._patch_payload(data)
        current = await self._repository.get(db_session, self._model, id)
        if current is None:
            return None
        # The rule is checked on the FINAL state: a sent key (None included —
        # an explicit null or '' clears it) wins over the stored one.
        final_public = payload.get("is_public", current.is_public)
        final_short = payload.get("short_title", current.short_title)
        if current.kind == "studio" and payload.get("kind", current.kind) == "art_point":
            await self._ensure_art_point_schedule_valid(db_session, id)
        await self._ensure_short_title_present(
            is_public=final_public, short_title=final_short
        )
        if payload.get("short_title"):
            await self._ensure_short_title_free(
                db_session, payload["short_title"], exclude_id=id
            )
        try:
            orm = await self._repository.patch(db_session, self._model, id, payload)
        except IntegrityError as exc:
            await db_session.rollback()
            raise LocationShortTitleTakenError(str(payload.get("short_title", ""))) from exc
        if orm is None:
            return None
        return self._response_schema.model_validate(orm)


@lru_cache
def get_location_service() -> LocationService:
    return LocationService(get_archive_repository(), Location, LocationResponse)


async def get_location_payment_url(db_session: AsyncSession, short_title: str) -> str | None:
    stmt = select(Location.payment_redirect_url).where(
        Location.is_active.is_(True),
        Location.short_title.is_not(None),
        func.trim(Location.short_title) != "",
        func.lower(func.trim(Location.short_title)) == short_title.lower(),
    )
    return (await db_session.execute(stmt)).scalar_one_or_none()


async def list_public_locations_view(
    db_session: AsyncSession,
) -> list[LocationPublicResponse]:
    """``/api/v1/public/locations`` anonymous dictionary (ADR-015, #601).

    Modeled on ``list_public_activities_view`` (the #600 precedent): a
    module-level free function behind the anonymous route, with a
    per-audience schema and FORCED visibility — only rows that are
    BOTH not archived (``is_active``) and shown on the site
    (``is_public``, NOT NULL since the #601 migration) leave the
    server; a hidden or archived location is invisible to the web,
    never a client-side concern. The shared ``LocationService.list`` /
    ``list_all`` are NOT touched (the admin grid and dropdowns ride
    them — hidden stays fully working inside the admin).

    Bare array canon of ``/all`` (spec §2.2): no parameters, no
    envelope, pinned order ``sort_order ASC, title ASC, id ASC`` (the
    deterministic dictionary default), the ``BARE_LIST_MAX_ROWS``
    ceiling via the same LIMIT+1 probe (the 1001st row raises
    ``BareListLimitExceededError`` → 422 in the router).
    """
    stmt = (
        select(Location)
        .where(Location.is_active.is_(True), Location.is_public.is_(True))
        .order_by(asc(Location.sort_order), asc(Location.title), asc(Location.id))
        .limit(BARE_LIST_MAX_ROWS + 1)
    )
    result = await db_session.execute(stmt)
    rows = list(result.scalars().all())
    if len(rows) > BARE_LIST_MAX_ROWS:
        raise BareListLimitExceededError(Location.__tablename__, BARE_LIST_MAX_ROWS)
    return [LocationPublicResponse.model_validate(row) for row in rows]
