"""GH #262 Task 3: POST /auth/change-password + avatar in the login snapshot.

API-level tests through the shared ``api_client`` (session-scoped
TestClient, ``anon``/``login_as`` conftest pattern from test_api_my.py).
Users/staff cards are inserted directly (``insert_user`` / the staff API),
because no user-creation API exists.

Covered (spec 2026-09-09-user-cabinet-design.md §4 change-password row +
D6; domain-rules/auth.md «Change password (#262)»):
- wrong current password → 401 ``AUTH_INVALID_CREDENTIALS`` WITH a timing
  parity dummy verify (the login DUMMY_HASH pattern, test_auth_service.py);
- new password violating the policy → 422 ``PASSWORD_POLICY``;
- success → 204; the CURRENT session stays alive while ALL other session
  rows of the user are deleted (``token != current``); the lockout-ladder
  fields are untouched (D6: does not feed the ladder);
- no session → 401 ``AUTH_UNAUTHORIZED``;
- login body: ``master.avatar_url`` present (null when no card) and the
  snapshot name/avatar read from the card **regardless of card archive**
  (Display rule, spec §4). Since #584 (ADR-015 §4.5) the LOGIN response
  is the carrier of the ``_build_me_response`` snapshot — the former
  ``/auth/me`` probe is gone.
"""

from __future__ import annotations

import pytest

from src.auth.passwords import hash_password
from src.errors import ErrorCode
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

PASSWORD = "correct-horse-1"
ENDPOINT = "/api/v1/auth/change-password"


# ─── helpers ───────────────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def _hashed_passwords():
    """Hash the shared passwords once per module (Argon2 is slow)."""
    return {
        "old": hash_password(PASSWORD),
        "new": hash_password("fresh-horse-2"),
    }


@pytest.fixture
def anon(app):
    """Unauthenticated TestClient (the test_api_my.py ``anon`` pattern)."""
    from fastapi.testclient import TestClient

    client = TestClient(app)
    yield client
    client.close()


def _make_user_login(login_as, _hashed_passwords, *, role: str = "admin"):
    """Insert a user with the shared old-password hash; log in twice.

    Returns ``(current, other)`` TestClients — two independent sessions
    for the same user (the session-deletion assertion needs both).
    """
    phone = f"+7999{_uuid7()}"
    insert_user(phone, _hashed_passwords["old"], role=role)
    return login_as(phone, PASSWORD), login_as(phone, PASSWORD)


