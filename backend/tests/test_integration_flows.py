"""Integration tests: complete business flows across multiple API endpoints.

Each test is self-contained and creates its own data via factories.
No mocks — every layer executes real code against a real test database.
"""

import pytest

from tests.conftest import query_db

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def _builtin_cashboxes(create_builtin_payment_methods):
    """#850: payments here ride the legacy ``method`` bridge — the
    per-test truncate wipes the migration seed, so this module seeds
    the three built-ins itself."""
    return create_builtin_payment_methods()



# ─── Flow 1: Phone → Client → Record → Visit (complete booking) ─────────────


def _flow_specialty_id(api_client) -> str:
    """GH #599: the flow suites' direction row — the ``specialty_id``
    source for inline service payloads."""
    resp = api_client.post("/api/v1/specialties", json={"title": "Живопись"})
    if resp.status_code == 409:  # exists in this test already
        resp = api_client.get("/api/v1/specialties/all")
        return next(
            r["id"] for r in resp.json() if r["title"].lower() == "живопись"
        )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


class TestBookingFlow:
    """End-to-end booking: phone lookup → client creation → record → visit."""

    def test_phone_to_client_to_record_to_visit(self, api_client) -> None:
        """Complete booking: phone not found → create record with phone → client auto-created → visits attached."""
        phone = "+79991234567"

        # Step 1: Lookup phone (should return 404 — no client yet)
        resp = api_client.get("/api/v1/clients/get", params={"phone": phone})
        assert resp.status_code == 404, f"Expected 404, got {resp.status_code}"

        # Step 2: Create prerequisites + record with phone (client auto-created)
        master = api_client.post("/api/v1/staff", json={
            "first_name": "Анна", "last_name": "Иванова", "master": {"specialty": "живопись", "color": "#5B8C7A"},
        }).json()
        service = api_client.post("/api/v1/services", json={
            "title": "Картина маслом", "description": "Мастер-класс",
            "image_url": "https://example.com/img.jpg",
            "specialty_id": _flow_specialty_id(api_client),
            "min_age": 6, "max_age": 99, "duration": 90, "record_info": "Фартук",
        }).json()
        location = api_client.post("/api/v1/locations", json={
            "title": "Студия", "address": "ул. Тестовая, 1", "capacity": 20,
            # GH #708: a public studio needs a free latin link key.
            "short_title": "loc-flow-record",
        }).json()

        from datetime import UTC, datetime, timedelta
        activity = api_client.post("/api/v1/activities", json={
            "master_id": master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "duration": 90,
            "capacity": 10,
        }).json()

        record_resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": phone,
            "comment": "Запись по телефону",
            "visits": [{"name": "Тест", "age": 10, "price": 2000}],
        })
        assert record_resp.status_code == 201, f"Create failed: {record_resp.text}"
        record = record_resp.json()

        # Step 3: Verify client was auto-created with correct phone
        client_resp = api_client.get(f"/api/v1/clients/{record['client_id']}")
        assert client_resp.status_code == 200
        assert client_resp.json()["phone"] == phone

        # Step 4: Verify visit was created
        assert record["seats"] == 1
        assert len(record["visits"]) == 1
        assert record["visits"][0]["price"] == 2000

    def test_phone_reuses_existing_client(self, api_client, create_client, create_activity) -> None:
        """If client with this phone exists, reuse instead of creating new."""
        phone = "+79991112233"
        existing = create_client(phone=phone)

        activity = create_activity()
        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": phone,
            "visits": [{"name": "Гость", "price": 3500}],
        })
        assert resp.status_code == 201
        assert resp.json()["client_id"] == existing["id"]

    def test_phone_with_multiple_visitors(self, api_client, create_activity) -> None:
        """Phone-based booking with multiple visitors creates correct count."""
        activity = create_activity()
        phone = "+79998887766"

        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "phone": phone,
            "visits": [
                {"name": "Алиса", "age": 28, "price": 3500},
                {"name": "Борис", "age": 35, "price": 3500},
            ],
        })
        assert resp.status_code == 201
        body = resp.json()
        assert body["seats"] == 2
        assert len(body["visits"]) == 2

        # Client created once, both visitors linked
        client_resp = api_client.get(f"/api/v1/clients/{body['client_id']}")
        assert client_resp.json()["phone"] == phone


# ─── Flow 2: Payment cascade (record → payment → balance) ────────────────────


