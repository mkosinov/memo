"""Payroll calculation, publication, and source ownership through the API."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from uuid import uuid4

import pytest

from src.api.v1 import shop
from src.auth.passwords import hash_password
from tests.conftest import insert_user, query_db_params

pytestmark = pytest.mark.api
RUNS = "/api/v1/payroll/runs"
RULES = "/api/v1/payroll/rules"
PERIOD = {"starts_on": "2020-03-10", "ends_on": "2020-03-10"}


def test_period_snapshot_and_staff_access(api_client, create_activity, create_record, login_as, monkeypatch):
    activity = create_activity(start=datetime(2020, 3, 10, 12))
    record = create_record(activity_id=activity["id"], visits=[{"name": "Петя", "price": 1000, "status": "visited"}])
    visit_id = record["visits"][0]["id"]
    query_db_params("UPDATE visits SET custom_price = 0 WHERE id = :id", {"id": visit_id})
    author = api_client.post("/api/v1/staff", json={"first_name": "Анна", "last_name": "Иванова"}).json()

    rules = {
        "name": "Начисления", "starts_on": "2020-01-01",
        "standard": {"kind": "percent", "value": 2000},
        "ordinary": [{"count": 1, "amount_kopecks": 30000}],
        "remote": [{"count": 1, "amount_kopecks": 40000}],
        "author_basis_points": 1000,
    }
    version = api_client.post(RULES, json={"rules": rules}).json()
    rule_id = version["rule_id"]
    assert api_client.post(f"{RULES}/{rule_id}/publish", json={"revision": 1}).status_code == 200
    master_id = activity["master_id"]
    for staff_id, remote in ((master_id, [activity["location_id"]]), (author["id"], [])):
        assigned = api_client.post(f"/api/v1/payroll/assignments/{staff_id}", json={
            "rule_id": rule_id, "starts_on": "2020-01-01", "remote_location_ids": remote,
        })
        assert assigned.status_code == 201, assigned.text

    studio = api_client.post("/api/v1/locations", json={
        "title": "Студия 944", "short_title": "studio-944", "kind": "studio",
        "address": "Москва", "capacity": 10, "is_public": True,
    }).json()
    offers = "/api/v1/shop/offers"
    painting = api_client.post(offers, json={
        "kind": "painting", "title": "Пейзаж", "materials": "Масло",
        "width_cm": "20", "height_cm": "20", "studio_id": studio["id"], "price_rub": 5000,
    }).json()
    monkeypatch.setattr(shop, "utc_now", lambda: datetime(2020, 3, 9, 22))
    painting_path = f"{offers}/{painting['id']}"
    sold = api_client.patch(painting_path, json={
        "expected_revision": painting["revision"], "sold": True, "sale_author_id": author["id"],
    })
    assert sold.status_code == 200, sold.text
    assert api_client.patch(painting_path, json={"expected_revision": 2, "price_rub": 9000}).status_code == 200

    created = api_client.post(RUNS, json=PERIOD)
    assert created.status_code == 201, created.text
    run = created.json()
    path = f"{RUNS}/{run['id']}"
    assert run["total_kopecks"] == 90000
    by_staff = {row["staff_id"]: row for row in run["staff"]}
    day = by_staff[master_id]["days"][0]
    assert day["supplement_kopecks"] == 20000
    workshop = day["workshops"][0]
    assert workshop["total_kopecks"] == 20000
    assert workshop["rows"][0]["source_id"] == visit_id
    assert by_staff[author["id"]]["days"][0]["royalties"][0]["base_kopecks"] == 500000

    phone = f"+7999{uuid4().hex[:7]}"
    insert_user(phone, hash_password("master-pass-1"), role="master", master_id=master_id)
    employee = login_as(phone, "master-pass-1")
    try:
        assert employee.get(path).status_code == 404
        assert employee.get(RUNS).json() == []
        assert employee.post(f"{path}/approve", json={"revision": 1}).status_code == 403
        assert api_client.post(RUNS, json=PERIOD).status_code == 409
        query_db_params("UPDATE visits SET price = 1500 WHERE id = :id", {"id": visit_id})
        assert api_client.post(f"{path}/approve", json={"revision": 1}).status_code == 409
        recomputed = api_client.post(f"{path}/recalculate", json={"revision": 1})
        assert recomputed.status_code == 200, recomputed.text
        approved = api_client.post(f"{path}/approve", json={"revision": recomputed.json()["revision"]})
        assert approved.status_code == 200, approved.text
        visible = employee.get(path).json()
        assert visible["total_kopecks"] == 40000
        assert [row["staff_id"] for row in visible["staff"]] == [master_id]
        assert "warnings" not in visible
        assert employee.get(RUNS).json()[0]["total_kopecks"] == 40000
        assert api_client.delete(path, params={"revision": 3}).status_code == 409
        reversed_sale = api_client.patch(painting_path, json={"expected_revision": 3, "sold": False})
        assert reversed_sale.status_code == 422
        assert reversed_sale.json()["detail"]["code"] == "painting_sale_confirmed"

        # A schedule edit after approval must not let the same visits be paid again.
        query_db_params("UPDATE activities SET start = :start WHERE id = :id", {
            "id": activity["id"], "start": "2020-03-11 12:00:00",
        })
        assert api_client.post(RUNS, json={"starts_on": "2020-03-11", "ends_on": "2020-03-11"}).status_code == 409
        assert employee.get(path).json() == visible
    finally:
        employee.cookies.clear()


def test_concurrent_overlapping_drafts_and_deletion(api_client):
    period = {"starts_on": "2020-04-01", "ends_on": "2020-04-10"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: api_client.post(RUNS, json=period), range(2)))
    assert sorted(result.status_code for result in results) == [201, 409]
    run = next(result.json() for result in results if result.status_code == 201)
    path = f"{RUNS}/{run['id']}"
    assert api_client.delete(path, params={"revision": 2}).status_code == 409
    assert api_client.delete(path, params={"revision": 1}).status_code == 204
    assert api_client.post(RUNS, json=period).status_code == 201
