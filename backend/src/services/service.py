"""Business logic for service CRUD operations with nested tariffs and tags."""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from sqlalchemy import Select, asc, delete, exists, not_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import contains_eager, joinedload, selectinload

from src.core.config import settings
from src.domain.errors import BareListLimitExceededError
from src.domain.site_booking import (
    SITE_BOOKING_SLOT_MINUTES,
    SITE_INDIVIDUAL_BOOKING_PRICE,
    slot_times,
)
from src.domain.sorting import services_specialty_join
from src.errors import ErrorCode, ErrorDetail
from src.models.enums import ArchiveStatus, TariffAudience, TariffType
from src.models.location import Location
from src.models.material import Material
from src.models.service import Service
from src.models.service_material import ServiceMaterial
from src.models.specialty import Specialty
from src.models.tag import service_tags
from src.models.tariff import Tariff
from src.repositories.generic import ArchiveRepository, get_archive_repository
from src.repositories.search import SearchField, ids_in_predicate, search_predicate
from src.schemas.common import PaginatedResponse
from src.schemas.service import (
    IndividualBookingLocation,
    IndividualBookingOptionsResponse,
    IndividualBookingSchedule,
    IndividualBookingService,
    IndividualBookingTariff,
    ServiceCreate,
    ServiceMaterialLinkIn,
    ServicePatch,
    ServicePublicMaterial,
    ServicePublicResponse,
    ServicePublicTariff,
    ServiceResponse,
    ServiceUpdate,
    TariffUpdate,
)
from src.services.decorators import transactional
from src.services.generic import BARE_LIST_MAX_ROWS, ArchiveService

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from src.domain.sorting import SortExpr
    from src.repositories.generic import ModelList

# GH #344: journaled field set for an explicit service mark (§5.1) — the
# scalar columns a user action can change; free-text fields
# (``description``/``record_info``) never survive serialization (§5.1),
# and the nested tariffs/tag_ids/materials are non-canonical cascade
# children (never journaled, §4.2). GH #599: ``specialty_id`` — the
# journaled scalar is the reference (the display title lives in the
# dictionary; reading it off the relationship here would lazy-load
# under async SQLAlchemy). GH #606: ``is_public`` joins the
# list — a visibility toggle writes an audit line, and a flag-only PUT
# is not an empty diff (spec §3.6).
_SERVICE_MARK_FIELDS = (
    "title",
    "use_online_title",
    "online_title",
    "description",
    "image_url",
    "specialty_id",
    "min_age",
    "max_age",
    "print_age_label",
    "duration",
    "record_info",
    "is_public",
)


def _service_mark(
    service: Service, action: str, old: dict[str, Any] | None = None
) -> None:
    """Stage ONE journal row for a direct service write (spec §4.3).

    The full ``create``/``update``/``patch`` overrides write the row
    around the repository (nested tariffs/tags/materials), so repo
    auto-collection never fires — this explicit mark is the row's only
    journal source. ``old=None`` → create mark (after-snapshot pairs over
    the signature fields, the shape a repo-riding create stages);
    otherwise update pairs over the fields that actually changed (§5.1 —
    an EMPTY raw diff is a no-op: no row at all, payload presence alone
    never journals). LAZY audit import — cycle discipline
    (src/events/entities.py WARNING).
    """
    from src.events.audit import diff_pairs, mark_audit, snapshot_pairs_after

    if old is None:
        changes: dict[str, Any] | None = snapshot_pairs_after("services", service)
    else:
        diff = diff_pairs(_SERVICE_MARK_FIELDS, old, service)
        if not diff:
            # §5.1 «No-op не журналируется»: nothing effectively changed
            # (value comparison over the journaled scalars, free text
            # included — mirrors ``BaseRepository._raw_diff`` skip and
            # ``_record_diff`` gating) — no journal row at all.
            return
        changes = diff
    mark_audit(
        entity="services",
        action=action,
        entity_id=service.id,
        changes=changes,
    )