def _login_body(client, phone: str) -> dict:
    """The login response body — the surviving carrier of the #262
    snapshot (``_build_me_response`` feeds login; ``/auth/me`` is gone,
    #584 §4.5). Re-login rotates the token; only the body is asserted."""
    resp = client.post(
        "/api/v1/auth/login", json={"phone": phone, "password": PASSWORD}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _uuid7() -> str:
    import uuid as _uuid

    return _uuid.uuid4().hex[:7]


def _call(client, current: str = PASSWORD, new: str = "fresh-horse-2"):
    return client.post(
        ENDPOINT, json={"current_password": current, "new_password": new}
    )


def _token_of(client) -> str | None:
    """The session token of a logged-in TestClient."""
    token = client.cookies.get("memo_staff_session")
    assert token, "client must be logged in"
    return token


# ─── POST /auth/change-password ────────────────────────────────────────────────


class TestChangePassword:
    def test_wrong_current_password_401(self, api_client, login_as, _hashed_passwords) -> None:
        current, _ = _make_user_login(login_as, _hashed_passwords)

        resp = _call(current, current="wrong-old-password")

        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_INVALID_CREDENTIALS.value

    def test_wrong_current_password_runs_dummy_verify_timing_parity(
        self, api_client, login_as, _hashed_passwords, monkeypatch,
    ) -> None:
        """Spec §4: wrong current → 401 with a timing-parity dummy verify.

        Mirrors ``test_unknown_phone_runs_dummy_verify_for_timing_parity``
        (test_auth_service.py): monkeypatch ``verify_password`` and require
        the wrong-current branch to call it against DUMMY_HASH too — the
        wrong-current path must spend the same Argon2 work as the success
        path (no cheap reject).
        """
        from src.auth import service as service_module
        from src.auth.passwords import DUMMY_HASH

        # ``user.password_hash`` is the real hash of PASSWORD; the wrong
        # current password below must fail BOTH the fast real-hash verify
        # and then still hit the DUMMY_HASH verify.
        calls: list[tuple[str, str]] = []

        def fake_verify(password: str, stored_hash: str) -> bool:
            calls.append((password, stored_hash))
            return False  # every verify fails → 401 branch

        current, _ = _make_user_login(login_as, _hashed_passwords)
        # Patch AFTER login (login also routes through verify_password —
        # an always-False fake would break login_as itself).
        monkeypatch.setattr(service_module, "verify_password", fake_verify)
        resp = _call(current, current="whatever-wrong")

        assert resp.status_code == 401
        assert ("whatever-wrong", DUMMY_HASH) in calls

    def test_new_password_policy_violation_422(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        current, _ = _make_user_login(login_as, _hashed_passwords)

        resp = _call(current, new="short")

        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == ErrorCode.PASSWORD_POLICY.value

    def test_success_204_current_session_alive_others_deleted(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        current, other = _make_user_login(login_as, _hashed_passwords)
        current_token = _token_of(current)
        other_token = _token_of(other)
        user_id = current.get("/api/v1/my").json()["id"]
        rows_before = query_db(
            f"SELECT token FROM sessions WHERE user_id = '{user_id}'"
        )
        assert {r["token"] for r in rows_before} == {current_token, other_token}

        resp = _call(current)

        assert resp.status_code == 204
        # Current session survives…
        assert current.get("/api/v1/my").status_code == 200
        # …and only its row remains among the two.
        rows_after = query_db(
            f"SELECT token FROM sessions WHERE user_id = '{user_id}'"
        )
        assert [r["token"] for r in rows_after] == [current_token]

    def test_success_lockout_ladder_untouched(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        """D6: change-password does not feed the login lockout ladder."""
        current, _ = _make_user_login(login_as, _hashed_passwords)
        user_id = current.get("/api/v1/my").json()["id"]

        resp = _call(current)

        assert resp.status_code == 204
        row = query_db(
            f"SELECT failed_login_attempts, lock_level, locked_until "
            f"FROM users WHERE id = '{user_id}'"
        )[0]
        assert row["failed_login_attempts"] == 0
        assert row["lock_level"] == 0
        assert row["locked_until"] is None

    def test_wrong_current_does_not_delete_sessions_or_change_hash(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        current, other = _make_user_login(login_as, _hashed_passwords)
        other_token = _token_of(other)
        user_id = current.get("/api/v1/my").json()["id"]
        hash_before = query_db(
            f"SELECT password_hash FROM users WHERE id = '{user_id}'"
        )[0]["password_hash"]

        resp = _call(current, current="wrong-old-password")

        assert resp.status_code == 401
        # Nothing changed: hash intact, the other session still resolves.
        hash_after = query_db(
            f"SELECT password_hash FROM users WHERE id = '{user_id}'"
        )[0]["password_hash"]
        assert hash_after == hash_before
        assert other.get("/api/v1/my").status_code == 200

    def test_new_password_active_after_change(
        self, api_client, login_as, _hashed_passwords, anon,
    ) -> None:
        """The stored hash is replaced: old password stops working."""
        current, _ = _make_user_login(login_as, _hashed_passwords)
        phone = current.get("/api/v1/my").json()["phone"]

        assert _call(current).status_code == 204

        old = anon.post(
            "/api/v1/auth/login", json={"phone": phone, "password": PASSWORD}
        )
        new = anon.post(
            "/api/v1/auth/login", json={"phone": phone, "password": "fresh-horse-2"}
        )
        assert old.status_code == 401
        assert new.status_code == 200

    def test_no_session_401(self, anon) -> None:
        resp = anon.post(
            ENDPOINT, json={"current_password": PASSWORD, "new_password": "fresh-horse-2"}
        )
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── #845: the card identity is read from /my after login (not the login body)


class TestCardIdentityAfterLogin:
    def test_login_body_has_no_master_and_my_shows_avatar(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        phone = f"+7999{_uuid7()}"
        staff_id = api_client.post(
            "/api/v1/staff",
            json={
                "first_name": "Мария",
                "last_name": "Иванова",
                "avatar_url": "/api/v1/files/avatar/some.jpg",
                "master": {"specialty": "живопись", "color": "#5B8C7A"},
            },
        ).json()["id"]
        insert_user(
            phone, _hashed_passwords["old"], role="master", master_id=staff_id
        )
        client = login_as(phone, PASSWORD)

        assert "master" not in _login_body(client, phone)

        body = client.get("/api/v1/my/master").json()
        assert body["first_name"] == "Мария"
        assert body["last_name"] == "Иванова"
        assert body["avatar_url"] == "/api/v1/files/avatar/some.jpg"

    def test_no_card_identity_is_null(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        """T4 via login: no card → identity null, login body has no master."""
        phone = f"+7999{_uuid7()}"
        insert_user(phone, _hashed_passwords["old"], role="admin")
        client = login_as(phone, PASSWORD)

        body = _login_body(client, phone)
        assert body["user"]["master_id"] is None
        assert "master" not in body

        my = client.get("/api/v1/my/admin").json()
        assert my["first_name"] is None
        assert my["avatar_url"] is None

    def test_archived_card_login_still_works_and_shows_name(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        """T7c + T3 display: archiving the CARD keeps the account's login
        working (archive_user=False) and /my still shows the name."""
        staff_id = api_client.post(
            "/api/v1/staff",
            json={
                "first_name": "Ольга",
                "last_name": "Петрова",
                "avatar_url": "/api/v1/files/avatar/old.png",
                "master": {"specialty": "керамика", "color": "#5B8C7A"},
            },
        ).json()["id"]
        archived = api_client.post(
            f"/api/v1/staff/{staff_id}/archive",
            json={"archive_master": False, "archive_user": False},
        )
        assert archived.status_code == 200, archived.text

        phone = f"+7999{_uuid7()}"
        insert_user(
            phone, _hashed_passwords["old"], role="master", master_id=staff_id
        )
        client = login_as(phone, PASSWORD)

        body = client.get("/api/v1/my/master").json()
        assert body["first_name"] == "Ольга"
        assert body["avatar_url"] == "/api/v1/files/avatar/old.png"
        assert body["has_staff"] is False


class TestArchivedAccountInvariant:
    """#845 T7a/T7b/T7d: only an ACTIVE account can log in or stay logged
    in; archiving the card alone (archive_user=false) does not block."""

    def test_archived_account_login_same_error_as_unknown_phone(
        self, api_client, _hashed_passwords,
    ) -> None:
        phone = f"+7999{_uuid7()}"
        insert_user(phone, _hashed_passwords["old"], role="admin")
        query_db_params("UPDATE users SET is_active = 0 WHERE phone = :p", {"p": phone})

        archived = api_client.post(
            "/api/v1/auth/login", json={"phone": phone, "password": PASSWORD},
        )
        unknown = api_client.post(
            "/api/v1/auth/login",
            json={"phone": f"+7999{_uuid7()}", "password": PASSWORD},
        )
        assert archived.status_code == unknown.status_code == 401
        assert archived.json() == unknown.json()

    def test_live_session_of_archived_account_is_refused(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        phone = f"+7999{_uuid7()}"
        insert_user(phone, _hashed_passwords["old"], role="admin")
        client = login_as(phone, PASSWORD)
        assert client.get("/api/v1/my/admin").status_code == 200

        query_db_params("UPDATE users SET is_active = 0 WHERE phone = :p", {"p": phone})

        resp = client.get("/api/v1/my/admin")
        assert resp.status_code == 401, resp.text

    def test_archiving_card_with_account_revokes_session(
        self, api_client, login_as, _hashed_passwords,
    ) -> None:
        staff_id = api_client.post(
            "/api/v1/staff",
            json={"first_name": "Анна", "last_name": "Смирнова",
                  "master": {"specialty": "керамика", "color": "#5B8C7A"}},
        ).json()["id"]
        phone = f"+7999{_uuid7()}"
        insert_user(phone, _hashed_passwords["old"], role="master", master_id=staff_id)
        client = login_as(phone, PASSWORD)
        assert client.get("/api/v1/my/master").status_code == 200

        archived = api_client.post(
            f"/api/v1/staff/{staff_id}/archive",
            json={"archive_master": True, "archive_user": True},
        )
        assert archived.status_code == 200, archived.text

        assert client.get("/api/v1/my/master").status_code == 401
