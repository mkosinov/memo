"""GH #239 — post-commit emit integration tests (spec §3.3, §5, §2.4).

Exercises the REAL services against the real test DB (integration patterns:
``api_client`` + factories), subscribing to the module-level ``hub`` and
asserting the published ``(entities, origin)`` payloads:

* rollback silence — a failed mutation publishes NOTHING (spec §5);
* own entity — auto-mark of the service's ``entity_name`` (spec §3.3);
* cascades — the binding §3.3 table sets (visit hooks, activity delete,
  record delete via the ``delete_record`` scenario, record create nested,
  resolve_delete executor, standalone visitor delete (GH #375), master
  archive/restore user cascade);
* origin — ``X-Memo-Tab-Id`` on mutating requests becomes the origin
  envelope; absent header → ``None`` (spec §2.4/§4.2).

Every test drains the hub queue afterwards so cross-test bleed is impossible.
"""

import uuid
from pathlib import Path

import pytest

from src.events.hub import hub

pytestmark = pytest.mark.integration

BACKEND_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture
def subscriber():
    """Subscribe to the hub for the duration of ONE test; drain on exit."""
    q = hub.subscribe()
    try:
        yield q
    finally:
        # Drain anything the test left behind, then unsubscribe — keeps
        # stray events from bleeding into later tests.
        hub.unsubscribe(q)


def _drain(q) -> list[tuple[set[str], object]]:
    """Collect everything currently sitting in the queue."""
    events = []
    while not q.empty():
        events.append(q.get_nowait())
    return events


# ─── rollback silence (spec §5: nothing published on rollback) ────────────────


class TestRollbackSilence:
    def test_failed_mutation_publishes_nothing(self, api_client, create_activity, subscriber) -> None:
        """A 4xx mutation (capacity overflow → rollback) publishes NOTHING."""
        # capacity=1 activity, first record fills it, second overflows → 409
        activity = create_activity(capacity=1)
        client_phone = f"+7999{uuid.uuid4().hex[:7]}"
        first = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": client_phone,
            "visits": [{"name": "A", "price": 1000, "status": "waiting"}],
        })
        assert first.status_code == 201
        drained_setup = _drain(subscriber)  # discard setup noise
        assert drained_setup, "setup mutations must have published"

        overflow = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "B", "price": 1000, "status": "waiting"}],
        })
        assert overflow.status_code == 409
        assert _drain(subscriber) == [], "rollback must not publish"


# ─── own entity auto-mark (spec §3.3) ────────────────────────────────────────


class TestOwnEntityEmit:
    def test_create_tag_publishes_tags(self, api_client, subscriber) -> None:
        """POST /tags → subscriber receives exactly ``({"tags"}, None)``."""
        resp = api_client.post("/api/v1/tags", json={"title": f"t-{uuid.uuid4().hex[:8]}"})
        assert resp.status_code == 201

        events = _drain(subscriber)
        assert events == [({"tags"}, None)]


# ─── cascades (spec §3.3 binding table) ───────────────────────────────────────


class TestVisitCascade:
    def test_visit_create_marks_records(self, api_client, create_record, subscriber) -> None:
        """Creating a visit recalcs the parent record → {visits, records}."""
        record = create_record()
        _drain(subscriber)  # discard setup noise

        resp = api_client.post("/api/v1/visits", json={
            "record_id": record["id"],
            "price": 1500,
            "status": "waiting",
        })
        assert resp.status_code == 201, resp.text

        events = _drain(subscriber)
        assert events == [({"visits", "records"}, None)]


class TestActivityDeleteCascade:
    def test_delete_activity_with_records_full_set(
        self, api_client, create_record, subscriber
    ) -> None:
        """Deleting an activity with records publishes the full §3.3 set."""
        record = create_record()
        _drain(subscriber)

        # Execute mode: the unified DELETE route requires the commit body
        # (the expected id-sets confirmed at dry-run — #286 D2);
        # the delete_activity scenario is the executor and marks the
        # full set (GH #325).
        resp = api_client.request(
            "DELETE",
            f"/api/v1/activities/{record['activity_id']}",
            json={
                "expected": {
                    "records": [record["id"]],
                    "visits": [v["id"] for v in record["visits"]],
                    "payments": [],
                },
            },
        )
        assert resp.status_code == 204, resp.text

        events = _drain(subscriber)
        assert events == [(
            {"activities", "records", "visits", "payments", "photos", "tags"},
            None,
        )]


