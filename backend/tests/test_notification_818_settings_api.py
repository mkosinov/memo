"""Stop-crane settings + queue-clear API contract (#818, spec §3.5).

Access (the router-wide ``require_admin``: 401 anonymous / 403 master),
GET/PATCH settings (state + queue counter, PATCH answers from the write
result, body validation), POST queue/clear (``{cleared: N}`` on pause,
409 «сначала поставьте паузу» otherwise). The queue dependency is pinned
to a caller-owned ``FakeQueue`` — the testing producer yields fresh
empties, and the counter/clear tests need a queue with known content.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

import src.models  # noqa: F401 — ORM registry for integration DB
from src.api.v1.notifications import notification_queue
from src.auth.passwords import hash_password
from src.notification.queue import FakeQueue
from src.notification.queue_clear import CLEAR_REQUIRES_PAUSE
from tests.conftest import insert_user

pytestmark = pytest.mark.integration

SETTINGS_URL = "/api/v1/notifications/settings"
CLEAR_URL = "/api/v1/notifications/queue/clear"

MASTER_PHONE = "+79991000001"
MASTER_PASSWORD = "master-pass-1"


def _payload(n: int) -> dict:
    """A minimal §4.2 task payload — the task id is absent from the DB
    on purpose: the clear deletes the stream record and skips nothing
    else (a nonexistent task has no chain root to close)."""
    return {"task_id": f"task-{n}", "channel": "mock"}


@pytest.fixture
def fake_queue(app):
    """Pin the queue dependency to ONE caller-owned FakeQueue (the
    override is removed in teardown — the app is session-scoped)."""
    fake = FakeQueue()

    def _override():
        yield fake

    app.dependency_overrides[notification_queue] = _override
    yield fake
    app.dependency_overrides.pop(notification_queue, None)


# ─── GET /settings — state + counter ────────────────────────────────────────────


def test_get_settings_default_paused_with_empty_counter(api_client):
    resp = api_client.get(SETTINGS_URL)
    assert resp.status_code == 200
    assert resp.json() == {"sending_paused": True, "queue_length": 0}


def test_get_settings_carries_queue_counter(api_client, fake_queue):
    for i in range(3):
        fake_queue.enqueue_task(_payload(i))
    resp = api_client.get(SETTINGS_URL)
    assert resp.status_code == 200
    assert resp.json() == {"sending_paused": True, "queue_length": 3}


# ─── PATCH /settings — flip + answer from the write result ─────────────────────


def test_patch_flips_state_persists_and_answers_it(api_client):
    unpaused = api_client.patch(SETTINGS_URL, json={"sending_paused": False})
    assert unpaused.status_code == 200
    assert unpaused.json() == {"sending_paused": False, "queue_length": 0}

    reread = api_client.get(SETTINGS_URL)
    assert reread.status_code == 200
    assert reread.json()["sending_paused"] is False

    back = api_client.patch(SETTINGS_URL, json={"sending_paused": True})
    assert back.status_code == 200
    assert back.json()["sending_paused"] is True


def test_patch_rejects_wrong_body(api_client):
    assert api_client.patch(SETTINGS_URL, json={}).status_code == 422
    assert api_client.patch(SETTINGS_URL, json={"sending_paused": 2}).status_code == 422
    extra = api_client.patch(SETTINGS_URL, json={"sending_paused": True, "force": True})
    assert extra.status_code == 422


# ─── POST /queue/clear — pause gate + {cleared: N} ──────────────────────────────


def test_clear_on_pause_answers_cleared_and_empties_queue(api_client, fake_queue):
    for i in range(3):
        fake_queue.enqueue_task(_payload(i))
    resp = api_client.post(CLEAR_URL)
    assert resp.status_code == 200
    assert resp.json() == {"cleared": 3}
    assert fake_queue.tasks == []  # the service really ran the clear


def test_clear_without_pause_refused_409(api_client, fake_queue):
    flipped = api_client.patch(SETTINGS_URL, json={"sending_paused": False})
    assert flipped.status_code == 200
    fake_queue.enqueue_task(_payload(0))

    resp = api_client.post(CLEAR_URL)
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == CLEAR_REQUIRES_PAUSE
    assert resp.json()["detail"]["message"] == "сначала поставьте паузу"
    assert fake_queue.tasks  # the crane is open — nothing read or deleted


# ─── Access — the router-wide require_admin (401 anon / 403 master) ────────────


class TestSettingsAccess:
    def test_anonymous_gets_401(self, app) -> None:
        anon = TestClient(app)
        assert anon.get(SETTINGS_URL).status_code == 401
        assert anon.patch(SETTINGS_URL, json={"sending_paused": True}).status_code == 401
        assert anon.post(CLEAR_URL).status_code == 401

    def test_master_gets_403(self, api_client, login_as) -> None:
        phone = f"+7999{uuid.uuid4().hex[:7]}"
        insert_user(phone, hash_password(MASTER_PASSWORD), role="master")
        master = login_as(phone, MASTER_PASSWORD)
        assert master.get(SETTINGS_URL).status_code == 403
        assert master.patch(SETTINGS_URL, json={"sending_paused": True}).status_code == 403
        assert master.post(CLEAR_URL).status_code == 403
