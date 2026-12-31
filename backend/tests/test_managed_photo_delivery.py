"""Managed file delivery is authorized through the current Photo record (#915)."""

from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image

from src.core.config import settings

pytestmark = pytest.mark.api

LIBRARY = "/api/v1/photo-library"
PHOTOS = "/api/v1/photos"


@pytest.fixture
def upload_image(api_client, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "FILES_DIR", str(tmp_path))

    def upload(purpose="general"):
        root = api_client.get(LIBRARY, params={"purpose": purpose})
        assert root.status_code == 200, root.text
        image = BytesIO()
        Image.new("RGB", (2400, 1200), "blue").save(image, format="JPEG")
        response = api_client.post(
            f"{LIBRARY}/upload",
            data={
                "folder_id": root.json()["folder_id"],
                "purpose": purpose,
                "operation_id": str(uuid4()),
            },
            files={"file": ("sample.jpg", image.getvalue(), "image/jpeg")},
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    return upload


def test_photo_record_public_visibility_and_variants(api_client, upload_image):
    image_id = upload_image()
    response = api_client.post(PHOTOS, json={"image_id": image_id})
    assert response.status_code == 201, response.text
    photo = response.json()
    assert photo["image_id"] == image_id
    assert photo["is_public"] is False
    photo_url = f"{PHOTOS}/{photo['id']}"
    public_url = f"/api/v1/public/photos/{photo['id']}/file/preview"

    assert api_client.get(photo["preview_url"]).status_code == 200
    denied = api_client.get(public_url)
    assert denied.status_code == 404
    assert denied.headers["cache-control"] == "no-store"

    assert api_client.patch(photo_url, json={"is_public": True}).status_code == 200
    response = api_client.get("/api/v1/public/photos", params={"id": photo["id"]})
    public = response.json()["items"][0]
    assert public["preview_url"] == public_url
    assert public["filename"] != photo["filename"]
    for field, expected in (("preview_url", (800, 400)), ("large_url", (2000, 1000))):
        variant = api_client.get(public[field])
        assert variant.status_code == 200
        assert variant.headers["cache-control"] == "no-store"
        assert Image.open(BytesIO(variant.content)).size == expected

    assert api_client.patch(photo_url, json={"is_public": False}).status_code == 200
    assert api_client.get(public_url).status_code == 404
    assert api_client.patch(photo_url, json={"filename": "/media/previous.jpg"}).status_code == 200
    replaced = api_client.get(photo_url).json()
    assert replaced["filename"] == "/media/previous.jpg"
    assert "image_id" not in replaced
    assert "preview_url" not in replaced
    assert api_client.get(photo["preview_url"]).status_code == 404
    assert image_id in [item["id"] for item in api_client.get(LIBRARY).json()["files"]]


def test_photo_accepts_exactly_one_available_source(api_client, upload_image):
    general = upload_image()
    painting = upload_image("painting")
    assert api_client.post(PHOTOS, json={"image_id": general, "filename": "other.jpg"}).status_code == 422
    assert api_client.post(PHOTOS, json={"image_id": painting}).status_code == 404
    assert api_client.post(PHOTOS, json={"image_id": str(uuid4())}).status_code == 404
    response = api_client.post(PHOTOS, json={"filename": "manual.jpg"})
    photo_url = f"{PHOTOS}/{response.json()['id']}"
    updated = api_client.put(photo_url, json={"image_id": general, "is_public": False})
    assert updated.status_code == 200, updated.text
    assert updated.json()["image_id"] == general
    assert api_client.patch(photo_url, json={"image_id": None}).status_code == 422
