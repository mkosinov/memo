"""Template and consent contracts for #592."""

import uuid

import pytest
from fastapi.testclient import TestClient

from src.notification.assembly import RenderError, preview_template, validate_template_body
from tests.conftest import query_db, query_db_params

pytestmark = pytest.mark.api
BASE = "/api/v1/notifications/templates"

#: All four template event codes (#817): the legacy shared code plus one
#: code per recipient role (client | master | admin).
ALL_CODES = ("new_record", "new_record_client", "new_record_master", "new_record_admin")
CODE_TITLES = {
    "new_record": "Общая",
    "new_record_client": "Клиенту",
    "new_record_master": "Мастеру",
    "new_record_admin": "Администратору",
}


def _seed_default_template(event_type: str) -> None:
    """Re-seed one migration-style default row (reset_db wipes seeds)."""
    query_db_params(
        "INSERT INTO notification_templates (id,event_type,channel,title,body,is_default,created_at,updated_at) "
        "VALUES (:id,:event_type,NULL,'По умолчанию','Привет',1,datetime('now'),datetime('now'))",
        {"id": str(uuid.uuid4()), "event_type": event_type},
    )


def test_template_ast_and_preview() -> None:
    body = "{% if not client.name %}Без имени{% else %}{{ client.name }}{% endif %}{% for t in tariffs %}{{ t.price|money }}{% endfor %}"
    samples = preview_template(body, None)
    assert [sample["render_mode"] for sample in samples] == ["none", "html"]
    assert "Анна" in samples[0]["rendered_text"]
    assert "&lt;тест&gt;" in samples[1]["rendered_text"]
    for bad in (
        "{{ client.__class__ }}",
        "{{ client['name'] }}",
        "{{ range(2) }}",
        "{% for t in tariffs %}{% for x in tariffs %}x{% endfor %}{% endfor %}",
        "{% for t in tariffs %}{{ t.title }}{% endfor %}{% for x in tariffs %}{{ x.title }}{% endfor %}",
        "{{ 1 + 1 }}",
        "{{ client.name|safe }}",
    ):
        with pytest.raises(RenderError):
            validate_template_body(bad)


