"""GH #611 Task 6.3 — ``archive_user``: deactivation + BOTH-audience
revocation; Client-card archive stays archive-proof.

Spec §3.4 (approved through gate C): «Флаг archive_user при архивации
Staff остаётся действием над User. Если он включён, User деактивируется
и все её сессии обеих аудиторий становятся недействительными; если
выключен, учётка остаётся активной согласно нынешнему контракту.
Клиентский доступ деактивированной User закрывается полностью: гарды не
резолвят неактивную User, а повторная доставка кода ей тихо
пропускается — войти не сможет ни одним способом до реактивации.»

Coverage split (no duplication with the pinned matrix C6
``test_archive_user_revokes_all_sessions_both_audiences`` — that one
owns «deactivate + zero rows + client cookie 401»):

* flag OFF → the previous contract byte-unchanged (account active,
  both audiences' sessions intact, both surfaces answer);
* flag ON → password login refused (AUTH_INVALID_CREDENTIALS), no
  session issued;
* flag ON → client code delivery silently skipped (the uniform empty
  202, no otp_codes row) and ``/my`` unreachable — no way in until
  reactivation;
* reactivation (``is_active`` back to 1) → password login works again;
* archiving the CLIENT card of the combined account stays archive-proof
  (#499, spec §7 scenario 7): the account, both sessions and both
  surfaces are untouched.

All tests ride the REAL staff password login / archive API on a combined
account (one user, staff + client cards, one session per audience — the
raw ``_insert_session`` helper mints the client row; spec §7: «проверки
строк SQL (сессии, связи) живут в интеграционных тестах»).

Spec: docs/specs/2026-11-19-shared-account-personas-611-design.md §3.4,
§7 scenario 7; domain rules: docs/domain-rules/deletion.md,
docs/domain-rules/staff.md (Увольнение), docs/domain-rules/clients.md
(archive-proof).
"""

from __future__ import annotations

import functools
import secrets
import uuid as _uuid

import pytest

from src.errors import ErrorCode
from tests.conftest import insert_master_user, query_db, query_db_params

pytestmark = pytest.mark.api

STAFF_COOKIE = "memo_staff_session"
CLIENT_COOKIE = "memo_client_session"

LOGIN_URL = "/api/v1/auth/login"
OTP_REQUEST_URL = "/api/v1/auth/otp/request"
MY_URL = "/api/v1/my"
MY_CLIENT_URL = "/api/v1/my/client"
STAFF_SURFACE_URL = "/api/v1/locations/all"  # the matrix staff-side probe

PASSWORD = "staff-pass-123"


# ─── helpers (the module-local direct-SQL pattern of the matrix suite) ────────


def _phone() -> str:
    """Unique digits-only Russian phone (+7 + 10 digits)."""
    return f"+7999{_uuid.uuid4().int % 10_000_000:07d}"


@functools.cache
def _password_hash(password: str) -> str:
    """Cached Argon2 hash — the conftest ``_admin_hash`` precedent."""
    from src.auth.passwords import hash_password

    return hash_password(password)


