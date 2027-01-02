"""Quick bookings and payment postings share a transaction."""

import uuid

import pytest

from src.repositories.payment_method import business_today
from tests.conftest import query_db

pytestmark = pytest.mark.api


@pytest.fixture
def quick_record_payload(api_client, create_service, create_activity, create_location):
    def method(name, basis_points):
        account = api_client.post("/api/v1/accounts", json={"name": f"Счёт {name}"})
        assert account.status_code == 201, account.text
        response = api_client.post("/api/v1/payment-methods", json={
            "name": name,
            "account_id": account.json()["id"],
            "commission": {
                "commission_kind": "percent",
                "commission_basis_points": basis_points,
                "effective_from": business_today().isoformat(),
            },
        })
        assert response.status_code == 201, response.text
        return response.json()["id"]

    cash = method("Наличные", 1000)
    qr = method("QR", 2000)
    service = create_service(tariffs=[
        {"title": "Первый", "price": 1900},
        {"title": "Второй", "price": 4000},
    ])
    location = create_location(kind="art_point")
    activity = create_activity(service_id=service["id"], location_id=location["id"], capacity=0, duration=180)
    tariff_ids = {row["price"]: row["id"] for row in service["tariffs"]}
    return {
        "activity_id": activity["id"],
        "tariffs": [
            {"tariff_id": tariff_ids[1900], "quantity": 2},
            {"tariff_id": tariff_ids[4000], "quantity": 1},
        ],
        "payments": [
            {"payment_method_id": cash, "amount": 3000},
            {"payment_method_id": qr, "amount": 4800},
        ],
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
        (row["amount"], row["payment_method_id"]) for row in response.json()["items"]
    ) == [(row["amount"], row["payment_method_id"]) for row in quick_record_payload["payments"]]
    assert sorted(
        row["amount_kopecks"] for row in query_db("SELECT amount_kopecks FROM account_operations")
    ) == [-96000, -30000, 300000, 480000]


def test_quick_record_rolls_back_first_payment_on_second_failure(
    api_client, quick_record_payload,
):
    second_method = quick_record_payload["payments"][1]["payment_method_id"]
    response = api_client.post(f"/api/v1/payment-methods/{second_method}/archive")
    assert response.status_code == 200, response.text
    response = api_client.post("/api/v1/records/quick", json=quick_record_payload)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "PAYMENT_METHOD_UNAVAILABLE"
    for table in ("records", "visits", "payments", "account_operations"):
        assert not query_db(f"SELECT id FROM {table}")


@pytest.mark.parametrize("problem", ["total", "method"])
def test_quick_record_rejects_bad_payment(api_client, quick_record_payload, problem):
    if problem == "total":
        quick_record_payload["payments"][1]["amount"] = 4000
        expected_status = 422
    else:
        quick_record_payload["payments"][1]["payment_method_id"] = str(uuid.uuid4())
        # An unknown payment method is not found — the assignment
        # resolution rejects the write with the directory 404.
        expected_status = 404
    response = api_client.post("/api/v1/records/quick", json=quick_record_payload)
    assert response.status_code == expected_status, response.text
    if expected_status == 404:
        assert response.json()["detail"]["code"] == "PAYMENT_METHOD_NOT_FOUND"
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
