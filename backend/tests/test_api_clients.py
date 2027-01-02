"""Tests for the Clients CRUD API endpoints."""

import uuid

import pytest

from tests.conftest import query_db, query_db_params
from tests.generic_contract import _serialized_keys


def _insert_linked_client_user(client_id: str, phone: str) -> str:
    """A passwordless account linked to the card via ``clients.user_id``
    (#611 §3.1 — the card owns the identity link) — direct SQL, the
    ``test_user_client_link.py`` insert pattern."""
    user_id = str(uuid.uuid4())
    query_db_params(
        "INSERT INTO users (id, phone, password_hash, role,"
        " email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at)"
        " VALUES (:id, :phone, NULL, NULL, 0, 0, 1,"
        " datetime('now'), datetime('now'))",
        {"id": user_id, "phone": phone},
    )
    query_db_params(
        "UPDATE clients SET user_id = :user_id WHERE id = :client_id",
        {"user_id": user_id, "client_id": client_id},
    )
    return user_id


def _insert_user_session(user_id: str) -> None:
    """A live ``memo_client_session`` row for the account (the realistic
    state at delete time — the owner logged in via OTP)."""
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, last_extended_at,"
        " idle_deadline, absolute_deadline)"
        " VALUES (:token, :user_id, 'client', datetime('now'), datetime('now'),"
        " datetime('now', '+7 days'), datetime('now', '+30 days'))",
        {"token": f"tok-{user_id}", "user_id": user_id},
    )


def _insert_user_settings(user_id: str) -> None:
    """A ``user_settings`` row for the account (FK ``user_id``, no ondelete)."""
    query_db_params(
        "INSERT INTO user_settings (id, user_id, theme, language,"
        " column_order_staff, column_order_locations, created_at, updated_at)"
        " VALUES (:id, :user_id, 'light', 'ru', '[]', '[]',"
        " datetime('now'), datetime('now'))",
        {"id": str(uuid.uuid4()), "user_id": user_id},
    )

pytestmark = pytest.mark.api


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_payment_methods):
    """#850: this suite POSTs payments with the legacy ``method`` bridge —
    the built-in cashboxes must exist for the adapter to resolve (the
    per-test truncate wipes the migration seed)."""
    return create_builtin_payment_methods()


CLIENT_PAYLOAD = {
    "name": "John Smith",
    "phone": "+79991234567",
    "email": "john@example.com",
    "channel": "telegram",
}


def _client_stats(api_client, client_id: str) -> tuple:
    """(records_count, total_paid) for one client from the stats list endpoint."""
    items = api_client.get("/api/v1/clients").json()["items"]
    row = next(c for c in items if c["id"] == client_id)
    return row["records_count"], row["total_paid"]


# ─── Archive/Restore endpoints (Task 11, #207 §2/§4.2/§14) ────────────────────


class TestArchiveRestoreEndpoints:
    """POST /api/v1/clients/{id}/archive + POST /{id}/restore — Task 11 (#207 §2/§14).

    Both endpoints return HTTP 200 with the re-fetched body (``archived``
    computed from ``is_active``). Idempotent. ``?status=archived`` lists
    archived rows after ``POST /archive``.
    """

    ENTITY_PATH = "/api/v1/clients"
    NOT_FOUND_CODE = "CLIENT_NOT_FOUND"

    def test_archive_returns_200_with_archived_true_and_db_is_active_false(
        self, api_client, create_client
    ) -> None:
        client = create_client()

        resp = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        assert resp.status_code == 200, f"archive failed: {resp.text}"
        body = resp.json()
        assert body["id"] == client["id"]
        assert body["archived"] is True
        rows = query_db(f"SELECT is_active FROM clients WHERE id='{client['id']}'")
        assert rows[0]["is_active"] == 0

    def test_restore_returns_200_with_archived_false_and_db_is_active_true(
        self, api_client, create_client
    ) -> None:
        client = create_client()
        api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        resp = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/restore")

        assert resp.status_code == 200, f"restore failed: {resp.text}"
        body = resp.json()
        assert body["archived"] is False
        rows = query_db(f"SELECT is_active FROM clients WHERE id='{client['id']}'")
        assert rows[0]["is_active"] == 1

    def test_archive_nonexistent_returns_404(self, api_client) -> None:
        resp = api_client.post(f"{self.ENTITY_PATH}/nonexistent-id/archive")
        assert resp.status_code == 404
        assert resp.json()["detail"]["code"] == self.NOT_FOUND_CODE

    def test_restore_nonexistent_returns_404(self, api_client) -> None:
        resp = api_client.post(f"{self.ENTITY_PATH}/nonexistent-id/restore")
        assert resp.status_code == 404
        assert resp.json()["detail"]["code"] == self.NOT_FOUND_CODE

    def test_archive_already_archived_is_idempotent_200(
        self, api_client, create_client
    ) -> None:
        client = create_client()
        first = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")
        assert first.status_code == 200

        second = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        assert second.status_code == 200
        assert second.json()["archived"] is True

    def test_restore_already_active_is_idempotent_200(
        self, api_client, create_client
    ) -> None:
        client = create_client()  # starts active

        resp = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/restore")

        assert resp.status_code == 200
        assert resp.json()["archived"] is False

    def test_status_archived_returns_archived_row_after_archive_endpoint(
        self, api_client, create_client
    ) -> None:
        client = create_client()
        api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        archived_list = api_client.get(f"{self.ENTITY_PATH}?status=archived").json()
        active_list = api_client.get(f"{self.ENTITY_PATH}?status=active").json()

        archived_ids = [c["id"] for c in archived_list["items"]]
        active_ids = [c["id"] for c in active_list["items"]]
        assert client["id"] in archived_ids
        assert client["id"] not in active_ids


class TestArchiveRestoreNoUserCascade:
    """Non-master entities MUST NOT touch the users table on archive/restore (#207 §4.2).

    Only Master cascades. Client has no link to the users table — verify by
    creating a user (is_active=true) then asserting users.is_active is
    unchanged after archive/restore.
    """

    ENTITY_PATH = "/api/v1/clients"

    def test_archive_does_not_modify_users_is_active(
        self, api_client, create_client, _user
    ) -> None:
        client = create_client()

        resp = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        assert resp.status_code == 200
        rows = query_db(f"SELECT is_active FROM users WHERE id='{_user['id']}'")
        assert rows[0]["is_active"] == 1

    def test_restore_does_not_modify_users_is_active(
        self, api_client, create_client, _user
    ) -> None:
        client = create_client()
        api_client.post(f"{self.ENTITY_PATH}/{client['id']}/archive")

        resp = api_client.post(f"{self.ENTITY_PATH}/{client['id']}/restore")

        assert resp.status_code == 200
        rows = query_db(f"SELECT is_active FROM users WHERE id='{_user['id']}'")
        assert rows[0]["is_active"] == 1


class TestClientsCrud:
    """Search-by-phone and scoped client-visitors sub-routes for /api/clients."""

    def test_get_client_by_phone_found(self, api_client) -> None:
        """GET /api/v1/clients/get?phone=... returns the matching client."""
        # Create a client
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        assert create_resp.status_code == 201

        # Lookup by phone
        response = api_client.get(
            "/api/v1/clients/get", params={"phone": "+79991234567"}
        )
        assert response.status_code == 200
        body = response.json()
        assert body["phone"] == "+79991234567"
        assert body["name"] == "John Smith"
        assert body["email"] == "john@example.com"
        assert body["channel"] == "telegram"
        assert "id" in body
        # #207 §3.1: `archived` is the inverted serialized field; `is_active`
        # itself is Field(exclude=True) and never in the JSON body.
        assert body["archived"] is False

    def test_get_client_by_phone_not_found(self, api_client) -> None:
        """GET /api/v1/clients/get?phone=... returns 404 for unknown phone."""
        response = api_client.get(
            "/api/v1/clients/get", params={"phone": "+00000000000"}
        )
        assert response.status_code == 404

    def test_get_client_by_phone_excludes_inactive(self, api_client) -> None:
        """GET /api/v1/clients/get?phone=... returns 404 for soft-deleted client."""
        # Create then soft-delete
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]
        # GH #345: bare DELETE is 422 — the clean commit declares its state.
        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client_id}", json={"expected": {}},
        )
        assert resp.status_code == 204, resp.text

        # Lookup should not find the deleted client
        response = api_client.get(
            "/api/v1/clients/get", params={"phone": "+79991234567"}
        )
        assert response.status_code == 404

    def test_list_visitors_for_client(self, api_client) -> None:
        """GET /api/clients/{id}/visitors returns visitors for that client."""
        # Create a client
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]

        # Create a visitor for this client
        visitor_payload = {
            "client_id": client_id,
            "name": "Alice Smith",
            "age": 30,
        }
        api_client.post("/api/v1/visitors", json=visitor_payload)

        # List visitors for this client
        response = api_client.get(f"/api/v1/clients/{client_id}/visitors")
        assert response.status_code == 200
        visitors = response.json()
        assert isinstance(visitors, list)
        assert len(visitors) == 1
        assert visitors[0]["name"] == "Alice Smith"
        assert visitors[0]["age"] == 30

    def test_list_visitors_for_nonexistent_client(self, api_client) -> None:
        """GET /api/clients/{id}/visitors returns empty list for nonexistent client."""
        response = api_client.get("/api/v1/clients/nonexistent-id/visitors")
        assert response.status_code == 200
        assert response.json() == []


