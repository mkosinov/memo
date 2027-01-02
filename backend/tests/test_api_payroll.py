"""Administrative payroll version lifecycle."""
import pytest

from tests.conftest import query_db

pytestmark = pytest.mark.api
URL = "/api/v1/payroll/rules"
RULES = {
    "name": "Основное", "starts_on": "2027-01-01",
    "standard": {"kind": "percent", "value": 2000},
    "ordinary": [{"count": 1, "amount_kopecks": 30000}],
    "remote": [{"count": 1, "amount_kopecks": 40000}],
}


def test_versions_and_conflicts(api_client):
    response = api_client.post(URL, json={"rules": RULES})
    assert response.status_code == 201
    draft = response.json()
    rid = draft["rule_id"]
    assert api_client.put(f"{URL}/{rid}/draft", json={"rules": RULES, "revision": 99}).status_code == 409
    assert api_client.post(f"{URL}/{rid}/publish", json={"revision": 1}).status_code == 200
    draft = api_client.post(f"{URL}/{rid}/draft").json()
    assert api_client.post(f"{URL}/{rid}/publish", json={"revision": draft["revision"]}).status_code == 409
    updated = api_client.put(f"{URL}/{rid}/draft", json={
        "rules": {**RULES, "starts_on": "2027-02-01"}, "revision": draft["revision"],
    }).json()
    assert api_client.post(f"{URL}/{rid}/publish", json={"revision": updated["revision"]}).status_code == 200
    versions = api_client.get(f"{URL}/{rid}/versions").json()
    assert len(versions) == 2
    assert all(v["state"] == "published" and v["published_by"] for v in versions)
    assert api_client.request("DELETE", f"{URL}/{rid}/draft", json={"revision": 1}).status_code == 409


def test_publish_validation(api_client):
    draft = api_client.post(URL, json={"rules": {"name": "Черновик"}}).json()
    assert api_client.post(f'{URL}/{draft["rule_id"]}/publish', json={"revision": 1}).status_code == 422
    assert api_client.get(URL).json()[0]["draft"]["revision"] == 1


def test_master_cannot_access_rules(api_client, login_as):
    import uuid

    from src.auth.passwords import hash_password
    from tests.conftest import insert_user

    phone = f"+7999{uuid.uuid4().hex[:7]}"
    insert_user(phone, hash_password("master-pass-1"), role="master")
    master = login_as(phone, "master-pass-1")
    try:
        assert master.get(URL).status_code == 403
        assert master.post(URL, json={"rules": RULES}).status_code == 403
        path = "/api/v1/payroll/assignments/staff-id"
        assert master.get(path).status_code == 403
        assert master.post(path, json={"rule_id": "rule", "starts_on": "2027-01-01"}).status_code == 403
        assert master.get(f"{path}/effective", params={"on": "2027-01-01"}).status_code == 403
    finally:
        master.cookies.clear()


def test_concurrent_publication_has_one_winner(api_client):
    from concurrent.futures import ThreadPoolExecutor

    draft = api_client.post(URL, json={"rules": RULES}).json()
    path = f'{URL}/{draft["rule_id"]}/publish'
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: api_client.post(path, json={"revision": 1}).status_code, range(2)))
    assert sorted(results) == [200, 409]
    versions = api_client.get(f'{URL}/{draft["rule_id"]}/versions').json()
    assert len(versions) == 1
    assert versions[0]["state"] == "published"


def test_visit_base_override_and_reset(api_client, sample_visit_with_tariff):
    path = "/api/v1/visits/" + sample_visit_with_tariff["visit_id"]
    original = api_client.get(path).json()
    response = api_client.patch(path, json={"price": 1500, "custom_price": 0})
    assert response.status_code == 200
    assert response.json()["tariff_id"] == original["tariff_id"]
    assert response.json()["price"] == 1500
    assert response.json()["custom_price"] == 0
    response = api_client.patch(path, json={"reset_price_to_tariff": True})
    assert response.status_code == 200
    assert response.json()["custom_price"] == 0
    assert api_client.patch(path, json={"custom_price": None}).json()["custom_price"] is None


def test_staff_assignment_history(api_client):
    staff = api_client.post("/api/v1/staff", json={"first_name": "Анна", "last_name": "Иванова"})
    assert staff.status_code == 201, staff.text
    path = "/api/v1/payroll/assignments/" + staff.json()["id"]
    location = api_client.post("/api/v1/locations", json={
        "title": "Дальняя студия", "short_title": "remote-studio", "capacity": 10,
    })
    assert location.status_code == 201, location.text
    location_id = location.json()["id"]
    rule_id = api_client.post(URL, json={"rules": RULES}).json()["rule_id"]
    initial = {"starts_on": "2027-01-05", "rule_id": rule_id, "remote_location_ids": [location_id]}

    assert api_client.get(path).json()["rules"] == []
    assert api_client.post(path, json=initial).status_code == 422
    assert api_client.post(f"{URL}/{rule_id}/publish", json={"revision": 1}).status_code == 200
    assert api_client.post(path, json={**initial, "starts_on": "2026-12-31"}).status_code == 422
    assert api_client.post(path, json={**initial, "remote_location_ids": ["unknown"]}).status_code == 422
    assert api_client.post(path, json=initial).status_code == 201
    assert api_client.post(path, json=initial).status_code == 409

    later = {**initial, "starts_on": "2027-01-16", "remote_location_ids": []}
    assert api_client.post(path, json=later).status_code == 201
    result = api_client.get(path)
    assert result.status_code == 200
    assert result.json()["assignments"] == [later, initial]
    assert result.json()["rules"] == [{"id": rule_id, "name": RULES["name"], "starts_on": RULES["starts_on"]}]
    assert api_client.get(f"{path}/effective", params={"on": "2027-01-04"}).json() is None
    assert api_client.get(f"{path}/effective", params={"on": "2027-01-15"}).json() == initial
    assert api_client.get(f"{path}/effective", params={"on": "2027-01-16"}).json() == later

    staff_path = "/api/v1/staff/" + staff.json()["id"]
    preview = api_client.delete(staff_path, params={"dry_run": "true"})
    assert preview.status_code == 409
    assert api_client.request("DELETE", staff_path, json={"expected": {}}).status_code == 204
    assert api_client.get(path).status_code == 404
    assert query_db("SELECT COUNT(*) AS total FROM payroll_assignments") == [{"total": 0}]
    assert api_client.get(f"{URL}/{rule_id}/versions").status_code == 200

def test_manual_tariff_and_client_price_are_independent(api_client, sample_visit_with_tariff):
    path = "/api/v1/visits/" + sample_visit_with_tariff["visit_id"]
    original = api_client.get(path).json()
    response = api_client.patch(path, json={"tariff_id": None, "price": 4500, "custom_price": 4000})
    assert response.status_code == 200
    assert response.json()["tariff_id"] is None
    assert response.json()["price"] == 4500
    assert response.json()["custom_price"] == 4000
    restored = api_client.patch(path, json={"tariff_id": original["tariff_id"]})
    assert restored.status_code == 200
    assert restored.json()["tariff_id"] == original["tariff_id"]
    assert restored.json()["price"] == 3500
    assert restored.json()["custom_price"] == 4000
    assert api_client.patch(path, json={"custom_price": None}).json()["custom_price"] is None
