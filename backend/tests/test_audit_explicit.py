"""GH #344 Task 4 — explicit audit marks for non-standard mutations (spec §4.3/§4.5/§8).

Every §8 coverage path that auto-collection (Task 3) cannot reach gets a
representative here: the journal carries exactly ONE row per user action
with the correct action + label, no double rows (seniority), and no-ops
(re-archive of an archived row, restore of an active one, empty-body
PATCH) write nothing.

Covered families:

* archive/restore — ``ArchiveService`` generic + ``StaffService`` own
  implementations (§4.2: explicit ``archive``/``restore`` action, no
  field snapshot, displaces the auto ``update`` row; no-op not written);
* records scenarios (§4.3) — create/update/patch/delete rows; deferred
  delete journals the final DELETE (§4.5); cascade visits/payments never
  journal;
* standalone visits / photos / staff composite / profile / user
  settings / services (nested tariffs/tags/materials writes) — explicit
  marks where the service writes rows around the repository;
* standalone visitor delete — label + before-snapshot of the deleted
  row (§9 scenario 6); the Client→visitors cascade reuses the bare
  ``_delete_cascade`` core and stays silent (§8);
* ``resolve_delete`` (deferred-delete commit for clients/services/staff/
  tags) and the ``delete_activity`` scenario (usecases, #325) — the
  deferred-delete commit path (§4.5);
* payments single CRUD — auto-collection representative (§8 row 1).

Service-level tests call real decorated services with a staged actor and
assert COMMITTED ``audit_logs`` rows (the Task 3 harness pattern).
"""

import json
import uuid as _uuid

import pytest

from src.events import audit

pytestmark = pytest.mark.integration


# ─── Harness (the Task 3 test_audit_autocollect.py pattern) ───────────────────


@pytest.fixture
def audit_rows():
    """Factory: read all audit_logs rows (fresh sync connection per call)."""
    from tests.conftest import query_db

    def read() -> list[dict]:
        return query_db(
            "SELECT user_id, user_role, action, entity, entity_id, "
            "entity_label, changes FROM audit_logs ORDER BY rowid"
        )

    return read


@pytest.fixture
def real_user():
    """A real users row (FK target for audit_logs.user_id)."""
    from tests.conftest import insert_user

    return insert_user("+79990009997", "x", role="admin")


@pytest.fixture
def actor(real_user):
    """Open the actor contextvar around a test."""
    token = audit.set_actor(user_id=real_user["id"], roles=["admin"])
    yield real_user
    audit.reset_actor(token)


def _insert_location(loc_id: str, title: str) -> None:
    """Seed a location row directly (no repository call → no auto row)."""
    from tests.conftest import query_db

    query_db(
        f"INSERT INTO locations (id, title, capacity, sort_order, is_active, "
        f"created_at, updated_at) VALUES ('{loc_id}', '{title}', 20, 0, 1, "
        f"datetime('now'), datetime('now'))"
    )


def _insert_staff_card(staff_id: str, first: str, last: str) -> None:
    """Seed an ACTIVE staff card + masters extension + linked user (D6 links).

    #611: the identity link lives ON the card (``staff.user_id``) —
    ``users.staff_id`` no longer exists.
    """
    from tests.conftest import query_db

    query_db(
        f"INSERT INTO staff (id, first_name, last_name, sort_order, is_active, "
        f"created_at, updated_at) VALUES ('{staff_id}', '{first}', '{last}', 0, "
        f"1, datetime('now'), datetime('now'))"
    )
    query_db(
        f"INSERT INTO masters (staff_id, color, is_active, "
        f"created_at, updated_at) VALUES ('{staff_id}', "
        f"'#5B8C7A', 1, datetime('now'), datetime('now'))"
    )
    query_db(
        f"INSERT INTO users (id, phone, password_hash, role, "
        f"email_is_confirmed, phone_is_confirmed, is_active, created_at, "
        f"updated_at) VALUES ('user-{staff_id}', '+79990006660', 'x', "
        f"'master', 0, 0, 1, datetime('now'), datetime('now'))"
    )
    query_db(
        f"UPDATE staff SET user_id = 'user-{staff_id}' WHERE id = '{staff_id}'"
    )


# ─── §4.2/§4.6: ArchiveService.archive/restore — generic archive family ───────


