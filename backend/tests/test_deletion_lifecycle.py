"""GH #611 Task 6 subtask 2 — deletion lifecycle (spec §3.4 + §8, scenario 7
deletion half): conditional hard-delete of Staff/Client cards + the
last-card account teardown.

The deletion contract under «одна учётка, две персоны»:

- deleting ONE of two linked cards keeps the User, its settings and the
  other persona: the dying card's ``user_id`` is cleared, the other
  card's link survives;
- the STAFF-card delete additionally (a) revokes every STAFF-audience
  session of the account — a departing employee leaves no live staff
  access — and (b) strips the staff role (``User.role`` → NULL); the
  client link, client-session rows and the client login survive;
- the CLIENT-card delete touches nothing else: client-session ROWS are
  preserved (the surface closes because the resolver demands a live
  Client-card link — the #499 archive-proof asymmetry: role, settings,
  staff sessions and the staff password login all survive);
- deleting the LAST linked card tears the account down in ONE
  transaction: the card link cleared → all Sessions → UserProfile →
  UserSettings → User → the card; password-setup tokens die by CASCADE,
  ``audit_logs.user_id`` is nulled with the records KEPT;
- the DB forbids deleting a User that still has a live card link or a
  live Session (immediate FK enforcement).

Pins are direct SQL on the affected tables (the session-audience-matrix
pattern); the deletions ride the real API (staff: the deferred-delete
commit ``{"expected": {}}``; client: the same contract).

Spec: docs/specs/2026-11-19-shared-account-personas-611-design.md §3.4,
§7 (scenario 7), §8 (lifecycle); domain rules: docs/domain-rules/
deletion.md, staff.md (Users edge), clients.md (Users edge).
"""

from __future__ import annotations

import functools
import hashlib
import secrets
import sqlite3
import uuid as _uuid

import pytest

from src.errors import ErrorCode
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

STAFF_COOKIE = "memo_staff_session"
CLIENT_COOKIE = "memo_client_session"

LOGIN_URL = "/api/v1/auth/login"
OTP_REQUEST_URL = "/api/v1/auth/otp/request"
OTP_VERIFY_URL = "/api/v1/auth/otp/verify"
MY_CLIENT_URL = "/api/v1/my/client"

PASSWORD = "staff-pass-123"


# ─── helpers (the direct-SQL conftest pattern) ────────────────────────────────


def _phone() -> str:
    """Unique digits-only Russian phone (+7 + 10 digits)."""
    return f"+7999{_uuid.uuid4().int % 10_000_000:07d}"


@functools.cache
def _password_hash(password: str) -> str:
    """Cached Argon2 hash — the conftest ``_admin_hash`` precedent."""
    from src.auth.passwords import hash_password

    return hash_password(password)


def _insert_client_card(phone: str) -> str:
    """Direct-SQL client-card row → id (the session-matrix pattern)."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, 1, datetime('now'), datetime('now'))",
        {"id": card_id, "name": "Совмещённая", "phone": phone},
    )
    return card_id


def _insert_staff_card() -> str:
    """Direct-SQL staff-card row (no masters extension) → id."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO staff (id, first_name, last_name, sort_order, is_active, "
        "created_at, updated_at) VALUES "
        "(:id, 'Уходящий', 'Сотрудник', 0, 1, datetime('now'), datetime('now'))",
        {"id": card_id},
    )
    return card_id


def _combined_account(role: str = "master") -> dict:
    """The shared-account shape: ONE user holding BOTH cards — a staff
    card (``staff.user_id``) and a client card (``clients.user_id``) —
    under the same unique phone. Returns {id, phone, staff_id, client_id}.

    ``insert_user`` writes both card links and (GH #319 §5.5) the
    UserSettings defaults row.
    """
    phone = _phone()
    client_card = _insert_client_card(phone)
    staff_card = _insert_staff_card()
    user = insert_user(
        phone,
        _password_hash(PASSWORD),
        role=role,
        master_id=staff_card,
        client_id=client_card,
    )
    return {**user, "staff_id": staff_card, "client_id": client_card}