# ─── Create Edge Cases ────────────────────────────────────────────────────────


class TestClientCreateEdgeCases:
    """Edge cases for POST /api/v1/clients."""

    def test_create_client_with_empty_body(self, api_client) -> None:
        """POST with empty body creates client with all null fields."""
        resp = api_client.post("/api/v1/clients", json={})
        assert resp.status_code == 201
        body = resp.json()
        assert body["name"] is None
        assert body["phone"] is None
        assert body["email"] is None
        assert body["channel"] is None
        # #207 §3.1: `archived` (inverted) — active by default.
        assert body["archived"] is False

    def test_create_client_with_only_name(self, api_client) -> None:
        """POST with only name creates client."""
        resp = api_client.post("/api/v1/clients", json={"name": "Solo"})
        assert resp.status_code == 201
        body = resp.json()
        assert body["name"] == "Solo"
        assert body["phone"] is None

    def test_create_client_with_only_phone(self, api_client) -> None:
        """POST with only phone creates client."""
        resp = api_client.post("/api/v1/clients", json={"phone": "+79990001111"})
        assert resp.status_code == 201
        body = resp.json()
        assert body["phone"] == "+79990001111"
        assert body["name"] is None

    def test_create_client_all_channels(self, api_client) -> None:
        """POST with each valid channel value succeeds."""
        for channel in ("telegram", "max", "whatsapp"):
            resp = api_client.post(
                "/api/v1/clients",
                json={"name": f"Ch {channel}", "channel": channel},
            )
            assert resp.status_code == 201, f"Channel '{channel}' rejected: {resp.text}"
            assert resp.json()["channel"] == channel

    def test_create_client_invalid_channel_returns_422(self, api_client) -> None:
        """POST with invalid channel returns 422."""
        resp = api_client.post(
            "/api/v1/clients",
            json={"name": "Bad", "channel": "instagram"},
        )
        assert resp.status_code == 422

    def test_create_client_null_channel_explicit(self, api_client) -> None:
        """POST with explicit null channel creates client with null channel."""
        resp = api_client.post(
            "/api/v1/clients",
            json={"name": "Null Ch", "channel": None},
        )
        assert resp.status_code == 201
        assert resp.json()["channel"] is None

    def test_create_client_response_has_all_fields(self, api_client) -> None:
        """POST response contains id, created_at, updated_at, archived (#207 §3.1)."""
        resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        body = resp.json()
        assert isinstance(body["id"], str)
        assert len(body["id"]) > 0
        assert "created_at" in body
        assert "updated_at" in body
        # #207 §3.1: `archived` (inverted is_active) — active by default.
        assert body["archived"] is False

    def test_create_two_clients_different_ids(self, api_client) -> None:
        """Two created clients have different IDs."""
        r1 = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        r2 = api_client.post(
            "/api/v1/clients",
            json={**CLIENT_PAYLOAD, "phone": "+79999999999"},
        )
        assert r1.json()["id"] != r2.json()["id"]


# ─── PATCH Edge Cases ─────────────────────────────────────────────────────────


class TestPatchClientEdgeCases:
    """Edge cases for PATCH /api/v1/clients/{id}."""

    def test_patch_invalid_channel_returns_422(self, api_client) -> None:
        """PATCH with invalid channel value returns 422."""
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]

        resp = api_client.patch(
            f"/api/v1/clients/{client_id}", json={"channel": "instagram"}
        )
        assert resp.status_code == 422


# ─── PUT Edge Cases ───────────────────────────────────────────────────────────


class TestPutClientEdgeCases:
    """Edge cases for PUT /api/v1/clients/{id}."""

    def test_put_sets_all_nullable_to_null(self, api_client, create_record) -> None:
        """PUT with explicit null in all 4 fields = deliberate data wipe (GH #201
        canonical pin): personal fields become NULL; payments/stats by client_id
        joins stay intact."""
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]
        record = create_record(client_id=client_id)
        api_client.post("/api/v1/payments", json={
            "record_id": record["id"], "amount": 1500, "method": "cash",
        })
        stats_before = _client_stats(api_client, client_id)

        # #207 §3.2: is_active removed from ClientUpdate — PUT body is now the
        # 4 personal keys only (is_active would 422 via extra="forbid").
        resp = api_client.put(f"/api/v1/clients/{client_id}", json={
            "name": None,
            "phone": None,
            "email": None,
            "channel": None,
        })
        assert resp.status_code == 200
        body = resp.json()
        assert body["name"] is None
        assert body["phone"] is None
        assert body["email"] is None
        assert body["channel"] is None
        # stats intact: records_count/total_paid unchanged after the wipe
        assert _client_stats(api_client, client_id) == stats_before

    def test_put_invalid_channel_returns_422(self, api_client) -> None:
        """PUT with invalid channel returns 422."""
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]

        resp = api_client.put(f"/api/v1/clients/{client_id}", json={
            **CLIENT_PAYLOAD,
            "channel": "invalid_channel",
        })
        assert resp.status_code == 422

    def test_put_empty_body_returns_422(self, api_client) -> None:
        """PUT {} → 422 (GH #201): all 4 keys required — silent full-wipe impossible."""
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]
        resp = api_client.put(f"/api/v1/clients/{client_id}", json={})
        assert resp.status_code == 422

    def test_put_is_active_only_returns_422(self, api_client) -> None:
        """PUT {is_active} only → 422: personal keys are required, AND a stray
        is_active is itself rejected post-#207 (#178 closed). Either reason
        fires before the body reaches the service."""
        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]
        resp = api_client.put(f"/api/v1/clients/{client_id}", json={"is_active": True})
        assert resp.status_code == 422


# ─── Search Edge Cases ────────────────────────────────────────────────────────


class TestSearchClientEdgeCases:
    """Edge cases for GET /api/v1/clients/get."""

    def test_search_is_case_insensitive(self, api_client) -> None:
        """Phone lookup matches regardless of case."""
        api_client.post(
            "/api/v1/clients",
            json={"name": "CaseTest", "phone": "+79998887766"},
        )
        resp = api_client.get(
            "/api/v1/clients/get", params={"phone": "+79998887766"}
        )
        assert resp.status_code == 200
        assert resp.json()["phone"] == "+79998887766"

    def test_search_missing_phone_param_returns_422(self, api_client) -> None:
        """GET /get without phone param returns 422."""
        resp = api_client.get("/api/v1/clients/get")
        assert resp.status_code == 422

    def test_search_short_phone_returns_422(self, api_client) -> None:
        """GET /get with phone < 3 chars returns 422 (min_length=3)."""
        resp = api_client.get("/api/v1/clients/get", params={"phone": "ab"})
        assert resp.status_code == 422


# ─── Phone Search active-only regression (spec §5.5, #195) ────────────────────


