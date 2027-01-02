"""Administrative certificate API and virtual/cash payment boundaries."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.conftest import query_db, query_db_params

pytestmark = pytest.mark.api
REGISTRY = "/api/v1/certificates"


def _issue(api, **changes):
    return api.post(REGISTRY, json={
        "request_id": str(uuid4()), "number": "Ab123Z", "nominal_rub": 5000,
        "expires_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
        **changes,
    })


def _assert_status(response, code):
    assert response.status_code == code, response.text
    return response.json()


def test_registry_issue_and_settings(api_client):
    key = str(uuid4())
    expiry = (datetime.now(UTC) + timedelta(days=30)).isoformat()
    first = _assert_status(_issue(api_client, request_id=key, expires_at=expiry), 200)
    assert first["balance_rub"] == first["nominal_rub"] == 5000
    assert _assert_status(_issue(api_client, request_id=key, expires_at=expiry), 200) == first
    assert _assert_status(_issue(api_client, request_id=key, expires_at=expiry, nominal_rub=3750), 409)[
        "detail"
    ]["code"] == "issue_source_conflict"
    assert _assert_status(_issue(api_client), 409)["detail"]["code"] == "certificate_number_taken"
    assert _assert_status(api_client.get(REGISTRY, params={"number": "ab123Z"}), 200)["items"] == []
    assert _assert_status(api_client.get(REGISTRY, params={"number": "Ab123Z"}), 200)["items"] == [first]
    assert _assert_status(api_client.get(REGISTRY, params={"page": 2}), 200)["items"] == []
    operations = _assert_status(api_client.get(f"{REGISTRY}/{first['id']}/operations"), 200)
    assert [(row["kind"], row["amount_rub"]) for row in operations["items"]] == [("issue", 5000)]
    operation_id = operations["items"][0]["id"]
    assert _assert_status(api_client.get(REGISTRY, params={"id": first["id"]}), 200)["items"] == [first]
    assert _assert_status(api_client.get(REGISTRY, params={"id": str(uuid4())}), 200)["total"] == 0
    history = f"{REGISTRY}/{first['id']}/operations"
    assert _assert_status(api_client.get(history, params={"id": operation_id}), 200) == operations
    assert _assert_status(api_client.get(history, params={"id": operation_id + 1}), 200)["total"] == 0
    _assert_status(api_client.get(history, params={"id": "invalid"}), 422)
    assert query_db("SELECT count(*) AS total FROM account_operations")[0]["total"] == 0

    offer_id = str(uuid4())
    query_db_params(
        "INSERT INTO shop_offers (id, kind, price_kopecks, nominal_rub, published) "
        "VALUES (:id, 'certificate', 300000, 3750, false)", {"id": offer_id},
    )
    settings = _assert_status(api_client.patch(f"{REGISTRY}/settings", json={"validity_days": 90}), 200)
    assert settings["validity_days"] == 90
    assert settings["offers"][0]["published"] is False
    _assert_status(api_client.patch(
        f"{REGISTRY}/settings/offers/{offer_id}", json={"published": True},
    ), 200)
    offers = _assert_status(api_client.get("/api/v1/public/shop/offers"), 200)
    assert offers[0]["id"] == offer_id
    assert offers[0]["details"]["validity_days"] == 90
    _assert_status(api_client.patch(f"{REGISTRY}/settings", json={"validity_days": 1.5}), 422)


def test_record_certificate_split_and_reverse(api_client, create_record, create_builtin_payment_methods):
    create_builtin_payment_methods()
    record = create_record(visits=[{"name": "Гость", "price": 2000, "status": "waiting"}])
    record_id = record["id"]
    certificate = _assert_status(_issue(api_client), 200)
    url = f"/api/v1/records/{record_id}/certificate-payments"
    data = {"request_id": str(uuid4()), "certificate_number": certificate["number"], "amount_rub": 1500}
    assert _assert_status(api_client.post(url, json={**data, "amount_rub": 2500}), 409)[
        "detail"
    ]["code"] == "certificate_record_due_changed"
    _assert_status(api_client.post(url, json={**data, "amount_rub": 1.5}), 422)
    debit = _assert_status(api_client.post(url, json=data), 200)
    assert debit["balance_rub"] == 3500
    assert _assert_status(api_client.post(url, json=data), 200) == debit
    assert _assert_status(api_client.post(url, json={**data, "amount_rub": 1499}), 409)[
        "detail"
    ]["code"] == "debit_key_conflict"

    def paid():
        result = _assert_status(api_client.get("/api/v1/payments/totals", params={"record_ids": record_id}), 200)
        return result["totals"][record_id]

    assert paid() == 1500
    for target in (f"/records/{record_id}", f"/activities/{record['activity_id']}"):
        blocked = _assert_status(api_client.delete(f"/api/v1{target}", params={"dry_run": True}), 409)
        assert blocked["detail"]["code"] == "record_has_active_certificate_payment"
    payment = {"record_id": record_id, "amount": 500}
    _assert_status(api_client.post("/api/v1/payments", json={**payment, "payment_method_id": str(uuid4())}), 404)
    assert paid() == 1500
    _assert_status(api_client.post("/api/v1/payments", json={**payment, "method": "card"}), 201)
    assert paid() == 2000
    cash_before = query_db("SELECT count(*) AS total FROM account_operations")[0]["total"]

    reverse = f"{url}/{debit['operation_id']}/reverse"
    key = {"request_id": str(uuid4())}
    returned = _assert_status(api_client.post(reverse, json=key), 200)
    assert returned["balance_rub"] == 5000
    assert _assert_status(api_client.post(reverse, json=key), 200) == returned
    assert _assert_status(api_client.post(reverse, json={"request_id": str(uuid4())}), 409)[
        "detail"
    ]["code"] == "certificate_debit_already_reversed"
    assert paid() == 500
    assert query_db("SELECT count(*) AS total FROM account_operations")[0]["total"] == cash_before == 1
    assert _assert_status(api_client.get(url), 200)[0]["reversed"] is True


def test_registry_and_commands_check_permissions_before_lookup(app, make_master):
    master = make_master()["client"]
    url = "/api/v1/records/missing/certificate-payments"
    payload = {"request_id": str(uuid4()), "certificate_number": "Ab123Z", "amount_rub": 1}
    with TestClient(app) as anonymous:
        assert anonymous.get(f"{REGISTRY}/missing").status_code == 401
        assert anonymous.post(url, json=payload).status_code == 401
    assert master.get(f"{REGISTRY}/missing").status_code == 403
    assert master.post(url, json=payload).status_code == 403


@pytest.mark.parametrize("cascade", [False, True])
def test_delete_and_debit_cannot_leave_live_certificate_charge(api_client, create_record, cascade):
    from concurrent.futures import ThreadPoolExecutor

    record = create_record(visits=[{"name": "Гость", "price": 2000, "status": "waiting"}])
    record_id = record["id"]
    visit_id = record["visits"][0]["id"]
    certificate = _assert_status(_issue(api_client), 200)
    url = f"/api/v1/records/{record_id}/certificate-payments"
    data = {"request_id": str(uuid4()), "certificate_number": certificate["number"], "amount_rub": 1500}
    expected = {"visits": [visit_id], "payments": []}
    target = f"/api/v1/records/{record_id}"
    resolution = {"resolutions": {"visits": "cascade"}}
    if cascade:
        target = f"/api/v1/activities/{record['activity_id']}"
        expected["records"] = [record_id]
        resolution = {}

    with ThreadPoolExecutor(max_workers=2) as pool:
        debit = pool.submit(api_client.post, url, json=data)
        deletion = pool.submit(api_client.request, "DELETE", target, json={"expected": expected, **resolution})
        debit_response, delete_response = debit.result(), deletion.result()

    outcome = (debit_response.status_code, delete_response.status_code)
    assert outcome in {(200, 409), (404, 204)}, (debit_response.text, delete_response.text)
    if outcome == (200, 409):
        assert delete_response.json()["detail"]["code"] == "record_has_active_certificate_payment"
    orphans = query_db(
        "SELECT count(*) AS total FROM certificate_operations AS c "
        "LEFT JOIN records AS r ON c.target_id = r.id "
        "WHERE c.kind = 'debit' AND c.target_kind = 'record' AND r.id IS NULL"
    )
    assert orphans[0]["total"] == 0