class TestPaymentFlow:
    """Create record → add payment → verify payment linked correctly."""

    def test_record_then_payment(self, api_client, create_record) -> None:
        """Create record → add payment → verify payment exists and linked."""
        record = create_record()

        # Add payment
        payment_resp = api_client.post("/api/v1/payments", json={
            "record_id": record["id"],
            "amount": 1500,
            "method": "cash",
        })
        assert payment_resp.status_code == 201, f"Payment create failed: {payment_resp.text}"
        payment = payment_resp.json()
        assert payment["record_id"] == record["id"]
        assert payment["amount"] == 1500
        assert payment["method"] == "cash"

        # Verify payment accessible by ID
        get_resp = api_client.get(f"/api/v1/payments/{payment['id']}")
        assert get_resp.status_code == 200
        assert get_resp.json()["amount"] == 1500

    def test_multiple_payments_on_record(self, api_client, create_record) -> None:
        """Record can have multiple payments of different methods."""
        record = create_record()

        # Cash payment
        p1 = api_client.post("/api/v1/payments", json={
            "record_id": record["id"], "amount": 1000, "method": "cash",
        })
        assert p1.status_code == 201

        # Card payment
        p2 = api_client.post("/api/v1/payments", json={
            "record_id": record["id"], "amount": 2500, "method": "card",
        })
        assert p2.status_code == 201

        # Verify total via SQL
        result = query_db(
            f"SELECT COALESCE(SUM(amount), 0) as total "
            f"FROM payments WHERE record_id='{record['id']}'"
        )
        assert result[0]["total"] == 3500

    def test_payment_for_nonexistent_record_rejected(self, api_client) -> None:
        """#850: a nonexistent record has no record → service chain — the
        posting precheck rejects the write with 409
        PAYMENT_SERVICE_UNAVAILABLE before the FK would."""
        resp = api_client.post("/api/v1/payments", json={
            "record_id": "nonexistent-id",
            "amount": 1000,
            "method": "cash",
        })
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == "PAYMENT_SERVICE_UNAVAILABLE"


# ─── Flow 3: Delete cascade (soft-delete record → visits excluded) ───────────


class TestDeleteCascade:
    """Hard-delete record → record gone (GET by id 404), visits + payments cascade-deleted."""

    def test_delete_record_hard_deletes(self, api_client, create_record) -> None:
        """Hard-delete record → record excluded from list, GET by id returns 404."""
        record = create_record()
        record_id = record["id"]

        # Verify record has visits before deletion
        detail = api_client.get(f"/api/v1/records/{record_id}").json()
        assert len(detail["visits"]) > 0

        # Hard-delete record (with-body execute — record has visits, GH #139;
        # #285 rev7: the commit declares the state confirmed at dry-run)
        resp = api_client.request(
            "DELETE",
            f"/api/v1/records/{record_id}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {"visits": [v["id"] for v in detail["visits"]]},
            },
        )
        assert resp.status_code == 204

        # Record is gone — GET by id returns 404
        resp = api_client.get(f"/api/v1/records/{record_id}")
        assert resp.status_code == 404

        # Record excluded from list
        list_resp = api_client.get("/api/v1/records")
        ids = [r["id"] for r in list_resp.json()["items"]]
        assert record_id not in ids

    def test_delete_record_hard_deletes_visits_in_db(self, api_client, create_record) -> None:
        """Hard-delete record → visits are hard-deleted at DB level."""
        record = create_record()
        record_id = record["id"]

        # Verify visits exist
        visits_before = query_db(
            f"SELECT * FROM visits WHERE record_id='{record_id}'"
        )
        assert len(visits_before) > 0

        # Delete record (with-body execute — record has visits, GH #139)
        api_client.request(
            "DELETE",
            f"/api/v1/records/{record_id}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {"visits": [v["id"] for v in record["visits"]]},
            },
        )

        # Visits are hard-deleted — rows are gone
        visits_after = query_db(
            f"SELECT * FROM visits WHERE record_id='{record_id}'"
        )
        assert len(visits_after) == 0

    def test_delete_record_cascades_to_visits_and_payments(self, api_client, create_record) -> None:
        """Hard-delete record → visits AND payments are cascade-deleted."""
        record = create_record()
        record_id = record["id"]

        # Add a payment
        payment = api_client.post("/api/v1/payments", json={
            "record_id": record_id, "amount": 500, "method": "cash",
        }).json()

        # Delete record (with-body execute — record has visits + payment, GH #139)
        api_client.request(
            "DELETE",
            f"/api/v1/records/{record_id}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {
                    "visits": [v["id"] for v in record["visits"]],
                    "payments": [payment["id"]],
                },
            },
        )

        # Visits should be hard-deleted (rows gone)
        visits = query_db(
            f"SELECT * FROM visits WHERE record_id='{record_id}'"
        )
        assert len(visits) == 0

        # Payments should be hard-deleted (rows gone)
        payments = query_db(
            f"SELECT * FROM payments WHERE record_id='{record_id}'"
        )
        assert len(payments) == 0

    def test_delete_record_then_payment_still_visible(self, api_client, create_record) -> None:
        """After deleting record, associated payments are cascade-deleted — excluded from list."""
        record = create_record()

        # Add a payment
        payment = api_client.post("/api/v1/payments", json={
            "record_id": record["id"], "amount": 500, "method": "cash",
        }).json()

        # Delete record (with-body execute — record has visits + payment, GH #139)
        api_client.request(
            "DELETE",
            f"/api/v1/records/{record['id']}",
            json={
                "resolutions": {"visits": "cascade", "payments": "cascade"},
                "expected": {
                    "visits": [v["id"] for v in record["visits"]],
                    "payments": [payment["id"]],
                },
            },
        )

        # Payment is cascade-deleted — excluded from list
        payments = api_client.get("/api/v1/payments").json()["items"]
        ids = [p["id"] for p in payments]
        assert payment["id"] not in ids