class TestPhoneSearchActiveOnlyRegression:
    """Lock spec §5.5: GET /api/v1/clients/get?phone=X must always be
    active-only — archived clients must NEVER surface via phone lookup.

    This is a regression guard for the #195 archive-status refactor: although
    the list filter gained a `status=all` mode, the phone lookup endpoint
    is required to keep excluding soft-deleted clients.
    """

    def test_archived_client_phone_search_returns_404(
        self, api_client, create_client
    ) -> None:
        """Archive a client with a known phone → lookup must 404."""
        client = create_client(phone="+79990009988", name="To Archive")
        # GH #345: bare DELETE is 422 — the clean commit declares its state.
        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client['id']}", json={"expected": {}},
        )
        assert resp.status_code == 204, resp.text

        resp = api_client.get(
            "/api/v1/clients/get", params={"phone": "+79990009988"}
        )
        assert resp.status_code == 404

    def test_active_client_phone_search_returns_200(
        self, api_client, create_client
    ) -> None:
        """Active client with the same phone number stays findable."""
        client = create_client(phone="+79990008877", name="Stays Active")

        resp = api_client.get(
            "/api/v1/clients/get", params={"phone": "+79990008877"}
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["id"] == client["id"]
        # #207 §3.1: serialized `archived` (inverted); active row → False.
        assert body["archived"] is False

    def test_archived_excluded_even_if_partner_active(
        self, api_client, create_client
    ) -> None:
        """Two clients share a phone; the archived one is never returned.

        Post-#207 the archive state is set via the dedicated ``POST /archive``
        endpoint (Task 11) — DELETE is now hard and would just remove the
        row. Both states produce the same observable behavior for phone lookup
        (archived/deleted partner never surfaces); using archive keeps the
        test's stated premise (one partner archived, not deleted) honest.
        """
        shared = "+79990007766"
        active_client = create_client(phone=shared, name="Active Sharer")
        archived_client = create_client(phone=shared, name="Archived Sharer")
        # #207 §2/§10: archive lifecycle via dedicated endpoint, NOT DELETE.
        archive_resp = api_client.post(f"/api/v1/clients/{archived_client['id']}/archive")
        assert archive_resp.status_code == 200
        assert archive_resp.json()["archived"] is True

        resp = api_client.get(
            "/api/v1/clients/get", params={"phone": shared}
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["id"] == active_client["id"]
        assert body["archived"] is False


# ─── Response Contract ────────────────────────────────────────────────────────


class TestClientResponseContract:
    """Verify API responses match the serialized Pydantic schemas.

    #207 §3.1: ``ClientResponse.is_active: bool = Field(..., exclude=True)`` is a
    REQUIRED input field but NEVER serialized to JSON. The API emits ``archived``
    (a ``@computed_field`` absent from ``model_fields``). ``model_validate(body)``
    therefore raises (the body lacks the required ``is_active``), and the
    generic ``_assert_exact_response_keys`` would miss ``archived`` while
    expecting ``is_active``. The wire-shape contract is the SERIALIZED field
    set (via ``_serialized_keys`` from ``tests.generic_contract``).
    """

    def test_single_client_response_validates(self, api_client) -> None:
        """GET /api/v1/clients/{id} body has exactly the serialized
        ClientResponse keys — locks the contract without ``model_validate``."""
        from src.schemas.client import ClientResponse

        create_resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        client_id = create_resp.json()["id"]

        resp = api_client.get(f"/api/v1/clients/{client_id}")
        body = resp.json()
        assert set(body.keys()) == _serialized_keys(ClientResponse), (
            f"single GET body keys mismatch serialized ClientResponse: "
            f"missing={_serialized_keys(ClientResponse) - set(body.keys())}, "
            f"extra={set(body.keys()) - _serialized_keys(ClientResponse)}"
        )
        assert body["id"] == client_id

    def test_list_client_items_validate(self, api_client) -> None:
        """Each GET /api/v1/clients item has exactly the serialized ClientViewResponse keys."""
        from src.schemas.client import ClientViewResponse

        api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)

        resp = api_client.get("/api/v1/clients")
        expected = _serialized_keys(ClientViewResponse)
        for item in resp.json()["items"]:
            assert set(item.keys()) == expected, (
                f"list item keys mismatch serialized ClientViewResponse: "
                f"missing={expected - set(item.keys())}, "
                f"extra={set(item.keys()) - expected}"
            )

    def test_create_response_validates(self, api_client) -> None:
        """POST response body has exactly the serialized ClientResponse keys."""
        from src.schemas.client import ClientResponse

        resp = api_client.post("/api/v1/clients", json=CLIENT_PAYLOAD)
        body = resp.json()
        assert set(body.keys()) == _serialized_keys(ClientResponse), (
            f"POST body keys mismatch serialized ClientResponse: "
            f"missing={_serialized_keys(ClientResponse) - set(body.keys())}, "
            f"extra={set(body.keys()) - _serialized_keys(ClientResponse)}"
        )
        assert body["name"] == "John Smith"


# ─── Channel Tolerance (Issue #60) ─────────────────────────────────────────


class TestClientChannelTolerance:
    """Issue #60: GET /api/v1/clients must tolerate any channel value in DB.

    Channel enum has telegram/max/whatsapp, but DB has instagram/vk/website.
    Response schema must accept any string from DB.
    """

    def test_get_clients_with_unknown_channel_returns_200(self, api_client) -> None:
        """Insert client with channel='instagram' via SQL, GET must return 200."""
        import sqlite3
        import uuid as _uuid

        from tests.conftest import _db_file

        client_id = str(_uuid.uuid4())
        # Bypass API validation by inserting directly via SQL
        # (DB column is String(50), so any value is accepted at DB level)
        conn = sqlite3.connect(_db_file.name)
        conn.execute(
            "INSERT INTO clients (id, name, phone, email, channel, "
            "created_at, updated_at, is_active) VALUES "
            "(?, 'Instagram User', '+79990000001', NULL, 'instagram', "
            "datetime('now'), datetime('now'), 1)",
            (client_id,),
        )
        conn.commit()
        conn.close()

        resp = api_client.get("/api/v1/clients")
        assert resp.status_code == 200, f"GET failed: {resp.text}"
        body = resp.json()
        # Find the client with the unknown channel
        matching = [c for c in body["items"] if c["id"] == client_id]
        assert len(matching) == 1
        assert matching[0]["channel"] == "instagram"

    def test_post_client_with_unknown_channel_returns_422(self, api_client) -> None:
        """POST must still REJECT unknown channel — input schema keeps enum."""
        import uuid as _uuid

        resp = api_client.post(
            "/api/v1/clients",
            json={
                "name": "Bad Channel",
                "phone": f"+7999{_uuid.uuid4().hex[:7]}",
                "channel": "instagram",
            },
        )
        assert resp.status_code == 422, (
            f"Expected 422 for unknown channel, got {resp.status_code}: {resp.text}"
        )


# ─── Unified DELETE route (Tasks 9 + 10 of #207) ──────────────────────────────


def _link_client_tag(api_client, client_id: str, tag_name: str | None = None) -> str:
    """Insert a ``client_tags`` join row directly via SQL and return the tag id.

    The clients API does not expose tag linking on create/update, so we go via
    ``query_db`` to seed the auto-cascade dep (FK-ON-safe: both ids exist).
    """
    tag_name = tag_name or f"ct-{client_id[:8]}"
    tag_id = api_client.post("/api/v1/tags", json={"title": tag_name}).json()["id"]
    query_db(
        f"INSERT INTO client_tags (client_id, tag_id) "
        f"VALUES ('{client_id}', '{tag_id}')"
    )
    return tag_id


class TestDeleteUnifiedRoute:
    """DELETE /api/v1/clients/{id} — the unified deferred-delete contract
    (GH #345 §4.1, one-to-one mirror of the tags/records/staff family).

    Modes (spec §4.1):
      * ``?dry_run=true`` — PURE preview: existence probe → missing → 404;
        ``collect_dependencies`` → empty → 204 WITHOUT deleting; non-empty
        → 409 + dependency tree. Never modifies rows; combined with a
        ``resolutions`` body → 422 ``dry_run_with_resolutions_forbidden``
        (checked before the probe).
      * No body, no flag → 422 ``expected_state_required`` — the legacy
        bare-DELETE (execute-if-clean / silent dry-run) is REMOVED (S6).
      * Body ``{resolutions?, expected}`` — the deferred-delete commit
        (S1): the ROUTE is transport only (spec §4.5) — the subset
        verification AND execution live INSIDE the ``delete_client``
        scenario's ``@transactional`` transaction (the
        ``delete_record``/``delete_staff`` mirror).

    Domain matrix (spec §4.4): Client is the ONLY entity with a
    resolvable commit — records (nullify) + visitors (cascade) are the
    two NON-auto deps (the ``expected`` source); client_tags/photos are
    AUTO (exempt from the check). The visitors node carries
    ``cascade_preview`` (visits count).
    """

    # ── helpers ────────────────────────────────────────────────────────────

    @staticmethod
    def _dry_run(api_client, client_id: str):
        return api_client.request(
            "DELETE", f"/api/v1/clients/{client_id}", params={"dry_run": "true"},
        )

    @staticmethod
    def _expected_from_tree(tree: list[dict]) -> dict[str, list[str]]:
        """The frontend's ``expected`` builder (spec §4.2): id-sets of the
        NON-auto nodes' FULL ``items`` arrays (auto nodes are exempt)."""
        return {
            d["entity"]: [item["id"] for item in d["items"]]
            for d in tree
            if d["auto"] is False
        }

    # ── bare DELETE (no flag, no body) → 422 expected_state_required ───────

    def test_bare_delete_clean_client_returns_422_row_alive(
        self, api_client, create_client
    ) -> None:
        """S6: bare DELETE executes nowhere — even a clean client refuses."""
        client = create_client()

        resp = api_client.delete(f"/api/v1/clients/{client['id']}")

        assert resp.status_code == 422
        assert resp.json()["detail"] == "expected_state_required"
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    def test_bare_delete_client_with_deps_returns_422_row_alive(
        self, api_client, create_record
    ) -> None:
        """S6: bare DELETE on an occupied client → 422 (form check first)."""
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]

        resp = api_client.delete(f"/api/v1/clients/{client_id}")

        assert resp.status_code == 422
        assert resp.json()["detail"] == "expected_state_required"
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_bare_delete_unknown_id_returns_422_before_404(
        self, api_client
    ) -> None:
        """S6: form check precedes the probe — 422, not 404."""
        resp = api_client.delete("/api/v1/clients/nonexistent-client-id")
        assert resp.status_code == 422
        assert resp.json()["detail"] == "expected_state_required"

    def test_delete_resolutions_body_without_expected_returns_422(
        self, api_client, create_record
    ) -> None:
        """S6: resolutions-only body is the rejected legacy shape."""
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={"resolutions": {"records": "nullify", "visitors": "cascade"}},
        )

        assert resp.status_code == 422
        assert resp.json()["detail"] == "expected_state_required"
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_delete_unknown_keys_body_without_expected_returns_422(
        self, api_client, create_client
    ) -> None:
        """S6: unknown-keys-only body has no ``expected`` — same 422."""
        client = create_client()

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client['id']}",
            json={"bogus_key": "whatever"},
        )

        assert resp.status_code == 422
        assert resp.json()["detail"] == "expected_state_required"
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    # ── ?dry_run=true — pure preview (never modifies rows) ─────────────────

    def test_dry_run_client_with_deps_returns_409_tree_row_alive(
        self, api_client, create_record
    ) -> None:
        """S6: dry-run on an occupied client → 409 ``has_dependencies``.

        The tree carries the counters, the ``cascade_preview`` for
        visitors (visits count only — payments are record-scoped and
        survive the records nullify), and the ``items`` of the two
        non-auto nodes (the ``expected`` source, GH #345 §4.2/§4.3).
        """
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]
        _link_client_tag(api_client, client_id, tag_name=f"ct-{client_id[:8]}")

        resp = self._dry_run(api_client, client_id)

        assert resp.status_code == 409
        body = resp.json()
        assert body["detail"] == "has_dependencies"
        deps = {d["entity"]: d for d in body["dependencies"]}
        assert deps["records"]["count"] == 1
        assert deps["records"]["allowed_actions"] == ["nullify"]
        assert deps["records"]["auto"] is False
        assert len(deps["records"]["items"]) == 1
        assert deps["visitors"]["count"] == 1
        assert deps["visitors"]["allowed_actions"] == ["cascade"]
        assert deps["visitors"]["auto"] is False
        assert len(deps["visitors"]["items"]) == 1
        assert deps["visitors"]["cascade_preview"] == {"visits": 1}
        assert deps["client_tags"]["count"] == 1
        assert deps["client_tags"]["allowed_actions"] == ["cascade"]
        assert deps["client_tags"]["auto"] is True
        # Row untouched.
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_dry_run_clean_client_returns_204_and_row_alive(
        self, api_client, create_client
    ) -> None:
        """S2(а)-mirror: dry-run on a clean client → 204 WITHOUT deleting."""
        client = create_client()

        resp = self._dry_run(api_client, client["id"])

        assert resp.status_code == 204
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    def test_dry_run_unknown_client_returns_404(self, api_client) -> None:
        """S6: dry-run probes existence — missing client → 404."""
        resp = self._dry_run(api_client, "nonexistent-client-id")
        assert resp.status_code == 404
        assert resp.json()["detail"]["code"] == "CLIENT_NOT_FOUND"

    def test_dry_run_with_resolutions_body_returns_422(
        self, api_client, create_client
    ) -> None:
        """S6: dry_run + resolutions → 422; combo checked before the probe."""
        client = create_client()

        for client_id in (client["id"], "nonexistent-client-id"):
            resp = api_client.request(
                "DELETE",
                f"/api/v1/clients/{client_id}",
                params={"dry_run": "true"},
                json={"resolutions": {"records": "nullify"}},
            )
            assert resp.status_code == 422, f"{client_id}: {resp.text}"
            assert resp.json()["detail"] == "dry_run_with_resolutions_forbidden"

        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    def test_dry_run_with_expected_only_body_silently_ignored(
        self, api_client, create_client
    ) -> None:
        """Combinatorics: dry_run + expected-only body → preview proceeds."""
        client = create_client()

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client['id']}",
            params={"dry_run": "true"},
            json={"expected": {}},
        )

        assert resp.status_code == 204
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    # ── #611: the linked client account (clients.user_id) ──────────────────

    def test_dry_run_linked_client_account_returns_users_node(
        self, api_client, create_client
    ) -> None:
        """#611: the account linked via ``clients.user_id`` is a matrix
        dep — the staff.user_id mirror: auto-cascade, no user choice; the
        preview tree names it with count + the auto flag."""
        client = create_client()
        user_id = _insert_linked_client_user(client["id"], "+79995550201")

        resp = self._dry_run(api_client, client["id"])

        assert resp.status_code == 409
        body = resp.json()
        assert body["detail"] == "has_dependencies"
        users = next(d for d in body["dependencies"] if d["entity"] == "users")
        assert users["count"] == 1
        assert users["allowed_actions"] == ["cascade"]
        assert users["auto"] is True
        # Preview never modifies rows — the account and the card survive.
        assert query_db(f"SELECT id FROM users WHERE id='{user_id}'")
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    def test_commit_cascades_linked_client_account(
        self, api_client, create_client
    ) -> None:
        """#611: the hard delete takes the linked account with the card
        (the staff-edge mirror: card gone + account kept = orphan). The
        account's settings and live client session die FIRST — their FKs
        carry no ``ondelete`` and the test engine enforces PRAGMA
        foreign_keys=ON, so the cascade must be service-level."""
        client = create_client()
        user_id = _insert_linked_client_user(client["id"], "+79995550202")
        _insert_user_session(user_id)
        _insert_user_settings(user_id)

        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client['id']}", json={"expected": {}},
        )

        assert resp.status_code == 204, resp.text
        assert not query_db(f"SELECT id FROM clients WHERE id='{client['id']}'")
        assert not query_db(f"SELECT id FROM users WHERE id='{user_id}'")
        assert not query_db(f"SELECT token FROM sessions WHERE user_id='{user_id}'")
        assert not query_db(f"SELECT id FROM user_settings WHERE user_id='{user_id}'")

    # ── body commit: existence + expected id-set verification ──────────────

    def test_commit_unknown_client_with_body_returns_404(
        self, api_client
    ) -> None:
        """S6: nonexistent id WITH body → 404 (probe after the form)."""
        resp = api_client.request(
            "DELETE",
            "/api/v1/clients/nonexistent-client-id",
            json={"expected": {}},
        )
        assert resp.status_code == 404
        assert resp.json()["detail"]["code"] == "CLIENT_NOT_FOUND"

    def test_commit_clean_client_expected_empty_returns_204(
        self, api_client, create_client
    ) -> None:
        """Clean path — ``{expected: {}}`` → 204 hard delete."""
        client = create_client()

        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client['id']}", json={"expected": {}},
        )

        assert resp.status_code == 204
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 404

    def test_commit_resolutions_expected_executes_204(
        self, api_client, create_record
    ) -> None:
        """S1 (DoD): the resolvable commit — dry-run 409 tree → dialog →
        commit ``{resolutions, expected}`` (expected from the FULL tree
        items, spec §4.2) → 204; records nullified, visitors deleted.

        Outcome assertions per spec §6.S4 / §8 atomicity: ONE outer
        ``@transactional``; the VisitorService._delete_cascade reuses the
        SHARED session (no per-visitor commit).
        """
        # 1 record + 2 visits + 2 visitors (Alice, Bob) for one client.
        record = create_record(
            visits=[
                {"name": "Alice", "price": 3500, "status": "waiting"},
                {"name": "Bob", "price": 2500, "status": "waiting"},
            ]
        )
        client_id = record["client_id"]
        record_id = record["id"]
        # Capture visitor IDs.
        visitors = query_db(
            f"SELECT id FROM visitors WHERE client_id='{client_id}' ORDER BY id"
        )
        assert len(visitors) == 2
        alice_vid = visitors[0]["id"]
        bob_vid = visitors[1]["id"]
        # Capture visit IDs (one per visitor).
        alice_visit_id = query_db(
            f"SELECT id FROM visits WHERE visitor_id='{alice_vid}'"
        )[0]["id"]
        bob_visit_id = query_db(
            f"SELECT id FROM visits WHERE visitor_id='{bob_vid}'"
        )[0]["id"]
        # Payment on the record (record-scoped — survives the records nullify).
        apipayment = api_client.post(
            "/api/v1/payments",
            json={"record_id": record_id, "amount": 1000, "method": "cash"},
        )
        assert apipayment.status_code == 201
        payment_id = apipayment.json()["id"]
        # Tag link (auto-cascade).
        _link_client_tag(api_client, client_id, tag_name=f"ct-{client_id[:8]}")

        # The dialog-time preview → 409 + tree.
        preview = self._dry_run(api_client, client_id)
        assert preview.status_code == 409
        expected = self._expected_from_tree(preview.json()["dependencies"])
        assert set(expected) == {"records", "visitors"}
        assert expected["records"] == [record_id]
        assert set(expected["visitors"]) == {alice_vid, bob_vid}

        # Confirm → commit {resolutions, expected} → 204.
        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": expected,
            },
        )
        assert resp.status_code == 204

        # S1/S4 outcome assertions:
        # records survive with client_id=NULL (nullify).
        rec_rows = query_db(
            f"SELECT client_id FROM records WHERE id='{record_id}'"
        )
        assert len(rec_rows) == 1
        assert rec_rows[0]["client_id"] is None
        # payments survive (record-scoped — NOT part of visitors cascade).
        pay_rows = query_db(f"SELECT * FROM payments WHERE id='{payment_id}'")
        assert len(pay_rows) == 1
        # visitors + visits + visitor_tags + client_tags gone.
        assert query_db(f"SELECT * FROM visitors WHERE id='{alice_vid}'") == []
        assert query_db(f"SELECT * FROM visitors WHERE id='{bob_vid}'") == []
        assert query_db(f"SELECT * FROM visits WHERE id='{alice_visit_id}'") == []
        assert query_db(f"SELECT * FROM visits WHERE id='{bob_visit_id}'") == []
        assert query_db(
            f"SELECT * FROM visitor_tags WHERE visitor_id IN ('{alice_vid}','{bob_vid}')"
        ) == []
        assert query_db(
            f"SELECT * FROM client_tags WHERE client_id='{client_id}'"
        ) == []
        # client row physically gone.
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 404

    def test_commit_appeared_record_returns_409_stale(
        self, api_client, create_record
    ) -> None:
        """S5 (DoD race): a record that APPEARED after the dialog window →
        409 ``stale_dependencies`` — the subset check inside the scenario
        transaction catches the race; the client AND the racing record
        stay alive.
        """
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]

        # The dialog-time preview → expected built from the full tree.
        preview = self._dry_run(api_client, client_id)
        assert preview.status_code == 409
        expected = self._expected_from_tree(preview.json()["dependencies"])

        # Mid-window race: a NEW record lands on the same client via the API
        # (its booking flow also creates a visitor — both non-auto id-sets
        # drift, records is the asserted one).
        racing = create_record(client_id=client_id)
        assert racing["id"] != record["id"]

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": expected,
            },
        )

        assert resp.status_code == 409, resp.text
        body = resp.json()
        assert body["detail"] == "stale_dependencies"
        deps = {d["entity"]: d for d in body["dependencies"]}
        assert deps["records"]["count"] == 2
        # Nothing deleted — client AND the racing record alive.
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200
        assert query_db(f"SELECT * FROM records WHERE id='{racing['id']}'")

    def test_commit_disappeared_record_subset_passes_204(
        self, api_client, create_record
    ) -> None:
        """S5 (reverse race): a confirmed dependency that disappeared
        mid-window does NOT block — subset semantics; the commit proceeds
        (the stale expected is a superset, which is allowed)."""
        record1 = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record1["client_id"]
        record2 = create_record(client_id=client_id)  # 2 records at dialog time

        preview = self._dry_run(api_client, client_id)
        assert preview.status_code == 409
        expected = self._expected_from_tree(preview.json()["dependencies"])
        assert len(expected["records"]) == 2

        # record2 dies mid-window via its own deferred-delete commit
        # (1 visit — the expected state of THAT commit).
        act_resp = api_client.request(
            "DELETE",
            f"/api/v1/records/{record2['id']}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {"visits": [record2["visits"][0]["id"]]},
            },
        )
        assert act_resp.status_code == 204, act_resp.text

        # The client commit with the ORIGINAL (now supersized) expected → 204.
        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": expected,
            },
        )

        assert resp.status_code == 204, resp.text
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 404
        # record1 survived the nullify; record2 was already gone.
        rec1 = query_db(f"SELECT client_id FROM records WHERE id='{record1['id']}'")
        assert rec1[0]["client_id"] is None
        assert query_db(f"SELECT * FROM records WHERE id='{record2['id']}'") == []

    def test_commit_swapped_record_id_returns_409(
        self, api_client, create_record
    ) -> None:
        """S5 rev6: a ghost id at an unchanged counter → 409 (id-sets, not
        counters — the swap is caught)."""
        record1 = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record1["client_id"]

        preview = self._dry_run(api_client, client_id)
        expected = self._expected_from_tree(preview.json()["dependencies"])

        # Swap: the confirmed record dies, another lands on the same client.
        act_resp = api_client.request(
            "DELETE",
            f"/api/v1/records/{record1['id']}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {"visits": [record1["visits"][0]["id"]]},
            },
        )
        assert act_resp.status_code == 204
        swapped = create_record(client_id=client_id)
        assert swapped["id"] != record1["id"]

        # Commit with the STALE confirmed id-set (record1's id) → 409.
        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": expected,
            },
        )

        assert resp.status_code == 409
        assert resp.json()["detail"] == "stale_dependencies"
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_commit_stale_beats_validation_returns_409_not_422(
        self, api_client, create_record
    ) -> None:
        """Order pin (#285 D7 mirror): a stale expected → 409 even when the
        resolutions branch would also 422 (``records: "cascade"`` is an
        invalid action)."""
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "cascade", "visitors": "cascade"},
                "expected": {},  # stale: deps exist on the server
            },
        )

        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"] == "stale_dependencies"
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_commit_confirmed_wrong_action_returns_422(
        self, api_client, create_record
    ) -> None:
        """§6 rule 1 with a CONFIRMED expected: ``records: "cascade"``
        (records only allows nullify) → 422 from the resolutions
        validation inside the scenario."""
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]
        preview = self._dry_run(api_client, client_id)
        expected = self._expected_from_tree(preview.json()["dependencies"])

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "cascade", "visitors": "cascade"},
                "expected": expected,
            },
        )

        assert resp.status_code == 422
        # Row untouched.
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_commit_confirmed_missing_dep_resolution_returns_422(
        self, api_client, create_record
    ) -> None:
        """§6 rule 2 with a CONFIRMED expected: body omits ``visitors``
        (a required non-auto dep) → 422."""
        record = create_record(
            visits=[{"name": "Alice", "price": 3500, "status": "waiting"}]
        )
        client_id = record["client_id"]
        preview = self._dry_run(api_client, client_id)
        expected = self._expected_from_tree(preview.json()["dependencies"])

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client_id}",
            json={
                "resolutions": {"records": "nullify"},  # no visitors resolution
                "expected": expected,
            },
        )

        assert resp.status_code == 422
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200

    def test_commit_unknown_body_keys_silently_ignored(
        self, api_client, create_client
    ) -> None:
        """S6: unknown body keys (with ``expected`` present) ignored → 204."""
        client = create_client()

        resp = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client['id']}",
            json={"expected": {}, "bogus_key": "whatever"},
        )

        assert resp.status_code == 204, resp.text
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 404

    def test_commit_expected_carries_all_ids_beyond_ten(
        self, api_client, create_activity, create_client
    ) -> None:
        """>10 items pin (spec §4.2): ``expected`` carries ALL ids of the
        dependency tree, not the rendered top-10 rows — and the preview
        tree itself lists all items (payload is not truncated).

        12 records on one client; a commit confirming only the first 10
        id-sets → 409 ``stale_dependencies`` (ids 11–12 appeared from the
        check's point of view — mid-window race semantics).
        """
        client = create_client()
        activity = create_activity(capacity=50)
        record_ids = []
        for i in range(12):
            resp = api_client.post(
                "/api/v1/records",
                json={
                    "activity_id": activity["id"],
                    "client_id": client["id"],
                    "comment": f"bulk-{i}",
                    "visits": [{"name": f"Гость{i}", "price": 1000, "status": "waiting"}],
                },
            )
            assert resp.status_code == 201, resp.text
            record_ids.append(resp.json()["id"])

        # The preview tree carries ALL 12 items (no top-10 truncation).
        preview = self._dry_run(api_client, client["id"])
        assert preview.status_code == 409
        tree = {d["entity"]: d for d in preview.json()["dependencies"]}
        assert len(tree["records"]["items"]) == 12
        assert len(tree["visitors"]["items"]) == 12

        # Confirm only the first 10 records (ALL visitors — the pin is the
        # records node) → the remaining 2 are "new" → 409.
        partial = api_client.request(
            "DELETE",
            f"/api/v1/clients/{client['id']}",
            json={
                "resolutions": {"records": "nullify", "visitors": "cascade"},
                "expected": {
                    "records": record_ids[:10],
                    "visitors": [i["id"] for i in tree["visitors"]["items"]],
                },
            },
        )
        assert partial.status_code == 409, partial.text
        assert partial.json()["detail"] == "stale_dependencies"
        assert api_client.get(f"/api/v1/clients/{client['id']}").status_code == 200

    def test_commit_cascade_failure_rolls_back_atomically(
        self, api_client, create_record, monkeypatch
    ) -> None:
        """§8 atomicity: mid-cascade failure (``_delete_cascade`` raise on
        2nd visitor) rolls back the WHOLE outer transaction — client still
        present, records still linked (NOT nullified), first visitor NOT
        deleted.

        NB: the api_client fixture uses the default ``raise_server_exceptions=
        True``, so the unhandled ``RuntimeError`` bubbles up to the test
        client (Starlette re-raises before FastAPI's
        ``exception_handler(Exception)`` can convert it to 500). We expect
        that exactly — the §8 contract is "rollback on mid-cascade
        failure"; the DB-level rollback observation is the important part.
        """
        record = create_record(
            visits=[
                {"name": "Alice", "price": 3500, "status": "waiting"},
                {"name": "Bob", "price": 2500, "status": "waiting"},
            ]
        )
        client_id = record["client_id"]
        record_id = record["id"]
        visitors = query_db(
            f"SELECT id FROM visitors WHERE client_id='{client_id}' ORDER BY id"
        )
        assert len(visitors) == 2
        preview = self._dry_run(api_client, client_id)
        expected = self._expected_from_tree(preview.json()["dependencies"])

        # Patch VisitorService singleton: 2nd _delete_cascade call raises.
        from src.services.visitor import get_visitor_service

        visitor_service = get_visitor_service()
        original = visitor_service._delete_cascade
        call_count = {"n": 0}

        async def patched(db_session, visitor_id):
            call_count["n"] += 1
            if call_count["n"] == 2:
                raise RuntimeError("mid-cascade simulated failure")
            return await original(db_session, visitor_id)

        monkeypatch.setattr(visitor_service, "_delete_cascade", patched)

        # The unhandled RuntimeError bubbles to the test client (above). The
        # outer ``@transactional`` in the scenario saw the raise, skipped its
        # commit, and ``get_db_session`` rolls back the session on exit —
        # leaving the DB state atomic (NO mid-loop commit).
        with pytest.raises(RuntimeError, match="mid-cascade"):
            api_client.request(
                "DELETE",
                f"/api/v1/clients/{client_id}",
                json={
                    "resolutions": {"records": "nullify", "visitors": "cascade"},
                    "expected": expected,
                },
            )

        # Atomicity: rollback restored client + records + BOTH visitors.
        # (If the loop had committed per-visitor, the 1st visitor would be
        # gone and the records would be NULL — §8 guards against that.)
        assert api_client.get(f"/api/v1/clients/{client_id}").status_code == 200
        rec = query_db(f"SELECT client_id FROM records WHERE id='{record_id}'")
        assert rec[0]["client_id"] == client_id  # NULL was rolled back.
        assert (
            len(query_db(f"SELECT * FROM visitors WHERE client_id='{client_id}'"))
            == 2
        )
        # The 1st-processed visitor survived the rollback (NO mid-loop commit).
        assert call_count["n"] == 2