class ServiceService(ArchiveService[ServiceCreate, ServiceUpdate, ServiceResponse]):
    """Service service with eager-loaded tariffs/tags and nested create/update.

    ``list`` builds its statement inline (status + ``q`` + ``material_id``
    predicates + eager-load ``selectinload`` options for ``tariffs``/``tags``
    /``service_materials``) and rides the repo ``list_entity`` row core, so
    ``ServiceResponse`` validation doesn't hit ``MissingGreenlet`` under
    async SQLAlchemy (spec §4.1) and every predicate lands BEFORE the
    COUNT. ``list_all`` keeps its inline eager-load probe (spec non-goal —
    the unpaginated /all path doesn't route through the repo either).
    """

    # GH #599 §4.3: ``specialty_id`` replaces ``specialty`` — a NOT NULL
    # FK, so the PATCH strip set carries it. The explicit-null case never
    # reaches this strip: the ``ServicePatch`` schema validator rejects
    # it with 422 (обнуление невозможно — spec §4.3).
    # GH #606: is_public is NOT NULL — a PATCH null means 'don't change'
    # (mirror of LocationService, #601).
    NOT_NULL_FIELDS = {"title", "use_online_title", "description", "image_url", "specialty_id", "min_age", "duration", "record_info", "is_public"}

    # GH #212 search matrix (spec §5.2): substring on title/description
    # (each field ilike'd separately), exact id equality when q parses as
    # a full UUID (deep-link prerequisite #216).
    search_fields = [
        SearchField(Service.title),
        SearchField(Service.description),
        SearchField(Service.id, kind="uuid"),
    ]

    async def _validate_specialty_id(
        self, db_session: AsyncSession, specialty_id: str
    ) -> None:
        """Explicit prevalidation (GH #599 §4.3, the materials #223
        pattern): an unknown ``specialty_id`` → 422 VALIDATION_ERROR
        naming the id — never a raw FK IntegrityError from the flush."""
        found = (
            await db_session.execute(
                select(Specialty.id).where(Specialty.id == specialty_id)
            )
        ).scalar_one_or_none()
        if found is None:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=f"Unknown specialty_id: {specialty_id}",
                ).model_dump(),
            )

    @staticmethod
    def _validate_online_title(*, enabled: bool, title: str | None) -> None:
        if enabled and not title:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message="Укажите название для онлайн записи, если включено онлайн-название",
                ).model_dump(),
            )

    def __init__(
        self, repository: ArchiveRepository, model: type[Service]
    ) -> None:
        super().__init__(repository, model, response_schema=ServiceResponse)

    async def list(
        self,
        db_session: AsyncSession,
        page: int = 1,
        per_page: int = 20,
        order_by: Sequence[SortExpr] | None = None,
        q: str | None = None,
        ids: Sequence[UUID] | None = None,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        material_id: str | None = None,
        **filters: Any,
    ) -> PaginatedResponse[ServiceResponse]:
        """Return services filtered by archive status, with tariffs and tags.

        Builds the statement inline (mirroring ``list_all``) and rides the
        repo ``list_entity`` row core: the eager-load ``selectinload``
        options for ``tariffs``/``tags``/``service_materials`` keep
        ``ServiceResponse`` validation off lazy loads under async SQLAlchemy
        (spec §4.1), and the COUNT runs on the predicate-bearing subquery so
        ``total`` always reflects every filter.

        ``q`` (GH #212) narrows rows via ``search_predicate`` over
        ``self.search_fields``; ``ids`` (GH #232 §3.1) is the typed
        ``?id=`` set narrowing (shared helper).

        ``material_id`` (GH #223 spec §5) adds a join predicate —
        ``Service.id.in_(SELECT service_id FROM service_materials WHERE
        material_id = :material_id)`` — which CANNOT ride the generic repo
        ``filters`` dict (column-equality via ``getattr(table, key)``
        only, ``repositories/generic.py``); hence the inline statement.
        Unknown-but-valid id simply matches no rows (filter semantics).

        GH #599 §4.3 (no N+1): the statement LEFT-JOINs ``specialties``
        (the shared ``services_specialty_join`` criterion — the same
        join the ``specialty`` sort key orders by) and eager-loads the
        relationship from it via ``contains_eager``: the display title
        rides the list SELECT, zero per-row queries.
        """
        stmt = services_specialty_join(select(Service)).options(
            selectinload(Service.tariffs),
            selectinload(Service.tags),
            selectinload(Service.service_materials).joinedload(ServiceMaterial.material),
            contains_eager(Service.specialty_ref),
        )
        if status == ArchiveStatus.ACTIVE:
            stmt = stmt.where(Service.is_active)
        elif status == ArchiveStatus.ARCHIVED:
            stmt = stmt.where(not_(Service.is_active))
        # GH #232 §3.1: typed ``?id=`` set narrowing (shared helper).
        id_pred = ids_in_predicate(Service.id, ids)
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        if q is not None:
            stmt = stmt.where(search_predicate(q, self.search_fields))
        for key, value in filters.items():
            if value is not None:
                stmt = stmt.where(getattr(Service, key) == value)
        if material_id is not None:
            stmt = stmt.where(
                Service.id.in_(
                    select(ServiceMaterial.service_id).where(
                        ServiceMaterial.material_id == material_id
                    )
                )
            )
        items_orm, total = await self._repository.list_entity(
            db_session,
            stmt,
            order_by=order_by,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [ServiceResponse.model_validate(s) for s in items_orm]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def list_all(
        self,
        db_session: AsyncSession,
        order_by: Sequence[SortExpr] | None = None,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        **filters: Any,
    ) -> ModelList[ServiceResponse]:
        """Unpaginated list of services with tariffs/tags eagerly loaded.

        Mirrors the ``list()`` override: the eager-load (``selectinload``) is
        MANDATORY because ``ServiceResponse`` nests tariffs and tags, and
        validating it from lazily-loaded relationships under async SQLAlchemy
        crashes with ``MissingGreenlet`` (spec §4.1). The base
        ``_list_stmt`` has no ``.options(...)``, so the override builds the
        select inline with the same archive-status + equality-filter clauses.
        Enforces ``BARE_LIST_MAX_ROWS`` via the LIMIT+1 probe. Materials
        links are eager-loaded too (GH #223 spec §3.1); the specialty
        display title rides the same LEFT JOIN as in ``list`` (GH #599
        §4.3 — ``contains_eager`` over ``services_specialty_join``).
        """
        stmt = services_specialty_join(select(Service)).options(
            selectinload(Service.tariffs),
            selectinload(Service.tags),
            selectinload(Service.service_materials).joinedload(ServiceMaterial.material),
            contains_eager(Service.specialty_ref),
        )
        if status == ArchiveStatus.ACTIVE:
            stmt = stmt.where(Service.is_active)
        elif status == ArchiveStatus.ARCHIVED:
            stmt = stmt.where(not_(Service.is_active))
        for key, value in filters.items():
            if value is not None:
                stmt = stmt.where(getattr(Service, key) == value)
        if order_by is not None:
            stmt = stmt.order_by(*order_by)
        result = await db_session.execute(stmt.limit(BARE_LIST_MAX_ROWS + 1))
        rows = list(result.scalars().all())
        if len(rows) > BARE_LIST_MAX_ROWS:
            raise BareListLimitExceededError(Service.__tablename__, BARE_LIST_MAX_ROWS)
        return [ServiceResponse.model_validate(s) for s in rows]

    # GH #171 precedent (``RecordService.list``): ``get``/``create``/
    # ``update``/``patch`` deliberately REPLACE the GenericService
    # validated-schema contract — they return/accept the eager-loaded ORM
    # ``Service`` (``create``/``update``/``patch`` mutate the instance and
    # re-read it through ``get``; the router's ``response_model`` performs
    # the schema validation). Documented, intentional override narrowing.
    async def get(  # type: ignore[override]
        self, db_session: AsyncSession, id: str
    ) -> Service | None:
        """Return a service by ID with tariffs, tags, materials, and the
        linked specialty, or None. The specialty rides a many-to-one
        ``joinedload`` (GH #599 §4.3 — single query, no N+1)."""
        result = await db_session.execute(
            select(Service)
            .where(Service.id == id)
            .options(
                selectinload(Service.tariffs),
                selectinload(Service.tags),
                selectinload(Service.service_materials).joinedload(ServiceMaterial.material),
                joinedload(Service.specialty_ref),
            )
        )
        return result.scalar_one_or_none()

    async def _replace_service_materials(
        self,
        db_session: AsyncSession,
        service_id: str,
        items: ModelList[ServiceMaterialLinkIn],
    ) -> None:
        """Hard-replace the service's material links (GH #223 spec §4).

        Mirrors the tag replace loop, with two deliberate deviations:
        ids are pre-validated (unknown ``material_id`` → 422 VALIDATION_ERROR
        naming the ids — tags rely on the DB FK violation instead), and each
        link carries a ``note`` that normalizes whitespace-only text to NULL
        (spec §4). Duplicate ids within one list → 422 (the composite PK
        would reject them anyway; fail fast with a clearer message).
        """
        if not items:
            await db_session.execute(
                delete(ServiceMaterial).where(ServiceMaterial.service_id == service_id)
            )
            return

        ids = [i.material_id for i in items]
        if len(set(ids)) != len(ids):
            duplicates = sorted({mid for mid in ids if ids.count(mid) > 1})
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=f"Duplicate material ids in 'materials': {', '.join(duplicates)}",
                ).model_dump(),
            )

        found = (
            await db_session.execute(select(Material.id).where(Material.id.in_(ids)))
        ).scalars().all()
        missing = set(ids) - set(found)
        if missing:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=f"Unknown material ids: {', '.join(sorted(missing))}",
                ).model_dump(),
            )

        await db_session.execute(
            delete(ServiceMaterial).where(ServiceMaterial.service_id == service_id)
        )
        for i in items:
            note = (i.note or "").strip() or None  # whitespace-only → NULL (spec §4)
            db_session.add(
                ServiceMaterial(
                    service_id=service_id, material_id=i.material_id, note=note
                )
            )

    async def _apply_tariff_diff(
        self,
        db_session: AsyncSession,
        service_id: str,
        rows: Sequence[TariffUpdate],
    ) -> None:
        """Apply the id-keyed tariff diff for one service (GH #357 spec §2).

        Per row: ``id`` found among THIS service's tariffs → ``UPDATE`` in
        place (id stable); no ``id`` → ``INSERT``; ``id`` not found (foreign
        or stale) → 422 ``VALIDATION_ERROR`` naming the row index — the same
        convention as the duplicate-id schema validator (Task 1). Rows
        absent from the payload → ``DELETE``; empty ``rows`` clears all,
        which is exactly the PUT-absent-field contract (full replace).

        Ordering: ids are validated BEFORE any mutation, and the whole diff
        rides the caller's ``@transactional`` boundary — one commit, or one
        rollback that leaves the stored tariffs untouched on 422. The bulk
        ``DELETE`` runs before the ORM updates/inserts, so autoflushed
        fresh id-less rows can never match it. Duplicate ids (schema-
        rejected upstream, Task 1) cannot blow the diff up: the same row
        is simply updated twice — last write wins, no duplicate insert.
        """
        result = await db_session.execute(select(Tariff).where(Tariff.service_id == service_id))
        existing = {tariff.id: tariff for tariff in result.scalars().all()}
        for index, row in enumerate(rows):
            if row.id is not None and row.id not in existing:
                raise HTTPException(
                    status_code=422,
                    detail=ErrorDetail(
                        code=ErrorCode.VALIDATION_ERROR,
                        message=f"tariffs[{index}]: unknown tariff id '{row.id}'",
                    ).model_dump(),
                )

        # DELETE branch — rows missing from the payload (empty ``keep_ids``
        # narrows the predicate to "every row of the service").
        keep_ids = {row.id for row in rows if row.id is not None}
        delete_stmt = delete(Tariff).where(Tariff.service_id == service_id)
        if keep_ids:
            delete_stmt = delete_stmt.where(Tariff.id.not_in(keep_ids))
        await db_session.execute(delete_stmt)

        # UPDATE + INSERT branches.
        for row in rows:
            if row.id is None:
                db_session.add(Tariff(service_id=service_id, **row.model_dump(exclude={"id"})))
            else:
                tariff = existing[row.id]
                excluded = {"id"}
                if "show_in_web" not in row.model_fields_set:
                    excluded.add("show_in_web")
                for key, value in row.model_dump(exclude=excluded).items():
                    setattr(tariff, key, value)

    @transactional
    # ORM contract — see the ``get`` block above.
    async def create(  # type: ignore[override]
        self, db_session: AsyncSession, data: ServiceCreate
    ) -> Service:
        """Create service with nested tariffs, tag links, and material links."""
        tag_ids = data.tag_ids
        tariff_data = data.tariffs
        self._validate_online_title(enabled=data.use_online_title, title=data.online_title)
        # GH #599: the direction reference is prevalidated (unknown id →
        # 422) and narrowed to the String(36) column value (UUID → str).
        await self._validate_specialty_id(db_session, str(data.specialty_id))
        service_data = data.model_dump(exclude={"tariffs", "tag_ids", "materials"})
        service_data["specialty_id"] = str(service_data["specialty_id"])

        service = Service(**service_data)
        db_session.add(service)
        await db_session.flush()

        # Create tariffs
        for td in tariff_data:
            tariff = Tariff(service_id=service.id, **td.model_dump())
            db_session.add(tariff)

        # Link tags
        if tag_ids:
            for tid in tag_ids:
                await db_session.execute(
                    service_tags.insert().values(
                        service_id=service.id, tag_id=tid
                    )
                )

        # Link materials (GH #223 spec §4)
        if data.materials:
            await self._replace_service_materials(
                db_session, service.id, data.materials
            )

        await db_session.flush()
        # GH #344 (§4.3): this override writes the row around the
        # repository (nested tariffs/tags/materials) — auto-collection
        # never fires, so the explicit mark is the row's only journal
        # source; the nested children are never journaled (§4.2).
        _service_mark(service, "create")
        result = await self.get(db_session, service.id)
        if result is None:  # pragma: no cover — the row was flushed above
            raise RuntimeError("created service row vanished before re-read")
        return result

    @transactional
    # ORM contract — see the ``get`` block above.
    async def update(  # type: ignore[override]
        self, db_session: AsyncSession, id: str, data: ServiceUpdate
    ) -> Service | None:
        """Full-update: replaces attributes, tag links, and material links.

        Tariffs go through the id-keyed diff (GH #357): known id updated
        in place, id-less inserted, missing deleted; the absent field (=
        empty list by the schema default) clears all — full replace.
        """
        service = await self.get(db_session, id)
        if not service:
            return None

        tag_ids = data.tag_ids
        tariff_data = data.tariffs
        # GH #599: PUT is a full replace — the direction reference is
        # required, prevalidated, and narrowed to the column value.
        await self._validate_specialty_id(db_session, str(data.specialty_id))
        self._validate_online_title(enabled=data.use_online_title, title=data.online_title)
        update_data = data.model_dump(exclude={"tariffs", "tag_ids", "materials"})
        if "print_age_label" not in data.model_fields_set:
            update_data.pop("print_age_label", None)
        update_data["specialty_id"] = str(update_data["specialty_id"])

        # GH #344 (§4.2): the "before" half of the diff is fixed BEFORE
        # the first in-session mutation.
        _old = {f: getattr(service, f) for f in _SERVICE_MARK_FIELDS}
        for key, value in update_data.items():
            setattr(service, key, value)

        # GH #357: tariffs — id-keyed diff, one transaction via the
        # @transactional decorator wrapping this method.
        await self._apply_tariff_diff(db_session, service.id, tariff_data)

        await db_session.execute(
            delete(service_tags).where(service_tags.c.service_id == id)
        )
        if tag_ids:
            for tid in tag_ids:
                await db_session.execute(
                    service_tags.insert().values(
                        service_id=service.id, tag_id=tid
                    )
                )

        # Materials: hard-replace ([] clears — same semantics as tag_ids, GH #223 §4)
        await self._replace_service_materials(db_session, id, data.materials)

        await db_session.flush()
        # GH #344 (§4.3): explicit mark — the user action rewrote the row
        # (PUT semantics); pairs carry only the changed scalar fields, a
        # same-value PUT self-gates to NO row (§5.1, mirrors the repo
        # ``_raw_diff`` skip).
        _service_mark(service, "update", _old)
        db_session.expunge(service)
        return await self.get(db_session, id)

    @transactional
    # ORM contract — see the ``get`` block above.
    async def patch(  # type: ignore[override]
        self, db_session: AsyncSession, id: str, data: ServicePatch
    ) -> Service | None:
        """Partial-update a service — only sent fields are changed.

        Scalar fields: applied via exclude_unset. NOT NULL fields
        with null values are silently stripped.

        tag_ids: if sent → hard-replace all tag links (delete + insert).
        If not sent → existing tag links are preserved.

        tariffs: if sent (even if empty list) → id-keyed diff (GH #357:
        known id updated in place, id-less inserted, missing deleted;
        [] clears all). If not sent or null → existing tariffs are
        preserved.

        materials (GH #223 spec §4): absent/null → existing links preserved;
        sent (incl. []) → hard-replace; [] → clear all.

        Journal (§5.1): a PATCH that changes no journaled scalar (empty
        body, same values, tag_ids/tariffs/materials-only) writes NO row.
        """
        service = await self.get(db_session, id)
        if not service:
            return None

        data_dict = data.model_dump(exclude_unset=True)
        self._validate_online_title(
            enabled=data_dict.get("use_online_title", service.use_online_title),
            title=data_dict.get("online_title", service.online_title),
        )

        # Separate tag_ids, tariffs, and materials from scalar fields
        # (tariffs/materials MUST be popped: nested rows are applied via
        # their own helpers below, never via setattr).
        tag_ids = data_dict.pop("tag_ids", None)
        data_dict.pop("tariffs", None)
        data_dict.pop("materials", None)

        # GH #599 §4.3: a sent ``specialty_id`` is prevalidated (unknown
        # id → 422) and narrowed to the column value; the explicit-null
        # case never lands here — the ``ServicePatch`` schema validator
        # rejects it with 422 (обнуление невозможно). An absent field
        # stays out of ``data_dict`` (exclude_unset) → direction kept.
        if "specialty_id" in data_dict:
            await self._validate_specialty_id(db_session, str(data_dict["specialty_id"]))
            data_dict["specialty_id"] = str(data_dict["specialty_id"])

        # Strip NOT NULL fields sent as null
        for field in self.NOT_NULL_FIELDS:
            if field in data_dict and data_dict[field] is None:
                del data_dict[field]

        # GH #344 (§4.2): "before" half fixed before the first mutation.
        _old = {f: getattr(service, f) for f in _SERVICE_MARK_FIELDS}

        # Apply scalar fields
        for key, value in data_dict.items():
            setattr(service, key, value)

        # Handle tag_ids: if sent (even if empty list), hard-replace links
        if tag_ids is not None:
            await db_session.execute(
                delete(service_tags).where(service_tags.c.service_id == id)
            )
            if tag_ids:
                for tid in tag_ids:
                    await db_session.execute(
                        service_tags.insert().values(
                            service_id=id, tag_id=tid
                        )
                    )

        # Handle tariffs: sent (even if empty list) → id-keyed diff
        # (GH #357); not sent or null → preserved. ``data.tariffs`` (the
        # parsed objects, not the popped dump) drives the trigger: the
        # schema default is None for both the absent and the null field.
        if data.tariffs is not None:
            await self._apply_tariff_diff(db_session, id, data.tariffs)

        # Handle materials: sent (incl. []) → hard-replace; absent/null → preserve
        if data.materials is not None:
            await self._replace_service_materials(db_session, id, data.materials)

        await db_session.flush()
        # GH #344 (§4.3/§5.1): the mark self-gates on the raw scalar
        # diff — a PATCH that changes no journaled scalar (empty body,
        # same values, or tag_ids/tariffs/materials-only churn) writes
        # NO row; a real change journals the changed-scalar diff (free
        # text counts for detection, never enters the snapshot).
        _service_mark(service, "update", _old)
        db_session.expunge(service)
        return await self.get(db_session, id)


