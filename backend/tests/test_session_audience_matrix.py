"""GH #611 Task 2 subtask 1 — RED: session audience matrix, cross-cookie
401 WITHOUT idle extension, combined-account guards, client-only password
refusal.

The target contract (docs/specs/2026-11-19-shared-account-personas-611-design.md
§3.2 + the revocation matrix):

- ONE user may hold sessions of BOTH audiences simultaneously; the
  issuing site stamps the audience explicitly — the staff password login
  issues ``'staff'``, the client-login finalizer (OTP and call confirm
  converge here) issues ``'client'``;
- the resolver receives the EXPECTED audience from the guard and checks
  the match BEFORE the idle-extension write and BEFORE the audit-actor
  staging: a mismatching / foreign / unknown token is the plain 401
  ``AUTH_UNAUTHORIZED`` with NO side effects (no extension, no delete,
  no journal row, no new row);
- the revocation matrix, per operation — exact remaining sets asserted
  by direct SQL on the ``sessions`` table:
      staff password login  → the PRESENTED staff session only;
                              client-audience rows are untouched
      client login          → nothing (no rotation)
      logout                → the tokens presented in each arrived
                              cookie (one per cookie, both read)
      password change       → all sessions EXCEPT the current staff one
      setup link / archive_user → ALL sessions (both audiences)
- ``require_client_session`` stops relying on ``User.role == client``:
  the requirements are audience=client + an active user + a Client-card
  link (the staff-role guards keep their admin/master contract);
- the staff password login refuses a client-only account (role stored
  NULL) EVEN when a stray password_hash is present.

Only A (scenario 2) and D keep the REAL OTP client login — they exercise
the client-login issuance end to end and stay RED until #611 Task 3.2
(the OTP staff-phone predicate + the shared-account finalizer reuse).
Every other test stamps client-audience rows via the raw
:func:`_insert_session` helper so Task 2 (resolver/guards/revocation
matrix) can reach its own GREEN without the Task 3.2 OTP flow; staff
rows ride the real password login only where the test is about login
(C1, E, D) — elsewhere they are raw ``'staff'`` rows.

Spec: docs/specs/2026-11-19-shared-account-personas-611-design.md §3.2,
scenarios 2/3/8; domain rules: docs/domain-rules/auth.md (Sessions)
"""

from __future__ import annotations

import functools
import hashlib
import secrets
import uuid as _uuid

import pytest

from src.errors import ErrorCode
from tests.conftest import insert_master_user, insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

STAFF_COOKIE = "memo_staff_session"
CLIENT_COOKIE = "memo_client_session"

LOGIN_URL = "/api/v1/auth/login"
LOGOUT_URL = "/api/v1/auth/logout"
CHANGE_PASSWORD_URL = "/api/v1/auth/change-password"
PASSWORD_SETUP_URL = "/api/v1/auth/password-setup"
OTP_REQUEST_URL = "/api/v1/auth/otp/request"
OTP_VERIFY_URL = "/api/v1/auth/otp/verify"

PASSWORD = "staff-pass-123"
NEW_PASSWORD = "new-staff-pass-456"


# ─── helpers (module-level, the direct-SQL conftest pattern) ──────────────────


def _phone() -> str:
    """Unique digits-only Russian phone (+7 + 10 digits)."""
    return f"+7999{_uuid.uuid4().int % 10_000_000:07d}"


@functools.cache
def _password_hash(password: str) -> str:
    """Cached Argon2 hash — the conftest ``_admin_hash`` precedent."""
    from src.auth.passwords import hash_password

    return hash_password(password)


def _insert_client_card(phone: str, name: str | None = "Совмещённая") -> str:
    """Direct-SQL client-card row → id (the ``_insert_client_card`` pattern
    of tests/test_client_session_api.py, minus its dead users.client_id)."""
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


