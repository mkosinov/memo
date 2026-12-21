"""GH #825 — preview and attach a login to an existing staff card."""

from __future__ import annotations

import uuid

import pytest

from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api


def _phone() -> str:
    return f"+7999{uuid.uuid4().int % 10**7:07d}"


def _staff(api_client, *, last_name: str | None = None) -> str:
    response = api_client.post(
        "/api/v1/staff",
        json={"first_name": "Анна", "last_name": last_name or f"Тест-{uuid.uuid4().hex[:8]}"},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _attach_payload(phone: str, *, user_id: str | None = None, expected_role: str | None = None) -> dict:
    return {
        "phone": phone,
        "role": expected_role or "master",
        "expected_user_id": user_id,
        "expected_role": expected_role,
    }


def test_preview_new_phone_then_attach_creates_passwordless_account_and_defaults(api_client) -> None:
    staff_id = _staff(api_client)
    phone = _phone()

    preview = api_client.post(
        f"/api/v1/staff/{staff_id}/account/preview", json={"phone": phone}
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["candidate"] is None
    assert preview.json()["suggested_role"] == "admin"

    attached = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(phone),
    )
    assert attached.status_code == 200, attached.text
    account = attached.json()["account"]
    assert account["phone"] == phone
    assert account["role"] == "master"
    assert account["password_is_set"] is False
    assert attached.json()["id"] == staff_id
    assert query_db(f"SELECT id FROM users WHERE phone='{phone}'") == [{"id": account["id"]}]
    assert query_db(f"SELECT user_id FROM user_settings WHERE user_id='{account['id']}'") == [
        {"user_id": account["id"]}
    ]
    repeated = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(phone),
    )
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["account"]["id"] == account["id"]
    assert query_db(f"SELECT id FROM users WHERE phone='{phone}'") == [{"id": account["id"]}]


def test_preview_is_read_only_and_returns_minimal_existing_candidate(api_client) -> None:
    staff_id = _staff(api_client)
    phone = _phone()
    user = insert_user(phone, None, role=None)

    response = api_client.post(
        f"/api/v1/staff/{staff_id}/account/preview", json={"phone": phone}
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["candidate"] == {
        "id": user["id"],
        "phone": phone,
        "role": None,
        "is_active": True,
        "password_is_set": False,
        "staff_id": None,
        "staff_name": None,
        "client_name": None,
    }
    assert body["suggested_role"] == "admin"
    assert query_db(f"SELECT role FROM users WHERE id='{user['id']}'")[0]["role"] is None


def test_attach_promotes_previewed_client_only_user_without_replacing_password(api_client) -> None:
    staff_id = _staff(api_client)
    phone = _phone()
    user = insert_user(phone, "existing-hash", role=None)

    attached = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(phone, user_id=user["id"]),
    )

    assert attached.status_code == 200, attached.text
    account = attached.json()["account"]
    assert account["id"] == user["id"]
    assert account["role"] == "master"
    assert account["password_is_set"] is True
    assert query_db(f"SELECT role, password_hash FROM users WHERE id='{user['id']}'")[0] == {
        "role": "master",
        "password_hash": "existing-hash",
    }


def test_attach_rejects_stale_preview_and_foreign_staff_link(api_client) -> None:
    staff_id = _staff(api_client)
    phone = _phone()
    insert_user(phone, None, role="master")

    stale = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(phone),
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "STAFF_ACCOUNT_STALE"
    assert api_client.get(f"/api/v1/staff/{staff_id}").json()["account"] is None

    holder_id = _staff(api_client)
    held_phone = _phone()
    held_user = insert_user(held_phone, None, role="master", master_id=holder_id)
    conflict = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(held_phone, user_id=held_user["id"], expected_role="master"),
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "STAFF_ACCOUNT_CONFLICT"
    assert api_client.get(f"/api/v1/staff/{holder_id}").json()["account"]["id"] == held_user["id"]
    assert api_client.get(f"/api/v1/staff/{staff_id}").json()["account"] is None


def test_attach_rejects_archived_staff_and_deactivated_candidate(api_client) -> None:
    archived_staff_id = _staff(api_client)
    archive = api_client.post(f"/api/v1/staff/{archived_staff_id}/archive", json={})
    assert archive.status_code == 200, archive.text
    archived = api_client.post(
        f"/api/v1/staff/{archived_staff_id}/account/preview",
        json={"phone": _phone()},
    )
    assert archived.status_code == 422
    assert archived.json()["detail"]["code"] == "STAFF_ARCHIVED"

    staff_id = _staff(api_client)
    phone = _phone()
    inactive = insert_user(phone, None, role=None)
    query_db_params("UPDATE users SET is_active = 0 WHERE id = :id", {"id": inactive["id"]})
    rejected = api_client.post(
        f"/api/v1/staff/{staff_id}/account",
        json=_attach_payload(phone, user_id=inactive["id"]),
    )
    assert rejected.status_code == 422
    assert rejected.json()["detail"]["code"] == "ACCOUNT_DEACTIVATED"
    assert api_client.get(f"/api/v1/staff/{staff_id}").json()["account"] is None