class TestArchiveServiceAudit:
    async def test_archive_writes_archive_row_not_update(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.location import get_location_service

        _insert_location("loc-arch", "Студия")
        ok = await get_location_service().archive(db_session, "loc-arch")
        assert ok is True
        rows = audit_rows()
        # Seniority (§4.2): the auto ``update`` row for the is_active flip
        # is DISPLACED — exactly ONE row, action ``archive``, no snapshot.
        assert len(rows) == 1
        row = rows[0]
        assert (row["action"], row["entity"], row["entity_id"]) == (
            "archive", "locations", "loc-arch",
        )
        assert row["entity_label"] == "Студия"
        assert json.loads(row["changes"]) is None
        assert row["user_id"] == actor["id"]
        assert row["user_role"] == "admin"

    async def test_restore_writes_restore_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.location import get_location_service

        _insert_location("loc-rest", "Студия")
        await get_location_service().archive(db_session, "loc-rest")
        ok = await get_location_service().restore(db_session, "loc-rest")
        assert ok is True
        rows = audit_rows()
        assert [r["action"] for r in rows] == ["archive", "restore"]
        restore = rows[1]
        assert (restore["entity"], restore["entity_id"]) == (
            "locations", "loc-rest",
        )
        assert restore["entity_label"] == "Студия"
        assert json.loads(restore["changes"]) is None

    async def test_rearchive_of_archived_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.location import get_location_service

        _insert_location("loc-noop", "Студия")
        await get_location_service().archive(db_session, "loc-noop")
        # Repeat archive on the already-archived row — a no-op, §4.6.
        ok = await get_location_service().archive(db_session, "loc-noop")
        assert ok is True
        rows = audit_rows()
        assert len(rows) == 1
        assert rows[0]["action"] == "archive"

    async def test_restore_of_active_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.location import get_location_service

        _insert_location("loc-live", "Студия")
        ok = await get_location_service().restore(db_session, "loc-live")
        assert ok is True
        assert audit_rows() == []

    async def test_archive_missing_row_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.location import get_location_service

        ok = await get_location_service().archive(db_session, "loc-none")
        assert ok is False
        assert audit_rows() == []


# ─── §4.2: StaffService.archive/restore — own implementations ─────────────────


class TestStaffArchiveAudit:
    async def test_archive_marks_staff_row_only(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.usecases.staff import archive_staff
        from tests.conftest import query_db

        _insert_staff_card("staff-arch", "Иван", "Иванов")
        ok = await archive_staff(db_session=db_session, id="staff-arch")
        assert ok is True
        rows = audit_rows()
        # ONE row for the person; the D6 checkbox cascades (masters/users
        # is_active flips) are child writes — never journaled (§4.2).
        assert len(rows) == 1
        row = rows[0]
        assert (row["action"], row["entity"], row["entity_id"]) == (
            "archive", "staff", "staff-arch",
        )
        assert row["entity_label"] == "Иванов Иван"
        assert json.loads(row["changes"]) is None
        # The cascade itself really happened…
        assert query_db(
            "SELECT is_active FROM masters WHERE staff_id = 'staff-arch'"
        )[0]["is_active"] == 0
        assert query_db(
            "SELECT is_active FROM users WHERE id = 'user-staff-arch'"
        )[0]["is_active"] == 0
        # …but produced no journal rows of its own.
        assert {r["entity"] for r in rows} == {"staff"}

    async def test_rearchive_of_archived_staff_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.usecases.staff import archive_staff

        _insert_staff_card("staff-noop", "Пётр", "Петров")
        await archive_staff(db_session=db_session, id="staff-noop")
        ok = await archive_staff(db_session=db_session, id="staff-noop")
        assert ok is True
        rows = audit_rows()
        assert len(rows) == 1
        assert rows[0]["action"] == "archive"

    async def test_restore_marks_staff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.staff import get_staff_service
        from src.usecases.staff import archive_staff

        _insert_staff_card("staff-res", "Сидор", "Сидоров")
        await archive_staff(db_session=db_session, id="staff-res")
        ok = await get_staff_service().restore(db_session, "staff-res")
        assert ok is True
        rows = audit_rows()
        assert [r["action"] for r in rows] == ["archive", "restore"]
        assert rows[1]["entity_label"] == "Сидоров Сидор"
        assert json.loads(rows[1]["changes"]) is None

    async def test_restore_of_active_staff_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.staff import get_staff_service

        _insert_staff_card("staff-live", "Анна", "Аннина")
        ok = await get_staff_service().restore(db_session, "staff-live")
        assert ok is True
        assert audit_rows() == []


# ─── §4.3: records scenarios — the booking chain rows ─────────────────────────


def _seed_builtin_card_cashbox() -> None:
    """Seed the built-in «Карта» payment method (#913, the #850 fixed
    uuid; the truncate wipes migration data, payment writes here
    reference it: the ``method`` adapter reads its ``legacy_code``) —
    the account + method + zero-commission period trio, the seed's
    one-period shape."""
    from tests.conftest import query_db_params

    query_db_params(
        "INSERT OR IGNORE INTO accounts (id, name, is_active,"
        " created_at, updated_at)"
        " VALUES (:id, 'Карта', 1, datetime('now'), datetime('now'))",
        {"id": "fee1289b-d6b8-5e88-8761-68a098e0d315"},
    )
    query_db_params(
        "INSERT OR IGNORE INTO payment_methods (id, account_id, name,"
        " legacy_code, show_to_client, client_description, is_active,"
        " created_at, updated_at)"
        " VALUES (:id, :id, 'Карта', 'card', 1, NULL, 1,"
        " datetime('now'), datetime('now'))",
        {"id": "fee1289b-d6b8-5e88-8761-68a098e0d315"},
    )
    query_db_params(
        "INSERT OR IGNORE INTO payment_method_commissions (id,"
        " payment_method_id, effective_from, commission_kind,"
        " commission_basis_points, commission_fixed_kopecks,"
        " created_at, updated_at)"
        " VALUES ('commission-period-card-audit', :id, '2000-01-01',"
        " 'percent', 0, NULL, datetime('now'), datetime('now'))",
        {"id": "fee1289b-d6b8-5e88-8761-68a098e0d315"},
    )


def _seed_custom_method(method_id: str) -> None:
    """Seed ONE custom payment method under a fixed uuid (#913): the
    account + method pair (a method always belongs to an account) with a
    zero fixed-commission period — the custom-directory shape."""
    from tests.conftest import query_db_params

    query_db_params(
        "INSERT OR IGNORE INTO accounts (id, name, is_active,"
        " created_at, updated_at)"
        " VALUES (:id, 'Свой счёт', 1, datetime('now'), datetime('now'))",
        {"id": method_id},
    )
    query_db_params(
        "INSERT OR IGNORE INTO payment_methods (id, account_id, name,"
        " legacy_code, show_to_client, client_description, is_active,"
        " created_at, updated_at)"
        " VALUES (:id, :id, 'Свой метод', NULL, 1, NULL, 1,"
        " datetime('now'), datetime('now'))",
        {"id": method_id},
    )
    query_db_params(
        "INSERT OR IGNORE INTO payment_method_commissions (id,"
        " payment_method_id, effective_from, commission_kind,"
        " commission_basis_points, commission_fixed_kopecks,"
        " created_at, updated_at)"
        " VALUES (:period_id, :id, '2000-01-01', 'fixed', 0, 0,"
        " datetime('now'), datetime('now'))",
        {"id": method_id, "period_id": f"commission-period-{method_id}"},
    )


def _seed_record_chain() -> None:
    """Seed the records FK chain directly (staff/master/service/location/
    activity/client) — the Task 3 scenario-test pattern."""
    from tests.conftest import query_db

    for sql in (
        "INSERT INTO staff (id, first_name, last_name, sort_order, is_active, "
        "created_at, updated_at) VALUES ('m-aud', 'А', 'Б', 0, 1, "
        "datetime('now'), datetime('now'))",
        "INSERT INTO masters (staff_id, color, is_active, "
        "created_at, updated_at) VALUES ('m-aud', '#5B8C7A', 1, "
        "datetime('now'), datetime('now'))",
        "INSERT INTO specialties (id, title, created_at, updated_at) "
        "VALUES ('spec-aud', 'Живопись', datetime('now'), datetime('now'))",
        "INSERT INTO services (id, title, description, image_url, specialty_id, "
        "min_age, duration, record_info, is_active, created_at, updated_at) "
        "VALUES ('svc-aud', 'Аудит услуга', 'о', 'https://e.com/x.jpg', "
        "'spec-aud', 6, 90, 'и', 1, datetime('now'), datetime('now'))",
        "INSERT INTO locations (id, title, capacity, sort_order, is_active, "
        "created_at, updated_at) VALUES ('loc-aud', 'Аудит студия', 20, 0, 1, "
        "datetime('now'), datetime('now'))",
        "INSERT INTO activities (id, master_id, service_id, location_id, "
        "start, duration, capacity, is_private, created_at, updated_at) "
        "VALUES ('act-aud', 'm-aud', 'svc-aud', 'loc-aud', "
        "datetime('now', '+1 day'), 90, 10, 0, datetime('now'), "
        "datetime('now'))",
        "INSERT INTO clients (id, name, phone, channel, is_active, "
        "created_at, updated_at) VALUES ('cl-aud', 'Гость Аудит', "
        "'+79990001234', 'telegram', 1, datetime('now'), datetime('now'))",
    ):
        query_db(sql)


class TestRecordScenariosAudit:
    async def test_create_record_journals_record_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.record import RecordCreate, VisitItem
        from src.usecases.records import create_record

        _seed_record_chain()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud",
                client_id="cl-aud",
                visits=[VisitItem(name="Гость", price=3500)],
            ),
        )
        rows = audit_rows()
        # ONE row: the record. The find-or-created visitor/client and the
        # bulk-inserted visits are scenario children — never journaled.
        assert [r["entity"] for r in rows] == ["records"]
        row = rows[0]
        assert (row["action"], row["entity_id"]) == ("create", record.id)
        assert row["user_id"] == actor["id"]

    async def test_update_record_journals_update_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.record import RecordCreate, RecordUpdate, VisitItem
        from src.usecases.records import create_record, update_record

        _seed_record_chain()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud",
                client_id="cl-aud",
                visits=[VisitItem(name="Гость", price=3500)],
            ),
        )
        before = len(audit_rows())
        updated = await update_record(
            db_session=db_session,
            id=record.id,
            data=RecordUpdate(
                activity_id="act-aud",
                client_id="cl-aud",
                comment="Новое",
                visits=[VisitItem(name="Гость", price=3000)],
            ),
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [r["entity"] for r in rows] == ["records"]
        assert rows[0]["action"] == "update"
        assert rows[0]["entity_id"] == record.id

    async def test_patch_record_journals_update_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.record import RecordCreate, RecordPatch
        from src.usecases.records import create_record, patch_record

        _seed_record_chain()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud",
                client_id="cl-aud",
                visits=[],
            ),
        )
        before = len(audit_rows())
        patched = await patch_record(
            db_session=db_session,
            id=record.id,
            data=RecordPatch(comment="Только комментарий"),
        )
        assert patched is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "records", record.id)
        ]

    async def test_patch_record_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        """Empty-body PATCH: no field changed → no journal row (§5.1)."""
        from src.schemas.record import RecordCreate, RecordPatch
        from src.usecases.records import create_record, patch_record

        _seed_record_chain()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud",
                client_id="cl-aud",
                visits=[],
                comment="Комментарий",
            ),
        )
        before = len(audit_rows())
        patched = await patch_record(
            db_session=db_session,
            id=record.id,
            data=RecordPatch(),  # nothing sent
        )
        assert patched is not None
        assert audit_rows()[before:] == []

    async def test_delete_record_journals_final_delete_row(
        self, db_session, actor, audit_rows
    ) -> None:
        """§4.5: the deferred-delete COMMIT writes the delete row; the
        cascade visits/payments never journal."""
        from sqlalchemy import text

        from src.schemas.record import RecordCreate, VisitItem
        from src.usecases.records import create_record, delete_record

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud",
                client_id="cl-aud",
                visits=[VisitItem(name="Гость", price=3500)],
            ),
        )
        await db_session.execute(
            text(
                "INSERT INTO payments (id, record_id, amount, "
                "payment_method_id, created_at, updated_at) "
                "VALUES ('pay-aud', :rid, 500, "
                "'fee1289b-d6b8-5e88-8761-68a098e0d315', "
                "datetime('now'), datetime('now'))"
            ),
            {"rid": record.id},
        )
        await db_session.commit()
        before = len(audit_rows())
        ok = await delete_record(
            db_session=db_session,
            id=record.id,
            resolutions={"visits": "cascade", "payments": "cascade"},
            expected={
                "visits": [
                    v["id"]
                    for v in (
                        await db_session.execute(
                            text("SELECT id FROM visits WHERE record_id = :rid"),
                            {"rid": record.id},
                        )
                    ).mappings()
                ],
                "payments": ["pay-aud"],
            },
        )
        assert ok is True
        rows = audit_rows()[before:]
        # Final DELETE row only (§4.5) — cascade visits/payments silent.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "records", record.id)
        ]