class TestRecordDeleteCascade:
    def test_delete_record_marks_visits_and_payments(
        self, api_client, create_record, subscriber
    ) -> None:
        """Record delete via the unified route → {records, visits, payments}."""
        record = create_record()
        _drain(subscriber)

        # Execute mode: the unified DELETE route requires the commit body
        # (resolutions + the expected id-sets confirmed at dry-run — #285
        # rev7); the ``delete_record`` scenario is the executor and marks
        # {visits, payments} via the owner helpers (§3.3, GH #171 Task 6).
        resp = api_client.request(
            "DELETE", f"/api/v1/records/{record['id']}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {"visits": [record["visits"][0]["id"]]},
            },
        )
        assert resp.status_code == 204, resp.text

        events = _drain(subscriber)
        assert events == [({"records", "visits", "payments"}, None)]


class TestRecordCreateNested:
    def test_phone_flow_marks_created_clients_and_visitors(
        self, api_client, create_activity, subscriber
    ) -> None:
        """Phone flow creates client+visitor → conditional marks fire."""
        activity = create_activity()
        _drain(subscriber)

        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": f"+7999{uuid.uuid4().hex[:7]}",
            "visits": [{"name": "Новый", "price": 2000, "status": "waiting"}],
        })
        assert resp.status_code == 201, resp.text

        events = _drain(subscriber)
        assert events == [({"records", "visits", "clients", "visitors"}, None)]


class TestResolveDeleteExecutor:
    def test_client_resolve_delete_marks_dispatched_deps(
        self, api_client, create_client, create_record, subscriber
    ) -> None:
        """Client resolve_delete (visitors cascade) marks every dispatched dep."""
        # Give the client a visitor with a visit
        client = create_client()
        visitor = api_client.post("/api/v1/visitors", json={
            "client_id": client["id"], "name": "Виктор", "age": 30,
        })
        assert visitor.status_code == 201
        record = create_record(client_id=client["id"])
        resp = api_client.put(f"/api/v1/visitors/{visitor.json()['id']}", json={
            "client_id": client["id"], "name": "Виктор", "age": 30,
        })
        assert resp.status_code == 200
        # Link visit → visitor via PATCH
        visit_id = record["visits"][0]["id"]
        link = api_client.patch(f"/api/v1/visits/{visit_id}", json={"visitor_id": visitor.json()["id"]})
        assert link.status_code == 200, link.text
        _drain(subscriber)

        # GH #345: the commit carries the confirmed non-auto id-sets.
        # The record's default visit auto-created a second visitor
        # («Гость») — both ride the visitors node.
        record_visitors = api_client.get(
            f"/api/v1/clients/{client['id']}/visitors"
        ).json()
        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client['id']}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": {
                    "records": [record["id"]],
                    "visitors": [v["id"] for v in record_visitors],
                },
            },
        )
        assert resp.status_code == 204, resp.text

        events = _drain(subscriber)
        # Dispatched Client deps per FK_MATRIX: records (nullify), visitors
        # (cascade), client_tags (cascade), photos (nullify). The executor
        # marks dep.entity for EVERY dispatched handler regardless of count
        # (extra invalidations are cheap/correct, spec §2.7). Join-table
        # names ("client_tags") are published as-is — unknown names are
        # skipped silently by consumers (spec §5). GH #375: the route
        # executes the ``delete_client`` scenario, which now publishes
        # "visits" too — the #327 §8 suppression is lifted, the erased
        # visits are named in the package (the recompute-inside brick
        # re-marks "records", already in the set).
        assert events == [(
            {"clients", "records", "visitors", "client_tags", "photos", "visits"},
            None,
        )]


class TestVisitorDeleteCascade:
    async def test_standalone_delete_marks_visitors_and_visits(
        self, db_session, api_client, create_client, subscriber
    ) -> None:
        """GH #375: the standalone ``VisitorService.delete`` publishes
        ``{visitors, visits}``. The visits-deletion brick is dispatched
        unconditionally, so its entity marks by dispatch fact — a
        visit-less visitor still names ``visits`` (the brick itself
        early-exits at zero rows; pre-#375 the mark was suppressed
        entirely and the grid was ``{visitors}`` only)."""
        from src.services.visitor import get_visitor_service

        client = create_client()
        visitor = api_client.post("/api/v1/visitors", json={
            "client_id": client["id"], "name": "Виктор", "age": 30,
        })
        assert visitor.status_code == 201, visitor.text
        _drain(subscriber)  # discard setup noise

        ok = await get_visitor_service().delete(
            db_session=db_session, id=visitor.json()["id"]
        )
        assert ok is True

        events = _drain(subscriber)
        assert events == [({"visitors", "visits"}, None)]


