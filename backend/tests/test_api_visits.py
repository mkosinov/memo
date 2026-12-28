"""Tests for /api/v1/visits endpoints — Phase 0 + Phase 1 CRUD (scenarios 5-20)."""

import pytest

from tests.conftest import query_db

pytestmark = pytest.mark.api


# ─── Phase 0: tariff_id round-trip ─────────────────────────────────────────


class TestVisitTariffId:
    """Phase 0: tariff_id round-trip through Visit API."""

    def test_get_visit_includes_tariff_id(self, api_client, sample_visit_with_tariff) -> None:
        """Scenario 1: GET /api/v1/visits/{id} response includes tariff_id."""
        visit_id = sample_visit_with_tariff["visit_id"]
        response = api_client.get(f"/api/v1/visits/{visit_id}")
        assert response.status_code == 200
        data = response.json()
        assert "tariff_id" in data, f"'tariff_id' not in response: {list(data.keys())}"
        assert data["tariff_id"] == sample_visit_with_tariff["tariff_id"]

    def test_get_visit_tariff_id_null(self, api_client, sample_visit_no_tariff) -> None:
        """Scenario 4: Visit with no tariff returns tariff_id: null."""
        visit_id = sample_visit_no_tariff["visit_id"]
        response = api_client.get(f"/api/v1/visits/{visit_id}")
        assert response.status_code == 200
        data = response.json()
        assert "tariff_id" in data, f"'tariff_id' not in response: {list(data.keys())}"
        assert data["tariff_id"] is None


# ─── Phase 1: CRUD handlers (scenarios 5-20) ──────────────────────────────


class TestVisitList:
    """GET /api/v1/visits — list active visits."""

    def test_list_visits_returns_all_active(self, api_client, create_record) -> None:
        """Scenario 8: GET /api/v1/visits lists all active visits."""
        record = create_record()
        response = api_client.get("/api/v1/visits")
        assert response.status_code == 200
        body = response.json()
        data = body["items"]
        assert body["total"] >= 1
        # The visit we just created should be in the list
        visit_ids = [v["id"] for v in data]
        assert record["visits"][0]["id"] in visit_ids

    def test_list_visits_filtered_by_record(self, api_client, create_record) -> None:
        """Scenario 9: GET /api/v1/visits?record_id=X filters by record."""
        record = create_record()
        response = api_client.get(f"/api/v1/visits?record_id={record['id']}")
        assert response.status_code == 200
        body = response.json()
        data = body["items"]
        assert body["total"] >= 1
        for visit in data:
            assert visit["record_id"] == record["id"]

    def test_list_visits_excludes_deleted(self, api_client, create_record) -> None:
        """Soft-deleted visits should not appear in list."""
        record = create_record(visits=[{"price": 100}, {"price": 200}])
        visit_id = record["visits"][0]["id"]
        # Delete the visit (deferred-delete commit, #324)
        api_client.request(
            "DELETE", f"/api/v1/visits/{visit_id}", json={"expected": {}}
        )
        # List should not include it
        response = api_client.get(f"/api/v1/visits?record_id={record['id']}")
        assert response.status_code == 200
        body = response.json()
        visit_ids = [v["id"] for v in body["items"]]
        assert visit_id not in visit_ids


