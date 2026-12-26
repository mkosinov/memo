"""Business logic for activity CRUD operations with date filtering and occupied computation."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import lru_cache
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: TC002 — runtime SQLAlchemy dep

from src.core.config import settings
from src.domain.dates import day_range
from src.domain.record_visits import active_record_filter
from src.domain.visit_status import ACTIVE_RECORD_STATUSES
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.location import Location
from src.models.master import Master
from src.models.record import Record
from src.models.service import Service
from src.models.staff import Staff
from src.models.tag import activity_tags
from src.repositories.generic import BaseRepository, get_base_repository
from src.repositories.search import SearchField, ids_in_predicate, search_predicate
from src.schemas.activity import (
    ActivityCreate,
    ActivityPublicResponse,
    ActivityResponse,
    ActivityUpdate,
    CopyWeekResult,
    PublicActivityListParams,
)
from src.schemas.common import PaginatedResponse
from src.schemas.my_master import MyMasterActivityResponse
from src.services.decorators import transactional
from src.services.generic import GenericService
from src.util.business_time import business_now

if TYPE_CHECKING:
    from collections.abc import Collection, Sequence
    from uuid import UUID

    from pydantic import BaseModel

    from src.domain.sorting import SortExpr
    from src.repositories.generic import ModelList

# Copy-week volume cap (GH #242 spec §4, user decision D3): at most 100 rows
# may be INSERTED per call; more → 422 COPY_WEEK_SOURCE_TOO_LARGE ("copy in
# several passes by location"). The cap is checked AFTER filters+dedup, so a
# successful copy is always exact and complete — no silent truncation.
COPY_WEEK_MAX_INSERTS = 100


async def _master_specialty_link_ids(
    db_session: AsyncSession, staff_ids: Collection[str]
) -> dict[str, set[str]]:
    """Master cards → ``{staff_id: linked specialty LINK ids}``.

    GH #599 Task 5: the copy-week remap intersects the ``staff_specialties``
    LINK ID sets (activities.md — пересечение по id связей, never by
    title text). The join with ``Specialty`` is deliberately absent: the
    ids are identity, a dictionary rename cannot change the intersection,
    and ONE batched query per copy run covers the board + source masters.

    Auto-cascade consequence (specialties.md): deleting a direction
    unlinks archived masters too — future remaps see only LIVE links
    (the former CSV text survived everything).
    """
    from src.models.specialty import staff_specialties

    if not staff_ids:
        return {}
    rows = await db_session.execute(
        select(staff_specialties.c.staff_id, staff_specialties.c.specialty_id)
        .where(staff_specialties.c.staff_id.in_(list(staff_ids)))
    )
    links: dict[str, set[str]] = {sid: set() for sid in staff_ids}
    for staff_id, specialty_id in rows.all():
        links[staff_id].add(specialty_id)
    return links


async def check_master_active(
    db_session: AsyncSession, master_id: str
) -> None:
    """GH #266 «Валидация и правила»: a new/moved activity may target only
    a master with ``masters.is_active = true``.

    The picker list may be stale (TOCTOU) — this server-side check is the
    authority. Raises ``HTTPException`` 422 ``MASTER_NOT_ACTIVE`` when the
    extension row is missing OR archived (same contract: the id is not a
    schedulable master).
    """
    ext = await db_session.get(Master, master_id)
    if ext is None or not ext.is_active:
        raise HTTPException(
            status_code=422,
            detail=ErrorDetail(
                code=ErrorCode.MASTER_NOT_ACTIVE,
                message="Мастер недоступен для расписания",
            ).model_dump(),
        )


class ActivityService(GenericService[ActivityCreate, ActivityUpdate, ActivityResponse]):
    """Activity service with date filtering and occupied count."""

    # Fields that map to NOT NULL columns in the activities table.
    # Patch should silently ignore null values for these fields.
    NOT_NULL_FIELDS = {"master_id", "service_id", "location_id", "start", "duration", "capacity"}

    # GH #212 search matrix (spec §5.2 activities row): substring over the
    # joined Service.title; exact activity.id when q parses as a full UUID.
    # The Service join is added ONLY when q is present, so the default query
    # plan is unchanged (spec §5.3 point 7).
    search_fields = [SearchField(Service.title), SearchField(Activity.id, kind="uuid")]

    @staticmethod
    async def _validate_art_point_duration(
        db_session: AsyncSession, location_id: str, duration: int
    ) -> None:
        kind = (await db_session.execute(
            select(Location.kind).where(Location.id == location_id)
        )).scalar_one_or_none()
        if kind == "art_point" and duration <= 120:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.ART_POINT_SCHEDULE_INVALID,
                    message=ERROR_MESSAGES[ErrorCode.ART_POINT_SCHEDULE_INVALID],
                ).model_dump(),
            )

    def __init__(
        self, repository: BaseRepository, model: type[Activity]
    ) -> None:
        super().__init__(repository, model, response_schema=ActivityResponse)

    async def list(
        self,
        db_session: AsyncSession,
        page: int = 1,
        per_page: int = 20,
        order_by: Sequence[SortExpr] | None = None,
        q: str | None = None,
        ids: Sequence[UUID] | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        service_id: str | None = None,
        **filters: Any,
    ) -> PaginatedResponse[ActivityResponse]:
        """List activities, paginated, with date/service filters and search.

        Single stmt builder — the former generic and ``_list_by_date`` paths
        funnel through here (GH #212 spec §5.3): equality filters → day range
        → ``service_id`` → ``q`` predicate (Service join only when q present,
        before the repo's COUNT so ``total`` reflects the filtered count).
        The base-generic surface stays intact: ``order_by`` and the typed
        ``ids`` narrowing (GH #232 §3.1) ride the repo core like in
        ``GenericService.list``.
        """
        stmt = select(Activity)
        for key, value in filters.items():  # equality filters, same as the old super().list path
            if value is not None:
                stmt = stmt.where(getattr(Activity, key) == value)
        # GH #232 §3.1: typed ``?id=`` set narrowing (shared helper).
        id_pred = ids_in_predicate(Activity.id, ids)
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        from_dt, to_dt = day_range(date_from, date_to)
        if from_dt is not None:
            stmt = stmt.where(Activity.start >= from_dt)
        if to_dt is not None:
            stmt = stmt.where(Activity.start <= to_dt)
        if service_id is not None:
            stmt = stmt.where(Activity.service_id == service_id)
        if q is not None:
            stmt = stmt.join(Service, Activity.service_id == Service.id).where(
                search_predicate(q, self.search_fields)
            )
        items_orm, total = await self._repository.list_entity(
            db_session,
            stmt,
            order_by=order_by,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [ActivityResponse.model_validate(a) for a in items_orm]
        await self._populate_service_titles(db_session, items, items_orm)
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def get_scoped(
        self, db_session: AsyncSession, id: str, master_key: str | None
    ) -> Activity | None:
        """GH #263 T2 — point get with the per-master scope in ONE query.

        ``master_key=None`` (admin / anonymous) → unfiltered. A scoped
        master gets ``Activity.master_id == master_key`` folded into the
        same SELECT — чужое and не-существующее are indistinguishable
        (both ``None`` → the route renders 404; 404-fast-path, plan T7:
        no separate owner round-trip).
        """
        stmt = select(Activity).where(Activity.id == id)
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def _populate_service_titles(
        self,
        db_session: AsyncSession,
        items: ModelList[ActivityResponse],
        items_orm: ModelList[Activity],
    ) -> None:
        """Set ``service_title`` on every list item via ONE bounded bulk query.

        Runs on every list call (with or without q) — spec §5.3 point 7 keeps
        ``test_list_activities_query_count`` bounded: constant +1 SELECT,
        never 1-per-row.
        """
        if not items:
            return
        rows = await db_session.execute(
            select(Activity.id, Service.title)
            .join(Service, Activity.service_id == Service.id)
            .where(Activity.id.in_([a.id for a in items_orm]))
        )
        titles = {row[0]: row[1] for row in rows.all()}
        for item in items:
            item.service_title = titles.get(item.id)

    @transactional
    async def create(
        self, db_session: AsyncSession, data: ActivityCreate
    ) -> ActivityResponse:
        """Create a new activity.

        GH #266 TOCTOU guard: the target master must be schedulable
        (``masters.is_active = true``) — ``MASTER_NOT_ACTIVE`` otherwise.
        """
        await check_master_active(db_session, data.master_id)
        await self._validate_art_point_duration(db_session, data.location_id, data.duration)
        return await super().create(db_session, data)

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: ActivityUpdate
    ) -> ActivityResponse | None:
        """Full-update an activity — перенесённое занятие тоже проходит
        мастер-проверку (MASTER_NOT_ACTIVE на перенос)."""
        await check_master_active(db_session, data.master_id)
        await self._validate_art_point_duration(db_session, data.location_id, data.duration)
        return await super().update(db_session, id, data)

    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> ActivityResponse | None:
        """Partial-update — master_id revalidated when sent (перенос).

        ``data`` keeps the base ``BaseModel`` contract; the optional
        ``master_id`` probe goes through ``getattr`` (an absent field is
        simply «not sent»).
        """
        new_master = getattr(data, "master_id", None)
        if new_master is not None:
            await check_master_active(db_session, new_master)
        current = await self.get(db_session, id)
        if current is not None:
            location_id = getattr(data, "location_id", None) or current.location_id
            duration = getattr(data, "duration", None)
            if duration is None:
                row = await db_session.get(Activity, id)
                duration = row.duration if row else 0
            await self._validate_art_point_duration(db_session, location_id, duration)
        return await super().patch(db_session, id, data)

    async def sum_active_seats(
        self, db_session: AsyncSession, activity_id: str
    ) -> int:
        """Return SUM(seats) for active records (excludes cancelled/missed).

        Active definition is shared with check_activity_capacity via
        domain.record_visits.active_record_filter so the view and the
        capacity check can never drift apart.
        """
        result = await db_session.execute(
            select(func.coalesce(func.sum(Record.seats), 0)).where(
                *active_record_filter(activity_id)
            )
        )
        return int(result.scalar() or 0)

    async def count_records(
        self, db_session: AsyncSession, activity_id: str
    ) -> int:
        """DEPRECATED: counts ALL records (including cancelled). Use sum_active_seats."""
        result = await db_session.execute(
            select(func.count(Record.id)).where(
                Record.activity_id == activity_id
            )
        )
        return int(result.scalar() or 0)

    async def delete_row_with_activity_tags(
        self, db_session: AsyncSession, activity_id: str,
    ) -> None:
        """Remove the activity's OWN tag links + the row — WITHOUT committing.

        Non-transactional scenario building block for the activity-delete
        scenario (GH #325; canon docs/domain-rules/service-layer.md rules
        1, 3-4): the caller's scenario owns the transaction boundary and
        the commit. TWO set-based commands over the owner's own tables:
        the ``activity_tags`` links go FIRST (the join's FKs carry no
        ondelete action — #194), then the row. Marks "tags" (the
        activity_tags join rows); "activities" is the SCENARIO's own-entity
        mark — not seeded here. Outside an active transaction the mark is
        a no-op.
        """
        await db_session.execute(
            delete(activity_tags).where(activity_tags.c.activity_id == activity_id)
        )
        await db_session.execute(
            delete(Activity).where(Activity.id == activity_id)
        )
        mark_changed("tags")  # activity_tags join rows die with the activity

    @transactional
    async def copy_week(
        self, db_session: AsyncSession, *,
        week_start: date, locations: Sequence[str],
    ) -> CopyWeekResult:
        """Copy the previous week's activities into the target week (GH #242).

        The WHOLE pipeline runs in this single method under ONE ``@transactional``
        (spec §5.5): read source/target → filter → remap → dedup → cap → insert.
        Any failure mid-way propagates out of the decorator, which skips the
        commit → full rollback → ZERO copies (atomicity invariant).

        Steps (spec §4/§5):
          1. ``week_start`` must be a Monday → 422 COPY_WEEK_START_NOT_MONDAY;
             every requested location id must exist → 422 COPY_WEEK_INVALID_LOCATION.
          2. Windows: source ``[week_start-7 .. week_start-1]``, target
             ``[week_start .. week_start+6]`` — whole days via ``day_range()``.
          3. Source rows in ONE internal query (left-join masters so an
              orphaned master extension is «archived», plus locations for the
              archive flag); target keys = ``(master, service, start, duration)``.
              Board ordering for remap comes from the separate staff board
              query, so staff is NOT joined here.
          4. Filters (spec §5.1): ``is_private`` → skipped_filtered; archived
             location → skipped_filtered; location not in the request list →
             silently out (the user unchecked it — no counter, spec §4).
             Activities of ARCHIVED services ARE copied (deliberate, §5.1).
          5. Remap (spec §5.3): archived master (extension row archived OR
              missing) → first ACTIVE master with a non-empty specialty
              LINK-ID intersection in canonical board order (sort_order,
              first_name, id; GH #599 — «пересечение по id связей», never
              title text); no replacement → skipped_no_master.
              ``check_master_active`` is NOT
              called on copies — master ids come from the server-side remap,
              never from user input (separate validation path, not a guard bypass).
          6. Dedup (spec §5.2, #827): target rows are keyed
             ``(master_id, service_id, start + 7d, duration)`` — location-LESS,
             so a repeat click stays idempotent even after the user manually
             moved a copied event to another location. Rows inserted in this
             same run (in-run set) are keyed WITH location: parallel rows —
             same master/service/slot in different locations (#258/#259) —
             are legal domain data and must ALL copy, not collapse into one.
          7. Cap: more than 100 rows to insert (checked AFTER dedup) → 422
             COPY_WEEK_SOURCE_TOO_LARGE — no silent truncation (D3).
          8. Insertion (spec §5.4/§5.5): direct ``Activity(...)`` instances +
             ``flush`` — NOT ``ActivityService.create`` (each call is itself
             ``@transactional`` and would commit per row, killing atomicity).
             Copies carry every source field except id/timestamps; ``is_private``
             is always ``false`` (private rows were filtered on input).
          9. Tag links are copied via EXPLICIT ``activity_tags`` join rows
             (the generic create never writes tags) + a ``tags`` mark_changed.
             The ``activities`` family label itself comes from the decorator's
             auto-mark — no per-row mark_changed calls.
        """
        # ── 1. Validation guards ─────────────────────────────────────────
        if week_start.weekday() != 0:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.COPY_WEEK_START_NOT_MONDAY,
                    message=ERROR_MESSAGES[ErrorCode.COPY_WEEK_START_NOT_MONDAY],
                ).model_dump(),
            )
        requested: set[str] = set(locations)
        found = {
            row[0] for row in (
                await db_session.execute(
                    select(Location.id).where(Location.id.in_(requested))
                )
            ).all()
        }
        if requested - found:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.COPY_WEEK_INVALID_LOCATION,
                    message=ERROR_MESSAGES[ErrorCode.COPY_WEEK_INVALID_LOCATION],
                ).model_dump(),
            )

        # ── 2. Windows: source [-7 .. -1], target [0 .. +6] ───────────────
        src_from, src_to = day_range(
            week_start - timedelta(days=7), week_start - timedelta(days=1)
        )
        tgt_from, tgt_to = day_range(
            week_start, week_start + timedelta(days=6)
        )

        # ── 3. One internal source query + target dedup-key set ───────────
        # Left join masters: a missing extension row = «archived» master
        # (spec §5.3) and must reach the remap step, not vanish in the join.
        source_rows = (
            await db_session.execute(
                select(Activity, Master, Location)
                .join(Master, Activity.master_id == Master.staff_id, isouter=True)
                .join(Location, Activity.location_id == Location.id)
                .where(Activity.start >= src_from, Activity.start <= src_to)
            )
        ).all()
        target_keys = {
            row for row in (
                await db_session.execute(
                    select(
                        Activity.master_id, Activity.service_id,
                        Activity.start, Activity.duration,
                    )
                    .where(Activity.start >= tgt_from, Activity.start <= tgt_to)
                )
            ).all()
        }

        # Remap candidates: all active masters in canonical board order
        # (Staff.sort_order ASC, Staff.first_name ASC, Staff.id ASC — spec §5.3
        # D4; loaded once — the roster is small and this keeps the remap O(n)).
        board = (
            await db_session.execute(
                select(Master, Staff)
                .join(Staff, Master.staff_id == Staff.id)
                .where(Master.is_active.is_(True))
                .order_by(Staff.sort_order, Staff.first_name, Staff.id)
            )
        ).all()

        skipped_filtered = 0
        skipped_no_master = 0
        skipped_duplicates = 0
        candidates: list[tuple[Activity, str]] = []  # (source row, final master_id)
        run_keys: set[tuple[str, str, object, int, str]] = set()

        # GH #599 Task 5: direction LINK-ID sets per master off the M2M
        # (ONE batched query — the remap intersects link ids, never
        # title text; see ``_master_specialty_link_ids``).
        remap_ids = {m.staff_id for m, _s in board} | {
            m.staff_id for _a, m, _l in source_rows if m is not None
        }
        specialty_links = await _master_specialty_link_ids(db_session, remap_ids)

        for activity, master, location in source_rows:
            # ── 4. Filters — spec §5.1 order: private → archived → list ──
            if activity.is_private:
                skipped_filtered += 1
                continue
            if not location.is_active:
                skipped_filtered += 1
                continue
            if location.id not in requested:
                continue  # unchecked in the popup — silently out (no counter)

            # ── 5. Remap of an archived master ────────────────────────────
            final_master_id = activity.master_id
            if master is None or not master.is_active:
                source_links = (
                    specialty_links.get(master.staff_id, set())
                    if master is not None
                    else set()
                )
                replacement = None
                for board_master, _ in board:
                    if source_links & specialty_links.get(board_master.staff_id, set()):
                        replacement = board_master.staff_id
                        break
                if replacement is None:
                    skipped_no_master += 1
                    continue
                final_master_id = replacement

            # ── 6. Dedup vs target rows AND this run (key after +7d) ──────
            new_start = activity.start + timedelta(days=7)
            # Target check stays location-LESS (spec §5.2): a repeat click is
            # idempotent even when the user manually moved a copied event to
            # another location. The in-run set CARRIES the location (#827):
            # parallel rows — same master/service/slot in different locations
            # (#258/#259) — must all copy, not collapse onto the first one.
            target_key = (final_master_id, activity.service_id, new_start, activity.duration)
            run_key = (*target_key, activity.location_id)
            if target_key in target_keys or run_key in run_keys:
                skipped_duplicates += 1
                continue
            run_keys.add(run_key)
            candidates.append((activity, final_master_id))

        # ── 7. Volume cap — after dedup, no silent truncation (D3) ────────
        if len(candidates) > COPY_WEEK_MAX_INSERTS:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.COPY_WEEK_SOURCE_TOO_LARGE,
                    message=ERROR_MESSAGES[ErrorCode.COPY_WEEK_SOURCE_TOO_LARGE],
                ).model_dump(),
            )
        if not candidates:
            return CopyWeekResult(
                copied=0,
                skipped_duplicates=skipped_duplicates,
                skipped_filtered=skipped_filtered,
                skipped_no_master=skipped_no_master,
            )

        # ── 8. Direct ORM inserts in ONE transaction (NOT create-per-row) ──
        instances = [
            Activity(
                master_id=final_master_id,
                service_id=activity.service_id,
                location_id=activity.location_id,
                start=activity.start + timedelta(days=7),
                duration=activity.duration,
                capacity=activity.capacity,
                is_private=False,  # private rows were filtered on input (§5.4)
                comment=activity.comment,
                record_info=activity.record_info,
            )
            for activity, final_master_id in candidates
        ]
        for instance in instances:
            db_session.add(instance)
        await db_session.flush()

        # ── 9. Tag links: explicit activity_tags join rows (§5.4) ─────────
        source_ids = [activity.id for activity, _ in candidates]
        tag_rows = (
            await db_session.execute(
                select(activity_tags.c.activity_id, activity_tags.c.tag_id)
                .where(activity_tags.c.activity_id.in_(source_ids))
            )
        ).all()
        if tag_rows:
            copy_id = {
                source_id: instance.id
                for source_id, instance in zip(source_ids, instances, strict=True)
            }
            await db_session.execute(
                activity_tags.insert().values([
                    {"activity_id": copy_id[source_id], "tag_id": tag_id}
                    for source_id, tag_id in tag_rows
                ])
            )
            mark_changed("tags")  # join rows created directly (§5.5)

        # ── 10. Counters; the activities SSE label is the decorator's auto-mark
        return CopyWeekResult(
            copied=len(instances),
            skipped_duplicates=skipped_duplicates,
            skipped_filtered=skipped_filtered,
            skipped_no_master=skipped_no_master,
        )


@lru_cache
def get_activity_service() -> ActivityService:
    """Returns a singleton ActivityService."""
    return ActivityService(get_base_repository(), Activity)


async def sum_active_seats_bulk(
    db_session: AsyncSession, activity_ids: list[str]
) -> dict[str, int]:
    """Return {activity_id: occupied_seats} for the given activities in ONE query.

    Corridor 3 free function (GH #217 Task 4, ADR 007 / canon rule 8 —
    behavior-for-behavior move of the former ``ActivityService`` method,
    removed with no residual shim): a dict-shaped batch enrichment —
    no page, no total — so it takes the session directly instead of
    riding the repository list mechanics. The name keeps the content
    verb (ADR 007 naming convention; ``view`` is reserved for table
    pages). The only caller is the GET /activities handler.

    Active definition reuses ACTIVE_RECORD_STATUSES (same as active_record_filter)
    so the batch view can never drift from the per-activity capacity check.
    """
    if not activity_ids:
        return {}
    result = await db_session.execute(
        select(Record.activity_id, func.coalesce(func.sum(Record.seats), 0))
        .where(
            Record.activity_id.in_(activity_ids),
            Record.status.in_(ACTIVE_RECORD_STATUSES),
        )
        .group_by(Record.activity_id)
    )
    return {row[0]: int(row[1]) for row in result.all()}


async def list_public_activities_view(
    db_session: AsyncSession,
    params: PublicActivityListParams,
) -> tuple[list[ActivityPublicResponse], int]:
    """``/api/v1/public/activities`` schedule composite (ADR-015, #600).

    Modeled on ``list_public_photos_view`` (the #493 precedent): a
    module-level free function behind the anonymous route, with a
    per-audience schema and FORCED visibility — the NULL-safe
    ``is_private IS NOT TRUE`` predicate excludes private rows
    server-side (a private lesson is invisible to clients, never a
    client-side concern), and the join to ``locations`` adds the #601
    visibility terms (``is_active`` + ``is_public`` — an activity of an
    archived OR hidden location never leaves the server; the join is
    1:1 on the locations PK, so it can't duplicate rows). The join to
    ``services`` adds the #606 mirror terms (same flags, same shape):
    an activity of an archived OR hidden service stays server-side too
    (also fixes the pre-#606 leak of archived-service activities; 1:1
    on the services PK — no duplicates). Sort is
    pinned: ``start ASC, id ASC`` (the web schedule's deterministic
    feed; no sort surface). Date window: whole-day inclusive bounds
    via the shared ``day_range`` canon; when ``date_from`` is absent
    the lower bound defaults to TODAY (the web schedule never shows
    the past) — ``date_to`` stays open-ended when absent. The typed
    ``?id=`` set narrowing (the pagination brick, #232) ANDs with the
    predicate — narrowing never expands visibility: a private id
    yields an empty page, not a leak.

    The shared ``ActivityService.list`` is NOT touched (admin grid +
    master scope ride it — #600 domain rule: never reintroduce
    private-filtering there). ``occupied`` uses the same bulk
    SUM(seats) computation as the staff list
    (``sum_active_seats_bulk``), so the public and staff counts can
    never drift apart.

    Returns ``(items, total)``; the router assembles the
    ``PaginatedResponse`` envelope echoing the client's page/per_page.

    GH #765: the business clock (``business_now()``) is read ONCE per
    request and the composite WHERE additionally hides:
    - ``start < now`` — started/past activities, forever, regardless of
      records («навсегда после начала»; ``start == now`` is not yet
      started);
    - empty activities inside the booking lead window — ``start <
      now + SITE_BOOKING_LEAD_MINUTES`` with NO record in
      ``ACTIVE_RECORD_STATUSES`` (EXISTS semi-join, correlated via
      ``Record.activity_id == Activity.id``; written here, NOT via
      ``active_record_filter`` — that helper is pinned to a literal
      record/activity id and is not portable to the list query). A
      session WITH an active record takes place and stays visible up to
      and including its start (zero-visit records count — the criterion
      is the record row, not seats). The predicate rides the SAME
      statement before pagination: ``total`` and pages count the
      filtered set, and ``?id=`` narrowing inherits it automatically.
    """
    # Default window: from today when date_from is absent (the stored
    # ``start`` canon is naive business wall time, ``src/util/business_time.py``).
    now = business_now()
    date_from = params.date_from or now.date()
    from_dt, to_dt = day_range(date_from, params.date_to)

    stmt = (
        select(Activity)
        .join(Location, Activity.location_id == Location.id)
        .join(Service, Activity.service_id == Service.id)
        .where(
            Activity.is_private.is_not(True),
            Location.is_active.is_(True),
            Location.is_public.is_(True),
            Service.is_active.is_(True),
            Service.is_public.is_(True),
        )
    )
    id_pred = ids_in_predicate(Activity.id, params.id)
    if id_pred is not None:
        stmt = stmt.where(id_pred)
    lead_cutoff = now + timedelta(minutes=settings.SITE_BOOKING_LEAD_MINUTES)
    active_record_exists = (
        select(Record.id)
        .where(
            Record.activity_id == Activity.id,
            Record.status.in_(ACTIVE_RECORD_STATUSES),
        )
        .exists()
    )
    activity_end = func.datetime(
        Activity.start, func.printf("+%d minutes", Activity.duration)
    )
    studio_window = [
        Location.kind == "studio",
        Activity.start >= from_dt,
        Activity.start >= now,
        or_(active_record_exists, Activity.start >= lead_cutoff),
    ]
    if to_dt is not None:
        studio_window.append(Activity.start <= to_dt)
    art_window = [
        Location.kind == "art_point",
        activity_end > from_dt,
        activity_end > now + timedelta(minutes=120),
    ]
    if params.date_to is not None:
        art_window.append(Activity.start < datetime.combine(params.date_to + timedelta(days=1), datetime.min.time()))
    stmt = stmt.where(or_(and_(*studio_window), and_(*art_window)))

    items_orm, total = await get_base_repository().list_entity(
        db_session,
        stmt,
        order_by=[Activity.start.asc(), Activity.id.asc()],
        limit=params.per_page,
        offset=(params.page - 1) * params.per_page,
    )
    occupied_map = await sum_active_seats_bulk(
        db_session, [a.id for a in items_orm]
    )
    items = [
        ActivityPublicResponse(
            id=a.id,
            service_id=a.service_id,
            master_id=a.master_id,
            location_id=a.location_id,
            start=a.start,
            duration=a.duration,
            capacity=a.capacity,
            occupied=occupied_map.get(a.id, 0),
        )
        for a in items_orm
    ]
    return items, total

async def list_my_master_activities(
    db_session: AsyncSession,
    *,
    master_key: str,
    date_from: date | None,
    date_to: date | None,
    page: int = 1,
    per_page: int = 20,
) -> PaginatedResponse[MyMasterActivityResponse]:
    """#809 — the master's own activities as the narrow read schema.

    Corridor-3 read composite over ``ActivityService.list``: the scope
    rides the existing ``master_id`` equality filter (the guard upstream
    already admitted role master — admin can never reach this; the
    empty-scope sentinel matches nothing by construction, so a
    section-less master gets an empty page, never «the whole studio»).
    The narrow schema carries what the card + read modal render: the
    service age range joins in ONE bounded bulk query (the
    ``_populate_service_titles`` shape — constant +1 SELECT, no 1-per-row)
    and ``occupied`` rides the shared ``sum_active_seats_bulk``.

    The schedule source switch (frontend #809) feeds THIS page into the
    existing grid transform — no parallel schedule pipeline.
    """
    service = get_activity_service()
    result = await service.list(
        db_session=db_session, page=page, per_page=per_page,
        date_from=date_from, date_to=date_to,
        master_id=master_key,
    )
    occupied_map = await sum_active_seats_bulk(
        db_session, [a.id for a in result.items]
    )
    ages: dict[str, tuple[int | None, int | None]] = {}
    service_ids = {a.service_id for a in result.items if a.service_id}
    if service_ids:
        rows = await db_session.execute(
            select(Service.id, Service.min_age, Service.max_age).where(
                Service.id.in_(service_ids)
            )
        )
        ages = {row[0]: (row[1], row[2]) for row in rows.all()}
    items = [
        MyMasterActivityResponse(
            id=a.id,
            master_id=a.master_id,
            service_id=a.service_id,
            service_title=a.service_title,
            service_min_age=ages.get(a.service_id, (None, None))[0],
            service_max_age=ages.get(a.service_id, (None, None))[1],
            location_id=a.location_id,
            start=a.start,
            duration=a.duration,
            capacity=a.capacity,
            occupied=occupied_map.get(a.id, 0),
            is_private=a.is_private,
            comment=a.comment,
            record_info=a.record_info,
        )
        for a in result.items
    ]
    return PaginatedResponse(
        items=items, total=result.total, page=result.page, per_page=result.per_page
    )
