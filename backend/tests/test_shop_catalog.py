"""Catalog mutation, publication, and media visibility contracts (#917)."""

import pytest

from tests.test_managed_photo_delivery import upload_image  # noqa: F401

pytestmark = pytest.mark.api

ADMIN = "/api/v1/shop/offers"
PUBLIC = "/api/v1/public/shop/paintings"


def _studio(api_client, short_title):
    response = api_client.post("/api/v1/locations", json={
        "title": short_title, "short_title": short_title, "kind": "studio",
        "address": "Красная Поляна", "capacity": 10, "is_public": True,
    })
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _patch(api_client, offer, **changes):
    return api_client.patch(f"{ADMIN}/{offer['id']}", json={
        "expected_revision": offer["revision"], **changes,
    })


def test_painting_visibility_conflict_and_media(api_client, upload_image):  # noqa: F811
    studio = _studio(api_client, "catalog-test-one")
    other = _studio(api_client, "catalog-test-two")
    photos = [upload_image("painting"), upload_image("painting")]
    private = upload_image("general")
    created = api_client.post(ADMIN, json={
        "kind": "painting", "title": "Картина", "materials": "Акрил",
        "width_cm": "40.5", "height_cm": "30", "studio_id": studio, "price_rub": 4500,
    })
    assert created.status_code == 201, created.text
    offer = created.json()
    assert offer["revision"] == 1
    assert _patch(api_client, offer, published=True).json()["detail"]["code"] == "painting_photo_required"
    assert _patch(api_client, offer, photo_ids=[photos[0], photos[0]]).status_code == 422
    assert _patch(api_client, offer, photo_ids=[private]).status_code == 422
    publication = _patch(api_client, offer, photo_ids=photos[::-1], published=True)
    assert publication.status_code == 200, publication.text
    assert publication.json()["revision"] == 2
    assert _patch(api_client, offer, price_rub=5000).status_code == 409
    offer = publication.json()
    assert api_client.get(PUBLIC, params={"materials": "АКРИЛ"}).json()["total"] == 1
    assert api_client.get(PUBLIC, params={"materials": "масло"}).json()["total"] == 0
    catalog = api_client.get(PUBLIC)
    assert catalog.headers["cache-control"] == "no-store"
    details = catalog.json()["items"][0]["details"]
    assert details["width_cm"] == "40.5"
    photo = details["photo_urls"][0]
    assert f"/{photos[1]}/" in photo
    assert api_client.get(photo).status_code == 200
    assert api_client.get(photo.replace(photos[1], private)).status_code == 404

    preview = api_client.delete(f"/api/v1/locations/{studio}?dry_run=true")
    assert preview.status_code == 409
    assert any(dep["entity"] == "shop_paintings" for dep in preview.json()["dependencies"])
    assert api_client.post(f"/api/v1/locations/{studio}/archive").status_code == 200
    assert api_client.get(photo).status_code == 404
    assert api_client.get(ADMIN).json()["items"][0]["exclusion_reason"] == "painting_studio_unavailable"

    moved = _patch(api_client, offer, studio_id=other, sold=True)
    assert moved.status_code == 200, moved.text
    assert api_client.get(PUBLIC).json()["items"][0]["details"]["sold"]
    assert _patch(api_client, moved.json(), published=False).status_code == 200
    assert api_client.get(photo).status_code == 404
    checkout = api_client.post("/api/v1/public/shop/orders", json={
        "request_id": "0bdc319c-6eeb-44ef-815b-680032f7cfce",
        "items": [{
            "kind": "certificate", "offer_id": offer["id"], "expected_price_rub": 4500,
            "details": {"expected_validity_days": 30, "expected_nominal_rub": 4500, "inscription": ""},
        }],
    })
    assert checkout.status_code == 409


def test_certificate_settings_and_catalog_share_revision(api_client):
    response = api_client.post(ADMIN, json={"kind": "certificate", "price_rub": 700, "nominal_rub": 1000})
    assert response.status_code == 201, response.text
    offer = response.json()
    legacy_url = f"/api/v1/certificates/settings/offers/{offer['id']}"
    assert api_client.patch(legacy_url, json={"published": True}).status_code == 200
    assert _patch(api_client, offer, price_rub=900).status_code == 409
    current = api_client.get(ADMIN, params={"id": offer["id"]}).json()["items"][0]
    assert current["published"] and current["revision"] == 2
    assert _patch(api_client, current, price_rub=900).status_code == 200
    public = api_client.get("/api/v1/public/shop/offers").json()
    assert next(item for item in public if item["id"] == offer["id"])["price_rub"] == 900