# ─── §4.3: standalone VisitService — visits rows ──────────────────────────────


class TestVisitServiceAudit:
    async def _seeded_record(self, db_session) -> str:
        from src.schemas.record import RecordCreate
        from src.usecases.records import create_record

        _seed_record_chain()
        record = await create_record(
            db_session=db_session,
            data=RecordCreate(
                activity_id="act-aud", client_id="cl-aud", visits=[]
            ),
        )
        return record.id

    async def test_create_visit_journals_visit_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.visit import VisitCreate
        from src.services.visit import get_visit_service

        record_id = await self._seeded_record(db_session)
        before = len(audit_rows())
        visit = await get_visit_service().create(
            db_session,
            VisitCreate(record_id=record_id, price=3500),
        )
        assert visit is not None
        rows = audit_rows()[before:]
        # ONE visit row; the recompute hook's parent-record rewrite is a
        # cascade write — not journaled (§4.2).
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "visits", visit.id)
        ]

    async def test_update_visit_journals_diff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.visit import VisitCreate, VisitUpdate
        from src.services.visit import get_visit_service

        record_id = await self._seeded_record(db_session)
        visit = await get_visit_service().create(
            db_session, VisitCreate(record_id=record_id, price=3500),
        )
        before = len(audit_rows())
        updated = await get_visit_service().update(
            db_session,
            visit.id,
            VisitUpdate(record_id=record_id, price=7000),
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "visits", visit.id)
        ]
        assert json.loads(rows[0]["changes"]) == {"price": [3500, 7000]}

    async def test_patch_visit_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.visit import VisitCreate, VisitPatch
        from src.services.visit import get_visit_service

        record_id = await self._seeded_record(db_session)
        visit = await get_visit_service().create(
            db_session, VisitCreate(record_id=record_id, price=3500),
        )
        before = len(audit_rows())
        patched = await get_visit_service().patch(
            db_session, visit.id, VisitPatch(),
        )
        assert patched is not None
        assert audit_rows()[before:] == []

    async def test_update_status_journals_diff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.visit import VisitCreate
        from src.services.visit import get_visit_service

        record_id = await self._seeded_record(db_session)
        visit = await get_visit_service().create(
            db_session, VisitCreate(record_id=record_id, price=3500),
        )
        before = len(audit_rows())
        updated = await get_visit_service().update_status(
            db_session, visit.id, "visited",
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "visits", visit.id)
        ]
        assert json.loads(rows[0]["changes"]) == {
            "status": ["waiting", "visited"]
        }

    async def test_delete_visit_journals_snapshot_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.visit import VisitCreate
        from src.services.visit import get_visit_service

        record_id = await self._seeded_record(db_session)
        visit = await get_visit_service().create(
            db_session, VisitCreate(record_id=record_id, price=3500),
        )
        await get_visit_service().create(
            db_session, VisitCreate(record_id=record_id, price=3500),
        )
        before = len(audit_rows())
        ok = await get_visit_service().delete(db_session, visit.id)
        assert ok is True
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "visits", visit.id)
        ]
        assert json.loads(rows[0]["changes"]) == {
            "record_id": [record_id, None],
            "status": ["waiting", None],
            "price": [3500, None],
        }