# ─── ?phone= digits-mode filter (GH #221 Task 2, spec §4 / domain rules) ──────


class TestClientListPhoneFilter:
    """``?phone=`` on GET /api/v1/clients — GH #221 §4 digits-mode filter.

    Matching: the query and ``Client.phone`` both reduce to national digits
    (``memo_phone_national`` UDF; leading 7/8 dropped on 11-digit numbers);
    the reduced query must be a SUBSTRING of the reduced stored phone.
    Bounds live on the ``ClientListParams.phone`` FIELD: 4-15 digits after
    stripping non-digits, else 422 VALIDATION_ERROR (own bounds, independent
    of ``q``'s 2-100). ``q`` stays a literal substring — regression below.
    Predicate must hit BOTH the rows and count queries (honest ``total``).
    """

    def test_phone_matches_ru_and_masked_formats_excludes_by_and_null(
        self, api_client, create_client
    ) -> None:
        """Spec §3: `999123` matches both `+79991234567` and `8 999 123-45-67`
        (same national digits tail); BY-format and NULL-phone never match."""
        create_client(name="RuPlain", phone="+79991234567")
        create_client(name="RuMasked", phone="8 999 123-45-67")
        create_client(name="ByClient", phone="+375 29 123-45-67")
        create_client(name="NoPhone", phone=None)

        resp = api_client.get("/api/v1/clients", params={"phone": "999123"})
        assert resp.status_code == 200
        body = resp.json()
        assert sorted(c["name"] for c in body["items"]) == ["RuMasked", "RuPlain"]
        assert body["total"] == 2

    def test_phone_belarusian_prefix_query(self, api_client, create_client) -> None:
        """`37529` matches the BY client (12 digits — no 7/8 strip); the RU
        client does not contain that digit run."""
        create_client(name="ByClient", phone="+375 29 123-45-67")
        create_client(name="RuDecoy", phone="+79991230000")

        resp = api_client.get("/api/v1/clients", params={"phone": "37529"})
        body = resp.json()
        assert [c["name"] for c in body["items"]] == ["ByClient"]
        assert body["total"] == 1

    def test_phone_tail_substring_matches_full_number(
        self, api_client, create_client
    ) -> None:
        """Tail-of-number search: `4567` matches `+79991234567`."""
        create_client(name="TailProbe", phone="+79991234567")
        create_client(name="TailDecoy", phone="+79991230000")

        resp = api_client.get("/api/v1/clients", params={"phone": "4567"})
        body = resp.json()
        assert [c["name"] for c in body["items"]] == ["TailProbe"]
        assert body["total"] == 1

    def test_phone_query_side_leading_digit_stripped(
        self, api_client, create_client
    ) -> None:
        """Spec §3: an 11-digit query with leading 8 (or +7) reduces on the
        query side too → matches the stored `+79991234567`."""
        create_client(name="RuPlain", phone="+79991234567")
        create_client(name="RuDecoy", phone="+79991230000")

        for query in ("89991234567", "+79991234567"):
            resp = api_client.get("/api/v1/clients", params={"phone": query})
            assert resp.status_code == 200, f"phone={query!r}: {resp.text}"
            body = resp.json()
            assert [c["name"] for c in body["items"]] == ["RuPlain"], query

    def test_archived_client_hidden_by_default_visible_with_status_all(
        self, api_client, create_client
    ) -> None:
        """Spec §4: `phone` ANDs with `status` — archived matching row is
        excluded under the default active-only, included with status=all."""
        create_client(name="ArchActive", phone="+79991234567")
        gone = create_client(name="ArchGone", phone="+79991234599")
        assert (
            api_client.post(f"/api/v1/clients/{gone['id']}/archive").status_code == 200
        )

        resp = api_client.get("/api/v1/clients", params={"phone": "999123"})
        assert [c["name"] for c in resp.json()["items"]] == ["ArchActive"]

        resp = api_client.get(
            "/api/v1/clients", params={"phone": "999123", "status": "all"}
        )
        assert sorted(c["name"] for c in resp.json()["items"]) == [
            "ArchActive",
            "ArchGone",
        ]

    @pytest.mark.parametrize("phone", ["12", "9" * 16, "abc"])
    def test_phone_bounds_return_422(self, api_client, phone) -> None:
        """Spec §7: <4 digits, >15 digits, or empty-after-strip → 422
        VALIDATION_ERROR from the ClientListParams FIELD validator."""
        resp = api_client.get("/api/v1/clients", params={"phone": phone})
        assert resp.status_code == 422, (
            f"phone={phone!r} must 422, got {resp.status_code}: {resp.text}"
        )
        assert resp.json()["detail"]["code"] == "VALIDATION_ERROR"

    def test_phone_and_q_combine_as_and(self, api_client, create_client) -> None:
        """Spec §4: `phone` + `q` = AND (framework pass-through): only the
        client matching BOTH the digits filter and the literal q survives."""
        create_client(name="Alpha Probe", phone="+79991234567")  # phone ✓ q ✓
        create_client(name="Beta Probe", phone="+79991234599")  # phone ✓ q ✗
        create_client(name="Alpha Decoy", phone="+79997770000")  # phone ✗ q ✓

        resp = api_client.get(
            "/api/v1/clients", params={"phone": "999123", "q": "Alpha"}
        )
        body = resp.json()
        assert [c["name"] for c in body["items"]] == ["Alpha Probe"]
        assert body["total"] == 1

    def test_q_literal_substring_unchanged_regression(
        self, api_client, create_client
    ) -> None:
        """`q` stays LITERAL (byte-identical #212 behavior): `999123` matches
        the raw-stored `+79991234567` but NOT the masked `8 999 123-45-67`
        (spaces/dashes break the literal run) — unlike `?phone=`."""
        create_client(name="QPlain", phone="+79991234567")
        create_client(name="QMasked", phone="8 999 123-45-67")

        resp = api_client.get("/api/v1/clients", params={"q": "999123"})
        body = resp.json()
        assert [c["name"] for c in body["items"]] == ["QPlain"]
        assert body["total"] == 1

    def test_phone_filter_reflected_in_pagination_envelope(
        self, api_client, create_client
    ) -> None:
        """Envelope `{items, total, page, per_page}` reflects the phone filter:
        total = filtered count (count query carries the predicate), not page
        length and not the unfiltered row count."""
        for i in range(3):
            create_client(name=f"PageProbe {i}", phone=f"+7999123001{i}")
        create_client(name="PageDecoy", phone="+79997770000")

        resp = api_client.get(
            "/api/v1/clients", params={"phone": "999123", "per_page": 2}
        )
        body = resp.json()
        assert set(body.keys()) == {"items", "total", "page", "per_page"}
        assert len(body["items"]) == 2
        assert body["total"] == 3
        assert body["page"] == 1
        assert body["per_page"] == 2