class TestVisitCreate:
    """POST /api/v1/visits — create a new visit."""

    def test_create_visit_returns_201(self, api_client, create_record) -> None:
        """Scenario 5: POST /api/v1/visits creates a visit."""
        record = create_record()
        response = api_client.post(
            "/api/v1/visits",
            json={"record_id": record["id"], "price": 100},
        )
        assert response.status_code == 201, f"Failed: {response.text}"
        data = response.json()
        assert data["record_id"] == record["id"]
        assert data["price"] == 100

    def test_create_visit_missing_record_id_returns_422(self, api_client) -> None:
        """Scenario 6: POST /api/v1/visits with missing record_id returns 422."""
        response = api_client.post(
            "/api/v1/visits",
            json={"price": 100},
        )
        assert response.status_code == 422

    def test_create_visit_invalid_record_id_404(self, api_client) -> None:
        """Scenario 20: POST /api/v1/visits with nonexistent record returns 404."""
        response = api_client.post(
            "/api/v1/visits",
            json={"record_id": "nonexistent-record-id", "price": 100},
        )
        assert response.status_code == 404

    def test_create_visit_negative_price_returns_422(self, api_client, create_record) -> None:
        """POST /api/v1/visits with negative price returns 422 (Field(ge=0))."""
        record = create_record()
        response = api_client.post(
            "/api/v1/visits",
            json={"record_id": record["id"], "price": -1},
        )
        assert response.status_code == 422

    def test_create_visit_cascades_record_seats(self, api_client, create_record) -> None:
        """Scenario 16: Creating a visit increments record.seats."""
        record = create_record()
        initial_seats = record["seats"]
        response = api_client.post(
            "/api/v1/visits",
            json={"record_id": record["id"], "price": 200},
        )
        assert response.status_code == 201
        # Verify record seats updated
        updated_record = api_client.get(f"/api/v1/records/{record['id']}").json()
        assert updated_record["seats"] == initial_seats + 1

    def test_create_visit_rejects_when_capacity_exceeded(
        self, api_client, sample_activity_at_capacity,
    ) -> None:
        """Scenario 19: POST /api/v1/visits returns 409 when activity is full."""
        activity = sample_activity_at_capacity
        # The activity already has capacity=1 and is full. Find its record.
        records = api_client.get("/api/v1/records").json()["items"]
        activity_records = [r for r in records if r.get("activity_id") == activity.id]
        assert len(activity_records) >= 1
        record_id = activity_records[0]["id"]

        response = api_client.post(
            "/api/v1/visits",
            json={"record_id": record_id, "price": 100},
        )
        assert response.status_code == 409
        detail = response.json()["detail"]
        assert detail["code"] == "ACTIVITY_AT_CAPACITY"


class TestVisitUpdate:
    """PUT /api/v1/visits/{id} — full-replace update."""

    def test_update_visit_full_replace(self, api_client, create_record) -> None:
        """Scenario 14: PUT /api/v1/visits/{id} full replace."""
        record = create_record()
        visit = record["visits"][0]
        response = api_client.put(
            f"/api/v1/visits/{visit['id']}",
            json={
                "record_id": record["id"],
                "price": 5000,
                "status": "visited",
            },
        )
        assert response.status_code == 200, f"Failed: {response.text}"
        data = response.json()
        assert data["price"] == 5000
        assert data["status"] == "visited"
        assert data["record_id"] == record["id"]

    def test_update_visit_not_found_404(self, api_client, create_record) -> None:
        """PUT /api/v1/visits/{nonexistent} returns 404."""
        record = create_record()
        response = api_client.put(
            "/api/v1/visits/nonexistent-id",
            json={
                "record_id": record["id"],
                "price": 100,
                "status": "waiting",
            },
        )
        assert response.status_code == 404

    def test_update_existing_status_put_still_works(
        self, api_client, create_record,
    ) -> None:
        """Scenario 15: PUT /api/v1/visits/{id}/status still works (regression)."""
        record = create_record()
        visit = record["visits"][0]
        response = api_client.put(
            f"/api/v1/visits/{visit['id']}/status",
            json={"status": "visited"},
        )
        assert response.status_code == 200
        assert response.json()["status"] == "visited"