class TestStaffArchiveCascade:
    def test_archive_staff_marks_users_and_masters(
        self, api_client, create_master, subscriber
    ) -> None:
        """StaffService.archive (D6 default checkboxes) also flips the
        masters extension + linked users → marks both entities."""
        master = create_master()  # card + master section (both active)
        import uuid as _uuid

        from tests.conftest import query_db

        # A user linked through the CARD (#611: staff.user_id — the
        # archive cascade walks the card-side link).
        query_db(
            f"INSERT INTO users (id, phone, password_hash, role, "
            f"email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at) "
            f"VALUES ('{_uuid.uuid4()}', '+79990009999', 'x', 'master', "
            f"0, 0, 1, datetime('now'), datetime('now'))"
        )
        query_db(
            f"UPDATE staff SET user_id = (SELECT id FROM users "
            f"WHERE phone = '+79990009999') WHERE id = '{master['id']}'"
        )
        _drain(subscriber)

        resp = api_client.post(f"/api/v1/staff/{master['id']}/archive", json={})
        assert resp.status_code == 200, resp.text

        events = _drain(subscriber)
        assert events == [({"staff", "masters", "users"}, None)]


# ─── origin propagation (spec §2.4/§4.2) ─────────────────────────────────────


class TestOriginPropagation:
    def test_tab_header_becomes_origin(self, api_client, subscriber) -> None:
        """Mutating request with X-Memo-Tab-Id → origin envelope {"tab", id}."""
        resp = api_client.post(
            "/api/v1/tags",
            json={"title": f"t-{uuid.uuid4().hex[:8]}"},
            headers={"X-Memo-Tab-Id": "tab-123"},
        )
        assert resp.status_code == 201

        events = _drain(subscriber)
        assert events == [({"tags"}, {"type": "tab", "id": "tab-123"})]

    def test_no_header_means_null_origin(self, api_client, subscriber) -> None:
        """Same POST without the header → origin is None (external writer)."""
        resp = api_client.post("/api/v1/tags", json={"title": f"t-{uuid.uuid4().hex[:8]}"})
        assert resp.status_code == 201

        events = _drain(subscriber)
        assert events == [({"tags"}, None)]


# ─── static source audit (cascade-drift CI guard) ─────────────────────────────


