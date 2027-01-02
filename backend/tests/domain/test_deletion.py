"""RED tests for src/domain/deletion.py (Task 8 of GH #207).

Single source of truth for:

* ``FK_MATRIX`` — the full §4 dependency matrix per entity model.
* ``FKDependency`` — the dataclass describing one FK relation.
* ``collect_dependencies`` — async DB counter that builds the 409 tree.
* ``has_blocking_deps`` — predicate: any blocked (allowed_actions == []) dep.
* ``validate_resolutions`` — validate the user's ``resolutions`` body.
* Exception hierarchy: ``ResolutionError`` ← ``BlockingDepsError`` /
  ``InvalidResolutionError``.

Domain-only — no HTTP, no service. The DELETE route (Task 9) and
``resolve_delete`` executor (Task 10) consume this module.

Spec:
* docs/specs/2026-08-15-delete-hard-delete-and-dependency-resolution-design.md
  §4 (FK matrix), §5 (409 response shape), §11 (facts), §14, §16
  (auto-deps ignored).
"""

from __future__ import annotations

import uuid as _uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import insert, select

from src.domain.deletion import (
    CASCADE_HANDLERS,
    FK_MATRIX,
    NULLIFY_HANDLERS,
    BlockingDepsError,
    DependencyItem,
    DependencyNode,
    FKDependency,
    InvalidResolutionError,
    ResolutionError,
    collect_dependencies,
    collect_dependency_ids,
    has_blocking_deps,
    stale_expected_entities,
    validate_resolutions,
)
from src.models.activity import Activity
from src.models.client import Client
from src.models.location import Location
from src.models.master import Master  # extension row factory (#266)
from src.models.material import Material
from src.models.payment import Payment
from src.models.photo import Photo
from src.models.position import Position, staff_positions
from src.models.record import Record
from src.models.service import Service
from src.models.specialty import Specialty
from src.models.staff import Staff
from src.models.tag import (
    Tag,
    activity_tags,
    client_tags,
    location_tags,
    master_tags,
    record_tags,
    service_tags,
)
from src.models.tariff import Tariff
from src.models.user import User
from src.models.visit import Visit
from src.models.visitor import Visitor

# #850 → #913: payments constructed here may carry a built-in payment
# method (the deletion-tree labels render its NAME) — the per-test
# truncate wipes the migration seed, so this module seeds the built-ins
# itself. BUILTIN_CASH_ID keeps its name: the same fixed uuid is the
# account, the method and the link value (#913 migration convention).
BUILTIN_CASH_ID = "b86e9bfe-1e0b-580b-a7d4-286a2e47f625"  # «Наличные»


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_payment_methods):
    return create_builtin_payment_methods()

# ─── Helpers ────────────────────────────────────────────────────────────────────


def _deps_map(model: type) -> dict[str, FKDependency]:
    return {dep.entity: dep for dep in FK_MATRIX.get(model, [])}


async def _add_user(db_session, staff_id: str) -> str:
    """An admin account linked to the staff card (#611: the identity link
    lives on the card — ``staff.user_id``; ``users.staff_id`` is gone)."""
    user = User(phone=f"+7999{_uuid.uuid4().hex[:7]}", password_hash="x", role="admin")
    db_session.add(user)
    await db_session.flush()
    card = await db_session.get(Staff, staff_id)
    card.user_id = user.id
    await db_session.flush()
    return user.id


async def _flush_tag(db_session, title: str) -> str:
    """Add a fresh Tag row and return its id (direct ORM insert, no relationships)."""
    tag = Tag(title=title)
    db_session.add(tag)
    await db_session.flush()
    return tag.id


async def _link_tags(
    db_session, table, owner_col: str, owner_id: str, n: int, *,
    prefix: str,
) -> None:
    """Insert n Tag rows + join rows directly (no lazy ``.tags`` access)."""
    for _ in range(n):
        tid = await _flush_tag(db_session, f"{prefix}-{_uuid.uuid4().hex[:8]}")
        await db_session.execute(
            insert(table).values(**{owner_col: owner_id, "tag_id": tid})
        )
    await db_session.flush()


async def _add_master_tag_links(db_session, master: Staff, n: int) -> None:
    # GH #266: master_tags rows hang off the masters extension — create it
    await _ensure_extension(db_session, master.id)
    await _link_tags(db_session, master_tags, "master_id", master.id, n, prefix="mtag")


async def _ensure_extension(db_session, staff_id: str) -> Master:
    ext = await db_session.get(Master, staff_id)
    if ext is None:
        ext = Master(staff_id=staff_id, color="#000000")
        db_session.add(ext)
        await db_session.flush()
    return ext


async def _add_position(db_session, title: str = "СММ", *, is_system: bool = False) -> Position:
    """Insert a Position row (user-defined by default — safe to hard-delete)."""
    position = Position(title=title, is_system=is_system)
    db_session.add(position)
    await db_session.flush()
    return position


async def _add_staff_position_link(db_session, staff_id: str) -> str:
    """Link a staff card to a fresh position via the staff_positions M2M."""
    position = await _add_position(db_session)
    await db_session.execute(
        insert(staff_positions).values(staff_id=staff_id, position_id=position.id)
    )
    await db_session.flush()
    return position.id


async def _add_location_tag_links(db_session, location: Location, n: int) -> None:
    await _link_tags(db_session, location_tags, "location_id", location.id, n, prefix="ltag")


async def _add_service_tag_links(db_session, service: Service, n: int) -> None:
    await _link_tags(db_session, service_tags, "service_id", service.id, n, prefix="stag")


async def _add_client_tag_links(db_session, client: Client, n: int) -> None:
    await _link_tags(db_session, client_tags, "client_id", client.id, n, prefix="ctag")


async def _add_record_tag_links(db_session, record: Record, n: int) -> None:
    await _link_tags(db_session, record_tags, "record_id", record.id, n, prefix="rtag")