def _staff_login(client, phone: str, password: str) -> str:
    """Password login → the staff session token from THIS response.

    ``resp.cookies`` (this response's set-cookie only), not the jar: a
    second login on a jar that already carries a manually set staff
    cookie would leave two same-name cookies (manual vs extracted
    domain) and ``client.cookies.get`` would raise CookieConflict.
    """
    resp = client.post(LOGIN_URL, json={"phone": phone, "password": password})
    assert resp.status_code == 200, (
        f"staff login failed: {resp.status_code}: {resp.text}"
    )
    token = resp.cookies.get(STAFF_COOKIE)
    assert token, "staff login must set the staff cookie"
    return token


def _client_otp_login(client, phone: str) -> str:
    """OTP request + verify → the client session token from the jar.

    Used ONLY by the real-flow issuance scenarios (A, D): every other
    test stamps client rows via :func:`_insert_session` so Task 2 does
    not depend on the Task 3.2 OTP staff-phone predicate."""
    req = client.post(OTP_REQUEST_URL, json={"phone": phone})
    assert req.status_code == 202, req.text
    code = req.json().get("dev_code")
    assert code, f"dev transport must surface dev_code ({phone}): {req.text}"
    resp = client.post(OTP_VERIFY_URL, json={"phone": phone, "code": code})
    assert resp.status_code == 200, resp.text
    token = resp.cookies.get(CLIENT_COOKIE)  # this response's cookie only
    assert token, "otp verify must set the client cookie"
    return token


def _insert_session(user_id: str, audience: str) -> str:
    """Mint a session row directly with an EXPLICIT audience and the
    :func:`new_session` deadline math (created/extended = now, idle +7d,
    absolute +30d). The pre-#611 insert-without-audience pattern is dead
    (the column is NOT NULL)."""
    token = secrets.token_urlsafe(32)
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, "
        "last_extended_at, idle_deadline, absolute_deadline) VALUES "
        "(:t, :u, :a, datetime('now'), datetime('now'), "
        "datetime('now', '+7 days'), datetime('now', '+30 days'))",
        {"t": token, "u": user_id, "a": audience},
    )
    return token


def _session_rows(user_id: str) -> dict[str, tuple[str, str, str]]:
    """{token: (audience, last_extended_at, idle_deadline)} for the user —
    the direct-SQL probe the matrix asserts with."""
    rows = query_db(
        "SELECT token, audience, last_extended_at, idle_deadline FROM sessions "
        f"WHERE user_id = '{user_id}'"
    )
    return {
        r["token"]: (r["audience"], r["last_extended_at"], r["idle_deadline"])
        for r in rows
    }


def _redate_for_probe(token: str) -> None:
    """Redate ``last_extended_at`` to now−2h (≥ the 1h throttle) so ANY
    extension write becomes observable on the next read-back."""
    query_db_params(
        "UPDATE sessions SET last_extended_at = datetime('now', '-2 hours') "
        "WHERE token = :t",
        {"t": token},
    )


def _jar(client, **cookies):
    """Fresh cookie jar carrying exactly the given cookies."""
    client.cookies.clear()
    for name, value in cookies.items():
        client.cookies.set(name, value)
    return client


def _seed_setup_token(user_id: str) -> str:
    """Seed a live password-setup row (the digest-of-raw pattern of
    tests/usecases/test_password_setup.py) → the RAW token for the API."""
    raw = secrets.token_urlsafe(48)
    digest = hashlib.sha256(raw.encode()).hexdigest()
    query_db_params(
        "INSERT INTO password_setup_tokens "
        "(token, user_id, expires_at, used_at, created_at) VALUES "
        "(:t, :u, datetime('now', '+24 hours'), NULL, datetime('now'))",
        {"t": digest, "u": user_id},
    )
    return raw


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


# ─── A. scenario 2 — one user, two audience sessions ─────────────────────────