# ─── §4.3: PhotoService — direct-write photo rows ─────────────────────────────


class TestPhotoServiceAudit:
    def _seed_photo(self, photo_id: str, filename: str) -> None:
        from tests.conftest import query_db

        query_db(
            f"INSERT INTO photos (id, filename, is_public, created_at, "
            f"updated_at) VALUES ('{photo_id}', '{filename}', 0, "
            f"datetime('now'), datetime('now'))"
        )

    async def test_create_photo_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.photo import PhotoCreate
        from src.services.photo import get_photo_service

        photo = await get_photo_service().create(
            db_session, PhotoCreate(filename="a.jpg"),
        )
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "photos", photo.id)
        ]
        assert rows[0]["entity_label"] == "a.jpg"

    async def test_update_photo_journals_diff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.photo import PhotoUpdate
        from src.services.photo import get_photo_service

        self._seed_photo("ph-u", "old.jpg")
        before = len(audit_rows())
        updated = await get_photo_service().update(
            db_session, "ph-u", PhotoUpdate(filename="new.jpg", is_public=True),
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "photos", "ph-u")
        ]
        assert json.loads(rows[0]["changes"]) == {
            "filename": ["old.jpg", "new.jpg"],
            "is_public": [False, True],
        }

    async def test_patch_photo_journals_diff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.photo import PhotoPatch
        from src.services.photo import get_photo_service

        self._seed_photo("ph-p", "old.jpg")
        before = len(audit_rows())
        patched = await get_photo_service().patch(
            db_session, "ph-p", PhotoPatch(is_public=True),
        )
        assert patched is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "photos", "ph-p")
        ]
        assert json.loads(rows[0]["changes"]) == {"is_public": [False, True]}

    async def test_patch_photo_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.photo import PhotoPatch
        from src.services.photo import get_photo_service

        self._seed_photo("ph-n", "same.jpg")
        before = len(audit_rows())
        patched = await get_photo_service().patch(
            db_session, "ph-n", PhotoPatch(),
        )
        assert patched is not None
        assert audit_rows()[before:] == []


# ─── §4.3: StaffService composite writes — card rows ──────────────────────────


class TestStaffCompositeAudit:
    async def test_create_staff_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.staff import StaffCreate
        from src.usecases.staff import create_staff

        card = await create_staff(
            db_session=db_session,
            data=StaffCreate(first_name="Иван", last_name="Иванов"),
        )
        rows = audit_rows()
        # ONE row for the card; masters/users/staff_positions children
        # (absent here by payload) never journal even when present.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "staff", card.id)
        ]
        assert rows[0]["entity_label"] == "Иванов Иван"
        # §5.1 alignment with ``snapshot_pairs_after``: a ``None``-valued
        # card field (no avatar on a fresh card) carries no information —
        # the create snapshot never carries an ``avatar_url`` key.
        assert json.loads(rows[0]["changes"]) == {
            "first_name": [None, "Иван"],
            "last_name": [None, "Иванов"],
        }

    async def test_create_staff_with_sections_one_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.staff import (
            CreateUserSection,
            MasterSection,
            StaffCreate,
        )
        from src.usecases.staff import create_staff

        # GH #599: the section needs a real dictionary id (D5 hard-replace).
        from tests.conftest import query_db

        spec_uuid = str(_uuid.uuid4())
        query_db(
            "INSERT INTO specialties (id, title, created_at, updated_at) "
            f"VALUES ('{spec_uuid}', 'Живопись', datetime('now'), "
            "datetime('now'))"
        )
        card = await create_staff(
            db_session=db_session,
            data=StaffCreate(
                first_name="Пётр",
                last_name="Петров",
                master=MasterSection(
                    specialty_ids=[spec_uuid], color="#000000"
                ),
                create_user=CreateUserSection(
                    phone="+79990005551"
                ),
            ),
        )
        rows = audit_rows()
        # Cross-table children (masters row, users row, join rows) are
        # cascade writes — exactly ONE staff row in the journal.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "staff", card.id)
        ]

    async def test_update_staff_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.staff import StaffCreate, StaffUpdate
        from src.usecases.staff import create_staff, update_staff

        card = await create_staff(
            db_session=db_session,
            data=StaffCreate(first_name="Иван", last_name="Иванов"),
        )
        before = len(audit_rows())
        updated = await update_staff(
            db_session=db_session,
            id=card.id,
            data=StaffUpdate(first_name="Ян", last_name="Иванов"),
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "staff", card.id)
        ]
        assert json.loads(rows[0]["changes"]) == {
            "first_name": ["Иван", "Ян"]
        }

    async def test_patch_staff_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.staff import StaffCreate, StaffPatch
        from src.usecases.staff import create_staff, patch_staff

        card = await create_staff(
            db_session=db_session,
            data=StaffCreate(first_name="Иван", last_name="Иванов"),
        )
        before = len(audit_rows())
        patched = await patch_staff(
            db_session=db_session, id=card.id,
            data=StaffPatch(first_name="Иоанн"),
        )
        assert patched is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "staff", card.id)
        ]

    async def test_patch_staff_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.staff import StaffCreate, StaffPatch
        from src.usecases.staff import create_staff, patch_staff

        card = await create_staff(
            db_session=db_session,
            data=StaffCreate(first_name="Иван", last_name="Иванов"),
        )
        before = len(audit_rows())
        patched = await patch_staff(
            db_session=db_session, id=card.id, data=StaffPatch(),
        )
        assert patched is not None
        assert audit_rows()[before:] == []


# ─── §4.3: ProfileService — the «Мои данные» card half ────────────────────────


