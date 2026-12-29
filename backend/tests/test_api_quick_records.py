"""Quick bookings and cashbox postings share a transaction."""

import uuid

import pytest

from tests.conftest import query_db

pytestmark = pytest.mark.api


@pytest.fixture
def quick_record_payload(api_client, create_service, create_activity, create_location):
    def cashbox(name, basis_points):
        response = api_client.post("/api/v1/cashboxes", json={
            "name": name, "commission_kind": "percent", "commission_basis_points": basis_points,
        })
        assert response.status_code == 201, response.text
        return response.json()["id"]

    cash = cashbox("Наличные", 1000)
    qr = cashbox("QR", 2000)
    service = create_service(tariffs=[
        {"title": "Первый", "price": 1900},
        {"title": "Второй", "price": 4000},
    ])
    location = create_location(kind="art_point", quick_record_cashbox_ids=[cash, qr])
    activity = create_activity(service_id=service["id"], location_id=location["id"], capacity=0, duration=180)
    tariff_ids = {row["price"]: row["id"] for row in service["tariffs"]}
    return {
        "activity_id": activity["id"],
        "tariffs": [
            {"tariff_id": tariff_ids[1900], "quantity": 2},
            {"tariff_id": tariff_ids[4000], "quantity": 1},
        ],
        "payments": [{"cashbox_id": cash, "amount": 3000}, {"cashbox_id": qr, "amount": 4800}],
    }


def test_quick_record_with_split_payment(api_client, quick_record_payload):
    response = api_client.post("/api/v1/records/quick", json=quick_record_payload)
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["client_id"] is None
    assert record["status"] == "visited"
    assert record["seats"] == 3
    assert sorted(visit["price"] for visit in record["visits"]) == [1900, 1900, 4000]
    assert all(visit["visitor_id"] is None for visit in record["visits"])
    assert all(visit["status"] == "visited" for visit in record["visits"])
    assert query_db("SELECT id FROM clients") == []
    assert query_db("SELECT id FROM visitors") == []
    assert query_db("SELECT notify FROM records") == [{"notify": 0}]

    response = api_client.get("/api/v1/payments", params={"record_id": record["id"]})
    assert response.status_code == 200, response.text
    assert sorted(
        (row["amount"], row["cashbox_id"]) for row in response.json()["items"]
    ) == [(row["amount"], row["cashbox_id"]) for row in quick_record_payload["payments"]]
    assert sorted(
        row["amount_kopecks"] for row in query_db("SELECT amount_kopecks FROM cashbox_operations")
    ) == [-96000, -30000, 300000, 480000]


def test_quick_record_rolls_back_first_payment_on_second_failure(
    api_client, quick_record_payload,
):
    second_cashbox = quick_record_payload["payments"][1]["cashbox_id"]
    response = api_client.post(f"/api/v1/cashboxes/{second_cashbox}/archive")
    assert response.status_code == 200, response.text
    response = api_client.post("/api/v1/records/quick", json=quick_record_payload)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "CASHBOX_UNAVAILABLE"
    for table in ("records", "visits", "payments", "cashbox_operations"):
        assert not query_db(f"SELECT id FROM {table}")


@pytest.mark.parametrize("problem", ["total", "cashbox"])
def test_quick_record_rejects_bad_payment(api_client, quick_record_payload, problem):
    if problem == "total":
        quick_record_payload["payments"][1]["amount"] = 4000
    else:
        quick_record_payload["payments"][1]["cashbox_id"] = str(uuid.uuid4())
    response = api_client.post("/api/v1/records/quick", json=quick_record_payload)
    assert response.status_code == 422, response.text
    assert not query_db("SELECT id FROM records")


def test_quick_record_is_scoped_to_the_activity_owner(make_master, create_activity):
    master = make_master()
    foreign_activity = create_activity()
    own_activity = create_activity(master_id=master["staff_id"])
    payload = {"tariffs": [{"quantity": 1}]}

    response = master["client"].post(
        "/api/v1/records/quick", json={**payload, "activity_id": foreign_activity["id"]},
    )
    assert response.status_code == 404, response.text
    assert not query_db("SELECT id FROM records")

    response = master["client"].post(
        "/api/v1/records/quick", json={**payload, "activity_id": own_activity["id"]},
    )
    assert response.status_code == 201, response.text
    assert response.json()["activity_id"] == own_activity["id"]