async def _add_activity_tag_links(db_session, activity: Activity, n: int) -> None:
    await _link_tags(db_session, activity_tags, "activity_id", activity.id, n, prefix="atag")


async def _add_activity_photo(db_session, activity: Activity) -> Photo:
    """Add an activity-scoped photo (activity_id SET NULL on #286 cascade)."""
    photo = Photo(
        activity_id=activity.id, filename=f"p-{_uuid.uuid4().hex[:6]}", is_public=False,
    )
    db_session.add(photo)
    await db_session.flush()
    return photo


async def _add_payment(db_session, record: Record, amount: int = 500) -> None:
    db_session.add(Payment(record_id=record.id, amount=amount, payment_method_id=None))
    await db_session.flush()


async def _add_activity(
    db_session, *, master: Staff, service: Service, location: Location, i: int = 0,
) -> Activity:
    # GH #266: activities.master_id targets masters.staff_id — ensure the
    # extension row exists before wiring the activity FK.
    await _ensure_extension(db_session, master.id)
    activity = Activity(
        master_id=master.id, service_id=service.id, location_id=location.id,
        start=datetime.now(UTC) + timedelta(days=1, hours=i),
        duration=90, capacity=10, is_private=False,
    )
    db_session.add(activity)
    await db_session.flush()
    return activity


async def _add_tariff(db_session, service: Service) -> None:
    from src.models.tariff import Tariff
    db_session.add(Tariff(service_id=service.id, title=f"T-{_uuid.uuid4().hex[:6]}", price=1000))
    await db_session.flush()


async def _add_photo(db_session, service: Service) -> None:
    from src.models.photo import Photo
    db_session.add(Photo(service_id=service.id, filename=f"p-{_uuid.uuid4().hex[:6]}", is_public=False))
    await db_session.flush()


async def _add_visit(db_session, *, record, visitor: Visitor | None = None, price: int = 100) -> None:
    from src.models.visit import Visit
    visit = Visit(
        record_id=record.id,
        visitor_id=visitor.id if visitor else None,
        price=price, status="waiting",
    )
    db_session.add(visit)


# ─── 1. FK_MATRIX structure (pure, no DB) ───────────────────────────────────────