class TestProfileAudit:
    async def test_profile_update_journals_staff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        """PUT /my rewrites the session user's staff card — ONE explicit
        ``update`` row on entity ``staff`` (the journal key for profile
        writes, per ENTITY_SIGNATURES note: profile rows are marked as
        "staff")."""
        from src.schemas.my import MyProfileUpdate
        from src.services.profile import get_profile_service
        from tests.conftest import query_db

        # The actor's user needs a staff card for the card half.
        query_db(
            "INSERT INTO staff (id, first_name, last_name, sort_order, "
            "is_active, created_at, updated_at) VALUES ('staff-me', 'Старое', "
            "'Имя', 0, 1, datetime('now'), datetime('now'))"
        )
        query_db(
            f"UPDATE staff SET user_id = '{actor['id']}' WHERE id = "
            f"'staff-me'"
        )
        before = len(audit_rows())
        resp = await get_profile_service().update(
            db_session,
            actor["id"],
            MyProfileUpdate(first_name="Новое"),
        )
        assert resp.first_name == "Новое"
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "staff", "staff-me")
        ]
        assert json.loads(rows[0]["changes"]) == {
            "first_name": ["Старое", "Новое"]
        }

    async def test_profile_update_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.my import MyProfileUpdate
        from src.services.profile import get_profile_service
        from tests.conftest import query_db

        query_db(
            "INSERT INTO staff (id, first_name, last_name, sort_order, "
            "is_active, created_at, updated_at) VALUES ('staff-me2', 'То же', "
            "'Имя', 0, 1, datetime('now'), datetime('now'))"
        )
        query_db(
            f"UPDATE staff SET user_id = '{actor['id']}' WHERE id = "
            f"'staff-me2'"
        )
        before = len(audit_rows())
        resp = await get_profile_service().update(
            db_session,
            actor["id"],
            MyProfileUpdate(first_name="То же"),
        )
        assert resp.first_name == "То же"
        assert audit_rows()[before:] == []

    async def test_set_avatar_journals_staff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.profile import get_profile_service
        from tests.conftest import query_db

        query_db(
            "INSERT INTO staff (id, first_name, last_name, sort_order, "
            "is_active, created_at, updated_at) VALUES ('staff-av', 'Анна', "
            "'Анькина', 0, 1, datetime('now'), datetime('now'))"
        )
        query_db(
            f"UPDATE staff SET user_id = '{actor['id']}' WHERE id = "
            f"'staff-av'"
        )
        before = len(audit_rows())
        old = await get_profile_service().set_avatar(
            db_session, actor["id"], "/api/v1/files/avatar/new.png",
        )
        assert old is None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "staff", "staff-av")
        ]
        assert json.loads(rows[0]["changes"]) == {
            "avatar_url": [None, "/api/v1/files/avatar/new.png"]
        }


# ─── §4.3: UserSettingsService — settings rows ────────────────────────────────


class TestUserSettingsAudit:
    async def test_create_settings_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.user_settings import UserSettingsCreate
        from src.services.user_settings import get_user_settings_service
        from tests.conftest import delete_settings_row

        # GH #319: every user gets a settings defaults row at creation —
        # drop it so the explicit POST create path (the audit subject)
        # starts from «user without a row».
        delete_settings_row(actor["id"])
        created = await get_user_settings_service().create(
            db_session,
            UserSettingsCreate(user_id=actor["id"]),
        )
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "user_settings", created.id)
        ]
        assert rows[0]["entity_label"] == "Настройки"

    def test_create_mark_skips_absent_fields(self, actor) -> None:
        """§5.1 (``snapshot_pairs_after`` alignment): a ``None``-valued
        settings field carries no information — the create mark never
        carries its key (pre-flush ORM row: column defaults apply at
        INSERT, so an unset ``theme`` reads as ``None`` here)."""
        from src.models.user_settings import UserSettings
        from src.services.user_settings import _mark_settings_audit

        orm = UserSettings(user_id="u-1", language="ru")  # theme stays None
        token = audit.open_audit()
        try:
            _mark_settings_audit(orm, "create")
            rows = audit.pending_rows()
        finally:
            audit.reset_audit(token)
        assert rows is not None and len(rows) == 1
        assert rows[0]["changes"] == {"language": [None, "ru"]}

    async def test_update_settings_journals_diff_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.user_settings import (
            UserSettingsCreate,
            UserSettingsUpdate,
        )
        from src.services.user_settings import get_user_settings_service
        from tests.conftest import delete_settings_row

        delete_settings_row(actor["id"])  # GH #319 defaults row
        created = await get_user_settings_service().create(
            db_session,
            UserSettingsCreate(user_id=actor["id"]),
        )
        before = len(audit_rows())
        updated = await get_user_settings_service().update_by_user_id(
            db_session,
            actor["id"],
            UserSettingsUpdate(theme="dark"),
        )
        assert updated is not None
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "user_settings", created.id)
        ]
        assert json.loads(rows[0]["changes"]) == {"theme": ["light", "dark"]}

    async def test_update_settings_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.schemas.user_settings import (
            UserSettingsCreate,
            UserSettingsUpdate,
        )
        from src.services.user_settings import get_user_settings_service
        from tests.conftest import delete_settings_row

        delete_settings_row(actor["id"])  # GH #319 defaults row
        await get_user_settings_service().create(
            db_session,
            UserSettingsCreate(user_id=actor["id"]),
        )
        before = len(audit_rows())
        updated = await get_user_settings_service().update_by_user_id(
            db_session,
            actor["id"],
            UserSettingsUpdate(),  # nothing sent
        )
        assert updated is not None
        assert audit_rows()[before:] == []


# ─── §4.3: ServiceService — nested writes around the repository ───────────────


_SPEC_NS = _uuid.uuid5(_uuid.NAMESPACE_OID, "memo-test-specialties")


def _insert_specialty(title: str) -> str:
    """Upsert a direction row, return its id (GH #599).

    Deterministic uuid5 over the title: the same title within one test
    resolves to the same row. The id MUST be a real UUID — the API
    schemas type ``specialty_id: UUID``, so raw-SQL rows can't carry
    slug-style ids."""
    from tests.conftest import query_db

    spec_id = str(_uuid.uuid5(_SPEC_NS, title))
    query_db(
        "INSERT OR IGNORE INTO specialties (id, title, created_at, updated_at) "
        f"VALUES ('{spec_id}', '{title}', datetime('now'), datetime('now'))"
    )
    return spec_id


def _insert_service(svc_id: str, title: str, specialty: str = "живопись") -> None:
    """Seed a service row directly (no service call → no journal row).
    The direction is a dictionary reference (GH #599) — the helper links
    the matching dictionary row."""
    from tests.conftest import query_db

    spec_id = _insert_specialty(specialty)
    query_db(
        f"INSERT INTO services (id, title, description, image_url, specialty_id, "
        f"min_age, duration, record_info, is_active, created_at, updated_at) "
        f"VALUES ('{svc_id}', '{title}', 'о', 'https://e.com/x.jpg', "
        f"'{spec_id}', 6, 90, 'и', 1, datetime('now'), datetime('now'))"
    )