# ─── Client list numeric stat filters: ge=0 bounds (GH #149, spec §2/§3) ──────

_STAT_FILTER_FIELDS = [
    "min_records",
    "max_records",
    "min_paid",
    "max_paid",
    "missed_from",
    "missed_to",
]


class TestClientListStatFilterBounds:
    """GH #149: numeric stat filters reject negatives (ge=0), accept zero."""

    @pytest.mark.parametrize("value", [-1, -42])
    @pytest.mark.parametrize("field", _STAT_FILTER_FIELDS)
    def test_negative_stat_filter_returns_422(self, api_client, field: str, value: int) -> None:
        """GET /clients with a negative stat filter → 422 (ge=0, spec §3.1)."""
        resp = api_client.get("/api/v1/clients", params={field: value})
        assert resp.status_code == 422

    @pytest.mark.parametrize("field", _STAT_FILTER_FIELDS)
    def test_zero_stat_filter_is_accepted(self, api_client, field: str) -> None:
        """GET /clients with a stat filter = 0 is a valid request (spec §3.2)."""
        resp = api_client.get("/api/v1/clients", params={field: 0})
        assert resp.status_code == 200

    def test_422_body_is_custom_handler_shape(self, api_client) -> None:
        """422 body comes from the custom RequestValidationError handler (spec §2)."""
        resp = api_client.get("/api/v1/clients", params={"min_records": -1})
        assert resp.status_code == 422
        body = resp.json()
        assert "code" in body["detail"]
        assert "message" in body["detail"]