@lru_cache
def get_service_service() -> ServiceService:
    """Returns a singleton ServiceService."""
    return ServiceService(get_archive_repository(), Service)


async def list_public_services_view(
    db_session: AsyncSession,
) -> list[ServicePublicResponse]:
    """``/api/v1/public/services`` anonymous dictionary (ADR-015, #606).

    Modeled on ``list_public_locations_view`` (the #601 precedent) with
    the eager-load half taken from ``ServiceService.list_all`` (spec
    §3.2): the public schema NESTS tariffs/tags/materials, so the
    statement carries the same ``selectinload`` options — a naive copy
    of the locations view would crash under async SQLAlchemy with
    ``MissingGreenlet`` on the first lazy load. FORCED visibility: only
    rows that are BOTH active (``is_active``) and shown on the site
    (``is_public``, NOT NULL since the #606 flag — the #601 mirror)
    leave the server. The shared ``ServiceService.list`` / ``list_all``
    are NOT touched (the admin grid rides them — hidden stays fully
    working inside the admin).

    Item assembly is an EXPLICIT mapper (the ``MyPhotoItem`` /
    ``PhotoPublicResponse`` #493 precedent), never ``model_validate``
    over the ORM object: pydantic will not turn a ``Tag`` into ``str``,
    so tags are built as ``sorted(tag.title)`` strings server-side.
    Materials keep the staff-contract order ``title ASC, id ASC``;
    tariffs inherit the relationship order (no separate ``order_by``
    there either). Nested rows have no archive path of their own — they
    travel exactly as the staff contract shows them (spec §3.2
    invariant).

    Bare array canon of ``/all`` (spec §3.2): no parameters, no
    envelope, pinned order ``title ASC, id ASC`` (the staff-list order
    without explicit ``sort_by``), the ``BARE_LIST_MAX_ROWS`` ceiling
    via the same LIMIT+1 probe (the 1001st row raises
    ``BareListLimitExceededError`` → 422 in the router).
    """

    def _public_material(sm: ServiceMaterial) -> ServicePublicMaterial:
        return ServicePublicMaterial(
            title=sm.material.title,
            description=sm.material.description,
            note=sm.note,
        )

    def _public_item(service: Service) -> ServicePublicResponse:
        active_tariffs = [t for t in service.tariffs if t.is_active]
        web_tariffs = [t for t in active_tariffs if t.show_in_web]
        return ServicePublicResponse(
            id=service.id,
            title=service.online_title if service.use_online_title and service.online_title else service.title,
            description=service.description,
            image_url=service.image_url,
            specialty=service.specialty,
            min_age=service.min_age,
            max_age=service.max_age,
            tariffs=[
                ServicePublicTariff(
                    id=t.id, title=t.title, price=t.price,
                    # Описание тарифа публично (решение владельца от
                    # 07.12.2026): форма записи показывает текст
                    # описания строкой ниже названия тарифа.
                    description=t.description,
                    # The column is String (the audience recipe) — coerce
                    # to the enum explicitly; garbage fails loudly here.
                    tariff_type=TariffType(t.tariff_type),
                )
                for t in web_tariffs
            ],
            group_booking_unavailable=(
                len(web_tariffs) != len(active_tariffs)
                and not any(t.tariff_type == TariffType.GROUP for t in web_tariffs)
            ),
            materials=[
                _public_material(sm)
                for sm in sorted(
                    service.service_materials,
                    key=lambda sm: (sm.material.title, sm.material.id),
                )
            ],
            tags=sorted(tag.title for tag in service.tags),
        )

    stmt = (
        select(Service)
            .where(Service.is_active.is_(True), Service.is_public.is_(True))
        .options(
            selectinload(Service.tariffs),
            selectinload(Service.tags),
            selectinload(Service.service_materials).joinedload(ServiceMaterial.material),
            # GH #599+#606 post-merge: ``_public_item`` reads the display
            # property ``service.specialty`` — over ``specialty_ref`` — so
            # the relationship MUST ride the statement (the ``get``
            # precedent); under async SQLAlchemy the implicit lazy load
            # raises MissingGreenlet on the first mapped row.
            joinedload(Service.specialty_ref),
        )
        .order_by(asc(Service.title), asc(Service.id))
        .limit(BARE_LIST_MAX_ROWS + 1)
    )
    result = await db_session.execute(stmt)
    rows = list(result.scalars().all())
    if len(rows) > BARE_LIST_MAX_ROWS:
        raise BareListLimitExceededError(Service.__tablename__, BARE_LIST_MAX_ROWS)
    return [_public_item(service) for service in rows]