class TestServiceServiceAudit:
    async def test_create_service_journals_row(self, db_session, actor, audit_rows) -> None:
        from src.schemas.service import ServiceCreate
        from src.services.service import get_service_service

        spec_id = _insert_specialty("Живопись")
        svc = await get_service_service().create(
            db_session,
            ServiceCreate(
                title="Валютная мастерская",
                description="о",
                image_url="https://e.com/x.jpg",
                specialty_id=spec_id,
                min_age=6,
                duration=90,
                record_info="и",
            ),
        )
        rows = audit_rows()
        # ONE row: the service. The nested tariffs/tags/materials link
        # writes are non-canonical cascade children — never journaled.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "services", svc.id)
        ]
        # GH #599: the journaled scalar is the specialty_id REFERENCE
        # (the display title lives in the dictionary); the label keeps
        # the human title only.
        assert rows[0]["entity_label"] == "Валютная мастерская"
        assert json.loads(rows[0]["changes"]) == {
            "title": [None, "Валютная мастерская"],
            "specialty_id": [None, spec_id],
            "duration": [None, 90],
            "is_active": [None, True],
        }

    async def test_update_service_journals_diff_row(self, db_session, actor, audit_rows) -> None:
        from src.schemas.service import ServiceUpdate
        from src.services.service import get_service_service

        _insert_service("svc-u", "Старое название")
        updated = await get_service_service().update(
            db_session,
            "svc-u",
            ServiceUpdate(
                title="Новое название",
                description="о",
                image_url="https://e.com/x.jpg",
                specialty_id=_insert_specialty("живопись"),
                min_age=6,
                duration=120,
                record_info="и",
            ),
        )
        assert updated is not None
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "services", "svc-u")
        ]
        assert json.loads(rows[0]["changes"]) == {
            "title": ["Старое название", "Новое название"],
            "duration": [90, 120],
        }

    async def test_patch_service_journals_diff_row(self, db_session, actor, audit_rows) -> None:
        from src.schemas.service import ServicePatch
        from src.services.service import get_service_service

        _insert_service("svc-p", "Неизменное название")
        before = _insert_specialty("живопись")
        target = _insert_specialty("графика")
        patched = await get_service_service().patch(
            db_session,
            "svc-p",
            ServicePatch(specialty_id=target),
        )
        assert patched is not None
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "services", "svc-p")
        ]
        # GH #599: the journaled pair carries the direction ids.
        assert json.loads(rows[0]["changes"]) == {
            "specialty_id": [before, target]
        }

    async def test_patch_service_noop_writes_nothing(self, db_session, actor, audit_rows) -> None:
        from src.schemas.service import ServicePatch
        from src.services.service import get_service_service

        _insert_service("svc-n", "Неизменное название")
        patched = await get_service_service().patch(
            db_session, "svc-n", ServicePatch(),
        )
        assert patched is not None
        assert audit_rows() == []

    async def test_update_service_same_values_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        """§5.1: a same-value PUT is a no-op — no journal row (mirrors
        ``BaseRepository._raw_diff`` skip: empty diff → nothing staged)."""
        from src.schemas.service import ServiceUpdate
        from src.services.service import get_service_service

        _insert_service("svc-put-noop", "Неизменное название")
        updated = await get_service_service().update(
            db_session,
            "svc-put-noop",
            ServiceUpdate(
                title="Неизменное название",
                description="о",
                image_url="https://e.com/x.jpg",
                specialty_id=_insert_specialty("живопись"),
                min_age=6,
                duration=90,
                record_info="и",
            ),
        )
        assert updated is not None
        assert audit_rows() == []

    async def test_patch_service_same_values_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        """§5.1: a PATCH re-sending the SAME scalar value is a no-op —
        payload presence alone must not journal a row."""
        from src.schemas.service import ServicePatch
        from src.services.service import get_service_service

        _insert_service("svc-patch-noop", "Неизменное название")
        patched = await get_service_service().patch(
            db_session,
            "svc-patch-noop",
            ServicePatch(title="Неизменное название"),
        )
        assert patched is not None
        assert audit_rows() == []

    async def test_patch_service_tag_only_noop_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        """§5.1/§4.2: a tag-only patch re-sending the SAME tag set
        changes no journaled scalar — no journal row (the tag links are
        non-canonical cascade children, never journaled)."""
        from src.schemas.service import ServicePatch
        from src.services.service import get_service_service
        from tests.conftest import query_db

        _insert_service("svc-tag-noop", "Неизменное название")
        _insert_tag("tag-svc-noop", "пастель")
        query_db(
            "INSERT INTO service_tags (service_id, tag_id) "
            "VALUES ('svc-tag-noop', 'tag-svc-noop')"
        )
        patched = await get_service_service().patch(
            db_session,
            "svc-tag-noop",
            ServicePatch(tag_ids=["tag-svc-noop"]),
        )
        assert patched is not None
        assert audit_rows() == []

    async def test_patch_service_description_only_journals_empty_changes(
        self, db_session, actor, audit_rows
    ) -> None:
        """§5.1 free-text convention (mirrors ``_record_diff``): a
        description-only edit IS an action — one row journals, but the
        free-text field never enters the snapshot (``changes == {}``)."""
        from src.schemas.service import ServicePatch
        from src.services.service import get_service_service

        _insert_service("svc-desc", "Неизменное название")
        patched = await get_service_service().patch(
            db_session,
            "svc-desc",
            ServicePatch(description="новое описание"),
        )
        assert patched is not None
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("update", "services", "svc-desc")
        ]
        assert json.loads(rows[0]["changes"]) == {}


# ─── §4.3/§9-6: VisitorService.delete — label of the deleted row ──────────────


def _insert_client_for_visitor(client_id: str, phone: str) -> None:
    """Seed a client row directly (no service call → no journal row)."""
    from tests.conftest import query_db

    query_db(
        f"INSERT INTO clients (id, name, phone, channel, is_active, "
        f"created_at, updated_at) VALUES ('{client_id}', 'Гость', "
        f"'{phone}', 'telegram', 1, datetime('now'), datetime('now'))"
    )


def _insert_visitor(
    vid: str, client_id: str, name: str, age: int | None = None
) -> None:
    """Seed a visitor row directly (no service call → no journal row)."""
    from tests.conftest import query_db

    age_sql = str(age) if age is not None else "NULL"
    query_db(
        f"INSERT INTO visitors (id, client_id, name, age, created_at, "
        f"updated_at) VALUES ('{vid}', '{client_id}', '{name}', {age_sql}, "
        f"datetime('now'), datetime('now'))"
    )


