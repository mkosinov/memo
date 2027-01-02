"""Domain layer — FK dependency matrix + dependency resolver for hard-delete.

Single source of truth for the GH #207 hard-delete + dependency-resolution
mechanism. The unified DELETE route (Task 9) reads :func:`collect_dependencies`
and the :class:`BlockingDepsError`/:class:`InvalidResolutionError` exceptions;
the ``resolve_delete`` executor (Task 10) consumes :data:`FK_MATRIX`,
:func:`has_blocking_deps`, :func:`validate_resolutions` and the exceptions.
The #285 deferred-delete commit additionally reads
:func:`collect_dependency_ids` + :func:`stale_expected_entities` — the
``expected`` id-set verification of the record DELETE body (spec rev5/rev6);
GH #345 §4.3 wires the same registries for the 5 archivable entities
(id-collectors for the non-auto deps of Staff/Location/Service/Client +
Client dialog item builders).

Spec: ``docs/specs/2026-08-15-delete-hard-delete-and-dependency-resolution-design.md``
  * §4  — FK matrix (the full per-entity table).
  * §5  — 409 Conflict response shape (counters + ``cascade_preview``;
    #285 D9б/в additionally carries per-row ``items`` on record-dep nodes).
  * §6  — resolutions body rules.
  * §11 — context facts (Activity has no ``is_active``; Material has zero FK deps).
  * §16 — auto-deps ignored when sent in the resolutions body.

The matrix is hand-verified against the FK shapes in ``src/models/``:

  * ``Activity`` — NOT-NULL ``master_id``/``location_id``/``service_id``, no
    ``is_active`` → always blocks delete on Staff/Location/Service.
  * ``Staff`` (GH #266) — activities block via the ``masters`` extension
    (``activities.master_id → masters.staff_id = staff.id``); the
    account (``staff.user_id``, #611 — the link lives ON THE CARD), the
    ``masters`` extension row itself, ``master_tags`` and
    ``staff_positions`` joins auto-cascade (§4.1, Change 2 + #266). The
    users cascade is CONDITIONAL since #611 (spec §3.4): a surviving
    other-type card keeps the account (staff sessions revoked, role
    stripped); the last card tears the whole account down in one
    transaction.
  * ``Tariff.service_id`` — NOT NULL → Service cascade (auto).
  * ``Photo.service_id``/``client_id``/``location_id`` — nullable →
    Service/Client/Location nullify (auto) — GH #211 4-owner model; a photo
    survives losing its owner (row kept, FK set NULL).
  * ``Record.client_id`` — nullable → Client nullify (user choice).
  * ``Activity`` (GH #286 D1) — direct FK children only: records
    (CASCADE, user choice), photos (SET NULL, auto), activity_tags
    (join, auto). PREVIEW-ONLY entry — consumed by
    :func:`collect_dependencies` (dialog tree, two levels deep via
    ``_RECURSIVE_CHILDREN``); execution of DELETE /activities/{id}
    stays with the ``usecases.activities.delete_activity`` scenario
    (GH #325) — NO handlers are wired for Activity in the dispatch
    tables below.
  * ``Visitor.client_id`` — NOT NULL → Client cascade (user choice).
  * join tables ``master_tags``/``location_tags``/``service_tags``/
    ``client_tags``/``service_materials`` — NOT-NULL PK → cascade (auto)
    WITH THE PARENT PERSPECTIVE (#318 D1): the same ``*_tags`` join tables
    are VISIBLE non-auto deps in ``FK_MATRIX[Tag]`` — auto-ness is a
    property of the MATRIX ROW (perspective), not of the table. From the
    parent's side losing tag links is a side effect; from the tag's side
    the unlink IS the main effect of the delete, so it must be shown.
  * ``Material`` — ``service_materials`` join (GH #223 §7) → cascade (auto);
    unlinked material still deletes 204 as before.
  * ``Tag`` (GH #318 D1) — the 8 join tables
    (``service_tags``/``activity_tags``/``master_tags``/``location_tags``/
    ``client_tags``/``visitor_tags``/``record_tags``/``photo_tags``) —
    all cascade, NON-auto (user choice, full records-flavor dialog with
    items); the parent rows themselves always survive.
  * ``Visit``/``Payment``/``UserSettings`` (GH #324, spec §3) — LEAVES:
    no incoming FK edges → the empty matrix row (the key exists so the
    routes↔matrix guard maps their DELETE routes; dry-run previews are
    structurally empty).
  * ``Photo`` (GH #324) — ``photo_tags`` cascade NON-auto «Тег»: the
    PHOTO's side of the #318 edge (the tag unlink is the photo delete's
    visible main effect; the tags themselves survive).
  * ``Visitor`` (GH #324) — ``visits`` cascade NON-auto (``visit.visitor_id``
    is nullable — the matrix mirrors the column but pins the single
    action; visits die with the visitor, user decision 21.09) +
    ``visitor_tags`` cascade AUTO (the visitor's own tags die with him).
  * ``Position`` (GH #324) — ``staff_positions`` cascade NON-auto
    «Сотрудник»: the POSITION's side of the #266 edge (the same join is
    auto in FK_MATRIX[Staff] — the perspective rule); staff cards survive.
  * ``Specialty`` (GH #599) — ``services`` VISIBLE BLOCKING
    (``allowed_actions: []``, counter over ALL services incl. archived —
    the FK RESTRICT preview; read via a lightweight core table until the
    Service model maps ``specialty_id`` in the wave's Task 3) +
    ``staff_specialties`` cascade AUTO (the materials pattern — link
    rows die, staff cards survive).
  * ``Location`` (GH #913) — ``payment_method_locations`` cascade AUTO
    (the location_tags pattern): the availability join carries NO
    DB-level cascade (Task 3.3 finding), so the executor deletes the
    link rows explicitly; payment methods survive (archive-only rows).
"""

from __future__ import annotations

# ruff: noqa: RUF001, RUF002, RUF003  -- Cyrillic is intentional here (Russian UI
# labels per spec §5 + D9б/в one-line labels in docstrings/comments)
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.session import SessionAudience
from src.models.activity import Activity
from src.models.client import Client
from src.models.location import Location
from src.models.master import Master
from src.models.material import Material
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod
from src.models.payment_method_location import payment_method_locations
from src.models.photo import Photo, photo_tags
from src.models.position import Position, staff_positions
from src.models.record import Record
from src.models.service import Service
from src.models.service_material import ServiceMaterial
from src.models.specialty import Specialty, staff_specialties
from src.models.staff import Staff
from src.models.tag import (
    Tag,
    activity_tags,
    client_tags,
    location_tags,
    master_tags,
    record_tags,
    service_tags,
    visitor_tags,
)
from src.models.tariff import Tariff
from src.models.user import User
from src.models.user_profile import UserProfile
from src.models.user_settings import UserSettings
from src.models.visit import Visit
from src.models.visitor import Visitor
from src.services.user_settings import UserSettingsService

if TYPE_CHECKING:
    from src.db.base import Base
    from src.services.generic import GenericService


# ─── Exception hierarchy ────────────────────────────────────────────────────────
# Defined here (domain layer) so Task 9/10 import them; Task 9 catches
# ``ResolutionError`` (the base — catches both subtypes) and maps to HTTP 422.


class ResolutionError(Exception):
    """Base for dependency-resolution errors (mapped to HTTP 422 in the API)."""


class BlockingDepsError(ResolutionError):
    """Entity has blocking dependencies (activities present) → 422 'archive instead'."""


class InvalidResolutionError(ResolutionError):
    """Resolutions body is missing or has wrong actions → 422 with details."""


class StaleDependenciesError(Exception):
    """The deferred-delete commit's ``expected`` snapshot is stale (#285 rev5/rev6).

    Raised by the ``delete_record`` scenario (GH #171 Task 5) when the
    server-side dependency id-sets are NOT a subset of the caller-confirmed
    ``expected`` (a dep appeared or was swapped mid-undo-window). Carries the
    freshly collected ``DependencyNode`` tree so the ROUTE can render the
    pinned 409 ``stale_dependencies`` payload (transport stays in the route).
    """

    def __init__(self, nodes: list[DependencyNode]) -> None:
        super().__init__("stale_dependencies")
        self.nodes = nodes


# ─── FK dependency descriptor ───────────────────────────────────────────────────


@dataclass(frozen=True)
class FKDependency:
    """One FK relation descriptor for the §4 matrix.

    ``entity`` is the FK-relation name (``"users"``, ``"activities"``, …).
    ``relation`` is the Russian UI label per spec §5 (``"Пользователь"`` …).
    ``nullable`` mirrors the FK column's allow-null (drives nullify viability).
    ``action`` is the default action when this dep is present.
    ``auto`` = no user choice — resolved automatically by the server.
    ``allowed_actions`` — the list of actions the user MAY pick; ``[]`` = block.
    ``message`` — per-dep message override (set on the activities block dep).
    """

    entity: str
    relation: str
    nullable: bool
    action: Literal["block", "nullify", "cascade"]
    auto: bool
    allowed_actions: list[str]
    message: str | None = None


# ─── §4 FK matrix — the full per-entity table ───────────────────────────────────
# Hand-verified against the FK shapes in ``src/models/`` (see module docstring).
# Keys are entity MODEL classes; Task 10's ``resolve_delete`` dispatches on these.

_BLOCK_MESSAGE = "Удалите активности вручную или архивируйте"

# GH #599 Task 2: the Specialty → services block. Archiving a service
# does NOT free the direction (the FK survives ``is_active=False``), so
# the only ways out are reassigning or deleting the services — the
# wording deliberately offers no «архивируйте».
_SPEC_SERVICES_BLOCK_MESSAGE = "Переназначьте услуги другому направлению или удалите их"