def test_one_user_two_audience_sessions(api_client, dev_transport) -> None:
    # GREEN after #611 Task 3.2 (OTP для staff-телефона).
    """Staff password login AND client OTP login on one combined account:
    two live rows, audiences 'staff' and 'client'; each cookie opens its
    own surface, the client cookie answers whoami too."""
    account = _combined_account()
    _jar(api_client)  # drop the fixture admin cookie — do not rotate it
    staff_token = _staff_login(api_client, account["phone"], PASSWORD)
    client_token = _client_otp_login(api_client, account["phone"])

    rows = _session_rows(account["id"])
    assert set(rows) == {staff_token, client_token}, rows
    assert rows[staff_token][0] == "staff"
    assert rows[client_token][0] == "client"

    _jar(api_client, **{STAFF_COOKIE: staff_token})
    # The staff-side probe is the plain staff-guarded locations read —
    # NOT /my/master, whose profile.py (#611 Task 5.2) still assumes the
    # old users.staff_id shape and 500s on a combined account.
    assert api_client.get("/api/v1/locations/all").status_code == 200
    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get("/api/v1/my/client").status_code == 200
    assert api_client.get("/api/v1/my").status_code == 200


# ─── B. scenario 3 — audience mismatch: 401 with NO side effects ─────────────


def test_session_audience_mismatch_is_unauthorized(api_client) -> None:
    """Cross-presented tokens are 401 AUTH_UNAUTHORIZED; the mismatch must
    be checked BEFORE the idle extension and BEFORE the audit staging —
    both rows keep their (last_extended_at, idle_deadline) pairs.
    Sessions ride the raw helper: the mismatch contract is Task 2's and
    must not wait for the Task 3.2 OTP flow."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    _redate_for_probe(staff_token)
    _redate_for_probe(client_token)
    before = _session_rows(account["id"])

    # (1) client token under the STAFF cookie → staff surface
    # (the staff-guarded locations probe — see test A's note)
    _jar(api_client, **{STAFF_COOKIE: client_token})
    _assert_unauthorized(api_client.get("/api/v1/locations/all"))

    # (2) staff token under the CLIENT cookie → client surface
    _jar(api_client, **{CLIENT_COOKIE: staff_token})
    _assert_unauthorized(api_client.get("/api/v1/my/client"))

    # (3) no side effects: both rows exist, both pairs unchanged
    after = _session_rows(account["id"])
    assert set(after) == {staff_token, client_token}
    assert after[staff_token] == before[staff_token], (
        "a mismatching token must not extend the idle window"
    )
    assert after[client_token] == before[client_token], (
        "a mismatching token must not extend the idle window"
    )

    # (4) the legit pairs still work (locations probe on the staff side)
    _jar(api_client, **{STAFF_COOKIE: staff_token})
    assert api_client.get("/api/v1/locations/all").status_code == 200
    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get("/api/v1/my/client").status_code == 200

    # (5) a random unknown token → 401, and no row is created for it
    _jar(api_client, **{STAFF_COOKIE: "totally-unknown-token"})
    _assert_unauthorized(api_client.get("/api/v1/locations/all"))
    assert set(_session_rows(account["id"])) == {staff_token, client_token}


# ─── C. the revocation matrix (exact remaining sets, direct SQL) ─────────────


def test_staff_login_revokes_only_presented_staff_session(api_client) -> None:
    """Staff login rotates the PRESENTED staff session only — every
    client-audience row (the jar's C and a non-jar C2) is untouched.
    The client rows ride the raw helper (Task 3.2 owns the OTP flow)."""
    account = _combined_account()
    _jar(api_client)
    staff_token = _staff_login(api_client, account["phone"], PASSWORD)
    client_token = _insert_session(account["id"], "client")
    extra_client = _insert_session(account["id"], "client")

    _jar(api_client, **{STAFF_COOKIE: staff_token, CLIENT_COOKIE: client_token})
    new_staff = _staff_login(api_client, account["phone"], PASSWORD)

    rows = _session_rows(account["id"])
    assert staff_token not in rows, "the presented staff session must be revoked"
    assert rows[new_staff] == ("staff", rows[new_staff][1], rows[new_staff][2])
    assert rows[client_token][0] == "client", "jar client row untouched"
    assert rows[extra_client][0] == "client", "non-jar client row untouched"
    assert set(rows) == {new_staff, client_token, extra_client}


def test_client_login_revokes_nothing(api_client) -> None:
    """A NEW client-audience session joining a user's live staff + client
    rows revokes nothing — parallel client sessions are legal and no
    session-layer write rotates them. The issuance rides the raw helper
    (the real OTP-flow no-rotation contract lives in A and in Task 3's
    suite until #611 Task 3.2); the probe /my with both cookies exercises
    real authenticated traffic (including the idle-extension write)."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")

    _jar(api_client, **{STAFF_COOKIE: staff_token, CLIENT_COOKIE: client_token})
    new_client = _insert_session(account["id"], "client")
    assert api_client.get("/api/v1/my").status_code == 200

    rows = _session_rows(account["id"])
    assert rows[staff_token][0] == "staff", "client login must not touch staff rows"
    assert rows[client_token][0] == "client", "no client rotation"
    assert rows[new_client][0] == "client"
    assert set(rows) == {staff_token, client_token, new_client}


def test_logout_revokes_only_presented_cookies(api_client) -> None:
    """Logout deletes the token of EACH arrived cookie — a same-user staff
    row that was NOT presented (S2) survives. Rows ride the raw helper:
    logout revokes whatever token the cookie carries, regardless of how
    the row was minted."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    kept_staff = _insert_session(account["id"], "staff")

    _jar(api_client, **{STAFF_COOKIE: staff_token, CLIENT_COOKIE: client_token})
    resp = api_client.post(LOGOUT_URL)
    assert resp.status_code == 204, resp.text

    rows = _session_rows(account["id"])
    assert staff_token not in rows, "presented staff token must be revoked"
    assert client_token not in rows, "presented client token must be revoked"
    assert rows[kept_staff][0] == "staff", "non-presented staff row survives"
    assert set(rows) == {kept_staff}


def test_logout_with_single_cookie_revokes_only_it(api_client) -> None:
    """A staff-cookie-only logout revokes the staff session and leaves the
    client session of the same user alive."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")

    _jar(api_client, **{STAFF_COOKIE: staff_token})
    assert api_client.post(LOGOUT_URL).status_code == 204

    rows = _session_rows(account["id"])
    assert staff_token not in rows
    assert rows[client_token][0] == "client"
    assert set(rows) == {client_token}