# ─── GH #232 Task 2: ?id= set narrowing on the clients list (spec §3.1) ──────


class TestClientListIdFilter:
    """``GET /clients?id=X&id=Y`` — typed IN-narrowing of the stats view.

    Full battery per the plan: exact set; row-level dedup of a repeated id;
    standard endpoint ordering (never the address order); AND with
    ``status``; AND with ``q`` (including the harmless ``?id=X&q=X``
    double mechanism — the q uuid-exact match survives); master scope:
    unreachable clients are not returned, D3 contact masking intact.
    """

    def test_id_filter_returns_exactly_the_named_clients(
        self, api_client, create_client
    ) -> None:
        """?id= narrows to the exact requested set; total follows; unknown
        ids are silently non-matching (404-free, spec §3.1)."""
        alpha = create_client(name="Alpha")
        beta = create_client(name="Beta")
        create_client(name="Decoy")  # not named → must not surface

        resp = api_client.get(
            "/api/v1/clients",
            params=[("id", alpha["id"]), ("id", beta["id"])],
        )

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert sorted(c["name"] for c in body["items"]) == ["Alpha", "Beta"]
        assert body["total"] == 2

    def test_repeated_id_dedups_at_row_level(self, api_client, create_client) -> None:
        """Repeating one id in the address does NOT duplicate the row."""
        alpha = create_client(name="Solo")
        create_client(name="Decoy")

        resp = api_client.get(
            "/api/v1/clients",
            params=[("id", alpha["id"]), ("id", alpha["id"]), ("id", alpha["id"])],
        )

        body = resp.json()
        assert [c["id"] for c in body["items"]] == [alpha["id"]]
        assert body["total"] == 1

    def test_row_order_is_endpoint_sort_not_address_order(
        self, api_client, create_client
    ) -> None:
        """Spec §3.1: id order in the address has NO effect on row order —
        rows come back in the standard sort (name ASC by default)."""
        create_client(name="Aaa First")
        zed = create_client(name="Zzz Last")
        abc = create_client(name="Bbb Middle")

        resp = api_client.get(
            "/api/v1/clients",
            params=[("id", zed["id"]), ("id", abc["id"])],
        )

        assert [c["name"] for c in resp.json()["items"]] == [
            "Bbb Middle",
            "Zzz Last",
        ]

    def test_id_filter_ands_with_status_all(
        self, api_client, create_client
    ) -> None:
        """Archived client named by id is reachable via status=all only —
        narrowing ANDs with the archive filter."""
        gone = create_client(name="Gone Arch")
        keep = create_client(name="Keep Active")
        assert (
            api_client.post(f"/api/v1/clients/{gone['id']}/archive").status_code == 200
        )

        active_only = api_client.get(
            "/api/v1/clients", params=[("id", gone["id"]), ("id", keep["id"])]
        )
        assert [c["name"] for c in active_only.json()["items"]] == ["Keep Active"]

        with_all = api_client.get(
            "/api/v1/clients",
            params=[("id", gone["id"]), ("id", keep["id"]), ("status", "all")],
        )
        assert sorted(c["name"] for c in with_all.json()["items"]) == [
            "Gone Arch",
            "Keep Active",
        ]

    def test_id_filter_ands_with_q(
        self, api_client, create_client
    ) -> None:
        """Narrowing ANDs with the manual q filter: only the named client
        whose name also matches q survives."""
        match = create_client(name="Alpha Probe")
        create_client(name="Alpha Decoy")  # q ✓, id ✗ (not named)
        create_client(name="Beta Probe")  # id ✗ (not named), q ✗

        resp = api_client.get(
            "/api/v1/clients",
            params=[("id", match["id"]), ("q", "Alpha")],
        )

        body = resp.json()
        assert [c["name"] for c in body["items"]] == ["Alpha Probe"]
        assert body["total"] == 1

    def test_id_and_q_double_mechanism_is_harmless(
        self, api_client, create_client
    ) -> None:
        """Spec §3.1: the existing q uuid-exact match (kept, §3.6) and the
        id filter intersect without side effects — ?id=X&q=X finds X."""
        alpha = create_client(name="Alpha")
        create_client(name="Decoy")

        resp = api_client.get(
            "/api/v1/clients",
            params=[("id", alpha["id"]), ("q", alpha["id"])],
        )

        body = resp.json()
        assert [c["id"] for c in body["items"]] == [alpha["id"]]
        assert body["total"] == 1

    def test_master_scope_unreachable_clients_not_returned(
        self, api_client, create_service, create_location, make_master
    ) -> None:
        """Scope (D1) is inherited: a scoped master naming unreachable
        clients (no records at all + records only on a FOREIGN master's
        activities) gets them silently filtered out; his own client stays.

        Seed per spec §4: «клиент без записей + клиент с записями только к
        чужим активностям».
        """
        from datetime import UTC, datetime, timedelta

        from src.auth.passwords import hash_password
        from tests.conftest import insert_master_user

        master = make_master()
        svc, loc = create_service(), create_location()
        foreign_staff = insert_master_user(
            "+79995551999", hash_password("x")
        )["staff_id"]
        tomorrow = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        own_act = api_client.post("/api/v1/activities", json={
            "master_id": master["staff_id"],
            "service_id": svc["id"], "location_id": loc["id"],
            "start": tomorrow, "duration": 90, "capacity": 10,
            "is_private": False,
        }).json()
        foreign_act = api_client.post("/api/v1/activities", json={
            "master_id": foreign_staff,
            "service_id": svc["id"], "location_id": loc["id"],
            "start": tomorrow, "duration": 90, "capacity": 10,
            "is_private": False,
        }).json()

        own = api_client.post("/api/v1/clients", json={
            "name": "Свой", "phone": "+79001112233", "email": "own@x.io",
            "channel": "telegram",
        }).json()
        own_unnamed = api_client.post("/api/v1/clients", json={
            "name": "Свой без адреса", "phone": "+79001119999",
            "email": "own2@x.io", "channel": "telegram",
        }).json()
        lonely = api_client.post("/api/v1/clients", json={
            "name": "Без записей", "phone": "+79002223344",
            "email": "lonely@x.io", "channel": "telegram",
        }).json()
        foreign_only = api_client.post("/api/v1/clients", json={
            "name": "Чужая активность", "phone": "+79003334455",
            "email": "foreign@x.io", "channel": "telegram",
        }).json()
        for act, cl in ((own_act, own), (own_act, own_unnamed),
                        (foreign_act, foreign_only)):
            resp = api_client.post("/api/v1/records", json={
                "activity_id": act["id"], "client_id": cl["id"],
                "visits": [{"name": "Гость", "price": 100, "status": "waiting"}],
            })
            assert resp.status_code == 201, resp.text

        mc = master["client"]
        resp = mc.get(
            "/api/v1/clients",
            params=[("id", own["id"]), ("id", lonely["id"]),
                    ("id", foreign_only["id"])],
        )

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert [c["id"] for c in body["items"]] == [own["id"]]
        assert body["total"] == 1

    def test_master_scope_masking_intact_on_narrowed_rows(
        self, api_client, create_service, create_location, make_master
    ) -> None:
        """D3 masking survives the narrowing: a scoped master's narrowed
        rows come back with masked phone + null email (spec §3.1 «маскировка
        на месте»)."""
        from datetime import UTC, datetime, timedelta

        master = make_master()
        svc, loc = create_service(), create_location()
        tomorrow = (datetime.now(UTC) + timedelta(days=1)).isoformat()
        act = api_client.post("/api/v1/activities", json={
            "master_id": master["staff_id"],
            "service_id": svc["id"], "location_id": loc["id"],
            "start": tomorrow, "duration": 90, "capacity": 10,
            "is_private": False,
        }).json()
        own = api_client.post("/api/v1/clients", json={
            "name": "Маскируемый", "phone": "+79005556677",
            "email": "mask@x.io", "channel": "telegram",
        }).json()
        api_client.post("/api/v1/records", json={
            "activity_id": act["id"], "client_id": own["id"],
            "visits": [{"name": "Гость", "price": 100, "status": "waiting"}],
        }).raise_for_status()

        resp = master["client"].get("/api/v1/clients", params=[("id", own["id"])])

        assert resp.status_code == 200, resp.text
        row = resp.json()["items"][0]
        assert row["id"] == own["id"]
        assert row["email"] is None
        assert "•" in row["phone"]
        assert row["phone"].endswith("6677")  # last 4 digits stay visible


