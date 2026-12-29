"""Business logic for visit CRUD operations.

Cascade logic lives in the domain layer (record_visits.py) as free
functions. VisitService orchestrates but never calls another service.
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from sqlalchemy import func, select

from src.domain.record_visits import (
    check_activity_capacity,
    recompute_record_seats,
    recompute_record_status,
)
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.record import Record
from src.models.visit import Visit
from src.repositories.search import ids_in_predicate
from src.repositories.visit import VisitRepository, get_visit_repository
from src.schemas.common import PaginatedResponse
from src.schemas.visit import VisitCreate, VisitPatch, VisitResponse, VisitUpdate
from src.services.decorators import transactional
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

    from src.repositories.generic import ModelList
    from src.schemas.record import VisitItem

# GH #344: journal snapshot carriers for a visit row (§5.1) — the
# ENTITY_SIGNATURES set minus ``record_id`` (context, not payload).
_VISIT_SNAPSHOT_FIELDS = ("visitor_id", "tariff_id", "price", "custom_price", "status")


def _visit_snapshot(visit: Visit) -> dict[str, Any]:
    """Current values of the visit's journaled fields (§4.2: read BEFORE
    the first in-session mutation)."""
    return {f: getattr(visit, f) for f in _VISIT_SNAPSHOT_FIELDS}


def _visit_pairs(old: dict[str, Any], visit: Visit) -> dict[str, Any]:
    """``{field: [before, after]}`` for the fields that actually changed."""
    from src.events.audit import diff_pairs

    return diff_pairs(_VISIT_SNAPSHOT_FIELDS, old, visit)

# ``list`` is shadowed by ``VisitService.list`` inside the class body, so a
# bare ``list[...]`` annotation there is invalid for mypy ("function not
# valid as a type"). A module-level alias sidesteps the shadowing (same
# trick as ``ModelList`` in repositories/generic.py).
type VisitItemList = list[VisitItem]


class VisitService:
    """Visit service — manual CRUD with record cascade domain hooks."""

    # GH #239: standalone transactional service (no GenericService ``_model``)
    # — canonical entity name declared explicitly (spec §3.3/§3.4).
    entity_name: str = "visits"

    def __init__(self, repository: VisitRepository) -> None:
        """Hold the OWNER repository (GH #171 T1).

        The specialized ``VisitRepository`` subclasses ``BaseRepository``,
        so the generic CRUD surface is unchanged — and the service's bulk
        scenario helpers (``delete_visits_by_record``/``create_visits_bulk``)
        execute through the owner repo.
        """
        self._repository: VisitRepository = repository

    async def list(
        self,
        db_session: AsyncSession,
        page: int = 1,
        per_page: int = 20,
        record_id: str | None = None,
        ids: Sequence[UUID] | None = None,
        master_key: str | None = None,
    ) -> PaginatedResponse[VisitResponse]:
        """Return a paginated page of visits, optionally filtered by record_id.

        GH #263 T2: ``master_key`` (the requester's scope) joins
        visit → record → activity and filters ``activities.master_id`` —
        a visit is visible only through its record's activity
        («всё через записи»); conjunctive with the ``record_id`` filter.
        ``None`` (admin) → no join filter.

        GH #371 §4.3 gap 2: ``ids`` narrows via ``ids_in_predicate`` —
        the shared #232 helper — placed right AFTER the ``record_id``
        filter and BEFORE the count subquery, in the same WHERE: the
        narrowing is conjunctive with every filter and the scope, and
        items/``total`` narrow consensually (custom list outside
        ``GenericService``, hence the explicit call site).

        Items are validated via VisitResponse.model_validate.
        """
        stmt = select(Visit)
        if master_key is not None:
            stmt = (
                stmt.join(Record, Visit.record_id == Record.id)
                .join(Activity, Record.activity_id == Activity.id)
                .where(Activity.master_id == master_key)
            )
        if record_id is not None:
            stmt = stmt.where(Visit.record_id == record_id)
        # The shared narrowing helper (#232), conjunctive with the filters
        # above — one call, same as every other list consumer.
        ids_pred = ids_in_predicate(Visit.id, ids)
        if ids_pred is not None:
            stmt = stmt.where(ids_pred)
        # ONE count shape repo-wide (cf. VisitorService.list): the count
        # rides a subquery of the filtered stmt — no second hand-mirrored
        # join chain to keep in sync.
        total = (
            await db_session.execute(
                select(func.count()).select_from(stmt.subquery())
            )
        ).scalar_one()
        rows = await db_session.execute(
            stmt.limit(per_page).offset((page - 1) * per_page)
        )
        items_orm = list(rows.scalars().all())
        # VisitResponse has created_at: str / updated_at: str but ORM has datetime.
        # Pydantic v2 strict str doesn't coerce datetime, so convert manually.
        items = [
            VisitResponse(
                id=v.id,
                record_id=v.record_id,
                visitor_id=v.visitor_id,
                tariff_id=v.tariff_id,
                price=v.price,
                custom_price=v.custom_price,
                status=v.status,
                created_at=v.created_at.isoformat() if v.created_at else "",
                updated_at=v.updated_at.isoformat() if v.updated_at else "",
            )
            for v in items_orm
        ]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def get_scoped(
        self, db_session: AsyncSession, visit_id: str, master_key: str | None
    ) -> Visit | None:
        """Point get with the per-master scope in ONE query (GH #263 T2).

        Scope chain: visit → record → activity (``всё через записи``) —
        чужой visit is indistinguishable from missing (``None`` → route
        renders 404; 404-fast-path, plan T7). ``master_key=None`` (admin)
        → unfiltered.
        """
        stmt = (
            select(Visit)
            .join(Record, Visit.record_id == Record.id)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Visit.id == visit_id)
        )
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def get_record_scoped(
        self, db_session: AsyncSession, record_id: str, master_key: str | None
    ) -> Record | None:
        """Parent-record owner gate for visit create (GH #263 T2).

        ONE query: record → activity, ``activities.master_id == master_key``
        when scoped; ``None`` (admin) → unfiltered existence check.
        """
        stmt = (
            select(Record)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Record.id == record_id)
        )
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def get(self, db_session: AsyncSession, visit_id: str) -> Visit | None:
        """Return a visit by ID, or None if not found."""
        result = await db_session.execute(
            select(Visit).where(Visit.id == visit_id)
        )
        return result.scalar_one_or_none()

    @transactional
    async def create(
        self, db_session: AsyncSession, data: VisitCreate,
    ) -> Visit | None:
        """Create a new visit, then cascade: derive record.status + record.seats.

        Returns None if the parent record doesn't exist.
        Raises HTTPException 409 + ErrorCode.ACTIVITY_AT_CAPACITY if activity is at capacity.

        GH #344 (§4.3): the standalone service (no repository CRUD) marks
        its own journal row explicitly; the recompute hooks' parent-record
        rewrites are cascade writes — never journaled.
        """
        # 1. Verify parent record exists
        record = await db_session.get(Record, data.record_id)
        if not record:
            return None
        # 2. Capacity check
        await check_activity_capacity(db_session, record.activity_id, seats=1)
        # 3. Insert visit
        visit = Visit(**data.model_dump())
        db_session.add(visit)
        await db_session.flush()
        # 4. Cascade via domain functions (no service-to-service dep)
        await recompute_record_status(db_session, visit.record_id)
        await recompute_record_seats(db_session, visit.record_id)
        await db_session.flush()
        await db_session.refresh(visit)
        # GH #239 §3.3: the parent record is rewritten by the recompute hooks
        mark_changed("records")
        # GH #344 (§4.3): explicit own-entity journal row (LAZY audit
        # import — cycle discipline, src/events/entities.py WARNING).
        from src.events.audit import mark_audit, snapshot_pairs_after

        mark_audit(
            entity="visits",
            action="create",
            entity_id=visit.id,
            changes=snapshot_pairs_after("visits", visit),
        )
        return visit

    @transactional
    async def update(
        self, db_session: AsyncSession, visit_id: str, data: VisitUpdate,
    ) -> Visit | None:
        """Full-replace update. Cascade only status (seats unchanged — is_active not in VisitUpdate).

        GH #344 (§4.3): explicit own-entity journal row — field diff over
        the snapshot carriers; the status-cascade parent rewrite is not
        journaled.
        """
        visit = await self.get(db_session, visit_id)
        if not visit:
            return None
        _old = _visit_snapshot(visit)  # §4.2: before the first mutation
        for field, value in data.model_dump().items():
            setattr(visit, field, value)
        visit.updated_at = utc_now()
        await db_session.flush()
        # Cascade: status only (seats: no change — is_active not exposed in VisitUpdate)
        await recompute_record_status(db_session, visit.record_id)
        await db_session.flush()
        await db_session.refresh(visit)
        # GH #239 §3.3: the parent record is rewritten by the recompute hook
        mark_changed("records")
        # GH #344 (§4.3).
        from src.events.audit import mark_audit

        mark_audit(
            entity="visits",
            action="update",
            entity_id=visit.id,
            changes=_visit_pairs(_old, visit) or {},
        )
        return visit

    @transactional
    async def patch(
        self, db_session: AsyncSession, visit_id: str, data: VisitPatch,
    ) -> Visit | None:
        """Partial update — only fields explicitly set in `data` are applied.

        Null-policy (GH #179): an explicit ``null`` on the NOT NULL columns
        ``price``/``status`` is IGNORED ('don't change'); on nullable fields
        (``visitor_id``/``tariff_id``/``custom_price``) it is APPLIED
        (clears the field). Empty body is a full no-op: no ``updated_at``
        bump, no status cascade, no ``mark_changed``.

        Cascade only status (seats unchanged — is_active not in VisitPatch).

        GH #344 (§4.3/§5.1): explicit own-entity journal row — but ONLY
        when a field actually changed (empty body is a full no-op: no
        journal row).
        """
        visit = await self.get(db_session, visit_id)
        if not visit:
            return None
        update_data = data.model_dump(exclude_unset=True)

        # Strip null values for NOT NULL columns — client intent is "don't
        # change", not "set to null" (same approach as UserSettingsService)
        _not_null_fields = {"price", "status"}
        for field in _not_null_fields:
            if field in update_data and update_data[field] is None:
                del update_data[field]

        # Empty body → full no-op (early exit)
        if not update_data:
            return visit

        _old = _visit_snapshot(visit)  # §4.2: before the first mutation
        for field, value in update_data.items():
            setattr(visit, field, value)
        visit.updated_at = utc_now()
        await db_session.flush()
        # Cascade: status only
        await recompute_record_status(db_session, visit.record_id)
        await db_session.flush()
        await db_session.refresh(visit)
        # GH #239 §3.3: the parent record is rewritten by the recompute hook
        mark_changed("records")
        # GH #344 (§4.3).
        from src.events.audit import mark_audit

        mark_audit(
            entity="visits",
            action="update",
            entity_id=visit.id,
            changes=_visit_pairs(_old, visit) or {},
        )
        return visit

    @transactional
    async def delete(self, db_session: AsyncSession, visit_id: str) -> bool:
        """Hard-delete the visit and cascade: derive record.status + record.seats.

        GH #344 (§4.3): explicit own-entity journal row with the delete
        snapshot (§5.1) staged BEFORE the row disappears.
        """
        visit = await self.get(db_session, visit_id)
        if not visit:
            return False
        record_id = visit.record_id
        await db_session.get(Record, record_id, with_for_update=True)
        # GH #344: snapshot staged before the row mutation/deletion (§4.2).
        from src.events.audit import mark_audit, snapshot_pairs_before

        mark_audit(
            entity="visits",
            action="delete",
            entity_id=visit.id,
            changes=snapshot_pairs_before("visits", visit),
        )
        await db_session.delete(visit)
        await db_session.flush()
        # Cascade via domain functions
        record = await recompute_record_seats(db_session, record_id)
        if record is not None and record.seats == 0:
            code = ErrorCode.RECORD_LAST_VISIT
            raise HTTPException(
                status_code=409,
                detail=ErrorDetail(code=code, message=ERROR_MESSAGES[code]).model_dump(),
            )
        await recompute_record_status(db_session, record_id)
        await db_session.flush()
        # GH #239 §3.3: the parent record is rewritten by the recompute hooks
        mark_changed("records")
        return True

    @transactional
    async def update_status(
        self, db_session: AsyncSession, visit_id: str, status: str,
    ) -> Visit | None:
        """Update a visit's status and re-derive the parent record's status.

        GH #344 (§4.3): explicit own-entity journal row (status diff; a
        no-op re-set of the same status writes nothing).
        """
        visit = await self.get(db_session, visit_id)
        if not visit:
            return None
        _old_status = visit.status
        visit.status = status
        visit.updated_at = utc_now()
        # Use the domain function instead of inlined logic
        await recompute_record_status(db_session, visit.record_id)
        await db_session.flush()
        await db_session.refresh(visit)
        # GH #239 §3.3: the parent record is rewritten by the recompute hook
        mark_changed("records")
        # GH #344 (§4.3).
        if _old_status != visit.status:
            from src.events.audit import mark_audit

            mark_audit(
                entity="visits",
                action="update",
                entity_id=visit.id,
                changes={"status": [_old_status, visit.status]},
            )
        return visit

    # ── GH #171 Task 2 — scenario building blocks (no transaction) ──────

    async def delete_visits_by_record(
        self, db_session: AsyncSession, record_id: str, *, mark_visits: bool = True,
    ) -> None:
        """Remove ALL visits of one record — WITHOUT committing, no recalc.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4): the caller's
        scenario owns the transaction boundary AND the recalculation
        timing (seats/status recomputes belong to the scenario, interleaved
        before the replacement batch). Value-typed input (``record_id``);
        the set-based DELETE lives in the owner repository
        (``VisitRepository.delete_by_record_id`` — one statement, no
        per-row loop). Marks the helper's OWN entity ("visits") — unless
        ``mark_visits=False`` (the caller publishes the entity itself or
        folds the change into its own batch); outside an active
        transaction the mark is a no-op.
        """
        await self._repository.delete_by_record_id(db_session, record_id)
        if mark_visits:
            mark_changed("visits")

    async def delete_visits_by_record_ids(
        self, db_session: AsyncSession, record_ids: ModelList[str],
    ) -> None:
        """Remove ALL visits of the given records — WITHOUT committing, no recalc.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4, GH #325): the
        caller's scenario owns the transaction boundary AND the
        recalculation timing — nothing is recomputed here. Value-typed
        input (``record_ids``); the set-based DELETE lives in the owner
        repository (``VisitRepository.delete_by_record_ids`` — ONE
        ``IN``-statement, no per-row loop). An empty id set is a no-op
        (no query issued). Marks the helper's OWN entity ("visits");
        outside an active transaction the mark is a no-op.
        """
        if not record_ids:
            return
        await self._repository.delete_by_record_ids(db_session, record_ids)
        mark_changed("visits")

    async def delete_visits_by_visitor(
        self, db_session: AsyncSession, visitor_id: str, *, mark_visits: bool = True,
    ) -> None:
        """Remove ALL visits of one visitor in a batch + recompute the
        affected records — WITHOUT committing.

        Non-transactional scenario building block (canon rules 3-4, GH #327
        Task 1; recompute added by GH #324 §5 — «единый строительный блок»):
        collect the affected ``record_id``s → ONE bulk delete of the
        visitor's visits (``VisitRepository.delete_by_visitor_id``, canon
        rule 1) → for each affected record ``recompute_record_seats`` +
        ``recompute_record_status`` (the same domain functions the
        single-visit delete path uses), so the invariant «визит удалён →
        запись пересчитана» holds for the batch too. Consumers: the
        Visitor executor (``(Visitor, "visits")`` handler), the standalone
        ``VisitorService.delete`` and the ``usecases.clients.delete_client``
        scenario (GH #327). Value-typed input (``visitor_id``).

        Marks SSE ``visits`` (unless ``mark_visits=False`` — the caller
        owns the grid) + ``records`` (the recomputed parents, like the
        single path); outside an active transaction the marks are a no-op.

        Empty visitor (no visits) → full no-op: no DELETE, no recompute,
        no marks (the early exit on the empty ``record_id`` set — no idle
        recompute calls).
        """
        result = await db_session.execute(
            select(Visit.record_id).where(Visit.visitor_id == visitor_id).distinct()
        )
        record_ids = list(result.scalars().all())
        if not record_ids:
            return  # empty visitor — nothing affected, nothing to recompute.

        await self._repository.delete_by_visitor_id(db_session, visitor_id)
        for record_id in record_ids:
            await recompute_record_seats(db_session, record_id)
            await recompute_record_status(db_session, record_id)
        if mark_visits:
            mark_changed("visits")
        mark_changed("records")

    async def create_visits_bulk(
        self, db_session: AsyncSession, record_id: str, items: VisitItemList,
        *, mark_visits: bool = True,
    ) -> None:
        """Insert a BATCH of visits from VALUE payloads — no commit, no recalc.

        Non-transactional scenario building block (canon rules 2-4,
        GH #171 Task 3 fix): the caller passes ``VisitItem`` payloads plus
        the owning ``record_id`` — never ORM rows — so the usecases layer
        stays free of ORM-model imports. The SERVICE builds the rows (its
        own entity — allowed) and delegates insertion to the owner
        repository (``VisitRepository.create_bulk`` — insertmanyvalues,
        no per-row loop). Capacity/cascade/recalculation timing is the
        scenario's job — nothing is recomputed here. Marks the helper's
        OWN entity ("visits") — unless ``mark_visits=False`` (the caller
        publishes the entity itself or folds the change into its own
        batch); outside an active transaction the mark is a no-op.
        """
        rows = [
            Visit(
                record_id=record_id,
                visitor_id=item.visitor_id,
                tariff_id=item.tariff_id,
                price=item.price,
                custom_price=item.custom_price,
                status=item.status.value,
            )
            for item in items
        ]
        await self._repository.create_bulk(db_session, rows)
        if mark_visits:
            mark_changed("visits")


@lru_cache
def get_visit_service() -> VisitService:
    """Returns a singleton VisitService over the OWNER repository (GH #171 T1)."""
    return VisitService(get_visit_repository())