def _individual_booking_services_stmt() -> Select[tuple[Service]]:
    """Eligible services of the site individual booking (GH #761 — the rule
    lives in ``services.md``): public AND active, holding at least one ACTIVE
    tariff of type ``individual``. ONE statement for the options list and for
    the booking check, so the two never disagree."""
    return (
        select(Service)
        .where(
            Service.is_active.is_(True),
            Service.is_public.is_(True),
            exists().where(
                Tariff.service_id == Service.id,
                Tariff.is_active.is_(True),
                Tariff.show_in_web.is_(True),
                Tariff.tariff_type == TariffType.INDIVIDUAL,
            ),
        )
        .options(selectinload(Service.tariffs))
    )


def cheapest_individual_tariff(tariffs: Sequence[Tariff]) -> Tariff | None:
    """The service's active ``individual`` tariff with the lowest price; a tie
    goes to the smaller id (GH #761 §2)."""
    individual = [
        t
        for t in tariffs
        if t.is_active and t.show_in_web and TariffType(t.tariff_type) is TariffType.INDIVIDUAL
    ]
    return min(individual, key=lambda t: (t.price, t.id)) if individual else None


def cheapest_group_tariff(tariffs: Sequence[Tariff], audience: TariffAudience) -> Tariff | None:
    """The service's active ``group`` tariff of the audience with the lowest
    price; a tie goes to the smaller id (the ``individual`` sibling's rule,
    GH #832)."""
    group = [
        t
        for t in tariffs
        if t.is_active
        and t.show_in_web
        and TariffType(t.tariff_type) is TariffType.GROUP
        and TariffAudience(t.audience) is audience
    ]
    return min(group, key=lambda t: (t.price, t.id)) if group else None