class TestVisitorServiceAudit:
    async def test_delete_visitor_journals_snapshot_row_with_label(
        self, db_session, actor, audit_rows
    ) -> None:
        """§9 scenario 6: «удалил посетителя …» с подписью удалённого —
        the label + before-snapshot are captured BEFORE the row dies."""
        from src.services.visitor import get_visitor_service

        _insert_client_for_visitor("cl-vis", "+79990001290")
        _insert_visitor("vis-del", "cl-vis", "Алиса", age=30)
        before = len(audit_rows())
        ok = await get_visitor_service().delete(db_session, "vis-del")
        assert ok is True
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "visitors", "vis-del")
        ]
        assert rows[0]["entity_label"] == "Алиса, 30"
        assert json.loads(rows[0]["changes"]) == {
            "client_id": ["cl-vis", None],
            "name": ["Алиса", None],
            "age": [30, None],
        }

    async def test_delete_missing_visitor_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.visitor import get_visitor_service

        ok = await get_visitor_service().delete(db_session, "vis-none")
        assert ok is False
        assert audit_rows() == []

    async def test_client_cascade_delete_leaves_visitors_silent(
        self, db_session, actor, audit_rows
    ) -> None:
        """§8: the Client→visitors USER-CHOICE cascade reuses the bare
        ``_delete_cascade`` core — the visitor rows are cascade children
        and never journal; only the client's own delete row appears.

        GH #327 Task 4: the entry point moved to the
        ``usecases.clients.delete_client`` scenario (the old executor
        path was dismantled together with its CASCADE_HANDLERS pair) —
        intent and assertions unchanged."""
        from src.usecases.clients import delete_client

        _insert_client_for_visitor("cl-casc", "+79990001291")
        _insert_visitor("vis-casc", "cl-casc", "Борис")
        before = len(audit_rows())
        ok = await delete_client(
            db_session=db_session, id="cl-casc",
            resolutions={"visitors": "cascade"},
            expected={"visitors": ["vis-casc"]},  # GH #345: confirmed state
        )
        assert ok is True
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "clients", "cl-casc")
        ]


# ─── §4.5: resolve_delete — the deferred-delete commit for dictionaries ───────


class TestResolveDeleteAudit:
    def _seed_client_with_record(self) -> None:
        """A client + one record NULLIFY-resolution target."""
        _seed_record_chain()
        from tests.conftest import query_db

        query_db(
            "INSERT INTO records (id, activity_id, client_id, status, seats, "
            "created_at, updated_at) VALUES ('rec-del', 'act-aud', 'cl-del', "
            "'pending', 1, datetime('now'), datetime('now'))"
        )
        query_db(
            "INSERT INTO clients (id, name, phone, channel, is_active, "
            "created_at, updated_at) VALUES ('cl-del', 'Удаляемый', "
            "'+79990005552', 'telegram', 1, datetime('now'), datetime('now'))"
        )

    async def test_client_resolve_delete_journals_delete_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.services.client import get_client_service

        self._seed_client_with_record()
        before = len(audit_rows())
        ok = await get_client_service().resolve_delete(
            db_session, "cl-del", {"records": "nullify"},
        )
        assert ok is True
        rows = audit_rows()[before:]
        # §4.5: the deferred-delete COMMIT journals the client delete; the
        # nullified records.client_id writes are child updates — silent.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "clients", "cl-del")
        ]
        # Label per the client signature: name + MASKED phone (§5.1).
        assert rows[0]["entity_label"] == "Удаляемый, +•••••••5552"

    async def test_tag_hard_delete_journals_delete_row(
        self, db_session, actor, audit_rows
    ) -> None:
        """The clean-tag path of the same executor (no deps at all)."""
        from src.services.tag import get_tag_service

        _insert_tag("tag-del", "Удаляемый тег")
        before = len(audit_rows())
        ok = await get_tag_service().resolve_delete(db_session, "tag-del", {})
        assert ok is True
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "tags", "tag-del")
        ]


def _insert_tag(tag_id: str, title: str) -> None:
    """Seed a tag row directly (no repository call → no auto row)."""
    from tests.conftest import query_db

    query_db(
        f"INSERT INTO tags (id, title, created_at, updated_at) "
        f"VALUES ('{tag_id}', '{title}', datetime('now'), datetime('now'))"
    )


# ─── §4.5: delete_activity scenario — the deferred-delete commit (#325) ───────


class TestActivityDeleteAudit:
    async def test_delete_activity_journals_delete_row(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.usecases.activities import delete_activity

        _seed_record_chain()
        before = len(audit_rows())
        ok = await delete_activity(db_session=db_session, id="act-aud")
        assert ok is True
        rows = audit_rows()[before:]
        # ONE activity delete row; the cascaded records/visits/payments/
        # joins/photo-unlink writes are child writes — never journaled.
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("delete", "activities", "act-aud")
        ]

    async def test_delete_missing_activity_writes_nothing(
        self, db_session, actor, audit_rows
    ) -> None:
        from src.usecases.activities import delete_activity

        ok = await delete_activity(db_session=db_session, id="act-none")
        assert ok is False
        assert audit_rows() == []


# ─── §8 row 1 representative: payments single CRUD — auto-collection ─────────