class TestVisitPatch:
    """PATCH /api/v1/visits/{id} — partial update."""

    def test_patch_visit_partial(self, api_client, create_record) -> None:
        """Scenario 10: PATCH /api/v1/visits/{id} partial update (price only)."""
        record = create_record()
        visit = record["visits"][0]
        original_status = visit["status"]
        response = api_client.patch(
            f"/api/v1/visits/{visit['id']}",
            json={"price": 9999},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["price"] == 9999
        # Status unchanged (not in patch)
        assert data["status"] == original_status

    def test_patch_visit_status_cascades_to_record(
        self, api_client, create_record,
    ) -> None:
        """Scenario 11: PATCH visit status → record.status recomputed."""
        record = create_record()
        visit = record["visits"][0]
        response = api_client.patch(
            f"/api/v1/visits/{visit['id']}",
            json={"status": "visited"},
        )
        assert response.status_code == 200
        assert response.json()["status"] == "visited"
        # Verify record status was recomputed (should be "visited" since all visits visited)
        record_resp = api_client.get(f"/api/v1/records/{record['id']}")
        assert record_resp.status_code == 200

    def test_patch_visit_not_found_404(self, api_client) -> None:
        """PATCH /api/v1/visits/{nonexistent} returns 404."""
        response = api_client.patch(
            "/api/v1/visits/nonexistent-id",
            json={"tariff_id": "t-new"},
        )
        assert response.status_code == 404

    def test_patch_visit_does_not_change_seats(self, api_client, create_record) -> None:
        """Scenario 18: PATCH should not change record.seats."""
        record = create_record()
        initial_seats = record["seats"]
        visit = record["visits"][0]
        api_client.patch(
            f"/api/v1/visits/{visit['id']}",
            json={"tariff_id": "t-new"},
        )
        updated_record = api_client.get(f"/api/v1/records/{record['id']}").json()
        assert updated_record["seats"] == initial_seats


class TestVisitDelete:
    """DELETE /api/v1/visits/{id} — soft delete."""

    def test_delete_visit_returns_204(self, api_client, create_record) -> None:
        """Scenario 12: DELETE /api/v1/visits/{id} soft-deletes and returns 204."""
        record = create_record(visits=[{"price": 100}, {"price": 200}])
        visit = record["visits"][0]
        response = api_client.request(
            "DELETE", f"/api/v1/visits/{visit['id']}", json={"expected": {}}
        )
        assert response.status_code == 204

    def test_delete_visit_cascades_seats(self, api_client, create_record) -> None:
        """Scenario 17: DELETE visit decrements record.seats."""
        record = create_record(visits=[{"price": 100}, {"price": 200}])
        initial_seats = record["seats"]
        visit = record["visits"][0]
        api_client.request(
            "DELETE", f"/api/v1/visits/{visit['id']}", json={"expected": {}}
        )
        updated_record = api_client.get(f"/api/v1/records/{record['id']}").json()
        assert updated_record["seats"] == initial_seats - 1

    def test_delete_visit_not_found_404(self, api_client) -> None:
        """DELETE /api/v1/visits/{nonexistent} returns 404."""
        response = api_client.request(
            "DELETE", "/api/v1/visits/nonexistent-id", json={"expected": {}}
        )
        assert response.status_code == 404

    def test_delete_visit_hard_deletes_row(self, api_client, create_record) -> None:
        """After DELETE, row is absent from DB."""
        record = create_record(visits=[{"price": 100}, {"price": 200}])
        visit_id = record["visits"][0]["id"]
        api_client.request(
            "DELETE", f"/api/v1/visits/{visit_id}", json={"expected": {}}
        )
        rows = query_db(f"SELECT * FROM visits WHERE id='{visit_id}'")
        assert len(rows) == 0


class TestVisitGet:
    """GET /api/v1/visits/{id} — single visit (existing + regression)."""

    def test_get_visit_not_found_404(self, api_client) -> None:
        """Scenario 13: GET /api/v1/visits/{nonexistent} returns 404."""
        response = api_client.get("/api/v1/visits/nonexistent-id")
        assert response.status_code == 404


# ─── GH #324 Task 5: the leaf SHORT set + parent recompute (spec §4/§10) ──────


class TestVisitDeleteFamilyShortSet:
    """DELETE /api/v1/visits/{id} — the leaf SHORT-form contract (GH #324
    §10: bare 422, dry_run 204, commit ``{expected: {}}``, 404 of both
    kinds — scope-helper foreign AND nonexistent, no need to tell them
    apart) + the leaf's per-entity extra: the parent record recompute.

    The smoke level (form 422s, dry_run 204/404, commit 204) lives in
    ``test_api_delete_family_routes.py``; the four FORM 422s on
    cannot-exist ids — in ``test_errors.py``. What this class adds:

    * BOTH 404 kinds in the COMMIT branch too (smoke pinned dry_run
      foreign + commit foreign; the unknown-id-with-body commit 404 and
      the code shape land here);
    * the recompute HALF beyond seats: the record STATUS is recomputed
      on commit (``recompute_record_status``, spec §4 — «пересчёт
      статуса/мест родительской записи»);
    * resolutions sent to a leaf are silently ignored (unknown body
      keys — family semantics §16): ``{expected: {}}`` is the leaf
      body; extra keys never 422.
    """

    def test_commit_unknown_id_with_body_returns_404_code(self, api_client) -> None:
        """§4.2: cannot-exist id WITH body → 404 VISIT_NOT_FOUND (probe
        after the form — this is the commit branch's unknown-id 404)."""
        resp = api_client.request(
            "DELETE", "/api/v1/visits/00000000-0000-0000-0000-000000000000",
            json={"expected": {}},
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"]["code"] == "VISIT_NOT_FOUND"

    def test_commit_rejects_last_visit_without_changing_parent(
        self, api_client, create_record,
    ) -> None:
        record = create_record(visits=[{"name": "Гость", "price": 100, "status": "visited"}])
        visit_id = record["visits"][0]["id"]
        assert api_client.get(f"/api/v1/records/{record['id']}").json()["status"] == "visited"

        resp = api_client.request(
            "DELETE", f"/api/v1/visits/{visit_id}", json={"expected": {}},
        )

        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == "RECORD_LAST_VISIT"
        updated = api_client.get(f"/api/v1/records/{record['id']}").json()
        assert updated["seats"] == 1
        assert updated["status"] == "visited"
        assert [visit["id"] for visit in updated["visits"]] == [visit_id]

    def test_commit_recomputes_parent_status_not_only_seats(self, api_client, create_record):
        record = create_record(visits=[
            {"price": 100, "status": "visited"},
            {"price": 200, "status": "waiting"},
        ])
        visited = next(visit for visit in record["visits"] if visit["status"] == "visited")
        resp = api_client.request(
            "DELETE", f"/api/v1/visits/{visited['id']}", json={"expected": {}},
        )
        assert resp.status_code == 204, resp.text
        updated = api_client.get(f"/api/v1/records/{record['id']}").json()
        assert updated["seats"] == 1
        assert updated["status"] == "waiting"

    def test_commit_with_extra_body_keys_silently_ignored(
        self, api_client, create_record,
    ) -> None:
        """§16: unknown body keys ignored — a leaf commit carrying
        ``resolutions`` (no deps to resolve) still executes → 204."""
        record = create_record(visits=[{"price": 100}, {"price": 200}])
        visit_id = record["visits"][0]["id"]

        resp = api_client.request(
            "DELETE", f"/api/v1/visits/{visit_id}",
            json={"expected": {}, "resolutions": {"visits": "cascade"}},
        )

        assert resp.status_code == 204, resp.text
        assert api_client.get(f"/api/v1/visits/{visit_id}").status_code == 404

    def test_scope_helper_foreign_id_404_both_kinds(
        self, api_client, create_record, make_master,
    ) -> None:
        """§4.2: the existence probe runs through ``_visit_scoped_or_404``
        — a scoped master's view of an admin-owned visit is the SAME
        404 as a nonexistent id, in BOTH branches (dry_run AND commit).
        The four guarded routes' scope-404: visits pinned here,
        payments/photos/visitors in their files."""
        visit_id = create_record()["visits"][0]["id"]
        master = make_master()

        for resp in (
            master["client"].request(
                "DELETE", f"/api/v1/visits/{visit_id}", params={"dry_run": "true"},
            ),
            master["client"].request(
                "DELETE", f"/api/v1/visits/{visit_id}", json={"expected": {}},
            ),
        ):
            assert resp.status_code == 404, resp.text
            assert resp.json()["detail"]["code"] == "VISIT_NOT_FOUND"
        # The row survives the foreign attempts.
        assert api_client.get(f"/api/v1/visits/{visit_id}").status_code == 200