def _insert_session(user_id: str, audience: str) -> str:
    """Mint a session row directly with an EXPLICIT audience and the
    :func:`new_session` deadline math (the session-matrix helper)."""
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
    rows = query_db(f"SELECT token, audience FROM sessions WHERE user_id = '{user_id}'")
    return {r["token"]: r["audience"] for r in rows}


def _seed_profile(user_id: str) -> str:
    """Direct-SQL user_profiles row (the private «Мои данные» half)."""
    profile_id = str(_uuid.uuid4())
    query_db_params(
        "INSERT INTO user_profiles (id, user_id, patronymic, created_at, updated_at) "
        "VALUES (:i, :u, 'Тестович', datetime('now'), datetime('now'))",
        {"i": profile_id, "u": user_id},
    )
    return profile_id


def _seed_audit_row(user_id: str) -> str:
    """Direct-SQL audit_logs row authored by the user → the row id."""
    row_id = str(_uuid.uuid4())
    query_db_params(
        "INSERT INTO audit_logs (id, created_at, user_id, user_role, action, "
        "entity, entity_id, entity_label) VALUES "
        "(:i, datetime('now'), :u, 'master', 'update', 'clients', NULL, 'X')",
        {"i": row_id, "u": user_id},
    )
    return row_id


def _seed_setup_token(user_id: str) -> str:
    """Seed a live password-setup row (digest-of-raw) → the RAW token."""
    raw = secrets.token_urlsafe(48)
    digest = hashlib.sha256(raw.encode()).hexdigest()
    query_db_params(
        "INSERT INTO password_setup_tokens "
        "(token, user_id, expires_at, used_at, created_at) VALUES "
        "(:t, :u, datetime('now', '+24 hours'), NULL, datetime('now'))",
        {"t": digest, "u": user_id},
    )
    return raw


def _delete_staff_card(api_client, staff_id: str) -> None:
    """The deferred-delete commit over a clean card (auto deps only)."""
    resp = api_client.request(
        "DELETE",
        f"/api/v1/staff/{staff_id}",
        json={"expected": {}},
    )
    assert resp.status_code == 204, f"staff delete failed: {resp.text}"


def _delete_client_card(api_client, client_id: str) -> None:
    """The deferred-delete commit over a dep-free client card."""
    resp = api_client.request(
        "DELETE",
        f"/api/v1/clients/{client_id}",
        json={"expected": {}},
    )
    assert resp.status_code == 204, f"client delete failed: {resp.text}"


def _jar(client, **cookies):
    """Fresh cookie jar carrying exactly the given cookies."""
    client.cookies.clear()
    for name, value in cookies.items():
        client.cookies.set(name, value)
    return client


def _assert_unauthorized(resp) -> None:
    assert resp.status_code == 401, resp.text
    assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value


@pytest.fixture
def dev_transport(monkeypatch):
    """ENV=development + OTP_TRANSPORT=dev → dev_code on otp/request."""
    from src.core.config import settings

    monkeypatch.setattr(settings, "ENV", "development")
    monkeypatch.setattr(settings, "OTP_TRANSPORT", "dev")


# ─── staff-card delete, BOTH links (scenario 7, deletion half) ────────────────