def _insert_client_card(phone: str, name: str | None = "Совмещённая") -> str:
    """Direct-SQL client-card row → id (the matrix ``_insert_client_card``)."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, 1, datetime('now'), datetime('now'))",
        {"id": card_id, "name": name, "phone": phone},
    )
    return card_id


def _combined_account() -> dict:
    """The shared-account shape: ONE user (role=master, with a password)
    holding BOTH cards — a staff card (staff.user_id) and a client card
    (clients.user_id) — under the same phone."""
    phone = _phone()
    card_id = _insert_client_card(phone)
    row = insert_master_user(phone, _password_hash(PASSWORD))
    query_db_params(
        "UPDATE clients SET user_id = :u WHERE id = :c",
        {"u": row["id"], "c": card_id},
    )
    return {**row, "phone": phone, "card_id": card_id}


def _insert_session(user_id: str, audience: str) -> str:
    """Mint a session row directly with an EXPLICIT audience (the matrix
    helper — the column is NOT NULL, deadlines +7d/+30d)."""
    token = secrets.token_urlsafe(32)
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, "
        "last_extended_at, idle_deadline, absolute_deadline) VALUES "
        "(:t, :u, :a, datetime('now'), datetime('now'), "
        "datetime('now', '+7 days'), datetime('now', '+30 days'))",
        {"t": token, "u": user_id, "a": audience},
    )
    return token


def _session_rows(user_id: str) -> dict[str, str]:
    """{token: audience} for the user — the direct-SQL probe."""
    rows = query_db(
        "SELECT token, audience FROM sessions "
        f"WHERE user_id = '{user_id}'"
    )
    return {r["token"]: r["audience"] for r in rows}


def _jar(client, **cookies):
    """Fresh cookie jar carrying exactly the given cookies."""
    client.cookies.clear()
    for name, value in cookies.items():
        client.cookies.set(name, value)
    return client


def _staff_login(client, phone: str, password: str) -> str:
    """Password login → the staff session token from THIS response."""
    resp = client.post(LOGIN_URL, json={"phone": phone, "password": password})
    assert resp.status_code == 200, (
        f"staff login failed: {resp.status_code}: {resp.text}"
    )
    token = resp.cookies.get(STAFF_COOKIE)
    assert token, "staff login must set the staff cookie"
    return token


def _otp_rows(phone: str) -> list[dict]:
    return query_db(f"SELECT * FROM otp_codes WHERE phone = '{phone}'")


def _assert_unauthorized(resp) -> None:
    assert resp.status_code == 401, resp.text
    assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


# ─── fixtures (the OTP-suite pattern) ─────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_otp_counters():
    """Isolate the module-level in-memory rate counters between tests."""
    from src.auth import service as service_module

    service_module._FAILURE_COUNTERS.clear()
    service_module._OTP_PHONES_PER_IP.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()
    service_module._OTP_PHONES_PER_IP.clear()


@pytest.fixture
def dev_transport(monkeypatch):
    """ENV=development + OTP_TRANSPORT=dev → dev_code on otp/request."""
    from src.core.config import settings

    monkeypatch.setattr(settings, "ENV", "development")
    monkeypatch.setattr(settings, "OTP_TRANSPORT", "dev")


# ─── A. flag OFF — the previous contract unchanged (spec §3.4) ────────────────


def test_archive_user_off_keeps_account_and_sessions(api_client) -> None:
    """``archive_user=false`` — the dismissal checkbox semantics: the
    account stays ACTIVE and BOTH audiences' sessions stay intact; both
    surfaces keep answering (the staff card itself is archived — that is
    the person flag, not the account's)."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"

    _jar(api_client, **{STAFF_COOKIE: admin_token})
    resp = api_client.post(
        f"/api/v1/staff/{account['staff_id']}/archive",
        json={"archive_master": False, "archive_user": False},
    )
    assert resp.status_code == 200, resp.text

    active = query_db(f"SELECT is_active FROM users WHERE id = '{account['id']}'")
    assert active[0]["is_active"] == 1, "the unchecked account stays active"
    rows = _session_rows(account["id"])
    assert rows == {staff_token: "staff", client_token: "client"}, (
        "the unchecked flag must not touch any session"
    )

    _jar(api_client, **{STAFF_COOKIE: staff_token})
    assert api_client.get(STAFF_SURFACE_URL).status_code == 200
    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get(MY_CLIENT_URL).status_code == 200
    assert api_client.get(MY_URL).status_code == 200


# ─── B. flag ON — no way in until reactivation (spec §3.4) ────────────────────


def test_archived_user_password_login_refused(api_client) -> None:
    """After the archive_user dismissal the password login refuses the
    deactivated account (AUTH_INVALID_CREDENTIALS) and issues no session.
    RED today: the account stays active, the login succeeds."""
    account = _combined_account()
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"

    _jar(api_client, **{STAFF_COOKIE: admin_token})
    resp = api_client.post(f"/api/v1/staff/{account['staff_id']}/archive")
    assert resp.status_code == 200, resp.text

    active = query_db(f"SELECT is_active FROM users WHERE id = '{account['id']}'")
    assert active[0]["is_active"] == 0, "the account is deactivated"

    _jar(api_client)  # drop the admin cookie — the login must stand alone
    login = api_client.post(
        LOGIN_URL, json={"phone": account["phone"], "password": PASSWORD},
    )
    assert login.status_code == 401, (
        f"a deactivated account must not password-login: "
        f"{login.status_code}: {login.text}"
    )
    assert login.json()["detail"]["code"] == ErrorCode.AUTH_INVALID_CREDENTIALS.value
    assert _session_rows(account["id"]) == {}, "no session may be issued"


def test_archived_user_code_delivery_silently_skipped(
    api_client, dev_transport,
) -> None:
    """Re-delivery of the login code to a User deactivated via
    ``archive_user`` is silently skipped: the uniform empty 202 (no
    dev_code), no otp_codes row — and ``/my`` stays unreachable.
    RED today: the account is still active → a code is delivered."""
    account = _combined_account()
    client_token = _insert_session(account["id"], "client")
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"

    _jar(api_client, **{STAFF_COOKIE: admin_token})
    resp = api_client.post(f"/api/v1/staff/{account['staff_id']}/archive")
    assert resp.status_code == 200, resp.text

    req = api_client.post(OTP_REQUEST_URL, json={"phone": account["phone"]})
    assert req.status_code == 202, req.text
    assert req.json() == {}, "no dev_code for a deactivated account"
    assert _otp_rows(account["phone"]) == [], "no code row must be written"

    _jar(api_client, **{CLIENT_COOKIE: client_token})
    _assert_unauthorized(api_client.get(MY_URL))


def test_reactivated_user_logs_in_again(api_client) -> None:
    """The «до реактивации» boundary: flipping ``is_active`` back restores
    the password login (a fresh staff session is issued — the archive
    revoked every old one). RED today: the archive does not deactivate."""
    account = _combined_account()
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"

    _jar(api_client, **{STAFF_COOKIE: admin_token})
    resp = api_client.post(f"/api/v1/staff/{account['staff_id']}/archive")
    assert resp.status_code == 200, resp.text

    active = query_db(f"SELECT is_active FROM users WHERE id = '{account['id']}'")
    assert active[0]["is_active"] == 0, "the account is deactivated"

    query_db_params(
        "UPDATE users SET is_active = 1 WHERE id = :u", {"u": account["id"]},
    )
    _jar(api_client)
    token = _staff_login(api_client, account["phone"], PASSWORD)
    rows = _session_rows(account["id"])
    assert rows.get(token) == "staff", "the fresh staff session is issued"


# ─── C. Client-card archive stays archive-proof (#499, §7 scenario 7) ─────────


def test_client_card_archive_stays_archive_proof(api_client) -> None:
    """Archiving the CLIENT card of a combined account touches nothing:
    the account stays active, both sessions survive, the client surface
    and the password login keep working (the #499 archive-proof rule)."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"

    resp = api_client.post(f"/api/v1/clients/{account['card_id']}/archive")
    assert resp.status_code == 200, resp.text

    active = query_db(f"SELECT is_active FROM users WHERE id = '{account['id']}'")
    assert active[0]["is_active"] == 1, "the account is untouched"
    rows = _session_rows(account["id"])
    assert rows == {staff_token: "staff", client_token: "client"}, (
        "archiving a Client card must not revoke any session"
    )

    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get(MY_CLIENT_URL).status_code == 200
    _jar(api_client)
    assert _staff_login(api_client, account["phone"], PASSWORD)
