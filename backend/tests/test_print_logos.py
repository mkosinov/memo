"""Location print branding stays independent of regular location edits."""

from io import BytesIO

import pytest
from PIL import Image

from src.services.print_logos import MAX_LOGO_BYTES, MAX_LOGO_SIDE, logo_path

pytestmark = pytest.mark.api


def _png(size: tuple[int, int] = (16, 8)) -> bytes:
    output = BytesIO()
    with Image.new("RGBA", size, "#294055") as image:
        image.save(output, format="PNG")
    return output.getvalue()


def _upload(client, path: str, data: bytes):
    return client.put(path, files={"file": ("untrusted.bin", data, "application/octet-stream")})


def test_independent_logos_survive_location_edits(api_client, create_location):
    location, other = create_location(), create_location()
    base = f"/api/v1/locations/{location['id']}"
    hotel = f"{base}/print-logos/hotel"
    studio = f"{base}/print-logos/studio"
    assert location["print_hotel_logo_key"] is None
    assert location["print_studio_logo_key"] is None

    assert _upload(api_client, hotel, _png()).status_code == 204
    first = api_client.get(base).json()["print_hotel_logo_key"]
    assert logo_path(first).is_file()
    assert _upload(api_client, studio, _png()).status_code == 204
    assert _upload(api_client, hotel, _png((8, 16))).status_code == 204
    assert not logo_path(first).exists()
    assert api_client.get(hotel).headers["content-type"] == "image/png"

    updated = api_client.patch(base, json={"address": "New address"})
    assert updated.status_code == 200
    assert updated.json()["print_hotel_logo_key"]
    assert updated.json()["print_studio_logo_key"]
    assert api_client.get(f"/api/v1/locations/{other['id']}/print-logos/hotel").status_code == 404

    assert api_client.delete(hotel).status_code == 204
    assert api_client.get(hotel).status_code == 404
    assert api_client.get(studio).status_code == 200


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        pytest.param(b"fake PNG", 422, id="invalid-image"),
        pytest.param(_png((MAX_LOGO_SIDE + 1, 1)), 422, id="dimension-limit"),
        pytest.param(b"x" * (MAX_LOGO_BYTES + 1), 413, id="byte-limit"),
    ],
)
def test_rejecting_upload_preserves_old_logo(api_client, create_location, payload, status):
    base = f"/api/v1/locations/{create_location()['id']}"
    path = f"{base}/print-logos/hotel"
    assert _upload(api_client, path, _png((MAX_LOGO_SIDE, 1))).status_code == 204
    old = api_client.get(base).json()["print_hotel_logo_key"]
    assert _upload(api_client, path, payload).status_code == status
    assert api_client.get(base).json()["print_hotel_logo_key"] == old
    assert logo_path(old).is_file()