def test_delete_staff_card_keeps_account_revokes_staff_sessions(
    api_client,
    dev_transport,
) -> None:
    """Deleting the STAFF card of a combined account: the account, its
    settings, the client link and the client persona all survive; the
    staff-audience sessions are revoked; the staff role is stripped.

    Spec §3.4: «Удаление Staff-карточки снимает её staff-роль с
    оставшейся User; клиентская связь и client-вход сохраняются»."""
    acc = _combined_account(role="master")
    staff_token = _insert_session(acc["id"], "staff")
    client_token = _insert_session(acc["id"], "client")
    assert set(_session_rows(acc["id"]).values()) == {"staff", "client"}

    _delete_staff_card(api_client, acc["staff_id"])

    # The card is gone; the client link survives intact.
    assert query_db(f"SELECT id FROM staff WHERE id = '{acc['staff_id']}'") == []
    link = query_db(f"SELECT user_id FROM clients WHERE id = '{acc['client_id']}'")
    assert link and link[0]["user_id"] == acc["id"], "client link preserved"

    # The account survives; the staff role is stripped (client persona
    # = the absence of a staff role).
    user = query_db(f"SELECT role, is_active FROM users WHERE id = '{acc['id']}'")
    assert user and user[0]["is_active"] == 1, "the account survives"
    assert user[0]["role"] is None, "the staff role is stripped"

    # Settings survive (death of a card ≠ death of the account).
    assert query_db(f"SELECT id FROM user_settings WHERE user_id = '{acc['id']}'"), (
        "UserSettings survive"
    )

    # Session revocation is audience-scoped: staff rows die, the client
    # row survives.
    rows = _session_rows(acc["id"])
    assert staff_token not in rows, "staff sessions are revoked"
    assert rows.get(client_token) == "client", "client session survives"

    # The client login still works end-to-end.
    req = api_client.post(OTP_REQUEST_URL, json={"phone": acc["phone"]})
    assert req.status_code == 202, req.text
    code = req.json().get("dev_code")
    assert code, f"dev transport must surface dev_code: {req.text}"
    _jar(api_client)
    verify = api_client.post(
        OTP_VERIFY_URL,
        json={"phone": acc["phone"], "code": code},
    )
    assert verify.status_code == 200, verify.text
    fresh = verify.cookies.get(CLIENT_COOKIE)
    assert fresh, "client login must set the client cookie"
    _jar(api_client, **{CLIENT_COOKIE: fresh})
    assert api_client.get(MY_CLIENT_URL).status_code == 200


def test_delete_staff_card_last_link_tears_down_account(
    api_client,
) -> None:
    """Deleting the LAST linked card (a staff card, no client card) tears
    the whole account down in ONE transaction: card link cleared → all
    Sessions → UserProfile → UserSettings → User → the card.

    «Прочие ссылки на users.id обрабатываются по их собственным правилам»:
    password-setup tokens die by CASCADE; ``audit_logs.user_id`` is
    nulled with the records KEPT."""
    phone = _phone()
    staff_card = _insert_staff_card()
    user = insert_user(
        phone,
        _password_hash(PASSWORD),
        role="master",
        master_id=staff_card,
    )
    _insert_session(user["id"], "staff")
    _insert_session(user["id"], "client")
    profile_id = _seed_profile(user["id"])
    audit_row = _seed_audit_row(user["id"])
    _seed_setup_token(user["id"])
    settings_id = query_db(f"SELECT id FROM user_settings WHERE user_id = '{user['id']}'")[0]["id"]

    _delete_staff_card(api_client, staff_card)

    assert query_db(f"SELECT id FROM staff WHERE id = '{staff_card}'") == []
    assert query_db(f"SELECT id FROM users WHERE id = '{user['id']}'") == [], (
        "the last-card delete removes the User"
    )
    assert query_db(f"SELECT id FROM user_settings WHERE id = '{settings_id}'") == [], (
        "UserSettings die with the account"
    )
    assert query_db(f"SELECT id FROM user_profiles WHERE id = '{profile_id}'") == [], (
        "UserProfile dies with the account"
    )
    assert _session_rows(user["id"]) == {}, "ALL sessions die (both audiences)"
    assert (
        query_db(f"SELECT token FROM password_setup_tokens WHERE user_id = '{user['id']}'") == []
    ), "the setup token dies by CASCADE"
    kept = query_db(f"SELECT user_id FROM audit_logs WHERE id = '{audit_row}'")
    assert kept and kept[0]["user_id"] is None, "the audit record is kept with user_id nulled"