# ─── Flow 4: Activity capacity enforcement ────────────────────────────────────


class TestCapacityFlow:
    """Fill activity to capacity → verify behavior when exceeded."""

    def test_activity_capacity_limit(self, api_client, create_client) -> None:
        """Fill activity to capacity → next record should be rejected."""
        from datetime import UTC, datetime, timedelta

        # Create a client for the records
        client = create_client()

        # Create activity with capacity=2
        master = api_client.post("/api/v1/staff", json={
            "first_name": "Мастер", "last_name": "Тест", "master": {"specialty": "акварель", "color": "#5B8C7A"},
        }).json()
        service = api_client.post("/api/v1/services", json={
            "title": "Акварель", "description": "Тест",
            "image_url": "https://example.com/img.jpg",
            "specialty_id": _flow_specialty_id(api_client),
            "min_age": 4, "max_age": 99, "duration": 60, "record_info": "",
        }).json()
        location = api_client.post("/api/v1/locations", json={
            "title": "Малый зал", "address": "ул. Тестовая", "capacity": 5,
            # GH #708: a public studio needs a free latin link key.
            "short_title": "loc-flow-capacity",
        }).json()
        activity = api_client.post("/api/v1/activities", json={
            "master_id": master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            "duration": 60,
            "capacity": 2,
        }).json()

        # Verify initial state
        act_resp = api_client.get(f"/api/v1/activities/{activity['id']}")
        assert act_resp.json()["occupied"] == 0

        # Create 2 records (fill capacity)
        for i in range(2):
            resp = api_client.post("/api/v1/records", json={
                "activity_id": activity["id"],
                "client_id": client["id"],
                "visits": [{"name": f"Гость {i}", "price": 2000}],
            })
            assert resp.status_code == 201, f"Record {i} should succeed"

        # Verify occupied updated
        act_resp = api_client.get(f"/api/v1/activities/{activity['id']}")
        assert act_resp.json()["occupied"] == 2

        # Third record should fail (capacity full) — expects 409 or 422
        resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "client_id": client["id"],
            "visits": [{"name": "Переполнение", "price": 2000}],
        })
        assert resp.status_code in (409, 422), (
            f"Expected 409/422 for capacity overflow, got {resp.status_code}"
        )


# ─── Flow 5: Client search by phone ──────────────────────────────────────────


class TestClientSearchFlow:
    """Look up client by phone → find exact match → verify details."""

    def test_client_search_by_phone(self, api_client, create_client) -> None:
        """Look up client by phone → find exact match."""
        client = create_client(phone="+79991112233")

        # Lookup — should find the client
        resp = api_client.get("/api/v1/clients/get", params={"phone": "+79991112233"})
        assert resp.status_code == 200
        assert resp.json()["id"] == client["id"]
        assert resp.json()["phone"] == "+79991112233"

    def test_client_search_wrong_phone(self, api_client, create_client) -> None:
        """Lookup with wrong phone → 404."""
        create_client(phone="+79991112233")  # create someone

        resp = api_client.get("/api/v1/clients/get", params={"phone": "+00000000000"})
        assert resp.status_code == 404

    def test_client_search_excludes_inactive(self, api_client, create_client) -> None:
        """Soft-deleted client is not returned by phone lookup."""
        client = create_client(phone="+79995554433")
        # GH #345: bare DELETE is 422 — the clean commit declares its state.
        resp = api_client.request(
            "DELETE", f"/api/v1/clients/{client['id']}", json={"expected": {}},
        )
        assert resp.status_code == 204, resp.text

        resp = api_client.get("/api/v1/clients/get", params={"phone": "+79995554433"})
        assert resp.status_code == 404

    def test_client_search_then_book(self, api_client, create_client, create_activity) -> None:
        """Look up client → use found client_id to create a record."""
        client = create_client(phone="+79993332211")
        activity = create_activity()

        # Lookup
        search_resp = api_client.get("/api/v1/clients/get", params={"phone": "+79993332211"})
        assert search_resp.status_code == 200
        found_id = search_resp.json()["id"]

        # Book using found client_id
        record_resp = api_client.post("/api/v1/records", json={
            "activity_id": activity["id"],
            "client_id": found_id,
            "visits": [{"name": "Новый гость", "price": 2000}],
        })
        assert record_resp.status_code == 201
        assert record_resp.json()["client_id"] == found_id