# ─── Sort contract (GH #367 Task 2 — check-point §4.1: generic brick + query) ──


class TestClientSortContract:
    """Hard 422 contract for clients `sort_by`/`sort_order` (#367 §3).

    The schema-level `ClientSortBy` Literal (7 columns) must reject garbage
    BEFORE the service sees it — via the ``Annotated[ClientListParams,
    Query()]`` injection. This is the check-point smoke test for the
    generic-``SortParams`` + query combination (spec §4.1).
    """

    SORT_BY_ENUM = [
        "name", "records_count", "last_record", "total_paid",
        "missed_records", "created_at", "updated_at",
    ]

    def test_garbage_sort_by_returns_422(self, api_client) -> None:
        resp = api_client.get("/api/v1/clients", params={"sort_by": "banana"})
        assert resp.status_code == 422, resp.text

    def test_empty_sort_by_returns_422(self, api_client) -> None:
        resp = api_client.get("/api/v1/clients", params={"sort_by": ""})
        assert resp.status_code == 422, resp.text

    def test_wrong_case_sort_by_returns_422(self, api_client) -> None:
        resp = api_client.get("/api/v1/clients", params={"sort_by": "Name"})
        assert resp.status_code == 422, resp.text

    def test_garbage_sort_order_returns_422(self, api_client) -> None:
        resp = api_client.get(
            "/api/v1/clients", params={"sort_order": "sideways"}
        )
        assert resp.status_code == 422, resp.text

    def test_openapi_sort_by_is_enum_of_seven(self, api_client) -> None:
        """OpenAPI guard of the generic brick (spec §4.1/§6): the clients
        list `sort_by` param must render as an enum of the 7 columns —
        nested generic models are FastAPI's unpaved road, this pins it."""
        schema = api_client.get("/openapi.json").json()
        params = schema["paths"]["/api/v1/clients"]["get"]["parameters"]
        sort_by = next(p for p in params if p["name"] == "sort_by")
        assert sort_by["schema"]["enum"] == self.SORT_BY_ENUM