def individual_booking_adult_tariff(tariffs: Sequence[Tariff]) -> Tariff | None:
    """Use the adult group tariff, or the shared group tariff when needed."""
    return cheapest_group_tariff(tariffs, TariffAudience.ADULT) or cheapest_group_tariff(
        tariffs, TariffAudience.ALL
    )


def _option_tariff(tariff: Tariff | None) -> IndividualBookingTariff | None:
    """The wire form of an optional tariff (GH #832)."""
    return None if tariff is None else IndividualBookingTariff(id=tariff.id, price=tariff.price)


async def list_individual_booking_options_view(
    db_session: AsyncSession,
) -> IndividualBookingOptionsResponse:
    """``GET /api/v1/public/individual-booking-options`` (GH #761 §2) — the
    anonymous dictionary of the site individual booking form.

    Explicit mapper, never ``model_validate`` over the ORM object (the
    public dictionaries precedent). Order ``title ASC, id ASC``; a service
    whose duration does not fit the working day is left out — the site
    could not offer a single start for it. The ``BARE_LIST_MAX_ROWS``
    ceiling rides the same LIMIT+1 probe as every bare list.
    """
    stmt = (
        _individual_booking_services_stmt()
        .order_by(asc(Service.title), asc(Service.id))
        .limit(BARE_LIST_MAX_ROWS + 1)
    )
    rows = list((await db_session.execute(stmt)).scalars().all())
    if len(rows) > BARE_LIST_MAX_ROWS:
        raise BareListLimitExceededError(Service.__tablename__, BARE_LIST_MAX_ROWS)

    services: list[IndividualBookingService] = []
    for service in rows:
        tariff = cheapest_individual_tariff(service.tariffs)
        if tariff is None:
            continue  # unreachable: the statement filter guarantees one
        if not slot_times(
            settings.SITE_BOOKING_WORK_START,
            settings.SITE_BOOKING_WORK_END,
            service.duration,
            SITE_BOOKING_SLOT_MINUTES,
        ):
            continue  # the service does not fit inside the working day
        services.append(
            IndividualBookingService(
                service_id=service.id,
                title=service.title,
                duration_minutes=service.duration,
                tariff=IndividualBookingTariff(id=tariff.id, price=SITE_INDIVIDUAL_BOOKING_PRICE),
                adult_tariff=_option_tariff(
                    individual_booking_adult_tariff(service.tariffs)
                ),
                kid_tariff=_option_tariff(
                    cheapest_group_tariff(service.tariffs, TariffAudience.KID)
                ),
            )
        )

    # GH #832: the guest ceiling of every studio — the public locations
    # dictionary deliberately leaves capacity out (ADR-015, the 5-field
    # rows), so the booking's own read model carries it.
    location_rows = (
        await db_session.execute(
            select(Location.id, Location.capacity)
            .where(
                Location.is_active.is_(True),
                Location.is_public.is_(True),
                Location.kind == "studio",
            )
            .order_by(asc(Location.title), asc(Location.id))
        )
    ).all()
    return IndividualBookingOptionsResponse(
        services=services,
        locations=[
            IndividualBookingLocation(id=row.id, capacity=row.capacity)
            for row in location_rows
        ],
        schedule=IndividualBookingSchedule(
            # The settings are time values; the wire carries "HH:MM".
            work_start=settings.SITE_BOOKING_WORK_START.strftime("%H:%M"),
            work_end=settings.SITE_BOOKING_WORK_END.strftime("%H:%M"),
            slot_minutes=SITE_BOOKING_SLOT_MINUTES,
            lead_minutes=settings.SITE_BOOKING_LEAD_MINUTES,
        ),
    )


async def get_individual_bookable_service(
    db_session: AsyncSession, service_id: str
) -> tuple[Service, Tariff] | None:
    """The service behind a site individual booking and its individual
    tariff (GH #761 §3, check 3) — None when the service is not bookable."""
    service = (
        await db_session.execute(
            _individual_booking_services_stmt().where(Service.id == service_id)
        )
    ).scalar_one_or_none()
    if service is None:
        return None
    tariff = cheapest_individual_tariff(service.tariffs)
    return None if tariff is None else (service, tariff)
