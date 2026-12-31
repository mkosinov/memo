"""Photo business logic: point CRUD on the service class, the list
composite as a module-level free function (GH #211 4-owner model).

GH #217 Task 3 (ADR 007 / canon rule 8, Corridor 3): the photos list
composite — the multi-column select with the denormalized ``client_name``
— lives in the free function ``list_photos_view``; ``PhotoService``
remains the owner of create / update / patch / delete / point gets.
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING, Any, overload

from fastapi import HTTPException
from sqlalchemy import ColumnElement, and_, case, delete, exists, or_, select, update
from sqlalchemy.orm import selectinload

from src.domain.sorting import SortExpr, SortKeyMap, SortKeySpec, apply_sort
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.client import Client
from src.models.photo import Photo, photo_tags
from src.models.service import Service
from src.models.tag import Tag
from src.repositories.generic import get_base_repository
from src.repositories.search import SearchField, ids_in_predicate, search_predicate
from src.schemas.photo import (
    OWNER_FIELDS,
    PhotoCreate,
    PhotoListParams,
    PhotoPublicResponse,
    PhotoResponse,
    PhotoUpdate,
    PublicPhotoListParams,
    photo_variant_urls,
)
from src.services.decorators import transactional
from src.services.generic import GenericService

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from pydantic import BaseModel
    from sqlalchemy.ext.asyncio import AsyncSession
    from starlette.responses import Response

# Sort whitelist (GH #211 §6.8): filename | is_public | created_at.
# FK columns and the denormalized client_name are NOT sortable.
# GH #367 Task 4: the map is a ``SortKeyMap`` — the application (direction,
# nulls, tie-break) routes through the shared resolver at the call site.
# All three columns are NOT NULL, so the ``canonical`` nulls policy
# (default) is semantically inert — the wrapping nullsfirst/nullslast
# can never fire; the effective order is unchanged.
_SORT_COLUMNS: SortKeyMap = {
    "filename": SortKeySpec([Photo.filename]),
    "is_public": SortKeySpec([Photo.is_public]),
    "created_at": SortKeySpec([Photo.created_at]),
}

# GH #344: journaled field set for an explicit photo mark (§5.1) — the
# scalar columns a user action can change; owner FK columns are context,
# not payload; tag links live in a join table and are not scalar fields.
_PHOTO_MARK_FIELDS = ("filename", "is_public")


def _photo_mark(
    orm: Photo, action: str, old: dict[str, Any] | None = None
) -> None:
    """Stage ONE journal row for a direct photo write (spec §4.3).

    ``old=None`` → the create mark (after-snapshot pairs; ``None``-valued
    fields carry no information and are skipped — the
    ``snapshot_pairs_after`` convention, §5.1); otherwise the update mark
    carries ``{field: [before, after]}`` pairs for the fields that
    actually changed (§5.1 — no-op fields never journal). LAZY audit
    import — cycle discipline (src/events/entities.py WARNING).
    """
    from src.events.audit import diff_pairs, mark_audit

    if old is None:
        # ``diff_pairs`` over an EMPTY "before" = [None, value] pairs
        # with ``None`` values skipped — the create-snapshot shape.
        changes: dict[str, Any] | None = diff_pairs(_PHOTO_MARK_FIELDS, {}, orm) or None
    else:
        changes = diff_pairs(_PHOTO_MARK_FIELDS, old, orm)
    mark_audit(
        entity="photos",
        action=action,
        entity_id=orm.id,
        changes=changes,
    )


def _merged_owner_conflict(existing: Photo, changes: dict[str, Any]) -> str | None:
    """Merged-set owner guard (GH #211 §6.2).

    Combines the stored row with the applied payload fields (unset fields
    keep their stored value — the ``exclude_unset`` hole) across all 4
    owner FKs. Returns the active-owner list when the merged set has more
    than one owner, else ``None``. Used by BOTH ``update`` and ``patch``;
    ``create`` is covered by the payload validator on ``PhotoCreate``.
    """
    owners = {f: changes.get(f, getattr(existing, f)) for f in OWNER_FIELDS}
    active = [k for k, v in owners.items() if v is not None]
    return ", ".join(active) if len(active) > 1 else None


def _activity_scope_predicate(master_key: str | None) -> ColumnElement[bool] | None:
    """Per-master photo scope as a correlated EXISTS (GH #263 T5).

    «Photo → activity → ``activities.master_id``»: a photo is visible to a
    scoped master only when its ``activity_id`` points at an activity whose
    ``master_id`` equals ``master_key``. Photos owned by clients / services /
    locations and owner-less photos have no activity_id — the correlated
    subselect matches nothing for them, so they are invisible (D6). The
    empty-scope sentinel (master without a masters row) matches a
    deliberately EMPTY set — never «the whole studio» (D1).

    ``master_key=None`` (admin / anonymous) → ``None``: no predicate, the
    caller adds no scope condition. EXISTS (not a JOIN) so the
    service_id-filter LEFT JOIN path in ``list_photos_view`` stays
    untouched. ``.correlate(Photo)`` pins the correlation to the photos
    row — without it, when ``list_photos_view`` ALSO joins ``Activity``
    (the service_id filter), auto-correlation would bind the EXISTS to
    that join and blow up with «returned no FROM clauses».
    """
    if master_key is None:
        return None
    return exists(
        select(Activity.id)
        .where(
            Activity.id == Photo.activity_id,
            Activity.master_id == master_key,
        )
        .correlate(Photo)
    )


def _owner_service_visibility_predicate() -> ColumnElement[bool]:
    """Owner-service visibility terms for the public gallery (GH #606
    spec §3.6).

    A photo whose OWNING service (direct via ``Photo.service_id`` OR
    via ``Photo.activity_id → Activity.service_id`` — the #576 variant
    A ownership paths) is archived (``is_active = false``) OR hidden
    (``is_public = false``) never leaves the server. Photos have AT
    MOST ONE owner (``ck_photos_single_owner`` DB CHECK), so checking
    both paths conjunctively is exact: for a direct-service photo the
    activity leg is trivially true (``activity_id`` IS NULL → OR short
    -circuits) and vice versa; owner-less / client / location photos
    have neither leg set and stay visible.

    Correlated EXISTS pair (not a JOIN), mirroring
    ``_activity_scope_predicate``: no FROM-clause surgery in
    ``list_photos_view`` — the ``service_id``-filter LEFT JOIN path
    stays untouched, and ``.correlate(Photo)`` pins the correlation to
    the photos row even when that join is present.
    """
    direct_visible = exists(
        select(Service.id).where(
            Service.id == Photo.service_id,
            Service.is_active.is_(True),
            Service.is_public.is_(True),
        )
    ).correlate(Photo)
    via_activity_visible = exists(
        select(Activity.id)
        .join(Service, Activity.service_id == Service.id)
        .where(
            Activity.id == Photo.activity_id,
            Service.is_active.is_(True),
            Service.is_public.is_(True),
        )
    ).correlate(Photo)
    return and_(
        or_(Photo.service_id.is_(None), direct_visible),
        or_(Photo.activity_id.is_(None), via_activity_visible),
    )


def _admin_photo_response(photo: Photo) -> PhotoResponse:
    result = PhotoResponse.model_validate(photo)
    if photo.image_id:
        urls = photo_variant_urls(photo.id, "/api/v1/photos")
        result.preview_url = urls["preview_url"]
        result.large_url = urls["large_url"]
    return result


async def _resolve_photo_source(
    session: AsyncSession,
    fields: dict[str, Any],
    *,
    user_id: str | None,
    master_key: str | None,
    activity_id: str | None,
) -> None:
    image_id = fields.get("image_id")
    if image_id is None:
        if fields.get("filename") is not None:
            fields["image_id"] = None
        return

    from src.services.photo_library import get_visible_image, get_visible_legacy_photo

    if user_id is None:
        raise HTTPException(status_code=404, detail="Photo library image not found")
    if master_key is not None and not activity_id:
        raise HTTPException(status_code=422, detail="An activity is required for a master")
    if image_id.startswith("legacy:"):
        legacy = await get_visible_legacy_photo(
            session, image_id.removeprefix("legacy:"), master_key=master_key,
        )
        if legacy is not None:
            fields.update(filename=legacy.filename, image_id=None)
            return
    else:
        image = await get_visible_image(
            session, image_id, "general", user_id=user_id, master_key=master_key,
        )
        if image is not None:
            fields["filename"] = image.name
            return
    raise HTTPException(status_code=404, detail="Photo library image not found")


async def photo_file_response(
    session: AsyncSession, photo: Photo | None, variant: str,
) -> Response:
    from src.services.photo_library import get_ready_image, media_variant_response

    if photo is not None and photo.image_id is not None:
        image = await get_ready_image(session, photo.image_id, "general")
        if image is not None:
            return media_variant_response(image, variant)
    raise HTTPException(
        status_code=404, detail="Photo not found", headers={"Cache-Control": "no-store"},
    )


async def get_public_photo_for_file(session: AsyncSession, photo_id: str) -> Photo | None:
    stmt = select(Photo).where(
        Photo.id == photo_id, Photo.is_public.is_(True), _owner_service_visibility_predicate(),
    )
    return (await session.execute(stmt)).scalar_one_or_none()


class PhotoService(GenericService[PhotoCreate, PhotoUpdate, PhotoResponse]):
    """Photo point-CRUD service: get / scoped gets / create / update / patch.

    GH #217 Task 3: the LIST composite moved to the module-level free
    function ``list_photos_view`` (Corridor 3, ADR 007 / canon rule 8) —
    this class keeps the writes and the point reads; ``get_scoped`` /
    ``get_activity_scoped`` stay here (the router's owner gates).
    """

    NOT_NULL_FIELDS: set[str] = {"filename", "is_public"}  # noqa: RUF012

    async def get(
        self, db_session: AsyncSession, id: str
    ) -> PhotoResponse | None:
        """Return a single photo with tags eagerly loaded."""
        stmt = (
            select(Photo)
            .where(Photo.id == id)
            .options(selectinload(Photo.tags))
        )
        result = await db_session.execute(stmt)
        orm = result.scalar_one_or_none()
        if orm is None:
            return None
        return _admin_photo_response(orm)

    async def get_scoped(
        self, db_session: AsyncSession, id: str, master_key: str | None
    ) -> Photo | None:
        """Point get with the per-master scope in ONE query (GH #263 T5).

        Scope: photo → activity (correlated EXISTS) — чужой, owner-less and
        client/service/location-owned photos are indistinguishable from
        missing (``None`` → the route renders 404; 404-fast-path, plan T7).
        ``master_key=None`` (admin) → unfiltered. Tags stay lazy: the ORM
        object feeds a session flush/check, not a response.
        """
        stmt = select(Photo).where(Photo.id == id)
        scope = _activity_scope_predicate(master_key)
        if scope is not None:
            stmt = stmt.where(scope)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def get_activity_scoped(
        self, db_session: AsyncSession, activity_id: str, master_key: str | None
    ) -> Activity | None:
        """Target-activity owner gate for create / PUT / PATCH (GH #263 T5).

        ONE query on ``activities``: foreign (or nonexistent) activity_id →
        ``None`` → the route renders the same 404 as «родитель не найден».
        Reuses the ActivityService.get_scoped shape (T2/T4 precedent) via
        the plain predicate — the photo router holds no activity service.
        ``master_key=None`` (admin) → unfiltered existence check.
        """
        stmt = select(Activity).where(Activity.id == activity_id)
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    @transactional
    async def create(
        self, db_session: AsyncSession, data: PhotoCreate, *,
        user_id: str | None = None, master_key: str | None = None,
    ) -> PhotoResponse:
        """Create a new photo with tag links.

        Owner fields (client/service/activity/location) come straight from
        the payload — the ``PhotoCreate`` validator already guarantees at
        most one owner (GH #211 §6.2), matching the DB CHECK constraint.

        tag_ids: link via the photo_tags join table directly (NOT the ORM
        relationship), because ``orm.tags = list(tags)`` triggers a lazy load
        on AsyncSession and crashes with MissingGreenlet.
        """
        # Extract tag_ids before creating photo
        tag_ids = data.tag_ids

        # Create ORM instance directly (the generic repository create expects
        # BaseModel but PhotoCreate includes tag_ids which Photo doesn't have)
        fields = data.model_dump(exclude={"tag_ids"})
        await _resolve_photo_source(
            db_session, fields, user_id=user_id, master_key=master_key, activity_id=data.activity_id,
        )
        orm = Photo(**fields)
        db_session.add(orm)
        await db_session.flush()
        await db_session.refresh(orm)

        # Link tags via the join table directly (avoids async lazy-load bug)
        for tid in tag_ids or []:
            await db_session.execute(
                photo_tags.insert().values(photo_id=orm.id, tag_id=tid)
            )
        await db_session.flush()

        # GH #344 (§4.3): single-photo create — standard explicit mark.
        _photo_mark(orm, "create")
        # Reload with tags. ``None`` is unreachable (the row was flushed
        # and refreshed two lines above) — the guard only satisfies the
        # ``PhotoResponse | None`` return of ``get`` for mypy.
        result = await self.get(db_session, orm.id)
        if result is None:  # pragma: no cover — flush+refresh just populated it
            raise RuntimeError("created photo row vanished before re-read")
        return result

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: PhotoUpdate, *,
        user_id: str | None = None, master_key: str | None = None,
    ) -> PhotoResponse | None:
        """Full-update: replace scalar fields and tag links.

        Merged-set owner check runs BEFORE any field is applied: a payload
        carrying a single owner can still collide with owners already on
        the row (the ``exclude_unset`` hole — GH #211 §6.2).

        tag_ids: handled via the photo_tags join table (not the ORM
        relationship) to avoid the async lazy-load bug.
        """
        orm = await self._repository.get(db_session, Photo, id)
        if orm is None:
            return None

        # Update scalar fields (exclude tag_ids)
        update_data = data.model_dump(exclude={'tag_ids'}, exclude_unset=True)

        conflict = _merged_owner_conflict(orm, update_data)
        if conflict:
            raise HTTPException(
                status_code=422,
                detail=f"photo may have at most one owner; got: {conflict}",
            )

        await _resolve_photo_source(
            db_session, update_data, user_id=user_id, master_key=master_key,
            activity_id=update_data.get("activity_id", orm.activity_id),
        )

        # GH #344 (§4.2): the "before" half of the diff is fixed BEFORE
        # the first in-session mutation.
        _old = {f: getattr(orm, f) for f in _PHOTO_MARK_FIELDS}
        for key, value in update_data.items():
            setattr(orm, key, value)

        # Replace tag links via the join table if tag_ids was sent
        if data.tag_ids is not None:
            await db_session.execute(
                delete(photo_tags).where(photo_tags.c.photo_id == id)
            )
            for tid in data.tag_ids:
                await db_session.execute(
                    photo_tags.insert().values(photo_id=id, tag_id=tid)
                )

        await db_session.flush()
        # GH #344 (§4.3): explicit mark — the user action rewrote the row
        # (PUT semantics); pairs carry only the changed scalar fields.
        _photo_mark(orm, "update", _old)
        # Reload with tags eagerly loaded
        return await self.get(db_session, id)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel, *,
        user_id: str | None = None, master_key: str | None = None,
    ) -> PhotoResponse | None:
        """Partial-update a photo — only sent fields are changed.

        Scalar fields: applied via exclude_unset. NOT NULL fields
        with null values are silently stripped.

        Merged-set owner check runs BEFORE any field is applied
        (GH #211 §6.2): ``PhotoPatch`` has no payload validator because
        PATCH semantics need the merged field set (payload + stored row).

        tag_ids: if sent → hard-replace all tag links via the photo_tags
        join table. If not sent → existing tag links are preserved.

        ``data`` keeps the base ``BaseModel`` contract (no narrowing —
        the body reads everything through ``model_dump(exclude_unset)``).
        """
        orm = await self._repository.get(db_session, Photo, id)
        if orm is None:
            return None

        data_dict = data.model_dump(exclude_unset=True)

        # Separate tag_ids from scalar fields
        tag_ids = data_dict.pop("tag_ids", None)

        # Strip NOT NULL fields sent as null
        for field in self.NOT_NULL_FIELDS:
            if field in data_dict and data_dict[field] is None:
                del data_dict[field]

        conflict = _merged_owner_conflict(orm, data_dict)
        if conflict:
            raise HTTPException(
                status_code=422,
                detail=f"photo may have at most one owner; got: {conflict}",
            )

        await _resolve_photo_source(
            db_session, data_dict, user_id=user_id, master_key=master_key,
            activity_id=data_dict.get("activity_id", orm.activity_id),
        )

        # GH #344 (§4.2): "before" half fixed before the first mutation;
        # an empty PATCH (nothing sent) is a no-op — no journal row.
        _old = {f: getattr(orm, f) for f in _PHOTO_MARK_FIELDS}
        _touched = bool(data_dict)

        # Apply scalar fields
        for key, value in data_dict.items():
            setattr(orm, key, value)

        # Handle tag_ids via the join table directly
        if tag_ids is not None:
            await db_session.execute(
                delete(photo_tags).where(photo_tags.c.photo_id == id)
            )
            for tid in tag_ids:
                await db_session.execute(
                    photo_tags.insert().values(photo_id=id, tag_id=tid)
                )

        await db_session.flush()
        # GH #344 (§4.3): explicit mark — only when the request actually
        # carried a scalar field (a tag_ids-only patch still marks the
        # action with the changed-scalar diff, possibly empty).
        if _touched:
            _photo_mark(orm, "update", _old)
        # Reload with tags eagerly loaded
        return await self.get(db_session, id)

    async def unlink_from_activity(
        self, db_session: AsyncSession, activity_id: str
    ) -> None:
        """Detach ALL photos of one activity — WITHOUT committing.

        Non-transactional scenario building block for the activity-delete
        scenario (GH #325; canon docs/domain-rules/service-layer.md rules
        1, 3-4): a photo SURVIVES the activity that produced it — the FK
        goes NULL instead of a delete (docs/domain-rules/deletion.md,
        #194 G1b). ONE set-based ``UPDATE photos SET activity_id = NULL``
        over the owner column; UNCONDITIONAL — it runs whether or not the
        activity had records (photos may exist regardless, GH #239 §3.3).
        Does NOT commit — the caller's scenario owns the transaction
        boundary. Marks the helper's OWN entity ("photos"); outside an
        active transaction the mark is a no-op.
        """
        await db_session.execute(
            update(Photo).where(Photo.activity_id == activity_id)
            .values(activity_id=None)
        )
        mark_changed("photos")


@lru_cache
def get_photo_service() -> PhotoService:
    return PhotoService(get_base_repository(), Photo, PhotoResponse)


# Seam typing (GH #493): the overloads carry the typed surface; the
# implementation follows the typeshed ``Any`` convention — a
# ``list[PhotoResponse | ResponseT]`` impl return cannot satisfy
# overload 2 (``list`` is invariant). PEP 695 type params keep the
# ruff UP047 count at its base (2, pre-existing elsewhere).
@overload
async def list_photos_view(
    db_session: AsyncSession,
    params: PhotoListParams,
    master_key: str | None = ...,
    *,
    item_mapper: None = ...,
    order_by: Sequence[SortExpr] | None = ...,
    extra_conds: Sequence[ColumnElement[bool]] | None = ...,
) -> tuple[list[PhotoResponse], int]: ...


@overload
async def list_photos_view[ResponseT](
    db_session: AsyncSession,
    params: PhotoListParams,
    master_key: str | None = ...,
    *,
    item_mapper: Callable[[Photo], ResponseT],
    order_by: Sequence[SortExpr] | None = ...,
    extra_conds: Sequence[ColumnElement[bool]] | None = ...,
) -> tuple[list[ResponseT], int]: ...


async def list_photos_view(
    db_session: AsyncSession,
    params: PhotoListParams,
    master_key: str | None = None,
    *,
    item_mapper: Callable[[Photo], Any] | None = None,
    order_by: Sequence[SortExpr] | None = None,
    extra_conds: Sequence[ColumnElement[bool]] | None = None,
) -> tuple[list[Any], int]:
    """Paginated photo list composite riding the repo row core (GH #213
    §5.2; Corridor 3 free function — GH #217 Task 3, ADR 007 / canon
    rule 8; behavior-for-behavior move of the former ``PhotoService.list``
    method).

    The function owns stmt construction (q / filters / sort whitelist)
    and the Row→``PhotoResponse`` mapping — the denormalized
    ``client_name`` labeled column flows through the multi-column select
    unchanged. The repo core (``BaseRepository.list_custom``) owns count
    (computed on the UNordered stmt — the count-order deviation is fixed
    by construction), order, and the limit/offset slice; ordering arrives
    via its ``order_by=`` parameter (the ``RecordService.list``
    convention).

    GH #263 T5: a scoped master (``master_key`` not ``None``) gets the
    EXISTS-branch folded in — only photos attached (via ``activity_id``)
    to HIS activities; client/service/location-owned and owner-less
    photos are invisible (D6). ``master_key=None`` (admin / anonymous) →
    no scope condition. The scope is conjunctive with the query params;
    the LEFT JOIN path of the service_id filter is untouched.

    Returns ``(items, total)``; the router assembles the
    ``PaginatedResponse`` envelope echoing the client's page/per_page.

    ``order_by`` (GH #576): caller-supplied ORDER BY override — when
    given, it REPLACES the ``apply_sort`` resolution (the public
    showcase ``service_id`` two-group order rides this seam; None →
    the shared resolver, unchanged admin behavior).

    ``extra_conds`` (GH #606): caller-supplied WHERE predicates,
    AND-combined with the scope/params conditions — the public
    showcase rides this seam with the owner-service visibility terms
    (``_owner_service_visibility_predicate``); None → unchanged
    admin behavior.
    """
    client_name = select(Client.name).where(Client.id == Photo.client_id).scalar_subquery()
    stmt = select(Photo, client_name.label("client_name")).options(selectinload(Photo.tags))

    conds = []
    scope = _activity_scope_predicate(master_key)
    if scope is not None:
        conds.append(scope)
    # GH #232 §3.1: typed ``?id=`` set narrowing — AFTER the scope
    # predicate (scope inherited), shared helper, one line.
    id_pred = ids_in_predicate(Photo.id, params.id)
    if id_pred is not None:
        conds.append(id_pred)
    if params.q is not None:
        conds.append(search_predicate(params.q, [SearchField(column=Photo.filename, kind="substring")]))
    if params.client_id is not None:
        conds.append(Photo.client_id == params.client_id)
    if params.location_id is not None:
        conds.append(Photo.location_id == params.location_id)
    if params.activity_id is not None:
        conds.append(Photo.activity_id == params.activity_id)
    if params.service_id is not None:
        # variant A: direct OR via activity — LEFT OUTER JOIN required
        # (an INNER JOIN would drop direct-service photos; 1:0..1, so
        # the count stays honest — spec #211 §6.7).
        stmt = stmt.outerjoin(Activity, Activity.id == Photo.activity_id)
        conds.append(or_(Photo.service_id == params.service_id,
                         Activity.service_id == params.service_id))
    if params.is_public is not None:
        # GH #479 Изменение 4: publicity filter — the retired /web
        # showcase successor; direct equality, only when sent (None =
        # no filter). AND-combines with the scope and other filters.
        conds.append(Photo.is_public == params.is_public)
    if params.tag_id:
        for t in dict.fromkeys(params.tag_id):          # dedupe, keep order
            conds.append(Photo.tags.any(Tag.id == t))   # per-tag EXISTS, AND-chained
    # GH #606: caller-supplied forced predicates AND-combine with the
    # params-derived conds (the public showcase passes the owner-service
    # visibility terms; None → admin behavior unchanged).
    if extra_conds:
        conds.extend(extra_conds)
    if conds:
        stmt = stmt.where(*conds)

    # GH #367 Task 4: direction/nulls/tie-break application via the
    # shared resolver (spec §4.2/§4.3). NOT NULL columns — the canonical
    # nulls wrapping is inert, the effective order is byte-identical;
    # ``Photo.id asc`` tail keeps the cross-page stability. The
    # ``PhotoSortBy`` Literal (schema, 422) guarantees a valid key;
    # ``UnknownSortKeyError`` is the direct-call safety net. GH #576:
    # an explicit ``order_by`` overrides the resolver entirely.
    if order_by is None:
        order_by = apply_sort(
            _SORT_COLUMNS, params.sort_by, params.sort_order, Photo.id
        )
    rows, total = await get_base_repository().list_custom(
        db_session,
        stmt,
        order_by=order_by,
        limit=params.per_page,
        offset=(params.page - 1) * params.per_page,
    )

    items = []
    for photo, name in rows:
        if item_mapper is None:
            resp = _admin_photo_response(photo)
            resp.client_name = name
            items.append(resp)
        else:
            items.append(item_mapper(photo))
    return items, total


async def list_public_photos_view(
    db_session: AsyncSession,
    params: PublicPhotoListParams,
) -> tuple[list[PhotoPublicResponse], int]:
    """``/api/v1/public/photos`` showcase composite (ADR-015).

    Forced ``is_public=True``, pinned default sort (``created_at desc``
    + ``id asc`` — the shared list defaults), minimal per-audience
    schema. ``service_id`` (#576): union predicate (variant A — direct
    OR via activity, the shared stmt builder branch with the LEFT
    OUTER JOIN) plus a two-group ORDER BY override — direct service
    photos first (``Photo.service_id == X`` → 1, else 0, DESC), then
    the pinned order INSIDE each group. Other owner filters are
    unreachable: only the pagination brick + ``service_id`` are wired
    through. The admin ``client_name`` subquery still runs (shared
    stmt) but its result is dropped by the explicit item mapper
    (``MyPhotoItem`` pattern — ``tag.title`` strings).

    GH #606 §3.6: the ``extra_conds`` seam carries the owner-service
    visibility terms — photos of a hidden (``is_public = false``) or
    archived (``is_active = false``) service vanish from the feed AND
    from the ``?service_id=`` narrowing (a hidden id probes EMPTY,
    parity with a nonexistent one).
    """

    list_params = PhotoListParams(
        page=params.page,
        per_page=params.per_page,
        id=params.id,
        service_id=params.service_id,
        is_public=True,
    )

    order_by: list[SortExpr] | None = None
    if params.service_id is not None:
        # GH #576: two-group order — the direct-group flag dominates
        # recency (an older direct photo outranks a newer via-activity
        # one); the pinned created_at desc / id asc sorts each group.
        direct_group = case(
            (Photo.service_id == params.service_id, 1), else_=0
        )
        order_by = [
            direct_group.desc(),
            Photo.created_at.desc(),
            Photo.id.asc(),
        ]

    def _public_item(photo: Photo) -> PhotoPublicResponse:
        return PhotoPublicResponse(
            id=photo.id,
            filename=photo.id if photo.image_id else photo.filename,
            tags=sorted(tag.title for tag in photo.tags),
            **(photo_variant_urls(photo.id, "/api/v1/public/photos") if photo.image_id else {}),
        )

    return await list_photos_view(
        db_session,
        list_params,
        item_mapper=_public_item,
        order_by=order_by,
        extra_conds=[_owner_service_visibility_predicate()],
    )