class TestClientSortApplication:
    """GH #367 Task 3 — С1/С3: real ordering through the shared resolver.

    ``list_clients_view`` routes ``sort_by``/``sort_order`` through
    ``domain/sorting.apply_sort`` (canonical nulls policy: asc →
    nullsfirst, desc → nullslast — byte-for-byte today's inline behavior)
    and appends the NEW deterministic ``Client.id.asc()`` tie-break: rows
    with equal sort values get a stable order across page boundaries
    (spec §3 delta table; pattern: test_api_records.py paging sorts).
    """

    @staticmethod
    def _ids(api_client, **params) -> list[str]:
        resp = api_client.get("/api/v1/clients", params=params)
        assert resp.status_code == 200, resp.text
        return [c["id"] for c in resp.json()["items"]]

    def test_sort_by_name_asc_desc(self, api_client, create_client) -> None:
        first = create_client(name="Аида")
        last = create_client(name="Яна")
        asc = self._ids(api_client, sort_by="name", sort_order="asc", per_page=100)
        desc = self._ids(api_client, sort_by="name", sort_order="desc", per_page=100)
        assert asc.index(first["id"]) < asc.index(last["id"])
        assert desc.index(last["id"]) < desc.index(first["id"])

    def test_default_sort_is_name_asc(self, api_client, create_client) -> None:
        """С3: no sort params → default ``name asc`` — same full order as
        the explicit request (defaults fixed in the params model)."""
        first = create_client(name="Аида")
        last = create_client(name="Яна")
        default = self._ids(api_client, per_page=100)
        explicit = self._ids(api_client, sort_by="name", sort_order="asc", per_page=100)
        assert default == [first["id"], last["id"]]
        assert default == explicit

    def test_sort_by_total_paid_asc_desc(self, api_client, create_record) -> None:
        """С1: «Потрачено» column — full ordering chain zero → poor → rich
        in both directions (record without payments keeps total_paid 0)."""
        zero = create_record()["client_id"]
        r_poor = create_record()
        r_rich = create_record()
        for record_id, amount in ((r_poor["id"], 100), (r_rich["id"], 9000)):
            resp = api_client.post(
                "/api/v1/payments",
                json={"record_id": record_id, "amount": amount, "method": "card"},
            )
            assert resp.status_code == 201, resp.text
        poor, rich = r_poor["client_id"], r_rich["client_id"]
        asc = self._ids(api_client, sort_by="total_paid", sort_order="asc", per_page=100)
        desc = self._ids(api_client, sort_by="total_paid", sort_order="desc", per_page=100)
        assert asc.index(zero) < asc.index(poor) < asc.index(rich)
        assert desc.index(rich) < desc.index(poor) < desc.index(zero)

    def test_equal_total_paid_stable_across_pages(
        self, api_client, create_client, create_record
    ) -> None:
        """С1 (core of #367): six clients with equal ``total_paid`` (three
        with records, three bare — all 0) cut by a ``per_page=3``
        boundary: pages concatenated == the full deterministic order
        (``Client.id.asc()`` tie-break), pages disjoint, and a repeated
        request returns the exact same page. Pattern:
        ``test_api_records.py`` paging sorts (test_sort_pages_disjoint),
        strengthened to a full order + repeat-stability pin."""
        created = [create_record()["client_id"] for _ in range(3)]
        created += [create_client()["id"] for _ in range(3)]
        assert len(created) == 6  # data suffices to cut the page boundary
        page = dict(sort_by="total_paid", sort_order="asc", per_page=3)
        p1 = self._ids(api_client, page=1, **page)
        p2 = self._ids(api_client, page=2, **page)
        assert p1 + p2 == sorted(created)
        assert not set(p1) & set(p2)
        assert self._ids(api_client, page=1, **page) == p1

    def test_last_record_nulls_as_today(
        self, api_client, create_client, create_activity
    ) -> None:
        """``last_record`` NULLs — as today (canonical policy): asc →
        nullsfirst (a client without records on top), desc → nullslast
        (at the bottom), and the non-null tail orders by recency."""
        from datetime import UTC, datetime, timedelta

        bare = create_client(name="Безвизитный")
        earlier = create_client(name="Ранний")
        later = create_client(name="Поздний")
        now = datetime.now(UTC)
        for client, start in (
            (earlier, now + timedelta(days=1)),
            (later, now + timedelta(days=2)),
        ):
            resp = api_client.post("/api/v1/records", json={
                "activity_id": create_activity(start=start)["id"],
                "client_id": client["id"],
                "visits": [{"name": "Гость", "price": 1000, "status": "waiting"}],
            })
            assert resp.status_code == 201, resp.text
        asc = self._ids(api_client, sort_by="last_record", sort_order="asc", per_page=100)
        desc = self._ids(api_client, sort_by="last_record", sort_order="desc", per_page=100)
        assert asc[0] == bare["id"]
        assert asc.index(earlier["id"]) < asc.index(later["id"])
        assert desc[-1] == bare["id"]
        assert desc.index(later["id"]) < desc.index(earlier["id"])