FK_MATRIX: dict[type[Base], list[FKDependency]] = {
    Staff: [
        # GH #266 deletion matrix (docs/domain-rules/staff.md): the card's
        # hard-delete blocks on activities (joined via the masters extension
        # row — activities.master_id → masters.staff_id = staff.id) and
        # auto-cascades users / the masters extension row itself /
        # master_tags + staff_positions joins. The masters row ALSO carries
        # an FK-level ON DELETE CASCADE, but the service-level handler keeps
        # the executor deterministic regardless of PRAGMA state. #611: the
        # users edge resolves through the CARD link (``staff.user_id``) and
        # is CONDITIONAL (spec §3.4) — see ``_h_cascade_master_users``.
        FKDependency(
            entity="activities",
            relation="Активность",
            nullable=False,
            action="block",
            auto=False,
            allowed_actions=[],
            message=_BLOCK_MESSAGE,
        ),
        FKDependency(
            entity="users",
            relation="Пользователь",
            nullable=True,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="masters",
            relation="Мастер",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="master_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="staff_positions",
            relation="Должность",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        # GH #599: the card's own specialty links (master-section M2M) —
        # the staff_positions mirror; join rows die with the card.
        FKDependency(
            entity="staff_specialties",
            relation="Направление",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        # GH #817: delivery-task history survives the staff hard delete —
        # ``notification_tasks.staff_id`` is ON DELETE SET NULL at the DB
        # level (the #482 clients-edge mirror); no NULLIFY_HANDLERS entry
        # — the executor skips None handlers and the DB-level SET NULL
        # detaches the rows.
        FKDependency(
            entity="notification_tasks",
            relation="Оповещение",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
    ],
    Location: [
        FKDependency(
            entity="activities",
            relation="Активность",
            nullable=False,
            action="block",
            auto=False,
            allowed_actions=[],
            message=_BLOCK_MESSAGE,
        ),
        FKDependency(
            entity="location_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        # GH #913 (Task 3.3 finding): the payment-method availability
        # join — the FK carries NO DB-level cascade, so the executor
        # deletes the link rows explicitly (the location_tags pattern).
        # From the LOCATION's side losing method links is a side effect
        # → auto; the payment methods themselves survive (methods are
        # archive-only rows — no hard-delete route of their own, so the
        # join needs no matrix row from the method's side).
        FKDependency(
            entity="payment_method_locations",
            relation="Метод оплаты",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="photos",
            relation="Фото",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
    ],
    Service: [
        FKDependency(
            entity="activities",
            relation="Активность",
            nullable=False,
            action="block",
            auto=False,
            allowed_actions=[],
            message=_BLOCK_MESSAGE,
        ),
        FKDependency(
            entity="tariffs",
            relation="Тариф",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="photos",
            relation="Фото",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
        FKDependency(
            entity="service_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="service_materials",
            relation="Материал",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Client: [
        FKDependency(
            entity="records",
            relation="Запись",
            nullable=True,
            action="nullify",
            auto=False,
            allowed_actions=["nullify"],
        ),
        FKDependency(
            entity="visitors",
            relation="Посетитель",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="client_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="photos",
            relation="Фото",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
        # GH #482: delivery-task history survives the client hard delete —
        # the FK is ON DELETE SET NULL at the DB level (spec §3.6); no
        # NULLIFY_HANDLERS entry (phase 6 dispatch skips None handlers and
        # the client event grid stays byte-identical; the service-level
        # handler decision belongs to the dispatcher part).
        FKDependency(
            entity="notification_tasks",
            relation="Оповещение",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
        # GH #499/#611 (spec §3.4): the account link lives ON THE CARD
        # (``clients.user_id`` — the ``staff.user_id`` mirror).
        # Auto-cascade on the HARD delete, CONDITIONAL: a surviving Staff
        # card keeps the account untouched; the last card tears the
        # account down in one transaction (see
        # ``_h_cascade_client_users``). Archival NEVER touches the link
        # (the #499 archive-proof asymmetry — the owner is the ACCOUNT,
        # the link survives the card's is_active flip) — the matrix is
        # the hard-delete contract only. Executed by the delete_client
        # scenario (GH #327: Client cascade deps run as scenario phases,
        # not CASCADE_HANDLERS).
        FKDependency(
            entity="users",
            relation="Пользователь",
            nullable=True,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Record: [
        FKDependency(
            entity="visits",
            relation="Посещение",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="payments",
            relation="Платёж",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="record_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Activity: [
        # GH #286 D1: direct FK children (records CASCADE; photos SET NULL
        # #194; activity_tags join rows). PREVIEW-ONLY — collect/labels
        # only; the generic resolver never executes an activity delete
        # (no handlers in NULLIFY_HANDLERS/CASCADE_HANDLERS).
        FKDependency(
            entity="records",
            relation="Запись",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="photos",
            relation="Фото",
            nullable=True,
            action="nullify",
            auto=True,
            allowed_actions=["nullify"],
        ),
        FKDependency(
            entity="activity_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Material: [
        FKDependency(
            entity="service_materials",
            relation="Услуга",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Tag: [
        # GH #318 D1: the 8 join tables FROM THE TAG'S SIDE — all cascade,
        # NON-auto (unlike the same tables in the parent matrices: the
        # perspective rule — auto-ness is a property of the matrix row).
        # The parent rows always survive; only the links die.
        FKDependency(
            entity="service_tags",
            relation="Услуга",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="activity_tags",
            relation="Занятие",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="master_tags",
            relation="Мастер",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="location_tags",
            relation="Локация",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="client_tags",
            relation="Клиент",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="visitor_tags",
            relation="Посетитель",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="record_tags",
            relation="Запись",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        FKDependency(
            entity="photo_tags",
            relation="Фото",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
    ],
    # GH #324 D1 (spec §3): the six delete-family subjects. Visit/Payment/
    # UserSettings are LEAVES (no incoming FK edges — the empty list; the
    # key exists so the routes↔matrix guard maps their DELETE routes).
    Visit: [],
    Payment: [],
    UserSettings: [],
    Photo: [
        # The photo's side of the photo_tags edge — the SAME join table as
        # (Tag, "photo_tags") seen from the other side (the perspective
        # rule: a table legitimately appears in several matrices with
        # different auto-ness; the registry key includes the MODEL, so
        # these are two distinct dispatch pairs, NOT a duplicate).
        FKDependency(
            entity="photo_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
    ],
    Visitor: [
        # ``visit.visitor_id`` is NULLABLE (anonymous visits) — the matrix
        # mirrors the column (nullable=True), but the action is pinned
        # explicitly: allowed_actions=["cascade"] is the single allowed
        # action, overriding the «nullable ⇒ nullify viable» heuristic
        # (user decision 21.09: visits die with the visitor).
        FKDependency(
            entity="visits",
            relation="Посещение",
            nullable=True,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
        # The visitor's OWN tags die with him (auto) — the same join table
        # is NON-auto in FK_MATRIX[Tag] (perspective rule).
        FKDependency(
            entity="visitor_tags",
            relation="Тег",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
    Position: [
        # The position's side of the staff_positions edge — stripping it
        # from staff IS the visible main effect (NON-auto; the SAME join
        # table is AUTO in FK_MATRIX[Staff] — the perspective rule again).
        FKDependency(
            entity="staff_positions",
            relation="Сотрудник",
            nullable=False,
            action="cascade",
            auto=False,
            allowed_actions=["cascade"],
        ),
    ],
    Specialty: [
        # GH #599 Task 2: ``services`` — the VISIBLE BLOCKING node
        # (``allowed_actions: []``, no auto-resolution): a service may
        # not live without a direction (FK RESTRICT), so the preview
        # counts ALL services incl. ARCHIVED rows (``is_active`` is
        # deliberately not filtered — the RESTRICT mirror over every
        # row). The counter/id-collector read the R1
        # ``services.specialty_id`` column through a lightweight core
        # table: the Service ORM model maps the column only in Task 3
        # (guard side 1 permits the row — a matrix row without a
        # metadata edge is legal).
        FKDependency(
            entity="services",
            relation="Услуга",
            nullable=False,
            action="block",
            auto=False,
            allowed_actions=[],
            message=_SPEC_SERVICES_BLOCK_MESSAGE,
        ),
        # GH #599 Task 1: the dictionary's side of the staff_specialties
        # edge — AUTO-cascade (the materials pattern: stripping links is
        # a side effect of deleting the dictionary row; staff cards
        # survive; commit carries ``{"resolutions": {}}``).
        FKDependency(
            entity="staff_specialties",
            relation="Сотрудник",
            nullable=False,
            action="cascade",
            auto=True,
            allowed_actions=["cascade"],
        ),
    ],
}


# ─── 409 response shape (§5) ────────────────────────────────────────────────────


class DependencyItem(BaseModel):
    """One one-line "what exactly will be deleted" entry (#285 D9б/в).

    ``id`` identifies the dependent row (UUID str; join-table rows are
    identified by the same id the id-collectors use — record_tags →
    ``tag_id`` within the parent record's scope, mirroring
    :func:`collect_dependency_ids`). ``label`` is the backend-built
    human-readable line the DeleteDialog renders.
    """

    id: str
    label: str


class DependencyNode(BaseModel):
    """One entry in the 409 ``dependencies`` array.

    Original spec §5 shape: ``{"entity", "count", "allowed_actions",
    "message", "cascade_preview"}`` plus the human ``relation`` label —
    built manually by :func:`collect_dependencies` (no ORM
    ``from_attributes`` mapping needed). Historically counters + sums
    only, never individual row data.

    #285 D9б/в: for RECORD deps (``visits`` / ``payments`` /
    ``record_tags``) the node additionally carries ``items`` — one
    ``{id, label}`` entry per dependent row, so the tree does expose
    individual rows there. Other entities keep
    ``items=None`` (§5 boundary — their dialogs are unchanged) and stay
    counters + sums only.

    rev8: ``auto`` mirrors :attr:`FKDependency.auto` (copied from the
    matrix in :func:`collect_dependencies` — no entity-name hardcode) so
    the client filters server-resolved deps (record_tags) by field
    instead of hardcoding entity names. Serialized ALWAYS — ``bool``
    is never None, ``False`` survives ``model_dump(exclude_none=True)``.
    """

    model_config = ConfigDict(extra="forbid")

    entity: str
    relation: str
    count: int
    allowed_actions: list[str]
    auto: bool = False
    message: str | None = None
    cascade_preview: dict[str, int] | None = None
    items: list[DependencyItem] | None = None


# ─── resolutions/422 path (§6, §16) ─────────────────────────────────────────────


class ResolutionIssue(BaseModel):
    """One issue from :func:`validate_resolutions` (returns ``[]`` when valid)."""

    model_config = ConfigDict(extra="forbid")

    relation: str
    message: str


# ─── Per-relation counters ──────────────────────────────────────────────────────
# Each counter returns ``(count, cascade_preview)`` — the preview is non-None
# only for Client → visitors (the spec's only user-choice cascade). Zero-count
# deps are filtered out by :func:`collect_dependencies`, so counters may assume
# any non-zero count they produce is included as a tree node.

_CountResult = tuple[int, dict[str, int] | None]
_CounterFn = Callable[[AsyncSession, str], Awaitable[_CountResult]]


async def _count_m_activities(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Activity).where(Activity.master_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_m_users(s: AsyncSession, entity_id: str) -> _CountResult:
    """#611: the account link lives ON THE CARD (``staff.user_id``,
    unique nullable FK — one account per card)."""
    r = await s.execute(
        select(func.count())
        .select_from(User)
        .join(Staff, Staff.user_id == User.id)
        .where(Staff.id == entity_id)
    )
    return r.scalar_one(), None


async def _count_m_master_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(master_tags).where(master_tags.c.master_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_m_masters(s: AsyncSession, entity_id: str) -> _CountResult:
    """GH #266: the 1:0..1 extension row — 1 when the card is a master."""
    r = await s.execute(
        select(func.count()).select_from(Master).where(Master.staff_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_m_staff_positions(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count())
        .select_from(staff_positions)
        .where(staff_positions.c.staff_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_m_staff_specialties(s: AsyncSession, entity_id: str) -> _CountResult:
    """GH #599: Staff → staff_specialties — the card's own specialty
    links (the staff_positions mirror)."""
    r = await s.execute(
        select(func.count())
        .select_from(staff_specialties)
        .where(staff_specialties.c.staff_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_l_activities(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Activity).where(Activity.location_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_l_location_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count())
        .select_from(location_tags)
        .where(location_tags.c.location_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_l_payment_method_locations(
    s: AsyncSession, entity_id: str
) -> _CountResult:
    """GH #913: Location → payment_method_locations — join rows where
    location_id (auto — availability links die with the location; the
    methods survive)."""
    r = await s.execute(
        select(func.count())
        .select_from(payment_method_locations)
        .where(payment_method_locations.c.location_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_l_photos(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Photo).where(Photo.location_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_s_activities(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Activity).where(Activity.service_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_s_tariffs(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Tariff).where(Tariff.service_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_s_photos(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Photo).where(Photo.service_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_s_service_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(service_tags).where(service_tags.c.service_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_s_service_materials(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count())
        .select_from(ServiceMaterial)
        .where(ServiceMaterial.service_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_mat_service_materials(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count())
        .select_from(ServiceMaterial)
        .where(ServiceMaterial.material_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_c_records(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Record).where(Record.client_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_c_visitors(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Visitor).where(Visitor.client_id == entity_id)
    )
    n_visitors = r.scalar_one()
    if not n_visitors:
        return 0, None
    # Spec §5: cascade_preview counts downstream visits that would be physically
    # deleted when visitors cascade. Payments are EXCLUDED — they are record-scoped
    # and survive the (nullify) on records, so they are NOT part of the cascade.
    visits_r = await s.execute(
        select(func.count(Visit.id))
        .join(Visitor, Visit.visitor_id == Visitor.id)
        .where(Visitor.client_id == entity_id)
    )
    n_visits = visits_r.scalar_one()
    return n_visitors, {"visits": n_visits}


async def _count_c_client_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(client_tags).where(client_tags.c.client_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_c_photos(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(select(func.count()).select_from(Photo).where(Photo.client_id == entity_id))
    return r.scalar_one(), None


async def _count_c_users(s: AsyncSession, entity_id: str) -> _CountResult:
    """GH #499 / #611: the account link lives ON THE CARD
    (``clients.user_id``, unique nullable FK) — the ``_count_m_users``
    mirror: one account per card."""
    r = await s.execute(
        select(func.count())
        .select_from(User)
        .join(Client, Client.user_id == User.id)
        .where(Client.id == entity_id)
    )
    return r.scalar_one(), None


async def _count_r_visits(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(select(func.count()).select_from(Visit).where(Visit.record_id == entity_id))
    return r.scalar_one(), None


async def _count_r_payments(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Payment).where(Payment.record_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_r_record_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(record_tags).where(record_tags.c.record_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_a_records(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Record).where(Record.activity_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_a_photos(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(Photo).where(Photo.activity_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_a_activity_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count())
        .select_from(activity_tags)
        .where(activity_tags.c.activity_id == entity_id)
    )
    return r.scalar_one(), None


# ─── GH #318 D8: Tag-side counters — rows per join table where tag_id ──────────


async def _count_t_service_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(service_tags).where(service_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_activity_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(activity_tags).where(activity_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_master_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(master_tags).where(master_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_location_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(location_tags).where(location_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_client_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(client_tags).where(client_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_visitor_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(visitor_tags).where(visitor_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_record_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(record_tags).where(record_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_t_photo_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    r = await s.execute(
        select(func.count()).select_from(photo_tags).where(photo_tags.c.tag_id == entity_id)
    )
    return r.scalar_one(), None


# ─── GH #324: the six delete-family subjects' counters ─────────────────────────
# Visit/Payment/UserSettings are leaves — FK_MATRIX rows are empty, so no
# counters exist for them (collect_dependencies returns [] before dispatch).


async def _count_p_photo_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    """Photo → photo_tags: join rows where photo_id (the photo's side of
    the #318 edge — auto-ness belongs to the matrix row)."""
    r = await s.execute(
        select(func.count()).select_from(photo_tags).where(photo_tags.c.photo_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_v_visits(s: AsyncSession, entity_id: str) -> _CountResult:
    """Visitor → visits: the visitor's rows via the NULLABLE
    ``visit.visitor_id`` (anonymous visits — visitor_id IS NULL — are not
    anybody's dependency and stay out of the count)."""
    r = await s.execute(
        select(func.count()).select_from(Visit).where(Visit.visitor_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_v_visitor_tags(s: AsyncSession, entity_id: str) -> _CountResult:
    """Visitor → visitor_tags: join rows where visitor_id (auto — the
    visitor's own tags die with him)."""
    r = await s.execute(
        select(func.count()).select_from(visitor_tags).where(visitor_tags.c.visitor_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_pos_staff_positions(s: AsyncSession, entity_id: str) -> _CountResult:
    """Position → staff_positions: join rows where position_id (the
    position's side of the #266 edge)."""
    r = await s.execute(
        select(func.count())
        .select_from(staff_positions)
        .where(staff_positions.c.position_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_spec_staff_specialties(s: AsyncSession, entity_id: str) -> _CountResult:
    """Specialty → staff_specialties: join rows where specialty_id (the
    dictionary's side of the #599 edge — auto-cascade, the materials
    pattern; the staff cards survive)."""
    r = await s.execute(
        select(func.count())
        .select_from(staff_specialties)
        .where(staff_specialties.c.specialty_id == entity_id)
    )
    return r.scalar_one(), None


async def _count_spec_services(s: AsyncSession, entity_id: str) -> _CountResult:
    """Specialty → services: ALL rows pointing at the specialty via
    ``specialty_id`` — the FK RESTRICT preview. Archived rows COUNT
    (``is_active`` deliberately not filtered: archiving a service never
    frees the direction, so the preview must match what RESTRICT would
    reject — every row). Since R2 the Service ORM model maps the
    ``specialty_id`` column (GH #599 Task 3) — no lightweight core-table
    stand-in anymore."""
    r = await s.execute(
        select(func.count())
        .select_from(Service)
        .where(Service.specialty_id == entity_id)
    )
    return r.scalar_one(), None


_COUNTERS: dict[tuple[type[Base], str], _CounterFn] = {
    (Staff, "activities"): _count_m_activities,
    (Staff, "users"): _count_m_users,
    (Staff, "masters"): _count_m_masters,
    (Staff, "master_tags"): _count_m_master_tags,
    (Staff, "staff_positions"): _count_m_staff_positions,
    (Staff, "staff_specialties"): _count_m_staff_specialties,
    (Location, "activities"): _count_l_activities,
    (Location, "location_tags"): _count_l_location_tags,
    (Location, "payment_method_locations"): _count_l_payment_method_locations,
    (Location, "photos"): _count_l_photos,
    (Service, "activities"): _count_s_activities,
    (Service, "tariffs"): _count_s_tariffs,
    (Service, "photos"): _count_s_photos,
    (Service, "service_tags"): _count_s_service_tags,
    (Service, "service_materials"): _count_s_service_materials,
    (Material, "service_materials"): _count_mat_service_materials,
    (Client, "records"): _count_c_records,
    (Client, "visitors"): _count_c_visitors,
    (Client, "client_tags"): _count_c_client_tags,
    (Client, "photos"): _count_c_photos,
    (Client, "users"): _count_c_users,
    (Record, "visits"): _count_r_visits,
    (Record, "payments"): _count_r_payments,
    (Record, "record_tags"): _count_r_record_tags,
    (Activity, "records"): _count_a_records,
    (Activity, "photos"): _count_a_photos,
    (Activity, "activity_tags"): _count_a_activity_tags,
    # GH #318 D8: the tag's side of the same join tables (count by tag_id).
    (Tag, "service_tags"): _count_t_service_tags,
    (Tag, "activity_tags"): _count_t_activity_tags,
    (Tag, "master_tags"): _count_t_master_tags,
    (Tag, "location_tags"): _count_t_location_tags,
    (Tag, "client_tags"): _count_t_client_tags,
    (Tag, "visitor_tags"): _count_t_visitor_tags,
    (Tag, "record_tags"): _count_t_record_tags,
    (Tag, "photo_tags"): _count_t_photo_tags,
    # GH #324: the photo/visitor/position sides of the same join tables
    # (leaves have no counters — their matrix rows are empty).
    (Photo, "photo_tags"): _count_p_photo_tags,
    (Visitor, "visits"): _count_v_visits,
    (Visitor, "visitor_tags"): _count_v_visitor_tags,
    (Position, "staff_positions"): _count_pos_staff_positions,
    (Specialty, "staff_specialties"): _count_spec_staff_specialties,
    (Specialty, "services"): _count_spec_services,
}


# ─── #285 D9б/в: per-row label builders → 409 ``items`` ────────────────────────
# Mirror of ``_COUNTERS``/``_ID_COLLECTORS`` dispatch: each collector selects the
# dependent rows WITH their human label. Wired for Record deps
# (``visits``/``payments``/``record_tags``), the Activity ``records`` dialog
# (#286 D1), the tag-side parents (#318 D6) and the Client dialog (#345 §4.3)
# — everything else keeps the bare tree (items=None; §5 boundary). Item ids
# match ``_ID_COLLECTORS`` exactly (the ``expected`` commit is built from
# these same ids: visit.id / payment.id / record_tags.tag_id).

type _ItemsFn = Callable[[AsyncSession, str], Awaitable[list[DependencyItem]]]

_NO_TARIFF_LABEL = "Без тарифа"  # tariff_id IS NULL (или service title недоступен)
_ANONYMOUS_LABEL = "Аноним"  # client_id IS NULL / имя клиента пусто (#286 D1)


async def _items_r_visits(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Visit label «{service.title}, {price}» — service via ``tariff_id``.

    ``tariff_id IS NULL`` → «Без тарифа, {price}»; a tariff whose service
    row is missing (не возникает по FK-матрице — tariffs.service_id NOT
    NULL, но fallback безопасен) → title becomes «Без тарифа» as well.
    """
    r = await s.execute(
        select(
            Visit.id.label("visit_id"),
            Visit.price.label("price"),
            Tariff.id.label("tariff_id"),
            Service.title.label("service_title"),
        )
        .outerjoin(Tariff, Visit.tariff_id == Tariff.id)
        .outerjoin(Service, Tariff.service_id == Service.id)
        .where(Visit.record_id == entity_id)
    )
    items: list[DependencyItem] = []
    for row in r.all():
        title = (
            row.service_title
            if row.tariff_id is not None and row.service_title is not None
            else _NO_TARIFF_LABEL
        )
        items.append(DependencyItem(id=row.visit_id, label=f"{title}, {row.price}"))
    return items


async def _items_r_payments(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Payment label «{amount}, {payment method name}» (#850 Task 5 → #913).

    The human label reads the assigned payment method's CURRENT ``name``
    — built-in («Наличные»/«Карта»/«Перевод») or custom alike. A legacy
    payment without a method shows the bare amount (the old text without
    the method part).
    """
    payment_method_name = (
        select(PaymentMethod.name)
        .where(PaymentMethod.id == Payment.payment_method_id)
        .correlate(Payment)
        .scalar_subquery()
        .label("payment_method_name")
    )
    r = await s.execute(
        select(Payment.id, Payment.amount, payment_method_name).where(Payment.record_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=(
                f"{row.amount}, {row.payment_method_name}"
                if row.payment_method_name is not None
                else f"{row.amount}"
            ),
        )
        for row in r.all()
    ]


async def _items_r_record_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """record_tags label «{tag title}» per link row — id = ``tag_id``."""
    r = await s.execute(
        select(record_tags.c.tag_id, Tag.title)
        .join(Tag, record_tags.c.tag_id == Tag.id)
        .where(record_tags.c.record_id == entity_id)
    )
    return [DependencyItem(id=row.tag_id, label=row.title) for row in r.all()]


async def _items_a_records(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Record label «{service.title}, {start date}, {client | Аноним}» (#286 D1).

    One query: Record → Activity → Service (the activity's service) +
    LEFT JOIN Client (``client_id`` nullable → «Аноним»; a NULL/empty
    client name degrades the same way). Date = ``Activity.start`` date
    part, ISO ``YYYY-MM-DD`` (locale-free). PII boundary per #285 D9б:
    the client name is visible to admin callers (not masked).
    """
    r = await s.execute(
        select(
            Record.id.label("record_id"),
            Service.title.label("service_title"),
            Activity.start.label("start"),
            Client.name.label("client_name"),
        )
        .join(Activity, Record.activity_id == Activity.id)
        .join(Service, Activity.service_id == Service.id)
        .outerjoin(Client, Record.client_id == Client.id)
        .where(Record.activity_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.record_id,
            label=(
                f"{row.service_title}, {row.start.date().isoformat()}, "
                f"{row.client_name if row.client_name else _ANONYMOUS_LABEL}"
            ),
        )
        for row in r.all()
    ]


# ─── GH #318 D6: tag-side label builders — one {id, label} per parent ──────────
# items.id = the PARENT's id (join rows carry no surrogate id; the same id
# convention as _items_r_record_tags, mirrored). All builders select the
# parent row for every join row with tag_id == entity_id. PII: no phones.


async def _items_t_service_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Service parent label «{title}» per service_tags link row."""
    r = await s.execute(
        select(Service.id, Service.title)
        .join(service_tags, Service.id == service_tags.c.service_id)
        .where(service_tags.c.tag_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.title) for row in r.all()]


async def _items_t_location_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Location parent label «{title}» per location_tags link row."""
    r = await s.execute(
        select(Location.id, Location.title)
        .join(location_tags, Location.id == location_tags.c.location_id)
        .where(location_tags.c.tag_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.title) for row in r.all()]


async def _items_t_client_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Client parent label «{name | Аноним}» per client_tags link row
    (Client.name is nullable — the same fallback as _items_a_records)."""
    r = await s.execute(
        select(Client.id, Client.name)
        .join(client_tags, Client.id == client_tags.c.client_id)
        .where(client_tags.c.tag_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=row.name if row.name else _ANONYMOUS_LABEL,
        )
        for row in r.all()
    ]


async def _items_t_visitor_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Visitor parent label «{name}» per visitor_tags link row (NOT NULL)."""
    r = await s.execute(
        select(Visitor.id, Visitor.name)
        .join(visitor_tags, Visitor.id == visitor_tags.c.visitor_id)
        .where(visitor_tags.c.tag_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.name) for row in r.all()]


async def _items_t_master_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Staff parent label via the two-table build master_tags.master_id →
    masters.staff_id → staff (the join targets the extension table, GH
    #266 D9). Node id = staff_id — the card's id, matching _ID_COLLECTORS."""
    r = await s.execute(
        select(Staff.id, Staff.first_name, Staff.last_name)
        .join(Master, Staff.id == Master.staff_id)
        .join(master_tags, Master.staff_id == master_tags.c.master_id)
        .where(master_tags.c.tag_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=f"{row.first_name} {row.last_name}",
        )
        for row in r.all()
    ]


async def _items_t_activity_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Activity parent label «{service.title}, {date}» per activity_tags
    link row — date one-liner in the records style (service via the
    activity's service_id)."""
    r = await s.execute(
        select(Activity.id, Service.title, Activity.start)
        .join(activity_tags, Activity.id == activity_tags.c.activity_id)
        .join(Service, Activity.service_id == Service.id)
        .where(activity_tags.c.tag_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=f"{row.title}, {row.start.date().isoformat()}",
        )
        for row in r.all()
    ]


async def _items_t_record_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Record parent label «{service.title}, {date}, {client | Аноним}» per
    record_tags link row — the full records-style one-liner (mirrors
    _items_a_records: Record → Activity → Service + LEFT JOIN Client)."""
    r = await s.execute(
        select(
            Record.id.label("record_id"),
            Service.title.label("service_title"),
            Activity.start.label("start"),
            Client.name.label("client_name"),
        )
        .join(record_tags, Record.id == record_tags.c.record_id)
        .join(Activity, Record.activity_id == Activity.id)
        .join(Service, Activity.service_id == Service.id)
        .outerjoin(Client, Record.client_id == Client.id)
        .where(record_tags.c.tag_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.record_id,
            label=(
                f"{row.service_title}, {row.start.date().isoformat()}, "
                f"{row.client_name if row.client_name else _ANONYMOUS_LABEL}"
            ),
        )
        for row in r.all()
    ]


async def _items_t_photo_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Photo parent label «{filename}» per photo_tags link row (Photo has
    no title field — the filename is the human-readable handle)."""
    r = await s.execute(
        select(Photo.id, Photo.filename)
        .join(photo_tags, Photo.id == photo_tags.c.photo_id)
        .where(photo_tags.c.tag_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.filename) for row in r.all()]


# ─── GH #324: the six subjects' label builders — one {id, label} per dep ────────
# Mirror of the #318 tag-side builders with the perspective flipped: the
# item is the row that will be affected BY the subject's delete. PII
# boundary unchanged — titles/names/dates only, no phones.


async def _items_p_photo_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Photo → photo_tags: Tag label «{title}» per link row — id =
    ``tag_id`` within the photo's scope (the same id convention the
    ``expected`` id-collector uses)."""
    r = await s.execute(
        select(Tag.id, Tag.title)
        .join(photo_tags, Tag.id == photo_tags.c.tag_id)
        .where(photo_tags.c.photo_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.title) for row in r.all()]


async def _items_v_visits(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Visitor → visits label «{service.title}, {price}» — the records
    one-liner (_items_r_visits style) via ``tariff_id``; a tariff-less
    visit degrades to «Без тарифа, {price}». Id = ``visit.id`` (the same
    id the ``expected`` commit verifies)."""
    r = await s.execute(
        select(
            Visit.id.label("visit_id"),
            Visit.price.label("price"),
            Tariff.id.label("tariff_id"),
            Service.title.label("service_title"),
        )
        .outerjoin(Tariff, Visit.tariff_id == Tariff.id)
        .outerjoin(Service, Tariff.service_id == Service.id)
        .where(Visit.visitor_id == entity_id)
    )
    items: list[DependencyItem] = []
    for row in r.all():
        title = (
            row.service_title
            if row.tariff_id is not None and row.service_title is not None
            else _NO_TARIFF_LABEL
        )
        items.append(DependencyItem(id=row.visit_id, label=f"{title}, {row.price}"))
    return items


async def _items_v_visitor_tags(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Visitor → visitor_tags: Tag label «{title}» per link row — id =
    ``tag_id`` (auto dep, but the node still carries items — the tree is
    complete; the client filters by ``auto``, not by items presence)."""
    r = await s.execute(
        select(Tag.id, Tag.title)
        .join(visitor_tags, Tag.id == visitor_tags.c.tag_id)
        .where(visitor_tags.c.visitor_id == entity_id)
    )
    return [DependencyItem(id=row.id, label=row.title) for row in r.all()]


async def _items_pos_staff_positions(
    s: AsyncSession,
    entity_id: str,
) -> list[DependencyItem]:
    """Position → staff_positions: Staff label «{first_name} {last_name}»
    per link row — id = ``staff_id`` (the id the ``expected`` commit
    verifies; the same two-name form as _items_t_master_tags)."""
    r = await s.execute(
        select(Staff.id, Staff.first_name, Staff.last_name)
        .join(staff_positions, Staff.id == staff_positions.c.staff_id)
        .where(staff_positions.c.position_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=f"{row.first_name} {row.last_name}",
        )
        for row in r.all()
    ]


# ─── GH #345 §4.3: Client dialog label builders ────────────────────────────────
# Mirror the ready-made builders: records — the date one-liner of
# ``_items_a_records`` («{service.title}, {date}, {client | Аноним}» —
# the client component is the deleting client's own name, «Аноним» when
# NULL/empty); visitors — the name with the «Аноним» fallback (#318 D6
# style; Visitor.name is NOT NULL but an empty string degrades safely).
# PII boundary #285 D9: NO phones — names/titles/dates only.
# Blocked activities nodes of Staff/Location/Service deliberately carry
# NO items builder (§4.3): a blocked node is never confirmed, expected is
# never built from it — counters only.


async def _items_c_records(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Record label «{service.title}, {start date}, {client | Аноним}» —
    the ``(Activity, "records")`` one-liner mirrored for the client
    dialog (Record → Activity → Service, date = ``Activity.start`` date
    part, ISO ``YYYY-MM-DD``; the client name is the deleting client's)."""
    r = await s.execute(
        select(
            Record.id.label("record_id"),
            Service.title.label("service_title"),
            Activity.start.label("start"),
            Client.name.label("client_name"),
        )
        .join(Activity, Record.activity_id == Activity.id)
        .join(Service, Activity.service_id == Service.id)
        .outerjoin(Client, Record.client_id == Client.id)
        .where(Record.client_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.record_id,
            label=(
                f"{row.service_title}, {row.start.date().isoformat()}, "
                f"{row.client_name if row.client_name else _ANONYMOUS_LABEL}"
            ),
        )
        for row in r.all()
    ]


async def _items_c_visitors(s: AsyncSession, entity_id: str) -> list[DependencyItem]:
    """Visitor label «{name}» — the #318 D6 name builder mirrored for
    the client dialog («Аноним» fallback on a falsy name)."""
    r = await s.execute(
        select(Visitor.id, Visitor.name).where(Visitor.client_id == entity_id)
    )
    return [
        DependencyItem(
            id=row.id,
            label=row.name if row.name else _ANONYMOUS_LABEL,
        )
        for row in r.all()
    ]


_ITEM_COLLECTORS: dict[tuple[type[Base], str], _ItemsFn] = {
    (Record, "visits"): _items_r_visits,
    (Record, "payments"): _items_r_payments,
    (Record, "record_tags"): _items_r_record_tags,
    (Activity, "records"): _items_a_records,
    # ─── GH #318 D6: the tag's side — one {id, label} per PARENT row ────
    # (items.id = the parent's id — join rows have no surrogate id). Labels
    # per plan Task 1: Service/Location → title; Client/Visitor → name
    # (Client.name nullable → «Аноним»); Staff → the staff card name via
    # masters.staff_id; Record/Activity → date one-liners in the records
    # style; Photo → filename. PII boundary: NO phones (labels are names /
    # titles / dates only — admin-only route, same audience as records).
    (Tag, "service_tags"): _items_t_service_tags,
    (Tag, "activity_tags"): _items_t_activity_tags,
    (Tag, "master_tags"): _items_t_master_tags,
    (Tag, "location_tags"): _items_t_location_tags,
    (Tag, "client_tags"): _items_t_client_tags,
    (Tag, "visitor_tags"): _items_t_visitor_tags,
    (Tag, "record_tags"): _items_t_record_tags,
    (Tag, "photo_tags"): _items_t_photo_tags,
    # ─── GH #324: the six subjects' sides ────────────────────────────────
    # (leaves have no deps — no builders. Photo/Position → the OTHER side
    # of the #318 join edges; Visitor → visits one-liners + own tags.)
    (Photo, "photo_tags"): _items_p_photo_tags,
    (Visitor, "visits"): _items_v_visits,
    (Visitor, "visitor_tags"): _items_v_visitor_tags,
    (Position, "staff_positions"): _items_pos_staff_positions,
    # GH #345 §4.3: the Client dialog one-liners (records = date one-liner
    # mirror of _items_a_records; visitors = name with «Аноним» fallback).
    # Staff/Location/Service activities stay UNWIRED here — blocked nodes
    # are never confirmed, items are deliberately not introduced.
    (Client, "records"): _items_c_records,
    (Client, "visitors"): _items_c_visitors,
}


# ─── #286 D1: recursive two-level Activity subtree ─────────────────────────────
# FK_MATRIX[Activity] lists only DIRECT FK children (records/photos/
# activity_tags). The deferred-delete dialog needs the full subtree: for
# each direct record its own non-auto deps (visits/payments; record_tags
# is auto and excluded). The recursion reuses the Record-level counters +
# label-builders (#285) AS IS, per record id. Visit/Payment have no
# non-auto deps of their own, so the recursion stops at depth 2.

type _ChildrenFn = Callable[[AsyncSession, str], Awaitable[list[DependencyNode]]]


async def _activity_children_nodes(
    session: AsyncSession,
    activity_id: str,
) -> list[DependencyNode]:
    """Second-level nodes for an activity: aggregated visits + payments.

    For every NON-AUTO dep of ``FK_MATRIX[Record]`` (visits, payments),
    sums the per-record counts and concatenates the per-record items
    (``_COUNTERS``/``_ITEM_COLLECTORS`` — the #285 builders run
    unchanged per record). Zero-total deps are skipped (§5). Nodes are
    appended after the matrix nodes, so the client-side auto-filter
    keeps the dialog order records → visits → payments.
    """
    r = await session.execute(select(Record.id).where(Record.activity_id == activity_id))
    record_ids = list(r.scalars().all())
    if not record_ids:
        return []

    nodes: list[DependencyNode] = []
    for dep in FK_MATRIX.get(Record, []):
        if dep.auto:
            continue  # record_tags — auto, excluded from the subtree (#286 D1).
        counter = _COUNTERS[(Record, dep.entity)]
        item_collector = _ITEM_COLLECTORS.get((Record, dep.entity))
        total = 0
        items: list[DependencyItem] = []
        for record_id in record_ids:
            count, _preview = await counter(session, record_id)
            total += count
            if item_collector is not None and count:
                items.extend(await item_collector(session, record_id))
        if not total:
            continue
        nodes.append(
            DependencyNode(
                entity=dep.entity,
                relation=dep.relation,
                count=total,
                allowed_actions=list(dep.allowed_actions),
                auto=dep.auto,
                items=items or None,
            )
        )
    return nodes


_RECURSIVE_CHILDREN: dict[type[Base], _ChildrenFn] = {
    Activity: _activity_children_nodes,
}


# ─── 409 builder ────────────────────────────────────────────────────────────────


async def collect_dependencies(
    session: AsyncSession,
    model: type,
    entity_id: str,
) -> list[DependencyNode]:
    """Run COUNT queries for each FK relation in ``FK_MATRIX[model]``.

    Returns the 409 ``dependencies`` array. Zero-count deps are skipped (§5).
    Each node carries: ``entity``, ``relation``, ``count``, ``allowed_actions``,
    ``message``; Client → visitors additionally carries
    ``cascade_preview`` = ``{"visits": N}`` (NO payments per §5); Record deps
    (#285 D9б/в), the Activity dialog, the tag-side parents (#318 D6) and the
    Client dialog (#345 §4.3) additionally carry ``items`` = one ``{id, label}``
    per dependent row (other entities → ``items=None``, §5 boundary).
    Every node also carries ``auto`` = the matrix's ``FKDependency.auto``
    (rev8: server-resolved deps like record_tags are flagged so the
    client can filter them without hardcoding entity names).

    #286 D1: entities whose dialog tree spans MORE than one matrix level
    (``_RECURSIVE_CHILDREN`` — Activity → records → visits/payments)
    append their second-level nodes after the matrix nodes; the matrix
    itself stays the direct-FK mirror.

    Used by Task 9's unified DELETE route — the no-body 409 builder AND
    both #285 409 paths (``has_dependencies`` dry-run + ``stale_dependencies``
    commit), so items appear in every serialized tree.
    """
    deps = FK_MATRIX.get(model, [])
    if not deps:
        return []

    nodes: list[DependencyNode] = []
    for dep in deps:
        counter = _COUNTERS.get((model, dep.entity))
        if counter is None:  # defensive — full matrix wires every dep.
            continue
        count, preview = await counter(session, entity_id)
        if not count:
            continue  # §5: skip zero-count deps.
        # #285 D9б/в: Record deps carry per-row one-line labels; other
        # entities have no collector → items stays None (§5 boundary).
        item_collector = _ITEM_COLLECTORS.get((model, dep.entity))
        items = await item_collector(session, entity_id) if item_collector else None
        nodes.append(
            DependencyNode(
                entity=dep.entity,
                relation=dep.relation,
                count=count,
                allowed_actions=list(dep.allowed_actions),
                auto=dep.auto,
                message=dep.message,
                cascade_preview=preview,
                items=items,
            )
        )
    # #286 D1: second-level nodes (Activity → records → visits/payments)
    # appended after the matrix nodes — the client-side auto-filter keeps
    # the dialog order records → visits → payments.
    recursion = _RECURSIVE_CHILDREN.get(model)
    if recursion is not None:
        nodes.extend(await recursion(session, entity_id))
    return nodes


def has_blocking_deps(nodes: list[DependencyNode]) -> bool:
    """``True`` if any node has ``allowed_actions == []`` (the activities case).

    Such an entity cannot be deleted by either DELETE mode — only archived.
    """
    return any(not n.allowed_actions for n in nodes)


# ─── #285: id-collectors for the expected-state check (rev5/rev6) ──────────────
# Mirror of ``_COUNTERS``: same (model, entity) dispatch, but each collector
# returns the dependent rows' IDs instead of a count — the input for the
# deferred-delete commit's ``expected`` id-set verification.
# Join tables have no single-column PK: a record_tags link row is identified
# by its ``tag_id`` within the parent record's scope.

type _IdsFn = Callable[[AsyncSession, str], Awaitable[list[str]]]


async def _ids_r_visits(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(Visit.id).where(Visit.record_id == entity_id))
    return list(r.scalars().all())


async def _ids_r_payments(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(Payment.id).where(Payment.record_id == entity_id))
    return list(r.scalars().all())


async def _ids_r_record_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(record_tags.c.tag_id).where(record_tags.c.record_id == entity_id))
    return list(r.scalars().all())


# ─── #286 D2: Activity direct id-collectors ─────────────────────────────────────
# Mirror of the Record collectors: records (direct FK child), photos (auto)
# and activity_tags (auto join rows) — the direct level of the subtree.


async def _ids_a_records(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(Record.id).where(Record.activity_id == entity_id))
    return list(r.scalars().all())


async def _ids_a_photos(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(Photo.id).where(Photo.activity_id == entity_id))
    return list(r.scalars().all())


async def _ids_a_activity_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(activity_tags.c.tag_id).where(activity_tags.c.activity_id == entity_id)
    )
    return list(r.scalars().all())


# ─── GH #318 D8: Tag-side id-collectors — parent ids per join table ────────────
# The route's ``expected`` subset verification consumes these; without them
# the check is silently empty (the same quiet-skip as the counters).


async def _ids_t_service_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(service_tags.c.service_id).where(service_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


async def _ids_t_activity_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(activity_tags.c.activity_id).where(activity_tags.c.tag_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_t_master_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(master_tags.c.master_id).where(master_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


async def _ids_t_location_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(location_tags.c.location_id).where(location_tags.c.tag_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_t_client_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(client_tags.c.client_id).where(client_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


async def _ids_t_visitor_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(visitor_tags.c.visitor_id).where(visitor_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


async def _ids_t_record_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(record_tags.c.record_id).where(record_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


async def _ids_t_photo_tags(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(photo_tags.c.photo_id).where(photo_tags.c.tag_id == entity_id))
    return list(r.scalars().all())


# ─── GH #324: the six subjects' id-collectors ───────────────────────────────────
# Leaves (Visit/Payment/UserSettings) have no deps — no collectors. The
# join tables have no single-column PK: a link row is identified by its
# ``tag_id``/``staff_id`` within the owner's scope (the #318 convention).


async def _ids_p_photo_tags(s: AsyncSession, entity_id: str) -> list[str]:
    """Photo → photo_tags: the link rows' ``tag_id`` values (the same id
    convention as (Tag, "photo_tags") — mirrored, the other scope column)."""
    r = await s.execute(select(photo_tags.c.tag_id).where(photo_tags.c.photo_id == entity_id))
    return list(r.scalars().all())


async def _ids_v_visits(s: AsyncSession, entity_id: str) -> list[str]:
    """Visitor → visits: ``visit.id`` collected by ``visitor_id`` — the
    real row PK (visits are deleted rows, not join rows)."""
    r = await s.execute(select(Visit.id).where(Visit.visitor_id == entity_id))
    return list(r.scalars().all())


async def _ids_v_visitor_tags(s: AsyncSession, entity_id: str) -> list[str]:
    """Visitor → visitor_tags: the link rows' ``tag_id`` values (auto dep —
    still collected: the executor deletes the group and the ``expected``
    commit carries it, spec §4)."""
    r = await s.execute(select(visitor_tags.c.tag_id).where(visitor_tags.c.visitor_id == entity_id))
    return list(r.scalars().all())


async def _ids_pos_staff_positions(s: AsyncSession, entity_id: str) -> list[str]:
    """Position → staff_positions: the link rows' ``staff_id`` values."""
    r = await s.execute(
        select(staff_positions.c.staff_id).where(staff_positions.c.position_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_spec_staff_specialties(s: AsyncSession, entity_id: str) -> list[str]:
    """Specialty → staff_specialties: the link rows' ``staff_id`` values
    (auto dep — still collected: the ``expected`` commit payload is
    per-entity and complete, the #324 convention)."""
    r = await s.execute(
        select(staff_specialties.c.staff_id).where(staff_specialties.c.specialty_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_spec_services(s: AsyncSession, entity_id: str) -> list[str]:
    """Specialty → services: ids of ALL rows linked via ``specialty_id``
    (non-auto dep — the S5 race-gate mirror of (Service, "activities"),
    GH #345 §4.3): a service switched onto the specialty mid-window makes
    the commit ``stale_dependencies`` BEFORE the FK RESTRICT could turn
    the hard delete into an IntegrityError."""
    r = await s.execute(
        select(Service.id).where(Service.specialty_id == entity_id)
    )
    return list(r.scalars().all())


# ─── GH #345 §4.3: archivable-family id-collectors ─────────────────────────────
# Manual pairs (no factory — join paths are heterogeneous): the staff
# activities reach through the ``masters`` extension string
# (``masters.staff_id`` is PK AND the FK target, so ``Activity.master_id``
# equals the staff id — the same direct form as ``_count_m_activities``);
# location/service/client deps are plain direct FKs. ONLY non-auto deps
# are wired: the expected-state race gate (S5) needs the activities
# id-set of Staff/Location/Service and the records/visitors id-sets of
# Client; the auto deps resolve themselves and carry nothing to confirm.


async def _ids_m_activities(s: AsyncSession, entity_id: str) -> list[str]:
    # Via the masters extension: activities.master_id → masters.staff_id =
    # staff.id — PK identity makes the direct comparison exact (mirror of
    # ``_count_m_activities``).
    r = await s.execute(
        select(Activity.id).where(Activity.master_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_l_activities(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(Activity.id).where(Activity.location_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_s_activities(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(Activity.id).where(Activity.service_id == entity_id)
    )
    return list(r.scalars().all())


async def _ids_c_records(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(select(Record.id).where(Record.client_id == entity_id))
    return list(r.scalars().all())


async def _ids_c_visitors(s: AsyncSession, entity_id: str) -> list[str]:
    r = await s.execute(
        select(Visitor.id).where(Visitor.client_id == entity_id)
    )
    return list(r.scalars().all())


_ID_COLLECTORS: dict[tuple[type[Base], str], _IdsFn] = {
    (Record, "visits"): _ids_r_visits,
    (Record, "payments"): _ids_r_payments,
    (Record, "record_tags"): _ids_r_record_tags,
    (Activity, "records"): _ids_a_records,
    (Activity, "photos"): _ids_a_photos,
    (Activity, "activity_tags"): _ids_a_activity_tags,
    # GH #318 D8: the tag's side — parent ids keyed by join-table entity.
    (Tag, "service_tags"): _ids_t_service_tags,
    (Tag, "activity_tags"): _ids_t_activity_tags,
    (Tag, "master_tags"): _ids_t_master_tags,
    (Tag, "location_tags"): _ids_t_location_tags,
    (Tag, "client_tags"): _ids_t_client_tags,
    (Tag, "visitor_tags"): _ids_t_visitor_tags,
    (Tag, "record_tags"): _ids_t_record_tags,
    (Tag, "photo_tags"): _ids_t_photo_tags,
    # GH #324: the photo/visitor/position sides (leaves have no deps).
    (Photo, "photo_tags"): _ids_p_photo_tags,
    (Visitor, "visits"): _ids_v_visits,
    (Visitor, "visitor_tags"): _ids_v_visitor_tags,
    (Position, "staff_positions"): _ids_pos_staff_positions,
    (Specialty, "staff_specialties"): _ids_spec_staff_specialties,
    (Specialty, "services"): _ids_spec_services,
    # GH #345 §4.3: the archivable family — non-auto deps only (the S5
    # race gate: an activity/record/visitor appearing mid-window must be
    # caught by the expected-subset check, not fall through as blocked).
    (Staff, "activities"): _ids_m_activities,
    (Location, "activities"): _ids_l_activities,
    (Service, "activities"): _ids_s_activities,
    (Client, "records"): _ids_c_records,
    (Client, "visitors"): _ids_c_visitors,
}


# ─── #286 D2: second-level id-collection (Activity → records → visits/payments) ─
# The Activity dialog tree spans TWO matrix levels; the ``expected`` commit
# carries id-sets for BOTH levels. visits/payments are not direct FK deps of
# Activity (absent from FK_MATRIX[Activity]), so they are collected by a
# dedicated subtree extender instead of the direct ``_ID_COLLECTORS`` loop —
# mirror of ``_RECURSIVE_CHILDREN`` in the preview path.


async def _activity_dependency_ids(
    session: AsyncSession,
    activity_id: str,
) -> dict[str, list[str]]:
    """Second-level id-sets: visits and payments of EVERY record of the
    activity (one JOIN query each — no per-record N+1). Only non-empty
    lists are included, mirroring :func:`collect_dependency_ids`."""
    out: dict[str, list[str]] = {}
    visit_r = await session.execute(
        select(Visit.id)
        .join(Record, Visit.record_id == Record.id)
        .where(Record.activity_id == activity_id)
    )
    visits = list(visit_r.scalars().all())
    if visits:
        out["visits"] = visits
    payment_r = await session.execute(
        select(Payment.id)
        .join(Record, Payment.record_id == Record.id)
        .where(Record.activity_id == activity_id)
    )
    payments = list(payment_r.scalars().all())
    if payments:
        out["payments"] = payments
    return out


_RECURSIVE_IDS: dict[type[Base], Callable[[AsyncSession, str], Awaitable[dict[str, list[str]]]]] = {
    Activity: _activity_dependency_ids,
}


async def collect_dependency_ids(
    session: AsyncSession,
    model: type,
    entity_id: str,
) -> dict[str, list[str]]:
    """Collect the id-lists of dependent rows per FK entity (#285 rev6).

    Returns ``{entity: [dependent row ids]}`` for every relation wired in
    :data:`_ID_COLLECTORS` (only non-empty lists are included). This is the
    CURRENT state side of the deferred-delete ``expected`` verification:
    the route compares these sets against the id-sets the caller confirmed
    at dry-run time (subset semantics — spec §3 D9a).

    Auto-deps (e.g. ``record_tags``) ARE collected here (the task's payload
    is per-entity and complete); whether they participate in the check is
    decided by :func:`stale_expected_entities`.

    #286 D2: entities with a two-level dialog tree
    (``_RECURSIVE_IDS`` — Activity → records → visits/payments) extend
    their per-entity map with the second-level id-sets after the direct
    loop.
    """
    deps = FK_MATRIX.get(model, [])
    if not deps:
        return {}
    out: dict[str, list[str]] = {}
    for dep in deps:
        collector = _ID_COLLECTORS.get((model, dep.entity))
        if collector is None:  # defensive — mirrors _COUNTERS wiring.
            continue
        ids = await collector(session, entity_id)
        if ids:
            out[dep.entity] = ids
    # #286 D2: second-level subtree ids appended after the direct level —
    # the per-entity payload stays complete across both matrix levels.
    recursion = _RECURSIVE_IDS.get(model)
    if recursion is not None:
        for entity, ids in (await recursion(session, entity_id)).items():
            out.setdefault(entity, []).extend(ids)
    return out


# ─── #286 D2: entities verified at the SECOND matrix level ─────────────────────
# Activity's dialog tree spans two matrix levels (direct records + each
# record's visits/payments). visits/payments are NOT direct FK deps of
# Activity (absent from FK_MATRIX[Activity]) yet ARE part of the
# user-confirmed subtree — verified like non-auto deps by
# :func:`stale_expected_entities`. Derived from FK_MATRIX[Record]'s
# non-auto deps so a future Record-level dep stays consistent.
_RECURSIVE_VERIFY: dict[type[Base], frozenset[str]] = {
    Activity: frozenset(dep.entity for dep in FK_MATRIX[Record] if not dep.auto),
}


def stale_expected_entities(
    model: type,
    now_ids: dict[str, list[str]],
    expected: dict[str, list[str]],
) -> list[str]:
    """Entity keys whose CURRENT id-set is NOT a subset of ``expected`` (#285).

    Subset, not equality (spec §3 D9a): a dependency that disappeared during
    the undo window does NOT block (deleting less than was confirmed); a
    dependency that APPEARED does block. A missing ``expected`` key means
    «nothing was confirmed» for that entity — any current row is stale.

    Auto-deps (``FKDependency.auto``, e.g. record_tags) NEVER participate:
    they resolve themselves during execution, so the user could not have
    confirmed them and a mid-window tag link is not a race.

    #286 D2: for two-level trees (``_RECURSIVE_VERIFY`` — Activity), the
    second-level entities (visits/payments) verify the same way even though
    they are not direct FK deps — a visit that appeared inside an
    already-confirmed record is a mid-window race the user never confirmed.
    """
    matrix = {dep.entity: dep for dep in FK_MATRIX.get(model, [])}
    recursive_verify = _RECURSIVE_VERIFY.get(model, frozenset())
    stale: list[str] = []
    for entity, ids in now_ids.items():
        dep = matrix.get(entity)
        if dep is None:
            if entity not in recursive_verify:
                continue  # unknown entities are never verified.
            # Second-level subtree entity — verified like a user choice.
        elif dep.auto:
            continue
        if not set(ids) <= set(expected.get(entity, [])):
            stale.append(entity)
    return stale


def validate_resolutions(
    model: type,
    nodes: list[DependencyNode],
    resolutions_body: dict[str, str],
) -> list[ResolutionIssue]:
    """Validate the user's ``resolutions`` body against the FK matrix (§6, §16).

    For each NON-AUTO dep with count > 0 (present in ``nodes``):
      * the action MUST be present in ``allowed_actions``.

    Blocked deps (``allowed_actions == []``, e.g. activities) → INVALID regardless
    of the body (raising them maps to 422 'archive instead').

    Auto deps (Master→users, ``*_tags`` с родительской стороны, tariffs,
    photos) → IGNORED — any user-sent action for an auto dep is silently
    accepted (§16); never an error. NB (GH #318 D1, the perspective rule):
    the SAME ``*_tags`` join tables are NON-auto in ``FK_MATRIX[Tag]`` —
    auto-ness belongs to the matrix row, not the table.

    Returns ``[]`` when valid.
    """
    deps_by_entity = {dep.entity: dep for dep in FK_MATRIX.get(model, [])}
    errors: list[ResolutionIssue] = []

    for node in nodes:
        dep = deps_by_entity.get(node.entity)
        if dep is None:
            continue  # unknown entity in tree — defensive, should not happen.

        if not dep.allowed_actions:
            # Blocked → invalid no matter what the body says (§6 rule 4).
            errors.append(
                ResolutionIssue(
                    relation=node.relation,
                    message=(
                        f"Есть блокирующая зависимость ({node.relation}); "
                        f"удалите вручную или архивируйте"
                    ),
                )
            )
            continue

        if dep.auto:
            # §16: auto deps are resolved automatically; user-sent values ignored.
            continue

        user_action = resolutions_body.get(node.entity)
        if user_action is None:
            errors.append(
                ResolutionIssue(
                    relation=node.relation,
                    message=(
                        f"Не указано действие для «{node.relation}» "
                        f"(allowed: {dep.allowed_actions})"
                    ),
                )
            )
        elif user_action not in dep.allowed_actions:
            errors.append(
                ResolutionIssue(
                    relation=node.relation,
                    message=(
                        f"Недопустимое действие «{user_action}» для "
                        f"«{node.relation}»; allowed: {dep.allowed_actions}"
                    ),
                )
            )

    return errors


# ─── Per-(Model, FK-entity) dep handlers — Task 10 executor dispatch ───────────
# Called by ``GenericService.resolve_delete`` (spec §6 execution order
# nullify → cascade → hard delete). Each handler is a free async function
# taking ``(self, session, entity_id)``; the shared signature is kept for
# registry uniformity (the ``_FkHandlerFn`` type is one callable shape).
# GH #327: the CLIENT cascade handlers are gone — the client execute
# branch runs the ``usecases.clients.delete_client`` scenario; only the
# client NULLIFY handlers stay (the scenario dispatches them via
# ``FK_MATRIX[Client]``/``NULLIFY_HANDLERS``).

# The handlers are registry-uniform: one callable shape serves EVERY
# GenericService parameterization (the executor dispatches ``self`` of
# whichever concrete service owns the entity) — hence ``Any, Any, Any``
# for the schema type parameters.
type _FkHandlerFn = Callable[[GenericService[Any, Any, Any], AsyncSession, str], Awaitable[None]]


# ─── nullify handlers ───────────────────────────────────────────────────────────


async def _h_nullify_service_photos(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Service → photos auto-nullify: ``Photo.service_id`` set NULL (survives)."""
    await session.execute(
        update(Photo).where(Photo.service_id == entity_id).values(service_id=None)
    )


async def _h_nullify_client_records(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Client → records user-choice nullify: ``Record.client_id`` set NULL
    (records become anonymous — survive with their payments record-scoped)."""
    await session.execute(
        update(Record).where(Record.client_id == entity_id).values(client_id=None)
    )


async def _h_nullify_client_photos(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Client → photos auto-nullify (GH #211): ``Photo.client_id`` set NULL.
    The photo row survives — losing its owner never deletes a photo."""
    await session.execute(update(Photo).where(Photo.client_id == entity_id).values(client_id=None))


async def _h_nullify_location_photos(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Location → photos auto-nullify (GH #211): ``Photo.location_id`` set NULL.
    The photo row survives — losing its owner never deletes a photo."""
    await session.execute(
        update(Photo).where(Photo.location_id == entity_id).values(location_id=None)
    )


# ─── cascade handlers ───────────────────────────────────────────────────────────


async def _unlink_or_delete_account(
    session: AsyncSession,
    card_model: type[Staff] | type[Client],
    entity_id: str,
    *,
    staff_side: bool,
) -> int:
    """#611 spec §3.4 — the CONDITIONAL account cascade shared by the
    Staff and Client card deletes.

    Per linked account of the dying card (``card_model.user_id`` — the
    identity link lives ON THE CARD, unique nullable FK):

    * the dying card's ``user_id`` is cleared FIRST — immediate FK
      enforcement forbids deleting a User with a live link;
    * a card of the OTHER type still linked to the account → the
      account, its UserSettings and its remaining sessions survive. On
      the staff side this branch additionally revokes every
      STAFF-audience session (a departing employee leaves no live staff
      access) and strips the staff role (``User.role`` → NULL — the
      client persona is the absence of a staff role); the client link,
      client sessions and client login are untouched;
    * otherwise it was the LAST linked card: one transaction (the
      caller's ``@transactional`` boundary) deletes all Sessions (both
      audiences), UserProfile and UserSettings, then the User row. Other
      ``users.id`` references follow their own rules: password-setup
      tokens die by their own ON DELETE CASCADE;
      ``audit_logs.user_id`` is nulled by its ON DELETE SET NULL with
      the records KEPT.

    Returns the hard-deleted user count (0/1) — the client scenario
    marks ``"users"`` by REAL ROWCOUNT (the account-free commit set
    stays byte-identical, the ``archive_staff`` rowcount precedent).
    The staff executor ignores the return value: its grid is
    dispatch-fact.
    """
    from src.auth.service import get_auth_service  # LAZY — cycle discipline
    from src.services.user import get_user_service

    user_id = (
        await session.execute(select(card_model.user_id).where(card_model.id == entity_id))
    ).scalar_one_or_none()
    if user_id is None:
        # A card without an account deletes exactly as before.
        return 0

    other_model = Client if staff_side else Staff
    other_link = (
        await session.execute(
            select(other_model.id)
            .where(other_model.user_id == user_id)
            .limit(1)
        )
    ).scalar_one_or_none()

    # 1. Clear the dying card's link BEFORE any account write — the
    #    immediate FK on ``card.user_id`` would forbid the User delete.
    await session.execute(update(card_model).where(card_model.id == entity_id).values(user_id=None))

    if other_link is not None:
        # 2a. A card of the other type remains — the account survives.
        if staff_side:
            await get_auth_service().revoke_user_sessions(
                session,
                user_id,
                audience=SessionAudience.STAFF,
            )
            await get_user_service().clear_role(session, user_id)
        return 0

    # 2b. Last card: the account dies with it (spec order — sessions →
    #     profile → settings → User). The card row itself is deleted by
    #     the caller's own step AFTER this handler.
    await get_auth_service().revoke_user_sessions(session, user_id)
    await session.execute(delete(UserProfile).where(UserProfile.user_id == user_id))
    await UserSettingsService.delete_by_user_ids(session, [user_id])
    await session.execute(delete(User).where(User.id == user_id))
    return 1


async def revoke_sessions_for_staff_archive(
    session: AsyncSession,
    staff_id: str,
) -> int:
    """#611 spec §3.4 — the ``archive_user`` checkbox's session sweep.

    The archive Staff scenario (``usecases.staff.archive_staff``) pairs
    the account deactivation (``UserService.deactivate_active_by_staff``)
    with a WHOLE-ACCOUNT session revocation: «User деактивируется и все
    её сессии обеих аудиторий становятся недействительными». This is the
    soft counterpart of :func:`_unlink_or_delete_account` — the account
    row itself STAYS (a deactivated User keeps its settings, profile and
    cards), so there is no conditional last-card logic here: the sweep is
    keyed by the card link (``staff.user_id``) and silently no-ops for a
    card without an account.

    The client access of the deactivated User closes fully WITHOUT extra
    writes: the guards already refuse to resolve an inactive User and the
    OTP/call delivery skips its phone — with every session row gone there
    is no way in until reactivation. Uses the S8 whole-account sweep
    (``audience=None`` — both audiences), the same mechanism the
    password-setup link uses; runs inside the scenario's
    ``@transactional`` boundary (flush, no commit). Returns the rowcount
    (0 = nothing revoked — not an error).
    """
    user_id = (
        await session.execute(select(Staff.user_id).where(Staff.id == staff_id))
    ).scalar_one_or_none()
    if user_id is None:
        # A card without an account — nothing to revoke (the D6 archive
        # of a bare card stays a person-only action).
        return 0
    from src.auth.service import get_auth_service  # LAZY — cycle discipline

    return await get_auth_service().revoke_user_sessions(session, user_id)


async def _h_cascade_master_users(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Staff → users auto-cascade (§4.1, Change 2), CONDITIONAL since
    #611 (spec §3.4): the identity link lives on the card
    (``staff.user_id``).

    * another card (Client) still linked → the account survives: staff
      sessions revoked, staff role stripped (``User.role`` → NULL);
      the client link, client sessions and client login preserved;
    * last linked card → the whole account is torn down in ONE
      transaction (:func:`_unlink_or_delete_account` for the exact
      order).

    GH #262/#319: the account's ``user_profiles`` / ``user_settings``
    rows die with it — deleted explicitly, in the same executor flush
    (the FKs also carry CASCADE / no-ondelete; the service-level delete
    keeps the executor deterministic regardless of PRAGMA state).
    """
    await _unlink_or_delete_account(session, Staff, entity_id, staff_side=True)


async def _h_cascade_client_users(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> int:
    """Client → users auto-cascade (#499), CONDITIONAL since #611 (spec
    §3.4) — the ``_h_cascade_master_users`` mirror on the card link
    (``clients.user_id``).

    * a Staff card still linked → the account survives with its role,
      settings and BOTH session rows untouched (the client surface
      closes on its own: the resolver demands a live Client-card link —
      the #499 archive-proof asymmetry; no revocation on this side);
    * last linked card → the whole account is torn down in ONE
      transaction.

    NOT wired into ``CASCADE_HANDLERS`` — GH #327: Client cascade deps
    run as ``delete_client`` scenario phases; the scenario calls this
    directly. Returns the deleted-account count so the scenario marks
    ``"users"`` by real rowcount (the #345 event grid pins the
    account-free commit set — the ``archive_staff`` rowcount precedent).
    """
    return await _unlink_or_delete_account(
        session,
        Client,
        entity_id,
        staff_side=False,
    )


async def _h_cascade_master_extension(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Staff → masters auto-cascade (GH #266): hard-delete the 1:0..1
    schedule-extension row. The FK also carries ON DELETE CASCADE, but the
    service-level delete keeps the executor deterministic regardless of
    the SQLite PRAGMA foreign_keys state."""
    await session.execute(delete(Master).where(Master.staff_id == entity_id))


async def _h_cascade_staff_positions(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Staff → staff_positions auto-cascade (GH #266): hard-delete the M2M
    join rows. Position dictionary entries themselves survive."""
    await session.execute(delete(staff_positions).where(staff_positions.c.staff_id == entity_id))


async def _h_cascade_staff_specialties(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Staff → staff_specialties auto-cascade (GH #599): hard-delete the
    M2M join rows. Specialty dictionary entries themselves survive."""
    await session.execute(delete(staff_specialties).where(staff_specialties.c.staff_id == entity_id))


async def _h_cascade_master_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Master → master_tags auto-cascade (join): hard-delete rows where master_id."""
    await session.execute(delete(master_tags).where(master_tags.c.master_id == entity_id))


async def _h_cascade_location_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Location → location_tags auto-cascade (join): hard-delete rows where location_id."""
    await session.execute(delete(location_tags).where(location_tags.c.location_id == entity_id))


async def _h_cascade_location_payment_method_locations(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Location → payment_method_locations auto-cascade (join, GH #913):
    hard-delete rows where location_id — the FK carries NO DB-level
    cascade (Task 3.3 finding), so the service-level delete keeps the
    executor deterministic regardless of the SQLite PRAGMA state. The
    payment methods themselves survive (availability list only shrinks)."""
    await session.execute(
        delete(payment_method_locations).where(
            payment_method_locations.c.location_id == entity_id
        )
    )


async def _h_cascade_service_tariffs(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Service → tariffs auto-cascade: hard-delete rows where service_id."""
    await session.execute(delete(Tariff).where(Tariff.service_id == entity_id))


async def _h_cascade_service_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Service → service_tags auto-cascade (join): hard-delete rows where service_id."""
    await session.execute(delete(service_tags).where(service_tags.c.service_id == entity_id))


async def _h_cascade_service_materials(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Service → service_materials auto-cascade (join, GH #223 §7): hard-delete
    link rows where service_id. Materials themselves are untouched — only the
    links die with the service."""
    await session.execute(delete(ServiceMaterial).where(ServiceMaterial.service_id == entity_id))


async def _h_cascade_material_service_materials(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Material → service_materials auto-cascade (join, GH #223 §7): hard-delete
    link rows where material_id. Services themselves are untouched — deleting a
    material only detaches it from the services that referenced it."""
    await session.execute(delete(ServiceMaterial).where(ServiceMaterial.material_id == entity_id))


# ─── GH #318 D8: Tag → *_tags join cascades (matrix + handler pairs) ───────────
# One join-delete handler per FK_MATRIX[Tag] dep — delete join rows where
# tag_id. Parent rows are NEVER touched (the tag unlink is the only effect).
# Deterministic service-level deletes, NOT ORM-cascade reliance (the Staff
# precedent): the executor must behave identically regardless of the SQLite
# PRAGMA foreign_keys state.


async def _h_cascade_tag_service_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → service_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(service_tags).where(service_tags.c.tag_id == entity_id))


async def _h_cascade_tag_activity_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → activity_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(activity_tags).where(activity_tags.c.tag_id == entity_id))


async def _h_cascade_tag_master_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → master_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(master_tags).where(master_tags.c.tag_id == entity_id))


async def _h_cascade_tag_location_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → location_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(location_tags).where(location_tags.c.tag_id == entity_id))


async def _h_cascade_tag_client_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → client_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(client_tags).where(client_tags.c.tag_id == entity_id))


async def _h_cascade_tag_visitor_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → visitor_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(visitor_tags).where(visitor_tags.c.tag_id == entity_id))


async def _h_cascade_tag_record_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → record_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(record_tags).where(record_tags.c.tag_id == entity_id))


async def _h_cascade_tag_photo_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Tag → photo_tags auto-cascade (join): hard-delete rows where tag_id."""
    await session.execute(delete(photo_tags).where(photo_tags.c.tag_id == entity_id))


# ─── GH #324: the six subjects' join-delete handlers ────────────────────────────
# The OWNER side of the same #318/#266 edges: key = (model, entity) — the
# model is part of the key, so (Photo, "photo_tags") next to (Tag,
# "photo_tags") is the OTHER side of the same edge, NOT a duplicate (the
# precedent-guard rule: these keys are never merged). Join rows die FIRST
# (Core bulk), then the executor Core-bulk-deletes the subject row —
# bypassing the ORM cascade, deterministic under any PRAGMA state.


async def _h_cascade_photo_photo_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Photo → photo_tags cascade (join): hard-delete rows where photo_id.
    The tags themselves survive — the unlink is the only effect."""
    await session.execute(delete(photo_tags).where(photo_tags.c.photo_id == entity_id))


async def _h_cascade_visitor_visits(
    self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Visitor → visits USER-CHOICE cascade — the GH #324 §5 batch block:
    bulk-delete the visitor's visits AND recompute every affected record's
    seats/status (the same ``recompute_record_*`` domain hooks the single
    visit delete path uses). Anonymous visits (``visitor_id IS NULL``) are
    nobody's dependency and never match. The executor's Core-bulk row
    delete of the visitor happens after the handlers, so this runs inside
    the same outer ``resolve_delete`` transaction — one commit.

    ``self`` is the ``VisitorService`` instance — it carries
    ``self._visit_service`` (the #324 §5 delegation), mirroring how
    ``_h_cascade_client_visitors`` reaches the visitor service through the
    ``ClientService`` instance (the domain layer imports no services).
    """
    visit_service = self._visit_service  # type: ignore[attr-defined]
    await visit_service.delete_visits_by_visitor(session, entity_id)


async def _h_cascade_visitor_visitor_tags(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Visitor → visitor_tags auto-cascade (join): hard-delete rows where
    visitor_id — the visitor's own tags die with him."""
    await session.execute(delete(visitor_tags).where(visitor_tags.c.visitor_id == entity_id))


async def _h_cascade_position_staff_positions(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Position → staff_positions cascade (join): hard-delete rows where
    position_id — the position is stripped from its holders; the staff
    cards themselves survive."""
    await session.execute(delete(staff_positions).where(staff_positions.c.position_id == entity_id))


async def _h_cascade_specialty_staff_specialties(
    _self: GenericService[Any, Any, Any],
    session: AsyncSession,
    entity_id: str,
) -> None:
    """Specialty → staff_specialties auto-cascade (join, GH #599):
    hard-delete rows where specialty_id — the specialty is unlinked from
    the staff cards, which survive (the materials pattern)."""
    await session.execute(delete(staff_specialties).where(staff_specialties.c.specialty_id == entity_id))


# ─── Dispatch tables ───────────────────────────────────────────────────────────
# Per-(Model, dep_entity) → handler. Adding a new pair requires BOTH a
# FKDependency entry in :data:`FK_MATRIX` above (with the right ``action``) AND
# a handler entry in the matching table below (nullify/cascade). The base
# ``GenericService.resolve_delete`` executor iterates ``FK_MATRIX[self._model]``
# in spec §6 order (nullify → cascade → hard delete) and dispatches each dep.
# GH #327: ``Client`` has NO cascade-table entries — the client execute
# branch is the ``usecases.clients.delete_client`` scenario, which reads
# ``FK_MATRIX[Client]`` and dispatches ``NULLIFY_HANDLERS`` itself; the
# client CASCADE deps (visitors, client_tags) run as scenario phases.

NULLIFY_HANDLERS: dict[tuple[type[Base], str], _FkHandlerFn] = {
    (Service, "photos"): _h_nullify_service_photos,
    (Client, "records"): _h_nullify_client_records,
    (Client, "photos"): _h_nullify_client_photos,
    (Location, "photos"): _h_nullify_location_photos,
}

CASCADE_HANDLERS: dict[tuple[type[Base], str], _FkHandlerFn] = {
    (Staff, "users"): _h_cascade_master_users,
    (Staff, "masters"): _h_cascade_master_extension,
    (Staff, "master_tags"): _h_cascade_master_tags,
    (Staff, "staff_positions"): _h_cascade_staff_positions,
    (Staff, "staff_specialties"): _h_cascade_staff_specialties,
    (Location, "location_tags"): _h_cascade_location_tags,
    (Location, "payment_method_locations"): (
        _h_cascade_location_payment_method_locations
    ),
    (Service, "tariffs"): _h_cascade_service_tariffs,
    (Service, "service_tags"): _h_cascade_service_tags,
    (Service, "service_materials"): _h_cascade_service_materials,
    (Material, "service_materials"): _h_cascade_material_service_materials,
    # GH #318 D8: the tag's side of the 8 join tables (matrix + handler pairs).
    (Tag, "service_tags"): _h_cascade_tag_service_tags,
    (Tag, "activity_tags"): _h_cascade_tag_activity_tags,
    (Tag, "master_tags"): _h_cascade_tag_master_tags,
    (Tag, "location_tags"): _h_cascade_tag_location_tags,
    (Tag, "client_tags"): _h_cascade_tag_client_tags,
    (Tag, "visitor_tags"): _h_cascade_tag_visitor_tags,
    (Tag, "record_tags"): _h_cascade_tag_record_tags,
    (Tag, "photo_tags"): _h_cascade_tag_photo_tags,
    # GH #324: the owner side of the same edges (key includes the model —
    # the two sides of one edge coexist by design, never merged).
    # (Visitor, "visits") — the Task-2 batch handler (bulk delete + record
    # recompute, spec §5) — now wired.
    (Visitor, "visits"): _h_cascade_visitor_visits,
    (Photo, "photo_tags"): _h_cascade_photo_photo_tags,
    (Visitor, "visitor_tags"): _h_cascade_visitor_visitor_tags,
    (Position, "staff_positions"): _h_cascade_position_staff_positions,
    (Specialty, "staff_specialties"): _h_cascade_specialty_staff_specialties,
}