class TestPaymentsAutoAudit:
    async def test_create_payment_auto_journals_row(
        self, db_session, actor, audit_rows
    ) -> None:
        """Payments ride the generic repository — Task 3 auto-collection
        already covers them; this pins the §8 row 1 representative."""
        from src.schemas.payment import PaymentCreate
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        from sqlalchemy import text

        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        payment = await get_payment_service().create(
            db_session,
            PaymentCreate(record_id="rec-pay", amount=3500, method="card"),
        )
        rows = audit_rows()
        assert [(r["action"], r["entity"], r["entity_id"]) for r in rows] == [
            ("create", "payments", payment.id)
        ]
        # #850 Task 5 → #913: the label reads the PAYMENT METHOD NAME
        # (the built-in card method «Карта»), not the legacy ``method``
        # code.
        assert rows[0]["entity_label"] == "Платёж 3500, Карта"

    async def test_create_custom_method_label_is_custom_name(
        self, db_session, actor, audit_rows
    ) -> None:
        """A payment on a CUSTOM payment method labels its custom name —
        the same row-label path as the built-ins (#850 Task 5 → #913)."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_custom_method(self._CUSTOM)
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-name', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        await get_payment_service().create(
            db_session,
            PaymentCreate(
                record_id="rec-pay-name",
                amount=3500,
                payment_method_id=_uuid.UUID(self._CUSTOM),
            ),
        )
        rows = audit_rows()
        assert [(r["action"], r["entity"]) for r in rows] == [
            ("create", "payments")
        ]
        assert rows[0]["entity_label"] == "Платёж 3500, Свой метод"

    async def test_delete_legacy_payment_label_drops_suffix(
        self, db_session, actor, audit_rows
    ) -> None:
        """A legacy payment (payment_method_id NULL) labels the old text
        WITHOUT the method part — «Платёж 3500», no trailing separator."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-old', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        service = get_payment_service()
        payment = await service.create(
            db_session,
            PaymentCreate(record_id="rec-pay-old", amount=3500, method="card"),
        )
        # Demote to the migration-era legacy shape: no method at all.
        await db_session.execute(
            text("UPDATE payments SET payment_method_id = NULL WHERE id = :id"),
            {"id": payment.id},
        )
        await db_session.commit()
        before = len(audit_rows())
        assert await service.delete(db_session, str(payment.id)) is True
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"]) for r in rows] == [
            ("delete", "payments")
        ]
        assert rows[0]["entity_label"] == "Платёж 3500"

    # ── #850 Task 4 → #913: the payment journal carries the method link ───

    _CARD = "fee1289b-d6b8-5e88-8761-68a098e0d315"
    _CUSTOM = "1b2e3d4a-5c6f-4a7b-8c9d-0e1f2a3b4c5d"

    async def test_create_payment_snapshot_carries_method(
        self, db_session, actor, audit_rows
    ) -> None:
        """The create snapshot carries the resolved payment method (spec
        «API и безопасность»: the payment audit adds the old/new
        payment_method_id)."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-snap', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        await get_payment_service().create(
            db_session,
            PaymentCreate(record_id="rec-pay-snap", amount=3500, method="card"),
        )
        rows = audit_rows()
        assert json.loads(rows[0]["changes"]) == {
            "record_id": [None, "rec-pay-snap"],
            "amount": [None, 3500],
            "method": [None, "card"],
            "payment_method_id": [None, self._CARD],
        }

    async def test_patch_method_change_journals_old_new(
        self, db_session, actor, audit_rows
    ) -> None:
        """PATCH switching the payment method journals the old→new
        payment_method_id pair — and nothing else (amount/record
        untouched)."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate, PaymentPatch
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        _seed_custom_method(self._CUSTOM)
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-sw', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        service = get_payment_service()
        payment = await service.create(
            db_session,
            PaymentCreate(record_id="rec-pay-sw", amount=3500, method="card"),
        )
        before = len(audit_rows())
        await service.patch(
            db_session,
            payment.id,
            PaymentPatch(payment_method_id=_uuid.UUID(self._CUSTOM)),
        )
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"]) for r in rows] == [("update", "payments")]
        assert json.loads(rows[0]["changes"]) == {
            "payment_method_id": [self._CARD, self._CUSTOM],
        }
        # The label rides the live row (label_from_row): the diff carries
        # only the id pair — the name comes off the reloaded row (NEW
        # method's name, the after-state).
        assert rows[0]["entity_label"] == "Платёж 3500, Свой метод"

    async def test_patch_without_method_change_omits_field(
        self, db_session, actor, audit_rows
    ) -> None:
        """An amount-only PATCH does not invent a spurious
        payment_method_id pair."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate, PaymentPatch
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-amt', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        service = get_payment_service()
        payment = await service.create(
            db_session,
            PaymentCreate(record_id="rec-pay-amt", amount=3500, method="card"),
        )
        before = len(audit_rows())
        await service.patch(
            db_session, payment.id, PaymentPatch(amount=4000)
        )
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"]) for r in rows] == [("update", "payments")]
        assert json.loads(rows[0]["changes"]) == {"amount": [3500, 4000]}

    async def test_legacy_assignment_journals_null_to_id(
        self, db_session, actor, audit_rows
    ) -> None:
        """Assigning a payment method to a legacy payment journals
        NULL → id."""
        from sqlalchemy import text

        from src.schemas.payment import PaymentCreate, PaymentPatch
        from src.services.payment import get_payment_service

        _seed_record_chain()
        _seed_builtin_card_cashbox()
        await db_session.execute(
            text(
                "INSERT INTO records (id, activity_id, client_id, status, "
                "seats, created_at, updated_at) VALUES ('rec-pay-leg', "
                "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                "datetime('now'))"
            )
        )
        await db_session.commit()
        service = get_payment_service()
        payment = await service.create(
            db_session,
            PaymentCreate(record_id="rec-pay-leg", amount=3500, method="card"),
        )
        # Demote to the migration-era legacy shape: no method at all.
        await db_session.execute(
            text("UPDATE payments SET payment_method_id = NULL WHERE id = :id"),
            {"id": payment.id},
        )
        await db_session.commit()
        before = len(audit_rows())
        await service.patch(
            db_session,
            payment.id,
            PaymentPatch(payment_method_id=_uuid.UUID(self._CARD)),
        )
        rows = audit_rows()[before:]
        assert [(r["action"], r["entity"]) for r in rows] == [("update", "payments")]
        assert json.loads(rows[0]["changes"]) == {
            "payment_method_id": [None, self._CARD],
        }

    async def test_master_correction_visible_by_author(
        self, db_session, real_user, audit_rows
    ) -> None:
        """A MASTER correcting a payment's method is the audit row's
        author (spec: мастерские исправления видимы по автору)."""
        from tests.conftest import insert_user

        master_user = insert_user("+79990009998", "x", role="master")
        token = audit.set_actor(user_id=master_user["id"], roles=["master"])
        try:
            from sqlalchemy import text

            from src.schemas.payment import PaymentCreate, PaymentPatch
            from src.services.payment import get_payment_service

            _seed_record_chain()
            _seed_builtin_card_cashbox()
            _seed_custom_method(self._CUSTOM)
            await db_session.execute(
                text(
                    "INSERT INTO records (id, activity_id, client_id, status, "
                    "seats, created_at, updated_at) VALUES ('rec-pay-mst', "
                    "'act-aud', 'cl-aud', 'pending', 0, datetime('now'), "
                    "datetime('now'))"
                )
            )
            await db_session.commit()
            service = get_payment_service()
            payment = await service.create(
                db_session,
                PaymentCreate(record_id="rec-pay-mst", amount=3500, method="card"),
            )
            before = len(audit_rows())
            await service.patch(
                db_session,
                payment.id,
                PaymentPatch(payment_method_id=_uuid.UUID(self._CUSTOM)),
            )
            rows = audit_rows()[before:]
            assert [(r["action"], r["entity"]) for r in rows] == [
                ("update", "payments")
            ]
            assert rows[0]["user_id"] == master_user["id"]
            assert rows[0]["user_role"] == "master"
            assert json.loads(rows[0]["changes"]) == {
                "payment_method_id": [self._CARD, self._CUSTOM],
            }
        finally:
            audit.reset_actor(token)