def test_body_limit_is_16384(api_client) -> None:
    """#854 решение 8: ONE 16384 limit across the chain — a 4096-sized
    body is no longer rejected; exactly 16384 chars pass BOTH the
    preview request and the template record; 16385 is rejected by
    both."""
    assert (
        api_client.post(
            f"{BASE}/preview",
            json={"event_type": "new_record", "channel": None, "body": "x" * 4096},
        ).status_code
        == 200
    )

    body_16k = "ш" * 16384
    preview_16k = api_client.post(
        f"{BASE}/preview", json={"event_type": "new_record", "channel": None, "body": body_16k}
    )
    assert preview_16k.status_code == 200, preview_16k.text
    created = api_client.post(
        BASE,
        json={
            "event_type": "new_record",
            "channel": "telegram",
            "title": "Лимит",
            "body": body_16k,
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["body"] == body_16k

    body_too_long = "ш" * 16385
    assert (
        api_client.post(
            f"{BASE}/preview",
            json={"event_type": "new_record", "channel": None, "body": body_too_long},
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            BASE,
            json={
                "event_type": "new_record",
                "channel": "telegram",
                "title": "Лимит",
                "body": body_too_long,
            },
        ).status_code
        == 422
    )


def test_template_crud_preview_and_default(api_client) -> None:
    query_db_params(
        "INSERT INTO notification_templates (id,event_type,channel,title,body,is_default,created_at,updated_at) "
        "VALUES (:id,'new_record',NULL,'По умолчанию','Привет',1,datetime('now'),datetime('now'))",
        {"id": str(uuid.uuid4())},
    )
    listed = api_client.get(BASE)
    assert listed.status_code == 200, listed.text
    default = next(row for row in listed.json()["items"] if row["is_default"])
    assert api_client.delete(f"{BASE}/{default['id']}").status_code == 409
    assert api_client.get(f"{BASE}?channel=universal").json()["items"][0]["channel"] is None
    assert api_client.get(f"{BASE}?channel=").status_code == 422

    for bad_body in ("   ", "x" * 16385):
        invalid_preview = api_client.post(
            f"{BASE}/preview",
            json={"event_type": "new_record", "channel": None, "body": bad_body},
        )
        assert invalid_preview.status_code == 422

    payload = {
        "event_type": "new_record",
        "channel": "telegram",
        "title": "Telegram",
        "body": "Привет, {{ client.name }}",
    }
    preview = api_client.post(
        f"{BASE}/preview", json={key: payload[key] for key in ("event_type", "channel", "body")}
    )
    assert preview.status_code == 200, preview.text
    assert len(preview.json()["samples"]) == 1
    created = api_client.post(BASE, json=payload)
    assert created.status_code == 201, created.text
    template_id = created.json()["id"]
    audit = query_db(
        "SELECT entity,action,changes FROM audit_logs WHERE entity='notification_templates'"
    )
    assert len(audit) == 1 and audit[0]["action"] == "create"
    assert payload["body"] not in audit[0]["changes"]
    assert api_client.post(BASE, json=payload).status_code == 409
    assert api_client.post(BASE, json={**payload, "title": "   "}).status_code == 422
    invalid = api_client.put(
        f"{BASE}/{template_id}", json={**payload, "body": "{{ client.__class__ }}"}
    )
    assert invalid.status_code == 422
    assert invalid.json()["detail"]["code"] == "NOTIFICATION_TEMPLATE_RENDER_ERROR"
    assert api_client.get(f"{BASE}?channel=telegram").json()["items"][0]["body"] == payload["body"]
    renamed = api_client.put(f"{BASE}/{template_id}", json={**payload, "title": "  Новый  "})
    assert renamed.status_code == 200 and renamed.json()["title"] == "Новый"
    assert api_client.delete(f"{BASE}/{template_id}").status_code == 204
    assert api_client.put(f"{BASE}/{uuid.uuid4()}", json=payload).status_code == 404


def test_template_event_codes_crud_filter_and_defaults(api_client) -> None:
    """#817 — the template contract accepts all four event codes:
    preview and create per code, the event filter returns exactly its
    own rows, default-row protection (#592) covers the new codes, an
    unknown code is still rejected."""
    for code in ALL_CODES:
        preview = api_client.post(
            f"{BASE}/preview",
            json={"event_type": code, "channel": "telegram", "body": "Привет, {{ client.name }}"},
        )
        assert preview.status_code == 200, preview.text

    for code in ALL_CODES:
        created = api_client.post(
            BASE,
            json={
                "event_type": code,
                "channel": "telegram",
                "title": CODE_TITLES[code],
                "body": f"Текст {code}",
            },
        )
        assert created.status_code == 201, created.text

    for code in ALL_CODES:
        listed = api_client.get(f"{BASE}?event={code}")
        assert listed.status_code == 200, listed.text
        rows = listed.json()["items"]
        assert [row["event_type"] for row in rows] == [code]
        assert rows[0]["title"] == CODE_TITLES[code]

    old_id = api_client.get(f"{BASE}?event=new_record").json()["items"][0]["id"]
    renamed = api_client.put(
        f"{BASE}/{old_id}",
        json={
            "event_type": "new_record",
            "channel": "telegram",
            "title": "  Новый  ",
            "body": "Текст new_record",
        },
    )
    assert renamed.status_code == 200 and renamed.json()["title"] == "Новый"

    for code in ("new_record_client", "new_record_master", "new_record_admin"):
        _seed_default_template(code)
        default = next(
            row
            for row in api_client.get(f"{BASE}?event={code}").json()["items"]
            if row["is_default"]
        )
        assert api_client.delete(f"{BASE}/{default['id']}").status_code == 409
        moved = api_client.put(
            f"{BASE}/{default['id']}",
            json={"event_type": "new_record", "channel": None, "title": "x", "body": "Текст"},
        )
        assert moved.status_code == 409
        assert moved.json()["detail"]["code"] == "NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED"
        rechanneled = api_client.put(
            f"{BASE}/{default['id']}",
            json={"event_type": code, "channel": "telegram", "title": "x", "body": "Текст"},
        )
        assert rechanneled.status_code == 409
        edited = api_client.put(
            f"{BASE}/{default['id']}",
            json={"event_type": code, "channel": None, "title": "Правка", "body": "Новый текст"},
        )
        assert edited.status_code == 200

    unknown = "new_record_super"
    assert api_client.get(f"{BASE}?event={unknown}").status_code == 422
    assert (
        api_client.post(
            f"{BASE}/preview", json={"event_type": unknown, "channel": None, "body": "Текст"}
        ).status_code
        == 422
    )
    assert (
        api_client.post(
            BASE, json={"event_type": unknown, "channel": None, "title": "T", "body": "Текст"}
        ).status_code
        == 422
    )


def test_client_notification_consent_patch(api_client, create_client) -> None:
    client = create_client()
    path = f"/api/v1/clients/{client['id']}"
    assert api_client.get(path).json()["notification_enabled"] is True
    assert (
        api_client.patch(path, json={"notification_enabled": False}).json()["notification_enabled"]
        is False
    )
    assert (
        api_client.patch(path, json={"notification_enabled": None}).json()["notification_enabled"]
        is False
    )
    assert api_client.patch(path, json={}).json()["notification_enabled"] is False
    assert api_client.get("/api/v1/clients").json()["items"][0]["notification_enabled"] is False
    assert (
        api_client.patch(path, json={"notification_enabled": True}).json()["notification_enabled"]
        is True
    )


def test_anonymous_cannot_read_or_preview_templates(app) -> None:
    anonymous = TestClient(app)
    assert anonymous.get(BASE).status_code == 401
    assert (
        anonymous.post(
            f"{BASE}/preview", json={"event_type": "new_record", "channel": None, "body": "Текст"}
        ).status_code
        == 401
    )