class TestFKMatrixMaterial:
    def test_has_exactly_one_dep(self) -> None:
        assert {dep.entity for dep in FK_MATRIX[Material]} == {"service_materials"}

    def test_service_materials_cascade_auto(self) -> None:
        """GH #223 §7: the join is the single auto-cascade dep (relation «Услуга»)."""
        dep = _deps_map(Material)["service_materials"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False
        assert dep.relation == "Услуга"


class TestFKMatrixMaster:
    def test_has_exactly_seven_deps(self) -> None:
        """GH #266: staff deps = activities(block) + users/masters/master_tags/
        staff_positions (auto-cascades; masters is the 1:0..1 extension row);
        GH #599 adds staff_specialties (the card's own specialty links);
        GH #817 adds notification_tasks (the recipient card link, ON DELETE
        SET NULL — delivery history survives the hard delete)."""
        assert {dep.entity for dep in FK_MATRIX[Staff]} == {
            "activities", "users", "masters", "master_tags", "staff_positions",
            "staff_specialties",
            "notification_tasks",
        }

    def test_activities_blocks(self) -> None:
        dep = _deps_map(Staff)["activities"]
        assert dep.action == "block"
        assert dep.allowed_actions == []
        assert dep.auto is False
        assert dep.nullable is False

    def test_users_cascade_auto(self) -> None:
        dep = _deps_map(Staff)["users"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is True

    def test_masters_extension_cascade_auto(self) -> None:
        """masters (the 1:0..1 schedule extension) auto-cascades with the card."""
        dep = _deps_map(Staff)["masters"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_master_tags_cascade_auto(self) -> None:
        dep = _deps_map(Staff)["master_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_staff_positions_cascade_auto(self) -> None:
        """GH #266: the positions M2M join rows die with the card (auto)."""
        dep = _deps_map(Staff)["staff_positions"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_notification_tasks_nullify_auto(self) -> None:
        """GH #817: the task history survives the staff hard delete —
        ``notification_tasks.staff_id`` is ON DELETE SET NULL (the #482
        clients-edge mirror)."""
        dep = _deps_map(Staff)["notification_tasks"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True


class TestFKMatrixLocation:
    def test_has_exactly_three_deps(self) -> None:
        # GH #913: the availability join (payment_method_locations) joins
        # the location matrix — auto-cascade, the location_tags pattern.
        assert {dep.entity for dep in FK_MATRIX[Location]} == {
            "activities", "location_tags", "payment_method_locations", "photos",
        }

    def test_activities_blocks(self) -> None:
        dep = _deps_map(Location)["activities"]
        assert dep.action == "block"
        assert dep.allowed_actions == []
        assert dep.auto is False
        assert dep.nullable is False

    def test_location_tags_cascade_auto(self) -> None:
        dep = _deps_map(Location)["location_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]

    def test_photos_nullify_auto(self) -> None:
        dep = _deps_map(Location)["photos"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True


class TestFKMatrixService:
    def test_has_exactly_five_deps(self) -> None:
        assert {dep.entity for dep in FK_MATRIX[Service]} == {
            "activities", "tariffs", "photos", "service_tags", "service_materials",
        }

    def test_activities_blocks(self) -> None:
        dep = _deps_map(Service)["activities"]
        assert dep.action == "block"
        assert dep.allowed_actions == []
        assert dep.auto is False

    def test_tariffs_cascade_auto(self) -> None:
        dep = _deps_map(Service)["tariffs"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_photos_nullify_auto(self) -> None:
        dep = _deps_map(Service)["photos"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True

    def test_service_tags_cascade_auto(self) -> None:
        dep = _deps_map(Service)["service_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]

    def test_service_materials_cascade_auto(self) -> None:
        """GH #223 §7: join dep, shape identical to service_tags (relation «Материал»)."""
        dep = _deps_map(Service)["service_materials"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False
        assert dep.relation == "Материал"


class TestFKMatrixClient:
    def test_has_exactly_six_deps(self) -> None:
        assert {dep.entity for dep in FK_MATRIX[Client]} == {
            "records", "visitors", "client_tags", "photos",
            "notification_tasks",
            # GH #499: users.client_id — the client-account link (the
            # users.staff_id mirror).
            "users",
        }

    def test_records_nullify_user_choice(self) -> None:
        dep = _deps_map(Client)["records"]
        assert dep.action == "nullify"
        assert dep.auto is False
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True

    def test_visitors_cascade_user_choice(self) -> None:
        dep = _deps_map(Client)["visitors"]
        assert dep.action == "cascade"
        assert dep.auto is False
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_client_tags_cascade_auto(self) -> None:
        dep = _deps_map(Client)["client_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]

    def test_photos_nullify_auto(self) -> None:
        dep = _deps_map(Client)["photos"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True

    def test_notification_tasks_nullify_auto(self) -> None:
        """GH #482: the task history survives the client hard delete —
        ``notification_tasks.client_id`` is ON DELETE SET NULL (spec
        §3.6; table renamed with the subsystem, #581)."""
        dep = _deps_map(Client)["notification_tasks"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True

    def test_users_cascade_auto(self) -> None:
        """GH #499 (spec §3): the linked client account dies with the
        card — the users.staff_id mirror (TestFKMatrixMaster). Archival
        never touches the link; this is the hard-delete contract only."""
        dep = _deps_map(Client)["users"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is True


class TestFKMatrixRecord:
    def test_has_exactly_three_deps(self) -> None:
        assert {dep.entity for dep in FK_MATRIX[Record]} == {
            "visits", "payments", "record_tags",
        }

    def test_visits_cascade_user_choice(self) -> None:
        dep = _deps_map(Record)["visits"]
        assert dep.action == "cascade"
        assert dep.auto is False
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_payments_cascade_user_choice(self) -> None:
        dep = _deps_map(Record)["payments"]
        assert dep.action == "cascade"
        assert dep.auto is False
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False

    def test_record_tags_cascade_auto(self) -> None:
        dep = _deps_map(Record)["record_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False


class TestFKMatrixActivity:
    """GH #286 D1: direct FK children of an activity — records (CASCADE,
    ``models/record.py``), photos (SET NULL), activity_tags (link rows).

    PREVIEW-ONLY entries: consumed by ``collect_dependencies`` (dialog
    tree / expected ids) — execution of DELETE /activities/{id} stays
    with the ``usecases.activities.delete_activity`` scenario (GH #325;
    no handlers below).
    """

    def test_has_exactly_three_deps(self) -> None:
        assert {dep.entity for dep in FK_MATRIX[Activity]} == {
            "records", "photos", "activity_tags",
        }

    def test_records_cascade_user_choice(self) -> None:
        dep = _deps_map(Activity)["records"]
        assert dep.action == "cascade"
        assert dep.auto is False
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False
        assert dep.relation == "Запись"

    def test_photos_nullify_auto(self) -> None:
        dep = _deps_map(Activity)["photos"]
        assert dep.action == "nullify"
        assert dep.auto is True
        assert dep.allowed_actions == ["nullify"]
        assert dep.nullable is True
        assert dep.relation == "Фото"

    def test_activity_tags_cascade_auto(self) -> None:
        dep = _deps_map(Activity)["activity_tags"]
        assert dep.action == "cascade"
        assert dep.auto is True
        assert dep.allowed_actions == ["cascade"]
        assert dep.nullable is False
        assert dep.relation == "Тег"


class TestActivityPreviewOnly:
    """#286 D1 invariant lock: the Activity matrix entries are consumed by
    collect ONLY — no (Activity, *) handler may appear in the generic
    executor dispatch tables (NULLIFY/CASCADE_HANDLERS), so the generic
    resolver can never execute an activity delete."""

    def test_no_activity_nullify_handlers(self) -> None:
        assert not any(model is Activity for model, _ in NULLIFY_HANDLERS)

    def test_no_activity_cascade_handlers(self) -> None:
        assert not any(model is Activity for model, _ in CASCADE_HANDLERS)


# ─── 2. Exception hierarchy (pure) ─────────────────────────────────────────────


class TestExceptionHierarchy:
    def test_blocking_deps_error_subclasses_resolution_error(self) -> None:
        assert issubclass(BlockingDepsError, ResolutionError)

    def test_invalid_resolution_error_subclasses_resolution_error(self) -> None:
        assert issubclass(InvalidResolutionError, ResolutionError)

    def test_subclasses_are_distinct(self) -> None:
        assert BlockingDepsError is not InvalidResolutionError


# ─── 3. has_blocking_deps (pure) ────────────────────────────────────────────────


def _node(entity: str, allowed_actions: list[str], **kw) -> DependencyNode:
    return DependencyNode(
        entity=entity, relation=entity, count=1, allowed_actions=allowed_actions, **kw
    )


class TestHasBlockingDeps:
    def test_empty_nodes_no_block(self) -> None:
        assert has_blocking_deps([]) is False

    def test_no_blocked_deps(self) -> None:
        nodes = [
            _node("users", ["cascade"]),
            _node("records", ["nullify"]),
            _node("visitors", ["cascade"], cascade_preview={"visits": 5}),
        ]
        assert has_blocking_deps(nodes) is False

    def test_activities_blocks(self) -> None:
        nodes = [_node("activities", [])]
        assert has_blocking_deps(nodes) is True

    def test_mixed_blocked_present(self) -> None:
        nodes = [
            _node("activities", []),
            _node("users", ["cascade"]),
        ]
        assert has_blocking_deps(nodes) is True


async def _del_spec(db_session) -> Specialty:
    """GH #599: one direction row per test world (idempotent by title)."""
    from sqlalchemy import select

    existing = await db_session.execute(
        select(Specialty).where(Specialty.title == "Живопись")
    )
    row = existing.scalar_one_or_none()
    if row is not None:
        return row
    row = Specialty(title="Живопись")
    db_session.add(row)
    await db_session.flush()
    return row



# ─── 4. collect_dependencies (async, DB-seeded) ─────────────────────────────────


class TestCollectDependenciesMaster:
    async def test_counts_all_five_deps(self, db_session) -> None:
        master = Staff(first_name="A", last_name="B")
        service_spec = await _del_spec(db_session)
        service = Service(title="S", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="L", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()

        for i in range(3):
            await _add_activity(db_session, master=master, service=service, location=location, i=i)
        await _add_user(db_session, master.id)
        await _add_master_tag_links(db_session, master, 2)
        await _add_staff_position_link(db_session, master.id)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Staff, master.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {
            "activities", "users", "masters", "master_tags", "staff_positions",
        }
        assert by_entity["activities"].count == 3
        assert by_entity["users"].count == 1
        assert by_entity["masters"].count == 1
        assert by_entity["master_tags"].count == 2
        assert by_entity["staff_positions"].count == 1
        # The blocked (activities) node carries the spec §5 message; others carry none.
        assert by_entity["activities"].allowed_actions == []
        assert by_entity["activities"].message is not None
        assert by_entity["users"].allowed_actions == ["cascade"]
        assert by_entity["users"].cascade_preview is None
        assert by_entity["master_tags"].cascade_preview is None
        assert by_entity["masters"].cascade_preview is None
        assert by_entity["staff_positions"].cascade_preview is None

    async def test_zero_count_deps_are_skipped(self, db_session) -> None:
        """A staff card with activities + a user but no tags/positions/extension
        → only present deps appear in the tree."""
        master = Staff(first_name="A2", last_name="B2")
        service_spec = await _del_spec(db_session)
        service = Service(title="S2", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="L2", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        await _add_activity(db_session, master=master, service=service, location=location)
        await _add_user(db_session, master.id)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Staff, master.id)
        by_entity = {n.entity: n for n in nodes}
        assert "master_tags" not in by_entity
        assert "staff_positions" not in by_entity
        # The activity's FK requires the masters extension row → it IS a
        # dep (count=1); a bare card with no extension returns no masters
        # node (see test_no_deps_returns_empty).
        assert by_entity["masters"].count == 1
        assert by_entity["activities"].count == 1
        assert by_entity["users"].count == 1

    async def test_no_deps_returns_empty(self, db_session) -> None:
        master = Staff(first_name="Empty", last_name="M")
        db_session.add(master)
        await db_session.commit()

        assert await collect_dependencies(db_session, Staff, master.id) == []


class TestCollectDependenciesLocation:
    async def test_counts_activities_and_location_tags(self, db_session) -> None:
        master = Staff(first_name="L1", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="LS", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="LL", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        for i in range(2):
            await _add_activity(db_session, master=master, service=service, location=location, i=i)
        await _add_location_tag_links(db_session, location, 3)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Location, location.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {"activities", "location_tags"}
        assert by_entity["activities"].count == 2
        assert by_entity["location_tags"].count == 3


class TestCollectDependenciesService:
    async def test_counts_all_four_deps(self, db_session) -> None:
        master = Staff(first_name="sv", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="SvS", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="SvL", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        for i in range(2):
            await _add_activity(db_session, master=master, service=service, location=location, i=i)
        for _ in range(3):
            await _add_tariff(db_session, service)
        for _ in range(2):
            await _add_photo(db_session, service)
        await _add_service_tag_links(db_session, service, 4)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Service, service.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {"activities", "tariffs", "photos", "service_tags"}
        assert by_entity["activities"].count == 2
        assert by_entity["tariffs"].count == 3
        assert by_entity["photos"].count == 2
        assert by_entity["service_tags"].count == 4
        # Photos is nullify → no cascade_preview.
        assert by_entity["photos"].cascade_preview is None


class TestCollectDependenciesClient:
    async def test_cascade_preview_counts_visits_only_no_payments(
        self, db_session,
    ) -> None:
        """Client→visitors cascade_preview = {"visits": N} — visits count, NO payments key."""
        master = Staff(first_name="c1", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="cS", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="cL", capacity=50)
        client = Client(name="cc", phone=f"+7999{_uuid.uuid4().hex[:7]}",
                        email=None, channel="telegram")
        db_session.add_all([master, service, location, client])
        await db_session.flush()
        activity = await _add_activity(
            db_session, master=master, service=service, location=location,
        )
        from src.models.record import Record
        record = Record(activity_id=activity.id, client_id=client.id,
                        status="pending", seats=0)
        db_session.add(record)
        await db_session.flush()

        v1 = Visitor(client_id=client.id, name="V1")
        v2 = Visitor(client_id=client.id, name="V2")
        db_session.add_all([v1, v2])
        await db_session.flush()
        # 5 visits: 3 linked to V1, 2 to V2 → 2 visitors, 5 visits.
        for _ in range(3):
            await _add_visit(db_session, record=record, visitor=v1)
        for _ in range(2):
            await _add_visit(db_session, record=record, visitor=v2)
        await _add_client_tag_links(db_session, client, 2)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Client, client.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {"records", "visitors", "client_tags"}
        assert by_entity["records"].count == 1
        assert by_entity["visitors"].count == 2
        assert by_entity["client_tags"].count == 2

        visitors_node = by_entity["visitors"]
        # cascade_preview contains ONLY {"visits": N} — NO payments key.
        assert visitors_node.cascade_preview is not None
        assert set(visitors_node.cascade_preview.keys()) == {"visits"}
        assert visitors_node.cascade_preview["visits"] == 5

    async def test_no_visitors_no_cascade_preview(self, db_session) -> None:
        master = Staff(first_name="c2", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="c2S", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="c2L", capacity=50)
        client = Client(name="cc2", phone=f"+7999{_uuid.uuid4().hex[:8]}",
                        email=None, channel="telegram")
        db_session.add_all([master, service, location, client])
        await db_session.flush()
        await _add_activity(db_session, master=master, service=service, location=location)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Client, client.id)
        assert nodes == []


class TestCollectDependenciesRecord:
    async def test_counts_visits_payments_and_record_tags(self, db_session) -> None:
        """Record→visits(cascade user), payments(cascade user), record_tags(auto)."""
        master = Staff(first_name="r1", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="rS", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="rL", capacity=50)
        db_session.add_all([master, service, location])
        await db_session.flush()
        activity = await _add_activity(
            db_session, master=master, service=service, location=location,
        )
        record = Record(activity_id=activity.id, client_id=None,
                        status="pending", seats=0)
        db_session.add(record)
        await db_session.flush()
        # 3 visits (anonymous — visitor_id=None), 2 payments, 2 record_tags.
        for _ in range(3):
            await _add_visit(db_session, record=record)
        for _ in range(2):
            await _add_payment(db_session, record)
        await _add_record_tag_links(db_session, record, 2)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Record, record.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {"visits", "payments", "record_tags"}
        assert by_entity["visits"].count == 3
        assert by_entity["payments"].count == 2
        assert by_entity["record_tags"].count == 2
        # No cascade_preview on any Record dep (nothing FK-references visits/payments).
        assert by_entity["visits"].cascade_preview is None
        assert by_entity["payments"].cascade_preview is None
        assert by_entity["record_tags"].cascade_preview is None

    async def test_zero_count_deps_are_skipped(self, db_session) -> None:
        """Record with visits but 0 payments + 0 record_tags → only visits in tree."""
        master = Staff(first_name="r2", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="r2S", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="r2L", capacity=50)
        db_session.add_all([master, service, location])
        await db_session.flush()
        activity = await _add_activity(
            db_session, master=master, service=service, location=location,
        )
        record = Record(activity_id=activity.id, client_id=None,
                        status="pending", seats=0)
        db_session.add(record)
        await db_session.flush()
        await _add_visit(db_session, record=record)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Record, record.id)
        by_entity = {n.entity: n for n in nodes}
        assert "payments" not in by_entity
        assert "record_tags" not in by_entity
        assert by_entity["visits"].count == 1

    async def test_no_deps_returns_empty(self, db_session) -> None:
        """Bare record (no visits/payments/tags) → empty dependency tree."""
        master = Staff(first_name="r3", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="r3S", description="d", image_url="i",
                          specialty_id=service_spec.id,
                          min_age=6, duration=90, record_info="r")
        location = Location(title="r3L", capacity=50)
        db_session.add_all([master, service, location])
        await db_session.flush()
        activity = await _add_activity(
            db_session, master=master, service=service, location=location,
        )
        record = Record(activity_id=activity.id, client_id=None,
                        status="pending", seats=0)
        db_session.add(record)
        await db_session.commit()

        assert await collect_dependencies(db_session, Record, record.id) == []


# ─── 4b. collect_dependencies(Activity) — two-level subtree (#286 D1) ──────────


class TestCollectDependenciesActivity:
    async def test_full_tree_two_levels_with_items(self, db_session) -> None:
        """records node (direct FK child, non-auto, per-row items) +
        aggregated visits/payments of each record (second level — #285
        label-builders reused as is) + photos/activity_tags auto nodes
        without items."""
        master = Staff(first_name="a1", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="МК Гончарное дело", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90, record_info="r")
        location = Location(title="aL", capacity=10)
        client = Client(name="Алиса", phone=f"+7999{_uuid.uuid4().hex[:7]}",
                        email=None, channel="telegram")
        db_session.add_all([master, service, location, client])
        await db_session.flush()

        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.flush()

        rec_client = Record(activity_id=activity.id, client_id=client.id,
                            status="pending", seats=1)
        rec_anon = Record(activity_id=activity.id, client_id=None,
                          status="pending", seats=1)
        db_session.add_all([rec_client, rec_anon])
        await db_session.flush()

        tariff = Tariff(service_id=service.id, title="Adult", price=3500)
        db_session.add(tariff)
        await db_session.flush()
        visit_tariff = Visit(record_id=rec_client.id, visitor_id=None,
                             tariff_id=tariff.id, price=3500, status="waiting")
        visit_no_tariff = Visit(record_id=rec_anon.id, visitor_id=None,
                                price=2500, status="waiting")
        db_session.add_all([visit_tariff, visit_no_tariff])
        payment_cash = Payment(record_id=rec_client.id, amount=1000, payment_method_id=BUILTIN_CASH_ID)
        payment_free = Payment(record_id=rec_anon.id, amount=500, payment_method_id=None)
        db_session.add_all([payment_cash, payment_free])
        await db_session.flush()

        await _add_activity_photo(db_session, activity)
        await _add_activity_tag_links(db_session, activity, 2)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Activity, activity.id)
        by_entity = {n.entity: n for n in nodes}
        assert set(by_entity) == {
            "records", "visits", "payments", "photos", "activity_tags",
        }

        records_node = by_entity["records"]
        assert records_node.count == 2
        assert records_node.auto is False
        assert records_node.allowed_actions == ["cascade"]
        assert records_node.relation == "Запись"
        assert records_node.cascade_preview is None
        assert {i.id: i.label for i in records_node.items} == {
            rec_client.id: "МК Гончарное дело, 2026-09-18, Алиса",
            rec_anon.id: "МК Гончарное дело, 2026-09-18, Аноним",
        }

        visits_node = by_entity["visits"]
        assert visits_node.count == 2
        assert visits_node.auto is False
        assert visits_node.allowed_actions == ["cascade"]
        assert visits_node.relation == "Посещение"
        assert visits_node.cascade_preview is None
        assert {i.id: i.label for i in visits_node.items} == {
            visit_tariff.id: "МК Гончарное дело, 3500",
            visit_no_tariff.id: "Без тарифа, 2500",
        }

        payments_node = by_entity["payments"]
        assert payments_node.count == 2
        assert payments_node.auto is False
        assert payments_node.allowed_actions == ["cascade"]
        assert payments_node.relation == "Платёж"
        assert {i.id: i.label for i in payments_node.items} == {
            payment_cash.id: "1000, Наличные",
            payment_free.id: "500",
        }

        assert by_entity["photos"].count == 1
        assert by_entity["photos"].auto is True
        assert by_entity["photos"].allowed_actions == ["nullify"]
        assert by_entity["photos"].items is None

        assert by_entity["activity_tags"].count == 2
        assert by_entity["activity_tags"].auto is True
        assert by_entity["activity_tags"].allowed_actions == ["cascade"]
        assert by_entity["activity_tags"].items is None

    async def test_bare_activity_empty_tree(self, db_session) -> None:
        """Activity with no records/photos/tags → empty tree (§5 zero-count
        skip) → the clean 204 path downstream."""
        master = Staff(first_name="a2", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="a2S", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90, record_info="r")
        location = Location(title="a2L", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.commit()

        assert await collect_dependencies(db_session, Activity, activity.id) == []

    async def test_photos_only_activity_no_record_nodes(self, db_session) -> None:
        """Activity with photos but no records → only the auto photos node;
        no records/visits/payments nodes (the recursion needs records)."""
        master = Staff(first_name="a3", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="a3S", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90, record_info="r")
        location = Location(title="a3L", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.flush()
        await _add_activity_photo(db_session, activity)
        await db_session.commit()

        nodes = await collect_dependencies(db_session, Activity, activity.id)
        assert len(nodes) == 1
        photos_node = nodes[0]
        assert photos_node.entity == "photos"
        assert photos_node.count == 1
        assert photos_node.auto is True
        assert photos_node.items is None


async def _seed_activity_with_record(
    db_session, *, client: Client | None, service_title: str = "МК Лепка",
) -> tuple[Activity, Record]:
    """One activity (start fixed 2026-09-18 10:00) with a single record."""
    master = Staff(first_name="lbl", last_name="m")
    service_spec = await _del_spec(db_session)
    service = Service(title=service_title, description="d", image_url="i",
                      specialty_id=service_spec.id, min_age=6, duration=90, record_info="r")
    location = Location(title="lblL", capacity=10)
    db_session.add_all([master, service, location])
    if client is not None:
        db_session.add(client)
    await db_session.flush()
    await _ensure_extension(db_session, master.id)
    activity = Activity(
        master_id=master.id, service_id=service.id, location_id=location.id,
        start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
        is_private=False,
    )
    db_session.add(activity)
    await db_session.flush()
    record = Record(activity_id=activity.id,
                    client_id=client.id if client is not None else None,
                    status="pending", seats=1)
    db_session.add(record)
    await db_session.commit()
    return activity, record


class TestActivityRecordLabelBuilder:
    """Record label «{услуга}, {дата}, {клиент|Аноним}» (#286 D1): service
    via activity.service_id, ISO date of Record.start, client name —
    «Аноним» fallback when client_id is NULL or the client name is NULL.
    PII boundary per #285 D9б: the name is not masked for admin callers."""

    async def test_label_with_client_name(self, db_session) -> None:
        client = Client(name="Борис", phone=f"+7999{_uuid.uuid4().hex[:7]}",
                        email=None, channel="phone")
        activity, record = await _seed_activity_with_record(
            db_session, client=client,
        )

        nodes = await collect_dependencies(db_session, Activity, activity.id)
        assert nodes[0].entity == "records"
        assert nodes[0].items == [
            DependencyItem(id=record.id, label="МК Лепка, 2026-09-18, Борис"),
        ]

    async def test_label_fallback_when_client_id_null(self, db_session) -> None:
        activity, record = await _seed_activity_with_record(
            db_session, client=None,
        )

        nodes = await collect_dependencies(db_session, Activity, activity.id)
        assert nodes[0].items == [
            DependencyItem(id=record.id, label="МК Лепка, 2026-09-18, Аноним"),
        ]

    async def test_label_fallback_when_client_name_null(self, db_session) -> None:
        client = Client(name=None, phone=f"+7999{_uuid.uuid4().hex[:7]}",
                        email=None, channel="phone")
        activity, record = await _seed_activity_with_record(
            db_session, client=client,
        )

        nodes = await collect_dependencies(db_session, Activity, activity.id)
        assert nodes[0].items == [
            DependencyItem(id=record.id, label="МК Лепка, 2026-09-18, Аноним"),
        ]


# ─── 5. validate_resolutions (pure — construct nodes directly) ──────────────────


def _client_nodes() -> list[DependencyNode]:
    return [
        DependencyNode(entity="records", relation="Запись", count=5,
                       allowed_actions=["nullify"]),
        DependencyNode(entity="visitors", relation="Посетитель", count=2,
                       allowed_actions=["cascade"], cascade_preview={"visits": 5}),
        DependencyNode(entity="client_tags", relation="Тег", count=2,
                       allowed_actions=["cascade"]),
    ]


def _master_auto_nodes() -> list[DependencyNode]:
    return [
        DependencyNode(entity="users", relation="Пользователь", count=1,
                       allowed_actions=["cascade"]),
        DependencyNode(entity="master_tags", relation="Тег", count=2,
                       allowed_actions=["cascade"]),
    ]


def _master_blocked_nodes() -> list[DependencyNode]:
    return [
        DependencyNode(entity="activities", relation="Активность", count=3,
                       allowed_actions=[]),
        DependencyNode(entity="users", relation="Пользователь", count=1,
                       allowed_actions=["cascade"]),
    ]


def _record_nodes() -> list[DependencyNode]:
    return [
        DependencyNode(entity="visits", relation="Посещение", count=3,
                       allowed_actions=["cascade"]),
        DependencyNode(entity="payments", relation="Платёж", count=2,
                       allowed_actions=["cascade"]),
        DependencyNode(entity="record_tags", relation="Тег", count=2,
                       allowed_actions=["cascade"]),
    ]


class TestCollectDependencyIdsActivity:
    """``collect_dependency_ids(Activity)`` — the recursive two-level
    subtree id-sets (#286 D2): records (direct FK children) + visits and
    payments of EVERY record (second level) + auto deps
    (photos/activity_tags) collected per the per-entity-complete payload
    rule; whether they block is decided by :func:`stale_expected_entities`
    (auto → exempt)."""

    async def _seed_tree(
        self, db_session, *, with_auto: bool = True,
    ) -> tuple[Activity, Record, Record, list[str], Payment, Photo, list[str]]:
        """Activity with a client record + an anonymous record, one visit
        and one payment per record; optionally a photo + 2 tag links."""
        master = Staff(first_name="idc", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="idcS", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90,
                          record_info="r")
        location = Location(title="idcL", capacity=10)
        client = Client(name="Алиса", phone=f"+7999{_uuid.uuid4().hex[:7]}",
                        email=None, channel="telegram")
        db_session.add_all([master, service, location, client])
        await db_session.flush()
        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.flush()
        rec_client = Record(activity_id=activity.id, client_id=client.id,
                            status="pending", seats=1)
        rec_anon = Record(activity_id=activity.id, client_id=None,
                          status="pending", seats=1)
        db_session.add_all([rec_client, rec_anon])
        await db_session.flush()
        visit_client = Visit(record_id=rec_client.id, visitor_id=None,
                             price=3500, status="waiting")
        visit_anon = Visit(record_id=rec_anon.id, visitor_id=None,
                           price=2500, status="waiting")
        db_session.add_all([visit_client, visit_anon])
        payment_cash = Payment(record_id=rec_client.id, amount=1000,
                               payment_method_id=BUILTIN_CASH_ID)
        db_session.add(payment_cash)
        await db_session.flush()
        photo: Photo | None = None
        tag_ids: list[str] = []
        if with_auto:
            photo = await _add_activity_photo(db_session, activity)
            await _add_activity_tag_links(db_session, activity, 2)
            r = await db_session.execute(
                select(activity_tags.c.tag_id)
                .where(activity_tags.c.activity_id == activity.id)
            )
            tag_ids = list(r.scalars().all())
        await db_session.commit()
        return (
            activity, rec_client, rec_anon,
            [visit_client.id, visit_anon.id],
            payment_cash, photo, tag_ids,
        )

    async def test_full_subtree_ids_two_levels(self, db_session) -> None:
        activity, rec_client, rec_anon, visit_ids, payment, photo, tag_ids = (
            await self._seed_tree(db_session)
        )

        now_ids = await collect_dependency_ids(db_session, Activity, activity.id)

        assert set(now_ids) == {
            "records", "visits", "payments", "photos", "activity_tags",
        }
        assert set(now_ids["records"]) == {rec_client.id, rec_anon.id}
        assert set(now_ids["visits"]) == set(visit_ids)
        assert set(now_ids["payments"]) == {payment.id}
        assert set(now_ids["photos"]) == {photo.id}
        assert set(now_ids["activity_tags"]) == set(tag_ids)

    async def test_empty_activity_yields_empty_map(self, db_session) -> None:
        master = Staff(first_name="idcE", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="idcES", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90,
                          record_info="r")
        location = Location(title="idcEL", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.commit()

        assert await collect_dependency_ids(db_session, Activity, activity.id) == {}

    async def test_photos_only_yields_only_photos_key(self, db_session) -> None:
        master = Staff(first_name="idcP", last_name="m")
        service_spec = await _del_spec(db_session)
        service = Service(title="idcPS", description="d", image_url="i",
                          specialty_id=service_spec.id, min_age=6, duration=90,
                          record_info="r")
        location = Location(title="idcPL", capacity=10)
        db_session.add_all([master, service, location])
        await db_session.flush()
        await _ensure_extension(db_session, master.id)
        activity = Activity(
            master_id=master.id, service_id=service.id, location_id=location.id,
            start=datetime(2026, 9, 18, 10, 0), duration=90, capacity=10,
            is_private=False,
        )
        db_session.add(activity)
        await db_session.flush()
        photo = await _add_activity_photo(db_session, activity)
        await db_session.commit()

        now_ids = await collect_dependency_ids(db_session, Activity, activity.id)
        assert set(now_ids) == {"photos"}
        assert now_ids["photos"] == [photo.id]


class TestStaleExpectedEntitiesActivity:
    """``stale_expected_entities(Activity, ...)`` — the per-entity subset
    check over the RECURSIVE subtree (#286 D2): an id of ANY node
    (record / visit / payment) present on the server but missing from
    ``expected`` blocks; a dep that disappeared in the undo window does
    not (subset, #285 D9a); auto deps (photos/activity_tags) are never
    verified."""

    def test_new_record_appeared_is_stale(self) -> None:
        now_ids: dict[str, list[str]] = {
            "records": ["r1", "r2-new"], "visits": ["v1"], "payments": [],
        }
        expected = {"records": ["r1"], "visits": ["v1"], "payments": []}
        assert stale_expected_entities(Activity, now_ids, expected) == ["records"]

    def test_new_visit_in_confirmed_record_is_stale(self) -> None:
        """The nested-level race: a visit added to an ALREADY-confirmed
        record mid-window — visits is not a direct FK dep of Activity but
        is part of the confirmed subtree → must block."""
        now_ids: dict[str, list[str]] = {
            "records": ["r1"], "visits": ["v1", "v2-new"], "payments": [],
        }
        expected = {"records": ["r1"], "visits": ["v1"], "payments": []}
        assert stale_expected_entities(Activity, now_ids, expected) == ["visits"]

    def test_new_payment_is_stale(self) -> None:
        now_ids: dict[str, list[str]] = {
            "records": ["r1"], "visits": ["v1"], "payments": ["p1-new"],
        }
        expected = {"records": ["r1"], "visits": ["v1"], "payments": []}
        assert stale_expected_entities(Activity, now_ids, expected) == ["payments"]

    def test_swapped_visit_id_blocks_at_equal_counter(self) -> None:
        """Same counters, different ids — the rev6 reason ids, not counts,
        are the currency of ``expected``."""
        now_ids: dict[str, list[str]] = {
            "records": ["r1"], "visits": ["v-swapped"], "payments": [],
        }
        expected = {"records": ["r1"], "visits": ["v1"], "payments": []}
        assert stale_expected_entities(Activity, now_ids, expected) == ["visits"]

    def test_disappeared_deps_do_not_block_subset(self) -> None:
        """Expected carries ids that no longer exist — deleting LESS than
        was confirmed is fine (subset semantics, #285 D9a)."""
        now_ids: dict[str, list[str]] = {
            "records": ["r1"], "visits": ["v1"], "payments": [],
        }
        expected = {
            "records": ["r1", "r-gone"],
            "visits": ["v1", "v-gone"],
            "payments": [],
        }
        assert stale_expected_entities(Activity, now_ids, expected) == []

    def test_auto_deps_never_verified(self) -> None:
        """photos/activity_tags drift alone (SET NULL rows, join rows) must
        NOT block — exempt by ``auto=True`` (#285 rev8, #286 D2)."""
        now_ids: dict[str, list[str]] = {
            "records": ["r1"],
            "visits": ["v1"],
            "payments": [],
            "photos": ["ph-drift"],
            "activity_tags": ["t-drift"],
        }
        expected = {"records": ["r1"], "visits": ["v1"], "payments": []}
        assert stale_expected_entities(Activity, now_ids, expected) == []

    def test_missing_expected_key_means_nothing_confirmed(self) -> None:
        """No ``payments`` key in expected, but a payment appeared → the
        current row is stale (a missing key = «nothing was confirmed»)."""
        now_ids: dict[str, list[str]] = {
            "records": ["r1"], "visits": ["v1"], "payments": ["p1"],
        }
        expected = {"records": ["r1"], "visits": ["v1"]}
        assert stale_expected_entities(Activity, now_ids, expected) == ["payments"]


class TestValidateResolutions:
    def test_missing_non_auto_dep_returns_error(self) -> None:
        # body provides records:nullify but misses visitors (non-auto) → error.
        errors = validate_resolutions(Client, _client_nodes(),
                                       {"records": "nullify"})
        assert len(errors) == 1
        assert errors[0].relation == "Посетитель"

    def test_wrong_action_for_non_auto_dep_returns_error(self) -> None:
        # records only allows nullify; sending cascade → error.
        errors = validate_resolutions(Client, _client_nodes(),
                                       {"records": "cascade", "visitors": "cascade"})
        assert len(errors) == 1
        assert errors[0].relation == "Запись"

    def test_correct_resolutions_returns_no_errors(self) -> None:
        errors = validate_resolutions(Client, _client_nodes(),
                                       {"records": "nullify", "visitors": "cascade"})
        assert errors == []

    def test_auto_dep_ignored_even_when_sent_with_wrong_action(self) -> None:
        # Master → users/master_tags are auto: user sending wrong action is IGNORED.
        errors = validate_resolutions(Staff, _master_auto_nodes(),
                                       {"users": "cascade", "master_tags": "nullify"})
        assert errors == []

    def test_auto_dep_ignored_when_body_empty(self) -> None:
        errors = validate_resolutions(Staff, _master_auto_nodes(), {})
        assert errors == []

    def test_blocked_dep_invalid_regardless_of_body(self) -> None:
        # activities is blocked; even an empty body → error (blocked → 422 always).
        errors = validate_resolutions(Staff, _master_blocked_nodes(), {})
        assert len(errors) == 1
        assert errors[0].relation == "Активность"

    def test_blocked_dep_still_invalid_when_body_attempts_action(self) -> None:
        # Sending a (wrong) action for a blocked dep does not satisfy it — stays invalid.
        errors = validate_resolutions(Staff, _master_blocked_nodes(),
                                       {"activities": "cascade"})
        assert len(errors) == 1
        assert errors[0].relation == "Активность"

    def test_blocked_dep_does_not_mask_other_dep_errors(self) -> None:
        # Mixed: activities (block) + users (auto); body empty → only the block error.
        errors = validate_resolutions(Staff, _master_blocked_nodes(), {})
        assert len(errors) == 1
        assert all(e.relation == "Активность" for e in errors)

    # ── Record cases (GH #139 — Addendum 13) ──────────────────────────────

    def test_record_missing_non_auto_dep_returns_error(self) -> None:
        # body provides visits:cascade but misses payments (non-auto) → error.
        errors = validate_resolutions(Record, _record_nodes(),
                                       {"visits": "cascade"})
        assert len(errors) == 1
        assert errors[0].relation == "Платёж"

    def test_record_wrong_action_returns_error(self) -> None:
        # visits only allows cascade; sending nullify → error.
        errors = validate_resolutions(Record, _record_nodes(),
                                       {"visits": "nullify", "payments": "cascade"})
        assert len(errors) == 1
        assert errors[0].relation == "Посещение"

    def test_record_correct_resolutions_returns_no_errors(self) -> None:
        errors = validate_resolutions(Record, _record_nodes(),
                                       {"visits": "cascade", "payments": "cascade"})
        assert errors == []

    def test_record_auto_dep_ignored_even_when_sent_with_wrong_action(self) -> None:
        # record_tags is auto: user sending wrong action is IGNORED.
        errors = validate_resolutions(Record, _record_nodes(),
                                       {"visits": "cascade", "payments": "cascade",
                                        "record_tags": "nullify"})
        assert errors == []

    def test_record_auto_dep_ignored_when_body_empty_for_auto_only(self) -> None:
        # If ONLY auto deps present (record_tags, no visits/payments) → no error.
        auto_only_nodes = [DependencyNode(
            entity="record_tags", relation="Тег", count=2,
            allowed_actions=["cascade"],
        )]
        errors = validate_resolutions(Record, auto_only_nodes, {})
        assert errors == []