def test_password_change_revokes_all_except_current_staff_session(api_client) -> None:
    """S (in the jar) survives the change; the client row C and the
    non-presented staff row S2 are both revoked. Rows ride the raw
    helper — the sweep is token-scoped, not issuance-scoped."""
    account = _combined_account()
    staff_token = _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    extra_staff = _insert_session(account["id"], "staff")

    _jar(api_client, **{STAFF_COOKIE: staff_token})
    resp = api_client.post(
        CHANGE_PASSWORD_URL,
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert resp.status_code == 204, resp.text

    rows = _session_rows(account["id"])
    assert staff_token in rows, "the current staff session survives"
    assert client_token not in rows, "client rows die on password change"
    assert extra_staff not in rows, "other staff rows die on password change"
    assert set(rows) == {staff_token}


def test_password_setup_by_link_revokes_all_sessions(api_client) -> None:
    """The setup-link consume revokes EVERY session of the user — both
    audiences (zero rows left)."""
    account = _combined_account()
    _insert_session(account["id"], "staff")
    _insert_session(account["id"], "client")
    assert len(_session_rows(account["id"])) == 2

    raw = _seed_setup_token(account["id"])
    resp = api_client.post(
        PASSWORD_SETUP_URL, json={"token": raw, "password": NEW_PASSWORD},
    )
    assert resp.status_code == 204, resp.text

    assert _session_rows(account["id"]) == {}, "setup link must revoke all"


def test_archive_user_revokes_all_sessions_both_audiences(api_client) -> None:
    """The archive_user checkbox deactivates the user AND invalidates every
    session (both audiences); the client surface closes with 401.
    RED today: the archive is a soft deactivate — rows stay."""
    account = _combined_account()
    admin_token = api_client.cookies.get(STAFF_COOKIE)
    assert admin_token, "api_client fixture must arrive logged in"
    _insert_session(account["id"], "staff")
    client_token = _insert_session(account["id"], "client")
    assert len(_session_rows(account["id"])) == 2

    _jar(api_client, **{STAFF_COOKIE: admin_token})
    resp = api_client.post(f"/api/v1/staff/{account['staff_id']}/archive")
    assert resp.status_code == 200, resp.text

    assert _session_rows(account["id"]) == {}, "archive_user revokes all sessions"
    active = query_db(f"SELECT is_active FROM users WHERE id = '{account['id']}'")
    assert active[0]["is_active"] == 0, "the user row is deactivated"

    _jar(api_client, **{CLIENT_COOKIE: client_token})
    _assert_unauthorized(api_client.get("/api/v1/my/client"))


# ─── D. combined account: the client side opens the cabinet ──────────────────


def test_combined_account_client_session_opens_client_cabinet(
    api_client, dev_transport,
) -> None:
    # GREEN after #611 Task 3.2 (OTP для staff-телефона).
    """A role=admin user with a client card: OTP login (client audience)
    opens /my/client and whoami; the password login (staff audience) still
    opens the staff surface. RED today: the role barrier."""
    phone = _phone()
    card_id = _insert_client_card(phone)
    insert_user(phone, _password_hash(PASSWORD), role="admin", client_id=card_id)

    _jar(api_client)
    client_token = _client_otp_login(api_client, phone)
    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get("/api/v1/my/client").status_code == 200
    assert api_client.get("/api/v1/my").status_code == 200

    staff_token = _staff_login(api_client, phone, PASSWORD)
    _jar(api_client, **{STAFF_COOKIE: staff_token})
    assert api_client.get("/api/v1/locations/all").status_code == 200


# ─── E. client-only account: password login refused even with a hash ─────────


def test_client_only_account_password_login_refused_with_unexpected_hash(
    api_client,
) -> None:
    """role=NULL (client-only) + a real password hash → the staff password
    login still answers 401 AUTH_INVALID_CREDENTIALS and issues no session.
    RED today: the NULL role bypasses the client barrier."""
    phone = _phone()
    user = insert_user(phone, _password_hash(PASSWORD), role="client")
    _jar(api_client)

    resp = api_client.post(LOGIN_URL, json={"phone": phone, "password": PASSWORD})
    assert resp.status_code == 401, (
        f"client-only account must not password-login: {resp.status_code}: {resp.text}"
    )
    assert resp.json()["detail"]["code"] == ErrorCode.AUTH_INVALID_CREDENTIALS.value
    assert _session_rows(user["id"]) == {}, "no session may be issued"


# ─── F. client guard requires a Client-card link ─────────────────────────────


def test_client_session_requires_client_card(api_client) -> None:
    """A client-audience session of a user WITHOUT a client card → 401,
    and the refusal does not extend the idle window (probe redate)."""
    row = insert_master_user(_phone(), _password_hash(PASSWORD))
    token = _insert_session(row["id"], "client")
    _redate_for_probe(token)
    before = _session_rows(row["id"])[token]

    _jar(api_client, **{CLIENT_COOKIE: token})
    _assert_unauthorized(api_client.get("/api/v1/my/client"))

    after = _session_rows(row["id"])
    assert token in after, "the row must survive the guard refusal"
    assert after[token] == before, "the refusal must not extend the idle window"


# ─── G. regression guard: expired rows die on both audiences ─────────────────


def test_expired_or_inactive_session_still_401_both_audiences(api_client) -> None:
    """The shared resolve core: an expired row is 401 AND hard-deleted,
    regardless of the audience/cookie presented."""
    account = _combined_account()
    client_token = _insert_session(account["id"], "client")
    staff_token = _insert_session(account["id"], "staff")
    for token in (client_token, staff_token):
        query_db_params(
            "UPDATE sessions SET idle_deadline = datetime('now', '-1 minute') "
            "WHERE token = :t",
            {"t": token},
        )

    _jar(api_client, **{CLIENT_COOKIE: client_token})
    assert api_client.get("/api/v1/my/client").status_code == 401
    assert client_token not in _session_rows(account["id"]), (
        "expired client row must be hard-deleted"
    )

    _jar(api_client, **{STAFF_COOKIE: staff_token})
    assert api_client.get("/api/v1/my/master").status_code == 401
    assert staff_token not in _session_rows(account["id"]), (
        "expired staff row must be hard-deleted"
    )