def test_delete_client_card_keeps_account_sessions_and_role(
    api_client,
) -> None:
    """Deleting the CLIENT card of a combined account: the account, its
    role, settings, the staff link and BOTH session rows survive; the
    preserved client row no longer authenticates (no Client-card link).

    Spec §3.4: «Если у User остаётся связь с карточкой другого типа,
    User, UserSettings и оставшиеся сессии сохраняются»."""
    acc = _combined_account(role="master")
    staff_token = _insert_session(acc["id"], "staff")
    client_token = _insert_session(acc["id"], "client")

    _delete_client_card(api_client, acc["client_id"])

    # The client card is gone; the staff link survives intact.
    assert query_db(f"SELECT id FROM clients WHERE id = '{acc['client_id']}'") == []
    link = query_db(f"SELECT user_id FROM staff WHERE id = '{acc['staff_id']}'")
    assert link and link[0]["user_id"] == acc["id"], "staff link preserved"

    # The account, its STAFF role and its settings survive untouched.
    user = query_db(f"SELECT role, is_active FROM users WHERE id = '{acc['id']}'")
    assert user and user[0]["is_active"] == 1, "the account survives"
    assert user[0]["role"] == "master", "the staff role is NOT touched"
    assert query_db(f"SELECT id FROM user_settings WHERE user_id = '{acc['id']}'"), (
        "UserSettings survive"
    )

    # NO revocation on this side: both session ROWS survive.
    rows = _session_rows(acc["id"])
    assert rows.get(staff_token) == "staff", "staff sessions preserved"
    assert rows.get(client_token) == "client", "client session ROW preserved"

    # The staff login still works end-to-end.
    _jar(api_client)
    login = api_client.post(
        LOGIN_URL,
        json={"phone": acc["phone"], "password": PASSWORD},
    )
    assert login.status_code == 200, login.text

    # But the preserved client row no longer authenticates: the client
    # persona requires a live Client-card link.
    _jar(api_client, **{CLIENT_COOKIE: client_token})
    _assert_unauthorized(api_client.get(MY_CLIENT_URL))


def test_delete_client_card_last_link_tears_down_account(
    api_client,
) -> None:
    """Deleting the LAST linked card (a client card, no staff card) tears
    the whole account down in ONE transaction — the client-only account
    (role NULL, passwordless) dies with its card."""
    phone = _phone()
    client_card = _insert_client_card(phone)
    user = insert_user(phone, None, role=None, client_id=client_card)
    _insert_session(user["id"], "client")

    _delete_client_card(api_client, client_card)

    assert query_db(f"SELECT id FROM clients WHERE id = '{client_card}'") == []
    assert query_db(f"SELECT id FROM users WHERE id = '{user['id']}'") == []
    assert query_db(f"SELECT id FROM user_settings WHERE user_id = '{user['id']}'") == []
    assert _session_rows(user["id"]) == {}


# ─── FK guard: a User with a live link or Session cannot be deleted ───────────


def _hard_delete_user_raw(user_id: str) -> None:
    """DELETE the users row on a connection with FK enforcement ON."""
    conn = sqlite3.connect(query_db.__globals__["_db_file"].name)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(f"DELETE FROM users WHERE id = '{user_id}'")
        conn.commit()
    finally:
        conn.close()


def test_fk_forbids_deleting_user_with_live_link_or_session(api_client) -> None:
    """«Удаление User с живой ссылкой или Session запрещено FK»: immediate
    enforcement on both link shapes — the teardown's deletion order (link
    cleared and sessions deleted BEFORE the User row) is what makes the
    scenario legal."""
    acc = _combined_account(role="master")
    _insert_session(acc["id"], "staff")

    # A live session alone blocks the delete.
    with pytest.raises(sqlite3.IntegrityError):
        _hard_delete_user_raw(acc["id"])

    # Sessions gone, but the links remain — still blocked.
    query_db_params("DELETE FROM sessions WHERE user_id = :u", {"u": acc["id"]})
    with pytest.raises(sqlite3.IntegrityError):
        _hard_delete_user_raw(acc["id"])

    # Staff link cleared — the client link still blocks.
    query_db_params("UPDATE staff SET user_id = NULL WHERE id = :c", {"c": acc["staff_id"]})
    with pytest.raises(sqlite3.IntegrityError):
        _hard_delete_user_raw(acc["id"])

    # Client link cleared — the settings row (FK, no ondelete) still blocks.
    query_db_params("UPDATE clients SET user_id = NULL WHERE id = :c", {"c": acc["client_id"]})
    with pytest.raises(sqlite3.IntegrityError):
        _hard_delete_user_raw(acc["id"])

    # Every reference gone (settings last) — the delete finally goes through.
    query_db_params("DELETE FROM user_settings WHERE user_id = :u", {"u": acc["id"]})
    _hard_delete_user_raw(acc["id"])
    assert query_db(f"SELECT id FROM users WHERE id = '{acc['id']}'") == []
