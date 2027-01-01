"""Administrative payroll version lifecycle."""
import pytest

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