class TestCascadeSourceAudit:
    """Asserts the expected ``mark_changed("…")`` literals exist per source
    file, so deleting a mark fails CI even if the behavioural path above is
    skipped (spec §3.3 cascade-audit test)."""

    @staticmethod
    def _source(module_rel: str) -> str:
        return (BACKEND_DIR / module_rel).read_text(encoding="utf-8")

    def test_visit_marks_records(self) -> None:
        src = self._source("src/services/visit.py")
        assert 'mark_changed("records")' in src

    def test_activity_delete_marks_full_set(self) -> None:
        """GH #325 Task 4: the activity-delete cascade marks live in the
        owner helpers + the scenario — ``delete_visits_by_record_ids``
        marks "visits" (visit.py), ``delete_by_record_ids`` marks
        "payments" (payment.py), ``delete_rows_with_tags_bulk`` marks
        "records"+"tags" (record.py), ``unlink_from_activity`` marks
        "photos" (photo.py), ``delete_row_with_activity_tags`` marks
        "tags" (activity.py), and the ``delete_activity`` scenario marks
        "activities" explicitly. The narrowed ``activity.py`` must carry
        NO cascade marks besides its own activity_tags one: the delete
        body moved to the usecases scenario, so a re-appearing mark here
        is cascade drift (the #171 Task 6 pattern)."""
        scenario_src = self._source("src/usecases/activities.py")
        assert 'mark_changed("activities")' in scenario_src, (
            "the delete_activity scenario lost its explicit own-entity "
            "mark — the selfless wrapper seeds an EMPTY accumulator"
        )
        visit_src = self._source("src/services/visit.py")
        assert 'mark_changed("visits")' in visit_src, (
            "visit.py lost mark_changed('visits') — the delete_activity "
            "scenario relies on it for the visits cascade mark"
        )
        payment_src = self._source("src/services/payment.py")
        assert 'mark_changed("payments")' in payment_src, (
            "payment.py lost mark_changed('payments') — the delete_activity "
            "scenario relies on it for the payments cascade mark"
        )
        record_src = self._source("src/services/record.py")
        assert 'mark_changed("records")' in record_src, (
            "record.py lost mark_changed('records') — the delete_activity "
            "scenario relies on it for the records cascade mark"
        )
        photo_src = self._source("src/services/photo.py")
        assert 'mark_changed("photos")' in photo_src, (
            "photo.py lost mark_changed('photos') — the delete_activity "
            "scenario relies on it for the photo-unlink mark"
        )
        activity_src = self._source("src/services/activity.py")
        assert 'mark_changed("tags")' in activity_src, (
            "activity.py lost mark_changed('tags') — the "
            "delete_row_with_activity_tags helper relies on it for the "
            "activity_tags join-rows mark"
        )
        for entity in ("records", "visits", "payments", "photos", "activities"):
            assert f'mark_changed("{entity}")' not in activity_src, (
                f"activity.py re-acquired mark_changed({entity!r}) — the "
                "delete cascade lives in the usecases scenario + owner "
                "helpers (GH #325)"
            )

    def test_record_delete_marks_visits_payments(self) -> None:
        """GH #171 Task 6: the record-delete cascade marks live in the
        scenario helpers — ``delete_visits_by_record`` marks "visits"
        (visit.py), ``delete_by_record`` marks "payments" (payment.py).
        The narrowed ``record.py`` must carry NO marks: its delete bodies
        moved to the ``delete_record`` scenario (Task 5), so a re-appearing
        mark here is cascade drift."""
        visit_src = self._source("src/services/visit.py")
        assert 'mark_changed("visits")' in visit_src, (
            "visit.py lost mark_changed('visits') — the delete_record "
            "scenario relies on it for the visits cascade mark"
        )
        payment_src = self._source("src/services/payment.py")
        assert 'mark_changed("payments")' in payment_src, (
            "payment.py lost mark_changed('payments') — the delete_record "
            "scenario relies on it for the payments cascade mark"
        )
        record_src = self._source("src/services/record.py")
        for entity in ("visits", "payments"):
            assert f'mark_changed("{entity}")' not in record_src, (
                f"record.py re-acquired mark_changed({entity!r}) — the delete "
                "cascade lives in the usecases scenario + owner helpers (Task 6)"
            )

    def test_record_create_nested_conditional_marks(self) -> None:
        """GH #171 Task 6: the phone-flow conditional marks live in the
        owner helpers the ``create_record`` scenario composes —
        "clients" (client.py), "visitors" (visitor.py), "visits"
        (visit.py). The narrowed ``record.py`` must carry NO marks."""
        client_src = self._source("src/services/client.py")
        assert 'mark_changed("clients")' in client_src
        visitor_src = self._source("src/services/visitor.py")
        assert 'mark_changed("visitors")' in visitor_src
        visit_src = self._source("src/services/visit.py")
        assert 'mark_changed("visits")' in visit_src
        record_src = self._source("src/services/record.py")
        for entity in ("visits", "clients", "visitors"):
            assert f'mark_changed("{entity}")' not in record_src, (
                f"record.py re-acquired mark_changed({entity!r}) — the "
                "phone-flow marks live in the owner services (Task 6)"
            )

    def test_deletion_executor_marks_dispatched_deps(self) -> None:
        """The generic resolve_delete executor marks dep.entity for every
        dispatched handler (one place — generic.py dispatch loops)."""
        src = self._source("src/services/generic.py")
        assert "mark_changed(dep.entity)" in src

    def test_staff_dismissal_marks_live_in_owners(self) -> None:
        """GH #326 Task 3: the dismissal cascade marks live in the OWNERS —
        ``UserService`` (user.py) deactivates the linked account;
        ``MasterService`` (master.py) archives the active extension. The
        narrowed ``staff.py`` must carry NO marks for either: its
        composite archive moved to the ``archive_staff`` scenario
        (usecases), so a re-appearing mark here is cascade drift."""
        user_src = self._source("src/services/user.py")
        assert 'mark_changed("users")' in user_src, (
            "user.py lost mark_changed('users') — the archive_staff "
            "scenario relies on it for the dismissal cascade mark"
        )
        master_src = self._source("src/services/master.py")
        assert 'mark_changed("masters")' in master_src, (
            "master.py lost mark_changed('masters') — the archive_staff "
            "scenario relies on it for the dismissal cascade mark"
        )
        staff_src = self._source("src/services/staff.py")
        for entity in ("masters", "users"):
            assert f'mark_changed("{entity}")' not in staff_src, (
                f"staff.py re-acquired mark_changed({entity!r}) — the "
                "dismissal cascade lives in the usecases scenario + "
                "owner services (GH #326 Task 3)"
            )

    def test_emitter_accumulator_semantics(self) -> None:
        """Contextvar accumulator: token set/reset; mark outside = no-op
        (spec §3.3 documented contract)."""
        from src.events import emitter

        async def scenario() -> None:
            # Outside a transaction mark_changed is a silent no-op
            emitter.mark_changed("records")  # must not raise
            outside = emitter.accumulated() is None

            token = emitter.start_accumulation({"records"})
            emitter.mark_changed("visits")
            inside = emitter.accumulated() == {"records", "visits"}

            emitter.reset_accumulation(token)
            after_reset = emitter.accumulated() is None
            assert (outside, inside, after_reset) == (True, True, True)

        import asyncio

        asyncio.run(scenario())

    def test_decorator_carries_marker(self) -> None:
        """@transactional sets __memo_transactional__ for introspection."""
        from src.services.generic import GenericService

        assert getattr(GenericService.create, "__memo_transactional__", False) is True
        assert getattr(GenericService.list, "__memo_transactional__", False) is False
